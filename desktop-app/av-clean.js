'use strict';
/*
 * av-clean.js — 🧹 clean-up tools for an avatar's pictures (the 🧑‍🎨 gallery's ✂ / ⬆ / 🔲 buttons; channels in
 * av-sheets-main.js):
 *   cutout   a see-through PNG of the person (the background removed) — ComfyUI with a background-removal node
 *            (checked against its live /object_info, the graph validated before it is queued), else Forge / A1111
 *            with the rembg extension; otherwise NO_CUTOUT and plain words on what to install
 *   upscale  the 🎨 Images upscaler already in the app (sd-studio.upscale: A1111 Extras / a ComfyUI upscale model)
 *   crop     to 1:1 (avatar picture 1024²), 9:16 (phone wallpaper 1080×1920) or 16:9 (thumbnail 1280×720), drawn by
 *            the app's own offscreen page renderer (render-image.js) — a cut-out stays see-through
 * Every result is a new picture next to the old one (the original is never changed), recorded with set + from.
 * Pure Node; ctx = { store, lookDeps() (av-main: sd, comfyBase …), draw, image, log, now }. Logs: codes and numbers.
 */
const fs = require('fs');
const path = require('path');
const SB = require('./sd-backends');
const YC = require('./yt-comfy');
const C = require('./av-compose');

const TAG = 'av-clean';
const CROPS = Object.freeze({
  '1:1': { width: 1024, height: 1024, label: 'Square — avatar picture' },
  '9:16': { width: 1080, height: 1920, label: 'Tall — phone wallpaper' },
  '16:9': { width: 1280, height: 720, label: 'Wide — thumbnail' },
});
const CUTOUT_INSTALL = Object.freeze([
  { what: 'ComfyUI: Inspyrenet Rembg', install: 'Custom node "ComfyUI-Inspyrenet-Rembg" (john-mnz, https://github.com/john-mnz/ComfyUI-Inspyrenet-Rembg) — install it with ComfyUI-Manager; it downloads its own model (Python transparent-background).' },
  { what: 'ComfyUI: ComfyUI_essentials', install: 'Custom node "ComfyUI_essentials" (cubiq, https://github.com/cubiq/ComfyUI_essentials) + Python "rembg" — the Remove Background node.' },
  { what: 'Forge / A1111: rembg', install: 'The extension "stable-diffusion-webui-rembg" (AUTOMATIC1111, https://github.com/AUTOMATIC1111/stable-diffusion-webui-rembg) — Extensions → Install from URL, then restart the WebUI.' },
]);

function fail(code, message) { const e = new Error(message); e.code = code; throw e; }
const logger = (ctx) => (d) => { try { if (ctx && typeof ctx.log === 'function') ctx.log(TAG, d); } catch (_) {} };
const nowOf = (ctx) => (ctx && typeof ctx.now === 'function' ? ctx.now() : Date.now());
async function resolve(v) { try { return typeof v === 'function' ? await v() : v; } catch (_) { return null; } }

/** Width × height of a PNG or JPEG from its header (no image library). → { width, height } | null */
function sizeOf(file) {
  let b;
  try { const fd = fs.openSync(file, 'r'); b = Buffer.alloc(65536); const n = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd); b = b.slice(0, n); } catch (_) { return null; }
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1]; const len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      i += 2 + len;
    }
  }
  return null;
}

// ------------------------------------------------------------------ what is installed
/** ComfyUI's /object_info and the A1111 base (the 🎨 Images engine). → { comfy: {base, info} | null, a1111: base | null, sd } */
async function probe(deps) {
  const d = deps || {};
  const out = { comfy: null, a1111: null, sd: d.sd || null, status: null };
  const cb = await resolve(d.comfyBase);
  const base = cb ? SB.baseOf(cb) : '';
  if (base) { const r = await SB.getJson(`${base}/object_info`, 20000); if (r.ok && r.json && typeof r.json === 'object') out.comfy = { base, info: r.json }; }
  try { out.status = d.sd && typeof d.sd.status === 'function' ? await d.sd.status() : null; } catch (_) { out.status = null; }
  const st = out.status;
  if (st && st.backend === 'a1111' && (st.base || st.endpoint)) out.a1111 = SB.baseOf(st.base || st.endpoint) || null;
  if (!out.comfy && st && st.backend === 'comfy' && (st.base || st.endpoint)) {
    const b = SB.baseOf(st.base || st.endpoint);
    const r = await SB.getJson(`${b}/object_info`, 20000);
    if (r.ok && r.json && typeof r.json === 'object') out.comfy = { base: b, info: r.json };
  }
  return out;
}
/** The background-removal route ComfyUI offers: inspyrenet | essentials | bria | null */
function comfyCutoutRoute(info) {
  if (!info) return null;
  const base = ['LoadImage', 'SaveImage'];
  if (YC.has(info, ...base, 'InspyrenetRembg')) return 'inspyrenet';
  if (YC.has(info, ...base, 'RemBGSession+', 'ImageRemoveBackground+', 'InvertMask', 'JoinImageWithAlpha')) return 'essentials';
  if (YC.has(info, ...base, 'BRIA_RMBG_ModelLoader_Zho', 'BRIA_RMBG_Zho')) return 'bria';
  return null;
}
const ROUTE_LABEL = { inspyrenet: 'ComfyUI · Inspyrenet', essentials: 'ComfyUI · rembg (essentials)', bria: 'ComfyUI · BRIA RMBG', a1111: 'Forge / A1111 · rembg' };
async function a1111HasRembg(base) {
  if (!base) return false;
  const r = await SB.getJson(`${base}/openapi.json`, 15000);
  return !!(r.ok && r.json && r.json.paths && r.json.paths['/rembg']);
}
/** What the clean-up tools can do here. → { cutout: {available, how, label, install[]}, upscale: {available, why}, crop: {available}, crops } */
async function capabilities(deps, ctx) {
  const pr = await probe(deps);
  const route = comfyCutoutRoute(pr.comfy && pr.comfy.info) || ((await a1111HasRembg(pr.a1111)) ? 'a1111' : null);
  const sd = pr.sd;
  return {
    cutout: route ? { available: true, how: route, label: ROUTE_LABEL[route] } : { available: false, why: pr.comfy || pr.a1111 ? 'No background-removal node or extension is installed.' : 'No Stable Diffusion app (ComfyUI or Forge / A1111) is connected.', install: CUTOUT_INSTALL.slice() },
    upscale: sd && typeof sd.upscale === 'function' ? { available: !!(pr.comfy || pr.a1111 || (pr.status && pr.status.connected !== false && pr.status.backend)), why: pr.comfy || pr.a1111 ? '' : 'Connect ComfyUI or Forge / A1111 in 🎨 Images first.' } : { available: false, why: 'The 🎨 Images upscaler is not available in this build.' },
    crop: { available: !!(ctx && typeof ctx.draw === 'function'), why: ctx && typeof ctx.draw === 'function' ? '' : 'Needs the AutoInjector window.' },
    crops: Object.entries(CROPS).map(([k, v]) => ({ aspect: k, width: v.width, height: v.height, label: v.label })),
  };
}

// ------------------------------------------------------------------ the picture these work on
function pictureOf(ctx, id, renderId) {
  const a = ctx.store.get(String(id || ''));
  if (!a) fail('NO_AVATAR', 'That avatar was not found.');
  const r = a.renders.find((x) => x.id === renderId);
  if (!r) fail('NO_RENDER', 'That picture was not found.');
  if (!C.isFile(r.path)) fail('BAD_IMAGE', 'That picture\'s file is gone (moved or deleted?).');
  return { a, r };
}
function outPath(ctx, id, src, suffix) {
  const dir = ctx.store.rendersDir(id); fs.mkdirSync(dir, { recursive: true });
  const stem = path.basename(src).replace(/\.[^.]+$/, '').replace(/-(cutout|x\d|1x1|9x16|16x9)(-\d+)?$/g, '').slice(0, 80);
  let p = path.join(dir, `${stem}-${suffix}.png`); let n = 2;
  while (fs.existsSync(p)) p = path.join(dir, `${stem}-${suffix}-${n++}.png`);
  return p;
}
function record(ctx, id, r, file, set, method, extra) {
  const keep = {};
  for (const k of ['outfit', 'pose', 'place', 'expression', 'camera', 'lighting', 'style', 'seed']) if (r[k] != null) keep[k] = r[k];
  const s = ctx.store.addRender(id, Object.assign(keep, { path: file, set, from: r.id, method, same: r.same }, extra || {}));
  if (!s || !s.ok) fail('NOT_SAVED', 'The picture was made but could not be added to the gallery.');
  return s.render;
}

// ------------------------------------------------------------------ ✂ cut-out
async function cutout(id, renderId, o = {}, ctx) {
  const log = logger(ctx); const t0 = nowOf(ctx);
  const { r } = pictureOf(ctx, id, renderId);
  const pr = await probe(ctx.lookDeps ? ctx.lookDeps() : {});
  const route = comfyCutoutRoute(pr.comfy && pr.comfy.info) || ((await a1111HasRembg(pr.a1111)) ? 'a1111' : null);
  if (!route) { log({ op: 'cutout', error: 'NO_CUTOUT' }); const e = new Error('No way to remove the background is installed. Install one: "ComfyUI-Inspyrenet-Rembg" or "ComfyUI_essentials" (+ Python rembg) in ComfyUI (ComfyUI-Manager), or the "stable-diffusion-webui-rembg" extension in Forge / A1111 — 🗂 Sheets & tools shows the details.'); e.code = 'NO_CUTOUT'; e.install = CUTOUT_INSTALL; throw e; }
  const b64 = fs.readFileSync(r.path).toString('base64');
  let buf;
  if (route === 'a1111') {
    const res = await SB.postJson(`${pr.a1111}/rembg`, { input_image: b64, model: 'u2net', return_mask: false, alpha_matting: false }, 180000);
    if (!res.ok || !res.json || !res.json.image) fail('CUTOUT_FAILED', 'The WebUI could not remove the background.');
    buf = Buffer.from(String(res.json.image).replace(/^data:[^,]*,/, ''), 'base64');
  } else {
    const { base, info } = pr.comfy;
    const up = await SB.comfyUpload(base, b64, `avatar-cut-${Date.now().toString(36)}.png`);
    if (!up.ok) fail('UPLOAD_FAILED', up.message || 'ComfyUI did not take the picture.');
    const G = YC.newGraph(info);
    try {
      const img = [G.add('LoadImage', { image: up.name }, 'AutoInjector · the picture'), 0];
      let out;
      if (route === 'inspyrenet') out = [G.add('InspyrenetRembg', { image: img }, 'AutoInjector · remove the background'), 0];
      else if (route === 'bria') { const m = G.add('BRIA_RMBG_ModelLoader_Zho', {}, 'BRIA model'); out = [G.add('BRIA_RMBG_Zho', { rmbgmodel: [m, 0], image: img }, 'AutoInjector · remove the background'), 0]; }
      else {
        const sess = G.add('RemBGSession+', {}, 'rembg');
        const rb = G.add('ImageRemoveBackground+', { rembg_session: [sess, 0], image: img }, 'AutoInjector · remove the background');
        const inv = G.add('InvertMask', { mask: [rb, 1] }, 'mask → see-through');
        out = [G.add('JoinImageWithAlpha', { image: [rb, 0], alpha: [inv, 0] }, 'AutoInjector · see-through picture'), 0];
      }
      G.add('SaveImage', { images: out, filename_prefix: 'AutoInjector/avatars-cutout' }, 'Save');
    } catch (e) { if (e instanceof YC.BuildError) fail(e.code, e.message); throw e; }
    const v = YC.validateGraph(G.g, info);
    if (!v.ok) fail('BUILD_INVALID', `The ComfyUI workflow did not check out: ${v.problems[0].message}`);
    const res = await YC.runGraph(base, G.g, { timeoutMs: 5 * 60000, pollMs: (ctx && ctx.pollMs) || 700, signal: o.signal });
    if (!res.ok) fail(res.code || 'COMFY_FAILED', res.message || 'ComfyUI could not remove the background.');
    buf = res.files[0].buffer;
  }
  if (!buf || buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) fail('CUTOUT_FAILED', 'The cut-out did not come back as a PNG picture.');
  const file = outPath(ctx, id, r.path, 'cutout');
  fs.writeFileSync(file, buf);
  const render = record(ctx, id, r, file, 'cutout', `Cut-out (${ROUTE_LABEL[route]})`);
  log({ op: 'cutout', route, bytes: buf.length, ms: nowOf(ctx) - t0 });
  return { ok: true, id, render, path: file, how: route, label: ROUTE_LABEL[route], message: 'Cut out — a see-through PNG next to the original.' };
}

// ------------------------------------------------------------------ ⬆ upscale (the 🎨 Images upscaler)
async function upscale(id, renderId, o = {}, ctx) {
  const log = logger(ctx); const t0 = nowOf(ctx);
  const { r } = pictureOf(ctx, id, renderId);
  const sd = (ctx.lookDeps ? ctx.lookDeps() : {}).sd;
  if (!sd || typeof sd.upscale !== 'function') fail('NO_UPSCALER', 'The 🎨 Images upscaler is not available — connect ComfyUI or Forge / A1111 in 🎨 Images.');
  const factor = Math.max(1.5, Math.min(4, Number(o.factor) || 2));
  const req = { image: r.path, factor };
  if (o.upscaler) req.upscaler = String(o.upscaler).slice(0, 200);
  const res = await sd.upscale(req, 'avatars');
  if (!res || !res.ok) fail((res && (res.error || res.code)) || 'UPSCALE_FAILED', (res && res.message) || 'The picture could not be upscaled.');
  const made = res.images && res.images[0] && res.images[0].path;
  if (!made || !C.isFile(made)) fail('NO_IMAGE', 'The upscaled picture was made but AutoInjector could not find the file.');
  const file = outPath(ctx, id, r.path, `x${String(factor).replace('.', '_')}`);
  fs.copyFileSync(made, file);
  const render = record(ctx, id, r, file, 'upscale', `Upscaled ×${factor}${res.params && res.params.upscaler ? ` (${String(res.params.upscaler).slice(0, 60)})` : ''}`);
  log({ op: 'upscale', factor, ms: nowOf(ctx) - t0 });
  return { ok: true, id, render, path: file, factor, message: `Upscaled ×${factor} — the new picture is next to the original.` };
}

// ------------------------------------------------------------------ 🔲 crop to a use
async function crop(id, renderId, o = {}, ctx) {
  const log = logger(ctx);
  const { r } = pictureOf(ctx, id, renderId);
  const c = CROPS[o.aspect];
  if (!c) fail('BAD_ASPECT', `Shapes: ${Object.keys(CROPS).join(', ')}.`);
  if (!ctx || typeof ctx.draw !== 'function') fail('NO_DRAW', 'Cropping needs the AutoInjector window — open the app and try again.');
  const src = C.dataUri(r.path, ctx.image, { maxSide: 2048, alpha: /\.png$/i.test(r.path) });
  if (!src) fail('BAD_IMAGE', 'That picture could not be read.');
  const svg = C.cropSvg(src, sizeOf(r.path), c.width, c.height);
  const res = await ctx.draw({ svg, width: c.width, height: c.height, format: 'png' });
  if (!res || !res.ok) fail((res && (res.error || res.code)) || 'DRAW_FAILED', (res && res.message) || 'The picture could not be cropped.');
  const file = outPath(ctx, id, r.path, o.aspect.replace(':', 'x'));
  C.saveBase64(res.imageBase64, file);
  const render = record(ctx, id, r, file, 'crop', `Cropped ${o.aspect} (${c.label.split(' — ')[1]})`, { aspect: o.aspect });
  log({ op: 'crop', aspect: o.aspect });
  return { ok: true, id, render, path: file, aspect: o.aspect, width: c.width, height: c.height, message: `Cropped to ${o.aspect} (${c.width}×${c.height}) — ${c.label.split(' — ')[1]}.` };
}

module.exports = { capabilities, cutout, upscale, crop, probe, comfyCutoutRoute, sizeOf, CROPS, CUTOUT_INSTALL, ROUTE_LABEL };
