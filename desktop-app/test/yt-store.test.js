'use strict';
// test/yt-store.test.js — 📺 YouTube store: channels (defaults, validation, remove keeps the files), episodes (create,
// update, the episode shape the other parts rely on, the index survives a new store = a restart), safe writes
// (a damaged file is read from its .bak), settings, and "no repeats" (same topic, script overlap).
// Run: node test/yt-store.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('../yt-store');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-store-'));

console.log('\n== channels ==');
let t = Date.parse('2026-12-01T10:00:00Z');
const logs = [];
const store = S.createYtStore({ root: TMP, now: () => t, log: (k, d) => logs.push([k, d]) });
let r = store.saveChannel({ name: 'Deep Sea Facts', niche: 'ocean animals', topics: 'The anglerfish\nWhy whales sing\n', format: 'shorts', target_seconds: 300, cadence: { days: [1, 3, 5, 9], time: '17:00' } });
assert(r.ok && r.created && /^ch-[0-9a-f]{8}$/.test(r.channel.id), `a channel is created with an id (${r.channel.id})`);
const ch = r.channel;
assert(ch.target_seconds === 60, 'a Short is capped at 60 s');
assert(ch.topics.length === 2 && ch.topics[1] === 'Why whales sing', 'topics from lines');
assert(JSON.stringify(ch.cadence) === JSON.stringify({ days: [1, 3, 5], time: '17:00' }), 'cadence: bad days dropped');
assert(ch.approval === 'review' && ch.synthetic_media === true && ch.made_for_kids === false, 'defaults: "Show me first", synthetic disclosure ON, not for kids');
assert(ch.writer === 'auto' && ch.reviewer === 'auto' && ch.language === 'en' && ch.meta_style.category === '27', 'defaults: auto writer/reviewer, English, Education');
assert(fs.existsSync(path.join(TMP, ch.id, 'channel.json')) && fs.existsSync(path.join(TMP, ch.id, 'episodes')), 'one folder per channel: channel.json + episodes/');
r = store.saveChannel({ id: ch.id, approval: 'auto', format: 'long', target_seconds: 600, language: 'not a lang!', synthetic_media: false });
assert(r.ok && !r.created && r.channel.approval === 'auto' && r.channel.format === 'long' && r.channel.target_seconds === 600 && r.channel.language === 'en' && r.channel.synthetic_media === false && r.channel.name === 'Deep Sea Facts', 'update keeps the rest; bad language → en');
assert(store.saveChannel({ id: 'ch-deadbeef', name: 'x' }).error === 'NO_CHANNEL', 'updating an unknown channel → NO_CHANNEL');
store.saveChannel({ id: ch.id, format: 'shorts', approval: 'review', synthetic_media: true });
const ch2 = store.saveChannel({ name: 'Second' }).channel;
assert(store.listChannels().length === 2, 'two channels listed');
{ // report #6: a new channel without a name (🎩 Alfred's yt.channel_save may leave it out) gets a free default, never a duplicate
  const s2 = S.createYtStore({ root: fs.mkdtempSync(path.join(TMP, 'names-')), now: () => t });
  const a = s2.saveChannel({}).channel, b = s2.saveChannel({ name: '   ' }).channel, c = s2.saveChannel({ niche: 'x' }).channel;
  assert(a.name === 'My channel' && b.name === 'My channel 2' && c.name === 'My channel 3', `blank names → "My channel", "My channel 2", "My channel 3" (${a.name} / ${b.name} / ${c.name})`);
  assert(s2.saveChannel({ id: b.id, name: '' }).channel.name === 'My channel 2', 'editing with a blank name keeps the channel\'s name');
  assert(s2.saveChannel({ name: 'Ocean Facts' }).channel.name === 'Ocean Facts', 'a given name is kept as it is');
}

console.log('\n== episodes ==');
r = store.createEpisode(ch.id, { topic: 'The anglerfish', publish_at: '2026-12-02T17:00:00Z' });
const ep = r.episode;
assert(r.ok && /^ep-20261201-[0-9a-f]{6}$/.test(ep.id) && ep.state === 'idea' && ep.publish_at === '2026-12-02T17:00:00.000Z', `episode created (${ep.id})`);
for (const k of ['id', 'channel_id', 'state', 'topic', 'script', 'files', 'meta', 'publish_at', 'youtube', 'errors', 'created_at', 'updated_at']) assert(k in ep, `episode has "${k}"`);
assert(Array.isArray(ep.script.scenes) && Array.isArray(ep.files.voice) && Array.isArray(ep.files.visuals) && 'video' in ep.files && 'thumbnail' in ep.files, 'script.scenes + files.voice/visuals/video/thumbnail');
assert(ep.meta.syntheticMedia === true && ep.meta.madeForKids === false && ep.meta.category === '27', 'meta starts from the channel (synthetic on)');
assert(ep.dir === path.join(TMP, ch.id, 'episodes', ep.id), 'episodes/<id>/ folder');
assert(store.createEpisode('ch-nope1234').error === 'NO_CHANNEL', 'no channel → NO_CHANNEL');
t += 1000;
let u = store.updateEpisode(ep.id, { state: 'script' });
assert(u.state === 'script' && u.updated_at !== ep.updated_at, 'update moves the state on');
u = store.updateEpisode(ep.id, { state: 'nonsense' });
assert(u.state === 'script', 'an unknown state is refused');
u = store.setScenes(ep.id, [{ narration: 'An anglerfish lights its own lure.', visual: 'deep sea fish with glowing lure', onscreen: 'Built-in flashlight' }, { narration: '' }, 'junk']);
assert(u.script.scenes.length === 1 && u.script.scenes[0].onscreen === 'Built-in flashlight', 'scenes normalized (empty dropped)');
u = store.addError(ep.id, 'voice', 'VOICE_FAILED', 'no voice');
assert(u.errors.length === 1 && u.errors[0].code === 'VOICE_FAILED', 'errors recorded');
assert(logs.every(([, d]) => !JSON.stringify(d).includes('anglerfish')), 'logs carry no topic / script text');

console.log('\n== a restart (a new store on the same folder) ==');
const store2 = S.createYtStore({ root: TMP, now: () => t });
const back = store2.getEpisode(ep.id);
assert(back && back.state === 'script' && back.script.scenes.length === 1, 'the episode is found again after a restart');
assert(store2.listEpisodes({ channel_id: ch.id }).length === 1 && store2.listEpisodes({ state: ['script'] }).length === 1 && store2.listEpisodes({ state: 'review' }).length === 0, 'list filters by channel and state');

console.log('\n== safe writes ==');
const f = path.join(TMP, ch.id, 'episodes', ep.id, 'episode.json');
store.updateEpisode(ep.id, { topic: 'The anglerfish' });
fs.writeFileSync(f, '{ broken');
const fromBak = store.getEpisode(ep.id);
assert(fromBak && fromBak.id === ep.id && fromBak.state === 'script', 'a damaged episode.json is read from its .bak');
assert(!fs.readdirSync(path.dirname(f)).some((n) => n.endsWith('.tmp')), 'no temp files left behind');

console.log('\n== settings ==');
let s = store.getSettings();
assert(s.scheduler.enabled === true && s.scheduler.make_ahead_days === 3 && s.scheduler.idle_only === true, 'default settings');
s = store.saveSettings({ scheduler: { make_ahead_days: 99, enabled: false } });
assert(s.scheduler.make_ahead_days === 14 && s.scheduler.enabled === false && s.scheduler.idle_only === true, 'settings saved and clamped');
store.saveSettings({ scheduler: { enabled: true, make_ahead_days: 3 } });

console.log('\n== no repeats ==');
assert(S.sameTopic('Why whales sing', 'Why do whales sing?'), 'same topic, re-worded');
assert(S.sameTopic('The anglerfish', 'anglerfish'), 'same topic without "the"');
assert(!S.sameTopic('Why whales sing', 'How octopuses change colour'), 'different topics');
assert(store.isDuplicateTopic(ch.id, 'the Anglerfish!') && !store.isDuplicateTopic(ch.id, 'Giant squid'), 'isDuplicateTopic looks at this channel\'s earlier episodes');
assert(!store.isDuplicateTopic(ch2.id, 'The anglerfish'), '…and only this channel');
assert(S.scriptOverlap('the quick brown fox jumps over the lazy dog today', 'the quick brown fox jumps over the lazy dog again') > 0.5 && S.scriptOverlap('a b c d e', 'f g h i j') === 0, 'script overlap');
store.updateEpisode(ep.id, { state: 'dropped' });
assert(!store.isDuplicateTopic(ch.id, 'The anglerfish'), 'a dropped episode\'s topic is free again');

console.log('\n== remove a channel ==');
r = store.removeChannel(ch2.id);
assert(r.ok && fs.existsSync(r.folder) && !store.getChannel(ch2.id) && store.listChannels().length === 1, 'removed from the list, the folder is kept (renamed)');

console.log(`\n${passed} passed, ${failed} failed`);
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
process.exit(failed ? 1 : 0);
