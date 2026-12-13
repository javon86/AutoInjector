'use strict';
// test/st-kinds.test.js — 🎛️ Studio stage kinds (st-kinds.js) against fakes of every part: Akọwe's HTTP API (books,
// ⚡ runs that move on each poll, chapters, 📥 bring in a book), the av:* and yt:* handlers, sd-studio requestFrom,
// the trailer maker, the voice and scripted AIs. Covers: the planner prompt + parser + the 3-AI vote, plan → stages
// (templates, gates: upload always asks), the hand-offs (inputsOf), "open in workshop" refs, every kind's run with
// its outputs, resume after a restart (memo), needs-you / not-set-up / Akọwe-down errors, Stop, and that the logs
// carry no text.                                       Run: node test/st-kinds.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const K = require('../st-kinds');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'st-kinds-'));
const SECRET = 'ZEBRA-LIGHTHOUSE-SECRET'; // in every idea / text: must never reach a log
let fileNo = 0;
function png() { const p = path.join(tmp, `pic-${++fileNo}.png`); fs.writeFileSync(p, 'PNG'); return p; }
async function throws(p) { try { await p; return null; } catch (e) { return e; } }

// ------------------------------------------------------------------ fakes
function fakeAkowe(o = {}) {
  const books = new Map(); // pid → { profile, chapters: [{number, title, words, text}] }
  const runs = new Map();
  const calls = [];
  let n = 0;
  const addBook = (pid, profile, chapters) => books.set(pid, { profile, chapters: chapters || [] });
  async function api(method, p, body) {
    calls.push({ method, p, body });
    if (o.down) return { status: 0, json: null, error: 'NOT_READY' };
    let m;
    if (method === 'GET' && p === '/api/projects') return { status: 200, json: [...books].map(([pid, b]) => ({ project_id: pid, profile: b.profile, name: b.profile.title, test_book: false })) };
    if (method === 'POST' && p === '/api/projects') { const pid = `p${++n}`; addBook(pid, body.profile, []); return { status: 201, json: { project_id: pid } }; }
    if (method === 'GET' && (m = p.match(/^\/api\/projects\/([^/]+)$/))) { const b = books.get(decodeURIComponent(m[1])); return b ? { status: 200, json: { project_id: m[1], profile: b.profile, name: b.profile.title } } : { status: 404, json: { errors: [{ code: 'NOT_FOUND' }] } }; }
    if (method === 'GET' && (m = p.match(/^\/api\/projects\/([^/]+)\/branches\/main\/chapters$/))) { const b = books.get(m[1]); return { status: 200, json: { chapters: (b ? b.chapters : []).map((c) => ({ number: c.number, title: c.title, words: c.words, approved: true })) } }; }
    if (method === 'GET' && (m = p.match(/^\/api\/projects\/([^/]+)\/branches\/main\/chapters\/(\d+)$/))) { const c = (books.get(m[1]) || { chapters: [] }).chapters.find((x) => x.number === Number(m[2])); return c ? { status: 200, json: c } : { status: 404, json: {} }; }
    if (method === 'POST' && p === '/api/autobook') {
      if (o.busyTimes > 0) { o.busyTimes--; return { status: 409, json: { errors: [{ code: 'VERSION_CONFLICT', message: 'a run is already working' }] } }; }
      if (body.author_confirms !== true) return { status: 400, json: {} };
      const id = `run-${++n}`;
      runs.set(id, { id, pid: body.continue_project, polls: 0, script: (o.runScript || ['working', 'working', 'done']).slice() });
      return { status: 202, json: { id, state: 'working', project_id: body.continue_project } };
    }
    if (method === 'GET' && (m = p.match(/^\/api\/autobook\/([^/]+)$/))) {
      const r = runs.get(m[1]); if (!r) return { status: 404, json: {} };
      const state = r.script.length > 1 ? r.script.shift() : r.script[0];
      if (state === 'done') { const b = books.get(r.pid); if (b && !b.chapters.length) b.chapters = [{ number: 1, title: 'One', words: 1200, text: `# One\n\nThe keeper ${SECRET} climbed.` }, { number: 2, title: 'Two', words: 900, text: 'The cat watched.' }]; }
      r.polls++;
      return { status: 200, json: Object.assign({ id: r.id, state, state_words: state === 'needs_decision' ? 'Paused: it needs your decision.' : 'Working.', steps_done: r.polls, steps_total: 4, project_id: r.pid }, typeof o.runExtra === 'function' ? o.runExtra(r) : o.runExtra || {}) };
    }
    if (method === 'POST' && (m = p.match(/^\/api\/autobook\/([^/]+)\/cancel$/))) {
      if (o.cancelStatus) return { status: o.cancelStatus, json: o.cancelStatus === 0 ? null : { errors: [{ code: 'BUSY', message: 'cannot cancel now' }] } };
      const r = runs.get(m[1]); if (!r) return { status: 404, json: {} };
      r.cancelled = true; r.script = ['cancelled'];
      return { status: 200, json: { id: r.id, state: 'cancelled' } };
    }
    if (method === 'POST' && (m = p.match(/^\/api\/autobook\/([^/]+)\/resume$/))) { const r = runs.get(m[1]); r.script = ['working', 'done']; return { status: 200, json: { id: r.id } }; }
    if (method === 'POST' && p === '/api/import/read') { o.imported = body.text; return { status: 201, json: { draft_id: 'd1', chapters: [] } }; }
    if (method === 'POST' && p === '/api/import/d1/create') { const pid = `p${++n}`; addBook(pid, { title: body.title }, []); o.created = body; return { status: 201, json: { project_id: pid, title: body.title, creating: true } }; }
    return { status: 404, json: { errors: [{ code: 'NOT_FOUND' }] } };
  }
  return { api, books, runs, calls, addBook, o };
}
function fakeAv() {
  const avatars = new Map();
  const calls = [];
  let n = 0;
  const view = (a) => JSON.parse(JSON.stringify(a));
  const h = {
    'av:get': (p) => (avatars.has(p.id) ? { ok: true, avatar: view(avatars.get(p.id)) } : { ok: false, error: 'NO_AVATAR', message: 'That avatar was not found.' }),
    'av:plan': (p) => { const a = { id: `a${++n}`, name: p.name || 'Unnamed', look: { refs: [], lock_id: null }, renders: [] }; avatars.set(a.id, a); return { ok: true, id: a.id, avatar: view(a) }; },
    'av:refs-make': (p) => { const a = avatars.get(p.id); for (let i = 0; i < p.count; i++) a.look.refs.push({ path: png(), view: 'front', main: false }); return { ok: true, id: a.id, made: p.count, avatar: view(a) }; },
    'av:ref-set': (p) => { const a = avatars.get(p.id); a.look.refs.forEach((r) => { r.main = r.path === p.path; }); a.look.lock_id = `lock-${a.id}`; return { ok: true, avatar: view(a) }; },
    'av:use-book': () => ({ ok: true }),
    'av:use-youtube': () => ({ ok: true }),
    'av:card': (p) => ({ ok: true, card: { png: png(), svg: '/x.svg' } }),
  };
  return { avatars, calls, call: async (ch, p) => { calls.push({ ch, p }); return h[ch] ? h[ch](p) : { ok: false, error: 'NO_HANDLER' }; } };
}
function fakeYt(o = {}) {
  const channels = [];
  const episodes = new Map();
  const calls = [];
  let n = 0;
  const mk = (cid, extra) => { const id = `e${++n}`; const ep = Object.assign({ id, channel_id: cid, state: 'review', title: `Ep ${n}`, files: { video: png(), thumbnail: png() }, meta: { title: `Ep ${n}` } }, extra || {}); episodes.set(id, ep); return ep; };
  const h = {
    'yt:channels': () => ({ ok: true, channels }),
    'yt:channel-save': (p) => { const c = Object.assign({ id: `ch${channels.length + 1}` }, p.channel); channels.push(c); return { ok: true, channel: c }; },
    'yt:episodes': (p) => (episodes.has(p.id) ? { ok: true, episode: episodes.get(p.id) } : { ok: false, error: 'NO_EPISODE' }),
    'yt:episode-make': (p) => (o.failMake ? { ok: false, error: 'SD_DOWN', message: 'Pictures: no Stable Diffusion.' } : { ok: true, episode: mk(p.channel_id, { topic: p.topic }) }),
    'yt:book-make': (p) => ({ ok: true, item: { kind: p.kind }, episode: mk(p.channel_id, { book: { project_id: p.project_id, chapter: p.chapter } }) }),
    'yt:series': (p) => { const ids = []; for (let i = 0; i < p.create.parts; i++) ids.push(mk(p.channel_id, { state: 'idea' }).id); return { ok: true, series: { id: 'se1', episodes: ids }, episodes: ids }; },
    'yt:episode-step': (p) => { const ep = episodes.get(p.id); ep.state = 'review'; return { ok: true, episode: ep }; },
    'yt:shorts': (p) => { const a = mk(episodes.get(p.id).channel_id); return { ok: true, episodes: [a.id] }; },
    'yt:approve': (p) => { const ep = episodes.get(p.id); ep.state = o.connected ? 'published' : 'approved'; if (o.connected) ep.youtube = { url: `https://youtu.be/${p.id}` }; else ep.exported = { dir: '/x' }; return { ok: true, episode: ep }; },
  };
  return { channels, episodes, calls, call: async (ch, p) => { calls.push({ ch, p }); return h[ch] ? h[ch](p) : { ok: false, error: 'NO_HANDLER' }; } };
}
function fakeSd() { const calls = []; return { calls, requestFrom: async (b, from) => { calls.push({ b, from }); const p = png(); return { ok: true, paths: [p], images: [{ path: p }], seed: 7 }; } }; }
function fakeTrailer() {
  const calls = []; let hold = null;
  const t = { calls, cancels: 0, holdNext: false,
    make: async (req) => { calls.push(req); if (t.holdNext) { t.holdNext = false; await new Promise((res) => { hold = res; if (t.onHold) t.onHold(); }); return { ok: false, error: 'VIDEO_CANCELLED', message: 'Stopped.' }; } return { ok: true, path: path.join(tmp, 't.webm'), mp4: path.join(tmp, 't.mp4'), seconds: 21 }; },
    cancel: async () => { t.cancels++; if (hold) { hold(); hold = null; } return { ok: true, cancelled: true }; } };
  return t;
}

function setup(o = {}) {
  const ak = fakeAkowe(o.akowe || {}); const av = fakeAv(); const yt = fakeYt(o.yt || {}); const sd = fakeSd(); const trailer = fakeTrailer();
  const logs = [];
  const asks = [];
  const deps = Object.assign({
    akoweApi: ak.api, av, yt: () => yt, sd: () => sd, trailer, voice: { synthesize: async () => ({ ok: true }) },
    makeVoice: async (scene, opts) => { asks.push({ voiceText: scene.narration }); fs.writeFileSync(opts.out, 'WAV'); return { path: opts.out, seconds: 4.2, voice: 'v' }; },
    ask: async (who, prompt) => { asks.push({ who, prompt }); return { ok: true, text: JSON.stringify({ prompts: ['a lighthouse at dusk', 'a cat on stairs', 'a storm'] }) }; },
    available: (w) => w !== 'local', log: (t, d) => logs.push({ t, d }), sleep: async () => {}, pollMs: 1,
    exportEpisode: (ep, dir) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, 'video.mp4'); fs.writeFileSync(f, 'MP4'); return { ok: true, dir, files: [f] }; },
  }, o.deps || {});
  const k = K.createKinds(deps);
  return { k, ak, av, yt, sd, trailer, logs, asks, deps };
}
function project(extra) {
  return Object.assign({ id: 'pr1', title: 'The Keeper', idea: `a cozy mystery about a lighthouse keeper's cat ${SECRET}`, plan: { title: 'The Keeper', logline: `A cat solves a mystery ${SECRET}`, genre: 'cozy mystery', cast: [{ name: 'Mara', role: 'keeper', look: 'grey eyes' }, { name: 'Pip', role: 'cat' }], outputs: [] }, stages: [], assets: [] }, extra || {});
}
let assetNo = 0;
/** what the flow does with a run's outputs: ids, stage_id, at */
function keep(pr, stage, r) { for (const a of r.outputs) pr.assets.push(Object.assign({ id: `as${++assetNo}`, stage_id: stage.id, at: new Date().toISOString() }, a)); return r; }
function ctxFor(stage, o = {}) { const ctx = { dir: tmp, memo: {}, progress: (f) => { ctx.last = f; }, remember: (p) => { stage.memo = Object.assign({}, stage.memo || {}, p); }, signal: o.signal }; return ctx; }
async function run(k, pr, stage, o) { const ctx = ctxFor(stage, o); return keep(pr, stage, await k.kinds[stage.kind].run(stage, pr, ctx)); }

(async () => {
  // ================================================================ the planner prompt + parser
  console.log('# the planner prompt + parser');
  {
    const p = K.planPrompt('a cat mystery');
    assert(/JSON only/.test(p) && /"outputs"/.test(p) && K.OUTPUTS.every((x) => p.includes(`- ${x}:`)), 'the prompt lists every output it may choose and the JSON shape');
    const pt = K.planPrompt('x', { template: 'one-video' });
    assert(/already chosen/.test(pt) && /episode, upload/.test(pt) && !/- trailer:/.test(pt), 'with a template the outputs are fixed (the AIs fill the rest)');
    const r = K.parsePlan('Here you go!\n```json\n{"title":"T","logline":"L","cast":[{"name":"Mara","role":"keeper"},{"role":"nameless"}],"outputs":["novella",{"kind":"Picture","count":99},{"kind":"cover"},{"kind":"cover"},{"kind":"rocket"},{"kind":"series","parts":1}],"channel":{"name":"C","format":"shorts"},}\n```');
    assert(r.ok, 'a fenced answer with a trailing comma parses');
    assert(r.plan.outputs.map((o) => o.kind).join(',') === 'book,pictures,cover,series', 'aliases mapped (novella → book, Picture → pictures), unknown and repeated outputs dropped');
    assert(r.plan.outputs[0].length === 'novella' && r.plan.outputs[1].count === 12 && r.plan.outputs[3].parts === 2, 'lengths kept, counts clamped (pictures ≤ 12, parts ≥ 2)');
    assert(r.plan.cast.length === 1 && r.plan.channel.format === 'shorts', 'a cast member without a name is dropped; the channel is kept');
    assert(!K.parsePlan('I cannot help with that').ok && !K.parsePlan('{"title":"x","outputs":[]}').ok, 'no JSON / no outputs → BAD_ANSWER');
  }

  // ================================================================ the 3-AI vote
  console.log('# 🧠 plan with the 3 AIs');
  {
    const plans = {
      chatgpt: { title: 'CG plan', logline: '', cast: [], outputs: ['book'] },
      claude: { title: 'CL plan', logline: 'CL-LOG', cast: [{ name: 'Mara' }], outputs: ['book', 'trailer'], channel: { name: 'CL-CH' } },
      gemini: { title: 'GE plan', logline: 'GE-LOG', cast: [{ name: 'Nell' }], outputs: ['episode'] },
    };
    const calls = []; const logs = [];
    const ask = async (who, prompt) => {
      const rank = /Rank them/.test(prompt);
      calls.push({ who, rank, prompt });
      if (!rank) return { ok: true, text: JSON.stringify(plans[who]) };
      // every voter puts ChatGPT's plan first when it can see it, else Claude's
      const letters = [...prompt.matchAll(/^([A-Z])\.\n(.*)$/gm)].map((m) => ({ l: m[1], who: /CG plan/.test(m[2]) ? 'chatgpt' : /CL plan/.test(m[2]) ? 'claude' : 'gemini' }));
      const order = letters.sort((a, b) => ['chatgpt', 'claude', 'gemini'].indexOf(a.who) - ['chatgpt', 'claude', 'gemini'].indexOf(b.who)).map((x) => x.l);
      return { ok: true, text: JSON.stringify({ ranking: order, reason: 'x' }) };
    };
    const r = await K.planProject(`idea ${SECRET}`, { ask, available: () => true, log: (t, d) => logs.push(d) });
    assert(r.ok && r.method === 'vote' && r.winner === 'chatgpt', `the Borda vote picks ChatGPT's plan (${r.winner})`);
    const own = calls.filter((c) => c.rank).every((c) => !c.prompt.includes(plans[c.who].title));
    assert(own, 'no AI ranks its own plan');
    assert(calls.filter((c) => !c.rank).every((c) => !/[A-Z]\.\n.*plan/.test(c.prompt)), 'the pitches are blind (no AI sees another plan)');
    assert(r.plan.logline === 'CL-LOG' && r.plan.cast[0].name === 'Mara' && r.plan.channel.name === 'CL-CH', "the winner's gaps (logline, cast, channel) come from the next best plan");
    assert(!JSON.stringify(logs).includes(SECRET) && !JSON.stringify(logs).includes('CL-LOG'), 'the planner logs carry no idea / plan text');

    const one = await K.planProject('idea', { ask, available: (w) => w === 'claude' });
    assert(one.ok && one.method === 'single' && one.winner === 'claude' && /alone/.test(one.message), 'one AI free → it plans alone, and says so');
    const loc = await K.planProject('idea', { ask: async () => ({ ok: true, text: JSON.stringify(plans.gemini) }), available: (w) => w === 'local' });
    assert(loc.ok && loc.winner === 'local', "only Alfred's local AI → it plans");
    const none = await K.planProject('idea', { ask, available: () => false });
    assert(!none.ok && none.error === 'NO_AI', 'no AI → NO_AI with what to do');
    const bad = await K.planProject('idea', { ask: async () => ({ ok: true, text: 'no' }), available: () => true });
    assert(!bad.ok && bad.error === 'NO_PITCH', 'nonsense from every AI → NO_PITCH');
    const t = await K.planProject('idea', { ask, available: () => true, template: 'one-video' });
    assert(t.plan.outputs.map((o) => o.kind).join(',') === 'episode,upload', "a template's outputs win over the AIs'");
    const s = setup({ deps: { ask: async () => ({ ok: true, text: JSON.stringify(plans.claude) }) } });
    const pr = project();
    const out = await s.k.kinds.plan.run({ id: 'plan', kind: 'plan', params: {}, needs: [] }, pr, ctxFor({}));
    assert(out.plan && Array.isArray(out.stages) && out.stages.length && out.outputs.length === 0, 'the plan kind returns the plan and its stages');
  }

  // ================================================================ plan → stages, templates
  console.log('# plan → stages, templates, gates');
  {
    const s = setup();
    assert(s.k.templates.length === 6 && ['story-book', 'idea-series', 'book-channel', 'character-stories', 'collection', 'one-video'].every((id) => s.k.templates.some((t) => t.id === id)), 'the six templates');
    for (const t of s.k.templates) {
      const seen = new Set(); let okOrder = true;
      for (const st of t.stages) { if (!st.needs.every((n) => seen.has(n))) okOrder = false; if (!s.k.kinds[st.kind]) okOrder = false; seen.add(st.id); }
      assert(okOrder && seen.size === t.stages.length, `${t.id}: every stage is a known kind, ids unique, needs come first (${t.stages.map((x) => x.id).join(' → ')})`);
      for (const st of t.stages.filter((x) => x.kind === 'upload')) assert(st.gate === 'ask', `${t.id}: the upload asks first`);
    }
    const cs = s.k.templates.find((t) => t.id === 'character-stories').stages;
    const col = cs.find((x) => x.kind === 'collection');
    assert(cs.filter((x) => x.kind === 'story').length === 3 && col.needs.length === 3, 'character → 3 short stories gathered by the collection');
    const bc = s.k.templates.find((t) => t.id === 'book-channel').stages;
    assert(bc[0].kind === 'story' && bc[0].params.pick === true && bc.find((x) => x.kind === 'series').params.from === 'book', 'book → channel: the user picks a book (nothing written), the series reads it');
    const st = K.planToStages({ cast: [{ name: 'Mara' }], outputs: ['book', { kind: 'trailer', engine: 'video' }, 'shorts', 'export', 'upload'] });
    assert(st.find((x) => x.kind === 'trailer').gate === 'ask', 'a trailer with video shots (long GPU work) asks first; one from stills goes ahead');
    assert(st.some((x) => x.kind === 'episode') && st.find((x) => x.kind === 'shorts').needs.includes('episode'), 'Shorts without a video → an episode is added for them');
    assert(!st.find((x) => x.kind === 'export').needs.includes('upload'), 'the export does not wait for the upload');
    assert(st.find((x) => x.kind === 'story').needs.includes('cast'), 'the story waits for the cast (the avatars go into the book)');
    assert(K.gateFor('episode', {}) === 'ask' && K.gateFor('pictures', {}) === 'go' && s.k.kinds.upload.gate === 'ask' && s.k.kinds.upload.public === true, 'default gates: public / long GPU work asks, the rest goes ahead');
  }

  // ================================================================ hand-offs + workshop refs
  console.log('# hand-offs and "open in workshop"');
  {
    const pr = { assets: [{ id: 'x1', kind: 'book', stage_id: 'story' }, { id: 'x2', kind: 'picture', stage_id: 'pics' }, { id: 'x3', kind: 'picture', stage_id: 'other' }] };
    assert(K.inputsOf({ id: 't', needs: ['pics'] }, pr, 'picture').map((a) => a.id).join() === 'x2', "a stage takes its needs' outputs");
    assert(K.inputsOf({ id: 't', needs: ['pics'] }, pr, 'book').map((a) => a.id).join() === 'x1', "none from its needs → the project's assets of that kind");
    assert(K.inputsOf({ id: 't', needs: ['pics'], params: { inputs: ['x3'] } }, pr, 'picture').map((a) => a.id).join() === 'x3', 'the assets the user picked win');
    assert(JSON.stringify(K.workshopRef({ kind: 'book', label: 'B', ref: { tab: 'akowe', id: 'p1' } })) === JSON.stringify({ tab: 'akowe', label: 'B', id: 'p1', hash: '#/projects/p1' }), 'a book opens in 📖 Akọwe');
    assert(K.workshopRef({ kind: 'character', label: 'M', ref: { id: 'a1' } }).tab === 'avatars' && K.workshopRef({ kind: 'picture', path: '/p.png' }).tab === 'images' && K.workshopRef({ kind: 'video', ref: { tab: 'youtube', id: 'e1', episode: 'e1' } }).episode === 'e1', 'characters → 🧑‍🎨, pictures → 🎨, episodes → 📺');
  }

  // ================================================================ cast + faces + card
  console.log('# 🧑‍🎨 cast · 🖼 faces · 🃏 cards');
  {
    const s = setup();
    const pr = project();
    const cast = { id: 'cast', kind: 'cast', needs: [], params: {} };
    const r = await run(s.k, pr, cast);
    assert(r.outputs.length === 2 && r.outputs.every((o) => o.kind === 'character' && o.ref.tab === 'avatars'), 'one avatar per cast member (av:plan)');
    assert(s.av.calls.filter((c) => c.ch === 'av:plan').every((c) => c.p.wait === true && c.p.mode === 'vote' && /Mara|Pip/.test(c.p.name)), 'the 3 AIs plan each avatar (vote), waited for');
    assert(cast.memo && Object.keys(cast.memo.avatars).length === 2, 'the avatars made are remembered');
    s.av.calls.length = 0;
    const again = await s.k.kinds.cast.run(cast, pr, Object.assign(ctxFor(cast), { memo: cast.memo }));
    assert(again.outputs.length === 2 && !s.av.calls.some((c) => c.ch === 'av:plan'), 'a retry reuses the avatars already made (no new ones)');
    const pr2 = project({ plan: { cast: [{ name: 'Old', avatar_id: [...s.av.avatars.keys()][0] }] } });
    const r2 = await s.k.kinds.cast.run({ id: 'cast', kind: 'cast', needs: [], params: {} }, pr2, ctxFor({}));
    assert(r2.outputs[0].ref.id === [...s.av.avatars.keys()][0], 'an avatar the user linked is used as it is');

    const faces = { id: 'faces', kind: 'faces', needs: ['cast'], params: { count: 2 } };
    const f = await run(s.k, pr, faces);
    assert(f.outputs.filter((o) => o.kind === 'picture').length === 2 && f.outputs.filter((o) => o.kind === 'character').every((o) => /^lock-/.test(o.meta.lock_id)), 'faces: references made, the first is the main face, the character now carries its lock');
    assert(s.av.calls.some((c) => c.ch === 'av:refs-make' && c.p.count === 2) && s.av.calls.filter((c) => c.ch === 'av:ref-set' && c.p.main).length === 2, 'av:refs-make then av:ref-set main');
    const card = { id: 'card', kind: 'card', needs: ['faces'], params: {} };
    const c = await run(s.k, pr, card);
    assert(c.outputs.length === 2 && c.outputs.every((o) => o.kind === 'card' && fs.existsSync(o.path)), 'one card per avatar (deduped across cast + faces)');
    const none = await throws(s.k.kinds.faces.run({ id: 'f', kind: 'faces', needs: [], params: {} }, project(), ctxFor({})));
    assert(none && none.code === 'NO_CAST', 'faces without a cast → NO_CAST');
  }

  // ================================================================ story (Akọwe)
  console.log('# 📖 story in Akọwe');
  {
    const s = setup();
    const pr = project();
    await run(s.k, pr, { id: 'cast', kind: 'cast', needs: [], params: {} });
    const story = { id: 'story', kind: 'story', needs: ['cast'], params: { length: 'short_story' } };
    const r = await run(s.k, pr, story);
    const post = s.ak.calls.find((c) => c.p === '/api/projects' && c.method === 'POST');
    assert(post && post.body.profile.length === 'short_story' && post.body.profile.genre === 'cozy mystery', 'a new short-story book with the plan\'s genre');
    assert(s.av.calls.filter((c) => c.ch === 'av:use-book').length === 2, 'the cast goes into the book (av:use-book)');
    const ab = s.ak.calls.find((c) => c.p === '/api/autobook');
    assert(ab && ab.body.author_confirms === true && ab.body.continue_project === story.memo.project_id, '⚡ Make a book for me on it (continue_project)');
    assert(r.outputs[0].kind === 'book' && r.outputs[0].ref.tab === 'akowe' && r.outputs.filter((o) => o.kind === 'chapter').length === 2, 'the run followed to the end → the book + its chapters');
    assert(story.memo.project_id && story.memo.run_id, 'the book and the run are remembered (a restart follows the same run)');

    const s2 = setup({ akowe: { runScript: ['working', 'needs_decision'] } });
    const st2 = { id: 'story', kind: 'story', needs: [], params: {} };
    const e = await throws(s2.k.kinds.story.run(st2, project(), ctxFor(st2)));
    assert(e && e.code === 'AKOWE_NEEDS_YOU' && e.needsYou === true && /Akọwe/.test(e.message), 'Akọwe paused for a decision → the stage needs you, in plain words');
    const books0 = s2.ak.books.size;
    const r2 = await s2.k.kinds.story.run(st2, project(), Object.assign(ctxFor(st2), { memo: st2.memo }));
    assert(r2.outputs[0].kind === 'book' && s2.ak.books.size === books0 && s2.ak.calls.some((c) => /\/resume$/.test(c.p)), '🔁 Retry resumes the same run (no second book)');

    const s3 = setup({ akowe: { busyTimes: 2 } });
    const r3 = await s3.k.kinds.story.run({ id: 's', kind: 'story', needs: [], params: {} }, project(), ctxFor({}));
    assert(r3.outputs[0].kind === 'book' && s3.ak.calls.filter((c) => c.p === '/api/autobook').length === 3, 'another book being written → waits, then starts');

    const s4 = setup();
    s4.ak.addBook('own1', { title: 'My Novel', length: 'novel' }, [{ number: 1, title: 'A', words: 10, text: 'x' }]);
    const r4 = await s4.k.kinds.story.run({ id: 's', kind: 'story', needs: [], params: { project_id: 'own1' } }, project(), ctxFor({}));
    assert(r4.outputs[0].meta.own === true && !s4.ak.calls.some((c) => c.method === 'POST'), "the user's own book is taken as it is (nothing written)");
    const e4 = await throws(s4.k.kinds.story.run({ id: 's', kind: 'story', needs: [], params: { pick: true } }, project(), ctxFor({})));
    assert(e4 && e4.code === 'NEED_BOOK' && e4.needsYou && e4.books.some((b) => b.pid === 'own1'), '"pick one of my books" with none chosen → needs you, with the list of books');

    const s5 = setup({ akowe: { down: true } });
    const e5 = await throws(s5.k.kinds.story.run({ id: 's', kind: 'story', needs: [], params: {} }, project(), ctxFor({})));
    assert(e5 && e5.code === 'AKOWE_DOWN' && /📖 Akọwe/.test(e5.message), 'Akọwe not running → AKOWE_DOWN, what to do');
    const s6 = setup({ deps: { akoweApi: undefined } });
    const e6 = await throws(s6.k.kinds.story.run({ id: 's', kind: 'story', needs: [], params: {} }, project(), ctxFor({})));
    assert(e6 && e6.code === 'NOT_SET_UP', 'no Akọwe in this build → NOT_SET_UP');
    const ac = new AbortController(); ac.abort();
    const s7 = setup();
    const e7 = await throws(s7.k.kinds.story.run({ id: 's', kind: 'story', needs: [], params: {} }, project(), ctxFor({}, { signal: ac.signal })));
    assert(e7 && e7.code === 'CANCELLED', '⏹ Stop → CANCELLED');
    assert(!s7.ak.calls.some((c) => /\/cancel$/.test(c.p)), 'stopped before any Akọwe run started → nothing to cancel');

    // #4 ⏹ Stop while the step follows the Akọwe run → the run is cancelled in Akọwe too (not only on Studio's side)
    const s8 = setup({ akowe: { runScript: ['working', 'working', 'working', 'done'] } });
    const ac8 = new AbortController();
    const st8 = { id: 's', kind: 'story', needs: [], params: {} };
    const ctx8 = Object.assign(ctxFor(st8, { signal: ac8.signal }), { progress: (f, w) => { if (f > 0.05) ac8.abort(); } });
    const e8 = await throws(s8.k.kinds.story.run(st8, project(), ctx8));
    const run8 = [...s8.ak.runs.values()][0];
    assert(e8 && e8.code === 'CANCELLED' && run8 && run8.cancelled === true, '⏹ Stop mid-run → Studio stops AND cancels the Akọwe run it started');
    assert(s8.ak.calls.some((c) => c.method === 'POST' && c.p === `/api/autobook/${run8.id}/cancel`), 'the same cancel as Akọwe\'s own ✖ Cancel (POST /api/autobook/<id>/cancel)');
    assert(s8.logs.some((l) => l.d && l.d.step === 'autobook-cancel' && l.d.outcome === 'ok'), 'the cancel is logged (code + status only)');
    // ▶ Resume afterwards: the cancelled run is not followed again — a new run carries on the same book
    const books8 = s8.ak.books.size;
    const r8 = await s8.k.kinds.story.run(st8, project(), Object.assign(ctxFor(st8), { memo: st8.memo }));
    assert(r8.outputs[0].kind === 'book' && s8.ak.books.size === books8 && s8.ak.runs.size === 2, '▶ Resume after Stop: a new run on the same book (the cancelled one is not waited for)');
    // Akọwe will not cancel → said plainly (stopFailed: the flow shows it on the step instead of a quiet "stopped")
    for (const cancelStatus of [409, 500]) {
      const s9 = setup({ akowe: { runScript: ['working', 'working', 'done'], cancelStatus } });
      const ac9 = new AbortController();
      const st9 = { id: 's', kind: 'story', needs: [], params: {} };
      const e9 = await throws(s9.k.kinds.story.run(st9, project(), Object.assign(ctxFor(st9, { signal: ac9.signal }), { progress: (f) => { if (f > 0.05) ac9.abort(); } })));
      assert(e9 && e9.code === 'AKOWE_CANCEL_FAILED' && e9.stopFailed === true && /did not stop its writing run/.test(e9.message) && /✖ Cancel/.test(e9.todo), `Akọwe refuses the cancel (HTTP ${cancelStatus}) → AKOWE_CANCEL_FAILED, in plain words with what to do`);
    }
    const s10 = setup({ akowe: { runScript: ['working', 'done'] } });
    const ac10 = new AbortController();
    const st10 = { id: 's', kind: 'story', needs: [], params: {} };
    const realApi = s10.ak.api;
    s10.deps.akoweApi = async (m, p, b) => { if (/\/cancel$/.test(p)) throw new Error('socket hang up'); return realApi(m, p, b); };
    const k10 = K.createKinds(s10.deps);
    const e10 = await throws(k10.kinds.story.run(st10, project(), Object.assign(ctxFor(st10, { signal: ac10.signal }), { progress: (f) => { if (f > 0.05) ac10.abort(); } })));
    assert(e10 && e10.code === 'AKOWE_CANCEL_FAILED' && /did not answer/.test(e10.message), 'the cancel call throws → AKOWE_CANCEL_FAILED ("Akọwe did not answer"), never a crash');

    // #13 Akọwe's own numbers: the step words and the time left are the run's (run_clock.py), not a guess
    const s11 = setup({ akowe: { runScript: ['working', 'working', 'done'], runExtra: (r) => ({ step_index: 3, step_total: 20, total_estimate_s: 9780, left_s: 9300 - r.polls * 60, percent: 5 }) } });
    const st11 = { id: 's', kind: 'story', needs: [], params: { length: 'short_story' } };
    const words11 = [];
    await s11.k.kinds.story.run(st11, project(), Object.assign(ctxFor(st11), { progress: (f, w) => { if (w) words11.push(w); } }));
    assert(words11.some((w) => /^step 3 of 20 · /.test(w)), `the progress words carry Akọwe's own "step 3 of 20" (${words11.find((w) => /step/.test(w))})`);
    assert(st11.memo.akowe_est_s === 9780 && typeof st11.memo.akowe_left_s === 'number' && st11.memo.akowe_left_s <= 9300, 'Akọwe\'s estimate and time left are remembered on the step');
    const est11 = s11.k.kinds.story.estimate(st11);
    assert(est11 && est11.seconds === 9780 && est11.left_s >= 0 && est11.left_s <= 9300, `the story estimate is Akọwe's own once the run exists (${JSON.stringify(est11)})`);
  }

  // ================================================================ collection
  console.log('# 📚 collection');
  {
    const s = setup();
    s.ak.addBook('s1', { title: 'First Tale', length: 'short_story' }, [{ number: 1, title: 'a', words: 5, text: '## Inner heading\nOnce.' }, { number: 2, title: 'b', words: 5, text: 'Twice.' }]);
    s.ak.addBook('s2', { title: 'Second Tale', length: 'short_story' }, [{ number: 1, title: 'a', words: 5, text: 'Again.' }]);
    s.ak.addBook('n1', { title: 'A Novel', length: 'novel' }, [{ number: 1, title: 'a', words: 5, text: 'Long.' }]);
    const pr = project();
    const col = { id: 'collection', kind: 'collection', needs: [], params: {} };
    const r = await run(s.k, pr, col);
    const text = s.ak.o.imported;
    assert(/^# First Tale\n/m.test(text) && /^# Second Tale\n/m.test(text) && !/A Novel/.test(text), 'every short story in Akọwe (no novels) → one chapter each');
    assert(!/Inner heading\n/.test(text.replace('Inner heading\nOnce', '')) && !/^#+ Inner/m.test(text) && /\* \* \*/.test(text), "a story's own headings are not new chapters; its chapters joined with a scene break");
    assert(s.ak.o.created.author_confirms === true && r.outputs[0].kind === 'book' && r.outputs[0].meta.collection === true && r.outputs[0].meta.stories === 2, 'the collection book is made (📥 bring in a book)');
    const s2 = setup();
    s2.ak.addBook('a', { title: 'A', length: 'short_story' }, [{ number: 1, text: 'x' }]);
    const e = await throws(s2.k.kinds.collection.run({ id: 'c', kind: 'collection', needs: [], params: { project_ids: ['a'] } }, project(), ctxFor({})));
    assert(e && e.code === 'NEED_STORIES', 'fewer than two stories → NEED_STORIES');
    // the stories made by earlier stages are the ones gathered
    const s3 = setup();
    s3.ak.addBook('x', { title: 'X', length: 'short_story' }, [{ number: 1, text: 'x1' }]);
    s3.ak.addBook('y', { title: 'Y', length: 'short_story' }, [{ number: 1, text: 'y1' }]);
    s3.ak.addBook('z', { title: 'Z', length: 'short_story' }, [{ number: 1, text: 'z1' }]);
    const pr3 = project({ assets: [{ id: 'b1', kind: 'book', stage_id: 'story', meta: { project_id: 'x' } }, { id: 'b2', kind: 'book', stage_id: 'story-2', meta: { project_id: 'y' } }] });
    await s3.k.kinds.collection.run({ id: 'c', kind: 'collection', needs: ['story', 'story-2'], params: {} }, pr3, ctxFor({}));
    assert(/# X/.test(s3.ak.o.imported) && /# Y/.test(s3.ak.o.imported) && !/# Z/.test(s3.ak.o.imported), 'the stories from the stages it needs are gathered (hand-off)');
  }

  // ================================================================ cover, pictures, trailer, voice
  console.log('# 🎨 cover · pictures · 🎞 trailer · 🗣 voice');
  {
    const s = setup();
    const pr = project({ assets: [{ id: 'b', kind: 'book', stage_id: 'story', label: 'The Keeper', meta: { project_id: 'p9' } }, { id: 'c', kind: 'character', stage_id: 'faces', label: 'Mara', ref: { tab: 'avatars', id: 'a1' }, meta: { lock_id: 'lock-a1' } }, { id: 'ch', kind: 'chapter', stage_id: 'story', label: 'The Keeper — One', meta: { project_id: 'p9', chapter: 1 } }] });
    const cover = await run(s.k, pr, { id: 'cover', kind: 'cover', needs: ['story', 'faces'], params: {} });
    const cb = s.sd.calls[0];
    assert(cb.b.purpose === 'cover' && cb.b.characterLock === 'lock-a1' && cb.from === 'studio' && /no text/.test(cb.b.prompt), "cover: 🎨 Images, purpose cover, the cast's character lock");
    assert(cover.outputs[0].kind === 'cover' && fs.existsSync(cover.outputs[0].path), 'the cover asset has its file');
    const pics = { id: 'pics', kind: 'pictures', needs: ['story', 'faces'], params: { count: 3 } };
    const p = await run(s.k, pr, pics);
    assert(p.outputs.length === 3 && s.sd.calls.slice(1).map((c) => c.b.prompt).join('|') === 'a lighthouse at dusk|a cat on stairs|a storm', 'pictures: one AI wrote the prompts, each made in 🎨 Images');
    assert(s.asks.some((a) => /Chapters: The Keeper — One/.test(a.prompt || '')), 'the picture prompts are asked from the book and its chapters');
    const before = s.sd.calls.length;
    pics.params.count = 4;
    const p2 = await s.k.kinds.pictures.run(pics, pr, Object.assign(ctxFor(pics), { memo: pics.memo }));
    assert(p2.outputs.length === 4 && s.sd.calls.length === before + 1, 'a retry keeps the pictures already made and makes only the rest');
    const t = await run(s.k, pr, { id: 'trailer', kind: 'trailer', needs: ['pics', 'cover', 'story'], params: {} });
    const req = s.trailer.calls[0];
    assert(req.wait === true && req.items[0].type === 'card' && req.items.filter((i) => i.type === 'still').length === 4 && req.items[req.items.length - 1].subtitle === 'Coming soon', 'trailer: a title card, the pictures + cover as moving stills, a closing card');
    assert(t.outputs[0].kind === 'video' && t.outputs[0].meta.trailer && t.outputs[0].path.endsWith('.mp4'), 'the trailer asset (the .mp4 when there is one)');
    await s.k.kinds.trailer.run({ id: 't2', kind: 'trailer', needs: ['pics'], params: { engine: 'video' } }, pr, ctxFor({}));
    assert(s.trailer.calls[1].items.some((i) => i.type === 'shot'), 'engine "video" → shots for the 🎬 video engine');
    const e = await throws(s.k.kinds.trailer.run({ id: 't3', kind: 'trailer', needs: ['nothing'], params: {} }, { assets: [] }, ctxFor({})));
    assert(e && e.code === 'NO_PICTURES', 'a trailer with no pictures → NO_PICTURES');
    // ⏹ Stop while the trailer is being made → it is stopped in 🎬 Video too (its cancel), and the step says CANCELLED
    const acT = new AbortController();
    s.trailer.holdNext = true; s.trailer.onHold = () => acT.abort();
    const eT = await throws(s.k.kinds.trailer.run({ id: 't4', kind: 'trailer', needs: ['pics'], params: {} }, pr, ctxFor({}, { signal: acT.signal })));
    assert(eT && eT.code === 'CANCELLED' && s.trailer.cancels === 1, '⏹ Stop during the trailer → 🎬 Video\'s trailer is cancelled too');
    await s.k.kinds.trailer.run({ id: 't5', kind: 'trailer', needs: ['pics'], params: {} }, pr, ctxFor({}));
    assert(s.trailer.cancels === 1, 'a trailer that finishes is never cancelled');
    s.ak.addBook('p9', { title: 'The Keeper' }, [{ number: 1, title: 'One', words: 3, text: `# One\n\nThe keeper ${SECRET} climbed.` }]);
    const v = await run(s.k, pr, { id: 'voice', kind: 'voice', needs: ['story'], params: {} });
    const said = s.asks.find((a) => a.voiceText).voiceText;
    assert(v.outputs[0].kind === 'audio' && fs.existsSync(v.outputs[0].path) && /climbed/.test(said) && !/^#/.test(said), 'voice: chapter 1 read aloud (headings left out) → an audio asset');
    const s2 = setup({ deps: { sd: null } });
    const e2 = await throws(s2.k.kinds.cover.run({ id: 'c', kind: 'cover', needs: [], params: {} }, project(), ctxFor({})));
    assert(e2 && e2.code === 'NOT_SET_UP' && /🎨 Images/.test(e2.message), 'no 🎨 Images → NOT_SET_UP, in plain words');
  }

  // ================================================================ YouTube: episode, series, shorts, upload, export
  console.log('# 📺 episode · series · ✂ shorts · 📤 upload · 📦 export');
  {
    const s = setup();
    const pr = project({ assets: [{ id: 'c', kind: 'character', stage_id: 'faces', label: 'Mara', ref: { tab: 'avatars', id: 'a1' } }] });
    const ep = { id: 'episode', kind: 'episode', needs: ['faces'], params: {} };
    const r = await run(s.k, pr, ep);
    const save = s.yt.calls.find((c) => c.ch === 'yt:channel-save');
    assert(save && save.p.channel.name === 'The Keeper' && save.p.channel.format === 'long', 'a channel is made from the project (once)');
    assert(s.av.calls.some((c) => c.ch === 'av:use-youtube' && c.p.id === 'a1'), "the cast's avatar hosts the channel");
    const make = s.yt.calls.find((c) => c.ch === 'yt:episode-make');
    assert(make && make.p.wait === true && make.p.until === 'review' && /cat solves/.test(make.p.topic), 'no book → yt:episode-make from the logline, made to ✔ Review');
    assert(r.outputs.some((o) => o.kind === 'video' && o.meta.episode_id && o.ref.tab === 'youtube') && r.outputs.some((o) => o.kind === 'thumbnail'), 'the episode + its thumbnail');
    assert(ep.memo.channel_id && ep.memo.episode_id, 'the channel and the episode are remembered');
    const n0 = s.yt.channels.length;
    await s.k.kinds.episode.run({ id: 'ep2', kind: 'episode', needs: [], params: {} }, pr, ctxFor({}));
    assert(s.yt.channels.length === n0, "the next stage reuses the project's channel");

    s.ak.addBook('bk', { title: 'The Keeper' }, [{ number: 1, title: 'One', words: 10 }, { number: 2, title: 'Two', words: 10 }, { number: 3, title: 'Three', words: 10 }]);
    pr.assets.push({ id: 'b', kind: 'book', stage_id: 'story', meta: { project_id: 'bk' } });
    await s.k.kinds.episode.run({ id: 'ep3', kind: 'episode', needs: ['story'], params: {} }, pr, ctxFor({}));
    assert(s.yt.calls.some((c) => c.ch === 'yt:book-make' && c.p.project_id === 'bk' && c.p.kind === 'story60'), 'with a book → yt:book-make (the story in 60 seconds)');
    const series = { id: 'series', kind: 'series', needs: ['story'], params: { parts: 2, from: 'book' } };
    const sr = await run(s.k, pr, series);
    const bm = s.yt.calls.filter((c) => c.ch === 'yt:book-make' && c.p.kind === 'chapter');
    assert(bm.length === 2 && bm[0].p.chapter === 1 && bm[1].p.chapter === 2 && sr.outputs.filter((o) => o.kind === 'video').every((o, i) => o.meta.part === i + 1), "series from the book: its chapters read one by one, parts numbered");
    const s2 = setup();
    const ir = await s2.k.kinds.series.run({ id: 'series', kind: 'series', needs: [], params: { parts: 3 } }, project(), ctxFor({}));
    assert(s2.yt.calls.some((c) => c.ch === 'yt:series' && c.p.create.parts === 3) && s2.yt.calls.filter((c) => c.ch === 'yt:episode-step').length === 3 && ir.outputs.filter((o) => o.kind === 'video').length === 3, 'series from the idea: yt:series, each part made to ✔ Review');
    const sh = await run(s.k, pr, { id: 'shorts', kind: 'shorts', needs: ['series'], params: { count: 1 } });
    assert(s.yt.calls.filter((c) => c.ch === 'yt:shorts').length === 2 && sh.outputs.filter((o) => o.kind === 'video').every((o) => o.meta.short), 'Shorts cut from each long part');
    const e = await throws(s.k.kinds.shorts.run({ id: 'x', kind: 'shorts', needs: ['none'], params: {} }, { assets: [] }, ctxFor({})));
    assert(e && e.code === 'NO_VIDEO', 'Shorts without a long video → NO_VIDEO');

    const up = { id: 'upload', kind: 'upload', needs: ['series', 'shorts'], params: {} };
    const u = await run(s.k, pr, up);
    const ap = s.yt.calls.filter((c) => c.ch === 'yt:approve');
    assert(ap.length === 4 && ap.every((c) => c.p.by === 'you' && c.p.wait), 'upload: every episode approved (by you — this stage asked you first)');
    assert(u.outputs.every((o) => o.kind === 'upload' && o.meta.exported) && /isn't connected/.test(u.notes), 'YouTube not connected → saved for a manual upload, said plainly');
    const n1 = ap.length;
    await s.k.kinds.upload.run(up, pr, Object.assign(ctxFor(up), { memo: up.memo }));
    assert(s.yt.calls.filter((c) => c.ch === 'yt:approve').length === n1, 'a retry never approves the same episode twice');
    const s3 = setup({ yt: { connected: true } });
    const pr3 = project();
    await run(s3.k, pr3, { id: 'episode', kind: 'episode', needs: [], params: {} });
    const u3 = await s3.k.kinds.upload.run({ id: 'upload', kind: 'upload', needs: ['episode'], params: {} }, pr3, ctxFor({}));
    assert(u3.outputs[0].meta.url && /uploaded/.test(u3.notes), 'connected → uploaded, with its link');
    const s4 = setup({ yt: { failMake: true } });
    const e4 = await throws(s4.k.kinds.episode.run({ id: 'e', kind: 'episode', needs: [], params: {} }, project(), ctxFor({})));
    assert(e4 && e4.code === 'SD_DOWN' && /Stable Diffusion/.test(e4.message), "a part's own error comes through with its own words");

    const ex = await s.k.kinds.export.run({ id: 'export', kind: 'export', needs: [], params: {} }, pr, ctxFor({}));
    const man = JSON.parse(fs.readFileSync(path.join(ex.folder, 'project.json'), 'utf8'));
    assert(fs.existsSync(ex.folder) && man.files.length > 0 && man.files.some((f) => /^episode-/.test(f)) && /Akọwe → Export/.test(ex.notes), 'export: the files + each episode (video, metadata), a project.json, books → export from Akọwe');
  }

  // ================================================================ estimates, logs
  console.log('# estimates, logs');
  {
    const s = setup();
    const pr = project();
    for (const k of K.KIND_NAMES) {
      const v = s.k.kinds[k].estimate({ id: k, kind: k, params: {}, needs: [] }, pr);
      assert(Number.isFinite(v) && v > 0, `${k}: estimate ${v} s`);
    }
    assert(s.k.kinds.story.estimate({ params: { length: 'novel' } }) > s.k.kinds.story.estimate({ params: { length: 'short_story' } }), 'a novel takes longer than a short story');
    // #13 before the run exists: a realistic first guess per chapter, near Akọwe's own (a short story: ~2 h 45 m, not 30 min)
    const short = s.k.kinds.story.estimate({ params: { length: 'short_story' } });
    assert(short >= 2 * 3600 && short <= 3.5 * 3600 && short === K.LENGTH_SECONDS.short_story, `a short story is estimated at ${Math.round(short / 60)} min (Akọwe said 2 h 43 m)`);
    assert(s.k.kinds.story.estimate({ params: { length: 'novel' } }) >= 10 * 3600, 'a novel: many hours');
    assert(s.k.kinds.story.estimate({ params: { project_id: 'x' } }) === 10, 'a book the user picked: seconds');
    assert(s.k.kinds.story.estimate({ params: {}, memo: { akowe_est_s: 7200 } }) === 7200, 'Akọwe\'s remembered estimate wins over the first guess');
    assert(s.k.kinds.story.estimate({ params: {}, memo: { akowe_est_s: 7200, akowe_left_s: null } }) === 7200, 'a new run (time left cleared): just the estimate');
    // run a whole template's worth and check no log carries text
    const pr2 = project();
    for (const st of [{ id: 'cast', kind: 'cast', needs: [], params: {} }, { id: 'story', kind: 'story', needs: ['cast'], params: {} }, { id: 'pics', kind: 'pictures', needs: ['story'], params: { count: 1 } }, { id: 'episode', kind: 'episode', needs: ['story'], params: {} }]) await run(s.k, pr2, st);
    const all = JSON.stringify(s.logs);
    assert(s.logs.length > 3 && !all.includes(SECRET) && !all.includes('The Keeper') && !all.includes('lighthouse'), 'the logs carry codes and numbers only (no idea, title, prompt or book text)');
  }

  // ================================================================ the real parts have what st-kinds calls
  console.log('# contract with the real handlers');
  {
    const dir = path.join(__dirname, '..');
    const src = fs.readFileSync(path.join(dir, 'st-kinds.js'), 'utf8');
    const real = new Set();
    for (const f of fs.readdirSync(dir).filter((n) => /^(av|yt)-.*\.js$/.test(n))) for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/handle\(\s*['"]((?:av|yt):[a-z0-9-]+)['"]/g)) real.add(m[1]);
    const used = [...new Set([...src.matchAll(/call\('(?:av|yt)', '((?:av|yt):[a-z0-9-]+)'/g)].map((m) => m[1]))];
    assert(used.length >= 15, `st-kinds calls ${used.length} av:/yt: channels`);
    const missing = used.filter((c) => !real.has(c));
    assert(!missing.length, missing.length ? `missing handlers: ${missing.join(', ')}` : 'every one is a real handler in av-*.js / yt-*.js');
    const server = path.join(dir, '..', 'akowe', 'akowe', 'server.py');
    if (fs.existsSync(server)) {
      const py = fs.readFileSync(server, 'utf8');
      assert(/parts == \["projects"\] and method == "POST"/.test(py) && /parts == \["autobook"\] and method == "POST"/.test(py) && /"resume": ab\.resume/.test(py) && /rest\[0\] == "chapters"/.test(py) && /parts\[0\] in \("import", "grow"\)/.test(py), "Akọwe's server has the endpoints the story / collection stages use");
      const imp = fs.readFileSync(path.join(dir, '..', 'akowe', 'akowe', 'book_import.py'), 'utf8');
      assert(/parts == \["read"\] and method == "POST"/.test(imp) && /parts\[1\] == "create"/.test(imp) && /author_confirms/.test(imp), '📥 bring in a book: read + create (author_confirms)');
    }
    const vt = require('../video-trailer');
    const nz = vt.normalizeTrailer({ book: 'B', title: 'B', items: [{ type: 'card', text: 'B', subtitle: 's', seconds: 3 }, { type: 'shot', prompt: 'p', seconds: 4 }], mp4: true, wait: true, from: 'studio' });
    assert(!nz.error, 'the trailer request st-kinds sends is one video-trailer.js accepts');
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
