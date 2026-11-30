'use strict';
// test/yt-media.test.js — the 📺 YouTube media half (yt-media.js), for real:
//   1. building blocks: WAV read / join, narration split, caption timing, ASS, chapters, error-code mapping, font name;
//   2. makeVoice through the REAL voice-provider.js against a fake voice shim that answers a sine tone (long narration
//      read in pieces and joined), the shim down / no voice installed / no narration;
//   3. makeVisual with a fake 🎨 Images API (generated gradient pictures), the 🎬 Video module ready (a real ffmpeg
//      test clip) / failing (falls back to the picture) / "always" but not set up, SD down;
//   4. assembleVideo end to end with the system ffmpeg: long-form 1920×1080 (intro + outro cards, a picture scene with
//      Ken Burns + a clip scene, user music ducked under the voice) and a Short 1080×1920 (captions burned in) — probed:
//      H.264 / AAC, size, length, music audible under the cards, caption pixels where captions are;
//   5. thumbnails: 1280×720 JPEG < 2 MB, 3 variants, the judge's pick first; SD down → the scene pictures;
//   6. failures with plain codes: ffmpeg missing, a broken picture (FFMPEG_FAILED), missing files, no scenes, stopped.
// Run: node test/yt-media.test.js   (needs ffmpeg on PATH or AUTOINJECTOR_FFMPEG — skips the ffmpeg parts without it)
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const childProcess = require('child_process');
const M = require('../yt-media');
const VP = require('../voice-provider');
const { encodePng } = require('../video-frames');
const { findFfmpeg } = require('../video-trailer');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
async function rejects(p, code, m) {
  try { await p; assert(false, `${m} — expected ${code}, it worked`); return null; }
  catch (e) { assert(e && e.code === code && e.name === 'YtMediaError' && typeof e.message === 'string' && e.message.length > 5, `${m} → ${e && e.code}${e && e.code !== code ? ` (wanted ${code}: ${e && e.message})` : ''}`); return e; }
}
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-media-test-'));
const FF = findFfmpeg();
const logs = [];
const log = (tag, data) => logs.push({ tag, data });

// ---- test material
function toneWav(seconds, freq = 440, rate = 22050, amp = 0.3) {
  const n = Math.round(seconds * rate); const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / rate) * 32767 * amp), i * 2);
  return Buffer.concat([M._internal.wavHeader({ format: 1, channels: 1, sampleRate: rate, byteRate: rate * 2, blockAlign: 2, bits: 16 }, data.length), data]);
}
// a dark picture with no near-white pixels (so caption pixels can be counted later)
function gradientPng(file, w, h, hue = 0) {
  const rgb = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 3; rgb[o] = (40 + Math.round(100 * x / w) + hue) % 160; rgb[o + 1] = 30 + Math.round(80 * y / h); rgb[o + 2] = 90 + Math.round(60 * (x + y) / (w + h)); }
  fs.writeFileSync(file, encodePng(rgb, w, h)); return file;
}
function ffRun(args) { return childProcess.spawnSync(FF, ['-hide_banner', '-nostdin', ...args], { maxBuffer: 200 * 1024 * 1024 }); }
function frameAt(file, t, w, h) { const r = ffRun(['-loglevel', 'error', ...(t > 0 ? ['-ss', String(t)] : []), '-i', file, '-frames:v', '1', '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']); return r.stdout; }
function brightIn(rgb, w, y0, y1, min = 225) { let n = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 3; if (rgb[o] > min && rgb[o + 1] > min && rgb[o + 2] > min) n++; } return n; }
function meanVolume(file, ss, t) { const r = ffRun(['-ss', String(ss), '-t', String(t), '-i', file, '-af', 'volumedetect', '-vn', '-f', 'null', '-']); const m = String(r.stderr).match(/mean_volume:\s*(-?[\d.]+|-inf)/); return m ? (m[1] === '-inf' ? -200 : Number(m[1])) : -200; }

// fake voice shim (the real voice-provider talks to it over HTTP)
function startShim() {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; });
    req.on('end', () => {
      let j = {}; try { j = JSON.parse(body || '{}'); } catch (_) {}
      calls.push({ url: req.url, chars: String(j.text || '').length, voice: j.voice });
      if (req.url === '/synthesize') {
        if (/NO VOICE/.test(j.text || '')) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'NO_TTS_MODEL' })); return; }
        const sec = Math.max(0.4, Math.min(3, String(j.text || '').length / 60)); // ~ speaking speed, kept short
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, audio_b64: toneWav(sec, 330).toString('base64'), mime: 'audio/wav', voice: j.voice || 'en_US-test', engine: 'piper' }));
        return;
      }
      res.writeHead(404); res.end('{}');
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, calls, url: `http://127.0.0.1:${srv.address().port}` })));
}
// fake 🎨 Images API (sd-api shape: api.images.generate / judge)
function fakeImages(o = {}) {
  let n = 0; const asked = [];
  const images = {
    async generate(p) {
      asked.push(p);
      if (o.down) return { ok: false, error: 'SD_NOT_CONNECTED', message: 'No Stable Diffusion app is connected.' };
      n++; const f = path.join(TMP, `sd-${n}.png`);
      gradientPng(f, p.width || 512, p.height || 512, n * 17);
      return { ok: true, images: [{ path: f, seed: 1000 + n }], seed: 1000 + n };
    },
    async judge(q) { const m = /thumb-(\d)/.exec(q.path); if (o.judgeDown) return { ok: false, error: 'NO_JUDGE' }; return { ok: true, judge: { overall: m && m[1] === '2' ? 8.5 : 6, verdict: 'keep' } }; },
  };
  return { api: { images }, asked };
}
function fakeVideo(o = {}) {
  return { video: {
    async status() { return { ok: true, backend: o.ready ? 'comfy-wan' : '', message: o.ready ? 'ready' : 'not set up' }; },
    async animate(p) {
      if (o.fail) return { ok: false, error: 'VIDEO_OOM', code: 'VIDEO_OOM', message: 'Not enough graphics memory.' };
      const f = path.join(TMP, `clip-src-${Date.now()}.mp4`);
      ffRun(['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=832x480:r=16:d=${p.seconds || 2}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f]);
      return { ok: true, engine: 'comfy-wan', path: f, seconds: p.seconds || 2 };
    },
  } };
}

(async () => {
  console.log('\n== 1. building blocks ==');
  {
    const I = M._internal;
    const a = toneWav(0.5); const b = toneWav(0.25);
    const wa = I.parseWav(a);
    assert(wa && wa.sampleRate === 22050 && Math.abs(wa.seconds - 0.5) < 0.001, `parseWav reads rate + length (${wa && wa.seconds} s)`);
    const j = I.joinWavs([a, b]);
    assert(j && Math.abs(I.parseWav(j).seconds - 0.75) < 0.001, 'joinWavs joins two pieces (0.75 s)');
    assert(I.joinWavs([a, toneWav(0.2, 440, 16000)]) === null, 'joinWavs refuses pieces of different formats');
    assert(I.parseWav(Buffer.from('not a wav at all, just some text here....................')) === null, 'parseWav: not a WAV → null');
    const long = Array.from({ length: 120 }, (_, i) => `Sentence number ${i} says something worth hearing.`).join(' ');
    const parts = I.splitForVoice(long);
    assert(parts.length >= 2 && parts.every((p) => p.length <= 3500) && parts.join(' ').replace(/\s+/g, ' ') === long, `long narration → ${parts.length} pieces ≤ 3500 characters, nothing lost`);
    const ch = I.captionChunks('Did you know? Octopuses have three hearts, blue blood, and nine brains. Amazing, right?', 0.15, 6, { maxWords: 4, maxChars: 20 });
    assert(ch.length >= 4 && ch[0].start === 0.15 && Math.abs(ch[ch.length - 1].end - 6.15) < 0.01 && ch.every((c, i) => !i || c.start >= ch[i - 1].end - 0.001), `captions: ${ch.length} chunks, in order, cover the narration (0.15 → 6.15 s)`);
    assert(ch.every((c) => c.text.split(' ').length <= 4), 'captions: ≤ 4 words per chunk for Shorts');
    const wch = I.chunksFromWords([{ word: 'Hello', start: 0, end: 0.4 }, { word: 'there.', start: 0.4, end: 0.9 }, { word: 'Next', start: 1, end: 1.3 }], 0.15);
    assert(wch.length === 2 && wch[0].text === 'Hello there.' && wch[0].end === 1.05 && wch[1].start === 1.15, 'word-timed captions when the voice gives word times');
    const ass = I.buildAss([{ text: 'a {bad} line', start: 0, end: 1.5 }], { width: 1080, height: 1920, family: 'DejaVu Sans', style: { size: 80, marginV: 500, outline: 5 }, upper: true });
    assert(/PlayResX: 1080/.test(ass) && /Dialogue: 0,0:00:00\.00,0:00:01\.50,Cap,,0,0,0,,A BAD LINE/.test(ass), 'ASS file: play size, timing, braces removed, upper-case for Shorts');
    assert(I.wrapLines('one two three four five six seven eight nine ten eleven', 10, 2).length === 2 && /…$/.test(I.wrapLines('one two three four five six seven eight nine ten eleven', 10, 2)[1]), 'wrapLines keeps to N lines with …');
    const chap = I.formatChapters([{ start: 2.5, title: 'Intro bit' }, { start: 8, title: 'too soon' }, { start: 20, title: 'Middle' }, { start: 41, title: 'End' }], 60);
    assert(chap === '0:00 Intro bit\n0:20 Middle\n0:41 End', `chapters: first at 0:00, ≥ 10 s apart: ${JSON.stringify(chap)}`);
    assert(I.formatChapters([{ start: 0, title: 'a' }, { start: 12, title: 'b' }], 30) === '', 'chapters: fewer than 3 → none (YouTube ignores them)');
    assert(I.voiceCode('ECONNREFUSED') === 'VOICE_DOWN' && I.voiceCode('NO_TTS_MODEL') === 'VOICE_NOT_SET_UP' && I.voiceCode('X') === 'VOICE_FAILED', 'voice error codes');
    assert(I.sdCode({ error: 'SD_NOT_CONNECTED' }) === 'SD_DOWN' && I.sdCode({ error: 'BUSY' }) === 'SD_BUSY' && I.sdCode({ error: 'OOM' }) === 'VISUAL_FAILED', 'SD error codes');
    const f = I.findFont();
    if (f) assert(I.fontFamily(fs.readFileSync(f)).length > 2, `font family read from ${path.basename(f)}: "${I.fontFamily(fs.readFileSync(f))}"`);
    assert(/zoompan=z='1\+0\.14\*on\/89'/.test(I.kenBurns('zoomin', 1920, 1080, 90, 30)) && /s=1920x1080:fps=30/.test(I.kenBurns('panleft', 1920, 1080, 90, 30)), 'Ken Burns filter: zoom / pan over the frames');
    assert(I.formatOf('Shorts') === 'shorts' && I.formatOf('9:16') === 'shorts' && I.formatOf('long') === 'long' && I.formatOf('') === 'long', 'format names');
  }

  console.log('\n== 2. voice (the real voice-provider against a fake shim) ==');
  const shim = await startShim();
  VP.setSettings({ endpoint: shim.url });
  const dir = path.join(TMP, 'ep1'); fs.mkdirSync(dir, { recursive: true });
  const scenes = [
    { narration: 'Octopuses have three hearts. Two pump blood to the gills, one to the body.', visual: 'an octopus in a coral reef, cinematic light', onscreen: '3 hearts' },
    { narration: 'And their blood is blue, thanks to copper.', visual: 'close-up of blue water swirling', onscreen: '' },
  ];
  const v1 = await M.makeVoice(scenes[0], { dir, index: 0, voice: 'en_US-test' }, { voice: VP, log });
  assert(v1.path === path.join(dir, 'voice-000.wav') && fs.existsSync(v1.path) && v1.seconds > 1 && v1.engine === 'piper' && v1.voice === 'en_US-test', `scene 1 narration: ${path.basename(v1.path)}, ${v1.seconds} s, piper`);
  const v2 = await M.makeVoice(scenes[1], { dir, index: 1 }, { voice: VP, log });
  assert(v2.seconds > 0.4, `scene 2 narration: ${v2.seconds} s`);
  const longText = Array.from({ length: 100 }, (_, i) => `Fact ${i}: the ocean is deep and full of wonders.`).join(' ');
  const before = shim.calls.length;
  const v3 = await M.makeVoice({ narration: longText }, { dir, index: 9 }, { voice: VP, log });
  assert(shim.calls.length - before >= 2 && v3.seconds > 3, `long narration read in ${shim.calls.length - before} pieces and joined (${v3.seconds} s)`);
  await rejects(M.makeVoice({ narration: 'NO VOICE here' }, { dir, index: 5 }, { voice: VP, log }), 'VOICE_NOT_SET_UP', 'no voice installed in the shim');
  await rejects(M.makeVoice({ narration: '   ' }, { dir }, { voice: VP }), 'NO_NARRATION', 'empty narration');
  await rejects(M.makeVoice({ narration: 'hi' }, { dir }, {}), 'VOICE_MISSING', 'no voice part');
  await rejects(M.makeVoice({ narration: 'hi' }, {}, { voice: VP }), 'NEED_DIR', 'no folder');
  await rejects(M.makeVoice({ narration: 'hi' }, { dir }, { voice: { synthesize: async () => ({ ok: true, audio: '' }) } }), 'VOICE_BAD_AUDIO', 'shim answers no sound');
  await new Promise((r) => shim.srv.close(r));
  const down = await rejects(M.makeVoice({ narration: 'Hello there.' }, { dir, index: 7 }, { voice: VP, log }), 'VOICE_DOWN', 'voice shim down (nothing listening)');
  assert(down && /voice service/i.test(down.message), `…plain message: "${down && down.message.slice(0, 80)}…"`);
  assert(logs.every((l) => !JSON.stringify(l.data).includes('Octopus') && !JSON.stringify(l.data).includes(TMP)), 'logs carry codes and numbers only (no narration text, no paths)');

  console.log('\n== 3. visuals ==');
  const imgs = fakeImages();
  const p1 = await M.makeVisual(scenes[0], { dir, index: 0, format: 'long', recipe: 'Cinematic', characterLock: 'Ollie', style: 'documentary photo' }, { images: imgs.api, video: fakeVideo({ ready: false }), log });
  assert(p1.kind === 'picture' && p1.path === path.join(dir, 'visual-000.png') && fs.existsSync(p1.path), 'picture made with SD and kept in the episode folder (video not set up → picture)');
  const q = imgs.asked[0];
  assert(q.width === 1024 && q.height === 576 && q.recipe === 'Cinematic' && q.characterLock === 'Ollie' && /coral reef, cinematic light, documentary photo/.test(q.prompt) && /text/.test(q.negativePrompt) && q.from === 'youtube', 'SD asked with the recipe, character lock, style, 16:9 size and "no text" negative');
  const ps = await M.makeVisual(scenes[0], { dir: path.join(TMP, 'eps'), index: 0, format: 'shorts', video: 'never' }, { images: imgs.api, log });
  assert(ps.kind === 'picture' && imgs.asked[1].width === 576 && imgs.asked[1].height === 1024, 'Shorts: 9:16 picture');
  if (FF) {
    const c2 = await M.makeVisual(scenes[1], { dir, index: 1, format: 'long', clipSeconds: 2 }, { images: imgs.api, video: fakeVideo({ ready: true }), log });
    assert(c2.kind === 'clip' && /clip-001\.mp4$/.test(c2.path) && fs.existsSync(c2.path) && fs.existsSync(c2.picture), '🎬 Video set up → the picture is brought to life as a clip');
    const c3 = await M.makeVisual(scenes[1], { dir: path.join(TMP, 'ep-vf'), index: 1 }, { images: imgs.api, video: fakeVideo({ ready: true, fail: true }), log });
    assert(c3.kind === 'picture' && c3.warnings.some((w) => w.code === 'VIDEO_FAILED'), 'clip fails → falls back to the moving picture, with a warning');
    await rejects(M.makeVisual(scenes[1], { dir: path.join(TMP, 'ep-vf2'), video: 'always' }, { images: imgs.api, video: fakeVideo({ ready: true, fail: true }) }), 'VIDEO_FAILED', '"always" + the clip fails');
  }
  await rejects(M.makeVisual(scenes[1], { dir, video: 'always' }, { images: imgs.api, video: fakeVideo({ ready: false }) }), 'VIDEO_NOT_READY', '"always" but 🎬 Video not set up');
  await rejects(M.makeVisual(scenes[1], { dir }, { images: fakeImages({ down: true }).api }), 'SD_DOWN', 'Stable Diffusion down');
  await rejects(M.makeVisual(scenes[1], { dir }, {}), 'IMAGES_MISSING', 'no Images part');
  await rejects(M.makeVisual({ visual: '' }, { dir }, { images: imgs.api }), 'NO_VISUAL_PROMPT', 'no picture description');

  if (!FF) { console.log('  (no ffmpeg on this PC — the assembly / thumbnail parts are skipped)'); }
  else {
    console.log('\n== 4. assemble: long-form 1920×1080 with intro/outro, Ken Burns + a clip, ducked music ==');
    const clip = (await M.makeVisual(scenes[1], { dir, index: 1, clipSeconds: 2 }, { images: imgs.api, video: fakeVideo({ ready: true }) }));
    const music = path.join(TMP, 'music.wav'); fs.writeFileSync(music, toneWav(3, 220, 44100, 0.5)); // shorter than the video: it loops
    const ep = { id: 'e1', topic: 'Octopus facts', script: { scenes }, files: { voice: [v1.path, { path: v2.path }], visuals: [p1.path, { path: clip.path, kind: 'clip', picture: clip.picture }] }, meta: { title: 'Three Hearts, Blue Blood' } };
    const prog = [];
    const t0 = Date.now();
    const r = await M.assembleVideoDetailed(ep, { dir, format: 'long', music, preset: 'ultrafast', onProgress: (e) => prog.push(e.phase) }, { log });
    const ms = Date.now() - t0;
    assert(r.path === path.join(dir, 'video.mp4') && fs.existsSync(r.path), `video.mp4 made in ${(ms / 1000).toFixed(1)} s`);
    const pr = r.probe;
    assert(pr.width === 1920 && pr.height === 1080 && pr.video.codec === 'h264' && pr.audio.codec === 'aac' && pr.audio.rate === 48000 && pr.audio.channels === 2, `H.264 1920×1080 + AAC 48 kHz stereo (${pr.video.codec}, ${pr.audio.codec})`);
    const expect = 2.5 + Math.max(2, 0.15 + v1.seconds + 0.45) + Math.max(2, 0.15 + v2.seconds + 0.45) + 3;
    assert(Math.abs(r.seconds - expect) < 0.1 && Math.abs(pr.seconds - r.seconds) < 0.25, `length = intro + scenes timed to the narration + outro (${r.seconds} s ≈ ${expect.toFixed(2)} s; file ${pr.seconds} s)`);
    assert(r.scenes.length === 2 && r.scenes[0].start === 2.5 && Math.abs(r.scenes[1].start - (2.5 + r.scenes[0].seconds)) < 0.01, 'scene start times after the intro card');
    assert(r.chapters.length === 2 && r.chapters[0].title === '3 hearts', 'chapters named from the on-screen text / narration');
    const mp4head = fs.readFileSync(r.path).slice(0, 64).toString('latin1');
    const moovFirst = fs.readFileSync(r.path).indexOf('moov') < fs.readFileSync(r.path).indexOf('mdat');
    assert(/ftyp/.test(mp4head) && moovFirst, 'MP4 with the index at the front (+faststart: YouTube starts processing early)');
    assert(meanVolume(r.path, 0.3, 1.8) > -45, `music audible under the intro card (${meanVolume(r.path, 0.3, 1.8)} dB)`);
    const voiceAt = 2.5 + 0.3; const musicOnly = r.seconds - 2; // outro: music only
    assert(meanVolume(r.path, voiceAt, 0.8) > meanVolume(r.path, musicOnly, 0.5), 'voice louder than the music bed (ducked)');
    assert(prog.includes('video') && prog.includes('audio') && prog[prog.length - 1] === 'done', 'progress: video → audio → done');
    assert(!fs.existsSync(path.join(dir, '_work')), 'work folder cleaned up');
    const r2 = await M.assembleVideoDetailed(ep, { dir, out: path.join(dir, 'nomusic.mp4'), format: 'long', preset: 'ultrafast', intro: { text: 'Hi', seconds: 1 }, outro: false }, { log });
    assert(meanVolume(r2.path, 0.1, 0.8) < -80 && Math.abs(r2.seconds - (1 + r.scenes[0].seconds + r.scenes[1].seconds)) < 0.05, 'no music: silent card; intro of 1 s, no outro');

    console.log('\n== 4b. a Short 1080×1920 with burned-in captions ==');
    const sdir = path.join(TMP, 'short'); fs.mkdirSync(sdir, { recursive: true });
    const pa = gradientPng(path.join(sdir, 'a.png'), 576, 1024, 5); const pb = gradientPng(path.join(sdir, 'b.png'), 576, 1024, 60);
    const sep = { id: 's1', topic: 'Blue blood', script: { scenes }, files: { voice: [v1.path, v2.path], visuals: [pa, pb] }, meta: { title: 'Blue blood?!' } };
    const rs = await M.assembleVideoDetailed(sep, { dir: sdir, format: 'shorts', preset: 'ultrafast', music: path.join(TMP, 'not-there.mp3') }, { log });
    assert(rs.probe.width === 1080 && rs.probe.height === 1920 && rs.probe.video.codec === 'h264' && rs.probe.audio.codec === 'aac', 'Short: H.264 1080×1920 + AAC');
    assert(rs.scenes[0].start === 0 && Math.abs(rs.seconds - (rs.scenes[0].seconds + rs.scenes[1].seconds)) < 0.01, 'Short: no intro card by default (the hook comes first)');
    assert(rs.warnings.some((w) => w.code === 'MUSIC_MISSING') && rs.music === false, 'missing music file → a warning, no music');
    const w = 270, h = 480; // frame scaled down to 1/4
    const fr = frameAt(rs.path, 0.8, w, h); // scene 1, first caption on screen
    const band = brightIn(fr, w, Math.round(h * 0.55), Math.round(h * 0.80));
    const top = brightIn(fr, w, Math.round(h * 0.30), Math.round(h * 0.45));
    assert(fr.length === w * h * 3 && band > 40 && top < 5, `captions burned in the lower-middle band (${band} white pixels there, ${top} above)`);
    const ontext = frameAt(rs.path, 0.8, w, h); let yellow = 0;
    for (let y = Math.round(h * 0.1); y < Math.round(h * 0.2); y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 3; if (ontext[o] > 200 && ontext[o + 1] > 180 && ontext[o + 2] < 140) yellow++; }
    assert(yellow > 20, `on-screen text ("3 HEARTS") drawn near the top (${yellow} yellow pixels)`);
    const nocap = await M.assembleVideoDetailed(sep, { dir: sdir, out: path.join(sdir, 'nocap.mp4'), format: 'shorts', preset: 'ultrafast', captions: false, onscreen: false }, { log });
    assert(brightIn(frameAt(nocap.path, 0.8, w, h), w, Math.round(h * 0.55), Math.round(h * 0.80)) < 5, 'captions: false → no caption pixels');
    const longShort = await M.assembleVideoDetailed({ script: { scenes: [{ narration: '', visual: 'x', seconds: 61 }] }, files: { visuals: [pa] } }, { dir: path.join(TMP, 'ls'), format: 'shorts', width: 216, height: 384, fps: 10, preset: 'ultrafast' }, { log });
    assert(longShort.warnings.some((x) => x.code === 'SHORT_TOO_LONG') && Math.abs(longShort.seconds - 61) < 0.01, 'a Short over 60 s → SHORT_TOO_LONG warning (silent scene of its own length works)');

    console.log('\n== 5. thumbnails ==');
    const ti = fakeImages();
    const td = await M.makeThumbnailsDetailed(ep, { dir }, { images: ti.api, log });
    assert(td.paths.length === 3 && td.paths.every((p) => fs.existsSync(p) && fs.statSync(p).size < 2 * 1024 * 1024), `3 variants, each < 2 MB (${td.paths.map((p) => Math.round(fs.statSync(p).size / 1024) + ' KB').join(', ')})`);
    const tp = await M.probeMedia(td.paths[0]);
    assert(tp.ok && tp.width === 1280 && tp.height === 720 && /mjpeg|jpeg/.test(tp.video.codec) && fs.readFileSync(td.paths[0]).slice(0, 2).toString('hex') === 'ffd8', '1280×720 JPEG');
    assert(path.basename(td.paths[0]) === 'thumb-2.jpg' && td.pickedIndex === 1 && td.scores[1] === 8.5, 'the AI judge\'s pick (variant 2) comes first');
    assert(ti.asked.length === 3 && ti.asked.every((a) => a.width === 1024 && a.height === 576), 'a fresh SD picture per variant');
    const tf = frameAt(td.paths[0], 0, 320, 180);
    assert(brightIn(tf, 320, 40, 140, 200) > 150, 'big white title text on the centre variant');
    const t2 = await M.makeThumbnailsDetailed(ep, { dir: path.join(TMP, 'th2'), count: 2 }, { images: fakeImages({ down: true, judgeDown: true }).api, log });
    assert(t2.paths.length === 2 && t2.warnings.some((x) => x.code === 'SD_DOWN') && t2.warnings.some((x) => x.code === 'JUDGE_UNAVAILABLE') && /thumb-1/.test(t2.paths[0]), 'SD down → the scene pictures; no judge → the first');
    const t3 = await M.makeThumbnails({ topic: 'A very long title that will need wrapping onto several lines for the thumbnail text' }, { dir: path.join(TMP, 'th3'), count: 2 }, { log });
    assert(Array.isArray(t3) && t3.length === 2 && t3.every((p) => fs.existsSync(p)), 'no pictures at all → plain colour backgrounds, long title wrapped');

    console.log('\n== 6. failures ==');
    const bad = path.join(TMP, 'broken.png'); fs.writeFileSync(bad, 'this is not a png');
    await rejects(M.assembleVideo({ script: { scenes: [scenes[0]] }, files: { voice: [v1.path], visuals: [bad] } }, { dir: path.join(TMP, 'b1'), preset: 'ultrafast' }, { log }), 'FFMPEG_FAILED', 'a broken picture → FFMPEG_FAILED');
    await rejects(M.assembleVideo({ script: { scenes: [scenes[0]] }, files: { voice: [v1.path], visuals: [path.join(TMP, 'gone.png')] } }, { dir }, {}), 'MISSING_FILE', 'picture missing');
    await rejects(M.assembleVideo({ script: { scenes: [scenes[0]] }, files: { voice: [], visuals: [p1.path] } }, { dir }, {}), 'MISSING_FILE', 'narration not made yet');
    await rejects(M.assembleVideo({ script: { scenes: [] } }, { dir }, {}), 'NO_SCENES', 'no scenes');
    await rejects(M.assembleVideo(ep, {}, {}), 'NEED_DIR', 'no folder');
    const ac = new AbortController(); ac.abort();
    await rejects(M.assembleVideo(ep, { dir: path.join(TMP, 'b2'), signal: ac.signal }, {}), 'CANCELLED', 'stopped');
    await rejects(M.assembleVideo(ep, { dir }, { ffmpegPath: path.join(TMP, 'no-ffmpeg') }), 'FFMPEG_MISSING', 'ffmpeg path set to a missing file');
    const old = process.env.AUTOINJECTOR_FFMPEG; process.env.AUTOINJECTOR_FFMPEG = 'none';
    const fm = await rejects(M.makeThumbnails(ep, { dir }, {}), 'FFMPEG_MISSING', 'no ffmpeg on this PC (thumbnails)');
    assert(fm && /install ffmpeg/i.test(fm.message), 'the message says how to fix it');
    const pw = await M.probeMedia(v1.path);
    assert(pw.ok && Math.abs(pw.seconds - v1.seconds) < 0.01 && pw.audio.rate === 22050, 'probeMedia reads a WAV even without ffmpeg');
    if (old === undefined) delete process.env.AUTOINJECTOR_FFMPEG; else process.env.AUTOINJECTOR_FFMPEG = old;
    const pm = await M.probeMedia(path.join(TMP, 'nope.mp4'));
    assert(!pm.ok && pm.code === 'MISSING_FILE', 'probeMedia: missing file → MISSING_FILE (never throws)');
    const pb2 = await M.probeMedia(bad);
    assert(!pb2.ok && pb2.code === 'BAD_MEDIA', 'probeMedia: not media → BAD_MEDIA');
    const ej = (await rejects(M.assembleVideo({ script: { scenes: [] } }, { dir }, {}), 'NO_SCENES', 'error → JSON for episode.errors'));
    assert(ej && JSON.stringify(ej) === JSON.stringify({ step: 'assemble', code: 'NO_SCENES', message: ej.message }), 'YtMediaError → { step, code, message }');
  }

  if (!process.env.KEEP_TMP) fs.rmSync(TMP, { recursive: true, force: true }); else console.log(TMP);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
