'use strict';
/*
 * yt-abtest.js — 📈 feature 2, the thumbnail & title A/B test, with an HONEST proxy.
 *
 * What YouTube allows: the YouTube Analytics API does not report thumbnail impressions or click-through rate, and
 * YouTube Studio's own "Test & compare" has no API. So this test swaps the live video's thumbnail (thumbnails.set,
 * 50 units) and/or title (videos.update, 50 units) between two versions in alternating windows and compares the
 * VIEWS PER HOUR each version gets (the view count is read with videos.list, 1 unit, at every switch).
 *
 * Fair windows: 8 windows of W hours (6 h by default → 48 h) in the order A B B A B A A B. Each version gets two
 * windows in each quarter of the day (so time of day cancels out) and the same average age (so the video getting
 * older cancels out). On top, the analysis fits  ln(views per hour) = a + b·age + c·[B]  so whatever trend is left is
 * taken out; c is B's effect. A winner is named only with enough views (≥ 100) and a clear difference (≥ 10 % and
 * a t-value ≥ 2.57, i.e. about 95 %); otherwise the original (A) stays. The winner is then left on the video.
 *
 * ep.ab = { status: waiting | running | done | stopped | failed, kind: thumbnail | title | both, window_hours,
 *           variants: { A: { title, thumbnail }, B: { title, thumbnail } }, current, windows: [{ variant, start,
 *           end, views_start, views_end }], next_at, started_at, ended_at, result, error, by }
 */
const ORDER = Object.freeze(['A', 'B', 'B', 'A', 'B', 'A', 'A', 'B']);
const HOUR = 3600000;
const MIN_VIEWS = 100;
const MIN_LIFT = 0.10;
const T_CLEAR = 2.57; // two-sided ~95 % with 5 degrees of freedom (8 windows − 3 fitted numbers)
const HONEST_NOTE = 'YouTube does not give apps thumbnail impressions or click-through rate, and Studio\'s own "Test & compare" has no API. So this test switches the live video between the two versions in alternating windows over two days and compares views per hour, corrected for the video getting older and for the time of day. It is a fair proxy, not YouTube\'s own number — for that, use Test & compare in YouTube Studio by hand.';

function fail(code, message, extra) { return Object.assign({ ok: false, code, error: code, message }, extra || {}); }

/** Solve a 3×3 linear system (Gaussian elimination). → [x0, x1, x2] or null */
function solve3(A, b) {
  const m = A.map((row, i) => row.concat([b[i]]));
  for (let c = 0; c < 3; c++) {
    let p = c; for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-12) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < 3; r++) { if (r === c) continue; const f = m[r][c] / m[c][c]; for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k]; }
  }
  return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}
function inverse3diag2(A) { // the [2][2] element of A⁻¹ (for the B coefficient's standard error)
  const x = solve3(A, [0, 0, 1]);
  return x ? x[2] : null;
}

/**
 * windows → { views: {A,B}, hours: {A,B}, per_hour: {A,B}, lift, t, winner: 'A'|'B'|null, verdict, text }
 * verdict: 'b_wins' | 'a_wins' | 'no_clear' | 'too_few' | 'too_short'
 */
function analyse(windows) {
  const w = (windows || []).filter((x) => x && x.end && Number.isFinite(x.views_start) && Number.isFinite(x.views_end) && x.end > x.start);
  const t0 = w.length ? w[0].start : 0;
  const pts = w.map((x) => ({ v: x.variant === 'B' ? 1 : 0, hours: (x.end - x.start) / HOUR, views: Math.max(0, x.views_end - x.views_start), age: ((x.start + x.end) / 2 - t0) / HOUR }));
  const sum = (f) => pts.reduce((s, p) => s + f(p), 0);
  const views = { A: sum((p) => (p.v ? 0 : p.views)), B: sum((p) => (p.v ? p.views : 0)) };
  const hours = { A: sum((p) => (p.v ? 0 : p.hours)), B: sum((p) => (p.v ? p.hours : 0)) };
  const perHour = { A: hours.A ? views.A / hours.A : 0, B: hours.B ? views.B / hours.B : 0 };
  const base = { windows: pts.length, views, hours: { A: Math.round(hours.A * 10) / 10, B: Math.round(hours.B * 10) / 10 }, per_hour: { A: Math.round(perHour.A * 100) / 100, B: Math.round(perHour.B * 100) / 100 }, lift: null, t: null, winner: null };
  const nA = pts.filter((p) => !p.v).length, nB = pts.length - nA;
  if (nA < 2 || nB < 2) return Object.assign(base, { verdict: 'too_short', text: 'The test stopped before each version had two windows, so there is nothing fair to compare. The original stays.' });
  if (views.A + views.B < MIN_VIEWS) return Object.assign(base, { verdict: 'too_few', text: `Only ${views.A + views.B} views came in during the test — too few to tell the versions apart (it needs about ${MIN_VIEWS}). The original stays.` });
  // least squares: y = a + b·age + c·isB
  const X = pts.map((p) => [1, p.age, p.v]);
  const y = pts.map((p) => Math.log((p.views + 0.5) / p.hours));
  const XtX = [0, 1, 2].map((i) => [0, 1, 2].map((j) => X.reduce((s, r) => s + r[i] * r[j], 0)));
  const Xty = [0, 1, 2].map((i) => X.reduce((s, r, k) => s + r[i] * y[k], 0));
  const beta = solve3(XtX, Xty);
  let c, t = null;
  if (beta) {
    c = beta[2];
    const dof = pts.length - 3;
    if (dof > 0) {
      const ssr = y.reduce((s, yi, k) => s + (yi - (beta[0] + beta[1] * X[k][1] + beta[2] * X[k][2])) ** 2, 0);
      const s2 = ssr / dof, d = inverse3diag2(XtX);
      const se = d != null && d > 0 ? Math.sqrt(s2 * d) : null;
      t = se ? c / se : (ssr < 1e-9 ? Infinity * Math.sign(c || 1) : null);
    }
  } else {
    c = Math.log((perHour.B + 0.01) / (perHour.A + 0.01)); // degenerate windows: plain ratio
  }
  const lift = Math.exp(c) - 1;
  base.lift = Math.round(lift * 1000) / 1000;
  base.t = t == null ? null : Number.isFinite(t) ? Math.round(t * 100) / 100 : t > 0 ? 99 : -99;
  const p = (x) => `${Math.round(Math.abs(x) * 100)}%`;
  const clear = Math.abs(lift) >= MIN_LIFT && t != null && Math.abs(t) >= T_CLEAR;
  if (!clear) return Object.assign(base, { verdict: 'no_clear', text: `No clear winner: version B got ${lift >= 0 ? `${p(lift)} more` : `${p(lift)} fewer`} views per hour after the corrections, which is within chance for ${views.A + views.B} views. The original (A) stays.` });
  const winner = lift > 0 ? 'B' : 'A';
  return Object.assign(base, { winner, verdict: winner === 'B' ? 'b_wins' : 'a_wins', text: winner === 'B' ? `Version B won: about ${p(lift)} more views per hour than the original, after correcting for age and time of day (${views.B} vs ${views.A} views). B stays on the video.` : `The original (A) won: version B got about ${p(lift)} fewer views per hour. The original stays.` });
}

/**
 * The runner. deps: { store, analytics (yt-analytics), ai (yt-main's ai.ask), log, notify, now }
 */
function createAbRunner(deps) {
  const { store, analytics } = deps;
  const log = deps.log || (() => {});
  const now = deps.now || Date.now;
  const notify = deps.notify || (() => {});
  const busy = new Set();

  const isLive = (ep) => ep.youtube && ep.youtube.video_id && (ep.state === 'published' || (ep.state === 'scheduled' && (!ep.publish_at || Date.parse(ep.publish_at) <= now())));
  function variantPatch(ab, v) { return { title: ab.kind !== 'thumbnail' ? ab.variants[v].title : null, thumbnail: ab.kind !== 'title' ? ab.variants[v].thumbnail : null }; }
  async function apply(ep, ab, v) {
    const vid = ep.youtube.video_id;
    const x = variantPatch(ab, v);
    if (x.thumbnail) { const r = await analytics.setThumbnail(vid, x.thumbnail); if (!r || r.ok === false) return r || fail('THUMBNAIL_FAILED', 'The thumbnail did not switch.'); }
    if (x.title) { const r = await analytics.setTitle(vid, x.title); if (!r || r.ok === false) return r || fail('TITLE_FAILED', 'The title did not switch.'); }
    return { ok: true };
  }
  async function altTitle(ep, ch, signal) {
    if (!deps.ai || typeof deps.ai.ask !== 'function') return null;
    const prompt = [
      'Write ONE alternative YouTube title for an A/B test of this video. It must be honest (the video delivers it), at most 70 characters, no ALL CAPS, no < or >, and clearly different in wording or angle from the current title.',
      `Channel: ${ch.name}${ch.niche ? ` (${ch.niche})` : ''}`, `Current title: ${(ep.meta && ep.meta.title) || ''}`, `Topic: ${ep.topic || ''}`,
      'Answer with ONLY a JSON object: {"title": "..."}',
    ].join('\n\n');
    try {
      const r = await deps.ai.ask({ who: ch.writer || 'auto', role: 'writer', prompt, signal });
      if (!r || !r.ok) return null;
      const m = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(String(r.text || ''));
      const t = m ? JSON.parse(`"${m[1]}"`) : '';
      const clean = String(t).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100);
      return clean && clean.toLowerCase() !== String((ep.meta && ep.meta.title) || '').toLowerCase() ? clean : null;
    } catch (_) { return null; }
  }

  /** Start (or plan) a test on a published episode. o: { kind, title_b, thumbnail_b (index or path), by, signal } */
  async function start(epId, o = {}) {
    const ep = store.getEpisode(String(epId || ''));
    if (!ep) return fail('NO_EPISODE', 'That episode was not found.');
    const ch = store.getChannel(ep.channel_id) || {};
    const set = (ch.insight && ch.insight.ab) || {};
    if (set.enabled === false) return fail('AB_OFF', 'A/B tests are switched off for this channel (📈 Insight → settings).');
    if (!ep.youtube || !ep.youtube.video_id) return fail('NOT_UPLOADED', 'This episode is not on YouTube yet — a test needs the live video.');
    if (ep.youtube.private_only) return fail('PRIVATE_ONLY', 'This video is private (Google has not verified your app yet), so nobody sees either version. Make it public in YouTube Studio first.');
    if (ep.ab && ['waiting', 'running'].includes(ep.ab.status)) return fail('AB_RUNNING', 'A test is already running on this video.');
    const bad = analytics.ready(); if (bad) return bad;
    const room = analytics.roomFor(8 * 51 + 60);
    if (!room.ok) return fail('QUOTA_LOW', 'Too little of today\'s YouTube allowance is left for a test (each switch costs 50 units). Try again after midnight Pacific time.');
    const kind = ['thumbnail', 'title', 'both'].includes(o.kind) ? o.kind : (set.kind || 'thumbnail');
    const A = { title: (ep.meta && ep.meta.title) || '', thumbnail: ep.files && ep.files.thumbnail };
    const B = { title: A.title, thumbnail: A.thumbnail };
    if (kind !== 'title') {
      const list = (ep.files && ep.files.thumbnails) || [];
      const want = Number.isInteger(o.thumbnail_b) ? list[o.thumbnail_b] : typeof o.thumbnail_b === 'string' && list.includes(o.thumbnail_b) ? o.thumbnail_b : list.find((p) => p && p !== A.thumbnail);
      if (!want || want === A.thumbnail) return fail('NO_SECOND_THUMBNAIL', 'There is no second thumbnail to test against. Remake the thumbnail (it makes three) or test the title instead.');
      B.thumbnail = want;
    }
    if (kind !== 'thumbnail') {
      const t = String(o.title_b || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100) || await altTitle(ep, ch, o.signal);
      if (!t) return fail('NO_SECOND_TITLE', 'No second title — type one in (or let an AI write one when a pane is free).');
      if (t === A.title) return fail('SAME_TITLE', 'The second title is the same as the first.');
      B.title = t;
    }
    const W = Math.min(12, Math.max(2, Number(o.window_hours || set.window_hours) || 6));
    const live = isLive(ep);
    const ab = { status: live ? 'running' : 'waiting', kind, window_hours: W, variants: { A, B }, current: 'A', windows: [], by: o.by || 'you', created_at: new Date(now()).toISOString(), started_at: null, ended_at: null, next_at: live ? now() : Date.parse(ep.publish_at) || now(), result: null, error: null, note: HONEST_NOTE };
    store.updateEpisode(ep.id, { ab });
    log('yt-abtest', { id: ep.id, step: 'planned', kind, hours: W * ORDER.length });
    if (live) await step(ep.id);
    const out = store.getEpisode(ep.id);
    return { ok: true, ab: out.ab, message: live ? `Testing started: the ${kind === 'both' ? 'thumbnail and title' : kind} switch every ${W} hours for ${W * ORDER.length / 24} days, then the better one stays.` : 'The test starts when the video goes public.' };
  }

  /** One move of one test: begin, close a window (+ switch), or finish. */
  async function step(id) {
    if (busy.has(id)) return null;
    busy.add(id);
    try {
      const ep = store.getEpisode(id);
      const ab = ep && ep.ab;
      if (!ab || !['waiting', 'running'].includes(ab.status) || now() < (ab.next_at || 0)) return null;
      if (ab.status === 'waiting' && !isLive(ep)) { store.updateEpisode(id, (e) => { e.ab.next_at = now() + 30 * 60000; return e; }); return null; }
      const vc = await analytics.viewCount(ep.youtube.video_id);
      if (!vc.ok) {
        if (vc.retry || ['NETWORK', 'RATE_LIMIT', 'YOUTUBE_DOWN', 'QUOTA_EXCEEDED'].includes(vc.code)) { store.updateEpisode(id, (e) => { e.ab.next_at = now() + 30 * 60000; e.ab.error = { code: vc.code, message: vc.message }; return e; }); return vc; }
        return finish(id, vc);
      }
      const t = now();
      const W = ab.window_hours * HOUR;
      if (ab.status === 'waiting' || !ab.windows.length) {
        store.updateEpisode(id, (e) => { e.ab.status = 'running'; e.ab.started_at = new Date(t).toISOString(); e.ab.windows = [{ variant: 'A', start: t, end: null, views_start: vc.views, views_end: null }]; e.ab.current = 'A'; e.ab.next_at = t + W; e.ab.error = null; return e; });
        log('yt-abtest', { id, step: 'started', views: vc.views });
        return { ok: true };
      }
      const wins = ab.windows.slice();
      wins[wins.length - 1] = Object.assign({}, wins[wins.length - 1], { end: t, views_end: vc.views });
      if (wins.length >= ORDER.length) { store.updateEpisode(id, (e) => { e.ab.windows = wins; return e; }); return finish(id); }
      const next = ORDER[wins.length];
      if (next !== ab.current) {
        const r = await apply(ep, ab, next);
        if (!r.ok) { store.updateEpisode(id, (e) => { e.ab.windows = wins; return e; }); return finish(id, r); }
      }
      wins.push({ variant: next, start: t, end: null, views_start: vc.views, views_end: null });
      store.updateEpisode(id, (e) => { e.ab.windows = wins; e.ab.current = next; e.ab.next_at = t + W; e.ab.error = null; return e; });
      log('yt-abtest', { id, step: 'window', n: wins.length, variant: next });
      return { ok: true };
    } finally { busy.delete(id); }
  }

  /** End a test: analyse, leave the winner (or the original) on the video. err = stopped by a problem. */
  async function finish(id, err, opts = {}) {
    const ep = store.getEpisode(id);
    if (!ep || !ep.ab) return null;
    const ab = ep.ab;
    const result = analyse(ab.windows);
    const keep = opts.stopped ? 'A' : (result.winner || 'A');
    let switchErr = null;
    if (ab.current !== keep && ep.youtube && ep.youtube.video_id) { const r = await apply(ep, ab, keep); if (!r.ok) switchErr = r; }
    const status = err ? 'failed' : opts.stopped ? 'stopped' : 'done';
    const kept = switchErr ? ab.current : keep;
    store.updateEpisode(id, (e) => {
      e.ab = Object.assign({}, e.ab, { status, ended_at: new Date(now()).toISOString(), next_at: null, result: Object.assign(result, { kept }), current: kept,
        error: err ? { code: err.code || 'ERROR', message: err.message || 'The test stopped.' } : switchErr ? { code: switchErr.code, message: `The video still shows version ${kept}: ${switchErr.message || 'the switch back failed'}` } : null });
      if (kept === 'B') { // the episode's own record follows what is now on YouTube
        if (e.ab.kind !== 'thumbnail' && e.ab.variants.B.title) e.meta = Object.assign({}, e.meta, { title: e.ab.variants.B.title });
        if (e.ab.kind !== 'title' && e.ab.variants.B.thumbnail) e.files = Object.assign({}, e.files, { thumbnail: e.ab.variants.B.thumbnail });
      }
      return e;
    });
    log('yt-abtest', { id, step: status, verdict: result.verdict, kept, views: result.views.A + result.views.B, code: err ? err.code : undefined });
    const ch = store.getChannel(ep.channel_id);
    const title = String((ep.meta && ep.meta.title) || ep.topic || '').slice(0, 80);
    if (!opts.stopped) notify(err ? 'failed' : 'abtest', `yt:ab:${id}`, err ? `📈 The A/B test on “${title}” stopped: ${err.message || err.code}. The video shows version ${kept}.` : `📈 A/B test finished on “${title}”${ch ? ` (${ch.name})` : ''}: ${result.text}`);
    return { ok: !err, result, kept };
  }

  async function stop(id) {
    const ep = store.getEpisode(String(id || ''));
    if (!ep || !ep.ab) return fail('NO_TEST', 'There is no test on that episode.');
    if (!['waiting', 'running'].includes(ep.ab.status)) return { ok: true, ab: ep.ab, message: 'That test has already ended.' };
    // close the open window for the record (no extra call when it isn't needed)
    let views = null;
    if (ep.ab.windows.length && ep.youtube && ep.youtube.video_id) { const vc = await analytics.viewCount(ep.youtube.video_id); if (vc.ok) views = vc.views; }
    if (views != null) store.updateEpisode(ep.id, (e) => { const w = e.ab.windows[e.ab.windows.length - 1]; if (w && !w.end) { w.end = now(); w.views_end = views; } return e; });
    const r = await finish(ep.id, null, { stopped: true });
    return { ok: true, ab: store.getEpisode(ep.id).ab, result: r && r.result, message: 'Stopped — the original version is back on the video.' };
  }

  /** The scheduler's pass: every due test moves on; channels with "start by itself" get a test on a fresh video. */
  async function tick() {
    const eps = store.listEpisodes({ state: ['published', 'scheduled'] });
    let moved = 0;
    for (const ep of eps) {
      if (ep.ab && ['waiting', 'running'].includes(ep.ab.status) && now() >= (ep.ab.next_at || 0)) { const r = await step(ep.id); if (r) moved++; continue; }
      if (ep.ab || !isLive(ep) || ep.youtube.private_only) continue;
      const ch = store.getChannel(ep.channel_id);
      const set = ch && ch.insight && ch.insight.ab;
      if (!set || !set.enabled || !set.auto) continue;
      const liveAt = Date.parse(ep.publish_at || ep.youtube.uploaded_at || '') || 0;
      if (now() - liveAt > 6 * HOUR) continue; // only fresh videos: the first two days are what the test measures
      const r = await start(ep.id, { by: 'auto' });
      if (r.ok) moved++;
      else if (['NO_SECOND_THUMBNAIL', 'NO_SECOND_TITLE', 'PRIVATE_ONLY'].includes(r.code)) store.updateEpisode(ep.id, { ab: { status: 'skipped', error: { code: r.code, message: r.message } } });
    }
    return moved;
  }
  function list(channelId) {
    return store.listEpisodes(channelId ? { channel_id: channelId } : {}).filter((e) => e.ab && e.ab.status && e.ab.status !== 'skipped').map((e) => ({ id: e.id, channel_id: e.channel_id, title: (e.meta && e.meta.title) || e.topic || '', video_id: e.youtube && e.youtube.video_id, ab: e.ab }));
  }
  return { start, step, stop, tick, list, analyse };
}

module.exports = { createAbRunner, analyse, ORDER, HONEST_NOTE, MIN_VIEWS, MIN_LIFT, T_CLEAR };
