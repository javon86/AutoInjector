'use strict';
/*
 * av-main.js — 🧑‍🎨 Avatars in the main process: the store (av-store.js), the 3-AI planning (av-plan.js) and every
 * av:* IPC channel the 🧑‍🎨 tab (av-studio.js), 🎩 Alfred and 📱 the phone use. main.js only calls
 * installAvatars({...}) with the same helpers it gives 📺 YouTube (askPane / paneProblem / localAsk / akoweApi …).
 * AVATARS.md lists every channel, its payload and the live 'av:event' broadcasts.
 *
 * The look (av-look.js: references, identity-keeping renders, same-person check) and the uses (av-use.js: books,
 * YouTube host, animate) are separate parts loaded when they are in this build; without them those channels answer
 * a plain "not set up yet" (error NOT_SET_UP) and everything else keeps working.
 * Long jobs (plan, references, render, animate) return a job id at once; progress and the end go out as
 * broadcast('av:event', {type, job, id, state, step, …}); av:plan-status reads a job. { wait: true } waits instead.
 * Logs: ids, steps, codes, numbers — never profile text, a prompt or a path the user named.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const storeLib = require('./av-store');
const planLib = require('./av-plan');

const SITES = ['chatgpt', 'claude', 'gemini'];
const LABEL = planLib.LABEL;
const IMAGE_EXT = /\.(png|jpe?g|webp)$/i;
const NOT_SET_UP = {
  look: 'Making pictures of avatars is not set up yet in this build.',
  use: 'Using avatars in books, YouTube and video is not set up yet in this build.',
};

function tryRequire(name) {
  try { return require(name); } catch (e) { if (e && e.code === 'MODULE_NOT_FOUND' && String(e.message).includes(name.replace('./', ''))) return null; throw e; }
}
function fileUrl(p, v) { try { return p ? `${pathToFileURL(p).href}${v ? `?v=${encodeURIComponent(v)}` : ''}` : null; } catch (_) { return null; } }
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** av-look / av-use throw Error with .code (NO_CONSENT, SD_NOT_CONNECTED, …) and a plain .message: pass those on */
function codedError(e) {
  if (e && typeof e.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(e.code)) return { ok: false, error: e.code, message: String(e.say || e.message || e.code).slice(0, 400) };
  return null;
}

function installAvatars(h) {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; return h.ipcMain.handle(ch, fn); } };
  const log = (k, d) => { try { h.logEvent(k, d); } catch (_) {} };
  const broadcast = (p) => { try { h.broadcast('av:event', p); } catch (_) {} };
  const root = typeof h.root === 'function' ? h.root() : h.root;
  const store = storeLib.createAvStore({ root, log });
  store.subscribe((what, data) => broadcast(Object.assign({ type: what }, data)));

  // ---------------- the other parts (loaded when they are in this build)
  const mods = {};
  function part(name) {
    if (mods[name] === undefined) {
      try { mods[name] = tryRequire(`./av-${name}`); } catch (_) { mods[name] = null; log('av-main', { step: `${name}-load`, outcome: 'error', severity: 'warn' }); }
    }
    return mods[name];
  }
  const look = () => part('look');
  const use = () => part('use');
  const notSetUp = (which) => ({ ok: false, error: 'NOT_SET_UP', message: NOT_SET_UP[which] });
  // av-look.js's deps (AVATARS.md): read fresh each call, so a model / ComfyUI started later is seen
  function lookDeps() {
    const md = (() => { try { return typeof h.mediaDeps === 'function' ? h.mediaDeps() || {} : {}; } catch (_) { return {}; } })();
    const pick = (fn) => { try { return typeof fn === 'function' ? fn() : fn || null; } catch (_) { return null; } };
    return {
      sd: pick(h.sd) || md.images || null, video: md.video || pick(h.video), comfyBase: h.comfyBase || null, // sd: sd-studio (status, requestFrom)
      fetch: h.fetch || ((...a) => fetch(...a)), library: pick(h.library), judge: pick(h.judge), log, root, store,
    };
  }
  function useDeps() {
    const yt = (() => { try { return typeof h.yt === 'function' ? h.yt() : h.yt || null; } catch (_) { return null; } })();
    // akoweConn: { base, token } of Akọwe's server, for av-use's raw (non-JSON) uploads such as PNG art into a book
    return Object.assign(lookDeps(), { akoweApi: h.akoweApi || null, akoweConn: typeof h.akoweConn === 'function' ? h.akoweConn : null, yt, look: look() });
  }

  // ---------------- the AIs (the same pane path 📺 YouTube uses; Alfred's local model when chosen)
  async function askOne(who, prompt, signal, extra) { // extra.attach: a picture to send along (panes only)
    if (who === 'local') {
      if (typeof h.localAsk !== 'function') return { ok: false, error: 'NO_LOCAL', say: 'Alfred\'s local AI is not set up' };
      return h.localAsk(prompt, { signal });
    }
    const problem = h.paneProblem ? h.paneProblem(who) : null;
    if (problem) return { ok: false, error: problem.code || 'NOT_READY', say: problem.say };
    if (typeof h.askPane !== 'function') return { ok: false, error: 'NO_PANES' };
    return h.askPane(who, prompt, Object.assign({ signal, freshChat: true, timeoutMs: Number(process.env.AUTOINJECTOR_AV_AI_MS) || 300000 }, extra && extra.attach ? { attach: extra.attach } : {}));
  }
  const available = (who) => (who === 'local' ? typeof h.localAsk === 'function' : SITES.includes(who) && typeof h.askPane === 'function' && !(h.paneProblem && h.paneProblem(who)));
  // is Alfred's local model really answering (main.js: the ai-lanes probe)? Without a probe, a localAsk counts as ready.
  async function localReady() {
    if (typeof h.localAsk !== 'function') return false;
    if (typeof h.localReady !== 'function') return true;
    try { return !!(await h.localReady()); } catch (_) { return false; }
  }

  // ---------------- jobs (plan, references, render, animate)
  const jobs = new Map();
  function startJob(kind, avatarId, run) {
    const job = { job: `j-${crypto.randomBytes(4).toString('hex')}`, kind, id: avatarId || null, state: 'running', step: 'starting', started_at: new Date().toISOString(), ctl: new AbortController() };
    jobs.set(job.job, job);
    const step = (s, extra) => { job.step = s; broadcast(Object.assign({ type: kind, job: job.job, id: job.id, state: 'running', step: s }, extra || {})); };
    job.promise = (async () => {
      let r;
      try { r = await run({ step, signal: job.ctl.signal, job }); } catch (e) {
        log('av-main', { step: `${kind}-job`, outcome: 'error', code: (e && e.code) || 'ERROR', severity: 'warn' });
        r = codedError(e) || { ok: false, error: 'ERROR', message: 'Something went wrong on my side.' };
      }
      r = r || { ok: false, error: 'ERROR' };
      job.state = r.ok ? 'done' : 'failed'; job.result = r; job.ended_at = new Date().toISOString();
      broadcast(Object.assign({ type: kind, job: job.job, id: job.id || (r.avatar && r.avatar.id) || null, state: job.state, ok: !!r.ok, error: r.error, message: r.message }, r.created ? { created: true } : {}));
      for (const [k, j] of jobs) if (j.state !== 'running' && jobs.size > 50) jobs.delete(k); // keep the last ones
      return r;
    })();
    return job;
  }
  const jobView = (j) => (j ? { job: j.job, kind: j.kind, id: j.id, state: j.state, step: j.step, started_at: j.started_at, ended_at: j.ended_at || null, result: j.state === 'running' ? null : j.result } : null);
  async function jobReply(job, wait, extra) {
    if (wait) return job.promise;
    return Object.assign({ ok: true, started: true, job: job.job, id: job.id }, extra || {});
  }
  const busy = (avatarId, kind) => [...jobs.values()].some((j) => j.state === 'running' && j.id === avatarId && j.kind === kind);

  // ---------------- what the channels answer with
  function decorate(a) {
    if (!a) return null;
    const v = a.updated_at;
    return Object.assign({}, a, {
      look: Object.assign({}, a.look, { refs: a.look.refs.map((r) => Object.assign({}, r, { url: fileUrl(r.path, v) })) }),
      renders: a.renders.map((r) => Object.assign({}, r, { url: fileUrl(r.path, v), video_url: r.video ? fileUrl(r.video, v) : undefined })),
      source_labels: Object.fromEntries(Object.entries(a.sources).map(([k, w]) => [k, LABEL[w] || w])),
      folder: store.dir(a.id), busy: [...jobs.values()].filter((j) => j.state === 'running' && j.id === a.id).map((j) => j.kind),
    });
  }
  function summaryOf(a) { const s = store.summary(a); s.picture_url = fileUrl(s.picture, a.updated_at); return s; }
  const NO_AVATAR = { ok: false, error: 'NO_AVATAR', message: 'That avatar was not found.' };
  const need = (p) => store.get(String(p.id || p.avatar_id || ''));
  const safe = (fn) => async (_e, p) => {
    try { return await fn(isObj(p) ? p : {}); }
    catch (e) { const c = codedError(e); if (c) { log('av-main', { step: 'ipc', outcome: c.error, severity: 'warn' }); return c; } log('av-main', { step: 'ipc', outcome: 'error', detail: String((e && e.message) || e).replace(/[A-Za-z]:\\[^\s]+|\/[^\s]+/g, '…').slice(0, 120), severity: 'warn' }); return { ok: false, error: 'ERROR', message: 'Something went wrong on my side.' }; }
  };

  // ================================================================ IPC (AVATARS.md)
  ipcMain.handle('av:list', safe(() => {
    const avatars = store.list().map(summaryOf);
    return { ok: true, avatars, fields: storeLib.FIELDS, groups: storeLib.GROUPS, who: storeLib.WHO_LABEL, views: storeLib.REF_VIEWS, folder: root };
  }));
  ipcMain.handle('av:get', safe((p) => { const a = need(p); return a ? { ok: true, avatar: decorate(a) } : NO_AVATAR; }));
  // create (no id) or change: { id?, name?, profile? (the whole form — what changed becomes the user's), take? {path, from}, look?, wardrobe?/poses?/places? }
  ipcMain.handle('av:save', safe((p) => {
    const body = isObj(p.avatar) ? Object.assign({}, p.avatar, { id: p.avatar.id || p.id }) : p;
    if (!body.id) {
      const r = store.create({ name: body.name, profile: body.profile, wardrobe: body.wardrobe, poses: body.poses, places: body.places });
      return r.ok ? { ok: true, created: true, avatar: decorate(r.avatar) } : r;
    }
    const r = store.save(String(body.id), body);
    return r.ok ? { ok: true, avatar: decorate(r.avatar), changed: r.changed } : r;
  }));
  ipcMain.handle('av:remove', safe((p) => store.remove(String(p.id || ''))));

  // 🧠 plan with the 3 AIs: { id? (else a new avatar), text, mode: vote|merge, ais?: [chatgpt, claude, gemini, local], profile? (the user's own fields), wait? }
  ipcMain.handle('av:plan', safe(async (p) => {
    let a = p.id ? need(p) : null;
    if (p.id && !a) return NO_AVATAR;
    if (a && busy(a.id, 'plan')) return { ok: false, error: 'BUSY', message: 'The AIs are already planning this avatar.' };
    const text = String(p.text || '').trim();
    const userProfile = isObj(p.profile) ? p.profile : null;
    if (!text && !userProfile && !(a && Object.keys(storeLib.flatten(a.profile)).length)) return { ok: false, error: 'EMPTY', message: 'Write a few words about the avatar first.' };
    // a NEW avatar is only made once a profile has arrived — a failed plan leaves no empty "New avatar" behind
    if (a && userProfile) {
      const s = store.applyProfile(a.id, userProfile, 'user');
      if (s.ok) a = s.avatar;
    }
    const mode = p.mode === 'merge' ? 'merge' : 'vote';
    const job = startJob('plan', a ? a.id : null, async ({ step, signal }) => {
      let id = a ? a.id : null;
      const cur = id ? store.get(id) : null;
      if (id && !cur) return NO_AVATAR;
      const localUp = await localReady(); // really answering, not just a model name in the settings
      const r = await planLib.planAvatar({ text, profile: cur ? undefined : userProfile || undefined, keep: cur ? { profile: cur.profile, sources: cur.sources } : undefined }, {
        askOne, available: (w) => (w === 'local' ? localUp : available(w)), log, mode, signal, ais: Array.isArray(p.ais) ? p.ais.map(String) : undefined,
        onProgress: (x) => step(x.step, { who: x.who ? LABEL[x.who] : undefined }),
      });
      const plan = { pitches: (r.pitches || []).map((x) => ({ who: x.who, label: x.label, profile: x.profile || null, error: x.error })), votes: r.votes || [], method: r.method, winner: r.winner || null, check: r.check || null, mode, at: new Date().toISOString(), ok: !!r.ok };
      if (!r.ok) { // keep what each AI said on an existing avatar, change nothing; a new one is simply not made
        if (!id) return Object.assign({}, r, { id: null, avatar: null });
        const s = store.applyProfile(id, {}, 'user', { plan });
        return Object.assign({}, r, { id, avatar: s.ok ? decorate(s.avatar) : null });
      }
      let created = false;
      if (!id) { // the words the user typed are theirs
        const c = store.create({ name: p.name || (userProfile && userProfile.identity && userProfile.identity.name) || '', profile: userProfile || {} });
        if (!c.ok) return c;
        id = c.avatar.id; created = true;
      }
      const s = store.applyProfile(id, r.profile, r.winner || 'claude', { plan, sources: r.sources });
      if (!s.ok) return s;
      // in-process callers only (av-ease's templates add their starter presets); IPC can't carry a function
      if (created && typeof p.onCreated === 'function') { try { p.onCreated(id); } catch (_) { log('av-main', { step: 'plan-created-hook', outcome: 'error', severity: 'warn' }); } }
      const skipped = (r.skipped || []).length ? ` (${planLib.namesOf(r.skipped)} ${r.skipped.length === 1 ? "wasn't" : "weren't"} open, so ${r.skipped.length === 1 ? 'it was' : 'they were'} left out.)` : '';
      return { ok: true, id, created, avatar: decorate(store.get(id) || s.avatar), method: r.method, winner: r.winner, winner_label: r.winner_label, check: r.check, kept: s.kept, changed: s.changed.length, skipped: r.skipped || [],
        message: `${r.method === 'merge' ? 'Merged the best of each' : r.method === 'vote' ? `${r.winner_label}'s pitch won the vote` : `${r.winner_label} wrote it`}${s.kept.length ? ` — your own words were kept (${s.kept.length} field${s.kept.length === 1 ? '' : 's'})` : ''}.${skipped}` };
    });
    return jobReply(job, p.wait, { avatar: a ? decorate(store.get(a.id)) : null, message: 'The AIs are planning — their pitches show up here.' });
  }));
  ipcMain.handle('av:plan-status', safe((p) => {
    if (p.job) { const j = jobs.get(String(p.job)); return j ? Object.assign({ ok: true }, jobView(j)) : { ok: false, error: 'NO_JOB', message: 'That job is not running any more.' }; }
    const list = [...jobs.values()].filter((j) => !p.id || j.id === p.id).map(jobView);
    return { ok: true, jobs: list };
  }));

  // 🖼 references: make candidates (av-look), or set / bring your own
  ipcMain.handle('av:refs-make', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const L = look(); if (!L || typeof L.makeReferences !== 'function') return notSetUp('look');
    const job = startJob('refs', a.id, async ({ step, signal }) => {
      step('making');
      const paths = await L.makeReferences(store.get(a.id), { count: Math.min(12, Math.max(1, Number(p.count) || 4)), views: Array.isArray(p.views) ? p.views : ['front', 'three-quarter', 'side'], signal }, lookDeps());
      const list = Array.isArray(paths) ? paths : (paths && paths.paths) || [];
      let s = null;
      for (const x of list) { const ref = typeof x === 'string' ? { path: x } : x; s = store.addRef(a.id, { path: ref.path, view: ref.view || 'other', main: false }); }
      return { ok: true, id: a.id, made: list.length, avatar: decorate(s && s.ok ? s.avatar : store.get(a.id)) };
    });
    return jobReply(job, p.wait);
  }));
  // { id, path, view?, main?, remove? } · bring your own: { id, pick: true | file, consent: true, view } (a real photo needs consent)
  ipcMain.handle('av:ref-set', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    if (p.pick || p.file) {
      if (!p.consent) return { ok: false, error: 'NEED_CONSENT', message: 'Tick "this is me, or I have permission" first — a real person\'s face is only used with their say-so.' };
      let file = p.file ? String(p.file) : null;
      if (!file && p.pick) { file = typeof h.pickImage === 'function' ? await h.pickImage() : null; if (!file) return { ok: false, error: 'CANCELLED', message: 'No picture chosen.' }; }
      if (!IMAGE_EXT.test(file) || !fs.existsSync(file)) return { ok: false, error: 'BAD_FILE', message: 'Choose a PNG, JPG or WebP picture.' };
      const to = path.join(store.refsDir(a.id), `own-${Date.now()}${path.extname(file).toLowerCase()}`);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(file, to);
      const view = storeLib.REF_VIEWS.includes(p.view) ? p.view : 'front';
      const s = store.addRef(a.id, { path: to, view, main: !!p.main, consent: true, own: true });
      if (s.ok && p.main) store.setRef(a.id, to, { view, main: true });
      log('av-main', { step: 'ref-own', id: a.id });
      const L = look(); if (L && typeof L.lockFor === 'function') { try { await syncLock(a.id); } catch (_) {} }
      return s.ok ? { ok: true, avatar: decorate(store.get(a.id)) } : s;
    }
    const s = store.setRef(a.id, String(p.path || ''), { view: p.view, main: p.main, remove: !!p.remove });
    if (s.ok) { try { await syncLock(a.id); } catch (_) {} }
    return s.ok ? { ok: true, avatar: decorate(store.get(a.id)) } : s;
  }));
  /** keep the avatar's 🎨 character lock in sync with its references (av-look's lockFor + sd-library, when both are here) */
  async function syncLock(id) {
    const L = look(); const lib = lookDeps().library;
    if (!L) return null;
    let r;
    if (typeof L.syncLock === 'function') r = await L.syncLock(store.get(id), lookDeps()); // av-look keeps the sd-library lock itself
    else {
      if (typeof L.lockFor !== 'function' || !lib || typeof lib.saveLock !== 'function') return null;
      const lock = L.lockFor(store.get(id));
      if (!lock) return null;
      r = await lib.saveLock(lock);
    }
    const lockId = r && (r.id || r.lock_id || (r.lock && r.lock.id));
    if (lockId) store.setLook(id, { lock_id: String(lockId) });
    return lockId || null;
  }

  // 🎬 a picture of the avatar: { id, outfit, pose, place, expression, camera, lighting, style, aspect, pose_image?, wait? }
  ipcMain.handle('av:render', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const L = look(); if (!L || typeof L.render !== 'function') return notSetUp('look');
    const opts = {};
    for (const k of ['outfit', 'pose', 'place', 'expression', 'camera', 'lighting', 'style', 'aspect', 'pose_image']) if (p[k] != null && String(p[k]).trim()) opts[k] = String(p[k]).slice(0, 1200);
    // a preset id (wardrobe / poses / places) → its text
    for (const [k, kind] of [['outfit', 'wardrobe'], ['pose', 'poses'], ['place', 'places']]) {
      const pr = a[kind].find((x) => x.id === opts[k]);
      if (pr) { opts[k] = pr.text; if (kind === 'poses' && pr.pose_image && !opts.pose_image) opts.pose_image = pr.pose_image; }
    }
    const job = startJob('render', a.id, async ({ step, signal }) => {
      let tries = 0, out = null, same = null, made = null;
      while (tries < 2) { // a picture that fails the same-person check is made again once
        tries++;
        step(tries === 1 ? 'rendering' : 're-rolling');
        made = await L.render(store.get(a.id), Object.assign({}, opts, { signal, check: true, reroll: tries > 1 }), lookDeps());
        if (!made || !made.path || made.ok === false) return { ok: false, error: (made && (made.error || made.code)) || 'NO_PICTURE', message: (made && made.message) || 'No picture came back.' };
        if (made.same) { // av-look checked (and re-rolled once) itself
          same = made.same; tries = made.rerolled ? 2 : tries;
          out = { path: made.path, method: made.label || made.method, seed: made.seed, same, rerolled: !!made.rerolled };
          break;
        }
        same = null;
        if (typeof L.samePerson === 'function') {
          step('checking');
          try { same = await L.samePerson(store.get(a.id), made.path, lookDeps()); } catch (_) { same = null; }
        }
        out = { path: made.path, method: made.method, seed: made.seed, same: same || undefined, rerolled: tries > 1 };
        if (!same || same.ok !== false) break;
      }
      const s = store.addRender(a.id, Object.assign({}, opts, out, { pose_image: undefined }));
      if (!s.ok) return s;
      if (made.method) store.setLook(a.id, { method: made.method });
      return { ok: true, id: a.id, render: decorate(s.avatar).renders.find((x) => x.id === s.render.id), avatar: decorate(store.get(a.id)), same: same || null, tries };
    });
    return jobReply(job, p.wait);
  }));
  ipcMain.handle('av:same-check', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const L = look(); if (!L || typeof L.samePerson !== 'function') return notSetUp('look');
    const r = a.renders.find((x) => x.id === p.render_id) || (p.path ? { path: String(p.path) } : null);
    if (!r) return { ok: false, error: 'NO_RENDER', message: 'That picture was not found.' };
    const same = await L.samePerson(a, r.path, lookDeps());
    if (r.id) store.updateRender(a.id, r.id, { same });
    return { ok: true, same, avatar: decorate(store.get(a.id)) };
  }));
  ipcMain.handle('av:capabilities', safe(async (p) => {
    const L = look();
    if (!L || typeof L.capabilities !== 'function') return { ok: true, method: 'none', available: [], missing: [{ what: 'The avatar look part', why: NOT_SET_UP.look, install: null }] };
    return Object.assign({ ok: true }, await L.capabilities(lookDeps(), { avatar: p.id ? need(p) : null }));
  }));

  // 👗 🧍 🏞 presets: { id, kind: wardrobe|poses|places, preset: {id?, name, text, pose_image?} } · remove: { id, kind, preset_id }
  ipcMain.handle('av:preset-save', safe((p) => {
    if (!need(p)) return NO_AVATAR;
    const r = store.savePreset(String(p.id), String(p.kind || ''), isObj(p.preset) ? p.preset : { name: p.name, text: p.text });
    return r.ok ? { ok: true, preset: r.preset, avatar: decorate(r.avatar) } : r;
  }));
  ipcMain.handle('av:preset-remove', safe((p) => {
    if (!need(p)) return NO_AVATAR;
    const r = store.removePreset(String(p.id), String(p.kind || ''), String(p.preset_id || ''));
    return r.ok ? { ok: true, avatar: decorate(r.avatar) } : r;
  }));

  // ---------------- 🔗 use it elsewhere (av-use.js)
  async function listBooks() {
    if (typeof h.akoweApi !== 'function') return null;
    try {
      const r = await h.akoweApi('GET', '/api/projects');
      const list = Array.isArray(r) ? r : r && Array.isArray(r.json) ? r.json : null;
      if (!list) return null;
      return list.filter((b) => b && b.project_id && !b.test_book).map((b) => ({ pid: b.project_id, title: String((b.profile && b.profile.title) || b.title || 'Untitled book').slice(0, 150) }));
    } catch (_) { return null; }
  }
  function recordUse(id, use) { try { store.addUse(id, use); } catch (_) {} }
  // { id, pid?, branch? } — without pid: { ok:false, error:'NEED_BOOK', books:[{pid, title}] }
  ipcMain.handle('av:use-book', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const U = use(); if (!U || typeof U.toBook !== 'function') return notSetUp('use');
    if (!p.pid) { const books = await listBooks(); return { ok: false, error: 'NEED_BOOK', message: books ? (books.length ? 'Which book?' : 'There are no books in Akọwe yet.') : 'Akọwe is not running.', books: books || [] }; }
    const r = await U.toBook(a, { pid: String(p.pid), branch: p.branch || 'main', akoweApi: h.akoweApi, rid: p.rid, apply: p.apply, preview: p.preview === true, renders: p.renders, bookTitle: p.book_title }, useDeps());
    if (r && r.ok && !r.preview) recordUse(a.id, { kind: 'book', ref: `${p.pid}${r.rid ? `/${r.rid}` : ''}`, label: r.label || p.title || 'a book' });
    return Object.assign({}, r, { avatar: decorate(store.get(a.id)) });
  }));
  // { pid, branch?, rid } → a new avatar from a book's character (its words count as the user's: it is their book)
  ipcMain.handle('av:from-book', safe(async (p) => {
    const U = use(); if (!U || typeof U.fromBook !== 'function') return notSetUp('use');
    if (!p.pid) { const books = await listBooks(); return { ok: false, error: 'NEED_BOOK', message: 'Which book?', books: books || [] }; }
    const draft = await U.fromBook({ pid: String(p.pid), branch: p.branch || 'main', rid: p.rid, akoweApi: h.akoweApi }, useDeps());
    if (!draft || draft.ok === false) return draft || { ok: false, error: 'NO_CHARACTER', message: 'That character could not be read.' };
    const d = draft.avatar || draft;
    // the book's art (downloaded by av-use) comes along as face references
    const c = store.create({ name: d.name, profile: d.profile, wardrobe: d.wardrobe, poses: d.poses, places: d.places, look: d.look && typeof d.look === 'object' ? d.look : undefined });
    if (!c.ok) return c;
    if (p.rid) recordUse(c.avatar.id, { kind: 'book', ref: `${p.pid}/${p.rid}`, label: d.book_title || 'a book' });
    return { ok: true, created: true, avatar: decorate(store.get(c.avatar.id)) };
  }));
  // { id, channel_id } — without channel_id: { ok:false, error:'NEED_CHANNEL', channels:[{id, name}] }
  ipcMain.handle('av:use-youtube', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const U = use(); if (!U || typeof U.toYouTubeHost !== 'function') return notSetUp('use');
    const yt = useDeps().yt;
    if (!p.channel_id) {
      let channels = [];
      try { const r = yt && typeof yt.call === 'function' ? await yt.call('yt:channels', {}) : null; channels = ((r && r.channels) || []).map((c) => ({ id: c.id, name: c.name })); } catch (_) {}
      return { ok: false, error: 'NEED_CHANNEL', message: channels.length ? 'Which channel?' : 'There is no YouTube channel yet (📺 YouTube → Channels).', channels };
    }
    const r = await U.toYouTubeHost(a, { channel_id: String(p.channel_id), yt, apply: p.apply, preview: p.preview === true, channelName: p.channel_name }, useDeps());
    if (r && r.ok && !r.preview) recordUse(a.id, { kind: 'youtube', ref: String(p.channel_id), label: r.label || p.channel_name || 'a YouTube channel' });
    return Object.assign({}, r, { avatar: decorate(store.get(a.id)) });
  }));
  // { id, render_id, seconds?, prompt?, wait? }
  ipcMain.handle('av:animate', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const U = use(); if (!U || typeof U.animate !== 'function') return notSetUp('use');
    if (!a.renders.some((x) => x.id === p.render_id)) return { ok: false, error: 'NO_RENDER', message: 'Pick a picture of the avatar to bring to life.' };
    const job = startJob('animate', a.id, async ({ step, signal }) => {
      step('animating');
      const r = await U.animate(store.get(a.id), String(p.render_id), { seconds: Number(p.seconds) || undefined, prompt: p.prompt ? String(p.prompt).slice(0, 1000) : undefined, signal }, useDeps());
      if (r && r.ok && r.path) { store.updateRender(a.id, String(p.render_id), { video: r.path }); recordUse(a.id, { kind: 'video', ref: String(p.render_id), label: 'a short video' }); }
      return Object.assign({}, r, { id: a.id, avatar: decorate(store.get(a.id)) });
    });
    return jobReply(job, p.wait);
  }));
  ipcMain.handle('av:status', safe(async () => {
    const all = store.list();
    const L = look(), U = use();
    return {
      ok: true, folder: root, count: all.length, renders: all.reduce((n, a) => n + a.renders.length, 0),
      look: !!(L && typeof L.render === 'function'), use: !!(U && typeof U.toBook === 'function'),
      ai: { panes: SITES.filter((s) => available(s)), local: typeof h.localAsk === 'function' },
      running: [...jobs.values()].filter((j) => j.state === 'running').map(jobView),
    };
  }));

  // ---------------- the extra parts (each its own av-<x>.js, loaded when it is in this build; AVATARS.md lists their
  // channels). Every part gets the same helpers in one ctx; a missing part is skipped, a broken one is logged and
  // skipped (the rest keeps working). [file suffix, install function name]
  const ctx = { ipcMain, h, root, store, storeLib, decorate, startJob, jobReply, jobs, askOne, available, log, broadcast, lookDeps, useDeps, look, use,
    safe, need, NO_AVATAR, syncLock, handlers, recordUse, LABEL, SITES, askPane: h.askPane || null, paneProblem: h.paneProblem || null };
  const PARTS = [['keep', 'install'], ['sheets-main', 'install'], ['ease', 'install'], ['alive', 'installAlive']];
  const installed = {};
  for (const [x, fn] of PARTS) {
    const m = part(x);
    if (m && typeof m[fn] === 'function') { try { installed[x] = m[fn](ctx) || true; } catch (_) { log('av-main', { step: `${x}-install`, outcome: 'error', severity: 'warn' }); } }
  }
  const sheets = installed['sheets-main'] && installed['sheets-main'] !== true ? installed['sheets-main'] : null;

  log('av-main', { step: 'install', avatars: store.list().length, look: !!look(), use: !!use() });
  return { store, handlers, askOne, available, jobs, lookDeps, useDeps, syncLock, sheets };
}

module.exports = { installAvatars };
