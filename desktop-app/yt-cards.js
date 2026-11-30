'use strict';
/*
 * yt-cards.js — 💬 key-moment cards: animated callouts burned into the video at the moment the narration says them.
 *   number  "11,000 metres" + the words after it ("deep") — counts up when it is a plain whole number
 *   quote   a short quotation from the narration (“…”)
 *   place   a place or name label (▼ MARIANA TRENCH) — a label card, not a map: no map service is built in
 * Found in the narration by plain rules (numbers with units / %, money, quotations, "in / from / near <Name>"); the
 * user can edit, remove or add cards per scene in ✔ Review (yt:cards), and those are used instead.
 * Timing: the card appears when its words are spoken (the same character-share timing the captions use), slides
 * up and fades in, stays `seconds`, fades out. Rendered with ffmpeg drawtext (text through small files, no escaping
 * trouble). Logs: counts only.
 */
const fs = require('fs');
const path = require('path');

const KINDS = Object.freeze(['number', 'quote', 'place']);
const DEFAULT = Object.freeze({ enabled: true, numbers: true, quotes: true, places: true, max_per_scene: 1, seconds: 2.8 });
const str = (v, n) => String(v == null ? '' : v).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const r3 = (n) => Math.round(n * 1000) / 1000;

function normSettings(s) {
  const o = s && typeof s === 'object' ? s : {};
  return { enabled: o.enabled !== false, numbers: o.numbers !== false, quotes: o.quotes !== false, places: o.places !== false,
    max_per_scene: Math.max(1, Math.min(3, Math.round(Number(o.max_per_scene) || DEFAULT.max_per_scene))), seconds: Math.max(1.5, Math.min(6, Number(o.seconds) || DEFAULT.seconds)) };
}
function normCard(c) {
  if (!c || typeof c !== 'object') return null;
  const kind = KINDS.includes(c.kind) ? c.kind : 'number';
  const text = str(c.text, kind === 'quote' ? 160 : 40);
  if (!text) return null;
  const at = Number(c.at);
  return { kind, text, sub: str(c.sub, 40), at: Number.isFinite(at) ? Math.min(1, Math.max(0, at)) : 0.2 };
}
/** The user's per-scene cards (ep.key_cards): an array per scene; [] = no card in that scene. */
function normEpisodeCards(list, count) {
  const arr = Array.isArray(list) ? list : [];
  return Array.from({ length: Math.max(0, count) }, (_, i) => (Array.isArray(arr[i]) ? arr[i] : []).map(normCard).filter(Boolean).slice(0, 3));
}

// ------------------------------------------------------------------ finding them in the narration
const UNITS = '%|percent\\b|per cent\\b|million\\b|billion\\b|trillion\\b|thousand\\b|km\\b|kilomet(?:er|re)s?\\b|miles?\\b|met(?:er|re)s?\\b|feet\\b|foot\\b|kg\\b|kilograms?\\b|tons?\\b|tonnes?\\b|years?\\b|degrees?\\b|°[CF]?|hours?\\b|days?\\b|times\\b|species\\b|people\\b|light[- ]years?\\b|mph\\b|km/h';
const NUM_RE = new RegExp(`(?:([$£€])\\s?)?\\b(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)(\\s?(?:${UNITS}))?`, 'gi');
const QUOTE_RE = /[“"]([^”"]{6,160})[”"]/g;
const PLACE_RE = /\b(?:in|from|at|across|near|off|inside|beneath|under|to)\s+((?:the\s+)?[A-Z][\p{L}'’-]+(?:\s+(?:of\s+)?[A-Z][\p{L}'’-]+){0,3})/gu;
const NOT_PLACE = new Set('I January February March April May June July August September October November December Monday Tuesday Wednesday Thursday Friday Saturday Sunday English French Spanish German Earth\'s The This That These Those It He She They We You'.split(' '));
const words = (s) => str(s, 400).split(' ').filter(Boolean);
function after(text, end, n) {
  const rest = text.slice(end).replace(/^[\s,]+/, '');
  const stop = rest.search(/[.!?;:,]/);
  return words((stop >= 0 ? rest.slice(0, stop) : rest)).slice(0, n).join(' ');
}

/** Cards found in one scene's narration, best first, at most max_per_scene. */
function extract(narration, settings, onscreen) {
  const s = normSettings(settings);
  const t = str(narration, 3000);
  if (!t) return [];
  const len = t.length;
  const on = str(onscreen, 200).toLowerCase();
  const found = [];
  if (s.quotes) for (const m of t.matchAll(QUOTE_RE)) { const n = words(m[1]).length; if (n >= 3 && n <= 22) found.push({ kind: 'quote', text: str(m[1], 160), sub: '', at: m.index / len, rank: 3 }); }
  if (s.numbers) for (const m of t.matchAll(NUM_RE)) {
    const cur = m[1] || ''; const raw = m[2]; const unit = (m[3] || '').trim();
    const value = Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    if (!cur && !unit && value < 10) continue; // "3 hearts" is not a callout; "40%" or "$5" is
    if (on && on.includes(raw.toLowerCase())) continue; // already on screen
    const u = unit === 'percent' || unit === 'per cent' ? '%' : unit;
    const text = `${cur}${raw}${u ? (u === '%' || u.startsWith('°') ? u : ` ${u}`) : ''}`;
    found.push({ kind: 'number', text: str(text, 40), sub: str(after(t, m.index + m[0].length, 4), 40), at: m.index / len, rank: unit || cur ? 2.5 : 2 });
  }
  if (s.places) for (const m of t.matchAll(PLACE_RE)) {
    const name = m[1].replace(/^the\s+/, '');
    if (NOT_PLACE.has(name.split(' ')[0]) || name.length < 3) continue;
    found.push({ kind: 'place', text: str(name, 40), sub: '', at: (m.index + m[0].length - m[1].length) / len, rank: 1 });
  }
  const seen = new Set();
  return found.sort((a, b) => b.rank - a.rank || a.at - b.at)
    .filter((c) => { const k = c.text.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, s.max_per_scene).sort((a, b) => a.at - b.at)
    .map((c) => ({ kind: c.kind, text: c.text, sub: c.sub, at: r3(Math.min(0.98, c.at)) }));
}
/** Every scene's cards: the user's own (ep.key_cards) when set, else found in the narration. */
function forEpisode(ep, settings) {
  const s = normSettings(settings);
  const scenes = (ep && ep.script && Array.isArray(ep.script.scenes)) ? ep.script.scenes : [];
  const own = ep && Array.isArray(ep.key_cards) ? normEpisodeCards(ep.key_cards, scenes.length) : null;
  if (!s.enabled && !own) return scenes.map(() => []);
  return scenes.map((sc, i) => (own ? own[i] : extract(sc.narration, s, sc.onscreen)));
}

// ------------------------------------------------------------------ timing
/** The second (inside the scene) a card's words are spoken: the caption chunk that holds them. */
function startOf(card, narration, voiceSec, lead) {
  if (!(voiceSec > 0)) return 0.4;
  const I = require('./yt-media')._internal;
  const t = str(narration, 3000);
  if (!I || typeof I.captionChunks !== 'function') return lead + voiceSec * card.at;
  const chunks = I.captionChunks(t, lead, voiceSec, { maxWords: 6, maxChars: 34 });
  const at = Math.round(card.at * t.length);
  let cum = 0;
  for (const c of chunks) { cum += c.text.length + 1; if (cum > at) return c.start; }
  return lead + voiceSec * card.at;
}
/** For the tab: each card's approximate time in the finished video (scene starts from the last assembly). */
function timesFor(ep, settings) {
  const list = forEpisode(ep, Object.assign({}, normSettings(settings), { enabled: true }));
  const f = (ep && ep.files) || {};
  const secs = Array.isArray(f.scene_seconds) && f.scene_seconds.length ? f.scene_seconds : null;
  const voice = Array.isArray(f.voice_seconds) ? f.voice_seconds : [];
  if (!secs) return list.map(() => []);
  let t = 0; const out = [];
  list.forEach((cards, i) => { const sc = ep.script.scenes[i] || {}; out.push(cards.map((c) => r3(t + startOf(c, sc.narration, Number(voice[i]) || 0, 0.15)))); t += Number(secs[i]) || 0; });
  return out;
}

// ------------------------------------------------------------------ drawing
const plainInt = (text) => { const m = String(text).match(/^([$£€]?)(\d{2,5})(\s?(?:%|[^\d\s].*)?)$/); return m && !/^(1[5-9]|20)\d\d$/.test(m[2]) ? { pre: m[1], v: Number(m[2]), post: m[3] || '' } : null; };
const escExp = (s) => String(s).replace(/\\/g, '\\\\').replace(/%/g, '\\%');
/**
 * The drawtext filters for one scene's cards. ctx: { W, H, format, work, font, lead, tag, voiceSec, seconds,
 * narration, settings, accent } → { filters: [..], count }
 */
function filters(list, ctx) {
  const s = normSettings(ctx.settings);
  const { W, H, work } = ctx;
  const shorts = ctx.format === 'shorts';
  const out = []; let count = 0;
  const M = require('./yt-media');
  const wrap = M._internal.wrapLines;
  list.forEach((card, k) => {
    let S = ctx.voiceSec > 0 ? startOf(card, ctx.narration, ctx.voiceSec, ctx.lead || 0) - 0.05 : 0.4;
    S = r3(Math.max(0.25, Math.min(S, ctx.seconds - 1.1)));
    const D = Math.min(s.seconds, ctx.seconds - S - 0.15);
    if (D < 0.9) return;
    const E = r3(S + D); const In = r3(S + 0.25); const Out = r3(E - 0.3);
    const alpha = `if(lt(t,${S}),0,if(lt(t,${In}),(t-${S})/0.25,if(lt(t,${Out}),1,max(0,(${E}-t)/0.3))))`;
    const slide = (y) => `${y}+${Math.round(H * 0.012)}*max(0,1-(t-${S})/0.25)`;
    const enable = `between(t,${S},${E})`;
    const big = shorts ? Math.round(W * 0.1) : Math.round(H * 0.08);
    const x = shorts || card.kind === 'quote' ? '(w-text_w)/2' : `w-text_w-${Math.round(W * 0.06)}`;
    let y = Math.round(H * (shorts ? 0.3 : 0.2));
    const draw = (name, text, o) => {
      const f = `${ctx.tag}k${k}${name}.txt`;
      fs.writeFileSync(path.join(work, f), text, 'utf8');
      const parts = [`textfile=${f}`, `expansion=${o.expand ? 'normal' : 'none'}`];
      if (ctx.font) parts.push(`fontfile=${ctx.font}`);
      parts.push(`fontsize=${o.size}`, `fontcolor=${o.color}`, `x=${x}`, `y='${slide(o.y)}'`, `alpha='${alpha}'`, `enable='${enable}'`);
      if (o.box) parts.push('box=1', `boxcolor=${o.box}`, `boxborderw=${Math.round(o.size * 0.28)}`);
      if (o.border) parts.push(`borderw=${o.border}`, 'bordercolor=black');
      out.push(`drawtext=${parts.join(':')}`);
    };
    if (card.kind === 'number') {
      const n = plainInt(card.text);
      if (n) draw('n', `${escExp(n.pre)}%{eif:${n.v}*min(1,max(0,(t-${S})/0.9)):d}${escExp(n.post)}`, { expand: true, size: big, color: '0x111111', y, box: `${ctx.accent}@0.95` });
      else draw('n', card.text, { size: big, color: '0x111111', y, box: `${ctx.accent}@0.95` });
      if (card.sub) draw('s', card.sub.toUpperCase(), { size: Math.round(big * 0.42), color: 'white', y: y + Math.round(big * 1.5), box: 'black@0.6' });
    } else if (card.kind === 'quote') {
      const size = shorts ? Math.round(W * 0.055) : Math.round(H * 0.048);
      const lines = wrap(`“${card.text}”`, shorts ? 22 : 40, 4);
      y = Math.round(H * (shorts ? 0.3 : 0.2));
      lines.forEach((l, i) => draw(`q${i}`, l, { size, color: 'white', y: y + i * Math.round(size * 1.6), box: 'black@0.62' }));
      if (card.sub) draw('s', `— ${card.sub}`, { size: Math.round(size * 0.8), color: ctx.accent, y: y + lines.length * Math.round(size * 1.6), border: 2 });
    } else {
      draw('p', `▼ ${card.text.toUpperCase()}`, { size: Math.round(big * 0.6), color: ctx.accent, y, box: 'black@0.65' });
      if (card.sub) draw('s', card.sub, { size: Math.round(big * 0.36), color: 'white', y: y + Math.round(big * 1.0), box: 'black@0.5' });
    }
    count++;
  });
  return { filters: out, count };
}

module.exports = { normSettings, normCard, normEpisodeCards, extract, forEpisode, startOf, timesFor, filters, KINDS, DEFAULT };
