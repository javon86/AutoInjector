'use strict';
// test/st-flow.test.js — 🎛️ Studio: the project store (st-store.js) and the runner (st-flow.js) with tiny fake kinds:
// the DAG order and hand-offs, gates (ask / go, defaults), review, pause / resume / stop, retry / skip of a failed stage,
// restart safety (a running stage starts again; memo carried), idle rules, the one-GPU-stage rule, estimates and logs.
//      node test/st-flow.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const storeLib = require('../st-store');
const flowLib = require('../st-flow');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(10); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'st-flow-'));

function kit(opts) {
  const o = opts || {};
  const root = path.join(TMP, `r${Math.random().toString(36).slice(2, 8)}`);
  const logs = []; const events = [];
  const log = (k, d) => logs.push({ k, d });
  let flow = null;
  const store = storeLib.createStore({ root, log, defaultGate: (k, raw) => (flow ? flow.defaultGate(k, raw) : 'go') });
  const kinds = o.kinds || flowLib.demoKinds({ ms: 5 });
  flow = flowLib.createFlow({ store, kinds, log, broadcast: (p) => events.push(p), isIdle: o.isIdle, idleCheckMs: o.idleCheckMs || 30, timings: o.timings });
  return { root, store, flow, logs, events, kinds };
}
const S = (id, kind, needs, extra) => Object.assign({ id, kind, title: `T ${id}`, needs: needs || [] }, extra || {});

async function main() {
  console.log('\n== the store ==');
  {
    const { store, root } = kit();
    const p = store.create({ idea: 'A cozy mystery about a lighthouse keeper\'s cat. A short story and a trailer.', stages: [S('a', 'story'), S('b', 'cover', ['a']), S('c', 'trailer', ['b', 'a'])] });
    assert(storeLib.ID_RE.test(p.id) && fs.existsSync(path.join(root, p.id, 'project.json')) && fs.existsSync(path.join(root, p.id, 'assets')), 'a project is a folder with project.json + assets/');
    assert(p.title === 'A cozy mystery about a lighthouse keeper\'s cat' && !p.title_by, 'a first title from the idea (not marked as the user\'s)');
    assert(p.state === 'draft' && p.stages.every((s) => s.state === 'waiting'), 'a new project is a draft; its stages wait');
    const cyc = storeLib.checkDag([S('a', 'x', ['b']), S('b', 'x', ['a'])]);
    assert(!cyc.ok && cyc.cycle, 'checkDag finds a cycle');
    const norm = storeLib.normalizeStages([S('a', 'x', ['b']), S('b', 'x', ['a', 'zz']), S('a', 'y'), { kind: 'BAD KIND' }]);
    assert(norm.length === 3 && norm[2].id !== 'a' && norm[1].needs.length <= 1 && !(norm[0].needs.includes('b') && norm[1].needs.includes('a')), 'normalise: ids unique, unknown needs dropped, a cycle broken, bad kinds dropped');
    assert(storeLib.topoOrder(storeLib.normalizeStages([S('c', 'x', ['b']), S('b', 'x', ['a']), S('a', 'x')])).map((s) => s.id).join() === 'a,b,c', 'topoOrder puts needs first');
    store.update(p.id, (x) => { x.plan.logline = 'one'; });
    fs.writeFileSync(path.join(root, p.id, 'project.json'), '{broken');
    store.reload();
    assert(store.get(p.id) && store.get(p.id).stages.length === 3, 'a damaged project.json is read back from its .bak');
    const r = store.remove(p.id);
    assert(r.ok && !store.get(p.id) && fs.existsSync(r.moved_to), 'remove moves the folder to .removed (never deleted outright)');
  }

  console.log('\n== a run: DAG order, hand-offs, gates ==');
  {
    const { store, flow, events, logs } = kit();
    const p = store.create({ idea: 'secret idea text', title: 'Secret Title', stages: [S('cast', 'cast'), S('story', 'story', ['cast']), S('cover', 'cover', ['story', 'cast']), S('up', 'upload', ['cover'])] });
    assert(p.stages.find((s) => s.id === 'up').gate === 'ask' && p.stages.find((s) => s.id === 'story').gate === 'go', 'default gates: upload asks first, the rest goes ahead');
    assert(p.title_by === 'you', 'a title the user typed is theirs');
    const r = flow.run(p.id);
    assert(r.ok && store.get(p.id).state === 'running', 'run → running');
    const needs = await until(() => { const q = store.get(p.id); const u = q.stages.find((s) => s.id === 'up'); return u.state === 'needs_you' ? q : null; });
    assert(!!needs, 'it runs by itself until the upload, then waits as "needs you"');
    const order = needs.stages.filter((s) => s.state === 'done').sort((a, b) => a.started_at.localeCompare(b.started_at)).map((s) => s.id).join();
    assert(order === 'cast,story,cover', `stages ran in DAG order (${order})`);
    const cover = needs.stages.find((s) => s.id === 'cover');
    const coverAsset = needs.assets.find((a) => a.stage_id === 'cover');
    assert(coverAsset && coverAsset.kind === 'cover' && fs.existsSync(coverAsset.path) && /2 input/.test(fs.readFileSync(coverAsset.path, 'utf8')), 'the cover stage got the outputs of story + cast as its inputs (the hand-off)');
    const castAsset = needs.assets.find((a) => a.stage_id === 'cast');
    assert(castAsset.used_in.includes('story') && castAsset.used_in.includes('cover') && castAsset.ref && castAsset.ref.tab === 'avatars', 'each asset knows which stage made it, where it is used and its workshop tab');
    assert(cover.outputs.includes(coverAsset.id) && cover.progress === 1, 'a done stage lists its outputs');
    assert(events.some((e) => e.type === 'needs_you' && e.stage === 'up'), 'a "needs you" event goes out');
    const a = flow.approve(p.id, 'up');
    assert(a.ok, 'approve');
    const done = await until(() => (store.get(p.id).state === 'done' ? store.get(p.id) : null));
    assert(!!done && done.stages.every((s) => s.state === 'done') && done.assets.length === 4, 'after ✔ the upload runs and the project is done');
    const blob = JSON.stringify(logs);
    assert(!blob.includes('Secret Title') && !blob.includes('secret idea text') && !blob.includes(TMP), 'logs carry no title, idea or path');
    assert(flow.run(p.id).already === true, 'run on a finished project says it is done');
  }

  console.log('\n== failure: retry or skip without losing the rest ==');
  {
    const kinds = flowLib.demoKinds({ ms: 5 });
    let fails = 1;
    kinds.cover = { title: 'Cover', estimate: () => 10, async run() { if (fails-- > 0) { const e = new Error('Stable Diffusion is not running.'); e.code = 'SD_DOWN'; e.todo = 'Start it in 🎨 Images.'; throw e; } return { outputs: [{ kind: 'cover', label: 'c' }] }; } };
    const { store, flow } = kit({ kinds });
    const p = store.create({ idea: 'x', stages: [S('a', 'story'), S('cover', 'cover', ['a']), S('after', 'export', ['cover']), S('side', 'card', ['a'])] });
    flow.run(p.id);
    const q = await until(() => (store.get(p.id).state === 'failed' ? store.get(p.id) : null));
    const c = q && q.stages.find((s) => s.id === 'cover');
    assert(!!q && c.state === 'failed' && c.error.code === 'SD_DOWN' && /not running/.test(c.error.message) && /Images/.test(c.error.todo), 'a failed stage says what went wrong and what to do');
    assert(q.stages.find((s) => s.id === 'side').state === 'done' && q.stages.find((s) => s.id === 'after').state === 'waiting', 'an independent branch still ran; the stage after it waits');
    assert(flow.run(p.id).error === 'FAILED_STEPS', '▶ on a stuck project says: retry or skip first');
    flow.retry(p.id, 'cover');
    const ok = await until(() => (store.get(p.id).state === 'done' ? store.get(p.id) : null));
    assert(!!ok && ok.stages.find((s) => s.id === 'cover').attempts === 2 && ok.assets.filter((x) => x.stage_id === 'a').length === 1, 'retry runs it again; the earlier stages are not run again');

    fails = 5;
    const p2 = store.create({ idea: 'y', stages: [S('cover', 'cover'), S('after', 'export', ['cover'])] });
    flow.run(p2.id);
    await until(() => store.get(p2.id).state === 'failed');
    flow.skip(p2.id, 'cover');
    const sk = await until(() => (store.get(p2.id).state === 'done' ? store.get(p2.id) : null));
    assert(!!sk && sk.stages[0].state === 'skipped' && sk.stages[1].state === 'done', 'skip a failed stage → the rest carries on');

    const k3 = { boom: { title: 'B', async run() { const e = new Error('Pick the book first.'); e.code = 'NO_BOOK'; e.needsYou = true; throw e; } } };
    const { store: s3, flow: f3 } = kit({ kinds: k3 });
    const p3 = s3.create({ idea: 'z', stages: [S('b', 'boom')] });
    f3.run(p3.id);
    const n3 = await until(() => { const x = s3.get(p3.id).stages[0]; return x.state === 'needs_you' ? x : null; });
    assert(!!n3 && n3.waiting_for === 'fix' && n3.error.code === 'NO_BOOK', 'an error with needsYou waits for the user (not "failed")');
    f3.dispose();
  }

  console.log('\n== pause / resume / stop ==');
  {
    const kinds = flowLib.demoKinds({ ms: 60 });
    const { store, flow } = kit({ kinds });
    const p = store.create({ idea: 'x', stages: [S('a', 'story'), S('b', 'cover', ['a']), S('c', 'card', ['b'])] });
    flow.run(p.id);
    await until(() => store.get(p.id).stages[0].state === 'running');
    const pr = flow.pause(p.id);
    assert(pr.ok && store.get(p.id).state === 'paused' && /finishes first/.test(pr.message), 'pause: the step that is working finishes first');
    await until(() => store.get(p.id).stages[0].state === 'done', 3000);
    await sleep(150);
    assert(store.get(p.id).stages[1].state !== 'running' && store.get(p.id).stages[1].state !== 'done', '…and nothing new starts while paused');
    flow.run(p.id);
    await until(() => store.get(p.id).stages[1].state === 'running');
    const st = flow.stop(p.id);
    await sleep(30);
    const q = store.get(p.id);
    assert(st.ok && st.stopped === 1 && q.state === 'paused' && q.stopped && q.stages[1].state === 'waiting' && q.stages[1].step === 'stopped', '⏹ stop aborts the running stage now; it waits to start again');
    assert(q.stages[0].state === 'done' && q.assets.length === 1, 'stop keeps what was made');
    assert(flow.summary(q).stopped === true && flow.summary(q).state === 'paused', 'the summary says it was stopped (the UI reads "⏹ Stopped", with ▶ Resume)');
    flow.run(p.id);
    assert(!!await until(() => store.get(p.id).state === 'done'), 'resume carries on to the end');
    assert(flow.summary(store.get(p.id)).stopped === false, '▶ Resume clears "stopped"');
    flow.dispose();
  }

  console.log('\n== ⏹ stop: the work the step started would not stop (#4) ==');
  {
    // a kind that, when stopped, cannot stop what it started (an Akọwe run that refuses the cancel): stopFailed
    const k = {
      book: { title: 'Book', run: (stage, project, ctx) => new Promise((res, rej) => {
        ctx.signal.addEventListener('abort', () => { const e = new Error('Stopped here, but Akọwe did not stop its writing run (HTTP 409) — the book may still be writing.'); e.code = 'AKOWE_CANCEL_FAILED'; e.stopFailed = true; e.todo = 'Open the book in 📖 Akọwe and press ✖ Cancel there.'; setTimeout(() => rej(e), 5); }, { once: true });
      }) },
    };
    const { store, flow } = kit({ kinds: k });
    const p = store.create({ idea: 'x', stages: [S('a', 'book')] });
    flow.run(p.id);
    await until(() => store.get(p.id).stages[0].state === 'running');
    flow.stop(p.id);
    const q = await until(() => { const x = store.get(p.id); return x.stages[0].state === 'needs_you' ? x : null; }, 2000);
    assert(!!q && q.stages[0].waiting_for === 'fix' && q.stages[0].error.code === 'AKOWE_CANCEL_FAILED' && /did not stop/.test(q.stages[0].error.message) && /✖ Cancel/.test(q.stages[0].error.todo), 'the step says plainly that the book run did not stop, and what to do (not a quiet "stopped")');
    assert(q && q.state === 'paused' && q.stopped, 'the project stays stopped');
    flow.dispose();
  }

  console.log('\n== restart safety ==');
  {
    const root = path.join(TMP, 'restart');
    let remembered = null;
    const slow = { long: { title: 'Long', async run(stage, project, ctx) { remembered = Object.assign({}, ctx.memo); ctx.remember({ run_id: 'r-1' }); await new Promise((res, rej) => { const t = setTimeout(res, 2000); ctx.signal.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('x'), { code: 'CANCELLED' })); }); }); return { outputs: [{ kind: 'book', label: 'b' }] }; } } };
    const s1 = storeLib.createStore({ root });
    const f1 = flowLib.createFlow({ store: s1, kinds: slow, timings: false });
    const p = s1.create({ idea: 'x', stages: [S('l', 'long')] });
    f1.run(p.id);
    await until(() => s1.get(p.id).stages[0].memo && s1.get(p.id).stages[0].memo.run_id);
    // the app quits mid-stage (no clean stop): a new store + flow read the same folder
    const s2 = storeLib.createStore({ root });
    const quick = { long: { title: 'Long', async run(stage, project, ctx) { remembered = Object.assign({}, ctx.memo); return { outputs: [{ kind: 'book', label: 'b' }] }; } } };
    const f2 = flowLib.createFlow({ store: s2, kinds: quick, timings: false });
    const r = f2.start();
    assert(r.reset === 1 && r.resumed === 1, 'start(): the stage that was running is reset, the running project carries on');
    assert(!!await until(() => s2.get(p.id).state === 'done'), 'the project finishes after the restart');
    assert(remembered && remembered.run_id === 'r-1', 'the stage\'s memo (ctx.remember) is there after the restart');
    f1.dispose(); f2.dispose();
  }

  console.log('\n== idle rules, one GPU stage at a time, estimates ==');
  {
    let idle = false;
    const kinds = flowLib.demoKinds({ ms: 20 });
    kinds.render = Object.assign({}, kinds.pictures, { idle: true, idleMinutes: 5, title: 'Render' });
    const asked = [];
    const { store, flow } = kit({ kinds, isIdle: (m) => { asked.push(m); return idle; } });
    const p = store.create({ idea: 'x', stages: [S('r', 'render')] });
    flow.run(p.id);
    await sleep(80);
    const w = store.get(p.id).stages[0];
    assert(w.state === 'ready' && w.waiting_for === 'idle' && asked.length && asked.every((m) => m === 5), 'an idle-only stage waits until nobody uses the PC (asked with the kind\'s minutes)');
    idle = true;
    assert(!!await until(() => store.get(p.id).state === 'done', 3000), '…and runs once the PC is idle (re-checked by itself)');
    flow.dispose();

    const k2 = flowLib.demoKinds({ ms: 40 });
    const { store: s2, flow: f2 } = kit({ kinds: k2 });
    const a = s2.create({ idea: 'a', stages: [S('t', 'trailer', [], { gate: 'go' })] });
    const b = s2.create({ idea: 'b', stages: [S('e', 'episode', [], { gate: 'go' })] });
    f2.run(a.id); f2.run(b.id);
    let both = false;
    for (let i = 0; i < 30; i++) { await sleep(10); if (s2.get(a.id).stages[0].state === 'running' && s2.get(b.id).stages[0].state === 'running') both = true; }
    assert(!both, 'two GPU stages never run at the same time');
    assert(!!await until(() => s2.get(a.id).state === 'done' && s2.get(b.id).state === 'done', 4000), 'both finish, one after the other');
    f2.dispose();

    const k3 = { slow: { title: 'Slow', gpu: true, estimate: () => 3600, run: async () => ({ outputs: [] }) }, quick: { title: 'Q', estimate: () => 10, run: async () => ({ outputs: [] }) } };
    const { store: s3, flow: f3 } = kit({ kinds: k3 });
    assert(f3.defaultGate('slow') === 'ask' && f3.defaultGate('quick') === 'go' && f3.defaultGate('upload') === 'ask', 'defaults: long GPU work and uploads ask; the rest goes ahead');
    const p3 = s3.create({ idea: 'e', stages: [S('s', 'slow'), S('q', 'quick', ['s'])] });
    const est = f3.estimate(s3.get(p3.id));
    assert(est.left_s === 3610 && est.stages.s.est_s === 3600, 'time left = the stages\' estimates');
    const d = f3.decorate(s3.get(p3.id));
    assert(d.counts.total === 2 && d.stages[0].kind_title === 'Slow' && d.left_s === 3610, 'decorate: counts, kind titles, time left');
    // #13 a kind that knows its own time left (the story step: Akọwe's run estimate) → that is what shows while it runs
    const k4 = { own: { title: 'Own', estimate: () => ({ seconds: 9780, left_s: 9000 }), run: () => new Promise(() => {}) } };
    const { store: s4, flow: f4 } = kit({ kinds: k4 });
    const p4 = s4.create({ idea: 'o', stages: [S('o', 'own')] });
    assert(f4.estimate(s4.get(p4.id)).stages.o.est_s === 9780 && f4.estimate(s4.get(p4.id)).left_s === 9780, 'an estimate object: its seconds before it runs');
    f4.run(p4.id);
    await until(() => s4.get(p4.id).stages[0].state === 'running');
    s4.update(p4.id, (x) => { x.stages[0].progress = 0.5; });
    assert(f4.estimate(s4.get(p4.id)).left_s === 9000, 'while it runs: the part\'s own time left (not Studio\'s guess from the progress bar)');
    f4.dispose();
    const unknown = s3.create({ idea: 'u', stages: [S('m', 'mystery')] });
    f3.run(unknown.id);
    const mu = await until(() => { const x = s3.get(unknown.id); return x.state === 'failed' ? x : null; });
    assert(!!mu && mu.stages[0].error.code === 'NOT_SET_UP' && /Skip it/.test(mu.stages[0].error.todo), 'a kind this build does not have fails plainly (NOT_SET_UP) and can be skipped');
    f3.dispose();
  }

  console.log('\n== review: a stage that wants a look first ==');
  {
    const k = { draft: { title: 'Draft', run: async () => ({ outputs: [{ kind: 'script', label: 's' }], review: true }) }, next: { title: 'Next', run: async () => ({ outputs: [] }) } };
    const { store, flow } = kit({ kinds: k });
    const p = store.create({ idea: 'r', stages: [S('d', 'draft'), S('n', 'next', ['d'])] });
    flow.run(p.id);
    const w = await until(() => { const x = store.get(p.id).stages[0]; return x.state === 'needs_you' ? x : null; });
    assert(!!w && w.waiting_for === 'review' && store.get(p.id).stages[1].state === 'waiting', 'review: it waits with its output for the user\'s look');
    flow.approve(p.id, 'd', { always: true });
    assert(!!await until(() => store.get(p.id).state === 'done'), '✔ → done, and the next stage runs');
    flow.dispose();
  }

  console.log('\n== a plan stage brings the plan + stages; inputsOf is used for the hand-off ==');
  {
    const seen = [];
    const k = {
      plan: { title: 'Plan', run: async () => ({ outputs: [], plan: { title: 'The Keeper\'s Cat', logline: 'A cat keeps the light.', cast: [{ name: 'Mara' }], outputs: [{ kind: 'book' }] }, stages: [{ id: 'story', kind: 'story', title: 'Story', needs: [] }, { id: 'cover', kind: 'cover', title: 'Cover', needs: ['story'] }] }) },
      story: { title: 'Story', run: async () => ({ outputs: [{ kind: 'book', label: 'b', ref: { tab: 'akowe', id: 'p-1' } }] }) },
      cover: { title: 'Cover', run: async (stage, project, ctx) => { seen.push(ctx.inputs.map((a) => a.kind).join()); return { outputs: [{ kind: 'cover', label: 'c' }] }; } },
    };
    const root = path.join(TMP, 'plankind');
    const store = storeLib.createStore({ root });
    const flow = flowLib.createFlow({ store, kinds: k, timings: false, inputsOf: (stage, project) => project.assets.filter((a) => a.kind === 'book') });
    const p = store.create({ idea: 'x', stages: [S('plan', 'plan')] });
    flow.run(p.id);
    const w = await until(() => { const x = store.get(p.id); return x.stages[0].state === 'needs_you' ? x : null; });
    assert(!!w && w.title === 'The Keeper\'s Cat' && w.plan.logline === 'A cat keeps the light.' && w.plan.by === 'ai', 'the plan stage\'s plan goes into the project');
    assert(w && w.stages.length === 3 && w.stages[1].needs.includes('plan') && w.stages[2].needs.includes('story') && w.stages[0].waiting_for === 'review', 'its stages come after it, and the user looks at the plan before they run');
    flow.approve(p.id, 'plan');
    assert(!!await until(() => store.get(p.id).state === 'done'), '✔ → the planned stages run');
    assert(seen[0] === 'book', 'ctx.inputs come from inputsOf (st-kinds)');
    flow.dispose();
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
