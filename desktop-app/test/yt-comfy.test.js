'use strict';
// test/yt-comfy.test.js — 🧩 the 📺 YouTube pictures and clips through ComfyUI workflows AutoInjector builds itself
// (yt-comfy.js), against a fake ComfyUI HTTP server with a realistic /object_info (test/fixtures/fake-comfy-yt.js):
//   1. the per-channel setting (default, cleaned, kept by the store);
//   2. the built graphs are valid — checked by the module's validator AND by an independent check here (every link
//      points at an existing node output of the right type, every required input set) — and their named
//      parameters bind (sd-workflows substitute): pictures, host (IPAdapter), thumbnail (upscale), clip (Wan 2.2);
//   3. fallbacks when a custom node / model is missing (img2img, seed lock, no upscale, Wan 2.1, WEBM, your saved
//      video workflow, no checkpoint);
//   4. running them on the fake ComfyUI: recipe + character lock in the graph, overrides, host reference upload,
//      thumbnail 16:9 + room for the title, clip length from the scene's voice;
//   5. ⤓ export / ⤒ import round trip (edited, renumbered, UI format, lost parameters, unknown nodes, reset);
//   6. the yt:workflows / yt:workflows-rebuild / yt:workflow-set / yt:workflow-export channels;
//   7. the real pipeline + yt-media + ffmpeg using them (clips from ComfyUI, the thumbnail too);
//   8. ComfyUI down / failing → the current way with a ⚠️ review note (never a failed episode); logs: codes only.
// Run: node test/yt-comfy.test.js   (section 7 needs ffmpeg)
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../yt-comfy');
const SW = require('../sd-workflows');
const storeLib = require('../yt-store');
const M = require('../yt-media');
const pipelineLib = require('../yt-pipeline');
const { fakeComfyYt, objectInfo } = require('./fixtures/fake-comfy-yt');
const { findFfmpeg } = require('../video-trailer');
const { encodePng } = require('../video-frames');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-comfy-'));
const FF = findFfmpeg();
const logs = [];
const log = (tag, data) => logs.push({ tag, data });
const nodesOf = (g, cls) => Object.entries(g).filter(([, n]) => n.class_type === cls);
const one = (g, cls) => (nodesOf(g, cls)[0] || [null, null])[1];
function png(file, w, h, c = [30, 60, 120]) { const rgb = Buffer.alloc(w * h * 3); for (let i = 0; i < w * h; i++) { rgb[i * 3] = c[0]; rgb[i * 3 + 1] = (c[1] + i) % 255; rgb[i * 3 + 2] = c[2]; } fs.writeFileSync(file, encodePng(rgb, w, h)); return file; }
function toneWav(seconds, rate = 22050) {
  const n = Math.round(seconds * rate); const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * i / rate) * 8000), i * 2);
  return Buffer.concat([M._internal.wavHeader({ format: 1, channels: 1, sampleRate: rate, byteRate: rate * 2, blockAlign: 2, bits: 16 }, data.length), data]);
}

// An independent graph check (not the module's own): node types exist, required inputs set, links → an existing
// node's output of the input's type.
function independentCheck(g, info) {
  const errs = [];
  for (const [id, n] of Object.entries(g)) {
    const spec = info[n.class_type];
    if (!spec) { errs.push(`#${id} unknown ${n.class_type}`); continue; }
    const req = spec.input.required || {}; const all = Object.assign({}, spec.input.optional || {}, req);
    for (const k of Object.keys(req)) if (n.inputs[k] === undefined) errs.push(`#${id} ${n.class_type} misses ${k}`);
    for (const [k, v] of Object.entries(n.inputs)) {
      if (!(Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && Number.isInteger(v[1]))) continue;
      const src = g[v[0]];
      if (!src) { errs.push(`#${id}.${k} → missing #${v[0]}`); continue; }
      const out = info[src.class_type].output[v[1]];
      const want = all[k] && !Array.isArray(all[k][0]) ? all[k][0] : null;
      if (!out || (want && out !== want)) errs.push(`#${id}.${k} wants ${want}, #${v[0]} gives ${out}`);
    }
  }
  return errs;
}

// The "current way" and the 🎨 Images API pieces yt-comfy reads (recipe, character lock, saved workflows).
function fakeImages() {
  let n = 0; const asked = [];
  const api = {
    images: {
      async generate(p) { asked.push(p); n++; const f = png(path.join(TMP, `sd-${n}.png`), 96, 160, [200, 40, 40]); return { ok: true, images: [{ path: f, seed: 500 + n }] }; },
      recipes: { async get({ id }) { return id === 'Inky' ? { ok: true, recipe: { id: 'inky', name: 'Inky', promptTemplate: '{subject}, ink drawing', settings: { checkpoint: 'juggernautXL_v9', sampler: 'DPM++ 2M Karras', steps: 28, cfgScale: 6.5, loras: [{ name: 'ink_style', weight: 0.7 }, { name: 'missing_lora', weight: 1 }] } } } : { ok: false, error: 'NO_RECIPE' }; } },
    },
    library: { async characterLock(name) { return /odile/i.test(String(name)) ? { id: 'lock-1', character: 'Odile', loras: [{ name: 'odile_face', weight: 0.9 }], triggerWords: ['odile woman'], prompt: 'red hair, green coat', negative: 'beard', seed: 77 } : null; } },
    sd: { workflows: { list: async () => ({ ok: true, workflows: api._saved ? [{ id: 'my-video', name: 'My video' }] : [] }), get: async () => (api._saved ? Object.assign({ ok: true, name: 'My video' }, api._saved) : { ok: false }) } },
  };
  return { api, asked };
}

(async () => {
  console.log('\n== 1. the per-channel setting ==');
  const root = path.join(TMP, 'youtube');
  const store = storeLib.createYtStore({ root, log });
  {
    const d = C.normComfy({});
    assert(d.use === 'comfy' && JSON.stringify(d.overrides) === '{}', 'default: ComfyUI workflows, no overrides');
    const bad = C.normComfy({ use: 'magic', overrides: { picture: { steps: 999, cfg: -3, sampler: 'bad<name>', denoise: 7, upscale: 'yes' }, nope: { steps: 3 } } });
    assert(bad.use === 'comfy' && bad.overrides.picture.steps === 150 && bad.overrides.picture.cfg === 0 && !bad.overrides.picture.sampler && bad.overrides.picture.denoise === 1 && bad.overrides.picture.upscale === undefined && !bad.overrides.nope, 'bad values are cleaned (clamped, unknown kinds and names dropped)');
    const ch = store.saveChannel({ name: 'Keep', comfy: { use: 'current', overrides: { clip: { steps: 12 } } } }).channel;
    assert(ch.comfy.use === 'current' && ch.comfy.overrides.clip.steps === 12, 'the store keeps channel.comfy');
    const again = store.saveChannel(Object.assign({}, ch, { comfy: { use: 'comfy' } })).channel;
    assert(again.comfy.use === 'comfy' && again.comfy.overrides.clip.steps === 12, 'saving only "use" keeps the workflow overrides');
  }

  console.log('\n== 2. the built graphs are valid and their parameters bind ==');
  const full = objectInfo({ ipadapter: true, wan: 'wan22' });
  const looks = { checkpoint: 'juggernautXL_v9', vae: 'sdxl_vae', loras: [{ name: 'ink_style', weight: 0.7 }, { name: 'missing_lora' }], sampler: 'DPM++ 2M Karras', steps: 28, cfg: 6.5 };
  const valid = (r, what) => { const v = C.validateGraph(r.workflow, full); const ind = independentCheck(r.workflow, full); assert(v.ok && !ind.length, `${what}: valid (${Object.keys(r.workflow).length} nodes)${v.ok ? '' : ` ${v.problems[0].message}`}${ind.length ? ` ${ind[0]}` : ''}`); };
  {
    const p = C.buildKind('picture', full, looks, { format: 'shorts' });
    valid(p, 'scene picture (text → picture)');
    const g = p.workflow;
    assert(nodesOf(g, 'LoraLoader').length === 1 && one(g, 'LoraLoader').inputs.lora_name === 'ink_style.safetensors' && p.notes.some((n) => /missing_lora/.test(n)), 'the recipe\'s LoRA is chained in; a LoRA ComfyUI lacks is left out with a note');
    assert(one(g, 'CheckpointLoaderSimple').inputs.ckpt_name === 'juggernautXL_v9.safetensors' && one(g, 'VAELoader').inputs.vae_name === 'sdxl_vae.safetensors', 'checkpoint and VAE are ComfyUI\'s own spelling of the recipe\'s');
    assert(one(g, 'EmptyLatentImage').inputs.width === 768 && one(g, 'EmptyLatentImage').inputs.height === 1344, 'SDXL Shorts: 768×1344 (9:16)');
    const ks = one(g, 'KSampler').inputs;
    assert(ks.sampler_name === 'dpmpp_2m' && ks.scheduler === 'karras' && ks.steps === 28 && ks.cfg === 6.5, 'sampler / scheduler / steps / CFG from the recipe (A1111 names → ComfyUI\'s)');
    assert(['prompt', 'negativePrompt', 'seed', 'steps', 'cfgScale', 'sampler', 'scheduler', 'denoise', 'width', 'height'].every((k) => p.bindings[k] && p.bindings[k].length), 'named parameters bound: prompt, negativePrompt, seed, steps, cfgScale, sampler, scheduler, denoise, width, height');
    const sub = SW.substitute(g, { prompt: 'a whale', negativePrompt: 'blur', seed: 5, width: 640, height: 1136, steps: 9 }, p.bindings);
    const sg = sub.workflow;
    assert(sub.ok && sg[p.bindings.prompt[0].node].inputs.text === 'a whale' && sg[p.bindings.negativePrompt[0].node].inputs.text === 'blur' && one(sg, 'KSampler').inputs.seed === 5 && one(sg, 'KSampler').inputs.steps === 9 && one(sg, 'EmptyLatentImage').inputs.width === 640, 'sd-workflows substitute puts prompt / negative / seed / steps / size into the right node inputs');
    assert(one(g, 'KSampler').inputs.positive[0] === p.bindings.prompt[0].node && one(g, 'KSampler').inputs.negative[0] === p.bindings.negativePrompt[0].node, 'the prompt box feeds the sampler\'s positive, the negative box its negative');
    const pl = C.buildKind('picture', full, looks, { format: 'long' });
    assert(one(pl.workflow, 'EmptyLatentImage').inputs.width === 1344 && one(pl.workflow, 'EmptyLatentImage').inputs.height === 768, 'a long channel: 1344×768 (16:9)');
    const ps = C.buildKind('picture', full, { checkpoint: 'dreamshaper_8' }, { format: 'shorts' });
    assert(one(ps.workflow, 'EmptyLatentImage').inputs.width === 576 && one(ps.workflow, 'CheckpointLoaderSimple').inputs.ckpt_name === 'sd15/dreamshaper_8.safetensors', 'an SD1.5 checkpoint in a subfolder: 576×1024, found by its bare name');
    const none = C.buildKind('picture', full, {}, {});
    assert(!/refiner/.test(one(none.workflow, 'CheckpointLoaderSimple').inputs.ckpt_name), 'no recipe: the first checkpoint that is not a refiner');

    const t = C.buildKind('thumbnail', full, looks, { format: 'shorts' });
    valid(t, 'thumbnail');
    assert(one(t.workflow, 'EmptyLatentImage').inputs.width === 1344 && one(t.workflow, 'EmptyLatentImage').inputs.height === 768, 'the thumbnail is 16:9 even on a Shorts channel');
    assert(one(t.workflow, 'UpscaleModelLoader').inputs.model_name === 'RealESRGAN_x2plus.pth' && !one(t.workflow, 'ImageScaleBy') && one(t.workflow, 'SaveImage').inputs.images[0] === nodesOf(t.workflow, 'ImageUpscaleWithModel')[0][0], 'thumbnail upscaled with the 2× model (preferred) before saving');
    const t4 = C.buildKind('thumbnail', objectInfo({ upscalers: ['4x-UltraSharp.pth'] }), {}, {});
    assert(one(t4.workflow, 'ImageScaleBy') && one(t4.workflow, 'ImageScaleBy').inputs.scale_by === 0.5, 'only a 4× model: upscaled, then scaled back by half');
    const pu = C.buildKind('picture', full, looks, { format: 'shorts', upscale: true });
    assert(one(pu.workflow, 'ImageUpscaleWithModel'), 'upscale on for scene pictures (an override) adds the upscale nodes');

    const hst = C.buildKind('host', full, looks, { format: 'shorts' });
    valid(hst, 'host (IPAdapter)');
    const ul = one(hst.workflow, 'IPAdapterUnifiedLoader'); const ipa = one(hst.workflow, 'IPAdapter');
    assert(hst.variant === 'ipadapter' && ul && /PLUS FACE/.test(ul.inputs.preset) && ipa && Array.isArray(ipa.inputs.image) && hst.workflow[ipa.inputs.image[0]].class_type === 'LoadImage', 'host: the reference picture through IPAdapter (PLUS FACE preset)');
    assert(hst.bindings.image && hst.bindings.ref_weight && one(hst.workflow, 'KSampler').inputs.model[0] === nodesOf(hst.workflow, 'IPAdapter')[0][0], 'the sampler uses the IPAdapter model; image and ref_weight are parameters');

    const clp = C.buildKind('clip', full, {}, { format: 'shorts' });
    valid(clp, 'clip (Wan 2.2 5B)');
    const lat = one(clp.workflow, 'Wan22ImageToVideoLatent');
    assert(clp.variant === 'wan-2.2-5b' && lat && clp.workflow[lat.inputs.start_image[0]].class_type === 'LoadImage' && lat.inputs.width === 704 && lat.inputs.height === 1280, 'clip: the scene picture starts a Wan 2.2 5B video, 704×1280 for Shorts');
    assert(one(clp.workflow, 'CreateVideo') && one(clp.workflow, 'SaveVideo') && one(clp.workflow, 'CLIPLoader').inputs.type === 'wan' && clp.bindings.length && clp.bindings.image && clp.bindings.fps, 'MP4 out (CreateVideo → SaveVideo); length, image and fps are parameters');
  }

  console.log('\n== 3. fallbacks when a custom node or model is missing ==');
  {
    const noIp = objectInfo({ wan: 'wan22' });
    const h1 = C.buildKind('host', noIp, {}, { format: 'shorts' });
    assert(h1.variant === 'img2img' && one(h1.workflow, 'VAEEncode') && one(h1.workflow, 'ImageScale') && one(h1.workflow, 'KSampler').inputs.denoise === 0.62 && h1.notes.some((n) => /IPAdapter Plus is not installed/.test(n)) && !C.validateGraph(h1.workflow, noIp).problems.length && !independentCheck(h1.workflow, noIp).length, 'no IPAdapter → img2img from the reference (denoise 0.62), said so; valid');
    const noModels = objectInfo({ ipadapter: true, ipadapterModels: false });
    const h2 = C.buildKind('host', noModels, {}, {});
    assert(h2.variant === 'img2img' && h2.notes.some((n) => /no IPAdapter model/.test(n)), 'IPAdapter installed but no models → img2img, said so');
    const h3 = C.buildKind('host', objectInfo({ imageScale: false }), {}, {});
    assert(h3.variant === 'seed-locked' && !one(h3.workflow, 'LoadImage') && h3.notes.some((n) => /seed/.test(n)), 'no IPAdapter and no img2img nodes → the seed lock (no picture input)');
    const h4 = C.buildKind('host', objectInfo({ ipadapter: true }), {}, { ov: { denoise: 0.5 } });
    assert(h4.variant === 'ipadapter', 'IPAdapter with models wins over img2img');
    const noUp = objectInfo({ upscalers: false });
    const t1 = C.buildKind('thumbnail', noUp, {}, {});
    assert(!one(t1.workflow, 'UpscaleModelLoader') && t1.notes.some((n) => /upscale model/.test(n)) && C.validateGraph(t1.workflow, noUp).ok, 'no upscale model → not upscaled, said so; valid');
    const w21 = objectInfo({ wan: 'wan21' });
    const c21 = C.buildKind('clip', w21, {}, { format: 'long' });
    const wi = nodesOf(c21.workflow, 'WanImageToVideo')[0];
    assert(c21.variant === 'wan-2.1-i2v' && wi && one(c21.workflow, 'KSampler').inputs.positive[0] === wi[0] && one(c21.workflow, 'KSampler').inputs.latent_image[1] === 2 && wi[1].inputs.clip_vision_output && wi[1].inputs.width === 832 && C.validateGraph(c21.workflow, w21).ok && !independentCheck(c21.workflow, w21).length, 'no Wan 2.2 → Wan 2.1 I2V (WanImageToVideo + CLIP vision), 832×480 for a long channel; valid');
    const webm = objectInfo({ wan: 'wan22', saveVideo: false });
    const cw = C.buildKind('clip', webm, {}, {});
    assert(one(cw.workflow, 'SaveWEBM') && !one(cw.workflow, 'SaveVideo') && cw.notes.some((n) => /WEBM/.test(n)), 'no SaveVideo → SaveWEBM, said so');
    let err = null; try { C.buildKind('clip', objectInfo({}), {}, {}); } catch (e) { err = e; }
    assert(err && err.code === 'NO_VIDEO_MODEL' && /Wan/.test(err.message), 'no video model → a plain "no picture → video model" (clips then go the 🎬 Video way)');
    const mine = { name: 'My AnimateDiff', workflow: { 1: { class_type: 'LoadImage', inputs: { image: 'example.png' } }, 2: { class_type: 'CLIPTextEncode', inputs: { text: 'motion', clip: ['3', 1] } }, 3: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sd15/dreamshaper_8.safetensors' } }, 4: { class_type: 'SaveWEBM', inputs: { images: ['1', 0], filename_prefix: 'x', codec: 'vp9', fps: 8, crf: 30 } }, 5: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 16 } }, 6: { class_type: 'RepeatImageBatch', inputs: { image: ['1', 0], amount: 16, length: 16 } } }, bindings: {} };
    const ad = C.buildKind('clip', objectInfo({}), {}, { adopt: mine });
    assert(ad.variant === 'your-video-workflow' && ad.source === 'adopted' && ad.bindings.image && ad.bindings.length && ad.notes.some((n) => /My AnimateDiff/.test(n)), 'no Wan, but a saved video workflow with Load Image → adopted, image + length bound');
    err = null; try { C.buildKind('picture', objectInfo({ checkpoints: [] }), {}, {}); } catch (e) { err = e; }
    assert(err && err.code === 'NO_CHECKPOINT', 'no checkpoint → NO_CHECKPOINT');
    assert(C.fingerprint(full) !== C.fingerprint(noIp) && C.fingerprint(full) === C.fingerprint(objectInfo({ ipadapter: true, wan: 'wan22' })), 'the fingerprint changes when nodes / models change (built workflows are rebuilt by themselves)');
  }

  console.log('\n== 4. running them on the fake ComfyUI ==');
  const srv = await fakeComfyYt({ ipadapter: true, wan: 'wan22' });
  const fi = fakeImages();
  const comfy = C.createYtComfy({ store, log, base: () => srv.base, images: () => fi.api, pollMs: 20 });
  const ref = png(path.join(TMP, 'host-ref.png'), 64, 64, [10, 200, 10]);
  let ch = store.saveChannel({ name: 'Ink Sea', format: 'shorts', visual: { recipe: 'Inky', character_lock: 'Odile', clips: true }, host: { enabled: true, look: 'a cartoon octopus', reference: ref } }).channel;
  const epDir = path.join(TMP, 'ep-run'); fs.mkdirSync(epDir);
  const lastGraph = () => srv.state.graphs[srv.state.graphs.length - 1];
  {
    const r = await comfy.picture('a whale at dusk', { channel: ch, dir: epDir, index: 0, step: 'visuals', width: 576, height: 1024, characterLock: 'Odile' });
    const g = lastGraph();
    const text = Object.values(g).filter((n) => n.class_type === 'CLIPTextEncode').map((n) => n.inputs.text);
    assert(r.ok && fs.existsSync(r.path) && fs.readFileSync(r.path).slice(1, 4).toString() === 'PNG' && r.path.startsWith(path.join(epDir, 'comfy')), 'a scene picture from ComfyUI, saved in the episode folder');
    assert(text.some((t) => /^odile woman, red hair, green coat, a whale at dusk, ink drawing/.test(t)) && text.some((t) => /beard/.test(t)), 'the lock\'s trigger words + looks and the recipe\'s template are in the prompt; the lock\'s negative too');
    assert(one(g, 'KSampler').inputs.seed === 77 && r.seed === 77, 'the lock\'s seed is used');
    assert(nodesOf(g, 'LoraLoader').map(([, n]) => n.inputs.lora_name).join('|') === 'ink_style.safetensors|Characters\\odile_face.safetensors' && one(g, 'EmptyLatentImage').inputs.width === 768, 'recipe + lock LoRAs chained; the recipe\'s SDXL size');
    assert(fs.existsSync(path.join(store.channelDir(ch.id), 'comfy', 'picture.json')) && comfy.load(ch.id, 'picture').source === 'built', 'built on first use and kept in <channel>/comfy/picture.json');
    const n0 = srv.state.graphs.length;
    const r2 = await comfy.picture('a seal', { channel: ch, dir: epDir, index: 1, step: 'visuals', width: 576, height: 1024, seed: 4 });
    assert(r2.ok && srv.state.graphs.length === n0 + 1 && one(lastGraph(), 'KSampler').inputs.seed === 4, 'the given seed wins; the stored workflow is reused');
    ch = comfy.setOverrides(ch, 'picture', { steps: 33, sampler: 'euler', cfg: 4 }).channel;
    await comfy.picture('a seal', { channel: ch, dir: epDir, index: 1, step: 'visuals', width: 576, height: 1024 });
    const ks = one(lastGraph(), 'KSampler').inputs;
    assert(ks.steps === 33 && ks.sampler_name === 'euler' && ks.cfg === 4, 'the workflow\'s overrides (steps / sampler / CFG) reach the sampler');

    const h = await comfy.picture('waving', { channel: ch, dir: epDir, index: 2, step: 'visuals', width: 576, height: 1024, host: true, initImage: ref, seed: 9 });
    const hg = lastGraph();
    assert(h.ok && one(hg, 'IPAdapter') && srv.state.uploads.includes(one(hg, 'LoadImage').inputs.image) && one(hg, 'KSampler').inputs.seed === 9, 'host scene: the reference is uploaded and goes through IPAdapter; the host seed');
    const h2 = await comfy.picture('waving', { channel: ch, dir: epDir, index: 3, step: 'visuals', width: 576, height: 1024, host: true, initImage: path.join(TMP, 'nope.png') });
    assert(h2.ok && !one(lastGraph(), 'IPAdapter') && !one(lastGraph(), 'LoadImage'), 'no reference picture yet → the plain picture workflow (seed lock)');
    const th = await comfy.picture('Why whales sing', { channel: ch, dir: epDir, index: 0, step: 'thumbnail', thumbnail: true, width: 1024, height: 576 });
    const tg = lastGraph();
    assert(th.ok && one(tg, 'EmptyLatentImage').inputs.width === 1344 && one(tg, 'ImageUpscaleWithModel') && Object.values(tg).some((n) => n.class_type === 'CLIPTextEncode' && /space on one side for a big title/.test(n.inputs.text)), 'thumbnail: 16:9, upscaled, the prompt leaves room for the title');
    const tw = await comfy.picture('Why whales sing', { channel: ch, dir: epDir, index: 1, step: 'thumbnail', thumbnail: true, width: 1024, height: 576, initImage: ref });
    assert(tw.ok && one(lastGraph(), 'IPAdapter') && one(lastGraph(), 'EmptyLatentImage').inputs.width === 1344, 'the host on the thumbnail: the host workflow at 16:9');

    const c = await comfy.clip({ visual: 'whale', motion: 'the whale turns slowly' }, r.path, { channel: ch, dir: epDir, index: 0, episode: { files: { voice_seconds: [2.4] } }, format: 'shorts' });
    const cg = lastGraph(); const lat = one(cg, 'Wan22ImageToVideoLatent');
    assert(c.ok && /\.mp4$/.test(c.path) && fs.existsSync(c.path) && lat.inputs.length === 57 && lat.inputs.width === 704 && lat.inputs.height === 1280 && Object.values(cg).some((n) => n.class_type === 'CLIPTextEncode' && n.inputs.text === 'the whale turns slowly'), `clip: Wan 2.2 from the scene picture, length from the voice (2.4 s → ${lat && lat.inputs.length} frames at 24 fps), the motion prompt`);
    assert(Math.abs(c.seconds - 2.33) < 0.05, 'the clip length is reported');
    const off = store.saveChannel(Object.assign({}, ch, { comfy: { use: 'current' } })).channel;
    const sk = await comfy.picture('x', { channel: off, dir: epDir, index: 0 });
    assert(!sk.ok && sk.skip, '"the current way" → not asked');
  }

  console.log('\n== 5. ⤓ export / ⤒ import round trip ==');
  {
    const ex = comfy.exportKind(ch.id, 'picture');
    const onDisk = JSON.parse(fs.readFileSync(ex.path, 'utf8'));
    assert(ex.ok && JSON.stringify(onDisk) === JSON.stringify(comfy.load(ch.id, 'picture').workflow) && !onDisk.nodes && Object.values(onDisk).every((n) => n.class_type && n.inputs), 'export: the plain API-format graph (ComfyUI opens it), in the channel\'s comfy/export folder');
    assert(Object.values(onDisk).some((n) => n._meta && n._meta.title === 'AutoInjector · prompt'), 'the nodes AutoInjector fills are titled “AutoInjector · …”');
    // edited in ComfyUI: a different sampler, steps, and an extra preview node; ids kept (ComfyUI keeps them)
    const ed = JSON.parse(JSON.stringify(onDisk));
    const ksId = nodesOf(ed, 'KSampler')[0][0]; const decId = nodesOf(ed, 'VAEDecode')[0][0];
    ed[ksId].inputs.scheduler = 'exponential'; ed['99'] = { class_type: 'PreviewImage', inputs: { images: [decId, 0] } };
    let r = await comfy.importKind(ch.id, 'picture', JSON.stringify(ed));
    assert(r.ok && r.checked && comfy.load(ch.id, 'picture').source === 'imported' && r.workflows.find((w) => w.kind === 'picture').edited, 'import: accepted, checked against ComfyUI, marked as your edited copy');
    await comfy.picture('an edited one', { channel: ch, dir: epDir, index: 5, step: 'visuals', width: 576, height: 1024 });
    assert(one(lastGraph(), 'PreviewImage') && one(lastGraph(), 'KSampler').inputs.scheduler === 'exponential' && Object.values(lastGraph()).some((n) => /an edited one/.test(String(n.inputs.text || ''))), 'the edited workflow is used as it is (not rebuilt); the prompt still reaches it');
    // renumbered (another tool re-saved it): bindings found again by the node titles
    const map = {}; Object.keys(ed).forEach((k, i) => { map[k] = String(200 + i); });
    const ren = {}; for (const [k, n] of Object.entries(ed)) { const ins = {}; for (const [a, v] of Object.entries(n.inputs)) ins[a] = Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' ? [map[v[0]], v[1]] : v; ren[map[k]] = Object.assign({}, n, { inputs: ins }); }
    r = await comfy.importKind(ch.id, 'picture', ren);
    const rec = comfy.load(ch.id, 'picture');
    assert(r.ok && rec.bindings.prompt[0].node === map[onDisk && Object.keys(onDisk).find((k) => onDisk[k]._meta && onDisk[k]._meta.title === 'AutoInjector · prompt')], 'renumbered nodes: the parameters are found again (by the node titles)');
    r = await comfy.importKind(ch.id, 'picture', { nodes: [], links: [], version: 0.4 });
    assert(!r.ok && r.error === 'UI_FORMAT' && /Export \(API\)/.test(r.message), 'ComfyUI\'s normal (UI) save → told to use Export (API)');
    r = await comfy.importKind(ch.id, 'picture', '{ not json');
    assert(!r.ok && r.error === 'BAD_WORKFLOW' && /not valid JSON/.test(r.message), 'not JSON → a plain message');
    const clipRec = (await comfy.ensure(ch, 'clip', srv.info)).record;
    const noImg = JSON.parse(JSON.stringify(clipRec.workflow));
    const ldId = nodesOf(noImg, 'LoadImage')[0][0]; delete noImg[ldId];
    for (const n of Object.values(noImg)) for (const [k, v] of Object.entries(n.inputs)) if (Array.isArray(v) && v[0] === ldId) delete n.inputs[k];
    r = await comfy.importKind(ch.id, 'clip', noImg);
    assert(!r.ok && r.error === 'PARAMS_LOST' && /Load Image/.test(r.message) && comfy.load(ch.id, 'clip').source === 'built', 'the start-picture node removed → refused: "lost where AutoInjector puts the picture it starts from"; the built one stays');
    const alien = JSON.parse(JSON.stringify(clipRec.workflow)); alien['500'] = { class_type: 'FancyUpscaleNode', inputs: { image: [nodesOf(alien, 'VAEDecode')[0][0], 0] } };
    r = await comfy.importKind(ch.id, 'clip', alien);
    assert(!r.ok && r.error === 'DOES_NOT_FIT' && /FancyUpscaleNode/.test(r.message), 'a node this ComfyUI does not have → refused in plain words');
    const noSave = JSON.parse(JSON.stringify(clipRec.workflow)); for (const [k, n] of Object.entries(noSave)) if (/^(SaveVideo|CreateVideo)$/.test(n.class_type)) delete noSave[k];
    r = await comfy.importKind(ch.id, 'clip', noSave);
    assert(!r.ok && r.error === 'NO_OUTPUT', 'a clip workflow that saves no video → refused');
  }

  console.log('\n== 6. the yt:* channels ==');
  {
    const ipc = new Map();
    comfy.register({ handle: (c, f) => ipc.set(c, f) }, { openPath: async () => '' });
    const call = (c, p) => ipc.get(c)({}, p);
    assert(['yt:workflows', 'yt:workflows-rebuild', 'yt:workflow-set', 'yt:workflow-export'].every((c) => ipc.has(c)), 'four channels registered');
    let r = await call('yt:workflows', { channel_id: ch.id });
    assert(r.ok && r.comfy.up && r.comfy.ipadapter && r.comfy.video && r.workflows.length === 4 && r.workflows.find((w) => w.kind === 'picture').edited && r.install.some((i) => /IPAdapter Plus/.test(i.need)), 'yt:workflows: each workflow (the edited one marked), ComfyUI up with IPAdapter + Wan, what to install');
    const pw = r.workflows.find((w) => w.kind === 'host');
    assert(pw.built && pw.nodes.some((n) => n.type === 'IPAdapter') && pw.models.checkpoint && pw.params.includes('image'), 'a workflow\'s nodes, models and parameters are listed');
    r = await call('yt:workflows-rebuild', { channel_id: ch.id });
    assert(r.ok && r.results.length === 4 && r.results.every((x) => x.ok) && !r.workflows.some((w) => w.edited), `⟳ Rebuild: all four built from /object_info (${r.message}); the edited copy replaced`);
    r = await call('yt:workflow-set', { channel_id: ch.id, use: 'current' });
    assert(r.ok && store.getChannel(ch.id).comfy.use === 'current' && /current way/.test(r.message), 'use: "current"');
    r = await call('yt:workflow-set', { channel_id: ch.id, use: 'comfy', kind: 'thumbnail', overrides: { upscale: false, steps: 22 } });
    assert(r.ok && store.getChannel(ch.id).comfy.use === 'comfy' && store.getChannel(ch.id).comfy.overrides.thumbnail.upscale === false && store.getChannel(ch.id).comfy.overrides.thumbnail.steps === 22, 'use + one workflow\'s overrides in one call');
    ch = store.getChannel(ch.id);
    await comfy.picture('t', { channel: ch, dir: epDir, index: 0, step: 'thumbnail', thumbnail: true, width: 1024, height: 576 });
    assert(!one(lastGraph(), 'ImageUpscaleWithModel') && one(lastGraph(), 'KSampler').inputs.steps === 22, 'upscale off → the thumbnail workflow is built again without it');
    r = await call('yt:workflow-set', { channel_id: ch.id, overrides: { steps: 3 } });
    assert(!r.ok && r.error === 'NEED_KIND', 'overrides without a kind → asks which workflow');
    r = await call('yt:workflow-set', { channel_id: ch.id, kind: 'clip', overrides: { steps: null } });
    assert(r.ok, 'a null clears an override');
    const ex = await call('yt:workflow-export', { channel_id: ch.id, kind: 'picture' });
    assert(ex.ok && fs.existsSync(ex.path), 'yt:workflow-export writes the file');
    r = await call('yt:workflow-set', { channel_id: ch.id, kind: 'picture', import_file: ex.path });
    assert(r.ok && r.workflows.find((w) => w.kind === 'picture').edited, 'yt:workflow-set import_file → imported');
    r = await call('yt:workflow-set', { channel_id: ch.id, kind: 'picture', reset: true });
    assert(r.ok && !r.workflows.find((w) => w.kind === 'picture').edited && comfy.load(ch.id, 'picture').source === 'built', 'reset → back to the built workflow');
    r = await call('yt:workflow-set', { channel_id: ch.id, kind: 'picture', import_file: path.join(TMP, 'x.txt') });
    assert(!r.ok && r.error === 'BAD_FILE', 'only a .json file');
    r = await call('yt:workflows', { channel_id: 'ch-none' });
    assert(!r.ok && r.error === 'NO_CHANNEL', 'an unknown channel → NO_CHANNEL');
    r = await call('yt:workflow-set', { channel_id: ch.id, kind: 'sound' });
    assert(!r.ok && r.error === 'BAD_KIND', 'an unknown kind → BAD_KIND');
    const down = C.createYtComfy({ store, log, base: () => null, images: () => fi.api });
    const ipc2 = new Map(); down.register({ handle: (c, f) => ipc2.set(c, f) });
    r = await ipc2.get('yt:workflows-rebuild')({}, { channel_id: ch.id });
    assert(!r.ok && r.error === 'COMFY_DOWN' && /ComfyUI is not running/.test(r.message), 'rebuild with ComfyUI off → a plain "start ComfyUI and press ⟳ Rebuild"');
    r = await ipc2.get('yt:workflows')({}, { channel_id: ch.id });
    assert(r.ok && !r.comfy.up && r.workflows.length === 4, 'yt:workflows still lists the stored workflows with ComfyUI off');
  }

  console.log('\n== 7. the real pipeline + yt-media + ffmpeg use them ==');
  const ai = { ask: async () => ({ ok: false, error: 'NO_AI' }) };
  function prepared(chId, n) {
    const e = store.createEpisode(chId, { topic: 'Whales' }).episode;
    const voice = []; const secs = [];
    for (let i = 0; i < n; i++) { const v = path.join(e.dir, `voice-${i}.wav`); fs.writeFileSync(v, toneWav(1.5)); voice.push(v); secs.push(1.5); }
    const t = new Date().toISOString();
    return store.updateEpisode(e.id, (x) => { x.script = { title: 'Whales', scenes: Array.from({ length: n }, (_, i) => ({ narration: `Whales sing number ${i + 1}.`, visual: `a humpback whale ${i}`, onscreen: '' })) }; x.files = Object.assign({}, x.files, { voice, voice_seconds: secs }); x.steps = { idea: { done_at: t }, script: { done_at: t }, voice: { done_at: t } }; x.state = 'voice'; return x; });
  }
  if (!FF) console.log('  (skipped: no ffmpeg)');
  else {
    const chP = store.saveChannel({ name: 'Pipeline', format: 'shorts', visual: { clips: true }, key_cards: { enabled: false }, shorts_cut: { enabled: false } }).channel;
    const n0 = srv.state.graphs.length; const sd0 = fi.asked.length;
    const pipeline = pipelineLib.createYtPipeline({ store, ai, media: M, mediaDeps: () => ({ ffmpegPath: FF, images: fi.api, log, ytComfy: comfy }), extensions: [comfy.extension], uploader: null, log });
    const ep = prepared(chP.id, 2);
    const r = await pipeline.run(ep.id, { until: 'review' });
    const e = store.getEpisode(ep.id);
    const graphs = srv.state.graphs.slice(n0);
    assert(e.state === 'review' && r.ok !== false, `the episode reaches review (${e.state})`);
    assert(e.files.visual_kinds.every((k) => k === 'clip') && e.files.visuals.every((p) => /clip-\d+\.mp4$/.test(p) && fs.existsSync(p)), 'every scene is a ComfyUI clip (Wan 2.2) made from a ComfyUI picture');
    assert(graphs.filter((g) => one(g, 'SaveImage') && one(g, 'EmptyLatentImage') && one(g, 'EmptyLatentImage').inputs.width === 1024 && one(g, 'EmptyLatentImage').inputs.height === 576).length === 3 && fi.asked.length === sd0, `the thumbnail pictures came from the 16:9 thumbnail workflow; 🎨 Images was not used (${graphs.length} ComfyUI runs)`);
    const pr = await M.probeMedia(e.files.video, { ffmpegPath: FF });
    assert(pr.ok && pr.width === 1080 && pr.height === 1920 && pr.seconds > 2, `a real 1080×1920 video put together from the clips (${pr.seconds} s)`);
    assert(!(e.checks.warnings || []).some((w) => /^COMFY/.test(w.code)), 'no ⚠️ ComfyUI note when everything ran');

    console.log('\n== 8. ComfyUI down / failing → the current way + a ⚠️ note ==');
    const down = C.createYtComfy({ store, log, base: () => null, images: () => fi.api });
    const p2 = pipelineLib.createYtPipeline({ store, ai, media: M, mediaDeps: () => ({ ffmpegPath: FF, images: fi.api, log, ytComfy: down }), extensions: [down.extension], uploader: null, log });
    const chD = store.saveChannel({ name: 'Down', format: 'shorts', key_cards: { enabled: false }, shorts_cut: { enabled: false } }).channel;
    const ep2 = prepared(chD.id, 2);
    const sd1 = fi.asked.length;
    await p2.run(ep2.id, { until: 'review' });
    const e2 = store.getEpisode(ep2.id);
    const w = (e2.checks && e2.checks.warnings) || [];
    assert(e2.state === 'review' && fi.asked.length > sd1, `ComfyUI off: the episode still reaches review (${e2.state}); the pictures came from 🎨 Images`);
    assert(w.some((x) => x.code === 'COMFY_DOWN' && /⚠️ ComfyUI was not running for 2 pictures/.test(x.message)) && w.some((x) => x.code === 'COMFY_DOWN' && /thumbnail/.test(x.message)), `the review shows the ⚠️ notes (${w.filter((x) => /^COMFY/.test(x.code)).map((x) => x.message).join(' | ')})`);
    const bad = await fakeComfyYt({ failWith: 'torch.OutOfMemoryError: CUDA out of memory' });
    const failing = C.createYtComfy({ store, log, base: () => bad.base, images: () => fi.api, pollMs: 20 });
    const vis = await M.makeVisual({ visual: 'a squid' }, { channel: chD, dir: path.join(TMP, 'ep-fail'), index: 0, format: 'shorts', video: 'never' }, { images: fi.api, ytComfy: failing, log });
    const notes = failing.readNotes(path.join(TMP, 'ep-fail'));
    assert(vis.kind === 'picture' && vis.engine === 'sd' && vis.warnings.some((x) => x.code === 'COMFY_FALLBACK') && notes.length === 1 && notes[0].code === 'COMFY_OOM', 'ComfyUI out of memory → the picture is made the current way, with a note');
    const pf = failing.extension.preflight({ dir: path.join(TMP, 'ep-fail') });
    assert(pf.warnings.length === 1 && pf.warnings[0].code === 'COMFY_FALLBACK' && /graphics memory/.test(pf.warnings[0].message), 'its review warning says why');
    const ok2 = C.createYtComfy({ store, log, base: () => srv.base, images: () => fi.api, pollMs: 20 });
    const vis2 = await M.makeVisual({ visual: 'a squid' }, { channel: chD, dir: path.join(TMP, 'ep-fail'), index: 0, format: 'shorts', video: 'never' }, { images: fi.api, ytComfy: ok2, log });
    assert(vis2.engine === 'comfy' && !ok2.readNotes(path.join(TMP, 'ep-fail')).length, 'made again with ComfyUI up → that scene\'s note is gone');
    await bad.close();
  }
  {
    const ac = new AbortController(); ac.abort();
    let code = null; try { await M.makeVisual({ visual: 'x' }, { channel: ch, dir: epDir, index: 0, signal: ac.signal }, { images: fi.api, ytComfy: comfy }); } catch (e) { code = e.code; }
    assert(code === 'CANCELLED', '⏹ Stop still stops');
  }
  console.log('\n== 9. the 🧩 Workflows panel in the 📺 tab (jsdom, the REAL yt-main handlers) ==');
  {
    const Module = require('module');
    const origLoad = Module._load; const mockElectron = require('./mock-electron');
    Module._load = function (request) { if (request === 'electron') return mockElectron; return origLoad.apply(this, arguments); };
    const { JSDOM } = require('jsdom');
    const { installYouTube } = require('../yt-main');
    const UIROOT = path.join(TMP, 'ui-youtube');
    const handlers = {};
    const app = installYouTube({ ipcMain: { handle: (c, fn) => { handlers[c] = fn; } }, root: () => UIROOT, logEvent: log, broadcast: () => {}, askPane: async () => ({ ok: false, error: 'NO_AI' }), paneProblem: () => ({ code: 'TURNED_OFF', say: 'off' }), mediaDeps: () => ({ images: fi.api }), comfyBase: async () => srv.base, openPath: async () => '' });
    assert(['yt:workflows', 'yt:workflows-rebuild', 'yt:workflow-set', 'yt:workflow-export'].every((c) => typeof handlers[c] === 'function'), 'yt-main registers the four channels');
    const inv = (c) => (p) => handlers[c]({}, p);
    const html = fs.readFileSync(path.join(__dirname, '..', 'controls.html'), 'utf8');
    assert(/<script src="yt-comfy-ui\.js"><\/script>[\s\S]*<script src="yt-studio\.js"><\/script>/.test(html), 'controls.html loads yt-comfy-ui.js before yt-studio.js');
    const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
    assert(['yt:workflows"', 'yt:workflows-rebuild"', 'yt:workflow-set"', 'yt:workflow-export"'].every((c) => preload.includes(c)), 'preload.js exposes the four channels');
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/controls.html' });
    const w = dom.window;
    const yt = { channels: () => inv('yt:channels')({}), channelSave: (channel) => inv('yt:channel-save')({ channel }), status: () => inv('yt:status')({}), schedule: (r) => inv('yt:schedule')(r || {}), episodes: (f) => inv('yt:episodes')(f || {}), review: () => inv('yt:review')({}),
      workflows: inv('yt:workflows'), workflowsRebuild: inv('yt:workflows-rebuild'), workflowSet: inv('yt:workflow-set'), workflowExport: inv('yt:workflow-export'), onEvent: () => {}, onEpisode: () => {} };
    w.api = new Proxy({ yt, akoweTab: async () => ({}) }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
    w.confirm = () => true;
    for (const f of ['yt-comfy-ui.js', 'yt-media-studio.js', 'yt-studio.js']) w.eval(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
    const d = w.document; const $ = (id) => d.getElementById(id);
    const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.Event('click', { bubbles: true }));
    const wait = async (fn, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 40)); } return null; };
    const made = await yt.channelSave({ name: 'Panel', format: 'shorts' });
    click('tab-app-youtube'); click('yt-sub-channels');
    await wait(() => d.querySelector('#yt-view-channels .yt-item'));
    click(d.querySelector('#yt-view-channels .yt-item'));
    await wait(() => $('yt-x-comfy'));
    assert($('yt-x-comfy') && $('yt-comfy-use').value === 'comfy' && /Pictures and clips made with/.test($('yt-x-comfy').textContent) && /never fails/.test($('yt-x-comfy').textContent), 'the channel form has 🧩 Workflows: "Pictures and clips made with" (ComfyUI by default) and the honest note');
    $('yt-comfy-use').value = 'current';
    click('btn-yt-ch-save');
    await wait(() => app.store.getChannel(made.channel.id).comfy.use === 'current');
    assert(app.store.getChannel(made.channel.id).comfy.use === 'current', 'saving the channel keeps the choice (the current way)');
    await wait(() => $('yt-comfy-use') && $('yt-comfy-use').value === 'current');
    $('yt-comfy-use').value = 'comfy'; click('btn-yt-ch-save');
    await wait(() => app.store.getChannel(made.channel.id).comfy.use === 'comfy');
    await new Promise((r) => setTimeout(r, 300));
    click(d.querySelector('#yt-view-channels .yt-item'));
    await wait(() => $('yt-comfy-use') && $('yt-comfy-use').value === 'comfy');
    $('yt-x-comfy').open = true; $('yt-x-comfy').dispatchEvent(new w.Event('toggle'));
    await wait(() => $('btn-yt-comfy-rebuild'));
    assert(/ComfyUI is running/.test($('yt-comfy-status').textContent) && /not built yet/.test($('yt-comfy-out').textContent) && /IPAdapter Plus/.test($('yt-comfy-out').textContent), 'opened: ComfyUI is running, nothing built yet, what to install');
    click('btn-yt-comfy-rebuild');
    await wait(() => $('btn-yt-comfy-host-export'));
    const hostCard = d.querySelector('[data-kind="host"]');
    assert(hostCard && /IPAdapter \(same face\)/.test(hostCard.textContent) && /checkpoint/.test(hostCard.textContent) && /image/.test(hostCard.textContent), '⟳ Rebuild: each workflow shows its nodes, models and parameters');
    click('btn-yt-comfy-picture-export');
    await wait(() => /Saved/.test($('yt-notice').textContent));
    assert(fs.readdirSync(path.join(app.store.channelDir(made.channel.id), 'comfy', 'export')).some((f) => /picture\.json$/.test(f)), '⤓ Export writes the JSON');
    $('yt-comfy-picture-steps').value = '31'; $('yt-comfy-picture-upscale').checked = true;
    click('btn-yt-comfy-picture-save');
    await wait(() => (app.store.getChannel(made.channel.id).comfy.overrides.picture || {}).steps === 31);
    const ov = app.store.getChannel(made.channel.id).comfy.overrides.picture;
    assert(ov && ov.steps === 31 && ov.upscale === true, '💾 per-workflow settings saved (steps 31, upscale on)');
    app.stop(); Module._load = origLoad;
  }

  const ours = logs.filter((l) => l.tag === 'yt-comfy');
  assert(ours.length > 5 && ours.every((l) => !/whale|seal|octopus|odile|squid|edited one/i.test(JSON.stringify(l.data))), `the yt-comfy logs carry codes and numbers only (${ours.length} lines)`);
  await srv.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
