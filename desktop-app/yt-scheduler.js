'use strict';
/*
 * yt-scheduler.js — 📺 YouTube: keeps each channel's queue filled ahead of its cadence and sends approved videos up.
 *
 *   cadence      per channel: the days (0 = Sunday … 6 = Saturday) and the local time, e.g. Mon/Wed/Fri 17:00.
 *   make-ahead   every slot in the next N days (settings.scheduler.make_ahead_days) gets an episode; the episodes
 *                are made N days early, while the PC is idle (idle_only), so the graphics card's work never gets
 *                in your way. A slot less than a day away is made even when the PC is in use.
 *   publish      an approved episode is uploaded right away as private with publishAt = its slot (YouTube makes it
 *                public then — the PC doesn't have to be on). Not connected → "Export only".
 *   restart-safe nothing lives only in memory: every tick reads the episodes from disk. An upload cut off by a
 *                restart ("uploading") goes back to "approved" and is tried again.
 *   retries      a failed step waits (retry_at: 30 min × attempts; a quota error waits for YouTube's daily reset)
 *                and is tried again up to max_attempts times; then the episode is "failed" and Alfred tells you.
 *
 * It runs inside AutoInjector's main process without 🎩 Alfred being open; Alfred only reads and acts on request.
 * Pure Node; timers, the clock and "is the PC idle?" are injected. Logs carry ids, counts and codes only.
 */
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const IN_PROGRESS = ['idea', 'script', 'voice', 'visuals', 'assembled', 'thumbnail', 'metadata'];
const OPEN = IN_PROGRESS.concat(['review', 'approved', 'uploading']);

/** The cadence's publish times between from and from + days (local time). → [ms] */
function slots(channel, fromMs, days) {
  const c = (channel && channel.cadence) || {};
  const want = new Set(Array.isArray(c.days) ? c.days : []);
  const [hh, mm] = String(c.time || '17:00').split(':').map(Number);
  const out = [];
  const start = new Date(fromMs);
  const endMs = fromMs + days * 86400000;
  for (let i = 0; i <= days + 1; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i, hh || 0, mm || 0, 0, 0);
    const t = d.getTime();
    if (t > fromMs && t <= endMs && want.has(d.getDay())) out.push(t);
  }
  return out;
}
/** Midnight (local time) of the day ms falls on. */
function startOfDay(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
function cadenceText(channel) {
  const c = (channel && channel.cadence) || {};
  const days = (c.days || []).map((d) => DAY_NAMES[d].slice(0, 3));
  return days.length ? `${days.length} a week · ${days.join(', ')} at ${c.time}` : 'no publishing days set';
}

function createYtScheduler(deps) {
  const { store, pipeline } = deps;
  const now = deps.now || Date.now;
  const log = deps.log || (() => {});
  const notify = deps.notify || (() => {});
  const isIdle = deps.isIdle || (() => true);
  const setI = deps.setInterval || setInterval;
  const clearI = deps.clearInterval || clearInterval;
  const tickMs = deps.tickMs || 60000;
  let timer = null, ticking = false, lastTick = null, lastResult = null;
  const told = new Set(); // notice keys told this session (late slots, give-ups)

  function settings() { return store.getSettings().scheduler; }
  function horizonDays() { return Math.max(1, Number(settings().make_ahead_days) || 0); }

  /** Make sure every slot in the make-ahead window has an episode. → { created, assigned } */
  function plan({ channel_id } = {}) {
    let created = 0, assigned = 0;
    const days = horizonDays();
    for (const ch of store.listChannels()) {
      if (!ch.active || (channel_id && ch.id !== channel_id)) continue;
      const eps = store.listEpisodes({ channel_id: ch.id });
      const taken = new Set(eps.filter((e) => e.publish_at && e.state !== 'dropped' && e.state !== 'failed').map((e) => Date.parse(e.publish_at)));
      const spare = eps.filter((e) => !e.publish_at && OPEN.includes(e.state)).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      for (const t of slots(ch, now(), days)) {
        if (taken.has(t)) continue;
        const iso = new Date(t).toISOString();
        const reuse = spare.shift();
        if (reuse) { store.updateEpisode(reuse.id, { publish_at: iso }); assigned++; }
        else { const r = store.createEpisode(ch.id, { publish_at: iso, origin: 'scheduler' }); if (r.ok) created++; }
        taken.add(t);
      }
    }
    if (created || assigned) log('yt-plan', { created, assigned, days });
    return { ok: true, created, assigned };
  }

  /** The calendar: slots and episodes between from (default: the start of today, local time) and from + days.
   *  A slot that has passed with nothing made is "missed", never an open "empty" slot. */
  function calendar({ from, days = 14, channel_id } = {}) {
    const f = Number.isFinite(Date.parse(from)) ? Date.parse(from) : startOfDay(now());
    const t0 = now();
    const end = f + days * 86400000;
    const items = [];
    for (const ch of store.listChannels()) {
      if (channel_id && ch.id !== channel_id) continue;
      const eps = store.listEpisodes({ channel_id: ch.id }).filter((e) => e.state !== 'dropped');
      const byTime = new Map(eps.filter((e) => e.publish_at).map((e) => [Date.parse(e.publish_at), e]));
      const seen = new Set();
      for (const t of ch.active ? slots(ch, f, days) : []) {
        const e = byTime.get(t);
        if (e) seen.add(e.id);
        items.push({ at: new Date(t).toISOString(), channel_id: ch.id, channel: ch.name, episode_id: e ? e.id : null, state: e ? e.state : (t < t0 ? 'missed' : 'empty'), title: e ? ((e.meta && e.meta.title) || e.topic || '') : '' });
      }
      for (const e of eps) {
        if (seen.has(e.id) || !e.publish_at) continue;
        const t = Date.parse(e.publish_at);
        if (t >= f && t <= end) items.push({ at: e.publish_at, channel_id: ch.id, channel: ch.name, episode_id: e.id, state: e.state, title: (e.meta && e.meta.title) || e.topic || '' });
      }
    }
    return items.sort((a, b) => a.at.localeCompare(b.at));
  }

  /** One pass: plan, send approved ones up, make the next one that is due. Never throws. */
  async function tick({ force = false } = {}) {
    if (ticking) return { ok: false, error: 'BUSY' };
    const st = settings();
    if (!st.enabled && !force) return { ok: true, skipped: 'off' };
    ticking = true;
    lastTick = now();
    const out = { planned: null, uploads: [], started: null };
    try {
      out.planned = plan();
      const t = now();
      const eps = store.listEpisodes();
      // 1) approved → upload (a quota / connection problem waits for retry_at)
      for (const e of eps.filter((x) => x.state === 'approved' && !x.exported && (!x.retry_at || Date.parse(x.retry_at) <= t))) {
        if (pipeline.isBusy()) break;
        const r = await pipeline.run(e.id, { only: 'upload' });
        out.uploads.push({ id: e.id, ok: !!(r && r.ok), error: r && r.error });
        // (a failed upload is told by the pipeline's 'failed' episode event → Alfred's "what to do" notice)
      }
      // 2) late: the slot passed and the video isn't up (it goes public as soon as it is approved)
      for (const e of eps.filter((x) => x.publish_at && Date.parse(x.publish_at) < t && OPEN.includes(x.state))) {
        const key = `late-${e.id}-${e.publish_at}`;
        if (told.has(key)) continue;
        told.add(key);
        notify('late', key, `📺 The video for ${new Date(e.publish_at).toLocaleString()} isn't up yet (it is at "${e.state}"). ${e.state === 'review' ? 'Check it in 📺 YouTube → Review — it goes public as soon as you approve it.' : 'I\'ll keep making it.'}`, { episode: e.id });
      }
      // 3) make the next one: the earliest slot first; far-off ones only while the PC is idle
      if (!pipeline.isBusy()) {
        const due = eps.filter((x) => IN_PROGRESS.includes(x.state) && (!x.retry_at || Date.parse(x.retry_at) <= t))
          .sort((a, b) => (Date.parse(a.publish_at || '9999') || Infinity) - (Date.parse(b.publish_at || '9999') || Infinity));
        const next = due[0];
        if (next) {
          const soon = next.publish_at && Date.parse(next.publish_at) - t < 86400000;
          if (force || soon || !st.idle_only || isIdle(st.idle_minutes)) {
            out.started = next.id;
            log('yt-sched', { step: 'make', id: next.id, soon: !!soon });
            pipeline.run(next.id, { until: 'review' }).then((r) => {
              if (r && !r.ok && r.error !== 'CANCELLED') {
                const ep = store.getEpisode(next.id);
                if (ep && ep.state === 'failed') notify('failed', `yt-failed-${ep.id}`, `📺 I gave up making "${ep.topic || ep.id}" after ${ep.attempts} tries: ${r.message || r.error}. Open 📺 YouTube to remake or drop it.`, { episode: ep.id });
                else if (ep && ep.needs === 'media') notify('needs', 'yt-needs-media', '📺 Making videos needs the voice / picture / ffmpeg part — see 📺 YouTube → Settings.', {});
                else if (ep && ep.needs === 'ai') notify('needs', 'yt-needs-ai', '📺 No AI is free to write the scripts — turn on a ChatGPT / Claude / Gemini pane or set up 🎩 Alfred\'s local AI.', {});
              }
            }).catch(() => {});
          } else out.waiting = 'idle';
        }
      }
    } catch (e) {
      log('yt-sched', { step: 'tick', outcome: 'error', severity: 'warn' });
      out.error = 'TICK_FAILED';
    } finally { ticking = false; }
    lastResult = out;
    return Object.assign({ ok: !out.error }, out);
  }
  /** On start: an upload cut off by a restart goes back to "approved"; then the timer. */
  function start() {
    let fixed = 0;
    for (const e of store.listEpisodes({ state: 'uploading' })) { store.updateEpisode(e.id, { state: 'approved' }); fixed++; }
    if (fixed) log('yt-sched', { step: 'resume', uploads: fixed });
    if (!timer) { timer = setI(() => { tick().catch(() => {}); }, tickMs); if (timer && typeof timer.unref === 'function') timer.unref(); }
    return { ok: true, resumed: fixed };
  }
  function stop() { if (timer) { clearI(timer); timer = null; } }
  function status() {
    const st = settings();
    return { enabled: st.enabled, running: !!timer, make_ahead_days: st.make_ahead_days, idle_only: st.idle_only, idle_minutes: st.idle_minutes, last_tick: lastTick ? new Date(lastTick).toISOString() : null, last: lastResult };
  }
  return { start, stop, tick, plan, calendar, status, slots: (ch, from, days) => slots(ch, from, days) };
}

module.exports = { createYtScheduler, slots, cadenceText, startOfDay, DAY_NAMES, IN_PROGRESS };
