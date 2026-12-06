'use strict';
/*
 * av-store.js — 🧑‍🎨 Avatars: the library of avatars (character profiles with a locked look), saved as JSON files.
 *
 *   <root>/                         root = "stuff and thing"/avatars (main.js passes it; tests pass a temp folder)
 *     <avatar id>/
 *       avatar.json                 the avatar (shape below)
 *       refs/                       face / body reference pictures (front, three-quarter, side; candidates too)
 *       renders/                    every picture made of this avatar (av-look.js writes them here)
 *     .removed/<avatar id>-<time>/  a removed avatar is moved here, never deleted outright
 *
 * The avatar:
 *   { id, name, created_at, updated_at,
 *     profile: { identity:{name, age, pronouns, role, origin}, appearance:{physique, face, eyes, hair, skin, markings,
 *                anatomy, clothing, accessories, posture, gait, presence}, traits:[], background, goals,
 *                sheet:{wants, needs, fear, secret, false_belief, stress, never_say, private_memory, change_limits,
 *                       own_wish, must_show:[], relationships:[{with, tension, history}]},
 *                voice:{rhythm, register, under_pressure, talks_around, deflects, vocabulary:[], phrases:[],
 *                       never_words:[], habits:[], samples:[]},
 *                identity_text, changeable_text },
 *     sources: { '<field path>': 'user' | 'chatgpt' | 'claude' | 'gemini' | 'local' },   who wrote each field
 *     plan: { pitches:[{who, profile}], votes:[…], method, at },
 *     look: { lock_id, refs:[{path, view, main, consent?}], seed, method, checkpoint },
 *     wardrobe:[{id, name, text}], poses:[{id, name, text, pose_image?}], places:[{id, name, text}],
 *     renders:[{id, path, at, outfit, pose, place, expression, camera, method, same:{score, by, ok}}],
 *     used_in:[{kind:'book'|'youtube'|'images'|'video', ref, label, at}] }
 *
 * The field vocabulary is Akọwe's (akowe/forge.py APPEARANCE_KEYS + gait/presence, akowe/characters.py SHEET_FIELDS
 * and the voice card), so an avatar goes into a book without loss. The user's own words are never overwritten by an
 * AI: mergeProfile() skips every field whose source is 'user'.
 * Every write goes to a temp file first and is renamed over the old one (the old one kept as .bak).
 * Pure Node (no Electron). Logs carry ids, codes and counts only — never profile text.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const WRITERS = Object.freeze(['user', 'chatgpt', 'claude', 'gemini', 'local']);
const WHO_LABEL = Object.freeze({ user: 'You', chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', local: 'Alfred\'s local AI' });
const PRESET_KINDS = Object.freeze(['wardrobe', 'poses', 'places']);
const USE_KINDS = Object.freeze(['book', 'youtube', 'images', 'video']);
const REF_VIEWS = Object.freeze(['front', 'three-quarter', 'side', 'body', 'other']);

const IDENTITY_KEYS = Object.freeze(['name', 'age', 'pronouns', 'role', 'origin']);
const APPEARANCE_KEYS = Object.freeze(['physique', 'face', 'eyes', 'hair', 'skin', 'markings', 'anatomy', 'clothing', 'accessories', 'posture', 'gait', 'presence']);
const SHEET_TEXT = Object.freeze(['wants', 'needs', 'fear', 'secret', 'false_belief', 'stress', 'never_say', 'private_memory', 'change_limits', 'own_wish']);
const VOICE_TEXT = Object.freeze(['rhythm', 'register', 'under_pressure', 'talks_around', 'deflects']);
const VOICE_LISTS = Object.freeze({ vocabulary: 12, phrases: 6, never_words: 12, habits: 6, samples: 3 });
const LIMIT = { short: 200, text: 1200, long: 4000, item: 160, sample: 240 };

const GROUPS = Object.freeze([
  { key: 'identity', label: '🪪 Identity' },
  { key: 'appearance', label: '👤 Appearance' },
  { key: 'personality', label: '💭 Personality' },
  { key: 'background', label: '📜 Background & goals' },
  { key: 'sheet', label: '📋 Character sheet' },
  { key: 'voice', label: '🗣 Voice card' },
  { key: 'lock', label: '🔒 Never changes · ✨ can change' },
]);

/* Every profile field: path, group, plain label, help, kind (short | text | long | list | rels), and for appearance
   whether it belongs to the locked look (🔒) or may change between pictures (✨). The UI builds the editor from this. */
const F = (p, group, label, help, kind = 'text', extra = {}) => Object.assign({ path: p, group, label, help, kind }, extra);
const FIELDS = Object.freeze([
  F('identity.name', 'identity', 'Name', 'What they are called.', 'short'),
  F('identity.age', 'identity', 'Age', 'A number or words (early thirties, ageless…).', 'short'),
  F('identity.pronouns', 'identity', 'Pronouns', 'she/her, he/him, they/them…', 'short'),
  F('identity.role', 'identity', 'Role or job', 'What they do, or their part in a story.', 'short'),
  F('identity.origin', 'identity', 'Where they come from', 'Place, culture, era.', 'short'),
  F('appearance.physique', 'appearance', 'Body and build', 'Height, build, how they carry weight.', 'text', { locked: true }),
  F('appearance.face', 'appearance', 'Face', 'Face shape, nose, mouth, jaw, brows — what makes the face theirs.', 'text', { locked: true }),
  F('appearance.eyes', 'appearance', 'Eyes', 'Colour, shape, how they look at people.', 'text', { locked: true }),
  F('appearance.hair', 'appearance', 'Hair', 'Colour and texture (the style can change).', 'text', { locked: true }),
  F('appearance.skin', 'appearance', 'Skin', 'Tone, texture, freckles.', 'text', { locked: true }),
  F('appearance.markings', 'appearance', 'Marks and scars', 'Scars, tattoos, birthmarks — they stay on every picture.', 'text', { locked: true }),
  F('appearance.anatomy', 'appearance', 'Anything unusual about the body', 'A missing finger, wings, a prosthetic…', 'text', { locked: true }),
  F('appearance.clothing', 'appearance', 'Usual clothes', 'What they normally wear (outfits change per picture).', 'text', { locked: false }),
  F('appearance.accessories', 'appearance', 'Accessories', 'Glasses, jewellery, a bag, a weapon…', 'text', { locked: false }),
  F('appearance.posture', 'appearance', 'Posture', 'How they stand and sit.', 'text', { locked: false }),
  F('appearance.gait', 'appearance', 'How they move', 'Walk, gestures, speed.', 'text', { locked: false }),
  F('appearance.presence', 'appearance', 'Expressions and presence', 'Their usual expression and the feeling they give off.', 'text', { locked: false }),
  F('traits', 'personality', 'Traits', 'A few words, one per line (curious, stubborn, kind to animals…).', 'list', { max: 12 }),
  F('background', 'background', 'Background', 'Where they have been and what happened to them.', 'long'),
  F('goals', 'background', 'Goals', 'What they are working towards.', 'long'),
  F('sheet.wants', 'sheet', 'What they want', 'The goal they know they are chasing, in their own terms.'),
  F('sheet.needs', 'sheet', 'What they really need', 'What would actually help them — often not what they want.'),
  F('sheet.fear', 'sheet', 'What they fear', 'The fear that bends their choices.'),
  F('sheet.secret', 'sheet', 'What they hide', 'A secret that shapes what they avoid.'),
  F('sheet.false_belief', 'sheet', 'What they wrongly believe', 'A belief about themselves or the world that is not true.'),
  F('sheet.stress', 'sheet', 'Under pressure they…', 'Lie, joke, go quiet, attack, bargain, run…'),
  F('sheet.never_say', 'sheet', 'What they would never say out loud', 'The sentence they will not say.'),
  F('sheet.private_memory', 'sheet', 'A private memory', 'One concrete memory only they carry.'),
  F('sheet.change_limits', 'sheet', 'How far they can change', 'What they can learn, and what they will never change.'),
  F('sheet.own_wish', 'sheet', 'Their own wish', 'Something they want for themselves, not about anyone else.'),
  F('sheet.must_show', 'sheet', 'Must be seen', 'Details a reader or viewer must see somewhere, one per line.', 'list', { max: 5 }),
  F('sheet.relationships', 'sheet', 'Relationships', 'One per line: who — tension — history.', 'rels', { max: 8 }),
  F('voice.rhythm', 'voice', 'Sentence rhythm', 'Short and blunt, long and wandering, clipped questions…'),
  F('voice.register', 'voice', 'Register', 'Formal, plain, slangy, old-fashioned, technical…'),
  F('voice.under_pressure', 'voice', 'Speech under fear, anger or grief', 'How the way they talk changes when it matters.'),
  F('voice.talks_around', 'voice', 'What they talk around', 'The thing they never name directly.'),
  F('voice.deflects', 'voice', 'How they dodge a question', 'A joke, a counter-question, silence, sudden anger…'),
  F('voice.vocabulary', 'voice', 'Their words', 'Words from their job, era and place, one per line.', 'list', { max: VOICE_LISTS.vocabulary }),
  F('voice.phrases', 'voice', 'Favourite phrases', 'Things they say again and again, one per line.', 'list', { max: VOICE_LISTS.phrases }),
  F('voice.never_words', 'voice', 'Words they would never use', 'One per line.', 'list', { max: VOICE_LISTS.never_words }),
  F('voice.habits', 'voice', 'Habits in conversation', 'One per line.', 'list', { max: VOICE_LISTS.habits }),
  F('voice.samples', 'voice', 'Sample lines', 'Two or three short lines in their voice, one per line.', 'list', { max: VOICE_LISTS.samples }),
  F('identity_text', 'lock', '🔒 Never changes', 'The face and body facts every picture must keep (face shape, eye colour, scars, build…).', 'long'),
  F('changeable_text', 'lock', '✨ Can change', 'What may change between pictures (outfit, hair style, make-up, accessories…).', 'long'),
]);
const FIELD_BY_PATH = Object.freeze(Object.fromEntries(FIELDS.map((f) => [f.path, f])));
const PATHS = Object.freeze(FIELDS.map((f) => f.path));

function nowIso(now) { return new Date(now()).toISOString(); }
function rid(n = 4) { return crypto.randomBytes(n).toString('hex'); }
function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function str(v, max) { if (v == null || typeof v === 'boolean' || typeof v === 'object') return ''; return String(v).replace(/\u0000/g, '').replace(/\r\n?/g, '\n').trim().slice(0, max); }
function safeId(id) { return typeof id === 'string' && /^av-[a-z0-9-]{4,60}$/.test(id) ? id : null; }

// ------------------------------------------------------------------ the profile
function limitOf(f) { return f.kind === 'short' ? LIMIT.short : f.kind === 'long' ? LIMIT.long : LIMIT.text; }
function toList(v, max, itemMax) {
  // text: one item per line (or per ';'); a single line without either is split on commas ("curious, stubborn")
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? (/[\n;]/.test(v) ? v.split(/\n|;/) : v.split(',')) : [];
  return arr.map((x) => str(x, itemMax)).filter(Boolean).slice(0, max);
}
function toRels(v, max) {
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : [];
  const out = [];
  for (const r of arr) {
    if (isObj(r)) { const o = { with: str(r.with || r.name, 120), tension: str(r.tension, 400), history: str(r.history, 400) }; if (o.with) out.push(o); continue; }
    const parts = String(r || '').split(/\s+[—–-]\s+/);
    const o = { with: str(parts[0], 120), tension: str(parts[1], 400), history: str(parts.slice(2).join(' — '), 400) };
    if (o.with) out.push(o);
  }
  return out.slice(0, max);
}
function getPath(obj, p) { let o = obj; for (const k of p.split('.')) { if (!isObj(o)) return undefined; o = o[k]; } return o; }
function setPath(obj, p, v) { const ks = p.split('.'); let o = obj; for (const k of ks.slice(0, -1)) { if (!isObj(o[k])) o[k] = {}; o = o[k]; } o[ks[ks.length - 1]] = v; }
function cleanValue(p, v) {
  const f = FIELD_BY_PATH[p];
  if (!f) return undefined;
  if (f.kind === 'list') return toList(v, f.max || 12, p === 'voice.samples' ? LIMIT.sample : LIMIT.item);
  if (f.kind === 'rels') return toRels(v, f.max || 8);
  if (Array.isArray(v)) return str(v.map((x) => str(x, LIMIT.item)).filter(Boolean).join('; '), limitOf(f));
  return str(v, limitOf(f));
}
function isEmpty(v) { return v == null || v === '' || (Array.isArray(v) && !v.length); }
function emptyProfile() {
  const p = {};
  for (const f of FIELDS) setPath(p, f.path, f.kind === 'list' || f.kind === 'rels' ? [] : '');
  return p;
}
/** Any object (an AI's answer, the window's form, an old file) → a clean profile with every field present. */
function normalizeProfile(raw) {
  const src = isObj(raw) ? raw : {};
  const alias = {
    'identity.name': [src.name], 'identity.age': [src.age], 'identity.pronouns': [src.pronouns], 'identity.role': [src.role, src.occupation], 'identity.origin': [src.origin],
    'sheet.relationships': [src.relationships], 'sheet.must_show': [src.must_show], 'voice.samples': [src.samples],
    identity_text: [src.never_changes, src.identity_description], changeable_text: [src.can_change],
  };
  const p = emptyProfile();
  for (const f of FIELDS) {
    let v = getPath(src, f.path);
    if (isEmpty(v) && f.path.startsWith('sheet.')) v = getPath(src, `character_sheet.${f.path.slice(6)}`);
    if (isEmpty(v) && f.path.startsWith('voice.')) v = getPath(src, `voice_card.${f.path.slice(6)}`);
    if (isEmpty(v) && f.path.startsWith('appearance.') && isObj(src.appearance) === false) v = src[f.path.slice(11)];
    if (isEmpty(v) && alias[f.path]) v = alias[f.path].find((x) => !isEmpty(x));
    const c = cleanValue(f.path, v);
    if (c !== undefined) setPath(p, f.path, c);
  }
  return p;
}
/** profile → { path: value } of the non-empty fields. */
function flatten(profile) {
  const out = {};
  for (const p of PATHS) { const v = getPath(profile, p); if (!isEmpty(v)) out[p] = v; }
  return out;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/**
 * Put `incoming` into `current` as written by `who`. An AI never overwrites a field the user wrote (source 'user'
 * and not empty); the user overwrites anything. Only the fields present (non-empty) in `incoming` are touched,
 * unless opts.clear lists paths to empty. → { profile, sources, changed:[paths], kept:[paths the user wrote] }
 */
function mergeProfile(current, sources, incoming, who, opts = {}) {
  const profile = normalizeProfile(current);
  const src = Object.assign({}, isObj(sources) ? sources : {});
  const inc = normalizeProfile(incoming);
  const changed = [], kept = [];
  for (const p of PATHS) {
    const v = getPath(inc, p);
    const clear = Array.isArray(opts.clear) && opts.clear.includes(p);
    if (isEmpty(v) && !clear) continue;
    const cur = getPath(profile, p);
    if (who !== 'user' && src[p] === 'user' && !isEmpty(cur)) { if (!same(cur, v)) kept.push(p); continue; }
    if (same(cur, v) && src[p]) continue;
    setPath(profile, p, isEmpty(v) ? cleanValue(p, '') : v);
    if (isEmpty(v)) delete src[p]; else src[p] = who;
    changed.push(p);
  }
  return { profile, sources: src, changed, kept };
}
/** The fields of `form` (the window's whole profile) that differ from `current` → the user wrote them. */
function userEdits(current, form) {
  const cur = normalizeProfile(current), next = normalizeProfile(form);
  const set = {}, clear = [];
  for (const p of PATHS) { const a = getPath(cur, p), b = getPath(next, p); if (same(a, b)) continue; if (isEmpty(b)) clear.push(p); else setPath(set, p, b); }
  return { set, clear };
}
function missingFields(profile) { return PATHS.filter((p) => isEmpty(getPath(profile, p))); }

// ------------------------------------------------------------------ the rest of an avatar
function cleanPreset(kind, x, fallbackId) {
  if (!isObj(x)) return null;
  const o = { id: /^[a-z0-9-]{1,40}$/.test(String(x.id || '')) ? String(x.id) : fallbackId || `p-${rid(3)}`, name: str(x.name, 80), text: str(x.text, 1200) };
  if (!o.name && o.text) o.name = o.text.split(/[,.\n]/)[0].slice(0, 60);
  if (!o.name || (!o.text && !(kind === 'poses' && x.pose_image))) return null;
  if (kind === 'poses' && x.pose_image) o.pose_image = str(x.pose_image, 1000);
  return o;
}
function cleanRef(x) {
  if (!isObj(x) || !x.path) return null;
  const o = { path: str(x.path, 1000), view: REF_VIEWS.includes(x.view) ? x.view : 'other', main: !!x.main };
  if (x.consent) o.consent = true;
  if (x.own) o.own = true; // a picture the user brought (a real photo needs consent)
  if (x.at) o.at = str(x.at, 40);
  return o;
}
function cleanRender(x) {
  if (!isObj(x) || !x.path) return null;
  const o = { id: str(x.id, 40) || `r-${rid(4)}`, path: str(x.path, 1000), at: str(x.at, 40) };
  for (const k of ['outfit', 'pose', 'place', 'expression', 'camera', 'lighting', 'style', 'aspect', 'method']) if (x[k] != null) o[k] = str(x[k], 600);
  if (x.seed != null && Number.isFinite(Number(x.seed))) o.seed = Number(x.seed);
  if (isObj(x.same)) o.same = { score: x.same.score != null && x.same.score !== '' && Number.isFinite(Number(x.same.score)) ? Math.max(0, Math.min(1, Number(x.same.score))) : null, by: str(x.same.by, 40), ok: x.same.ok === true ? true : x.same.ok === false ? false : null };
  if (x.rerolled) o.rerolled = true;
  if (x.video) o.video = str(x.video, 1000);
  // 🗂 av-sheets: which set a picture belongs to (expressions, lookbook, shoot, sheet, group, cutout …), the picture it came from, the others in a group picture
  if (x.set && /^[a-z][a-z0-9-]{0,39}$/.test(String(x.set))) o.set = String(x.set);
  if (x.from) o.from = str(x.from, 40);
  if (Array.isArray(x.group)) o.group = x.group.map((g) => safeId(g)).filter(Boolean).slice(0, 8);
  return o;
}
function cleanUse(x) {
  if (!isObj(x) || !USE_KINDS.includes(x.kind) || !x.ref) return null;
  return { kind: x.kind, ref: str(x.ref, 200), label: str(x.label, 200), at: str(x.at, 40) };
}
function cleanLook(x) {
  const l = isObj(x) ? x : {};
  return {
    lock_id: str(l.lock_id, 120) || null, refs: (Array.isArray(l.refs) ? l.refs : []).map(cleanRef).filter(Boolean).slice(0, 40),
    seed: Number.isFinite(Number(l.seed)) && l.seed !== null && l.seed !== '' ? Number(l.seed) : null, method: str(l.method, 60) || null, checkpoint: str(l.checkpoint, 300) || null,
  };
}
function cleanSources(x) { const o = {}; if (isObj(x)) for (const [k, v] of Object.entries(x)) if (FIELD_BY_PATH[k] && WRITERS.includes(v)) o[k] = v; return o; }
function cleanAvatar(raw) {
  const a = isObj(raw) ? raw : {};
  const profile = normalizeProfile(a.profile);
  const out = {
    id: a.id, name: str(a.name, 120) || profile.identity.name || 'New avatar', created_at: a.created_at || null, updated_at: a.updated_at || null,
    profile, sources: cleanSources(a.sources),
    plan: isObj(a.plan) ? a.plan : null,
    look: cleanLook(a.look),
    wardrobe: [], poses: [], places: [],
    renders: (Array.isArray(a.renders) ? a.renders : []).map(cleanRender).filter(Boolean).slice(-500),
    used_in: (Array.isArray(a.used_in) ? a.used_in : []).map(cleanUse).filter(Boolean).slice(0, 200),
  };
  // 🗂 life stages (av-sheets): a variant knows whom it is a stage of; the original lists its stages
  if (isObj(a.stage) && safeId(a.stage.of)) out.stage = { of: a.stage.of, age: str(a.stage.age, 40), label: str(a.stage.label, 60) };
  if (Array.isArray(a.stages)) out.stages = a.stages.filter((x) => isObj(x) && safeId(x.id)).map((x) => ({ id: x.id, age: str(x.age, 40), label: str(x.label, 60) })).slice(0, 12);
  for (const k of PRESET_KINDS) out[k] = (Array.isArray(a[k]) ? a[k] : []).map((x) => cleanPreset(k, x)).filter(Boolean).slice(0, 100);
  return out;
}

// ------------------------------------------------------------------ safe JSON files
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${rid(3)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  try { if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`); } catch (_) {}
  fs.renameSync(tmp, file);
}
function readJson(file) {
  for (const f of [file, `${file}.bak`]) { try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); if (isObj(v)) return v; } catch (_) {} }
  return null;
}

/** createAvStore({ root, log?, now? }) */
function createAvStore({ root, log = () => {}, now = () => Date.now() } = {}) {
  if (!root) throw new Error('av-store needs a root folder');
  const listeners = new Set();
  const emit = (what, data) => { for (const fn of listeners) { try { fn(what, data); } catch (_) {} } };
  const dir = (id) => (safeId(id) ? path.join(root, id) : null);
  const file = (id) => (dir(id) ? path.join(dir(id), 'avatar.json') : null);
  const err = (error, message) => ({ ok: false, error, message });
  const NOT_FOUND = () => err('NO_AVATAR', 'That avatar was not found.');

  function get(id) {
    const f = file(id);
    if (!f) return null;
    const raw = readJson(f);
    if (!raw) return null;
    const a = cleanAvatar(Object.assign({}, raw, { id }));
    return a;
  }
  const writeHooks = new Set(); // onWrite(fn(before | null, after)): av-keep.js keeps the history from it
  function write(a) {
    a.updated_at = nowIso(now);
    const prev = writeHooks.size ? readJson(file(a.id)) : null;
    writeJson(file(a.id), a);
    for (const fn of writeHooks) { try { fn(prev ? cleanAvatar(Object.assign({}, prev, { id: a.id })) : null, a); } catch (_) {} }
    emit('avatar', { id: a.id });
    return a;
  }
  function list() {
    let names = [];
    try { names = fs.readdirSync(root); } catch (_) { return []; }
    const out = [];
    for (const n of names) { if (!safeId(n)) continue; const a = get(n); if (a) out.push(a); }
    return out.sort((x, y) => String(y.updated_at || '').localeCompare(String(x.updated_at || '')));
  }
  function summary(a) {
    const main = a.look.refs.find((r) => r.main) || a.look.refs[0] || null;
    const last = a.renders[a.renders.length - 1] || null;
    return {
      id: a.id, name: a.name, role: a.profile.identity.role, created_at: a.created_at, updated_at: a.updated_at,
      picture: main ? main.path : last ? last.path : null, renders: a.renders.length, refs: a.look.refs.length,
      used_in: a.used_in.length, filled: PATHS.length - missingFields(a.profile).length, fields: PATHS.length, method: a.look.method,
    };
  }
  /** a new avatar; profile fields given here are the user's (unless opts.by says otherwise) */
  function create(draft = {}, opts = {}) {
    const by = WRITERS.includes(opts.by) ? opts.by : 'user';
    const d = isObj(draft) ? draft : {};
    const name = str(d.name, 120) || str(getPath(d, 'profile.identity.name'), 120);
    const id = `av-${rid(5)}`; // (no name in the id: ids go into the logs)
    const m = mergeProfile(emptyProfile(), {}, Object.assign({}, d.profile || {}, name && isEmpty(getPath(d, 'profile.identity.name')) ? { identity: Object.assign({}, (d.profile && d.profile.identity) || {}, { name }) } : {}), by);
    const sources = Object.assign(m.sources, isObj(opts.sources) ? cleanSources(opts.sources) : {});
    const a = cleanAvatar(Object.assign({}, d, { id, name: name || 'New avatar', created_at: nowIso(now), profile: m.profile, sources }));
    fs.mkdirSync(path.join(dir(id), 'refs'), { recursive: true });
    fs.mkdirSync(path.join(dir(id), 'renders'), { recursive: true });
    write(a);
    log('av-store', { step: 'create', id, fields: Object.keys(flatten(a.profile)).length });
    return { ok: true, created: true, avatar: a };
  }
  /** change an avatar with fn(avatar) → avatar | {ok:false…} */
  function update(id, fn) {
    const a = get(id);
    if (!a) return NOT_FOUND();
    const r = fn(a);
    if (r && r.ok === false) return r;
    const out = cleanAvatar(Object.assign({}, r || a, { id: a.id, created_at: a.created_at }));
    write(out);
    return { ok: true, avatar: out };
  }
  /**
   * The window's save: { name?, profile? (the whole form: the fields that changed become the user's), take? {path, from},
   * look?, wardrobe?/poses?/places? (whole lists) }. An AI's profile goes through applyProfile(…, who) instead.
   */
  function save(id, patch = {}) {
    const p = isObj(patch) ? patch : {};
    let changed = [];
    const r = update(id, (a) => {
      if (p.name != null && str(p.name, 120)) a.name = str(p.name, 120);
      if (isObj(p.profile)) {
        const ed = userEdits(a.profile, p.profile);
        const m = mergeProfile(a.profile, a.sources, ed.set, 'user', { clear: ed.clear });
        a.profile = m.profile; a.sources = m.sources; changed = m.changed;
      }
      if (isObj(p.take)) {
        const fp = String(p.take.path || '');
        const pitch = a.plan && Array.isArray(a.plan.pitches) ? a.plan.pitches.find((x) => x && x.who === p.take.from && isObj(x.profile)) : null;
        if (!FIELD_BY_PATH[fp]) return err('BAD_FIELD', 'That field is not part of an avatar.');
        if (!pitch) return err('NO_PITCH', 'That suggestion is not there any more — plan again.');
        const v = getPath(normalizeProfile(pitch.profile), fp);
        if (isEmpty(v)) return err('EMPTY', 'That suggestion left this field empty.');
        setPath(a.profile, fp, v);
        a.sources[fp] = WRITERS.includes(pitch.who) ? pitch.who : 'user'; // the user chose it; the words are the AI's
        changed = [fp];
      }
      if (isObj(p.look)) a.look = cleanLook(Object.assign({}, a.look, p.look));
      for (const k of PRESET_KINDS) if (Array.isArray(p[k])) a[k] = p[k];
      if (a.profile.identity.name && (!a.name || a.name === 'New avatar')) a.name = a.profile.identity.name;
      return a;
    });
    if (r.ok) { r.changed = changed; log('av-store', { step: 'save', id, changed: changed.length }); }
    return r;
  }
  /** an AI's (or the user's) profile into the avatar, never over the user's words */
  function applyProfile(id, incoming, who, extra = {}) {
    let res = null;
    const r = update(id, (a) => {
      const m = mergeProfile(a.profile, a.sources, incoming, who);
      if (isObj(extra.sources) && who !== 'user') { // per-field credit (a merged plan: each field from whoever wrote it)
        for (const p of m.changed) if (WRITERS.includes(extra.sources[p]) && extra.sources[p] !== 'user') m.sources[p] = extra.sources[p];
      }
      a.profile = m.profile; a.sources = m.sources;
      if (extra.plan) a.plan = extra.plan;
      if (a.profile.identity.name && (!a.name || a.name === 'New avatar')) a.name = a.profile.identity.name;
      res = m;
      return a;
    });
    if (r.ok) { r.changed = res.changed; r.kept = res.kept; log('av-store', { step: 'apply', id, who, changed: res.changed.length, kept: res.kept.length }); }
    return r;
  }
  function remove(id) {
    const d = dir(id);
    if (!d || !fs.existsSync(path.join(d, 'avatar.json'))) return NOT_FOUND();
    const to = path.join(root, '.removed', `${id}-${Date.now()}`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try { fs.renameSync(d, to); } catch (_) { fs.cpSync(d, to, { recursive: true }); fs.rmSync(d, { recursive: true, force: true }); }
    emit('removed', { id });
    log('av-store', { step: 'remove', id });
    return { ok: true, removed: id, kept_in: to };
  }
  function savePreset(id, kind, preset) {
    if (!PRESET_KINDS.includes(kind)) return err('BAD_KIND', 'Presets are wardrobe, poses or places.');
    let saved = null;
    const r = update(id, (a) => {
      const p = cleanPreset(kind, preset);
      if (!p) return err('EMPTY', 'Give it a name and a description.');
      const i = a[kind].findIndex((x) => x.id === p.id);
      if (i >= 0) a[kind][i] = p; else a[kind].push(p);
      saved = p;
      return a;
    });
    return r.ok ? Object.assign(r, { preset: saved }) : r;
  }
  function removePreset(id, kind, presetId) {
    if (!PRESET_KINDS.includes(kind)) return err('BAD_KIND', 'Presets are wardrobe, poses or places.');
    return update(id, (a) => {
      const n = a[kind].length;
      a[kind] = a[kind].filter((x) => x.id !== presetId);
      return a[kind].length === n ? err('NO_PRESET', 'That preset was not found.') : a;
    });
  }
  function addRef(id, ref) { return update(id, (a) => { const r = cleanRef(Object.assign({ at: nowIso(now) }, ref)); if (!r) return err('BAD_REF', 'That picture could not be used.'); a.look.refs = a.look.refs.filter((x) => x.path !== r.path).concat(r); return a; }); }
  /** mark a reference as the main one for its view (or not), or take it out */
  function setRef(id, refPath, { view, main, remove: rm } = {}) {
    return update(id, (a) => {
      const r = a.look.refs.find((x) => x.path === refPath);
      if (!r) return err('NO_REF', 'That reference picture was not found.');
      if (rm) { a.look.refs = a.look.refs.filter((x) => x !== r); return a; }
      if (view && REF_VIEWS.includes(view)) r.view = view;
      if (main != null) { if (main) for (const x of a.look.refs) if (x.view === r.view) x.main = false; r.main = !!main; }
      return a;
    });
  }
  function addRender(id, render) {
    let saved = null;
    const r = update(id, (a) => { const x = cleanRender(Object.assign({ at: nowIso(now) }, render)); if (!x) return err('BAD_RENDER', 'That picture could not be saved.'); a.renders.push(x); saved = x; return a; });
    return r.ok ? Object.assign(r, { render: saved }) : r;
  }
  function updateRender(id, renderId, patch) {
    return update(id, (a) => { const i = a.renders.findIndex((x) => x.id === renderId); if (i < 0) return err('NO_RENDER', 'That picture was not found.'); a.renders[i] = cleanRender(Object.assign({}, a.renders[i], patch)); return a; });
  }
  function addUse(id, use) {
    return update(id, (a) => {
      const u = cleanUse(Object.assign({ at: nowIso(now) }, use));
      if (!u) return err('BAD_USE', 'That place could not be recorded.');
      a.used_in = a.used_in.filter((x) => !(x.kind === u.kind && x.ref === u.ref)).concat(u);
      return a;
    });
  }
  function removeUse(id, kind, ref) { return update(id, (a) => { a.used_in = a.used_in.filter((x) => !(x.kind === kind && x.ref === ref)); return a; }); }
  function setLook(id, look) { return update(id, (a) => { a.look = cleanLook(Object.assign({}, a.look, look)); return a; }); }

  return {
    root, dir, refsDir: (id) => (dir(id) ? path.join(dir(id), 'refs') : null), rendersDir: (id) => (dir(id) ? path.join(dir(id), 'renders') : null),
    list, get, summary, create, save, update, applyProfile, remove, savePreset, removePreset, addRef, setRef, addRender, updateRender, addUse, removeUse, setLook,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    onWrite: (fn) => { writeHooks.add(fn); return () => writeHooks.delete(fn); },
  };
}

module.exports = {
  createAvStore, normalizeProfile, emptyProfile, mergeProfile, userEdits, flatten, missingFields, getPath, setPath, cleanValue, cleanAvatar, safeId, isEmpty,
  FIELDS, FIELD_BY_PATH, PATHS, GROUPS, WRITERS, WHO_LABEL, PRESET_KINDS, USE_KINDS, REF_VIEWS,
  IDENTITY_KEYS, APPEARANCE_KEYS, SHEET_TEXT, VOICE_TEXT, VOICE_LISTS,
};
