'use strict';
// test/yt-dom-coverage.test.js — 🤖 "Alfred can do everything in the 📺 tab that I can": walks the REAL tab in jsdom
// (controls.html + every yt-*-ui.js module + yt-studio.js, wired through the REAL preload.js to the REAL yt-main.js
// handlers; test/fixtures/yt-dom-harness.js) page by page — Episodes, ✔ Review (an episode open), 📅 Calendar,
// 📡 Channels (a channel, ＋ New channel, 🪪 Profile), 📈 Insight, 🧩 Content, 📖 Books & 🌍 Languages,
// 💬 Comments & phone, 🤖 Autopilot (with a ✨ suggestion open), ⚙ Settings — and checks EVERY button and EVERY input:
//   • a button: clicked → each yt:* channel it calls, with that exact payload, must be one an Alfred yt.* action
//     sends (same channel, every key / constant producible from the action's arguments);
//   • an input: its value is changed, then the buttons of its card are pressed again → the payload that changed
//     (or the call its own change made) must be producible by an Alfred action — i.e. Alfred can set that field;
//   • anything else must be in USER_ONLY (with the reason) or NAV (moves between pages / only shows something).
// Writes are recorded but not carried out (so one click cannot spoil the next); reads run for real.
// Run: node test/yt-dom-coverage.test.js
const appActions = require('../alfred-app-actions');
const harness = require('./fixtures/yt-dom-harness');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
process.on('unhandledRejection', () => {});
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// ---- what is the user's alone (the brief: the OAuth secret / Google sign-in, files from the disk without a path,
// removing a channel — which Alfred can do only with a card, also on Autopilot — and the Autopilot switch itself)
const USER_ONLY = [
  [/^settings:#yt-client-secret$/, 'the Google OAuth client secret — typed by the person, kept sealed (secret-store); Alfred never sees it'],
  [/^settings:#yt-client-id$/, 'the OAuth client id goes with the secret — the person pastes both, then signs in at Google in the browser'],
  [/^settings:#btn-yt-connect$/, 'signing in at Google is the person\'s own browser sign-in (Alfred\'s yt.connect only opens that page; it never types the client)'],
  [/:#yt-pf-upload$/, 'picks a picture from the person\'s disk — Alfred adds one by its path or a 🎨 gallery item (yt.host_picture from)'],
  [/:#yt-pf-import$/, 'picks a profile file from the person\'s disk — Alfred imports by path (yt.profile_copy action import, file)'],
  [/:input\[type=file\]/, 'a file picker on the person\'s disk — Alfred passes paths instead'],
  [/:#btn-yt-ch-remove$/, 'Remove channel: Alfred can (yt.channel_remove) but ALWAYS asks first, also on Autopilot — checked below'],
  [/^autopilot:#yt-ap-(mode-(off|autopilot|roundtable)|cap-.*|local|notify)$/, 'the 🤖 Autopilot / 🗳 Round Table switch and its limits are the user\'s alone (yt:autopilot-set refuses Alfred)'],
  [/^autopilot:#btn-yt-ap-save$/, 'saves the user\'s own Autopilot limits (yt:autopilot-set refuses Alfred)'],
];
// moves between pages / shows something / local-only (no yt:* change to reach)
const NAV = [
  [/:#yt-sub-|:#tab-app-/, 'switches the visible page — Alfred: ui.show_tab'],
  [/:\.yt-item$/, 'opens an item (a channel / an episode) on the page — Alfred reads it with yt.channels / yt.episodes / yt.review'],
  [/:button\[aria-label=Close\]$/, 'closes the notice line'],
  [/#btn-yt-new-channel$/, 'opens an empty channel form — Alfred: yt.channel_save without id'],
  [/#btn-yt-ch-profile$|#yt-pf-back$|#btn-yt-ho-profile$|#btn-yt-lg-profile$|#btn-yt-first-channel$/, 'moves to another page of the tab'],
  [/#yt-pf-copy-desc$/, 'copies the About text to the clipboard (to paste in YouTube Studio) — Alfred reads it with yt.profile'],
  [/#yt-pf-use-sel$/, 'puts the selected words into the 🧠 box — Alfred writes the fact himself (yt.fact_add)'],
  [/#yt-pf-avoid-suggest$/, 'fills the box with the rating\'s suggestions (from yt.profile age.avoid_suggested) — saved with yt.profile_save'],
  [/#yt-pf-gallery$/, 'opens the 🎨 gallery to pick from — Alfred adds a gallery picture by its path (yt.host_picture from)'],
  [/#btn-yt-af-discard$/, 'throws away the suggestion shown (nothing was saved)'],
  [/#yt-rv-video$/, 'the video player'],
  [/"▶ On YouTube"$/, 'opens the video on YouTube in the browser — Alfred gives its link (yt.episodes: youtube.url)'],
  [/^autopilot:#btn-yt-ap-stop-bar$/, '(the bar\'s copy of ⏹ — the same as btn-yt-ap-stop)'],
];
const IGNORABLE_KEYS = new Set(['wait', 'by']);

// ---- what Alfred's actions can send: the payload shape per action (enum values tried one by one)
function shapes(e) {
  const variants = [{}];
  const dummy = (p) => {
    if (!p) return '§S';
    if (p['x-passthrough']) return { '§P': true };
    if (p.type === 'object' && p.properties) { const o = {}; for (const [k, q] of Object.entries(p.properties)) o[k] = dummy(q); o['§O'] = true; return o; }
    if (p.type === 'array') return '§A';
    if (p.type === 'boolean') return '§B';
    if (p.type === 'integer' || p.type === 'number') return 7777;
    return '§S';
  };
  for (const [k, p] of Object.entries(e.args || {})) {
    if (Array.isArray(p.enum)) { const next = []; for (const v of variants) for (const val of p.enum) next.push(Object.assign({}, v, { [k]: val })); variants.splice(0, variants.length, ...next.slice(0, 200)); }
    else for (const v of variants) v[k] = dummy(p);
  }
  const out = [];
  for (const v of variants) { try { const c = e.call(v); if (c && c[0]) out.push(c[0]); } catch (_) {} }
  // a boolean flag that picks a branch (yt.host_picture test / remove …): also try each argument alone
  for (const k of Object.keys(e.args || {})) { const a = {}; for (const r of e.required || []) a[r] = dummy(e.args[r]); a[k] = dummy(e.args[k]); if (a[k] === '§B') a[k] = true; try { const c = e.call(a); if (c && c[0]) out.push(c[0]); } catch (_) {} }
  return out;
}
function match(shape, v) {
  if (isObj(shape) && shape['§P'] && !Object.keys(shape).some((k) => k !== '§P')) return true;
  if (shape === '§S') return typeof v === 'string' || typeof v === 'number' || v === null;
  if (shape === '§B') return typeof v === 'boolean';
  if (shape === '§A') return Array.isArray(v);
  if (shape === 7777) return typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) || v === null;
  if (isObj(shape)) {
    if (!isObj(v)) return false;
    for (const [k, x] of Object.entries(v)) {
      if (IGNORABLE_KEYS.has(k) || x === undefined || (x === null && !(k in shape))) continue;
      if (!(k in shape)) { if (shape['§P']) continue; return false; }
      if (!match(shape[k], x)) return false;
    }
    return true;
  }
  return String(shape) === String(v);
}
// the same handler takes two shapes: the tab's { channel: {…} } and Alfred's flat channel (yt-main.js), …
function normalize(ch, p) {
  let x = isObj(p) ? Object.assign({}, p) : {};
  if (ch === 'yt:channel-save' && isObj(x.channel)) x = Object.assign({}, x.channel);
  if (ch === 'yt:profile-save' && !isObj(x.profile)) { const prof = Object.assign({}, x); delete prof.channel_id; x = { channel_id: x.channel_id, profile: prof }; }
  return x;
}
const ACTIONS_BY_CH = {};
for (const e of appActions.ACTIONS.filter((a) => a.channel && /^yt:/.test(a.channel))) (ACTIONS_BY_CH[e.channel] = ACTIONS_BY_CH[e.channel] || []).push({ e, shapes: shapes(e) });
function reach(ch, payload) {
  const list = ACTIONS_BY_CH[ch] || [];
  const p = normalize(ch, payload);
  // the episode actions send the id under both names (yt-main.js reads either)
  const variants = [p];
  if (p.id && p.episode_id === undefined) variants.push(Object.assign({ episode_id: p.id }, p));
  if (p.id && p.episode_id === p.id) { const q = Object.assign({}, p); delete q.episode_id; variants.push(q); }
  for (const { e, shapes: sh } of list) for (const s of sh) for (const v of variants) if (match(s, v)) return e.id;
  return null;
}

(async () => {
  const t = await harness.build({ prefix: 'yt-dom-cov-' });
  const { $, d, w, calls, handlers } = t;
  const READS = new Set(); // a call is a read when an Alfred read-only action sends it
  const isRead = (ch, p) => (ACTIONS_BY_CH[ch] || []).some(({ e, shapes: sh }) => !e.changes && sh.some((s) => match(s, normalize(ch, p))));
  // writes are recorded, not carried out (a click cannot spoil the next one); reads (and ✨ suggest, AI only) run for real
  const REAL_WRITES = new Set(['yt:autofill']);
  for (const ch of Object.keys(handlers)) {
    const real = handlers[ch];
    handlers[ch] = async (ev, p) => {
      if (isRead(ch, p) || REAL_WRITES.has(ch)) { READS.add(ch); return real(ev, p); }
      if (ch === 'yt:channel-save') { const cur = t.app.store.getChannel(t.chId); return { ok: true, channel: cur, stubbed: true }; }
      return { ok: true, stubbed: true, started: true, message: 'ok (test: not carried out)' };
    };
  }
  w.confirm = () => true; w.prompt = () => 'Answer';
  const results = { buttons: 0, inputs: 0, reached: 0, user: 0, nav: 0 };
  const problems = [];
  const seenKeys = new Set();
  const viewRoot = () => d.getElementById('youtube-tab');

  function keyOf(page, el) {
    if (el.id) return `${page}:#${el.id}`;
    if (el.type === 'file') return `${page}:input[type=file]`;
    if (el.classList && el.classList.contains('yt-item')) return `${page}:.yt-item`;
    if (el.getAttribute('aria-label') === 'Close') return `${page}:button[aria-label=Close]`;
    const data = [...el.attributes].filter((a) => a.name.startsWith('data-')).map((a) => `[${a.name}=${a.value}]`).join('');
    const text = (el.textContent || el.getAttribute('aria-label') || el.title || el.placeholder || el.name || (el.querySelector && el.querySelector('img') ? 'img' : '')).trim().replace(/\s+/g, ' ').slice(0, 40);
    return `${page}:${el.tagName.toLowerCase()}${data}${el.type ? `(${el.type})` : ''}"${text}"`;
  }
  const classify = (key) => { for (const [re, why] of USER_ONLY) if (re.test(key)) return { kind: 'user', why }; for (const [re, why] of NAV) if (re.test(key)) return { kind: 'nav', why }; return null; };
  const viewNow = () => { const v = [...d.querySelectorAll('[id^="yt-view-"]')].find((x) => !x.hidden); return v ? v.id : ''; };
  function controls(root) { return [...root.querySelectorAll('button, input, select, textarea, video')].filter((e) => !e.closest('[hidden]')); }
  function container(el) { return el.closest('section, .sd-card, details, li, fieldset, form, .yt-form') || el.parentElement; }
  async function press(el) { const n = calls.length; el.disabled = false; el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await t.settle(60, 6000); return calls.slice(n).filter((c) => /^yt:/.test(c.ch)); }
  function mutate(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'select') { if (el.options.length < 2) return false; el.selectedIndex = (el.selectedIndex + 1) % el.options.length; return true; }
    if (el.type === 'checkbox') { el.checked = !el.checked; return true; }
    if (el.type === 'radio') { if (el.checked) { const other = [...d.getElementsByName(el.name)].find((x) => x !== el); if (other) other.checked = true; } else el.checked = true; return true; }
    if (el.type === 'number') { const max = el.max !== '' ? Number(el.max) : Infinity; const min = el.min !== '' ? Number(el.min) : -Infinity; let v = Number(el.value || 0) + 1; if (v > max) v -= 2; if (v < min) v = min; el.value = String(v); return true; }
    if (el.type === 'datetime-local') { el.value = '2031-05-06T07:08'; return true; }
    if (el.type === 'time') { el.value = '10:45'; return true; }
    if (el.type === 'color') { el.value = el.value === '#123456' ? '#654321' : '#123456'; return true; }
    if (el.type === 'file') return false;
    el.value = `${el.value || ''}${tag === 'textarea' ? '\nzq word = zed' : ' zqx'}`.replace(/^ /, ''); return true;
  }
  const fire = (el) => { el.dispatchEvent(new w.Event('input', { bubbles: true })); el.dispatchEvent(new w.Event('change', { bubbles: true })); };
  const sameCall = (a, b) => a.ch === b.ch && JSON.stringify(a.payload) === JSON.stringify(b.payload);

  async function checkCalls(key, got, what) {
    const bad = [];
    for (const c of got) { const by = reach(c.ch, c.payload); if (!by) bad.push(`${c.ch} ${JSON.stringify(normalize(c.ch, c.payload)).slice(0, 220)}`); }
    if (bad.length) problems.push(`${key} (${what}): no Alfred action sends ${bad.join(' | ')}`);
    return !bad.length;
  }

  /** one page: every button, then every input */
  async function walkPage(page, open) {
    await open();
    const home = viewNow();
    const root = viewRoot();
    const baseline = new Map(); // button key → its calls with the values as shown
    const buttons = controls(root).filter((e) => e.tagName === 'BUTTON' || e.tagName === 'VIDEO');
    const doneButtons = new Set();
    for (let i = 0; i < 400; i++) {
      const el = controls(viewRoot()).filter((e) => e.tagName === 'BUTTON' || e.tagName === 'VIDEO').find((b) => !doneButtons.has(keyOf(page, b)) && !(b.closest('[hidden]')));
      if (!el) break;
      const key = keyOf(page, el); doneButtons.add(key);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key); results.buttons++;
      const cls = classify(key);
      if (cls) { results[cls.kind]++; continue; }
      if (el.tagName === 'VIDEO') continue;
      let got = await press(el);
      if (!got.length && viewRoot().contains(el)) { // it needs words first (🧠 Remember this …): fill the empty boxes around it
        for (const x of (el.closest('section, .sd-card, details, li, div') || el.parentElement).querySelectorAll('input[type=text], textarea')) if (!x.value) { x.value = 'zqx words'; fire(x); }
        got = await press(el);
      }
      if (!got.length) { // a button that only picks something on the page (a thumbnail …): like an input
        const ok = await localCheck(page, open, key, el, true);
        await open();
        if (!ok || !ok.length) { problems.push(`${key}: the button calls no yt:* channel and is not listed as user-only / page navigation`); continue; }
        if (await checkCalls(key, ok, 'picker')) results.reached++;
        continue;
      }
      baseline.set(key, got);
      if (await checkCalls(key, got, 'button')) results.reached++;
      if (!viewRoot().contains(el) || viewNow() !== home) await open(); // it redrew the page / moved to another page
    }
    void buttons;
    // inputs: changed, then the buttons around it pressed again (the nearest card first, then wider) → the call that changed
    const doneInputs = new Set();
    for (let i = 0; i < 600; i++) {
      const el = controls(viewRoot()).filter((e) => e.tagName !== 'BUTTON' && e.tagName !== 'VIDEO').find((x) => !doneInputs.has(keyOf(page, x)) && !(x.closest('[hidden]')));
      if (!el) break;
      const key = keyOf(page, el); doneInputs.add(key);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key); results.inputs++;
      const cls = classify(key);
      if (cls) { results[cls.kind]++; continue; }
      const ok = await localCheck(page, open, key, el, null);
      await open(); // the values back as saved
      if (ok === null) { problems.push(`${key}: changing it changed no yt:* call (no button around it sends it) — not reachable`); continue; }
      if (!ok.length || await checkCalls(key, ok, 'input')) results.reached++;
    }
  }
  /** change one control (an input, or a button that only picks something on the page), press the buttons around it
   *  again → the yt:* calls that changed (null = none) */
  const baselines = new Map(); // writes are not carried out, so a card's calls with the saved values are always the same
  async function localCheck(page, open, key, el, pick) {
    const found = () => controls(viewRoot()).find((x) => keyOf(page, x) === key);
    const fillEmpty = () => { const c0 = found(); if (!c0) return; const box = c0.closest('section, .sd-card, details') || c0.parentElement; for (const x of box.querySelectorAll('input[type=text], textarea')) if (!x.value && x !== c0 && !x.closest('[hidden]')) { x.value = 'zqx words'; fire(x); } };
    const pressKeys = async (bk, apply) => { const out = []; for (const k of bk) { fillEmpty(); if (apply) apply(); const b = controls(viewRoot()).find((x) => x.tagName === 'BUTTON' && keyOf(page, x) === k); if (b) out.push(...(await press(b))); } return out; };
    const other = () => { const c0 = found(); if (pick && c0 && c0.getAttribute('aria-pressed') === 'true') { const sib = [...c0.parentElement.querySelectorAll('button')].find((b) => b !== c0); if (sib) sib.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
    // 1. its own change (a channel picker, a radio that saves at once …)
    await open();
    let cur = found(); if (!cur) return null;
    let n = calls.length;
    let want = null;
    const change = (c) => { if (pick) c.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); else { if (!mutate(c)) return false; fire(c); } want = { value: c.value, checked: c.checked, idx: c.selectedIndex }; return true; };
    if (!pick) { if (!change(cur)) return []; await t.settle(60, 6000); } // (a one-choice select: nothing to set)
    const direct = calls.slice(n).filter((c) => /^yt:/.test(c.ch));
    // (a read that only redraws the page does not count — the new value must be in it, or it must be a change)
    const val = pick || cur.type === 'checkbox' || cur.type === 'radio' ? null : String(cur.value || '');
    if (!pick && direct.some((c) => !isRead(c.ch, c.payload) || (val && String(JSON.stringify(c.payload ?? null)).includes(JSON.stringify(val).slice(1, -1))))) return direct;
    // 2. the buttons around it, nearest first
    let tried = 0;
    for (const level of levels(el)) {
      if (tried++ > 3) break;
      const bk = level.map((b) => keyOf(page, b));
      const sig = `${page}|${pick ? key : ''}|${bk.join('|')}`;
      let before = baselines.get(sig);
      if (!before) { await open(); before = await pressKeys(bk, pick ? other : null); baselines.set(sig, before); }
      await open();
      cur = found(); if (!cur) break;
      n = calls.length;
      change(cur);
      await t.settle(60, 6000);
      const reapply = () => { const e2 = found(); if (!e2) return; if (pick) { if (e2.getAttribute('aria-pressed') !== 'true') e2.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); return; } if (e2.type === 'checkbox' || e2.type === 'radio') { if (e2.checked !== want.checked) { e2.checked = want.checked; fire(e2); } } else if (e2.tagName === 'SELECT') { if (e2.selectedIndex !== want.idx) { e2.selectedIndex = want.idx; fire(e2); } } else if (e2.value !== want.value) { e2.value = want.value; fire(e2); } };
      const after = await pressKeys(bk, reapply);
      const changed = after.filter((c) => !before.some((b0) => sameCall(b0, c)));
      if (changed.length) return changed;
    }
    return null;
  }
  /** the buttons around an input, nearest first: each wider ancestor that brings new (pressable) buttons */
  function levels(el) {
    const out = []; let seen = 0;
    for (let a = el.parentElement; a && a !== viewRoot(); a = a.parentElement) {
      const bs = [...a.querySelectorAll('button')].filter((b) => !b.closest('[hidden]') && !classify(keyOf('x', b)) && !/yt-item/.test(b.className));
      if (bs.length > seen) { out.push(bs); seen = bs.length; }
      if (a.id && /^yt-view-/.test(a.id)) break;
    }
    return out;
  }

  const sub = async (name) => { $(`yt-sub-${name}`).click(); await t.settle(); };
  const tryClick = async (sel) => { const e = typeof sel === 'string' ? d.querySelector(sel) : sel; if (e) { e.click(); await t.settle(); } };
  const PAGES = [
    ['episodes', () => sub('episodes')],
    ['review', async () => { await sub('review'); }],
    ['calendar', () => sub('calendar')],
    ['channel', async () => { await sub('channels'); await tryClick('#yt-view-channels .yt-item'); }],
    // a new channel needs a name before ＋ Make channel saves it (report #6) — typed here as a person would
    ['new-channel', async () => { await sub('channels'); await tryClick('#btn-yt-new-channel'); const n = d.getElementById('yt-ch-name'); if (n && !n.value) { n.value = 'zqx channel'; fire(n); } }],
    ['profile', async () => { await sub('channels'); await tryClick('#yt-view-channels .yt-item'); if (w.ytOpenProfile) { w.ytOpenProfile(t.chId); await t.settle(); } }],
    ['insight', () => sub('insight')],
    ['content', () => sub('content')],
    ['books', () => sub('books')],
    ['engage', () => sub('engage')],
    ['autopilot', async () => { await sub('autopilot'); const b = $('btn-yt-af-suggest'); if (b && !$('btn-yt-af-apply')) { $('yt-af-idea').value = 'deep-sea creatures for teens'; b.click(); await t.until(() => $('btn-yt-af-apply'), 15000); await t.settle(); } }],
    ['settings', () => sub('settings')],
  ];
  // the fake AI answers ✨ suggestions too (the harness answers the rest)
  const only = process.env.COV_PAGES ? process.env.COV_PAGES.split(',') : null;
  for (const [page, open] of PAGES) {
    if (only && !only.includes(page)) continue;
    console.log(`\n== ${page} ==`);
    const before = problems.length;
    await walkPage(page, open);
    assert(problems.length === before, `${page}: every button and input is reachable by an Alfred yt.* action (or listed)${problems.length > before ? `\n      ${problems.slice(before).join('\n      ')}` : ''}`);
  }

  console.log('\n== totals ==');
  if (!only) assert(results.buttons > 120 && results.inputs > 150, `walked ${results.buttons} buttons and ${results.inputs} inputs (${results.reached} reached through Alfred, ${results.user} user-only, ${results.nav} page navigation)`);
  const userOnly = USER_ONLY.map(([, why]) => why);
  assert(userOnly.length === 9 && userOnly.every((x) => /secret|sign|disk|Remove channel|OAuth|Autopilot/.test(x)), 'user-only is only: the OAuth client + Google sign-in, files from the disk without a path, Remove channel (asks first), the Autopilot switch');
  const rm = appActions.get('yt.channel_remove');
  assert(rm && rm.changes && !rm.allowAlways && JSON.stringify(rm.call({ channel_id: 'ch-1' })) === JSON.stringify([{ id: 'ch-1', remove: true }]), 'Remove channel: Alfred\'s yt.channel_remove sends the tab\'s own payload and is never "always allowed"');
  const ap = require('../yt-autopilot');
  assert(!ap.POLICY['yt.channel_remove'] && !ap.POLICY['yt.connect'] && !ap.POLICY['yt.disconnect'] && !ap.POLICY['yt.settings_save'] && !ap.POLICY['yt.profile_copy'], '…and is never done without a card on Autopilot (nor connect / disconnect / app-wide settings / import)');
  t.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
