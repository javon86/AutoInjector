'use strict';
// test/av-tab.test.js — the 🧑‍🎨 Avatars tab (controls.html + av-studio.js) in jsdom, wired to the REAL av-main.js
// handlers (a fake ipcMain; scripted panes answer the pitch / rank prompts; test stand-ins for av-look / av-use):
// the tab switch and back (and the arrow keys), 🧠 Plan with the 3 AIs → the pitches side by side → "take this",
// the profile editor with who wrote each field (an edit becomes "You"), presets, the reference picker with the consent
// tick, the render panel → the gallery with the same-person score, "used in" with the book picker, and that AI / user
// text is never turned into HTML.        Run: node test/av-tab.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(30); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-tab-'));

// ---- test stand-ins for av-look / av-use
const png = (name) => { const p = path.join(TMP, name); fs.writeFileSync(p, 'png'); return p; };
let n = 0;
const fakeLook = {
  capabilities: async () => ({ method: 'IP-Adapter FaceID', available: ['ip-adapter-faceid'], missing: [{ what: 'InstantID', why: 'keeps the face closest', install: 'ComfyUI Manager → InstantID' }] }),
  makeReferences: async (a, o) => o.views.map((v) => ({ path: png(`ref-${v}-${++n}.png`), view: v })),
  render: async () => ({ path: png(`render-${++n}.png`), method: 'IP-Adapter FaceID', seed: 7 }),
  samePerson: async () => ({ score: 0.83, ok: true, by: 'arcface' }),
};
const useCalls = [];
const fakeUse = {
  toBook: async (a, o) => { useCalls.push(['book', o.pid]); return { ok: true, rid: 'c1', label: 'The Lighthouse' }; },
  fromBook: async () => ({ ok: false, error: 'NO_CHARACTER', message: 'not in this test' }),
  toYouTubeHost: async () => ({ ok: true, label: 'Tales' }),
  animate: async () => ({ ok: true, path: png('anim.mp4') }),
};
const origLoad = Module._load;
Module._load = function (request, parent) {
  if (parent && /av-main\.js$/.test(parent.filename || '')) { if (request === './av-look') return fakeLook; if (request === './av-use') return fakeUse; }
  return origLoad.apply(this, arguments);
};
const { installAvatars } = require('../av-main');

const EVIL = '<img src=x onerror="window.__pwned=1">';
const PITCHES = {
  chatgpt: { identity: { name: 'Mara Quell', age: '34' }, appearance: { face: 'CG square jaw', eyes: 'grey' }, sheet: { fear: `${EVIL}deep water` } },
  claude: { identity: { name: 'Isolde Marr', age: '29' }, appearance: { face: 'CL oval face', eyes: 'green' }, goals: 'CL map the coast' },
  gemini: { identity: { name: 'Nell Ashby', age: '41' }, appearance: { face: 'GE broad face', eyes: 'brown', skin: 'GE weathered skin' }, background: 'GE grew up on a trawler' },
};
const handlers = {};
const listeners = [];
let panesDown = false;
installAvatars({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => TMP, logEvent: () => {},
  broadcast: (ch, p) => { if (ch === 'av:event') for (const fn of listeners) fn(p); },
  askPane: async (site, text) => { await tick(5); if (/Rank them/.test(text)) return { ok: true, text: JSON.stringify({ ranking: [...text.matchAll(/^([A-Z])\.$/gm)].map((m) => m[1]) }) }; return { ok: true, text: JSON.stringify(PITCHES[site]) }; },
  paneProblem: () => (panesDown ? { code: 'LOGGED_OUT', say: 'signed out' } : null),
  akoweApi: async (m, p) => (p === '/api/projects' ? { status: 200, json: [{ project_id: 'p1', profile: { title: 'The Lighthouse' } }] } : { status: 404 }),
});
const inv = (ch) => (p) => handlers[ch]({}, p || {});

(async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'controls.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/controls.html' });
  const w = dom.window;
  const av = {
    list: () => inv('av:list')(), get: (id) => inv('av:get')({ id }), save: inv('av:save'), remove: (id) => inv('av:remove')({ id }), plan: inv('av:plan'), planStatus: inv('av:plan-status'),
    refsMake: inv('av:refs-make'), refSet: inv('av:ref-set'), render: inv('av:render'), sameCheck: inv('av:same-check'), presetSave: inv('av:preset-save'), presetRemove: inv('av:preset-remove'),
    capabilities: () => inv('av:capabilities')(), useBook: inv('av:use-book'), fromBook: inv('av:from-book'), useYoutube: inv('av:use-youtube'), animate: inv('av:animate'), status: () => inv('av:status')(),
    onEvent: (cb) => listeners.push(cb),
  };
  w.api = new Proxy({ av, akoweTab: async () => ({}) }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  w.confirm = () => true;
  try { w.eval(fs.readFileSync(path.join(__dirname, '..', 'controls.js'), 'utf8')); } catch (e) { console.log('controls.js threw (ignored for this test):', e.message); }
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'av-studio.js'), 'utf8'));
  const d = w.document;
  const $ = (id) => d.getElementById(id);
  const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.Event('click', { bubbles: true }));
  const setVal = (id, v) => { $(id).value = v; $(id).dispatchEvent(new w.Event('input', { bubbles: true })); };

  console.log('\n== the tab ==');
  assert($('tab-app-avatars') && /Characters/.test($('tab-app-avatars').textContent) && $('avatars-tab').hidden, 'the 🧑‍🎨 Characters (avatars) tab button is there; the panel starts hidden');
  click('tab-app-avatars');
  await until(() => /avatar/.test($('av-status').textContent));
  assert(d.body.dataset.appTab === 'avatars' && !$('avatars-tab').hidden && $('tab-app-avatars').getAttribute('aria-selected') === 'true', 'it opens');
  assert(/Describe your first avatar/.test($('av-view-profile').textContent) && $('btn-av-plan') && $('av-ai-chatgpt').checked && $('av-ai-claude').checked && $('av-ai-gemini').checked, 'empty: the create box with the 3 AIs ticked');
  click('tab-app-main');
  assert($('avatars-tab').hidden && $('tab-app-avatars').getAttribute('aria-selected') === 'false', 'back to 🤖 AutoInjector hides it');
  click('tab-app-avatars');
  $('app-tabs').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  assert(d.body.dataset.appTab === 'main' && $('avatars-tab').hidden, 'arrow right from the last tab (Avatars) wraps to 🤖 AutoInjector');
  $('app-tabs').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  assert(d.body.dataset.appTab === 'avatars' && !$('avatars-tab').hidden, 'arrow left from 🤖 lands on 🧑‍🎨 Avatars (it is in the tab order)');

  console.log('\n== 🧠 plan with the 3 AIs ==');
  // report #3: the AIs can't help → a clear message naming them; the typed words stay; no empty avatar appears
  panesDown = true;
  setVal('av-create-text', 'A ginger lighthouse cat named <Saffron>');
  click('btn-av-plan');
  await until(() => /aren't open/.test($('av-notice').textContent));
  await tick(30);
  assert(/ChatGPT, Claude and Gemini aren't open — sign in to their panes/.test($('av-notice').textContent), `the ticked AIs are named (${$('av-notice').textContent})`);
  assert($('av-create-text').value === 'A ginger lighthouse cat named <Saffron>', 'the typed description is kept after a failed plan');
  assert(!d.querySelector('.av-item') && (await av.list()).avatars.length === 0, 'no empty "New avatar" was made');
  panesDown = false;
  setVal('av-create-text', 'A lighthouse keeper with a scar');
  click('btn-av-plan');
  assert($('av-create-text').value === 'A lighthouse keeper with a scar', 'the words stay in the box while the AIs plan');
  const item = await until(() => d.querySelector('.av-item'));
  assert(!!item, 'the new avatar is in the list once its profile is in');
  await until(() => $('av-pitch-grid'));
  assert(!$('av-view-pitches').hidden && d.querySelectorAll('.av-pitch').length === 3, 'when the AIs are done, the three pitches show side by side');
  assert($('av-create-text').value === '', 'the plan worked → the create box is cleared (only now)');
  assert(/won the vote/.test($('av-plan-how').textContent) && d.querySelectorAll('#av-votes li').length === 3, 'how it was decided + each AI\'s ranking');
  assert(w.__pwned === undefined && !d.querySelector('#av-pitch-grid img') && d.getElementById('av-pitch-grid').textContent.includes('<img src=x'), 'an AI\'s text is shown as text, never HTML');
  const takeBtn = [...d.querySelectorAll('.av-take')].find((b) => b.dataset.path === 'appearance.skin' && b.dataset.from === 'gemini');
  click(takeBtn);
  await until(() => /Taken/.test($('av-notice').textContent));
  const avId = w.avStudio.state.current.id;
  let a = (await av.get(avId)).avatar;
  assert(a.profile.appearance.skin === 'GE weathered skin' && a.sources['appearance.skin'] === 'gemini', '"take this" put Gemini\'s skin into the avatar');

  console.log('\n== the profile editor ==');
  click('av-sub-profile');
  const eyesLabel = d.querySelector('label[for="av-f-appearance-eyes"]');
  assert($('av-f-appearance-eyes') && eyesLabel && /🤖/.test(eyesLabel.textContent), 'fields grouped, each showing which AI wrote it');
  const groups = [...d.querySelectorAll('#av-view-profile h3')].map((x) => x.textContent).join(' | ');
  assert(/Identity/.test(groups) && /Appearance/.test(groups) && /Character sheet/.test(groups) && /Voice card/.test(groups) && /Never changes/.test(groups) && /Background/.test(groups), `groups: ${groups}`);
  assert(/🔒/.test(d.querySelector('label[for="av-f-appearance-face"]').textContent) && /✨/.test(d.querySelector('label[for="av-f-appearance-clothing"]').textContent), '🔒 locked face vs ✨ changeable clothes');
  setVal('av-f-appearance-eyes', 'storm grey, one with a fleck of gold');
  setVal('av-f-voice-phrases', 'Mind the tide\nLights first');
  click('btn-av-save');
  await until(() => /marked as yours/.test($('av-notice').textContent));
  assert(/2 fields now marked as yours/.test($('av-notice').textContent), 'save: the edited fields become the user\'s');
  await until(() => /You/.test((d.querySelector('label[for="av-f-appearance-eyes"]') || {}).textContent || ''));
  assert(/✍ You/.test(d.querySelector('label[for="av-f-appearance-eyes"]').textContent), 'the badge now says ✍ You');
  a = (await av.get(avId)).avatar;
  assert(a.profile.voice.phrases.length === 2 && a.sources['voice.phrases'] === 'user', 'a list field: one item per line');
  click('av-sub-pitches');
  const mine = [...d.querySelectorAll('.av-take')].find((b) => b.dataset.path === 'appearance.eyes');
  assert(mine && mine.disabled && /yours/.test(mine.textContent), 'on the pitches a field the user wrote shows "yours (kept)"');

  console.log('\n== presets ==');
  click('av-sub-presets');
  setVal('av-preset-wardrobe-name', 'Storm gear');
  setVal('av-preset-wardrobe-text', 'oilskin coat, wool cap');
  click('btn-av-preset-wardrobe');
  await until(() => /Storm gear/.test($('av-presets-wardrobe').textContent));
  assert(/oilskin coat/.test($('av-presets-wardrobe').textContent), 'an outfit preset saved and listed');

  console.log('\n== look: references, own picture consent ==');
  click('av-sub-look');
  await until(() => /IP-Adapter FaceID/.test(($('av-caps') || {}).textContent || ''));
  assert(/In use: IP-Adapter FaceID/.test($('av-caps').textContent) && /InstantID/.test($('av-view-look').textContent), 'the method in use and what to install for a better one');
  click('btn-av-refs-make');
  await until(() => d.querySelectorAll('#av-refs figure').length === 3);
  assert(d.querySelectorAll('#av-refs figure').length === 3, 'three candidate references made and shown');
  click(d.querySelector('#av-refs .av-ref-main'));
  await until(() => /★ main/.test($('av-refs').textContent));
  assert(/★ main Front/.test($('av-refs').textContent), 'one picked as the main front');
  click('btn-av-ref-own');
  await until(() => /permission/.test($('av-notice').textContent));
  assert($('av-notice').dataset.tone === 'error' && /permission/.test($('av-notice').textContent), 'your own picture without the consent tick → refused, said plainly');

  console.log('\n== a new picture ==');
  click('av-sub-render');
  const outfitOpts = [...$('av-r-outfit').options].map((o) => o.textContent);
  assert(outfitOpts.includes('Storm gear') && [...$('av-r-pose').options].length > 5 && $('av-r-camera') && $('av-r-lighting') && $('av-r-style') && $('av-r-aspect') && $('av-r-expression'), 'outfit (the avatar\'s wardrobe), pose ideas, place, expression, camera, lighting, style, shape');
  $('av-r-outfit').value = [...$('av-r-outfit').options].find((o) => o.textContent === 'Storm gear').value;
  setVal('av-r-place-text', 'a pier at dusk');
  $('av-r-camera').value = 'full body';
  click('btn-av-render');
  await until(async () => (await av.get(avId)).avatar.renders.length === 1);
  a = (await av.get(avId)).avatar;
  assert(a.renders[0].outfit === 'oilskin coat, wool cap' && a.renders[0].place === 'a pier at dusk' && a.renders[0].camera === 'full body', 'av:render got the outfit preset\'s text, the place and the camera');
  click('av-sub-look');
  await until(() => d.querySelector('#av-gallery figure'));
  assert(/Same person: 83% ✓/.test($('av-gallery').textContent), 'the gallery shows the same-person score');

  console.log('\n== used in ==');
  click('av-sub-used');
  assert(/Not used anywhere yet/.test($('av-used-list').textContent), 'not used yet');
  click('btn-av-use-book');
  await until(() => $('av-use-book-pick'));
  assert($('av-use-book-pick').options[0].textContent === 'The Lighthouse', 'Send to a book → pick the book by its title');
  click('btn-av-use-book-go');
  await until(() => /Book: The Lighthouse/.test(($('av-used-list') || {}).textContent || ''));
  assert(useCalls.some((c) => c[0] === 'book' && c[1] === 'p1') && /Book: The Lighthouse/.test($('av-used-list').textContent), 'sent; "used in" lists the book');

  console.log('\n== remove ==');
  click('av-sub-profile');
  click('btn-av-remove');
  await until(() => !d.querySelector('.av-item'));
  assert(!d.querySelector('.av-item') && /Describe your first avatar/.test($('av-view-profile').textContent), 'removed: the list is empty again');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
