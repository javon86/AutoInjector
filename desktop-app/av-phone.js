'use strict';
/*
 * av-phone.js — 📱🧑‍🎨 the avatars from the phone app (the PC side; the phone's own screen is phone-av.js, the server
 * routes are in phone-server.js, the wiring in phone-main.js). Like yt-phone.js for 📺.
 *
 *   GET  /api/av                 the avatars (name, role, the main face as a thumbnail, how many pictures)
 *   GET  /api/av/avatar/<id>     one avatar: who they are, the face references, the gallery (newest first) with the
 *                                same-person score of each picture, the saved outfits / poses / places
 *   POST /api/av/render          { id, outfit?, pose?, place?, expression?, camera? } → a new picture (a job)
 *   GET  /api/av/job/<job id>    how that picture is going (then the phone opens the avatar again)
 *   GET  /avmedia/<id>/<ref|render>/<n>?e=&s=   a picture, by a short-lived signed link (an <img> cannot send the key);
 *                                only files the avatar itself lists are ever served.
 *
 * Everything goes through `call(channel, payload)` — the very av:* IPC handlers of the 🧑‍🎨 tab — so the phone does
 * exactly what the tab does. Logs: ids, steps, codes — never a name, a profile text or a prompt.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LINK_MS = 6 * 3600 * 1000;
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const EXPRESSIONS = ['', 'smiling', 'laughing', 'serious', 'thoughtful', 'surprised', 'angry', 'sad', 'calm'];
const CAMERAS = ['', 'close-up', 'portrait', 'waist-up', 'full body', 'from the side', 'from below', 'from above'];
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function sign(key, id, kind, n, exp) { return crypto.createHmac('sha256', `av-media:${key}`).update(`${id}|${kind}|${n}|${exp}`).digest('hex').slice(0, 32); }
function sameHex(a, b) { const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || '')); return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y); }

function createAvPhone(deps) {
  const d = deps || {};
  const log = d.log || (() => {});
  const now = d.now || (() => Date.now());
  const has = (ch) => { try { return !!(d.has && d.has(ch)); } catch (_) { return false; } };
  async function call(ch, payload) {
    if (!has(ch)) return { ok: false, error: 'NO_AVATARS', words: 'Avatars aren\'t set up on this PC.' };
    try { const r = await d.call(ch, payload || {}); return r && typeof r === 'object' ? r : { ok: false, error: 'NO_ANSWER' }; } catch (_) { return { ok: false, error: 'PC_ERROR', words: 'The PC hit a problem doing that.' }; }
  }
  const words = (r, dflt) => clip((r && (r.words || r.message)) || dflt, 300);

  function mediaUrl(id, kind, n) {
    const exp = now() + LINK_MS;
    return `/avmedia/${encodeURIComponent(id)}/${kind}/${encodeURIComponent(n)}?e=${exp}&s=${sign(d.key(), id, kind, n, exp)}`;
  }
  const refsOf = (a) => (a && a.look && Array.isArray(a.look.refs) ? a.look.refs : []).filter((r) => r && r.path);
  const mainIndex = (a) => { const refs = refsOf(a); const i = refs.findIndex((r) => r.main); return refs.length ? (i >= 0 ? i : 0) : -1; };
  const nameOf = (a) => clip((a && ((a.profile && a.profile.identity && a.profile.identity.name) || a.name)) || 'Avatar', 80);
  const pct = (s) => (typeof s === 'number' && isFinite(s) ? Math.round(Math.max(0, Math.min(1, s)) * 100) : null);

  function tile(a) {
    const i = mainIndex(a);
    return {
      id: String(a.id), name: nameOf(a), role: clip((a.profile && a.profile.identity && a.profile.identity.role) || a.role, 120),
      thumb: i >= 0 ? mediaUrl(String(a.id), 'ref', String(i)) : null,
      pictures: Array.isArray(a.renders) ? a.renders.length : Number(a.renders) || 0, // av:list gives a count
    };
  }

  /** GET /api/av */
  async function view() {
    if (!has('av:list')) return { ok: true, available: false, words: 'Avatars aren\'t set up on this PC.' };
    const r = await call('av:list', {});
    if (!r || r.ok === false) return { ok: false, error: (r && r.error) || 'FAILED', words: words(r, 'The avatars could not be read.') };
    const list = (Array.isArray(r.avatars) ? r.avatars : []).filter((a) => isObj(a) && ID_RE.test(String(a.id || '')));
    // av:list gives summaries (no face references): read each avatar for its main face
    const full = await Promise.all(list.slice(0, 100).map(async (a) => (isObj(a.look) ? a : (await getAvatar(String(a.id))) || a)));
    const tiles = full.map(tile);
    if (has('av:library')) { // ⭐ favourites first (av-keep.js); without it, the list as it was
      const lib = await call('av:library', { sort: 'favorites' });
      if (lib && lib.ok && Array.isArray(lib.avatars)) {
        const fav = new Set(lib.avatars.filter((x) => x && x.favorite).map((x) => String(x.id)));
        for (const t of tiles) t.favorite = fav.has(t.id);
        tiles.sort((x, y) => (y.favorite ? 1 : 0) - (x.favorite ? 1 : 0));
      }
    }
    return { ok: true, available: true, avatars: tiles, can_render: has('av:render') };
  }

  async function getAvatar(id) {
    if (!ID_RE.test(String(id || ''))) return null;
    const r = await call('av:get', { id });
    return r && r.ok !== false && isObj(r.avatar) ? r.avatar : null;
  }

  /** GET /api/av/avatar/<id> */
  async function avatar(id) {
    const a = await getAvatar(id);
    if (!a) return { ok: false, error: 'NO_AVATAR', words: 'That avatar was not found.' };
    const p = isObj(a.profile) ? a.profile : {};
    const preset = (arr) => (Array.isArray(arr) ? arr : []).filter((x) => isObj(x) && x.id).slice(0, 40).map((x) => ({ id: String(x.id), name: clip(x.name || x.text, 60) }));
    const renders = (Array.isArray(a.renders) ? a.renders : []).filter((r) => isObj(r) && r.id && r.path).slice(-60).reverse();
    return {
      ok: true,
      avatar: {
        id: String(a.id), name: nameOf(a), role: clip(p.identity && p.identity.role, 160), identity: clip(p.identity_text, 600),
        method: clip(a.look && a.look.method, 60),
        refs: refsOf(a).slice(0, 8).map((r, i) => ({ url: mediaUrl(String(a.id), 'ref', String(i)), view: clip(r.view, 30), main: !!r.main })),
        gallery: renders.map((r) => ({
          id: String(r.id), url: mediaUrl(String(a.id), 'render', String(r.id)), at: r.at || null,
          what: [r.outfit, r.pose, r.place].map((x) => clip(x, 60)).filter(Boolean).join(' · '),
          score: pct(r.same && r.same.score), same: r.same ? r.same.ok !== false : null, by: clip(r.same && r.same.by, 40) || null,
        })),
        wardrobe: preset(a.wardrobe), poses: preset(a.poses), places: preset(a.places),
      },
      expressions: EXPRESSIONS, cameras: CAMERAS, can_render: has('av:render'), can_words: has('av:words'),
    };
  }

  /** POST /api/av/render — the user's own request from the phone (it makes a picture; nothing is deleted). */
  async function render(body) {
    const b = isObj(body) ? body : {};
    const id = String(b.id || '');
    if (!ID_RE.test(id)) return { ok: false, error: 'NO_AVATAR', words: 'Which avatar?' };
    const a = await getAvatar(id);
    if (!a) return { ok: false, error: 'NO_AVATAR', words: 'That avatar was not found.' };
    // 💬 plain words (av-ease.js): "in a red raincoat on a rainy pier, laughing" → split into the parts, then made
    const said = clip(b.words, 1200);
    if (said && has('av:words')) {
      const w = await call('av:words', { id, text: said, render: true, from: 'phone' });
      log('phone-av', { step: 'words', id, outcome: w && w.ok !== false ? 'ok' : String((w && w.error) || 'failed').slice(0, 40) });
      if (!w || w.ok === false) return { ok: false, error: (w && w.error) || 'FAILED', words: words(w, 'The picture could not be started.') };
      const wj = typeof w.job === 'string' ? w.job : null;
      return { ok: true, job_id: wj, parts: isObj(w.shown) ? w.shown : null, words: words(w, 'Making the picture from your words — the same face. It takes a minute or two.') };
    }
    const pick = (field, list) => {
      const v = clip(b[field], 400);
      const hit = (Array.isArray(list) ? list : []).find((x) => isObj(x) && String(x.id) === v);
      return hit ? clip(hit.text || hit.name, 600) : v; // a saved preset by id, or the user's own words
    };
    const req = { id, outfit: pick('outfit', a.wardrobe), pose: pick('pose', a.poses), place: pick('place', a.places), from: 'phone' };
    if (EXPRESSIONS.includes(b.expression) && b.expression) req.expression = b.expression; else if (b.expression) req.expression = clip(b.expression, 120);
    if (CAMERAS.includes(b.camera) && b.camera) req.camera = b.camera;
    for (const k of ['outfit', 'pose', 'place']) if (!req[k]) delete req[k];
    const r = await call('av:render', req);
    log('phone-av', { step: 'render', id, outcome: r && r.ok !== false ? 'ok' : String((r && r.error) || 'failed').slice(0, 40) });
    if (!r || r.ok === false) return { ok: false, error: (r && r.error) || 'FAILED', words: words(r, 'The picture could not be started.') };
    const job = typeof r.job === 'string' ? r.job : r.job_id || (r.job && (r.job.job || r.job.id)) || null; // av-main: { job: '<id>' }
    return { ok: true, job_id: job ? String(job) : null, words: words(r, 'Making the picture — the same face, in the new look. It takes a minute or two.') };
  }

  /** GET /api/av/job/<id> */
  async function job(jobId) {
    if (!ID_RE.test(String(jobId || ''))) return { ok: false, error: 'NO_JOB', words: 'Which picture?' };
    // av-main reads a job with av:plan-status { job } → { job, state, step, result }
    const r = has('av:plan-status') ? await call('av:plan-status', { job: String(jobId) }) : await call('av:status', { job_id: String(jobId) });
    if (!r || r.ok === false) return { ok: false, error: (r && r.error) || 'NO_JOB', words: words(r, 'That picture is not being made any more.') };
    const j = isObj(r.job) ? r.job : r;
    const status = String(j.status || j.state || 'running');
    const doneish = ['done', 'error', 'failed', 'cancelled'].includes(status);
    const res = isObj(j.result) ? j.result : {};
    const same = isObj(res.same) ? res.same : isObj(res.render) && isObj(res.render.same) ? res.render.same : null;
    return {
      ok: true, status, done: doneish, failed: ['error', 'failed'].includes(status), progress: typeof j.progress === 'number' ? j.progress : null,
      score: same ? pct(same.score) : null, same: same ? same.ok !== false : null,
      words: clip(j.message || res.message || (j.error && j.error.message) || (status === 'done' ? 'Done.' : status === 'failed' ? 'That did not work.' : 'Working…'), 300),
    };
  }

  /** GET /avmedia/<id>/<ref|render>/<n>?e=&s= */
  async function media(req, res, pathname, query) {
    const m = /^\/avmedia\/([A-Za-z0-9_-]{1,80})\/(ref|render)\/([A-Za-z0-9_-]{1,80})$/.exec(pathname);
    const exp = Number(query.get('e'));
    const nope = (code) => { res.writeHead(code, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(); };
    if (!m || !Number.isFinite(exp) || exp < now() || exp > now() + LINK_MS + 60000 || !sameHex(query.get('s'), sign(d.key(), m[1], m[2], m[3], exp))) return nope(403);
    const a = await getAvatar(m[1]);
    if (!a) return nope(404);
    let f = null;
    if (m[2] === 'ref') { const refs = refsOf(a); const i = Number(m[3]); f = Number.isInteger(i) && refs[i] ? refs[i].path : null; }
    else { const r = (Array.isArray(a.renders) ? a.renders : []).find((x) => isObj(x) && String(x.id) === m[3]); f = r ? r.path : null; }
    const type = f ? TYPES[path.extname(f).toLowerCase()] : null;
    let st = null;
    try { st = f && type ? fs.statSync(f) : null; } catch (_) { st = null; }
    if (!st || !st.isFile()) return nope(404); // only the avatar's own pictures, only pictures
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': String(st.size), 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff' });
    if (req.method === 'HEAD') { res.end(); return undefined; }
    const s = fs.createReadStream(f);
    s.on('error', () => { try { res.destroy(); } catch (_) {} });
    s.pipe(res);
    return undefined;
  }

  return { view, avatar, render, job, media, mediaUrl };
}

module.exports = { createAvPhone, sign, EXPRESSIONS, CAMERAS };
