'use strict';
/*
 * yt-main.js — 📺 YouTube in the main process: builds the store, the pipeline and the scheduler, hands them the
 * app's own machinery (the AI panes / Alfred's local model, the voice / pictures / video modules, ffmpeg, the
 * secret store) and registers the yt:* IPC channels the 📺 tab, 🎩 Alfred (alfred-app-actions.js) and tests use.
 * main.js only calls installYouTube({...}) with its functions. See YOUTUBE.md for every channel.
 *
 * yt-media.js and yt-upload.js are loaded when they are there (they are separate parts); without yt-media the
 * making steps say so plainly, without yt-upload approved videos are saved for a manual upload ("Export only").
 * Logs: ids, steps, codes, numbers — never a script, a title, a prompt, a token or a key.
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const storeLib = require('./yt-store');
const pipelineLib = require('./yt-pipeline');
const schedulerLib = require('./yt-scheduler');
const insightLib = require('./yt-insight'); // 📈 Insight: numbers → lessons, A/B tests, research, trend radar, dashboard
const contentLib = require('./yt-content'); // 🔎 facts · 🧩 series · 🗣 pronunciation · 📖 story · ⚖ debate · ♻ remix
const bookLib = require('./yt-book'); // 📖 Book → channel (Akọwe's books become episodes)
const langLib = require('./yt-lang'); // 🌍 more languages (translated titles, caption tracks, sister channels)
const engageLib = require('./yt-engage'); // 💬 pinned comment & reply drafts (feature 7)
const profileLib = require('./yt-profile'); // 🪪 a profile per channel: about, the host, key facts (continuity), sister channels
const comfyLib = require('./yt-comfy'); // 🧩 pictures / clips through ComfyUI workflows built per channel
const autofillLib = require('./yt-autofill'); // ✨ fill the tab from the AIs' suggestions
const autopilotLib = require('./yt-autopilot'); // 🤖 Autopilot / 🗳 Round Table for Alfred (per channel, switched on by the user)

const SITES = ['chatgpt', 'claude', 'gemini'];
const AUTO_ORDER = { writer: ['local', 'claude', 'chatgpt', 'gemini'], reviewer: ['claude', 'gemini', 'chatgpt', 'local'] };
const SITE_LABEL = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', local: 'Alfred\'s local AI' };

function tryRequire(name) {
  try { return require(name); } catch (e) { if (e && e.code === 'MODULE_NOT_FOUND' && String(e.message).includes(name.replace('./', ''))) return null; throw e; }
}
function fileUrl(p, v) { try { return p ? `${pathToFileURL(p).href}${v ? `?v=${encodeURIComponent(v)}` : ''}` : null; } catch (_) { return null; } }

/** "Export only" when yt-upload.js isn't in this build: the MP4, the thumbnail and the metadata in one folder. */
function fallbackExport(ep, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const out = { ok: true, dir, files: [] };
  if (ep.files && ep.files.video && fs.existsSync(ep.files.video)) { const t = path.join(dir, 'video.mp4'); fs.copyFileSync(ep.files.video, t); out.files.push(t); }
  if (ep.files && ep.files.thumbnail && fs.existsSync(ep.files.thumbnail)) { const t = path.join(dir, `thumbnail${path.extname(ep.files.thumbnail) || '.jpg'}`); fs.copyFileSync(ep.files.thumbnail, t); out.files.push(t); }
  const m = ep.meta || {};
  const meta = { title: m.title, description: m.description, tags: m.tags, categoryId: m.category, defaultLanguage: m.language, madeForKids: !!m.madeForKids, containsSyntheticMedia: m.syntheticMedia !== false, playlist: m.playlist || '', publishAt: ep.publish_at || null };
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify(meta, null, 2));
  fs.writeFileSync(path.join(dir, 'HOW-TO-UPLOAD.txt'), [
    'Upload this video yourself at https://studio.youtube.com → Create → Upload videos.',
    'Title, description and tags: metadata.json. Thumbnail: thumbnail.jpg.',
    `Set "Altered or synthetic content" to ${meta.containsSyntheticMedia ? 'YES' : 'no'} and "Made for kids" to ${meta.madeForKids ? 'YES' : 'no'}.`,
    meta.publishAt ? `Schedule it for ${new Date(meta.publishAt).toString()}.` : 'Publish it when you like.',
  ].join('\n'));
  return out;
}

/**
 * The secrets yt-upload.js keeps (the user's OAuth client secret, the refresh token): sealed with secret-store.js
 * (Windows DPAPI / macOS Keychain / libsecret) in one JSON file; never logged, never sent to the window.
 * → { available(), seal, open, get(key), set(key, value), remove(key) }
 */
function sealedSecrets(secretStore, file) {
  const read = () => { try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' ? v : {}; } catch (_) { return {}; } };
  const write = (obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 }); fs.renameSync(tmp, file); };
  return {
    available: () => { try { return !!secretStore.available(); } catch (_) { return false; } },
    seal: (v) => secretStore.seal(v), open: (v) => secretStore.open(v),
    get(key) { const v = read()[key]; if (v == null) return null; try { return secretStore.open(v); } catch (_) { return null; } },
    set(key, value) { const all = read(); if (value == null) delete all[key]; else all[key] = secretStore.seal(String(value)); write(all); return true; },
    remove(key) { const all = read(); delete all[key]; write(all); return true; },
  };
}

function installYouTube(h) {
  // every yt:* handler is also kept here, so 🤖 Autopilot and ✨ autofill call the very same handlers the tab does
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; return h.ipcMain.handle(ch, fn); } };
  const log = (k, d) => { try { h.logEvent(k, d); } catch (_) {} };
  const root = h.root();
  const store = storeLib.createYtStore({ root, log });

  // ---------------- the parts made by the other branches (loaded when present)
  let mediaMod, uploadMod, client = null, uploadLoadError = null;
  function media() { if (mediaMod === undefined) { try { mediaMod = tryRequire('./yt-media'); } catch (_) { mediaMod = null; log('yt-main', { step: 'media-load', outcome: 'error', severity: 'warn' }); } } return mediaMod; }
  function uploadLib() { if (uploadMod === undefined) { try { uploadMod = tryRequire('./yt-upload'); } catch (_) { uploadMod = null; uploadLoadError = 'LOAD_FAILED'; log('yt-main', { step: 'upload-load', outcome: 'error', severity: 'warn' }); } } return uploadMod; }
  function ytClient() {
    if (client) return client;
    const U = uploadLib();
    if (!U || typeof U.createYouTubeClient !== 'function') return null;
    client = U.createYouTubeClient({ secrets: h.secrets, fetch: h.fetch || ((...a) => fetch(...a)), log, openExternal: h.openExternal, dir: root });
    return client;
  }
  const uploader = {
    async status() { const c = ytClient(); if (!c) return { connected: false, available: false }; try { return Object.assign({ available: true }, await c.status()); } catch (_) { return { connected: false, available: true, error: 'STATUS_FAILED' }; } },
    upload: (ep, o) => ytClient().upload(ep, o),
    setThumbnail: (...a) => { const c = ytClient(); return c && typeof c.setThumbnail === 'function' ? c.setThumbnail(...a) : { ok: false, code: 'NO_THUMBNAIL_API' }; },
    addToPlaylist: (...a) => { const c = ytClient(); return c && typeof c.addToPlaylist === 'function' ? c.addToPlaylist(...a) : { ok: false, code: 'NO_PLAYLIST_API' }; },
    exportOnly: (ep, dir) => { const U = uploadLib(); return U && typeof U.exportOnly === 'function' ? U.exportOnly(ep, dir) : fallbackExport(ep, dir); },
  };

  // ---------------- the AIs that write: a pane (the same send + capture Alfred's ask_ai uses) or Alfred's local model
  async function askOne(who, prompt, signal) {
    if (who === 'local') {
      if (typeof h.localAsk !== 'function') return { ok: false, error: 'NO_LOCAL', say: 'Alfred\'s local AI is not set up' };
      return h.localAsk(prompt, { signal });
    }
    const problem = h.paneProblem ? h.paneProblem(who) : null;
    if (problem) return { ok: false, error: problem.code || 'NOT_READY', say: problem.say };
    return h.askPane(who, prompt, { signal, freshChat: true, timeoutMs: Number(process.env.AUTOINJECTOR_YT_AI_MS) || 300000 });
  }
  const ai = {
    async ask({ who, role, prompt, signal, avoid }) {
      const order = who && who !== 'auto' ? [who] : AUTO_ORDER[role === 'reviewer' ? 'reviewer' : 'writer'].filter((w) => w !== avoid);
      // no second AI free: the writer reviews in a fresh chat as the very last choice (the review says so, and
      // "Publish for me" then still waits for you)
      if ((!who || who === 'auto') && role === 'reviewer' && avoid) order.push(avoid);
      let last = null;
      for (const w of order) {
        if (signal && signal.aborted) return { ok: false, error: 'CANCELLED' };
        const t0 = Date.now();
        let r;
        try { r = await askOne(w, prompt, signal); } catch (_) { r = { ok: false, error: 'ERROR' }; }
        log('yt-ai', { who: w, role, outcome: r && r.ok ? 'answered' : String((r && r.error) || 'failed').slice(0, 40), ms: Date.now() - t0, chars: r && r.ok ? String(r.text || '').length : undefined });
        if (r && r.ok && String(r.text || '').trim()) return { ok: true, text: String(r.text), who: w };
        if (r && r.error === 'CANCELLED') return r;
        last = Object.assign({}, r, { say: `${SITE_LABEL[w] || w}: ${(r && (r.say || r.error)) || 'no answer'}` });
      }
      return last || { ok: false, error: 'NO_AI', say: 'no AI is free' };
    },
  };

  // ---------------- notices: the tab (live) + 🎩 Alfred (when he is on)
  function notify(kind, key, text, opts = {}) {
    try { h.broadcast('yt', { type: 'notice', kind, text, episode: opts.episode || null }); } catch (_) {}
    try { if (h.notice) h.notice(kind, key, text, opts); } catch (_) {} // (review / uploaded / scheduled / upload failed go out as 'yt-episode' instead)
  }
  // the content features: their pipeline hooks now, their yt:* channels below (yt-content.js)
  const content = contentLib.createContent({
    store, ai, log, fetch: h.fetch || ((...a) => fetch(...a)), akoweApi: h.akoweApi,
    stats: async (ids) => { const c = ytClient(); if (!c || typeof c.videoStats !== 'function') return null; const st = await uploader.status(); return st.connected ? c.videoStats(ids) : null; },
  });
  // 🧩 the channel's own ComfyUI workflows (yt-comfy.js): yt-media asks deps.ytComfy first; its ⚠️ notes go to the review
  const comfy = comfyLib.createYtComfy({ store, log, base: typeof h.comfyBase === 'function' ? () => h.comfyBase() : null, images: () => { try { return (typeof h.mediaDeps === 'function' && h.mediaDeps().images) || null; } catch (_) { return null; } } });
  const mediaDeps = () => Object.assign({}, typeof h.mediaDeps === 'function' ? h.mediaDeps() : {}, { ytComfy: comfy });
  const pipelineHooks = [...content.extensions, comfy.extension]; // + 🧩 the ComfyUI review notes; the content hooks, then 🪪 yt-profile.js adds its own (installed below)
  let insight = null;
  let autopilot = null; // 🤖 (installed with the IPC below)
  let book = null; // 📖 (made just below; the pipeline asks it for a book episode's script)
  const pipeline = pipelineLib.createYtPipeline({
    store, ai, media, uploader, log, notify, extensions: pipelineHooks, // (yt-media judges the thumbnails itself with deps.images)
    insight: () => insight, // 📈 lessons + topic research go into the prompts
    writeScript: (ep, ch, ctx) => (book ? book.writeScript(ep, ch, ctx) : null), // 📖 a book episode's own script first
    // the three moments Alfred tells the user about (his wording: yt-notices.js) and the tab shows live
    onEpisodeEvent: (type, ep, error) => {
      const ch = store.getChannel(ep.channel_id);
      try { if (autopilot) autopilot.onEpisodeEvent(type, ep); } catch (_) {} // 🤖 logged + Alfred's notice
      try { h.broadcast('yt-episode', { type, episode: decorate(ep, true), channel: { id: ep.channel_id, name: ch ? ch.name : '' }, error: error || undefined }); } catch (_) {}
    },
    mediaDeps,
    onProgress: (id, p) => { try { h.broadcast('yt', { type: 'progress', id, progress: p }); } catch (_) {} },
    onDone: (id, r) => { try { h.broadcast('yt', { type: 'done', id, ok: !!(r && r.ok), error: r && r.error }); } catch (_) {} },
  });
  const scheduler = schedulerLib.createYtScheduler({ store, pipeline, log, notify, isIdle: (min) => (typeof h.isIdle === 'function' ? h.isIdle(min) : true), tickMs: Number(process.env.AUTOINJECTOR_YT_TICK_MS) || 60000 });
  store.subscribe((what, data) => { try { h.broadcast('yt', Object.assign({ type: what }, data)); } catch (_) {} });
  insight = insightLib.createYtInsight({ store, pipeline, scheduler, ai, client: ytClient, log, notify, broadcast: (ch, p) => h.broadcast(ch, p), isIdle: (min) => (typeof h.isIdle === 'function' ? h.isIdle(min) : true), tickMs: Number(process.env.AUTOINJECTOR_YT_INSIGHT_TICK_MS) || 10 * 60000 });
  const ffmpegPath = () => { try { return process.env.AUTOINJECTOR_FFMPEG || (typeof h.mediaDeps === 'function' && h.mediaDeps().ffmpegPath) || null; } catch (_) { return null; } };
  book = bookLib.createYtBook({ store, ai, akowe: h.akowe || null, trailer: () => (typeof h.trailer === 'function' ? h.trailer() : null), ffmpeg: ffmpegPath, log, notify });
  const lang = langLib.createYtLang({ store, pipeline, ai, client: () => ytClient(), log, notify });
  store.subscribe((what, data) => { book.onStoreEvent(what, data); lang.onStoreEvent(what, data); });
  let profile = null; // 🪪 (installed with the IPC below; its pipeline hooks join content.extensions)
  const engage = engageLib.createYtEngage({ store, ai, client: () => ytClient(), log, notify, broadcast: h.broadcast, autoDraft: process.env.AUTOINJECTOR_YT_SCHEDULER !== '0' && process.env.AUTOINJECTOR_YT_ENGAGE !== '0' }); // (the background parts run with the scheduler)

  // ---------------- what the channels answer with
  function decorate(ep, full) {
    if (!ep) return null;
    const v = ep.updated_at;
    const f = ep.files || {};
    const out = {
      id: ep.id, channel_id: ep.channel_id, state: ep.state, topic: ep.topic, publish_at: ep.publish_at, youtube: ep.youtube || null,
      title: (ep.meta && ep.meta.title) || (ep.script && ep.script.title) || ep.topic || '',
      errors: (ep.errors || []).slice(-5), needs: ep.needs || null, retry_at: ep.retry_at || null, attempts: ep.attempts || 0,
      exported: ep.exported || null, approved_by: ep.approved_by || null, created_at: ep.created_at, updated_at: ep.updated_at,
      scenes: ep.script && ep.script.scenes ? ep.script.scenes.length : 0,
      thumbnail_url: fileUrl(f.thumbnail, v), busy: pipeline.isBusy(ep.id),
    };
    if (full) {
      Object.assign(out, {
        script: ep.script, meta: ep.meta, checks: ep.checks || null, steps: ep.steps || {}, upload_warnings: ep.upload_warnings || [],
        files: f, dir: ep.dir, format: ep.format || null, derived_from: ep.derived_from || null, shorts_cut: ep.shorts_cut || null, // ✂ (yt-shorts.js)
        ...content.decorate(ep),
        continuity: profile ? profile.decorate(ep, store.getChannel(ep.channel_id)).continuity : (ep.continuity || null), // 🪪 key facts the script goes against
        urls: { video: fileUrl(f.video, v), thumbnail: fileUrl(f.thumbnail, v), thumbnails: (f.thumbnails || []).map((p) => fileUrl(p, v)), visuals: (f.visuals || []).map((p) => fileUrl(p, v)), voice: (f.voice || []).map((p) => fileUrl(p, v)) },
      });
    }
    return out;
  }
  function counts(eps) { const c = {}; for (const e of eps) c[e.state] = (c[e.state] || 0) + 1; return c; }
  function bg(promise) { Promise.resolve(promise).catch(() => {}); }
  const safe = (fn) => async (_e, p) => {
    try { return await fn(p && typeof p === 'object' ? p : {}); }
    catch (e) { log('yt-main', { step: 'ipc', outcome: 'error', detail: String((e && e.message) || e).replace(/[A-Za-z]:\\[^\s]+|\/[^\s]+/g, '…').slice(0, 120), severity: 'warn' }); return { ok: false, error: 'ERROR', message: 'Something went wrong on my side.' }; }
  };
  function needEpisode(id) { const ep = store.getEpisode(String(id || '')); return ep || null; }
  const epId = (p) => p.id || p.episode_id; // 🎩 Alfred's episode actions send both

  // ---------------- IPC (see YOUTUBE.md)
  ipcMain.handle('yt:channels', safe(() => {
    const eps = store.listEpisodes();
    const channels = store.listChannels().map((c) => Object.assign({}, c, { cadence_text: schedulerLib.cadenceText(c), counts: counts(eps.filter((e) => e.channel_id === c.id)), folder: store.channelDir(c.id) }));
    return { ok: true, channels, categories: storeLib.CATEGORIES, writers: storeLib.WRITERS, folder: root };
  }));
  ipcMain.handle('yt:channel-save', safe((p) => {
    if (p.remove) return store.removeChannel(String(p.id || ''));
    const r = store.saveChannel(p.channel && typeof p.channel === 'object' ? p.channel : p);
    if (r.ok) { try { scheduler.plan({ channel_id: r.channel.id }); } catch (_) {} }
    return r;
  }));
  ipcMain.handle('yt:episodes', safe((p) => {
    if (epId(p)) { const ep = needEpisode(epId(p)); return ep ? { ok: true, episode: decorate(ep, true) } : { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' }; }
    const eps = store.listEpisodes({ channel_id: p.channel_id || undefined, state: p.state || undefined }).filter((e) => p.dropped || e.state !== 'dropped');
    const lim = Math.min(500, Math.max(1, Number(p.limit) || 500));
    return { ok: true, episodes: eps.slice(-lim).map((e) => decorate(e, false)), counts: counts(eps) };
  }));
  ipcMain.handle('yt:episode-make', safe(async (p) => {
    const ch = store.getChannel(String(p.channel_id || '')) || (store.listChannels().length === 1 ? store.listChannels()[0] : null);
    if (!ch) return { ok: false, error: 'NO_CHANNEL', message: store.listChannels().length ? 'Which channel? (channel_id)' : 'Make a channel first (📺 YouTube → Channels).' };
    if (p.topic && store.isDuplicateTopic(ch.id, p.topic) && !p.allowRepeat) return { ok: false, error: 'REPEAT', message: 'This channel already has an episode on that topic.' };
    const r = store.createEpisode(ch.id, { topic: p.topic, publish_at: p.publish_at, origin: p.origin || 'you' });
    if (!r.ok) return r;
    const until = p.until === 'upload' ? 'upload' : (storeLib.STEPS.includes(p.until) ? p.until : 'review');
    const job = pipeline.run(r.episode.id, { until, note: p.note });
    if (p.wait) { const done = await job; return Object.assign({}, done, { episode: decorate(store.getEpisode(r.episode.id), true) }); }
    bg(job);
    return { ok: true, started: true, episode: decorate(store.getEpisode(r.episode.id), false), message: 'Started — it shows up in 📺 YouTube → Review when it is ready.' };
  }));
  ipcMain.handle('yt:episode-step', safe(async (p) => {
    const step = String(p.step || 'next');
    if (step === 'open') {
      const dir = epId(p) ? store.episodeDir(String(epId(p))) : p.channel_id && store.getChannel(String(p.channel_id)) ? store.channelDir(String(p.channel_id)) : root;
      if (!dir) return { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
      const err = h.openPath ? await h.openPath(dir) : 'NO_SHELL';
      return err ? { ok: false, error: 'OPEN_FAILED', message: 'I couldn\'t open that folder.' } : { ok: true, path: dir };
    }
    const ep = needEpisode(epId(p));
    if (!ep) return { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
    if (step === 'edit') return pipeline.edit(ep.id, { meta: p.meta, publish_at: p.publish_at, thumbnail: p.thumbnail, topic: p.topic, scenes: p.scenes });
    if (step === 'drop') return pipeline.drop(ep.id);
    if (step === 'stop') return pipeline.cancel(ep.id);
    if (step !== 'next' && !storeLib.STEPS.includes(step)) return { ok: false, error: 'BAD_STEP', message: `Steps: ${storeLib.STEPS.join(', ')}, next, edit, drop, stop, open.` };
    if (pipeline.isBusy(ep.id)) return { ok: false, error: 'BUSY', message: 'That episode is being made right now.' };
    const job = step === 'next' ? pipeline.run(ep.id, { until: p.until === 'upload' ? 'upload' : 'review' }) : pipeline.run(ep.id, { only: step, force: !!p.force });
    if (p.wait) { const r = await job; return Object.assign({}, r, { episode: decorate(store.getEpisode(ep.id), true) }); }
    bg(job);
    return { ok: true, started: true, step };
  }));
  ipcMain.handle('yt:review', safe(() => {
    const eps = store.listEpisodes({ state: ['review'] });
    return { ok: true, count: eps.length, queue: eps.map((e) => decorate(e, true)) };
  }));
  ipcMain.handle('yt:approve', safe(async (p) => {
    const ep = needEpisode(epId(p));
    if (!ep) return { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
    const r = await pipeline.approve(ep.id, { meta: p.meta, publish_at: p.publish_at, thumbnail: p.thumbnail, upload: false, by: p.by === 'alfred' ? 'alfred' : 'you' });
    if (!r.ok) return r;
    const st = await uploader.status();
    const job = pipeline.run(ep.id, { only: 'upload' });
    if (p.wait) { const u = await job; return Object.assign({}, u, { checks: r.checks, episode: decorate(store.getEpisode(ep.id), true) }); }
    bg(job);
    return { ok: true, checks: r.checks, uploading: !!st.connected, exporting: !st.connected, episode: decorate(store.getEpisode(ep.id), false), message: st.connected ? 'Approved — uploading to YouTube now.' : 'Approved — YouTube isn\'t connected, so the video, thumbnail and metadata are saved for a manual upload.' };
  }));
  ipcMain.handle('yt:remake', safe(async (p) => {
    const ep = needEpisode(epId(p));
    if (!ep) return { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
    if (!pipelineLib.REMAKE[p.part]) return { ok: false, error: 'BAD_PART', message: `I can remake: ${Object.keys(pipelineLib.REMAKE).join(', ')}.` };
    const job = pipeline.remake(ep.id, p.part, { scene: Number.isInteger(p.scene) ? p.scene : null, note: p.note });
    if (p.wait) return job;
    bg(job);
    return { ok: true, started: true, part: p.part };
  }));
  ipcMain.handle('yt:schedule', safe(async (p) => {
    let settings = store.getSettings();
    if (p.settings && typeof p.settings === 'object') settings = store.saveSettings({ scheduler: p.settings.scheduler || p.settings, judge_thumbnails: p.settings.judge_thumbnails });
    let action = null;
    if (p.action === 'plan') action = scheduler.plan({ channel_id: p.channel_id });
    else if (p.action === 'run') action = await scheduler.tick({ force: true });
    const from = p.from || undefined; // none given: the scheduler starts at the beginning of today (local time)
    return { ok: true, settings, scheduler: scheduler.status(), calendar: scheduler.calendar({ from, days: Math.min(62, Math.max(1, Number(p.days) || 14)), channel_id: p.channel_id }), action };
  }));
  ipcMain.handle('yt:status', safe(async () => {
    const eps = store.listEpisodes();
    const up = await uploader.status();
    let quota = null;
    try { const c = ytClient(); if (c && typeof c.quota === 'function') quota = await c.quota(); } catch (_) {}
    const m = media();
    const week = scheduler.calendar({ from: new Date().toISOString(), days: 7 });
    return {
      ok: true, folder: root, channels: store.listChannels().length, counts: counts(eps), review: eps.filter((e) => e.state === 'review').length,
      running: pipeline.status(), scheduler: scheduler.status(), week,
      upload: Object.assign({ available: !!uploadLib(), loadError: uploadLoadError }, up, { quota }),
      media: { available: !!(m && typeof m.assembleVideo === 'function'), ffmpeg: !!(typeof h.mediaDeps === 'function' && h.mediaDeps().ffmpegPath) },
      ai: { local: typeof h.localReady === 'function' ? !!(await h.localReady()) : false, panes: SITES.filter((s) => !(h.paneProblem && h.paneProblem(s))) },
    };
  }));
  ipcMain.handle('yt:connect', safe(async (p) => {
    const c = ytClient();
    if (!c) return { ok: false, error: 'NO_UPLOADER', message: 'The YouTube upload part isn\'t in this build — approved videos are saved for a manual upload instead.' };
    const r = await c.connect({ clientId: p.clientId || p.client_id, clientSecret: p.clientSecret || p.client_secret });
    try { h.broadcast('yt', { type: 'connect', connected: !!(r && r.ok) }); } catch (_) {}
    return r;
  }));
  ipcMain.handle('yt:disconnect', safe(async () => {
    const c = ytClient();
    if (!c) return { ok: true, connected: false };
    const r = await c.disconnect();
    try { h.broadcast('yt', { type: 'connect', connected: false }); } catch (_) {}
    return r;
  }));

  insight.register(ipcMain); // yt:insight, yt:insight-refresh, yt:insight-settings, yt:abtest, yt:research, yt:trends, yt:trends-scan, yt:trend-use, yt:dashboard
  content.register(ipcMain, { pipeline, scheduler, safe });
  // ✂ Shorts from long videos · 🎨 brand kit · 🧑 recurring host · 💬 key-moment cards: yt:shorts / yt:brand / yt:host / yt:cards
  const extras = tryRequire('./yt-media-extras');
  if (extras) extras.installMediaExtras({ ipcMain, store, pipeline, ai, media, mediaDeps, log, broadcast: h.broadcast, safe });
  comfy.register(ipcMain, { safe, openPath: h.openPath }); // yt:workflows, yt:workflows-rebuild, yt:workflow-set, yt:workflow-export
  // ---------------- 📖 Book → channel (yt-book.js) and 🌍 languages (yt-lang.js); YOUTUBE.md has the payloads
  const coded = (fn) => async (p) => {
    try { return await fn(p); } catch (e) { if (e && typeof e.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(e.code)) return { ok: false, error: e.code, message: String(e.message || e.code).slice(0, 400), needs: e.needs }; throw e; }
  };
  ipcMain.handle('yt:book', safe(coded(async (p) => {
    if (p.channel_id && store.getChannel(String(p.channel_id))) return book.plan(String(p.channel_id), { project_id: p.project_id, fresh: !!p.fresh });
    const books = await book.listBooks();
    const channels = store.listChannels().map((c) => ({ id: c.id, name: c.name, format: c.format, book: bookLib.normBook(c.book) }));
    return { ok: true, books, channels, kinds: bookLib.KINDS.map((k) => ({ kind: k, label: bookLib.KIND_LABEL[k] })) };
  })));
  ipcMain.handle('yt:book-make', safe(coded(async (p) => {
    const r = await book.make(p);
    if (!r.ok) return r;
    const job = pipeline.run(r.episode.id, { until: 'review' });
    if (p.wait) { const done = await job; return Object.assign({}, done, { item: r.item, episode: decorate(store.getEpisode(r.episode.id), true) }); }
    bg(job);
    return { ok: true, started: true, item: r.item, episode: decorate(store.getEpisode(r.episode.id), false), message: 'Started — it shows up in 📺 YouTube → Review when it is ready.' };
  })));
  ipcMain.handle('yt:lang', safe(coded(async (p) => {
    let scopeOk = null;
    try { const c = ytClient(); if (c && typeof c.hasScope === 'function' && (typeof c.isConnected !== 'function' || c.isConnected())) scopeOk = c.hasScope(langLib.FORCE_SSL); } catch (_) {}
    if (epId(p)) return Object.assign(lang.status(epId(p)), { captions_permission: scopeOk });
    return { ok: true, episodes: lang.overview(p.channel_id ? String(p.channel_id) : null), captions_permission: scopeOk, limits: langLib.LIMITS_TEXT, names: langLib.LANG_NAMES };
  })));
  ipcMain.handle('yt:lang-run', safe(coded(async (p) => {
    const id = epId(p);
    const action = String(p.action || 'translate');
    if (!needEpisode(id)) return { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
    if (lang.isBusy(id)) return { ok: false, error: 'BUSY', message: 'That episode\'s translations are being worked on right now.' };
    const langs = Array.isArray(p.langs) ? p.langs.map(String) : p.lang ? [String(p.lang)] : undefined;
    if (action === 'sister') return lang.sister(id, p.lang || (langs && langs[0]));
    if (action === 'push') return lang.push(id, { langs });
    if (action !== 'translate') return { ok: false, error: 'BAD_ACTION', message: 'Actions: translate, push, sister.' };
    const job = lang.translate(id, { langs });
    if (p.wait) return job;
    bg(job.then((r) => { try { h.broadcast('yt', { type: 'lang', id, ok: !!(r && r.ok), message: r && r.message }); } catch (_) {} }).catch((e) => { try { h.broadcast('yt', { type: 'lang', id, ok: false, message: e && e.message }); } catch (_) {} }));
    return { ok: true, started: true, message: 'Translating — the languages show up here when they are ready.' };
  })));

  engageLib.installEngage({ ipcMain, safe, engage, store }); // yt:comments, yt:comment-*, yt:engage-settings
  // 🪪 yt:profile, yt:profile-save, yt:profile-fact, yt:profile-sister, yt:profile-image, yt:profile-copy (older channels are brought up to date here)
  profile = profileLib.installProfile({ ipcMain, store, safe, log, mediaDeps: () => (typeof h.mediaDeps === 'function' ? h.mediaDeps() : {}), broadcast: h.broadcast, extensions: pipelineHooks });

  // ✨ yt:autofill, yt:autofill-apply · 🤖 yt:autopilot, yt:autopilot-set (the user's switch), -stop, -undo, -gate, -run
  const available = (who) => (who === 'local' ? typeof h.localAsk === 'function' : SITES.includes(who) && !(h.paneProblem && h.paneProblem(who)));
  const autofill = autofillLib.installAutofill({ ipcMain, safe, store, ai, handlers, log, inventory: h.inventory });
  autopilot = autopilotLib.installAutopilot({ ipcMain, safe, store, pipeline, handlers, log, notify, broadcast: h.broadcast, client: ytClient, askOne: (who, prompt, signal) => askOne(who, prompt, signal), available, autofill: () => autofill });

  if (process.env.AUTOINJECTOR_YT_SCHEDULER !== '0') {
    scheduler.start();
    insight.start();
    if (process.env.AUTOINJECTOR_YT_ENGAGE !== '0') engage.start();
    const first = setTimeout(() => { scheduler.tick().catch(() => {}); }, Number(process.env.AUTOINJECTOR_YT_FIRST_TICK_MS) || 90000);
    if (first.unref) first.unref();
  }
  return { store, pipeline, scheduler, uploader, ai, insight, content, book, lang, engage, profile, comfy, autofill, autopilot, handlers, stop: () => { scheduler.stop(); insight.stop(); engage.stop(); } };
}

module.exports = { installYouTube, fallbackExport, sealedSecrets, AUTO_ORDER };
