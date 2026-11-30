'use strict';
// test/yt-content.test.js — 📺 the content features through the REAL pipeline (yt-pipeline.js + yt-store.js) with
// a fake AI (writer, reviewer, fact checker, three debating panes) and stand-in media; source links are opened
// on a fake local web server (never the internet), Akọwe's story map comes from a fake akoweApi:
//   🔎 facts · 🧩 series & playlists · 🗣 pronunciation · 📖 story Shorts · ⚖ debates · ♻ remix
// plus the channel settings merge and yt-upload's videoStats against a fake Google server.
// Run: node test/yt-content.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const S = require('../yt-store');
const P = require('../yt-pipeline');
const { createContent } = require('../yt-content');
const settings = require('../yt-content-settings');
const factsLib = require('../yt-facts');
const { applyPronunciation } = require('../yt-pronounce');
const { titleWithPart } = require('../yt-series');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-content-'));
let t = Date.parse('2026-12-01T10:00:00Z');
const now = () => t;

// ---------------- a fake web server for the source links
let BASE = '';
const hits = [];
const web = http.createServer((req, res) => {
  hits.push(`${req.method} ${req.url}`);
  if (req.url === '/ok') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(req.method === 'HEAD' ? undefined : '<p>yes</p>'); return; }
  if (req.url === '/nohead') { res.writeHead(req.method === 'HEAD' ? 405 : 200); res.end(); return; }
  res.writeHead(404); res.end();
});

// ---------------- the fake AI
const WORDS = 'ocean deep light glow hunt prey dark cold blue fish squid whale reef tide current pressure abyss shell fin jaw tooth eye lure swim drift silent ancient strange giant tiny bright shadow trench vent warm bubble coral sand storm night'.split(' ');
function words(seed, n) { let h = 0; for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0; const out = []; for (let i = 0; i < n; i++) { h = (h * 1103515245 + 12345) >>> 0; out.push(WORDS[h % WORDS.length]); } return out.join(' '); }
const ai = {
  calls: [], claims: null, failFacts: false, outline: null,
  async ask({ who, role, prompt, avoid }) {
    const kind = /careful fact checker/.test(prompt) ? 'facts' : /Plan a \d+-part YouTube series/.test(prompt) ? 'outline' : /Summarize this episode of a serialized story/.test(prompt) ? 'summary'
      : /You are the judge of a debate/.test(prompt) ? 'judge' : /public debate/.test(prompt) ? 'turn' : /second reviewer/.test(prompt) ? 'review' : /title, description and tags/.test(prompt) ? 'meta' : /Suggest \d+ fresh/.test(prompt) ? 'ideas' : 'script';
    const used = who && who !== 'auto' ? who : role === 'reviewer' ? (avoid === 'claude' ? 'gemini' : 'claude') : 'claude';
    this.calls.push({ kind, who: used, role, prompt });
    const n = this.calls.length;
    if (kind === 'facts') {
      if (this.failFacts) return { ok: false, error: 'BUSY', say: 'busy' };
      return { ok: true, who: used, text: JSON.stringify({ claims: this.claims || [
        { scene: 1, claim: 'Anglerfish live below 1,000 m.', verdict: 'supported', source_title: 'Ocean Museum', url: `${BASE}/ok`, note: '' },
        { scene: 2, claim: 'Their lure glows with bacteria.', verdict: 'supported', source_title: 'Gone page', url: `${BASE}/gone` },
        { scene: 3, claim: 'They can see colour.', verdict: 'unsupported', url: '', note: 'No source says so.' },
        { scene: 3, claim: 'Router claim', verdict: 'supported', url: 'http://192.168.1.1/admin' },
      ] }) };
    }
    if (kind === 'outline') return { ok: true, who: used, text: JSON.stringify({ parts: this.outline || ['The sunlit zone', 'The twilight zone', 'The midnight zone'] }) };
    if (kind === 'summary') return { ok: true, who: used, text: JSON.stringify({ summary: `Summary of call ${n}: Mara opens the door.`, cliffhanger: `A voice answers ${n}.`, threads: ['Who built the door?'], new_facts: ['Mara is left-handed'] }) };
    if (kind === 'turn') { const side = /You argue FOR/.test(prompt) ? 'for' : 'against'; return { ok: true, who: used, text: JSON.stringify({ argument: `${side} speaks ${n}: ${words(`t${n}`, 20)}.`, visual: `${side} podium` }) }; }
    if (kind === 'judge') return { ok: true, who: used, text: JSON.stringify({ winner: 'against', verdict: 'Against answered every point and gave evidence. Against wins.', reason: 'evidence' }) };
    if (kind === 'review') return { ok: true, who: used, text: JSON.stringify({ ok: true, hook_ok: true, length_ok: true, flagged_facts: [], issues: [], scenes: [] }) };
    if (kind === 'meta') return { ok: true, who: used, text: JSON.stringify({ title: `A title ${n}`, description: 'What you learn.', tags: ['ocean'] }) };
    if (kind === 'ideas') return { ok: true, who: used, text: JSON.stringify({ topics: [`Idea ${n}`] }) };
    const sc = (i) => ({ narration: `Scene ${i}. Nguyen and GIF ${words(`${n}-${i}`, 22)}.`, visual: `picture ${i}`, onscreen: `On ${i}` });
    return { ok: true, who: used, text: JSON.stringify({ title: `Script ${n}`, scenes: [sc(1), sc(2), sc(3), sc(4)] }) };
  },
  of(kind) { return this.calls.filter((c) => c.kind === kind); },
};
// ---------------- stand-in media
const media = {
  voices: [],
  async makeVoice(scene, opts) { this.voices.push({ narration: scene.narration, voice: opts.voice, speaker: scene.speaker, ep: opts.episode.id }); const p = path.join(opts.dir, `voice-${opts.index + 1}.wav`); fs.writeFileSync(p, 'RIFF'); return { ok: true, path: p, seconds: 10 }; },
  async makeVisual(scene, opts) { const p = path.join(opts.dir, `scene-${opts.index + 1}.png`); fs.writeFileSync(p, 'PNG'); return p; },
  async assembleVideo(ep, opts) { this.lastFormat = opts.format; const p = path.join(opts.dir, 'video.mp4'); fs.writeFileSync(p, 'MP4'); return { ok: true, path: p, seconds: opts.format === 'shorts' ? 50 : 300 }; },
  async makeThumbnails(ep, opts) { const p = path.join(opts.dir, 'thumb-1.jpg'); fs.writeFileSync(p, 'JPG'); return [p]; },
};

(async () => {
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${web.address().port}`;
  const logs = [];
  const store = S.createYtStore({ root: TMP, now, log: (k, d) => logs.push([k, d]) });
  const akowe = { up: true, calls: [] };
  const akoweApi = async (m, p) => {
    akowe.calls.push(`${m} ${p}`);
    if (!akowe.up) return { status: 0, json: null, error: 'NOT_READY' };
    if (p === '/api/projects') return { status: 200, json: [{ project_id: 'bk-1', name: 'The Door' }] };
    if (/\/storymap$/.test(p)) return { status: 200, json: { nodes: [{ id: 'C:1', kind: 'C', name: 'Mara Vell', note: 'the keeper', main: true }, { id: 'P:1', kind: 'P', name: 'The lighthouse' }], links: [{ id: 'L1', status: 'locked', line: 'Mara Vell fears the sea', from: 'C:1', to: 'P:1' }, { id: 'L2', status: 'draft', line: 'a draft link' }], gaps: [{ text: 'Who built the door?' }] } };
    return { status: 404, json: null };
  };
  const stats = async (ids) => ({ ok: true, stats: Object.fromEntries(ids.map((id) => [id, { views: id === 'vid-b' ? 900 : 100, likes: 3, comments: 1 }])) });
  const content = createContent({ store, ai, log: (k, d) => logs.push([k, d]), fetch: (...a) => fetch(...a), akoweApi, stats, now, allowLinkHosts: ['127.0.0.1'] });
  const pipeline = P.createYtPipeline({ store, ai, media, log: (k, d) => logs.push([k, d]), now, extensions: content.extensions, uploader: null });
  const C = content.parts;

  console.log('\n== settings (channel.content) ==');
  let ch = store.saveChannel({ name: 'Ocean Facts', niche: 'deep sea', format: 'shorts', target_seconds: 50, voice: 'narrator' }).channel;
  assert(ch.content && ch.content.facts.on === true && ch.content.series.on === true && ch.content.story.on === false && ch.content.debate.on === false && ch.content.remix.on === true && ch.content.pronunciation.words.length === 0, 'a new channel gets the defaults: facts, series, remix on; story, debate off');
  ch = store.saveChannel({ id: ch.id, content: { pronunciation: { words: 'Nguyen = win\nGIF => jif\n = nothing\nGIF = again' } } }).channel;
  assert(ch.content.pronunciation.words.length === 2 && ch.content.pronunciation.words[1].say === 'jif' && ch.content.facts.on === true, 'a partial save ("word = say" lines) keeps the other sections; blanks / duplicates dropped');
  ch = store.saveChannel({ id: ch.id, niche: 'the deep sea' }).channel;
  assert(ch.content.pronunciation.words.length === 2, 'saving other fields keeps the content settings');
  assert(settings.normContent({ debate: { side_a: 'bing', rounds: 9 }, remix: { short_channel_id: '../x' } }).debate.side_a === 'claude' && settings.normContent({ debate: { rounds: 9 } }).debate.rounds === 4 && settings.normContent({ remix: { short_channel_id: '../x' } }).remix.short_channel_id === '', 'bad values fall back (an unknown pane, rounds 1–4, a channel id that isn\'t one)');

  console.log('\n== 🗣 pronunciation ==');
  const pr = applyPronunciation('Nguyen sent a GIF to nguyen. GIFs and Nguyenland stay.', [{ word: 'Nguyen', say: 'win' }, { word: 'GIF', say: 'jif' }]);
  assert(pr.text === 'win sent a jif to win. GIFs and Nguyenland stay.' && pr.changed === 3, `whole words only, any case: "${pr.text}"`);
  assert(C.pronounce.test(ch.id, 'Nguyen likes GIF').text === 'win likes jif', 'the tester shows how the voice will read a sentence');

  console.log('\n== 🔎 facts (+ pronunciation in the voice step) ==');
  let ep = store.createEpisode(ch.id, { topic: 'The anglerfish' }).episode;
  let r = await pipeline.run(ep.id, { until: 'review' });
  ep = store.getEpisode(ep.id);
  assert(r.ok && ep.state === 'review', 'made up to the review');
  const f = ep.facts;
  assert(f && f.claims.length === 4 && f.by && f.by !== ep.script.writer && ai.of('facts')[0].prompt.includes('NEVER invent a link'), `the checker (another pane than the writer: ${f && f.by}) listed ${f && f.claims.length} claims`);
  const byClaim = (s) => f.claims.find((c) => c.claim.startsWith(s));
  assert(byClaim('Anglerfish').verdict === 'supported' && byClaim('Anglerfish').link === 'ok', 'a working source link → supported');
  assert(byClaim('Their lure').verdict === 'unsure' && byClaim('Their lure').link === 'dead' && /does not open/.test(byClaim('Their lure').note), 'a dead link (404) turns "supported" into "unsure"');
  assert(byClaim('Router').link === 'skipped' && !hits.some((h) => /admin/.test(h)), 'a link into the home network is never opened');
  assert(byClaim('They can see').verdict === 'unsupported', 'unsupported stays unsupported');
  assert(/Sources:\n• Ocean Museum — http:\/\/127\.0\.0\.1:\d+\/ok/.test(ep.meta.description) && !/\/gone/.test(ep.meta.description) && /#Shorts$/.test(ep.meta.description), 'the description lists the supported source (not the dead one), #Shorts stays last');
  assert(ep.checks.warnings.some((w) => w.code === 'UNSUPPORTED_CLAIMS' && /They can see colour/.test(w.message)) && ep.checks.warnings.some((w) => w.code === 'CLAIMS_TO_CHECK') && ep.checks.ok, 'the review flags the unsupported claim and the open ones (warnings: you can still approve)');
  assert(media.voices.filter((v) => v.ep === ep.id).every((v) => /win and jif/.test(v.narration)) && ep.script.scenes.every((s) => /Nguyen and GIF/.test(s.narration)), '🗣 the voice reads "win and jif"; the script (captions, description) keeps "Nguyen and GIF"');
  assert(!logs.some(([, d]) => /anglerfish|Anglerfish|127\.0\.0\.1|Nguyen/.test(JSON.stringify(d))), 'logs carry no claim, link, topic or word');
  // you correct a claim
  let e = C.facts.editClaim(ep.facts, 2, { verdict: 'supported', url: 'https://example.org/colour', source_title: 'Example' });
  assert(e.ok && e.facts.claims[2].by_user && e.facts.counts.unsupported === 0, 'you mark a claim supported with your own source');
  assert(!C.facts.editClaim(ep.facts, 2, { url: 'javascript:alert(1)' }).ok && !C.facts.editClaim(ep.facts, 99, {}).ok, 'a non-web link or a missing claim is refused');
  // blocking + Publish for me
  ch = store.saveChannel({ id: ch.id, approval: 'auto', content: { facts: { block_unsupported: true } } }).channel;
  let pf = P.preflight(ep, ch, { now, extensions: content.extensions });
  assert(!pf.ok && pf.problems.some((p) => p.code === 'UNSUPPORTED_CLAIMS'), '"a claim without a source stops the approval" → a problem');
  ch = store.saveChannel({ id: ch.id, content: { facts: { block_unsupported: false } } }).channel;
  let ep2 = store.createEpisode(ch.id, { topic: 'Vampire squid' }).episode;
  await pipeline.run(ep2.id, { until: 'review' });
  ep2 = store.getEpisode(ep2.id);
  assert(ep2.state === 'review' && ep2.approved_by !== 'auto', '"Publish for me" waits for you while a claim is open');
  // edited script → stale, the metadata step checks again
  const before = ai.of('facts').length;
  pipeline.edit(ep2.id, { scenes: ep2.script.scenes.map((s, i) => Object.assign({}, s, { narration: `${s.narration} Edited ${i}.` })) });
  await new Promise((res) => setTimeout(res, 50));
  while (pipeline.isBusy()) await new Promise((res) => setTimeout(res, 20));
  ep2 = store.getEpisode(ep2.id);
  assert(ep2.state === 'review' && ai.of('facts').length === before + 1 && ep2.facts.script_hash === factsLib.scriptHash(ep2), 'edited scenes: the metadata step re-checked the facts for the new script');
  // the checker can't answer
  ai.failFacts = true;
  let ep3 = store.createEpisode(ch.id, { topic: 'Giant isopods' }).episode;
  r = await pipeline.run(ep3.id, { until: 'review' });
  ep3 = store.getEpisode(ep3.id);
  ai.failFacts = false;
  assert(r.ok && ep3.state === 'review' && ep3.facts.error === 'AI_FAILED' && ep3.checks.warnings.some((w) => w.code === 'FACTS_NOT_CHECKED'), 'no checker free → the episode still goes on; the review says the facts were not checked');
  ch = store.saveChannel({ id: ch.id, approval: 'review' }).channel;

  console.log('\n== 🧩 series & playlists ==');
  r = await C.series.create(ch.id, { title: 'Into the deep', topic: 'the ocean zones', parts: 3 });
  assert(r.ok && r.series.parts === 3 && r.series.planned === 'ai' && r.episodes.length === 3 && r.series.playlist === 'Into the deep', 'a 3-part series: the AI planned the parts; playlist = the series title');
  const parts = r.episodes.map((id) => store.getEpisode(id));
  assert(parts.every((p, i) => p.series.part === i + 1 && p.series.of === 3 && p.topic === ['The sunlit zone', 'The twilight zone', 'The midnight zone'][i]) && parts[0].created_at < parts[1].created_at && parts[1].created_at < parts[2].created_at, 'each part has its topic and number, made in order (the scheduler fills slots oldest first)');
  assert(!(await C.series.create(ch.id, { title: 'Into the deep', parts: 2 })).ok, 'the same series title twice is refused');
  assert((await C.series.create(ch.id, { title: 'Mine', parts: 2, topics: ['A', 'B'] })).series.planned === 'you', 'your own part topics are used as given');
  await pipeline.run(parts[0].id, { until: 'review' });
  await pipeline.run(parts[1].id, { until: 'review' });
  const p2 = store.getEpisode(parts[1].id);
  const p2prompt = ai.of('script').map((c) => c.prompt).find((x) => /Part 2 of 3 of the series “Into the deep”/.test(x));
  assert(p2.topic === 'The twilight zone' && p2prompt && /1\. The sunlit zone\n2\. The twilight zone\n3\. The midnight zone/.test(p2prompt) && /Part 1: Scene 1\./.test(p2prompt) && /one-sentence recap/.test(p2prompt) && /teasing the next part: “The midnight zone”/.test(p2prompt), 'part 2\'s script knows the plan, what part 1 said, recaps and teases part 3');
  assert(/\(Part 2 of 3\)$/.test(p2.meta.title) && /^Part 2 of 3 of “Into the deep”\.\nNext: Part 3 — The midnight zone/.test(p2.meta.description) && p2.meta.playlist === 'Into the deep', `title "${p2.meta.title}", the description says which part and what\'s next, the playlist`);
  assert(p2.script.scenes[p2.script.scenes.length - 1].onscreen === 'Next: Part 3 →' && p2.series.end_card === 'Next: Part 3 — The midnight zone', 'the next-part end card on the last scene');
  assert(titleWithPart('x'.repeat(100), 2, 3).length === 100 && titleWithPart('Deep sea part 2', 2, 3) === 'Deep sea part 2', 'the title stays within 100 characters; an existing "part 2" is kept');
  store.updateEpisode(parts[0].id, { publish_at: '2026-12-10T17:00:00Z' }); store.updateEpisode(parts[1].id, { publish_at: '2026-12-08T17:00:00Z' });
  assert(P.preflight(store.getEpisode(parts[1].id), ch, { now, extensions: content.extensions }).warnings.some((w) => w.code === 'SERIES_ORDER'), 'part 2 set before part 1 → a warning');
  const list = C.series.list(ch.id);
  assert(list.ok && list.series[0].parts_info.length === 3 && list.series[0].parts_info[1].state === 'review', 'the list shows each part\'s state');

  console.log('\n== 📖 story Shorts ==');
  let sc = store.saveChannel({ name: 'Lighthouse', format: 'shorts', content: { story: { on: true, title: 'The Door', premise: 'A keeper finds a door under the lighthouse.', characters: 'Mara — the keeper', akowe_project: 'bk-1' } } }).channel;
  const s1 = store.createEpisode(sc.id, {}).episode;
  const s2 = store.createEpisode(sc.id, { topic: 'Mara goes down the stairs' }).episode;
  const s3 = store.createEpisode(sc.id, {}).episode;
  await pipeline.run(s1.id, { only: 'idea' });
  await pipeline.run(s2.id, { only: 'idea' });
  await pipeline.run(s3.id, { only: 'idea' });
  r = await pipeline.run(s3.id, { until: 'review' });
  let e3 = store.getEpisode(s3.id);
  assert(!r.ok && r.error === 'STORY_WAITING' && e3.state === 'idea' && e3.retry_at && e3.story.no === 3, 'episode 3 waits while episode 2 has no script (written in order, tried again later)');
  await pipeline.run(s1.id, { until: 'review' });
  await pipeline.run(s2.id, { until: 'review' });
  const e1 = store.getEpisode(s1.id), e2 = store.getEpisode(s2.id);
  assert(e1.topic === 'The Door — Episode 1' && e1.story.no === 1 && /Mara opens the door/.test(e1.story.summary) && e1.story.cliffhanger && e1.story.threads[0] === 'Who built the door?', 'episode 1: numbered, summarized for the bible');
  const sp = ai.of('script').map((c) => c.prompt).find((x) => /Episode 2 of a serialized story/.test(x));
  assert(sp && /Previously:\nEpisode 1: Summary/.test(sp) && /Episode 1 ended on: A voice answers/.test(sp) && /Open threads/.test(sp) && /Mara goes down the stairs/.test(sp), 'episode 2 continues: previously, how 1 ended, open threads, your beat');
  assert(/Mara Vell: the keeper/.test(sp) && /Mara Vell fears the sea/.test(sp) && !/a draft link/.test(sp) && akowe.calls.some((c) => c === 'GET /api/projects/bk-1/branches/main/storymap'), 'the linked Akọwe book\'s story map: its characters and locked connections (not drafts)');
  assert(!e1.facts && !e2.facts, 'fiction is not fact-checked');
  r = await pipeline.run(s3.id, { until: 'review' });
  assert(r.ok && store.getEpisode(s3.id).state === 'review', 'episode 3 goes on once episode 2 is written');
  akowe.up = false;
  const bib = await C.story.bible(sc.id, { fresh: true });
  assert(bib.ok && bib.episodes.length === 3 && bib.episodes[0].no === 1 && bib.akowe && !bib.akowe.ok && /isn't running/.test(bib.akowe.message), 'the bible lists the episodes; Akọwe off → said plainly (the local bible is used)');
  assert(C.story.editEpisode(s1.id, { summary: 'Mara finds the door.' }).story.summary === 'Mara finds the door.', 'you correct what the bible remembers');

  console.log('\n== ⚖ debates ==');
  let dc = store.saveChannel({ name: 'AI Debates', format: 'shorts', voice: 'host-v', content: { debate: { on: true, side_a: 'claude', side_b: 'chatgpt', judge: 'gemini', voice_a: 'va', voice_b: 'vb', voice_judge: 'vj', rounds: 2 } } }).channel;
  let d1 = store.createEpisode(dc.id, { topic: 'Cats make better pets than dogs' }).episode;
  const n0 = ai.calls.length;
  r = await pipeline.run(d1.id, { until: 'review' });
  d1 = store.getEpisode(d1.id);
  const dcalls = ai.calls.slice(n0).filter((c) => c.kind === 'turn' || c.kind === 'judge');
  assert(r.ok && dcalls.map((c) => c.who).join() === 'claude,chatgpt,claude,chatgpt,gemini', 'Claude (for) and ChatGPT (against) take turns, Gemini judges');
  assert(/The debate so far:\nFOR \(round 1\): for speaks/.test(dcalls[1].prompt) && /Answer your opponent's last point/.test(dcalls[1].prompt) && /AGAINST \(round 2\)/.test(dcalls[4].prompt), 'each debater gets what the other just said (the relay); the judge gets every turn');
  assert(d1.script.scenes.map((s) => s.speaker).join() === 'host,a,b,a,b,judge' && d1.script.scenes[5].onscreen === 'VERDICT: AGAINST wins' && d1.debate.winner === 'against', 'scenes: intro, four turns, the verdict');
  const dv = media.voices.filter((v) => v.ep === d1.id).map((v) => v.voice).join();
  assert(dv === 'host-v,va,vb,va,vb,vj', `each speaker in their own voice (${dv})`);
  assert(d1.facts && d1.facts.claims.length > 0, 'a debate is fact-checked too');
  dc = store.saveChannel({ id: dc.id, content: { debate: { side_b: 'claude' } } }).channel;
  let d2 = store.createEpisode(dc.id, { topic: 'Tea beats coffee' }).episode;
  r = await pipeline.run(d2.id, { until: 'review' });
  assert(!r.ok && r.error === 'DEBATE_SETUP' && /three different AIs/.test(r.message), 'the same AI on both sides → refused in plain words');
  dc = store.saveChannel({ id: dc.id, content: { debate: { side_b: 'chatgpt', voice_b: 'va' } } }).channel;
  assert(P.preflight(d1, dc, { now, extensions: content.extensions }).warnings.some((w) => w.code === 'DEBATE_ONE_VOICE'), 'both debaters in one voice → a warning');

  console.log('\n== ♻ remix ==');
  const lc = store.saveChannel({ name: 'Long Ocean', format: 'long', target_seconds: 300 }).channel;
  const mk = (topic, vid) => { const x = store.createEpisode(lc.id, { topic }).episode; return store.updateEpisode(x.id, { state: 'published', youtube: { video_id: vid, url: `https://youtu.be/${vid}`, uploaded_at: '2026-11-01T00:00:00Z' }, meta: Object.assign({}, x.meta, { title: topic, playlist: 'Ocean' }), script: { scenes: [{ narration: `${topic} narration. The big point.`, visual: 'v' }] } }); };
  const a = mk('Whale songs', 'vid-a'); const b = mk('Octopus brains', 'vid-b');
  const cand = await C.remix.candidates(lc.id);
  assert(cand.ok && cand.ranked_by === 'views' && cand.candidates[0].id === b.id && cand.candidates[0].views === 900, 'the best video first (by views from videos.list statistics)');
  r = C.remix.make(b.id, 'short');
  assert(r.ok && r.episode.remix.mode === 'short' && r.episode.channel_id === lc.id, 'a Short remix of the best video');
  await pipeline.run(r.episode.id, { until: 'review' });
  const rs = store.getEpisode(r.episode.id);
  const rp = ai.of('script').map((c) => c.prompt).find((x) => /Redo our video “Octopus brains”/.test(x));
  assert(rp && /Octopus brains narration/.test(rp) && /vertical 9:16/.test(rp) && media.lastFormat === 'shorts', 'the script redoes it as a Short (9:16, ≤ 60 s) although the channel makes long videos');
  assert(/^Full video: https:\/\/youtu\.be\/vid-b/.test(rs.meta.description) && /#Shorts$/.test(rs.meta.description), 'the description links the full video; #Shorts');
  assert(!C.remix.make(b.id, 'short').ok, 'the same remix twice is refused');
  r = C.remix.make(a.id, 'part2');
  await pipeline.run(r.episode.id, { until: 'review' });
  const r2 = store.getEpisode(r.episode.id);
  assert(/\(Part 2\)$/.test(r2.meta.title) && /^Part 1: https:\/\/youtu\.be\/vid-a/.test(r2.meta.description) && r2.meta.playlist === 'Ocean', 'a Part 2: "(Part 2)", links Part 1, the same playlist');
  assert(!C.remix.make(a.id, 'dance').ok && !C.remix.make('ep-nope', 'short').ok, 'a bad mode / episode is refused');
  const noStats = createContent({ store, ai, stats: async () => null });
  assert((await noStats.parts.remix.candidates(lc.id)).ranked_by === 'date', 'not connected → newest first, and it says so');

  console.log('\n== yt-upload: videoStats (fake Google) ==');
  const U = require('../yt-upload');
  const g = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url.startsWith('/token')) { res.end(JSON.stringify({ access_token: 'at', expires_in: 3600 })); return; }
      if (req.url.startsWith('/api/videos?part=statistics')) { const ids = new URL(req.url, 'http://x').searchParams.get('id').split(','); res.end(JSON.stringify({ items: ids.map((id) => ({ id, statistics: { viewCount: String(id.length * 10), likeCount: '2', commentCount: '1' } })) })); return; }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((rr) => g.listen(0, '127.0.0.1', rr));
  const gb = `http://127.0.0.1:${g.address().port}`;
  // as if connected before: the saved (sealed) client and refresh token in the state file
  const secrets = { available: () => true, seal: (v) => `S:${v}`, open: (v) => String(v).slice(2) };
  const stateFile = path.join(TMP, 'upload-state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ clientId: 'cid.apps.googleusercontent.com', clientSecretSealed: 'S:sec', tokensSealed: `S:${JSON.stringify({ refresh_token: 'rt', access_token: null, expires_at: 0 })}` }));
  const client = U.createYouTubeClient({ secrets, fetch: (...x) => fetch(...x), log: () => {}, stateFile, endpoints: { token: `${gb}/token`, api: `${gb}/api`, upload: `${gb}/upload`, auth: `${gb}/auth`, revoke: `${gb}/revoke` } });
  const vs = await client.videoStats(['abcdefg', 'hijklmnop', 'bad id!']);
  const q = client.quota();
  assert(vs && vs.ok && vs.stats.abcdefg.views === 70 && vs.stats.hijklmnop.views === 90 && !('bad id!' in vs.stats) && q.calls['videos.list'] === 1 && q.used === 1, `videoStats: videos.list part=statistics for the valid ids, 1 quota unit (${JSON.stringify(vs && (vs.code || Object.keys(vs.stats || {})))})`);
  g.close();

  web.close();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
