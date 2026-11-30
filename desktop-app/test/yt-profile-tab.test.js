'use strict';
// test/yt-profile-tab.test.js — 🪪 the channel profile page in the 📺 YouTube tab (controls.html + yt-profile-ui.js +
// yt-media-studio.js + yt-bridge-ui.js + yt-studio.js in jsdom), wired to the REAL yt-main.js handlers on a fake
// ipcMain: 📡 Channels → a channel shows the profile's fields read-only (one place to edit them) → 🪪 Profile:
// about (📋 copy), the age profile (made for kids and what it changes), the host (⬆ upload, 🎨 from Images, ⭐ main),
// 📌 key facts, 👯 sisters, 📄 duplicate; ✔ Review shows the continuity and 🧠 remembers a fact; 🌍 Languages points to
// the profile for sister channels; text from the user or an AI is never turned into HTML.
// Run: node test/yt-profile-tab.test.js
process.env.AUTOINJECTOR_YT_SCHEDULER = '0';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');
const mockElectron = require('./mock-electron');
const origLoad = Module._load;
Module._load = function (request) { if (request === 'electron') return mockElectron; return origLoad.apply(this, arguments); };
const { installYouTube } = require('../yt-main');
const { encodePng } = require('../video-frames');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(40); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-profile-tab-'));
function png(file, [r, g, b]) { const w = 16, h = 12; const rgb = Buffer.alloc(w * h * 3); for (let i = 0; i < w * h; i++) { rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b; } fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, encodePng(rgb, w, h)); return file; }

const handlers = {};
const listeners = { yt: [], 'yt-episode': [] };
const app = installYouTube({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => path.join(TMP, 'yt'), logEvent: () => {}, broadcast: (ch, p) => { for (const fn of listeners[ch] || []) fn(p); }, askPane: async () => ({ ok: false, error: 'NO_AI' }), paneProblem: () => ({ code: 'TURNED_OFF', say: 'off' }), mediaDeps: () => ({}), openPath: async () => '' });
const inv = (ch) => (p) => handlers[ch]({}, p);
const EVIL = '<img src=x onerror="window.__pwned=1">';

(async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'controls.html'), 'utf8');
  assert(/<script src="yt-profile-ui\.js"><\/script>[\s\S]*<script src="yt-studio\.js"><\/script>/.test(html), 'controls.html loads yt-profile-ui.js before yt-studio.js');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/controls.html' });
  const w = dom.window;
  const galleryPic = png(path.join(TMP, 'gallery', 'sd-1.png'), [240, 200, 10]);
  const yt = {
    channels: () => inv('yt:channels')({}), channelSave: (channel) => inv('yt:channel-save')({ channel }), channelRemove: (id) => inv('yt:channel-save')({ id, remove: true }),
    episodes: (f) => inv('yt:episodes')(f || {}), episode: (id) => inv('yt:episodes')({ id }), make: (r) => inv('yt:episode-make')(r || {}),
    step: (id, step, extra) => inv('yt:episode-step')(Object.assign({}, extra || {}, { id, step })), review: () => inv('yt:review')({}),
    approve: (id, extra) => inv('yt:approve')(Object.assign({}, extra || {}, { id })), remake: (id, part, extra) => inv('yt:remake')(Object.assign({}, extra || {}, { id, part })),
    schedule: (r) => inv('yt:schedule')(r || {}), status: () => inv('yt:status')({}), connect: (c) => inv('yt:connect')(c || {}), disconnect: () => inv('yt:disconnect')({}),
    shorts: (r) => inv('yt:shorts')(r || {}), brand: (r) => inv('yt:brand')(r || {}), host: (r) => inv('yt:host')(r || {}), cards: (r) => inv('yt:cards')(r || {}),
    book: (r) => inv('yt:book')(r || {}), bookMake: (r) => inv('yt:book-make')(r || {}), lang: (r) => inv('yt:lang')(r || {}), langRun: (r) => inv('yt:lang-run')(r || {}),
    profile: (r) => inv('yt:profile')(r || {}), profileSave: (r) => inv('yt:profile-save')(r || {}), profileFact: (r) => inv('yt:profile-fact')(r || {}),
    profileSister: (r) => inv('yt:profile-sister')(r || {}), profileImage: (r) => inv('yt:profile-image')(r || {}), profileCopy: (r) => inv('yt:profile-copy')(r || {}),
    onEvent: (cb) => listeners.yt.push(cb), onEpisode: (cb) => listeners['yt-episode'].push(cb),
  };
  const copied = [];
  const sd = { gallery: async () => ({ ok: true, items: [{ path: galleryPic, url: 'file:///gallery/sd-1.png' }] }) };
  w.api = new Proxy({ yt, sd, akoweTab: async () => ({}), voicePiperVoices: async () => ({ ok: true, voices: ['en_US-amy-medium', 'en_GB-alan-low'] }) }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (t) => { copied.push(t); } }, configurable: true });
  w.confirm = () => true;
  let promptAnswer = 'Lighthouse Tales ES';
  w.prompt = () => promptAnswer;
  for (const f of ['yt-profile-ui.js', 'yt-media-studio.js', 'yt-bridge-ui.js', 'yt-studio.js']) w.eval(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
  const d = w.document; const $ = (id) => d.getElementById(id);
  const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.Event('click', { bubbles: true }));
  const setVal = (el, v) => { const e = typeof el === 'string' ? $(el) : el; e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
  const notice = () => $('yt-notice').textContent;
  assert(typeof w.ytProfileUI.render === 'function' && typeof w.ytProfileUI.reviewSection === 'function' && typeof w.ytProfileUI.channelSummary === 'function', 'window.ytProfileUI is there');

  console.log('\n== 📡 Channels: the profile\'s fields are read-only in the channel form ==');
  const made = (await yt.channelSave({ name: 'Lighthouse Tales', niche: 'lighthouses', audience: 'kids', tone: 'warm', language: 'en', voice: 'en_US-amy-medium' })).channel;
  const other = (await yt.channelSave({ name: 'Cuentos del Faro', language: 'es' })).channel;
  click('tab-app-youtube');
  click('yt-sub-channels');
  await until(() => d.querySelector('#yt-view-channels .yt-item'));
  click(d.querySelector('#yt-view-channels .yt-item'));
  await until(() => $('yt-ch-profile-summary'));
  assert($('yt-ch-profile-summary') && !$('yt-ch-niche') && !$('yt-ch-audience') && !$('yt-ch-lang') && !$('yt-ch-voice') && !$('yt-ch-kids') && /lighthouses/.test($('yt-ch-profile-summary').textContent), 'an existing channel: niche, audience, tone, language, voice and kids are shown from the profile, not edited twice');
  assert($('yt-ho-look-text') && !$('yt-ho-look') && !$('yt-ho-name') && $('btn-yt-ho-profile'), 'the 🧑 host box shows who the host is and sends you to the profile to change it');
  setVal('yt-ch-seconds', '45');
  click('btn-yt-ch-save');
  await until(() => /Saved/.test(notice()));
  let ch = app.store.getChannel(made.id);
  assert(ch.target_seconds === 45 && ch.niche === 'lighthouses' && ch.voice === 'en_US-amy-medium' && ch.name === 'Lighthouse Tales', 'saving the channel settings keeps the profile\'s fields as they are');

  console.log('\n== 🪪 Profile ==');
  click(d.querySelector('#yt-view-channels .yt-item'));
  await until(() => $('btn-yt-ch-profile'));
  click('btn-yt-ch-profile');
  await until(() => $('yt-profile-page'));
  assert(['yt-pf-about', 'yt-pf-age', 'yt-pf-host', 'yt-pf-facts', 'yt-pf-sisters'].every((id) => $(id)) && $('yt-pf-niche').value === 'lighthouses' && $('yt-pf-voice').value === 'en_US-amy-medium', 'the page: About, Age, the host, Key facts, Sister channels — filled from the channel');
  await until(() => $('yt-pf-voices').children.length === 2);
  assert($('yt-pf-voices').children.length === 2 && $('yt-pf-voice').getAttribute('list') === 'yt-pf-voices', 'the voice offers the installed voices');
  assert(/never a real person/.test($('yt-pf-host').textContent) && /YouTube Studio/.test($('yt-pf-about').textContent) && $('yt-pf-kids-effects') && /Comments are turned off/.test($('yt-pf-kids-effects').textContent), 'the honest notes: a made-up host, the description is pasted in YouTube Studio, what "made for kids" changes');
  setVal('yt-pf-tagline', 'True lighthouse stories');
  setVal('yt-pf-desc', `New stories every week. ${EVIL}`);
  assert(/\/ 1000/.test($('yt-pf-about').textContent), 'the description shows its length out of YouTube\'s 1000 characters');
  click('yt-pf-copy-desc');
  await until(() => copied.length && /Copied/.test(notice()));
  assert(copied[0] === `New stories every week. ${EVIL}` && /Copied/.test(notice()), '📋 Copy puts the description on the clipboard and says where to paste it');
  setVal('yt-pf-age-min', '6'); setVal('yt-pf-age-max', '10'); setVal('yt-pf-rating', 'kids');
  click('yt-pf-avoid-suggest');
  assert(/bad words/.test($('yt-pf-avoid').value), '💡 suggests what to avoid for the rating');
  setVal('yt-pf-host-name', 'Captain Nova'); setVal('yt-pf-host-look', 'a cartoon octopus with a yellow scarf'); setVal('yt-pf-host-who', `a retired captain ${EVIL}`);
  setVal('yt-pf-host-never', 'boring\nwhatever'); setVal('yt-pf-host-catch', 'Lamps on, crew!'); setVal('yt-pf-voice', 'en_GB-alan-low');
  click('yt-pf-save');
  await until(() => /Profile saved/.test(notice()));
  ch = app.store.getChannel(made.id);
  assert(ch.profile.about.tagline === 'True lighthouse stories' && ch.profile.about.age_max === 10 && ch.profile.about.rating === 'kids' && ch.profile.about.avoid.includes('bad words') && ch.host.name === 'Captain Nova' && ch.host.look === 'a cartoon octopus with a yellow scarf' && ch.profile.host.never_says.join() === 'boring,whatever' && ch.voice === 'en_GB-alan-low', '💾 saved: about, age, the host (name + look on the channel\'s host, the persona in the profile), the voice');
  await until(() => $('yt-pf-age-notes'));
  assert($('yt-pf-age-notes') && /made for kids/.test($('yt-pf-age-notes').textContent), 'an audience under 13 without "made for kids": the note shows after saving');
  assert(!w.__pwned && !$('yt-profile-page').querySelector('img[src="x"]'), 'text with "<img onerror>" stays text');

  console.log('\n== 🧑 host pictures ==');
  const up = png(path.join(TMP, 'upload.png'), [30, 90, 200]);
  const file = new w.File([fs.readFileSync(up)], 'nova.png', { type: 'image/png' });
  Object.defineProperty($('yt-pf-upload'), 'files', { value: [file] });
  $('yt-pf-upload').dispatchEvent(new w.Event('change', { bubbles: true }));
  await until(() => d.querySelectorAll('#yt-pf-pics [data-image]').length === 1);
  ch = app.store.getChannel(made.id);
  assert(d.querySelectorAll('#yt-pf-pics [data-image]').length === 1 && ch.profile.host.main && ch.host.reference === path.join(app.store.channelDir(made.id), 'host', 'reference.png') && fs.readFileSync(ch.host.reference).equals(fs.readFileSync(up)), '⬆ upload: kept in the channel folder and made the main reference picture');
  assert(/Main reference/.test($('yt-pf-pics').textContent), 'the main picture is marked ⭐');
  click('yt-pf-gallery');
  await until(() => $('yt-pf-gallery-list'));
  click($('yt-pf-gallery-list').querySelector('button'));
  await until(() => d.querySelectorAll('#yt-pf-pics [data-image]').length === 2);
  assert(app.store.getChannel(made.id).profile.host.images.length === 2, '🎨 a picture picked from the Images gallery is added');
  const second = [...d.querySelectorAll('#yt-pf-pics [data-image]')].find((x) => /Make main/.test(x.textContent));
  click([...second.querySelectorAll('button')].find((b) => /Make main/.test(b.textContent)));
  await until(() => fs.readFileSync(app.store.getChannel(made.id).host.reference).equals(fs.readFileSync(galleryPic)));
  assert(fs.readFileSync(app.store.getChannel(made.id).host.reference).equals(fs.readFileSync(galleryPic)), '⭐ Make main: that picture is the reference now');

  console.log('\n== 📌 key facts · 👯 sisters · 📄 duplicate ==');
  setVal('yt-pf-fact-kind', 'name'); setVal('yt-pf-fact-text', `The cat is called Biscuit ${EVIL}`);
  click('yt-pf-fact-add');
  await until(() => d.querySelectorAll('#yt-pf-fact-list [data-fact]').length === 1);
  assert(/Biscuit/.test($('yt-pf-fact-list').textContent) && /Recurring name/.test($('yt-pf-fact-list').textContent) && !$('yt-pf-fact-list').querySelector('img'), '＋ a key fact is listed with its kind (as text)');
  setVal('yt-pf-sis-ch', other.id); setVal('yt-pf-sis-rel', 'language');
  click('yt-pf-sis-add');
  await until(() => $('yt-pf-sis-list'));
  assert(/Cuentos del Faro/.test($('yt-pf-sis-list').textContent) && app.store.getChannel(made.id).languages.sisters.es === other.id, '👯 linked as the Spanish sister (🌍 languages.sisters follows)');
  setVal('yt-pf-share-facts', 'shared'); setVal('yt-pf-share-host', 'shared');
  click('yt-pf-save');
  await until(() => /Profile saved/.test(notice()) && app.store.getChannel(made.id).profile.share.facts === 'shared');
  click('yt-pf-dup');
  await until(() => app.store.listChannels().some((c) => c.name === 'Lighthouse Tales ES'));
  const dup = app.store.listChannels().find((c) => c.name === 'Lighthouse Tales ES');
  await until(() => $('yt-profile-page') && $('yt-profile-page').dataset.channel === dup.id);
  assert(dup && dup.active === false && dup.profile.facts.length === 1 && dup.profile.host.images.length === 2 && $('yt-profile-page').dataset.channel === dup.id, '📄 Duplicate: a paused copy with the facts and pictures, and its profile opens');
  click('yt-pf-back');
  await until(() => $('yt-channel-form'));
  assert($('yt-channel-form') && !$('yt-profile-page'), '← back to the channel settings');

  console.log('\n== ✔ Review: continuity and 🧠 remember this ==');
  const e = app.store.createEpisode(made.id, { topic: 'storm' }).episode;
  app.store.updateEpisode(e.id, (x) => { x.script = { title: 'Storm', scenes: [{ narration: 'This storm is boring, crew. Captain Nova waves.', visual: 'a', onscreen: '' }] }; x.meta.title = 'Storm'; x.state = 'review'; x.continuity = { facts: 1, items: [] }; return x; });
  click('yt-sub-review');
  await until(() => $('yt-pf-review'));
  assert($('yt-pf-review').open && /boring/.test($('yt-pf-contradictions').textContent) && /never says/.test($('yt-pf-contradictions').textContent), 'the review shows what goes against the profile (here: a word the host never says)');
  setVal('yt-pf-remember-text', 'Nova keeps a red umbrella');
  click('yt-pf-remember');
  await until(() => app.store.getChannel(made.id).profile.facts.length === 2);
  const fct = app.store.getChannel(made.id).profile.facts.find((f) => /umbrella/.test(f.text));
  assert(fct && fct.episode_id === e.id && fct.kind === 'said', '🧠 Remember this: kept as a key fact from this episode');

  console.log('\n== 🌍 Languages points to the profile ==');
  await yt.channelSave({ id: made.id, languages: { targets: ['es'] } });
  click('yt-sub-books');
  await until(() => $('btn-yt-lg-profile') && /Cuentos del Faro/.test($('yt-lg-sisters').textContent));
  assert($('btn-yt-lg-profile') && !$('yt-lg-sisters').querySelector('select') && /Cuentos del Faro/.test($('yt-lg-sisters').textContent), '🌍 the sister channel per language is shown there and linked in 🪪 Profile (one place)');
  if ($('btn-yt-lg-profile')) { click('btn-yt-lg-profile'); await until(() => $('yt-profile-page')); }
  assert($('yt-profile-page') && $('yt-profile-page').dataset.channel && !$('yt-view-channels').hidden, '🪪 that button opens the channel\'s profile');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { app.stop(); fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
