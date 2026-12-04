'use strict';
/*
 * yt-media-extras.js — the 📺 YouTube media extras, per channel (each with a sensible default):
 *
 *   ✂ shorts_cut  one long video → 3–5 Shorts (best moments, re-framed 9:16, captions)      yt-shorts.js
 *   🎨 brand       logo, font, colours, intro sting, watermark — on every video and thumbnail  yt-brand.js
 *   🧑 host        a recurring AI host: an SD character lock (+ 🎬 Video animation, a still
 *                  picture when there is no video module), the same look in every episode    yt-host.js
 *   💬 key_cards   animated callouts timed to the narration: numbers, quotes, places / names   yt-cards.js
 *
 * This file is the glue: normChannelExtras() (yt-store.js keeps the four settings on the channel), the hooks
 * yt-media.js calls while it makes a video / pictures / thumbnails (visualFor, assemblePlug, thumbOpts), and
 * installMediaExtras() — the yt:shorts · yt:brand · yt:host · yt:cards IPC channels (yt-main.js calls it).
 * Pure Node except the IPC object it is handed. Logs: ids, codes, numbers — never a script, a title or a path.
 */
const fs = require('fs');
const path = require('path');
const brand = require('./yt-brand');
const host = require('./yt-host');
const cards = require('./yt-cards');
const shorts = require('./yt-shorts');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** The four settings of a channel. c = the new profile (merged over the old one), prev = the saved one: each setting
 *  is merged key by key, so saving { brand: { accent } } keeps the logo. Unknown keys are dropped. */
function normChannelExtras(c, prev) {
  const o = isObj(c) ? c : {}; const p = isObj(prev) ? prev : {};
  const m = (k) => Object.assign({}, isObj(p[k]) ? p[k] : {}, isObj(o[k]) ? o[k] : {});
  return { shorts_cut: shorts.normSettings(m('shorts_cut')), brand: brand.normBrand(m('brand')), host: host.normHost(m('host')), key_cards: cards.normSettings(m('key_cards')) };
}
const settingsOf = (channel) => normChannelExtras(channel || {});

// ------------------------------------------------------------------ the hooks yt-media.js calls
/** makeVisual: a scene the host appears in gets the host's look, character lock, seed (+ reference, animation). */
function visualFor(scene, opts) {
  const s = settingsOf(opts && opts.channel);
  return host.visualFor(s.host, scene, opts, (opts.channel && opts.channel.id) || '');
}

/** assembleVideoDetailed: the brand kit's font / colours / last pass and the key-moment cards. → null | plug */
function assemblePlug(ep, opts) {
  const s = settingsOf(opts.channel);
  const b = brand.active(s.brand) ? s.brand : null;
  const useCards = s.key_cards.enabled && opts.keyCards !== false;
  if (!b && !useCards) return null;
  const next = Object.assign({}, opts);
  if (b) {
    if (b.font_file && fs.existsSync(b.font_file) && !next.fontFile) next.fontFile = b.font_file;
    next.colors = Object.assign({}, next.colors || {}, brand.colors(b));
    next.captionColor = brand.assColor(b.text);
  }
  const perScene = useCards ? cards.forEpisode(ep, s.key_cards) : [];
  let made = 0;
  return {
    opts: next, branded: !!b,
    sceneFilters: useCards ? (it, ctx) => {
      const list = perScene[it.index] || [];
      if (!list.length) return [];
      const f = cards.filters(list, Object.assign({}, ctx, { voiceSec: it.voiceSec, seconds: it.seconds, narration: it.scene && it.scene.narration, settings: s.key_cards, accent: (next.colors && next.colors.accent) || '0xFFE14D' }));
      made += f.count;
      return f.filters;
    } : null,
    count: () => made,
    finish: b ? (ctx) => brand.finishVideo(b, ctx) : null,
  };
}

/** makeThumbnailsDetailed: brand colours / font / logo, and the host on the picture. */
function thumbOpts(ep, opts) {
  const s = settingsOf(opts.channel);
  const next = Object.assign({}, opts);
  const h = host.thumbFor(s.host, ep, opts, (opts.channel && opts.channel.id) || '');
  if (h) Object.assign(next, h);
  if (brand.active(s.brand)) {
    if (s.brand.font_file && fs.existsSync(s.brand.font_file) && !next.fontFile) next.fontFile = s.brand.font_file;
    next.colors = Object.assign({}, next.colors || {}, brand.colors(s.brand));
    if (s.brand.on_thumbnails && brand.logoOk(s.brand)) next.stamp = (file, ctx) => brand.stampThumbnail(s.brand, file, ctx);
  }
  return next;
}

// ------------------------------------------------------------------ IPC (yt-main.js hands over its parts)
/**
 * installMediaExtras({ ipcMain, store, pipeline, ai, media, mediaDeps, log, broadcast, safe, decorate })
 *   yt:shorts  { id, plan?: true } → { moments, method } (read) · { id, count?, wait? } → makes the Shorts
 *   yt:brand   { channel_id } → { brand, problems } · { channel_id, brand } saves · { channel_id, preview: true } → sample thumbnails
 *   yt:host    { channel_id } → { host, problems } · { channel_id, host } saves · { channel_id, test: true } → two test pictures ·
 *              { channel_id, use_reference: <one of the test pictures> } keeps that face as the reference
 *   yt:cards   { id } → { cards: [[card]], settings } (read) · { id, cards, remake? } saves (and puts the video together again)
 */
function installMediaExtras(x) {
  const { ipcMain, store } = x;
  const log = x.log || (() => {});
  const safe = x.safe || ((fn) => async (_e, p) => fn(p && typeof p === 'object' ? p : {}));
  const media = () => { const m = typeof x.media === 'function' ? x.media() : x.media; return m && typeof m.assembleVideoDetailed === 'function' && typeof m.makeThumbnailsDetailed === 'function' ? m : require('./yt-media'); };
  const mediaDeps = () => (typeof x.mediaDeps === 'function' ? x.mediaDeps() : x.mediaDeps) || {};
  const broadcast = (d) => { try { if (x.broadcast) x.broadcast('yt', d); } catch (_) {} };
  const epOf = (p) => store.getEpisode(String(p.id || p.episode_id || ''));
  const chOf = (p) => store.getChannel(String(p.channel_id || '')) || (store.listChannels().length === 1 && !p.channel_id ? store.listChannels()[0] : null);
  const noEp = { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
  const noCh = { ok: false, error: 'NO_CHANNEL', message: 'Which channel? (channel_id)' };
  function saveExtra(ch, key, patch) {
    const cur = settingsOf(ch)[key];
    return store.saveChannel(Object.assign({}, ch, { [key]: Object.assign({}, cur, isObj(patch) ? patch : {}) }));
  }
  const fileUrl = (p) => { try { return require('url').pathToFileURL(p).href; } catch (_) { return null; } };

  // ---------------- ✂ Shorts from a long video (one at a time, outside the pipeline's queue)
  const cutter = shorts.createCutter({ store, pipeline: x.pipeline, ai: x.ai, media, mediaDeps, log, notify: (text) => broadcast({ type: 'notice', kind: 'shorts', text }) });
  ipcMain.handle('yt:shorts', safe(async (p) => {
    const ep = epOf(p); if (!ep) return noEp;
    const ch = store.getChannel(ep.channel_id);
    if (p.plan) return cutter.plan(ep, ch, { count: p.count, useAi: p.ai === true });
    const job = cutter.cut(ep.id, { count: p.count, useAi: p.ai !== false });
    if (p.wait) return job;
    job.catch(() => {});
    return { ok: true, started: true, message: 'Making the Shorts — they show up in ✔ Review when they are ready.' };
  }));
  store.subscribe((what, d) => { if (what === 'episode' && d && d.id) cutter.onEpisode(d.id, d.state); });

  // ---------------- 🎨 brand kit
  ipcMain.handle('yt:brand', safe(async (p) => {
    const ch = chOf(p); if (!ch) return noCh;
    if (p.brand !== undefined) {
      const r = saveExtra(ch, 'brand', p.brand); if (!r.ok) return r;
      return { ok: true, brand: r.channel.brand, problems: brand.check(r.channel.brand), message: 'Brand kit saved — it is used for every new video and thumbnail.' };
    }
    const b = settingsOf(ch).brand;
    if (p.preview) {
      const dir = path.join(store.channelDir(ch.id), 'brand-preview');
      const chan = Object.assign({}, ch, { brand: Object.assign({}, b, { enabled: true }) });
      const m = media();
      const r = await m.makeThumbnailsDetailed({ topic: 'Your video title here', files: {} }, { channel: chan, dir, count: 2, text: 'Your video title here', generate: false, judge: false }, mediaDeps());
      return { ok: true, brand: b, problems: brand.check(b), preview: r.paths, preview_urls: r.paths.map((f) => `${fileUrl(f)}?v=${Date.now()}`), warnings: r.warnings };
    }
    return { ok: true, brand: b, problems: brand.check(b) };
  }));

  // ---------------- 🧑 recurring host
  ipcMain.handle('yt:host', safe(async (p) => {
    const ch = chOf(p); if (!ch) return noCh;
    if (p.use_reference) {
      const dir = path.join(store.channelDir(ch.id), 'host');
      const pick = path.resolve(String(p.use_reference));
      if (path.dirname(pick) !== path.resolve(dir) || !fs.existsSync(pick)) return { ok: false, error: 'BAD_PICTURE', message: 'Pick one of the host test pictures.' };
      const keep = path.join(dir, `reference${path.extname(pick) || '.png'}`);
      fs.copyFileSync(pick, keep);
      const r = saveExtra(ch, 'host', { reference: keep }); if (!r.ok) return r;
      return { ok: true, host: r.channel.host, message: 'That face is now the host\'s reference — every new host picture starts from it.' };
    }
    if (p.host !== undefined) {
      const r = saveExtra(ch, 'host', p.host); if (!r.ok) return r;
      return { ok: true, host: r.channel.host, problems: host.check(r.channel.host), message: 'Host saved.' };
    }
    const h = settingsOf(ch).host;
    if (p.test) {
      const r = await host.testHost(Object.assign({}, h, { enabled: true }), { dir: path.join(store.channelDir(ch.id), 'host'), channelId: ch.id, format: ch.format, style: ch.visual && ch.visual.style }, mediaDeps());
      if (!r.ok) return r;
      return Object.assign({}, r, { urls: r.paths.map((f) => `${fileUrl(f)}?v=${Date.now()}`) });
    }
    return { ok: true, host: h, problems: host.check(h), seed: host.seedOf(h, ch.id) };
  }));

  // ---------------- 💬 key-moment cards
  ipcMain.handle('yt:cards', safe(async (p) => {
    const ep = epOf(p); if (!ep) return noEp;
    const ch = store.getChannel(ep.channel_id);
    const s = settingsOf(ch).key_cards;
    if (p.cards !== undefined) {
      const scenes = (ep.script && ep.script.scenes) || [];
      const list = cards.normEpisodeCards(p.cards, scenes.length);
      store.updateEpisode(ep.id, (e) => { e.key_cards = list; return e; });
      log('yt-cards', { id: ep.id, step: 'saved', cards: list.reduce((n, l) => n + l.length, 0) });
      if (p.remake && x.pipeline) { const job = x.pipeline.remake(ep.id, 'video', {}); job.catch(() => {}); return { ok: true, cards: list, remaking: true, message: 'Saved — the video is being put together again with these cards.' }; }
      return { ok: true, cards: list, message: 'Saved — they are used the next time the video is put together (🔁 Remake → Video).' };
    }
    if (p.reset) { store.updateEpisode(ep.id, (e) => { delete e.key_cards; return e; }); }
    const fresh = store.getEpisode(ep.id);
    return { ok: true, settings: s, edited: Array.isArray(fresh.key_cards), cards: cards.forEpisode(fresh, Object.assign({}, s, { enabled: true })), times: cards.timesFor(fresh, s) };
  }));
  return { cutter };
}

module.exports = { normChannelExtras, settingsOf, visualFor, assemblePlug, thumbOpts, installMediaExtras };
