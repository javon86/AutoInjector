'use strict';
// test/av-sheets.test.js — 🗂 the Sheets & tools of 🧑‍🎨 Avatars through the REAL av-main.js handlers (a fake ipcMain;
// a test stand-in for av-look's render / samePerson, the real av-look graph helpers for group scenes; the page
// renderer / PDF printer / nativeImage are fakes that record what they were asked to draw):
//   the palette from pixels · escaping · 🧾 model sheet (turnaround + expressions made, PNG + PDF, used again next
//   time) · 🙂 3×3 expression sheet · 👗 lookbook · 👶🧓 life stages (preview, linked variants, honest words) ·
//   🔲 crop · ⬆ upscale · ✂ cut-out (none installed → what to install; a fake ComfyUI with Inspyrenet, then with
//   ComfyUI_essentials — the graphs are validated) · 👥 group scenes (composite fallback, said so; one real scene
//   on a fake ComfyUI with IP-Adapter — one face route per person) · 📸 photo shoot queue (idle rule, best pick,
//   stop / restart / resume, a paused shoot) · logs without words.                 Run: node test/av-sheets.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const Module = require('module');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(20); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-sheets-'));
process.env.AUTOINJECTOR_AV_SHOOT_TICK_MS = '40';

// ---- real little PNGs (+ their pixels for the fake nativeImage)
const PIX = new Map();
function crc32(buf) { let c, crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); }
function pngBuf(w, h, fn) {
  const raw = Buffer.alloc((w * 4 + 1) * h); const bgra = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; for (let x = 0; x < w; x++) { const [r, g, b, a] = fn(x, y); const o = y * (w * 4 + 1) + 1 + x * 4; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a == null ? 255 : a; const q = (y * w + x) * 4; bgra[q] = b; bgra[q + 1] = g; bgra[q + 2] = r; bgra[q + 3] = a == null ? 255 : a; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return { buf: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]), bgra };
}
// a "person": grey background, a red coat block, blue hair
const personPix = (x, y) => (x > 8 && x < 24 && y > 14 ? [200, 30, 30] : x > 10 && x < 22 && y < 8 ? [20, 40, 190] : [205, 205, 205]);
let pn = 0;
function png(dir, name, w = 32, h = 48, fn = personPix) { fs.mkdirSync(dir, { recursive: true }); const p = path.join(dir, name || `p-${++pn}.png`); const x = pngBuf(w, h, fn); fs.writeFileSync(p, x.buf); PIX.set(p, { w, h, bgra: x.bgra, buf: x.buf }); return p; }
const TINY = pngBuf(4, 4, () => [10, 200, 10]).buf;

// ---- fakes: the page renderer, the PDF printer, nativeImage
const draws = [], prints = [];
const renderImage = () => ({ render: async (b) => { draws.push(b); return { ok: true, format: 'png', imageBase64: TINY.toString('base64'), width: b.width, height: b.height }; } });
const renderPdf = () => ({ render: async (b) => { prints.push(b); return { ok: true, pdfBase64: Buffer.from('%PDF-1.4 fake').toString('base64') }; } });
function fakeImg(p) {
  const d = PIX.get(p) || { w: 4, h: 4, bgra: Buffer.alloc(64, 128), buf: fs.readFileSync(p) };
  const self = { isEmpty: () => false, getSize: () => ({ width: d.w, height: d.h }), resize: () => self, toPNG: () => d.buf, toJPEG: () => d.buf, toBitmap: () => d.bgra };
  return self;
}
const nativeImage = { createFromPath: (p) => fakeImg(p) };

// ---- av-look stand-in (render + same-person); the graph helpers are the real ones
const realLook = require('../av-look');
const renderCalls = [];
let scoreSeq = [];
let renderFail = null;
const fakeLook = {
  capabilities: async () => ({ method: 'seed', available: ['seed'], missing: [] }),
  makeReferences: async () => [],
  render: async (a, o, deps) => {
    renderCalls.push({ id: a.id, o });
    if (renderFail) { const e = new Error(renderFail.message); e.code = renderFail.code; throw e; }
    const p = png(path.join(deps.root, a.id, 'renders'));
    const s = scoreSeq.length ? scoreSeq.shift() : 0.8;
    return { ok: true, path: p, method: 'seed', seed: 1, same: { score: s, ok: s >= 0.6, by: 'judge' } };
  },
  samePerson: async () => ({ score: 0.8, ok: true, by: 'judge' }),
  comfyMethod: realLook.comfyMethod, sizeFor: realLook.sizeFor, buildPrompt: realLook.buildPrompt,
};
const origLoad = Module._load;
Module._load = function (request, parent) {
  if (parent && /av-main\.js$/.test(parent.filename || '')) { if (request === './av-look') return fakeLook; if (request === './av-use') { const e = new Error("Cannot find module './av-use'"); e.code = 'MODULE_NOT_FOUND'; throw e; } }
  return origLoad.apply(this, arguments);
};
const { installAvatars } = require('../av-main');
const C = require('../av-compose');

// ---- a fake ComfyUI (object_info decides the routes)
const S = (t, o) => (o ? [t, o] : [t]);
const N = (req, out, extra) => Object.assign({ input: { required: req, optional: (extra && extra.optional) || {} }, output: out, output_node: !!(extra && extra.output_node) }, {});
const BASE_NODES = {
  CheckpointLoaderSimple: N({ ckpt_name: [['dreamshaper_8.safetensors']] }, ['MODEL', 'CLIP', 'VAE']),
  CLIPTextEncode: N({ text: S('STRING', { multiline: true }), clip: S('CLIP') }, ['CONDITIONING']),
  EmptyLatentImage: N({ width: S('INT', { default: 512, min: 16 }), height: S('INT', { default: 512, min: 16 }), batch_size: S('INT', { default: 1, min: 1 }) }, ['LATENT']),
  KSampler: N({ model: S('MODEL'), seed: S('INT', { default: 0 }), steps: S('INT', { default: 20 }), cfg: S('FLOAT', { default: 7 }), sampler_name: [['euler', 'dpmpp_2m']], scheduler: [['normal', 'karras']], positive: S('CONDITIONING'), negative: S('CONDITIONING'), latent_image: S('LATENT'), denoise: S('FLOAT', { default: 1 }) }, ['LATENT']),
  VAEDecode: N({ samples: S('LATENT'), vae: S('VAE') }, ['IMAGE']),
  SaveImage: N({ images: S('IMAGE'), filename_prefix: S('STRING', { default: 'ComfyUI' }) }, [], { output_node: true }),
  LoadImage: N({ image: [['x.png'], { image_upload: true }] }, ['IMAGE', 'MASK']),
};
const REGIONAL = {
  SolidMask: N({ value: S('FLOAT', { default: 1 }), width: S('INT', { default: 512 }), height: S('INT', { default: 512 }) }, ['MASK']),
  MaskComposite: N({ destination: S('MASK'), source: S('MASK'), x: S('INT', { default: 0 }), y: S('INT', { default: 0 }), operation: [['multiply', 'add', 'subtract']] }, ['MASK']),
  ConditioningSetMask: N({ conditioning: S('CONDITIONING'), mask: S('MASK'), strength: S('FLOAT', { default: 1 }), set_cond_area: [['default', 'mask bounds']] }, ['CONDITIONING']),
  ConditioningCombine: N({ conditioning_1: S('CONDITIONING'), conditioning_2: S('CONDITIONING') }, ['CONDITIONING']),
  IPAdapterUnifiedLoader: N({ model: S('MODEL'), preset: [['LIGHT - SD1.5 only (low strength)', 'STANDARD (medium strength)', 'PLUS FACE (portraits)']] }, ['MODEL', 'IPADAPTER'], { optional: { ipadapter: S('IPADAPTER') } }),
  IPAdapterAdvanced: N({ model: S('MODEL'), ipadapter: S('IPADAPTER'), image: S('IMAGE'), weight: S('FLOAT', { default: 1 }), weight_type: [['linear', 'ease in']], combine_embeds: [['concat', 'add']], start_at: S('FLOAT', { default: 0 }), end_at: S('FLOAT', { default: 1 }), embeds_scaling: [['V only', 'K+V']] }, ['MODEL'], { optional: { image_negative: S('IMAGE'), attn_mask: S('MASK'), clip_vision: S('CLIP_VISION') } }),
  IPAdapterModelLoader: N({ ipadapter_file: [['ip-adapter-plus-face_sd15.safetensors']] }, ['IPADAPTER']),
  CLIPVisionLoader: N({ clip_name: [['CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors']] }, ['CLIP_VISION']),
};
const INSPYRENET = { InspyrenetRembg: N({ image: S('IMAGE'), torchscript_jit: [['default', 'on']] }, ['IMAGE', 'MASK']) };
const ESSENTIALS = {
  'RemBGSession+': N({ model: [['u2net: general purpose', 'isnet-anime: anime illustrations']], providers: [['CPU', 'CUDA']] }, ['REMBG_SESSION']),
  'ImageRemoveBackground+': N({ rembg_session: S('REMBG_SESSION'), image: S('IMAGE') }, ['IMAGE', 'MASK']),
  InvertMask: N({ mask: S('MASK') }, ['MASK']),
  JoinImageWithAlpha: N({ image: S('IMAGE'), alpha: S('MASK') }, ['IMAGE']),
};
let comfyInfo = BASE_NODES; const comfyGraphs = []; let uploads = 0;
const comfy = http.createServer((req, res) => {
  let body = []; req.on('data', (c) => body.push(c)); req.on('end', () => {
    body = Buffer.concat(body);
    const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/object_info') return json(comfyInfo);
    if (req.url === '/upload/image') { uploads++; return json({ name: `up-${uploads}.png`, subfolder: '', type: 'input' }); }
    if (req.url === '/prompt') { comfyGraphs.push(JSON.parse(body.toString()).prompt); return json({ prompt_id: `p${comfyGraphs.length}` }); }
    if (req.url.startsWith('/history/')) { const id = decodeURIComponent(req.url.split('/')[2]); return json({ [id]: { status: { completed: true, status_str: 'success', messages: [] }, outputs: { 9: { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } }); }
    if (req.url.startsWith('/view')) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(TINY); }
    res.writeHead(404); res.end('{}');
  });
});

// ---- the app part under test
let comfyBase = null; let sdFake = null; let idle = true;
const handlers = {}; const events = []; const logs = []; const opened = [];
installAvatars({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => TMP,
  logEvent: (k, d) => logs.push(JSON.stringify([k, d])), broadcast: (ch, p) => events.push(Object.assign({ ch }, p)),
  comfyBase: () => comfyBase, sd: () => sdFake, renderImage, renderPdf, nativeImage: () => nativeImage, isIdle: () => idle, openPath: async (p) => { opened.push(p); return ''; },
});
const inv = (ch) => (p) => handlers[ch]({}, p || {});

(async () => {
  await new Promise((r) => comfy.listen(0, '127.0.0.1', r));
  const COMFY = `http://127.0.0.1:${comfy.address().port}`;

  console.log('— pieces');
  {
    const p = png(path.join(TMP, 'loose'), 'pal.png');
    const d = PIX.get(p);
    const pal = C.paletteFromPixels({ width: d.w, height: d.h, data: d.bgra, order: 'bgra' });
    assert(pal.length >= 2 && pal[0].hex === '#c81e1e', `the palette leads with the coat colour (${pal.map((x) => x.hex).join(' ')})`);
    assert(pal.some((x) => x.hex === '#1428be') && !pal.some((x) => x.hex === '#cdcdcd'), 'the hair colour is in it; the grey background is left out');
    const html = C.modelSheetHtml({ name: '<img src=x onerror=alert(1)>', tagline: '"><script>', views: [], expressions: [], outfits: [], palette: [{ hex: 'red;}</style><script>' }], facts: [['Wants', '<b>x</b>']] });
    assert(!/<img src=x/.test(html) && !/<script>/.test(html) && !/<b>x<\/b>/.test(html), 'every word in a sheet is escaped (and a bad colour never reaches the CSS)');
    assert(require('../av-clean').sizeOf(p).width === 32, 'sizeOf reads a PNG header');
    const sv = C.cropSvg('data:image/png;base64,AAAA', { width: 32, height: 48 }, 1024, 1024);
    assert(/xMidYMin slice/.test(sv), 'a tall picture cropped square keeps its top (the face)');
  }

  console.log('— 🗂 the tools');
  const mk = await inv('av:save')({ name: 'Mara', profile: { identity: { name: 'Mara', age: '34', role: 'lighthouse keeper' }, identity_text: 'freckled, red hair, a thin scar over the left brow', appearance: { physique: 'tall and wiry', hair: 'red' } } });
  const id = mk.avatar.id;
  const ref = png(path.join(TMP, id, 'refs'), 'front.png');
  await inv('av:ref-set')({ id, path: ref }); // not in refs yet → add it the store way
  const a0 = await inv('av:get')({ id });
  if (!a0.avatar.look.refs.length) { const st = require('../av-store').createAvStore({ root: TMP }); st.addRef(id, { path: ref, view: 'front', main: true }); }
  const t = await inv('av:tools')({ id });
  assert(t.ok && t.draw && t.pdf && t.palette, 'av:tools: sheets, PDF and the palette are ready');
  assert(t.clean.cutout.available === false && t.clean.cutout.install.some((x) => /Inspyrenet/.test(x.what)), 'no cut-out node → it says what to install');
  assert(t.clean.crops.map((c) => c.aspect).join() === '1:1,9:16,16:9', 'the crop shapes for the uses');
  assert(t.stages.length === 4 && t.expressions.length === 9, 'the stages and the nine expressions');

  console.log('— 🧾 model sheet');
  renderCalls.length = 0; draws.length = 0; prints.length = 0;
  const ms = await inv('av:model-sheet')({ id, wait: true });
  assert(ms.ok && ms.made === 8, `made the 4 turnaround views and 4 expressions first (${ms.made}) ${ms.message || ms.error}`);
  assert(renderCalls.filter((c) => c.o.camera === 'full body').length === 4 && renderCalls.some((c) => /side profile/.test(c.o.pose)), 'the turnaround: full body, front / three-quarter / side / back');
  assert(ms.render && ms.render.set === 'sheet' && fs.existsSync(ms.png) && fs.existsSync(ms.pdf), 'the sheet: a PNG and a PDF, in the gallery as set "sheet"');
  assert(draws[0].width === 2244 && /c81e1e/.test(draws[0].html) && /Turnaround/.test(draws[0].html), 'drawn at 2× with the palette read from the reference');
  assert(prints[0].pageSize === 'A4' && prints[0].landscape === true && /@page/.test(prints[0].html), 'the PDF: A4 landscape');
  assert(/tall and wiry/.test(draws[0].html) && /thin scar/.test(draws[0].html), 'height & build and the 🔒 identity are on it');
  const a1 = (await inv('av:get')({ id })).avatar;
  assert(a1.renders.filter((r) => r.set === 'turnaround').length === 4 && a1.renders.filter((r) => r.set === 'expressions').length === 4, 'the made pictures are tagged (turnaround, expressions)');
  const ms2 = await inv('av:model-sheet')({ id, wait: true });
  assert(ms2.ok && ms2.made === 0, 'next time the pictures that fit are used again (nothing new made)');
  const op = await inv('av:open')({ id, render_id: ms.render.id, pdf: true });
  assert(op.ok && /\.pdf$/.test(opened[0]), 'av:open opens the sheet\'s PDF');

  console.log('— 🙂 expression sheet');
  renderCalls.length = 0; draws.length = 0;
  const ex = await inv('av:expressions')({ id, wait: true });
  assert(ex.ok && ex.made === 5 && ex.expressions.length === 9, `9 faces, the 4 made before used again (made ${ex.made})`);
  assert(renderCalls.every((c) => c.o.camera === 'close-up of the face'), 'close-ups');
  assert(/grid-template-columns:repeat\(3/.test(draws[0].html) && /thoughtful/.test(draws[0].html), 'a 3 × 3 grid with the labels');
  assert(ex.render.set === 'expression-sheet', 'in the gallery as the expression sheet');

  console.log('— 👗 lookbook');
  const nob = await inv('av:lookbook')({ id, wait: true });
  assert(!nob.ok && nob.error === 'NO_OUTFITS', 'no saved outfits → plain words');
  await inv('av:preset-save')({ id, kind: 'wardrobe', preset: { name: 'storm gear', text: 'a yellow rain coat and rubber boots' } });
  await inv('av:preset-save')({ id, kind: 'wardrobe', preset: { name: 'Sunday best', text: 'a green wool dress' } });
  renderCalls.length = 0; prints.length = 0;
  const lb = await inv('av:lookbook')({ id, wait: true });
  assert(lb.ok && lb.made === 2 && fs.existsSync(lb.pdf), 'every saved outfit, PNG + PDF');
  assert(renderCalls.every((c) => c.o.camera === 'full body') && renderCalls.some((c) => /yellow rain coat/.test(c.o.outfit)), 'full body, the outfit preset\'s words');
  assert(prints[0].landscape === false && /storm gear/.test(prints[0].html), 'the PDF: A4 portrait with the outfit names');

  console.log('— 👶🧓 life stages');
  const pv = await inv('av:life-stages')({ id, stages: ['child', 'elder'], preview: true });
  assert(pv.ok && pv.preview && /child of about 8/.test(pv.stages[0].identity_text) && /thin scar/.test(pv.stages[0].identity_text), 'preview: the age said honestly, the identity kept');
  const before = (await inv('av:list')()).avatars.length;
  const ls = await inv('av:life-stages')({ id, stages: ['child', { key: 'elder', age: 80 }], wait: true });
  assert(ls.ok && ls.stages.length === 2 && (await inv('av:list')()).avatars.length === before + 2, `two linked avatars made (${ls.message || ls.error})`);
  const child = (await inv('av:get')({ id: ls.stages[0].id })).avatar;
  const elder = (await inv('av:get')({ id: ls.stages[1].id })).avatar;
  assert(child.stage.of === id && child.profile.identity.age === '8' && /child's build/.test(child.profile.appearance.physique), 'the child: linked, age 8, a child\'s build');
  assert(elder.profile.identity.age === '80' && /elderly/.test(elder.profile.identity_text), 'the elder: the age asked for');
  assert(child.sources.identity_text === 'user' && child.wardrobe.length === 2, 'the words count as the user\'s; the outfits come along');
  assert(!child.look.refs.length, 'a child does not start from the grown-up face unless asked');
  const orig = (await inv('av:get')({ id })).avatar;
  assert(orig.stages.length === 2 && orig.stages.some((s) => s.label === 'Elder'), 'the original lists its stages');
  const again = await inv('av:life-stages')({ id, stages: ['child'], wait: true });
  assert(again.ok && again.stages[0].existed, 'a stage that is there is not made twice');
  const ad = await inv('av:life-stages')({ id, stages: ['adult'], wait: true });
  const adult = (await inv('av:get')({ id: ad.stages[0].id })).avatar;
  assert(adult.look.refs.length === 1 && adult.look.refs[0].main && adult.profile.identity.age === '34', 'the adult stage starts from the face picture and keeps the age');
  const nested = await inv('av:life-stages')({ id: child.id, stages: ['elder'], wait: true });
  assert(!nested.ok && nested.error === 'IS_A_STAGE', 'stages are made from the original');

  console.log('— 🔲 ⬆ ✂ clean-up');
  const pic = (await inv('av:get')({ id })).avatar.renders.find((r) => r.set === 'lookbook');
  draws.length = 0;
  const cr = await inv('av:crop')({ id, render_id: pic.id, aspect: '9:16' });
  assert(cr.ok && cr.render.set === 'crop' && cr.render.from === pic.id && draws[0].width === 1080 && draws[0].height === 1920 && /<svg/.test(draws[0].svg), 'crop 9:16 → 1080×1920 through SVG, a new picture from the old');
  assert((await inv('av:crop')({ id, render_id: pic.id, aspect: '4:5' })).error === 'BAD_ASPECT', 'an unknown shape is refused');
  const nu = await inv('av:upscale')({ id, render_id: pic.id, wait: true });
  assert(!nu.ok && nu.error === 'NO_UPSCALER', 'no 🎨 Images upscaler → plain words');
  sdFake = { status: async () => ({ backend: 'a1111', connected: true }), upscale: async (req) => { const p = png(path.join(TMP, 'sd-out'), 'up.png'); return { ok: true, images: [{ path: p }], params: { upscaler: 'R-ESRGAN 4x+' }, _req: req }; } };
  const up = await inv('av:upscale')({ id, render_id: pic.id, factor: 2, wait: true });
  assert(up.ok && up.render.set === 'upscale' && /-x2\.png$/.test(up.path) && fs.existsSync(up.path), 'upscaled ×2 by the 🎨 Images upscaler, next to the original');
  sdFake = null;
  const nc = await inv('av:cutout')({ id, render_id: pic.id, wait: true });
  assert(!nc.ok && nc.error === 'NO_CUTOUT' && /Inspyrenet/.test(nc.message) && /rembg/.test(nc.message), 'no background remover → what to install, in plain words');
  comfyBase = COMFY; comfyInfo = Object.assign({}, BASE_NODES, INSPYRENET);
  const cu = await inv('av:cutout')({ id, render_id: pic.id, wait: true });
  const g1 = comfyGraphs[comfyGraphs.length - 1];
  assert(cu.ok && cu.render.set === 'cutout' && /Inspyrenet/.test(cu.render.method), `cut out with Inspyrenet (${cu.message || cu.error})`);
  assert(Object.values(g1).some((n) => n.class_type === 'InspyrenetRembg'), 'the graph ComfyUI got uses the node it has');
  comfyInfo = Object.assign({}, BASE_NODES, ESSENTIALS);
  const cu2 = await inv('av:cutout')({ id, render_id: pic.id, wait: true });
  const g2 = comfyGraphs[comfyGraphs.length - 1];
  const join = Object.values(g2).find((n) => n.class_type === 'JoinImageWithAlpha');
  assert(cu2.ok && join && g2[join.inputs.alpha[0]].class_type === 'InvertMask', 'ComfyUI_essentials: rembg → the mask inverted → joined as alpha');
  const cc = await inv('av:crop')({ id, render_id: cu2.render.id, aspect: '1:1' });
  assert(cc.ok && /cutout/.test(cc.path) === false && /1x1/.test(cc.path), 'a cut-out can be cropped too');

  console.log('— 👥 group scenes');
  const bram = await inv('av:save')({ name: 'Bram', profile: { identity: { name: 'Bram' }, identity_text: 'broad, grey beard' } });
  comfyBase = null; renderCalls.length = 0; draws.length = 0;
  const reg0 = await inv('av:group')({ ids: [id, bram.avatar.id], scene: 'sharing a laugh', mode: 'regional', wait: true });
  assert(!reg0.ok && reg0.error === 'NO_REGIONAL' && /IPAdapter_plus/.test(reg0.message), 'one real scene asked for, not possible → says what it needs');
  const gc = await inv('av:group')({ ids: [id, bram.avatar.id], scene: 'sharing a laugh', place: 'a harbour café', wait: true });
  assert(gc.ok && gc.composite && /composite/i.test(gc.message) && renderCalls.length === 2, 'auto without the nodes → each made alone, side by side, and it says so');
  assert(/A composite: Mara, Bram/.test(draws[0].html), 'the picture itself says it is a composite');
  const mg = (await inv('av:get')({ id })).avatar.renders.find((r) => r.set === 'group'); const bg = (await inv('av:get')({ id: bram.avatar.id })).avatar.renders.find((r) => r.set === 'group');
  assert(mg && bg && mg.path === bg.path && mg.group[0] === bram.avatar.id, 'the group picture is in both galleries, each knowing the other');
  const nb = await inv('av:group')({ ids: [id], wait: true });
  assert(!nb.ok && nb.error === 'NEED_TWO', 'one avatar is not a group');
  // one real scene: a ComfyUI with IP-Adapter Plus and the mask / conditioning nodes; Bram needs a face picture
  const bref = png(path.join(TMP, bram.avatar.id, 'refs'), 'front.png');
  require('../av-store').createAvStore({ root: TMP }).addRef(bram.avatar.id, { path: bref, view: 'front', main: true });
  comfyBase = COMFY; comfyInfo = Object.assign({}, BASE_NODES, REGIONAL);
  const tg = await inv('av:tools')({ id, ids: [id, bram.avatar.id] });
  assert(tg.group.regional.ok, `av:tools: one real scene is possible (${tg.group.regional.why})`);
  renderCalls.length = 0;
  const gr = await inv('av:group')({ ids: [id, bram.avatar.id], scene: 'sharing a laugh', wait: true });
  const g3 = comfyGraphs[comfyGraphs.length - 1];
  const ipa = Object.values(g3).filter((n) => n.class_type === 'IPAdapterAdvanced');
  assert(gr.ok && gr.how === 'regional' && !gr.composite && renderCalls.length === 0, `one scene on ComfyUI (${gr.message || gr.error})`);
  assert(ipa.length === 2 && ipa.every((n) => Array.isArray(n.inputs.attn_mask)) && Object.values(g3).filter((n) => n.class_type === 'ConditioningSetMask').length === 2, 'one face route (IP-Adapter + mask) and one set of words per person');
  const cols = Object.values(g3).filter((n) => n.class_type === 'MaskComposite').map((n) => n.inputs.x);
  assert(cols.length === 2 && cols[0] === 0 && cols[1] > 0, 'each person has their own column of the picture');
  assert(require('../yt-comfy').validateGraph(g3, comfyInfo).ok, 'the graph checks out against /object_info');

  console.log('— 📸 photo shoot');
  comfyBase = null; idle = false; renderCalls.length = 0; scoreSeq = [];
  const bad = await inv('av:shoot-start')({ id });
  assert(!bad.ok && bad.error === 'EMPTY', 'nothing picked → plain words');
  const a2 = (await inv('av:get')({ id })).avatar;
  const ss = await inv('av:shoot-start')({ id, outfits: a2.wardrobe.map((w) => w.id), places: ['a rainy pier'], poses: ['laughing'], tries: 2 });
  assert(ss.ok && ss.shoot.total === 2 && /idle for 10 minutes/.test(ss.message), 'queued: 2 outfits × 1 place × 1 pose, 2 tries, while idle');
  const waiting = await until(async () => { const s = (await inv('av:shoot-status')({ shoot_id: ss.shoot.shoot_id })).shoot; return s.waiting === 'idle' ? s : null; }, 2000);
  assert(waiting && renderCalls.length === 0, 'the PC is busy → it waits (nothing made)');
  idle = true; scoreSeq = [0.5, 0.9];
  const firstDone = await until(async () => { const s = (await inv('av:shoot-status')({ shoot_id: ss.shoot.shoot_id })).shoot; return s.done >= 1 ? s : null; });
  assert(firstDone && firstDone.items[0].renders.length === 2, 'idle → the first combination made twice');
  const pick1 = (await inv('av:get')({ id })).avatar.renders.find((r) => r.id === firstDone.items[0].best);
  assert(pick1 && pick1.set === 'shoot-best' && pick1.same.score === 0.9, 'the pick is the better same-person score (⭐ shoot-best)');
  assert(renderCalls[0].o.outfit && /yellow rain coat|green wool dress/.test(renderCalls[0].o.outfit) && renderCalls[0].o.place === 'a rainy pier', 'each picture gets the outfit / place / pose');
  const fin = await until(async () => { const s = (await inv('av:shoot-status')({ shoot_id: ss.shoot.shoot_id })).shoot; return s.state === 'done' ? s : null; });
  assert(fin && fin.done === 2 && fin.best.length === 2, 'the shoot finishes with a pick for each combination');
  assert(events.some((e) => e.type === 'shoot' && e.state === 'done' && /photo shoot is done/.test(e.message || '')), 'av:event says the shoot is done');
  // stop, restart, resume
  const S2 = require('../av-shoot');
  const store = require('../av-store').createAvStore({ root: TMP });
  const dir2 = path.join(TMP, 'q2');
  let slow = null;
  const q1 = S2.createShootQueue({ dir: dir2, store, tickMs: 0, isIdle: () => true, renderOne: async (aid, o, { signal }) => new Promise((res) => { slow = () => res({ ok: true, render: { id: 'x', same: { score: 0.7 } } }); signal.addEventListener('abort', () => res({ ok: false, error: 'CANCELLED' })); }) });
  const s1 = q1.start(id, { poses: ['a', 'b'], tries: 1, idle_only: false });
  await until(() => q1.busy());
  q1.stop(s1.shoot.shoot_id);
  await until(() => !q1.busy());
  const afterStop = q1.status({ shoot_id: s1.shoot.shoot_id }).shoot;
  assert(afterStop.state === 'stopped' && afterStop.items[0].state === 'todo', '⏹ stop: the picture being made goes back on the list');
  q1.close();
  let n2 = 0;
  const q2 = S2.createShootQueue({ dir: dir2, store, tickMs: 0, isIdle: () => true, renderOne: async () => ({ ok: true, render: { id: `r-${++n2}`, same: { score: 0.6 } } }) });
  assert(q2.status({ shoot_id: s1.shoot.shoot_id }).shoot.state === 'stopped', 'after a restart the stopped shoot is still there, stopped');
  q2.resume(s1.shoot.shoot_id);
  await until(() => q2.status({ shoot_id: s1.shoot.shoot_id }).shoot.state === 'done');
  assert(q2.status({ shoot_id: s1.shoot.shoot_id }).shoot.done === 2, '▶ resume carries on to the end');
  q2.close();
  // a shoot that is "running" when the app closes goes on by itself after the restart
  fs.mkdirSync(path.join(TMP, 'q3'), { recursive: true });
  fs.writeFileSync(path.join(TMP, 'q3', 'sh-0a0b0c0d.json'), JSON.stringify({ avatar_id: id, name: 'x', state: 'running', tries: 1, idle_only: false, idle_minutes: 10, created_at: '2026-01-01T00:00:00Z', items: [{ n: 1, pose: 'p', state: 'doing', renders: [] }] }));
  const q3 = S2.createShootQueue({ dir: path.join(TMP, 'q3'), store, tickMs: 30, isIdle: () => true, renderOne: async () => ({ ok: true, render: { id: 'r-z', same: { score: 0.9 } } }) });
  assert(await until(() => q3.status({ shoot_id: 'sh-0a0b0c0d' }).shoot.state === 'done'), 'a shoot cut off mid-picture is made again after a restart');
  q3.close();
  // a stopping problem (no Stable Diffusion) pauses the shoot with the reason
  renderFail = { code: 'SD_NOT_CONNECTED', message: 'No Stable Diffusion app is connected.' };
  const sp = await inv('av:shoot-start')({ id, poses: ['waving'], tries: 1, idle_only: false });
  const paused = await until(async () => { const s = (await inv('av:shoot-status')({ shoot_id: sp.shoot.shoot_id })).shoot; return s.state === 'stopped' ? s : null; });
  assert(paused && paused.reason === 'SD_NOT_CONNECTED' && paused.todo === 1, 'no Stable Diffusion → the shoot pauses (not failed), the picture still to do');
  renderFail = null;
  const rs = await inv('av:shoot-resume')({ shoot_id: sp.shoot.shoot_id });
  assert(rs.ok && await until(async () => (await inv('av:shoot-status')({ shoot_id: sp.shoot.shoot_id })).shoot.state === 'done'), '▶ resume after the fix finishes it');
  const rm = await inv('av:shoot-stop')({ shoot_id: sp.shoot.shoot_id, remove: true });
  assert(rm.ok && !(await inv('av:shoot-status')({ id })).shoots.some((s) => s.shoot_id === sp.shoot.shoot_id), '✕ takes a finished shoot off the list');

  console.log('— logs');
  const all = logs.join('\n');
  assert(!/yellow rain coat|rainy pier|thin scar|sharing a laugh|Mara/.test(all), 'no outfit / place / identity / scene words in the logs');
  assert(/av-sheets/.test(all) && /av-shoot/.test(all) && /av-clean/.test(all) && /av-group/.test(all), 'each part logs (codes and numbers)');

  comfy.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
