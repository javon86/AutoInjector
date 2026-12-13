'use strict';
/*
 * av-studio.js — the 🧑‍🎨 Avatars tab in the control panel (the engine is av-main.js / av-*.js in main).
 *   left            ＋ create: describe the avatar in your own words → 🧠 Plan with the 3 AIs (vote or merge; which
 *                   AIs help) or start empty; the avatar library below it
 *   📝 Profile      every field, grouped (identity, appearance, personality, background & goals, character sheet,
 *                   voice card, 🔒 never changes vs ✨ can change), each showing who wrote it (you or which AI);
 *                   what you type is yours and no AI overwrites it
 *   🧠 Pitches      the AIs' pitches side by side, the votes / the merge / the check; "take this" on any field
 *   🖼 Look         what keeps the face the same (the method in use, what to install for a better one), the reference
 *                   pictures (make candidates, pick front / three-quarter / side, bring your own with consent), the
 *                   gallery with each picture's same-person score
 *   🎬 New picture  outfit, pose, place, expression, camera, lighting, style, aspect → av:render
 *   👗 Presets      the avatar's saved outfits, poses and places
 *   🔗 Used in      where the avatar is used; send it to a book / a YouTube channel, bring a picture to life
 * Talks only to window.api.av. Every text the user or an AI wrote is shown with textContent (never as HTML).
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const api = (window.api && window.api.av) || null;
  if (!$('avatars-tab')) return;

  // the views are the sub-tab buttons in controls.html (📝 … 🗂 Sheets & tools, 🎙 Interview …); a part that adds its own
  // button later (🕘 History / 🩺 Check in av-keep-ui.js, ✨ Alive in av-alive-ui.js) shows and hides its own panel
  const VIEWS = [...document.querySelectorAll('#avatars-tab [role="tab"][id^="av-sub-"]')].map((b) => b.id.slice(7)).filter((w) => document.getElementById(`av-view-${w}`));
  const AIS = [['chatgpt', 'ChatGPT'], ['claude', 'Claude'], ['gemini', 'Gemini'], ['local', '🎩 Alfred\'s local AI']];
  const POSES = ['standing, relaxed', 'sitting on a chair', 'walking towards the camera', 'arms crossed', 'waving', 'running', 'looking over the shoulder', 'hands in pockets', 'leaning on a wall', 'kneeling'];
  const EXPRESSIONS = ['neutral', 'smiling', 'laughing', 'serious', 'thoughtful', 'surprised', 'angry', 'sad', 'determined', 'shy'];
  const CAMERAS = ['portrait (head and shoulders)', 'close-up of the face', 'half body', 'full body', 'from a low angle', 'from a high angle', 'side profile', 'three-quarter view'];
  const LIGHTING = ['soft daylight', 'golden hour', 'studio light', 'night, city lights', 'candle light', 'overcast', 'dramatic, high contrast'];
  const STYLES = ['photo', 'cinematic', 'digital painting', 'anime', 'comic book', 'watercolour', '3D render', 'oil painting'];
  const ASPECTS = [['portrait', 'Portrait (2:3)'], ['square', 'Square (1:1)'], ['landscape', 'Landscape (3:2)'], ['wide', 'Wide (16:9)'], ['tall', 'Tall (9:16)']];
  const VIEW_LABEL = { front: 'Front', 'three-quarter': 'Three-quarter', side: 'Side', body: 'Full body', other: 'Other' };
  const PRESET_LABEL = { wardrobe: ['👗 Outfits', 'outfit'], poses: ['🧍 Poses', 'pose'], places: ['🏞 Places', 'place'] };
  const USE_LABEL = { book: '📖 Book', youtube: '📺 YouTube', images: '🎨 Images', video: '🎬 Video' };
  const STEP_LABEL = { starting: 'Starting…', pitching: '🧠 The AIs are each writing a profile…', voting: '🗳 The AIs are ranking each other\'s profiles…', merging: '🧩 Merging the best of each…', writing: '✍ Writing the profile…', checking: '🔎 Checking…', making: '🖼 Making reference pictures…', rendering: '🎬 Making the picture…', 're-rolling': '🔁 Not the same person — making it again…', animating: '🎬 Bringing it to life…', done: 'Done' };
  Object.assign(STEP_LABEL, (window.AvSheetsUI && window.AvSheetsUI.STEPS) || {}); // 🗂 av-sheets-ui.js's steps
  const st = { loaded: false, view: 'profile', avatars: [], fields: [], groups: [], who: {}, current: null, caps: null, status: null, running: {}, ended: {} };

  async function call(fn, ...args) {
    if (!api || typeof api[fn] !== 'function') return { ok: false, error: 'NO_API', message: 'This part of the app is not available (restart AutoInjector).' };
    try { return (await api[fn](...args)) || { ok: false }; } catch (e) { return { ok: false, error: 'ERROR', message: String((e && e.message) || e) }; }
  }
  /** h('div', { class, id, onclick, … }, child, 'text', …) — text children become text nodes. */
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
  const card = (title, ...kids) => h('div', { class: 'sd-card', style: 'margin-bottom:10px;' }, title ? h('h3', {}, title) : null, ...kids);
  const btn = (label, onclick, attrs) => h('button', Object.assign({ type: 'button', onclick }, attrs || {}), label);
  const options = (list, cur) => list.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return h('option', { value: v, selected: v === cur }, l); });
  function notice(text, tone) {
    const n = $('av-notice'); if (!n) return;
    n.textContent = ''; n.hidden = !text; n.dataset.tone = tone || 'ok';
    if (text) n.append(h('span', { style: 'flex:1 1 auto;' }, text), h('button', { type: 'button', 'aria-label': 'Close', onclick: () => { n.hidden = true; } }, '✕'));
  }
  function say(r, okText) { if (r && r.ok) { if (okText || r.message) notice(okText || r.message, 'ok'); } else notice((r && (r.message || r.error)) || 'That didn\'t work.', 'error'); return r; }
  const whoLabel = (w) => (w === 'user' ? '✍ You' : `🤖 ${st.who[w] || w}`);
  const fieldId = (p) => `av-f-${p.replace(/[._]/g, '-')}`;
  const getPath = (o, p) => p.split('.').reduce((x, k) => (x && typeof x === 'object' ? x[k] : undefined), o);
  function setPath(o, p, v) { const ks = p.split('.'); let x = o; for (const k of ks.slice(0, -1)) { if (!x[k] || typeof x[k] !== 'object') x[k] = {}; x = x[k]; } x[ks[ks.length - 1]] = v; }
  function valueText(f, v) {
    if (f.kind === 'rels') return (Array.isArray(v) ? v : []).map((r) => [r.with, r.tension, r.history].filter(Boolean).join(' — ')).join('\n');
    if (f.kind === 'list') return (Array.isArray(v) ? v : []).join('\n');
    return v == null ? '' : String(v);
  }
  function textValue(f, t) {
    const lines = String(t || '').split('\n').map((x) => x.trim()).filter(Boolean);
    if (f.kind === 'rels') return lines.map((l) => { const [w, tension, ...hist] = l.split(/\s+[—–-]\s+/); return { with: w || '', tension: tension || '', history: hist.join(' — ') }; });
    if (f.kind === 'list') return lines;
    return String(t || '').trim();
  }
  const when = (iso) => { if (!iso) return ''; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };

  // extra parts (av-<x>-ui.js) decorate the views — ONE hook list: window.avStudioHooks.push(x) (before or after this
  // file loads) or window.avStudio.extend(x), with x = { side(el, st), view(el, avatar, viewName, st), figure(fig, render, st),
  // event(ev, st) }. view is called after the built-in view is drawn (avatar = null when none is open: say so or skip).
  window.avStudioHooks = window.avStudioHooks || [];
  function hook(kind, ...args) { for (const x of window.avStudioHooks) { try { if (x && typeof x[kind] === 'function') x[kind](...args, st); } catch (_) {} } }
  function extend(x) { if (x && typeof x === 'object' && !window.avStudioHooks.includes(x)) window.avStudioHooks.push(x); return x; }

  // ------------------------------------------------------------ the tab
  const OTHER = [['tab-app-main', 'wrap'], ['tab-app-akowe', 'akowe-tab'], ['tab-app-images', 'images-tab'], ['tab-app-video', 'video-tab'], ['tab-app-youtube', 'youtube-tab']];
  function showTab() {
    document.body.dataset.appTab = 'avatars';
    for (const [b, p] of OTHER) { if ($(b)) $(b).setAttribute('aria-selected', 'false'); if (p !== 'wrap' && $(p)) $(p).hidden = true; }
    $('tab-app-avatars').setAttribute('aria-selected', 'true');
    $('avatars-tab').hidden = false;
    try { if (window.api && window.api.akoweTab) window.api.akoweTab(false); } catch (_) {}
    if (!st.loaded) { st.loaded = true; init(); } else refresh();
  }
  function hideTab() { $('avatars-tab').hidden = true; $('tab-app-avatars').setAttribute('aria-selected', 'false'); }
  window.avShowTab = showTab;
  $('tab-app-avatars').addEventListener('click', showTab);
  for (const [b] of OTHER) if ($(b)) $(b).addEventListener('click', () => { if (!$('avatars-tab').hidden) hideTab(); });
  // another tab shown by code (arrow keys, the wizard, Alfred): hide this one
  try { new MutationObserver(() => { if (document.body.dataset.appTab !== 'avatars' && !$('avatars-tab').hidden) hideTab(); }).observe(document.body, { attributes: true, attributeFilter: ['data-app-tab'] }); } catch (_) {}

  function subTab(which) {
    st.view = which;
    for (const w of VIEWS) { $(`av-sub-${w}`).setAttribute('aria-selected', String(w === which)); $(`av-view-${w}`).hidden = w !== which; }
    renderView();
  }
  for (const w of VIEWS) $(`av-sub-${w}`).addEventListener('click', () => subTab(w));
  $('av-view-profile').addEventListener('input', (e) => { if (e.target && e.target.dataset && e.target.dataset.path || (e.target && e.target.id === 'av-name')) st.dirty = true; });

  async function init() {
    if (api && typeof api.onEvent === 'function') api.onEvent(onEvent);
    await refresh();
  }
  async function refresh() {
    const [l, s] = await Promise.all([call('list'), call('status')]);
    if (l.ok) { st.avatars = l.avatars || []; st.fields = l.fields || []; st.groups = l.groups || []; st.who = l.who || {}; }
    else say(l);
    st.status = s.ok ? s : null;
    if (st.current) { const g = await call('get', st.current.id); st.current = g.ok ? g.avatar : null; }
    renderStatus(); renderSide();
    if (!(st.view === 'profile' && st.dirty)) renderView(); // never wipe a profile the user is still typing in
  }
  async function open(id) {
    const g = await call('get', id);
    if (!g.ok) return say(g);
    st.current = g.avatar;
    renderSide(); renderView();
    return g;
  }
  function renderStatus() {
    const s = st.status;
    const runningText = Object.values(st.running).map((j) => STEP_LABEL[j.step] || j.step).filter(Boolean)[0];
    $('av-status').textContent = runningText || (s ? `${s.count} avatar${s.count === 1 ? '' : 's'} · ${s.renders} picture${s.renders === 1 ? '' : 's'}${s.look ? '' : ' · pictures not set up yet'}` : 'Avatars');
  }
  function onEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    hook('event', ev);
    if (ev.job) {
      if (ev.state === 'running') st.running[ev.job] = { step: ev.step, id: ev.id, type: ev.type };
      else {
        delete st.running[ev.job];
        st.ended[ev.job] = true;
        if (ev.message || ev.state === 'failed') notice(ev.message || 'That didn\'t work.', ev.ok ? 'ok' : 'error');
        if (ev.type === 'plan' && ev.ok && ev.created && st.createText != null) { // the new avatar exists now: its words may go
          const box = $('av-create-text');
          if (box && box.value === st.createText) box.value = '';
          st.createText = null;
        }
        if (ev.id && (!st.current || st.current.id === ev.id || ev.created) && ev.type === 'plan' && ev.ok) { open(ev.id).then(() => { if (st.view === 'profile') subTab('pitches'); }); }
        refresh();
      }
      renderStatus();
    }
  }

  // ------------------------------------------------------------ the left side: create + the library
  function renderSide() {
    const side = $('av-side');
    // keep what the user was typing / ticking while the list refreshes
    const keep = { text: $('av-create-text') ? $('av-create-text').value : '', mode: $('av-plan-mode') ? $('av-plan-mode').value : 'vote', ais: AIS.map(([w]) => w).filter((w) => $(`av-ai-${w}`)).reduce((o, w) => Object.assign(o, { [w]: $(`av-ai-${w}`).checked }), {}) };
    side.textContent = '';
    const text = h('textarea', { id: 'av-create-text', rows: '4', value: keep.text, placeholder: 'Describe your avatar in your own words: who they are, how they look, anything you already know…' });
    const mode = h('select', { id: 'av-plan-mode', 'aria-label': 'How the AIs decide' }, options([['vote', '🗳 Each pitches, then they vote (never for their own)'], ['merge', '🧩 Merge the best of each']], keep.mode));
    const aiBoxes = AIS.map(([w, l]) => h('label', { style: 'display:inline-flex;gap:4px;align-items:center;margin-right:8px;font-size:12px;' }, h('input', { type: 'checkbox', id: `av-ai-${w}`, checked: w in keep.ais ? keep.ais[w] : w !== 'local' || !!(st.status && st.status.ai && st.status.ai.local && !(st.status.ai.panes || []).length) }), l));
    side.append(card('＋ A new avatar', text,
      h('label', { class: 'sd-l', for: 'av-plan-mode' }, 'How the AIs decide'), mode,
      h('div', { style: 'margin:6px 0;' }, h('span', { class: 'sd-l', style: 'display:block;' }, 'Who helps'), ...aiBoxes),
      h('div', { class: 'sd-row' }, btn('🧠 Plan with the 3 AIs', () => plan(null), { id: 'btn-av-plan', class: 'primary' }), btn('＋ Start empty', newEmpty, { id: 'btn-av-new' })),
      h('div', { style: 'margin-top:6px;' }, btn('📥 Bring in a character from a book', fromBook, { id: 'btn-av-from-book' })),
      h('div', { id: 'av-from-book-box' })));
    const list = h('div', { class: 'av-list', id: 'av-list', role: 'list' });
    if (!st.avatars.length) list.append(h('p', { style: 'opacity:.7;margin:4px 0;' }, 'No avatars yet. Describe one above.'));
    for (const a of st.avatars) {
      const pic = a.picture_url ? h('img', { src: a.picture_url, alt: '' }) : h('span', { class: 'av-noimg', 'aria-hidden': 'true' }, '🧑‍🎨');
      list.append(h('button', { class: 'av-item', 'data-id': a.id, role: 'listitem', 'aria-current': String(!!(st.current && st.current.id === a.id)), onclick: () => open(a.id) },
        pic, h('span', {}, h('b', {}, a.name), h('small', {}, [a.role, `${a.filled}/${a.fields} fields`, a.renders ? `${a.renders} picture${a.renders === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ')))));
    }
    side.append(card('Your avatars', list));
    hook('side', side);
  }
  function chosenAis() { return AIS.map(([w]) => w).filter((w) => $(`av-ai-${w}`) && $(`av-ai-${w}`).checked); }
  async function plan(id) {
    const text = id ? ($('av-replan-text') ? $('av-replan-text').value : '') : $('av-create-text').value;
    const ais = chosenAis();
    if (!ais.length) return notice('Tick at least one AI to help.', 'error');
    if (!id) st.createText = text; // cleared from the box only when the plan WORKED (onEvent) — never lost on a failure
    const r = await call('plan', { id: id || undefined, text, mode: $('av-plan-mode') ? $('av-plan-mode').value : 'vote', ais });
    if (!r.ok) return say(r);
    if (r.job && st.ended[r.job]) { await refresh(); renderStatus(); return r; } // it already finished (a quick failure): its own message stays
    if (r.job) st.running[r.job] = { step: 'starting', id: r.id, type: 'plan' };
    notice(r.message || 'The AIs are planning.', 'ok');
    await refresh();
    if (r.id) await open(r.id);
    renderStatus();
    return r;
  }
  async function newEmpty() {
    const text = $('av-create-text').value.trim();
    const r = await call('save', { name: text.split('\n')[0].slice(0, 80) || 'New avatar' });
    if (!say(r, 'A new avatar — fill in what you know.').ok) return;
    $('av-create-text').value = '';
    st.current = r.avatar;
    await refresh();
    subTab('profile');
  }
  async function fromBook() {
    const box = $('av-from-book-box'); box.textContent = '';
    const r = await call('fromBook', {});
    if (r.error !== 'NEED_BOOK') return say(r);
    if (!r.books || !r.books.length) return say(r);
    const sel = h('select', { id: 'av-from-book-pick', 'aria-label': 'Book' }, options(r.books.map((b) => [b.pid, b.title])));
    const rid = h('input', { type: 'text', id: 'av-from-book-character', placeholder: 'The character\'s name in that book' });
    box.append(sel, rid, btn('📥 Bring in', async () => {
      const x = await call('fromBook', { pid: sel.value, rid: rid.value.trim() });
      if (!say(x, 'Brought in from the book.').ok) return;
      st.current = x.avatar; box.textContent = ''; await refresh();
    }, { id: 'btn-av-from-book-go' }));
  }

  // ------------------------------------------------------------ the views
  function renderView() {
    st.dirty = false;
    for (const w of VIEWS) $(`av-view-${w}`).textContent = '';
    const el = $(`av-view-${st.view}`);
    if (!st.current) { el.append(card(null, h('p', { style: 'opacity:.8;' }, st.avatars.length ? 'Pick an avatar on the left.' : 'Describe your first avatar on the left and press 🧠 Plan with the 3 AIs — or start empty and write it yourself.'))); hook('view', el, null, st.view); return; }
    const view = st.view, a = st.current;
    const own = { profile: viewProfile, pitches: viewPitches, look: viewLook, render: viewRender, presets: viewPresets, used: viewUsed,
      sheets: (e, x) => (window.AvSheetsUI ? window.AvSheetsUI.view(e, x, kit()) : e.append(card(null, h('p', {}, 'Sheets & tools are not in this build.')))) }[view];
    Promise.resolve(own ? own(el, a) : null).then(() => hook('view', el, a, view));
  }

  function viewProfile(el, a) {
    const busy = (a.busy || []).includes('plan');
    el.append(card(null,
      h('div', { class: 'sd-row' }, h('input', { type: 'text', id: 'av-name', value: a.name, 'aria-label': 'Avatar name' }),
        btn('💾 Save', saveProfile, { id: 'btn-av-save', class: 'primary sd-fixed' }), btn('🗑 Remove', removeAvatar, { id: 'btn-av-remove', class: 'sd-fixed' })),
      h('p', { style: 'font-size:12px;opacity:.75;margin:6px 0 0;' }, 'What you type here is yours: the AIs never overwrite it. Each field shows who wrote it.'),
      h('details', { style: 'margin-top:6px;' }, h('summary', {}, '🧠 Ask the AIs to fill the gaps'),
        h('textarea', { id: 'av-replan-text', rows: '2', placeholder: 'Anything to tell them (optional)' }),
        h('div', { class: 'sd-row' }, btn(busy ? '⏳ Planning…' : '🧠 Plan with the 3 AIs', () => plan(a.id), { id: 'btn-av-replan', disabled: busy })))));
    for (const g of st.groups) {
      const fs = st.fields.filter((f) => f.group === g.key);
      const box = card(g.label);
      for (const f of fs) {
        const v = valueText(f, getPath(a.profile, f.path));
        const who = a.sources[f.path];
        const input = f.kind === 'short' ? h('input', { type: 'text', id: fieldId(f.path), value: v, 'data-path': f.path }) : h('textarea', { id: fieldId(f.path), rows: f.kind === 'long' ? '4' : f.kind === 'text' ? '2' : '3', 'data-path': f.path }, v);
        if (f.kind !== 'short') input.value = v;
        box.append(h('div', { class: 'av-field' },
          h('label', { class: 'sd-l', for: fieldId(f.path), title: f.help }, f.locked === true ? '🔒 ' : f.locked === false ? '✨ ' : '', f.label, who ? h('span', { class: 'av-who', 'data-who': who }, whoLabel(who)) : null),
          input));
      }
      el.append(box);
    }
  }
  function formProfile() {
    const p = {};
    for (const f of st.fields) { const i = $(fieldId(f.path)); if (i) setPath(p, f.path, textValue(f, i.value)); }
    return p;
  }
  async function saveProfile() {
    const r = await call('save', { id: st.current.id, name: $('av-name').value, profile: formProfile() });
    if (!say(r, r.ok && r.changed && r.changed.length ? `Saved — ${r.changed.length} field${r.changed.length === 1 ? '' : 's'} now marked as yours.` : 'Saved.').ok) return;
    st.current = r.avatar; st.dirty = false; await refresh();
  }
  async function removeAvatar() {
    if (!window.confirm(`Remove ${st.current.name}? Its folder is kept in "avatars/.removed".`)) return;
    const r = await call('remove', st.current.id);
    if (!say(r, 'Removed.').ok) return;
    st.current = null; await refresh();
  }

  function viewPitches(el, a) {
    const pl = a.plan;
    if (!pl || !Array.isArray(pl.pitches) || !pl.pitches.length) { el.append(card(null, h('p', {}, 'No pitches yet — press 🧠 Plan with the 3 AIs.'))); return; }
    const how = pl.method === 'merge' ? `🧩 ${st.who[pl.winner] || pl.winner} merged the best of each pitch.` : pl.method === 'vote' ? `🗳 ${st.who[pl.winner] || pl.winner}'s pitch won the vote; its gaps came from the others.` : pl.winner ? `✍ ${st.who[pl.winner] || pl.winner} wrote it.` : 'No AI could write a profile.';
    const sum = card('How it was decided', h('p', { id: 'av-plan-how' }, how));
    if (Array.isArray(pl.votes) && pl.votes.length) sum.append(h('ul', { id: 'av-votes' }, pl.votes.map((v) => h('li', {}, `${v.label || v.who}: `, v.ranking && v.ranking.length ? v.ranking.map((w) => st.who[w] || w).join(' › ') : '(no vote)', v.reason ? ` — ${v.reason}` : ''))));
    if (pl.check) sum.append(h('p', { id: 'av-plan-check' }, pl.check.by ? `🔎 Checked by ${pl.check.label || st.who[pl.check.by] || pl.check.by}: ${pl.check.ok ? 'looks right' : pl.check.ok === false ? 'found problems' : 'no answer'}` : `🔎 ${pl.check.note || 'Nobody checked it.'}`, ...(pl.check.problems || []).map((x) => h('span', { style: 'display:block;font-size:12px;' }, `• ${x}`))));
    el.append(sum);
    const grid = h('div', { class: 'av-pitches', id: 'av-pitch-grid' });
    for (const p of pl.pitches) {
      const c = h('div', { class: 'sd-card av-pitch', 'data-who': p.who, 'data-winner': String(p.who === pl.winner) }, h('h3', {}, `${p.label || st.who[p.who] || p.who}${p.who === pl.winner ? ' ★' : ''}`));
      if (!p.profile) { c.append(h('p', { style: 'opacity:.7;' }, p.error === 'NOT_AVAILABLE' ? 'Not available this time.' : 'No usable answer.')); grid.append(c); continue; }
      for (const f of st.fields) {
        const v = getPath(p.profile, f.path);
        const t = valueText(f, v);
        if (!t) continue;
        const mine = a.sources[f.path] === 'user';
        c.append(h('div', { class: 'av-pf' }, h('b', { style: 'font-size:11.5px;' }, f.label), h('div', { class: 'av-pv' }, t),
          btn(mine ? '✍ yours (kept)' : 'take this', () => take(f.path, p.who), { class: 'av-take', 'data-path': f.path, 'data-from': p.who, disabled: mine, title: mine ? 'You wrote this field yourself — edit it on 📝 Profile to change it' : null })));
      }
      grid.append(c);
    }
    el.append(grid);
  }
  async function take(p, from) {
    const r = await call('save', { id: st.current.id, take: { path: p, from } });
    if (!say(r, 'Taken.').ok) return;
    st.current = r.avatar; renderView();
  }

  async function viewLook(el, a) {
    const capBox = card('What keeps the face the same', h('p', { id: 'av-caps' }, 'Checking…'));
    el.append(capBox);
    const refs = a.look.refs || [];
    const refGrid = h('div', { class: 'av-gallery', id: 'av-refs' });
    for (const r of refs) {
      const view = h('select', { 'aria-label': 'Which view', onchange: (e) => refSet(r.path, { view: e.target.value }) }, options(Object.entries(VIEW_LABEL), r.view));
      refGrid.append(h('figure', {}, h('img', { src: r.url, alt: `${VIEW_LABEL[r.view] || ''} reference` }),
        h('figcaption', {}, r.main ? `★ main ${VIEW_LABEL[r.view] || ''}` : 'candidate', r.own ? ' · your picture' : '', view,
          h('div', { class: 'sd-row' }, btn(r.main ? '☆ Not main' : '★ Use this', () => refSet(r.path, { main: !r.main }), { class: 'av-ref-main' }), btn('✕', () => refSet(r.path, { remove: true }), { 'aria-label': 'Take out this reference' })))));
    }
    if (!refs.length) refGrid.append(h('p', { style: 'opacity:.7;' }, 'No reference pictures yet.'));
    const consent = h('input', { type: 'checkbox', id: 'av-own-consent' });
    const ownView = h('select', { id: 'av-own-view', 'aria-label': 'Which view' }, options(Object.entries(VIEW_LABEL), 'front'));
    el.append(card('Reference pictures (front, three-quarter, side)',
      h('p', { style: 'font-size:12px;opacity:.8;margin:0 0 6px;' }, 'Make a few candidates, then pick the ones that look like your avatar: every new picture keeps that face.'),
      h('div', { class: 'sd-row' }, btn((a.busy || []).includes('refs') ? '⏳ Making…' : '🖼 Make reference pictures', refsMake, { id: 'btn-av-refs-make', disabled: (a.busy || []).includes('refs') })),
      refGrid,
      h('div', { style: 'margin-top:8px;' }, h('label', { style: 'display:flex;gap:6px;align-items:center;font-size:12px;' }, consent, 'This is me, or I have permission from the person in the picture'),
        h('div', { class: 'sd-row' }, ownView, btn('📂 Add my own picture', ownRef, { id: 'btn-av-ref-own', class: 'sd-fixed' })))));
    const gal = h('div', { class: 'av-gallery', id: 'av-gallery' });
    for (const r of (a.renders || []).slice().reverse()) gal.append(renderFigure(r));
    if (!(a.renders || []).length) gal.append(h('p', { style: 'opacity:.7;' }, 'No pictures yet — make one on 🎬 New picture.'));
    el.append(card('Gallery', gal));
    const c = st.caps || await call('capabilities', { id: a.id });
    if (c.ok) st.caps = c;
    const capText = $('av-caps');
    if (capText) {
      capText.textContent = c.ok ? (c.method && c.method !== 'none' ? `In use: ${c.label || c.method}.` : 'No way to keep the same face is set up yet.') : (c.message || 'Could not check.');
      for (const m of (c.missing || [])) capText.after(h('p', { style: 'font-size:12px;margin:4px 0;' }, `• ${m.what}${m.why ? ` — ${m.why}` : ''}${m.install && typeof m.install === 'string' ? ` (${m.install})` : ''}`));
    }
  }
  function renderFigure(r) {
    const s = r.same;
    const score = s && s.score != null ? h('span', { class: 'av-score', 'data-ok': String(s.ok) }, `Same person: ${Math.round(s.score * 100)}%${s.ok === false ? ' ✗' : s.ok ? ' ✓' : ''}`) : h('span', { class: 'av-score' }, s ? 'Same person: couldn\'t check' : 'Not checked'); // null = couldn't check, never 0
    const media = r.video_url ? h('video', { src: r.video_url, controls: true, muted: true }) : h('img', { src: r.url, alt: [r.outfit, r.pose, r.place].filter(Boolean).join(', ') || 'avatar picture' });
    const fig = h('figure', { 'data-render': r.id }, media,
      h('figcaption', {}, score, h('span', { style: 'display:block;opacity:.75;' }, [r.method, r.rerolled ? 'made twice' : null, when(r.at)].filter(Boolean).join(' · ')),
        h('div', { class: 'sd-row' }, btn('🔎 Check', () => sameCheck(r.id), { class: 'av-same' }), btn('🎬 Animate', () => animate(r.id), { class: 'av-animate' }), window.AvSheetsUI ? window.AvSheetsUI.figureTools(r, kit()) : null)));
    hook('figure', fig, r);
    return fig;
  }
  async function refSet(p, extra) { const r = await call('refSet', Object.assign({ id: st.current.id, path: p }, extra)); if (say(r, 'Saved.').ok) { st.current = r.avatar; renderView(); } }
  async function refsMake() { const r = await call('refsMake', { id: st.current.id, count: 4 }); if (say(r, 'Making reference pictures — they show up here.').ok && r.job) { st.running[r.job] = { step: 'making', id: st.current.id, type: 'refs' }; renderStatus(); } }
  async function ownRef() {
    const r = await call('refSet', { id: st.current.id, pick: true, consent: !!$('av-own-consent').checked, view: $('av-own-view').value, main: true });
    if (say(r, 'Added your picture as a reference.').ok) { st.current = r.avatar; renderView(); }
  }
  async function sameCheck(renderId) { const r = await call('sameCheck', { id: st.current.id, render_id: renderId }); if (say(r, r.ok && r.same ? (r.same.score == null ? 'Couldn\'t check this picture.' : `Same person: ${Math.round(r.same.score * 100)}%`) : '').ok) { st.current = r.avatar; renderView(); } }
  async function animate(renderId) { const r = await call('animate', { id: st.current.id, render_id: renderId }); if (say(r, 'Bringing it to life — it shows up in the gallery.').ok && r.job) { st.running[r.job] = { step: 'animating', id: st.current.id, type: 'animate' }; renderStatus(); } }

  function viewRender(el, a) {
    const pick = (id, label, presets, builtIn, ph) => {
      const sel = h('select', { id, 'aria-label': label }, h('option', { value: '' }, '— write your own —'),
        presets.length ? h('optgroup', { label: `${a.name}'s` }, presets.map((p) => h('option', { value: p.id }, p.name))) : null,
        builtIn.length ? h('optgroup', { label: 'Ideas' }, builtIn.map((t) => h('option', { value: t }, t))) : null);
      const txt = h('input', { type: 'text', id: `${id}-text`, placeholder: ph });
      return h('div', {}, h('label', { class: 'sd-l', for: id }, label), sel, txt);
    };
    const simple = (id, label, list) => h('div', {}, h('label', { class: 'sd-l', for: id }, label), h('select', { id }, h('option', { value: '' }, '(any)'), options(list)));
    const busy = (a.busy || []).includes('render');
    el.append(card(`A new picture of ${a.name} — same person, anything else can change`,
      pick('av-r-outfit', '👗 Outfit', a.wardrobe || [], [], 'e.g. a red raincoat and boots'),
      pick('av-r-pose', '🧍 Pose', a.poses || [], POSES, 'e.g. sitting on the stairs, chin in hand'),
      pick('av-r-place', '🏞 Place', a.places || [], [], 'e.g. a rainy market at night'),
      h('div', { class: 'sd-row' }, simple('av-r-expression', '🙂 Expression', EXPRESSIONS), simple('av-r-camera', '📷 Camera', CAMERAS)),
      h('div', { class: 'sd-row' }, simple('av-r-lighting', '💡 Lighting', LIGHTING), simple('av-r-style', '🎨 Style', STYLES), simple('av-r-aspect', '📐 Shape', ASPECTS)),
      h('div', { class: 'sd-row', style: 'margin-top:8px;' }, btn(busy ? '⏳ Making…' : '🎬 Make the picture', doRender, { id: 'btn-av-render', class: 'primary', disabled: busy })),
      h('div', { id: 'av-render-out', style: 'margin-top:8px;' })));
    const last = (a.renders || [])[a.renders.length - 1];
    if (last) $('av-render-out').append(h('div', { class: 'av-gallery' }, renderFigure(last)));
  }
  function picked(id) { const t = $(`${id}-text`) && $(`${id}-text`).value.trim(); return t || ($(id) && $(id).value) || ''; }
  async function doRender() {
    const req = { id: st.current.id };
    for (const k of ['outfit', 'pose', 'place']) { const v = picked(`av-r-${k}`); if (v) req[k] = v; }
    for (const k of ['expression', 'camera', 'lighting', 'style', 'aspect']) { const v = $(`av-r-${k}`).value; if (v) req[k] = v; }
    const r = await call('render', req);
    if (!say(r, 'Making the picture — it shows up here and in the gallery.').ok) return;
    if (r.job) { st.running[r.job] = { step: 'rendering', id: st.current.id, type: 'render' }; renderStatus(); }
  }

  function viewPresets(el, a) {
    const row = h('div', { class: 'av-pitches' });
    for (const kind of ['wardrobe', 'poses', 'places']) {
      const [title, one] = PRESET_LABEL[kind];
      const ul = h('ul', { class: 'av-presets', id: `av-presets-${kind}`, style: 'list-style:none;padding:0;margin:0;' });
      for (const p of a[kind] || []) ul.append(h('li', {}, h('span', {}, h('b', {}, p.name), p.text && p.text !== p.name ? ` — ${p.text}` : ''), btn('✕', () => presetRemove(kind, p.id), { 'aria-label': `Remove ${p.name}` })));
      if (!(a[kind] || []).length) ul.append(h('li', { style: 'opacity:.7;' }, 'None yet.'));
      const name = h('input', { type: 'text', id: `av-preset-${kind}-name`, placeholder: `Name of the ${one}` });
      const text = h('textarea', { id: `av-preset-${kind}-text`, rows: '2', placeholder: `Describe the ${one}` });
      row.append(card(title, ul, name, text, btn('＋ Add', () => presetSave(kind), { id: `btn-av-preset-${kind}` })));
    }
    el.append(row);
  }
  async function presetSave(kind) {
    const r = await call('presetSave', { id: st.current.id, kind, preset: { name: $(`av-preset-${kind}-name`).value, text: $(`av-preset-${kind}-text`).value } });
    if (say(r, 'Saved.').ok) { st.current = r.avatar; renderView(); }
  }
  async function presetRemove(kind, presetId) { const r = await call('presetRemove', { id: st.current.id, kind, preset_id: presetId }); if (say(r, 'Removed.').ok) { st.current = r.avatar; renderView(); } }

  function viewUsed(el, a) {
    const ul = h('ul', { id: 'av-used-list' });
    for (const u of a.used_in || []) ul.append(h('li', {}, `${USE_LABEL[u.kind] || u.kind}: ${u.label || ''}`, u.at ? ` · ${when(u.at)}` : ''));
    if (!(a.used_in || []).length) ul.append(h('li', { style: 'opacity:.7;' }, 'Not used anywhere yet.'));
    const last = (a.renders || [])[a.renders.length - 1];
    el.append(card(`Where ${a.name} is used`, ul,
      h('div', { class: 'sd-row' }, btn('📖 Send to a book', useBook, { id: 'btn-av-use-book' }), btn('📺 Host a YouTube channel', useYoutube, { id: 'btn-av-use-youtube' }),
        btn('🎬 Animate the latest picture', () => (last ? animate(last.id) : notice('Make a picture first (🎬 New picture).', 'error')), { id: 'btn-av-animate' })),
      h('div', { id: 'av-use-box', style: 'margin-top:8px;' })));
  }
  async function useBook() {
    const box = $('av-use-box'); box.textContent = '';
    const r = await call('useBook', { id: st.current.id });
    if (r.error !== 'NEED_BOOK' || !(r.books || []).length) { if (say(r, 'Sent to the book.').ok) { st.current = r.avatar || st.current; renderView(); } return; }
    const sel = h('select', { id: 'av-use-book-pick', 'aria-label': 'Book' }, options(r.books.map((b) => [b.pid, b.title])));
    box.append(sel, btn('📖 Send', async () => { const x = await call('useBook', { id: st.current.id, pid: sel.value, title: sel.selectedOptions[0] && sel.selectedOptions[0].textContent }); if (say(x, 'Sent to the book.').ok) { st.current = x.avatar || st.current; renderView(); } }, { id: 'btn-av-use-book-go' }));
  }
  async function useYoutube() {
    const box = $('av-use-box'); box.textContent = '';
    const r = await call('useYoutube', { id: st.current.id });
    if (r.error !== 'NEED_CHANNEL' || !(r.channels || []).length) { if (say(r, 'Now the channel\'s host.').ok) { st.current = r.avatar || st.current; renderView(); } return; }
    const sel = h('select', { id: 'av-use-yt-pick', 'aria-label': 'Channel' }, options(r.channels.map((c) => [c.id, c.name])));
    box.append(sel, btn('📺 Make host', async () => { const x = await call('useYoutube', { id: st.current.id, channel_id: sel.value, channel_name: sel.selectedOptions[0] && sel.selectedOptions[0].textContent }); if (say(x, 'Now the channel\'s host.').ok) { st.current = x.avatar || st.current; renderView(); } }, { id: 'btn-av-use-yt-go' }));
  }

  // 🗂 what av-sheets-ui.js builds its view with
  function kit() { return { h, card, btn, call, say, notice, options, when, st, open, refresh, renderView, subTab, renderFigure, renderStatus }; }
  window.avStudio = { refresh, open, state: st, subTab, notice, renderView, renderStatus, extend, h, card, btn, options, call, say, when, kit };
})();
