'use strict';
/*
 * av-look.js — 🧑‍🎨 the avatar's identity engine: the same face, the same person, in any outfit / pose / place.
 *
 * Pure-ish: no Electron, every outside thing comes in through deps:
 *   deps = { sd, comfyBase, fetch, library, judge, video, log, root, dirOf, faceSimilarity, now }
 *     sd          sd-studio.js (requestFrom, status) — the 🎨 Images engine for A1111 / Forge / reForge / SD.Next
 *     comfyBase   the ComfyUI address (string, or a function → string | null) — av-look builds its own graphs there
 *     library     sd-library.js (getLock / saveLock) — the 🎨 character locks
 *     judge       the 🧑‍⚖️ AI judge: { compare(ref, img) } (two pictures) or { judge(img, opts) } / a function (one picture)
 *     faceSimilarity  optional (ref, img) → number 0..1 | { score } — a local face-embedding check, when someone adds one
 *     root / dirOf    where the avatar's folder is: dirOf(avatar) → folder, else <root>/<avatar.id>, else avatar._dir
 *
 * The strongest identity method that is really installed is used, checked against the live /object_info:
 *   instantid   ComfyUI_InstantID (cubiq): InstantIDModelLoader + InstantIDFaceAnalysis + ControlNetLoader(InstantID) → ApplyInstantID   (SDXL)
 *   pulid       PuLID_ComfyUI (cubiq): PulidModelLoader + PulidEvaClipLoader + PulidInsightFaceLoader → ApplyPulid                     (SDXL)
 *   faceid      ComfyUI_IPAdapter_plus (cubiq): IPAdapterUnifiedLoaderFaceID → IPAdapterFaceID (FaceID models + insightface)
 *   plusface    ComfyUI_IPAdapter_plus: IPAdapterUnifiedLoader ("PLUS FACE") → IPAdapterAdvanced (plus-face model + CLIP-ViT-H)
 *   controlnet  A1111 / Forge ControlNet: an InstantID / FaceID / IP-Adapter unit with the reference (names from its own lists)
 *   img2img     start from the reference picture (denoise)
 *   seed        the lock's seed and words only
 * Optional on top: an openpose ControlNet from a pose picture, a face pass (ComfyUI Impact Pack FaceDetailer / A1111
 * ADetailer). Every ComfyUI graph is built from the live node list (yt-comfy.js newGraph) and validated before it is
 * queued (yt-comfy.js validateGraph). Nothing here invents a node: a node the ComfyUI does not list is never used.
 *
 *   capabilities(deps, {avatar})          → { method, label, backend, available, missing:[{what, why, install, oneClick?}], extras, notes }
 *   makeReferences(avatar, {count, views, upload:{path, consent}}, deps) → [paths]   (avatars/<id>/refs/)
 *   render(avatar, {outfit, pose, place, expression, camera, lighting, style, aspect, pose_image, seed}, deps)
 *                                         → { path, method, seed, same, rerolled, notes }  (avatars/<id>/renders/)
 *   samePerson(avatar, imagePath, deps)   → { score 0..1 | null, ok true|false|null, by: 'face'|'judge'|'none' }
 *   lockFor(avatar, deps?)                → an sd-library lock object (with refs + identity_method); syncLock saves it
 * Failures throw an Error with .code and a plain-words .message (no ids, no tracebacks).
 * The lock hook (sd-library applyLock → identity) is served by a1111WithIdentity / comfyGenerateWithIdentity.
 * Logs: codes and numbers only — never the profile, the prompt or a path.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const SB = require('./sd-backends');
const YC = require('./yt-comfy');

const TAG = 'av-look';
const METHODS = Object.freeze([
  { id: 'instantid', label: 'InstantID (ComfyUI)', backend: 'comfy', ref: true },
  { id: 'pulid', label: 'PuLID (ComfyUI)', backend: 'comfy', ref: true },
  { id: 'faceid', label: 'IP-Adapter FaceID (ComfyUI)', backend: 'comfy', ref: true },
  { id: 'plusface', label: 'IP-Adapter Plus Face (ComfyUI)', backend: 'comfy', ref: true },
  { id: 'controlnet', label: 'ControlNet face reference (Forge / A1111)', backend: 'a1111', ref: true },
  { id: 'img2img', label: 'Start from the reference picture (img2img)', backend: 'any', ref: true },
  { id: 'seed', label: 'Same seed and words only', backend: 'any', ref: false },
]);
const METHOD_IDS = METHODS.map((m) => m.id);
const LABEL = Object.fromEntries(METHODS.map((m) => [m.id, m.label]));
const REF_VIEWS = Object.freeze(['front', 'three_quarter', 'side']);
const REF_PHRASE = {
  front: 'head and shoulders portrait, facing the camera, looking straight ahead',
  three_quarter: 'head and shoulders portrait, three-quarter view, head turned slightly to one side',
  side: 'head and shoulders portrait, side profile view',
};
const REF_WORDS = 'neutral expression, simple plain neutral clothing, plain light grey background, soft even studio lighting, sharp focus on the face';
const REF_NEGATIVE = 'multiple people, hat, sunglasses, hands over face, busy background, text, watermark, cropped head, blurry';
const DEFAULT_NEGATIVE = 'blurry, lowres, deformed face, extra fingers, bad hands, text, watermark, signature, multiple people';
const CAMERA = {
  'close-up': 'close-up portrait, face in focus', closeup: 'close-up portrait, face in focus', portrait: 'portrait, head and shoulders',
  half: 'medium shot, from the waist up', 'half body': 'medium shot, from the waist up', full: 'full body shot, the whole figure visible', 'full body': 'full body shot, the whole figure visible',
};
const ASPECTS = { '1:1': [1, 1], '2:3': [2, 3], '3:2': [3, 2], '3:4': [3, 4], '4:3': [4, 3], '9:16': [9, 16], '16:9': [16, 9] };
// the 🧑‍🎨 tab's shape names (av-studio.js ASPECTS) → the ratios above
const ASPECT_NAMES = { portrait: '2:3', square: '1:1', landscape: '3:2', wide: '16:9', tall: '9:16' };
/** '2:3' / 'portrait' → '2:3'; unknown → null (empty → null too) */
function aspectOf(a) {
  const k = String(a == null ? '' : a).trim().toLowerCase();
  if (!k) return null;
  if (ASPECTS[k]) return k;
  return ASPECT_NAMES[k] || null;
}
const APPEARANCE_FIXED = ['physique', 'face', 'eyes', 'hair', 'skin', 'markings', 'anatomy']; // clothing / accessories / posture change per render
const IMG_RE = /\.(png|jpe?g|webp)$/i;
const THRESHOLD = { face: 0.5, judge: 0.6 }; // face: cosine distance ≤ 0.5 is the same person; judge: score ≥ 0.6

// ------------------------------------------------------------------ install guidance (plain words, exact names)
const IPA_REPO = 'https://github.com/cubiq/ComfyUI_IPAdapter_plus';
const INSTALL = Object.freeze({
  instantid: { what: 'InstantID (ComfyUI)', install: 'Custom node "ComfyUI_InstantID" (cubiq) — install it with ComfyUI-Manager or the one-click add-on button. Models: ip-adapter.bin from InstantX/InstantID → models/instantid/; the InstantID ControlNet (diffusion_pytorch_model.safetensors from InstantX/InstantID, ControlNetModel folder — rename it e.g. instantid-controlnet.safetensors) → models/controlnet/; the antelopev2 face models → models/insightface/models/antelopev2/; Python packages insightface and onnxruntime (onnxruntime-gpu on NVIDIA). Works with SDXL checkpoints only.', oneClick: { kind: 'addon', app: 'comfy', url: 'https://github.com/cubiq/ComfyUI_InstantID' } },
  pulid: { what: 'PuLID (ComfyUI)', install: 'Custom node "PuLID_ComfyUI" (cubiq) — ComfyUI-Manager or the one-click add-on button. Model: ip-adapter_pulid_sdxl_fp16.safetensors (huchenlei/ipadapter_pulid) → models/pulid/; EVA02-CLIP-L-14-336 downloads by itself on the first run; antelopev2 face models → models/insightface/models/antelopev2/; Python packages facexlib, insightface, onnxruntime, ftfy, timm. SDXL checkpoints only.', oneClick: { kind: 'addon', app: 'comfy', url: 'https://github.com/cubiq/PuLID_ComfyUI' } },
  faceid: { what: 'IP-Adapter FaceID (ComfyUI)', install: 'Custom node "ComfyUI_IPAdapter_plus" (cubiq) — ComfyUI-Manager or the one-click add-on button. Models: ip-adapter-faceid-plusv2_sd15.bin (or _sdxl.bin) → models/ipadapter/; its LoRA ip-adapter-faceid-plusv2_sd15_lora.safetensors (or _sdxl_lora) → models/loras/; CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors → models/clip_vision/; the Python package insightface (and onnxruntime) — its buffalo_l face model downloads by itself.', oneClick: { kind: 'addon', app: 'comfy', url: IPA_REPO } },
  plusface: { what: 'IP-Adapter Plus Face (ComfyUI)', install: 'Custom node "ComfyUI_IPAdapter_plus" (cubiq) — ComfyUI-Manager or the one-click add-on button. Models: ip-adapter-plus-face_sd15.safetensors (SD 1.5) or ip-adapter-plus-face_sdxl_vit-h.safetensors (SDXL) → models/ipadapter/; CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors → models/clip_vision/. No insightface needed.', oneClick: { kind: 'addon', app: 'comfy', url: IPA_REPO } },
  controlnet: { what: 'ControlNet face reference (Forge / A1111)', install: 'Forge and reForge have ControlNet built in; Automatic1111 needs the sd-webui-controlnet extension (one-click add-on "ControlNet"). Then put an IP-Adapter model in the ControlNet models folder (models/ControlNet): ip-adapter-faceid-plusv2_sd15.bin (+ its LoRA in models/Lora, and the Python package insightface) or ip-adapter-plus-face_sd15.safetensors / ip-adapter-plus-face_sdxl_vit-h.safetensors; for InstantID on SDXL: ip-adapter_instant_id_sdxl.bin and control_instant_id_sdxl.safetensors. Restart the WebUI.', oneClick: { kind: 'addon', app: 'a1111', id: 'controlnet' } },
  pose: { what: 'Pose from a picture', install: 'An openpose ControlNet model in the ControlNet models folder (ComfyUI: models/controlnet — e.g. control_v11p_sd15_openpose.pth, or an SDXL openpose model). To read a pose from an ordinary photo ComfyUI also needs "comfyui_controlnet_aux" (one-click add-on "ControlNet preprocessors"); without it the pose picture must already be a pose skeleton.', oneClick: { kind: 'addon', app: 'comfy', id: 'controlnet-aux' } },
  face_fix: { what: 'A second pass on the face', install: 'ComfyUI: "Impact Pack" (one-click add-on) plus "ComfyUI-Impact-Subpack" (ltdrdata) for the face detector, and face_yolov8m.pt → models/ultralytics/bbox/. Forge / A1111: the ADetailer extension (one-click add-on).', oneClick: { kind: 'addon', app: 'comfy', id: 'impact-pack' } },
  face_check: { what: 'Face similarity check', install: 'Custom node "ComfyUI_FaceAnalysis" (cubiq) with the Python package insightface (or dlib). Without it the AI judge is asked “same person?” instead.', oneClick: { kind: 'addon', app: 'comfy', url: 'https://github.com/cubiq/ComfyUI_FaceAnalysis' } },
});

// ------------------------------------------------------------------ small helpers
class LookError extends Error { constructor(code, message) { super(message); this.code = code; this.plain = true; } }
const fail = (code, message) => { throw new LookError(code, message); };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, n) => String(v == null ? '' : v).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, n || 2000);
const isFile = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } };
const randomSeed = () => crypto.randomBytes(4).readUInt32LE(0) % 2147483647;
const familyOf = (ck) => (/xl|pony|illustrious|noob|playground|juggernautx|sd3|flux/i.test(String(ck || '')) ? 'xl' : 'sd15');
const stamp = (now) => { const d = new Date(now || Date.now()); const z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; };
function logger(deps) { return (d) => { try { if (deps && typeof deps.log === 'function') deps.log(TAG, d); } catch (_) {} }; }
function nowOf(deps) { return deps && typeof deps.now === 'function' ? deps.now() : Date.now(); }
function isImageFile(p) {
  try {
    const fd = fs.openSync(p, 'r'); const h = Buffer.alloc(12); fs.readSync(fd, h, 0, 12, 0); fs.closeSync(fd);
    return (h[0] === 0x89 && h[1] === 0x50) || (h[0] === 0xff && h[1] === 0xd8) || (h.toString('latin1', 0, 4) === 'RIFF' && h.toString('latin1', 8, 12) === 'WEBP');
  } catch (_) { return false; }
}
function extOf(buf) { return buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg' : buf[0] === 0x52 && buf[1] === 0x49 ? 'webp' : 'png'; }

function dirOf(avatar, deps) {
  const d = deps || {};
  if (typeof d.dirOf === 'function') { const x = d.dirOf(avatar); if (x) return x; }
  if (d.root && avatar && avatar.id) return path.join(d.root, String(avatar.id).replace(/[^\w.-]+/g, '_'));
  if (avatar && avatar._dir) return avatar._dir;
  return fail('NO_FOLDER', 'AutoInjector does not know where this avatar\'s pictures go.');
}
function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); return p; }

/** The avatar's main reference picture (the one marked main, else the first that exists). */
function mainRef(avatar) {
  const refs = (avatar && avatar.look && Array.isArray(avatar.look.refs)) ? avatar.look.refs : [];
  const ok = refs.filter((r) => r && isFile(r.path));
  const m = ok.find((r) => r.main) || ok[0];
  return m ? m.path : null;
}
function refPaths(avatar) {
  const refs = (avatar && avatar.look && Array.isArray(avatar.look.refs)) ? avatar.look.refs : [];
  const ok = refs.filter((r) => r && r.path);
  ok.sort((a, b) => (b.main ? 1 : 0) - (a.main ? 1 : 0));
  return ok.map((r) => String(r.path)).slice(0, 6);
}

async function resolve(v) { try { return typeof v === 'function' ? await v() : v; } catch (_) { return null; } }

// ------------------------------------------------------------------ the lock (sd-library) kept in step
/** The sd-library lock for this avatar: the user's own lock (LoRAs, trigger words) + the avatar's identity text,
 *  checkpoint, seed and reference pictures. */
function lockFor(avatar, deps) {
  const a = avatar || {};
  const p = a.profile || {};
  const look = a.look || {};
  let base = null;
  try { base = look.lock_id && deps && deps.library && deps.library.getLock ? deps.library.getLock(look.lock_id) : null; } catch (_) { base = null; }
  const name = str((p.identity && p.identity.name) || a.name, 120) || 'Avatar';
  const lock = {
    id: (base && base.id) || look.lock_id || undefined,
    character: (base && base.character) || name,
    book: (base && base.book) || '',
    loras: (base && Array.isArray(base.loras)) ? base.loras.slice() : [],
    triggerWords: (base && Array.isArray(base.triggerWords)) ? base.triggerWords.slice() : [],
    prompt: str(p.identity_text, 2000) || (base && base.prompt) || '',
    negative: (base && base.negative) || '',
    checkpoint: look.checkpoint || (base && base.checkpoint) || '',
    seed: Number.isInteger(look.seed) && look.seed >= 0 ? look.seed : (base && Number.isInteger(base.seed) ? base.seed : -1),
    width: (base && base.width) || null, height: (base && base.height) || null,
    notes: (base && base.notes) || 'Kept in step with 🧑‍🎨 Avatars.',
    refs: refPaths(a),
    identity_method: METHOD_IDS.includes(look.method) ? look.method : '',
  };
  if (!lock.id) delete lock.id;
  return lock;
}
/** Save lockFor(avatar) into the 🎨 library. → the saved lock (its id belongs in avatar.look.lock_id). */
function syncLock(avatar, deps) {
  const lib = deps && deps.library;
  if (!lib || typeof lib.saveLock !== 'function') return fail('NO_LIBRARY', 'The 🎨 Images library is not available, so the character lock could not be saved.');
  const r = lib.saveLock(lockFor(avatar, deps));
  if (!r || !r.ok) return fail('LOCK_NOT_SAVED', (r && r.message) || 'The character lock could not be saved.');
  return r.lock;
}

// ------------------------------------------------------------------ the prompt
function presetText(list, v) {
  if (v == null || v === '') return { text: '' };
  if (isObj(v)) return { text: str(v.text || v.name, 600), pose_image: v.pose_image };
  const s = String(v);
  const hit = (Array.isArray(list) ? list : []).find((x) => x && (x.id === s || String(x.name || '').toLowerCase() === s.toLowerCase()));
  return hit ? { text: str(hit.text || hit.name, 600), pose_image: hit.pose_image } : { text: str(s, 600) };
}
function identityBits(avatar) {
  const p = (avatar && avatar.profile) || {};
  const out = [];
  if (p.identity_text) out.push(str(p.identity_text, 1200));
  const ap = isObj(p.appearance) ? p.appearance : {};
  for (const k of APPEARANCE_FIXED) if (ap[k]) out.push(str(ap[k], 300));
  return out;
}
/** Never-changing facts first, then what this render changes. → { prompt, negative, pose_image } */
function buildPrompt(avatar, o, lock) {
  const a = avatar || {}; const x = o || {};
  const outfit = presetText(a.wardrobe, x.outfit); const pose = presetText(a.poses, x.pose); const place = presetText(a.places, x.place);
  const cam = x.camera ? (CAMERA[String(x.camera).toLowerCase()] || str(x.camera, 200)) : '';
  const bits = [
    ...((lock && lock.triggerWords) || []),
    ...identityBits(a),
    x.expression ? `${str(x.expression, 200)} expression` : '',
    outfit.text ? `wearing ${outfit.text}` : '',
    pose.text, place.text ? `in ${place.text}` : '', cam, str(x.lighting, 200), str(x.style, 200),
  ].map((s) => String(s || '').trim()).filter(Boolean);
  const neg = [lock && lock.negative, DEFAULT_NEGATIVE].filter(Boolean).join(', ');
  return { prompt: bits.join(', '), negative: neg, pose_image: x.pose_image || pose.pose_image || null };
}
function sizeFor(aspect, family) {
  const r = ASPECTS[aspectOf(aspect)] || ASPECTS['2:3'];
  const area = family === 'xl' ? 1024 * 1024 : 512 * 768;
  const w = Math.sqrt(area * r[0] / r[1]);
  const round = (n) => Math.max(256, Math.round(n / 64) * 64);
  return { width: round(w), height: round(area / w) };
}

// ------------------------------------------------------------------ ComfyUI: what is installed
const opt = (info, cls, input) => YC.options(info, cls, input);
const famRe = (family) => (family === 'xl' ? /sdxl|xl/i : /sd15|sd1\.?5|sd_15/i);
const preferProvider = (list) => YC.pick(list, /^cuda$/i, /^rocm$/i, /^coreml$/i) || list[0];
function checkpointsOf(info) { return opt(info, 'CheckpointLoaderSimple', 'ckpt_name').filter((x) => !/refiner|inpaint/i.test(x)); }
/** The checkpoint for a method: the lock's when ComfyUI has it, else the first one (an SDXL one for SDXL-only methods). */
function chooseCheckpoint(info, want, needXl) {
  const all = opt(info, 'CheckpointLoaderSimple', 'ckpt_name');
  const pinned = want ? SB.resolveName(all, want) : '';
  if (pinned && all.includes(pinned)) {
    if (needXl && familyOf(pinned) !== 'xl') return { ok: false, why: 'it works with SDXL checkpoints only, and this avatar\'s checkpoint is SD 1.5' };
    return { ok: true, checkpoint: pinned };
  }
  const list = checkpointsOf(info).length ? checkpointsOf(info) : all;
  const ck = needXl ? list.find((x) => familyOf(x) === 'xl') : list[0];
  if (!ck) return { ok: false, why: needXl ? 'it works with SDXL checkpoints only, and ComfyUI has none' : 'ComfyUI lists no checkpoint (models/checkpoints is empty)' };
  return { ok: true, checkpoint: ck };
}
function missingNodes(info, nodes) { return nodes.filter((n) => !YC.has(info, n)); }

/** Can ComfyUI do this method? → { ok, why, checkpoint, files } */
function comfyMethod(info, id, want) {
  const nodesFor = {
    instantid: ['ApplyInstantID', 'InstantIDModelLoader', 'InstantIDFaceAnalysis', 'ControlNetLoader', 'LoadImage'],
    pulid: ['ApplyPulid', 'PulidModelLoader', 'PulidEvaClipLoader', 'PulidInsightFaceLoader', 'LoadImage'],
    faceid: ['IPAdapterUnifiedLoaderFaceID', 'IPAdapterFaceID', 'LoadImage'],
    plusface: ['IPAdapterUnifiedLoader', 'LoadImage'],
    img2img: ['LoadImage', 'ImageScale', 'VAEEncode'],
    seed: [],
  }[id];
  if (!nodesFor) return { ok: false, why: 'not a ComfyUI method' };
  const base = ['CheckpointLoaderSimple', 'CLIPTextEncode', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage'];
  const miss = missingNodes(info, [...base, ...nodesFor]);
  if (id === 'plusface' && !YC.has(info, 'IPAdapterAdvanced') && !YC.has(info, 'IPAdapter')) miss.push('IPAdapterAdvanced');
  if (miss.length) return { ok: false, why: `ComfyUI does not have the ${miss.slice(0, 3).join(', ')} node${miss.length > 1 ? 's' : ''}` };
  const xl = id === 'instantid' || id === 'pulid';
  const ck = chooseCheckpoint(info, want, xl);
  if (!ck.ok) return { ok: false, why: ck.why };
  const fam = familyOf(ck.checkpoint);
  const files = {};
  if (id === 'instantid') {
    files.instantid = opt(info, 'InstantIDModelLoader', 'instantid_file')[0];
    if (!files.instantid) return { ok: false, why: 'the InstantID model (ip-adapter.bin in models/instantid) is missing' };
    files.controlnet = YC.pick(opt(info, 'ControlNetLoader', 'control_net_name'), /instant.?id/i);
    if (!files.controlnet) return { ok: false, why: 'the InstantID ControlNet model (in models/controlnet, with "instantid" in its name) is missing' };
  } else if (id === 'pulid') {
    files.pulid = YC.pick(opt(info, 'PulidModelLoader', 'pulid_file'), /sdxl/i, /pulid/i);
    if (!files.pulid) return { ok: false, why: 'the PuLID model (ip-adapter_pulid_sdxl_fp16.safetensors in models/pulid) is missing' };
  } else if (id === 'faceid' || id === 'plusface') {
    if (!YC.has(info, 'IPAdapterModelLoader')) return { ok: false, why: 'AutoInjector cannot see the IP-Adapter model files (IPAdapterModelLoader is missing)' };
    const ipa = opt(info, 'IPAdapterModelLoader', 'ipadapter_file');
    const re = id === 'faceid' ? /faceid/i : /plus[-_ ]?face/i;
    files.ipadapter = ipa.filter((f) => re.test(f) && !/lora/i.test(f)).find((f) => famRe(fam).test(f));
    if (!files.ipadapter) return { ok: false, why: `there is no ${id === 'faceid' ? 'FaceID' : 'plus-face'} IP-Adapter model for ${fam === 'xl' ? 'SDXL' : 'SD 1.5'} in models/ipadapter` };
    const cv = opt(info, 'CLIPVisionLoader', 'clip_name');
    if (YC.has(info, 'CLIPVisionLoader') && !YC.pick(cv, /vit-?h|vit_h|clip_vision_h/i)) return { ok: false, why: 'the CLIP-ViT-H vision model (models/clip_vision) is missing' };
    if (id === 'faceid') {
      const presets = opt(info, 'IPAdapterUnifiedLoaderFaceID', 'preset');
      files.preset = (fam === 'xl' ? YC.pick(presets, /faceid plus v2/i, /^faceid$/i) : YC.pick(presets, /faceid plus v2/i, /faceid plus/i, /^faceid$/i));
      if (!files.preset) return { ok: false, why: 'the FaceID loader offers no FaceID preset' };
      const lora = YC.pick(opt(info, 'LoraLoader', 'lora_name'), /faceid.*lora/i);
      if (!lora) files.note = 'The FaceID LoRA (ip-adapter-faceid-plusv2_…_lora in models/loras) is not there — FaceID may stop with an error until it is.';
    } else {
      files.preset = YC.pick(opt(info, 'IPAdapterUnifiedLoader', 'preset'), /plus face/i);
      if (!files.preset) return { ok: false, why: 'the IP-Adapter loader offers no "PLUS FACE" preset' };
    }
  }
  return { ok: true, checkpoint: ck.checkpoint, family: fam, files };
}
function comfyExtras(info) {
  const cn = opt(info, 'ControlNetLoader', 'control_net_name');
  const openpose = YC.pick(cn, /openpose/i, /dw.?pose/i);
  const pose = YC.has(info, 'ControlNetLoader', 'ControlNetApplyAdvanced', 'LoadImage') && !!openpose;
  const pre = YC.has(info, 'OpenposePreprocessor') ? 'OpenposePreprocessor' : (YC.has(info, 'DWPreprocessor') ? 'DWPreprocessor' : null);
  const det = YC.pick(opt(info, 'UltralyticsDetectorProvider', 'model_name'), /face/i);
  const face = YC.has(info, 'FaceDetailer', 'UltralyticsDetectorProvider') && !!det;
  const check = YC.has(info, 'FaceAnalysisModels', 'FaceEmbedDistance', 'LoadImage');
  return { pose, openpose, preprocessor: pre, face_fix: face, detector: det, face_check: check };
}

// ------------------------------------------------------------------ A1111 / Forge: what is installed
async function a1111Probe(base) {
  const [m, mo, ad, lo] = await Promise.all([
    SB.getJson(`${base}/controlnet/model_list`, 8000), SB.getJson(`${base}/controlnet/module_list?alias_names=false`, 8000),
    SB.getJson(`${base}/adetailer/v1/ad_model`, 6000), SB.getJson(`${base}/sdapi/v1/loras`, 6000),
  ]);
  return {
    controlnet: !!m.ok,
    models: m.ok && m.json && Array.isArray(m.json.model_list) ? m.json.model_list.map(String) : [],
    modules: mo.ok && mo.json && Array.isArray(mo.json.module_list) ? mo.json.module_list.map(String) : [],
    adetailer: ad.ok && ad.json && Array.isArray(ad.json.ad_model) ? ad.json.ad_model.map(String) : null,
    loras: lo.ok && Array.isArray(lo.json) ? lo.json.map((l) => String((l && l.name) || '')).filter(Boolean) : [],
  };
}
/** The ControlNet units that keep the face, from the WebUI's OWN model / preprocessor names. → { ok, kind, units, loras, why } */
function a1111Units(probe, family, ref) {
  if (!probe || !probe.controlnet) return { ok: false, why: 'the WebUI has no ControlNet (its /controlnet API did not answer)' };
  const M = probe.models; const P = probe.modules;
  const xl = family === 'xl';
  const fam = (list) => list.filter((x) => (xl ? /sdxl|xl/i.test(x) : !/sdxl|xl/i.test(x)));
  const unit = (module, model, weight, extra) => Object.assign({ module, model, weight, image: ref, pixelPerfect: true, controlMode: 'Balanced', resizeMode: 'Crop and Resize' }, extra || {});
  if (xl) {
    const emb = YC.pick(P, /^instant_id_face_embedding$/i, /insightface \(instantid\)/i);
    const kps = YC.pick(P, /^instant_id_face_keypoints$/i);
    const ipm = YC.pick(M, /ip-adapter_instant_id/i, /instant.?id.*ip/i);
    const ctl = YC.pick(M, /control_instant_id/i, /instant.?id.*control/i);
    if (emb && ipm && kps && ctl) return { ok: true, kind: 'instantid', units: [unit(emb, ipm, 1), unit(kps, ctl, 0.4, { guidanceEnd: 0.6 })], loras: [] };
  }
  const fidPlusMod = YC.pick(P, /face_id_plus/i, /insightface\+clip-h/i);
  const fidPlus = YC.pick(fam(M), /faceid.?plus/i);
  if (fidPlusMod && fidPlus) {
    const lora = YC.pick(fam(probe.loras), /faceid.?plus.*lora/i);
    return { ok: true, kind: 'faceid-plus', units: [unit(fidPlusMod, fidPlus, 0.85)], loras: lora ? [{ name: lora, weight: 0.6 }] : [], note: lora ? '' : 'The FaceID LoRA is not in models/Lora — FaceID keeps the face less well without it.' };
  }
  const fidMod = YC.pick(P, /^ip-adapter_face_id$/i, /insightface \(ipadapter\)/i);
  const fid = YC.pick(fam(M), /faceid(?!.?plus)/i);
  if (fidMod && fid) return { ok: true, kind: 'faceid', units: [unit(fidMod, fid, 0.85)], loras: [] };
  const clipMod = xl ? YC.pick(P, /ip-adapter_clip_sdxl_plus_vith/i, /clip-vit-h \(ipadapter\)/i, /ip-adapter-auto/i) : YC.pick(P, /^ip-adapter_clip_sd15$/i, /clip-vit-h \(ipadapter\)/i, /ip-adapter-auto/i);
  const plusFace = YC.pick(fam(M), /plus.?face/i, /ip-adapter.*face/i);
  if (clipMod && plusFace) return { ok: true, kind: 'plus-face', units: [unit(clipMod, plusFace, 0.8)], loras: [] };
  return { ok: false, why: `the WebUI's ControlNet has no IP-Adapter face model for ${xl ? 'SDXL' : 'SD 1.5'} (or no matching preprocessor)` };
}
function a1111PoseUnit(probe, family, image) {
  if (!probe || !probe.controlnet || !image) return null;
  const xl = family === 'xl';
  const model = YC.pick(probe.models.filter((x) => (xl ? /sdxl|xl/i.test(x) : !/sdxl|xl/i.test(x))), /openpose/i) || null;
  if (!model) return null;
  const module = YC.pick(probe.modules, /^openpose_full$/i, /^dw_openpose_full$/i, /^openpose$/i) || 'none';
  return { module, model, weight: 1, image, pixelPerfect: true, controlMode: 'Balanced', resizeMode: 'Crop and Resize' };
}

// ------------------------------------------------------------------ capabilities
async function probe(deps) {
  const d = deps || {};
  const out = { comfy: null, a1111: null, sdStatus: null };
  const cb = await resolve(d.comfyBase);
  const base = cb ? SB.baseOf(cb) || null : null;
  if (base) {
    const r = await SB.getJson(`${base}/object_info`, 20000);
    if (r.ok && isObj(r.json)) out.comfy = { base, info: r.json };
  }
  let st = null;
  try { st = d.sd && typeof d.sd.status === 'function' ? await d.sd.status() : null; } catch (_) { st = null; }
  out.sdStatus = st;
  const aBase = await resolve(d.a1111Base) || (st && st.backend === 'a1111' && (st.base || st.endpoint) ? SB.baseOf(st.base || st.endpoint) : null);
  if (aBase) out.a1111 = Object.assign({ base: aBase }, await a1111Probe(aBase));
  if (!out.comfy && st && st.backend === 'comfy' && st.base && !base) {
    const r = await SB.getJson(`${SB.baseOf(st.base)}/object_info`, 20000);
    if (r.ok && isObj(r.json)) out.comfy = { base: SB.baseOf(st.base), info: r.json };
  }
  return out;
}

function need(id, why) { const i = INSTALL[id]; const o = { method: id, what: i.what, why, install: i.install }; if (i.oneClick) o.oneClick = Object.assign({}, i.oneClick); return o; }
/** What keeps the face here, and what to install for better. o: { avatar, checkpoint } */
async function capabilities(deps, o = {}) {
  const pr = o._probe || await probe(deps);
  const want = o.checkpoint || (o.avatar && lockFor(o.avatar, deps).checkpoint) || '';
  const available = []; const missing = []; const notes = []; const detail = {};
  let backend = null;
  if (pr.comfy) {
    backend = 'comfy';
    for (const id of ['instantid', 'pulid', 'faceid', 'plusface', 'img2img']) {
      const c = comfyMethod(pr.comfy.info, id, want);
      detail[id] = c;
      if (c.ok) { available.push(id); if (c.files && c.files.note) notes.push(c.files.note); } else if (INSTALL[id]) missing.push(need(id, c.why));
    }
    const ck = chooseCheckpoint(pr.comfy.info, want, false);
    if (ck.ok) available.push('seed'); else notes.push(`ComfyUI: ${ck.why}.`);
  }
  if (pr.a1111) {
    if (!backend) backend = 'a1111';
    const fam = familyOf(want || (pr.sdStatus && (pr.sdStatus.checkpoint || pr.sdStatus.model)) || '');
    const u = a1111Units(pr.a1111, fam, null);
    detail.controlnet = u;
    if (u.ok) available.push('controlnet'); else missing.push(need('controlnet', u.why));
    if (!available.includes('img2img')) available.push('img2img');
    if (!available.includes('seed')) available.push('seed');
    if (!pr.comfy) for (const id of ['instantid', 'pulid', 'faceid', 'plusface']) missing.push(need(id, 'it needs ComfyUI (connect ComfyUI to use it — it keeps the face better than the WebUI\'s ControlNet)'));
  }
  if (!backend && pr.sdStatus && pr.sdStatus.endpoint) { backend = pr.sdStatus.backend || 'a1111'; available.push('img2img', 'seed'); }
  const order = METHOD_IDS.filter((m) => available.includes(m));
  const method = order[0] || null;
  // only list what would be BETTER than the method in use
  const better = missing.filter((m) => !method || METHOD_IDS.indexOf(m.method) < METHOD_IDS.indexOf(method));
  const extras = { pose: false, face_fix: false, face_check: false };
  if (pr.comfy) {
    const x = comfyExtras(pr.comfy.info);
    Object.assign(extras, { pose: x.pose, pose_from_photo: x.pose && !!x.preprocessor, face_fix: x.face_fix, face_check: x.face_check });
  } else if (pr.a1111) {
    extras.pose = !!(pr.a1111.controlnet && YC.pick(pr.a1111.models, /openpose/i));
    extras.pose_from_photo = extras.pose && !!YC.pick(pr.a1111.modules, /openpose/i);
    extras.face_fix = Array.isArray(pr.a1111.adetailer) && pr.a1111.adetailer.some((m) => /face/i.test(m));
  }
  for (const k of ['pose', 'face_fix', 'face_check']) if (!extras[k] && backend) better.push(Object.assign(need(k, 'not installed'), { extra: true }));
  if (!backend) notes.push('No Stable Diffusion app is connected — start ComfyUI (best: InstantID / PuLID / IP-Adapter) or Forge / A1111, then connect it in 🎨 Images.');
  const out = { ok: true, method, label: method ? LABEL[method] : 'Nothing connected', backend, available: order, missing: better, extras, notes };
  Object.defineProperty(out, '_probe', { value: pr, enumerable: false });
  Object.defineProperty(out, '_detail', { value: detail, enumerable: false });
  return out;
}

// ------------------------------------------------------------------ ComfyUI: the identity block
/** Adds the identity nodes for `method` after (model, pos, neg). → { model, pos, neg } */
function identityBlock(G, info, method, at, c) {
  const { refImg } = at;
  if (method === 'instantid') {
    const ld = G.add('InstantIDModelLoader', { instantid_file: c.files.instantid }, 'InstantID model');
    const fa = G.add('InstantIDFaceAnalysis', { provider: preferProvider(opt(info, 'InstantIDFaceAnalysis', 'provider')) }, 'InstantID face analysis');
    const cn = G.add('ControlNetLoader', { control_net_name: c.files.controlnet }, 'InstantID ControlNet');
    const ap = G.add('ApplyInstantID', { instantid: [ld, 0], insightface: [fa, 0], control_net: [cn, 0], image: refImg, model: at.model, positive: at.pos, negative: at.neg, weight: 0.8, start_at: 0, end_at: 1 }, 'AutoInjector · keep the face (InstantID)');
    return { model: [ap, 0], pos: [ap, 1], neg: [ap, 2] };
  }
  if (method === 'pulid') {
    const pm = G.add('PulidModelLoader', { pulid_file: c.files.pulid }, 'PuLID model');
    const ev = G.add('PulidEvaClipLoader', {}, 'EVA-CLIP');
    const fa = G.add('PulidInsightFaceLoader', { provider: preferProvider(opt(info, 'PulidInsightFaceLoader', 'provider')) }, 'PuLID face analysis');
    const methodOpt = YC.pick(opt(info, 'ApplyPulid', 'method'), /fidelity/i) || undefined;
    const ap = G.add('ApplyPulid', { model: at.model, pulid: [pm, 0], eva_clip: [ev, 0], face_analysis: [fa, 0], image: refImg, method: methodOpt, weight: 0.9, start_at: 0, end_at: 1 }, 'AutoInjector · keep the face (PuLID)');
    return { model: [ap, 0], pos: at.pos, neg: at.neg };
  }
  if (method === 'faceid') {
    const ul = G.add('IPAdapterUnifiedLoaderFaceID', { model: at.model, preset: c.files.preset, lora_strength: 0.6, provider: preferProvider(opt(info, 'IPAdapterUnifiedLoaderFaceID', 'provider')) }, 'IP-Adapter FaceID loader');
    const ap = G.add('IPAdapterFaceID', { model: [ul, 0], ipadapter: [ul, 1], image: refImg, weight: 0.85, weight_faceidv2: 1, start_at: 0, end_at: 1 }, 'AutoInjector · keep the face (FaceID)');
    return { model: [ap, 0], pos: at.pos, neg: at.neg };
  }
  if (method === 'plusface') {
    const ul = G.add('IPAdapterUnifiedLoader', { model: at.model, preset: c.files.preset }, 'IP-Adapter loader (plus face)');
    const cls = YC.has(info, 'IPAdapterAdvanced') ? 'IPAdapterAdvanced' : 'IPAdapter';
    const ap = G.add(cls, { model: [ul, 0], ipadapter: [ul, 1], image: refImg, weight: 0.8, start_at: 0, end_at: 1 }, 'AutoInjector · keep the face (IP-Adapter Plus Face)');
    return { model: [ap, 0], pos: at.pos, neg: at.neg };
  }
  return { model: at.model, pos: at.pos, neg: at.neg };
}
function pickSampler(info) {
  const s = opt(info, 'KSampler', 'sampler_name'); const k = opt(info, 'KSampler', 'scheduler');
  return { sampler: s.includes('dpmpp_2m') ? 'dpmpp_2m' : (s[0] || 'euler'), scheduler: k.includes('karras') ? 'karras' : (k[0] || 'normal') };
}

/** The whole render graph. plan: { method, prompt, negative, loras, checkpoint, aspect, seed, refName, poseName, faceFix, denoise }
 *  → { workflow, notes, method, checkpoint } (validated; throws LookError when it does not check out) */
function buildGraph(info, plan) {
  const notes = [];
  let method = plan.method;
  const comfyIds = ['instantid', 'pulid', 'faceid', 'plusface', 'img2img', 'seed'];
  let c = comfyIds.includes(method) ? comfyMethod(info, method, plan.checkpoint) : { ok: false, why: 'it is not a ComfyUI method' };
  if (!c.ok) {
    if (method !== 'seed') notes.push(`${LABEL[method] || method} could not be used here (${c.why || 'not available'}) — the same seed and words only.`);
    method = 'seed'; c = comfyMethod(info, 'seed', plan.checkpoint);
    if (!c.ok) fail('NO_CHECKPOINT', `ComfyUI can't make the picture: ${c.why}.`);
  }
  if (METHODS.find((m) => m.id === method).ref && !plan.refName) { notes.push('No reference picture yet — made with the same seed and words only.'); method = 'seed'; c = comfyMethod(info, 'seed', plan.checkpoint); }
  const G = YC.newGraph(info);
  try {
    const fam = familyOf(c.checkpoint);
    const ck = G.add('CheckpointLoaderSimple', { ckpt_name: c.checkpoint }, 'Model (checkpoint)');
    let model = [ck, 0]; let clip = [ck, 1]; const vae = [ck, 2];
    const loras = opt(info, 'LoraLoader', 'lora_name');
    for (const l of plan.loras || []) {
      const nm = loras.length ? SB.resolveName(loras, l.name) : '';
      if (!nm || !loras.includes(nm)) { notes.push('A LoRA of the lock is not in ComfyUI — left out.'); continue; }
      const w = Number.isFinite(Number(l.weight)) ? Number(l.weight) : 0.8;
      const id = G.add('LoraLoader', { model, clip, lora_name: nm, strength_model: w, strength_clip: w }, 'LoRA');
      model = [id, 0]; clip = [id, 1];
    }
    const pos = G.add('CLIPTextEncode', { text: plan.prompt, clip }, 'AutoInjector · prompt');
    const neg = G.add('CLIPTextEncode', { text: plan.negative || DEFAULT_NEGATIVE, clip }, 'AutoInjector · negative prompt');
    const refImg = plan.refName && method !== 'seed' ? [G.add('LoadImage', { image: plan.refName }, 'AutoInjector · reference face'), 0] : null;
    const id = identityBlock(G, info, method, { model, pos: [pos, 0], neg: [neg, 0], refImg }, c);
    let p = id.pos; let n = id.neg;
    if (plan.poseName) {
      const x = comfyExtras(info);
      if (x.pose) {
        let img = [G.add('LoadImage', { image: plan.poseName }, 'AutoInjector · pose picture'), 0];
        if (x.preprocessor && !plan.poseIsSkeleton) img = [G.add(x.preprocessor, { image: img }, 'Read the pose'), 0];
        else if (!plan.poseIsSkeleton) notes.push('No pose reader (comfyui_controlnet_aux) — the pose picture was used as it is.');
        const cl = G.add('ControlNetLoader', { control_net_name: x.openpose }, 'Pose ControlNet');
        const ap = G.add('ControlNetApplyAdvanced', { positive: p, negative: n, control_net: [cl, 0], image: img, strength: 0.9, start_percent: 0, end_percent: 1 }, 'AutoInjector · follow the pose');
        p = [ap, 0]; n = [ap, 1];
      } else notes.push('No openpose ControlNet model in ComfyUI — the pose picture was not used.');
    }
    const size = sizeFor(plan.aspect, fam);
    let latent; let denoise = 1;
    if (method === 'img2img') {
      const sc = G.add('ImageScale', { image: refImg, upscale_method: 'lanczos', width: size.width, height: size.height, crop: 'center' }, 'The reference, scaled');
      latent = [G.add('VAEEncode', { pixels: [sc, 0], vae }, 'Encode the reference'), 0];
      denoise = plan.denoise != null ? plan.denoise : 0.6;
    } else latent = [G.add('EmptyLatentImage', { width: size.width, height: size.height, batch_size: 1 }, 'AutoInjector · size'), 0];
    const sm = pickSampler(info);
    const steps = fam === 'xl' ? 30 : 25; const cfg = method === 'instantid' ? 4.5 : (fam === 'xl' ? 6 : 7);
    const ks = G.add('KSampler', { model: id.model, positive: p, negative: n, latent_image: latent, seed: plan.seed, steps, cfg, sampler_name: sm.sampler, scheduler: sm.scheduler, denoise }, 'AutoInjector · sampler');
    let img = [G.add('VAEDecode', { samples: [ks, 0], vae }, 'Decode'), 0];
    if (plan.faceFix) {
      const x = comfyExtras(info);
      if (x.face_fix) {
        const det = G.add('UltralyticsDetectorProvider', { model_name: x.detector }, 'Face detector');
        const fd = G.add('FaceDetailer', { image: img, model: id.model, clip, vae, positive: id.pos, negative: id.neg, bbox_detector: [det, 0], seed: plan.seed, steps: Math.max(12, Math.round(steps * 0.6)), cfg, sampler_name: sm.sampler, scheduler: sm.scheduler, denoise: 0.4 }, 'AutoInjector · face pass');
        img = [fd, 0];
      }
    }
    G.add('SaveImage', { images: img, filename_prefix: 'AutoInjector/avatars' }, 'Save picture');
  } catch (e) {
    if (e instanceof YC.BuildError) fail(e.code, e.message);
    throw e;
  }
  const v = YC.validateGraph(G.g, info);
  if (!v.ok) fail('BUILD_INVALID', `The ComfyUI workflow did not check out: ${v.problems[0].message}`);
  return { workflow: G.g, notes, method, checkpoint: c.checkpoint };
}

async function upload(base, file, name) {
  let b64;
  try { b64 = fs.readFileSync(file).toString('base64'); } catch (_) { return fail('BAD_IMAGE', 'A picture could not be read (moved or deleted?).'); }
  const r = await SB.comfyUpload(base, b64, name);
  if (!r.ok) fail('UPLOAD_FAILED', r.message || 'ComfyUI did not take the picture.');
  return r.name;
}

// ------------------------------------------------------------------ making one picture (both routes)
/** → { buffer | file, seed, method, notes } */
async function makeOne(spec, caps, deps) {
  const pr = caps._probe;
  const notes = [];
  if (pr.comfy && spec.method !== 'controlnet') {
    const { base, info } = pr.comfy;
    const sfx = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
    const needsRef = METHODS.find((m) => m.id === spec.method).ref;
    const refName = needsRef && spec.ref ? await upload(base, spec.ref, `avatar-ref-${sfx}.png`) : null;
    const poseName = spec.pose_image && isFile(spec.pose_image) ? await upload(base, spec.pose_image, `avatar-pose-${sfx}.png`) : null;
    const g = buildGraph(info, { method: spec.method, prompt: spec.prompt, negative: spec.negative, loras: spec.lock.loras, checkpoint: spec.lock.checkpoint, aspect: spec.aspect, seed: spec.seed, refName, poseName, poseIsSkeleton: !!spec.pose_is_skeleton, faceFix: spec.faceFix !== false, denoise: spec.denoise });
    notes.push(...g.notes);
    const r = await YC.runGraph(base, g.workflow, { timeoutMs: (deps && deps.timeoutMs) || 10 * 60000, pollMs: (deps && deps.pollMs) || 700, signal: spec.signal });
    if (!r.ok) fail(r.code || 'COMFY_FAILED', r.message || 'ComfyUI could not make the picture.');
    return { buffer: r.files[0].buffer, seed: spec.seed, method: g.method, notes, checkpoint: g.checkpoint };
  }
  // the 🎨 Images engine (Forge / A1111 / SD.Next; ComfyUI only through 🎨 Images when av-look can't reach it)
  const sd = deps && deps.sd;
  if (!sd || typeof sd.requestFrom !== 'function') fail('SD_NOT_CONNECTED', 'No Stable Diffusion app is connected — start ComfyUI or Forge / A1111 and connect it in 🎨 Images.');
  let method = spec.method;
  const fam = familyOf(spec.lock.checkpoint || (pr.sdStatus && (pr.sdStatus.checkpoint || pr.sdStatus.model)) || '');
  const req = { prompt: spec.prompt, negativePrompt: spec.negative, loras: (spec.lock.loras || []).slice(), seed: spec.seed, engine: 'sd', purpose: 'free', count: 1, quality: true };
  if (spec.lock.checkpoint) req.checkpoint = spec.lock.checkpoint;
  Object.assign(req, sizeFor(spec.aspect, fam));
  const cn = [];
  if (method === 'controlnet') {
    const u = a1111Units(pr.a1111, fam, spec.ref);
    if (u.ok && spec.ref) { cn.push(...u.units); for (const l of u.loras) if (!req.loras.some((x) => x.name === l.name)) req.loras.push(l); if (u.note) notes.push(u.note); } else { notes.push('The ControlNet face reference could not be used — started from the reference picture instead.'); method = spec.ref ? 'img2img' : 'seed'; }
  }
  if (method === 'img2img' && spec.ref) { req.initImage = spec.ref; req.denoise = spec.denoise != null ? spec.denoise : 0.6; req.resizeMode = 'crop and resize'; }
  else if (method === 'img2img') method = 'seed';
  if (spec.pose_image && pr.a1111) {
    const pu = a1111PoseUnit(pr.a1111, fam, spec.pose_image);
    if (pu) { if (spec.pose_is_skeleton) pu.module = 'none'; cn.push(pu); } else notes.push('No openpose ControlNet model in the WebUI — the pose picture was not used.');
  }
  if (cn.length) req.controlnet = cn;
  if (spec.faceFix !== false && pr.a1111 && Array.isArray(pr.a1111.adetailer)) {
    const m = YC.pick(pr.a1111.adetailer, /face_yolov8n/i, /face/i);
    if (m) req.adetailer = [{ model: m, denoise: 0.4 }];
  }
  const r = await sd.requestFrom(req, 'avatars');
  if (!r || !r.ok) fail((r && (r.code || r.error)) || 'SD_FAILED', (r && r.message) || 'The picture could not be made.');
  const file = (r.paths && r.paths[0]) || (r.images && r.images[0] && r.images[0].path);
  if (!file || !isFile(file)) fail('NO_IMAGE', 'The picture was made but AutoInjector could not find the file.');
  for (const w of r.warnings || []) if (w && w.message && notes.length < 8) notes.push(String(w.message).slice(0, 200));
  return { file, seed: r.seed != null ? Number(r.seed) : spec.seed, method, notes, checkpoint: req.checkpoint || '' };
}
function saveTo(dir, base, made) {
  ensureDir(dir);
  const buf = made.buffer || fs.readFileSync(made.file);
  const p = path.join(dir, `${base}.${extOf(buf)}`);
  fs.writeFileSync(p, buf);
  return p;
}
function writeSidecar(p, rec) { try { fs.writeFileSync(p.replace(/\.(png|jpe?g|webp)$/i, '.json'), JSON.stringify(rec, null, 1)); } catch (_) {} }

// ------------------------------------------------------------------ references
/** Candidate face references (the user picks; the main one then anchors everything), or an uploaded picture
 *  (only with consent: "this is me / I have permission"). → [paths] */
async function makeReferences(avatar, o = {}, deps = {}) {
  const log = logger(deps);
  if (!avatar || !avatar.id) fail('NO_AVATAR', 'Which avatar? Open or save the avatar first.');
  const refDir = ensureDir(path.join(dirOf(avatar, deps), 'refs'));
  if (o.upload) {
    const up = isObj(o.upload) ? o.upload : { path: o.upload };
    if (up.consent !== true) { log({ op: 'refs', upload: true, error: 'NO_CONSENT' }); fail('NO_CONSENT', 'A real person\'s picture can only be used when it is you, or you have their permission. Tick “this is me / I have permission” to use it.'); }
    if (!up.path || !isFile(up.path) || !isImageFile(up.path)) fail('BAD_IMAGE', 'That file is not a PNG, JPEG or WebP picture (or it could not be opened).');
    const buf = fs.readFileSync(up.path);
    if (buf.length > 30 * 1024 * 1024) fail('TOO_BIG', 'That picture is too big (over 30 MB).');
    const dest = path.join(refDir, `upload-${stamp(nowOf(deps))}-${crypto.randomBytes(2).toString('hex')}.${extOf(buf)}`);
    fs.writeFileSync(dest, buf);
    writeSidecar(dest, { kind: 'reference', source: 'upload', consent: true, at: new Date(nowOf(deps)).toISOString() });
    log({ op: 'refs', upload: true, ok: true });
    return [dest];
  }
  const want = (Array.isArray(o.views) && o.views.length ? o.views : REF_VIEWS).map((v) => (v === 'three_quarter_front' ? 'three_quarter' : v)).filter((v) => REF_VIEWS.includes(v));
  if (!want.length) fail('BAD_VIEW', `Views: ${REF_VIEWS.join(', ')}.`);
  const count = Math.max(1, Math.min(4, Math.round(Number(o.count) || 2)));
  if (!identityBits(avatar).length) fail('NO_LOOK', 'Describe how the avatar looks first (the identity description or the appearance fields).');
  const caps = await capabilities(deps, { avatar });
  if (!caps.backend) fail('SD_NOT_CONNECTED', 'No Stable Diffusion app is connected — start ComfyUI or Forge / A1111 and connect it in 🎨 Images.');
  const lock = lockFor(avatar, deps);
  const ref = mainRef(avatar);
  const method = ref ? caps.method : 'seed';
  const out = []; const t0 = nowOf(deps);
  for (const view of want) {
    for (let i = 0; i < count; i++) {
      const prompt = [...(lock.triggerWords || []), ...identityBits(avatar), REF_PHRASE[view], REF_WORDS].filter(Boolean).join(', ');
      const seed = randomSeed();
      const made = await makeOne({ method, prompt, negative: [lock.negative, REF_NEGATIVE].filter(Boolean).join(', '), lock, aspect: '3:4', seed, ref, faceFix: true, signal: o.signal }, caps, deps);
      const p = saveTo(refDir, `${view}-${stamp(nowOf(deps))}-${i + 1}-${made.seed}`, made);
      writeSidecar(p, { kind: 'reference', view, seed: made.seed, method: made.method, checkpoint: made.checkpoint || undefined, at: new Date(nowOf(deps)).toISOString() });
      out.push(p);
    }
  }
  log({ op: 'refs', views: want.length, count: out.length, method, ms: nowOf(deps) - t0 });
  return out;
}

// ------------------------------------------------------------------ same person?
async function comfyFaceCheck(pr, ref, img, deps) {
  if (!pr || !pr.comfy || !comfyExtras(pr.comfy.info).face_check) return null;
  const { base, info } = pr.comfy;
  const sfx = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
  const a = await upload(base, ref, `avatar-check-ref-${sfx}.png`);
  const b = await upload(base, img, `avatar-check-img-${sfx}.png`);
  const out = YC.has(info, 'PreviewImage') ? 'PreviewImage' : 'SaveImage';
  const runAt = async (thresh) => {
    const G = YC.newGraph(info);
    const ra = G.add('LoadImage', { image: a }, 'Reference'); const rb = G.add('LoadImage', { image: b }, 'Picture');
    const lib = YC.pick(opt(info, 'FaceAnalysisModels', 'library'), /insightface/i) || undefined;
    const fm = G.add('FaceAnalysisModels', { library: lib, provider: preferProvider(opt(info, 'FaceAnalysisModels', 'provider')) }, 'Face analysis');
    const metric = YC.pick(opt(info, 'FaceEmbedDistance', 'similarity_metric'), /^cosine$/i);
    if (!metric) return { usable: false };
    const fd = G.add('FaceEmbedDistance', { analysis_models: [fm, 0], reference: [ra, 0], image: [rb, 0], similarity_metric: metric, filter_thresh: thresh, filter_best: 0, generate_image_overlay: false }, 'Face distance');
    G.add(out, { images: [fd, 0], filename_prefix: 'AutoInjector/avatars-check' }, 'Result');
    const v = YC.validateGraph(G.g, info);
    if (!v.ok) return { usable: false };
    const r = await SB.comfyRunGraph(base, G.g, { timeoutMs: 120000, pollMs: (deps && deps.pollMs) || 500, allowNoImage: true, job: { noWs: true } });
    if (r.ok) return { usable: true, pass: true };
    const d = `${r.detail || ''} ${r.message || ''}`;
    if (/no face/i.test(d)) return { usable: true, pass: false, noFace: true };
    if (/filter|criteria|thresh|no image/i.test(d)) return { usable: true, pass: false };
    return { usable: false };
  };
  const first = await runAt(THRESHOLD.face);
  if (!first.usable) return null;
  if (first.noFace) return { score: 0, ok: false, by: 'face', message: 'No face was found in the picture.' };
  if (first.pass) { const strong = await runAt(0.35); return { score: strong.pass ? 0.8 : 0.6, ok: true, by: 'face', banded: true }; }
  const weak = await runAt(0.65);
  return { score: weak.pass ? 0.4 : 0.2, ok: false, by: 'face', banded: true };
}
function scoreFrom(v) {
  if (v == null) return null;
  const n = typeof v === 'number' ? v : Number(isObj(v) ? (v.score != null ? v.score : v.similarity) : v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(1, n > 1 ? n / (n > 10 ? 100 : 10) : n));
}
async function judgeCheck(avatar, ref, img, deps) {
  const j = deps && deps.judge;
  if (!j) return null;
  try {
    if (typeof j.compare === 'function') {
      const r = await j.compare(ref, img, { question: 'Is the person in the second picture the same person as in the first (reference) picture? Score 0 to 1.' });
      const s = scoreFrom(r && (r.ok === false ? null : r));
      if (s != null) return { score: s, ok: s >= THRESHOLD.judge, by: 'judge' };
    }
    const fn = typeof j === 'function' ? j : (typeof j.judge === 'function' ? j.judge.bind(j) : null);
    if (!fn) return null;
    const p = (avatar && avatar.profile) || {};
    const looks = [p.identity_text, ...identityBits(avatar).slice(1)].filter(Boolean).join('; ').slice(0, 900);
    const r = await fn(img, { ctx: { character: { name: str((p.identity && p.identity.name) || avatar.name, 80) || 'the avatar', looks } }, save: false });
    const c = r && r.ok && r.judge && r.judge.scores ? Number(r.judge.scores.character) : NaN;
    if (!Number.isFinite(c)) return null;
    const s = Math.max(0, Math.min(1, (c - 1) / 9));
    return { score: Math.round(s * 100) / 100, ok: s >= THRESHOLD.judge, by: 'judge', against: 'description' };
  } catch (_) { return null; }
}
/** Is this the same person as the avatar's main reference? face similarity when ComfyUI can tell, else the AI judge. */
async function samePerson(avatar, imagePath, deps = {}, o = {}) {
  const log = logger(deps);
  if (!imagePath || !isFile(imagePath)) fail('BAD_IMAGE', 'That picture file could not be opened (moved or deleted?).');
  const ref = mainRef(avatar);
  let r = null;
  if (ref && typeof deps.faceSimilarity === 'function') {
    try { const s = scoreFrom(await deps.faceSimilarity(ref, imagePath)); if (s != null) r = { score: s, ok: s >= (1 - THRESHOLD.face), by: 'face' }; } catch (_) { r = null; }
  }
  if (!r && ref) {
    try { r = await comfyFaceCheck(o._probe || (await probe(deps)), ref, imagePath, deps); } catch (_) { r = null; }
  }
  if (!r) r = await judgeCheck(avatar, ref, imagePath, deps);
  if (!r) r = { score: null, ok: null, by: 'none', message: ref ? 'Nothing could check the face: no face-analysis node in ComfyUI and no AI judge answered.' : 'There is no reference picture to compare with yet.' };
  log({ op: 'same', by: r.by, ok: r.ok, score: r.score });
  return r;
}

// ------------------------------------------------------------------ render
/** One render that keeps the person. Re-rolls once with a new seed when the same-person check says no. */
async function render(avatar, o = {}, deps = {}) {
  const log = logger(deps);
  if (!avatar || !avatar.id) fail('NO_AVATAR', 'Which avatar? Open or save the avatar first.');
  const x = isObj(o) ? o : {};
  if (x.aspect && !aspectOf(x.aspect)) fail('BAD_ASPECT', `Shapes: ${Object.keys(ASPECTS).join(', ')} (or ${Object.keys(ASPECT_NAMES).join(', ')}).`);
  const aspect = aspectOf(x.aspect) || '2:3';
  if (!identityBits(avatar).length) fail('NO_LOOK', 'Describe how the avatar looks first (the identity description or the appearance fields).');
  const caps = await capabilities(deps, { avatar });
  if (!caps.backend) fail('SD_NOT_CONNECTED', 'No Stable Diffusion app is connected — start ComfyUI or Forge / A1111 and connect it in 🎨 Images.');
  const lock = lockFor(avatar, deps);
  const ref = mainRef(avatar);
  let method = x.method && caps.available.includes(x.method) ? x.method : caps.method;
  const notes = [];
  if (METHODS.find((m) => m.id === method).ref && !ref) { method = 'seed'; notes.push('No reference picture yet — made from the lock\'s seed and words only. Make references and pick the main one.'); }
  const bp = buildPrompt(avatar, x, lock);
  if (bp.pose_image && !isFile(bp.pose_image)) { notes.push('The pose picture could not be found — not used.'); bp.pose_image = null; }
  const lockSeed = Number.isInteger(lock.seed) && lock.seed >= 0 ? lock.seed : null;
  const firstSeed = Number.isInteger(Number(x.seed)) && Number(x.seed) >= 0 && x.seed !== '' && x.seed != null ? Number(x.seed) : (method === 'seed' && lockSeed != null ? lockSeed : randomSeed());
  const dir = ensureDir(path.join(dirOf(avatar, deps), 'renders'));
  const t0 = nowOf(deps);
  const once = async (seed, n) => {
    const made = await makeOne({ method, prompt: bp.prompt, negative: bp.negative, lock, aspect, seed, ref, pose_image: bp.pose_image, pose_is_skeleton: !!x.pose_is_skeleton, faceFix: x.face_fix !== false, denoise: x.denoise, signal: x.signal }, caps, deps);
    const p = saveTo(dir, `${stamp(nowOf(deps))}-${made.seed}${n > 1 ? `-${n}` : ''}`, made);
    return Object.assign(made, { path: p });
  };
  let best = await once(firstSeed, 1);
  notes.push(...best.notes);
  let same = x.check === false || !ref ? null : await samePerson(avatar, best.path, deps, { _probe: caps._probe });
  let rerolled = false;
  if (same && same.ok === false && x.reroll !== false) {
    rerolled = true;
    let seed2 = randomSeed(); if (seed2 === best.seed) seed2 = (seed2 + 1) % 2147483647;
    const second = await once(seed2, 2);
    const same2 = await samePerson(avatar, second.path, deps, { _probe: caps._probe });
    if ((same2.score != null ? same2.score : -1) > (same.score != null ? same.score : -1) || (same2.ok && !same.ok)) {
      try { fs.unlinkSync(best.path); } catch (_) {}
      best = second; same = same2;
    } else { try { fs.unlinkSync(second.path); } catch (_) {} }
    notes.push(same.ok ? 'The first try did not look enough like the avatar — tried once more with a new seed.' : 'Tried twice; the face still differs a little from the reference.');
  }
  writeSidecar(best.path, { kind: 'render', method: best.method, seed: best.seed, checkpoint: best.checkpoint || undefined, prompt: bp.prompt, negative: bp.negative, outfit: x.outfit || '', pose: x.pose || '', place: x.place || '', expression: x.expression || '', camera: x.camera || '', aspect, same: same || undefined, rerolled, at: new Date(nowOf(deps)).toISOString() });
  log({ op: 'render', method: best.method, backend: caps.backend, rerolled, same: same ? same.by : 'off', ok: same ? same.ok : null, ms: nowOf(deps) - t0 });
  return { ok: true, path: best.path, method: best.method, label: LABEL[best.method], seed: best.seed, same: same || null, rerolled, notes: [...new Set(notes)].slice(0, 8) };
}

// ------------------------------------------------------------------ the lock hook (🎨 Images / 🎬 Video / 📺 YouTube with a lock that has refs)
/** A1111 / Forge: add the face-reference ControlNet unit(s) for p.identity (from sd-library applyLock). Never fails:
 *  when the WebUI can't, p goes on unchanged with a soft warning. → { p, warnings } */
async function a1111WithIdentity(base, p) {
  const warnings = [];
  const id = p && p.identity;
  if (!id || p.initImage) return { p, warnings };
  const ref = (Array.isArray(id.refs) ? id.refs : [id.ref]).find((r) => r && isFile(r));
  if (!ref) { warnings.push({ level: 'soft', kind: 'identity', message: 'The character lock\'s reference picture is missing — made without it.' }); return { p, warnings }; }
  try {
    const pr = await a1111Probe(base);
    const u = a1111Units(pr, familyOf(p.checkpoint), fs.readFileSync(ref).toString('base64'));
    if (!u.ok) { warnings.push({ level: 'soft', kind: 'identity', message: `Not kept to the reference face: ${u.why}.` }); return { p, warnings }; }
    const q = Object.assign({}, p, { controlnet: [...(p.controlnet || []), ...u.units], loras: [...(p.loras || []), ...u.loras.filter((l) => !(p.loras || []).some((x) => x.name === l.name))] });
    delete q.identity;
    return { p: q, warnings };
  } catch (_) { return { p, warnings }; }
}
/** ComfyUI: the 🎨 Images graph with the identity nodes put in front of its sampler(s). Falls back to the plain
 *  graph (with a warning) when the identity nodes are not installed. Same result shape as sd-backends comfyGenerate. */
async function comfyGenerateWithIdentity(base, p, opts = {}) {
  const id = p && p.identity;
  const plain = Object.assign({}, p); delete plain.identity;
  const ref = id && !p.initImage ? (Array.isArray(id.refs) ? id.refs : [id.ref]).find((r) => r && isFile(r)) : null;
  if (!ref) return SB.comfyGenerate(base, plain, opts);
  const prep = await SB.comfyPrepare(base, plain, opts);
  if (!prep.ok) return prep;
  const warnings = [];
  let graph = prep.graph;
  try {
    const r = await SB.getJson(`${base}/object_info`, 20000);
    const info = r.ok && isObj(r.json) ? r.json : null;
    const inj = info ? injectIdentity(prep.graph, info, null, id.method) : { ok: false, why: 'ComfyUI did not list its nodes' };
    if (inj.ok) {
      const name = await upload(base, ref, `lock-ref-${Date.now().toString(36)}.png`);
      graph = injectIdentity(prep.graph, info, name, id.method).graph;
    } else warnings.push({ level: 'soft', kind: 'identity', message: `Not kept to the reference face: ${inj.why}.` });
  } catch (e) { warnings.push({ level: 'soft', kind: 'identity', message: `Not kept to the reference face: ${String((e && e.message) || e).slice(0, 160)}` }); graph = prep.graph; }
  const r = await SB.comfyRunGraph(base, graph, opts);
  if (!r.ok) return r;
  const pp = prep.params;
  return { ok: true, images: r.images, seed: prep.seed, promptId: r.promptId, info: { seed: prep.seed, prompt: pp.prompt, checkpoint: pp.checkpoint, loras: pp.loras }, missingLoras: prep.missing, workflow: graph, warnings };
}
/** Put the identity nodes into an existing API graph (sd-params buildComfyGraph): every KSampler / KSamplerAdvanced
 *  that used the base model gets the identity model (and InstantID's conditioning). refName null = only check.
 *  → { ok, graph, method } | { ok:false, why } */
function injectIdentity(graph, info, refName, want) {
  const g = JSON.parse(JSON.stringify(graph || {}));
  const samplers = Object.entries(g).filter(([, n]) => n && /^KSampler(Advanced)?$/.test(n.class_type));
  if (!samplers.length) return { ok: false, why: 'the workflow has no sampler' };
  const ck = Object.values(g).find((n) => n && n.class_type === 'CheckpointLoaderSimple');
  const order = ['instantid', 'pulid', 'faceid', 'plusface'];
  const tryOrder = want && order.includes(want) ? [want, ...order.filter((m) => m !== want)] : order;
  let method = null; let c = null;
  for (const m of tryOrder) {
    const r = comfyMethod(info, m, ck ? ck.inputs.ckpt_name : '');
    if (r.ok && (!ck || r.checkpoint === ck.inputs.ckpt_name)) { method = m; c = r; break; }
  }
  if (!method) return { ok: false, why: 'ComfyUI has no InstantID / PuLID / IP-Adapter face nodes with models for this checkpoint' };
  if (!refName) return { ok: true, method };
  const s0 = samplers[0][1];
  const ext = (ref) => (Array.isArray(ref) ? [`ext:${ref[0]}`, ref[1]] : ref);
  const G = YC.newGraph(info);
  const refImg = [G.add('LoadImage', { image: refName }, 'AutoInjector · reference face'), 0];
  const id = identityBlock(G, info, method, { model: ext(s0.inputs.model), pos: ext(s0.inputs.positive), neg: ext(s0.inputs.negative), refImg }, c);
  const max = Math.max(1000, ...Object.keys(g).map((k) => Number(k)).filter(Number.isFinite));
  const map = (v) => {
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'string') return v;
    return v[0].startsWith('ext:') ? [v[0].slice(4), v[1]] : [String(max + Number(v[0])), v[1]];
  };
  for (const [k, n] of Object.entries(G.g)) { const ins = {}; for (const [ik, iv] of Object.entries(n.inputs)) ins[ik] = map(iv); g[String(max + Number(k))] = Object.assign({}, n, { inputs: ins }); }
  const baseModel = JSON.stringify(s0.inputs.model);
  const basePos = JSON.stringify(s0.inputs.positive); const baseNeg = JSON.stringify(s0.inputs.negative);
  for (const [, n] of samplers) {
    if (JSON.stringify(n.inputs.model) === baseModel) n.inputs.model = map(id.model);
    if (method === 'instantid') {
      if (JSON.stringify(n.inputs.positive) === basePos) n.inputs.positive = map(id.pos);
      if (JSON.stringify(n.inputs.negative) === baseNeg) n.inputs.negative = map(id.neg);
    }
  }
  // only what the identity nodes added counts (the 🎨 graph's own parts are checked by ComfyUI as always)
  const before = new Set(YC.validateGraph(graph, info).problems.map((x) => x.message));
  const added = YC.validateGraph(g, info).problems.filter((x) => !before.has(x.message));
  if (added.length) return { ok: false, why: added[0].message };
  return { ok: true, graph: g, method };
}

module.exports = {
  capabilities, makeReferences, render, samePerson, lockFor, syncLock,
  a1111WithIdentity, comfyGenerateWithIdentity, injectIdentity,
  // for tests and the tab
  buildGraph, buildPrompt, comfyMethod, comfyExtras, a1111Units, sizeFor, mainRef, LookError,
  METHODS, METHOD_IDS, INSTALL, REF_VIEWS, ASPECTS, ASPECT_NAMES, aspectOf, THRESHOLD,
};
