'use strict';
/*
 * yt-content-settings.js — 📺 a channel's "content" settings (channel.content), one section per feature:
 *
 *   facts          🔎 fact checking with sources (claims → sources in the description; unsupported ones flagged)
 *   series         🧩 series & playlists ("Part N of M", the next-part end card text, an automatic playlist)
 *   pronunciation  🗣 the pronunciation dictionary (applied to the narration just before the voice reads it)
 *   story          📖 a serialized story told one ~60 s episode per slot (a story bible; Akọwe's story map when linked)
 *   debate         ⚖ debate videos (two AI panes argue in two voices, a third judges)
 *   remix          ♻ remix a video that did well (a part 2, or the same story redone as a Short)
 *
 * normContent(input, prev) merges what was sent into what was saved, section by section, so a partial save (🎩
 * Alfred's yt.channel_save sends only the keys it names) never resets the other sections. Pure, no I/O.
 */
const SITES = Object.freeze(['chatgpt', 'claude', 'gemini']);
const CHECKERS = Object.freeze(['auto', 'chatgpt', 'claude', 'gemini', 'local']);

const DEFAULTS = Object.freeze({
  facts: { on: true, sources_in_description: true, verify_links: true, block_unsupported: false, checker: 'auto' },
  series: { on: true, part_in_title: true, end_card: true, auto_playlist: true },
  pronunciation: { on: true, words: [] },
  story: { on: false, title: '', premise: '', characters: '', setting: '', rules: '', akowe_project: '', akowe_branch: 'main' },
  debate: { on: false, side_a: 'claude', side_b: 'chatgpt', judge: 'gemini', voice_a: '', voice_b: '', voice_judge: '', rounds: 2 },
  remix: { on: true, short_channel_id: '', link_back: true },
});

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, max) => String(v == null ? '' : v).replace(/\u0000/g, '').slice(0, max);
const bool = (v, d) => (typeof v === 'boolean' ? v : d);
const pick = (v, list, d) => (list.includes(v) ? v : d);
const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };

/** "word = say" lines, or [{ word, say }] → a clean list (no blanks, no duplicates, longest word first). */
function normWords(v) {
  let list = v;
  if (typeof v === 'string') list = v.split(/\n/).map((line) => { const m = line.split(/\s*(?:=>|=|→)\s*/); return { word: m[0], say: m.slice(1).join(' ') }; });
  if (!Array.isArray(list)) return [];
  const seen = new Set(); const out = [];
  for (const w of list) {
    if (!isObj(w)) continue;
    const word = str(w.word, 60).trim(); const say = str(w.say, 120).trim();
    if (!word || !say || word === say) continue;
    const k = word.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k); out.push({ word, say });
    if (out.length >= 300) break;
  }
  return out;
}

function normContent(input, prev) {
  const inp = isObj(input) ? input : {};
  const old = isObj(prev) ? prev : {};
  const sec = (k) => Object.assign({}, DEFAULTS[k], isObj(old[k]) ? old[k] : {}, isObj(inp[k]) ? inp[k] : {});
  const f = sec('facts'), se = sec('series'), p = sec('pronunciation'), s = sec('story'), d = sec('debate'), r = sec('remix');
  return {
    facts: { on: bool(f.on, true), sources_in_description: bool(f.sources_in_description, true), verify_links: bool(f.verify_links, true), block_unsupported: bool(f.block_unsupported, false), checker: pick(f.checker, CHECKERS, 'auto') },
    series: { on: bool(se.on, true), part_in_title: bool(se.part_in_title, true), end_card: bool(se.end_card, true), auto_playlist: bool(se.auto_playlist, true) },
    pronunciation: { on: bool(p.on, true), words: normWords(p.words) },
    story: {
      on: bool(s.on, false), title: str(s.title, 150).trim(), premise: str(s.premise, 2000).trim(), characters: str(s.characters, 3000).trim(),
      setting: str(s.setting, 1500).trim(), rules: str(s.rules, 1500).trim(),
      akowe_project: /^[A-Za-z0-9_.-]{0,80}$/.test(String(s.akowe_project || '')) ? String(s.akowe_project || '') : '',
      akowe_branch: /^[A-Za-z0-9_.-]{1,40}$/.test(String(s.akowe_branch || '')) ? String(s.akowe_branch) : 'main',
    },
    debate: {
      on: bool(d.on, false), side_a: pick(d.side_a, SITES, 'claude'), side_b: pick(d.side_b, SITES, 'chatgpt'), judge: pick(d.judge, SITES, 'gemini'),
      voice_a: str(d.voice_a, 200).trim(), voice_b: str(d.voice_b, 200).trim(), voice_judge: str(d.voice_judge, 200).trim(), rounds: clamp(d.rounds, 1, 4, 2),
    },
    remix: { on: bool(r.on, true), short_channel_id: /^ch-[a-z0-9-]{4,60}$/.test(String(r.short_channel_id || '')) ? String(r.short_channel_id) : '', link_back: bool(r.link_back, true) },
  };
}
/** The content settings of a channel (older channels saved before these existed get the defaults). */
function contentOf(channel) { return normContent(null, channel && channel.content); }

module.exports = { DEFAULTS, SITES, CHECKERS, normContent, normWords, contentOf };
