// test/fix2-feat.test.js — 🎯 Reconnect an AI from Akọwe's ⚡ Make-a-book window (akowe-reconnect.js).
//   1. the main-side flow with fakes: only Akọwe's page, only the three AIs; start the 🔢 number teach and show the
//      pane; busy with Akọwe's request → BUSY + "anyway"; a setup already running → just bring it forward; not
//      Active / checking → still shown, plain words; logs carry codes only.
//   2. the Akọwe view's preload (akowe-view-preload.js): exactly two calls, unknown sites never reach main.
//   3. controls.js: the "akowe-reconnect" event switches to the 🤖 tab and opens that AI's 🎯 card.
//   4. the REAL main.js (mock Electron): both IPC channels exist, refuse any caller that is not the Akọwe view, and the
//      Akọwe view is made with the preload.
// Run with: node test/fix2-feat.test.js
"use strict";
process.env.AUTOINJECTOR_POLL_MS = "50";
process.env.AUTOINJECTOR_SAVE_DEBOUNCE_MS = "30";
process.env.AUTOINJECTOR_BRIDGE = "0";
process.env.AUTOINJECTOR_CHECKIN = "0";
process.env.AUTOINJECTOR_AKOWE_SERVER = "0";
const fs = require("fs");
const path = require("path");
const Module = require("module");
const { createAkoweReconnect, SITES } = require("../akowe-reconnect");

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log(`  ok   - ${msg}`); }
  else { failed++; console.log(`  FAIL - ${msg}`); }
  return cond;
}
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const AKOWE = { sender: "akowe-page" };

function fakes(over) {
  const o = Object.assign({ enabled: { chatgpt: true, claude: true, gemini: true }, teaching: {}, busy: {}, health: {}, teach: null }, over || {});
  const calls = { teach: [], show: [], logs: [] };
  const r = createAkoweReconnect({
    isAkowePage: (evt) => evt === AKOWE,
    enabled: (s) => !!o.enabled[s],
    teachActive: (s) => !!o.teaching[s],
    akoweUsing: (s) => !!o.busy[s],
    health: (s) => o.health[s] || { state: "ok", problem: null },
    startTeach: async (s, opts) => { calls.teach.push([s, opts]); if (o.teach) return o.teach(s); o.teaching[s] = true; return { ok: true, number: "4821" }; },
    showPane: (s, info) => calls.show.push([s, info]),
    log: (kind, detail) => calls.logs.push([kind, detail]),
  });
  return { r, calls, o };
}

async function unit() {
  console.log("== the flow (fakes) ==");
  assert(JSON.stringify(SITES) === JSON.stringify(["chatgpt", "claude", "gemini"]), "only the three known AIs");
  {
    const { r, calls } = fakes();
    const x = await r.reconnect({ sender: "someone-else" }, { site: "claude" });
    assert(!x.ok && x.error === "NOT_ALLOWED" && calls.teach.length === 0 && calls.show.length === 0, "a caller that is not Akọwe's page is refused, nothing happens");
    assert(r.status({}).error === "NOT_ALLOWED", "status is refused too");
    for (const bad of ["grok", "__proto__", "constructor", "", null, 42, "CHATGPT"]) {
      const y = await r.reconnect(AKOWE, { site: bad });
      assert(!y.ok && y.error === "BAD_SITE", `unknown site ${JSON.stringify(bad)} → BAD_SITE`);
    }
    assert((await r.reconnect(AKOWE, null)).error === "BAD_SITE", "no payload → BAD_SITE");
    assert(calls.teach.length === 0 && calls.show.length === 0, "no bad request started anything");
  }
  {
    const { r, calls } = fakes({ health: { gemini: { state: "broken", problem: "NO_REPLY_FOUND" }, claude: { state: "weird", problem: "lower case <b>" } }, busy: { chatgpt: true } });
    const st = r.status(AKOWE);
    assert(st.ok && st.version === 1 && Object.keys(st.sites).join() === "chatgpt,claude,gemini", "status: the three AIs");
    assert(st.sites.gemini.state === "broken" && st.sites.gemini.problem === "NO_REPLY_FOUND" && st.sites.gemini.name === "Gemini", "status: Gemini broken, with its code");
    assert(st.sites.claude.state === "unknown" && st.sites.claude.problem === null, "status: an unknown state / odd problem text is not passed on");
    assert(st.sites.chatgpt.busy === true && st.sites.chatgpt.enabled === true && st.sites.chatgpt.teaching === false, "status: busy / enabled / teaching flags");
    assert(calls.logs.length === 0, "status does not log");
  }
  {
    const { r, calls } = fakes();
    const x = await r.reconnect(AKOWE, { site: "gemini" });
    assert(x.ok && x.number === "4821" && !x.already && x.site === "gemini", "starts the 🔢 teach and returns its number");
    assert(calls.teach.length === 1 && calls.teach[0][0] === "gemini", "startTeach called once for Gemini");
    assert(calls.show.length === 1 && calls.show[0][0] === "gemini" && calls.show[0][1].number === "4821", "the pane is shown with the number");
    assert(/Type 4821 into Gemini’s message box and press Send/.test(x.message), "plain words: type the number, press Send");
    assert(!/[a-z]+_[a-z]+/.test(x.message), "no underscores / ids in the words");
    const again = await r.reconnect(AKOWE, { site: "gemini" });
    assert(again.ok && again.already && calls.teach.length === 1 && calls.show.length === 2 && calls.show[1][1].already, "a second press while it runs: just brought forward, not started twice");
    const log = calls.logs.map(([k, d]) => `${k}:${d.site}:${d.outcome}`);
    assert(log.join() === "akowe-reconnect:gemini:STARTED,akowe-reconnect:gemini:ALREADY", "logs: codes only");
    assert(calls.logs.every(([, d]) => Object.keys(d).every((k) => ["site", "outcome", "forced"].includes(k))), "logs carry no text fields");
  }
  {
    const { r, calls } = fakes({ busy: { chatgpt: true } });
    const x = await r.reconnect(AKOWE, { site: "chatgpt" });
    assert(!x.ok && x.error === "BUSY" && x.canForce === true, "busy with Akọwe's request → BUSY, can do it anyway");
    assert(/working on a request from Akọwe/.test(x.message) && /wait/.test(x.message) && /anyway/.test(x.message), "BUSY says so and offers wait / anyway");
    assert(calls.teach.length === 0 && calls.show.length === 0, "BUSY: nothing started, AutoInjector not switched");
    const y = await r.reconnect(AKOWE, { site: "chatgpt", force: "yes" });
    assert(y.error === "BUSY", "force must be exactly true");
    const z = await r.reconnect(AKOWE, { site: "chatgpt", force: true });
    assert(z.ok && calls.teach.length === 1 && calls.show.length === 1, "anyway → the teach starts");
    assert(calls.logs.some(([, d]) => d.outcome === "STARTED" && d.forced === true), "the forced start is logged as forced");
  }
  {
    const { r, calls } = fakes({ enabled: { chatgpt: true, claude: false, gemini: true } });
    const x = await r.reconnect(AKOWE, { site: "claude" });
    assert(!x.ok && x.error === "INACTIVE" && x.shown && calls.show[0][1].error === "INACTIVE" && calls.teach.length === 0, "not Active → the pane is shown, the words say tick Active");
    assert(/tick Claude’s Active box/.test(x.message), "INACTIVE words");
  }
  {
    const { r, calls } = fakes({ teach: () => ({ ok: false, error: "CHECKING" }) });
    const x = await r.reconnect(AKOWE, { site: "claude" });
    assert(!x.ok && x.error === "CHECKING" && x.shown && calls.show[0][1].error === "CHECKING", "AutoInjector checking → card shown, try again in a moment");
    assert(/checking Claude right now/.test(x.message), "CHECKING words");
  }
  {
    const { r } = fakes({ teach: () => { throw new Error("boom with text"); } });
    const x = await r.reconnect(AKOWE, { site: "claude" });
    assert(!x.ok && x.error === "EXCEPTION" && x.shown && !/boom/.test(x.message), "startTeach throwing → plain words, the card is shown, no error text");
  }
  {
    const { r } = fakes({ teach: () => ({ ok: false, error: "some lower text" }) });
    const x = await r.reconnect(AKOWE, { site: "claude" });
    assert(x.error === "NOT_STARTED", "an odd error string becomes NOT_STARTED");
  }
  {
    const r = createAkoweReconnect({ isAkowePage: () => true, enabled: () => true, teachActive: () => false, akoweUsing: () => false, health: () => { throw new Error("x"); },
      startTeach: async () => ({ ok: true, number: "77<script>" }), showPane: () => { throw new Error("no window"); } });
    const st = r.status({});
    assert(st.ok && st.sites.chatgpt.state === "unknown", "a throwing health → unknown, never throws");
    const x = await r.reconnect({}, { site: "chatgpt" });
    assert(x.ok && x.number === null && x.shown === false, "a throwing showPane / odd number: still answers, no number passed on");
  }
}

async function preload() {
  console.log("== akowe-view-preload.js ==");
  let exposed = null; let name = null; const invoked = [];
  const fake = { contextBridge: { exposeInMainWorld: (n, v) => { name = n; exposed = v; } }, ipcRenderer: { invoke: async (ch, p) => { invoked.push([ch, p]); return { ok: true }; } } };
  const orig = Module._load;
  Module._load = function (req) { if (req === "electron") return fake; return orig.apply(this, arguments); };
  try { delete require.cache[require.resolve("../akowe-view-preload.js")]; require("../akowe-view-preload.js"); } finally { Module._load = orig; }
  assert(name === "autoInjectorHost" && exposed && exposed.version === 1, "exposes window.autoInjectorHost v1");
  assert(Object.keys(exposed).sort().join() === "reconnect,sites,version" && Object.isFrozen(exposed), "exactly two calls, frozen");
  const bad = await exposed.reconnect("grok");
  assert(bad.error === "BAD_SITE" && invoked.length === 0, "an unknown site never reaches main");
  await exposed.reconnect("claude", { force: true, extra: "x" });
  await exposed.sites();
  assert(invoked[0][0] === "akowe-host:reconnect" && JSON.stringify(invoked[0][1]) === JSON.stringify({ site: "claude", force: true }), "reconnect → akowe-host:reconnect {site, force}");
  assert(invoked[1][0] === "akowe-host:status", "sites → akowe-host:status");
}

async function controls() {
  console.log("== controls.js: the akowe-reconnect event ==");
  const { JSDOM } = require("jsdom");
  const html = fs.readFileSync(path.join(__dirname, "..", "controls.html"), "utf8");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "http://localhost/controls.html", pretendToBeVisual: true });
  const cbs = {}; const calls = [];
  const known = {
    getState: async () => ({}),
    akoweServerStatus: async () => ({ enabled: true, phase: "running", view: { popped: false, loaded: true } }),
    akoweTab: async (active) => { calls.push(["tab", active]); return {}; },
    onAkoweReconnect: (cb) => { cbs.reconnect = cb; },
    pickerStatus: async (site) => ({ ok: true, items: {}, repair: { teach: { active: true, number: "4821", phase: "type", startedAt: 1 } }, site }),
  };
  dom.window.api = new Proxy(known, { get(t, k) { if (k in t) return t[k]; if (typeof k === "string" && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  dom.window.confirm = () => true;
  Object.defineProperty(dom.window.navigator, "clipboard", { value: { writeText: async () => {} }, configurable: true });
  dom.window.eval(fs.readFileSync(path.join(__dirname, "..", "controls.js"), "utf8"));
  await tick(30);
  const doc = dom.window.document;
  assert(typeof cbs.reconnect === "function", "controls.js listens for akowe-reconnect");
  doc.getElementById("tab-app-akowe").dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert(doc.body.dataset.appTab === "akowe", "(the 📖 Akọwe tab is showing)");
  const menu = doc.getElementById("pick-menu-claude");
  if (menu) menu.classList.add("collapsed");
  cbs.reconnect({ site: "claude", number: "4821" });
  await tick(30);
  assert(doc.body.dataset.appTab === "main", "switched to the 🤖 AutoInjector tab");
  assert(calls.some((c) => c[0] === "tab" && c[1] === false), "main is told the Akọwe view is hidden");
  assert(menu && !menu.classList.contains("collapsed"), "Claude's 🎯 card is open");
  assert(/4821/.test(doc.getElementById("status").textContent + (doc.getElementById("pick-status-claude") || {}).textContent), "the number is said on the card / status line");
  const gm = doc.getElementById("pick-menu-gemini");
  cbs.reconnect({ site: "evil" });
  cbs.reconnect(null);
  assert(gm && gm.classList.contains("collapsed"), "an unknown site opens nothing");
  doc.getElementById("tab-app-akowe").dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  cbs.reconnect({ site: "gemini", error: "INACTIVE" });
  await tick(30);
  assert(doc.body.dataset.appTab === "main" && !gm.classList.contains("collapsed"), "INACTIVE: Gemini's card is still opened");
  assert(/isn't Active/.test((doc.getElementById("pick-status-gemini") || {}).textContent || ""), "INACTIVE: the card says tick it first");
}

async function realMain() {
  console.log("== the real main.js (mock Electron) ==");
  const mockElectronPath = path.join(__dirname, "mock-electron.js");
  const orig = Module._load;
  Module._load = function (request) { if (request === "electron") return require(mockElectronPath); return orig.apply(this, arguments); };
  const mockElectron = require(mockElectronPath);
  mockElectron.shell = { openExternal: async () => {}, openPath: async () => "" };
  require(path.join(__dirname, "..", "main.js"));
  for (let i = 0; i < 100 && !mockElectron.__ipcHandlers["akowe-host:reconnect"]; i++) await tick(20);
  const H = mockElectron.__ipcHandlers;
  assert(typeof H["akowe-host:reconnect"] === "function" && typeof H["akowe-host:status"] === "function", "both IPC channels are registered");
  const ctl = mockElectron.__registry.controls;
  const fromPanel = await H["akowe-host:reconnect"]({ sender: ctl && ctl.webContents }, { site: "claude" });
  assert(fromPanel && fromPanel.error === "NOT_ALLOWED", "the control panel (not the Akọwe view) is refused");
  assert((await H["akowe-host:reconnect"]({}, { site: "claude" })).error === "NOT_ALLOWED", "a call without a sender is refused");
  assert(H["akowe-host:status"]({}).error === "NOT_ALLOWED", "status from anyone else is refused");
  const src = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
  const view = src.slice(src.indexOf("function ensureAkoweView"), src.indexOf("function akoweLoadView"));
  assert(/preload: path\.join\(__dirname, "akowe-view-preload\.js"\)/.test(view) && /sandbox: true/.test(view) && /contextIsolation: true/.test(view), "the Akọwe view gets the preload and stays sandboxed");
  const pkg = require("../package.json");
  assert(pkg.build.files.includes("akowe-reconnect.js") && pkg.build.files.includes("akowe-view-preload.js"), "both files are packaged");
}

(async () => {
  await unit();
  await preload();
  await controls();
  await realMain();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
