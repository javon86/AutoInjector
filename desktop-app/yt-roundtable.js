'use strict';
/*
 * yt-roundtable.js — 🗳 Round Table: the AI panel decides, Alfred only carries out what at least TWO agree on.
 *
 * Every decision Alfred would make for a Round Table channel (an autofill section, a topic, approving an episode,
 * a publish time, a thumbnail pick, a title, a remake, a comment reply, an A/B test, a trend idea, a settings
 * change) is put to ChatGPT, Claude and Gemini — and Alfred's local model only when the user turned that on (an
 * extra voter). Each AI is asked on its own, in a fresh chat, through the same pane path the YouTube pipeline uses
 * (yt-main.js askOne): blind — it never sees another AI's answer — and it answers in a fixed JSON shape.
 *
 *   decide(question)  yes / no:   each AI → { "vote": "agree" | "disagree", "reason": "…" }. 2+ agree = do it.
 *   pick(question)    open-ended (a title, a description, a topic): round 1 every AI proposes one; round 2 every
 *                     AI picks among the OTHER AIs' proposals (never its own) — 2+ votes for the same one = it wins.
 *                     No 2-way agreement → nothing changes (the current value stays).
 *
 * An AI that is down, busy, at its limit or answers nonsense counts as "no" (it never agrees by accident). With
 * fewer than 2 AIs available the table pauses: nothing changes and the caller tells the user.
 * Logs: who voted, the vote and codes only — never the question, a proposal or a reason (those go to the channel's
 * activity log, which the user reads in the tab).
 */
const pipelineLib = require('./yt-pipeline');

const PANES = ['chatgpt', 'claude', 'gemini'];
const LABEL = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', local: 'Alfred\'s local AI' };
const NEED = 2; // the user's rule: two agreeing is enough
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function votePrompt(q) {
  return [
    'You are one member of a panel of AIs that runs a YouTube channel together. Another AI cannot see your answer and you cannot see theirs.',
    `Channel: ${clip(q.channel || '', 200)}`,
    `Decision: ${clip(q.question, 600)}`,
    q.details ? `Details:\n${clip(typeof q.details === 'string' ? q.details : JSON.stringify(q.details), 3500)}` : '',
    'Agree only if this is good for the channel and its viewers, honest, safe for the audience and within YouTube\'s rules.',
    'Answer with JSON only, nothing else: {"vote":"agree" or "disagree","reason":"one short sentence"}',
  ].filter(Boolean).join('\n\n');
}
function proposePrompt(q) {
  return [
    'You are one member of a panel of AIs that runs a YouTube channel together. Another AI cannot see your answer.',
    `Channel: ${clip(q.channel || '', 200)}`,
    `Propose: ${clip(q.question, 600)}`,
    q.current ? `The current value is: ${clip(q.current, 600)}` : '',
    q.details ? `Details:\n${clip(typeof q.details === 'string' ? q.details : JSON.stringify(q.details), 3000)}` : '',
    q.rules ? `Rules: ${clip(q.rules, 400)}` : '',
    'Answer with JSON only: {"proposal":"your one proposal","reason":"one short sentence"}',
  ].filter(Boolean).join('\n\n');
}
function pickPrompt(q, options) {
  return [
    'You are one member of a panel of AIs that runs a YouTube channel together. The other members proposed these options.',
    `Channel: ${clip(q.channel || '', 200)}`,
    `Choose: ${clip(q.question, 600)}`,
    options.map((o, i) => `${String.fromCharCode(65 + i)}. ${clip(o.text, 600)}`).join('\n'),
    'Pick the best one, or none if none is good enough. Answer with JSON only: {"pick":"A" (a letter) or "none","reason":"one short sentence"}',
  ].join('\n\n');
}

/**
 * createRoundTable({ askOne(who, prompt, signal) → {ok,text}|{ok:false,error}, available(who) → bool, log, onAiCall? })
 */
function createRoundTable(deps) {
  const log = deps.log || (() => {});
  const available = (who) => { try { return deps.available ? !!deps.available(who) : true; } catch (_) { return false; } };
  async function askJson(who, prompt, signal) {
    if (typeof deps.onAiCall === 'function') { try { deps.onAiCall(who); } catch (_) {} }
    let r;
    try { r = await deps.askOne(who, prompt, signal); } catch (_) { r = { ok: false, error: 'ERROR' }; }
    if (!r || !r.ok) return { ok: false, error: String((r && r.error) || 'NO_ANSWER').slice(0, 40) };
    const j = pipelineLib.parseJson(r.text);
    return j && typeof j === 'object' ? { ok: true, json: j } : { ok: false, error: 'BAD_ANSWER' };
  }
  function voters(opts) {
    const list = PANES.slice();
    if (opts && opts.local) list.push('local');
    const up = list.filter(available);
    return { list, up };
  }

  /** yes / no → { ok, agreed, paused?, votes: [{ who, label, vote: agree|disagree|none, reason, error? }], yes, no, available } */
  async function decide(q, opts = {}) {
    const { list, up } = voters(opts);
    if (up.length < NEED) {
      log('yt-roundtable', { kind: 'decide', outcome: 'paused', available: up.length });
      return { ok: true, agreed: false, paused: true, available: up.length, votes: list.map((w) => ({ who: w, label: LABEL[w], vote: 'none', error: up.includes(w) ? undefined : 'NOT_AVAILABLE' })), yes: 0, no: 0 };
    }
    const prompt = votePrompt(q);
    const votes = await Promise.all(list.map(async (who) => {
      if (!up.includes(who)) return { who, label: LABEL[who], vote: 'none', reason: '', error: 'NOT_AVAILABLE' };
      const r = await askJson(who, prompt, opts.signal);
      if (!r.ok) return { who, label: LABEL[who], vote: 'none', reason: '', error: r.error };
      const v = String(r.json.vote || r.json.answer || '').toLowerCase();
      const vote = /^(agree|yes|approve)/.test(v) ? 'agree' : /^(disagree|no|reject)/.test(v) ? 'disagree' : 'none';
      return { who, label: LABEL[who], vote, reason: clip(r.json.reason, 240), error: vote === 'none' ? 'BAD_ANSWER' : undefined };
    }));
    const yes = votes.filter((v) => v.vote === 'agree').length;
    const no = votes.length - yes;
    log('yt-roundtable', { kind: 'decide', yes, no, available: up.length, outcome: yes >= NEED ? 'agreed' : 'no-agreement' });
    return { ok: true, agreed: yes >= NEED, paused: false, votes, yes, no, available: up.length };
  }

  /**
   * open-ended → { ok, agreed, value, paused?, proposals: [{ who, text, reason }], votes: [{ who, pick: who-of-proposal|none, reason }] }
   * q.check(text) → cleaned text or '' (a proposal that breaks the field's rules is left out).
   */
  async function pick(q, opts = {}) {
    const { list, up } = voters(opts);
    if (up.length < NEED) {
      log('yt-roundtable', { kind: 'pick', outcome: 'paused', available: up.length });
      return { ok: true, agreed: false, paused: true, available: up.length, proposals: [], votes: [] };
    }
    const pp = proposePrompt(q);
    const raw = await Promise.all(up.map(async (who) => {
      const r = await askJson(who, pp, opts.signal);
      if (!r.ok) return { who, error: r.error };
      let text = clip(r.json.proposal || r.json.value || '', 2000);
      if (typeof q.check === 'function') { try { text = q.check(text) || ''; } catch (_) { text = ''; } }
      return text ? { who, label: LABEL[who], text, reason: clip(r.json.reason, 240) } : { who, error: 'BAD_ANSWER' };
    }));
    const proposals = raw.filter((p) => p.text);
    if (Array.isArray(q.extra)) for (const x of q.extra) if (x && x.text) proposals.push({ who: x.who || 'alfred', label: x.label || '🎩 Alfred', text: clip(x.text, 2000), reason: clip(x.reason, 240) });
    const votes = await Promise.all(up.map(async (who) => {
      const options = proposals.filter((p) => p.who !== who); // never its own
      if (!options.length) return { who, label: LABEL[who], pick: 'none', reason: '', error: 'NOTHING_TO_PICK' };
      const r = await askJson(who, pickPrompt(q, options), opts.signal);
      if (!r.ok) return { who, label: LABEL[who], pick: 'none', reason: '', error: r.error };
      const letter = String(r.json.pick || '').trim().toUpperCase().slice(0, 1);
      const i = letter ? letter.charCodeAt(0) - 65 : -1;
      const o = i >= 0 && i < options.length ? options[i] : null;
      return { who, label: LABEL[who], pick: o ? o.who : 'none', text: o ? o.text : '', reason: clip(r.json.reason, 240) };
    }));
    for (const w of list.filter((x) => !up.includes(x))) votes.push({ who: w, label: LABEL[w], pick: 'none', error: 'NOT_AVAILABLE' });
    const tally = new Map();
    for (const v of votes) if (v.pick !== 'none') tally.set(v.pick, (tally.get(v.pick) || 0) + 1);
    let best = null;
    for (const [who, n] of tally) if (n >= NEED && (!best || n > best.n)) best = { who, n };
    const win = best ? proposals.find((p) => p.who === best.who) : null;
    log('yt-roundtable', { kind: 'pick', proposals: proposals.length, top: best ? best.n : Math.max(0, ...tally.values()), available: up.length, outcome: win ? 'agreed' : 'no-agreement' });
    return { ok: true, agreed: !!win, value: win ? win.text : null, winner: win ? win.who : null, proposals, votes, paused: false, available: up.length };
  }

  return { decide, pick, voters: (opts) => voters(opts).up };
}

module.exports = { createRoundTable, votePrompt, proposePrompt, pickPrompt, PANES, LABEL, NEED };
