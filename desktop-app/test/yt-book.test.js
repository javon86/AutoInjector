'use strict';
// test/yt-book.test.js — 📖 Book → channel (yt-book.js) through the REAL yt-main.js handlers (a fake ipcMain):
// a fake Akọwe on a real local HTTP port (books, chapters, characters, chapter pictures, a finished trailer — real
// PNG / MP4 files made with ffmpeg), AI panes that answer the prompts, the test-only media stand-in. Checks the
// plan (trailer, the story in 60 s, chapter 1 in parts, spotlights), make (spotlight, chapter part read word for
// word with the book's own pictures, "Part N of M" + the book's line), the trailer reused from Akọwe and
// re-framed 9:16 for a Short (real ffmpeg), a stills trailer through the 🎞 trailer maker, the scheduler "feed",
// Akọwe off, the ?peek=1 reads, and that logs carry no book text.
// Run: node test/yt-book.test.js
process.env.AUTOINJECTOR_YT_SCHEDULER = '0';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Module = require('module');
const { execFileSync } = require('child_process');
const fakes = require('./fixtures/yt-fakes');
fakes.install(Module, { withUpload: false });
const { installYouTube } = require('../yt-main');
const bookLib = require('../yt-book');
const { nodeHttp } = require('../akowe-link-test');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-book-'));
const FF = fakes.FF;
function ff(args) { execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout: 120000 }); }
function probe(file) { try { execFileSync(FF, ['-hide_banner', '-i', file], { stdio: 'pipe' }); } catch (e) { return String(e.stderr || ''); } return ''; }

// ---------------------------------------------------------------- the book
const TITLE = 'The Salt Crown';
const CH1 = [];
for (let p = 0; p < 12; p++) CH1.push(`Paragraph ${p + 1} begins as the tide pulls at the harbour wall. Mara counts the boats that never came back and keeps the number to herself. The salt wind smells of iron and old rope tonight.`);
const CH1_TEXT = `# Chapter One\n\n${CH1.join('\n\n')}`;
const ASSETS = {};
fs.mkdirSync(path.join(TMP, 'assets'));
if (FF) {
  ff(['-f', 'lavfi', '-i', 'color=c=0x8a2be2:s=640x360:d=1', '-frames:v', '1', path.join(TMP, 'assets', 'pic1.png')]);
  ff(['-f', 'lavfi', '-i', 'color=c=0x228b22:s=640x360:d=1', '-frames:v', '1', path.join(TMP, 'assets', 'pic2.png')]);
  ff(['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=24:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(TMP, 'assets', 'trailer.mp4')]);
  ASSETS['a-pic1'] = ['image/png', path.join(TMP, 'assets', 'pic1.png')];
  ASSETS['a-pic2'] = ['image/png', path.join(TMP, 'assets', 'pic2.png')];
  ASSETS['a-trailer'] = ['video/mp4', path.join(TMP, 'assets', 'trailer.mp4')];
}
const PID = 'p-salt';
const BR = `/api/projects/${PID}/branches/main`;
const hits = [];
let akoweUp = true;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  hits.push(`${req.method} ${u.pathname}${u.search}`);
  if (req.headers.authorization !== 'Bearer tok-1') { res.writeHead(401); res.end('{}'); return; }
  const json = (o, st = 200) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  const p = u.pathname;
  if (p === '/api/projects') return json([{ project_id: PID, name: 'salt', profile: { title: TITLE, author: 'A. Writer', genre: 'fantasy', blurb: 'A harbour girl must steal back the crown the sea took.' } }, { project_id: 'p-test', test_book: true, profile: { title: 'Test' } }]);
  if (p === `${BR}/chapters`) return json({ chapters: [{ number: 1, title: 'The Harbour', words: 456, approved: true }, { number: 2, title: 'Iron Rope', words: 300, approved: true }] });
  if (p === `${BR}/chapters/1`) return json({ number: 1, title: 'The Harbour', words: 456, approved: true, text: CH1_TEXT, of: 2 });
  if (p === `${BR}/chapters/2`) return json({ number: 2, title: 'Iron Rope', words: 300, approved: true, text: 'Story two is short. It ends at dawn.', of: 2 });
  if (p === `${BR}/review/characters`) return json({ characters: [{ record_id: 'c1', name: 'Mara Vell', sheet: { role: 'hero', want: 'the crown' }, voice: { rhythm: 'clipped' } }, { record_id: 'c2', name: 'Old Tobin', sheet: { role: 'mentor' } }] });
  if (p === `${BR}/trailer`) return json({ trailer: FF ? { seconds: 4, mp4: { asset_id: 'a-trailer', url: `${BR}/assets/a-trailer/1` } } : null, out_of_date: false });
  if (p === `${BR}/pictures`) return json({ chapters: [{ number: 1, chapter_id: 'ch1', pictures: FF ? [{ picture: { url: `${BR}/assets/a-pic1/1` } }, { picture: { url: `${BR}/assets/a-pic2/1` } }] : [] }] });
  const m = /\/assets\/([^/]+)\/\d+$/.exec(p);
  if (m && ASSETS[m[1]]) { res.writeHead(200, { 'Content-Type': ASSETS[m[1]][0] }); fs.createReadStream(ASSETS[m[1]][1]).pipe(res); return; }
  json({ error: { code: 'NOT_FOUND' } }, 404);
});

// ---------------------------------------------------------------- the AIs
const prompts = [];
function answer(text, n) {
  prompts.push(text);
  if (/second reviewer of a YouTube narration script about an author's own novel/.test(text)) return JSON.stringify({ ok: true, hook_ok: true, length_ok: true, flagged_facts: [], issues: [], scenes: [] });
  if (/one picture prompt per scene/.test(text)) { const k = Number(/exactly (\d+) prompts/.exec(text)[1]); return JSON.stringify({ visuals: Array.from({ length: k }, (_, i) => `stormy harbour at night ${i + 1}, oil painting`) }); }
  if (/about the author's OWN book/.test(text)) {
    const s = (i) => ({ narration: `${i === 1 ? 'What would you steal back from the sea?' : `Beat ${i}.`} Mara Vell walks the harbour wall where the salt wind bites and the boats rock in the dark water tonight.`, visual: `harbour ${i}, moody painting`, onscreen: `Beat ${i}` });
    return JSON.stringify({ title: 'Meet Mara', scenes: [s(1), s(2), s(3)] });
  }
  return fakes.answerYouTubePrompt(text, n);
}

// ---------------------------------------------------------------- the app side
const handlers = {};
const logs = [];
let made = null; // the 🎞 trailer maker stand-in's last plan
const trailerMaker = {
  async list() { return { ok: true, items: [] }; },
  async make(req) {
    made = req;
    const out = path.join(TMP, 'stills-trailer.mp4');
    ff(['-f', 'lavfi', '-i', 'color=c=0x333366:s=1280x720:rate=24:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
    return { ok: true, path: out, mp4: out, seconds: 3 };
  },
};
let n = 0;
const app = installYouTube({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => path.join(TMP, 'yt'), logEvent: (k, d) => logs.push([k, d]), broadcast: () => {},
  askPane: async (site, text) => { n++; return { ok: true, text: answer(text, n) }; }, paneProblem: () => null,
  mediaDeps: () => ({ ffmpegPath: FF }), openPath: async () => '',
  akowe: { api: async (method, p, body, ms) => { if (!akoweUp) return { status: 0, json: null, error: 'NOT_READY' }; try { return await nodeHttp({ method, url: `http://127.0.0.1:${server.address().port}${p}`, headers: { Authorization: 'Bearer tok-1', Accept: 'application/json' }, body, timeoutMs: ms }); } catch (_) { return { status: 0 }; } }, conn: () => ({ base: `http://127.0.0.1:${server.address().port}`, token: 'tok-1' }) },
  trailer: () => trailerMaker,
});
const inv = (ch, p) => handlers[ch]({}, p || {});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  console.log('\n== pure parts ==');
  const ss = bookLib.sentences('# Heading\n\nOne two. Three four!\n\n***\n\nFive six?');
  assert(ss.length === 3 && ss[0].text === 'One two.' && ss[2].para, `sentences: headings / dividers skipped, paragraphs marked (${ss.map((x) => x.text).join(' | ')})`);
  const parts = bookLib.splitParts(CH1_TEXT, 150);
  assert(parts.length === 3 && parts.every((p) => p.length), `splitParts: ~456 words at 150 a part → 3 parts (got ${parts.length}; a small rest joins the last)`);
  assert(bookLib.partCount(456, 150) === 3 && bookLib.partCount(100, 150) === 1 && bookLib.partCount(0, 150) === 1, 'partCount');
  assert(bookLib.toScenes(bookLib.sentences(CH1_TEXT), 4).length >= 3, 'toScenes groups sentences into scenes');
  const nb = bookLib.normBook({ project_id: PID, kinds: 'trailer, spotlight, nope', feed: true, trailer: 'weird', characters: 99 });
  assert(nb.kinds.join() === 'trailer,spotlight' && nb.feed && nb.trailer === 'auto' && nb.characters === 20, 'normBook cleans the per-channel setting');
  assert(bookLib.parseDuration('  Duration: 00:01:02.50, start') === 62.5, 'parseDuration');

  console.log('\n== books and the per-channel setting ==');
  let r = await inv('yt:book');
  assert(r.ok && r.books.length === 1 && r.books[0].title === TITLE && r.books[0].author === 'A. Writer' && r.kinds.length === 5, 'yt:book lists the Akọwe books (test books left out) and the kinds');
  assert(hits.every((h) => !/\/branches\//.test(h) || /peek=1/.test(h)), 'every book page read carries ?peek=1 (looking is not opening the book)');
  const long = (await inv('yt:channel-save', { channel: { name: 'Salt Reads', format: 'long', target_seconds: 60, language: 'en', cadence: { days: [], time: '17:00' } } })).channel;
  r = await inv('yt:book', { channel_id: long.id });
  assert(!r.ok && r.error === 'NO_BOOK_SET', 'no book chosen yet → plain words');
  r = await inv('yt:channel-save', { channel: { id: long.id, book: { project_id: PID, characters: 2 } } });
  assert(r.ok && r.channel.book.project_id === PID && r.channel.name === 'Salt Reads' && r.channel.book.kinds.length === 4, 'the book is saved with the channel profile (a partial save keeps the rest)');
  assert(app.store.getChannel(long.id).book.characters === 2, '… and read back from disk');
  r = await inv('yt:book', { channel_id: long.id });
  const keys = r.ok ? r.items.map((x) => x.key) : [];
  assert(r.ok && keys.join() === 'trailer,story60,chapter:1:1,chapter:1:2,chapter:1:3,spotlight:mara-vell,spotlight:old-tobin', `the plan for a long channel: trailer, the story, chapter 1 in parts, 2 spotlights (${keys.join()})`);
  assert(r.book.title === TITLE && r.book.chapters === 2 && (FF ? !!r.book.trailer : r.book.trailer === null) && r.next.key === 'trailer', 'book facts and the next item');

  console.log('\n== a character spotlight (written from the book, second AI checks faithfulness) ==');
  r = await inv('yt:book-make', { channel_id: long.id, kind: 'spotlight', character: 'mara', wait: true });
  let ep = r.episode;
  assert(r.ok && ep && ep.state === 'review', `made and waits in review (${r.error || ''} ${r.message || ''})`);
  assert(ep.script.review.from_book && ep.script.review.by && !ep.script.review.same_ai && ep.script.scenes[0].narration.startsWith('What would you steal'), 'the script came from the book prompt and a second AI reviewed it');
  const wp = prompts.find((t) => /CHARACTER SPOTLIGHT/.test(t));
  assert(wp && /Mara Vell/.test(wp) && /NO SPOILERS/.test(wp) && /A harbour girl/.test(wp), 'the prompt carries the character sheet, the blurb and "no spoilers"');
  assert(/📖 From “The Salt Crown” by A\. Writer\./.test(ep.meta.description), 'the description carries the book\'s line');
  assert(ep.topic.includes('meet Mara Vell') && app.store.getEpisode(ep.id).book.key === 'spotlight:mara-vell', 'topic and the book key');

  console.log('\n== chapter 1, part 2 — the author\'s own words, the book\'s pictures ==');
  const visBefore = fakes.media.calls.filter((c) => c[0] === 'visual').length;
  r = await inv('yt:book-make', { channel_id: long.id, kind: 'chapter', chapter: 1, part: 2, wait: true });
  ep = app.store.getEpisode(r.episode && r.episode.id);
  assert(r.ok && ep && ep.state === 'review', 'made and waits in review');
  const narr = ep.script.scenes.map((s) => s.narration).join(' ');
  assert(/^Chapter 1, part 2 of 3\./.test(narr) && /Mara counts the boats that never came back/.test(narr) && !/Chapter One/.test(narr), 'the narration is the chapter\'s own text (heading not read), with "Chapter 1, part 2 of 3"');
  assert(ep.script.review.verbatim && ep.script.review.by === 'book' && ep.script.scenes[0].visual.startsWith('stormy harbour'), 'no AI rewrote it; an AI gave the picture prompts');
  if (FF) {
    const bp = (ep.files.visuals || []).filter((v) => /book-pic-0[12]\.png$/.test(v));
    assert(bp.length === 2 && bp.every((f) => fs.existsSync(f)), 'the chapter\'s two pictures from Akọwe are the first scenes\' pictures (downloaded, real PNGs)');
    const visMade = fakes.media.calls.filter((c) => c[0] === 'visual').length - visBefore;
    assert(visMade === ep.script.scenes.length - 2, `the pipeline made pictures only for the other scenes (${visMade} of ${ep.script.scenes.length})`);
  }
  assert(/\(Part 2 of 3\)$/.test(ep.meta.title), `the title says "Part 2 of 3" (${ep.meta.title})`);

  console.log('\n== the trailer on a Shorts channel: Akọwe\'s finished trailer, re-framed 9:16 ==');
  const shorts = (await inv('yt:channel-save', { channel: { name: 'Salt Shorts', format: 'shorts', target_seconds: 50, cadence: { days: [], time: '17:00' }, book: { project_id: PID, kinds: ['trailer', 'story60', 'chapter'] } } })).channel;
  r = await inv('yt:book', { channel_id: shorts.id });
  assert(r.ok && r.items.map((x) => x.key).join() === 'trailer,story60,chapter:1:1', 'a Shorts plan: the chapter is one teaser, only the chosen kinds');
  if (FF) {
    r = await inv('yt:book-make', { channel_id: shorts.id, kind: 'trailer', wait: true });
    ep = app.store.getEpisode(r.episode && r.episode.id);
    assert(r.ok && ep && ep.state === 'review' && ep.steps.assemble.source === 'trailer' && ep.steps.voice.source === 'trailer', `the trailer was reused: voice / pictures / video skipped (${r.message || ''})`);
    const info = probe(ep.files.video);
    assert(/1080x1920/.test(info) && /Audio/.test(info) && ep.files.video_seconds > 3 && ep.files.video_seconds <= 59, `re-framed to 1080×1920 with its sound, ${ep.files.video_seconds} s`);
    assert(ep.files.thumbnail && fs.existsSync(ep.files.thumbnail) && ep.files.visuals.length === 3, 'three frames for the thumbnail; the thumbnail step ran');
    assert(hits.some((h) => /assets\/a-trailer\/1\?peek=1/.test(h)), 'downloaded from Akọwe\'s asset (with ?peek=1)');

    console.log('\n== "make one from the book\'s pictures" (🎞 video-trailer.js maker) ==');
    await inv('yt:channel-save', { channel: { id: long.id, book: { trailer: 'make' } } });
    const save = ASSETS['a-trailer']; delete ASSETS['a-trailer'];
    r = await inv('yt:book-make', { channel_id: long.id, kind: 'trailer', wait: true });
    ASSETS['a-trailer'] = save;
    ep = app.store.getEpisode(r.episode && r.episode.id);
    assert(made && made.items[0].type === 'card' && made.items[0].text === TITLE && made.items.filter((x) => x.type === 'still').length === 2 && made.items[made.items.length - 1].text === 'Read the book' && made.wait === true, 'the trailer maker got: title card → the book\'s 2 pictures as stills → "Read the book"');
    assert(ep && ep.state === 'review' && /1280x720/.test(probe(ep.files.video)), 'its video is the episode\'s video (landscape for a long channel)');
  } else {
    // no ffmpeg (CI): the two trailers can't be rendered, so stand-in "made" trailer episodes take their place —
    // the feed / "next" / all-made checks below then see the same channel state as with the real renders
    console.log('  (ffmpeg not found — the trailer renders are skipped; stand-in trailer episodes are used)');
    for (const chId of [shorts.id, long.id]) {
      const e = app.store.createEpisode(chId, { origin: 'you', topic: 'trailer stand-in' }).episode;
      app.store.updateEpisode(e.id, { state: 'review', book: { project_id: PID, key: 'trailer', kind: 'trailer' } });
    }
  }

  console.log('\n== feed the channel from the book (the scheduler\'s new slot) ==');
  await inv('yt:channel-save', { channel: { id: shorts.id, book: { feed: true } } });
  await inv('yt:book', { channel_id: shorts.id }); // saves the plan the feed reads
  const slot = app.store.createEpisode(shorts.id, { origin: 'scheduler', publish_at: new Date(Date.now() + 86400000).toISOString() });
  const fed = app.store.getEpisode(slot.episode.id);
  assert(fed.book && fed.book.key === 'story60' && fed.steps.idea && /the story in 60 seconds/.test(fed.topic), `a new scheduled slot takes the next item from the book (${fed.book && fed.book.key})`);
  const own = app.store.createEpisode(shorts.id, { origin: 'you', topic: 'Something else' });
  assert(!app.store.getEpisode(own.episode.id).book, 'an episode you start yourself is left alone');

  console.log('\n== next / everything made / Akọwe off ==');
  r = await inv('yt:book-make', { channel_id: shorts.id, kind: 'next' });
  assert(r.ok && r.item.key === 'chapter:1:1', `"next" takes the first item not made yet (${r.item && r.item.key})`);
  r = await inv('yt:book-make', { channel_id: shorts.id, kind: 'next' });
  assert(!r.ok && r.error === 'ALL_MADE', 'all made → plain words');
  r = await inv('yt:book-make', { channel_id: shorts.id, kind: 'spotlight', character: 'Nobody' });
  assert(!r.ok && r.error === 'NO_CHARACTER' && /Mara Vell/.test(r.message), 'an unknown character → the book\'s characters');
  akoweUp = false;
  r = await inv('yt:book', {});
  assert(!r.ok && r.error === 'AKOWE_OFF' && /Akọwe is not running/.test(r.message), 'Akọwe off → plain words, no crash');
  akoweUp = true;

  console.log('\n== logs ==');
  const all = JSON.stringify(logs);
  assert(!all.includes('Salt Crown') && !all.includes('Mara') && !all.includes('harbour') && !all.includes('tok-1'), 'logs carry no title, character, book text or token');
  assert(logs.some(([k, d]) => k === 'yt-book' && d.kind === 'spotlight'), 'yt-book logs ids and kinds');

  app.stop(); server.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
