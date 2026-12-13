'use strict';
// test/st-main.test.js — 🎛️ Studio's st:* IPC channels (st-main.js) with a fake ipcMain and a fake st-kinds.js module
// in its createKinds(deps) shape (planProject + planToStages + workshopRef + inputsOf): create from a template, 🧠 plan
// (and the plan offered as a proposal once the user changed theirs), save (cycles refused), run → done, approve,
// assets + "open in workshop", status, remove, and no text in the logs. With ST_KINDS=<path to a real st-kinds.js>,
// the same checks also load that file (its templates, kinds and planner shape).
//      node test/st-main.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(15); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'st-main-'));
const flowLib = require('../st-flow');

// ---- a fake st-kinds.js (the links contract), served for require('./st-kinds')
const kindsCalls = { deps: null, plan: 0 };
const fakeKindsMod = {
  createKinds(deps) {
    kindsCalls.deps = deps;
    const demo = flowLib.demoKinds({ ms: 5 });
    return {
      kinds: demo,
      templates: [{ id: 'story-book', title: 'Story → book + cover + trailer', about: 'A story, a cover, a trailer.', outputs: [], stages: [{ id: 'story', kind: 'story', title: 'Story', needs: [] }, { id: 'cover', kind: 'cover', title: 'Cover', needs: ['story'] }, { id: 'upload', kind: 'upload', title: 'Upload', needs: ['cover'], gate: 'ask' }] }],
      planProject: async (idea, o) => { kindsCalls.plan++; kindsCalls.lastAis = o.ais; o.onProgress({ step: 'pitching' }); return { ok: true, method: 'vote', winner_label: 'Claude', message: 'Claude\'s plan won.', plan: { title: 'The Keeper\'s Cat', logline: 'A cat keeps the light burning.', cast: [{ name: 'Mara', role: 'keeper' }], outputs: [{ kind: 'book' }, { kind: 'cover' }] } }; },
      planToStages: (plan) => plan.outputs.map((o, i, a) => ({ id: o.kind, kind: o.kind === 'book' ? 'story' : o.kind, title: o.kind, needs: i ? [a[i - 1].kind] : [] })),
      workshopRef: (a) => ({ tab: a.kind === 'book' ? 'akowe' : 'images', id: 'x-1', path: a.path }),
      inputsOf: (stage, project) => project.assets.filter((x) => stage.needs.includes(x.stage_id)),
    };
  },
};
const realKinds = process.env.ST_KINDS || null;
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === './st-kinds' && parent && /st-main\.js$/.test(parent.filename)) {
    if (realKinds) return path.resolve(realKinds);
    return '__fake_st_kinds__';
  }
  return origResolve.call(this, request, parent, ...rest);
};
require.cache.__fake_st_kinds__ = { id: '__fake_st_kinds__', filename: '__fake_st_kinds__', loaded: true, exports: fakeKindsMod };

function install(extra) {
  const handlers = {}; const events = []; const logs = []; const notices = []; const opened = []; const tabs = [];
  const app = require('../st-main').installStudio(Object.assign({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    broadcast: (ch, p) => events.push({ ch, p }), logEvent: (k, d) => logs.push({ k, d }),
    root: path.join(TMP, `studio-${Math.random().toString(36).slice(2, 7)}`), isIdle: () => true,
    notice: (key, text) => notices.push({ key, text }), openPath: async (p) => { opened.push(p); return ''; }, showTab: (t) => tabs.push(t),
    kindsDeps: { log: () => {}, marker: 'deps-passed' },
  }, extra || {}));
  const call = (ch, p) => handlers[ch]({}, p);
  return { app, handlers, call, events, logs, notices, opened, tabs };
}

async function main() {
  const { app, handlers, call, events, logs, notices, opened, tabs } = install();
  console.log(`\n== the channels (${realKinds ? 'the real st-kinds.js' : 'a fake st-kinds.js'}) ==`);
  const want = ['st:list', 'st:get', 'st:create', 'st:plan', 'st:plan-status', 'st:save', 'st:run', 'st:pause', 'st:stop', 'st:approve', 'st:retry', 'st:skip', 'st:remove', 'st:assets', 'st:open', 'st:templates', 'st:status'];
  assert(want.every((c) => typeof handlers[c] === 'function') && Object.keys(handlers).length === want.length, `all ${want.length} st:* channels are there`);
  assert(realKinds ? true : kindsCalls.deps && kindsCalls.deps.marker === 'deps-passed', 'createKinds(deps) got main\'s deps');
  const t = await call('st:templates');
  assert(t.ok && t.templates.length >= 1 && t.templates[0].description && t.kinds.some((k) => k.kind === 'upload' && k.gate === 'ask'), 'templates (with their description) and kinds (upload asks first)');
  assert((await call('st:create', {})).error === 'NO_IDEA', 'create without an idea says so');

  console.log('\n== create from a template → run → approve → done ==');
  const tpl = t.templates.find((x) => x.id === 'story-book') || t.templates[0];
  const c = await call('st:create', { idea: 'PRIVATE IDEA a cozy mystery', template: tpl.id });
  assert(c.ok && c.project.stages.length === tpl.stages.length && c.project.plan.by === 'template' && c.project.state === 'draft', 'a draft with the template\'s stages');
  const id = c.project.id;
  if (!realKinds) {
    const r = await call('st:run', { id });
    assert(r.ok && r.project.state === 'running', 'st:run');
    const w = await until(async () => { const g = await call('st:get', { id }); return g.project.stages.find((s) => s.id === 'upload').state === 'needs_you' ? g.project : null; });
    assert(!!w, 'it runs by itself up to the upload, which waits for the user');
    assert(notices.some((n) => n.key === `st:${id}:upload` && /needs you/.test(n.text)), '🎩 Alfred gets a "needs you" notice');
    assert(events.some((e) => e.ch === 'st:event' && e.p.type === 'stage'), 'st:event broadcasts go out');
    const s = await call('st:status', {});
    assert(s.ok && s.needs_you.some((x) => x.id === id && x.stage === 'upload'), 'st:status lists what needs the user');
    await call('st:approve', { id, stage: 'upload' });
    const done = await until(async () => { const g = await call('st:get', { id }); return g.project.state === 'done' ? g.project : null; });
    assert(!!done && done.assets.length === 3, 'approved → done, three assets');
    const as = await call('st:assets', { id });
    const cover = as.assets.find((a) => a.kind === 'cover');
    assert(as.ok && cover.stage_title === 'Cover' && cover.workshop && cover.workshop.tab === 'images' && cover.url && /^file:/.test(cover.url), 'assets: the stage that made each, its workshop, a file URL');
    const book = as.assets.find((a) => a.kind === 'book');
    assert(book.used_in_titles.includes('Cover'), 'assets: where each is used');
    const o1 = await call('st:open', { id, asset: cover.id });
    assert(o1.ok && o1.tab === 'images' && tabs.includes('images') && !o1.ref.path, 'open → its workshop tab (no path handed back)');
    const o2 = await call('st:open', { id, asset: cover.id, file: true });
    assert(o2.ok && opened.length === 1, 'open file: true → the system viewer');
    assert((await call('st:assets', { id, kind: 'book' })).assets.every((a) => a.kind === 'book'), 'assets filter by kind');
  }

  console.log('\n== 🧠 plan, the user\'s edits, the AIs\' proposal ==');
  const pl = await call('st:plan', { idea: 'PRIVATE IDEA two', who: ['claude', 'gemini'] });
  assert(pl.ok && pl.started && pl.job, 'st:plan starts a job');
  const res = await until(async () => { const j = await call('st:plan-status', { job: pl.job }); return j.state !== 'running' ? j : null; });
  const pid = pl.id;
  if (!realKinds) {
    assert(res && res.result.ok && kindsCalls.plan === 1 && kindsCalls.lastAis.join() === 'claude,gemini', 'the planner was asked with the chosen AIs');
    const g = (await call('st:get', { id: pid })).project;
    assert(g.title === 'The Keeper\'s Cat' && g.plan.logline && g.plan.cast[0].name === 'Mara' && g.plan.winner === 'Claude' && g.stages.map((s) => s.id).join() === 'book,cover', 'the plan goes in: title, logline, cast, stages (planToStages)');
    const bad = await call('st:save', { id: pid, stages: [{ id: 'a', kind: 'story', needs: ['b'] }, { id: 'b', kind: 'cover', needs: ['a'] }] });
    assert(bad.error === 'CYCLE', 'a plan where steps wait for each other in a circle is refused plainly');
    const sv = await call('st:save', { id: pid, title: 'My own title', plan: { logline: 'My words.' }, stages: g.stages.map((s) => Object.assign({}, s, { gate: s.id === 'cover' ? 'ask' : s.gate })) });
    assert(sv.ok && sv.project.title === 'My own title' && sv.project.title_by === 'you' && sv.project.plan.by === 'you' && sv.project.stages[1].gate === 'ask' && sv.project.stages[1].gate_by === 'you', 'the user\'s edits are saved as theirs (title, logline, a checkpoint)');
    const pl2 = await call('st:plan', { id: pid, wait: true });
    assert(pl2.ok && pl2.proposal && pl2.project.title === 'My own title' && pl2.project.plan.logline === 'My words.' && pl2.project.proposal.stages.length === 2, 'planning again never overwrites the user\'s plan: it is offered as a proposal');
    const use = await call('st:save', { id: pid, use_proposal: true });
    assert(use.ok && !use.project.proposal && use.project.title === 'My own title', 'use the proposal: its stages come in; the user\'s title stays');
  } else {
    assert(res && res.result, 'the real planner answered (no AI connected here → a plain fallback)');
  }

  console.log('\n== stop, remove, logs ==');
  const r2 = await call('st:create', { idea: 'PRIVATE IDEA three', template: tpl.id });
  assert((await call('st:remove', { id: 'st-nothere' })).error === 'NOT_FOUND', 'remove of an unknown project says so');
  const rm = await call('st:remove', { id: r2.project.id });
  assert(rm.ok && !(await call('st:get', { id: r2.project.id })).ok, 'remove');
  const blob = JSON.stringify(logs);
  assert(!blob.includes('PRIVATE IDEA') && !blob.includes('Keeper') && !blob.includes(TMP), 'logs: no idea, title or path');
  const list = await call('st:list');
  assert(list.ok && list.projects.length >= 2 && list.projects.every((p) => p.counts && typeof p.progress === 'number'), 'st:list gives summaries');
  app.dispose();

  console.log('\n== restart: a running project carries on ==');
  if (!realKinds) {
    const root = path.join(TMP, 'restart');
    const a = install({ root });
    const x = await a.call('st:create', { idea: 'r', template: tpl.id });
    await a.call('st:save', { id: x.project.id, stages: x.project.stages.map((s) => Object.assign({}, s, { gate: 'go' })) });
    await a.call('st:run', { id: x.project.id });
    await until(async () => (await a.call('st:get', { id: x.project.id })).project.stages.some((s) => s.state === 'running'));
    a.app.dispose(); // the app quits
    const b = install({ root });
    const done = await until(async () => { const g = await b.call('st:get', { id: x.project.id }); return g.project.state === 'done' ? g.project : null; });
    assert(!!done, 'after a restart the project finishes by itself');
    b.app.dispose();
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
