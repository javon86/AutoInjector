'use strict';
// test/st-proof.test.js — 🧪 Prove it on my PC (st-proof.js + st-proof-main.js) with fakes only (a fake Akọwe API, fake
// av:* / video:* / yt:* channels — never a real Google or paid API): the tiny project end to end through the parts' own
// channels, each step timed and checked; nothing uploaded unless ticked (and then private); a failed step's dependants
// skipped; ⏹ Stop; time limits; and the report: codes only (no book text, prompts, keys or paths), 📤 saved to the logs
// folder. Run: node test/st-proof.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createProofRun, buildReport, formatReport, assertCodesOnly, IDEA, CHANNEL_NAME } = require('../st-proof');
const { installProof } = require('../st-proof-main');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const SECRET_DIR = path.join(os.tmpdir(), 'Users', 'jane.doe', 'secret-folder');

/** a fake studio: Akọwe (HTTP-ish), the av / video / yt channels. over: per-channel answers */
function fakeStudio(over = {}) {
  const calls = []; const akowe = [];
  let polls = 0;
  const st = { connected: false, channels: [], approve: null };
  const A = Object.assign({
    'POST /api/projects': () => ({ status: 201, json: { project_id: 'p-1' } }),
    'POST /api/autobook': () => ({ status: 202, json: { id: 'run-1', status: 'queued' } }),
    'GET /api/autobook/run-1': () => { polls++; return { status: 200, json: polls < 3 ? { status: 'running', steps_done: polls, steps_total: 5 } : { status: 'done', steps_done: 5, steps_total: 5 } }; },
    'POST /api/autobook/run-1/cancel': () => ({ status: 200, json: { status: 'cancelled' } }),
  }, over.akowe || {});
  const C = Object.assign({
    'av:save': () => ({ ok: true, created: true, avatar: { id: 'av-1', name: 'Saffron (proof run)', folder: SECRET_DIR } }),
    'av:refs-make': () => ({ ok: true, id: 'av-1', made: 1 }),
    'av:render': (p) => ({ ok: true, render: { id: `r-${calls.filter((c) => c.ch === 'av:render').length}`, path: path.join(SECRET_DIR, `${p.place.replace(/\W+/g, '-')}.png`) } }),
    'video:animate': () => ({ ok: true, path: path.join(SECRET_DIR, 'clip.mp4'), seconds: 10.1 }),
    'video:generate-t2v': () => ({ ok: true, path: path.join(SECRET_DIR, 't2v.mp4'), seconds: 10 }),
    'video:cancel': () => ({ ok: true }),
    'yt:channels': () => ({ ok: true, channels: st.channels.slice() }),
    'yt:channel-save': (p) => { const ch = { id: 'ch-1', name: p.channel.name }; st.channels.push(ch); return { ok: true, channel: ch, created: true }; },
    'yt:book-make': () => ({ ok: true, item: { kind: 'chapter' }, episode: { id: 'ep-1', state: 'review', scenes: 4, files: { video: path.join(SECRET_DIR, 'ep.mp4'), thumbnail: path.join(SECRET_DIR, 't.png') }, title: IDEA.title } }),
    'yt:episode-make': () => ({ ok: true, episode: { id: 'ep-2', state: 'review', scenes: 3, files: { video: path.join(SECRET_DIR, 'ep2.mp4') } } }),
    'yt:episode-step': () => ({ ok: true }),
    'yt:approve': (p) => { st.approve = p; return st.connected ? { ok: true, episode: { id: p.episode_id, state: 'published', youtube: { video_id: 'abc', privacy: 'private' } } } : { ok: true, exporting: true, episode: { id: p.episode_id, state: 'approved', exported: { at: 'x' } } }; },
  }, over.channels || {});
  const invoke = async (ch, p) => { calls.push({ ch, p }); if (!(ch in C)) return { ok: false, error: 'NO_SUCH_CONTROL' }; return C[ch](p || {}); };
  const akoweApi = async (method, url, body) => { akowe.push({ method, url, body }); const f = A[`${method} ${url}`]; return f ? f(body) : { status: 404, json: null }; };
  const health = { check: async () => ({ ok: true, counts: { ok: 9, warn: 2, bad: 1 }, rows: [{ id: 'pane-chatgpt', status: 'bad', code: 'FIX_PANE-OPEN', text: 'ChatGPT is not signed in.' }, { id: 'sd', status: 'ok', code: 'OK', text: `Connected (${SECRET_DIR})` }] }) };
  return { invoke, akoweApi, health, calls, akowe, st };
}
const stepOf = (s, id) => s.run.steps.find((x) => x.id === id);
async function runToEnd(p, opts) {
  const r = p.start(opts);
  await p.wait();
  return { start: r, status: p.status() };
}

(async () => {
  console.log('== the whole chain, upload NOT ticked ==');
  {
    const f = fakeStudio();
    const logs = [];
    const p = createProofRun({ invoke: f.invoke, akoweApi: f.akoweApi, health: f.health, pollMs: 1, log: (k, d) => logs.push([k, d]) });
    const { start, status } = await runToEnd(p, {});
    assert(start.ok && start.started, 'starts');
    const s = status;
    assert(s.run.state === 'done', `the run ends done (${s.run.state})`);
    for (const id of ['health', 'story', 'avatar', 'pictures', 'clip', 'episode']) assert(stepOf(s, id).state === 'done' && typeof stepOf(s, id).seconds === 'number', `${id}: done, timed`);
    assert(stepOf(s, 'upload').state === 'skipped' && stepOf(s, 'upload').code === 'NOT_TICKED', 'upload: skipped — NOT_TICKED');
    assert(!f.calls.some((c) => c.ch === 'yt:approve'), 'yt:approve is never called when upload is not ticked (nothing public)');
    const proj = f.akowe.find((x) => x.url === '/api/projects');
    assert(proj && proj.body.profile.length === 'short_story' && proj.body.profile.chapters === 1, 'Akọwe: a new 1-chapter short story');
    assert(f.akowe.some((x) => x.url === '/api/autobook' && x.body.continue_project === 'p-1' && x.body.author_confirms === true), 'Akọwe: ⚡ Make a book for me on it (continue_project)');
    assert(stepOf(s, 'story').counts.polls >= 3, 'the story run is watched until done');
    assert(f.calls.filter((c) => c.ch === 'av:render').length === 3 && f.calls.every((c) => c.ch !== 'av:render' || c.p.id === 'av-1'), '3 pictures of the new avatar (av:render ×3)');
    const anim = f.calls.find((c) => c.ch === 'video:animate');
    assert(anim && /\.png$/.test(anim.p.image) && anim.p.seconds === 10, 'a 10-second clip from the first picture (video:animate)');
    assert(f.calls.some((c) => c.ch === 'yt:channel-save' && c.p.channel.name === CHANNEL_NAME), 'the "🧪 Proof run" channel is made');
    const bm = f.calls.find((c) => c.ch === 'yt:book-make');
    assert(bm && bm.p.project_id === 'p-1' && bm.p.kind === 'chapter' && bm.p.chapter === 1 && bm.p.wait === true, 'the episode is made FROM the story (yt:book-make chapter 1 — the bridge)');
    assert(stepOf(s, 'episode').counts.has_video === 1 && stepOf(s, 'episode').counts.from_story === 1, 'the episode has its video file');
    assert(logs.length && logs.every(([k, d]) => k === 'st-proof' && JSON.stringify(d).length < 200 && !JSON.stringify(d).includes(SECRET_DIR) && !JSON.stringify(d).includes('Lighthouse')), 'log lines: codes and numbers only');

    const rep = p.report({ version: '1.4.0', platform: 'win32', arch: 'x64', release: '10.0.22631', cpus: 16, ramBytes: 32 * 1073741824 });
    assert(rep.ok && rep.report.kind === 'autoinjector-proof-report' && rep.report.pc.ram_gb === 32 && rep.report.pc.os_major === 10, 'the report: app version, OS, CPUs, RAM');
    const all = JSON.stringify(rep.report) + rep.text;
    assert(!all.includes(SECRET_DIR) && !all.includes('jane') && !/[\\/]Users[\\/]/.test(all), 'the report has NO file paths');
    assert(!all.includes(IDEA.title) && !all.includes(IDEA.idea) && !all.includes('ginger') && !all.includes('not signed in'), 'the report has NO story text, prompts or sentences');
    assert(rep.report.health && rep.report.health.rows.length === 2 && rep.report.health.rows[0].code === 'FIX_PANE-OPEN', 'the health part: ids, statuses and codes');
    assert(rep.report.steps.length === 7 && rep.report.steps.every((x) => typeof x.seconds === 'number'), 'every step with its seconds');
    assert(assertCodesOnly(rep.report) === true, 'assertCodesOnly passes on the real report');
    assert(/JSON\n\{/.test(rep.text) && /✅ story/.test(rep.text), 'a readable text with the JSON at the end');
  }

  console.log('\n== upload ticked: private, and only then ==');
  {
    const f = fakeStudio(); f.st.connected = true;
    const p = createProofRun({ invoke: f.invoke, akoweApi: f.akoweApi, health: f.health, pollMs: 1 });
    const { status } = await runToEnd(p, { upload: true });
    assert(stepOf(status, 'upload').state === 'done' && stepOf(status, 'upload').code === 'UPLOADED_PRIVATE', 'ticked + connected → uploaded');
    assert(f.st.approve && f.st.approve.episode_id === 'ep-1' && f.st.approve.meta.privacy === 'private', 'uploaded as PRIVATE');
    const g = fakeStudio();
    const q = createProofRun({ invoke: g.invoke, akoweApi: g.akoweApi, health: g.health, pollMs: 1 });
    const r2 = await runToEnd(q, { upload: true });
    assert(stepOf(r2.status, 'upload').code === 'NOT_CONNECTED_SAVED_FOR_MANUAL', 'ticked but YouTube not connected → saved for a manual upload');
    const h = fakeStudio();
    const z = createProofRun({ invoke: h.invoke, akoweApi: h.akoweApi, health: h.health, pollMs: 1 });
    await runToEnd(z, { upload: 'yes', steps: ['episode', 'upload'] });
    assert(!h.calls.some((c) => c.ch === 'yt:approve') && stepOf(z.status(), 'upload').code === 'NOT_TICKED', 'only upload === true counts as ticked (and listing "upload" in steps is not enough)');
  }

  console.log('\n== failures: dependants skipped, fallbacks used ==');
  {
    const f = fakeStudio({
      akowe: { 'POST /api/projects': () => ({ status: 0, error: 'NOT_READY' }) },
      channels: { 'av:save': () => ({ ok: false, error: 'NOT_SET_UP', message: 'x' }) },
    });
    const p = createProofRun({ invoke: f.invoke, akoweApi: f.akoweApi, health: f.health, pollMs: 1 });
    const { status } = await runToEnd(p, {});
    assert(stepOf(status, 'story').state === 'failed' && stepOf(status, 'story').code === 'AKOWE_DOWN', 'Akọwe down → story failed AKOWE_DOWN');
    assert(stepOf(status, 'avatar').state === 'failed' && stepOf(status, 'avatar').code === 'NOT_SET_UP', 'avatar failed with the part\'s own code');
    assert(stepOf(status, 'pictures').state === 'skipped' && stepOf(status, 'pictures').code === 'NEEDS_AVATAR', 'pictures skipped: NEEDS_AVATAR');
    assert(f.calls.some((c) => c.ch === 'video:generate-t2v') && stepOf(status, 'clip').counts.from_picture === 0, 'no picture → the clip comes from words (video:generate-t2v)');
    const em = f.calls.find((c) => c.ch === 'yt:episode-make');
    assert(em && em.p.until === 'review' && em.p.wait === true && !f.calls.some((c) => c.ch === 'yt:book-make'), 'no story → the episode from a topic (yt:episode-make until review)');
    assert(status.run.state === 'failed', 'the run ends "failed" (the codes say where)');
  }
  {
    let n = 0;
    const f = fakeStudio({ akowe: { 'GET /api/autobook/run-1': () => { n++; return { status: 200, json: { status: 'paused', needs_decision: true, problem: { code: 'REVIEW_NOT_PASSED' } } }; } } });
    const p = createProofRun({ invoke: f.invoke, akoweApi: f.akoweApi, health: f.health, pollMs: 1 });
    const { status } = await runToEnd(p, { steps: ['story'] });
    assert(stepOf(status, 'story').code === 'RUN_NEEDS_YOU_REVIEW_NOT_PASSED' && n === 1, 'a run that waits for the author → RUN_NEEDS_YOU_<code>');
    assert(stepOf(status, 'avatar').code === 'NOT_CHOSEN', 'steps not chosen → skipped NOT_CHOSEN');
  }
  {
    const f = fakeStudio({ akowe: { 'POST /api/autobook': () => ({ status: 409, json: {} }) }, channels: { 'av:render': () => ({ ok: false, error: 'SD_NOT_CONNECTED' }) } });
    const p = createProofRun({ invoke: f.invoke, akoweApi: f.akoweApi, health: f.health, pollMs: 1 });
    const { status } = await runToEnd(p, { steps: ['story', 'avatar', 'pictures'] });
    assert(stepOf(status, 'story').code === 'AKOWE_BUSY', 'another book being written → AKOWE_BUSY');
    assert(stepOf(status, 'pictures').state === 'failed' && stepOf(status, 'pictures').code === 'SD_NOT_CONNECTED' && stepOf(status, 'pictures').counts.made === 0, 'no pictures → the SD part\'s own code, counts made=0');
  }
  {
    const f = fakeStudio({ channels: { 'video:animate': () => new Promise(() => {}) } });
    const p = createProofRun({ invoke: f.invoke, akoweApi: f.akoweApi, health: f.health, pollMs: 1, limits: { clip: 60 } });
    const { status } = await runToEnd(p, { steps: ['avatar', 'pictures', 'clip', 'episode'] });
    assert(stepOf(status, 'clip').state === 'failed' && stepOf(status, 'clip').code === 'TIMEOUT', 'a step over its time limit → TIMEOUT');
    assert(stepOf(status, 'episode').state === 'done', 'and the run goes on to the next step');
  }

  console.log('\n== ⏹ Stop, busy, choices ==');
  {
    const f = fakeStudio({ akowe: { 'GET /api/autobook/run-1': () => ({ status: 200, json: { status: 'running' } }) } });
    const p = createProofRun({ invoke: f.invoke, akoweApi: f.akoweApi, health: f.health, pollMs: 5 });
    p.start({});
    const again = p.start({});
    assert(!again.ok && again.error === 'BUSY', 'a second start while running → BUSY');
    await tick(40);
    assert(p.status().running && p.status().run.current === 'story' && stepOf(p.status(), 'story').state === 'running', 'running: the story step, with its seconds so far');
    const s = await p.stop();
    assert(s.ok && s.stopping, '⏹ Stop');
    await p.wait();
    const st = p.status();
    assert(f.akowe.some((x) => x.url === '/api/autobook/run-1/cancel'), 'the Akọwe run it started is cancelled');
    assert(st.run.state === 'stopped' && ['story', 'avatar', 'episode'].every((id) => stepOf(st, id).state === 'skipped' && stepOf(st, id).code === 'STOPPED'), 'the run is stopped, the rest skipped STOPPED');
    assert((await p.stop()).idle, 'stop when idle → idle');
    const n = createProofRun({});
    assert(n.start({ steps: ['nope'] }).error === 'NO_STEPS', 'unknown step ids are ignored (none left → NO_STEPS)');
    const n2 = createProofRun({});
    assert(n2.start({ steps: ['upload'] }).error === 'NO_STEPS', 'only "upload" without the tick → NO_STEPS');
    assert(createProofRun({}).report({}).error === 'NO_RUN', 'report before any run → NO_RUN');
  }

  console.log('\n== codes only: the guard ==');
  {
    let t1 = false, t2 = false, t3 = false;
    try { assertCodesOnly({ a: 'C:\\Users\\jane\\x.png' }); } catch (_) { t1 = true; }
    try { assertCodesOnly({ a: 'Once upon a time, the cat said hello to everyone at the lighthouse and more words here' }); } catch (_) { t2 = true; }
    try { assertCodesOnly({ 'Bad Key': 1 }); } catch (_) { t3 = true; }
    assert(t1 && t2 && t3, 'a path, a sentence or an odd key is refused');
    const rep = buildReport({ id: 'x', state: 'done', started_at: 0, ended_at: 1000, opts: { upload: false }, data: {}, steps: [{ id: 'story', state: 'failed', code: 'C:\\Users\\jane', seconds: 1, counts: { words: 3, 'Bad Key': 2, text: 'hello' } }] }, { version: '/home/jane/app', platform: 'linux' });
    assert(assertCodesOnly(rep) && rep.app.version === 'UNKNOWN' && rep.steps[0].code === 'C:_USERS_JANE' && rep.steps[0].counts.words === 3 && !('text' in rep.steps[0].counts) && !('Bad Key' in rep.steps[0].counts), 'buildReport squeezes anything odd into codes / numbers');
    assert(/codes only/.test(formatReport(rep)), 'the text says it is codes only');
  }

  console.log('\n== st:proof-run / st:proof-report through st-proof-main (📤 Save report) ==');
  {
    const f = fakeStudio();
    const handlers = {}; const saved = []; const shown = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stproof-'));
    installProof({
      ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, invoke: f.invoke, akoweApi: f.akoweApi, health: f.health, pollMs: 1,
      logsDir: () => dir, saveText: (d, name, text) => { const file = path.join(d, name); fs.writeFileSync(file, text); saved.push(file); return file; },
      showFile: (x) => shown.push(x), env: () => ({ version: '2.0.0', platform: 'linux', arch: 'x64', cpus: 4, ramBytes: 8 * 1073741824 }),
    });
    const r0 = await handlers['st:proof-report']({}, {});
    assert(!r0.ok && r0.error === 'NO_RUN' && Array.isArray(r0.steps) && r0.steps.length === 7, 'before a run: NO_RUN, and the step list for the UI');
    const notSaved = await handlers['st:proof-report']({}, { show: true });
    assert(!notSaved.ok && notSaved.error === 'NOT_SAVED', '📂 Show it before saving → NOT_SAVED');
    const s = await handlers['st:proof-run']({}, { action: 'start', steps: ['health', 'avatar', 'pictures'], upload: false });
    assert(s.ok && s.started && s.run.steps.length === 7, 'st:proof-run start');
    for (let i = 0; i < 100 && (await handlers['st:proof-report']({}, {})).running; i++) await tick(5);
    const r = await handlers['st:proof-report']({}, {});
    assert(r.ok && !r.running && r.report.steps.find((x) => x.id === 'pictures').state === 'done', 'st:proof-report: the finished run and its report');
    const sv = await handlers['st:proof-report']({}, { save: true });
    assert(sv.ok && sv.saved && /^proof-report-.*\.txt$/.test(sv.file_name) && !JSON.stringify(sv).includes(dir), '📤 Save report: a file in the logs folder — the answer names the file only, never the path');
    const text = fs.readFileSync(saved[0], 'utf8');
    assert(/codes only/.test(text) && !text.includes(SECRET_DIR) && text.includes('"version":"2.0.0"'), 'the saved file is the codes-only report');
    await handlers['st:proof-report']({}, { show: true });
    assert(shown[0] === saved[0], '📂 Show it shows that file');
    const stop = await handlers['st:proof-run']({}, { action: 'stop' });
    assert(stop.ok && stop.idle, 'st:proof-run stop when idle');
    const bad = await handlers['st:proof-run']({}, { action: 'rm -rf' });
    assert(!bad.ok && bad.error === 'BAD_ACTION', 'an unknown action is refused');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
