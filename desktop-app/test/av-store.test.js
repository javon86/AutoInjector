'use strict';
// test/av-store.test.js — 🧑‍🎨 the avatar library (av-store.js): create / get / list / save, the field vocabulary
// (Akọwe's), who wrote each field, the user's words never overwritten by an AI, "take this" from a pitch, presets,
// references, renders, where it is used, remove (kept in .removed), a damaged file read back from .bak, no text in logs.
// Run: node test/av-store.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const lib = require('../av-store');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-store-'));
const logs = [];
const store = lib.createAvStore({ root: TMP, log: (k, d) => logs.push(JSON.stringify([k, d])) });

console.log('\n== the vocabulary ==');
for (const k of ['physique', 'face', 'eyes', 'hair', 'skin', 'markings', 'anatomy', 'clothing', 'accessories', 'posture', 'gait', 'presence']) assert(lib.FIELD_BY_PATH[`appearance.${k}`], `appearance.${k} (Forge APPEARANCE_KEYS + gait / presence)`);
for (const k of ['wants', 'needs', 'fear', 'secret', 'false_belief', 'stress', 'never_say', 'private_memory', 'change_limits', 'own_wish', 'must_show', 'relationships']) assert(lib.FIELD_BY_PATH[`sheet.${k}`], `sheet.${k} (characters.py SHEET_FIELDS)`);
for (const k of ['rhythm', 'register', 'under_pressure', 'talks_around', 'deflects', 'vocabulary', 'phrases', 'never_words', 'habits', 'samples']) assert(lib.FIELD_BY_PATH[`voice.${k}`], `voice.${k} (the voice card)`);
assert(lib.FIELD_BY_PATH.identity_text && lib.FIELD_BY_PATH.changeable_text && lib.FIELD_BY_PATH['appearance.face'].locked === true && lib.FIELD_BY_PATH['appearance.clothing'].locked === false, '🔒 never changes vs ✨ can change');
assert(lib.FIELDS.every((f) => lib.GROUPS.some((g) => g.key === f.group) && f.label && !/_/.test(f.label)), 'every field is in a group and has a plain label (no underscores)');

console.log('\n== normalize ==');
const n = lib.normalizeProfile({ name: 'Ada', character_sheet: { fear: 'deep water' }, voice_card: { phrases: 'well, then; mark my words' }, appearance: { face: 'long, freckled' }, traits: 'curious, stubborn', relationships: ['Tom — rivals — grew up together'], junk: 1 });
assert(n.identity.name === 'Ada' && n.sheet.fear === 'deep water' && n.appearance.face === 'long, freckled', 'name / character_sheet / appearance read from an Akọwe-shaped answer');
assert(Array.isArray(n.traits) && n.traits.length === 2 && n.voice.phrases.length === 2 && n.sheet.relationships[0].with === 'Tom' && n.sheet.relationships[0].tension === 'rivals', 'lists and relationships from text');
assert(n.junk === undefined && n.appearance.skin === '' && Array.isArray(n.voice.samples), 'unknown keys dropped, every field present');

console.log('\n== create / get / list ==');
let r = store.create({ name: 'Ada Vale', profile: { appearance: { face: 'heart-shaped, a small scar on the chin' } } });
assert(r.ok && r.created && lib.safeId(r.avatar.id) && r.avatar.name === 'Ada Vale', 'created');
const id = r.avatar.id;
assert(fs.existsSync(path.join(TMP, id, 'avatar.json')) && fs.existsSync(path.join(TMP, id, 'refs')) && fs.existsSync(path.join(TMP, id, 'renders')), 'avatars/<id>/avatar.json + refs/ + renders/');
let a = store.get(id);
assert(a.profile.identity.name === 'Ada Vale' && a.sources['identity.name'] === 'user' && a.sources['appearance.face'] === 'user', 'what the user typed is credited to them');
assert(store.list().length === 1 && store.summary(a).fields === lib.PATHS.length && store.summary(a).filled === 2, 'list + summary');
assert(store.get('../etc') === null && store.get('av-nope-0000') === null, 'bad / unknown ids → null');

console.log('\n== an AI never overwrites the user ==');
r = store.applyProfile(id, { identity: { name: 'Adeline', age: '31' }, appearance: { face: 'round face', eyes: 'grey' }, sheet: { fear: 'being forgotten' } }, 'claude');
a = r.avatar;
assert(r.ok && a.profile.identity.name === 'Ada Vale' && a.profile.appearance.face.startsWith('heart-shaped'), 'the user\'s name and face are kept');
assert(a.profile.appearance.eyes === 'grey' && a.sources['appearance.eyes'] === 'claude' && a.sources['sheet.fear'] === 'claude' && a.profile.identity.age === '31', 'the AI filled the empty fields, credited to Claude');
assert(r.kept.includes('identity.name') && r.kept.includes('appearance.face'), 'the kept fields are reported');
r = store.applyProfile(id, { sheet: { fear: 'drowning' } }, 'gemini', { sources: { 'sheet.fear': 'chatgpt' } });
assert(r.avatar.profile.sheet.fear === 'drowning' && r.avatar.sources['sheet.fear'] === 'chatgpt', 'an AI may replace another AI\'s words (per-field credit kept)');

console.log('\n== the window\'s save: what changed becomes the user\'s ==');
const form = JSON.parse(JSON.stringify(r.avatar.profile));
form.appearance.eyes = 'grey-green, always narrowed';
form.sheet.fear = '';
r = store.save(id, { profile: form, name: 'Ada' });
assert(r.ok && r.changed.includes('appearance.eyes') && r.changed.includes('sheet.fear') && r.changed.length === 2, 'only the edited fields count as changed');
assert(r.avatar.sources['appearance.eyes'] === 'user' && !r.avatar.sources['sheet.fear'] && r.avatar.profile.sheet.fear === '' && r.avatar.name === 'Ada' && r.avatar.sources['identity.age'] === 'claude', 'edited → user; cleared → no source; the rest keeps its author');

console.log('\n== take a field from a pitch ==');
store.applyProfile(id, {}, 'user', { plan: { pitches: [{ who: 'gemini', profile: { sheet: { secret: 'she reads other people\'s letters' }, appearance: { eyes: 'black' } } }], method: 'vote' } });
r = store.save(id, { take: { path: 'sheet.secret', from: 'gemini' } });
assert(r.ok && r.avatar.profile.sheet.secret === 'she reads other people\'s letters' && r.avatar.sources['sheet.secret'] === 'gemini', 'take this: the field and its author');
r = store.save(id, { take: { path: 'appearance.eyes', from: 'gemini' } });
assert(r.ok && r.avatar.profile.appearance.eyes === 'black', 'the user may take an AI\'s words over their own (their choice)');
assert(store.save(id, { take: { path: 'sheet.secret', from: 'chatgpt' } }).error === 'NO_PITCH' && store.save(id, { take: { path: 'nope', from: 'gemini' } }).error === 'BAD_FIELD', 'take: unknown pitch / field said plainly');

console.log('\n== presets, references, renders, used in ==');
r = store.savePreset(id, 'wardrobe', { name: 'Rain gear', text: 'yellow raincoat, rubber boots' });
assert(r.ok && r.preset.id && r.avatar.wardrobe.length === 1, 'an outfit saved');
const pid = r.preset.id;
assert(store.savePreset(id, 'poses', { name: 'Thinking', text: 'chin in hand' }).ok && store.savePreset(id, 'places', { text: 'a lighthouse at dusk' }).avatar.places[0].name === 'a lighthouse at dusk', 'a pose and a place (name from the text)');
assert(store.savePreset(id, 'hats', { name: 'x', text: 'y' }).error === 'BAD_KIND' && store.savePreset(id, 'wardrobe', { name: '' }).error === 'EMPTY', 'bad kind / empty preset refused');
assert(store.removePreset(id, 'wardrobe', pid).avatar.wardrobe.length === 0 && store.removePreset(id, 'wardrobe', pid).error === 'NO_PRESET', 'preset removed (twice → said)');
const refFile = path.join(TMP, id, 'refs', 'front-1.png');
fs.writeFileSync(refFile, 'png');
assert(store.addRef(id, { path: refFile, view: 'front' }).ok && store.addRef(id, { path: `${refFile}2`, view: 'front' }).ok, 'two candidate references');
r = store.setRef(id, refFile, { main: true });
assert(r.avatar.look.refs.find((x) => x.path === refFile).main === true, 'one picked as the main front');
r = store.setRef(id, `${refFile}2`, { main: true });
assert(r.avatar.look.refs.filter((x) => x.main).length === 1 && r.avatar.look.refs.find((x) => x.main).path === `${refFile}2`, 'one main per view');
assert(store.setRef(id, `${refFile}2`, { remove: true }).avatar.look.refs.length === 1, 'a reference taken out');
r = store.addRender(id, { path: path.join(TMP, id, 'renders', 'r1.png'), outfit: 'raincoat', method: 'instantid', same: { score: 0.82, by: 'arcface', ok: true } });
assert(r.ok && r.render.id && r.avatar.renders[0].same.score === 0.82, 'a render with its same-person score');
assert(store.updateRender(id, r.render.id, { video: '/x/v.mp4' }).avatar.renders[0].video === '/x/v.mp4', 'a render gets its video');
assert(store.addUse(id, { kind: 'book', ref: 'p1/c2', label: 'The Lighthouse' }).ok && store.addUse(id, { kind: 'book', ref: 'p1/c2', label: 'The Lighthouse (2)' }).avatar.used_in.length === 1, 'used in: recorded once per place');
assert(store.addUse(id, { kind: 'moon', ref: 'x' }).error === 'BAD_USE', 'used in: unknown kind refused');
assert(store.setLook(id, { seed: 1234, method: 'pulid' }).avatar.look.seed === 1234, 'the look (seed, method)');

console.log('\n== damaged file, remove ==');
fs.writeFileSync(path.join(TMP, id, 'avatar.json'), '{ broken');
a = store.get(id);
assert(a && a.name === 'Ada', 'a damaged avatar.json is read back from its .bak');
r = store.remove(id);
assert(r.ok && !fs.existsSync(path.join(TMP, id)) && fs.existsSync(r.kept_in) && store.list().length === 0, 'removed: moved to .removed, gone from the list');
assert(store.remove(id).error === 'NO_AVATAR', 'removing again → said');

console.log('\n== logs ==');
const all = logs.join('\n');
assert(!/heart-shaped|grey-green|letters|raincoat|Ada|lighthouse/i.test(all), 'logs carry ids, steps and counts — no profile text');

console.log(`\n${passed} passed, ${failed} failed`);
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
process.exit(failed ? 1 : 0);
