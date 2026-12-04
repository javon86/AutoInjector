'use strict';
/*
 * yt-series.js — 📺 🧩 Series & playlists: a multi-part story or subject told over several episodes.
 *
 *   <channel folder>/series.json = { series: [{ id, title, topic, parts, playlist, outline: [part topics],
 *                                               episodes: [episode id per part], created_at }] }
 *   episode.series = { id, part, of, title, end_card }
 *
 *   • make a series: you give the title, the subject and the number of parts (2–12); the writer AI plans one topic
 *     per part (or you give them). The parts are made one after the other and fill the channel's next slots in order.
 *   • every part's script knows the whole plan and what the earlier parts said: a one-line recap at the start (from
 *     Part 2), no repeats, and the end teases the next part;
 *   • the title says "(Part N of M)", the description says which part it is with links to the earlier parts that
 *     are already up, and the last scene's on-screen text is the next-part end card ("Next: Part 3");
 *   • the playlist: every part goes into one playlist named after the series (made on YouTube when it isn't
 *     there — playlistItems.insert / playlists.insert, 50 units each);
 *   • honest limit: YouTube's clickable end screens and cards have no API — the end card is text drawn in the video;
 *     add a clickable end screen in YouTube Studio if you want one.
 * Logs: ids and numbers only.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { contentOf } = require('./yt-content-settings');
const { writeJson, readJson } = require('./yt-store');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clip = (v, n) => String(v == null ? '' : v).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const firstSentences = (t, n = 2) => (String(t || '').match(/[^.!?]+[.!?]+/g) || [String(t || '')]).slice(0, n).join(' ').trim().slice(0, 300);

function partLabel(part, of) { return `Part ${part} of ${of}`; }
/** "Title (Part 2 of 5)" within YouTube's 100 characters (an existing "Part N" mention is kept as it is). */
function titleWithPart(title, part, of) {
  const t = clip(title, 100);
  if (new RegExp(`\\bpart\\s*${part}\\b`, 'i').test(t)) return t;
  const suffix = ` (${partLabel(part, of)})`;
  return `${t.slice(0, 100 - suffix.length).trim()}${suffix}`;
}

function createSeries({ store, ai, log = () => {}, now = Date.now } = {}) {
  const file = (chId) => path.join(store.channelDir(chId), 'series.json');
  function load(chId) { const v = readJson(file(chId)); return v && Array.isArray(v.series) ? v.series : []; }
  function save(chId, list) { writeJson(file(chId), { series: list }); }
  function find(chId, id) { return load(chId).find((s) => s.id === id) || null; }

  /** The channel's series, each part with its episode's state, title and link. */
  function list(chId) {
    const ch = store.getChannel(chId);
    if (!ch) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    const series = load(chId).map((s) => Object.assign({}, s, {
      parts_info: (s.episodes || []).map((eid, i) => {
        const ep = eid ? store.getEpisode(eid) : null;
        return { part: i + 1, topic: (s.outline || [])[i] || '', episode_id: eid || null, state: ep ? ep.state : 'missing', title: ep ? ((ep.meta && ep.meta.title) || ep.topic) : '', url: ep && ep.youtube ? ep.youtube.url : null, publish_at: ep ? ep.publish_at : null };
      }),
    }));
    return { ok: true, series, settings: contentOf(ch).series };
  }

  async function outline(ch, title, topic, parts, signal) {
    if (!ai || typeof ai.ask !== 'function') return null;
    const p = [
      `Plan a ${parts}-part YouTube series for a faceless channel.`, `Channel: ${ch.name}${ch.niche ? ` — ${ch.niche}` : ''}`, `Series title: ${title}`, topic ? `What it is about: ${topic}` : '',
      `Each part is one ${ch.format === 'shorts' ? 'Short (under 60 seconds)' : 'video'}; together they tell the subject from the start to a satisfying end, each part one clear step, no part repeating another.`,
      `Answer with ONLY a JSON object: {"parts": ["topic of part 1", "topic of part 2", …]} — exactly ${parts} items.`,
    ].filter(Boolean).join('\n\n');
    const r = await ai.ask({ who: ch.writer || 'auto', role: 'writer', prompt: p, signal });
    if (!r || !r.ok) return null;
    const { parseJson } = require('./yt-pipeline');
    const obj = parseJson(r.text);
    const items = obj && Array.isArray(obj.parts) ? obj.parts.map((x) => clip(isObj(x) ? x.topic || x.title : x, 200)).filter(Boolean) : [];
    return items.length >= parts ? items.slice(0, parts) : null;
  }

  /** Make a series: { title, topic?, parts, topics?: [one per part], playlist? } → the series + its episodes. */
  async function create(chId, req = {}, { signal } = {}) {
    const ch = store.getChannel(chId);
    if (!ch) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    const cfg = contentOf(ch).series;
    if (!cfg.on) return { ok: false, error: 'SERIES_OFF', message: 'Series are turned off for this channel (📡 Channels → 🧩 Series).' };
    const title = clip(req.title, 90);
    if (!title) return { ok: false, error: 'NO_TITLE', message: 'Give the series a title.' };
    let topics = Array.isArray(req.topics) ? req.topics.map((t) => clip(t, 200)).filter(Boolean) : [];
    const parts = Math.min(12, Math.max(2, Math.round(Number(req.parts) || topics.length || 3)));
    if (load(chId).some((s) => s.title.toLowerCase() === title.toLowerCase())) return { ok: false, error: 'REPEAT', message: 'This channel already has a series with that title.' };
    let planned = 'you';
    if (topics.length < parts) {
      const o = await outline(ch, title, clip(req.topic, 500), parts, signal).catch(() => null);
      if (o) { topics = o; planned = 'ai'; } else { const have = topics.length; topics = topics.concat(Array.from({ length: parts - have }, (_, i) => `${title} — ${partLabel(have + i + 1, parts)}`)); planned = 'rules'; }
    }
    topics = topics.slice(0, parts);
    const s = { id: `se-${crypto.randomBytes(3).toString('hex')}`, title, topic: clip(req.topic, 500), parts, playlist: clip(req.playlist, 150) || title, outline: topics, episodes: [], planned, created_at: new Date(now()).toISOString() };
    const base = now();
    for (let i = 0; i < parts; i++) {
      const r = store.createEpisode(ch.id, { topic: topics[i], origin: 'series' });
      if (!r.ok) break;
      // created_at spaced by a second: the scheduler fills slots oldest first, so the parts go out in order
      store.updateEpisode(r.episode.id, { series: { id: s.id, part: i + 1, of: parts, title }, created_at: new Date(base + i * 1000).toISOString() });
      s.episodes.push(r.episode.id);
    }
    save(ch.id, load(ch.id).concat([s]));
    log('yt-series', { channel: ch.id, series: s.id, step: 'created', parts, planned });
    return { ok: true, series: s, episodes: s.episodes };
  }
  function remove(chId, id) {
    const all = load(chId);
    if (!all.some((s) => s.id === id)) return { ok: false, error: 'NO_SERIES', message: 'That series was not found.' };
    save(chId, all.filter((s) => s.id !== id));
    log('yt-series', { channel: chId, series: id, step: 'removed' });
    return { ok: true, message: 'The series is removed from the list. Its episodes stay (drop them in 📋 Episodes if you don\'t want them).' };
  }

  function neighbours(ep) {
    const s = ep.series && find(ep.channel_id, ep.series.id);
    if (!s) return null;
    const at = (n) => { const id = (s.episodes || [])[n - 1]; return id ? store.getEpisode(id) : null; };
    return { s, at };
  }

  const extension = {
    name: 'series',
    idea(ep) { return ep.series && ep.topic ? { topic: ep.topic, source: 'series' } : null; },
    scriptPrompt(ep) {
      if (!ep.series) return null;
      const nb = neighbours(ep);
      const { part, of, title } = ep.series;
      const plan = nb ? nb.s.outline.map((t, i) => `${i + 1}. ${t}`).join('\n') : '';
      const earlier = [];
      if (nb) for (let n = 1; n < part; n++) { const e = nb.at(n); const said = e && e.script && e.script.scenes ? firstSentences(e.script.scenes.map((x) => x.narration).join(' ')) : ''; if (said) earlier.push(`Part ${n}: ${said}`); }
      const next = nb && part < of ? nb.s.outline[part] : '';
      return [
        `This video is ${partLabel(part, of)} of the series “${title}”.${plan ? `\nThe whole series:\n${plan}` : ''}`,
        earlier.length ? `What the earlier parts already said (don't repeat it):\n${earlier.join('\n')}` : '',
        part > 1 ? 'After the hook, give a one-sentence recap of the story so far.' : 'Make clear this is the start of a series.',
        part < of ? `End by teasing the next part${next ? `: “${next}”` : ''} so viewers come back.` : 'This is the last part: close the series with a satisfying ending.',
      ].filter(Boolean);
    },
    afterScript(ep, ch) {
      if (!ep.series) return null;
      const cfg = contentOf(ch).series;
      const { part, of } = ep.series;
      const nb = neighbours(ep);
      const nextTopic = nb && part < of ? nb.s.outline[part] : '';
      const endCard = part < of ? `Next: Part ${part + 1}${nextTopic ? ` — ${clip(nextTopic, 80)}` : ''}` : 'The end of the series';
      const out = { series: Object.assign({}, ep.series, { end_card: endCard }) };
      if (cfg.end_card && ep.script && ep.script.scenes && ep.script.scenes.length) {
        const scenes = ep.script.scenes.map((x) => Object.assign({}, x));
        scenes[scenes.length - 1].onscreen = part < of ? `Next: Part ${part + 1} →` : 'The end';
        out.script = Object.assign({}, ep.script, { scenes });
      }
      return out;
    },
    metadata(ep, ch, meta) {
      if (!ep.series) return meta;
      const cfg = contentOf(ch).series;
      const { part, of, title } = ep.series;
      const nb = neighbours(ep);
      const lines = [`${partLabel(part, of)} of “${title}”.`];
      if (nb) for (let n = 1; n <= of; n++) { if (n === part) continue; const e = nb.at(n); if (e && e.youtube && e.youtube.url) lines.push(`Part ${n}: ${e.youtube.url}`); }
      if (part < of && nb) lines.push(`Next: Part ${part + 1} — ${clip(nb.s.outline[part], 90)}`);
      const out = Object.assign({}, meta);
      if (cfg.part_in_title) out.title = titleWithPart(meta.title, part, of);
      const desc = String(meta.description || '');
      out.description = `${lines.join('\n')}\n\n${desc}`.slice(0, 4900);
      if (cfg.auto_playlist) out.playlist = (nb && nb.s.playlist) || title;
      return out;
    },
    preflight(ep) {
      if (!ep.series) return null;
      const nb = neighbours(ep);
      const warnings = [];
      if (nb && ep.series.part > 1) {
        const prev = nb.at(ep.series.part - 1);
        if (!prev || prev.state === 'dropped') warnings.push({ code: 'SERIES_GAP', message: `Part ${ep.series.part - 1} of this series was dropped or is missing.` });
        else if (ep.publish_at && prev.publish_at && Date.parse(prev.publish_at) > Date.parse(ep.publish_at)) warnings.push({ code: 'SERIES_ORDER', message: `Part ${ep.series.part - 1} is set to go out after this part — check the publish times.` });
      }
      return { problems: [], warnings };
    },
  };
  return { list, create, remove, find, extension };
}

module.exports = { createSeries, titleWithPart, partLabel };
