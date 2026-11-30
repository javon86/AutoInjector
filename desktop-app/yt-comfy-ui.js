'use strict';
/*
 * yt-comfy-ui.js — the 📺 tab's part for 🧩 ComfyUI workflows (yt-comfy.js in main), inside 📡 Channels:
 *   "Pictures and clips made with: ComfyUI workflows (built for you) / the current way" and the 🧩 Workflows panel —
 *   each built workflow (what nodes, what models, its parameters, notes), ⟳ Rebuild, ⤓ Export the JSON (to drop
 *   into ComfyUI), ⤒ Import an edited one back, ↺ back to the built one, and per-workflow settings (sampler,
 *   scheduler, steps, CFG, denoise, upscale on / off).
 * window.ytComfyUi = { channelSection(channel, { say }) → { el, read() } }
 * Talks only to window.api.yt (workflows / workflowsRebuild / workflowSet / workflowExport). Names from files are
 * shown with textContent.
 */
(function () {
  const api = (window.api && window.api.yt) || null;
  async function call(fn, req) {
    if (!api || typeof api[fn] !== 'function') return { ok: false, error: 'NO_API', message: 'This part of the app is not available (restart AutoInjector).' };
    try { return (await api[fn](req)) || { ok: false }; } catch (e) { return { ok: false, error: 'ERROR', message: String((e && e.message) || e) }; }
  }
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v; else if (k === 'checked') e.checked = !!v; else if (k === 'selected') e.selected = !!v;
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return e;
  }
  const btn = (label, attrs, fn) => h('button', Object.assign({ type: 'button' }, attrs || {}, { onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } finally { b.disabled = false; } } }), label);
  const stem = (n) => String(n || '').replace(/\\/g, '/').split('/').pop();
  const FRIENDLY = { CheckpointLoaderSimple: 'Checkpoint', LoraLoader: 'LoRA', VAELoader: 'VAE', CLIPTextEncode: 'Prompt box', EmptyLatentImage: 'Size', KSampler: 'Sampler', VAEDecode: 'Decode', VAEEncode: 'Encode', SaveImage: 'Save picture', LoadImage: 'Load picture', ImageScale: 'Scale', ImageScaleBy: 'Scale by', UpscaleModelLoader: 'Upscale model', ImageUpscaleWithModel: 'Upscale', IPAdapterUnifiedLoader: 'IPAdapter loader', IPAdapter: 'IPAdapter (same face)', IPAdapterAdvanced: 'IPAdapter (same face)', UNETLoader: 'Video model', CLIPLoader: 'Text encoder', ModelSamplingSD3: 'Shift', Wan22ImageToVideoLatent: 'Wan 2.2 picture → video', WanImageToVideo: 'Wan 2.1 picture → video', CLIPVisionLoader: 'CLIP vision', CLIPVisionEncode: 'Look at picture', CreateVideo: 'Frames → video', SaveVideo: 'Save MP4', SaveWEBM: 'Save WEBM', SaveAnimatedWEBP: 'Save WEBP' };
  const VARIANT = { 'text-to-image': 'text → picture', ipadapter: 'IPAdapter keeps the face', img2img: 'starts from the reference picture (img2img)', 'seed-locked': 'same seed and look words', 'wan-2.2-5b': 'Wan 2.2 5B', 'wan-2.1-i2v': 'Wan 2.1 I2V', 'your-video-workflow': 'your saved video workflow', 'your edit': 'your edited copy' };

  function channelSection(ch, o = {}) {
    const c = ch || {};
    const say = o.say || (() => {});
    const cur = (c.comfy && c.comfy.use) || 'comfy';
    const useSel = h('select', { id: 'yt-comfy-use' }, h('option', { value: 'comfy', selected: cur === 'comfy' }, '🧩 ComfyUI workflows (built for you)'), h('option', { value: 'current', selected: cur === 'current' }, 'the current way (🎨 Images + 🎬 Video)'));
    const out = h('div', { id: 'yt-comfy-out' }, h('p', { class: 'yt-help' }, c.id ? 'Open this to see the workflows.' : 'Save the channel first — then its workflows are listed here.'));
    const box = h('details', { class: 'yt-wide', id: 'yt-x-comfy' }, h('summary', {}, `🧩 Workflows${cur === 'comfy' ? ' · ComfyUI' : ''}`),
      h('div', { class: 'yt-form' }, h('div', { class: 'yt-wide' }, h('label', { class: 'sd-l', for: 'yt-comfy-use' }, 'Pictures and clips made with'), useSel)),
      h('p', { class: 'yt-help' }, 'AutoInjector builds this channel\'s ComfyUI workflows (the little nodes) from what your ComfyUI has installed. When ComfyUI is not running, the pictures and clips are made the current way and the review shows a ⚠️ note — an episode never fails because of it.'),
      out);
    let loaded = false;
    let lastStatus = {};
    async function load() {
      if (!c.id) return;
      out.textContent = 'Loading…';
      const r = await call('workflows', { channel_id: c.id });
      render(r);
    }
    function overridesForm(w) {
      const ov = w.overrides || {};
      const I = (k, val, extra) => h('input', Object.assign({ type: 'text', id: `yt-comfy-${w.kind}-${k}`, value: val == null ? '' : val }, extra || {}));
      const f = { sampler: I('sampler', ov.sampler, { placeholder: (w.meta && w.meta.defaults && w.meta.defaults.sampler) || 'built-in' }), scheduler: I('scheduler', ov.scheduler, { placeholder: (w.meta && w.meta.defaults && w.meta.defaults.scheduler) || 'built-in' }),
        steps: I('steps', ov.steps, { type: 'number', min: '1', max: '150', placeholder: String((w.meta && w.meta.defaults && w.meta.defaults.steps) || '') }), cfg: I('cfg', ov.cfg, { type: 'number', min: '0', max: '30', step: '0.5', placeholder: String((w.meta && w.meta.defaults && w.meta.defaults.cfg) || '') }),
        denoise: I('denoise', ov.denoise, { type: 'number', min: '0.05', max: '1', step: '0.05', placeholder: 'only img2img' }), upscale: h('input', { type: 'checkbox', id: `yt-comfy-${w.kind}-upscale`, checked: !!w.upscale }) };
      const field = (label, input) => h('div', {}, h('label', { class: 'sd-l', for: input.id }, label), input);
      const num = (el) => (el.value === '' ? null : Number(el.value));
      return h('div', { class: 'yt-form' }, field('Sampler', f.sampler), field('Scheduler', f.scheduler), field('Steps', f.steps), field('CFG', f.cfg), w.kind === 'clip' ? null : field('Denoise', f.denoise),
        w.kind === 'clip' ? null : h('label', {}, f.upscale, ' Upscale (needs an upscale model)'),
        h('div', { class: 'sd-row yt-wide' }, btn('💾 Save these settings', { id: `btn-yt-comfy-${w.kind}-save` }, async () => {
          const overrides = { sampler: f.sampler.value.trim() || null, scheduler: f.scheduler.value.trim() || null, steps: num(f.steps), cfg: num(f.cfg), denoise: w.kind === 'clip' ? null : num(f.denoise) };
          if (w.kind !== 'clip') overrides.upscale = f.upscale.checked;
          const r = await call('workflowSet', { channel_id: c.id, kind: w.kind, overrides });
          say(r, r.ok ? r.message : null); if (r.ok) render(r);
        })));
    }
    function card(w) {
      const head = h('div', { class: 'sd-row' }, h('strong', {}, w.label), ' ', h('span', { class: 'yt-help' }, w.built ? `${w.edited ? '✏ your edited copy' : `built · ${VARIANT[w.variant] || w.variant || ''}`}${w.node_count ? ` · ${w.node_count} nodes` : ''}` : 'not built yet'));
      if (!w.built) return h('div', { class: 'sd-card', 'data-kind': w.kind }, head, h('p', { class: 'yt-help' }, w.note || ''), overridesForm(w));
      const nodes = h('p', { class: 'yt-help', 'data-role': 'nodes' }, (w.nodes || []).map((n) => `${FRIENDLY[n.type] || n.type}${n.count > 1 ? ` ×${n.count}` : ''}`).join(' → '));
      const m = w.models || {};
      const models = [m.checkpoint && `checkpoint ${stem(m.checkpoint)}`, (m.loras || []).length && `LoRAs ${(m.loras || []).map(stem).join(', ')}`, m.vae && `VAE ${stem(m.vae)}`, m.ipadapter && `IPAdapter ${m.ipadapter}`, m.upscaler && `upscaler ${stem(m.upscaler)}`, m.unet && `video model ${stem(m.unet)}`, m.clip_vision && `CLIP vision ${stem(m.clip_vision)}`].filter(Boolean);
      const file = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none', id: `yt-comfy-${w.kind}-file` });
      file.addEventListener('change', async () => {
        const f = file.files && file.files[0]; if (!f) return;
        const text = await f.text(); file.value = '';
        const r = await call('workflowSet', { channel_id: c.id, kind: w.kind, workflow: text });
        say(r, r.ok ? r.message : null); if (r.ok) render(r);
      });
      return h('div', { class: 'sd-card', 'data-kind': w.kind },
        head, nodes,
        h('p', { class: 'yt-help' }, models.length ? `Uses: ${models.join(' · ')}` : ''),
        h('p', { class: 'yt-help' }, `Set per scene: ${(w.params || []).join(', ')}`),
        (w.notes || []).length ? h('ul', { class: 'yt-checks' }, w.notes.map((n) => h('li', { 'data-tone': 'warning' }, `⚠ ${n}`))) : null,
        h('div', { class: 'sd-row' },
          btn('⤓ Export JSON', { id: `btn-yt-comfy-${w.kind}-export`, title: 'Save the graph as a file you can drag into ComfyUI' }, async () => { const r = await call('workflowExport', { channel_id: c.id, kind: w.kind, open: true }); say(r, r.ok ? `${r.message} (${r.path})` : null); }),
          btn('⤒ Import edited', { id: `btn-yt-comfy-${w.kind}-import`, title: 'An edited copy saved with ComfyUI\'s Workflow → Export (API)' }, async () => { file.click(); }), file,
          w.edited ? btn('↺ Use the built one', { id: `btn-yt-comfy-${w.kind}-reset` }, async () => { const r = await call('workflowSet', { channel_id: c.id, kind: w.kind, reset: true }); say(r, r.ok ? r.message : null); if (r.ok) render(r); }) : null),
        h('details', {}, h('summary', {}, 'Settings for this workflow'), overridesForm(w)));
    }
    function render(r) {
      out.textContent = '';
      if (!r || !r.ok) { out.append(h('p', { class: 'yt-help' }, (r && r.message) || 'The workflows could not be read.')); return; }
      const st = r.comfy || lastStatus; lastStatus = st;
      out.append(
        h('p', { class: 'yt-help', id: 'yt-comfy-status' }, st.up ? `✔ ComfyUI is running${st.ipadapter ? ' · IPAdapter ready' : ''}${st.upscale ? ' · upscale model' : ''}${st.video ? ' · Wan video' : ''}.` : `⚠ ${st.message || 'ComfyUI is not running'} — the workflows are built when it is.`),
        h('div', { class: 'sd-row' }, btn('⟳ Rebuild', { id: 'btn-yt-comfy-rebuild', title: 'Build every workflow again from what ComfyUI has now (after installing nodes or models) — edited copies are replaced' }, async () => {
          if ((r.workflows || []).some((w) => w.edited) && !confirm('Rebuild replaces your edited workflows with freshly built ones. Go on?')) return;
          out.prepend(h('p', { class: 'yt-help' }, 'Building from ComfyUI\'s nodes…'));
          const x = await call('workflowsRebuild', { channel_id: c.id });
          say(x, x.ok ? x.message : null);
          if (x.ok) render(x); else load();
        })),
        ...(r.workflows || []).map(card),
        h('details', {}, h('summary', {}, 'What to install in ComfyUI'), h('ul', {}, (r.install || []).map((i) => h('li', {}, h('strong', {}, `${i.what}: `), i.need)))));
    }
    box.addEventListener('toggle', () => { if (box.open && !loaded) { loaded = true; load(); } });
    return { el: box, read: () => ({ comfy: { use: useSel.value } }), reload: load };
  }
  window.ytComfyUi = { channelSection };
})();
