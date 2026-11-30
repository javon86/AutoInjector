'use strict';
// test/yt-lang.test.js — 🌍 more languages (yt-lang.js) through the REAL yt-main.js handlers and the REAL
// yt-upload.js client, against a fake Google on a local port (h.fetch sends googleapis.com there — never the real
// Google): translate (an AI pane answers), the .srt subtitles timed from the voice files, translated titles via
// videos.update (localizations), caption tracks via captions.insert (multipart, the force-ssl permission checked),
// the quota counted, a sister channel's re-voiced copy (same pictures, new voice, waits in review), "do it for me",
// the honest limits, and logs without titles or tokens.
// Run: node test/yt-lang.test.js
process.env.AUTOINJECTOR_YT_SCHEDULER = '0';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Module = require('module');
const fakes = require('./fixtures/yt-fakes');
// only the media part is a stand-in; yt-upload.js is the real one
const origLoad = Module._load;
Module._load = function (request) { if (request === './yt-media') return fakes.media; return origLoad.apply(this, arguments); };
const { installYouTube } = require('../yt-main');
const langLib = require('../yt-lang');
const { createYouTubeClient } = require('../yt-upload');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(40); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-lang-'));

// ---------------------------------------------------------------- fake Google
const G = { videos: {}, updates: [], captions: [], auth: [] };
const google = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (d) => chunks.push(d));
  req.on('end', () => {
    const u = new URL(req.url, 'http://x');
    const body = Buffer.concat(chunks);
    G.auth.push(req.headers.authorization);
    const json = (o, st = 200) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.method === 'GET' && u.pathname === '/youtube/v3/videos') {
      const v = G.videos[u.searchParams.get('id')];
      return json({ items: v ? [JSON.parse(JSON.stringify(v))] : [] });
    }
    if (req.method === 'PUT' && u.pathname === '/youtube/v3/videos') {
      const b = JSON.parse(body.toString('utf8'));
      G.updates.push({ part: u.searchParams.get('part'), body: b });
      if (!b.snippet || !b.snippet.title || !b.snippet.categoryId || !b.snippet.defaultLanguage) return json({ error: { code: 400, errors: [{ reason: 'invalidRequest' }] } }, 400);
      Object.assign(G.videos[b.id], { snippet: b.snippet, localizations: b.localizations });
      return json(b);
    }
    if (req.method === 'POST' && u.pathname === '/upload/youtube/v3/captions') {
      const ct = String(req.headers['content-type'] || '');
      const boundary = (/boundary=([^;]+)/.exec(ct) || [])[1];
      const parts = body.toString('utf8').split(`--${boundary}`).filter((p) => p.trim() && p.trim() !== '--');
      const meta = JSON.parse(parts[0].split('\r\n\r\n')[1].trim());
      const file = parts[1].split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '');
      G.captions.push({ query: u.search, meta, file, type: ct });
      return json({ id: `cap-${G.captions.length}`, snippet: meta.snippet });
    }
    json({ error: { code: 404, errors: [{ reason: 'notFound' }] } }, 404);
  });
});
const toFake = (url) => String(url).replace('https://www.googleapis.com', `http://127.0.0.1:${google.address().port}`);
const gFetch = (url, opts) => fetch(toFake(url), opts);

// the user's connection, as yt-upload.js saves it (tokens sealed with the secret store; a stand-in seal here)
const secrets = { available: () => true, seal: (s) => `S:${Buffer.from(String(s)).toString('base64')}`, open: (s) => Buffer.from(String(s).slice(2), 'base64').toString('utf8') };
function writeState(dir, scope) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'upload-state.json'), JSON.stringify({ clientId: 'abcdefgh123.apps.googleusercontent.com', clientSecretSealed: secrets.seal('csecret'), tokensSealed: secrets.seal(JSON.stringify({ access_token: 'at-123', refresh_token: 'rt-1', expires_at: Date.now() + 3600e3, scope })), channel: { title: 'Mine' } }));
}
const ALL_SCOPES = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube https://www.googleapis.com/auth/youtube.force-ssl';

// ---------------------------------------------------------------- the AIs
let failNextTranslation = false;
function answer(text, n) {
  if (/Translate this YouTube video's title/.test(text)) {
    const lang = /into [^(]+\(([^)]+)\)/.exec(text)[1];
    const lines = JSON.parse(/Narration \(\d+ scenes\):\n(\[[\s\S]*?\])\n\nAnswer/.exec(text)[1]);
    if (failNextTranslation) { failNextTranslation = false; return JSON.stringify({ title: 'x', description: 'y', narration: ['only one'] }); }
    return JSON.stringify({ title: `[${lang}] El faro`, description: `[${lang}] Tres historias.\n#Shorts`, narration: lines.map((l, i) => `[${lang}] escena ${i + 1}: ${l.split(' ').slice(0, 8).join(' ')}`) });
  }
  return fakes.answerYouTubePrompt(text, n);
}

const handlers = {};
const logs = [];
const events = [];
let n = 0;
const ROOT = path.join(TMP, 'yt');
writeState(ROOT, ALL_SCOPES);
const app = installYouTube({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => ROOT, logEvent: (k, d) => logs.push([k, d]),
  broadcast: (ch, p) => events.push([ch, p]), askPane: async (site, text) => { n++; return { ok: true, text: answer(text, n) }; }, paneProblem: () => null,
  mediaDeps: () => ({ ffmpegPath: fakes.FF }), openPath: async () => '', secrets, fetch: gFetch, openExternal: async () => {},
});
const inv = (ch, p) => handlers[ch]({}, p || {});

(async () => {
  await new Promise((r) => google.listen(0, '127.0.0.1', r));

  console.log('\n== pure parts ==');
  assert(langLib.srtTime(3661.5) === '01:01:01,500', 'srtTime');
  const srt = langLib.buildSrt(['Hello there. This is the first scene of the video, which is long enough to split into two cues for sure.', 'Second.'], [6, 2]);
  const cues = srt.trim().split(/\n\n/);
  assert(cues.length === 3 && /^1\n00:00:00,000 --> /.test(cues[0]) && /00:00:06,000 --> 00:00:07,980\nSecond\./.test(cues[2]), `buildSrt: scene 1 split by characters over 6 s, scene 2 starts at 6 s (${cues.length} cues)`);
  assert(langLib.cueChunks('a '.repeat(60)).every((c) => c.split('\n').every((l) => l.length <= 46)), 'cues: at most two lines of ~42 characters');
  assert(langLib.sceneSeconds({ files: { voice_seconds: [1.5, 2] }, script: { scenes: [{}, {}] } }, 2).join() === '1.5,2' && langLib.sceneSeconds({ files: { video_seconds: 10 }, script: { scenes: [{ narration: 'a b c' }, { narration: 'd e f g h i j' }] } }, 2).map(Math.round).join() === '3,7', 'scene timing: the voice files, else the video shared by words');
  const nl = langLib.normLanguages({ targets: 'es, fr,  xx-!!, de', sisters: { es: 'ch-abcd1234', fr: 'nope' }, auto: true });
  assert(nl.targets.join() === 'es,fr,de' && nl.sisters.es === 'ch-abcd1234' && !nl.sisters.fr && nl.auto && nl.localize && nl.captions, 'normLanguages cleans the per-channel setting');
  const mp = langLib.multipart({ a: 1 }, 'SRT', 'application/octet-stream');
  assert(/^multipart\/related; boundary=/.test(mp.contentType) && mp.body.toString().includes('{"a":1}') && mp.body.toString().includes('SRT'), 'multipart/related body for captions.insert');
  assert(langLib.LIMITS_TEXT.some((t) => /cannot add a second audio track/.test(t)), 'the honest limit: no API for a dubbed audio track');

  console.log('\n== a channel with languages, an episode ==');
  const main = (await inv('yt:channel-save', { channel: { name: 'Lighthouses', format: 'shorts', language: 'en', cadence: { days: [], time: '17:00' }, languages: { targets: ['es', 'fr'] } } })).channel;
  const sis = (await inv('yt:channel-save', { channel: { name: 'Faros', format: 'shorts', language: 'es', voice: 'es-voice', cadence: { days: [], time: '17:00' } } })).channel;
  let r = await inv('yt:channel-save', { channel: { id: main.id, languages: { targets: ['es', 'fr'], sisters: { es: sis.id } } } });
  assert(r.ok && r.channel.languages.targets.join() === 'es,fr' && r.channel.languages.sisters.es === sis.id && !r.channel.languages.auto, 'saved with the channel profile');
  r = await inv('yt:episode-make', { channel_id: main.id, topic: 'Lighthouse keepers', wait: true });
  const id = r.episode.id;
  assert(r.ok && r.episode.state === 'review', 'an episode waits in review');
  r = await inv('yt:lang-run', { id, action: 'push' });
  assert(!r.ok && r.error === 'NOT_UPLOADED' && /after the upload/.test(r.message), 'send before the upload → plain words (with the export-only hint)');

  console.log('\n== 🌍 translate ==');
  failNextTranslation = true;
  r = await inv('yt:lang-run', { id, action: 'translate', wait: true });
  assert(r.ok && r.translated.join() === 'fr' && r.failed.join() === 'es', `a translation that does not match the script is refused (${r.message})`);
  r = await inv('yt:lang-run', { id, action: 'translate', langs: ['es'], wait: true });
  assert(r.ok && r.translated.join() === 'es', 'translated again (one language)');
  let st = await inv('yt:lang', { id });
  const ep = app.store.getEpisode(id);
  assert(st.ok && st.langs.es.state === 'ready' && st.langs.es.title === '[es] El faro' && st.langs.fr.state === 'ready' && st.captions_permission === true, 'status: both ready, the permission is there');
  const esSrt = fs.readFileSync(ep.translations.langs.es.srt, 'utf8');
  const enSrt = fs.readFileSync(ep.translations.original.srt, 'utf8');
  assert(/\[es\] escena 1/.test(esSrt) && /00:00:01,000 --> |00:00:00,/.test(esSrt) && /What did the keeper see/.test(enSrt), 'the .srt files: the translation and the original narration, timed from the voice files');
  assert(st.limits.length === 4, 'the limits come with the status');

  console.log('\n== ⬆ send to YouTube (real yt-upload client, fake Google) ==');
  G.videos.vid1 = { id: 'vid1', snippet: { title: 'Lighthouse', description: 'Three stories', categoryId: '27', tags: ['sea'] }, localizations: { de: { title: 'Leuchtturm', description: '' } } };
  app.store.updateEpisode(id, (e) => { e.state = 'scheduled'; e.youtube = { video_id: 'vid1', url: 'https://youtu.be/vid1' }; return e; });
  r = await inv('yt:lang-run', { id, action: 'push' });
  assert(r.ok && r.done.localized.sort().join() === 'es,fr' && r.done.captions.sort().join() === 'en,es,fr', `translated titles + 3 subtitle tracks (${r.message})`);
  const up = G.updates[0];
  assert(up && up.part === 'snippet,localizations' && up.body.localizations.es.title === '[es] El faro' && up.body.localizations.de.title === 'Leuchtturm' && up.body.snippet.defaultLanguage === 'en' && up.body.snippet.title === 'Lighthouse' && up.body.snippet.categoryId === '27', 'videos.update keeps the snippet, sets defaultLanguage, keeps other localizations');
  const caps = G.captions.map((c) => c.meta.snippet.language).sort().join();
  assert(caps === 'en,es,fr' && G.captions.every((c) => /uploadType=multipart/.test(c.query) && c.meta.snippet.videoId === 'vid1' && c.meta.snippet.isDraft === false && /-->/.test(c.file)), 'captions.insert: multipart with the snippet and the .srt');
  assert(G.auth.every((a) => a === 'Bearer at-123'), 'every call carries the user\'s own token');
  const q = (await inv('yt:status')).upload.quota;
  assert(q && q.calls['videos.update'] === 1 && q.calls['captions.insert'] === 3 && q.used >= 1251, `the quota counts it (${q && q.used} units)`);
  st = await inv('yt:lang', { id });
  assert(st.langs.es.state === 'pushed' && st.langs.es.localized_at && st.langs.es.caption_at && st.original.caption_id === 'cap-1', 'status: on YouTube');
  r = await inv('yt:lang-run', { id, action: 'push' });
  assert(r.ok && !r.done.captions.length && G.captions.length === 3, 'sending again does not upload the same subtitles twice');

  console.log('\n== without the subtitles permission (connected before this part) ==');
  const OLD = path.join(TMP, 'old');
  writeState(OLD, 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube');
  const oldClient = createYouTubeClient({ secrets, fetch: gFetch, dir: OLD, log: () => {} });
  const lang2 = langLib.createYtLang({ store: app.store, ai: app.ai, client: () => oldClient });
  app.store.updateEpisode(id, (e) => { e.translations.langs.fr.caption_id = null; e.translations.langs.fr.localized_at = null; return e; });
  const before = G.captions.length;
  r = await lang2.push(id, { langs: ['fr'] });
  assert(r.ok && r.done.localized.join() === 'fr' && r.needs === 'connect' && /Connect YouTube once more/.test(r.message) && G.captions.length === before, 'titles go up; subtitles wait and the message says to connect once more');

  console.log('\n== 🎙 the sister channel\'s re-voiced copy ==');
  r = await inv('yt:lang-run', { id, action: 'sister', lang: 'fr' });
  assert(!r.ok && r.error === 'NO_SISTER', 'no sister for fr → plain words');
  const callsBefore = fakes.media.calls.length;
  r = await inv('yt:lang-run', { id, action: 'sister', lang: 'es' });
  assert(r.ok && r.episode.channel_id === sis.id && /Faros/.test(r.message), 'started on the sister channel');
  const sid = r.episode.id;
  const sep = await until(() => { const e = app.store.getEpisode(sid); return e && e.state === 'review' ? e : null; });
  assert(sep && sep.script.scenes[0].narration.startsWith('[es] escena 1') && sep.meta.language === 'es' && sep.source.episode_id === id, 'it waits in review with the Spanish narration');
  const newCalls = fakes.media.calls.slice(callsBefore).map((c) => c[0]);
  assert(newCalls.includes('voice') && !newCalls.includes('visual') && sep.files.visuals.every((f) => fs.existsSync(f) && f.startsWith(sep.dir)), 'new voice, the same pictures (copied into its own folder)');
  r = await inv('yt:lang-run', { id, action: 'sister', lang: 'es' });
  assert(r.ok && r.existing, 'asking again does not make a second copy');

  console.log('\n== "do it for me" ==');
  await inv('yt:channel-save', { channel: { id: main.id, languages: { auto: true, targets: ['es'] } } });
  r = await inv('yt:episode-make', { channel_id: main.id, topic: 'Lighthouse ghosts', wait: true });
  const id2 = r.episode.id;
  const t2 = await until(() => { const e = app.store.getEpisode(id2); return e.translations && e.translations.langs && e.translations.langs.es && e.translations.langs.es.state === 'ready' ? e : null; });
  assert(t2, 'translated by itself when it reached the review');
  G.videos.vid2 = { id: 'vid2', snippet: { title: 'Ghosts', description: '', categoryId: '27' } };
  app.store.updateEpisode(id2, (e) => { e.state = 'approved'; return e; });
  const sis2 = await until(() => { const e = app.store.getEpisode(id2); return e.translations.langs.es.sister_id || null; });
  assert(sis2, 'the sister copy started when it was approved');
  app.store.updateEpisode(id2, (e) => { e.state = 'scheduled'; e.youtube = { video_id: 'vid2' }; return e; });
  const pushed = await until(() => { const e = app.store.getEpisode(id2); return e.translations.langs.es.caption_at ? e : null; });
  assert(pushed && G.videos.vid2.localizations.es.title === '[es] El faro', 'sent to YouTube by itself after the upload');
  assert(events.some(([c, p]) => c === 'yt' && p.type === 'notice' && /On YouTube now/.test(p.text)), 'a notice says what went up');

  console.log('\n== errors and logs ==');
  r = await inv('yt:lang-run', { id: 'ep-nope-1234', action: 'translate' });
  assert(!r.ok && r.error === 'NO_EPISODE', 'an unknown episode');
  r = await inv('yt:lang-run', { id, action: 'dance' });
  assert(!r.ok && r.error === 'BAD_ACTION', 'an unknown action');
  r = await inv('yt:lang', {});
  assert(r.ok && r.episodes.length >= 2 && r.episodes.find((e) => e.id === id).langs.es.captions, 'the overview lists episodes and their languages');
  const all = JSON.stringify(logs);
  assert(!all.includes('El faro') && !all.includes('Lighthouse') && !all.includes('at-123') && !all.includes('csecret'), 'logs carry no title, script or token');
  assert(logs.some(([k, d]) => k === 'yt-lang' && d.step === 'caption' && d.outcome === 'done'), 'yt-lang logs steps and outcomes');

  app.stop(); google.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
