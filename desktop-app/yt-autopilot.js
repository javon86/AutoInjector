'use strict';
/*
 * yt-autopilot.js — 🤖 Autopilot and 🗳 Round Table for 🎩 Alfred, per channel (the tab part is yt-autopilot-ui.js).
 *
 * A channel's mode is Off (default), 🤖 Autopilot or 🗳 Round Table — switched by the USER only (in the tab; the
 * yt:autopilot-set handler refuses a call that comes from Alfred, and the mode lives in its own file so no other
 * yt.* tool can change it). While a mode is on, Alfred's yt.* changes for THAT channel run without an "I will"
 * card ("just like I can"), through yt:autopilot-run, which
 *   • checks the guard rails first: the daily caps (uploads ≤ what today's YouTube quota allows, replies, remakes,
 *     AI calls, changes), and for approving: the pre-upload checks plus the synthetic label, made for kids, key-fact
 *     contradictions and blocked facts — nothing (no vote either) gets past them;
 *   • in 🗳 Round Table, puts the decision to the AI panel (yt-roundtable.js): only 2+ agreeing AIs let it through;
 *     a title is proposed by each AI and voted on (never its own);
 *   • keeps a snapshot for ↩ Undo (settings → the channel as it was; drop / edit → the episode as it was; remake →
 *     the old files; made episodes → dropped again; an uploaded video → "set private", never deleted);
 *   • writes the activity log (what changed, before → after, why, which AI suggested it / the votes) that the tab
 *     and the phone show.
 * Never without asking, whatever the mode: connecting / disconnecting YouTube, removing a channel, the app-wide
 * scheduler settings, importing / duplicating channels (yt.profile_copy) and anything not listed in POLICY.
 * ⏹ Stop switches every channel's mode off at once (tab, phone, Alfred: "stop") and stops what it was making.
 * Files: <channel>/autopilot.json (mode, caps, today's counts), autopilot-log.json, autopilot-undo/<entry>/.
 * Logs (app log): ids, actions, codes and numbers only.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const storeLib = require('./yt-store');
const { createRoundTable } = require('./yt-roundtable');

const MODES = ['off', 'autopilot', 'roundtable'];
const MODE_LABEL = { off: 'Off', autopilot: '🤖 Autopilot', roundtable: '🗳 Round Table' };
const DEFAULT_CAPS = Object.freeze({ uploads_per_day: 1, replies_per_day: 20, remakes_per_day: 3, ai_calls_per_day: 80, changes_per_day: 60 });
const CAP_MAX = { uploads_per_day: 6, replies_per_day: 200, remakes_per_day: 30, ai_calls_per_day: 1000, changes_per_day: 500 };
const UPLOAD_UNITS = 1650; // videos.insert 1600 + thumbnails.set 50
const LOG_MAX = 400;

// What Alfred may do by himself on a channel in a mode. kind → how it is undone; cap → which daily count; ai → it calls an AI.
const POLICY = Object.freeze({
  'yt.channel_save': { kind: 'channel' }, 'yt.profile_save': { kind: 'channel' }, 'yt.fact_add': { kind: 'channel' },
  'yt.sister_link': { kind: 'channel' }, 'yt.brand_save': { kind: 'channel' }, 'yt.host_save': { kind: 'channel' },
  'yt.insight_settings': { kind: 'channel' }, 'yt.workflow_set': { kind: 'channel' }, 'yt.pronounce_save': { kind: 'channel' },
  'yt.story_save': { kind: 'channel' }, 'yt.host_picture': { kind: 'channel' }, 'yt.engage_settings_save': { kind: 'channel' },
  'yt.autofill_apply': { kind: 'channel' }, 'yt.series_set': { kind: 'channel' },
  'yt.suggest': { kind: 'none', ai: true }, 'yt.host_test': { kind: 'none' }, 'yt.workflows_rebuild': { kind: 'none' },
  'yt.make': { kind: 'create', ai: true }, 'yt.series_make': { kind: 'create', ai: true }, 'yt.debate_make': { kind: 'create', ai: true },
  'yt.remix': { kind: 'create', ai: true }, 'yt.shorts_make': { kind: 'create' }, 'yt.book_make': { kind: 'create', ai: true },
  'yt.trend_use': { kind: 'create', ai: true }, 'yt.plan': { kind: 'create' },
  'yt.step': { kind: 'episode', ai: true }, 'yt.edit': { kind: 'episode' }, 'yt.schedule': { kind: 'episode' },
  'yt.cards_save': { kind: 'episode' }, 'yt.facts_mark': { kind: 'episode' }, 'yt.comment_edit': { kind: 'episode' },
  'yt.translate': { kind: 'episode', ai: true }, 'yt.stop_making': { kind: 'none' },
  'yt.drop': { kind: 'drop' }, 'yt.remake': { kind: 'remake', cap: 'remakes', ai: true }, 'yt.approve': { kind: 'approve', cap: 'uploads' },
  'yt.comment_post': { kind: 'post', cap: 'replies' }, 'yt.comment_draft': { kind: 'none', ai: true },
  'yt.research': { kind: 'none', ai: true }, 'yt.trends_scan': { kind: 'none', ai: true }, 'yt.facts_check': { kind: 'none', ai: true },
  'yt.ab_test': { kind: 'ab' }, 'yt.autopilot_undo': { kind: 'none' },
});
const ALWAYS = new Set(['yt.autopilot_stop']);
// 🗳 open-ended values: proposals first, then a pick among the others' proposals (yt-roundtable.js pick)
const noTitle = (p) => { const m = Object.assign({}, p.meta); delete m.title; return Object.assign({}, p, { meta: m }); };
const OPEN = Object.freeze({
  'yt.edit': {
    what: 'title', kept: 'the title stays as it is', has: (p) => isObj(p.meta) && p.meta.title !== undefined, get: (p) => p.meta.title,
    question: 'a YouTube title for this episode', rules: 'at most 100 characters, no < or >, honest — no clickbait the video does not deliver',
    current: (ep) => (ep && ep.meta ? ep.meta.title : ''), check: (t) => String(t || '').replace(/[<>\n]/g, ' ').trim().slice(0, 100),
    set: (p, v) => Object.assign({}, p, { meta: Object.assign({}, p.meta, { title: v }) }), drop: noTitle,
    rest: (p) => Object.keys(p.meta || {}).some((k) => k !== 'title') || p.publish_at !== undefined || p.thumbnail != null || Array.isArray(p.scenes) || p.topic !== undefined,
  },
  'yt.make': {
    what: 'topic', kept: 'no episode was started (the next slot tries again)', has: (p) => !!p.topic, get: (p) => p.topic,
    question: 'the topic of the next episode of this channel', rules: 'specific, fits the channel, not a repeat of an earlier episode, at most 200 characters',
    current: () => '', check: (t) => String(t || '').replace(/[<>\n]/g, ' ').trim().slice(0, 200),
    set: (p, v) => Object.assign({}, p, { topic: v }), drop: () => null, rest: () => false,
  },
}); // stopping is always allowed without a card

const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
function dayKey(t) { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

function normSettings(v, prev) {
  const p = isObj(prev) ? prev : {};
  const s = Object.assign({}, p, isObj(v) ? v : {});
  const capsIn = Object.assign({}, DEFAULT_CAPS, isObj(p.caps) ? p.caps : {}, isObj(v) && isObj(v.caps) ? v.caps : {});
  const caps = {};
  for (const k of Object.keys(DEFAULT_CAPS)) { const n = Math.round(Number(capsIn[k])); caps[k] = Number.isFinite(n) ? Math.min(CAP_MAX[k], Math.max(0, n)) : DEFAULT_CAPS[k]; }
  const rt = Object.assign({ local_voter: false }, isObj(p.roundtable) ? p.roundtable : {}, isObj(v) && isObj(v.roundtable) ? v.roundtable : {});
  return {
    mode: MODES.includes(s.mode) ? s.mode : 'off', caps, roundtable: { local_voter: rt.local_voter === true },
    notify_published: s.notify_published !== false, switched_at: s.switched_at || null, stopped_at: s.stopped_at || null, last_mode: MODES.includes(s.last_mode) ? s.last_mode : null,
    day: isObj(s.day) ? s.day : { date: '', uploads: 0, replies: 0, remakes: 0, ai_calls: 0, changes: 0 },
  };
}

/** the flat list of what differs: [{ path, before, after }] (timestamps left out) */
function diff(a, b, prefix = '', out = []) {
  if (out.length >= 60) return out;
  const skip = new Set(['updated_at', 'created_at', 'dir']);
  if (isObj(a) && isObj(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { if (!skip.has(k)) diff(a[k], b[k], prefix ? `${prefix}.${k}` : k, out); }
    return out;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path: prefix || '(value)', before: show(a), after: show(b) });
  return out;
}
function show(v) { if (v === undefined || v === null) return '—'; if (typeof v === 'string') return clip(v, 300); return clip(JSON.stringify(v), 300); }

/**
 * The pre-upload guard Alfred cannot get past (no vote overrides it): → [{ code, message }]
 */
function guard(ep, ch, pf) {
  const out = [];
  if (!ep) return [{ code: 'NO_EPISODE', message: 'That episode was not found.' }];
  if (ep.state !== 'review') out.push({ code: 'NOT_IN_REVIEW', message: 'Only an episode waiting in ✔ Review can be approved by the autopilot.' });
  for (const p of (pf && pf.problems) || []) out.push({ code: p.code || 'CHECK', message: p.message || p.code });
  const m = ep.meta || {};
  if (m.syntheticMedia !== true) out.push({ code: 'SYNTHETIC_OFF', message: 'The "altered or synthetic content" label is off — the autopilot never uploads without it.' });
  if (typeof m.madeForKids !== 'boolean') out.push({ code: 'KIDS_UNSET', message: '"Made for kids" is not set.' });
  else if (ch && m.madeForKids !== (ch.made_for_kids === true)) out.push({ code: 'KIDS_MISMATCH', message: '"Made for kids" on this video differs from the channel\'s setting.' });
  const rating = ch && ch.profile && ch.profile.about && ch.profile.about.rating;
  if (rating === 'kids' && m.madeForKids !== true) out.push({ code: 'KIDS_AUDIENCE', message: 'The channel\'s audience is children but the video is not marked "made for kids".' });
  const cont = ep.continuity && Array.isArray(ep.continuity.items) ? ep.continuity.items : [];
  if (cont.length) out.push({ code: 'KEY_FACTS', message: `The script goes against ${cont.length} key fact${cont.length === 1 ? '' : 's'} of the channel.` });
  const facts = ep.facts && Array.isArray(ep.facts.claims) ? ep.facts.claims : [];
  const blockFacts = !!(ch && ch.content && ch.content.facts && ch.content.facts.block);
  if (blockFacts && facts.some((c) => c && c.verdict && c.verdict !== 'supported')) out.push({ code: 'FACTS_BLOCKED', message: 'A claim is unsupported or unsure and this channel blocks those.' });
  const seen = new Set();
  return out.filter((x) => (seen.has(x.code) ? false : (seen.add(x.code), true)));
}

function installAutopilot(deps) {
  const { ipcMain, store, pipeline, handlers } = deps;
  const log = deps.log || (() => {});
  const now = deps.now || (() => Date.now());
  const notify = deps.notify || (() => {});
  const broadcast = (p) => { try { if (deps.broadcast) deps.broadcast('yt', Object.assign({ type: 'autopilot' }, p)); } catch (_) {} };
  const actions = (() => { try { return require('./alfred-app-actions'); } catch (_) { return null; } })();
  const titleOf = (id) => { const e = actions && actions.ACTIONS.find((a) => a.id === id); return e ? e.title.replace(/^[^A-Za-z(]*/, '') : id; };
  const busy = new Set(); // channels whose Round Table vote / run is in progress (one at a time per channel)

  const fileOf = (cid, name) => path.join(store.channelDir(cid), name);
  function settings(cid) { return normSettings(storeLib.readJson(fileOf(cid, 'autopilot.json'))); }
  function saveSettings(cid, s) { storeLib.writeJson(fileOf(cid, 'autopilot.json'), s); return s; }
  function today(cid) {
    const s = settings(cid);
    const k = dayKey(now());
    if (s.day.date !== k) s.day = { date: k, uploads: 0, replies: 0, remakes: 0, ai_calls: 0, changes: 0 };
    return s;
  }
  function count(cid, what, n = 1) { const s = today(cid); s.day[what] = (Number(s.day[what]) || 0) + n; saveSettings(cid, s); }
  function readLog(cid) { const l = storeLib.readJson(fileOf(cid, 'autopilot-log.json')); return l && Array.isArray(l.entries) ? l.entries : []; }
  const writeLog = (cid, l) => storeLib.writeJson(fileOf(cid, 'autopilot-log.json'), { version: 1, entries: l.slice(-LOG_MAX) });
  function addLog(cid, entry) {
    const e = Object.assign({ id: `a-${crypto.randomBytes(4).toString('hex')}`, at: new Date(now()).toISOString(), channel_id: cid }, entry);
    const l = readLog(cid); l.push(e);
    writeLog(cid, l);
    log('yt-autopilot', { channel: cid, action: e.action || e.kind, outcome: e.outcome, changes: Array.isArray(e.changes) ? e.changes.length : undefined, votes: e.votes ? e.votes.length : undefined });
    broadcast({ channel_id: cid, entry: e.id });
    return e;
  }
  function updateLog(cid, id, patch) {
    const l = readLog(cid); const e = l.find((x) => x.id === id); if (!e) return null;
    Object.assign(e, patch); writeLog(cid, l); broadcast({ channel_id: cid, entry: id }); return e;
  }
  const undoDir = (cid, id) => path.join(store.channelDir(cid), 'autopilot-undo', id);

  function channelOf(action, a) {
    const x = isObj(a) ? a : {};
    if (x.channel_id && store.getChannel(String(x.channel_id))) return String(x.channel_id);
    if (action === 'yt.channel_save' && x.id && store.getChannel(String(x.id))) return String(x.id);
    const eid = x.episode_id || x.id;
    if (eid) { const ep = store.getEpisode(String(eid)); if (ep) return ep.channel_id; }
    if (x.suggestion_id && deps.autofill) { const sg = deps.autofill() && deps.autofill().get(String(x.suggestion_id)); if (sg && sg.channel_id && store.getChannel(sg.channel_id)) return sg.channel_id; } // (a new channel's suggestion asks first)
    return null;
  }

  async function quotaUploadsLeft() {
    try {
      const c = typeof deps.client === 'function' ? deps.client() : null;
      if (!c || typeof c.quota !== 'function') return null;
      const q = await c.quota();
      if (!q || !Number.isFinite(Number(q.limit))) return null;
      return Math.max(0, Math.floor((Number(q.limit) - (Number(q.used) || 0)) / UPLOAD_UNITS));
    } catch (_) { return null; }
  }
  async function limits(cid) {
    const s = today(cid);
    const q = await quotaUploadsLeft();
    const uploads = q == null ? s.caps.uploads_per_day : Math.min(s.caps.uploads_per_day, s.day.uploads + q);
    return { uploads, replies: s.caps.replies_per_day, remakes: s.caps.remakes_per_day, ai_calls: s.caps.ai_calls_per_day, changes: s.caps.changes_per_day, quota_uploads_left: q };
  }
  async function capProblem(cid, pol) {
    const s = today(cid); const lim = await limits(cid);
    if (s.day.changes >= lim.changes) return { cap: 'changes', message: `Today's limit of ${lim.changes} autopilot changes for this channel is reached.` };
    if (pol.ai && s.day.ai_calls >= lim.ai_calls) return { cap: 'ai_calls', message: `Today's limit of ${lim.ai_calls} AI calls for this channel is reached.` };
    if (pol.cap && s.day[pol.cap] >= lim[pol.cap]) return { cap: pol.cap, message: pol.cap === 'uploads' && lim.quota_uploads_left === 0 ? 'Today\'s YouTube allowance has no room for another upload.' : `Today's limit of ${lim[pol.cap]} ${pol.cap} for this channel is reached.` };
    return null;
  }

  /** May Alfred do this without a card? → { auto, mode, channel_id, reason } */
  function gate(action, a) {
    if (ALWAYS.has(action)) return { auto: true, mode: 'stop', channel_id: channelOf(action, a) };
    const pol = POLICY[action];
    if (!pol) return { auto: false, reason: 'ASK_FIRST' };
    if (action === 'yt.channel_save' && isObj(a) && (a.remove || (isObj(a.settings) && a.settings.remove))) return { auto: false, reason: 'ASK_FIRST' };
    if (action === 'yt.channel_save' && !(isObj(a) && a.id)) return { auto: false, reason: 'NEW_CHANNEL' };
    const cid = channelOf(action, a);
    if (!cid) return { auto: false, reason: 'NO_CHANNEL' };
    const s = settings(cid);
    if (s.mode === 'off') return { auto: false, reason: 'OFF', channel_id: cid };
    return { auto: true, mode: s.mode, channel_id: cid };
  }

  // ---------------- snapshots for ↩ Undo
  function snapEpisode(id) { const ep = store.getEpisode(String(id)); if (!ep) return null; let engage = null; try { engage = storeLib.readJson(path.join(ep.dir, 'engage.json')); } catch (_) {} return { episode: clone(ep), engage }; }
  function snapshot(kind, cid, a, entryId) {
    const x = isObj(a) ? a : {};
    const eid = x.episode_id || x.id;
    if (kind === 'channel') {
      let engage = null; try { engage = storeLib.readJson(path.join(store.channelDir(cid), 'engage.json')); } catch (_) {}
      return { kind, channel: clone(store.getChannel(cid)), engage };
    }
    if (kind === 'episode' || kind === 'drop' || kind === 'approve') return Object.assign({ kind, id: eid }, snapEpisode(eid));
    if (kind === 'remake') {
      const s = Object.assign({ kind, id: eid }, snapEpisode(eid));
      if (!s.episode) return s;
      const dir = undoDir(cid, entryId); fs.mkdirSync(dir, { recursive: true });
      const f = s.episode.files || {};
      const all = [].concat(f.voice || [], f.visuals || [], f.video || [], f.thumbnails || [], f.thumbnail || []).filter((p) => typeof p === 'string');
      s.copies = [];
      for (const p of [...new Set(all)]) { try { if (fs.existsSync(p)) { const to = path.join(dir, `${s.copies.length}-${path.basename(p)}`); fs.copyFileSync(p, to); s.copies.push([p, to]); } } catch (_) {} }
      return s;
    }
    if (kind === 'create') return { kind, episodes: store.listEpisodes({}).map((e) => e.id), channels: store.listChannels().map((c) => c.id) };
    if (kind === 'ab') return { kind, id: eid };
    return { kind: 'none' };
  }
  function afterOf(kind, cid, snap) {
    if (kind === 'channel') return { channel: store.getChannel(cid), engage: storeLib.readJson(path.join(store.channelDir(cid), 'engage.json')) };
    if ((kind === 'episode' || kind === 'drop' || kind === 'approve' || kind === 'remake') && snap.id) { const e = snapEpisode(snap.id); return e || {}; }
    return {};
  }
  function changesOf(kind, snap, after) {
    if (kind === 'channel') return diff({ channel: snap.channel, comments_and_phone: snap.engage }, { channel: after.channel, comments_and_phone: after.engage });
    if (snap.episode && after.episode) {
      const pick = (e) => ({ state: e.state, topic: e.topic, publish_at: e.publish_at, meta: e.meta, thumbnail: e.files && e.files.thumbnail, scenes: e.script && e.script.scenes ? e.script.scenes.map((s) => s.narration) : undefined, key_cards: e.key_cards, facts: e.facts && e.facts.claims });
      return diff(pick(snap.episode), pick(after.episode));
    }
    return [];
  }
  function saveSnap(cid, id, snap) { const dir = undoDir(cid, id); fs.mkdirSync(dir, { recursive: true }); storeLib.writeJson(path.join(dir, 'snapshot.json'), snap); }
  function readSnap(cid, id) { return storeLib.readJson(path.join(undoDir(cid, id), 'snapshot.json')); }
  const UNDO_LABEL = { channel: '↩ Undo (settings back)', episode: '↩ Undo (episode back)', drop: '↩ Undo (bring it back)', remake: '↩ Undo (old version back)', create: '↩ Undo (drop what was made)', approve: '↩ Undo', ab: '↩ Undo (stop the test)' };

  // ---------------- 🗳 Round Table
  const rt = createRoundTable({
    askOne: deps.askOne, available: deps.available, log,
    onAiCall: () => { if (rt.cid) count(rt.cid, 'ai_calls'); },
  });
  function describe(action, payload, cid) {
    const ch = store.getChannel(cid) || {};
    const ep = payload && (payload.id || payload.episode_id) ? store.getEpisode(String(payload.id || payload.episode_id)) : null;
    const details = { what: titleOf(action), arguments: payload };
    if (ep) details.episode = { topic: ep.topic, title: ep.meta && ep.meta.title, state: ep.state, publish_at: ep.publish_at, checks: ep.checks && { problems: (ep.checks.problems || []).map((p) => p.message), warnings: (ep.checks.warnings || []).map((p) => p.message) } };
    return { channel: `${ch.name || ''} — ${ch.niche || ''} (audience: ${ch.audience || 'general'})`, question: `Should we do this now: ${titleOf(action)}?`, details };
  }
  const roundOpts = (cid) => ({ local: settings(cid).roundtable.local_voter });
  let pausedNoticeAt = 0;
  function pausedNotice(cid) {
    if (now() - pausedNoticeAt < 3600000) return;
    pausedNoticeAt = now();
    const ch = store.getChannel(cid);
    notify('autopilot', `roundtable-paused:${cid}`, `🗳 Round Table for “${ch ? ch.name : cid}” is paused: fewer than two AIs can vote right now (check the ChatGPT / Claude / Gemini panes). Nothing was changed.`);
  }

  // ---------------- run one of Alfred's changes in a mode
  async function run(p) {
    const action = String(p.action || '');
    const ipc = String(p.channel || '');
    const payload = isObj(p.payload) ? p.payload : {};
    const g = gate(action, p.args || payload);
    if (!g.auto) return { ok: false, error: 'AUTOPILOT_OFF', message: 'Autopilot is not on for that channel — this needs the user\'s OK.' };
    if (!handlers[ipc]) return { ok: false, error: 'NO_SUCH_CONTROL', message: 'That control is not in this build.' };
    if (g.mode === 'stop') return handlers[ipc]({}, payload);
    const cid = g.channel_id;
    const pol = POLICY[action];
    const base = { action, title: titleOf(action), mode: g.mode, why: clip(p.why || '', 400) || null, suggested_by: clip(p.suggested_by || '', 80) || (g.mode === 'roundtable' ? 'the AI panel' : '🎩 Alfred'), episode_id: payload.id || payload.episode_id || null };
    const cap = await capProblem(cid, pol);
    if (cap) { addLog(cid, Object.assign({}, base, { outcome: 'cap', message: cap.message })); return { ok: false, error: 'CAP_REACHED', cap: cap.cap, message: cap.message }; }
    if (pol.kind === 'approve') {
      const ep = store.getEpisode(String(payload.id || ''));
      const ch = ep ? store.getChannel(ep.channel_id) : null;
      const blocked = guard(ep, ch, ep && ch ? pipeline.preflight(ep, ch) : null);
      if (blocked.length) {
        addLog(cid, Object.assign({}, base, { outcome: 'blocked', message: blocked.map((b) => b.message).join(' '), codes: blocked.map((b) => b.code) }));
        return { ok: false, error: 'CHECKS_BLOCK', problems: blocked, message: `Not uploaded — ${blocked.map((b) => b.message).join(' ')}` };
      }
    }
    let votes = null; let sendPayload = payload; let proposals = null;
    if (g.mode === 'roundtable') {
      if (busy.has(cid)) return { ok: false, error: 'BUSY', message: 'The AI panel is still voting on this channel.' };
      busy.add(cid); rt.cid = cid;
      try {
        if (action === 'yt.autofill_apply') return await runAutofillVotes(cid, base, payload, ipc);
        const open = OPEN[action] && OPEN[action].has(payload) ? OPEN[action] : null;
        let r; let rest = true;
        const paused = () => { pausedNotice(cid); addLog(cid, Object.assign({}, base, { outcome: 'paused', message: 'Fewer than two AIs can vote right now — nothing changed.', votes })); return { ok: false, error: 'ROUNDTABLE_PAUSED', message: 'Round Table is paused: fewer than two AIs can vote right now. Nothing was changed.' }; };
        if (open) { // an open-ended value: every AI proposes one, then each picks among the others' proposals
          const ep = payload.id ? store.getEpisode(String(payload.id)) : null;
          r = await rt.pick({ channel: describe(action, payload, cid).channel, question: open.question, rules: open.rules, current: open.current(ep), details: { topic: ep && ep.topic, script: ep && ep.script && ep.script.scenes ? ep.script.scenes.map((x) => x.narration).join(' ').slice(0, 1500) : '', earlier: action === 'yt.make' ? store.history(cid).slice(-15).map((x) => x.title || x.topic) : undefined }, extra: [{ who: 'alfred', label: '🎩 Alfred', text: open.get(payload) }], check: open.check }, roundOpts(cid));
          proposals = r.proposals; votes = r.votes;
          if (r.paused) return paused();
          sendPayload = r.agreed ? open.set(payload, r.value) : open.drop(payload);
          rest = !!sendPayload && open.rest(sendPayload);
          if (!r.agreed && !rest) {
            addLog(cid, Object.assign({}, base, { outcome: 'no-agreement', message: `No two AIs picked the same ${open.what} — ${open.kept}.`, votes, proposals }));
            return { ok: false, error: 'NO_AGREEMENT', message: `The AI panel did not agree on the ${open.what} — ${open.kept}.`, votes, proposals };
          }
        }
        if (!open || rest) {
          r = await rt.decide(describe(action, sendPayload, cid), roundOpts(cid));
          votes = (votes || []).concat(r.votes);
          if (r.paused) return paused();
          if (!r.agreed) {
            addLog(cid, Object.assign({}, base, { outcome: 'no-agreement', message: `Not done — only ${r.yes} of ${r.votes.length} AIs agreed (2 needed).`, votes, proposals }));
            return { ok: false, error: 'NO_AGREEMENT', message: `The AI panel did not agree (${r.yes} of ${r.votes.length} — 2 needed), so nothing was done.`, votes };
          }
        }
      } finally { busy.delete(cid); rt.cid = null; }
    }
    return execute(cid, action, ipc, sendPayload, pol, Object.assign(base, { votes, proposals }));
  }

  async function execute(cid, action, ipc, payload, pol, base) {
    const entryId = `a-${crypto.randomBytes(4).toString('hex')}`;
    let snap = null;
    try { snap = snapshot(pol.kind, cid, payload, entryId); } catch (_) { snap = { kind: 'none' }; }
    let r;
    try { r = await handlers[ipc]({}, pol.kind === 'approve' ? Object.assign({}, payload, { by: 'alfred' }) : payload); } catch (_) { r = { ok: false, error: 'ERROR', message: 'That control failed.' }; }
    const ok = !(r && r.ok === false);
    count(cid, 'changes');
    if (pol.ai) count(cid, 'ai_calls');
    if (ok && pol.cap) count(cid, pol.cap);
    let changes = [];
    let undo = { kind: 'none', can: false };
    if (ok && snap && snap.kind !== 'none') {
      try {
        const after = afterOf(pol.kind, cid, snap);
        changes = changesOf(pol.kind, snap, after);
        if (pol.kind === 'create') {
          const made = store.listEpisodes({}).filter((e) => !snap.episodes.includes(e.id)).map((e) => e.id);
          const chans = store.listChannels().filter((c) => !snap.channels.includes(c.id)).map((c) => c.id);
          snap.made = made; snap.made_channels = chans;
          changes = made.map((id) => ({ path: 'episodes', before: '—', after: `new episode ${id}` })).concat(chans.map((id) => ({ path: 'channels', before: '—', after: `new channel ${id}` })));
        }
        saveSnap(cid, entryId, snap);
        undo = { kind: pol.kind, can: pol.kind !== 'create' || !!(snap.made.length || snap.made_channels.length), label: UNDO_LABEL[pol.kind] || '↩ Undo' };
      } catch (_) { undo = { kind: 'none', can: false }; }
    }
    if (pol.kind === 'post' && ok) undo = { kind: 'none', can: false, note: 'A posted comment stays on YouTube — delete it there if needed.' };
    const e = addLog(cid, Object.assign({}, base, { id: entryId, outcome: ok ? 'done' : 'failed', message: clip((r && r.message) || (ok ? 'Done.' : (r && r.error) || 'failed'), 400), changes, undo }));
    return Object.assign({}, r, { autopilot: { entry: e.id, mode: base.mode } });
  }

  /** 🗳 an autofill suggestion: each section is voted on by itself; only the agreed sections are applied. */
  async function runAutofillVotes(cid, base, payload, ipc) {
    const af = deps.autofill && deps.autofill();
    const sug = af ? af.get(String(payload.suggestion_id || payload.id || '')) : null;
    if (!sug) return { ok: false, error: 'NO_SUGGESTION', message: 'That suggestion was not found — ask for a new one (yt.suggest).' };
    const wanted = Array.isArray(payload.sections) && payload.sections.length ? payload.sections : Object.keys(sug.diff || {});
    const agreed = []; const votes = [];
    const ch = store.getChannel(cid) || {};
    for (const sec of wanted) {
      const d = (sug.diff || {})[sec];
      if (!d || !d.length) continue;
      const r = await rt.decide({ channel: `${ch.name || ''} — ${ch.niche || ''}`, question: `Should the channel's "${sec}" settings change like this (suggested by ${sug.by || 'an AI'})?`, details: d.slice(0, 40) }, roundOpts(cid));
      votes.push(...r.votes.map((v) => Object.assign({ section: sec }, v)));
      if (r.paused) { pausedNotice(cid); addLog(cid, Object.assign({}, base, { outcome: 'paused', message: 'Fewer than two AIs can vote right now — nothing changed.', votes })); return { ok: false, error: 'ROUNDTABLE_PAUSED', message: 'Round Table is paused: fewer than two AIs can vote right now. Nothing was changed.' }; }
      if (r.agreed) agreed.push(sec);
      else addLog(cid, Object.assign({}, base, { outcome: 'no-agreement', message: `“${sec}”: only ${r.yes} of ${r.votes.length} AIs agreed — left as it is.`, votes: r.votes, section: sec }));
    }
    if (!agreed.length) return { ok: false, error: 'NO_AGREEMENT', message: 'The AI panel agreed on none of the suggested sections — nothing changed.', votes };
    return execute(cid, base.action, ipc, Object.assign({}, payload, { sections: agreed }), POLICY['yt.autofill_apply'], Object.assign({}, base, { votes, sections: agreed }));
  }

  // ---------------- ↩ Undo
  async function undo(p) {
    const cid = String(p.channel_id || '');
    if (!store.getChannel(cid)) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    const e = readLog(cid).find((x) => x.id === p.entry_id);
    if (!e) return { ok: false, error: 'NO_ENTRY', message: 'That activity entry was not found.' };
    if (e.undone_at) return { ok: false, error: 'ALREADY_UNDONE', message: 'That was already undone.' };
    const snap = readSnap(cid, e.id);
    if (!snap || !e.undo || !e.undo.can) return { ok: false, error: 'NO_UNDO', message: (e.undo && e.undo.note) || 'There is nothing to undo for that one.' };
    let r = { ok: true };
    const restoreEpisode = (s) => {
      const cur = store.getEpisode(s.id);
      if (!cur) return { ok: false, error: 'NO_EPISODE', message: 'That episode is gone.' };
      if (['uploading', 'scheduled', 'published'].includes(cur.state) && cur.youtube && cur.youtube.video_id) return { ok: false, error: 'UPLOADED', can_private: true, message: 'It is on YouTube now — I can set it private (it is never deleted).' };
      try { pipeline.cancel(s.id); } catch (_) {}
      const before = Object.assign({}, s.episode); delete before.dir;
      store.updateEpisode(s.id, () => before);
      if (s.engage) { try { storeLib.writeJson(path.join(cur.dir, 'engage.json'), s.engage); } catch (_) {} }
      return { ok: true };
    };
    if (snap.kind === 'channel') {
      const before = Object.assign({}, snap.channel);
      r = store.saveChannel(before);
      if (snap.engage) { try { storeLib.writeJson(path.join(store.channelDir(cid), 'engage.json'), snap.engage); } catch (_) {} }
    } else if (snap.kind === 'episode' || snap.kind === 'drop') r = restoreEpisode(snap);
    else if (snap.kind === 'remake') {
      for (const [to, from] of snap.copies || []) { try { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); } catch (_) {} }
      r = restoreEpisode(snap);
    } else if (snap.kind === 'create') {
      for (const id of snap.made || []) { const ep = store.getEpisode(id); if (ep && !['uploading', 'scheduled', 'published'].includes(ep.state)) pipeline.drop(id); }
      for (const id of snap.made_channels || []) { const c = store.getChannel(id); if (c) store.saveChannel({ id, active: false }); }
      r = { ok: true, message: `Dropped ${(snap.made || []).length} made episode(s)${(snap.made_channels || []).length ? ' and paused the new channel (remove it yourself if you want it gone)' : ''}.` };
    } else if (snap.kind === 'approve') {
      const cur = store.getEpisode(snap.id);
      if (cur && cur.youtube && cur.youtube.video_id) {
        if (!p.private) return { ok: false, error: 'UPLOADED', can_private: true, message: 'That video is on YouTube already. I can set it to private (never delete it) — press "🔒 Set private".' };
        r = await setPrivate(cur);
      } else r = restoreEpisode(snap);
    } else if (snap.kind === 'ab') r = handlers['yt:abtest'] ? await handlers['yt:abtest']({}, { id: snap.id, action: 'stop' }) : { ok: false, error: 'NO_ABTEST' };
    if (r && r.ok === false) return r;
    updateLog(cid, e.id, { undone_at: new Date(now()).toISOString() });
    addLog(cid, { action: 'undo', title: `↩ Undid: ${e.title}`, mode: settings(cid).mode, outcome: 'undone', message: (r && r.message) || 'Put back as it was.', of: e.id, by: p.by === 'alfred' ? '🎩 Alfred' : 'you' });
    return { ok: true, message: (r && r.message) || 'Undone — it is back as it was.' };
  }
  /** An uploaded video: set it private (videos.update part=status, 1 + 50 units) — the autopilot never deletes a video. */
  async function setPrivate(ep) {
    const c = typeof deps.client === 'function' ? deps.client() : null;
    if (!c || typeof c.request !== 'function') return { ok: false, error: 'NO_UPLOADER', message: 'YouTube is not connected here — set it private in YouTube Studio.' };
    const vid = ep.youtube.video_id;
    const g = await c.request('GET', 'videos', { query: { part: 'status', id: vid }, call: 'videos.list' });
    if (!g || !g.ok) return g || { ok: false, error: 'FAILED' };
    const item = g.json && Array.isArray(g.json.items) ? g.json.items[0] : null;
    if (!item) return { ok: false, error: 'NOT_FOUND', message: 'YouTube does not know that video any more.' };
    const status = Object.assign({}, item.status, { privacyStatus: 'private' }); delete status.publishAt;
    const u = await c.request('PUT', 'videos', { query: { part: 'status' }, body: { id: vid, status }, call: 'videos.update' });
    if (!u || !u.ok) return u || { ok: false, error: 'FAILED' };
    store.updateEpisode(ep.id, (e) => { e.youtube = Object.assign({}, e.youtube, { privacy: 'private', set_private_at: new Date(now()).toISOString() }); return e; });
    return { ok: true, message: 'The video is private now (it was not deleted).' };
  }

  // ---------------- ⏹ Stop
  function stop(p = {}) {
    const ids = p.channel_id ? [String(p.channel_id)] : store.listChannels().map((c) => c.id);
    const stopped = [];
    for (const cid of ids) {
      if (!store.getChannel(cid)) continue;
      const s = settings(cid);
      if (s.mode === 'off') continue;
      s.last_mode = s.mode; s.mode = 'off'; s.stopped_at = new Date(now()).toISOString();
      saveSettings(cid, s);
      for (const e of store.listEpisodes({ channel_id: cid })) { if (pipeline.isBusy(e.id)) { try { pipeline.cancel(e.id); } catch (_) {} } }
      addLog(cid, { action: 'stop', title: '⏹ Autopilot stopped', mode: 'off', outcome: 'stopped', message: `Stopped by ${p.by || 'you'} — Alfred asks first again.` });
      stopped.push(cid);
    }
    broadcast({ stopped });
    return { ok: true, stopped, message: stopped.length ? `⏹ Stopped on ${stopped.length} channel${stopped.length === 1 ? '' : 's'} — Alfred asks first again.` : 'Nothing was running on autopilot.' };
  }

  // ---------------- what the tab and the phone read
  async function view(p = {}) {
    const chans = store.listChannels().filter((c) => !p.channel_id || c.id === p.channel_id);
    const out = [];
    for (const c of chans) {
      const s = today(c.id);
      out.push({ id: c.id, name: c.name, mode: s.mode, mode_label: MODE_LABEL[s.mode], caps: s.caps, used: s.day, limits: await limits(c.id), roundtable: s.roundtable, notify_published: s.notify_published, switched_at: s.switched_at, stopped_at: s.stopped_at, voters: rt.voters({ local: s.roundtable.local_voter }) });
    }
    const n = Math.min(400, Math.max(1, Number(p.limit) || 60));
    let entries = [];
    for (const c of chans) entries = entries.concat(readLog(c.id).map((e) => Object.assign({ channel: c.name }, e)));
    entries.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return { ok: true, channels: out, log: entries.slice(0, n), modes: MODES, labels: MODE_LABEL, defaults: DEFAULT_CAPS, cap_max: CAP_MAX, any_on: out.some((c) => c.mode !== 'off') };
  }

  /** a published / scheduled video of a channel in a mode: logged + Alfred's notice (yt-main.js calls this) */
  function onEpisodeEvent(type, ep) {
    if (!ep || !['published', 'scheduled', 'uploaded'].includes(type)) return;
    const s = settings(ep.channel_id);
    if (s.mode === 'off' && ep.approved_by !== 'alfred') return;
    const ch = store.getChannel(ep.channel_id);
    addLog(ep.channel_id, { action: type, title: type === 'published' ? '📢 Published' : type === 'scheduled' ? '🕒 Uploaded and scheduled' : '⬆ Uploaded (private)', mode: s.mode, outcome: 'done', episode_id: ep.id, message: `${clip((ep.meta && ep.meta.title) || ep.topic || ep.id, 120)}${ep.youtube && ep.youtube.url ? ` — ${ep.youtube.url}` : ''}`, undo: ep.youtube && ep.youtube.video_id ? { kind: 'approve', can: true, label: '🔒 Set private' } : { kind: 'none', can: false } });
    if (s.notify_published) notify('autopilot', `ap-${type}:${ep.id}`, `🤖 ${MODE_LABEL[s.mode] || 'Autopilot'} on “${ch ? ch.name : ''}”: “${clip((ep.meta && ep.meta.title) || ep.topic || '', 120)}” was ${type === 'published' ? 'published' : type === 'scheduled' ? 'uploaded and scheduled' : 'uploaded'}${ep.youtube && ep.youtube.url ? ` — ${ep.youtube.url}` : ''}.`);
  }

  // ---------------- IPC
  const safe = deps.safe;
  ipcMain.handle('yt:autopilot', safe((p) => view(p)));
  // the user's switch: the mode, the caps, the extra voter — never from Alfred (his calls carry event.alfred)
  ipcMain.handle('yt:autopilot-set', async (event, p0) => {
    const p = isObj(p0) ? p0 : {};
    if (event && event.alfred) return { ok: false, error: 'USER_ONLY', message: 'Only you can switch Autopilot / Round Table on or change its limits — in 📺 YouTube → 🤖 Autopilot.' };
    try {
      const cid = String(p.channel_id || '');
      if (!store.getChannel(cid)) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
      const prev = settings(cid);
      const next = normSettings({ mode: p.mode !== undefined ? p.mode : prev.mode, caps: p.caps, roundtable: p.roundtable, notify_published: p.notify_published !== undefined ? p.notify_published : prev.notify_published }, prev);
      if (next.mode !== prev.mode) { next.switched_at = new Date(now()).toISOString(); addLog(cid, { action: 'mode', title: `Mode: ${MODE_LABEL[next.mode]}`, mode: next.mode, outcome: 'switched', message: `Switched from ${MODE_LABEL[prev.mode]} to ${MODE_LABEL[next.mode]} by you.`, changes: [{ path: 'mode', before: MODE_LABEL[prev.mode], after: MODE_LABEL[next.mode] }] }); }
      next.day = today(cid).day;
      saveSettings(cid, next);
      broadcast({ channel_id: cid });
      return { ok: true, settings: next, message: next.mode === 'off' ? 'Off — Alfred asks first.' : `${MODE_LABEL[next.mode]} is on for this channel.` };
    } catch (_) { return { ok: false, error: 'ERROR', message: 'Something went wrong on my side.' }; }
  });
  ipcMain.handle('yt:autopilot-stop', safe((p) => stop(Object.assign({}, p, { by: p.by === 'alfred' ? '🎩 Alfred' : p.by === 'phone' ? 'the phone' : 'you' }))));
  ipcMain.handle('yt:autopilot-undo', safe((p) => undo(p)));
  ipcMain.handle('yt:autopilot-gate', safe((p) => Object.assign({ ok: true }, gate(String(p.action || ''), p.args))));
  ipcMain.handle('yt:autopilot-run', safe((p) => run(p)));

  return { gate, run, undo, stop, view, settings, onEpisodeEvent, guard, roundtable: rt, POLICY };
}

module.exports = { installAutopilot, normSettings, guard, diff, POLICY, MODES, MODE_LABEL, DEFAULT_CAPS };
