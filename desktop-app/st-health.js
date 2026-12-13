'use strict';
/*
 * st-health.js — 🩺 Studio health: ONE ✅ / ⚠️ / ❌ list across every part of the studio, each with the one thing to do.
 *
 * Nothing is checked twice here. Every row comes from a part's OWN status / self-test, asked through its existing IPC
 * channel (the same handlers the buttons call — main.js hands in alfred-main's invokeChannel):
 *
 *   AI lanes ........ lanes:status (when the 🔀 lanes module is in the app) — else the ✅ checklist's pane rows
 *   checklist ....... ease:checklist  (AI panes, Akọwe, Alfred's AI / Ollama, Claude Code, Stable Diffusion, video
 *                                      engine, voice engine, content folder, free disk — ease.js builds those rows)
 *   face add-ons .... av:capabilities (the best face-keeping method this SD set-up has, and what would do better)
 *   cut-out add-on .. av:tools        (the background-removal route)
 *   ffmpeg, YouTube . yt:status       (media.ffmpeg, upload.configured / connected)
 *   phone ........... phoneapp:status
 *   health watch .... health:status   (what the 🩺 watch found in its last look)
 *   self-test ....... mediatest:status (the last 🩺 pictures & video self-test)
 *
 *   collect({ invoke, timeoutMs }) -> snap        (each part with its own time limit; a part that is missing or slow
 *                                                   becomes "not sure", never an error)
 *   buildHealth(snap, now) -> { ok, rows, counts, summary, verdict, checkedAt }
 *   createHealth({ invoke, log }) -> { check(opts) }   (a 5-second cache unless opts.fresh)
 *
 * Row: { id, part, title, status: 'ok'|'warn'|'bad', icon, text, code, todo?: { label, action, args } }
 * `todo` uses the ✅ checklist's fix format ({ label, action, args }: 'tab', 'wizard', 'pane-open', or an ease:fix
 * action), so the window runs it with the same code the checklist uses. 'tab' may carry args.section ('lanes': the
 * 🔀 AI lanes section is opened, scrolled to and highlighted after the tab switch). `code` is a short code for the 🧪 report.
 * Logs: counts only.
 */

const ICON = Object.freeze({ ok: '✅', warn: '⚠️', bad: '❌' });
const PARTS = Object.freeze([
  { id: 'ai', label: '🤖 The AIs' },
  { id: 'books', label: '📖 Books' },
  { id: 'pictures', label: '🎨 Pictures' },
  { id: 'video', label: '🎬 Video' },
  { id: 'voice', label: '🔊 Voices' },
  { id: 'youtube', label: '📺 YouTube' },
  { id: 'phone', label: '📱 Phone' },
  { id: 'pc', label: '💻 This PC' },
]);
const SITES = ['chatgpt', 'claude', 'gemini'];
const SITE_LABEL = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', local: "Alfred's local AI" };
const LANE_LABEL = { web: '🌐 web page', api: '🔑 API key', local: '💻 local' };
const PART_MS = 8000;

const str = (v, max = 300) => (v == null ? '' : String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max));
const codeOf = (v) => str(v, 60).toUpperCase().replace(/[^A-Z0-9_.:-]+/g, '_').replace(/^_+|_+$/g, '') || 'UNKNOWN';
const tab = (label, t) => ({ label, action: 'tab', args: { tab: t } });
// the 🔀 AI lanes: switch to the 🤖 AutoInjector tab AND open / scroll to / highlight its lanes section (AiLanesUI.open)
const LANES_TODO = Object.freeze({ label: '🔀 Open the AI lanes', action: 'tab', args: Object.freeze({ tab: 'main', section: 'lanes' }) });
function row(id, part, title, status, text, todo, code) {
  const r = { id, part, title, status, icon: ICON[status], text: str(text, 400), code: codeOf(code || (status === 'ok' ? 'OK' : status === 'bad' ? 'NEEDS_FIX' : 'CHECK')) };
  if (todo && todo.label && todo.action) r.todo = { label: str(todo.label, 80), action: String(todo.action), args: todo.args && typeof todo.args === 'object' ? todo.args : {} };
  return r;
}
const missCode = (x) => (!x || x.error === 'NO_SUCH_CONTROL' ? 'NOT_IN_BUILD' : x.error || 'NOT_SURE');
const answered = (x) => x && typeof x === 'object' && x.error !== 'NO_SUCH_CONTROL' && x.error !== 'TIMEOUT';

/** p() with a time limit: a part that throws or is slow answers { ok:false, error:'TIMEOUT'|'FAILED' } — never throws. */
function withTimeout(p, ms) {
  return new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; resolve({ ok: false, error: 'TIMEOUT' }); } }, ms);
    Promise.resolve().then(p).then(
      (v) => { if (!done) { done = true; clearTimeout(t); resolve(v == null ? { ok: false, error: 'EMPTY' } : v); } },
      () => { if (!done) { done = true; clearTimeout(t); resolve({ ok: false, error: 'FAILED' }); } });
  });
}

/** Ask every part's own status, all at once. */
async function collect({ invoke, timeoutMs } = {}) {
  const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : PART_MS;
  const ask = (ch, payload) => (typeof invoke === 'function' ? withTimeout(() => invoke(ch, payload || {}), ms) : Promise.resolve({ ok: false, error: 'NO_SUCH_CONTROL' }));
  const names = ['lanes', 'checklist', 'face', 'tools', 'yt', 'phone', 'watch', 'selftest'];
  const vals = await Promise.all([
    ask('lanes:status'), ask('ease:checklist'), ask('av:capabilities'), ask('av:tools'), ask('yt:status'),
    ask('phoneapp:status'), ask('health:status'), ask('mediatest:status'),
  ]);
  const snap = {};
  names.forEach((n, i) => { snap[n] = vals[i]; });
  return snap;
}

// ------------------------------------------------------------------------------------------ the AI lanes
/** lanes:status, read tolerantly: { ais|lanes|who: [..] | { chatgpt: {...} } } → [{ who, lane, ok, ... }] */
function laneEntries(s) {
  if (!answered(s) || s.ok === false) return null;
  const src = s.ais || s.lanes || s.who || s.status || null;
  let list = [];
  if (Array.isArray(src)) list = src;
  else if (src && typeof src === 'object' && Array.isArray(s.problems)) { // ai-lanes status: { who: {chatgpt: {active, order}}, problems: [{who, code, text}] }
    list = Object.entries(src).map(([who, v]) => { const pr = s.problems.find((p) => p && p.who === who) || {}; return Object.assign({ who }, v && typeof v === 'object' ? v : {}, { switched: pr.code === 'SWITCHED', message: pr.text || (v && v.reason) || '', code: pr.code || (v && !v.active && Array.isArray(v.lanes) ? ((v.lanes.find((l) => l && l.lane === 'local' && l.why && l.why !== 'LANE_OFF') || {}).why || '') : '') }); });
  }
  else if (src && typeof src === 'object') list = Object.entries(src).map(([who, v]) => Object.assign({ who }, v && typeof v === 'object' ? v : {}));
  else return null;
  return list.filter((x) => x && (x.who || x.ai || x.site)).map((x) => ({
    who: String(x.who || x.ai || x.site), lane: x.lane || x.active || x.current || null,
    ok: x.ok != null ? !!x.ok : x.healthy != null ? !!x.healthy : x.state ? /^(ok|ready|healthy)$/i.test(String(x.state)) : 'active' in x ? !!x.active : null, // ai-lanes: who[w].active = the lane in use (null = none works)
    switched: !!(x.switched || x.fallback), order: Array.isArray(x.order) ? x.order : null,
    message: x.message || x.words || x.note || '', code: x.code || x.error || x.problem || '',
  }));
}
function laneRows(s) {
  const list = laneEntries(s);
  if (!list || !list.length) return null;
  const official = !!(s.officialOnly || s.official_only);
  return list.map((x) => {
    const L = SITE_LABEL[x.who] || str(x.who, 30);
    const via = LANE_LABEL[x.lane] || (x.lane ? str(x.lane, 20) : '');
    const title = `${L}${via ? ` — ${via}` : ''}`;
    const todo = LANES_TODO;
    if (x.ok === true && x.switched) return row(`lane-${x.who}`, 'ai', title, 'warn', str(x.message) || `${L}'s web page has a problem, so it is answering through its ${via || 'next lane'} for now.`, todo, x.code || 'SWITCHED');
    if (x.ok === true) return row(`lane-${x.who}`, 'ai', title, 'ok', str(x.message) || `${L} is answering${via ? ` through its ${via}` : ''}.${official ? ' (Official only: no web pages.)' : ''}`, null, 'OK');
    if (x.ok === false) return row(`lane-${x.who}`, 'ai', title, 'bad', str(x.message) || `${L} has no working lane right now.`, todo, x.code || 'NO_LANE');
    return row(`lane-${x.who}`, 'ai', title, 'warn', str(x.message) || `${L} has not been checked yet.`, todo, x.code || 'NOT_CHECKED');
  });
}

// ------------------------------------------------------------------------------------------ ✅ checklist rows
const EASE_PART = { akowe: 'books', 'claude-code': 'books', 'alfred-ai': 'ai', sd: 'pictures', video: 'video', voice: 'voice', content: 'pc', disk: 'pc' };
function easeRow(it) {
  const id = String(it.id || '');
  const part = id.startsWith('pane-') ? 'ai' : EASE_PART[id] || 'pc';
  const optional = it.group === 'optional';
  const status = it.ok === true ? 'ok' : it.ok === false && !optional ? 'bad' : 'warn';
  const code = it.ok === true ? 'OK' : it.ok == null ? 'NOT_SURE' : it.fix && it.fix.action ? `FIX_${it.fix.action}` : 'NOT_READY';
  return row(id, part, str(it.title, 120), status, it.text, it.ok === true ? null : it.fix, code);
}

// ------------------------------------------------------------------------------------------ face / cut-out add-ons
const FACE_GOOD = ['instantid', 'pulid', 'faceid', 'plusface', 'controlnet'];
function faceRow(c, sdConnected) {
  const t = '🧑‍🎨 Face add-ons (keep a character\'s face)';
  const todo = tab('Open 🎨 Images → 🧩 Add-ons', 'images');
  if (!answered(c) || c.ok === false) return row('sd-face', 'pictures', t, 'warn', 'The Avatars part could not tell (is it in this build?).', null, missCode(c));
  const method = c.method && c.method !== 'none' ? String(c.method) : null;
  const better = Array.isArray(c.missing) ? c.missing : [];
  const hint = better[0] ? ` Better: ${str(better[0].what || better[0].method, 60)}${better[0].why ? ` (${str(better[0].why, 140)})` : ''}.` : '';
  if (method && FACE_GOOD.includes(method)) return row('sd-face', 'pictures', t, 'ok', `Faces are kept with ${method}.${hint}`, null, `OK_${method}`);
  if (method) return row('sd-face', 'pictures', t, 'warn', `Only ${method} is available, so faces may drift between pictures.${hint}`, todo, `WEAK_${method}`);
  return row('sd-face', 'pictures', t, 'warn', sdConnected ? `No face add-on is installed.${hint}` : 'Connect Stable Diffusion first (ComfyUI keeps faces best).', todo, 'NO_FACE_METHOD');
}
function cutoutRow(t0) {
  const t = '✂️ Cut-out add-on (remove a picture\'s background)';
  if (!answered(t0) || t0.ok === false || !t0.clean) return row('sd-cutout', 'pictures', t, 'warn', 'The Avatars part could not tell.', null, missCode(t0));
  const c = t0.clean.cutout || {};
  if (c.available) return row('sd-cutout', 'pictures', t, 'ok', `Ready (${str(c.label || c.how, 60)}).`, null, `OK_${c.how || 'READY'}`);
  return row('sd-cutout', 'pictures', t, 'warn', `${str(c.why, 200) || 'Not installed.'} Avatars still work without it.`, tab('Open 🎨 Images → 🧩 Add-ons', 'images'), 'NO_CUTOUT');
}

// ------------------------------------------------------------------------------------------ ffmpeg, YouTube, phone
function ffmpegRow(y) {
  const t = '🎞 ffmpeg (joins pictures, voice and clips into a video)';
  if (!answered(y) || y.ok === false || !y.media) return row('ffmpeg', 'video', t, 'warn', 'Could not tell (the 📺 YouTube part did not answer).', null, missCode(y));
  if (y.media.ffmpeg) return row('ffmpeg', 'video', t, 'ok', 'Found on this PC.', null, 'OK');
  return row('ffmpeg', 'video', t, 'bad', 'Not found. YouTube episodes and trailers need it — install Stable Diffusion / ComfyUI (they bring one) or put ffmpeg on the PATH.', tab('Open 🎬 Video', 'video'), 'NO_FFMPEG');
}
function youtubeRow(y) {
  const t = '📺 YouTube connection';
  if (!answered(y) || y.ok === false) return row('youtube', 'youtube', t, 'warn', 'The 📺 YouTube part did not answer.', null, missCode(y));
  const u = y.upload || {};
  const todo = tab('Open 📺 YouTube → 🔗 Connect', 'youtube');
  if (u.available === false) return row('youtube', 'youtube', t, 'warn', 'The upload part is not in this build: finished episodes are saved for a manual upload.', null, 'NO_UPLOADER');
  if (u.connected) return row('youtube', 'youtube', t, 'ok', str(u.message) || 'Connected.', null, 'OK');
  if (u.configured === false) return row('youtube', 'youtube', t, 'warn', 'Not set up (it needs your own Google client id once). Episodes are still made and saved for a manual upload.', todo, 'NOT_CONFIGURED');
  return row('youtube', 'youtube', t, 'warn', 'Not connected. Episodes are still made and saved for a manual upload.', todo, 'NOT_CONNECTED');
}
function phoneRow(p) {
  const t = '📱 Phone app';
  if (!answered(p) || p.ok === false) return row('phone', 'phone', t, 'warn', 'The phone part did not answer.', null, missCode(p));
  const phones = Array.isArray(p.phones) ? p.phones.length : 0;
  if (!p.enabled) return row('phone', 'phone', t, 'warn', 'Off (optional): switch it on to follow and approve things from your phone.', tab('Open 🤖 AutoInjector → 📱 Phone', 'main'), 'OFF');
  if (!p.running) return row('phone', 'phone', t, 'bad', 'Switched on but not running.', tab('Open 🤖 AutoInjector → 📱 Phone', 'main'), 'NOT_RUNNING');
  if (p.noWifi) return row('phone', 'phone', t, 'warn', 'Running, but this PC has no Wi-Fi / network address for the phone.', null, 'NO_NETWORK');
  return row('phone', 'phone', t, 'ok', phones ? `Running — ${phones} phone${phones === 1 ? '' : 's'} seen.` : 'Running — scan its QR code with your phone.', null, phones ? 'OK' : 'OK_NO_PHONE');
}
function watchRow(w) {
  const t = '🩺 Health watch (its last look)';
  if (!answered(w) || !Array.isArray(w.problems)) return null;
  const n = w.problems.length;
  if (!n) return row('watch', 'pc', t, 'ok', 'Nothing wrong found.', null, 'OK');
  const first = w.problems[0] || {};
  const urgent = w.problems.some((p) => /urgent|error|bad/i.test(String(p.severity || p.level || '')));
  const todo = first.fix && first.code ? { label: str(first.fix.label, 60) || 'Fix it', action: 'health-fix', args: { code: String(first.code) } } : null; // health:fix by the problem's code
  return row('watch', 'pc', t, urgent ? 'bad' : 'warn', `${n} thing${n === 1 ? '' : 's'} found — first: ${str(first.text || first.message || first.title, 200)}`, todo, `PROBLEMS_${n}`);
}
function selftestRow(m) {
  const t = '🧪 Pictures & video self-test (the last one)';
  if (!answered(m) || m.ok === false) return null;
  if (m.running) return row('selftest', 'pictures', t, 'warn', 'Running now…', null, 'RUNNING');
  const l = m.last;
  if (!l) return row('selftest', 'pictures', t, 'warn', 'Not run yet. ❓ Help → 🧪 Prove it on my PC runs the whole chain; 🩺 Test pictures & video checks just the picture tools.', null, 'NEVER_RUN');
  const c = l.counts || {};
  const fail = Number(c.fail) || 0, warn = Number(c.warn) || 0;
  return row('selftest', 'pictures', t, fail ? 'bad' : warn ? 'warn' : 'ok', str(l.summary, 260) || (fail ? `${fail} step(s) failed.` : 'All steps passed.'), null, fail ? `FAIL_${fail}` : warn ? `WARN_${warn}` : 'OK');
}

/** snap → the one list. Never throws: a part that breaks becomes a ⚠️ "not sure" row. */
function buildHealth(snap = {}, now = Date.now()) {
  const rows = [];
  const add = (fn, fallback) => { try { const r = fn(); if (Array.isArray(r)) rows.push(...r.filter(Boolean)); else if (r) rows.push(r); } catch (_) { if (fallback) rows.push(row(fallback.id, fallback.part, fallback.title, 'warn', 'Could not tell.', null, 'NOT_SURE')); } };
  const cl = answered(snap.checklist) && snap.checklist.ok !== false && Array.isArray(snap.checklist.items) ? snap.checklist.items : [];
  const lanes = (() => { try { return laneRows(snap.lanes); } catch (_) { return null; } })();
  if (lanes) rows.push(...lanes);
  for (const it of cl) {
    if (lanes && String(it.id || '').startsWith('pane-')) continue; // the lanes already say how each AI answers
    add(() => easeRow(it || {}), { id: String((it && it.id) || 'item'), part: 'pc', title: str(it && it.title, 80) || 'A part' });
  }
  if (!cl.length) {
    rows.push(row('checklist', 'pc', '✅ Setup checklist', 'warn', 'The setup checklist did not answer, so the AI panes, Akọwe, Stable Diffusion, video and voice were not checked.', null, missCode(snap.checklist)));
  }
  const sdRow = cl.find((i) => i && i.id === 'sd');
  const sdConnected = !!(sdRow && sdRow.ok === true);
  add(() => faceRow(snap.face, sdConnected), { id: 'sd-face', part: 'pictures', title: 'Face add-ons' });
  add(() => cutoutRow(snap.tools), { id: 'sd-cutout', part: 'pictures', title: 'Cut-out add-on' });
  add(() => ffmpegRow(snap.yt), { id: 'ffmpeg', part: 'video', title: 'ffmpeg' });
  add(() => youtubeRow(snap.yt), { id: 'youtube', part: 'youtube', title: 'YouTube connection' });
  add(() => phoneRow(snap.phone), { id: 'phone', part: 'phone', title: 'Phone app' });
  add(() => watchRow(snap.watch), null);
  add(() => selftestRow(snap.selftest), null);
  const order = PARTS.map((p) => p.id);
  rows.sort((a, b) => order.indexOf(a.part) - order.indexOf(b.part));
  const counts = { ok: 0, warn: 0, bad: 0 };
  for (const r of rows) counts[r.status]++;
  const verdict = counts.bad ? 'bad' : counts.warn ? 'warn' : 'ok';
  const summary = counts.bad ? `❌ ${counts.bad} thing${counts.bad === 1 ? '' : 's'} need${counts.bad === 1 ? 's' : ''} fixing · ⚠️ ${counts.warn} to look at · ✅ ${counts.ok} ready`
    : counts.warn ? `⚠️ ${counts.warn} thing${counts.warn === 1 ? '' : 's'} to look at · ✅ ${counts.ok} ready` : `✅ All ${counts.ok} parts are ready.`;
  return { ok: true, rows, counts, verdict, summary, parts: PARTS.map((p) => Object.assign({}, p)), checkedAt: now, lanes: !!lanes };
}

/** The 🩺 checker main.js installs: a short cache so the Studio tab and ❓ Help opening together ask once. */
function createHealth({ invoke, log, timeoutMs, cacheMs = 5000, now = () => Date.now() } = {}) {
  let last = null; let inflight = null;
  async function check(opts = {}) {
    if (!opts.fresh && last && now() - last.checkedAt < cacheMs) return last;
    if (inflight) return inflight;
    inflight = (async () => {
      const snap = await collect({ invoke, timeoutMs });
      const r = buildHealth(snap, now());
      last = r;
      try { if (log) log('st-health', { ok: r.counts.ok, warn: r.counts.warn, bad: r.counts.bad, lanes: r.lanes }); } catch (_) {}
      return r;
    })();
    try { return await inflight; } finally { inflight = null; }
  }
  return { check, last: () => last };
}

module.exports = { createHealth, buildHealth, collect, laneEntries, withTimeout, PARTS, ICON, codeOf };
