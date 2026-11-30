'use strict';
/*
 * yt-research.js — 📈 feature 3 (topic research before the script is written) and feature 16 (the live trend radar).
 *
 * Research: before an episode's script is written, an AI pane that can browse (ChatGPT / Claude / Gemini) is asked
 * for checkable facts WITH their sources, the angles most videos miss, what viewers ask and what to avoid; and/or
 * (quota-aware) YouTube search.list shows what the popular videos on the topic already cover. The notes are saved
 * on the episode (ep.research) and given to the script writer. A failed research never stops the script.
 *
 * Trend radar: every few hours (only while the PC is idle and nothing is being made) each channel is checked for
 * timely ideas — an AI pane that browses ("what is timely this week in <niche>?") and/or YouTube's own "most
 * popular now" chart (videos.list chart=mostPopular, 1 unit) plus an optional capped search. Ideas that fit the
 * niche and are not a repeat are kept in <channel>/insight/trends.json; the best new one is proposed by 🎩 Alfred
 * ("want me to make it?") — nothing is made without a yes.
 *
 * Logs carry ids, counts and codes only — never a topic, a fact or a prompt.
 */
const fs = require('fs');
const path = require('path');
const storeLib = require('./yt-store');

const PANES = ['claude', 'chatgpt', 'gemini']; // the ones that can browse the web; Alfred's local AI is the last resort
const DAY = 86400000;

function fail(code, message, extra) { return Object.assign({ ok: false, code, error: code, message }, extra || {}); }
function clip(s, n) { return String(s == null ? '' : s).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n); }
function strList(v, n, max) { return (Array.isArray(v) ? v : []).map((x) => clip(typeof x === 'string' ? x : x && (x.text || x.title || x.topic), max)).filter(Boolean).slice(0, n); }
function url(u) { const s = String(u || '').trim(); return /^https?:\/\/[^\s<>"]{3,400}$/i.test(s) ? s : ''; }
function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (_) { return ''; } }
function parseObj(text) {
  const s = String(text || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (_) {}
  try { return require('./smart-json').parseJsonLenient(s.slice(a, b + 1)).value || null; } catch (_) { return null; }
}
function brief(ch) {
  return [`Channel: ${ch.name}`, ch.niche ? `Niche: ${ch.niche}` : '', ch.audience ? `Audience: ${ch.audience}` : '', `Language: ${ch.language || 'en'}`, `Format: ${ch.format === 'long' ? 'long videos' : 'YouTube Shorts'}`].filter(Boolean).join('\n');
}
/** 0…1: how many of the niche's meaningful words the text shares. */
function relevance(text, ch) {
  const k = new Set(storeLib.topicKey([ch.niche, ...(ch.topics || []).slice(0, 30), ...(((ch.meta_style || {}).tags) || [])].join(' ')));
  if (!k.size) return 0.5;
  const t = storeLib.topicKey(text);
  if (!t.length) return 0;
  const hit = t.filter((w) => k.has(w)).length;
  return Math.min(1, hit / Math.min(3, t.length));
}

const PROMPTS = {
  research(ch, topic) {
    return [
      'You research a topic before the script of a faceless YouTube video is written. If you can browse the web, do it now and prefer primary, reliable sources. Never invent a fact or a source.',
      brief(ch), `Topic: ${topic}`, `Today: ${new Date().toISOString().slice(0, 10)}`,
      'Give: "facts" — 5 to 10 true, checkable facts for this video, each with the "source" URL where it can be checked ("" if you only know it and cannot point to a page); "angles" — 2 to 4 fresh angles most videos on this topic miss; "questions" — 3 to 5 questions viewers actually ask; "avoid" — myths or common mistakes NOT to repeat; "covered" — what popular videos on this topic already say (if you know).',
      'Answer with ONLY a JSON object: {"facts": [{"claim": "...", "source": "https://..."}], "angles": ["..."], "questions": ["..."], "avoid": ["..."], "covered": ["..."]}',
    ].join('\n\n');
  },
  trends(ch, earlier) {
    return [
      'Find what is timely RIGHT NOW for a faceless YouTube channel. If you can browse the web, check this week\'s news, events, anniversaries, seasons, releases and questions people are searching for. Never invent an event.',
      brief(ch), `Today: ${new Date().toISOString().slice(0, 10)}`,
      earlier.length ? `Not these (already done or proposed):\n- ${earlier.slice(-40).join('\n- ')}` : '',
      'Give up to 6 video ideas that fit the niche AND are timely now. Each: "topic" (a specific video topic), "why_now" (one sentence: what is happening), "until" (YYYY-MM-DD when it stops being timely), "source" (a URL about it, or "").',
      'Answer with ONLY a JSON object: {"ideas": [{"topic": "...", "why_now": "...", "until": "YYYY-MM-DD", "source": "https://..."}]}',
    ].filter(Boolean).join('\n\n');
  },
};

/**
 * deps: { store, analytics (yt-analytics), ai: { ask }, log, notify, now, isBusy() }
 */
function createYtResearch(deps) {
  const { store, analytics } = deps;
  const log = deps.log || (() => {});
  const now = deps.now || Date.now;
  const notify = deps.notify || (() => {});
  const trendsFile = (cid) => path.join(store.channelDir(cid), 'insight', 'trends.json');

  /** A pane first (they browse), Alfred's local model last. → { ok, text, who } */
  async function askBrowsing(prompt, signal, prefer) {
    if (!deps.ai || typeof deps.ai.ask !== 'function') return fail('NO_AI', 'No AI is connected.');
    const order = [...new Set([prefer, ...PANES, 'local'].filter((w) => w && w !== 'auto'))];
    let last = null;
    for (const who of order) {
      if (signal && signal.aborted) return fail('CANCELLED', 'Stopped.');
      let r;
      try { r = await deps.ai.ask({ who, role: 'writer', prompt, signal }); } catch (_) { r = null; }
      if (r && r.ok && String(r.text || '').trim()) return { ok: true, text: String(r.text), who: r.who || who };
      if (r && r.error === 'CANCELLED') return fail('CANCELLED', 'Stopped.');
      last = r;
    }
    return fail('NO_AI', `No AI could answer${last && (last.say || last.message) ? ` (${last.say || last.message})` : ''}.`);
  }

  // ------------------------------------------------------------------ feature 3: research
  /** Research one episode's topic; saved on the episode. o: { source, signal, force } */
  async function research(epId, o = {}) {
    const ep = store.getEpisode(String(epId || ''));
    if (!ep) return fail('NO_EPISODE', 'That episode was not found.');
    const ch = store.getChannel(ep.channel_id);
    if (!ch) return fail('NO_CHANNEL', 'That channel was not found.');
    if (!ep.topic) return fail('NO_TOPIC', 'This episode has no topic yet — run its idea step first.');
    if (ep.research && ep.research.ok && !o.force) return { ok: true, research: ep.research, cached: true };
    const set = (ch.insight && ch.insight.research) || {};
    const source = ['ai', 'api', 'both'].includes(o.source) ? o.source : set.source || 'ai';
    const out = { ok: false, topic: ep.topic, at: new Date(now()).toISOString(), source, by: null, facts: [], angles: [], questions: [], avoid: [], covered: [], top_videos: [], notes: [] };
    if (source !== 'api') {
      const r = await askBrowsing(PROMPTS.research(ch, ep.topic), o.signal);
      if (r.code === 'CANCELLED') return r;
      const obj = r.ok ? parseObj(r.text) : null;
      if (obj) {
        out.by = r.who;
        out.facts = (Array.isArray(obj.facts) ? obj.facts : []).map((f) => (typeof f === 'string' ? { claim: clip(f, 300), source: '' } : { claim: clip(f && (f.claim || f.fact), 300), source: url(f && (f.source || f.url)) })).filter((f) => f.claim).slice(0, 10);
        out.angles = strList(obj.angles, 4, 200); out.questions = strList(obj.questions, 5, 200); out.avoid = strList(obj.avoid, 5, 200); out.covered = strList(obj.covered, 5, 200);
        if (r.who === 'local') out.notes.push('Alfred\'s local AI answered (it cannot browse) — the facts come from its memory; check them.');
      } else out.notes.push(r.ok ? 'The AI\'s research answer could not be read.' : r.message);
    }
    if (source !== 'ai') {
      const s = await analytics.search({ q: ep.topic, scope: 'research', cap: set.api_per_day == null ? 2 : set.api_per_day, order: 'viewCount' });
      if (s.ok) out.top_videos = s.items.slice(0, 8);
      else out.notes.push(s.message);
    }
    out.ok = !!(out.facts.length || out.angles.length || out.top_videos.length);
    store.updateEpisode(ep.id, { research: out });
    log('yt-research', { id: ep.id, step: 'research', outcome: out.ok ? 'ok' : 'empty', facts: out.facts.length, sourced: out.facts.filter((f) => f.source).length, videos: out.top_videos.length, by: out.by || undefined });
    return { ok: out.ok, research: out, message: out.ok ? `Researched: ${out.facts.length} facts (${out.facts.filter((f) => f.source).length} with a source), ${out.angles.length} angle${out.angles.length === 1 ? '' : 's'}${out.top_videos.length ? `, ${out.top_videos.length} popular videos looked at` : ''}.` : `No research came back: ${out.notes.join(' ') || 'no answer'}` };
  }
  /** The research notes as lines for the script prompt. */
  function researchLines(r) {
    if (!r || !r.ok) return [];
    const lines = ['Research notes for this topic (gathered before writing — use only facts you can stand behind; do not read sources or URLs aloud):'];
    if (r.facts.length) lines.push(`Facts:\n${r.facts.map((f) => `- ${f.claim}${f.source ? ` (source: ${host(f.source)})` : ' (no source — only use if you are sure)'}`).join('\n')}`);
    if (r.angles.length) lines.push(`Fresh angles most videos miss:\n- ${r.angles.join('\n- ')}`);
    if (r.questions.length) lines.push(`What viewers ask:\n- ${r.questions.join('\n- ')}`);
    if (r.avoid.length) lines.push(`Do NOT repeat these myths / mistakes:\n- ${r.avoid.join('\n- ')}`);
    const covered = r.covered.concat(r.top_videos.map((v) => `“${v.title}”${v.views != null ? ` (${v.views} views)` : ''}`)).slice(0, 8);
    if (covered.length) lines.push(`Already covered by popular videos (do it differently, never copy):\n- ${covered.join('\n- ')}`);
    return [lines.join('\n')];
  }

  // ------------------------------------------------------------------ feature 16: trend radar
  function readTrends(cid) { try { const v = JSON.parse(fs.readFileSync(trendsFile(cid), 'utf8')); return v && Array.isArray(v.items) ? v : { items: [] }; } catch (_) { return { items: [] }; } }
  function writeTrends(cid, v) { storeLib.writeJson(trendsFile(cid), v); }
  /** The channel's radar now (expired ideas left out). */
  function trends(cid) {
    const v = readTrends(cid);
    const t = now();
    v.items = v.items.filter((x) => x.status !== 'new' || !x.until || Date.parse(x.until) + DAY > t);
    return v;
  }
  /** Look for timely ideas for one channel. o: { source, signal, propose } */
  async function scan(cid, o = {}) {
    const ch = store.getChannel(String(cid || ''));
    if (!ch) return fail('NO_CHANNEL', 'That channel was not found.');
    const set = (ch.insight && ch.insight.trends) || {};
    const source = ['ai', 'api', 'both'].includes(o.source) ? o.source : set.source || 'ai';
    const cur = trends(ch.id);
    const earlier = store.history(ch.id).map((h) => h.topic).filter(Boolean).concat(cur.items.map((x) => x.topic));
    const found = [], notes = [];
    if (source !== 'api') {
      const r = await askBrowsing(PROMPTS.trends(ch, earlier), o.signal);
      if (r.code === 'CANCELLED') return r;
      const obj = r.ok ? parseObj(r.text) : null;
      if (obj && Array.isArray(obj.ideas)) {
        for (const i of obj.ideas.slice(0, 8)) {
          const topic = clip(i && i.topic, 200);
          if (!topic) continue;
          const until = /^\d{4}-\d{2}-\d{2}$/.test(String(i.until || '')) ? String(i.until) : new Date(now() + 7 * DAY).toISOString().slice(0, 10);
          found.push({ topic, why: clip(i.why_now || i.why, 300), until, source: url(i.source), from: r.who === 'local' ? 'local' : 'ai', score: 0.4 + 0.6 * Math.max(0.5, relevance(topic, ch)) - (r.who === 'local' ? 0.2 : 0) + (url(i.source) ? 0.05 : 0) });
        }
        if (r.who === 'local') notes.push('Alfred\'s local AI answered (it cannot browse) — these may not be current.');
      } else notes.push(r.ok ? 'The AI\'s answer could not be read.' : r.message);
    }
    if (source !== 'ai') {
      const pop = await analytics.mostPopular({ regionCode: set.region || 'US', categoryId: ch.meta_style && ch.meta_style.category });
      if (pop.ok) {
        for (const v of pop.items) {
          const rel = relevance(`${v.title} ${(v.tags || []).join(' ')}`, ch);
          if (rel < 0.34) continue;
          found.push({ topic: clip(v.title, 200), why: `Popular on YouTube now: ${v.views} views (“${clip(v.title, 80)}” by ${clip(v.channel, 40)}) — make your own take, never a copy.`, until: new Date(now() + 3 * DAY).toISOString().slice(0, 10), source: `https://www.youtube.com/watch?v=${encodeURIComponent(v.video_id)}`, from: 'youtube', score: 0.3 + 0.6 * rel });
        }
      } else notes.push(pop.message);
      if (ch.niche) {
        const s = await analytics.search({ q: ch.niche, publishedAfter: new Date(now() - 3 * DAY).toISOString(), order: 'viewCount', scope: 'trends', cap: 1, ttlHours: 12 });
        if (s.ok) {
          for (const v of s.items.slice(0, 8)) {
            const rel = relevance(v.title, ch);
            if (rel < 0.34) continue;
            found.push({ topic: clip(v.title, 200), why: `Rising in your niche this week: ${v.views == null ? 'many' : v.views} views in 3 days (by ${clip(v.channel, 40)}) — make your own take, never a copy.`, until: new Date(now() + 4 * DAY).toISOString().slice(0, 10), source: `https://www.youtube.com/watch?v=${encodeURIComponent(v.video_id)}`, from: 'youtube', score: 0.35 + 0.6 * rel });
          }
        } else if (s.code !== 'SEARCH_CAP') notes.push(s.message);
      }
    }
    // keep the fresh, fitting, non-repeated ones
    const added = [];
    for (const f of found.sort((a, b) => b.score - a.score)) {
      if (store.isDuplicateTopic(ch.id, f.topic)) continue;
      if (cur.items.concat(added).some((x) => storeLib.sameTopic(x.topic, f.topic))) continue;
      added.push(Object.assign({ key: `tr-${now().toString(36)}-${added.length}`, status: 'new', found_at: new Date(now()).toISOString() }, f, { score: Math.round(f.score * 100) / 100 }));
    }
    const items = cur.items.concat(added).sort((a, b) => (a.status === 'new' ? 0 : 1) - (b.status === 'new' ? 0 : 1) || b.score - a.score).slice(0, 30);
    const radar = { scanned_at: new Date(now()).toISOString(), source, notes, items };
    writeTrends(ch.id, radar);
    log('yt-trends', { channel: ch.id, step: 'scan', found: found.length, added: added.length, source });
    // 🎩 Alfred proposes the best new one (asks; nothing is made without a yes)
    const best = added.find((x) => x.score >= 0.6);
    if (best && (o.propose !== undefined ? o.propose : set.propose !== false)) {
      notify('trend', `yt:trend:${ch.id}:${best.key}`, `📈 A timely idea for ${ch.name}: “${best.topic}” — ${best.why || 'it is in the news now'}${best.until ? ` (timely until ${best.until})` : ''}. Want me to make it? Say yes, or see 📺 YouTube → 📈 Insight → Trend radar.`);
      radar.proposed = best.key; writeTrends(ch.id, radar);
    }
    return { ok: true, scanned_at: radar.scanned_at, added: added.length, items: radar.items, notes, message: added.length ? `${added.length} timely idea${added.length === 1 ? '' : 's'} found.` : `No new timely ideas this time${notes.length ? ` (${notes.join(' ')})` : ''}.` };
  }
  /** Mark an idea made / dismissed. */
  function mark(cid, key, patch) {
    const v = readTrends(cid);
    const it = v.items.find((x) => x.key === key);
    if (!it) return null;
    Object.assign(it, patch);
    writeTrends(cid, v);
    return it;
  }
  return { research, researchLines, scan, trends, mark, PROMPTS };
}

module.exports = { createYtResearch, relevance, PROMPTS, PANES };
