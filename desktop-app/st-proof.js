'use strict';
/*
 * st-proof.js — 🧪 "Prove it on my PC": a tiny REAL project, end to end, through the parts' own channels, each step
 * timed and checked, and a CODES-ONLY report the user can send back for analysis.
 *
 *   🩺 health   → st-health (every part's own status)
 *   📖 story    → Akọwe: a new 1-chapter short story (POST /api/projects, POST /api/autobook), watched until done
 *   🧑‍🎨 avatar   → av:save (a small cat character) + av:refs-make (one reference picture)
 *   🎨 pictures → av:render × 3 (the avatar's own look → the Images module)
 *   🎬 clip     → video:animate (the first picture → a 10-second clip; video:generate-t2v when there is no picture)
 *   📺 episode  → yt:channel-save (one "🧪 Proof run" channel, reused) + yt:book-make (chapter 1 of the story → an
 *                 episode, the yt-book bridge) — or yt:episode-make from a topic when there is no story — until Review:
 *                 the video, thumbnail and metadata are made and saved. NOTHING is uploaded here.
 *   ⬆ upload   → ONLY when the user ticked "upload it": yt:approve with privacy "private". Not ticked = skipped.
 *
 * A step that needs an earlier one's output is skipped (code NEEDS_<step>) when that one failed. ⏹ Stop asks the part
 * that is working to stop (Akọwe run cancel, video:cancel, the episode's stop) and skips the rest.
 *
 * The report (buildReport) holds codes, counts, seconds, the app version and the PC's OS / CPU count / RAM — NEVER book
 * text, prompts, titles, keys or file paths. assertCodesOnly() refuses any string that is not a short code, so a
 * future change cannot leak text into it by accident.
 *
 *   createProofRun({ invoke, akoweApi, health, log, now, sleep, pollMs }) -> { start(opts), stop(), status(), report(env) }
 */

const STEPS = Object.freeze([
  { id: 'health', title: '🩺 Check every part', limitMs: 90 * 1000 },
  { id: 'story', title: '📖 A 1-chapter story (Akọwe)', limitMs: 60 * 60 * 1000 },
  { id: 'avatar', title: '🧑‍🎨 An avatar', limitMs: 15 * 60 * 1000 },
  { id: 'pictures', title: '🎨 3 pictures', limitMs: 20 * 60 * 1000 },
  { id: 'clip', title: '🎬 A 10-second clip', limitMs: 40 * 60 * 1000 },
  { id: 'episode', title: '📺 A YouTube episode (made and saved, not uploaded)', limitMs: 60 * 60 * 1000 },
  { id: 'upload', title: '⬆ Upload it to YouTube (private) — only if ticked', limitMs: 20 * 60 * 1000 },
]);
const STEP_IDS = STEPS.map((s) => s.id);
// What this tiny project is about. Fixed words of the app (not the user's), sent to the parts — never to the report.
const IDEA = Object.freeze({
  title: 'The Lighthouse Cat (proof run)',
  idea: 'A cozy one-chapter mystery: a lighthouse keeper\'s ginger cat notices the lamp flickering in a pattern and leads the keeper to a lost fishing boat.',
  genre: 'cozy mystery',
  character: 'Saffron, a small ginger cat with green eyes, a white chest and a notch in her left ear',
  topic: 'How a lighthouse keeper\'s cat found a lost boat — a 1-minute cozy mystery',
  clip: 'the ginger cat on the lighthouse gallery at dusk, the lamp turning, gentle sea wind',
});
const CHANNEL_NAME = '🧪 Proof run';

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const codeOf = (v, d) => (String(v == null || v === '' ? d || 'UNKNOWN' : v).slice(0, 60).toUpperCase().replace(/[^A-Z0-9_.:-]+/g, '_').replace(/^_+|_+$/g, '') || 'UNKNOWN');
const errCode = (r, d) => codeOf(r && (r.error || r.code || (r.status ? `HTTP_${r.status}` : '')), d);
const httpOk = (r) => r && r.status >= 200 && r.status < 300;
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

class StepError extends Error { constructor(code, counts) { super(code); this.code = code; this.counts = counts || null; } }
const fail = (code, counts) => { throw new StepError(codeOf(code), counts); };

/** A time limit around one step; the late answer is dropped. */
function withLimit(p, ms) {
  return new Promise((resolve, reject) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; reject(new StepError('TIMEOUT')); } }, ms);
    Promise.resolve().then(p).then((v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } }, (e) => { if (!done) { done = true; clearTimeout(t); reject(e); } });
  });
}

function createProofRun(deps = {}) {
  const invoke = typeof deps.invoke === 'function' ? deps.invoke : async () => ({ ok: false, error: 'NO_SUCH_CONTROL' });
  const akoweApi = typeof deps.akoweApi === 'function' ? deps.akoweApi : async () => ({ status: 0, error: 'NOT_READY' });
  const now = deps.now || (() => Date.now());
  const sleep = deps.sleep || sleepMs;
  const pollMs = Number(deps.pollMs) > 0 ? Number(deps.pollMs) : 5000;
  const limits = isObj(deps.limits) ? deps.limits : {};
  const log = (k, d) => { try { if (deps.log) deps.log(k, d); } catch (_) {} };

  let run = null; // { id, started_at, ended_at, opts, steps: [], state, stopping, data, health }
  let lastDone = null;

  const stopped = () => !!(run && run.stopping);
  async function poll(fn, ms) { // fn() -> value when done, else undefined; ends on ⏹
    const end = now() + ms;
    for (;;) {
      if (stopped()) fail('STOPPED');
      const v = await fn();
      if (v !== undefined) return v;
      if (now() >= end) fail('TIMEOUT');
      await sleep(pollMs);
    }
  }

  // ------------------------------------------------------------------------------------------- the steps
  const IMPL = {
    async health(d) {
      if (!deps.health || typeof deps.health.check !== 'function') fail('NO_HEALTH');
      const h = await deps.health.check({ fresh: true });
      d.health = h;
      const c = (h && h.counts) || {};
      return { code: c.bad ? 'PARTS_NEED_FIXING' : c.warn ? 'PARTS_TO_LOOK_AT' : 'OK', counts: { ok: c.ok || 0, warn: c.warn || 0, bad: c.bad || 0 } };
    },
    async story(d) {
      const made = await akoweApi('POST', '/api/projects', { name: IDEA.title, profile: { title: IDEA.title, idea: IDEA.idea, genre: IDEA.genre, length: 'short_story', chapters: 1 } }, 30000);
      if (!httpOk(made)) fail(made && made.status ? `PROJECT_HTTP_${made.status}` : 'AKOWE_DOWN');
      const pid = made.json && (made.json.project_id || made.json.id);
      if (!pid) fail('NO_PROJECT_ID');
      d.pid = String(pid);
      const started = await akoweApi('POST', '/api/autobook', { author_confirms: true, continue_project: d.pid, length: 'short_story' }, 30000);
      if (!httpOk(started)) fail(started && started.status === 409 ? 'AKOWE_BUSY' : started && started.status ? `RUN_HTTP_${started.status}` : 'AKOWE_DOWN');
      const rid = started.json && (started.json.id || started.json.run_id);
      if (!rid) fail('NO_RUN_ID');
      d.runId = String(rid);
      let polls = 0;
      const last = await poll(async () => {
        polls++;
        const r = await akoweApi('GET', `/api/autobook/${encodeURIComponent(d.runId)}`, undefined, 15000);
        if (!httpOk(r) || !r.json) return undefined; // Akọwe busy for a moment: look again
        const st = String(r.json.status || '');
        if (st === 'done' || st === 'cancelled' || st === 'failed' || (st === 'paused' && (r.json.needs_decision || r.json.problem))) return r.json;
        return undefined;
      }, (limits.story || STEPS[1].limitMs) - 5000);
      const counts = { polls, steps_done: Number(last.steps_done) || 0, steps_total: Number(last.steps_total) || 0 };
      if (last.status === 'done') return { code: 'OK', counts };
      if (last.status === 'paused') fail(`RUN_NEEDS_YOU_${(last.problem && last.problem.code) || 'DECISION'}`, counts);
      fail(`RUN_${last.status}${last.problem && last.problem.code ? `_${last.problem.code}` : ''}`, counts);
    },
    async avatar(d) {
      const r = await invoke('av:save', { avatar: { name: 'Saffron (proof run)', profile: { identity_text: IDEA.character } } });
      if (!r || !r.ok || !r.avatar || !r.avatar.id) fail(errCode(r, 'AVATAR_NOT_SAVED'));
      d.avatarId = r.avatar.id;
      const refs = await invoke('av:refs-make', { id: d.avatarId, count: 1, wait: true });
      if (!refs || !refs.ok) fail(errCode(refs, 'REFS_FAILED'));
      return { code: 'OK', counts: { refs: Number(refs.made) || 0 } };
    },
    async pictures(d) {
      if (!d.avatarId) fail('NEEDS_AVATAR');
      d.pictures = [];
      const codes = [];
      for (let i = 0; i < 3; i++) {
        if (stopped()) fail('STOPPED');
        const r = await invoke('av:render', { id: d.avatarId, place: i === 0 ? 'a lighthouse gallery at dusk' : i === 1 ? 'a cosy keeper\'s kitchen' : 'a rocky shore with a small boat', wait: true });
        const p = r && r.ok && ((r.render && r.render.path) || r.path);
        if (p) d.pictures.push(String(p)); else codes.push(errCode(r, 'RENDER_FAILED'));
      }
      const counts = { made: d.pictures.length, asked: 3 };
      if (!d.pictures.length) fail(codes[0] || 'NO_PICTURES', counts);
      return { code: d.pictures.length === 3 ? 'OK' : `ONLY_${d.pictures.length}_OF_3`, counts };
    },
    async clip(d) {
      const fromPicture = !!(d.pictures && d.pictures[0]);
      const r = fromPicture
        ? await invoke('video:animate', { image: d.pictures[0], prompt: IDEA.clip, seconds: 10, purpose: 'test' })
        : await invoke('video:generate-t2v', { prompt: IDEA.clip, seconds: 10, purpose: 'test' });
      if (!r || !r.ok || !r.path) fail(errCode(r, 'CLIP_FAILED'));
      d.clip = String(r.path);
      const secs = Number(r.seconds) || 0;
      return { code: secs && secs < 9 ? 'SHORTER_THAN_10S' : 'OK', counts: { seconds: Math.round(secs * 10) / 10, from_picture: fromPicture ? 1 : 0 } };
    },
    async episode(d) {
      const list = await invoke('yt:channels', {});
      const have = list && Array.isArray(list.channels) ? list.channels.find((c) => c && c.name === CHANNEL_NAME) : null;
      let channelId = have && have.id;
      if (!channelId) {
        const c = await invoke('yt:channel-save', { channel: { name: CHANNEL_NAME, format: 'shorts', language: 'en' } });
        if (!c || !c.ok || !c.channel) fail(errCode(c, 'CHANNEL_NOT_SAVED'));
        channelId = c.channel.id;
      }
      d.channelId = channelId;
      const fromStory = !!(d.pid && d.storyOk);
      const r = fromStory
        ? await invoke('yt:book-make', { channel_id: channelId, project_id: d.pid, kind: 'chapter', chapter: 1, wait: true })
        : await invoke('yt:episode-make', { channel_id: channelId, topic: IDEA.topic, until: 'review', allowRepeat: true, wait: true });
      const ep = r && r.episode;
      if (ep && ep.id) d.episodeId = ep.id;
      if (!r || !r.ok || !ep) fail(errCode(r, 'EPISODE_FAILED'));
      const files = ep.files || {};
      const counts = { from_story: fromStory ? 1 : 0, scenes: Number(ep.scenes) || (ep.script && Array.isArray(ep.script.scenes) ? ep.script.scenes.length : 0), has_video: files.video ? 1 : 0, has_thumbnail: files.thumbnail ? 1 : 0 };
      if (ep.state !== 'review') fail(`EPISODE_${ep.state || 'NOT_READY'}`, counts);
      if (!files.video) fail('NO_VIDEO_FILE', counts);
      return { code: 'OK', counts };
    },
    async upload(d) {
      if (!d.episodeId) fail('NEEDS_EPISODE');
      const r = await invoke('yt:approve', { episode_id: d.episodeId, meta: { privacy: 'private' }, wait: true });
      if (!r || !r.ok) fail(errCode(r, 'UPLOAD_FAILED'));
      const ep = r.episode || {};
      if (ep.youtube && ep.youtube.video_id) return { code: 'UPLOADED_PRIVATE', counts: { uploaded: 1 } };
      if (ep.exported || r.exporting) return { code: 'NOT_CONNECTED_SAVED_FOR_MANUAL', counts: { uploaded: 0 } };
      return { code: errCode({ error: ep.state }, 'UPLOAD_UNKNOWN'), counts: { uploaded: 0 } };
    },
  };
  // a step that needs another one's output
  const NEEDS = { pictures: 'avatar', upload: 'episode' };

  async function cancelWorking(step, d) { // ⏹: ask the part that is working to stop (best effort)
    try {
      if (step === 'story' && d.runId) await akoweApi('POST', `/api/autobook/${encodeURIComponent(d.runId)}/cancel`, {}, 10000);
      else if (step === 'clip') await invoke('video:cancel', {});
      else if (step === 'episode' && d.episodeId) await invoke('yt:episode-step', { episode_id: d.episodeId, step: 'stop' });
    } catch (_) { /* best effort */ }
  }

  async function go() {
    const r = run;
    const d = r.data;
    for (const s of r.steps) {
      if (r.stopping) { s.state = 'skipped'; s.code = 'STOPPED'; continue; }
      if (!r.opts.steps.includes(s.id)) { s.state = 'skipped'; s.code = s.id === 'upload' ? 'NOT_TICKED' : 'NOT_CHOSEN'; continue; }
      const need = NEEDS[s.id];
      if (need && !r.steps.some((x) => x.id === need && x.state === 'done')) { s.state = 'skipped'; s.code = codeOf(`NEEDS_${need}`); continue; }
      s.state = 'running'; s.started_at = now(); r.current = s.id;
      log('st-proof', { run: r.id, step: s.id, state: 'running' });
      try {
        const out = await withLimit(() => IMPL[s.id](d), limits[s.id] || STEPS.find((x) => x.id === s.id).limitMs);
        s.state = 'done'; s.code = codeOf(out && out.code, 'OK'); s.counts = (out && out.counts) || null;
        if (s.id === 'story') d.storyOk = true;
      } catch (e) {
        s.state = 'failed'; s.code = e instanceof StepError ? e.code : 'ERROR'; s.counts = (e && e.counts) || null;
        if (s.code === 'STOPPED' || r.stopping) { s.state = 'skipped'; s.code = 'STOPPED'; }
      }
      s.ended_at = now(); s.seconds = Math.round((s.ended_at - s.started_at) / 100) / 10;
      log('st-proof', { run: r.id, step: s.id, state: s.state, code: s.code, s: s.seconds });
    }
    r.current = null;
    r.ended_at = now();
    r.state = r.stopping ? 'stopped' : r.steps.some((x) => x.state === 'failed') ? 'failed' : 'done';
    log('st-proof', { run: r.id, state: r.state, done: r.steps.filter((x) => x.state === 'done').length, failed: r.steps.filter((x) => x.state === 'failed').length });
    lastDone = r;
  }

  /** opts: { upload?: boolean, steps?: [ids] (default all but upload; upload only when upload === true) } */
  function start(opts = {}) {
    if (run && run.state === 'running') return { ok: false, error: 'BUSY', message: 'A proof run is going already — wait for it, or press ⏹ Stop.' };
    let steps = Array.isArray(opts.steps) && opts.steps.length ? opts.steps.map(String).filter((x) => STEP_IDS.includes(x)) : STEP_IDS.slice();
    steps = steps.filter((x) => x !== 'upload');
    if (opts.upload === true) steps.push('upload'); // ⬆ ONLY when the user ticked it
    if (!steps.length) return { ok: false, error: 'NO_STEPS', message: 'Pick at least one step.' };
    run = {
      id: `proof-${now().toString(36)}`, started_at: now(), ended_at: null, state: 'running', stopping: false, current: null,
      opts: { upload: opts.upload === true, steps },
      steps: STEPS.map((s) => ({ id: s.id, title: s.title, state: 'waiting', code: null, seconds: null, counts: null })),
      data: {},
    };
    log('st-proof', { run: run.id, state: 'start', steps: steps.length, upload: run.opts.upload });
    run.promise = go().catch(() => { if (run) { run.state = 'failed'; run.ended_at = now(); lastDone = run; } });
    return { ok: true, started: true, run: view(run) };
  }
  async function stop() {
    if (!run || run.state !== 'running') return { ok: true, idle: true };
    run.stopping = true;
    await cancelWorking(run.current, run.data);
    log('st-proof', { run: run.id, state: 'stopping', at: run.current || '' });
    return { ok: true, stopping: true };
  }
  function view(r) {
    if (!r) return null;
    const t = now();
    return {
      id: r.id, state: r.state, current: r.current, upload: r.opts.upload, started_at: r.started_at, ended_at: r.ended_at,
      seconds: Math.round(((r.ended_at || t) - r.started_at) / 1000),
      steps: r.steps.map((s) => ({ id: s.id, title: s.title, state: s.state, code: s.code, seconds: s.state === 'running' && s.started_at ? Math.round((t - s.started_at) / 1000) : s.seconds, counts: s.counts })),
    };
  }
  function status() { return { ok: true, running: !!(run && run.state === 'running'), run: view(run), steps: STEPS.map((s) => ({ id: s.id, title: s.title })) }; }
  /** The codes-only report of the last (or the current) run. env: { version, platform, arch, cpus, ramBytes, release } */
  function report(env = {}) {
    const r = run || lastDone;
    if (!r) return { ok: false, error: 'NO_RUN', message: 'Run 🧪 Prove it on my PC first.' };
    const rep = buildReport(r, env);
    assertCodesOnly(rep);
    return { ok: true, report: rep, text: formatReport(rep), running: r.state === 'running' };
  }
  return { start, stop, status, report, _run: () => run, wait: () => (run && run.promise) || Promise.resolve() };
}

// ------------------------------------------------------------------------------------------- the report
const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
function cleanCounts(c) {
  const out = {};
  if (!isObj(c)) return out;
  for (const [k, v] of Object.entries(c)) if (/^[a-z_]{1,24}$/.test(k) && Number.isFinite(Number(v))) out[k] = Math.round(Number(v) * 10) / 10;
  return out;
}
function buildReport(r, env = {}) {
  const h = r.data && r.data.health;
  const ver = String(env.version || '').match(/^\d+(\.\d+){0,3}([-.][0-9A-Za-z.]{1,20})?$/) ? String(env.version) : 'UNKNOWN';
  const rep = {
    kind: 'autoinjector-proof-report', v: 1,
    made_at: new Date(r.ended_at || r.started_at || Date.now()).toISOString().slice(0, 19) + 'Z',
    app: { version: ver },
    pc: {
      platform: codeOf(env.platform, 'UNKNOWN').toLowerCase(), arch: codeOf(env.arch, 'UNKNOWN').toLowerCase(),
      os_major: Number.parseInt(String(env.release || ''), 10) || 0,
      cpus: Number(env.cpus) || 0, ram_gb: env.ramBytes ? Math.round(Number(env.ramBytes) / 1073741824) : 0,
    },
    state: codeOf(r.state).toLowerCase(),
    upload_ticked: !!(r.opts && r.opts.upload),
    seconds: Math.round(((r.ended_at || Date.now()) - r.started_at) / 1000),
    steps: r.steps.map((s) => ({ id: SAFE_ID.test(s.id) ? s.id : 'step', state: codeOf(s.state).toLowerCase(), code: s.code ? codeOf(s.code) : '', seconds: Number(s.seconds) || 0, counts: cleanCounts(s.counts) })),
    health: h && Array.isArray(h.rows) ? {
      counts: cleanCounts(h.counts),
      rows: h.rows.map((x) => ({ id: SAFE_ID.test(String(x.id)) ? String(x.id) : 'part', status: ['ok', 'warn', 'bad'].includes(x.status) ? x.status : 'warn', code: codeOf(x.code) })),
    } : null,
  };
  return rep;
}
// every string in the report must be a short code (letters, digits, _ . : - and space) — no paths, no sentences
const CODE_RE = /^[A-Za-z0-9_.:\- ]{0,64}$/;
function assertCodesOnly(x, where = 'report') {
  if (typeof x === 'string') { if (!CODE_RE.test(x)) throw new Error(`NOT_A_CODE at ${where}`); return true; }
  if (Array.isArray(x)) { x.forEach((v, i) => assertCodesOnly(v, `${where}[${i}]`)); return true; }
  if (isObj(x)) { for (const [k, v] of Object.entries(x)) { if (!/^[a-z_0-9]{1,24}$/.test(k)) throw new Error(`BAD_KEY at ${where}`); assertCodesOnly(v, `${where}.${k}`); } return true; }
  if (x == null || typeof x === 'number' || typeof x === 'boolean') return true;
  throw new Error(`BAD_VALUE at ${where}`);
}
const MARK = { done: '✅', failed: '❌', skipped: '⏭', running: '⏳', waiting: '·' };
function formatReport(rep) {
  const lines = [
    'AutoInjector — 🧪 real-PC proof report (codes only: no book text, prompts, keys or file paths)',
    `made ${rep.made_at} · app ${rep.app.version} · ${rep.pc.platform} ${rep.pc.arch} (OS ${rep.pc.os_major}) · ${rep.pc.cpus} CPUs · ${rep.pc.ram_gb} GB RAM`,
    `result: ${rep.state} in ${rep.seconds} s · upload ticked: ${rep.upload_ticked ? 'yes' : 'no'}`, '',
    'STEPS',
  ];
  for (const s of rep.steps) {
    const c = Object.entries(s.counts || {}).map(([k, v]) => `${k}=${v}`).join(' ');
    lines.push(`  ${MARK[s.state] || '?'} ${s.id.padEnd(9)} ${String(s.state).padEnd(8)} ${String(s.seconds).padStart(7)} s  ${s.code}${c ? `  (${c})` : ''}`);
  }
  if (rep.health) {
    lines.push('', `HEALTH  ok=${rep.health.counts.ok || 0} warn=${rep.health.counts.warn || 0} bad=${rep.health.counts.bad || 0}`);
    for (const x of rep.health.rows) lines.push(`  ${x.status === 'ok' ? '✅' : x.status === 'bad' ? '❌' : '⚠️'} ${x.id.padEnd(16)} ${x.code}`);
  }
  lines.push('', 'JSON', JSON.stringify(rep));
  return lines.join('\n');
}

module.exports = { createProofRun, buildReport, formatReport, assertCodesOnly, STEPS, STEP_IDS, IDEA, CHANNEL_NAME, codeOf };
