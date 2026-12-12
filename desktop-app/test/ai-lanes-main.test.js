// test/ai-lanes-main.test.js — 🔀 AI lanes in the main process (ai-lanes-main.js) and the Akọwe bridge's use of them:
//   * lanes:get / lanes:set / lanes:test / lanes:status through a fake ipcMain; keys sealed with a fake keychain,
//     never on disk in plain text, never returned, refused from Alfred, refused when the PC can't seal
//   * the desktop ask-path wrapper (askPane) and the yt / av availability check (paneProblem)
//   * the REAL akowe-bridge.js: a pane that is not ready / "Official only" → the API lane answers /v1/complete with
//     lane:"api" and a seq Akọwe accepts; no lane → the usual 503; nothing typed into the pane
// Fakes only (fake fetch, fake panes) — no real API. Run: node test/ai-lanes-main.test.js
'use strict';
process.env.AUTOINJECTOR_LANES_DAILY = '0';
process.env.AUTOINJECTOR_LANES_SETTLE_MS = '1';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { installLanes } = require('../ai-lanes-main');
const bridgeMod = require('../akowe-bridge');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }

const KEY = 'sk-ant-api03-FAKEKEY-0123456789abcdefABCDEF';
const PROMPT = 'SECRET-PROMPT-book-chapter-3';
const ANSWER = '{"chapter": "SECRET-ANSWER"}';
function fakeSecretStore(ok = true) {
  return { available: () => ok, seal: (p) => (ok ? Buffer.from(`sealed:${p}`).toString('base64').split('').reverse().join('') : null),
    open: (b) => { try { return Buffer.from(String(b).split('').reverse().join(''), 'base64').toString().replace(/^sealed:/, ''); } catch (_) { return ''; } } };
}
function fakeFetch() {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: ANSWER }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 5 } }), text: async () => '' }; };
  f.calls = calls;
  return f;
}
function install(o = {}) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'lanes-main-'));
  const handlers = {}, logs = [], casts = [], notices = [], paneAsks = [], probes = [];
  const problem = Object.assign({}, o.problem || {});
  const fetch = fakeFetch();
  const app = installLanes({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    userDataDir: () => dir, secretStore: o.store || fakeSecretStore(), logEvent: (k, d) => logs.push(JSON.stringify({ k, d })),
    broadcast: (ch, p) => casts.push({ ch, p }),
    askPane: async (site, text, op) => { paneAsks.push({ site, op }); return { ok: true, text: `pane:${site}`, seq: '0003' }; },
    paneProblem: (s) => problem[s] || null,
    paneState: () => ({ state: 'ok' }),
    localAsk: async () => ({ ok: true, text: 'local' }), localReady: async () => true,
    probe: (list) => { probes.push(list); return { started: list || ['chatgpt', 'claude', 'gemini'], skipped: {} }; },
    notice: (kind, key, text) => notices.push({ kind, key, text }),
    fetch,
  });
  const call = (ch, p, ev) => handlers[ch](ev || {}, p);
  return { app, dir, handlers, logs, casts, notices, paneAsks, probes, problem, fetch, call };
}
function request(port, body, token) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/complete', agent: false, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': data.length } }, (res) => {
      const ch = []; res.on('data', (c) => ch.push(c)); res.on('end', () => { const t = Buffer.concat(ch).toString(); let j = null; try { j = JSON.parse(t); } catch (_) {} resolve({ status: res.statusCode, json: j }); });
    });
    req.on('error', reject); req.write(data); req.end();
  });
}

(async () => {
  console.log('the lanes:* channels');
  {
    const h = install();
    assert(['lanes:get', 'lanes:set', 'lanes:test', 'lanes:status'].every((c) => typeof h.handlers[c] === 'function'), 'all four channels are installed');
    const g = await h.call('lanes:get');
    assert(g.ok && g.keys.claude === false && g.secureStorage === true && g.providers.claude.defaultModel === 'claude-opus-5-5', 'get: no key yet, the keychain works, the default model');
    const bad = await h.call('lanes:set', { key: { who: 'claude', value: 'short' } });
    assert(!bad.ok && bad.error === 'BAD_KEY', 'something that is not a key is refused');
    const fromAlfred = await h.call('lanes:set', { key: { who: 'claude', value: KEY } }, { alfred: true });
    assert(!fromAlfred.ok && fromAlfred.error === 'NOT_FOR_ALFRED', 'Alfred can never add a key');
    const s = await h.call('lanes:set', { key: { who: 'claude', value: KEY }, api: { claude: { enabled: true } } });
    assert(s.ok && s.keySaved === 'claude' && s.keys.claude === true && s.settings.api.claude.enabled, 'the user\'s key is saved and the lane switched on');
    const onDisk = fs.readdirSync(h.dir).map((f) => fs.readFileSync(path.join(h.dir, f), 'utf8')).join('\n');
    assert(!onDisk.includes(KEY) && fs.existsSync(path.join(h.dir, 'autoinjector-lanes-keys.json')), 'the key is on disk only sealed (never in plain text)');
    assert(!JSON.stringify(s).includes(KEY) && !JSON.stringify(await h.call('lanes:get')).includes(KEY) && !JSON.stringify(await h.call('lanes:status')).includes(KEY), 'no answer ever contains the key');
    assert(h.casts.some((c) => c.ch === 'lanes' && c.p.type === 'settings') && !h.casts.some((c) => JSON.stringify(c).includes(KEY)), 'the window hears "settings changed" (never the key)');
    const st = await h.call('lanes:status');
    assert(st.ok && st.who.claude.api.hasKey && st.who.claude.active === 'web', 'status: Claude has a key, the pane is used first');
    // the ask path: pane broken → the API answers
    h.problem.claude = { code: 'NO_MESSAGE_BOX', say: 'gone' };
    const r = await h.app.askPane('claude', PROMPT, { timeoutMs: 5000, freshChat: true });
    assert(r.ok && r.lane === 'api' && r.text === ANSWER && r.switched && h.paneAsks.length === 0, 'askPane: a broken pane → the Anthropic API answers, and says so');
    assert(h.fetch.calls[0].init.headers['x-api-key'] === KEY, 'the sealed key was opened just for the request header');
    assert(h.notices.some((n) => n.kind === 'lanes' && /switched to its API lane/.test(n.text)), 'Alfred hears it as a notice');
    assert(h.app.paneProblem('claude', { code: 'NO_MESSAGE_BOX' }) === null, 'yt / av: the broken pane is covered by the API lane');
    h.problem.claude = null;
    const r2 = await h.app.askPane('claude', PROMPT, { freshChat: true });
    assert(r2.lane === 'web' && h.paneAsks[0].op.freshChat === true, 'healthy pane: the pane answers, with the caller\'s own options (fresh chat)');
    assert((await h.app.askPane('bing', PROMPT)).error === 'BAD_SITE', 'an unknown AI → BAD_SITE (as before)');
    const rm = await h.call('lanes:set', { clearKey: 'claude' });
    assert(rm.ok && rm.keyRemoved === 'claude' && rm.keys.claude === false, 'the key can be removed');
    assert(!h.logs.some((l) => l.includes(KEY) || l.includes(PROMPT) || l.includes('SECRET-ANSWER')), 'the log holds no key, prompt or answer');
  }

  console.log('no keychain → no key saved');
  {
    const h = install({ store: fakeSecretStore(false) });
    const r = await h.call('lanes:set', { key: { who: 'gemini', value: KEY } });
    assert(!r.ok && r.error === 'NO_SECURE_STORAGE' && !fs.existsSync(path.join(h.dir, 'autoinjector-lanes-keys.json')), 'refused, and nothing written');
  }

  console.log('lanes:test');
  {
    const h = install();
    const w = await h.call('lanes:test', { who: 'gemini', lane: 'web' });
    assert(w.ok && w.started && JSON.stringify(h.probes[0]) === '["gemini"]', 'web: a check-in of that pane');
    const a = await h.call('lanes:test', { who: 'gemini', lane: 'api' });
    assert(!a.ok && a.error === 'LANE_OFF' && h.fetch.calls.length === 0, 'api lane off: no call');
    const d = await h.call('lanes:test', { daily: true });
    assert(d.ok && h.probes.length === 2, 'daily: the site check runs now');
    await h.call('lanes:set', { officialOnly: true });
    const w2 = await h.call('lanes:test', { who: 'gemini', lane: 'web' });
    assert(!w2.ok && w2.error === 'OFFICIAL_ONLY' && h.probes.length === 2, '"Official only": the panes are not checked');
  }

  console.log('the Akọwe bridge through the lanes (real akowe-bridge.js)');
  {
    const h = install();
    await h.call('lanes:set', { key: { who: 'claude', value: KEY }, api: { claude: { enabled: true } } });
    const TOKEN = 'tok-0123456789abcdefghijklmnopqrstuvwxyz';
    const ready = { chatgpt: true, claude: false, gemini: true };
    const sends = [];
    const bridge = bridgeMod.createBridge({ port: 0, getToken: () => TOKEN, siteReady: (s) => ready[s], sendToSite: async (s) => { sends.push(s); return { ok: true, seq: '0001' }; },
      laneFirst: (s) => h.app.laneFirst(s), laneAsk: (s, p, o) => h.app.laneAsk(s, p, o), officialOnly: () => h.app.officialOnly(), timeScale: 0.002 });
    await bridge.start();
    const port = bridge.status().port;
    h.problem.claude = { code: 'NO_MESSAGE_BOX' };
    const r = await request(port, { site: 'claude', prompt: PROMPT, request_id: 'ak-1', timeout_ms: 10000 }, TOKEN);
    assert(r.status === 200 && r.json.ok && r.json.text === ANSWER && r.json.lane === 'api', 'a pane that is down: 200 from the API lane');
    assert(typeof r.json.seq === 'string' && r.json.seq === r.json.reply_to && r.json.followup === false, 'seq = reply_to (Akọwe\'s BF-01 check passes), no follow-up in a chat');
    assert(sends.length === 0, 'nothing was typed into the pane');
    const again = await request(port, { site: 'claude', prompt: PROMPT, request_id: 'ak-1', timeout_ms: 10000 }, TOKEN);
    assert(again.status === 200 && again.json.seq === r.json.seq && h.fetch.calls.length === 1, 'a retry with the same request_id gets the cached answer (no second paid call)');
    h.problem.claude = null; ready.claude = false;
    await h.call('lanes:set', { clearKey: 'claude' });
    const r2 = await request(port, { site: 'claude', prompt: PROMPT, request_id: 'ak-2', timeout_ms: 10000 }, TOKEN);
    assert(r2.status === 503 && r2.json.error === 'SITE_NOT_READY', 'no lane left: the usual 503 SITE_NOT_READY');
    await h.call('lanes:set', { officialOnly: true });
    ready.gemini = true;
    const r3 = await request(port, { site: 'gemini', prompt: PROMPT, request_id: 'ak-3', timeout_ms: 10000 }, TOKEN);
    assert(r3.status === 503 && /Official only/.test(r3.json.message) && sends.length === 0, '"Official only" with no Gemini lane: 503 saying so — the pane is never typed into');
    await h.call('lanes:set', { officialOnly: false });
    const r4 = await request(port, { site: 'gemini', prompt: PROMPT, request_id: 'ak-4', timeout_ms: 10000 }, TOKEN);
    assert(sends.length === 1 && sends[0] === 'gemini' && !(r4.json && r4.json.lane), 'off again, healthy pane: typed into the pane as before');
    const ev = bridge.status().events || [];
    assert(!JSON.stringify(ev).includes(PROMPT) && !JSON.stringify(ev).includes('SECRET-ANSWER'), 'the bridge\'s activity ring holds no text');
    await bridge.stop();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
