'use strict';
// test/yt-bridge-ui.test.js — the 📺 tab's "📖 Books & 🌍 Languages" view (controls.html + yt-bridge-ui.js +
// yt-studio.js) in jsdom, wired to the REAL yt-main.js handlers (fake ipcMain, a stand-in Akọwe API, AI answers,
// the test-only media stand-in): the sub-tab, choosing a book and its settings, the plan with ▶ Make, the
// languages setting, 🌍 Translate on an episode, and that book / AI text is never turned into HTML.
// Run: node test/yt-bridge-ui.test.js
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
async function until(fn, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(40); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-bkui-'));

const EVIL = '<img src=x onerror="window.__pwned=1">';
const BR = '/api/projects/p-1/branches/main';
const AKOWE = {
  '/api/projects': [{ project_id: 'p-1', profile: { title: `Tide ${EVIL}`, author: 'Ada', blurb: 'A diver.' } }],
  [`${BR}/chapters`]: { chapters: [{ number: 1, title: 'Deep', words: 80 }] },
  [`${BR}/chapters/1`]: { number: 1, title: 'Deep', text: 'The water is cold. She dives anyway. The lamp flickers twice and goes dark below her.', of: 1 },
  [`${BR}/review/characters`]: { characters: [{ record_id: 'c1', name: 'Ines', sheet: { role: 'diver' } }] },
  [`${BR}/trailer`]: { trailer: null },
  [`${BR}/pictures`]: { chapters: [] },
};
function answer(text, n) {
  if (/second reviewer of a YouTube narration script about an author's own novel/.test(text)) return JSON.stringify({ ok: true, flagged_facts: [], issues: [], scenes: [] });
  if (/one picture prompt per scene/.test(text)) { const k = Number(/exactly (\d+) prompts/.exec(text)[1]); return JSON.stringify({ visuals: Array.from({ length: k }, () => 'deep sea, lamp') }); }
  if (/about the author's OWN book/.test(text)) { const s = (i) => ({ narration: `${i === 1 ? 'Would you dive into the dark?' : `Then ${i}.`} Ines checks her lamp, the cold water closes over her, and the reef waits below in silence.`, visual: 'reef', onscreen: '' }); return JSON.stringify({ title: 'Ines', scenes: [s(1), s(2), s(3)] }); }
  if (/Translate this YouTube video's title/.test(text)) { const lines = JSON.parse(/Narration \(\d+ scenes\):\n(\[[\s\S]*?\])\n\nAnswer/.exec(text)[1]); return JSON.stringify({ title: `ES ${EVIL}`, description: 'es', narration: lines.map((l) => `es ${l}`) }); }
  return fakes.answerYouTubePrompt(text, n);
}

const handlers = {};
const listeners = { yt: [], 'yt-episode': [] };
let n = 0;
installYouTube({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => TMP, logEvent: () => {},
  broadcast: (ch, p) => { for (const fn of listeners[ch] || []) fn(p); },
  askPane: async (site, text) => { n++; await tick(5); return { ok: true, text: answer(text, n) }; }, paneProblem: () => null,
  mediaDeps: () => ({ ffmpegPath: fakes.FF }), openPath: async () => '',
  akowe: { api: async (m, p) => { const k = p.split('?')[0]; return AKOWE[k] ? { status: 200, json: AKOWE[k] } : { status: 404, json: null }; }, conn: () => null },
});
const inv = (ch) => (p) => handlers[ch]({}, p || {});

(async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'controls.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/controls.html' });
  const w = dom.window;
  const yt = {
    channels: () => inv('yt:channels')(), channelSave: (channel) => inv('yt:channel-save')({ channel }), episodes: (f) => inv('yt:episodes')(f), review: () => inv('yt:review')(),
    schedule: (r) => inv('yt:schedule')(r), status: () => inv('yt:status')(), step: (id, step, extra) => inv('yt:episode-step')(Object.assign({}, extra || {}, { id, step })),
    book: (r) => inv('yt:book')(r), bookMake: (r) => inv('yt:book-make')(r), lang: (r) => inv('yt:lang')(r), langRun: (r) => inv('yt:lang-run')(r),
    onEvent: (cb) => listeners.yt.push(cb), onEpisode: (cb) => listeners['yt-episode'].push(cb),
  };
  w.api = new Proxy({ yt }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  w.confirm = () => true;
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'yt-bridge-ui.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'yt-studio.js'), 'utf8'));
  const d = w.document;
  const $ = (id) => d.getElementById(id);
  const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.Event('click', { bubbles: true }));

  console.log('\n== the 📖 Books & 🌍 Languages view ==');
  await inv('yt:channel-save')({ channel: { name: 'Deep Reads', format: 'shorts', target_seconds: 40, cadence: { days: [], time: '17:00' } } });
  click('tab-app-youtube');
  click('yt-sub-books');
  assert(!$('yt-view-books').hidden && $('yt-view-episodes').hidden && $('yt-sub-books').getAttribute('aria-selected') === 'true', 'the sub-tab shows its view');
  await until(() => $('yt-book-card') && $('yt-bk-book').options.length > 1);
  assert($('yt-bk-book').options[1].textContent.includes(EVIL) && !d.querySelector('#yt-bk-book img') && !w.__pwned, 'the book list (a title with HTML in it stays text)');
  $('yt-bk-book').value = 'p-1';
  $('yt-bk-feed').checked = true;
  for (const cb of $('yt-book-card').querySelectorAll('input[data-kind]')) cb.checked = ['spotlight', 'story60'].includes(cb.dataset.kind);
  click('btn-yt-bk-save');
  const ch = await until(async () => { const c = (await yt.channels()).channels[0]; return c.book && c.book.project_id === 'p-1' ? c : null; });
  assert(ch && ch.book.feed && ch.book.kinds.join() === 'story60,spotlight', 'saved: the book, "feed", the kinds');
  const rows = await until(() => { const r = $('yt-bk-items'); return r && r.children.length ? r : null; });
  assert(rows && [...rows.children].map((x) => x.dataset.key).join() === 'story60,spotlight:ines', 'the plan lists what the channel can make');
  click([...rows.children].find((x) => x.dataset.key === 'spotlight:ines').querySelector('button'));
  await until(() => /Started/.test($('yt-notice').textContent));
  const rq = await until(async () => { const r = await yt.review(); return r.count ? r : null; });
  assert(rq && rq.queue[0].topic.includes('meet Ines'), '▶ Make → the spotlight is made and waits in review');

  console.log('\n== 🌍 languages ==');
  click('yt-sub-books');
  await until(() => $('yt-lg-targets'));
  $('yt-lg-targets').value = 'es';
  click('btn-yt-lg-save');
  await until(async () => { const c = (await yt.channels()).channels[0]; return c.languages && c.languages.targets.join() === 'es'; });
  assert(true, 'saved: the languages');
  await until(() => $('yt-lg-limits') && $('btn-yt-lg-translate'));
  assert(/cannot add a second audio track/.test($('yt-lg-limits').textContent), 'what YouTube allows (and does not) is shown');
  click(await until(() => $('btn-yt-lg-translate'))); // re-found right before the click: a live refresh may have redrawn the panel
  await until(() => /Translating/.test($('yt-notice').textContent));
  const id = rq.queue[0].id;
  const st = await until(async () => { const s = await yt.lang({ id }); return s.langs.es && s.langs.es.state === 'ready' ? s : null; });
  assert(st && st.langs.es.title.includes('ES'), '🌍 Translate → the Spanish title, description and subtitles are made');
  click('yt-sub-episodes'); click('yt-sub-books');
  const det = await until(() => { const x = d.querySelector('#yt-lg-detail [data-lang="es"]'); return x && /translated/.test(x.textContent) ? x : null; });
  assert(det && /ES img src=x onerror/.test(det.textContent) && !det.querySelector('img') && !w.__pwned, 'the translated title is shown as text (and < > are taken out, as YouTube wants)');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
