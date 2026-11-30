'use strict';
// test/yt-profile.test.js — 🪪 the channel profile (yt-profile.js) through the REAL yt-main.js handlers and the REAL
// pipeline (the media part is the test stand-in; the AIs are a fake pane that records every prompt):
//   1. store + migration: an older channel (no profile, a reference picture outside its folder, a 🌍 sister) is brought
//      up to date at start; the profile is the one place niche / audience / tone / language / voice / kids live
//   2. the script prompt carries the profile (about, age, the host) and the key facts; the reviewer is asked for contradictions
//   3. a script that goes against a key fact is flagged at the review (the AI's finding and the plain rules: a name with
//      another number, a phrase the host never says) — a warning, "block" holds it, "Publish for me" waits; 🧠 remember this
//   4. sister channels: links both ways, shared host (pictures + main reference copied) and facts, "own" stays apart,
//      🌍 languages.sisters follows the links (and the 🌍 view's own saves still work)
//   5. pictures: upload (data URL), from a file (the 🎨 gallery), bad data refused, ⭐ main = <channel>/host/reference.<ext>,
//      🧑 "Use this face" (yt:host) becomes the main picture; duplicate / export / import with the picture
//   6. logs carry codes and counts only.
// Run: node test/yt-profile.test.js
process.env.AUTOINJECTOR_YT_SCHEDULER = '0';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const fakes = require('./fixtures/yt-fakes');
const origLoad = Module._load;
Module._load = function (request) { if (request === './yt-media') return fakes.media; return origLoad.apply(this, arguments); };
const { installYouTube } = require('../yt-main');
const P = require('../yt-profile');
const storeLib = require('../yt-store');
const { encodePng } = require('../video-frames');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-profile-'));
const ROOT = path.join(TMP, 'yt');
function png(file, w = 24, h = 16, [r, g, b] = [200, 40, 40]) { const rgb = Buffer.alloc(w * h * 3); for (let i = 0; i < w * h; i++) { rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b; } fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, encodePng(rgb, w, h)); return file; }
const same = (a, b) => { try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch (_) { return false; } };

// ---------------------------------------------------------------- an older channel on disk (before profiles)
const OLD = 'ch-old0001'; const ES = 'ch-esp0001';
const outsidePic = png(path.join(TMP, 'my-pictures', 'nova.png'), 20, 20, [10, 120, 200]);
const now0 = new Date().toISOString();
const oldCh = (id, name, lang, extra) => Object.assign({ id, name, niche: 'lighthouses', topics: [], audience: 'curious kids', tone: 'warm', format: 'shorts', target_seconds: 40, language: lang, voice: 'piper-en', visual: { style: '', recipe: '', character_lock: '', clips: false }, music: { file: '', volume: 0.15 }, meta_style: { title: '', description: '', tags: [], category: '27', playlist: '' }, made_for_kids: false, synthetic_media: true, cadence: { days: [1], time: '17:00' }, approval: 'review', writer: 'chatgpt', reviewer: 'claude', active: true, created_at: now0, updated_at: now0 }, extra || {});
fs.mkdirSync(path.join(ROOT, OLD, 'episodes'), { recursive: true });
fs.mkdirSync(path.join(ROOT, ES, 'episodes'), { recursive: true });
fs.writeFileSync(path.join(ROOT, OLD, 'channel.json'), JSON.stringify(oldCh(OLD, 'Lighthouse Tales', 'en', { host: { enabled: true, name: 'Captain Nova', look: 'a cartoon octopus with a yellow scarf', reference: outsidePic, seed: 7 }, languages: { targets: ['es'], sisters: { es: ES } } })));
fs.writeFileSync(path.join(ROOT, ES, 'channel.json'), JSON.stringify(oldCh(ES, 'Cuentos del Faro', 'es', { created_at: new Date(Date.now() + 1000).toISOString() })));

// ---------------------------------------------------------------- the AIs (a fake pane)
const prompts = [];
let scriptAnswer = null, reviewAnswer = null;
function answer(text, n) {
  prompts.push(text);
  if (/second reviewer/.test(text) && reviewAnswer) return JSON.stringify(reviewAnswer);
  if (/You write the narration script/.test(text) && scriptAnswer) return JSON.stringify(scriptAnswer);
  return fakes.answerYouTubePrompt(text, n);
}
const handlers = {}; const logs = []; const events = [];
let n = 0;
const app = installYouTube({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => ROOT, logEvent: (k, d) => logs.push([k, d]),
  broadcast: (ch, p) => events.push([ch, p]), askPane: async (site, text) => { n++; return { ok: true, text: answer(text, n) }; }, paneProblem: () => null,
  mediaDeps: () => ({ ffmpegPath: fakes.FF }), openPath: async () => '',
});
const inv = (ch, p) => handlers[ch]({}, p || {});
const chDir = (id) => app.store.channelDir(id);
const script = (lines) => ({ title: 'Nova at the lighthouse', scenes: lines.map((t, i) => ({ narration: t, visual: `a lighthouse at night ${i}`, onscreen: '' })) });
// each episode's own words (the pipeline refuses a script too close to an earlier one)
const WORDS = 'lamp waves rocks ships reef storm gull fog bell rope stairs window oil brass tide moon harbour sail anchor mast cliff spray lantern keeper'.split(' ');
let fillN = 0;
const filler = () => { fillN++; return Array.from({ length: 18 }, (_, i) => WORDS[(i * (fillN + 2) + fillN * 5) % WORDS.length] + (i % 3 ? '' : fillN)).join(' ') + '.'; };

(async () => {
  console.log('\n== 1. store + migration ==');
  assert(P.CHANNELS.every((c) => typeof handlers[c] === 'function'), `the ${P.CHANNELS.length} yt:profile* channels are registered`);
  let old = app.store.getChannel(OLD);
  assert(old.profile && old.profile.version === P.VERSION && old.profile.about.rating === 'general' && old.profile.share.host === 'own' && old.profile.continuity === 'warn', 'an older channel got a profile with its defaults at start');
  const ref = path.join(chDir(OLD), 'host', 'reference.png');
  assert(old.host.reference === ref && same(ref, outsidePic), 'its reference picture (outside the folder) now lives in <channel>/host/reference.png — the place yt-host.js reads');
  const mainImg = old.profile.host.images.find((m) => m.id === old.profile.host.main);
  assert(mainImg && mainImg.from === 'reference' && same(path.join(chDir(OLD), 'host', mainImg.file), outsidePic), 'and it is the profile\'s main host picture (a copy kept in the channel folder)');
  assert(old.profile.sisters.length === 1 && old.profile.sisters[0].channel_id === ES && old.profile.sisters[0].relation === 'language' && old.profile.sisters[0].lang === 'es' && old.languages.sisters.es === ES, 'the 🌍 sister became a profile link (and languages.sisters still says the same)');
  const n0 = app.store.getChannel(OLD).updated_at;
  app.profile.migrateAll();
  assert(app.store.getChannel(OLD).updated_at === n0, 'a second start changes nothing (nothing to bring up to date)');
  const np = P.normProfile({ about: { tagline: 'x'.repeat(400), description: 'a <b>bold</b> claim', age_min: 14, age_max: 8, avoid: 'gore\ngore\n\nswearing' }, facts: [{ text: '  Nova is 7 years old ' }, { text: 'nova is 7 years old' }, { text: '' }], sisters: [{ channel_id: 'bad id' }, { channel_id: ES, relation: 'nope' }], share: { host: 'shared', facts: 'maybe' }, continuity: 'block' }, null);
  assert(np.about.tagline.length === 150 && !/[<>]/.test(np.about.description) && np.about.age_min === 8 && np.about.age_max === 14 && np.about.avoid.join('|') === 'gore|swearing', 'normProfile: tagline ≤ 150, no < > in the About text, ages in order, the avoid list de-duplicated');
  assert(np.facts.length === 1 && np.facts[0].text === 'Nova is 7 years old' && /^f-/.test(np.facts[0].id) && np.sisters.length === 1 && np.sisters[0].relation === 'other' && np.share.host === 'shared' && np.share.facts === 'own' && np.continuity === 'block', 'normProfile: facts cleaned (no duplicates), bad links dropped, share / continuity checked');
  const kept = P.normProfile({ about: { tagline: 'New line' } }, np);
  assert(kept.about.description === np.about.description && kept.facts.length === 1 && kept.continuity === 'block' && kept.about.tagline === 'New line', 'a partial save keeps the rest of the profile');

  let r = await inv('yt:profile', { channel_id: OLD });
  assert(r.ok && r.niche === 'lighthouses' && r.audience === 'curious kids' && r.voice === 'piper-en' && r.host.name === 'Captain Nova' && r.host.images.length === 1 && r.host.images[0].main && r.host.reference_url, 'yt:profile reads the channel\'s own fields and the host (one source of truth)');
  await inv('yt:channel-save', { channel: { id: OLD, niche: 'lighthouses and their keepers' } }); // the old path (🎩 yt.channel_save)
  r = await inv('yt:profile', { channel_id: OLD });
  assert(r.niche === 'lighthouses and their keepers', 'a niche saved the old way is the niche the profile shows (the same field, not a copy)');
  r = await inv('yt:profile-save', { channel_id: OLD, niche: 'lighthouses, keepers and storms', tone: 'cosy', voice: 'piper-en-2', about: { tagline: 'Lighthouse stories for kids', description: 'True tales from the lighthouses of the world, three times a week.', age_min: 7, age_max: 11, rating: 'kids', avoid: ['scary scenes'] }, host: { who: 'a retired ship\'s captain who now keeps a lighthouse', personality: 'kind, curious', speech: 'short sentences, asks the viewer questions', catchphrases: ['Lamps on, crew!'], never_says: ['boring'] } });
  const ch1 = app.store.getChannel(OLD);
  assert(r.ok && ch1.niche === 'lighthouses, keepers and storms' && ch1.tone === 'cosy' && ch1.voice === 'piper-en-2' && ch1.profile.about.age_max === 11 && ch1.profile.host.catchphrases[0] === 'Lamps on, crew!', 'yt:profile-save writes the channel\'s own fields and the profile');
  assert(r.profile.age.notes.some((x) => x.code === 'KIDS_AUDIENCE') && r.profile.age.kids_effects.some((t) => /Comments are turned off/.test(t)), 'an audience under 13 without "made for kids" gets a plain-word note, and what "made for kids" changes is listed');
  r = await inv('yt:profile-save', { channel_id: OLD, made_for_kids: true });
  assert(app.store.getChannel(OLD).made_for_kids === true && !r.profile.age.notes.some((x) => x.code === 'KIDS_AUDIENCE'), 'ticking "made for kids" in the profile sets the channel\'s own flag (the note goes)');
  r = await inv('yt:profile-save', { channel_id: OLD, language: 'english!' });
  assert(!r.ok && r.error === 'BAD_LANGUAGE', 'a bad language code is refused in plain words');
  r = await inv('yt:profile', { channel_id: 'ch-nope0000' });
  assert(!r.ok && r.error === 'NO_CHANNEL', 'an unknown channel: NO_CHANNEL');

  console.log('\n== 2. prompts carry the profile and the key facts ==');
  r = await inv('yt:profile-fact', { channel_id: OLD, add: { text: 'Captain Nova is 7 years old', kind: 'backstory' } });
  assert(r.ok && r.fact && r.fact.kind === 'backstory' && r.profile.facts.length === 1, '＋ a key fact');
  r = await inv('yt:profile-fact', { channel_id: OLD, add: { text: 'The lighthouse cat is called Biscuit', kind: 'name' } });
  const r2 = await inv('yt:profile-fact', { channel_id: OLD, add: { text: 'the lighthouse cat is called biscuit' } });
  assert(r.ok && r2.ok && r2.existing && r2.profile.facts.length === 2, 'the same fact twice is kept once');
  r = await inv('yt:profile-fact', { channel_id: OLD, add: { text: '   ' } });
  assert(!r.ok && r.error === 'NO_TEXT', 'an empty fact is refused');
  scriptAnswer = script([`Ahoy! ${filler()}`, `Captain Nova and Biscuit climb the stairs. ${filler()}`, `See you next time, crew. ${filler()}`]);
  reviewAnswer = { ok: true, hook_ok: true, length_ok: true, flagged_facts: [], issues: [], scenes: [], contradictions: [] };
  prompts.length = 0;
  let mk = await inv('yt:episode-make', { channel_id: OLD, topic: 'The night the lamp went out', wait: true });
  const ep1 = app.store.getEpisode(mk.episode.id);
  const sp = prompts.find((t) => /You write the narration script/.test(t)) || '';
  const rp = prompts.find((t) => /second reviewer/.test(t)) || '';
  assert(ep1.state === 'review', `the episode is made to the review (${ep1.state})`);
  assert(/Tagline: Lighthouse stories for kids/.test(sp) && /viewers aged 7–11/.test(sp) && /made for kids/.test(sp) && /Never include: scary scenes/.test(sp), 'the script prompt has the about / age profile / what to avoid');
  assert(/The host: Captain Nova — a made-up character \(a cartoon octopus/.test(sp) && /How they talk: short sentences/.test(sp) && /Lamps on, crew!/.test(sp) && /NEVER says: “boring”/.test(sp), 'the script prompt has the host (who, how they talk, catchphrases, never says)');
  assert(/Key facts of this channel/.test(sp) && /1\. Captain Nova is 7 years old/.test(sp) && /2\. The lighthouse cat is called Biscuit/.test(sp), 'the script prompt has the numbered key facts');
  assert(/continuity/.test(rp) && /1\. Captain Nova is 7 years old/.test(rp) && /"contradictions"/.test(rp), 'the reviewer is given the key facts and asked for contradictions');
  assert(ep1.continuity && ep1.continuity.facts === 2 && ep1.continuity.items.length === 0 && !(ep1.checks.warnings || []).some((w) => /CONTRADICT|NEVER_SAYS/.test(w.code)), 'a script that keeps to the facts: continuity checked, nothing flagged');
  r = await inv('yt:episodes', { id: ep1.id });
  assert(r.episode.continuity && r.episode.continuity.facts === 2 && Array.isArray(r.episode.continuity.items), 'the episode the ✔ Review tab reads carries its continuity');

  console.log('\n== 3. a script that goes against a key fact is flagged at the review ==');
  scriptAnswer = script([`Ahoy! ${filler()}`, `Captain Nova, who is 9 years old, climbs the stairs. ${filler()}`, `This part is boring, crew. ${filler()}`]);
  reviewAnswer = { ok: true, hook_ok: true, length_ok: true, flagged_facts: [], issues: [], scenes: [], contradictions: [{ fact: 2, says: 'the cat Whiskers' }] };
  mk = await inv('yt:episode-make', { channel_id: OLD, topic: 'The storm of the century', wait: true });
  const ep2 = app.store.getEpisode(mk.episode.id);
  const items = ep2.continuity.items;
  assert(ep2.state === 'review' && items.length === 3, `three things found (${items.length}): the AI's and two by plain rules`);
  assert(items.some((x) => x.by === 'claude' && x.fact === 'The lighthouse cat is called Biscuit' && x.says === 'the cat Whiskers'), 'the reviewer AI\'s finding is tied to the fact it names');
  assert(items.some((x) => x.by === 'rules' && x.code === 'CONTRADICTS_FACT' && /9 years old/.test(x.says) && x.scene === 1), 'plain rules: "Captain Nova, who is 9 years old" goes against "Captain Nova is 7 years old" (scene 2)');
  assert(items.some((x) => x.code === 'HOST_NEVER_SAYS' && x.says === 'boring'), 'plain rules: the host never says "boring" — the script does');
  const w = (ep2.checks.warnings || []).filter((x) => ['CONTRADICTS_FACT', 'HOST_NEVER_SAYS'].includes(x.code));
  assert(w.length === 3 && ep2.checks.ok && w.some((x) => /Goes against a key fact \(“The lighthouse cat is called Biscuit”\)/.test(x.message)), 'the review shows them as warnings (continuity "warn")');
  await inv('yt:profile-save', { channel_id: OLD, continuity: 'block' });
  r = await inv('yt:approve', { id: ep2.id });
  assert(!r.ok && r.error === 'CHECKS_FAILED' && /key fact/.test(r.message), 'continuity "block": it cannot be approved until fixed');
  const fixed = ep2.script.scenes.map((s) => ({ narration: s.narration.replace('who is 9 years old', 'who is 7 years old').replace('boring', 'exciting'), visual: s.visual, onscreen: '' }));
  app.store.updateEpisode(ep2.id, (e) => { e.script.scenes = fixed; return e; });
  const pf = app.pipeline.preflight(app.store.getEpisode(ep2.id), app.store.getChannel(OLD));
  assert(!pf.problems.some((x) => /CONTRADICT|NEVER_SAYS/.test(x.code)), 'once the words are fixed the rule findings go, and the AI\'s finding (for the old wording) is not held against the new script');
  await inv('yt:profile-save', { channel_id: OLD, continuity: 'warn' });
  // "Publish for me" waits while something goes against a fact
  await inv('yt:channel-save', { channel: { id: OLD, approval: 'auto' } });
  scriptAnswer = script([`Ahoy! ${filler()}`, `Captain Nova, who is 9 years old, waves. ${filler()}`, `Goodnight, crew. ${filler()}`]);
  reviewAnswer = { ok: true, hook_ok: true, length_ok: true, flagged_facts: [], issues: [], scenes: [], contradictions: [] };
  mk = await inv('yt:episode-make', { channel_id: OLD, topic: 'The longest night', wait: true });
  assert(app.store.getEpisode(mk.episode.id).state === 'review', '"Publish for me" waits in review while the script goes against a key fact');
  await inv('yt:channel-save', { channel: { id: OLD, approval: 'review' } });
  // 🧠 remember this (from an episode)
  r = await inv('yt:profile-fact', { channel_id: OLD, add: { text: 'Nova keeps a red umbrella by the door', episode_id: ep1.id } });
  assert(r.ok && r.fact.kind === 'said' && r.fact.episode_id === ep1.id, '🧠 a fact remembered from an episode keeps the episode it came from');
  const fid = r.fact.id;
  r = await inv('yt:profile-fact', { channel_id: OLD, fact_id: fid, text: 'Nova keeps a red umbrella by the lighthouse door' });
  assert(r.ok && r.profile.facts.find((f) => f.id === fid).text === 'Nova keeps a red umbrella by the lighthouse door', '✏ a fact can be corrected');
  r = await inv('yt:profile-fact', { channel_id: OLD, fact_id: 'f-nope0000', remove: true });
  assert(!r.ok && r.error === 'NO_FACT', 'an unknown fact: NO_FACT');

  console.log('\n== 4. sister channels ==');
  const spin = (await inv('yt:channel-save', { channel: { name: 'Nova\'s Sea Monsters', niche: 'sea monsters', language: 'en' } })).channel;
  r = await inv('yt:profile-sister', { channel_id: OLD, sister_id: OLD });
  assert(!r.ok && r.error === 'SAME_CHANNEL', 'a channel cannot be its own sister');
  r = await inv('yt:profile-sister', { channel_id: OLD, sister_id: spin.id, relation: 'language' });
  assert(!r.ok && r.error === 'SAME_LANGUAGE', 'a "language" sister must speak another language (plain words)');
  r = await inv('yt:profile-sister', { channel_id: OLD, sister_id: spin.id, relation: 'spinoff', share: { host: 'shared', facts: 'shared' } });
  let s1 = app.store.getChannel(spin.id);
  assert(r.ok && s1.profile.sisters.some((x) => x.channel_id === OLD && x.relation === 'spinoff') && app.store.getChannel(OLD).profile.sisters.some((x) => x.channel_id === spin.id), 'linked both ways');
  assert(s1.host.name === 'Captain Nova' && s1.host.look === app.store.getChannel(OLD).host.look && s1.host.seed === 7 && s1.profile.host.speech === 'short sentences, asks the viewer questions' && s1.profile.facts.length === app.store.getChannel(OLD).profile.facts.length, 'shared: the spin-off got the host (name, look, seed, how they talk) and the key facts');
  const sref = path.join(chDir(spin.id), 'host', 'reference.png');
  assert(s1.host.reference === sref && same(sref, ref) && s1.profile.host.images.length === 1 && s1.profile.host.main === app.store.getChannel(OLD).profile.host.main, 'shared: the host pictures and the main reference are copied into the spin-off\'s own folder');
  assert(s1.voice !== app.store.getChannel(OLD).voice, 'the voice is not shared (a language sister needs its own)');
  await inv('yt:profile-fact', { channel_id: OLD, add: { text: 'Biscuit is afraid of the foghorn', kind: 'joke' } });
  assert(app.store.getChannel(spin.id).profile.facts.some((f) => f.text === 'Biscuit is afraid of the foghorn'), 'a new fact reaches the sister that shares the facts');
  await inv('yt:profile-save', { channel_id: OLD, host: { personality: 'kind, curious, a bit forgetful' } });
  assert(app.store.getChannel(spin.id).profile.host.personality === 'kind, curious, a bit forgetful', 'a host change reaches the sister that shares the host');
  await inv('yt:profile-save', { channel_id: spin.id, share: { facts: 'own' } });
  await inv('yt:profile-fact', { channel_id: OLD, add: { text: 'Nova once met a whale called Gus', kind: 'backstory' } });
  await inv('yt:profile-fact', { channel_id: spin.id, add: { text: 'Monsters are never real in the end', kind: 'rule' } });
  assert(!app.store.getChannel(spin.id).profile.facts.some((f) => /Gus/.test(f.text)) && !app.store.getChannel(OLD).profile.facts.some((f) => /Monsters/.test(f.text)), '"own" facts stay apart (both ways)');
  r = await inv('yt:profile', { channel_id: OLD });
  assert(r.shared_with.host.includes('Nova\'s Sea Monsters') && !r.shared_with.facts.length && r.sisters.length === 2, 'the profile says who shares what');
  await inv('yt:profile-save', { channel_id: spin.id, share: { facts: 'shared' } });
  const sf = app.store.getChannel(spin.id).profile.facts.map((f) => f.text);
  assert(sf.some((t) => /Gus/.test(t)) && sf.some((t) => /Monsters/.test(t)) && app.store.getChannel(OLD).profile.facts.some((f) => /Monsters/.test(f.text)), 'turning "shared" back on joins both lists (nothing is lost)');
  // 🌍 the languages feature reads the links
  const fr = (await inv('yt:channel-save', { channel: { name: 'Contes du Phare', language: 'fr' } })).channel;
  r = await inv('yt:profile-sister', { channel_id: OLD, sister_id: fr.id, relation: 'language' });
  let oc = app.store.getChannel(OLD);
  assert(r.ok && oc.languages.sisters.fr === fr.id && oc.languages.sisters.es === ES && app.store.getChannel(fr.id).languages.sisters.en === OLD, '🌍 languages.sisters follows the profile\'s language links (both channels)');
  await inv('yt:channel-save', { channel: { id: OLD, languages: { sisters: { es: ES } } } }); // the 🌍 view's own save (compatible)
  oc = app.store.getChannel(OLD);
  assert(!oc.languages.sisters.fr && !oc.profile.sisters.some((x) => x.channel_id === fr.id) && oc.profile.sisters.some((x) => x.channel_id === spin.id), 'a 🌍 Languages save still works — the profile\'s language links follow it, other links stay');
  r = await inv('yt:profile-sister', { channel_id: OLD, sister_id: ES, unlink: true });
  assert(r.ok && !app.store.getChannel(OLD).languages.sisters.es && !app.store.getChannel(ES).profile.sisters.some((x) => x.channel_id === OLD), 'unlink: gone on both sides (and from languages.sisters)');
  await inv('yt:channel-save', { remove: true, id: fr.id });
  assert(!app.store.getChannel(OLD).profile.sisters.some((x) => x.channel_id === fr.id), 'a removed channel is no one\'s sister any more');

  console.log('\n== 5. pictures, duplicate, export, import ==');
  const NEWC = (await inv('yt:channel-save', { channel: { name: 'Deep Sea Days', language: 'en' } })).channel.id;
  const pic = png(path.join(TMP, 'up.png'), 30, 20, [40, 200, 90]);
  r = await inv('yt:profile-image', { channel_id: NEWC, add: { data: `data:image/png;base64,${fs.readFileSync(pic).toString('base64')}` } });
  let nc = app.store.getChannel(NEWC);
  const nref = path.join(chDir(NEWC), 'host', 'reference.png');
  assert(r.ok && nc.profile.host.images.length === 1 && nc.profile.host.main === r.image.id && nc.host.reference === nref && same(nref, pic), '⬆ an uploaded picture is kept in the channel folder; the first one is the main reference (<channel>/host/reference.png)');
  r = await inv('yt:profile-image', { channel_id: NEWC, add: { data: Buffer.from('<html>not a picture</html>').toString('base64') } });
  assert(!r.ok && r.error === 'NOT_A_PICTURE', 'something that is not a picture is refused');
  const gal = png(path.join(TMP, 'gallery', 'sd-0001.png'), 18, 18, [250, 220, 20]);
  r = await inv('yt:profile-image', { channel_id: NEWC, add: { from: gal, kind: 'gallery' } });
  nc = app.store.getChannel(NEWC);
  assert(r.ok && r.image.from === 'gallery' && nc.profile.host.images.length === 2 && nc.profile.host.main !== r.image.id && same(nref, pic), '🎨 a picture from the gallery is added; the main one stays');
  r = await inv('yt:profile-image', { channel_id: NEWC, main: r.image.id });
  assert(r.ok && same(app.store.getChannel(NEWC).host.reference, gal) && app.store.getChannel(NEWC).host.reference === nref, '⭐ make main: the reference file is replaced in the same place');
  // 🧑 "Use this face" (yt:host) — the older path — becomes the main picture of the profile
  const test1 = png(path.join(chDir(NEWC), 'host', 'test-1.png'), 22, 22, [120, 0, 180]);
  r = await inv('yt:host', { channel_id: NEWC, use_reference: test1 });
  nc = app.store.getChannel(NEWC);
  const m3 = nc.profile.host.images.find((m) => m.id === nc.profile.host.main);
  assert(r.ok && nc.profile.host.images.length === 3 && m3 && same(path.join(chDir(NEWC), 'host', m3.file), test1) && same(nc.host.reference, test1), '🧑 "Use this face" in the host box is the profile\'s main picture too (one reference)');
  r = await inv('yt:profile-image', { channel_id: NEWC, remove: nc.profile.host.main });
  nc = app.store.getChannel(NEWC);
  assert(r.ok && nc.profile.host.images.length === 2 && !nc.profile.host.main && !nc.host.reference && !fs.existsSync(nref), '✕ removing the main picture clears the reference');
  await inv('yt:profile-image', { channel_id: NEWC, main: nc.profile.host.images[0].id });
  await inv('yt:profile-fact', { channel_id: NEWC, add: { text: 'Every episode ends at the bottom of the sea', kind: 'rule' } });
  await inv('yt:profile-save', { channel_id: NEWC, about: { description: 'Deep sea animals, explained.' }, host: { name: 'Dr Lumen', look: 'a glowing cartoon anglerfish in a lab coat' } });
  // 📄 duplicate
  r = await inv('yt:profile-copy', { channel_id: NEWC, action: 'duplicate', name: 'Deep Sea Days ES', as_sister: true, relation: 'language', lang: 'es', language: 'es' });
  const dup = app.store.getChannel(r.channel.id);
  const dref = path.join(chDir(dup.id), 'host', 'reference.png');
  assert(r.ok && dup.name === 'Deep Sea Days ES' && dup.active === false && dup.language === 'es' && dup.profile.about.description === 'Deep sea animals, explained.' && dup.profile.facts.length === 1 && dup.host.name === 'Dr Lumen', '📄 duplicate: a new, paused channel with the profile (about, facts, the host)');
  assert(dup.profile.host.images.length === 2 && dup.host.reference === dref && same(dref, path.join(chDir(NEWC), 'host', 'reference.png')), '📄 duplicate: the host pictures and the main reference are copied into the new channel\'s folder');
  assert(dup.profile.sisters.some((x) => x.channel_id === NEWC && x.relation === 'language') && app.store.getChannel(NEWC).languages.sisters.es === dup.id, '📄 "as a sister": linked as the Spanish sister (🌍 re-voiced copies go there)');
  // ⬇ export
  r = await inv('yt:profile-copy', { channel_id: NEWC, action: 'export' });
  const data = JSON.parse(fs.readFileSync(r.file, 'utf8'));
  const mainEx = data.images.find((m) => m.main);
  assert(r.ok && r.pictures === 2 && data.kind === 'autoinjector-youtube-profile' && data.profile.facts.length === 1 && data.channel.name === 'Deep Sea Days' && data.host.name === 'Dr Lumen' && !data.profile.sisters.length, '⬇ export: profile.json with the profile, the channel\'s fields and the host (links to sisters do not travel)');
  assert(mainEx && Buffer.from(mainEx.data, 'base64').equals(fs.readFileSync(app.store.getChannel(NEWC).host.reference)) && fs.existsSync(path.join(r.dir, mainEx.file)), '⬇ export: the host pictures are inside the JSON and next to it');
  // ⬆ import (a file) → a new channel
  r = await inv('yt:profile-copy', { action: 'import', file: r.dir });
  const imp = app.store.getChannel(r.channel.id);
  assert(r.ok && r.created && imp.id !== NEWC && imp.active === false && imp.profile.facts[0].text === 'Every episode ends at the bottom of the sea' && imp.host.look === 'a glowing cartoon anglerfish in a lab coat' && r.pictures === 2, '⬆ import: a new (paused) channel from the file, with the facts and the host');
  assert(same(imp.host.reference, path.join(chDir(NEWC), 'host', 'reference.png')) && imp.host.reference === path.join(chDir(imp.id), 'host', 'reference.png'), '⬆ import: the main host picture is the reference in its own folder');
  // ⬆ import (the JSON text the page reads from the file the user picks) into an existing channel
  const target = (await inv('yt:channel-save', { channel: { name: 'Empty one' } })).channel.id;
  r = await inv('yt:profile-copy', { action: 'import', json: JSON.stringify(data), into: target });
  assert(r.ok && !r.created && app.store.getChannel(target).profile.facts.length === 1 && app.store.getChannel(target).name === 'Empty one' && app.store.getChannel(target).host.reference, '⬆ import into a channel: its profile and host picture are loaded, its name stays');
  r = await inv('yt:profile-copy', { action: 'import', json: '{"kind":"something-else"}' });
  assert(!r.ok && r.error === 'NOT_A_PROFILE', 'a file that is not a profile is refused in plain words');
  r = await inv('yt:profile-copy', { action: 'import', json: JSON.stringify(Object.assign({}, data, { version: 99 })) });
  assert(!r.ok && r.error === 'NEWER_VERSION', 'a profile from a newer app: "update the app first"');
  r = await inv('yt:profile-copy', { action: 'fly', channel_id: NEWC });
  assert(!r.ok && r.error === 'BAD_ACTION', 'an unknown action: BAD_ACTION');

  console.log('\n== 6. logs ==');
  const all = JSON.stringify(logs);
  assert(logs.some(([k, d]) => k === 'yt-profile' && d.step === 'continuity' && d.flagged === 3), 'the continuity check is logged with counts');
  assert(!/Biscuit|Captain Nova|retired ship|Deep sea animals|Lamps on|boring/.test(all), 'no fact, name, description or script words in the logs');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { app.stop(); fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
