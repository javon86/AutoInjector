'use strict';
/*
 * yt-debate.js — 📺 ⚖ Debate videos: two AI panes argue a motion in two voices, a third AI judges.
 *
 * It is AutoInjector's AI-to-AI relay turned into a video: side A (FOR) opens, side B (AGAINST) answers what A just
 * said, and so on for the rounds set on the channel — each turn hands the debater the whole debate so far — then
 * the judge (a third pane) reads every turn and gives the verdict. Each pane is asked through the same send +
 * capture path as everything else (a fresh chat, the answer to THAT message), so a pane Akọwe is using or that is
 * off is never touched: the step waits and is tried again.
 *
 *   scenes: host intro (the channel's voice) · A / B turns (voice_a / voice_b) · the verdict (voice_judge)
 *   scene.speaker = 'host' | 'a' | 'b' | 'judge' → the voice step reads each scene in its speaker's voice
 *   episode.debate = { a, b, judge, rounds, winner, reason, turns }
 *
 * The usual second-AI review and the 🔎 fact check still run on the finished debate (debaters make claims too).
 * Logs: ids, panes, counts — never an argument or a prompt.
 */
const { contentOf, SITES } = require('./yt-content-settings');

const LABEL = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini' };
const clip = (v, n) => String(v == null ? '' : v).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const words = (t) => String(t || '').trim().split(/\s+/).filter(Boolean);
function limitWords(t, n) { const w = words(t); if (w.length <= n) return w.join(' '); const cut = w.slice(0, n).join(' '); const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? ')); return end > cut.length * 0.5 ? cut.slice(0, end + 1) : `${cut}…`; }

function plan(ch, ep) {
  const cfg = contentOf(ch).debate;
  const d = ep && ep.debate ? Object.assign({}, cfg, ep.debate) : cfg;
  return { a: d.a || d.side_a, b: d.b || d.side_b, judge: d.judge, rounds: Math.min(4, Math.max(1, Number(d.rounds) || cfg.rounds || 2)) };
}
function problemOf(p) {
  if (![p.a, p.b, p.judge].every((s) => SITES.includes(s))) return 'Pick a ChatGPT, Claude or Gemini pane for each side and the judge.';
  if (new Set([p.a, p.b, p.judge]).size < 3) return 'The two debaters and the judge must be three different AIs.';
  return null;
}

function createDebate({ store, log = () => {} } = {}) {
  const parse = (t) => require('./yt-pipeline').parseJson(t);
  const budget = (ch) => require('./yt-pipeline').budget(ch);
  const isDebate = (ep, ch) => !!(ep && ep.debate) || contentOf(ch).debate.on;

  async function turn(who, prompt, signal, ask) {
    const r = await ask(who, 'writer', prompt);
    if (signal && signal.aborted) { const e = new Error('Stopped.'); e.code = 'CANCELLED'; throw e; }
    const o = parse(r.text);
    const argument = clip(o && (o.argument || o.verdict) ? o.argument || o.verdict : r.text.replace(/```[a-z]*|```/g, ''), 3000);
    return { o, argument, visual: clip(o && o.visual, 400), who: r.who || who };
  }

  /** The debate script: host intro, rounds × (A, B), the verdict. ask = the pipeline's ask(who, role, prompt). */
  async function write(ep, ch, ctx, { ask }) {
    const p = plan(ch, ep);
    const bad = problemOf(p);
    if (bad) { const { StepError } = require('./yt-pipeline'); throw new StepError('DEBATE_SETUP', bad, { keepState: ep.state }); }
    const motion = clip(ep.topic, 200);
    const b = budget(ch);
    const turns = p.rounds * 2;
    const per = Math.max(18, Math.floor((b.words - 25 - 45) / turns));
    const history = [];
    const said = () => history.map((t) => `${t.side === 'a' ? 'FOR' : 'AGAINST'} (round ${t.round}): ${t.text}`).join('\n\n');
    const t0 = Date.now();
    for (let i = 0; i < turns; i++) {
      const side = i % 2 === 0 ? 'a' : 'b';
      const round = Math.floor(i / 2) + 1;
      const prompt = [
        `You are in a public debate that becomes a YouTube video${ch.format === 'shorts' ? ' Short' : ''}. Your words are read aloud by a voice.`,
        `The motion: “${motion}”. You argue ${side === 'a' ? 'FOR' : 'AGAINST'} it. Round ${round} of ${p.rounds}.`,
        history.length ? `The debate so far:\n${said()}` : 'You open the debate.',
        history.length ? `Answer your opponent's last point directly, then make your own.` : '',
        `At most ${per} words, spoken style, no lists, no stage directions, no insults. Only claims you are sure are true.`,
        'Answer with ONLY a JSON object: {"argument": "what you say", "visual": "a picture prompt for this moment (no words or letters in the picture)"}',
      ].filter(Boolean).join('\n\n');
      const t = await turn(side === 'a' ? p.a : p.b, prompt, ctx && ctx.signal, ask);
      history.push({ side, round, text: limitWords(t.argument, Math.round(per * 1.3)), visual: t.visual, who: t.who });
    }
    const jp = [
      `You are the judge of a debate on the motion “${motion}”. FOR and AGAINST are two other AIs.`,
      `The whole debate:\n${said()}`,
      'Judge only the arguments (clarity, evidence, answering the other side). Be fair and short — at most 45 words for the verdict, said aloud.',
      'Answer with ONLY a JSON object: {"winner": "for|against|draw", "verdict": "what you say", "reason": "one line"}',
    ].join('\n\n');
    const j = await turn(p.judge, jp, ctx && ctx.signal, ask);
    const winner = j.o && ['for', 'against', 'draw'].includes(String(j.o.winner).toLowerCase()) ? String(j.o.winner).toLowerCase() : 'draw';
    const scenes = [{ narration: `Today's debate: ${motion}. One AI argues for, another against, and a third one judges.`, visual: `a dramatic debate stage with two podiums facing each other, spotlight${ch.visual && ch.visual.style ? `, ${ch.visual.style}` : ''}`, onscreen: 'AI DEBATE', speaker: 'host' }];
    for (const t of history) scenes.push({ narration: t.text, visual: t.visual || `${t.side === 'a' ? 'left' : 'right'} podium in a spotlight, debate stage`, onscreen: `${t.side === 'a' ? 'FOR' : 'AGAINST'} · Round ${t.round}`, speaker: t.side });
    scenes.push({ narration: limitWords(j.argument, 60), visual: 'a judge\'s gavel on a desk, dramatic light', onscreen: winner === 'draw' ? 'VERDICT: a draw' : `VERDICT: ${winner.toUpperCase()} wins`, speaker: 'judge' });
    log('yt-debate', { id: ep.id, step: 'written', a: p.a, b: p.b, judge: p.judge, turns: history.length, winner, ms: Date.now() - t0 });
    return { scenes, title: motion, who: p.a, debate: { a: p.a, b: p.b, judge: p.judge, rounds: p.rounds, winner, reason: clip(j.o && j.o.reason, 200), turns: history.length } };
  }

  const extension = {
    name: 'debate',
    async writeScript(ep, ch, ctx, tools) {
      if (!isDebate(ep, ch)) return null;
      const d = await write(ep, ch, ctx, tools);
      if (store) store.updateEpisode(ep.id, (e) => { e.debate = d.debate; return e; });
      return d;
    },
    voiceScene(scene, opts, ch, ep) {
      if (!scene || !scene.speaker || !isDebate(ep, ch)) return scene;
      const cfg = contentOf(ch).debate;
      const v = { a: cfg.voice_a, b: cfg.voice_b, judge: cfg.voice_judge }[scene.speaker];
      if (v) opts.voice = v;
      return scene;
    },
    preflight(ep, ch) {
      if (!ep.debate || !ch) return null;
      const cfg = contentOf(ch).debate;
      const warnings = [];
      if (!cfg.voice_a || !cfg.voice_b || cfg.voice_a === cfg.voice_b) warnings.push({ code: 'DEBATE_ONE_VOICE', message: 'Both debaters speak in the same voice — pick two different voices (📡 Channels → ⚖ Debate) and remake the voice.' });
      return { problems: [], warnings };
    },
  };
  return { write, plan, problemOf, extension, LABEL };
}

module.exports = { createDebate, plan, problemOf, limitWords, LABEL };
