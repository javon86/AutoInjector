'use strict';
/*
 * st-main.js — 🎛️ Studio in the main process: the projects (st-store.js), the runner (st-flow.js), the stage kinds
 * (st-kinds.js, when it is in this build) and every st:* IPC channel the 🎛️ Studio tab (st-studio.js), 🎩 Alfred and the
 * 📱 phone (st-phone.js) use. main.js only calls installStudio({...}) inside a try/catch, like 📺 / 🧑‍🎨.
 *
 *   st:list                      → { projects:[summary] }
 *   st:get        { id }         → { project (with estimates, time left, kind titles), kinds }
 *   st:create     { idea, title?, template? }      a draft project (a template's stages, if one was picked)
 *   st:plan       { id? | idea, template?, who?, wait? }   🧠 plan with the 3 AIs (st-kinds plan; else the template
 *                                that fits) → a job; the plan goes in, or — when the user already edited theirs — is
 *                                offered as a proposal next to it (the user's own plan is never overwritten)
 *   st:save       { id, title?, idea?, plan?, stages?, use_proposal?, drop_proposal? }   the user's edits
 *   st:run · st:pause {now?} · st:stop · st:approve {stage, always?} · st:retry {stage} · st:skip {stage} · st:remove
 *   st:assets     { id, kind?, stage? }   the project's asset library (which stage made each, where it is used)
 *   st:open       { id, asset }   open an asset: a file in the system viewer, or the workshop tab it lives in
 *   st:templates  → { templates, kinds }      st:status { id? } → what is running / needs you
 *   event 'st:event' { type, id, state, stage?, stage_state?, progress?, step?, job? } — codes and numbers only
 * Logs: ids, kinds, states, codes and numbers — never a title, an idea, a plan or a path the user named.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const storeLib = require('./st-store');
const flowLib = require('./st-flow');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const SAFE_OPEN = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'webm', 'mov', 'mkv', 'mp3', 'wav', 'ogg', 'm4a', 'flac', 'pdf', 'epub', 'docx', 'txt', 'md', 'json', 'srt', 'vtt', 'svg', 'html']);
const TABS = new Set(['main', 'akowe', 'images', 'video', 'youtube', 'avatars', 'studio']);
function fileUrl(p, v) { try { return p ? `${pathToFileURL(p).href}${v ? `?v=${encodeURIComponent(v)}` : ''}` : null; } catch (_) { return null; } }

/** st-kinds.js (the links work) — loaded when it is in this build. Any of these shapes:
 *  module.createKinds(deps) → { kinds, templates?, plan? }  ·  module.kinds / module.templates / module.plan */
function loadKinds(h, log) {
  let mod = null;
  if (h.kindsModule === false || process.env.AUTOINJECTOR_ST_DEMO === '1') return { found: false, kinds: null, templates: null, plan: null, workshopRef: null, inputsOf: null }; // tests: the demo kinds only
  try { mod = require('./st-kinds'); } catch (e) {
    if (!(e && e.code === 'MODULE_NOT_FOUND' && /st-kinds/.test(String(e.message)))) log('st-main', { step: 'kinds-load', outcome: 'error', severity: 'warn' });
    mod = null;
  }
  let made = null;
  if (mod && typeof mod.createKinds === 'function') {
    try { made = mod.createKinds(h.kindsDeps || {}) || null; } catch (_) { log('st-main', { step: 'kinds-create', outcome: 'error', severity: 'warn' }); made = null; }
  }
  const src = made || mod || {};
  const kinds = isObj(src.kinds) ? src.kinds : null;
  const templates = src.templates || (mod && mod.templates) || null;
  let plan = typeof src.plan === 'function' ? src.plan : null;
  const pp = typeof src.planProject === 'function' ? src.planProject : null;
  const toStages = typeof src.planToStages === 'function' ? src.planToStages : mod && typeof mod.planToStages === 'function' ? mod.planToStages : null;
  if (!plan && pp) { // st-kinds: planProject(idea, {template, ais, signal, onProgress}) → {ok, plan, method, winner_label, message}; planToStages(plan)
    plan = async ({ idea, template, who, signal, step }) => {
      const r = await pp(idea, { template: template || undefined, ais: who || undefined, signal, onProgress: (x) => { try { step(x && x.step); } catch (_) {} } });
      if (!r || r.ok === false) return r || { ok: false, error: 'NO_PLAN' };
      const pl = isObj(r.plan) ? r.plan : {};
      return { ok: true, title: pl.title || '', template: template || null, plan: Object.assign({}, pl, { method: r.method, winner: r.winner_label, note: r.message }), stages: toStages ? toStages(pl) : (Array.isArray(r.stages) ? r.stages : []) };
    };
  }
  const workshopRef = typeof src.workshopRef === 'function' ? src.workshopRef : mod && typeof mod.workshopRef === 'function' ? mod.workshopRef : null;
  const inputsOf = typeof src.inputsOf === 'function' ? src.inputsOf : mod && typeof mod.inputsOf === 'function' ? mod.inputsOf : null;
  return { found: !!mod, kinds, templates, plan, workshopRef, inputsOf };
}

/** Templates in any of: [{id,title,description,stages}] · {id: {title, stages}} · a function → one of those. */
function templateList(t) {
  let v = t;
  try { if (typeof v === 'function') v = v(); } catch (_) { v = null; }
  if (isObj(v) && !Array.isArray(v)) v = Object.entries(v).map(([id, x]) => Object.assign({ id }, isObj(x) ? x : {}));
  if (!Array.isArray(v)) return null;
  const out = v.filter((x) => isObj(x) && x.id && Array.isArray(x.stages)).map((x) => ({ id: String(x.id), title: String(x.title || x.id).slice(0, 120), description: String(x.description || x.about || '').slice(0, 400), stages: x.stages }));
  return out.length ? out : null;
}

function installStudio(h) {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; return h.ipcMain.handle(ch, fn); } };
  const log = (k, d) => { try { h.logEvent(k, d); } catch (_) {} };
  const broadcast = (p) => { try { h.broadcast('st:event', p); } catch (_) {} };
  const root = typeof h.root === 'function' ? h.root() : h.root;

  // ---------------- the kinds: st-kinds.js; the demo set only when asked (tests / AUTOINJECTOR_ST_DEMO=1)
  const loaded = loadKinds(h, log);
  const demo = h.demoKinds || process.env.AUTOINJECTOR_ST_DEMO === '1' ? flowLib.demoKinds({ ms: Number(process.env.AUTOINJECTOR_ST_DEMO_MS) || 40 }) : null;
  const kinds = Object.assign({}, demo || {}, h.kinds || {}, loaded.kinds || {});
  const templates = () => templateList(h.templates) || templateList(loaded.templates) || flowLib.FALLBACK_TEMPLATES;
  log('st-main', { step: 'kinds', found: loaded.found, kinds: Object.keys(kinds).length, demo: !!demo });

  let flow = null;
  const store = storeLib.createStore({ root, log, defaultGate: (k, raw) => (flow ? flow.defaultGate(k, raw) : (flowLib.PUBLIC_KINDS.has(k) ? 'ask' : 'go')) });
  flow = flowLib.createFlow({ store, kinds, log, inputsOf: loaded.inputsOf, broadcast: (p) => { broadcast(p); onFlowEvent(p); }, isIdle: h.isIdle, idleCheckMs: h.idleCheckMs });

  // 🎩 "needs you" → Alfred's notice (and the 📱 alerts read st:status)
  function onFlowEvent(p) {
    if (!p || p.type !== 'needs_you' || typeof h.notice !== 'function') return;
    const proj = store.get(p.id); const s = proj && proj.stages.find((x) => x.id === p.stage);
    if (!proj || !s) return;
    const what = p.why === 'review' ? 'look at' : 'say go ahead for';
    try { h.notice(`st:${p.id}:${p.stage}`, `🎛️ Studio — “${proj.title}” needs you: ${what} “${s.title}”.`); } catch (_) {}
  }

  const NOT_FOUND = { ok: false, error: 'NOT_FOUND', message: 'That project was not found.' };
  const need = (p) => store.get(String(p.id || p.project || ''));
  const safe = (fn) => async (_e, p) => {
    try { return await fn(isObj(p) ? p : {}); }
    catch (e) { log('st-main', { step: 'ipc', outcome: (e && e.code) || 'error', severity: 'warn' }); return { ok: false, error: 'ERROR', message: 'Something went wrong on my side.' }; }
  };
  const kindList = () => Object.entries(kinds).map(([kind, k]) => ({ kind, title: (k && k.title) || kind, available: !!(k && typeof k.run === 'function'), gate: flow.defaultGate(kind), public: !!(k && (k.public || flowLib.PUBLIC_KINDS.has(kind))), gpu: !!(k && k.gpu), inputs: (k && Array.isArray(k.inputs) ? k.inputs : []) }))
    .concat(['plan', 'cast', 'faces', 'story', 'collection', 'cover', 'pictures', 'trailer', 'voice', 'episode', 'series', 'shorts', 'card', 'upload', 'export'].filter((k) => !kinds[k]).map((kind) => ({ kind, title: kind, available: false, gate: flow.defaultGate(kind), public: flowLib.PUBLIC_KINDS.has(kind), gpu: false, inputs: [] })));
  /** "open in workshop": st-kinds workshopRef(asset) → {tab, id?, …}; else the asset's own ref */
  function workshop(a) {
    let r = null;
    if (loaded.workshopRef) { try { r = loaded.workshopRef(a); } catch (_) { r = null; } }
    if (!r && a.ref && a.ref.tab) r = Object.assign({}, a.ref);
    return r && TABS.has(r.tab) && r.tab !== 'main' ? r : null;
  }
  function decorated(p) {
    const d = flow.decorate(p);
    const v = p.updated_at;
    d.assets = d.assets.map((a) => Object.assign({}, a, { workshop: workshop(a) }, a.path ? { url: fileUrl(a.path, v), exists: (() => { try { return fs.existsSync(a.path); } catch (_) { return false; } })() } : {}));
    d.folder = store.dir(p.id);
    return d;
  }
  function stagesFromTemplate(id) {
    const t = templates().find((x) => x.id === id);
    return t ? JSON.parse(JSON.stringify(t.stages)) : null;
  }

  // ---------------- planning (a job: the 3 AIs can take minutes)
  const jobs = new Map();
  function applyPlan(id, r, who) {
    return store.update(id, (p) => {
      const userOwns = p.plan.by === 'you' && p.stages.length > 0;
      const stages = Array.isArray(r.stages) ? r.stages : [];
      const plan = Object.assign({}, isObj(r.plan) ? r.plan : {}, { by: r.plan && r.plan.by === 'template' ? 'template' : 'ai', who: who || undefined });
      if (userOwns || p.state !== 'draft') {
        p.proposal = { by: plan.by, at: new Date().toISOString(), title: r.title || '', plan, stages };
        return;
      }
      p.plan = Object.assign({}, plan, {
        logline: p.plan.logline && p.plan.by === 'you' ? p.plan.logline : plan.logline,
        cast: p.plan.cast.length && p.plan.by === 'you' ? p.plan.cast : plan.cast,
      });
      if (stages.length) p.stages = stages;
      if (r.template) p.template = String(r.template);
      if (r.title && p.title_by !== 'you') { p.title = String(r.title); p.title_by = 'ai'; }
      delete p.proposal;
    }, 'plan');
  }
  function startPlan(p, o) {
    const job = { job: `pl-${crypto.randomBytes(4).toString('hex')}`, id: p.id, state: 'running', step: 'starting', started_at: new Date().toISOString(), ctl: new AbortController() };
    jobs.set(job.job, job);
    const step = (s) => { job.step = String(s || '').slice(0, 60); broadcast({ type: 'plan', job: job.job, id: p.id, state: 'running', step: job.step }); };
    job.promise = (async () => {
      let r = null;
      const t0 = Date.now();
      try {
        if (loaded.plan && o.ai !== false) {
          step('asking');
          r = await loaded.plan({ idea: p.idea, template: o.template || p.template || null, project: JSON.parse(JSON.stringify(p)), who: o.who || null, signal: job.ctl.signal, step, templates: templates() });
        }
        if (!r || r.ok === false) {
          if (r && r.ok === false) log('st-main', { step: 'plan-ai', id: p.id, outcome: String(r.error || 'failed').slice(0, 40), severity: 'warn' });
          const aiFailed = !!r;
          r = Object.assign(flowLib.simplePlan(p.idea, o.template || p.template, templates()), aiFailed ? { note: 'The AIs could not plan it just now, so this plan comes from the template that fits best — change anything you like.' } : {});
        }
      } catch (e) {
        log('st-main', { step: 'plan', id: p.id, outcome: (e && e.code) || 'error', severity: 'warn' });
        r = Object.assign(flowLib.simplePlan(p.idea, o.template || p.template, templates()), { note: 'The AIs could not plan it just now, so this plan comes from the template that fits best — change anything you like.' });
      }
      const saved = applyPlan(p.id, r, o.who);
      const res = saved ? { ok: true, id: p.id, proposal: !!saved.proposal, note: r.note || null, project: decorated(saved) } : NOT_FOUND;
      job.state = res.ok ? 'done' : 'failed'; job.result = res; job.ended_at = new Date().toISOString();
      log('st-main', { step: 'plan', id: p.id, ok: !!res.ok, stages: saved ? saved.stages.length : 0, proposal: !!(saved && saved.proposal), secs: Math.round((Date.now() - t0) / 1000) });
      broadcast({ type: 'plan', job: job.job, id: p.id, state: job.state, ok: !!res.ok, proposal: res.proposal });
      for (const [k, j] of jobs) if (j.state !== 'running' && jobs.size > 30) jobs.delete(k);
      return res;
    })();
    return job;
  }

  // ================================================================ IPC
  ipcMain.handle('st:list', safe(() => ({ ok: true, projects: store.list().map((p) => flow.summary(p)), folder: root })));
  ipcMain.handle('st:get', safe((p) => { const x = need(p); return x ? { ok: true, project: decorated(x), kinds: kindList() } : NOT_FOUND; }));
  ipcMain.handle('st:templates', safe(() => ({ ok: true, templates: templates().map((t) => Object.assign({}, t, { stages: t.stages })), kinds: kindList(), kinds_found: loaded.found })));
  ipcMain.handle('st:status', safe((p) => (p.id ? flow.status(String(p.id)) : Object.assign(flow.status(), { planning: [...jobs.values()].filter((j) => j.state === 'running').map((j) => ({ job: j.job, id: j.id, step: j.step })) }))));

  ipcMain.handle('st:create', safe((p) => {
    const idea = String(p.idea || '').trim();
    const template = p.template ? String(p.template) : null;
    if (!idea && !template && !p.title) return { ok: false, error: 'NO_IDEA', message: 'Describe the idea first (one or two sentences are enough).' };
    let stages = null;
    if (template) { stages = stagesFromTemplate(template); if (!stages) return { ok: false, error: 'NO_TEMPLATE', message: 'That template was not found.' }; }
    const x = store.create({ idea, title: p.title, template, stages: stages || [], plan: stages ? { by: 'template', outputs: stages.map((s) => s.kind) } : undefined });
    return { ok: true, created: true, project: decorated(x) };
  }));

  ipcMain.handle('st:plan', safe(async (p) => {
    let x = p.id ? need(p) : null;
    if (p.id && !x) return NOT_FOUND;
    if (!x) {
      const idea = String(p.idea || '').trim();
      if (!idea) return { ok: false, error: 'NO_IDEA', message: 'Describe the idea first (one or two sentences are enough).' };
      x = store.create({ idea, title: p.title, template: p.template || null });
    } else if (p.idea && String(p.idea).trim() && String(p.idea).trim() !== x.idea) {
      x = store.update(x.id, (q) => { q.idea = String(p.idea).trim(); });
    }
    if (x.state === 'running') return { ok: false, error: 'RUNNING', message: 'Pause the project before planning it again.' };
    if ([...jobs.values()].some((j) => j.id === x.id && j.state === 'running')) return { ok: false, error: 'BUSY', message: 'It is being planned already.' };
    const who = Array.isArray(p.who) ? p.who.filter((w) => ['chatgpt', 'claude', 'gemini', 'local'].includes(w)) : null;
    const job = startPlan(x, { template: p.template || null, who, ai: p.ai });
    if (p.wait) return job.promise;
    return { ok: true, started: true, job: job.job, id: x.id };
  }));
  ipcMain.handle('st:plan-status', safe((p) => { const j = jobs.get(String(p.job || p.job_id || '')); return j ? { ok: true, job: j.job, id: j.id, state: j.state, step: j.step, result: j.state === 'running' ? null : j.result } : { ok: false, error: 'NO_JOB', message: 'That planning job was not found.' }; }));

  ipcMain.handle('st:save', safe((p) => {
    const x = need(p);
    if (!x) return NOT_FOUND;
    const body = isObj(p.project) ? p.project : p;
    if (body.use_proposal) {
      if (!x.proposal) return { ok: false, error: 'NO_PROPOSAL', message: 'There is no other plan to use.' };
      if (x.stages.some((s) => flow.isRunning(x.id, s.id))) return { ok: false, error: 'RUNNING', message: 'Stop the project before switching to the other plan.' };
      const q = store.update(x.id, (q) => { q.plan = Object.assign({}, q.proposal.plan); q.stages = q.proposal.stages; if (q.proposal.title && q.title_by !== 'you') q.title = q.proposal.title; delete q.proposal; if (q.state !== 'running') q.state = 'draft'; }, 'saved');
      return { ok: true, project: decorated(q) };
    }
    if (Array.isArray(body.stages)) {
      const dag = storeLib.checkDag(body.stages);
      if (dag.cycle) return { ok: false, error: 'CYCLE', message: 'Those steps wait for each other in a circle — one of them must come first.' };
      const ids = new Set(body.stages.map((s) => isObj(s) && String(s.id)));
      const gone = x.stages.filter((s) => !ids.has(s.id) && flow.isRunning(x.id, s.id));
      if (gone.length) return { ok: false, error: 'RUNNING', message: 'A step you removed is working right now — stop the project first.' };
    }
    const q = store.update(x.id, (q) => {
      if (typeof body.title === 'string' && body.title.trim() && body.title.trim() !== q.title) { q.title = body.title.trim(); q.title_by = 'you'; }
      if (typeof body.idea === 'string' && body.idea.trim()) q.idea = body.idea.trim();
      if (isObj(body.plan)) q.plan = Object.assign({}, q.plan, body.plan, { by: 'you' });
      if (body.drop_proposal) delete q.proposal;
      if (Array.isArray(body.stages)) {
        const old = new Map(q.stages.map((s) => [s.id, s]));
        q.stages = body.stages.filter(isObj).map((n) => {
          const o = old.get(String(n.id));
          const keepGate = ['ask', 'go'].includes(n.gate) ? n.gate : undefined;
          if (!o || o.kind !== n.kind) return { id: n.id, kind: n.kind, title: n.title, needs: n.needs, params: n.params, gate: keepGate, gate_by: keepGate ? 'you' : undefined };
          return Object.assign({}, o, {
            title: n.title != null ? n.title : o.title, needs: Array.isArray(n.needs) ? n.needs : o.needs, params: isObj(n.params) ? n.params : o.params,
            gate: keepGate || o.gate, gate_by: keepGate && keepGate !== o.gate ? 'you' : o.gate_by,
          });
        });
        if (isObj(q.plan) && q.plan.by !== 'you') q.plan.by = 'you';
      }
      if (q.state === 'done' && q.stages.some((s) => !['done', 'skipped'].includes(s.state))) q.state = 'paused';
    }, 'saved');
    log('st-main', { step: 'save', id: x.id, stages: q.stages.length });
    return { ok: true, project: decorated(q) };
  }));

  const ctl = (fn) => safe((p) => { const r = fn(p); return r && r.project ? Object.assign({}, r, { project: decorated(r.project) }) : r; });
  ipcMain.handle('st:run', ctl((p) => flow.run(String(p.id || ''))));
  ipcMain.handle('st:pause', ctl((p) => flow.pause(String(p.id || ''), { now: p.now === true })));
  ipcMain.handle('st:stop', ctl((p) => flow.stop(String(p.id || ''))));
  ipcMain.handle('st:approve', ctl((p) => flow.approve(String(p.id || ''), p.stage, { always: p.always === true })));
  ipcMain.handle('st:retry', ctl((p) => flow.retry(String(p.id || ''), p.stage)));
  ipcMain.handle('st:skip', ctl((p) => flow.skip(String(p.id || ''), p.stage)));
  ipcMain.handle('st:remove', safe((p) => {
    const x = need(p);
    if (!x) return NOT_FOUND;
    if (flow.isRunning(x.id)) return { ok: false, error: 'RUNNING', message: 'Stop the project first (⏹), then remove it.' };
    return store.remove(x.id);
  }));

  ipcMain.handle('st:assets', safe((p) => {
    const x = need(p);
    if (!x) return NOT_FOUND;
    const d = decorated(x);
    const title = new Map(x.stages.map((s) => [s.id, s.title]));
    let list = d.assets;
    if (p.kind) list = list.filter((a) => a.kind === String(p.kind));
    if (p.stage) list = list.filter((a) => a.stage_id === String(p.stage));
    return { ok: true, id: x.id, assets: list.map((a) => Object.assign({}, a, { stage_title: title.get(a.stage_id) || null, used_in_titles: a.used_in.map((s) => title.get(s)).filter(Boolean) })), kinds: storeLib.ASSET_KINDS };
  }));
  ipcMain.handle('st:open', safe(async (p) => {
    const x = need(p);
    if (!x) return NOT_FOUND;
    const a = x.assets.find((y) => y.id === String(p.asset || p.asset_id || ''));
    if (!a) return { ok: false, error: 'NO_ASSET', message: 'That asset was not found.' };
    const w = workshop(a);
    if (w && p.file !== true) {
      try { if (h.showTab) h.showTab(w.tab, w); } catch (_) {}
      const ref = Object.assign({}, w); delete ref.path;
      return { ok: true, tab: w.tab, ref, message: 'Opened it in its workshop tab.' };
    }
    if (!a.path) return { ok: false, error: 'NO_FILE', message: 'That asset has no file on this PC.' };
    const ext = (/\.([a-z0-9]+)$/i.exec(a.path) || [])[1];
    if (!ext || !SAFE_OPEN.has(ext.toLowerCase())) return { ok: false, error: 'NOT_ALLOWED', message: 'I only open pictures, videos, sounds and documents.' };
    if (!fs.existsSync(a.path)) return { ok: false, error: 'MISSING', message: 'That file is no longer there.' };
    if (typeof h.openPath !== 'function') return { ok: false, error: 'NO_OPEN' };
    const err = await h.openPath(a.path);
    return err ? { ok: false, error: 'OPEN_FAILED', message: 'I couldn\'t open that file.' } : { ok: true, opened: true };
  }));

  try { flow.start(); } catch (_) { log('st-main', { step: 'start', outcome: 'error', severity: 'warn' }); }
  return { handlers, store, flow, kinds, templates, call: (ch, p) => (handlers[ch] ? handlers[ch]({}, p || {}) : { ok: false, error: 'NO_CHANNEL' }), dispose: () => flow.dispose() };
}

module.exports = { installStudio, loadKinds, templateList };
