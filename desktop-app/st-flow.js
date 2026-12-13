'use strict';
/*
 * st-flow.js — 🎛️ Studio: the runner. One project = a DAG of stages; each stage is a "kind" (st-kinds.js) that calls an
 * existing part of AutoInjector (Akọwe, 🧑‍🎨 Avatars, 🎨 Images, 🎬 Video, 📺 YouTube). The runner only decides WHEN a
 * stage runs, hands it the outputs of the stages it needs, keeps the project's asset library, and survives restarts.
 *
 *   createFlow({ store, kinds, log, broadcast, isIdle, now, timings }) →
 *     start()                       after a restart: stages that were running go back to waiting; running projects go on
 *     run(id) · pause(id,{now}) · stop(id)          ▶ / ⏸ / ⏹ (stop = abort the running stage now; resume carries on)
 *     approve(id, stage, {always}) · retry(id, stage) · skip(id, stage)
 *     estimate(project) → { stages:{id:{est_s, left_s}}, left_s }   decorate(project)   status(id?)   defaultGate(kind)
 *     dispose()
 *
 * A stage kind (registered by name; st-kinds.js owns them, a tiny demo set is below for tests):
 *   kinds[kind] = { title, inputs:[asset kinds it uses], run(stage, project, ctx) → { outputs:[asset], notes?, review? },
 *                   estimate(stage, project) → seconds | { seconds, left_s }, gate?:'ask'|'go', public?, gpu?, idle?, idleMinutes? }
 *   ctx = { signal, inputs:[assets of the stages it needs], assets:[all], find(kind), progress(0..1, step?), dir, log, stage, project }
 *   An asset: { kind:'character'|'book'|'chapter'|'script'|'picture'|'clip'|'audio'|'cover'|'thumbnail'|'video'|'upload'|'card',
 *               path?, ref?:{tab, id}, label, meta? }. Errors: throw an Error with .code (A_CODE), .message (plain words)
 *               and .todo (what the user can do) — or return { ok:false, error, message, todo }.
 *   review:true = the stage made something the user should look at first (it waits as "needs you" until ✔ approved).
 *
 * The rules:
 *   • a stage starts when every stage it needs is done (or skipped); one stage at a time per project, and one GPU stage
 *     (kind.gpu) at a time across all projects;
 *   • gate 'ask' = it waits as "needs you" until approved; the defaults ask before anything public (uploads, posts) and
 *     before long GPU work (an estimate of 20 min or more); the rest goes ahead;
 *   • idle rules: a kind with idle:true (or a stage with params.idle_only) waits until nobody has used the PC for
 *     idleMinutes (default 10), like the 📺 scheduler;
 *   • a failed stage says what to do; retry or skip it — every other stage and asset is kept; independent branches go on;
 *   • pause lets the running stage finish (pause {now:true} / stop abort it; it starts again on resume).
 * Logs: ids, kinds, states, codes and numbers only — never a title, idea, plan text or path.
 */
const fs = require('fs');
const path = require('path');
const storeLib = require('./st-store');

const PUBLIC_KINDS = new Set(['upload', 'post', 'publish']);
const LONG_GPU_S = 20 * 60;
const DEFAULT_EST = { plan: 120, cast: 240, faces: 600, story: 1800, collection: 600, cover: 300, pictures: 600, trailer: 900, voice: 300, episode: 1500, series: 600, shorts: 900, card: 120, upload: 300, export: 60 };
const STEP_EVERY_MS = 1500; // progress is saved at most this often
const IDLE_CHECK_MS = 60000;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const codeOf = (c) => (typeof c === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(c) ? c : null);

function createFlow(deps) {
  const d = deps || {};
  const store = d.store;
  if (!store) throw new Error('st-flow needs a store');
  const log = (k, x) => { try { if (d.log) d.log(k, x); } catch (_) {} };
  const now = d.now || (() => Date.now());
  const kindsOf = () => { try { const k = typeof d.kinds === 'function' ? d.kinds() : d.kinds; return isObj(k) ? k : {}; } catch (_) { return {}; } };
  const isIdle = (min) => { try { return d.isIdle ? d.isIdle(min) !== false : true; } catch (_) { return true; } };
  const idleCheckMs = Number(d.idleCheckMs) || IDLE_CHECK_MS;
  const send = (p) => { try { if (d.broadcast) d.broadcast(p); } catch (_) {} };

  const running = new Map(); // `${pid}\u0000${sid}` -> { pid, sid, ctl, why?, gpu }
  const ticks = new Map(); // pid -> pending tick timer
  let idleTimer = null;
  let disposed = false;

  // ---------------- what a stage takes (learned durations: the last runs of each kind on this PC)
  const timingsFile = d.timings === false ? null : (d.timings || path.join(store.root, '.timings.json'));
  let timings = {};
  try { if (timingsFile) timings = JSON.parse(fs.readFileSync(timingsFile, 'utf8')) || {}; } catch (_) { timings = {}; }
  function learn(kind, seconds) {
    if (!timingsFile || !(seconds > 0)) return;
    const t = timings[kind] || { avg: seconds, n: 0 };
    t.n = Math.min(10, (t.n || 0) + 1);
    t.avg = Math.round(t.avg + (seconds - t.avg) / t.n);
    timings[kind] = t;
    try { fs.mkdirSync(path.dirname(timingsFile), { recursive: true }); fs.writeFileSync(timingsFile, JSON.stringify(timings)); } catch (_) {}
  }
  /** what the kind says: { est, left } — left only when the part doing the work knows its own time left */
  function kindEstimate(s, p) {
    const k = kindsOf()[s.kind];
    if (!k || typeof k.estimate !== 'function') return { est: null, left: null };
    try {
      const e = k.estimate(s, p);
      if (typeof e === 'number') return { est: e, left: null };
      if (isObj(e)) return { est: Number(e.seconds), left: typeof e.left_s === 'number' && e.left_s >= 0 ? e.left_s : null };
    } catch (_) {}
    return { est: null, left: null };
  }
  function estimateStage(s, p) {
    let est = kindEstimate(s, p).est;
    if (!(est > 0) && timings[s.kind] && timings[s.kind].avg > 0) est = timings[s.kind].avg;
    if (!(est > 0)) est = DEFAULT_EST[s.kind] || 300;
    return Math.round(est);
  }
  function estimate(p) {
    const out = { stages: {}, left_s: 0 };
    if (!p) return out;
    for (const s of p.stages) {
      const est = estimateStage(s, p);
      let left = 0;
      if (s.state === 'running') {
        const el = s.started_at ? Math.max(0, (now() - Date.parse(s.started_at)) / 1000) : 0;
        const own = kindEstimate(s, p).left; // e.g. Akọwe's own time left for the book it writes (the same as its run window)
        left = own != null ? own : s.progress > 0.05 ? (el * (1 - s.progress)) / s.progress : Math.max(est - el, est * 0.1);
      } else if (!['done', 'skipped', 'failed'].includes(s.state)) left = est;
      out.stages[s.id] = { est_s: est, left_s: Math.round(left) };
      out.left_s += left;
    }
    out.left_s = Math.round(out.left_s);
    return out;
  }

  /** 'ask' before anything public and before long GPU work; the rest goes ahead. */
  function defaultGate(kind, stage) {
    const k = kindsOf()[kind];
    if (k && typeof k.defaultGate === 'function') { try { const g = k.defaultGate((isObj(stage) && stage.params) || {}); if (g === 'ask' || g === 'go') return g; } catch (_) {} }
    if (k && (k.gate === 'ask' || k.gate === 'go')) return k.gate;
    if (PUBLIC_KINDS.has(kind) || (k && k.public)) return 'ask';
    if (k && k.gpu) {
      const est = estimateStage(Object.assign({ kind, params: {} }, isObj(stage) ? stage : {}), null);
      if (est >= LONG_GPU_S) return 'ask';
    }
    return 'go';
  }

  // ---------------- events
  function event(type, p, s, extra) {
    send(Object.assign({ type, id: p.id, state: p.state }, s ? { stage: s.id, kind: s.kind, stage_state: s.state, progress: s.progress, step: s.step || null } : {}, extra || {}));
  }
  const key = (pid, sid) => `${pid}\u0000${sid}`;
  const runningIn = (pid) => [...running.values()].filter((r) => r.pid === pid);
  const gpuBusy = () => [...running.values()].some((r) => r.gpu);

  function schedule(pid, ms) {
    if (disposed || ticks.has(pid)) return;
    ticks.set(pid, setTimeout(() => { ticks.delete(pid); try { tick(pid); } catch (e) { log('st-flow', { step: 'tick', id: pid, outcome: 'error', severity: 'warn' }); } }, ms || 0));
  }
  function scheduleIdleCheck() {
    if (idleTimer || disposed) return;
    idleTimer = setTimeout(() => { idleTimer = null; for (const p of store.list()) if (p.state === 'running') schedule(p.id); }, idleCheckMs);
    if (idleTimer.unref) idleTimer.unref();
  }

  // ---------------- the heart: move stages along
  function tick(pid) {
    if (disposed) return;
    const p0 = store.get(pid);
    if (!p0 || p0.state !== 'running') return;
    const kinds = kindsOf();
    const toLaunch = [];
    let waitsForIdle = false;
    const p = store.update(pid, (p) => {
      const byId = new Map(p.stages.map((s) => [s.id, s]));
      const ok = (id) => { const x = byId.get(id); return x && (x.state === 'done' || x.state === 'skipped'); };
      for (const s of storeLib.topoOrder(p.stages)) {
        if (s.state !== 'waiting' && s.state !== 'ready' && !(s.state === 'needs_you' && s.waiting_for === 'ok')) continue;
        if (!s.needs.every(ok)) { if (s.state !== 'waiting') { s.state = 'waiting'; delete s.waiting_for; } continue; }
        if (s.gate === 'ask' && !s.approved) { s.state = 'needs_you'; s.waiting_for = 'ok'; continue; }
        if (s.state !== 'ready') { s.state = 'ready'; delete s.waiting_for; }
      }
      // launch: one stage at a time per project
      if (runningIn(pid).length) return;
      for (const s of storeLib.topoOrder(p.stages)) {
        if (s.state !== 'ready') continue;
        const k = kinds[s.kind];
        if (!k || typeof k.run !== 'function') {
          s.state = 'failed'; s.ended_at = new Date(now()).toISOString();
          s.error = { code: 'NOT_SET_UP', message: `The "${s.kind}" step isn't available in this build yet.`, todo: 'Skip it to carry on without it, or remove it from the plan.' };
          continue;
        }
        const needIdle = s.params.idle_only === true || (k.idle === true && s.params.idle_only !== false);
        if (needIdle && !isIdle(Number(s.params.idle_minutes) || k.idleMinutes || 10)) { s.waiting_for = 'idle'; waitsForIdle = true; continue; }
        if (k.gpu && gpuBusy()) { s.waiting_for = 'gpu'; continue; }
        delete s.waiting_for;
        s.state = 'running'; s.progress = 0; s.step = 'starting'; s.error = null; s.started_at = new Date(now()).toISOString(); s.ended_at = null;
        s.attempts = (s.attempts || 0) + 1;
        // the hand-off: the outputs of the stages it needs are its inputs (and they now know where they are used)
        const ins = new Set(s.needs.flatMap((n) => (byId.get(n) ? byId.get(n).outputs : [])));
        for (const a of p.assets) if (ins.has(a.id) && !a.used_in.includes(s.id)) a.used_in.push(s.id);
        toLaunch.push(s.id);
        break;
      }
      // the end of the run?
      const live = p.stages.some((s) => ['running', 'ready', 'needs_you'].includes(s.state)) || runningIn(pid).length > 0;
      const blocked = (s, seen = new Set()) => { if (seen.has(s.id)) return false; seen.add(s.id); return s.needs.some((n) => { const x = byId.get(n); return x && (x.state === 'failed' || (x.state === 'waiting' && blocked(x, seen))); }); };
      const canGo = live || p.stages.some((s) => s.state === 'waiting' && !blocked(s));
      if (!canGo && !toLaunch.length) {
        const allDone = p.stages.every((s) => s.state === 'done' || s.state === 'skipped');
        p.state = allDone ? 'done' : 'failed';
      }
    }, 'tick');
    if (!p) return;
    if (waitsForIdle) scheduleIdleCheck();
    for (const sid of toLaunch) launch(p, sid);
    if (p.state === 'done' || p.state === 'failed') { log('st-flow', { step: 'end', id: pid, state: p.state, stages: p.stages.length }); event('project', p); }
    else event('tick', p);
    for (const s of p.stages) if (s.state === 'needs_you') noteNeedsYou(p, s);
  }
  const told = new Set();
  function noteNeedsYou(p, s) {
    const k = `${p.id}:${s.id}:${s.attempts}:${s.waiting_for}`;
    if (told.has(k)) return;
    told.add(k);
    event('needs_you', p, s, { why: s.waiting_for || 'ok' });
  }

  function launch(p, sid) {
    const s = p.stages.find((x) => x.id === sid);
    const k = kindsOf()[s.kind];
    const ctl = new AbortController();
    const r = { pid: p.id, sid, ctl, gpu: !!(k && k.gpu), why: null };
    running.set(key(p.id, sid), r);
    log('st-flow', { step: 'stage-start', id: p.id, stage: sid, kind: s.kind, attempt: s.attempts });
    event('stage', p, s);
    const snap = JSON.parse(JSON.stringify(p));
    const stageSnap = snap.stages.find((x) => x.id === sid);
    const inputIds = new Set(s.needs.flatMap((n) => { const x = p.stages.find((y) => y.id === n); return x ? x.outputs : []; }));
    let lastSave = 0;
    const ctx = {
      signal: ctl.signal, stage: stageSnap, project: snap, log: (kk, x) => log(kk, x),
      dir: store.assetsDir(p.id),
      inputs: (() => { if (typeof d.inputsOf === 'function') { try { const x = d.inputsOf(stageSnap, snap); if (Array.isArray(x)) return x; } catch (_) {} } return snap.assets.filter((a) => inputIds.has(a.id)); })(),
      assets: snap.assets,
      find: (kind) => snap.assets.filter((a) => a.kind === kind),
      memo: Object.assign({}, stageSnap.memo || {}),
      // a kind keeps what it needs to carry on after a retry or a restart (e.g. the Akọwe run it is following)
      remember(patch) {
        if (!isObj(patch)) return;
        Object.assign(ctx.memo, patch);
        store.update(p.id, (pp) => { const x = pp.stages.find((y) => y.id === sid); if (!x) return false; x.memo = Object.assign({}, x.memo || {}, patch); }, 'memo');
      },
      progress(f, step) {
        if (ctl.signal.aborted) return;
        const t = now();
        const val = typeof f === 'number' && isFinite(f) ? Math.max(0, Math.min(0.99, f)) : null;
        const cur = store.get(p.id); const cs = cur && cur.stages.find((x) => x.id === sid);
        if (!cs || cs.state !== 'running') return;
        if (val != null) cs.progress = val;
        if (step) cs.step = String(step).slice(0, 80);
        if (t - lastSave >= STEP_EVERY_MS) { lastSave = t; store.update(p.id, (pp) => { const x = pp.stages.find((y) => y.id === sid); if (x && x.state === 'running') { x.progress = cs.progress; x.step = cs.step; } }, 'progress'); }
        event('stage', cur, cs);
      },
    };
    const started = now();
    Promise.resolve()
      .then(() => k.run(stageSnap, snap, ctx))
      .then((res) => finish(p.id, sid, res, null, started), (e) => finish(p.id, sid, null, e, started))
      .catch(() => {});
  }

  function finish(pid, sid, res, err, started) {
    const r = running.get(key(pid, sid));
    running.delete(key(pid, sid));
    const aborted = !!(r && r.ctl.signal.aborted) || !!(err && (err.cancelled || err.code === 'CANCELLED' || err.code === 'ABORTED') && r && r.why);
    const failed = !aborted && (err || !res || res.ok === false);
    const outputs = !aborted && !failed && Array.isArray(res.outputs) ? res.outputs : [];
    const newIds = outputs.length ? store.addAssets(pid, sid, outputs) : [];
    const p = store.update(pid, (p) => {
      const s = p.stages.find((x) => x.id === sid);
      if (!s) return false;
      s.ended_at = new Date(now()).toISOString();
      if (aborted && r.why === 'skip') return false; // skip() already marked it
      if (aborted && err && err.stopFailed) {
        // stopped here, but the part it started would not stop (an Akọwe run that would not cancel): say so on the step
        s.state = 'needs_you'; s.waiting_for = 'fix'; s.progress = 0; s.step = 'stopped';
        s.error = { code: codeOf(err.code) || 'STOP_FAILED', message: String(err.message || 'Stopped here, but the work it started did not stop.').slice(0, 600), todo: String(err.todo || '').slice(0, 400) };
        return;
      }
      if (aborted) {
        s.state = 'waiting'; s.progress = 0; s.step = r.why === 'stop' ? 'stopped' : 'paused'; s.ended_at = null;
        return;
      }
      if (failed) {
        const e = err || (res && res.ok === false ? res : {}) || {};
        const said = String(e.say || e.message || '').trim();
        s.state = 'failed';
        s.error = {
          code: codeOf(e.code) || codeOf(e.error) || 'STAGE_FAILED',
          message: (said && !/^[A-Z0-9_]+$/.test(said) ? said : 'This step hit a problem.').slice(0, 600),
          todo: String(e.todo || 'Try it again, or skip it to carry on without it.').slice(0, 400),
        };
        s.step = 'failed';
        if (e.needsYou) { s.state = 'needs_you'; s.waiting_for = 'fix'; } // the user must do something first (✔ = try again)
        return;
      }
      s.outputs = [...new Set(s.outputs.concat(newIds))];
      if (res.notes) s.notes = String(res.notes).slice(0, 600);
      if (isObj(res.params)) s.params = Object.assign({}, s.params, res.params);
      s.progress = 1; s.step = 'done';
      // a plan stage (st-kinds 'plan') brings the plan and the stages: they go in after it, and the user looks first
      let planned = false;
      if (isObj(res.plan) || (Array.isArray(res.stages) && res.stages.length)) planned = applyPlanResult(p, s, res);
      if (res.review === true || planned) { s.state = 'needs_you'; s.waiting_for = 'review'; s.approved = false; } else s.state = 'done';
    }, 'stage');
    if (!p) return;
    const s = p.stages.find((x) => x.id === sid);
    if (s) {
      log('st-flow', { step: 'stage-end', id: pid, stage: sid, kind: s.kind, state: s.state, code: s.error ? s.error.code : undefined, outputs: newIds.length, secs: Math.round((now() - started) / 1000) });
      if (s.state === 'done') learn(s.kind, (now() - started) / 1000);
      event('stage', p, s, s.error ? { error: s.error.code } : null);
      if (s.state === 'needs_you') noteNeedsYou(p, s);
    }
    schedule(pid);
    for (const q of store.list()) if (q.id !== pid && q.state === 'running') schedule(q.id); // a GPU slot may be free now
  }

  /** {plan, stages} from a plan stage: the user's own plan is kept (the AI plan becomes a proposal next to it) */
  function applyPlanResult(p, s, res) {
    const stages = Array.isArray(res.stages) ? res.stages.filter(isObj) : [];
    const userOwns = p.plan && p.plan.by === 'you';
    if (userOwns) { p.proposal = { by: 'ai', at: new Date(now()).toISOString(), title: (res.plan && res.plan.title) || '', plan: res.plan || {}, stages }; return true; }
    if (isObj(res.plan)) {
      p.plan = Object.assign({}, res.plan, { by: 'ai' });
      if (res.plan.title && p.title_by !== 'you') { p.title = String(res.plan.title); p.title_by = 'ai'; }
    }
    if (!stages.length) return true;
    const untouched = (x) => x.id !== s.id && x.state === 'waiting' && !x.outputs.length && !x.attempts;
    const keep = p.stages.filter((x) => !untouched(x));
    const taken = new Set(keep.map((x) => x.id));
    const rename = new Map();
    for (const n of stages) { const id = storeLib.slug(n.id || n.kind, taken); taken.add(id); rename.set(String(n.id), id); }
    const added = stages.map((n) => {
      const needs = (Array.isArray(n.needs) ? n.needs : []).map((x) => rename.get(String(x))).filter(Boolean);
      return Object.assign({}, n, { id: rename.get(String(n.id)), needs: needs.length ? needs : [s.id], state: 'waiting', outputs: [], attempts: 0 });
    });
    p.stages = keep.concat(added);
    return true;
  }

  // ---------------- the controls
  const NOT_FOUND = { ok: false, error: 'NOT_FOUND', message: 'That project was not found.' };
  const NO_STAGE = { ok: false, error: 'NO_STAGE', message: 'That step is not in this project.' };
  function abortRunning(pid, why) {
    let n = 0;
    for (const r of runningIn(pid)) { r.why = why; try { r.ctl.abort(); } catch (_) {} n++; }
    return n;
  }

  /** Can anything still happen without the user retrying / skipping a failed step? */
  function canProgress(p) {
    const byId = new Map(p.stages.map((s) => [s.id, s]));
    const blocked = (s, seen = new Set()) => { if (seen.has(s.id)) return false; seen.add(s.id); return s.needs.some((n) => { const x = byId.get(n); return x && (x.state === 'failed' || (['waiting', 'ready', 'needs_you'].includes(x.state) && blocked(x, seen))); }); };
    return p.stages.some((s) => s.state === 'running' || (['waiting', 'ready', 'needs_you'].includes(s.state) && !blocked(s)));
  }

  function run(id) {
    const p = store.get(id);
    if (!p) return NOT_FOUND;
    if (!p.stages.length) return { ok: false, error: 'NO_STAGES', message: 'This project has no steps yet — plan it first (🧠 Plan, or pick a template).' };
    if (p.stages.every((s) => s.state === 'done' || s.state === 'skipped')) return { ok: true, already: true, message: 'Every step of this project is done.', project: p };
    if (!canProgress(p)) return { ok: false, error: 'FAILED_STEPS', message: 'A step failed and the rest wait for it — retry it or skip it first.', project: p };
    const q = store.update(id, (x) => { x.state = 'running'; delete x.stopped; for (const s of x.stages) if (s.state === 'waiting' && (s.step === 'paused' || s.step === 'stopped')) delete s.step; }, 'run');
    log('st-flow', { step: 'run', id });
    event('project', q);
    schedule(id);
    return { ok: true, project: q };
  }
  function pause(id, o) {
    const p = store.get(id);
    if (!p) return NOT_FOUND;
    if (p.state !== 'running') return { ok: true, message: 'It isn\'t running.', project: p };
    const q = store.update(id, (x) => { x.state = 'paused'; }, 'pause');
    const aborted = o && o.now ? abortRunning(id, 'pause') : 0;
    log('st-flow', { step: 'pause', id, aborted });
    event('project', q);
    return { ok: true, project: q, message: runningIn(id).length && !aborted ? 'Paused — the step that is working now finishes first.' : 'Paused.' };
  }
  function stop(id) {
    const p = store.get(id);
    if (!p) return NOT_FOUND;
    const q = store.update(id, (x) => { if (x.state === 'running') x.state = 'paused'; x.stopped = true; }, 'stop');
    const aborted = abortRunning(id, 'stop');
    log('st-flow', { step: 'stop', id, aborted });
    event('project', q);
    return { ok: true, project: q, stopped: aborted, message: aborted ? 'Stopped. Everything made so far is kept; ▶ Resume starts the step again.' : 'Stopped.' };
  }
  function approve(id, sid, o) {
    const p = store.get(id);
    if (!p) return NOT_FOUND;
    const s = p.stages.find((x) => x.id === String(sid || ''));
    if (!s) return NO_STAGE;
    if (s.state === 'done' || s.state === 'skipped') return { ok: true, already: true, project: p };
    const q = store.update(id, (x) => {
      const t = x.stages.find((y) => y.id === s.id);
      if (t.state === 'needs_you' && t.waiting_for === 'review') { t.state = 'done'; delete t.waiting_for; }
      else if (t.state === 'needs_you' && t.waiting_for === 'fix') { t.state = 'waiting'; t.error = null; t.progress = 0; delete t.waiting_for; delete t.step; t.approved = true; }
      else { t.approved = true; if (t.state === 'needs_you') { t.state = 'waiting'; delete t.waiting_for; } }
      if (o && o.always) { t.gate = 'go'; t.gate_by = 'you'; }
      if (x.state === 'draft' || x.state === 'done' || x.state === 'failed') x.state = 'running';
    }, 'approve');
    log('st-flow', { step: 'approve', id, stage: s.id, kind: s.kind, always: !!(o && o.always) });
    event('stage', q, q.stages.find((y) => y.id === s.id));
    schedule(id);
    return { ok: true, project: q };
  }
  function retry(id, sid) {
    const p = store.get(id);
    if (!p) return NOT_FOUND;
    const s = p.stages.find((x) => x.id === String(sid || ''));
    if (!s) return NO_STAGE;
    if (running.has(key(id, s.id))) return { ok: false, error: 'RUNNING', message: 'That step is working right now.' };
    const q = store.update(id, (x) => {
      const t = x.stages.find((y) => y.id === s.id);
      t.state = 'waiting'; t.error = null; t.progress = 0; delete t.step; delete t.waiting_for;
      if (t.gate === 'ask' && s.state === 'done') t.approved = false; // doing a public step again asks again
      if (x.state !== 'running') { x.state = 'running'; delete x.stopped; }
    }, 'retry');
    log('st-flow', { step: 'retry', id, stage: s.id, kind: s.kind });
    event('stage', q, q.stages.find((y) => y.id === s.id));
    schedule(id);
    return { ok: true, project: q };
  }
  function skip(id, sid) {
    const p = store.get(id);
    if (!p) return NOT_FOUND;
    const s = p.stages.find((x) => x.id === String(sid || ''));
    if (!s) return NO_STAGE;
    if (s.state === 'done') return { ok: false, error: 'DONE', message: 'That step is already done.' };
    const was = running.get(key(id, s.id));
    if (was) { was.why = 'skip'; try { was.ctl.abort(); } catch (_) {} }
    const q = store.update(id, (x) => { const t = x.stages.find((y) => y.id === s.id); t.state = 'skipped'; t.error = null; t.ended_at = new Date(now()).toISOString(); delete t.waiting_for; if (x.state === 'failed') x.state = 'running'; }, 'skip');
    log('st-flow', { step: 'skip', id, stage: s.id, kind: s.kind });
    event('stage', q, q.stages.find((y) => y.id === s.id));
    if (q.state === 'running') schedule(id);
    return { ok: true, project: q };
  }

  /** After a restart: a stage that was running starts again; projects that were running carry on. */
  function start() {
    let resumed = 0; let reset = 0;
    for (const p of store.list()) {
      const hot = p.stages.filter((s) => s.state === 'running');
      if (hot.length) { store.update(p.id, (x) => { for (const s of x.stages) if (s.state === 'running') { s.state = 'waiting'; s.progress = 0; s.step = 'interrupted'; } }, 'restart'); reset += hot.length; }
      if (p.state === 'running') { schedule(p.id); resumed++; }
    }
    log('st-flow', { step: 'start', projects: store.list().length, resumed, reset });
    return { resumed, reset };
  }

  /** The project as the UI / Alfred / the phone see it: estimates, time left, kind titles. */
  function decorate(p) {
    if (!p) return null;
    const est = estimate(p);
    const kinds = kindsOf();
    const counts = { total: p.stages.length };
    for (const st of storeLib.STAGE_STATES) counts[st] = p.stages.filter((s) => s.state === st).length;
    const doneish = p.stages.filter((s) => s.state === 'done' || s.state === 'skipped').length;
    const progress = p.stages.length ? (doneish + p.stages.filter((s) => s.state === 'running').reduce((a, s) => a + (s.progress || 0), 0)) / p.stages.length : 0;
    return Object.assign({}, p, {
      stages: p.stages.map((s) => Object.assign({}, s, { kind_title: (kinds[s.kind] && kinds[s.kind].title) || s.kind, available: !!(kinds[s.kind] && typeof kinds[s.kind].run === 'function'), est_s: est.stages[s.id].est_s, left_s: est.stages[s.id].left_s, running_now: running.has(key(p.id, s.id)) })),
      counts, progress: Math.round(progress * 1000) / 1000, left_s: est.left_s,
    });
  }
  function summary(p) {
    const d2 = decorate(p);
    const now2 = p.stages.find((s) => s.state === 'running');
    return { id: p.id, title: p.title, state: p.state, stopped: p.stopped === true, template: p.template, updated_at: p.updated_at, created_at: p.created_at, counts: d2.counts, progress: d2.progress, left_s: d2.left_s, now: now2 ? { stage: now2.id, title: now2.title, kind: now2.kind, progress: now2.progress, step: now2.step || null } : null, needs_you: p.stages.filter((s) => s.state === 'needs_you').map((s) => ({ stage: s.id, title: s.title, kind: s.kind, why: s.waiting_for || 'ok' })), failed: p.stages.filter((s) => s.state === 'failed').map((s) => ({ stage: s.id, title: s.title, kind: s.kind, error: s.error })), assets: p.assets.length };
  }
  function status(id) {
    if (id) { const p = store.get(id); return p ? { ok: true, project: summary(p) } : NOT_FOUND; }
    const all = store.list();
    return { ok: true, running: all.filter((p) => p.state === 'running').map(summary), needs_you: all.flatMap((p) => summary(p).needs_you.map((x) => Object.assign({ id: p.id, project: p.title }, x))), projects: all.length, working_now: running.size };
  }

  function dispose() {
    disposed = true;
    for (const t of ticks.values()) clearTimeout(t);
    ticks.clear();
    if (idleTimer) clearTimeout(idleTimer);
    for (const r of running.values()) { r.why = 'stop'; try { r.ctl.abort(); } catch (_) {} }
  }

  return { start, run, pause, stop, approve, retry, skip, estimate, estimateStage, decorate, summary, status, defaultGate, dispose, isRunning: (pid, sid) => (sid ? running.has(key(pid, sid)) : runningIn(pid).length > 0), tick: (pid) => tick(pid) };
}

// =====================================================================================================================
// The fallback: used only when st-kinds.js is not in this build (and by the tests). Templates name the brief's kinds;
// without st-kinds.js those steps say plainly that they are not set up (they can be skipped).
// =====================================================================================================================
const T = (id, kind, title, needs, extra) => Object.assign({ id, kind, title, needs: needs || [] }, extra || {});
const FALLBACK_TEMPLATES = [
  { id: 'story-book', title: 'Story → book + cover + trailer', description: 'Write the book with Akọwe, give it a cover and pictures, then cut a trailer.',
    stages: [T('cast', 'cast', 'The cast (avatars)'), T('story', 'story', 'Write the book', ['cast']), T('cover', 'cover', 'The cover', ['story', 'cast']), T('pictures', 'pictures', 'Pictures for the chapters', ['story']), T('trailer', 'trailer', 'The trailer', ['story', 'cover', 'pictures']), T('export', 'export', 'Export everything', ['cover', 'trailer'])] },
  { id: 'youtube-series', title: 'Idea → YouTube series', description: 'Plan a series, make the episodes, check them, upload.',
    stages: [T('cast', 'cast', 'The host / cast'), T('series', 'series', 'Plan the series', ['cast']), T('episode', 'episode', 'Make the episodes', ['series']), T('shorts', 'shorts', 'Shorts from the episodes', ['episode']), T('upload', 'upload', 'Upload', ['episode', 'shorts'])] },
  { id: 'book-channel', title: 'Book → YouTube channel', description: 'Turn an Akọwe book into a channel: episodes from its chapters, a trailer, uploads.',
    stages: [T('series', 'series', 'Episodes from the book'), T('episode', 'episode', 'Make the episodes', ['series']), T('trailer', 'trailer', 'The book trailer'), T('upload', 'upload', 'Upload', ['episode', 'trailer'])] },
  { id: 'character-stories', title: 'Character → short stories + cards', description: 'One character, faces and looks, a few short stories, and cards to share.',
    stages: [T('cast', 'cast', 'The character'), T('faces', 'faces', 'Faces and looks', ['cast']), T('story', 'story', 'Short stories', ['cast'], { params: { form: 'short story', count: 3 } }), T('card', 'card', 'Cards', ['faces', 'story'])] },
  { id: 'collection', title: 'Short story collection', description: 'Gather your short stories into one book, with a cover.',
    stages: [T('collection', 'collection', 'Gather the stories into one book'), T('cover', 'cover', 'The cover', ['collection']), T('export', 'export', 'Export the book', ['cover'])] },
  { id: 'one-video', title: 'One video', description: 'One idea → one episode → upload (asks first).',
    stages: [T('episode', 'episode', 'Make the episode'), T('upload', 'upload', 'Upload', ['episode'])] },
];

/** A plan without the AIs: the template that fits the words best (the user edits it before it runs). */
function simplePlan(idea, templateId, templates) {
  const list = Array.isArray(templates) && templates.length ? templates : FALLBACK_TEMPLATES;
  const words = String(idea || '').toLowerCase();
  let t = list.find((x) => x.id === templateId);
  if (!t) {
    const score = (x) => {
      const ks = { 'story-book': ['book', 'novel', 'trailer', 'cover'], 'youtube-series': ['youtube', 'series', 'episode', 'channel'], 'book-channel': ['book channel', 'from my book'], 'character-stories': ['character', 'cards'], collection: ['collection', 'anthology', 'short stories'], 'one-video': ['video', 'clip', 'short'] }[x.id] || [];
      return ks.reduce((n, k) => n + (words.includes(k) ? 1 : 0), 0);
    };
    t = list.slice().sort((a, b) => score(b) - score(a))[0];
  }
  const first = String(idea || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0] || '';
  return { ok: true, template: t.id, title: '', plan: { logline: first.slice(0, 600), cast: [], outputs: t.stages.map((s) => s.kind), by: 'template' }, stages: JSON.parse(JSON.stringify(t.stages)) };
}

/** Tiny stand-in kinds (tests, and AUTOINJECTOR_ST_DEMO=1): each writes a small text file as its asset. */
function demoKinds(o) {
  const ms = (o && o.ms) || 30;
  const sleep = (t, signal) => new Promise((resolve, reject) => { const h = setTimeout(resolve, t); if (signal) signal.addEventListener('abort', () => { clearTimeout(h); const e = new Error('aborted'); e.code = 'ABORTED'; reject(e); }, { once: true }); });
  const make = (kind, assetKind, extra) => Object.assign({
    title: kind, inputs: [],
    estimate: () => 5,
    async run(stage, project, ctx) {
      for (let i = 1; i <= 3; i++) { await sleep(ms, ctx.signal); ctx.progress(i / 4, `step ${i}`); }
      if (stage.params && stage.params.fail_once && stage.attempts <= 1) { const e = new Error('The demo step failed on purpose.'); e.code = 'DEMO_FAILED'; e.todo = 'Press Retry.'; throw e; }
      fs.mkdirSync(ctx.dir, { recursive: true });
      const f = path.join(ctx.dir, `${stage.id}-${stage.attempts}.txt`);
      fs.writeFileSync(f, `${kind} from ${ctx.inputs.length} input(s)\n`);
      return { outputs: [{ kind: assetKind, path: f, label: `${stage.title}`, ref: extra && extra.tab ? { tab: extra.tab, id: stage.id } : undefined }], notes: `${ctx.inputs.length} input(s)` };
    },
  }, extra && extra.k ? extra.k : {});
  return {
    plan: make('plan', 'script'), cast: make('cast', 'character', { tab: 'avatars' }), faces: make('faces', 'picture', { tab: 'avatars' }), story: make('story', 'book', { tab: 'akowe' }),
    collection: make('collection', 'book', { tab: 'akowe' }), cover: make('cover', 'cover', { tab: 'images' }), pictures: make('pictures', 'picture', { tab: 'images' }),
    trailer: make('trailer', 'video', { tab: 'video', k: { gpu: true } }), voice: make('voice', 'audio'), episode: make('episode', 'video', { tab: 'youtube', k: { gpu: true } }),
    series: make('series', 'script', { tab: 'youtube' }), shorts: make('shorts', 'clip', { tab: 'youtube' }), card: make('card', 'card', { tab: 'avatars' }),
    upload: make('upload', 'upload', { tab: 'youtube', k: { public: true } }), export: make('export', 'book'),
  };
}

module.exports = { createFlow, FALLBACK_TEMPLATES, simplePlan, demoKinds, DEFAULT_EST, PUBLIC_KINDS, LONG_GPU_S };
