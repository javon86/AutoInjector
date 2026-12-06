'use strict';
/*
 * av-group.js — 👥 group scenes: two to four avatars in one picture (the 🗂 Sheets & tools view; channel av:group).
 *
 * One scene (regional): ComfyUI with IP-Adapter Plus — one identity route per person. The picture is split into a
 * column per person (SolidMask + MaskComposite); each person gets their own words (ConditioningSetMask) and their
 * own face reference (IPAdapterAdvanced with attn_mask), on one sampler. Every node is checked against ComfyUI's
 * live /object_info and the graph is validated before it is queued (yt-comfy validateGraph), exactly like av-look.
 * Needs: the IPAdapterUnifiedLoader / IPAdapterAdvanced nodes and a plus-face model (av-look comfyMethod 'plusface'),
 * the core mask / conditioning nodes, and a main face reference for every avatar.
 *
 * Composite (the honest fallback): each person is made on their own through av:render (the same face as always),
 * then the pictures are put side by side by the app's own page renderer — and the picture says it is a composite.
 * mode: 'auto' (regional when it can, else composite, with the reason), 'regional', 'composite'.
 * The picture goes in every avatar's gallery (set 'group', group: [ids]). Logs: ids, counts, codes — never text.
 */
const fs = require('fs');
const path = require('path');
const YC = require('./yt-comfy');
const SB = require('./sd-backends');
const C = require('./av-compose');
const clean = require('./av-clean');

const TAG = 'av-group';
const REGIONAL_NODES = ['CheckpointLoaderSimple', 'CLIPTextEncode', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage', 'LoadImage',
  'SolidMask', 'MaskComposite', 'ConditioningSetMask', 'ConditioningCombine', 'IPAdapterUnifiedLoader', 'IPAdapterAdvanced'];
const NEGATIVE = 'blurry, lowres, deformed face, extra fingers, bad hands, text, watermark, merged bodies, extra people, duplicate person';
const REGIONAL_INSTALL = 'For one real scene: ComfyUI with "ComfyUI_IPAdapter_plus" (cubiq) and a plus-face IP-Adapter model (ip-adapter-plus-face_sd15.safetensors or ip-adapter-plus-face_sdxl_vit-h.safetensors in models/ipadapter, CLIP-ViT-H-14 in models/clip_vision), and a main face picture for every avatar.';

function fail(code, message) { const e = new Error(message); e.code = code; throw e; }
const logger = (ctx) => (d) => { try { if (ctx && typeof ctx.log === 'function') ctx.log(TAG, d); } catch (_) {} };
const nowOf = (ctx) => (ctx && typeof ctx.now === 'function' ? ctx.now() : Date.now());
const str = (v, n) => (v == null ? '' : String(v)).trim().slice(0, n || 600);
const mainRef = (a) => { const r = a.look.refs.filter((x) => C.isFile(x.path)); const m = r.find((x) => x.main) || r[0]; return m ? m.path : null; };

/** Can this ComfyUI make one regional scene for these avatars? → { ok, why?, method? (av-look comfyMethod) } */
function regionalReady(info, avatars, look) {
  if (!info) return { ok: false, why: 'ComfyUI is not connected' };
  const miss = REGIONAL_NODES.filter((n) => !YC.has(info, n));
  if (miss.length) return { ok: false, why: `ComfyUI does not have the ${miss.slice(0, 3).join(', ')} node${miss.length > 1 ? 's' : ''}` };
  if (!look || typeof look.comfyMethod !== 'function') return { ok: false, why: 'the avatar look part is not in this build' };
  const m = look.comfyMethod(info, 'plusface');
  if (!m.ok) return { ok: false, why: m.why };
  const noFace = avatars.filter((a) => !mainRef(a));
  if (noFace.length) return { ok: false, why: `${noFace.map((a) => a.name).join(', ')} ${noFace.length === 1 ? 'has' : 'have'} no face reference picture yet` };
  return { ok: true, method: m };
}

/** The regional graph. plan: { avatars, refNames, scene, place, style, lighting, aspect, seed, checkpoint, family, preset } → workflow (validated) */
function buildRegionalGraph(info, plan, look) {
  const G = YC.newGraph(info);
  const n = plan.avatars.length;
  const size = look.sizeFor(plan.aspect || (n >= 3 ? '16:9' : '3:2'), plan.family);
  const W = size.width; const H = size.height;
  try {
    const ck = G.add('CheckpointLoaderSimple', { ckpt_name: plan.checkpoint }, 'Model (checkpoint)');
    const clip = [ck, 1]; const vae = [ck, 2];
    const scene = [`${n} people together`, str(plan.scene, 600), plan.place ? `in ${str(plan.place, 400)}` : '', str(plan.lighting, 200), str(plan.style, 200)].filter(Boolean).join(', ');
    let pos = [G.add('CLIPTextEncode', { text: scene, clip }, 'AutoInjector · the scene'), 0];
    const neg = [G.add('CLIPTextEncode', { text: NEGATIVE, clip }, 'AutoInjector · negative prompt'), 0];
    const ul = G.add('IPAdapterUnifiedLoader', { model: [ck, 0], preset: plan.preset }, 'IP-Adapter loader (plus face)');
    let model = [ul, 0];
    plan.avatars.forEach((a, i) => {
      const x0 = Math.floor((W * i) / n); const w = Math.floor(W / n);
      const dest = G.add('SolidMask', { value: 0, width: W, height: H }, `Region ${i + 1}: empty`);
      const src = G.add('SolidMask', { value: 1, width: w, height: H }, `Region ${i + 1}: column`);
      const mask = [G.add('MaskComposite', { destination: [dest, 0], source: [src, 0], x: x0, y: 0, operation: 'add' }, `Region ${i + 1}`), 0];
      const words = look.buildPrompt(a, { expression: plan.expressions && plan.expressions[i], outfit: plan.outfits && plan.outfits[i] }, null).prompt;
      const tc = G.add('CLIPTextEncode', { text: `${words}${plan.place ? `, in ${str(plan.place, 300)}` : ''}`, clip }, `AutoInjector · person ${i + 1}`);
      const cm = G.add('ConditioningSetMask', { conditioning: [tc, 0], mask, strength: 1, set_cond_area: 'default' }, `Person ${i + 1} · their place`);
      pos = [G.add('ConditioningCombine', { conditioning_1: pos, conditioning_2: [cm, 0] }, `Person ${i + 1} · combined`), 0];
      const img = [G.add('LoadImage', { image: plan.refNames[i] }, `Person ${i + 1} · face reference`), 0];
      model = [G.add('IPAdapterAdvanced', { model, ipadapter: [ul, 1], image: img, weight: 0.8, start_at: 0, end_at: 1, attn_mask: mask }, `AutoInjector · keep person ${i + 1}'s face`), 0];
    });
    const lat = G.add('EmptyLatentImage', { width: W, height: H, batch_size: 1 }, 'AutoInjector · size');
    const xl = plan.family === 'xl';
    const ks = G.add('KSampler', { model, positive: pos, negative: neg, latent_image: [lat, 0], seed: plan.seed, steps: xl ? 30 : 28, cfg: xl ? 6 : 7 }, 'AutoInjector · sampler');
    const dec = G.add('VAEDecode', { samples: [ks, 0], vae }, 'Decode');
    G.add('SaveImage', { images: [dec, 0], filename_prefix: 'AutoInjector/avatars-group' }, 'Save picture');
  } catch (e) { if (e instanceof YC.BuildError) fail(e.code, e.message); throw e; }
  const v = YC.validateGraph(G.g, info);
  if (!v.ok) fail('BUILD_INVALID', `The ComfyUI workflow did not check out: ${v.problems[0].message}`);
  return { workflow: G.g, width: W, height: H };
}

/** What a group scene can be made with here. → { regional: {ok, why}, composite: {ok, why}, install } */
async function capabilities(avatars, ctx) {
  const look = ctx.look ? ctx.look() : null;
  const pr = await clean.probe(ctx.lookDeps ? ctx.lookDeps() : {});
  const reg = regionalReady(pr.comfy && pr.comfy.info, avatars || [], look);
  return { regional: { ok: reg.ok, why: reg.why || '' }, composite: { ok: !!(look && typeof look.render === 'function' && typeof ctx.draw === 'function'), why: look ? (typeof ctx.draw === 'function' ? '' : 'Needs the AutoInjector window.') : 'Making pictures of avatars is not set up yet in this build.' }, install: REGIONAL_INSTALL };
}

function recordAll(ctx, avatars, file, method, extra) {
  const ids = avatars.map((a) => a.id); let first = null;
  for (const a of avatars) {
    const s = ctx.store.addRender(a.id, Object.assign({ path: file, method, set: 'group', group: ids.filter((x) => x !== a.id) }, extra || {}));
    if (s && s.ok && !first) first = s.render;
  }
  return first;
}

/**
 * ids: 2–4 avatar ids · o: { scene, place, style, lighting, aspect, mode: auto|regional|composite, expressions?, outfits?, signal }
 */
async function groupScene(ids, o = {}, ctx, step = () => {}) {
  const log = logger(ctx); const t0 = nowOf(ctx);
  const uniq = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
  if (uniq.length < 2) fail('NEED_TWO', 'Pick at least two avatars for a group picture.');
  if (uniq.length > 4) fail('TOO_MANY', 'At most four avatars in one picture.');
  const avatars = uniq.map((id) => ctx.store.get(id));
  if (avatars.some((a) => !a)) fail('NO_AVATAR', 'One of those avatars was not found.');
  const look = ctx.look ? ctx.look() : null;
  if (!look || typeof look.render !== 'function') fail('NOT_SET_UP', 'Making pictures of avatars is not set up yet in this build.');
  const mode = ['regional', 'composite'].includes(o.mode) ? o.mode : 'auto';
  const notes = [];
  let pr = null; let reg = { ok: false, why: 'composite was chosen' };
  if (mode !== 'composite') {
    pr = await clean.probe(ctx.lookDeps ? ctx.lookDeps() : {});
    reg = regionalReady(pr.comfy && pr.comfy.info, avatars, look);
    if (!reg.ok && mode === 'regional') fail('NO_REGIONAL', `One real scene can't be made here: ${reg.why}. ${REGIONAL_INSTALL}`);
  }
  const outDir = ctx.store.rendersDir(avatars[0].id); fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `group-${C.stamp(nowOf(ctx))}-${Math.random().toString(36).slice(2, 6)}.png`);
  if (reg.ok) {
    try {
      step('rendering', { what: 'group', how: 'regional' });
      const { base, info } = pr.comfy;
      const refNames = [];
      for (const a of avatars) {
        const up = await SB.comfyUpload(base, fs.readFileSync(mainRef(a)).toString('base64'), `avatar-group-${a.id}-${Date.now().toString(36)}.png`);
        if (!up.ok) fail('UPLOAD_FAILED', up.message || 'ComfyUI did not take a face picture.');
        refNames.push(up.name);
      }
      const seed = Number.isInteger(o.seed) ? o.seed : Math.floor(Math.random() * 2147483647);
      const g = buildRegionalGraph(info, { avatars, refNames, scene: o.scene, place: o.place, style: o.style, lighting: o.lighting, aspect: o.aspect, seed, checkpoint: reg.method.checkpoint, family: reg.method.family, preset: reg.method.files.preset, expressions: o.expressions, outfits: o.outfits }, look);
      const res = await YC.runGraph(base, g.workflow, { timeoutMs: 15 * 60000, pollMs: (ctx && ctx.pollMs) || 700, signal: o.signal });
      if (!res.ok) fail(res.code || 'COMFY_FAILED', res.message || 'ComfyUI could not make the group picture.');
      fs.writeFileSync(file, res.files[0].buffer);
      const render = recordAll(ctx, avatars, file, 'Group scene (ComfyUI · one face route per person)', { place: o.place, pose: o.scene, seed });
      log({ op: 'group', how: 'regional', people: avatars.length, ms: nowOf(ctx) - t0 });
      return { ok: true, ids: uniq, render, path: file, how: 'regional', composite: false, notes, message: `One scene with ${avatars.length} people — each face kept by its own reference.` };
    } catch (e) {
      if (mode === 'regional' || e.code === 'CANCELLED') throw e;
      notes.push(`One real scene didn't work (${String(e.message || e.code).slice(0, 160)}) — made a composite instead.`);
      log({ op: 'group', how: 'regional', error: e.code || 'ERROR' });
    }
  } else if (mode === 'auto') notes.push(`One real scene needs more here (${reg.why}) — made a composite: each person on their own, side by side.`);
  // the honest fallback: each person alone (their own face), then side by side
  if (typeof ctx.draw !== 'function') fail('NO_DRAW', 'Putting the pictures side by side needs the AutoInjector window.');
  const cells = [];
  for (const [i, a] of avatars.entries()) {
    if (o.signal && o.signal.aborted) fail('CANCELLED', 'Stopped.');
    step('rendering', { what: 'group', how: 'composite', n: i + 1, of: avatars.length });
    const r = await ctx.renderOne(a.id, { pose: str(o.scene, 600) || 'standing, relaxed', place: o.place || undefined, style: o.style || undefined, lighting: o.lighting || undefined, expression: (o.expressions && o.expressions[i]) || undefined, outfit: (o.outfits && o.outfits[i]) || undefined, camera: 'full body', aspect: '2:3' }, { signal: o.signal });
    if (!r || !r.ok || !r.render) fail((r && r.error) || 'NO_PICTURE', `${a.name}: ${(r && r.message) || 'the picture could not be made.'}`);
    try { ctx.store.updateRender(a.id, r.render.id, { set: 'group-part' }); } catch (_) {}
    cells.push({ label: a.name, src: C.dataUri(r.render.path, ctx.image, { maxSide: 1100 }) });
  }
  step('composing');
  const width = Math.min(4096, 560 * avatars.length); const height = 900;
  const page = C.sideBySideHtml({ title: 'Group', cells, note: `A composite: ${avatars.map((a) => a.name).join(', ')} — each made on their own and put side by side (not one scene).` }, { width, height });
  const res = await ctx.draw({ html: page.html, width, height, format: 'png' });
  if (!res || !res.ok) fail((res && (res.error || res.code)) || 'DRAW_FAILED', (res && res.message) || 'The pictures could not be put side by side.');
  C.saveBase64(res.imageBase64, file);
  const render = recordAll(ctx, avatars, file, 'Group composite (each made alone, side by side)', { place: o.place, pose: o.scene });
  log({ op: 'group', how: 'composite', people: avatars.length, ms: nowOf(ctx) - t0 });
  return { ok: true, ids: uniq, render, path: file, how: 'composite', composite: true, notes, message: `A composite of ${avatars.length} — each person made on their own (the same face), put side by side. It is not one scene.` };
}

module.exports = { groupScene, capabilities, regionalReady, buildRegionalGraph, REGIONAL_NODES, REGIONAL_INSTALL };
