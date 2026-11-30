'use strict';
/*
 * yt-host.js — 🧑 a channel's recurring AI host: the same presenter in every episode.
 *   Consistency comes from what Stable Diffusion already has: a 🎨 character lock (LoRA + trigger words + seed +
 *   prompt, saved in the 🎨 Images library), ONE fixed seed per channel, the same look text, and — once the user
 *   picks a test picture — that picture as the starting image (img2img) of every host picture.
 *   Scenes the host appears in (intro / outro, every Nth, or all) are made as host pictures; with the 🎬 Video module
 *   set up they are animated (the host talks / gestures), else they stay still pictures that pan and zoom.
 * No face of a real person: the look is a made-up character the user describes. Logs: codes and numbers only.
 * The reference picture: channel.host.reference = <channel>/host/reference.<ext> (🧑 "Use this face" or the 🪪 profile's ⭐
 * main picture, yt-profile.js — both write that same file and path; other parts, e.g. ComfyUI workflows, read it there).
 * The host's name and look are edited in the 🪪 profile page; this file reads them from channel.host as always.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const APPEARS = Object.freeze(['intro_outro', 'intro', 'every_n', 'all']);
const DEFAULT = Object.freeze({ enabled: false, name: '', look: '', character_lock: '', seed: -1, reference: '', appears: 'intro_outro', every_n: 3, animate: true, in_thumbnail: true });
const str = (v, n) => String(v == null ? '' : v).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } };

function normHost(h) {
  const o = h && typeof h === 'object' ? h : {};
  const seed = Number(o.seed);
  return {
    enabled: o.enabled === true, name: str(o.name, 60), look: str(o.look, 600), character_lock: str(o.character_lock, 120),
    seed: Number.isInteger(seed) && seed >= 0 && seed < 2 ** 31 ? seed : -1, reference: str(o.reference, 1000),
    appears: APPEARS.includes(o.appears) ? o.appears : DEFAULT.appears, every_n: Math.max(2, Math.min(10, Math.round(Number(o.every_n) || DEFAULT.every_n))),
    animate: o.animate !== false, in_thumbnail: o.in_thumbnail !== false,
  };
}
const usable = (h) => !!(h && h.enabled && (h.look || h.character_lock));
/** One seed per channel (the user's, or one made from the channel id — the same every time). */
function seedOf(h, channelId) { return h && h.seed >= 0 ? h.seed : crypto.createHash('sha256').update(`host:${channelId || ''}`).digest().readUInt32BE(0) % 2147483647; }
/** Does the host appear in scene `index` of `count`? (a scene can say so itself: scene.host true / false) */
function inScene(h, index, count, scene) {
  if (!usable(h)) return false;
  if (scene && typeof scene.host === 'boolean') return scene.host;
  const last = Math.max(0, (count || 1) - 1);
  if (h.appears === 'all') return true;
  if (h.appears === 'intro') return index === 0;
  if (h.appears === 'every_n') return index === 0 || index === last || index % h.every_n === 0;
  return index === 0 || (count > 2 && index === last);
}
function who(h) { return `${h.look ? `${h.look}, ` : ''}the channel's presenter${h.name ? ` (${h.name})` : ''}`; }
function check(h) {
  const out = [];
  if (h.enabled && !h.look && !h.character_lock) out.push({ code: 'NO_LOOK', message: 'Describe the host (or pick a 🎨 character lock) — without it there is no host.' });
  if (h.enabled && !h.character_lock) out.push({ code: 'NO_LOCK', message: 'Without a 🎨 character lock the face can drift between episodes; make one in 🎨 Images → Library, or pick a test picture as the reference.' });
  if (h.reference && !exists(h.reference)) out.push({ code: 'REFERENCE_MISSING', message: 'The reference picture is not there any more.' });
  return out;
}

/** yt-media makeVisual: a host scene → { scene, opts } with the host's look / lock / seed / reference; else null. */
function visualFor(h, scene, opts, channelId) {
  const host = normHost(h);
  if (!inScene(host, Number(opts.index) || 0, Number(opts.count) || 1, scene)) return null;
  const s = Object.assign({}, scene, {
    visual: `${who(host)}, speaking to the camera, waist-up, ${String((scene && scene.visual) || '').slice(0, 900)}`,
    motion: 'the presenter talks to the camera with small natural head and hand movements, steady camera',
  });
  const o = Object.assign({}, opts, { characterLock: host.character_lock || opts.characterLock, seed: seedOf(host, channelId), host: true });
  if (host.reference && exists(host.reference)) { o.initImage = host.reference; o.denoise = 0.62; }
  if (host.animate && o.video === 'never') o.video = 'auto'; // animated when 🎬 Video is set up, a still picture when not
  if (!host.animate) o.video = 'never';
  return { scene: s, opts: o };
}

/** yt-media thumbnails: the host on the thumbnail (expressive, on one side) when the channel wants it. */
function thumbFor(h, ep, opts, channelId) {
  const host = normHost(h);
  if (!usable(host) || !host.in_thumbnail || opts.pictures && opts.pictures.length) return null;
  const sc = (ep && ep.script && ep.script.scenes && ep.script.scenes[0]) || {};
  const out = { prompt: `${who(host)} with an expressive surprised face on the left side of the frame, ${String(sc.visual || ep.topic || '').slice(0, 600)}`, characterLock: host.character_lock || opts.characterLock, seed: seedOf(host, channelId) };
  if (host.reference && exists(host.reference)) { out.initImage = host.reference; out.denoise = 0.7; }
  return out;
}

/** Two test pictures of the host in two different settings (same lock, same seed) — to see the face holds. */
async function testHost(h, o, deps) {
  const host = normHost(Object.assign({}, h, { enabled: true }));
  if (!usable(host)) return { ok: false, error: 'NO_LOOK', message: 'Describe the host (or pick a 🎨 character lock) first.' };
  const M = require('./yt-media');
  fs.mkdirSync(o.dir, { recursive: true });
  const seed = seedOf(host, o.channelId);
  const [w, hgt] = (M.FORMATS[o.format === 'long' ? 'long' : 'shorts'] || M.FORMATS.shorts).picture;
  const settings = ['in a bright studio, plain background', 'outdoors in soft daylight'];
  const paths = [];
  for (let i = 0; i < settings.length; i++) {
    const params = { width: w, height: hgt, characterLock: host.character_lock || undefined, seed };
    if (host.reference && exists(host.reference)) { params.initImage = host.reference; params.denoise = 0.62; }
    let r;
    try { r = await M._internal.makePicture(`${who(host)}, looking at the camera, ${settings[i]}${o.style ? `, ${o.style}` : ''}`, params, deps, 'host'); }
    catch (e) { return { ok: false, error: e.code || 'VISUAL_FAILED', message: e.message || 'The test picture could not be made.' }; }
    const dst = path.join(o.dir, `test-${i + 1}${path.extname(r.path) || '.png'}`);
    fs.copyFileSync(r.path, dst); paths.push(dst);
  }
  return { ok: true, paths, seed, message: 'Two test pictures of the host (same lock and seed, two settings). Keep the one you like as the reference so every episode starts from that face.' };
}

module.exports = { normHost, inScene, seedOf, visualFor, thumbFor, testHost, check, usable, APPEARS, DEFAULT };
