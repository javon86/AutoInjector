'use strict';
/*
 * yt-insight-settings.js — 📈 Insight: each channel's own settings for the five insight features, kept in the
 * channel profile as `channel.insight` (yt-store.js normalizes every save through normInsight). No dependencies.
 *
 *   learn     1  Learn from your numbers: YouTube Analytics → lessons fed into the next scripts / hooks / lengths
 *   ab        2  Thumbnail & title A/B test (honest proxy: views per hour in alternating windows)
 *   research  3  Topic research before the script is written
 *   trends    16 Live trend radar: timely episode ideas (🎩 Alfred proposes them)
 *   dashboard 8  Channel health dashboard (also the phone app's view, `yt:dashboard`)
 */
const AB_KINDS = Object.freeze(['thumbnail', 'title', 'both']);
const SOURCES = Object.freeze(['ai', 'api', 'both']);
const DEFAULTS = Object.freeze({
  learn: { enabled: true, feed_scripts: true, auto_length: false, refresh_hours: 12 },
  ab: { enabled: true, auto: false, kind: 'thumbnail', window_hours: 6 },
  research: { enabled: true, source: 'ai', api_per_day: 2 },
  trends: { enabled: true, source: 'ai', every_hours: 24, region: 'US', propose: true },
  dashboard: { enabled: true, days: 28 },
});

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const bool = (v, d) => (typeof v === 'boolean' ? v : d);
function num(v, lo, hi, d) { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; }
const pick = (v, list, d) => (list.includes(v) ? v : d);

/** Any input (partial, old, junk) → the full settings object with sensible defaults. */
function normInsight(input, prev) {
  const p = isObj(prev) ? prev : {};
  const i = isObj(input) ? input : {};
  const part = (k) => Object.assign({}, DEFAULTS[k], isObj(p[k]) ? p[k] : {}, isObj(i[k]) ? i[k] : {});
  const l = part('learn'), a = part('ab'), r = part('research'), t = part('trends'), d = part('dashboard');
  return {
    learn: { enabled: bool(l.enabled, true), feed_scripts: bool(l.feed_scripts, true), auto_length: bool(l.auto_length, false), refresh_hours: num(l.refresh_hours, 2, 168, 12) },
    ab: { enabled: bool(a.enabled, true), auto: bool(a.auto, false), kind: pick(a.kind, AB_KINDS, 'thumbnail'), window_hours: num(a.window_hours, 2, 12, 6) },
    research: { enabled: bool(r.enabled, true), source: pick(r.source, SOURCES, 'ai'), api_per_day: num(r.api_per_day, 0, 20, 2) },
    trends: { enabled: bool(t.enabled, true), source: pick(t.source, SOURCES, 'ai'), every_hours: num(t.every_hours, 3, 168, 24), region: /^[A-Z]{2}$/.test(String(t.region || '').toUpperCase()) ? String(t.region).toUpperCase() : 'US', propose: bool(t.propose, true) },
    dashboard: { enabled: bool(d.enabled, true), days: num(d.days, 7, 90, 28) },
  };
}

module.exports = { normInsight, DEFAULTS, AB_KINDS, SOURCES };
