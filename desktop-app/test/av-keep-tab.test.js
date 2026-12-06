'use strict';
// test/av-keep-tab.test.js — the "keep" tools in the 🧑‍🎨 Avatars tab (controls.html + av-studio.js + av-keep-ui.js) in
// jsdom, wired to the REAL av-main.js / av-keep.js handlers (test stand-ins for av-look / av-use): 📚 the library
// (search, sort, ⭐ / tag / collection filters), ⭐ + tags on 📝 Profile, the "changed — update the places?" banner →
// 🔄 Update everywhere (tick a difference, the lock, a picture), 🕘 History (before → after, restore), 🩺 Check (fix,
// ignore), the gallery tools (filter, ⚖ compare, 🗑 delete, 🏆 keep the best), and 📺 → 🪪 host: "pick an avatar"
// (av-ytpick.js). AI / user text is never HTML.                                    Run: node test/av-keep-tab.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(30); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-keep-tab-'));
const EVIL = '<img src=x onerror="window.__pwned=1">';
let n = 0;
const png = (name) => { const p = path.join(TMP, name); fs.writeFileSync(p, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)])); return p; };
const scores = [0.9, 0.4, 0.7];
const fakeLook = {
  capabilities: async () => ({ method: 'IP-Adapter FaceID', available: ['ip-adapter-faceid'], missing: [] }),
  render: async () => ({ path: png(`render-${++n}.png`), method: 'IP-Adapter FaceID', seed: 7 }),
  samePerson: async () => { const s = scores.length ? scores.shift() : 0.8; return { score: s, ok: s >= 0.6, by: 'arcface' }; },
  syncLock: async () => ({ id: 'lock-1' }),
};
const useCalls = [];
const fakeUse = {
  toBook: async () => ({ ok: false, error: 'NO', message: 'no books here' }),
  toYouTubeHost: async (a, o) => {
    useCalls.push([o.channel_id, !!o.preview, (o.apply || []).slice()]);
    const items = [{ key: 'host:name', label: 'Name', book: '', avatar: a.name, action: 'fill' }, { key: 'host:look', label: 'Look', book: `OLD ${EVIL}`, avatar: 'new look', action: 'diff' }];
    return o.preview ? { ok: true, preview: true, items, diffs: items.filter((x) => x.action === 'diff') } : { ok: true, label: 'Tales', message: 'Now the host.' };
  },
};
const origLoad = Module._load;
Module._load = function (request, parent) {
  if (parent && /av-main\.js$/.test(parent.filename || '')) { if (request === './av-look') return fakeLook; if (request === './av-use') return fakeUse; }
  return origLoad.apply(this, arguments);
};
const { installAvatars } = require('../av-main');
const handlers = {};
const listeners = [];
installAvatars({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => TMP, logEvent: () => {},
  broadcast: (ch, p) => { if (ch === 'av:event') for (const fn of listeners) fn(p); },
  askPane: async () => ({ ok: true, text: JSON.stringify({ problems: [{ fields: ['background'], what: `AI: the background contradicts the age ${EVIL}`, fix: { path: 'background', value: 'AI-FIXED background' } }] }) }),
  paneProblem: (s) => (s === 'claude' ? null : { code: 'NO' }),
  yt: () => ({ call: async () => ({ ok: false }) }),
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
    places: inv('av:places'), updatePlaces: inv('av:update-places'), history: inv('av:history'), historyRestore: inv('av:history-restore'), consistency: inv('av:consistency'), consistencyFix: inv('av:consistency-fix'),
    exportAvatars: inv('av:export'), importAvatars: inv('av:import'), library: inv('av:library'), metaSet: inv('av:meta-set'), gallery: inv('av:gallery'), renderRemove: inv('av:render-remove'),
    onEvent: (cb) => listeners.push(cb),
  };
  w.api = new Proxy({ av, akoweTab: async () => ({}) }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  w.confirm = () => true;
  try { w.eval(fs.readFileSync(path.join(__dirname, '..', 'controls.js'), 'utf8')); } catch (e) { console.log('controls.js threw (ignored for this test):', e.message); }
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'av-studio.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'av-keep-ui.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'av-ytpick.js'), 'utf8'));
  const d = w.document;
  const $ = (id) => d.getElementById(id);
  const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.Event('click', { bubbles: true }));
  const setVal = (id, v, ev = 'input') => { $(id).value = v; $(id).dispatchEvent(new w.Event(ev, { bubbles: true })); };
  const visibleItems = () => [...d.querySelectorAll('#av-list .av-item')].filter((x) => !x.hidden).map((x) => x.querySelector('b').textContent.replace(/[⭐🔄]\s*/gu, '').trim());

  // three avatars
  const mara = (await av.save({ name: 'Mara', profile: { identity: { name: 'Mara', age: '34', role: 'lighthouse keeper' }, identity_text: 'red hair, green eyes', appearance: { eyes: 'brown' }, background: `fought in a war fifty years ago ${EVIL}` } })).avatar.id;
  await av.save({ name: 'Bram', profile: { identity: { name: 'Bram', role: 'ferryman' } } });
  await av.save({ name: 'Cleo', profile: { background: 'grew up in a circus' } });

  console.log('\n== 📚 the library ==');
  click('tab-app-avatars');
  await until(() => $('av-lib-q') && d.querySelectorAll('#av-list .av-item').length === 3);
  assert($('av-lib-q') && $('av-lib-sort') && $('av-lib-filter') && $('btn-av-export-all') && $('btn-av-import'), 'the library card: search, sort, filter, back up all, bring in');
  setVal('av-lib-sort', 'name', 'change');
  await until(() => visibleItems().join() === 'Bram,Cleo,Mara');
  assert(visibleItems().join() === 'Bram,Cleo,Mara', 'sort by name');
  setVal('av-lib-q', 'circus');
  await until(() => visibleItems().join() === 'Cleo');
  assert(visibleItems().join() === 'Cleo' && /1 of 3/.test($('av-lib-count').textContent), 'search finds a word in the profile ("1 of 3 shown")');
  setVal('av-lib-q', '');
  await until(() => visibleItems().length === 3);

  console.log('\n== 📝 profile: ⭐, tags, collection ==');
  await w.avStudio.open(mara);
  await until(() => $('btn-av-fav'));
  click('btn-av-fav');
  await until(() => /⭐ Favourite/.test($('btn-av-fav').textContent));
  setVal('av-meta-tags', 'hero, sea');
  setVal('av-meta-collection', 'Book one');
  click('btn-av-meta-save');
  await until(() => /Book one/.test((d.querySelector(`#av-list .av-item[data-id="${mara}"] small`) || {}).textContent || ''));
  assert(/⭐/.test(d.querySelector(`#av-list .av-item[data-id="${mara}"] b`).textContent) && /Book one/.test(d.querySelector(`#av-list .av-item[data-id="${mara}"] small`).textContent), 'the list shows ⭐ and the collection / tags');
  await until(() => [...$('av-lib-filter').options].some((o) => o.value === 't:hero'));
  setVal('av-lib-filter', 't:hero', 'change');
  await until(() => visibleItems().join() === 'Mara');
  assert(visibleItems().join() === 'Mara', 'filter by tag');
  setVal('av-lib-filter', 'fav', 'change');
  await until(() => visibleItems().join() === 'Mara');
  assert(visibleItems().join() === 'Mara', 'only ⭐ favourites');
  setVal('av-lib-filter', '', 'change');
  await until(() => visibleItems().length === 3);

  console.log('\n== 🩺 check ==');
  click('av-sub-check');
  await until(() => $('btn-av-check-run'));
  assert(!$('av-view-check').hidden && $('av-view-profile').hidden && $('av-sub-check').getAttribute('aria-selected') === 'true', 'the 🩺 Check view (its own sub-tab)');
  click('btn-av-check-run');
  await until(() => d.querySelectorAll('#av-check-list .av-problem').length >= 2);
  const probs = [...d.querySelectorAll('#av-check-list .av-problem')];
  assert(probs.some((x) => /Eyes says brown/.test(x.textContent)) && probs.some((x) => /AI: the background/.test(x.textContent)), 'the app\'s rule (🔒 green eyes vs Eyes brown) and the AI\'s finding');
  assert(w.__pwned === undefined && !d.querySelector('#av-check-list img'), 'the AI\'s words are text, never HTML');
  const aiLi = probs.find((x) => /AI: the background/.test(x.textContent));
  click(aiLi.querySelector('.av-check-fix'));
  await until(() => !aiLi.isConnected);
  let a = (await av.get(mara)).avatar;
  assert(a.profile.background === 'AI-FIXED background' && a.sources.background === 'claude', '✔ Fix: the AI\'s words go in, credited to Claude');
  const eyeLi = [...d.querySelectorAll('#av-check-list .av-problem')].find((x) => /Eyes says/.test(x.textContent));
  click(eyeLi.querySelector('.av-check-ignore'));
  await until(() => !eyeLi.isConnected);
  assert(!eyeLi.isConnected, 'Ignore takes it off the list');
  click('av-sub-profile');
  assert($('av-view-check').hidden && !$('av-view-profile').hidden && $('av-sub-check').getAttribute('aria-selected') === 'false', 'back to 📝 Profile hides 🩺 Check');

  console.log('\n== 🕘 history ==');
  click('av-sub-history');
  await until(() => d.querySelectorAll('#av-history-list .av-hist').length >= 2);
  const hist = $('av-history-list').textContent;
  assert(/Background/.test(hist) && /AI-FIXED background/.test(hist) && /Claude/.test(hist), 'the change is listed: field, before → after, who (Claude)');
  click('btn-av-undo');
  await until(async () => (await av.get(mara)).avatar.profile.background !== 'AI-FIXED background');
  a = (await av.get(mara)).avatar;
  assert(/fought in a war/.test(a.profile.background), '↩ Undo: back to the words before');
  await until(() => /Restored/.test($('av-history-list').textContent));
  assert(/Restored/.test($('av-history-list').textContent), 'the restore shows in the history');

  console.log('\n== 🔄 update everywhere ==');
  await av.useYoutube({ id: mara, channel_id: 'ch-1' });
  click('av-sub-profile');
  await until(() => $('av-f-identity-text'));
  setVal('av-f-identity-text', 'red hair, grey eyes, a scar on the chin');
  click('btn-av-save');
  await until(() => $('av-update-banner') && !$('av-update-banner').hidden && /used in 1 place/.test($('av-update-banner').textContent));
  assert(/changed/.test($('av-update-banner').textContent) && $('btn-av-update-review'), 'a changed identity → the banner: "used in 1 place … update?"');
  click('btn-av-update-review');
  await until(() => d.querySelector('.av-place-diff'));
  assert(!$('av-view-used').hidden && d.querySelector('.av-place-pick').checked && $('av-place-lock').checked, '🔗 Used in: the place ticked, the lock ticked');
  assert(/OLD <img/.test($('av-places-list').textContent) && !d.querySelector('#av-places-list img'), 'the difference shows what is there now → what the avatar has (as text)');
  d.querySelector('.av-place-diff').checked = true;
  useCalls.length = 0;
  click('btn-av-update-go');
  await until(() => $('av-update-results'));
  assert(useCalls.some((c) => c[0] === 'ch-1' && !c[1] && c[2].join() === 'host:look') && /✔/.test($('av-update-results').textContent), 'update: the ticked difference is applied; the results are listed');
  a = (await av.get(mara)).avatar;

  console.log('\n== 🖼 gallery tools ==');
  for (const o of ['red coat', 'blue dress', 'red cape']) await av.render({ id: mara, outfit: o, wait: true });
  await w.avStudio.open(mara);
  click('av-sub-look');
  await until(() => $('av-gal-tools') && d.querySelectorAll('#av-gallery figure[data-render]').length === 3);
  setVal('av-gal-outfit', 'red');
  await until(() => [...d.querySelectorAll('#av-gallery figure')].filter((f) => !f.hidden).length === 2);
  assert(/2 of 3 shown/.test($('av-gal-count').textContent), 'filter by outfit');
  setVal('av-gal-outfit', '');
  await until(() => [...d.querySelectorAll('#av-gallery figure')].filter((f) => !f.hidden).length === 3);
  const picks = [...d.querySelectorAll('.av-pick-render')].slice(0, 2);
  for (const p of picks) { p.checked = true; p.dispatchEvent(new w.Event('change', { bubbles: true })); }
  click('btn-av-compare');
  assert(d.querySelectorAll('#av-compare figure').length === 2 && /Same person/.test($('av-compare').textContent), '⚖ compare two side by side (with their scores and settings)');
  click('btn-av-compare-close');
  setVal('av-keep-n', '1');
  for (const p of picks) { p.checked = false; p.dispatchEvent(new w.Event('change', { bubbles: true })); }
  click('btn-av-keepbest');
  await until(async () => (await av.get(mara)).avatar.renders.length === 1);
  a = (await av.get(mara)).avatar;
  assert(a.renders.length === 1 && a.renders[0].same.score === 0.9, '🏆 keep the best 1: only the best-scored picture is left');
  await until(() => d.querySelectorAll('.av-pick-render').length === 1);
  const last = d.querySelector('.av-pick-render'); last.checked = true; last.dispatchEvent(new w.Event('change', { bubbles: true }));
  click('btn-av-del');
  await until(async () => (await av.get(mara)).avatar.renders.length === 0);
  assert((await av.get(mara)).avatar.renders.length === 0, '🗑 delete the picked picture');

  console.log('\n== 📺 → 🪪 the host: pick an avatar ==');
  const said = [];
  let reloaded = 0;
  const box = w.AvYtPick.mount({ channelId: 'ch-9', say: (r) => said.push(r), reload: async () => { reloaded++; } });
  d.body.append(box);
  await until(() => $('yt-pf-avatar').options.length === 4);
  assert([...$('yt-pf-avatar').options].some((o) => /Mara/.test(o.textContent)) && $('yt-pf-avatar-preview').disabled, 'the host card lists the avatars');
  setVal('yt-pf-avatar', mara, 'change');
  assert(!$('yt-pf-avatar-preview').disabled, 'choosing one enables 👀 Preview');
  click('yt-pf-avatar-preview');
  await until(() => $('yt-pf-avatar-go'));
  assert(d.querySelectorAll('#yt-pf-avatar-items li').length === 2 && d.querySelectorAll('.yt-pf-avatar-diff').length === 1 && !d.querySelector('#yt-pf-avatar-items img'), 'the preview: what is filled, what differs (a tick box, text only)');
  useCalls.length = 0;
  click('yt-pf-avatar-go');
  await until(() => reloaded);
  assert(useCalls.some((c) => c[0] === 'ch-9' && !c[1] && c[2].length === 0) && said.some((r) => r.ok) && reloaded === 1, '✔ makes the avatar the host (nothing the channel wrote is overwritten unticked); the profile reloads');
  assert(w.__pwned === undefined, 'nothing anywhere ran as HTML');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
