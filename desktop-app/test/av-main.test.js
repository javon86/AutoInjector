'use strict';
// test/av-main.test.js — 🧑‍🎨 every av:* channel of av-main.js on a fake ipcMain: without the look / use parts
// ("not set up yet", everything else works), then with test stand-ins for av-look.js / av-use.js (references,
// renders with the same-person check and one automatic re-roll, books, YouTube host, animate); 🧠 plan with scripted
// panes (job id + 'av:event' progress, wait, the user's words kept, "take this"); presets; consent for your own
// photo; logs without text. Last: the REAL main.js (mock Electron) installs it.        Run: node test/av-main.test.js
process.env.AUTOINJECTOR_BRIDGE = '0';
process.env.AUTOINJECTOR_CHECKIN = '0';
process.env.AUTOINJECTOR_AKOWE_SERVER = '0';
process.env.AUTOINJECTOR_SD_AUTOSTART = '0';
process.env.AUTOINJECTOR_VIDEO_AUTOSTART = '0';
process.env.AUTOINJECTOR_YT_SCHEDULER = '0';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(20); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-main-'));
const CHANNELS = ['av:list', 'av:get', 'av:save', 'av:remove', 'av:plan', 'av:plan-status', 'av:refs-make', 'av:ref-set', 'av:render', 'av:same-check', 'av:preset-save', 'av:preset-remove', 'av:capabilities', 'av:use-book', 'av:from-book', 'av:use-youtube', 'av:animate', 'av:status'];

// ---- the test stand-ins for the parts the other branches make (only when FAKE_PARTS is on)
let FAKE_PARTS = false;
const lookCalls = [], useCalls = [];
let sameScores = [];
const fakeLook = {
  capabilities: async () => ({ method: 'ip-adapter-faceid', available: ['ip-adapter-faceid', 'img2img'], missing: [{ what: 'InstantID', why: 'keeps the face closest', install: 'one click' }] }),
  makeReferences: async (a, o) => { lookCalls.push(['refs', o.count]); return o.views.map((v, i) => { const p = path.join(TMP, 'refs-made', `${a.id}-${v}-${i}.png`); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'png'); return { path: p, view: v }; }); },
  render: async (a, o, deps) => { lookCalls.push(['render', o, !!deps.store]); const p = path.join(TMP, 'renders-made', `${a.id}-${lookCalls.length}.png`); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'png'); return { path: p, method: 'ip-adapter-faceid', seed: 42 }; },
  samePerson: async () => { const s = sameScores.length ? sameScores.shift() : 0.9; return { score: s, ok: s >= 0.6, by: 'arcface' }; },
  lockFor: (a) => ({ name: a.name, refs: a.look.refs.filter((r) => r.main).map((r) => r.path) }),
};
const fakeUse = {
  toBook: async (a, o) => { useCalls.push(['book', o.pid]); return { ok: true, rid: 'char-1', label: 'The Lighthouse', message: 'Sent.' }; },
  fromBook: async (o, deps) => { useCalls.push(['from', o.pid, o.rid, typeof deps.akoweConn]); const art = path.join(TMP, 'book-art.png'); fs.writeFileSync(art, 'png'); return { ok: true, avatar: { name: 'Keeper Bram', profile: { identity: { name: 'Keeper Bram', role: 'keeper' }, sheet: { fear: 'the dark' } }, look: { refs: [{ path: art, view: 'front', main: true }] } }, book_title: 'The Lighthouse' }; },
  toYouTubeHost: async (a, o) => { useCalls.push(['yt', o.channel_id, !!(o.yt && o.yt.call)]); return { ok: true, label: 'Lighthouse Tales' }; },
  animate: async (a, renderId, o) => { useCalls.push(['animate', renderId, o.seconds]); const p = path.join(TMP, 'anim.mp4'); fs.writeFileSync(p, 'mp4'); return { ok: true, path: p }; },
};
const origLoad = Module._load;
Module._load = function (request, parent) {
  if (parent && /av-main\.js$/.test(parent.filename || '')) {
    if (request === './av-look') { if (FAKE_PARTS) return fakeLook; const e = new Error("Cannot find module './av-look'"); e.code = 'MODULE_NOT_FOUND'; throw e; }
    if (request === './av-use') { if (FAKE_PARTS) return fakeUse; const e = new Error("Cannot find module './av-use'"); e.code = 'MODULE_NOT_FOUND'; throw e; }
  }
  return origLoad.apply(this, arguments);
};
const { installAvatars } = require('../av-main');
let pn = 0;
const png2 = () => { const p = path.join(TMP, `own-render-${++pn}.png`); fs.writeFileSync(p, 'png'); return p; };

// scripted panes: answer the pitch / rank prompts
const PITCHES = {
  chatgpt: { identity: { name: 'Mara Quell', age: '34' }, appearance: { face: 'CG square jaw', eyes: 'grey' }, sheet: { fear: 'CG fear' } },
  claude: { identity: { name: 'Isolde Marr', age: '29' }, appearance: { face: 'CL oval', eyes: 'green' }, goals: 'CL goals' },
  gemini: { identity: { name: 'Nell Ashby', age: '41' }, appearance: { face: 'GE broad', eyes: 'brown', skin: 'GE weathered' }, background: 'GE background' },
};
let paneDelay = 0;
async function askPane(site, text) {
  await sleep(paneDelay);
  if (/Rank them/.test(text)) { const letters = [...text.matchAll(/^([A-Z])\.$/gm)].map((m) => m[1]); return { ok: true, text: JSON.stringify({ ranking: letters, reason: 'ok' }) }; }
  return { ok: true, text: JSON.stringify(PITCHES[site]) };
}

function install(root, extra = {}) {
  const handlers = {};
  const events = [];
  const logs = [];
  installAvatars(Object.assign({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => root,
    logEvent: (k, d) => logs.push(JSON.stringify([k, d])), broadcast: (ch, p) => events.push(Object.assign({ ch }, p)),
    askPane, paneProblem: (s) => (s === 'chatgpt' || s === 'claude' || s === 'gemini' ? null : { code: 'NO' }),
    akoweConn: () => ({ base: 'http://127.0.0.1:1', token: 't' }),
    akoweApi: async (m, p) => (p === '/api/projects' ? { status: 200, json: [{ project_id: 'p1', profile: { title: 'The Lighthouse' } }, { project_id: 't', test_book: true }] } : { status: 404 }),
    yt: () => ({ call: async (ch) => (ch === 'yt:channels' ? { ok: true, channels: [{ id: 'ch-1', name: 'Lighthouse Tales' }] } : { ok: false }) }),
    library: () => ({ saveLock: async (lock) => ({ ok: true, id: `lock-${lock.refs.length}` }) }),
    pickImage: async () => extra.picked || null,
  }, extra));
  const call = (ch, p) => handlers[ch]({}, p || {});
  return { handlers, call, events, logs };
}

(async () => {
  console.log('\n== without the look / use parts ==');
  let { handlers, call, events, logs } = install(path.join(TMP, 'a'));
  for (const ch of CHANNELS) assert(typeof handlers[ch] === 'function', `${ch} is registered`);
  let r = await call('av:list');
  assert(r.ok && r.avatars.length === 0 && r.fields.length > 40 && r.groups.length === 7 && r.who.claude === 'Claude', 'av:list: empty, with the fields, groups and names the tab builds from');
  r = await call('av:save', { name: 'Ada', profile: { appearance: { face: 'USER-FACE heart-shaped' } } });
  assert(r.ok && r.created && r.avatar.sources['appearance.face'] === 'user' && r.avatar.source_labels['appearance.face'] === 'You', 'av:save without id creates; what the user typed is theirs');
  const id = r.avatar.id;
  for (const ch of ['av:refs-make', 'av:render', 'av:same-check', 'av:use-book', 'av:use-youtube']) {
    r = await call(ch, { id, render_id: 'x' });
    assert(!r.ok && r.error === 'NOT_SET_UP' && /not set up yet/.test(r.message), `${ch}: a plain "not set up yet"`);
  }
  r = await call('av:from-book', { pid: 'p1' });
  assert(r.error === 'NOT_SET_UP', 'av:from-book: not set up yet');
  r = await call('av:capabilities');
  assert(r.ok && r.method === 'none' && r.missing.length === 1 && /not set up yet/.test(r.missing[0].why), 'av:capabilities: none, and why');
  r = await call('av:status');
  assert(r.ok && r.count === 1 && r.look === false && r.use === false && r.ai.panes.length === 3 && r.ai.local === false, 'av:status');
  assert((await call('av:get', { id: 'av-nope00' })).error === 'NO_AVATAR' && (await call('av:get', { id })).avatar.folder.endsWith(id), 'av:get (unknown → NO_AVATAR)');

  console.log('\n== 🧠 plan with the 3 AIs ==');
  paneDelay = 20;
  r = await call('av:plan', { id, text: 'a keeper of lights' });
  assert(r.ok && r.started && r.job && r.id === id, 'av:plan returns a job id at once');
  assert((await call('av:plan', { id, text: 'again' })).error === 'BUSY', 'a second plan of the same avatar while one runs → BUSY');
  const st = await call('av:plan-status', { job: r.job });
  assert(st.ok && st.state === 'running', 'av:plan-status: running');
  const done = await until(async () => { const x = await call('av:plan-status', { job: r.job }); return x.state !== 'running' ? x : null; });
  assert(done && done.state === 'done' && done.result.ok && done.result.method === 'vote', 'the job finished: voted');
  const steps = events.filter((e) => e.ch === 'av:event' && e.type === 'plan').map((e) => e.step || e.state);
  assert(steps.includes('pitching') && steps.includes('voting') && steps.includes('done'), `av:event progress (${steps.join(', ')})`);
  let a = (await call('av:get', { id })).avatar;
  assert(a.profile.appearance.face === 'USER-FACE heart-shaped' && a.sources['appearance.face'] === 'user', 'the user\'s face text survived the plan');
  assert(a.plan.pitches.length === 3 && a.plan.votes.length === 3 && a.sources['identity.age'] && a.sources['identity.age'] !== 'user' && a.sources['identity.name'] === 'user' && a.profile.identity.name === 'Ada', 'pitches + votes saved on the avatar; new fields credited to the AIs, the name the user gave kept');
  r = await call('av:save', { id, take: { path: 'appearance.skin', from: 'gemini' } });
  assert(r.ok && r.avatar.profile.appearance.skin === 'GE weathered' && r.avatar.sources['appearance.skin'] === 'gemini', 'take this: a field from Gemini\'s pitch');
  paneDelay = 0;
  r = await call('av:plan', { text: 'a new one', wait: true, mode: 'merge', ais: ['claude'] });
  assert(r.ok && r.method === 'single' && r.winner === 'claude' && r.avatar && r.avatar.id !== id && /Claude wrote it/.test(r.message), 'a new avatar, only Claude (wait: true) — one AI writes, nobody else to check');
  assert(r.avatar.plan.check && r.avatar.plan.check.by === null, 'the plan says nobody checked it');
  const id2 = r.avatar.id;
  r = await call('av:plan', { text: '' });
  assert(!r.ok && r.error === 'EMPTY', 'planning nothing → said plainly');
  assert((await call('av:remove', { id: id2 })).ok && (await call('av:list')).avatars.length === 1, 'av:remove');

  console.log('\n== 🧠 a plan that fails makes no empty avatar and names the AIs that were down (report #3) ==');
  {
    const down = install(path.join(TMP, 'down'), { paneProblem: () => ({ code: 'LOGGED_OUT', say: 'signed out' }), localAsk: async () => ({ ok: false, error: 'NETWORK' }), localReady: async () => false });
    await down.call('av:save', { name: 'One' }); await down.call('av:save', { name: 'Two' });
    const count = async () => (await down.call('av:list')).avatars.length;
    let x = await down.call('av:plan', { text: 'A ginger lighthouse cat named <Saffron>', wait: true, ais: ['chatgpt', 'claude', 'gemini'] });
    assert(!x.ok && x.error === 'NO_AI' && /ChatGPT, Claude and Gemini aren't open — sign in to their panes, or turn on Alfred's local AI/.test(x.message), `the ticked AIs are named, never dropped silently (${x.message})`);
    assert(await count() === 2 && !x.avatar, 'no empty "New avatar" is left behind (still 2)');
    // Ollama not running: a model name alone no longer makes the local AI "available"
    x = await down.call('av:plan', { text: 'a cat', wait: true, ais: ['chatgpt', 'claude', 'gemini', 'local'] });
    assert(!x.ok && /local AI isn't answering/.test(x.message) && (x.pitches || []).length === 0 && await count() === 2, 'the local AI is not asked when it is not really answering; still 2 avatars');
    // the async path (the 🧑‍🎨 tab): a job that fails leaves nothing behind, and its event says it failed (not "created")
    x = await down.call('av:plan', { text: 'a cat', ais: ['chatgpt'] });
    assert(x.ok && x.started && x.id === null && !x.avatar, 'a new plan starts as a job with no avatar yet');
    const fin = await until(async () => { const j = await down.call('av:plan-status', { job: x.job }); return j.state !== 'running' ? j : null; });
    const ev = down.events.filter((e) => e.job === x.job && e.state !== 'running').pop();
    assert(fin && fin.state === 'failed' && ev && ev.ok === false && !ev.created && await count() === 2, 'the job failed, no avatar was made (still 2)');
    // the local AI answers (it was ready) but with no profile, ticked panes down → both said
    const half = install(path.join(TMP, 'half'), { paneProblem: () => ({ code: 'LOGGED_OUT' }), localAsk: async () => ({ ok: false, error: 'NETWORK' }), localReady: async () => true });
    x = await half.call('av:plan', { text: 'a cat', wait: true, ais: ['chatgpt', 'claude', 'gemini', 'local'] });
    assert(!x.ok && /Alfred's local AI didn't answer with a profile\. ChatGPT, Claude and Gemini aren't open/.test(x.message) && (await half.call('av:list')).avatars.length === 0, `local failed + panes down → both named, nothing made (${x.message})`);
    // and a plan that works makes the avatar then (created), with the user's words theirs
    const ok = install(path.join(TMP, 'ok-new'));
    x = await ok.call('av:plan', { text: 'a cat', ais: ['claude'] });
    const fin2 = await until(async () => { const j = await ok.call('av:plan-status', { job: x.job }); return j.state !== 'running' ? j : null; });
    const ev2 = ok.events.filter((e) => e.job === x.job && e.state !== 'running').pop();
    assert(fin2 && fin2.state === 'done' && fin2.result.created && ev2.ok && ev2.created && ev2.id && (await ok.call('av:list')).avatars.length === 1, 'a plan that works creates the avatar once the profile is in (event: created + its id)');
  }

  console.log('\n== presets, own picture ==');
  r = await call('av:preset-save', { id, kind: 'wardrobe', preset: { name: 'Rain gear', text: 'yellow raincoat' } });
  assert(r.ok && r.preset.id && r.avatar.wardrobe.length === 1, 'av:preset-save');
  const outfitId = r.preset.id;
  r = await call('av:preset-save', { id, kind: 'poses', preset: { name: 'Thinking', text: 'chin in hand' } });
  assert(r.ok, 'a pose preset');
  r = await call('av:preset-remove', { id, kind: 'poses', preset_id: r.preset.id });
  assert(r.ok && r.avatar.poses.length === 0, 'av:preset-remove');
  const photo = path.join(TMP, 'me.jpg'); fs.writeFileSync(photo, 'jpg');
  r = await call('av:ref-set', { id, file: photo, view: 'front' });
  assert(!r.ok && r.error === 'NEED_CONSENT' && /permission/.test(r.message), 'your own photo needs the "this is me / I have permission" tick');
  r = await call('av:ref-set', { id, file: photo, view: 'front', consent: true, main: true });
  assert(r.ok && r.avatar.look.refs.length === 1 && r.avatar.look.refs[0].consent && r.avatar.look.refs[0].own && r.avatar.look.refs[0].main && r.avatar.look.refs[0].url.startsWith('file://') && fs.existsSync(r.avatar.look.refs[0].path), 'with consent: copied into refs/, the main front, with a file URL');
  r = await call('av:ref-set', { id, pick: true, consent: true });
  assert(!r.ok && r.error === 'CANCELLED', 'pick: cancelled dialog said plainly');

  console.log('\n== with the look / use parts (test stand-ins) ==');
  FAKE_PARTS = true;
  ({ handlers, call, events, logs } = install(path.join(TMP, 'a'), { picked: photo }));
  r = await call('av:capabilities');
  assert(r.ok && r.method === 'ip-adapter-faceid' && r.missing[0].what === 'InstantID', 'av:capabilities from av-look');
  r = await call('av:refs-make', { id, count: 3, wait: true });
  assert(r.ok && r.made === 3 && r.avatar.look.refs.length === 4 && r.avatar.look.refs.filter((x) => !x.main).length === 3, 'av:refs-make: three candidates added (not main)');
  const cand = r.avatar.look.refs.find((x) => x.view === 'side');
  r = await call('av:ref-set', { id, path: cand.path, main: true });
  assert(r.ok && r.avatar.look.refs.find((x) => x.path === cand.path).main && r.avatar.look.lock_id === 'lock-2', 'a candidate picked as the main side view; the character lock synced (lock id saved)');
  sameScores = [0.3, 0.88];
  r = await call('av:render', { id, outfit: outfitId, pose: 'waving', place: 'a pier', expression: 'smiling', camera: 'full body', aspect: 'portrait', wait: true });
  assert(r.ok && r.tries === 2 && r.render.rerolled && r.render.same.score === 0.88 && r.render.same.ok === true, 'not the same person → made again once automatically; the score is kept');
  const rc = lookCalls.filter((c) => c[0] === 'render');
  assert(rc.length === 2 && rc[0][1].outfit === 'yellow raincoat' && rc[0][1].pose === 'waving' && rc[1][1].reroll === true && rc[0][2], 'the outfit preset became its text; the second try is a re-roll; av-look gets its deps');
  assert(r.render.url.startsWith('file://') && r.render.outfit === 'yellow raincoat' && r.avatar.look.method === 'ip-adapter-faceid', 'the render: a file URL, what was asked, the method used');
  const renderId = r.render.id;
  sameScores = [0.2, 0.1];
  r = await call('av:render', { id, place: 'the moon', wait: true });
  assert(r.ok && r.tries === 2 && r.render.same.ok === false, 'failed twice → kept, marked as not the same person (no endless re-rolls)');
  r = await call('av:render', { id, place: 'x' });
  assert(r.ok && r.job, 'av:render without wait → a job id');
  await until(async () => (await call('av:plan-status', { job: r.job })).state !== 'running');
  sameScores = [0.71];
  r = await call('av:same-check', { id, render_id: renderId });
  assert(r.ok && r.same.score === 0.71 && r.avatar.renders.find((x) => x.id === renderId).same.score === 0.71, 'av:same-check updates the score');
  const realRender = fakeLook.render;
  fakeLook.render = async () => { const e = new Error('Stable Diffusion is not running — start it in 🎨 Images.'); e.code = 'SD_NOT_CONNECTED'; throw e; };
  r = await call('av:render', { id, wait: true });
  assert(!r.ok && r.error === 'SD_NOT_CONNECTED' && /Stable Diffusion is not running/.test(r.message), 'av-look\'s coded error comes through with its plain message');
  fakeLook.render = async () => ({ ok: true, path: png2(), method: 'pulid', label: 'PuLID', seed: 3, same: { score: null, ok: null, by: 'none' }, rerolled: false });
  r = await call('av:render', { id, wait: true });
  assert(r.ok && r.tries === 1 && r.render.same.score === null && r.render.method === 'PuLID', 'av-look checked itself: its result is kept; a null score stays null ("couldn\'t check", not 0)');
  fakeLook.render = realRender;
  r = await call('av:use-book', { id });
  assert(!r.ok && r.error === 'NEED_BOOK' && r.books.length === 1 && r.books[0].title === 'The Lighthouse', 'av:use-book without a book → the list of books (test books left out)');
  r = await call('av:use-book', { id, pid: 'p1' });
  assert(r.ok && r.avatar.used_in.some((u) => u.kind === 'book' && u.ref === 'p1/char-1'), 'av:use-book: sent, and "used in" lists it');
  r = await call('av:use-youtube', { id });
  assert(!r.ok && r.error === 'NEED_CHANNEL' && r.channels[0].name === 'Lighthouse Tales', 'av:use-youtube without a channel → the channels');
  r = await call('av:use-youtube', { id, channel_id: 'ch-1' });
  assert(r.ok && r.avatar.used_in.some((u) => u.kind === 'youtube' && u.ref === 'ch-1') && useCalls.some((c) => c[0] === 'yt' && c[2]), 'av:use-youtube: the host, with the YouTube handlers handed over');
  r = await call('av:animate', { id, render_id: 'nope' });
  assert(r.error === 'NO_RENDER', 'av:animate: an unknown picture said plainly');
  r = await call('av:animate', { id, render_id: renderId, seconds: 4, wait: true });
  assert(r.ok && r.avatar.renders.find((x) => x.id === renderId).video_url && r.avatar.used_in.some((u) => u.kind === 'video'), 'av:animate: the video is on the picture; used in video');
  r = await call('av:from-book', { pid: 'p1', rid: 'char-9' });
  assert(r.ok && r.created && r.avatar.name === 'Keeper Bram' && r.avatar.sources['sheet.fear'] === 'user' && r.avatar.used_in[0].kind === 'book', 'av:from-book: a book\'s character becomes an avatar (the author\'s words stay theirs)');
  assert(r.avatar.look.refs.length === 1 && r.avatar.look.refs[0].main && r.avatar.look.refs[0].url && useCalls.some((c) => c[0] === 'from' && c[3] === 'function'), 'av:from-book keeps the book\'s art as the face reference; av-use gets akoweConn');
  r = await call('av:status');
  assert(r.ok && r.look && r.use && r.count === 2 && r.renders === 4, 'av:status with both parts');
  const lg = logs.join('\n');
  assert(!/USER-FACE|raincoat|Lighthouse|Keeper|weathered|me\.jpg/.test(lg) && /av-main|av-store/.test(lg), 'logs carry ids, steps and codes — no profile text or file names');

  console.log('\n== the REAL main.js installs it (mock Electron) ==');
  FAKE_PARTS = false;
  process.env.AUTOINJECTOR_AV_DIR = path.join(TMP, 'real-avatars');
  process.env.AUTOINJECTOR_YT_DIR = path.join(TMP, 'youtube');
  process.env.AUTOINJECTOR_SD_HOME = path.join(TMP, 'sdhome');
  process.env.AUTOINJECTOR_AKOWE_PORT = String(20000 + Math.floor(Math.random() * 20000));
  const mockPath = path.join(__dirname, 'mock-electron.js');
  const prevLoad = Module._load;
  Module._load = function (request) { if (request === 'electron') return require(mockPath); return prevLoad.apply(this, arguments); };
  const mock = require(mockPath);
  mock.shell = { openPath: async () => '', openExternal: async () => {}, showItemInFolder: () => {} };
  mock.Menu = { buildFromTemplate: () => ({}), setApplicationMenu: () => {} };
  require('../main.js');
  await sleep(300);
  const H = mock.__ipcHandlers;
  assert(CHANNELS.every((ch) => typeof H[ch] === 'function'), 'main.js registered every av:* channel');
  r = await H['av:save']({}, { name: 'From main' });
  assert(r.ok && r.avatar.folder.startsWith(process.env.AUTOINJECTOR_AV_DIR), 'saved under the avatars folder main.js gives it');
  r = await H['av:status']({}, {});
  assert(r.ok && r.count === 1 && r.ai && Array.isArray(r.ai.panes), 'av:status through main.js (the same AI helpers as 📺 YouTube)');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
