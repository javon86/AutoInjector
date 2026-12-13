'use strict';
/*
 * av-plan.js — 🧠 Plan an avatar with the 3 AIs (the writers'-room pattern of yt-roundtable.js).
 *
 *   1. pitch   ChatGPT, Claude and Gemini each write a FULL profile from the user's input (blind: none sees another's),
 *              as JSON in the avatar's field vocabulary (av-store.js FIELDS — Akọwe's character fields).
 *   2a. vote   (mode 'vote') each AI ranks the OTHER AIs' pitches, never its own; Borda points decide the winner;
 *              the winner's empty fields are filled from the next-best pitches (each field credited to who wrote it).
 *   2b. merge  (mode 'merge') one AI merges the best of every pitch into one profile; a field that matches a pitch
 *              word for word is credited to that pitch's AI, the rest to the merger. If the merge fails → the vote.
 *   Fewer than 2 AIs → one writes, another checks (Alfred's local AI counts here); with only one, it writes alone and
 *   the answer says nobody checked it.
 *   3. the user's own words always win: every field the user wrote (input.profile / input.keep) is put back on top
 *      and credited 'user'.
 *
 * planAvatar(input, { askOne(who, prompt, signal) → {ok, text}, available(who) → bool, log, mode, signal, ais?, onProgress? })
 *   input: a string, or { text, profile? (the user's own fields), keep? {profile, sources} (the avatar as it is now) }
 *   → { ok, profile, pitches:[{who, label, profile?, error?}], votes:[{who, label, ranking:[who…], reason, error?}],
 *       sources:{path: who}, method:'vote'|'merge'|'single', winner, check:{by, ok, problems[]}|null,
 *       skipped:[who…] (ticked but not available — named in the message, never dropped silently), error?, message? }
 * Logs: who answered, codes and counts only — never the input, a pitch or a reason.
 */
const pipelineLib = require('./yt-pipeline'); // parseJson (lenient: code fences, trailing commas …)
const storeLib = require('./av-store');

const PANES = ['chatgpt', 'claude', 'gemini'];
const LABEL = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', local: 'Alfred\'s local AI', user: 'You' };
const MERGER_ORDER = ['claude', 'chatgpt', 'gemini'];
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** ['chatgpt','claude','gemini'] → "ChatGPT, Claude and Gemini" */
function namesOf(list) {
  const n = (list || []).map((w) => LABEL[w] || String(w));
  return n.length <= 1 ? (n[0] || '') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}
/** The ticked AIs that can't help now, in plain words (null when none): "ChatGPT and Claude aren't open — sign in to their panes, or turn on Alfred's local AI." */
function downMessage(down, localTicked) {
  const panes = (down || []).filter((w) => PANES.includes(w));
  const local = (down || []).includes('local');
  const parts = [];
  if (panes.length) parts.push(`${namesOf(panes)} ${panes.length === 1 ? "isn't" : "aren't"} open — sign in to ${panes.length === 1 ? 'its pane' : 'their panes'}${local || localTicked ? '' : ", or turn on Alfred's local AI"}.`);
  if (local) parts.push("Alfred's local AI isn't answering (is Ollama installed and running, with his model downloaded?).");
  return parts.length ? parts.join(' ') : null;
}

/** the JSON shape every AI answers in (the keys are the avatar's / Akọwe's) */
function shapeText() {
  const lines = [];
  lines.push('{');
  lines.push('  "identity": {"name": "", "age": "", "pronouns": "", "role": "", "origin": ""},');
  lines.push(`  "appearance": {${storeLib.APPEARANCE_KEYS.map((k) => `"${k}": ""`).join(', ')}},`);
  lines.push('  "traits": ["", ""],');
  lines.push('  "background": "", "goals": "",');
  lines.push(`  "sheet": {${storeLib.SHEET_TEXT.map((k) => `"${k}": ""`).join(', ')}, "must_show": [""], "relationships": [{"with": "", "tension": "", "history": ""}]},`);
  lines.push(`  "voice": {${storeLib.VOICE_TEXT.map((k) => `"${k}": ""`).join(', ')}, ${Object.keys(storeLib.VOICE_LISTS).map((k) => `"${k}": [""]`).join(', ')}},`);
  lines.push('  "identity_text": "the face and body facts that NEVER change between pictures",');
  lines.push('  "changeable_text": "what MAY change between pictures (outfit, hair style, make-up, accessories)"');
  lines.push('}');
  return lines.join('\n');
}
function userBlock(user) {
  const flat = storeLib.flatten(user || {});
  const keys = Object.keys(flat);
  if (!keys.length) return '';
  return `The person already wrote these fields themselves — keep them exactly and build around them:\n${clip(JSON.stringify(flat), 3000)}`;
}
function pitchPrompt(input) {
  return [
    'You are one member of a panel of AIs helping a person create an avatar: a character with a fixed look that will be drawn again and again (new outfits, poses and places, always the same person) and may appear in a book or a video. Another AI cannot see your answer.',
    `What the person said:\n${clip(input.text || '(nothing yet — invent an interesting, original character)', 4000)}`,
    userBlock(input.user),
    'Write a full, specific, original profile. Appearance must be concrete enough to draw the same face every time (face shape, eyes, skin, hair colour and texture, build, marks). Never base the look on a real, famous person.',
    'identity_text lists the facts that never change; changeable_text what may change. Lists are short items.',
    `Answer with JSON only, nothing else, in exactly this shape:\n${shapeText()}`,
  ].filter(Boolean).join('\n\n');
}
function rankPrompt(input, options) {
  return [
    'You are one member of a panel of AIs helping a person create an avatar. The other members wrote these profiles (you cannot see whose).',
    `What the person said:\n${clip(input.text || '', 1500)}`,
    options.map((o, i) => `${String.fromCharCode(65 + i)}.\n${clip(JSON.stringify(storeLib.flatten(o.profile)), 3500)}`).join('\n\n'),
    'Rank them from best to worst: true to what the person asked, vivid, specific enough to draw the same face every time, consistent.',
    `Answer with JSON only: {"ranking":[${options.map((_o, i) => `"${String.fromCharCode(65 + i)}"`).join(',')}] (best first),"reason":"one short sentence"}`,
  ].join('\n\n');
}
function mergePrompt(input, pitches) {
  return [
    'You are helping a person create an avatar. Several AIs each wrote a profile. Merge the best of each into ONE consistent profile: keep the strongest, most specific fields word for word where you can; make everything agree (one face, one name, one history).',
    `What the person said:\n${clip(input.text || '', 1500)}`,
    userBlock(input.user),
    pitches.map((p, i) => `Profile ${i + 1}:\n${clip(JSON.stringify(storeLib.flatten(p.profile)), 3500)}`).join('\n\n'),
    `Answer with JSON only, nothing else, in exactly this shape:\n${shapeText()}`,
  ].filter(Boolean).join('\n\n');
}
function checkPrompt(input, profile) {
  return [
    'You are checking an avatar profile another AI wrote for a person. Look for contradictions (age vs history, a face described two ways), vague appearance (could not be drawn the same twice), fields left empty, and anything based on a real, famous person.',
    `What the person said:\n${clip(input.text || '', 1500)}`,
    `The profile:\n${clip(JSON.stringify(storeLib.flatten(profile)), 6000)}`,
    `Answer with JSON only: {"ok": true or false, "problems": ["short sentence", …], "fixes": {"field path like appearance.face or sheet.fear": "the better text", …}}. Field paths: ${storeLib.PATHS.join(', ')}.`,
  ].join('\n\n');
}

function normInput(input) {
  const i = typeof input === 'string' ? { text: input } : isObj(input) ? input : {};
  // the user's own fields: given now (profile), plus what they already wrote on the avatar (keep: profile + sources)
  const user = storeLib.normalizeProfile(i.profile || {});
  if (isObj(i.keep) && isObj(i.keep.sources)) {
    const kp = storeLib.normalizeProfile(i.keep.profile);
    for (const [p, who] of Object.entries(i.keep.sources)) {
      if (who !== 'user' || !storeLib.FIELD_BY_PATH[p]) continue;
      const v = storeLib.getPath(kp, p);
      if (!storeLib.isEmpty(v) && storeLib.isEmpty(storeLib.getPath(user, p))) storeLib.setPath(user, p, v);
    }
  }
  return { text: String(i.text || '').slice(0, 8000), user };
}

/** Borda: each ranking gives (n-1 … 0) points to the options in order; → [{who, points, firsts}] best first */
function tally(pitches, votes) {
  const t = new Map(pitches.map((p, i) => [p.who, { who: p.who, points: 0, firsts: 0, order: i }]));
  for (const v of votes) {
    if (!Array.isArray(v.ranking) || !v.ranking.length) continue;
    const n = v.ranking.length;
    v.ranking.forEach((who, i) => { const e = t.get(who); if (!e) return; e.points += n - 1 - i; if (i === 0) e.firsts++; });
  }
  return [...t.values()].sort((a, b) => b.points - a.points || b.firsts - a.firsts || a.order - b.order);
}

async function planAvatar(rawInput, deps = {}) {
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  const progress = (step, extra) => { try { if (deps.onProgress) deps.onProgress(Object.assign({ step }, extra || {})); } catch (_) {} };
  const mode = deps.mode === 'merge' ? 'merge' : 'vote';
  const signal = deps.signal;
  const input = normInput(rawInput);
  const wanted = Array.isArray(deps.ais) && deps.ais.length ? deps.ais.filter((w) => PANES.includes(w) || w === 'local') : PANES.concat('local');
  const available = (who) => { if (!wanted.includes(who)) return false; try { return deps.available ? !!deps.available(who) : PANES.includes(who); } catch (_) { return false; } };
  if (typeof deps.askOne !== 'function') return { ok: false, error: 'NO_AI', message: 'No AI is connected.' };

  async function askJson(who, prompt) {
    if (signal && signal.aborted) return { ok: false, error: 'CANCELLED' };
    const t0 = Date.now();
    let r;
    try { r = await deps.askOne(who, prompt, signal); } catch (_) { r = { ok: false, error: 'ERROR' }; }
    const j = r && r.ok ? pipelineLib.parseJson(r.text) : null;
    const outcome = !r || !r.ok ? String((r && r.error) || 'NO_ANSWER').slice(0, 40) : j ? 'answered' : 'BAD_ANSWER';
    log('av-plan', { who, outcome, ms: Date.now() - t0, chars: r && r.ok ? String(r.text || '').length : undefined });
    if (!r || !r.ok) return { ok: false, error: outcome, say: r && r.say };
    return j && typeof j === 'object' ? { ok: true, json: j } : { ok: false, error: 'BAD_ANSWER' };
  }
  const filled = (prof) => Object.keys(storeLib.flatten(prof)).length;
  async function pitch(who) {
    const r = await askJson(who, pitchPrompt(input));
    if (!r.ok) return { who, label: LABEL[who], error: r.error };
    const profile = storeLib.normalizeProfile(r.json.profile && isObj(r.json.profile) ? r.json.profile : r.json);
    if (filled(profile) < 3) return { who, label: LABEL[who], error: 'BAD_ANSWER' };
    return { who, label: LABEL[who], profile };
  }

  const panesUp = PANES.filter(available);
  const down = wanted.filter((w) => !available(w)); // ticked, but can't help now — said by name, never dropped silently
  const downSay = downMessage(down, wanted.includes('local'));
  let pitches = [], votes = [], method, winner = null, check = null;
  let profile = null;
  const sources = {};
  const credit = (prof, who, onlyEmpty) => { // fill `profile` from prof, crediting who
    for (const [p, v] of Object.entries(storeLib.flatten(prof))) {
      if (onlyEmpty && !storeLib.isEmpty(storeLib.getPath(profile, p))) continue;
      storeLib.setPath(profile, p, v); sources[p] = who;
    }
  };

  if (panesUp.length >= 2) {
    progress('pitching', { ais: panesUp.length });
    const raw = await Promise.all(panesUp.map(pitch));
    pitches = raw.concat(PANES.filter((w) => !panesUp.includes(w) && wanted.includes(w)).map((w) => ({ who: w, label: LABEL[w], error: 'NOT_AVAILABLE' })));
    const good = raw.filter((p) => p.profile);
    if (signal && signal.aborted) return { ok: false, error: 'CANCELLED', message: 'Stopped.', pitches };
    if (!good.length) {
      log('av-plan', { step: 'pitch', outcome: 'none', available: panesUp.length });
      return { ok: false, error: 'NO_PITCH', message: `None of the AIs answered with a profile.${downSay ? ` ${downSay}` : ''} Check the AI panes and try again.`, pitches, votes: [], method: mode, skipped: down };
    }
    if (good.length === 1) { // only one pitched: it is the profile, another one checks it below
      method = 'single'; winner = good[0].who;
      profile = storeLib.emptyProfile(); credit(good[0].profile, good[0].who);
    } else {
      const byWho = (w) => good.find((p) => p.who === w);
      async function runVotes() {
        progress('voting', { pitches: good.length });
        return Promise.all(panesUp.map(async (who) => {
          const options = good.filter((p) => p.who !== who); // never its own
          if (!options.length) return { who, label: LABEL[who], ranking: [], error: 'NOTHING_TO_RANK' };
          if (options.length === 1) return { who, label: LABEL[who], ranking: [options[0].who], reason: 'the only other profile' };
          const r = await askJson(who, rankPrompt(input, options));
          if (!r.ok) return { who, label: LABEL[who], ranking: [], error: r.error };
          const letters = Array.isArray(r.json.ranking) ? r.json.ranking : typeof r.json.ranking === 'string' ? r.json.ranking.split(/[\s,>]+/) : [r.json.pick || r.json.best];
          const seen = new Set();
          const ranking = [];
          for (const l of letters) {
            const i = String(l || '').trim().toUpperCase().charCodeAt(0) - 65;
            const o = i >= 0 && i < options.length ? options[i] : null;
            if (o && !seen.has(o.who)) { seen.add(o.who); ranking.push(o.who); }
          }
          return ranking.length ? { who, label: LABEL[who], ranking, reason: clip(r.json.reason, 240) } : { who, label: LABEL[who], ranking: [], error: 'BAD_ANSWER' };
        }));
      }
      let order = good.map((p, i) => ({ who: p.who, points: 0, firsts: 0, order: i }));
      if (mode === 'merge') {
        progress('merging', { pitches: good.length });
        const merger = MERGER_ORDER.find((w) => byWho(w)) || good[0].who;
        const r = await askJson(merger, mergePrompt(input, good));
        const merged = r.ok ? storeLib.normalizeProfile(r.json.profile && isObj(r.json.profile) ? r.json.profile : r.json) : null;
        if (merged && filled(merged) >= 3) {
          method = 'merge'; winner = merger;
          profile = storeLib.emptyProfile();
          for (const [p, v] of Object.entries(storeLib.flatten(merged))) {
            const from = good.find((g) => JSON.stringify(storeLib.getPath(g.profile, p)) === JSON.stringify(v));
            storeLib.setPath(profile, p, v); sources[p] = from ? from.who : merger;
          }
          for (const o of order) credit(byWho(o.who).profile, o.who, true); // anything the merge left empty
        } else {
          log('av-plan', { step: 'merge', outcome: 'fell-back-to-vote', error: r.ok ? 'BAD_ANSWER' : r.error });
        }
      }
      if (!profile) {
        votes = await runVotes();
        order = tally(good, votes);
        method = 'vote'; winner = order[0].who;
        profile = storeLib.emptyProfile();
        credit(byWho(order[0].who).profile, order[0].who);
        for (const o of order.slice(1)) credit(byWho(o.who).profile, o.who, true); // the winner's gaps from the next best
      }
      log('av-plan', { step: method, pitches: good.length, votes: votes.filter((v) => v.ranking && v.ranking.length).length, points: order.map((o) => o.points).join('/') });
    }
  }

  // fewer than 2 AIs: one writes, another checks
  const candidates = panesUp.concat(available('local') ? ['local'] : []);
  if (!profile) {
    if (!candidates.length) return { ok: false, error: 'NO_AI', message: downSay ? `No AI could help: ${downSay}` : 'No AI is free to help: open ChatGPT, Claude or Gemini in 🤖 AutoInjector, or choose a local model for Alfred.', pitches, votes, method: 'single', skipped: down };
    const writer = candidates[0];
    progress('writing', { who: writer });
    const p = await pitch(writer);
    pitches = [p];
    if (!p.profile) return { ok: false, error: p.error || 'NO_PITCH', message: `${LABEL[writer]} didn't answer with a profile.${downSay ? ` ${downSay}` : ''} Try again.`, pitches, votes, method: 'single', skipped: down };
    method = 'single'; winner = writer;
    profile = storeLib.emptyProfile(); credit(p.profile, writer);
  }
  if (method === 'single') {
    const checker = candidates.find((w) => w !== winner);
    if (!checker) check = { by: null, ok: null, problems: [], note: 'Only one AI was free, so nobody checked this profile.' };
    else {
      progress('checking', { who: checker });
      const r = await askJson(checker, checkPrompt(input, profile));
      if (!r.ok) check = { by: checker, label: LABEL[checker], ok: null, problems: [], error: r.error };
      else {
        const problems = (Array.isArray(r.json.problems) ? r.json.problems : []).map((x) => clip(x, 240)).filter(Boolean).slice(0, 10);
        const fixed = [];
        if (isObj(r.json.fixes)) {
          for (const [p, v] of Object.entries(r.json.fixes)) {
            if (!storeLib.FIELD_BY_PATH[p]) continue;
            const c = storeLib.cleanValue(p, v);
            if (storeLib.isEmpty(c)) continue;
            storeLib.setPath(profile, p, c); sources[p] = checker; fixed.push(p);
          }
        }
        check = { by: checker, label: LABEL[checker], ok: r.json.ok === true || (!problems.length && r.json.ok !== false), problems, fixed };
      }
    }
  }

  // the user's own words always win
  for (const [p, v] of Object.entries(storeLib.flatten(input.user))) { storeLib.setPath(profile, p, v); sources[p] = 'user'; }
  for (const p of Object.keys(sources)) if (storeLib.isEmpty(storeLib.getPath(profile, p))) delete sources[p];
  log('av-plan', { step: 'done', method, fields: Object.keys(sources).length, user: Object.values(sources).filter((w) => w === 'user').length });
  progress('done', { method });
  return { ok: true, profile, pitches, votes, sources, method, winner, winner_label: LABEL[winner] || winner, check, skipped: down };
}

module.exports = { planAvatar, namesOf, downMessage, pitchPrompt, rankPrompt, mergePrompt, checkPrompt, tally, shapeText, PANES, LABEL };
