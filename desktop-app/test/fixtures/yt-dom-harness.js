'use strict';
// test/fixtures/yt-dom-harness.js — TEST-ONLY: the whole 📺 YouTube tab (controls.html + every yt-*-ui.js module +
// yt-studio.js) in jsdom, wired to the REAL yt-main.js handlers through the REAL preload.js (a fake electron whose
// ipcRenderer.invoke records every channel and its payload, then calls the handler). Seeds one channel with an
// episode in ✔ Review and one published episode (fake media + fake uploader from yt-fakes.js).
// Used by test/yt-dom-coverage.test.js and test/yt-autopilot-tab.test.js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..');
const UI_SCRIPTS = ['controls.js', 'yt-content-ui.js', 'yt-comfy-ui.js', 'yt-media-studio.js', 'yt-profile-ui.js', 'yt-bridge-ui.js', 'yt-studio.js', 'yt-insight-ui.js', 'yt-engage-ui.js', 'yt-autopilot-ui.js'];
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(40); } return null; }

/** ✨ a full suggestion (yt-autofill.js) and the second AI's check, as the fake panes answer them */
const SUGGESTION = {
  channel: { name: 'Abyss Files', niche: 'deep-sea creatures', topics: ['The vampire squid', 'Why anglerfish glow', 'Giant isopods', 'The barreleye fish'], audience: 'teens who love strange animals', tone: 'curious, a little spooky, never gross', format: 'shorts', target_seconds: 45, language: 'en', voice: 'en_US-amy-medium', visual: { style: 'dark blue bioluminescent illustration', recipe: 'Deep blue', character_lock: 'Captain Nova' }, music: { file: 'abyss-theme.mp3', volume: 0.2 }, meta_style: { title: 'a question in the title', description: 'two lines and the sources', tags: ['deep sea', 'ocean', 'animals'], category: '28' }, made_for_kids: false, cadence: { days: ['tue', 'fri'], time: '18:00' } },
  profile: { about: { description: 'Strange creatures of the deep sea, explained in under a minute.', tagline: 'The deep, decoded', age_min: 13, age_max: 19, rating: 'teens', avoid: ['gore'] }, host: { who: 'Nova, a submarine pilot', personality: 'curious', speech: 'short sentences', catchphrases: ['Dive with me'], never_says: ['gross'] }, continuity: 'warn' },
  host: { enabled: true, name: 'Nova', look: 'a cartoon submarine pilot with a yellow helmet', appears: 'intro_outro', animate: false, in_thumbnail: true },
  facts: [{ text: 'Nova pilots the submarine Lantern', kind: 'backstory' }],
  content: { facts: { on: true, block_unsupported: true }, pronunciation: { on: true, words: [{ word: 'isopod', say: 'eye-so-pod' }] } },
  extras: { brand: { enabled: true, accent: '#11aaee', text: '#ffffff', font_file: 'NoSuchFont.ttf' }, key_cards: { enabled: true }, shorts_cut: { enabled: false } },
  workflows: { use: 'current', rebuild: false },
  languages: { targets: ['es'], localize: true, captions: true },
  insight: { trends: { enabled: true, propose: true } },
  comments: { pinned: true, replies: true, max_replies_per_day: 8, style: 'friendly' },
  why: 'Teens like strange animals; a host makes it a series.',
};
function answerExtra(text) {
  if (/You set up a YouTube channel that an AI makes/.test(text)) return JSON.stringify(SUGGESTION);
  if (/second reviewer of a suggested YouTube channel/.test(text)) return JSON.stringify({ ok: true });
  if (/panel of AIs/.test(text) && /"vote"/.test(text)) return JSON.stringify({ vote: 'agree', reason: 'fine' });
  return null;
}

/**
 * build({ askPane?, extra? }) → { w, d, $, handlers, calls, app, inv, chId, reviewId, publishedId, TMP, click, setVal, settle, close }
 * calls = every ipcRenderer.invoke from the window: [{ ch, payload }]
 */
async function build(opts = {}) {
  process.env.AUTOINJECTOR_YT_SCHEDULER = '0';
  const fakes = require('./yt-fakes');
  fakes.install(Module, { withUpload: true });
  const { JSDOM } = require('jsdom');
  const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), opts.prefix || 'yt-dom-'));
  const handlers = {};
  const listeners = {};
  const calls = [];
  let n = 0;
  const { installYouTube } = require('../../yt-main');
  const app = installYouTube(Object.assign({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => path.join(TMP, 'yt'), logEvent: () => {},
    broadcast: (ch, p) => { for (const fn of listeners[ch] || []) { try { fn({}, p); } catch (_) {} } },
    askPane: opts.askPane || (async (site, text) => { n++; await tick(2); const own = opts.answer ? opts.answer(text, site, n) : null; if (own && typeof own === 'object') return own; return { ok: true, text: own != null ? own : answerExtra(text, site) || fakes.answerYouTubePrompt(text, n) }; }),
    paneProblem: opts.paneProblem || (() => null),
    mediaDeps: () => ({ ffmpegPath: fakes.FF }),
    openPath: async () => '',
    inventory: opts.inventory || (async () => ({ voices: ['en_US-amy-medium', 'en_GB-alan-low'], recipes: ['Deep blue'], locks: ['Captain Nova'], fonts: [], music: [] })),
  }, opts.extra || {}));
  const inv = (ch) => (p) => handlers[ch]({}, p);

  // the real preload.js with a fake electron
  let exposed = null;
  const fakeElectron = {
    contextBridge: { exposeInMainWorld: (name, obj) => { if (name === 'api') exposed = obj; } },
    ipcRenderer: {
      invoke: async (ch, ...args) => { calls.push({ ch, payload: args[0] }); if (handlers[ch]) return handlers[ch]({}, ...args); if (/^sd:gallery/.test(ch)) return { ok: true, items: [] }; return {}; },
      on: (ch, fn) => { (listeners[ch] = listeners[ch] || []).push(fn); }, send: () => {}, removeListener: () => {}, removeAllListeners: () => {},
    },
    webUtils: { getPathForFile: () => '' },
  };
  const orig = Module._load;
  Module._load = function (request) { if (request === 'electron') return fakeElectron; return orig.apply(this, arguments); };
  delete require.cache[require.resolve(path.join(ROOT, 'preload.js'))];
  require(path.join(ROOT, 'preload.js'));
  Module._load = orig;

  // seed: a channel, an episode waiting in review, an episode on YouTube
  const ch = (await inv('yt:channel-save')({ channel: { name: 'Lighthouse Tales', niche: 'lighthouses', format: 'shorts', target_seconds: 40, cadence: { days: [2, 6], time: '09:15' } } })).channel;
  for (const e of (await inv('yt:episodes')({})).episodes) await inv('yt:episode-step')({ id: e.id, step: 'drop' });
  await inv('yt:connect')({ clientId: 'test-client' });
  const pub = await inv('yt:episode-make')({ channel_id: ch.id, topic: 'The first keeper', wait: true });
  await inv('yt:approve')({ id: pub.episode.id, wait: true });
  const rev = await inv('yt:episode-make')({ channel_id: ch.id, topic: 'The keeper who vanished', wait: true });

  const html = fs.readFileSync(path.join(ROOT, 'controls.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/controls.html' });
  const w = dom.window;
  w.api = exposed;
  w.confirm = () => true;
  w.prompt = () => 'Answer';
  w.alert = () => {};
  w.open = () => null;
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
  w.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
  w.HTMLMediaElement.prototype.pause = function () {};
  for (const f of UI_SCRIPTS) {
    const file = path.join(ROOT, f);
    if (!fs.existsSync(file)) continue;
    try { w.eval(fs.readFileSync(file, 'utf8')); } catch (e) { if (f !== 'controls.js') throw e; }
  }
  const d = w.document;
  const $ = (id) => d.getElementById(id);
  const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const setVal = (el, v) => { const e = typeof el === 'string' ? $(el) : el; e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
  /** waits until no new invoke came for a moment */
  async function settle(quiet = 120, max = 8000) {
    const end = Date.now() + max;
    let last = calls.length; let since = Date.now();
    while (Date.now() < end) { await tick(30); if (calls.length !== last) { last = calls.length; since = Date.now(); } else if (Date.now() - since >= quiet) break; }
  }
  $('tab-app-youtube').click();
  await settle();
  return {
    w, d, $, handlers, calls, app, inv, chId: ch.id, reviewId: rev.episode.id, publishedId: pub.episode.id, TMP, click, setVal, settle, until, tick, fakes,
    close() { try { app.stop(); } catch (_) {} try { w.close(); } catch (_) {} try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {} },
  };
}

module.exports = { build, UI_SCRIPTS, tick, until, SUGGESTION, answerExtra };
