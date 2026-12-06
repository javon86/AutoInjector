'use strict';
/*
 * av-sheets-ui.js — the 🧑‍🎨 Avatars tab's 🗂 Sheets & tools view (av-studio.js mounts it: view(el, avatar, kit) and
 * figureTools(render, kit) on every gallery picture). Talks only to window.api.av (av-sheets-main.js in main):
 *   🧾 model sheet (PNG + PDF) · 🙂 expression sheet (3×3) · 👗 lookbook · 📸 photo shoot queue (outfits × places ×
 *   poses, while the PC is idle; progress strip, ⏹ stop, ▶ resume, the best picks) · 👶🧓 life stages · 👥 group
 *   scenes · 🧹 clean-up (✂ cut-out, ⬆ upscale, 🔲 crop to 1:1 / 9:16 / 16:9 on every gallery picture)
 * What the user picked is kept while the view redraws (live job events redraw it). All text goes in as textContent.
 */
(function () {
  const api = (window.api && window.api.av) || null;
  const STEPS = { composing: '🗂 Putting the sheet together…', cutting: '✂ Cutting out…', upscaling: '⬆ Upscaling…' };
  const SET_LABEL = { sheet: '🧾 Model sheet', 'expression-sheet': '🙂 Expression sheet', 'lookbook-sheet': '👗 Lookbook', expressions: '🙂 Expression', lookbook: '👗 Lookbook', turnaround: '🔄 Turnaround', shoot: '📸 Shoot', 'shoot-best': '📸 ⭐ Shoot pick', stage: '👶🧓 Stage', group: '👥 Group', 'group-part': '👥 Group part', cutout: '✂ Cut-out', upscale: '⬆ Upscaled', crop: '🔲 Crop' };
  const SHOOT_STATE = { waiting: '⏳ waiting', running: '📸 shooting', stopped: '⏹ stopped', done: '✅ done', failed: '⚠ failed' };
  const POSE_IDEAS = ['standing, relaxed', 'sitting on a chair', 'walking towards the camera', 'arms crossed', 'looking over the shoulder'];
  const form = {}; // what the user ticked / typed, per avatar, kept across redraws
  const tools = { at: 0, id: null, data: null };
  let listening = false; let kitNow = null; let elNow = null;

  async function call(fn, ...args) {
    if (!api || typeof api[fn] !== 'function') return { ok: false, error: 'NO_API', message: 'This part of the app is not available (restart AutoInjector).' };
    try { return (await api[fn](...args)) || { ok: false }; } catch (e) { return { ok: false, error: 'ERROR', message: String((e && e.message) || e) }; }
  }
  const F = (id) => (form[id] = form[id] || { sheet: { fill: true }, exp: { picked: null, fresh: false }, look: {}, shoot: { outfits: [], places: [], poses: [], tries: '2', idle: true, minutes: '10' }, stages: { picked: ['child', 'teen', 'adult', 'elder'], ages: {}, face: false, render: false }, group: { ids: [], scene: '', place: '', mode: 'auto' } });
  async function toolsFor(a, fresh) {
    if (!fresh && tools.data && tools.id === a.id && Date.now() - tools.at < 30000) return tools.data;
    const r = await call('tools', { id: a.id });
    if (r.ok) Object.assign(tools, { at: Date.now(), id: a.id, data: r });
    return r;
  }
  function started(k, r, okText, type) {
    if (!k.say(r, okText).ok) return;
    if (r.job) { k.st.running[r.job] = { step: 'starting', id: r.id || (k.st.current && k.st.current.id), type }; k.renderStatus(); }
    if (r.avatar) { k.st.current = r.avatar; k.renderView(); }
  }
  const latestOf = (a, set) => (a.renders || []).filter((r) => r.set === set).slice(-1)[0] || null;
  const byId = (a, id) => (a.renders || []).find((r) => r.id === id) || null;
  function check(k, id, label, checked, onchange, extra) { return k.h('label', { style: 'display:inline-flex;gap:4px;align-items:center;margin:2px 10px 2px 0;font-size:12px;' }, k.h('input', Object.assign({ type: 'checkbox', id, checked, onchange: (e) => onchange(e.target.checked) }, extra || {})), label); }
  function thumb(k, a, r, title) {
    if (!r) return null;
    const pdf = r.set === 'sheet' || r.set === 'lookbook-sheet';
    return k.h('figure', { class: 'av-sheet-thumb', 'data-render': r.id, style: 'margin:8px 0 0;max-width:420px;' },
      k.h('img', { src: r.url, alt: title, style: 'width:100%;border-radius:6px;' }),
      k.h('figcaption', { style: 'font-size:12px;' }, `${title} · ${k.when(r.at)}`, k.h('div', { class: 'sd-row' },
        k.btn('📂 Open', () => openFile(k, r, false), { class: 'av-open-png' }), pdf ? k.btn('📄 Open the PDF', () => openFile(k, r, true), { class: 'av-open-pdf' }) : null)));
  }
  async function openFile(k, r, pdf) { const x = await call('openFile', { id: k.st.current.id, render_id: r.id, pdf }); if (!x.ok) k.say(x); }

  // ------------------------------------------------------------ the view
  async function view(el, a, k) {
    kitNow = k; elNow = el;
    listen();
    const f = F(a.id);
    const intro = k.card(null, k.h('p', { style: 'font-size:12.5px;opacity:.85;margin:0;' }, `Sheets, a photo shoot, life stages, group pictures and clean-up for ${a.name}. Every picture is made the usual way — the same face, checked.`), k.h('p', { id: 'av-tools-caps', style: 'font-size:12px;opacity:.75;margin:4px 0 0;' }, 'Checking what this PC can do…'));
    el.append(intro);
    const busy = (kind) => (a.busy || []).includes(kind);
    const wardrobe = a.wardrobe || [];

    // 🧾 model sheet
    const outfitSel = k.h('select', { id: 'av-sheet-outfit', 'aria-label': 'Outfit for the turnaround', onchange: (e) => { f.sheet.outfit = e.target.value; } }, k.h('option', { value: '' }, '(their usual clothes)'), k.options(wardrobe.map((w) => [w.id, w.name]), f.sheet.outfit));
    el.append(k.card('🧾 Model sheet',
      k.h('p', { style: 'font-size:12px;opacity:.8;margin:0 0 6px;' }, 'One printable sheet: the main face, turnaround views, expressions, outfits, the colour palette from the reference pictures, height & build and the key facts — PNG and PDF.'),
      check(k, 'av-sheet-fill', 'Make the missing turnaround views and a few expressions first', f.sheet.fill !== false, (v) => { f.sheet.fill = v; }),
      k.h('div', { class: 'sd-row' }, outfitSel, k.btn(busy('sheet') ? '⏳ Making…' : '🧾 Make the model sheet', () => modelSheet(k, a), { id: 'btn-av-sheet', class: 'primary sd-fixed', disabled: busy('sheet') })),
      thumb(k, a, latestOf(a, 'sheet'), 'The latest model sheet')));

    // 🙂 expression sheet
    const t = tools.id === a.id && tools.data ? tools.data : null;
    const expList = (t && t.expressions) || ['neutral', 'happy', 'sad', 'angry', 'surprised', 'afraid', 'disgusted', 'thoughtful', 'laughing'];
    if (!f.exp.picked) f.exp.picked = expList.slice();
    el.append(k.card('🙂 Expression sheet (3 × 3)',
      k.h('div', { id: 'av-exp-list' }, expList.map((e) => check(k, `av-exp-${e}`, e, f.exp.picked.includes(e), (v) => { f.exp.picked = v ? [...new Set([...f.exp.picked, e])] : f.exp.picked.filter((x) => x !== e); }, { 'data-expression': e }))),
      check(k, 'av-exp-fresh', 'Make every face new (else faces made before are used again)', !!f.exp.fresh, (v) => { f.exp.fresh = v; }),
      k.h('div', { class: 'sd-row' }, k.btn(busy('expressions') ? '⏳ Making…' : '🙂 Make the expression sheet', () => expressions(k, a), { id: 'btn-av-expressions', class: 'primary sd-fixed', disabled: busy('expressions') })),
      thumb(k, a, latestOf(a, 'expression-sheet'), 'The latest expression sheet')));

    // 👗 lookbook
    el.append(k.card('👗 Outfit lookbook',
      wardrobe.length ? k.h('div', { id: 'av-look-outfits' }, wardrobe.map((w) => check(k, `av-lb-${w.id}`, w.name, !(f.look.skip || []).includes(w.id), (v) => { f.look.skip = v ? (f.look.skip || []).filter((x) => x !== w.id) : [...(f.look.skip || []), w.id]; }))) : k.h('p', { style: 'opacity:.7;font-size:12px;' }, 'No saved outfits yet — add some on 👗 Outfits, poses, places.'),
      k.h('div', { class: 'sd-row' }, k.h('input', { type: 'text', id: 'av-lb-place', value: f.look.place || '', placeholder: 'Place (optional — a plain studio by default)', oninput: (e) => { f.look.place = e.target.value; } }),
        k.btn(busy('lookbook') ? '⏳ Making…' : '👗 Make the lookbook', () => lookbook(k, a), { id: 'btn-av-lookbook', class: 'primary sd-fixed', disabled: busy('lookbook') || !wardrobe.length })),
      thumb(k, a, latestOf(a, 'lookbook-sheet'), 'The latest lookbook')));

    // 📸 photo shoot
    el.append(shootCard(k, a, f));
    // 👶🧓 life stages
    el.append(stagesCard(k, a, f));
    // 👥 group scenes
    el.append(groupCard(k, a, f));
    // 🧹 clean-up
    el.append(k.card('🧹 Clean-up tools', k.h('p', { style: 'font-size:12px;opacity:.8;margin:0;' }, 'On every picture in 🖼 Look & gallery: ✂ cut out (see-through PNG), ⬆ upscale ×2, 🔲 crop to Square (avatar picture), Tall 9:16 (phone wallpaper) or Wide 16:9 (thumbnail). The original always stays.'), k.h('div', { id: 'av-clean-caps', style: 'font-size:12px;margin-top:4px;' })));

    // what this PC can do (filled in when it answers)
    const c = await toolsFor(a);
    if (elNow !== el) return;
    paintCaps(k, c, a);
    loadShoots(k, a);
  }
  function paintCaps(k, c, a) {
    const caps = document.getElementById('av-tools-caps'); const cl = document.getElementById('av-clean-caps'); const gr = document.getElementById('av-group-caps');
    if (!c || !c.ok) { if (caps) caps.textContent = (c && c.message) || 'Could not check what this PC can do.'; return; }
    if (caps) caps.textContent = [c.draw ? '🗂 Sheets: ready' : '🗂 Sheets need the app window', c.pdf ? 'PDF: ready' : null, c.palette ? 'palette: ready' : 'palette: not here'].filter(Boolean).join(' · ');
    if (cl) {
      cl.textContent = '';
      const cu = c.clean.cutout;
      cl.append(k.h('div', { id: 'av-cutout-how' }, cu.available ? `✂ Cut-out: ${cu.label}` : `✂ Cut-out: not installed — ${cu.why}`));
      if (!cu.available) for (const x of cu.install || []) cl.append(k.h('div', { class: 'av-install', style: 'opacity:.8;' }, `• ${x.what}: ${x.install}`));
      cl.append(k.h('div', {}, c.clean.upscale.available ? '⬆ Upscale: ready (🎨 Images upscaler)' : `⬆ Upscale: ${c.clean.upscale.why}`));
      cl.append(k.h('div', {}, c.clean.crop.available ? `🔲 Crop: ${c.clean.crops.map((x) => `${x.aspect} ${x.width}×${x.height}`).join(' · ')}` : `🔲 Crop: ${c.clean.crop.why}`));
    }
    if (gr) gr.textContent = c.group.regional.ok ? '✅ One real scene is possible here (a face route per person).' : `One real scene: not here (${c.group.regional.why || 'pick the avatars'}) — the pictures are made one by one and put side by side, and the picture says it is a composite.`;
    void a;
  }

  // ------------------------------------------------------------ 📸 photo shoot
  function shootCard(k, a, f) {
    const s = f.shoot;
    const group = (title, key, items) => k.h('div', { style: 'flex:1 1 0;min-width:150px;' }, k.h('span', { class: 'sd-l', style: 'display:block;' }, title),
      items.length ? items.map(([v, l]) => check(k, `av-shoot-${key}-${String(v).replace(/[^\w-]/g, '_').slice(0, 40)}`, l, s[key].includes(v), (on) => { s[key] = on ? [...new Set([...s[key], v])] : s[key].filter((x) => x !== v); }, { 'data-value': v })) : k.h('p', { style: 'opacity:.6;font-size:12px;margin:2px 0;' }, 'None saved.'));
    const tries = k.h('select', { id: 'av-shoot-tries', 'aria-label': 'Tries per picture', onchange: (e) => { s.tries = e.target.value; } }, k.options([['1', '1 try each'], ['2', '2 tries, keep the best'], ['3', '3 tries, keep the best'], ['4', '4 tries, keep the best']], s.tries));
    const minutes = k.h('input', { type: 'number', id: 'av-shoot-minutes', min: '1', max: '240', value: s.minutes, style: 'width:64px;', 'aria-label': 'Idle minutes', oninput: (e) => { s.minutes = e.target.value; } });
    return k.card('📸 Photo shoot (a batch)',
      k.h('p', { style: 'font-size:12px;opacity:.8;margin:0 0 6px;' }, 'Pick outfits × places × poses: every combination is made (a few tries each, the best by same-person score is ⭐ the pick), one at a time while the PC is idle — the YouTube scheduler\'s rule. It carries on after a restart.'),
      k.h('div', { class: 'sd-row', style: 'align-items:flex-start;flex-wrap:wrap;' },
        group('👗 Outfits', 'outfits', (a.wardrobe || []).map((w) => [w.id, w.name])),
        group('🏞 Places', 'places', (a.places || []).map((w) => [w.id, w.name])),
        group('🧍 Poses', 'poses', [...(a.poses || []).map((w) => [w.id, w.name]), ...POSE_IDEAS.map((p) => [p, p])])),
      k.h('div', { class: 'sd-row', style: 'margin-top:6px;' }, tries, check(k, 'av-shoot-idle', 'Only while the PC is idle for', s.idle, (v) => { s.idle = v; }), minutes, k.h('span', { style: 'font-size:12px;' }, 'min'),
        k.btn('📸 Queue the shoot', () => shootStart(k, a), { id: 'btn-av-shoot-start', class: 'primary sd-fixed' })),
      k.h('div', { id: 'av-shoots', style: 'margin-top:8px;' }, k.h('p', { style: 'opacity:.6;font-size:12px;' }, 'Loading the shoots…')));
  }
  async function shootStart(k, a) {
    const s = F(a.id).shoot;
    const r = await call('shootStart', { id: a.id, outfits: s.outfits, places: s.places, poses: s.poses, tries: Number(s.tries) || 2, idle_only: !!s.idle, idle_minutes: Number(s.minutes) || 10 });
    if (k.say(r).ok) loadShoots(k, a);
  }
  async function loadShoots(k, a) {
    const box = document.getElementById('av-shoots'); if (!box) return;
    const r = await call('shootStatus', { id: a.id });
    if (!document.getElementById('av-shoots') || !k.st.current || k.st.current.id !== a.id) return;
    box.textContent = '';
    if (!r.ok) { box.append(k.h('p', {}, r.message || 'Could not read the shoots.')); return; }
    if (!(r.shoots || []).length) { box.append(k.h('p', { style: 'opacity:.6;font-size:12px;' }, 'No shoots yet.')); return; }
    for (const s of r.shoots) {
      const pct = s.total ? Math.round(((s.done + s.failed) / s.total) * 100) : 0;
      const state = `${SHOOT_STATE[s.state] || s.state}${s.waiting === 'idle' ? ' — for the PC to be idle' : ''}${s.reason && s.reason !== 'stopped' ? ` — ${s.reason_text || s.reason}` : ''}`;
      const picks = (s.items || []).filter((it) => it.best).map((it) => { const r2 = byId(a, it.best); return r2 ? k.h('img', { src: r2.url, alt: [it.outfit, it.place, it.pose].filter(Boolean).join(' · '), title: [it.outfit, it.place, it.pose].filter(Boolean).join(' · '), style: 'width:64px;height:86px;object-fit:cover;border-radius:4px;' }) : null; }).filter(Boolean);
      box.append(k.h('div', { class: 'av-shoot', 'data-shoot': s.shoot_id, style: 'border:1px solid #333;border-radius:6px;padding:6px;margin-bottom:6px;' },
        k.h('div', { class: 'sd-row' }, k.h('b', {}, s.name), k.h('span', { class: 'av-shoot-state', style: 'font-size:12px;' }, state), k.h('span', { style: 'flex:1 1 auto;' }),
          s.state === 'waiting' || s.state === 'running' ? k.btn('⏹ Stop', async () => { const x = await call('shootStop', { shoot_id: s.shoot_id }); if (k.say(x).ok) loadShoots(k, a); }, { class: 'av-shoot-stop' }) : null,
          s.state === 'stopped' || (s.state === 'done' && s.failed) ? k.btn('▶ Resume', async () => { const x = await call('shootResume', { shoot_id: s.shoot_id, retry_failed: true }); if (k.say(x).ok) loadShoots(k, a); }, { class: 'av-shoot-resume' }) : null,
          s.state !== 'running' && s.state !== 'waiting' ? k.btn('✕', async () => { const x = await call('shootStop', { shoot_id: s.shoot_id, remove: true }); if (k.say(x).ok) loadShoots(k, a); }, { 'aria-label': 'Take this shoot off the list (its pictures stay)', class: 'av-shoot-remove' }) : null),
        k.h('div', { class: 'av-progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(s.total), 'aria-valuenow': String(s.done + s.failed), style: 'height:6px;background:#2a2a33;border-radius:3px;overflow:hidden;margin:4px 0;' }, k.h('div', { style: `height:100%;width:${pct}%;background:#7a6cd0;` })),
        k.h('div', { style: 'font-size:12px;opacity:.8;' }, `${s.done} of ${s.total} done${s.failed ? ` · ${s.failed} could not be made` : ''} · ${s.made} picture${s.made === 1 ? '' : 's'} · ${s.tries} tr${s.tries === 1 ? 'y' : 'ies'} each${s.idle_only ? ` · while idle ${s.idle_minutes} min` : ''}`),
        picks.length ? k.h('div', { class: 'av-shoot-picks', style: 'display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;' }, picks) : null));
    }
  }

  // ------------------------------------------------------------ 👶🧓 life stages
  function stagesCard(k, a, f) {
    if (a.stage && a.stage.of) {
      const orig = (k.st.avatars || []).find((x) => x.id === a.stage.of);
      return k.card('👶🧓 Life stages', k.h('p', { id: 'av-stage-of' }, `This is ${a.name}: the ${String(a.stage.label || '').toLowerCase()} stage (about ${a.stage.age}) of ${orig ? orig.name : 'another avatar'}.`),
        orig ? k.btn(`Open ${orig.name}`, () => k.open(orig.id), { id: 'btn-av-stage-original' }) : null);
    }
    const s = f.stages;
    const t = tools.id === a.id && tools.data ? tools.data : null;
    const list = (t && t.stages) || [{ key: 'child', label: 'Child', age: 8 }, { key: 'teen', label: 'Teen', age: 15 }, { key: 'adult', label: 'Adult', age: 30 }, { key: 'elder', label: 'Elder', age: 75 }];
    const rows = list.map((x) => k.h('span', { style: 'display:inline-flex;align-items:center;gap:2px;margin-right:10px;' },
      check(k, `av-stage-${x.key}`, x.label, s.picked.includes(x.key), (v) => { s.picked = v ? [...new Set([...s.picked, x.key])] : s.picked.filter((y) => y !== x.key); }),
      k.h('input', { type: 'number', id: `av-stage-age-${x.key}`, min: '1', max: '110', value: s.ages[x.key] || '', placeholder: String(x.age), style: 'width:56px;', 'aria-label': `${x.label} age`, oninput: (e) => { s.ages[x.key] = e.target.value; } })));
    const have = (a.stages || []).map((x) => k.h('li', {}, `${x.label} (about ${x.age}) `, k.btn('Open', () => k.open(x.id), { class: 'av-stage-open' })));
    return k.card('👶🧓 Life stages',
      k.h('p', { style: 'font-size:12px;opacity:.8;margin:0 0 6px;' }, `The same person at other ages, each a linked avatar of its own: the 🔒 identity is kept and the age is changed honestly in the words. Useful for books with time jumps.`),
      k.h('div', {}, rows),
      check(k, 'av-stage-face', `Start from ${a.name}'s face picture (closest likeness — a face model may keep the grown-up look)`, !!s.face, (v) => { s.face = v; }),
      check(k, 'av-stage-render', 'Make a first portrait of each', !!s.render, (v) => { s.render = v; }),
      k.h('div', { class: 'sd-row' }, k.btn('👀 Preview the words', () => stages(k, a, true), { id: 'btn-av-stage-preview' }), k.btn((a.busy || []).includes('stages') ? '⏳ Making…' : '👶🧓 Make the stages', () => stages(k, a, false), { id: 'btn-av-stages', class: 'primary sd-fixed', disabled: (a.busy || []).includes('stages') })),
      k.h('div', { id: 'av-stage-preview' }),
      have.length ? k.h('ul', { id: 'av-stage-list' }, have) : null);
  }
  function stageReq(a) {
    const s = F(a.id).stages;
    return s.picked.map((key) => (s.ages[key] ? { key, age: Number(s.ages[key]) } : key));
  }
  async function stages(k, a, preview) {
    const s = F(a.id).stages;
    if (!s.picked.length) return k.notice('Tick at least one stage.', 'error');
    const req = { id: a.id, stages: stageReq(a) };
    if (preview) {
      const r = await call('lifeStages', Object.assign(req, { preview: true }));
      const box = document.getElementById('av-stage-preview'); if (!box) return;
      box.textContent = '';
      if (!r.ok) return k.say(r);
      for (const x of r.stages || []) box.append(k.h('div', { class: 'av-stage-words', style: 'font-size:12px;margin:4px 0;' }, k.h('b', {}, `${x.name}${x.exists ? ' (already made)' : ''}: `), x.identity_text));
      return;
    }
    started(k, await call('lifeStages', Object.assign(req, { face_ref: !!s.face, render: !!s.render })), 'Making the life stages — they show up on the left.', 'stages');
  }

  // ------------------------------------------------------------ 👥 group scenes
  function groupCard(k, a, f) {
    const g = f.group;
    const others = (k.st.avatars || []).filter((x) => x.id !== a.id);
    return k.card('👥 Group scene',
      k.h('p', { style: 'font-size:12px;opacity:.8;margin:0 0 6px;' }, `${a.name} with others in one picture.`),
      others.length ? k.h('div', { id: 'av-group-pick' }, others.map((x) => check(k, `av-group-${x.id}`, x.name, g.ids.includes(x.id), (v) => { g.ids = v ? [...new Set([...g.ids, x.id])].slice(0, 3) : g.ids.filter((y) => y !== x.id); }, { 'data-id': x.id }))) : k.h('p', { style: 'opacity:.6;font-size:12px;' }, 'Make another avatar first.'),
      k.h('input', { type: 'text', id: 'av-group-scene', value: g.scene, placeholder: 'What they do, e.g. sharing a laugh at a café table', oninput: (e) => { g.scene = e.target.value; } }),
      k.h('div', { class: 'sd-row' }, k.h('input', { type: 'text', id: 'av-group-place', value: g.place, placeholder: 'Where (optional)', oninput: (e) => { g.place = e.target.value; } }),
        k.h('select', { id: 'av-group-mode', 'aria-label': 'How', onchange: (e) => { g.mode = e.target.value; } }, k.options([['auto', 'One scene when possible, else side by side'], ['regional', 'One scene only'], ['composite', 'Side by side (composite)']], g.mode)),
        k.btn((a.busy || []).includes('group') ? '⏳ Making…' : '👥 Make the group picture', () => groupGo(k, a), { id: 'btn-av-group', class: 'primary sd-fixed', disabled: (a.busy || []).includes('group') || !others.length })),
      k.h('p', { id: 'av-group-caps', style: 'font-size:12px;opacity:.75;margin:4px 0 0;' }),
      thumb(k, a, latestOf(a, 'group'), 'The latest group picture'));
  }
  async function groupGo(k, a) {
    const g = F(a.id).group;
    if (!g.ids.length) return k.notice('Tick at least one other avatar.', 'error');
    started(k, await call('group', { ids: [a.id, ...g.ids], scene: g.scene, place: g.place, mode: g.mode }), 'Making the group picture — it shows up in the gallery.', 'group');
  }

  // ------------------------------------------------------------ the sheets
  async function modelSheet(k, a) { const f = F(a.id).sheet; started(k, await call('modelSheet', { id: a.id, fill: f.fill !== false, outfit: f.outfit || undefined }), 'Making the model sheet — it shows up here and in the gallery.', 'sheet'); }
  async function expressions(k, a) {
    const f = F(a.id).exp;
    if (!f.picked.length) return k.notice('Tick at least one expression.', 'error');
    started(k, await call('expressions', { id: a.id, expressions: f.picked.slice(0, 9), fresh: !!f.fresh }), 'Making the expression sheet — one face at a time.', 'expressions');
  }
  async function lookbook(k, a) { const f = F(a.id).look; const ids = (a.wardrobe || []).map((w) => w.id).filter((id) => !(f.skip || []).includes(id)); if (!ids.length) return k.notice('Tick at least one outfit.', 'error'); started(k, await call('lookbook', { id: a.id, outfits: ids, place: f.place || undefined }), 'Making the lookbook — one outfit at a time.', 'lookbook'); }

  // ------------------------------------------------------------ 🧹 on every gallery picture
  function figureTools(r, k) {
    if (!r || r.video_url) return null;
    const a = k.st.current;
    const crop = k.h('select', { class: 'av-crop', 'aria-label': 'Crop to', title: 'Crop to a shape (a new picture; the original stays)', onchange: async (e) => {
      const aspect = e.target.value; e.target.value = ''; if (!aspect) return;
      const x = await call('crop', { id: a.id, render_id: r.id, aspect }); if (k.say(x).ok) { k.st.current = x.avatar || k.st.current; k.renderView(); }
    } }, k.h('option', { value: '' }, '🔲 Crop…'), k.options([['1:1', 'Square 1:1 — avatar picture'], ['9:16', 'Tall 9:16 — phone wallpaper'], ['16:9', 'Wide 16:9 — thumbnail']]));
    const pdf = r.set === 'sheet' || r.set === 'lookbook-sheet';
    return k.h('span', { class: 'av-fig-tools', style: 'display:inline-flex;gap:4px;flex-wrap:wrap;' },
      r.set && SET_LABEL[r.set] ? k.h('span', { class: 'av-set', style: 'font-size:11px;opacity:.75;align-self:center;' }, SET_LABEL[r.set]) : null,
      k.btn('✂', async () => started(k, await call('cutout', { id: a.id, render_id: r.id }), 'Cutting out — the see-through picture shows up in the gallery.', 'cutout'), { class: 'av-cutout', title: 'Cut out: a see-through PNG of the person', 'aria-label': 'Cut out' }),
      k.btn('⬆', async () => started(k, await call('upscale', { id: a.id, render_id: r.id, factor: 2 }), 'Upscaling ×2 — the bigger picture shows up in the gallery.', 'upscale'), { class: 'av-upscale', title: 'Upscale ×2', 'aria-label': 'Upscale' }),
      crop, pdf ? k.btn('📄', () => openFile(k, r, true), { class: 'av-open-pdf', title: 'Open the PDF', 'aria-label': 'Open the PDF' }) : null);
  }

  // ------------------------------------------------------------ live: the shoot progress strip
  function listen() {
    if (listening || !api || typeof api.onEvent !== 'function') return;
    listening = true;
    api.onEvent((ev) => {
      if (!ev || ev.type !== 'shoot' || !kitNow) return;
      const k = kitNow; const cur = k.st.current;
      if (ev.message) k.notice(ev.message, ev.error ? 'error' : 'ok');
      if (cur && cur.id === ev.id && k.st.view === 'sheets') {
        // a finished picture: the avatar changed — read it again so the picks show
        call('get', cur.id).then((g) => { if (g.ok && k.st.current && k.st.current.id === cur.id) { k.st.current = g.avatar; loadShoots(k, g.avatar); } });
      }
    });
  }

  window.AvSheetsUI = { view, figureTools, STEPS, SET_LABEL };
})();
