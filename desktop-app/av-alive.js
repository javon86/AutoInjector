'use strict';
/*
 * av-alive.js — ✨ the avatar comes alive (features 18–22 of the 🧑‍🎨 Avatars list). av-main.js installs it when it is
 * in this build (installAlive(ctx)); the tab part is av-alive-ui.js. AVATARS.md ("alive") lists the channels.
 *
 *   18 🗣 A voice          pick one of this PC's voices (piper, or ✨ Kokoro when installed); ▶ hear a line written in the
 *                          avatar's own voice card. The voice follows the avatar: the talking clip speaks with it and a
 *                          📺 channel it hosts gets it as the narration voice when that channel has none (a channel that
 *                          already has a voice changes only when the user ticks it).
 *   19 🎬 Talking clip     the avatar's voice saying a line + one of its pictures brought to life (🎬 Video, av-use
 *                          animate), put together with ffmpeg. Honest: the motion comes from the picture model, it is NOT
 *                          lip-sync (said in the result and the tab). Without 🎬 Video: the still picture with the voice,
 *                          said so. A lip-sync model can be plugged in later through ctx.h.lipSync({ video, audio, out }).
 *   20 🗳 Round Table picks ChatGPT, Claude and Gemini each pick the best picture of a shoot (one contact sheet, attached,
 *                          lettered A, B, C … left to right, top to bottom) or the best of the AIs' pitches (never their
 *                          own); 2+ agree → that one is marked ⭐. Fewer than 2 AIs → nothing is marked (yt-roundtable.js).
 *   21 🃏 Cards            a trading card (750 × 1050) or a profile card (1200 × 630): picture, name, tagline, three
 *                          stats / traits, a quote in their voice; four styles. SVG always; PNG through the app's
 *                          offscreen drawing (render-image.js). The user's own words for the card win; AI fills gaps only.
 *   22 ✍ Short story spark 1–3 avatars → each AI pitches a short story starring them; "Make it in Akọwe" makes a new
 *                          short-story book, puts the avatars in as its cast (av-use toBook: fills only empty fields) and
 *                          starts ⚡ Make a book for me on it (the user's press is the consent for that one run).
 *
 * Saved next to the avatar, never inside avatar.json (the core store owns that file):
 *   <avatars>/<id>/alive.json   { voice, clips[], cards[], picks[], stars{render_id: {at, votes}}, pitch_star }
 *   <avatars>/<id>/alive/       voice samples, clips, cards, contact sheets
 *   <avatars>/.alive/stories.json { sparks[], stories[] }  — the short-story sparks and the collection made in Akọwe
 * Logs: ids, steps, codes, counts — never profile text, a line, a prompt or a path.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const childProcess = require('child_process');

const PANES = ['chatgpt', 'claude', 'gemini'];
const LABEL = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', local: 'Alfred\'s local AI', user: 'You' };
const NEED = 2; // the user's Round Table rule: two agreeing is enough
const CARD_STYLES = Object.freeze({
  classic: { label: 'Classic gold', bg: '#1b1408', panel: '#2b2010', edge: '#d4a640', ink: '#fbefd0', soft: '#d9c79c', accent: '#f2c14e' },
  neon: { label: 'Neon night', bg: '#090a1f', panel: '#141640', edge: '#39e6ff', ink: '#eefaff', soft: '#a6b8ff', accent: '#ff4fd8' },
  parchment: { label: 'Storybook parchment', bg: '#efe2c4', panel: '#f8efd9', edge: '#7a5230', ink: '#2c1b0d', soft: '#6b5138', accent: '#a0422a' },
  minimal: { label: 'Clean white', bg: '#f4f4f6', panel: '#ffffff', edge: '#222222', ink: '#111111', soft: '#555555', accent: '#5b4bd6' },
});
const CARD_KINDS = Object.freeze({ trading: { w: 750, h: 1050, label: 'Trading card' }, profile: { w: 1200, h: 630, label: 'Profile card' } });
const MAX_SHEET = 6;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const rid = (n = 4) => crypto.randomBytes(n).toString('hex');
const nowIso = () => new Date().toISOString();
const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } };
function fileUrl(p) { try { return p ? pathToFileURL(p).href : null; } catch (_) { return null; } }
function err(code, message) { return { ok: false, error: code, message }; }
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${rid(3)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  try { if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`); } catch (_) {}
  fs.renameSync(tmp, file);
}
function readJson(file) {
  for (const f of [file, `${file}.bak`]) { try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); if (isObj(v)) return v; } catch (_) {} }
  return null;
}
function parseJson(text) {
  try { return require('./yt-pipeline').parseJson(text); } catch (_) {}
  const m = /\{[\s\S]*\}/.exec(String(text || ''));
  try { return m ? JSON.parse(m[0]) : null; } catch (_) { return null; }
}
const xml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&apos;' }[c]));

// ------------------------------------------------------------------ the avatar in words (for the AIs only; never logged)
function brief(a, max = 2400) {
  const p = (a && a.profile) || {};
  const id = p.identity || {}, sh = p.sheet || {}, v = p.voice || {};
  const list = (x) => (Array.isArray(x) ? x.filter(Boolean).join('; ') : '');
  const rows = [
    ['Name', id.name || a.name], ['Age', id.age], ['Pronouns', id.pronouns], ['Role', id.role], ['From', id.origin],
    ['Traits', list(p.traits)], ['Background', clip(p.background, 500)], ['Goals', clip(p.goals, 300)],
    ['Wants', sh.wants], ['Needs', sh.needs], ['Fears', sh.fear], ['Under pressure', sh.stress], ['Would never say', sh.never_say],
    ['Speech rhythm', v.rhythm], ['Register', v.register], ['Under fear or anger they speak', v.under_pressure], ['Dodges questions by', v.deflects],
    ['Their words', list(v.vocabulary)], ['Favourite phrases', list(v.phrases)], ['Words they never use', list(v.never_words)], ['Sample lines', list(v.samples)],
  ].filter(([, x]) => x && String(x).trim());
  return clip(rows.map(([k, x]) => `${k}: ${clip(x, 300)}`).join('\n'), max).replace(/ (?=[A-Z][a-z ]+: )/g, '\n');
}

// ------------------------------------------------------------------ ffmpeg
function runFfmpegDefault(bin, args, ms) {
  return new Promise((resolve) => {
    childProcess.execFile(bin, args, { timeout: ms || 300000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (e) => resolve(e ? { ok: false, error: e.killed ? 'TIMEOUT' : 'FFMPEG_FAILED' } : { ok: true }));
  });
}
/** a grid of pictures (each fitted into a square cell), lettered A, B, C … left to right, top to bottom, in the prompt */
function sheetArgs(files, out, cell = 384) {
  const n = files.length;
  const cols = n <= 3 ? n : n === 4 ? 2 : 3;
  const parts = files.map((_, i) => `[${i}:v]scale=${cell}:${cell}:force_original_aspect_ratio=decrease,pad=${cell}:${cell}:(ow-iw)/2:(oh-ih)/2:color=0x202020,setsar=1[v${i}]`);
  const layout = files.map((_, i) => `${(i % cols) * cell}_${Math.floor(i / cols) * cell}`).join('|');
  const filter = `${parts.join(';')};${files.map((_, i) => `[v${i}]`).join('')}xstack=inputs=${n}:layout=${layout}:fill=0x101010[out]`;
  return { args: ['-y', '-hide_banner', '-loglevel', 'error', ...files.flatMap((f) => ['-i', f]), '-filter_complex', filter, '-map', '[out]', '-frames:v', '1', out], cols };
}
function muxArgs({ video, still, audio, out }) {
  const enc = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart'];
  if (still) return ['-y', '-hide_banner', '-loglevel', 'error', '-loop', '1', '-i', still, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-tune', 'stillimage', ...enc, out];
  // the clip loops under the voice when the voice is longer than the clip
  return ['-y', '-hide_banner', '-loglevel', 'error', '-stream_loop', '-1', '-i', video, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', ...enc, out];
}

// ------------------------------------------------------------------ the card (SVG, drawn to PNG by the app)
function wrap(text, perLine, maxLines) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = []; let cur = '';
  for (const w of words) {
    if ((`${cur} ${w}`).trim().length > perLine && cur) { lines.push(cur); cur = w; if (lines.length >= maxLines) break; } else cur = `${cur} ${w}`.trim();
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) lines[maxLines - 1] = clip(`${lines[maxLines - 1]}…`, perLine + 1);
  return lines;
}
function imageMime(p) { return /\.png$/i.test(p) ? 'image/png' : /\.webp$/i.test(p) ? 'image/webp' : 'image/jpeg'; }
/** → the SVG text of a card. data: { name, tagline, stats:[{label, value?}], quote, picture (path|null), kind, style } */
function cardSvg(data, readFile = fs.readFileSync) {
  const kind = CARD_KINDS[data.kind] ? data.kind : 'trading';
  const { w, h } = CARD_KINDS[kind];
  const s = CARD_STYLES[data.style] || CARD_STYLES.classic;
  let pic = '';
  if (data.picture && exists(data.picture)) { try { pic = `data:${imageMime(data.picture)};base64,${readFile(data.picture).toString('base64')}`; } catch (_) { pic = ''; } }
  const font = 'font-family="Georgia, \'Times New Roman\', serif"';
  const sans = 'font-family="Segoe UI, Helvetica, Arial, sans-serif"';
  const stats = (data.stats || []).slice(0, 3);
  const T = (x, y, size, fill, text, extra = '') => `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" ${extra}>${xml(text)}</text>`;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`, `<rect width="${w}" height="${h}" fill="${s.bg}"/>`];
  if (kind === 'trading') {
    out.push(`<rect x="18" y="18" width="${w - 36}" height="${h - 36}" rx="28" fill="${s.panel}" stroke="${s.edge}" stroke-width="8"/>`);
    out.push(T(52, 92, 50, s.ink, clip(data.name, 26), `${font} font-weight="bold"`));
    out.push(`<clipPath id="pic"><rect x="52" y="118" width="${w - 104}" height="520" rx="16"/></clipPath>`);
    out.push(`<rect x="52" y="118" width="${w - 104}" height="520" rx="16" fill="${s.bg}" stroke="${s.edge}" stroke-width="4"/>`);
    if (pic) out.push(`<image href="${pic}" x="52" y="118" width="${w - 104}" height="520" preserveAspectRatio="xMidYMid slice" clip-path="url(#pic)"/>`);
    else out.push(T(w / 2, 390, 90, s.soft, '🧑‍🎨', 'text-anchor="middle"'));
    wrap(data.tagline, 40, 2).forEach((l, i) => out.push(T(52, 686 + i * 34, 28, s.accent, l, `${sans} font-style="italic"`)));
    stats.forEach((st, i) => {
      const y = 770 + i * 62;
      out.push(T(52, y, 28, s.ink, clip(st.label, 22), `${sans} font-weight="bold"`));
      if (Number.isFinite(st.value)) {
        const bw = 300, x0 = w - 52 - bw;
        out.push(`<rect x="${x0}" y="${y - 22}" width="${bw}" height="24" rx="12" fill="${s.bg}" stroke="${s.edge}" stroke-width="2"/>`);
        out.push(`<rect x="${x0}" y="${y - 22}" width="${Math.round((bw * Math.max(0, Math.min(10, st.value))) / 10)}" height="24" rx="12" fill="${s.accent}"/>`);
        out.push(T(x0 - 16, y, 26, s.soft, String(st.value), `${sans} text-anchor="end"`));
      }
    });
    wrap(data.quote ? `“${data.quote}”` : '', 46, 2).forEach((l, i) => out.push(T(w / 2, 968 + i * 32, 25, s.soft, l, `${font} font-style="italic" text-anchor="middle"`)));
  } else {
    out.push(`<rect x="14" y="14" width="${w - 28}" height="${h - 28}" rx="24" fill="${s.panel}" stroke="${s.edge}" stroke-width="6"/>`);
    out.push(`<clipPath id="pic"><circle cx="230" cy="${h / 2}" r="180"/></clipPath>`);
    out.push(`<circle cx="230" cy="${h / 2}" r="186" fill="${s.bg}" stroke="${s.edge}" stroke-width="6"/>`);
    if (pic) out.push(`<image href="${pic}" x="50" y="${h / 2 - 180}" width="360" height="360" preserveAspectRatio="xMidYMid slice" clip-path="url(#pic)"/>`);
    else out.push(T(230, h / 2 + 30, 110, s.soft, '🧑‍🎨', 'text-anchor="middle"'));
    out.push(T(470, 130, 58, s.ink, clip(data.name, 24), `${font} font-weight="bold"`));
    wrap(data.tagline, 44, 2).forEach((l, i) => out.push(T(470, 180 + i * 36, 30, s.accent, l, `${sans} font-style="italic"`)));
    stats.forEach((st, i) => {
      const x = 470 + i * 232;
      out.push(`<rect x="${x}" y="270" width="216" height="110" rx="14" fill="${s.bg}" stroke="${s.edge}" stroke-width="2"/>`);
      out.push(T(x + 108, Number.isFinite(st.value) ? 318 : 334, 24, s.ink, clip(st.label, 16), `${sans} font-weight="bold" text-anchor="middle"`));
      if (Number.isFinite(st.value)) out.push(T(x + 108, 360, 30, s.accent, `${st.value} / 10`, `${sans} text-anchor="middle"`));
    });
    wrap(data.quote ? `“${data.quote}”` : '', 52, 3).forEach((l, i) => out.push(T(470, 452 + i * 38, 28, s.soft, l, `${font} font-style="italic"`)));
  }
  out.push('</svg>');
  return out.join('');
}
function cleanStats(list) {
  return (Array.isArray(list) ? list : []).map((x) => {
    if (typeof x === 'string') return { label: clip(x, 30) };
    if (!isObj(x)) return null;
    const v = Number(x.value);
    return { label: clip(x.label || x.name || '', 30), value: Number.isFinite(v) ? Math.max(1, Math.min(10, Math.round(v))) : undefined };
  }).filter((x) => x && x.label).slice(0, 3);
}

// ================================================================== install
/**
 * installAlive(ctx) — ctx from av-main.js: { ipcMain (records the handler), h (main's helpers: mediaDeps, voiceNames,
 * drawPicture, akoweApi, lipSync?), store, root, log, broadcast, startJob, jobReply, safe, need, decorate, askOne,
 * available, useDeps, use, NO_AVATAR, recordUse }
 */
function installAlive(ctx) {
  const { ipcMain, store, log, startJob, jobReply, safe, need, NO_AVATAR } = ctx;
  const h = ctx.h || {};
  const root = ctx.root;
  const md = () => { try { return typeof h.mediaDeps === 'function' ? h.mediaDeps() || {} : {}; } catch (_) { return {}; } };
  const ffmpegPath = () => { const e = process.env.AUTOINJECTOR_FFMPEG; if (e === 'none') return null; return e || md().ffmpegPath || null; };
  const runFfmpeg = (args, ms) => { const bin = ffmpegPath(); return bin ? (h.runFfmpeg || runFfmpegDefault)(bin, args, ms) : Promise.resolve({ ok: false, error: 'NO_FFMPEG' }); };
  const decorate = (a) => (typeof ctx.decorate === 'function' ? ctx.decorate(a) : a);
  const recordUse = (id, u) => { try { if (typeof ctx.recordUse === 'function') ctx.recordUse(id, u); else store.addUse(id, u); } catch (_) {} };
  const L = (step, extra) => log('av-alive', Object.assign({ step }, extra || {}));

  // ---------------- the sidecar
  const aliveFile = (id) => (store.dir(id) ? path.join(store.dir(id), 'alive.json') : null);
  const aliveDir = (id) => (store.dir(id) ? path.join(store.dir(id), 'alive') : null);
  function readAlive(id) {
    const a = (aliveFile(id) && readJson(aliveFile(id))) || {};
    return {
      voice: isObj(a.voice) ? a.voice : null,
      clips: Array.isArray(a.clips) ? a.clips.slice(-100) : [], cards: Array.isArray(a.cards) ? a.cards.slice(-100) : [],
      picks: Array.isArray(a.picks) ? a.picks.slice(-50) : [], stars: isObj(a.stars) ? a.stars : {}, pitch_star: a.pitch_star || null,
      followed: isObj(a.followed) ? a.followed : {},
    };
  }
  function writeAlive(id, fn) {
    const cur = readAlive(id);
    const next = fn(cur) || cur;
    writeJson(aliveFile(id), next);
    try { ctx.broadcast({ type: 'alive', id }); } catch (_) {}
    return next;
  }
  function aliveView(id) {
    const x = readAlive(id);
    const withUrl = (o, keys) => Object.assign({}, o, ...keys.map((k) => ({ [`${k}_url`]: o[k] && exists(o[k]) ? fileUrl(o[k]) : null })));
    return {
      voice: x.voice ? withUrl(x.voice, ['sample']) : null,
      clips: x.clips.map((c) => withUrl(c, ['path'])).reverse(),
      cards: x.cards.map((c) => withUrl(c, ['png', 'svg'])).reverse(),
      picks: x.picks.slice().reverse(), stars: x.stars, pitch_star: x.pitch_star,
    };
  }
  const storiesFile = () => path.join(root, '.alive', 'stories.json');
  function readStories() { const s = readJson(storiesFile()) || {}; return { sparks: Array.isArray(s.sparks) ? s.sparks.slice(-40) : [], stories: Array.isArray(s.stories) ? s.stories.slice(-200) : [] }; }
  function writeStories(fn) { const s = readStories(); const n = fn(s) || s; writeJson(storiesFile(), n); return n; }

  // ---------------- the AIs: the first that answers, for one short piece of writing
  async function askFirst(prompt, { signal, order } = {}) {
    const list = (order || ['local', 'claude', 'chatgpt', 'gemini']).filter((w) => { try { return ctx.available(w); } catch (_) { return false; } });
    for (const who of list) {
      let r; try { r = await ctx.askOne(who, prompt, signal); } catch (_) { r = null; }
      const j = r && r.ok ? parseJson(r.text) : null;
      if (j && typeof j === 'object') return { ok: true, who, json: j };
      L('ask', { who, outcome: (r && r.error) || 'BAD_ANSWER' });
    }
    return list.length ? err('NO_ANSWER', 'None of the AIs gave a usable answer — try again in a moment.') : err('NO_AI', 'No AI is ready (open ChatGPT, Claude or Gemini, or switch on Alfred\'s local AI).');
  }
  function linePrompt(a, about) {
    return [
      'Write ONE short line of speech for this character, in their own voice (their rhythm, register, words and habits from the voice card).',
      `It is ${about || 'how they would introduce themselves to someone new'}. At most 25 words. No stage directions, no quotation marks, no name tag.`,
      `The character:\n${brief(a)}`,
      'Answer with JSON only: {"line":"the line"}',
    ].join('\n\n');
  }
  async function writeLine(a, o = {}) {
    if (o.line && String(o.line).trim()) return { ok: true, line: clip(o.line, 400), by: 'user' };
    const samples = (a.profile && a.profile.voice && a.profile.voice.samples) || [];
    if (!o.ai && samples.length) return { ok: true, line: clip(samples[0], 400), by: (a.sources && a.sources['voice.samples']) || 'user', from: 'voice card' };
    const r = await askFirst(linePrompt(a, o.about ? clip(o.about, 200) : ''), { signal: o.signal });
    if (!r.ok) return r;
    const line = clip(String(r.json.line || '').replace(/^["“]|["”]$/g, ''), 400);
    return line ? { ok: true, line, by: r.who } : err('NO_LINE', 'The AI did not write a line — try again.');
  }

  // ================================================================ 18 🗳 A voice
  function voiceEnv() {
    const v = md().voice || null;
    let names = [];
    try { names = typeof h.voiceNames === 'function' ? h.voiceNames() || [] : []; } catch (_) { names = []; }
    let cat = null; try { cat = require('./voice-catalog'); } catch (_) { cat = null; }
    const label = (id) => { const x = cat && cat.piperVoice(id); return x ? x.label : id; };
    const settings = (() => { try { return v && typeof v.getSettings === 'function' ? v.getSettings() : {}; } catch (_) { return {}; } })();
    return {
      provider: v, settings,
      piper: names.map((id) => ({ id, label: label(id) })),
      kokoro: cat ? cat.KOKORO.voices.map((x) => ({ id: x.id, label: x.label })) : [],
      recommended: cat ? cat.PIPER_VOICES.filter((x) => !names.includes(x.id)).map((x) => ({ id: x.id, label: x.label })) : [],
    };
  }
  function cleanVoice(p, env) {
    const engine = p.engine === 'kokoro' ? 'kokoro' : 'piper';
    const voice = String(p.voice || '').trim();
    const kokoro = String(p.kokoro_voice || '').trim();
    if (voice && !/^[A-Za-z0-9_.-]{1,80}$/.test(voice)) return err('BAD_VOICE', 'That voice name does not look right.');
    if (kokoro && !/^[a-z]{2}_[a-z0-9]{1,24}$/.test(kokoro)) return err('BAD_VOICE', 'That Kokoro voice name does not look right.');
    if (engine === 'kokoro' && !kokoro) return err('NEED_VOICE', 'Pick a Kokoro voice.');
    if (engine === 'piper' && !voice) return err('NEED_VOICE', env.piper.length ? 'Pick a voice.' : 'No voice is installed yet — 🔊 Better voices (in the 🎤 panel) downloads free ones.');
    return { ok: true, voice: { engine, voice: voice || '', kokoro_voice: kokoro || '' } };
  }
  async function speak(text, choice, out, signal) {
    const env = voiceEnv();
    if (!env.provider || typeof env.provider.synthesize !== 'function') throw Object.assign(new Error('no voice'), { code: 'VOICE_MISSING', say: 'The voice part of AutoInjector is not available in this build.' });
    const c = choice || {};
    const opts = { out, signal, voice: c.voice || undefined };
    if (c.engine === 'kokoro') Object.assign(opts, { engine: 'kokoro', kokoroVoice: c.kokoro_voice, device: env.settings.kokoroDevice === 'gpu' ? 'gpu' : 'cpu' });
    const media = require('./yt-media');
    // yt-media makeVoice: long lines in pieces, one WAV, its length; plain-words errors (VOICE_DOWN, VOICE_NOT_SET_UP …)
    return media.makeVoice({ narration: text }, opts, { voice: env.provider, ffmpegPath: ffmpegPath(), runFfmpeg: h.runFfmpeg ? (b, a, ms) => h.runFfmpeg(b, a, ms) : undefined, log: (d) => L('voice', { code: d && d.code, ok: d && d.ok }) });
  }

  // { id? } → the voices this PC has, the avatar's choice, the channels it hosts
  ipcMain.handle('av:voices', safe((p) => {
    const env = voiceEnv();
    const a = p.id ? need(p) : null;
    if (p.id && !a) return NO_AVATAR;
    const x = a ? readAlive(a.id) : null;
    return {
      ok: true, piper: env.piper, kokoro: env.kokoro, recommended: env.recommended, engine: env.settings.engine || 'piper',
      choice: x && x.voice ? x.voice : null,
      hosts: a ? a.used_in.filter((u) => u.kind === 'youtube').map((u) => ({ channel_id: u.ref, label: u.label })) : [],
      message: env.piper.length ? null : 'No voice is downloaded yet: 🎤 panel → 🔊 Better voices (free, a few minutes).',
    };
  }));
  // { id, engine, voice, kokoro_voice, youtube_apply?: [channel ids the user ticked], preview? }
  ipcMain.handle('av:voice-set', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const env = voiceEnv();
    const c = cleanVoice(p, env); if (!c.ok) return c;
    const hosts = await hostPlan(a, c.voice, Array.isArray(p.youtube_apply) ? p.youtube_apply.map(String) : [], !!p.preview);
    if (p.preview) return { ok: true, preview: true, voice: c.voice, youtube: hosts };
    writeAlive(a.id, (x) => { x.voice = Object.assign({}, x.voice || {}, c.voice, { at: nowIso() }); return x; });
    L('voice-set', { id: a.id, engine: c.voice.engine, channels: hosts.filter((x) => x.action === 'filled' || x.action === 'changed').length });
    const diffs = hosts.filter((x) => x.action === 'diff');
    return { ok: true, voice: c.voice, youtube: hosts, alive: aliveView(a.id),
      message: `Voice saved.${hosts.some((x) => x.action === 'filled' || x.action === 'changed') ? ' The channel it hosts narrates with it now.' : ''}${diffs.length ? ` ${diffs.length} channel${diffs.length === 1 ? ' has' : 's have'} a voice of ${diffs.length === 1 ? 'its' : 'their'} own — tick ${diffs.length === 1 ? 'it' : 'them'} to change.` : ''}` };
  }));
  /** the 📺 channels this avatar hosts: an empty narration voice is filled; another voice changes only when ticked */
  async function hostPlan(a, choice, apply, preview) {
    const out = [];
    const ytDeps = (() => { try { return ctx.useDeps().yt; } catch (_) { return null; } })();
    const hosts = a.used_in.filter((u) => u.kind === 'youtube');
    if (!hosts.length) return out;
    if (!ytDeps || typeof ytDeps.call !== 'function') return hosts.map((u) => ({ channel_id: u.ref, label: u.label, action: 'skipped', why: '📺 YouTube is not running.' }));
    for (const u of hosts) {
      let prof = null; try { prof = await ytDeps.call('yt:profile', { channel_id: u.ref }); } catch (_) { prof = null; }
      if (!prof || prof.ok === false) { out.push({ channel_id: u.ref, label: u.label, action: 'skipped', why: 'That channel could not be read.' }); continue; }
      const cur = String(prof.voice || '');
      const row = { channel_id: u.ref, label: prof.name || u.label, current: cur, wanted: choice.voice };
      if (!choice.voice) { out.push(Object.assign(row, { action: 'skipped', why: 'YouTube narration uses the downloaded voices (piper): pick one of those too.' })); continue; }
      if (cur === choice.voice) { out.push(Object.assign(row, { action: 'same' })); continue; }
      const allowed = !cur || apply.includes(u.ref);
      if (!allowed) { out.push(Object.assign(row, { action: 'diff' })); continue; }
      if (preview) { out.push(Object.assign(row, { action: cur ? 'change' : 'fill' })); continue; }
      let r; try { r = await ytDeps.call('yt:profile-save', { channel_id: u.ref, voice: choice.voice }); } catch (_) { r = null; }
      out.push(Object.assign(row, r && r.ok !== false ? { action: cur ? 'changed' : 'filled' } : { action: 'failed', why: (r && r.message) || 'The channel could not be changed.' }));
    }
    return out;
  }
  // the voice follows the avatar: when it becomes a channel's host, a channel without a narration voice gets it
  let following = Promise.resolve();
  store.subscribe((what, data) => {
    if (what !== 'avatar' || !data || !data.id) return;
    following = following.then(() => followVoice(data.id)).catch(() => {});
  });
  async function followVoice(id) {
    const a = store.get(id); if (!a) return;
    const x = readAlive(id);
    if (!x.voice || !x.voice.voice) return;
    const todo = a.used_in.filter((u) => u.kind === 'youtube' && x.followed[u.ref] !== x.voice.voice);
    if (!todo.length) return;
    const rows = await hostPlan(Object.assign({}, a, { used_in: todo }), x.voice, [], false);
    writeAlive(id, (y) => { for (const r of rows) if (r.action !== 'skipped' && r.action !== 'failed') y.followed[r.channel_id] = x.voice.voice; return y; });
    L('voice-follow', { id, channels: rows.filter((r) => r.action === 'filled').length });
  }
  // { id, line?, about?, ai?, voice?/engine?/kokoro_voice? (try another voice before saving) } → a short sample to hear
  ipcMain.handle('av:voice-sample', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const saved = readAlive(a.id).voice;
    let choice = saved;
    if (p.voice || p.kokoro_voice) { const c = cleanVoice(p, voiceEnv()); if (!c.ok) return c; choice = c.voice; }
    if (!choice) return err('NEED_VOICE', 'Pick a voice for the avatar first.');
    const w = await writeLine(a, { line: p.line, about: p.about, ai: !!p.ai });
    if (!w.ok) return w;
    const out = path.join(aliveDir(a.id), `voice-sample-${Date.now()}.wav`);
    const v = await speak(w.line, choice, out);
    const trying = !!(p.voice || p.kokoro_voice) && !(saved && saved.engine === choice.engine && saved.voice === choice.voice && saved.kokoro_voice === choice.kokoro_voice);
    if (!trying) { // the saved voice: keep this sample with it (the one before is replaced)
      writeAlive(a.id, (x) => { if (x.voice) { if (x.voice.sample && x.voice.sample !== v.path) { try { fs.unlinkSync(x.voice.sample); } catch (_) {} } Object.assign(x.voice, { sample: v.path, sample_line: w.line, sample_by: w.by }); } return x; });
    }
    let audio = null; try { audio = fs.readFileSync(v.path).toString('base64'); } catch (_) { audio = null; }
    L('voice-sample', { id: a.id, seconds: v.seconds, by: w.by === 'user' ? 'user' : 'ai' });
    return { ok: true, line: w.line, by: w.by, by_label: LABEL[w.by] || w.by, path: v.path, url: fileUrl(v.path), audio, mime: 'audio/wav', seconds: v.seconds };
  }));

  // ================================================================ 19 🎬 Talking clip
  // { id, render_id? (else the main face), line?, about?, ai?, prompt? (the motion), still? (skip 🎬 Video), wait? }
  ipcMain.handle('av:talk', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const choice = readAlive(a.id).voice;
    if (!choice) return err('NEED_VOICE', 'Give the avatar a voice first (🗣 A voice).');
    const r = p.render_id ? a.renders.find((x) => x.id === p.render_id) : null;
    if (p.render_id && !r) return err('NO_RENDER', 'That picture is not in the gallery any more.');
    const main = a.look.refs.find((x) => x.main) || a.look.refs[0] || null;
    const pic = r ? r.path : (a.renders.length ? a.renders[a.renders.length - 1].path : main && main.path);
    if (!pic || !exists(pic)) return err('NO_PICTURE', 'The avatar needs a picture first (🖼 Look or 🎬 New picture).');
    if (!ffmpegPath()) return err('NO_FFMPEG', 'Putting the voice and the picture together needs ffmpeg. It comes with 🎬 Video\'s ComfyUI, or install ffmpeg and set it in 🎬 Video.');
    const job = startJob('talk', a.id, async ({ step, signal }) => {
      step('writing the line');
      const w = await writeLine(store.get(a.id), { line: p.line, about: p.about, ai: !!p.ai, signal });
      if (!w.ok) return w;
      const dir = aliveDir(a.id); fs.mkdirSync(dir, { recursive: true });
      const stamp = Date.now();
      step('speaking');
      const voice = await speak(w.line, choice, path.join(dir, `talk-${stamp}.wav`), signal);
      let video = null, motion = 'still', note = '';
      if (!p.still) {
        step('animating');
        const U = ctx.use();
        if (U && typeof U.animate === 'function' && (r || !p.render_id)) {
          const rr = r || a.renders[a.renders.length - 1] || null;
          const an = await U.animate(store.get(a.id), rr ? rr.id : null, { seconds: Math.max(2, Math.min(10, Math.ceil(voice.seconds))), prompt: clip(p.prompt, 600) || 'talking to the camera, small natural head movement, blinking, gentle expression, camera still', signal }, ctx.useDeps());
          if (an && an.ok && an.path && exists(an.path)) { video = an.path; motion = 'picture-model'; } else note = `🎬 Video could not animate the picture (${clip((an && (an.message || an.error)) || 'not set up', 160)}), so this is the still picture with the voice.`;
        } else note = '🎬 Video is not set up, so this is the still picture with the voice.';
      }
      step('mixing');
      const out = path.join(dir, `talk-${stamp}.mp4`);
      const mux = await runFfmpeg(muxArgs({ video, still: video ? null : pic, audio: voice.path, out }), 600000);
      if (!mux.ok || !exists(out)) return err(mux.error === 'NO_FFMPEG' ? 'NO_FFMPEG' : 'MIX_FAILED', 'The voice and the picture could not be put together (ffmpeg).');
      // a lip-sync model, when one is plugged in later: h.lipSync({ video, audio, out }) → { ok, path }
      let lipsync = false;
      if (typeof h.lipSync === 'function') {
        step('lip-sync');
        try { const ls = await h.lipSync({ video: out, audio: voice.path, picture: pic, out: path.join(dir, `talk-${stamp}-lipsync.mp4`) }); if (ls && ls.ok && exists(ls.path)) { lipsync = true; video = ls.path; } } catch (_) { lipsync = false; }
      }
      const clipRow = { id: `c-${rid(4)}`, path: lipsync ? video : out, audio: voice.path, line: w.line, by: w.by, render_id: r ? r.id : null, seconds: voice.seconds, motion, lip_sync: lipsync, voice: choice.engine === 'kokoro' ? choice.kokoro_voice : choice.voice, at: nowIso() };
      writeAlive(a.id, (x) => { x.clips.push(clipRow); return x; });
      recordUse(a.id, { kind: 'video', ref: clipRow.id, label: 'a talking clip' });
      L('talk', { id: a.id, seconds: voice.seconds, motion, lip_sync: lipsync });
      const honest = lipsync ? 'The lips follow the words (lip-sync model).' : motion === 'picture-model' ? 'The motion comes from the picture model — the lips do not follow the words (no lip-sync).' : 'A still picture with the voice.';
      return { ok: true, id: a.id, clip: Object.assign({}, clipRow, { url: fileUrl(clipRow.path) }), alive: aliveView(a.id), message: `Talking clip made. ${honest}${note ? ` ${note}` : ''}` };
    });
    return jobReply(job, p.wait, { message: 'Making the talking clip — it shows up in ✨ Alive.' });
  }));

  // ================================================================ 20 🗳 Round Table picks
  function rt() {
    try {
      const lib = require('./yt-roundtable');
      return { lib, table: lib.createRoundTable({ askOne: ctx.askOne, available: ctx.available, log }) };
    } catch (_) { return null; }
  }
  async function askVote(who, prompt, signal, attach) {
    let r;
    try { r = await ctx.askOne(who, prompt, signal, attach ? { attach } : undefined); } catch (_) { r = null; }
    if (!r || !r.ok) return { ok: false, error: String((r && r.error) || 'NO_ANSWER').slice(0, 40) };
    const j = parseJson(r.text);
    return j && typeof j === 'object' ? { ok: true, json: j } : { ok: false, error: 'BAD_ANSWER' };
  }
  function tally(votes) {
    const t = new Map();
    for (const v of votes) if (v.pick && v.pick !== 'none') t.set(v.pick, (t.get(v.pick) || 0) + 1);
    let best = null;
    for (const [k, n] of t) if (n >= NEED && (!best || n > best.n)) best = { key: k, n };
    return { best, top: Math.max(0, ...t.values()) };
  }
  // { id, what: 'renders' | 'pitches', render_ids?: [2–6], wait? }
  ipcMain.handle('av:picks', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const what = p.what === 'pitches' ? 'pitches' : 'renders';
    const R = rt(); if (!R) return err('NOT_SET_UP', 'The Round Table is not in this build.');
    const up = R.table.voters({ local: what === 'pitches' && !!p.local });
    if (up.length < NEED) return err('TOO_FEW_AIS', `The Round Table needs at least ${NEED} AIs ready (${up.length} ${up.length === 1 ? 'is' : 'are'}): open ChatGPT, Claude or Gemini.`);
    let options = [];
    if (what === 'renders') {
      const ids = Array.isArray(p.render_ids) && p.render_ids.length ? p.render_ids.map(String) : a.renders.slice(-MAX_SHEET).map((x) => x.id);
      options = ids.map((x) => a.renders.find((y) => y.id === x)).filter((x) => x && exists(x.path)).slice(0, MAX_SHEET);
      if (options.length < 2) return err('TOO_FEW', 'Pick at least two pictures of this avatar to choose between.');
      if (!ffmpegPath()) return err('NO_FFMPEG', 'Showing the AIs the pictures side by side needs ffmpeg (it comes with 🎬 Video\'s ComfyUI).');
    } else {
      options = ((a.plan && a.plan.pitches) || []).filter((x) => x && isObj(x.profile) && !x.error);
      if (options.length < 2) return err('TOO_FEW', 'There are fewer than two pitches to choose from — plan with the 3 AIs first.');
    }
    const job = startJob('picks', a.id, async ({ step, signal }) => {
      const letters = options.map((_, i) => String.fromCharCode(65 + i));
      let sheet = null, prompt = null;
      if (what === 'renders') {
        step('making the contact sheet');
        sheet = path.join(aliveDir(a.id), `sheet-${Date.now()}.png`); fs.mkdirSync(path.dirname(sheet), { recursive: true });
        const sa = sheetArgs(options.map((x) => x.path), sheet);
        const mk = await runFfmpeg(sa.args, 120000);
        if (!mk.ok || !exists(sheet)) return err('SHEET_FAILED', 'The pictures could not be put side by side (ffmpeg).');
        const rows = Math.ceil(options.length / sa.cols);
        prompt = [
          `The attached picture is a contact sheet of ${options.length} pictures of the same character, in ${rows} row${rows === 1 ? '' : 's'} of ${sa.cols}. They are lettered left to right, top to bottom: ${letters.join(', ')}.`,
          `The character's face and body that must stay the same:\n${clip((a.profile && a.profile.identity_text) || brief(a, 600), 700)}`,
          'Pick the ONE best picture: the same person as described, a good-looking picture with no broken hands or faces, and the most character. Another AI cannot see your answer.',
          'Answer with JSON only: {"pick":"A" (one letter),"reason":"one short sentence"}',
        ].join('\n\n');
      }
      step('voting');
      const votes = await Promise.all(up.map(async (who) => {
        let opts = options.map((o, i) => ({ o, letter: letters[i] }));
        let pr = prompt;
        if (what === 'pitches') {
          opts = opts.filter((x) => x.o.who !== who); // never its own pitch
          if (!opts.length) return { who, label: LABEL[who], pick: 'none', error: 'NOTHING_TO_PICK' };
          pr = [
            'Several AIs each pitched a full profile for the same character. Pick the best one: vivid, consistent, true to the brief, easy to draw the same way every time. Another AI cannot see your answer.',
            opts.map((x, i) => `${String.fromCharCode(65 + i)}.\n${brief({ profile: x.o.profile, name: '' }, 900)}`).join('\n\n'),
            'Answer with JSON only: {"pick":"A" (one letter) or "none","reason":"one short sentence"}',
          ].join('\n\n');
        }
        const r = await askVote(who, pr, signal, sheet);
        if (!r.ok) return { who, label: LABEL[who], pick: 'none', error: r.error };
        const letter = String(r.json.pick || '').trim().toUpperCase().slice(0, 1);
        const i = letter ? letter.charCodeAt(0) - 65 : -1;
        const hit = opts[i];
        if (!hit) return { who, label: LABEL[who], pick: 'none', reason: clip(r.json.reason, 240) };
        return { who, label: LABEL[who], pick: what === 'pitches' ? hit.o.who : hit.o.id, letter: hit.letter, reason: clip(r.json.reason, 240) };
      }));
      const { best, top } = tally(votes);
      const entry = { id: `k-${rid(3)}`, what, at: nowIso(), options: options.map((o, i) => ({ key: what === 'pitches' ? o.who : o.id, letter: letters[i], label: what === 'pitches' ? `${LABEL[o.who] || o.who}'s pitch` : `Picture ${letters[i]}` })), votes, winner: best ? best.key : null, agreed: !!best, sheet };
      writeAlive(a.id, (x) => {
        x.picks.push(entry);
        if (best && what === 'renders') x.stars[best.key] = { at: entry.at, votes: best.n };
        if (best && what === 'pitches') x.pitch_star = { who: best.key, at: entry.at, votes: best.n };
        return x;
      });
      L('picks', { id: a.id, what, options: options.length, voters: up.length, top, outcome: best ? 'agreed' : 'no-agreement' });
      const winLabel = best ? (what === 'pitches' ? `${LABEL[best.key] || best.key}'s pitch` : `picture ${entry.options.find((o) => o.key === best.key).letter}`) : '';
      return { ok: true, id: a.id, picks: entry, alive: aliveView(a.id), message: best ? `⭐ The Round Table picked ${winLabel} (${best.n} of ${up.length} agree).` : 'The AIs did not agree (no two picked the same one), so nothing is marked ⭐.' };
    });
    return jobReply(job, p.wait, { message: 'The Round Table is voting — the result shows up in ✨ Alive.' });
  }));

  // ================================================================ 21 🃏 Trading card & profile card
  // { id, kind: trading|profile, style, render_id?, tagline?, stats?: [{label, value?}|text], quote?, ai? (fill the gaps) }
  ipcMain.handle('av:card', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const kind = CARD_KINDS[p.kind] ? p.kind : 'trading';
    const style = CARD_STYLES[p.style] ? p.style : 'classic';
    const r = p.render_id ? a.renders.find((x) => x.id === p.render_id) : null;
    if (p.render_id && !r) return err('NO_RENDER', 'That picture is not in the gallery any more.');
    const main = a.look.refs.find((x) => x.main) || a.look.refs[0] || null;
    const starred = Object.keys(readAlive(a.id).stars).map((k) => a.renders.find((x) => x.id === k)).filter(Boolean).pop();
    const pic = r ? r.path : starred ? starred.path : main ? main.path : (a.renders[a.renders.length - 1] || {}).path || null;
    const prof = a.profile || {};
    const user = { tagline: clip(p.tagline, 120), stats: cleanStats(p.stats), quote: clip(p.quote, 200) };
    const filled = { by: {} };
    let tagline = user.tagline, stats = user.stats, quote = user.quote;
    if (tagline) filled.by.tagline = 'user';
    if (stats.length) filled.by.stats = 'user';
    if (quote) filled.by.quote = 'user';
    if (p.ai && (!tagline || stats.length < 3 || !quote)) {
      const ask = await askFirst([
        `Make the text for a ${kind === 'trading' ? 'collectible trading card' : 'profile card'} of this character.`,
        `The character:\n${brief(a)}`,
        'tagline: one short punchy line (at most 10 words). stats: three things that define them, each a 1–3 word label with a score from 1 to 10. quote: one line they would say, in their own voice (at most 20 words).',
        'Answer with JSON only: {"tagline":"…","stats":[{"label":"…","value":7},{"label":"…","value":4},{"label":"…","value":9}],"quote":"…"}',
      ].join('\n\n'));
      if (ask.ok) {
        if (!tagline && ask.json.tagline) { tagline = clip(ask.json.tagline, 120); filled.by.tagline = ask.who; }
        if (stats.length < 3) { const more = cleanStats(ask.json.stats).filter((x) => !stats.some((y) => y.label.toLowerCase() === x.label.toLowerCase())); if (more.length) { stats = stats.concat(more).slice(0, 3); filled.by.stats = stats === user.stats ? 'user' : ask.who; } }
        if (!quote && ask.json.quote) { quote = clip(String(ask.json.quote).replace(/^["“]|["”]$/g, ''), 200); filled.by.quote = ask.who; }
      } else filled.note = ask.message;
    }
    // from the profile when nobody wrote it for the card
    if (!tagline) tagline = clip([prof.identity && prof.identity.role, prof.identity && prof.identity.origin].filter(Boolean).join(' · '), 120);
    if (stats.length < 3) stats = stats.concat((prof.traits || []).filter((t) => !stats.some((s) => s.label.toLowerCase() === String(t).toLowerCase())).map((t) => ({ label: clip(t, 30) }))).slice(0, 3);
    if (!quote) quote = clip(((prof.voice && (prof.voice.samples || [])[0]) || (prof.voice && (prof.voice.phrases || [])[0]) || ''), 200);
    const name = (prof.identity && prof.identity.name) || a.name;
    const svg = cardSvg({ name, tagline, stats, quote, picture: pic, kind, style });
    const dir = aliveDir(a.id); fs.mkdirSync(dir, { recursive: true });
    const stamp = Date.now();
    const svgPath = path.join(dir, `card-${kind}-${stamp}.svg`);
    fs.writeFileSync(svgPath, svg, 'utf8');
    let png = null, note = filled.note || '';
    if (typeof h.drawPicture === 'function') {
      const { w, h: ht } = CARD_KINDS[kind];
      let d; try { d = await h.drawPicture({ svg, width: w, height: ht, format: 'png', background: CARD_STYLES[style].bg, timeoutMs: 30000 }); } catch (_) { d = null; }
      if (d && d.ok && d.imageBase64) { png = path.join(dir, `card-${kind}-${stamp}.png`); fs.writeFileSync(png, Buffer.from(d.imageBase64, 'base64')); } else note = `${note} The PNG could not be drawn (${clip((d && d.message) || 'no drawing here', 120)}); the SVG is saved.`.trim();
    } else note = `${note} Saved as SVG (drawing a PNG is not available here).`.trim();
    const row = { id: `d-${rid(4)}`, kind, style, png, svg: svgPath, render_id: r ? r.id : null, tagline, stats, quote, by: filled.by, at: nowIso() };
    writeAlive(a.id, (x) => { x.cards.push(row); return x; });
    L('card', { id: a.id, kind, style, png: !!png, ai: Object.values(filled.by).some((w) => w !== 'user') });
    return { ok: true, card: Object.assign({}, row, { png_url: fileUrl(png), svg_url: fileUrl(svgPath) }), alive: aliveView(a.id), message: `${CARD_KINDS[kind].label} made${png ? '' : ' (SVG)'}.${note ? ` ${note}` : ''}` };
  }));

  // ================================================================ 22 ✍ Short story spark
  function sparkPrompt(cast) {
    return [
      `Pitch ONE short story (a few thousand words) starring ${cast.length === 1 ? 'this character' : `these ${cast.length} characters`}. Use who they are — what they want, fear and hide, and how they speak — so the story could only be theirs.`,
      cast.map((a, i) => `Character ${i + 1}:\n${brief(a, 1400)}`).join('\n\n'),
      'Answer with JSON only: {"title":"…","logline":"one sentence","idea":"the story in at most 120 words: the situation, the turn, the ending","genre":"…","tone":"…"}',
    ].join('\n\n');
  }
  // { ids: [1–3 avatar ids], ais?: [chatgpt, claude, gemini, local], wait? } → each AI pitches a story
  ipcMain.handle('av:story-spark', safe(async (p) => {
    const ids = [...new Set((Array.isArray(p.ids) ? p.ids : p.id ? [p.id] : []).map(String))];
    if (!ids.length || ids.length > 3) return err('PICK_CAST', 'Pick one to three avatars for the story.');
    const cast = ids.map((x) => store.get(x));
    if (cast.some((x) => !x)) return NO_AVATAR;
    const ais = (Array.isArray(p.ais) && p.ais.length ? p.ais.map(String) : PANES.concat('local')).filter((w) => (PANES.includes(w) || w === 'local'));
    const up = ais.filter((w) => { try { return ctx.available(w); } catch (_) { return false; } });
    if (!up.length) return err('NO_AI', 'No AI is ready (open ChatGPT, Claude or Gemini, or switch on Alfred\'s local AI).');
    const job = startJob('spark', ids[0], async ({ step, signal }) => {
      step('pitching stories');
      const prompt = sparkPrompt(cast);
      const raw = await Promise.all(up.map(async (who) => {
        let r; try { r = await ctx.askOne(who, prompt, signal); } catch (_) { r = null; }
        const j = r && r.ok ? parseJson(r.text) : null;
        if (!j || !j.title || !(j.idea || j.logline)) return { who, label: LABEL[who], error: (r && !r.ok && r.error) || 'BAD_ANSWER' };
        return { who, label: LABEL[who], title: clip(j.title, 120), logline: clip(j.logline, 300), idea: clip(j.idea || j.logline, 1200), genre: clip(j.genre, 80), tone: clip(j.tone, 120) };
      }));
      const pitches = raw.filter((x) => x.title);
      if (!pitches.length) return err('NO_PITCH', 'None of the AIs pitched a story — try again in a moment.');
      const spark = { id: `s-${rid(4)}`, at: nowIso(), cast: cast.map((a) => ({ id: a.id, name: a.name })), pitches, failed: raw.filter((x) => !x.title).map((x) => ({ who: x.who, error: x.error })) };
      writeStories((s) => { s.sparks.push(spark); return s; });
      L('spark', { avatars: ids.length, pitches: pitches.length, failed: spark.failed.length });
      return { ok: true, id: ids[0], spark, message: `${pitches.length} story idea${pitches.length === 1 ? '' : 's'} — pick one and press 📖 Make it in Akọwe.` };
    });
    return jobReply(job, p.wait, { message: 'The AIs are pitching story ideas — they show up in ✨ Alive.' });
  }));
  // { spark_id, pitch: index | {title, idea, …} (the user may edit it), start?: true (⚡ start writing; default true) }
  ipcMain.handle('av:story-make', safe(async (p) => {
    const s = readStories();
    const spark = s.sparks.find((x) => x.id === p.spark_id);
    if (!spark) return err('NO_SPARK', 'That story idea is not there any more — spark again.');
    const base = Number.isInteger(p.pitch) ? spark.pitches[p.pitch] : isObj(p.pitch) ? p.pitch : spark.pitches[0];
    if (!base) return err('NO_PITCH', 'Pick one of the story ideas.');
    const pitch = { title: clip(base.title, 200), idea: clip(base.idea || base.logline, 3800), genre: clip(base.genre, 120), tone: clip(base.tone, 200) };
    if (!pitch.title || !pitch.idea) return err('EMPTY', 'The story needs a title and an idea.');
    if (typeof h.akoweApi !== 'function') return err('NO_AKOWE', 'Akọwe is not part of this AutoInjector.');
    const U = ctx.use();
    if (!U || typeof U.toBook !== 'function') return err('NOT_SET_UP', 'Putting avatars into books is not set up in this build.');
    const cast = spark.cast.map((c) => store.get(c.id)).filter(Boolean);
    if (!cast.length) return err('NO_AVATAR', 'The avatars of this story are gone.');
    // 1. a new short-story book
    const prof = { title: pitch.title, idea: pitch.idea, length: 'short_story' };
    if (pitch.genre) prof.genre = pitch.genre;
    if (pitch.tone) prof.tone = pitch.tone;
    const made = await h.akoweApi('POST', '/api/projects', { name: pitch.title, profile: prof });
    const pid = made && made.json && (made.json.project_id || made.json.id);
    if (!made || made.status < 200 || made.status >= 300 || !pid) {
      L('story-make', { step: 'book', outcome: made && made.status ? `HTTP_${made.status}` : (made && made.error) || 'NO_AKOWE' });
      return err('AKOWE_DOWN', made && made.status ? 'Akọwe would not make the book.' : 'Akọwe is not running — start it from the 📖 Akọwe tab and try again.');
    }
    // 2. the cast (av-use toBook: fills only empty fields of a new book, so nothing of the author's is touched)
    const castOut = [];
    for (const a of cast) {
      let r; try { r = await U.toBook(a, { pid, branch: 'main', akoweApi: h.akoweApi }, ctx.useDeps()); } catch (e) { r = { ok: false, error: (e && e.code) || 'ERROR', message: e && e.message }; }
      castOut.push({ id: a.id, name: a.name, ok: !!(r && r.ok), rid: r && r.rid, message: r && !r.ok ? clip(r.message || r.error, 160) : undefined });
      if (r && r.ok) recordUse(a.id, { kind: 'book', ref: `${pid}${r.rid ? `/${r.rid}` : ''}`, label: `${pitch.title} (short story)` });
    }
    // 3. ⚡ Make a book for me on it (pressing "Make it in Akọwe" is the consent for this one run)
    let run = null, runNote = '';
    if (p.start !== false) {
      const rr = await h.akoweApi('POST', '/api/autobook', { author_confirms: true, continue_project: pid, length: 'short_story' }, 30000);
      if (rr && rr.status >= 200 && rr.status < 300) run = (rr.json && (rr.json.id || rr.json.run_id)) || true;
      else runNote = rr && rr.status === 409 ? ' Another book is being written right now, so press ⚡ Make a book for me in Akọwe when it is done.' : ' Writing did not start by itself — open the book in Akọwe and press ⚡ Make a book for me.';
    }
    const story = { id: `b-${rid(4)}`, pid, title: pitch.title, idea: pitch.idea, genre: pitch.genre, from_spark: spark.id, cast: castOut.map((c) => ({ id: c.id, name: c.name, in_book: c.ok })), run: run ? String(run) : null, at: nowIso() };
    writeStories((x) => { x.stories.push(story); return x; });
    L('story-make', { avatars: cast.length, in_book: castOut.filter((c) => c.ok).length, run: !!run });
    const missed = castOut.filter((c) => !c.ok);
    return { ok: true, story, cast: castOut, run_started: !!run,
      message: `📖 "${pitch.title}" is a new short story in Akọwe with ${castOut.filter((c) => c.ok).length} of ${castOut.length} avatar${castOut.length === 1 ? '' : 's'} as the cast.${run ? ' ⚡ Writing has started.' : runNote}${missed.length ? ` Not added: ${missed.map((c) => c.name).join(', ')}.` : ''}` };
  }));

  // ================================================================ look-up: everything alive for one avatar, or the stories
  // { id? } → { alive, sparks (with this avatar), stories } · {} → { sparks, stories } (the short-story collection)
  ipcMain.handle('av:alive', safe((p) => {
    const s = readStories();
    if (!p.id) return { ok: true, sparks: s.sparks.slice().reverse(), stories: s.stories.slice().reverse(), styles: Object.entries(CARD_STYLES).map(([k, v]) => ({ id: k, label: v.label })), kinds: Object.entries(CARD_KINDS).map(([k, v]) => ({ id: k, label: v.label })) };
    const a = need(p); if (!a) return NO_AVATAR;
    const mine = (x) => (x.cast || []).some((c) => c.id === a.id);
    return { ok: true, id: a.id, alive: aliveView(a.id), sparks: s.sparks.filter(mine).reverse(), stories: s.stories.filter(mine).reverse(),
      styles: Object.entries(CARD_STYLES).map(([k, v]) => ({ id: k, label: v.label })), kinds: Object.entries(CARD_KINDS).map(([k, v]) => ({ id: k, label: v.label })) };
  }));

  L('install', { ffmpeg: !!ffmpegPath(), draw: typeof h.drawPicture === 'function' });
  return { readAlive, aliveView, readStories, followVoice };
}

module.exports = { installAlive, cardSvg, sheetArgs, muxArgs, brief, cleanStats, CARD_STYLES, CARD_KINDS };
