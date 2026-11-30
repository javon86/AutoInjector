'use strict';
/*
 * yt-analytics.js — 📈 Insight: the YouTube reads (and the two A/B writes) the insight features need, through the
 * connected yt-upload.js client (`client.request`, the user's own OAuth connection). Only real, documented calls:
 *
 *   YouTube Analytics API v2  reports.query  (scope yt-analytics.readonly; its own quota, not the 10 000 Data units)
 *     · per video: views, estimatedMinutesWatched, averageViewDuration, averageViewPercentage, likes, shares,
 *       comments, subscribersGained                                     (dimensions=video, filters=video==a,b,…)
 *     · audience retention: audienceWatchRatio by elapsedVideoTimeRatio (one video per call)
 *     · the channel: the same totals (+ subscribersLost), and views by day
 *     It does NOT give thumbnail impressions or click-through rate — the A/B test uses an honest proxy instead.
 *   YouTube Data API v3 (counted in the daily units by yt-upload.js)
 *     · videos.list (1) statistics / snippet · channels.list (1) · search.list (100!) · videos.list chart=mostPopular (1)
 *     · videos.update (50) for an A/B title switch (the whole snippet is sent back, so nothing else is lost)
 *   There is no API for YouTube Studio's own "Test & compare".
 *
 * search.list costs 100 units, so searches go through a cache (same question within the cache time = no call) and a
 * daily cap, and never eat into the room an upload needs (1 700 units are kept free).
 * Every function returns { ok, … } or { ok:false, code, message } in plain words. No logging of titles / queries.
 */
const fs = require('fs');
const path = require('path');

const ANALYTICS_SCOPE = 'yt-analytics.readonly';
const UPLOAD_RESERVE = 1700; // an upload + thumbnail + playlist: research / trends never take this room
const VIDEO_METRICS = ['views', 'estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage', 'likes', 'shares', 'comments', 'subscribersGained'];
const CHANNEL_METRICS = ['views', 'estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage', 'subscribersGained', 'subscribersLost', 'likes', 'shares'];

function fail(code, message, extra) { return Object.assign({ ok: false, code, error: code, message }, extra || {}); }
function ymd(ts) { return new Date(ts).toISOString().slice(0, 10); }
function chunk(list, n) { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; }
const nums = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** reports.query answer → [{ <column name>: value }] */
function parseReport(json) {
  const heads = (json && Array.isArray(json.columnHeaders) ? json.columnHeaders : []).map((h) => String(h && h.name));
  return (json && Array.isArray(json.rows) ? json.rows : []).map((row) => { const o = {}; heads.forEach((h, i) => { o[h] = row[i]; }); return o; });
}
/** ISO 8601 duration (PT1M5S) → seconds */
function isoSeconds(d) { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(d || '')); return m ? (nums(m[1]) * 86400 + nums(m[2]) * 3600 + nums(m[3]) * 60 + nums(m[4])) : null; }

/** Is the connection there and allowed to read the numbers? → null (yes) or a fail() in plain words. */
function ready(client, { analytics = false } = {}) {
  if (!client || typeof client.request !== 'function') return fail('NO_UPLOADER', 'The YouTube connection part isn\'t in this build, so the numbers can\'t be read.');
  const connected = typeof client.isConnected === 'function' ? client.isConnected() : true;
  if (!connected) return fail('NOT_CONNECTED', 'YouTube isn\'t connected. Press 🔗 Connect YouTube in 📺 YouTube → ⚙ Settings.', { reconnect: true });
  if (analytics && typeof client.hasScope === 'function' && !client.hasScope(ANALYTICS_SCOPE)) {
    return fail('RECONNECT_SCOPE', '📈 Insight needs one more permission: reading your channel\'s numbers (YouTube Analytics). Press 🔗 Connect YouTube once more and allow it — once is enough.', { reconnect: true });
  }
  return null;
}
/** The analytics answer → a plainer message for the two set-up problems people hit. */
function explain(r) {
  if (r && r.code === 'API_OFF') return fail('ANALYTICS_API_OFF', 'The "YouTube Analytics API" is not turned on in your Google Cloud project. In console.cloud.google.com → APIs & Services → Library, turn on "YouTube Analytics API" (it is separate from the Data API), then try again.');
  if (r && r.code === 'PERMISSION') return fail('RECONNECT_SCOPE', '📈 Insight needs one more permission: reading your channel\'s numbers. Press 🔗 Connect YouTube once more and allow it.', { reconnect: true });
  return r;
}

function createYtAnalytics({ client, cacheFile, now = Date.now, log = () => {} } = {}) {
  const C = () => (typeof client === 'function' ? client() : client);
  const E = () => Object.assign({ api: 'https://www.googleapis.com/youtube/v3', analytics: 'https://youtubeanalytics.googleapis.com/v2' }, (C() && C().endpoints) || {});

  // ---------------- the search cache + daily cap (search.list = 100 units)
  function readCache() { try { const v = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); return v && typeof v === 'object' ? v : {}; } catch (_) { return {}; } }
  function writeCache(c) {
    if (!cacheFile) return;
    try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); const tmp = `${cacheFile}.tmp`; fs.writeFileSync(tmp, JSON.stringify(c)); fs.renameSync(tmp, cacheFile); } catch (_) { log('yt-insight', { step: 'cache-save-failed' }); }
  }
  function cacheGet(key) { const c = readCache(); const e = c.entries && c.entries[key]; return e && e.until > now() ? e.value : null; }
  function cachePut(key, value, ttlMs) {
    const c = readCache(); c.entries = c.entries || {};
    for (const [k, e] of Object.entries(c.entries)) if (!e || e.until <= now()) delete c.entries[k];
    const keys = Object.keys(c.entries); if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete c.entries[k];
    c.entries[key] = { until: now() + ttlMs, value }; writeCache(c);
  }
  const today = () => ymd(now());
  function searchesToday(scope) { const c = readCache(); return c.day === today() && c.searches ? nums(c.searches[scope]) : 0; }
  function countSearch(scope) { const c = readCache(); if (c.day !== today()) { c.day = today(); c.searches = {}; } c.searches = c.searches || {}; c.searches[scope] = nums(c.searches[scope]) + 1; writeCache(c); }

  async function get(url, call) { const r = await C().request('GET', url, call ? { call } : {}); return r; }

  // ---------------- YouTube Analytics API
  async function report(params) {
    const q = new URLSearchParams(Object.assign({ ids: 'channel==MINE' }, params));
    const r = await get(`${E().analytics}/reports?${q.toString()}`);
    if (!r.ok) return explain(r);
    return { ok: true, rows: parseReport(r.json) };
  }
  /** Per video, over [start, end]. → { ok, videos: { id: { views, minutes, avg_sec, avg_pct, likes, shares, comments, subs } } } */
  async function videoReport(ids, { start, end } = {}) {
    const bad = ready(C(), { analytics: true }); if (bad) return bad;
    const out = {};
    for (const part of chunk([...new Set(ids.filter(Boolean))], 50)) {
      const r = await report({ startDate: start || '2005-02-14', endDate: end || today(), metrics: VIDEO_METRICS.join(','), dimensions: 'video', filters: `video==${part.join(',')}`, maxResults: '200', sort: '-views' });
      if (!r.ok) return r;
      for (const row of r.rows) out[row.video] = { views: nums(row.views), minutes: nums(row.estimatedMinutesWatched), avg_sec: nums(row.averageViewDuration), avg_pct: nums(row.averageViewPercentage), likes: nums(row.likes), shares: nums(row.shares), comments: nums(row.comments), subs: nums(row.subscribersGained) };
    }
    return { ok: true, videos: out };
  }
  /** Audience retention of one video: [[elapsed ratio 0…1, share still watching (can pass 1 with re-watches)]] */
  async function retention(videoId, { start, end } = {}) {
    const bad = ready(C(), { analytics: true }); if (bad) return bad;
    const r = await report({ startDate: start || '2005-02-14', endDate: end || today(), metrics: 'audienceWatchRatio', dimensions: 'elapsedVideoTimeRatio', filters: `video==${videoId}` });
    if (!r.ok) return r;
    return { ok: true, curve: r.rows.map((x) => [nums(x.elapsedVideoTimeRatio), nums(x.audienceWatchRatio)]).sort((a, b) => a[0] - b[0]) };
  }
  /** The channel's totals and views by day over [start, end]. */
  async function channelReport({ start, end } = {}) {
    const bad = ready(C(), { analytics: true }); if (bad) return bad;
    const t = await report({ startDate: start, endDate: end || today(), metrics: CHANNEL_METRICS.join(',') });
    if (!t.ok) return t;
    const d = await report({ startDate: start, endDate: end || today(), metrics: 'views,estimatedMinutesWatched,subscribersGained', dimensions: 'day', sort: 'day' });
    if (!d.ok) return d;
    const x = t.rows[0] || {};
    return { ok: true, totals: { views: nums(x.views), watch_minutes: nums(x.estimatedMinutesWatched), avg_view_sec: nums(x.averageViewDuration), avg_view_pct: nums(x.averageViewPercentage), subs_gained: nums(x.subscribersGained), subs_lost: nums(x.subscribersLost), likes: nums(x.likes), shares: nums(x.shares) }, by_day: d.rows.map((r) => ({ day: String(r.day), views: nums(r.views), watch_minutes: nums(r.estimatedMinutesWatched), subs: nums(r.subscribersGained) })) };
  }

  // ---------------- YouTube Data API (units)
  /** videos.list (1 unit per 50): public counts, publish time, length, title. */
  async function videosInfo(ids) {
    const bad = ready(C()); if (bad) return bad;
    const out = {};
    for (const part of chunk([...new Set(ids.filter(Boolean))], 50)) {
      const r = await get(`${E().api}/videos?part=snippet,statistics,contentDetails&id=${part.map(encodeURIComponent).join(',')}&maxResults=50`, 'videos.list');
      if (!r.ok) return r;
      for (const it of (r.json && r.json.items) || []) {
        const s = it.statistics || {}, sn = it.snippet || {};
        out[it.id] = { views: nums(s.viewCount), likes: nums(s.likeCount), comments: nums(s.commentCount), published_at: sn.publishedAt || null, title: String(sn.title || '').slice(0, 150), seconds: isoSeconds(it.contentDetails && it.contentDetails.duration) };
      }
    }
    return { ok: true, videos: out };
  }
  /** The view count of one video right now (videos.list, 1 unit) — the A/B windows are read with it. */
  async function viewCount(videoId) {
    const bad = ready(C()); if (bad) return bad;
    const r = await get(`${E().api}/videos?part=statistics&id=${encodeURIComponent(videoId)}`, 'videos.list');
    if (!r.ok) return r;
    const it = r.json && r.json.items && r.json.items[0];
    if (!it) return fail('VIDEO_NOT_FOUND', 'That video is not on YouTube any more (it may have been deleted or made private).');
    return { ok: true, views: nums(it.statistics && it.statistics.viewCount) };
  }
  /** channels.list mine (1 unit): subscribers, total views, video count. */
  async function channelInfo() {
    const bad = ready(C()); if (bad) return bad;
    const r = await get(`${E().api}/channels?part=snippet,statistics&mine=true`, 'channels.list');
    if (!r.ok) return r;
    const it = r.json && r.json.items && r.json.items[0];
    if (!it) return fail('NO_CHANNEL', 'This Google account has no YouTube channel.');
    const s = it.statistics || {};
    return { ok: true, channel: { id: it.id, title: String((it.snippet && it.snippet.title) || '').slice(0, 120), subscribers: s.hiddenSubscriberCount ? null : nums(s.subscriberCount), views: nums(s.viewCount), videos: nums(s.videoCount) } };
  }
  /** Room left today for an optional call of `units` (an upload's room is kept free). */
  function roomFor(units) {
    const c = C();
    if (!c || typeof c.quota !== 'function') return { ok: false, left: 0 };
    const q = c.quota();
    return { ok: !q.exhausted && q.left - units >= UPLOAD_RESERVE, left: q.left, resetsAt: q.resetsAt };
  }
  /**
   * search.list (100 units) — cached (ttlHours) and capped (cap searches a day for `scope`); then videos.list (1)
   * for the view counts. → { ok, cached, items: [{ video_id, title, channel, published_at, views }] }
   */
  async function search({ q, publishedAfter, order = 'viewCount', max = 10, regionCode, scope = 'research', cap = 2, ttlHours = 72 } = {}) {
    const key = `search:${scope}:${String(q || '').toLowerCase().trim()}:${order}:${publishedAfter ? String(publishedAfter).slice(0, 10) : ''}:${regionCode || ''}`;
    const hit = cacheGet(key);
    if (hit) return { ok: true, cached: true, items: hit };
    const bad = ready(C()); if (bad) return bad;
    if (searchesToday(scope) >= cap) return fail('SEARCH_CAP', `Today's ${cap} YouTube search${cap === 1 ? '' : 'es'} for ${scope === 'trends' ? 'the trend radar' : 'research'} are used (each costs 100 of the 10 000 daily units). It carries on tomorrow, or uses the AI panes meanwhile.`);
    const room = roomFor(100 + 1);
    if (!room.ok) return fail('QUOTA_LOW', 'Too little of today\'s YouTube allowance is left for a search (room is kept for uploads). It carries on after midnight Pacific time.', { retryAt: room.resetsAt });
    const p = new URLSearchParams({ part: 'snippet', type: 'video', q: String(q || '').slice(0, 200), order, maxResults: String(Math.min(25, Math.max(1, max))) });
    if (publishedAfter) p.set('publishedAfter', new Date(publishedAfter).toISOString());
    if (regionCode) p.set('regionCode', regionCode);
    const r = await get(`${E().api}/search?${p.toString()}`, 'search.list');
    countSearch(scope);
    if (!r.ok) return r;
    const items = ((r.json && r.json.items) || []).filter((it) => it.id && it.id.videoId).map((it) => ({ video_id: it.id.videoId, title: String((it.snippet && it.snippet.title) || '').slice(0, 150), channel: String((it.snippet && it.snippet.channelTitle) || '').slice(0, 80), published_at: (it.snippet && it.snippet.publishedAt) || null, views: null }));
    if (items.length) { const v = await videosInfo(items.map((x) => x.video_id)); if (v.ok) for (const x of items) if (v.videos[x.video_id]) x.views = v.videos[x.video_id].views; }
    cachePut(key, items, ttlHours * 3600000);
    log('yt-insight', { step: 'search', scope, results: items.length });
    return { ok: true, cached: false, items };
  }
  /** videos.list chart=mostPopular (1 unit): what is popular now in a region (and category). Cached 6 h. */
  async function mostPopular({ regionCode = 'US', categoryId, max = 25 } = {}) {
    const key = `popular:${regionCode}:${categoryId || ''}`;
    const hit = cacheGet(key);
    if (hit) return { ok: true, cached: true, items: hit };
    const bad = ready(C()); if (bad) return bad;
    const p = new URLSearchParams({ part: 'snippet,statistics', chart: 'mostPopular', regionCode, maxResults: String(Math.min(50, max)) });
    if (categoryId) p.set('videoCategoryId', String(categoryId));
    let r = await get(`${E().api}/videos?${p.toString()}`, 'videos.list');
    if (!r.ok && categoryId) { p.delete('videoCategoryId'); r = await get(`${E().api}/videos?${p.toString()}`, 'videos.list'); } // some categories have no chart
    if (!r.ok) return r;
    const items = ((r.json && r.json.items) || []).map((it) => ({ video_id: it.id, title: String((it.snippet && it.snippet.title) || '').slice(0, 150), channel: String((it.snippet && it.snippet.channelTitle) || '').slice(0, 80), published_at: (it.snippet && it.snippet.publishedAt) || null, views: nums(it.statistics && it.statistics.viewCount), tags: ((it.snippet && it.snippet.tags) || []).slice(0, 15) }));
    cachePut(key, items, 6 * 3600000);
    return { ok: true, cached: false, items };
  }

  // ---------------- the two A/B writes
  /** videos.update (50 units, + videos.list 1): change only the title — the rest of the snippet is sent back as it is. */
  async function setTitle(videoId, title) {
    const bad = ready(C()); if (bad) return bad;
    const t = String(title || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!t) return fail('NO_TITLE', 'No title to switch to.');
    const cur = await get(`${E().api}/videos?part=snippet&id=${encodeURIComponent(videoId)}`, 'videos.list');
    if (!cur.ok) return cur;
    const it = cur.json && cur.json.items && cur.json.items[0];
    if (!it || !it.snippet) return fail('VIDEO_NOT_FOUND', 'That video is not on YouTube any more.');
    const sn = it.snippet;
    const snippet = { title: t, categoryId: sn.categoryId || '22', description: sn.description || '', tags: sn.tags || [] };
    if (sn.defaultLanguage) snippet.defaultLanguage = sn.defaultLanguage;
    if (sn.defaultAudioLanguage) snippet.defaultAudioLanguage = sn.defaultAudioLanguage;
    const r = await C().request('PUT', `${E().api}/videos?part=snippet`, { body: { id: videoId, snippet }, call: 'videos.update' });
    if (!r.ok) return r;
    return { ok: true };
  }
  async function setThumbnail(videoId, file) {
    const c = C();
    if (!c || typeof c.setThumbnail !== 'function') return fail('NO_UPLOADER', 'The YouTube connection part isn\'t in this build.');
    return c.setThumbnail(videoId, file);
  }

  return { ready: (o) => ready(C(), o), videoReport, retention, channelReport, videosInfo, viewCount, channelInfo, search, mostPopular, setTitle, setThumbnail, roomFor, searchesToday };
}

module.exports = { createYtAnalytics, parseReport, isoSeconds, ready, ANALYTICS_SCOPE, UPLOAD_RESERVE, VIDEO_METRICS };
