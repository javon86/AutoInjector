'use strict';
/*
 * yt-insight.js — 📈 Insight for the 📺 YouTube tab: the five "know your channel" features in one place.
 *
 *   1  Learn from your numbers   YouTube Analytics → lessons (yt-learn.js) fed into the next scripts / hooks /
 *                                lengths / titles / topic ideas; 🎩 Alfred explains them (yt.insight)
 *   2  Thumbnail & title A/B     yt-abtest.js — an honest proxy (views per hour in alternating windows)
 *   3  Topic research            yt-research.js — before the script is written (AI panes that browse and/or a
 *                                quota-capped YouTube search)
 *   16 Live trend radar          yt-research.js — timely ideas; 🎩 Alfred proposes one, makes it only on a yes
 *   8  Channel health dashboard  dashboard() → `yt:dashboard` (the tab and the phone app read the same JSON)
 *
 * Per-channel settings: channel.insight (yt-insight-settings.js). Files per channel: <channel>/insight/stats.json
 * (the numbers + lessons), trends.json; one search cache for all: <youtube>/insight-cache.json.
 * The pipeline asks context(kind, episode, channel) before it writes an idea list, a script or the metadata.
 *
 * IPC (register): yt:insight · yt:insight-refresh · yt:insight-settings · yt:abtest · yt:research · yt:trends ·
 * yt:trends-scan · yt:trend-use · yt:dashboard — all { ok, … } / { ok:false, error, message }. See YOUTUBE.md.
 * Logs: ids, counts, codes only.
 */
const fs = require('fs');
const path = require('path');
const storeLib = require('./yt-store');
const { normInsight } = require('./yt-insight-settings');
const { createYtAnalytics } = require('./yt-analytics');
const learn = require('./yt-learn');
const { createAbRunner, HONEST_NOTE } = require('./yt-abtest');
const { createYtResearch } = require('./yt-research');

const HOUR = 3600000, DAY = 86400000;
const LIVE = ['published', 'scheduled'];
function fail(code, message, extra) { return Object.assign({ ok: false, code, error: code, message }, extra || {}); }
const ymd = (t) => new Date(t).toISOString().slice(0, 10);
const r1 = (x) => Math.round(Number(x || 0) * 10) / 10;

/**
 * deps: { store, pipeline, ai, client: () => yt-upload client | null, log, notify(kind, key, text), broadcast(ch, p),
 *         isIdle(minutes), scheduler?, now, tickMs }
 */
function createYtInsight(deps) {
  const { store } = deps;
  const log = deps.log || (() => {});
  const now = deps.now || Date.now;
  const notify = deps.notify || (() => {});
  const broadcast = (p) => { try { if (deps.broadcast) deps.broadcast('yt', Object.assign({ type: 'insight' }, p)); } catch (_) {} };
  const client = () => { try { return typeof deps.client === 'function' ? deps.client() : deps.client || null; } catch (_) { return null; } };
  const analytics = createYtAnalytics({ client, cacheFile: path.join(store.root, 'insight-cache.json'), now, log });
  const ab = createAbRunner({ store, analytics, ai: deps.ai, log, notify, now });
  const rs = createYtResearch({ store, analytics, ai: deps.ai, log, notify, now });
  const settingsOf = (ch) => normInsight(null, ch && ch.insight);
  const statsFile = (cid) => path.join(store.channelDir(cid), 'insight', 'stats.json');
  const readStats = (cid) => storeLib.readJson(statsFile(cid));
  let account = null; // the connected YouTube channel's own numbers (one Google account for every tab channel)
  const acctFile = () => path.join(store.root, 'insight-account.json');
  function readAccount() { if (!account) account = storeLib.readJson(acctFile()); return account; }

  // ------------------------------------------------------------------ 1: the numbers → lessons
  /** Fetch the numbers of one channel (or every channel) and work out the lessons again. */
  async function refresh(channelId) {
    const bad = analytics.ready();
    if (bad) return bad;
    const chans = channelId ? [store.getChannel(String(channelId))].filter(Boolean) : store.listChannels();
    if (!chans.length) return fail('NO_CHANNEL', channelId ? 'That channel was not found.' : 'There are no channels yet.');
    const t = now();
    const errors = [];
    // the whole YouTube channel (MINE): subscribers + the last 28 days
    const acct = { fetched_at: new Date(t).toISOString() };
    const ci = await analytics.channelInfo();
    if (ci.ok) acct.channel = ci.channel; else errors.push(ci);
    const days = Math.max(...chans.map((c) => settingsOf(c).dashboard.days));
    const cr = await analytics.channelReport({ start: ymd(t - days * DAY), end: ymd(t) });
    if (cr.ok) { acct.totals = cr.totals; acct.by_day = cr.by_day; acct.days = days; } else errors.push(cr);
    if (ci.ok || cr.ok) { account = Object.assign({}, readAccount() || {}, acct); storeLib.writeJson(acctFile(), account); }
    const out = [];
    for (const ch of chans) {
      const eps = store.listEpisodes({ channel_id: ch.id }).filter((e) => e.youtube && e.youtube.video_id);
      const ids = eps.map((e) => e.youtube.video_id);
      const prev = readStats(ch.id) || {};
      const stats = { fetched_at: new Date(t).toISOString(), days: settingsOf(ch).dashboard.days, videos: {}, errors: [] };
      if (ids.length) {
        const info = await analytics.videosInfo(ids);
        if (!info.ok) stats.errors.push({ code: info.code, message: info.message });
        const life = await analytics.videoReport(ids);
        if (!life.ok) stats.errors.push({ code: life.code, message: life.message });
        const recent = life.ok ? await analytics.videoReport(ids, { start: ymd(t - stats.days * DAY), end: ymd(t) }) : null;
        for (const e of eps) {
          const vid = e.youtube.video_id;
          const i = (info.ok && info.videos[vid]) || {};
          const l = (life.ok && life.videos[vid]) || {};
          const rc = (recent && recent.ok && recent.videos[vid]) || null;
          const old = (prev.videos && prev.videos[vid]) || {};
          stats.videos[vid] = { episode_id: e.id, title: (e.meta && e.meta.title) || i.title || '', published_at: i.published_at || old.published_at || e.publish_at || (e.youtube && e.youtube.uploaded_at) || null, seconds: i.seconds || (e.files && e.files.video_seconds) || null,
            views: life.ok ? (l.views || 0) : (i.views != null ? i.views : old.views || 0), public_views: i.views != null ? i.views : null, likes: l.likes != null ? l.likes : i.likes || 0, comments: l.comments != null ? l.comments : i.comments || 0,
            minutes: l.minutes || 0, avg_sec: l.avg_sec || 0, avg_pct: l.avg_pct || 0, shares: l.shares || 0, subs: l.subs || 0,
            recent: rc ? { views: rc.views, minutes: rc.minutes, avg_pct: rc.avg_pct, subs: rc.subs } : old.recent || null, retention: old.retention || null, retention_at: old.retention_at || null, missing: info.ok && !info.videos[vid] };
        }
        // retention curves: the 25 newest videos, each read again at most once a day
        if (life.ok) {
          const order = eps.slice().sort((a, b) => String((b.youtube && b.youtube.uploaded_at) || '').localeCompare(String((a.youtube && a.youtube.uploaded_at) || ''))).slice(0, 25);
          for (const e of order) {
            const s = stats.videos[e.youtube.video_id];
            if (!s || !s.views || (s.retention_at && t - Date.parse(s.retention_at) < DAY)) continue;
            const rr = await analytics.retention(e.youtube.video_id);
            if (rr.ok) { if (rr.curve.length) s.retention = rr.curve; s.retention_at = new Date(t).toISOString(); } // (none yet for a little-watched video)
            else if (!rr.ok) { stats.errors.push({ code: rr.code, message: rr.message }); break; }
          }
        }
      }
      const rows = eps.map((e) => ({ episode: e, stat: stats.videos[e.youtube.video_id] || {} }));
      stats.lessons = learn.computeLessons(ch, rows, t);
      stats.errors = stats.errors.filter((x, i, a) => a.findIndex((y) => y.code === x.code) === i).slice(0, 5);
      storeLib.writeJson(statsFile(ch.id), stats);
      // "use the suggested length by itself" (off by default): within ±40 % of the current length, Shorts ≤ 60 s
      const set = settingsOf(ch);
      const sug = stats.lessons.suggested_seconds;
      if (set.learn.auto_length && sug && Math.abs(sug - ch.target_seconds) >= 3 && sug >= ch.target_seconds * 0.6 && sug <= ch.target_seconds * 1.4) {
        store.saveChannel({ id: ch.id, target_seconds: sug });
        notify('insight', `yt:length:${ch.id}`, `📈 ${ch.name}: the next scripts aim for ${sug} s (was ${ch.target_seconds} s) — the best-kept videos are about that long.`);
      }
      log('yt-insight', { channel: ch.id, step: 'refresh', videos: ids.length, lessons: stats.lessons.lessons.length, errors: stats.errors.length });
      out.push({ channel_id: ch.id, videos: ids.length, lessons: stats.lessons.lessons.length, enough: stats.lessons.enough, errors: stats.errors });
    }
    broadcast({ what: 'refresh' });
    const errs = errors.concat(...out.map((o) => o.errors));
    const blocking = errs.find((e) => ['RECONNECT_SCOPE', 'ANALYTICS_API_OFF', 'RECONNECT', 'NOT_CONNECTED'].includes(e.code));
    return { ok: !blocking, channels: out, account: readAccount(), error: blocking ? blocking.code : undefined, message: blocking ? blocking.message : `Got the latest numbers for ${out.length} channel${out.length === 1 ? '' : 's'} (${out.reduce((n, o) => n + o.videos, 0)} videos). YouTube's numbers are 2–3 days behind.` };
  }

  /** What 📈 Insight knows about a channel (no network). */
  function insight(channelId) {
    const ch = store.getChannel(String(channelId || '')) || (store.listChannels().length === 1 ? store.listChannels()[0] : null);
    if (!ch) return fail('NO_CHANNEL', store.listChannels().length ? 'Which channel? (channel_id)' : 'Make a channel first (📺 YouTube → Channels).');
    const st = readStats(ch.id);
    const c = client();
    const needsScope = !!(c && typeof c.isConnected === 'function' && c.isConnected() && typeof c.hasScope === 'function' && !c.hasScope('yt-analytics.readonly'));
    const eps = store.listEpisodes({ channel_id: ch.id });
    return {
      ok: true, channel: { id: ch.id, name: ch.name, format: ch.format, target_seconds: ch.target_seconds }, settings: settingsOf(ch),
      connected: !!(c && typeof c.isConnected === 'function' && c.isConnected()), needs_reconnect: needsScope,
      fetched_at: st ? st.fetched_at : null, errors: st ? st.errors : [],
      lessons: st && st.lessons ? st.lessons : { enough: false, n: 0, lessons: [], note: 'No numbers yet — press ↻ Get the latest numbers (YouTube connected).' },
      videos: st ? Object.entries(st.videos || {}).map(([vid, v]) => ({ video_id: vid, episode_id: v.episode_id, title: v.title, published_at: v.published_at, seconds: v.seconds, views: v.views, avg_pct: r1(v.avg_pct), avg_sec: r1(v.avg_sec), likes: v.likes, subs: v.subs, retention: !!v.retention })).sort((a, b) => String(b.published_at).localeCompare(String(a.published_at))) : [],
      ab: { note: HONEST_NOTE, tests: ab.list(ch.id), candidates: eps.filter((e) => e.youtube && e.youtube.video_id && LIVE.includes(e.state) && !(e.ab && ['waiting', 'running'].includes(e.ab.status))).map((e) => ({ id: e.id, title: (e.meta && e.meta.title) || e.topic, thumbnails: ((e.files && e.files.thumbnails) || []).length, private_only: !!e.youtube.private_only })) },
      research: eps.filter((e) => e.research).slice(-10).reverse().map((e) => ({ id: e.id, topic: e.topic, state: e.state, research: e.research })),
      trends: rs.trends(ch.id),
    };
  }

  /** Save a channel's insight settings (partial ok). */
  function saveSettings(channelId, patch) {
    const ch = store.getChannel(String(channelId || ''));
    if (!ch) return fail('NO_CHANNEL', 'That channel was not found.');
    const r = store.saveChannel({ id: ch.id, insight: normInsight(patch, ch.insight) });
    if (!r.ok) return r;
    broadcast({ what: 'settings', channel_id: ch.id });
    return { ok: true, settings: r.channel.insight, message: 'Saved.' };
  }

  // ------------------------------------------------------------------ the pipeline asks this before it writes
  /** kind: 'ideas' | 'script' | 'metadata' → [text blocks for the AI prompt]. Never throws (except a stop). */
  async function context(kind, ep, ch, o = {}) {
    const set = settingsOf(ch);
    const out = [];
    if (set.learn.enabled && set.learn.feed_scripts) {
      const st = readStats(ch.id);
      const lines = st && st.lessons ? learn.promptLines(st.lessons.lessons, kind) : [];
      if (lines.length) out.push(`What this channel's own YouTube numbers say (follow it):\n- ${lines.join('\n- ')}`);
    }
    if (kind === 'script' && set.research.enabled && ep && ep.topic) {
      let r = ep.research && ep.research.topic === ep.topic ? ep.research : null;
      if (!r) {
        if (typeof o.progress === 'function') o.progress('researching the topic');
        const res = await rs.research(ep.id, { signal: o.signal, force: true });
        if (res.code === 'CANCELLED') throw Object.assign(new Error('Stopped.'), { code: 'CANCELLED' });
        r = res.research || null;
      }
      out.push(...rs.researchLines(r));
    }
    return out;
  }

  // ------------------------------------------------------------------ 8: the dashboard (the tab + the phone app)
  /**
   * → { ok, at, connected, needs_reconnect, account: { title, subscribers, views, videos, last: { days, views, … },
   *     by_day: [{ day, views }] } | null, quota, channels: [ … see YOUTUBE.md ], alerts }
   * No network unless refresh: true.
   */
  async function dashboard(p = {}) {
    let refreshed = null;
    if (p.refresh) refreshed = await refresh(p.channel_id);
    const c = client();
    const connected = !!(c && typeof c.isConnected === 'function' && c.isConnected());
    let quota = null;
    try { if (c && typeof c.quota === 'function') { const q = c.quota(); quota = { used: q.used, limit: q.limit, left: q.left, uploads_left: q.uploadsLeft, resets_at: q.resetsAt }; } } catch (_) {}
    const acct = readAccount();
    const t = now();
    const all = store.listEpisodes();
    const chans = store.listChannels().filter((ch) => !p.channel_id || ch.id === p.channel_id);
    let calendar = [];
    try { if (deps.scheduler && typeof deps.scheduler.calendar === 'function') calendar = deps.scheduler.calendar({ from: new Date(t).toISOString(), days: 14 }) || []; } catch (_) {}
    const channels = chans.map((ch) => {
      const set = settingsOf(ch);
      const eps = all.filter((e) => e.channel_id === ch.id);
      const counts = {}; for (const e of eps) counts[e.state] = (counts[e.state] || 0) + 1;
      const st = readStats(ch.id) || {};
      const vids = Object.entries(st.videos || {}).map(([vid, v]) => Object.assign({ video_id: vid }, v));
      const recent = vids.filter((v) => v.recent);
      const lastN = recent.length ? { days: st.days || set.dashboard.days, views: recent.reduce((n, v) => n + (v.recent.views || 0), 0), watch_minutes: Math.round(recent.reduce((n, v) => n + (v.recent.minutes || 0), 0)), subs_gained: recent.reduce((n, v) => n + (v.recent.subs || 0), 0), avg_view_pct: r1(recent.reduce((n, v) => n + (v.recent.avg_pct || 0) * (v.recent.views || 0), 0) / Math.max(1, recent.reduce((n, v) => n + (v.recent.views || 0), 0))) } : null;
      const published = eps.filter((e) => e.youtube && e.youtube.video_id).sort((a, b) => String((b.youtube && b.youtube.uploaded_at) || '').localeCompare(String((a.youtube && a.youtube.uploaded_at) || '')));
      const last = published[0];
      const slots = calendar.filter((s) => s.channel_id === ch.id);
      const nextSlot = slots.find((s) => Date.parse(s.at) > t) || null;
      const weekSlots = slots.filter((s) => Date.parse(s.at) - t <= 7 * DAY && Date.parse(s.at) > t);
      const filled = weekSlots.filter((s) => s.episode_id).length;
      const lessons = (st.lessons && st.lessons.lessons) || [];
      const radar = rs.trends(ch.id);
      const tests = ab.list(ch.id);
      const alerts = [];
      const add = (level, code, text) => alerts.push({ level, code, text });
      if ((counts.failed || 0) > 0) add('act', 'FAILED', `${counts.failed} episode${counts.failed === 1 ? '' : 's'} failed — open 📋 Episodes.`);
      if ((counts.review || 0) > 0) add('watch', 'REVIEW', `${counts.review} episode${counts.review === 1 ? ' is' : 's are'} waiting for your check.`);
      if (ch.active && weekSlots.length && filled < weekSlots.length) add('watch', 'EMPTY_SLOTS', `${weekSlots.length - filled} of the next ${weekSlots.length} slots this week have no episode yet.`);
      if (nextSlot && !nextSlot.episode_id && Date.parse(nextSlot.at) - t < DAY) add('act', 'NEXT_SLOT_EMPTY', `The next slot (${new Date(nextSlot.at).toLocaleString()}) has no episode.`);
      if (!connected) add('watch', 'NOT_CONNECTED', 'YouTube isn\'t connected — finished videos are saved for a manual upload.');
      if (published.some((e) => e.youtube.private_only)) add('watch', 'PRIVATE_ONLY', 'Some uploads are private until Google verifies your app — make them public in YouTube Studio.');
      for (const e of (st.errors || []).slice(0, 2)) add('watch', e.code, e.message);
      if (st.fetched_at && t - Date.parse(st.fetched_at) > 3 * DAY) add('watch', 'STALE_NUMBERS', 'The numbers are more than 3 days old — press ↻ Get the latest numbers.');
      if (ch.active && last && t - Date.parse(last.youtube.uploaded_at || last.updated_at) > 14 * DAY) add('watch', 'QUIET', 'Nothing was uploaded for two weeks.');
      const health = alerts.some((a) => a.level === 'act') ? 'act' : alerts.some((a) => a.level === 'watch') ? 'watch' : 'good';
      return {
        id: ch.id, name: ch.name, format: ch.format, active: ch.active !== false, cadence_text: (() => { try { return require('./yt-scheduler').cadenceText(ch); } catch (_) { return ''; } })(),
        health, alerts, counts, review: counts.review || 0, failed: counts.failed || 0,
        next_slot: nextSlot ? { at: nextSlot.at, episode_id: nextSlot.episode_id || null, state: nextSlot.state || null, title: nextSlot.title || null } : null,
        week: { slots: weekSlots.length, filled },
        last_published: last ? { id: last.id, title: (last.meta && last.meta.title) || last.topic || '', at: last.youtube.uploaded_at || null, url: last.youtube.url || null, private_only: !!last.youtube.private_only } : null,
        numbers: { fetched_at: st.fetched_at || null, videos: vids.length, views_total: vids.reduce((n, v) => n + (v.views || 0), 0), last: lastN },
        top_videos: vids.slice().sort((a, b) => ((b.recent && b.recent.views) || b.views || 0) - ((a.recent && a.recent.views) || a.views || 0)).slice(0, 5).map((v) => ({ episode_id: v.episode_id, video_id: v.video_id, title: v.title, views: v.views, recent_views: v.recent ? v.recent.views : null, avg_view_pct: r1(v.avg_pct), url: `https://youtu.be/${v.video_id}` })),
        lessons: lessons.slice(0, 4).map((l) => ({ key: l.key, text: l.text })), lessons_note: st.lessons && !st.lessons.enough ? st.lessons.note : null, suggested_seconds: st.lessons ? st.lessons.suggested_seconds : null,
        ab: { running: tests.filter((x) => ['waiting', 'running'].includes(x.ab.status)).length, done: tests.filter((x) => x.ab.status === 'done').length, last: tests.filter((x) => x.ab.result).slice(-1).map((x) => ({ id: x.id, title: x.title, text: x.ab.result.text }))[0] || null },
        trends: { scanned_at: radar.scanned_at || null, new: radar.items.filter((x) => x.status === 'new').length, top: radar.items.filter((x) => x.status === 'new').slice(0, 3).map((x) => ({ key: x.key, topic: x.topic, why: x.why, until: x.until })) },
        settings: set,
      };
    });
    const alerts = channels.flatMap((ch) => ch.alerts.map((a) => Object.assign({ channel_id: ch.id, channel: ch.name }, a)));
    return {
      ok: true, at: new Date(t).toISOString(), version: 1, connected, needs_reconnect: !!(connected && typeof c.hasScope === 'function' && !c.hasScope('yt-analytics.readonly')),
      account: acct ? { title: acct.channel ? acct.channel.title : null, subscribers: acct.channel ? acct.channel.subscribers : null, views: acct.channel ? acct.channel.views : null, videos: acct.channel ? acct.channel.videos : null, last: acct.totals ? Object.assign({ days: acct.days }, acct.totals) : null, by_day: acct.by_day || [], fetched_at: acct.fetched_at } : null,
      quota, channels, alerts, health: alerts.some((a) => a.level === 'act') ? 'act' : alerts.length ? 'watch' : 'good',
      note: 'YouTube Analytics numbers arrive 2–3 days late. Click-through rate and impressions are not available to apps.',
      refreshed: refreshed ? { ok: refreshed.ok, message: refreshed.message } : undefined,
    };
  }

  // ------------------------------------------------------------------ 16: make / dismiss a timely idea
  function useTrend(p) {
    const ch = store.getChannel(String(p.channel_id || ''));
    if (!ch) return fail('NO_CHANNEL', 'That channel was not found.');
    const it = rs.trends(ch.id).items.find((x) => x.key === p.key);
    if (!it) return fail('NO_IDEA', 'That idea is not on the radar any more.');
    if (p.action === 'dismiss') { rs.mark(ch.id, it.key, { status: 'dismissed' }); broadcast({ what: 'trends', channel_id: ch.id }); return { ok: true, message: 'Dismissed.' }; }
    if (it.status === 'made' && it.episode_id) return { ok: true, episode_id: it.episode_id, message: 'That idea is already being made.' };
    if (store.isDuplicateTopic(ch.id, it.topic)) return fail('REPEAT', 'This channel already has an episode on that topic.');
    const r = store.createEpisode(ch.id, { topic: String(p.topic || it.topic).slice(0, 200), publish_at: p.publish_at, origin: 'trend' });
    if (!r.ok) return r;
    rs.mark(ch.id, it.key, { status: 'made', episode_id: r.episode.id });
    if (deps.pipeline && typeof deps.pipeline.run === 'function') Promise.resolve(deps.pipeline.run(r.episode.id, { until: 'review', note: it.why ? `Why now: ${it.why}` : undefined })).catch(() => {});
    log('yt-trends', { channel: ch.id, step: 'made', id: r.episode.id });
    broadcast({ what: 'trends', channel_id: ch.id });
    return { ok: true, started: true, episode_id: r.episode.id, message: 'Started — it shows up in 📺 YouTube → Review when it is ready (no publish time: it goes up when you approve it, while it is still timely).' };
  }

  // ------------------------------------------------------------------ the timer (inside the app, Alfred need not be on)
  let timer = null, ticking = false;
  async function tick() {
    if (ticking) return null;
    ticking = true;
    const done = { refreshed: 0, ab: 0, scanned: 0 };
    try {
      const c = client();
      const connected = !!(c && typeof c.isConnected === 'function' && c.isConnected());
      if (connected) try { done.ab = await ab.tick(); } catch (_) { log('yt-insight', { step: 'ab-tick', outcome: 'error', severity: 'warn' }); }
      const busy = deps.pipeline && typeof deps.pipeline.isBusy === 'function' && deps.pipeline.isBusy();
      const idle = typeof deps.isIdle === 'function' ? deps.isIdle(10) : true;
      for (const ch of store.listChannels().filter((x) => x.active !== false)) {
        const set = settingsOf(ch);
        const st = readStats(ch.id);
        if (connected && set.learn.enabled && (!st || now() - Date.parse(st.fetched_at || 0) >= set.learn.refresh_hours * HOUR) && store.listEpisodes({ channel_id: ch.id }).some((e) => e.youtube && e.youtube.video_id)) {
          try { const r = await refresh(ch.id); if (r.ok) done.refreshed++; } catch (_) {}
        }
        if (set.trends.enabled && idle && !busy) {
          const tr = rs.trends(ch.id);
          if (!tr.scanned_at || now() - Date.parse(tr.scanned_at) >= set.trends.every_hours * HOUR) {
            try { const r = await rs.scan(ch.id); if (r.ok) { done.scanned++; broadcast({ what: 'trends', channel_id: ch.id }); } } catch (_) {}
          }
        }
      }
    } finally { ticking = false; }
    return done;
  }
  function start(ms) {
    if (timer) return;
    timer = setInterval(() => { tick().catch(() => {}); }, ms || deps.tickMs || 10 * 60000);
    if (timer.unref) timer.unref();
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  // ------------------------------------------------------------------ IPC
  function register(ipcMain) {
    const safe = (fn) => async (_e, p) => {
      try { return await fn(p && typeof p === 'object' ? p : {}); }
      catch (e) { log('yt-insight', { step: 'ipc', outcome: 'error', code: String((e && e.code) || 'ERROR').slice(0, 40), severity: 'warn' }); return { ok: false, error: 'ERROR', message: 'Something went wrong on my side.' }; }
    };
    const epId = (p) => p.id || p.episode_id;
    ipcMain.handle('yt:insight', safe((p) => insight(p.channel_id)));
    ipcMain.handle('yt:insight-refresh', safe((p) => refresh(p.channel_id)));
    ipcMain.handle('yt:insight-settings', safe((p) => saveSettings(p.channel_id, p.settings || {})));
    ipcMain.handle('yt:abtest', safe(async (p) => {
      const action = p.action || 'start';
      if (action === 'list') return { ok: true, note: HONEST_NOTE, tests: ab.list(p.channel_id) };
      if (!epId(p)) return fail('NO_EPISODE', 'Which episode? (id)');
      if (action === 'stop') { const r = await ab.stop(epId(p)); broadcast({ what: 'ab', id: epId(p) }); return r; }
      if (action !== 'start') return fail('BAD_ACTION', 'Actions: start, stop, list.');
      const r = await ab.start(epId(p), { kind: p.kind, title_b: p.title_b, thumbnail_b: p.thumbnail_b, window_hours: p.window_hours, by: p.by === 'alfred' ? 'alfred' : 'you' });
      broadcast({ what: 'ab', id: epId(p) });
      return Object.assign({ note: HONEST_NOTE }, r);
    }));
    ipcMain.handle('yt:research', safe(async (p) => {
      if (!epId(p)) return fail('NO_EPISODE', 'Which episode? (id)');
      const r = await rs.research(epId(p), { source: p.source, force: p.force !== false });
      broadcast({ what: 'research', id: epId(p) });
      return r;
    }));
    ipcMain.handle('yt:trends', safe((p) => {
      const ch = store.getChannel(String(p.channel_id || '')) || (store.listChannels().length === 1 ? store.listChannels()[0] : null);
      if (!ch) return fail('NO_CHANNEL', 'Which channel? (channel_id)');
      return Object.assign({ ok: true, channel_id: ch.id }, rs.trends(ch.id));
    }));
    ipcMain.handle('yt:trends-scan', safe(async (p) => {
      const ch = store.getChannel(String(p.channel_id || '')) || (store.listChannels().length === 1 ? store.listChannels()[0] : null);
      if (!ch) return fail('NO_CHANNEL', 'Which channel? (channel_id)');
      const r = await rs.scan(ch.id, { source: p.source, propose: p.propose === true });
      broadcast({ what: 'trends', channel_id: ch.id });
      return r;
    }));
    ipcMain.handle('yt:trend-use', safe((p) => useTrend(p)));
    ipcMain.handle('yt:dashboard', safe((p) => dashboard(p)));
  }

  return { refresh, insight, saveSettings, context, dashboard, useTrend, tick, start, stop, register, ab, research: rs, analytics };
}

module.exports = { createYtInsight };
