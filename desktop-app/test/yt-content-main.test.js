'use strict';
// test/yt-content-main.test.js — 📺 the content features in the app: the REAL yt-main.js handlers (a fake ipcMain;
// fake AI panes answer the typed prompts; the test-only media stand-ins of test/fixtures/yt-fakes.js — real tiny
// ffmpeg files when ffmpeg is there) and the 📺 tab in jsdom (controls.html + yt-content-ui.js + yt-studio.js):
//   the yt:facts / yt:series / yt:pronounce / yt:story / yt:debate / yt:remix channels; 📡 Channels → 🧩 Content
//   saves every section; ✔ Review shows the fact check and lets you correct a claim; 🧩 Series & more makes a series
//   and a debate and tries the pronunciation; AI text never becomes HTML; logs carry no text.
// Run: node test/yt-content-main.test.js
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
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-cmain-'));

// ---- the panes: the pipeline's prompts (yt-fakes) + the content features' own
const asked = [];
function answer(site, text, n) {
  asked.push({ site, kind: /careful fact checker/.test(text) ? 'facts' : /Plan a \d+-part/.test(text) ? 'outline' : /judge of a debate/.test(text) ? 'judge' : /public debate/.test(text) ? 'turn' : 'other' });
  if (/careful fact checker/.test(text)) return JSON.stringify({ claims: [{ scene: 1, claim: 'The <b>Bell Rock</b> lighthouse is 200 years old.', verdict: 'supported', source_title: 'Northern Lighthouse Board', url: 'https://www.nlb.org.uk/bell-rock' }, { scene: 2, claim: 'Keepers saw ghosts.', verdict: 'unsupported', url: '', note: 'Folklore only.' }] });
  if (/Plan a \d+-part YouTube series/.test(text)) return JSON.stringify({ parts: ['The first keepers', 'The storm of 1900', 'The last keeper'] });
  if (/judge of a debate/.test(text)) return JSON.stringify({ winner: 'for', verdict: 'For made the clearer case.', reason: 'clarity' });
  if (/public debate/.test(text)) return JSON.stringify({ argument: `${/argue FOR/.test(text) ? 'For' : 'Against'} says lighthouses still matter ${n} because ships need them at night near rocks.`, visual: 'a lighthouse' });
  return fakes.answerYouTubePrompt(text, n);
}
const handlers = {};
const listeners = { yt: [], 'yt-episode': [] };
const logs = [];
let n = 0;
const app = installYouTube({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => TMP, logEvent: (k, d) => logs.push([k, d]),
  broadcast: (ch, p) => { for (const fn of listeners[ch] || []) fn(p); },
  askPane: async (site, text) => { n++; await tick(3); return { ok: true, text: answer(site, text, n) }; },
  paneProblem: () => null, mediaDeps: () => ({ ffmpegPath: fakes.FF }), openPath: async () => '',
  fetch: async () => ({ status: 200, body: null }), // the source links "open" (no internet in tests)
});
const inv = (ch) => (p) => handlers[ch]({}, p);

(async () => {
  console.log('\n== the channels ==');
  for (const c of ['yt:facts', 'yt:series', 'yt:pronounce', 'yt:story', 'yt:debate', 'yt:remix']) assert(typeof handlers[c] === 'function', `${c} is registered`);
  assert(app.content && app.content.extensions.length === 6, 'the pipeline has the six content hooks');

  // ---- the window
  const html = fs.readFileSync(path.join(__dirname, '..', 'controls.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/controls.html' });
  const w = dom.window;
  const yt = {
    channels: () => inv('yt:channels')({}), channelSave: (channel) => inv('yt:channel-save')({ channel }), channelRemove: (id) => inv('yt:channel-save')({ id, remove: true }),
    episodes: (f) => inv('yt:episodes')(f || {}), episode: (id) => inv('yt:episodes')({ id }), make: (r) => inv('yt:episode-make')(r || {}),
    step: (id, step, extra) => inv('yt:episode-step')(Object.assign({}, extra || {}, { id, step })), review: () => inv('yt:review')({}),
    approve: (id, extra) => inv('yt:approve')(Object.assign({}, extra || {}, { id })), remake: (id, part, extra) => inv('yt:remake')(Object.assign({}, extra || {}, { id, part })),
    schedule: (r) => inv('yt:schedule')(r || {}), status: () => inv('yt:status')({}), connect: (c) => inv('yt:connect')(c || {}), disconnect: () => inv('yt:disconnect')({}),
    facts: (r) => inv('yt:facts')(r), series: (r) => inv('yt:series')(r), pronounce: (r) => inv('yt:pronounce')(r), story: (r) => inv('yt:story')(r), debate: (r) => inv('yt:debate')(r), remix: (r) => inv('yt:remix')(r),
    onEvent: (cb) => listeners.yt.push(cb), onEpisode: (cb) => listeners['yt-episode'].push(cb),
  };
  const opened = [];
  w.api = new Proxy({ yt, akoweTab: async () => ({}), openExternal: (u) => { opened.push(u); } }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  w.confirm = () => true;
  let promptAnswer = null;
  w.prompt = () => promptAnswer;
  try { w.eval(fs.readFileSync(path.join(__dirname, '..', 'controls.js'), 'utf8')); } catch (e) { console.log('controls.js threw (ignored for this test):', e.message); }
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'yt-content-ui.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'yt-studio.js'), 'utf8'));
  const d = w.document;
  const $ = (id) => d.getElementById(id);
  const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.Event('click', { bubbles: true }));
  const setVal = (id, v) => { $(id).value = v; $(id).dispatchEvent(new w.Event('input', { bubbles: true })); };

  console.log('\n== 📡 Channels → 🧩 Content ==');
  $('tab-app-youtube').click();
  await until(() => $('btn-yt-first-channel'));
  click('btn-yt-first-channel');
  await until(() => $('yt-cc'));
  assert($('yt-cc') && $('yt-cc-facts-on').checked && $('yt-cc-series-on').checked && !$('yt-cc-story-on').checked && !$('yt-cc-debate-on').checked && $('yt-cc-remix-on').checked, 'the channel form has the 🧩 Content settings with their defaults');
  setVal('yt-ch-name', 'Lighthouse Tales'); setVal('yt-ch-niche', 'lighthouses');
  setVal('yt-cc-pr-words', 'Bell Rock = bell rok\nNLB = en el bee');
  setVal('yt-cc-debate-va', 'piper-a'); setVal('yt-cc-debate-vb', 'piper-b'); setVal('yt-cc-debate-rounds', '1');
  $('yt-cc-facts-links').checked = true;
  click('btn-yt-ch-save');
  await until(() => /Channel “Lighthouse Tales” made/.test($('yt-notice').textContent));
  let ch = (await yt.channels()).channels[0];
  assert(ch.content.pronunciation.words.length === 2 && ch.content.pronunciation.words[0].say === 'bell rok' && ch.content.debate.voice_a === 'piper-a' && ch.content.debate.rounds === 1 && ch.content.facts.on, 'saved: the pronunciation words, the debate voices and rounds, facts on');
  for (const e of (await yt.episodes({})).episodes) await yt.step(e.id, 'drop'); // the planned slots: not this test

  console.log('\n== 🗣 yt:pronounce ==');
  let r = await yt.pronounce({ channel_id: ch.id, text: 'The Bell Rock light (NLB).' });
  assert(r.ok && r.text === 'The bell rok light (en el bee).' && r.changed === 2, `how the voice will read it: "${r.text}"`);
  r = await yt.pronounce({ channel_id: ch.id, words: [{ word: 'Bell Rock', say: 'bell rok' }], on: true });
  assert(r.ok && r.words.length === 1 && /from now on/.test(r.message), 'saving the dictionary (the whole list)');
  assert(!(await yt.pronounce({ channel_id: 'ch-nope' })).ok, 'an unknown channel is refused');

  console.log('\n== an episode → ✔ Review with the fact check ==');
  r = await yt.make({ channel_id: ch.id, topic: 'The Bell Rock keepers' });
  const rq = await until(async () => { const x = await yt.review(); return x.count ? x : null; }, 60000);
  assert(rq && rq.queue[0].facts && rq.queue[0].facts.claims.length === 3 && rq.queue[0].facts.claims[0].link === 'ok', 'made → waits in review with its fact check (2 claims + the second reviewer\'s flagged one; the link opened)');
  assert(/Sources:\n• Northern Lighthouse Board — https:\/\/www\.nlb\.org\.uk\/bell-rock/.test(rq.queue[0].meta.description), 'the description lists the source');
  click('yt-sub-review');
  await until(() => $('yt-rv-facts'));
  const box = $('yt-rv-facts');
  assert(box && /1 with a source · 1 without · 1 to check/.test(box.querySelector('summary').textContent) && box.open, `the 🔎 Facts box is open with the counts ("${box && box.querySelector('summary').textContent}")`);
  assert(!box.querySelector('b') && /<b>Bell Rock<\/b>|Bell Rock/.test(box.textContent) && box.querySelectorAll('li[data-verdict]').length === 3, 'each claim is listed — an AI\'s <b> stays text, never HTML');
  assert(d.querySelectorAll('#yt-review-detail .yt-checks li[data-tone="warning"]').length >= 2 && /no source that backs it/.test($('yt-review-detail').textContent), 'the review\'s checks flag the unsupported claim');
  click(box.querySelector('li[data-index="0"] a'));
  assert(opened[0] === 'https://www.nlb.org.uk/bell-rock', 'a source link opens in the browser');
  promptAnswer = 'https://en.wikipedia.org/wiki/Lighthouse_keeper';
  click(box.querySelector('li[data-index="1"] button[data-act="link"]'));
  await until(async () => { const e = (await yt.episode(rq.queue[0].id)).episode; return e.facts.claims[1].verdict === 'supported' ? e : null; });
  let ep = (await yt.episode(rq.queue[0].id)).episode;
  assert(ep.facts.claims[1].by_user && ep.facts.claims[1].url === 'https://en.wikipedia.org/wiki/Lighthouse_keeper' && /wikipedia/.test(ep.meta.description) && !ep.checks.warnings.some((x) => x.code === 'UNSUPPORTED_CLAIMS'), '🔗 Source… → the claim is supported by your link, the description and the checks follow');
  await until(() => $('yt-rv-facts') && $('yt-rv-facts').querySelector('li[data-index="2"]'));
  click($('yt-rv-facts').querySelector('li[data-index="2"] button[data-act="remove"]'));
  ep = await until(async () => { const e = (await yt.episode(rq.queue[0].id)).episode; return e.facts.claims.length === 2 ? e : null; });
  assert(ep && ep.facts.counts.unsure === 0, '🗑 takes a claim that isn\'t one off the list');
  const nf = asked.filter((a) => a.kind === 'facts').length;
  r = await yt.facts({ id: ep.id, recheck: true });
  assert(r.ok && asked.filter((a) => a.kind === 'facts').length === nf + 1 && r.facts.claims.length === 3, '🔎 Check again asks the checker once more');
  r = await yt.facts({ id: ep.id });
  assert(r.ok && r.enabled === true && r.facts && r.facts.stale === false, 'yt:facts reads the check');

  console.log('\n== 🧩 Series & more ==');
  click('yt-sub-content');
  await until(() => $('btn-yt-series-make'));
  await yt.schedule({ settings: { scheduler: { make_ahead_days: 7 } } }); // a week ahead, so a slot always falls inside it whatever today's weekday
  setVal('yt-sr-title', 'Keepers of the light'); setVal('yt-sr-parts', '3');
  click('btn-yt-series-make');
  await until(() => /3 parts/.test($('yt-sr-msg').textContent));
  const sr = await yt.series({ channel_id: ch.id });
  assert(sr.ok && sr.series.length === 1 && sr.series[0].outline.join('|') === 'The first keepers|The storm of 1900|The last keeper' && sr.series[0].episodes.length === 3, 'a series from the tab: the AI planned three parts, three episodes made');
  await until(() => $('yt-series-list') && $('yt-series-list').querySelectorAll('li').length === 3);
  assert($('yt-series-list').querySelectorAll('li').length === 3 && /Keepers of the light/.test($('yt-series-list').textContent), 'the series is listed with its parts');
  const times = [];
  for (const id of sr.series[0].episodes) times.push((await yt.episode(id)).episode.publish_at);
  const got = times.filter(Boolean);
  assert(got.length >= 1 && times.slice(0, got.length).every(Boolean) && got.every((x, i) => !i || Date.parse(x) > Date.parse(got[i - 1])), `the parts take the next publishing slots in order (${got.length} within the make-ahead days)`);
  setVal('yt-pr-text', 'Bell Rock at night');
  click('btn-yt-pr-test');
  await until(() => /bell rok at night/.test($('yt-pr-out').textContent));
  assert(/The voice reads: “bell rok at night”/.test($('yt-pr-out').textContent), '▶ Try: how the voice will read it');
  assert(/YouTube isn't connected/.test($('yt-view-content').textContent) || /No video of this channel is on YouTube yet/.test($('yt-view-content').textContent), '♻ remix: nothing on YouTube yet, said plainly');
  for (const id of sr.series[0].episodes) await yt.step(id, 'drop'); // not made in this test

  console.log('\n== ⚖ a debate from the tab ==');
  r = await yt.debate({ channel_id: ch.id });
  assert(r.ok && r.plan.a === 'claude' && r.plan.b === 'chatgpt' && r.plan.judge === 'gemini' && !r.problem, 'yt:debate reads who argues and judges');
  assert(!(await yt.debate({ channel_id: ch.id, topic: 'x', a: 'claude', b: 'claude' })).ok, 'the same pane on both sides is refused');
  setVal('yt-db-motion', 'Lighthouses still matter');
  click('btn-yt-debate-make');
  await until(() => /Debate started: Claude for, ChatGPT against, Gemini judges/.test($('yt-db-msg').textContent));
  const dq = await until(async () => { const x = await yt.review(); return x.queue.find((e) => e.debate && e.debate.winner) || null; }, 60000);
  const turns = asked.filter((a) => a.kind === 'turn' || a.kind === 'judge').map((a) => a.site).join();
  assert(dq && dq.kind === 'debate' && dq.script.scenes.map((s) => s.speaker).join() === 'host,a,b,judge' && turns === 'claude,chatgpt,gemini', `the debate was argued by the panes in turn (${turns}) and waits in review`);
  click('yt-sub-review');
  await until(() => [...d.querySelectorAll('#yt-view-review .yt-item')].find((b) => /Lighthouses still matter|Lighthouse secrets|A title/.test(b.textContent) && b.getAttribute('aria-current') !== 'true'));
  const item = [...d.querySelectorAll('#yt-view-review .yt-item')].find((b) => b.getAttribute('aria-current') !== 'true');
  if (item) click(item);
  await until(() => $('yt-rv-kind'));
  assert(/⚖ Debate: Claude for, ChatGPT against, Gemini judged — FOR won/.test(d.body.textContent), 'the review says it is a debate and who won');

  console.log('\n== 📖 yt:story · ♻ yt:remix ==');
  r = await yt.story({ books: true });
  assert(!r.ok && r.error === 'NO_AKOWE' && Array.isArray(r.books), 'no Akọwe in this build → said plainly');
  r = await yt.story({ channel_id: ch.id, save: { on: true, title: 'The Door', premise: 'A keeper finds a door.' } });
  assert(r.ok && r.story.on && r.story.title === 'The Door', 'the story bible is saved; the channel now tells a story');
  r = await yt.story({ channel_id: ch.id });
  assert(r.ok && r.story.premise === 'A keeper finds a door.' && r.episodes.length === 0 && r.akowe === null, 'yt:story reads the bible');
  r = await yt.remix({ channel_id: ch.id });
  assert(r.ok && r.candidates.length === 0, 'yt:remix: no video on YouTube yet');
  r = await yt.remix({ id: dq.id, mode: 'nope' });
  assert(!r.ok && r.error === 'BAD_MODE', 'a bad remix mode is refused');

  console.log('\n== logs ==');
  const text = JSON.stringify(logs);
  assert(!/Bell Rock|keepers|Lighthouses still matter|nlb\.org|wikipedia|The Door/.test(text), 'logs carry no claim, link, topic, motion or story text');
  assert(logs.some(([k]) => k === 'yt-facts') && logs.some(([k]) => k === 'yt-series') && logs.some(([k]) => k === 'yt-debate'), 'the features log their steps (ids, codes, numbers)');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { app.stop(); } catch (_) {}
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
