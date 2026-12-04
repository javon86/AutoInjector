'use strict';
/*
 * yt-book.js — 📺 YouTube ⇄ 📖 Akọwe: turn the user's own books into channel episodes.
 *
 *   kinds   trailer     a 🎞 book trailer: a finished one is reused (one made in 🎬 Video → 🎞 Trailer, else the one
 *                       Akọwe has), or a new one is made from the book's own pictures with video-trailer.js (title
 *                       cards + stills, no video engine needed), else a scripted teaser (voice + pictures)
 *           story60     "the story in 60 seconds": the premise and the stakes, no ending spoilers
 *           chapter     a chapter read aloud word for word (long channel: split into "Part N of M" to fit the
 *                       channel's length; Shorts: the opening as a teaser) — chapter 1 by default
 *           spotlight   a character spotlight (from Akọwe's character sheets)
 *           tale        one story of a short-story collection (each chapter = one story), retold to fit the format
 *
 * Book data comes from Akọwe's own HTTP API (the same calls 🎩 Alfred and the phone reader make):
 *   GET /api/projects (title, author, genre, blurb, idea) · …/branches/main/chapters (list) and /chapters/N (text) ·
 *   …/review/characters · …/pictures (the chapters' chosen pictures) · …/trailer (Akọwe's finished trailer) ·
 *   …/assets/<id>/<v> (downloads)
 * An episode made here carries `book: { project_id, title, author, kind, key, chapter?, part?, parts?, character? }`;
 * its script comes from writeScript() (yt-pipeline calls it before its own writer): a script written from the
 * book and checked by a second AI for faithfulness ("nothing the book doesn't say, no ending spoilers"), or the
 * author's own words for a chapter read aloud. Everything after that (voice, pictures, video, thumbnail, title,
 * review, upload) is the normal pipeline — nothing goes up without the user's approval (or "Publish for me").
 *
 * Per channel (channel.book, set in 📺 → 📖 Books): { project_id, kinds, feed, trailer, spoilers, characters }.
 *   feed: on → the scheduler's new episodes for that channel come from the book, in order (trailer, the story in
 *   60 seconds, chapter 1 part by part, the character spotlights; a collection: one story after another).
 * Logs: ids, kinds, codes and numbers only — never the book's text, a title, a prompt or a token.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const childProcess = require('child_process');
const storeLib = require('./yt-store');
const pipelineLib = require('./yt-pipeline');

const KINDS = Object.freeze(['trailer', 'story60', 'chapter', 'spotlight', 'tale']);
const KIND_LABEL = Object.freeze({ trailer: '🎞 Book trailer', story60: '⏱ The story in 60 seconds', chapter: '🎙 A chapter read aloud', spotlight: '🧑 Character spotlight', tale: '📚 A story from the collection' });
const TRAILER_MODES = Object.freeze(['auto', 'make', 'scripted']);
const DEFAULT_BOOK = Object.freeze({ project_id: '', kinds: ['trailer', 'story60', 'chapter', 'spotlight'], feed: false, collection: false, trailer: 'auto', spoilers: false, characters: 6 });
const B = (pid) => `/api/projects/${encodeURIComponent(pid)}/branches/main`;
const MAX_TEXT = 14000; // characters of book text sent to an AI in one prompt

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function clip(s, n) { return String(s == null ? '' : s).replace(/\u0000/g, '').slice(0, n); }
function words(t) { return String(t || '').trim().split(/\s+/).filter(Boolean).length; }
function exists(p) { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } }
function slug(s) { return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x'; }
class BookError extends Error { constructor(code, message) { super(message); this.code = code; } }
const err = (code, message) => new BookError(code, message);

/** channel.book, cleaned (registered with yt-store, so it is saved with the channel profile). */
function normBook(v, prev) {
  const p = isObj(prev) ? prev : {};
  const o = Object.assign({}, DEFAULT_BOOK, p, isObj(v) ? v : {});
  const kinds = (Array.isArray(o.kinds) ? o.kinds : String(o.kinds || '').split(',')).map((k) => String(k).trim()).filter((k) => KINDS.includes(k));
  return {
    project_id: clip(o.project_id, 120).trim(),
    kinds: kinds.length ? [...new Set(kinds)] : DEFAULT_BOOK.kinds.slice(),
    feed: o.feed === true,
    collection: o.collection === true,
    trailer: TRAILER_MODES.includes(o.trailer) ? o.trailer : 'auto',
    spoilers: o.spoilers === true,
    characters: Math.max(1, Math.min(20, Math.round(Number(o.characters) || DEFAULT_BOOK.characters))),
  };
}
storeLib.registerChannelField('book', normBook);

// ------------------------------------------------------------------ text helpers (pure)
function sentences(text) {
  const out = [];
  for (const para of String(text || '').replace(/\r/g, '').split(/\n\s*\n|\n/)) {
    const p = para.replace(/\s+/g, ' ').trim();
    if (!p || /^[#*_\-=~\s]+$/.test(p) || /^#{1,6}\s/.test(p)) continue; // headings / dividers are not read
    const parts = p.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)/g) || [p];
    parts.map((s) => s.trim()).filter(Boolean).forEach((s, i) => out.push({ text: s, para: i === 0 }));
  }
  return out;
}
/** Split a chapter into parts of about `target` words (sentence boundaries; a small last part joins the one before). */
function splitParts(text, target) {
  const ss = sentences(text);
  const parts = [];
  let cur = [], n = 0;
  for (const s of ss) {
    const w = words(s.text);
    if (n && n + w > target) { parts.push(cur); cur = []; n = 0; }
    cur.push(s); n += w;
  }
  if (cur.length) {
    if (parts.length && n < target * 0.3) parts[parts.length - 1] = parts[parts.length - 1].concat(cur);
    else parts.push(cur);
  }
  return parts;
}
/** Sentences → scenes of about `per` words (a new paragraph prefers a new scene). */
function toScenes(ss, count) {
  const total = ss.reduce((a, s) => a + words(s.text), 0);
  const per = Math.max(12, Math.ceil(total / Math.max(1, count)));
  const scenes = [];
  let cur = [], n = 0;
  for (const s of ss) {
    const w = words(s.text);
    if (n && (n + w > per * 1.25 || (s.para && n >= per * 0.6))) { scenes.push(cur.join(' ')); cur = []; n = 0; }
    cur.push(s.text); n += w;
  }
  if (cur.length) scenes.push(cur.join(' '));
  return scenes;
}
function partCount(wordsInChapter, target) {
  if (!wordsInChapter || !target) return 1;
  const full = Math.floor(wordsInChapter / target);
  const rest = wordsInChapter - full * target;
  return Math.max(1, full + (rest >= target * 0.3 || !full ? 1 : 0));
}
function bookTitle(b) { return clip((b && ((b.profile && b.profile.title) || b.title || b.name || b.project_id)) || '', 150); }

// ------------------------------------------------------------------ prompts (to the AIs; never logged)
function bookBrief(book) {
  return [
    `Book: “${book.title}”${book.author ? ` by ${book.author}` : ''}${book.genre ? ` (${book.genre})` : ''}`,
    book.blurb ? `Back-cover blurb: ${clip(book.blurb, 2500)}` : '',
    book.idea && !book.blurb ? `The book's idea: ${clip(book.idea, 2500)}` : '',
    book.chapters && book.chapters.length ? `Chapters: ${book.chapters.slice(0, 40).map((c) => `${c.number}. ${c.title || ''}`).join(' · ')}` : '',
  ].filter(Boolean).join('\n');
}
const PROMPTS = {
  write(kind, ch, book, src, opts = {}) {
    const b = pipelineLib.budget(ch);
    const what = {
      trailer: 'a gripping TEASER for the book (a trailer read by a narrator): set the world, the hero, the stakes and a question the viewer wants answered — then "Read the book" at the end.',
      story60: `the story of the book in ${ch.format === 'shorts' ? '60 seconds' : `about ${Math.max(1, Math.round(b.secs / 60))} minutes`}: who, where, what they want, what stands in the way, why it matters.`,
      spotlight: 'a CHARACTER SPOTLIGHT: who this character is, what they want, what they fear, one telling moment from the book — make the viewer want to meet them.',
      tale: 'this short story retold for the video (a narrator tells it, keeping its best lines and its voice).',
    }[kind];
    return [
      `You write the narration script for a YouTube ${ch.format === 'shorts' ? 'Short (vertical 9:16)' : 'video'} about the author's OWN book (a voice reads it over pictures).`,
      bookBrief(book),
      src ? `${kind === 'spotlight' ? 'The character' : kind === 'tale' ? 'The story' : 'From the book'}:\n${clip(src, MAX_TEXT)}` : '',
      `Write ${what}`,
      `Length: about ${b.words} words of narration in total (${b.secs} seconds), ${b.scenes.min}–${b.scenes.max} scenes. Language: ${ch.language}.`,
      'Rules: the first sentence is the hook. Stay faithful to the book — invent nothing it does not say about its people, places or events.',
      opts.spoilers ? '' : 'NO SPOILERS: never reveal the ending, a twist or who lives or dies.',
      'Each scene has "narration" (the words spoken), "visual" (a picture prompt for Stable Diffusion in the book\'s mood — subject, setting, light, style; no words or letters in the picture) and "onscreen" (at most 6 words, or "").',
      ch.visual && ch.visual.style ? `The pictures' style: ${ch.visual.style}` : '',
      opts.fix ? `Fix these problems:\n- ${opts.fix.join('\n- ')}` : '',
      opts.note ? `The author asks: ${clip(opts.note, 1000)}` : '',
      'Answer with ONLY a JSON object: {"title": "a short working title", "scenes": [{"narration": "...", "visual": "...", "onscreen": "..."}]}',
    ].filter(Boolean).join('\n\n');
  },
  review(kind, ch, book, src, scenes, opts = {}) {
    const b = pipelineLib.budget(ch);
    return [
      'You are the second reviewer of a YouTube narration script about an author\'s own novel. Be strict and short.',
      bookBrief(book),
      src ? `The source:\n${clip(src, MAX_TEXT)}` : '',
      `Check: (1) faithfulness — list everything the script says that the book does not (invented people, events, facts); (2) ${opts.spoilers ? 'nothing misleading' : 'spoilers — the ending, twists, deaths must not be revealed'}; (3) the hook in the first sentence; (4) the length fits ${b.secs} seconds (about ${b.words} words); (5) anything against YouTube's rules.`,
      'If anything must change, give the corrected scenes (same shape). If it is fine, give "scenes": [].',
      'Answer with ONLY a JSON object: {"ok": true|false, "hook_ok": true|false, "length_ok": true|false, "flagged_facts": ["..."], "issues": ["..."], "scenes": []}',
      `The script:\n${JSON.stringify({ scenes })}`,
    ].filter(Boolean).join('\n\n');
  },
  visuals(ch, book, scenes) {
    return [
      `Give one picture prompt per scene for a video that reads a chapter of “${book.title}”${book.genre ? ` (${book.genre})` : ''} aloud.`,
      ch.visual && ch.visual.style ? `The pictures' style: ${ch.visual.style}` : '',
      'Each prompt: subject, setting, light, style for Stable Diffusion; no words or letters in the picture; faithful to the text.',
      `The scenes (${scenes.length}):\n${scenes.map((s, i) => `${i + 1}. ${clip(s, 600)}`).join('\n')}`,
      `Answer with ONLY a JSON object: {"visuals": ["…", …]} with exactly ${scenes.length} prompts.`,
    ].filter(Boolean).join('\n\n');
  },
};

// ------------------------------------------------------------------ ffmpeg (an imported trailer)
function runFf(bin, args, ms = 300000) {
  return new Promise((resolve) => {
    let errText = '';
    let p;
    try { p = childProcess.spawn(bin, ['-hide_banner', '-nostdin', '-y', ...args], { windowsHide: true }); } catch (e) { resolve({ ok: false, code: 'FFMPEG_START', stderr: '' }); return; }
    const t = setTimeout(() => { try { p.kill(); } catch (_) {} }, ms);
    p.stderr.on('data', (d) => { errText = (errText + d).slice(-20000); });
    p.on('error', () => { clearTimeout(t); resolve({ ok: false, code: 'FFMPEG_START', stderr: errText }); });
    p.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, code, stderr: errText }); });
  });
}
function parseDuration(stderr) {
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(stderr || ''));
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

// ------------------------------------------------------------------ the bridge
/**
 * deps: { store, pipeline?, ai: { ask({ who, role, prompt, signal, avoid }) }, akowe: { api(method, path, body, ms) →
 * { status, json }, conn() → { base, token } }, trailer: () → video-trailer maker | null, ffmpeg: () → path | null,
 * log, now, notify }
 */
function createYtBook(deps) {
  const { store } = deps;
  const log = deps.log || (() => {});
  const now = deps.now || Date.now;
  const ffmpeg = () => { try { return (typeof deps.ffmpeg === 'function' ? deps.ffmpeg() : deps.ffmpeg) || null; } catch (_) { return null; } };
  const trailerMaker = () => { try { return typeof deps.trailer === 'function' ? deps.trailer() : deps.trailer || null; } catch (_) { return null; } };
  const cache = new Map(); // project_id -> { at, book }
  const CACHE_MS = 10 * 60 * 1000;

  // ---------------- Akọwe
  async function api(method, p, body, ms) {
    if (!deps.akowe || typeof deps.akowe.api !== 'function') throw err('NO_AKOWE', 'Akọwe (the book writer) is not part of this app.');
    let r;
    // a book page read carries ?peek=1 (like 🎩 Alfred's): looking is not the author opening the book in Akọwe
    const q = method === 'GET' && /^\/api\/projects\/[^/?]+\/branches\//.test(p) && !/[?&]peek=/.test(p) ? `${p}${p.includes('?') ? '&' : '?'}peek=1` : p;
    try { r = await deps.akowe.api(method, q, body, ms || 15000); } catch (_) { r = { status: 0 }; }
    if (!r || !r.status) throw err('AKOWE_OFF', 'Akọwe is not running — open the 📖 Akọwe tab (it starts with the app), then try again.');
    if (r.status === 404) throw err('NOT_FOUND', 'Akọwe does not have that (the book, chapter or picture is gone).');
    if (r.status >= 400) throw err('AKOWE_ERROR', `Akọwe said no (${r.status}).`);
    return r.json;
  }
  /** Download one of Akọwe's assets (a picture, the trailer) to a file. */
  function download(assetPath, dest, maxBytes = 1024 * 1024 * 1024) {
    return new Promise((resolve) => {
      let c = null;
      try { c = deps.akowe && typeof deps.akowe.conn === 'function' ? deps.akowe.conn() : null; } catch (_) { c = null; }
      if (!c || !c.base || !c.token || !/^\/api\//.test(String(assetPath))) { resolve({ ok: false, code: 'AKOWE_OFF' }); return; }
      let u;
      try { u = new URL(String(c.base).replace(/\/$/, '') + assetPath); if (!u.searchParams.has('peek')) u.searchParams.set('peek', '1'); } catch (_) { resolve({ ok: false, code: 'BAD_URL' }); return; }
      if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname)) { resolve({ ok: false, code: 'NOT_LOCAL' }); return; } // the token only ever goes to the local Akọwe
      const lib = u.protocol === 'https:' ? https : http;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.part`;
      const req = lib.get(u, { headers: { Authorization: `Bearer ${c.token}` }, timeout: 120000 }, (res) => {
        if (res.statusCode !== 200) { res.resume(); resolve({ ok: false, code: `HTTP_${res.statusCode}` }); return; }
        const out = fs.createWriteStream(tmp);
        let n = 0, aborted = false;
        res.on('data', (d) => { n += d.length; if (n > maxBytes && !aborted) { aborted = true; req.destroy(); out.destroy(); try { fs.unlinkSync(tmp); } catch (_) {} resolve({ ok: false, code: 'TOO_BIG' }); } });
        res.pipe(out);
        out.on('finish', () => { if (aborted) return; try { fs.renameSync(tmp, dest); resolve({ ok: true, path: dest, bytes: n, mime: String(res.headers['content-type'] || '') }); } catch (_) { resolve({ ok: false, code: 'WRITE_FAILED' }); } });
        out.on('error', () => resolve({ ok: false, code: 'WRITE_FAILED' }));
      });
      req.on('timeout', () => req.destroy());
      req.on('error', () => resolve({ ok: false, code: 'NETWORK' }));
    });
  }
  async function listBooks() {
    const list = await api('GET', '/api/projects');
    return (Array.isArray(list) ? list : []).filter((b) => b && b.project_id && !b.test_book).map((b) => ({
      project_id: b.project_id, title: bookTitle(b), author: clip(b.profile && b.profile.author, 120), genre: clip(b.profile && b.profile.genre, 120), open: b.open === true,
    }));
  }
  /** Everything a plan needs about one book (cached 10 minutes). */
  async function readBook(pid, { fresh } = {}) {
    const c = cache.get(pid);
    if (c && !fresh && now() - c.at < CACHE_MS) return c.book;
    const list = await api('GET', '/api/projects');
    const b = (Array.isArray(list) ? list : []).find((x) => x && x.project_id === pid);
    if (!b) throw err('NO_BOOK', 'That book is not in Akọwe (any more).');
    const p = b.profile || {};
    const book = { project_id: pid, title: bookTitle(b), author: clip(p.author, 200), genre: clip(p.genre, 120), blurb: clip(p.blurb, 3000), idea: clip(p.idea, 4000), chapters: [], characters: [], trailer: null, pictures: {} };
    try { const r = await api('GET', `${B(pid)}/chapters`); book.chapters = ((r && r.chapters) || []).filter((x) => x && Number.isInteger(x.number)).map((x) => ({ number: x.number, title: clip(x.title, 150), words: Number(x.words) || 0 })); } catch (e) { if (e.code === 'AKOWE_OFF') throw e; }
    try { const r = await api('GET', `${B(pid)}/review/characters`); book.characters = ((r && r.characters) || []).filter((x) => x && x.name).map((x) => ({ record_id: x.record_id, name: clip(x.name, 120), sheet: isObj(x.sheet) ? x.sheet : {}, voice: isObj(x.voice) ? x.voice : {} })); } catch (_) {}
    try { const r = await api('GET', `${B(pid)}/trailer`); const t = r && r.trailer; if (t && (t.mp4 || t.webm)) book.trailer = { mp4: t.mp4 && t.mp4.url, webm: t.webm && t.webm.url, seconds: t.seconds || null, at: t.at || null, out_of_date: !!r.out_of_date }; } catch (_) {}
    try {
      const r = await api('GET', `${B(pid)}/pictures`);
      for (const chp of (r && r.chapters) || []) {
        const pics = (chp.pictures || []).map((x) => x.picture && !x.picture.vector && x.picture.url).filter(Boolean);
        if (pics.length && Number.isInteger(chp.number)) book.pictures[chp.number] = pics.slice(0, 12);
      }
    } catch (_) {}
    cache.set(pid, { at: now(), book });
    return book;
  }
  async function chapterText(pid, n) {
    const r = await api('GET', `${B(pid)}/chapters/${Number(n)}`);
    if (!r || !r.text) throw err('NO_CHAPTER', `Chapter ${n} has no written text yet.`);
    return { number: r.number, title: clip(r.title, 150), text: String(r.text), of: r.of };
  }

  // ---------------- what a channel can make from a book
  function made(channelId) {
    const out = new Map();
    for (const e of store.listEpisodes({ channel_id: channelId })) if (e.book && e.book.key && e.state !== 'dropped') out.set(e.book.key, { id: e.id, state: e.state });
    return out;
  }
  function itemsFor(ch, book, settings) {
    const s = settings || normBook(ch.book);
    const b = pipelineLib.budget(ch);
    const items = [];
    const add = (it) => { if (s.kinds.includes(it.kind)) items.push(it); };
    if (s.collection) {
      for (const c of book.chapters) add({ kind: 'tale', chapter: c.number, key: `tale:${c.number}`, label: `${KIND_LABEL.tale}: ${c.title || `story ${c.number}`}` });
      if (!s.kinds.includes('tale')) for (const c of book.chapters) if (s.kinds.includes('chapter')) items.push({ kind: 'chapter', chapter: c.number, part: 1, parts: 1, key: `chapter:${c.number}:1`, label: `${KIND_LABEL.chapter}: ${c.title || `story ${c.number}`}` });
      add({ kind: 'trailer', key: 'trailer', label: KIND_LABEL.trailer });
      return items;
    }
    add({ kind: 'trailer', key: 'trailer', label: KIND_LABEL.trailer });
    add({ kind: 'story60', key: 'story60', label: ch.format === 'shorts' ? KIND_LABEL.story60 : `⏱ The story in ${Math.max(1, Math.round(b.secs / 60))} minutes` });
    const c1 = book.chapters.find((c) => c.number === 1) || book.chapters[0];
    if (c1) {
      const parts = ch.format === 'shorts' ? 1 : partCount(c1.words, b.words);
      for (let i = 1; i <= parts; i++) add({ kind: 'chapter', chapter: c1.number, part: i, parts, key: `chapter:${c1.number}:${i}`, label: `${ch.format === 'shorts' ? '🎙 The first page of' : '🎙'} chapter ${c1.number}${c1.title ? ` “${c1.title}”` : ''}${parts > 1 ? ` — part ${i} of ${parts}` : ''}` });
    }
    for (const c of book.characters.slice(0, s.characters)) add({ kind: 'spotlight', character: c.name, key: `spotlight:${slug(c.name)}`, label: `${KIND_LABEL.spotlight}: ${c.name}` });
    return items;
  }
  function cacheFile(chId) { return path.join(store.channelDir(chId), 'book-plan.json'); }
  /** 📖 → what this channel can make from its book, and what it already made. */
  async function plan(channelId, { project_id, fresh } = {}) {
    const ch = store.getChannel(channelId);
    if (!ch) throw err('NO_CHANNEL', 'That channel was not found.');
    const s = normBook(Object.assign({}, ch.book, project_id ? { project_id } : {}));
    if (!s.project_id) throw err('NO_BOOK_SET', 'Choose a book for this channel first (📺 → 📖 Books).');
    const book = await readBook(s.project_id, { fresh });
    const done = made(ch.id);
    const items = itemsFor(ch, book, s).map((it) => Object.assign(it, { made: done.get(it.key) || null }));
    // saved for the scheduler's "feed" (it picks the next item without waiting for Akọwe)
    try { storeLib.writeJson(cacheFile(ch.id), { at: new Date(now()).toISOString(), project_id: s.project_id, book: { title: book.title, author: book.author }, items: items.map(({ made: _m, ...x }) => x) }); } catch (_) {}
    const next = items.find((x) => !x.made) || null;
    return { ok: true, channel_id: ch.id, settings: s, book: { project_id: book.project_id, title: book.title, author: book.author, genre: book.genre, chapters: book.chapters.length, characters: book.characters.map((c) => c.name), trailer: book.trailer ? { seconds: book.trailer.seconds, out_of_date: book.trailer.out_of_date } : null, pictures: Object.values(book.pictures).reduce((a, x) => a + x.length, 0) }, items, next };
  }

  // ---------------- make one
  function topicOf(it, book) {
    const t = book.title;
    if (it.kind === 'trailer') return `${t} — book trailer`;
    if (it.kind === 'story60') return `${t} — the story in 60 seconds`;
    if (it.kind === 'chapter') return `${t} — chapter ${it.chapter}${it.parts > 1 ? `, part ${it.part} of ${it.parts}` : ''}`;
    if (it.kind === 'spotlight') return `${t} — meet ${it.character}`;
    return `${t} — story ${it.chapter}`;
  }
  function markBook(ep, it, book, ch) {
    return {
      project_id: book.project_id, title: book.title, author: book.author, kind: it.kind, key: it.key,
      chapter: it.chapter || undefined, part: it.part || undefined, parts: it.parts || undefined, character: it.character || undefined,
      trailer: it.kind === 'trailer' ? normBook(ch.book).trailer : undefined, spoilers: normBook(ch.book).spoilers,
    };
  }
  /** Make an episode from the book now: { channel_id, kind, chapter?, part?, character?, project_id?, publish_at? }. */
  async function make(p) {
    const ch = store.getChannel(String(p.channel_id || '')) || null;
    if (!ch) throw err('NO_CHANNEL', 'Which channel? (channel_id)');
    const s = normBook(Object.assign({}, ch.book, p.project_id ? { project_id: p.project_id } : {}));
    if (!s.project_id) throw err('NO_BOOK_SET', 'Choose a book for this channel first (📺 → 📖 Books).');
    const book = await readBook(s.project_id);
    const all = itemsFor(ch, book, Object.assign({}, s, { kinds: KINDS.slice() }));
    let it = null;
    const kind = String(p.kind || '');
    if (!kind || kind === 'next') { const done = made(ch.id); it = itemsFor(ch, book, s).find((x) => !done.has(x.key)) || null; if (!it) throw err('ALL_MADE', 'Everything this channel can make from the book is made already.'); }
    else if (!KINDS.includes(kind)) throw err('BAD_KIND', `Kinds: ${KINDS.join(', ')}.`);
    else if (kind === 'spotlight') {
      const want = String(p.character || '').trim().toLowerCase();
      const c = book.characters.find((x) => x.name.toLowerCase() === want) || book.characters.find((x) => want && x.name.toLowerCase().includes(want)) || (!want ? book.characters[0] : null);
      if (!c) throw err('NO_CHARACTER', book.characters.length ? `Characters in the book: ${book.characters.map((x) => x.name).join(', ')}.` : 'The book has no character sheets yet (Akọwe → Characters).');
      it = { kind, character: c.name, key: `spotlight:${slug(c.name)}` };
    } else if (kind === 'chapter' || kind === 'tale') {
      const n = Number.isInteger(Number(p.chapter)) && Number(p.chapter) > 0 ? Number(p.chapter) : 1;
      const c = book.chapters.find((x) => x.number === n);
      if (!c) throw err('NO_CHAPTER', book.chapters.length ? `The book has chapters 1–${book.chapters.length} written.` : 'The book has no written chapters yet.');
      if (kind === 'tale') it = { kind, chapter: n, key: `tale:${n}` };
      else {
        const parts = ch.format === 'shorts' ? 1 : partCount(c.words, pipelineLib.budget(ch).words);
        const part = Math.max(1, Math.min(parts, Number(p.part) || 1));
        it = { kind, chapter: n, part, parts, key: `chapter:${n}:${part}` };
      }
    } else it = all.find((x) => x.kind === kind) || { kind, key: kind };
    const r = store.createEpisode(ch.id, { topic: topicOf(it, book), publish_at: p.publish_at, origin: 'book' });
    if (!r.ok) return r;
    const ep = store.updateEpisode(r.episode.id, (e) => { e.book = markBook(e, it, book, ch); e.steps = Object.assign({}, e.steps, { idea: { done_at: new Date(now()).toISOString(), source: 'book' } }); return e; });
    log('yt-book', { id: ep.id, step: 'created', kind: it.kind, chapter: it.chapter, part: it.part });
    return { ok: true, episode: ep, item: it };
  }

  // ---------------- the scheduler's "feed": a new scheduled episode of a channel that feeds from its book
  function feed(epId) {
    const ep = store.getEpisode(epId);
    if (!ep || ep.book || ep.topic || (ep.steps && ep.steps.idea) || ep.origin !== 'scheduler') return false;
    const ch = store.getChannel(ep.channel_id);
    const s = ch && normBook(ch.book);
    if (!s || !s.feed || !s.project_id) return false;
    const saved = storeLib.readJson(cacheFile(ch.id));
    if (!saved || saved.project_id !== s.project_id || !Array.isArray(saved.items)) { plan(ch.id).catch(() => {}); return false; } // next time
    const done = made(ch.id);
    const it = saved.items.find((x) => x && x.key && !done.has(x.key) && s.kinds.includes(x.kind));
    if (!it) return false;
    const book = { project_id: s.project_id, title: clip(saved.book && saved.book.title, 150), author: clip(saved.book && saved.book.author, 200) };
    store.updateEpisode(ep.id, (e) => { e.topic = topicOf(it, book); e.book = markBook(e, it, book, ch); e.steps = Object.assign({}, e.steps, { idea: { done_at: new Date(now()).toISOString(), source: 'book' } }); return e; });
    log('yt-book', { id: ep.id, step: 'fed', kind: it.kind });
    plan(ch.id).catch(() => {}); // refresh the saved plan for the next slot
    return true;
  }

  // ---------------- the script (yt-pipeline asks before its own writer)
  async function ask(role, who, prompt, signal, avoid) {
    if (!deps.ai || typeof deps.ai.ask !== 'function') throw err('NO_AI', 'No AI is connected to write with.');
    const r = await deps.ai.ask({ who: who || 'auto', role, prompt, signal, avoid });
    if (signal && signal.aborted) throw err('CANCELLED', 'Stopped.');
    if (!r || !r.ok) throw err(r && r.error === 'CANCELLED' ? 'CANCELLED' : 'AI_FAILED', `The AI could not answer: ${(r && (r.say || r.message)) || 'no answer'} (it will be tried again).`);
    return r;
  }
  async function written(kind, ep, ch, book, src, ctx) {
    const opts = { spoilers: !!(ep.book && ep.book.spoilers), note: ctx && ctx.note };
    const write = async (extra) => {
      const r = await ask('writer', ch.writer, PROMPTS.write(kind, ch, book, src, Object.assign({}, opts, extra)), ctx && ctx.signal);
      const obj = pipelineLib.parseJson(r.text);
      const scenes = (obj && Array.isArray(obj.scenes) ? obj.scenes : []).map(storeLib.normScene).filter((x) => x.narration);
      if (!scenes.length) throw err('BAD_AI_ANSWER', 'The AI\'s script had no scenes in it (it will be tried again).');
      for (const x of scenes) if (!x.visual) x.visual = `${book.genre || 'novel'} illustration, ${x.narration.slice(0, 200)}`;
      return { scenes, title: obj.title ? clip(obj.title, 150) : '', who: r.who };
    };
    let draft = await write({});
    const hard = (sc) => pipelineLib.checkScript(sc, ch).filter((i) => ['TOO_LONG', 'TOO_SHORT', 'TOO_MANY_SCENES', 'NO_SCENES'].includes(i.code));
    if (hard(draft.scenes).length) draft = await write({ fix: hard(draft.scenes).map((i) => i.message) });
    const rv = await ask('reviewer', ch.reviewer, PROMPTS.review(kind, ch, book, src, draft.scenes, opts), ctx && ctx.signal, draft.who);
    const obj = pipelineLib.parseJson(rv.text) || {};
    const fixed = Array.isArray(obj.scenes) ? obj.scenes.map(storeLib.normScene).filter((x) => x.narration) : [];
    let scenes = draft.scenes, revised = false;
    if (fixed.length && !hard(fixed).some((i) => i.code !== 'TOO_SHORT')) {
      fixed.forEach((x, i) => { if (!x.visual) x.visual = (draft.scenes[i] && draft.scenes[i].visual) || x.narration.slice(0, 300); });
      scenes = fixed; revised = true;
    }
    const review = {
      by: rv.who || null, same_ai: !!(rv.who && draft.who && rv.who === draft.who), ok: obj.ok !== false, revised, hook_ok: obj.hook_ok !== false, length_ok: obj.length_ok !== false,
      flagged_facts: (Array.isArray(obj.flagged_facts) ? obj.flagged_facts : []).map((x) => clip(x, 300)).slice(0, 12),
      issues: (Array.isArray(obj.issues) ? obj.issues : []).map((x) => clip(x, 300)).slice(0, 12),
      rules: pipelineLib.checkScript(scenes, ch), parsed: !!pipelineLib.parseJson(rv.text), from_book: true, at: new Date(now()).toISOString(),
    };
    return { title: draft.title, writer: draft.who || null, scenes, review };
  }
  /** The chapter (or its part) in the author's own words, scene by scene; picture prompts from an AI (or the text). */
  async function verbatim(ep, ch, book, ctx) {
    const b = pipelineLib.budget(ch);
    const c = await chapterText(book.project_id, ep.book.chapter || 1);
    let ss;
    if (ch.format === 'shorts') {
      ss = [];
      let n = 0;
      for (const s of sentences(c.text)) { const w = words(s.text); if (n && n + w > b.words - 10) break; ss.push(s); n += w; }
      ss.push({ text: `Keep reading “${book.title}”.`, para: true });
    } else {
      const parts = splitParts(c.text, b.words);
      const i = Math.max(1, Math.min(parts.length, ep.book.part || 1)) - 1;
      ss = parts[i] || [];
      if (parts.length > 1 && i === 0) ss = [{ text: `“${book.title}”, chapter ${c.number}${c.title ? `: ${c.title}` : ''}. Part one of ${parts.length}.`, para: true }].concat(ss);
      else if (parts.length > 1) ss = [{ text: `Chapter ${c.number}, part ${i + 1} of ${parts.length}.`, para: true }].concat(ss);
      else ss = [{ text: `“${book.title}”, chapter ${c.number}${c.title ? `: ${c.title}` : ''}.`, para: true }].concat(ss);
      if (ep.book.parts !== parts.length) store.updateEpisode(ep.id, (e) => { e.book = Object.assign({}, e.book, { parts: parts.length }); return e; });
    }
    if (!ss.length) throw err('NO_CHAPTER', 'That part of the chapter is empty.');
    const total = ss.reduce((a, s) => a + words(s.text), 0);
    const count = Math.max(b.scenes.min, Math.min(b.scenes.max, Math.round(total / (ch.format === 'shorts' ? 18 : 60))));
    const texts = toScenes(ss, count);
    let prompts = null, who = null;
    try {
      const r = await ask('writer', ch.writer, PROMPTS.visuals(ch, book, texts), ctx && ctx.signal);
      const obj = pipelineLib.parseJson(r.text);
      if (obj && Array.isArray(obj.visuals) && obj.visuals.length >= texts.length) { prompts = obj.visuals.map((x) => clip(x, 1500)); who = r.who; }
    } catch (e) { if (e.code === 'CANCELLED') throw e; }
    const scenes = texts.map((t, i) => storeLib.normScene({ narration: t, visual: (prompts && prompts[i]) || `${book.genre || 'novel'} illustration: ${t.slice(0, 220)}`, onscreen: i === 0 ? clip(c.title || `Chapter ${c.number}`, 40) : '' }));
    return { title: `${book.title} — chapter ${c.number}`, writer: 'book', visuals_by: who, scenes, review: { by: 'book', same_ai: false, ok: true, revised: false, hook_ok: true, length_ok: true, flagged_facts: [], issues: [], rules: [], verbatim: true, from_book: true, at: new Date(now()).toISOString() } };
  }
  /** The book's own chapter pictures as the scenes' pictures (the pipeline makes the rest). */
  async function bookPictures(ep, book, scenes) {
    const urls = (ep.book.chapter && book.pictures[ep.book.chapter]) || [];
    if (!urls.length) return null;
    const files = [];
    for (let i = 0; i < Math.min(urls.length, scenes.length); i++) {
      const dest = path.join(ep.dir, `book-pic-${String(i + 1).padStart(2, '0')}.img`);
      const r = exists(dest) ? { ok: true, path: dest } : await download(urls[i], dest, 40 * 1024 * 1024);
      if (!r.ok) break;
      // the right extension (ffmpeg and the player look at it)
      let head = Buffer.alloc(0); try { const fd = fs.openSync(r.path, 'r'); head = Buffer.alloc(12); fs.readSync(fd, head, 0, 12, 0); fs.closeSync(fd); } catch (_) {}
      const ext = head[0] === 0x89 ? '.png' : head[0] === 0xff ? '.jpg' : head.slice(8, 12).toString() === 'WEBP' ? '.webp' : null;
      if (!ext) break;
      const final = r.path.replace(/\.img$/, ext);
      try { if (r.path !== final) fs.renameSync(r.path, final); } catch (_) { break; }
      files.push(final);
    }
    if (!files.length) return null;
    // spread the pictures over the scenes (the first scenes get them; the pipeline makes pictures for the others)
    const visuals = scenes.map((_, i) => files[i] || null);
    return { visuals, visual_kinds: visuals.map((v) => (v ? 'picture' : null)) };
  }

  /** An existing trailer → this episode's finished video (Shorts: re-framed 9:16 and at most 59 s). */
  async function importTrailer(ep, ch, book, ctx) {
    const bin = ffmpeg();
    if (!bin) return null;
    let src = null, from = null;
    const tm = trailerMaker();
    if (tm && typeof tm.list === 'function') {
      try { const l = await tm.list({ book: book.title }); const it = l && l.items && l.items[0]; if (it && (exists(it.mp4) || exists(it.path))) { src = exists(it.mp4) ? it.mp4 : it.path; from = 'video-tab'; } } catch (_) {}
    }
    if (!src && book.trailer && (book.trailer.mp4 || book.trailer.webm)) {
      const dest = path.join(ep.dir, `akowe-trailer${book.trailer.mp4 ? '.mp4' : '.webm'}`);
      const r = exists(dest) ? { ok: true, path: dest } : await download(book.trailer.mp4 || book.trailer.webm, dest);
      if (r.ok) { src = r.path; from = 'akowe'; }
    }
    if (!src && ep.book.trailer === 'make' && tm && typeof tm.make === 'function') { src = await makeStillsTrailer(ep, book, tm); from = src ? 'made' : null; }
    if (!src) return null;
    if (ctx && ctx.signal && ctx.signal.aborted) throw err('CANCELLED', 'Stopped.');
    const out = path.join(ep.dir, 'video.mp4');
    const shorts = ch.format === 'shorts';
    const vf = shorts
      ? 'split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2[bg];[b]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuv420p'
      : 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p';
    const r = await runFf(bin, ['-i', src, '-map', '0:v:0', '-map', '0:a?', '-vf', vf, ...(shorts ? ['-t', '59'] : []), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-r', '30', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out]);
    if (!r.ok || !exists(out)) { log('yt-book', { id: ep.id, step: 'trailer-import', outcome: 'ffmpeg-failed', code: r.code }); return null; }
    const probe = await runFf(bin, ['-i', out, '-f', 'null', '-t', '0', '-']);
    const seconds = parseDuration(probe.stderr) || null;
    // three frames for the thumbnails (the thumbnail step puts the title on them)
    const frames = [];
    for (let i = 0; i < 3; i++) {
      const f = path.join(ep.dir, `trailer-frame-${i + 1}.jpg`);
      const at = seconds ? (seconds * (0.2 + i * 0.3)).toFixed(2) : String(1 + i * 3);
      const fr = await runFf(bin, ['-ss', at, '-i', out, '-frames:v', '1', '-q:v', '3', f], 60000);
      if (fr.ok && exists(f)) frames.push(f);
    }
    log('yt-book', { id: ep.id, step: 'trailer-import', outcome: 'done', from, seconds: seconds ? Math.round(seconds) : undefined, frames: frames.length });
    return { video: out, video_seconds: seconds, visuals: frames, visual_kinds: frames.map(() => 'picture'), from };
  }
  /** 🎞 video-trailer.js: title card → the book's pictures as slow-zoom stills → a closing card (no video engine). */
  async function makeStillsTrailer(ep, book, tm) {
    const urls = [].concat(...Object.keys(book.pictures).sort((a, b) => a - b).map((k) => book.pictures[k])).slice(0, 8);
    if (!urls.length) return null;
    const pics = [];
    for (let i = 0; i < urls.length; i++) {
      const dest = path.join(ep.dir, `trailer-pic-${i + 1}.img`);
      const r = await download(urls[i], dest, 40 * 1024 * 1024);
      if (!r.ok) continue;
      const ext = /png/.test(r.mime) ? '.png' : /webp/.test(r.mime) ? '.webp' : '.jpg';
      const f = dest.replace(/\.img$/, ext);
      try { fs.renameSync(r.path, f); pics.push(f); } catch (_) {}
    }
    if (!pics.length) return null;
    const motions = ['zoom-in', 'pan-left', 'zoom-out', 'pan-right'];
    const items = [{ type: 'card', text: clip(book.title, 110), subtitle: clip(book.author ? `by ${book.author}` : (book.genre || ''), 150), seconds: 3 }]
      .concat(pics.map((p, i) => ({ type: 'still', image: p, seconds: 4, motion: motions[i % motions.length] })))
      .concat([{ type: 'card', text: 'Read the book', subtitle: clip(book.title, 150), seconds: 3 }]);
    let r;
    try { r = await tm.make({ book: book.title, title: clip(book.title, 110), items, wait: true, from: 'youtube' }); } catch (_) { r = null; }
    if (!r || !r.ok) { log('yt-book', { id: ep.id, step: 'trailer-make', outcome: String((r && (r.error || r.code)) || 'failed').slice(0, 40) }); return null; }
    return exists(r.mp4) ? r.mp4 : exists(r.path) ? r.path : null;
  }

  /**
   * yt-pipeline's script step asks here first: null = not a book episode (the normal writer runs).
   * → { script, files?, source } (a trailer that was reused also marks voice / pictures / video as done).
   */
  async function writeScript(ep, ch, ctx = {}) {
    if (!ep || !isObj(ep.book) || !KINDS.includes(ep.book.kind)) return null;
    if (ep.script && ep.script.scenes && ep.script.scenes.length && !ctx.force && !ctx.note && ep.script.review && ep.script.review.from_book) return { script: ep.script, source: 'book' };
    const book = await readBook(ep.book.project_id);
    const kind = ep.book.kind;
    if (kind === 'trailer' && ep.book.trailer !== 'scripted') {
      const imp = await importTrailer(ep, ch, book, ctx);
      if (imp) {
        const hook = clip(book.blurb || book.idea || `${book.title}`, 900);
        const script = { title: `${book.title} — trailer`, writer: 'book', scenes: [storeLib.normScene({ narration: hook, visual: `${book.genre || 'novel'} book trailer`, onscreen: clip(book.title, 40) })], imported: imp.from, review: { by: 'book', same_ai: false, ok: true, revised: false, hook_ok: true, length_ok: true, flagged_facts: [], issues: [], rules: [], from_book: true, imported: imp.from, at: new Date(now()).toISOString() } };
        const t = new Date(now()).toISOString();
        store.updateEpisode(ep.id, (e) => { e.steps = Object.assign({}, e.steps, { voice: { done_at: t, source: 'trailer' }, visuals: { done_at: t, source: 'trailer' }, assemble: { done_at: t, source: 'trailer' } }); return e; });
        return { script, files: { video: imp.video, video_seconds: imp.video_seconds, visuals: imp.visuals, visual_kinds: imp.visual_kinds, voice: [], voice_seconds: [] }, source: `trailer-${imp.from}` };
      }
      if (ep.book.trailer === 'make') log('yt-book', { id: ep.id, step: 'trailer', outcome: 'scripted-instead' });
    }
    let script;
    if (kind === 'chapter') script = await verbatim(ep, ch, book, ctx);
    else {
      let src = '';
      if (kind === 'spotlight') {
        const c = book.characters.find((x) => x.name === ep.book.character) || book.characters.find((x) => x.name.toLowerCase() === String(ep.book.character || '').toLowerCase());
        if (!c) throw err('NO_CHARACTER', 'That character is not in the book any more.');
        src = `${c.name}\n${JSON.stringify(c.sheet).slice(0, 5000)}${c.voice && Object.keys(c.voice).length ? `\nHow they speak: ${JSON.stringify(c.voice).slice(0, 1500)}` : ''}`;
      } else if (kind === 'tale') src = (await chapterText(book.project_id, ep.book.chapter || 1)).text;
      else {
        try { src = (await chapterText(book.project_id, 1)).text.slice(0, 6000); } catch (e) { if (e.code === 'AKOWE_OFF') throw e; src = ''; }
      }
      script = await written(kind === 'trailer' ? 'trailer' : kind, ep, ch, book, src, ctx);
    }
    const out = { script, source: 'book' };
    const pics = kind === 'chapter' || kind === 'tale' ? await bookPictures(Object.assign({}, ep, { dir: ep.dir || store.episodeDir(ep.id) }), book, script.scenes).catch(() => null) : null;
    if (pics) out.files = pics;
    return out;
  }

  /** Once an episode reaches the review: "Part N of M" in the title and the book's line in the description. */
  function finishMeta(epId) {
    const ep = store.getEpisode(epId);
    if (!ep || !isObj(ep.book) || ep.state !== 'review' || !ep.meta) return false;
    const line = `📖 From “${ep.book.title}”${ep.book.author ? ` by ${ep.book.author}` : ''}.`;
    const partTxt = ep.book.kind === 'chapter' && ep.book.parts > 1 ? `Part ${ep.book.part} of ${ep.book.parts}` : '';
    const desc = String(ep.meta.description || '');
    const title = String(ep.meta.title || '');
    const needDesc = !desc.includes(line);
    const needTitle = partTxt && !title.toLowerCase().includes(partTxt.toLowerCase());
    if (!needDesc && !needTitle) return false;
    store.updateEpisode(ep.id, (e) => {
      if (needDesc) { let d = `${line}\n\n${String(e.meta.description || '')}`.replace(/[<>]/g, ''); while (Buffer.byteLength(d, 'utf8') > 4900) d = d.slice(0, -100); e.meta.description = d; }
      if (needTitle) { const suffix = ` (${partTxt})`; e.meta.title = `${String(e.meta.title || '').slice(0, 100 - suffix.length).trim()}${suffix}`; }
      return e;
    });
    return true;
  }

  function onStoreEvent(what, data) {
    if (what !== 'episode' || !data || !data.id) return;
    if (data.state === 'idea') { try { feed(data.id); } catch (_) {} }
    else if (data.state === 'review') { try { finishMeta(data.id); } catch (_) {} }
  }

  return { listBooks, readBook, plan, make, feed, writeScript, finishMeta, onStoreEvent, download, KINDS, KIND_LABEL };
}

module.exports = { createYtBook, normBook, sentences, splitParts, toScenes, partCount, parseDuration, PROMPTS, KINDS, KIND_LABEL, TRAILER_MODES, DEFAULT_BOOK };
