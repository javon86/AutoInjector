'use strict';
/*
 * st-phone.js — 📱🎬 the Studio from the phone app (the PC side; the phone's own screen is phone-st.js, the routes are in
 * phone-server.js, the wiring in phone-main.js). Like av-phone.js / yt-phone.js.
 *
 *   GET  /api/st                  the projects (title, state, how far, time left, what needs you)
 *   GET  /api/st/project/<id>     one project's stage board (each stage: title, state, progress, what it waits for,
 *                                 the error and what to do) and how many assets of each kind it made
 *   POST /api/st/action           { id, action: run | pause | stop | approve | retry | skip, stage? } — the user's own tap
 *
 * Everything goes through `call(channel, payload)` — the very st:* IPC handlers of the 🎬 tab. No file paths go to the
 * phone. Logs: ids, actions and codes only.
 */
const ID_RE = /^st-[a-z0-9]{4,40}$/;
const STAGE_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const ACTIONS = { run: 'st:run', pause: 'st:pause', stop: 'st:stop', approve: 'st:approve', retry: 'st:retry', skip: 'st:skip' };
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function createStPhone(deps) {
  const d = deps || {};
  const log = d.log || (() => {});
  const has = (ch) => { try { return !!(d.has && d.has(ch)); } catch (_) { return false; } };
  async function call(ch, payload) {
    if (!has(ch)) return { ok: false, error: 'NO_STUDIO', words: 'The Studio isn\'t set up on this PC.' };
    try { const r = await d.call(ch, payload || {}); return isObj(r) ? r : { ok: false, error: 'NO_ANSWER' }; } catch (_) { return { ok: false, error: 'PC_ERROR', words: 'The PC hit a problem doing that.' }; }
  }
  const words = (r, dflt) => clip((r && (r.words || r.message)) || dflt, 300);
  const summary = (p) => ({
    id: String(p.id), title: clip(p.title, 120), state: p.state, progress: typeof p.progress === 'number' ? p.progress : 0, left_s: p.left_s || 0,
    steps: `${(p.counts && (p.counts.done || 0) + (p.counts.skipped || 0)) || 0} of ${(p.counts && p.counts.total) || 0}`,
    now: p.now ? clip(p.now.title, 120) : null, needs_you: Array.isArray(p.needs_you) ? p.needs_you.length : 0, failed: Array.isArray(p.failed) ? p.failed.length : 0,
  });

  /** GET /api/st */
  async function view() {
    if (!has('st:list')) return { ok: true, available: false, words: 'The Studio isn\'t set up on this PC.' };
    const r = await call('st:list', {});
    if (!r.ok) return { ok: false, error: r.error || 'FAILED', words: words(r, 'The projects could not be read.') };
    return { ok: true, available: true, projects: (Array.isArray(r.projects) ? r.projects : []).filter((p) => isObj(p) && ID_RE.test(String(p.id))).slice(0, 100).map(summary) };
  }

  /** GET /api/st/project/<id> */
  async function project(id) {
    if (!ID_RE.test(String(id || ''))) return { ok: false, error: 'NOT_FOUND', words: 'Which project?' };
    const r = await call('st:get', { id: String(id) });
    if (!r.ok || !isObj(r.project)) return { ok: false, error: r.error || 'NOT_FOUND', words: words(r, 'That project was not found.') };
    const p = r.project;
    const counts = {};
    for (const a of (Array.isArray(p.assets) ? p.assets : [])) counts[a.kind] = (counts[a.kind] || 0) + 1;
    return {
      ok: true,
      project: {
        id: String(p.id), title: clip(p.title, 160), logline: clip(p.plan && p.plan.logline, 300), state: p.state, progress: p.progress || 0, left_s: p.left_s || 0,
        stages: (Array.isArray(p.stages) ? p.stages : []).map((s) => ({
          id: String(s.id), title: clip(s.title, 120), kind: clip(s.kind_title || s.kind, 60), state: s.state, progress: s.progress || 0, gate: s.gate,
          waiting_for: s.waiting_for || null, left_s: s.left_s || 0, public: s.kind === 'upload',
          error: s.error ? { message: clip(s.error.message, 300), todo: clip(s.error.todo, 200) } : null,
        })),
        assets: counts,
      },
    };
  }

  /** POST /api/st/action — the user's own tap on the phone (approve / pause / stop / run / retry / skip) */
  async function act(body) {
    const b = isObj(body) ? body : {};
    const ch = ACTIONS[String(b.action || '')];
    if (!ch) return { ok: false, error: 'BAD_ACTION', words: 'Actions: run, pause, stop, approve, retry, skip.' };
    if (!ID_RE.test(String(b.id || ''))) return { ok: false, error: 'NOT_FOUND', words: 'Which project?' };
    const needsStage = ['approve', 'retry', 'skip'].includes(b.action);
    if (needsStage && !STAGE_RE.test(String(b.stage || ''))) return { ok: false, error: 'NO_STAGE', words: 'Which step?' };
    const r = await call(ch, Object.assign({ id: String(b.id) }, needsStage ? { stage: String(b.stage) } : {}));
    log('phone-st', { action: b.action, id: String(b.id), ok: !!r.ok, code: r.ok ? undefined : String(r.error || 'FAILED').slice(0, 40) });
    const done = { run: 'Running.', pause: 'Paused.', stop: 'Stopped — everything made so far is kept.', approve: 'Going ahead.', retry: 'Trying it again.', skip: 'Skipped.' }[b.action];
    return r.ok ? { ok: true, words: words(r, done) } : { ok: false, error: r.error || 'FAILED', words: words(r, 'That did not work.') };
  }

  return { view, project, act };
}

module.exports = { createStPhone };
