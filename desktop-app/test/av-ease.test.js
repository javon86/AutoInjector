'use strict';
// test/av-ease.test.js — 🧑‍🎨 the easy part (av-ease.js, features 13–17) on the REAL av-main.js handlers (a fake ipcMain,
// scripted panes, a test stand-in for av-look): 🚀 templates (plan from one / just its presets), 🎲 surprise (the same
// seed → the same ideas, preview changes nothing), 🪜 steps + what's missing, ✨ fill the gaps (EMPTY fields only, never the
// user's), 💬 plain words (AI split, rules when no AI, preset ids, render), 🔁 again with… (one thing changed), 📥 drop a
// picture (pose / outfit / place / face with consent; bad files refused), 🎙 interview (in character, suggestions only;
// keep never over the user's words), and logs with no profile text or prompts.          Run: node test/av-ease.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-ease-'));
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);
const dataUrl = (buf, type = 'png') => `data:image/${type};base64,${buf.toString('base64')}`;

// ---- av-look stand-in (renders)
const lookCalls = [];
let rn = 0;
const fakeLook = {
  render: async (a, o) => { lookCalls.push(o); const p = path.join(TMP, 'made', `r-${++rn}.png`); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, PNG); return { path: p, method: 'img2img', seed: rn }; },
  samePerson: async () => ({ score: 0.8, ok: true, by: 'judge' }),
  lockFor: () => null,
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
const ease = require('../av-ease');

// ---- scripted panes
const prompts = []; // [site, text, opts]
let down = false;
let splitAnswer = null;
let interviewAnswer = null;
let describeAnswer = { name: 'Green field coat', text: 'a long olive-green field coat, brass buttons, brown leather boots' };
async function askPane(site, text, o) {
  prompts.push([site, text, o || {}]);
  if (o && o.attach) return describeAnswer ? { ok: true, text: JSON.stringify(describeAnswer) } : { ok: false, error: 'ATTACH_FAILED' };
  if (/Rank them/.test(text)) return { ok: true, text: JSON.stringify({ ranking: [...text.matchAll(/^([A-Z])\.$/gm)].map((m) => m[1]) }) };
  if (/Fill ONLY these empty fields/.test(text)) return { ok: true, text: JSON.stringify({ 'sheet.fear': 'AI-FEAR deep water', 'voice.phrases': ['Mind the tide'], 'appearance.face': 'AI tried to overwrite the face', 'goals': 'not asked for' }) };
  if (/Split this request/.test(text)) return { ok: true, text: JSON.stringify(splitAnswer) };
  if (/in an interview/.test(text)) return { ok: true, text: JSON.stringify(interviewAnswer) };
  return { ok: true, text: JSON.stringify({ identity: { name: `${site} hero`, age: '30' }, appearance: { face: `${site} face`, eyes: 'grey', hair: 'red' }, goals: `${site} goal` }) };
}
const handlers = {};
const logs = [];
installAvatars({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => TMP, logEvent: (k, d) => logs.push(JSON.stringify([k, d])), broadcast: () => {},
  askPane, paneProblem: () => (down ? { code: 'NOT_READY', say: 'not logged in' } : null),
});
const call = (ch, p) => handlers[ch]({}, p || {});
const prompt = (re) => prompts.filter((p) => re.test(p[1])).pop();

(async () => {
  console.log('\n== channels ==');
  for (const ch of ['av:templates', 'av:start', 'av:surprise', 'av:progress', 'av:fill-gaps', 'av:words', 'av:again', 'av:drop', 'av:interview', 'av:interview-keep']) assert(typeof handlers[ch] === 'function', `${ch} is registered by av-ease.js through av-main`);

  console.log('\n== 13 🚀 templates ==');
  let r = await call('av:templates');
  assert(r.ok && r.templates.length === 10 && ['hero', 'villain', 'sidekick', 'youtube-host', 'mascot', 'childrens-book', 'realistic', 'anime', 'fantasy', 'sci-fi'].every((id) => r.templates.some((t) => t.id === id)), 'the ten templates');
  assert(r.templates.every((t) => t.idea && t.emoji && t.wardrobe.length && t.poses.length && t.places.length), 'each with an idea and a starter outfit, pose and place');
  r = await call('av:start', { template: 'nope' });
  assert(!r.ok && r.error === 'NO_TEMPLATE', 'an unknown template → said plainly');
  r = await call('av:start', { template: 'mascot', empty: true, text: 'Pip the otter' });
  assert(r.ok && r.created && r.avatar.name === 'Pip the otter' && r.avatar.wardrobe.length === 1 && r.avatar.poses.length === 1 && r.avatar.places.length === 1, 'just the presets: a new avatar named from the first line, with the starter outfit / pose / place');
  assert(Object.keys(require('../av-store').flatten(r.avatar.profile)).length === 1, '… and no profile text was invented (only the name)');
  const pipId = r.avatar.id;
  r = await call('av:start', { template: 'villain', text: 'MY-OWN a retired opera singer', wait: true, ais: ['claude', 'chatgpt'] });
  assert(r.ok && r.avatar && r.template === 'villain' && r.method === 'vote', 'plan from a template (wait): the AIs pitched and voted');
  const pitch = prompt(/one member of a panel/);
  assert(pitch && /Starting point \(Villain\)/.test(pitch[1]) && /MY-OWN a retired opera singer/.test(pitch[1]), 'the pitch prompt carries the template idea and the user\'s own words');
  let a = (await call('av:get', { id: r.avatar.id })).avatar;
  assert(a.wardrobe.length === 1 && a.places.length === 1 && a.poses.length === 1, 'the template\'s presets were added to the planned avatar');

  console.log('\n== 13 🎲 surprise me ==');
  const s1 = await call('av:surprise', { preview: true, seed: 42 });
  const s2 = await call('av:surprise', { preview: true, seed: 42 });
  const s3 = await call('av:surprise', { preview: true, seed: 43 });
  assert(s1.ok && s1.seed === 42 && s1.text === s2.text && s1.text !== s3.text && Object.keys(s1.ideas).length === 6, 'the same seed → the same ideas; another seed → others');
  const before = (await call('av:list')).avatars.length;
  assert((await call('av:surprise', { preview: true })).seed > 0 && (await call('av:list')).avatars.length === before, 'a preview makes nothing (and without a seed one is chosen)');
  r = await call('av:surprise', { seed: 42, template: 'fantasy', wait: true, ais: ['gemini', 'claude'] });
  const sp = prompt(/Surprise me/);
  assert(r.ok && r.seed === 42 && sp && sp[1].includes(s1.text) && /Fantasy/.test(sp[1]), 'invent it: the AIs got the seed\'s ideas (+ the template)');
  assert((await call('av:get', { id: r.avatar.id })).avatar.places.length === 1, 'the template\'s presets came along');

  console.log('\n== 14 🪜 steps + what\'s missing ==');
  r = await call('av:save', { name: 'Mara', profile: { appearance: { face: 'USER-FACE heart-shaped', hair: 'red, curly' } } });
  const id = r.avatar.id;
  let pr = await call('av:progress', { id });
  assert(pr.ok && pr.steps.map((x) => x.key).join() === 'idea,plan,face,looks,use' && pr.steps[0].done && !pr.steps[1].done && pr.next === 'plan' && pr.steps[1].current, 'the steps: Idea done, Plan is next');
  assert(pr.filled === 3 && pr.total === require('../av-store').PATHS.length && pr.percent === Math.round(3 / pr.total * 100) && pr.groups.length === 7, `the meter: ${pr.filled}/${pr.total} (${pr.percent}%)`);
  assert(pr.missing.some((m) => m.path === 'sheet.fear') && !pr.missing.some((m) => m.path === 'appearance.face') && pr.face_missing.includes('appearance.eyes'), 'what is missing, face facts flagged');
  assert((await call('av:progress', { id: 'av-nope00' })).error === 'NO_AVATAR', 'unknown avatar');

  console.log('\n== 14 ✨ fill the gaps (empty fields only) ==');
  r = await call('av:fill-gaps', { id, paths: ['sheet.fear', 'voice.phrases', 'appearance.face'], who: 'gemini', wait: true });
  a = (await call('av:get', { id })).avatar;
  assert(r.ok && r.who === 'gemini' && r.filled === 2 && /nothing you wrote was touched/.test(r.message), `filled 2 empty fields (${r.message})`);
  assert(a.profile.sheet.fear === 'AI-FEAR deep water' && a.sources['sheet.fear'] === 'gemini' && a.profile.voice.phrases[0] === 'Mind the tide', 'the empty ones are filled and credited to the AI');
  assert(a.profile.appearance.face === 'USER-FACE heart-shaped' && a.sources['appearance.face'] === 'user', 'the user\'s face is untouched (the AI tried)');
  assert(!a.profile.goals, 'a field that was not asked for stays empty');
  const gp = prompt(/Fill ONLY these empty fields/);
  assert(gp[0] === 'gemini' && /"sheet\.fear"/.test(gp[1]) && !/"appearance\.face": "…"/.test(gp[1]), 'the prompt asks only for the empty fields');
  r = await call('av:fill-gaps', { id, paths: ['appearance.face'] });
  assert(r.ok && r.filled === 0 && /Nothing is missing/.test(r.message), 'nothing to fill → said so, no AI asked');
  down = true;
  r = await call('av:fill-gaps', { id });
  assert(!r.ok && r.error === 'NO_AI', 'no AI free → NO_AI in plain words');

  console.log('\n== 15 💬 plain words ==');
  await call('av:preset-save', { id, kind: 'wardrobe', preset: { name: 'storm gear', text: 'yellow raincoat, rubber boots' } });
  r = await call('av:words', { id, text: 'Mara in a red raincoat on a rainy pier, laughing, close-up' });
  assert(r.ok && r.by === 'rules' && r.settings.outfit === 'a red raincoat' && r.settings.place === 'on a rainy pier' && r.settings.expression === 'laughing' && r.settings.camera === 'close-up of the face', `no AI free: simple rules split it (${JSON.stringify(r.settings)})`);
  r = await call('av:words', { id, text: 'sitting on the stairs in storm gear, anime, 16:9' });
  const wid = (await call('av:get', { id })).avatar.wardrobe[0].id;
  assert(r.ok && r.settings.outfit === wid && /storm gear \(saved\)/.test(r.shown.outfit) && r.settings.pose === 'sitting' && r.settings.style === 'anime' && r.settings.aspect === 'wide', 'a saved outfit by name → its preset id; style and shape found');
  assert(!(await call('av:words', { id, text: '' })).ok && (await call('av:words', { id, text: 'hmm' })).error === 'NOTHING_FOUND', 'empty / nothing found → said plainly');
  down = false;
  splitAnswer = { outfit: 'storm gear', pose: 'leaning on the railing', place: 'a stormy harbour', expression: 'determined', camera: 'full body', lighting: '', style: 'none', aspect: 'tall' };
  r = await call('av:words', { id, text: 'her in storm gear at the harbour, leaning, full body, phone wallpaper', who: 'claude' });
  assert(r.ok && r.by === 'claude' && r.settings.outfit === wid && r.settings.place === 'a stormy harbour' && r.settings.aspect === 'tall' && !('lighting' in r.settings) && !('style' in r.settings), 'an AI split it; empty / "none" parts dropped; the preset name → its id');
  const n0 = lookCalls.length;
  r = await call('av:words', { id, text: 'her in storm gear at the harbour', render: true, wait: true });
  const rc = lookCalls[n0];
  assert(r.ok && r.render && rc && rc.outfit === 'yellow raincoat, rubber boots' && rc.place === 'a stormy harbour' && rc.expression === 'determined', 'render: true → the picture is made with those parts (the preset as its words)');
  const firstRender = r.render.id;

  console.log('\n== 15 🔁 again with… ==');
  r = await call('av:again', { id, render_id: firstRender, change: { place: 'a quiet library' }, wait: true });
  let rc2 = lookCalls[lookCalls.length - 1];
  assert(r.ok && r.changed.join() === 'place' && rc2.place === 'a quiet library' && rc2.outfit === 'yellow raincoat, rubber boots' && rc2.expression === 'determined' && rc2.camera === 'full body', 'one thing changed (place), everything else reused');
  down = true;
  r = await call('av:again', { id, render_id: 'last', text: 'the same but at night', wait: true });
  rc2 = lookCalls[lookCalls.length - 1];
  assert(r.ok && rc2.lighting === 'night, city lights' && rc2.place === 'a quiet library', '"the same but at night" (no AI: rules) → the lighting changes on the last picture');
  r = await call('av:again', { id, render_id: 'last', text: 'zzz' , wait: true });
  assert(r.ok && r.changed.length === 1, 'words the rules cannot place still change one thing');
  assert((await call('av:again', { id, render_id: 'r-none' })).error === 'NO_RENDER' && (await call('av:again', { id, render_id: firstRender })).error === 'NO_CHANGE', 'no picture / no change → said plainly');
  down = false;

  console.log('\n== 16 📥 drop a picture ==');
  r = await call('av:drop', { id, target: 'face', data: dataUrl(PNG) });
  assert(!r.ok && r.error === 'NEED_CONSENT', 'a face without the consent tick → refused');
  r = await call('av:drop', { id, target: 'face', data: dataUrl(PNG), consent: true, view: 'front' });
  a = (await call('av:get', { id })).avatar;
  const own = a.look.refs.find((x) => x.own);
  assert(r.ok && own && own.consent === true && own.main && fs.existsSync(own.path) && !fs.readdirSync(path.join(TMP, id, 'drops')).some((f) => f.startsWith('face-')), 'a face with consent → a main face reference (copied into refs, the dropped copy cleaned up)');
  assert((await call('av:drop', { id, target: 'outfit', data: 'data:text/html;base64,PGI+' })).error === 'BAD_FILE', 'not a picture data URL → BAD_FILE');
  assert((await call('av:drop', { id, target: 'outfit', data: dataUrl(Buffer.from('<html>this is not a picture at all</html>')) })).error === 'BAD_FILE', 'a "png" whose bytes are not a picture → BAD_FILE');
  assert((await call('av:drop', { id, target: 'hat', data: dataUrl(PNG) })).error === 'BAD_TARGET', 'an unknown drop target → BAD_TARGET');
  r = await call('av:drop', { id, target: 'pose', data: dataUrl(JPG, 'jpeg'), name: 'Cartwheel' });
  assert(r.ok && r.kind === 'poses' && r.preset.name === 'Cartwheel' && r.preset.pose_image && fs.existsSync(r.preset.pose_image) && r.preset.pose_image.endsWith('.jpg'), 'a pose photo → a pose preset with the picture (pose from photo)');
  const p0 = prompts.length;
  r = await call('av:drop', { id, target: 'outfit', data: dataUrl(PNG) });
  const dp = prompts[p0];
  assert(r.ok && r.kind === 'wardrobe' && r.preset.name === 'Green field coat' && /olive-green/.test(r.preset.text) && dp && dp[2].attach && fs.existsSync(dp[2].attach) && /OUTFIT/.test(dp[1]), 'an outfit photo → an AI looks at it (attached) → a saved outfit');
  const p1 = prompts.length;
  r = await call('av:drop', { id, target: 'place', data: dataUrl(PNG), text: 'a sunny vineyard, rows of vines' });
  assert(r.ok && r.kind === 'places' && r.preset.text === 'a sunny vineyard, rows of vines' && prompts.length === p1, 'with the user\'s own words no AI is asked');
  describeAnswer = null;
  const dropsBefore = fs.readdirSync(path.join(TMP, id, 'drops')).length;
  r = await call('av:drop', { id, target: 'place', data: dataUrl(PNG) });
  assert(!r.ok && r.error === 'NO_VISION' && /Write a few words/.test(r.message) && fs.readdirSync(path.join(TMP, id, 'drops')).length === dropsBefore, 'no AI could look → NO_VISION in plain words, the file is not left behind');
  const f = path.join(TMP, 'coat.png'); fs.writeFileSync(f, PNG);
  r = await call('av:drop', { id, target: 'outfit', file: f, text: 'a tweed coat' });
  assert(r.ok && r.preset.text === 'a tweed coat', 'a file path (Alfred) works too');

  console.log('\n== 17 🎙 interview ==');
  await call('av:save', { id, profile: Object.assign({}, (await call('av:get', { id })).avatar.profile, { traits: ['stubborn'], voice: Object.assign({}, (await call('av:get', { id })).avatar.profile.voice, { rhythm: 'USER-RHYTHM short' }) }) });
  interviewAnswer = { answer: 'Water? I keep my distance. Ever since the night the *Gull* went down.', facts: [{ field: 'sheet.private_memory', text: 'the night the Gull sank' }, { field: 'traits', text: 'keeps her distance' }, { field: 'voice.rhythm', text: 'long and wandering' }, { field: 'sheet.fear', text: 'open water at night' }, { field: 'not.a.field', text: 'x' }, { field: 'traits', text: 'stubborn' }] };
  const snap = JSON.stringify((await call('av:get', { id })).avatar.profile);
  r = await call('av:interview', { id, question: 'QUESTION-TEXT What scares you?', history: [{ q: 'Who are you?', a: 'The keeper.' }], who: 'chatgpt' });
  const ip = prompt(/in an interview/);
  assert(r.ok && r.who === 'chatgpt' && /Gull/.test(r.answer) && ip[0] === 'chatgpt' && /USER-RHYTHM/.test(ip[1]) && /The keeper\./.test(ip[1]), 'an answer in character; the prompt carries the voice card and the earlier turns');
  const by = Object.fromEntries(r.suggestions.map((s) => [s.path, s]));
  assert(by['sheet.private_memory'].action === 'fill' && by.traits.action === 'yours' && by['voice.rhythm'].action === 'yours' && by['sheet.fear'].action === 'replace' && !by['not.a.field'], `suggestions: fill / yours / replace (${r.suggestions.map((s) => `${s.path}:${s.action}`).join(', ')})`);
  assert(r.suggestions.filter((s) => s.path === 'traits').length === 1, 'an already-known fact ("stubborn") is not suggested');
  assert(JSON.stringify((await call('av:get', { id })).avatar.profile) === snap, 'the interview wrote nothing');
  r = await call('av:interview-keep', { id, path: 'voice.rhythm', value: 'long and wandering', from: 'chatgpt' });
  assert(!r.ok && r.error === 'YOURS', 'keeping over a field the user wrote → refused (YOURS)');
  r = await call('av:interview-keep', { id, path: 'sheet.private_memory', value: 'the night the Gull sank', from: 'chatgpt' });
  a = r.avatar;
  assert(r.ok && a.profile.sheet.private_memory === 'the night the Gull sank' && a.sources['sheet.private_memory'] === 'chatgpt', 'keep: an empty field is filled, credited to the AI that answered');
  await call('av:save', { id, profile: Object.assign({}, a.profile, { sheet: Object.assign({}, a.profile.sheet, { must_show: [] }) }) });
  r = await call('av:interview-keep', { id, path: 'voice.vocabulary', value: 'tide · lamp', from: 'claude' });
  r = await call('av:interview-keep', { id, path: 'voice.vocabulary', value: 'gull', from: 'claude' });
  assert(r.ok && r.avatar.profile.voice.vocabulary.join() === 'tide,lamp,gull', 'a list field: kept facts are added, not replacing');
  assert((await call('av:interview', { id, question: '' })).error === 'EMPTY' && (await call('av:interview-keep', { id, path: 'nope', value: 'x' })).error === 'BAD_FIELD', 'empty question / bad field → said plainly');
  down = true;
  assert((await call('av:interview', { id, question: 'hi' })).error === 'NO_AI', 'no AI free → NO_AI');
  down = false;

  console.log('\n== pure helpers ==');
  assert(ease.sniff(PNG) === '.png' && ease.sniff(JPG) === '.jpg' && ease.sniff(Buffer.from('RIFF0000WEBPVP8 ')) === '.webp' && ease.sniff(Buffer.from('GIF89a0000000000')) === null, 'sniff: png / jpg / webp by their bytes, nothing else');
  assert(ease.splitByRules('wearing a blue suit in the old library, smiling, full body', {}).outfit === 'a blue suit', 'rules: "wearing …" is an outfit');
  assert(!ease.splitByRules('in a dark forest, running', {}).outfit && ease.splitByRules('in a dark forest, running', {}).place === 'in a dark forest', 'rules: "in a dark forest" is a place, not an outfit');

  console.log('\n== logs ==');
  const all = logs.join('\n');
  assert(logs.some((l) => l.includes('"av-ease"')) && !/USER-FACE|AI-FEAR|raincoat|QUESTION-TEXT|Gull|opera|olive|vineyard|storm gear|MY-OWN/.test(all), 'av-ease logs carry ids, codes and counts — no profile text, prompts, answers');
  assert(!/drops|\.png|\.jpg/.test(logs.filter((l) => l.includes('"av-ease"')).join('\n')), '… and no paths');
  void pipId;

  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
