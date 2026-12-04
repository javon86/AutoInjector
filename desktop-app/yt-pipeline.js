'use strict';
/*
 * yt-pipeline.js — 📺 YouTube: one episode from idea to upload, step by step.
 *
 *   idea → script → voice → visuals → assemble → thumbnail → metadata → review → upload
 *
 * Every step saves its result into the episode (yt-store.js) before the next one starts, and a step that was
 * already done is skipped — so a restart, a crash or ⏹ Stop loses at most the scene being made. Voice and
 * pictures are saved scene by scene (a restart carries on at the next scene).
 *
 *   • idea / script / metadata are written by the AIs AutoInjector already drives (deps.ai.ask: the ChatGPT /
 *     Claude / Gemini panes through the same send-and-capture path 🎩 Alfred's ask_ai uses, or Alfred's local
 *     model); the script is then checked by a SECOND AI (facts flagged, the hook in the first seconds, the length
 *     fits the format) and by plain rules here (length, scenes, no repeat of an earlier episode).
 *   • voice / visuals / assemble / thumbnail are yt-media.js (deps.media: makeVoice, makeVisual, assembleVideo,
 *     makeThumbnails, probeMedia) with deps.mediaDeps() = { voice, images, video, ffmpegPath, log }.
 *   • review: "Show me first" (the default) waits for you; "Publish for me" approves by itself when every check
 *     passes (the same checks you get).
 *   • upload: yt-upload.js (deps.uploader: status, upload, setThumbnail, addToPlaylist, exportOnly). Not
 *     connected → "Export only": the MP4 + thumbnail + metadata are saved in the channel's folder.
 *
 * Pure Node, no Electron; everything outside is injected. Logs carry ids, steps, codes and numbers only — never a
 * script, a title, a prompt or a token.
 */
const fs = require('fs');
const path = require('path');
const storeLib = require('./yt-store');
const { extractJsonObject } = require('./openai-client');
const smartJson = require('./smart-json');

const { STEPS, STATE_AFTER } = storeLib;
const WORDS_PER_SECOND = 2.5; // a calm narration voice: ~150 words a minute
const THUMB_MAX_BYTES = 2 * 1024 * 1024;
const STATE_BEFORE = Object.freeze({ idea: 'idea', script: 'idea', voice: 'script', visuals: 'voice', assemble: 'visuals', thumbnail: 'assembled', metadata: 'thumbnail', review: 'metadata', upload: 'approved' });
const STEP_ORDER = Object.freeze(STEPS.reduce((m, s, i) => { m[s] = i; return m; }, {}));
// remake a part → the first step that has to run again
const REMAKE = Object.freeze({ idea: 'idea', topic: 'idea', script: 'script', voice: 'voice', visuals: 'visuals', visual: 'visuals', pictures: 'visuals', video: 'assemble', assemble: 'assemble', thumbnail: 'thumbnail', metadata: 'metadata' });

class StepError extends Error {
  constructor(code, message, extra) { super(message); this.code = code; Object.assign(this, extra || {}); }
}
const say = (code, message, extra) => new StepError(code, message, extra);

// ------------------------------------------------------------------ helpers
function parseJson(text) {
  const obj = extractJsonObject(text);
  if (obj && typeof obj === 'object') return obj;
  const s = String(text || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { const r = smartJson.parseJsonLenient(s.slice(a, b + 1)); if (r.ok && r.value && typeof r.value === 'object') return r.value; }
  return null;
}
function wordCount(t) { return String(t || '').trim().split(/\s+/).filter(Boolean).length; }
function budget(channel) {
  const secs = channel.format === 'shorts' ? Math.min(60, channel.target_seconds || 50) : (channel.target_seconds || 480);
  const words = Math.round(secs * WORDS_PER_SECOND);
  const scenes = channel.format === 'shorts' ? { min: 3, max: 8 } : { min: Math.max(4, Math.round(secs / 45)), max: Math.min(60, Math.max(8, Math.round(secs / 15))) };
  return { secs, words, maxWords: Math.round(words * 1.15), minWords: Math.round(words * 0.5), scenes };
}
function fmtClock(sec) { const s = Math.max(0, Math.round(sec)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`; }
function exists(p) { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } }
function sizeOf(p) { try { return fs.statSync(p).size; } catch (_) { return -1; } }
function pathOf(r) { return typeof r === 'string' ? r : r && typeof r === 'object' ? (r.path || r.file || null) : null; }
function cleanText(t, max) { return String(t || '').replace(/[<>]/g, '').replace(/\s+\n/g, '\n').trim().slice(0, max); }
function firstSentence(t) { const m = String(t || '').match(/^[^.!?]*[.!?]?/); return m ? m[0] : ''; }

/** Plain rules a script must pass before a second AI sees it (and after). → [issue] */
function checkScript(scenes, channel) {
  const b = budget(channel);
  const issues = [];
  if (!Array.isArray(scenes) || !scenes.length) return [{ code: 'NO_SCENES', message: 'The script has no scenes.' }];
  const total = scenes.reduce((n, s) => n + wordCount(s.narration), 0);
  if (total > b.maxWords) issues.push({ code: 'TOO_LONG', message: `The narration is ${total} words; this format fits about ${b.words} (${b.secs} s).` });
  if (total < b.minWords) issues.push({ code: 'TOO_SHORT', message: `The narration is only ${total} words; this format wants about ${b.words}.` });
  if (scenes.length > b.scenes.max) issues.push({ code: 'TOO_MANY_SCENES', message: `${scenes.length} scenes; at most ${b.scenes.max} for this length.` });
  if (wordCount(firstSentence(scenes[0].narration)) > 22) issues.push({ code: 'SLOW_HOOK', message: 'The first sentence is long — the hook should land in the first seconds.' });
  if (scenes.some((s) => !s.visual)) issues.push({ code: 'NO_VISUAL', message: 'A scene has no picture description.' });
  return issues;
}
/** Every check before an upload (the same for "Show me first" and "Publish for me"). */
function preflight(ep, channel, { now = Date.now, uploaded = [], extensions = [] } = {}) {
  const problems = [], warnings = [];
  for (const x of extensions) { if (typeof x.preflight !== 'function') continue; try { const r = x.preflight(ep, channel) || {}; problems.push(...(r.problems || [])); warnings.push(...(r.warnings || [])); } catch (_) {} } // 🔎 facts, 🧩 series …
  const m = ep.meta || {};
  const f = ep.files || {};
  if (!exists(f.video)) problems.push({ code: 'NO_VIDEO', message: 'The video file is missing.' });
  if (!exists(f.thumbnail)) problems.push({ code: 'NO_THUMBNAIL', message: 'The thumbnail is missing.' });
  else if (sizeOf(f.thumbnail) > THUMB_MAX_BYTES) problems.push({ code: 'THUMB_TOO_BIG', message: 'The thumbnail is over 2 MB (YouTube\'s limit).' });
  const title = String(m.title || '');
  if (!title.trim()) problems.push({ code: 'NO_TITLE', message: 'The video has no title.' });
  if (title.length > 100) problems.push({ code: 'TITLE_TOO_LONG', message: `The title is ${title.length} characters; YouTube allows 100.` });
  if (/[<>]/.test(title + (m.description || ''))) problems.push({ code: 'ANGLE_BRACKETS', message: 'Titles and descriptions can\'t contain < or >.' });
  if (Buffer.byteLength(String(m.description || ''), 'utf8') > 5000) problems.push({ code: 'DESCRIPTION_TOO_LONG', message: 'The description is over 5000 bytes.' });
  const tagChars = (m.tags || []).reduce((n, t) => n + String(t).length + (/\s/.test(t) ? 2 : 0), 0) + Math.max(0, (m.tags || []).length - 1);
  if (tagChars > 500) problems.push({ code: 'TAGS_TOO_LONG', message: 'The tags are over YouTube\'s 500-character limit.' });
  if (typeof m.madeForKids !== 'boolean') problems.push({ code: 'KIDS_UNSET', message: 'Say whether the video is made for kids.' });
  if (m.syntheticMedia !== true) warnings.push({ code: 'SYNTHETIC_OFF', message: 'The "altered or synthetic content" label is off — YouTube asks for it when realistic AI pictures, voices or video are shown.' });
  if ((ep.format || (channel && channel.format)) === 'shorts' && Number(f.video_seconds) > 60.5) problems.push({ code: 'SHORTS_TOO_LONG', message: `The Short is ${Math.round(f.video_seconds)} s; keep it at 60 s or less.` });
  if (ep.script && ep.script.review && ep.script.review.same_ai) warnings.push({ code: 'SAME_REVIEWER', message: 'No second AI was free, so the script was reviewed by the AI that wrote it — check the facts yourself.' });
  if (ep.publish_at && Date.parse(ep.publish_at) < now() + 15 * 60000) warnings.push({ code: 'PUBLISH_TIME_PASSED', message: 'The publish time has passed (or is in under 15 minutes) — it will go public right after the upload.' });
  if (title && uploaded.some((u) => u.id !== ep.id && u.title && storeLib.sameTopic(u.title, title))) warnings.push({ code: 'SIMILAR_TITLE', message: 'An earlier video of this channel has a very similar title.' });
  return { ok: !problems.length, problems, warnings };
}
/** YouTube chapters: first at 0:00, at least three, each at least 10 s. → text or '' */
function chapters(scenes, seconds, offset = 0) {
  if (!Array.isArray(seconds) || seconds.length !== scenes.length || scenes.length < 3) return '';
  const out = [];
  let t = offset, last = -Infinity;
  scenes.forEach((s, i) => {
    const label = (s.onscreen || firstSentence(s.narration)).replace(/[<>\n]/g, ' ').trim().slice(0, 60);
    if (!out.length || t - last >= 10) { out.push(`${fmtClock(out.length ? t : 0)} ${label || `Part ${out.length + 1}`}`); last = out.length === 1 ? 0 : t; }
    t += Number(seconds[i]) || 0;
  });
  return out.length >= 3 ? out.join('\n') : '';
}
function joinTags(lists) {
  const seen = new Set(); const out = []; let chars = 0;
  for (const t of [].concat(...lists)) {
    const tag = String(t || '').replace(/[<>,#]/g, '').trim().slice(0, 30);
    const k = tag.toLowerCase();
    if (!tag || seen.has(k)) continue;
    const cost = tag.length + (/\s/.test(tag) ? 2 : 0) + (out.length ? 1 : 0);
    if (chars + cost > 480) break;
    seen.add(k); out.push(tag); chars += cost;
  }
  return out;
}
function channelBrief(ch) {
  const lines = [`Channel: ${ch.name}`];
  if (ch.niche) lines.push(`Niche: ${ch.niche}`);
  if (ch.audience) lines.push(`Audience: ${ch.audience}`);
  if (ch.tone) lines.push(`Tone: ${ch.tone}`);
  lines.push(`Language: ${ch.language}`);
  return lines.join('\n');
}
function formatLine(ch) {
  const b = budget(ch);
  return ch.format === 'shorts'
    ? `Format: a YouTube Short (vertical 9:16), at most 60 seconds — about ${b.words} words of narration in total, ${b.scenes.min}–${b.scenes.max} scenes.`
    : `Format: a landscape (16:9) YouTube video of about ${Math.round(b.secs / 60)} minutes — about ${b.words} words of narration, ${b.scenes.min}–${b.scenes.max} scenes.`;
}

// ------------------------------------------------------------------ prompts (sent to the AIs; never logged)
const PROMPTS = {
  ideas(ch, earlier, n, extra) {
    return [
      `Suggest ${n} fresh video topics for a faceless YouTube channel.`, channelBrief(ch), formatLine(ch),
      earlier.length ? `Do NOT repeat or closely re-word any of these earlier topics:\n- ${earlier.slice(-60).join('\n- ')}` : '',
      ...(extra || []), // 📈 Insight: what this channel's numbers say
      'Each topic: specific, true to the niche, interesting from the first second. No clickbait that the video can\'t deliver.',
      'Answer with ONLY a JSON object: {"topics": ["...", "..."]}',
    ].filter(Boolean).join('\n\n');
  },
  script(ch, topic, opts = {}) {
    return [
      'You write the narration script for a faceless YouTube video (a voice reads it over pictures).', channelBrief(ch), formatLine(ch), `Topic: ${topic}`,
      'Rules: start with a hook in the very first sentence (the first 3 seconds decide if people stay). Every fact must be true and checkable — if you are not sure, leave it out. No made-up quotes, no claims about real people you can\'t back up. Original wording only.',
      'Split it into scenes. Each scene has: "narration" (the words spoken), "visual" (a picture prompt for Stable Diffusion: subject, setting, light, style — no words or letters in the picture), "onscreen" (at most 6 words shown on screen, or "").',
      ch.visual && ch.visual.style ? `The pictures' style: ${ch.visual.style}` : '',
      ...(Array.isArray(opts.extra) ? opts.extra : []), // the content extensions (series, story bible, remix source …) + 📈 Insight's lessons and topic research
      opts.fix ? `Fix these problems from the review:\n- ${opts.fix.join('\n- ')}` : '',
      opts.note ? `The channel owner asks: ${opts.note}` : '',
      opts.different ? 'An earlier episode had a very similar script — write this one with a clearly different angle and wording.' : '',
      'Answer with ONLY a JSON object: {"title": "a short working title", "scenes": [{"narration": "...", "visual": "...", "onscreen": "..."}]}',
    ].filter(Boolean).join('\n\n');
  },
  review(ch, topic, scenes, extra) {
    const b = budget(ch);
    const more = Array.isArray(extra) ? extra.filter(Boolean) : []; // 🪪 the channel's key facts (continuity) — yt-profile.js
    return [
      'You are the second reviewer of a script for a faceless YouTube video. Be strict and short.', channelBrief(ch), formatLine(ch), `Topic: ${topic}`,
      `Check: (1) facts — list every claim that may be wrong or needs a source; (2) the hook — does the first sentence make a viewer stay?; (3) the length — does it fit ${b.secs} seconds (about ${b.words} words)?; (4) anything misleading, harmful or against YouTube's rules.`,
      ...more,
      'If anything must change, give the corrected scenes (same shape). If it is fine, give "scenes": [].',
      `Answer with ONLY a JSON object: {"ok": true|false, "hook_ok": true|false, "length_ok": true|false, "flagged_facts": ["..."], "issues": ["..."], "scenes": []${more.length ? ', "contradictions": [{"fact": 1, "says": "..."}]' : ''}}`,
      `The script:\n${JSON.stringify({ scenes })}`,
    ].join('\n\n');
  },
  metadata(ch, ep, extra) {
    return [
      'Write the YouTube title, description and tags for this video.', channelBrief(ch), formatLine(ch), `Topic: ${ep.topic}`,
      ...(extra || []), // 📈 Insight: what titles work on this channel
      ch.meta_style.title ? `Title style: ${ch.meta_style.title}` : '',
      ch.meta_style.description ? `Description style: ${ch.meta_style.description}` : '',
      'Rules: the title is honest (the video delivers it), at most 70 characters, no ALL CAPS, no < or >. The description: 2–4 short sentences about what the viewer learns, no < or >, no links. 8–15 tags.',
      `The narration:\n${(ep.script.scenes || []).map((s) => s.narration).join(' ').slice(0, 6000)}`,
      'Answer with ONLY a JSON object: {"title": "...", "description": "...", "tags": ["..."]}',
    ].filter(Boolean).join('\n\n');
  },
};

// ------------------------------------------------------------------ the pipeline
function createYtPipeline(deps) {
  const { store } = deps;
  const log = deps.log || (() => {});
  const now = deps.now || Date.now;
  const notify = deps.notify || (() => {});
  // 🎩 Alfred's episode notices (yt-notices.js on the upload branch): review / uploaded / scheduled / published / failed
  const episodeEvent = (type, ep, error) => { try { if (deps.onEpisodeEvent) deps.onEpisodeEvent(type, ep, error || null); } catch (_) {} };
  const media = () => (typeof deps.media === 'function' ? deps.media() : deps.media) || null;
  const uploader = () => (typeof deps.uploader === 'function' ? deps.uploader() : deps.uploader) || null;
  const mediaDeps = () => (typeof deps.mediaDeps === 'function' ? deps.mediaDeps() : deps.mediaDeps) || {};
  const queue = []; // [{ id, opts, resolve }]
  let running = null; // { id, step, controller, started }
  const progress = new Map(); // id -> { step, done, total, note }

  // the content extensions (yt-content.js: facts, series, pronunciation, story, debate, remix) — each hook optional:
  // idea · scriptPrompt · reviewPrompt · writeScript · afterScript · voiceScene · metadata · preflight · holdAuto · channelFor
  const exts = () => (Array.isArray(deps.extensions) ? deps.extensions : []);
  async function hookLines(name, ...a) { const out = []; for (const x of exts()) if (typeof x[name] === 'function') out.push(...[].concat((await x[name](...a)) || [])); return out.filter(Boolean); }
  function setProgress(id, p) { progress.set(id, Object.assign({ at: now() }, p)); try { deps.onProgress && deps.onProgress(id, progress.get(id)); } catch (_) {} }

  async function ask(role, who, prompt, signal, avoid) {
    if (!deps.ai || typeof deps.ai.ask !== 'function') throw say('NO_AI', 'No AI is connected to write with (turn on a ChatGPT / Claude / Gemini pane, or set up 🎩 Alfred\'s local AI).');
    const r = await deps.ai.ask({ who: who || 'auto', role, prompt, signal, avoid });
    if (signal && signal.aborted) throw say('CANCELLED', 'Stopped.');
    if (!r || !r.ok) throw say(r && r.error === 'CANCELLED' ? 'CANCELLED' : 'AI_FAILED', r && (r.say || r.message) ? `The AI could not answer: ${r.say || r.message}` : 'The AI could not answer just now (it will be tried again).', { aiCode: r && r.error });
    return r;
  }

  /** 📈 Insight (yt-insight.js): extra prompt blocks for 'ideas' | 'script' | 'metadata'. Never fails a step. */
  async function insightContext(kind, ep, ch, ctx) {
    const ins = typeof deps.insight === 'function' ? deps.insight() : deps.insight;
    if (!ins || typeof ins.context !== 'function') return [];
    try { const r = await ins.context(kind, ep, ch, { signal: ctx.signal, progress: (note) => setProgress(ep.id, { step: kind === 'ideas' ? 'idea' : kind, note }) }); return Array.isArray(r) ? r.filter(Boolean).map(String) : []; }
    catch (e) { if ((e && e.code === 'CANCELLED') || (ctx.signal && ctx.signal.aborted)) throw say('CANCELLED', 'Stopped.'); log('yt-insight', { id: ep.id, step: kind, outcome: 'context-failed', severity: 'warn' }); return []; }
  }

  // ---------------- the steps
  const steps = {
    async idea(ep, ch, ctx) {
      for (const x of exts()) if (typeof x.idea === 'function') { const r = await x.idea(ep, ch, ctx); if (r && r.topic) return r; } // a series part, the next story episode, a remix
      if (ep.topic && !store.isDuplicateTopic(ch.id, ep.topic, ep.id)) return { topic: ep.topic };
      const earlier = store.history(ch.id, ep.id).map((h) => h.topic).filter(Boolean);
      const fromList = (ch.topics || []).find((t) => !store.isDuplicateTopic(ch.id, t, ep.id));
      if (fromList) return { topic: fromList, source: 'list' };
      const r = await ask('writer', ch.writer, PROMPTS.ideas(ch, earlier, 6, await insightContext('ideas', ep, ch, ctx)), ctx.signal);
      const obj = parseJson(r.text);
      const list = obj && Array.isArray(obj.topics) ? obj.topics.map((t) => String(t || '').trim().slice(0, 200)).filter(Boolean) : [];
      const pick = list.find((t) => !store.isDuplicateTopic(ch.id, t, ep.id));
      if (!pick) throw say(list.length ? 'ONLY_REPEATS' : 'BAD_AI_ANSWER', list.length ? 'The AI only suggested topics this channel already did.' : 'The AI\'s answer had no topics in it.');
      return { topic: pick, source: 'ai', who: r.who };
    },

    async script(ep, ch, ctx) {
      if (typeof deps.writeScript === 'function') { const own = await deps.writeScript(ep, ch, ctx); if (own) return own; } // 📖 a book episode's own script (yt-book.js)
      const hist = store.history(ch.id, ep.id).filter((h) => h.script);
      const tooSimilar = (scenes) => hist.some((h) => storeLib.scriptOverlap(h.script, scenes.map((s) => s.narration).join(' ')) >= 0.35);
      // the prompt extras, worked out once (only when the AI writes the script, not for a custom writer below):
      // the content extensions' blocks (series plan, story bible, remix source …) then 📈 Insight's lessons + research
      let promptExtra = null;
      const write = async (opts) => {
        if (!promptExtra) promptExtra = (await hookLines('scriptPrompt', ep, ch, ctx)).concat(await insightContext('script', ep, ch, ctx));
        const r = await ask('writer', ch.writer, PROMPTS.script(ch, ep.topic, Object.assign({ extra: promptExtra }, opts)), ctx.signal);
        const obj = parseJson(r.text);
        const scenes = (obj && Array.isArray(obj.scenes) ? obj.scenes : []).map(storeLib.normScene).filter((s) => s.narration);
        if (!scenes.length) throw say('BAD_AI_ANSWER', 'The AI\'s script had no scenes in it (it will be tried again).');
        for (const s of scenes) if (!s.visual) s.visual = s.narration.slice(0, 300);
        return { scenes, title: obj.title ? String(obj.title).slice(0, 150) : '', who: r.who };
      };
      let draft = ep.script && ep.script.scenes && ep.script.scenes.length && !ctx.force && !ctx.note ? { scenes: ep.script.scenes, title: ep.script.title || '', who: ep.script.writer } : null;
      if (!draft) for (const x of exts()) if (typeof x.writeScript === 'function') { const d = await x.writeScript(ep, ch, ctx, { ask: (who, role, prompt) => ask(role || 'writer', who, prompt, ctx.signal) }); if (d && d.scenes && d.scenes.length) { draft = Object.assign({ custom: true }, d); store.updateEpisode(ep.id, (e) => { e.script = { title: d.title || '', writer: d.who || null, scenes: d.scenes, review: null }; return e; }); break; } } // ⚖ a debate
      if (!draft) {
        draft = await write({ note: ctx.note });
        if (tooSimilar(draft.scenes)) {
          draft = await write({ note: ctx.note, different: true });
          if (tooSimilar(draft.scenes)) throw say('DUPLICATE_SCRIPT', 'The script came out too close to an earlier episode twice — pick another topic.');
        }
        // saved before the review, so a failed review doesn't throw the script away
        store.updateEpisode(ep.id, (e) => { e.script = { title: draft.title, writer: draft.who, scenes: draft.scenes, review: null }; return e; });
      }
      // local rules, then the second AI
      let local = checkScript(draft.scenes, ch);
      const custom = draft.custom || (draft.scenes || []).some((x) => x.speaker);
      if (!custom && local.some((i) => ['TOO_LONG', 'TOO_SHORT', 'TOO_MANY_SCENES', 'NO_SCENES'].includes(i.code))) {
        draft = Object.assign(await write({ note: ctx.note, fix: local.map((i) => i.message) }), {});
        local = checkScript(draft.scenes, ch);
      }
      setProgress(ep.id, { step: 'script', note: 'second AI is reviewing' });
      const rv = await ask('reviewer', ch.reviewer, PROMPTS.review(ch, ep.topic, draft.scenes, await hookLines('reviewPrompt', ep, ch, ctx)), ctx.signal, draft.who);
      const obj = parseJson(rv.text) || {};
      const fixed = Array.isArray(obj.scenes) ? obj.scenes.map(storeLib.normScene).filter((s) => s.narration) : [];
      let scenes = draft.scenes, revised = false;
      if (custom && fixed.length === draft.scenes.length) fixed.forEach((x, i) => { if (draft.scenes[i].speaker) x.speaker = draft.scenes[i].speaker; }); // who speaks stays
      if (fixed.length && !(custom && fixed.length !== draft.scenes.length) && !checkScript(fixed, ch).some((i) => ['TOO_LONG', 'NO_SCENES', 'TOO_MANY_SCENES'].includes(i.code))) {
        for (let i = 0; i < fixed.length; i++) if (!fixed[i].visual) fixed[i].visual = (draft.scenes[i] && draft.scenes[i].visual) || fixed[i].narration.slice(0, 300);
        scenes = fixed; revised = true;
      }
      const review = {
        by: rv.who || null, same_ai: !!(rv.who && draft.who && rv.who === draft.who), ok: obj.ok !== false, revised,
        hook_ok: obj.hook_ok !== false, length_ok: obj.length_ok !== false,
        flagged_facts: (Array.isArray(obj.flagged_facts) ? obj.flagged_facts : []).map((x) => String(x).slice(0, 300)).slice(0, 12),
        issues: (Array.isArray(obj.issues) ? obj.issues : []).map((x) => String(x).slice(0, 300)).slice(0, 12),
        rules: checkScript(scenes, ch), parsed: !!parseJson(rv.text), at: new Date(now()).toISOString(),
        // 🪪 where the script goes against a key fact of the channel (the fact's number in the list, the words)
        contradictions: (Array.isArray(obj.contradictions) ? obj.contradictions : []).filter((x) => x && typeof x === 'object').map((x) => ({ fact: Number.isInteger(Number(x.fact)) ? Number(x.fact) : null, says: String(x.says || '').slice(0, 300) })).slice(0, 20),
      };
      let script = { title: draft.title, writer: draft.who || null, scenes, review };
      const extra = {};
      for (const x of exts()) {
        if (typeof x.afterScript !== 'function') continue;
        let r = null;
        try { r = await x.afterScript(Object.assign({}, ep, { script }), ch, ctx); } catch (e) { if (e && e.code === 'CANCELLED') throw e; log('yt-step', { id: ep.id, step: 'script', outcome: 'hook-failed', code: String((e && e.code) || 'ERROR').slice(0, 40), severity: 'warn' }); }
        if (r && r.script) { script = r.script; delete r.script; }
        if (r) Object.assign(extra, r);
      }
      return { script, extra };
    },

    async voice(ep, ch, ctx) { return perScene(ep, ch, ctx, 'voice'); },
    async visuals(ep, ch, ctx) { return perScene(ep, ch, ctx, 'visuals'); },

    async assemble(ep, ch, ctx) {
      const m = needMedia('assembleVideo');
      const opts = {
        channel: ch, dir: ep.dir, format: ep.format || ch.format, language: ch.language, title: (ep.script && ep.script.title) || ep.topic, signal: ctx.signal, // (a Short cut from a long video keeps its own format)
        music: ch.music && ch.music.file ? ch.music.file : null, musicVolume: ch.music ? ch.music.volume : undefined, // only a file the user chose
        onProgress: (p) => setProgress(ep.id, { step: 'assemble', note: p && (p.note || p.stage), done: p && p.done, total: p && p.total }),
      };
      const r = typeof m.assembleVideoDetailed === 'function' ? await m.assembleVideoDetailed(ep, opts, mediaDeps()) : await m.assembleVideo(ep, opts, mediaDeps());
      if (r && r.ok === false) throw say(r.error || r.code || 'ASSEMBLE_FAILED', r.message || 'Putting the video together failed.');
      const video = pathOf(r);
      if (!exists(video)) throw say('ASSEMBLE_FAILED', 'Putting the video together gave no file.');
      let seconds = r && Number(r.seconds) > 0 ? Number(r.seconds) : null;
      if (!seconds && typeof m.probeMedia === 'function') { try { const p = await m.probeMedia(video, mediaDeps()); seconds = p && Number(p.seconds || p.duration) > 0 ? Number(p.seconds || p.duration) : null; } catch (_) {} }
      const scenes = r && Array.isArray(r.scenes) ? r.scenes.map((x) => Number(x && x.seconds) || 0) : null;
      return { files: { video, video_seconds: seconds, scene_seconds: scenes, chapters: r && r.chaptersText ? String(r.chaptersText).slice(0, 3000) : null } };
    },

    async thumbnail(ep, ch, ctx) {
      const m = needMedia('makeThumbnails');
      const title = (ep.meta && ep.meta.title) || (ep.script && ep.script.title) || ep.topic;
      const judge = store.getSettings().judge_thumbnails !== false;
      const r = await m.makeThumbnails(ep, { channel: ch, dir: ep.dir, count: 3, title, text: title, recipe: ch.visual && ch.visual.recipe, characterLock: ch.visual && ch.visual.character_lock, judge, signal: ctx.signal }, mediaDeps());
      if (r && !Array.isArray(r) && r.ok === false) throw say(r.error || r.code || 'THUMBNAIL_FAILED', r.message || 'Making the thumbnail failed.');
      const list = (Array.isArray(r) ? r : (r && (r.paths || r.files)) || []).map(pathOf).filter(exists);
      if (!list.length) throw say('THUMBNAIL_FAILED', 'No thumbnail picture came out.');
      const fits = list.filter((p) => sizeOf(p) <= THUMB_MAX_BYTES);
      if (!fits.length) throw say('THUMB_TOO_BIG', 'Every thumbnail came out over 2 MB.');
      let pick = 0;
      // yt-media puts the picked one first (its own judge); an extra judge can be injected (tests / other media)
      if (judge && typeof deps.judgeThumbnails === 'function' && fits.length > 1) {
        try { const j = await deps.judgeThumbnails(fits, { title, channel: ch, signal: ctx.signal }); if (j && Number.isInteger(j.index) && j.index >= 0 && j.index < fits.length) pick = j.index; } catch (_) {}
      }
      return { files: { thumbnails: fits, thumbnail: fits[pick] } };
    },

    async metadata(ep, ch, ctx) {
      let ai = null;
      try { const r = await ask('writer', ch.writer, PROMPTS.metadata(ch, ep, await insightContext('metadata', ep, ch, ctx)), ctx.signal); ai = parseJson(r.text); } catch (e) { if (e.code === 'CANCELLED') throw e; ai = null; }
      const scenes = ep.script.scenes || [];
      const title = cleanText((ai && ai.title) || ep.script.title || ep.topic, 100);
      const parts = [cleanText(ai && ai.description, 1500) || cleanText(scenes.slice(0, 2).map((s) => s.narration).join(' '), 400)];
      if (ch.format === 'long') { const ch2 = (ep.files && ep.files.chapters) || chapters(scenes, (ep.files && (ep.files.scene_seconds || ep.files.voice_seconds)) || []); if (ch2) parts.push(ch2); }
      if (ch.meta_style.description) parts.push(cleanText(ch.meta_style.description, 1500));
      if (ch.format === 'shorts') parts.push('#Shorts');
      let description = parts.filter(Boolean).join('\n\n');
      while (Buffer.byteLength(description, 'utf8') > 4900) description = description.slice(0, -100);
      const tags = joinTags([ch.meta_style.tags || [], (ai && Array.isArray(ai.tags) ? ai.tags : [])]);
      let meta = { title, description, tags, category: ch.meta_style.category, madeForKids: !!ch.made_for_kids, syntheticMedia: ch.synthetic_media !== false, playlist: ch.meta_style.playlist || '', language: ch.language, by: ai ? 'ai' : 'rules' };
      for (const x of exts()) if (typeof x.metadata === 'function') meta = (await x.metadata(ep, ch, meta, ctx)) || meta; // sources, Part N of M, links back
      return { meta };
    },

    async review(ep, ch) {
      const uploaded = store.history(ch.id, ep.id).map((h) => ({ id: h.id, title: h.title }));
      const pf = preflight(ep, ch, { now, uploaded, extensions: exts() });
      const rv = ep.script.review || {};
      const held = exts().some((x) => typeof x.holdAuto === 'function' && x.holdAuto(ep, ch));
      if (ch.approval === 'auto' && pf.ok && !held && !rv.same_ai && !(rv.flagged_facts && rv.flagged_facts.length)) {
        return { state: 'approved', checks: pf, approved_by: 'auto', approved_at: new Date(now()).toISOString() };
      }
      return { state: 'review', checks: pf };
    },

    async upload(ep, ch, ctx) {
      const up = uploader();
      if (!up) throw say('NO_UPLOADER', 'The upload part isn\'t in this build.');
      const pf = preflight(ep, ch, { now, extensions: exts() });
      if (!pf.ok) throw say('CHECKS_FAILED', `It can't go up yet: ${pf.problems.map((p) => p.message).join(' ')}`, { keepState: 'review' });
      let st = null;
      try { st = await up.status(); } catch (_) { st = null; }
      if (!st || !st.connected) {
        if (typeof up.exportOnly !== 'function') throw say('NOT_CONNECTED', 'YouTube isn\'t connected.', { keepState: 'approved' });
        const dir = path.join(store.channelDir(ch.id), 'export', ep.id);
        const r = await up.exportOnly(ep, dir);
        if (r && r.ok === false) throw say(r.error || 'EXPORT_FAILED', r.message || 'Saving the export failed.', { keepState: 'approved' });
        return { state: 'approved', exported: { dir: (r && r.dir) || dir, at: new Date(now()).toISOString() } };
      }
      // a publish time that has passed: it goes public right away instead of being scheduled in the past
      const sendEp = Object.assign({}, ep, { publish_at: ep.publish_at && Date.parse(ep.publish_at) > now() + 15 * 60000 ? ep.publish_at : null });
      store.updateEpisode(ep.id, { state: 'uploading' });
      const r = await up.upload(sendEp, { signal: ctx.signal, onProgress: (p) => setProgress(ep.id, { step: 'upload', done: p && (p.sent || p.done), total: p && (p.total || p.size) }) });
      if (!r || r.ok === false) {
        const code = String((r && (r.code || r.error)) || 'UPLOAD_FAILED');
        throw say(code, (r && r.message) || 'The upload failed.', { keepState: 'approved', retry_at: r && r.retry_at, needs: /AUTH|TOKEN|CONNECT|REVOKED|INVALID_GRANT/i.test(code) ? 'connect' : undefined });
      }
      const videoId = r.video_id || r.videoId || r.id;
      const youtube = { video_id: videoId, url: r.url || (videoId ? `https://youtu.be/${videoId}` : null), uploaded_at: new Date(now()).toISOString(), private_only: !!r.private_only, privacy: r.privacy || null };
      const warnings = [];
      if (typeof up.setThumbnail === 'function' && ep.files.thumbnail) {
        try { const t = await up.setThumbnail(videoId, ep.files.thumbnail, sendEp); if (t && t.ok === false) warnings.push({ code: t.code || t.error || 'THUMBNAIL_UPLOAD', message: t.message || 'The thumbnail did not go up.' }); } catch (_) { warnings.push({ code: 'THUMBNAIL_UPLOAD', message: 'The thumbnail did not go up.' }); }
      }
      if (typeof up.addToPlaylist === 'function' && ep.meta.playlist) {
        try { const t = await up.addToPlaylist(videoId, ep.meta.playlist, sendEp); if (t && t.ok === false) warnings.push({ code: t.code || t.error || 'PLAYLIST', message: t.message || 'Adding it to the playlist failed.' }); } catch (_) { warnings.push({ code: 'PLAYLIST', message: 'Adding it to the playlist failed.' }); }
      }
      return { state: sendEp.publish_at ? 'scheduled' : 'published', youtube, publish_at: sendEp.publish_at || ep.publish_at, upload_warnings: warnings };
    },
  };

  function needMedia(fn) {
    const m = media();
    if (!m || typeof m[fn] !== 'function') throw say('NO_MEDIA', 'The video-making part (voice, pictures, ffmpeg) isn\'t in this build yet.');
    return m;
  }
  async function perScene(ep, ch, ctx, kind) {
    const isVoice = kind === 'voice';
    const m = needMedia(isVoice ? 'makeVoice' : 'makeVisual');
    const scenes = ep.script.scenes || [];
    if (!scenes.length) throw say('NO_SCENES', 'There is no script to work from.');
    const files = ep.files[kind] = (Array.isArray(ep.files[kind]) ? ep.files[kind] : []).slice(0, scenes.length);
    const extraKey = isVoice ? 'voice_seconds' : 'visual_kinds';
    const extra = ep.files[extraKey] = (Array.isArray(ep.files[extraKey]) ? ep.files[extraKey] : []).slice(0, scenes.length);
    for (let i = 0; i < scenes.length; i++) {
      if (exists(files[i])) continue; // made before a restart
      if (ctx.signal && ctx.signal.aborted) throw say('CANCELLED', 'Stopped.');
      setProgress(ep.id, { step: kind, done: i, total: scenes.length });
      const v = ch.visual || {};
      const opts = { index: i, count: scenes.length, dir: ep.dir, channel: ch, episode: ep, language: ch.language, voice: ch.voice, format: ep.format || ch.format, visual: v,
        style: v.style, recipe: v.recipe, characterLock: v.character_lock, video: v.clips ? 'auto' : 'never', signal: ctx.signal };
      let r;
      let scene = scenes[i];
      if (isVoice) for (const x of exts()) if (typeof x.voiceScene === 'function') scene = x.voiceScene(scene, opts, ch, ep) || scene; // 🗣 pronunciation, ⚖ each debater's voice
      try { r = await (isVoice ? m.makeVoice(scene, opts, mediaDeps()) : m.makeVisual(scene, opts, mediaDeps())); }
      catch (e) { if (e instanceof StepError) throw e; throw say(e && e.code ? String(e.code) : (isVoice ? 'VOICE_FAILED' : 'VISUAL_FAILED'), `Scene ${i + 1}: ${String((e && e.message) || e).slice(0, 200)}`); }
      if (r && r.ok === false) throw say(r.error || r.code || (isVoice ? 'VOICE_FAILED' : 'VISUAL_FAILED'), `Scene ${i + 1}: ${r.message || (isVoice ? 'the voice could not be made' : 'the picture could not be made')}`);
      const p = pathOf(r);
      if (!exists(p)) throw say(isVoice ? 'VOICE_FAILED' : 'VISUAL_FAILED', `Scene ${i + 1}: no file came out.`);
      files[i] = p;
      extra[i] = isVoice ? (r && Number(r.seconds) > 0 ? Number(r.seconds) : null) : ((r && r.kind) || (/\.(mp4|webm|mov)$/i.test(p) ? 'clip' : 'picture'));
      store.updateEpisode(ep.id, (e) => { e.files = Object.assign({}, e.files, { [kind]: files.slice(), [extraKey]: extra.slice() }); return e; }); // saved scene by scene
    }
    setProgress(ep.id, { step: kind, done: scenes.length, total: scenes.length });
    return { files: { [kind]: files, [extraKey]: extra } };
  }

  /** Merge a step's result into the episode and move its state on. */
  function applyResult(id, step, res) {
    return store.updateEpisode(id, (e) => {
      if (e.state === 'dropped') return e; // dropped while this step was running
      if (res.topic) e.topic = res.topic;
      if (res.script) e.script = res.script;
      if (res.files) e.files = Object.assign({}, e.files, res.files);
      if (res.meta) e.meta = Object.assign({}, e.meta, res.meta);
      if (res.extra) for (const [k, v] of Object.entries(res.extra)) if (!['id', 'channel_id', 'state', 'steps'].includes(k)) e[k] = v; // facts, story, series end card …
      for (const k of ['checks', 'approved_by', 'approved_at', 'exported', 'youtube', 'upload_warnings']) if (res[k] !== undefined) e[k] = res[k];
      if (res.publish_at !== undefined) e.publish_at = res.publish_at;
      e.steps = Object.assign({}, e.steps, { [step]: { done_at: new Date(now()).toISOString(), source: res.source || undefined } });
      e.state = res.state || STATE_AFTER[step];
      e.attempts = 0; e.retry_at = null; e.needs = null;
      if (step === 'upload' && res.exported) { e.steps.upload = { exported_at: res.exported.at }; }
      return e;
    });
  }
  function nextStep(ep) {
    if (!ep) return null;
    if (['review', 'scheduled', 'published', 'dropped', 'uploading'].includes(ep.state)) return null;
    if (ep.state === 'approved') return ep.exported ? null : 'upload';
    if (ep.state === 'failed') { // carry on where it failed
      for (const s of STEPS) if (s !== 'upload' && !(ep.steps && ep.steps[s] && ep.steps[s].done_at)) return s;
      return null;
    }
    for (const s of STEPS) { if (s === 'upload') return null; if (!(ep.steps && ep.steps[s] && ep.steps[s].done_at)) return s; }
    return null;
  }

  async function runOne(id, step, ctx) {
    let ep = store.getEpisode(id);
    if (!ep) throw say('NO_EPISODE', 'That episode was not found.');
    let ch = store.getChannel(ep.channel_id);
    if (!ch) throw say('NO_CHANNEL', 'That episode\'s channel was not found.');
    for (const x of exts()) if (typeof x.channelFor === 'function') ch = x.channelFor(ep, ch) || ch; // ♻ a long video redone as a Short
    if (step === 'upload' && ep.state !== 'approved' && !ctx.force) throw say('NOT_APPROVED', 'Approve the episode before it is uploaded.');
    running.step = step;
    setProgress(id, { step });
    const t0 = now();
    log('yt-step', { id, step, outcome: 'start' });
    try {
      const res = await steps[step](ep, ch, ctx);
      ep = applyResult(id, step, res || {});
      log('yt-step', { id, step, outcome: 'done', ms: now() - t0, state: ep.state, scenes: step === 'script' ? ep.script.scenes.length : undefined, flagged: step === 'script' && ep.script.review ? ep.script.review.flagged_facts.length : undefined });
      return ep;
    } catch (e) {
      const coded = !(e instanceof StepError) && e && typeof e.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(e.code); // yt-media's YtMediaError: a code + plain words
      const code = e instanceof StepError ? e.code : coded ? e.code : 'ERROR';
      const message = e instanceof StepError || coded ? String(e.message || code).slice(0, 400) : 'Something went wrong on my side.';
      if (!(e instanceof StepError) && !coded) log('yt-step', { id, step, outcome: 'crash', detail: String((e && e.stack) || e).split('\n')[0].replace(/[A-Za-z]:\\[^\s]+|\/[^\s]+/g, '…').slice(0, 120) });
      if (code === 'CANCELLED') { log('yt-step', { id, step, outcome: 'CANCELLED' }); throw e; }
      const max = (store.getSettings().scheduler || {}).max_attempts || 3;
      const cur = store.getEpisode(id) || ep;
      const attempts = (cur.attempts || 0) + 1;
      const retryAt = e.retry_at || (code === 'QUOTA' || code === 'QUOTA_EXCEEDED' ? nextPacificMidnight(now()) : new Date(now() + Math.min(6, attempts) * 30 * 60000).toISOString());
      const giveUp = attempts >= max && !e.keepState && !['QUOTA', 'QUOTA_EXCEEDED'].includes(code);
      store.updateEpisode(id, (x) => {
        x.errors = (x.errors || []).concat([{ step, code: String(code).slice(0, 60), message: String(message).slice(0, 400), at: new Date(now()).toISOString() }]);
        x.attempts = attempts;
        x.retry_at = giveUp ? null : retryAt;
        x.needs = e.needs || (code === 'NO_MEDIA' ? 'media' : code === 'NO_AI' ? 'ai' : null);
        x.state = e.keepState || (giveUp ? 'failed' : (x.state === 'uploading' ? 'approved' : x.state));
        return x;
      });
      log('yt-step', { id, step, outcome: code, attempts, ms: now() - t0, severity: 'warn' });
      if (step === 'upload') { const after = store.getEpisode(id); episodeEvent('failed', after || cur, { code: String(code), message: String(message), retryAt: (after && after.retry_at) || null }); }
      throw e;
    }
  }

  /**
   * Run an episode: opts.only = one step; else every step until opts.until ('review' default; 'upload' goes on
   * when it is approved). opts.force: run the step even if it was done. opts.note: a wish for the script.
   */
  function run(id, opts = {}) {
    return new Promise((resolve) => { queue.push({ id, opts, resolve }); pump(); });
  }
  async function pump() {
    if (running || !queue.length) return;
    const job = queue.shift();
    const controller = new AbortController();
    running = { id: job.id, step: null, controller, started: now() };
    let out;
    try { out = await work(job.id, job.opts, controller.signal); }
    catch (e) { const coded = e && typeof e.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(e.code); out = { ok: false, error: coded ? e.code : 'ERROR', message: coded && e.message ? String(e.message).slice(0, 400) : 'Something went wrong on my side.' }; }
    finally { progress.delete(job.id); running = null; }
    try { job.resolve(out); } catch (_) {}
    try { deps.onDone && deps.onDone(job.id, out); } catch (_) {}
    setImmediate(pump);
  }
  async function work(id, opts, signal) {
    const ctx = { signal, force: !!opts.force, note: opts.note ? String(opts.note).slice(0, 1000) : '' };
    let ep = store.getEpisode(id);
    if (!ep) return { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
    if (ep.state === 'dropped') return { ok: false, error: 'DROPPED', message: 'That episode was dropped.' };
    if (opts.only) {
      if (!STEPS.includes(opts.only)) return { ok: false, error: 'BAD_STEP', message: `There is no step "${opts.only}".` };
      ep = await runOne(id, opts.only, ctx);
      if (opts.only === 'review' && ep.state === 'review') episodeEvent('review', ep);
      return told(ep);
    }
    const until = STEPS.includes(opts.until) ? opts.until : 'review';
    for (let guard = 0; guard < STEPS.length + 1; guard++) {
      const step = nextStep(ep);
      if (!step || STEP_ORDER[step] > STEP_ORDER[until]) break;
      ep = await runOne(id, step, Object.assign({}, ctx, { note: step === 'script' ? ctx.note : '' }));
      if (step === 'review') {
        if (ep.state === 'review') episodeEvent('review', ep);
        if (until !== 'upload') break;
      }
    }
    return told(ep);
  }
  function told(ep) {
    const id = ep.id;
    if (ep.state === 'scheduled') episodeEvent('scheduled', ep);
    else if (ep.state === 'published') episodeEvent(ep.youtube && (ep.youtube.private_only || ep.youtube.privacy === 'private') ? 'uploaded' : 'published', ep);
    if (ep.exported) notify('exported', `yt-exp-${id}`, `📺 "${ep.meta.title}" is saved for a manual upload (YouTube isn't connected): ${ep.exported.dir}`, { episode: id });
    return { ok: true, episode: ep };
  }

  // ---------------- what the tab / Alfred do with an episode
  function cancel(id) {
    if (running && (!id || running.id === id)) { running.controller.abort(); return { ok: true, stopped: running.id }; }
    const i = queue.findIndex((q) => q.id === id);
    if (i >= 0) { const [j] = queue.splice(i, 1); j.resolve({ ok: false, error: 'CANCELLED', message: 'Stopped before it started.' }); return { ok: true, dequeued: id }; }
    return { ok: false, error: 'NOT_RUNNING', message: 'Nothing is being made for that episode.' };
  }
  /** Remake a part: that step and everything after it run again (files of the older version stay on disk). */
  function remake(id, part, opts = {}) {
    const ep = store.getEpisode(id);
    if (!ep) return Promise.resolve({ ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' });
    const from = REMAKE[part];
    if (!from) return Promise.resolve({ ok: false, error: 'BAD_PART', message: `I can remake: ${Object.keys(REMAKE).join(', ')}.` });
    if (['uploading', 'scheduled', 'published'].includes(ep.state)) return Promise.resolve({ ok: false, error: 'ALREADY_UPLOADED', message: 'It is already on YouTube — change it there, or make a new episode.' });
    if (running && running.id === id) return Promise.resolve({ ok: false, error: 'BUSY', message: 'That episode is being made right now — stop it first.' });
    const scene = Number.isInteger(opts.scene) ? opts.scene : null;
    store.updateEpisode(id, (e) => {
      const fromIdx = STEP_ORDER[from];
      const st = Object.assign({}, e.steps);
      for (const s of STEPS) if (STEP_ORDER[s] >= fromIdx) delete st[s];
      // the downstream of what changes
      if (fromIdx <= STEP_ORDER.script) { e.script = from === 'idea' ? { scenes: [] } : Object.assign({}, e.script, { scenes: [] }); if (from === 'idea') e.topic = ''; }
      if (fromIdx <= STEP_ORDER.voice) { e.files.voice = []; e.files.voice_seconds = []; }
      if (fromIdx <= STEP_ORDER.visuals) {
        if (scene !== null && from === 'visuals' && Array.isArray(e.files.visuals)) { e.files.visuals = e.files.visuals.slice(); e.files.visuals[scene] = null; }
        else { e.files.visuals = []; e.files.visual_kinds = []; }
      }
      if (fromIdx <= STEP_ORDER.assemble) { e.files.video = null; e.files.video_seconds = null; }
      const oneScene = scene !== null && from === 'visuals';
      if (oneScene) { st.thumbnail = e.steps.thumbnail; st.metadata = e.steps.metadata; } // one new picture keeps the thumbnail and the title
      else if (from === 'thumbnail' || fromIdx < STEP_ORDER.thumbnail) { e.files.thumbnail = null; e.files.thumbnails = []; }
      if (from === 'thumbnail') { st.metadata = e.steps.metadata; } // a new picture keeps the title
      e.steps = st;
      e.state = STATE_BEFORE[from];
      e.exported = null; e.approved_at = null; e.approved_by = null; e.attempts = 0; e.retry_at = null;
      return e;
    });
    log('yt-remake', { id, part: from, scene: scene === null ? undefined : scene });
    return run(id, { until: 'review', note: opts.note, force: from === 'script' });
  }
  /** ✏ Edit: meta, publish time, the chosen thumbnail, the topic (before the script), the scenes (parts are remade). */
  function edit(id, fields = {}) {
    const ep = store.getEpisode(id);
    if (!ep) return { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
    if (['uploading', 'scheduled', 'published'].includes(ep.state) && (fields.meta || fields.scenes || fields.thumbnail != null)) return { ok: false, error: 'ALREADY_UPLOADED', message: 'It is already on YouTube — change it there.' };
    if (running && running.id === id && fields.scenes) return { ok: false, error: 'BUSY', message: 'That episode is being made right now — stop it first.' };
    let rerun = null;
    const out = store.updateEpisode(id, (e) => {
      if (fields.meta && typeof fields.meta === 'object') {
        const m = fields.meta; const cur = e.meta || {};
        e.meta = Object.assign({}, cur, {
          title: m.title !== undefined ? cleanText(m.title, 100) : cur.title,
          description: m.description !== undefined ? String(m.description).replace(/[<>]/g, '').slice(0, 5000) : cur.description,
          tags: m.tags !== undefined ? joinTags([Array.isArray(m.tags) ? m.tags : String(m.tags).split(',')]) : cur.tags,
          category: m.category !== undefined && storeLib.CATEGORIES[String(m.category)] ? String(m.category) : cur.category,
          madeForKids: typeof m.madeForKids === 'boolean' ? m.madeForKids : cur.madeForKids,
          syntheticMedia: typeof m.syntheticMedia === 'boolean' ? m.syntheticMedia : cur.syntheticMedia,
          playlist: m.playlist !== undefined ? String(m.playlist).slice(0, 150) : cur.playlist,
          edited: true,
        });
      }
      if (fields.publish_at !== undefined) e.publish_at = fields.publish_at && !Number.isNaN(Date.parse(fields.publish_at)) ? new Date(fields.publish_at).toISOString() : null;
      if (fields.thumbnail != null) { const t = (e.files.thumbnails || [])[Number(fields.thumbnail)]; if (t) e.files.thumbnail = t; }
      if (fields.topic !== undefined && !(e.steps && e.steps.script)) e.topic = String(fields.topic).slice(0, 200).trim();
      if (Array.isArray(fields.scenes)) {
        const old = e.script.scenes || [];
        const neu = fields.scenes.map(storeLib.normScene).filter((s) => s.narration);
        if (neu.length) {
          const sameCount = neu.length === old.length;
          e.files.voice = sameCount ? (e.files.voice || []).map((f, i) => (old[i] && old[i].narration === neu[i].narration ? f : null)) : [];
          e.files.visuals = sameCount ? (e.files.visuals || []).map((f, i) => (old[i] && old[i].visual === neu[i].visual ? f : null)) : [];
          e.script = Object.assign({}, e.script, { scenes: neu, edited: true });
          const st = Object.assign({}, e.steps);
          for (const s of ['voice', 'visuals', 'assemble', 'thumbnail', 'metadata', 'review']) delete st[s];
          e.steps = st; e.files.video = null; e.state = 'script'; e.approved_at = null; e.exported = null;
          rerun = true;
        }
      }
      return e;
    });
    log('yt-edit', { id, meta: !!fields.meta, scenes: Array.isArray(fields.scenes) ? fields.scenes.length : undefined, publish: fields.publish_at !== undefined || undefined });
    if (rerun) run(id, { until: 'review' });
    return { ok: true, episode: out, remaking: !!rerun };
  }
  /** ✔ Approve (from the review queue): the checks run first; then it is uploaded (or exported) unless upload:false. */
  async function approve(id, opts = {}) {
    let ep = store.getEpisode(id);
    if (!ep) return { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
    if (!['review', 'approved', 'failed'].includes(ep.state) || !(ep.files && ep.files.video)) return { ok: false, error: 'NOT_READY', message: 'That episode isn\'t ready to approve yet.' };
    if (opts.meta || opts.publish_at !== undefined || opts.thumbnail != null) { const r = edit(id, { meta: opts.meta, publish_at: opts.publish_at, thumbnail: opts.thumbnail }); if (!r.ok) return r; ep = r.episode; }
    const ch = store.getChannel(ep.channel_id);
    const pf = preflight(ep, ch, { now, extensions: exts(), uploaded: store.history(ep.channel_id, id).map((h) => ({ id: h.id, title: h.title })) });
    if (!pf.ok) { store.updateEpisode(id, { checks: pf }); return { ok: false, error: 'CHECKS_FAILED', message: pf.problems.map((p) => p.message).join(' '), checks: pf }; }
    ep = store.updateEpisode(id, (e) => { e.state = 'approved'; e.checks = pf; e.approved_by = opts.by || 'you'; e.approved_at = new Date(now()).toISOString(); e.exported = null; e.attempts = 0; e.retry_at = null; e.steps = Object.assign({}, e.steps, { review: { done_at: e.approved_at } }); return e; });
    log('yt-approve', { id, by: ep.approved_by, warnings: pf.warnings.length });
    if (opts.upload === false) return { ok: true, episode: ep, checks: pf };
    const r = await run(id, { only: 'upload' });
    return Object.assign({ checks: pf }, r);
  }
  function drop(id) {
    const ep = store.getEpisode(id);
    if (!ep) return { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
    if (['uploading', 'scheduled', 'published'].includes(ep.state)) return { ok: false, error: 'ALREADY_UPLOADED', message: 'It is already on YouTube — delete it there if you want it gone.' };
    if (running && running.id === id) cancel(id);
    const out = store.updateEpisode(id, { state: 'dropped', publish_at: null });
    log('yt-drop', { id });
    return { ok: true, episode: out };
  }
  function status() {
    return { running: running ? { id: running.id, step: running.step, seconds: Math.round((now() - running.started) / 1000), progress: progress.get(running.id) || null } : null, queued: queue.map((q) => q.id) };
  }
  function isBusy(id) { return !!(running && (!id || running.id === id)) || (id ? queue.some((q) => q.id === id) : queue.length > 0); }

  return { run, cancel, remake, edit, approve, drop, status, isBusy, nextStep, preflight: (ep, ch) => preflight(ep, ch, { now, extensions: exts() }) };
}

/** YouTube's daily quota resets at midnight Pacific time. */
function nextPacificMidnight(nowMs) {
  const d = new Date(nowMs);
  // Pacific = UTC-8 (PST) or UTC-7 (PDT); use -8 and add a 10-minute margin — at worst it waits an hour longer.
  const pst = new Date(d.getTime() - 8 * 3600000);
  const next = Date.UTC(pst.getUTCFullYear(), pst.getUTCMonth(), pst.getUTCDate() + 1, 0, 10) + 8 * 3600000;
  return new Date(next).toISOString();
}

module.exports = { createYtPipeline, checkScript, preflight, chapters, budget, joinTags, parseJson, PROMPTS, REMAKE, STATE_BEFORE, nextPacificMidnight, StepError, THUMB_MAX_BYTES };
