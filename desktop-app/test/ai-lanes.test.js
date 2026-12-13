// test/ai-lanes.test.js — 🔀 AI lanes (ai-lanes.js), pure Node, fakes only (fake fetch, fake panes, fake local model):
//   * the three official API request shapes (OpenAI Responses, Anthropic Messages, Gemini generateContent) and
//     reading their answers; the key only ever in a header, never in a log
//   * no paid call unless the user added a key AND switched the lane on
//   * a broken pane → the next lane answers and says so; a busy pane is never a reason to spend money; back to the
//     pane once a check-in proves it works; "Official only" never touches a pane
//   * status (use, cost estimate), settings validation, lane tests, the 🌅 site-change warning and the daily check
// Run: node test/ai-lanes.test.js
'use strict';
const L = require('../ai-lanes');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }

const KEYS = { chatgpt: 'sk-test-OPENAI-0123456789abcdef', claude: 'sk-ant-test-0123456789abcdef', gemini: 'AIzaTEST0123456789abcdef' };
const PROMPT = 'SECRET-PROMPT-lighthouse-cat';
const ANSWER = 'SECRET-ANSWER-the-cat-did-it';

function res(status, body) { return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) }; }
function replyFor(url) {
  if (/openai/.test(url)) return { id: 'resp_1', object: 'response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: ANSWER, annotations: [] }] }], usage: { input_tokens: 40, output_tokens: 10, total_tokens: 50 } };
  if (/anthropic/.test(url)) return { id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'text', text: ANSWER }], stop_reason: 'end_turn', usage: { input_tokens: 30, output_tokens: 12 } };
  return { candidates: [{ content: { parts: [{ text: ANSWER }], role: 'model' }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8, totalTokenCount: 28 } };
}
function fakeFetch(opts = {}) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    if (opts.hang) return new Promise((_, rej) => init.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); }));
    if (opts.status) return res(opts.status, { error: { message: `bad key ${init.headers.Authorization || ''}` } });
    return res(200, replyFor(url));
  };
  f.calls = calls;
  return f;
}
function harness(o = {}) {
  const logs = [], notes = [], paneAsks = [], localAsks = [];
  let saved = o.saved || null;
  const keys = Object.assign({}, o.keys || {});
  const problem = Object.assign({}, o.problem || {});
  const state = Object.assign({}, o.state || {});
  let paneImpl = o.pane || (async (site) => ({ ok: true, text: `pane:${site}`, seq: '0007' }));
  let localImpl = o.localAsk || (async () => ({ ok: true, text: 'local answer' }));
  let t = 1_700_000_000_000;
  const fetch = o.fetch || fakeFetch();
  const lanes = L.createLanes({
    secrets: { available: () => true, has: (w) => !!keys[w], get: (w) => keys[w] || '' },
    fetch,
    panes: { ask: async (site, p, op) => { paneAsks.push({ site, op }); return paneImpl(site, p, op); }, problem: (s) => problem[s] || null, state: (s) => state[s] || { state: 'ok' } },
    local: o.noLocal ? null : Object.assign({ ask: async (p, op) => { localAsks.push(p); return localImpl(p, op); }, ready: () => o.localReady !== false }, o.localStatus ? { status: o.localStatus } : {}),
    settings: { load: () => saved, save: (x) => { saved = JSON.parse(JSON.stringify(x)); } },
    log: (k, d) => logs.push(JSON.stringify({ k, d })),
    notify: (n) => notes.push(n),
    now: () => t,
  });
  return { lanes, logs, notes, paneAsks, localAsks, keys, problem, state, fetch, saved: () => saved,
    tick: (ms) => { t += ms; }, now: () => t, setPane: (f) => { paneImpl = f; }, setLocal: (f) => { localImpl = f; } };
}
const clean = (h) => !h.logs.some((l) => l.includes(PROMPT) || l.includes(ANSWER) || Object.values(KEYS).some((k) => l.includes(k)));

(async () => {
  console.log('the official API request shapes');
  {
    const o = L.buildRequest('chatgpt', { key: KEYS.chatgpt, model: 'gpt-6.2-astra', prompt: PROMPT, maxTokens: 999 });
    const b = JSON.parse(o.init.body);
    assert(o.url === 'https://api.openai.com/v1/responses' && o.init.method === 'POST', 'OpenAI: POST /v1/responses');
    assert(o.init.headers.Authorization === `Bearer ${KEYS.chatgpt}` && b.model === 'gpt-6.2-astra' && b.input === PROMPT && b.max_output_tokens === 999, 'OpenAI: Bearer key, model, input, max_output_tokens');
    assert(!o.init.body.includes(KEYS.chatgpt), 'OpenAI: the key is never in the body');
    const a = L.buildRequest('claude', { key: KEYS.claude, model: 'claude-opus-5-5', prompt: PROMPT, maxTokens: 512 });
    const ab = JSON.parse(a.init.body);
    assert(a.url === 'https://api.anthropic.com/v1/messages' && a.init.headers['x-api-key'] === KEYS.claude && a.init.headers['anthropic-version'] === '2026-10-21', 'Anthropic: /v1/messages, x-api-key, anthropic-version');
    assert(ab.model === 'claude-opus-5-5' && ab.max_tokens === 512 && ab.messages[0].role === 'user' && ab.messages[0].content === PROMPT, 'Anthropic: model, max_tokens, one user message');
    const g = L.buildRequest('gemini', { key: KEYS.gemini, model: 'gemini-3.8-flash', prompt: PROMPT, maxTokens: 100 });
    const gb = JSON.parse(g.init.body);
    assert(g.url === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent' && g.init.headers['x-goog-api-key'] === KEYS.gemini && !g.url.includes(KEYS.gemini), 'Gemini: models/{model}:generateContent, x-goog-api-key header (not in the URL)');
    assert(gb.contents[0].parts[0].text === PROMPT && gb.generationConfig.maxOutputTokens === 100, 'Gemini: contents.parts.text, generationConfig.maxOutputTokens');
    assert(L.PROVIDERS.chatgpt.model === 'gpt-6.2-astra' && L.PROVIDERS.claude.model === 'claude-opus-5-5' && L.PROVIDERS.gemini.model === 'gemini-3.8-flash', 'the default model ids are the current ones from the API references');
  }

  console.log('reading the answers');
  for (const w of L.SITES) {
    const r = L.parseReply(w, replyFor(L.PROVIDERS[w].url));
    assert(r.ok && r.text === ANSWER && r.in > 0 && r.out > 0, `${w}: text and token counts`);
  }
  assert(L.parseReply('chatgpt', { output_text: 'x', usage: {} }).text === 'x', 'OpenAI: output_text is used when present');
  assert(L.parseReply('claude', { content: [], stop_reason: 'refusal' }).error === 'API_REFUSED', 'Anthropic: a refusal is API_REFUSED');
  assert(L.parseReply('gemini', { promptFeedback: { blockReason: 'SAFETY' } }).error === 'API_REFUSED', 'Gemini: a blocked prompt is API_REFUSED');
  assert(L.parseReply('gemini', { candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: 'answer' }] } }] }).text === 'answer', 'Gemini: thought parts are left out');
  assert(L.parseReply('chatgpt', {}).error === 'API_EMPTY', 'an empty answer is API_EMPTY');

  console.log('defaults: the pane answers, nothing paid');
  {
    const h = harness({ keys: KEYS });
    const r = await h.lanes.ask({ who: 'claude', prompt: PROMPT, timeoutMs: 5000 });
    assert(r.ok && r.lane === 'web' && r.text === 'pane:claude' && r.seq === '0007' && !r.switched, 'a healthy pane answers on the web lane');
    h.problem.claude = { code: 'NO_MESSAGE_BOX', say: 'gone' };
    const r2 = await h.lanes.ask({ who: 'claude', prompt: PROMPT });
    assert(!r2.ok && h.fetch.calls.length === 0, 'a key alone (API lane still off) never makes a paid call');
    assert(/no working lane|couldn't answer/.test(r2.say), 'and the failure says why in plain words');
  }

  console.log('a broken pane → the API lane answers and says so');
  {
    const h = harness({ keys: KEYS });
    h.lanes.set({ api: { claude: { enabled: true } } });
    h.problem.claude = { code: 'NO_MESSAGE_BOX', say: "Claude's message box isn't on the page" };
    const r = await h.lanes.ask({ who: 'claude', prompt: PROMPT, timeoutMs: 5000 });
    assert(r.ok && r.lane === 'api' && r.text === ANSWER, 'the answer comes from the Anthropic API');
    assert(r.switched && r.switched.from === 'web' && r.switched.to === 'api' && /switched to its API lane/.test(r.switched.say), 'switched: from web to api, in plain words');
    assert(h.paneAsks.length === 0, 'the broken pane was not typed into');
    assert(h.fetch.calls.length === 1 && /anthropic/.test(h.fetch.calls[0].url), 'exactly one API call');
    assert(h.notes.length === 1 && h.notes[0].type === 'switched' && h.notes[0].who === 'claude', 'the switch is told once (notice)');
    await h.lanes.ask({ who: 'claude', prompt: PROMPT });
    assert(h.notes.length === 1, 'a second answer on the same lane is not told again');
    assert(clean(h), 'logs hold no prompt, answer or key');
    const st = await h.lanes.status();
    assert(st.who.claude.active === 'api' && st.who.claude.usage.calls === 2 && st.who.claude.usage.in === 60, 'status: the active lane and this month\'s use');
    assert(st.problems.some((p) => p.who === 'claude' && p.code === 'SWITCHED'), 'status: says Claude is on another lane');
    assert(st.who.claude.usage.cost === null, 'no cost estimate without the user\'s prices');
    h.lanes.set({ prices: { claude: { in: 3, out: 15 } } });
    const st2 = await h.lanes.status();
    assert(Math.abs(st2.who.claude.usage.cost - Math.round((60 / 1e6 * 3 + 24 / 1e6 * 15) * 100) / 100) < 1e-9, 'cost estimate from the user\'s own prices');
    assert(!JSON.stringify(st2).includes(KEYS.claude) && !JSON.stringify(h.lanes.get()).includes(KEYS.claude), 'status / get never contain a key');
  }

  console.log('a busy pane is not a reason to spend money');
  {
    const h = harness({ keys: KEYS, pane: async () => ({ ok: false, error: 'BUSY' }) });
    h.lanes.set({ api: { gemini: { enabled: true } } });
    const r = await h.lanes.ask({ who: 'gemini', prompt: PROMPT });
    assert(!r.ok && r.error === 'BUSY' && r.lane === 'web' && h.fetch.calls.length === 0, 'BUSY comes back as before, no API call');
    h.setPane(async () => ({ ok: false, error: 'TIMEOUT', typed: true }));
    const r2 = await h.lanes.ask({ who: 'gemini', prompt: PROMPT });
    assert(!r2.ok && r2.error === 'TIMEOUT' && h.fetch.calls.length === 0, 'a typed prompt that timed out is not asked again elsewhere (the pane may still answer)');
  }

  console.log('the pane fails while sending → next lane, then back to the pane when it works');
  {
    const h = harness({ keys: KEYS, pane: async () => ({ ok: false, error: 'SEND_FAILED', code: 'NO_SEND_BUTTON' }) });
    h.lanes.set({ api: { chatgpt: { enabled: true } } });
    const r = await h.lanes.ask({ who: 'chatgpt', prompt: PROMPT });
    assert(r.ok && r.lane === 'api' && r.switched && h.paneAsks.length === 1 && /openai/.test(h.fetch.calls[0].url), 'SEND_FAILED → the OpenAI API answers');
    h.setPane(async () => ({ ok: true, text: 'pane ok' }));
    const r2 = await h.lanes.ask({ who: 'chatgpt', prompt: PROMPT });
    assert(r2.lane === 'api' && h.paneAsks.length === 1, 'the pane is skipped while it is marked down');
    h.tick(1000);
    h.state.chatgpt = { state: 'ok', last_probe_ok_at: h.now() };
    const r3 = await h.lanes.ask({ who: 'chatgpt', prompt: PROMPT });
    assert(r3.ok && r3.lane === 'web' && !r3.switched, 'a check-in that passed → back to the web pane');
    assert(h.notes.some((n) => n.type === 'back' && n.who === 'chatgpt'), '"back to the pane" is told');
    h.setPane(async () => ({ ok: false, error: 'SEND_FAILED' }));
    await h.lanes.ask({ who: 'chatgpt', prompt: PROMPT });
    h.setPane(async () => ({ ok: true, text: 'pane ok' }));
    h.tick(11 * 60000);
    const r4 = await h.lanes.ask({ who: 'chatgpt', prompt: PROMPT });
    assert(r4.lane === 'web', 'or after 10 minutes without a problem in sight');
  }

  console.log('self-repair states');
  {
    const h = harness({ keys: KEYS });
    h.lanes.set({ api: { gemini: { enabled: true } } });
    h.state.gemini = { state: 'broken', problem: 'NO_REPLY_FOUND' };
    assert((await h.lanes.ask({ who: 'gemini', prompt: PROMPT })).lane === 'api', 'a pane self-repair gave up on → API');
    h.state.gemini = { state: 'repairing', since: h.now() };
    assert((await h.lanes.ask({ who: 'gemini', prompt: PROMPT })).lane === 'web', 'a pane being repaired just now still gets the request (self-repair makes way)');
    h.state.gemini = { state: 'repairing', since: h.now() - 3 * 60000 };
    assert((await h.lanes.ask({ who: 'gemini', prompt: PROMPT })).lane === 'api', 'a repair taking over 2 minutes → API');
  }

  console.log('the local lane, pictures, errors, switching off');
  {
    const h = harness({ keys: KEYS });
    h.lanes.set({ localFor: { claude: true } });
    h.problem.claude = { code: 'SIGNED_OUT', say: 'signed out' };
    const r = await h.lanes.ask({ who: 'claude', prompt: PROMPT });
    assert(r.ok && r.lane === 'local' && r.text === 'local answer' && h.fetch.calls.length === 0, 'API off, local on → Alfred\'s local model answers (free)');
    const r2 = await h.lanes.ask({ who: 'claude', prompt: PROMPT, attach: '/tmp/x.png' });
    assert(!r2.ok && /Pictures can only go through/.test(r2.say) && h.localAsks.length === 1, 'a picture is never sent to the API / local lanes');
    h.lanes.set({ api: { claude: { enabled: true } } });
    const f401 = fakeFetch({ status: 401 });
    const h2 = harness({ keys: KEYS, fetch: f401, problem: { claude: { code: 'NO_PANE' } } });
    h2.lanes.set({ api: { claude: { enabled: true } }, localFor: { claude: true } });
    const r3 = await h2.lanes.ask({ who: 'claude', prompt: PROMPT });
    assert(r3.ok && r3.lane === 'local' && r3.switched, 'a refused key (401) → the next lane (local)');
    assert(clean(h2) && !h2.logs.some((l) => l.includes('bad key')), 'the API\'s error text (which may echo the key) is never logged');
    const h3 = harness({ keys: KEYS, fetch: f401, problem: { claude: { code: 'NO_PANE' } }, noLocal: true });
    h3.lanes.set({ api: { claude: { enabled: true } } });
    const r4 = await h3.lanes.ask({ who: 'claude', prompt: PROMPT });
    assert(!r4.ok && r4.error === 'API_KEY_REJECTED' && /refused/.test(r4.say_api), '401 alone → API_KEY_REJECTED with a plain reason');
    const h4 = harness({ keys: KEYS, problem: { claude: { code: 'NO_PANE' } } });
    h4.lanes.set({ api: { claude: { enabled: true } }, autoSwitch: false });
    const r5 = await h4.lanes.ask({ who: 'claude', prompt: PROMPT });
    assert(r5.lane === 'web' && h4.fetch.calls.length === 0, 'automatic switching off: a pane that is down answers for itself, as before (no API call)');
    assert(!h4.lanes.laneFirst('claude') && h4.lanes.coverProblem('claude', { code: 'NO_PANE' }).code === 'NO_PANE', 'and nothing else treats the pane as covered');
    h4.problem.claude = null;
    h4.setPane(async () => ({ ok: false, error: 'SEND_FAILED' }));
    const h5 = harness({ keys: KEYS, pane: async () => ({ ok: false, error: 'SEND_FAILED' }) });
    h5.lanes.set({ api: { claude: { enabled: true } }, autoSwitch: false });
    const r6 = await h5.lanes.ask({ who: 'claude', prompt: PROMPT });
    assert(!r6.ok && r6.error === 'SEND_FAILED' && h5.fetch.calls.length === 0, 'automatic switching off: a failed send is not moved to the API');
  }

  console.log('API timeout and cancel');
  {
    const h = harness({ keys: KEYS, fetch: fakeFetch({ hang: true }), problem: { gemini: { code: 'NO_PANE' } }, noLocal: true });
    h.lanes.set({ api: { gemini: { enabled: true } } });
    const r = await h.lanes.ask({ who: 'gemini', prompt: PROMPT, timeoutMs: 1000 });
    assert(!r.ok && r.error === 'API_TIMEOUT', 'an API that never answers → API_TIMEOUT');
    const ac = new AbortController();
    const p = h.lanes.ask({ who: 'gemini', prompt: PROMPT, timeoutMs: 10000, signal: ac.signal });
    setTimeout(() => ac.abort(), 30);
    const r2 = await p;
    assert(!r2.ok && r2.error === 'CANCELLED', 'the caller\'s stop cancels the API call');
  }

  console.log('"Official only"');
  {
    const h = harness({ keys: KEYS });
    h.lanes.set({ officialOnly: true });
    const r = await h.lanes.ask({ who: 'chatgpt', prompt: PROMPT });
    assert(!r.ok && h.paneAsks.length === 0 && /Official only/.test(r.say), 'no lane → refused, and the pane is never used');
    assert(h.lanes.coverProblem('chatgpt', null).code === 'OFFICIAL_ONLY', 'yt / av see "not available" for an AI with no official lane');
    h.lanes.set({ api: { chatgpt: { enabled: true } } });
    const r2 = await h.lanes.ask({ who: 'chatgpt', prompt: PROMPT });
    assert(r2.ok && r2.lane === 'api' && !r2.switched && h.paneAsks.length === 0, 'with a key the API answers; not a "switch" (it is the chosen way)');
    assert(h.lanes.coverProblem('chatgpt', null) === null && h.lanes.laneFirst('chatgpt'), 'available, and the Akọwe bridge goes to the lane first');
    assert(h.saved().officialOnly === true && !JSON.stringify(h.saved()).includes(KEYS.chatgpt), 'saved to the settings file, never with a key');
  }

  console.log('coverProblem / laneFirst for the other ask paths');
  {
    const h = harness({ keys: KEYS });
    assert(h.lanes.coverProblem('claude', { code: 'NO_MESSAGE_BOX' }).code === 'NO_MESSAGE_BOX', 'no other lane: the pane problem stands');
    h.lanes.set({ api: { claude: { enabled: true } } });
    assert(h.lanes.coverProblem('claude', { code: 'NO_MESSAGE_BOX' }) === null, 'API lane ready: a broken pane is covered');
    assert(h.lanes.coverProblem('claude', { code: 'BUSY' }).code === 'BUSY', 'a busy pane is not covered (it frees up soon)');
    assert(!h.lanes.laneFirst('claude'), 'pane healthy → the bridge types into the pane as before');
    h.problem.claude = { code: 'SIGNED_OUT' };
    assert(h.lanes.laneFirst('claude'), 'pane down + a lane ready → lane first');
    h.problem.claude = null;
    h.lanes.set({ order: { claude: ['api', 'web', 'local'] } });
    assert(h.lanes.laneFirst('claude') && (await h.lanes.ask({ who: 'claude', prompt: PROMPT })).lane === 'api', 'the user put the API first → it answers first');
    assert(h.lanes.get().settings.order.claude.join() === 'api,web,local', 'order saved');
  }

  console.log('settings');
  {
    const h = harness({});
    assert(h.lanes.set({ api: { claude: { model: 'bad model name!' } } }).error === 'BAD_ARGS', 'a bad model name is refused');
    assert(h.lanes.set({ officialOnly: 'yes' }).error === 'BAD_ARGS', 'officialOnly must be a boolean');
    const r = h.lanes.set({ api: { gemini: { enabled: true, model: 'gemini-3.8-pro' } }, order: { gemini: ['local', 'local', 'nope'] } });
    assert(r.ok && r.settings.api.gemini.model === 'gemini-3.8-pro' && r.settings.order.gemini.join() === 'local,web,api', 'a model is saved; a messy order is cleaned (every lane once)');
    assert(r.warnings.length === 1 && /no key/.test(r.warnings[0]), 'an API lane switched on without a key gets a warning');
    assert(h.lanes.get().settings.order.local.join() === 'local', 'Alfred\'s local model has only the local lane');
    const n = L.normalize({ usage: { '2026-01': {}, '2026-02': {}, '2026-03': {}, '2026-04': {}, 'bad': {} } });
    assert(Object.keys(n.usage).join() === '2026-02,2026-03,2026-04', 'use is kept for the last three months');
  }

  console.log('lane tests');
  {
    const h = harness({ keys: KEYS });
    assert((await h.lanes.test({ who: 'claude', lane: 'api' })).error === 'LANE_OFF' && h.fetch.calls.length === 0, 'testing an API lane that is off makes no call');
    h.lanes.set({ api: { claude: { enabled: true } } });
    const h2 = harness({ keys: {}, });
    h2.lanes.set({ api: { claude: { enabled: true } } });
    assert((await h2.lanes.test({ who: 'claude', lane: 'api' })).error === 'NO_KEY', 'no key → NO_KEY');
    const t = await h.lanes.test({ who: 'claude', lane: 'api' });
    assert(t.ok && h.fetch.calls.length === 1 && /works/.test(t.message), 'a switched-on API lane with a key: one tiny call, "works"');
    const t2 = await h.lanes.test({ who: 'chatgpt', lane: 'local' });
    assert(t2.ok && t2.answered, 'the local lane test asks the local model');
    assert((await h.lanes.test({ who: 'claude', lane: 'web' })).error === 'USE_CHECKIN', 'the web lane test is the pane check-in (main)');
  }

  console.log('🌅 the site-change early warning');
  {
    const h = harness({ keys: KEYS });
    h.lanes.set({ api: { chatgpt: { enabled: true } } });
    const reps = h.lanes.checkSites({ chatgpt: { state: 'broken', problem: 'NO_REPLY_FOUND' }, claude: { state: 'needs_user', problem: 'LOGGED_OUT' }, gemini: { state: 'ok' } });
    const c = reps.find((x) => x.who === 'chatgpt');
    assert(c && c.text === "ChatGPT's page changed — I switched to its API lane (paid, your key) until it works again." && c.switched && c.pageChanged, '"ChatGPT\'s page changed — I switched to its API lane"');
    const cl = reps.find((x) => x.who === 'claude');
    assert(cl && /Claude is logged out and it has no other lane yet/.test(cl.text) && !cl.switched, 'no other lane: says what to do');
    assert(!reps.some((x) => x.who === 'gemini'), 'a fine page says nothing');
    assert(h.lanes.checkSites({ chatgpt: { state: 'broken', problem: 'NO_REPLY_FOUND' } }).length === 0, 'the same problem is told once');
    const r = await h.lanes.ask({ who: 'chatgpt', prompt: PROMPT });
    assert(r.lane === 'api' && h.paneAsks.length === 0, 'after the warning the requests already go to the API');
    const back = h.lanes.checkSites({ chatgpt: { state: 'ok' } });
    assert(back.length === 1 && /works again/.test(back[0].text), 'fixed → "works again"');
  }

  console.log('💻 the local probe: really answering, not just a model name (report #2)');
  {
    const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
    const refused = () => { const e = new Error('connect ECONNREFUSED'); e.code = 'ECONNREFUSED'; throw e; };
    let calls = [];
    const probeWith = (fetchImpl, cfg, extra) => L.createLocalProbe(Object.assign({ config: () => cfg, fetch: async (url, init) => { calls.push(url); return fetchImpl(url, init); } }, extra || {}));
    // no Ollama installed: nothing listens → not ready, plain reason, one quick try (no second call to the same dead host)
    calls = [];
    let st = await probeWith(refused, { model: 'llama3.1' }).status();
    assert(st.ready === false && st.code === 'LOCAL_NOT_ANSWERING' && /Ollama/.test(st.say) && calls.length === 1 && calls[0] === 'http://127.0.0.1:11434/api/tags', 'no Ollama → not ready ("is Ollama installed and running?"), asked at the default address once');
    // a model name alone is never "ready"; no model → said so, nothing asked
    calls = [];
    st = await probeWith(refused, { model: '' }).status();
    assert(st.ready === false && st.code === 'NO_LOCAL_MODEL' && calls.length === 0, 'no model chosen → NO_LOCAL_MODEL without a network call');
    // Ollama answers and lists the model (":latest" ignored either way)
    const tags = (names) => async (url) => (url.endsWith('/api/tags') ? res(200, { models: names.map((n) => ({ name: n })) }) : res(404, {}));
    assert((await probeWith(tags(['llama3.1:latest', 'qwen2.5:7b']), { model: 'llama3.1', endpoint: 'http://127.0.0.1:11434/v1' }).status()).ready === true, 'Ollama lists "llama3.1:latest" → "llama3.1" is ready');
    assert((await probeWith(tags(['llama3.1']), { model: 'llama3.1:latest' }).ready()) === true, '"llama3.1:latest" wanted, "llama3.1" listed → ready');
    assert((await probeWith(tags(['qwen2.5:7b']), { model: 'qwen2.5' }).ready()) === true, 'no tag wanted → any tag of that model counts');
    st = await probeWith(tags(['mistral:latest']), { model: 'llama3.1' }).status();
    assert(st.ready === false && st.code === 'LOCAL_MODEL_MISSING' && /doesn't have the chosen model/.test(st.say), 'Ollama runs but the model is not downloaded → not ready, said so');
    // another local server (LM Studio, llama.cpp): no /api/tags, an OpenAI-style /v1/models
    calls = [];
    const oai = async (url) => (url.endsWith('/v1/models') ? res(200, { data: [{ id: 'my-model' }] }) : res(404, {}));
    assert((await probeWith(oai, { model: 'my-model', endpoint: 'http://127.0.0.1:1234/v1' }).ready()) === true && calls.includes('http://127.0.0.1:1234/v1/models'), 'an OpenAI-style local server: /v1/models lists the model → ready');
    // a silent server: the short time limit, never a hang, never a throw
    const t0 = Date.now();
    st = await probeWith(() => new Promise(() => {}), { model: 'llama3.1' }, { timeoutMs: 60 }).status();
    assert(st.ready === false && st.code === 'LOCAL_NOT_ANSWERING' && Date.now() - t0 < 1000, 'a server that never answers → not ready within the time limit');
    st = await L.createLocalProbe({ config: () => { throw new Error('boom'); }, fetch: refused }).status();
    assert(st.ready === false && st.code === 'NO_LOCAL_MODEL', 'a broken settings read → not ready (never throws)');
    // the cache: a few seconds, so the UI isn't slowed
    let clock = 1000; calls = [];
    const cached = probeWith(tags(['llama3.1']), { model: 'llama3.1' }, { now: () => clock, cacheMs: 4000 });
    await Promise.all([cached.status(), cached.status()]); await cached.status();
    assert(calls.length === 1, 'asked once for several checks within the cache time (and at the same moment)');
    clock += 5000; await cached.status();
    assert(calls.length === 2, 'asked again once the cache is old');
    // the lanes use it: status / plan / test say "not ready" with the reason
    const h = harness({ localStatus: () => ({ ready: false, code: 'LOCAL_NOT_ANSWERING', say: L.LOCAL_SAY.LOCAL_NOT_ANSWERING }) });
    const s2 = await h.lanes.status();
    assert(s2.who.local.active === null && s2.who.local.lanes[0].why === 'LOCAL_NOT_ANSWERING' && /Ollama/.test(s2.who.local.reason), 'lanes status: the local AI is NOT ready, with a plain reason');
    const t2 = await h.lanes.test({ who: 'local', lane: 'local' });
    assert(!t2.ok && t2.error === 'LOCAL_NOT_ANSWERING' && /isn't ready: nothing answered/.test(t2.message) && h.localAsks.length === 0, 'the local lane test says why, without asking a dead server');
  }

  console.log('the daily check');
  {
    const h = harness({ keys: KEYS });
    const probed = [], told = [];
    const dc = L.createDailyCheck({ lanes: h.lanes, noTimers: true, settleMs: 0, probe: () => { probed.push(1); return { started: ['chatgpt', 'claude', 'gemini'], skipped: {} }; },
      readStates: () => ({ chatgpt: { state: 'broken', problem: 'TYPE_FAILED' }, claude: { state: 'ok' }, gemini: { state: 'ok' } }), notify: (n) => told.push(n), now: h.now });
    const r = await dc.runNow();
    assert(r.ok && probed.length === 1 && r.started.length === 3, 'one check-in per pane');
    assert(told.length === 1 && told[0].type === 'warning' && /ChatGPT's page changed/.test(told[0].text), 'one plain-words warning');
    assert(h.lanes.settings().lastDailyAt === h.now(), 'the time of the check is saved (so a restart doesn\'t check again at once)');
    h.lanes.set({ officialOnly: true });
    const r2 = await dc.runNow();
    assert(r2.skipped === 'OFFICIAL_ONLY' && probed.length === 1, '"Official only": the panes are not checked (no automation)');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
