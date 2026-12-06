'use strict';
// test/av-look.test.js — 🧑‍🎨 the avatar identity engine (av-look.js), against FAKES only (never a real SD app):
//   1. capabilities: a fake ComfyUI with InstantID / PuLID / FaceID / Plus Face / none — the method chosen, what is
//      missing with exact install words, SDXL-only methods vs an SD 1.5 lock, the A1111 ControlNet probe;
//   2. render on ComfyUI: the graph is built from /object_info, validated (module + an independent check in the fake
//      server), carries the identity nodes, the lock (LoRA, trigger words, checkpoint), the pose ControlNet and the
//      face pass; saved under avatars/<id>/renders/;
//   3. fallbacks: no identity nodes → img2img; no reference → seed only; nothing connected → plain error;
//   4. A1111 / Forge: the ControlNet IP-Adapter unit (the WebUI's own names) + ADetailer + openpose → the payload;
//   5. references: candidates per view; an uploaded picture only with consent (refused otherwise, plain words);
//   6. same person: ComfyUI face analysis (banded score), the judge fallback, the automatic re-roll once;
//   7. lock sync: lockFor / syncLock with the real sd-library (refs + identity_method; old locks unchanged),
//      applyLock → identity, the Images hook (injectIdentity on the 🎨 graph, a1111WithIdentity, comfyGenerateWithIdentity).
// Run: node test/av-look.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const L = require('../av-look');
const SB = require('../sd-backends');
const sdParams = require('../sd-params');
const { createLibrary } = require('../sd-library');
const { objectInfo, checkGraph } = require('./fixtures/fake-comfy-yt');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-look-'));
const PNG = (tag) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`fake-${tag}`)]);

// ---------------------------------------------------------------- the fake ComfyUI
const node = (required, output, extra) => Object.assign({ input: { required, optional: (extra && extra.optional) || {} }, output, output_node: !!(extra && extra.output_node) });
const FLOAT = (d, min = 0, max = 100) => ['FLOAT', { default: d, min, max, step: 0.01 }];
const INT = (d, min = 0, max = 0xffffffff) => ['INT', { default: d, min, max }];
const PROVIDERS = [['CPU', 'CUDA', 'ROCM', 'DirectML', 'OpenVINO', 'CoreML']];
function infoFor(set, o = {}) {
  const n = objectInfo({ ipadapter: set === 'faceid' || set === 'plusface', checkpoints: o.checkpoints });
  n.ControlNetLoader = node({ control_net_name: [o.controlnets || ['control_v11p_sd15_openpose.pth', ...(set === 'instantid' ? ['instantid/diffusion_pytorch_model.safetensors'] : [])]] }, ['CONTROL_NET']);
  n.ControlNetApplyAdvanced = node({ positive: ['CONDITIONING'], negative: ['CONDITIONING'], control_net: ['CONTROL_NET'], image: ['IMAGE'], strength: FLOAT(1, 0, 10), start_percent: FLOAT(0, 0, 1), end_percent: FLOAT(1, 0, 1) }, ['CONDITIONING', 'CONDITIONING'], { optional: { vae: ['VAE'] } });
  n.LatentUpscale = node({ samples: ['LATENT'], upscale_method: [['nearest-exact', 'bilinear', 'area', 'bicubic', 'bislerp']], width: INT(512, 0, 16384), height: INT(512, 0, 16384), crop: [['disabled', 'center']] }, ['LATENT']);
  if (set === 'none-at-all') { delete n.LoadImage; delete n.ImageScale; }
  if (set === 'instantid') { // cubiq/ComfyUI_InstantID
    n.InstantIDModelLoader = node({ instantid_file: [['ip-adapter.bin']] }, ['INSTANTID']);
    n.InstantIDFaceAnalysis = node({ provider: [['CPU', 'CUDA', 'ROCM']] }, ['FACEANALYSIS']);
    n.ApplyInstantID = node({ instantid: ['INSTANTID'], insightface: ['FACEANALYSIS'], control_net: ['CONTROL_NET'], image: ['IMAGE'], model: ['MODEL'], positive: ['CONDITIONING'], negative: ['CONDITIONING'], weight: FLOAT(0.8, 0, 5), start_at: FLOAT(0, 0, 1), end_at: FLOAT(1, 0, 1) }, ['MODEL', 'CONDITIONING', 'CONDITIONING'], { optional: { image_kps: ['IMAGE'], mask: ['MASK'] } });
  }
  if (set === 'pulid') { // cubiq/PuLID_ComfyUI
    n.PulidModelLoader = node({ pulid_file: [['ip-adapter_pulid_sdxl_fp16.safetensors']] }, ['PULID']);
    n.PulidEvaClipLoader = node({}, ['EVA_CLIP']);
    n.PulidInsightFaceLoader = node({ provider: [['CPU', 'CUDA', 'ROCM']] }, ['FACEANALYSIS']);
    n.ApplyPulid = node({ model: ['MODEL'], pulid: ['PULID'], eva_clip: ['EVA_CLIP'], face_analysis: ['FACEANALYSIS'], image: ['IMAGE'], method: [['fidelity', 'style', 'neutral']], weight: FLOAT(1, -1, 5), start_at: FLOAT(0, 0, 1), end_at: FLOAT(1, 0, 1) }, ['MODEL'], { optional: { attn_mask: ['MASK'] } });
  }
  if (set === 'faceid') { // cubiq/ComfyUI_IPAdapter_plus, FaceID part
    n.IPAdapterModelLoader.input.required.ipadapter_file = [['ip-adapter-faceid-plusv2_sd15.bin', 'ip-adapter-plus-face_sd15.safetensors']];
    n.LoraLoader.input.required.lora_name = [['Characters\\odile_face.safetensors', 'ip-adapter-faceid-plusv2_sd15_lora.safetensors']];
    n.IPAdapterUnifiedLoaderFaceID = node({ model: ['MODEL'], preset: [['FACEID', 'FACEID PLUS - SD1.5 only', 'FACEID PLUS V2', 'FACEID PORTRAIT (style transfer)', 'FACEID PORTRAIT UNNORM - SDXL only (strong)']], lora_strength: FLOAT(0.6, 0, 1), provider: PROVIDERS }, ['MODEL', 'IPADAPTER'], { optional: { ipadapter: ['IPADAPTER'] } });
    n.IPAdapterFaceID = node({ model: ['MODEL'], ipadapter: ['IPADAPTER'], image: ['IMAGE'], weight: FLOAT(1, -1, 3), weight_faceidv2: FLOAT(1, -1, 5), weight_type: [['linear', 'ease in']], combine_embeds: [['concat', 'add']], start_at: FLOAT(0, 0, 1), end_at: FLOAT(1, 0, 1), embeds_scaling: [['V only', 'K+V']] }, ['MODEL', 'IMAGE'], { optional: { image_negative: ['IMAGE'], attn_mask: ['MASK'], clip_vision: ['CLIP_VISION'], insightface: ['INSIGHTFACE'] } });
  }
  if (o.extras) {
    n.OpenposePreprocessor = node({ image: ['IMAGE'], detect_hand: [['enable', 'disable']], detect_body: [['enable', 'disable']], detect_face: [['enable', 'disable']], resolution: INT(512, 64, 16384) }, ['IMAGE', 'POSE_KEYPOINT']);
    n.UltralyticsDetectorProvider = node({ model_name: [['bbox/face_yolov8m.pt', 'bbox/hand_yolov8s.pt']] }, ['BBOX_DETECTOR', 'SEGM_DETECTOR']);
    n.FaceDetailer = node({ image: ['IMAGE'], model: ['MODEL'], clip: ['CLIP'], vae: ['VAE'], guide_size: FLOAT(512, 64, 8192), guide_size_for: ['BOOLEAN', { default: true }], max_size: FLOAT(1024, 64, 8192), seed: INT(0), steps: INT(20, 1, 10000), cfg: FLOAT(8), sampler_name: [['euler', 'dpmpp_2m']], scheduler: [['normal', 'karras']], positive: ['CONDITIONING'], negative: ['CONDITIONING'], denoise: FLOAT(0.5, 0.0001, 1), feather: INT(5, 0, 100), noise_mask: ['BOOLEAN', { default: true }], force_inpaint: ['BOOLEAN', { default: true }], bbox_threshold: FLOAT(0.5, 0, 1), bbox_dilation: INT(10, -512, 512), bbox_crop_factor: FLOAT(3, 1, 10), sam_detection_hint: [['center-1', 'none']], sam_dilation: INT(0, -512, 512), sam_threshold: FLOAT(0.93, 0, 1), sam_bbox_expansion: INT(0, 0, 1000), sam_mask_hint_threshold: FLOAT(0.7, 0, 1), sam_mask_hint_use_negative: [['False', 'Small', 'Outter']], drop_size: INT(10, 1, 8192), bbox_detector: ['BBOX_DETECTOR'], wildcard: ['STRING', { multiline: true }], cycle: INT(1, 1, 10) }, ['IMAGE', 'IMAGE', 'IMAGE', 'MASK', 'DETAILER_PIPE', 'IMAGE'], { optional: { sam_model_opt: ['SAM_MODEL'], segm_detector_opt: ['SEGM_DETECTOR'] } });
  }
  if (o.faceCheck) { // cubiq/ComfyUI_FaceAnalysis
    n.FaceAnalysisModels = node({ library: [['insightface', 'dlib']], provider: [['CPU', 'CUDA', 'ROCM', 'DirectML', 'OpenVINO', 'CoreML']] }, ['ANALYSIS_MODELS']);
    n.FaceEmbedDistance = node({ analysis_models: ['ANALYSIS_MODELS'], reference: ['IMAGE'], image: ['IMAGE'], similarity_metric: [['L2_norm', 'cosine', 'euclidean']], filter_thresh: FLOAT(100, 0.001, 100), filter_best: INT(0, 0, 4096), generate_image_overlay: ['BOOLEAN', { default: true }] }, ['IMAGE', 'FLOAT']);
  }
  return n;
}
function readBody(req) { return new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); }); }
function send(res, code, body, type) { res.writeHead(code, { 'Content-Type': type || (Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json') }); res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body)); }
/** distances: tag of the rendered picture → cosine distance the fake face analysis reports */
async function fakeComfy(set, o = {}) {
  const info = infoFor(set, o);
  const state = { graphs: [], uploads: {}, rejected: [], renders: 0 };
  const prompts = {};
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const raw = req.method === 'POST' ? await readBody(req) : null;
    if (u.pathname === '/object_info') return send(res, 200, info);
    if (u.pathname.startsWith('/object_info/')) { const nm = decodeURIComponent(u.pathname.slice(13)); return send(res, 200, info[nm] ? { [nm]: info[nm] } : {}); }
    if (u.pathname === '/embeddings') return send(res, 200, []);
    if (u.pathname === '/upload/image' && req.method === 'POST') {
      const s = raw.toString('latin1');
      const m = s.match(/name="image"; filename="([^"]+)"\r\nContent-Type: [^\r]+\r\n\r\n/);
      const name = m ? m[1] : 'upload.png';
      const start = m ? m.index + m[0].length : 0;
      const end = s.indexOf('\r\n--', start);
      state.uploads[name] = raw.slice(start, end);
      return send(res, 200, { name, subfolder: '', type: 'input' });
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      const g = (JSON.parse(raw.toString('utf8')).prompt) || {};
      const bad = checkGraph(g, info, Object.keys(state.uploads));
      if (bad) { state.rejected.push(bad); return send(res, 400, bad.invalid ? { error: bad.invalid, node_errors: {} } : { error: { type: 'prompt_outputs_failed_validation', message: 'x', details: '' }, node_errors: bad.node_errors }); }
      const id = `p${state.graphs.length + 1}`;
      state.graphs.push(g);
      prompts[id] = { g };
      return send(res, 200, { prompt_id: id, number: state.graphs.length, node_errors: {} });
    }
    if (u.pathname.startsWith('/history/')) {
      const id = decodeURIComponent(u.pathname.slice(9)); const p = prompts[id];
      if (!p) return send(res, 200, {});
      const fed = Object.values(p.g).find((n) => n.class_type === 'FaceEmbedDistance');
      if (fed) {
        const img = p.g[fed.inputs.image[0]].inputs.image;
        const tag = (state.uploads[img] || Buffer.alloc(0)).toString('latin1').replace(/^.*fake-/s, '');
        const dist = (o.distances || {})[tag] != null ? o.distances[tag] : 0.3;
        if (dist > fed.inputs.filter_thresh) return send(res, 200, { [id]: { outputs: {}, status: { status_str: 'error', completed: false, messages: [['execution_error', { node_type: 'FaceEmbedDistance', exception_message: 'No image matches the filter criteria.' }]] } } });
      }
      const outputs = {};
      for (const [nid, n] of Object.entries(p.g)) {
        if (n.class_type === 'SaveImage') outputs[nid] = { images: [{ filename: `${id}.png`, subfolder: 'AutoInjector', type: 'output' }] };
        if (n.class_type === 'PreviewImage') outputs[nid] = { images: [{ filename: `${id}_check.png`, subfolder: '', type: 'temp' }] };
      }
      return send(res, 200, { [id]: { outputs, status: { status_str: 'success', completed: true, messages: [] } } });
    }
    if (u.pathname === '/view') { const f = u.searchParams.get('filename') || ''; if (!/_check/.test(f)) state.renders++; return send(res, 200, PNG(`R${state.renders}`), 'image/png'); }
    if (u.pathname === '/interrupt' || u.pathname === '/queue') return send(res, 200, {});
    return send(res, 404, { error: 'not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, info, state, close: () => new Promise((r) => server.close(r)) };
}
// ---------------------------------------------------------------- the fake A1111 / Forge (ControlNet + ADetailer lists)
async function fakeA1111(o = {}) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/controlnet/model_list') return o.noControlnet ? send(res, 404, { detail: 'Not Found' }) : send(res, 200, { model_list: o.models || ['control_v11p_sd15_openpose [cab727d4]', 'ip-adapter-faceid-plusv2_sd15 [6e14fc1a]', 'ip-adapter-plus-face_sd15 [7f7a633a]'] });
    if (u.pathname === '/controlnet/module_list') return send(res, 200, { module_list: o.modules || ['none', 'openpose', 'openpose_full', 'ip-adapter_clip_sd15', 'ip-adapter_face_id', 'ip-adapter_face_id_plus'] });
    if (u.pathname === '/adetailer/v1/ad_model') return send(res, 200, { ad_model: ['face_yolov8n.pt', 'hand_yolov8n.pt'] });
    if (u.pathname === '/sdapi/v1/loras') return send(res, 200, [{ name: 'ip-adapter-faceid-plusv2_sd15_lora' }, { name: 'odile_face' }]);
    return send(res, 404, { detail: 'Not Found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

// ---------------------------------------------------------------- an avatar
let nAv = 0;
function avatar(o = {}) {
  const id = `av-test-${++nAv}`;
  const dir = path.join(TMP, 'avatars', id);
  fs.mkdirSync(path.join(dir, 'refs'), { recursive: true });
  const refs = [];
  if (o.ref !== false) { const p = path.join(dir, 'refs', 'front-1.png'); fs.writeFileSync(p, PNG('REF')); refs.push({ path: p, view: 'front', main: true }); }
  return {
    id, name: 'Odile',
    profile: { identity: { name: 'Odile' }, appearance: { face: 'oval face, small scar over the left eyebrow', eyes: 'green eyes', hair: 'short silver hair', clothing: 'navy wool coat' }, identity_text: 'a woman in her thirties, oval face, green eyes, short silver hair' },
    look: { lock_id: o.lock_id || '', refs, seed: o.seed != null ? o.seed : -1, method: '', checkpoint: o.checkpoint || '' },
    wardrobe: [{ id: 'w1', name: 'Rain gear', text: 'a yellow raincoat and rubber boots' }],
    poses: [{ id: 'p1', name: 'Wave', text: 'waving with one hand' }],
    places: [{ id: 'l1', name: 'Harbour', text: 'a foggy harbour at dawn' }],
  };
}
const depsFor = (fc, extra) => Object.assign({ comfyBase: fc ? fc.base : null, root: path.join(TMP, 'avatars'), pollMs: 5 }, extra || {});
const classes = (g) => Object.values(g).map((n) => n.class_type);
const findNode = (g, cls) => Object.values(g).find((n) => n.class_type === cls);

(async () => {
  try {
    console.log('\n== 1. capabilities: the strongest installed method, honest install words ==');
    const sets = { instantid: 'instantid', pulid: 'pulid', faceid: 'faceid', plusface: 'plusface', none: 'img2img', 'none-at-all': 'seed' };
    for (const [set, want] of Object.entries(sets)) {
      const fc = await fakeComfy(set);
      const c = await L.capabilities(depsFor(fc));
      assert(c.backend === 'comfy' && c.method === want, `${set}: method ${c.method} (want ${want})`);
      if (set === 'none') {
        const ids = c.missing.map((m) => m.method);
        assert(['instantid', 'pulid', 'faceid', 'plusface'].every((x) => ids.includes(x)), 'none: InstantID, PuLID, FaceID and Plus Face are listed as missing');
        const iid = c.missing.find((m) => m.method === 'instantid');
        assert(/ComfyUI_InstantID/.test(iid.install) && /models\/instantid/.test(iid.install) && /antelopev2/.test(iid.install) && /SDXL/.test(iid.install), 'InstantID install words: repo, models/instantid, antelopev2, SDXL only');
        assert(iid.oneClick && iid.oneClick.url === 'https://github.com/cubiq/ComfyUI_InstantID', 'InstantID: one click = the add-on installer with the repo link');
        assert(/ComfyUI_IPAdapter_plus/.test(c.missing.find((m) => m.method === 'plusface').install) && /CLIP-ViT-H/.test(c.missing.find((m) => m.method === 'plusface').install), 'Plus Face install words name the repo and CLIP-ViT-H');
        assert(c.missing.some((m) => m.method === 'face_check' && m.extra) && c.missing.some((m) => m.method === 'face_fix' && m.extra) && !c.missing.some((m) => m.method === 'pose') && c.extras.pose, 'extras: face pass / face check listed as optional installs; pose is there (openpose model)');
      }
      if (set === 'instantid') assert(!c.missing.some((m) => !m.extra), 'instantid: nothing stronger to install');
      if (set === 'faceid') assert(c.available.join() === 'faceid,plusface,img2img,seed' && c.missing.map((m) => m.method).filter((x) => !['pose', 'face_fix', 'face_check'].includes(x)).join() === 'instantid,pulid', 'faceid: plus face is there too; only InstantID / PuLID are better');
      await fc.close();
    }
    {
      const fc = await fakeComfy('instantid', { checkpoints: ['sd15/dreamshaper_8.safetensors'] });
      const c = await L.capabilities(depsFor(fc));
      assert(c.method === 'img2img' && /SDXL/.test(c.missing.find((m) => m.method === 'instantid').why), 'InstantID with only SD 1.5 checkpoints: not used, says SDXL only');
      await fc.close();
      const fc2 = await fakeComfy('instantid');
      const c2 = await L.capabilities(depsFor(fc2), { avatar: avatar({ checkpoint: 'dreamshaper_8' }) });
      assert(c2.method !== 'instantid' && /SD 1\.5/.test(c2.missing.find((m) => m.method === 'instantid').why), 'the avatar pins an SD 1.5 checkpoint → InstantID is not offered (honest reason)');
      await fc2.close();
      const fc3 = await fakeComfy('plusface');
      fc3.info.IPAdapterModelLoader.input.required.ipadapter_file = [[]];
      const c3 = await L.capabilities(depsFor(fc3));
      assert(c3.method === 'img2img' && /plus-face IP-Adapter model/.test(c3.missing.find((m) => m.method === 'plusface').why), 'IP-Adapter installed without a plus-face model → img2img, says which model');
      await fc3.close();
    }
    const nothing = await L.capabilities({});
    assert(nothing.method === null && nothing.backend === null && /No Stable Diffusion app/.test(nothing.notes.join(' ')), 'nothing connected: no method, a plain note');

    console.log('\n== 2. render on ComfyUI: identity graph built, validated, saved ==');
    for (const set of ['instantid', 'pulid', 'faceid', 'plusface']) {
      const fc = await fakeComfy(set, { extras: true });
      const a = avatar();
      const r = await L.render(a, { outfit: 'w1', pose: 'p1', place: 'Harbour', expression: 'smiling', camera: 'full', aspect: '2:3', pose_image: a.look.refs[0].path }, depsFor(fc));
      const g = fc.state.graphs[0];
      assert(r.method === set && fs.existsSync(r.path) && r.path.startsWith(path.join(TMP, 'avatars', a.id, 'renders')), `${set}: rendered with ${r.method}, saved under avatars/<id>/renders/`);
      assert(!fc.state.rejected.length && L.METHOD_IDS.includes(r.method) && Number.isInteger(r.seed), `${set}: the fake ComfyUI accepted the graph (independent check)`);
      const want = { instantid: 'ApplyInstantID', pulid: 'ApplyPulid', faceid: 'IPAdapterFaceID', plusface: 'IPAdapterAdvanced' }[set];
      assert(classes(g).includes(want), `${set}: the graph has ${want}`);
      const ks = findNode(g, 'KSampler');
      assert(g[ks.inputs.model[0]].class_type === want || (set === 'instantid' && g[ks.inputs.model[0]].class_type === 'ApplyInstantID'), `${set}: the sampler uses the identity model`);
      assert(classes(g).includes('ControlNetApplyAdvanced') && classes(g).includes('OpenposePreprocessor') && classes(g).includes('FaceDetailer'), `${set}: pose ControlNet (with the pose reader) and the face pass are in`);
      const pos = Object.values(g).find((n) => n.class_type === 'CLIPTextEncode' && /oval face/.test(n.inputs.text));
      assert(pos && /^a woman in her thirties/.test(pos.inputs.text) && /yellow raincoat/.test(pos.inputs.text) && /waving/.test(pos.inputs.text) && /foggy harbour/.test(pos.inputs.text) && /smiling expression/.test(pos.inputs.text), `${set}: prompt = identity first, then outfit / pose / place / expression`);
      if (set === 'instantid' || set === 'pulid') assert(/XL/i.test(findNode(g, 'CheckpointLoaderSimple').inputs.ckpt_name), `${set}: an SDXL checkpoint is chosen`);
      if (set === 'instantid') assert(findNode(g, 'InstantIDFaceAnalysis').inputs.provider === 'CUDA' && /instantid/.test(findNode(g, 'ControlNetLoader').inputs.control_net_name) && ks.inputs.cfg === 4.5, 'instantid: CUDA provider, the InstantID ControlNet, a low CFG');
      if (set === 'faceid') assert(findNode(g, 'IPAdapterUnifiedLoaderFaceID').inputs.preset === 'FACEID PLUS V2', 'faceid: the FACEID PLUS V2 preset');
      if (set === 'plusface') assert(findNode(g, 'IPAdapterUnifiedLoader').inputs.preset === 'PLUS FACE (portraits)', 'plusface: the PLUS FACE preset');
      const side = JSON.parse(fs.readFileSync(r.path.replace(/\.png$/, '.json'), 'utf8'));
      assert(side.method === set && side.seed === r.seed && side.outfit === 'w1', `${set}: sidecar with method, seed and the choices`);
      await fc.close();
    }
    {
      const lib = createLibrary({ storePath: path.join(TMP, 'lib.json'), defaultFolders: [] });
      const lk = lib.saveLock({ character: 'Odile', loras: [{ name: 'odile_face', weight: 0.7 }], triggerWords: 'odile woman', prompt: 'old words', checkpoint: 'dreamshaper_8', seed: 77 });
      const fc = await fakeComfy('plusface');
      const a = avatar({ lock_id: lk.lock.id });
      const r = await L.render(a, { outfit: 'a red dress' }, depsFor(fc, { library: lib }));
      const g = fc.state.graphs[0];
      const lora = findNode(g, 'LoraLoader');
      assert(lora && /odile_face/.test(lora.inputs.lora_name) && lora.inputs.strength_model === 0.7, 'the lock\'s LoRA (ComfyUI\'s own spelling) and weight are in the graph');
      assert(/dreamshaper_8/.test(findNode(g, 'CheckpointLoaderSimple').inputs.ckpt_name), 'the lock\'s checkpoint is used');
      assert(/^odile woman, a woman in her thirties/.test(Object.values(g).find((n) => n.class_type === 'CLIPTextEncode').inputs.text), 'trigger words first, then the identity text (not the lock\'s old words)');
      assert(r.method === 'plusface' && !findNode(g, 'FaceDetailer'), 'no Impact Pack → no face pass, still rendered');
      await fc.close();
    }

    console.log('\n== 3. fallbacks ==');
    {
      const fc = await fakeComfy('none');
      const r = await L.render(avatar(), { outfit: 'w1' }, depsFor(fc));
      const g = fc.state.graphs[0];
      assert(r.method === 'img2img' && classes(g).includes('VAEEncode') && findNode(g, 'KSampler').inputs.denoise === 0.6, 'no identity nodes → img2img from the reference (denoise 0.6)');
      await fc.close();
      const fc2 = await fakeComfy('faceid');
      const r2 = await L.render(avatar({ ref: false, seed: 4242 }), { outfit: 'w1' }, depsFor(fc2));
      assert(r2.method === 'seed' && r2.seed === 4242 && !classes(fc2.state.graphs[0]).includes('LoadImage') && /No reference picture yet/.test(r2.notes.join(' ')), 'no reference yet → the lock\'s seed and words only, said plainly');
      assert(r2.same === null, 'no reference → no same-person check');
      await fc2.close();
      const fc3 = await fakeComfy('plusface');
      const r3 = await L.render(avatar(), { pose_image: path.join(TMP, 'nope.png') }, depsFor(fc3));
      assert(r3.method === 'plusface' && /pose picture could not be found/.test(r3.notes.join(' ')) && !classes(fc3.state.graphs[0]).includes('ControlNetApplyAdvanced'), 'a missing pose picture is left out with a note');
      await fc3.close();
      let e = null; try { await L.render(avatar(), {}, { root: path.join(TMP, 'avatars') }); } catch (x) { e = x; }
      assert(e && e.code === 'SD_NOT_CONNECTED' && /start ComfyUI or Forge/.test(e.message), 'nothing connected → a plain error');
      e = null; try { await L.render(avatar(), { aspect: '5:1' }, depsFor(null)); } catch (x) { e = x; }
      assert(e && e.code === 'BAD_ASPECT', 'an unknown shape is refused');
      // the 🧑‍🎨 tab sends shape names (portrait, square, landscape, wide, tall): the same as the ratios, never BAD_ASPECT
      assert(['portrait', 'square', 'landscape', 'wide', 'tall'].map(L.aspectOf).join(' ') === '2:3 1:1 3:2 16:9 9:16' && L.aspectOf('16:9') === '16:9' && L.aspectOf('5:1') === null && L.aspectOf('') === null, 'aspectOf: the tab\'s shape names map to the ratios');
      const latentOf = (asp) => { const g = L.buildGraph(infoFor('none'), { method: 'seed', prompt: 'x', aspect: asp, seed: 1 }).workflow; const n = Object.values(g).find((v) => v.class_type === 'EmptyLatentImage'); return n ? `${n.inputs.width}x${n.inputs.height}` : null; };
      assert(latentOf('wide') && latentOf('wide') === latentOf('16:9') && latentOf('tall') === latentOf('9:16') && latentOf('square') === latentOf('1:1') && latentOf('wide') !== latentOf('tall'), 'a shape name gives the same picture size as its ratio');
      e = null; try { await L.render(avatar(), { aspect: 'wide' }, { root: path.join(TMP, 'avatars') }); } catch (x) { e = x; }
      assert(e && e.code === 'SD_NOT_CONNECTED', 'aspect \'wide\' (the tab\'s Wide) is accepted — it gets past the shape check');
      const bg = L.buildGraph(infoFor('none'), { method: 'instantid', prompt: 'x', aspect: '1:1', seed: 1, refName: 'r.png' });
      assert(bg.method === 'seed' && /could not be used/.test(bg.notes[0]), 'buildGraph: asked for a method that is not there → seed, with a note');
    }

    console.log('\n== 4. A1111 / Forge: the ControlNet IP-Adapter unit ==');
    {
      const fa = await fakeA1111();
      const reqs = [];
      const sd = { status: () => ({ backend: 'a1111', base: fa.base, endpoint: `${fa.base}/sdapi/v1/txt2img`, checkpoint: 'dreamshaper_8' }), requestFrom: async (req, from) => { reqs.push({ req, from }); const f = path.join(TMP, `sd-${reqs.length}.png`); fs.writeFileSync(f, PNG(`A${reqs.length}`)); return { ok: true, paths: [f], seed: req.seed }; } };
      const deps = depsFor(null, { sd });
      const c = await L.capabilities(deps);
      assert(c.backend === 'a1111' && c.method === 'controlnet' && c.available.join() === 'controlnet,img2img,seed' && c.extras.face_fix && c.extras.pose, 'A1111 with FaceID models: method controlnet, ADetailer + pose seen');
      assert(c.missing.filter((m) => !m.extra).map((m) => m.method).join() === 'instantid,pulid,faceid,plusface' && /needs ComfyUI/.test(c.missing[0].why), 'A1111: the ComfyUI methods are named as better (needs ComfyUI)');
      const a = avatar();
      const r = await L.render(a, { outfit: 'w1', pose_image: a.look.refs[0].path }, deps);
      const q = reqs[0].req;
      assert(r.method === 'controlnet' && reqs[0].from === 'avatars' && fs.existsSync(r.path) && r.path.includes(path.join(a.id, 'renders')), 'rendered through 🎨 Images, copied into the avatar\'s renders');
      assert(q.controlnet[0].module === 'ip-adapter_face_id_plus' && q.controlnet[0].model === 'ip-adapter-faceid-plusv2_sd15 [6e14fc1a]' && q.controlnet[0].image === a.look.refs[0].path, 'unit 1: FaceID Plus with the WebUI\'s own names and the reference');
      assert(q.loras.some((l) => l.name === 'ip-adapter-faceid-plusv2_sd15_lora'), 'the FaceID LoRA from the WebUI\'s list rides along');
      assert(q.controlnet[1].module === 'openpose_full' && /openpose/.test(q.controlnet[1].model), 'unit 2: the pose (openpose_full)');
      assert(q.adetailer && q.adetailer[0].model === 'face_yolov8n.pt', 'ADetailer face pass');
      const n = sdParams.normalize(q);
      const body = SB.a1111Payload(Object.assign({ prompt: q.prompt, negativePrompt: q.negativePrompt, steps: 20, cfgScale: 7, width: q.width, height: q.height, seed: q.seed, loras: q.loras }, n.adv));
      const args = body.alwayson_scripts.controlnet.args;
      assert(!n.errors.length && args[0].module === 'ip-adapter_face_id_plus' && args[0].image === PNG('REF').toString('base64') && body.alwayson_scripts.ADetailer && /<lora:ip-adapter-faceid-plusv2_sd15_lora:0\.6>/.test(body.prompt), 'the real A1111 payload: ControlNet arg with the picture, ADetailer, the LoRA tag');
      await fa.close();
      const fb = await fakeA1111({ models: ['ip-adapter-plus-face_sd15 [7f7a633a]'], modules: ['none', 'ip-adapter_clip_sd15'] });
      const u = L.a1111Units({ controlnet: true, models: ['ip-adapter-plus-face_sd15 [7f7a633a]'], modules: ['ip-adapter_clip_sd15'], loras: [] }, 'sd15', 'x.png');
      assert(u.ok && u.kind === 'plus-face' && u.units[0].module === 'ip-adapter_clip_sd15', 'only plus-face in the WebUI → the CLIP IP-Adapter unit');
      const ux = L.a1111Units({ controlnet: true, models: ['ip-adapter_instant_id_sdxl [eb2d3ec0]', 'control_instant_id_sdxl [c5c25a50]'], modules: ['instant_id_face_embedding', 'instant_id_face_keypoints'], loras: [] }, 'xl', 'x.png');
      assert(ux.ok && ux.kind === 'instantid' && ux.units.length === 2, 'SDXL with InstantID models in the WebUI → the two InstantID units');
      const un = L.a1111Units({ controlnet: false }, 'sd15', 'x.png');
      assert(!un.ok && /no ControlNet/.test(un.why), 'no ControlNet API → says so');
      await fb.close();
      const fcNo = await fakeA1111({ noControlnet: true });
      const sd2 = Object.assign({}, sd, { status: () => ({ backend: 'a1111', base: fcNo.base, endpoint: fcNo.base }) });
      reqs.length = 0;
      const r2 = await L.render(avatar(), {}, depsFor(null, { sd: sd2 }));
      assert(r2.method === 'img2img' && reqs[0].req.initImage && reqs[0].req.denoise === 0.6 && !reqs[0].req.controlnet, 'WebUI without ControlNet → img2img from the reference');
      await fcNo.close();
    }

    console.log('\n== 5. references: candidates, upload only with consent ==');
    {
      const fc = await fakeComfy('plusface');
      const a = avatar({ ref: false });
      const ps = await L.makeReferences(a, { count: 2 }, depsFor(fc));
      assert(ps.length === 6 && ps.every((p) => fs.existsSync(p) && p.includes(path.join(a.id, 'refs'))), 'front / three-quarter / side × 2 candidates saved under refs/');
      assert(fc.state.graphs.every((g) => !classes(g).includes('IPAdapterAdvanced')), 'no main reference yet → plain candidates (no identity nodes)');
      const texts = fc.state.graphs.map((g) => Object.values(g).find((n) => n.class_type === 'CLIPTextEncode').inputs.text);
      assert(/facing the camera/.test(texts[0]) && /three-quarter/.test(texts[2]) && /side profile/.test(texts[4]) && texts.every((t) => /plain light grey background/.test(t) && /neutral clothing/.test(t) && !/navy wool coat/.test(t)), 'view words + neutral outfit + plain background (the changeable clothing is left out)');
      a.look.refs = [{ path: ps[0], view: 'front', main: true }];
      const more = await L.makeReferences(a, { count: 1, views: ['side'] }, depsFor(fc));
      assert(more.length === 1 && classes(fc.state.graphs[fc.state.graphs.length - 1]).includes('IPAdapterAdvanced'), 'with a main reference, new views are anchored to it');
      await fc.close();
      const photo = path.join(TMP, 'me.png'); fs.writeFileSync(photo, PNG('ME'));
      let e = null; try { await L.makeReferences(a, { upload: { path: photo } }, depsFor(null)); } catch (x) { e = x; }
      assert(e && e.code === 'NO_CONSENT' && /this is me \/ I have permission/.test(e.message) && !/[_]{1}[A-Z]/.test(e.message), 'an uploaded picture without the tick → refused in plain words');
      e = null; try { await L.makeReferences(a, { upload: { path: photo, consent: 'yes' } }, depsFor(null)); } catch (x) { e = x; }
      assert(e && e.code === 'NO_CONSENT', 'consent must be exactly true');
      const up = await L.makeReferences(a, { upload: { path: photo, consent: true } }, depsFor(null));
      assert(up.length === 1 && fs.readFileSync(up[0]).equals(PNG('ME')) && JSON.parse(fs.readFileSync(up[0].replace(/\.png$/, '.json'))).consent === true, 'with consent: copied into refs/ with a consent note');
      const txt = path.join(TMP, 'note.txt'); fs.writeFileSync(txt, 'hello');
      e = null; try { await L.makeReferences(a, { upload: { path: txt, consent: true } }, depsFor(null)); } catch (x) { e = x; }
      assert(e && e.code === 'BAD_IMAGE', 'not a picture → refused');
    }

    console.log('\n== 6. same person: face analysis, judge, the re-roll ==');
    {
      const fc = await fakeComfy('plusface', { faceCheck: true, distances: { R1: 0.7, R2: 0.3 } });
      const logs = [];
      const a = avatar();
      const r = await L.render(a, { outfit: 'w1' }, depsFor(fc, { log: (t, d) => logs.push(d) }));
      assert(r.rerolled && r.same.by === 'face' && r.same.ok === true && r.same.score === 0.8, 'first render too far (0.7) → re-rolled once; the second passes (score band 0.8)');
      const seeds = fc.state.graphs.filter((g) => findNode(g, 'KSampler')).map((g) => findNode(g, 'KSampler').inputs.seed);
      assert(seeds.length === 2 && seeds[0] !== seeds[1] && r.seed === seeds[1], 'the re-roll used a new seed and kept the better picture');
      assert(fs.readdirSync(path.dirname(r.path)).filter((f) => f.endsWith('.png')).length === 1, 'the worse picture was removed');
      const fed = findNode(fc.state.graphs.find((g) => findNode(g, 'FaceEmbedDistance')), 'FaceEmbedDistance');
      assert(fed.inputs.similarity_metric === 'cosine' && fed.inputs.filter_thresh === 0.5, 'face check: cosine distance, threshold 0.5');
      assert(logs.every((d) => !JSON.stringify(d).includes('silver') && !JSON.stringify(d).includes(TMP)), 'logs: no profile text, no paths');
      await fc.close();
      const fc2 = await fakeComfy('plusface', { faceCheck: true, distances: { R1: 0.6, R2: 0.9 } });
      const r2 = await L.render(avatar(), {}, depsFor(fc2));
      assert(r2.rerolled && r2.same.ok === false && r2.same.score === 0.4 && /still differs/.test(r2.notes.join(' ')), 'both tries fail → the better one (0.4) is kept, said plainly');
      const off = await L.render(avatar(), { check: false }, depsFor(fc2));
      assert(off.same === null && !off.rerolled, 'check: false → no check, no re-roll');
      await fc2.close();
      // no face-analysis node → the judge
      const fc3 = await fakeComfy('plusface');
      let asked = 0;
      const judge = { judge: async (img, opts) => { asked++; return { ok: true, judge: { scores: { character: asked === 1 ? 3 : 9 } }, ctx: opts }; } };
      const r3 = await L.render(avatar(), {}, depsFor(fc3, { judge }));
      assert(r3.rerolled && r3.same.by === 'judge' && r3.same.ok && r3.same.score === 0.89 && asked === 2, 'no face analysis → the AI judge (character score); failed once → re-rolled');
      const s4 = await L.samePerson(avatar(), r3.path, depsFor(fc3, { judge: { compare: async () => ({ ok: true, score: 0.42 }) } }));
      assert(s4.by === 'judge' && s4.score === 0.42 && s4.ok === false, 'a two-picture judge (compare) is preferred when there is one');
      const s5 = await L.samePerson(avatar(), r3.path, depsFor(fc3, { faceSimilarity: async () => 0.9 }));
      assert(s5.by === 'face' && s5.ok === true, 'an injected face-similarity function is used first');
      const s6 = await L.samePerson(avatar(), r3.path, depsFor(fc3));
      assert(s6.by === 'none' && s6.ok === null && /no face-analysis node/.test(s6.message), 'nothing can check → says so (ok null, never a fake score)');
      await fc3.close();
    }

    console.log('\n== 7. lock sync with sd-library + the 🎨 Images hook ==');
    {
      const lib = createLibrary({ storePath: path.join(TMP, 'lib2.json'), defaultFolders: [] });
      const base = lib.saveLock({ character: 'Odile', loras: [{ name: 'odile_face', weight: 0.75 }], triggerWords: 'odile woman', prompt: 'x', checkpoint: 'dreamshaper_8', seed: 5 });
      assert(!('refs' in base.lock) && !('identity_method' in base.lock), 'an old-style lock is saved exactly as before (no refs key)');
      const ap0 = lib.applyLock(base.lock, { prompt: 'on a ferry' });
      assert(!('identity' in ap0), 'applyLock of a lock without refs: unchanged');
      const a = avatar({ lock_id: base.lock.id });
      a.look.refs.push({ path: path.join(TMP, 'side.png'), view: 'side' }); a.look.refs.reverse();
      a.look.method = 'plusface';
      const lk = L.lockFor(a, { library: lib });
      assert(lk.id === base.lock.id && lk.refs[0].endsWith('front-1.png') && lk.refs.length === 2 && lk.identity_method === 'plusface' && lk.loras[0].name === 'odile_face' && lk.prompt.startsWith('a woman in her thirties'), 'lockFor: the user\'s lock + identity text + refs (main first) + method');
      const saved = L.syncLock(a, { library: lib });
      const got = lib.getLock(base.lock.id);
      assert(saved.id === base.lock.id && got.refs.length === 2 && got.identity_method === 'plusface' && lib.listLocks().locks.length === 1, 'syncLock: the same lock updated in the library (refs + method kept)');
      const ap = lib.applyLock(got, { prompt: 'on a ferry' });
      // the 🎨 Images request path: sd-studio buildRequest → image-provider resolveParams carry it (paths only)
      const { createSdStudio } = require('../sd-studio');
      const ip = require('../image-provider');
      const studio = createSdStudio({ imageProvider: ip, library: lib, imagesDir: () => path.join(TMP, 'img'), log: () => {} });
      const br = studio.buildRequest({ characterLock: got.id, prompt: 'on a ferry' });
      const rp = ip.resolveParams(br.prompt, br.opts);
      assert(br.opts.identity && br.opts.identity.ref === got.refs[0] && rp.identity && rp.identity.refs.length === 2 && rp.identity.method === 'plusface', 'sd-studio buildRequest + image-provider resolveParams carry the lock\'s reference face');
      const br2 = studio.buildRequest({ characterLock: got.id, prompt: 'x', initImage: got.refs[0] });
      assert(!br2.opts.identity && !ip.resolveParams('x', br2.opts).identity, 'a request with its own start picture: no identity route');
      assert(ap.identity && ap.identity.ref === got.refs[0] && ap.identity.method === 'plusface', 'applyLock: the reference face rides along');
      assert(!lib.applyLock(got, { prompt: 'x', initImage: 'y.png' }).identity && !lib.applyLock(got, { identity: false }).identity, 'never over a start picture; identity:false leaves it out');
      assert(lib.saveLock({ character: 'Bad', refs: [42, '', 'ok.png'], identity_method: 'DROP TABLE' }).lock.refs.join() === 'ok.png' && !('identity_method' in lib.getLock('Bad')), 'saveLock cleans refs and refuses a strange method name');
      // the 🎨 Images ComfyUI graph gets the identity nodes in front of its sampler(s)
      const info = infoFor('plusface');
      const g0 = SB.buildComfyWorkflow({ checkpoint: 'sd15/dreamshaper_8.safetensors', loras: [], prompt: 'p', negativePrompt: 'n', width: 512, height: 768, seed: 3, steps: 20, cfgScale: 7, sampler: 'Euler a', scheduler: 'Automatic', hires: { scale: 1.5 } });
      const chk = L.injectIdentity(g0, info, null, 'plusface');
      const inj = L.injectIdentity(g0, info, 'ref.png', 'plusface');
      const ks = Object.values(inj.graph).filter((n) => n.class_type === 'KSampler');
      assert(chk.ok && inj.ok && inj.method === 'plusface' && ks.length === 2 && ks.every((n) => inj.graph[n.inputs.model[0]].class_type === 'IPAdapterAdvanced'), 'injectIdentity: both samplers (first pass + hires) use the IP-Adapter model');
      assert(!checkGraph(inj.graph, info, ['ref.png']), 'the injected graph passes the independent check');
      const injNo = L.injectIdentity(g0, infoFor('none'), 'ref.png');
      assert(!injNo.ok && /no InstantID \/ PuLID \/ IP-Adapter/.test(injNo.why), 'no identity nodes → not injected, with a reason');
      const gx = SB.buildComfyWorkflow({ checkpoint: 'juggernautXL_v9.safetensors', loras: [], prompt: 'p', negativePrompt: 'n', width: 1024, height: 1024, seed: 3, steps: 20, cfgScale: 7, sampler: 'Euler a', scheduler: 'Automatic' });
      const ii = L.injectIdentity(gx, infoFor('instantid'), 'ref.png');
      const ks2 = Object.values(ii.graph).find((n) => n.class_type === 'KSampler');
      assert(ii.ok && ii.method === 'instantid' && ii.graph[ks2.inputs.positive[0]].class_type === 'ApplyInstantID' && ii.graph[ks2.inputs.negative[0]].class_type === 'ApplyInstantID', 'InstantID on an SDXL 🎨 graph: model AND conditioning rewired');
      // the whole hook against the fake ComfyUI (sd-backends prepare → inject → run)
      const fc = await fakeComfy('plusface');
      const refp = a.look.refs.find((r) => r.main).path;
      const res = await L.comfyGenerateWithIdentity(fc.base, { prompt: 'odile woman, on a ferry', negativePrompt: '', checkpoint: 'dreamshaper_8', loras: [], width: 512, height: 768, seed: 9, steps: 20, cfgScale: 7, sampler: 'Euler a', scheduler: 'Automatic', identity: { ref: refp, refs: [refp], method: 'plusface' } }, { pollMs: 5, job: { noWs: true } });
      assert(res.ok && res.images.length === 1 && classes(fc.state.graphs[0]).includes('IPAdapterAdvanced') && !fc.state.rejected.length, 'comfyGenerateWithIdentity: the 🎨 picture is made with the reference face');
      await fc.close();
      const fn = await fakeComfy('none');
      const res2 = await L.comfyGenerateWithIdentity(fn.base, { prompt: 'p', negativePrompt: '', checkpoint: 'dreamshaper_8', loras: [], width: 512, height: 768, seed: 9, steps: 20, cfgScale: 7, sampler: 'Euler a', scheduler: 'Automatic', identity: { ref: refp, refs: [refp] } }, { pollMs: 5, job: { noWs: true } });
      assert(res2.ok && !classes(fn.state.graphs[0]).includes('LoadImage') && /Not kept to the reference face/.test(res2.warnings[0].message), 'no identity nodes → the plain picture, with a soft warning');
      await fn.close();
      const fa = await fakeA1111();
      const w = await L.a1111WithIdentity(fa.base, { prompt: 'p', checkpoint: 'dreamshaper_8', loras: [], identity: { ref: refp, refs: [refp] } });
      assert(w.p.controlnet && w.p.controlnet[0].module === 'ip-adapter_face_id_plus' && w.p.controlnet[0].image === PNG('REF').toString('base64') && !('identity' in w.p), 'a1111WithIdentity: the FaceID unit with the picture, identity removed');
      const w2 = await L.a1111WithIdentity(fa.base, { prompt: 'p', initImage: 'abc', identity: { ref: refp } });
      assert(!w2.p.controlnet, 'never over a start picture');
      const w3 = await L.a1111WithIdentity(fa.base, { prompt: 'p', identity: { ref: path.join(TMP, 'gone.png') } });
      assert(/reference picture is missing/.test(w3.warnings[0].message), 'a missing reference → a soft warning, the picture is still made');
      await fa.close();
    }
  } catch (e) {
    failed++; console.log(`  FAIL - threw: ${e && e.stack}`);
  }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
