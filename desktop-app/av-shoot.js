'use strict';
/*
 * av-shoot.js — 📸 the photo shoot: pick outfits × places × poses → a queue of pictures of one avatar that runs while
 * the PC is idle (the 📺 YouTube scheduler's rule: idle_only + idle_minutes, default 10, read through the same
 * isIdle(minutes) main.js gives YouTube), one picture at a time, through av:render (so the same face, the same-person
 * check). Each combination is made `tries` times (1–4); the best by same-person score is the pick (set 'shoot-best',
 * the others 'shoot'). Saved after every step in <avatars>/.shoots/<id>.json, so a shoot goes on after a restart
 * (a picture that was being made is made again). ⏹ stop keeps what was made; ▶ resume carries on.
 *
 * createShootQueue({ dir, store, renderOne(id, opts, {signal}) → {ok, render, same, error, message}, isIdle(min),
 *   log, broadcast(payload) (→ 'av:event' {type:'shoot', …}), now, tickMs }) →
 *   { start(avatarId, spec), stop(shootId), resume(shootId), remove(shootId), status({id?, shoot_id?}), tick(), close() }
 * Logs: shoot ids, counts, codes — never the outfit / place / pose words.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TAG = 'av-shoot';
const MAX_COMBOS = 60;
const STOP_CODES = new Set(['NOT_SET_UP', 'SD_NOT_CONNECTED', 'NO_LOOK', 'NO_AVATAR', 'NO_CHECKPOINT', 'COMFY_DOWN', 'NO_FOLDER']);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, n) => (v == null ? '' : String(v)).trim().slice(0, n || 600);
const safeShootId = (id) => (typeof id === 'string' && /^sh-[a-f0-9]{8}$/.test(id) ? id : null);

function createShootQueue(deps = {}) {
  const dir = deps.dir;
  if (!dir) throw new Error('av-shoot needs a folder');
  const store = deps.store;
  const log = (d) => { try { if (deps.log) deps.log(TAG, d); } catch (_) {} };
  const emit = (p) => { try { if (deps.broadcast) deps.broadcast(Object.assign({ type: 'shoot' }, p)); } catch (_) {} };
  const now = () => (typeof deps.now === 'function' ? deps.now() : Date.now());
  const iso = () => new Date(now()).toISOString();
  const isIdle = (m) => { try { return typeof deps.isIdle === 'function' ? !!deps.isIdle(m) : true; } catch (_) { return true; } };
  const shoots = new Map();
  let busy = null; // { shoot, item, ctl }
  let timer = null; let closed = false;

  // ---------------- files
  const file = (id) => path.join(dir, `${id}.json`);
  function save(s) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file(s.id)}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(s, null, 1));
      fs.renameSync(tmp, file(s.id));
    } catch (_) { log({ op: 'save', id: s.id, error: 'WRITE_FAILED' }); }
  }
  function load() {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { return; }
    for (const n of names) {
      const id = n.replace(/\.json$/, '');
      if (!safeShootId(id) || !n.endsWith('.json')) continue;
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
        if (!isObj(s) || !Array.isArray(s.items)) continue;
        // after a restart: a picture that was being made is made again; a running shoot waits for its turn
        for (const it of s.items) if (it.state === 'doing') it.state = 'todo';
        if (s.state === 'running') s.state = 'waiting';
        s.id = id; shoots.set(id, s);
      } catch (_) { /* a damaged file is skipped */ }
    }
  }

  // ---------------- views
  function counts(s) {
    const c = { total: s.items.length, done: 0, failed: 0, todo: 0, made: 0 };
    for (const it of s.items) { if (it.state === 'done') c.done++; else if (it.state === 'failed') c.failed++; else c.todo++; c.made += (it.renders || []).length; }
    return c;
  }
  function view(s, full) {
    const c = counts(s);
    const out = { shoot_id: s.id, id: s.avatar_id, name: s.name, state: s.state, waiting: s.waiting || null, reason: s.reason || null, idle_only: s.idle_only, idle_minutes: s.idle_minutes, tries: s.tries,
      created_at: s.created_at, updated_at: s.updated_at, total: c.total, done: c.done, failed: c.failed, todo: c.todo, made: c.made, current: busy && busy.shoot === s ? busy.item.n : null,
      best: s.items.filter((it) => it.best).map((it) => it.best) };
    if (full) out.items = s.items.map((it) => ({ n: it.n, outfit: it.outfit_label || '', place: it.place_label || '', pose: it.pose_label || '', state: it.state, renders: (it.renders || []).map((r) => r.id), scores: (it.renders || []).map((r) => r.score), best: it.best || null, error: it.error || null }));
    return out;
  }
  const progress = (s, extra) => emit(Object.assign({ shoot: s.id, id: s.avatar_id, state: s.state, done: counts(s).done, failed: counts(s).failed, total: s.items.length, waiting: s.waiting || null }, extra || {}));

  // ---------------- start / stop / resume
  function labelOf(a, kind, v) {
    if (!v) return '';
    const p = a && Array.isArray(a[kind]) ? a[kind].find((x) => x.id === v) : null;
    return p ? p.name : str(v, 80);
  }
  /** spec: { outfits:[], places:[], poses:[] (preset ids or words), tries 1–4, expression?, camera?, idle_only (default true), idle_minutes (1–240, default 10) } */
  function start(avatarId, spec = {}) {
    const a = store.get(String(avatarId || ''));
    if (!a) return { ok: false, error: 'NO_AVATAR', message: 'That avatar was not found.' };
    const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => str(x, 600)).filter(Boolean).slice(0, 12);
    const outfits = list(spec.outfits); const places = list(spec.places); const poses = list(spec.poses);
    if (!outfits.length && !places.length && !poses.length) return { ok: false, error: 'EMPTY', message: 'Pick at least one outfit, place or pose for the shoot.' };
    const combos = [];
    for (const o of outfits.length ? outfits : [null]) for (const pl of places.length ? places : [null]) for (const po of poses.length ? poses : [null]) combos.push({ outfit: o, place: pl, pose: po });
    if (combos.length > MAX_COMBOS) return { ok: false, error: 'TOO_MANY', message: `That is ${combos.length} combinations — at most ${MAX_COMBOS} in one shoot.` };
    const tries = Math.max(1, Math.min(4, Math.round(Number(spec.tries) || 2)));
    const s = {
      id: `sh-${crypto.randomBytes(4).toString('hex')}`, avatar_id: a.id, name: str(spec.name, 80) || `Shoot ${new Date(now()).toISOString().slice(0, 10)}`,
      state: 'waiting', created_at: iso(), updated_at: iso(), tries, expression: str(spec.expression, 200) || null, camera: str(spec.camera, 200) || null,
      idle_only: spec.idle_only !== false, idle_minutes: Math.max(1, Math.min(240, Math.round(Number(spec.idle_minutes) || 10))),
      items: combos.map((c, i) => ({ n: i + 1, outfit: c.outfit, place: c.place, pose: c.pose, outfit_label: labelOf(a, 'wardrobe', c.outfit), place_label: labelOf(a, 'places', c.place), pose_label: labelOf(a, 'poses', c.pose), state: 'todo', renders: [] })),
    };
    shoots.set(s.id, s); save(s);
    log({ op: 'start', shoot: s.id, id: a.id, items: s.items.length, tries, idle_only: s.idle_only });
    progress(s);
    setImmediate(() => { tick(); });
    return { ok: true, shoot: view(s, true), message: `The shoot is queued: ${s.items.length} picture${s.items.length === 1 ? '' : 's'} × ${tries} tr${tries === 1 ? 'y' : 'ies'}${s.idle_only ? `, made while the PC has been idle for ${s.idle_minutes} minutes` : ', starting now'}.` };
  }
  function stop(shootId) {
    const s = shoots.get(String(shootId || ''));
    if (!s) return { ok: false, error: 'NO_SHOOT', message: 'That shoot was not found.' };
    if (s.state === 'done') return { ok: true, shoot: view(s, true), message: 'That shoot is already finished.' };
    s.state = 'stopped'; s.waiting = null; s.reason = 'stopped'; s.updated_at = iso(); save(s);
    if (busy && busy.shoot === s) { try { busy.ctl.abort(); } catch (_) {} }
    log({ op: 'stop', shoot: s.id });
    progress(s);
    return { ok: true, shoot: view(s, true), message: 'Stopped — what was made is kept. ▶ Resume carries on.' };
  }
  function resume(shootId, o = {}) {
    const s = shoots.get(String(shootId || ''));
    if (!s) return { ok: false, error: 'NO_SHOOT', message: 'That shoot was not found.' };
    if (s.state === 'done') return { ok: true, shoot: view(s, true), message: 'That shoot is already finished.' };
    if (o.retry_failed) for (const it of s.items) if (it.state === 'failed') { it.state = 'todo'; it.error = null; }
    if (o.idle_only != null) s.idle_only = o.idle_only !== false;
    s.state = 'waiting'; s.reason = null; s.updated_at = iso(); save(s);
    log({ op: 'resume', shoot: s.id });
    progress(s);
    setImmediate(() => { tick(); });
    return { ok: true, shoot: view(s, true), message: s.idle_only ? 'Resumed — it carries on when the PC is idle.' : 'Resumed.' };
  }
  function remove(shootId) {
    const s = shoots.get(String(shootId || ''));
    if (!s) return { ok: false, error: 'NO_SHOOT', message: 'That shoot was not found.' };
    if (busy && busy.shoot === s) return { ok: false, error: 'BUSY', message: 'Stop the shoot first.' };
    shoots.delete(s.id);
    try { fs.unlinkSync(file(s.id)); } catch (_) {}
    return { ok: true, removed: s.id, message: 'The shoot is gone from the list (its pictures stay in the gallery).' };
  }
  function status(q = {}) {
    if (q.shoot_id) { const s = shoots.get(String(q.shoot_id)); return s ? { ok: true, shoot: view(s, true) } : { ok: false, error: 'NO_SHOOT', message: 'That shoot was not found.' }; }
    const list = [...shoots.values()].filter((s) => !q.id || s.avatar_id === q.id).sort((x, y) => String(y.created_at).localeCompare(String(x.created_at))).map((s) => view(s, !!q.id));
    return { ok: true, shoots: list, running: busy ? busy.shoot.id : null };
  }

  // ---------------- the runner (one picture at a time)
  function next() {
    const live = [...shoots.values()].filter((s) => (s.state === 'waiting' || s.state === 'running') && s.items.some((it) => it.state === 'todo')).sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)));
    return live[0] || null;
  }
  async function runItem(s, it) {
    const ctl = new AbortController();
    busy = { shoot: s, item: it, ctl };
    s.state = 'running'; s.waiting = null; it.state = 'doing'; s.updated_at = iso(); save(s);
    progress(s, { step: 'rendering', n: it.n });
    let stopCode = null; let lastErr = null;
    const opts = {};
    if (it.outfit) opts.outfit = it.outfit; if (it.place) opts.place = it.place; if (it.pose) opts.pose = it.pose;
    if (s.expression) opts.expression = s.expression; if (s.camera) opts.camera = s.camera;
    while ((it.renders || []).length < s.tries && !ctl.signal.aborted) {
      let r;
      try { r = await deps.renderOne(s.avatar_id, opts, { signal: ctl.signal }); } catch (e) { r = { ok: false, error: (e && e.code) || 'ERROR', message: e && e.message }; }
      if (ctl.signal.aborted || s.state === 'stopped') break;
      if (!r || !r.ok || !r.render) {
        lastErr = { code: (r && r.error) || 'NO_PICTURE', message: str((r && r.message) || 'The picture could not be made.', 300) };
        if (STOP_CODES.has(lastErr.code)) { stopCode = lastErr.code; break; }
        it.fails = (it.fails || 0) + 1;
        if (it.fails >= s.tries) break;
        continue;
      }
      const sc = r.render.same && r.render.same.score != null ? Number(r.render.same.score) : (r.same && r.same.score != null ? Number(r.same.score) : null);
      it.renders.push({ id: r.render.id, score: Number.isFinite(sc) ? sc : null, ok: r.render.same ? r.render.same.ok : null });
      try { store.updateRender(s.avatar_id, r.render.id, { set: 'shoot' }); } catch (_) {}
      s.updated_at = iso(); save(s);
    }
    busy = null;
    if (s.state === 'stopped' || ctl.signal.aborted) { it.state = 'todo'; save(s); progress(s); return; }
    if (stopCode) {
      it.state = 'todo'; s.state = 'stopped'; s.reason = stopCode; s.reason_text = lastErr.message; save(s);
      log({ op: 'paused', shoot: s.id, code: stopCode });
      progress(s, { error: stopCode, message: `The shoot is paused: ${lastErr.message}` });
      return;
    }
    if (it.renders.length) {
      const best = it.renders.slice().sort((x, y) => (y.score == null ? -1 : y.score) - (x.score == null ? -1 : x.score))[0];
      it.best = best.id; it.state = 'done';
      try { store.updateRender(s.avatar_id, best.id, { set: 'shoot-best' }); } catch (_) {}
    } else { it.state = 'failed'; it.error = lastErr ? lastErr.code : 'NO_PICTURE'; }
    if (!s.items.some((x) => x.state === 'todo')) {
      s.state = 'done'; s.ended_at = iso();
      const c = counts(s);
      log({ op: 'done', shoot: s.id, done: c.done, failed: c.failed, made: c.made });
      save(s); progress(s, { message: `The photo shoot is done: ${c.done} pick${c.done === 1 ? '' : 's'}${c.failed ? `, ${c.failed} could not be made` : ''}.` });
      return;
    }
    s.updated_at = iso(); save(s); progress(s);
  }
  let ticking = false;
  async function tick() {
    if (closed || busy || ticking) return { ran: false, why: busy ? 'busy' : 'closed' };
    ticking = true;
    try {
      const s = next();
      if (!s) return { ran: false, why: 'nothing' };
      if (s.idle_only && !isIdle(s.idle_minutes)) {
        if (s.waiting !== 'idle') { s.waiting = 'idle'; s.state = 'waiting'; save(s); progress(s); }
        return { ran: false, why: 'idle' };
      }
      const it = s.items.find((x) => x.state === 'todo');
      ticking = false;
      await runItem(s, it);
      setImmediate(() => { tick(); }); // the next picture right away (the idle rule is checked again)
      return { ran: true, shoot: s.id, n: it.n };
    } finally { ticking = false; }
  }

  load();
  const tickMs = Number(deps.tickMs) || 60000;
  if (tickMs > 0) { timer = setInterval(() => { tick(); }, tickMs); if (timer.unref) timer.unref(); }
  if ([...shoots.values()].some((s) => s.state === 'waiting')) setTimeout(() => { tick(); }, Math.min(tickMs, 5000)).unref?.();
  return {
    start, stop, resume, remove, status, tick,
    close: () => { closed = true; if (timer) clearInterval(timer); if (busy) { try { busy.ctl.abort(); } catch (_) {} } },
    busy: () => (busy ? { shoot: busy.shoot.id, n: busy.item.n } : null),
  };
}

module.exports = { createShootQueue, MAX_COMBOS };
