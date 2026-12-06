'use strict';
/*
 * av-check.js — 🧑‍🎨 the consistency check: does the avatar contradict itself?
 *
 *   rules(avatar)                  quick checks the app makes itself (no AI): age vs appearance, the 🔒 never-changes
 *                                  text vs the appearance fields (eye / hair colour), 🔒 vs the words of a picture
 *                                  (a render's outfit / place / style asking for other hair or eyes), the sheet vs the
 *                                  voice card (words they never say turning up in their phrases / sample lines)
 *   bookProblems(previewItems)     the linked 📖 book's canon vs the avatar (from av-use's toBook preview: fields that differ)
 *   aiPrompt(avatar, extra)        the prompt for one AI: read the profile (and the book's canon) and list contradictions
 *   parseAi(text, who)             the AI's JSON → problems (only real field paths; a fix only for one field)
 *
 * A problem: { key, kind: 'rule'|'book'|'ai', by, what (plain words), fields: [paths], fix?: { path, value, by } }.
 * Nothing here writes the avatar; av-keep.js applies a fix only when the user clicks it (and credits whoever wrote
 * the new words). Pure Node; no logs of profile text.
 */
const crypto = require('crypto');
const storeLib = require('./av-store');

const { FIELD_BY_PATH, getPath } = storeLib;
const EYE = ['blue', 'green', 'brown', 'grey', 'gray', 'hazel', 'amber', 'black', 'violet', 'golden'];
const HAIR = ['red', 'ginger', 'auburn', 'blonde', 'blond', 'brown', 'brunette', 'black', 'grey', 'gray', 'white', 'silver', 'pink', 'blue', 'green', 'purple', 'bald'];
const NORMAL = { gray: 'grey', blond: 'blonde', ginger: 'red', auburn: 'red', brunette: 'brown', silver: 'grey' };
const CHILD = /\b(child|kid|toddler|little (girl|boy)|baby[- ]faced child|schoolgirl|schoolboy|young child)\b/i;
const ELDER = /\b(wrinkl\w*|elderly|old (man|woman|lady)|liver spots|age spots|stooped with age|aged face)\b/i;
const BEARD = /\b(beard|moustache|mustache|stubble)\b/i;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const txt = (v) => (Array.isArray(v) ? v.join(' ') : v == null ? '' : String(v));
const keyOf = (kind, fields, what) => `${kind}-${crypto.createHash('sha1').update(`${fields.slice().sort().join(',')}|${what}`).digest('hex').slice(0, 10)}`;
const label = (p) => (FIELD_BY_PATH[p] ? FIELD_BY_PATH[p].label : p);
const short = (s, n = 80) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
function problem(kind, what, fields, fix, by) {
  const p = { key: keyOf(kind, fields, what), kind, by: by || 'app', what, fields };
  if (fix) p.fix = fix;
  return p;
}

/** the age as a number when it can be read ("34", "early thirties" → 32, "a child" → 8, "elderly" → 75), else null */
function ageOf(s) {
  const t = String(s || '').toLowerCase();
  const n = /\b(\d{1,3})\b/.exec(t);
  if (n) return Number(n[1]);
  const decades = { teen: 15, twenties: 25, thirties: 35, forties: 45, fifties: 55, sixties: 65, seventies: 75, eighties: 85, nineties: 95 };
  for (const [w, v] of Object.entries(decades)) if (t.includes(w)) return /early/.test(t) ? v - 3 : /late/.test(t) ? v + 3 : v;
  if (/\b(child|kid|little)\b/.test(t)) return 8;
  if (/\b(elderly|old)\b/.test(t)) return 75;
  return null;
}
/** colour words of a kind in a text, normalised (grey/gray, blond/blonde …) */
function colours(text, list, noun) {
  const t = String(text || '').toLowerCase();
  const out = new Set();
  for (const c of list) {
    const re = noun ? new RegExp(`\\b${c}(?:[- ](?:ish|tinted|streaked))?[- ]?(?:\\w+[- ])?${noun}\\b`) : new RegExp(`\\b${c}\\b`);
    if (re.test(t)) out.add(NORMAL[c] || c);
  }
  return out;
}
const disjoint = (a, b) => a.size && b.size && ![...a].some((x) => b.has(x));

function rules(avatar) {
  const a = isObj(avatar) ? avatar : {};
  const p = storeLib.normalizeProfile(a.profile);
  const out = [];
  const look = [p.identity_text, p.appearance.physique, p.appearance.face, p.appearance.hair, p.appearance.skin].map(txt).join(' ');
  // 1. age vs appearance
  const age = ageOf(p.identity.age);
  if (age != null) {
    if (age >= 18 && CHILD.test(look)) out.push(problem('rule', `The age says ${short(p.identity.age, 30)}, but the appearance describes a child.`, ['identity.age', 'identity_text']));
    if (age < 35 && ELDER.test(look)) out.push(problem('rule', `The age says ${short(p.identity.age, 30)}, but the appearance describes an old person (wrinkles, elderly…).`, ['identity.age', 'appearance.face']));
    if (age < 13 && BEARD.test(look)) out.push(problem('rule', `The age says ${short(p.identity.age, 30)}, but the appearance gives them a beard or stubble.`, ['identity.age', 'appearance.face']));
  }
  // 2. 🔒 never changes vs the appearance fields (eye and hair colour)
  const lockEyes = colours(p.identity_text, EYE, 'eyes'), fieldEyes = colours(p.appearance.eyes, EYE);
  if (disjoint(lockEyes, fieldEyes)) {
    const want = [...lockEyes][0];
    out.push(problem('rule', `🔒 Never changes says ${[...lockEyes].join('/')} eyes, but Eyes says ${[...fieldEyes].join('/')}.`, ['identity_text', 'appearance.eyes'],
      { path: 'appearance.eyes', value: recolour(p.appearance.eyes, EYE, want), by: 'app' }));
  }
  const lockHair = colours(p.identity_text, HAIR, 'hair'), fieldHair = colours(p.appearance.hair, HAIR);
  if (disjoint(lockHair, fieldHair)) {
    const want = [...lockHair][0];
    out.push(problem('rule', `🔒 Never changes says ${[...lockHair].join('/')} hair, but Hair says ${[...fieldHair].join('/')}.`, ['identity_text', 'appearance.hair'],
      { path: 'appearance.hair', value: recolour(p.appearance.hair, HAIR, want), by: 'app' }));
  }
  // 3. 🔒 vs the words a picture was made with (and the saved outfits / places)
  const lockedHair = lockHair.size ? lockHair : fieldHair, lockedEyes = lockEyes.size ? lockEyes : fieldEyes;
  const sources = [];
  for (const r of (Array.isArray(a.renders) ? a.renders : []).slice(-80)) sources.push([`a picture (${short([r.outfit, r.place].filter(Boolean).join(', ') || r.id, 50)})`, [r.outfit, r.pose, r.place, r.expression, r.style].map(txt).join(' '), null]);
  for (const k of ['wardrobe', 'places', 'poses']) for (const x of (Array.isArray(a[k]) ? a[k] : [])) sources.push([`the saved ${k === 'wardrobe' ? 'outfit' : k === 'places' ? 'place' : 'pose'} "${short(x.name, 40)}"`, txt(x.text), { kind: k, id: x.id }]);
  for (const [where, words] of sources) {
    const h = colours(words, HAIR, 'hair'), e = colours(words, EYE, 'eyes');
    if (disjoint(lockedHair, h)) out.push(problem('rule', `${where[0].toUpperCase()}${where.slice(1)} asks for ${[...h].join('/')} hair, but the hair never changes (${[...lockedHair].join('/')}).`, ['identity_text']));
    if (disjoint(lockedEyes, e)) out.push(problem('rule', `${where[0].toUpperCase()}${where.slice(1)} asks for ${[...e].join('/')} eyes, but the eyes never change (${[...lockedEyes].join('/')}).`, ['identity_text']));
  }
  // 4. the sheet vs the voice card
  const spoken = [...p.voice.phrases, ...p.voice.samples];
  for (const w of p.voice.never_words) {
    const re = new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    const hit = p.voice.phrases.find((x) => re.test(x));
    if (hit) out.push(problem('rule', `"${short(w, 30)}" is a word they would never use, but it is in their favourite phrase "${short(hit, 60)}".`, ['voice.never_words', 'voice.phrases'], { path: 'voice.phrases', value: p.voice.phrases.filter((x) => x !== hit), by: 'app' }));
    const s = p.voice.samples.find((x) => re.test(x));
    if (s) out.push(problem('rule', `"${short(w, 30)}" is a word they would never use, but a sample line says it.`, ['voice.never_words', 'voice.samples'], { path: 'voice.samples', value: p.voice.samples.filter((x) => x !== s), by: 'app' }));
  }
  const ns = txt(p.sheet.never_say).trim();
  if (ns.length >= 6 && spoken.some((x) => x.toLowerCase().includes(ns.toLowerCase()))) out.push(problem('rule', 'What they would never say out loud turns up in their phrases or sample lines.', ['sheet.never_say', 'voice.samples']));
  // 5. the name
  if (p.identity.name && a.name && a.name !== 'New avatar' && p.identity.name.trim().toLowerCase() !== String(a.name).trim().toLowerCase()) {
    out.push(problem('rule', `The avatar is called "${short(a.name, 40)}", but the profile's name is "${short(p.identity.name, 40)}".`, ['identity.name'], { path: 'identity.name', value: String(a.name), by: 'app' }));
  }
  const seen = new Set();
  return out.filter((x) => (seen.has(x.key) ? false : seen.add(x.key)));
}
function recolour(text, list, want) {
  let t = String(text || '');
  for (const c of list) t = t.replace(new RegExp(`\\b${c}\\b`, 'gi'), want);
  return t.replace(new RegExp(`\\b(${want})(\\s*(?:and|,|/)\\s*\\1)+\\b`, 'gi'), '$1');
}

/** the book's key (av-use planBook item key) → the avatar's field path */
function bookKeyPath(key) {
  const [where, field] = String(key || '').split(':');
  if (where === 'appearance' || where === 'sheet' || where === 'voice') return `${where}.${field}`;
  if (where === 'record') {
    if (field === 'supplied_canon') return 'identity_text';
    if (storeLib.IDENTITY_KEYS.includes(field)) return `identity.${field}`;
    if (['traits', 'background', 'goals'].includes(field)) return field;
  }
  return null;
}
/** toBook's preview items (where 'diff') → problems: "the book says X, the avatar says Y" (fix: use the book's words) */
function bookProblems(items, bookLabel) {
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!isObj(it) || it.action !== 'diff') continue;
    const p = bookKeyPath(it.key);
    if (!p || !FIELD_BY_PATH[p]) continue;
    const kind = FIELD_BY_PATH[p].kind;
    const value = kind === 'list' ? String(it.book || '').split(/\s*;\s*/).filter(Boolean) : String(it.book || '');
    out.push(problem('book', `${label(p)}: ${bookLabel || 'the book'} says "${short(it.book, 90)}", the avatar says "${short(it.avatar, 90)}".`, [p], { path: p, value, by: 'user' }, 'book'));
  }
  return out;
}

function aiPrompt(avatar, extra = {}) {
  const p = storeLib.normalizeProfile(avatar && avatar.profile);
  const flat = storeLib.flatten(p);
  const renders = (Array.isArray(avatar && avatar.renders) ? avatar.renders : []).slice(-12).map((r) => [r.outfit, r.pose, r.place, r.expression, r.style].filter(Boolean).join(' | ')).filter(Boolean);
  const canon = Array.isArray(extra.canon) && extra.canon.length ? `\n\nThe book this character is in says (its canon):\n${extra.canon.map((c) => `- ${c.field}: ${short(c.book, 400)}`).join('\n')}` : '';
  return [
    'You check a character profile for contradictions. Read it and list ONLY real contradictions: things that cannot both be true',
    '(age vs appearance, the "never changes" identity vs another field or a picture\'s words, the character sheet vs the voice card,',
    'the profile vs the book\'s canon). Do not list style advice, missing fields or things that merely could be better.',
    'For each, name the field paths involved (exactly as the keys below) and, when ONE field should change, the corrected text for it.',
    'Answer with JSON only: {"problems":[{"fields":["appearance.eyes","identity_text"],"what":"plain words, one sentence","fix":{"path":"appearance.eyes","value":"the corrected text"}}]}',
    'Use {"problems":[]} when there are none.',
    '',
    `The profile (field path → text):\n${JSON.stringify(flat, null, 1)}`,
    renders.length ? `\nWords the latest pictures were made with (outfit | pose | place | expression | style):\n${renders.map((r) => `- ${short(r, 300)}`).join('\n')}` : '',
    canon,
  ].join('\n');
}
function parseAi(text, who) {
  let j = null;
  try { j = require('./yt-pipeline').parseJson(String(text || '')); } catch (_) { j = null; }
  const list = isObj(j) && Array.isArray(j.problems) ? j.problems : Array.isArray(j) ? j : null;
  if (!list) return null;
  const out = [];
  for (const x of list.slice(0, 20)) {
    if (!isObj(x)) continue;
    const what = short(x.what || x.problem || x.description, 300);
    const fields = (Array.isArray(x.fields) ? x.fields : [x.field]).map(String).filter((f) => FIELD_BY_PATH[f]).slice(0, 6);
    if (!what) continue;
    let fix = null;
    if (isObj(x.fix) && FIELD_BY_PATH[x.fix.path] && x.fix.value != null && String(x.fix.value).trim()) {
      const v = storeLib.cleanValue(x.fix.path, x.fix.value);
      if (!storeLib.isEmpty(v)) fix = { path: x.fix.path, value: v, by: who };
    }
    out.push(problem('ai', what, fields.length ? fields : fix ? [fix.path] : [], fix, who));
  }
  return out;
}

/** the problem's fix → { path, value } checked against the field list (null when it is not a valid fix) */
function fixOf(p) {
  if (!isObj(p) || !isObj(p.fix) || !FIELD_BY_PATH[p.fix.path]) return null;
  const v = storeLib.cleanValue(p.fix.path, p.fix.value);
  return { path: p.fix.path, value: v, by: p.fix.by };
}

module.exports = { rules, bookProblems, bookKeyPath, aiPrompt, parseAi, fixOf, ageOf, colours, recolour, getPath };
