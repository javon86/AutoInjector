'use strict';
/*
 * st-studio.js — the 🎛️ Studio tab in the control panel (the engine is st-main.js / st-flow.js in main).
 *   left        ✨ Start: describe the idea once (+ an optional template, which AIs plan) → 🧠 Plan with the 3 AIs, or
 *               📋 start from the template; the projects below it (state, how far, what needs you)
 *   the project ▶ Run / Resume · ⏸ Pause · ⏹ Stop · 🧠 Plan again · 🗑 Remove; progress and time left; the AIs' other plan
 *   📋 Plan     title, logline, cast, and the stages (kind, what each waits for, ✋ ask me / ✅ go ahead, settings) — edit
 *               before it runs; what you type is yours and no AI overwrites it
 *   🗂 Board    the stages in columns: waiting · working · needs you · done · failed — ✔ Go ahead, 🔁 Retry, ⏭ Skip, and
 *               each stage's checkpoint (ask me / go ahead)
 *   ⏱ Timeline  the stages in run order with their time (made, or left)
 *   🖼 Assets   the project's library: characters, the book, pictures, clips, audio, cover, thumbnails, uploads — the
 *               stage that made each, where it is used, open it in its workshop tab or as a file
 * Talks only to window.api.st. Every text the user or an AI wrote is shown with textContent (never as HTML).
 * Other parts can add to it: window.stStudioHooks.push({ bar(el), view(el, project, name), event(ev) }) — e.g. 🩺 health.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const api = (window.api && window.api.st) || null;
  const panel = $('studio-tab');
  if (!panel) return;

  const STATE_LABEL = { waiting: '⏳ Waiting', ready: '⏳ Ready', running: '⚙ Working', needs_you: '✋ Needs you', done: '✅ Done', failed: '⚠ Failed', skipped: '⏭ Skipped' };
  const PROJECT_LABEL = { draft: '📝 Draft', running: '⚙ Running', paused: '⏸ Paused', done: '✅ Done', failed: '⚠ Needs a fix' };
  // ⏹ Stop keeps the project paused (▶ Resume starts the stopped step again) but it reads "Stopped", as the message says
  const projectLabel = (p) => (p.state === 'paused' && p.stopped ? '⏹ Stopped' : PROJECT_LABEL[p.state] || p.state);
  const WHY = { ok: 'Waiting for your OK before it starts', review: 'Made — have a look, then say go ahead', fix: 'Needs something from you first', idle: 'Waits until nobody is using the PC', gpu: 'Waits for the graphics card (another step is using it)' };
  const ASSET_LABEL = { character: '🧑‍🎨 Characters', book: '📖 Books', chapter: '📄 Chapters', script: '📝 Scripts', picture: '🖼 Pictures', clip: '🎞 Clips', audio: '🔊 Audio', cover: '📕 Covers', thumbnail: '🖼 Thumbnails', video: '🎬 Videos', upload: '📤 Uploads', card: '🃏 Cards' };
  const TAB_LABEL = { akowe: '📖 Akọwe', avatars: '🧑‍🎨 Avatars', images: '🎨 Images', video: '🎬 Video', youtube: '📺 YouTube', main: '🤖 AutoInjector' };
  // starting a book run in Akọwe from here is the author's own consent for that run (like ⚡ Make a book for me)
  const CONSENT = { story: '✍ When this step starts, Akọwe writes the book for you — starting it counts as your OK as the author, the same as pressing ⚡ Make a book for me.', collection: '✍ When this step starts, Akọwe makes the collection book from your stories — starting it counts as your OK as the author, the same as ⚡ Make a book for me.' };
  const AIS = [['chatgpt', 'ChatGPT'], ['claude', 'Claude'], ['gemini', 'Gemini'], ['local', '🎩 Alfred\'s local AI']];
  const VIEWS = [['plan', '📋 Plan'], ['board', '🗂 Board'], ['timeline', '⏱ Timeline'], ['assets', '🖼 Assets']];
  const st = { loaded: false, view: 'board', list: [], templates: [], kinds: [], current: null, draft: null, dirty: false, planning: null, assetKind: '' };

  // ------------------------------------------------------------ helpers
  async function call(fn, ...args) {
    if (!api || typeof api[fn] !== 'function') return { ok: false, error: 'NO_API', message: 'This part of the app is not available (restart AutoInjector).' };
    try { return (await api[fn](...args)) || { ok: false }; } catch (e) { return { ok: false, error: 'ERROR', message: String((e && e.message) || e) }; }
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
  const btn = (label, onclick, attrs) => h('button', Object.assign({ type: 'button', onclick }, attrs || {}), label);
  const options = (list, cur) => list.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return h('option', { value: v, selected: v === cur }, l); });
  function notice(text, tone, fromState) {
    const n = $('st-notice'); if (!n) return;
    if (!fromState) st.banner = null; // any other message ends the banner that follows the project's state
    n.textContent = ''; n.hidden = !text; n.dataset.tone = tone || 'ok';
    if (text) n.append(h('span', { style: 'flex:1 1 auto;' }, text), h('button', { type: 'button', 'aria-label': 'Close', onclick: () => { n.hidden = true; st.banner = null; } }, '✕'));
  }
  /** After ▶ Run the banner follows the project's state on every update (so it never still says "Running" once a
   *  step needs a fix, the project is paused / stopped, or every step is done). */
  function bannerFor(p) {
    if (p.state === 'failed' || (p.counts && p.counts.failed)) return ['⚠ A step needs a fix — see ⚠ Failed on the board: 🔁 Retry it or ⏭ Skip it.', 'error'];
    if (p.counts && p.counts.needs_you) return ['✋ A step is waiting for you — see ✋ Needs you on the board.', 'ok'];
    if (p.state === 'running') return ['Running — the steps go by themselves; the ones set to “ask me” wait for you.', 'ok'];
    if (p.state === 'done') return ['✅ Every step is done — the results are in 🖼 Assets.', 'ok'];
    if (p.state === 'paused') return [p.stopped ? '⏹ Stopped. Everything made so far is kept; ▶ Resume starts the step again.' : '⏸ Paused — ▶ Resume carries on.', 'ok'];
    return null;
  }
  function syncBanner(p) {
    if (!p || !st.banner || st.banner.id !== p.id) return;
    const b = bannerFor(p);
    if (!b) { st.banner = null; return; }
    const key = b.join('|');
    if (key === st.banner.key) return; // unchanged: leave it (no flicker, no repeated screen-reader message)
    notice(b[0], b[1], true);
    st.banner.key = key;
  }
  function say(r, okText) { if (r && r.ok) { if (okText || r.message) notice(okText || r.message, 'ok'); } else notice((r && (r.message || r.error)) || 'That didn\'t work.', 'error'); return r; }
  function left(s) {
    if (!(s > 0)) return '';
    const m = Math.round(s / 60);
    if (m < 1) return 'under a minute';
    return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
  }
  const when = (iso) => { if (!iso) return ''; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
  const bar = (f, tone) => h('span', { class: 'st-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round((f || 0) * 100)) }, h('span', { class: `st-fill${tone ? ` ${tone}` : ''}`, style: `width:${Math.round(Math.max(0, Math.min(1, f || 0)) * 100)}%` }));
  window.stStudioHooks = window.stStudioHooks || [];
  function hook(kind, ...args) { for (const x of window.stStudioHooks) { try { if (x && typeof x[kind] === 'function') x[kind](...args, st); } catch (_) {} } }

  // ------------------------------------------------------------ the look (kept here, so controls.html only holds the panel)
  const css = `
    body[data-app-tab="studio"] #wrap { display:none; }
    body.window-collapsed #studio-tab { display:none; }
    #studio-tab { flex:1 1 auto; min-height:0; display:flex; flex-direction:column; background:#101010; accent-color:#d08a3c; font-size:13px; }
    #studio-tab[hidden] { display:none; }
    #st-bar { flex:0 0 auto; display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:6px 10px; background:#151515; border-bottom:1px solid #2a2a2a; font-size:12px; }
    #st-bar .spacer { flex:1 1 0; }
    #st-notice { margin:8px 10px 0; padding:8px 12px; border:1px solid #2d5a3a; background:#101d14; border-radius:8px; font-size:12.5px; display:flex; gap:10px; align-items:center; }
    #st-notice[hidden] { display:none; } #st-notice[data-tone="error"] { border-color:#6b3a3a; background:#1d1212; }
    #st-body { flex:1 1 auto; min-height:0; overflow:auto; padding:10px; display:grid; grid-template-columns:minmax(240px, 320px) minmax(0, 1fr); gap:12px; align-items:start; }
    @media (max-width:860px) { #st-body { grid-template-columns:1fr; } }
    #st-body [role="tabpanel"][hidden] { display:none; }
    .st-card { border:1px solid #2a2a2a; background:#141414; border-radius:10px; padding:10px; margin-bottom:10px; }
    .st-card h3 { margin:0 0 6px; font-size:13px; }
    .st-card textarea, .st-card input[type="text"], .st-card select { width:100%; box-sizing:border-box; background:#0e0e0e; color:#e8e8e8; border:1px solid #333; border-radius:6px; padding:5px 7px; font:inherit; }
    .st-row { display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin-top:6px; }
    .st-dim { opacity:.75; font-size:12px; } .st-small { font-size:11.5px; opacity:.8; }
    .st-ais label { margin-right:8px; font-size:12px; white-space:nowrap; }
    #studio-tab button { border-radius:6px; border:1px solid #3a3a3a; background:#1b1b1b; color:#e6e6e6; padding:4px 10px; cursor:pointer; font:inherit; }
    #studio-tab button.primary { background:#3a2a14; border-color:#a06a2c; color:#fff1dd; }
    #studio-tab button:disabled { opacity:.5; cursor:default; }
    #studio-tab button.st-sub[aria-selected="true"] { background:#2e2416; border-color:#a06a2c; color:#ffe9cc; }
    .st-list { display:flex; flex-direction:column; gap:6px; }
    .st-item { display:block; width:100%; text-align:left; padding:7px 9px !important; background:#161616 !important; }
    .st-item[aria-current="true"] { border-color:#a06a2c !important; background:#20190f !important; }
    .st-item .t { font-weight:600; } .st-item .s { font-size:11.5px; opacity:.8; margin-top:2px; }
    .st-badge { display:inline-block; font-size:11px; padding:1px 6px; border-radius:9px; border:1px solid #444; margin-left:4px; }
    .st-badge[data-tone="needs_you"], .st-badge[data-tone="failed"] { border-color:#a06a2c; color:#ffcf8f; }
    .st-badge[data-tone="done"] { border-color:#2d5a3a; color:#9fe0b0; }
    .st-bar { display:inline-block; width:100%; height:6px; background:#222; border-radius:4px; overflow:hidden; vertical-align:middle; }
    .st-fill { display:block; height:100%; background:#d08a3c; } .st-fill.done { background:#3c9a5a; } .st-fill.failed { background:#a04040; }
    #st-head h2 { margin:0; font-size:16px; } #st-head .st-logline { margin:4px 0; opacity:.9; }
    .st-cols { display:grid; grid-template-columns:repeat(5, minmax(150px, 1fr)); gap:8px; align-items:start; }
    @media (max-width:1100px) { .st-cols { grid-template-columns:repeat(2, minmax(150px, 1fr)); } }
    .st-col { background:#121212; border:1px solid #262626; border-radius:8px; padding:6px; min-height:60px; }
    .st-col h4 { margin:0 0 6px; font-size:12px; opacity:.9; }
    .st-stage { border:1px solid #2c2c2c; border-radius:8px; padding:7px; margin-bottom:6px; background:#171717; }
    .st-stage[data-state="needs_you"] { border-color:#a06a2c; } .st-stage[data-state="failed"] { border-color:#7a3a3a; }
    .st-stage .t { font-weight:600; } .st-err { color:#ffb0a0; font-size:12px; margin-top:4px; } .st-todo { font-size:12px; margin-top:2px; }
    .st-stage select { width:auto !important; font-size:11.5px; padding:2px 4px !important; }
    .st-tl { display:grid; grid-template-columns:minmax(140px, 240px) 1fr auto; gap:6px 10px; align-items:center; }
    .st-tl .st-bar { height:12px; }
    .st-plan-stage { display:grid; grid-template-columns:minmax(0, 1fr) auto auto auto; gap:6px; align-items:start; border-top:1px solid #222; padding-top:6px; margin-top:6px; }
    .st-plan-stage > select { width:auto !important; max-width:240px; }
    @media (max-width:700px) { .st-plan-stage { grid-template-columns:minmax(0, 1fr); } .st-plan-stage > select { max-width:100%; } }
    #st-side, #st-main, #st-head .st-row > *, .st-col, .st-stage, .st-item { min-width:0; }
    #st-head h2, #st-head .st-logline, .st-item .t, .st-item .s, .st-stage .t, .st-stage .st-small, .st-err, .st-todo, .st-proposal, .st-tl > div, .st-asset, #st-notice span { overflow-wrap:anywhere; }
    .st-needs label { font-size:11.5px; margin-right:6px; white-space:nowrap; }
    .st-assets { display:grid; grid-template-columns:repeat(auto-fill, minmax(170px, 1fr)); gap:8px; }
    .st-asset { border:1px solid #2c2c2c; border-radius:8px; padding:6px; background:#161616; }
    .st-asset img { width:100%; height:110px; object-fit:cover; border-radius:6px; background:#0c0c0c; }
    .st-proposal { border-color:#5a4ca0; background:#16142a; }`;
  document.head.append(h('style', { id: 'st-style' }, css));

  // ------------------------------------------------------------ the panel skeleton
  panel.textContent = '';
  panel.append(
    h('div', { id: 'st-bar' },
      h('span', { id: 'st-status', role: 'status', 'aria-live': 'polite' }, 'Loading…'),
      h('span', { class: 'spacer' }),
      h('span', { id: 'st-health-slot' },
        btn('🩺 Health', () => openProofPart('health'), { id: 'btn-st-health', hidden: true, title: 'Is everything the Studio needs set up and working?' }),
        btn('🧪 Prove it', () => openProofPart('proof'), { id: 'btn-st-proof', hidden: true, title: 'Run the Studio end to end and show the proof' })),
      h('div', { role: 'tablist', 'aria-label': 'Studio views', class: 'st-row', style: 'margin:0;' },
        VIEWS.map(([v, l]) => h('button', { class: 'st-sub', id: `st-sub-${v}`, role: 'tab', 'aria-selected': String(v === st.view), 'aria-controls': `st-view-${v}`, onclick: () => subTab(v) }, l)))),
    h('div', { id: 'st-notice', role: 'status', 'aria-live': 'polite', hidden: true }),
    h('div', { id: 'st-body' },
      h('div', { id: 'st-side' },
        h('details', { class: 'st-card', id: 'st-health', hidden: true }, h('summary', {}, '🩺 Health'), h('div', { id: 'st-health-body' })),
        h('details', { class: 'st-card', id: 'st-proof', hidden: true }, h('summary', {}, '🧪 Prove it'), h('div', { id: 'st-proof-body' }))),
      h('div', { id: 'st-main' },
        h('div', { id: 'st-head' }),
        VIEWS.map(([v]) => h('div', { id: `st-view-${v}`, role: 'tabpanel', 'aria-labelledby': `st-sub-${v}`, hidden: v !== st.view })))));
  hook('bar', $('st-bar'));

  // ------------------------------------------------------------ 🩺 Health + 🧪 Prove it (proof's st-proof-ui.js, when it is there)
  // window.StudioProof { mountHealth(el), mountProof(el), openHealth(), openProof() } — it may load after this file, so
  // it is looked for each time the tab opens; without it both areas stay hidden.
  const proofMounted = { health: false, proof: false };
  function mountProofParts() {
    const P = window.StudioProof; if (!P) return;
    for (const [part, fn] of [['health', 'mountHealth'], ['proof', 'mountProof']]) {
      if (typeof P[fn] === 'function' && !proofMounted[part]) { try { P[fn]($(`st-${part}-body`)); proofMounted[part] = true; } catch (_) {} }
      $(`st-${part}`).hidden = !proofMounted[part];
      $(`btn-st-${part}`).hidden = !(proofMounted[part] || typeof P[part === 'health' ? 'openHealth' : 'openProof'] === 'function');
    }
  }
  function openProofPart(part) {
    const P = window.StudioProof; if (!P) return;
    const open = P[part === 'health' ? 'openHealth' : 'openProof'];
    if (typeof open === 'function') { try { open(); return; } catch (_) {} }
    const box = $(`st-${part}`); if (box && !box.hidden) { box.open = true; box.scrollIntoView({ block: 'nearest' }); }
  }

  // ------------------------------------------------------------ the tab itself
  const OTHER = [['tab-app-main', 'wrap'], ['tab-app-akowe', 'akowe-tab'], ['tab-app-images', 'images-tab'], ['tab-app-video', 'video-tab'], ['tab-app-youtube', 'youtube-tab'], ['tab-app-avatars', 'avatars-tab']];
  function showTab() {
    document.body.dataset.appTab = 'studio';
    for (const [b, p] of OTHER) { if ($(b)) $(b).setAttribute('aria-selected', 'false'); if (p !== 'wrap' && $(p)) $(p).hidden = true; }
    $('tab-app-studio').setAttribute('aria-selected', 'true');
    panel.hidden = false;
    try { if (window.api && window.api.akoweTab) window.api.akoweTab(false); } catch (_) {}
    mountProofParts();
    if (!st.loaded) { st.loaded = true; init(); } else refresh();
  }
  function hideTab() { panel.hidden = true; if ($('tab-app-studio')) $('tab-app-studio').setAttribute('aria-selected', 'false'); }
  window.stShowTab = showTab;
  if ($('tab-app-studio')) $('tab-app-studio').addEventListener('click', showTab);
  for (const [b] of OTHER) if ($(b)) $(b).addEventListener('click', () => { if (b !== 'tab-app-studio') hideTab(); });
  try { new MutationObserver(() => { if (document.body.dataset.appTab !== 'studio' && !panel.hidden) hideTab(); }).observe(document.body, { attributes: true, attributeFilter: ['data-app-tab'] }); } catch (_) {}

  function subTab(which) {
    st.view = which;
    for (const [v] of VIEWS) { $(`st-sub-${v}`).setAttribute('aria-selected', String(v === which)); $(`st-view-${v}`).hidden = v !== which; }
    drawView();
  }

  // ------------------------------------------------------------ the start box + the project list
  function drawSide() {
    const side = $('st-side');
    if (!$('st-start')) buildStart(side);
    else if ($('st-template').options.length !== st.templates.length + 1) fillTemplates();
    drawList();
  }
  function fillTemplates() {
    const sel = $('st-template'); const cur = sel.value;
    sel.textContent = '';
    sel.append(h('option', { value: '' }, '— no template: the AIs choose —'), ...options(st.templates.map((t) => [t.id, t.title]), cur));
    sel.dispatchEvent(new Event('change'));
  }
  function buildStart(side) {
    const about = h('div', { class: 'st-small', id: 'st-template-about' });
    const tplSel = h('select', { id: 'st-template', 'aria-label': 'Template', onchange: () => { const t = st.templates.find((x) => x.id === tplSel.value); about.textContent = t ? `${t.description || ''} (${t.stages.length} steps)` : 'The AIs choose the outputs from your words.'; $('btn-st-create').textContent = tplSel.value ? '📋 Start from this template' : '📋 Start empty'; } });
    side.prepend(h('div', { class: 'st-card', id: 'st-start' },
      h('h3', {}, '✨ Start a project'),
      h('textarea', { id: 'st-idea', rows: '4', maxlength: '4000', 'aria-label': 'Your idea', placeholder: 'Describe it once, e.g. “a cozy mystery about a lighthouse keeper\'s cat — a short story, a trailer and a 3-part YouTube series”' }),
      h('div', { class: 'st-row' }, h('label', { for: 'st-template', class: 'st-small' }, 'Template'), tplSel), about,
      h('div', { class: 'st-row st-ais', role: 'group', 'aria-label': 'Which AIs plan it' }, AIS.map(([w, l]) => h('label', {}, h('input', { type: 'checkbox', id: `st-ai-${w}`, checked: w !== 'local' }), ` ${l}`))),
      h('div', { class: 'st-row' },
        btn('🧠 Plan with the 3 AIs', planNew, { id: 'btn-st-plan', class: 'primary', title: 'Each AI pitches a plan, they vote, and you edit the winner before anything runs' }),
        btn('📋 Start empty', createNew, { id: 'btn-st-create', title: 'A draft from the template\'s steps (no AI) — you edit it, then ▶ Run' })),
      h('div', { class: 'st-small' }, 'Nothing runs until you press ▶ Run. Uploads and long graphics-card work ask you first.')),
    h('div', { class: 'st-card' }, h('h3', { id: 'st-list-head' }, '🎛️ Projects'), h('div', { class: 'st-list', id: 'st-list', role: 'list' })));
    fillTemplates();
  }
  function drawList() {
    $('st-list-head').textContent = `🎛️ Projects (${st.list.length})`;
    const list = $('st-list'); list.textContent = '';
    if (!st.list.length) list.append(h('div', { class: 'st-dim' }, 'No projects yet — describe one above.'));
    for (const p of st.list) {
      const tone = p.needs_you.length ? 'needs_you' : p.state;
      list.append(h('button', { class: 'st-item', role: 'listitem', 'data-id': p.id, 'aria-current': String(!!(st.current && st.current.id === p.id)), onclick: () => open(p.id) },
        h('div', { class: 't' }, p.title, h('span', { class: 'st-badge', 'data-tone': tone }, p.needs_you.length ? `✋ ${p.needs_you.length}` : projectLabel(p))),
        h('div', { class: 's' }, `${p.counts.done + (p.counts.skipped || 0)} of ${p.counts.total} steps${p.now ? ` · ${p.now.title}` : ''}${p.state === 'running' && p.left_s ? ` · about ${left(p.left_s)} left` : ''}`),
        bar(p.progress, p.state === 'done' ? 'done' : p.state === 'failed' ? 'failed' : '')));
    }
  }
  const chosenAis = () => AIS.map(([w]) => w).filter((w) => $(`st-ai-${w}`) && $(`st-ai-${w}`).checked);
  async function planNew() {
    const idea = $('st-idea').value.trim();
    if (!idea) { notice('Describe the idea first (one or two sentences are enough).', 'error'); $('st-idea').focus(); return; }
    const who = chosenAis();
    if (!who.length) { notice('Tick at least one AI to plan it (or start from a template).', 'error'); return; }
    $('btn-st-plan').disabled = true;
    const r = await call('plan', { idea, template: $('st-template').value || undefined, who });
    $('btn-st-plan').disabled = false;
    if (!say(r).ok) return;
    $('st-idea').value = '';
    st.planning = { job: r.job, id: r.id };
    notice('🧠 The AIs are planning it — each pitches a plan, then they vote. You can edit the plan before it runs.');
    await refreshList();
    await open(r.id, 'plan');
    followPlan();
  }
  async function createNew() {
    const idea = $('st-idea').value.trim();
    const template = $('st-template').value || undefined;
    if (!idea && !template) { notice('Describe the idea or pick a template first.', 'error'); return; }
    const r = await call('create', { idea, template });
    if (!say(r, template ? 'A draft from the template — check the plan, then ▶ Run.' : 'A draft project — add its steps in 📋 Plan, or 🧠 plan it with the AIs.').ok) return;
    $('st-idea').value = '';
    await refreshList();
    await open(r.project.id, 'plan');
  }
  function followPlan() {
    if (!st.planning) return;
    setTimeout(async () => {
      if (!st.planning) return;
      const r = await call('planStatus', st.planning.job);
      if (r && r.ok && r.state === 'running') { status(`🧠 Planning… ${r.step || ''}`); followPlan(); return; }
      const id = st.planning.id; st.planning = null;
      const res = r && r.result;
      if (res && res.ok) notice(res.proposal ? 'The AIs made a plan — you had already changed yours, so theirs is shown next to it.' : (res.note || 'The plan is ready — check it, change anything, then ▶ Run.'), res.note ? 'error' : 'ok');
      else if (res) say(res);
      await refreshList();
      if (st.current && st.current.id === id) await open(id, 'plan');
    }, 1200);
  }

  // ------------------------------------------------------------ one project
  async function open(id, view) {
    const r = await call('get', id);
    if (!r.ok) { say(r); st.current = null; drawAll(); return; }
    if (!st.current || st.current.id !== id) st.dirty = false;
    st.current = r.project; st.kinds = r.kinds || st.kinds;
    if (!st.dirty) st.draft = null;
    if (view) { st.view = view; for (const [v] of VIEWS) { $(`st-sub-${v}`).setAttribute('aria-selected', String(v === view)); $(`st-view-${v}`).hidden = v !== view; } }
    drawAll();
  }
  function status(t) { const s = $('st-status'); if (s) s.textContent = t; }
  function drawHead() {
    const head = $('st-head'); head.textContent = '';
    const p = st.current;
    if (!p) { head.append(h('div', { class: 'st-card' }, h('h3', {}, '🎛️ Studio — one project through every part'), h('p', { class: 'st-dim' }, 'Describe an idea once and it goes from the plan to the script, the characters, the pictures, the video and the upload — each step uses the tab that already does it (📖 Books, 🧑‍🎨 Characters, 🎨 Pictures, 🎬 Videos, 📺 YouTube). Pick or start a project on the left.'))); return; }
    syncBanner(p);
    const running = p.state === 'running';
    const canRun = !running && p.stages.length > 0 && p.state !== 'done';
    head.append(h('div', { class: 'st-card', 'data-id': p.id },
      h('div', { class: 'st-row', style: 'margin:0;' }, h('h2', { id: 'st-title-shown' }, p.title), h('span', { class: 'st-badge', 'data-tone': p.state, id: 'st-state' }, projectLabel(p))),
      p.plan.logline ? h('div', { class: 'st-logline' }, p.plan.logline) : null,
      h('div', { class: 'st-row' }, h('span', { style: 'flex:1 1 200px;' }, bar(p.progress, p.state === 'done' ? 'done' : p.state === 'failed' ? 'failed' : '')),
        h('span', { class: 'st-small', id: 'st-left' }, `${p.counts.done + p.counts.skipped} of ${p.counts.total} steps${p.counts.needs_you ? ` · ✋ ${p.counts.needs_you} need you` : ''}${p.left_s && p.state !== 'done' ? ` · about ${left(p.left_s)} left` : ''}`)),
      h('div', { class: 'st-row' },
        btn(p.state === 'paused' || p.state === 'failed' ? '▶ Resume' : '▶ Run', () => act('run'), { id: 'btn-st-run', class: 'primary', disabled: !canRun }),
        btn('⏸ Pause', () => act('pause'), { id: 'btn-st-pause', disabled: !running, title: 'The step that is working now finishes first' }),
        btn('⏹ Stop', () => act('stop'), { id: 'btn-st-stop', disabled: !(running || p.stages.some((s) => s.state === 'running')), title: 'Stop now — everything made so far is kept' }),
        btn('🧠 Plan again', replan, { id: 'btn-st-replan', disabled: running, title: 'The AIs plan it again; if you changed the plan, theirs is shown next to yours' }),
        btn('🗑 Remove', removeProject, { id: 'btn-st-remove', disabled: running }))));
    if (p.proposal) {
      head.append(h('div', { class: 'st-card st-proposal', id: 'st-proposal' },
        h('h3', {}, `🧠 The AIs' other plan${p.proposal.title ? `: “${p.proposal.title}”` : ''}`),
        h('div', { class: 'st-dim' }, `${p.proposal.stages.length} steps: ${p.proposal.stages.map((s) => s.title).join(' → ')}`),
        p.proposal.plan.logline ? h('div', { class: 'st-small' }, p.proposal.plan.logline) : null,
        h('div', { class: 'st-row' }, btn('Use their plan', () => save({ use_proposal: true }, 'Switched to the AIs\' plan.'), { id: 'btn-st-use-proposal' }), btn('Keep mine', () => save({ drop_proposal: true }, 'Kept your plan.'), { id: 'btn-st-drop-proposal' }))));
    }
  }
  async function act(what) {
    const p = st.current; if (!p) return;
    const r = await call(what, p.id);
    say(r, { run: 'Running — the steps go by themselves; the ones set to “ask me” wait for you.', pause: null, stop: null }[what]);
    if (r && r.ok && what === 'run' && r.project) st.banner = { id: r.project.id, key: (bannerFor(r.project) || []).join('|') };
    if (r && r.project) { st.current = r.project; drawAll(); }
    refreshList();
  }
  async function replan() {
    const p = st.current; if (!p) return;
    const who = chosenAis();
    const r = await call('plan', { id: p.id, who: who.length ? who : undefined });
    if (!say(r).ok) return;
    st.planning = { job: r.job, id: p.id };
    notice('🧠 The AIs are planning it again…');
    followPlan();
  }
  async function removeProject() {
    const p = st.current; if (!p) return;
    if (!window.confirm(`Remove “${p.title}”? It is moved to the studio's .removed folder; the books, avatars, pictures and episodes it made stay in their own tabs.`)) return;
    const r = await call('remove', p.id);
    if (!say(r, 'Removed.').ok) return;
    st.current = null; await refreshList(); drawAll();
  }
  async function save(body, okText) {
    const p = st.current; if (!p) return null;
    const r = await call('save', Object.assign({ id: p.id }, body));
    if (!say(r, okText).ok) return r;
    st.current = r.project; st.dirty = false; st.draft = null;
    drawAll(); drawView(); refreshList(); // saved: the plan view shows what is stored now (even with the focus on 💾)
    return r;
  }

  // ------------------------------------------------------------ 📋 Plan (the editor)
  function draftOf(p) {
    if (!st.draft) st.draft = { title: p.title, logline: p.plan.logline || '', cast: (p.plan.cast || []).map((c) => Object.assign({}, c)), stages: p.stages.map((s) => ({ id: s.id, kind: s.kind, title: s.title, needs: s.needs.slice(), gate: s.gate, params: JSON.parse(JSON.stringify(s.params || {})), state: s.state })) };
    return st.draft;
  }
  const touch = () => { st.dirty = true; const b = $('btn-st-save'); if (b) b.disabled = false; };
  function drawPlan(el) {
    const p = st.current;
    const d = draftOf(p);
    const running = p.state === 'running';
    const kindOpts = st.kinds.map((k) => [k.kind, `${k.title}${k.available ? '' : ' (not set up)'}`]);
    const castBox = h('div', { id: 'st-cast' });
    const drawCast = () => {
      castBox.textContent = '';
      d.cast.forEach((c, i) => castBox.append(h('div', { class: 'st-row' },
        h('input', { type: 'text', value: c.name || '', 'aria-label': `Cast member ${i + 1}`, maxlength: '120', style: 'flex:1 1 140px;', oninput: (e) => { c.name = e.target.value; touch(); } }),
        h('input', { type: 'text', value: c.role || '', placeholder: 'role', 'aria-label': `Role of cast member ${i + 1}`, maxlength: '200', style: 'flex:2 1 160px;', oninput: (e) => { c.role = e.target.value; touch(); } }),
        btn('✕', () => { d.cast.splice(i, 1); touch(); drawCast(); }, { 'aria-label': `Remove cast member ${i + 1}` }))));
      castBox.append(btn('＋ Add someone', () => { d.cast.push({ name: '' }); touch(); drawCast(); }, { id: 'btn-st-cast-add' }));
    };
    drawCast();
    const stagesBox = h('div', { id: 'st-plan-stages' });
    const drawStages = () => {
      stagesBox.textContent = '';
      if (!d.stages.length) stagesBox.append(h('div', { class: 'st-dim' }, 'No steps yet — add them below, pick a template, or 🧠 plan it with the AIs.'));
      d.stages.forEach((s, i) => {
        const earlier = d.stages.slice(0, i);
        const params = h('textarea', { rows: '2', 'aria-label': `Settings of ${s.title}`, class: 'st-params', oninput: (e) => { try { s.params = e.target.value.trim() ? JSON.parse(e.target.value) : {}; e.target.style.borderColor = ''; touch(); } catch (_) { e.target.style.borderColor = '#a04040'; } } });
        params.value = Object.keys(s.params || {}).length ? JSON.stringify(s.params) : '';
        stagesBox.append(h('div', { class: 'st-plan-stage', 'data-stage': s.id },
          h('div', {},
            h('input', { type: 'text', value: s.title, maxlength: '160', 'aria-label': `Step ${i + 1} title`, oninput: (e) => { s.title = e.target.value; touch(); } }),
            h('div', { class: 'st-needs st-small' }, earlier.length ? 'Waits for: ' : 'Starts first', earlier.map((x) => h('label', {}, h('input', { type: 'checkbox', checked: s.needs.includes(x.id), onchange: (e) => { s.needs = e.target.checked ? s.needs.concat(x.id) : s.needs.filter((n) => n !== x.id); touch(); } }), ` ${x.title}`))),
            CONSENT[s.kind] ? h('div', { class: 'st-small st-consent' }, CONSENT[s.kind]) : null,
            h('details', {}, h('summary', { class: 'st-small' }, '⚙ Settings (for this step\'s part)'), params)),
          h('select', { 'aria-label': `Step ${i + 1} kind`, disabled: s.state === 'running', onchange: (e) => { s.kind = e.target.value; s.gate = (st.kinds.find((k) => k.kind === s.kind) || {}).gate || s.gate; touch(); drawStages(); } }, options(kindOpts.some(([k]) => k === s.kind) ? kindOpts : kindOpts.concat([[s.kind, s.kind]]), s.kind)),
          h('select', { 'aria-label': `Step ${i + 1} checkpoint`, class: 'st-gate', onchange: (e) => { s.gate = e.target.value; touch(); } }, options([['ask', '✋ Ask me first'], ['go', '✅ Go ahead']], s.gate)),
          h('div', { class: 'st-row', style: 'margin:0;' },
            btn('↑', () => { if (i > 0) { [d.stages[i - 1], d.stages[i]] = [d.stages[i], d.stages[i - 1]]; fixNeeds(); touch(); drawStages(); } }, { 'aria-label': 'Move up', disabled: i === 0 }),
            btn('↓', () => { if (i < d.stages.length - 1) { [d.stages[i + 1], d.stages[i]] = [d.stages[i], d.stages[i + 1]]; fixNeeds(); touch(); drawStages(); } }, { 'aria-label': 'Move down', disabled: i === d.stages.length - 1 }),
            btn('✕', () => { const gone = d.stages.splice(i, 1)[0]; for (const x of d.stages) x.needs = x.needs.filter((n) => n !== gone.id); touch(); drawStages(); }, { 'aria-label': `Remove step ${i + 1}`, disabled: s.state === 'running' }))));
      });
    };
    // a step only waits for steps above it (the list is the run order)
    const fixNeeds = () => { const seen = new Set(); for (const s of d.stages) { s.needs = s.needs.filter((n) => seen.has(n)); seen.add(s.id); } };
    drawStages();
    const addKind = h('select', { id: 'st-add-kind', 'aria-label': 'Kind of step to add' }, options(kindOpts));
    const newId = (kind) => { let id = kind; let n = 2; while (d.stages.some((s) => s.id === id)) id = `${kind}-${n++}`; return id; };
    el.append(h('div', { class: 'st-card' },
      h('h3', {}, '📋 The plan'), running ? h('div', { class: 'st-small' }, 'It is running: changes to steps that are done or working apply when you 🔁 retry them.') : null,
      h('label', { class: 'st-small', for: 'st-title' }, 'Title'), h('input', { type: 'text', id: 'st-title', value: d.title, maxlength: '200', oninput: (e) => { d.title = e.target.value; touch(); } }),
      h('label', { class: 'st-small', for: 'st-logline' }, 'Logline'), h('textarea', { id: 'st-logline', rows: '2', maxlength: '600', oninput: (e) => { d.logline = e.target.value; touch(); } }, d.logline),
      p.plan.by ? h('div', { class: 'st-small' }, { you: '✍ You changed this plan — an AI plan never replaces it (it is offered next to it).', ai: `🧠 Planned by the AIs${p.plan.winner ? ` (${p.plan.winner}'s plan won${p.plan.method === 'vote' ? ' the vote' : ''})` : ''}.`, template: '📋 From a template.' }[p.plan.by] || '') : null,
      p.plan.note ? h('div', { class: 'st-small' }, p.plan.note) : null,
      h('h3', { style: 'margin-top:10px;' }, '🧑‍🎨 Cast'), castBox,
      h('h3', { style: 'margin-top:10px;' }, '🪜 Steps (top to bottom = run order)'), stagesBox,
      h('div', { class: 'st-row' }, addKind, btn('＋ Add a step', () => { const k = st.kinds.find((x) => x.kind === addKind.value) || { kind: addKind.value, title: addKind.value, gate: 'go' }; const last = d.stages[d.stages.length - 1]; d.stages.push({ id: newId(k.kind), kind: k.kind, title: k.title, needs: last ? [last.id] : [], gate: k.gate || 'go', params: {}, state: 'waiting' }); touch(); drawStages(); }, { id: 'btn-st-add-stage' })),
      h('div', { class: 'st-row' }, btn('💾 Save the plan', savePlan, { id: 'btn-st-save', class: 'primary', disabled: !st.dirty }), btn('↩ Undo my changes', () => { st.draft = null; st.dirty = false; drawView(); }, { id: 'btn-st-undo' }))));
    el.querySelector('#st-logline').value = d.logline;
  }
  async function savePlan() {
    const d = st.draft; if (!d) return;
    if (!String(d.title || '').trim()) { // a blank title would quietly keep the old one: say so instead of "Plan saved."
      notice('Give the project a title.', 'error');
      const t = $('st-title'); if (t) t.focus();
      return;
    }
    const stages = d.stages.map((s) => ({ id: s.id, kind: s.kind, title: s.title.trim() || s.kind, needs: s.needs, gate: s.gate, params: s.params }));
    await save({ title: d.title.trim(), plan: { logline: d.logline.trim(), cast: d.cast.filter((c) => (c.name || '').trim()) }, stages }, 'Plan saved.');
  }

  // ------------------------------------------------------------ 🗂 Board
  const words = (t) => String(t || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
  const sameWords = (a, b) => words(a) === words(b);
  function stageCard(p, s) {
    const tone = s.state === 'done' || s.state === 'skipped' ? 'done' : s.state === 'failed' ? 'failed' : '';
    const kids = [
      h('div', { class: 't' }, s.title),
      // the kind under the title only when it says something new (a step keeps its kind's title by default)
      ((t) => (t ? h('div', { class: 'st-small st-kind' }, t) : null))([sameWords(s.kind_title, s.title) ? '' : s.kind_title, s.available ? '' : 'not set up in this build', s.attempts > 1 ? `try ${s.attempts}` : ''].filter(Boolean).join(' · ')),
    ];
    if (s.state === 'running') kids.push(bar(s.progress), h('div', { class: 'st-small' }, `${s.step && s.step !== 'starting' ? `${s.step} · ` : ''}${s.left_s ? `about ${left(s.left_s)} left` : ''}`));
    else if (s.state === 'waiting' || s.state === 'ready') kids.push(h('div', { class: 'st-small' }, s.waiting_for ? WHY[s.waiting_for] || s.waiting_for : s.needs.length ? `After: ${s.needs.map((n) => (p.stages.find((x) => x.id === n) || { title: n }).title).join(', ')}` : 'Next', s.est_s ? ` · about ${left(s.est_s)}` : ''));
    if (s.state === 'needs_you') kids.push(h('div', { class: 'st-todo' }, WHY[s.waiting_for] || WHY.ok));
    if (CONSENT[s.kind] && ['waiting', 'ready', 'needs_you'].includes(s.state)) kids.push(h('div', { class: 'st-small st-consent' }, CONSENT[s.kind]));
    if (s.error && (s.state === 'failed' || s.state === 'needs_you')) kids.push(h('div', { class: 'st-err' }, s.error.message), s.error.todo ? h('div', { class: 'st-todo' }, `→ ${s.error.todo}`) : null);
    if (s.notes && (s.state === 'done' || s.state === 'needs_you')) kids.push(h('div', { class: 'st-small' }, s.notes));
    if ((s.state === 'done' || s.state === 'needs_you') && s.outputs.length) kids.push(h('div', { class: 'st-small' }, `${s.outputs.length} asset${s.outputs.length === 1 ? '' : 's'} → `, btn('see', () => { st.assetStage = s.id; subTab('assets'); }, { class: 'st-see' })));
    const row = h('div', { class: 'st-row' });
    if (s.state === 'needs_you') row.append(btn(s.waiting_for === 'fix' ? '🔁 Try again' : '✔ Go ahead', () => stageAct('approve', s), { class: 'primary st-approve' }));
    if (s.state === 'failed' || s.state === 'done') row.append(btn(s.state === 'done' ? '🔁 Redo' : '🔁 Retry', () => stageAct('retry', s), { class: 'st-retry', title: s.state === 'done' ? 'Make it again' : 'Try it again (the rest is kept)' }));
    if (['failed', 'waiting', 'ready', 'needs_you'].includes(s.state)) row.append(btn('⏭ Skip', () => stageAct('skip', s), { class: 'st-skip', title: 'Carry on without this step' }));
    if (!['done', 'skipped'].includes(s.state)) row.append(h('select', { class: 'st-gate', 'aria-label': `Checkpoint for ${s.title}`, title: 'Ask me before this step, or let it go ahead by itself', onchange: (e) => setGate(s, e.target.value) }, options([['ask', '✋ Ask me'], ['go', '✅ Go ahead']], s.gate)));
    kids.push(row);
    return h('div', { class: 'st-stage', 'data-stage': s.id, 'data-state': s.state }, kids, tone === 'done' && s.state === 'skipped' ? h('div', { class: 'st-small' }, '⏭ skipped') : null);
  }
  async function stageAct(what, s) {
    const p = st.current; if (!p) return;
    if (what === 'approve' && s.kind === 'upload' && s.waiting_for === 'ok' && !window.confirm(`Go ahead with “${s.title}”? This makes something public.`)) return;
    const r = await call(what, p.id, s.id);
    say(r, { approve: 'Going ahead.', retry: 'Trying it again.', skip: 'Skipped — the rest carries on without it.' }[what]);
    // it runs on: this message stays until the project's state changes, then the banner follows it again (#9)
    if (r && r.ok && r.project && r.project.state === 'running') st.banner = { id: r.project.id, key: (bannerFor(r.project) || []).join('|') };
    if (r && r.project) { st.current = r.project; drawAll(); }
    refreshList();
  }
  async function setGate(s, gate) {
    const p = st.current; if (!p) return;
    const stages = p.stages.map((x) => ({ id: x.id, kind: x.kind, title: x.title, needs: x.needs, params: x.params, gate: x.id === s.id ? gate : x.gate }));
    const r = await call('save', { id: p.id, stages });
    if (say(r, gate === 'ask' ? `“${s.title}” will ask you first.` : `“${s.title}” goes ahead by itself.`).ok) { st.current = r.project; drawAll(); }
  }
  function drawBoard(el) {
    const p = st.current;
    const cols = [['waiting', '⏳ Waiting', (s) => s.state === 'waiting' || s.state === 'ready'], ['running', '⚙ Working', (s) => s.state === 'running'], ['needs_you', '✋ Needs you', (s) => s.state === 'needs_you'], ['done', '✅ Done', (s) => s.state === 'done' || s.state === 'skipped'], ['failed', '⚠ Failed', (s) => s.state === 'failed']];
    if (!p.stages.length) { el.append(h('div', { class: 'st-card st-dim' }, 'No steps yet — see 📋 Plan.')); return; }
    el.append(h('div', { class: 'st-cols', id: 'st-board' }, cols.map(([k, label, f]) => { const list = p.stages.filter(f); return h('div', { class: 'st-col', 'data-col': k }, h('h4', {}, `${label} (${list.length})`), list.map((s) => stageCard(p, s))); })));
  }

  // ------------------------------------------------------------ ⏱ Timeline
  function drawTimeline(el) {
    const p = st.current;
    const order = []; const seen = new Set(); const byId = new Map(p.stages.map((s) => [s.id, s]));
    const visit = (s) => { if (!s || seen.has(s.id)) return; seen.add(s.id); for (const n of s.needs) visit(byId.get(n)); order.push(s); };
    p.stages.forEach(visit);
    const took = (s) => (s.started_at && s.ended_at ? Math.max(1, (Date.parse(s.ended_at) - Date.parse(s.started_at)) / 1000) : null);
    const max = Math.max(1, ...order.map((s) => took(s) || s.est_s || 1));
    const grid = h('div', { class: 'st-tl', id: 'st-timeline' });
    for (const s of order) {
      const t = took(s);
      grid.append(h('div', {}, h('div', {}, s.title), h('div', { class: 'st-small' }, STATE_LABEL[s.state] || s.state)),
        bar((t || s.est_s || 0) / max, s.state === 'done' ? 'done' : s.state === 'failed' ? 'failed' : ''),
        h('div', { class: 'st-small' }, t ? `took ${left(t)}${s.ended_at ? ` · ${when(s.ended_at)}` : ''}` : s.state === 'running' ? `about ${left(s.left_s)} left` : s.state === 'skipped' ? '—' : `about ${left(s.est_s)}`));
    }
    el.append(h('div', { class: 'st-card' }, h('h3', {}, `⏱ Timeline${p.left_s && p.state !== 'done' ? ` — about ${left(p.left_s)} left` : ''}`), order.length ? grid : h('div', { class: 'st-dim' }, 'No steps yet.')));
  }

  // ------------------------------------------------------------ 🖼 Assets
  function drawAssets(el) {
    const p = st.current;
    const titles = new Map(p.stages.map((s) => [s.id, s.title]));
    const kinds = [...new Set(p.assets.map((a) => a.kind))];
    let list = p.assets.slice().reverse();
    if (st.assetKind) list = list.filter((a) => a.kind === st.assetKind);
    if (st.assetStage) list = list.filter((a) => a.stage_id === st.assetStage);
    const sel = h('select', { id: 'st-asset-kind', 'aria-label': 'Show', onchange: (e) => { st.assetKind = e.target.value; drawView(); } }, h('option', { value: '' }, `Everything (${p.assets.length})`), options(kinds.map((k) => [k, `${ASSET_LABEL[k] || k} (${p.assets.filter((a) => a.kind === k).length})`]), st.assetKind));
    const grid = h('div', { class: 'st-assets', id: 'st-assets' });
    for (const a of list) {
      const pic = a.url && /\.(png|jpe?g|webp|gif)(\?|$)/i.test(a.url) && a.exists !== false;
      grid.append(h('div', { class: 'st-asset', 'data-id': a.id, 'data-kind': a.kind },
        pic ? h('img', { src: a.url, alt: a.label, loading: 'lazy' }) : h('div', { class: 'st-small' }, ASSET_LABEL[a.kind] || a.kind),
        h('div', { style: 'font-weight:600; margin-top:4px;' }, a.label),
        h('div', { class: 'st-small' }, `Made by: ${titles.get(a.stage_id) || '—'}`),
        a.used_in.length ? h('div', { class: 'st-small' }, `Used in: ${a.used_in.map((s) => titles.get(s) || s).join(', ')}`) : null,
        a.meta && a.meta.url ? h('div', { class: 'st-small' }, '📤 online') : null,
        h('div', { class: 'st-row' },
          a.workshop && a.workshop.tab ? btn(`Open in ${TAB_LABEL[a.workshop.tab] || a.workshop.tab}`, () => openAsset(a, false), { class: 'st-open-tab' }) : null,
          a.path && a.exists !== false ? btn('📂 Open file', () => openAsset(a, true), { class: 'st-open-file' }) : null)));
    }
    el.append(h('div', { class: 'st-card' },
      h('div', { class: 'st-row', style: 'margin:0 0 8px;' }, h('h3', { style: 'margin:0;' }, '🖼 The project\'s assets'), sel,
        st.assetStage ? btn(`✕ only “${titles.get(st.assetStage) || st.assetStage}”`, () => { st.assetStage = null; drawView(); }, { id: 'btn-st-asset-allstages' }) : null),
      list.length ? grid : h('div', { class: 'st-dim' }, 'Nothing made yet — the assets appear here as the steps finish.')));
  }
  async function openAsset(a, file) {
    const r = await call('open', st.current.id, a.id, file);
    if (!r.ok) say(r);
    else if (r.tab) { const b = $(`tab-app-${r.tab}`); if (b) b.click(); try { if (r.tab === 'avatars' && r.ref && r.ref.id && typeof window.avOpenAvatar === 'function') window.avOpenAvatar(r.ref.id); } catch (_) {} }
  }

  // ------------------------------------------------------------ drawing + live updates
  function drawView() {
    for (const [v] of VIEWS) { const el = $(`st-view-${v}`); el.textContent = ''; }
    const el = $(`st-view-${st.view}`);
    if (!st.current) { el.append(h('div', { class: 'st-dim' }, '')); return; }
    if (st.view === 'plan') drawPlan(el); else if (st.view === 'board') drawBoard(el); else if (st.view === 'timeline') drawTimeline(el); else drawAssets(el);
    hook('view', el, st.current, st.view);
  }
  function drawAll() {
    drawSide(); drawHead();
    // keep the user's unsaved plan edits while live updates come in
    const editing = st.view === 'plan' && (st.dirty || $('st-view-plan').contains(document.activeElement));
    if (!editing) drawView();
    const run = st.list.filter((p) => p.state === 'running').length; const need = st.list.reduce((n, p) => n + p.needs_you.length, 0);
    status(`🎛️ ${st.list.length} project${st.list.length === 1 ? '' : 's'}${run ? ` · ⚙ ${run} running` : ''}${need ? ` · ✋ ${need} need${need === 1 ? 's' : ''} you` : ''}`);
  }
  async function refreshList() { const r = await call('list'); if (r.ok) st.list = r.projects; drawSide(); }
  async function refresh() { await refreshList(); if (st.current) await open(st.current.id); else drawAll(); }
  let timer = null;
  function soon() { clearTimeout(timer); timer = setTimeout(() => { if (!panel.hidden) refresh(); }, 250); }
  async function init() {
    const t = await call('templates');
    if (t.ok) { st.templates = t.templates || []; st.kinds = t.kinds || []; }
    await refreshList();
    if (!st.current && st.list.length) { const first = st.list.find((p) => p.needs_you.length) || st.list.find((p) => p.state === 'running') || st.list[0]; await open(first.id); }
    else drawAll();
  }
  if (api && typeof api.onEvent === 'function') api.onEvent((ev) => { hook('event', ev); if (ev && ev.type === 'plan' && st.planning && ev.job === st.planning.job && ev.state !== 'running') followPlan(); soon(); });
  window.stStudio = { open, refresh, state: st, subTab };
})();
