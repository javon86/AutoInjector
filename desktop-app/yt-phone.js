'use strict';
/*
 * yt-phone.js — 📺 YouTube feature 19: the channel from the phone app (the PC side; the phone's own screen is
 * phone-yt.js, the server routes are in phone-server.js, the wiring in phone-main.js).
 *
 *   • the review queue with a video preview (the video and thumbnail are streamed from the PC by short-lived signed
 *     links — a <video> tag cannot send the pairing key — with HTTP ranges so phones can seek);
 *   • ✔ approve / 🔁 remake a part / 🕒 reschedule / ✖ drop — the very same yt:* handlers as the 📺 tab;
 *   • the dashboard: agent insight's `yt:dashboard` (JSON) when this build has it, else a plain one from the episodes
 *     (episodes due this week, waiting for you, failed) and today's YouTube quota;
 *   • a notification when an episode is ready (or an upload failed): the phone's 🔔 Alerts, and a real push
 *     (phone-push.js) to phones that turned it on — per channel (📺 → 💬 Comments & phone → "Tell my phone").
 *
 * Everything goes through `call(channel, payload)` (the yt:* IPC handlers), so it does exactly what the tab does.
 * Logs: ids, actions, codes — never a title or a script.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ACTIONS = ['approve', 'remake', 'reschedule', 'drop']; // (+ autopilot_stop / autopilot_undo, handled first)
const PARTS = ['script', 'voice', 'visuals', 'video', 'thumbnail', 'metadata'];
const LINK_MS = 6 * 3600 * 1000; // a media link lives 6 hours (the queue is re-read long before)
const TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function sign(key, id, kind, exp) { return crypto.createHmac('sha256', `yt-media:${key}`).update(`${id}|${kind}|${exp}`).digest('hex').slice(0, 32); }
function sameHex(a, b) { const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || '')); return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y); }

function createYtPhone(deps) {
  const d = deps || {};
  const log = d.log || (() => {});
  const now = d.now || (() => Date.now());
  const has = (ch) => { try { return !!(d.has && d.has(ch)); } catch (_) { return false; } };
  async function call(ch, payload) {
    if (!has(ch)) return { ok: false, error: 'NO_YOUTUBE', words: 'YouTube isn\'t set up on this PC.' };
    try { const r = await d.call(ch, payload || {}); return r && typeof r === 'object' ? r : { ok: false, error: 'NO_ANSWER' }; } catch (_) { return { ok: false, error: 'PC_ERROR', words: 'The PC hit a problem doing that.' }; }
  }
  const words = (r, dflt) => clip((r && (r.words || r.message)) || dflt, 300);

  function mediaUrl(id, kind) {
    const exp = now() + LINK_MS;
    return `/ytmedia/${encodeURIComponent(id)}/${kind}?e=${exp}&s=${sign(d.key(), id, kind, exp)}`;
  }
  function card(ep, channels) {
    const m = ep.meta || {};
    const files = ep.files || {};
    return {
      id: ep.id, channel: clip((channels[ep.channel_id] || {}).name || '', 80), channel_id: ep.channel_id, state: ep.state,
      title: clip(m.title || ep.title || ep.topic || '', 140), publish_at: ep.publish_at || null,
      thumb: files.thumbnail ? mediaUrl(ep.id, 'thumb') : null, video: files.video ? mediaUrl(ep.id, 'video') : null,
      seconds: files.video_seconds || null,
    };
  }
  async function channelMap() {
    const r = await call('yt:channels', {});
    const out = {};
    for (const c of (r && r.ok && r.channels) || []) out[c.id] = c;
    return out;
  }
  async function phoneSettings(cid) {
    if (!has('yt:engage-settings')) return { show: true, notify_ready: true, notify_failed: true };
    const r = await call('yt:engage-settings', { channel_id: cid });
    return (r && r.ok && r.settings && r.settings.phone) || { show: true, notify_ready: true, notify_failed: true };
  }

  /** 📈 insight's `yt:dashboard` (version 1, see YOUTUBE.md) → the phone's shape: tiles (`cards`) first, then short
   *  lists — the phone draws any JSON, this only picks what fits a small screen. */
  function fromInsight(d) {
    const num = (x) => (typeof x === 'number' && isFinite(x) ? Math.round(x * 10) / 10 : null);
    const tone = { act: 'bad', watch: 'warn' };
    const a = d.account || null;
    const last = (a && a.last) || {};
    const cards = [{ label: 'Health', value: { good: '👍 good', watch: '👀 watch', act: '⚠ act' }[d.health] || '—', note: d.note ? clip(d.note, 120) : null, tone: tone[d.health] || '' }];
    if (a) {
      if (num(a.subscribers) != null) cards.push({ label: 'Subscribers', value: num(a.subscribers) });
      if (num(last.views) != null) cards.push({ label: `Views (${num(last.days) || 28} days)`, value: num(last.views) });
      if (num(last.watch_minutes) != null) cards.push({ label: 'Watch minutes', value: num(last.watch_minutes) });
      if (num(last.avg_view_pct) != null) cards.push({ label: 'Watched on average', value: `${num(last.avg_view_pct)} %` });
      if (num(last.subs_gained) != null) cards.push({ label: 'New subscribers', value: num(last.subs_gained) });
    }
    const chs = Array.isArray(d.channels) ? d.channels : [];
    const sum = (fn) => chs.reduce((t, c) => t + (num(fn(c)) || 0), 0);
    cards.push({ label: 'waiting for you', value: sum((c) => c.review), tone: sum((c) => c.review) ? 'warn' : '' });
    cards.push({ label: 'failed', value: sum((c) => c.failed), tone: sum((c) => c.failed) ? 'bad' : '' });
    cards.push({ label: 'due this week', value: sum((c) => c.week && c.week.slots), note: `${sum((c) => c.week && c.week.filled)} made` });
    if (d.quota && num(d.quota.left) != null) cards.push({ label: 'YouTube units left today', value: num(d.quota.left), note: num(d.quota.uploads_left) != null ? `${num(d.quota.uploads_left)} uploads` : null });
    const chans = Array.isArray(d.channels) ? d.channels : [];
    const out = { ok: true, cards };
    if (d.needs_reconnect) out.reconnect = 'Press 🔗 Connect YouTube once more on the PC to allow the new permissions.';
    if (!d.connected) out.connection = 'YouTube isn\'t connected on the PC.';
    const alerts = (Array.isArray(d.alerts) ? d.alerts : []).slice(0, 6).map((x) => ({ text: clip(`${x.level === 'act' ? '⚠' : '👀'} ${x.channel ? `${x.channel}: ` : ''}${x.text || x.code || ''}`, 200) }));
    if (alerts.length) out.alerts = alerts;
    if (chans.length) out.channels = chans.slice(0, 6).map((c) => ({ name: clip(`${{ good: '👍', watch: '👀', act: '⚠' }[c.health] || ''} ${c.name || ''}`.trim(), 80), review: num(c.review) || 0, failed: num(c.failed) || 0 }));
    const top = [];
    for (const c of chans) for (const v of (Array.isArray(c.top_videos) ? c.top_videos : [])) top.push({ title: clip(v.title || '', 120), views: num(v.views) || 0 });
    if (top.length) out.top_videos = top.sort((x, y) => y.views - x.views).slice(0, 5);
    const lessons = [];
    for (const c of chans) for (const l of (Array.isArray(c.lessons) ? c.lessons : [])) if (l && l.text) lessons.push({ text: clip(l.text, 200) });
    if (lessons.length) out.lessons = lessons.slice(0, 5);
    return out;
  }

  /** The plain dashboard (when agent insight's yt:dashboard is not in this build). */
  async function basicDashboard(channels) {
    const [eps, st] = await Promise.all([call('yt:episodes', {}), call('yt:status', {})]);
    const list = (eps && eps.ok && eps.episodes) || [];
    const t = now();
    const week = t + 7 * 86400000;
    const due = list.filter((e) => e.publish_at && Date.parse(e.publish_at) >= t - 3600000 && Date.parse(e.publish_at) <= week && !['scheduled', 'published', 'dropped'].includes(e.state))
      .sort((a, b) => String(a.publish_at).localeCompare(String(b.publish_at)));
    const failed = list.filter((e) => e.state === 'failed');
    const up = (st && st.ok && st.upload) || {};
    const q = up.quota && up.quota.ok !== false ? up.quota : null;
    const row = (e, extra) => Object.assign({ id: e.id, title: clip(e.title || e.topic || '', 120), channel: clip((channels[e.channel_id] || {}).name || '', 80), state: e.state, publish_at: e.publish_at || null }, extra || {});
    return {
      source: 'basic',
      due: { count: due.length, next: due.slice(0, 6).map((e) => row(e)) },
      review: (st && st.ok && st.review) || list.filter((e) => e.state === 'review').length,
      failed: { count: failed.length, list: failed.slice(-5).map((e) => row(e, { error: clip(((e.errors || [])[e.errors.length - 1] || {}).message || '', 200) })) },
      scheduled: list.filter((e) => e.state === 'scheduled').length,
      quota: q ? { used: q.used || 0, limit: q.limit || 10000, left: q.left != null ? q.left : Math.max(0, (q.limit || 10000) - (q.used || 0)), resets: q.resetsAtLocal || '', uploadsLeft: q.uploadsLeft } : null,
      connected: !!up.connected, channel: up.channel && up.channel.title ? clip(up.channel.title, 80) : '',
    };
  }

  /** GET /api/yt — the review queue + the dashboard + push info. */
  async function view() {
    if (!has('yt:review')) return { ok: true, available: false, words: 'YouTube isn\'t set up on this PC.' };
    const channels = await channelMap();
    const r = await call('yt:review', {});
    const shown = {};
    for (const cid of Object.keys(channels)) shown[cid] = (await phoneSettings(cid)).show !== false;
    const queue = ((r && r.ok && r.queue) || []).filter((e) => shown[e.channel_id] !== false).map((e) => card(e, channels));
    let dashboard = null;
    if (has('yt:dashboard')) {
      const dr = await call('yt:dashboard', {});
      if (dr && dr.ok !== false) dashboard = { source: 'insight', data: dr && dr.version === 1 ? fromInsight(dr) : dr };
    }
    if (!dashboard) dashboard = await basicDashboard(channels);
    return {
      ok: true, available: true, queue, dashboard, autopilot: await autopilot(), channels: Object.values(channels).map((c) => ({ id: c.id, name: clip(c.name, 80) })),
      push: d.push ? { key: d.push.publicKey(), phones: d.push.count(), saved: d.push.saved() } : null,
    };
  }

  /** 🤖 Autopilot / 🗳 Round Table on the phone: which channels are on, and what Alfred did (yt-autopilot.js). */
  async function autopilot() {
    if (!has('yt:autopilot')) return null;
    const r = await call('yt:autopilot', { limit: 15 });
    if (!r || !r.ok) return null;
    return {
      any_on: !!r.any_on,
      channels: (r.channels || []).filter((c) => c.mode !== 'off').map((c) => ({ id: c.id, name: clip(c.name, 80), mode: clip(c.mode_label, 30) })),
      log: (r.log || []).map((e) => ({
        id: e.id, channel_id: e.channel_id, channel: clip(e.channel || '', 60), at: e.at, title: clip(e.title || e.action || '', 120), outcome: e.outcome,
        message: clip(e.message || '', 240), why: e.why ? clip(e.why, 200) : null, by: e.suggested_by ? clip(e.suggested_by, 60) : null,
        changes: (e.changes || []).slice(0, 5).map((x) => ({ path: clip(x.path, 60), before: clip(x.before, 80), after: clip(x.after, 80) })),
        votes: (e.votes || []).slice(0, 8).map((v) => clip(`${v.label || v.who}: ${v.vote || v.pick || 'no vote'}${v.reason ? ` — ${v.reason}` : ''}`, 160)),
        undo: e.undo && e.undo.can && !e.undone_at ? (e.undo.kind === 'approve' ? 'private' : 'undo') : null,
      })),
    };
  }

  /** GET /api/yt/episode/<id> — one episode for the phone's review screen. */
  async function episode(id) {
    const r = await call('yt:episodes', { id });
    if (!r || !r.ok || !r.episode) return { ok: false, error: 'NO_EPISODE', words: 'That episode was not found.' };
    const ep = r.episode;
    const channels = await channelMap();
    const m = ep.meta || {};
    const rv = (ep.script && ep.script.review) || {};
    const checks = ep.checks || { problems: [], warnings: [] };
    return {
      ok: true,
      episode: Object.assign(card(Object.assign({}, ep, { files: ep.files || {} }), channels), {
        description: clip(m.description || '', 5000), tags: (m.tags || []).slice(0, 30).map((t) => clip(t, 60)),
        madeForKids: m.madeForKids === true, synthetic: m.syntheticMedia !== false,
        problems: (checks.problems || []).map((p) => clip(p.message, 200)), warnings: (checks.warnings || []).map((p) => clip(p.message, 200)),
        facts: (rv.flagged_facts || []).slice(0, 10).map((f) => clip(f, 300)), reviewer: rv.by || null,
        scenes: ((ep.script && ep.script.scenes) || []).length, canAct: ep.state === 'review' && !ep.busy, busy: !!ep.busy,
      }),
      parts: PARTS,
    };
  }

  /** POST /api/yt/action { id, action, part?, note?, publish_at? } — the user's own decision, from the phone. */
  async function act(body) {
    const b = body && typeof body === 'object' ? body : {};
    const id = String(b.id || '');
    const action = String(b.action || '');
    // ⏹ stop the autopilot / ↩ undo one of its changes (the same handlers as the 📺 tab)
    if (action === 'autopilot_stop') { const r = await call('yt:autopilot-stop', { by: 'phone' }); log('phone-yt', { step: action, outcome: r && r.ok ? 'ok' : 'failed' }); return r && r.ok ? { ok: true, words: clip(r.message, 300) } : { ok: false, error: (r && r.error) || 'FAILED', words: words(r, 'It could not be stopped from here — use ⏹ in the 📺 tab.') }; }
    if (action === 'autopilot_undo') {
      if (b.confirm !== true) return { ok: false, error: 'CONFIRM_NEEDED', words: 'Please confirm.' };
      const r = await call('yt:autopilot-undo', { channel_id: String(b.channel_id || ''), entry_id: String(b.entry_id || ''), private: b.private === true });
      log('phone-yt', { step: action, outcome: r && r.ok ? 'ok' : String((r && r.error) || 'failed').slice(0, 40) });
      return r && r.ok ? { ok: true, words: clip(r.message || 'Undone.', 300) } : { ok: false, error: (r && r.error) || 'FAILED', words: words(r, 'That could not be undone.') };
    }
    if (!/^ep-[a-z0-9-]{4,60}$/.test(id)) return { ok: false, error: 'NO_EPISODE', words: 'Which episode?' };
    if (!ACTIONS.includes(action)) return { ok: false, error: 'BAD_ACTION', words: 'The phone can approve, remake, reschedule or drop.' };
    const cur = await call('yt:episodes', { id });
    if (!cur || !cur.ok || !cur.episode) return { ok: false, error: 'NO_EPISODE', words: 'That episode was not found.' };
    const st = cur.episode.state;
    if (action !== 'reschedule' && st !== 'review') return { ok: false, error: 'NOT_NOW', words: 'That episode isn\'t waiting for you any more — it may have moved on.' };
    if (action === 'reschedule' && !['review', 'approved'].includes(st)) return { ok: false, error: 'NOT_NOW', words: 'It is already on YouTube — change the time in YouTube Studio.' };
    let r;
    if (action === 'approve') {
      if (b.confirm !== true) return { ok: false, error: 'CONFIRM_NEEDED', words: 'Please confirm.' };
      r = await call('yt:approve', { id, by: 'you' });
    } else if (action === 'remake') {
      if (!PARTS.includes(b.part)) return { ok: false, error: 'BAD_PART', words: `Remake one of: ${PARTS.join(', ')}.` };
      r = await call('yt:remake', { id, part: b.part, note: b.note ? clip(String(b.note), 500) : undefined });
    } else if (action === 'reschedule') {
      const t = Date.parse(String(b.publish_at || ''));
      if (!Number.isFinite(t)) return { ok: false, error: 'BAD_TIME', words: 'Pick a date and time.' };
      if (t < now() + 15 * 60000) return { ok: false, error: 'BAD_TIME', words: 'Pick a time at least 15 minutes from now.' };
      r = await call('yt:episode-step', { id, step: 'edit', publish_at: new Date(t).toISOString() });
    } else {
      if (b.confirm !== true) return { ok: false, error: 'CONFIRM_NEEDED', words: 'Please confirm.' };
      r = await call('yt:episode-step', { id, step: 'drop' });
    }
    log('phone-yt', { step: action, id, outcome: r && r.ok ? 'ok' : String((r && r.error) || 'failed').slice(0, 40) });
    if (!r || r.ok === false) return { ok: false, error: (r && r.error) || 'FAILED', words: words(r, 'That did not work.') };
    const done = { approve: r.uploading ? 'Approved — uploading to YouTube now.' : 'Approved.', remake: 'Remaking — it comes back to the queue when it is ready.', reschedule: 'The publish time is changed.', drop: 'Dropped.' };
    return { ok: true, words: clip(r.message || done[action], 300) };
  }

  /** GET /ytmedia/<id>/<video|thumb>?e=&s= — the signed link (a <video> tag cannot send the pairing key). */
  async function media(req, res, pathname, query) {
    const m = /^\/ytmedia\/(ep-[a-z0-9-]{4,60})\/(video|thumb)$/.exec(pathname);
    const exp = Number(query.get('e'));
    const nope = (code) => { res.writeHead(code, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(); };
    if (!m || !Number.isFinite(exp) || exp < now() || exp > now() + LINK_MS + 60000 || !sameHex(query.get('s'), sign(d.key(), m[1], m[2], exp))) return nope(403);
    const r = await call('yt:episodes', { id: m[1] });
    const ep = r && r.ok && r.episode;
    const f = ep && ep.files ? (m[2] === 'video' ? ep.files.video : ep.files.thumbnail) : null;
    const rel = f && ep.dir ? path.relative(ep.dir, f) : '..';
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return nope(404); // only the episode's own files
    let st;
    try { st = fs.statSync(f); } catch (_) { st = null; }
    if (!st || !st.isFile()) return nope(404);
    const type = TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream';
    const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff' };
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
    let start = 0, end = st.size - 1, code = 200;
    if (range && (range[1] || range[2])) {
      if (range[1]) { start = Number(range[1]); end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1; } else { start = Math.max(0, st.size - Number(range[2])); }
      if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return undefined; }
      code = 206;
      base['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    }
    base['Content-Length'] = String(end - start + 1);
    res.writeHead(code, base);
    if (req.method === 'HEAD') { res.end(); return undefined; }
    const s = fs.createReadStream(f, { start, end });
    s.on('error', () => { try { res.destroy(); } catch (_) {} });
    s.pipe(res);
    return undefined;
  }

  /** A live event from the PC (main.js broadcast): an episode ready / an upload failed → 🔔 + a push. */
  async function onBroadcast(channel, payload) {
    if (channel !== 'yt-episode' || !payload || !payload.episode || !['review', 'failed'].includes(payload.type)) return null;
    const ep = payload.episode;
    const cid = ep.channel_id || (payload.channel && payload.channel.id);
    const s = await phoneSettings(cid);
    if (s.show === false) return null;
    const title = clip((ep.meta && ep.meta.title) || ep.title || ep.topic || 'An episode', 100);
    const chName = clip((payload.channel && payload.channel.name) || '', 60);
    const ready = payload.type === 'review';
    if (ready ? s.notify_ready === false : s.notify_failed === false) return null;
    const msg = ready
      ? { title: '📺 Ready for you to check', body: `“${title}”${chName ? ` · ${chName}` : ''} — watch it and approve, remake or drop it.`, tag: `yt-${ep.id}` }
      : { title: '📺 An upload failed', body: `“${title}”${chName ? ` · ${chName}` : ''}: ${clip(payload.error && payload.error.message, 160) || 'see the 📺 tab on the PC.'}`, tag: `yt-${ep.id}` };
    try { if (d.alert) d.alert({ key: `yt:${payload.type}:${ep.id}`, kind: 'youtube', title: msg.title, body: msg.body }); } catch (_) {}
    let pushed = null;
    if (d.push) { try { pushed = await d.push.send(Object.assign({ url: '/#yt' }, msg)); } catch (_) { pushed = { ok: false }; } }
    log('phone-yt', { step: 'notify', type: payload.type, id: ep.id, pushed: pushed ? pushed.sent : 0 });
    return { ok: true, pushed };
  }

  return { view, episode, act, media, onBroadcast, mediaUrl, basicDashboard, autopilot };
}

module.exports = { createYtPhone, sign, ACTIONS, PARTS };
