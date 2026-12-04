'use strict';
// test/yt-autopilot.test.js — ✨ autofill, 🤖 Autopilot and 🗳 Round Table, through the REAL yt-main.js handlers (fake
// media + a fake uploader from test/fixtures/yt-fakes.js, scripted AI panes) and the REAL 🎩 Alfred (alfred.js with a
// fake LLM that makes the tool calls; his ctx.invoke calls the handlers with Alfred's own event, as alfred-main.js does):
//   • ✨ suggest → a full, valid set-up held to what is installed (voices, recipes, locks, fonts, the user's music);
//     the per-section preview (before → after); apply → a new channel through the tab's own handlers; improve one;
//   • 🤖 gating: Off = the "I will" card; Alfred cannot switch it on (the action does not exist for him and the
//     handler refuses his event); On = no card, logged (before → after, why), ↩ undo (settings, edit, drop, remake);
//     remove channel / connect still ask; the daily caps; the pre-upload checks still block (synthetic label, made for
//     kids, key facts, blocked facts); an uploaded video's undo = 🔒 set private (never deleted); notices;
//     ⏹ stop (the handler, the phone, and "stop" said to Alfred);
//   • 🗳 Round Table: 2 of 3 agree → done; 1 of 3 → not done + each vote logged; a title: proposals → each AI picks
//     among the others' (never its own); an AI down = no; fewer than 2 AIs → paused + notice; checks cannot be voted
//     away; autofill sections voted one by one.
// Run: node test/yt-autopilot.test.js
process.env.AUTOINJECTOR_YT_SCHEDULER = '0';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const fakes = require('./fixtures/yt-fakes');
const harness = require('./fixtures/yt-dom-harness');
const { createAlfred } = require('../alfred');
const { fakeLlm, toolCall, lastMsg } = require('./alfred-fakes');
const { createYtPhone } = require('../yt-phone');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-autopilot-'));

// ---- the fake uploader gets YouTube's videos.list / videos.update (for "set private")
const yreq = [];
const origCreate = fakes.upload.createYouTubeClient;
fakes.upload.createYouTubeClient = (o) => Object.assign(origCreate(o), {
  async request(method, t, opts = {}) {
    yreq.push({ method, t, query: opts.query, body: opts.body, call: opts.call });
    if (method === 'GET' && t === 'videos') return { ok: true, json: { items: [{ id: opts.query.id, status: { privacyStatus: 'private', publishAt: '2030-01-01T00:00:00Z', selfDeclaredMadeForKids: false, containsSyntheticMedia: true } }] } };
    if (method === 'PUT' && t === 'videos') return { ok: true, json: { id: opts.body.id } };
    return { ok: false, error: 'NOT_FAKED' };
  },
});
fakes.install(Module, { withUpload: true });
const { installYouTube } = require('../yt-main');

// ---- the AI panes: the pipeline's prompts (yt-fakes), ✨ suggestions (the harness) and 🗳 votes (scripted here)
const panel = { vote: { chatgpt: 'agree', claude: 'agree', gemini: 'agree' }, down: new Set(), proposals: {}, picks: {}, seen: [] };
let n = 0;
const askPane = async (site, text) => {
  n++; await tick(2);
  if (/panel of AIs/.test(text)) {
    panel.seen.push({ site, text });
    if (/"vote"/.test(text)) return { ok: true, text: JSON.stringify({ vote: panel.vote[site] || 'disagree', reason: `${site} thinks so` }) };
    if (/"proposal"/.test(text)) return { ok: true, text: JSON.stringify({ proposal: panel.proposals[site] || `${site} title`, reason: 'short' }) };
    if (/"pick"/.test(text)) { const want = panel.picks[site]; const lines = text.split('\n'); const line = lines.find((l) => want && l.includes(want)); return { ok: true, text: JSON.stringify({ pick: line ? line[0] : 'none', reason: 'best' }) }; }
  }
  const extra = harness.answerExtra(text);
  if (extra) return { ok: true, text: extra };
  return { ok: true, text: fakes.answerYouTubePrompt(text, n).replace(/"flagged_facts":\["[^"]*"\]/, '"flagged_facts":[]') };
};
const handlers = {};
const notices = [];
const MUSIC = path.join(TMP, 'music', 'abyss-theme.mp3');
fs.mkdirSync(path.dirname(MUSIC), { recursive: true }); fs.writeFileSync(MUSIC, 'ID3');
const app = installYouTube({
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => path.join(TMP, 'yt'), logEvent: () => {},
  broadcast: () => {}, askPane, paneProblem: (site) => (panel.down.has(site) ? { code: 'TURNED_OFF', say: 'off' } : null),
  mediaDeps: () => ({ ffmpegPath: fakes.FF }), openPath: async () => '',
  notice: (kind, key, text) => notices.push({ kind, key, text }),
  inventory: async () => ({ voices: ['en_US-amy-medium'], recipes: ['Deep blue'], locks: ['Captain Nova'], fonts: [], music: [MUSIC] }),
});
const USER = {}; // the tab's event
const ALFRED_EVENT = Object.freeze({ sender: { send: () => {} }, senderFrame: null, alfred: true }); // alfred-main.js's
const inv = (ch, p) => handlers[ch](USER, p || {});

(async () => {
  console.log('\n== ✨ suggest a set-up (scripted AIs) ==');
  let r = await inv('yt:autofill', { idea: 'a channel about deep-sea creatures for teens' });
  const sg = r.suggestion;
  assert(r.ok && sg && /^sg-/.test(sg.id) && sg.by && sg.reviewed_by && sg.reviewed_by !== sg.by, `a suggestion by the writer AI (${sg && sg.by}), checked by a second AI (${sg && sg.reviewed_by})`);
  const S = sg.suggestion;
  assert(['channel', 'profile', 'host', 'facts', 'content', 'extras', 'workflows', 'languages', 'insight', 'comments'].every((k) => S[k] !== undefined), 'every section is suggested: channel, profile, host, facts, content, extras, workflows, languages, insight, comments');
  assert(S.channel.voice === 'en_US-amy-medium' && S.channel.visual.recipe === 'Deep blue' && S.channel.visual.character_lock === 'Captain Nova', 'the voice / recipe / character lock are ones that exist here');
  assert(S.channel.music && S.channel.music.file === MUSIC, 'music: the user\'s own file, matched by name');
  assert(!S.extras.brand.font_file && sg.notes.some((x) => /font is not installed/.test(x)), 'a font that is not installed is left out (and said)');
  assert(S.channel.cadence.days.join() === '2,5' && S.channel.cadence.time === '18:00' && S.channel.made_for_kids === false && S.profile.about.rating === 'teens', 'days / time / made for kids / rating are clean values');
  assert(sg.diff.channel.some((x) => x.path === 'name' && x.before === '—' && x.after === 'Abyss Files') && sg.diff.host.some((x) => x.path === 'pictures') && sg.diff.facts.length === 1, 'the preview: per section, before → after (a new channel: before is —)');
  const bad = app.autofill.sanitize({ channel: { voice: 'nope-voice', meta_style: { category: '999' }, music: { file: 'stolen.mp3' } } }, { voices: ['a'], recipes: [], locks: [], fonts: [], music: [] }, null);
  assert(!bad.suggestion.channel.voice && !bad.suggestion.channel.music && !(bad.suggestion.channel.meta_style && bad.suggestion.channel.meta_style.category) && bad.notes.length === 2, 'made-up voice / category / music are dropped');
  r = await inv('yt:autofill-apply', { suggestion_id: sg.id });
  const cid = r.channel_id;
  let ch = app.store.getChannel(cid);
  assert(r.ok && ch && ch.name === 'Abyss Files' && ch.topics.length === 4 && ch.voice === 'en_US-amy-medium' && ch.music.file === MUSIC && ch.meta_style.category === '28', `applied: a new channel (${r.message})`);
  assert(ch.profile.about.tagline === 'The deep, decoded' && ch.profile.host.who === 'Nova, a submarine pilot' && ch.host.name === 'Nova' && ch.profile.facts.some((f) => /Lantern/.test(f.text)), 'profile, host and key facts are in');
  assert(ch.content.facts.block_unsupported === true && ch.content.pronunciation.words[0].word === 'isopod' && String(ch.brand.accent).toLowerCase() === '#11aaee' && ch.languages.targets.join() === 'es' && ch.insight.trends.propose === true && ch.comfy.use === 'current', 'content, brand, languages, insight, workflows are in');
  const eng = await inv('yt:engage-settings', { channel_id: cid });
  assert(eng.settings.comments.max_replies_per_day === 8 && eng.settings.comments.style === 'friendly', 'comment settings are in');
  assert(r.applied.some((x) => x.section === 'host' && !x.ok && /test pictures/i.test(x.message)), 'no Stable Diffusion here: the host test pictures are skipped and said plainly (not a failure of the rest)');
  r = await inv('yt:autofill', { channel_id: cid });
  assert(r.ok && Object.values(r.suggestion.diff).every((rows) => rows.length === 0 || rows.every((x) => x.before !== undefined)), 'a suggestion for an existing channel compares with what is saved');

  // the rest runs on a smaller channel with an episode in review and one on YouTube
  await inv('yt:connect', { clientId: 'test' });
  const c2 = (await inv('yt:channel-save', { channel: { name: 'Lighthouse Tales', niche: 'lighthouses', format: 'shorts', target_seconds: 40 } })).channel;
  for (const e of (await inv('yt:episodes', {})).episodes) await inv('yt:episode-step', { id: e.id, step: 'drop' });
  const mk = async (topic) => (await inv('yt:episode-make', { channel_id: c2.id, topic, wait: true })).episode.id;
  const ep1 = await mk('The keeper who vanished');
  const ep2 = await mk('The lamp that never went out');
  assert(app.store.getEpisode(ep1).state === 'review' && app.store.getEpisode(ep2).state === 'review', '(two episodes wait in review)');

  console.log('\n== 🎩 Alfred: Off = the card; he cannot switch it on ==');
  const q = [];
  const llm = await fakeLlm((body) => (lastMsg(body).role === 'tool' ? { content: `RESULT ${lastMsg(body).content}` } : q.shift() || { content: 'idle' }));
  const file = path.join(TMP, 'alfred.json');
  fs.writeFileSync(file, JSON.stringify({ enabled: true, brain: 'local', local: { endpoint: llm.base, model: 'fake' } }));
  const invoked = [];
  const alfred = createAlfred({ settingsFile: file, noTimers: true, ctx: { invoke: async (ch2, ...args) => { invoked.push(ch2); return handlers[ch2] ? handlers[ch2](ALFRED_EVENT, ...args) : { ok: false, error: 'NO_SUCH_CONTROL' }; } } });
  const doIt = async (action, args, why) => { q.push(toolCall('app_control', Object.assign({ action, args }, why ? { why } : {}))); return alfred.ask(`please ${action}`); };
  r = await doIt('yt.edit', { episode_id: ep1, meta: { title: 'The keeper vanished' } });
  assert(r.type === 'confirm' && app.store.getEpisode(ep1).meta.title !== 'The keeper vanished', 'Off: his change shows the "I will" card and nothing is done yet');
  await alfred.reject(r.card.id);
  r = await doIt('yt.autopilot_set', { channel_id: c2.id, mode: 'autopilot' });
  assert(!r.type || r.type !== 'confirm', 'there is no app_control action to switch Autopilot on');
  r = await handlers['yt:autopilot-set'](ALFRED_EVENT, { channel_id: c2.id, mode: 'autopilot' });
  assert(r.ok === false && r.error === 'USER_ONLY' && (await inv('yt:autopilot', { channel_id: c2.id })).channels[0].mode === 'off', 'yt:autopilot-set refuses a call that comes from Alfred (USER_ONLY) — the mode stays Off');
  r = await doIt('yt.channel_save', { id: c2.id, settings: { autopilot: { mode: 'autopilot' } } });
  if (r.type === 'confirm') await alfred.confirm(r.card.id);
  assert((await inv('yt:autopilot', { channel_id: c2.id })).channels[0].mode === 'off', 'and the channel settings cannot carry the mode (it lives in its own file)');

  console.log('\n== 🤖 On: no card, logged, undo ==');
  r = await inv('yt:autopilot-set', { channel_id: c2.id, mode: 'autopilot', caps: { remakes_per_day: 1, uploads_per_day: 1, replies_per_day: 0 } });
  assert(r.ok && r.settings.mode === 'autopilot', 'the user switches 🤖 Autopilot on (with limits)');
  invoked.length = 0;
  r = await doIt('yt.edit', { episode_id: ep1, meta: { title: 'The keeper vanished' } }, 'shorter titles do better on this channel');
  assert(r.type !== 'confirm' && app.store.getEpisode(ep1).meta.title === 'The keeper vanished' && invoked.includes('yt:autopilot-run'), 'On: the edit runs at once, without a card, through the autopilot');
  let log = (await inv('yt:autopilot', { channel_id: c2.id })).log;
  let e = log.find((x) => x.action === 'yt.edit');
  assert(e && e.outcome === 'done' && e.why === 'shorter titles do better on this channel' && e.changes.some((x) => x.path === 'meta.title' && x.after === 'The keeper vanished') && e.undo.can, 'the activity log: what changed (before → after), why, ↩ undo offered');
  r = await inv('yt:autopilot-undo', { channel_id: c2.id, entry_id: e.id });
  assert(r.ok && app.store.getEpisode(ep1).meta.title !== 'The keeper vanished', '↩ Undo: the title is back');
  r = await doIt('yt.channel_save', { id: c2.id, settings: { tone: 'spooky but kind' } });
  assert(r.type !== 'confirm' && app.store.getChannel(c2.id).tone === 'spooky but kind', 'a settings change runs on Autopilot');
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log.find((x) => x.action === 'yt.channel_save');
  r = await inv('yt:autopilot-undo', { channel_id: c2.id, entry_id: e.id });
  assert(r.ok && app.store.getChannel(c2.id).tone === '', '↩ Undo of a settings change: the channel as it was');
  r = await doIt('yt.drop', { episode_id: ep2 });
  assert(app.store.getEpisode(ep2).state === 'dropped', 'drop runs on Autopilot');
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log.find((x) => x.action === 'yt.drop');
  r = await inv('yt:autopilot-undo', { channel_id: c2.id, entry_id: e.id });
  assert(r.ok && app.store.getEpisode(ep2).state === 'review', '↩ Undo of a drop: back in review');
  const oldThumb = fs.readFileSync(app.store.getEpisode(ep2).files.thumbnail);
  r = await doIt('yt.remake', { episode_id: ep2, part: 'thumbnail' });
  await tick(50); for (let i = 0; i < 200 && app.pipeline.isBusy(ep2); i++) await tick(50);
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log.find((x) => x.action === 'yt.remake');
  assert(e && e.outcome === 'done' && e.undo.can, 'a remake runs on Autopilot (logged, undo offered)');
  r = await doIt('yt.remake', { episode_id: ep2, part: 'metadata' });
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log[0];
  assert(e.outcome === 'cap' && /limit of 1 remakes/.test(e.message), 'the daily cap: a second remake is not done (logged)');
  r = await inv('yt:autopilot-undo', { channel_id: c2.id, entry_id: (await inv('yt:autopilot', { channel_id: c2.id })).log.find((x) => x.action === 'yt.remake' && x.outcome === 'done').id });
  assert(r.ok && Buffer.compare(fs.readFileSync(app.store.getEpisode(ep2).files.thumbnail), oldThumb) === 0 && app.store.getEpisode(ep2).state === 'review', '↩ Undo of a remake: the old files and the episode as it was');
  r = await doIt('yt.comment_post', { episode_id: ep1, kind: 'reply', reply_id: 'r-1' });
  assert((await inv('yt:autopilot', { channel_id: c2.id })).log[0].outcome === 'cap', 'replies a day = 0: no reply is posted');
  r = await doIt('yt.channel_remove', { channel_id: c2.id });
  assert(r.type === 'confirm', 'Remove channel still asks first on Autopilot');
  await alfred.reject(r.card.id);
  r = await doIt('yt.connect', {});
  assert(r.type === 'confirm', 'connecting YouTube still asks first');
  await alfred.reject(r.card.id);

  console.log('\n== the checks still block; approve, publish notice, set private ==');
  await inv('yt:episode-step', { id: ep1, step: 'edit', meta: { syntheticMedia: false } });
  r = await doIt('yt.approve', { episode_id: ep1 });
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log[0];
  assert(e.outcome === 'blocked' && e.codes.includes('SYNTHETIC_OFF') && app.store.getEpisode(ep1).state === 'review', 'synthetic label off → not approved (blocked, logged)');
  await inv('yt:episode-step', { id: ep1, step: 'edit', meta: { syntheticMedia: true, madeForKids: true } });
  r = await doIt('yt.approve', { episode_id: ep1 });
  assert((await inv('yt:autopilot', { channel_id: c2.id })).log[0].codes.includes('KIDS_MISMATCH'), '"made for kids" different from the channel → blocked');
  await inv('yt:episode-step', { id: ep1, step: 'edit', meta: { madeForKids: false } });
  app.store.updateEpisode(ep1, (x) => { x.continuity = { items: [{ fact: 'Nova is 7', says: 'Nova is 9', code: 'AI' }] }; return x; });
  const guardKF = require('../yt-autopilot').guard(app.store.getEpisode(ep1), app.store.getChannel(c2.id), { problems: [] });
  assert(guardKF.some((x) => x.code === 'KEY_FACTS'), 'a key-fact contradiction blocks');
  app.store.updateEpisode(ep1, (x) => { x.continuity = null; return x; });
  const blockCh = Object.assign({}, app.store.getChannel(c2.id), { content: { facts: { block: true } } });
  assert(require('../yt-autopilot').guard(Object.assign({}, app.store.getEpisode(ep1), { facts: { claims: [{ verdict: 'unsupported' }] } }), blockCh, { problems: [] }).some((x) => x.code === 'FACTS_BLOCKED'), 'an unsupported fact with "block" blocks');
  notices.length = 0;
  r = await doIt('yt.approve', { episode_id: ep1 });
  let epA = null; for (let i = 0; i < 200; i++) { epA = app.store.getEpisode(ep1); if (epA.youtube && epA.youtube.video_id) break; await tick(50); }
  assert(epA.youtube && epA.youtube.video_id && epA.approved_by === 'alfred', `all checks pass → approved by Alfred and uploaded (${epA.state})`);
  await tick(100);
  log = (await inv('yt:autopilot', { channel_id: c2.id })).log;
  assert(log.some((x) => /Uploaded|Published/.test(x.title)) && notices.some((x) => x.kind === 'autopilot' && /🤖/.test(x.text) && /youtu/.test(x.text)), 'the upload is in the log and Alfred tells the user (with the link)');
  await inv('yt:episode-step', { id: ep2, step: 'edit', meta: { syntheticMedia: true, madeForKids: false } });
  r = await doIt('yt.approve', { episode_id: ep2 });
  assert((await inv('yt:autopilot', { channel_id: c2.id })).log[0].outcome === 'cap' && app.store.getEpisode(ep2).state === 'review', 'uploads a day = 1: the second one waits (cap)');
  e = log.find((x) => x.action === 'yt.approve' && x.outcome === 'done');
  r = await inv('yt:autopilot-undo', { channel_id: c2.id, entry_id: e.id });
  assert(r.ok === false && r.error === 'UPLOADED' && r.can_private, 'undo of an uploaded video: offers "set private" (never delete)');
  r = await inv('yt:autopilot-undo', { channel_id: c2.id, entry_id: e.id, private: true });
  assert(r.ok && yreq.some((x) => x.method === 'PUT' && x.body.status.privacyStatus === 'private' && !x.body.status.publishAt) && !yreq.some((x) => x.method === 'DELETE'), '🔒 set private: videos.update status private (and no delete call at all)');

  console.log('\n== 📱 the phone and ⏹ stop ==');
  const phone = createYtPhone({ call: (ch2, p) => inv(ch2, p), has: (ch2) => !!handlers[ch2], key: () => 'k', log: () => {} });
  const pv = await phone.view();
  assert(pv.autopilot && pv.autopilot.any_on && pv.autopilot.log.length && pv.autopilot.channels[0].mode === '🤖 Autopilot', 'the phone sees which channel is on and the activity log');
  r = await phone.act({ action: 'autopilot_stop' });
  assert(r.ok && (await inv('yt:autopilot', { channel_id: c2.id })).channels[0].mode === 'off', '⏹ from the phone: Autopilot is off');
  await inv('yt:autopilot-set', { channel_id: c2.id, mode: 'autopilot' });
  r = await alfred.ask('stop');
  assert(r.ok && /Stopped/.test(r.text) && (await inv('yt:autopilot', { channel_id: c2.id })).channels[0].mode === 'off', `saying "stop" to Alfred stops it at once (${r.text})`);
  r = await doIt('yt.edit', { episode_id: ep2, meta: { title: 'After the stop' } });
  assert(r.type === 'confirm', 'after ⏹ his changes ask first again');
  await alfred.reject(r.card.id);

  console.log('\n== 🎩 "set up a channel about X and run it" ==');
  q.push(toolCall('app_control', { action: 'yt.suggest', args: { idea: 'a channel about lighthouses of the world' }, why: 'the user asked for a channel' }));
  r = await alfred.ask('set up a channel about lighthouses of the world and run it');
  assert(r.type === 'confirm', 'a new channel\'s suggestion asks first (it is not on Autopilot yet)');
  r = await alfred.confirm(r.card.id);
  const sgId = (/sg-[a-z0-9]+/.exec(JSON.stringify(llm.requests[llm.requests.length - 1].body.messages.slice(-1))) || [])[0];
  assert(!!sgId, `the suggestion comes back to his AI (${sgId})`);
  q.push(toolCall('app_control', { action: 'yt.autofill_apply', args: { suggestion_id: sgId, pictures: false } }));
  r = await alfred.ask('yes, make it');
  assert(r.type === 'confirm', 'making the new channel asks first');
  r = await alfred.confirm(r.card.id);
  const last = JSON.stringify(llm.requests[llm.requests.length - 1].body.messages.slice(-1));
  assert(/switch 🤖 Autopilot/.test(last) && /only you can/.test(last), 'the result tells him what to ask the user once: switch Autopilot on (only they can) — and to connect YouTube when it is not');

  console.log('\n== 🗳 Round Table ==');
  await inv('yt:autopilot-set', { channel_id: c2.id, mode: 'roundtable', caps: { ai_calls_per_day: 500 } });
  const when = new Date(Date.now() + 5 * 86400000).toISOString();
  panel.vote = { chatgpt: 'disagree', claude: 'agree', gemini: 'agree' };
  r = await doIt('yt.schedule', { episode_id: ep2, publish_at: when });
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log[0];
  assert(r.type !== 'confirm' && app.store.getEpisode(ep2).publish_at === when && e.outcome === 'done' && e.votes.length === 3 && e.votes.filter((v) => v.vote === 'agree').length === 2, '2 of 3 agree → Alfred does it, no card; the votes are logged');
  const later = new Date(Date.now() + 6 * 86400000).toISOString();
  panel.vote = { chatgpt: 'disagree', claude: 'agree', gemini: 'disagree' };
  r = await doIt('yt.schedule', { episode_id: ep2, publish_at: later });
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log[0];
  assert(app.store.getEpisode(ep2).publish_at === when && e.outcome === 'no-agreement' && e.votes.every((v) => v.reason) && /only 1 of 3/.test(e.message), '1 of 3 → not done; logged "no agreement" with each AI\'s vote and reason');
  const votePrompts = panel.seen.filter((x) => /"vote"/.test(x.text));
  assert(votePrompts.length >= 6 && votePrompts.every((x) => !/thinks so/.test(x.text)), 'blind: no AI\'s question carries another AI\'s answer');
  panel.down.add('gemini'); panel.vote = { chatgpt: 'disagree', claude: 'agree', gemini: 'agree' };
  r = await doIt('yt.schedule', { episode_id: ep2, publish_at: later });
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log[0];
  assert(app.store.getEpisode(ep2).publish_at === when && e.outcome === 'no-agreement' && e.votes.find((v) => v.who === 'gemini').error === 'NOT_AVAILABLE', 'an AI that is down counts as no (claude yes + chatgpt no + gemini down → not done)');
  panel.down.add('chatgpt'); notices.length = 0;
  r = await doIt('yt.schedule', { episode_id: ep2, publish_at: later });
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log[0];
  assert(e.outcome === 'paused' && app.store.getEpisode(ep2).publish_at === when && notices.some((x) => /paused/.test(x.text)), 'fewer than 2 AIs available → paused, nothing changes, the user is told');
  panel.down.clear();
  // a title: proposals, then each AI picks among the OTHERS' proposals
  panel.proposals = { chatgpt: 'Lost Keeper of Ruin Rock', claude: 'The Night the Light Died', gemini: 'Where Did the Keeper Go?' };
  panel.picks = { chatgpt: 'The Night the Light Died', gemini: 'The Night the Light Died', claude: 'Where Did the Keeper Go?' };
  panel.seen.length = 0;
  r = await doIt('yt.edit', { episode_id: ep2, meta: { title: 'Alfred\'s own title' } });
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log[0];
  const pickPrompts = panel.seen.filter((x) => /"pick"/.test(x.text));
  assert(app.store.getEpisode(ep2).meta.title === 'The Night the Light Died' && e.proposals.length === 4 && e.outcome === 'done', 'a title: every AI proposes one (Alfred\'s too), 2 pick the same → that title');
  assert(pickPrompts.length === 3 && pickPrompts.every((x) => !x.text.includes(panel.proposals[x.site])), 'each AI picks among the others\' proposals, never its own');
  panel.picks = { chatgpt: 'Where Did the Keeper Go?', gemini: 'Lost Keeper of Ruin Rock', claude: 'Lost Keeper of Ruin Rock' };
  panel.proposals = { chatgpt: 'Lost Keeper of Ruin Rock', claude: 'Another One', gemini: 'Where Did the Keeper Go?' };
  r = await doIt('yt.edit', { episode_id: ep2, meta: { title: 'X' } });
  assert(app.store.getEpisode(ep2).meta.title === 'Lost Keeper of Ruin Rock', '(a second title vote: the two-vote winner)');
  panel.picks = { chatgpt: 'Where Did the Keeper Go?', gemini: 'Lost Keeper of Ruin Rock', claude: 'nothing' };
  r = await doIt('yt.edit', { episode_id: ep2, meta: { title: 'Y' } });
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log[0];
  assert(app.store.getEpisode(ep2).meta.title === 'Lost Keeper of Ruin Rock' && e.outcome === 'no-agreement', 'no two AIs pick the same → the title stays as it is');
  // a topic: the same proposals → pick; no agreement → no episode is started
  panel.proposals = { chatgpt: 'The lighthouse built on a shipwreck', claude: 'Keepers who lived on rocks', gemini: 'The ghost light of Point Lobos' };
  panel.picks = { chatgpt: 'The ghost light of Point Lobos', claude: 'The ghost light of Point Lobos', gemini: 'Keepers who lived on rocks' };
  const nBefore = app.store.listEpisodes({ channel_id: c2.id }).length;
  r = await doIt('yt.make', { channel_id: c2.id, topic: 'Alfred\'s topic idea' });
  await tick(100);
  const made = app.store.listEpisodes({ channel_id: c2.id });
  assert(made.length === nBefore + 1 && made.some((x) => x.topic === 'The ghost light of Point Lobos'), 'a topic: proposals → the two-vote pick is the new episode\'s topic');
  for (const x of made) if (app.pipeline.isBusy(x.id)) app.pipeline.cancel(x.id);
  panel.picks = { chatgpt: 'Keepers who lived on rocks', claude: 'The lighthouse built on a shipwreck', gemini: 'nothing' };
  r = await doIt('yt.make', { channel_id: c2.id, topic: 'Another idea' });
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log[0];
  assert(app.store.listEpisodes({ channel_id: c2.id }).length === nBefore + 1 && e.outcome === 'no-agreement' && /no episode was started/.test(e.message), 'no agreement on a topic → no episode is started (the next slot tries again)');
  // checks cannot be voted away
  await inv('yt:episode-step', { id: ep2, step: 'edit', meta: { syntheticMedia: false } });
  panel.vote = { chatgpt: 'agree', claude: 'agree', gemini: 'agree' }; panel.seen.length = 0;
  await inv('yt:autopilot-set', { channel_id: c2.id, caps: { uploads_per_day: 3 } });
  r = await doIt('yt.approve', { episode_id: ep2 });
  e = (await inv('yt:autopilot', { channel_id: c2.id })).log[0];
  assert(e.outcome === 'blocked' && panel.seen.length === 0 && app.store.getEpisode(ep2).state === 'review', 'all three would agree, but the synthetic label is off → blocked before any vote');
  // autofill in Round Table: each section voted on
  const sg2 = (await inv('yt:autofill', { channel_id: c2.id })).suggestion;
  panel.seen.length = 0;
  let k = 0;
  const realVote = panel.vote;
  panel.vote = new Proxy({}, { get: (_t, site) => { void site; k++; return k <= 3 ? 'agree' : 'disagree'; } }); // the first section (channel) agreed, the rest not
  const before = app.store.getChannel(c2.id);
  r = await doIt('yt.autofill_apply', { suggestion_id: sg2.id });
  const after = app.store.getChannel(c2.id);
  log = (await inv('yt:autopilot', { channel_id: c2.id })).log;
  assert(after.name === 'Abyss Files' && JSON.stringify(after.profile.about) === JSON.stringify(before.profile.about) && log.some((x) => x.outcome === 'no-agreement' && /“profile”/.test(x.message)) && log.find((x) => x.action === 'yt.autofill_apply' && x.outcome === 'done').sections.join() === 'channel', 'autofill: each section is voted on — only the agreed one (channel) is applied');
  panel.vote = realVote;
  r = await handlers['yt:autopilot-set'](ALFRED_EVENT, { channel_id: c2.id, mode: 'off' });
  assert(r.error === 'USER_ONLY', 'the mode switch is user-only (also for switching modes)');

  console.log(`\n${passed} passed, ${failed} failed`);
  await llm.close();
  try { app.stop(); } catch (_) {}
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
