'use strict';
/*
 * yt-content.js — 📺 the content features, wired into the pipeline and the app:
 *
 *   🔎 facts (yt-facts.js) · 🧩 series & playlists (yt-series.js) · 🗣 pronunciation (yt-pronounce.js)
 *   📖 story Shorts (yt-story.js) · ⚖ debates (yt-debate.js) · ♻ remix (yt-remix.js)
 *
 * createContent(deps) → { extensions, register(ipcMain, { pipeline, scheduler, safe }), decorate(ep), parts }
 *   extensions  the hooks yt-pipeline.js calls (deps.extensions), in order: remix, series, story, debate,
 *               pronunciation, facts (a remix / a series part / the next story episode keep their own topic; the
 *               series lines go first in the description, the sources last).
 *   register    the IPC channels (all take one object, answer { ok, … } or { ok:false, error, message }):
 *     yt:facts      { id } → { facts, stale }            · { id, recheck: true } checks again (an AI call)
 *                   { id, index, verdict?, url?, source_title?, note?, remove? } → you correct one claim
 *     yt:series     { channel_id } → { series }          · { channel_id, create: { title, topic?, parts, topics?, playlist? } }
 *                   { channel_id, id, remove: true }
 *     yt:pronounce  { channel_id } → { on, words }       · { channel_id, text } → how the voice will say it (read)
 *                   { channel_id, words?, on? } saves
 *     yt:story      { channel_id } → the story bible     · { books: true } → Akọwe's books · { channel_id, save: {…} }
 *                   { episode_id, summary?, cliffhanger?, threads? } corrects what the bible remembers
 *     yt:debate     { channel_id } → its debate set-up   · { channel_id, topic, a?, b?, judge?, rounds? } makes one now
 *     yt:remix      { channel_id? } → the best videos    · { id, mode: part2|short, channel_id? } makes the remix
 *   Changes run in the background (the episode goes on to ✔ Review) unless wait: true.
 * Every new channel is an Alfred tool (alfred-app-actions.js: look-ups direct, changes ask first).
 */
const { createFacts, withSources, scriptHash } = require('./yt-facts');
const { createSeries } = require('./yt-series');
const { createPronounce } = require('./yt-pronounce');
const { createStory } = require('./yt-story');
const { createDebate, plan: debatePlan, problemOf: debateProblem, LABEL } = require('./yt-debate');
const { createRemix } = require('./yt-remix');
const { contentOf, SITES } = require('./yt-content-settings');

const CHANNELS = Object.freeze(['yt:facts', 'yt:series', 'yt:pronounce', 'yt:story', 'yt:debate', 'yt:remix']);

function createContent({ store, ai, log = () => {}, fetch: f, akoweApi, stats, allowLinkHosts = [], now = Date.now } = {}) {
  const facts = createFacts({ ai, fetch: f, log, allowLinkHosts, now });
  facts.extension.save = (id, fx) => { try { store.updateEpisode(id, (e) => { e.facts = fx; return e; }); } catch (_) {} };
  const series = createSeries({ store, ai, log, now });
  const pronounce = createPronounce({ store, log });
  const story = createStory({ store, ai, akoweApi, log, now });
  const debate = createDebate({ store, log });
  const remix = createRemix({ store, stats, log });
  const extensions = [remix.extension, series.extension, story.extension, debate.extension, pronounce.extension, facts.extension];

  function decorate(ep) {
    if (!ep) return {};
    return {
      facts: ep.facts ? Object.assign({}, ep.facts, { stale: !!(ep.facts.script_hash && ep.facts.script_hash !== scriptHash(ep)) }) : null,
      series: ep.series || null, story: ep.story || null, debate: ep.debate || null, remix: ep.remix || null,
      kind: ep.debate ? 'debate' : ep.story ? 'story' : ep.series ? 'series' : ep.remix ? 'remix' : 'episode',
    };
  }

  function register(ipcMain, { pipeline, scheduler, safe }) {
    const bg = (p) => { Promise.resolve(p).catch(() => {}); };
    const epId = (p) => String(p.id || p.episode_id || '');
    const start = async (id, p, msg) => {
      const job = pipeline.run(id, { until: 'review' });
      if (p.wait) { const r = await job; return Object.assign({}, r, { episode: store.getEpisode(id) }); }
      bg(job);
      return { ok: true, started: true, episode_id: id, message: msg || 'Started — it shows up in 📺 YouTube → Review when it is ready.' };
    };
    /** Save new facts: the description's "Sources:" and the review's checks follow them. */
    function saveFacts(id, fx) {
      return store.updateEpisode(id, (e) => {
        e.facts = fx;
        const ch = store.getChannel(e.channel_id);
        if (e.meta && e.steps && e.steps.metadata && contentOf(ch).facts.sources_in_description) e.meta = Object.assign({}, e.meta, { description: withSources(e.meta.description, fx) });
        if (e.state === 'review') e.checks = pipeline.preflight(e, ch);
        return e;
      });
    }

    ipcMain.handle('yt:facts', safe(async (p) => {
      const ep = store.getEpisode(epId(p));
      if (!ep) return { ok: false, error: 'NO_EPISODE', message: 'That episode was not found.' };
      const ch = store.getChannel(ep.channel_id);
      if (p.recheck) {
        if (pipeline.isBusy(ep.id)) return { ok: false, error: 'BUSY', message: 'That episode is being made right now — try when it is done.' };
        if (!contentOf(ch).facts.on) return { ok: false, error: 'FACTS_OFF', message: 'Fact checking is off for this channel (📡 Channels → 🔎 Facts).' };
        const job = facts.check(ep, ch).then((r) => (r.ok ? { ok: true, facts: decorate(saveFacts(ep.id, r.facts)).facts } : r));
        if (p.wait === false) { bg(job); return { ok: true, started: true, message: 'Checking the facts — the review updates when it is done.' }; }
        return job;
      }
      if (p.index !== undefined) {
        const r = facts.editClaim(ep.facts, p.index, { verdict: p.verdict, url: p.url, source_title: p.source_title, note: p.note, remove: !!p.remove });
        if (!r.ok) return r;
        log('yt-facts', { id: ep.id, step: 'edited', claims: r.facts.claims.length });
        return { ok: true, facts: decorate(saveFacts(ep.id, r.facts)).facts };
      }
      return { ok: true, facts: decorate(ep).facts, enabled: contentOf(ch).facts.on && !contentOf(ch).story.on };
    }));

    ipcMain.handle('yt:series', safe(async (p) => {
      const chId = String(p.channel_id || '');
      if (p.remove) return series.remove(chId, String(p.id || ''));
      if (p.create && typeof p.create === 'object') {
        const r = await series.create(chId, p.create);
        if (r.ok) { try { scheduler.plan({ channel_id: chId }); } catch (_) {} r.message = `The series “${r.series.title}” has ${r.series.parts} parts; they fill the channel's next publishing slots in order (📅 Calendar).`; }
        return r;
      }
      return series.list(chId);
    }));

    ipcMain.handle('yt:pronounce', safe((p) => {
      const chId = String(p.channel_id || '');
      if (p.words !== undefined || typeof p.on === 'boolean') return pronounce.save(chId, { words: p.words, on: p.on });
      if (p.text !== undefined) return pronounce.test(chId, p.text);
      return pronounce.get(chId);
    }));

    ipcMain.handle('yt:story', safe(async (p) => {
      if (p.books) return story.projects();
      if (p.episode_id && (p.summary !== undefined || p.cliffhanger !== undefined || p.threads !== undefined)) return story.editEpisode(String(p.episode_id), p);
      if (p.save && typeof p.save === 'object') return story.saveBible(String(p.channel_id || ''), p.save);
      return story.bible(String(p.channel_id || ''), { fresh: !!p.fresh });
    }));

    ipcMain.handle('yt:debate', safe(async (p) => {
      const ch = store.getChannel(String(p.channel_id || '')) || (store.listChannels().length === 1 ? store.listChannels()[0] : null);
      if (!ch) return { ok: false, error: 'NO_CHANNEL', message: 'Which channel? (channel_id)' };
      if (!p.topic) { const pl = debatePlan(ch, null); return { ok: true, settings: contentOf(ch).debate, plan: pl, problem: debateProblem(pl), labels: LABEL, sites: SITES }; }
      const pick = (v, d) => (SITES.includes(v) ? v : d);
      const base = debatePlan(ch, null);
      const pl = { a: pick(p.a, base.a), b: pick(p.b, base.b), judge: pick(p.judge, base.judge), rounds: Math.min(4, Math.max(1, Number(p.rounds) || base.rounds)) };
      const bad = debateProblem(pl);
      if (bad) return { ok: false, error: 'DEBATE_SETUP', message: bad };
      if (store.isDuplicateTopic(ch.id, p.topic) && !p.allowRepeat) return { ok: false, error: 'REPEAT', message: 'This channel already has an episode on that motion.' };
      const r = store.createEpisode(ch.id, { topic: p.topic, origin: 'debate' });
      if (!r.ok) return r;
      store.updateEpisode(r.episode.id, { debate: pl });
      log('yt-debate', { id: r.episode.id, step: 'created', a: pl.a, b: pl.b, judge: pl.judge, rounds: pl.rounds });
      return start(r.episode.id, p, `Debate started: ${LABEL[pl.a]} for, ${LABEL[pl.b]} against, ${LABEL[pl.judge]} judges. It shows up in ✔ Review when it is ready.`);
    }));

    ipcMain.handle('yt:remix', safe(async (p) => {
      if (p.mode) {
        const r = remix.make(epId(p), p.mode, { channel_id: p.channel_id || undefined, allowRepeat: !!p.allowRepeat });
        if (!r.ok) return r;
        return start(r.episode.id, p, `Remix started (${p.mode === 'part2' ? 'a Part 2' : 'a Short'}) — it shows up in ✔ Review when it is ready.`);
      }
      return remix.candidates(p.channel_id ? String(p.channel_id) : null, { limit: p.limit });
    }));
  }

  return { extensions, register, decorate, CHANNELS, parts: { facts, series, pronounce, story, debate, remix } };
}

module.exports = { createContent, CHANNELS };
