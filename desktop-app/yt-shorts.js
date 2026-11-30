'use strict';
/*
 * yt-shorts.js — ✂ one long video → 3–5 Shorts.
 *   1. the best moments: runs of whole scenes that fit a Short (15–58 s), the strongest hook first — picked by the
 *      channel's writer AI when one is free (it reads the scenes and their lengths), else by plain rules (a question,
 *      a number, "why / how / never / most …", on-screen text). The answer is checked: whole scenes, in range,
 *      no overlap, the right length.
 *   2. each moment is made again from the long video's OWN files (its narration and pictures / clips — not a
 *      cut of the finished 16:9 video): every picture is re-framed to 9:16 ("fill": the whole picture over a blurred
 *      copy of itself, or "crop": the centre), and yt-media.js puts the Short together with big Shorts captions,
 *      the brand kit and the key-moment cards.
 *   3. each Short becomes an episode of its own (the same channel, or the Shorts channel the setting names) and
 *      waits in ✔ Review like any other: its own title, "#Shorts", a line pointing to the full video (the link is
 *      filled in once the long video is on YouTube). Nothing is uploaded without the user's approval.
 * Logs: ids, counts, seconds, codes — never a script or a title.
 */
const fs = require('fs');
const path = require('path');

const REFRAME = Object.freeze(['fill', 'crop']);
const DEFAULT = Object.freeze({ enabled: true, auto: false, count: 3, reframe: 'fill', min_seconds: 15, max_seconds: 58, captions: true, channel_id: '' });
const FULL_PENDING = 'The full video is on the channel.';
const HOOK = /\b(why|how|what if|secret|never|most|biggest|largest|smallest|fastest|only|first|worst|best|strange|weird|surprising|actually|imagine|nobody|no one|you)\b/i;
const r3 = (n) => Math.round(n * 1000) / 1000;
const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } };
const fileOf = (x) => (x && typeof x === 'object' ? x.path : x) || '';
const clean = (t, n) => String(t || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const firstSentence = (t) => { const m = String(t || '').match(/^[^.!?]*[.!?]?/); return m ? m[0] : ''; };

function normSettings(s) {
  const o = s && typeof s === 'object' ? s : {};
  const min = Math.max(10, Math.min(45, Number(o.min_seconds) || DEFAULT.min_seconds));
  return {
    enabled: o.enabled !== false, auto: o.auto === true,
    count: Math.max(1, Math.min(5, Math.round(Number(o.count) || DEFAULT.count))),
    reframe: REFRAME.includes(o.reframe) ? o.reframe : DEFAULT.reframe,
    min_seconds: min, max_seconds: Math.max(min + 5, Math.min(59, Number(o.max_seconds) || DEFAULT.max_seconds)),
    captions: o.captions !== false, channel_id: /^ch-[a-z0-9-]{4,60}$/.test(String(o.channel_id || '')) ? String(o.channel_id) : '',
  };
}

// ------------------------------------------------------------------ the moments
/** Each scene's length in the long video (from its assembly; else from the narration). */
function sceneSeconds(ep) {
  const f = ep.files || {}; const scenes = (ep.script && ep.script.scenes) || [];
  return scenes.map((s, i) => {
    const a = Number(f.scene_seconds && f.scene_seconds[i]); if (a > 0) return a;
    const v = Number(f.voice_seconds && f.voice_seconds[i]); if (v > 0) return r3(v + 0.6);
    return r3(String(s.narration || '').split(/\s+/).filter(Boolean).length / 2.5 + 0.6);
  });
}
function hookScore(sc) {
  const first = firstSentence(sc.narration);
  let n = 0;
  if (/\?/.test(first)) n += 2;
  if (HOOK.test(first)) n += 1.5;
  if (/\d/.test(first)) n += 1.5;
  if (sc.onscreen) n += 0.5;
  if (/!/.test(first)) n += 0.5;
  return n;
}
function sceneScore(sc) { const t = String(sc.narration || ''); return (/\d/.test(t) ? 1 : 0) + (HOOK.test(t) ? 1 : 0) + (/\?/.test(t) ? 0.5 : 0) + (sc.onscreen ? 0.5 : 0); }
function titleFor(scenes, longTitle) {
  const on = clean(scenes[0] && scenes[0].onscreen, 80);
  let t = on || clean(firstSentence(scenes[0] && scenes[0].narration).replace(/[.!]+$/, ''), 80);
  if (t.length < 8 && longTitle) t = clean(longTitle, 80);
  if (t === t.toUpperCase() && /[A-Z]/.test(t)) t = t.charAt(0) + t.slice(1).toLowerCase();
  return clean(t, 95) || 'Short';
}
/** Plain rules: every run of whole scenes that fits; the best non-overlapping ones. */
function pickByRules(ep, s, count) {
  const scenes = ep.script.scenes; const secs = sceneSeconds(ep);
  const cands = [];
  for (let i = 0; i < scenes.length; i++) {
    let sum = 0;
    for (let j = i; j < scenes.length; j++) {
      sum += secs[j];
      if (sum > s.max_seconds) break;
      if (sum < s.min_seconds) continue;
      const mid = scenes.slice(i, j + 1).reduce((n, sc) => n + sceneScore(sc), 0) / (j - i + 1);
      cands.push({ from: i, to: j, seconds: r3(sum), score: r3(2 * hookScore(scenes[i]) + mid + sum / 60) });
    }
  }
  cands.sort((a, b) => b.score - a.score || a.from - b.from);
  const out = [];
  for (const c of cands) { if (out.length >= count) break; if (out.some((o) => !(c.to < o.from || c.from > o.to))) continue; out.push(c); }
  return out.sort((a, b) => a.from - b.from).map((c) => Object.assign(c, { title: titleFor(scenes.slice(c.from, c.to + 1), ep.meta && ep.meta.title) }));
}
function momentPrompt(ep, ch, s, count, secs) {
  return [
    `Pick the ${count} best moments of this long YouTube video to re-cut as YouTube Shorts (vertical, ${s.min_seconds}–${s.max_seconds} seconds each).`,
    `Channel: ${ch.name}${ch.niche ? ` — ${ch.niche}` : ''}`, `Video: ${(ep.meta && ep.meta.title) || ep.topic}`,
    'A moment is a run of WHOLE consecutive scenes. It must make sense on its own and start with a strong hook (a question, a surprising fact, a number). Moments must not overlap.',
    `The scenes (number, seconds, narration):\n${ep.script.scenes.map((sc, i) => `${i}. (${Math.round(secs[i])} s) ${String(sc.narration || '').slice(0, 300)}`).join('\n')}`,
    'For each moment give a short honest title for the Short (at most 70 characters, no ALL CAPS, no < or >).',
    'Answer with ONLY a JSON object: {"moments": [{"from": 0, "to": 2, "title": "..."}]}',
  ].join('\n\n');
}
/** The AI's answer, checked; whatever does not fit is dropped (the rules fill the rest). */
function checkAiMoments(obj, ep, s, count) {
  const scenes = ep.script.scenes; const secs = sceneSeconds(ep);
  const out = [];
  for (const m of (obj && Array.isArray(obj.moments) ? obj.moments : [])) {
    const from = Number(m && m.from); const to = Number(m && m.to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= scenes.length) continue;
    const sum = r3(secs.slice(from, to + 1).reduce((n, x) => n + x, 0));
    if (sum < s.min_seconds || sum > s.max_seconds) continue;
    if (out.some((o) => !(to < o.from || from > o.to))) continue;
    out.push({ from, to, seconds: sum, title: clean(m.title, 95) || titleFor(scenes.slice(from, to + 1), ep.meta && ep.meta.title), by: 'ai' });
    if (out.length >= count) break;
  }
  return out;
}
/** What a long episode needs before it can be cut. → [problem] */
function problemsOf(ep, ch) {
  const out = [];
  const scenes = (ep.script && ep.script.scenes) || [];
  const f = ep.files || {};
  if (ch && ch.format === 'shorts' || ep.format === 'shorts') out.push({ code: 'ALREADY_SHORT', message: 'This episode is already a Short.' });
  if (!scenes.length) out.push({ code: 'NO_SCENES', message: 'The episode has no script yet.' });
  else if (scenes.some((_, i) => !exists(fileOf(f.voice && f.voice[i])) || !exists(fileOf(f.visuals && f.visuals[i])))) out.push({ code: 'NEED_FILES', message: 'Some scenes have no narration or picture yet — make the long video first (the Shorts are made from its own files).' });
  return out;
}

// ------------------------------------------------------------------ 9:16
async function reframe(src, dst, kind, mode, deps, signal) {
  const I = require('./yt-media')._internal;
  if (mode === 'crop') { fs.copyFileSync(src, dst); return dst; } // yt-media crops the centre itself
  const bin = I.ffmpegBin(deps, 'shorts');
  const W = 1080; const H = 1920;
  const fc = `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=28:3,eq=brightness=-0.14:saturation=0.85[bg];[0:v]scale=${W}:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1`;
  const args = kind === 'clip'
    ? ['-i', src, '-filter_complex', `${fc},format=yuv420p`, '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', dst]
    : ['-i', src, '-filter_complex', `${fc},format=rgb24`, '-frames:v', '1', dst];
  await I.ff(deps, bin, args, { signal, timeoutMs: kind === 'clip' ? 300000 : 60000 }, 'shorts', 'fit the picture into 9:16');
  return dst;
}

// ------------------------------------------------------------------ the cutter
/** createCutter({ store, pipeline?, ai?, media(), mediaDeps(), log, notify }) → { plan, cut, onEpisode, busy } */
function createCutter(d) {
  const { store } = d;
  const log = d.log || (() => {});
  const media = () => (typeof d.media === 'function' ? d.media() : d.media) || require('./yt-media');
  const mediaDeps = () => (typeof d.mediaDeps === 'function' ? d.mediaDeps() : d.mediaDeps) || {};
  const extras = () => require('./yt-media-extras');
  let chain = Promise.resolve(); const busy = new Set(); const autoTried = new Set();

  async function plan(ep, ch, o = {}) {
    const s = extras().settingsOf(ch).shorts_cut;
    const problems = problemsOf(ep, ch).filter((p) => p.code !== 'NEED_FILES' || !o.ignoreFiles);
    if (problems.some((p) => p.code === 'ALREADY_SHORT' || p.code === 'NO_SCENES')) return { ok: false, error: problems[0].code, message: problems[0].message, problems };
    const count = Math.max(1, Math.min(5, Math.round(Number(o.count) || s.count)));
    let moments = []; let method = 'rules';
    if (o.useAi && d.ai && typeof d.ai.ask === 'function') {
      try {
        const r = await d.ai.ask({ who: ch.writer || 'auto', role: 'writer', prompt: momentPrompt(ep, ch, s, count, sceneSeconds(ep)), signal: o.signal });
        if (r && r.ok) { moments = checkAiMoments(require('./yt-pipeline').parseJson(r.text), ep, s, count); if (moments.length) method = 'ai'; }
      } catch (_) { moments = []; }
    }
    if (moments.length < count) for (const m of pickByRules(ep, s, count)) { if (moments.length >= count) break; if (!moments.some((x) => !(m.to < x.from || m.from > x.to))) moments.push(m); }
    moments.sort((a, b) => a.from - b.from);
    const secs = sceneSeconds(ep);
    for (const m of moments) { m.start = r3(secs.slice(0, m.from).reduce((n, x) => n + x, 0)); m.scenes = m.to - m.from + 1; }
    const out = { ok: true, moments, method, settings: s, problems };
    if (!moments.length) Object.assign(out, { ok: false, error: 'NO_MOMENTS', message: `No run of whole scenes fits a Short (${s.min_seconds}–${s.max_seconds} s).` });
    return out;
  }

  async function cutOne(long, ch, target, s, m, k) {
    const M = media(); const deps = mediaDeps();
    const r = store.createEpisode(target.id, { topic: m.title, origin: 'shorts' });
    if (!r.ok) throw Object.assign(new Error(r.message), { code: r.error });
    const id = r.episode.id; const dir = r.episode.dir;
    try {
      const lf = long.files || {};
      const scenes = []; const voice = []; const voiceSec = []; const visuals = []; const kinds = [];
      for (let i = m.from; i <= m.to; i++) {
        const n = i - m.from;
        const sc = long.script.scenes[i];
        scenes.push({ narration: sc.narration, visual: sc.visual, onscreen: sc.onscreen || '' });
        const v = fileOf(lf.voice[i]);
        const vd = path.join(dir, `voice-${String(n).padStart(3, '0')}${path.extname(v) || '.wav'}`);
        fs.copyFileSync(v, vd); voice.push(vd); voiceSec.push(Number(lf.voice_seconds && lf.voice_seconds[i]) || null);
        const pic = fileOf(lf.visuals[i]);
        const kind = (lf.visual_kinds && lf.visual_kinds[i]) || (/\.(mp4|webm|mov|mkv|m4v|gif)$/i.test(pic) ? 'clip' : 'picture');
        const ext = s.reframe === 'crop' ? (path.extname(pic) || '.png') : kind === 'clip' ? '.mp4' : '.png';
        const out = path.join(dir, `${kind === 'clip' ? 'clip' : 'visual'}-${String(n).padStart(3, '0')}${ext}`);
        visuals.push(await reframe(pic, out, kind, s.reframe, deps, d.signal)); kinds.push(kind);
      }
      const ownCards = Array.isArray(long.key_cards) ? long.key_cards.slice(m.from, m.to + 1) : undefined;
      store.updateEpisode(id, (e) => {
        e.format = 'shorts';
        e.script = { title: m.title, writer: long.script.writer || null, scenes, review: long.script.review || null };
        e.files = Object.assign({}, e.files, { voice, voice_seconds: voiceSec, visuals, visual_kinds: kinds });
        if (ownCards) e.key_cards = ownCards;
        e.derived_from = { id: long.id, from: m.from, to: m.to, start: m.start, seconds: m.seconds, by: m.by || 'rules' };
        const t = new Date().toISOString();
        e.steps = { idea: { done_at: t, source: 'shorts' }, script: { done_at: t, source: 'shorts' }, voice: { done_at: t }, visuals: { done_at: t } };
        e.state = 'visuals';
        return e;
      });
      const ep = store.getEpisode(id);
      const shortCh = Object.assign({}, target, { format: 'shorts' });
      const a = await M.assembleVideoDetailed(ep, { channel: shortCh, dir, format: 'shorts', captions: s.captions, intro: false, outro: false, title: m.title,
        music: target.music && target.music.file ? target.music.file : null, musicVolume: target.music ? target.music.volume : undefined, signal: d.signal }, deps);
      const thumbsFrom = [fileOf(lf.visuals[m.from])].filter((p) => exists(p) && !/\.(mp4|webm|mov|mkv|m4v|gif)$/i.test(p));
      const th = await M.makeThumbnailsDetailed(ep, { channel: target, dir, count: 2, text: m.title, pictures: thumbsFrom, generate: false, judge: false, signal: d.signal }, deps);
      const lm = long.meta || {};
      const full = long.youtube && long.youtube.url ? `Full video: ${long.youtube.url}` : FULL_PENDING;
      let description = [clean(scenes.map((x) => x.narration).join(' '), 300), full, '#Shorts'].join('\n\n');
      while (Buffer.byteLength(description, 'utf8') > 4900) description = description.slice(0, -100);
      store.updateEpisode(id, (e) => {
        const t = new Date().toISOString();
        e.files = Object.assign({}, e.files, { video: a.path, video_seconds: a.seconds, scene_seconds: (a.scenes || []).map((x) => x.seconds), thumbnails: th.paths, thumbnail: th.paths[0] });
        e.meta = Object.assign({}, e.meta, { title: clean(m.title, 100), description, tags: (lm.tags || []).slice(0, 15), category: lm.category || e.meta.category, madeForKids: typeof lm.madeForKids === 'boolean' ? lm.madeForKids : e.meta.madeForKids, syntheticMedia: lm.syntheticMedia !== false, playlist: '', language: lm.language || e.meta.language, by: 'shorts' });
        e.steps = Object.assign({}, e.steps, { assemble: { done_at: t }, thumbnail: { done_at: t }, metadata: { done_at: t, source: 'shorts' } });
        e.state = 'metadata';
        return e;
      });
      if (d.pipeline && typeof d.pipeline.run === 'function') await d.pipeline.run(id, { until: 'review' });
      else store.updateEpisode(id, { state: 'review' });
      log('yt-shorts', { id, from: long.id, n: k + 1, scenes: m.to - m.from + 1, seconds: a.seconds, reframe: s.reframe });
      return id;
    } catch (e) {
      store.addError(id, 'assemble', String((e && e.code) || 'SHORTS_FAILED').slice(0, 60), String((e && e.message) || 'The Short could not be made.').slice(0, 300));
      store.updateEpisode(id, { state: 'failed' });
      throw e;
    }
  }

  /** Make the Shorts of a long episode (one cut at a time). → { ok, episodes: [ids], failed, method } */
  function cut(longId, o = {}) {
    const job = chain.then(async () => {
      const long = store.getEpisode(longId);
      if (!long) return { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
      const ch = store.getChannel(long.channel_id);
      const problems = problemsOf(long, ch);
      if (problems.length) { store.updateEpisode(longId, (e) => { e.shorts_cut = Object.assign({}, e.shorts_cut || {}, { at: new Date().toISOString(), error: problems[0].code }); return e; }); return { ok: false, error: problems[0].code, message: problems[0].message }; }
      const s = extras().settingsOf(ch).shorts_cut;
      const target = (s.channel_id && store.getChannel(s.channel_id)) || ch;
      busy.add(longId);
      try {
        const p = await plan(long, ch, { count: o.count, useAi: o.useAi !== false });
        if (!p.ok) { store.updateEpisode(longId, (e) => { e.shorts_cut = { at: new Date().toISOString(), error: p.error }; return e; }); return p; }
        const ids = []; const failed = [];
        for (let k = 0; k < p.moments.length; k++) {
          try { ids.push(await cutOne(long, ch, target, s, p.moments[k], k)); }
          catch (e) { failed.push({ code: String((e && e.code) || 'SHORTS_FAILED'), message: String((e && e.message) || '').slice(0, 200) }); log('yt-shorts', { from: longId, n: k + 1, code: String((e && e.code) || 'SHORTS_FAILED').slice(0, 40), severity: 'warn' }); if (e && e.code === 'CANCELLED') break; }
        }
        store.updateEpisode(longId, (e) => { e.shorts_cut = { at: new Date().toISOString(), ids: ((e.shorts_cut && e.shorts_cut.ids) || []).concat(ids), method: p.method, failed: failed.length || undefined }; return e; });
        if (d.notify) d.notify(ids.length ? `✂ ${ids.length} Short${ids.length === 1 ? '' : 's'} made from a long video — they wait in ✔ Review.` : `✂ The Shorts could not be made: ${(failed[0] && failed[0].message) || 'unknown'}`);
        return { ok: ids.length > 0, episodes: ids, failed, method: p.method, error: ids.length ? undefined : (failed[0] && failed[0].code) || 'SHORTS_FAILED', message: ids.length ? `${ids.length} Short${ids.length === 1 ? '' : 's'} made — they wait in ✔ Review.` : (failed[0] && failed[0].message) || 'The Shorts could not be made.' };
      } finally { busy.delete(longId); }
    });
    chain = job.catch(() => {});
    return job;
  }

  /** Store events: "auto" cuts a long episode once it is ready; the full-video link goes into its Shorts. */
  function onEpisode(id) {
    let ep; try { ep = store.getEpisode(id); } catch (_) { return; }
    if (!ep || ep.derived_from) return;
    const ch = store.getChannel(ep.channel_id);
    if (!ch) return;
    if (ep.shorts_cut && Array.isArray(ep.shorts_cut.ids) && ep.youtube && ep.youtube.url && ep.shorts_cut.linked !== ep.youtube.url) {
      const url = ep.youtube.url;
      store.updateEpisode(id, (e) => { e.shorts_cut = Object.assign({}, e.shorts_cut, { linked: url }); return e; });
      for (const sid of ep.shorts_cut.ids) {
        store.updateEpisode(sid, (e) => { if (!e.youtube && e.meta && typeof e.meta.description === 'string' && e.meta.description.includes(FULL_PENDING)) e.meta.description = e.meta.description.replace(FULL_PENDING, `Full video: ${url}`); return e; });
      }
    }
    const s = extras().settingsOf(ch).shorts_cut;
    if (!s.enabled || !s.auto || ch.format === 'shorts' || ep.format === 'shorts' || ep.shorts_cut || autoTried.has(id) || busy.has(id)) return;
    if (!['review', 'approved', 'scheduled', 'published'].includes(ep.state)) return;
    autoTried.add(id);
    cut(id, {}).catch(() => {});
  }
  return { plan, cut, onEpisode, busy: () => [...busy] };
}

module.exports = { normSettings, createCutter, sceneSeconds, pickByRules, checkAiMoments, momentPrompt, hookScore, problemsOf, reframe, DEFAULT, FULL_PENDING };
