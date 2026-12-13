'use strict';
// test/st-health.test.js — 🩺 Studio health (st-health.js) with fakes only: every row comes from a part's OWN channel
// (lanes:status when it exists, else the ✅ checklist's pane rows; ease:checklist; av:capabilities; av:tools; yt:status;
// phoneapp:status; health:status; mediatest:status), ✅/⚠️/❌ with the one thing to do, a missing or slow part is
// "not sure" (never an error), the cache, and st-proof-main's st:health channel.
// Run: node test/st-health.test.js
const { createHealth, buildHealth, collect, laneEntries } = require('../st-health');
const { installProof } = require('../st-proof-main');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }

const CHECKLIST = {
  ok: true, summary: 'x',
  items: [
    { id: 'pane-chatgpt', group: 'needed', title: 'Signed in to ChatGPT', ok: false, text: 'ChatGPT is not signed in.', fix: { label: 'Open ChatGPT to sign in', action: 'pane-open', args: { site: 'chatgpt' } } },
    { id: 'pane-claude', group: 'needed', title: 'Signed in to Claude', ok: true, text: 'Claude is signed in and answering.' },
    { id: 'pane-gemini', group: 'needed', title: 'Signed in to Gemini', ok: null, text: 'Not checked yet.', fix: { label: 'Check now', action: 'pane-check', args: { site: 'gemini' } } },
    { id: 'akowe', group: 'needed', title: 'Akọwe is running', ok: true, text: 'Akọwe is running.' },
    { id: 'content', group: 'needed', title: 'Content folder', ok: true, text: 'ok' },
    { id: 'disk', group: 'needed', title: 'Free disk', ok: true, text: '200 GB free.' },
    { id: 'alfred-ai', group: 'optional', title: "Alfred's AI", ok: true, text: 'Ollama is running with 2 models.' },
    { id: 'voice', group: 'optional', title: 'Voice engine', ok: false, text: 'Not installed.', fix: { label: '🧙 Install it', action: 'wizard', args: { tab: 'advanced' } } },
    { id: 'sd', group: 'optional', title: 'Stable Diffusion', ok: true, text: 'Connected to ComfyUI.' },
    { id: 'video', group: 'optional', title: 'Video engine', ok: false, text: 'Wan is not installed.', fix: { label: 'Open 🎬 Video', action: 'tab', args: { tab: 'video' } } },
    { id: 'claude-code', group: 'optional', title: 'Claude Code helpers', ok: null, text: 'Switched off.' },
  ],
};
function fakeParts(over = {}) {
  const asked = [];
  const answers = Object.assign({
    'ease:checklist': CHECKLIST,
    'av:capabilities': { ok: true, method: 'instantid', available: ['instantid', 'img2img', 'seed'], missing: [] },
    'av:tools': { ok: true, clean: { cutout: { available: false, why: 'No background-removal node or extension is installed.' } } },
    'yt:status': { ok: true, media: { available: true, ffmpeg: true }, upload: { available: true, configured: true, connected: false } },
    'phoneapp:status': { enabled: true, running: true, phones: [{ ip: '1', phone: 'iPhone' }], noWifi: false },
    'health:status': { ok: true, problems: [] },
    'mediatest:status': { ok: true, running: false, last: { summary: 'All good.', counts: { pass: 9, warn: 0, fail: 0 } } },
  }, over);
  const invoke = async (ch, p) => {
    asked.push(ch);
    if (!(ch in answers)) return { ok: false, error: 'NO_SUCH_CONTROL', message: `This build has no "${ch}" control.` };
    const a = answers[ch];
    return typeof a === 'function' ? a(p) : JSON.parse(JSON.stringify(a));
  };
  return { invoke, asked };
}
const byId = (r, id) => r.rows.find((x) => x.id === id);

(async () => {
  console.log('== the one list, without the lanes module (pane rows from the ✅ checklist) ==');
  {
    const { invoke, asked } = fakeParts();
    const snap = await collect({ invoke });
    const r = buildHealth(snap, 1000);
    for (const ch of ['lanes:status', 'ease:checklist', 'av:capabilities', 'av:tools', 'yt:status', 'phoneapp:status', 'health:status', 'mediatest:status']) assert(asked.includes(ch), `asks the part's own channel ${ch}`);
    assert(asked.length === 8, 'each part is asked exactly once (nothing checked twice)');
    assert(!r.lanes && byId(r, 'pane-chatgpt') && byId(r, 'pane-claude'), 'no lanes module → the AI pane rows come from the checklist');
    assert(byId(r, 'pane-chatgpt').status === 'bad' && byId(r, 'pane-chatgpt').icon === '❌' && byId(r, 'pane-chatgpt').todo.action === 'pane-open', 'a signed-out pane is ❌ with its one thing to do (the checklist\'s own fix)');
    assert(byId(r, 'pane-claude').status === 'ok' && byId(r, 'pane-claude').icon === '✅' && !byId(r, 'pane-claude').todo, 'a working pane is ✅ with nothing to do');
    assert(byId(r, 'pane-gemini').status === 'warn' && byId(r, 'pane-gemini').code === 'NOT_SURE', 'a not-yet-checked pane is ⚠️ NOT_SURE');
    assert(byId(r, 'voice').status === 'warn' && byId(r, 'voice').part === 'voice', 'an optional part that is not set up is ⚠️, not ❌ (voice under 🔊 Voices)');
    assert(byId(r, 'sd').status === 'ok' && byId(r, 'sd').part === 'pictures', 'Stable Diffusion ✅ under 🎨 Pictures');
    assert(byId(r, 'akowe').part === 'books' && byId(r, 'video').part === 'video', 'Akọwe under 📖 Books, the video engine under 🎬 Video');
    assert(byId(r, 'sd-face').status === 'ok' && /instantid/.test(byId(r, 'sd-face').text), 'face add-ons: InstantID found → ✅ (from av:capabilities)');
    assert(byId(r, 'sd-cutout').status === 'warn' && byId(r, 'sd-cutout').todo && byId(r, 'sd-cutout').todo.args.tab === 'images', 'cut-out add-on missing → ⚠️ with "Open 🎨 Images → 🧩 Add-ons" (from av:tools)');
    assert(byId(r, 'ffmpeg').status === 'ok', 'ffmpeg found → ✅ (from yt:status)');
    assert(byId(r, 'youtube').status === 'warn' && byId(r, 'youtube').code === 'NOT_CONNECTED' && byId(r, 'youtube').todo.args.tab === 'youtube', 'YouTube not connected → ⚠️ with 🔗 Connect');
    assert(byId(r, 'phone').status === 'ok' && /1 phone/.test(byId(r, 'phone').text), 'phone app running with a phone seen → ✅');
    assert(byId(r, 'watch').status === 'ok' && byId(r, 'selftest').status === 'ok', 'the health watch and the last self-test are rows too');
    assert(r.counts.ok + r.counts.warn + r.counts.bad === r.rows.length && r.counts.bad === 1 && r.verdict === 'bad', `counts add up (${JSON.stringify(r.counts)}), verdict bad`);
    assert(/❌ 1 thing needs fixing/.test(r.summary), `a plain summary: ${r.summary}`);
    const order = r.parts.map((p) => p.id);
    assert(r.rows.every((x, i) => i === 0 || order.indexOf(r.rows[i - 1].part) <= order.indexOf(x.part)), 'rows come grouped by part, in the parts\' order');
    assert(r.rows.every((x) => /^[A-Z0-9_.:-]+$/.test(x.code)), 'every row has a short code (for the 🧪 report)');
  }

  console.log('\n== with the 🔀 lanes module: one row per AI lane, pane rows dropped ==');
  {
    const { invoke } = fakeParts({ 'lanes:status': { ok: true, officialOnly: false, ais: [
      { who: 'chatgpt', lane: 'api', ok: true, switched: true, message: '' },
      { who: 'claude', lane: 'web', ok: true },
      { who: 'gemini', lane: 'web', ok: false, code: 'PAGE_CHANGED' },
      { who: 'local', lane: 'local', ok: null },
    ] } });
    const r = buildHealth(await collect({ invoke }));
    assert(r.lanes && !byId(r, 'pane-chatgpt'), 'lanes:status answers → its rows replace the pane rows');
    assert(byId(r, 'lane-chatgpt').status === 'warn' && byId(r, 'lane-chatgpt').code === 'SWITCHED' && /API key/.test(byId(r, 'lane-chatgpt').title), 'switched to the API lane → ⚠️ SWITCHED, says which lane');
    assert(byId(r, 'lane-claude').status === 'ok', 'a healthy web lane → ✅');
    assert(byId(r, 'lane-gemini').status === 'bad' && byId(r, 'lane-gemini').code === 'PAGE_CHANGED' && byId(r, 'lane-gemini').todo, 'no working lane → ❌ with the lane\'s own code and a thing to do');
    assert(byId(r, 'lane-local').status === 'warn', 'not checked yet → ⚠️');
    const obj = laneEntries({ ok: true, lanes: { chatgpt: { active: 'web', healthy: true }, claude: { current: 'api', state: 'ok' } } });
    assert(obj.length === 2 && obj[0].who === 'chatgpt' && obj[0].ok === true && obj[1].lane === 'api' && obj[1].ok === true, 'lanes:status is read tolerantly (an object keyed by AI, healthy / state)');
    assert(laneEntries({ ok: false, error: 'NO_SUCH_CONTROL' }) === null && laneEntries(null) === null, 'no lanes module → null (fall back to panes)');
  }

  console.log('\n== problems, missing and slow parts ==');
  {
    const { invoke } = fakeParts({
      'av:capabilities': { ok: true, method: 'img2img', available: ['img2img'], missing: [{ method: 'instantid', what: 'InstantID', why: 'needs the InstantID nodes' }] },
      'av:tools': { ok: true, clean: { cutout: { available: true, how: 'comfy-rembg', label: 'ComfyUI (rembg)' } } },
      'yt:status': { ok: true, media: { ffmpeg: false }, upload: { available: true, configured: false } },
      'phoneapp:status': { enabled: false },
      'health:status': { ok: true, problems: [{ code: 'sd-down', severity: 'warn', text: 'Stable Diffusion stopped.', fix: { label: '▶ Start Stable Diffusion', channel: 'sd:start' } }, { code: 'disk-low:x', severity: 'urgent', text: 'Disk nearly full.' }] },
      'mediatest:status': { ok: true, running: false, last: { summary: '2 failed', counts: { pass: 3, warn: 1, fail: 2 } } },
    });
    const r = buildHealth(await collect({ invoke }));
    assert(byId(r, 'sd-face').status === 'warn' && /InstantID/.test(byId(r, 'sd-face').text) && byId(r, 'sd-face').code === 'WEAK_IMG2IMG', 'only img2img → ⚠️ and names the better add-on');
    assert(byId(r, 'sd-cutout').status === 'ok', 'a cut-out route → ✅');
    assert(byId(r, 'ffmpeg').status === 'bad' && byId(r, 'ffmpeg').code === 'NO_FFMPEG', 'no ffmpeg → ❌ NO_FFMPEG');
    assert(byId(r, 'youtube').code === 'NOT_CONFIGURED', 'YouTube not set up → NOT_CONFIGURED');
    assert(byId(r, 'phone').status === 'warn' && byId(r, 'phone').code === 'OFF', 'phone app off → ⚠️ (optional)');
    const w = byId(r, 'watch');
    assert(w.status === 'bad' && w.code === 'PROBLEMS_2' && w.todo && w.todo.action === 'health-fix' && w.todo.args.code === 'sd-down', 'health watch problems → one row, the first fix by its code (health:fix)');
    assert(byId(r, 'selftest').status === 'bad' && byId(r, 'selftest').code === 'FAIL_2', 'the last self-test with failures → ❌ FAIL_2');
  }
  {
    const r = buildHealth(await collect({ invoke: async () => ({ ok: false, error: 'NO_SUCH_CONTROL' }) }));
    assert(r.ok && byId(r, 'checklist') && byId(r, 'checklist').status === 'warn', 'no checklist → one ⚠️ row says what was not checked');
    assert(['sd-face', 'sd-cutout', 'ffmpeg', 'youtube', 'phone'].every((id) => byId(r, id).status === 'warn' && byId(r, id).code === 'NOT_IN_BUILD'), 'a part not in this build → ⚠️ NOT_IN_BUILD (never an error)');
    assert(!JSON.stringify(r).includes('NO_SUCH_CONTROL'), 'the answer never carries NO_SUCH_CONTROL');
  }
  {
    const slow = () => new Promise(() => {});
    const { invoke } = fakeParts({ 'yt:status': slow, 'av:capabilities': () => { throw new Error('boom'); } });
    const t0 = Date.now();
    const r = buildHealth(await collect({ invoke, timeoutMs: 150 }));
    assert(Date.now() - t0 < 1500, `a slow part does not hold the list up (${Date.now() - t0} ms)`);
    assert(byId(r, 'ffmpeg').code === 'TIMEOUT' && byId(r, 'youtube').status === 'warn', 'a slow part → ⚠️ TIMEOUT');
    assert(byId(r, 'sd-face').status === 'warn', 'a part that throws → ⚠️');
  }
  {
    let r; let threw = false;
    try { r = buildHealth({ checklist: { ok: true, items: [null, 5, { id: 'x' }] }, lanes: 'junk', face: [], tools: 7, yt: { ok: true }, phone: null, watch: { problems: [null] }, selftest: { ok: true, last: {} } }); } catch (_) { threw = true; }
    assert(!threw && r && r.ok && r.rows.length > 5, 'garbage from a part never throws');
  }

  console.log('\n== createHealth: cache, fresh, codes-only log ==');
  {
    const { invoke, asked } = fakeParts();
    const logs = [];
    let t = 10000;
    const hc = createHealth({ invoke, log: (k, d) => logs.push([k, d]), now: () => t });
    const a = await hc.check();
    const n = asked.length;
    const b = await hc.check();
    assert(b === a && asked.length === n, 'asked again within 5 s → the cached list (the Studio tab and ❓ Help ask once)');
    t += 6000;
    await hc.check();
    assert(asked.length === 2 * n, 'after 5 s it looks again');
    await hc.check({ fresh: true });
    assert(asked.length === 3 * n, 'fresh: true looks again now');
    const [p1, p2] = [hc.check({ fresh: true }), hc.check({ fresh: true })];
    await Promise.all([p1, p2]);
    assert(asked.length === 4 * n, 'two checks at once share one look');
    assert(logs.length && logs.every(([k, d]) => k === 'st-health' && Object.values(d).every((v) => typeof v === 'number' || typeof v === 'boolean')), 'the log line has counts only');
  }

  console.log('\n== st:health through st-proof-main ==');
  {
    const handlers = {};
    const { invoke } = fakeParts();
    installProof({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, invoke, version: '1.2.3' });
    assert(['st:health', 'st:proof-run', 'st:proof-report'].every((c) => typeof handlers[c] === 'function'), 'registers st:health, st:proof-run, st:proof-report');
    const r = await handlers['st:health']({}, {});
    assert(r.ok && Array.isArray(r.rows) && r.rows.length > 10 && r.summary, 'st:health answers the one list');
    const bad = await installProof({ ipcMain: { handle: (ch, fn) => { handlers[`x${ch}`] = fn; } }, health: { check: async () => { throw Object.assign(new Error('x'), { code: 'E_BOOM' }); } } });
    const e = await handlers['xst:health']({}, {});
    assert(bad && e.ok === false && e.error === 'FAILED' && /my side/.test(e.message), 'a failure inside → a plain answer, never a crash');
  }

  {
    // the real ai-lanes.js status() shape: { who: {chatgpt: {label, order, active, lanes}}, problems: [{who, code, text}] }
    const real = laneEntries({ ok: true, officialOnly: false, who: { chatgpt: { label: 'ChatGPT', order: ['web', 'api', 'local'], active: 'api', lanes: [] }, claude: { label: 'Claude', order: ['web'], active: 'web', lanes: [] }, gemini: { label: 'Gemini', order: ['web'], active: null, lanes: [] } }, problems: [{ who: 'chatgpt', code: 'SWITCHED', text: 'ChatGPT is using its API lane.' }, { who: 'gemini', code: 'NO_LANE', text: 'Gemini: no lane works right now.' }] });
    const by = Object.fromEntries(real.map((x) => [x.who, x]));
    assert(real.length === 3 && by.chatgpt.lane === 'api' && by.chatgpt.ok === true && by.chatgpt.switched === true && by.chatgpt.code === 'SWITCHED', 'real lanes status: a switched AI reads as working on its API lane');
    assert(by.claude.ok === true && !by.claude.switched && by.gemini.ok === false && by.gemini.code === 'NO_LANE', 'real lanes status: no lane → not ok, with its code');
  }

  {
    // report #2 / #5: no Ollama on this PC — the REAL lanes engine with the real local probe (nothing listens) →
    // the local row is ❌ with a plain reason (never "✅ … is answering"), and its fix opens the 🔀 AI lanes section
    const lanesLib = require('../ai-lanes');
    const probe = lanesLib.createLocalProbe({ config: () => ({ model: 'llama3.1' }), fetch: async () => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); } });
    const lanes = lanesLib.createLanes({ secrets: { available: () => true, has: () => false, get: () => '' }, fetch: null,
      panes: { ask: async () => ({ ok: true, text: 'x' }), problem: () => null, state: () => ({ state: 'ok' }) },
      local: { ask: async () => ({ ok: false, error: 'NETWORK' }), ready: () => probe.ready(), status: () => probe.status() } });
    const r = buildHealth({ lanes: await lanes.status(), checklist: { ok: true, items: [] } });
    const loc = byId(r, 'lane-local');
    assert(loc && loc.status === 'bad' && loc.icon === '❌' && !/is answering/.test(loc.text) && /Ollama/.test(loc.text) && loc.code === 'LOCAL_NOT_ANSWERING', `no Ollama → the local AI row is ❌ with the plain reason (${loc && loc.text})`);
    assert(loc.todo && loc.todo.action === 'tab' && loc.todo.args.tab === 'main' && loc.todo.args.section === 'lanes', '"🔀 Open the AI lanes" switches tab AND opens the lanes section');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
