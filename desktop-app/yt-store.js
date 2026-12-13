'use strict';
/*
 * yt-store.js — 📺 YouTube: channels, episodes, steps and the scheduler's settings, saved as JSON files.
 *
 *   <root>/                      root = "stuff and thing"/youtube (main.js passes it; tests pass a temp folder)
 *     settings.json              the tab's own settings (scheduler on/off, make-ahead days, idle-only …)
 *     <channel id>/
 *       channel.json             the channel's profile (niche, topics, tone, format, voice, look, cadence, approval …)
 *       episodes/<episode id>/
 *         episode.json           one episode: state, topic, script, files, meta, publish_at, youtube, errors …
 *         voice-01.wav, scene-01.png, video.mp4, thumb-1.jpg …   (yt-media.js writes them here)
 *       export/                  "Export only": the MP4 + thumbnail + metadata for a manual upload (yt-upload.js)
 *
 * Every write goes to a temp file first and is then renamed over the old one (the old one is kept as .bak), so a
 * crash or a power cut never leaves half a file; a damaged file is read back from its .bak.
 * Pure Node (no Electron). Nothing here logs text the user wrote — only ids, states and counts.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { normInsight } = require('./yt-insight-settings');
const contentSettings = require('./yt-content-settings'); // channel.content: facts, series, pronunciation, story, debate, remix

const STATES = Object.freeze(['idea', 'script', 'voice', 'visuals', 'assembled', 'thumbnail', 'metadata', 'review', 'approved', 'uploading', 'scheduled', 'published', 'failed', 'dropped']);
// The pipeline's steps, in order, and the state an episode is in once that step is done.
const STEPS = Object.freeze(['idea', 'script', 'voice', 'visuals', 'assemble', 'thumbnail', 'metadata', 'review', 'upload']);
const STATE_AFTER = Object.freeze({ idea: 'idea', script: 'script', voice: 'voice', visuals: 'visuals', assemble: 'assembled', thumbnail: 'thumbnail', metadata: 'metadata', review: 'review', upload: 'scheduled' });
const FINAL_STATES = Object.freeze(['scheduled', 'published', 'dropped']);
const APPROVAL = Object.freeze(['review', 'auto']); // "Show me first" (default) | "Publish for me"
const WRITERS = Object.freeze(['auto', 'local', 'chatgpt', 'claude', 'gemini']);
const FORMATS = Object.freeze(['shorts', 'long']);

const DEFAULT_SETTINGS = Object.freeze({
  scheduler: { enabled: true, make_ahead_days: 3, idle_only: true, idle_minutes: 10, max_attempts: 3 },
});

// YouTube's category ids most faceless channels use (the full list differs per region; the id is what the API wants).
const CATEGORIES = Object.freeze({ '1': 'Film & Animation', '2': 'Autos & Vehicles', '10': 'Music', '15': 'Pets & Animals', '17': 'Sports', '19': 'Travel & Events', '20': 'Gaming', '22': 'People & Blogs', '23': 'Comedy', '24': 'Entertainment', '25': 'News & Politics', '26': 'Howto & Style', '27': 'Education', '28': 'Science & Technology' });

function nowIso(now) { return new Date(now()).toISOString(); }
function rid(n = 4) { return crypto.randomBytes(n).toString('hex'); }
function str(v, max) { return String(v == null ? '' : v).replace(/\u0000/g, '').slice(0, max); }
function clampNum(v, lo, hi, dflt) { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; }
function safeId(id) { return typeof id === 'string' && /^[a-z]{2}-[a-z0-9-]{4,60}$/.test(id) ? id : null; }
function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

// ------------------------------------------------------------------ safe JSON files
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${rid(3)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  try { if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`); } catch (_) {}
  fs.renameSync(tmp, file);
}
function readJson(file) {
  for (const f of [file, `${file}.bak`]) {
    try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); if (isObj(v)) return v; } catch (_) {}
  }
  return null;
}

// ------------------------------------------------------------------ "is this topic / script one we already made?"
const STOP = new Set('a an the and or of to in on for with without is are was were be by at from how why what when who your you my our it its this that these those vs do does did can will 5 10 3 7 top best ways things'.split(' '));
function words(text) { return String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean); }
function topicKey(text) { return words(text).filter((w) => !STOP.has(w)).map((w) => w.replace(/(?:ies)$/, 'y').replace(/(?<=[a-z]{3})s$/, '')); }
function jaccard(a, b) {
  const A = new Set(a), B = new Set(b);
  if (!A.size || !B.size) return 0;
  let n = 0; for (const x of A) if (B.has(x)) n++;
  return n / (A.size + B.size - n);
}
/** Two topics are "the same video" when their meaningful words mostly match. */
function sameTopic(a, b) {
  const ka = topicKey(a), kb = topicKey(b);
  if (!ka.length || !kb.length) return false;
  if (ka.join(' ') === kb.join(' ')) return true;
  return jaccard(ka, kb) >= 0.6;
}
function shingles(text, n = 3) { const w = words(text); const out = []; for (let i = 0; i + n <= w.length; i++) out.push(w.slice(i, i + n).join(' ')); return out; }
/** 0…1: how much of two scripts' wording is shared (word triples). */
function scriptOverlap(a, b) { return jaccard(shingles(a), shingles(b)); }
function scriptText(ep) { return ep && ep.script && Array.isArray(ep.script.scenes) ? ep.script.scenes.map((s) => s.narration || '').join(' ') : ''; }

// ------------------------------------------------------------------ normalizing what the UI / Alfred sends
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
function dayNum(d) { if (typeof d === 'string' && !/^\d+$/.test(d.trim())) return DAY_KEYS.indexOf(d.trim().slice(0, 3).toLowerCase()); return Number(d); }
function normCadence(c) {
  const days = Array.isArray(c && c.days) ? [...new Set(c.days.map(dayNum).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [1, 3, 5];
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(c && c.time)) ? String(c.time) : '17:00';
  return { days, time };
}
// Extra per-channel settings that other yt-*.js parts own (📖 yt-book.js `book`, 🌍 yt-lang.js `languages` …):
// registerChannelField(name, normalize(value, previous) → clean value) — saved with the profile, merged on edit.
const CHANNEL_FIELDS = new Map();
function registerChannelField(name, normalize) { if (typeof name === 'string' && /^[a-z_]{2,40}$/.test(name) && typeof normalize === 'function') CHANNEL_FIELDS.set(name, normalize); }
// registerChannelSync(fn(out, input, prev)) — runs after every field, to keep two fields that hold the same thing in step
// (🪪 yt-profile.js: the profile's sister links ↔ 🌍 languages.sisters). fn changes `out` in place; a throw is ignored.
const CHANNEL_SYNCS = new Set();
function registerChannelSync(fn) { if (typeof fn === 'function') CHANNEL_SYNCS.add(fn); }
function normChannel(input, prev, now) {
  const p = prev || {};
  const c = Object.assign({}, p, isObj(input) ? input : {});
  // flat aliases (🎩 Alfred's yt.channel_save sends a flat settings object): playlist, tags, category, title_style …
  const ms = Object.assign({}, p.meta_style || {}, isObj(input) && isObj(input.meta_style) ? input.meta_style : {});
  if (isObj(input)) {
    if (input.playlist !== undefined) ms.playlist = input.playlist;
    if (input.tags !== undefined) ms.tags = input.tags;
    if (input.category !== undefined) ms.category = isNaN(Number(input.category)) ? (Object.keys(CATEGORIES).find((k) => CATEGORIES[k].toLowerCase().startsWith(String(input.category).toLowerCase())) || ms.category) : input.category;
    if (input.title_style !== undefined) ms.title = input.title_style;
    if (input.description_style !== undefined) ms.description = input.description_style;
  }
  const vis = isObj(c.visual) ? c.visual : {};
  const mus = isObj(c.music) ? c.music : {};
  const format = FORMATS.includes(c.format) ? c.format : 'shorts';
  const out = {
    id: p.id || safeId(c.id) || `ch-${rid(4)}`,
    name: str(c.name, 100).trim() || str(p.name, 100).trim() || 'My channel', // a blank name keeps the old one (saveChannel picks a free default for a new channel)
    niche: str(c.niche, 300).trim(),
    topics: (Array.isArray(c.topics) ? c.topics : String(c.topics || '').split(/\n/)).map((t) => str(t, 200).trim()).filter(Boolean).slice(0, 300),
    audience: str(c.audience, 300).trim(),
    tone: str(c.tone, 200).trim(),
    format,
    target_seconds: clampNum(c.target_seconds, 15, format === 'shorts' ? 60 : 3600, format === 'shorts' ? 50 : 480),
    language: /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(String(c.language)) ? String(c.language) : 'en',
    voice: str(c.voice, 200),
    visual: { style: str(vis.style, 500), recipe: str(vis.recipe, 200), character_lock: str(vis.character_lock, 120), clips: vis.clips === true },
    // Music: only a file the user chose (never downloaded by the app).
    music: { file: str(mus.file, 1000), volume: clampNum(mus.volume, 0, 1, 0.15) },
    meta_style: {
      title: str(ms.title, 300), description: str(ms.description, 2000),
      tags: (Array.isArray(ms.tags) ? ms.tags : String(ms.tags || '').split(',')).map((t) => str(t, 60).trim()).filter(Boolean).slice(0, 30),
      category: CATEGORIES[String(ms.category)] ? String(ms.category) : '27',
      playlist: str(ms.playlist, 150).trim(),
    },
    made_for_kids: c.made_for_kids === true,
    synthetic_media: c.synthetic_media !== false, // YouTube's "altered or synthetic content" disclosure — on by default
    cadence: normCadence(c.cadence),
    approval: APPROVAL.includes(c.approval) ? c.approval : 'review',
    writer: WRITERS.includes(c.writer) ? c.writer : 'auto',
    reviewer: WRITERS.includes(c.reviewer) ? c.reviewer : 'auto',
    active: c.active !== false,
    insight: normInsight(isObj(input) ? input.insight : null, p.insight), // 📈 Insight's per-channel settings
    content: contentSettings.normContent(isObj(input) ? input.content : null, p.content),
    // ✂ Shorts from long videos · 🎨 brand kit · 🧑 recurring host · 💬 key-moment cards (yt-media-extras.js)
    ...require('./yt-media-extras').normChannelExtras(c, p),
    created_at: p.created_at || nowIso(now),
    updated_at: nowIso(now),
  };
  for (const [k, fn] of CHANNEL_FIELDS) { try { out[k] = fn(isObj(input) && input[k] !== undefined ? input[k] : p[k], p[k]); } catch (_) { if (p[k] !== undefined) out[k] = p[k]; } }
  for (const fn of CHANNEL_SYNCS) { try { fn(out, isObj(input) ? input : {}, p); } catch (_) {} }
  return out;
}
function normScene(s) {
  const o = isObj(s) ? s : {};
  const out = { narration: str(o.narration, 3000).trim(), visual: str(o.visual, 1500).trim(), onscreen: str(o.onscreen, 200).trim() };
  if (/^[a-z_]{1,12}$/.test(String(o.speaker || ''))) out.speaker = o.speaker; // ⚖ debate: who speaks this scene (its voice)
  return out;
}

// ------------------------------------------------------------------ the store
function createYtStore({ root, now = Date.now, log = () => {} } = {}) {
  if (!root) throw new Error('yt-store: root folder needed');
  const settingsFile = () => path.join(root, 'settings.json');
  const channelDir = (cid) => path.join(root, cid);
  const channelFile = (cid) => path.join(channelDir(cid), 'channel.json');
  const episodesDir = (cid) => path.join(channelDir(cid), 'episodes');
  const index = new Map(); // episode id -> channel id
  const subs = new Set();
  function emit(what, data) { for (const fn of subs) { try { fn(what, data); } catch (_) {} } }

  // ---------------- settings
  function getSettings() {
    const s = readJson(settingsFile()) || {};
    const sch = Object.assign({}, DEFAULT_SETTINGS.scheduler, isObj(s.scheduler) ? s.scheduler : {});
    return {
      scheduler: { enabled: sch.enabled !== false, make_ahead_days: clampNum(sch.make_ahead_days, 0, 14, 3), idle_only: sch.idle_only !== false, idle_minutes: clampNum(sch.idle_minutes, 1, 240, 10), max_attempts: clampNum(sch.max_attempts, 1, 10, 3) },
      judge_thumbnails: s.judge_thumbnails !== false, // 🧑‍⚖️ the picture judge picks the best of the thumbnails (uses AI answers)
    };
  }
  function saveSettings(patch) {
    const cur = getSettings();
    const next = { scheduler: Object.assign({}, cur.scheduler, isObj(patch) && isObj(patch.scheduler) ? patch.scheduler : {}), judge_thumbnails: isObj(patch) && typeof patch.judge_thumbnails === 'boolean' ? patch.judge_thumbnails : cur.judge_thumbnails };
    writeJson(settingsFile(), next);
    const out = getSettings();
    emit('settings', out);
    return out;
  }

  // ---------------- channels
  function listChannels() {
    let names = [];
    try { names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && safeId(d.name) && d.name.startsWith('ch-')).map((d) => d.name); } catch (_) {}
    return names.map((n) => readJson(channelFile(n))).filter((c) => c && c.id).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  }
  function getChannel(id) { return safeId(id) ? readJson(channelFile(id)) : null; }
  /** base, or "base 2", "base 3" … — the first name no channel has yet (case and spaces ignored) */
  function freeName(base) {
    const taken = new Set(listChannels().map((c) => String(c.name || '').trim().toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    for (let n = 2; n < 10000; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
    return `${base} ${rid(4)}`;
  }
  function saveChannel(input) {
    const prev = isObj(input) && input.id ? getChannel(input.id) : null;
    if (isObj(input) && input.id && !prev) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    // a new channel with no name (🎩 Alfred's yt.channel_save may leave it out): a default no other channel has —
    // "My channel", then "My channel 2", "My channel 3" … — never a second "My channel"
    if (!prev && !(isObj(input) && str(input.name, 100).trim())) input = Object.assign({}, isObj(input) ? input : {}, { name: freeName('My channel') });
    const ch = normChannel(input, prev, now);
    writeJson(channelFile(ch.id), ch);
    fs.mkdirSync(episodesDir(ch.id), { recursive: true });
    log('yt-channel', { id: ch.id, step: prev ? 'updated' : 'created' });
    emit('channel', { id: ch.id });
    return { ok: true, channel: ch, created: !prev };
  }
  /** "Delete": the folder is renamed (…-removed-<time>), never wiped — the videos stay on disk. */
  function removeChannel(id) {
    const ch = getChannel(id);
    if (!ch) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    const to = path.join(root, `_removed-${id}-${now()}`);
    fs.renameSync(channelDir(id), to);
    for (const [e, c] of index) if (c === id) index.delete(e);
    log('yt-channel', { id, step: 'removed' });
    emit('channel', { id, removed: true });
    return { ok: true, folder: to };
  }

  // ---------------- episodes
  function epDir(cid, eid) { return path.join(episodesDir(cid), eid); }
  function epFile(cid, eid) { return path.join(epDir(cid, eid), 'episode.json'); }
  function reindex() {
    index.clear();
    for (const ch of listChannels()) {
      let names = [];
      try { names = fs.readdirSync(episodesDir(ch.id), { withFileTypes: true }).filter((d) => d.isDirectory() && safeId(d.name)).map((d) => d.name); } catch (_) {}
      for (const n of names) index.set(n, ch.id);
    }
  }
  function channelOf(eid) {
    if (!safeId(eid)) return null;
    if (!index.has(eid)) reindex();
    return index.get(eid) || null;
  }
  function getEpisode(eid) {
    const cid = channelOf(eid);
    if (!cid) return null;
    const ep = readJson(epFile(cid, eid));
    if (!ep) return null;
    ep.dir = epDir(cid, eid);
    return ep;
  }
  function listEpisodes(filter = {}) {
    reindex();
    const out = [];
    for (const [eid, cid] of index) {
      if (filter.channel_id && filter.channel_id !== cid) continue;
      const ep = readJson(epFile(cid, eid));
      if (!ep) continue;
      if (filter.state && (Array.isArray(filter.state) ? !filter.state.includes(ep.state) : ep.state !== filter.state)) continue;
      ep.dir = epDir(cid, eid);
      out.push(ep);
    }
    return out.sort((a, b) => String(a.publish_at || a.created_at).localeCompare(String(b.publish_at || b.created_at)));
  }
  function createEpisode(channelId, init = {}) {
    const ch = getChannel(channelId);
    if (!ch) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    const d = new Date(now());
    const id = `ep-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${rid(3)}`;
    const t = nowIso(now);
    const ep = {
      id, channel_id: ch.id, state: 'idea', topic: str(init.topic, 200).trim(),
      script: { scenes: [] }, files: { voice: [], visuals: [], video: null, thumbnail: null, thumbnails: [] },
      meta: { title: '', description: '', tags: [], category: ch.meta_style.category, madeForKids: ch.made_for_kids, syntheticMedia: ch.synthetic_media, playlist: ch.meta_style.playlist, language: ch.language },
      publish_at: init.publish_at && !Number.isNaN(Date.parse(init.publish_at)) ? new Date(init.publish_at).toISOString() : null,
      youtube: null, errors: [], steps: {}, attempts: 0, origin: str(init.origin, 20) || 'you',
      created_at: t, updated_at: t,
    };
    writeJson(epFile(ch.id, id), ep);
    index.set(id, ch.id);
    log('yt-episode', { id, channel: ch.id, step: 'created', origin: ep.origin });
    emit('episode', { id, state: ep.state });
    ep.dir = epDir(ch.id, id);
    return { ok: true, episode: ep };
  }
  /** patch: an object merged at the top level, or fn(episode) → the changed episode. */
  function updateEpisode(eid, patch) {
    const cid = channelOf(eid);
    const cur = cid ? readJson(epFile(cid, eid)) : null;
    if (!cur) return null;
    let next = typeof patch === 'function' ? patch(JSON.parse(JSON.stringify(cur))) : Object.assign({}, cur, patch);
    if (!next) return null;
    delete next.dir;
    next.id = cur.id; next.channel_id = cur.channel_id;
    if (!STATES.includes(next.state)) next.state = cur.state;
    if (Array.isArray(next.errors) && next.errors.length > 30) next.errors = next.errors.slice(-30);
    next.updated_at = nowIso(now);
    writeJson(epFile(cid, eid), next);
    if (next.state !== cur.state) log('yt-episode', { id: eid, from: cur.state, to: next.state });
    emit('episode', { id: eid, state: next.state });
    next.dir = epDir(cid, eid);
    return next;
  }
  function setScenes(eid, scenes) {
    return updateEpisode(eid, (e) => { e.script = Object.assign({}, e.script, { scenes: (Array.isArray(scenes) ? scenes : []).map(normScene).filter((s) => s.narration) }); return e; });
  }
  function addError(eid, step, code, message) {
    return updateEpisode(eid, (e) => { e.errors = (e.errors || []).concat([{ step: str(step, 20), code: str(code, 60), message: str(message, 400), at: nowIso(now) }]); return e; });
  }
  /** Earlier topics / scripts of this channel (not dropped) — for "no repeats". */
  function history(channelId, exceptId) {
    return listEpisodes({ channel_id: channelId }).filter((e) => e.id !== exceptId && e.state !== 'dropped').map((e) => ({ id: e.id, topic: e.topic, title: e.meta && e.meta.title, script: scriptText(e) }));
  }
  function isDuplicateTopic(channelId, topic, exceptId) {
    return history(channelId, exceptId).some((h) => (h.topic && sameTopic(h.topic, topic)) || (h.title && sameTopic(h.title, topic)));
  }
  function subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }

  fs.mkdirSync(root, { recursive: true });
  return {
    root, getSettings, saveSettings,
    listChannels, getChannel, saveChannel, removeChannel, channelDir,
    listEpisodes, getEpisode, createEpisode, updateEpisode, setScenes, addError, history, isDuplicateTopic, episodeDir: (eid) => { const c = channelOf(eid); return c ? epDir(c, eid) : null; },
    subscribe,
  };
}

module.exports = { createYtStore, registerChannelField, registerChannelSync, STATES, STEPS, STATE_AFTER, FINAL_STATES, APPROVAL, WRITERS, FORMATS, CATEGORIES, sameTopic, scriptOverlap, scriptText, topicKey, normChannel, normScene, writeJson, readJson };
