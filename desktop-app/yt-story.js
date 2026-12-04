'use strict';
/*
 * yt-story.js — 📺 📖 Story-driven Shorts: one serialized story, one ~60-second episode per publishing slot.
 *
 * Turn it on for a channel (📡 Channels → 📖 Story) and every new episode of that channel is the next episode of
 * the story. Continuity is kept by a STORY BIBLE:
 *   • the channel's own bible (content.story: title, premise, characters, setting, rules), and
 *   • what each earlier episode told — episode.story = { no, summary, cliffhanger, threads, new_facts } written by
 *     the AI after each script (a short summary; when no AI answers, the first and last lines of the script);
 *   • when the story is linked to an Akọwe book (content.story.akowe_project) and Akọwe is running, its 🗺 story
 *     map through Akọwe's HTTP API (GET /api/projects/<book>/branches/<branch>/storymap): the characters and the
 *     approved / locked connections are rules the episodes keep. Without Akọwe the local bible is used — said so.
 * Each episode's script gets the bible, the "previously" summaries, where the last one ended and the open threads;
 * it continues from there and ends on a cliffhanger. Episodes are written in order: one whose previous episode
 * has no script yet waits (STORY_WAITING) and is tried again later. Fiction is not fact-checked.
 * Logs: ids and numbers only — never a summary, a name or a prompt.
 */
const { contentOf } = require('./yt-content-settings');

const clip = (v, n) => String(v == null ? '' : v).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const sentences = (t) => String(t || '').match(/[^.!?]+[.!?]+["”’]?/g) || (t ? [String(t)] : []);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const AKOWE_TTL = 10 * 60000;

function createStory({ store, ai, akoweApi, log = () => {}, now = Date.now } = {}) {
  const akCache = new Map(); // project:branch -> { at, data }

  /** The channel's story episodes, in story order (dropped ones left out). */
  function storyEpisodes(chId) {
    return store.listEpisodes({ channel_id: chId }).filter((e) => e.story && e.story.no && e.state !== 'dropped').sort((a, b) => a.story.no - b.story.no);
  }

  /** Akọwe's story map for the linked book → { ok, characters: [{ name, note }], rules: [line], threads: [text] } */
  async function akowe(cfg, { fresh = false } = {}) {
    if (!cfg.akowe_project) return null;
    if (typeof akoweApi !== 'function') return { ok: false, error: 'NO_AKOWE', message: 'Akọwe isn\'t part of this build — the channel\'s own story bible is used.' };
    const key = `${cfg.akowe_project}:${cfg.akowe_branch}`;
    const c = akCache.get(key);
    if (!fresh && c && now() - c.at < AKOWE_TTL) return c.data;
    let r = null;
    try { r = await akoweApi('GET', `/api/projects/${encodeURIComponent(cfg.akowe_project)}/branches/${encodeURIComponent(cfg.akowe_branch)}/storymap`, undefined, 8000); } catch (_) { r = null; }
    let data;
    if (!r || !(r.status >= 200 && r.status < 300) || !isObj(r.json)) {
      data = { ok: false, error: r && r.status === 404 ? 'NO_BOOK' : 'AKOWE_OFF', message: r && r.status === 404 ? 'That Akọwe book was not found — the channel\'s own story bible is used.' : 'Akọwe isn\'t running (open the 📖 Akọwe tab) — the channel\'s own story bible is used for now.' };
      log('yt-story', { step: 'akowe', outcome: data.error, status: r ? r.status : 0 });
    } else {
      const nodes = Array.isArray(r.json.nodes) ? r.json.nodes : [];
      const links = Array.isArray(r.json.links) ? r.json.links : [];
      data = {
        ok: true,
        characters: nodes.filter((n) => n && n.kind === 'C' && !n.missing).sort((a, b) => Number(!!b.main || !!b.protagonist) - Number(!!a.main || !!a.protagonist)).slice(0, 15).map((n) => ({ name: clip(n.name, 80), note: clip(n.note || n.role, 160) })),
        rules: links.filter((l) => l && ['approved', 'locked'].includes(l.status) && !l.ended && l.line).slice(0, 30).map((l) => clip(l.line, 200)),
        threads: (Array.isArray(r.json.gaps) ? r.json.gaps : []).slice(0, 8).map((g) => clip(isObj(g) ? g.text || g.message || g.say : g, 200)).filter(Boolean),
      };
      log('yt-story', { step: 'akowe', outcome: 'read', characters: data.characters.length, rules: data.rules.length });
    }
    akCache.set(key, { at: now(), data });
    return data;
  }
  async function projects() {
    if (typeof akoweApi !== 'function') return { ok: false, error: 'NO_AKOWE', message: 'Akọwe isn\'t part of this build.', books: [] };
    let r = null;
    try { r = await akoweApi('GET', '/api/projects', undefined, 8000); } catch (_) { r = null; }
    if (!r || !(r.status >= 200 && r.status < 300)) return { ok: false, error: 'AKOWE_OFF', message: 'Akọwe isn\'t running — open the 📖 Akọwe tab first.', books: [] };
    const list = Array.isArray(r.json) ? r.json : r.json && Array.isArray(r.json.projects) ? r.json.projects : [];
    return { ok: true, books: list.slice(0, 50).map((b) => ({ project_id: String(b.project_id || b.id || ''), title: clip(b.name || b.title || b.project_id, 120) })).filter((b) => b.project_id) };
  }

  /** The whole bible as the tab / Alfred see it. */
  async function bible(chId, { fresh = false } = {}) {
    const ch = store.getChannel(chId);
    if (!ch) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    const cfg = contentOf(ch).story;
    const eps = storyEpisodes(ch.id).map((e) => ({ no: e.story.no, id: e.id, state: e.state, title: (e.meta && e.meta.title) || e.topic, summary: e.story.summary || '', cliffhanger: e.story.cliffhanger || '', threads: e.story.threads || [] }));
    return { ok: true, story: cfg, episodes: eps, akowe: await akowe(cfg, { fresh }) };
  }
  function saveBible(chId, patch = {}) {
    const ch = store.getChannel(chId);
    if (!ch) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    const cur = contentOf(ch);
    const keys = ['on', 'title', 'premise', 'characters', 'setting', 'rules', 'akowe_project', 'akowe_branch'];
    const story = Object.assign({}, cur.story);
    for (const k of keys) if (patch[k] !== undefined) story[k] = patch[k];
    const r = store.saveChannel({ id: ch.id, content: Object.assign({}, cur, { story }) });
    if (!r.ok) return r;
    akCache.clear();
    log('yt-story', { channel: ch.id, step: 'saved', on: contentOf(r.channel).story.on });
    return { ok: true, story: contentOf(r.channel).story, message: 'Saved.' };
  }
  /** Correct what the bible remembers about one episode (its summary / cliffhanger). */
  function editEpisode(epId, patch = {}) {
    const ep = store.getEpisode(epId);
    if (!ep || !ep.story) return { ok: false, error: 'NO_EPISODE', message: 'That story episode was not found.' };
    const out = store.updateEpisode(epId, (e) => {
      e.story = Object.assign({}, e.story);
      if (patch.summary !== undefined) e.story.summary = clip(patch.summary, 800);
      if (patch.cliffhanger !== undefined) e.story.cliffhanger = clip(patch.cliffhanger, 300);
      if (Array.isArray(patch.threads)) e.story.threads = patch.threads.map((t) => clip(t, 200)).filter(Boolean).slice(0, 10);
      e.story.edited = true;
      return e;
    });
    return { ok: true, story: out.story };
  }

  function waitError(message, ep) {
    const { StepError } = require('./yt-pipeline');
    return new StepError('STORY_WAITING', message, { keepState: ep.state, retry_at: new Date(now() + 15 * 60000).toISOString() });
  }

  const on = (ch) => contentOf(ch).story.on;
  const extension = {
    name: 'story',
    idea(ep, ch) {
      if ((!on(ch) && !ep.story) || (ep.book && !ep.story)) return null; // (a 📖 book episode keeps its own topic)
      if (ep.story && ep.story.no && ep.topic) return { topic: ep.topic, source: 'story' };
      const cfg = contentOf(ch).story;
      const no = storyEpisodes(ch.id).filter((e) => e.id !== ep.id).reduce((m, e) => Math.max(m, e.story.no), 0) + 1;
      const beat = clip(ep.topic, 200); // a topic you typed is this episode's beat
      store.updateEpisode(ep.id, (e) => { e.story = Object.assign({}, e.story || {}, { no }, beat ? { beat } : {}); return e; });
      ep.story = Object.assign({}, ep.story || {}, { no }, beat ? { beat } : {});
      log('yt-story', { id: ep.id, step: 'numbered', no });
      return { topic: `${cfg.title || ch.name} — Episode ${no}`, source: 'story' };
    },
    async scriptPrompt(ep, ch) {
      if (!ep.story || !ep.story.no) return null;
      const cfg = contentOf(ch).story;
      const no = ep.story.no;
      const before = storyEpisodes(ch.id).filter((e) => e.story.no < no);
      const prev = before[before.length - 1];
      if (prev && prev.story.no === no - 1 && !(prev.script && prev.script.scenes && prev.script.scenes.length)) throw waitError(`Episode ${no} waits for episode ${no - 1}'s script (the story is written in order).`, ep);
      const ak = await akowe(cfg).catch(() => null);
      const lines = [
        `This is Episode ${no} of a serialized story told in ~60-second YouTube Shorts${cfg.title ? `: “${cfg.title}”` : ''}. A narrator tells it over pictures.`,
        cfg.premise ? `The premise: ${cfg.premise}` : '',
        cfg.characters ? `The characters (keep their names, looks and personalities exactly):\n${cfg.characters}` : '',
        cfg.setting ? `The setting: ${cfg.setting}` : '',
        cfg.rules ? `Story rules that must never break: ${cfg.rules}` : '',
      ];
      if (ak && ak.ok) {
        if (ak.characters.length) lines.push(`From the book's story map — the characters:\n${ak.characters.map((c) => `- ${c.name}${c.note ? `: ${c.note}` : ''}`).join('\n')}`);
        if (ak.rules.length) lines.push(`From the book's story map — connections that are fixed:\n${ak.rules.map((r) => `- ${r}`).join('\n')}`);
        if (ak.threads.length) lines.push(`Threads still open in the book:\n${ak.threads.map((r) => `- ${r}`).join('\n')}`);
      }
      if (before.length) {
        lines.push(`Previously:\n${before.slice(-8).map((e) => `Episode ${e.story.no}: ${e.story.summary || clip(e.topic, 120)}`).join('\n')}`);
        if (prev && prev.story.cliffhanger) lines.push(`Episode ${prev.story.no} ended on: ${prev.story.cliffhanger}`);
        const threads = [...new Set(before.slice(-3).flatMap((e) => e.story.threads || []))].slice(0, 8);
        if (threads.length) lines.push(`Open threads to keep in mind:\n- ${threads.join('\n- ')}`);
        lines.push('Continue straight from where the last episode ended. Open with one line that reminds the viewer where we are, move the story one clear step forward, keep every name and fact consistent with the above, and end on a cliffhanger.');
      } else lines.push('This is the first episode: hook the viewer in the first line, introduce the main character and the problem, and end on a cliffhanger.');
      if (ep.story.beat) lines.push(`What should happen in this episode: ${ep.story.beat}`);
      lines.push('Keep it to about 60 seconds of narration. Use the topic line only as the episode label — the story is what matters.');
      return lines.filter(Boolean);
    },
    async afterScript(ep, ch, ctx) {
      if (!ep.story || !ep.story.no) return null;
      const scenes = (ep.script && ep.script.scenes) || [];
      const text = scenes.map((s) => s.narration).join(' ');
      const all = sentences(text);
      let story = { no: ep.story.no, beat: ep.story.beat, summary: clip(all.slice(0, 2).join(' '), 400), cliffhanger: clip(all[all.length - 1] || '', 300), threads: [], new_facts: [], by: 'rules' };
      if (ai && typeof ai.ask === 'function' && text) {
        const p = [
          'Summarize this episode of a serialized story for the story bible (so the next episode keeps continuity).',
          `The episode:\n${text.slice(0, 6000)}`,
          'Answer with ONLY a JSON object: {"summary": "2–3 sentences: what happened", "cliffhanger": "how it ends", "threads": ["open questions / unresolved threads"], "new_facts": ["new facts about characters, places or rules"]}',
        ].join('\n\n');
        try {
          const r = await ai.ask({ who: ch.writer || 'auto', role: 'writer', prompt: p, signal: ctx && ctx.signal });
          const { parseJson } = require('./yt-pipeline');
          const o = r && r.ok ? parseJson(r.text) : null;
          if (o && o.summary) story = { no: ep.story.no, beat: ep.story.beat, summary: clip(o.summary, 800), cliffhanger: clip(o.cliffhanger || story.cliffhanger, 300), threads: (Array.isArray(o.threads) ? o.threads : []).map((t) => clip(t, 200)).filter(Boolean).slice(0, 10), new_facts: (Array.isArray(o.new_facts) ? o.new_facts : []).map((t) => clip(t, 200)).filter(Boolean).slice(0, 10), by: r.who || 'ai' };
        } catch (e) { if (e && e.code === 'CANCELLED') throw e; }
      }
      story.at = new Date(now()).toISOString();
      log('yt-story', { id: ep.id, step: 'summarized', no: story.no, by: story.by === 'rules' ? 'rules' : 'ai', threads: story.threads.length });
      return { story };
    },
  };
  return { bible, saveBible, editEpisode, projects, akowe, storyEpisodes, extension };
}

module.exports = { createStory };
