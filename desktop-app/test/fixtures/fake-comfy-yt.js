'use strict';
// test/fixtures/fake-comfy-yt.js — TEST-ONLY: a fake ComfyUI for the 🧩 YouTube workflow builder (yt-comfy.js).
// /object_info is shaped like a real ComfyUI's (input.required / optional with real input names, defaults and
// lists; output types; output_node), with or without the parts the builder looks for:
//   fakeComfyYt({ ipadapter, ipadapterModels, upscalers, wan: 'wan22'|'wan21'|false, saveVideo, imageScale, failWith, checkpoints })
// /prompt checks the graph like ComfyUI does (unknown node, missing required input, a link to a missing node /
// output / of the wrong type, a value not in a list, an image that was never uploaded) and answers 400 with
// node_errors; /history lists the saved files after two polls; /view sends a real PNG / a real tiny MP4 (ffmpeg).
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { encodePng } = require('../../video-frames');

const SAMPLERS = ['euler', 'euler_ancestral', 'heun', 'dpm_2', 'dpmpp_2s_ancestral', 'dpmpp_sde', 'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_3m_sde', 'ddim', 'uni_pc', 'lcm'];
const SCHEDULERS = ['normal', 'karras', 'exponential', 'sgm_uniform', 'simple', 'ddim_uniform', 'beta'];
const UPSCALE_METHODS = ['nearest-exact', 'bilinear', 'area', 'bicubic', 'lanczos'];
const node = (required, output, extra) => Object.assign({ input: { required, optional: (extra && extra.optional) || {} }, output, output_is_list: output.map(() => false), output_name: output, name: '', display_name: '', description: '', category: 'x', output_node: !!(extra && extra.output_node) }, extra && extra.more);
const INT = (d, min = 0, max = 0xffffffffffffffff) => ['INT', { default: d, min, max }];
const FLOAT = (d, min = 0, max = 100) => ['FLOAT', { default: d, min, max, step: 0.01 }];
const STRING = (d = '', multiline) => ['STRING', { default: d, multiline: !!multiline }];

function objectInfo(o = {}) {
  const ck = o.checkpoints || ['sd15/dreamshaper_8.safetensors', 'juggernautXL_v9.safetensors', 'sdxl_refiner_1.0.safetensors'];
  const loras = ['Characters\\odile_face.safetensors', 'ink_style.safetensors'];
  const vaes = ['vae-ft-mse-840000.safetensors', 'sdxl_vae.safetensors'];
  const n = {
    CheckpointLoaderSimple: node({ ckpt_name: [ck, { tooltip: 'The checkpoint' }] }, ['MODEL', 'CLIP', 'VAE']),
    LoraLoader: node({ model: ['MODEL'], clip: ['CLIP'], lora_name: [loras], strength_model: FLOAT(1, -100), strength_clip: FLOAT(1, -100) }, ['MODEL', 'CLIP']),
    VAELoader: node({ vae_name: [vaes] }, ['VAE']),
    CLIPTextEncode: node({ text: STRING('', true), clip: ['CLIP'] }, ['CONDITIONING']),
    EmptyLatentImage: node({ width: INT(512, 16, 16384), height: INT(512, 16, 16384), batch_size: INT(1, 1, 4096) }, ['LATENT']),
    KSampler: node({ model: ['MODEL'], seed: INT(0), steps: INT(20, 1, 10000), cfg: FLOAT(8), sampler_name: [SAMPLERS], scheduler: [SCHEDULERS], positive: ['CONDITIONING'], negative: ['CONDITIONING'], latent_image: ['LATENT'], denoise: FLOAT(1, 0, 1) }, ['LATENT']),
    VAEDecode: node({ samples: ['LATENT'], vae: ['VAE'] }, ['IMAGE']),
    VAEEncode: node({ pixels: ['IMAGE'], vae: ['VAE'] }, ['LATENT']),
    SaveImage: node({ images: ['IMAGE'], filename_prefix: STRING('ComfyUI') }, [], { output_node: true }),
    PreviewImage: node({ images: ['IMAGE'] }, [], { output_node: true }),
    LoadImage: node({ image: [['example.png'], { image_upload: true }] }, ['IMAGE', 'MASK']),
    ImageScaleBy: node({ image: ['IMAGE'], upscale_method: [UPSCALE_METHODS], scale_by: FLOAT(1, 0.01, 8) }, ['IMAGE']),
    CLIPSetLastLayer: node({ clip: ['CLIP'], stop_at_clip_layer: INT(-1, -24, -1) }, ['CLIP']),
  };
  if (o.imageScale !== false) n.ImageScale = node({ image: ['IMAGE'], upscale_method: [UPSCALE_METHODS], width: INT(512, 0, 16384), height: INT(512, 0, 16384), crop: [['disabled', 'center']] }, ['IMAGE']);
  if (o.upscalers !== false) {
    n.UpscaleModelLoader = node({ model_name: [o.upscalers || ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth']] }, ['UPSCALE_MODEL']);
    n.ImageUpscaleWithModel = node({ upscale_model: ['UPSCALE_MODEL'], image: ['IMAGE'] }, ['IMAGE']);
  }
  if (o.ipadapter) { // cubiq's ComfyUI_IPAdapter_plus
    n.IPAdapterUnifiedLoader = node({ model: ['MODEL'], preset: [['LIGHT - SD1.5 only (low strength)', 'STANDARD (medium strength)', 'VIT-G (medium strength)', 'PLUS (high strength)', 'PLUS FACE (portraits)', 'FULL FACE - SD1.5 only (portraits stronger)']] }, ['MODEL', 'IPADAPTER'], { optional: { ipadapter: ['IPADAPTER'] } });
    n.IPAdapter = node({ model: ['MODEL'], ipadapter: ['IPADAPTER'], image: ['IMAGE'], weight: FLOAT(1, -1, 3), start_at: FLOAT(0, 0, 1), end_at: FLOAT(1, 0, 1), weight_type: [['standard', 'prompt is more important', 'style transfer']] }, ['MODEL'], { optional: { attn_mask: ['MASK'] } });
    n.IPAdapterAdvanced = node({ model: ['MODEL'], ipadapter: ['IPADAPTER'], image: ['IMAGE'], weight: FLOAT(1, -1, 5), weight_type: [['linear', 'ease in', 'ease out']], combine_embeds: [['concat', 'add']], start_at: FLOAT(0, 0, 1), end_at: FLOAT(1, 0, 1), embeds_scaling: [['V only', 'K+V']] }, ['MODEL']);
    n.IPAdapterModelLoader = node({ ipadapter_file: [o.ipadapterModels === false ? [] : ['ip-adapter-plus-face_sd15.safetensors', 'ip-adapter-plus_sdxl_vit-h.safetensors']] }, ['IPADAPTER']);
    n.CLIPVisionLoader = node({ clip_name: [o.ipadapterModels === false ? [] : ['CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors']] }, ['CLIP_VISION']);
    n.CLIPVisionEncode = node({ clip_vision: ['CLIP_VISION'], image: ['IMAGE'], crop: [['center', 'none']] }, ['CLIP_VISION_OUTPUT']);
  }
  if (o.wan) {
    const unets = o.wan === 'wan22' ? ['wan2.2_ti2v_5B_fp16.safetensors'] : ['wan2.1_i2v_480p_14B_fp8_e4m3fn.safetensors'];
    n.UNETLoader = node({ unet_name: [unets], weight_dtype: [['default', 'fp8_e4m3fn', 'fp8_e5m2']] }, ['MODEL']);
    n.CLIPLoader = node({ clip_name: [['umt5_xxl_fp8_e4m3fn_scaled.safetensors']], type: [['stable_diffusion', 'sd3', 'wan', 'hunyuan_video']] }, ['CLIP'], { optional: { device: [['default', 'cpu']] } });
    n.VAELoader = node({ vae_name: [[...vaes, 'wan2.2_vae.safetensors', 'wan_2.1_vae.safetensors']] }, ['VAE']);
    n.ModelSamplingSD3 = node({ model: ['MODEL'], shift: FLOAT(3, 0, 100) }, ['MODEL']);
    n.Wan22ImageToVideoLatent = node({ vae: ['VAE'], width: INT(1280, 32, 16384), height: INT(704, 32, 16384), length: INT(49, 1, 16384), batch_size: INT(1, 1, 4096) }, ['LATENT'], { optional: { start_image: ['IMAGE'] } });
    if (o.wan === 'wan21') { delete n.Wan22ImageToVideoLatent; n.CLIPVisionLoader = n.CLIPVisionLoader || node({ clip_name: [['clip_vision_h.safetensors']] }, ['CLIP_VISION']); n.CLIPVisionEncode = n.CLIPVisionEncode || node({ clip_vision: ['CLIP_VISION'], image: ['IMAGE'], crop: [['center', 'none']] }, ['CLIP_VISION_OUTPUT']); }
    n.WanImageToVideo = node({ positive: ['CONDITIONING'], negative: ['CONDITIONING'], vae: ['VAE'], width: INT(832, 16, 16384), height: INT(480, 16, 16384), length: INT(81, 1, 16384), batch_size: INT(1, 1, 4096) }, ['CONDITIONING', 'CONDITIONING', 'LATENT'], { optional: { clip_vision_output: ['CLIP_VISION_OUTPUT'], start_image: ['IMAGE'] } });
    n.SaveWEBM = node({ images: ['IMAGE'], filename_prefix: STRING('ComfyUI'), codec: [['vp9', 'av1']], fps: FLOAT(24, 0.01, 1000), crf: FLOAT(32, 0, 63) }, [], { output_node: true });
    if (o.saveVideo !== false) {
      n.CreateVideo = node({ images: ['IMAGE'], fps: FLOAT(30, 1, 120) }, ['VIDEO'], { optional: { audio: ['AUDIO'] } });
      n.SaveVideo = node({ video: ['VIDEO'], filename_prefix: STRING('video/ComfyUI'), format: [['auto', 'mp4']], codec: [['auto', 'h264']] }, [], { output_node: true });
    }
  }
  return n;
}

function checkGraph(g, info, uploads) {
  const errs = {};
  const err = (id, cls, type, message, details) => { (errs[id] = errs[id] || { class_type: cls, errors: [], dependent_outputs: [] }).errors.push({ type, message, details }); };
  for (const [id, n] of Object.entries(g)) {
    const spec = info[n.class_type];
    if (!spec) return { invalid: { type: 'invalid_prompt', message: `Cannot execute because node ${n.class_type} does not exist.`, details: `Node ID '#${id}'` } };
    const all = Object.assign({}, spec.input.optional, spec.input.required);
    for (const k of Object.keys(spec.input.required)) if (n.inputs[k] === undefined) err(id, n.class_type, 'required_input_missing', 'Required input is missing', k);
    for (const [k, v] of Object.entries(n.inputs)) {
      const sp = all[k]; if (!sp) continue;
      if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && Number.isInteger(v[1])) {
        const src = g[v[0]];
        if (!src) { err(id, n.class_type, 'invalid_link', 'Linked node missing', `${k} -> ${v[0]}`); continue; }
        const out = (info[src.class_type] && info[src.class_type].output) || [];
        if (out[v[1]] === undefined) err(id, n.class_type, 'invalid_link', 'Bad output index', `${k}`);
        else if (!Array.isArray(sp[0]) && out[v[1]] !== sp[0] && out[v[1]] !== '*') err(id, n.class_type, 'return_type_mismatch', 'Return type mismatch between linked nodes', `${k}, received_type(${out[v[1]]}) mismatch input_type(${sp[0]})`);
      } else if (Array.isArray(sp[0])) {
        if (sp[1] && sp[1].image_upload) { if (!sp[0].includes(v) && !uploads.includes(v)) err(id, n.class_type, 'custom_validation_failed', 'Invalid image file', `image - Invalid image file: ${v}`); }
        else if (!sp[0].includes(v)) err(id, n.class_type, 'value_not_in_list', 'Value not in list', `${k}: '${v}' not in ${JSON.stringify(sp[0]).slice(0, 200)}`);
      }
    }
  }
  if (!Object.values(g).some((n) => info[n.class_type] && info[n.class_type].output_node)) return { invalid: { type: 'prompt_no_outputs', message: 'Prompt has no outputs', details: '' } };
  return Object.keys(errs).length ? { node_errors: errs } : null;
}

function readBody(req) { return new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); }); }
function send(res, code, body, type) { res.writeHead(code, { 'Content-Type': type || (Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json') }); res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body)); }

let MP4 = null;
function realMp4() {
  if (MP4) return MP4;
  const ff = ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', process.env.AUTOINJECTOR_FFMPEG].filter(Boolean).find((p) => fs.existsSync(p));
  if (ff) {
    const f = path.join(fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fcy-')), 'clip.mp4');
    spawnSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=240x416:r=24:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f]);
    if (fs.existsSync(f)) MP4 = fs.readFileSync(f);
  }
  if (!MP4) MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom', 'latin1'), Buffer.alloc(16)]);
  return MP4;
}
function png(w, h, seed) { const rgb = Buffer.alloc(w * h * 3); for (let i = 0; i < w * h; i++) { rgb[i * 3] = (40 + seed * 30) % 255; rgb[i * 3 + 1] = (i % w) * 2 % 255; rgb[i * 3 + 2] = 90; } return encodePng(rgb, w, h); }

async function fakeComfyYt(opts = {}) {
  const info = objectInfo(opts);
  const state = { graphs: [], uploads: [], views: [], interrupts: 0, rejected: [] };
  const prompts = {};
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const raw = req.method === 'POST' ? await readBody(req) : null;
    if (u.pathname === '/system_stats') return send(res, 200, { system: { comfyui_version: '0.3.60' }, devices: [{ name: 'cuda:0 Fake GPU' }] });
    if (u.pathname === '/object_info') return send(res, 200, info);
    if (u.pathname.startsWith('/object_info/')) { const nm = decodeURIComponent(u.pathname.slice(13)); return send(res, 200, info[nm] ? { [nm]: info[nm] } : {}); }
    if (u.pathname === '/upload/image' && req.method === 'POST') {
      const m = raw.toString('latin1').match(/filename="([^"]+)"/);
      const name = m ? m[1] : 'upload.png';
      state.uploads.push(name);
      return send(res, 200, { name, subfolder: '', type: 'input' });
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      let body = {}; try { body = JSON.parse(raw.toString('utf8')); } catch (_) {}
      const g = body.prompt || {};
      const bad = checkGraph(g, info, state.uploads);
      if (bad) { state.rejected.push(bad); return send(res, 400, bad.invalid ? { error: bad.invalid, node_errors: {} } : { error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation', details: '' }, node_errors: bad.node_errors }); }
      const id = `p${state.graphs.length + 1}`;
      state.graphs.push(g);
      prompts[id] = { g, polls: 0 };
      return send(res, 200, { prompt_id: id, number: state.graphs.length, node_errors: {} });
    }
    if (u.pathname.startsWith('/history/')) {
      const id = decodeURIComponent(u.pathname.slice(9)); const p = prompts[id];
      if (!p) return send(res, 200, {});
      if (++p.polls < 2) return send(res, 200, {});
      if (opts.failWith) return send(res, 200, { [id]: { outputs: {}, status: { status_str: 'error', completed: false, messages: [['execution_error', { node_type: 'KSampler', exception_message: opts.failWith }]] } } });
      const outputs = {};
      for (const [nid, n] of Object.entries(p.g)) {
        if (n.class_type === 'SaveImage') outputs[nid] = { images: [{ filename: `${id}_00001_.png`, subfolder: 'AutoInjector', type: 'output' }] };
        if (n.class_type === 'PreviewImage') outputs[nid] = { images: [{ filename: `${id}_preview.png`, subfolder: '', type: 'temp' }] };
        if (n.class_type === 'SaveVideo') outputs[nid] = { images: [{ filename: `${id}_00001_.mp4`, subfolder: 'AutoInjector', type: 'output' }], animated: [true] };
        if (n.class_type === 'SaveWEBM') outputs[nid] = { images: [{ filename: `${id}_00001_.webm`, subfolder: 'AutoInjector', type: 'output' }], animated: [true] };
      }
      return send(res, 200, { [id]: { prompt: [], outputs, status: { status_str: 'success', completed: true, messages: [] } } });
    }
    if (u.pathname === '/view') {
      const f = u.searchParams.get('filename') || ''; state.views.push(f);
      if (/\.(mp4|webm)$/.test(f)) return send(res, 200, realMp4(), 'video/mp4');
      return send(res, 200, png(72, 128, state.views.length), 'image/png');
    }
    if (u.pathname === '/interrupt' || u.pathname === '/queue') { state.interrupts++; return send(res, 200, {}); }
    return send(res, 404, { error: 'not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return { base: `http://127.0.0.1:${port}`, port, info, state, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { fakeComfyYt, objectInfo, checkGraph };
