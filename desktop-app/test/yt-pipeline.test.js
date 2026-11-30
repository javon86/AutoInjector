'use strict';
// test/yt-pipeline.test.js — 📺 YouTube pipeline with a fake AI (writer + second-AI reviewer), stand-in media
// (yt-media.js's interface; the real one is tested on its own branch) and a stand-in uploader (yt-upload.js's
// interface): idea → script (+ review) → voice → visuals → assemble → thumbnail → metadata → review → upload;
// resume after a failure mid-step (scene by scene), no repeats, the review's fixes, the length rules, approve /
// export only / scheduled upload / quota, "Publish for me", remake a part / one scene, edit, drop, stop.
// Run: node test/yt-pipeline.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('../yt-store');
const P = require('../yt-pipeline');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-pipe-'));
let t = Date.parse('2026-12-01T10:00:00Z');
const now = () => t;

// ---------------- the fake AI: answers by role; scripts are long enough for a Short
const VOCAB = 'ocean deep light glow hunt prey dark cold blue fish squid whale reef tide current pressure abyss shell fin jaw tooth eye lure swim drift silent ancient strange giant tiny bright shadow trench vent warm bubble coral sand storm night day moon star sun wave'.split(' ');
function words(seed, n) { let h = 0; for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0; const out = []; for (let i = 0; i < n; i++) { h = (h * 1103515245 + 12345) >>> 0; out.push(VOCAB[h % VOCAB.length]); } return out.join(' '); }
const SCENE = (i, w) => ({ narration: `Scene ${i}. ${words(`${w}-${i}`, 22)}.`, visual: `deep sea creature ${i}, glowing, cinematic`, onscreen: `Fact ${i}` });
const ai = {
  calls: [], fail: 0, ideas: ['The anglerfish', 'Glowing squid', 'Vampire squid'], scriptWord: 'today', review: null, tooLongOnce: false,
  async ask({ who, role, prompt, avoid }) {
    this.calls.push({ who, role, avoid, kind: /Suggest \d+ fresh/.test(prompt) ? 'ideas' : /second reviewer/.test(prompt) ? 'review' : /title, description and tags/.test(prompt) ? 'meta' : 'script', different: /clearly different angle/.test(prompt), fix: /Fix these problems/.test(prompt), note: /channel owner asks: (.*)/.exec(prompt) && /channel owner asks: (.*)/.exec(prompt)[1] });
    if (this.fail > 0) { this.fail--; return { ok: false, error: 'BUSY', say: 'the pane is busy' }; }
    const usedWho = who === 'auto' ? (role === 'reviewer' ? (avoid === 'claude' ? 'gemini' : 'claude') : 'claude') : who;
    const last = this.calls[this.calls.length - 1];
    if (last.kind === 'ideas') return { ok: true, who: usedWho, text: `Sure!\n\`\`\`json\n${JSON.stringify({ topics: this.ideas })}\n\`\`\`` };
    if (last.kind === 'review') return { ok: true, who: usedWho, text: JSON.stringify(this.review || { ok: true, hook_ok: true, length_ok: true, flagged_facts: ['Anglerfish live at 2 km'], issues: [], scenes: [] }) };
    if (last.kind === 'meta') return { ok: true, who: usedWho, text: JSON.stringify({ title: 'The Fish <With> A Flashlight', description: 'Meet the anglerfish.', tags: ['anglerfish', 'deep sea', 'ocean', 'Anglerfish'] }) };
    if (this.tooLongOnce) { this.tooLongOnce = false; return { ok: true, who: usedWho, text: JSON.stringify({ title: 'Long', scenes: Array.from({ length: 8 }, (_, i) => SCENE(i, 'x '.repeat(40))) }) }; }
    const w = last.different ? `${this.scriptWord} seen from a whale's eye on a stormy evening` : this.scriptWord;
    const sc = (i) => SCENE(i, w);
    return { ok: true, who: usedWho, text: `Here it is: ${JSON.stringify({ title: 'Fish with a flashlight', scenes: [sc(1), sc(2), sc(3), sc(4)] })}` };
  },
};
// ---------------- stand-in media (yt-media.js interface)
const media = {
  calls: { voice: 0, visual: 0, assemble: 0, thumbs: 0 }, failVisualAt: -1, bigThumbs: false, gotDeps: null,
  async makeVoice(scene, opts, deps) { this.calls.voice++; this.gotDeps = deps; const p = path.join(opts.dir, `voice-${opts.index + 1}.wav`); fs.writeFileSync(p, 'RIFF'); return { ok: true, path: p, seconds: 12 }; },
  async makeVisual(scene, opts) {
    this.calls.visual++;
    if (opts.index === this.failVisualAt) { this.failVisualAt = -1; return { ok: false, error: 'SD_NOT_READY', message: 'Stable Diffusion is not running' }; }
    const p = path.join(opts.dir, `scene-${opts.index + 1}-${this.calls.visual}.png`); fs.writeFileSync(p, 'PNG'); return p;
  },
  async assembleVideo(ep, opts) {
    this.calls.assemble++;
    if (ep.files.voice.length !== ep.script.scenes.length || ep.files.visuals.some((v) => !v)) return { ok: false, error: 'MISSING_PARTS', message: 'parts missing' };
    const p = path.join(opts.dir, 'video.mp4'); fs.writeFileSync(p, 'MP4'); return { path: p };
  },
  async makeThumbnails(ep, opts) {
    this.calls.thumbs++;
    return [1, 2, 3].map((i) => { const p = path.join(opts.dir, `thumb-${i}.jpg`); fs.writeFileSync(p, this.bigThumbs && i < 3 ? Buffer.alloc(2 * 1024 * 1024 + 10) : 'JPG'); return p; });
  },
  async probeMedia() { return { seconds: 48.5 }; },
};
// ---------------- stand-in uploader (yt-upload.js interface)
const up = {
  connected: false, result: null, calls: [], thumbs: [], lists: [], exports: [],
  async status() { return { connected: this.connected }; },
  async upload(ep, { onProgress }) { this.calls.push({ id: ep.id, publish_at: ep.publish_at, meta: ep.meta }); onProgress && onProgress({ sent: 5, total: 10 }); return this.result || { ok: true, video_id: `vid${this.calls.length}` }; },
  async setThumbnail(vid, file) { this.thumbs.push([vid, path.basename(file)]); return { ok: true }; },
  async addToPlaylist(vid, name) { this.lists.push([vid, name]); return { ok: true }; },
  async exportOnly(ep, dir) { fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync(ep.files.video, path.join(dir, 'video.mp4')); this.exports.push(ep.id); return { ok: true, dir }; },
};
const logs = [], notices = [], events = [];
const store = S.createYtStore({ root: TMP, now });
const pipe = P.createYtPipeline({ store, ai, media, uploader: up, mediaDeps: () => ({ ffmpegPath: '/usr/bin/ffmpeg', voice: {}, images: {}, video: null, log() {} }), log: (k, d) => logs.push([k, d]), notify: (kind, key, text) => notices.push({ kind, key, text }), now, judgeThumbnails: async (paths) => ({ index: paths.length - 1 }), onEpisodeEvent: (type, ep, error) => events.push({ type, id: ep.id, state: ep.state, error }) });

async function main() {
  console.log('\n== pure rules ==');
  const chS = S.normChannel({ format: 'shorts', target_seconds: 50 }, null, now);
  assert(P.budget(chS).words === 125 && P.budget(chS).maxWords === 144, 'a 50 s Short ≈ 125 words');
  assert(P.checkScript([{ narration: 'word '.repeat(200), visual: 'x' }], chS).some((i) => i.code === 'TOO_LONG'), 'too long is caught');
  assert(P.checkScript([{ narration: `${'very '.repeat(30)}long first sentence.`, visual: '' }], chS).some((i) => i.code === 'SLOW_HOOK'), 'a slow hook is caught');
  const chap = P.chapters([{ onscreen: 'Intro', narration: '' }, { onscreen: 'Middle', narration: '' }, { onscreen: 'End', narration: '' }], [12, 15, 20]);
  assert(chap === '0:00 Intro\n0:12 Middle\n0:27 End', `chapters for long videos (${JSON.stringify(chap)})`);
  assert(P.chapters([{}, {}, {}], [3, 3, 3]) === '', 'no chapters when parts are under 10 s');
  assert(P.joinTags([['a', 'b', 'A'], ['c,d', '#e']]).join('|') === 'a|b|cd|e', 'tags: no duplicates, no commas / #');
  const pm = P.nextPacificMidnight(Date.parse('2026-12-01T10:00:00Z'));
  assert(pm === '2026-12-02T08:10:00.000Z', `quota retry after midnight Pacific (${pm})`);

  console.log('\n== idea → … → review ==');
  const ch = store.saveChannel({ name: 'Deep Sea', niche: 'ocean animals', topics: ['The anglerfish'], format: 'shorts', target_seconds: 50, writer: 'chatgpt', reviewer: 'auto', meta_style: { tags: ['ocean'], playlist: 'Deep sea', category: '28' } }).channel;
  let ep = store.createEpisode(ch.id, { publish_at: '2026-12-03T17:00:00Z' }).episode;
  let r = await pipe.run(ep.id);
  ep = store.getEpisode(ep.id);
  assert(r.ok && ep.state === 'review', `runs until the review queue (${ep.state})`);
  assert(ep.topic === 'The anglerfish' && ep.steps.idea.source === 'list', 'the idea came from the channel\'s topic list');
  const sc = ai.calls.find((c) => c.kind === 'script'), rv = ai.calls.find((c) => c.kind === 'review');
  assert(sc.who === 'chatgpt' && rv.who === 'auto' && rv.avoid === 'chatgpt', 'the script is written by the chosen AI and reviewed by a second one (the writer is avoided)');
  assert(ep.script.scenes.length === 4 && ep.script.review && ep.script.review.flagged_facts.length === 1 && ep.script.review.by === 'claude' && ep.script.writer === 'chatgpt', 'scenes saved with the review (a flagged fact, who reviewed)');
  assert(ep.files.voice.length === 4 && ep.files.visuals.length === 4 && ep.files.voice_seconds.every((x) => x === 12), 'voice + a picture per scene');
  assert(media.gotDeps && media.gotDeps.ffmpegPath === '/usr/bin/ffmpeg', 'media gets { voice, images, video, ffmpegPath, log }');
  assert(path.basename(ep.files.video) === 'video.mp4' && ep.files.video_seconds === 48.5, 'assembled, length probed');
  assert(ep.files.thumbnails.length === 3 && path.basename(ep.files.thumbnail) === 'thumb-3.jpg', 'three thumbnails; the judge picked one');
  assert(ep.meta.title === 'The Fish With A Flashlight' && /#Shorts/.test(ep.meta.description) && ep.meta.tags.join(',') === 'ocean,anglerfish,deep sea' && ep.meta.category === '28' && ep.meta.syntheticMedia === true && ep.meta.madeForKids === false && ep.meta.playlist === 'Deep sea', 'metadata: title cleaned (no < >), #Shorts, tags merged, category, synthetic ON, playlist');
  assert(ep.checks && ep.checks.ok, 'the checks pass');
  assert(events.some((e) => e.type === 'review' && e.id === ep.id && e.state === 'review'), 'the "review" episode event goes out (Alfred: ready for you to check)');
  assert(logs.every(([, d]) => !/anglerfish|glows|Flashlight/i.test(JSON.stringify(d))), 'logs carry no topic, script or title');

  console.log('\n== approve → not connected → Export only ==');
  r = await pipe.approve(ep.id);
  ep = store.getEpisode(ep.id);
  assert(r.ok && ep.state === 'approved' && ep.exported && fs.existsSync(path.join(ep.exported.dir, 'video.mp4')) && up.exports.includes(ep.id), 'saved in the channel\'s export folder for a manual upload');
  assert(notices.some((n) => n.kind === 'exported'), 'told where it was saved');

  console.log('\n== connected → upload (scheduled with publishAt) ==');
  up.connected = true;
  store.updateEpisode(ep.id, { exported: null });
  r = await pipe.run(ep.id, { only: 'upload' });
  ep = store.getEpisode(ep.id);
  assert(r.ok && ep.state === 'scheduled' && ep.youtube.video_id === 'vid1' && ep.youtube.url === 'https://youtu.be/vid1', 'uploaded and scheduled');
  assert(events.some((e) => e.type === 'scheduled' && e.id === ep.id), 'the "scheduled" episode event goes out');
  assert(up.calls[0].publish_at === '2026-12-03T17:00:00.000Z' && up.thumbs[0][0] === 'vid1' && up.lists[0][1] === 'Deep sea', 'publishAt sent; thumbnail set; added to the playlist');
  assert((await pipe.remake(ep.id, 'script')).error === 'ALREADY_UPLOADED' && pipe.drop(ep.id).error === 'ALREADY_UPLOADED', 'an uploaded episode can\'t be remade or dropped');

  console.log('\n== no repeats: list used up → the AI suggests; duplicates skipped ==');
  let ep2 = store.createEpisode(ch.id, {}).episode;
  ai.scriptWord = 'today'; // the same words as the first episode's script
  r = await pipe.run(ep2.id, { until: 'script' });
  ep2 = store.getEpisode(ep2.id);
  assert(r.ok && ep2.topic === 'Glowing squid' && ep2.steps.idea.source === 'ai', `the AI's first fresh topic (the anglerfish was skipped): ${ep2.topic}`);
  assert(ai.calls.filter((c) => c.kind === 'script').slice(-2).some((c) => c.different), 'a script too close to an earlier episode is written again with a different angle');
  assert(ep2.state === 'script', 'stopped after the script (until: script)');

  console.log('\n== the review\'s fixes are used; a too-long script is rewritten ==');
  let ep3 = store.createEpisode(ch.id, { topic: 'Vampire squid' }).episode;
  ai.tooLongOnce = true; ai.scriptWord = 'at noon in a quiet bay'; ai.review = { ok: false, hook_ok: false, length_ok: true, flagged_facts: [], issues: ['weak hook'], scenes: [SCENE(9, 'fixed'), SCENE(10, 'fixed'), SCENE(11, 'fixed'), SCENE(12, 'fixed')] };
  r = await pipe.run(ep3.id, { until: 'script' });
  ep3 = store.getEpisode(ep3.id);
  assert(ai.calls.filter((c) => c.kind === 'script').slice(-1)[0].fix, 'the too-long draft went back with the problems to fix');
  assert(r.ok && ep3.script.review.revised && ep3.script.scenes[0].narration === SCENE(9, 'fixed').narration && ep3.script.review.hook_ok === false, 'the reviewer\'s corrected scenes replace the draft');
  ai.review = null;

  console.log('\n== resume: a failure mid-step keeps the scenes already made ==');
  media.failVisualAt = 2;
  const before = media.calls.visual;
  r = await pipe.run(ep3.id);
  ep3 = store.getEpisode(ep3.id);
  assert(!r.ok && r.error === 'SD_NOT_READY' && ep3.state === 'voice' && ep3.files.visuals.filter(Boolean).length === 2 && ep3.errors.slice(-1)[0].step === 'visuals' && ep3.attempts === 1 && ep3.retry_at, 'pictures 1–2 kept, the error recorded with a retry time');
  r = await pipe.run(ep3.id);
  ep3 = store.getEpisode(ep3.id);
  assert(r.ok && ep3.state === 'review' && media.calls.visual - before === 3 + 2, 'the second run made only scenes 3–4 and carried on to review');

  console.log('\n== remake one scene / the thumbnail; edit; approve with failed checks ==');
  const thumbsBefore = media.calls.thumbs, vis = media.calls.visual, asm = media.calls.assemble;
  const oldThumb = ep3.files.thumbnail;
  r = await pipe.remake(ep3.id, 'visuals', { scene: 1 });
  ep3 = store.getEpisode(ep3.id);
  assert(r.ok && ep3.state === 'review' && media.calls.visual - vis === 1 && media.calls.assemble - asm === 1 && media.calls.thumbs === thumbsBefore && ep3.files.thumbnail === oldThumb, 'one picture remade + the video re-assembled; thumbnail and title kept');
  r = await pipe.remake(ep3.id, 'thumbnail');
  assert(r.ok && media.calls.thumbs === thumbsBefore + 1 && store.getEpisode(ep3.id).state === 'review', 'thumbnail remade');
  assert((await pipe.remake(ep3.id, 'nonsense')).error === 'BAD_PART', 'an unknown part is refused');
  r = pipe.edit(ep3.id, { meta: { title: 'My <own> title', tags: 'a, b, a', madeForKids: true }, publish_at: '2026-12-05T17:00:00Z', thumbnail: 0 });
  assert(r.ok && r.episode.meta.title === 'My own title' && r.episode.meta.tags.join(',') === 'a,b' && r.episode.meta.madeForKids === true && r.episode.publish_at === '2026-12-05T17:00:00.000Z' && /thumb-1/.test(r.episode.files.thumbnail), 'edit: title, tags, kids, publish time, thumbnail pick');
  r = await pipe.approve(ep3.id, { meta: { title: '' } });
  assert(!r.ok && r.error === 'CHECKS_FAILED' && r.checks.problems.some((p) => p.code === 'NO_TITLE'), 'approve runs the checks first (no title → refused)');
  up.result = { ok: false, code: 'QUOTA_EXCEEDED', message: 'quota' };
  r = await pipe.approve(ep3.id, { meta: { title: 'A fine title' } });
  ep3 = store.getEpisode(ep3.id);
  assert(!r.ok && ep3.state === 'approved' && ep3.retry_at === P.nextPacificMidnight(t) && ep3.errors.slice(-1)[0].code === 'QUOTA_EXCEEDED', 'quota exceeded → stays approved, tried again after the daily reset');
  assert(events.some((e) => e.type === 'failed' && e.id === ep3.id && e.error.code === 'QUOTA_EXCEEDED' && e.error.retryAt === ep3.retry_at), 'the "failed" episode event carries the code and the retry time');
  up.result = { ok: false, code: 'RECONNECT', message: 'sign in again' };
  r = await pipe.run(ep3.id, { only: 'upload' });
  assert(!r.ok && store.getEpisode(ep3.id).needs === 'connect' && store.getEpisode(ep3.id).state === 'approved', 'token expired → waits for "connect again"');
  up.result = null;
  t = Date.parse('2026-12-06T10:00:00Z'); // the publish time passed meanwhile
  r = await pipe.run(ep3.id, { only: 'upload' });
  ep3 = store.getEpisode(ep3.id);
  assert(r.ok && ep3.state === 'published' && up.calls.slice(-1)[0].publish_at === null, 'publish time in the past → it goes public right away (no publishAt)');
  assert(events.some((e) => e.type === 'published' && e.id === ep3.id), 'the "published" episode event goes out');

  console.log('\n== edit the scenes → the changed parts are remade ==');
  let ep4 = store.createEpisode(ch.id, { topic: 'Giant isopods' }).episode;
  ai.scriptWord = 'on the cold sea floor';
  await pipe.run(ep4.id);
  ep4 = store.getEpisode(ep4.id);
  const v0 = media.calls.voice, p0 = media.calls.visual;
  const scenes = ep4.script.scenes.map((s) => Object.assign({}, s));
  scenes[2].narration = 'A brand new third scene about isopods eating whale bones on the sea floor at night.';
  r = pipe.edit(ep4.id, { scenes });
  assert(r.ok && r.remaking, 'a scene edit starts a remake');
  await new Promise((res) => { const iv = setInterval(() => { if (!pipe.isBusy()) { clearInterval(iv); res(); } }, 20); });
  ep4 = store.getEpisode(ep4.id);
  assert(ep4.state === 'review' && media.calls.voice - v0 === 1 && media.calls.visual - p0 === 0, 'only the changed scene\'s voice was made again');

  console.log('\n== "Publish for me" approves by itself when the checks pass ==');
  store.saveChannel({ id: ch.id, approval: 'auto' });
  let ep5 = store.createEpisode(ch.id, { topic: 'Sea pigs' }).episode;
  ai.scriptWord = 'where sea pigs roam';
  r = await pipe.run(ep5.id);
  ep5 = store.getEpisode(ep5.id);
  assert(r.ok && ep5.state === 'review', '"Publish for me" but the reviewer flagged a fact → it waits for you');
  ai.review = { ok: true, hook_ok: true, length_ok: true, flagged_facts: [], issues: [], scenes: [] };
  let ep5b = store.createEpisode(ch.id, { topic: 'Sea angels' }).episode;
  ai.scriptWord = 'where sea angels float';
  r = await pipe.run(ep5b.id);
  ep5b = store.getEpisode(ep5b.id);
  assert(r.ok && ep5b.state === 'approved' && ep5b.approved_by === 'auto' && ep5b.checks.ok, '"Publish for me" + nothing flagged + checks pass → approved by itself');
  ai.review = null;
  store.saveChannel({ id: ch.id, approval: 'review' });

  console.log('\n== no AI / no media / stop / drop ==');
  const pipe2 = P.createYtPipeline({ store, ai: null, media: null, uploader: null, now });
  let ep6 = store.createEpisode(ch.id, { topic: 'Blobfish' }).episode;
  r = await pipe2.run(ep6.id);
  ep6 = store.getEpisode(ep6.id);
  assert(!r.ok && r.error === 'NO_AI' && ep6.needs === 'ai', 'no AI → said plainly');
  store.updateEpisode(ep6.id, { script: { scenes: [SCENE(1, 'a')] }, steps: { idea: { done_at: 'x' }, script: { done_at: 'x' } }, state: 'script' });
  r = await pipe2.run(ep6.id);
  assert(!r.ok && r.error === 'NO_MEDIA' && store.getEpisode(ep6.id).needs === 'media', 'no yt-media.js → NO_MEDIA (needs: media)');
  // yt-media throws its YtMediaError ({ code, message } in plain words): kept as the step's error
  const thrower = Object.assign({}, media, { assembleVideo: async () => { const e = new Error('ffmpeg was not found on this PC.'); e.code = 'FFMPEG_MISSING'; throw e; } });
  const pipe4 = P.createYtPipeline({ store, ai, media: thrower, uploader: up, now });
  let ep8 = store.createEpisode(ch.id, { topic: 'Lantern sharks' }).episode;
  ai.scriptWord = 'lantern sharks glow';
  r = await pipe4.run(ep8.id);
  ep8 = store.getEpisode(ep8.id);
  assert(!r.ok && r.error === 'FFMPEG_MISSING' && /ffmpeg was not found/.test(r.message) && ep8.errors.slice(-1)[0].code === 'FFMPEG_MISSING' && ep8.errors.slice(-1)[0].step === 'assemble' && ep8.state === 'visuals', 'a media error thrown with a code keeps its code and plain words');
  ai.fail = 0;
  const slowAi = { ask: ({ signal }) => new Promise((res) => { signal.addEventListener('abort', () => res({ ok: false, error: 'CANCELLED' })); }) };
  const pipe3 = P.createYtPipeline({ store, ai: slowAi, media, uploader: up, now });
  const ep7 = store.createEpisode(ch.id, {}).episode;
  store.saveChannel({ id: ch.id, topics: [] });
  const running = pipe3.run(ep7.id);
  await new Promise((res) => setTimeout(res, 30));
  assert(pipe3.status().running && pipe3.status().running.id === ep7.id, 'status shows what is being made');
  assert(pipe3.cancel(ep7.id).ok, '⏹ Stop');
  r = await running;
  assert(!r.ok && r.error === 'CANCELLED' && store.getEpisode(ep7.id).errors.length === 0, 'stopped: no error recorded, nothing lost');
  r = pipe.drop(ep7.id);
  assert(r.ok && store.getEpisode(ep7.id).state === 'dropped' && (await pipe.run(ep7.id)).error === 'DROPPED', 'dropped episodes are not made');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
