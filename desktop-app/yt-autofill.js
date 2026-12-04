'use strict';
/*
 * yt-autofill.js — ✨ Fill the 📺 tab from the AIs' suggestions (🎩 Alfred's yt.suggest / yt.autofill_apply).
 *
 * suggest({ idea | channel_id }) asks the channel's WRITER AI (the same writer / reviewer the tab uses) for a whole
 * set-up in one JSON answer, then the REVIEWER AI (a second AI) checks and corrects it. Everything is then held to
 * what really exists on this PC: the voice only from the installed voices, the picture recipe / character lock only
 * from the saved ones, the font only from installed font files, music only from the user's own files (never made
 * up — else left empty), categories / formats / languages / day names only from the lists the app knows.
 * The result is a suggestion with a per-section preview (before → after) that the tab shows; apply() saves the
 * chosen sections through the SAME yt:* handlers the tab's buttons use (so every rule there still holds):
 *
 *   channel   name, niche, topics, audience, tone, format, length, language, voice, visual style / recipe /
 *             character lock, music, title / description style, tags, category, playlist, made for kids, cadence
 *   profile   about (YouTube's About text, tagline, ages, rating, what to avoid), the host's persona, continuity
 *   host      the recurring host (name, look, which scenes, animated, on thumbnails) + 🧪 test pictures and the
 *             first one as the ⭐ main picture
 *   facts     key facts (the continuity every script keeps to)
 *   content   🔎 facts · 🧩 series · 🗣 pronunciation · 📖 story · ⚖ debate · ♻ remix settings
 *   extras    🎨 brand kit (colours, an installed font), 💬 key-moment cards, ✂ Shorts cut
 *   workflows 🧩 ComfyUI workflows (use them or the current way; rebuilt)
 *   languages 🌍 target languages, localized titles, captions
 *   insight   📈 learn / A/B / research / trend radar settings
 *   comments  💬 pinned / reply drafts, replies per day, the style
 * Suggestions are kept in <youtube>/autofill/<id>.json. Logs: ids, sections, codes — never the AI's words.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const storeLib = require('./yt-store');
const pipelineLib = require('./yt-pipeline');
const contentSettings = require('./yt-content-settings');

const SECTIONS = ['channel', 'profile', 'host', 'facts', 'content', 'extras', 'workflows', 'languages', 'insight', 'comments'];
const SECTION_LABEL = { channel: '📡 Channel', profile: '🪪 Profile', host: '🧑 Host & pictures', facts: '📌 Key facts', content: '🧩 Content', extras: '🎨 Brand, cards & Shorts', workflows: '🧩 Workflows', languages: '🌍 Languages', insight: '📈 Insight', comments: '💬 Comments' };
const DAY = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/[<>]/g, '').trim().slice(0, n);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : undefined; };
const list = (v, n, each) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\n|,/) : []).map((x) => str(x, each || 200)).filter(Boolean).slice(0, n);
const clean = (o) => { if (!isObj(o)) return o; const out = {}; for (const [k, v] of Object.entries(o)) { if (v === undefined) continue; out[k] = isObj(v) ? clean(v) : v; } return out; };
const AUDIO = /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i;
const FONT = /\.(ttf|otf)$/i;

/** what exists on this PC — the AI may only pick from these */
function scanFiles(dirs, re, max = 300) {
  const out = [];
  const walk = (d, depth) => {
    if (out.length >= max || depth > 3) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      if (out.length >= max) return;
      const p = path.join(d, e.name);
      if (e.isDirectory() && !e.name.startsWith('.')) walk(p, depth + 1); else if (e.isFile() && re.test(e.name)) out.push(p);
    }
  };
  for (const d of dirs) if (d) walk(d, 0);
  return out;
}
function fontDirs() {
  const h = os.homedir();
  return [process.env.WINDIR ? path.join(process.env.WINDIR, 'Fonts') : null, path.join(h, 'AppData', 'Local', 'Microsoft', 'Windows', 'Fonts'), '/usr/share/fonts', '/usr/local/share/fonts', path.join(h, '.fonts'), path.join(h, '.local', 'share', 'fonts'), '/Library/Fonts', '/System/Library/Fonts', path.join(h, 'Library', 'Fonts')].filter(Boolean);
}
const names = (v) => (Array.isArray(v) ? v : []).map((x) => (typeof x === 'string' ? x : isObj(x) ? (x.name || x.id || x.title || '') : '')).map((x) => String(x).slice(0, 200)).filter(Boolean);

function prompt(input, cur, inv, extra) {
  const pick = (a, n = 40) => (a.length ? a.slice(0, n).join(' | ') : '(none — leave empty)');
  return [
    'You set up a YouTube channel that an AI makes faceless videos for. Suggest a COMPLETE, consistent set-up.',
    input.idea ? `The idea: ${str(input.idea, 1500)}` : `The channel as it is now (improve it, keep what is good): ${JSON.stringify(cur).slice(0, 6000)}`,
    extra ? `Also: ${str(extra, 800)}` : '',
    'Rules: honest, original (no copying other channels), safe for the audience you choose; a made-up host only (never a real person);',
    'YouTube\'s rules: mark "made for kids" true only when the audience is children; the synthetic-content label stays on.',
    `Pick the voice ONLY from: ${pick(inv.voices)}`,
    `Picture recipe ONLY from: ${pick(inv.recipes)}`,
    `Character lock ONLY from: ${pick(inv.locks)}`,
    `Font file ONLY from: ${pick(inv.fonts.map((f) => path.basename(f)), 30)}`,
    `Music file ONLY from the user's own files: ${pick(inv.music.map((f) => path.basename(f)), 30)}`,
    `Categories (id: name): ${Object.entries(storeLib.CATEGORIES).map(([k, v]) => `${k}: ${v}`).join(', ')}`,
    'Answer with ONE JSON object only, these keys (leave a key out to keep the current value):',
    JSON.stringify({
      channel: { name: '', niche: '', topics: ['10–30 specific episode topics'], audience: '', tone: '', format: 'shorts|long', target_seconds: 50, language: 'en', voice: '', visual: { style: '', recipe: '', character_lock: '', clips: false }, music: { file: '', volume: 0.15 }, meta_style: { title: 'how titles are written', description: 'how descriptions are written', tags: [''], category: '27', playlist: '' }, made_for_kids: false, cadence: { days: ['mon', 'thu'], time: '17:00' } },
      profile: { about: { description: 'YouTube About text ≤ 1000 characters', tagline: '', age_min: 13, age_max: 99, rating: 'kids|teens|general|adults', avoid: [''] }, host: { who: '', personality: '', speech: '', catchphrases: [''], never_says: [''] }, continuity: 'warn|block' },
      host: { enabled: true, name: '', look: 'a made-up character', appears: 'intro_outro|intro|every_n|all', animate: true, in_thumbnail: true },
      facts: [{ text: 'a key fact every episode keeps to', kind: 'backstory|name|rule|joke|other' }],
      content: { facts: { on: true, block_unsupported: false }, series: { on: true }, pronunciation: { on: true, words: [{ word: '', say: '' }] }, story: { on: false }, debate: { on: false }, remix: { on: true } },
      extras: { brand: { enabled: true, accent: '#RRGGBB', text: '#RRGGBB', font_file: '' }, key_cards: { enabled: true, numbers: true, quotes: true, places: true }, shorts_cut: { enabled: true, auto: false, count: 3 } },
      workflows: { use: 'comfy|current', rebuild: true },
      languages: { targets: ['es'], localize: true, captions: true },
      insight: { learn: { enabled: true, feed_scripts: true }, ab: { enabled: true, auto: false, kind: 'thumbnail' }, research: { enabled: true, source: 'ai' }, trends: { enabled: true, propose: true } },
      comments: { pinned: true, replies: true, max_replies_per_day: 10, style: '' },
      why: 'one or two sentences: why this set-up fits the idea',
    }),
  ].filter(Boolean).join('\n\n');
}
function reviewPrompt(input, draft) {
  return [
    'You are the second reviewer of a suggested YouTube channel set-up written by another AI.',
    input.idea ? `The idea: ${str(input.idea, 1500)}` : '',
    'Check it is honest, safe for its audience, consistent (age rating ↔ made for kids ↔ tone ↔ what to avoid), within YouTube\'s rules, and that the topics are specific and not repeated.',
    `The suggestion:\n${JSON.stringify(draft).slice(0, 9000)}`,
    'Answer with JSON only: {"ok": true} when it is good, or {"ok": false, "fixed": <the whole corrected suggestion, same keys>, "notes": ["what you changed"]}.',
  ].filter(Boolean).join('\n\n');
}

/** the AI's JSON → only values the app accepts (and only things that exist on this PC) */
function sanitize(raw, inv, cur) {
  const r = isObj(raw) ? raw : {};
  const out = {}; const notes = [];
  const c = isObj(r.channel) ? r.channel : null;
  if (c) {
    const v = isObj(c.visual) ? c.visual : {}; const m = isObj(c.music) ? c.music : {}; const ms = isObj(c.meta_style) ? c.meta_style : {}; const cad = isObj(c.cadence) ? c.cadence : {};
    const voice = str(c.voice, 200);
    if (voice && !inv.voices.includes(voice)) notes.push('The suggested voice is not installed — kept the current one.');
    const recipe = str(v.recipe, 200); const lock = str(v.character_lock, 120);
    if (recipe && !inv.recipes.includes(recipe)) notes.push('The suggested picture recipe does not exist — left out.');
    if (lock && !inv.locks.includes(lock)) notes.push('The suggested character lock does not exist — left out.');
    const mf = str(m.file, 300);
    const music = mf ? inv.music.find((f) => f === mf || path.basename(f) === path.basename(mf)) : '';
    if (mf && !music) notes.push('Music is only taken from your own files — the suggested one is not there, so no music.');
    const days = (Array.isArray(cad.days) ? cad.days : []).map((d) => (typeof d === 'string' ? DAY[d.trim().slice(0, 3).toLowerCase()] : Number(d))).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    const fmt = ['shorts', 'long'].includes(c.format) ? c.format : undefined;
    const cat = storeLib.CATEGORIES[String(ms.category)] ? String(ms.category) : undefined;
    out.channel = clean({
      name: str(c.name, 100) || undefined, niche: str(c.niche, 300) || undefined, topics: list(c.topics, 60, 200).length ? list(c.topics, 60, 200) : undefined,
      audience: str(c.audience, 300) || undefined, tone: str(c.tone, 200) || undefined, format: fmt,
      target_seconds: num(c.target_seconds, 15, (fmt || (cur && cur.format)) === 'long' ? 3600 : 60),
      language: /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(String(c.language || '')) ? String(c.language) : undefined,
      voice: voice && inv.voices.includes(voice) ? voice : undefined,
      visual: clean({ style: str(v.style, 500) || undefined, recipe: recipe && inv.recipes.includes(recipe) ? recipe : undefined, character_lock: lock && inv.locks.includes(lock) ? lock : undefined, clips: bool(v.clips) }),
      music: music ? { file: music, volume: Math.min(1, Math.max(0, Number(m.volume) || 0.15)) } : undefined,
      meta_style: clean({ title: str(ms.title, 300) || undefined, description: str(ms.description, 2000) || undefined, tags: list(ms.tags, 30, 60).length ? list(ms.tags, 30, 60) : undefined, category: cat, playlist: str(ms.playlist, 150) || undefined }),
      made_for_kids: bool(c.made_for_kids),
      cadence: days.length ? { days: [...new Set(days)].sort(), time: /^\d{1,2}:\d{2}$/.test(String(cad.time || '')) ? String(cad.time).padStart(5, '0') : '17:00' } : undefined,
    });
  }
  const p = isObj(r.profile) ? r.profile : null;
  if (p) {
    const a = isObj(p.about) ? p.about : {}; const h = isObj(p.host) ? p.host : {};
    out.profile = clean({
      about: clean({ description: str(a.description, 1000) || undefined, tagline: str(a.tagline, 150) || undefined, age_min: num(a.age_min, 0, 99), age_max: num(a.age_max, 0, 120), rating: ['kids', 'teens', 'general', 'adults'].includes(a.rating) ? a.rating : undefined, avoid: list(a.avoid, 40, 120).length ? list(a.avoid, 40, 120) : undefined }),
      host: clean({ who: str(h.who, 1500) || undefined, personality: str(h.personality, 300) || undefined, speech: str(h.speech, 300) || undefined, catchphrases: list(h.catchphrases, 10, 120).length ? list(h.catchphrases, 10, 120) : undefined, never_says: list(h.never_says, 20, 120).length ? list(h.never_says, 20, 120) : undefined }),
      continuity: ['warn', 'block'].includes(p.continuity) ? p.continuity : undefined,
    });
  }
  const ho = isObj(r.host) ? r.host : null;
  if (ho) out.host = clean({ enabled: bool(ho.enabled), name: str(ho.name, 80) || undefined, look: str(ho.look, 800) || undefined, appears: ['intro_outro', 'intro', 'every_n', 'all'].includes(ho.appears) ? ho.appears : undefined, animate: bool(ho.animate), in_thumbnail: bool(ho.in_thumbnail), pictures: ho.enabled !== false });
  if (Array.isArray(r.facts)) out.facts = r.facts.map((f) => (isObj(f) ? { text: str(f.text, 300), kind: ['backstory', 'name', 'rule', 'joke', 'said', 'other'].includes(f.kind) ? f.kind : 'other' } : { text: str(f, 300), kind: 'other' })).filter((f) => f.text).slice(0, 20);
  if (isObj(r.content)) {
    const ct = contentSettings.normContent(r.content, cur && cur.content);
    const keep = {};
    for (const k of Object.keys(contentSettings.DEFAULTS)) if (isObj(r.content[k]) || (k === 'pronunciation' && isObj(r.content.pronounce))) keep[k] = ct[k];
    if (isObj(r.content.pronounce) && !isObj(r.content.pronunciation)) keep.pronunciation = contentSettings.normContent({ pronunciation: r.content.pronounce }, cur && cur.content).pronunciation;
    out.content = keep;
  }
  const x = isObj(r.extras) ? r.extras : null;
  if (x) {
    const b = isObj(x.brand) ? x.brand : {}; const hex = (v) => (/^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? String(v) : undefined);
    const ff = str(b.font_file, 300);
    const font = ff ? inv.fonts.find((f) => f === ff || path.basename(f).toLowerCase() === path.basename(ff).toLowerCase()) : '';
    if (ff && !font) notes.push('The suggested font is not installed — the brand kit keeps its current font.');
    const kc = isObj(x.key_cards) ? x.key_cards : {}; const sc = isObj(x.shorts_cut) ? x.shorts_cut : {};
    out.extras = clean({
      brand: Object.keys(b).length ? clean({ enabled: bool(b.enabled), accent: hex(b.accent), text: hex(b.text), font_file: font || undefined }) : undefined,
      key_cards: Object.keys(kc).length ? clean({ enabled: bool(kc.enabled), numbers: bool(kc.numbers), quotes: bool(kc.quotes), places: bool(kc.places) }) : undefined,
      shorts_cut: Object.keys(sc).length ? clean({ enabled: bool(sc.enabled), auto: bool(sc.auto), count: num(sc.count, 1, 5) }) : undefined,
    });
  }
  if (isObj(r.workflows)) out.workflows = clean({ use: ['comfy', 'current'].includes(r.workflows.use) ? r.workflows.use : undefined, rebuild: r.workflows.rebuild !== false });
  if (isObj(r.languages)) { const l = r.languages; out.languages = clean({ targets: list(l.targets, 10, 12).filter((t) => /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(t)), localize: bool(l.localize), captions: bool(l.captions) }); }
  if (isObj(r.insight)) {
    const i = r.insight; const sec = (o, keys) => (isObj(o) ? clean(Object.fromEntries(keys.map(([k, t]) => [k, t(o[k])]))) : undefined);
    const b = (v) => bool(v); const e = (lst) => (v) => (lst.includes(v) ? v : undefined);
    out.insight = clean({ learn: sec(i.learn, [['enabled', b], ['feed_scripts', b], ['auto_length', b]]), ab: sec(i.ab, [['enabled', b], ['auto', b], ['kind', e(['thumbnail', 'title', 'both'])]]), research: sec(i.research, [['enabled', b], ['source', e(['ai', 'api', 'both'])]]), trends: sec(i.trends, [['enabled', b], ['source', e(['ai', 'api', 'both'])], ['propose', b]]) });
  }
  if (isObj(r.comments)) { const c2 = r.comments; out.comments = clean({ pinned: bool(c2.pinned), replies: bool(c2.replies), max_replies_per_day: num(c2.max_replies_per_day, 0, 100), style: str(c2.style, 300) || undefined }); }
  for (const k of Object.keys(out)) if (isObj(out[k]) && !Object.keys(out[k]).length) delete out[k];
  if (out.channel && out.profile && out.profile.about && out.profile.about.rating) {
    const kidsRating = out.profile.about.rating === 'kids';
    if (out.channel.made_for_kids !== undefined && out.channel.made_for_kids !== kidsRating) { out.channel.made_for_kids = kidsRating; notes.push('"Made for kids" was set to match the age rating.'); }
  }
  return { suggestion: out, notes, why: str(r.why, 600) };
}

function createAutofill(deps) {
  const { store, ai, handlers } = deps;
  const log = deps.log || (() => {});
  const now = deps.now || (() => Date.now());
  const dir = () => path.join(store.root || deps.root(), 'autofill');
  const file = (id) => path.join(dir(), `${id}.json`);
  function get(id) { return /^sg-[a-z0-9]{6,20}$/.test(String(id)) ? storeLib.readJson(file(id)) : null; }
  const call = async (ch, p) => { if (!handlers[ch]) return { ok: false, error: 'NO_SUCH_CONTROL' }; try { return await handlers[ch]({}, p); } catch (_) { return { ok: false, error: 'ERROR' }; } };

  async function inventory() {
    let x = {};
    try { x = (typeof deps.inventory === 'function' ? await deps.inventory() : null) || {}; } catch (_) { x = {}; }
    const musicDirs = [path.join(path.dirname(store.root || deps.root()), 'music'), path.join(os.homedir(), 'Music')].concat(Array.isArray(x.music_dirs) ? x.music_dirs : []);
    return {
      voices: names(x.voices), recipes: names(x.recipes), locks: names(x.locks),
      fonts: Array.isArray(x.fonts) ? x.fonts.map(String) : scanFiles(fontDirs(), FONT, 400),
      music: Array.isArray(x.music) ? x.music.map(String) : scanFiles(musicDirs, AUDIO, 200),
    };
  }

  /** the current values per section (what the preview compares against) */
  async function current(ch) {
    if (!ch) return {};
    const eng = await call('yt:engage-settings', { channel_id: ch.id });
    const pick = (o, keys) => { const out = {}; for (const k of keys) if (o && o[k] !== undefined) out[k] = o[k]; return out; };
    const prof = ch.profile || {};
    return {
      channel: pick(ch, ['name', 'niche', 'topics', 'audience', 'tone', 'format', 'target_seconds', 'language', 'voice', 'visual', 'music', 'meta_style', 'made_for_kids', 'cadence']),
      profile: { about: prof.about || {}, host: pick(prof.host || {}, ['who', 'personality', 'speech', 'catchphrases', 'never_says']), continuity: prof.continuity },
      host: pick(ch.host || {}, ['enabled', 'name', 'look', 'appears', 'animate', 'in_thumbnail']),
      facts: (prof.facts || []).map((f) => ({ text: f.text, kind: f.kind })),
      content: ch.content || {},
      extras: { brand: pick(ch.brand || {}, ['enabled', 'accent', 'text', 'font_file']), key_cards: pick(ch.key_cards || {}, ['enabled', 'numbers', 'quotes', 'places']), shorts_cut: pick(ch.shorts_cut || {}, ['enabled', 'auto', 'count']) },
      workflows: { use: (ch.comfy && ch.comfy.use) || 'comfy' },
      languages: pick(ch.languages || {}, ['targets', 'localize', 'captions']),
      insight: ch.insight || {},
      comments: (eng && eng.ok && eng.settings && eng.settings.comments) || {},
    };
  }
  function sectionDiff(cur, sug) {
    const out = {};
    for (const s of SECTIONS) {
      if (sug[s] === undefined) continue;
      const rows = [];
      const walk = (a, b, pre) => {
        if (isObj(b)) { for (const k of Object.keys(b)) walk(isObj(a) ? a[k] : undefined, b[k], pre ? `${pre}.${k}` : k); return; }
        if (JSON.stringify(a) !== JSON.stringify(b)) rows.push({ path: pre || s, before: a === undefined || a === '' ? '—' : (typeof a === 'string' ? a : JSON.stringify(a)).slice(0, 400), after: (typeof b === 'string' ? b : JSON.stringify(b)).slice(0, 400) });
      };
      if (s === 'facts') { const have = new Set((cur.facts || []).map((f) => String(f.text).toLowerCase())); for (const f of sug.facts) if (!have.has(f.text.toLowerCase())) rows.push({ path: `fact (${f.kind})`, before: '—', after: f.text }); }
      else if (s === 'workflows') { walk(cur.workflows, { use: sug.workflows.use }, ''); if (sug.workflows.rebuild) rows.push({ path: 'rebuild', before: '—', after: 'build the workflows again from what ComfyUI has' }); }
      else if (s === 'host') { const h = Object.assign({}, sug.host); delete h.pictures; walk(cur.host, h, ''); if (sug.host.pictures) rows.push({ path: 'pictures', before: '—', after: '🧪 two test pictures, the first becomes the ⭐ main picture' }); }
      else walk(cur[s], sug[s], '');
      out[s] = rows;
    }
    return out;
  }

  async function suggest(p = {}) {
    const ch = p.channel_id ? store.getChannel(String(p.channel_id)) : null;
    if (p.channel_id && !ch) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    if (!ch && !str(p.idea, 1500)) return { ok: false, error: 'NO_IDEA', message: 'Say what the channel is about (idea), or pick a channel to improve.' };
    const inv = await inventory();
    const cur = await current(ch);
    const writer = ch && ch.writer && ch.writer !== 'auto' ? ch.writer : 'auto';
    const w = await ai.ask({ who: writer, role: 'writer', prompt: prompt({ idea: p.idea }, cur, inv, p.note), signal: p.signal });
    if (!w || !w.ok) return { ok: false, error: 'NO_AI', message: `No AI could write a suggestion (${(w && (w.say || w.error)) || 'no answer'}).` };
    let raw = pipelineLib.parseJson(w.text);
    if (!isObj(raw)) return { ok: false, error: 'BAD_ANSWER', message: 'The AI did not answer with a set-up I can read — try again.' };
    let reviewedBy = null; let reviewNotes = [];
    const rv = await ai.ask({ who: ch && ch.reviewer && ch.reviewer !== 'auto' ? ch.reviewer : 'auto', role: 'reviewer', avoid: w.who, prompt: reviewPrompt({ idea: p.idea }, raw), signal: p.signal });
    if (rv && rv.ok) {
      const j = pipelineLib.parseJson(rv.text);
      reviewedBy = rv.who;
      if (isObj(j) && j.ok === false && isObj(j.fixed)) { raw = Object.assign({}, raw, j.fixed); reviewNotes = list(j.notes, 10, 300); }
    }
    const s = sanitize(raw, inv, ch);
    const id = `sg-${crypto.randomBytes(5).toString('hex')}`;
    const rec = { id, at: new Date(now()).toISOString(), channel_id: ch ? ch.id : null, idea: str(p.idea, 1500) || null, by: w.who, reviewed_by: reviewedBy && reviewedBy !== w.who ? reviewedBy : null, why: s.why, notes: s.notes.concat(reviewNotes), suggestion: s.suggestion, current: cur, diff: sectionDiff(cur, s.suggestion), applied: null };
    fs.mkdirSync(dir(), { recursive: true });
    storeLib.writeJson(file(id), rec);
    log('yt-autofill', { id, channel: rec.channel_id, step: 'suggested', sections: Object.keys(rec.diff).length, rows: Object.values(rec.diff).reduce((n, r) => n + r.length, 0), by: w.who });
    return Object.assign({ ok: true, sections: SECTIONS, labels: SECTION_LABEL, inventory: { voices: inv.voices.length, recipes: inv.recipes.length, locks: inv.locks.length, fonts: inv.fonts.length, music: inv.music.length } }, { suggestion: rec });
  }

  /** apply the chosen sections through the tab's own handlers → { ok, channel_id, applied: [{ section, ok, message }] } */
  async function apply(p = {}) {
    const rec = get(String(p.suggestion_id || p.id || ''));
    if (!rec) return { ok: false, error: 'NO_SUGGESTION', message: 'That suggestion was not found — ask for a new one.' };
    const want = (Array.isArray(p.sections) && p.sections.length ? p.sections : Object.keys(rec.diff)).filter((s) => SECTIONS.includes(s) && rec.suggestion[s] !== undefined);
    const sug = rec.suggestion;
    const done = [];
    let cid = rec.channel_id || (p.channel_id ? String(p.channel_id) : null);
    if (cid && !store.getChannel(cid)) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    const say = (section, r, okText) => { done.push({ section, ok: !(r && r.ok === false), message: String((r && r.ok === false ? (r.message || r.error) : okText) || 'saved').slice(0, 300) }); return r; };
    // a new channel: made from the channel section (the rest follows into it)
    if (!cid) {
      const r = await call('yt:channel-save', { channel: Object.assign({ name: 'New channel', approval: 'review' }, sug.channel || {}) });
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'FAILED', message: (r && r.message) || 'The channel could not be made.' };
      cid = r.channel.id; say('channel', r, 'channel made');
    } else if (want.includes('channel') && sug.channel) say('channel', await call('yt:channel-save', { channel: Object.assign({}, sug.channel, { id: cid }) }), 'saved');
    const has = (s) => want.includes(s) && sug[s] !== undefined;
    if (has('profile')) say('profile', await call('yt:profile-save', { channel_id: cid, profile: sug.profile }), 'saved');
    if (has('host')) {
      const h = Object.assign({}, sug.host); const pics = h.pictures; delete h.pictures;
      say('host', await call('yt:host', { channel_id: cid, host: h }), 'saved');
      if (pics && p.pictures !== false) {
        const t = await call('yt:profile-image', { channel_id: cid, test: true });
        if (t && t.ok && Array.isArray(t.paths) && t.paths.length) say('host', await call('yt:profile-image', { channel_id: cid, add: { from: t.paths[0], kind: 'test', main: true } }), '🧪 test pictures made, the first is the ⭐ main picture');
        else say('host', { ok: false, message: `No test pictures (${(t && (t.message || t.error)) || 'Stable Diffusion did not answer'}) — make them later with 🧪 Test pictures.` });
      }
    }
    if (has('facts')) {
      const ch = store.getChannel(cid); const have = new Set(((ch.profile && ch.profile.facts) || []).map((f) => String(f.text).toLowerCase()));
      let n = 0;
      for (const f of sug.facts) { if (have.has(f.text.toLowerCase())) continue; const r = await call('yt:profile-fact', { channel_id: cid, add: { text: f.text, kind: f.kind } }); if (r && r.ok !== false) n++; }
      say('facts', { ok: true }, `${n} key fact${n === 1 ? '' : 's'} added`);
    }
    if (has('content')) say('content', await call('yt:channel-save', { channel: { id: cid, content: sug.content } }), 'saved');
    if (has('extras')) {
      const x = sug.extras;
      if (x.brand) say('extras', await call('yt:brand', { channel_id: cid, brand: x.brand }), 'brand kit saved');
      if (x.key_cards || x.shorts_cut) say('extras', await call('yt:channel-save', { channel: clean({ id: cid, key_cards: x.key_cards, shorts_cut: x.shorts_cut }) }), 'cards and Shorts cut saved');
    }
    if (has('workflows')) {
      if (sug.workflows.use) say('workflows', await call('yt:workflow-set', { channel_id: cid, use: sug.workflows.use }), 'saved');
      if (sug.workflows.rebuild) { const r = await call('yt:workflows-rebuild', { channel_id: cid }); say('workflows', r && r.ok === false ? { ok: false, message: `Not rebuilt now (${r.message || r.error}) — they are built when ComfyUI runs.` } : r, 'rebuilt'); }
    }
    if (has('languages')) say('languages', await call('yt:channel-save', { channel: { id: cid, languages: sug.languages } }), 'saved');
    if (has('insight')) say('insight', await call('yt:insight-settings', { channel_id: cid, settings: sug.insight }), 'saved');
    if (has('comments')) say('comments', await call('yt:engage-settings', { channel_id: cid, settings: { comments: sug.comments } }), 'saved');
    rec.applied = { at: new Date(now()).toISOString(), channel_id: cid, sections: want, results: done };
    rec.channel_id = cid;
    storeLib.writeJson(file(rec.id), rec);
    log('yt-autofill', { id: rec.id, channel: cid, step: 'applied', sections: want.length, failed: done.filter((d) => !d.ok).length });
    const failed = done.filter((d) => !d.ok);
    // what the user still does once, for Alfred to ask: switch 🤖 Autopilot on (only they can) and connect YouTube
    const next = [];
    try { const ap = handlers['yt:autopilot'] ? await handlers['yt:autopilot']({}, { channel_id: cid, limit: 1 }) : null; const c0 = ap && ap.channels && ap.channels[0]; if (c0 && c0.mode === 'off') next.push('To let Alfred run it by himself, switch 🤖 Autopilot (or 🗳 Round Table) on for it in 📺 YouTube → 🤖 Autopilot — only you can.'); } catch (_) {}
    try { const st = handlers['yt:status'] ? await handlers['yt:status']({}, {}) : null; if (st && st.upload && !st.upload.connected) next.push('YouTube is not connected yet: press 🔗 Connect YouTube in ⚙ Settings and sign in at Google (until then finished videos are saved for a manual upload).'); } catch (_) {}
    return { ok: true, channel_id: cid, applied: done, next, message: `Applied ${want.length} section${want.length === 1 ? '' : 's'}${failed.length ? ` (${failed.length} step${failed.length === 1 ? '' : 's'} could not be done: ${failed.map((f) => f.message).join(' ')})` : ''}.${next.length ? ` ${next.join(' ')}` : ''}` };
  }

  return { suggest, apply, get, inventory, sanitize: (raw, inv, cur) => sanitize(raw, inv, cur) };
}

function installAutofill(deps) {
  const af = createAutofill(deps);
  const { ipcMain, safe } = deps;
  ipcMain.handle('yt:autofill', safe((p) => (p.suggestion_id ? (af.get(String(p.suggestion_id)) ? { ok: true, suggestion: af.get(String(p.suggestion_id)), labels: SECTION_LABEL } : { ok: false, error: 'NO_SUGGESTION', message: 'That suggestion was not found.' }) : af.suggest(p))));
  ipcMain.handle('yt:autofill-apply', safe((p) => af.apply(p)));
  return af;
}

module.exports = { installAutofill, createAutofill, sanitize, SECTIONS, SECTION_LABEL };
