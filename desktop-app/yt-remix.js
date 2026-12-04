'use strict';
/*
 * yt-remix.js — 📺 ♻ Remix your best video: a Part 2 that goes deeper, or the same subject redone as a Short.
 *
 *   candidates(channel)  the channel's videos that are on YouTube, best first: by views (YouTube Data API
 *                        videos.list part=statistics — 1 quota unit per 50 videos) when YouTube is connected,
 *                        otherwise newest first (and it says so). The 🔭 insight work's Analytics can rank them
 *                        better; this needs nothing but the upload connection.
 *   make(source, mode)   a new episode: mode 'part2' (same channel: "Part 2", goes further, links back to Part 1,
 *                        same playlist) or 'short' (a ≤ 60 s vertical Short of the best point, on the channel's
 *                        Shorts channel when one is set — else the same channel; the description links the full video).
 *   episode.remix = { source_id, source_channel_id, mode, source_title, source_url }
 *
 * The new episode goes through every normal step (script, second-AI review, fact check, your review) — nothing is
 * posted without your approval. Logs: ids, modes, counts.
 */
const { contentOf } = require('./yt-content-settings');

const MODES = ['part2', 'short'];
const clip = (v, n) => String(v == null ? '' : v).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);

function createRemix({ store, stats, log = () => {} } = {}) {
  async function candidates(chId, { limit = 20 } = {}) {
    const ch = chId ? store.getChannel(chId) : null;
    if (chId && !ch) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    const eps = store.listEpisodes(chId ? { channel_id: chId } : {}).filter((e) => e.youtube && e.youtube.video_id && ['published', 'scheduled'].includes(e.state));
    let byId = null; let note = '';
    if (eps.length && typeof stats === 'function') {
      try { const r = await stats(eps.map((e) => e.youtube.video_id)); if (r && r.ok && r.stats) byId = r.stats; else if (r && r.message) note = r.message; } catch (_) { byId = null; }
    }
    if (!byId) note = note || (eps.length ? 'YouTube isn\'t connected, so they are listed newest first (connect it to rank them by views).' : '');
    const remixed = new Map();
    for (const e of store.listEpisodes()) if (e.remix && e.state !== 'dropped') remixed.set(`${e.remix.source_id}:${e.remix.mode}`, e.id);
    const list = eps.map((e) => {
      const s = byId && byId[e.youtube.video_id] ? byId[e.youtube.video_id] : null;
      return { id: e.id, channel_id: e.channel_id, title: (e.meta && e.meta.title) || e.topic, url: e.youtube.url, published: e.youtube.uploaded_at || e.publish_at, views: s ? Number(s.views) || 0 : null, likes: s ? Number(s.likes) || 0 : null, comments: s ? Number(s.comments) || 0 : null, remixed: { part2: remixed.get(`${e.id}:part2`) || null, short: remixed.get(`${e.id}:short`) || null } };
    });
    list.sort((a, b) => (byId ? (b.views || 0) - (a.views || 0) : String(b.published || '').localeCompare(String(a.published || ''))));
    return { ok: true, ranked_by: byId ? 'views' : 'date', note, candidates: list.slice(0, Math.min(100, Math.max(1, limit))) };
  }

  /** → { ok, episode } (the new episode; the caller starts the pipeline). */
  function make(sourceId, mode, { channel_id, allowRepeat = false } = {}) {
    const src = store.getEpisode(String(sourceId || ''));
    if (!src) return { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
    if (!MODES.includes(mode)) return { ok: false, error: 'BAD_MODE', message: 'Remix as "part2" (a Part 2) or "short" (redo it as a Short).' };
    if (!(src.script && src.script.scenes && src.script.scenes.length)) return { ok: false, error: 'NO_SCRIPT', message: 'That episode has no script to remix.' };
    const srcCh = store.getChannel(src.channel_id);
    const cfg = contentOf(srcCh).remix;
    if (!cfg.on) return { ok: false, error: 'REMIX_OFF', message: 'Remixes are turned off for this channel (📡 Channels → ♻ Remix).' };
    if (!allowRepeat && store.listEpisodes().some((e) => e.remix && e.remix.source_id === src.id && e.remix.mode === mode && e.state !== 'dropped')) return { ok: false, error: 'REPEAT', message: `That video already has a ${mode === 'part2' ? 'Part 2' : 'Short'} remix.` };
    const target = store.getChannel(channel_id || (mode === 'short' ? cfg.short_channel_id : '') || src.channel_id) || srcCh;
    const title = clip((src.meta && src.meta.title) || src.topic, 120).replace(/\s*\((?:Part \d+ of \d+|Short)\)\s*$/i, '');
    const topic = mode === 'part2' ? `${title} — Part 2` : `${title} (Short)`;
    const r = store.createEpisode(target.id, { topic, origin: 'remix' });
    if (!r.ok) return r;
    const remix = { source_id: src.id, source_channel_id: src.channel_id, mode, source_title: title, source_url: (src.youtube && src.youtube.url) || null, playlist: (src.meta && src.meta.playlist) || '' };
    const ep = store.updateEpisode(r.episode.id, { remix });
    log('yt-remix', { id: ep.id, source: src.id, mode, channel: target.id });
    return { ok: true, episode: ep };
  }

  const extension = {
    name: 'remix',
    idea(ep) { return ep.remix && ep.topic ? { topic: ep.topic, source: 'remix' } : null; },
    channelFor(ep, ch) {
      if (!ep.remix || ep.remix.mode !== 'short' || ch.format === 'shorts') return ch;
      return Object.assign({}, ch, { format: 'shorts', target_seconds: 55 }); // a long channel's Short: 9:16, ≤ 60 s
    },
    scriptPrompt(ep) {
      if (!ep.remix) return null;
      const src = store.getEpisode(ep.remix.source_id);
      const said = src && src.script ? src.script.scenes.map((s) => s.narration).join(' ').slice(0, 2500) : '';
      return ep.remix.mode === 'part2' ? [
        `This is a follow-up — "Part 2" — to our video “${ep.remix.source_title}”, which viewers liked.`,
        said ? `What Part 1 said (do NOT repeat it):\n${said}` : '',
        'Go deeper or further: new facts, the next question viewers would ask, what happened next. Mention once, early, that this follows the earlier video.',
      ] : [
        `Redo our video “${ep.remix.source_title}” as a YouTube Short (at most 60 seconds, vertical).`,
        said ? `The full video said:\n${said}` : '',
        'Keep only its single most surprising point, hook in the first line, and end with: the full video is on the channel. New wording — don\'t copy sentences.',
      ];
    },
    metadata(ep, ch, meta) {
      if (!ep.remix) return meta;
      const out = Object.assign({}, meta);
      const srcCh = store.getChannel(ep.remix.source_channel_id);
      const link = contentOf(srcCh || ch).remix.link_back && ep.remix.source_url;
      if (ep.remix.mode === 'part2') {
        if (!/\bpart\s*2\b/i.test(out.title || '')) { const sfx = ' (Part 2)'; out.title = `${String(out.title || '').slice(0, 100 - sfx.length).trim()}${sfx}`; }
        if (link) out.description = `Part 1: ${ep.remix.source_url}\n\n${out.description || ''}`.slice(0, 4900);
        if (ep.remix.playlist && !out.playlist) out.playlist = ep.remix.playlist;
      } else if (link) out.description = `Full video: ${ep.remix.source_url}\n\n${out.description || ''}`.slice(0, 4900);
      return out;
    },
  };
  return { candidates, make, extension, MODES };
}

module.exports = { createRemix, MODES };
