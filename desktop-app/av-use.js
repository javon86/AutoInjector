'use strict';
/*
 * av-use.js — 🧑‍🎨 Avatars: use an avatar elsewhere (the "use" part of the Avatars tab; AVATARS.md → "Use").
 *
 *   toBook(avatar, {pid, branch, akoweApi, …})      📖 put the avatar into an Akọwe book as a character, through Akọwe's
 *                                                    own HTTP API: a new character (POST …/forge/characters makes the
 *                                                    A01 canon record + its dossier), the record fields (role,
 *                                                    identity, traits, appearance, background, goals), the character
 *                                                    sheet + voice card (PUT …/review/characters/:rid), the Forge
 *                                                    dossier's detailed appearance (PUT …/forge/characters/:rid) and
 *                                                    the portrait / view art (PUT …/forge/characters/:rid/art/:slot,
 *                                                    raw PNG/JPEG). Akọwe asks AutoInjector for a character's pictures
 *                                                    with characterLock = the character's name, so the avatar's 🎨
 *                                                    character lock is kept under that name too (same face).
 *                                                    NEVER overwrites the author's text: empty fields are filled, the
 *                                                    rest comes back as `diffs`; a second call with `apply: [keys]`
 *                                                    writes only the ones the user ticked. `preview: true` writes
 *                                                    nothing at all.
 *   fromBook({pid, branch, rid, akoweApi, dir})     a book's character → an avatar draft (record + sheet + voice +
 *                                                    dossier appearance + its pictures as references).
 *   listBooks / listBookCharacters                   for the pickers.
 *   toYouTubeHost(avatar, {channel_id, yt, …})       📺 the channel's recurring host gets the avatar's look, lock,
 *                                                    seed and main reference picture (the yt:host / yt:profile-image /
 *                                                    yt:profile-save handlers), with the same fill-empty / tick rule.
 *   animate(avatar, renderId, {seconds, prompt}, deps)  🎬 video-api `video.animate` from a render, with the
 *                                                    avatar's character lock and seed.
 *   used_in bookkeeping: markUsed(), identityChanged(), placesToUpdate() ("identity changed → update these places?").
 *   ipcHandlers(deps)                                the av:use-book / av:from-book / av:use-youtube / av:animate
 *                                                    behaviour, for av-main.js to install.
 *
 * Pure node, every outside thing injected (Akọwe HTTP, the yt handlers, the 🎨 library, the video API) — tests run
 * it against fakes. Logs: codes and numbers only (never a name, a profile text or a prompt).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');

// ---------------------------------------------------------------------------------------------- the vocabulary
// Akọwe's Character Forge (forge.py SECTIONS) — the keys an avatar shares with a book character.
const APPEARANCE_KEYS = Object.freeze(['physique', 'face', 'eyes', 'hair', 'skin', 'markings', 'anatomy', 'clothing', 'accessories', 'posture', 'gait', 'presence']);
const SHEET_TEXT = Object.freeze(['wants', 'needs', 'fear', 'secret', 'false_belief', 'stress', 'never_say', 'private_memory', 'change_limits', 'own_wish']);
const SHEET_LISTS = Object.freeze(['must_show']);
const VOICE_TEXT = Object.freeze(['rhythm', 'register', 'under_pressure', 'talks_around', 'deflects']);
const VOICE_LISTS = Object.freeze(['vocabulary', 'phrases', 'never_words', 'habits', 'samples']);
const RECORD_KEYS = Object.freeze(['role', 'identity', 'traits', 'appearance', 'background', 'goals']);
const VIEW_SLOTS = Object.freeze(['front', 'three_quarter_front', 'side', 'three_quarter_back', 'back', 'idle', 'draw', 'attack', 'dash', 'defend']);
const ART_SLOTS = Object.freeze(['portrait', 'sheet', ...VIEW_SLOTS]);

const LABEL = {
  role: 'Role', identity: 'Identity', traits: 'Traits', appearance: 'Appearance', background: 'Background', goals: 'Goals', supplied_canon: 'Supplied canon',
  physique: 'Physique', face: 'Face', eyes: 'Eyes', hair: 'Hair', skin: 'Skin', markings: 'Markings', anatomy: 'Anatomy', clothing: 'Everyday clothing',
  accessories: 'Accessories', posture: 'Posture', gait: 'Gait', presence: 'Expressions and presence',
  wants: 'What they want', needs: 'What they really need', fear: 'What they fear', secret: 'What they hide', false_belief: 'What they wrongly believe',
  stress: 'Under pressure', never_say: 'What they would never say', private_memory: 'A private memory', change_limits: 'How far they can change',
  own_wish: 'Their own wish', must_show: 'Must reach the page', relationships: 'Relationships',
  rhythm: 'Sentence rhythm', register: 'Register', under_pressure: 'Speech under pressure', talks_around: 'What they talk around', deflects: 'How they dodge a question',
  vocabulary: 'Their words', phrases: 'Favourite phrases', never_words: 'Words they never use', habits: 'Habits in conversation', samples: 'Sample lines',
  portrait: 'Portrait', sheet: 'Turnaround sheet', front: 'Front view', three_quarter_front: 'Three-quarter view', side: 'Side view',
  three_quarter_back: 'Three-quarter back view', back: 'Back view', idle: 'Idle pose', draw: 'Draw pose', attack: 'Attack pose', dash: 'Dash pose', defend: 'Defend pose',
  lock: 'Character lock (keeps the face in the book\'s pictures)',
  name: 'Host name', look: 'Host look', character_lock: 'Host character lock', seed: 'Host seed', reference: 'Host reference picture',
  who: 'Who the host is', personality: 'Host personality', speech: 'How the host talks', catchphrases: 'Catchphrases', never_says: 'What the host never says',
};

// ---------------------------------------------------------------------------------------------- small helpers
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, n) => String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, n || 4000);
const line = (v, n) => str(v, n).replace(/\s+/g, ' ');
const list = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? v.split(/\s*[;\n]\s*/) : []).map((x) => line(x, 400)).filter(Boolean);
const same = (a, b) => line(a, 100000).toLowerCase() === line(b, 100000).toLowerCase();
const sameList = (a, b) => same(list(a).join('; '), list(b).join('; '));
const err = (code, message, extra) => Object.assign(new Error(message), { code }, extra || {});
const fail = (e, dflt) => ({ ok: false, error: (e && e.code) || 'FAILED', message: (e && e.code && e.message) || dflt || 'That did not work.' });
const enc = encodeURIComponent;
const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } };

function mimeOf(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
const extOf = (mime) => ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' }[mime] || '.png');

/** The avatar's profile, read safely whatever was saved. */
function profileOf(av) {
  const p = isObj(av && av.profile) ? av.profile : {};
  return {
    identity: isObj(p.identity) ? p.identity : {}, appearance: isObj(p.appearance) ? p.appearance : {},
    traits: Array.isArray(p.traits) ? p.traits : list(p.traits), background: str(p.background), goals: str(p.goals),
    sheet: isObj(p.sheet) ? p.sheet : {}, voice: isObj(p.voice) ? p.voice : {}, identity_text: str(p.identity_text), changeable_text: str(p.changeable_text),
  };
}
function nameOf(av) { const p = profileOf(av); return line(p.identity.name || (av && av.name) || '', 120); }
function mainRef(av) {
  const refs = (av && av.look && Array.isArray(av.look.refs) ? av.look.refs : []).filter((r) => r && r.path);
  return refs.find((r) => r.main) || refs[0] || null;
}
function viewSlot(view) {
  const v = String(view || '').toLowerCase().replace(/[\s-]+/g, '_');
  if (/^(three_?quarter|3_?4|3q|threequarter)(_front)?$/.test(v)) return 'three_quarter_front';
  if (/^(three_?quarter|3_?4|3q)_back$/.test(v)) return 'three_quarter_back';
  if (v === 'profile') return 'side';
  return VIEW_SLOTS.includes(v) ? v : null;
}

/** The record fields an avatar gives a book (the A01 canon words, in Akọwe's dossier record section). */
function recordFrom(av) {
  const p = profileOf(av); const id = p.identity;
  const identity = [id.age ? `age ${line(id.age, 40)}` : '', line(id.pronouns, 40), line(id.origin, 300)].filter(Boolean).join(', ');
  const ap = p.appearance;
  const look = [p.identity_text, ap.face, ap.hair, ap.physique].map((x) => line(x, 400)).filter(Boolean);
  return {
    role: line(id.role, 300), identity, traits: p.traits.map((t) => line(t, 120)).filter(Boolean).join(', '),
    appearance: look.slice(0, 2).join(' ').slice(0, 1200), background: str(p.background, 1200), goals: str(p.goals, 1200),
  };
}
/** Short look text for a 📺 host (≤ 600, like yt-host.js keeps). */
function lookText(av) {
  const p = profileOf(av); const ap = p.appearance;
  return [p.identity_text, ap.face, ap.eyes, ap.hair, ap.physique, ap.clothing].map((x) => line(x, 300)).filter(Boolean).join('; ').slice(0, 600);
}

// ---------------------------------------------------------------------------------------------- Akọwe over HTTP
/** akoweApi may be: { api(method, path, body, ms) → {status, json}, raw?(method, path, buf, mime) → {status, json},
 *  bytes?(path) → Buffer|null, conn?() → {base, token} }, or just {base, token}. Only ever talks to this computer. */
function akoweHttp(conn) {
  const c = typeof conn === 'function' ? conn : () => conn;
  function request(method, p, { body, buf, mime, ms } = {}) {
    return new Promise((resolve) => {
      let k = null;
      try { k = c(); } catch (_) { k = null; }
      if (!k || !k.base) { resolve({ status: 0 }); return; }
      let u;
      try { u = new URL(String(k.base).replace(/\/$/, '') + p); } catch (_) { resolve({ status: 0 }); return; }
      if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname)) { resolve({ status: 0, error: 'NOT_LOCAL' }); return; }
      const h = { Accept: 'application/json' };
      if (k.token) h.Authorization = `Bearer ${k.token}`;
      let data = null;
      if (buf) { data = buf; h['Content-Type'] = mime || 'application/octet-stream'; } else if (body !== undefined) { data = Buffer.from(JSON.stringify(body), 'utf8'); h['Content-Type'] = 'application/json'; }
      if (data) h['Content-Length'] = data.length;
      const lib = u.protocol === 'https:' ? https : http;
      const req = lib.request({ hostname: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, method, headers: h, agent: false }, (res) => {
        const chunks = []; let n = 0;
        res.on('data', (d) => { n += d.length; if (n <= 60 * 1024 * 1024) chunks.push(d); });
        res.on('end', () => { const all = Buffer.concat(chunks); let json = null; try { json = JSON.parse(all.toString('utf8')); } catch (_) { json = null; } resolve({ status: res.statusCode, json, buf: all, mime: String(res.headers['content-type'] || '') }); });
      });
      req.setTimeout(ms || 30000, () => req.destroy());
      req.on('error', () => resolve({ status: 0 }));
      if (data) req.write(data);
      req.end();
    });
  }
  return {
    api: (method, p, body, ms) => request(method, p, { body, ms }),
    raw: (method, p, buf, mime) => request(method, p, { buf, mime, ms: 120000 }),
    bytes: async (p) => { const r = await request('GET', p, { ms: 120000 }); return r.status === 200 ? r.buf : null; },
    conn: c,
  };
}
function akoweClient(a0, conn) {
  // a bare api function cannot send pictures; with conn ({base, token} or a function giving it) it can
  const a = typeof a0 === 'function' && conn ? { api: a0, conn: typeof conn === 'function' ? conn : () => conn } : a0;
  if (!a) throw err('NO_AKOWE', 'Akọwe (the book writer) is not part of this app.');
  const viaHttp = (a.base || typeof a.conn === 'function') ? akoweHttp(typeof a.conn === 'function' ? a.conn : { base: a.base, token: a.token }) : null;
  const apiFn = typeof a === 'function' ? a : typeof a.api === 'function' ? a.api : viaHttp && viaHttp.api;
  if (!apiFn) throw err('NO_AKOWE', 'Akọwe (the book writer) is not part of this app.');
  const why = (r) => {
    const e = r && r.json && (r.json.error || r.json);
    const code = (e && (e.code || e.error)) || '';
    return { code: typeof code === 'string' ? code : '', text: e && typeof e.message === 'string' ? e.message : '' };
  };
  async function json(method, p, body) {
    const q = method === 'GET' && /\/branches\//.test(p) && !/[?&]peek=/.test(p) ? `${p}${p.includes('?') ? '&' : '?'}peek=1` : p; // looking is not opening the book
    let r;
    try { r = await apiFn(method, q, body, 20000); } catch (_) { r = { status: 0 }; }
    if (!r || !r.status) throw err('AKOWE_OFF', 'Akọwe is not running — open the 📖 Akọwe tab (it starts with the app), then try again.');
    if (r.status === 404) throw err('NOT_FOUND', 'Akọwe does not have that (the book or the character is gone).');
    if (r.status === 409) throw err('VERSION_CONFLICT', 'The book changed while this was being sent — look again and send it once more.');
    if (r.status >= 400) { const w = why(r); throw err(w.code || 'AKOWE_ERROR', w.code === 'LOCKED_FACT' ? 'That part of the character is fixed in the book (change it on Akọwe\'s character page).' : `Akọwe said no${w.text ? `: ${w.text.slice(0, 200)}` : ''}.`); }
    return r.json || {};
  }
  async function raw(method, p, buf, mime) {
    const fn = typeof a.raw === 'function' ? a.raw : viaHttp && viaHttp.raw;
    if (!fn) throw err('NO_UPLOAD', 'Pictures cannot be sent to Akọwe from here.');
    let r;
    try { r = await fn(method, p, buf, mime); } catch (_) { r = { status: 0 }; }
    if (!r || !r.status) throw err('AKOWE_OFF', 'Akọwe is not running — open the 📖 Akọwe tab, then try again.');
    if (r.status >= 400) { const w = why(r); throw err(w.code || 'AKOWE_ERROR', `Akọwe did not take the picture${w.text ? `: ${w.text.slice(0, 200)}` : ''}.`); }
    return r.json || {};
  }
  async function bytes(p) {
    const fn = typeof a.bytes === 'function' ? a.bytes : viaHttp && viaHttp.bytes;
    if (!fn) return null;
    try { return await fn(p); } catch (_) { return null; }
  }
  return { json, raw, bytes };
}
const bookBase = (pid, branch) => `/api/projects/${enc(pid)}/branches/${enc(branch || 'main')}`;

/** Every field of a dossier, flat: key → field (text, status, protected, readonly, source, title). */
function dossierFields(d) {
  const out = {};
  for (const s of (d && Array.isArray(d.sections) ? d.sections : [])) for (const f of (Array.isArray(s.fields) ? s.fields : [])) if (f && f.key) out[f.key] = Object.assign({ section: s.key }, f);
  return out;
}

// ---------------------------------------------------------------------------------------------- 📖 books
async function listBooks({ akoweApi } = {}) {
  try {
    const ak = akoweClient(akoweApi);
    const r = await ak.json('GET', '/api/projects');
    const arr = Array.isArray(r) ? r : Array.isArray(r.projects) ? r.projects : [];
    return { ok: true, books: arr.map((b) => ({ pid: String(b.project_id || b.id || ''), title: line(b.name || b.title || b.project_name || 'A book', 160), branch: 'main' })).filter((b) => b.pid) };
  } catch (e) { return fail(e, 'The books could not be listed.'); }
}
async function listBookCharacters({ pid, branch, akoweApi } = {}) {
  if (!pid) return { ok: false, error: 'NO_BOOK', message: 'Pick a book first.' };
  try {
    const ak = akoweClient(akoweApi);
    const r = await ak.json('GET', `${bookBase(pid, branch)}/forge/characters`);
    return { ok: true, characters: (r.characters || []).map((c) => ({ rid: c.record_id, name: line(c.name, 120), code: line(c.code, 20), tagline: line(c.tagline, 200), has_portrait: !!c.has_portrait })) };
  } catch (e) { return fail(e, 'The book\'s characters could not be read.'); }
}

/**
 * The plan: what goes where, field by field.
 * → [{ key, where: 'record'|'appearance'|'sheet'|'voice'|'art'|'lock', field, label, book, avatar, action: 'fill'|'diff'|'same'|'fixed' }]
 *   fill = the book's field is empty → written; diff = both have text → only when ticked; fixed = the book keeps it (canon).
 */
function planBook(av, cur, opt = {}) {
  const items = [];
  const push = (where, field, bookText, avText, o = {}) => {
    const a = Array.isArray(avText) ? list(avText) : line(avText, 100000) ? str(avText, 4000) : '';
    if (Array.isArray(avText) ? !a.length : !a) return;
    const b = Array.isArray(avText) ? list(bookText) : str(bookText, 4000);
    const empty = Array.isArray(avText) ? !b.length : !b;
    const isSame = Array.isArray(avText) ? sameList(a, b) : same(a, b);
    const action = o.fixed && !empty ? 'fixed' : isSame ? 'same' : empty ? 'fill' : o.fixed ? 'fixed' : 'diff';
    items.push({ key: `${where}:${field}`, where, field, label: LABEL[field] || field, book: Array.isArray(avText) ? b.join('; ') : b, avatar: Array.isArray(avText) ? a.join('; ') : a, action });
  };
  const p = profileOf(av);
  const fields = dossierFields(cur.dossier);
  const rec = recordFrom(av);
  for (const k of RECORD_KEYS) { const f = fields[k] || {}; push('record', k, f.text, rec[k], { fixed: !!f.readonly }); }
  if (p.identity_text) { const f = fields.supplied_canon || {}; push('record', 'supplied_canon', f.text, p.identity_text, { fixed: !!f.readonly }); }
  for (const k of APPEARANCE_KEYS) { const f = fields[k] || {}; push('appearance', k, f.text, p.appearance[k], { fixed: !!f.readonly }); }
  const sheet = (cur.entry && cur.entry.sheet) || {};
  const voice = (cur.entry && cur.entry.voice) || {};
  for (const k of SHEET_TEXT) push('sheet', k, sheet[k], p.sheet[k]);
  for (const k of SHEET_LISTS) if (list(p.sheet[k]).length) push('sheet', k, sheet[k], list(p.sheet[k]));
  for (const k of VOICE_TEXT) push('voice', k, voice[k], p.voice[k]);
  for (const k of VOICE_LISTS) if (list(p.voice[k]).length) push('voice', k, voice[k], list(p.voice[k]));
  // the pictures: the main reference → portrait, the reference views → the plate, renders the user chose → their slot
  const art = (cur.dossier && cur.dossier.art) || {};
  const has = (slot) => (slot === 'portrait' || slot === 'sheet' ? !!art[slot] : !!(art.views && art.views[slot]));
  const want = new Map();
  const ref = mainRef(av);
  if (ref) want.set('portrait', ref.path);
  for (const r of (av.look && Array.isArray(av.look.refs) ? av.look.refs : [])) { const s = viewSlot(r && r.view); if (s && r.path && !want.has(s)) want.set(s, r.path); }
  for (const pick of (Array.isArray(opt.renders) ? opt.renders : [])) {
    const id = isObj(pick) ? pick.render_id || pick.id : pick;
    const r = (av.renders || []).find((x) => x && x.id === id);
    const s = isObj(pick) && pick.slot && ART_SLOTS.includes(pick.slot) ? pick.slot : null;
    if (r && r.path && s) want.set(s, r.path);
  }
  for (const [slot, file] of want) items.push({ key: `art:${slot}`, where: 'art', field: slot, label: LABEL[slot] || slot, book: has(slot) ? 'a picture' : '', avatar: path.basename(file), file, action: has(slot) ? 'diff' : 'fill' });
  // the 🎨 character lock under the book character's name (Akọwe's pictures ask for characterLock = that name)
  if (cur.lockPlan) items.push(cur.lockPlan);
  return items;
}

function lockPlanFor(av, bookName, deps) {
  const lib = deps.library;
  if (!lib || typeof lib.getLock !== 'function' || !bookName) return null;
  const own = (av.look && av.look.lock_id && lib.getLock(av.look.lock_id)) || (deps.look && typeof deps.look.lockFor === 'function' ? (() => { try { return deps.look.lockFor(av); } catch (_) { return null; } })() : null);
  if (!own) return { key: 'lock', where: 'lock', field: 'lock', label: LABEL.lock, book: '', avatar: '', action: 'none', note: 'The avatar has no character lock yet — make its references first.' };
  if (same(own.character, bookName)) return { key: 'lock', where: 'lock', field: 'lock', label: LABEL.lock, book: own.character, avatar: own.character, action: 'same', lock: own };
  const there = lib.getLock(bookName);
  const ours = there && (there.id === own.id || /^Kept in step with the 🧑‍🎨 avatar/.test(String(there.notes || '')));
  const action = !there ? 'fill' : ours ? 'fill' : 'diff';
  return { key: 'lock', where: 'lock', field: 'lock', label: LABEL.lock, book: there ? `a lock named “${there.character}”` : '', avatar: `the avatar's lock (${own.character})`, action, lock: own, existing: there || null };
}

function syncLock(it, av, bookName, bookTitle, lib) {
  const own = it.lock;
  const copy = Object.assign({}, own, {
    id: it.existing ? it.existing.id : undefined, character: bookName, book: line(bookTitle, 200) || own.book || '',
    notes: `Kept in step with the 🧑‍🎨 avatar “${nameOf(av) || 'avatar'}”.`,
  });
  delete copy.updatedAt;
  const r = lib.saveLock(copy);
  return r && r.ok ? r.lock : null;
}

/** 📖 Put the avatar in a book (see the header). */
async function toBook(av, opts = {}, deps = {}) {
  const o = Object.assign({}, deps, opts); // av-main passes (avatar, {pid, branch, rid, akoweApi}, useDeps())
  const log = o.log || (() => {});
  if (!isObj(av)) return { ok: false, error: 'NO_AVATAR', message: 'Which avatar?' };
  const name = nameOf(av);
  if (!name) return { ok: false, error: 'NO_NAME', message: 'Give the avatar a name first.' };
  if (!o.pid) return { ok: false, error: 'NO_BOOK', message: 'Pick a book first.' };
  const branch = o.branch || 'main';
  const base = bookBase(o.pid, branch);
  const apply = new Set(Array.isArray(o.apply) ? o.apply.map(String) : []);
  const readFile = o.readFile || ((f) => fs.readFileSync(f));
  try {
    const ak = akoweClient(o.akoweApi, o.akoweConn);
    // 1. the character: the one asked for, the one this avatar already went to, one with the same name — or a new one
    let rid = o.rid || null;
    const prev = (av.used_in || []).find((u) => u && u.kind === 'book' && String(u.ref || '').startsWith(`${o.pid}/${branch}/`));
    if (!rid && prev) rid = String(prev.ref).split('/').slice(2).join('/');
    const listing = await ak.json('GET', `${base}/forge/characters`);
    const chars = listing.characters || [];
    if (rid && !chars.some((c) => c.record_id === rid)) rid = null; // gone from the book: find it by name / make it again
    if (!rid) { const m = chars.find((c) => same(c.name, name)); if (m) rid = m.record_id; }
    let created = false;
    if (!rid) {
      if (o.preview) return { ok: true, preview: true, created: false, rid: null, name, items: planBook(av, { dossier: null, entry: null }, o).map((x) => Object.assign(x, { action: x.action === 'diff' ? 'fill' : x.action })), message: `“${name}” is not in the book yet — sending makes a new character.` };
      const p = profileOf(av);
      const r = await ak.json('POST', `${base}/forge/characters`, { name, role: line(p.identity.role, 300) || undefined, about: str(p.identity_text, 1200) || undefined });
      rid = r.record_id; created = !!r.created;
      if (!rid) throw err('AKOWE_ERROR', 'Akọwe did not make the character.');
    }
    // 2. what the book has now
    const dossier = await ak.json('GET', `${base}/forge/characters/${enc(rid)}`);
    let info = null;
    try { info = await ak.json('GET', `${base}/review/characters/${enc(rid)}`); } catch (e) { if (e.code !== 'NOT_FOUND') throw e; }
    const entry = (info && info.entry) || null;
    const bookName = line(dossier.name || name, 120);
    const deps = { library: o.library, look: o.look };
    const lp = lockPlanFor(av, bookName, deps);
    const items = planBook(av, { dossier, entry, lockPlan: lp && lp.action !== 'none' ? lp : null }, o);
    const go = (it) => it.action === 'fill' || (it.action === 'diff' && apply.has(it.key));
    const diffs = items.filter((it) => it.action === 'diff' && !apply.has(it.key));
    if (o.preview) return { ok: true, preview: true, rid, name: bookName, created, items, diffs, message: diffs.length ? `${diffs.length} field(s) differ — tick the ones the avatar should change.` : 'Nothing in the book would be overwritten.' };
    const done = [];
    const warnings = [];
    // 3. the dossier: record + detailed appearance (canon-backed fields are left alone — Akọwe owns them)
    const fields = dossierFields(dossier);
    const sections = {};
    for (const it of items.filter((x) => (x.where === 'record' || x.where === 'appearance') && go(x))) {
      const f = fields[it.field];
      if (!f || f.readonly) continue;
      (sections[f.section] = sections[f.section] || {})[it.field] = { text: it.avatar };
      done.push(it.key);
    }
    if (Object.keys(sections).length) await ak.json('PUT', `${base}/forge/characters/${enc(rid)}`, { sections, revision: dossier.revision });
    // 4. the character sheet + voice card (one save, the author's other fields kept)
    const sheetIt = items.filter((x) => x.where === 'sheet' && go(x));
    const voiceIt = items.filter((x) => x.where === 'voice' && go(x));
    if (sheetIt.length || voiceIt.length) {
      const sheet = Object.assign({}, (entry && entry.sheet) || {});
      const voice = Object.assign({}, (entry && entry.voice) || {});
      const p = profileOf(av);
      for (const it of sheetIt) sheet[it.field] = SHEET_LISTS.includes(it.field) ? list(p.sheet[it.field]) : str(p.sheet[it.field], 400);
      for (const it of voiceIt) voice[it.field] = VOICE_LISTS.includes(it.field) ? list(p.voice[it.field]) : str(p.voice[it.field], 400);
      if (!Array.isArray(sheet.relationships) && Array.isArray(p.sheet.relationships)) sheet.relationships = p.sheet.relationships.filter(isObj).map((r) => ({ with: line(r.with, 120), tension: line(r.tension, 400), history: line(r.history, 400) })).filter((r) => r.with);
      const body = { version: entry ? entry.version || 0 : 0 };
      if (sheetIt.length || !entry) body.sheet = sheet;
      if (voiceIt.length || !entry) body.voice = voice;
      await ak.json('PUT', `${base}/review/characters/${enc(rid)}`, body);
      done.push(...sheetIt.map((x) => x.key), ...voiceIt.map((x) => x.key));
    }
    // 5. the pictures
    for (const it of items.filter((x) => x.where === 'art' && go(x))) {
      let buf = null;
      try { buf = readFile(it.file); } catch (_) { buf = null; }
      const mime = mimeOf(buf);
      if (!buf || !mime) { warnings.push(`The ${it.label.toLowerCase()} picture could not be read.`); continue; }
      if (mime === 'image/webp') { warnings.push(`The ${it.label.toLowerCase()} is a WebP picture — Akọwe takes PNG or JPEG.`); continue; }
      try { await ak.raw('PUT', `${base}/forge/characters/${enc(rid)}/art/${enc(it.field)}`, buf, mime); done.push(it.key); } catch (e) { warnings.push(`${it.label}: ${e.message}`); }
    }
    // 6. the character lock under the book's name
    let lock = null;
    const li = items.find((x) => x.key === 'lock');
    if (li && go(li) && o.library && typeof o.library.saveLock === 'function') { lock = syncLock(li, av, bookName, o.bookTitle || dossier.book || '', o.library); if (lock) done.push('lock'); }
    else if (li && li.action === 'same') lock = li.lock;
    if (lp && lp.action === 'none') warnings.push(lp.note);
    const entryUsed = { kind: 'book', ref: `${o.pid}/${branch}/${rid}`, label: line(`${o.bookTitle ? `${o.bookTitle} — ` : ''}${bookName}`, 200), at: new Date((o.now || Date.now)()).toISOString() };
    if (lock && lock.id) entryUsed.lock = lock.id;
    log('av-use', { step: 'to-book', created, filled: done.length, diffs: diffs.length, warnings: warnings.length });
    const parts = [created ? `“${bookName}” is a new character of the book (a draft: approve it on Akọwe's 🎭 Characters page).` : `“${bookName}” is updated in the book.`];
    if (done.length) parts.push(`${done.length} part(s) filled in.`);
    if (diffs.length) parts.push(`${diffs.length} field(s) already have the author's text — tick the ones the avatar should change.`);
    return { ok: true, rid, name: bookName, label: entryUsed && entryUsed.label, created, done, diffs, items, warnings, used_in: entryUsed, lock: lock ? { id: lock.id, character: lock.character } : null, message: parts.join(' ') };
  } catch (e) {
    log('av-use', { step: 'to-book', outcome: String(e.code || 'failed').slice(0, 40) });
    return fail(e, 'The avatar could not be put in the book.');
  }
}

/** 📖 A book's character → an avatar draft (not saved here: the av store saves it). */
async function fromBook(opts = {}, deps = {}) {
  const o = Object.assign({}, deps, opts);
  const log = o.log || (() => {});
  if (!o.pid || !o.rid) return { ok: false, error: 'NO_CHARACTER', message: 'Pick a book and one of its characters.' };
  const branch = o.branch || 'main';
  const base = bookBase(o.pid, branch);
  try {
    const ak = akoweClient(o.akoweApi, o.akoweConn);
    const d = await ak.json('GET', `${base}/forge/characters/${enc(o.rid)}`);
    let info = null;
    try { info = await ak.json('GET', `${base}/review/characters/${enc(o.rid)}`); } catch (e) { if (e.code !== 'NOT_FOUND') throw e; }
    const f = dossierFields(d);
    const t = (k) => str(f[k] && f[k].status !== 'proposed' ? f[k].text : '', 1200); // accepted text only: proposals are not the author's
    const idText = t('identity');
    const age = (/\b(?:age[d]?\s*)?(\d{1,3})(?:\s*(?:-|\s)?(?:years?|yrs?)(?:\s*old)?)?\b/i.exec(idText) || [])[1] || '';
    const pronouns = (/\b(she\/her|he\/him|they\/them|she\/they|he\/they|it\/its)\b/i.exec(idText) || [])[1] || '';
    const origin = line(idText.replace(/\b(age[d]?\s*)?\d{1,3}(\s*(-|\s)?(years?|yrs?)(\s*old)?)?\b/i, '').replace(/\b(she\/her|he\/him|they\/them|she\/they|he\/they|it\/its)\b/i, '').replace(/^[\s,;.]+|[\s,;.]+$/g, '').replace(/\s*,\s*,\s*/g, ', '), 300);
    const appearance = {};
    for (const k of APPEARANCE_KEYS) { const v = t(k); if (v) appearance[k] = v; }
    const sheetIn = (info && info.entry && info.entry.sheet) || {};
    const voiceIn = (info && info.entry && info.entry.voice) || {};
    const sheet = {}; const voice = {};
    for (const k of SHEET_TEXT) if (line(sheetIn[k])) sheet[k] = str(sheetIn[k], 400);
    for (const k of SHEET_LISTS) if (list(sheetIn[k]).length) sheet[k] = list(sheetIn[k]);
    if (Array.isArray(sheetIn.relationships) && sheetIn.relationships.length) sheet.relationships = sheetIn.relationships.filter(isObj).map((r) => ({ with: line(r.with, 120), tension: line(r.tension, 400), history: line(r.history, 400) }));
    for (const k of VOICE_TEXT) if (line(voiceIn[k])) voice[k] = str(voiceIn[k], 400);
    for (const k of VOICE_LISTS) if (list(voiceIn[k]).length) voice[k] = list(voiceIn[k]);
    const name = line(d.name, 120);
    const profile = {
      identity: { name, age, pronouns, role: line(t('role'), 300), origin }, appearance,
      traits: t('traits').split(/\s*[,;]\s*/).map((x) => line(x, 120)).filter(Boolean).slice(0, 12),
      background: t('background'), goals: t('goals'), sheet, voice, identity_text: t('supplied_canon'), changeable_text: '',
    };
    const sources = {};
    const mark = (k, v) => { if (v && (typeof v !== 'object' || Object.keys(v).length)) sources[k] = 'user'; };
    for (const [k, v] of Object.entries(profile)) if (k !== 'identity' && k !== 'appearance' && k !== 'sheet' && k !== 'voice') mark(k, Array.isArray(v) ? v.length : v);
    for (const [k, v] of Object.entries(profile.identity)) mark(`identity.${k}`, v);
    for (const [k, v] of Object.entries(appearance)) mark(`appearance.${k}`, v);
    for (const [k, v] of Object.entries(sheet)) mark(`sheet.${k}`, Array.isArray(v) ? v.length : v);
    for (const [k, v] of Object.entries(voice)) mark(`voice.${k}`, Array.isArray(v) ? v.length : v);
    // the pictures → references (portrait = the main one)
    const refs = [];
    const art = d.art || {};
    const dir = o.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'av-from-book-'));
    const pics = [['portrait', art.portrait, 'front', true]];
    for (const v of ['front', 'three_quarter_front', 'side']) pics.push([v, art.views && art.views[v], v === 'three_quarter_front' ? 'three_quarter' : v, false]);
    for (const [slot, a, view, main] of pics) {
      if (!a || !a.url) continue;
      const buf = await ak.bytes(String(a.url));
      const mime = mimeOf(buf);
      if (!buf || !mime) continue;
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `book-${slot}${extOf(mime)}`);
      fs.writeFileSync(file, buf);
      refs.push({ path: file, view, main });
    }
    if (refs.length && !refs.some((r) => r.main)) refs[0].main = true;
    const avatar = {
      name, profile, sources, look: { lock_id: '', refs, seed: art.portrait && Number.isInteger(art.portrait.seed) ? art.portrait.seed : -1, method: '', checkpoint: '' },
      wardrobe: [], poses: [], places: [], renders: [],
      used_in: [{ kind: 'book', ref: `${o.pid}/${branch}/${o.rid}`, label: line(`${o.bookTitle ? `${o.bookTitle} — ` : ''}${name}`, 200), at: new Date((o.now || Date.now)()).toISOString() }],
    };
    log('av-use', { step: 'from-book', refs: refs.length, fields: Object.keys(sources).length });
    return { ok: true, avatar, message: `“${name}” came over from the book${refs.length ? ` with ${refs.length} picture(s)` : ''}. Check the identity, then pick the face references.` };
  } catch (e) {
    log('av-use', { step: 'from-book', outcome: String(e.code || 'failed').slice(0, 40) });
    return fail(e, 'The character could not be brought over from the book.');
  }
}

// ---------------------------------------------------------------------------------------------- 📺 YouTube host
/** yt: { call(channel, payload) } — the yt:* IPC handlers (the same ones the 📺 tab uses). */
async function toYouTubeHost(av, opts = {}, deps = {}) {
  const o = Object.assign({}, deps, opts);
  const log = o.log || (() => {});
  if (!isObj(av)) return { ok: false, error: 'NO_AVATAR', message: 'Which avatar?' };
  if (!o.channel_id) return { ok: false, error: 'NO_CHANNEL', message: 'Pick a channel first.' };
  const yt = o.yt;
  const call = yt && typeof yt.call === 'function' ? yt.call : typeof yt === 'function' ? yt : null;
  if (!call) return { ok: false, error: 'NO_YOUTUBE', message: 'YouTube isn\'t set up in this app.' };
  const apply = new Set(Array.isArray(o.apply) ? o.apply.map(String) : []);
  const ask = async (ch, p) => { let r; try { r = await call(ch, p); } catch (_) { r = null; } return r && typeof r === 'object' ? r : { ok: false, error: 'NO_ANSWER' }; };
  try {
    const cur = await ask('yt:host', { channel_id: o.channel_id });
    if (!cur.ok) return { ok: false, error: cur.error || 'NO_CHANNEL', message: cur.message || 'That channel was not found.' };
    const h = cur.host || {};
    const p = profileOf(av);
    const lib = o.library;
    const lock = (av.look && av.look.lock_id && lib && typeof lib.getLock === 'function' && lib.getLock(av.look.lock_id)) || null;
    const lockName = lock ? lock.character : line(av.look && av.look.lock_id, 120);
    const seed = av.look && Number.isInteger(av.look.seed) && av.look.seed >= 0 ? av.look.seed : -1;
    const items = [];
    const plan = (key, bookVal, avVal, isEmpty) => {
      if (avVal === '' || avVal == null || avVal === -1) return;
      const action = String(bookVal) === String(avVal) || (typeof avVal === 'string' && same(bookVal, avVal)) ? 'same' : isEmpty ? 'fill' : 'diff';
      items.push({ key: `host:${key}`, where: 'host', field: key, label: LABEL[key] || key, book: bookVal === -1 ? '' : String(bookVal == null ? '' : bookVal), avatar: String(avVal), action });
    };
    plan('name', h.name || '', nameOf(av), !h.name);
    plan('look', h.look || '', lookText(av), !h.look);
    plan('character_lock', h.character_lock || '', lockName, !h.character_lock);
    plan('seed', Number.isInteger(h.seed) ? h.seed : -1, seed, !(Number.isInteger(h.seed) && h.seed >= 0));
    const ref = mainRef(av);
    if (ref && exists(ref.path)) items.push({ key: 'host:reference', where: 'host', field: 'reference', label: LABEL.reference, book: h.reference ? 'a picture' : '', avatar: path.basename(ref.path), file: ref.path, action: h.reference ? 'diff' : 'fill' });
    // the 🪪 profile's words about the host (who / personality / how they talk / catchphrases / never says)
    let prof = null;
    const pr = await ask('yt:profile', { channel_id: o.channel_id });
    if (pr.ok) prof = (pr.profile && pr.profile.host) || (pr.channel && pr.channel.profile && pr.channel.profile.host) || null;
    const ph = prof || {};
    const who = [p.identity_text, p.background].map((x) => line(x, 300)).filter(Boolean).join(' ').slice(0, 600);
    const hostWords = { who, personality: p.traits.join(', ').slice(0, 400), speech: [p.voice.rhythm, p.voice.register].map((x) => line(x, 200)).filter(Boolean).join('; ').slice(0, 400), catchphrases: list(p.voice.phrases).slice(0, 12), never_says: list(p.voice.never_words).concat(line(p.sheet.never_say) ? [line(p.sheet.never_say, 160)] : []).slice(0, 20) };
    if (prof) {
      for (const [k, v] of Object.entries(hostWords)) {
        if (Array.isArray(v) ? !v.length : !v) continue;
        const b = Array.isArray(v) ? list(ph[k]) : line(ph[k]);
        const empty = Array.isArray(v) ? !b.length : !b;
        const eq = Array.isArray(v) ? sameList(b, v) : same(b, v);
        items.push({ key: `profile:${k}`, where: 'profile', field: k, label: LABEL[k] || k, book: Array.isArray(b) ? b.join('; ') : b, avatar: Array.isArray(v) ? v.join('; ') : v, action: eq ? 'same' : empty ? 'fill' : 'diff' });
      }
    }
    const go = (it) => it.action === 'fill' || (it.action === 'diff' && apply.has(it.key));
    const diffs = items.filter((it) => it.action === 'diff' && !apply.has(it.key));
    if (o.preview) return { ok: true, preview: true, items, diffs, message: diffs.length ? `${diffs.length} part(s) of the host differ — tick the ones the avatar should change.` : 'Nothing of the host would be overwritten.' };
    const done = [];
    const hostPatch = { enabled: true };
    for (const it of items.filter((x) => x.where === 'host' && x.field !== 'reference' && go(x))) { hostPatch[it.field] = it.field === 'seed' ? Number(it.avatar) : it.avatar; done.push(it.key); }
    const saved = await ask('yt:host', { channel_id: o.channel_id, host: hostPatch });
    if (!saved.ok) return { ok: false, error: saved.error || 'HOST_FAILED', message: saved.message || 'The host could not be saved.' };
    const refIt = items.find((x) => x.key === 'host:reference');
    if (refIt && go(refIt)) {
      const r = await ask('yt:profile-image', { channel_id: o.channel_id, add: { from: refIt.file, kind: 'gallery', main: true } });
      if (r.ok) done.push(refIt.key);
    }
    const profPatch = {};
    for (const it of items.filter((x) => x.where === 'profile' && go(x))) { profPatch[it.field] = hostWords[it.field]; done.push(it.key); }
    if (Object.keys(profPatch).length) {
      const r = await ask('yt:profile-save', { channel_id: o.channel_id, profile: { host: profPatch } });
      if (!r.ok) for (const k of Object.keys(profPatch)) done.splice(done.indexOf(`profile:${k}`), 1);
    }
    const label = line(o.channelName || (saved.channel && saved.channel.name) || 'a YouTube channel', 160);
    const used = { kind: 'youtube', ref: String(o.channel_id), label: `${label} — host`, at: new Date((o.now || Date.now)()).toISOString() };
    log('av-use', { step: 'to-youtube', filled: done.length, diffs: diffs.length });
    return { ok: true, label: used && used.label, done, diffs, items, used_in: used, message: `${nameOf(av) || 'The avatar'} is the channel's host now${diffs.length ? ` — ${diffs.length} part(s) kept as they were; tick them to change them too` : ''}.` };
  } catch (e) { return fail(e, 'The host could not be set.'); }
}

// ---------------------------------------------------------------------------------------------- 🎬 animate
/** deps.video: the video-api (video.animate) or a function(params). */
async function animate(av, renderId, o = {}, deps = {}) {
  const log = deps.log || (() => {});
  if (!isObj(av)) return { ok: false, error: 'NO_AVATAR', message: 'Which avatar?' };
  const r = renderId ? (av.renders || []).find((x) => x && x.id === renderId) || null : null;
  if (renderId && !r) return { ok: false, error: 'NO_RENDER', message: 'That picture is not in the avatar\'s gallery any more.' };
  const pic = r ? r.path : (!renderId && mainRef(av) ? mainRef(av).path : null);
  if (!pic || !exists(pic)) return { ok: false, error: 'NO_RENDER', message: 'Pick one of the avatar\'s pictures to animate.' };
  const v = deps.video;
  const fn = v && v.video && typeof v.video.animate === 'function' ? v.video.animate : typeof v === 'function' ? v : v && typeof v.animate === 'function' ? v.animate : null;
  if (!fn) return { ok: false, error: 'NO_VIDEO', message: 'Set up 🎬 Video first (it uses the ComfyUI of 🎨 Images).' };
  const lib = deps.library;
  const lock = (av.look && av.look.lock_id && lib && typeof lib.getLock === 'function' && lib.getLock(av.look.lock_id)) || null;
  const seconds = Math.max(1, Math.min(10, Number(o.seconds) || 4));
  const params = { image: pic, seconds, purpose: 'clip', from: 'avatars' };
  const prompt = line(o.prompt, 1500) || 'subtle natural motion, breathing, a small smile, blinking, camera still';
  params.prompt = prompt;
  if (lock) params.characterLock = lock.id;
  else if (av.look && av.look.lock_id) params.characterLock = String(av.look.lock_id).slice(0, 200);
  if (av.look && Number.isInteger(av.look.seed) && av.look.seed >= 0) params.seed = av.look.seed;
  let out;
  try { out = await fn(params); } catch (e) { out = { ok: false, error: e.code || 'VIDEO_FAILED', message: e.message }; }
  if (!out || out.ok === false) {
    // a lock the video module does not know (made elsewhere) must not stop the clip: once more without it
    if (out && (out.error === 'NO_LOCK' || out.code === 'NO_LOCK') && params.characterLock) { delete params.characterLock; try { out = await fn(params); } catch (e) { out = { ok: false, error: e.code || 'VIDEO_FAILED', message: e.message }; } }
  }
  if (!out || out.ok === false) { log('av-use', { step: 'animate', outcome: String((out && (out.error || out.code)) || 'failed').slice(0, 40) }); return { ok: false, error: (out && (out.error || out.code)) || 'VIDEO_FAILED', message: (out && out.message) || 'The clip could not be made.' }; }
  const file = out.path || out.file || (Array.isArray(out.paths) ? out.paths[0] : null) || (out.video && out.video.path) || null;
  log('av-use', { step: 'animate', seconds, locked: !!params.characterLock });
  return Object.assign({}, out, { ok: true, path: file, render_id: r ? r.id : null, used_in: { kind: 'video', ref: file || String(out.job_id || ''), label: `${nameOf(av) || 'Avatar'} — ${seconds} s clip`, at: new Date((deps.now || Date.now)()).toISOString() } });
}

// ---------------------------------------------------------------------------------------------- used_in
/** Add or refresh one place in used_in (same kind + ref = the same place). → a new array. */
function markUsed(av, entry) {
  const list0 = Array.isArray(av && av.used_in) ? av.used_in.filter(isObj) : [];
  if (!isObj(entry) || !entry.kind || !entry.ref) return list0;
  const out = list0.filter((u) => !(u.kind === entry.kind && String(u.ref) === String(entry.ref)));
  out.push(Object.assign({ at: new Date().toISOString() }, entry));
  return out.slice(-100);
}
function forgetUsed(av, kind, ref) { return (Array.isArray(av && av.used_in) ? av.used_in : []).filter((u) => !(u && u.kind === kind && String(u.ref) === String(ref))); }
/** Did what makes the person the person change (face/body facts, the references, the lock, the seed)? */
function identityChanged(before, after) {
  const a = profileOf(before); const b = profileOf(after);
  const why = [];
  if (!same(a.identity_text, b.identity_text)) why.push('identity');
  if (APPEARANCE_KEYS.some((k) => !same(a.appearance[k], b.appearance[k]))) why.push('appearance');
  if (!same(nameOf(before), nameOf(after))) why.push('name');
  const ra = mainRef(before); const rb = mainRef(after);
  if ((ra && ra.path) !== (rb && rb.path)) why.push('reference');
  const la = (before && before.look) || {}; const lb = (after && after.look) || {};
  if (String(la.lock_id || '') !== String(lb.lock_id || '')) why.push('lock');
  if (Number(la.seed) !== Number(lb.seed)) why.push('seed');
  return { changed: why.length > 0, why };
}
/** "Identity changed → update these places?": one entry per place, with the av:* call that updates it. */
function placesToUpdate(av) {
  const out = [];
  for (const u of (Array.isArray(av && av.used_in) ? av.used_in : [])) {
    if (!isObj(u)) continue;
    if (u.kind === 'book') { const [pid, branch, ...rest] = String(u.ref).split('/'); out.push({ kind: 'book', ref: u.ref, label: u.label || 'a book', channel: 'av:use-book', payload: { id: av.id, pid, branch, rid: rest.join('/') }, words: `📖 ${u.label || 'a book'}: the character's look, pictures and lock` }); }
    else if (u.kind === 'youtube') out.push({ kind: 'youtube', ref: u.ref, label: u.label || 'a channel', channel: 'av:use-youtube', payload: { id: av.id, channel_id: u.ref }, words: `📺 ${u.label || 'a channel'}: the host's look, lock and reference` });
    else out.push({ kind: u.kind, ref: u.ref, label: u.label || '', channel: null, payload: null, words: `${u.kind === 'video' ? '🎬' : '🎨'} ${u.label || 'a picture'}: made already — make it again to show the new look` });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- for av-main.js
/**
 * The behaviour of the "use" channels, for av-main.js (core) to install with ipcMain.handle:
 *   av:use-book    { id, pid, branch?, rid?, apply?: [keys], preview?, renders?: [{render_id, slot}], book_title? }
 *   av:from-book   { pid, branch?, rid } → { avatar draft } · { pid, list: true } → the book's characters · {} → the books
 *   av:use-youtube { id, channel_id, apply?, preview?, channel_name? }
 *   av:animate     { id, render_id, seconds?, prompt? }
 * deps: { get(id) → avatar, save(avatar) → avatar (merges used_in), akowe: () → akoweApi, yt: { call }, library: () → sd-library,
 *         look?: av-look, video: () → video-api, dir(id) → the avatar's folder, log, now }
 */
function ipcHandlers(deps) {
  const d = deps || {};
  const lib = () => { try { return typeof d.library === 'function' ? d.library() : d.library || null; } catch (_) { return null; } };
  const akowe = () => { try { return typeof d.akowe === 'function' ? d.akowe() : d.akowe || null; } catch (_) { return null; } };
  async function avatarOf(p) {
    const id = String((p && (p.id || p.avatar_id)) || '');
    if (!id) return null;
    try { return await d.get(id); } catch (_) { return null; }
  }
  async function remember(av, entry) {
    if (!entry || typeof d.save !== 'function') return;
    try { await d.save(Object.assign({}, av, { used_in: markUsed(av, entry) })); } catch (_) { /* the work itself is done */ }
  }
  return {
    'av:use-book': async (p) => {
      const av = await avatarOf(p); if (!av) return { ok: false, error: 'NO_AVATAR', message: 'That avatar was not found.' };
      const r = await toBook(av, { pid: p.pid, branch: p.branch, rid: p.rid, apply: p.apply, preview: p.preview === true, renders: p.renders, bookTitle: p.book_title, akoweApi: akowe(), library: lib(), look: d.look, log: d.log, now: d.now });
      if (r.ok && !r.preview) await remember(av, r.used_in);
      return r;
    },
    'av:from-book': async (p) => {
      const q = p || {};
      if (!q.pid) return listBooks({ akoweApi: akowe() });
      if (q.list || !q.rid) return listBookCharacters({ pid: q.pid, branch: q.branch, akoweApi: akowe() });
      const dir = typeof d.tmpDir === 'function' ? d.tmpDir() : undefined;
      return fromBook({ pid: q.pid, branch: q.branch, rid: q.rid, bookTitle: q.book_title, akoweApi: akowe(), dir, log: d.log, now: d.now });
    },
    'av:use-youtube': async (p) => {
      const av = await avatarOf(p); if (!av) return { ok: false, error: 'NO_AVATAR', message: 'That avatar was not found.' };
      const r = await toYouTubeHost(av, { channel_id: p.channel_id, apply: p.apply, preview: p.preview === true, channelName: p.channel_name, yt: d.yt, library: lib(), log: d.log, now: d.now });
      if (r.ok && !r.preview) await remember(av, r.used_in);
      return r;
    },
    'av:animate': async (p) => {
      const av = await avatarOf(p); if (!av) return { ok: false, error: 'NO_AVATAR', message: 'That avatar was not found.' };
      const video = (() => { try { return typeof d.video === 'function' ? d.video() : d.video; } catch (_) { return null; } })();
      const r = await animate(av, p.render_id, { seconds: p.seconds, prompt: p.prompt }, { video, library: lib(), log: d.log, now: d.now });
      if (r.ok) await remember(av, r.used_in);
      return r;
    },
  };
}

module.exports = {
  toBook, fromBook, listBooks, listBookCharacters, toYouTubeHost, animate, markUsed, forgetUsed, identityChanged, placesToUpdate, ipcHandlers,
  akoweHttp, planBook, recordFrom, lookText, viewSlot, mimeOf,
  APPEARANCE_KEYS, SHEET_TEXT, VOICE_TEXT, VOICE_LISTS, RECORD_KEYS, ART_SLOTS, LABEL,
};
