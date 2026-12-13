'use strict';
/*
 * ai-lanes.js — 🔀 AI lanes: never stuck on one website (Studio brief, weak spot 1).
 *
 * Each AI (ChatGPT, Claude, Gemini) can be reached by up to three LANES, in the order the user picks:
 *   🌐 web    its pane in AutoInjector (today's way: browser automation, free, may break when the site changes)
 *   🔑 api    the AI maker's official API with the user's OWN key (OpenAI Responses, Anthropic Messages,
 *             Google Gemini generateContent) — paid per use, never used unless the user added a key AND
 *             switched that lane on
 *   💻 local  Alfred's local model (Ollama) on this PC — free, private, usually weaker
 * Alfred's own local model ("local") has just the local lane.
 *
 * ask() tries the lanes in order. When the web pane is broken / blocked / changed (and self-repair hasn't fixed
 * it), the request moves to the next lane by itself and the answer says so (`switched`); the pane is used again
 * as soon as it is healthy (a check-in passed, or it looks fine again after a while). A busy pane is NOT a
 * reason to spend money: busy answers come back as before. "Official only" drops the web lane everywhere (no
 * web-page automation) for people who want to stay inside the sites' terms.
 *
 * PURE NODE (no Electron). Everything outside is injected:
 *   createLanes({
 *     secrets  { available() -> bool, has(who) -> bool, get(who) -> key string|'' }   (keys live ONLY there)
 *     fetch    the fetch to call the APIs with (tests: a fake)
 *     panes    { ask(site, prompt, opts) -> {ok, text}|{ok:false, error, code?, typed?},
 *                problem(site) -> {code, say}|null, state(site) -> {state, problem, since, last_probe_ok_at}|null }
 *     local    { ask(prompt, {signal, timeoutMs}) -> {ok, text}|{ok:false, error}, ready() -> bool|Promise<bool>,
 *                status?() -> {ready, code, say} (createLocalProbe below: the reason it isn't ready, in plain words) }
 *     settings { load() -> object|null, save(object) }   (no keys in it, ever)
 *     log(kind, detail)    codes and numbers only — never prompts, answers or keys
 *     notify({ type:'switched'|'back'|'warning', who, from?, to?, code?, text })
 *     now()
 *   }) -> { ask, status, get, set, test, checkSites, coverProblem, laneFirst, hasAlt, officialOnly, ... }
 *
 *   createLocalProbe({ config() -> {model, endpoint}, fetch, timeoutMs, cacheMs, now, log }) -> { status(), ready() }
 *     is the local model REALLY answering? Asks the local server for its model list (Ollama GET /api/tags, else the
 *     OpenAI-style GET /v1/models of other local servers) with a short time limit and a few seconds' cache, and is
 *     ready only when it answers and lists the chosen model (":latest" and the like are ignored). Never throws.
 *
 *   createDailyCheck({ lanes, probe, readStates, notify, log, now, everyMs, firstDelayMs, settleMs, noTimers })
 *     the 🌅 site-change early warning: once a day a check-in of every AI pane (the existing self-repair
 *     check-in: types a tiny message and reads the reply — the pane's sender AND reader), then plain words
 *     ("ChatGPT's page changed — I switched to its API lane") for each pane that broke.
 */

const SITES = ['chatgpt', 'claude', 'gemini'];
const WHO = SITES.concat(['local']);
const LANES = ['web', 'api', 'local'];
const LABEL = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', local: "Alfred's local model" };
const LANE_NAME = { web: 'web pane', api: 'API', local: 'local model' };
const LANE_ICON = { web: '🌐', api: '🔑', local: '💻' };

// Official API shapes (checked against the makers' current API references, Dec 2026). The model ids are only
// editable defaults: the user can type any model their key may use.
const PROVIDERS = Object.freeze({
  chatgpt: Object.freeze({ id: 'openai', name: 'OpenAI API', model: 'gpt-6.2-astra', url: 'https://api.openai.com/v1/responses', keys: 'platform.openai.com → API keys' }),
  claude: Object.freeze({ id: 'anthropic', name: 'Anthropic API', model: 'claude-opus-5-5', url: 'https://api.anthropic.com/v1/messages', version: '2026-10-21', keys: 'platform.claude.com → API keys' }),
  gemini: Object.freeze({ id: 'gemini', name: 'Google Gemini API', model: 'gemini-3.8-flash', url: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent', keys: 'aistudio.google.com → Get API key' }),
});

// Web-pane problems that mean "this pane can't take a message now and won't soon" → next lane.
// (BUSY / AKOWE_USING / LOADING / CHECKING / TEACHING are short waits, never a reason to spend money.)
const WEB_DOWN_PROBLEMS = new Set(['TURNED_OFF', 'NO_PANE', 'LOAD_FAILED', 'SIGNED_OUT', 'NO_MESSAGE_BOX', 'NOT_READY', 'OFFICIAL_ONLY']);
// Web-pane ask errors after which the next lane may answer (nothing reached the AI, or it can't be read).
const WEB_FALLTHROUGH = new Set(['TURNED_OFF', 'NOT_READY', 'SEND_FAILED', 'NO_VIEW', 'SITE_REPAIRING']);
const BAD_STATES = new Set(['broken', 'needs_user']);
const PAGE_CHANGED = new Set(['TYPE_FAILED', 'SEND_NOT_CONFIRMED', 'NO_REPLY_FOUND', 'FALSE_DUPLICATE']);
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-/]{0,79}$/;
const REPAIR_GRACE_MS = 2 * 60000;   // a pane self-repair is still fixing gets this long before the next lane answers
const RECHECK_MS = 10 * 60000;       // a pane marked down looks fine again for this long → back to the pane
const NOTIFY_GAP_MS = 60 * 60000;    // the same switch notice at most once an hour

function defaults() {
  return {
    version: 1,
    officialOnly: false,
    autoSwitch: true,
    order: { chatgpt: ['web', 'api', 'local'], claude: ['web', 'api', 'local'], gemini: ['web', 'api', 'local'], local: ['local'] },
    api: Object.fromEntries(SITES.map((s) => [s, { enabled: false, model: PROVIDERS[s].model }])),
    localFor: { chatgpt: false, claude: false, gemini: false },
    prices: Object.fromEntries(SITES.map((s) => [s, { in: null, out: null }])), // the user's own $ per 1M tokens (optional)
    maxTokens: 8192,
    lastDailyAt: null,
    usage: {}, // { 'YYYY-MM': { who: { calls, in, out } } }
  };
}

function cleanOrder(list, who) {
  const allowed = who === 'local' ? ['local'] : LANES;
  const out = [];
  for (const l of Array.isArray(list) ? list : []) if (allowed.includes(l) && !out.includes(l)) out.push(l);
  for (const l of allowed) if (!out.includes(l)) out.push(l);
  return out;
}
function price(v) { const n = Number(v); return v === null || v === '' || v === undefined || !Number.isFinite(n) || n < 0 || n > 10000 ? null : n; }

// Merge a stored / patched object over the defaults, keeping only known, valid keys.
function normalize(raw) {
  const d = defaults();
  const r = raw && typeof raw === 'object' ? raw : {};
  const s = d;
  if (typeof r.officialOnly === 'boolean') s.officialOnly = r.officialOnly;
  if (typeof r.autoSwitch === 'boolean') s.autoSwitch = r.autoSwitch;
  for (const w of WHO) if (r.order && r.order[w]) s.order[w] = cleanOrder(r.order[w], w);
  for (const w of SITES) {
    const a = r.api && r.api[w];
    if (a && typeof a === 'object') {
      if (typeof a.enabled === 'boolean') s.api[w].enabled = a.enabled;
      if (typeof a.model === 'string' && MODEL_RE.test(a.model.trim())) s.api[w].model = a.model.trim();
    }
    if (r.localFor && typeof r.localFor[w] === 'boolean') s.localFor[w] = r.localFor[w];
    const p = r.prices && r.prices[w];
    if (p && typeof p === 'object') s.prices[w] = { in: price(p.in), out: price(p.out) };
  }
  const mt = Number(r.maxTokens);
  if (Number.isInteger(mt) && mt >= 256 && mt <= 64000) s.maxTokens = mt;
  if (typeof r.lastDailyAt === 'number' && r.lastDailyAt > 0) s.lastDailyAt = r.lastDailyAt;
  if (r.usage && typeof r.usage === 'object') {
    for (const [m, per] of Object.entries(r.usage)) {
      if (!/^\d{4}-\d{2}$/.test(m) || !per || typeof per !== 'object') continue;
      s.usage[m] = {};
      for (const w of WHO) {
        const u = per[w];
        if (u && typeof u === 'object') s.usage[m][w] = { calls: Math.max(0, Number(u.calls) || 0), in: Math.max(0, Number(u.in) || 0), out: Math.max(0, Number(u.out) || 0) };
      }
    }
    const months = Object.keys(s.usage).sort();
    while (months.length > 3) delete s.usage[months.shift()]; // the last three months are enough
  }
  return s;
}

// ---- the three official APIs ---------------------------------------------------------------------------------
function httpError(status) {
  if (status === 401 || status === 403) return 'API_KEY_REJECTED';
  if (status === 404) return 'API_MODEL_NOT_FOUND';
  if (status === 429) return 'API_RATE_LIMIT';
  if (status === 400 || status === 422) return 'API_BAD_REQUEST';
  if (status === 402) return 'API_NO_CREDIT';
  if (status >= 500) return 'API_DOWN';
  return 'API_HTTP_' + status;
}
const API_SAY = {
  API_KEY_REJECTED: 'the key was refused (check it, or make a new one)',
  API_MODEL_NOT_FOUND: 'the model name isn\'t known to your key — check it in ⚙ AI lanes',
  API_RATE_LIMIT: 'too many requests or no credit left right now',
  API_BAD_REQUEST: 'the request was refused (often a wrong model name)',
  API_NO_CREDIT: 'your account has no credit left',
  API_DOWN: 'the API is having trouble right now',
  API_TIMEOUT: 'the API didn\'t answer in time',
  API_NETWORK: 'the API couldn\'t be reached (no internet?)',
  API_EMPTY: 'the API answered with no text',
  API_REFUSED: 'the AI declined to answer',
  NO_KEY: 'no API key is saved for it',
  LANE_OFF: 'that lane is switched off',
};

/** Build the HTTP request for one provider. Exported for the tests (the key only ever goes in a header). */
function buildRequest(who, { key, model, prompt, maxTokens }) {
  const P = PROVIDERS[who];
  if (who === 'chatgpt') {
    return { url: P.url, init: { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, input: String(prompt), max_output_tokens: maxTokens, store: false }) } };
  }
  if (who === 'claude') {
    return { url: P.url, init: { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': P.version },
      body: JSON.stringify({ model, max_tokens: maxTokens, messages: [{ role: 'user', content: String(prompt) }] }) } };
  }
  return { url: P.url.replace('{model}', encodeURIComponent(model)), init: { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: String(prompt) }] }], generationConfig: { maxOutputTokens: maxTokens } }) } };
}

/** Read the answer text + token counts out of a provider's JSON reply. */
function parseReply(who, body) {
  const b = body && typeof body === 'object' ? body : {};
  if (who === 'chatgpt') {
    let text = typeof b.output_text === 'string' ? b.output_text : '';
    if (!text && Array.isArray(b.output)) {
      for (const item of b.output) {
        if (!item || item.type !== 'message' || !Array.isArray(item.content)) continue;
        for (const c of item.content) if (c && c.type === 'output_text' && typeof c.text === 'string') text += c.text;
        // a refusal part is the AI declining
        if (!text && item.content.some((c) => c && c.type === 'refusal')) return { ok: false, error: 'API_REFUSED' };
      }
    }
    const u = b.usage || {};
    return { ok: !!text, error: text ? undefined : 'API_EMPTY', text, in: Number(u.input_tokens) || 0, out: Number(u.output_tokens) || 0 };
  }
  if (who === 'claude') {
    const text = (Array.isArray(b.content) ? b.content : []).filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('');
    if (!text && b.stop_reason === 'refusal') return { ok: false, error: 'API_REFUSED' };
    const u = b.usage || {};
    return { ok: !!text, error: text ? undefined : 'API_EMPTY', text, in: Number(u.input_tokens) || 0, out: Number(u.output_tokens) || 0 };
  }
  const cand = Array.isArray(b.candidates) ? b.candidates[0] : null;
  const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
  const text = parts.filter((p) => p && typeof p.text === 'string' && !p.thought).map((p) => p.text).join('');
  if (!text && ((b.promptFeedback && b.promptFeedback.blockReason) || (cand && /SAFETY|BLOCK|PROHIBITED/.test(String(cand.finishReason || ''))))) return { ok: false, error: 'API_REFUSED' };
  const u = b.usageMetadata || {};
  return { ok: !!text, error: text ? undefined : 'API_EMPTY', text, in: Number(u.promptTokenCount) || 0, out: Number(u.candidatesTokenCount) || 0 };
}

// ---------------------------------------------------------------------------------- 💻 is the local model answering?
const DEFAULT_LOCAL_ENDPOINT = 'http://127.0.0.1:11434/v1';
const LOCAL_PROBE_MS = 1500;
const LOCAL_CACHE_MS = 4000;
const sentence = (t) => (/[.?!]$/.test(String(t)) ? String(t) : `${t}.`);
const LOCAL_SAY = {
  NO_LOCAL_MODEL: "no local model is chosen for Alfred (🎩 Alfred → his AI)",
  LOCAL_NOT_ANSWERING: "nothing answered on this PC — is Ollama (or your local AI server) installed and running?",
  LOCAL_MODEL_MISSING: "the local AI server is running but doesn't have the chosen model — download it, or pick one it has",
  LOCAL_BAD_ANSWER: "something answered at the local AI's address, but not like an AI server",
};
/** "llama3.1:latest" ≈ "llama3.1"; "qwen2.5" ≈ "qwen2.5:7b"; "models/x.gguf" ≈ "x.gguf" (lenient on tags and paths). */
function sameLocalModel(listed, wanted) {
  const norm = (v) => String(v || '').trim().toLowerCase().replace(/:latest$/, '');
  const a = norm(listed), b = norm(wanted);
  if (!a || !b) return false;
  if (a === b) return true;
  const tail = (v) => v.split('/').pop();
  if (tail(a) === tail(b)) return true;
  return !b.includes(':') && tail(a).split(':')[0] === tail(b); // no tag wanted → any tag of that model
}
function createLocalProbe(deps = {}) {
  const f = deps.fetch || (typeof fetch === 'function' ? fetch : null);
  const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : LOCAL_PROBE_MS;
  const cacheMs = Number(deps.cacheMs) >= 0 && deps.cacheMs != null ? Number(deps.cacheMs) : LOCAL_CACHE_MS;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const log = (d) => { try { if (typeof deps.log === 'function') deps.log('lanes', d); } catch (_) {} };
  let cache = null; // { key, at, value }
  let inflight = null; // { key, promise }

  async function getJson(url) {
    if (typeof f !== 'function') return { ok: false };
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    const limit = new Promise((resolve) => { timer = setTimeout(() => { try { if (ctl) ctl.abort(); } catch (_) {} resolve({ ok: false, timeout: true }); }, timeoutMs); });
    const go = (async () => {
      try {
        const r = await f(url, ctl ? { signal: ctl.signal } : {});
        if (!r || !r.ok) return { ok: false, http: (r && r.status) || 0 };
        let j = null; try { j = await r.json(); } catch (_) { j = null; }
        return { ok: true, json: j };
      } catch (e) { return { ok: false, timeout: !!(e && e.name === 'AbortError') }; }
    })();
    try { return await Promise.race([go, limit]); } finally { clearTimeout(timer); }
  }
  const answer = (code, extra) => Object.assign({ ready: !code, code: code || null, say: code ? LOCAL_SAY[code] : null }, extra || {});

  async function check(model, endpoint) {
    const ep = String(endpoint || DEFAULT_LOCAL_ENDPOINT).trim().replace(/\/+$/, '');
    const base = ep.replace(/\/v1$/i, '');
    const v1 = /\/v1$/i.test(ep) ? ep : `${ep}/v1`;
    let names = null, kind = null;
    const t0 = now();
    const a = await getJson(`${base}/api/tags`); // Ollama
    if (a.ok && a.json && Array.isArray(a.json.models)) { kind = 'ollama'; names = a.json.models.map((m) => m && (m.name || m.model)).filter(Boolean).map(String); }
    else if (!a.timeout && (a.ok || a.http)) { // a server answered, just not Ollama's way → the OpenAI-style list
      const b = await getJson(`${v1}/models`);
      if (b.ok && b.json && Array.isArray(b.json.data)) { kind = 'openai'; names = b.json.data.map((m) => m && (m.id || m.name)).filter(Boolean).map(String); }
      else if (!b.timeout && (b.ok || b.http)) { log({ step: 'local-probe', outcome: 'LOCAL_BAD_ANSWER', ms: now() - t0 }); return answer('LOCAL_BAD_ANSWER'); }
    }
    if (!names) { log({ step: 'local-probe', outcome: 'LOCAL_NOT_ANSWERING', ms: now() - t0 }); return answer('LOCAL_NOT_ANSWERING'); }
    if (!names.some((n) => sameLocalModel(n, model))) { log({ step: 'local-probe', outcome: 'LOCAL_MODEL_MISSING', models: names.length, ms: now() - t0 }); return answer('LOCAL_MODEL_MISSING', { kind }); }
    return answer(null, { kind });
  }

  /** → { ready, code, say, kind? }  (cached for a few seconds; one probe at a time; never throws) */
  async function status() {
    try {
      let c = null;
      try { c = (typeof deps.config === 'function' ? await deps.config() : null) || {}; } catch (_) { c = {}; }
      const model = String(c.model || '').trim();
      if (!model) return answer('NO_LOCAL_MODEL');
      const key = `${model}\n${c.endpoint || ''}`;
      if (cache && cache.key === key && now() - cache.at < cacheMs) return cache.value;
      if (inflight && inflight.key === key) return await inflight.promise;
      const promise = check(model, c.endpoint).catch(() => answer('LOCAL_NOT_ANSWERING'));
      inflight = { key, promise };
      try {
        const value = await promise;
        cache = { key, at: now(), value };
        return value;
      } finally { if (inflight && inflight.promise === promise) inflight = null; }
    } catch (_) { return answer('LOCAL_NOT_ANSWERING'); }
  }
  return { status, ready: async () => !!(await status()).ready, clear: () => { cache = null; } };
}

function createLanes(deps) {
  const d = deps || {};
  const now = typeof d.now === 'function' ? d.now : Date.now;
  const doFetch = typeof d.fetch === 'function' ? d.fetch : (typeof fetch === 'function' ? fetch : null);
  const secrets = d.secrets || { available: () => false, has: () => false, get: () => '' };
  const panes = d.panes || {};
  const local = d.local || null;
  const store = d.settings || null;
  const log = (kind, detail) => { try { if (typeof d.log === 'function') d.log(kind, detail); } catch (_) {} };
  const notifyOut = (n) => { try { if (typeof d.notify === 'function') d.notify(n); } catch (_) {} };

  let s = normalize(store && typeof store.load === 'function' ? (() => { try { return store.load(); } catch (_) { return null; } })() : null);
  const save = () => { try { if (store && typeof store.save === 'function') store.save(s); } catch (_) { log('lanes', { step: 'save', outcome: 'error', severity: 'warn' }); } };

  const webDown = {};     // site -> { at, code }  (the pane failed; skipped until healthy again)
  const lastLane = {};    // who -> the lane that answered last
  const lastSwitch = {};  // who -> { from, to, code, at }
  const notifiedAt = {};  // key -> ms
  const lastError = {};   // who -> { lane, code, at }

  const hasKey = (who) => { try { return !!(SITES.includes(who) && secrets.has(who)); } catch (_) { return false; } };
  const apiOn = (who) => SITES.includes(who) && s.api[who].enabled && hasKey(who);
  const localOnFor = (who) => (who === 'local' ? true : !!s.localFor[who]);
  // → { ready, code, say }: local.status() when given (the real probe, with its plain reason), else local.ready()
  async function localCheck() {
    if (!local || typeof local.ask !== 'function') return { ready: false, code: 'NO_LOCAL_MODEL', say: LOCAL_SAY.NO_LOCAL_MODEL };
    try {
      if (typeof local.status === 'function') {
        const r = (await local.status()) || {};
        return r.ready ? { ready: true, code: null, say: null } : { ready: false, code: String(r.code || 'LOCAL_NOT_ANSWERING').slice(0, 40), say: r.say || LOCAL_SAY[r.code] || LOCAL_SAY.LOCAL_NOT_ANSWERING };
      }
      const ok = typeof local.ready === 'function' ? !!(await local.ready()) : true;
      return ok ? { ready: true, code: null, say: null } : { ready: false, code: 'NO_LOCAL_MODEL', say: LOCAL_SAY.NO_LOCAL_MODEL };
    } catch (_) { return { ready: false, code: 'LOCAL_NOT_ANSWERING', say: LOCAL_SAY.LOCAL_NOT_ANSWERING }; }
  }
  const safeProblem = (site) => { try { return typeof panes.problem === 'function' ? panes.problem(site) : null; } catch (_) { return null; } };
  const safeState = (site) => { try { return typeof panes.state === 'function' ? panes.state(site) : null; } catch (_) { return null; } };

  function notify(key, n, force) {
    const t = now();
    if (!force && notifiedAt[key] && t - notifiedAt[key] < NOTIFY_GAP_MS) return;
    notifiedAt[key] = t;
    log('lanes', { step: 'notice', who: n.who, type: n.type, from: n.from, to: n.to, code: n.code });
    notifyOut(n);
  }

  // Is the web pane usable now? { ok:true } | { ok:false, code } — also clears a "down" mark once it's healthy.
  function webHealth(site) {
    if (!SITES.includes(site)) return { ok: false, code: 'NO_PANE' };
    if (s.officialOnly) return { ok: false, code: 'OFFICIAL_ONLY' };
    if (typeof panes.ask !== 'function') return { ok: false, code: 'NO_PANE' };
    const p = safeProblem(site);
    if (p && WEB_DOWN_PROBLEMS.has(p.code)) return { ok: false, code: p.code };
    const st = safeState(site) || {};
    if (BAD_STATES.has(st.state)) return { ok: false, code: String(st.problem || st.state).toUpperCase() };
    if (st.state === 'repairing' && typeof st.since === 'number' && now() - st.since > REPAIR_GRACE_MS) return { ok: false, code: String(st.problem || 'REPAIRING').toUpperCase() };
    const down = webDown[site];
    if (down) {
      const proven = typeof st.last_probe_ok_at === 'number' && st.last_probe_ok_at > down.at;
      if (!proven && now() - down.at < RECHECK_MS) return { ok: false, code: down.code };
      delete webDown[site];
      log('lanes', { step: 'web-healthy', who: site, how: proven ? 'checkin' : 'recheck' });
    }
    return { ok: true };
  }

  // The lanes for one request, in the user's order: [{ lane, ready, why }]
  async function plan(who, { attach } = {}) {
    const order = cleanOrder(s.order[who], who).filter((l) => !(s.officialOnly && l === 'web'));
    const out = [];
    for (const lane of order) {
      if (lane === 'web') { const h = webHealth(who); out.push({ lane, ready: h.ok, why: h.ok ? null : h.code }); continue; }
      if (attach) { out.push({ lane, ready: false, why: 'NEEDS_WEB_FOR_PICTURE' }); continue; }
      if (lane === 'api') out.push({ lane, ready: apiOn(who), why: !SITES.includes(who) ? 'NO_API' : !s.api[who].enabled ? 'LANE_OFF' : !hasKey(who) ? 'NO_KEY' : null });
      else if (lane === 'local') {
        const on = localOnFor(who);
        const c = on ? await localCheck() : null;
        const ready = !!(c && c.ready);
        out.push(Object.assign({ lane, ready, why: !on ? 'LANE_OFF' : ready ? null : c.code }, on && !ready && c.say ? { say: c.say } : {}));
      }
    }
    return out;
  }

  function addUsage(who, inTok, outTok) {
    const m = new Date(now()).toISOString().slice(0, 7);
    if (!s.usage[m]) s.usage[m] = {};
    const u = s.usage[m][who] || (s.usage[m][who] = { calls: 0, in: 0, out: 0 });
    u.calls++; u.in += inTok || 0; u.out += outTok || 0;
    const months = Object.keys(s.usage).sort();
    while (months.length > 3) delete s.usage[months.shift()];
    save();
  }

  async function callApi(who, prompt, { timeoutMs, signal } = {}) {
    if (!apiOn(who)) return { ok: false, error: !s.api[who] || !s.api[who].enabled ? 'LANE_OFF' : 'NO_KEY' };
    if (!doFetch) return { ok: false, error: 'API_NETWORK' };
    let key = '';
    try { key = String(secrets.get(who) || ''); } catch (_) { key = ''; }
    if (!key) return { ok: false, error: 'NO_KEY' };
    const req = buildRequest(who, { key, model: s.api[who].model, prompt, maxTokens: s.maxTokens });
    key = '';
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, Math.max(1000, Number(timeoutMs) || 300000));
    const onAbort = () => ctl.abort();
    try { if (signal) { if (signal.aborted) ctl.abort(); else signal.addEventListener('abort', onAbort, { once: true }); } } catch (_) {}
    try {
      let res;
      try { res = await doFetch(req.url, Object.assign({}, req.init, { signal: ctl.signal })); }
      catch (_) { return { ok: false, error: timedOut ? 'API_TIMEOUT' : signal && signal.aborted ? 'CANCELLED' : 'API_NETWORK' }; }
      if (!res || !res.ok) { try { if (res && res.text) await res.text(); } catch (_) {} return { ok: false, error: httpError(res ? res.status : 0), status: res ? res.status : 0 }; }
      let body;
      try { body = await res.json(); } catch (_) { return { ok: false, error: 'API_EMPTY' }; }
      const r = parseReply(who, body);
      if (r.ok) addUsage(who, r.in, r.out);
      return r;
    } finally {
      clearTimeout(timer);
      try { if (signal) signal.removeEventListener('abort', onAbort); } catch (_) {}
    }
  }

  async function callLocal(prompt, { timeoutMs, signal } = {}) {
    if (!local || typeof local.ask !== 'function') return { ok: false, error: 'NO_LOCAL_MODEL' };
    let r;
    try { r = await local.ask(String(prompt), { signal, timeoutMs }); } catch (_) { r = null; }
    if (!r || !r.ok || typeof r.text !== 'string' || !r.text.trim()) return { ok: false, error: String((r && r.error) || 'LOCAL_FAILED').toUpperCase().slice(0, 40) };
    return { ok: true, text: r.text };
  }

  async function runLane(lane, who, prompt, o) {
    if (lane === 'web') {
      let r;
      try { r = await panes.ask(who, prompt, Object.assign({}, o.paneOpts || {}, { timeoutMs: o.timeoutMs, signal: o.signal }, o.attach ? { attach: o.attach } : {})); }
      catch (_) { r = { ok: false, error: 'ERROR' }; }
      return r || { ok: false, error: 'ERROR' };
    }
    if (lane === 'api') return callApi(who, prompt, o);
    return callLocal(prompt, o);
  }

  function switchText(who, from, to, code) {
    const L = LABEL[who];
    if (from === 'web') {
      const why = PAGE_CHANGED.has(code) ? 'page changed' : code === 'TURNED_OFF' ? 'pane is turned off' : code === 'SIGNED_OUT' || code === 'LOGGED_OUT' ? 'pane is signed out'
        : code === 'USAGE_LIMIT' ? 'pane hit its usage limit' : code === 'CAPTCHA' ? 'pane is asking "are you human?"' : "pane isn't working right now";
      return `${L}'s ${why} — I switched to its ${LANE_NAME[to]} lane${to === 'api' ? ' (paid, your key)' : ''}. I'll go back to the pane when it works again.`;
    }
    return `${L}'s ${LANE_NAME[from]} lane didn't answer (${code || 'error'}) — I used its ${LANE_NAME[to]} lane instead.`;
  }

  /**
   * ask({ who, prompt, attach?, timeoutMs, signal, paneOpts? }) -> { ok, text, who, lane, switched? } |
   *   { ok:false, error, who, lane?, tried:[{lane, error|skipped}], say }
   */
  async function ask(req) {
    const r = req || {};
    const who = r.who;
    const t0 = now();
    if (!WHO.includes(who)) return { ok: false, error: 'BAD_WHO', who };
    if (typeof r.prompt !== 'string' || !r.prompt.trim()) return { ok: false, error: 'BAD_PROMPT', who };
    let steps = await plan(who, { attach: r.attach });
    const first = steps.length ? steps[0].lane : null;
    const tried = [];
    let blocked = null; // the first lane's reason, for the switch notice
    if (r.skipWeb) { // the Akọwe bridge types into panes itself: here only the other lanes
      const w = steps.find((x) => x.lane === 'web');
      if (w) blocked = w.why || 'WEB_NOT_USED';
      steps = steps.filter((x) => x.lane !== 'web');
    }
    for (const step of steps) {
      if (r.signal && r.signal.aborted) return { ok: false, error: 'CANCELLED', who, tried };
      if (!step.ready && step.lane === 'web' && !s.autoSwitch) step.ready = true; // switching off: the pane answers for itself, as before
      if (!step.ready) { tried.push({ lane: step.lane, skipped: step.why }); if (!blocked) blocked = step.why; continue; }
      const res = await runLane(step.lane, who, r.prompt, r);
      if (res && res.ok) {
        const out = { ok: true, text: String(res.text || ''), who, lane: step.lane };
        if (res.seq) out.seq = res.seq;
        const prev = lastLane[who];
        lastLane[who] = step.lane;
        if (step.lane !== first && first) {
          const code = blocked || 'ERROR';
          out.switched = { from: first, to: step.lane, code, say: switchText(who, first, step.lane, code) };
          lastSwitch[who] = { from: first, to: step.lane, code, at: now() };
          notify(`switch:${who}:${first}:${step.lane}`, { type: 'switched', who, from: first, to: step.lane, code, text: out.switched.say }, prev !== step.lane);
        } else if (step.lane === 'web' && prev && prev !== 'web') {
          notify(`back:${who}`, { type: 'back', who, from: prev, to: 'web', text: `${LABEL[who]}'s page works again — I'm back to using its web pane.` }, true);
        }
        log('lanes', { step: 'ask', who, lane: step.lane, outcome: 'answered', switched: out.switched ? out.switched.code : undefined, chars: out.text.length, ms: now() - t0 });
        return out;
      }
      const code = String((res && (res.error || res.code)) || 'ERROR');
      tried.push({ lane: step.lane, error: code });
      lastError[who] = { lane: step.lane, code, at: now() };
      if (code === 'CANCELLED') return Object.assign({}, res, { ok: false, error: 'CANCELLED', who, lane: step.lane, tried });
      if (step.lane === 'web') {
        const fallthrough = WEB_FALLTHROUGH.has(code) || (code === 'TIMEOUT' && res && res.typed === false);
        if (!fallthrough || !s.autoSwitch) {
          log('lanes', { step: 'ask', who, lane: 'web', outcome: code, ms: now() - t0 });
          return Object.assign({}, res, { who, lane: 'web' }); // as before: a busy / still-answering pane is not a reason to spend money
        }
        webDown[who] = { at: now(), code: (res && res.code) || code };
      } else if (!s.autoSwitch) break;
      if (!blocked) blocked = (res && res.code) || code;
    }
    const lastTry = tried.filter((x) => x.error).pop();
    const say = !steps.length || (s.officialOnly && !steps.some((x) => x.ready)) ? `${LABEL[who]} has no lane to use ("Official only" is on and it has no API key or local model lane).`
      : r.attach && !steps.some((x) => x.lane === 'web' && x.ready) ? `Pictures can only go through ${LABEL[who]}'s web pane, and it isn't usable right now.`
        : lastTry ? `${LABEL[who]} couldn't answer on any lane (${tried.map((x) => `${LANE_NAME[x.lane]}: ${x.error || x.skipped}`).join(', ')}).`
          : `${LABEL[who]} has no working lane right now (${tried.map((x) => `${LANE_NAME[x.lane]}: ${x.skipped}`).join(', ')}).`;
    log('lanes', { step: 'ask', who, outcome: 'NO_LANE', tried: tried.map((x) => `${x.lane}:${x.error || x.skipped}`).join(','), ms: now() - t0, severity: 'warn' });
    const firstErr = tried.find((x) => x.error);
    return { ok: false, error: lastTry ? lastTry.error : (firstErr ? firstErr.error : 'NO_LANE'), code: blocked || undefined, who, tried, say, say_api: lastTry && API_SAY[lastTry.error] };
  }

  // ---- what the rest of the app asks -------------------------------------------------------------------------
  /** Can a lane other than the web pane answer for this AI right now (sync, no network)? */
  function hasAlt(who) {
    if (!SITES.includes(who)) return false;
    if (apiOn(who)) return true;
    return !!s.localFor[who] && !!local && typeof local.ask === 'function';
  }
  /** Should a request for this AI skip the pane and go to the other lanes first? */
  function laneFirst(who) {
    if (!SITES.includes(who)) return false;
    if (s.officialOnly) return true;
    const order = cleanOrder(s.order[who], who);
    if (order[0] !== 'web' && hasAlt(who)) return true;
    return s.autoSwitch && !webHealth(who).ok && hasAlt(who);
  }
  /** A pane problem as the yt / av "is this AI available?" checks see it: null when another lane covers it. */
  function coverProblem(who, p) {
    if (!SITES.includes(who)) return p || null;
    if (s.officialOnly) return hasAlt(who) ? null : { code: 'OFFICIAL_ONLY', say: `"Official only" is on and ${LABEL[who]} has no API key or local model lane` };
    if (p && WEB_DOWN_PROBLEMS.has(p.code) && hasAlt(who) && s.autoSwitch) return null;
    return p || null;
  }

  function publicSettings() {
    return {
      officialOnly: s.officialOnly, autoSwitch: s.autoSwitch, maxTokens: s.maxTokens,
      order: JSON.parse(JSON.stringify(s.order)), api: JSON.parse(JSON.stringify(s.api)), localFor: Object.assign({}, s.localFor),
      prices: JSON.parse(JSON.stringify(s.prices)), lastDailyAt: s.lastDailyAt,
    };
  }
  function get() {
    let safe = false;
    try { safe = !!secrets.available(); } catch (_) { safe = false; }
    return {
      ok: true, settings: publicSettings(), keys: Object.fromEntries(SITES.map((w) => [w, hasKey(w)])), secureStorage: safe,
      providers: Object.fromEntries(SITES.map((w) => [w, { name: PROVIDERS[w].name, defaultModel: PROVIDERS[w].model, keys: PROVIDERS[w].keys }])),
      labels: Object.assign({}, LABEL), lanes: LANES.slice(),
    };
  }
  /** set(patch): only the known settings; keys never come through here (ai-lanes-main.js seals them). */
  function set(patch) {
    const p = patch && typeof patch === 'object' ? patch : {};
    const merged = Object.assign(publicSettings(), { usage: s.usage });
    if ('officialOnly' in p) { if (typeof p.officialOnly !== 'boolean') return { ok: false, error: 'BAD_ARGS', message: 'officialOnly must be true or false' }; merged.officialOnly = p.officialOnly; }
    if ('autoSwitch' in p) { if (typeof p.autoSwitch !== 'boolean') return { ok: false, error: 'BAD_ARGS', message: 'autoSwitch must be true or false' }; merged.autoSwitch = p.autoSwitch; }
    if ('maxTokens' in p) merged.maxTokens = p.maxTokens;
    if (p.order && typeof p.order === 'object') for (const w of WHO) if (Array.isArray(p.order[w])) merged.order[w] = p.order[w];
    if (p.api && typeof p.api === 'object') {
      for (const w of SITES) {
        const a = p.api[w];
        if (!a || typeof a !== 'object') continue;
        if ('model' in a && (typeof a.model !== 'string' || !MODEL_RE.test(a.model.trim()))) return { ok: false, error: 'BAD_ARGS', message: `That model name for ${LABEL[w]} doesn't look right (letters, digits, . - _ : / only).` };
        merged.api[w] = Object.assign({}, merged.api[w], a);
      }
    }
    if (p.localFor && typeof p.localFor === 'object') for (const w of SITES) if (typeof p.localFor[w] === 'boolean') merged.localFor[w] = p.localFor[w];
    if (p.prices && typeof p.prices === 'object') for (const w of SITES) if (p.prices[w] && typeof p.prices[w] === 'object') merged.prices[w] = Object.assign({}, merged.prices[w], p.prices[w]);
    const was = s.officialOnly;
    s = normalize(merged);
    save();
    if (was !== s.officialOnly) log('lanes', { step: 'official-only', on: s.officialOnly });
    log('lanes', { step: 'set', outcome: 'saved', apiOn: SITES.filter((w) => s.api[w].enabled).length, localOn: SITES.filter((w) => s.localFor[w]).length });
    const warn = SITES.filter((w) => s.api[w].enabled && !hasKey(w)).map((w) => `${LABEL[w]}'s API lane is on but has no key yet — it is skipped until you add one.`);
    return Object.assign(get(), { saved: true, warnings: warn });
  }

  function estCost(who, u) {
    const p = s.prices[who];
    if (!p || p.in == null || p.out == null || !u) return null;
    return Math.round(((u.in / 1e6) * p.in + (u.out / 1e6) * p.out) * 100) / 100;
  }

  async function status() {
    const month = new Date(now()).toISOString().slice(0, 7);
    const per = {};
    for (const w of WHO) {
      const steps = await plan(w);
      const active = (steps.find((x) => x.ready) || {}).lane || null;
      const u = (s.usage[month] || {})[w] || { calls: 0, in: 0, out: 0 };
      per[w] = {
        label: LABEL[w], order: cleanOrder(s.order[w], w), active, lanes: steps,
        web: SITES.includes(w) ? { ok: webHealth(w).ok, problem: webHealth(w).ok ? null : webHealth(w).code, down: !!webDown[w] } : null,
        api: SITES.includes(w) ? { enabled: s.api[w].enabled, hasKey: hasKey(w), model: s.api[w].model, provider: PROVIDERS[w].name } : null,
        local: { enabled: localOnFor(w) },
        reason: (() => { if (steps.some((x) => x.ready)) return null; const l = steps.find((x) => x.lane === 'local' && x.say); return l ? sentence(`${LABEL.local}: ${l.say}`) : null; })(),
        lastLane: lastLane[w] || null, lastSwitch: lastSwitch[w] || null, lastError: lastError[w] || null,
        usage: Object.assign({}, u, { month, cost: SITES.includes(w) ? estCost(w, u) : null }),
      };
    }
    const problems = [];
    for (const w of SITES) {
      const x = per[w];
      if (!x.active) problems.push({ who: w, code: 'NO_LANE', text: s.officialOnly ? `${LABEL[w]}: "Official only" is on and it has no API key or local model lane.` : `${LABEL[w]}: no lane works right now (${x.lanes.map((l) => `${LANE_NAME[l.lane]}: ${l.why || 'ok'}`).join(', ')}).` });
      else if (x.active !== x.order.filter((l) => !(s.officialOnly && l === 'web'))[0]) problems.push({ who: w, code: 'SWITCHED', text: `${LABEL[w]} is using its ${LANE_NAME[x.active]} lane (the ${LANE_NAME[x.order[0]]} isn't usable now).` });
    }
    let safe = false;
    try { safe = !!secrets.available(); } catch (_) { safe = false; }
    return { ok: true, officialOnly: s.officialOnly, autoSwitch: s.autoSwitch, secureStorage: safe, who: per, problems, lastDailyAt: s.lastDailyAt,
      verdict: problems.some((p) => p.code === 'NO_LANE') ? 'warn' : 'ok' };
  }

  /** test({ who, lane }): one tiny real question on that lane ('web' is the pane's own check-in, done by main). */
  async function test({ who, lane, timeoutMs, signal } = {}) {
    if (!WHO.includes(who) || !LANES.includes(lane)) return { ok: false, error: 'BAD_ARGS', message: 'Pick an AI and a lane.' };
    if (lane === 'web') return { ok: false, error: 'USE_CHECKIN' };
    if (lane === 'api' && !SITES.includes(who)) return { ok: false, error: 'NO_API', message: 'This one has no API lane.' };
    if (lane === 'api' && !s.api[who].enabled) return { ok: false, error: 'LANE_OFF', message: `Switch ${LABEL[who]}'s API lane on first (each test is a small paid call on your key).` };
    if (lane === 'api' && !hasKey(who)) return { ok: false, error: 'NO_KEY', message: `Add ${LABEL[who]}'s API key first.` };
    if (lane === 'local') {
      const c = await localCheck();
      if (!c.ready) return { ok: false, error: c.code, message: sentence(`${LABEL.local} isn't ready: ${c.say}`) };
    }
    const t0 = now();
    const r = lane === 'api' ? await callApi(who, 'Reply with only this word: READY', { timeoutMs: timeoutMs || 60000, signal })
      : await callLocal('Reply with only this word: READY', { timeoutMs: timeoutMs || 120000, signal });
    const ms = now() - t0;
    log('lanes', { step: 'test', who, lane, outcome: r.ok ? 'answered' : r.error, ms });
    if (!r.ok) return { ok: false, error: r.error, ms, message: `${LABEL[who]} — ${LANE_NAME[lane]}: ${API_SAY[r.error] || r.error}.` };
    const good = /READY/i.test(r.text);
    return { ok: true, ms, answered: true, followed: good, message: `${LABEL[who]} — ${LANE_NAME[lane]} works (${(ms / 1000).toFixed(1)} s)${good ? '' : ', though it didn\'t answer exactly as asked'}.` };
  }

  // ---- 🌅 the site-change early warning ------------------------------------------------------------------------
  const reported = {}; // site -> code reported last
  /** checkSites({ site: { state, problem } }) -> [{ who, code, text, switched, to? }] — and marks broken panes down. */
  function checkSites(states) {
    const out = [];
    for (const site of SITES) {
      const st = states && states[site];
      if (!st) continue;
      const L = LABEL[site];
      if (BAD_STATES.has(st.state)) {
        const code = String(st.problem || 'UNKNOWN').toUpperCase();
        webDown[site] = { at: now(), code };
        if (reported[site] === code) continue;
        reported[site] = code;
        const what = PAGE_CHANGED.has(code) ? `${L}'s page changed` : code === 'LOGGED_OUT' ? `${L} is logged out` : code === 'CAPTCHA' ? `${L} is asking "are you human?"`
          : code === 'USAGE_LIMIT' ? `${L} hit its usage limit` : `${L}'s page isn't working (${code})`;
        const alt = s.officialOnly ? null : ['api', 'local'].find((l) => cleanOrder(s.order[site], site).includes(l) && (l === 'api' ? apiOn(site) : hasAlt(site) && s.localFor[site]));
        const text = alt ? `${what} — I switched to its ${LANE_NAME[alt]} lane${alt === 'api' ? ' (paid, your key)' : ''} until it works again.`
          : `${what} and it has no other lane yet — open its 🎯 card to fix the page, or add an API key / local model in ⚙ AI lanes.`;
        out.push({ who: site, code, text, switched: !!alt, to: alt || undefined, pageChanged: PAGE_CHANGED.has(code) });
      } else if (st.state === 'ok' && reported[site]) {
        delete reported[site];
        delete webDown[site];
        out.push({ who: site, code: 'OK', text: `${L}'s page works again — back to its web pane.`, switched: false });
      }
    }
    return out;
  }
  function markDaily(at) { s.lastDailyAt = at || now(); save(); }

  return {
    ask, status, get, set, test, checkSites, coverProblem, laneFirst, hasAlt, markDaily, plan,
    officialOnly: () => s.officialOnly, settings: () => publicSettings(), webHealth,
    _webDown: webDown,
  };
}

function createDailyCheck(deps) {
  const d = deps || {};
  const now = typeof d.now === 'function' ? d.now : Date.now;
  const everyMs = Number(d.everyMs) || 24 * 3600000;
  const firstDelayMs = Number(d.firstDelayMs) || 5 * 60000;
  const settleMs = Number(d.settleMs) >= 0 && d.settleMs != null ? Number(d.settleMs) : 3 * 60000;
  const log = (k, x) => { try { if (typeof d.log === 'function') d.log(k, x); } catch (_) {} };
  let timer = null;
  let running = false;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  async function runNow({ reason = 'daily' } = {}) {
    if (running) return { ok: false, error: 'RUNNING' };
    running = true;
    try {
      const lanes = d.lanes;
      if (lanes.officialOnly()) { lanes.markDaily(now()); log('lanes', { step: 'daily', outcome: 'skipped-official-only' }); return { ok: true, skipped: 'OFFICIAL_ONLY', reports: [] }; }
      let started = { started: [], skipped: {} };
      try { started = (await d.probe()) || started; } catch (_) {}
      if (settleMs) await wait(settleMs);
      let states = {};
      try { states = (await d.readStates()) || {}; } catch (_) { states = {}; }
      const reports = lanes.checkSites(states);
      for (const r of reports) { try { if (typeof d.notify === 'function') d.notify(Object.assign({ type: r.code === 'OK' ? 'back' : 'warning' }, r)); } catch (_) {} }
      lanes.markDaily(now());
      log('lanes', { step: 'daily', reason, started: (started.started || []).length, warnings: reports.filter((r) => r.code !== 'OK').length });
      return { ok: true, started: started.started || [], reports };
    } finally { running = false; }
  }
  function schedule(ms) {
    if (d.noTimers) return;
    clearTimeout(timer);
    timer = setTimeout(() => { runNow().catch(() => {}).finally(() => schedule(everyMs)); }, ms);
    if (timer && timer.unref) timer.unref();
  }
  function start() {
    const last = (d.lanes.settings() || {}).lastDailyAt;
    const due = last ? Math.max(firstDelayMs, last + everyMs - now()) : firstDelayMs;
    schedule(due);
  }
  function stop() { clearTimeout(timer); timer = null; }
  return { start, stop, runNow, running: () => running };
}

module.exports = { createLanes, createDailyCheck, createLocalProbe, sameLocalModel, LOCAL_SAY, DEFAULT_LOCAL_ENDPOINT, buildRequest, parseReply, normalize, defaults, PROVIDERS, SITES, WHO, LANES, LABEL, LANE_NAME, LANE_ICON, API_SAY, WEB_DOWN_PROBLEMS };
