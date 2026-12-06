'use strict';
// test/av-sheets-tab.test.js — the 🧑‍🎨 Avatars tab's 🗂 Sheets & tools view (controls.html + av-sheets-ui.js +
// av-studio.js) in jsdom, wired to the REAL av-main.js / av-sheets-main.js handlers (a fake ipcMain; a test stand-in
// for av-look's render; the page renderer / PDF printer are fakes): the sub-tab is there, 🧾 model sheet → the
// thumbnail with 📄 PDF, 🙂 expressions (what was unticked is left out), what the user ticked survives a redraw,
// 📸 shoot → the progress strip and the picks, 👶🧓 life stages preview + make, 👥 group, ✂ / ⬆ / 🔲 on the gallery
// pictures, what to install when no cut-out node is there, and that names are shown as text, never HTML.
//                                                                              Run: node test/av-sheets-tab.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(30); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-sheets-tab-'));
process.env.AUTOINJECTOR_AV_SHOOT_TICK_MS = '40';
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
let n = 0;
const png = (dir) => { fs.mkdirSync(dir, { recursive: true }); const p = path.join(dir, `p-${++n}.png`); fs.writeFileSync(p, PNG); return p; };

const fakeLook = {
  capabilities: async () => ({ method: 'seed', available: ['seed'], missing: [] }),
  makeReferences: async () => [],
  render: async (a, o, deps) => ({ ok: true, path: png(path.join(deps.root, a.id, 'renders')), method: 'seed', seed: 3, same: { score: 0.8, ok: true, by: 'judge' } }),
  samePerson: async () => ({ score: 0.8, ok: true, by: 'judge' }),
};
const origLoad = Module._load;
Module._load = function (request, parent) {
  if (parent && /av-main\.js$/.test(parent.filename || '')) { if (request === './av-look') return fakeLook; if (request === './av-use') { const e = new Error("Cannot find module './av-use'"); e.code = 'MODULE_NOT_FOUND'; throw e; } }
  return origLoad.apply(this, arguments);
};
const { installAvatars } = require('../av-main');
const handlers = {}; const listeners = []; const calls = [];
installAvatars({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => TMP, logEvent: () => {},
  broadcast: (ch, p) => { if (ch === 'av:event') for (const fn of listeners) fn(p); },
  renderImage: () => ({ render: async (b) => ({ ok: true, imageBase64: PNG.toString('base64'), width: b.width, height: b.height }) }),
  renderPdf: () => ({ render: async () => ({ ok: true, pdfBase64: Buffer.from('%PDF').toString('base64') }) }),
  isIdle: () => true, openPath: async () => '',
});
const inv = (ch) => (p) => { calls.push([ch, p]); return handlers[ch]({}, p || {}); };
const EVIL = '<img src=x onerror="window.__pwned=1">';

(async () => {
  const mara = (await inv('av:save')({ name: `Mara ${EVIL}`, profile: { identity: { name: 'Mara' }, identity_text: 'freckled, red hair' } })).avatar;
  await inv('av:preset-save')({ id: mara.id, kind: 'wardrobe', preset: { name: 'storm gear', text: 'a yellow rain coat' } });
  const bram = (await inv('av:save')({ name: 'Bram', profile: { identity: { name: 'Bram' }, identity_text: 'grey beard' } })).avatar;

  const html = fs.readFileSync(path.join(__dirname, '..', 'controls.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/controls.html' });
  const w = dom.window;
  const M = { list: 'av:list', save: 'av:save', render: 'av:render', presetSave: 'av:preset-save', capabilities: 'av:capabilities', status: 'av:status', sameCheck: 'av:same-check', refSet: 'av:ref-set',
    tools: 'av:tools', modelSheet: 'av:model-sheet', expressions: 'av:expressions', lookbook: 'av:lookbook', shootStart: 'av:shoot-start', shootStatus: 'av:shoot-status', shootStop: 'av:shoot-stop', shootResume: 'av:shoot-resume',
    lifeStages: 'av:life-stages', group: 'av:group', cutout: 'av:cutout', upscale: 'av:upscale', crop: 'av:crop', openFile: 'av:open' };
  const av = { get: (id) => inv('av:get')({ id }), remove: (id) => inv('av:remove')({ id }), onEvent: (cb) => listeners.push(cb) };
  for (const [k, ch] of Object.entries(M)) av[k] = (p) => inv(ch)(p);
  w.api = new Proxy({ av, akoweTab: async () => ({}) }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  w.confirm = () => true;
  try { w.eval(fs.readFileSync(path.join(__dirname, '..', 'controls.js'), 'utf8')); } catch (e) { console.log('controls.js threw (ignored for this test):', e.message); }
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'av-sheets-ui.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'av-studio.js'), 'utf8'));
  const d = w.document; const $ = (id) => d.getElementById(id);
  const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.Event('click', { bubbles: true }));
  const tickBox = (id, on) => { const b = $(id); b.checked = on; b.dispatchEvent(new w.Event('change', { bubbles: true })); };

  console.log('\n== the view ==');
  assert($('av-sub-sheets') && /Sheets/.test($('av-sub-sheets').textContent) && $('av-view-sheets'), 'the 🗂 Sheets & tools sub-tab is in the bar');
  click('tab-app-avatars');
  await until(() => d.querySelector('.av-item'));
  await w.avStudio.open(mara.id);
  w.avStudio.subTab('sheets');
  await until(() => $('av-cutout-how'));
  for (const b of ['btn-av-sheet', 'btn-av-expressions', 'btn-av-lookbook', 'btn-av-shoot-start', 'btn-av-stages', 'btn-av-group']) assert(!!$(b), `${b} is there`);
  await until(() => /not installed/.test(($('av-cutout-how') || {}).textContent || ''));
  assert(/not installed/.test($('av-cutout-how').textContent) && d.querySelectorAll('.av-install').length === 3, 'no cut-out node → the three ways to install one');
  assert(/side by side/.test($('av-group-caps').textContent), 'group: it says a composite is what this PC can do');
  assert(w.__pwned === undefined && $('av-view-sheets').textContent.includes('<img src=x'), 'the name is text, never HTML');

  console.log('\n== 🧾 model sheet ==');
  click('btn-av-sheet');
  const thumb = await until(() => d.querySelector('#av-view-sheets .av-sheet-thumb'), 10000);
  assert(thumb && thumb.querySelector('.av-open-pdf'), 'the model sheet shows up with 📄 Open the PDF');
  const ms = calls.find((c) => c[0] === 'av:model-sheet');
  assert(ms && ms[1].fill === true, 'fill the gaps is on by default');

  console.log('\n== 🙂 expressions, kept ticks ==');
  tickBox('av-exp-disgusted', false);
  tickBox('av-shoot-outfits-' + (await av.get(mara.id)).avatar.wardrobe[0].id, true);
  w.avStudio.subTab('sheets');
  await until(() => $('av-exp-disgusted'));
  assert($('av-exp-disgusted').checked === false, 'an unticked expression stays unticked when the view redraws');
  click('btn-av-expressions');
  await until(() => calls.some((c) => c[0] === 'av:expressions'));
  const ex = calls.find((c) => c[0] === 'av:expressions');
  assert(ex[1].expressions.length === 8 && !ex[1].expressions.includes('disgusted'), 'only the ticked expressions are asked for');
  await until(() => [...d.querySelectorAll('#av-view-sheets .av-sheet-thumb img')].some((i) => /expression/.test(i.alt)), 10000);

  console.log('\n== 📸 photo shoot ==');
  await until(() => $('av-shoot-idle'));
  const outfitBox = d.querySelector('#av-view-sheets input[id^="av-shoot-outfits-"]');
  assert(outfitBox && outfitBox.checked, 'the ticked outfit is still ticked');
  tickBox('av-shoot-idle', false);
  click('btn-av-shoot-start');
  const shoot = await until(() => d.querySelector('.av-shoot'));
  assert(shoot && shoot.querySelector('[role="progressbar"]'), 'the shoot shows with a progress strip');
  const done = await until(() => { const s = d.querySelector('.av-shoot .av-shoot-state'); return s && /done/.test(s.textContent) ? s : null; }, 10000);
  assert(done && d.querySelectorAll('.av-shoot-picks img').length === 1, 'done, with its ⭐ pick');
  const ss = calls.find((c) => c[0] === 'av:shoot-start');
  assert(ss[1].idle_only === false && ss[1].outfits.length === 1, 'the shoot got the outfit and "not only when idle"');

  console.log('\n== 👶🧓 life stages ==');
  click('btn-av-stage-preview');
  const words = await until(() => d.querySelector('.av-stage-words'));
  assert(words && /child of about 8/.test($('av-stage-preview').textContent), 'preview: the words each stage gets');
  tickBox('av-stage-teen', false); tickBox('av-stage-adult', false); tickBox('av-stage-elder', false);
  click('btn-av-stages');
  await until(() => [...d.querySelectorAll('.av-item')].some((x) => /\(child\)/.test(x.textContent)), 10000);
  assert([...d.querySelectorAll('.av-item')].some((x) => /\(child\)/.test(x.textContent)), 'the child stage is in the library');

  console.log('\n== 👥 group ==');
  w.avStudio.subTab('sheets');
  await until(() => $(`av-group-${bram.id}`));
  tickBox(`av-group-${bram.id}`, true);
  $('av-group-scene').value = 'sharing a laugh'; $('av-group-scene').dispatchEvent(new w.Event('input', { bubbles: true }));
  click('btn-av-group');
  await until(() => calls.some((c) => c[0] === 'av:group'));
  const gc = calls.find((c) => c[0] === 'av:group');
  assert(gc[1].ids.join() === `${mara.id},${bram.id}` && gc[1].scene === 'sharing a laugh', 'the group call: both avatars and the scene');
  await until(async () => (await av.get(mara.id)).avatar.renders.some((r) => r.set === 'group'), 10000);

  console.log('\n== 🧹 on the gallery ==');
  w.avStudio.subTab('look');
  const fig = await until(() => d.querySelector('#av-gallery figure .av-crop'));
  assert(fig && d.querySelector('#av-gallery .av-cutout') && d.querySelector('#av-gallery .av-upscale'), 'every gallery picture has ✂ ⬆ 🔲');
  assert(d.querySelector('#av-gallery .av-open-pdf') && d.querySelector('#av-gallery .av-set'), 'a sheet has 📄 and every tagged picture says which set');
  const before = (await av.get(mara.id)).avatar.renders.length;
  const sel = d.querySelector('#av-gallery figure .av-crop');
  sel.value = '1:1'; sel.dispatchEvent(new w.Event('change', { bubbles: true }));
  await until(async () => (await av.get(mara.id)).avatar.renders.length === before + 1);
  assert((await av.get(mara.id)).avatar.renders.slice(-1)[0].set === 'crop', '🔲 Square made a new cropped picture');
  click(d.querySelector('#av-gallery .av-cutout'));
  await until(() => /background/.test($('av-notice').textContent));
  assert(/install/i.test($('av-notice').textContent), '✂ without a node: says what to install');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
