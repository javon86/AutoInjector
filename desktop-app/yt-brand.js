'use strict';
/*
 * yt-brand.js — 🎨 a channel's brand kit, put on every video and thumbnail (yt-media.js calls it through
 * yt-media-extras.js):
 *   logo        a PNG (transparent is best) / JPG the user supplies — a watermark in a corner of the video and on
 *               the thumbnails (size = share of the width, opacity)
 *   font_file   a .ttf / .otf for every text on the video and the thumbnails (captions, cards, titles)
 *   accent/text the brand colours: on-screen text, card colours, thumbnail text / boxes · captions
 *   intro_sting a short video (or a picture, shown for sting_seconds) put in front of every video
 * Only files the user chose; nothing is downloaded. Logs: codes and numbers only.
 */
const fs = require('fs');
const path = require('path');

const CORNERS = Object.freeze(['top-right', 'top-left', 'bottom-right', 'bottom-left']);
const PIC = /\.(png|jpe?g|webp|bmp)$/i;
const VID = /\.(mp4|mov|webm|mkv|m4v|gif)$/i;
const FONT = /\.(ttf|otf)$/i;
const DEFAULT = Object.freeze({ enabled: false, logo: '', corner: 'top-right', size: 0.1, opacity: 0.85, watermark: true, on_thumbnails: true, font_file: '', accent: '#FFE14D', text: '#FFFFFF', intro_sting: '', sting_seconds: 3 });

const str = (v, n) => String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, n);
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } };
function hex(c, d) { const m = String(c || '').trim().match(/^#?([0-9a-f]{6})$/i); return m ? `#${m[1].toUpperCase()}` : d; }

function normBrand(b) {
  const o = b && typeof b === 'object' ? b : {};
  return {
    enabled: o.enabled === true,
    logo: str(o.logo, 1000), corner: CORNERS.includes(o.corner) ? o.corner : DEFAULT.corner,
    size: num(o.size, 0.04, 0.3, DEFAULT.size), opacity: num(o.opacity, 0.1, 1, DEFAULT.opacity),
    watermark: o.watermark !== false, on_thumbnails: o.on_thumbnails !== false,
    font_file: str(o.font_file, 1000),
    accent: hex(o.accent, DEFAULT.accent), text: hex(o.text, DEFAULT.text),
    intro_sting: str(o.intro_sting, 1000), sting_seconds: num(o.sting_seconds, 1, 8, DEFAULT.sting_seconds),
  };
}
const active = (b) => !!(b && b.enabled);
const logoOk = (b) => !!(b && b.logo && exists(b.logo) && PIC.test(b.logo));
const stingOk = (b) => !!(b && b.intro_sting && exists(b.intro_sting) && (PIC.test(b.intro_sting) || VID.test(b.intro_sting)));
const ffColor = (h) => `0x${String(h).replace('#', '')}`;
function assColor(h) { const x = String(h || '#FFFFFF').replace('#', ''); return `&H00${x.slice(4, 6)}${x.slice(2, 4)}${x.slice(0, 2)}`.toUpperCase(); }
function colors(b) { return { accent: ffColor(b.accent), sub: ffColor(b.accent), text: ffColor(b.text) }; }

/** What is wrong with the kit, in plain words (the tab and Alfred show it). */
function check(b) {
  const out = [];
  if (b.logo && !exists(b.logo)) out.push({ code: 'LOGO_MISSING', message: 'The logo file is not there.' });
  else if (b.logo && !PIC.test(b.logo)) out.push({ code: 'LOGO_TYPE', message: 'The logo must be a picture (PNG with a transparent background is best).' });
  if (b.font_file && !exists(b.font_file)) out.push({ code: 'FONT_MISSING', message: 'The font file is not there.' });
  else if (b.font_file && !FONT.test(b.font_file)) out.push({ code: 'FONT_TYPE', message: 'The font must be a .ttf or .otf file.' });
  if (b.intro_sting && !exists(b.intro_sting)) out.push({ code: 'STING_MISSING', message: 'The intro sting file is not there.' });
  else if (b.intro_sting && !stingOk(b)) out.push({ code: 'STING_TYPE', message: 'The intro sting must be a short video or a picture.' });
  if (b.enabled && !b.logo && !b.font_file && !b.intro_sting) out.push({ code: 'EMPTY', message: 'The brand kit is on but has no logo, font or sting yet — only the colours are used.' });
  return out;
}

/** The overlay position for a corner, a margin of 3 % of the frame. */
function cornerXY(corner) {
  const m = 'main_w*0.03';
  return { 'top-left': `${m}:${m}`, 'top-right': `main_w-overlay_w-${m}:${m}`, 'bottom-left': `${m}:main_h-overlay_h-${m}`, 'bottom-right': `main_w-overlay_w-${m}:main_h-overlay_h-${m}` }[corner] || `main_w-overlay_w-${m}:${m}`;
}

/**
 * The last pass on the finished video (yt-media.js runs it on the checked file): the logo watermark over the
 * video, the intro sting in front. ctx: { file, work, W, H, fps, total, deps, run(args, opts, what) }
 * → { changed, shift (seconds the sting adds), warnings }
 */
async function finishVideo(b, ctx) {
  const warnings = [];
  const wantLogo = b.watermark && logoOk(b);
  const wantSting = stingOk(b);
  if (b.logo && b.watermark && !wantLogo) warnings.push({ code: 'BRAND_LOGO', message: 'The logo file is missing, so the video has no watermark.' });
  if (b.intro_sting && !wantSting) warnings.push({ code: 'BRAND_STING', message: 'The intro sting file is missing, so the video starts without it.' });
  if (!wantLogo && !wantSting) return { changed: false, shift: 0, warnings };
  const { W, H, fps } = ctx;
  const M = require('./yt-media');
  const args = ['-i', path.basename(ctx.file)];
  const fc = [];
  let n = 1;
  let mv = '[0:v]';
  if (wantLogo) {
    fs.copyFileSync(b.logo, path.join(ctx.work, `brand-logo${path.extname(b.logo).toLowerCase()}`));
    args.push('-i', `brand-logo${path.extname(b.logo).toLowerCase()}`);
    fc.push(`[${n}:v]format=rgba,scale=${Math.max(16, Math.round(W * b.size))}:-1,colorchannelmixer=aa=${b.opacity}[lg]`, `[0:v][lg]overlay=${cornerXY(b.corner)}:format=auto,format=yuv420p,setsar=1[mv]`);
    mv = '[mv]'; n++;
  }
  let shift = 0;
  if (wantSting) {
    const ext = path.extname(b.intro_sting).toLowerCase();
    const local = `brand-sting${ext}`;
    fs.copyFileSync(b.intro_sting, path.join(ctx.work, local));
    let S = b.sting_seconds; let hasAudio = false; let input = null;
    if (PIC.test(local)) input = ['-loop', '1', '-framerate', String(fps), '-t', String(S), '-i', local];
    else {
      const p = await M.probeMedia(path.join(ctx.work, local), { ffmpegPath: ctx.bin, runFfmpeg: ctx.deps && ctx.deps.runFfmpeg });
      if (!p.ok || !p.video) warnings.push({ code: 'BRAND_STING', message: 'The intro sting could not be read, so the video starts without it.' });
      else { S = Math.min(8, p.seconds > 0.3 ? p.seconds : S); hasAudio = !!p.audio; input = ['-i', local]; }
    }
    if (input && ctx.maxSeconds && ctx.total + S > ctx.maxSeconds) { // a Short stays a Short
      warnings.push({ code: 'BRAND_STING_SKIPPED', message: `The intro sting was left out: with it this Short would be over ${ctx.maxSeconds} s.` });
      input = null;
    }
    if (input) {
      args.push(...input);
      S = Math.round(S * fps) / fps;
      fc.push(`[${n}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,fps=${fps},format=yuv420p,setsar=1,trim=0:${S},setpts=PTS-STARTPTS[sv]`);
      fc.push(hasAudio ? `[${n}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=0:${S},asetpts=N/SR/TB[sa]` : `anullsrc=r=48000:cl=stereo,atrim=0:${S},asetpts=N/SR/TB[sa]`);
      fc.push(`[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[ma]`, `[sv][sa]${mv}[ma]concat=n=2:v=1:a=1[vout][aout]`);
      shift = S; n++;
    }
  }
  if (!shift && !wantLogo) return { changed: false, shift: 0, warnings };
  const maps = shift ? ['-map', '[vout]', '-map', '[aout]'] : ['-map', mv, '-map', '0:a'];
  const out = 'branded.mp4';
  await ctx.run([...args, '-filter_complex', fc.join(';'), ...maps, '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p', '-r', String(fps),
    '-c:a', shift ? 'aac' : 'copy', ...(shift ? ['-b:a', '192k', '-ar', '48000'] : []), '-movflags', '+faststart', out], {}, 'put the brand kit on the video');
  fs.renameSync(path.join(ctx.work, out), ctx.file);
  return { changed: true, shift, warnings, logo: wantLogo };
}

/** The logo in a corner of a thumbnail (a JPEG kept under 2 MB). ctx: { work, run } */
async function stampThumbnail(b, file, ctx) {
  if (!logoOk(b)) return { ok: false };
  const local = `thumb-logo${path.extname(b.logo).toLowerCase()}`;
  fs.copyFileSync(b.logo, path.join(ctx.work, local));
  const tmp = `stamped-${path.basename(file)}`;
  const fc = `[1:v]format=rgba,scale=${Math.round(1280 * Math.max(0.08, b.size))}:-1,colorchannelmixer=aa=${Math.max(0.6, b.opacity)}[lg];[0:v][lg]overlay=${cornerXY(b.corner)}`;
  for (const q of [2, 4, 6, 9, 13]) {
    await ctx.run(['-i', path.basename(file), '-i', local, '-filter_complex', fc, '-frames:v', '1', '-q:v', String(q), tmp], { cwd: ctx.work }, 'put the logo on the thumbnail');
    if (fs.statSync(path.join(ctx.work, tmp)).size < 2 * 1024 * 1024) { fs.renameSync(path.join(ctx.work, tmp), path.join(ctx.work, path.basename(file))); return { ok: true }; }
  }
  return { ok: false };
}

module.exports = { normBrand, check, active, logoOk, stingOk, colors, assColor, ffColor, cornerXY, finishVideo, stampThumbnail, DEFAULT, CORNERS };
