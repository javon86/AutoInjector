'use strict';
/*
 * yt-comfy.js — 🧩 the 📺 YouTube pictures and clips through ComfyUI workflows that AutoInjector BUILDS itself.
 *
 * The builder reads the connected ComfyUI's /object_info (every node type it has, their inputs, outputs and the
 * model files it lists) and puts API-format node graphs together from building blocks, using only node types that
 * exist there (a fallback when a custom node is missing):
 *
 *   picture    checkpoint → LoRAs (the channel's 💾 recipe + 🎨 character lock) → [VAE] → prompt / negative →
 *              empty latent (9:16 or 16:9 for the family) → KSampler → VAE decode → [upscale model] → SaveImage
 *   host       the same face in every episode: the host's reference picture through IPAdapter (IPAdapter Plus) when
 *              it is installed with its models, else img2img from the reference (denoise), else the seed lock
 *   clip       picture → video: Wan 2.2 5B (Wan22ImageToVideoLatent), else Wan 2.1 I2V (WanImageToVideo), else a
 *              saved video workflow of 🎨 Images → Workflows that has a Load Image node; length per scene
 *   thumbnail  a 16:9 picture with room for the title (upscaled when an upscale model is there)
 *
 * Every graph has named parameters bound to node inputs (sd-workflows.js's binding format) — prompt,
 * negativePrompt, seed, steps, cfgScale, sampler, scheduler, denoise, width, height, image, length, fps,
 * ref_weight — so the pipeline sets them per scene. Each channel keeps its graphs in <channel>/comfy/<kind>.json;
 * ⤓ Export writes the plain graph (drop it into ComfyUI to see / edit the nodes), ⤒ Import takes an edited one back
 * (its named parameters must still bind, else a plain message). Per-workflow overrides: sampler, scheduler,
 * steps, cfg, denoise, upscale on / off.
 *
 * yt-media.js asks this module first (deps.ytComfy: picture / clip) when the channel says "ComfyUI workflows";
 * when ComfyUI is off or a workflow fails, the picture / clip is made the current way (🎨 Images / 🎬 Video) and a
 * ⚠️ note goes to the episode's review (never a failed episode because of ComfyUI). Logs: codes and numbers only.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const SB = require('./sd-backends');
const SW = require('./sd-workflows');
const storeLib = require('./yt-store');

const BUILDER_VERSION = 1;
const TAG = 'yt-comfy';
const KINDS = Object.freeze(['picture', 'host', 'clip', 'thumbnail']);
const KIND_LABEL = Object.freeze({ picture: 'Scene pictures', host: 'Host pictures (the same face)', clip: 'Clips (picture → video)', thumbnail: 'Thumbnail pictures' });
const USES = Object.freeze(['comfy', 'current']);
const USE_LABEL = Object.freeze({ comfy: 'ComfyUI workflows (built for you)', current: 'the current way (🎨 Images + 🎬 Video)' });
const REQUIRED = Object.freeze({ picture: ['prompt', 'seed', 'width', 'height'], host: ['prompt', 'seed', 'width', 'height'], thumbnail: ['prompt', 'seed', 'width', 'height'], clip: ['image', 'length'] });
const UPSCALE_DEFAULT = Object.freeze({ picture: false, host: false, thumbnail: true, clip: false });
const FAMILY_SIZES = Object.freeze({ sd15: { portrait: [576, 1024], landscape: [1024, 576] }, xl: { portrait: [768, 1344], landscape: [1344, 768] } });
const VIDEO = Object.freeze({
  wan22: { fps: 24, maxFrames: 121, step: 32, portrait: [704, 1280], landscape: [1280, 704], steps: 20, cfg: 5, shift: 8 },
  wan21: { fps: 16, maxFrames: 81, step: 16, portrait: [480, 832], landscape: [832, 480], steps: 20, cfg: 5, shift: 8 },
  adopted: { fps: 16, maxFrames: 81, step: 16, portrait: [480, 832], landscape: [832, 480] },
});
const DEFAULT_NEGATIVE = 'text, letters, words, watermark, logo, signature, caption, blurry, lowres, deformed';
const VIDEO_NEGATIVE = 'blurry, low quality, distorted, deformed, flicker, watermark, text, static, jpeg artifacts';
const THUMB_SUFFIX = 'bold simple composition, one clear subject, clean empty space on one side for a big title';
const VIDEO_EXT = /\.(mp4|webm|mov|mkv|gif|webp)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp)$/i;
const PRIMITIVE = new Set(['INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO']);
const TITLE = 'AutoInjector · ';

/** What the user must install in ComfyUI for each part (plain words; the tab and Alfred show it). */
const INSTALL_HELP = Object.freeze([
  { kind: 'picture', what: 'Pictures', need: 'ComfyUI with a checkpoint in models/checkpoints (the channel\'s 💾 recipe picks one; LoRAs in models/loras).' },
  { kind: 'host', what: 'The same host face', need: '"ComfyUI IPAdapter Plus" (cubiq; install it with ComfyUI-Manager) with an IPAdapter model in models/ipadapter (e.g. ip-adapter-plus-face_sd15 or ip-adapter-plus-face_sdxl_vit-h) and CLIP-ViT-H-14 in models/clip_vision. Without it: img2img from the host\'s reference picture; without a reference: the seed lock.' },
  { kind: 'upscale', what: 'Upscaling', need: 'An upscale model in models/upscale_models (e.g. RealESRGAN_x2plus.pth or 4x-UltraSharp.pth) — the nodes are built in.' },
  { kind: 'clip', what: 'Clips', need: 'Wan 2.2 5B (🎬 Video → Setup downloads it; ComfyUI 0.3.46 or newer), or Wan 2.1 I2V (WanImageToVideo + clip_vision_h), or your own video workflow saved in 🎨 Images → Workflows with a Load Image node. MP4 needs ComfyUI\'s SaveVideo (else WEBM / animated WEBP).' },
]);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isLink = (v) => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && Number.isInteger(v[1]);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } };
const stem = (n) => String(n || '').replace(/\\/g, '/').split('/').pop().replace(/\.(safetensors|ckpt|pt|pth|bin|gguf)$/i, '');
const hash = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);
const say = (code, message, extra) => Object.assign({ ok: false, error: code, code, message }, extra || {});

// ------------------------------------------------------------------ per-channel settings (channel.comfy)
function normOverride(x) {
  const o = isObj(x) ? x : {}; const c = {};
  for (const k of ['sampler', 'scheduler']) if (typeof o[k] === 'string' && /^[\w.+ -]{1,60}$/.test(o[k].trim()) && o[k].trim()) c[k] = o[k].trim();
  const num = (v, lo, hi) => { const n = Number(v); return v !== '' && v != null && Number.isFinite(n) ? clamp(n, lo, hi) : undefined; };
  const steps = num(o.steps, 1, 150); if (steps !== undefined) c.steps = Math.round(steps);
  const cfg = num(o.cfg, 0, 30); if (cfg !== undefined) c.cfg = Math.round(cfg * 10) / 10;
  const den = num(o.denoise, 0.05, 1); if (den !== undefined) c.denoise = Math.round(den * 100) / 100;
  if (typeof o.upscale === 'boolean') c.upscale = o.upscale;
  return c;
}
function normOverrides(o) { const out = {}; if (!isObj(o)) return out; for (const k of KINDS) { const c = normOverride(o[k]); if (Object.keys(c).length) out[k] = c; } return out; }
/** channel.comfy = { use: 'comfy' | 'current', overrides: { <kind>: { sampler, scheduler, steps, cfg, denoise, upscale } } } */
function normComfy(v, prev) {
  const o = isObj(v) ? v : {}; const p = isObj(prev) ? prev : {};
  const use = USES.includes(o.use) ? o.use : (USES.includes(p.use) ? p.use : 'comfy');
  return { use, overrides: o.overrides !== undefined ? normOverrides(o.overrides) : normOverrides(p.overrides) };
}
storeLib.registerChannelField('comfy', normComfy);
const settingsOf = (ch) => normComfy(ch && ch.comfy);
const upscaleOn = (ch, kind) => { const o = settingsOf(ch).overrides[kind] || {}; return typeof o.upscale === 'boolean' ? o.upscale : UPSCALE_DEFAULT[kind]; };

// ------------------------------------------------------------------ /object_info helpers
function specOf(info, cls) {
  const n = info && info[cls];
  if (!n || typeof n !== 'object') return null;
  const inp = isObj(n.input) ? n.input : {};
  return { required: isObj(inp.required) ? inp.required : {}, optional: isObj(inp.optional) ? inp.optional : {}, output: Array.isArray(n.output) ? n.output.map(String) : [], output_node: !!n.output_node };
}
const has = (info, ...cls) => cls.every((c) => !!specOf(info, c));
function typeOfSpec(sp) {
  if (!Array.isArray(sp)) return '';
  if (Array.isArray(sp[0])) return 'COMBO';
  return String(sp[0] || '');
}
function inputSpec(info, cls, input) { const s = specOf(info, cls); return s ? (s.required[input] || s.optional[input] || null) : null; }
function options(info, cls, input) { return SB.comboOptions(inputSpec(info, cls, input)); }
const typesMatch = (out, want) => out === want || out === '*' || want === '*' || String(out).split(',').includes(want) || String(want).split(',').includes(out);
const isUpload = (sp) => !!(Array.isArray(sp) && isObj(sp[1]) && (sp[1].image_upload || sp[1].video_upload));

/** A built or edited graph checked against /object_info: every node type exists, every required input is set,
 *  every link points at an existing node's output of the right type, every list value is one ComfyUI has. */
function validateGraph(graph, info) {
  const problems = [];
  const g = isObj(graph) ? graph : {};
  let outputs = 0;
  for (const [id, node] of Object.entries(g)) {
    const s = specOf(info, node && node.class_type);
    if (!s) { problems.push({ node: id, code: 'NODE_MISSING', class_type: node && node.class_type, message: `ComfyUI has no node “${node && node.class_type}”.` }); continue; }
    if (s.output_node) outputs++;
    const ins = isObj(node.inputs) ? node.inputs : {};
    for (const k of Object.keys(s.required)) if (ins[k] === undefined) problems.push({ node: id, input: k, code: 'INPUT_MISSING', message: `${node.class_type} (#${id}) needs “${k}”.` });
    const all = Object.assign({}, s.optional, s.required);
    for (const [k, v] of Object.entries(ins)) {
      const sp = all[k];
      if (!sp) continue; // ComfyUI ignores inputs a node does not have
      const t = typeOfSpec(sp);
      if (isLink(v)) {
        const src = g[v[0]];
        if (!src) { problems.push({ node: id, input: k, code: 'LINK_MISSING', message: `${node.class_type} (#${id}) “${k}” points to node #${v[0]}, which is not there.` }); continue; }
        const ss = specOf(info, src.class_type);
        if (!ss) continue; // reported as NODE_MISSING
        const ot = ss.output[v[1]];
        if (ot === undefined) problems.push({ node: id, input: k, code: 'BAD_OUTPUT', message: `${src.class_type} (#${v[0]}) has no output ${v[1]}.` });
        else if (t !== 'COMBO' && !typesMatch(ot, t)) problems.push({ node: id, input: k, code: 'TYPE_MISMATCH', message: `${node.class_type} (#${id}) “${k}” wants ${t}, but #${v[0]} gives ${ot}.` });
      } else if (t === 'COMBO') {
        const opts = SB.comboOptions(sp);
        if (opts.length && !isUpload(sp) && !opts.includes(String(v))) problems.push({ node: id, input: k, code: 'NOT_IN_LIST', value: String(v), message: `ComfyUI doesn't have “${String(v).slice(0, 120)}” for ${node.class_type} “${k}”.` });
      } else if (t && !PRIMITIVE.has(t) && t !== '*') problems.push({ node: id, input: k, code: 'NEEDS_LINK', message: `${node.class_type} (#${id}) “${k}” must come from another node (${t}).` });
    }
  }
  if (!outputs) problems.push({ code: 'NO_OUTPUT', message: 'The workflow has no output node (Save Image / Save Video).' });
  return { ok: !problems.length, problems };
}

// ------------------------------------------------------------------ the graph builder
class BuildError extends Error { constructor(code, message) { super(message); this.code = code; } }
function newGraph(info) {
  const g = {}; let n = 0;
  function add(cls, inputs, title) {
    const s = specOf(info, cls);
    if (!s) throw new BuildError('NODE_MISSING', `ComfyUI has no “${cls}” node.`);
    const ins = Object.assign({}, inputs || {});
    for (const k of Object.keys(ins)) if (ins[k] === undefined) delete ins[k];
    for (const [k, sp] of Object.entries(s.required)) { // what we did not set: ComfyUI's own default (a list: its first entry)
      if (ins[k] !== undefined) continue;
      const t = typeOfSpec(sp);
      if (t === 'COMBO') { const o = SB.comboOptions(sp); if (o.length) ins[k] = o[0]; } else if (isObj(sp[1]) && sp[1].default !== undefined) ins[k] = sp[1].default;
      else if (t === 'STRING') ins[k] = ''; else if (t === 'BOOLEAN') ins[k] = false; else if (t === 'INT' || t === 'FLOAT') ins[k] = isObj(sp[1]) && sp[1].min != null ? sp[1].min : 0;
    }
    for (const k of Object.keys(ins)) if (!(k in s.required) && !(k in s.optional)) delete ins[k]; // only inputs this ComfyUI's node has
    const id = String(++n);
    g[id] = { class_type: cls, inputs: ins, _meta: { title: title || cls } };
    return id;
  }
  return { g, add };
}
const bind = (b, name, node, input) => { (b[name] = b[name] || []).push({ node: String(node), input }); };
function pick(list, ...res) { for (const re of res) { const hit = list.find((x) => re.test(String(x))); if (hit) return hit; } return null; }
function familyOf(ckpt) { return /xl|pony|illustrious|noob|flux|sd3|playground|juggernautx/i.test(String(ckpt || '')) ? 'xl' : 'sd15'; }
function chooseSampler(info, cls, want, wantSched, dflt) {
  const samplers = options(info, cls, 'sampler_name'); const scheds = options(info, cls, 'scheduler');
  const m = want ? SB.toComfySampler(want, wantSched) : { sampler_name: dflt[0], scheduler: wantSched || dflt[1] };
  const sampler = samplers.includes(m.sampler_name) ? m.sampler_name : (samplers.includes(dflt[0]) ? dflt[0] : samplers[0] || 'euler');
  const sch = scheds.includes(m.scheduler) ? m.scheduler : (scheds.includes(dflt[1]) ? dflt[1] : scheds[0] || 'normal');
  return { sampler, scheduler: sch };
}

/** The image model, LoRAs, VAE and the two prompt boxes. → { model, clip, vae, pos, neg, models, notes } */
function baseBlock(G, info, looks, b, notes, models) {
  const ckpts = options(info, 'CheckpointLoaderSimple', 'ckpt_name');
  if (!ckpts.length) throw new BuildError('NO_CHECKPOINT', 'ComfyUI lists no checkpoint (models/checkpoints is empty).');
  let ck = looks.checkpoint ? SB.resolveName(ckpts, looks.checkpoint) : '';
  if (looks.checkpoint && !ck) notes.push(`The recipe's checkpoint “${stem(looks.checkpoint)}” is not in ComfyUI — ${stem(ckpts[0])} is used.`);
  if (!ck) ck = ckpts.find((x) => !/refiner|inpaint/i.test(x)) || ckpts[0];
  models.checkpoint = ck;
  const ckId = G.add('CheckpointLoaderSimple', { ckpt_name: ck }, 'Model (checkpoint)');
  let model = [ckId, 0]; let clip = [ckId, 1]; let vae = [ckId, 2];
  const loraList = options(info, 'LoraLoader', 'lora_name');
  models.loras = [];
  for (const l of looks.loras || []) {
    const nm = loraList.length ? SB.resolveName(loraList, l.name) : '';
    if (!nm || !has(info, 'LoraLoader')) { notes.push(`LoRA “${stem(l.name)}” is not in ComfyUI — left out.`); continue; }
    if (models.loras.includes(nm)) continue;
    const w = Number.isFinite(Number(l.weight)) ? Number(l.weight) : 0.8;
    const id = G.add('LoraLoader', { model, clip, lora_name: nm, strength_model: w, strength_clip: w }, `LoRA: ${stem(nm)}`);
    model = [id, 0]; clip = [id, 1]; models.loras.push(nm);
  }
  if (looks.vae && !/^(automatic|none)$/i.test(looks.vae)) {
    const v = SB.resolveName(options(info, 'VAELoader', 'vae_name'), looks.vae);
    if (v && has(info, 'VAELoader')) { vae = [G.add('VAELoader', { vae_name: v }, 'VAE'), 0]; models.vae = v; } else notes.push(`VAE “${stem(looks.vae)}” is not in ComfyUI — the checkpoint's own is used.`);
  }
  const pos = G.add('CLIPTextEncode', { text: '', clip }, `${TITLE}prompt`);
  const neg = G.add('CLIPTextEncode', { text: DEFAULT_NEGATIVE, clip }, `${TITLE}negative prompt`);
  bind(b, 'prompt', pos, 'text'); bind(b, 'negativePrompt', neg, 'text');
  return { model, clip, vae, pos, neg, family: familyOf(ck) };
}
function samplerBlock(G, info, base, latent, ks0, b, denoise) {
  const ks = G.add('KSampler', { model: base.model, positive: [base.pos, 0], negative: [base.neg, 0], latent_image: latent, seed: 0, steps: ks0.steps, cfg: ks0.cfg, sampler_name: ks0.sampler, scheduler: ks0.scheduler, denoise }, `${TITLE}sampler`);
  for (const [nm, k] of [['seed', 'seed'], ['steps', 'steps'], ['cfgScale', 'cfg'], ['sampler', 'sampler_name'], ['scheduler', 'scheduler'], ['denoise', 'denoise']]) bind(b, nm, ks, k);
  return ks;
}
/** An upscale model when there is one (2× preferred; 4× then scaled back by half). → [node, 0] */
function upscaleBlock(G, info, img, notes, models, want) {
  if (!want) return img;
  const list = options(info, 'UpscaleModelLoader', 'model_name');
  if (!list.length || !has(info, 'UpscaleModelLoader', 'ImageUpscaleWithModel')) { notes.push('No upscale model in ComfyUI (models/upscale_models) — not upscaled.'); return img; }
  const m = pick(list, /(^|[^0-9])2x|x2([^0-9]|$)/i) || pick(list, /4x|x4/i) || list[0];
  models.upscaler = m;
  const ld = G.add('UpscaleModelLoader', { model_name: m }, 'Upscale model');
  let out = [G.add('ImageUpscaleWithModel', { upscale_model: [ld, 0], image: img }, `Upscale (${stem(m)})`), 0];
  if (/4x|x4/i.test(m) && !/(^|[^0-9])2x|x2([^0-9]|$)/i.test(m) && has(info, 'ImageScaleBy')) out = [G.add('ImageScaleBy', { image: out, upscale_method: 'lanczos', scale_by: 0.5 }, 'Scale back to 2×'), 0];
  return out;
}
function saveImage(G, img, b) { const id = G.add('SaveImage', { images: img, filename_prefix: 'AutoInjector/youtube' }, 'Save picture'); bind(b, 'prefix', id, 'filename_prefix'); return id; }

function ksDefaults(info, looks, family, ov) {
  const dflt = family === 'xl' ? { steps: 30, cfg: 6 } : { steps: 25, cfg: 7 };
  const sch = chooseSampler(info, 'KSampler', ov.sampler || looks.sampler, ov.scheduler || looks.scheduler, ['dpmpp_2m', 'karras']);
  return { steps: ov.steps || looks.steps || dflt.steps, cfg: ov.cfg != null ? ov.cfg : (looks.cfg != null ? looks.cfg : dflt.cfg), sampler: sch.sampler, scheduler: sch.scheduler };
}

/** A text → picture graph (scene pictures; the thumbnail at 16:9). */
function buildPicture(info, looks, o) {
  const G = newGraph(info); const b = {}; const notes = []; const models = {};
  for (const c of ['CheckpointLoaderSimple', 'CLIPTextEncode', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage']) if (!has(info, c)) throw new BuildError('NODE_MISSING', `ComfyUI has no “${c}” node.`);
  const base = baseBlock(G, info, looks, b, notes, models);
  const sizes = FAMILY_SIZES[base.family];
  const [w, h] = o.kind === 'thumbnail' ? sizes.landscape : sizes[o.format === 'long' ? 'landscape' : 'portrait'];
  const lat = G.add('EmptyLatentImage', { width: w, height: h, batch_size: 1 }, `${TITLE}size`);
  bind(b, 'width', lat, 'width'); bind(b, 'height', lat, 'height');
  const ks0 = ksDefaults(info, looks, base.family, o.ov);
  const ks = samplerBlock(G, info, base, [lat, 0], ks0, b, 1);
  const dec = G.add('VAEDecode', { samples: [ks, 0], vae: base.vae }, 'Decode');
  const img = upscaleBlock(G, info, [dec, 0], notes, models, o.upscale);
  saveImage(G, img, b);
  return { workflow: G.g, bindings: b, notes, models, variant: 'text-to-image', meta: { family: base.family, sizes, upscale: !!models.upscaler, defaults: ks0 } };
}

/** The host: the same face. IPAdapter → img2img from the reference → the seed lock. */
function ipadapterReady(info) {
  if (!has(info, 'IPAdapterUnifiedLoader') || !(has(info, 'IPAdapter') || has(info, 'IPAdapterAdvanced')) || !has(info, 'LoadImage')) return { ok: false, why: 'IPAdapter Plus is not installed in ComfyUI' };
  if (has(info, 'IPAdapterModelLoader') && !options(info, 'IPAdapterModelLoader', 'ipadapter_file').length) return { ok: false, why: 'IPAdapter Plus is installed but has no IPAdapter model (models/ipadapter)' };
  if (has(info, 'CLIPVisionLoader') && !options(info, 'CLIPVisionLoader', 'clip_name').length) return { ok: false, why: 'IPAdapter Plus is installed but there is no CLIP vision model (models/clip_vision)' };
  return { ok: true };
}
function buildHost(info, looks, o) {
  const ip = ipadapterReady(info);
  const img2img = has(info, 'LoadImage', 'VAEEncode') && has(info, 'ImageScale');
  if (!ip.ok && !img2img) { const r = buildPicture(info, looks, Object.assign({}, o, { kind: 'host' })); r.variant = 'seed-locked'; r.notes.unshift(`${ip.why}, and img2img nodes are missing — the host keeps the same seed and look words only.`); return r; }
  const G = newGraph(info); const b = {}; const notes = []; const models = {};
  const base = baseBlock(G, info, looks, b, notes, models);
  const sizes = FAMILY_SIZES[base.family];
  const [w, h] = sizes[o.format === 'long' ? 'landscape' : 'portrait'];
  const ks0 = ksDefaults(info, looks, base.family, o.ov);
  const ref = G.add('LoadImage', { image: options(info, 'LoadImage', 'image')[0] || 'example.png' }, `${TITLE}host reference picture`);
  bind(b, 'image', ref, 'image');
  let ks; let variant;
  if (ip.ok) {
    const presets = options(info, 'IPAdapterUnifiedLoader', 'preset');
    const preset = pick(presets, /plus face/i, /plus \(/i, /standard/i) || presets[0];
    models.ipadapter = preset;
    const ul = G.add('IPAdapterUnifiedLoader', { model: base.model, preset }, 'IPAdapter loader');
    const cls = has(info, 'IPAdapter') ? 'IPAdapter' : 'IPAdapterAdvanced';
    const ipn = G.add(cls, { model: [ul, 0], ipadapter: [ul, 1], image: [ref, 0], weight: 0.8, start_at: 0, end_at: 1 }, `${TITLE}keep the host's face (IPAdapter)`);
    bind(b, 'ref_weight', ipn, 'weight');
    const lat = G.add('EmptyLatentImage', { width: w, height: h, batch_size: 1 }, `${TITLE}size`);
    bind(b, 'width', lat, 'width'); bind(b, 'height', lat, 'height');
    ks = samplerBlock(G, info, Object.assign({}, base, { model: [ipn, 0] }), [lat, 0], ks0, b, 1);
    variant = 'ipadapter';
  } else {
    const sc = G.add('ImageScale', { image: [ref, 0], upscale_method: 'lanczos', width: w, height: h, crop: 'center' }, `${TITLE}size (the reference, scaled)`);
    bind(b, 'width', sc, 'width'); bind(b, 'height', sc, 'height');
    const enc = G.add('VAEEncode', { pixels: [sc, 0], vae: base.vae }, 'Encode the reference');
    ks = samplerBlock(G, info, base, [enc, 0], ks0, b, o.ov.denoise != null ? o.ov.denoise : 0.62);
    variant = 'img2img';
    notes.push(`${ip.why} — the host starts from the reference picture instead (img2img, denoise ${o.ov.denoise != null ? o.ov.denoise : 0.62}).`);
  }
  const dec = G.add('VAEDecode', { samples: [ks, 0], vae: base.vae }, 'Decode');
  saveImage(G, upscaleBlock(G, info, [dec, 0], notes, models, o.upscale), b);
  return { workflow: G.g, bindings: b, notes, models, variant, meta: { family: base.family, sizes, upscale: !!models.upscaler, defaults: Object.assign({}, ks0, { denoise: variant === 'img2img' ? (o.ov.denoise != null ? o.ov.denoise : 0.62) : 1 }) } };
}

/** The end of a video graph: MP4 (CreateVideo + SaveVideo) → WEBM → animated WEBP. */
function saveVideo(G, info, img, fps, b) {
  if (has(info, 'CreateVideo', 'SaveVideo')) {
    const cv = G.add('CreateVideo', { images: img, fps }, 'Frames → video'); bind(b, 'fps', cv, 'fps');
    const sv = G.add('SaveVideo', { video: [cv, 0], filename_prefix: 'AutoInjector/youtube', format: 'mp4', codec: 'h264' }, 'Save clip (MP4)'); bind(b, 'prefix', sv, 'filename_prefix');
    return 'mp4';
  }
  if (has(info, 'SaveWEBM')) { const s = G.add('SaveWEBM', { images: img, filename_prefix: 'AutoInjector/youtube', fps, codec: 'vp9', crf: 32 }, 'Save clip (WEBM)'); bind(b, 'fps', s, 'fps'); bind(b, 'prefix', s, 'filename_prefix'); return 'webm'; }
  if (has(info, 'SaveAnimatedWEBP')) { const s = G.add('SaveAnimatedWEBP', { images: img, filename_prefix: 'AutoInjector/youtube', fps, lossless: false, quality: 85 }, 'Save clip (animated WEBP)'); bind(b, 'fps', s, 'fps'); bind(b, 'prefix', s, 'filename_prefix'); return 'webp'; }
  throw new BuildError('NO_VIDEO_SAVE', 'ComfyUI has no node that saves a video (SaveVideo / SaveWEBM / SaveAnimatedWEBP) — update ComfyUI.');
}
function wanFiles(info, unetRe, vaeRe) {
  const unet = pick(options(info, 'UNETLoader', 'unet_name'), unetRe);
  const clip = pick(options(info, 'CLIPLoader', 'clip_name'), /umt5/i);
  const vae = pick(options(info, 'VAELoader', 'vae_name'), vaeRe);
  return unet && clip && vae ? { unet, clip, vae } : null;
}
function buildClip(info, o, adopt) {
  const G = newGraph(info); const b = {}; const notes = []; const models = {};
  const core = has(info, 'UNETLoader', 'CLIPLoader', 'VAELoader', 'CLIPTextEncode', 'KSampler', 'VAEDecode', 'LoadImage');
  const f22 = core && has(info, 'Wan22ImageToVideoLatent') ? wanFiles(info, /wan2\.?2.*ti2v.*5b|wan2\.?2.*5b/i, /wan2\.?2_vae/i) : null;
  const f21 = !f22 && core && has(info, 'WanImageToVideo') ? wanFiles(info, /wan.*i2v/i, /wan_?2\.?1_vae|wan2\.?1_vae/i) : null;
  if (!f22 && !f21) {
    if (adopt) return adoptClip(adopt, notes);
    throw new BuildError('NO_VIDEO_MODEL', 'ComfyUI has no picture → video model AutoInjector can use (Wan 2.2 5B, Wan 2.1 I2V) and there is no saved video workflow with a Load Image node.');
  }
  const fam = f22 ? 'wan22' : 'wan21'; const V = VIDEO[fam]; const files = f22 || f21;
  Object.assign(models, { unet: files.unet, text_encoder: files.clip, vae: files.vae });
  const [w, h] = V[o.format === 'long' ? 'landscape' : 'portrait'];
  const un = G.add('UNETLoader', { unet_name: files.unet, weight_dtype: 'default' }, `Video model (${stem(files.unet)})`);
  const cl = G.add('CLIPLoader', { clip_name: files.clip, type: 'wan', device: options(info, 'CLIPLoader', 'device').length ? 'default' : undefined }, 'Text encoder (umt5)');
  const va = G.add('VAELoader', { vae_name: files.vae }, 'Video VAE');
  let model = [un, 0];
  if (has(info, 'ModelSamplingSD3')) model = [G.add('ModelSamplingSD3', { model, shift: V.shift }, 'Shift'), 0];
  const pos = G.add('CLIPTextEncode', { text: '', clip: [cl, 0] }, `${TITLE}motion prompt`);
  const neg = G.add('CLIPTextEncode', { text: VIDEO_NEGATIVE, clip: [cl, 0] }, `${TITLE}negative prompt`);
  bind(b, 'prompt', pos, 'text'); bind(b, 'negativePrompt', neg, 'text');
  const start = G.add('LoadImage', { image: options(info, 'LoadImage', 'image')[0] || 'example.png' }, `${TITLE}start picture`);
  bind(b, 'image', start, 'image');
  const frames = Math.min(V.maxFrames, 4 * Math.round(4 * V.fps / 4) + 1);
  const ks0 = chooseSampler(info, 'KSampler', o.ov.sampler, o.ov.scheduler, ['uni_pc', 'simple']);
  const steps = o.ov.steps || V.steps; const cfg = o.ov.cfg != null ? o.ov.cfg : V.cfg;
  let ks;
  if (fam === 'wan22') {
    const lat = G.add('Wan22ImageToVideoLatent', { vae: [va, 0], width: w, height: h, length: frames, batch_size: 1, start_image: [start, 0] }, `${TITLE}size and length`);
    for (const k of ['width', 'height', 'length']) bind(b, k, lat, k);
    ks = G.add('KSampler', { model, positive: [pos, 0], negative: [neg, 0], latent_image: [lat, 0], seed: 0, steps, cfg, sampler_name: ks0.sampler, scheduler: ks0.scheduler, denoise: 1 }, `${TITLE}sampler`);
  } else {
    const ins = { positive: [pos, 0], negative: [neg, 0], vae: [va, 0], width: w, height: h, length: frames, batch_size: 1, start_image: [start, 0] };
    const cv = pick(options(info, 'CLIPVisionLoader', 'clip_name'), /clip_vision_h|vit-h/i, /./);
    if (cv && has(info, 'CLIPVisionLoader', 'CLIPVisionEncode')) {
      const cvl = G.add('CLIPVisionLoader', { clip_name: cv }, 'CLIP vision'); models.clip_vision = cv;
      ins.clip_vision_output = [G.add('CLIPVisionEncode', { clip_vision: [cvl, 0], image: [start, 0], crop: 'none' }, 'Look at the start picture'), 0];
    } else notes.push('No CLIP vision model (clip_vision_h) — Wan 2.1 I2V follows the start picture less closely.');
    const wi = G.add('WanImageToVideo', ins, `${TITLE}size and length`);
    for (const k of ['width', 'height', 'length']) bind(b, k, wi, k);
    ks = G.add('KSampler', { model, positive: [wi, 0], negative: [wi, 1], latent_image: [wi, 2], seed: 0, steps, cfg, sampler_name: ks0.sampler, scheduler: ks0.scheduler, denoise: 1 }, `${TITLE}sampler`);
  }
  for (const [nm, k] of [['seed', 'seed'], ['steps', 'steps'], ['cfgScale', 'cfg'], ['sampler', 'sampler_name'], ['scheduler', 'scheduler']]) bind(b, nm, ks, k);
  const dec = G.add('VAEDecode', { samples: [ks, 0], vae: [va, 0] }, 'Decode frames');
  const fmt = saveVideo(G, info, [dec, 0], V.fps, b);
  if (fmt !== 'mp4') notes.push(`This ComfyUI has no SaveVideo node — clips are saved as ${fmt.toUpperCase()} (update ComfyUI for MP4).`);
  return { workflow: G.g, bindings: b, notes, models, variant: fam === 'wan22' ? 'wan-2.2-5b' : 'wan-2.1-i2v', meta: { video: fam, fps: V.fps, max_frames: V.maxFrames, size_step: V.step, sizes: { portrait: V.portrait, landscape: V.landscape }, format: fmt, defaults: { steps, cfg, sampler: ks0.sampler, scheduler: ks0.scheduler } } };
}
const LENGTH_INPUTS = ['length', 'num_frames', 'frame_count', 'video_frames', 'frames'];
const VIDEO_SAVES = /^(SaveVideo|SaveWEBM|SaveAnimatedWEBP|SaveAnimatedPNG|VHS_VideoCombine)$/;
/** A video workflow the user already saved (🎨 Images → Workflows) that starts from a picture. */
function videoWorkflowShape(wf) {
  const nodes = Object.entries(wf || {});
  if (!nodes.some(([, n]) => VIDEO_SAVES.test(n.class_type)) || !nodes.some(([, n]) => n.class_type === 'LoadImage')) return null;
  const len = nodes.map(([id, n]) => [id, LENGTH_INPUTS.find((k) => typeof (n.inputs || {})[k] === 'number')]).find(([, k]) => k);
  return len ? { length: { node: len[0], input: len[1] } } : null;
}
function adoptClip(adopt, notes) {
  const wf = JSON.parse(JSON.stringify(adopt.workflow));
  const shape = videoWorkflowShape(wf);
  const det = SW.detectBindings(wf);
  const b = {};
  for (const [k, ts] of Object.entries(Object.assign({}, det, adopt.bindings || {}))) b[k] = ts.map((t) => ({ node: String(t.node), input: t.input }));
  b.length = [shape.length];
  notes.push(`Built from your saved video workflow “${String(adopt.name || '').slice(0, 80)}” (no Wan model in ComfyUI).`);
  return { workflow: wf, bindings: b, notes, models: {}, variant: 'your-video-workflow', meta: { video: 'adopted', fps: VIDEO.adopted.fps, max_frames: VIDEO.adopted.maxFrames, size_step: VIDEO.adopted.step, sizes: { portrait: VIDEO.adopted.portrait, landscape: VIDEO.adopted.landscape }, defaults: {} }, source: 'adopted' };
}

/** Build one kind's graph. looks = { checkpoint, vae, loras, sampler, scheduler, steps, cfg }. → record parts | throws BuildError */
function buildKind(kind, info, looks, o) {
  const opts = Object.assign({ format: 'shorts', ov: {}, upscale: UPSCALE_DEFAULT[kind] }, o, { kind });
  let r;
  if (kind === 'picture' || kind === 'thumbnail') r = buildPicture(info, looks, opts);
  else if (kind === 'host') r = buildHost(info, looks, opts);
  else if (kind === 'clip') r = buildClip(info, opts, o && o.adopt);
  else throw new BuildError('BAD_KIND', `Kinds: ${KINDS.join(', ')}.`);
  if (r.source !== 'adopted') { const v = validateGraph(r.workflow, info); if (!v.ok) throw new BuildError('BUILD_INVALID', `The built ${kind} workflow did not check out: ${v.problems[0].message}`); }
  return r;
}

/** Fingerprint of what /object_info offers the builder (a change → built workflows are built again by themselves). */
function fingerprint(info) {
  const nodes = ['CheckpointLoaderSimple', 'LoraLoader', 'VAELoader', 'UpscaleModelLoader', 'ImageUpscaleWithModel', 'ImageScaleBy', 'ImageScale', 'VAEEncode', 'IPAdapterUnifiedLoader', 'IPAdapter', 'IPAdapterAdvanced', 'IPAdapterModelLoader', 'CLIPVisionLoader', 'CLIPVisionEncode', 'UNETLoader', 'CLIPLoader', 'ModelSamplingSD3', 'Wan22ImageToVideoLatent', 'WanImageToVideo', 'CreateVideo', 'SaveVideo', 'SaveWEBM', 'SaveAnimatedWEBP'];
  return hash({ v: BUILDER_VERSION, nodes: nodes.filter((n) => has(info, n)), ck: options(info, 'CheckpointLoaderSimple', 'ckpt_name'), lo: options(info, 'LoraLoader', 'lora_name'), va: options(info, 'VAELoader', 'vae_name'), up: options(info, 'UpscaleModelLoader', 'model_name'), ip: options(info, 'IPAdapterModelLoader', 'ipadapter_file'), cv: options(info, 'CLIPVisionLoader', 'clip_name'), un: options(info, 'UNETLoader', 'unet_name'), cl: options(info, 'CLIPLoader', 'clip_name') });
}

/** A short description for the tab and Alfred: what nodes, what models, which parameters. */
function summarize(rec, ch) {
  if (!rec) return null;
  const counts = {};
  for (const n of Object.values(rec.workflow || {})) counts[n.class_type] = (counts[n.class_type] || 0) + 1;
  return {
    kind: rec.kind, label: KIND_LABEL[rec.kind], name: rec.name, source: rec.source, edited: rec.source === 'imported', variant: rec.variant, built_at: rec.built_at, imported_at: rec.imported_at || null,
    node_count: Object.keys(rec.workflow || {}).length, nodes: Object.entries(counts).map(([type, count]) => ({ type, count })),
    models: rec.models || {}, params: Object.keys(rec.bindings || {}), notes: rec.notes || [], meta: rec.meta || {},
    overrides: (settingsOf(ch).overrides || {})[rec.kind] || {}, upscale: upscaleOn(ch, rec.kind),
  };
}

// ------------------------------------------------------------------ the bound parameters
/** Where the bindings of an earlier graph are in an edited one (same node id, else the same node title, else the
 *  standard places sd-workflows.js finds). → bindings */
function rebind(graph, old) {
  const b = {}; const oldWf = (old && old.workflow) || {};
  for (const [name, ts] of Object.entries((old && old.bindings) || {})) {
    const found = [];
    for (const t of ts) {
      const n = graph[t.node];
      if (n && n.inputs && n.inputs[t.input] !== undefined && !isLink(n.inputs[t.input]) && (!oldWf[t.node] || oldWf[t.node].class_type === n.class_type)) { found.push({ node: String(t.node), input: t.input }); continue; }
      const title = oldWf[t.node] && oldWf[t.node]._meta && oldWf[t.node]._meta.title;
      const same = title ? Object.entries(graph).find(([, x]) => x._meta && x._meta.title === title && x.inputs && x.inputs[t.input] !== undefined && !isLink(x.inputs[t.input])) : null;
      if (same) found.push({ node: same[0], input: t.input });
    }
    if (found.length) b[name] = found;
  }
  const det = SW.detectBindings(graph);
  for (const [name, ts] of Object.entries(det)) if (!b[name]) b[name] = ts.map((t) => ({ node: String(t.node), input: t.input }));
  if (!b.length) { const sh = videoWorkflowShape(graph); if (sh) b.length = [sh.length]; }
  return b;
}
const PARAM_WORDS = { prompt: 'the prompt (the positive text box)', negativePrompt: 'the negative prompt', seed: 'the seed (KSampler)', width: 'the width', height: 'the height', image: 'the picture it starts from (Load Image)', length: 'the clip length (frames)' };

// ------------------------------------------------------------------ talking to ComfyUI
async function fetchInfo(base, ms) {
  const r = await SB.getJson(`${base}/object_info`, ms || 20000);
  if (!r.ok || !isObj(r.json)) return { ok: false, error: r.error === 'REFUSED' || r.error === 'TIMEOUT' ? 'COMFY_DOWN' : 'NO_OBJECT_INFO' };
  return { ok: true, info: r.json };
}
/** Queue a graph, wait, download what it saved. → { ok, files: [{ name, buffer }] } | { ok:false, code, message } */
async function runGraph(base, graph, o = {}) {
  const timeoutMs = o.timeoutMs || 600000; const pollMs = o.pollMs || 700;
  const q = await SB.postJson(`${base}/prompt`, { prompt: graph, client_id: `autoinjector-yt-${crypto.randomBytes(4).toString('hex')}` }, 20000);
  if (!q.ok || !q.json || !q.json.prompt_id) {
    if (q.error === 'REFUSED' || q.error === 'TIMEOUT') return say('COMFY_DOWN', 'ComfyUI stopped answering.');
    const why = SB.comfyRejectReason(q.json) || SB.errDetail(q) || q.error || 'it said no';
    return say('COMFY_REJECTED', `ComfyUI refused the workflow: ${String(why).slice(0, 300)}`);
  }
  const id = q.json.prompt_id; const t0 = Date.now();
  const stop = async () => { await Promise.all([SB.postJson(`${base}/interrupt`, { prompt_id: id }, 5000), SB.postJson(`${base}/queue`, { delete: [id] }, 5000)]).catch(() => {}); };
  while (Date.now() - t0 < timeoutMs) {
    if (o.signal && o.signal.aborted) { await stop(); return say('CANCELLED', 'Stopped.'); }
    const h = await SB.getJson(`${base}/history/${encodeURIComponent(id)}`, 10000);
    const e = h.ok && isObj(h.json) ? h.json[id] : null;
    if (e) {
      const st = e.status || {};
      const msgs = Array.isArray(st.messages) ? st.messages : [];
      if (msgs.some((m) => m && m[0] === 'execution_interrupted')) return say('CANCELLED', 'Stopped in ComfyUI.');
      if (st.status_str === 'error') {
        const m = (msgs.find((x) => x && x[0] === 'execution_error') || [])[1] || {};
        const d = `${m.node_type || ''}: ${String(m.exception_message || '').split('\n')[0]}`.slice(0, 300);
        return say(/out of memory|OutOfMemory|allocat/i.test(d) ? 'COMFY_OOM' : 'COMFY_FAILED', /out of memory|OutOfMemory|allocat/i.test(d) ? 'ComfyUI ran out of graphics memory.' : `ComfyUI could not run the workflow (${d.trim() || 'an error'}).`);
      }
      const files = [];
      for (const out of Object.values(e.outputs || {})) for (const key of ['images', 'gifs', 'videos', 'video']) for (const f of (Array.isArray(out && out[key]) ? out[key] : [])) if (f && f.filename && f.type !== 'temp') files.push(f);
      if (files.length || st.completed) {
        const got = [];
        for (const f of files) {
          const v = await SB.request('GET', `${base}/view?filename=${encodeURIComponent(f.filename)}&subfolder=${encodeURIComponent(f.subfolder || '')}&type=${encodeURIComponent(f.type || 'output')}`, { binary: true, timeoutMs: 120000 });
          if (v.ok && v.buffer && v.buffer.length) got.push({ name: String(f.filename), buffer: v.buffer });
        }
        if (!got.length) return say('COMFY_NO_OUTPUT', 'ComfyUI finished but sent nothing back.');
        return { ok: true, files: got, prompt_id: id };
      }
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  await stop();
  return say('COMFY_TIMEOUT', 'ComfyUI took too long.');
}

// ------------------------------------------------------------------ the per-channel part
/**
 * createYtComfy({ store, log, base, images, timeoutMs })
 *   base()    → the ComfyUI address (string) or null when none answers (main.js: the same ComfyUI 🎬 Video finds)
 *   images()  → sd-api.js's api (recipes, character locks, saved workflows) or null
 * → { picture, clip, build, list, exportKind, importKind, setOverrides, settingsOf, extension, register, status }
 */
function createYtComfy(deps = {}) {
  const store = deps.store;
  const log = (d) => { try { if (deps.log) deps.log(TAG, d); } catch (_) {} };
  const images = () => { try { return (typeof deps.images === 'function' ? deps.images() : deps.images) || null; } catch (_) { return null; } };
  const timeouts = { picture: Number(process.env.AUTOINJECTOR_YT_COMFY_MS) || deps.timeoutMs || 10 * 60000, clip: Number(process.env.AUTOINJECTOR_YT_COMFY_CLIP_MS) || deps.clipTimeoutMs || 45 * 60000 };
  let infoCache = null; // { base, at, info }
  async function baseUrl() { try { const b = typeof deps.base === 'function' ? await deps.base() : deps.base; return b ? SB.baseOf(b) || null : null; } catch (_) { return null; } }
  async function infoFor(base, fresh) {
    if (!fresh && infoCache && infoCache.base === base && Date.now() - infoCache.at < 60000) return { ok: true, info: infoCache.info };
    const r = await fetchInfo(base);
    if (r.ok) infoCache = { base, at: Date.now(), info: r.info };
    return r;
  }
  async function status(fresh) {
    const base = await baseUrl();
    if (!base) return { up: false, message: 'ComfyUI is not running (start it in 🎨 Images or 🎬 Video, or Stability Matrix).' };
    const r = await infoFor(base, fresh);
    return r.ok ? { up: true, base, nodes: Object.keys(r.info).length, ipadapter: ipadapterReady(r.info).ok, upscale: options(r.info, 'UpscaleModelLoader', 'model_name').length > 0, video: !!(has(r.info, 'Wan22ImageToVideoLatent') || has(r.info, 'WanImageToVideo')), message: 'ComfyUI is running.' } : { up: false, message: 'ComfyUI is not answering.' };
  }

  // ---- files: <channel>/comfy/<kind>.json
  const dirOf = (chId) => path.join(store.channelDir(chId), 'comfy');
  const fileOf = (chId, kind) => path.join(dirOf(chId), `${kind}.json`);
  function load(chId, kind) { const r = storeLib.readJson(fileOf(chId, kind)); return r && isObj(r.workflow) && r.kind === kind ? r : null; }
  function save(chId, rec) { storeLib.writeJson(fileOf(chId, rec.kind), rec); return rec; }

  // ---- the channel's looks: 💾 recipe + 🎨 character lock (structural parts go into the graph)
  async function lockOf(name) {
    if (!name) return null;
    const api = images();
    try { const l = api && api.library && typeof api.library.characterLock === 'function' ? await api.library.characterLock(name) : null; return l && typeof l === 'object' && l.ok !== false ? l : null; } catch (_) { return null; }
  }
  async function looksFor(ch, kind) {
    const v = (ch && ch.visual) || {};
    const out = { loras: [] }; const notes = [];
    const api = images();
    if (v.recipe) {
      let rec = null;
      try { const r = api && api.images && api.images.recipes && typeof api.images.recipes.get === 'function' ? await api.images.recipes.get({ id: v.recipe }) : null; rec = r && r.ok && r.recipe ? r.recipe : null; } catch (_) { rec = null; }
      if (rec) { const s = rec.settings || {}; Object.assign(out, { checkpoint: s.checkpoint, vae: s.vae, sampler: s.sampler, scheduler: s.scheduler, steps: s.steps, cfg: s.cfgScale, negative: s.negativePrompt, template: rec.promptTemplate || '' }); out.loras.push(...(s.loras || [])); } else notes.push(`The picture recipe “${String(v.recipe).slice(0, 80)}” was not found — ComfyUI's first checkpoint is used.`);
    }
    const host = (ch && ch.host) || {};
    const lockName = (kind === 'host' && host.character_lock) || v.character_lock;
    const lock = await lockOf(lockName);
    if (lock) { out.loras.push(...(lock.loras || [])); if (lock.checkpoint && !out.checkpoint) out.checkpoint = lock.checkpoint; out.lock = { id: lock.id, loras: lock.loras || [], checkpoint: lock.checkpoint || '' }; }
    else if (lockName) notes.push(`The character lock “${String(lockName).slice(0, 80)}” was not found.`);
    return { looks: out, notes };
  }
  const keyOf = (ch, kind, looks) => hash({ v: BUILDER_VERSION, kind, format: ch.format, looks: Object.assign({}, looks, { template: undefined, negative: undefined }), ov: settingsOf(ch).overrides[kind] || {}, up: upscaleOn(ch, kind) });
  async function adoptable() {
    const api = images();
    try {
      const l = api && api.sd && api.sd.workflows ? await api.sd.workflows.list() : null;
      for (const w of (l && l.workflows) || []) {
        if (w.runnable === false) continue;
        const g = await api.sd.workflows.get(w.id);
        if (g && g.ok && g.workflow && videoWorkflowShape(g.workflow)) return { name: g.name, workflow: g.workflow, bindings: g.bindings || {} };
      }
    } catch (_) {}
    return null;
  }

  /** Build (or build again) one kind for a channel. → { ok, record } | { ok:false, code, message } */
  async function buildOne(ch, kind, info, fp) {
    const { looks, notes } = await looksFor(ch, kind);
    const s = settingsOf(ch);
    let r;
    try { r = buildKind(kind, info, looks, { format: ch.format, ov: s.overrides[kind] || {}, upscale: upscaleOn(ch, kind), adopt: kind === 'clip' ? await adoptable() : null }); }
    catch (e) { if (!(e instanceof BuildError)) throw e; log({ step: 'build', kind, code: e.code }); return say(e.code, e.message); }
    const rec = { version: BUILDER_VERSION, kind, channel_id: ch.id, name: `${ch.name} · ${KIND_LABEL[kind]}`, source: r.source || 'built', variant: r.variant, built_at: new Date().toISOString(), key: keyOf(ch, kind, looks), fingerprint: fp, workflow: r.workflow, bindings: r.bindings, required: REQUIRED[kind].concat(kind === 'host' && r.bindings.image ? ['image'] : []), meta: r.meta, models: r.models, notes: notes.concat(r.notes) };
    save(ch.id, rec);
    log({ step: 'build', kind, ok: true, nodes: Object.keys(r.workflow).length, variant: r.variant });
    return { ok: true, record: rec };
  }
  /** ⟳ Rebuild: every kind (or the ones named) from this ComfyUI's /object_info. Edited (imported) ones are replaced. */
  async function build(chId, o = {}) {
    const ch = store.getChannel(String(chId || ''));
    if (!ch) return say('NO_CHANNEL', 'That channel was not found.');
    const base = await baseUrl();
    if (!base) return say('COMFY_DOWN', 'ComfyUI is not running, so the workflows cannot be built now. Start ComfyUI and press ⟳ Rebuild.');
    const inf = await infoFor(base, true);
    if (!inf.ok) return say('COMFY_DOWN', 'ComfyUI did not send its node list (/object_info).');
    const kinds = Array.isArray(o.kinds) && o.kinds.length ? o.kinds.filter((k) => KINDS.includes(k)) : KINDS;
    const fp = fingerprint(inf.info);
    const results = [];
    for (const k of kinds) { const r = await buildOne(ch, k, inf.info, fp); results.push(r.ok ? { kind: k, ok: true, variant: r.record.variant } : { kind: k, ok: false, code: r.code, message: r.message }); }
    return Object.assign({ ok: true, results, message: `Built ${results.filter((r) => r.ok).length} of ${results.length} workflows from this ComfyUI's nodes.` }, list(ch.id));
  }
  /** The stored workflow, built again by itself when the channel's looks or ComfyUI's nodes / models changed
   *  (an edited one is kept as it is — it is checked against /object_info instead). */
  async function ensure(ch, kind, info) {
    const fp = fingerprint(info);
    const rec = load(ch.id, kind);
    if (rec && rec.source === 'imported') {
      const v = validateGraph(rec.workflow, info);
      return v.ok ? { ok: true, record: rec } : say('EDITED_INVALID', `Your edited ${KIND_LABEL[kind].toLowerCase()} workflow does not fit this ComfyUI any more: ${v.problems[0].message}`);
    }
    if (rec && rec.version === BUILDER_VERSION && rec.fingerprint === fp) {
      const { looks } = await looksFor(ch, kind);
      if (rec.key === keyOf(ch, kind, looks)) return { ok: true, record: rec };
    }
    return buildOne(ch, kind, info, fp);
  }

  // ---- ⚠️ notes for the review (an episode's comfy-notes.json)
  function notesFile(dir) { return path.join(dir, 'comfy-notes.json'); }
  function readNotes(dir) { try { const v = JSON.parse(fs.readFileSync(notesFile(dir), 'utf8')); return Array.isArray(v.notes) ? v.notes : []; } catch (_) { return []; } }
  function writeNotes(dir, notes) { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(notesFile(dir), JSON.stringify({ notes }, null, 1)); } catch (_) {} }
  function note(dir, where, code, message) {
    if (!dir) return;
    const list = readNotes(dir).filter((n) => n.where !== where);
    if (code) list.push({ where, code, message, at: new Date().toISOString() });
    writeNotes(dir, list);
  }
  const NOTE_WORDS = {
    COMFY_DOWN: (n, what) => `⚠️ ComfyUI was not running for ${n} ${what}, so ${n === 1 ? 'it was' : 'they were'} made the current way (🎨 Images / 🎬 Video).`,
    other: (n, what) => `⚠️ The ComfyUI workflow failed for ${n} ${what}, so ${n === 1 ? 'it was' : 'they were'} made the current way.`,
  };
  const extension = {
    name: 'comfy',
    preflight(ep) {
      const notes = ep && ep.dir ? readNotes(ep.dir) : [];
      if (!notes.length) return {};
      const groups = {};
      for (const n of notes) { const what = /^clip/.test(n.where) ? 'clips' : /^thumb/.test(n.where) ? 'thumbnail pictures' : 'pictures'; const k = `${n.code === 'COMFY_DOWN' ? 'COMFY_DOWN' : 'other'}|${what}`; (groups[k] = groups[k] || []).push(n); }
      return { warnings: Object.entries(groups).map(([k, list]) => { const [code, what] = k.split('|'); const one = list.length === 1 ? what.replace(/s$/, '').replace(/pictures$/, 'picture') : what; return { code: code === 'COMFY_DOWN' ? 'COMFY_DOWN' : 'COMFY_FALLBACK', message: (NOTE_WORDS[code] || NOTE_WORDS.other)(list.length, list.length === 1 ? one : what) + (code !== 'COMFY_DOWN' && list[0].message ? ` (${String(list[0].message).slice(0, 160)})` : '') }; }) };
    },
  };

  // ---- running a workflow for the pipeline
  async function upload(base, file) {
    let buf; try { buf = fs.readFileSync(file); } catch (_) { return say('MISSING_FILE', 'The picture to start from is not there.'); }
    const r = await SB.comfyUpload(base, buf.toString('base64'), `autoinjector-yt-${crypto.randomBytes(4).toString('hex')}${path.extname(file) || '.png'}`);
    return r.ok ? r : say('COMFY_UPLOAD', 'ComfyUI did not take the picture upload.');
  }
  function paramsFor(rec, want) { const names = new Set(SW.paramNames(rec.workflow, rec.bindings)); const out = {}; for (const [k, v] of Object.entries(want)) if (v !== undefined && v !== null && v !== '' && names.has(k)) out[k] = v; return out; }
  function overrideParams(ch, kind) {
    const ov = settingsOf(ch).overrides[kind] || {};
    const p = {};
    if (ov.sampler) p.sampler = ov.sampler; if (ov.scheduler) p.scheduler = ov.scheduler;
    if (ov.steps) p.steps = ov.steps; if (ov.cfg != null) p.cfgScale = ov.cfg;
    return { p, ov };
  }
  const mapSampler = (s) => SB.toComfySampler(s).sampler_name;
  async function runRecord(base, rec, params, o, wantVideo) {
    const sub = SW.substitute(rec.workflow, params, rec.bindings, { mapSampler: (s) => (/^[a-z0-9_]+$/.test(String(s)) ? s : mapSampler(s)) });
    if (!sub.ok) return say('PARAMS_LOST', sub.message);
    const r = await runGraph(base, sub.workflow, { timeoutMs: wantVideo ? timeouts.clip : timeouts.picture, signal: o.signal, pollMs: deps.pollMs });
    if (!r.ok) return r;
    const f = r.files.find((x) => (wantVideo ? VIDEO_EXT : IMAGE_EXT).test(x.name)) || (wantVideo ? null : r.files[0]);
    if (!f) return say('COMFY_NO_OUTPUT', wantVideo ? 'ComfyUI made no video file.' : 'ComfyUI made no picture.');
    return { ok: true, file: f };
  }
  function keep(o, kind, f) {
    const dir = path.join(o.dir, 'comfy');
    fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, `${kind}-${String(o.index || 0).padStart(3, '0')}-${Date.now().toString(36)}${path.extname(f.name) || (kind === 'clip' ? '.mp4' : '.png')}`);
    fs.writeFileSync(out, f.buffer);
    return out;
  }
  const where = (o, prefix) => `${prefix}:${Number(o.index) || 0}`;
  /** A failure the pipeline turns into "the current way + a ⚠️ note". */
  function fallback(o, w, r, t0, kind) {
    log({ step: o.step || 'visuals', kind, code: r.code || 'COMFY_FAILED', ms: Date.now() - t0 });
    if (r.code !== 'CANCELLED') note(o.dir, w, r.code || 'COMFY_FAILED', r.message);
    return Object.assign({ fallback: true }, r);
  }
  const wants = (ch) => !!(ch && deps.base && settingsOf(ch).use === 'comfy'); // (no ComfyUI link in this build: the current way, no note)

  /** yt-media makePicture: a scene / host / thumbnail picture through the channel's workflow.
   *  o: { channel, dir, index, step, width, height, seed, negativePrompt, characterLock, initImage, denoise, host, thumbnail, signal }
   *  → { ok, path, seed, kind } | { ok:false, skip:true } (the channel does not use ComfyUI) | { ok:false, fallback:true, code, message } */
  async function picture(prompt, o = {}) {
    const ch = o.channel;
    if (!wants(ch) || !o.dir) return { ok: false, skip: true };
    const t0 = Date.now();
    const isThumb = !!o.thumbnail || o.step === 'thumbnail';
    const w = where(o, isThumb ? 'thumb' : 'pic');
    const base = await baseUrl();
    if (!base) return fallback(o, w, say('COMFY_DOWN', 'ComfyUI is not running.'), t0, 'picture');
    const inf = await infoFor(base);
    if (!inf.ok) return fallback(o, w, say('COMFY_DOWN', 'ComfyUI is not answering.'), t0, 'picture');
    let kind = (o.host || (isThumb && o.initImage)) ? 'host' : (isThumb ? 'thumbnail' : 'picture');
    let got = await ensure(ch, kind, inf.info);
    if (got.ok && kind === 'host' && (got.record.bindings || {}).image && !exists(o.initImage)) { kind = isThumb ? 'thumbnail' : 'picture'; got = await ensure(ch, kind, inf.info); } // no reference picture yet: the seed lock
    if (!got.ok) return fallback(o, w, got, t0, kind);
    const rec = got.record;
    const lock = await lockOf(o.characterLock);
    const { looks } = await looksFor(ch, kind);
    let text = String(prompt || '');
    if (looks.template && /\{subject\}/.test(looks.template)) text = looks.template.replace(/\{subject\}/g, text);
    if (lock) text = [...(lock.triggerWords || []), lock.prompt, text].map((x) => String(x || '').trim()).filter(Boolean).join(', ');
    if (isThumb) text = `${text}, ${THUMB_SUFFIX}`;
    const negative = [o.negativePrompt || looks.negative || DEFAULT_NEGATIVE, lock && lock.negative].filter(Boolean).join(', ');
    const sizes = (rec.meta && rec.meta.sizes) || FAMILY_SIZES.sd15;
    const [W, H] = isThumb || (Number(o.width) > Number(o.height)) ? sizes.landscape : sizes.portrait;
    const seed = Number.isInteger(o.seed) && o.seed >= 0 ? o.seed : (lock && Number.isInteger(lock.seed) && lock.seed >= 0 ? lock.seed : SB.randomSeed());
    const { p, ov } = overrideParams(ch, kind);
    const want = Object.assign({ prompt: text.slice(0, 4000), negativePrompt: negative.slice(0, 2000), seed, width: W, height: H }, p);
    if ((rec.bindings || {}).image) {
      const up = await upload(base, o.initImage);
      if (!up.ok) return fallback(o, w, up, t0, kind);
      want.image = up.name;
      if (rec.variant === 'img2img') want.denoise = ov.denoise != null ? ov.denoise : (Number(o.denoise) > 0 ? Number(o.denoise) : 0.62);
    } else if (ov.denoise != null && rec.variant !== 'ipadapter') want.denoise = ov.denoise;
    const missing = rec.required.filter((n) => n !== 'image' && !SW.resolveTargets(rec.workflow, n, rec.bindings).length);
    if (missing.length) return fallback(o, w, say('PARAMS_LOST', `The workflow has no place for ${missing.map((m) => PARAM_WORDS[m] || m).join(', ')}.`), t0, kind);
    const r = await runRecord(base, rec, paramsFor(rec, want), o, false);
    if (!r.ok) return fallback(o, w, r, t0, kind);
    const file = keep(o, kind, r.file);
    note(o.dir, w, null);
    log({ step: o.step || 'visuals', kind, ok: true, variant: rec.variant, edited: rec.source === 'imported' ? 1 : undefined, ms: Date.now() - t0 });
    return { ok: true, path: file, seed, kind, variant: rec.variant };
  }

  /** yt-media makeVisual: the scene's clip from its picture. o: makeVisual's opts (+ step). → like picture() */
  async function clip(scene, picturePath, o = {}) {
    const ch = o.channel;
    if (!wants(ch) || !o.dir) return { ok: false, skip: true };
    const t0 = Date.now(); const w = where(o, 'clip');
    const base = await baseUrl();
    if (!base) return fallback(o, w, say('COMFY_DOWN', 'ComfyUI is not running.'), t0, 'clip');
    const inf = await infoFor(base);
    if (!inf.ok) return fallback(o, w, say('COMFY_DOWN', 'ComfyUI is not answering.'), t0, 'clip');
    const got = await ensure(ch, 'clip', inf.info);
    if (!got.ok) { // no video model in ComfyUI: quietly the 🎬 Video way (no note unless something broke)
      if (['NO_VIDEO_MODEL', 'NODE_MISSING', 'NO_VIDEO_SAVE'].includes(got.code)) { log({ step: 'clip', code: got.code }); return { ok: false, skip: true, code: got.code }; }
      return fallback(o, w, got, t0, 'clip');
    }
    const rec = got.record; const m = rec.meta || {};
    const ep = o.episode || {};
    const voiceSec = Number(((ep.files && ep.files.voice_seconds) || [])[o.index]) || 0;
    const seconds = clamp(voiceSec || Number(o.clipSeconds) || 4, 1, 5);
    const fps = m.fps || 16; const maxF = m.max_frames || 81;
    const frames = Math.min(maxF, 4 * Math.round((seconds * fps) / 4) + 1);
    const sizes = m.sizes || VIDEO.wan22;
    const long = String(o.format || ch.format) === 'long';
    const [W, H] = sizes[long ? 'landscape' : 'portrait'];
    const up = await upload(base, picturePath);
    if (!up.ok) return fallback(o, w, up, t0, 'clip');
    const { p } = overrideParams(ch, 'clip');
    const want = Object.assign({ image: up.name, prompt: String((scene && (scene.motion || scene.visual)) || '').slice(0, 1000), negativePrompt: VIDEO_NEGATIVE, seed: Number.isInteger(o.seed) && o.seed >= 0 ? o.seed : SB.randomSeed(), length: frames, width: W, height: H, fps }, p);
    const r = await runRecord(base, rec, paramsFor(rec, want), o, true);
    if (!r.ok) return fallback(o, w, r, t0, 'clip');
    const file = keep(o, 'clip', r.file);
    note(o.dir, w, null);
    log({ step: 'clip', ok: true, variant: rec.variant, frames, ms: Date.now() - t0 });
    return { ok: true, path: file, seconds: Math.round(((frames - 1) / fps) * 100) / 100, kind: 'clip', variant: rec.variant };
  }

  // ---- the 🧩 Workflows panel
  function list(chId) {
    const ch = store.getChannel(String(chId || ''));
    if (!ch) return say('NO_CHANNEL', 'That channel was not found.');
    const s = settingsOf(ch);
    const workflows = KINDS.map((k) => { const r = load(ch.id, k); return r ? Object.assign({ built: true }, summarize(r, ch)) : { kind: k, label: KIND_LABEL[k], built: false, overrides: s.overrides[k] || {}, upscale: upscaleOn(ch, k), note: 'Not built yet — it is built from your ComfyUI the first time it is needed, or press ⟳ Rebuild.' }; });
    return { ok: true, channel_id: ch.id, use: s.use, use_label: USE_LABEL[s.use], uses: USE_LABEL, settings: s, workflows, install: INSTALL_HELP, folder: dirOf(ch.id) };
  }
  function exportKind(chId, kind) {
    const ch = store.getChannel(String(chId || ''));
    if (!ch) return say('NO_CHANNEL', 'That channel was not found.');
    if (!KINDS.includes(kind)) return say('BAD_KIND', `Which workflow? ${KINDS.join(', ')}.`);
    const rec = load(ch.id, kind);
    if (!rec) return say('NOT_BUILT', 'That workflow is not built yet — press ⟳ Rebuild first (ComfyUI must be running).');
    const dir = path.join(dirOf(ch.id), 'export');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${String(ch.name).replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || ch.id}-${kind}.json`);
    fs.writeFileSync(file, JSON.stringify(rec.workflow, null, 2));
    log({ step: 'export', kind, nodes: Object.keys(rec.workflow).length });
    return { ok: true, kind, path: file, folder: dir, workflow: rec.workflow, message: 'Saved. Drag the file into ComfyUI to see and change the nodes; then Workflow → Export (API) and ⤒ Import it here. Keep the nodes titled “AutoInjector · …” — that is where the prompt, seed, size and picture go.' };
  }
  /** ⤒ Import an edited workflow: an API-format graph (object or JSON text). Its named parameters must still bind. */
  async function importKind(chId, kind, raw) {
    const ch = store.getChannel(String(chId || ''));
    if (!ch) return say('NO_CHANNEL', 'That channel was not found.');
    if (!KINDS.includes(kind)) return say('BAD_KIND', `Which workflow? ${KINDS.join(', ')}.`);
    let wf = raw;
    if (typeof wf === 'string') { if (wf.length > 8 * 1024 * 1024) return say('TOO_BIG', 'That file is too big for a workflow.'); try { wf = JSON.parse(wf.replace(/^﻿/, '')); } catch (_) { return say('BAD_WORKFLOW', 'That is not a workflow file (it is not valid JSON).'); } }
    if (isObj(wf) && isObj(wf.autoinjector) && isObj(wf.workflow)) wf = wf.workflow;
    const chk = SW.checkWorkflow(wf);
    if (!chk.ok) return say(chk.code || 'BAD_WORKFLOW', chk.code === 'UI_FORMAT' ? 'This is ComfyUI\'s normal save. In ComfyUI use Workflow → Export (API) (older versions: ⚙ Settings → Dev mode → “Save (API Format)”) and import that file.' : chk.message);
    const graph = chk.workflow;
    const old = load(ch.id, kind);
    const bindings = rebind(graph, old);
    const required = REQUIRED[kind].concat(kind === 'host' && old && (old.bindings || {}).image ? ['image'] : []);
    const lost = required.filter((n) => !(bindings[n] && bindings[n].length));
    if (lost.length) return say('PARAMS_LOST', `Your edited workflow lost where AutoInjector puts ${lost.map((n) => PARAM_WORDS[n] || n).join(', ')}. Keep the nodes titled “AutoInjector · …” (or the Load Image / KSampler / Empty Latent nodes) and import it again.`, { lost });
    const nodes = Object.values(graph);
    if (kind === 'clip' ? !nodes.some((n) => VIDEO_SAVES.test(n.class_type)) : !nodes.some((n) => /^(SaveImage|PreviewImage)$/.test(n.class_type))) return say('NO_OUTPUT', kind === 'clip' ? 'The workflow saves no video (SaveVideo / SaveWEBM / animated WEBP).' : 'The workflow saves no picture (Save Image).');
    const dry = SW.substitute(graph, { prompt: 'test', seed: 1 }, bindings);
    if (!dry.ok) return say('PARAMS_LOST', dry.message);
    const base = await baseUrl();
    let checked = false;
    if (base) {
      const inf = await infoFor(base, true);
      if (inf.ok) {
        const v = validateGraph(graph, inf.info);
        if (!v.ok) return say('DOES_NOT_FIT', `This ComfyUI cannot run it: ${v.problems.slice(0, 3).map((p) => p.message).join(' ')}`, { problems: v.problems.slice(0, 10) });
        checked = true;
      }
    }
    const rec = { version: BUILDER_VERSION, kind, channel_id: ch.id, name: `${ch.name} · ${KIND_LABEL[kind]} (your edit)`, source: 'imported', variant: 'your edit', built_at: old ? old.built_at : null, imported_at: new Date().toISOString(), key: null, fingerprint: null, workflow: graph, bindings, required, meta: (old && old.meta) || (kind === 'clip' ? { fps: 16, max_frames: 81, sizes: { portrait: VIDEO.adopted.portrait, landscape: VIDEO.adopted.landscape } } : { sizes: FAMILY_SIZES.sd15 }), models: {}, notes: checked ? [] : ['ComfyUI was not running, so it is checked against ComfyUI the first time it is used.'] };
    for (const n of nodes) { if (n.class_type === 'CheckpointLoaderSimple') rec.models.checkpoint = n.inputs.ckpt_name; if (n.class_type === 'LoraLoader') (rec.models.loras = rec.models.loras || []).push(n.inputs.lora_name); if (n.class_type === 'UNETLoader') rec.models.unet = n.inputs.unet_name; if (n.class_type === 'UpscaleModelLoader') rec.models.upscaler = n.inputs.model_name; }
    save(ch.id, rec);
    log({ step: 'import', kind, nodes: nodes.length, checked: checked ? 1 : 0 });
    return Object.assign({ ok: true, kind, checked, message: `Your edited workflow is used for ${KIND_LABEL[kind].toLowerCase()} from now on (⟳ Rebuild goes back to the built one).` }, list(ch.id));
  }
  function setOverrides(ch, kind, patch, reset) {
    const s = settingsOf(ch);
    const ov = Object.assign({}, s.overrides);
    ov[kind] = reset ? {} : normOverride(Object.assign({}, ov[kind] || {}, isObj(patch) ? patch : {}));
    for (const k of Object.keys(isObj(patch) ? patch : {})) if (patch[k] === null || patch[k] === '') delete ov[kind][k];
    return store.saveChannel(Object.assign({}, ch, { comfy: { use: s.use, overrides: ov } }));
  }

  // ---- IPC (the 🧩 Workflows panel, 🎩 Alfred)
  function register(ipcMain, o = {}) {
    const safe = o.safe || ((fn) => async (_e, p) => fn(p && typeof p === 'object' ? p : {}));
    const chOf = (p) => store.getChannel(String(p.channel_id || '')) || (!p.channel_id && store.listChannels().length === 1 ? store.listChannels()[0] : null);
    const noCh = say('NO_CHANNEL', 'Which channel? (channel_id)');
    ipcMain.handle('yt:workflows', safe(async (p) => {
      const ch = chOf(p); if (!ch) return noCh;
      return Object.assign(list(ch.id), { comfy: await status(false) });
    }));
    ipcMain.handle('yt:workflows-rebuild', safe(async (p) => {
      const ch = chOf(p); if (!ch) return noCh;
      const kinds = Array.isArray(p.kinds) ? p.kinds.map(String) : p.kind ? [String(p.kind)] : null;
      return build(ch.id, { kinds });
    }));
    ipcMain.handle('yt:workflow-set', safe(async (p) => {
      let ch = chOf(p); if (!ch) return noCh;
      const kind = p.kind != null ? String(p.kind) : null;
      if (kind && !KINDS.includes(kind)) return say('BAD_KIND', `Which workflow? ${KINDS.join(', ')}.`);
      const msgs = [];
      if (p.use !== undefined) {
        if (!USES.includes(p.use)) return say('BAD_USE', 'use: "comfy" (ComfyUI workflows) or "current" (the current way).');
        const r = store.saveChannel(Object.assign({}, ch, { comfy: { use: p.use, overrides: settingsOf(ch).overrides } })); if (!r.ok) return r; ch = r.channel;
        msgs.push(`Pictures and clips are made with ${USE_LABEL[p.use]}.`);
      }
      if (p.overrides !== undefined || p.reset_overrides) {
        if (!kind) return say('NEED_KIND', 'Which workflow are the settings for? (kind: picture, host, clip, thumbnail)');
        const r = setOverrides(ch, kind, p.overrides, !!p.reset_overrides); if (!r.ok) return r; ch = r.channel;
        msgs.push(`${KIND_LABEL[kind]}: settings saved (used from the next picture on).`);
      }
      if (p.workflow !== undefined || p.import_file) {
        if (!kind) return say('NEED_KIND', 'Which workflow is this? (kind: picture, host, clip, thumbnail)');
        let raw = p.workflow;
        if (p.import_file) {
          const f = String(p.import_file);
          if (!/\.json$/i.test(f)) return say('BAD_FILE', 'Pick a .json workflow file.');
          try { if (fs.statSync(f).size > 8 * 1024 * 1024) return say('TOO_BIG', 'That file is too big for a workflow.'); raw = fs.readFileSync(f, 'utf8'); } catch (_) { return say('NO_FILE', 'That file was not found.'); }
        }
        const r = await importKind(ch.id, kind, raw); if (!r.ok) return r;
        msgs.push(r.message);
      }
      if (p.reset) { // back to the built one
        if (!kind) return say('NEED_KIND', 'Which workflow? (kind)');
        const r = await build(ch.id, { kinds: [kind] }); if (!r.ok) return r;
        msgs.push(`${KIND_LABEL[kind]}: back to the built workflow.`);
      }
      if (!msgs.length) return say('NOTHING', 'Nothing to change — give use, overrides (with kind), workflow / import_file (with kind) or reset.');
      return Object.assign(list(ch.id), { message: msgs.join(' ') });
    }));
    ipcMain.handle('yt:workflow-export', safe(async (p) => {
      const ch = chOf(p); if (!ch) return noCh;
      const r = exportKind(ch.id, String(p.kind || ''));
      if (r.ok && p.open && typeof o.openPath === 'function') { try { await o.openPath(r.folder); } catch (_) {} }
      return r;
    }));
  }

  return { picture, clip, build, ensure, list, exportKind, importKind, setOverrides, settingsOf, wants, extension, register, status, load, readNotes };
}

module.exports = {
  createYtComfy, normComfy, settingsOf, validateGraph, buildKind, fingerprint, rebind, summarize, runGraph, ipadapterReady, videoWorkflowShape,
  // graph building blocks other builders reuse (av-look.js): /object_info readers, the checked node adder
  specOf, has, options, newGraph, pick, BuildError,
  KINDS, KIND_LABEL, USES, USE_LABEL, REQUIRED, INSTALL_HELP, FAMILY_SIZES, VIDEO, BUILDER_VERSION,
};
