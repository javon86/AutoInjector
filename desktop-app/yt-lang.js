'use strict';
/*
 * yt-lang.js — 📺 YouTube in more languages, within what YouTube's API really allows.
 *
 *   What the API CAN do (and this does):
 *     • translated titles and descriptions: videos.update with `localizations` (50 quota units) — viewers whose
 *       YouTube is set to that language see them;
 *     • caption tracks: captions.insert (400 units each) — the narration as subtitles in the channel's language
 *       and each translation, timed scene by scene from the voice files;
 *     • a SISTER CHANNEL per language: a re-voiced copy of the episode (the translated script read by that
 *       channel's voice, the same pictures) made through the normal pipeline and reviewed like any episode.
 *   What it CANNOT do (said plainly in the tab): add an extra audio track (a dubbed voice) to a video that is
 *   already up — YouTube's multi-language audio has no public API. Captions need the `youtube.force-ssl` permission:
 *   connected before this part existed → press 🔗 Connect YouTube once more.
 *
 * Per channel (channel.languages, set in 📺 → 🌍 Languages): { targets: ['es', 'fr'], localize, captions,
 * original_captions, auto, sisters: { es: '<channel id>' } }. auto: translations are made when an episode reaches
 * the review (you see them before you approve), go up right after the upload, and the sister episodes are started
 * when you approve the original. Without auto, every step is a button (or 🎩 Alfred, who asks first).
 * The episode keeps ep.translations = { source_lang, langs: { es: { title, description, scenes, srt, state,
 * localized_at, caption_id, caption_at, sister_id, error } }, original: { srt, caption_id, caption_at } }.
 * Logs: ids, languages, codes and numbers — never a title, a script or a token.
 */
const fs = require('fs');
const path = require('path');
const storeLib = require('./yt-store');
const pipelineLib = require('./yt-pipeline');

const LANG_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/;
const MAX_TARGETS = 10;
const COST = Object.freeze({ 'videos.list': 1, 'videos.update': 50, 'captions.insert': 400 });
const FORCE_SSL = 'https://www.googleapis.com/auth/youtube.force-ssl';
const LIMITS_TEXT = Object.freeze([
  'Translated titles and descriptions are added to the same video (YouTube shows them to viewers whose YouTube is set to that language).',
  'Subtitles (caption tracks) in each language are uploaded to the same video — 400 of your 10 000 daily quota units each.',
  'YouTube\'s API cannot add a second audio track (a dubbed voice) to a video. For a voice in another language, use a sister channel: a re-voiced copy, made and reviewed like any episode.',
  'Captions need one more YouTube permission: if you connected before, press 🔗 Connect YouTube once more.',
]);
const LANG_NAMES = { en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', 'pt-BR': 'Portuguese (Brazil)', nl: 'Dutch', pl: 'Polish', ru: 'Russian', uk: 'Ukrainian', tr: 'Turkish', ar: 'Arabic', hi: 'Hindi', bn: 'Bengali', ur: 'Urdu', id: 'Indonesian', vi: 'Vietnamese', th: 'Thai', ja: 'Japanese', ko: 'Korean', zh: 'Chinese', 'zh-Hans': 'Chinese (Simplified)', 'zh-Hant': 'Chinese (Traditional)', sw: 'Swahili', yo: 'Yoruba', ig: 'Igbo', ha: 'Hausa', fil: 'Filipino', sv: 'Swedish', no: 'Norwegian', da: 'Danish', fi: 'Finnish', el: 'Greek', he: 'Hebrew', ro: 'Romanian', cs: 'Czech', hu: 'Hungarian' };
const langName = (l) => LANG_NAMES[l] || LANG_NAMES[String(l).split('-')[0]] || l;

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function clip(s, n) { return String(s == null ? '' : s).replace(/\u0000/g, '').slice(0, n); }
function exists(p) { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } }
class LangError extends Error { constructor(code, message, extra) { super(message); this.code = code; Object.assign(this, extra || {}); } }
const err = (code, message, extra) => new LangError(code, message, extra);

/** channel.languages, cleaned (registered with yt-store, so it is saved with the channel profile). */
function normLanguages(v, prev) {
  const p = isObj(prev) ? prev : {};
  const o = Object.assign({ targets: [], localize: true, captions: true, original_captions: true, auto: false, sisters: {} }, p, isObj(v) ? v : {});
  const targets = [...new Set((Array.isArray(o.targets) ? o.targets : String(o.targets || '').split(/[\s,]+/)).map((x) => String(x).trim()).filter((x) => LANG_RE.test(x)))].slice(0, MAX_TARGETS);
  const sisters = {};
  if (isObj(o.sisters)) for (const [k, id] of Object.entries(o.sisters)) if (LANG_RE.test(k) && typeof id === 'string' && /^ch-[a-z0-9-]{4,60}$/.test(id)) sisters[k] = id;
  return { targets, localize: o.localize !== false, captions: o.captions !== false, original_captions: o.original_captions !== false, auto: o.auto === true, sisters };
}
storeLib.registerChannelField('languages', normLanguages);

// ------------------------------------------------------------------ captions (SRT), pure
function srtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000), r = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
}
/** Up to two lines of ~42 characters per cue. */
function cueChunks(text, maxChars = 84) {
  const ws = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const out = [];
  let cur = '';
  for (const w of ws) {
    if (cur && (cur + ' ' + w).length > maxChars) { out.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
    if (/[.!?…]["'”’)]*$/.test(w) && cur.length > maxChars * 0.45) { out.push(cur); cur = ''; }
  }
  if (cur) out.push(cur);
  return out.map((c) => {
    if (c.length <= 42) return c;
    const mid = c.lastIndexOf(' ', Math.ceil(c.length / 2) + 4);
    return mid > 0 ? `${c.slice(0, mid)}\n${c.slice(mid + 1)}` : c;
  });
}
/**
 * The scenes' seconds: the voice files' lengths (the video is the voices one after another), else the video's
 * length shared out by words, else ~2.5 words a second.
 */
function sceneSeconds(ep, n) {
  const f = ep.files || {};
  for (const k of ['scene_seconds', 'voice_seconds']) {
    const a = f[k];
    if (Array.isArray(a) && a.length === n && a.every((x) => Number(x) > 0)) return a.map(Number);
  }
  const scenes = (ep.script && ep.script.scenes) || [];
  const w = scenes.map((s) => Math.max(1, String(s.narration || '').split(/\s+/).filter(Boolean).length));
  const tot = w.reduce((a, b) => a + b, 0) || 1;
  const vs = Number(f.video_seconds);
  return w.map((x) => (vs > 0 ? vs * x / tot : x / 2.5));
}
/** SRT for narration lines (one per scene) on the scenes' timing; each scene's time is shared out by characters. */
function buildSrt(lines, seconds) {
  const cues = [];
  let t = 0;
  lines.forEach((line, i) => {
    const dur = Number(seconds[i]) || 0;
    const chunks = cueChunks(line);
    const total = chunks.reduce((a, c) => a + c.length, 0) || 1;
    let s = t;
    for (const c of chunks) {
      const d = dur * c.length / total;
      if (d > 0.05) cues.push({ start: s, end: s + d, text: c });
      s += d;
    }
    t += dur;
  });
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(Math.max(c.start + 0.3, c.end - 0.02))}\n${c.text}\n`).join('\n');
}

// ------------------------------------------------------------------ prompts (to the AIs; never logged)
function translatePrompt(ep, ch, lang, sceneTexts) {
  return [
    `Translate this YouTube video's title, description and narration from ${langName(ch.language)} (${ch.language}) into ${langName(lang)} (${lang}).`,
    'Natural, idiomatic, the same meaning and tone — a native speaker should not notice it is a translation. Keep names. Do not add or drop facts. No < or >.',
    `The title: at most 100 characters. The description: keep its lines and hashtags. The narration: exactly ${sceneTexts.length} lines, one per scene, in the same order.`,
    `Title: ${clip(ep.meta && ep.meta.title, 200)}`,
    `Description:\n${clip(ep.meta && ep.meta.description, 4800)}`,
    `Narration (${sceneTexts.length} scenes):\n${JSON.stringify(sceneTexts)}`,
    'Answer with ONLY a JSON object: {"title": "...", "description": "...", "narration": ["...", "..."]}',
  ].join('\n\n');
}

// ------------------------------------------------------------------ multipart (captions.insert)
function multipart(meta, body, type) {
  const boundary = `ytlang${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const buf = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`),
    Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8'),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { body: buf, contentType: `multipart/related; boundary=${boundary}` };
}

/**
 * deps: { store, pipeline, ai: { ask }, client: () → yt-upload client (request, endpoints, quota, isConnected,
 * hasScope) | null, log, now, notify }
 */
function createYtLang(deps) {
  const { store } = deps;
  const log = deps.log || (() => {});
  const now = deps.now || Date.now;
  const notify = deps.notify || (() => {});
  const client = () => { try { return typeof deps.client === 'function' ? deps.client() : null; } catch (_) { return null; } };
  const busy = new Set();
  const settingsOf = (ch) => normLanguages(ch && ch.languages);

  function need(id) {
    const ep = store.getEpisode(String(id || ''));
    if (!ep) throw err('NO_EPISODE', 'That episode was not found.');
    const ch = store.getChannel(ep.channel_id);
    if (!ch) throw err('NO_CHANNEL', 'That episode\'s channel was not found.');
    return { ep, ch, s: settingsOf(ch) };
  }
  function saveLang(id, lang, patch) {
    return store.updateEpisode(id, (e) => {
      const t = e.translations = isObj(e.translations) ? e.translations : { langs: {} };
      t.langs = isObj(t.langs) ? t.langs : {};
      if (lang === '_original') t.original = Object.assign({}, t.original, patch);
      else t.langs[lang] = Object.assign({}, t.langs[lang], patch);
      return e;
    });
  }
  function scenesOf(ep) { return ((ep.script && ep.script.scenes) || []).map((s) => String(s.narration || '')); }
  function captionsDir(ep) { const d = path.join(ep.dir || store.episodeDir(ep.id), 'captions'); fs.mkdirSync(d, { recursive: true }); return d; }

  // ---------------- 1. translate (AI) + captions files
  async function translate(id, { langs, signal } = {}) {
    const { ep, ch, s } = need(id);
    const want = (Array.isArray(langs) && langs.length ? langs : s.targets).map(String).filter((l) => LANG_RE.test(l) && l !== ch.language);
    if (!want.length) throw err('NO_LANGUAGES', 'Choose the languages first (📺 → 🌍 Languages → Translate into).');
    if (!(ep.meta && ep.meta.title)) throw err('NOT_READY', 'Translate once the episode has its title and description (it is in ✔ Review).');
    const texts = scenesOf(ep);
    if (!texts.length) throw err('NO_SCRIPT', 'This episode has no script to translate.');
    if (!deps.ai || typeof deps.ai.ask !== 'function') throw err('NO_AI', 'No AI is connected to translate with.');
    const secs = sceneSeconds(ep, texts.length);
    const dir = captionsDir(ep);
    const out = { done: [], failed: [] };
    // the original language's captions too (setting "original_captions")
    if (s.original_captions) {
      const f = path.join(dir, `${ch.language}.srt`);
      fs.writeFileSync(f, buildSrt(texts, secs));
      saveLang(ep.id, '_original', { lang: ch.language, srt: f, made_at: new Date(now()).toISOString() });
    }
    store.updateEpisode(ep.id, (e) => { e.translations = Object.assign({ langs: {} }, e.translations, { source_lang: ch.language }); return e; });
    for (const lang of want) {
      if (signal && signal.aborted) throw err('CANCELLED', 'Stopped.');
      let r;
      try { r = await deps.ai.ask({ who: ch.writer || 'auto', role: 'writer', prompt: translatePrompt(ep, ch, lang, texts), signal }); } catch (_) { r = null; }
      const obj = r && r.ok ? pipelineLib.parseJson(r.text) : null;
      const lines = obj && Array.isArray(obj.narration) ? obj.narration.map((x) => clip(x, 3000).trim()) : [];
      const title = clip(obj && obj.title, 300).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
      let description = clip(obj && obj.description, 6000).replace(/[<>]/g, '');
      while (Buffer.byteLength(description, 'utf8') > 4900) description = description.slice(0, -50);
      if (!title || lines.length !== texts.length || lines.some((x) => !x)) {
        saveLang(ep.id, lang, { state: 'failed', error: r && r.ok ? 'The AI\'s translation did not match the script (scene count) — try again.' : `The AI could not answer: ${(r && (r.say || r.message)) || 'no answer'}`, at: new Date(now()).toISOString() });
        out.failed.push(lang);
        log('yt-lang', { id: ep.id, lang, step: 'translate', outcome: r && r.ok ? 'BAD_ANSWER' : 'AI_FAILED' });
        continue;
      }
      const srt = path.join(dir, `${lang}.srt`);
      fs.writeFileSync(srt, buildSrt(lines, secs));
      saveLang(ep.id, lang, { state: 'ready', title: title.length > 100 ? `${title.slice(0, 99).trim()}…` : title, description, scenes: lines, srt, by: r.who || null, at: new Date(now()).toISOString(), error: null, localized_at: null, caption_id: null, caption_at: null });
      out.done.push(lang);
      log('yt-lang', { id: ep.id, lang, step: 'translate', outcome: 'done', scenes: lines.length });
    }
    return { ok: out.done.length > 0 || !want.length, translated: out.done, failed: out.failed, message: out.done.length ? `Translated into ${out.done.map(langName).join(', ')}${out.failed.length ? `; ${out.failed.map(langName).join(', ')} failed (try again)` : ''}.` : 'The translation failed — try again (or pick another AI).' };
  }

  // ---------------- 2. push to YouTube (after the upload)
  async function push(id, { langs } = {}) {
    const { ep, ch, s } = need(id);
    const vid = ep.youtube && ep.youtube.video_id;
    if (!vid) throw err('NOT_UPLOADED', 'It is not on YouTube yet — translations go up after the upload (export only: add them in YouTube Studio → Subtitles / Translations; the .srt files are in the episode\'s captions folder).');
    const c = client();
    if (!c || typeof c.request !== 'function') throw err('NO_UPLOADER', 'YouTube is not connected (📺 → ⚙ Settings → Connect).');
    if (typeof c.isConnected === 'function' && !c.isConnected()) throw err('NOT_CONNECTED', 'YouTube is not connected. Press 🔗 Connect YouTube.', { needs: 'connect' });
    const t = ep.translations || { langs: {} };
    const ready = Object.entries(t.langs || {}).filter(([l, x]) => x && x.title && (!langs || langs.includes(l)));
    if (!ready.length && !(t.original && t.original.srt)) throw err('NOTHING_TO_SEND', 'There are no translations yet — press 🌍 Translate first.');
    const E = c.endpoints || {};
    const quotaLeft = async () => { try { const q = await c.quota(); return q && Number.isFinite(q.left) ? q.left : (q && q.limit ? q.limit - (q.used || 0) : Infinity); } catch (_) { return Infinity; } };
    const done = { localized: [], captions: [], skipped: [], failed: [] };
    // (a) titles + descriptions: one videos.update with every language
    if (s.localize && ready.length) {
      if (await quotaLeft() < COST['videos.list'] + COST['videos.update']) throw err('QUOTA', 'Today\'s YouTube allowance is used up — try again after midnight Pacific time.');
      const g = await c.request('GET', `${E.api}/videos?part=snippet,localizations&id=${encodeURIComponent(vid)}`, { call: 'videos.list' });
      if (!g.ok) throw err(g.code || 'YOUTUBE', g.message || 'YouTube did not answer.', { needs: g.reconnect ? 'connect' : undefined });
      const item = g.json && g.json.items && g.json.items[0];
      if (!item) throw err('NO_VIDEO', 'YouTube does not have that video any more.');
      const sn = item.snippet || {};
      const loc = Object.assign({}, item.localizations || {});
      for (const [l, x] of ready) loc[l] = { title: x.title, description: x.description || '' };
      const body = { id: vid, snippet: { title: sn.title, description: sn.description || '', categoryId: sn.categoryId || '22', tags: sn.tags || [], defaultLanguage: sn.defaultLanguage || ch.language }, localizations: loc };
      if (sn.defaultAudioLanguage) body.snippet.defaultAudioLanguage = sn.defaultAudioLanguage;
      const u = await c.request('PUT', `${E.api}/videos?part=snippet,localizations`, { body, call: 'videos.update' });
      if (!u.ok) { for (const [l] of ready) saveLang(ep.id, l, { error: u.message || 'YouTube refused the translated title.' }); done.failed.push('localizations'); log('yt-lang', { id: ep.id, step: 'localize', outcome: String(u.code || 'failed').slice(0, 40) }); }
      else { const at = new Date(now()).toISOString(); for (const [l] of ready) { saveLang(ep.id, l, { localized_at: at, state: 'pushed', error: null }); done.localized.push(l); } log('yt-lang', { id: ep.id, step: 'localize', outcome: 'done', langs: ready.length }); }
    }
    // (b) caption tracks (the force-ssl permission; 400 units each)
    if (s.captions) {
      const tracks = [];
      if (s.original_captions && t.original && exists(t.original.srt) && !t.original.caption_id) tracks.push(['_original', t.original.lang || ch.language, t.original.srt]);
      for (const [l, x] of ready) if (exists(x.srt) && !x.caption_id) tracks.push([l, l, x.srt]);
      if (tracks.length && typeof c.hasScope === 'function' && !c.hasScope(FORCE_SSL)) {
        done.skipped.push('captions');
        for (const [k] of tracks) saveLang(ep.id, k, { error: 'Subtitles need one more YouTube permission — press 🔗 Connect YouTube once more, then send again.' });
        log('yt-lang', { id: ep.id, step: 'captions', outcome: 'NEEDS_SCOPE' });
      } else {
        for (const [key, lang, file] of tracks) {
          if (await quotaLeft() < COST['captions.insert']) { done.skipped.push(lang); saveLang(ep.id, key, { error: 'Today\'s YouTube allowance is used up — the rest go up after midnight Pacific time (press Send again).' }); continue; }
          const mp = multipart({ snippet: { videoId: vid, language: lang, name: lang === ch.language ? '' : langName(lang), isDraft: false } }, fs.readFileSync(file), 'application/octet-stream');
          const r = await c.request('POST', `${E.upload}/captions?part=snippet&uploadType=multipart`, { body: mp.body, raw: true, headers: { 'Content-Type': mp.contentType, 'Content-Length': String(mp.body.length) }, call: 'captions.insert' });
          if (r.ok) { saveLang(ep.id, key, { caption_id: (r.json && r.json.id) || 'yes', caption_at: new Date(now()).toISOString(), state: key === '_original' ? undefined : 'pushed', error: null }); done.captions.push(lang); }
          else { saveLang(ep.id, key, { error: r.message || 'YouTube refused the subtitles.' }); done.failed.push(lang); }
          log('yt-lang', { id: ep.id, lang, step: 'caption', outcome: r.ok ? 'done' : String(r.code || 'failed').slice(0, 40) });
        }
      }
    }
    const parts = [];
    if (done.localized.length) parts.push(`translated titles in ${done.localized.map(langName).join(', ')}`);
    if (done.captions.length) parts.push(`subtitles in ${done.captions.map(langName).join(', ')}`);
    const msg = parts.length ? `On YouTube now: ${parts.join(' and ')}.` : 'Nothing new went up.';
    const extra = done.skipped.includes('captions') ? ' Subtitles need one more YouTube permission — press 🔗 Connect YouTube once more.' : done.skipped.length ? ' Some subtitles wait for tomorrow\'s quota.' : '';
    return { ok: !done.failed.length || parts.length > 0, done, message: msg + extra + (done.failed.length ? ` Failed: ${done.failed.join(', ')}.` : ''), needs: done.skipped.includes('captions') ? 'connect' : undefined };
  }

  // ---------------- 3. a re-voiced copy on the language's sister channel
  function sister(id, lang) {
    const { ep, ch, s } = need(id);
    const l = String(lang || '');
    const sid = s.sisters[l];
    if (!sid) throw err('NO_SISTER', `No sister channel is set for ${langName(l)} (📺 → 🌍 Languages → Sister channels).`);
    const sch = store.getChannel(sid);
    if (!sch) throw err('NO_CHANNEL', 'That sister channel was not found.');
    const tr = ep.translations && ep.translations.langs && ep.translations.langs[l];
    if (!tr || !Array.isArray(tr.scenes) || !tr.scenes.length) throw err('NOT_TRANSLATED', `Translate it into ${langName(l)} first.`);
    if (tr.sister_id) { const old = store.getEpisode(tr.sister_id); if (old && old.state !== 'dropped') return { ok: true, episode: old, existing: true, message: 'The sister channel already has this episode.' }; }
    const scenes = (ep.script.scenes || []).map((sc, i) => ({ narration: tr.scenes[i] || sc.narration, visual: sc.visual, onscreen: '' }));
    const r = store.createEpisode(sch.id, { topic: tr.title, origin: 'translation' });
    if (!r.ok) throw err(r.error || 'ERROR', r.message || 'The sister episode could not be made.');
    const dir = r.episode.dir;
    // the same pictures (copied: each episode keeps its own files), so only the voice and the video are made again
    const visuals = (ep.files.visuals || []).map((v, i) => {
      if (!exists(v)) return null;
      const to = path.join(dir, `scene-${String(i + 1).padStart(2, '0')}${path.extname(v) || '.png'}`);
      try { fs.copyFileSync(v, to); return to; } catch (_) { return null; }
    });
    const at = new Date(now()).toISOString();
    const rv = (ep.script && ep.script.review) || {};
    const ne = store.updateEpisode(r.episode.id, (e) => {
      e.script = { title: tr.title, writer: tr.by || 'translation', scenes: scenes.map(storeLib.normScene), review: { by: 'translation', same_ai: !!rv.same_ai, ok: rv.ok !== false, revised: false, hook_ok: true, length_ok: true, flagged_facts: rv.flagged_facts || [], issues: [], rules: [], translated_from: { episode_id: ep.id, lang: ch.language }, at } };
      e.files = Object.assign({}, e.files, { visuals, visual_kinds: visuals.map((v, i) => (v ? ((ep.files.visual_kinds || [])[i] || 'picture') : null)) });
      e.meta = Object.assign({}, e.meta, { language: sch.language });
      e.source = { episode_id: ep.id, channel_id: ch.id, lang: l };
      if (ep.book) e.book = Object.assign({}, ep.book, { key: `${ep.book.key}@${l}` });
      e.steps = Object.assign({}, e.steps, { idea: { done_at: at, source: 'translation' }, script: { done_at: at, source: 'translation' } });
      e.state = 'script';
      return e;
    });
    saveLang(ep.id, l, { sister_id: ne.id, sister_channel: sch.id });
    log('yt-lang', { id: ep.id, lang: l, step: 'sister', sister: ne.id, pictures: visuals.filter(Boolean).length });
    const warn = sch.language !== l ? ` (note: that channel's language is set to ${sch.language} — its voice may not speak ${langName(l)})` : '';
    if (deps.pipeline) Promise.resolve(deps.pipeline.run(ne.id, { until: 'review' })).catch(() => {});
    return { ok: true, episode: ne, message: `Started a ${langName(l)} copy on “${sch.name}” — the voice and the video are made again; it waits in ✔ Review${warn}.` };
  }

  // ---------------- status
  function status(id) {
    const { ep, ch, s } = need(id);
    const t = ep.translations || {};
    const langs = {};
    for (const l of new Set([...s.targets, ...Object.keys(t.langs || {})])) {
      const x = (t.langs || {})[l] || {};
      langs[l] = { name: langName(l), state: x.state || 'none', title: x.title || '', description: x.description || '', localized_at: x.localized_at || null, caption_at: x.caption_at || null, sister_id: x.sister_id || null, sister_channel: s.sisters[l] || null, error: x.error || null, srt: x.srt || null };
    }
    return { ok: true, id: ep.id, channel_id: ch.id, language: ch.language, uploaded: !!(ep.youtube && ep.youtube.video_id), settings: s, original: t.original || null, langs, limits: LIMITS_TEXT };
  }
  function overview(channelId) {
    const eps = store.listEpisodes(channelId ? { channel_id: channelId } : {}).filter((e) => e.state !== 'dropped' && e.meta && e.meta.title);
    return eps.slice(-60).map((e) => {
      const L = (e.translations && e.translations.langs) || {};
      return { id: e.id, channel_id: e.channel_id, state: e.state, title: e.meta.title, uploaded: !!(e.youtube && e.youtube.video_id), langs: Object.fromEntries(Object.entries(L).map(([l, x]) => [l, { state: x.state || 'none', localized: !!x.localized_at, captions: !!x.caption_at, sister_id: x.sister_id || null, error: x.error || null }])) };
    });
  }

  // ---------------- "auto": translate at review, send after the upload, sisters on approval
  async function guarded(key, fn) {
    if (busy.has(key)) return null;
    busy.add(key);
    try { return await fn(); } catch (e) { log('yt-lang', { id: key.split(':')[1], step: key.split(':')[0], outcome: String((e && e.code) || 'ERROR').slice(0, 40) }); if (e && e.message && e.code !== 'CANCELLED') notify('lang', `yt-lang-${key}`, `🌍 ${e.message}`); return null; } finally { busy.delete(key); }
  }
  function onStoreEvent(what, data) {
    if (what !== 'episode' || !data || !data.id || !['review', 'approved', 'scheduled', 'published'].includes(data.state)) return;
    let ep, ch;
    try { ep = store.getEpisode(data.id); ch = ep && store.getChannel(ep.channel_id); } catch (_) { return; }
    if (!ep || !ch) return;
    const s = settingsOf(ch);
    if (!s.auto || !s.targets.length) return;
    const L = (ep.translations && ep.translations.langs) || {};
    if (data.state === 'review' && s.targets.some((l) => l !== ch.language && !(L[l] && L[l].state))) setImmediate(() => guarded(`translate:${ep.id}`, () => translate(ep.id)));
    if (data.state === 'approved' || data.state === 'scheduled' || data.state === 'published') {
      for (const l of Object.keys(s.sisters)) if (L[l] && L[l].scenes && !L[l].sister_id) setImmediate(() => guarded(`sister:${ep.id}:${l}`, async () => sister(ep.id, l)));
    }
    if ((data.state === 'scheduled' || data.state === 'published') && ep.youtube && ep.youtube.video_id) {
      const pending = Object.values(L).some((x) => x && x.title && (!x.localized_at || !x.caption_at) && !x.error) || (ep.translations && ep.translations.original && !ep.translations.original.caption_id && !ep.translations.original.error);
      if (pending) setImmediate(() => guarded(`push:${ep.id}`, async () => { const r = await push(ep.id); if (r && r.message) notify('lang', `yt-lang-push-${ep.id}`, `🌍 “${clip(ep.meta.title, 80)}”: ${r.message}`); return r; }));
    }
  }

  return { translate, push, sister, status, overview, onStoreEvent, isBusy: (id) => [...busy].some((k) => k.split(':')[1] === id) };
}

module.exports = { createYtLang, normLanguages, buildSrt, cueChunks, sceneSeconds, srtTime, multipart, translatePrompt, langName, LIMITS_TEXT, COST, FORCE_SSL, LANG_NAMES };
