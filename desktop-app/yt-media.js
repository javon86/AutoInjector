'use strict';
/*
 * yt-media.js — the media half of the 📺 YouTube tab: narration, pictures / clips, the finished MP4 and thumbnails.
 * Pure-ish: no Electron, everything outside this file comes in through `deps`, so the pipeline (yt-pipeline.js),
 * Alfred and the tests drive the same code.
 *
 *   deps = { voice, images, video, ffmpegPath, log }
 *     voice      voice-provider.js (or anything with synthesize(text, opts) → { ok, audio: base64, mime } | { ok:false, error })
 *     images     sd-api.js's api (or its `images` part): images.generate(params) → { ok, images:[{ path }] },
 *                images.judge({ path }) → { ok, judge:{ overall } } (optional: thumbnails are then not judged)
 *     video      video-api.js's api (or its `video` part): video.status() → { backend }, video.animate(params) → { ok, path }
 *                (optional: without it — or when it is not set up — pictures move with a Ken Burns pan / zoom)
 *     ffmpegPath the ffmpeg binary; left out → found the way the 🎞 trailer finds it (video-trailer.js findFfmpeg:
 *                AUTOINJECTOR_FFMPEG, PATH, ComfyUI folders, imageio-ffmpeg); deps.comfyRoots() adds folders to look in
 *     ytComfy    (optional) yt-comfy.js's runner: a channel that says "ComfyUI workflows" gets its pictures / clips from
 *                its own built ComfyUI graphs first; ComfyUI off or a failure → the current way + a ⚠️ note (a warning)
 *     log        log(tag, data) — codes and numbers only (never scripts, prompts, paths of the user's files or keys)
 *     runFfmpeg  (tests) runFfmpeg(bin, args, { cwd, timeoutMs, signal }) → { ok, code, stderr, error }
 *
 *   makeVoice(scene, opts, deps)         → { path, seconds, engine, voice, sampleRate }
 *       opts: { dir (episode folder), index, out, voice, engine, kokoroVoice, device, timeoutMs }
 *   makeVisual(scene, opts, deps)        → { kind: 'picture'|'clip', path, picture, seconds?, engine, warnings }
 *       opts: { dir, index, format: 'shorts'|'long', recipe, characterLock, style, negativePrompt, width, height, seed,
 *               video: 'auto'|'never'|'always', clipSeconds, signal }
 *   assembleVideo(episode, opts, deps)   → path of the MP4   (assembleVideoDetailed → { path, seconds, width, height,
 *       fps, scenes:[{ start, seconds }], chapters, chaptersText, warnings, probe })
 *       opts: { dir, out, format, width, height, fps (30), captions (true), onscreen (true), music (a file the user
 *               supplied), musicVolume (0.18), duck (true), intro / outro ({ text, subtitle, seconds } | false),
 *               title, lead (0.15 s), tail (0.45 s), minScene (2 s), preset, crf, keepWork, onProgress, signal }
 *       episode.files.voice[i] / files.visuals[i]: a path or { path, kind } for scene i (from makeVoice / makeVisual).
 *   makeThumbnails(episode, opts, deps)  → [paths] — the picked one FIRST (makeThumbnailsDetailed → { paths, picked,
 *       scores, warnings }); 1280×720 JPEG under 2 MB with the big title on it; 2–3 variants.
 *       opts: { dir, text, count (3), prompt, recipe, characterLock, pictures:[…], judge (true), signal }
 *   probeMedia(path, { ffmpegPath }?)    → { ok, seconds, width, height, fps, video:{ codec }|null, audio:{ codec, rate,
 *       channels }|null, bytes } | { ok:false, code, message }   (never throws)
 *
 * Failures: makeVoice / makeVisual / assembleVideo / makeThumbnails reject with a YtMediaError
 *   { code, step, message (plain words), detail? } — ready for episode.errors [{ step, code, message }]. Codes:
 *   FFMPEG_MISSING · FFMPEG_FAILED · FFMPEG_TIMEOUT · CANCELLED · NEED_DIR · NO_SCENES · MISSING_FILE ·
 *   NO_NARRATION · VOICE_MISSING · VOICE_DOWN · VOICE_NOT_SET_UP · VOICE_MODEL_DAMAGED · VOICE_FAILED · VOICE_BAD_AUDIO ·
 *   NO_VISUAL_PROMPT · IMAGES_MISSING · SD_DOWN · SD_BUSY · VISUAL_FAILED · VIDEO_NOT_READY · VIDEO_FAILED · THUMB_FAILED · BAD_OUTPUT
 *   Soft problems (music file missing, a clip that failed so a picture is used, no caption renderer …) are warnings.
 */
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { findFfmpeg } = require('./video-trailer');

const TAG = 'yt-media';
const FORMATS = {
  shorts: { width: 1080, height: 1920, picture: [576, 1024], maxSeconds: 60 },
  long: { width: 1920, height: 1080, picture: [1024, 576], maxSeconds: 0 },
};
const THUMB = { width: 1280, height: 720, maxBytes: 2 * 1024 * 1024 };
const MOTIONS = ['zoomin', 'panright', 'zoomout', 'panleft'];
const CLIP_EXT = /\.(mp4|webm|mov|mkv|m4v|gif)$/i;

class YtMediaError extends Error {
  constructor(code, step, message, detail) {
    super(message);
    this.name = 'YtMediaError'; this.code = code; this.step = step;
    if (detail) this.detail = String(detail).slice(0, 400);
  }
  toJSON() { return { step: this.step, code: this.code, message: this.message }; }
}
const fail = (code, step, message, detail) => { throw new YtMediaError(code, step, message, detail); };

// ------------------------------------------------------------------ small helpers
const logOf = (deps) => (data) => { try { if (deps && typeof deps.log === 'function') deps.log(TAG, data); } catch (_) {} };
const imagesOf = (deps) => (deps && deps.images ? (deps.images.images && typeof deps.images.images.generate === 'function' ? deps.images.images : deps.images) : null);
const videoOf = (deps) => (deps && deps.video ? (deps.video.video && typeof deps.video.video.status === 'function' ? deps.video.video : deps.video) : null);
const fileOf = (x) => (x && typeof x === 'object' ? x.path : x) || '';
const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } };
const round3 = (n) => Math.round(n * 1000) / 1000;
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const pad3 = (n) => String(n).padStart(3, '0');
function formatOf(x) { const f = String(x || '').toLowerCase(); return f === 'shorts' || f === 'short' || f === '9:16' ? 'shorts' : 'long'; }
function lastLine(s) { return String(s || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(-1)[0] || ''; }
function checkSignal(signal, step) { if (signal && signal.aborted) fail('CANCELLED', step, 'Stopped.'); }
// The channel's extras (yt-media-extras.js: brand kit, recurring host, key-moment cards) — loaded lazily, optional.
function extrasLib() { try { return require('./yt-media-extras'); } catch (e) { if (e && e.code === 'MODULE_NOT_FOUND' && /yt-media-extras/.test(String(e.message))) return null; throw e; } }

// ------------------------------------------------------------------ ffmpeg
function ffmpegBin(deps, step) {
  const d = deps || {};
  if (d.ffmpegPath) {
    if (exists(d.ffmpegPath)) return d.ffmpegPath;
    fail('FFMPEG_MISSING', step, `ffmpeg was set to a file that isn't there. Install ffmpeg or fix the ffmpeg setting.`);
  }
  const roots = typeof d.comfyRoots === 'function' ? (d.comfyRoots() || []) : [];
  const bin = findFfmpeg({ roots });
  if (!bin) fail('FFMPEG_MISSING', step, 'ffmpeg is needed to make the video but it was not found on this PC. Install ffmpeg (ffmpeg.org) or set AUTOINJECTOR_FFMPEG to its full path, then try again.');
  return bin;
}
function runDefault(bin, args, o = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = childProcess.spawn(bin, args, { cwd: o.cwd || undefined, windowsHide: true }); } catch (e) { resolve({ ok: false, error: (e && e.code) || 'SPAWN', stderr: '' }); return; }
    let err = ''; let settled = false;
    const done = (r) => { if (settled) return; settled = true; clearTimeout(t); if (o.signal) o.signal.removeEventListener('abort', onAbort); resolve(r); };
    const kill = () => { try { child.kill('SIGKILL'); } catch (_) {} };
    const t = setTimeout(() => { kill(); done({ ok: false, error: 'TIMEOUT', stderr: err }); }, o.timeoutMs || 600000);
    const onAbort = () => { kill(); done({ ok: false, error: 'CANCELLED', stderr: err }); };
    if (o.signal) { if (o.signal.aborted) { onAbort(); return; } o.signal.addEventListener('abort', onAbort); }
    child.stdout.on('data', () => {});
    child.stderr.on('data', (d) => { err += d; if (err.length > 40000) err = err.slice(-40000); });
    child.on('error', (e) => done({ ok: false, error: (e && e.code) || 'SPAWN', stderr: err }));
    child.on('close', (code) => done({ ok: code === 0, code, error: code === 0 ? undefined : 'EXIT', stderr: err }));
  });
}
async function ff(deps, bin, args, o, step, what) {
  const run = (deps && deps.runFfmpeg) || runDefault;
  const r = await run(bin, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], o);
  if (r && r.ok) return r;
  const code = r && r.error === 'TIMEOUT' ? 'FFMPEG_TIMEOUT' : r && r.error === 'CANCELLED' ? 'CANCELLED' : 'FFMPEG_FAILED';
  logOf(deps)({ step, code, what, exit: r && r.code });
  if (code === 'CANCELLED') fail(code, step, 'Stopped.');
  if (code === 'FFMPEG_TIMEOUT') fail(code, step, `ffmpeg took too long ${what} and was stopped.`);
  fail(code, step, `ffmpeg could not ${what}${lastLine(r && r.stderr) ? ` (${lastLine(r.stderr).slice(0, 200)})` : ''}.`, r && r.stderr);
}
const filterCache = new Map();
// Which filters this ffmpeg has (imageio-ffmpeg / minimal builds can lack libass or freetype). Unknown → assume a full build.
async function ffFilters(deps, bin) {
  if (deps && deps.filters) return deps.filters;
  if (filterCache.has(bin)) return filterCache.get(bin);
  const set = await new Promise((resolve) => {
    try {
      childProcess.execFile(bin, ['-hide_banner', '-filters'], { windowsHide: true, timeout: 20000, maxBuffer: 4 * 1024 * 1024 }, (e, so) => {
        const names = new Set();
        for (const line of String(so || '').split('\n')) { const m = line.match(/^\s*[.A-Z|]{2,4}\s+(\w+)\s+\S+->\S+/); if (m) names.add(m[1]); }
        resolve(names.size ? names : null);
      });
    } catch (_) { resolve(null); }
  });
  const has = (n) => (set ? set.has(n) : true);
  const out = { subtitles: has('subtitles'), drawtext: has('drawtext'), zoompan: has('zoompan'), sidechaincompress: has('sidechaincompress'), alimiter: has('alimiter') };
  filterCache.set(bin, out);
  return out;
}

// ------------------------------------------------------------------ probe
function parseProbeText(stderr) {
  const s = String(stderr || '');
  const d = s.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const v = s.match(/Stream[^\n]*Video:\s*([\w-]+)[^\n]*?\b(\d{2,5})x(\d{2,5})\b/);
  const f = s.match(/Video:[^\n]*?(\d+(?:\.\d+)?)\s*fps/);
  const a = s.match(/Stream[^\n]*Audio:\s*([\w-]+)[^\n]*?(\d+)\s*Hz(?:,\s*([\w.]+))?/);
  const chOf = (x) => (!x ? 0 : x === 'mono' ? 1 : x === 'stereo' ? 2 : Number((x.match(/^(\d+)/) || [])[1]) || 0);
  return {
    seconds: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0,
    width: v ? Number(v[2]) : 0, height: v ? Number(v[3]) : 0, fps: f ? Number(f[1]) : 0,
    video: v ? { codec: v[1] } : null,
    audio: a ? { codec: a[1], rate: Number(a[2]), channels: chOf(a[3]) } : null,
  };
}
function parseWav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12; let fmt = null; let data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4); let size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ' && size >= 16) fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), sampleRate: buf.readUInt32LE(body + 4), byteRate: buf.readUInt32LE(body + 8), blockAlign: buf.readUInt16LE(body + 12), bits: buf.readUInt16LE(body + 14) };
    if (id === 'data') { if (size > buf.length - body || size === 0) size = buf.length - body; data = { offset: body, length: size }; break; }
    off = body + size + (size % 2);
  }
  if (!fmt || !data || !fmt.byteRate) return null;
  return Object.assign({}, fmt, { dataOffset: data.offset, dataLength: data.length, seconds: data.length / fmt.byteRate });
}
function wavHeader(fmt, dataLength) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + dataLength, 4); h.write('WAVE', 8, 'ascii'); h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16); h.writeUInt16LE(fmt.format || 1, 20); h.writeUInt16LE(fmt.channels, 22); h.writeUInt32LE(fmt.sampleRate, 24);
  h.writeUInt32LE(fmt.byteRate, 28); h.writeUInt16LE(fmt.blockAlign, 32); h.writeUInt16LE(fmt.bits, 34); h.write('data', 36, 'ascii'); h.writeUInt32LE(dataLength, 40);
  return h;
}
// Several WAVs of the same format → one (long narration is spoken in pieces: the voice shim reads ≤ 4000 characters).
function joinWavs(bufs) {
  const parts = bufs.map(parseWav);
  if (parts.some((p) => !p)) return null;
  const f = parts[0];
  if (parts.some((p) => p.format !== f.format || p.channels !== f.channels || p.sampleRate !== f.sampleRate || p.bits !== f.bits)) return null;
  const datas = bufs.map((b, i) => b.slice(parts[i].dataOffset, parts[i].dataOffset + parts[i].dataLength));
  const len = datas.reduce((n, d) => n + d.length, 0);
  return Buffer.concat([wavHeader(f, len), ...datas]);
}
async function probeMedia(p, o = {}) {
  if (!exists(p)) return { ok: false, code: 'MISSING_FILE', message: 'That file is not there.' };
  const bytes = fs.statSync(p).size;
  let bin = null;
  try { bin = o.ffmpegPath && exists(o.ffmpegPath) ? o.ffmpegPath : findFfmpeg({ roots: o.roots || [] }); } catch (_) { bin = null; }
  if (!bin) {
    let w = null; try { const fd = fs.openSync(p, 'r'); const b = Buffer.alloc(Math.min(bytes, 4096)); fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd); w = parseWav(b); } catch (_) {}
    if (w) { const sec = (bytes - w.dataOffset) / w.byteRate; return { ok: true, seconds: round3(sec), width: 0, height: 0, fps: 0, video: null, audio: { codec: 'pcm', rate: w.sampleRate, channels: w.channels }, bytes }; }
    return { ok: false, code: 'FFMPEG_MISSING', message: 'ffmpeg is needed to read this file but it was not found on this PC.' };
  }
  const run = o.runFfmpeg || runDefault;
  const r = await run(bin, ['-hide_banner', '-nostdin', '-i', p], { timeoutMs: o.timeoutMs || 30000 });
  const info = parseProbeText(r && r.stderr);
  if (!info.video && !info.audio) return { ok: false, code: 'BAD_MEDIA', message: 'That file is not a picture, sound or video ffmpeg can read.' };
  return Object.assign({ ok: true }, info, { seconds: round3(info.seconds), bytes });
}

// ------------------------------------------------------------------ fonts
function fontCandidates(platform) {
  const p = platform || process.platform;
  const win = (process.env.WINDIR || 'C:\\Windows') + '\\Fonts\\';
  if (p === 'win32') return ['arialbd.ttf', 'segoeuib.ttf', 'calibrib.ttf', 'verdanab.ttf', 'arial.ttf'].map((f) => win + f);
  if (p === 'darwin') return ['/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/Library/Fonts/Arial Bold.ttf', '/System/Library/Fonts/Supplemental/Verdana Bold.ttf', '/System/Library/Fonts/Helvetica.ttc'];
  return ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf', '/usr/share/fonts/liberation-sans/LiberationSans-Bold.ttf', '/usr/share/fonts/truetype/freefont/FreeSansBold.ttf',
    '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf', '/usr/share/fonts/noto/NotoSans-Bold.ttf'];
}
function findFont(o = {}) {
  for (const f of [o.fontFile, ...fontCandidates(o.platform)]) if (f && exists(f) && /\.(ttf|otf)$/i.test(f)) return f;
  return null;
}
// The family name inside a .ttf / .otf (the name libass looks the font up by).
function fontFamily(buf) {
  try {
    const n = buf.readUInt16BE(4); let nameOff = -1;
    for (let i = 0; i < n; i++) { const r = 12 + i * 16; if (buf.toString('ascii', r, r + 4) === 'name') { nameOff = buf.readUInt32BE(r + 8); break; } }
    if (nameOff < 0) return '';
    const count = buf.readUInt16BE(nameOff + 2); const strOff = nameOff + buf.readUInt16BE(nameOff + 4);
    let best = '';
    for (let i = 0; i < count; i++) {
      const r = nameOff + 6 + i * 12;
      const plat = buf.readUInt16BE(r); const nameId = buf.readUInt16BE(r + 6); const len = buf.readUInt16BE(r + 8); const off = strOff + buf.readUInt16BE(r + 10);
      if (nameId !== 1) continue;
      if (plat === 3 || plat === 0) { const b = Buffer.from(buf.slice(off, off + len)); b.swap16(); return b.toString('utf16le'); }
      if (plat === 1 && !best) best = buf.toString('latin1', off, off + len);
    }
    return best;
  } catch (_) { return ''; }
}
// Copies the font into <work>/fonts so ffmpeg can be given short relative names (no Windows drive-letter escaping).
function prepareFont(work, o) {
  const src = findFont(o);
  if (!src) return { file: null, family: 'Arial' };
  const dir = path.join(work, 'fonts'); fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(src).toLowerCase();
  const dst = path.join(dir, `font${ext}`);
  try { fs.copyFileSync(src, dst); } catch (_) { return { file: null, family: 'Arial' }; }
  let family = ''; try { family = fontFamily(fs.readFileSync(dst)); } catch (_) {}
  return { file: `fonts/font${ext}`, family: family || 'Arial' };
}

// ------------------------------------------------------------------ text
function cleanText(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
function wrapLines(text, maxChars, maxLines) {
  const words = cleanText(text).split(' ').filter(Boolean);
  const lines = []; let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= maxChars) cur += ' ' + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (maxLines && lines.length > maxLines) { const keep = lines.slice(0, maxLines); keep[maxLines - 1] = keep[maxLines - 1].replace(/[\s.,;:!?-]*$/, '') + '…'; return keep; }
  return lines;
}
// Narration → caption chunks (a few words each), timed by their share of the characters (+ a beat after punctuation).
function captionChunks(text, start, seconds, o = {}) {
  const maxWords = o.maxWords || 6; const maxChars = o.maxChars || 34;
  const words = cleanText(text).split(' ').filter(Boolean);
  const chunks = []; let cur = [];
  const flush = () => { if (cur.length) chunks.push(cur.join(' ')); cur = []; };
  for (const w of words) {
    if (cur.length && (cur.length >= maxWords || (cur.join(' ') + ' ' + w).length > maxChars)) flush();
    cur.push(w);
    if (/[.!?;:]$/.test(w) || (/,$/.test(w) && cur.length >= 3)) flush();
  }
  flush();
  if (!chunks.length || !(seconds > 0)) return [];
  const weight = (c) => c.length + (/[.!?]$/.test(c) ? 6 : /[,;:]$/.test(c) ? 3 : 0) + 2;
  const total = chunks.reduce((n, c) => n + weight(c), 0);
  let t = start;
  return chunks.map((c) => { const d = seconds * weight(c) / total; const out = { text: c, start: round3(t), end: round3(t + d) }; t += d; return out; });
}
// Word timings ({ word, start, end } from a voice engine that gives them) → chunks.
function chunksFromWords(words, offset, o = {}) {
  const maxWords = o.maxWords || 6; const out = []; let cur = [];
  const flush = () => { if (cur.length) out.push({ text: cur.map((w) => w.word).join(' '), start: round3(offset + cur[0].start), end: round3(offset + cur[cur.length - 1].end) }); cur = []; };
  for (const w of words || []) { if (!w || !w.word || !(w.end >= w.start)) continue; cur.push(w); if (cur.length >= maxWords || /[.!?,;:]$/.test(w.word)) flush(); }
  flush();
  return out;
}
const assTime = (t) => { const cs = Math.max(0, Math.round(t * 100)); const h = Math.floor(cs / 360000); const m = Math.floor(cs / 6000) % 60; const s = Math.floor(cs / 100) % 60; return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`; };
const assEscape = (s) => cleanText(s).replace(/\\/g, '\\\\').replace(/[{}]/g, '');
function captionStyle(format, W, H) {
  return format === 'shorts'
    ? { size: Math.round(W * 0.072), marginV: Math.round(H * 0.26), outline: Math.max(3, Math.round(W * 0.006)), maxChars: 18, maxWords: 4 }
    : { size: Math.round(H * 0.054), marginV: Math.round(H * 0.07), outline: Math.max(2, Math.round(H * 0.0035)), maxChars: 40, maxWords: 7 };
}
function buildAss(chunks, o) {
  const st = o.style;
  const head = ['[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${o.width}`, `PlayResY: ${o.height}`, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Cap,${o.family},${st.size},${o.primary || '&H00FFFFFF'},&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,${st.outline},1,2,${Math.round(o.width * 0.06)},${Math.round(o.width * 0.06)},${st.marginV},1`,
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'];
  const ev = chunks.filter((c) => c.end > c.start).map((c) => `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Cap,,0,0,0,,${assEscape(o.upper ? c.text.toUpperCase() : c.text)}`);
  return head.concat(ev).join('\n') + '\n';
}
// drawtext for one block of lines, each line centred; text goes through small files (no escaping trouble).
function drawLines(work, tagName, lines, o) {
  const out = []; const lh = Math.round(o.size * 1.22);
  const top = o.y != null ? o.y : Math.round((o.H - lh * lines.length) / 2);
  lines.forEach((line, i) => {
    const f = `${tagName}_${i}.txt`;
    fs.writeFileSync(path.join(work, f), line, 'utf8');
    const parts = [`textfile=${f}`, 'expansion=none', `fontsize=${o.size}`, `fontcolor=${o.color || 'white'}`, `x=(w-text_w)/2`, `y=${top + i * lh}`];
    if (o.font) parts.splice(1, 0, `fontfile=${o.font}`);
    if (o.border) parts.push(`borderw=${o.border}`, `bordercolor=${o.borderColor || 'black'}`);
    if (o.box) parts.push('box=1', `boxcolor=${o.box}`, `boxborderw=${Math.round(o.size * 0.25)}`);
    if (o.shadow) parts.push(`shadowx=${o.shadow}`, `shadowy=${o.shadow}`, 'shadowcolor=black@0.6');
    if (o.enable) parts.push(`enable='${o.enable}'`);
    out.push(`drawtext=${parts.join(':')}`);
  });
  return out;
}

// ------------------------------------------------------------------ voice
function voiceCode(err) {
  const e = String(err || '');
  if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL', 'TIMEOUT', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'NO_ENDPOINT', 'BAD_ENDPOINT', 'HTTP_404', 'HTTP_405', 'BAD_JSON', 'VOICE_DISABLED'].includes(e)) return 'VOICE_DOWN';
  if (['NO_TTS', 'NO_TTS_MODEL', 'VOICE_NOT_INSTALLED', 'KOKORO_NOT_READY'].includes(e)) return 'VOICE_NOT_SET_UP';
  if (e === 'VOICE_MODEL_DAMAGED') return 'VOICE_MODEL_DAMAGED';
  return 'VOICE_FAILED';
}
const VOICE_WORDS = {
  VOICE_DOWN: 'The voice service is not answering, so the narration could not be read. Start it from the 🔊 Voice settings (or restart AutoInjector) and try again.',
  VOICE_NOT_SET_UP: 'No narration voice is installed yet. Install one: Setup Wizard → Installs → "Voice model".',
  VOICE_MODEL_DAMAGED: 'The narration voice file is damaged. Download it again from the 🔊 Voice settings.',
  VOICE_FAILED: 'The voice service could not read this narration.',
};
// Narration longer than the shim takes in one go is split at sentence ends.
function splitForVoice(text, max = 3500) {
  const t = cleanText(text); if (t.length <= max) return [t];
  const sentences = t.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [t];
  const out = []; let cur = '';
  for (let s of sentences) {
    while (s.length > max) { const cut = s.lastIndexOf(' ', max) > max / 2 ? s.lastIndexOf(' ', max) : max; if (cur) { out.push(cur.trim()); cur = ''; } out.push(s.slice(0, cut).trim()); s = s.slice(cut); }
    if ((cur + s).length > max) { out.push(cur.trim()); cur = ''; }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}
async function makeVoice(scene, opts = {}, deps = {}) {
  const step = 'voice'; const log = logOf(deps); const t0 = Date.now();
  const text = cleanText(scene && scene.narration);
  if (!text) fail('NO_NARRATION', step, 'This scene has no narration to read.');
  const voice = deps.voice;
  if (!voice || typeof voice.synthesize !== 'function') fail('VOICE_MISSING', step, 'The voice part of AutoInjector is not available in this build.');
  const out = opts.out || (opts.dir ? path.join(opts.dir, `voice-${pad3(opts.index || 0)}.wav`) : null);
  if (!out) fail('NEED_DIR', step, 'No folder was given for the narration file.');
  const pieces = splitForVoice(text);
  const bufs = []; let meta = {};
  for (const piece of pieces) {
    checkSignal(opts.signal, step);
    let r;
    try { r = await voice.synthesize(piece, { voice: opts.voice, engine: opts.engine, kokoroVoice: opts.kokoroVoice, device: opts.device, who: opts.who, timeoutMs: opts.timeoutMs }); } catch (e) { r = { ok: false, error: (e && e.code) || 'THREW' }; }
    if (!r || !r.ok) {
      const code = voiceCode(r && r.error);
      log({ step, code, cause: String((r && r.error) || 'NONE').slice(0, 40), ms: Date.now() - t0 });
      fail(code, step, (r && r.message && code !== 'VOICE_FAILED' ? r.message : null) || VOICE_WORDS[code] + (code === 'VOICE_FAILED' && r && r.error ? ` (${String(r.error).slice(0, 60)})` : ''));
    }
    const b = Buffer.from(String(r.audio || ''), 'base64');
    if (!b.length) fail('VOICE_BAD_AUDIO', step, 'The voice service answered with no sound.');
    bufs.push(b); meta = r;
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const isWav = bufs.every((b) => parseWav(b));
  let seconds = 0; let sampleRate = 0; let file = out;
  if (isWav) {
    const joined = bufs.length === 1 ? bufs[0] : joinWavs(bufs);
    if (!joined) fail('VOICE_BAD_AUDIO', step, 'The narration came back in pieces that do not fit together.');
    fs.writeFileSync(file, joined);
    const w = parseWav(joined); seconds = w.seconds; sampleRate = w.sampleRate;
  } else {
    // Not a WAV (some engines answer MP3 / OGG): keep it as it came, read its length with ffmpeg.
    if (bufs.length > 1) fail('VOICE_BAD_AUDIO', step, 'The narration is too long for this voice engine in one piece. Shorten the scene.');
    const ext = /mpeg|mp3/i.test(meta.mime || '') ? '.mp3' : /ogg|opus/i.test(meta.mime || '') ? '.ogg' : '.audio';
    file = out.replace(/\.wav$/i, '') + ext; fs.writeFileSync(file, bufs[0]);
    const p = await probeMedia(file, { ffmpegPath: deps.ffmpegPath, runFfmpeg: deps.runFfmpeg });
    if (!p.ok || !p.audio) fail('VOICE_BAD_AUDIO', step, 'The narration sound could not be read.');
    seconds = p.seconds; sampleRate = p.audio.rate;
  }
  if (!(seconds > 0.05)) fail('VOICE_BAD_AUDIO', step, 'The narration came back silent (no sound in it).');
  log({ step, ok: true, pieces: pieces.length, chars: text.length, seconds: round3(seconds), ms: Date.now() - t0 });
  return { path: file, seconds: round3(seconds), engine: meta.engine || '', voice: meta.voice || opts.voice || '', sampleRate };
}

// ------------------------------------------------------------------ visuals
function sdCode(r) {
  const e = String((r && (r.code || r.error)) || '');
  if (['SD_NOT_CONNECTED', 'NO_ENDPOINT', 'NO_IMAGE_ENGINE', 'ECONNREFUSED', 'IMAGE_DISABLED', 'NOT_WIRED', 'IMAGE_NOT_WIRED', 'BAD_ENDPOINT', 'CHATGPT_NOT_READY'].includes(e)) return 'SD_DOWN';
  if (e === 'BUSY') return 'SD_BUSY';
  return 'VISUAL_FAILED';
}
const SD_WORDS = {
  SD_DOWN: 'Stable Diffusion is not running, so the picture could not be made. Start it in the 🎨 Images tab and try again.',
  SD_BUSY: 'Stable Diffusion is busy with another picture. Try again when it is free.',
  VISUAL_FAILED: 'Stable Diffusion could not make this picture.',
};
const DEFAULT_NEGATIVE = 'text, letters, words, watermark, logo, signature, caption, blurry, lowres, deformed';
async function makePicture(prompt, o, deps, step) {
  // 🧩 the channel's own ComfyUI workflow first (yt-comfy.js); off / failed → the current way below, with a ⚠️ note
  const C = deps && deps.ytComfy;
  if (C && o.channel && typeof C.picture === 'function') {
    let c; try { c = await C.picture(prompt, Object.assign({}, o, { step })); } catch (_) { c = { ok: false, code: 'COMFY_FAILED' }; }
    if (c && c.ok && exists(c.path)) return { path: c.path, seed: c.seed, engine: 'comfy' };
    if (c && c.code === 'CANCELLED') fail('CANCELLED', step, 'Stopped.');
    if (c && c.fallback && Array.isArray(o.warnings)) o.warnings.push({ code: c.code === 'COMFY_DOWN' ? 'COMFY_DOWN' : 'COMFY_FALLBACK', message: c.code === 'COMFY_DOWN' ? 'ComfyUI is not running, so this picture was made the current way.' : 'The ComfyUI workflow failed, so this picture was made the current way.' });
  }
  const img = imagesOf(deps);
  if (!img || typeof img.generate !== 'function') fail('IMAGES_MISSING', step, 'The 🎨 Images part of AutoInjector is not available, so no picture can be made.');
  const params = { prompt, negativePrompt: o.negativePrompt || DEFAULT_NEGATIVE, width: o.width, height: o.height, from: 'youtube' };
  if (o.recipe) params.recipe = o.recipe;
  if (o.characterLock) params.characterLock = o.characterLock;
  if (Number.isInteger(o.seed)) params.seed = o.seed;
  if (o.initImage && exists(o.initImage)) { params.initImage = o.initImage; params.denoise = Number(o.denoise) > 0 ? Number(o.denoise) : 0.6; }
  let r; try { r = await img.generate(params); } catch (_) { r = { ok: false, error: 'THREW' }; }
  const p = r && r.ok && Array.isArray(r.images) && r.images[0] && fileOf(r.images[0]);
  if (!p || !exists(p)) {
    const code = r && r.ok ? 'VISUAL_FAILED' : sdCode(r);
    logOf(deps)({ step, code, cause: String((r && (r.code || r.error)) || 'NO_FILE').slice(0, 40) });
    fail(code, step, (r && r.message && code !== 'VISUAL_FAILED' ? r.message : SD_WORDS[code]) || SD_WORDS.VISUAL_FAILED);
  }
  return { path: p, seed: r.images[0].seed != null ? r.images[0].seed : r.seed };
}
async function videoReady(vid) {
  if (!vid || typeof vid.status !== 'function' || typeof vid.animate !== 'function') return false;
  try { const s = await vid.status(); return !!(s && s.ok !== false && s.backend); } catch (_) { return false; }
}
async function makeVisual(scene, opts = {}, deps = {}) {
  const step = 'visuals'; const log = logOf(deps); const t0 = Date.now();
  const X = opts.channel ? extrasLib() : null; // 🧑 the channel's recurring host takes the scenes it appears in
  if (X) { const v = X.visualFor(scene, opts); if (v) { scene = v.scene; opts = v.opts; } }
  const prompt = cleanText([scene && scene.visual, opts.style].filter(Boolean).join(', '));
  if (!cleanText(scene && scene.visual)) fail('NO_VISUAL_PROMPT', step, 'This scene has no picture description.');
  if (!opts.dir) fail('NEED_DIR', step, 'No folder was given for the scene pictures.');
  const format = formatOf(opts.format);
  const [pw, ph] = FORMATS[format].picture;
  const idx = pad3(opts.index || 0);
  const warnings = [];
  checkSignal(opts.signal, step);
  const pic = await makePicture(prompt, { negativePrompt: opts.negativePrompt, width: opts.width || pw, height: opts.height || ph, recipe: opts.recipe, characterLock: opts.characterLock, seed: opts.seed, initImage: opts.initImage, denoise: opts.denoise,
    channel: opts.channel, dir: opts.dir, index: opts.index, host: !!opts.host, signal: opts.signal, warnings }, deps, step); // (channel … warnings: 🧩 yt-comfy)
  fs.mkdirSync(opts.dir, { recursive: true });
  const picture = path.join(opts.dir, `visual-${idx}${path.extname(pic.path) || '.png'}`);
  if (path.resolve(pic.path) !== path.resolve(picture)) fs.copyFileSync(pic.path, picture);
  const mode = opts.video || 'auto';
  const vid = videoOf(deps);
  if (mode !== 'never' && deps.ytComfy && opts.channel && typeof deps.ytComfy.clip === 'function') { // 🧩 the channel's ComfyUI clip workflow first
    checkSignal(opts.signal, step);
    let c; try { c = await deps.ytComfy.clip(scene, picture, Object.assign({}, opts, { step, seed: pic.seed })); } catch (_) { c = { ok: false, code: 'COMFY_FAILED', fallback: true }; }
    if (c && c.code === 'CANCELLED') fail('CANCELLED', step, 'Stopped.');
    if (c && c.ok && exists(c.path)) {
      const clip = path.join(opts.dir, `clip-${idx}${path.extname(c.path) || '.mp4'}`);
      if (path.resolve(c.path) !== path.resolve(clip)) fs.copyFileSync(c.path, clip);
      log({ step, ok: true, kind: 'clip', host: opts.host ? 1 : undefined, engine: 'comfy', ms: Date.now() - t0 });
      return { kind: 'clip', path: clip, picture, seconds: Number(c.seconds) || 0, engine: 'comfy', seed: pic.seed, host: !!opts.host, warnings };
    }
    if (c && c.fallback) warnings.push({ code: c.code === 'COMFY_DOWN' ? 'COMFY_DOWN' : 'COMFY_FALLBACK', message: 'The ComfyUI clip workflow could not run, so the clip is made the current way.' });
  }
  if (mode !== 'never') {
    const ready = await videoReady(vid);
    if (!ready && mode === 'always') fail('VIDEO_NOT_READY', step, 'The 🎬 Video module is not set up, so no clip can be made. Set it up in the 🎬 Video tab or let pictures move instead.');
    if (ready) {
      checkSignal(opts.signal, step);
      let r; try { r = await vid.animate({ image: picture, prompt: cleanText(scene.motion || scene.visual).slice(0, 1000), seconds: Math.min(5, Math.max(1, Number(opts.clipSeconds) || 4)), purpose: 'clip', from: 'youtube', characterLock: opts.characterLock || undefined }); } catch (_) { r = { ok: false, error: 'THREW' }; }
      const cp = r && r.ok && fileOf(r);
      if (cp && exists(cp)) {
        const clip = path.join(opts.dir, `clip-${idx}${path.extname(cp) || '.mp4'}`);
        if (path.resolve(cp) !== path.resolve(clip)) fs.copyFileSync(cp, clip);
        log({ step, ok: true, kind: 'clip', host: opts.host ? 1 : undefined, engine: String((r && r.engine) || ''), ms: Date.now() - t0 });
        return { kind: 'clip', path: clip, picture, seconds: Number(r.seconds) || 0, engine: (r && r.engine) || 'video', seed: pic.seed, host: !!opts.host, warnings };
      }
      const code = String((r && (r.code || r.error)) || 'VIDEO_FAILED').slice(0, 40);
      if (mode === 'always') { log({ step, code: 'VIDEO_FAILED', cause: code }); fail('VIDEO_FAILED', step, (r && r.message) || 'The 🎬 Video module could not make this clip.'); }
      warnings.push({ code: 'VIDEO_FAILED', message: 'The clip could not be made, so the picture moves with a slow pan / zoom instead.' });
      log({ step, warn: 'VIDEO_FAILED', cause: code });
    }
  }
  log({ step, ok: true, kind: 'picture', host: opts.host ? 1 : undefined, ms: Date.now() - t0 });
  return { kind: 'picture', path: picture, picture, engine: pic.engine || 'sd', seed: pic.seed, host: !!opts.host, warnings };
}

// ------------------------------------------------------------------ assembly
// Ken Burns: the picture is blown up to 2× (cover), zoompan walks over it, one output frame per step.
function kenBurns(motion, W, H, frames, fps) {
  const N = Math.max(1, frames - 1);
  const center = "x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2'";
  const z = { zoomin: `z='1+0.14*on/${N}':${center}`, zoomout: `z='1.14-0.14*on/${N}':${center}`,
    panright: `z='1.12':x='(iw-iw/zoom)*on/${N}':y='(ih-ih/zoom)/2'`, panleft: `z='1.12':x='(iw-iw/zoom)*(1-on/${N})':y='(ih-ih/zoom)/2'` }[motion] || `z='1+0.14*on/${N}':${center}`;
  return `scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=${z}:d=${frames}:s=${W}x${H}:fps=${fps}`;
}
function cover(W, H) { return `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`; }
// Chapters for the description: YouTube wants the first at 0:00, at least 3, each at least 10 s.
function chapterStamp(t) { const s = Math.floor(t); const h = Math.floor(s / 3600); const m = Math.floor(s / 60) % 60; const ss = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`; }
function formatChapters(chapters, total) {
  const list = [];
  for (const c of chapters || []) {
    if (!list.length) { list.push({ start: 0, title: c.title }); continue; }
    const prev = list[list.length - 1];
    if (c.start - prev.start < 10) continue; // too short → folded into the one before
    list.push({ start: c.start, title: c.title });
  }
  while (list.length > 1 && total - list[list.length - 1].start < 10) list.pop();
  if (list.length < 3) return '';
  return list.map((c) => `${chapterStamp(c.start)} ${cleanText(c.title).slice(0, 80)}`).join('\n');
}
function chapterTitle(scene, i) {
  const t = cleanText(scene.chapter || scene.onscreen || '');
  if (t) return t;
  const words = cleanText(scene.narration).split(' ').slice(0, 6).join(' ').replace(/[.,;:!?]+$/, '');
  return words || `Part ${i + 1}`;
}

async function assembleVideoDetailed(episode, opts = {}, deps = {}) {
  const step = 'assemble'; const log = logOf(deps); const t0 = Date.now();
  const ep = episode || {};
  // 🎨 brand kit (font, colours, watermark, intro sting) and 💬 key-moment cards, from the channel's settings
  const X = opts.channel ? extrasLib() : null;
  const plug = X ? X.assemblePlug(ep, opts) : null;
  if (plug) opts = plug.opts;
  const colors = Object.assign({ accent: '0xFFE14D', sub: '0xF2C14E', text: 'white' }, opts.colors || {});
  const scenes = (ep.script && Array.isArray(ep.script.scenes)) ? ep.script.scenes : [];
  if (!scenes.length) fail('NO_SCENES', step, 'The episode has no scenes yet, so there is nothing to put together.');
  const dir = opts.dir || ep.dir;
  if (!dir) fail('NEED_DIR', step, 'No folder was given for the finished video.');
  const bin = ffmpegBin(deps, step);
  const caps = await ffFilters(deps, bin);
  const format = formatOf(opts.format || ep.format || (ep.channel && ep.channel.format));
  const W = even(opts.width || FORMATS[format].width); const H = even(opts.height || FORMATS[format].height);
  const fps = Math.max(10, Math.min(60, Math.round(Number(opts.fps) || 30)));
  const lead = opts.lead != null ? Math.max(0, Number(opts.lead)) : 0.15;
  const tail = opts.tail != null ? Math.max(0, Number(opts.tail)) : 0.45;
  const minScene = opts.minScene != null ? Math.max(0.5, Number(opts.minScene)) : 2;
  const warnings = [];
  const files = ep.files || {};
  const voices = Array.isArray(files.voice) ? files.voice : [];
  const visuals = Array.isArray(files.visuals) ? files.visuals : [];
  const progress = (phase, done, total) => { try { if (opts.onProgress) opts.onProgress({ phase, done, total }); } catch (_) {} };
  const title = cleanText(opts.title || (ep.meta && ep.meta.title) || ep.topic || '');

  // 1. the timeline: each scene lasts as long as its narration (+ a breath), on whole frames
  const plan = [];
  const style = captionStyle(format, W, H);
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i] || {};
    const vFile = fileOf(voices[i]); const vis = visuals[i];
    const visFile = fileOf(vis);
    if (!visFile || !exists(visFile)) fail('MISSING_FILE', step, `Scene ${i + 1} has no picture yet. Make the visuals first.`);
    let voiceSec = 0;
    if (vFile) {
      if (!exists(vFile)) fail('MISSING_FILE', step, `Scene ${i + 1}'s narration file is missing. Make the voice again.`);
      const w = (() => { try { return parseWav(fs.readFileSync(vFile)); } catch (_) { return null; } })();
      voiceSec = w ? w.seconds : (await probeMedia(vFile, { ffmpegPath: bin, runFfmpeg: deps.runFfmpeg })).seconds || 0;
      if (!(voiceSec > 0)) fail('MISSING_FILE', step, `Scene ${i + 1}'s narration file could not be read. Make the voice again.`);
    } else if (cleanText(sc.narration)) fail('MISSING_FILE', step, `Scene ${i + 1} has no narration yet. Make the voice first.`);
    const want = Math.max(minScene, voiceSec ? lead + voiceSec + tail : 0, Number(sc.seconds) || 0);
    const frames = Math.max(1, Math.round(want * fps));
    const kind = (vis && typeof vis === 'object' && vis.kind) || (CLIP_EXT.test(visFile) ? 'clip' : 'picture');
    let chunks = [];
    if (opts.captions !== false && voiceSec) {
      chunks = Array.isArray(sc.words) && sc.words.length ? chunksFromWords(sc.words, lead, style) : captionChunks(sc.narration, lead, voiceSec, style);
    }
    plan.push({ type: 'scene', index: i, scene: sc, voice: vFile || null, voiceSec, visual: visFile, kind, frames, seconds: frames / fps, chunks, motion: MOTIONS[i % MOTIONS.length] });
  }
  const cardOf = (x, def) => {
    if (x === false || x === null) return null;
    const c = x && typeof x === 'object' ? x : (typeof x === 'string' ? { text: x } : def);
    if (!c || !cleanText(c.text)) return null;
    const frames = Math.max(1, Math.round(Math.max(1, Math.min(8, Number(c.seconds) || 2.5)) * fps));
    return { type: 'card', text: cleanText(c.text), subtitle: cleanText(c.subtitle || ''), frames, seconds: frames / fps };
  };
  const intro = cardOf(opts.intro, format === 'long' && title ? { text: title, seconds: 2.5 } : null);
  const outro = cardOf(opts.outro, format === 'long' ? { text: 'Thanks for watching', seconds: 3 } : null);
  const items = [...(intro ? [Object.assign(intro, { role: 'intro' })] : []), ...plan, ...(outro ? [Object.assign(outro, { role: 'outro' })] : [])];
  let t = 0; for (const it of items) { it.start = round3(t); t += it.seconds; }
  const total = round3(t);
  if (FORMATS[format].maxSeconds && total > FORMATS[format].maxSeconds) warnings.push({ code: 'SHORT_TOO_LONG', message: `This Short is ${Math.round(total)} s long; YouTube Shorts here are kept to ${FORMATS[format].maxSeconds} s. Shorten the script.` });
  if (opts.captions !== false && !caps.subtitles && !caps.drawtext) warnings.push({ code: 'NO_CAPTIONS', message: 'This ffmpeg cannot draw text, so the video has no captions. A full ffmpeg build adds them.' });

  // 2. the work folder (short relative names everywhere: ffmpeg runs inside it)
  const work = path.join(dir, opts.workName || '_work');
  fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
  const font = prepareFont(work, { fontFile: opts.fontFile || deps.fontFile });
  if (!font.file) warnings.push({ code: 'NO_FONT', message: 'No bold font was found on this PC, so the default font is used for the text.' });
  const run = { cwd: work, signal: opts.signal };
  const vEnc = ['-c:v', 'libx264', '-preset', opts.preset || 'medium', '-crf', String(opts.crf || 19), '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', String(fps), '-g', String(fps * 2), '-video_track_timescale', String(fps * 1000), '-an'];
  const firstPicture = (plan.find((p) => p.kind === 'picture') || {}).visual || (visuals[0] && typeof visuals[0] === 'object' ? visuals[0].picture : null);

  // 3. one video segment per item (captions + on-screen text burned in), all with the same encoder settings
  const segs = [];
  for (let k = 0; k < items.length; k++) {
    checkSignal(opts.signal, step);
    const it = items[k]; const seg = `seg_${pad3(k)}.mp4`; const tagName = `t${pad3(k)}`;
    const args = []; const vf = [];
    if (it.type === 'card') {
      if (firstPicture && exists(firstPicture)) {
        args.push('-loop', '1', '-framerate', String(fps), '-i', firstPicture);
        vf.push(cover(W, H), 'boxblur=20:2', 'eq=brightness=-0.25:saturation=0.8');
      } else {
        args.push('-f', 'lavfi', '-i', `color=c=0x15171c:s=${W}x${H}:r=${fps}`);
      }
      if (caps.drawtext) {
        const big = format === 'shorts' ? Math.round(W * 0.09) : Math.round(H * 0.09);
        const lines = wrapLines(it.text, format === 'shorts' ? 14 : 28, 3);
        const subLines = it.subtitle ? wrapLines(it.subtitle, format === 'shorts' ? 26 : 48, 2) : [];
        const lh = Math.round(big * 1.22); const sub = Math.round(big * 0.5);
        const blockH = lh * lines.length + (subLines.length ? Math.round(sub * 1.6) + Math.round(sub * 1.22) * subLines.length : 0);
        const y0 = Math.round((H - blockH) / 2);
        vf.push(...drawLines(work, `${tagName}a`, lines, { H, size: big, y: y0, font: font.file, border: Math.max(2, Math.round(big / 18)), shadow: 3 }));
        if (subLines.length) vf.push(...drawLines(work, `${tagName}b`, subLines, { H, size: sub, y: y0 + lh * lines.length + Math.round(sub * 0.6), font: font.file, color: colors.sub, border: 2 }));
      }
      vf.push(`fade=t=in:st=0:d=${Math.min(0.5, it.seconds / 4)}`, `fade=t=out:st=${round3(it.seconds - Math.min(0.5, it.seconds / 4))}:d=${Math.min(0.5, it.seconds / 4)}`);
    } else {
      if (it.kind === 'clip') {
        const p = await probeMedia(it.visual, { ffmpegPath: bin, runFfmpeg: deps.runFfmpeg });
        const clipSec = p.ok && p.seconds > 0 ? p.seconds : 0;
        const stretch = clipSec ? Math.min(1.6, Math.max(1, it.seconds / clipSec)) : 1; // a little slower rather than a jump back
        args.push('-stream_loop', '-1', '-i', it.visual);
        vf.push(`setpts=${round3(stretch)}*PTS`, cover(W, H), `fps=${fps}`);
      } else if (caps.zoompan) {
        args.push('-i', it.visual);
        vf.push(kenBurns(it.motion, W, H, it.frames, fps));
      } else {
        args.push('-loop', '1', '-framerate', String(fps), '-i', it.visual);
        vf.push(cover(W, H));
      }
      vf.push('setsar=1');
      const on = cleanText(it.scene.onscreen);
      if (on && opts.onscreen !== false && caps.drawtext) {
        const size = format === 'shorts' ? Math.round(W * 0.075) : Math.round(H * 0.06);
        vf.push(...drawLines(work, `${tagName}o`, wrapLines(on.toUpperCase(), format === 'shorts' ? 16 : 34, 2), { H, size, y: Math.round(H * (format === 'shorts' ? 0.12 : 0.06)), font: font.file, color: colors.accent, border: Math.max(2, Math.round(size / 14)), box: 'black@0.35' }));
      }
      if (plug && plug.sceneFilters && caps.drawtext) vf.push(...plug.sceneFilters(it, { W, H, format, work, font: font.file, fps, lead, tag: tagName, colors }));
      if (it.chunks.length) {
        if (caps.subtitles) {
          const ass = `${tagName}.ass`;
          fs.writeFileSync(path.join(work, ass), buildAss(it.chunks, { width: W, height: H, family: font.family, style, upper: format === 'shorts', primary: opts.captionColor }), 'utf8');
          vf.push(`subtitles=${ass}${font.file ? ':fontsdir=fonts' : ''}`);
        } else if (caps.drawtext) {
          it.chunks.forEach((c, ci) => {
            const lines = wrapLines(format === 'shorts' ? c.text.toUpperCase() : c.text, style.maxChars, 2);
            const lh = Math.round(style.size * 1.22);
            vf.push(...drawLines(work, `${tagName}c${ci}`, lines, { H, size: style.size, y: H - style.marginV - lh * lines.length, font: font.file, border: style.outline, enable: `between(t,${c.start},${c.end})` }));
          });
        }
      }
    }
    vf.push('format=yuv420p');
    await ff(deps, bin, [...args, '-vf', vf.join(','), '-frames:v', String(it.frames), ...vEnc, seg], Object.assign({ timeoutMs: Math.max(120000, it.seconds * 30000) }, run), step, `make part ${k + 1} of the video`);
    segs.push(seg);
    progress('video', k + 1, items.length + 2);
  }
  fs.writeFileSync(path.join(work, 'segments.txt'), segs.map((s) => `file '${s}'`).join('\n') + '\n', 'utf8');

  // 4. the narration track: each voice at its scene's start (+ lead), silence under the cards
  checkSignal(opts.signal, step);
  const aIn = []; const aF = []; let n = 0;
  items.forEach((it, k) => {
    const D = round3(it.seconds);
    if (it.type === 'scene' && it.voice) {
      const local = `v_${pad3(k)}${path.extname(it.voice) || '.wav'}`;
      fs.copyFileSync(it.voice, path.join(work, local));
      aIn.push('-i', local);
      const ms = Math.round(lead * 1000);
      aF.push(`[${n}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=${ms}|${ms},apad,atrim=0:${D},asetpts=N/SR/TB[a${k}]`);
      n++;
    } else {
      aF.push(`anullsrc=r=48000:cl=stereo,atrim=0:${D},aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=N/SR/TB[a${k}]`);
    }
  });
  aF.push(`${items.map((_, k) => `[a${k}]`).join('')}concat=n=${items.length}:v=0:a=1[out]`);
  await ff(deps, bin, [...aIn, '-filter_complex', aF.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', '48000', 'narration.wav'], Object.assign({ timeoutMs: 300000 }, run), step, 'put the narration together');
  progress('audio', items.length + 1, items.length + 2);

  // 5. join the parts, lay the narration (and the user's music, ducked under the voice) over them
  let music = opts.music ? String(opts.music) : '';
  if (music && !exists(music)) { warnings.push({ code: 'MUSIC_MISSING', message: 'The music file was not found, so the video has no music.' }); music = ''; }
  const out = opts.out || path.join(dir, 'video.mp4');
  const tmpOut = path.join(work, 'final.mp4');
  const mix = ['-f', 'concat', '-safe', '0', '-i', 'segments.txt', '-i', 'narration.wav'];
  let filter; const lim = caps.alimiter ? ',alimiter=limit=0.95' : '';
  if (music) {
    const vol = Math.max(0.02, Math.min(1, Number(opts.musicVolume) || 0.18));
    const fo = Math.min(2.5, total / 4);
    mix.push('-stream_loop', '-1', '-i', path.resolve(music));
    const mus = `[2:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${total},asetpts=N/SR/TB,volume=${vol},afade=t=in:d=1,afade=t=out:st=${round3(total - fo)}:d=${round3(fo)}`;
    if (opts.duck !== false && caps.sidechaincompress) filter = `${mus}[m];[1:a]asplit=2[v][sc];[m][sc]sidechaincompress=threshold=0.02:ratio=12:attack=20:release=400[d];[v][d]amix=inputs=2:duration=first:dropout_transition=0,volume=2${lim}[aout]`;
    else {
      if (opts.duck !== false) warnings.push({ code: 'NO_DUCKING', message: 'This ffmpeg cannot lower the music under the voice, so the music is simply kept quiet.' });
      filter = `${mus},volume=0.6[m];[1:a][m]amix=inputs=2:duration=first:dropout_transition=0,volume=2${lim}[aout]`;
    }
  } else filter = `[1:a]anull${lim}[aout]`;
  await ff(deps, bin, [...mix, '-filter_complex', filter, '-map', '0:v', '-map', '[aout]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', String(total), '-movflags', '+faststart', 'final.mp4'],
    Object.assign({ timeoutMs: Math.max(300000, total * 10000) }, run), step, 'join the video and the sound');

  // 6. check it, move it into place
  const probe = await probeMedia(tmpOut, { ffmpegPath: bin, runFfmpeg: deps.runFfmpeg });
  if (!probe.ok || !probe.video || !probe.audio || probe.width !== W || probe.height !== H || Math.abs(probe.seconds - total) > 0.5) {
    log({ step, code: 'BAD_OUTPUT', w: probe.width || 0, h: probe.height || 0, s: probe.seconds || 0, want: total });
    fail('BAD_OUTPUT', step, 'The finished video came out wrong (size or length). Try again; if it keeps happening, update ffmpeg.');
  }
  // 🎨 the brand kit's last touches (watermark, intro sting) — on the checked file; the sting shifts every time
  let shift = 0; let finalProbe = probe;
  if (plug && plug.finish) {
    const fin = await plug.finish({ file: tmpOut, work, bin, W, H, fps, total, maxSeconds: FORMATS[format].maxSeconds, caps, deps, signal: opts.signal, run: (args, o2, what) => ff(deps, bin, args, Object.assign({ timeoutMs: Math.max(300000, total * 10000) }, run, o2 || {}), step, what) });
    shift = round3((fin && fin.shift) || 0);
    for (const w of (fin && fin.warnings) || []) warnings.push(w);
    if (fin && fin.changed) {
      finalProbe = await probeMedia(tmpOut, { ffmpegPath: bin, runFfmpeg: deps.runFfmpeg });
      if (!finalProbe.ok || !finalProbe.video || !finalProbe.audio || finalProbe.width !== W || finalProbe.height !== H) { log({ step, code: 'BAD_OUTPUT', phase: 'brand' }); fail('BAD_OUTPUT', step, 'The brand kit could not be put on the video (logo or intro sting). Check the files in 📡 Channels → Brand kit.'); }
    }
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  try { fs.renameSync(tmpOut, out); } catch (_) { fs.copyFileSync(tmpOut, out); }
  if (!opts.keepWork) fs.rmSync(work, { recursive: true, force: true });
  progress('done', items.length + 2, items.length + 2);
  const sceneTimes = items.filter((x) => x.type === 'scene').map((x) => ({ index: x.index, start: round3(x.start + shift), seconds: round3(x.seconds) }));
  const chapters = items.filter((x) => x.type === 'scene').map((x, ci) => ({ start: ci === 0 ? x.start : round3(x.start + shift), title: chapterTitle(x.scene, x.index) }));
  const res = { path: out, seconds: round3(total + shift), sting: shift || undefined, cards: plug && plug.count ? plug.count() : undefined, width: W, height: H, fps, format, scenes: sceneTimes, chapters, chaptersText: format === 'long' ? formatChapters(chapters, total) : '', music: !!music, captions: opts.captions !== false && (caps.subtitles || caps.drawtext), warnings, probe: Object.assign({}, finalProbe, { bytes: fs.statSync(out).size }) };
  log({ step, ok: true, format, w: W, h: H, fps, scenes: plan.length, cards: items.length - plan.length, keyCards: res.cards || 0, brand: plug && plug.branded ? 1 : 0, seconds: res.seconds, music: !!music, warnings: warnings.length, ms: Date.now() - t0 });
  return res;
}
async function assembleVideo(episode, opts = {}, deps = {}) { return (await assembleVideoDetailed(episode, opts, deps)).path; }

// ------------------------------------------------------------------ thumbnails
const THUMB_STYLES = [
  { color: '0xFFE14D', pos: 'bottom', border: 10, box: null, shade: true },
  { color: 'white', pos: 'center', border: 6, box: 'black@0.55', shade: false },
  { color: 'white', pos: 'top', border: 8, box: '0xD62828@0.9', shade: true },
];
async function makeThumbnailsDetailed(episode, opts = {}, deps = {}) {
  const step = 'thumbnail'; const log = logOf(deps); const t0 = Date.now();
  const ep = episode || {};
  const X = opts.channel ? extrasLib() : null; // 🎨 brand colours / font / logo · 🧑 the host on the thumbnail
  if (X) opts = X.thumbOpts(ep, opts);
  const dir = opts.dir || ep.dir;
  if (!dir) fail('NEED_DIR', step, 'No folder was given for the thumbnails.');
  const bin = ffmpegBin(deps, step);
  const caps = await ffFilters(deps, bin);
  const count = Math.max(2, Math.min(3, Math.round(Number(opts.count) || 3)));
  const text = cleanText(opts.text || (ep.meta && (ep.meta.thumbnailText || ep.meta.title)) || ep.topic || '');
  const warnings = [];
  if (!text) warnings.push({ code: 'NO_TITLE', message: 'There is no title yet, so the thumbnails have no text.' });
  if (text && !caps.drawtext) warnings.push({ code: 'NO_TEXT', message: 'This ffmpeg cannot draw text, so the thumbnails have no title on them.' });

  // the pictures behind the text: given → new SD pictures → the episode's own scene pictures → a plain colour
  let bgs = (opts.pictures || []).map(fileOf).filter(exists);
  const scenes = (ep.script && ep.script.scenes) || [];
  const img = imagesOf(deps);
  if (bgs.length < count && img && typeof img.generate === 'function' && opts.generate !== false) {
    const prompt = cleanText(opts.prompt || (ep.meta && ep.meta.thumbnailPrompt) || [scenes[0] && scenes[0].visual, opts.style].filter(Boolean).join(', '));
    if (prompt) {
      for (let i = bgs.length; i < count; i++) {
        checkSignal(opts.signal, step);
        try { const p = await makePicture(`${prompt}, striking, high contrast, vivid colours, clear subject`, { width: 1024, height: 576, recipe: opts.recipe, characterLock: opts.characterLock, seed: Number.isInteger(opts.seed) ? opts.seed + i : undefined, initImage: opts.initImage, denoise: opts.denoise,
          channel: opts.channel, dir, index: i, thumbnail: true, signal: opts.signal, warnings }, deps, step); bgs.push(p.path); } // (channel … thumbnail: 🧩 yt-comfy)
        catch (e) { warnings.push({ code: e.code || 'VISUAL_FAILED', message: 'A thumbnail picture could not be made, so the scene pictures are used.' }); break; }
      }
    }
  }
  if (bgs.length < count) {
    const own = ((ep.files && ep.files.visuals) || []).map((v) => (v && typeof v === 'object' ? (v.picture || (CLIP_EXT.test(v.path || '') ? '' : v.path)) : (CLIP_EXT.test(v || '') ? '' : v))).filter(exists);
    for (const p of own) { if (bgs.length >= count) break; if (!bgs.includes(p)) bgs.push(p); }
  }
  fs.mkdirSync(dir, { recursive: true });
  const work = path.join(dir, '_thumbwork'); fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
  const font = prepareFont(work, { fontFile: opts.fontFile || deps.fontFile });
  const paths = [];
  try {
    for (let i = 0; i < count; i++) {
      checkSignal(opts.signal, step);
      const st = Object.assign({}, THUMB_STYLES[i % THUMB_STYLES.length]);
      if (opts.colors && opts.colors.accent) { if (i % 3 === 0) st.color = opts.colors.accent; if (i % 3 === 2) st.box = `${opts.colors.accent}@0.9`; }
      const bg = bgs.length ? bgs[i % bgs.length] : null;
      const args = bg ? ['-i', path.resolve(bg)] : ['-f', 'lavfi', '-i', `color=c=0x1d3557:s=${THUMB.width}x${THUMB.height}`];
      const vf = [cover(THUMB.width, THUMB.height), 'eq=contrast=1.12:saturation=1.25'];
      if (st.shade) vf.push(st.pos === 'top' ? 'drawbox=x=0:y=0:w=iw:h=ih*0.5:color=black@0.35:t=fill' : 'drawbox=x=0:y=ih*0.5:w=iw:h=ih*0.5:color=black@0.4:t=fill');
      if (text && caps.drawtext) {
        const words = text.toUpperCase();
        const lines = wrapLines(words, words.length > 34 ? 18 : 14, 3);
        const longest = Math.max(...lines.map((l) => l.length));
        const size = Math.max(64, Math.min(150, Math.floor(1150 / (Math.max(6, longest) * 0.76)), Math.floor(600 / (lines.length * 1.22))));
        const lh = Math.round(size * 1.22);
        const y = st.pos === 'top' ? 40 : st.pos === 'bottom' ? THUMB.height - 40 - lh * lines.length : Math.round((THUMB.height - lh * lines.length) / 2);
        vf.push(...drawLines(work, `th${i}`, lines, { H: THUMB.height, size, y, font: font.file, color: st.color, border: st.border, box: st.box, shadow: 4 }));
      }
      const name = `thumb-${i + 1}.jpg`;
      let ok = false;
      for (const q of [2, 4, 6, 9, 13]) {
        await ff(deps, bin, [...args, '-vf', vf.join(','), '-frames:v', '1', '-q:v', String(q), name], { cwd: work, timeoutMs: 60000, signal: opts.signal }, step, 'make the thumbnail');
        if (fs.statSync(path.join(work, name)).size < THUMB.maxBytes) { ok = true; break; }
      }
      if (!ok) fail('THUMB_FAILED', step, 'The thumbnail stayed over 2 MB. Try a simpler picture.');
      if (typeof opts.stamp === 'function') { // the brand kit's logo in a corner (kept under 2 MB)
        try { await opts.stamp(path.join(work, name), { bin, work, signal: opts.signal, run: (args, o2, what) => ff(deps, bin, args, Object.assign({ cwd: work, timeoutMs: 60000, signal: opts.signal }, o2 || {}), step, what) }); }
        catch (e) { if (e && e.code === 'CANCELLED') throw e; warnings.push({ code: 'BRAND_LOGO', message: 'The logo could not be put on a thumbnail.' }); }
      }
      const dst = path.join(dir, name);
      fs.copyFileSync(path.join(work, name), dst);
      paths.push(dst);
    }
  } finally { fs.rmSync(work, { recursive: true, force: true }); }

  // pick one: the AI judge when there is one, else the first
  let picked = 0; const scores = paths.map(() => null);
  const judge = typeof deps.judge === 'function' ? deps.judge : (img && typeof img.judge === 'function' ? (p) => img.judge({ path: p }) : null);
  if (judge && opts.judge !== false) {
    for (let i = 0; i < paths.length; i++) {
      checkSignal(opts.signal, step);
      try { const r = await judge(paths[i]); const s = r && r.ok && r.judge ? Number(r.judge.overall) : NaN; if (Number.isFinite(s)) scores[i] = s; } catch (_) {}
    }
    const best = scores.reduce((b, s, i) => (s != null && (b < 0 || s > scores[b]) ? i : b), -1);
    if (best >= 0) picked = best; else warnings.push({ code: 'JUDGE_UNAVAILABLE', message: 'No AI judge could look at the thumbnails, so the first one is used.' });
  }
  const ordered = [paths[picked], ...paths.filter((_, i) => i !== picked)];
  log({ step, ok: true, variants: paths.length, picked: picked + 1, judged: scores.filter((s) => s != null).length, sd: bgs.length, ms: Date.now() - t0 });
  return { paths: ordered, picked: ordered[0], pickedIndex: picked, scores, warnings };
}
async function makeThumbnails(episode, opts = {}, deps = {}) { return (await makeThumbnailsDetailed(episode, opts, deps)).paths; }

module.exports = {
  makeVoice, makeVisual, assembleVideo, assembleVideoDetailed, makeThumbnails, makeThumbnailsDetailed, probeMedia,
  YtMediaError, FORMATS, THUMB,
  // building blocks (tests, the pipeline)
  _internal: { parseWav, joinWavs, wavHeader, splitForVoice, captionChunks, chunksFromWords, buildAss, wrapLines, formatChapters, chapterTitle, kenBurns, fontFamily, findFont, parseProbeText, voiceCode, sdCode, formatOf,
    // for the extras (yt-media-extras.js, yt-brand.js, yt-cards.js, yt-host.js, yt-shorts.js)
    ff, ffmpegBin, ffFilters, makePicture, cover, cleanText, captionStyle, exists, fail, checkSignal, logOf, imagesOf, round3, pad3, CLIP_EXT },
};
