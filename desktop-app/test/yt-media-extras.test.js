'use strict';
// test/yt-media-extras.test.js — the 📺 YouTube media extras, for real (system ffmpeg renders; the 🎨 Images /
// 🎬 Video modules and the AI are local stand-ins — never a real service):
//   1. the per-channel settings (defaults, the store keeps them, bad values cleaned);
//   2. 💬 key-moment cards found in narration (numbers, quotes, places), the user's own cards win, timing;
//   3. 🧑 the recurring host: which scenes, the lock / seed / reference reach Stable Diffusion, animated with 🎬 Video,
//      a still picture without it, on the thumbnail, two test pictures;
//   4. 🎨 brand kit + 💬 cards in a real long video: the intro sting in front (longer video, chapters shifted), the logo
//      watermark in its corner, the accent-coloured card on screen when its words are spoken (and not before);
//      branded thumbnails (logo, < 2 MB);
//   5. ✂ one long video → Shorts: moments by rules and by a (checked) AI answer, made from the long video's own
//      files, 1080×1920, ≤ the limit, captions, waiting in review through the real pipeline, the full-video link
//      filled in once the long one is on YouTube, "auto" cuts by itself;
//   6. the yt:shorts / yt:brand / yt:host / yt:cards channels (plain-word answers, a reference outside the host folder refused).
// Run: node test/yt-media-extras.test.js   (needs ffmpeg on PATH or AUTOINJECTOR_FFMPEG — skips the renders without it)
const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const M = require('../yt-media');
const X = require('../yt-media-extras');
const cards = require('../yt-cards');
const host = require('../yt-host');
const brand = require('../yt-brand');
const shorts = require('../yt-shorts');
const storeLib = require('../yt-store');
const pipelineLib = require('../yt-pipeline');
const { encodePng } = require('../video-frames');
const { findFfmpeg } = require('../video-trailer');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-extras-'));
const FF = findFfmpeg();
const logs = [];
const log = (tag, data) => logs.push({ tag, data });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(100); } return null; }

function toneWav(seconds, freq = 330, rate = 22050) {
  const n = Math.round(seconds * rate); const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / rate) * 9000), i * 2);
  return Buffer.concat([M._internal.wavHeader({ format: 1, channels: 1, sampleRate: rate, byteRate: rate * 2, blockAlign: 2, bits: 16 }, data.length), data]);
}
function solidPng(file, w, h, [r, g, b]) { const rgb = Buffer.alloc(w * h * 3); for (let i = 0; i < w * h; i++) { rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b; } fs.writeFileSync(file, encodePng(rgb, w, h)); return file; }
function darkPng(file, w, h, hue = 0) { const rgb = Buffer.alloc(w * h * 3); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 3; rgb[o] = 20 + ((x + hue) % 40); rgb[o + 1] = 30 + Math.round(40 * y / h); rgb[o + 2] = 60; } fs.writeFileSync(file, encodePng(rgb, w, h)); return file; }
function ffRun(args) { return childProcess.spawnSync(FF, ['-hide_banner', '-nostdin', ...args], { maxBuffer: 200 * 1024 * 1024 }); }
function frameAt(file, t, w, h) { return ffRun(['-loglevel', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']).stdout; }
function count(rgb, w, x0, y0, x1, y1, test) { let n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const o = (y * w + x) * 3; if (test(rgb[o], rgb[o + 1], rgb[o + 2])) n++; } return n; }
const isRed = (r, g, b) => r > 180 && g < 70 && b < 70;
const isAccent = (r, g, b) => r < 60 && g > 150 && b > 170; // #00B4D8
const isGreen = (r, g, b) => r < 60 && g > 170 && b < 80;

function fakeImages() {
  let n = 0; const asked = [];
  return { asked, api: { images: {
    async generate(p) { asked.push(p); n++; const f = path.join(TMP, `sd-${n}.png`); darkPng(f, p.width || 512, p.height || 512, n * 7); return { ok: true, images: [{ path: f, seed: p.seed != null ? p.seed : 100 + n }] }; },
  } } };
}
function fakeVideo(ready) {
  const asked = [];
  return { asked, api: { video: {
    async status() { return { ok: true, backend: ready ? 'comfy-wan' : '' }; },
    async animate(p) { asked.push(p); const f = path.join(TMP, `clip-${Date.now()}-${asked.length}.mp4`); if (FF) ffRun(['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=480x832:r=16:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f]); if (!fs.existsSync(f)) fs.writeFileSync(f, Buffer.alloc(64)); /* no ffmpeg (CI): a stand-in file — the host checks don't play it */ return { ok: true, path: f, seconds: 2, engine: 'comfy-wan' }; },
  } } };
}

(async () => {
  console.log('\n== 1. the per-channel settings ==');
  const root = path.join(TMP, 'youtube');
  const store = storeLib.createYtStore({ root, log });
  {
    const d = X.normChannelExtras({});
    assert(d.shorts_cut.enabled && !d.shorts_cut.auto && d.shorts_cut.count === 3 && d.shorts_cut.reframe === 'fill' && d.shorts_cut.max_seconds <= 59, 'Shorts: on, not automatic, 3, re-framed with a blurred fill, ≤ 59 s');
    assert(!d.brand.enabled && d.brand.corner === 'top-right' && d.brand.accent === '#FFE14D', 'brand kit: off until the user fills it in');
    assert(!d.host.enabled && d.host.appears === 'intro_outro' && d.host.animate && d.host.seed === -1, 'host: off; first and last scene, animated when possible');
    assert(d.key_cards.enabled && d.key_cards.numbers && d.key_cards.quotes && d.key_cards.places && d.key_cards.max_per_scene === 1, 'key-moment cards: on (numbers, quotes, places; one per scene)');
    const r = store.saveChannel({ name: 'Deep Sea', format: 'long', target_seconds: 120, brand: { enabled: true, accent: 'not a colour', size: 9, corner: 'middle' }, host: { enabled: true, look: 'a cartoon octopus', seed: 'x', appears: 'every_n', every_n: 99 }, shorts_cut: { count: 12, reframe: 'zoom', channel_id: '../x' }, key_cards: { max_per_scene: 0, seconds: 50 } });
    const c = r.channel;
    assert(r.ok && c.brand.enabled && c.brand.accent === '#FFE14D' && c.brand.size === 0.3 && c.brand.corner === 'top-right', 'bad brand values are cleaned (colour, size, corner)');
    assert(c.host.enabled && c.host.seed === -1 && c.host.every_n === 10 && c.host.appears === 'every_n', 'bad host values are cleaned');
    assert(c.shorts_cut.count === 5 && c.shorts_cut.reframe === 'fill' && c.shorts_cut.channel_id === '' && c.key_cards.max_per_scene === 1 && c.key_cards.seconds === 6, 'bad Shorts / cards values are cleaned');
    const r2 = store.saveChannel({ id: c.id, niche: 'deep sea' });
    assert(r2.channel.host.look === 'a cartoon octopus' && r2.channel.brand.enabled, 'saving other fields keeps the extras');
    const r3 = store.saveChannel({ id: c.id, brand: { accent: '#00FF00' } });
    assert(r3.channel.brand.enabled && r3.channel.brand.accent === '#00FF00' && r3.channel.brand.size === 0.3, 'saving one key of a setting keeps the others');
  }

  console.log('\n== 2. 💬 key-moment cards ==');
  {
    const n = cards.extract('The Mariana Trench is 11,000 meters deep, and 80% of the ocean is unmapped.', {});
    assert(n.length === 1 && n[0].kind === 'number' && n[0].text === '11,000 meters' && n[0].sub === 'deep', `a number with its unit and the words after it: ${JSON.stringify(n[0])}`);
    const n3 = cards.extract('The Mariana Trench is 11,000 meters deep, and 80% of the ocean is unmapped, near Guam.', { max_per_scene: 3 });
    assert(n3.length === 3 && n3.some((c) => c.text === '80%') && n3.some((c) => c.kind === 'place' && c.text === 'Guam') && n3.every((c, i) => !i || c.at >= n3[i - 1].at), `three cards in narration order: ${n3.map((c) => c.text).join(' · ')}`);
    const q = cards.extract('As one diver put it, "it is like flying through space at night." Then silence.', {});
    assert(q.length === 1 && q[0].kind === 'quote' && /flying through space/.test(q[0].text), 'a short quotation becomes a quote card (before numbers)');
    assert(!cards.extract('Octopuses have 3 hearts.', {}).length, 'a small bare number ("3 hearts") is not a callout');
    assert(!cards.extract('It costs $5 today.', { numbers: false }).length && cards.extract('It costs $5 today.', {})[0].text === '$5', 'money counts; numbers can be switched off');
    assert(!cards.extract('He went to The', {}).length && !cards.extract('It was in January that it happened.', {}).length, 'months and loose words are not places');
    assert(!cards.extract('About 400 species live here.', {}, '400 species').length, 'a number already on screen is not repeated');
    const ep = { script: { scenes: [{ narration: 'It is 300 km long.' }, { narration: 'Nothing here.' }] }, key_cards: [[{ kind: 'quote', text: 'mine', at: 2 }], []] };
    const own = cards.forEpisode(ep, {});
    assert(own[0][0].text === 'mine' && own[0][0].at === 1 && own[1].length === 0, 'the user\'s own cards replace the automatic ones (cleaned)');
    assert(cards.forEpisode({ script: ep.script }, { enabled: false }).every((l) => !l.length), 'cards off → none (unless the user added some)');
    const s0 = cards.startOf({ at: 0.5 }, 'One two three four five six seven eight nine ten eleven twelve.', 4, 0.15);
    assert(s0 > 1 && s0 < 3, `a card mid-narration shows mid-scene (${s0} s of 4.15)`);
    const f = cards.filters([{ kind: 'number', text: '1200 years', sub: 'old', at: 0.2 }], { W: 1920, H: 1080, format: 'long', work: TMP, font: null, lead: 0.15, tag: 'tt', voiceSec: 4, seconds: 4.6, narration: 'It is 1200 years old and still standing tall today.', settings: {}, accent: '0x00B4D8' });
    const txt = fs.readFileSync(path.join(TMP, 'ttk0n.txt'), 'utf8');
    assert(f.count === 1 && f.filters.length === 2 && /%\{eif:1200\*min/.test(txt) && /enable='between\(t,/.test(f.filters[0]) && /alpha='if\(lt\(t,/.test(f.filters[0]), 'a plain whole number counts up, fades in, timed (drawtext with enable / alpha)');
    assert(!cards.filters([{ kind: 'number', text: '9', at: 0.99 }], { W: 1080, H: 1920, format: 'shorts', work: TMP, tag: 'tz', voiceSec: 1, seconds: 1.2, narration: 'x 9', settings: {}, accent: '0x0' }).count, 'no room left in the scene → no card');
  }

  console.log('\n== 3. 🧑 the recurring host ==');
  {
    const h = host.normHost({ enabled: true, look: 'a cartoon octopus with round glasses', character_lock: 'Ollie', appears: 'intro_outro' });
    assert(host.inScene(h, 0, 5) && !host.inScene(h, 2, 5) && host.inScene(h, 4, 5), 'intro_outro: the first and the last scene');
    assert([0, 1, 2, 3, 4, 5, 6].filter((i) => host.inScene(Object.assign({}, h, { appears: 'every_n', every_n: 3 }), i, 7)).join(',') === '0,3,6', 'every_n: first, every 3rd and the last');
    assert(!host.inScene(host.normHost({ enabled: true }), 0, 3), 'no look and no lock → no host');
    assert(host.seedOf(h, 'ch-abc') === host.seedOf(h, 'ch-abc') && host.seedOf(h, 'ch-abc') !== host.seedOf(h, 'ch-xyz') && host.seedOf(Object.assign({}, h, { seed: 42 }), 'ch-abc') === 42, 'one fixed seed per channel (or the user\'s)');
    const ref = solidPng(path.join(TMP, 'ref.png'), 64, 64, [200, 150, 120]);
    const ch = { id: 'ch-hosttest', format: 'shorts', host: Object.assign({}, h, { reference: ref }) };
    const img = fakeImages(); const vid = fakeVideo(true);
    const dir = path.join(TMP, 'host-ep');
    const a = await M.makeVisual({ narration: 'Hi', visual: 'a reef at dawn' }, { dir, index: 0, count: 4, channel: ch, video: 'never', characterLock: 'other' }, { images: img.api, video: vid.api, log });
    const p0 = img.asked[0];
    assert(a.host && a.kind === 'clip' && vid.asked.length === 1 && vid.asked[0].characterLock === 'Ollie', 'a host scene is animated with 🎬 Video (the host\'s lock), even when the channel uses pictures');
    assert(/cartoon octopus/.test(p0.prompt) && /a reef at dawn/.test(p0.prompt) && p0.characterLock === 'Ollie' && p0.seed === host.seedOf(h, 'ch-hosttest') && p0.initImage === ref && p0.denoise > 0.3, 'the host picture: look + scene, the host\'s lock, the channel seed, the reference picture as the start');
    const b = await M.makeVisual({ narration: 'x', visual: 'a reef at noon' }, { dir, index: 1, count: 4, channel: ch, video: 'never', characterLock: 'other' }, { images: img.api, video: vid.api, log });
    assert(!b.host && b.kind === 'picture' && img.asked[1].characterLock === 'other' && !/octopus/.test(img.asked[1].prompt) && !img.asked[1].initImage, 'other scenes are untouched');
    const c = await M.makeVisual({ narration: 'x', visual: 'the end' }, { dir, index: 3, count: 4, channel: ch, video: 'never' }, { images: img.api, video: fakeVideo(false).api, log });
    assert(c.host && c.kind === 'picture', 'no 🎬 Video module → the host is a still picture');
    const t = host.thumbFor(ch.host, { script: { scenes: [{ visual: 'a reef' }] } }, {}, ch.id);
    assert(/surprised face/.test(t.prompt) && t.characterLock === 'Ollie' && t.initImage === ref, 'the host goes on the thumbnail picture');
    const tr = await host.testHost(ch.host, { dir: path.join(TMP, 'hosttest'), channelId: ch.id, format: 'shorts' }, { images: img.api });
    assert(tr.ok && tr.paths.length === 2 && tr.paths.every((p) => fs.existsSync(p)) && img.asked.slice(-2).every((p) => p.seed === tr.seed && p.characterLock === 'Ollie'), 'two test pictures, same lock and seed');
    assert(host.check(host.normHost({ enabled: true, look: 'x' })).some((p) => p.code === 'NO_LOCK'), 'no character lock → a plain warning that the face can drift');
  }

  if (!FF) { console.log('\n(ffmpeg not found — the renders are skipped)'); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); }

  console.log('\n== 4. 🎨 brand kit + 💬 cards in a real video ==');
  {
    const logo = solidPng(path.join(TMP, 'logo.png'), 200, 100, [230, 20, 20]);
    const sting = solidPng(path.join(TMP, 'sting.png'), 640, 360, [20, 200, 40]);
    const ch = store.saveChannel({ name: 'Branded', format: 'long', brand: { enabled: true, logo, corner: 'top-right', size: 0.12, opacity: 1, accent: '#00B4D8', intro_sting: sting, sting_seconds: 1 }, key_cards: { enabled: true } }).channel;
    const dir = path.join(TMP, 'brand-ep'); fs.mkdirSync(dir, { recursive: true });
    const sc = [{ narration: 'Welcome to the deep. It is cold and dark down here, and very quiet.', visual: 'x', onscreen: '' }, { narration: 'The trench is 11,000 meters deep, deeper than Everest is tall.', visual: 'y', onscreen: '' }, { narration: 'Nothing else to say here at all, really.', visual: 'z', onscreen: '' }];
    const voice = sc.map((_, i) => { const f = path.join(dir, `voice-${i}.wav`); fs.writeFileSync(f, toneWav(3.2)); return f; });
    const visuals = sc.map((_, i) => darkPng(path.join(dir, `visual-${i}.png`), 1024, 576, i * 9));
    const ep = { id: 'ep-x', script: { title: 'The deep', scenes: sc }, files: { voice, visuals }, meta: { title: 'The deep' } };
    const r = await M.assembleVideoDetailed(ep, { channel: ch, dir, format: 'long', intro: false, outro: false, preset: 'ultrafast' }, { ffmpegPath: FF, log });
    const plain = 3 * (0.15 + 3.2 + 0.45);
    assert(Math.abs(r.seconds - (plain + 1)) < 0.15 && Math.abs(r.probe.seconds - r.seconds) < 0.3 && r.sting === 1, `the 1 s intro sting is in front (${r.seconds} s, probed ${r.probe.seconds} s)`);
    assert(r.scenes[1].start > 4.7 && r.chapters[0].start === 0, 'scene times move with the sting (chapters still start at 0:00)');
    assert(r.cards === 1 && r.width === 1920 && r.height === 1080, `one key-moment card drawn (${r.cards})`);
    const W = 480, H = 270;
    const f0 = frameAt(r.path, 0.5, W, H);
    assert(count(f0, W, 0, 0, W, H, isGreen) > W * H * 0.8, 'the sting picture plays first');
    const f1 = frameAt(r.path, 2.5, W, H);
    assert(count(f1, W, Math.round(W * 0.8), 0, W, Math.round(H * 0.15), isRed) > 150 && count(f1, W, 0, Math.round(H * 0.5), Math.round(W * 0.5), H, isRed) === 0, 'the logo is in the top-right corner (and nowhere else)');
    const s2 = r.scenes[1].start;
    const cardT = s2 + cards.startOf(cards.extract(sc[1].narration, {})[0], sc[1].narration, 3.2, 0.15);
    const before = frameAt(r.path, s2 + 0.1, W, H); const during = frameAt(r.path, cardT + 1.2, W, H);
    const acc = (fr) => count(fr, W, 0, 0, W, Math.round(H * 0.5), isAccent);
    assert(acc(during) > 200 && acc(before) < 20, `the accent-coloured card is on screen when "11,000 meters" is said (${acc(during)} px) and not before (${acc(before)} px)`);
    const th = await M.makeThumbnailsDetailed({ topic: 'The deep', files: { visuals } }, { channel: ch, dir: path.join(dir, 'th'), count: 2, text: 'The deep', generate: false, judge: false }, { ffmpegPath: FF, log });
    const tf = th.paths[0];
    const tr = ffRun(['-loglevel', 'error', '-i', tf, '-vf', 'scale=320:180', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']).stdout;
    assert(th.paths.length === 2 && fs.statSync(tf).size < 2 * 1024 * 1024 && count(tr, 320, 250, 0, 320, 40, isRed) > 60, 'branded thumbnails: the logo in the corner, under 2 MB');
    const missing = store.saveChannel({ id: ch.id, brand: { logo: path.join(TMP, 'nope.png'), intro_sting: '' } }).channel;
    assert(brand.check(missing.brand).some((p) => p.code === 'LOGO_MISSING'), 'a missing logo is reported in plain words');
    const r2 = await M.assembleVideoDetailed(ep, { channel: missing, dir, format: 'long', intro: false, outro: false, preset: 'ultrafast', keyCards: false }, { ffmpegPath: FF, log });
    assert(r2.warnings.some((w) => w.code === 'BRAND_LOGO') && !r2.sting && Math.abs(r2.seconds - plain) < 0.15, 'a missing logo is a warning, never a failed video');
    const vsting = path.join(TMP, 'sting.mp4');
    ffRun(['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=1.5', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', vsting]);
    const vch = store.saveChannel({ id: ch.id, brand: { logo: '', intro_sting: vsting } }).channel;
    const one = { script: { scenes: [sc[0]] }, files: { voice: [voice[0]], visuals: [visuals[0]] } };
    const r3 = await M.assembleVideoDetailed(one, { channel: vch, dir, format: 'long', intro: false, outro: false, preset: 'ultrafast', keyCards: false }, { ffmpegPath: FF, log });
    assert(Math.abs(r3.sting - 1.5) < 0.05 && Math.abs(r3.probe.seconds - (3.8 + 1.5)) < 0.3 && r3.probe.audio, `a video sting with its own sound goes in front (${r3.probe.seconds} s)`);
    let ran = 0;
    const skip = await brand.finishVideo(brand.normBrand({ enabled: true, intro_sting: sting, sting_seconds: 3 }), { file: path.join(TMP, 'x.mp4'), work: TMP, W: 1080, H: 1920, fps: 30, total: 58.5, maxSeconds: 60, run: async () => { ran++; } });
    assert(!skip.changed && !ran && skip.warnings.some((w) => w.code === 'BRAND_STING_SKIPPED'), 'a sting that would push a Short over 60 s is left out (and said so)');
  }

  console.log('\n== 5. ✂ one long video → Shorts ==');
  const ipc = new Map();
  const ipcMain = { handle: (ch, fn) => ipc.set(ch, fn) };
  const call = (ch, p) => ipc.get(ch)({}, p);
  let aiAnswer = null; const aiAsked = [];
  const ai = { ask: async (q) => { aiAsked.push(q); return aiAnswer ? { ok: true, text: aiAnswer, who: 'claude' } : { ok: false, error: 'NO_AI' }; } };
  const pipeline = pipelineLib.createYtPipeline({ store, ai, media: M, mediaDeps: () => ({ ffmpegPath: FF, log }), uploader: null, log });
  X.installMediaExtras({ ipcMain, store, pipeline, ai, media: () => M, mediaDeps: () => ({ ffmpegPath: FF, log }), log });
  const longCh = store.saveChannel({ name: 'Long one', format: 'long', approval: 'review', shorts_cut: { count: 2, min_seconds: 10, max_seconds: 16 }, key_cards: { enabled: false } }).channel;
  function makeLong(chId, n) {
    const e = store.createEpisode(chId, { topic: 'Ocean mysteries' }).episode;
    const narr = ['Why is the ocean salty? Rivers carry minerals.', 'Most of it is sodium chloride.', 'The deepest point is 11 km down.', 'Pressure there is crushing.', 'Did you know whales sing? Their songs travel far.', 'Some last for hours.', 'Nobody knows exactly why.', 'Thanks for watching.'].slice(0, n);
    const voice = []; const visuals = []; const vs = [];
    narr.forEach((t, i) => { const v = path.join(e.dir, `voice-${i}.wav`); fs.writeFileSync(v, toneWav(3)); voice.push(v); vs.push(3); visuals.push(darkPng(path.join(e.dir, `visual-${i}.png`), 1024, 576, i * 11)); });
    return store.updateEpisode(e.id, (x) => { x.script = { title: 'Ocean mysteries', scenes: narr.map((t, i) => ({ narration: t, visual: `scene ${i}`, onscreen: i === 4 ? 'Whales sing' : '' })) }; x.files = Object.assign({}, x.files, { voice, voice_seconds: vs, visuals, visual_kinds: visuals.map(() => 'picture'), scene_seconds: vs.map((s) => s + 0.6), video: null }); x.meta = Object.assign({}, x.meta, { title: 'Ocean mysteries', tags: ['ocean', 'sea'] }); x.state = 'review'; return x; });
  }
  {
    const long = makeLong(longCh.id, 8);
    const secs = shorts.sceneSeconds(long);
    const rules = shorts.pickByRules(long, shorts.normSettings({ count: 2, min_seconds: 10, max_seconds: 16 }), 2);
    assert(rules.length === 2 && rules.every((m) => m.seconds >= 10 && m.seconds <= 16) && rules[0].to < rules[1].from, `rules: 2 moments, 10–16 s, no overlap (${rules.map((m) => `${m.from}-${m.to}`).join(', ')})`);
    assert(rules.some((m) => m.from === 0 || m.from === 4), 'rules start a moment on a hook (a question / "did you know")');
    const ai1 = shorts.checkAiMoments({ moments: [{ from: 4, to: 6, title: 'Whales <sing>' }, { from: 5, to: 7, title: 'overlaps' }, { from: 0, to: 0, title: 'too short' }, { from: 7, to: 99, title: 'out of range' }, { from: 0, to: 2, title: 'Salty seas' }] }, long, shorts.normSettings({ min_seconds: 10, max_seconds: 16 }), 3);
    assert(ai1.length === 2 && ai1[0].from === 4 && ai1[0].title === 'Whales sing' && ai1[1].from === 0, 'the AI\'s moments are checked (overlap, too short, out of range dropped; < > removed)');
    let p = await call('yt:shorts', { id: long.id, plan: true });
    assert(p.ok && p.method === 'rules' && p.moments.length === 2 && p.moments[1].start === secs.slice(0, p.moments[1].from).reduce((n, x) => n + x, 0) && !aiAsked.length, 'yt:shorts plan → the moments by rules (the AI is only asked when making)');
    aiAnswer = '{"moments":[{"from":4,"to":6,"title":"Why whales sing"},{"from":0,"to":2,"title":"Why the sea is salty"}]}';
    const made = await call('yt:shorts', { id: long.id, wait: true });
    assert(made.ok && made.episodes.length === 2 && made.method === 'ai' && aiAsked.length === 1 && aiAsked[0].role === 'writer', `yt:shorts → ${made.episodes && made.episodes.length} Shorts from the AI's picks`);
    const s1 = store.getEpisode(made.episodes[0]);
    const pr = await M.probeMedia(s1.files.video, { ffmpegPath: FF });
    assert(s1.state === 'review' && s1.format === 'shorts' && pr.width === 1080 && pr.height === 1920 && pr.seconds <= 16.5 && pr.audio, `a Short: 1080×1920, ${pr.seconds} s, sound, waiting in review`);
    assert(s1.derived_from.id === long.id && s1.derived_from.from === 0 && s1.script.scenes.length === 3 && s1.meta.title === 'Why the sea is salty' && /#Shorts/.test(s1.meta.description) && s1.meta.description.includes(shorts.FULL_PENDING) && s1.meta.tags.includes('ocean'), 'its own title, #Shorts, the line to the full video, the long video\'s tags');
    assert(s1.files.thumbnail && fs.statSync(s1.files.thumbnail).size < 2 * 1024 * 1024 && s1.checks && s1.checks.ok, 'it has a thumbnail and passes the upload checks');
    const fr = frameAt(s1.files.video, 1.5, 270, 480);
    const lum = (y0, y1) => { let s = 0; let n = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < 270; x++) { const o = (y * 270 + x) * 3; s += fr[o] + fr[o + 1] + fr[o + 2]; n++; } return s / n; };
    assert(count(fr, 270, 0, 300, 270, 400, (r, g, b) => r > 225 && g > 225 && b > 225) > 30, 'big captions are burned into the lower part');
    assert(lum(0, 60) > 5, 're-framed: the blurred copy fills the top (not black bars)');
    assert(fs.existsSync(path.join(s1.dir, 'visual-000.png')) && fs.existsSync(path.join(s1.dir, 'voice-000.wav')), 'made from the long video\'s own narration and pictures (copied, re-framed)');
    const longAfter = store.getEpisode(long.id);
    assert(longAfter.shorts_cut && longAfter.shorts_cut.ids.length === 2 && longAfter.shorts_cut.method === 'ai', 'the long episode remembers its Shorts');
    store.updateEpisode(long.id, (e) => { e.youtube = { video_id: 'abc123', url: 'https://youtu.be/abc123' }; e.state = 'scheduled'; return e; });
    const linked = await until(() => /Full video: https:\/\/youtu\.be\/abc123/.test(store.getEpisode(s1.id).meta.description), 3000);
    assert(linked, 'once the long video is on YouTube, its Shorts point to it');
    const sh = await call('yt:shorts', { id: s1.id, plan: true });
    assert(!sh.ok && sh.error === 'ALREADY_SHORT', 'a Short is not cut again');
    const bare = store.createEpisode(longCh.id, { topic: 'empty' }).episode;
    const nf = await call('yt:shorts', { id: bare.id, wait: true });
    assert(!nf.ok && nf.error === 'NO_SCENES' && /script/.test(nf.message), 'no script yet → a plain answer');
    assert(logs.filter((l) => l.tag === 'yt-shorts').every((l) => !JSON.stringify(l.data).match(/salty|whale|ocean/i)), 'the logs carry ids and numbers only');
  }
  {
    aiAnswer = null;
    const autoCh = store.saveChannel({ name: 'Auto cut', format: 'long', shorts_cut: { auto: true, count: 1, min_seconds: 10, max_seconds: 16, reframe: 'crop' }, key_cards: { enabled: false } }).channel;
    const long = makeLong(autoCh.id, 5);
    store.updateEpisode(long.id, { state: 'review' });
    const done = await until(() => { const e = store.getEpisode(long.id); return e.shorts_cut && e.shorts_cut.ids ? e : null; }, 120000);
    assert(done && done.shorts_cut.ids.length === 1 && done.shorts_cut.method === 'rules', '"auto": a long episode ready for review gets its Short by itself (rules when no AI answers)');
    const s = done && store.getEpisode(done.shorts_cut.ids[0]);
    assert(s && s.state === 'review' && fs.existsSync(path.join(s.dir, 'visual-000.png')), 'crop mode keeps the picture as it is (yt-media crops the centre)');
  }

  console.log('\n== 6. the yt:brand / yt:host / yt:cards channels ==');
  {
    const ch = store.saveChannel({ name: 'IPC', format: 'shorts' }).channel;
    let r = await call('yt:brand', { channel_id: ch.id });
    assert(r.ok && r.brand.enabled === false && Array.isArray(r.problems), 'yt:brand reads the kit');
    r = await call('yt:brand', { channel_id: ch.id, brand: { enabled: true, accent: '#112233' } });
    assert(r.ok && r.brand.enabled && r.brand.accent === '#112233' && store.getChannel(ch.id).brand.accent === '#112233' && r.problems.some((p) => p.code === 'EMPTY'), 'yt:brand saves only the named keys and says what is missing');
    r = await call('yt:brand', { channel_id: ch.id, preview: true });
    assert(r.ok && r.preview.length === 2 && r.preview.every((f) => fs.existsSync(f)), 'yt:brand preview → two sample thumbnails');
    r = await call('yt:brand', { channel_id: 'ch-nope' });
    assert(!r.ok && r.error === 'NO_CHANNEL', 'an unknown channel → NO_CHANNEL');
    r = await call('yt:host', { channel_id: ch.id, host: { enabled: true, look: 'a robot with a teapot head' } });
    assert(r.ok && r.host.enabled && r.problems.some((p) => p.code === 'NO_LOCK'), 'yt:host saves and warns (no lock)');
    const img = fakeImages();
    const ipc2 = new Map();
    X.installMediaExtras({ ipcMain: { handle: (c, f) => ipc2.set(c, f) }, store, ai, media: () => M, mediaDeps: () => ({ ffmpegPath: FF, images: img.api, log }), log });
    r = await ipc2.get('yt:host')({}, { channel_id: ch.id, test: true });
    assert(r.ok && r.paths.length === 2 && r.urls.length === 2, 'yt:host test → two pictures');
    const bad = await ipc2.get('yt:host')({}, { channel_id: ch.id, use_reference: path.join(TMP, 'ref.png') });
    assert(!bad.ok && bad.error === 'BAD_PICTURE', 'a reference that is not one of the test pictures is refused');
    r = await ipc2.get('yt:host')({}, { channel_id: ch.id, use_reference: r.paths[1] });
    assert(r.ok && /reference\.png$/.test(r.host.reference) && fs.existsSync(r.host.reference), 'the picked test picture becomes the reference');
    const e = store.createEpisode(ch.id, { topic: 'cards' }).episode;
    store.updateEpisode(e.id, (x) => { x.script = { scenes: [{ narration: 'It is 300 km long.', visual: 'a' }, { narration: 'Quiet.', visual: 'b' }] }; return x; });
    r = await call('yt:cards', { id: e.id });
    assert(r.ok && !r.edited && r.cards[0][0].text === '300 km' && r.cards[1].length === 0, 'yt:cards reads the automatic cards');
    r = await call('yt:cards', { id: e.id, cards: [[{ kind: 'place', text: 'Peru', at: 0.5 }, { kind: 'bogus', text: '' }], [{ kind: 'quote', text: 'shh', at: 0.1 }]] });
    assert(r.ok && r.cards[0].length === 1 && r.cards[0][0].kind === 'place' && store.getEpisode(e.id).key_cards[1][0].text === 'shh', 'yt:cards saves the user\'s cards (empty ones dropped)');
    r = await call('yt:cards', { id: e.id });
    assert(r.edited && r.cards[0][0].text === 'Peru', 'the user\'s cards are used from then on');
    r = await call('yt:cards', { id: e.id, reset: true });
    assert(!r.edited && r.cards[0][0].text === '300 km', 'back to automatic');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
