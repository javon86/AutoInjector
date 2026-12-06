'use strict';
// test/av-keep.test.js — 🧑‍🎨 the "keep" part (av-keep.js, av-check.js, av-share.js) on av-main's fake ipcMain:
// 🔄 update everywhere (a changed identity marks the places; preview with diffs; only ticked diffs are applied; the
// lock re-synced; chosen pictures made again), 🕘 history & undo (who changed what, before → after; restore and undo),
// 🩺 the consistency check (the app's own rules, a scripted AI, the book's canon; fix credits the writer; ignore),
// 📦 back up & share (a .avatar zip; import as a copy: new id, consent kept, nothing overwritten; bad / hostile files),
// 📚 library tools (favourites, tags, collections, search, sort; gallery filters; delete / keep the best).
//                                                                                    Run: node test/av-keep.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-keep-'));
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
let pn = 0;
const png = (dir = TMP) => { const p = path.join(dir, `pic-${++pn}.png`); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(p, PNG); return p; };

const useCalls = [], lookCalls = [];
const fakeLook = {
  render: async (a, o) => { lookCalls.push(['render', o.outfit]); return { path: png(path.join(TMP, 'renders')), method: 'ipadapter', seed: 7, same: { score: 0.9, ok: true, by: 'face' } }; },
  samePerson: async () => ({ score: 0.9, ok: true, by: 'face' }),
  syncLock: async (a) => { lookCalls.push(['lock', a.id]); return { id: `lock-${a.id}` }; },
};
const fakeUse = {
  toBook: async (a, o) => {
    useCalls.push(['book', o.pid, o.rid, !!o.preview, (o.apply || []).slice()]);
    const items = [{ key: 'appearance:hair', label: 'Hair', book: 'BOOK-HAIR black curls', avatar: a.profile.appearance.hair, action: 'diff' }, { key: 'appearance:eyes', label: 'Eyes', book: '', avatar: 'x', action: 'fill' }];
    if (o.preview) return { ok: true, preview: true, items, diffs: items.filter((x) => x.action === 'diff') };
    return { ok: true, rid: o.rid || 'r1', label: 'The Lighthouse', done: ['appearance:eyes', ...(o.apply || [])], diffs: [], items };
  },
  toYouTubeHost: async (a, o) => {
    useCalls.push(['yt', o.channel_id, !!o.preview, (o.apply || []).slice()]);
    const items = [{ key: 'host:look', label: 'Look', book: 'OLD LOOK', avatar: 'new look', action: 'diff' }];
    return o.preview ? { ok: true, preview: true, items, diffs: items } : { ok: true, label: 'Lighthouse Tales', done: o.apply };
  },
};
const origLoad = Module._load;
Module._load = function (request, parent) {
  if (parent && /av-main\.js$/.test(parent.filename || '')) {
    if (request === './av-look') return fakeLook;
    if (request === './av-use') return fakeUse;
  }
  return origLoad.apply(this, arguments);
};
// the store av-main makes (to set a score / a lock directly, as av-look would)
const storeRef = {};
const origCreate = require('../av-store').createAvStore;
require('../av-store').createAvStore = function (...a) { const s = origCreate(...a); storeRef.store = s; return s; };
const { installAvatars } = require('../av-main');
const keepLib = require('../av-keep');
const checkLib = require('../av-check');
const shareLib = require('../av-share');

let aiAnswer = null;
const locks = [];
function install(root) {
  const handlers = {}, events = [], logs = [];
  installAvatars({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => root,
    logEvent: (k, d) => logs.push(JSON.stringify([k, d])), broadcast: (ch, p) => events.push(Object.assign({ ch }, p)),
    askPane: async (site) => (aiAnswer ? { ok: true, text: aiAnswer(site) } : { ok: false }), paneProblem: (s) => (s === 'claude' ? null : { code: 'NO' }),
    akoweApi: async () => ({ status: 404 }),
    yt: () => ({ call: async () => ({ ok: false }) }),
    library: () => ({ getLock: (k) => locks.find((l) => l.id === k || l.character === k) || null, saveLock: async (l) => { const x = Object.assign({}, l, { id: `lock-${locks.length + 1}` }); locks.push(x); return { ok: true, lock: x }; } }),
    openPath: async () => '',
  });
  return { handlers, events, logs, call: (ch, p) => handlers[ch]({}, p || {}) };
}

(async () => {
  const ROOT = path.join(TMP, 'avatars');
  const { handlers, events, logs, call } = install(ROOT);
  const NEW = ['av:places', 'av:update-places', 'av:history', 'av:history-restore', 'av:consistency', 'av:consistency-fix', 'av:export', 'av:import', 'av:library', 'av:meta-set', 'av:gallery', 'av:render-remove'];
  for (const ch of NEW) assert(typeof handlers[ch] === 'function', `${ch} is registered`);

  console.log('\n== 🕘 history & undo ==');
  let r = await call('av:save', { name: 'Mara', profile: { identity: { name: 'Mara', age: '34' }, identity_text: 'SECRET-LOCK tall, red hair, green eyes, a scar over the left brow', appearance: { hair: 'red, wavy' } } });
  const id = r.avatar.id;
  let hist = await call('av:history', { id });
  assert(hist.ok && hist.count === 0, 'a new avatar has no history yet');
  r = await call('av:save', { id, profile: Object.assign({}, r.avatar.profile, { goals: 'find her brother' }) });
  hist = await call('av:history', { id });
  assert(hist.count === 2 && hist.entries[0].v === 1 && hist.entries[1].first && hist.entries[0].changes.some((c) => c.path === 'goals' && c.before === '' && c.after === 'find her brother' && c.who === 'user'), 'a change keeps the version before it (v0) and the change: goals "" → "find her brother", by you');
  r = await call('av:render', { id, outfit: 'a yellow raincoat', place: 'a harbour', wait: true });
  hist = await call('av:history', { id });
  assert(r.ok && hist.count === 2, 'a new picture is not a profile change: no history entry');
  r = await call('av:history-restore', { id, undo: true });
  let g = await call('av:get', { id });
  assert(r.ok && r.restored === 0 && g.avatar.profile.goals === '', 'undo → back to the version before (goals empty again)');
  hist = await call('av:history', { id });
  assert(hist.entries[0].restored && hist.entries[0].by_labels.includes('you (restored)'), 'the restore is itself in the history (so it can be undone)');
  r = await call('av:history-restore', { id, v: 1 });
  g = await call('av:get', { id });
  assert(r.ok && g.avatar.profile.goals === 'find her brother', 'restore any version: v1 again');
  r = await call('av:history-restore', { id, v: 99 });
  assert(!r.ok && r.error === 'NO_VERSION', 'an unknown version: a plain no');

  console.log('\n== 🔄 update everywhere ==');
  r = await call('av:places', { id });
  assert(r.ok && !r.pending && r.places.length === 0 && /not used anywhere/.test(r.message), 'not used anywhere yet: nothing to update');
  r = await call('av:use-youtube', { id, channel_id: 'ch-1', preview: true });
  g = await call('av:get', { id });
  assert(r.ok && r.preview && g.avatar.used_in.length === 0, 'av:use-youtube preview is passed through and records no place');
  r = await call('av:use-youtube', { id, channel_id: 'ch-1', apply: ['host:look'] });
  assert(r.ok && JSON.stringify(useCalls[useCalls.length - 1]) === JSON.stringify(['yt', 'ch-1', false, ['host:look']]), 'av:use-youtube passes the ticked diffs (apply) on to av-use');
  await call('av:use-book', { id, pid: 'p1', rid: 'r1' });
  g = await call('av:get', { id });
  assert(g.avatar.used_in.length === 2, 'used in a channel and a book');
  r = await call('av:save', { id, profile: Object.assign({}, g.avatar.profile, { appearance: Object.assign({}, g.avatar.profile.appearance, { hair: 'red, cropped short' }) }) });
  assert(events.some((e) => e.type === 'places' && e.id === id && e.why.includes('appearance')), 'a change to the locked appearance → "places to update" (event)');
  r = await call('av:places', { id });
  const yt = r.places.find((x) => x.kind === 'youtube'), bk = r.places.find((x) => x.kind === 'book');
  assert(r.ok && r.pending && /face or body/.test(r.pending.words) && yt && bk && yt.can && bk.can && bk.book.pid === 'p1' && bk.book.rid === 'r1', 'av:places: pending, both places (the book ref read as pid / rid)');
  assert(yt.preview.diffs === 1 && bk.preview.diffs === 1 && bk.preview.fills === 1 && r.lock.can, 'each place shows what would change (fills, diffs) and the lock can be re-synced');
  const renderId = g.avatar.renders[0].id;
  useCalls.length = 0; lookCalls.length = 0;
  r = await call('av:update-places', { id, places: [bk.key, yt.key], apply: { [bk.key]: ['appearance:hair'] }, lock: true, rerender: [renderId], wait: true });
  const bookCall = useCalls.find((c) => c[0] === 'book' && !c[3]), ytCall = useCalls.find((c) => c[0] === 'yt' && !c[2]);
  assert(r.ok && r.done.length === 4 && r.done.every((x) => x.ok), 'update: the book, the host, the lock and one picture again — all ok');
  assert(bookCall && JSON.stringify(bookCall[4]) === '["appearance:hair"]' && ytCall && ytCall[3].length === 0, 'only the diffs the user ticked are applied (the host\'s look stays theirs)');
  assert(lookCalls.some((c) => c[0] === 'lock') && lookCalls.some((c) => c[0] === 'render' && c[1] === 'a yellow raincoat'), 'the lock re-synced; the picture made again with its own settings');
  r = await call('av:places', { id, preview: false });
  assert(!r.pending, 'all done → no longer pending');
  await call('av:save', { id, name: 'Mara Quell' });
  r = await call('av:update-places', { id, dismiss: true });
  assert(r.ok && !(await call('av:places', { id, preview: false })).pending, '"leave them" clears it without touching the places');
  r = await call('av:update-places', { id });
  assert(!r.ok && r.error === 'NOTHING', 'nothing ticked: a plain no');

  console.log('\n== 🩺 consistency check ==');
  let rules = checkLib.rules({ name: 'Ada', profile: { identity: { name: 'Ada', age: '34' }, identity_text: 'a little girl with blue eyes and black hair', appearance: { eyes: 'brown, warm', hair: 'black' }, voice: { never_words: ['mate'], phrases: ['cheers, mate'], samples: ['hello'] } }, renders: [{ id: 'r1', outfit: 'blonde hair in a bun' }] });
  const kinds = rules.map((x) => x.what).join(' | ');
  assert(/describes a child/.test(kinds) && /blue eyes, but Eyes says brown/.test(kinds) && /asks for blonde hair/.test(kinds) && /never use/.test(kinds), 'the app\'s rules: age vs a child, 🔒 eyes vs Eyes, a picture asking for other hair, a never-word in a phrase');
  const eyeFix = rules.find((x) => /Eyes says/.test(x.what)).fix;
  assert(eyeFix && eyeFix.path === 'appearance.eyes' && eyeFix.value === 'blue, warm', 'a colour fix keeps the rest of the words (brown, warm → blue, warm)');
  assert(checkLib.rules({ name: 'Bo', profile: { identity: { name: 'Bo', age: '40' }, identity_text: 'black hair, green eyes', appearance: { hair: 'black with grey streaks', eyes: 'green' } } }).length === 0, 'no false alarms on a consistent profile');
  g = await call('av:get', { id });
  await call('av:save', { id, profile: Object.assign({}, g.avatar.profile, { appearance: Object.assign({}, g.avatar.profile.appearance, { eyes: 'brown' }) }) });
  aiAnswer = () => JSON.stringify({ problems: [{ fields: ['identity.age', 'background'], what: 'She is 34 but the background says she fought in a war 40 years ago.', fix: { path: 'background', value: 'AI-FIX served in the coast guard' } }, { fields: ['nonsense.field'], what: '' }] });
  r = await call('av:consistency', { id, wait: true });
  const ai = r.problems.find((x) => x.kind === 'ai'), eyes = r.problems.find((x) => x.kind === 'rule' && /Eyes says/.test(x.what)), book = r.problems.find((x) => x.kind === 'book');
  assert(r.ok && r.by === 'claude' && ai && ai.fix.path === 'background' && eyes && book && /BOOK-HAIR/.test(book.what), 'one AI + the app\'s rules + the book\'s canon (where it differs); an empty / unknown item is dropped');
  r = await call('av:consistency-fix', { id, key: ai.key, action: 'fix' });
  g = await call('av:get', { id });
  assert(r.ok && g.avatar.profile.background === 'AI-FIX served in the coast guard' && g.avatar.sources.background === 'claude', 'fix: the AI\'s words go in only on the click, credited to that AI');
  r = await call('av:consistency-fix', { id, key: eyes.key, action: 'ignore' });
  r = await call('av:consistency', { id, ai: false });
  assert(r.ok && !r.problems.some((x) => x.key === eyes.key) && r.ignored === 1, 'ignored → not shown again (counted as ignored)');
  r = await call('av:consistency-fix', { id, key: book.key, action: 'fix' });
  g = await call('av:get', { id });
  assert(r.ok && /BOOK-HAIR/.test(g.avatar.profile.appearance.hair) && g.avatar.sources['appearance.hair'] === 'user', 'the book\'s words are the user\'s (it is their book)');
  hist = await call('av:history', { id });
  assert(hist.entries[0].changes.some((c) => c.path === 'appearance.hair') , 'a fix is in the history (it can be undone)');
  aiAnswer = () => 'no json here';
  r = await call('av:consistency', { id, wait: true });
  assert(r.ok && r.by === null && /no usable answer/.test(r.note), 'an AI without a usable answer: said plainly; the app\'s checks still ran');

  console.log('\n== 📚 library tools ==');
  const b = (await call('av:save', { name: 'Bram', profile: { identity: { name: 'Bram', role: 'a ferryman' } } })).avatar.id;
  const c = (await call('av:save', { name: 'Cleo', profile: { background: 'grew up in a circus' } })).avatar.id;
  r = await call('av:meta-set', { id: c, favorite: true, tags: 'circus, hero ,hero', collection: 'Book two' });
  assert(r.ok && r.favorite && JSON.stringify(r.tags) === '["circus","hero"]' && r.collection === 'Book two', 'meta: ⭐, tags (trimmed, no doubles), a collection');
  await call('av:meta-set', { id: b, tags: ['hero'] });
  r = await call('av:library', { sort: 'name' });
  assert(r.ok && r.ids.join() === [b, c, id].join() && r.tags.join() === 'circus,hero' && r.collections.join() === 'Book two' && r.favorites === 1, 'av:library: sorted by name, the tags and collections in use');
  r = await call('av:library', { q: 'circus' });
  assert(r.ids.join() === c, 'search finds a word in the profile');
  r = await call('av:library', { tag: 'hero', sort: 'favorites' });
  assert(r.ids.join() === [c, b].join() && r.avatars[0].favorite, 'filter by tag; favourites first');
  r = await call('av:library', { favorites: true });
  assert(r.ids.join() === c, 'only ⭐ favourites');
  r = await call('av:library', { collection: 'Book two' });
  assert(r.ids.join() === c, 'one collection');

  for (const [outfit, place, score] of [['red coat', 'harbour', 0.95], ['blue dress', 'market', 0.5], ['red coat', 'market', null]]) {
    const made = await call('av:render', { id: b, outfit, place, wait: true });
    const store = keepStore(); store.updateRender(b, made.render.id, { same: score == null ? { score: null, by: 'none', ok: null } : { score, ok: score >= 0.6, by: 'face' } });
  }
  r = await call('av:gallery', { id: b, outfit: 'red' });
  assert(r.ok && r.count === 2 && r.total === 3 && r.outfits.length === 2, 'gallery: filter by outfit');
  r = await call('av:gallery', { id: b, min_score: 60, sort: 'score' });
  assert(r.count === 1 && r.renders[0].same.score === 0.95, 'gallery: a minimum same-person score ("couldn\'t check" is not a score)');
  r = await call('av:gallery', { id: b, place: 'market', sort: 'oldest' });
  assert(r.count === 2 && r.renders[0].outfit === 'blue dress', 'gallery: by place, oldest first');
  r = await call('av:render-remove', { id: b, keep_best: 1 });
  g = await call('av:get', { id: b });
  assert(r.ok && r.removed.length === 1 && g.avatar.renders.length === 2 && g.avatar.renders.some((x) => x.same && x.same.score === 0.95) && g.avatar.renders.some((x) => x.same && x.same.score == null), 'keep the best: the worse scored one goes; one that couldn\'t be checked stays');
  assert(fs.existsSync(path.join(r.kept_in)) && fs.readdirSync(r.kept_in).length >= 1, 'removed pictures are kept in avatars/.removed (not deleted outright)');
  r = await call('av:render-remove', { id: b, render_ids: [g.avatar.renders[0].id] });
  assert(r.ok && (await call('av:get', { id: b })).avatar.renders.length === 1, 'delete one ticked picture');
  r = await call('av:render-remove', { id: b, render_ids: [] });
  assert(!r.ok && r.error === 'NOTHING', 'nothing ticked: a plain no');

  console.log('\n== 📦 back up & share ==');
  const s0 = keepStore();
  const own = png();
  await call('av:ref-set', { id, file: own, consent: true, view: 'front', main: true });
  locks.push({ id: 'lock-m', character: 'Mara Quell', prompt: 'P', seed: 5 });
  s0.setLook(id, { lock_id: 'lock-m', seed: 5 });
  // another part's data in the avatar folder (like 🎙 alive.json + alive/): it travels too
  const adir = s0.dir(id);
  fs.mkdirSync(path.join(adir, 'alive', 'voice'), { recursive: true });
  fs.writeFileSync(path.join(adir, 'alive', 'voice', 'sample.wav'), 'RIFFwav');
  fs.writeFileSync(path.join(adir, 'alive.json'), JSON.stringify({ voice: 'v1', sample: path.join(adir, 'alive', 'voice', 'sample.wav') }));
  fs.writeFileSync(path.join(adir, 'run.exe'), 'MZ');
  fs.writeFileSync(path.join(adir, 'alive.json.123.tmp'), 'x');
  r = await call('av:export', { id });
  assert(r.ok && r.count === 1 && r.pictures >= 2 && fs.existsSync(r.file) && /\.avatar$/.test(r.file) && r.file.startsWith(path.join(ROOT, '.backups')), 'export one: a .avatar file in avatars/.backups (refs + pictures)');
  const parts = shareLib.unzipBuffers(fs.readFileSync(r.file));
  const names = parts.map((x) => x.name);
  const aj = JSON.parse(parts.find((x) => x.name === 'avatars/0/avatar.json').data);
  assert(names.includes('manifest.json') && names.includes('avatars/0/lock.json') && names.includes('avatars/0/presets.json') && names.some((n) => /^avatars\/0\/refs\//.test(n)) && names.some((n) => /^avatars\/0\/renders\//.test(n)), 'inside: manifest, avatar.json, refs, renders, lock, presets');
  assert(aj.look.refs.every((x) => /^refs\//.test(x.path)) && aj.look.refs.some((x) => x.consent && x.own) && !aj.id && aj.used_in.length === 0 && !JSON.stringify(aj).includes(TMP), 'avatar.json: relative paths only, consent kept, no id, no places, no paths of this PC');
  const before = (await call('av:list')).avatars.length;
  const imp = await call('av:import', { file: r.file });
  const list = (await call('av:list')).avatars;
  const ni = imp.avatars && imp.avatars[0];
  const na = ni ? (await call('av:get', { id: ni.id })).avatar : null;
  assert(imp.ok && imp.count === 1 && list.length === before + 1 && ni.id !== id && na.name === 'Mara Quell (copy)', 'import as copy: a new id and " (copy)" on a name already taken');
  assert(na.look.refs.length === 1 && na.look.refs.every((x) => fs.existsSync(x.path) && x.path.startsWith(path.join(ROOT, ni.id))) && na.look.refs.some((x) => x.consent && x.own && x.main), 'its pictures are in the new avatar\'s folder; the consent flag came along');
  assert(na.profile.goals === g.avatar.profile.goals || na.profile.background === 'AI-FIX served in the coast guard', 'the profile came along');
  assert(na.sources.background === 'claude' && na.used_in.length === 0 && na.renders.length >= 1, 'who wrote each field came along; no places of the other PC');
  assert(na.look.lock_id && na.look.lock_id !== 'lock-m' && locks.find((l) => l.id === na.look.lock_id).character === 'Mara Quell (copy)' && locks.find((l) => l.id === 'lock-m').character === 'Mara Quell', 'the lock is a NEW lock with its own name; the old one is untouched');
  const ndir = s0.dir(ni.id);
  const alive = JSON.parse(fs.readFileSync(path.join(ndir, 'alive.json'), 'utf8'));
  assert(fs.readFileSync(path.join(ndir, 'alive', 'voice', 'sample.wav'), 'utf8') === 'RIFFwav' && alive.sample === path.join(ndir, 'alive', 'voice', 'sample.wav'), 'other parts\' files (alive.json, alive/…) travel; paths inside point to the new folder');
  assert(!fs.existsSync(path.join(ndir, 'run.exe')) && !fs.readdirSync(ndir).some((f) => /\.tmp$/.test(f)) && !names.includes('avatars/0/extra/history.json'), 'runnable, temporary files and the history stay behind');
  assert(names.includes('avatars/0/extra/keep.json') && JSON.parse(fs.readFileSync(path.join(ndir, 'keep.json'), 'utf8')).tags !== undefined, '⭐ / tags / collection travel (keep.json, nothing else of it)');
  g = await call('av:get', { id });
  assert(g.avatar.name === 'Mara Quell' && g.avatar.look.lock_id === 'lock-m', 'the original avatar is untouched');
  r = await call('av:export', { all: true, renders: 'none' });
  const pa = shareLib.unzipBuffers(fs.readFileSync(r.file));
  assert(r.ok && r.count === list.length && !pa.some((x) => /\/renders\//.test(x.name)), 'export all, without pictures');
  // hostile and broken files
  const evil = shareLib.zipBuffers([{ name: 'manifest.json', data: JSON.stringify({ format: shareLib.FORMAT, version: 1 }) }, { name: 'avatars/0/avatar.json', data: JSON.stringify({ name: 'Evil', profile: {}, look: { refs: [{ path: '../../../etc/x.png', view: 'front', main: true }, { path: 'refs/fake.png', view: 'side' }] } }) }, { name: '../../escape.png', data: PNG }, { name: 'avatars/0/refs/fake.png', data: 'not a png at all, just text' }]);
  const evilFile = path.join(TMP, 'evil.avatar'); fs.writeFileSync(evilFile, evil);
  r = await call('av:import', { file: evilFile });
  const ev = r.ok ? (await call('av:get', { id: r.avatars[0].id })).avatar : null;
  assert(r.ok && ev && ev.look.refs.length === 0 && !fs.existsSync(path.join(TMP, 'escape.png')) && !fs.existsSync(path.join(ROOT, '..', 'escape.png')), 'a hostile file: "../" paths ignored, a fake picture refused, nothing written outside');
  fs.writeFileSync(path.join(TMP, 'junk.avatar'), 'this is not a zip');
  r = await call('av:import', { file: path.join(TMP, 'junk.avatar') });
  assert(!r.ok && r.error === 'BAD_FILE', 'not a zip: a plain no');
  const other = path.join(TMP, 'other.avatar'); fs.writeFileSync(other, shareLib.zipBuffers([{ name: 'manifest.json', data: '{"format":"something-else"}' }]));
  r = await call('av:import', { file: other });
  assert(!r.ok && r.error === 'BAD_FILE', 'a zip that is not a .avatar: a plain no');
  r = await call('av:import', { file: path.join(TMP, 'nope.txt') });
  assert(!r.ok && r.error === 'BAD_FILE', 'not a .avatar file name: refused');
  assert(shareLib.crc32(Buffer.from('123456789')) === 0xcbf43926, 'crc32 is the standard one');

  console.log('\n== pure helpers ==');
  assert(JSON.stringify(keepLib.bookRef('p1/main/A01-mara')) === '{"pid":"p1","branch":"main","rid":"A01-mara"}' && keepLib.bookRef('p1/r1').rid === 'r1', 'book refs in both forms (pid/rid and pid/branch/rid)');
  assert(keepLib.identityWhy([{ path: 'appearance.clothing' }]).length === 0 && keepLib.identityWhy([{ path: 'look.main' }])[0] === 'face', 'clothes are not identity; the main face is');
  assert(keepLib.keepBest([{ id: 'a', same: { score: 0.2 } }, { id: 'b', same: { score: 0.8 } }, { id: 'c', same: { score: null } }], 1).join() === 'a', 'keepBest never picks an unchecked picture');

  console.log('\n== 📱 the phone list ==');
  const phone = require('../av-phone').createAvPhone({ has: (ch) => !!handlers[ch], call: (ch, p) => handlers[ch]({}, p), key: () => 'k' });
  const pv = await phone.view();
  assert(pv.ok && pv.avatars[0].favorite && pv.avatars[0].id === c && pv.avatars.filter((x) => x.favorite).length === 1, 'the phone lists ⭐ favourites first, marked');

  console.log('\n== logs carry no profile text ==');
  const all = logs.join('\n');
  assert(!/SECRET-LOCK|find her brother|AI-FIX|circus|BOOK-HAIR|Mara|Bram|Cleo/.test(all), 'no names, no profile words, no prompts in the logs');
  assert(/av-keep/.test(all), 'av-keep did log (codes and counts)');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);

  function keepStore() { return storeRef.store; }
})().catch((e) => { console.error(e); process.exit(1); });

