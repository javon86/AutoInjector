'use strict';
// test/av-ease-tab.test.js — the 🧑‍🎨 Avatars tab's easy part (av-ease-ui.js on av-studio.js, controls.html) in jsdom,
// wired to the REAL av-main.js + av-ease.js handlers (a fake ipcMain, scripted panes, an av-look stand-in):
// 🚀 quick start (templates → plan, ＋ just the presets), 🎲 Surprise me (ideas first, 🎲 again, invent it), the
// 🪜 step bar (click a step), "What's missing" + ✨ Fill the gaps, 💬 plain words → the form / 🎬 make it now, 🔁 Again
// with…, ⌨ shortcuts, 📥 dropping a picture (outfit → preset in the form, face only with the tick), 🎙 the interview
// (answers as text, ✚ Keep / yours), and that AI text never becomes HTML.          Run: node test/av-ease-tab.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(25); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-ease-tab-'));
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

let n = 0;
const renders = [];
const fakeLook = {
  capabilities: async () => ({ method: 'img2img', label: 'img2img', available: ['img2img'], missing: [] }),
  render: async (a, o) => { renders.push(o); const p = path.join(TMP, `render-${++n}.png`); fs.writeFileSync(p, PNG); return { path: p, method: 'img2img', seed: n }; },
  samePerson: async () => ({ score: 0.81, ok: true, by: 'judge' }),
};
const origLoad = Module._load;
Module._load = function (request, parent) {
  if (parent && /av-main\.js$/.test(parent.filename || '')) {
    if (request === './av-look') return fakeLook;
    if (request === './av-use') { const e = new Error("Cannot find module './av-use'"); e.code = 'MODULE_NOT_FOUND'; throw e; }
  }
  return origLoad.apply(this, arguments);
};
const { installAvatars } = require('../av-main');

const EVIL = '<img src=x onerror="window.__pwned=1">';
const prompts = [];
async function askPane(site, text, o) {
  prompts.push([site, text, o || {}]);
  await tick(5);
  if (o && o.attach) return { ok: true, text: JSON.stringify({ name: 'Green coat', text: 'a long olive-green coat with brass buttons' }) };
  if (/Rank them/.test(text)) return { ok: true, text: JSON.stringify({ ranking: [...text.matchAll(/^([A-Z])\.$/gm)].map((m) => m[1]) }) };
  if (/Fill ONLY these empty fields/.test(text)) return { ok: true, text: JSON.stringify({ 'sheet.fear': 'GAP deep water', 'sheet.secret': 'GAP a stolen map' }) };
  if (/Split this request/.test(text)) return { ok: true, text: JSON.stringify({ outfit: 'a red raincoat', place: 'a rainy pier', expression: 'laughing', camera: 'close-up' }) };
  if (/in an interview/.test(text)) return { ok: true, text: JSON.stringify({ answer: `${EVIL} Water? I keep away from it.`, facts: [{ field: 'sheet.private_memory', text: 'the night the Gull sank' }, { field: 'appearance.face', text: 'a new face' }] }) };
  return { ok: true, text: JSON.stringify({ identity: { name: `${site === 'claude' ? 'Isolde' : site === 'chatgpt' ? 'Mara' : 'Nell'} Vane`, age: '30' }, appearance: { face: `${site} oval face`, eyes: 'grey' }, goals: `${site} goal` }) };
}
const handlers = {};
const listeners = [];
installAvatars({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => TMP, logEvent: () => {},
  broadcast: (ch, p) => { if (ch === 'av:event') for (const fn of listeners) fn(p); },
  askPane, paneProblem: () => null,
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
    templates: () => inv('av:templates')(), start: inv('av:start'), surprise: inv('av:surprise'), progress: inv('av:progress'), fillGaps: inv('av:fill-gaps'), words: inv('av:words'), again: inv('av:again'),
    drop: inv('av:drop'), interview: inv('av:interview'), interviewKeep: inv('av:interview-keep'),
    onEvent: (cb) => listeners.push(cb),
  };
  w.api = new Proxy({ av, akoweTab: async () => ({}) }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  w.confirm = () => true;
  try { w.eval(fs.readFileSync(path.join(__dirname, '..', 'controls.js'), 'utf8')); } catch (e) { console.log('controls.js threw (ignored for this test):', e.message); }
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'av-studio.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'av-ease-ui.js'), 'utf8'));
  const d = w.document;
  const $ = (id) => d.getElementById(id);
  const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.Event('click', { bubbles: true }));
  const setVal = (id, v) => { $(id).value = v; $(id).dispatchEvent(new w.Event('input', { bubbles: true })); };
  const key = (k, o) => d.dispatchEvent(new w.KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true }, o || {})));
  const notice = () => $('av-notice').textContent;
  function drop(el, bytes, name, type) {
    const file = new w.File([new Uint8Array(bytes)], name, { type });
    const ev = new w.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
    el.dispatchEvent(ev);
  }
  const cur = () => w.avStudio.state.current;

  console.log('\n== 🚀 quick start ==');
  click('tab-app-avatars');
  await until(() => $('av-quick'));
  const tpls = d.querySelectorAll('#av-tpl-grid .av-tpl');
  assert(tpls.length === 10 && /Villain/.test([...tpls].map((b) => b.textContent).join()) && $('btn-av-tpl-plan').disabled, 'the 🚀 Quick start card: ten templates; nothing to start before one is picked');
  assert($('av-sub-interview') && $('av-view-interview'), 'the 🎙 Interview view is in the tab');
  click(d.querySelector('[data-tpl="villain"]'));
  assert(d.querySelector('[data-tpl="villain"]').getAttribute('aria-pressed') === 'true' && /believes they are right/.test($('av-tpl-idea').textContent) && !$('btn-av-tpl-plan').disabled, 'picking Villain shows its idea');
  setVal('av-create-text', 'a retired opera singer');
  click('btn-av-tpl-plan');
  await until(() => $('av-pitch-grid'));
  assert(cur() && /Starting point \(Villain\)/.test(prompts.find((p) => /one member of a panel/.test(p[1]))[1]) && cur().wardrobe.length === 1, 'Plan from this: the AIs planned it from the template + the words; the starter presets came along');
  assert(d.querySelector('#av-quick [data-tpl="villain"]').getAttribute('aria-pressed') === 'true', 'the picked template stays picked after the list refreshes');
  click(d.querySelector('[data-tpl="mascot"]'));
  setVal('av-create-text', 'Pip the otter');
  click('btn-av-tpl-empty');
  await until(() => cur() && cur().name === 'Pip the otter');
  assert(cur().name === 'Pip the otter' && cur().places.length === 1, '＋ Just the presets: a new avatar with the mascot\'s outfit, pose and place');

  console.log('\n== 🎲 surprise me ==');
  click('btn-av-surprise');
  await until(() => $('av-surprise-ideas'));
  const ideas1 = $('av-surprise-ideas').textContent;
  assert(/🎲 .+ Genre: /.test(ideas1), `the random ideas are shown first (${ideas1.slice(0, 70)}…)`);
  let tries = 0;
  do { click('btn-av-surprise-again'); await tick(40); tries++; } while ($('av-surprise-ideas').textContent === ideas1 && tries < 5);
  assert($('av-surprise-ideas').textContent !== ideas1, '🎲 Again: other ideas');
  const count = d.querySelectorAll('.av-item').length;
  click('btn-av-surprise-go');
  await until(() => d.querySelectorAll('.av-item').length === count + 1);
  assert(d.querySelectorAll('.av-item').length === count + 1 && !$('av-surprise-ideas'), 'Invent it: a new avatar is being planned from the ideas');
  await until(() => !Object.keys(w.avStudio.state.running).length, 8000);

  console.log('\n== 🪜 the step bar + what\'s missing ==');
  const r0 = await av.save({ name: 'Mara', profile: { appearance: { face: 'USER-FACE heart-shaped' } } });
  await w.avStudio.open(r0.avatar.id);
  w.avStudio.subTab('profile');
  await until(() => $('av-missing-card') && d.querySelectorAll('#av-steps .av-step').length === 5);
  const steps = [...d.querySelectorAll('#av-steps .av-step')];
  assert(steps.map((s) => s.dataset.step).join() === 'idea,plan,face,looks,use' && steps[0].dataset.done === 'true' && steps[1].getAttribute('aria-current') === 'step', 'Idea → Plan → Face → Looks → Use: Idea done, Plan is next');
  assert(/Next: Plan it/.test($('av-step-hint').textContent), 'the next step in plain words');
  assert(/% filled/.test($('av-missing-card').textContent) && d.querySelector('#av-missing-card [role="meter"]') && /Age/.test($('av-missing').textContent) && /more\./.test($('av-missing').textContent), 'What\'s missing: the meter and the empty fields');
  click(d.querySelector('#av-steps [data-step="face"]'));
  assert(w.avStudio.state.view === 'look' && !$('av-view-look').hidden, 'clicking a step goes to its view');
  click('av-sub-profile');
  await until(() => $('btn-av-fill-gaps'));
  click('btn-av-fill-gaps');
  await until(() => cur().profile.sheet.fear === 'GAP deep water', 8000);
  assert(cur().profile.sheet.fear === 'GAP deep water' && cur().profile.appearance.face === 'USER-FACE heart-shaped', '✨ Fill the gaps: the empty fields are filled, the user\'s face untouched');

  console.log('\n== 💬 plain words + 🔁 again with… ==');
  click('av-sub-render');
  await until(() => $('av-words-text'));
  assert($('av-words-card') && $('av-keys') && /Ctrl\+Enter/.test($('av-keys').textContent), 'the 💬 box and the keys line are on 🎬 New picture');
  assert($('av-r-outfit').title && $('av-r-camera').title, 'hover tips on the form');
  setVal('av-words-text', 'Mara in a red raincoat on a rainy pier, laughing, close-up');
  click('btn-av-words');
  await until(() => $('av-words-parts'));
  assert($('av-r-outfit-text').value === 'a red raincoat' && $('av-r-place-text').value === 'a rainy pier' && $('av-r-expression').value === 'laughing' && $('av-r-camera').value === 'close-up', 'Split it up: the parts fill the form (a value not in the list is added)');
  assert(d.querySelectorAll('#av-words-parts li').length === 4, 'and are listed');
  key('Enter', { ctrlKey: true });
  await until(() => renders.length === 1);
  assert(renders.length === 1 && renders[0].outfit === 'a red raincoat' && renders[0].expression === 'laughing', 'Ctrl+Enter makes the picture with the form');
  await until(() => d.querySelector('#av-render-out figure .av-again'));
  const again = d.querySelector('#av-render-out figure .av-again');
  click(again);
  const box = again.closest('figure').querySelector('.av-again-box');
  assert(!box.hidden && /Was: a red raincoat/.test(box.textContent), '🔁 Again with… opens a small form showing what it was');
  box.querySelector('.av-again-text').value = 'at night';
  click(box.querySelector('.av-again-go'));
  await until(() => renders.length === 2);
  assert(renders[1] && renders[1].outfit === 'a red raincoat' && renders[1].place === 'a rainy pier', 'made again with the same outfit and place');
  key('/');
  assert(d.activeElement === $('av-words-text'), '/ jumps to the words box');
  setVal('av-words-text', 'in a red raincoat on a rainy pier');
  $('av-words-text').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, shiftKey: true, bubbles: true }));
  await until(() => renders.length === 3);
  assert(renders.length === 3, 'Ctrl+Shift+Enter makes it straight from the words');
  await until(() => !Object.keys(w.avStudio.state.running).length);

  console.log('\n== 📥 drag & drop ==');
  w.avStudio.subTab('render');
  await until(() => $('av-r-outfit'));
  const zone = $('av-r-outfit').parentElement;
  assert(zone.classList.contains('av-drop') && zone.dataset.avDrop === 'outfit', 'Outfit, Pose and Place are drop zones');
  drop(zone, PNG, 'coat.png', 'image/png');
  await until(() => cur().wardrobe.some((p) => p.name === 'Green coat'));
  const coat = cur().wardrobe.find((p) => p.name === 'Green coat');
  assert(coat && /olive-green/.test(coat.text) && prompts.some((p) => p[2].attach), 'dropping an outfit photo: an AI looked at it → a saved outfit');
  await until(() => $('av-r-outfit') && $('av-r-outfit').value === coat.id);
  assert($('av-r-outfit').value === coat.id, '… and it is picked in the form');
  drop(zone, Buffer.from('not a picture'), 'notes.txt', 'text/plain');
  await tick(50);
  assert(/PNG, JPG or WebP/.test(notice()), 'a text file is refused in plain words');
  click('av-sub-look');
  await until(() => $('av-refs'));
  const faceZone = $('av-refs').closest('.sd-card');
  drop(faceZone, PNG, 'me.png', 'image/png');
  await tick(50);
  assert(/Tick "This is me/.test(notice()) && !cur().look.refs.length, 'a face without the consent tick → asked to tick it, nothing added');
  $('av-own-consent').checked = true;
  drop(faceZone, PNG, 'me.png', 'image/png');
  await until(() => cur().look.refs.length === 1);
  assert(cur().look.refs[0].own && cur().look.refs[0].consent, 'with the tick: the face is a reference');

  console.log('\n== 🎙 interview ==');
  click('av-sub-interview');
  await until(() => $('av-iv-q'));
  assert(/answers in character/.test($('av-view-interview').textContent) && d.querySelectorAll('.av-iv-chip').length >= 4, 'the interview view with ready questions');
  setVal('av-iv-q', 'What scares you?');
  click('btn-av-iv-ask');
  await until(() => d.querySelector('#av-iv-chat .av-a[data-who]'));
  const ans = d.querySelector('#av-iv-chat .av-a[data-who]');
  assert(/Water\? I keep away/.test(ans.textContent) && ans.textContent.includes('<img src=x') && !d.querySelector('#av-iv-chat img') && w.__pwned === undefined, 'the answer is shown as text, never HTML');
  const sugg = [...d.querySelectorAll('#av-iv-chat .av-sugg li')];
  const mem = sugg.find((li) => li.dataset.path === 'sheet.private_memory');
  const face = sugg.find((li) => li.dataset.path === 'appearance.face');
  assert(mem && mem.querySelector('.av-iv-keep') && face && /yours — not changed/.test(face.textContent) && !face.querySelector('.av-iv-keep'), 'suggestions: ✚ Keep for a new fact; the user\'s own field says "yours — not changed"');
  assert(!cur().profile.sheet.private_memory, 'nothing was written by asking');
  click(mem.querySelector('.av-iv-keep'));
  await until(() => cur().profile.sheet.private_memory);
  assert(cur().profile.sheet.private_memory === 'the night the Gull sank' && /✓ kept/.test($('av-iv-chat').textContent), '✚ Keep writes that one fact');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
