'use strict';
// test/av-plan.test.js — 🧠 planning an avatar with the 3 AIs (av-plan.js) against scripted AIs: every AI pitches
// blind; the vote (each ranks the OTHERS' pitches, never its own; Borda; the winner's gaps from the next best, each
// field credited); the merge (fields credited to the pitch they came from) and its fallback to the vote; one AI down;
// fewer than 2 AIs → one writes, another checks (Alfred's local AI); only one → nobody checked, said; none → NO_AI;
// the user's own words always win; logs carry no text.        Run: node test/av-plan.test.js
const { planAvatar, tally, downMessage } = require('../av-plan');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }

const PITCH = {
  chatgpt: { identity: { name: 'Mara Quell', age: '34', role: 'lighthouse keeper' }, appearance: { face: 'CG-FACE square jaw', eyes: 'grey', hair: 'black, cropped' }, traits: ['patient', 'dry'], background: 'CG-BACKGROUND', sheet: { fear: 'CG-FEAR' }, voice: { rhythm: 'short' } },
  claude: { identity: { name: 'Isolde Marr', age: '29', role: 'cartographer' }, appearance: { face: 'CL-FACE oval, freckles', eyes: 'green' }, traits: ['curious'], goals: 'CL-GOALS', sheet: { secret: 'CL-SECRET', fear: 'CL-FEAR' }, identity_text: 'CL-NEVER' },
  gemini: { identity: { name: 'Nell Ashby', age: '41', role: 'diver' }, appearance: { face: 'GE-FACE broad', eyes: 'brown', skin: 'GE-SKIN weathered' }, traits: ['bold'], background: 'GE-BACKGROUND', voice: { register: 'GE-REGISTER plain' } },
  local: { identity: { name: 'Pip Lowe', role: 'baker' }, appearance: { face: 'LO-FACE round', eyes: 'blue' }, traits: ['kind'], sheet: { fear: 'LO-FEAR' } },
};
const MARK = { chatgpt: 'CG-', claude: 'CL-', gemini: 'GE-', local: 'LO-' };

/** scripted AIs: { who: { pitch?, rank?(prompt, options) → letters, merge?, check?, fail? } } */
function scripted(script = {}) {
  const calls = [];
  async function askOne(who, prompt) {
    const s = script[who] || {};
    const kind = /You are checking/.test(prompt) ? 'check' : /Merge the best of each/.test(prompt) ? 'merge' : /Rank them/.test(prompt) ? 'rank' : 'pitch';
    calls.push({ who, kind, prompt });
    if (s.fail === kind || s.fail === true) return { ok: false, error: 'BUSY' };
    if (kind === 'pitch') return { ok: true, text: s.pitchText || `Sure! \`\`\`json\n${JSON.stringify(s.pitch || PITCH[who])}\n\`\`\`` };
    if (kind === 'rank') {
      // options are lettered in the prompt; find which AI each letter is by its marker
      const opts = [...prompt.matchAll(/^([A-Z])\.\n(.*)$/gm)].map((m) => ({ letter: m[1], who: Object.keys(MARK).find((w) => m[2].includes(MARK[w])) }));
      const pref = s.prefer || ['gemini', 'claude', 'chatgpt', 'local'];
      const ranking = opts.slice().sort((a, b) => pref.indexOf(a.who) - pref.indexOf(b.who)).map((o) => o.letter);
      return { ok: true, text: JSON.stringify({ ranking, reason: 'SECRET-REASON' }) };
    }
    if (kind === 'merge') return { ok: true, text: s.mergeText || JSON.stringify(s.merge) };
    if (kind === 'check') return { ok: true, text: JSON.stringify(s.check || { ok: false, problems: ['the age does not fit'], fixes: { 'identity.age': '33', 'identity.name': 'NOT ALLOWED', 'nope.field': 'x' } }) };
    return { ok: false };
  }
  return { askOne, calls };
}
const all = () => true;
const panesOnly = (w) => w !== 'local';

(async () => {
  console.log('\n== vote: three pitch, each ranks the other two (never its own) ==');
  let s = scripted({ chatgpt: { prefer: ['gemini', 'claude'] }, claude: { prefer: ['gemini', 'chatgpt'] }, gemini: { prefer: ['claude', 'chatgpt'] } });
  const logs = [];
  const steps = [];
  let r = await planAvatar({ text: 'A woman who lives by the sea. USER-INPUT-TEXT', profile: { appearance: { face: 'USER-FACE a scar through the left eyebrow' } } }, { askOne: s.askOne, available: panesOnly, log: (k, d) => logs.push(JSON.stringify([k, d])), onProgress: (p) => steps.push(p.step) });
  assert(r.ok && r.method === 'vote', 'planned by vote');
  const pitches = s.calls.filter((c) => c.kind === 'pitch');
  assert(pitches.length === 3 && pitches.every((c) => /USER-INPUT-TEXT/.test(c.prompt) && /USER-FACE/.test(c.prompt)), 'each AI pitched once, with the user\'s words (and their own fields to keep)');
  const ranks = s.calls.filter((c) => c.kind === 'rank');
  assert(ranks.length === 3 && ranks.every((c) => !c.prompt.includes(MARK[c.who])), 'each AI ranked — and never saw its own pitch');
  // points: gemini 1+1 (first for chatgpt & claude) = 2, claude 0+1 = 1 (first for gemini), chatgpt 0
  assert(r.winner === 'gemini' && r.votes.length === 3 && r.votes.find((v) => v.who === 'gemini').ranking[0] === 'claude', `Gemini won the vote (${r.winner})`);
  assert(r.profile.identity.name === 'Nell Ashby' && r.sources['identity.name'] === 'gemini' && r.profile.appearance.skin.startsWith('GE-SKIN'), 'the winner\'s fields, credited to Gemini');
  assert(r.profile.goals === 'CL-GOALS' && r.sources.goals === 'claude' && r.profile.sheet.secret === 'CL-SECRET' && r.profile.voice.rhythm === 'short' && r.sources['voice.rhythm'] === 'chatgpt', 'its empty fields filled from the next best pitches (Claude, then ChatGPT), each credited');
  assert(r.profile.sheet.fear === 'CL-FEAR', 'a gap is filled from the higher-ranked pitch first');
  assert(r.profile.appearance.face === 'USER-FACE a scar through the left eyebrow' && r.sources['appearance.face'] === 'user', 'the user\'s own words win over every pitch');
  assert(r.pitches.length === 3 && r.pitches.every((p) => p.profile && p.label), 'all three pitches come back for "side by side"');
  assert(steps.includes('pitching') && steps.includes('voting') && steps[steps.length - 1] === 'done', `progress steps (${steps.join(' → ')})`);
  const lg = logs.join('\n');
  assert(!/USER-INPUT|USER-FACE|SECRET-REASON|Nell|CL-|GE-|CG-/.test(lg) && /answered/.test(lg), 'logs: who answered and counts — no input, pitch or reason');

  console.log('\n== tally (Borda) ==');
  const t = tally([{ who: 'a' }, { who: 'b' }, { who: 'c' }], [{ ranking: ['b', 'c'] }, { ranking: ['c', 'a'] }, { ranking: ['b', 'a'] }]);
  assert(t[0].who === 'b' && t[0].points === 2 && t.map((x) => x.who).join('') === 'bca', 'points, then first places, then order');

  console.log('\n== merge ==');
  const merged = { identity: { name: 'Isolde Marr', age: '30', role: 'cartographer' }, appearance: { face: 'CG-FACE square jaw', eyes: 'green' }, background: 'GE-BACKGROUND', goals: 'MERGED-GOALS' };
  s = scripted({ claude: { merge: merged } });
  r = await planAvatar('sea woman', { askOne: s.askOne, available: panesOnly, mode: 'merge' });
  assert(r.ok && r.method === 'merge' && r.winner === 'claude' && !s.calls.some((c) => c.kind === 'rank'), 'Claude merged (no vote needed)');
  assert(r.sources['appearance.face'] === 'chatgpt' && r.sources.background === 'gemini' && r.sources['identity.name'] === 'claude' && r.sources.goals === 'claude' && r.sources['identity.age'] === 'claude', 'each merged field credited to the pitch it came from word for word (else the merger)');
  assert(r.profile.appearance.skin.startsWith('GE-SKIN') && r.sources['appearance.skin'] === 'gemini', 'what the merge left empty is filled from the pitches');
  s = scripted({ claude: { mergeText: 'sorry, I cannot' } });
  r = await planAvatar('sea woman', { askOne: s.askOne, available: panesOnly, mode: 'merge' });
  assert(r.ok && r.method === 'vote' && s.calls.some((c) => c.kind === 'rank'), 'a failed merge falls back to the vote');

  console.log('\n== one AI down ==');
  s = scripted({ chatgpt: { fail: 'pitch' } });
  r = await planAvatar('x', { askOne: s.askOne, available: panesOnly });
  assert(r.ok && r.method === 'vote' && r.pitches.find((p) => p.who === 'chatgpt').error === 'BUSY' && r.pitches.filter((p) => p.profile).length === 2, 'two pitches, the third shows its error');
  s = scripted({ chatgpt: { pitchText: 'no json here' }, gemini: { fail: 'pitch' } });
  r = await planAvatar('x', { askOne: s.askOne, available: panesOnly });
  assert(r.ok && r.method === 'single' && r.winner === 'claude' && r.check && r.check.by === 'chatgpt', 'only one usable pitch → it is the profile, another AI checks it');
  s = scripted({ chatgpt: { fail: true }, claude: { fail: true }, gemini: { fail: true } });
  r = await planAvatar('x', { askOne: s.askOne, available: panesOnly });
  assert(!r.ok && r.error === 'NO_PITCH' && /None of the AIs/.test(r.message), 'no usable pitch → said plainly');

  console.log('\n== fewer than 2 AIs: one writes, another checks ==');
  s = scripted();
  r = await planAvatar({ text: 'a baker', keep: { profile: { identity: { name: 'KEEP-NAME' } }, sources: { 'identity.name': 'user' } } }, { askOne: s.askOne, available: (w) => w === 'claude' || w === 'local' });
  assert(r.ok && r.method === 'single' && r.winner === 'claude' && r.check.by === 'local', 'Claude writes, Alfred\'s local AI checks');
  assert(r.profile.identity.age === '33' && r.sources['identity.age'] === 'local' && r.check.ok === false && r.check.problems.length === 1 && r.check.fixed.includes('identity.age'), 'the checker\'s fixes are applied and credited');
  assert(r.profile.identity.name === 'KEEP-NAME' && r.sources['identity.name'] === 'user', 'a field the user already wrote on the avatar stays theirs (not even the checker changes it)');
  s = scripted();
  r = await planAvatar('a baker', { askOne: s.askOne, available: (w) => w === 'local' });
  assert(r.ok && r.winner === 'local' && r.check.by === null && /nobody checked/.test(r.check.note), 'only one AI → it writes, and the answer says nobody checked');
  r = await planAvatar('a baker', { askOne: s.askOne, available: () => false });
  assert(!r.ok && r.error === 'NO_AI' && /No AI could help: ChatGPT, Claude and Gemini aren't open/.test(r.message) && /local AI isn't answering/.test(r.message), 'no AI → NO_AI, each ticked AI named plainly');
  r = await planAvatar('a baker', { askOne: s.askOne, available: (w) => w === 'claude', ais: ['chatgpt', 'claude', 'gemini'] });
  assert(r.ok && r.winner === 'claude' && r.skipped.join() === 'chatgpt,gemini', 'ticked AIs that are down are listed in skipped (report #3), the one that is up still writes');
  assert(downMessage(['chatgpt', 'claude', 'gemini'], false) === "ChatGPT, Claude and Gemini aren't open — sign in to their panes, or turn on Alfred's local AI." && downMessage(['gemini'], true) === "Gemini isn't open — sign in to its pane." && downMessage([], false) === null, 'the down message names each AI in plain words');
  s = scripted();
  r = await planAvatar('a baker', { askOne: s.askOne, available: all, ais: ['gemini'] });
  assert(r.ok && r.winner === 'gemini' && r.check.by === null && s.calls.every((c) => c.who === 'gemini'), 'the user\'s choice of AIs is respected (only Gemini asked)');

  console.log('\n== cancel ==');
  const ctl = new AbortController(); ctl.abort();
  r = await planAvatar('x', { askOne: scripted().askOne, available: panesOnly, signal: ctl.signal });
  assert(!r.ok && r.error === 'CANCELLED', 'stopped');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
