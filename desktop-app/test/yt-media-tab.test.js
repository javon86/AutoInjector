'use strict';
// test/yt-media-tab.test.js — the media extras in the 📺 YouTube tab (controls.html + yt-media-studio.js + yt-studio.js
// in jsdom), wired to the REAL yt-main.js handlers on a fake ipcMain: 📡 Channels shows the four boxes (✂ Shorts,
// 🎨 Brand kit, 🧑 Host, 💬 Cards) and saves them with the channel; ✔ Review shows the episode's key-moment cards
// (edit, add, save) and, for a long video, ✂ the best moments; text from an AI is never turned into HTML.
// Run: node test/yt-media-tab.test.js
process.env.AUTOINJECTOR_YT_SCHEDULER = '0';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');
const mockElectron = require('./mock-electron'); // (yt-upload's status reads secret-store, which asks for electron)
const origLoad = Module._load;
Module._load = function (request) { if (request === 'electron') return mockElectron; return origLoad.apply(this, arguments); };
const { installYouTube } = require('../yt-main');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(40); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-media-tab-'));

const handlers = {};
const listeners = { yt: [], 'yt-episode': [] };
const app = installYouTube({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => TMP, logEvent: () => {}, broadcast: (ch, p) => { for (const fn of listeners[ch] || []) fn(p); }, askPane: async () => ({ ok: false, error: 'NO_AI' }), paneProblem: () => ({ code: 'TURNED_OFF', say: 'off' }), mediaDeps: () => ({}), openPath: async () => '' });
const inv = (ch) => (p) => handlers[ch]({}, p);

(async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'controls.html'), 'utf8');
  assert(/<script src="yt-media-studio\.js"><\/script>[\s\S]*<script src="yt-studio\.js"><\/script>/.test(html), 'controls.html loads yt-media-studio.js before yt-studio.js');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/controls.html' });
  const w = dom.window;
  const yt = {
    channels: () => inv('yt:channels')({}), channelSave: (channel) => inv('yt:channel-save')({ channel }), channelRemove: (id) => inv('yt:channel-save')({ id, remove: true }),
    episodes: (f) => inv('yt:episodes')(f || {}), episode: (id) => inv('yt:episodes')({ id }), make: (r) => inv('yt:episode-make')(r || {}),
    step: (id, step, extra) => inv('yt:episode-step')(Object.assign({}, extra || {}, { id, step })), review: () => inv('yt:review')({}),
    approve: (id, extra) => inv('yt:approve')(Object.assign({}, extra || {}, { id })), remake: (id, part, extra) => inv('yt:remake')(Object.assign({}, extra || {}, { id, part })),
    schedule: (r) => inv('yt:schedule')(r || {}), status: () => inv('yt:status')({}), connect: (c) => inv('yt:connect')(c || {}), disconnect: () => inv('yt:disconnect')({}),
    shorts: (r) => inv('yt:shorts')(r || {}), brand: (r) => inv('yt:brand')(r || {}), host: (r) => inv('yt:host')(r || {}), cards: (r) => inv('yt:cards')(r || {}),
    onEvent: (cb) => listeners.yt.push(cb), onEpisode: (cb) => listeners['yt-episode'].push(cb),
  };
  w.api = new Proxy({ yt, akoweTab: async () => ({}) }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  w.confirm = () => true;
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'yt-media-studio.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'yt-studio.js'), 'utf8'));
  const d = w.document; const $ = (id) => d.getElementById(id);
  const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.Event('click', { bubbles: true }));
  const setVal = (el, v) => { const e = typeof el === 'string' ? $(el) : el; e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
  assert(typeof w.ytMediaExtras.channelSection === 'function' && typeof w.ytMediaExtras.reviewSection === 'function', 'window.ytMediaExtras is there');

  console.log('\n== 📡 Channels: the four boxes ==');
  const made = await yt.channelSave({ name: 'Deep Sea', format: 'long', target_seconds: 120 });
  click('tab-app-youtube');
  click('yt-sub-channels');
  await until(() => d.querySelector('#yt-view-channels .yt-item'));
  click(d.querySelector('#yt-view-channels .yt-item'));
  await until(() => $('yt-media-extras'));
  assert(['yt-x-shorts', 'yt-x-brand', 'yt-x-host', 'yt-x-cards'].every((id) => $(id)), 'Shorts, Brand kit, Host and Cards boxes are in the channel form');
  assert($('yt-sc-on').checked && !$('yt-sc-auto').checked && $('yt-sc-count').value === '3' && !$('yt-br-on').checked && !$('yt-ho-on').checked && $('yt-kc-on').checked, 'the defaults show (Shorts offered, not automatic; brand / host off; cards on)');
  assert(/not a map/.test($('yt-x-cards').textContent) && /never a real person/.test($('yt-x-host').textContent) && /Only files you supply/.test($('yt-x-brand').textContent), 'the honest notes are there (cards are labels, not maps; the host is made up; only your files)');
  $('yt-sc-auto').checked = true; setVal('yt-sc-count', '4'); setVal('yt-sc-reframe', 'crop');
  $('yt-br-on').checked = true; setVal('yt-br-logo', '/my/logo.png'); setVal('yt-br-accent', '#00b4d8'); setVal('yt-br-corner', 'bottom-left');
  $('yt-ho-on').checked = true; setVal('yt-ho-look', 'a robot with a teapot head'); setVal('yt-ho-lock', 'Teabot'); setVal('yt-ho-appears', 'every_n');
  $('yt-kc-quo').checked = false; setVal('yt-kc-max', '2');
  click('btn-yt-ch-save');
  await until(() => /Saved/.test($('yt-notice').textContent));
  const ch = (await yt.channels()).channels.find((c) => c.id === made.channel.id);
  assert(ch.shorts_cut.auto && ch.shorts_cut.count === 4 && ch.shorts_cut.reframe === 'crop', '✂ saved: automatic, 4, crop');
  assert(ch.brand.enabled && ch.brand.logo === '/my/logo.png' && ch.brand.accent === '#00B4D8' && ch.brand.corner === 'bottom-left', '🎨 saved: on, logo, accent colour, corner');
  assert(ch.host.enabled && ch.host.look === 'a robot with a teapot head' && ch.host.character_lock === 'Teabot' && ch.host.appears === 'every_n', '🧑 saved: look, lock, every Nth scene');
  assert(ch.key_cards.enabled && !ch.key_cards.quotes && ch.key_cards.max_per_scene === 2, '💬 saved: quotes off, 2 per scene');
  assert(ch.name === 'Deep Sea' && ch.format === 'long', 'the rest of the channel is unchanged');
  click(d.querySelector('#yt-view-channels .yt-item'));
  await until(() => $('yt-br-logo'));
  assert($('yt-br-logo').value === '/my/logo.png' && $('yt-ho-look').value === 'a robot with a teapot head' && $('btn-yt-br-preview') && $('btn-yt-ho-test'), 'opened again: the values are back, 🖼 Preview and 🧪 Test are offered');

  console.log('\n== ✔ Review: cards and Shorts ==');
  const e = app.store.createEpisode(ch.id, { topic: 'deep' }).episode;
  app.store.updateEpisode(e.id, (x) => { x.script = { title: 'Deep', scenes: [{ narration: 'The trench is 11,000 meters deep. Why so deep?', visual: 'a', onscreen: '' }, { narration: '<img src=x onerror="window.__pwned=1"> silence', visual: 'b', onscreen: '' }] }; x.meta.title = 'Deep'; x.state = 'review'; return x; });
  click('yt-sub-review');
  await until(() => $('yt-x-cards-edit'));
  assert($('yt-x-shorts-make') && $('btn-yt-shorts-plan') && $('btn-yt-shorts-make'), 'a long video in review offers ✂ Shorts (moments first, then make)');
  $('yt-x-cards-edit').open = true; $('yt-x-cards-edit').dispatchEvent(new w.Event('toggle'));
  await until(() => $('btn-yt-cards-save'));
  const rows = $('yt-x-cards-list').querySelectorAll('[data-card]');
  assert(rows.length === 1 && rows[0].querySelector('input').value === '11,000 meters', `the automatic card of scene 1 is listed (${rows.length})`);
  assert(!w.__pwned && !$('yt-x-cards-list').querySelector('img'), 'narration with "<img onerror>" is shown as text, never HTML');
  const addBtns = [...$('yt-x-cards-list').querySelectorAll('button')].filter((b) => /＋ Card/.test(b.textContent));
  click(addBtns[1]);
  await until(() => $('yt-x-cards-list').querySelectorAll('[data-card]').length === 2);
  const newRow = $('yt-x-cards-list').querySelector('[data-card="1-0"]');
  setVal(newRow.querySelector('select'), 'place'); setVal(newRow.querySelectorAll('input')[0], 'Challenger Deep');
  click('btn-yt-cards-save');
  await until(() => /Saved/.test($('yt-notice').textContent));
  const saved = app.store.getEpisode(e.id).key_cards;
  assert(saved && saved[0][0].text === '11,000 meters' && saved[1][0].kind === 'place' && saved[1][0].text === 'Challenger Deep', '💾 Save cards: the edited cards are kept on the episode');
  click('btn-yt-shorts-plan');
  await until(() => /scenes|No run|no narration/i.test($('yt-x-moments').textContent));
  assert(/make the long video first/.test($('yt-x-moments').textContent), 'without the long video\'s files the moments say plainly what is missing');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { app.stop(); fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
