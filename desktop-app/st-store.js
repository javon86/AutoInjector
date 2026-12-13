'use strict';
/*
 * st-store.js — 🎛️ Studio: the projects, saved as JSON (one folder per project). Pure Node, no Electron.
 *
 *   <root>/                          root = "stuff and thing"/studio (main.js passes it; tests pass a temp folder)
 *     <project id>/
 *       project.json                 the project (shape below)
 *       assets/                      files a stage made that belong to the project itself (other parts keep their own)
 *     .removed/<project id>-<time>/  a removed project is moved here, never deleted outright
 *
 * The project:
 *   { id, title, idea, template, created_at, updated_at, state:'draft'|'running'|'paused'|'done'|'failed',
 *     plan: { logline, cast:[{name, avatar_id?}], outputs:[…], by?:'you'|'ai'|'template' },
 *     stages: [{ id, kind, title, needs:[stage ids], params:{}, gate:'ask'|'go', approved?,
 *                state:'waiting'|'ready'|'running'|'needs_you'|'done'|'failed'|'skipped', progress, step?,
 *                started_at, ended_at, error:{code, message, todo?}, outputs:[asset ids], attempts, est_s?, waiting_for? }],
 *     assets: [{ id, kind, path?, ref?:{tab, id}, stage_id, label, at, used_in:[stage ids] }],
 *     proposal?: { by, at, title, plan, stages }      an AI plan offered while the user's own plan is kept }
 *
 * Every write goes to a temp file first and is renamed over the old one (the old one kept as project.json.bak, read
 * when the main file is damaged). Logs: ids, codes and counts only — never a title, an idea or a plan text.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PROJECT_STATES = Object.freeze(['draft', 'running', 'paused', 'done', 'failed']);
const STAGE_STATES = Object.freeze(['waiting', 'ready', 'running', 'needs_you', 'done', 'failed', 'skipped']);
const ASSET_KINDS = Object.freeze(['character', 'book', 'chapter', 'script', 'picture', 'clip', 'audio', 'cover', 'thumbnail', 'video', 'upload', 'card']);
const GATES = Object.freeze(['ask', 'go']);
const ID_RE = /^st-[a-z0-9]{4,40}$/;
const STAGE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const KIND_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const LIMIT = { title: 200, idea: 4000, logline: 600, name: 120, label: 200, stageTitle: 160, stages: 60, assets: 2000, cast: 40, outputs: 40, params: 20000 };

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const nowIso = () => new Date().toISOString();
const clip = (s, n) => { const t = String(s == null ? '' : s).trim(); return t.length > n ? t.slice(0, n) : t; };
const newId = (prefix) => `${prefix}${crypto.randomBytes(4).toString('hex')}`;

/** A stage id from a title or kind: "Book cover" → "book-cover" (unique within `taken`). */
function slug(text, taken) {
  let base = String(text || 'stage').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'stage';
  if (!/^[a-z0-9]/.test(base)) base = `s-${base}`;
  let id = base; let n = 2;
  while (taken && taken.has(id)) id = `${base}-${n++}`;
  return id;
}

function cleanParams(p) {
  if (!isObj(p)) return {};
  try { const s = JSON.stringify(p); if (s.length > LIMIT.params) return {}; return JSON.parse(s); } catch (_) { return {}; }
}

/** Make a stage list safe: ids unique, needs only to earlier-known stages, no cycles (a cycle's back edge is dropped). */
function normalizeStages(list, opts) {
  const o = opts || {};
  const out = [];
  const taken = new Set();
  for (const raw of (Array.isArray(list) ? list : []).slice(0, LIMIT.stages)) {
    if (!isObj(raw)) continue;
    const kind = KIND_RE.test(String(raw.kind || '')) ? String(raw.kind) : null;
    if (!kind) continue;
    let id = STAGE_ID_RE.test(String(raw.id || '')) && !taken.has(String(raw.id)) ? String(raw.id) : slug(raw.id || raw.title || kind, taken);
    taken.add(id);
    const state = STAGE_STATES.includes(raw.state) ? raw.state : 'waiting';
    const s = {
      id, kind, title: clip(raw.title || kind, LIMIT.stageTitle), needs: Array.isArray(raw.needs) ? raw.needs.map(String) : [],
      params: cleanParams(raw.params), gate: GATES.includes(raw.gate) ? raw.gate : (o.defaultGate ? o.defaultGate(kind, raw) : 'go'),
      state, progress: typeof raw.progress === 'number' && isFinite(raw.progress) ? Math.max(0, Math.min(1, raw.progress)) : (state === 'done' ? 1 : 0),
      started_at: raw.started_at || null, ended_at: raw.ended_at || null,
      error: isObj(raw.error) && raw.error.code ? { code: clip(raw.error.code, 60), message: clip(raw.error.message, 600), todo: raw.error.todo ? clip(raw.error.todo, 400) : undefined } : null,
      outputs: Array.isArray(raw.outputs) ? raw.outputs.map(String).slice(0, 500) : [],
      attempts: Number.isInteger(raw.attempts) && raw.attempts >= 0 ? raw.attempts : 0,
    };
    if (raw.approved === true) s.approved = true;
    if (raw.step) s.step = clip(raw.step, 80);
    if (isObj(raw.memo)) s.memo = cleanParams(raw.memo); // what a kind remembered for a retry / a restart (st-kinds ctx.remember)
    if (raw.notes) s.notes = clip(raw.notes, 600);
    if (raw.waiting_for) s.waiting_for = clip(raw.waiting_for, 40);
    if (raw.gate_by) s.gate_by = raw.gate_by === 'you' ? 'you' : 'default';
    if (typeof raw.est_s === 'number' && isFinite(raw.est_s) && raw.est_s >= 0) s.est_s = Math.round(raw.est_s);
    out.push(s);
  }
  const ids = new Set(out.map((s) => s.id));
  for (const s of out) s.needs = [...new Set(s.needs.filter((n) => ids.has(n) && n !== s.id))];
  // drop the edges that close a cycle (depth-first; the first-seen order wins)
  const byId = new Map(out.map((s) => [s.id, s]));
  const mark = new Map(); // id -> 1 visiting, 2 done
  const visit = (s) => {
    mark.set(s.id, 1);
    s.needs = s.needs.filter((n) => {
      const m = mark.get(n);
      if (m === 1) return false; // back edge → cycle
      if (!m) visit(byId.get(n));
      return true;
    });
    mark.set(s.id, 2);
  };
  for (const s of out) if (!mark.get(s.id)) visit(s);
  return out;
}

/** Does the stage list (as given, before normalising) contain a cycle or a need to a missing stage? */
function checkDag(list) {
  const stages = (Array.isArray(list) ? list : []).filter(isObj);
  const ids = new Set(stages.map((s) => String(s.id)));
  const missing = [];
  for (const s of stages) for (const n of (Array.isArray(s.needs) ? s.needs : [])) if (!ids.has(String(n))) missing.push(`${s.id}→${n}`);
  const byId = new Map(stages.map((s) => [String(s.id), s]));
  const mark = new Map();
  let cycle = null;
  const visit = (id, trail) => {
    if (cycle) return;
    mark.set(id, 1);
    const s = byId.get(id);
    for (const n of (s && Array.isArray(s.needs) ? s.needs : []).map(String)) {
      if (!byId.has(n)) continue;
      if (mark.get(n) === 1) { cycle = trail.concat(id, n); return; }
      if (!mark.get(n)) visit(n, trail.concat(id));
    }
    mark.set(id, 2);
  };
  for (const id of byId.keys()) if (!mark.get(id)) visit(id, []);
  return { ok: !cycle && !missing.length, cycle, missing };
}

/** The stages in an order where each comes after the ones it needs (stable: the list order otherwise). */
function topoOrder(stages) {
  const byId = new Map(stages.map((s) => [s.id, s]));
  const seen = new Set(); const out = [];
  const visit = (s) => { if (!s || seen.has(s.id)) return; seen.add(s.id); for (const n of s.needs) visit(byId.get(n)); out.push(s); };
  for (const s of stages) visit(s);
  return out;
}

function normalizeAsset(a) {
  if (!isObj(a)) return null;
  const kind = ASSET_KINDS.includes(a.kind) ? a.kind : null;
  if (!kind) return null;
  const out = { id: /^as-[a-z0-9]{4,40}$/.test(String(a.id || '')) ? String(a.id) : newId('as-'), kind, stage_id: a.stage_id ? String(a.stage_id) : null, label: clip(a.label || kind, LIMIT.label), at: a.at || nowIso(), used_in: Array.isArray(a.used_in) ? [...new Set(a.used_in.map(String))].slice(0, 100) : [] };
  if (typeof a.path === 'string' && a.path.trim()) out.path = a.path.trim();
  if (isObj(a.ref) && a.ref.tab) out.ref = { tab: clip(a.ref.tab, 40), id: a.ref.id == null ? null : clip(a.ref.id, 200) };
  if (isObj(a.meta)) out.meta = cleanParams(a.meta);
  return out;
}

function normalizePlan(p) {
  const plan = isObj(p) ? p : {};
  const out = {
    logline: clip(plan.logline, LIMIT.logline),
    cast: (Array.isArray(plan.cast) ? plan.cast : []).filter((c) => isObj(c) || typeof c === 'string').slice(0, LIMIT.cast).map((c) => (typeof c === 'string' ? { name: clip(c, LIMIT.name) } : Object.assign({ name: clip(c.name, LIMIT.name) }, c.avatar_id ? { avatar_id: clip(c.avatar_id, 80) } : {}, c.role ? { role: clip(c.role, 200) } : {}))).filter((c) => c.name),
    outputs: (Array.isArray(plan.outputs) ? plan.outputs : []).slice(0, LIMIT.outputs).map((x) => (typeof x === 'string' ? clip(x, 80) : isObj(x) ? cleanParams(x) : null)).filter(Boolean),
  };
  for (const k of ['genre', 'tone', 'method', 'winner', 'note']) if (plan[k]) out[k] = clip(plan[k], k === 'note' ? 600 : 120);
  if (isObj(plan.channel)) out.channel = cleanParams(plan.channel);
  if (plan.channel_id) out.channel_id = clip(plan.channel_id, 80);
  if (plan.by && ['you', 'ai', 'template'].includes(plan.by)) out.by = plan.by;
  if (Array.isArray(plan.who)) out.who = plan.who.map((w) => clip(w, 20)).slice(0, 4);
  return out;
}

/** Make a whole project safe to keep (unknown keys dropped, states valid, the DAG sound). */
function normalizeProject(p, opts) {
  const raw = isObj(p) ? p : {};
  const stages = normalizeStages(raw.stages, opts);
  const assets = (Array.isArray(raw.assets) ? raw.assets : []).map(normalizeAsset).filter(Boolean).slice(-LIMIT.assets);
  const out = {
    id: String(raw.id), title: clip(raw.title, LIMIT.title) || 'Untitled project', idea: clip(raw.idea, LIMIT.idea), template: raw.template ? clip(raw.template, 60) : null,
    created_at: raw.created_at || nowIso(), updated_at: raw.updated_at || nowIso(),
    state: PROJECT_STATES.includes(raw.state) ? raw.state : 'draft',
    plan: normalizePlan(raw.plan), stages, assets,
  };
  if (raw.title_by === 'you' || raw.title_by === 'ai') out.title_by = raw.title_by;
  if (isObj(raw.proposal)) out.proposal = { by: clip(raw.proposal.by || 'ai', 20), at: raw.proposal.at || nowIso(), title: clip(raw.proposal.title, LIMIT.title), plan: normalizePlan(raw.proposal.plan), stages: normalizeStages(raw.proposal.stages, opts) };
  if (raw.stopped === true) out.stopped = true;
  if (Number.isInteger(raw.rev)) out.rev = raw.rev;
  return out;
}

function createStore(opts) {
  const o = opts || {};
  const root = o.root;
  if (!root) throw new Error('st-store needs a root folder');
  const log = (k, d) => { try { if (o.log) o.log(k, d); } catch (_) {} };
  const defaultGate = o.defaultGate || null;
  const cache = new Map(); // id -> project (the one in memory is the truth; writes go straight to disk)
  const subs = new Set();
  let listed = false;

  const dir = (id) => path.join(root, id);
  const file = (id) => path.join(dir(id), 'project.json');
  const assetsDir = (id) => path.join(dir(id), 'assets');
  function emit(what, data) { for (const fn of subs) { try { fn(what, data); } catch (_) {} } }

  function readFile(id) {
    for (const f of [file(id), `${file(id)}.bak`]) {
      try { const p = JSON.parse(fs.readFileSync(f, 'utf8')); if (isObj(p) && p.id === id) return normalizeProject(p, { defaultGate }); } catch (_) {}
    }
    return null;
  }
  function write(p) {
    fs.mkdirSync(dir(p.id), { recursive: true });
    const f = file(p.id);
    const tmp = `${f}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(p, null, 2));
    try { if (fs.existsSync(f)) fs.copyFileSync(f, `${f}.bak`); } catch (_) {}
    fs.renameSync(tmp, f);
  }
  function loadAll() {
    if (listed) return;
    listed = true;
    let names = [];
    try { names = fs.readdirSync(root); } catch (_) { names = []; }
    for (const n of names) {
      if (!ID_RE.test(n) || cache.has(n)) continue;
      const p = readFile(n);
      if (p) cache.set(n, p); else log('st-store', { step: 'read', id: n, outcome: 'unreadable', severity: 'warn' });
    }
  }

  function get(id) {
    const k = String(id || '');
    if (!ID_RE.test(k)) return null;
    if (!cache.has(k)) { const p = readFile(k); if (!p) return null; cache.set(k, p); }
    return cache.get(k);
  }
  function list() { loadAll(); return [...cache.values()].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at))); }

  function commit(p, what) {
    p.updated_at = nowIso();
    p.rev = (p.rev || 0) + 1;
    write(p);
    cache.set(p.id, p);
    emit(what || 'project', { id: p.id, state: p.state });
    return p;
  }

  function create(input) {
    const i = isObj(input) ? input : {};
    fs.mkdirSync(root, { recursive: true });
    let id = newId('st-');
    while (fs.existsSync(dir(id))) id = newId('st-');
    const p = normalizeProject({ id, title: i.title || '', idea: i.idea || '', template: i.template || null, plan: i.plan, stages: i.stages, state: 'draft' }, { defaultGate });
    if (!clip(i.title, LIMIT.title)) p.title = autoTitle(p.idea); else p.title_by = 'you';
    fs.mkdirSync(assetsDir(id), { recursive: true });
    commit(p, 'created');
    log('st-store', { step: 'create', id, stages: p.stages.length });
    return p;
  }

  /** Change a project with fn(p) (in place); the result is normalised and saved. Returns the saved project. */
  function update(id, fn, what) {
    const p = get(id);
    if (!p) return null;
    const draft = JSON.parse(JSON.stringify(p));
    const r = fn(draft);
    if (r === false) return p; // nothing to change
    const next = normalizeProject(draft, { defaultGate });
    next.id = p.id; next.created_at = p.created_at; next.rev = p.rev;
    return commit(next, what);
  }

  /** Add assets made by a stage; returns their new ids. */
  function addAssets(id, stageId, assets) {
    const ids = [];
    update(id, (p) => {
      for (const a of (Array.isArray(assets) ? assets : [])) {
        const n = normalizeAsset(Object.assign({}, a, { id: undefined, stage_id: stageId, at: nowIso() }));
        if (!n) continue;
        p.assets.push(n); ids.push(n.id);
      }
    }, 'assets');
    return ids;
  }

  function remove(id) {
    const p = get(id);
    if (!p) return { ok: false, error: 'NOT_FOUND' };
    const to = path.join(root, '.removed', `${p.id}-${Date.now()}`);
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      try { fs.renameSync(dir(p.id), to); } catch (_) { fs.cpSync(dir(p.id), to, { recursive: true }); fs.rmSync(dir(p.id), { recursive: true, force: true }); }
    } catch (e) { log('st-store', { step: 'remove', id: p.id, outcome: 'error', severity: 'warn' }); return { ok: false, error: 'REMOVE_FAILED' }; }
    cache.delete(p.id);
    emit('removed', { id: p.id });
    log('st-store', { step: 'remove', id: p.id });
    return { ok: true, moved_to: to };
  }

  return {
    root, dir, assetsDir, get, list, create, update, addAssets, remove, commit,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    reload() { cache.clear(); listed = false; loadAll(); },
  };
}

/** A first title from the idea's first words (the user can change it; then it is theirs). */
function autoTitle(idea) {
  const t = String(idea || '').replace(/\s+/g, ' ').trim();
  if (!t) return 'Untitled project';
  const first = t.split(/[—–.!?;:\n]| - /)[0].trim() || t;
  const words = first.split(' ').slice(0, 8).join(' ');
  return (words.length > 60 ? `${words.slice(0, 59)}…` : words.replace(/[\s,(\["'“‘-]+$/, '') || words).replace(/^./, (c) => c.toUpperCase());
}

module.exports = { createStore, normalizeProject, normalizeStages, normalizeAsset, normalizePlan, checkDag, topoOrder, slug, autoTitle, PROJECT_STATES, STAGE_STATES, ASSET_KINDS, GATES, ID_RE, STAGE_ID_RE };
