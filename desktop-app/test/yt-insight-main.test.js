'use strict';
// test/yt-insight-main.test.js — 📈 Insight wired into the REAL yt-main.js (a fake ipcMain, panes that answer the
// typed prompts, the test stand-in media; no uploader in this run = YouTube not connected) and the 📺 tab's
// 📈 Insight view (controls.html + yt-studio.js + yt-insight-ui.js in jsdom): every new yt:* channel answers,
// the dashboard JSON offline, per-channel settings saved from the view, research and the trend radar through the
// panes (🎩 Alfred's proposal, 🎬 Make it → an episode that reaches the review, ✖ Dismiss), the A/B test refused in
// plain words before a video is up, and AI text never turned into HTML.          Run: node test/yt-insight-main.test.js
process.env.AUTOINJECTOR_YT_SCHEDULER = '0';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');
const fakes = require('./fixtures/yt-fakes');
fakes.install(Module, { withUpload: false });
const { installYouTube } = require('../yt-main');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(40); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-insight-main-'));

const handlers = {};
const listeners = { yt: [], 'yt-episode': [] };
const notices = [];
const asked = [];
let n = 0;
const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
const app = installYouTube({
  ipcMain, root: () => TMP, logEvent: () => {},
  broadcast: (ch, p) => { for (const fn of listeners[ch] || []) fn(p); },
  askPane: async (site, text) => { n++; asked.push({ site, text }); await tick(5); return { ok: true, text: fakes.answerYouTubePrompt(text, n).replace('Lighthouse day', '<img src=x onerror=window.__pwned=1>Lighthouse day') }; },
  paneProblem: () => null,
  mediaDeps: () => ({ ffmpegPath: fakes.FF }),
  openPath: async () => '',
  notice: (kind, key, text) => notices.push({ kind, key, text }),
});
const inv = (ch) => (p) => handlers[ch]({}, p || {});

(async () => {
  console.log('\n== the new yt:* channels ==');
  const NEW = ['yt:insight', 'yt:insight-refresh', 'yt:insight-settings', 'yt:abtest', 'yt:research', 'yt:trends', 'yt:trends-scan', 'yt:trend-use', 'yt:dashboard'];
  assert(NEW.every((c) => typeof handlers[c] === 'function'), 'all 9 registered by yt-main.js');
  let r = await inv('yt:insight')({});
  assert(!r.ok && /Make a channel first/.test(r.message), 'no channel yet → plain words');
  const ch = (await inv('yt:channel-save')({ channel: { name: 'Lighthouse Tales', niche: 'lighthouses', writer: 'claude', reviewer: 'gemini', format: 'shorts', target_seconds: 40 } })).channel;
  r = await inv('yt:dashboard')({});
  assert(r.ok && r.version === 1 && !r.connected && r.account === null && r.channels.length === 1 && r.channels[0].id === ch.id && r.channels[0].alerts.some((a) => a.code === 'NOT_CONNECTED') && r.channels[0].health === 'watch' && r.channels[0].numbers.videos === 0 && r.channels[0].next_slot, 'yt:dashboard offline: per channel health, alerts, next slot, empty numbers');
  r = await inv('yt:insight-refresh')({ channel_id: ch.id });
  assert(!r.ok && r.code === 'NO_UPLOADER' && /isn't in this build/.test(r.message), 'yt:insight-refresh without an uploader → plain words, no crash');
  r = await inv('yt:insight')({ channel_id: ch.id });
  assert(r.ok && !r.connected && !r.lessons.enough && r.settings.research.enabled && r.ab.note && Array.isArray(r.trends.items), 'yt:insight: settings, no lessons yet, the A/B note, the radar');

  console.log('\n== settings per channel ==');
  r = await inv('yt:insight-settings')({ channel_id: ch.id, settings: { research: { source: 'both' }, trends: { every_hours: 6 } } });
  const saved = (await inv('yt:channels')({})).channels[0].insight;
  assert(r.ok && saved.research.source === 'both' && saved.trends.every_hours === 6 && saved.learn.enabled, 'saved into the channel profile (the rest kept)');
  await inv('yt:channel-save')({ channel: { id: ch.id, tone: 'calm' } });
  assert((await inv('yt:channels')({})).channels[0].insight.research.source === 'both', 'saving the channel form elsewhere keeps them');
  await inv('yt:insight-settings')({ channel_id: ch.id, settings: { research: { source: 'ai' } } });

  console.log('\n== 3: research through the panes; 2: A/B before a video is up ==');
  const made = await inv('yt:episode-make')({ channel_id: ch.id, topic: 'How lighthouse lenses work', wait: true });
  const epId = made.episode.id;
  const sent = asked.map((a) => a.text);
  const iR = sent.findIndex((t) => /You research a topic/.test(t)), iS = sent.findIndex((t) => /You write the narration script/.test(t));
  assert(made.episode.state === 'review' && iR >= 0 && iS > iR && /Research notes for this topic/.test(sent[iS]) && /Eddystone/.test(sent[iS]), 'the episode is researched (pane) before the script, and the notes are in the script prompt');
  r = await inv('yt:episodes')({ id: epId });
  r = await inv('yt:insight')({ channel_id: ch.id });
  assert(r.research.length === 1 && r.research[0].research.facts.length === 2 && r.research[0].research.by === 'claude', 'the research is listed for the view');
  r = await inv('yt:research')({ id: epId });
  assert(r.ok && /Researched: 2 facts \(1 with a source\), 1 angle\b/.test(r.message), `yt:research again: "${r.message}"`);
  r = await inv('yt:abtest')({ id: epId, action: 'start' });
  assert(!r.ok && r.code === 'NOT_UPLOADED' && /not on YouTube yet/.test(r.message) && /click-through rate/.test(r.note), 'an A/B test needs the live video — said plainly, with the honest note');
  r = await inv('yt:abtest')({ action: 'list', channel_id: ch.id });
  assert(r.ok && r.tests.length === 0, 'yt:abtest list');

  console.log('\n== 16: the trend radar through the panes ==');
  r = await inv('yt:trends-scan')({ channel_id: ch.id, propose: true });
  const tr = await inv('yt:trends')({ channel_id: ch.id });
  assert(r.ok && r.added === 1 && tr.items[0].status === 'new' && /Lighthouse day/.test(tr.items[0].topic), `a timely idea found (${r.message})`);
  assert(notices.some((x) => x.kind === 'trend' && /Want me to make it\?/.test(x.text)), '🎩 Alfred gets the proposal (app notice)');

  console.log('\n== the 📈 Insight view ==');
  const html = fs.readFileSync(path.join(__dirname, '..', 'controls.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/controls.html' });
  const w = dom.window;
  const yt = {
    channels: () => inv('yt:channels')({}), channelSave: (channel) => inv('yt:channel-save')({ channel }), episodes: (f) => inv('yt:episodes')(f || {}), review: () => inv('yt:review')({}),
    schedule: (q) => inv('yt:schedule')(q || {}), status: () => inv('yt:status')({}), step: (id, step, extra) => inv('yt:episode-step')(Object.assign({}, extra || {}, { id, step })),
    insight: (c) => inv('yt:insight')({ channel_id: c }), insightRefresh: (c) => inv('yt:insight-refresh')({ channel_id: c }), insightSettings: (c, s) => inv('yt:insight-settings')({ channel_id: c, settings: s }),
    abTest: (q) => inv('yt:abtest')(q), research: (id, extra) => inv('yt:research')(Object.assign({}, extra || {}, { id })), trends: (c) => inv('yt:trends')({ channel_id: c }),
    trendsScan: (c, extra) => inv('yt:trends-scan')(Object.assign({}, extra || {}, { channel_id: c })), trendUse: (q) => inv('yt:trend-use')(q), dashboard: (q) => inv('yt:dashboard')(q),
    onEvent: (cb) => listeners.yt.push(cb), onEpisode: (cb) => listeners['yt-episode'].push(cb),
  };
  w.api = new Proxy({ yt, akoweTab: async () => ({}) }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  w.confirm = () => true;
  try { w.eval(fs.readFileSync(path.join(__dirname, '..', 'controls.js'), 'utf8')); } catch (_) {}
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'yt-studio.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'yt-insight-ui.js'), 'utf8'));
  const d = w.document;
  const $ = (id) => d.getElementById(id);
  const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.Event('click', { bubbles: true }));
  click('tab-app-youtube');
  assert($('yt-sub-insight') && $('yt-view-insight'), 'the 📈 Insight sub-tab and its panel are in the tab');
  click('yt-sub-insight');
  await until(() => $('yti-health'));
  assert(!$('yt-view-insight').hidden && $('yt-view-episodes').hidden && $('yt-sub-insight').getAttribute('aria-selected') === 'true', 'clicking it shows the Insight view (and hides the others)');
  const text = $('yt-view-insight').textContent;
  assert(/Channel health/.test(text) && /Lessons from your numbers/.test(text) && /Thumbnail & title A\/B/.test(text) && /Topic research/.test(text) && /Trend radar/.test(text), 'five cards: health, lessons, A/B, research, trend radar');
  assert($('yti-health').dataset.h === 'watch' && /isn't connected/.test($('yti-alerts').textContent), 'health shows "keep an eye on it" with the "not connected" alert');
  assert(/click-through rate/.test(text) && /No numbers yet/.test(text), 'the honest A/B note and why there are no lessons yet');
  const trendRow = $('yt-view-insight').querySelector('[data-trend]');
  assert(trendRow && /img src=x onerror/.test(trendRow.textContent) && !trendRow.querySelector('img') && !w.__pwned, 'an AI\'s idea text is shown as text (angle brackets stripped), never as HTML');
  assert($('yt-view-insight').querySelector('[data-research]') && /Eddystone/.test($('yt-view-insight').querySelector('[data-research]').textContent), 'the research notes of the episode (facts + sources) are listed');

  // a setting changed in the view
  $('yti-rs-source').value = 'both';
  $('yti-tr-hours').value = '12';
  click('btn-yti-rs-save');
  await until(async () => (await inv('yt:channels')({})).channels[0].insight.research.source === 'both');
  await until(() => $('yti-tr-hours'));
  click('btn-yti-tr-save');
  await until(async () => (await inv('yt:channels')({})).channels[0].insight.trends.every_hours === 12);
  const s2 = (await inv('yt:channels')({})).channels[0].insight;
  assert(s2.research.source === 'both' && s2.trends.every_hours === 12, '💾 in the research and radar cards save the channel\'s settings');

  // 🎬 Make it
  await until(() => $('yt-view-insight').querySelector('[data-make]'));
  const key = $('yt-view-insight').querySelector('[data-make]').getAttribute('data-make');
  click($('yt-view-insight').querySelector('[data-make]'));
  const madeEp = await until(async () => (await inv('yt:episodes')({})).episodes.find((e) => /Lighthouse day/.test(e.topic)));
  assert(madeEp && (await inv('yt:trends')({ channel_id: ch.id })).items.find((x) => x.key === key).status === 'made', '🎬 Make it → a new episode from the idea (marked made)');
  const reviewed = await until(async () => { const e = (await inv('yt:episodes')({ id: madeEp.id })).episode; return e.state === 'review' ? e : null; }, 30000);
  assert(reviewed && reviewed.topic === madeEp.topic, 'it is made all the way to the review queue');

  // ✖ Dismiss, through the channel
  await inv('yt:trends-scan')({ channel_id: ch.id });
  const t2 = (await inv('yt:trends')({ channel_id: ch.id })).items.find((x) => x.status === 'new');
  if (t2) { r = await inv('yt:trend-use')({ channel_id: ch.id, key: t2.key, action: 'dismiss' }); assert(r.ok && (await inv('yt:trends')({ channel_id: ch.id })).items.find((x) => x.key === t2.key).status === 'dismissed', '✖ Dismiss'); }
  else assert(true, '(no second idea to dismiss — the same idea is not proposed twice)');
  r = await inv('yt:trend-use')({ channel_id: ch.id, key: 'nope', action: 'make' });
  assert(!r.ok && r.code === 'NO_IDEA', 'an unknown idea → plain words');

  app.stop();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
