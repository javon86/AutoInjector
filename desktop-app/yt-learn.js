'use strict';
/*
 * yt-learn.js — 📈 feature 1, "Learn from your numbers": the channel's own YouTube Analytics numbers → plain lessons
 * (with the numbers behind each one) that are fed into the next scripts, hooks, lengths, titles and topic ideas.
 *
 * Pure functions, no I/O. Rule-based and honest about small samples: a lesson needs at least two videos on each
 * side of a comparison and a clear difference; with fewer than MIN_VIDEOS published videos there are no lessons
 * yet. 🎩 Alfred explains them (yt.insight returns the lessons with their evidence).
 *
 *   rows = [{ episode, stat }] — episode: the yt-store episode; stat: { views, avg_pct, avg_sec, likes, subs,
 *          published_at, seconds, retention: [[elapsed ratio, watch ratio]] } from yt-analytics.js
 *   computeLessons(channel, rows, now) → { enough, n, lessons: [{ key, kind, for, text, prompt, evidence, confidence }],
 *          suggested_seconds, curve, best, worst }
 *   promptLines(lessons, 'script' | 'ideas' | 'metadata') → [lines for the AI]
 */
const MIN_VIDEOS = 3;
const MIN_AGE_DAYS = 2; // YouTube Analytics is 2–3 days behind: younger videos would look worse than they are
const DAY = 86400000;

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
function median(a) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
const r1 = (x) => Math.round(x * 10) / 10;
const pct = (x) => `${Math.round(x)}%`;
function words(t) { return String(t || '').trim().split(/\s+/).filter(Boolean).length; }
function firstSentence(t) { const m = String(t || '').match(/^[^.!?]*[.!?]?/); return m ? m[0] : ''; }
function clip(s, n) { return String(s || '').replace(/\s+/g, ' ').trim().slice(0, n); }

/** Watch ratio at an elapsed ratio x (0…1), read off a retention curve (linear between points). */
function at(curve, x) {
  if (!Array.isArray(curve) || !curve.length) return null;
  let prev = curve[0];
  if (x <= prev[0]) return prev[1];
  for (const p of curve) { if (p[0] >= x) { const span = p[0] - prev[0]; return span > 0 ? prev[1] + (p[1] - prev[1]) * (x - prev[0]) / span : p[1]; } prev = p; }
  return prev[1];
}
/** The average curve of several videos at 0, 0.05 … 1. */
function averageCurve(curves) {
  const ok = curves.filter((c) => Array.isArray(c) && c.length >= 3);
  if (!ok.length) return null;
  const out = [];
  for (let i = 0; i <= 20; i++) { const x = i / 20; out.push([x, r1(mean(ok.map((c) => at(c, x))) * 100) / 100]); }
  return out;
}
function bucketOfHour(h) { return h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 17 ? 'afternoon' : h >= 17 && h < 22 ? 'evening' : 'night'; }

/** One published video → the things a lesson can be about + how it did. */
function features(ep, stat, now) {
  const scenes = (ep.script && Array.isArray(ep.script.scenes)) ? ep.script.scenes : [];
  const title = String((ep.meta && ep.meta.title) || stat.title || ep.topic || '');
  const published = Date.parse(stat.published_at || (ep.youtube && ep.youtube.uploaded_at) || ep.publish_at || '') || null;
  const age = published ? (now - published) / DAY : null;
  const seconds = Number((ep.files && ep.files.video_seconds) || stat.seconds) || null;
  return {
    id: ep.id, video_id: ep.youtube && ep.youtube.video_id, title, topic: ep.topic || title,
    seconds, scenes: scenes.length, hook_words: scenes.length ? words(firstSentence(scenes[0].narration)) : null,
    question: /\?/.test(title), number: /\d/.test(title), title_len: title.length,
    bucket: published ? bucketOfHour(new Date(published).getHours()) : null,
    age, views: Number(stat.views) || 0, avg_pct: Number(stat.avg_pct) || 0, avg_sec: Number(stat.avg_sec) || 0, subs: Number(stat.subs) || 0,
    per_day: age ? (Number(stat.views) || 0) / Math.max(1, Math.min(age, 28)) : 0,
    curve: Array.isArray(stat.retention) ? stat.retention : null,
  };
}

/** Compare two groups on one measure; null unless both have ≥ 2 videos. */
function compare(a, b, measure) {
  if (a.length < 2 || b.length < 2) return null;
  return { a: mean(a.map(measure)), b: mean(b.map(measure)), na: a.length, nb: b.length };
}
const conf = (n) => (n >= 12 ? 'good' : n >= 6 ? 'medium' : 'low');

function computeLessons(channel, rows, now = Date.now()) {
  const ch = channel || {};
  const maxSec = ch.format === 'shorts' ? 60 : 3600;
  const all = (rows || []).map((r) => features(r.episode, r.stat || {}, now)).filter((v) => v.video_id && v.age != null && v.age >= MIN_AGE_DAYS);
  const n = all.length;
  const base = { enough: n >= MIN_VIDEOS, n, lessons: [], suggested_seconds: null, curve: null, best: [], worst: [] };
  if (!base.enough) return Object.assign(base, { note: `Lessons start once ${MIN_VIDEOS} videos have been public for ${MIN_AGE_DAYS}+ days (YouTube's numbers arrive 2–3 days late). Now: ${n}.` });
  const L = base.lessons;
  const c = conf(n);
  const score = (v) => v.avg_pct / 100 + Math.log10(1 + v.per_day) / 3;
  const ranked = all.slice().sort((x, y) => score(y) - score(x));
  base.best = ranked.slice(0, 3).map((v) => ({ id: v.id, video_id: v.video_id, title: clip(v.title, 100), views: v.views, avg_pct: r1(v.avg_pct), per_day: r1(v.per_day) }));
  base.worst = ranked.slice(-2).reverse().filter((v) => !base.best.some((b) => b.id === v.id)).map((v) => ({ id: v.id, video_id: v.video_id, title: clip(v.title, 100), views: v.views, avg_pct: r1(v.avg_pct), per_day: r1(v.per_day) }));

  // ---- length: do the shorter or the longer ones keep people watching?
  const timed = all.filter((v) => v.seconds);
  if (timed.length >= 4) {
    const mid = median(timed.map((v) => v.seconds));
    const short = timed.filter((v) => v.seconds <= mid), long = timed.filter((v) => v.seconds > mid);
    const k = compare(short, long, (v) => v.avg_pct);
    if (k && Math.abs(k.a - k.b) >= 5) {
      const topHalf = timed.slice().sort((x, y) => y.avg_pct - x.avg_pct).slice(0, Math.max(2, Math.ceil(timed.length / 2)));
      const sug = Math.round(Math.min(maxSec, Math.max(15, mean(topHalf.map((v) => v.seconds)))));
      base.suggested_seconds = sug;
      const shorterWins = k.a > k.b;
      L.push({ key: 'length', kind: 'length', for: ['script'], confidence: c,
        text: `${shorterWins ? 'Shorter' : 'Longer'} videos keep people watching better: up to ${Math.round(mid)} s they keep ${pct(k.a)} of each video on average, longer ones ${pct(k.b)}. The best-kept ones are about ${sug} s long.`,
        prompt: `Length: aim for about ${sug} seconds of narration (about ${Math.round(sug * 2.5)} words) — this channel's best-kept videos are about that long.`,
        evidence: { split_seconds: Math.round(mid), shorter_avg_pct: r1(k.a), longer_avg_pct: r1(k.b), videos: [k.na, k.nb], suggested_seconds: sug } });
    }
  }

  // ---- the hook: the retention curves' first tenth
  const curves = all.map((v) => v.curve).filter(Boolean);
  const avgCurve = averageCurve(curves);
  base.curve = avgCurve;
  if (avgCurve && curves.length >= 2) {
    const early = at(avgCurve, 0.1), half = at(avgCurve, 0.5);
    if (early != null && early < 0.75) {
      L.push({ key: 'hook', kind: 'hook', for: ['script'], confidence: conf(curves.length),
        text: `The opening loses many viewers: on average ${pct((1 - early) * 100)} are gone by the first tenth of a video (${pct(half * 100)} are still there at the half-way point).`,
        prompt: 'Hook: the very first sentence must be the most surprising fact or a direct question, under 12 words — no greeting, no "in this video". This channel loses many viewers in the first seconds.',
        evidence: { watching_at_10pct: r1(early * 100), watching_at_50pct: r1(half * 100), videos: curves.length } });
    }
    // the steepest drop after the opening
    let worst = null;
    for (let i = 3; i < avgCurve.length; i++) { const d = avgCurve[i - 1][1] - avgCurve[i][1]; if (d > 0.06 && (!worst || d > worst.d)) worst = { d, x: avgCurve[i][0] }; }
    if (worst && worst.x < 0.95) {
      const secs = timed.length ? Math.round(mean(timed.map((v) => v.seconds)) * worst.x) : null;
      L.push({ key: 'pacing', kind: 'pacing', for: ['script'], confidence: conf(curves.length),
        text: `Another dip comes about ${pct(worst.x * 100)} of the way in${secs ? ` (around ${secs} s)` : ''}: ${pct(worst.d * 100)} of viewers leave within that twentieth of the video.`,
        prompt: `Pacing: about ${pct(worst.x * 100)} of the way through, put a turn — a new surprising fact, a question or a change of scene — this is where this channel's viewers tend to leave.`,
        evidence: { at_ratio: worst.x, drop_pct: r1(worst.d * 100), videos: curves.length } });
    }
    const hooked = all.filter((v) => v.curve && v.hook_words != null);
    const k = compare(hooked.filter((v) => v.hook_words <= 12), hooked.filter((v) => v.hook_words > 12), (v) => at(v.curve, 0.1));
    if (k && k.a - k.b >= 0.05) {
      L.push({ key: 'hook_short', kind: 'hook', for: ['script'], confidence: conf(hooked.length),
        text: `Short opening sentences work better here: with 12 words or fewer, ${pct(k.a * 100)} are still watching after the first tenth; with longer ones, ${pct(k.b * 100)}.`,
        prompt: 'Keep the first sentence to 12 words or fewer.', evidence: { short_hook: r1(k.a * 100), long_hook: r1(k.b * 100), videos: [k.na, k.nb] } });
    }
  }

  // ---- titles: questions / numbers vs views per day
  for (const [key, test, yes, no] of [['title_question', (v) => v.question, 'phrased as a question', 'not phrased as a question'], ['title_number', (v) => v.number, 'with a number in them', 'without a number']]) {
    const k = compare(all.filter(test), all.filter((v) => !test(v)), (v) => v.per_day);
    if (!k || Math.min(k.a, k.b) <= 0) continue;
    const ratio = k.a / k.b;
    if (ratio >= 1.3 || ratio <= 1 / 1.3) {
      const better = ratio >= 1.3;
      L.push({ key, kind: 'title', for: ['metadata'], confidence: conf(n),
        text: `Titles ${better ? yes : no} get ${r1(better ? ratio : 1 / ratio)}× the views per day (${r1(better ? k.a : k.b)} vs ${r1(better ? k.b : k.a)}).`,
        prompt: `Title: ${better ? `prefer a title ${yes}` : `prefer a title ${no}`} — on this channel those get about ${r1(better ? ratio : 1 / ratio)}× the views per day (still honest: the video must deliver it).`,
        evidence: { with: r1(k.a), without: r1(k.b), videos: [k.na, k.nb] } });
    }
  }

  // ---- publish time of day
  const byBucket = {};
  for (const v of all) if (v.bucket) (byBucket[v.bucket] = byBucket[v.bucket] || []).push(v);
  const buckets = Object.entries(byBucket).filter(([, l]) => l.length >= 2).map(([b, l]) => ({ b, m: mean(l.map((v) => v.per_day)), n: l.length }));
  if (buckets.length >= 2) {
    buckets.sort((x, y) => y.m - x.m);
    const top = buckets[0], rest = mean(buckets.slice(1).map((x) => x.m));
    if (rest > 0 && top.m / rest >= 1.3) {
      L.push({ key: 'time', kind: 'time', for: [], confidence: conf(n),
        text: `Videos that go public in the ${top.b} get ${r1(top.m / rest)}× the views per day of the other times (${top.n} videos). Consider moving the channel's publishing time (📡 Channels → Time) — it isn't changed for you.`,
        prompt: '', evidence: { best: top.b, per_day: r1(top.m), others: r1(rest), videos: top.n } });
    }
  }

  // ---- topics: more like the best, fewer like the worst
  if (base.best.length >= 2) {
    L.push({ key: 'topics', kind: 'topic', for: ['ideas', 'script'], confidence: c,
      text: `Your best videos so far: ${base.best.map((b) => `“${b.title}” (${pct(b.avg_pct)} kept, ${b.per_day} views a day)`).join('; ')}.${base.worst.length ? ` Weakest: ${base.worst.map((b) => `“${b.title}”`).join(', ')}.` : ''}`,
      prompt: `Topics that worked best on this channel: ${base.best.map((b) => `“${b.title}”`).join(', ')}.${base.worst.length ? ` Topics that did poorly: ${base.worst.map((b) => `“${b.title}”`).join(', ')}.` : ''} Lean towards what worked (never repeat it).`,
      evidence: { best: base.best, worst: base.worst } });
  }
  return base;
}

/** The lines fed to the AI for one prompt kind ('script' | 'ideas' | 'metadata'). */
function promptLines(lessons, kind) {
  return (Array.isArray(lessons) ? lessons : []).filter((l) => l && l.prompt && Array.isArray(l.for) && l.for.includes(kind)).map((l) => l.prompt).slice(0, 6);
}

module.exports = { computeLessons, promptLines, features, averageCurve, at, MIN_VIDEOS, MIN_AGE_DAYS };
