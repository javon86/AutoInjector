'use strict';
// test/av-alive-ui.test.js — the ✨ Alive view of the 🧑‍🎨 Avatars tab (controls.html + av-studio.js + av-alive-ui.js) in
// jsdom, wired to the REAL av-main.js / av-alive.js handlers (fake ipcMain, scripted panes, a fake voice engine, a
// fake drawPicture; ffmpeg off): the ✨ Alive sub-tab appears and swaps with the studio's views, the voice picker
// saves and ▶ plays a sample, the talking clip says plainly it is not lip-sync, the Round Table buttons, the card form
// (the user's words go on the card), the short story spark (pitches → 📖 Make it in Akọwe with a confirm) and that
// AI text is shown as text, never HTML.        Run: node test/av-alive-ui.test.js
process.env.AUTOINJECTOR_FFMPEG = 'none';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(30); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-alive-ui-'));
const EVIL = '<img src=x onerror="window.__pwned=1">';

const useCalls = [];
const fakeUse = { toBook: async (a, o) => { useCalls.push(['book', o.pid]); return { ok: true, rid: 'c1' }; } };
const origLoad = Module._load;
Module._load = function (request, parent) {
  if (parent && /av-main\.js$/.test(parent.filename || '')) {
    if (request === './av-use') return fakeUse;
    if (request === './av-look') { const e = new Error("Cannot find module './av-look'"); e.code = 'MODULE_NOT_FOUND'; throw e; }
  }
  return origLoad.apply(this, arguments);
};
const { installAvatars } = require('../av-main');
const handlers = {}; const listeners = []; const akowe = [];
const wav = () => { const b = Buffer.alloc(44 + 3200); b.write('RIFF', 0); b.writeUInt32LE(36 + 3200, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(3200, 40); return b; };
installAvatars({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => TMP, logEvent: () => {},
  broadcast: (ch, p) => { if (ch === 'av:event') for (const fn of listeners) fn(p); },
  askPane: async (site, text) => {
    await tick(5);
    if (/Pitch ONE short story/.test(text)) return { ok: true, text: JSON.stringify({ title: `${EVIL} ${site} tale`, logline: 'a storm', idea: `IDEA ${site}`, genre: 'mystery' }) };
    if (/ONE short line/.test(text)) return { ok: true, text: JSON.stringify({ line: 'AI line' }) };
    return { ok: false, error: 'NO' };
  },
  paneProblem: () => null,
  akoweApi: async (m, p, b) => { akowe.push([m, p, b]); return p === '/api/projects' && m === 'POST' ? { status: 201, json: { project_id: 'p9' } } : p === '/api/autobook' ? { status: 202, json: { id: 'run' } } : { status: 404 }; },
  mediaDeps: () => ({ voice: { getSettings: () => ({}), synthesize: async () => ({ ok: true, audio: wav().toString('base64'), mime: 'audio/wav' }) }, ffmpegPath: null }),
  voiceNames: () => ['en_GB-cori-high'],
  drawPicture: async () => ({ ok: true, imageBase64: Buffer.from('PNG').toString('base64') }),
});
const inv = (ch) => (p) => handlers[ch]({}, p || {});

(async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'controls.html'), 'utf8');
  assert(/<script src="av-alive-ui\.js"><\/script>/.test(html) && html.indexOf('av-alive-ui.js') > html.indexOf('av-studio.js"'), 'controls.html loads av-alive-ui.js after av-studio.js');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/controls.html' });
  const w = dom.window;
  const played = [];
  w.Audio = function (src) { this.play = () => { played.push(src); return Promise.resolve(); }; };
  const av = {
    list: () => inv('av:list')(), get: (id) => inv('av:get')({ id }), save: inv('av:save'), status: () => inv('av:status')(), capabilities: () => inv('av:capabilities')(), planStatus: inv('av:plan-status'),
    voices: inv('av:voices'), voiceSet: inv('av:voice-set'), voiceSample: inv('av:voice-sample'), talk: inv('av:talk'), picks: inv('av:picks'), card: inv('av:card'), storySpark: inv('av:story-spark'), storyMake: inv('av:story-make'), alive: inv('av:alive'),
    onEvent: (cb) => listeners.push(cb),
  };
  w.api = new Proxy({ av, akoweTab: async () => ({}) }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  let confirmed = 0; w.confirm = () => { confirmed++; return true; };
  try { w.eval(fs.readFileSync(path.join(__dirname, '..', 'controls.js'), 'utf8')); } catch (e) { console.log('controls.js threw (ignored for this test):', e.message); }
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'av-studio.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'av-alive-ui.js'), 'utf8'));
  const d = w.document;
  const $ = (id) => d.getElementById(id);
  const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.Event('click', { bubbles: true }));

  const m = await inv('av:save')({ name: 'Mara', profile: { identity: { name: 'Mara', role: 'keeper' }, voice: { samples: ['The lamp stays lit.'] } } });
  const b = await inv('av:save')({ name: 'Bram' });
  click('tab-app-avatars');
  await until(() => d.querySelector('.av-item'));
  click(d.querySelector(`.av-item[data-id="${m.avatar.id}"]`));
  await until(() => w.avStudio.state.current);

  console.log('\n== the ✨ Alive sub-tab ==');
  assert($('av-sub-alive') && $('av-view-alive') && $('av-view-alive').hidden, 'the ✨ Alive sub-tab is added next to the studio\'s views (hidden at first)');
  click('av-sub-alive');
  await until(() => $('btn-av-voice-save'));
  assert(!$('av-view-alive').hidden && $('av-view-profile').hidden && $('av-sub-alive').getAttribute('aria-selected') === 'true' && $('av-sub-profile').getAttribute('aria-selected') === 'false', 'it shows; the studio\'s view hides');
  assert($('av-voice-piper').options.length === 2 && /Cori/.test($('av-voice-piper').options[1].textContent), 'the voice picker lists the downloaded voice by its plain name');
  assert($('btn-av-talk').disabled && /no lip-sync/.test($('av-view-alive').textContent), 'the talking clip waits for a voice and says plainly: no lip-sync');

  console.log('\n== 🗣 a voice ==');
  $('av-voice-piper').value = 'en_GB-cori-high';
  click('btn-av-voice-sample');
  await until(() => played.length);
  assert(played.length === 1 && /^data:audio\/wav;base64,/.test(played[0]) && /lamp stays lit/.test($('av-notice').textContent), '▶ Hear it plays the line in that voice');
  click('btn-av-voice-save');
  await until(() => /Voice saved/.test($('av-notice').textContent));
  await until(() => $('btn-av-talk') && !$('btn-av-talk').disabled);
  assert((await inv('av:voices')({ id: m.avatar.id })).choice.voice === 'en_GB-cori-high' && /Now: en_GB-cori-high/.test($('av-view-alive').textContent), '💾 Use this voice saves it; the view shows it');

  console.log('\n== 🎬 talking clip / 🗳 picks / 🃏 cards ==');
  click('btn-av-talk');
  await until(() => /ffmpeg|picture/.test($('av-notice').textContent));
  assert(/picture first|ffmpeg/.test($('av-notice').textContent) && $('av-notice').dataset.tone === 'error', 'no picture / no ffmpeg → said plainly');
  assert($('btn-av-picks-renders').disabled && $('btn-av-picks-pitches').disabled, 'Round Table buttons wait for two pictures / pitches');
  $('av-card-tagline').value = `${EVIL} keeper of lights`;
  $('av-card-stat-0').value = 'Nerve'; $('av-card-val-0').value = '9';
  click('btn-av-card');
  await until(() => d.querySelector('#av-view-alive .av-gallery img[alt="trading card"]'));
  const cards = (await inv('av:alive')({ id: m.avatar.id })).alive.cards;
  assert(cards.length === 1 && cards[0].tagline.startsWith('<img') && cards[0].stats[0].label === 'Nerve' && cards[0].stats[0].value === 9, 'the card form: the user\'s tagline and stat go on the card as written');
  assert(w.__pwned === undefined && fs.readFileSync(cards[0].svg, 'utf8').includes('&lt;img src=x'), 'the tagline is escaped in the SVG');

  console.log('\n== ✍ short story spark ==');
  const castBoxes = d.querySelectorAll('#av-story-cast input[data-av]');
  assert(castBoxes.length === 2 && [...castBoxes].find((x) => x.dataset.av === m.avatar.id).checked, 'the cast boxes list the avatars, the open one ticked');
  [...castBoxes].find((x) => x.dataset.av === b.avatar.id).checked = true;
  click('btn-av-spark');
  await until(() => d.querySelectorAll('#av-view-alive .av-alive-spark .av-pitch').length === 3, 10000);
  assert(d.querySelectorAll('#av-view-alive .av-alive-spark .av-pitch').length === 3 && /Starring (Mara, Bram|Bram, Mara)/.test($('av-view-alive').textContent), 'three story pitches starring both');
  assert(w.__pwned === undefined && !d.querySelector('#av-view-alive .av-alive-spark img'), 'an AI\'s title is shown as text, never HTML');
  const first = d.querySelector('#av-view-alive .av-alive-spark .av-pitch');
  first.querySelector('input').value = 'Salt and Lamps';
  click([...first.querySelectorAll('button')].find((x) => /Make it in Akọwe/.test(x.textContent)));
  await until(() => /short story in Akọwe/.test($('av-notice').textContent));
  const made = akowe.find((x) => x[0] === 'POST' && x[1] === '/api/projects');
  assert(confirmed === 1 && made && made[2].profile.title === 'Salt and Lamps' && made[2].profile.length === 'short_story' && useCalls.length === 2, '📖 Make it in Akọwe asks first, then makes the short story with the edited title and both avatars');
  await until(() => $('av-story-list'));
  assert($('av-story-list') && /Salt and Lamps — (Mara, Bram|Bram, Mara)/.test($('av-story-list').textContent), '📚 Your short stories lists it');

  console.log('\n== back to the studio ==');
  click('av-sub-look');
  assert($('av-view-alive').hidden && !$('av-view-look').hidden && $('av-sub-alive').getAttribute('aria-selected') === 'false', 'another view\'s tab hides ✨ Alive');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
