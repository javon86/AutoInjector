'use strict';
/*
 * st-kinds.js — 🎛️ Studio: the stage kinds. Each kind calls one EXISTING part of AutoInjector through the same
 * main-process handlers its own tab uses (no new pipelines); the hand-offs (one stage's output assets → the next
 * stage's inputs), the project templates, the 3-AI project planner and the "open in workshop" refs live here too.
 * The runner (st-flow.js) registers these kinds by name; st-main.js builds them with createKinds(deps).
 *
 *   plan        🧠 the 3 AIs plan the project (pitch blind → each ranks the OTHERS' pitches → Borda, like av-plan.js /
 *               yt-roundtable.js); fewer than 2 AIs → one writes alone and the plan says so
 *   cast        🧑‍🎨 one avatar per cast member: av:plan (the 3 AIs write the profile), or the avatar the user linked
 *   faces       🖼 face references for each avatar (av:refs-make), the first one made the main face (av:ref-set)
 *   story       📖 a book / short story in Akọwe: POST /api/projects, the cast put in (av:use-book), then ⚡ Make a book
 *               for me on it (POST /api/autobook continue_project) and its run followed to the end; or an existing
 *               book the user picked (params.project_id) taken as it is
 *   collection  📚 short stories gathered into ONE book: each story's chapters → one chapter of a new Akọwe book
 *               (📥 bring in a book: POST /api/import/read + /api/import/<draft>/create), the stories untouched
 *   cover       🎨 cover art through 🎨 Images (sd-studio requestFrom, purpose "cover"; the cast's character lock)
 *   pictures    🎨 N story pictures through 🎨 Images (prompts: the user's, else one AI writes them, else from the plan)
 *   trailer     🎞 a trailer with video-trailer.js: title cards + the pictures as moving stills (no video engine), or
 *               shots made by the 🎬 video engine when params.engine is "video" (long GPU work → asks first)
 *   voice       🗣 a narrated sample (a chapter / the logline) with the app's voice (yt-media makeVoice → voice shim)
 *   episode     📺 one YouTube episode: from the book (yt:book-make: a chapter read aloud / the story in 60 s / the
 *               trailer) or from the idea (yt:episode-make) — made up to ✔ Review, never uploaded here
 *   series      📺 a series: the book's chapters one by one (yt:book-make), or yt:series parts each made to Review
 *   shorts      ✂ Shorts cut from the long episodes (yt:shorts)
 *   card        🃏 a trading / profile card per avatar (av:card)
 *   upload      📤 approve the episodes → upload (or "export only" when YouTube isn't connected) through yt:approve.
 *               ALWAYS gate "ask" by default: nothing public without the user's OK
 *   export      📦 everything the project made, copied into one folder (episodes with their metadata + how-to)
 *
 * ---------------------------------------------------------------------------------------------- the deps contract
 * createKinds(deps) — every handle is optional; a missing part makes only the stages that need it fail with a plain
 * "not set up" error (code NOT_SET_UP), everything else works. A handle may be the thing itself or a function that
 * returns it (read fresh on every call, so a part installed later is seen). st-main.js passes:
 *   akoweApi(method, path, body, timeoutMs) → { status, json, error }    main.js akoweApi (Akọwe's HTTP API)
 *   av:  { call(channel, payload) → result }   the av:* handlers:  { call: (ch, p) => avApp.handlers[ch]({}, p) }
 *   yt:  { call(channel, payload) → result }   the yt:* handlers:  { call: (ch, p) => ytApp.handlers[ch]({}, p) }
 *   sd:  sd-studio (requestFrom(body, from) → { ok, paths, images:[{path}] })            main.js sdStudio()
 *   trailer: video-trailer maker (make(req) with req.wait → { ok, path, mp4 })           main.js videoTrailer()
 *   voice: voice-provider.js (synthesize)  ·  ffmpegPath: () → path|null (ytDeps.mediaDeps().ffmpegPath)
 *   makeVoice?(scene, opts, deps): yt-media.js makeVoice (default: required lazily)
 *   exportEpisode?(episode, dir) → { ok, dir, files } (default: yt-main.js fallbackExport; st-main may pass
 *                  (ep, dir) => ytApp.uploader.exportOnly(ytApp.store.getEpisode(ep.id), dir) for yt-upload's own)
 *   ask(who, prompt, signal) → { ok, text } | { ok:false, error }   the askOne of av-main / yt-main (or ai-lanes)
 *   available(who) → bool                       who: chatgpt | claude | gemini | local
 *   log(tag, data)                              codes, ids and numbers only (this file never logs text)
 *   sleep?(ms, signal), pollMs? (Akọwe run polling, default 15 s), maxWaitMs? (a run's longest wait, default 48 h)
 *
 * -------------------------------------------------------------------------------------------- the kind interface
 *   kinds[kind] = { kind, title, icon, inputs:[asset kinds], outputs:[asset kinds], gate: 'ask'|'go' (default),
 *                   gpu, public, defaultGate(params) → 'ask'|'go', run(stage, project, ctx), estimate(stage, project) }
 *   run(...) → { outputs: [asset], notes: 'plain words', … }   (plan adds { plan, stages })
 *     an asset here: { kind, label, path?, ref?: {tab, id, …}, meta? } — the flow gives it its id, stage_id and at.
 *   On failure run THROWS a StageError { code, message (what to do, plain words), needsYou?, retry? }.
 *   ctx (all optional): { signal, progress(fraction 0..1, words?), dir (this project's assets folder), memo (what this
 *     stage remembered last time: stage.memo), remember(patch) (the flow merges patch into stage.memo and saves it,
 *     so a restart / 🔁 Retry carries on — e.g. an Akọwe run is followed again instead of a new book), log }
 *   estimate(...) → seconds (a rough figure for "time left"), or { seconds, left_s } when the part doing the work knows
 *     its own time left (the story step: Akọwe's run estimate) — st-flow then shows that while the step runs.
 *   inputsOf(stage, project, kind?) → the assets this stage takes in: outputs of the stages it needs (stage.needs);
 *     when they made none of the kinds wanted, any of the project's assets of those kinds. stage.params.inputs
 *     (asset ids the user picked) wins.
 *   workshopRef(asset) → { tab: akowe|avatars|images|video|youtube, id?, path?, label } — "open in workshop".
 * Logs: kinds, ids, codes and counts — never a prompt, a title, book text or a path the user named.
 */
const fs = require('fs');
const path = require('path');
const pipelineLib = require('./yt-pipeline'); // parseJson (lenient: code fences, trailing commas …)
const avPlan = require('./av-plan'); // tally (Borda) — the same vote as 🧑‍🎨 planning

const PANES = ['chatgpt', 'claude', 'gemini'];
const LABEL = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', local: 'Alfred\'s local AI', user: 'You' };
const KIND_NAMES = Object.freeze(['plan', 'cast', 'faces', 'story', 'collection', 'cover', 'pictures', 'trailer', 'voice', 'episode', 'series', 'shorts', 'card', 'upload', 'export']);
const ASSET_KINDS = Object.freeze(['character', 'book', 'chapter', 'script', 'picture', 'clip', 'audio', 'cover', 'thumbnail', 'video', 'upload', 'card']);
const LENGTHS = Object.freeze(['short_story', 'novelette', 'novella', 'novel']);
// ⚡ an Akọwe run before it starts: the planning and the end steps, then each chapter (Akọwe's default chapter count per
// length, akowe/lengths.py). Near what Akọwe's own estimate says for an unmeasured PC (a 3-chapter short story: about
// 2 h 45 m). Once the run exists, Akọwe's own estimate (run_clock.py: total_estimate_s / left_s) replaces this one.
const AKOWE_RUN_BASE_S = 5400;
const AKOWE_CHAPTER_S = 1500;
const LENGTH_CHAPTERS = { short_story: 3, novelette: 6, novella: 12, novel: 25 };
const LENGTH_SECONDS = Object.freeze(Object.fromEntries(Object.entries(LENGTH_CHAPTERS).map(([k, n]) => [k, AKOWE_RUN_BASE_S + n * AKOWE_CHAPTER_S])));
// what the planner may choose (each becomes one or more stages: planToStages)
const OUTPUTS = Object.freeze(['avatars', 'book', 'stories', 'collection', 'cover', 'pictures', 'trailer', 'narration', 'episode', 'series', 'shorts', 'cards', 'upload', 'export']);
const OUTPUT_WORDS = {
  avatars: 'an avatar (a character with a fixed look) for each cast member',
  book: 'a book or short story written in Akọwe ("length": short_story | novelette | novella | novel)',
  stories: 'several short stories ("count": 2-6), gathered into one collection book',
  collection: 'gather the user\'s existing short stories into one book',
  cover: 'a cover picture', pictures: 'story pictures ("count": 1-12)', trailer: 'a trailer video',
  narration: 'a narrated audio sample', episode: 'one YouTube video ("topic")', series: 'a YouTube series ("parts": 2-12)',
  shorts: 'YouTube Shorts cut from the long videos ("count": 1-5)', cards: 'a trading card for each avatar',
  upload: 'upload the videos to YouTube (always asks the user first)', export: 'everything in one folder',
};
const WORKSHOP_TAB = { character: 'avatars', card: 'avatars', book: 'akowe', chapter: 'akowe', script: 'youtube', picture: 'images', cover: 'images', clip: 'video', audio: 'youtube', thumbnail: 'youtube', video: 'youtube', upload: 'youtube' };

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const slug = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x';
const isFile = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } };

class StageError extends Error {
  constructor(code, message, extra) { super(message); this.code = code; Object.assign(this, extra || {}); }
}
const fail = (code, message, extra) => { throw new StageError(code, message, extra); };
const NOT_SET_UP = (what) => fail('NOT_SET_UP', `${what} is not set up in this AutoInjector, so this stage can't run. Skip it, or set ${what} up and press 🔁 Retry.`);

// ================================================================== the 3-AI project planner (prompt + parser)
function shapeText() {
  return [
    '{',
    '  "title": "a working title",',
    '  "logline": "one sentence: who wants what, and what stands in the way",',
    '  "genre": "", "tone": "",',
    '  "cast": [{"name": "", "role": "", "look": "one sentence: face, hair, build", "about": "one or two sentences"}],',
    '  "outputs": [{"kind": "book", "length": "short_story"}, {"kind": "cover"}, {"kind": "trailer"}],',
    '  "channel": {"name": "", "niche": "", "format": "long or shorts"}',
    '}',
  ].join('\n');
}
/** The prompt every AI gets (blind). opts.template: a template (its outputs are fixed: the AIs fill the rest). */
function planPrompt(idea, opts = {}) {
  const t = opts.template ? findTemplate(opts.template) : null;
  const fixed = t ? t.outputs.map((o) => o.kind) : null;
  return [
    'You are one member of a panel of AIs planning a creative project for a person. Another AI cannot see your answer.',
    `What the person wants:\n${clip(idea || '(nothing yet: invent an original, appealing project)', 4000)}`,
    fixed
      ? `The outputs are already chosen (keep exactly these, in this order): ${fixed.join(', ')}.`
      : `Choose the outputs the person asked for (and only those; add "cover" for a book if they did not say otherwise). The outputs you may use:\n${OUTPUTS.map((k) => `- ${k}: ${OUTPUT_WORDS[k]}`).join('\n')}`,
    'The cast: 1 to 4 characters, each with a name, a role, a concrete look (so the same face can be drawn every time; never a real, famous person) and a short "about". The channel is only needed for YouTube outputs.',
    `Answer with JSON only, nothing else, in exactly this shape:\n${shapeText()}`,
  ].join('\n\n');
}
function rankPrompt(idea, options) {
  return [
    'You are one member of a panel of AIs planning a creative project for a person. The other members wrote these plans (you cannot see whose).',
    `What the person wants:\n${clip(idea || '', 1500)}`,
    options.map((o, i) => `${String.fromCharCode(65 + i)}.\n${clip(JSON.stringify({ title: o.plan.title, logline: o.plan.logline, genre: o.plan.genre, cast: o.plan.cast.map((c) => `${c.name} (${c.role})`), outputs: o.plan.outputs.map((x) => x.kind) }), 2500)}`).join('\n\n'),
    'Rank them from best to worst: true to what the person asked, original, a strong logline, a cast that fits, outputs that match the request.',
    `Answer with JSON only: {"ranking":[${options.map((_o, i) => `"${String.fromCharCode(65 + i)}"`).join(',')}] (best first),"reason":"one short sentence"}`,
  ].join('\n\n');
}
function cleanOutput(o) {
  const x = typeof o === 'string' ? { kind: o } : isObj(o) ? o : null;
  if (!x) return null;
  let kind = String(x.kind || x.type || '').trim().toLowerCase().replace(/\s+/g, '_');
  const alias = { short_story: 'book', novel: 'book', novella: 'book', story: 'book', avatar: 'avatars', characters: 'avatars', cast: 'avatars', video: 'episode', youtube: 'episode', short: 'shorts', card: 'cards', picture: 'pictures', images: 'pictures', audio: 'narration', voice: 'narration', short_stories: 'stories', anthology: 'collection' };
  const lengthFromKind = LENGTHS.includes(kind) ? kind : null;
  if (alias[kind]) kind = alias[kind];
  if (!OUTPUTS.includes(kind)) return null;
  const out = { kind };
  if (kind === 'book') out.length = LENGTHS.includes(x.length) ? x.length : lengthFromKind || 'short_story';
  if (kind === 'book' && x.project_id) out.project_id = clip(x.project_id, 120);
  if (kind === 'book' && !out.project_id && x.pick === true) out.pick = true; // one of the user's books (chosen in the plan)
  if (kind === 'stories') out.count = clampInt(x.count, 2, 6, 3);
  if (kind === 'pictures') out.count = clampInt(x.count, 1, 12, 3);
  if (kind === 'series') { out.parts = clampInt(x.parts, 2, 12, 3); if (x.from === 'book') out.from = 'book'; }
  if (kind === 'shorts') out.count = clampInt(x.count, 1, 5, 2);
  if (kind === 'episode' && x.topic) out.topic = clip(x.topic, 300);
  if (kind === 'collection' && Array.isArray(x.project_ids)) out.project_ids = x.project_ids.map((p) => clip(p, 120)).filter(Boolean).slice(0, 40);
  if (kind === 'trailer' && x.engine === 'video') out.engine = 'video';
  return out;
}
/** One plan, cleaned (from an AI's JSON, or the user's edited plan). → plan | null when it has nothing to make */
function cleanPlan(j) {
  if (!isObj(j)) return null;
  const p = isObj(j.plan) ? j.plan : j;
  const seen = new Set();
  const outputs = (Array.isArray(p.outputs) ? p.outputs : []).map(cleanOutput).filter((o) => o && !seen.has(o.kind) && seen.add(o.kind));
  const cast = (Array.isArray(p.cast) ? p.cast : []).filter(isObj).map((c) => {
    const m = { name: clip(c.name, 80), role: clip(c.role, 120), look: clip(c.look || c.appearance, 400), about: clip(c.about || c.description, 600) };
    if (c.avatar_id) m.avatar_id = clip(c.avatar_id, 80);
    return m;
  }).filter((c) => c.name).slice(0, 6);
  const ch = isObj(p.channel) ? p.channel : {};
  const plan = { title: clip(p.title, 150), logline: clip(p.logline, 400), genre: clip(p.genre, 80), tone: clip(p.tone, 120), cast, outputs };
  if (ch.name || ch.niche) plan.channel = { name: clip(ch.name, 100), niche: clip(ch.niche, 300), format: ch.format === 'shorts' ? 'shorts' : 'long' };
  if (!plan.title && !plan.logline && !outputs.length) return null;
  return plan;
}
/** An AI's answer → { ok, plan } | { ok:false, error:'BAD_ANSWER' } */
function parsePlan(text) {
  const j = typeof text === 'string' ? pipelineLib.parseJson(text) : text;
  const plan = cleanPlan(j);
  return plan && plan.outputs.length ? { ok: true, plan } : { ok: false, error: 'BAD_ANSWER' };
}

/**
 * The 3 AIs plan the project: each pitches a plan blind; each ranks the OTHER AIs' plans (never its own); Borda
 * decides (av-plan.js tally). One plan → it wins alone (said so). None → { ok:false }. A template fixes the outputs.
 * deps: { ask(who, prompt, signal), available(who), log, signal, ais?, onProgress? }
 * → { ok, plan, method:'vote'|'single', winner, winner_label, pitches:[{who, label, plan?, error?}], votes, message }
 */
async function planProject(idea, deps = {}) {
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  const progress = (step, extra) => { try { if (deps.onProgress) deps.onProgress(Object.assign({ step }, extra || {})); } catch (_) {} };
  const signal = deps.signal;
  if (typeof deps.ask !== 'function') return { ok: false, error: 'NO_AI', message: 'No AI is connected.' };
  const wanted = Array.isArray(deps.ais) && deps.ais.length ? deps.ais.filter((w) => PANES.includes(w) || w === 'local') : PANES.concat('local');
  const avail = (w) => { if (!wanted.includes(w)) return false; try { return deps.available ? !!deps.available(w) : PANES.includes(w); } catch (_) { return false; } };
  const template = deps.template ? findTemplate(deps.template) : null;
  async function askJson(who, prompt) {
    if (signal && signal.aborted) return { ok: false, error: 'CANCELLED' };
    const t0 = Date.now();
    let r; try { r = await deps.ask(who, prompt, signal); } catch (_) { r = { ok: false, error: 'ERROR' }; }
    const j = r && r.ok ? pipelineLib.parseJson(r.text) : null;
    log('st-plan', { who, outcome: !r || !r.ok ? String((r && r.error) || 'NO_ANSWER').slice(0, 40) : j ? 'answered' : 'BAD_ANSWER', ms: Date.now() - t0 });
    if (!r || !r.ok) return { ok: false, error: String((r && r.error) || 'NO_ANSWER').slice(0, 40) };
    return j && typeof j === 'object' ? { ok: true, json: j } : { ok: false, error: 'BAD_ANSWER' };
  }
  const prompt = planPrompt(idea, { template: template && template.id });
  async function pitch(who) {
    const r = await askJson(who, prompt);
    if (!r.ok) return { who, label: LABEL[who], error: r.error };
    const p = parsePlan(r.json);
    if (!p.ok) return { who, label: LABEL[who], error: 'BAD_ANSWER' };
    if (template) p.plan.outputs = template.outputs.map((o) => Object.assign({}, o)); // the user's template wins
    return { who, label: LABEL[who], plan: p.plan };
  }
  const panesUp = PANES.filter(avail);
  const writers = panesUp.length >= 2 ? panesUp : panesUp.concat(avail('local') ? ['local'] : []).slice(0, 1);
  if (!writers.length) return { ok: false, error: 'NO_AI', message: 'No AI is free to plan: open ChatGPT, Claude or Gemini in 🤖 AutoInjector, or choose a local model for Alfred.', pitches: [], votes: [] };
  progress('pitching', { ais: writers.length });
  const pitches = await Promise.all(writers.map(pitch));
  const good = pitches.filter((p) => p.plan);
  if (signal && signal.aborted) return { ok: false, error: 'CANCELLED', message: 'Stopped.', pitches, votes: [] };
  if (!good.length) {
    log('st-plan', { step: 'pitch', outcome: 'none', asked: writers.length });
    return { ok: false, error: 'NO_PITCH', message: 'None of the AIs answered with a plan. Check the AI panes and try again — or write the plan yourself.', pitches, votes: [] };
  }
  let votes = [], order = [{ who: good[0].who, points: 0 }], method = 'single';
  if (good.length >= 2) {
    progress('voting', { plans: good.length });
    votes = await Promise.all(panesUp.map(async (who) => {
      const options = good.filter((p) => p.who !== who); // never its own
      if (!options.length) return { who, label: LABEL[who], ranking: [], error: 'NOTHING_TO_RANK' };
      if (options.length === 1) return { who, label: LABEL[who], ranking: [options[0].who], reason: 'the only other plan' };
      const r = await askJson(who, rankPrompt(idea, options));
      if (!r.ok) return { who, label: LABEL[who], ranking: [], error: r.error };
      const letters = Array.isArray(r.json.ranking) ? r.json.ranking : typeof r.json.ranking === 'string' ? r.json.ranking.split(/[\s,>]+/) : [r.json.pick || r.json.best];
      const seen = new Set(); const ranking = [];
      for (const l of letters) {
        const i = String(l || '').trim().toUpperCase().charCodeAt(0) - 65;
        const o = i >= 0 && i < options.length ? options[i] : null;
        if (o && !seen.has(o.who)) { seen.add(o.who); ranking.push(o.who); }
      }
      return ranking.length ? { who, label: LABEL[who], ranking, reason: clip(r.json.reason, 240) } : { who, label: LABEL[who], ranking: [], error: 'BAD_ANSWER' };
    }));
    order = avPlan.tally(good, votes);
    method = 'vote';
  }
  const win = good.find((p) => p.who === order[0].who);
  const plan = Object.assign({}, win.plan);
  // the winner's gaps (no cast / no logline) from the next best plans
  for (const o of order.slice(1)) {
    const other = good.find((p) => p.who === o.who).plan;
    if (!plan.logline && other.logline) plan.logline = other.logline;
    if (!plan.cast.length && other.cast.length) plan.cast = other.cast;
    if (!plan.channel && other.channel) plan.channel = other.channel;
  }
  log('st-plan', { step: method, plans: good.length, votes: votes.filter((v) => v.ranking && v.ranking.length).length, outputs: plan.outputs.length, cast: plan.cast.length });
  progress('done', { method });
  return {
    ok: true, plan, method, winner: win.who, winner_label: LABEL[win.who], pitches, votes,
    message: method === 'vote' ? `${LABEL[win.who]}'s plan won the vote (${good.length} plans).` : `${LABEL[win.who]} wrote the plan alone — no other AI was free to compare it with.`,
  };
}

// ================================================================== plan → stages (the DAG), templates
const DEFAULT_GATE = { upload: 'ask', episode: 'ask', series: 'ask' }; // public / long GPU work; the rest goes ahead
/**
 * The stages for a plan's outputs (a template is a fixed list of outputs). Every stage: { id, kind, title, needs, params,
 * gate }. The order is a valid run order (every stage after what it needs).
 */
function planToStages(planIn) {
  const plan = cleanPlan(planIn) || { cast: [], outputs: [] };
  const want = new Map(plan.outputs.map((o) => [o.kind, o]));
  const stages = [];
  const ids = new Set();
  const add = (kind, needs, params, title) => {
    let id = kind; let n = 2;
    while (ids.has(id)) id = `${kind}-${n++}`;
    ids.add(id);
    const st = { id, kind, title: title || STAGE_TITLE[kind], needs: needs.filter(Boolean), params: params || {}, gate: 'go' };
    st.gate = gateFor(kind, st.params);
    stages.push(st);
    return id;
  };
  const yt = ['episode', 'series', 'shorts', 'upload'].some((k) => want.has(k));
  const needsCast = plan.cast.length > 0 || want.has('avatars') || want.has('cards');
  const cast = needsCast ? add('cast', [], {}) : null;
  const faces = cast && (want.has('avatars') || want.has('cards') || want.has('cover') || want.has('pictures') || yt) ? add('faces', [cast], { count: 4 }) : null;
  let book = null;
  if (want.has('book')) { const b = want.get('book'); book = add('story', [cast], Object.assign({ length: b.length }, b.project_id ? { project_id: b.project_id } : b.pick ? { pick: true } : {}), b.project_id || b.pick ? '📖 Your book from Akọwe' : undefined); }
  if (want.has('stories')) {
    const n = want.get('stories').count;
    const st = [];
    for (let i = 1; i <= n; i++) st.push(add('story', [cast], { length: 'short_story', number: i, of: n }, `📖 Short story ${i} of ${n}`));
    book = add('collection', st, {});
  } else if (want.has('collection')) book = add('collection', [], { project_ids: want.get('collection').project_ids || [] });
  const cover = want.has('cover') ? add('cover', [book, faces], {}) : null; // (the trailer shows it)
  let pictures = want.has('pictures') ? add('pictures', [book, faces], { count: want.get('pictures').count }) : null;
  if (want.has('trailer')) {
    const t = want.get('trailer');
    if (!pictures && t.engine !== 'video') pictures = add('pictures', [book, faces], { count: 4 });
    add('trailer', [pictures, cover, book], t.engine === 'video' ? { engine: 'video' } : {});
  }
  if (want.has('narration')) add('voice', [book], {});
  if (want.has('cards')) add('card', [faces || cast], { card_kind: 'trading' });
  let episode = null, series = null;
  if (want.has('episode')) episode = add('episode', [book, faces], want.get('episode').topic ? { topic: want.get('episode').topic } : {});
  if (want.has('series')) { const s = want.get('series'); series = add('series', [book, faces], Object.assign({ parts: s.parts }, s.from === 'book' || book ? { from: book ? 'book' : s.from } : {})); }
  let shorts = null;
  if (want.has('shorts')) {
    if (!episode && !series) episode = add('episode', [book, faces], {});
    shorts = add('shorts', [series || episode], { count: want.get('shorts').count });
  }
  if (want.has('upload')) add('upload', [episode, series, shorts], {}); // always gate 'ask'
  if (want.has('export')) add('export', stages.filter((s) => s.kind !== 'upload').map((s) => s.id), {}); // after everything but the upload: it gathers every stage's work
  return stages;
}
function gateFor(kind, params) {
  if (kind === 'trailer') return params && params.engine === 'video' ? 'ask' : 'go'; // shots on the GPU take long
  return DEFAULT_GATE[kind] || 'go';
}
const STAGE_TITLE = {
  plan: '🧠 Plan with the 3 AIs', cast: '🧑‍🎨 The cast (avatars)', faces: '🖼 Faces for the cast', story: '📖 Write the story in Akọwe',
  collection: '📚 Gather the stories into one book', cover: '🎨 The cover', pictures: '🎨 Story pictures', trailer: '🎞 The trailer',
  voice: '🗣 A narrated sample', episode: '📺 A YouTube episode', series: '📺 A YouTube series', shorts: '✂ YouTube Shorts',
  card: '🃏 Character cards', upload: '📤 Upload to YouTube', export: '📦 Export everything',
};
const TEMPLATES = Object.freeze([
  { id: 'story-book', title: 'Story → book + cover + trailer', about: 'A story written in Akọwe, its cast as avatars, a cover, pictures and a trailer.', outputs: [{ kind: 'avatars' }, { kind: 'book', length: 'short_story' }, { kind: 'cover' }, { kind: 'pictures', count: 4 }, { kind: 'trailer' }, { kind: 'export' }] },
  { id: 'idea-series', title: 'Idea → YouTube series', about: 'A host avatar, a 3-part series made to ✔ Review, Shorts cut from it, then the upload (asks you first).', outputs: [{ kind: 'avatars' }, { kind: 'series', parts: 3 }, { kind: 'shorts', count: 2 }, { kind: 'upload' }] },
  { id: 'book-channel', title: 'Book → YouTube channel', about: 'One of your Akọwe books (pick it in the plan) read chapter by chapter as a series, with Shorts and the upload (asks you first).', outputs: [{ kind: 'book', pick: true }, { kind: 'series', parts: 3, from: 'book' }, { kind: 'shorts', count: 2 }, { kind: 'upload' }] },
  { id: 'character-stories', title: 'Character → short stories + cards', about: 'A character as an avatar, a trading card, three short stories starring them and the collection that gathers them.', outputs: [{ kind: 'avatars' }, { kind: 'cards' }, { kind: 'stories', count: 3 }, { kind: 'cover' }, { kind: 'export' }] },
  { id: 'collection', title: 'Short story collection', about: 'Gather your short stories from Akọwe into one book (pick them in the plan), with a cover.', outputs: [{ kind: 'collection' }, { kind: 'cover' }, { kind: 'export' }] },
  { id: 'one-video', title: 'One video', about: 'Idea → one YouTube episode made to ✔ Review → the upload (asks you first).', outputs: [{ kind: 'episode' }, { kind: 'upload' }] },
]);
function findTemplate(id) { return TEMPLATES.find((t) => t.id === id) || null; }
function templateView(t) { return { id: t.id, title: t.title, about: t.about, outputs: t.outputs.map((o) => Object.assign({}, o)), stages: planToStages({ cast: [], outputs: t.outputs }) }; }

// ================================================================== hand-offs: inputs and workshop refs
function inputsOf(stage, project, kindsWanted) {
  const assets = (project && Array.isArray(project.assets)) ? project.assets : [];
  const want = kindsWanted ? (Array.isArray(kindsWanted) ? kindsWanted : [kindsWanted]) : null;
  const ok = (a) => !want || want.includes(a.kind);
  const picked = stage && stage.params && Array.isArray(stage.params.inputs) ? stage.params.inputs.map(String) : null;
  if (picked && picked.length) return assets.filter((a) => picked.includes(a.id) && ok(a));
  const needs = new Set((stage && Array.isArray(stage.needs)) ? stage.needs : []);
  const fromNeeds = assets.filter((a) => needs.has(a.stage_id) && ok(a));
  if (fromNeeds.length || !want) return fromNeeds;
  return assets.filter((a) => ok(a) && (!stage || a.stage_id !== stage.id));
}
function workshopRef(asset) {
  if (!isObj(asset)) return null;
  const r = isObj(asset.ref) ? asset.ref : {};
  const tab = r.tab || WORKSHOP_TAB[asset.kind] || 'main';
  const out = { tab, label: clip(asset.label || asset.kind, 120) };
  if (r.id) out.id = String(r.id);
  for (const k of ['chapter', 'episode', 'view']) if (r[k] != null) out[k] = r[k];
  if (asset.path) out.path = asset.path;
  if (tab === 'akowe' && r.id) out.hash = `#/projects/${encodeURIComponent(r.id)}`;
  return out;
}

// ================================================================== the kinds
function createKinds(deps = {}) {
  const log = (tag, d) => { try { if (typeof deps.log === 'function') deps.log(tag, d); } catch (_) {} };
  const L = (d) => log('st-kinds', d);
  const get = (h) => { try { return (typeof h === 'function' ? h() : h) || null; } catch (_) { return null; } };
  const sleep = deps.sleep || ((ms, signal) => new Promise((res) => {
    const t = setTimeout(res, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true });
  }));
  const POLL = Number(deps.pollMs) || 15000;
  const MAX_WAIT = Number(deps.maxWaitMs) || 48 * 3600000;

  // ---------------- the parts
  function part(name, what) {
    const p = get(deps[name]);
    if (!p) NOT_SET_UP(what);
    return p;
  }
  const checkStop = (ctx) => { if (ctx && ctx.signal && ctx.signal.aborted) fail('CANCELLED', 'Stopped.', { cancelled: true }); };
  const progress = (ctx, f, words) => { try { if (ctx && typeof ctx.progress === 'function') ctx.progress(Math.max(0, Math.min(1, f)), words); } catch (_) {} };
  const remember = (ctx, patch) => { try { if (ctx && typeof ctx.remember === 'function') ctx.remember(patch); } catch (_) {} if (ctx) ctx.memo = Object.assign({}, ctx.memo || {}, patch); };
  const memoOf = (stage, ctx) => Object.assign({}, (stage && stage.memo) || {}, (ctx && ctx.memo) || {});
  /** an av:* / yt:* handler: result, or a StageError with the part's own plain message */
  async function call(which, channel, payload, failCode) {
    const p = part(which, which === 'av' ? '🧑‍🎨 Avatars' : '📺 YouTube');
    if (typeof p.call !== 'function') NOT_SET_UP(which === 'av' ? '🧑‍🎨 Avatars' : '📺 YouTube');
    let r;
    try { r = await p.call(channel, payload || {}); } catch (e) { r = { ok: false, error: (e && e.code) || 'ERROR', message: 'Something went wrong on my side.' }; }
    if (!r || r.ok === false) {
      const code = String((r && (r.error || r.code)) || failCode || 'FAILED').slice(0, 40);
      L({ step: 'call', channel, outcome: code });
      fail(code, (r && r.message) || `${channel} did not work (${code}).`, { result: r ? { error: r.error, books: r.books, channels: r.channels } : null });
    }
    return r;
  }
  // ---------------- Akọwe
  const akErr = (r) => { const j = r && r.json; const e = j && Array.isArray(j.errors) && j.errors[0]; return clip((e && (e.message || e.code)) || (j && j.message) || '', 300); };
  async function akowe(method, p, body, ms) {
    if (typeof deps.akoweApi !== 'function') NOT_SET_UP('📖 Akọwe');
    let r; try { r = await deps.akoweApi(method, p, body, ms || 20000); } catch (_) { r = { status: 0, error: 'ERROR' }; }
    if (!r || !r.status) fail('AKOWE_DOWN', 'Akọwe is not running — start it in the 📖 Akọwe tab, then press 🔁 Retry.', { retry: true });
    return r;
  }
  const B = (pid) => `/api/projects/${encodeURIComponent(pid)}/branches/main`;
  async function bookInfo(pid) {
    const r = await akowe('GET', `/api/projects/${encodeURIComponent(pid)}`);
    if (r.status === 404) fail('NO_BOOK', 'That book is not in Akọwe any more. Pick another book in the plan and press 🔁 Retry.');
    if (r.status >= 300) fail('AKOWE_FAILED', `Akọwe could not read the book (${akErr(r) || `HTTP ${r.status}`}).`, { retry: true });
    const j = r.json || {};
    return { pid, title: clip((j.profile && j.profile.title) || j.title || j.name || 'Untitled book', 150), length: (j.profile && j.profile.length) || '', genre: (j.profile && j.profile.genre) || '' };
  }
  async function chaptersOf(pid) {
    const r = await akowe('GET', `${B(pid)}/chapters`);
    if (r.status >= 300) return [];
    return ((r.json && r.json.chapters) || []).filter((c) => c && Number.isInteger(c.number));
  }
  async function chapterText(pid, n) {
    const r = await akowe('GET', `${B(pid)}/chapters/${n}`, null, 30000);
    return r.status < 300 && r.json ? String(r.json.text || '') : '';
  }
  const bookAsset = (info, extra) => ({ kind: 'book', label: info.title, ref: { tab: 'akowe', id: info.pid }, meta: Object.assign({ project_id: info.pid, length: info.length || undefined }, extra || {}) });
  const chapterAssets = (info, chs) => chs.map((c) => ({ kind: 'chapter', label: `${info.title} — ${clip(c.title || `Chapter ${c.number}`, 80)}`, ref: { tab: 'akowe', id: info.pid, chapter: c.number }, meta: { project_id: info.pid, chapter: c.number, words: c.words || 0 } }));
  const booksIn = (stage, project) => inputsOf(stage, project, 'book').map((a) => (a.meta && a.meta.project_id) || (a.ref && a.ref.id)).filter(Boolean);
  /** the avatars this stage works with (one per avatar; the latest asset wins: after 🖼 faces it carries the lock) */
  const castIn = (stage, project) => {
    const by = new Map();
    for (const a of inputsOf(stage, project, 'character')) {
      const id = (a.ref && a.ref.id) || (a.meta && a.meta.avatar_id);
      if (!id) continue;
      const prev = by.get(id);
      by.set(id, { id, name: a.label || (prev && prev.name), lock: (a.meta && a.meta.lock_id) || (prev && prev.lock) || undefined });
    }
    return [...by.values()];
  };
  const titleOf = (project) => clip((project && project.plan && project.plan.title) || (project && project.title) || 'My project', 150);
  const loglineOf = (project) => clip((project && project.plan && project.plan.logline) || (project && project.idea) || '', 600);
  const dirFor = (ctx, stage) => { const d = path.join((ctx && ctx.dir) || path.join(require('os').tmpdir(), 'autoinjector-studio'), slug(stage.id)); fs.mkdirSync(d, { recursive: true }); return d; };

  /**
   * ⏱ the story step's estimate: a book the user picked takes seconds; a new book takes what Akọwe itself estimated
   * for the run it is writing (remembered from the run while it is followed), else the per-length first guess.
   * While the run works, its time left is Akọwe's own (counted down since it was read) → { seconds, left_s }.
   */
  function storyEstimate(stage) {
    const p = (stage && stage.params) || {};
    if (p.project_id || p.pick) return 10;
    const m = (stage && stage.memo) || {};
    const seconds = typeof m.akowe_est_s === 'number' && m.akowe_est_s > 0 ? m.akowe_est_s : LENGTH_SECONDS[p.length] || LENGTH_SECONDS.short_story;
    if (typeof m.akowe_left_s !== 'number' || !(m.akowe_left_s >= 0)) return seconds;
    const since = typeof m.akowe_left_at === 'number' ? Math.max(0, (Date.now() - m.akowe_left_at) / 1000) : 0;
    return { seconds, left_s: Math.round(Math.max(0, m.akowe_left_s - since)) };
  }
  /**
   * ⏹ Studio stopped (or skipped) the step while it followed an Akọwe run: cancel that run in Akọwe too (the same
   * POST …/cancel as Akọwe's own ✖ Cancel), so the book does not go on writing behind a step that says "stopped".
   * A run Akọwe no longer knows (404) counts as stopped. When Akọwe will not cancel it, a StageError with
   * stopFailed: true says so plainly (st-flow shows it on the step instead of a quiet "stopped").
   */
  async function cancelAkoweRun(runId) {
    let r;
    try { r = typeof deps.akoweApi === 'function' ? await deps.akoweApi('POST', `/api/autobook/${encodeURIComponent(runId)}/cancel`, {}, 15000) : null; } catch (_) { r = null; }
    const status = (r && r.status) || 0;
    if ((status >= 200 && status < 300) || status === 404) { L({ step: 'autobook-cancel', outcome: 'ok', status }); return true; }
    L({ step: 'autobook-cancel', outcome: 'failed', status, severity: 'warn' });
    fail('AKOWE_CANCEL_FAILED', `Stopped here, but Akọwe did not stop its writing run (${status ? (akErr(r) || `HTTP ${status}`) : 'Akọwe did not answer'}) — the book may still be writing.`, {
      stopFailed: true, needsYou: true, retry: true, todo: 'Open the book in 📖 Akọwe and press ✖ Cancel there (or let it finish), then press 🔁 Try again here.',
    });
  }
  /** Akọwe's own numbers for a run (run_clock.py): the estimate, the time left, and step N of M — what its run window,
   *  its top strip and AutoInjector's run strip show, so the Studio says the same. Older Akọwe: the step counts. */
  function runNumbers(run) {
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
    const total = n(run.step_total) || n(run.steps_total) || 0;
    const at = n(run.step_index);
    const pct = n(run.percent);
    const frac = pct != null ? Math.min(1, pct / 100) : total ? Math.min(1, (at != null ? Math.max(0, at - 1) : n(run.steps_done) || 0) / total) : null;
    return { est_s: n(run.total_estimate_s), left_s: n(run.left_s), at, total, frac };
  }
  /** follow an Akọwe ⚡ run to its end → the run's final view (⏹ Stop also cancels the run in Akọwe) */
  async function followRun(runId, ctx, base, span) {
    try { return await followRunLoop(runId, ctx, base, span); } catch (e) {
      if (e && e.code === 'CANCELLED') await cancelAkoweRun(runId); // throws AKOWE_CANCEL_FAILED when Akọwe would not stop
      throw e;
    }
  }
  async function followRunLoop(runId, ctx, base, span) {
    const t0 = Date.now();
    let kept = '';
    for (;;) {
      checkStop(ctx);
      const r = await akowe('GET', `/api/autobook/${encodeURIComponent(runId)}`);
      if (r.status === 404) fail('AKOWE_RUN_GONE', 'Akọwe no longer knows that writing run. Press 🔁 Retry to start writing again.', { retry: true });
      const run = r.json || {};
      const nums = runNumbers(run);
      const stepWords = nums.at && nums.total ? `step ${nums.at} of ${nums.total}` : '';
      const said = clip(run.state_words || run.step_label || run.phase || '', 100);
      if (nums.frac != null) progress(ctx, base + span * nums.frac, [stepWords, said].filter(Boolean).join(' · '));
      // Akọwe's own estimate for this run → the Studio's "about … left" (st-flow estimate uses akowe_left_s)
      const patch = {};
      if (run.project_id) patch.project_id = run.project_id;
      if (nums.est_s != null) patch.akowe_est_s = Math.round(nums.est_s);
      if (nums.left_s != null) { patch.akowe_left_s = Math.round(nums.left_s); patch.akowe_left_at = Date.now(); }
      const sig = `${patch.project_id || ''}|${patch.akowe_est_s || ''}|${patch.akowe_left_s != null ? Math.round(patch.akowe_left_s / 60) : ''}`;
      if (sig !== kept) { kept = sig; remember(ctx, patch); }
      const st = String(run.state || '');
      if (st === 'done') return run;
      if (st === 'cancelled' || st === 'replaced') fail('AKOWE_CANCELLED', 'The writing run in Akọwe was cancelled. Press 🔁 Retry to start it again, or ⏭ Skip.', { retry: true });
      if (['needs_decision', 'problem', 'paused', 'interrupted'].includes(st)) {
        fail('AKOWE_NEEDS_YOU', `Akọwe needs you: ${clip(run.state_words || 'the writing run stopped', 200)} Open the book in 📖 Akọwe, then press 🔁 Retry here to carry on.`, { needsYou: true, retry: true, akowe_state: st });
      }
      if (Date.now() - t0 > MAX_WAIT) fail('AKOWE_TOO_LONG', 'The book is taking much longer than expected. Look at it in 📖 Akọwe, then press 🔁 Retry.', { retry: true });
      await sleep(POLL, ctx && ctx.signal);
    }
  }

  // ---------------- 🎨 Images
  async function picture(body, ctx) {
    const sd = part('sd', '🎨 Images (Stable Diffusion / ComfyUI)');
    if (typeof sd.requestFrom !== 'function') NOT_SET_UP('🎨 Images');
    checkStop(ctx);
    let r; try { r = await sd.requestFrom(body, 'studio'); } catch (e) { r = { ok: false, error: 'ERROR', message: String((e && e.message) || e).slice(0, 200) }; }
    if (!r || !r.ok) {
      const code = String((r && (r.code || r.error)) || 'SD_FAILED');
      fail(code, (r && r.message) || 'The picture could not be made.', { retry: true });
    }
    const p = (r.paths && r.paths[0]) || (r.images && r.images[0] && r.images[0].path);
    if (!p) fail('NO_IMAGE', 'The picture was made but its file was not found. Press 🔁 Retry.', { retry: true });
    return { path: p, seed: r.seed };
  }
  const lockOf = (cast) => (cast.find((c) => c.lock) || {}).lock || undefined;

  // ---------------- 📺 YouTube: the project's channel (made from the plan once, then reused)
  async function channelFor(stage, project, ctx) {
    const memo = memoOf(stage, ctx);
    const want = (stage.params && stage.params.channel_id) || memo.channel_id || (project.plan && project.plan.channel_id) || ((project.assets || []).find((a) => a.meta && a.meta.channel_id) || { meta: {} }).meta.channel_id;
    if (want) {
      const r = await call('yt', 'yt:channels', {});
      if ((r.channels || []).some((c) => c.id === want)) return want;
    }
    const pc = (project.plan && project.plan.channel) || {};
    const fmt = stage.params && stage.params.format === 'shorts' ? 'shorts' : pc.format === 'shorts' ? 'shorts' : 'long';
    const r = await call('yt', 'yt:channel-save', { channel: { name: clip(pc.name || titleOf(project), 100), niche: clip(pc.niche || loglineOf(project), 300), tone: clip(project.plan && project.plan.tone, 200), format: fmt } });
    const id = r.channel && r.channel.id;
    if (!id) fail('NO_CHANNEL', 'The YouTube channel for this project could not be made. Make one in 📺 YouTube → Channels and press 🔁 Retry.');
    remember(ctx, { channel_id: id });
    L({ step: 'channel', kind: stage.kind, created: true });
    // the cast's first avatar hosts the channel (av-use: fills only what the channel doesn't have)
    const host = castIn(stage, project)[0];
    if (host && host.id && stage.params.host !== false) {
      try { await call('av', 'av:use-youtube', { id: host.id, channel_id: id }); } catch (e) { L({ step: 'host', outcome: e.code || 'ERROR' }); }
    }
    return id;
  }
  async function episodeView(id) {
    const r = await call('yt', 'yt:episodes', { id });
    return r.episode || null;
  }
  function episodeAssets(ep, channelId, extra) {
    if (!ep) return [];
    const f = ep.files || {};
    const out = [{ kind: 'video', label: clip(ep.title || ep.topic || 'Episode', 120), path: f.video || undefined, ref: { tab: 'youtube', id: ep.id, episode: ep.id }, meta: Object.assign({ episode_id: ep.id, channel_id: channelId || ep.channel_id, state: ep.state }, extra || {}) }];
    if (f.thumbnail) out.push({ kind: 'thumbnail', label: `${clip(ep.title || 'Episode', 100)} — thumbnail`, path: f.thumbnail, ref: { tab: 'youtube', id: ep.id, episode: ep.id }, meta: { episode_id: ep.id } });
    return out;
  }
  async function madeEpisode(r, channelId, extra) {
    if (!r || r.ok === false) fail(String((r && r.error) || 'EPISODE_FAILED'), (r && r.message) || 'The episode could not be made. Look at it in 📺 YouTube → Episodes.', { retry: true });
    let ep = r.episode;
    if (ep && ep.id && !ep.files) ep = await episodeView(ep.id);
    if (ep && ['failed', 'dropped'].includes(ep.state)) fail('EPISODE_FAILED', `The episode stopped: ${clip(((ep.errors || []).slice(-1)[0] || {}).message || 'see 📺 YouTube → Episodes', 200)}. Fix it there or press 🔁 Retry.`, { retry: true });
    return episodeAssets(ep, channelId, extra);
  }

  // ================================================================ the kinds themselves
  const K = {};
  const def = (kind, o) => { K[kind] = Object.assign({ kind, title: STAGE_TITLE[kind], gate: DEFAULT_GATE[kind] || 'go', gpu: false, public: false, defaultGate: (params) => gateFor(kind, params) }, o); };

  def('plan', {
    icon: '🧠', inputs: [], outputs: [],
    async run(stage, project, ctx) {
      const r = await planProject(project.idea || '', { ask: deps.ask, available: deps.available, log, signal: ctx && ctx.signal, template: stage.params.template || project.template, ais: stage.params.ais, onProgress: (x) => progress(ctx, x.step === 'voting' ? 0.6 : x.step === 'done' ? 1 : 0.2, x.step) });
      if (!r.ok) fail(r.error, r.message, { retry: true });
      return { outputs: [], plan: r.plan, stages: planToStages(r.plan), method: r.method, winner: r.winner, pitches: r.pitches, votes: r.votes, notes: r.message };
    },
    estimate: () => 300,
  });

  def('cast', {
    icon: '🧑‍🎨', inputs: [], outputs: ['character'],
    async run(stage, project, ctx) {
      let cast = (project.plan && Array.isArray(project.plan.cast)) ? project.plan.cast.filter((c) => c && (c.name || c.avatar_id)) : [];
      if (!cast.length) cast = [{ name: '', about: project.idea || '' }]; // the idea itself becomes the one character
      const memo = memoOf(stage, ctx);
      const made = Object.assign({}, memo.avatars || {}); // name → avatar id (a retry reuses the ones made)
      const outputs = [];
      for (let i = 0; i < cast.length; i++) {
        checkStop(ctx);
        const c = cast[i];
        const key = c.avatar_id || c.name || `#${i + 1}`;
        let id = c.avatar_id || made[key];
        let a = null;
        if (id) { try { a = (await call('av', 'av:get', { id })).avatar; } catch (e) { if (c.avatar_id) throw e; id = null; } }
        if (!a) {
          progress(ctx, i / cast.length, `planning ${i + 1} of ${cast.length}`);
          const text = [c.name && `Name: ${c.name}`, c.role && `Role: ${c.role}`, c.look && `Look: ${c.look}`, c.about, `From the project: ${loglineOf(project)}`].filter(Boolean).join('\n');
          const r = await call('av', 'av:plan', { text, name: c.name || undefined, mode: 'vote', wait: true });
          a = r.avatar || (r.id ? (await call('av', 'av:get', { id: r.id })).avatar : null);
          if (!a) fail('NO_AVATAR', 'The avatar was planned but could not be read back. Look in 🧑‍🎨 Avatars and press 🔁 Retry.', { retry: true });
          made[key] = a.id; remember(ctx, { avatars: made });
        }
        outputs.push({ kind: 'character', label: clip(a.name || c.name || 'Character', 80), ref: { tab: 'avatars', id: a.id }, path: (a.look && (a.look.refs || []).find((x) => x.main) || {}).path || undefined, meta: { avatar_id: a.id, role: c.role || undefined, lock_id: (a.look && a.look.lock_id) || undefined } });
      }
      progress(ctx, 1);
      L({ step: 'cast', avatars: outputs.length, reused: cast.filter((c) => c.avatar_id).length });
      return { outputs, notes: `${outputs.length} avatar${outputs.length === 1 ? '' : 's'} ready in 🧑‍🎨 Avatars.` };
    },
    estimate: (stage, project) => 240 * Math.max(1, ((project && project.plan && project.plan.cast) || []).length),
  });

  def('faces', {
    icon: '🖼', inputs: ['character'], outputs: ['picture', 'character'], gpu: true,
    async run(stage, project, ctx) {
      const cast = castIn(stage, project);
      if (!cast.length) fail('NO_CAST', 'There is no avatar to make faces for — run the cast stage first (or link an avatar in the plan).');
      const outputs = [];
      for (let i = 0; i < cast.length; i++) {
        checkStop(ctx);
        progress(ctx, i / cast.length, `faces ${i + 1} of ${cast.length}`);
        let a = (await call('av', 'av:get', { id: cast[i].id })).avatar;
        const refs0 = (a.look && a.look.refs) || [];
        if (refs0.length < 1 || stage.params.fresh) {
          const r = await call('av', 'av:refs-make', { id: a.id, count: clampInt(stage.params.count, 1, 12, 4), wait: true });
          a = r.avatar || (await call('av', 'av:get', { id: a.id })).avatar;
        }
        const refs = (a.look && a.look.refs) || [];
        if (!refs.length) fail('NO_PICTURE', 'No face picture came back. Check 🎨 Images is connected and press 🔁 Retry.', { retry: true });
        if (!refs.some((x) => x.main)) { // the first one anchors the look (the user can change it in 🧑‍🎨 Avatars)
          const s = await call('av', 'av:ref-set', { id: a.id, path: refs[0].path, main: true });
          a = s.avatar || a;
        }
        const ref = ((a.look && a.look.refs) || refs).find((x) => x.main) || refs[0];
        outputs.push({ kind: 'picture', label: `${clip(a.name, 80)} — face`, path: ref.path, ref: { tab: 'avatars', id: a.id, view: ref.view || 'front' }, meta: { avatar_id: a.id, face: true } });
        // the character again, now with its face and lock (later stages read the lock from here)
        outputs.push({ kind: 'character', label: clip(a.name, 80), path: ref.path, ref: { tab: 'avatars', id: a.id }, meta: { avatar_id: a.id, lock_id: (a.look && a.look.lock_id) || undefined } });
      }
      progress(ctx, 1);
      return { outputs, notes: `Faces ready for ${cast.length} avatar${cast.length === 1 ? '' : 's'} (change the main face in 🧑‍🎨 Avatars any time).` };
    },
    estimate: (stage, project) => 120 * Math.max(1, ((project && project.plan && project.plan.cast) || []).length || 1),
  });

  def('story', {
    icon: '📖', inputs: ['character'], outputs: ['book', 'chapter'],
    async run(stage, project, ctx) {
      const memo = memoOf(stage, ctx);
      // 1. a book the user picked: taken as it is (nothing is written into it)
      if (stage.params.project_id) {
        const info = await bookInfo(String(stage.params.project_id));
        const chs = await chaptersOf(info.pid);
        return { outputs: [bookAsset(info, { chapters: chs.length, own: true })].concat(chapterAssets(info, chs)), notes: `Using your book “${info.title}” (${chs.length} chapter${chs.length === 1 ? '' : 's'}).` };
      }
      if (stage.params.pick) { // "one of my books" but none chosen yet: the user picks (nothing is written)
        const r = await akowe('GET', '/api/projects');
        const books = (Array.isArray(r.json) ? r.json : []).filter((b) => b && b.project_id && !b.test_book).map((b) => ({ pid: b.project_id, title: clip((b.profile && b.profile.title) || b.title || b.name || 'Untitled book', 150) }));
        fail('NEED_BOOK', books.length ? 'Which of your books? Choose it for this stage (📖 Your book) and press 🔁 Retry.' : 'There are no books in Akọwe yet — write or bring one in first.', { needsYou: true, books });
      }
      const length = LENGTHS.includes(stage.params.length) ? stage.params.length : 'short_story';
      let pid = memo.project_id || null;
      let runId = memo.run_id || null;
      // 2. the new book (once: a retry carries on with it)
      if (!pid) {
        const n = stage.params.number && stage.params.of ? ` (${stage.params.number} of ${stage.params.of})` : '';
        const title = clip(stage.params.title || `${titleOf(project)}${n}`, 200);
        const idea = clip([loglineOf(project), stage.params.idea, stage.params.number ? `This is story ${stage.params.number} of ${stage.params.of} starring the same cast: a different situation from the others.` : ''].filter(Boolean).join(' '), 3800) || 'An original story.';
        const prof = { title, idea, length };
        if (project.plan && project.plan.genre) prof.genre = clip(project.plan.genre, 120);
        if (project.plan && project.plan.tone) prof.tone = clip(project.plan.tone, 200);
        const r = await akowe('POST', '/api/projects', { name: title, profile: prof });
        pid = r.json && (r.json.project_id || r.json.id);
        if (r.status >= 300 || !pid) fail('AKOWE_FAILED', `Akọwe would not make the book (${akErr(r) || `HTTP ${r.status}`}).`, { retry: true });
        remember(ctx, { project_id: pid });
        L({ step: 'book', length, created: true });
        // the cast into the book (av-use toBook: fills only empty fields of this new book)
        for (const c of castIn(stage, project)) {
          try { await call('av', 'av:use-book', { id: c.id, pid }); } catch (e) { L({ step: 'cast-in-book', outcome: e.code || 'ERROR' }); }
        }
      }
      progress(ctx, 0.05, 'writing');
      // 3. ⚡ Make a book for me on it (running this stage is the user's consent for this one run)
      if (runId) {
        const r = await akowe('GET', `/api/autobook/${encodeURIComponent(runId)}`);
        const st = r.status < 300 && r.json ? String(r.json.state || '') : '';
        if (['needs_decision', 'problem', 'paused', 'interrupted'].includes(st)) { // 🔁 Retry after the user looked: carry on
          const rr = await akowe('POST', `/api/autobook/${encodeURIComponent(runId)}/resume`, {}, 30000);
          if (rr.status >= 300) fail('AKOWE_NEEDS_YOU', `Akọwe could not carry on (${akErr(rr) || `HTTP ${rr.status}`}). Open the book in 📖 Akọwe and press ▶ Resume there, then 🔁 Retry here.`, { needsYou: true, retry: true });
        } else if (!st || st === 'cancelled' || st === 'replaced') runId = null;
      }
      if (!runId) {
        const t0 = Date.now();
        for (;;) { // another book being written → wait for it (Akọwe writes one book at a time)
          checkStop(ctx);
          const r = await akowe('POST', '/api/autobook', { author_confirms: true, continue_project: pid, length }, 30000);
          if (r.status >= 200 && r.status < 300) { runId = r.json && (r.json.id || r.json.run_id); break; }
          if (r.status !== 409) fail('AKOWE_FAILED', `Akọwe did not start writing (${akErr(r) || `HTTP ${r.status}`}).`, { retry: true });
          if (Date.now() - t0 > MAX_WAIT) fail('AKOWE_BUSY', 'Akọwe has been busy with another book for a long time. Press 🔁 Retry later.', { retry: true });
          progress(ctx, 0.05, 'waiting for Akọwe to finish another book');
          await sleep(POLL, ctx && ctx.signal);
        }
        if (!runId) fail('AKOWE_FAILED', 'Akọwe started writing but did not say which run. Look in 📖 Akọwe and press 🔁 Retry.', { retry: true });
        remember(ctx, { run_id: runId, akowe_left_s: null, akowe_left_at: null }); // a new run: the old run's time left no longer counts
        L({ step: 'autobook', started: true });
      }
      await followRun(runId, ctx, 0.05, 0.9);
      const info = await bookInfo(pid);
      const chs = await chaptersOf(pid);
      progress(ctx, 1);
      L({ step: 'story-done', chapters: chs.length });
      return { outputs: [bookAsset(info, { chapters: chs.length, words: chs.reduce((n, c) => n + (c.words || 0), 0) })].concat(chapterAssets(info, chs)), notes: `“${info.title}” is written in 📖 Akọwe (${chs.length} chapter${chs.length === 1 ? '' : 's'}).` };
    },
    estimate: storyEstimate,
  });

  def('collection', {
    icon: '📚', inputs: ['book'], outputs: ['book', 'chapter'],
    async run(stage, project, ctx) {
      const memo = memoOf(stage, ctx);
      if (memo.project_id) { // made already (a retry after a restart): read it back
        const info = await bookInfo(memo.project_id); const chs = await chaptersOf(info.pid);
        return { outputs: [bookAsset(info, { collection: true, stories: chs.length })].concat(chapterAssets(info, chs)), notes: `The collection “${info.title}” is in 📖 Akọwe.` };
      }
      let pids = Array.isArray(stage.params.project_ids) && stage.params.project_ids.length ? stage.params.project_ids.map(String) : booksIn(stage, project);
      if (!pids.length) { // none chosen: every short story in Akọwe
        const r = await akowe('GET', '/api/projects');
        const list = Array.isArray(r.json) ? r.json : [];
        pids = list.filter((b) => b && b.project_id && !b.test_book && b.profile && b.profile.length === 'short_story').map((b) => b.project_id);
      }
      pids = [...new Set(pids)];
      if (pids.length < 2) fail('NEED_STORIES', pids.length ? 'A collection needs at least two short stories. Pick more in the plan and press 🔁 Retry.' : 'There are no short stories to gather. Pick them in the plan (or write some first) and press 🔁 Retry.');
      const parts = [];
      for (let i = 0; i < pids.length; i++) {
        checkStop(ctx);
        progress(ctx, 0.6 * i / pids.length, `reading story ${i + 1} of ${pids.length}`);
        const info = await bookInfo(pids[i]);
        const chs = await chaptersOf(info.pid);
        const texts = [];
        for (const c of chs) {
          // a story's own headings are not new chapters: each story is ONE chapter of the collection
          const t = (await chapterText(info.pid, c.number)).replace(/^\s{0,3}#{1,6}\s+/gm, '').trim();
          if (t) texts.push(t);
        }
        if (!texts.length) { L({ step: 'collection', skipped: 'no-text' }); continue; }
        parts.push(`# ${info.title.replace(/[\r\n#]+/g, ' ')}\n\n${texts.join('\n\n* * *\n\n')}`);
      }
      if (parts.length < 2) fail('NEED_STORIES', 'Fewer than two of the stories have written text. Finish them in 📖 Akọwe and press 🔁 Retry.');
      const title = clip(stage.params.title || titleOf(project), 200);
      const read = await akowe('POST', '/api/import/read', { text: parts.join('\n\n'), name: `${title}.md` }, 120000);
      const draft = read.json && (read.json.draft_id || read.json.id);
      if (read.status >= 300 || !draft) fail(read.json && read.json.errors && read.json.errors[0] && read.json.errors[0].code === 'IMPORT_TOO_LARGE' ? 'TOO_LARGE' : 'AKOWE_FAILED', `Akọwe could not read the stories in (${akErr(read) || `HTTP ${read.status}`}).`, { retry: true });
      progress(ctx, 0.75, 'making the book');
      const body = { author_confirms: true, title };
      if (project.plan && project.plan.genre) body.genre = clip(project.plan.genre, 120);
      const made = await akowe('POST', `/api/import/${encodeURIComponent(draft)}/create`, body, 120000);
      const pid = made.json && made.json.project_id;
      if (made.status >= 300 || !pid) fail('AKOWE_FAILED', `Akọwe could not make the collection (${akErr(made) || `HTTP ${made.status}`}).`, { retry: true });
      remember(ctx, { project_id: pid });
      L({ step: 'collection', stories: parts.length });
      progress(ctx, 1);
      const info = { pid, title: clip(made.json.title || title, 150), length: '' };
      return { outputs: [bookAsset(info, { collection: true, stories: parts.length })], notes: `📚 “${info.title}” gathers ${parts.length} stories into one book in 📖 Akọwe (the stories themselves are untouched).` };
    },
    estimate: (stage) => 120 + 30 * Math.max(2, ((stage && stage.params && stage.params.project_ids) || []).length || 3),
  });

  def('cover', {
    icon: '🎨', inputs: ['book', 'character'], outputs: ['cover'], gpu: true,
    async run(stage, project, ctx) {
      const books = inputsOf(stage, project, 'book');
      const title = clip((books[0] && books[0].label) || titleOf(project), 150);
      const cast = castIn(stage, project);
      const prompt = clip(stage.params.prompt || [`Book cover art for "${title}"`, project.plan && project.plan.genre, loglineOf(project), 'striking, professional, no text, no letters'].filter(Boolean).join(', '), 1500);
      progress(ctx, 0.1, 'painting');
      const made = await picture({ prompt, purpose: 'cover', count: 1, characterLock: lockOf(cast) }, ctx);
      progress(ctx, 1);
      const book = books[0];
      return { outputs: [{ kind: 'cover', label: `${title} — cover`, path: made.path, ref: { tab: 'images', id: book && book.meta ? book.meta.project_id : undefined }, meta: { project_id: book && book.meta ? book.meta.project_id : undefined, seed: made.seed } }], notes: 'Cover art made (🎨 Images). Put it on the book in 📖 Akọwe → Cover.' };
    },
    estimate: () => 60,
  });

  def('pictures', {
    icon: '🎨', inputs: ['book', 'chapter', 'character'], outputs: ['picture'], gpu: true,
    async run(stage, project, ctx) {
      const count = clampInt(stage.params.count, 1, 12, 3);
      const cast = castIn(stage, project);
      const chapters = inputsOf(stage, project, 'chapter');
      let prompts = Array.isArray(stage.params.prompts) ? stage.params.prompts.map((p) => clip(p, 800)).filter(Boolean) : [];
      if (prompts.length < count && typeof deps.ask === 'function') { // one AI writes the picture prompts
        const who = ['claude', 'chatgpt', 'gemini', 'local'].find((w) => { try { return deps.available ? deps.available(w) : PANES.includes(w); } catch (_) { return false; } });
        if (who) {
          const ask = [
            `Write ${count - prompts.length} picture prompts for illustrations of this story (for an image AI: what is seen, the place, the light, the mood; no text in the picture; never a real, famous person).`,
            `The story: ${titleOf(project)} — ${loglineOf(project)}`,
            cast.length ? `The characters: ${cast.map((c) => c.name).join(', ')}.` : '',
            chapters.length ? `Chapters: ${chapters.slice(0, 20).map((c) => c.label).join('; ')}` : '',
            'Answer with JSON only: {"prompts": ["…", "…"]}',
          ].filter(Boolean).join('\n\n');
          let r; try { r = await deps.ask(who, ask, ctx && ctx.signal); } catch (_) { r = null; }
          const j = r && r.ok ? pipelineLib.parseJson(r.text) : null;
          const more = j && Array.isArray(j.prompts) ? j.prompts.map((p) => clip(typeof p === 'string' ? p : isObj(p) ? p.prompt : '', 800)).filter(Boolean) : [];
          L({ step: 'prompts', who, outcome: more.length ? 'answered' : 'BAD_ANSWER', count: more.length });
          prompts = prompts.concat(more);
        }
      }
      for (let i = prompts.length; i < count; i++) prompts.push(clip(`${titleOf(project)}: ${loglineOf(project)}, scene ${i + 1}, cinematic illustration, no text`, 800));
      const memo = memoOf(stage, ctx);
      const done = Array.isArray(memo.pictures) ? memo.pictures.filter((p) => isFile(p.path)) : [];
      const outputs = done.map((p, i) => ({ kind: 'picture', label: `${titleOf(project)} — picture ${i + 1}`, path: p.path, ref: { tab: 'images' }, meta: { seed: p.seed } }));
      for (let i = done.length; i < count; i++) {
        checkStop(ctx);
        progress(ctx, i / count, `picture ${i + 1} of ${count}`);
        const made = await picture({ prompt: prompts[i], purpose: 'scene', count: 1, characterLock: lockOf(cast) }, ctx);
        done.push({ path: made.path, seed: made.seed }); remember(ctx, { pictures: done });
        outputs.push({ kind: 'picture', label: `${titleOf(project)} — picture ${i + 1}`, path: made.path, ref: { tab: 'images' }, meta: { seed: made.seed } });
      }
      progress(ctx, 1);
      L({ step: 'pictures', count: outputs.length });
      return { outputs, notes: `${outputs.length} picture${outputs.length === 1 ? '' : 's'} made (🎨 Images).` };
    },
    estimate: (stage) => 45 * clampInt(stage && stage.params && stage.params.count, 1, 12, 3),
  });

  def('trailer', {
    icon: '🎞', inputs: ['picture', 'cover', 'book'], outputs: ['video'],
    async run(stage, project, ctx) {
      const maker = part('trailer', '🎬 Video → 🎞 Trailer');
      if (typeof maker.make !== 'function') NOT_SET_UP('🎬 Video → 🎞 Trailer');
      const title = clip((inputsOf(stage, project, 'book')[0] || {}).label || titleOf(project), 110);
      const pics = inputsOf(stage, project, 'picture').filter((a) => !(a.meta && a.meta.face) && isFile(a.path)).slice(0, 10);
      const cover = inputsOf(stage, project, 'cover').find((a) => isFile(a.path));
      const items = [{ type: 'card', text: title, subtitle: clip(loglineOf(project), 150), seconds: 3 }];
      const motions = ['zoom-in', 'pan-left', 'zoom-out', 'pan-right'];
      if (stage.params.engine === 'video') {
        const shots = (pics.length ? pics : [null, null, null]).slice(0, 6);
        shots.forEach((p, i) => items.push(p ? { type: 'shot', image: p.path, seconds: 4 } : { type: 'shot', prompt: clip(`${title}: ${loglineOf(project)}, shot ${i + 1}, cinematic`, 600), seconds: 4 }));
      } else {
        if (!pics.length && !cover) fail('NO_PICTURES', 'The trailer needs pictures — run the pictures stage first (or set this trailer to make video shots).');
        pics.forEach((p, i) => items.push({ type: 'still', image: p.path, seconds: 3, motion: motions[i % motions.length] }));
      }
      if (cover) items.push({ type: 'still', image: cover.path, seconds: 3, motion: 'zoom-in' });
      items.push({ type: 'card', text: title, subtitle: clip(stage.params.ending || 'Coming soon', 150), seconds: 3 });
      progress(ctx, 0.05, 'making the trailer');
      checkStop(ctx);
      // ⏹ Stop while the trailer is being made stops it in 🎬 Video too (its own ⏹ cancel), not only on Studio's side
      const signal = ctx && ctx.signal;
      const onStop = () => { try { if (typeof maker.cancel === 'function') Promise.resolve(maker.cancel()).then((c) => L({ step: 'trailer-cancel', outcome: c && c.ok === false ? 'failed' : 'ok' }), () => L({ step: 'trailer-cancel', outcome: 'failed', severity: 'warn' })); } catch (_) { L({ step: 'trailer-cancel', outcome: 'failed', severity: 'warn' }); } };
      if (signal) signal.addEventListener('abort', onStop, { once: true });
      let r;
      try { r = await maker.make({ book: title, title, items: items.slice(0, 24), mp4: true, wait: true, from: 'studio' }); } catch (e) { r = { ok: false, error: 'ERROR', message: String((e && e.message) || e).slice(0, 200) }; } finally { if (signal) signal.removeEventListener('abort', onStop); }
      checkStop(ctx);
      if (!r || !r.ok) fail(String((r && (r.error || r.code)) || 'TRAILER_FAILED'), `${(r && r.message) || 'The trailer could not be made.'}${r && r.fix ? ` ${r.fix}` : ''}`, { retry: true });
      progress(ctx, 1);
      L({ step: 'trailer', items: items.length, mp4: !!r.mp4 });
      return { outputs: [{ kind: 'video', label: `${title} — trailer`, path: r.mp4 || r.path, ref: { tab: 'video' }, meta: { trailer: true, webm: r.path, seconds: r.seconds } }], notes: `🎞 Trailer made (${Math.round(Number(r.seconds) || 0)} s)${r.mp4 ? '' : ' as .webm (no ffmpeg for an .mp4 copy)'}.` };
    },
    estimate: (stage) => (stage && stage.params && stage.params.engine === 'video' ? 1200 : 120),
  });

  def('voice', {
    icon: '🗣', inputs: ['chapter', 'book', 'script', 'character'], outputs: ['audio'],
    async run(stage, project, ctx) {
      const voice = part('voice', '🗣 The voice (piper / Kokoro)');
      let text = clip(stage.params.text, 4000);
      if (!text) {
        const ch = inputsOf(stage, project, 'chapter')[0];
        const book = inputsOf(stage, project, 'book')[0];
        const pid = (ch && ch.meta && ch.meta.project_id) || (book && book.meta && book.meta.project_id);
        if (pid) {
          let n = ch && ch.meta ? ch.meta.chapter : null;
          if (!n) { const chs = await chaptersOf(pid); n = chs.length ? chs[0].number : null; }
          if (n) text = (await chapterText(pid, n)).replace(/^\s{0,3}#{1,6}\s+.*$/gm, '').replace(/\s+/g, ' ').trim().slice(0, clampInt(stage.params.max_chars, 200, 20000, 3000));
        }
      }
      if (!text) text = clip(`${titleOf(project)}. ${loglineOf(project)}`, 1000);
      if (!text.replace(/[\s.]/g, '')) fail('NO_TEXT', 'There is nothing to read aloud yet — write the story first.');
      const makeVoice = deps.makeVoice || require('./yt-media').makeVoice;
      const out = path.join(dirFor(ctx, stage), `narration-${Date.now().toString(36)}.wav`);
      progress(ctx, 0.1, 'reading aloud');
      let r;
      try { r = await makeVoice({ narration: text }, { out, voice: stage.params.voice || undefined, signal: ctx && ctx.signal }, { voice, ffmpegPath: typeof deps.ffmpegPath === 'function' ? deps.ffmpegPath() : deps.ffmpegPath, log: (d) => log('st-voice', d) }); } catch (e) { fail(String((e && e.code) || 'VOICE_FAILED'), `${(e && e.message) || 'The narration could not be made.'} (🗣 Voice settings)`, { retry: true }); }
      progress(ctx, 1);
      L({ step: 'voice', seconds: r.seconds });
      return { outputs: [{ kind: 'audio', label: `${titleOf(project)} — narration`, path: r.path, meta: { seconds: r.seconds, voice: r.voice || undefined } }], notes: `🗣 Narration made (${Math.round(r.seconds)} s).` };
    },
    estimate: () => 90,
  });

  def('episode', {
    icon: '📺', inputs: ['book', 'chapter', 'character'], outputs: ['video', 'thumbnail'], gpu: true,
    async run(stage, project, ctx) {
      const memo = memoOf(stage, ctx);
      const channelId = await channelFor(stage, project, ctx);
      if (memo.episode_id) { // a retry: carry on with the same episode
        const ep = await episodeView(memo.episode_id).catch(() => null);
        if (ep && ep.state === 'review') return { outputs: episodeAssets(ep, channelId), notes: 'The episode waits in 📺 YouTube → ✔ Review.' };
        if (ep && !['failed', 'dropped'].includes(ep.state)) {
          const r = await call('yt', 'yt:episode-step', { id: ep.id, step: 'next', until: 'review', wait: true });
          return { outputs: await madeEpisode(r, channelId), notes: 'The episode waits in 📺 YouTube → ✔ Review.' };
        }
      }
      progress(ctx, 0.05, 'making the episode');
      const pid = booksIn(stage, project)[0];
      let r;
      if (pid && stage.params.from !== 'idea') {
        const kind = ['chapter', 'story60', 'trailer', 'spotlight', 'tale'].includes(stage.params.book_kind) ? stage.params.book_kind : 'story60';
        r = await call('yt', 'yt:book-make', { channel_id: channelId, project_id: pid, kind, chapter: stage.params.chapter, wait: true });
      } else {
        const topic = clip(stage.params.topic || loglineOf(project) || titleOf(project), 300);
        r = await call('yt', 'yt:episode-make', { channel_id: channelId, topic, until: 'review', allowRepeat: true, origin: 'studio', wait: true });
      }
      if (r.episode && r.episode.id) remember(ctx, { episode_id: r.episode.id });
      const outputs = await madeEpisode(r, channelId);
      progress(ctx, 1);
      L({ step: 'episode', from: pid ? 'book' : 'idea', ok: true });
      return { outputs, notes: 'The episode waits in 📺 YouTube → ✔ Review (nothing is uploaded here).' };
    },
    estimate: () => 900,
  });

  def('series', {
    icon: '📺', inputs: ['book', 'chapter', 'character'], outputs: ['video', 'thumbnail'], gpu: true,
    async run(stage, project, ctx) {
      const memo = memoOf(stage, ctx);
      const channelId = await channelFor(stage, project, ctx);
      const parts = clampInt(stage.params.parts, 2, 12, 3);
      const pid = booksIn(stage, project)[0];
      let ids = Array.isArray(memo.episodes) ? memo.episodes.slice() : null;
      const fromBook = pid && stage.params.from !== 'idea';
      if (!ids) {
        ids = [];
        if (fromBook) { // the book's chapters, one per part (made one by one below)
          const chs = await chaptersOf(pid);
          if (!chs.length) fail('NO_CHAPTERS', 'The book has no written chapters yet — finish it in 📖 Akọwe and press 🔁 Retry.');
          remember(ctx, { chapters: chs.slice(0, parts).map((c) => c.number), episodes: [] });
        } else {
          const r = await call('yt', 'yt:series', { channel_id: channelId, create: { title: clip(stage.params.title || titleOf(project), 90), topic: loglineOf(project), parts, topics: Array.isArray(stage.params.topics) ? stage.params.topics : undefined } });
          ids = (r.episodes || (r.series && r.series.episodes) || []).slice();
          if (!ids.length) fail('SERIES_FAILED', 'The series was planned but has no episodes. Look in 📺 YouTube → 🧩 Series.');
        }
        remember(ctx, { episodes: ids });
      }
      const outputs = [];
      const chapters = memoOf(stage, ctx).chapters || [];
      const total = fromBook ? chapters.length : ids.length;
      for (let i = 0; i < total; i++) {
        checkStop(ctx);
        progress(ctx, i / total, `part ${i + 1} of ${total}`);
        let id = ids[i];
        let r;
        if (!id && fromBook) {
          r = await call('yt', 'yt:book-make', { channel_id: channelId, project_id: pid, kind: 'chapter', chapter: chapters[i], wait: true });
          id = r.episode && r.episode.id;
          if (id) { ids[i] = id; remember(ctx, { episodes: ids }); }
        } else {
          const ep = await episodeView(id).catch(() => null);
          if (ep && ep.state === 'review') { outputs.push(...episodeAssets(ep, channelId, { part: i + 1, of: total })); continue; }
          r = await call('yt', 'yt:episode-step', { id, step: 'next', until: 'review', wait: true });
        }
        outputs.push(...await madeEpisode(r, channelId, { part: i + 1, of: total }));
      }
      progress(ctx, 1);
      L({ step: 'series', parts: total, from: fromBook ? 'book' : 'idea' });
      return { outputs, notes: `${total} part${total === 1 ? '' : 's'} wait in 📺 YouTube → ✔ Review.` };
    },
    estimate: (stage) => 900 * clampInt(stage && stage.params && stage.params.parts, 2, 12, 3),
  });

  def('shorts', {
    icon: '✂', inputs: ['video'], outputs: ['video', 'thumbnail'],
    async run(stage, project, ctx) {
      const longs = inputsOf(stage, project, 'video').filter((a) => a.meta && a.meta.episode_id && !a.meta.short && !a.meta.trailer);
      if (!longs.length) fail('NO_VIDEO', 'There is no long video to cut Shorts from — run the episode or series stage first.');
      const count = clampInt(stage.params.count, 1, 5, 2);
      const outputs = [];
      const fails = [];
      for (let i = 0; i < longs.length; i++) {
        checkStop(ctx);
        progress(ctx, i / longs.length, `cutting ${i + 1} of ${longs.length}`);
        let r;
        try { r = await call('yt', 'yt:shorts', { id: longs[i].meta.episode_id, count, wait: true }); } catch (e) { fails.push(e.code); continue; }
        for (const id of r.episodes || []) { const ep = await episodeView(id).catch(() => null); outputs.push(...episodeAssets(ep, longs[i].meta.channel_id, { short: true, from: longs[i].meta.episode_id })); }
      }
      if (!outputs.length) fail(fails[0] || 'SHORTS_FAILED', 'No Shorts could be cut (a video that is already short, or no scenes). Look in 📺 YouTube → ✂ Shorts.');
      progress(ctx, 1);
      L({ step: 'shorts', made: outputs.filter((o) => o.kind === 'video').length, failed: fails.length });
      return { outputs, notes: `${outputs.filter((o) => o.kind === 'video').length} Short(s) wait in 📺 YouTube → ✔ Review.` };
    },
    estimate: () => 300,
  });

  def('card', {
    icon: '🃏', inputs: ['character'], outputs: ['card'],
    async run(stage, project, ctx) {
      const cast = castIn(stage, project);
      if (!cast.length) fail('NO_CAST', 'There is no avatar to make a card of — run the cast stage first.');
      const outputs = [];
      for (let i = 0; i < cast.length; i++) {
        checkStop(ctx);
        progress(ctx, i / cast.length);
        const r = await call('av', 'av:card', { id: cast[i].id, kind: stage.params.card_kind === 'profile' ? 'profile' : 'trading', style: stage.params.style || 'classic', ai: stage.params.ai !== false });
        const c = r.card || {};
        outputs.push({ kind: 'card', label: `${clip(cast[i].name, 80)} — card`, path: c.png || c.svg, ref: { tab: 'avatars', id: cast[i].id }, meta: { avatar_id: cast[i].id, svg: c.svg } });
      }
      progress(ctx, 1);
      return { outputs, notes: `${outputs.length} card${outputs.length === 1 ? '' : 's'} made (🧑‍🎨 Avatars → ✨ Alive).` };
    },
    estimate: (stage, project) => 40 * Math.max(1, ((project && project.plan && project.plan.cast) || []).length),
  });

  def('upload', {
    icon: '📤', inputs: ['video'], outputs: ['upload'], public: true, gate: 'ask',
    async run(stage, project, ctx) {
      const vids = inputsOf(stage, project, 'video').filter((a) => a.meta && a.meta.episode_id);
      if (!vids.length) fail('NO_VIDEO', 'There is no episode to upload — run the episode / series stage first.');
      const memo = memoOf(stage, ctx);
      const done = Object.assign({}, memo.uploaded || {});
      const outputs = [];
      for (let i = 0; i < vids.length; i++) {
        checkStop(ctx);
        const id = vids[i].meta.episode_id;
        progress(ctx, i / vids.length, `episode ${i + 1} of ${vids.length}`);
        let ep = await episodeView(id).catch(() => null);
        if (!ep) continue;
        if (!done[id] && ep.state === 'review') { // the user's OK on this stage is the approval (by: 'you')
          const r = await call('yt', 'yt:approve', { id, by: 'you', wait: true });
          ep = r.episode || await episodeView(id);
          done[id] = true; remember(ctx, { uploaded: done });
        }
        const yt = ep.youtube || null;
        outputs.push({ kind: 'upload', label: clip(ep.title || 'Episode', 120), ref: { tab: 'youtube', id, episode: id }, path: (ep.exported && ep.exported.dir) || undefined, meta: { episode_id: id, state: ep.state, url: (yt && yt.url) || undefined, exported: !!ep.exported } });
      }
      progress(ctx, 1);
      const up = outputs.filter((o) => o.meta.url).length, ex = outputs.filter((o) => o.meta.exported).length;
      L({ step: 'upload', uploaded: up, exported: ex, total: outputs.length });
      return { outputs, notes: up ? `📤 ${up} uploaded to YouTube${ex ? `, ${ex} saved for a manual upload` : ''}.` : ex ? `YouTube isn't connected: ${ex} saved for a manual upload (📺 YouTube → Connect to upload).` : 'Approved — see 📺 YouTube for the upload state.' };
    },
    estimate: (stage, project) => 120 * Math.max(1, ((project && project.assets) || []).filter((a) => a.kind === 'video' && a.meta && a.meta.episode_id).length),
  });

  def('export', {
    icon: '📦', inputs: ASSET_KINDS.slice(), outputs: [],
    async run(stage, project, ctx) {
      const assets = (stage.needs && stage.needs.length ? inputsOf(stage, project) : (project.assets || [])).filter((a) => a && a.kind);
      const dir = path.join((ctx && ctx.dir) || path.join(require('os').tmpdir(), 'autoinjector-studio'), 'export', slug(titleOf(project)));
      fs.mkdirSync(dir, { recursive: true });
      const files = []; const books = [];
      const used = new Set();
      const name = (a, p) => { let n = `${slug(a.kind)}-${slug(a.label || a.kind)}${path.extname(p) || ''}`; let i = 2; while (used.has(n)) n = `${slug(a.kind)}-${slug(a.label || a.kind)}-${i++}${path.extname(p) || ''}`; used.add(n); return n; };
      const exportEp = deps.exportEpisode || ((ep, d) => require('./yt-main').fallbackExport(ep, d));
      for (let i = 0; i < assets.length; i++) {
        checkStop(ctx);
        const a = assets[i];
        progress(ctx, i / Math.max(1, assets.length));
        if (a.kind === 'video' && a.meta && a.meta.episode_id && (deps.yt || deps.exportEpisode)) { // an episode: the video, thumbnail, metadata and how-to
          let ep = null; try { ep = await episodeView(a.meta.episode_id); } catch (_) { ep = null; }
          if (ep) { try { const r = await exportEp(ep, path.join(dir, `episode-${slug(a.label)}`)); if (r && r.ok) { files.push(...(r.files || [])); continue; } } catch (_) {} }
        }
        if (a.kind === 'book' || a.kind === 'chapter') { if (a.kind === 'book') books.push(a.label); continue; }
        if (a.path && isFile(a.path)) { const to = path.join(dir, name(a, a.path)); try { fs.copyFileSync(a.path, to); files.push(to); } catch (_) {} }
      }
      const manifest = { title: titleOf(project), at: new Date().toISOString(), files: files.map((f) => path.relative(dir, f)), books, assets: assets.map((a) => ({ kind: a.kind, label: a.label, stage: a.stage_id })) };
      fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(manifest, null, 2));
      progress(ctx, 1);
      L({ step: 'export', files: files.length, books: books.length });
      return { outputs: [], folder: dir, notes: `📦 ${files.length} file${files.length === 1 ? '' : 's'} in the export folder.${books.length ? ' Books: export them from 📖 Akọwe → Export (Word, PDF, EPUB).' : ''}` };
    },
    estimate: () => 30,
  });

  for (const k of Object.values(K)) k.title = k.title || STAGE_TITLE[k.kind];
  return {
    kinds: K, templates: TEMPLATES.map(templateView), planPrompt, parsePlan, planProject: (idea, o) => planProject(idea, Object.assign({ ask: deps.ask, available: deps.available, log }, o || {})),
    planToStages, inputsOf, workshopRef, findTemplate, StageError, cleanPlan,
  };
}

module.exports = { createKinds, planPrompt, rankPrompt, parsePlan, cleanPlan, planProject, planToStages, inputsOf, workshopRef, findTemplate, gateFor, StageError, TEMPLATES, KIND_NAMES, ASSET_KINDS, OUTPUTS, LENGTHS, LENGTH_SECONDS };
