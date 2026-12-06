'use strict';
// test/av-alive.test.js — ✨ the alive part of 🧑‍🎨 Avatars (av-alive.js) through av-main.js's real installAvatars on a
// fake ipcMain: 18 a voice (choose, ▶ sample with the voice card's line / an AI's line, follows into a 📺 channel it
// hosts: an empty channel voice filled, a channel's own voice only when ticked), 19 the talking clip (real ffmpeg when
// this machine has it: an animated clip + the voice, and the still-picture fallback, said honestly — no lip-sync),
// 20 Round Table picks (a contact sheet attached, 2+ agree → ⭐, no agreement → nothing, never its own pitch, fewer
// than 2 AIs → said), 21 cards (the user's words win, AI fills gaps, SVG escaped, PNG through drawPicture),
// 22 short story spark (each AI pitches, "Make it in Akọwe": new short-story book, the cast, ⚡ started) and logs
// without text. Run: node test/av-alive.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { execFileSync } = require('child_process');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(25); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-alive-'));
const FFMPEG = (() => { for (const p of [process.env.AUTOINJECTOR_FFMPEG, '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg']) { try { if (p && fs.statSync(p).isFile()) return p; } catch (_) {} } return null; })();
if (FFMPEG) process.env.AUTOINJECTOR_FFMPEG = FFMPEG; else process.env.AUTOINJECTOR_FFMPEG = 'none';
function png(name, color = 'red') {
  const p = path.join(TMP, name);
  if (FFMPEG) execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=96x128`, '-frames:v', '1', p]);
  else fs.writeFileSync(p, Buffer.from('89504e470d0a1a0a', 'hex'));
  return p;
}
function wav(seconds = 1.2, rate = 16000) {
  const n = Math.round(seconds * rate); const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin(i / 8)), 44 + i * 2);
  return b;
}

// ---- stand-ins: av-use (animate, toBook), the voice engine, the panes, Akọwe, YouTube
const useCalls = [];
let animateOk = true;
const fakeUse = {
  animate: async (a, renderId, o) => {
    useCalls.push(['animate', renderId, o.seconds]);
    if (!animateOk) return { ok: false, error: 'NO_VIDEO', message: 'Set up 🎬 Video first.' };
    const p = path.join(TMP, `anim-${useCalls.length}.mp4`);
    if (FFMPEG) execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=96x128:d=1:r=8', '-pix_fmt', 'yuv420p', p]); else fs.writeFileSync(p, 'mp4');
    return { ok: true, path: p };
  },
  toBook: async (a, o) => { useCalls.push(['book', o.pid, a.id]); return { ok: true, rid: `char-${a.id.slice(-4)}`, label: 'x' }; },
};
const origLoad = Module._load;
Module._load = function (request, parent) {
  if (parent && /av-main\.js$/.test(parent.filename || '')) {
    if (request === './av-use') return fakeUse;
    if (request === './av-look') { const e = new Error("Cannot find module './av-look'"); e.code = 'MODULE_NOT_FOUND'; throw e; }
  }
  return origLoad.apply(this, arguments);
};
const { installAvatars } = require('../av-main');
const alive = require('../av-alive');

const synthCalls = [];
const voiceProvider = { getSettings: () => ({ engine: 'piper', kokoroDevice: 'cpu' }), synthesize: async (text, o) => { synthCalls.push({ text, o }); return { ok: true, audio: wav().toString('base64'), mime: 'audio/wav', voice: o.voice || '', engine: o.engine || 'piper' }; } };
const askLog = [];
let paneMode = 'agree';
async function askPane(site, text, o) {
  askLog.push({ site, attach: o && o.attach, text });
  if (/ONE short line of speech/.test(text)) return { ok: true, text: JSON.stringify({ line: `AI-LINE from ${site}` }) };
  if (/contact sheet/.test(text)) {
    const pick = paneMode === 'agree' ? (site === 'gemini' ? 'A' : 'B') : { chatgpt: 'A', claude: 'B', gemini: 'C' }[site];
    return { ok: true, text: JSON.stringify({ pick, reason: `${site} likes it` }) };
  }
  if (/pitched a full profile/.test(text)) return { ok: true, text: JSON.stringify({ pick: 'A', reason: 'vivid' }) };
  if (/collectible trading card|profile card/.test(text)) return { ok: true, text: JSON.stringify({ tagline: 'AI TAGLINE', stats: [{ label: 'Nerve', value: 12 }, { label: 'Grit', value: 7 }, { label: 'Luck', value: 2 }], quote: 'AI QUOTE' }) };
  if (/Pitch ONE short story/.test(text)) return site === 'gemini' ? { ok: false, error: 'BUSY' } : { ok: true, text: JSON.stringify({ title: `The ${site} Tide`, logline: 'a storm', idea: `IDEA by ${site}`, genre: 'mystery', tone: 'quiet' }) };
  return { ok: false, error: 'NO' };
}
const channels = { 'ch-1': { voice: '' }, 'ch-2': { voice: 'en_US-amy-medium' } };
const ytCalls = [];
const yt = { call: async (ch, p) => {
  ytCalls.push([ch, p]);
  if (ch === 'yt:profile') return channels[p.channel_id] ? { ok: true, name: `Channel ${p.channel_id}`, voice: channels[p.channel_id].voice } : { ok: false };
  if (ch === 'yt:profile-save') { channels[p.channel_id].voice = p.voice; return { ok: true }; }
  return { ok: false };
} };
const akowe = [];
async function akoweApi(m, p, body) {
  akowe.push([m, p, body]);
  if (m === 'POST' && p === '/api/projects') return { status: 201, json: { project_id: 'p-story' } };
  if (m === 'POST' && p === '/api/autobook') return { status: 202, json: { id: 'run-1' } };
  return { status: 404 };
}
const drawn = [];
let panes = ['chatgpt', 'claude', 'gemini'];
function install(root, extra = {}) {
  const handlers = {}; const events = []; const logs = [];
  installAvatars(Object.assign({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, root: () => root,
    logEvent: (k, d) => logs.push(JSON.stringify([k, d])), broadcast: (ch, p) => events.push(Object.assign({ ch }, p)),
    askPane, paneProblem: (s) => (panes.includes(s) ? null : { code: 'NO' }),
    akoweApi, yt: () => yt,
    mediaDeps: () => ({ voice: voiceProvider, ffmpegPath: FFMPEG }),
    voiceNames: () => ['en_GB-cori-high', 'en_US-amy-medium'],
    drawPicture: async (b) => { drawn.push(b); return { ok: true, imageBase64: Buffer.from('PNGDATA').toString('base64') }; },
  }, extra));
  return { handlers, call: (ch, p) => handlers[ch]({}, p || {}), events, logs };
}
const jobEnd = (call, job) => until(async () => { const x = await call('av:plan-status', { job }); return x.state && x.state !== 'running' ? x : null; }, 60000);

(async () => {
  const CH = ['av:voices', 'av:voice-set', 'av:voice-sample', 'av:talk', 'av:picks', 'av:card', 'av:story-spark', 'av:story-make', 'av:alive'];
  const root = path.join(TMP, 'lib');
  const { handlers, call, events, logs } = install(root);
  for (const ch of CH) assert(typeof handlers[ch] === 'function', `${ch} is registered by av-main (av-alive installed)`);

  let r = await call('av:save', { name: 'Mara', profile: { identity: { name: 'Mara', role: 'lighthouse keeper', origin: 'Salt Bay' }, traits: ['stubborn', 'dry humour', 'kind to gulls'], voice: { samples: ['The lamp stays lit. <That> is the job & more.'] } } });
  const id = r.avatar.id;
  r = await call('av:save', { name: 'Bram', profile: { identity: { name: 'Bram' } } });
  const id2 = r.avatar.id;

  console.log('\n== 18 🗣 a voice ==');
  r = await call('av:voices', { id });
  assert(r.ok && r.piper.length === 2 && r.piper[0].label.includes('Cori') && r.kokoro.length > 5 && r.choice === null && r.hosts.length === 0, 'av:voices: the downloaded voices (with plain labels), Kokoro voices, no choice yet');
  assert((await call('av:voice-sample', { id })).error === 'NEED_VOICE', 'a sample before any voice → NEED_VOICE');
  assert((await call('av:voice-set', { id, engine: 'piper' })).error === 'NEED_VOICE', 'piper without a voice → NEED_VOICE');
  assert((await call('av:voice-set', { id, engine: 'piper', voice: '../../evil' })).error === 'BAD_VOICE', 'a bad voice name is refused');
  r = await call('av:voice-set', { id, engine: 'piper', voice: 'en_GB-cori-high' });
  assert(r.ok && r.voice.voice === 'en_GB-cori-high' && r.alive.voice.voice === 'en_GB-cori-high', 'av:voice-set saves the voice next to the avatar');
  assert(fs.existsSync(path.join(root, id, 'alive.json')) && !JSON.parse(fs.readFileSync(path.join(root, id, 'avatar.json'), 'utf8')).voice_choice, 'kept in alive.json, avatar.json untouched');
  r = await call('av:voice-sample', { id });
  assert(r.ok && r.by === 'user' && /lamp stays lit/.test(r.line) && r.audio && fs.existsSync(r.path) && synthCalls.slice(-1)[0].o.voice === 'en_GB-cori-high', '▶ sample: the voice card\'s own line, read with the chosen voice, a WAV saved');
  r = await call('av:voice-sample', { id, ai: true });
  assert(r.ok && /^AI-LINE/.test(r.line) && r.by !== 'user' && r.by_label, '▶ sample with ✍ an AI writes it: a line in their voice, credited to that AI');
  const sampleAsk = askLog.filter((x) => /ONE short line/.test(x.text)).pop();
  assert(sampleAsk && /lighthouse keeper/.test(sampleAsk.text) && /Sample lines/.test(sampleAsk.text), 'the AI got the avatar\'s profile and voice card');
  r = await call('av:voice-sample', { id, line: 'My own words.', engine: 'kokoro', kokoro_voice: 'bf_emma' });
  assert(r.ok && r.line === 'My own words.' && synthCalls.slice(-1)[0].o.engine === 'kokoro' && synthCalls.slice(-1)[0].o.kokoroVoice === 'bf_emma', 'try another voice (Kokoro) before saving it; the user\'s line as written');
  assert((await call('av:voices', { id })).choice.voice === 'en_GB-cori-high', '…trying did not change the saved voice');

  // the voice follows into the 📺 channels it hosts
  const store = require('../av-store').createAvStore({ root });
  store.addUse(id, { kind: 'youtube', ref: 'ch-1', label: 'Night Tales' });
  store.addUse(id, { kind: 'youtube', ref: 'ch-2', label: 'Day Tales' });
  // (a second store on the same folder does not reach av-main's listener; voice-set walks the hosts itself)
  r = await call('av:voice-set', { id, engine: 'piper', voice: 'en_GB-cori-high', preview: true });
  assert(r.ok && r.preview && r.youtube.find((x) => x.channel_id === 'ch-1').action === 'fill' && r.youtube.find((x) => x.channel_id === 'ch-2').action === 'diff' && channels['ch-1'].voice === '', 'preview: the empty channel would be filled, the channel with its own voice is a diff; nothing changed');
  r = await call('av:voice-set', { id, engine: 'piper', voice: 'en_GB-cori-high' });
  assert(r.ok && channels['ch-1'].voice === 'en_GB-cori-high' && channels['ch-2'].voice === 'en_US-amy-medium' && /tick it to change/.test(r.message), 'the empty channel narrates with it now; the channel\'s own voice is kept');
  r = await call('av:voice-set', { id, engine: 'piper', voice: 'en_GB-cori-high', youtube_apply: ['ch-2'] });
  assert(r.ok && channels['ch-2'].voice === 'en_GB-cori-high' && r.youtube.find((x) => x.channel_id === 'ch-2').action === 'changed', 'ticked → that channel changes too');
  // a new host later: the avatar's store change → the voice follows by itself (av-main's own store)
  channels['ch-3'] = { voice: '' };
  const H = install(root); // a second install on the same folder: its store's change events drive the follow
  await H.call('av:voice-set', { id, engine: 'piper', voice: 'en_GB-cori-high' });
  fs.writeFileSync(path.join(root, id, 'avatar.json'), JSON.stringify(Object.assign(JSON.parse(fs.readFileSync(path.join(root, id, 'avatar.json'), 'utf8')), { used_in: [{ kind: 'youtube', ref: 'ch-3', label: 'New', at: '' }] })));
  await H.call('av:save', { id, name: 'Mara' });
  assert(await until(() => channels['ch-3'].voice === 'en_GB-cori-high', 3000), 'when the avatar becomes a new channel\'s host, a channel without a voice gets the avatar\'s voice by itself');

  console.log('\n== 19 🎬 talking clip ==');
  assert((await call('av:talk', { id: id2 })).error === 'NEED_VOICE', 'no voice → NEED_VOICE');
  assert((await call('av:talk', { id })).error === 'NO_PICTURE', 'no picture → NO_PICTURE');
  const r1 = store.addRender(id, { path: png('r1.png', 'red'), outfit: 'raincoat' }).render;
  const r2 = store.addRender(id, { path: png('r2.png', 'blue'), outfit: 'jumper' }).render;
  const r3 = store.addRender(id, { path: png('r3.png', 'green'), outfit: 'dress' }).render;
  if (FFMPEG) {
    r = await call('av:talk', { id, render_id: r2.id, line: 'Storm is coming.' });
    assert(r.ok && r.started && r.job, 'av:talk returns a job');
    let end = await jobEnd(call, r.job);
    assert(end && end.result.ok && fs.existsSync(end.result.clip.path) && end.result.clip.motion === 'picture-model' && end.result.clip.lip_sync === false && /no lip-sync/.test(end.result.message), 'an animated picture + the voice, made with ffmpeg; the result says plainly: not lip-sync');
    const probe = execFileSync(FFMPEG.replace(/ffmpeg$/, 'ffprobe'), ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', end.result.clip.path]).toString();
    assert(/video/.test(probe) && /audio/.test(probe), 'the clip has a picture track and a sound track');
    assert(useCalls.some((c) => c[0] === 'animate' && c[1] === r2.id && c[2] >= 2), 'the chosen picture was animated for about as long as the line');
    const steps = events.filter((e) => e.type === 'talk' && e.state === 'running').map((e) => e.step);
    assert(['writing the line', 'speaking', 'animating', 'mixing'].every((s) => steps.includes(s)), `progress steps (${steps.join(', ')})`);
    animateOk = false;
    r = await call('av:talk', { id, wait: true });
    assert(r.ok && r.clip.motion === 'still' && /still picture with the voice/.test(r.message) && /lamp stays lit/.test(r.clip.line), 'without 🎬 Video: the still picture with the voice, said so; the line from the voice card');
    animateOk = true;
    r = await call('av:alive', { id });
    assert(r.ok && r.alive.clips.length === 2 && r.alive.clips[0].path_url.startsWith('file:'), 'av:alive lists the clips (newest first, with links)');
    assert((await call('av:get', { id })).avatar.used_in.some((u) => u.kind === 'video'), 'the clip is recorded in used_in');
  } else console.log('  (no ffmpeg on this machine: the clip and contact-sheet steps are checked for the plain NO_FFMPEG answer only)');
  if (!FFMPEG) assert((await call('av:talk', { id })).error === 'NO_FFMPEG', 'no ffmpeg → said plainly');

  console.log('\n== 20 🗳 Round Table picks ==');
  if (FFMPEG) {
    r = await call('av:picks', { id, what: 'renders', render_ids: [r1.id, r2.id, r3.id], wait: true });
    const sheetAsks = askLog.filter((x) => /contact sheet/.test(x.text));
    assert(r.ok && r.picks.agreed && r.picks.winner === r2.id && /⭐/.test(r.message) && /2 of 3/.test(r.message), '2 of 3 picked B → B is ⭐');
    assert(sheetAsks.length === 3 && sheetAsks.every((x) => x.attach && fs.existsSync(x.attach)) && /A, B, C/.test(sheetAsks[0].text), 'each AI got the contact sheet attached, lettered A, B, C');
    r = await call('av:alive', { id });
    assert(r.alive.stars[r2.id] && r.alive.stars[r2.id].votes === 2 && r.alive.picks[0].votes.length === 3, 'the star and the votes are saved');
    paneMode = 'split';
    r = await call('av:picks', { id, what: 'renders', render_ids: [r1.id, r2.id, r3.id], wait: true });
    assert(r.ok && !r.picks.agreed && /did not agree/.test(r.message) && Object.keys((await call('av:alive', { id })).alive.stars).length === 1, 'no two agree → nothing new is marked');
    paneMode = 'agree';
  }
  assert((await call('av:picks', { id, what: 'renders', render_ids: [r1.id] })).error === 'TOO_FEW', 'one picture → TOO_FEW');
  // pitches: never its own
  fs.writeFileSync(path.join(root, id, 'avatar.json'), JSON.stringify(Object.assign(JSON.parse(fs.readFileSync(path.join(root, id, 'avatar.json'), 'utf8')), { plan: { pitches: ['chatgpt', 'claude', 'gemini'].map((w) => ({ who: w, label: w, profile: { identity: { name: `${w}-name` } } })) } })));
  r = await call('av:picks', { id, what: 'pitches', wait: true });
  // each AI picks "A" among the OTHERS' pitches: chatgpt→claude, claude→chatgpt, gemini→chatgpt → chatgpt wins 2
  assert(r.ok && r.picks.agreed && r.picks.winner === 'chatgpt' && r.picks.votes.find((v) => v.who === 'chatgpt').pick === 'claude', 'pitches: each AI picks among the others (never its own); 2 agree → ⭐ ChatGPT\'s pitch');
  assert((await call('av:alive', { id })).alive.pitch_star.who === 'chatgpt', 'the best pitch is saved');
  panes = ['claude'];
  assert((await call('av:picks', { id, what: 'pitches' })).error === 'TOO_FEW_AIS', 'fewer than 2 AIs → TOO_FEW_AIS, said');
  panes = ['chatgpt', 'claude', 'gemini'];

  console.log('\n== 21 🃏 cards ==');
  r = await call('av:card', { id, kind: 'trading', style: 'neon', tagline: 'MY TAGLINE', stats: [{ label: 'Patience', value: 8 }], ai: true });
  assert(r.ok && r.card.tagline === 'MY TAGLINE' && r.card.by.tagline === 'user' && r.card.stats[0].label === 'Patience' && r.card.stats.length === 3 && r.card.quote === 'AI QUOTE' && r.card.by.quote !== 'user', 'the user\'s tagline and stat are kept; the AI filled the other stats and the quote');
  assert(r.card.stats.every((s) => s.value == null || (s.value >= 1 && s.value <= 10)), 'stats are kept within 1–10');
  const svg = fs.readFileSync(r.card.svg, 'utf8');
  assert(/^<svg/.test(svg) && svg.includes('MY TAGLINE') && svg.includes('data:image/'), 'the SVG has the words and the picture inside');
  assert(r.card.png && fs.readFileSync(r.card.png).toString() === 'PNGDATA' && drawn.slice(-1)[0].width === 750 && drawn.slice(-1)[0].height === 1050, 'the PNG drawn by the app\'s offscreen page (750 × 1050)');
  r = await call('av:card', { id, kind: 'profile', style: 'parchment' });
  const svg2 = fs.readFileSync(r.card.svg, 'utf8');
  assert(r.ok && r.card.tagline === 'lighthouse keeper · Salt Bay' && r.card.stats.map((s) => s.label).join(',') === 'stubborn,dry humour,kind to gulls' && /lamp stays lit/.test(r.card.quote) && drawn.slice(-1)[0].width === 1200, 'no AI: the profile fills it (role · origin, traits, a sample line); profile card 1200 × 630');
  assert(svg2.includes('&lt;That&gt; is the job &amp; more') && !svg2.includes('<That>'), 'text in the SVG is escaped');
  r = await call('av:card', { id, render_id: 'nope' });
  assert(r.error === 'NO_RENDER', 'an unknown picture → NO_RENDER');
  const noDraw = install(path.join(TMP, 'lib2'), { drawPicture: undefined });
  const x = await noDraw.call('av:save', { name: 'Solo' });
  r = await noDraw.call('av:card', { id: x.avatar.id });
  assert(r.ok && !r.card.png && fs.existsSync(r.card.svg) && /SVG/.test(r.message), 'without drawing: the SVG, said so');

  console.log('\n== 22 ✍ short story spark ==');
  assert((await call('av:story-spark', { ids: [] })).error === 'PICK_CAST', 'no avatars → PICK_CAST');
  assert((await call('av:story-spark', { ids: [id, id2, 'av-x1', 'av-x2'] })).error === 'PICK_CAST', 'more than 3 → PICK_CAST');
  r = await call('av:story-spark', { ids: [id, id2], ais: ['chatgpt', 'claude', 'gemini'], wait: true });
  assert(r.ok && r.spark.pitches.length === 2 && r.spark.failed.length === 1 && r.spark.cast.length === 2, 'each AI pitches a story (one was busy: said, not hidden)');
  const sparkAsk = askLog.filter((x) => /Pitch ONE short story/.test(x.text)).pop();
  assert(sparkAsk && /Character 1/.test(sparkAsk.text) && /Character 2/.test(sparkAsk.text), 'the AIs got both characters');
  r = await call('av:story-make', { spark_id: r.spark.id, pitch: { title: 'My Edited Title', idea: 'MY IDEA', genre: 'mystery' } });
  const made = akowe.find((c) => c[1] === '/api/projects');
  const run = akowe.find((c) => c[1] === '/api/autobook');
  assert(r.ok && made && made[2].profile.length === 'short_story' && made[2].profile.title === 'My Edited Title' && made[2].profile.idea === 'MY IDEA', 'a new short-story book with the user\'s edited title and idea');
  assert(useCalls.filter((c) => c[0] === 'book' && c[1] === 'p-story').length === 2 && r.cast.every((c) => c.ok), 'both avatars put in as the cast (av-use toBook)');
  assert(run && run[2].author_confirms === true && run[2].continue_project === 'p-story' && r.run_started && /Writing has started/.test(r.message), '⚡ Make a book for me started on it (the press is the consent)');
  r = await call('av:alive', {});
  assert(r.ok && r.stories.length === 1 && r.stories[0].title === 'My Edited Title' && r.sparks.length === 1, 'the short-story collection lists it');
  assert((await call('av:get', { id: id2 })).avatar.used_in.some((u) => u.kind === 'book' && u.ref.startsWith('p-story')), 'used_in records the book for each avatar');
  assert((await call('av:story-make', { spark_id: 'nope' })).error === 'NO_SPARK', 'an unknown spark → NO_SPARK');

  console.log('\n== pieces ==');
  const sa = alive.sheetArgs(['a', 'b', 'c', 'd', 'e'], 'o.png');
  assert(sa.cols === 3 && sa.args.join(' ').includes('xstack=inputs=5') && sa.args.join(' ').includes('fill='), 'contact sheet: 5 pictures → 3 columns, the empty cell filled');
  assert(alive.muxArgs({ video: 'v', audio: 'a', out: 'o' }).includes('-stream_loop') && alive.muxArgs({ still: 's', audio: 'a', out: 'o' }).includes('-loop'), 'mux: a clip loops under the voice; a still picture is held');
  assert(alive.cleanStats([{ label: 'A', value: 99 }, 'B', { value: 3 }, { label: 'C' }, { label: 'D' }]).map((s) => `${s.label}${s.value || ''}`).join() === 'A10,B,C', 'stats: three at most, scores 1–10, an empty one dropped');

  console.log('\n== logs ==');
  const all = logs.join('\n');
  assert(!/lamp stays lit|AI-LINE|MY TAGLINE|MY IDEA|Storm is coming|lighthouse|Mara/.test(all), 'the logs carry no line, profile text, name, tagline or idea');
  assert(/"av-alive"/.test(all), 'av-alive logged its steps');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
