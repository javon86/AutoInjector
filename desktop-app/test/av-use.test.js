'use strict';
// test/av-use.test.js — 🧑‍🎨 Avatars, the "use" part (av-use.js), against fakes only:
//   * a fake Akọwe HTTP API (a real local HTTP server with a bearer key) that behaves like forge.py / review.py:
//     POST …/forge/characters makes a draft character, GET/PUT …/forge/characters/:rid (canon-backed fields refuse
//     with LOCKED_FACT, an old revision with 409), PUT …/art/:slot raw PNG/JPEG, GET/PUT …/review/characters/:rid
//     (the whole sheet / voice card replaced, version checked), the assets;
//   * toBook: a new character gets everything; an existing one keeps the author's text (only empty fields filled,
//     the rest comes back as diffs, applied only when ticked), preview writes nothing, the lock under the book's
//     name (a user's own lock of that name is never replaced unless ticked), conflicts and Akọwe off in plain words;
//   * fromBook: the book's character → an avatar draft (accepted text only, the pictures as references);
//   * toYouTubeHost against fake yt:host / yt:profile / yt:profile-image / yt:profile-save handlers;
//   * animate against a scripted video API; used_in, "identity changed → update these places?", the IPC handlers.
// Run: node test/av-use.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const U = require('../av-use');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-use-'));
const PNG = (n) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`fake png ${n}`)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fake jpeg')]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
function file(name, buf) { const f = path.join(TMP, name); fs.writeFileSync(f, buf); return f; }

// =====================================================================================================
// the fake Akọwe
// =====================================================================================================
const SECTIONS = {
  record: ['supplied_canon', 'name', 'role', 'identity', 'traits', 'appearance', 'background', 'goals', 'constraints'],
  appearance_detail: ['physique', 'face', 'eyes', 'hair', 'skin', 'markings', 'anatomy', 'clothing', 'accessories', 'posture', 'gait', 'presence'],
  inner_life: ['wants', 'fear'],
};
function fakeAkowe() {
  const TOKEN = 'secret-key';
  const st = { chars: {}, sheets: {}, assets: {}, n: 0, log: [], off: false };
  const blank = (rid, name) => {
    const fields = {};
    for (const [s, keys] of Object.entries(SECTIONS)) for (const k of keys) fields[k] = { key: k, section: s, text: '', status: 'supplied', protected: false };
    fields.name.text = name;
    return { record_id: rid, name, code: `CH-00${++st.n}`, revision: 1, fields, canon: {}, art: { portrait: null, views: {}, sheet: null, clip: null } };
  };
  const view = (c) => {
    const sections = Object.entries(SECTIONS).map(([s, keys]) => ({ key: s, fields: keys.map((k) => {
      const f = Object.assign({}, c.fields[k]);
      if (c.canon[k]) Object.assign(f, { text: c.canon[k], readonly: true, protected: true, source: 'canon' });
      return f;
    }) }));
    return { record_id: c.record_id, kind: 'character', name: c.name, code: c.code, revision: c.revision, sections, art: c.art };
  };
  // the book has Mara already: canon identity, the author's hair, a proposal for the eyes, a sheet + voice card
  const mara = blank('A01-mara', 'Mara');
  mara.canon.identity = 'age 31, she/her, a lighthouse keeper from Ness';
  mara.fields.hair.text = 'short grey hair, always tied back';
  mara.fields.eyes = Object.assign(mara.fields.eyes, { text: 'green eyes (the AI guessed)', status: 'proposed' });
  mara.fields.supplied_canon.text = 'A tall woman with a scar over her left brow.';
  mara.fields.traits.text = 'stubborn, kind';
  st.chars['A01-mara'] = mara;
  st.sheets['A01-mara'] = { record_id: 'A01-mara', version: 3, sheet: { wants: 'to keep the light burning', needs: '', relationships: [{ with: 'Tobi', tension: 'old debt', history: '' }] }, voice: { rhythm: 'short, dry sentences', phrases: ['Mind the tide.'] } };
  st.assets['/api/projects/p1/branches/main/assets/I01-mara/1'] = { mime: 'image/png', buf: PNG('mara-portrait') };
  mara.art.portrait = { asset_id: 'I01-mara', version: 1, mime: 'image/png', seed: 4001, url: '/api/projects/p1/branches/main/assets/I01-mara/1' };
  st.assets['/api/projects/p1/branches/main/assets/I01-mara-side/1'] = { mime: 'image/jpeg', buf: JPG };
  mara.art.views.side = { asset_id: 'I01-mara-side', version: 1, mime: 'image/jpeg', url: '/api/projects/p1/branches/main/assets/I01-mara-side/1' };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const u = new URL(req.url, 'http://x');
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const errOut = (code, c, message) => send(code, { error: { code: c, message } });
      st.log.push(`${req.method} ${u.pathname}`);
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return errOut(401, 'UNAUTHORIZED', 'key');
      let body = null;
      if (/json/.test(String(req.headers['content-type'] || ''))) { try { body = JSON.parse(raw.toString('utf8')); } catch (_) { return errOut(400, 'BAD_JSON', 'json'); } }
      const p = u.pathname;
      if (req.method === 'GET' && p === '/api/projects') return send(200, [{ project_id: 'p1', name: 'The Salt Keeper' }]);
      if (st.assets[p] && req.method === 'GET') { res.writeHead(200, { 'Content-Type': st.assets[p].mime }); return res.end(st.assets[p].buf); }
      const m = /^\/api\/projects\/p1\/branches\/main\/(forge\/characters|review\/characters)(?:\/([^/]+))?(?:\/art\/([a-z_]+))?$/.exec(p);
      if (!m) return errOut(404, 'NOT_FOUND', 'no such endpoint');
      const [, kind, rid, slot] = m;
      if (kind === 'forge/characters' && !rid) {
        if (req.method === 'GET') return send(200, { characters: Object.values(st.chars).map((c) => ({ record_id: c.record_id, name: c.name, code: c.code, has_portrait: !!c.art.portrait })) });
        if (req.method === 'POST') {
          const ex = Object.values(st.chars).find((c) => c.name.toLowerCase() === String(body.name).toLowerCase());
          if (ex) return send(200, { ok: true, created: false, record_id: ex.record_id, dossier: view(ex) });
          const id = `A01-${String(body.name).toLowerCase()}`;
          const c = blank(id, body.name);
          if (body.role) c.fields.role.text = body.role;
          if (body.about) c.fields.supplied_canon.text = body.about;
          st.chars[id] = c;
          return send(201, { ok: true, created: true, record_id: id, dossier: view(c) });
        }
      }
      const c = st.chars[rid];
      if (!c) return errOut(404, 'NOT_FOUND', 'this character does not exist in this book');
      if (kind === 'forge/characters' && slot && req.method === 'PUT') {
        const mime = String(req.headers['content-type']);
        if (!['image/png', 'image/jpeg'].includes(mime)) return errOut(400, 'INVALID_INPUT', 'png or jpeg');
        const key = `/api/projects/p1/branches/main/assets/I01-${rid}-${slot}/1`;
        st.assets[key] = { mime, buf: raw };
        const a = { asset_id: `I01-${rid}-${slot}`, version: 1, mime, source: 'upload', url: key };
        if (slot === 'portrait' || slot === 'sheet') c.art[slot] = a; else c.art.views[slot] = a;
        return send(200, { ok: true, slot, art: a, message: 'kept' });
      }
      if (kind === 'forge/characters') {
        if (req.method === 'GET') return send(200, view(c));
        if (req.method === 'PUT') {
          if (body.revision != null && body.revision !== c.revision) return errOut(409, 'VERSION_CONFLICT', 'newer');
          for (const sec of Object.values(body.sections || {})) for (const [k, v] of Object.entries(sec)) { if (c.canon[k]) return errOut(400, 'LOCKED_FACT', 'canon'); }
          for (const sec of Object.values(body.sections || {})) for (const [k, v] of Object.entries(sec)) Object.assign(c.fields[k], { text: v.text, status: 'supplied' });
          c.revision++;
          return send(200, view(c));
        }
      }
      if (kind === 'review/characters') {
        const e = st.sheets[rid] || null;
        if (req.method === 'GET') return send(200, { record_id: rid, entry: e });
        if (req.method === 'PUT') {
          if (body.version != null && body.version !== ((e && e.version) || 0)) return errOut(409, 'VERSION_CONFLICT', 'newer sheet');
          const next = { record_id: rid, version: ((e && e.version) || 0) + 1, sheet: body.sheet !== undefined ? body.sheet : (e && e.sheet) || {}, voice: body.voice !== undefined ? body.voice : (e && e.voice) || {} };
          st.sheets[rid] = next;
          return send(200, { ok: true, entry: next });
        }
      }
      return errOut(404, 'NOT_FOUND', 'no such endpoint');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ st, server, api: { base: `http://127.0.0.1:${server.address().port}`, token: TOKEN } })));
}

// a fake 🎨 library (sd-library's getLock / saveLock / listLocks rules)
function fakeLibrary(locks) {
  const db = locks.map((l) => Object.assign({}, l));
  let n = 0;
  return {
    db,
    getLock(k) { const s = String(k || '').toLowerCase(); return db.find((l) => l.id === k) || db.find((l) => String(l.character).toLowerCase() === s) || null; },
    saveLock(l) { const id = l.id && db.some((x) => x.id === l.id) ? l.id : `lock-new-${++n}`; const clean = Object.assign({}, l, { id }); const i = db.findIndex((x) => x.id === id); if (i >= 0) db[i] = clean; else db.push(clean); return { ok: true, lock: clean }; },
    listLocks() { return { ok: true, locks: db.slice() }; },
  };
}

function avatar(name, extra) {
  const refs = [
    { path: file(`${name}-front.png`, PNG(`${name}-front`)), view: 'front', main: true },
    { path: file(`${name}-3q.png`, PNG(`${name}-3q`)), view: 'three_quarter', main: false },
    { path: file(`${name}-side.jpg`, JPG), view: 'side', main: false },
  ];
  return Object.assign({
    id: `av-${name.toLowerCase()}`, name, created_at: '2026-12-01T00:00:00Z',
    profile: {
      identity: { name, age: '31', pronouns: 'she/her', role: 'the keeper of the north light', origin: 'Ness' },
      appearance: { hair: 'long red hair in a braid', eyes: 'grey eyes', face: 'a narrow face with freckles', physique: 'tall and lean' },
      traits: ['patient', 'dry humour'], background: 'Grew up on the cliffs.', goals: 'Find her brother.',
      sheet: { wants: 'to be left alone', fear: 'deep water', must_show: ['her scar'] }, voice: { rhythm: 'long, careful sentences', register: 'plain', phrases: ['Steady now.'] },
      identity_text: 'Tall, freckled, a thin scar over the left brow, red hair.', changeable_text: 'clothes, hair style',
    },
    sources: {}, look: { lock_id: `lock-${name.toLowerCase()}`, refs, seed: 1234, method: 'ipadapter-faceid', checkpoint: 'dreamshaper_8' },
    wardrobe: [], poses: [], places: [],
    renders: [{ id: 'r1', path: file(`${name}-r1.png`, PNG(`${name}-r1`)), at: '2026-12-02', outfit: 'rain coat', same: { score: 0.91, by: 'arcface', ok: true } }],
    used_in: [],
  }, extra || {});
}

async function main() {
  const ak = await fakeAkowe();
  const lib = fakeLibrary([{ id: 'lock-ada', character: 'Ada', prompt: 'ada woman', triggerWords: ['adaface'], loras: [{ name: 'ada_face', weight: 0.8 }], seed: 1234 }, { id: 'lock-mara', character: 'Mara (avatar)', prompt: 'mara woman', seed: 77 }]);

  console.log('\n== 📖 toBook: a new character gets everything ==');
  const ada = avatar('Ada');
  let r = await U.toBook(ada, { pid: 'p1', akoweApi: ak.api, library: lib, bookTitle: 'The Salt Keeper' });
  const c = ak.st.chars['A01-ada'];
  assert(r.ok && r.created && r.rid === 'A01-ada' && c, `a new A01 character is made through POST …/forge/characters (${r.message})`);
  assert(c.fields.role.text === 'the keeper of the north light' && c.fields.supplied_canon.text.startsWith('Tall, freckled'), 'its role and the avatar\'s fixed look (as the supplied canon) are the author\'s words');
  assert(c.fields.identity.text === 'age 31, she/her, Ness' && c.fields.traits.text === 'patient, dry humour' && c.fields.background.text === 'Grew up on the cliffs.' && c.fields.goals.text === 'Find her brother.', 'the record: identity, traits, background, goals');
  assert(c.fields.hair.text === 'long red hair in a braid' && c.fields.eyes.text === 'grey eyes' && c.fields.physique.text === 'tall and lean', 'the dossier\'s detailed appearance');
  const sh = ak.st.sheets['A01-ada'];
  assert(sh && sh.sheet.wants === 'to be left alone' && sh.sheet.fear === 'deep water' && sh.sheet.must_show[0] === 'her scar' && sh.voice.rhythm === 'long, careful sentences' && sh.voice.phrases[0] === 'Steady now.', 'the character sheet and the voice card');
  assert(c.art.portrait && c.art.views.front && c.art.views.three_quarter_front && c.art.views.side && ak.st.assets[c.art.views.side.url].mime === 'image/jpeg' && ak.st.assets[c.art.portrait.url].buf.equals(PNG('Ada-front')), 'the main reference → the portrait, the reference views → the plate (raw PNG / JPEG PUTs)');
  assert(r.lock && r.lock.character === 'Ada' && lib.db.length === 2, 'the avatar\'s lock already carries the book\'s name — nothing to copy');
  assert(r.used_in && r.used_in.kind === 'book' && r.used_in.ref === 'p1/main/A01-ada' && /Salt Keeper — Ada/.test(r.used_in.label), 'used_in names the book and the character');
  assert(!r.diffs.length && r.done.length >= 18, `nothing to ask (${r.done.length} parts filled)`);

  console.log('\n== 📖 toBook: an existing character keeps the author\'s text ==');
  const mara = avatar('Mara');
  const before = ak.st.log.length;
  r = await U.toBook(mara, { pid: 'p1', akoweApi: ak.api, library: lib, preview: true });
  assert(r.ok && r.preview && r.rid === 'A01-mara' && !r.created, 'preview finds the book\'s Mara by name');
  assert(!ak.st.log.slice(before).some((x) => /^(PUT|POST)/.test(x)), 'preview writes nothing');
  const item = (k) => r.items.find((x) => x.key === k) || {};
  assert(item('record:identity').action === 'fixed' && item('appearance:hair').action === 'diff' && item('appearance:eyes').action === 'diff' && item('appearance:face').action === 'fill' && item('sheet:wants').action === 'diff' && item('sheet:fear').action === 'fill' && item('voice:rhythm').action === 'diff', 'canon is fixed, the author\'s hair / wants / rhythm are diffs, empty face / fear are fills');
  assert(item('art:portrait').action === 'diff' && item('art:side').action === 'diff' && item('art:front').action === 'fill', 'pictures: the book\'s own portrait and side view are diffs, the empty front view a fill');
  assert(item('lock').action === 'fill', 'no lock named “Mara” yet: a copy of the avatar\'s lock under the book\'s name is a fill');
  r = await U.toBook(mara, { pid: 'p1', akoweApi: ak.api, library: lib });
  const m = ak.st.chars['A01-mara'];
  assert(r.ok && m.fields.hair.text === 'short grey hair, always tied back' && m.fields.face.text === 'a narrow face with freckles' && m.fields.supplied_canon.text === 'A tall woman with a scar over her left brow.', 'the author\'s hair and supplied canon are kept; the empty face is filled');
  assert(m.fields.eyes.text === 'green eyes (the AI guessed)', 'a field with an AI proposal is not the avatar\'s to overwrite either (a diff)');
  assert(ak.st.sheets['A01-mara'].sheet.wants === 'to keep the light burning' && ak.st.sheets['A01-mara'].sheet.fear === 'deep water' && ak.st.sheets['A01-mara'].sheet.relationships[0].with === 'Tobi' && ak.st.sheets['A01-mara'].version === 4, 'the sheet: the author\'s wants and relationships kept, fear added (one versioned save)');
  assert(ak.st.sheets['A01-mara'].voice.rhythm === 'short, dry sentences' && ak.st.sheets['A01-mara'].voice.register === 'plain', 'the voice card: the author\'s rhythm kept, the register added');
  assert(ak.st.assets[m.art.portrait.url].buf.equals(PNG('mara-portrait')) && m.art.views.front, 'the book\'s portrait is kept, the empty front view is filled');
  const copy = lib.getLock('Mara');
  assert(copy && copy.id !== 'lock-mara' && copy.prompt === 'mara woman' && copy.seed === 77 && /avatar “Mara”/.test(copy.notes) && r.used_in.lock === copy.id, 'the book\'s pictures keep the face: a lock named “Mara” (the avatar\'s look) for Akọwe\'s characterLock');
  assert(r.diffs.map((d) => d.key).sort().join(',') === ['record:traits', 'record:supplied_canon', 'appearance:eyes', 'appearance:hair', 'art:portrait', 'art:side', 'sheet:wants', 'voice:rhythm', 'voice:phrases'].sort().join(','), `the rest comes back as diffs to tick (${r.diffs.map((d) => d.key).join(', ')})`);
  assert(r.diffs.every((d) => d.book && d.avatar && d.label && !/_/.test(d.label)), 'each diff has the book\'s text, the avatar\'s text and a plain label');
  r = await U.toBook(mara, { pid: 'p1', akoweApi: ak.api, library: lib, apply: ['appearance:hair', 'sheet:wants', 'art:portrait'] });
  assert(r.ok && m.fields.hair.text === 'long red hair in a braid' && ak.st.sheets['A01-mara'].sheet.wants === 'to be left alone' && ak.st.assets[m.art.portrait.url].buf.equals(PNG('Mara-front')), 'ticked: the hair, the wants and the portrait change');
  assert(m.fields.eyes.text === 'green eyes (the AI guessed)' && ak.st.sheets['A01-mara'].voice.rhythm === 'short, dry sentences', 'not ticked: unchanged');
  assert(!r.diffs.some((d) => d.key === 'appearance:hair') && r.diffs.some((d) => d.key === 'appearance:eyes'), 'the diffs left are the ones not ticked');
  const n = lib.db.length;
  await U.toBook(Object.assign({}, mara, { used_in: [r.used_in] }), { pid: 'p1', akoweApi: ak.api, library: lib });
  assert(lib.db.length === n, 'sending again re-uses the same copy of the lock (it is ours: updated, not doubled)');

  console.log('\n== 📖 a user\'s own lock of that name is never replaced unless ticked ==');
  const lib2 = fakeLibrary([{ id: 'lock-ada2', character: 'Ada (avatar)', prompt: 'ada v2' }, { id: 'lock-user', character: 'Ada', prompt: 'the user\'s own Ada', notes: 'mine' }]);
  const ada2 = avatar('Ada', { look: Object.assign({}, ada.look, { lock_id: 'lock-ada2' }) });
  r = await U.toBook(ada2, { pid: 'p1', akoweApi: ak.api, library: lib2 });
  assert(r.ok && lib2.getLock('lock-user').prompt === 'the user\'s own Ada' && r.diffs.some((d) => d.key === 'lock'), 'the user\'s lock named “Ada” stays; the lock is a diff');
  r = await U.toBook(ada2, { pid: 'p1', akoweApi: ak.api, library: lib2, apply: ['lock'] });
  assert(r.ok && lib2.getLock('lock-user').prompt === 'ada v2' && lib2.getLock('lock-user').character === 'Ada' && lib2.db.length === 2, 'ticked: that lock now carries the avatar\'s look (same id, same name)');

  console.log('\n== 📖 problems in plain words ==');
  const mara2 = avatar('Mara');
  mara2.profile.appearance.skin = 'pale';
  const realPut = ak.st.chars['A01-mara'];
  const save = realPut.revision; realPut.revision = 99; // the author saved meanwhile → the fake answers 409 to our older revision
  const apiOld = { api: async (method, p, body) => { const res = await U.akoweHttp(ak.api).api(method, p, body); if (method === 'GET' && /forge\/characters\/A01-mara/.test(p) && res.json) res.json.revision = 5; return res; }, raw: U.akoweHttp(ak.api).raw };
  r = await U.toBook(mara2, { pid: 'p1', akoweApi: apiOld, library: lib });
  realPut.revision = save;
  assert(!r.ok && r.error === 'VERSION_CONFLICT' && /changed while/.test(r.message), 'the book changed meanwhile → nothing overwritten, a plain message');
  r = await U.toBook(mara2, { pid: 'p1', akoweApi: { base: 'http://127.0.0.1:1', token: 'x' }, library: lib });
  assert(!r.ok && r.error === 'AKOWE_OFF' && /Akọwe is not running/.test(r.message), 'Akọwe off → "open the 📖 Akọwe tab"');
  r = await U.toBook(mara2, { pid: 'p1', akoweApi: { base: 'http://example.com', token: 'x' } });
  assert(!r.ok && r.error === 'AKOWE_OFF', 'the key is only ever sent to this computer');
  r = await U.toBook(mara2, { akoweApi: ak.api });
  assert(!r.ok && r.error === 'NO_BOOK', 'no book → "Pick a book first."');
  const webp = avatar('Wen'); webp.look.refs = [{ path: file('wen.webp', WEBP), view: 'front', main: true }];
  r = await U.toBook(webp, { pid: 'p1', akoweApi: ak.api, library: lib });
  assert(r.ok && r.warnings.some((w) => /WebP/.test(w)) && !ak.st.chars['A01-wen'].art.portrait, 'a WebP reference is not sent (Akọwe takes PNG / JPEG) — said in plain words');
  assert(r.warnings.some((w) => /no character lock/.test(w)), 'an avatar without a lock: said, the rest still goes');

  console.log('\n== 🔌 the way av-main calls it: (avatar, {pid, akoweApi: main.js\'s api function}, useDeps()) ==');
  const jsonOnly = (m, p2, b, t) => U.akoweHttp(ak.api).api(m, p2, b, t); // main.js akoweApi: JSON only, no picture upload
  r = await U.toBook(avatar('Ines'), { pid: 'p1', branch: 'main', akoweApi: jsonOnly }, { library: lib, log: () => {} });
  assert(r.ok && r.created && r.label && /Ines/.test(r.label), 'toBook(av, opts, deps): deps merged, a label for used_in');
  assert(r.warnings.some((w) => /Pictures cannot be sent/.test(w)) && !ak.st.chars['A01-ines'].art.portrait, 'a JSON-only api: the words go, the pictures are said to be missing');
  r = await U.toBook(avatar('Jun'), { pid: 'p1', akoweApi: jsonOnly }, { library: lib, akoweConn: ak.api });
  assert(r.ok && ak.st.chars['A01-jun'].art.portrait, 'with akoweConn the pictures go too');
  r = await U.toYouTubeHost(avatar('Ines'), { channel_id: 'ch-9' }, { yt: { call: async () => ({ ok: true }) } });
  assert(r.ok && r.label, 'toYouTubeHost(av, opts, deps): yt from deps, a label');

  console.log('\n== 📖 fromBook ==');
  let books = await U.listBooks({ akoweApi: ak.api });
  assert(books.ok && books.books[0].pid === 'p1' && books.books[0].title === 'The Salt Keeper', 'the books for the picker');
  let cs = await U.listBookCharacters({ pid: 'p1', akoweApi: ak.api });
  assert(cs.ok && cs.characters.some((x) => x.name === 'Mara' && x.has_portrait), 'a book\'s characters for the picker');
  // a fresh Mara (the earlier sends changed her): reset the parts we read
  ak.st.chars['A01-mara'].fields.eyes = { key: 'eyes', section: 'appearance_detail', text: 'green eyes (the AI guessed)', status: 'proposed' };
  r = await U.fromBook({ pid: 'p1', rid: 'A01-mara', akoweApi: ak.api, dir: path.join(TMP, 'from'), bookTitle: 'The Salt Keeper' });
  const a = r.avatar || {};
  const pr = a.profile || {};
  assert(r.ok && a.name === 'Mara' && pr.identity.age === '31' && pr.identity.pronouns === 'she/her' && /lighthouse keeper from Ness/.test(pr.identity.origin), `the identity, read from the canon (${JSON.stringify(pr.identity)})`);
  assert(pr.appearance.hair === 'long red hair in a braid' && !pr.appearance.eyes && pr.traits.join('|') === 'stubborn|kind' && pr.identity_text === 'A tall woman with a scar over her left brow.', 'accepted text only (the AI\'s proposed eyes are left out); traits; the supplied canon is the fixed look');
  assert(pr.sheet.wants === 'to be left alone' && pr.sheet.relationships[0].with === 'Tobi' && pr.voice.rhythm === 'short, dry sentences' && pr.voice.phrases[0] === 'Mind the tide.', 'the sheet and the voice card');
  assert(a.sources['appearance.hair'] === 'user' && a.sources['sheet.wants'] === 'user' && !a.sources['appearance.eyes'], 'the book\'s words count as the user\'s own (an AI never overwrites them)');
  assert(a.look.refs.length === 4 && a.look.refs.filter((x) => x.main).length === 1 && fs.readFileSync(a.look.refs[0].path).equals(PNG('Mara-front')) && a.look.refs.some((x) => x.view === 'side' && /\.jpg$/.test(x.path)), 'the portrait and views come over as references (one main)');
  assert(a.used_in[0].kind === 'book' && a.used_in[0].ref === 'p1/main/A01-mara', 'the draft remembers where it came from');
  r = await U.fromBook({ pid: 'p1', rid: 'A01-nobody', akoweApi: ak.api });
  assert(!r.ok && r.error === 'NOT_FOUND', 'a character that is gone → plain words');

  console.log('\n== 📺 toYouTubeHost ==');
  const channels = { 'ch-1': { name: 'Night Tales', host: { enabled: false, name: '', look: '', character_lock: '', seed: -1, reference: '' }, profile: { host: { who: '', personality: 'cheerful', catchphrases: [] } }, images: [] },
    'ch-2': { name: 'Sea Facts', host: { enabled: true, name: 'Captain Ola', look: 'an old sailor with a white beard', character_lock: 'Ola', seed: 9, reference: '/x/ref.png' }, profile: { host: { who: 'a sailor' } }, images: [] } };
  const calls = [];
  const yt = { call: async (ch, p) => {
    calls.push(ch);
    const c = channels[p.channel_id]; if (!c) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    if (ch === 'yt:host') { if (p.host) { Object.assign(c.host, p.host); return { ok: true, host: c.host, channel: { name: c.name } }; } return { ok: true, host: c.host }; }
    if (ch === 'yt:profile') return { ok: true, profile: c.profile };
    if (ch === 'yt:profile-save') { Object.assign(c.profile.host, p.profile.host); return { ok: true }; }
    if (ch === 'yt:profile-image') { if (!fs.existsSync(p.add.from)) return { ok: false }; c.images.push(p.add); c.host.reference = `/ch/${p.channel_id}/host/reference.png`; return { ok: true }; }
    return { ok: false };
  } };
  const lib3 = fakeLibrary([{ id: 'lock-ada', character: 'Ada', prompt: 'ada' }]);
  r = await U.toYouTubeHost(ada, { channel_id: 'ch-1', yt, library: lib3 });
  const h1 = channels['ch-1'].host;
  assert(r.ok && h1.enabled && h1.name === 'Ada' && h1.character_lock === 'Ada' && h1.seed === 1234 && /freckled/.test(h1.look) && h1.look.length <= 600, 'an empty host: name, look, lock, seed from the avatar, and switched on');
  assert(channels['ch-1'].images[0].main === true && channels['ch-1'].images[0].from === ada.look.refs[0].path && h1.reference, 'the main reference picture becomes the host\'s ⭐ main picture (yt:profile-image)');
  assert(channels['ch-1'].profile.host.personality === 'cheerful' && /Tall, freckled/.test(channels['ch-1'].profile.host.who) && channels['ch-1'].profile.host.catchphrases[0] === 'Steady now.', 'the 🪪 profile: the user\'s personality kept, who / catchphrases filled');
  assert(r.used_in.kind === 'youtube' && r.used_in.ref === 'ch-1' && /Night Tales/.test(r.used_in.label), 'used_in names the channel');
  r = await U.toYouTubeHost(ada, { channel_id: 'ch-2', yt, library: lib3 });
  const h2 = channels['ch-2'].host;
  assert(r.ok && h2.name === 'Captain Ola' && h2.look === 'an old sailor with a white beard' && h2.character_lock === 'Ola' && h2.seed === 9 && !channels['ch-2'].images.length, 'a channel with its own host: nothing overwritten');
  assert(['host:name', 'host:look', 'host:character_lock', 'host:seed', 'host:reference', 'profile:who'].every((k) => r.diffs.some((d) => d.key === k)), 'the differences come back to tick');
  r = await U.toYouTubeHost(ada, { channel_id: 'ch-2', yt, library: lib3, apply: ['host:look', 'host:character_lock', 'host:reference'] });
  assert(r.ok && h2.name === 'Captain Ola' && /freckled/.test(h2.look) && h2.character_lock === 'Ada' && channels['ch-2'].images.length === 1, 'ticked parts change, the rest stays');
  r = await U.toYouTubeHost(ada, { channel_id: 'ch-9', yt });
  assert(!r.ok && r.error === 'NO_CHANNEL', 'an unknown channel → plain words');
  r = await U.toYouTubeHost(ada, { channel_id: 'ch-1' });
  assert(!r.ok && r.error === 'NO_YOUTUBE', 'no YouTube in this build → plain words');

  console.log('\n== 🎬 animate ==');
  const asked = [];
  const video = { video: { animate: async (p) => { asked.push(p); if (asked.length === 2) return { ok: false, error: 'NO_LOCK', message: 'no lock' }; return { ok: true, path: '/videos/clip.mp4', seed: p.seed }; } } };
  r = await U.animate(ada, 'r1', { seconds: 4, prompt: 'she turns and smiles' }, { video, library: lib3 });
  assert(r.ok && r.path === '/videos/clip.mp4' && asked[0].image === ada.renders[0].path && asked[0].characterLock === 'lock-ada' && asked[0].seed === 1234 && asked[0].seconds === 4 && asked[0].purpose === 'clip' && asked[0].prompt === 'she turns and smiles', 'video.animate from the render with the avatar\'s lock and seed');
  assert(r.used_in.kind === 'video' && r.used_in.ref === '/videos/clip.mp4', 'the clip is noted in used_in');
  r = await U.animate(ada, 'r1', {}, { video, library: lib3 });
  assert(r.ok && asked.length === 3 && !asked[2].characterLock && asked[2].seconds === 4 && /subtle natural motion/.test(asked[2].prompt), 'a lock the video module does not know → once more without it (default 4 s, a gentle default motion)');
  r = await U.animate(ada, 'nope', {}, { video });
  assert(!r.ok && r.error === 'NO_RENDER', 'a picture that is gone → plain words');
  r = await U.animate(ada, 'r1', {}, {});
  assert(!r.ok && r.error === 'NO_VIDEO' && /🎬 Video/.test(r.message), 'no video module → "set up 🎬 Video first"');

  console.log('\n== used_in · identity changed → update these places ==');
  let used = U.markUsed(ada, { kind: 'book', ref: 'p1/main/A01-ada', label: 'The Salt Keeper — Ada' });
  used = U.markUsed({ used_in: used }, { kind: 'book', ref: 'p1/main/A01-ada', label: 'The Salt Keeper — Ada (again)' });
  used = U.markUsed({ used_in: used }, { kind: 'youtube', ref: 'ch-1', label: 'Night Tales — host' });
  used = U.markUsed({ used_in: used }, { kind: 'video', ref: '/videos/clip.mp4', label: 'Ada — 4 s clip' });
  assert(used.length === 3 && used.filter((u) => u.kind === 'book').length === 1 && used.find((u) => u.kind === 'book').label.includes('again'), 'markUsed: one entry per place (refreshed, not doubled)');
  assert(U.forgetUsed({ used_in: used }, 'youtube', 'ch-1').length === 2, 'forgetUsed');
  const ada3 = JSON.parse(JSON.stringify(ada)); ada3.profile.appearance.hair = 'short black hair';
  let ch = U.identityChanged(ada, ada3);
  assert(ch.changed && ch.why.includes('appearance'), 'a new hair description is an identity change');
  const ada4 = JSON.parse(JSON.stringify(ada)); ada4.profile.goals = 'something else'; ada4.wardrobe = [{ id: 'w1', name: 'coat', text: 'a coat' }];
  assert(!U.identityChanged(ada, ada4).changed, 'goals and wardrobe are not');
  const ada5 = JSON.parse(JSON.stringify(ada)); ada5.look.refs[0].main = false; ada5.look.refs[1].main = true;
  assert(U.identityChanged(ada, ada5).why.includes('reference'), 'another main reference is');
  const places = U.placesToUpdate(Object.assign({}, ada, { used_in: used }));
  assert(places.length === 3 && places[0].channel === 'av:use-book' && places[0].payload.pid === 'p1' && places[0].payload.rid === 'A01-ada' && places.find((p) => p.kind === 'youtube').payload.channel_id === 'ch-1' && places.find((p) => p.kind === 'video').channel === null, 'each place with the av:* call that updates it (a made clip: make it again)');
  assert(places.every((p) => p.words && !/\bav-|lock-|A01-/.test(p.words)), 'in plain words');

  console.log('\n== the IPC handlers for av-main.js ==');
  const store = { [ada.id]: JSON.parse(JSON.stringify(ada)) };
  const H = U.ipcHandlers({ get: (id) => store[id] || null, save: (a2) => { store[a2.id] = a2; return a2; }, akowe: () => ak.api, yt, library: () => lib3, video: () => video, tmpDir: () => path.join(TMP, 'ipc') });
  assert(['av:use-book', 'av:from-book', 'av:use-youtube', 'av:animate'].every((k) => typeof H[k] === 'function'), 'av:use-book · av:from-book · av:use-youtube · av:animate');
  r = await H['av:use-book']({ id: ada.id, pid: 'p1', book_title: 'The Salt Keeper' });
  assert(r.ok && store[ada.id].used_in.some((u) => u.kind === 'book' && u.ref === 'p1/main/A01-ada'), 'av:use-book updates the book and remembers it in used_in');
  r = await H['av:use-book']({ id: ada.id, pid: 'p1', preview: true });
  assert(r.ok && r.preview && store[ada.id].used_in.length === 1, 'a preview is not remembered');
  r = await H['av:use-youtube']({ id: ada.id, channel_id: 'ch-1' });
  assert(r.ok && store[ada.id].used_in.length === 2, 'av:use-youtube');
  r = await H['av:animate']({ id: ada.id, render_id: 'r1' });
  assert(r.ok && store[ada.id].used_in.some((u) => u.kind === 'video'), 'av:animate');
  r = await H['av:from-book']({});
  assert(r.ok && r.books.length === 1, 'av:from-book {} → the books');
  r = await H['av:from-book']({ pid: 'p1' });
  assert(r.ok && r.characters.length >= 3, 'av:from-book {pid} → the characters');
  r = await H['av:from-book']({ pid: 'p1', rid: 'A01-mara' });
  assert(r.ok && r.avatar.name === 'Mara' && r.avatar.look.refs.every((x) => x.path.startsWith(path.join(TMP, 'ipc'))), 'av:from-book {pid, rid} → a draft, pictures in the given folder');
  r = await H['av:use-book']({ id: 'av-none', pid: 'p1' });
  assert(!r.ok && r.error === 'NO_AVATAR', 'an unknown avatar → plain words');

  ak.server.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
