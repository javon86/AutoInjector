// test/controls.test.js — runs the REAL controls.html/controls.js in jsdom
// with window.api stubbed the way preload.js exposes it, focused on the
// window/pane collapse feature added alongside conversation.js's collapse
// support (see conversation.test.js's matching suite). Doesn't re-test
// every existing button — test/run.js already covers the backend logic
// those call into; this is specifically about DOM behavior that only lives
// in controls.js itself. Run with: node test/controls.test.js
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log(`  ok   - ${msg}`); }
  else { failed++; console.log(`  FAIL - ${msg}`); }
  return cond;
}

function makeApi({ initialPrompts, pickResult, selfTestResult, tunerRunResult, loginSaveResult, loginFillResult } = {}) {
  const calls = [];
  const savedLogins = { chatgpt: [], claude: [], gemini: [] };
  let nextLoginId = 1;
  let windowCollapseCb = null;
  let captureCb = null;
  let houseRuleCb = null;
  let promptsChangedCb = null;
  let logCb = null;
  let tunerStateCb = null;
  let prompts = initialPrompts || [{ id: 1, name: "System Test", text: { chatgpt: "hi chatgpt", claude: "hi claude", gemini: "hi gemini" } }];
  let nextPromptId = prompts.reduce((m, p) => Math.max(m, p.id + 1), 1);
  const routing = { chatgpt: [], claude: [], gemini: [] };
  const noop = async () => ({ ok: true });
  const api = {
    calls,
    fireWindowCollapseChanged: (payload) => windowCollapseCb && windowCollapseCb(payload),
    fireCapture: (turn) => captureCb && captureCb(turn),
    fireHouseRuleState: (hr) => houseRuleCb && houseRuleCb(hr),
    firePromptsChanged: (p) => promptsChangedCb && promptsChangedCb(p),
    fireLog: (entry) => logCb && logCb(entry),
    fireTunerState: (payload) => tunerStateCb && tunerStateCb(payload),
    sendCompose: noop, sendForward: noop, regenerate: noop,
    setRouting: async (source, target, on) => {
      calls.push({ fn: "setRouting", source, target, on });
      if (on) { if (!routing[source].includes(target)) routing[source].push(target); }
      else { routing[source] = routing[source].filter((t) => t !== target); }
      return { ok: true, routing: JSON.parse(JSON.stringify(routing)) };
    },
    pauseAllRouting: noop, stopAllRouting: noop, autoAllRouting: noop,
    phoneInfo: async () => ({ ok: true, url: calls._lan ? "http://192.168.1.9:8765/m?token=abc" : null, lanEnabled: !!calls._lan, lanIp: "192.168.1.9", port: 8765, hasToken: true }),
    phoneSetLan: async (enabled) => { calls._lan = !!enabled; calls.push({ fn: "phoneSetLan", enabled: !!enabled }); return { ok: true, url: enabled ? "http://192.168.1.9:8765/m?token=abc" : null, lanEnabled: !!enabled, lanIp: "192.168.1.9", port: 8765, hasToken: true }; },
    silenceAll: async () => { calls.push({ fn: "silenceAll" }); return { ok: true, global: { routing: { chatgpt: [], claude: [], gemini: [] }, mesh: false, enabled: { chatgpt: true, claude: true, gemini: true } } }; },
    setParticipant: noop,
    startHouseRule: async (mode, topic, rounds) => { calls.push({ fn: "startHouseRule", mode, topic, rounds }); return { ok: true, houseRule: { mode, active: true, paused: false, topic, rounds, roundNum: 0, roles: {}, nextSpeaker: null } }; },
    stopHouseRule: async () => { calls.push({ fn: "stopHouseRule" }); return { ok: true, houseRule: { mode: null, active: false, paused: false, topic: "", rounds: 0, roundNum: 0, roles: {}, nextSpeaker: null }, global: { routing: { chatgpt: [], claude: [], gemini: [] }, enabled: {}, waiting: {}, meshActive: false, customRole: {} } }; },
    pauseHouseRule: noop, resumeHouseRule: noop, wrapUpBrainstorm: noop,
    setRole: async (site, role) => { calls.push({ fn: "setRole", site, role }); return { ok: true }; },
    setZoom: async (site, factor) => { calls.push({ fn: "setZoom", site, factor }); return { ok: true, factor }; },
    pickSelector: async (site, role) => { calls.push({ fn: "pickSelector", site, role }); return pickResult || { ok: true, selector: `#mock-${site}-${role}`, tag: "div", sample: "sample text" }; },
    clearSelectorOverride: async (site, role) => { calls.push({ fn: "clearSelectorOverride", site, role }); return { ok: true }; },
    // P38 🎯 picker (a tiny in-memory stand-in for main's picker:* handlers)
    _pk: {},
    _pkStatus(site) { const items = {}; for (const r of ["input", "send", "assistant"]) items[r] = Object.assign({ state: "none" }, (api._pk[site] || {})[r] || {}); return { ok: true, site, label: site, items, picking: null, repair: api._teach && api._teach.site === site ? { teach: api._teach.t } : null }; },
    pickerStatus: async (site) => { calls.push({ fn: "pickerStatus", site }); return api._pkStatus(site); },
    pickerStart: async (site, role) => {
      calls.push({ fn: "pickerStart", site, role });
      const res = pickResult || { ok: true, selector: `#mock-${site}-${role}`, preview: role === "send" ? "Send button found" : role === "input" ? "Message box found" : "The latest answer text", count: 2 };
      if (res.ok) { api._pk[site] = api._pk[site] || {}; api._pk[site][role] = Object.assign({}, (api._pk[site] || {})[role], { state: "picked", preview: res.preview, latest: true, draft: true }); }
      return res;
    },
    pickerSave: async (site, role) => { calls.push({ fn: "pickerSave", site, role }); const x = (api._pk[site] || {})[role]; if (!x || x.state !== "picked") return { ok: false, error: "NOTHING_PICKED" }; api._pk[site][role] = { state: "saved", savedAt: Date.now(), how: "pick", hadSaved: true }; return Object.assign({ saved: role }, api._pkStatus(site)); },
    pickerClear: async (site, role) => { calls.push({ fn: "pickerClear", site, role }); const x = (api._pk[site] || {})[role]; const draft = !!(x && x.state === "picked"); if (api._pk[site]) delete api._pk[site][role]; return Object.assign({ cleared: draft ? "draft" : "saved" }, api._pkStatus(site)); },
    pickerTest: async (site) => { calls.push({ fn: "pickerTest", site }); return api._pkTestResult || { ok: true, state: "ok" }; },
    pickerCancel: async (site) => { calls.push({ fn: "pickerCancel", site }); return { ok: true }; },
    onPicker: (cb) => { api._pickerCb = cb; },
    selfRepairTeachStart: async (site) => { calls.push({ fn: "selfRepairTeachStart", site }); return { ok: true, number: "4827" }; },
    selfRepairTeachCancel: async (site) => { calls.push({ fn: "selfRepairTeachCancel", site }); return { ok: true }; },
    runSelfTest: async (site) => { calls.push({ fn: "runSelfTest", site }); return selfTestResult || { ok: true }; },
    runTuner: async () => { calls.push({ fn: "runTuner" }); return tunerRunResult || { ok: true }; },
    openSequenceEditor: async () => { calls.push({ fn: "openSequenceEditor" }); return { ok: true }; },
    clearTranscript: noop, togglePin: noop, reloadSite: noop,
    extractAllLogs: async (opts) => { calls.push({ fn: "extractAllLogs", opts }); return { ok: true, file: "/tmp/AutoInjector/output/logs/My Book - AutoInjector log - x.txt", messages: 3, logEntries: 5, scope: (opts && opts.scope) || "book", book: { id: "p1", title: "My Book" } }; },
    // P16: the Extract dialog's options + preview.
    extractOptions: async () => { calls.push({ fn: "extractOptions" }); return calls._exOptions || { ok: true, connected: true, books: [{ id: "p1", title: "My Book", requests: 4, lastAt: Date.now(), current: true }, { id: "p0", title: "Older Book", requests: 2, lastAt: Date.now() - 86400000, current: false }], default: { scope: "book", bookId: "p1", include: { conversation: true, activity: true, relay: true } }, totals: { messages: 50, events: 300 } }; },
    extractPreview: async (opts) => { calls.push({ fn: "extractPreview", opts }); return { ok: true, scope: opts.scope, counts: { messages: opts.scope === "everything" ? 50 : 3, events: 5, relayMessages: 4 }, redactions: 1, fileName: "My Book - AutoInjector log - x.txt", preview: "AutoInjector — Extract (this Akọwe book only)\nWHAT IS IN THIS FILE", oldestAt: opts.scope === "everything" ? Date.UTC(2026, 2, 3, 12) : null, everything: opts.scope === "everything" ? { messages: 50, oldestAt: Date.UTC(2026, 2, 3, 12), text: "50 messages going back to March 3, 2026, including older private conversations" } : undefined }; },
    inspectSite: noop,
    listSites: async () => ({ ok: true, sites: { chatgpt: null, claude: null, gemini: null } }),
    toggleWindowCollapse: async (which) => { calls.push({ fn: "toggleWindowCollapse", which }); return { ok: true, which, collapsed: true }; },
    savePrompt: async (id, name, text) => {
      calls.push({ fn: "savePrompt", id, name, text });
      const cleanText = { chatgpt: (text && text.chatgpt) || "", claude: (text && text.claude) || "", gemini: (text && text.gemini) || "" };
      const existing = id != null ? prompts.find((p) => p.id === id) : null;
      if (existing) { existing.name = name; existing.text = cleanText; }
      else { prompts.push({ id: nextPromptId++, name, text: cleanText }); }
      return { ok: true, prompts };
    },
    deletePrompt: async (id) => {
      calls.push({ fn: "deletePrompt", id });
      prompts = prompts.filter((p) => p.id !== id);
      return { ok: true, prompts };
    },
    sendPrompt: async (text) => {
      const targets = ["chatgpt", "claude", "gemini"].filter((s) => text && String(text[s] || "").trim());
      calls.push({ fn: "sendPrompt", text, targets });
      if (!targets.length) return { ok: false, error: "NEED_TEXT" };
      return { ok: true, results: {} };
    },
    openPromptEditor: async (id) => { calls.push({ fn: "openPromptEditor", id }); return { ok: true }; },
    listSavedLogins: async () => { calls.push({ fn: "listSavedLogins" }); return { ok: true, logins: savedLogins }; },
    saveLogin: async (site, label, username, password) => {
      calls.push({ fn: "saveLogin", site, label, username, password });
      if (loginSaveResult) return loginSaveResult;
      savedLogins[site] = [...savedLogins[site], { id: nextLoginId++, label, username }];
      return { ok: true, logins: savedLogins[site] };
    },
    deleteLogin: async (site, id) => {
      calls.push({ fn: "deleteLogin", site, id });
      savedLogins[site] = savedLogins[site].filter((l) => l.id !== id);
      return { ok: true, logins: savedLogins[site] };
    },
    fillLogin: async (site, id) => {
      calls.push({ fn: "fillLogin", site, id });
      return loginFillResult || { ok: true, filled: ["username", "password"], submitted: true };
    },
    getState: async () => ({
      ok: true,
      global: { routing: { chatgpt: [], claude: [], gemini: [] }, enabled: { chatgpt: true, claude: true, gemini: true }, waiting: {}, meshActive: false, customRole: {} },
      houseRule: { mode: null, active: false, paused: false, topic: "", rounds: 0, roundNum: 0, roles: {}, nextSpeaker: null },
      captured: { chatgpt: null, claude: null, gemini: null },
      transcript: [],
      log: [],
      logins: savedLogins,
      prompts
    }),
    onCapture: (cb) => { captureCb = cb; }, onSent: () => {}, onSendError: (cb) => { api._sendErrorCb = cb; }, onWaitingChanged: () => {},
    onHouseRuleState: (cb) => { houseRuleCb = cb; }, onLog: (cb) => { logCb = cb; },
    logTagsInfo: async () => { const lt = require("../log-tags"); return { TAGS: lt.TAGS, TAG_IDS: lt.TAG_IDS }; },
    uiLog: async (action, detail) => { calls.push({ fn: "uiLog", action, detail }); return { ok: true }; },
    onLedgerEntry: (cb) => { api._ledgerCb = cb; },
    onTunerState: (cb) => { tunerStateCb = cb; },
    onWindowCollapseChanged: (cb) => { windowCollapseCb = cb; },
    onPromptsChanged: (cb) => { promptsChangedCb = cb; },
    // Butler / System AI supervisor
    configureManagerProvider: async (config) => { calls.push({ fn: "configureManagerProvider", config }); return { ok: true }; },
    testManagerConnection: async () => { calls.push({ fn: "testManagerConnection" }); return { ok: true }; },
    startManagedTask: async (userRequest, mode) => { calls.push({ fn: "startManagedTask", userRequest, mode }); return { ok: true, taskId: "t1" }; },
    butlerChat: async (message) => { calls.push({ fn: "butlerChat", message }); return { ok: true, text: `reply to: ${message}` }; },
    stopManagedTask: async () => { calls.push({ fn: "stopManagedTask" }); return { ok: true }; },
    getManagerState: async () => ({ ok: true, manager: { status: "idle" } }),
    onManagerState: (cb) => { api._managerStateCb = cb; },
    onManagerLog: (cb) => { api._managerLogCb = cb; },
    onManagerAck: (cb) => { api._managerAckCb = cb; },
    // N5 Tools / N3 Memory / N2 Voice
    toolsList: async () => { calls.push({ fn: "toolsList" }); return { ok: true, tools: [{ name: "http-fetch", description: "GET a URL", risk: "ask" }, { name: "read-file", description: "read a file", risk: "monitor" }] }; },
    toolsRun: async (tool, args) => { calls.push({ fn: "toolsRun", tool, args }); return { ok: true, message: "ok" }; },
    memorySummary: async () => { calls.push({ fn: "memorySummary" }); return { ok: true, available: true, total: 3 }; },
    memorySearch: async (query) => { calls.push({ fn: "memorySearch", query }); return { ok: true, available: true, results: [] }; },
    voiceStatus: async () => { calls.push({ fn: "voiceStatus" }); return { ok: true, enabled: false }; },
    configureVoice: async (patch) => { calls.push({ fn: "configureVoice", patch }); return { ok: true, enabled: !!(patch && patch.enabled) }; },
    voiceSpeak: async (text, who) => { calls.push({ fn: "voiceSpeak", text, who }); return { ok: true, ms: 5 }; },
    voiceListen: async (opts) => { calls.push({ fn: "voiceListen", opts }); return { ok: true, text: "hello from mic" }; },
    openWizard: async (tab) => { calls.push({ fn: "openWizard", tab }); return { ok: true }; },
    onAppTabShow: (cb) => { calls.push({ fn: "onAppTabShow" }); api.__appTabShow = cb; },
    // Image generation panel
    imageStatus: async () => { calls.push({ fn: "imageStatus" }); return { ok: true, configured: false, enabled: false, endpoint: "" }; },
    configureImage: async (patch) => { calls.push({ fn: "configureImage", patch }); return { ok: true, enabled: !!(patch && patch.enabled) }; },
    imageGenerate: async (prompt, negative) => { calls.push({ fn: "imageGenerate", prompt, negative }); return { ok: true, path: "/out/images/img-1.png", preview: "data:image/png;base64,AAAA" }; },
    videoStatus: async () => { calls.push({ fn: "videoStatus" }); return { ok: true, configured: false, enabled: false, endpoint: "", frames: 16, fps: 8 }; },
    configureVideo: async (patch) => { calls.push({ fn: "configureVideo", patch }); return { ok: true, enabled: !!(patch && patch.enabled) }; },
    videoGenerate: async (prompt, negative) => { calls.push({ fn: "videoGenerate", prompt, negative }); return { ok: true, path: "/out/videos/vid-1.mp4", preview: "data:video/mp4;base64,BBBB" }; },
    gpuInfo: async () => { calls.push({ fn: "gpuInfo" }); return { available: true, gpus: [{ name: "RTX 3090", util: 42, memUsed: 6144, memTotal: 24576, memPct: 25 }] }; },
    butlerSelfCheck: async () => { calls.push({ fn: "butlerSelfCheck" }); return { ok: true, okCount: 2, total: 3, checks: [{ name: "Brain (local model)", ok: true, detail: "llama3.1:8b" }, { name: "Voice (speak & listen)", ok: null, detail: "off" }, { name: "Tools (USE_TOOL)", ok: true, detail: "2: http-fetch, read-file" }], installs: [{ id: "open-interpreter", label: "Open Interpreter", installed: false, kind: "pip", installable: true }, { id: "voice", label: "Voice engine", installed: true, kind: "pip", installable: true }], missing: ["open-interpreter"], canInstall: true }; },
    butlerCapabilityTest: async () => {
      calls.push({ fn: "butlerCapabilityTest" });
      const checks = [
        { name: "Run code (Open Interpreter)", ok: true, detail: "ran a line" },
        { name: "Image generation", ok: true, detail: "rendered captest.png" },
        { name: "Video generation", ok: false, detail: "couldn't make one: TIMEOUT" },
        { name: "Talk to ChatGPT", ok: null, detail: "no page loaded" },
      ];
      // Fire per-step events so the live reel fills in, like the real IPC.
      if (api._capStepCb) for (let i = 0; i < checks.length; i++) api._capStepCb({ ...checks[i], index: i + 1 });
      return { ok: true, deep: true, checks, okCount: 2, failCount: 1, total: checks.length };
    },
    onCapabilityTestStep: (cb) => { api._capStepCb = cb; },
    butlerSendIntro: async (targets) => { calls.push({ fn: "butlerSendIntro", targets }); return { ok: true, targets: ["chatgpt", "claude", "gemini"], results: {} }; },
    butlerInstallMissing: async () => { calls.push({ fn: "butlerInstallMissing" }); return { ok: true, missing: ["open-interpreter"], installed: 1, results: [{ target: "open-interpreter", ok: true }] }; },
    onVoiceSpeaking: (cb) => { api._voiceSpeakingCb = cb; },
    endpointPresets: async (kind) => { calls.push({ fn: "endpointPresets", kind }); return { ok: true, presets: [{ label: "A1111 — 7860", endpoint: "http://127.0.0.1:7860/sdapi/v1/txt2img" }, { label: "ComfyUI — 8188", endpoint: "http://127.0.0.1:8188/prompt" }] }; },
    detectEndpoints: async (kind) => { calls.push({ fn: "detectEndpoints", kind }); return { ok: true, reachable: [{ label: "A1111 — 7860", endpoint: "http://127.0.0.1:7860/sdapi/v1/txt2img" }] }; },
    testEndpoint: async (url) => { calls.push({ fn: "testEndpoint", url }); return { reachable: true, base: "http://127.0.0.1:7860" }; },
    openExternal: async (url) => { calls.push({ fn: "openExternal", url }); return { ok: true }; },
    // Local-model browser + operator safeguards
    ollamaRecommended: async () => { calls.push({ fn: "ollamaRecommended" }); return { models: ["llama3.2:1b", "qwen2.5:0.5b"] }; },
    ollamaList: async () => { calls.push({ fn: "ollamaList" }); return { ok: true, models: ["llama3.1:8b"] }; },
    ollamaDetect: async () => { calls.push({ fn: "ollamaDetect" }); return { available: true }; },
    ollamaPull: async (model) => { calls.push({ fn: "ollamaPull", model }); return { ok: true }; },
    onOllamaProgress: (cb) => { api._ollamaProgressCb = cb; },
    approveManagerAction: async () => { calls.push({ fn: "approveManagerAction" }); return { ok: true }; },
    rejectManagerAction: async (reason) => { calls.push({ fn: "rejectManagerAction", reason }); return { ok: true }; },
    // Models & assets folder
    modelsInfo: async () => { calls.push({ fn: "modelsInfo" }); return { ok: true, contentRoot: "/home/u/AutoInjector/stuff and thing", root: "/home/u/AutoInjector/stuff and thing/models", categories: { llm: 1, image: 2, loras: 0, video: 0, voice: 0, assets: 0 }, ollamaModels: null, ollamaHere: false }; },
    openModelsFolder: async (category) => { calls.push({ fn: "openModelsFolder", category }); return { ok: true, path: "/home/u/AutoInjector/stuff and thing" }; },
    ollamaManagedStatus: async () => { calls.push({ fn: "ollamaManagedStatus" }); return { running: true, host: "127.0.0.1:11435", endpoint: "http://127.0.0.1:11435", modelsDir: "/home/u/AutoInjector/stuff and thing/models/llm", targetDir: "/home/u/AutoInjector/stuff and thing/models/llm", defaultStore: "/home/u/.ollama/models" }; },
    ollamaMigrate: async () => { calls.push({ fn: "ollamaMigrate" }); return { ok: true, moved: 3, skipped: 1, bytes: 123, from: "/home/u/.ollama/models", to: "/home/u/AutoInjector/stuff and thing/models/llm" }; },
    downloadAllLogs: async () => { calls.push({ fn: "downloadAllLogs" }); return { ok: true, folder: "/home/u/AutoInjector/stuff and thing/logs/autoinjector-logs-2026-09-13_11-20-05", count: 7, entries: [], missing: [] }; }
  };
  return api;
}

async function loadWindow(api, { confirmReturns = true } = {}) {
  const html = fs.readFileSync(path.join(__dirname, "..", "controls.html"), "utf8");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "http://localhost/controls.html" });
  dom.window.api = api;
  dom.window.confirm = () => confirmReturns;
  // controls.js uses navigator.clipboard, which jsdom doesn't implement — stub
  // it so loading the script doesn't throw when it wires up the Copy button.
  Object.defineProperty(dom.window.navigator, "clipboard", { value: { writeText: async () => {} }, configurable: true });
  const script = fs.readFileSync(path.join(__dirname, "..", "controls.js"), "utf8");
  dom.window.eval(script);
  await new Promise((r) => setTimeout(r, 20));
  return dom;
}

function click(dom, id) {
  dom.window.document.getElementById(id).dispatchEvent(new dom.window.Event("click", { bubbles: true }));
}

async function testPaneCollapseToggle() {
  console.log("\n== Per-AI pane collapse toggle ==");
  const dom = await loadWindow(makeApi());

  const col = dom.window.document.getElementById("col-claude");
  assert(!!col, "buildAiRow() created a column for claude");
  assert(col.classList.contains("state-open"), "starts in the OPEN state");

  const btn = col.querySelector(".collapse-btn");
  assert(!!btn, "each column has its own state-cycle button");

  // Three-state cycle: open -> reduced -> min -> open.
  btn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(col.classList.contains("state-reduced") && !col.classList.contains("state-open"), "first click -> REDUCED (the middle state)");
  btn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(col.classList.contains("state-min") && !col.classList.contains("state-reduced"), "second click -> MINIMIZED");
  btn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(col.classList.contains("state-open") && !col.classList.contains("state-min"), "third click -> back to OPEN (full cycle)");

  const otherCol = dom.window.document.getElementById("col-chatgpt");
  assert(otherCol.classList.contains("state-open"), "cycling claude's pane does NOT change chatgpt's — each is independent");

  // The whole minimized bar is an expand target: clicking the column (not the
  // button) while minimized opens it fully.
  btn.dispatchEvent(new dom.window.Event("click", { bubbles: true })); // -> reduced
  btn.dispatchEvent(new dom.window.Event("click", { bubbles: true })); // -> min
  assert(col.classList.contains("state-min"), "back to minimized for the bar-click test");
  col.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(col.classList.contains("state-open"), "clicking anywhere on the minimized bar opens the pane fully");
}

async function testUtilityPanelHeadingCollapses() {
  console.log("\n== Utility panel heading is a clickable collapse target (accessibility) ==");
  const dom = await loadWindow(makeApi());
  const doc = dom.window.document;
  const panel = doc.getElementById("col-systemai");
  const h2 = panel.querySelector(".yc-head h2");
  assert(!!h2, "the panel heading exists");
  assert(h2.getAttribute("role") === "button" && h2.getAttribute("tabindex") === "0", "heading is exposed as a keyboard-focusable button");
  assert(!panel.classList.contains("hidden-collapsed"), "panel starts expanded");
  h2.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(panel.classList.contains("hidden-collapsed"), "clicking the heading collapses the panel");
  assert(!!doc.getElementById("tab-systemai"), "a tab appears in the top strip when collapsed");
}

async function testButlerFoldsInPlace() {
  console.log("\n== 🎩 Butler section: folds in place to one line; starts folded once Alfred's AI is set up ==");
  // Not set up yet: open, so the setup buttons are right there.
  let api = makeApi();
  api.llmStatus = async () => ({ ok: true, ollama: { installed: false }, models: [], alfred: { model: "qwen2.5:7b" } });
  let dom = await loadWindow(api);
  let doc = dom.window.document;
  assert(!doc.getElementById("col-systemai").classList.contains("hidden-collapsed"), "not set up yet: the Butler section starts open");
  click(dom, "btn-collapse-systemai");
  const panel = doc.getElementById("col-systemai");
  assert(panel.classList.contains("hidden-collapsed"), "▾ folds it");
  const open = doc.getElementById("tab-systemai");
  assert(!!open && panel.contains(open) && !doc.getElementById("top-tab-strip").contains(open), "the ▸ Open button sits on the Butler's own line, not in the top strip");
  assert(dom.window.localStorage.getItem("butler-folded") === "1", "the choice is remembered");
  click(dom, "btn-collapse-systemai");
  assert(!panel.classList.contains("hidden-collapsed") && !doc.getElementById("tab-systemai"), "▸ opens it again (the same button toggles)");
  click(dom, "btn-collapse-systemai");
  click(dom, "tab-systemai");
  assert(!panel.classList.contains("hidden-collapsed"), "▸ Open opens it too");
  // Set up (Ollama installed + his model downloaded), no choice made yet: folded.
  api = makeApi();
  api.llmStatus = async () => ({ ok: true, ollama: { installed: true }, models: [{ name: "qwen2.5:7b" }], alfred: { model: "qwen2.5:7b" } });
  dom = await loadWindow(api);
  dom.window.localStorage.removeItem("butler-folded");
  dom = await loadWindow(api);
  doc = dom.window.document;
  await new Promise((r) => setTimeout(r, 20));
  assert(doc.getElementById("col-systemai").classList.contains("hidden-collapsed"), "Alfred's AI is set up: the Butler section starts folded to one line");
}

async function testWindowTitlebarCollapse() {
  console.log("\n== Automation window titlebar collapse ==");
  const api = makeApi();
  const dom = await loadWindow(api);

  click(dom, "btn-collapse-window");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "toggleWindowCollapse" && c.which === "automation"), "clicking the titlebar button calls toggleWindowCollapse('automation')");

  api.fireWindowCollapseChanged({ which: "some-other-window", collapsed: true });
  assert(!dom.window.document.getElementById("wrap").classList.contains("window-collapsed"), "a collapse event for a different window id is ignored here");

  api.fireWindowCollapseChanged({ which: "automation", collapsed: true });
  assert(dom.window.document.getElementById("wrap").classList.contains("window-collapsed"), "a collapse event for THIS window hides the main body");

  api.fireWindowCollapseChanged({ which: "automation", collapsed: false });
  assert(!dom.window.document.getElementById("wrap").classList.contains("window-collapsed"), "expanding again shows the body");
}

async function testHouseRuleStopConfirmation() {
  console.log("\n== House Rules Stop asks for confirmation before ending the run ==");
  const apiCancel = makeApi();
  const domCancel = await loadWindow(apiCancel, { confirmReturns: false });
  click(domCancel, "btn-hr-stop");
  await new Promise((r) => setTimeout(r, 20));
  assert(!apiCancel.calls.some((c) => c.fn === "stopHouseRule"), "declining the confirm() dialog does NOT call stopHouseRule");

  const apiConfirm = makeApi();
  const domConfirm = await loadWindow(apiConfirm, { confirmReturns: true });
  click(domConfirm, "btn-hr-stop");
  await new Promise((r) => setTimeout(r, 20));
  assert(apiConfirm.calls.some((c) => c.fn === "stopHouseRule"), "accepting the confirm() dialog does call stopHouseRule");
}

async function testNoRoundtableDropdownOption() {
  console.log("\n== Roundtable v2 is the always-on baseline now, not a House Rules dropdown option ==");
  const api = makeApi();
  const dom = await loadWindow(api);

  const option = dom.window.document.querySelector('#hr-mode option[value="roundtable"]');
  assert(!option, "hr-mode has no roundtable option — it isn't a stage you start/stop, it's the program's default behavior");

  const debateOption = dom.window.document.querySelector('#hr-mode option[value="debate"]');
  assert(!!debateOption, "the 7 real stage formats (e.g. debate) are still present");
}

async function testRoundtableBadgeParity() {
  console.log("\n== Automation window's transcript also shows the roundtable routing badge ==");
  const api = makeApi();
  const dom = await loadWindow(api);

  api.fireCapture({ id: 1, site: "chatgpt", label: "ChatGPT", text: "Do this", roundtableTag: "CLAUDE", ts: Date.now(), pinned: false });
  await new Promise((r) => setTimeout(r, 20));

  const badge = dom.window.document.querySelector("#transcript .turn .badge-roundtable");
  assert(!!badge, "a roundtableTag on a turn renders a badge in the Automation window's transcript too");
  if (badge) assert(badge.textContent === "→ Claude", `badge text is correct (got "${badge.textContent}")`);
}

async function testManualControlsStayVisibleAndClickableAlways() {
  console.log("\n== Manual Forward/Auto buttons are always visible and always clickable, no matter what a House Rules stage is doing ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  const fwdRow = doc.querySelector("#col-claude .fwd-row");
  const autoRow = doc.querySelector("#col-claude .auto-row");
  const isVisible = (elm) => elm && elm.offsetParent !== null || (elm && dom.window.getComputedStyle(elm).display !== "none");
  assert(isVisible(fwdRow) && isVisible(autoRow), "with no House Rule ever run, Forward/Auto rows are visible");

  api.fireHouseRuleState({ mode: "debate", active: true, paused: false, topic: "x", rounds: 2, roundNum: 1, roles: {}, nextSpeaker: null });
  assert(isVisible(fwdRow) && isVisible(autoRow), "still visible while a stage (debate) is actively running");
  assert(!doc.getElementById("ai-row").classList.contains("hr-active"), "the old hr-active hiding class is gone entirely — nothing toggles it anymore");

  const autoBtn = autoRow.querySelector('.auto-toggle[data-auto-target="chatgpt"]');
  autoBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "setRouting" && c.source === "claude" && c.target === "chatgpt"), "the buttons stay genuinely clickable during a stage — clicking Auto still calls setRouting");

  api.fireHouseRuleState({ mode: null, active: false, paused: false, topic: "", rounds: 0, roundNum: 0, roles: {}, nextSpeaker: null });
  assert(isVisible(fwdRow) && isVisible(autoRow), "still visible once the stage is stopped and tag-routing resumes underneath");
}

async function testAutoBothButton() {
  console.log("\n== The combined 'Both' Auto toggle turns both individual routes on/off together ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  const bothBtn = doc.querySelector('#col-claude .auto-toggle[data-auto-target="both"]');
  assert(!!bothBtn, "each column has a combined Both auto-toggle button");
  assert(!bothBtn.classList.contains("on"), "starts off — no routing set up yet");

  bothBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  const onCalls = api.calls.filter((c) => c.fn === "setRouting" && c.source === "claude" && c.on === true);
  assert(onCalls.length === 2 && onCalls.some((c) => c.target === "chatgpt") && onCalls.some((c) => c.target === "gemini"), "one click turns BOTH individual routes on, in a single action");
  assert(bothBtn.classList.contains("on"), "the Both button itself lights up once both individual routes are on");

  const singleBtn = doc.querySelector('#col-claude .auto-toggle[data-auto-target="chatgpt"]');
  assert(singleBtn.classList.contains("on"), "the individual →ChatGPT toggle also reflects as on");

  bothBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  const offCalls = api.calls.filter((c) => c.fn === "setRouting" && c.source === "claude" && c.on === false);
  assert(offCalls.length === 2, "clicking it again while both are on turns both routes off together");
  assert(!bothBtn.classList.contains("on"), "Both button turns back off");
}

async function testPhonePanel() {
  console.log("\n== 📱 Phone: the button opens the 📱 Phone window (the old bridge-on-the-Wi-Fi panel is gone) ==");
  const api = makeApi();
  api.phoneAppOpenWindow = async () => { api.calls.push({ fn: "phoneAppOpenWindow" }); return { ok: true }; };
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const btn = doc.getElementById("btn-open-phone");
  assert(!!btn, "the 📱 Phone button exists");
  assert(!doc.getElementById("phone-panel") && !doc.getElementById("phone-lan-toggle"), "the old LAN panel (it put the whole bridge on the Wi-Fi) is gone");
  btn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "phoneAppOpenWindow"), "clicking 📱 Phone opens the 📱 Phone window");
}

async function testZoomControls() {
  console.log("\n== Per-pane zoom buttons call setZoom and update the on-screen percentage label ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  const zoomLabel = doc.getElementById("zoom-level-gemini");
  assert(!!zoomLabel && zoomLabel.textContent === "60%", "starts at the 60% default");

  const buttons = doc.querySelectorAll("#col-gemini .zoom-btn");
  assert(buttons.length === 2, "each column has a zoom-out and a zoom-in button");
  const [zoomOutBtn, zoomInBtn] = buttons;

  zoomOutBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "setZoom" && c.site === "gemini" && c.factor < 0.6), "zoom-out calls setZoom with a factor below 60%");
  assert(zoomLabel.textContent === "50%", `label reflects the new factor (got "${zoomLabel.textContent}")`);

  zoomInBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  zoomInBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert(zoomLabel.textContent === "70%", `label updates back up (got "${zoomLabel.textContent}")`);
  // report #20: a narrow pane (🎩 panel open) hides the "60%" label so the AI's name is not cut to "Ch…"; the % stays
  // in the − / ＋ tooltips and the full name in the name's tooltip
  assert(/now 70%/.test(zoomOutBtn.title) && /now 70%/.test(zoomInBtn.title), `the zoom % is in the − / ＋ tooltips (“${zoomInBtn.title}”)`);
  assert(doc.querySelector("#col-gemini .pane-name").title === "Gemini", "the pane name has its full name as a tooltip");
  const html = fs.readFileSync(path.join(__dirname, "..", "controls.html"), "utf8");
  assert(/@container \(max-width: 380px\) \{\s*\.card-head \.zoom-level \{ display:none; \}\s*\.ai-col:not\(\.state-min\) \.card-head > \.pane-name \{ flex-shrink:0;/.test(html), "below 380px the % label steps aside and the name never shrinks (checked in Electron: names whole at 1280 with 🎩 open, 1100, 1024, 900)");
}

async function testSelectorPickMenuToggle() {
  console.log("\n== Selector picker: the 🎯 menu is collapsed by default and toggles open/closed ==");
  const dom = await loadWindow(makeApi());
  const doc = dom.window.document;
  const menu = doc.getElementById("pick-menu-claude");
  assert(menu.classList.contains("collapsed"), "starts collapsed");

  const pickBtn = doc.querySelector("#col-claude .pick-btn");
  assert(!!pickBtn, "each column has its own 🎯 pick button");
  pickBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(!menu.classList.contains("collapsed"), "clicking it opens the menu");
  pickBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(menu.classList.contains("collapsed"), "clicking it again closes the menu");
}

function findByText(nodes, text) {
  return Array.from(nodes).find((n) => n.textContent === text);
}


// Claude's page change 2026-10-29: the reply pick was refused 4× as LOOKS_LIKE_USER.
async function testPickerUseAnywayForgetCopy() {
  console.log("\n== 2026-10-29 🎯: “Use it anyway?” after LOOKS_LIKE_USER, ↺ Forget what I taught, 📋 Copy page structure ==");
  for (const yes of [true, false]) {
    const api = makeApi({ pickResult: { ok: false, error: "LOOKS_LIKE_USER", canForce: true } });
    api.pickerForce = async (site, role) => { api.calls.push({ fn: "pickerForce", site, role }); api._pk[site] = { [role]: { state: "picked", preview: "Then the beans…", latest: true } }; return { ok: true, role, selector: 'div[data-testid="transcript-row"]', preview: "Then the beans…", forced: true }; };
    const asked = [];
    const dom = await loadWindow(api, { confirmReturns: yes });
    const w = dom.window; const doc = w.document;
    const conf = w.confirm; w.confirm = (m) => { asked.push(m); return conf(m); };
    const tick = () => new Promise((r) => setTimeout(r, 25));
    const menu = doc.getElementById("pick-menu-claude");
    doc.querySelector("#col-claude .pick-btn").dispatchEvent(new w.Event("click", { bubbles: true }));
    await tick();
    const r = menu.querySelector('.pk-row[data-role="assistant"] input[type=radio]');
    r.checked = true; r.dispatchEvent(new w.Event("change", { bubbles: true }));
    menu.querySelector(".pk-ok").dispatchEvent(new w.Event("click", { bubbles: true }));
    await tick(); await tick();
    assert(asked.some((m) => m === "This looks like your own message. Use it anyway?"), `(${yes ? "yes" : "no"}) it asks “This looks like your own message. Use it anyway?”`);
    const forced = api.calls.some((c) => c.fn === "pickerForce" && c.site === "claude" && c.role === "assistant");
    const status = doc.getElementById("pick-status-claude").textContent;
    if (yes) assert(forced && /✓ AI's reply/.test(status), `yes: the same click is taken (${status})`);
    else assert(!forced && /your own message/.test(status), `no: nothing is taken (${status})`);
  }
  const api = makeApi();
  api.pickerForgetAll = async (site) => { api.calls.push({ fn: "pickerForgetAll", site }); return Object.assign({ forgot: { saved: ["user", "assistant"], learned: ["assistant"] } }, api._pkStatus(site)); };
  api.pickerPageStructure = async (site) => { api.calls.push({ fn: "pickerPageStructure", site }); return { ok: true, chars: 1234, rows: 4 }; };
  const dom = await loadWindow(api, { confirmReturns: true });
  const w = dom.window; const doc = w.document;
  const tick = () => new Promise((r) => setTimeout(r, 25));
  doc.querySelector("#col-claude .pick-btn").dispatchEvent(new w.Event("click", { bubbles: true }));
  await tick();
  const menu = doc.getElementById("pick-menu-claude");
  const fb = menu.querySelector(".pk-forget");
  assert(fb && fb.textContent === "↺ Forget what I taught for Claude", `the card has “${fb && fb.textContent}”`);
  fb.dispatchEvent(new w.Event("click", { bubbles: true }));
  await tick();
  assert(api.calls.some((c) => c.fn === "pickerForgetAll" && c.site === "claude") && /Forgot what was taught for Claude/.test(doc.getElementById("pick-status-claude").textContent), "↺ forgets everything taught / learned for Claude (after a confirm)");
  menu.querySelector(".pk-structure").dispatchEvent(new w.Event("click", { bubbles: true }));
  await tick();
  assert(api.calls.some((c) => c.fn === "pickerPageStructure" && c.site === "claude") && /Copied Claude's page structure \(4 message rows; no message text\)/.test(doc.getElementById("pick-status-claude").textContent), "📋 copies the page structure and says so");
}

async function testPickerDialogFlow() {
  console.log("\n== P38 🎯 picker card: choose ONE thing, OK, pick it (blue -> green), Save one only, Clear, Test it ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const w = dom.window;
  const tick = () => new Promise((r) => setTimeout(r, 25));
  const menu = doc.getElementById("pick-menu-claude");
  doc.querySelector("#col-claude .pick-btn").dispatchEvent(new w.Event("click", { bubbles: true }));
  await tick();
  assert(!menu.classList.contains("collapsed") && /What do you want to point at\?/.test(menu.textContent), "🎯 opens the card: “What do you want to point at?”");
  const rows = Array.from(menu.querySelectorAll(".pk-row"));
  assert(rows.map((r) => r.dataset.role).join() === "input,send,assistant", "three choices: Message box / Send button / AI's reply");
  assert(/Message box/.test(rows[0].textContent) && /where you type/.test(rows[0].textContent) && /Send button/.test(rows[1].textContent) && /AI's reply/.test(rows[2].textContent) && /latest answer/.test(rows[2].textContent), "plain-language labels");
  const chip = (role) => menu.querySelector(`.pk-row[data-role="${role}"] .pk-chip`);
  assert(["input", "send", "assistant"].every((r) => chip(r).dataset.st === "none" && /Not set/.test(chip(r).textContent)), "every chip starts BLUE: “Not set”");
  assert(Array.from(menu.querySelectorAll(".pk-save")).every((b) => b.disabled), "Save is disabled until something is picked");
  const btn = (cls) => menu.querySelector(cls);
  btn(".pk-ok").dispatchEvent(new w.Event("click", { bubbles: true }));
  await tick();
  assert(!api.calls.some((c) => c.fn === "pickerStart") && /Choose one of the three/.test(doc.getElementById("pick-status-claude").textContent), "OK without a choice asks to choose one first (nothing starts)");
  const radio = menu.querySelector('.pk-row[data-role="send"] input[type=radio]');
  radio.checked = true; radio.dispatchEvent(new w.Event("change", { bubbles: true }));
  btn(".pk-ok").dispatchEvent(new w.Event("click", { bubbles: true }));
  await tick();
  const st = api.calls.find((c) => c.fn === "pickerStart");
  assert(st && st.site === "claude" && st.role === "send", "OK starts pick mode for exactly the chosen thing (Send button)");
  assert(chip("send").dataset.st === "picked" && /Send button found/.test(chip("send").textContent), `the Send chip turns GREEN with a preview (${chip("send").textContent})`);
  assert(chip("input").dataset.st === "none" && chip("assistant").dataset.st === "none", "the other two stay blue");
  assert(!menu.querySelector('.pk-row[data-role="send"] .pk-save').disabled && menu.querySelector('.pk-row[data-role="input"] .pk-save').disabled, "only the picked item can be saved");
  menu.querySelector('.pk-row[data-role="send"] .pk-save').dispatchEvent(new w.Event("click", { bubbles: true }));
  await tick();
  assert(api.calls.filter((c) => c.fn === "pickerSave").map((c) => c.role).join() === "send", "Save saves that ONE item only");
  assert(chip("send").dataset.st === "saved" && /✓ Saved/.test(chip("send").textContent), `saved -> green with ✓ (${chip("send").textContent})`);
  assert(/Test it/.test(doc.getElementById("pick-status-claude").textContent), "after Save it suggests “Test it”");
  // the reply: pick, then a second pick replaces the draft; Clear removes the draft
  const r2 = menu.querySelector('.pk-row[data-role="assistant"] input[type=radio]');
  r2.checked = true; r2.dispatchEvent(new w.Event("change", { bubbles: true }));
  btn(".pk-ok").dispatchEvent(new w.Event("click", { bubbles: true }));
  await tick();
  assert(chip("assistant").dataset.st === "picked" && /latest answer text/.test(chip("assistant").textContent), "the reply chip shows the first words of the picked reply");
  menu.querySelector('.pk-row[data-role="assistant"] .pk-clear').dispatchEvent(new w.Event("click", { bubbles: true }));
  await tick();
  assert(chip("assistant").dataset.st === "none" && /Cleared the new pick/.test(doc.getElementById("pick-status-claude").textContent), "Clear on a draft removes it (back to blue)");
  menu.querySelector('.pk-row[data-role="send"] .pk-clear').dispatchEvent(new w.Event("click", { bubbles: true }));
  await tick();
  assert(chip("send").dataset.st === "none" && /built-in/.test(doc.getElementById("pick-status-claude").textContent), "Clear on a saved item removes it (falls back to the built-ins)");
  // red ⚠️: saved but no longer matching
  api._pk.claude = { input: { state: "stale", savedAt: Date.now() - 60000, how: "pick" } };
  api._pickerCb(api._pkStatus("claude"));
  assert(chip("input").dataset.st === "stale" && /⚠️/.test(chip("input").textContent), "a saved pick that no longer matches shows RED ⚠️");
  // PC test 2026-10-28: the Send row agrees with reality — Enter sends, so not "⚠️ not found"
  api._pk.claude.send = { state: "stale", savedAt: Date.now() - 60000, how: "pick", works: "enter" };
  api._pickerCb(api._pkStatus("claude"));
  assert(chip("send").dataset.st === "works" && chip("send").textContent === "Send: Enter key (works)" && !/⚠️/.test(chip("send").textContent) && /isn't on the page any more/.test(chip("send").title), `a saved Send button that is gone but Enter works: “${chip("send").textContent}”`);
  api._pk.claude.send = { state: "none", works: "enter" };
  api._pickerCb(api._pkStatus("claude"));
  assert(chip("send").textContent === "Send: Enter key (works)", "no saved button, Enter works: the same words");
  api._pk.claude.send = { state: "stale", works: "button" };
  api._pickerCb(api._pkStatus("claude"));
  assert(chip("send").textContent === "Send: usual button (works)", "a saved button that is gone but the site's usual button works: said so");
  api._pk.claude.send = { state: "none", works: "button" };
  api._pickerCb(api._pkStatus("claude"));
  assert(chip("send").dataset.st === "none" && /Not set/.test(chip("send").textContent), "nothing saved and the usual button works: still the plain “Not set”");
  delete api._pk.claude.send;
  api._pickerCb(api._pkStatus("claude"));
  // Test it
  btn(".pk-test").dispatchEvent(new w.Event("click", { bubbles: true }));
  await tick();
  assert(api.calls.some((c) => c.fn === "pickerTest" && c.site === "claude") && /answered the check-in/.test(doc.getElementById("pick-status-claude").textContent), "Test it sends a check-in and says it works");
  api._pkTestResult = { ok: false, state: "broken", say: "Claude answered, but AutoInjector can't find its replies on the page." };
  btn(".pk-test").dispatchEvent(new w.Event("click", { bubbles: true }));
  await tick();
  assert(/didn't work.*can't find its replies/.test(doc.getElementById("pick-status-claude").textContent), "a failed Test it says why");
}

async function testPickerRejections() {
  console.log("\n== P38 🎯 picker: a pick that doesn't work says why in plain words ==");
  const cases = [
    { error: "WRONG_ELEMENT_TYPE", expect: "doesn't look like" },
    { error: "LOOKS_LIKE_USER", expect: "your own message" },
    { error: "LOOKS_LIKE_ECHO", expect: "last message sent" },
    { error: "ONLY_ONE_MESSAGE", expect: "not every reply" },
    { error: "TIMEOUT", expect: "no click in time" }
  ];
  for (const { error, expect } of cases) {
    const api = makeApi({ pickResult: { ok: false, error } });
    const dom = await loadWindow(api);
    const doc = dom.window.document;
    const menu = doc.getElementById("pick-menu-gemini");
    const radio = menu.querySelector('.pk-row[data-role="input"] input[type=radio]');
    radio.checked = true; radio.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    menu.querySelector(".pk-ok").dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 25));
    const statusEl = doc.getElementById("pick-status-gemini");
    assert(statusEl.textContent.includes(expect) && menu.querySelector('.pk-row[data-role="input"] .pk-chip').dataset.st === "none", `${error}: "${statusEl.textContent}" and the chip stays blue`);
  }
}

async function testPickerNumberTeach() {
  console.log("\n== P38 🔢 “Do it for me with a number” from the 🎯 card: steps, saved, a failed part offers 🎯 ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const w = dom.window;
  const menu = doc.getElementById("pick-menu-chatgpt");
  menu.querySelector(".pk-number").dispatchEvent(new w.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 25));
  assert(api.calls.some((c) => c.fn === "selfRepairTeachStart" && c.site === "chatgpt") && /Type 4827 into ChatGPT's message box and press Send/.test(doc.getElementById("pick-status-chatgpt").textContent), "starts the number teach and says exactly what to type");
  const fire = (t) => { api._teach = { site: "chatgpt", t: Object.assign({ number: "4827", reversed: "7284", startedAt: Date.now(), learned: {}, saved: [], missing: [] }, t) }; api._pickerCb(api._pkStatus("chatgpt")); };
  fire({ active: true, phase: "type" });
  let box = menu.querySelector(".pk-teach");
  assert(!box.hidden && /Type 4827 into ChatGPT's message box and press Send/.test(box.textContent) && box.querySelectorAll("li").length === 6 && /Cancel/.test(box.textContent), "the card shows the steps and a Cancel button");
  fire({ active: true, phase: "wait_reply", asked: true, learned: { input: true, send: true, user: true } });
  const sts = Array.from(box.querySelectorAll("li")).map((li) => li.dataset.st);
  assert(sts.slice(0, 4).every((x) => x === "ok") && sts[4] === "wait" && /writes 7284 backwards/.test(box.textContent), `type ✔ send ✔ message ✔ asked ✔, now waiting for "7284" (${sts.join(",")})`);
  fire({ active: false, phase: "done", result: "fixed", saved: ["input", "send", "assistant"], learned: { input: true, send: true, reply: true } });
  box = menu.querySelector(".pk-teach");
  assert(/✔ Saved — ChatGPT is working again\./.test(box.textContent) && box.dataset.tone === "ok", "finished: “✔ Saved — ChatGPT is working again.”");
  assert(/learned ChatGPT's message box and reply area; the Send button \(saved\)/.test(box.textContent), `…and says what it learned (${box.querySelector(".pk-teach-text").textContent})`);
  // PC test 2026-10-28: sent with Enter, no Send button learned — never claims one
  fire({ active: false, phase: "done", result: "fixed", saved: ["input", "assistant"], sendHow: "enter", learned: { input: true, send: true, reply: true } });
  box = menu.querySelector(".pk-teach");
  assert(/Send: the Enter key works/.test(box.textContent) && !/Send button \(saved\)/.test(box.textContent) && !/learned the message box, the Send button/.test(box.textContent), `with Enter: “${box.querySelector(".pk-teach-text").textContent}”`);
  // the success message stays until it is closed (it vanished too quickly on the PC)
  await new Promise((r) => setTimeout(r, 60));
  api._pickerCb(api._pkStatus("chatgpt"));
  box = menu.querySelector(".pk-teach");
  const closeBtn = Array.from(box.querySelectorAll("button")).find((b) => b.textContent === "Close");
  assert(!box.hidden && /✔ Saved/.test(box.textContent) && !!closeBtn, "the ✔ Saved message stays on the card, with a Close button");
  closeBtn.dispatchEvent(new w.Event("click", { bubbles: true }));
  assert(menu.querySelector(".pk-teach").hidden, "Close hides it");
  fire({ active: false, phase: "wait_reply", result: "failed", failedPart: "assistant", saved: ["input", "send"] });
  box = menu.querySelector(".pk-teach");
  const fixBtn = Array.from(box.querySelectorAll("button")).find((b) => /Point at the reply area/.test(b.textContent));
  assert(/reply area part didn't work/.test(box.textContent) && /Saved: message box, Send button/.test(box.textContent) && !!fixBtn, "a failed part is named, what worked is saved, and 🎯 is offered for just that part");
  fixBtn.dispatchEvent(new w.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 25));
  assert(api.calls.some((c) => c.fn === "pickerStart" && c.role === "assistant"), "…which starts pick mode for the reply area only");
}

async function testSavedLoginsAddAndFill() {
  console.log("\n== Saved logins: adding one shows it in the list, clicking it calls fillLogin -- never auto-triggered ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  const menu = doc.getElementById("login-menu-claude");
  assert(!!menu, "each column has its own login menu");
  assert(doc.getElementById("login-list-claude").textContent.includes("No saved logins yet"), "starts with no saved logins");
  assert(!api.calls.some((c) => c.fn === "fillLogin"), "loading the window never calls fillLogin on its own -- purely manual");

  const addToggle = findByText(menu.querySelectorAll("button"), "+ Add Login");
  addToggle.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(!doc.getElementById("login-add-form-claude").classList.contains("collapsed"), "clicking + Add Login reveals the form");

  doc.getElementById("login-label-claude").value = "Personal";
  doc.getElementById("login-username-claude").value = "me@example.com";
  doc.getElementById("login-password-claude").value = "hunter2";
  const saveBtn = findByText(menu.querySelectorAll("button"), "Save Login");
  saveBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));

  const saveCall = api.calls.find((c) => c.fn === "saveLogin");
  assert(!!saveCall && saveCall.site === "claude" && saveCall.label === "Personal" && saveCall.username === "me@example.com" && saveCall.password === "hunter2", "Save Login sends the real label/username/password for the right site");
  assert(doc.getElementById("login-add-form-claude").classList.contains("collapsed"), "the add form collapses again after a successful save");
  assert(doc.getElementById("login-label-claude").value === "" && doc.getElementById("login-password-claude").value === "", "the form fields (including the password) are cleared after saving, not left sitting in the DOM");

  const list = doc.getElementById("login-list-claude");
  const fillBtn = Array.from(list.querySelectorAll("button")).find((b) => b.textContent.includes("Personal") && b.textContent.includes("me@example.com"));
  assert(!!fillBtn, "the newly saved login appears in the list, labeled with its name and username");

  fillBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  const fillCall = api.calls.find((c) => c.fn === "fillLogin");
  assert(!!fillCall && fillCall.site === "claude" && fillCall.id === 1, "clicking the saved login calls fillLogin with that exact site+id -- this is the ONLY thing that ever triggers a fill");
  assert(doc.getElementById("login-status-claude").textContent.includes("Filled") || doc.getElementById("login-status-claude").textContent.includes("filled"), "the login status line reports what happened");
}

async function testSavedLoginsDeleteAndSaveFailure() {
  console.log("\n== Saved logins: delete removes it from the list, and a rejected save shows the specific reason ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  const menu = doc.getElementById("login-menu-gemini");
  findByText(menu.querySelectorAll("button"), "+ Add Login").dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  doc.getElementById("login-label-gemini").value = "Work";
  doc.getElementById("login-username-gemini").value = "work@example.com";
  doc.getElementById("login-password-gemini").value = "correcthorse";
  findByText(menu.querySelectorAll("button"), "Save Login").dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));

  const list = doc.getElementById("login-list-gemini");
  assert(list.textContent.includes("Work"), "the saved login shows up first");
  const deleteBtn = Array.from(list.querySelectorAll("button")).find((b) => b.textContent === "✕");
  deleteBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));

  assert(api.calls.some((c) => c.fn === "deleteLogin" && c.site === "gemini"), "the ✕ button calls deleteLogin for the right site");
  assert(doc.getElementById("login-list-gemini").textContent.includes("No saved logins yet"), "the list reflects the deletion immediately");

  // a rejected save (e.g. no OS keychain available) shows the specific reason, not a generic error
  const failApi = makeApi({ loginSaveResult: { ok: false, error: "ENCRYPTION_UNAVAILABLE" } });
  const failDom = await loadWindow(failApi);
  const failDoc = failDom.window.document;
  const failMenu = failDoc.getElementById("login-menu-chatgpt");
  findByText(failMenu.querySelectorAll("button"), "+ Add Login").dispatchEvent(new failDom.window.Event("click", { bubbles: true }));
  failDoc.getElementById("login-label-chatgpt").value = "Test";
  failDoc.getElementById("login-username-chatgpt").value = "a@b.com";
  failDoc.getElementById("login-password-chatgpt").value = "x";
  findByText(failMenu.querySelectorAll("button"), "Save Login").dispatchEvent(new failDom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert(failDoc.getElementById("login-status-chatgpt").textContent.toLowerCase().includes("secure credential storage"), `the specific failure reason is shown, not a bare error code (got "${failDoc.getElementById("login-status-chatgpt").textContent}")`);
}

async function testConnectivityTestButtonSuccess() {
  console.log("\n== Connectivity Test: a pass calls runSelfTest and lights the indicator green ==");
  const api = makeApi({ selfTestResult: { ok: true } });
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  const led = doc.getElementById("test-led-claude");
  assert(!led.classList.contains("ok") && !led.classList.contains("fail"), "starts with no result yet");

  const menu = doc.getElementById("pick-menu-claude");
  const testBtn = Array.from(menu.querySelectorAll("button")).find((b) => b.textContent === "🧪 Test");
  assert(!!testBtn, "each column's picker menu has a Test button");
  testBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(led.classList.contains("pending"), "the indicator shows pending immediately, before the result comes back");
  await new Promise((r) => setTimeout(r, 20));

  assert(api.calls.some((c) => c.fn === "runSelfTest" && c.site === "claude"), "clicking Test calls runSelfTest('claude')");
  assert(led.classList.contains("ok") && !led.classList.contains("pending"), "a passing result lights the indicator green");
  const statusEl = doc.getElementById("pick-status-claude");
  assert(statusEl.textContent.includes("hooked up correctly"), `the status line confirms success in plain language (got "${statusEl.textContent}")`);
}

async function testTunerButton() {
  console.log("\n== The Tuner button: click calls runTuner, shows live progress, and reports a final summary ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  const btn = doc.getElementById("btn-run-tuner");
  assert(!!btn, "the Global panel has a Run Tuner button");
  btn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "runTuner"), "clicking it calls runTuner");
  assert(btn.disabled, "the button disables itself while a run is in flight, so it can't be double-clicked");

  api.fireTunerState({ phase: "site", site: "claude" });
  assert(doc.getElementById("tuner-status").textContent.includes("Claude"), `live progress names the site currently being checked (got "${doc.getElementById("tuner-status").textContent}")`);

  api.fireTunerState({ phase: "leg", leg: "chatgpt->claude" });
  assert(doc.getElementById("tuner-status").textContent.includes("ChatGPT") && doc.getElementById("tuner-status").textContent.includes("Claude"), `live progress names both ends of the relay leg currently being checked (got "${doc.getElementById("tuner-status").textContent}")`);

  api.fireTunerState({
    phase: "done",
    sites: { chatgpt: { ok: true }, claude: { ok: true }, gemini: { ok: true } },
    legs: { "chatgpt->claude": { ok: true, leg: "chatgpt->claude" }, "claude->chatgpt": { ok: true, leg: "claude->chatgpt" } },
    summary: { sitesOk: 3, sitesTotal: 3, legsOk: 2, legsTotal: 2 }
  });
  assert(!btn.disabled, "the button re-enables itself once the run finishes");
  assert(doc.getElementById("tuner-status").textContent.includes("3/3") && doc.getElementById("tuner-status").textContent.includes("2/2"), `the final summary reports the actual pass counts (got "${doc.getElementById("tuner-status").textContent}")`);
  assert(doc.getElementById("status").textContent.includes("every site and every relay pair is working"), "a fully clean run says so plainly in the main status line, not just the small progress line");
}

async function testTunerButtonReportsFailures() {
  console.log("\n== The Tuner button: a run with problems names exactly what failed, not just 'something went wrong' ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  doc.getElementById("btn-run-tuner").dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));

  api.fireTunerState({
    phase: "done",
    sites: { chatgpt: { ok: true }, claude: { ok: false, stage: "reply", error: "TIMEOUT" }, gemini: { ok: true } },
    legs: { "chatgpt->claude": { ok: false, leg: "chatgpt->claude", stage: "relay", error: "TIMEOUT" }, "claude->chatgpt": { ok: true, leg: "claude->chatgpt" } },
    summary: { sitesOk: 2, sitesTotal: 3, legsOk: 1, legsTotal: 2 }
  });

  const statusText = doc.getElementById("status").textContent;
  assert(statusText.includes("Claude") && statusText.includes("TIMEOUT"), `the broken site is named specifically, not just counted (got "${statusText}")`);
  assert(statusText.includes("ChatGPT") && statusText.includes("relay"), `the broken relay leg is named specifically, with its failure stage, not just counted (got "${statusText}")`);
}

async function testActivityLogShowsPickAndTestDetail() {
  console.log("\n== Activity Log renders the rich pick/test detail (role, selector, sample, token, what was actually captured), not just the bare event name ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const box = doc.getElementById("activity-log");

  api.fireLog({ ts: Date.now(), kind: "selector-pick-started", detail: { site: "claude", role: "assistant" } });
  let lastLine = box.lastChild.textContent;
  assert(lastLine.includes("role=assistant"), `a pick-started entry shows which role was requested (got "${lastLine}")`);

  api.fireLog({ ts: Date.now(), kind: "selector-picked", detail: { site: "claude", role: "assistant", selector: "div.reply-body", tag: "div", sample: "AUTOINJ-4F7K2Q" } });
  lastLine = box.lastChild.textContent;
  assert(lastLine.includes("div.reply-body") && lastLine.includes("AUTOINJ-4F7K2Q"), `a successful pick shows the selector AND the sample text it actually captured (got "${lastLine}")`);

  api.fireLog({ ts: Date.now(), kind: "selftest-error", detail: { site: "gemini", token: "AUTOINJ-XYZ123", error: "REPLY_MISMATCH", capturedText: "Sure, happy to help!" } });
  lastLine = box.lastChild.textContent;
  assert(lastLine.includes("AUTOINJ-XYZ123") && lastLine.includes("REPLY_MISMATCH") && lastLine.includes("Sure, happy to help!"), `a failed test shows the token, the error, AND what was actually captured instead (got "${lastLine}")`);
  assert(box.lastChild.className.includes("err"), "an error-kind entry is styled distinctly as an error line");
}

async function testUnifiedLogTagsAndFilters() {
  console.log("\n== Unified log: every line is tagged, and the tag checkboxes show/hide categories ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const box = doc.getElementById("activity-log");
  // The filter bar is built from the tags fetched over IPC (async) — let it settle.
  await new Promise((r) => setTimeout(r, 20));
  const filters = doc.getElementById("log-filters");
  assert(filters && filters.querySelectorAll("label").length === 13, `all 13 tag filters are built (got ${filters ? filters.querySelectorAll("label").length : 0})`);
  assert(filters.querySelectorAll("input[type=checkbox]").length === 13 && [...filters.querySelectorAll("input")].every((c) => c.checked), "every filter starts checked = visible");

  // A manager event is tagged Manager; a chat send is tagged Chat.
  api.fireLog({ ts: Date.now(), kind: "manager-decision", tag: "manager", detail: { summary: "picking a plan" } });
  const mgrLine = box.lastChild;
  assert(mgrLine.dataset.tag === "manager" && /Manager/.test(mgrLine.querySelector(".log-chip").textContent), "a manager event carries the Manager chip + data-tag");
  api.fireLog({ ts: Date.now(), kind: "sent", tag: "chat", detail: { target: "claude" } });
  const chatLine = box.lastChild;
  assert(chatLine.dataset.tag === "chat" && /Chat/.test(chatLine.querySelector(".log-chip").textContent), "an AI send carries the Chat chip + data-tag");
  // An unknown/missing tag never crashes — it renders with a neutral fallback chip.
  api.fireLog({ ts: Date.now(), kind: "totally-new-kind" });
  assert(box.lastChild && box.lastChild.querySelector(".log-chip"), "an event with no tag still renders (neutral chip), never throws");

  // Unchecking the Manager filter hides manager lines (adds hide-manager); rechecking shows them.
  const mgrCb = [...filters.querySelectorAll("label")].find((l) => /Manager/.test(l.textContent)).querySelector("input");
  mgrCb.checked = false; mgrCb.onchange();
  assert(box.classList.contains("hide-manager"), "unchecking Manager hides that category (hide-manager class applied)");
  assert(!box.classList.contains("hide-chat"), "other categories stay visible");
  mgrCb.checked = true; mgrCb.onchange();
  assert(!box.classList.contains("hide-manager"), "re-checking Manager shows it again");

  // "⚠ Errors only": lines carry a data-level, and the toggle hides everything
  // that isn't an error or a warning, whatever its tag.
  api.fireLog({ ts: Date.now(), kind: "db-init-error", tag: "memory", detail: { summary: "db failed" } });
  const errLine = box.lastChild;
  assert(errLine.dataset.level === "error" && errLine.classList.contains("err"), "an error-kind line is marked data-level=error");
  api.fireLog({ ts: Date.now(), kind: "manager-escalation", tag: "manager", level: "warning", detail: { summary: "escalating" } });
  const warnLine = box.lastChild;
  assert(warnLine.dataset.level === "warning" && warnLine.classList.contains("warn"), "a warning-level line is marked data-level=warning");
  api.fireLog({ ts: Date.now(), kind: "state-restored", tag: "system", detail: { summary: "ok" } });
  const infoLine = box.lastChild;
  assert(infoLine.dataset.level === "info", "an ordinary line is data-level=info");

  const eo = doc.getElementById("cb-errors-only");
  assert(eo, "the '⚠ Errors only' checkbox exists");
  eo.checked = true; eo.onchange();
  assert(box.classList.contains("errors-only"), "checking 'Errors only' puts the log into errors-only mode");
  // CSS does the hiding (jsdom doesn't compute it), so assert the selector logic:
  // info lines are the ones the rule targets, error/warning lines are not.
  assert(infoLine.matches('[data-level="info"]') && !errLine.matches(':not([data-level="error"]):not([data-level="warning"])'),
    "in errors-only mode the rule hides info lines but keeps errors and warnings");
  eo.checked = false; eo.onchange();
  assert(!box.classList.contains("errors-only"), "unchecking restores the full view");
}

async function testConnectivityTestButtonFailure() {
  console.log("\n== Connectivity Test: a failure calls out the specific reason and lights the indicator red ==");
  const api = makeApi({ selfTestResult: { ok: false, stage: "reply", error: "REPLY_MISMATCH" } });
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  const menu = doc.getElementById("pick-menu-gemini");
  const testBtn = Array.from(menu.querySelectorAll("button")).find((b) => b.textContent === "🧪 Test");
  testBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));

  const led = doc.getElementById("test-led-gemini");
  assert(led.classList.contains("fail") && !led.classList.contains("pending"), "a failing result lights the indicator red");
  const statusEl = doc.getElementById("pick-status-gemini");
  assert(statusEl.textContent.includes("not with what was asked"), `the mismatch reason is spelled out, not just a generic failure (got "${statusEl.textContent}")`);
}

async function testConnectivityTestButtonDistinguishesTooBroadAndEcho() {
  console.log("\n== Connectivity Test: SELECTOR_TOO_BROAD and REPLY_ECHO each get their own distinct, actionable explanation ==");

  const broadApi = makeApi({ selfTestResult: { ok: false, stage: "reply", error: "SELECTOR_TOO_BROAD", text: "prompt+reply mixed together" } });
  let dom = await loadWindow(broadApi);
  let doc = dom.window.document;
  let testBtn = Array.from(doc.getElementById("pick-menu-gemini").querySelectorAll("button")).find((b) => b.textContent === "🧪 Test");
  testBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  let statusEl = doc.getElementById("pick-status-gemini");
  assert(statusEl.textContent.includes("too broad"), `SELECTOR_TOO_BROAD gets its own distinct explanation, not the generic mismatch text (got "${statusEl.textContent}")`);

  const echoApi = makeApi({ selfTestResult: { ok: false, stage: "reply", error: "REPLY_ECHO", text: "the sent prompt again" } });
  dom = await loadWindow(echoApi);
  doc = dom.window.document;
  testBtn = Array.from(doc.getElementById("pick-menu-gemini").querySelectorAll("button")).find((b) => b.textContent === "🧪 Test");
  testBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  statusEl = doc.getElementById("pick-status-gemini");
  assert(statusEl.textContent.includes("echo"), `REPLY_ECHO gets its own distinct explanation too (got "${statusEl.textContent}")`);
}

async function testUserPanelMergedAndNeverCollapses() {
  console.log("\n== User Panel: Compose + Participants + Send + Attach + Roles + Sequence are all one panel that never collapses ==");
  const dom = await loadWindow(makeApi());
  const doc = dom.window.document;

  const panel = doc.getElementById("col-userpanel");
  assert(!!panel, "the merged User Panel exists");
  assert(panel.contains(doc.getElementById("composer-text")), "Compose lives inside it");
  assert(panel.contains(doc.getElementById("p-chatgpt")) && panel.contains(doc.getElementById("p-claude")) && panel.contains(doc.getElementById("p-gemini")), "the participant checkboxes live inside it too");
  assert(panel.contains(doc.getElementById("btn-open-roles")), "the Roles trigger lives inside it");
  assert(panel.contains(doc.getElementById("btn-open-sequence")), "Prompt Sequence's trigger now lives inside it too, not in House Rules");
  assert(!panel.querySelector(".collapse-btn"), "it has no collapse button of its own -- unlike Global/House Rules/Prompt Library, it never minimizes");

  // Send + Active is a real two-column grid: SEND / ACTIVE headers, then
  // one row per AI (send button next to that AI's own checkbox, row-
  // aligned) in ChatGPT/Claude/Gemini order, then → All on its own row.
  const grid = doc.getElementById("send-active-grid");
  const headers = Array.from(grid.querySelectorAll("p.zone-label")).map((p) => p.textContent);
  assert(JSON.stringify(headers) === JSON.stringify(["Send to", "Include"]), `the grid's own Send to / Include column headers (plain words, simple UI) are present, in order (got ${JSON.stringify(headers)})`);

  const children = Array.from(grid.children).filter((c) => c.tagName !== "P");
  // 4 participant rows (ChatGPT, Claude, Gemini, Butler — each button+checkbox)
  // then → All spanning the Send column = 9 grid cells.
  assert(children.length === 9, `4 participant rows (button+checkbox) plus → All = 9 grid cells after the two headers (got ${children.length})`);
  for (let i = 0; i < 6; i += 2) {
    const site = ["chatgpt", "claude", "gemini"][i / 2];
    assert(children[i].tagName === "BUTTON" && children[i].textContent.includes(SITE_LABELS_FOR_TEST[site]), `row ${i / 2}: ${site}'s send button is in the Send column`);
    assert(children[i + 1].id === `p-${site}`, `row ${i / 2}: ${site}'s own checkbox is row-aligned right next to it, in the Active column (got id="${children[i + 1].id}")`);
  }
  assert(children[6].tagName === "BUTTON" && children[6].id === "btn-send-butler" && children[6].textContent === "→ 🎩 Alfred", "🎩 Alfred is a 4th participant row: his → send button sits in the Send column");
  assert(children[7].id === "p-butler" && children[7].tagName === "INPUT" && /Alfred/.test(children[7].title), "Alfred has his own Active checkbox in the Active column, like the three AIs");
  assert(children[8].tagName === "BUTTON" && children[8].textContent.trim() === "➤ Send" && children[8].id === "btn-send-all", "➤ Send (to every ticked AI) is the final row, spanning just the Send column (no checkbox of its own)");
}
const SITE_LABELS_FOR_TEST = { chatgpt: "ChatGPT", claude: "Claude", gemini: "Gemini" };

async function testMessagesToUserFeed() {
  console.log("\n== User Panel: [TO: USER] replies collect into a live Messages feed + badge, not just the Transcript stream ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  assert(doc.getElementById("messages-badge").textContent === "0", "starts at zero");
  assert(doc.getElementById("messages-badge").hasAttribute("data-zero"), "the zero state is visually hidden via the data-zero attribute");
  assert(doc.getElementById("messages-feed").children.length === 0, "feed starts empty");

  // A reply addressed to another AI (not the user) must NOT show up here.
  api.fireCapture({ id: 1, site: "chatgpt", label: "ChatGPT", text: "Handing this to Claude", roundtableTag: "CLAUDE", ts: Date.now(), pinned: false });
  await new Promise((r) => setTimeout(r, 20));
  assert(doc.getElementById("messages-badge").textContent === "0", "a reply tagged for another AI doesn't count as a message to the user");

  // A reply explicitly [TO: USER] (or the documented no-tag fallback --
  // both carry the same roundtableTag value) does.
  api.fireCapture({ id: 2, site: "claude", label: "Claude", text: "Here's the summary you asked for.", roundtableTag: "USER", ts: Date.now(), pinned: false });
  await new Promise((r) => setTimeout(r, 20));
  assert(doc.getElementById("messages-badge").textContent === "1", "a [TO: USER] reply increments the badge");
  let feedRows = doc.querySelectorAll("#messages-feed .feed-row");
  assert(feedRows.length === 1 && feedRows[0].classList.contains("claude"), "it shows up inline in the feed, color-coded by site");
  assert(feedRows[0].querySelector(".snippet").textContent.includes("summary you asked for"), "the inline row shows the actual message text");

  feedRows[0].dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(doc.getElementById("messages-popup").classList.contains("open"), "clicking a feed row opens the full Messages popup");
  assert(doc.querySelectorAll("#messages-popup-body .msg-turn").length === 1, "the popup lists the same message");
  doc.getElementById("btn-close-messages").dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(!doc.getElementById("messages-popup").classList.contains("open"), "the ✕ button closes it");

  // Only the 3 most recent show inline; the popup shows every one, newest first.
  for (let i = 3; i <= 6; i++) {
    api.fireCapture({ id: i, site: "gemini", label: "Gemini", text: `Message number ${i}`, roundtableTag: "USER", ts: Date.now(), pinned: false });
    await new Promise((r) => setTimeout(r, 5));
  }
  await new Promise((r) => setTimeout(r, 20));
  assert(doc.getElementById("messages-badge").textContent === "5", `badge tracks the real total (got ${doc.getElementById("messages-badge").textContent})`);
  feedRows = doc.querySelectorAll("#messages-feed .feed-row");
  assert(feedRows.length === 3, "the inline feed caps at the 3 most recent, not all 5");
  assert(feedRows[0].querySelector(".snippet").textContent.includes("Message number 6"), "the newest one is shown first inline");
  assert(doc.querySelectorAll("#messages-popup-body .msg-turn").length === 5, "the popup itself lists every one of them, not just the recent 3");
}

async function testCollapsibleYellowPanels() {
  console.log("\n== Global / House Rules / Prompt Library each collapse to a tab in #top-tab-strip, freeing their row's space for the AI panes ==");
  const dom = await loadWindow(makeApi());
  const doc = dom.window.document;

  assert(doc.getElementById("top-tab-strip").children.length === 0, "no tabs by default -- nothing collapsed");
  assert(!doc.getElementById("col-global").classList.contains("hidden-collapsed"), "Global starts expanded");

  click(dom, "btn-collapse-global");
  assert(doc.getElementById("col-global").classList.contains("hidden-collapsed"), "collapsing Global hides the real panel");
  const tab = doc.getElementById("tab-global");
  assert(!!tab, "a tab for it appears in the top strip");
  assert(tab.textContent.includes("Global"), "the tab is labeled");

  click(dom, "btn-collapse-houserules");
  click(dom, "btn-collapse-prompts");
  assert(doc.getElementById("top-tab-strip").children.length === 3, "all three collapse independently, each getting its own tab");
  assert(doc.getElementById("col-houserules").classList.contains("hidden-collapsed") && doc.getElementById("col-prompts").classList.contains("hidden-collapsed"), "House Rules and Prompt Library are both hidden too");

  tab.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(!doc.getElementById("col-global").classList.contains("hidden-collapsed"), "clicking the tab restores the panel");
  assert(!doc.getElementById("tab-global"), "...and removes its own tab");
  assert(doc.getElementById("top-tab-strip").children.length === 2, "the other two tabs are unaffected");
}

async function testRoleAssignmentPanel() {
  console.log("\n== Role Assignment popup: open/close, presets, Apply, Clear ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  const overlay = doc.getElementById("roles-popup");
  assert(!overlay.classList.contains("open"), "starts closed");

  click(dom, "btn-open-roles");
  assert(overlay.classList.contains("open"), "the 🎭 Roles button in the User Panel opens it");

  const claudeInput = doc.getElementById("role-claude");
  assert(!!claudeInput, "each site gets its own role input, inside the popup");
  const claudeRow = claudeInput.closest(".roles-popup-row");
  const claudePreset = claudeRow.querySelector("select");
  assert(!!claudePreset, "each row also has a preset dropdown");
  const presetOptions = Array.from(claudePreset.options).map((o) => o.textContent);
  assert(presetOptions.includes("Project Manager") && presetOptions.includes("Detective") && presetOptions.includes("Custom…"), `presets include general-purpose roles plus a Custom option (got ${JSON.stringify(presetOptions)})`);

  // Picking a preset fills the input; Apply is still the one thing that
  // actually commits it -- selecting a preset must not silently send
  // anything on its own.
  claudePreset.value = "Detective";
  claudePreset.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  assert(claudeInput.value === "Detective", "selecting a preset fills the free-text input");
  assert(!api.calls.some((c) => c.fn === "setRole"), "picking a preset alone doesn't call setRole yet");

  const applyBtn = claudeRow.querySelector("button");
  applyBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "setRole" && c.site === "claude" && c.role === "Detective"), "Apply calls setRole with the preset that was picked");
  assert(doc.getElementById("role-current-claude").textContent === "current: Detective", "the 'current' label updates");

  // Custom free text still works exactly as before, independent of presets.
  claudeInput.value = "Skeptical Engineer";
  applyBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "setRole" && c.site === "claude" && c.role === "Skeptical Engineer"), "Apply also calls setRole with typed custom text");
  assert(doc.getElementById("role-current-claude").textContent === "current: Skeptical Engineer", "the 'current' label reflects the custom text");

  const clearBtn = claudeRow.querySelectorAll("button")[1];
  clearBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "setRole" && c.site === "claude" && c.role === ""), "Clear calls setRole with an empty string");
  assert(claudeInput.value === "", "the input itself is cleared too");
  assert(claudePreset.value === "", "the preset dropdown resets to '— none —' too");
  assert(doc.getElementById("role-current-claude").textContent === "", "the 'current' label clears");

  click(dom, "btn-close-roles");
  assert(!overlay.classList.contains("open"), "the ✕ button closes the popup");
}

async function testOpenSequenceEditorButton() {
  console.log("\n== The Prompt Sequence trigger button opens the sequence popup ==");
  const api = makeApi();
  const dom = await loadWindow(api);

  click(dom, "btn-open-sequence");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "openSequenceEditor"), "clicking 🧵 Prompt Sequence calls openSequenceEditor");
}

async function testMainRowCollapse() {
  console.log("\n== The Transcript/Activity Log panel can be collapsed to free up vertical space ==");
  const dom = await loadWindow(makeApi());
  const doc = dom.window.document;
  const mainRow = doc.getElementById("main-row");

  assert(!mainRow.classList.contains("collapsed"), "starts expanded");

  click(dom, "btn-main-row-collapse");
  assert(mainRow.classList.contains("collapsed"), "clicking the collapse button on the Transcript header collapses the whole panel");

  click(dom, "btn-main-row-collapse");
  assert(!mainRow.classList.contains("collapsed"), "clicking again expands it back");
}

async function testCollapsedPanesMoveToTheirOwnStrip() {
  console.log("\n== A pane's state never changes its position — providers keep a fixed order (AI-UI-003/006) ==");
  const dom = await loadWindow(makeApi());
  const doc = dom.window.document;
  const strip = doc.getElementById("expanded-strip");
  const orderOf = () => Array.from(strip.querySelectorAll(".ai-col")).map((c) => c.id).join(",");
  const FIXED = "col-chatgpt,col-claude,col-gemini";

  assert(orderOf() === FIXED, "panes start in fixed provider order in the side-by-side strip");

  const claudeCol = doc.getElementById("col-claude");
  const btn = claudeCol.querySelector(".collapse-btn");

  btn.dispatchEvent(new dom.window.Event("click", { bubbles: true })); // -> reduced
  assert(strip.contains(claudeCol) && orderOf() === FIXED, "reducing claude keeps it in the same strip and position");
  btn.dispatchEvent(new dom.window.Event("click", { bubbles: true })); // -> min
  assert(strip.contains(claudeCol) && orderOf() === FIXED, "minimizing claude keeps it in place — order never changes");
  btn.dispatchEvent(new dom.window.Event("click", { bubbles: true })); // -> open
  assert(strip.contains(claudeCol) && orderOf() === FIXED, "reopening claude keeps it in place — order still fixed");

  assert(doc.getElementById("col-chatgpt").classList.contains("state-open"), "the other panes are unaffected by claude's state changes");
}

async function testAllPanesCollapsedExpandsTranscript() {
  console.log("\n== Collapsing every AI pane hands its space to the Transcript/Log panel ==");
  const dom = await loadWindow(makeApi());
  const wrap = dom.window.document.getElementById("wrap");

  const btnFor = (site) => dom.window.document.getElementById(`col-${site}`).querySelector(".collapse-btn");
  const click = (b) => b.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  const minimize = (site) => { const b = btnFor(site); click(b); click(b); }; // open -> reduced -> min
  assert(!wrap.classList.contains("all-collapsed"), "starts open — no extra space handed over yet");

  minimize("claude");
  assert(!wrap.classList.contains("all-collapsed"), "only one of three minimized — not enough to hand over space yet");

  minimize("chatgpt");
  minimize("gemini");
  assert(wrap.classList.contains("all-collapsed"), "all three minimized — Conversation/Log panel grows into the freed space");

  click(btnFor("claude")); // min -> open
  assert(!wrap.classList.contains("all-collapsed"), "opening just one pane again gives the space back");
}

async function testPromptLibraryDropdownRenders() {
  console.log("\n== Prompt Library: a compact dropdown, not inline cards ==");
  const dom = await loadWindow(makeApi({
    initialPrompts: [
      { id: 1, name: "System Test", text: { chatgpt: "a", claude: "b", gemini: "c" } },
      { id: 2, name: "Kickoff", text: { chatgpt: "x", claude: "", gemini: "" } }
    ]
  }));
  const doc = dom.window.document;
  const sel = doc.getElementById("prompt-select");

  assert(sel.options.length === 2, `both saved prompts appear as options (got ${sel.options.length})`);
  assert(sel.options[0].textContent === "System Test" && sel.options[1].textContent === "Kickoff", "options are labeled by name");
  assert(!doc.getElementById("btn-prompt-send").disabled, "Send is enabled once something's selected (first option, by default)");
  assert(!doc.querySelector(".prompt-card"), "no inline per-AI text boxes/cards render anymore");
}

async function testPromptLibraryEmptyState() {
  console.log("\n== Prompt Library: no saved prompts yet ==");
  const dom = await loadWindow(makeApi({ initialPrompts: [] }));
  const doc = dom.window.document;
  assert(doc.getElementById("prompt-select").options.length === 1, "a single placeholder option shows instead of an empty dropdown");
  assert(doc.getElementById("btn-prompt-send").disabled, "Send is disabled when there's nothing to select");
  assert(doc.getElementById("btn-prompt-delete").disabled, "Delete is disabled too");
}

async function testPromptLibrarySend() {
  console.log("\n== Prompt Library Send uses the selected prompt's saved text ==");
  const api = makeApi({
    initialPrompts: [{ id: 1, name: "Kickoff", text: { chatgpt: "hi chatgpt", claude: "", gemini: "hi gemini" } }]
  });
  const dom = await loadWindow(api);
  click(dom, "btn-prompt-send");
  await new Promise((r) => setTimeout(r, 20));

  const sendCall = api.calls.find((c) => c.fn === "sendPrompt");
  assert(!!sendCall, "clicking Send calls sendPrompt");
  assert(sendCall.text.chatgpt === "hi chatgpt" && sendCall.text.gemini === "hi gemini" && sendCall.text.claude === "", "sends exactly the selected prompt's saved per-AI text, blank field included");
}

async function testPromptLibraryNewAndEditOpenThePopup() {
  console.log("\n== '+ New' and 'Edit' open the standalone prompt editor window, they don't edit inline ==");
  const api = makeApi({
    initialPrompts: [{ id: 5, name: "Kickoff", text: { chatgpt: "x", claude: "", gemini: "" } }]
  });
  const dom = await loadWindow(api);

  click(dom, "btn-prompt-new");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "openPromptEditor" && c.id == null), "'+ New' opens the editor with no id (blank prompt)");

  click(dom, "btn-prompt-edit");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "openPromptEditor" && c.id === 5), "'Edit' opens the editor targeting the currently-selected prompt's id");
}

async function testPromptLibraryDelete() {
  console.log("\n== Prompt Library Delete ==");
  const api = makeApi({
    initialPrompts: [
      { id: 1, name: "System Test", text: { chatgpt: "a", claude: "b", gemini: "c" } },
      { id: 2, name: "Kickoff", text: { chatgpt: "x", claude: "", gemini: "" } }
    ]
  });
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  click(dom, "btn-prompt-delete");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "deletePrompt" && c.id === 1), "Delete removes the currently-selected prompt (the first one, by default)");
  assert(doc.getElementById("prompt-select").options.length === 1, "the dropdown re-renders with one fewer option");
}

async function testPromptLibraryLiveSync() {
  console.log("\n== Prompt Library dropdown updates when the popup editor saves elsewhere ==");
  const api = makeApi({ initialPrompts: [{ id: 1, name: "System Test", text: {} }] });
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  assert(doc.getElementById("prompt-select").options.length === 1, "starts with one saved prompt");

  api.firePromptsChanged([
    { id: 1, name: "System Test", text: {} },
    { id: 2, name: "New Prompt", text: { chatgpt: "hi" } }
  ]);
  assert(doc.getElementById("prompt-select").options.length === 2, "a 'prompts-changed' broadcast (from the popup window saving) re-renders the dropdown without needing a manual refresh");
}

async function testTerminalZone() {
  console.log("\n== ⌨ Terminal zone: tabs, approval strip, typing a command ==");
  const api = makeApi();
  const calls = [];
  let dataCb = null, stateCb = null;
  const pendingReq = { id: 7, from: "claude", label: "Claude", commands: ["del old.log"], risk: "dangerous", reason: "deletes files" };
  Object.assign(api, {
    terminalState: async () => ({ ok: true, scrollback: "[terminal started]\n", state: { alive: true, running: null, queued: [], autoRunAI: false, pending: [pendingReq], hasLastUserResult: false } }),
    terminalRun: async (command) => { calls.push({ fn: "terminalRun", command }); return { ok: true, result: { ok: true, exitCode: 0, output: "hi" } }; },
    terminalApprove: async (id) => { calls.push({ fn: "terminalApprove", id }); return { ok: true }; },
    terminalReject: async (id) => { calls.push({ fn: "terminalReject", id }); return { ok: true }; },
    terminalSettings: async (patch) => { calls.push({ fn: "terminalSettings", patch }); return { ok: true }; },
    terminalStop: async (restart) => { calls.push({ fn: "terminalStop", restart }); return { ok: true }; },
    terminalSendOutput: async (targets) => { calls.push({ fn: "terminalSendOutput", targets }); return { ok: true }; },
    terminalClear: async () => ({ ok: true }),
    onTerminalData: (cb) => { dataCb = cb; },
    onTerminalState: (cb) => { stateCb = cb; },
  });
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  assert(!doc.getElementById("term-pane").hidden && doc.getElementById("messages-pane").hidden, "the Terminal tab is shown by default; Messages is one tab away");
  assert(/terminal started/.test(doc.getElementById("term-output").textContent), "existing scrollback is restored on load");
  const reqs = doc.querySelectorAll("#term-pending .term-req");
  assert(reqs.length === 1 && /Claude/.test(reqs[0].textContent) && /del old\.log/.test(reqs[0].textContent), "a pending AI request shows who asked and the exact command");
  assert(reqs[0].classList.contains("dangerous") && /deletes files/.test(reqs[0].textContent), "a dangerous request is flagged with the reason");
  assert(doc.getElementById("term-pending-badge").textContent === "1", "the tab badge counts pending requests");
  reqs[0].querySelector("button.primary").dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 10));
  assert(calls.some((c) => c.fn === "terminalApprove" && c.id === 7), "▶ Run approves that exact request");
  const input = doc.getElementById("term-input");
  input.value = "dir";
  input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await new Promise((r) => setTimeout(r, 10));
  assert(calls.some((c) => c.fn === "terminalRun" && c.command === "dir") && input.value === "", "Enter runs the typed command and clears the box");
  dataCb({ chunk: "boom\n", stream: "stderr" });
  assert(doc.querySelector("#term-output .t-err") && /boom/.test(doc.getElementById("term-output").textContent), "streamed stderr is shown (styled as an error)");
  stateCb({ alive: true, running: { id: 1, command: "pause" }, queued: [], autoRunAI: true, pending: [], hasLastUserResult: true });
  assert(doc.getElementById("term-input").classList.contains("answering"), "while a command runs, the input switches to answering its prompt");
  assert(doc.getElementById("cb-term-autorun").checked && !doc.getElementById("btn-term-send").disabled, "state updates the auto-run box and enables Send output");
  assert(doc.querySelectorAll("#term-pending .term-req").length === 0, "the approval strip empties when nothing is pending");
  click(dom, "tab-messages");
  assert(doc.getElementById("term-pane").hidden && !doc.getElementById("messages-pane").hidden, "the Messages tab still shows the messages feed");
}

async function testComposeRunsCommands() {
  console.log("\n== Compose box doubles as a command prompt (Enter runs a command; AI buttons unchanged) ==");
  const api = makeApi();
  const runs = [];
  Object.assign(api, {
    terminalState: async () => ({ ok: true, scrollback: "", state: { alive: true, running: null, queued: [], autoRunAI: false, pending: [], hasLastUserResult: false } }),
    terminalRun: async (command) => { runs.push(command); return { ok: true, result: { ok: true, exitCode: 0, output: "" } }; },
    onTerminalData: () => {}, onTerminalState: () => {},
  });
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const box = doc.getElementById("composer-text");
  const enter = (opts = {}) => box.dispatchEvent(new dom.window.KeyboardEvent("keydown", Object.assign({ key: "Enter", bubbles: true, cancelable: true }, opts)));
  click(dom, "tab-messages");
  box.value = "git status";
  enter();
  await new Promise((r) => setTimeout(r, 10));
  assert(runs[0] === "git status", "Enter on a command runs it in the terminal");
  assert(box.value === "", "the Compose box clears after running");
  assert(!doc.getElementById("term-pane").hidden, "the Terminal tab is brought up so you see the output");
  box.value = "what do you think about this plan?";
  enter();
  await new Promise((r) => setTimeout(r, 10));
  assert(runs.length === 1 && box.value !== "", "a sentence is NOT run on Enter — it stays in the box for an AI");
  enter({ ctrlKey: true });
  await new Promise((r) => setTimeout(r, 10));
  assert(runs.length === 2 && runs[1] === "what do you think about this plan?", "Ctrl+Enter force-runs it");
  box.value = "line one";
  const ev = new dom.window.KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true });
  box.dispatchEvent(ev);
  assert(!ev.defaultPrevented && runs.length === 2, "Shift+Enter is still a plain new line");
  box.value = "C:\\tools\\build.bat --fast";
  enter();
  await new Promise((r) => setTimeout(r, 10));
  assert(runs[2] === "C:\\tools\\build.bat --fast", "a path to a script counts as a command");
}

// 📁 The AI lockers are HIDDEN by default (lockers-switch.js): no Locker tab in the DOM, 💬 Last reply is the
// default view, the row is Last reply · ◀ 🔊 ▶ · ↻, and ⚙ Advanced can switch them back on (live).
async function testLockersHiddenByDefault() {
  console.log("\n== 📁 AI lockers switched off (the default): no Locker tab, 💬 Last reply first, ⚙ Advanced brings it back ==");
  const api = makeApi();
  const listCalls = []; const setCalls = []; let stateCb = null;
  Object.assign(api, {
    lockersStatus: async () => ({ ok: true, enabled: false, saved: false, forcedByEnv: false }),
    lockersList: async (site) => { listCalls.push(site); return { ok: false, error: "LOCKERS_OFF" }; },
    onLockerChanged: () => {},
    onLockersState: (cb) => { stateCb = cb; },
    lockersSetEnabled: async (on) => { setCalls.push(on); return { ok: true, enabled: on, saved: on, forcedByEnv: false }; },
    getState: async () => ({ ok: true, global: null, captured: { claude: { id: 9, site: "claude", text: "Fresh reply text", ts: Date.now() } }, transcript: [], prompts: [], logins: {}, log: [] }),
  });
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  await new Promise((r) => setTimeout(r, 20));
  for (const s of ["chatgpt", "claude", "gemini"]) {
    assert(!doc.getElementById(`locker-tab-${s}`) && !doc.getElementById(`locker-list-${s}`), `${s}: no Locker tab and no locker list in the DOM`);
    const tabs = doc.querySelector(`#col-${s} .locker-tabs`);
    const btns = Array.from(tabs.querySelectorAll(":scope > button")).map((b) => b.textContent);
    assert(btns.length === 2 && btns[0] === "💬 Last reply" && btns[1] === "↻", `${s}: the row is just 💬 Last reply and ↻ (${btns.join(" | ")})`);
    assert(doc.getElementById(`reply-tab-${s}`).classList.contains("active") && !doc.getElementById(`preview-${s}`).hidden, `${s}: 💬 Last reply is selected and its content is the view`);
    assert(!/locker/i.test(doc.getElementById(`lk-refresh-${s}`).getAttribute("aria-label")), `${s}: ↻ refreshes the last reply, not a locker`);
  }
  assert(listCalls.length === 0, "no locker list is asked for while they're off");
  assert(doc.getElementById("btn-open-lockers").hidden, "the Command Prompt's 📁 lockers-folder button is hidden");
  assert(doc.getElementById("cb-term-autorun").closest("label").hidden, "the 'auto-run AI scripts' tick is hidden");
  const cb = doc.getElementById("cb-lockers-enabled");
  assert(cb && !cb.checked && /AI lockers \(advanced, off\)/.test(doc.getElementById("lockers-adv-text").textContent), "⚙ Advanced shows 'AI lockers (advanced, off)', unticked");
  doc.getElementById("lk-refresh-claude").dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert(/Fresh reply text/.test(doc.getElementById("preview-claude").textContent), "↻ fetches the last reply again");
  // switch on from ⚙ Advanced → the Locker tab comes back in front, as the default
  cb.checked = true; cb.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 30));
  assert(setCalls.length === 1 && setCalls[0] === true, "ticking it asks main to switch the lockers on");
  const lk = doc.getElementById("locker-tab-claude");
  assert(lk && lk.nextElementSibling && lk.nextElementSibling.id === "reply-tab-claude" && lk.classList.contains("active"), "on: 📁 Locker is back in front of 💬 Last reply and selected");
  assert(doc.getElementById("locker-list-claude") && !doc.getElementById("locker-list-claude").hidden && doc.getElementById("preview-claude").hidden, "on: the locker list is the view again (as before)");
  assert(!doc.getElementById("btn-open-lockers").hidden, "on: the lockers-folder button is back");
  assert(listCalls.includes("claude"), "on: the locker list is loaded");
  // switched off again from elsewhere (main broadcasts lockers-state)
  stateCb({ enabled: false, saved: false, forcedByEnv: false });
  assert(!doc.getElementById("locker-tab-claude") && !doc.getElementById("preview-claude").hidden && doc.getElementById("reply-tab-claude").classList.contains("active"), "off again: the tab is gone and 💬 Last reply is the view");
}

async function testLockerBrowser() {
  console.log("\n== 📁 Locker browser (lockers switched ON in ⚙ Advanced): each AI's files, click to put in Compose, upload on send ==");
  const api = makeApi();
  const attached = []; const sent = [];
  const files = {
    claude: [{ rel: "notes/plan.md", name: "plan.md", size: 40, mtime: 2, kind: "text" }, { rel: "chart.png", name: "chart.png", size: 20480, mtime: 1, kind: "image" }],
    chatgpt: [], gemini: [],
  };
  Object.assign(api, {
    lockersStatus: async () => ({ ok: true, enabled: true, saved: true, forcedByEnv: false }), // the old behaviour, switched on
    lockersList: async (site) => ({ ok: true, site, files: files[site] || [] }),
    lockersRead: async (site, rel) => ({ ok: true, kind: "text", text: "# Plan\nstep one" }),
    lockersAttach: async (site, rel, targets) => { attached.push({ site, rel, targets }); return { ok: true }; },
    onLockerChanged: () => {},
    sendCompose: async (text, targets) => { sent.push({ text, targets }); return { ok: true }; },
  });
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  await new Promise((r) => setTimeout(r, 20));
  const list = doc.getElementById("locker-list-claude");
  assert(list && !list.hidden, "each AI column shows its locker by default");
  assert(doc.getElementById("preview-claude").hidden, "the old reply preview is still there, one tab away");
  const rows = list.querySelectorAll(".lk-row:not(.lk-head)");
  const head = list.querySelector(".lk-head");
  assert(head && /Name/.test(head.textContent) && /Modified/.test(head.textContent) && /Size/.test(head.textContent), "the list has Name / Modified / Size columns");
  assert(rows.length === 2 && /plan\.md/.test(rows[0].textContent) && /chart\.png/.test(rows[1].textContent), "files are listed with names");
  assert(rows[0].querySelector(".lk-name b").textContent === "plan.md" && /notes/.test(rows[0].querySelector(".lk-dir").textContent), "the file name is shown first, its folder after it");
  assert(rows[0].querySelector(".lk-date").textContent.length > 0 && /KB/.test(rows[1].querySelector(".lk-size").textContent), "each row shows modified date and size");
  assert(/Locker \(2\)/.test(doc.getElementById("locker-tab-claude").textContent), "the tab shows the file count");
  rows[0].dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 10));
  const box = doc.getElementById("composer-text");
  assert(/Claude's locker: notes\/plan\.md/.test(box.value) && /step one/.test(box.value), "clicking a text file puts its contents in Compose");
  rows[1].dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 10));
  assert(/chart\.png/.test(doc.getElementById("compose-attachments").textContent), "clicking a picture attaches it in Compose (a chip)");
  const geminiBtn = Array.from(doc.querySelectorAll("#send-active-grid button")).find((b) => /Gemini/.test(b.textContent));
  geminiBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert(attached.length === 1 && attached[0].rel === "chart.png" && attached[0].targets[0] === "gemini", "sending to Gemini uploads the picture to Gemini first");
  assert(sent.length === 1 && /step one/.test(sent[0].text), "then the text goes as usual");
  assert(doc.getElementById("compose-attachments").children.length === 0, "the attachment chip clears after sending");
  doc.getElementById("reply-tab-claude").dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(!doc.getElementById("preview-claude").hidden && list.hidden, "💬 Last reply tab shows the reply preview again");
}

// PC test 2026-10-28: the connection test's failure said only "failed" under
// "Technical details" — now it shows what the AI actually wrote.
async function testLinkTestTechnicalDetails() {
  console.log("\n== Akọwe panel: a failed connection-test round trip shows what the AI wrote (Technical details) ==");
  const api = makeApi();
  const snap = { ok: true, enabled: true, listening: true, host: "127.0.0.1", port: 17891, tokenPresent: true, sites: { claude: { active: true, ready: true, label: "Claude" }, chatgpt: { active: false }, gemini: { active: false } }, activity: [], connect: {}, linkTest: {} };
  api.akoweStatus = async () => snap;
  api.akoweLinkTestRun = async () => ({ ok: true, headline: "1 problem found", passCount: 0, failCount: 1, skipCount: 0, total: 1, report: null,
    steps: [{ id: "roundtrip:claude", name: "Claude — real round trip through the bridge", status: "fail", detail: "Claude answered in 5s, but the reply had no JSON object found in the reply.", tip: "Start a new chat.", ms: 5000, http_status: 200, reply_excerpt: "Sorry — I can’t do “tests” today." }] });
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  doc.getElementById("btn-bf-test").dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 120));
  const m = Array.from(doc.querySelectorAll(".bf-hz")).find((x) => /Test failed/.test(x.title));
  assert(!!m, "the failed round trip gets a ⚠️ marker");
  if (!m) return;
  m.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 30));
  const code = doc.querySelector("#bf-pop-body details code");
  const tech = code ? code.textContent : "";
  assert(/link test step roundtrip:claude: fail \(HTTP 200\)/.test(tech) && /Claude wrote: Sorry — I can’t do “tests” today\./.test(tech) && /no JSON object found/.test(tech), `Technical details: ${tech}`);
}

// PR #123: a long book run sends 1,000+ replies; the conversation box draws only the newest 300 rows, with a
// "Show older" button, and keeps at most 2,000 turns in memory.
async function testTranscriptTrim() {
  console.log("\n== PR #123: the conversation box keeps only the newest rows (\"Show older\" for more) ==");
  const api = makeApi();
  const big = Array.from({ length: 2500 }, (_, i) => ({ id: i + 1, site: "claude", label: "Claude", text: `reply ${i + 1}`, ts: Date.now(), pinned: false }));
  api.getState = async () => ({ ok: true, global: { routing: { chatgpt: [], claude: [], gemini: [] }, enabled: { chatgpt: true, claude: true, gemini: true }, waiting: {}, meshActive: false, customRole: {} }, houseRule: { mode: null, active: false, paused: false, topic: "", rounds: 0, roundNum: 0, roles: {}, nextSpeaker: null }, captured: {}, transcript: big, log: [], logins: { chatgpt: [], claude: [], gemini: [] }, prompts: [] });
  const dom = await loadWindow(api);
  await new Promise((r) => setTimeout(r, 60));
  const doc = dom.window.document;
  const rows = () => doc.querySelectorAll("#transcript > .turn");
  assert(rows().length === 300, `only the newest 300 rows are drawn (got ${rows().length})`);
  assert(rows()[299].dataset.turnId === "2500" && rows()[0].dataset.turnId === "2201", "they are the newest ones, in order");
  const older = doc.querySelector("#transcript > .transcript-older");
  assert(older && /Show older messages \(1700 more\)/.test(older.textContent), `a "Show older" button says how many more are kept (${older && older.textContent})`);
  for (let i = 0; i < 20; i++) api.fireCapture({ id: 3000 + i, site: "gemini", label: "Gemini", text: `new ${i}`, ts: Date.now(), pinned: false });
  await new Promise((r) => setTimeout(r, 20));
  assert(rows().length === 300 && rows()[299].dataset.turnId === "3019", "new replies are added and the oldest row on screen goes (still 300)");
  assert(/\(1700 more\)/.test(doc.querySelector("#transcript > .transcript-older").textContent), "the count follows (2,000 kept in memory - 300 shown)");
  doc.querySelector("#transcript > .transcript-older").click();
  assert(rows().length === 600, `"Show older" draws 300 more (got ${rows().length})`);
  const exported = dom.window.eval("buildExportText()");
  assert(/reply 521\b/.test(exported) && !/reply 520\n/.test(exported) && /new 19/.test(exported), "memory keeps the newest 2,000 turns (the export has them, not older)");
}

// report #7: "Type a message first." and "Error sending to ChatGPT: …" went only to #status, far below the panes
async function testComposeMessagesShowUnderTheBox() {
  console.log("\n== Compose / send messages show right under the compose box (and still in #status) ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const msg = doc.getElementById("compose-msg");
  assert(msg && msg.hidden && msg.getAttribute("role") === "status", "the line under the box exists, empty and hidden at first");
  doc.getElementById("composer-text").value = "";
  const allBtn = [...doc.querySelectorAll("#send-active-grid button")].find((b) => b.id === "btn-send-all");
  allBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert(!msg.hidden && msg.textContent === "Type a message first." && msg.dataset.tone === "warn" && doc.getElementById("status").textContent === "Type a message first.", `→ All with an empty box says so under the box: “${msg.textContent}”`);
  // re-test N1: a send the app made by itself (the start-up check, a relay) goes to #status only, not in red under the box
  api._sendErrorCb({ target: "claude", error: "INPUT_NOT_FOUND" });
  assert(msg.textContent === "Type a message first." && /^Error sending to Claude/.test(doc.getElementById("status").textContent), `a send the user did not make stays off the compose line (“${msg.textContent}”)`);
  // the user's own send: its error shows under the box
  api.sendCompose = async () => ({ ok: true });
  doc.getElementById("composer-text").value = "hello";
  allBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  api._sendErrorCb({ target: "chatgpt", error: "INPUT_NOT_FOUND" });
  assert(!msg.hidden && /^Error sending to ChatGPT: couldn't find its message box/.test(msg.textContent) && msg.dataset.tone === "error" && /^Error sending to ChatGPT/.test(doc.getElementById("status").textContent), `the user's own send error shows there too: “${msg.textContent}”`);
  assert(msg.closest("#up-zone-compose") && msg.closest("#up-zone-compose").querySelector("#composer-text"), "…in the compose zone, beside the box being typed in");
}

// report #11: the Roles popup (and Messages) ignored Esc
async function testPopupsCloseOnEsc() {
  console.log("\n== Roles / Messages popups close on Esc ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const esc = () => doc.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  for (const [btn, pop] of [["btn-open-roles", "roles-popup"], ["btn-open-messages", "messages-popup"]]) {
    click(dom, btn);
    assert(doc.getElementById(pop).classList.contains("open"), `${pop} opens`);
    esc();
    assert(!doc.getElementById(pop).classList.contains("open"), `Esc closes ${pop}`);
  }
}

// report #1: the 7 tabs were cut off with no sign that more existed. jsdom has no layout, so the row's widths are
// stood in for: each step (tb-fit1…4) and each icon-only tab makes the tabs narrower.
async function testTabRowFitsOrShowsArrows() {
  console.log("\n== Title-bar tabs: step down until all 8 fit, ◀ ▶ only while some are still out of view ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const bar = doc.getElementById("window-titlebar");
  const row = doc.getElementById("app-tabs");
  const prev = doc.getElementById("tabs-scroll-prev"); const next = doc.getElementById("tabs-scroll-next");
  assert(row.querySelectorAll(".app-tab").length === 8 && [...row.querySelectorAll(".app-tab")].every((t) => t.querySelector(".tab-lbl") && t.title), "8 tabs (🏠 Home first), each with its name in a label (hidden visually in icon-only mode) and a tooltip");
  let room = 2000;
  const need = () => { let w = 0; for (const t of row.querySelectorAll(".app-tab")) w += t.classList.contains("tab-icon") && bar.classList.contains("tb-fit3") ? 34 : 110; for (let i = 1; i <= 2; i++) if (bar.classList.contains(`tb-fit${i}`)) w -= 20; return w; };
  Object.defineProperty(row, "scrollWidth", { configurable: true, get: () => need() });
  Object.defineProperty(row, "clientWidth", { configurable: true, get: () => Math.min(room, need()) });
  const fit = (w) => { room = w; dom.window.tabRowFit(); return { level: bar.dataset.tabFit, icons: row.querySelectorAll(".tab-icon").length, arrows: !next.hidden && !prev.hidden }; };
  let r = fit(2000);
  assert(r.level === "0" && r.icons === 0 && !r.arrows, `plenty of room: nothing changes, no arrows (${JSON.stringify(r)})`);
  r = fit(870);
  assert(r.level === "1" && !r.arrows, `a little short: step 1 only (${JSON.stringify(r)})`);
  r = fit(600);
  const sel = row.querySelector('[aria-selected="true"]');
  assert(r.level === "3" && r.icons >= 1 && r.icons < 7 && !sel.classList.contains("tab-icon") && !r.arrows, `shorter: only as many tabs as needed show just their icon, never the selected one (${JSON.stringify(r)})`);
  assert(row.lastElementChild.classList.contains("tab-icon") && !row.firstElementChild.classList.contains("tab-icon"), "…from the right");
  r = fit(150);
  assert(r.level === "4" && r.icons === 7 && r.arrows && next.disabled === false && prev.disabled === true, `no room even then: ◀ ▶ show (◀ greyed at the start) (${JSON.stringify(r)})`);
  r = fit(2000);
  assert(r.level === "0" && r.icons === 0 && !r.arrows && !row.dataset.more, `room again: back to full names, arrows gone (${JSON.stringify(r)})`);
}

async function main() {
  await testComposeMessagesShowUnderTheBox();
  await testPopupsCloseOnEsc();
  await testTabRowFitsOrShowsArrows();
  await testTranscriptTrim();
  await testPaneCollapseToggle();
  await testUtilityPanelHeadingCollapses();
  await testButlerFoldsInPlace();
  await testWindowTitlebarCollapse();
  await testHouseRuleStopConfirmation();
  await testNoRoundtableDropdownOption();
  await testRoundtableBadgeParity();
  await testManualControlsStayVisibleAndClickableAlways();
  await testAutoBothButton();
  await testPhonePanel();
  await testZoomControls();
  await testSelectorPickMenuToggle();
  await testPickerDialogFlow();
  await testPickerUseAnywayForgetCopy();
  await testLinkTestTechnicalDetails();
  await testPickerRejections();
  await testPickerNumberTeach();
  await testSavedLoginsAddAndFill();
  await testSavedLoginsDeleteAndSaveFailure();
  await testConnectivityTestButtonSuccess();
  await testTunerButton();
  await testTunerButtonReportsFailures();
  await testConnectivityTestButtonFailure();
  await testConnectivityTestButtonDistinguishesTooBroadAndEcho();
  await testActivityLogShowsPickAndTestDetail();
  await testUnifiedLogTagsAndFilters();
  await testUserPanelMergedAndNeverCollapses();
  await testMessagesToUserFeed();
  await testCollapsibleYellowPanels();
  await testRoleAssignmentPanel();
  await testOpenSequenceEditorButton();
  await testMainRowCollapse();
  await testCollapsedPanesMoveToTheirOwnStrip();
  await testAllPanesCollapsedExpandsTranscript();
  await testPromptLibraryDropdownRenders();
  await testPromptLibraryEmptyState();
  await testPromptLibrarySend();
  await testPromptLibraryNewAndEditOpenThePopup();
  await testPromptLibraryDelete();
  await testPromptLibraryLiveSync();

  await testExtractAllButton();
  await testButlerPanelWired();
  await testDeepCapabilityCheck();
  await testAlfredUserPanelButtons();
  await testButlerLightAndColoredLog();
  await testIss017StaleSavedAndConverseProse();
  await testIss018NoDuplicateTabs();
  await testCapabilityPanelsWired();
  await testActivityLogCapturesEverything();
  await testTerminalZone();
  await testComposeRunsCommands();
  await testLockersHiddenByDefault();
  await testLockerBrowser();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

async function testDeepCapabilityCheck() {
  console.log("\n== System Check + User Panel: capability test runs and reports into the ONE Activity Log ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const log = doc.getElementById("activity-log");
  // The old #selfcheck-results side box is gone — everything goes to the center log.
  assert(!doc.getElementById("selfcheck-results"), "the old System Check side box is gone (consolidated into the Activity Log)");

  // Default (unchecked): System Check does the quick readiness check → center log.
  assert(doc.getElementById("cb-deep-check"), "the 'actually run each capability' toggle is present");
  click(dom, "btn-selfcheck");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "butlerSelfCheck") && !api.calls.some((c) => c.fn === "butlerCapabilityTest"), "unchecked → the quick readiness check runs, not the deep test");
  assert(/System check — 2\/3/.test(log.textContent) && /Brain \(local model\)/.test(log.textContent), "the quick check's results land in the center Activity Log");

  // The butler-panel button runs the deep test: live reel fills, pop-up opens.
  assert(doc.getElementById("btn-cap-run"), "the butler panel has a 🧪 Test-all-capabilities button next to the task box");
  click(dom, "btn-cap-run");
  await new Promise((r) => setTimeout(r, 30));
  assert(api.calls.some((c) => c.fn === "butlerCapabilityTest"), "the button runs the deep capability test");
  const reel = doc.getElementById("cap-reel");
  assert(reel.querySelectorAll(".cap-chip.pass").length === 2 && reel.querySelector(".cap-chip.fail") && reel.querySelector(".cap-chip.skip"),
    "the live reel shows a chip per capability with pass/fail/skip as it goes by");
  // The results pop-up opens with the three buckets + a fix-it tip on failures.
  const modal = doc.getElementById("cap-modal");
  assert(modal.classList.contains("on"), "when it's done, the results pop-up opens");
  assert(doc.getElementById("cap-n-working").textContent === "2" && doc.getElementById("cap-n-failed").textContent === "1" && doc.getElementById("cap-n-notset").textContent === "1",
    "the pop-up sorts results into Working / Not-working / Not-set-up buckets");
  assert(/💡/.test(doc.getElementById("cap-list-failed").textContent) && /AnimateDiff|video/i.test(doc.getElementById("cap-list-failed").textContent),
    "each failure gets a fix-it tip");
  assert(/Capability test done — 2\/4 worked, 1 failed/.test(log.textContent), "the summary still lands in the center Activity Log");
  // Close the pop-up.
  click(dom, "btn-cap-modal-close");
  assert(!modal.classList.contains("on"), "the pop-up closes on Close");

  // A damaged voice file: the failure carries a one-click "Re-download the voice".
  const realCap = api.butlerCapabilityTest;
  api.butlerCapabilityTest = async () => ({ ok: true, deep: true, okCount: 0, failCount: 1, total: 1, checks: [{ name: "Voice (speak)", ok: false, detail: "couldn't speak: The voice file (en_US-lessac-medium.onnx) is damaged or incomplete — re-download it", tip: "The voice file is damaged or incomplete — press Re-download the voice to fetch a fresh copy.", fix: { action: "voice:redownload", label: "Re-download the voice" } }] });
  api.voiceRedownload = async () => { api.calls.push({ fn: "voiceRedownload" }); return { ok: true, message: "Downloaded a fresh copy of the voice and restarted the voice engine." }; };
  click(dom, "btn-cap-run");
  await new Promise((r) => setTimeout(r, 30));
  const fixBtn = doc.querySelector('#cap-list-failed .cap-fix-btn[data-fix="voice:redownload"]');
  assert(fixBtn && /Re-download the voice/.test(fixBtn.textContent), "a damaged-voice failure shows a 🔧 Re-download the voice button");
  assert(/press Re-download the voice/.test(doc.getElementById("cap-list-failed").textContent), "with its own fix-it tip");
  fixBtn.click();
  await new Promise((r) => setTimeout(r, 30));
  assert(api.calls.some((c) => c.fn === "voiceRedownload"), "clicking it runs the re-download");
  assert(/Downloaded a fresh copy of the voice/.test(log.textContent) && /Done/.test(fixBtn.textContent), "and reports the result");
  // sweep 2026-11: the keyboard closes it too (Esc), and Close has the focus when it opens
  assert(modal.classList.contains("on") && doc.activeElement === doc.getElementById("btn-cap-modal-close"), "the pop-up opens with Close focused");
  doc.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert(!modal.classList.contains("on"), "Esc closes the results pop-up");
  api.butlerCapabilityTest = realCap;

  // The User Panel button and the System-Check deep toggle run the same test.
  assert(doc.getElementById("btn-capability-test"), "the User Panel also has a 🧪 Capability Test button");
  doc.getElementById("cb-deep-check").checked = true;
  const before = api.calls.filter((c) => c.fn === "butlerCapabilityTest").length;
  click(dom, "btn-selfcheck");
  await new Promise((r) => setTimeout(r, 30));
  assert(api.calls.filter((c) => c.fn === "butlerCapabilityTest").length === before + 1, "System Check with the toggle checked also runs the deep test");
}

/** window.api's 🎩 Alfred calls over a tiny fake Alfred (enough for the User Panel buttons). */
function fakeAlfred(api, { enabled = false, brain = "auto" } = {}) {
  const st = { ok: true, enabled, busy: false, card: null, settings: { brain } };
  let cb = null;
  const snap = () => JSON.parse(JSON.stringify(st));
  Object.assign(api, {
    alfredStatus: async () => snap(),
    alfredSetEnabled: async (on) => { api.calls.push({ fn: "alfredSetEnabled", on }); st.enabled = !!on; return snap(); },
    alfredPanelToggle: async (open) => { api.calls.push({ fn: "alfredPanelToggle", open }); return { ok: true }; },
    alfredAsk: async (text) => { api.calls.push({ fn: "alfredAsk", text }); return { ok: true }; },
    alfredSettings: async (patch) => { api.calls.push({ fn: "alfredSettings", patch }); Object.assign(st.settings, patch); return Object.assign({}, st.settings); },
    llmCheck: async () => { api.calls.push({ fn: "llmCheck" }); return { ok: false, summary: "1 thing needs attention: ollama.", rows: [{ label: "Ollama installed", ok: true }, { label: "Ollama running", ok: false, detail: "press Start" }] }; },
    healthStatus: async (o) => { api.calls.push({ fn: "healthStatus", o }); return { ok: true, problems: [{ code: "disk-low", severity: "warn", text: "Free disk space is low (3 GB).", fix: null }] }; },
    onAlfred: (f) => { cb = f; },
  });
  return { st, fire: (p) => cb && cb(p) };
}

async function testAlfredUserPanelButtons() {
  console.log("\n== User Panel: the old Butler buttons are 🎩 Alfred's now (send, light, 🧠, on/off, 🩺 check) ==");
  const api = makeApi();
  const fa = fakeAlfred(api);
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const tick = () => new Promise((r) => setTimeout(r, 20));
  const light = doc.getElementById("btn-butler-status");
  assert(light.classList.contains("off") && light.querySelector(".txt").textContent === "🎩 Alfred off", "the status light shows Alfred's state: off");
  assert(doc.getElementById("btn-ai-toggle").textContent === "🎩 Alfred: Off", "'System AI' is now 🎩 Alfred: Off (the same as the title switch)");
  assert(doc.getElementById("btn-capability-test").textContent === "🩺 Check Alfred", "'Capability Test' is now 🩺 Check Alfred");
  const modeBtn = doc.getElementById("btn-butler-mode");
  assert(/🧠/.test(modeBtn.textContent) && /Auto/.test(modeBtn.textContent), "the handling-mode toggle is 🧠 what Alfred thinks with (Auto)");

  // → 🎩 Alfred while he is off: turns him on, opens his panel, sends the text
  doc.getElementById("composer-text").value = "make a picture of a ship";
  click(dom, "btn-send-butler");
  await tick();
  assert(api.calls.some((c) => c.fn === "alfredSetEnabled" && c.on === true), "→ 🎩 Alfred turns him on when he is off");
  assert(api.calls.some((c) => c.fn === "alfredPanelToggle" && c.open === true), "… opens his side panel");
  assert(api.calls.some((c) => c.fn === "alfredAsk" && c.text === "make a picture of a ship"), "… and sends him the composed message (window.api.alfredAsk)");
  assert(doc.getElementById("composer-text").value === "" && /Alfred/.test(doc.getElementById("status").textContent), "the box is cleared and the status line says where he answers");
  assert(!api.calls.some((c) => c.fn === "startManagedTask" || c.fn === "butlerChat"), "the old butler is not used");

  // the light follows his state events
  fa.fire({ type: "state", state: { enabled: true, busy: true, card: null, settings: { brain: "auto" } } });
  assert(light.classList.contains("working") && /working/.test(light.textContent), "while he works the light glows (working)");
  fa.fire({ type: "state", state: { enabled: true, busy: false, card: { id: "c1" }, settings: { brain: "auto" } } });
  assert(light.classList.contains("needs") && /needs you/.test(light.textContent), "a card waiting turns the light amber (needs you)");
  fa.fire({ type: "state", state: { enabled: true, busy: false, card: null, settings: { brain: "auto" } } });
  assert(!light.classList.contains("needs") && !light.classList.contains("working") && /idle/.test(light.textContent), "then idle");
  assert(doc.getElementById("btn-ai-toggle").textContent === "🎩 Alfred: On" && doc.getElementById("btn-ai-toggle").classList.contains("on"), "the On/Off button follows");
  // a busy Alfred: → Alfred says so instead of piling up
  fa.fire({ type: "state", state: { enabled: true, busy: false, card: { id: "c2" }, settings: { brain: "auto" } } });
  const asks = api.calls.filter((c) => c.fn === "alfredAsk").length;
  doc.getElementById("composer-text").value = "another";
  click(dom, "btn-send-butler"); await tick();
  assert(api.calls.filter((c) => c.fn === "alfredAsk").length === asks && /card/.test(doc.getElementById("status").textContent), "with a card waiting, → Alfred asks you to answer it first");
  fa.fire({ type: "state", state: { enabled: true, busy: false, card: null, settings: { brain: "auto" } } });

  // the light opens his panel
  const toggles = api.calls.filter((c) => c.fn === "alfredPanelToggle").length;
  click(dom, "btn-butler-status"); await tick();
  assert(api.calls.filter((c) => c.fn === "alfredPanelToggle").length === toggles + 1, "clicking the light opens his side panel");

  // → All with his Active box ticked also sends to him
  doc.getElementById("p-butler").checked = true;
  doc.getElementById("p-butler").dispatchEvent(new dom.window.Event("change"));
  doc.getElementById("composer-text").value = "hello everyone";
  const allBtn = Array.from(doc.getElementById("send-active-grid").querySelectorAll("button")).find((b) => b.id === "btn-send-all");
  allBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true })); await tick();
  assert(api.calls.some((c) => c.fn === "alfredAsk" && c.text === "hello everyone"), "→ All includes Alfred when his Active box is ticked");

  // 🧠 cycles what he thinks with
  click(dom, "btn-butler-mode"); await tick();
  assert(api.calls.some((c) => c.fn === "alfredSettings" && c.patch.brain === "local") && /Local/.test(modeBtn.textContent) && modeBtn.classList.contains("mode-self"), "🧠 Auto → Local (saved in his settings)");
  click(dom, "btn-butler-mode"); await tick();
  click(dom, "btn-butler-mode"); await tick();
  click(dom, "btn-butler-mode"); await tick();
  assert(/Auto/.test(modeBtn.textContent) && api.calls.filter((c) => c.fn === "alfredSettings").map((c) => c.patch.brain).join(",") === "local,api,pane,auto", "… Connected AI → Web AI → back to Auto");

  // 🩺 Check Alfred while he is off: llm:check + health:status into the Activity Log (no AI call)
  fa.fire({ type: "state", state: { enabled: false, busy: false, card: null, settings: { brain: "auto" } } });
  click(dom, "btn-capability-test"); await new Promise((r) => setTimeout(r, 40));
  const log = doc.getElementById("activity-log").textContent;
  assert(api.calls.some((c) => c.fn === "llmCheck") && api.calls.some((c) => c.fn === "healthStatus" && c.o.fresh), "🩺 Check Alfred runs his AI check and the health watch");
  assert(/His AI: 1 thing needs attention/.test(log) && /Ollama running — press Start/.test(log) && /Free disk space is low/.test(log), "and writes the results to the Activity Log in plain words");
  assert(!api.calls.some((c) => c.fn === "butlerCapabilityTest"), "it no longer runs the old butler's capability test");

  // 🎩 Alfred: On/Off (no title-bar panel code in this test) — turns him on directly
  click(dom, "btn-ai-toggle"); await tick();
  assert(api.calls.filter((c) => c.fn === "alfredSetEnabled").pop().on === true && doc.getElementById("btn-ai-toggle").textContent === "🎩 Alfred: On", "🎩 Alfred: Off → On");
}

async function testIss017StaleSavedAndConverseProse() {
  console.log("\n== ISS-017: Butler 'Saved' clears on edit; Converse prose reply isn't truncated ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const sel = doc.getElementById("lsi-model");
  const o = doc.createElement("option"); o.value = "llama3.1:8b"; o.textContent = "llama3.1:8b"; sel.appendChild(o); sel.value = "llama3.1:8b";
  click(dom, "btn-lsi-save");
  await new Promise((r) => setTimeout(r, 20));
  const msg = doc.getElementById("lsi-msg");
  assert(/^✓ Saved/.test(msg.textContent), "Save settings shows '✓ Saved'");
  const ep = doc.getElementById("lsi-endpoint");
  ep.value = "http://127.0.0.1:1234/v1/chat/completions";
  ep.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert(!/Saved\./.test(msg.textContent) && /Unsaved/.test(msg.textContent), "editing the endpoint after Save clears the stale 'Saved'");
  click(dom, "btn-lsi-save");
  await new Promise((r) => setTimeout(r, 20));
  sel.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  assert(/Unsaved/.test(msg.textContent), "changing the model after Save clears the stale 'Saved' too");

  const prose = "Of course. " + "Here is a longer thought about your plan. ".repeat(20) + "THE END.";
  if (api._managerLogCb) api._managerLogCb({ category: "response", summary: prose });
  const last = [...doc.querySelectorAll("#jarvis-log .bl-line.bl-tome")].pop();
  assert(last && /THE END\.$/.test(last.textContent), "a long Converse reply is shown in full in the butler window (not cut at 500 chars)");
  if (api._managerLogCb) api._managerLogCb({ category: "decision", summary: "x".repeat(600) });
  const dec = [...doc.querySelectorAll("#jarvis-log .bl-line.bl-butler")].pop();
  assert(dec && /…$/.test(dec.textContent), "other long lines are still capped, but marked with an ellipsis");
}

async function testButlerLightAndColoredLog() {
  console.log("\n== Butler status light + colour-coded butler log (system / butler / per-AI / to-ME 2×) ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  // The status light in the User Panel is 🎩 Alfred's now: the old butler's state no longer drives it.
  const light = doc.getElementById("btn-butler-status");
  assert(!!light, "the status light is present in the User Panel");
  if (api._managerStateCb) api._managerStateCb({ status: "delegating", turnNumber: 2, maximumTurns: 20 });
  assert(!light.classList.contains("working") && !/turn 2/.test(light.textContent), "the old butler's work no longer lights it (it is Alfred's light)");
  if (api._managerAckCb) api._managerAckCb({ text: "I've gone 5 turns without progress. Could you tell me what you'd like me to do?" });
  assert(!light.classList.contains("needs"), "nor does an old-butler question");

  // The butler log colour-codes by who's speaking.
  const blog = doc.getElementById("jarvis-log");
  if (api._managerLogCb) api._managerLogCb({ category: "decision", summary: "Planning the work" });
  assert(blog.querySelector(".bl-line.bl-butler"), "the butler's own reasoning is in his colour");
  if (api._managerLogCb) api._managerLogCb({ category: "config", summary: "endpoint saved" });
  assert(blog.querySelector(".bl-line.bl-system"), "system/config lines are the muted system colour");
  if (api._managerLogCb) api._managerLogCb({ category: "response", target: ["claude"], summary: "Claude answered" });
  assert(blog.querySelector(".bl-line.bl-claude"), "an AI answering the butler is in that AI's colour");

  // An AI message addressed to ME is bright + 2× (bl-tome); an AI↔AI message is the sender's colour.
  api.fireCapture({ id: 1, site: "gemini", label: "Gemini", text: "Here's your answer.", roundtableTag: "USER", ts: Date.now() });
  const tome = blog.querySelector(".bl-line.bl-tome");
  assert(tome && /Gemini → You/.test(tome.textContent), "a message addressed to me is the bright, 2× to-me style (.bl-tome)");
  api.fireCapture({ id: 2, site: "chatgpt", label: "ChatGPT", text: "Over to you, Claude", roundtableTag: "CLAUDE", ts: Date.now() });
  assert(blog.querySelector(".bl-line.bl-chatgpt"), "an AI-to-AI message is coloured as the sender");
}

async function testActivityLogCapturesEverything() {
  console.log("\n== Activity trace: every button click, panel toggle, and message (with its ID) is logged ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;

  // A button click logs a ui-click with the button's id + label.
  click(dom, "btn-jarvis-start");
  await new Promise((r) => setTimeout(r, 10));
  const clickCall = api.calls.find((c) => c.fn === "uiLog" && c.action === "click" && c.detail && c.detail.id === "btn-jarvis-start");
  assert(clickCall, "clicking a button logs a ui-click with its id");
  assert(/Start Butler/.test(clickCall.detail.msg || ""), "the click log carries the button's label");

  // Opening/closing a collapsible section logs a ui-panel event.
  const det = doc.querySelector("details.sai-sec");
  if (det) { det.open = true; det.dispatchEvent(new dom.window.Event("toggle")); }
  await new Promise((r) => setTimeout(r, 10));
  assert(api.calls.some((c) => c.fn === "uiLog" && c.action === "panel" && /opened|closed/.test(c.detail.msg || "")), "opening/closing a panel is logged");

  // A minimized utility panel logs a ui-panel event too.
  api.calls.length = 0;
  const h2 = doc.querySelector("#col-prompts .yc-head h2");
  if (h2) h2.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 10));
  assert(api.calls.some((c) => c.fn === "uiLog" && c.action === "panel" && /minimized/.test(c.detail.msg || "")), "minimizing a panel is logged");

  // A delivered message shows up in the Activity Log with its program-assigned ID.
  if (api._ledgerCb) api._ledgerCb({ id: "MSG-42", source: null, target: "claude", status: "delivered", ts: Date.now() });
  await new Promise((r) => setTimeout(r, 10));
  assert(/MSG-42/.test(doc.getElementById("activity-log").textContent) && /claude/.test(doc.getElementById("activity-log").textContent), "each message appears in the Activity Log with its ID and target");

  // Downloads & creations folder: shows the one findable folder + inventory and opens it.
  assert(/stuff and thing/.test(doc.getElementById("models-path").textContent), "the panel loads + shows the 'stuff and thing' folder path on start");
  assert(/llm 1/.test(doc.getElementById("models-inventory").textContent) && /image 2/.test(doc.getElementById("models-inventory").textContent), "the installed-model counts per category are shown");
  click(dom, "btn-open-models");
  await new Promise((r) => setTimeout(r, 10));
  assert(api.calls.some((c) => c.fn === "openModelsFolder"), "the Open models folder button opens the folder");

  // Language-model storage: the store-status line reflects the app's own Ollama,
  // and the migrate button moves already-downloaded models into the folder.
  assert(/New downloads are stored in this folder/.test(doc.getElementById("models-store-status").textContent), "the panel checks storage and confirms new downloads land in 'stuff and thing' when the app's Ollama is running");
  const log = doc.getElementById("activity-log");
  click(dom, "btn-ollama-migrate");
  await new Promise((r) => setTimeout(r, 10));
  assert(api.calls.some((c) => c.fn === "ollamaMigrate"), "the 'Move downloaded models here' button runs the migration");
  assert(/3 moved/.test(log.textContent), "the migration result (moved/skipped) is reported into the Activity Log");

  // Download all logs: one click bundles every log and reports the folder — to the log.
  click(dom, "btn-download-logs");
  await new Promise((r) => setTimeout(r, 10));
  assert(api.calls.some((c) => c.fn === "downloadAllLogs"), "the 'Download all logs' button gathers every log");
  assert(/7 file\(s\) bundled/.test(log.textContent) && /logs\//.test(log.textContent), "it reports how many files were bundled and where — in the Activity Log");

  // The "Stop AIs Talking" button halts all relay.
  assert(doc.getElementById("btn-silence"), "the Stop-AIs-Talking button is present");
  click(dom, "btn-silence");
  await new Promise((r) => setTimeout(r, 10));
  assert(api.calls.some((c) => c.fn === "silenceAll"), "the Stop-AIs-Talking button calls silenceAll");
}

async function testButlerPanelWired() {
  console.log("\n== Butler: the System AI panel starts/stops a goal, saves config, and shows the ack + status ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  assert(doc.getElementById("jarvis-goal") && doc.getElementById("btn-jarvis-start"), "the butler goal box and Start button are present");

  // The local LLM endpoint starts pre-filled with Ollama's default address
  // (erasable) so nobody has to type it — no saved endpoint in this stub.
  await new Promise((r) => setTimeout(r, 20));
  assert(doc.getElementById("lsi-endpoint").value === "http://127.0.0.1:11434/v1/chat/completions", "the LLM endpoint defaults to Ollama's local address (erasable)");

  // Save config wires to configureManagerProvider (needs a model chosen first).
  doc.getElementById("lsi-endpoint").value = "http://127.0.0.1:11434/v1/chat/completions";
  const modelSel = doc.getElementById("lsi-model");
  const opt = doc.createElement("option"); opt.value = "llama3.1:8b"; modelSel.appendChild(opt); modelSel.value = "llama3.1:8b";
  click(dom, "btn-lsi-save");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "configureManagerProvider" && /11434/.test(c.config.endpoint) && c.config.model === "llama3.1:8b"), "Save settings configures the supervisor provider (endpoint + model)");

  // Start with a goal.
  doc.getElementById("jarvis-goal").value = "Compare three approaches and total them";
  click(dom, "btn-jarvis-start");
  await new Promise((r) => setTimeout(r, 20));
  const startCall = api.calls.find((c) => c.fn === "startManagedTask");
  assert(startCall && startCall.userRequest === "Compare three approaches and total them", "Start Butler calls startManagedTask with the typed goal");

  // The instant ack shows up.
  if (api._managerAckCb) api._managerAckCb({ taskId: "t1", text: 'On it — working on: "Compare three approaches and total them"' });
  assert(/On it/.test(doc.getElementById("jarvis-ack").textContent), "the sub-second ack is displayed in the panel");

  // A running state reveals Stop and updates the status line.
  if (api._managerStateCb) api._managerStateCb({ status: "delegating", turnNumber: 1, maximumTurns: 20, codeRuns: [] });
  assert(doc.getElementById("btn-jarvis-stop").style.display !== "none", "while running, the Stop button is shown");
  assert(/delegating/.test(doc.getElementById("jarvis-status").textContent), "the status line reflects the butler's live status");

  // A code run count surfaces (proves the code arm is visible).
  if (api._managerStateCb) api._managerStateCb({ status: "running-code", turnNumber: 2, maximumTurns: 20, codeRuns: [{ id: 1 }] });
  assert(/code run/.test(doc.getElementById("jarvis-status").textContent), "a RUN_CODE step is shown in the status");

  // Stop.
  click(dom, "btn-jarvis-stop");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "stopManagedTask"), "Stop calls stopManagedTask");
}

async function testCapabilityPanelsWired() {
  console.log("\n== Tools/Memory/Awareness/Voice: the System AI panel surfaces and wires the new butler capabilities ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  await new Promise((r) => setTimeout(r, 30)); // let refreshToolsList/refreshMemoryLine settle

  // N5 Tools: the registry is fetched and rendered.
  assert(api.calls.some((c) => c.fn === "toolsList"), "the panel fetches the tool registry on load");
  assert(/http-fetch/.test(doc.getElementById("jarvis-tools").textContent), "the registered tools are listed for the user");

  // N3 Memory: the summary line is fetched and rendered.
  assert(api.calls.some((c) => c.fn === "memorySummary"), "the panel fetches the memory summary on load");
  assert(/3 item/.test(doc.getElementById("jarvis-memory").textContent), "the memory item count is shown");

  // N4 Awareness: a state push renders per-pane availability.
  if (api._managerStateCb) api._managerStateCb({ status: "delegating", turnNumber: 1, maximumTurns: 20, awareness: { panes: { chatgpt: { enabled: true, available: true }, claude: { enabled: true, available: false, busy: true }, gemini: { enabled: false, available: false } } } });
  assert(/Awareness/.test(doc.getElementById("jarvis-awareness").textContent) && /chatgpt/.test(doc.getElementById("jarvis-awareness").textContent), "the awareness readout renders per-pane status");

  // N2 Voice: Save, Test (speak) and the mic (listen) are wired.
  assert(doc.getElementById("voice-enabled") && doc.getElementById("btn-mic"), "the Voice controls are present");
  doc.getElementById("voice-enabled").checked = true;
  doc.getElementById("voice-endpoint").value = "http://127.0.0.1:8232";
  click(dom, "btn-voice-save");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "configureVoice" && c.patch.enabled === true && /8232/.test(c.patch.endpoint)), "Save wires to configureVoice with the endpoint + enabled");
  click(dom, "btn-voice-test");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "voiceSpeak"), "Test speaks a line via voiceSpeak");
  click(dom, "btn-mic");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "voiceListen"), "the mic button calls voiceListen");
  assert(doc.getElementById("jarvis-goal").value === "hello from mic", "a heard transcript is dropped into the goal box");
  // OP-12: Test checks the voice service first and shows the plain-language
  // reason (not a raw ECONNREFUSED) when nothing is running at the address.
  const VOICE_DOWN = "The voice service isn't running at http://127.0.0.1:8232 — nothing answered at that address.";
  api.voiceCheck = async () => { api.calls.push({ fn: "voiceCheck" }); return { ok: false, reachable: false, error: "ECONNREFUSED", endpoint: "http://127.0.0.1:8232", message: VOICE_DOWN }; };
  const speaksBefore = api.calls.filter((c) => c.fn === "voiceSpeak").length;
  click(dom, "btn-voice-test");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "voiceCheck"), "Test runs the cheap voice connectivity check first");
  assert(doc.getElementById("voice-msg").textContent.includes(VOICE_DOWN) && !/ECONNREFUSED/.test(doc.getElementById("voice-msg").textContent), "a dead voice address is shown in plain words, not as ECONNREFUSED");
  assert(api.calls.filter((c) => c.fn === "voiceSpeak").length === speaksBefore, "Test doesn't try to speak when the voice service isn't running");
  const listenBefore = api.voiceListen;
  api.voiceListen = async () => ({ ok: false, error: "ECONNREFUSED", message: VOICE_DOWN });
  click(dom, "btn-mic");
  await new Promise((r) => setTimeout(r, 20));
  assert(doc.getElementById("voice-msg").textContent.includes(VOICE_DOWN), "a failed listen shows the plain-language reason");
  api.voiceListen = listenBefore;
  delete api.voiceCheck;

  // ONE way to make pictures and clips: the 🎨 Images / 🎬 Video buttons in the action bar
  // switch the main window to that tab (the old Image/Video Generation panels are gone).
  assert(doc.getElementById("btn-open-image") && doc.getElementById("btn-open-video"), "the 🎨 Images and 🎬 Video buttons are present in the action bar");
  assert(/Pictures/.test(doc.getElementById("btn-open-image").textContent) && /Video/.test(doc.getElementById("btn-open-video").textContent), "they are labelled 🎨 Pictures and 🎬 Videos, like the tabs they open");
  const shown = [];
  dom.window.sdShowImagesTab = () => shown.push("images");
  dom.window.vdShowVideoTab = () => shown.push("video");
  const wizBefore = api.calls.filter((c) => c.fn === "openWizard").length;
  click(dom, "btn-open-image");
  click(dom, "btn-open-video");
  await new Promise((r) => setTimeout(r, 10));
  assert(shown.join() === "images,video", "🎨 Images opens the Images tab and 🎬 Video opens the Video tab");
  assert(api.calls.filter((c) => c.fn === "openWizard").length === wizBefore, "…and neither opens the Setup Wizard any more");
  delete dom.window.sdShowImagesTab; delete dom.window.vdShowVideoTab;
  click(dom, "btn-open-image");
  click(dom, "btn-open-video");
  await new Promise((r) => setTimeout(r, 10));
  assert(api.calls.some((c) => c.fn === "openWizard" && c.tab === "images") && api.calls.some((c) => c.fn === "openWizard" && c.tab === "video"), "if a tab's script is missing they still lead somewhere (the Setup Wizard's tab)");
  // The duplicate panels are gone…
  for (const id of ["col-image", "col-video", "img-prompt", "img-endpoint", "img-preset", "btn-img-generate", "btn-img-detect", "btn-img-test", "vid-prompt", "vid-endpoint", "vid-preset", "vid-preview", "btn-vid-generate", "btn-vid-detect", "btn-vid-size", "btn-collapse-image", "btn-collapse-video"]) {
    assert(!doc.getElementById(id), `the old panel's #${id} is gone`);
  }
  // …and what only they offered lives in the tabs' setup views ("Advanced: another server").
  const sdAdv = doc.getElementById("sd-adv-server");
  assert(sdAdv && sdAdv.closest("#sd-view-setup") && /Advanced: another server/.test(sdAdv.querySelector("summary").textContent), "🎨 Images → ⚙ Start & install has an “Advanced: another server” fold");
  for (const id of ["sd-ep-enabled", "sd-ep-preset", "btn-sd-ep-detect", "sd-ep-url", "btn-sd-ep-save", "btn-sd-ep-test", "sd-ep-msg"]) assert(sdAdv && sdAdv.querySelector(`#${id}`), `the Images fold has #${id}`);
  const vdAdv = doc.getElementById("vd-advanced");
  assert(vdAdv && vdAdv.closest("#vd-view-setup") && /Advanced: other video server/.test(vdAdv.querySelector("summary").textContent), "🎬 Video → ⚙ Setup & models has its “Advanced: other video server” fold");
  for (const id of ["vd-ep-enabled", "vd-ep-preset", "btn-vd-ep-detect", "vd-ep-url", "btn-vd-ep-save", "btn-vd-ep-test", "vd-ep-frames", "vd-ep-fps", "vd-ep-width", "vd-ep-height", "vd-ep-steps", "vd-ep-cfg", "vd-ep-motion", "vd-ep-seed"]) assert(vdAdv && vdAdv.querySelector(`#${id}`), `the Video fold has #${id}`);
  // The Setup Wizard's "Open the Images / Video tab" (wizard:open-app-tab → app-tab-show) clicks that tab button.
  assert(typeof api.__appTabShow === "function", "the control panel listens for app-tab-show (from the Setup Wizard's notes)");
  let tabClicked = "";
  for (const t of ["images", "video"]) { const b = doc.getElementById(`tab-app-${t}`); if (b) b.addEventListener("click", () => { tabClicked = t; }); }
  api.__appTabShow({ tab: "video" });
  assert(tabClicked === "video", "app-tab-show {tab:'video'} shows the 🎬 Video tab (clicks its tab button)");
  api.__appTabShow({ tab: "nope" });
  assert(tabClicked === "video", "an unknown tab is ignored");
  // A minimized-panel tab for the removed panels can never appear.
  assert(!doc.getElementById("tab-image") && !doc.getElementById("tab-video"), "no leftover tab-strip entries for the removed panels");

  // GPU Usage panel: polls gpuInfo and draws the util + VRAM meters.
  assert(!!doc.getElementById("col-gpu"), "the GPU Usage panel is present");
  assert(api.calls.some((c) => c.fn === "gpuInfo"), "the GPU panel polls gpuInfo on start");
  assert(/RTX 3090/.test(doc.getElementById("gpu-body").textContent) && /42%/.test(doc.getElementById("gpu-body").textContent), "the GPU panel shows the card name and live utilization");

  // Butler Device panel: System Check + Send Intro.
  assert(!!doc.getElementById("col-device") && !!doc.getElementById("btn-selfcheck") && !!doc.getElementById("btn-send-intro"), "the Butler Device panel with System Check + Send Intro is present");
  // The composer starts empty (no auto-prompt pre-filled).
  assert(doc.getElementById("composer-text").value.trim() === "", "the composer starts empty — no initial prompt is pre-filled");
  // System Check reports each capability into the center Activity Log now.
  const log = doc.getElementById("activity-log");
  click(dom, "btn-selfcheck");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "butlerSelfCheck"), "System Check asks the butler to test what he can do");
  assert(/System check — 2\/3/.test(log.textContent) && /Brain \(local model\)/.test(log.textContent) && /Voice/.test(log.textContent), "the System Check lists each capability and how many are working — in the Activity Log");
  // Detailed install status: what's installed vs not.
  assert(/Open Interpreter/.test(log.textContent) && /not installed/.test(log.textContent) && /installed/.test(log.textContent), "the check shows a detailed installed / not-installed status per dependency");
  // Install Missing installs what's not there (Open Interpreter first).
  click(dom, "btn-install-missing");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "butlerInstallMissing"), "Install Missing installs the not-installed dependencies");
  // Send Intro messages the AIs with who the butler is + the rules.
  click(dom, "btn-send-intro");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "butlerSendIntro"), "Send Intro tells the language models who the butler is and how it works");
  assert(/Intro sent to: chatgpt, claude, gemini/.test(log.textContent), "the intro reports which AIs were told — in the Activity Log");
  // The 🔊 speak toggle routes the summary through the voice engine.
  doc.getElementById("device-speak").checked = true;
  click(dom, "btn-selfcheck");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "voiceSpeak"), "with 🔊 on, the System Check summary is spoken");

  // Who's-speaking indicator: a voice-speaking event lights that speaker's chip.
  assert(!!doc.getElementById("speaking-indicator"), "the who's-speaking indicator is present");
  api._voiceSpeakingCb && api._voiceSpeakingCb({ who: "claude", speaking: true });
  assert(doc.querySelector('.spk-chip[data-who="claude"]').classList.contains("speaking"), "a speaking event lights that speaker's chip");
  api._voiceSpeakingCb && api._voiceSpeakingCb({ who: "claude", speaking: false });
  assert(!doc.querySelector('.spk-chip[data-who="claude"]').classList.contains("speaking"), "the chip dims again when it stops");

  // Talk to the butler: one merged task box (typed → Start), and push-to-talk.
  doc.getElementById("jarvis-goal").value = "summarise the news";
  click(dom, "btn-jarvis-start");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "startManagedTask"), "the typed task is sent to the butler from the one merged box");
  click(dom, "btn-device-ptt");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "voiceListen"), "push-to-talk records a spoken task via the voice engine");

  // A distinct voice per speaker: the ▶ try button speaks in that voice, and Save carries the map.
  doc.getElementById("voice-v-claude").value = "en_US-amy";
  click(dom, "btn-voice-try-claude");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "voiceSpeak" && c.who === "claude"), "the ▶ button speaks in that speaker's assigned voice");
  assert(api.calls.some((c) => c.fn === "configureVoice" && c.patch && c.patch.voices && c.patch.voices.claude === "en_US-amy"), "Voice save carries a distinct voice per speaker");
  // Mic / speaker device pickers exist.
  assert(!!doc.getElementById("voice-mic") && !!doc.getElementById("voice-speaker"), "the voice module has microphone + speaker pickers");

  // Model browser: pull ANY model by name.
  assert(api.calls.some((c) => c.fn === "ollamaRecommended"), "the panel loads recommended models on start");
  doc.getElementById("lsi-pull-name").value = "mistral:7b";
  click(dom, "btn-lsi-pull");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "ollamaPull" && c.model === "mistral:7b"), "pulling by name installs the operator's chosen model");

  // Safeguards: approval-mode toggle + approve/reject a held action.
  assert(doc.getElementById("lsi-approval") && doc.getElementById("btn-approve"), "the Safeguards controls are present");
  doc.getElementById("lsi-approval").checked = true;
  doc.getElementById("lsi-approval").dispatchEvent(new dom.window.Event("change"));
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "configureManagerProvider" && c.config.approvalMode === true), "enabling approval mode saves approvalMode:true");
  // A pending approval reveals the Approve/Reject box; Approve calls through.
  if (api._managerStateCb) api._managerStateCb({ status: "paused", pendingApproval: { action: "USE_TOOL", tool: "http-fetch" } });
  assert(doc.getElementById("lsi-pending").style.display !== "none" && /http-fetch/.test(doc.getElementById("lsi-pending-text").textContent), "a held action shows the approval prompt with what's waiting");
  click(dom, "btn-approve");
  await new Promise((r) => setTimeout(r, 20));
  assert(api.calls.some((c) => c.fn === "approveManagerAction"), "Approve calls approveManagerAction");
  if (api._managerStateCb) api._managerStateCb({ status: "delegating", pendingApproval: null });
  assert(doc.getElementById("lsi-pending").style.display === "none", "the approval prompt clears once nothing is pending");
}

async function testExtractAllButton() {
  console.log("\n== P16: ⤓ Extract All opens a dialog (book only by default), previews, and saves only on Save ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const btn = doc.getElementById("btn-extract-all");
  assert(btn, "the '⤓ Extract All' button is present in the Activity / Troubleshooting header");
  click(dom, "btn-extract-all");
  await wait(40);
  const modal = doc.getElementById("extract-modal");
  assert(modal && modal.classList.contains("on"), "clicking it opens the Extract dialog");
  assert(!api.calls.some((c) => c.fn === "extractAllLogs"), "nothing is saved just by opening the dialog");
  assert(doc.getElementById("ex-scope-book").checked && doc.getElementById("ex-book").value === "p1", "default: 'This Akọwe book only', the current book");
  assert(doc.getElementById("ex-book").options.length === 2 && /My Book \(current\) — 4 requests/.test(doc.getElementById("ex-book").options[0].textContent), "the book picker lists the known books with request counts");
  assert(doc.getElementById("ex-inc-conv").checked && doc.getElementById("ex-inc-act").checked && doc.getElementById("ex-inc-relay").checked, "conversation text, activity log and relay trace are on by default");
  assert(/Includes all conversations, including older private ones/.test(doc.getElementById("ex-scope-all-row").textContent), "Everything carries the private-conversations warning");
  assert(/Will save: 3 AI messages · 5 activity events/.test(doc.getElementById("ex-counts").textContent), `the preview shows the counts (${doc.getElementById("ex-counts").textContent})`);
  assert(/WHAT IS IN THIS FILE/.test(doc.getElementById("ex-preview").textContent) && /My Book - AutoInjector log/.test(doc.getElementById("ex-file").textContent), "and the first lines + the file name");
  const pv = api.calls.filter((c) => c.fn === "extractPreview").pop();
  assert(pv && pv.opts.scope === "book" && pv.opts.bookId === "p1", "the preview asked for the book scope");

  // Switch to Everything -> a new preview; then Cancel saves nothing.
  const all = doc.getElementById("ex-scope-all");
  all.checked = true; all.dispatchEvent(new dom.window.Event("change"));
  await wait(200);
  assert(doc.getElementById("ex-scope-all-row").classList.contains("sel") && /50 AI messages/.test(doc.getElementById("ex-counts").textContent), "choosing Everything re-previews it");
  click(dom, "btn-extract-cancel");
  await wait(20);
  assert(!modal.classList.contains("on") && !api.calls.some((c) => c.fn === "extractAllLogs") && /cancelled/.test(doc.getElementById("extract-status").textContent), "Cancel closes the dialog and saves nothing");

  // Reopen: the default is safe again (not Everything); a time preset; Save.
  click(dom, "btn-extract-all");
  await wait(40);
  assert(doc.getElementById("ex-scope-book").checked, "reopening starts from the safe default again, not Everything");
  const preset = doc.getElementById("ex-preset");
  preset.value = "hour"; preset.dispatchEvent(new dom.window.Event("change"));
  await wait(200);
  assert(doc.getElementById("ex-scope-time").checked, "picking a time preset selects 'Time range'");
  doc.getElementById("ex-inc-relay").checked = false;
  click(dom, "btn-extract-save");
  await wait(30);
  const sv = api.calls.find((c) => c.fn === "extractAllLogs");
  assert(sv && sv.opts.scope === "time" && sv.opts.preset === "hour" && sv.opts.include.relay === false && sv.opts.include.conversation === true, `Save sends the chosen scope + sections (${JSON.stringify(sv && sv.opts)})`);
  assert(!modal.classList.contains("on"), "the dialog closes on Save");
  const status = doc.getElementById("extract-status");
  assert(status && /Saved 3 messages \+ 5 log entries/.test(status.textContent), "it shows where the file was saved, with the message + log counts");

  // No book known -> the book choice is disabled and the default is a time range.
  const api2 = makeApi();
  api2.calls._exOptions = { ok: true, connected: false, books: [], default: { scope: "time", preset: "day" }, totals: {} };
  const dom2 = await loadWindow(api2);
  click(dom2, "btn-extract-all");
  await wait(40);
  const d2 = dom2.window.document;
  assert(d2.getElementById("ex-scope-book").disabled && d2.getElementById("ex-scope-time").checked && d2.getElementById("ex-preset").value === "day", "no book recorded: book choice disabled, default 'Last 24 hours'");
  click(dom2, "btn-extract-save");
  await wait(30);
  const sv2 = api2.calls.find((c) => c.fn === "extractAllLogs");
  assert(sv2 && sv2.opts.scope === "time" && sv2.opts.preset === "day", "one-click Save uses that safe default");

  // The last choice is remembered (the first window saved "last hour")…
  click(dom, "btn-extract-all");
  await wait(60);
  assert(doc.getElementById("ex-scope-time").checked && doc.getElementById("ex-preset").value === "hour" && doc.getElementById("ex-inc-relay").checked === false, "reopening remembers the last saved choice (time range · last hour · no relay trace)");

  // …Everything needs an explicit second confirmation that names what's in it.
  const allR = doc.getElementById("ex-scope-all");
  allR.checked = true; allR.dispatchEvent(new dom.window.Event("change"));
  await wait(200);
  const before = api.calls.filter((c) => c.fn === "extractAllLogs").length;
  click(dom, "btn-extract-save");
  await wait(40);
  const conf = doc.getElementById("ex-confirm-all");
  assert(conf && !conf.hidden, "Save on Everything first asks for a second confirmation");
  assert(api.calls.filter((c) => c.fn === "extractAllLogs").length === before, "…and saves nothing yet");
  assert(/50 messages going back to March 3, 2026, including older private conversations/.test(doc.getElementById("ex-confirm-all-text").textContent), `the confirmation names what's included (${doc.getElementById("ex-confirm-all-text").textContent})`);
  assert(doc.getElementById("btn-extract-save").hidden, "the plain Save button steps aside while confirming");
  click(dom, "btn-extract-confirm-back");
  assert(conf.hidden && !doc.getElementById("btn-extract-save").hidden && modal.classList.contains("on"), "Back returns to the dialog without saving");
  click(dom, "btn-extract-save");
  await wait(40);
  click(dom, "btn-extract-confirm-all");
  await wait(40);
  const svAll = api.calls.filter((c) => c.fn === "extractAllLogs").pop();
  assert(svAll && svAll.opts.scope === "everything" && svAll.opts.confirmEverything === true, "confirming saves Everything, marked as confirmed");
  // Switching away from Everything after the question hides it again.
  click(dom, "btn-extract-all");
  await wait(60);
  assert(!doc.getElementById("ex-scope-all").checked && doc.getElementById("ex-scope-time").checked && doc.getElementById("ex-preset").value === "hour", "Everything is never remembered — reopening goes back to the last safe choice");
  assert(doc.getElementById("ex-confirm-all").hidden, "the confirmation is not left showing");
  click(dom, "btn-extract-cancel");
}

main().catch((e) => {
  console.error("Test runner crashed:", e);
  process.exit(1);
});

async function testIss018NoDuplicateTabs() {
  console.log("\n== ISS-018: minimizing a panel twice never adds a second tab ==");
  const api = makeApi();
  const dom = await loadWindow(api);
  const doc = dom.window.document;
  for (let i = 0; i < 6; i++) click(dom, "btn-collapse-global");
  for (let i = 0; i < 3; i++) click(dom, "btn-collapse-houserules");
  for (let i = 0; i < 2; i++) click(dom, "btn-collapse-prompts");
  const tabs = [...doc.querySelectorAll("#top-tab-strip .collapsed-tab")].map((t) => t.textContent);
  assert(tabs.length === 3, `one tab per minimized panel, not 6+3+2 (got ${tabs.length}: ${tabs.join(" | ")})`);
  assert(doc.querySelectorAll("#tab-global").length === 1, "exactly one Global tab");
  doc.getElementById("tab-global").click();
  assert(!doc.getElementById("tab-global") && !doc.getElementById("col-global").classList.contains("hidden-collapsed"), "clicking the tab restores the panel and removes its tab");
}
