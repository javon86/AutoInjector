'use strict';
// test/yt-main.test.js — 📺 YouTube in the REAL main.js (mock Electron): every yt:* channel, with the script
// written and reviewed through the REAL pane send + capture machinery (fake Claude / Gemini panes answer the typed
// prompts), the test-only stand-ins for yt-media.js / yt-upload.js (test/fixtures/yt-fakes.js — real tiny ffmpeg
// files when ffmpeg is on this PC), Export only without yt-upload, connect / upload / scheduled, the calendar and
// settings, remake / edit / drop, the live 'yt' events, and that logs carry no script or title.
// Run: node test/yt-main.test.js
process.env.AUTOINJECTOR_BRIDGE = '0';
process.env.AUTOINJECTOR_CHECKIN = '0';
process.env.AUTOINJECTOR_AKOWE_SERVER = '0';
process.env.AUTOINJECTOR_SD_AUTOSTART = '0';
process.env.AUTOINJECTOR_VIDEO_AUTOSTART = '0';
process.env.AUTOINJECTOR_POLL_MS = process.env.AUTOINJECTOR_POLL_MS || '50';
process.env.AUTOINJECTOR_STABLE_MS = process.env.AUTOINJECTOR_STABLE_MS || '80';
process.env.AUTOINJECTOR_SAVE_DEBOUNCE_MS = '30';
process.env.AUTOINJECTOR_YT_SCHEDULER = '0';
process.env.AUTOINJECTOR_ALFRED_ASK_MAX_MS = '20000';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-main-'));
process.env.AUTOINJECTOR_YT_DIR = path.join(TMP, 'youtube');
process.env.AUTOINJECTOR_SD_HOME = path.join(TMP, 'sdhome');
process.env.AUTOINJECTOR_AKOWE_PORT = String(20000 + Math.floor(Math.random() * 20000));
const mockPath = path.join(__dirname, 'mock-electron.js');
const origLoad = Module._load;
Module._load = function (request) { if (request === 'electron') return require(mockPath); return origLoad.apply(this, arguments); };
const mock = require(mockPath);
const opened = [];
mock.shell = { openPath: async (p) => { opened.push(p); return ''; }, openExternal: async (u) => { opened.push(u); }, showItemInFolder: () => {} };
mock.Menu = { buildFromTemplate: () => ({}), setApplicationMenu: () => {} };
const fakes = require('./fixtures/yt-fakes');
// node test/yt-main.test.js           → without yt-upload.js: Export only
// node test/yt-main.test.js --upload  → with the yt-upload.js stand-in: connect, scheduled upload, quota, disconnect
const WITH_UPLOAD = process.argv.includes('--upload');
fakes.install(Module, { withUpload: WITH_UPLOAD });

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, every = 50) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(every); } return null; }

// The fake panes answer every YouTube prompt typed into them.
let answered = 0;
function paneAnswerer() {
  const seen = { claude: 0, gemini: 0, chatgpt: 0 };
  const iv = setInterval(() => {
    for (const site of Object.keys(seen)) {
      const wc = mock.__registry[site] && mock.__registry[site].webContents;
      if (!wc) continue;
      const log = wc.sentLog;
      for (; seen[site] < log.length; seen[site]++) {
        const text = String(log[seen[site]].text || '');
        if (!/YouTube/.test(text)) continue;
        answered++;
        const reply = fakes.answerYouTubePrompt(text, answered);
        setTimeout(() => { wc.currentText = `${reply} [FROM: ${site.toUpperCase()}]`; }, 150);
      }
    }
  }, 40);
  return () => clearInterval(iv);
}

async function main() {
  require('../main.js');
  await sleep(300);
  const outputManager = require('../output-manager');
  outputManager.init(path.join(TMP, 'content'));
  const H = mock.__ipcHandlers;
  const call = (ch, payload) => H[ch]({}, payload);
  const events = [];
  const cpWc = mock.__registry.controls && mock.__registry.controls.webContents;
  const anyWc = Object.values(mock.__registry).map((v) => v && v.webContents).filter(Boolean);
  for (const wc of anyWc) wc.on('ipc-send', (ch, p) => { if (ch === 'yt') events.push(p); if (ch === 'yt-episode') events.push(Object.assign({ channel_ev: 'yt-episode' }, p)); });
  const stopPanes = paneAnswerer();
  void cpWc;

  console.log('\n== the channels exist ==');
  for (const ch of ['yt:channels', 'yt:channel-save', 'yt:episodes', 'yt:episode-make', 'yt:episode-step', 'yt:review', 'yt:approve', 'yt:remake', 'yt:schedule', 'yt:status', 'yt:connect', 'yt:disconnect']) assert(typeof H[ch] === 'function', `${ch} is registered`);

  console.log('\n== no channel yet ==');
  let r = await call('yt:episode-make', {});
  assert(!r.ok && r.error === 'NO_CHANNEL' && /Make a channel first/.test(r.message), 'making an episode without a channel → said plainly');
  let st = await call('yt:status');
  assert(st.ok && st.channels === 0 && st.upload.available === WITH_UPLOAD && st.upload.connected === false && st.media.available === true, `status: ${WITH_UPLOAD ? 'the uploader is there, not connected' : 'no uploader (Export only)'}; media there`);
  assert(st.folder === process.env.AUTOINJECTOR_YT_DIR, 'the youtube folder');

  console.log('\n== a channel ==');
  await call('yt:schedule', { settings: { scheduler: { make_ahead_days: 7 } } }); // a week ahead, so a Mon/Thu slot always falls inside it whatever today's weekday
  r = await call('yt:channel-save', { channel: { name: 'Lighthouse Tales', niche: 'lighthouses and their keepers', format: 'shorts', target_seconds: 40, writer: 'claude', reviewer: 'gemini', cadence: { days: [1, 4], time: '18:30' }, meta_style: { playlist: 'Tales', tags: ['lighthouse'] } } });
  assert(r.ok && r.created, 'channel created');
  const chId = r.channel.id;
  // 🎩 Alfred's yt.channel_save sends a flat object with day names
  r = await call('yt:channel-save', { name: 'Ocean Facts', niche: 'ocean animals', cadence: { days: ['mon', 'wed', 'fri'], time: '17:00' }, playlist: 'Ocean', category: 'science', active: false });
  assert(r.ok && r.channel.cadence.days.join(',') === '1,3,5' && r.channel.meta_style.playlist === 'Ocean' && r.channel.meta_style.category === '28', 'a flat channel profile with day names (Alfred\'s yt.channel_save) is understood');
  assert((await call('yt:channel-save', { id: r.channel.id, remove: true })).ok, 'a channel can be removed (its folder is kept)');
  let chs = await call('yt:channels');
  assert(chs.ok && chs.channels.length === 1 && chs.channels[0].cadence_text === '2 a week · Mon, Thu at 18:30' && chs.categories['27'] === 'Education', 'yt:channels lists it with the cadence in words');
  const planned = await call('yt:episodes', { channel_id: chId });
  assert(planned.ok && planned.episodes.length >= 1 && planned.episodes.every((e) => e.publish_at), `saving the channel planned the next slot(s) (${planned.episodes.length})`);

  if (WITH_UPLOAD) { await uploadFlow(call, chId, planned, events); stopPanes(); return finish(); }

  console.log('\n== make an episode: the AIs write + review through the real panes ==');
  for (const e of planned.episodes) await call('yt:episode-step', { id: e.id, step: 'drop' }); // keep this test about one episode
  r = await call('yt:episode-make', { channel_id: chId, topic: 'The keeper who vanished', wait: true });
  assert(r.ok && r.episode && r.episode.state === 'review', `idea → … → review (${r.episode && r.episode.state} ${r.error || ''} ${r.message || ''})`);
  const ep = r.episode;
  const sentClaude = mock.__registry.claude.webContents.sentLog.map((x) => String(x.text || '')).join('\n');
  const sentGemini = mock.__registry.gemini.webContents.sentLog.map((x) => String(x.text || '')).join('\n');
  assert(/narration script for a faceless YouTube video/.test(sentClaude) && /second reviewer/.test(sentGemini) && !/second reviewer/.test(sentClaude), 'Claude wrote the script (typed into its pane), Gemini reviewed it');
  assert(ep.script.scenes.length === 3 && ep.script.writer === 'claude' && ep.script.review.by === 'gemini' && ep.script.review.flagged_facts.length === 1, 'scenes + the second AI\'s review saved');
  assert(fs.existsSync(ep.files.video) && ep.urls.video.startsWith('file://') && ep.urls.thumbnails.length === 2, `video + thumbnails, with file URLs for the player${fakes.FF ? ' (real ffmpeg files)' : ''}`);
  assert(ep.meta.title.startsWith('Secrets of the lighthouse') && ep.meta.syntheticMedia === true && ep.meta.playlist === 'Tales' && /#Shorts/.test(ep.meta.description), 'metadata (synthetic disclosure on)');
  const rq = await call('yt:review');
  assert(rq.ok && rq.count === 1 && rq.queue[0].id === ep.id && rq.queue[0].checks.ok, 'it waits in the review queue ("Show me first")');
  assert(events.some((e) => e.type === 'episode') && events.some((e) => e.type === 'progress') && events.some((e) => e.channel_ev === 'yt-episode' && e.type === 'review' && e.episode.id === ep.id && e.episode.meta.title && e.channel.name === 'Lighthouse Tales'), 'live events: yt (episode, progress) + yt-episode "review" with the full episode and the channel name (Alfred\'s notice)');

  console.log('\n== edit / remake ==');
  r = await call('yt:episode-step', { id: ep.id, step: 'edit', meta: { title: 'The keeper who vanished', tags: ['lighthouse', 'mystery'] }, thumbnail: 1 });
  assert(r.ok && r.episode.meta.title === 'The keeper who vanished' && /thumb-2/.test(r.episode.files.thumbnail), '✏ edit title / tags / thumbnail pick');
  const before = fakes.media.calls.filter((c) => c[0] === 'thumbs').length;
  r = await call('yt:remake', { id: ep.id, part: 'thumbnail', wait: true });
  assert(r.ok && fakes.media.calls.filter((c) => c[0] === 'thumbs').length === before + 1 && r.episode.state === 'review', '🔁 remake the thumbnail');
  assert((await call('yt:remake', { id: ep.id, part: 'bogus' })).error === 'BAD_PART', 'an unknown part → BAD_PART');
  assert((await call('yt:episode-step', { id: ep.id, step: 'bogus' })).error === 'BAD_STEP', 'an unknown step → BAD_STEP');
  r = await call('yt:episode-step', { id: ep.id, step: 'open' });
  assert(r.ok && opened.includes(r.path), '📂 open the episode folder');

  console.log('\n== approve → Export only (no yt-upload in this build) ==');
  r = await call('yt:approve', { id: ep.id, wait: true });
  let got = (await call('yt:episodes', { id: ep.id })).episode;
  assert(r.ok && got.state === 'approved' && got.exported && fs.existsSync(path.join(got.exported.dir, 'video.mp4')) && fs.existsSync(path.join(got.exported.dir, 'metadata.json')) && fs.existsSync(path.join(got.exported.dir, 'HOW-TO-UPLOAD.txt')), 'saved for a manual upload: video.mp4 + metadata.json + how-to');
  const meta = JSON.parse(fs.readFileSync(path.join(got.exported.dir, 'metadata.json'), 'utf8'));
  assert(meta.containsSyntheticMedia === true && meta.title === 'The keeper who vanished', 'the export carries the synthetic-content flag');

  console.log('\n== schedule / settings / calendar ==');
  r = await call('yt:schedule', { settings: { scheduler: { make_ahead_days: 7, idle_only: false } }, action: 'plan' });
  assert(r.ok && r.settings.scheduler.make_ahead_days === 7 && r.settings.scheduler.idle_only === false && r.action && r.action.ok, 'settings saved; planned 7 days ahead');
  assert(Array.isArray(r.calendar) && r.calendar.filter((c) => c.channel_id === chId).length >= 2 && r.scheduler.enabled === true, `calendar (${r.calendar.length} entries)`);
  r = await call('yt:channel-save', { channel: { id: chId, approval: 'auto' } });
  assert(r.ok && r.channel.approval === 'auto', '"Publish for me" switched on');
  st = await call('yt:status');
  assert(st.ok && st.channels === 1 && st.counts.approved === 1 && Array.isArray(st.week) && st.ai && Array.isArray(st.ai.panes), 'status: counts, this week, the AIs');

  console.log('\n== drop / stop ==');
  const eps = (await call('yt:episodes', { channel_id: chId })).episodes.filter((e) => e.state === 'idea');
  if (eps.length) {
    r = await call('yt:episode-step', { id: eps[0].id, step: 'drop' });
    assert(r.ok && r.episode.state === 'dropped', '✖ drop');
    assert(!(await call('yt:episodes', { channel_id: chId })).episodes.some((e) => e.id === eps[0].id), 'dropped episodes are hidden from the list');
  }
  assert((await call('yt:episode-step', { id: ep.id, step: 'stop' })).error === 'NOT_RUNNING', '⏹ stop when nothing runs → said');

  console.log('\n== logs carry no script, topic or title ==');
  const stLog = (await call('state:get')).log || [];
  const ytLines = stLog.filter((e) => /^yt-/.test(e.kind));
  const all = JSON.stringify(stLog);
  assert(ytLines.length > 10 && ytLines.every((e) => e.tag === 'media') && ytLines.some((e) => e.kind === 'yt-ai' && e.detail.who === 'claude' && e.detail.chars > 0), `the yt-* log lines (${ytLines.length}) are tagged media and say who answered and how long`);
  assert(!/keeper who vanished|Secrets of the lighthouse|ancient tower|second reviewer/i.test(all), 'the activity log has no topic, script, prompt or title');

  stopPanes();
  finish();
}
function finish() {
  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
}

async function uploadFlow(call, chId, planned, events) {
  console.log('\n== connect (yt-upload stand-in) ==');
  let st = await call('yt:status');
  assert(st.upload.available === true && st.upload.connected === false, 'the upload part is there, not connected');
  let r = await call('yt:connect', {});
  assert(!r.ok && r.error === 'NO_CLIENT', 'connect without an OAuth client → said');
  r = await call('yt:connect', { clientId: 'abc.apps.googleusercontent.com', clientSecret: 'shh' });
  assert(r.ok && r.connected, 'connected');
  const secretsFile = path.join(mock.app.getPath('userData'), 'youtube-secrets.json');
  assert(!fs.existsSync(secretsFile) || !fs.readFileSync(secretsFile, 'utf8').includes('r-token'), 'the refresh token is never written in plain text (sealed, or not kept when the OS can\'t seal)');
  st = await call('yt:status');
  assert(st.upload.connected === true && st.upload.quota && st.upload.quota.limit === 10000, 'status: connected + quota');

  console.log('\n== the next slot\'s episode → review → approve → scheduled with publishAt ==');
  const slot = planned.episodes[0];
  r = await call('yt:episode-step', { id: slot.id, step: 'next', wait: true });
  assert(r.ok && r.episode.state === 'review' && r.episode.topic.startsWith('Lighthouse ghosts'), `the slot's episode got an AI topic and was made (${r.episode && r.episode.topic})`);
  fakes.upload.state.failNext = { ok: false, code: 'QUOTA_EXCEEDED', message: 'The daily upload quota is used up.' };
  r = await call('yt:approve', { episode_id: slot.id, wait: true });
  let ep = (await call('yt:episodes', { id: slot.id })).episode;
  assert(!r.ok && ep.state === 'approved' && ep.retry_at && ep.errors.slice(-1)[0].code === 'QUOTA_EXCEEDED', 'quota exceeded → approved, waits for the reset');
  r = await call('yt:episode-step', { id: slot.id, step: 'upload', wait: true });
  ep = (await call('yt:episodes', { id: slot.id })).episode;
  const u = fakes.upload.state.uploads.slice(-1)[0];
  assert(r.ok && ep.state === 'scheduled' && ep.youtube.url === 'https://youtu.be/fake1' && u.publishAt === slot.publish_at && u.synthetic === true, 'uploaded as scheduled for its slot, synthetic disclosure on');
  assert(fakes.upload.state.thumbs.includes('fake1') && fakes.upload.state.playlists.some((x) => x[1] === 'Tales'), 'thumbnail set, added to the playlist');
  r = await call('yt:schedule', {});
  assert(r.calendar.some((c) => c.episode_id === slot.id && c.state === 'scheduled'), 'the calendar shows it scheduled');
  assert(events.some((e) => e.channel_ev === 'yt-episode' && e.type === 'failed' && e.error.code === 'QUOTA_EXCEEDED') && events.some((e) => e.channel_ev === 'yt-episode' && e.type === 'scheduled' && e.episode.youtube.url), 'yt-episode "failed" (quota, with the code) and "scheduled" (with the link) went out');
  r = await call('yt:disconnect');
  assert(r.ok && (await call('yt:status')).upload.connected === false, 'disconnected');
}
main().catch((e) => { console.error(e); process.exit(1); });
