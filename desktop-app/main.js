// main.js — Electron main process, built around the Automation window:
// ChatGPT/Claude/Gemini panes merged with their control strips (preview,
// Forward, Auto, Regenerate), the House Rules box, Role Assignment, Prompt
// Library, and the Activity/Troubleshooting log. Three more on-demand popup
// windows (Prompt Editor, Document Viewer, Prompt Sequence) open only when
// needed, not at startup.
//
// Roundtable v2's [TO: X] tag routing (see pollSite()) is the program's
// permanent baseline, not something you start — every captured reply from
// every site gets parsed for a tag and routed accordingly (a specific AI,
// all of them, the user only, or nothing) all the time. On top of that,
// there's a House Rules subsystem: seven structured "stage" formats (Who
// Wants to Speak, Debate, Free-for-All, Devil & Angel, Chargeback,
// Brainstorm, Rotation) you can start to temporarily take over routing —
// each a small state machine driven off the same capture events as
// everything else — reverting back to the tag-routing baseline the moment
// you stop one. A capture can also be "silent" — swallowed before it ever
// reaches the transcript/UI — used for Chargeback's Referee acknowledgments
// and Rotation's "UPDATED" confirmations, neither of which should ever be
// shown to the user.
const { app, BaseWindow, WebContentsView, ipcMain, dialog, safeStorage, Menu, shell, clipboard, powerSaveBlocker, Notification, Tray, nativeImage: electronNativeImage } = require("electron");
// 📱🖥 Every control-panel action by its channel, so the phone's full controls (phone-pc.js) run the very same
// handlers the Windows panel does (only the channels the panel's preload.js uses are ever called from the phone).
const ipcHandlerMap = new Map();
{
  const _handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => { ipcHandlerMap.set(channel, fn); return _handle(channel, fn); };
}
require("./alfred-main").captureIpc(ipcMain); // 🎩 ALFRED HOOK: remembers each IPC handler so Alfred's app controls run the same code as the buttons
const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");
const SITES = require("./selectors");
const { cleanReplyText } = require("./reply-clean");
const freshChatMod = require("./fresh-chat"); // a fresh chat in an AI pane before its conversation gets too long (PR #123)
const runGuardMod = require("./run-guard"); // keep the PC awake, ask before closing, tell the user when a run needs them (PR #123)
const transcriptStore = require("./transcript-store"); // short Akọwe replies in the conversation list, archive, background state writes (PR #123)
const { selftestPrompt, classifySelftestReply } = require("./selftest-verdict");
const fileAttach = require("./file-attach");
const { buildSendScript, buildReadScript, buildPickScript, buildLoginFillScript, buildProbeScript, isBareTagSelector } = require("./automation");
const { isChromeSelector } = require("./transcript-rows");
const { buildPageStructureScript } = require("./tools/page-structure");
// 2026-10-29: a reply / your-message selector that names page chrome (the sidebar's
// recent chats — the PC learned div[data-testid="sidebar-recents"] as "the reply")
// is never kept, saved or learned.
function badRoleSelector(role, sel) { return isBareTagSelector(sel) || ((role === "assistant" || role === "user") && isChromeSelector(sel)); }
const managerProvider = require("./manager-provider");
const dbService = require("./db-service");
const ollamaManager = require("./ollama-manager");
const contentHome = require("./content-home");
const foldersMod = require("./folders");
const outputManager = require("./output-manager");
const secretStore = require("./secret-store");
const akoweLegacy = require("./akowe-legacy"); // names from before the rename BookForge -> Akọwe (2026-10-25): old settings key, key file, env vars
const akoweBridgeMod = require("./akowe-bridge"); // Akọwe bridge (pure Node HTTP server, OFF by default) — docs/AKOWE_AUTOINJECTOR_BRIDGE.md
const { createServiceBridge } = require("./service-bridge");
const renderImage = require("./render-image");
const renderPdf = require("./render-pdf");
const interpreterProvider = require("./interpreter-provider");
const toolProvider = require("./tool-provider");
const voiceProvider = require("./voice-provider");
const voiceRead = require("./voice-read"); // 🎤 / 🔊 in the control panel: reply lists + read-aloud text clean-up
const voiceCatalog = require("./voice-catalog"); // 🔊 Better voices: recommended free piper voices + optional ✨ Kokoro
const { createVoiceDownloads } = require("./voice-downloads"); // ⬇ those voices, only when the user presses ⬇
const voicePython = require("./voice-python"); // which Python runs the voice engine (keeps a working one)
const imageProvider = require("./image-provider");
const videoProvider = require("./video-provider");
const setupManager = require("./setup-manager");
const gpuMonitor = require("./gpu-monitor");
const endpointDetect = require("./endpoint-detect");
const diagnostics = require("./diagnostics");
const logBundle = require("./log-bundle");
const logTags = require("./log-tags");
const terminalProvider = require("./terminal-provider");
const aiLockers = require("./ai-lockers");
const lockersSwitch = require("./lockers-switch"); // 📁 AI lockers on/off — HIDDEN (off) by default, ⚙ Advanced turns them back on
const alfredAppActions = require("./alfred-app-actions"); // so Alfred's lockers.* controls are hidden while the lockers are off
const featureTest = require("./feature-test");
const siteErrors = require("./site-errors"); // a site's own short error notice ("Sorry, something went wrong…") is never an Akọwe answer
const { replyLooksCut } = require("./smart-json"); // H26: an untagged JSON reply whose brackets are still open is not finished
const logExtract = require("./log-extract"); // P16: scoped Extract (this Akọwe book / a time range / everything) + redaction
const akoweLinkTest = require("./akowe-link-test"); // 🧪 Test Akọwe link (real round trips through the bridge's own HTTP API)
const selfRepairLib = require("./self-repair"); // P18: check-ins, failure classifier, automatic fixes, teach step (docs/AKOWE_IMPROVEMENT_PLAN.md Section 1)
// AI-001: the manager API key is persisted only as sealed ciphertext. seal
// replaces apiKey with apiKeyEnc for the state snapshot; open reverses it on
// restore and migrates any legacy plaintext key.
function sealManagerConfig(cfg) {
  const out = { ...(cfg || {}) };
  const enc = secretStore.seal(out.apiKey);
  delete out.apiKey;
  if (enc) out.apiKeyEnc = enc; else delete out.apiKeyEnc;
  return out;
}
function openManagerConfig(cfg) {
  const out = { ...(cfg || {}) };
  if (out.apiKeyEnc) { out.apiKey = secretStore.open(out.apiKeyEnc); delete out.apiKeyEnc; }
  else if (!("apiKey" in out)) out.apiKey = "";
  return out;
}
const { MANAGER_ACTIONS } = managerProvider;

const SITE_IDS = Object.keys(SITES);
const ROTATION_ORDER = ["chatgpt", "claude", "gemini"]; // fixed, per spec — not shuffled like the other modes
// Timing is env-overridable so the integration harness can run the exact same
// logic on a fast, internally-consistent clock (QA-001) — production defaults
// are unchanged.
const POLL_MS = Number(process.env.AUTOINJECTOR_POLL_MS) || 1500;
const STABLE_MS = Number(process.env.AUTOINJECTOR_STABLE_MS) || 1800;
// End-tag protocol (v2 completion signal). On the always-on baseline path a
// reply is COMPLETE the moment it carries a well-formed [FROM: X] closing tag —
// we no longer wait for the text to merely stop changing. STABLE_MS is kept ONLY
// for the 7 structured house-rules stage formats, which drive their own turn-
// taking and don't use the envelope. NOTAG_QUIET_MS is the missing-tag watchdog:
// if a baseline pane goes quiet this long WITHOUT a closing tag, the message is
// treated as lost and the messaging protocol is re-sent asking for a full resend.
// It's deliberately longer than STABLE_MS so a mid-reply pause never trips it.
const NOTAG_QUIET_MS = Number(process.env.AUTOINJECTOR_NOTAG_QUIET_MS) || 12000;
// H26: how long an untagged reply that looks cut off (open JSON brackets) may stay unchanged before it is taken anyway
const CUT_WAIT_MS = Number(process.env.AUTOINJECTOR_CUT_WAIT_MS) || NOTAG_QUIET_MS * 3;
const cutWarned = {}; // site -> the cut-looking text already logged (logged once)
// TR-17: a reply carrying its [FROM:] tag must also hold still this long before
// it's captured, so a page that re-draws the finished reply (Gemini) is read
// once, in its final form.
const CAPTURE_SETTLE_MS = Number(process.env.AUTOINJECTOR_CAPTURE_SETTLE_MS) || 1500;
// ...and a re-drawn copy that shows up later is recognised as the same reply
// (same text apart from spacing / citation chips) within this window.
const REPLY_REVISION_MS = Number(process.env.AUTOINJECTOR_REPLY_REVISION_MS) || 60000;
const MAX_NOTAG_REPROMPTS = Number(process.env.AUTOINJECTOR_MAX_NOTAG_REPROMPTS) || 2;
// The in-memory activity log (state.log). A time-range Extract ("Last 24 hours")
// can only include what is still in it: at 300 a 24-hour extract covered ~30
// minutes of a busy run. 5000 entries (a few MB at most) cover hours of Akọwe
// work; the oldest drop off first. The Activity window gets only the newest
// MAX_LOG_UI on (re)load, so a reload never draws thousands of lines.
const MAX_LOG = Math.max(300, Number(process.env.AUTOINJECTOR_MAX_LOG) || 5000);
const MAX_LOG_UI = 300;
const MAX_MANAGER_LOG = 300;
// oldest-first eviction, same idea as MAX_LOG for the debug log -- a long-running relay must not grow this without
// bound. PR #123: the older turns go to a rotating archive file (transcriptArchive) instead of being dropped, and
// Akọwe-owned replies are kept short (transcriptStore.trimOwnedText), so 2,000 turns stay a few MB.
const MAX_TRANSCRIPT = Math.max(100, Number(process.env.AUTOINJECTOR_MAX_TRANSCRIPT) || 2000);
const MAX_LEDGER = 1000; // oldest-first eviction, same idea as MAX_TRANSCRIPT
const DUPLICATE_WINDOW_MS = 5000; // a second identical (target, text) send within this window gets flagged duplicate:true in the ledger
const PANE_SYNC_MS = 700;
// The 7 structured formats that temporarily take over from the always-on
// Roundtable v2 [TO: X] tag routing (see pollSite()) — "roundtable" itself
// is no longer a House Rules mode you start/stop, it's just how the program
// behaves by default whenever none of these 7 are active.
const HOUSE_RULES = ["who-wants-to-speak", "debate", "free-for-all", "devil-angel", "chargeback", "brainstorm", "rotation", "blind-round"];
const STAGE_MODES = new Set(HOUSE_RULES);
const NEEDS_EXACTLY_THREE = new Set(["devil-angel", "chargeback", "rotation", "blind-round"]);
// px of CONTENT kept visible when a top-level window collapses: controls.html's
// #window-titlebar (38px + 1px border), which holds the expand button. The OS
// frame (native title bar + borders, DPI-dependent on Windows) is added at runtime.
const COLLAPSED_HEIGHT = 39;
const SAVE_DEBOUNCE_MS = Number(process.env.AUTOINJECTOR_SAVE_DEBOUNCE_MS) || 500;
// PR #123: the state file is written at most this often (in the background). Tests that shorten the debounce get the
// same short gap, so they don't wait seconds for the file.
const SAVE_MIN_GAP_MS = Number(process.env.AUTOINJECTOR_SAVE_MIN_GAP_MS) || (process.env.AUTOINJECTOR_SAVE_DEBOUNCE_MS ? SAVE_DEBOUNCE_MS : 4000);
const FILE_ATTACH_PROTOCOL_VERSION = "1.3";
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const TEXT_EXTS = new Set([".txt", ".md", ".csv", ".json"]);
const TEXT_PREVIEW_SIZE_CAP = 500 * 1024; // 500KB
const SEND_RETRY_ATTEMPTS = 3; // real-world evidence: a cold/still-settling pane's very first send often fails confirmation, then succeeds immediately on retry -- this catches that automatically instead of surfacing a false failure
const SEND_RETRY_BACKOFF_MS = Number(process.env.AUTOINJECTOR_RETRY_BACKOFF_MS) || 1500;
const SELFTEST_TIMEOUT_MS = Number(process.env.AUTOINJECTOR_SELFTEST_TIMEOUT_MS) || 45000;
const SELFTEST_POLL_MS = Number(process.env.AUTOINJECTOR_SELFTEST_POLL_MS) || 500;

// Rate-limit/usage-cap replies are short by nature ("You've reached your
// usage limit...") — gating on length before pattern-matching keeps this
// from false-positiving on a genuine, substantive reply that happens to
// discuss rate limits as a topic.
const RATE_LIMIT_PATTERNS = [
  /rate limit/i,
  /usage limit/i,
  /quota exceeded/i,
  /reached your (current |daily |hourly )?(usage |message )?limit/i,
  /too many requests/i,
  /please (wait|try again) (before|in|later)/i,
  /temporarily (unavailable|blocked)/i
];
function looksLikeRateLimit(text) {
  if (!text || text.length > 400) return false;
  return RATE_LIMIT_PATTERNS.some((re) => re.test(text));
}

// Shared by the connectivity self-test and the selector-picker's post-pick
// validation: both need to recognize "what we just read off the page is
// really just an echo of what we sent it" (e.g. a too-broad selector that
// reads the composer/user bubble instead of the assistant's actual reply)
// rather than a genuine response. Whitespace/case-normalized so trivial
// formatting differences don't defeat it, and matched both directions since
// either text can be a truncated/wrapped version of the other.
function looksLikeEcho(capturedText, recentlySentText) {
  if (!capturedText || !recentlySentText) return false;
  const norm = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();
  const a = norm(capturedText);
  const b = norm(recentlySentText);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function userDataDir() {
  try { return app.getPath("userData"); } catch { return __dirname; }
}
function stateFilePath() { return path.join(userDataDir(), "autoinjector-state.json"); }
// Manager task output goes somewhere the user will actually look for it
// (Documents), not buried in the app's internal userData folder alongside
// the state/debug-log files -- falls back to userDataDir() if Documents
// isn't available for some reason (matches userDataDir()'s own try/catch).
function projectsRootDir() {
  try { return path.join(app.getPath("documents"), "AutoInjector Projects"); } catch { return path.join(userDataDir(), "Projects"); }
}
function debugLogPath() { return path.join(userDataDir(), "autoinjector-debug.log"); }

let win = null;
let controlsView = null;
const siteViews = {};
const uiViews = []; // every renderer that should receive broadcasts

// Per top-level window: whether it's currently collapsed to just a titlebar,
// and (while collapsed) the full bounds to restore on expand.
const windowCollapse = {
  automation: { collapsed: false, savedBounds: null, savedMinSize: null, wasMaximized: false }
};
function resetWindowCollapse(which) {
  const entry = windowCollapse[which];
  if (entry) Object.assign(entry, { collapsed: false, savedBounds: null, savedMinSize: null, wasMaximized: false });
}

function targetWindow(which) {
  return which === "automation" ? win : null;
}

const state = {
  routing: {}, // site -> Set<target site id> to auto-forward new replies to
  captured: {}, // site -> { id, site, label, text, ts, pinned } | null — last stable reply seen
  pending: {}, // site -> { text, sinceTs, reprompted } — used to detect a stopped reply / a quiet pane with no end tag
  noTagReprompts: {}, // site -> count of consecutive "you forgot the [FROM:] tag, resend" nudges (reset when a valid tagged reply lands)
  noToReminders: {}, // site -> count of consecutive "you forgot the [TO:] tag" reminders (TR-22; reset by a reply that has one)
  busy: {}, // site -> bool — poll in flight, skip overlapping polls
  waiting: {}, // site -> bool — a message was just sent, waiting on a fresh reply (drives the idle/generating dot)
  generating: {}, // site -> bool — the pane is actively producing a reply (its Stop button is showing / Send disabled), from pollSite's read

  waitingSince: {}, // site -> timestamp | null — when waiting flipped true, so UIs can flag "hasn't replied in a while"
  lastSentTo: {}, // site -> exact final text last sent to it (for Regenerate)
  enabled: {}, // site -> bool — participant is "in play": counts for Auto/"All" AND shows its pane
  customRole: {}, // site -> user-assigned persona string ("", i.e. falsy, means general-purpose)
  transcript: [], // { id, site, label, text, ts, pinned, isVerdict?, isFinalPlan? } — every VISIBLE captured reply
  log: [], // { ts, kind, detail } — internal activity, for the troubleshooting panel
  ledger: [], // { id, ts, source, target, textPreview, status, error, duplicate } — one entry per sendTextTo() attempt; see recordLedgerEntry(). Program-owned transport record, independent of what any AI believes happened -- never trust an AI's own claim about whether a message arrived.
  meshActive: false, // whether global Auto is currently on
  lockers: { enabled: false }, // 📁 AI lockers: off (hidden) unless switched on in ⚙ Advanced — an older state file without it reads as off (lockers-switch.js)
  relayEnabled: true, // master switch for AUTOMATIC AI->AI forwarding (baseline [TO:] tag relay + mesh). "Stop AIs Talking" flips this off; the next user send / relay-mode start turns it back on. Direct user sends are never gated by it.
  nextTurnId: 1,
  nextMsgSeq: 1,
  stopShown: {}, // site -> the page's Stop button is showing (TR-28; set by pollSite) // program-kept running message number stamped on every outgoing send ([MSG #0001], 4-digit) so the AIs can tell which message they're answering

  nextLedgerId: 1,
  hr: null, // House Rules run state, see resetHouseRule()
  prompts: [], // { id, name, text: { chatgpt, claude, gemini } } — saved, reusable, one-click-send prompts. An empty text field for a site means "don't send to it."
  nextPromptId: 1,
  sequence: { active: false, steps: [], index: 0, generation: 0, dispatchGen: {} }, // Prompt Sequence run state, see startSequence()/handleSequenceCapture()
  selectorOverrides: {}, // site -> { input?, send?, assistant? } — user-picked CSS selectors (see selector:pick), tried before the built-in candidates in selectors.js
  learnedSelectors: {}, // site -> { input?|send?|assistant?|stop?|user?: { selector, how: alternative|page-search|teach, learnedAt, version } } — found by the self-repair (P18.3/4/7) and proved by a check-in; persisted (versioned)
  retiredSelectors: {}, // PR #120: site -> role -> { selector, source: pick|learned, retiredAt, kind, meta?, learned? } — a saved / learned selector that kept failing while the built-in way worked, forgotten by itself; kept so ↺ Undo can bring it back
  staleEvidence: {}, // 2026-11-09: site -> role -> { selector, starts, lastRun, at, okRun, worked, nothingOnly } — on how many app starts a saved reply selector was seen not to fit (found nothing / only part of a reply) while the built-in reader worked; at STALE_RETIRE_STARTS it is retired by itself
  pickMeta: {}, // P38: site -> { input?|send?|assistant?|user?: { savedAt, how: pick|number, rev, version } } — when each 🎯 / 🔢 SAVED selector (in selectorOverrides) was locked in; persisted (versioned)
  selfRepair: { intervalMin: 20, startup: true, carryOn: true }, // P18.1 check-ins: every N minutes while an AI is idle (0 = off), and once at start; carryOn: after a check-in / 🔢, ask a busy AI to carry on
  savedLogins: {}, // site -> [{ id, label, username, encryptedPassword }] — encryptedPassword is a safeStorage-encrypted (OS keychain) ciphertext, base64-encoded; the plaintext password is never stored, never sent to the renderer, never logged. See logins:save/logins:fill.
  nextLoginId: 1,
  managerConfig: {
    provider: "runpod-serverless", // runpod-serverless | runpod-pod | openai-compatible
    endpoint: "",
    apiKey: "",
    model: "",
    tier: 2,
    timeoutMs: 180000,
    podId: "", // only meaningful for provider "runpod-pod"
    approvalMode: false,
    maximumTurns: 20,
    costLimit: 5
  },
  sdManaged: { startWithApp: false, targetId: "", addonsDir: "" }, // 🎨 "Start Stable Diffusion with AutoInjector" (default off) + which package to start
  videoJudge: null, // 🎬🧑‍⚖️ video judge settings (video-judge.js cleanVideoSettings): preview rounds, Make N count, preview length, auto-judge trailer shots
  imageJudge: null, // 🧑‍⚖️ the AI judge's settings (image-judge.js cleanSettings): order, on/off per judge, pass mark, rounds, auto-judge book pictures
  sdQuality: { bookCheckpoint: "", bookRecipe: "" }, // 🎨 "Book pictures use: <checkpoint>" (Akọwe's pictures; "" = whatever is loaded) — sd-quality.js, PR #128
  openaiImage: { enabled: false, model: "gpt-image-1", quality: "medium", monthlyLimit: 30, forBooks: false, keyEnc: null, usage: { month: "", count: 0 } }, // 💳 OpenAI's paid image service (openai-image.js): the key is sealed (secret-store.js), never written plain
  chatImage: { freshChatPerSeries: false }, // 🎨 ChatGPT image engine: a new ChatGPT chat for each reference-view series (default: one chat, keeps the character)
  imageConfig: null, // Stable Diffusion settings mirror (imageProvider owns the live copy); persisted so the endpoint survives a restart
  videoConfig: null, // text-to-video settings mirror (videoProvider owns the live copy); persisted so the endpoint survives a restart
  videoStudio: null, // 🎬 Video engine settings (video-studio.js): backend auto/comfy-wan/endpoint, default model, ComfyUI address, time limit
  voiceConfig: null, // voice settings the USER saved (voiceProvider owns the live copy); persisted so they survive a restart. Only set on a user change or a restore, so a managed/env-started shim's address isn't written as if the user chose it
  setupStatus: {}, // last-known install state per setup-manager target id (true/false/null); refreshed by refreshSetupStatus()
  // Akọwe: enabled = the bridge (persisted; OFF by default, see startAkoweBridge()). startWithApp = AutoInjector
  // starts Akọwe's server itself (akowe-server.js, ON by default). autoConnect = pair Akọwe with the bridge by
  // itself when that server is up (ON by default; turning the bridge off by hand turns it off).
  akowe: { enabled: false, startWithApp: true, autoConnect: true },
  // PR #123: tell the user when a book run needs them (a Windows notification + the taskbar flashing; sound optional)
  attention: { notify: true, sound: true },
  // PR #123: a fresh chat in each AI pane for Akọwe after this many Akọwe requests / characters (0 = never by that)
  freshChat: { everyRequests: Number(process.env.AUTOINJECTOR_FRESH_CHAT_REQUESTS) >= 0 && process.env.AUTOINJECTOR_FRESH_CHAT_REQUESTS !== undefined ? Number(process.env.AUTOINJECTOR_FRESH_CHAT_REQUESTS) : 15, everyChars: Number(process.env.AUTOINJECTOR_FRESH_CHAT_CHARS) >= 0 && process.env.AUTOINJECTOR_FRESH_CHAT_CHARS !== undefined ? Number(process.env.AUTOINJECTOR_FRESH_CHAT_CHARS) : 300000, newBook: true },
  manager: null, // set by resetManagerTask() below — always idle on startup, a restart must never auto-resume a live task
  managerLog: [] // manager-only event stream (mirrors state.log's shape but filtered to source:"manager"), see logManagerEvent()
};
// PR #123: counts the Akọwe requests / characters in each pane's current chat and says when a fresh chat is due.
const freshChat = freshChatMod.createFreshChat({ everyRequests: state.freshChat.everyRequests, everyChars: state.freshChat.everyChars, newBook: state.freshChat.newBook, userQuietMs: Number(process.env.AUTOINJECTOR_FRESH_CHAT_USER_QUIET_MS) || undefined });
for (const site of SITE_IDS) {
  state.routing[site] = new Set();
  state.captured[site] = null;
  state.pending[site] = { text: "", sinceTs: Date.now(), reprompted: false };
  state.noTagReprompts[site] = 0;
  state.busy[site] = false;
  state.waiting[site] = false;
  state.waitingSince[site] = null;
  state.lastSentTo[site] = null;
  state.enabled[site] = true;
  state.customRole[site] = "";
  state.selectorOverrides[site] = {};
  state.learnedSelectors[site] = {};
  state.pickMeta[site] = {};
  state.retiredSelectors[site] = {};
  state.staleEvidence[site] = {};
}

// Built-in starter prompt: a one-click sanity check that the whole
// automation pipeline (typing, sending, reading replies, routing) actually
// works, without needing to run a full House Rules session first.
function defaultTestPrompt() {
  const text = {};
  for (const site of SITE_IDS) {
    text[site] = `This is a diagnostic test of the AutoInjector automation system, not a real task. Please: (1) reply here to confirm this message reached you, (2) briefly confirm what you understand your role to be right now, and (3) if messages from ${otherLabels(SITE_IDS, site)} show up afterward, say so — that confirms routing between the three of us is actually working end-to-end. Message format: BEGIN your reply with [TO: USER] and END it with [FROM: ${site.toUpperCase()}] — that closing tag is how this app knows your message is finished; without it the message is discarded and you'll be asked to resend. Keep your reply short.`;
  }
  return { id: 1, name: "System Test", text };
}

// Second built-in: a reference explainer, not a diagnostic — tells each AI
// how message routing on this app actually works ([TO: X] tags). This exact
// text is auto-sent to every site once on every app startup (see
// sendStartupRoutingPromptOnce()) and stays here in the Prompt Library so it
// can be resent manually any time, e.g. if one of them seems to have
// forgotten how the tagging works mid-conversation.
// The locker part of the orientation: how each AI uses its own private folder
// through [TO: TERMINAL]. Shared by the Prompt Library's routing prompt and the
// Butler intro so both teach the same thing.
function lockerGuide(site) {
  const me = String(site || "").toLowerCase();
  const others = SITE_IDS.filter((s) => s !== me).join(" / ");
  return "\n\nYOUR LOCKER (your own private folder on this PC):\n" +
    "• Address it with [TO: TERMINAL] and put commands in a ``` code block, one per line. Everything runs inside YOUR folder only — anything outside it is refused.\n" +
    "• File commands: dir, type, copy, move, ren, del, md, rd, echo, find, findstr, sort, tree, fc, cd (pipes and > work inside your folder).\n" +
    "• write <file> — the rest of that code block becomes the file. append <file> — adds the rest of the block to the end.\n" +
    "• give <file> — the app puts the file into this chat (text is pasted; pictures/PDFs/other files are uploaded so you can see them).\n" +
    `• send <file> to <ai> — copies it into that AI's inbox (${others}). Files others send you land in inbox\\from-<ai>\\.\n` +
    "• share with <ai> — lets that AI LOOK at your locker (read and copy out, never change) for its next terminal request only. When someone shares with you, their files are at ..\\<ai>\\.\n" +
    "• Running a script (python x.py / node x.js) waits for the user's approval. help lists everything.\n" +
    "Results come back to you as a [FROM: TERMINAL] message.";
}

// The lockers are hidden (off) by default: then the explainer doesn't mention
// [TO: TERMINAL] or the locker commands at all (lockersSwitch.stripLockerTeaching).
function lockersOn() { return lockersSwitch.effective(state.lockers && state.lockers.enabled, process.env); }
function defaultRoutingExplainerPrompt(withLockers = lockersOn()) {
  const text = {};
  for (const site of SITE_IDS) {
    text[site] = `Quick reference, not a task — no need to reply unless you want to. This app relays messages between the three of us (ChatGPT, Claude, Gemini); we're not talking to each other directly, everything is routed on this end. Wrap EVERY message in a two-tag envelope. START with a tag on its own line — [TO: CHATGPT], [TO: CLAUDE], [TO: GEMINI], [TO: ALL], [TO: USER], [TO: TERMINAL], or [TO: NONE] — to control who sees it next: a specific one of us, everyone, just the human running this, your own private folder ("locker") on the human's PC, through a command prompt that only works inside it (put commands in a \`\`\` code block — dir, type, copy, del, md, plus write/append/give/send; send \`help\` for the list; results come back as a [FROM: TERMINAL] message; \`send <file> to <ai>\` passes a file to another of us), or nobody if you have nothing to add. END with your own closing tag in the same bracket form: [FROM: ${site.toUpperCase()}]. The [FROM: ...] tag is how this end knows your message is finished — until it's there, nothing you wrote is delivered; if you stop without it the message is discarded and you'll be asked to resend the whole thing. Put nothing after the closing tag. The one exception: if you have nothing to add, just reply NONE (or [TO: NONE]) — that's a complete message on its own, it needs no [FROM:] tag, and it's dropped silently. This applies all the time, not just for a specific "mode." Also: the app stamps every message it hands you with a running number at the very top, like [MSG #0007] — you don't generate these, but you can refer to that number to say which message you're answering so nobody falls out of sync.` + lockerGuide(site);
    if (!withLockers) text[site] = lockersSwitch.stripLockerTeaching(text[site]);
  }
  return { id: 2, name: "System Prompt (How Routing Works)", text };
}
state.prompts = [defaultTestPrompt(), defaultRoutingExplainerPrompt()];
state.nextPromptId = 3;
// The built-in routing prompt (id 2) as saved: if it is still an untouched
// built-in (same name, and an older build's text without TERMINAL, or the exact
// lockers-on / lockers-off text), swap in the text for the switch as it is now.
// A prompt the user edited themselves is left alone (protocolGuideFor still
// leaves its terminal lines out while the lockers are off).
function refreshBuiltinRoutingPrompt() {
  try {
    const fresh = defaultRoutingExplainerPrompt();
    const old = (state.prompts || []).find((p) => p && p.id === 2);
    if (!old || old.name !== fresh.name) return false;
    const now = JSON.stringify(old.text || "");
    if (now === JSON.stringify(fresh.text)) return false;
    const builtIn = !now.includes("TERMINAL") || now === JSON.stringify(defaultRoutingExplainerPrompt(true).text) || now === JSON.stringify(defaultRoutingExplainerPrompt(false).text);
    if (!builtIn) return false;
    old.text = fresh.text;
    logEvent("prompt-builtin-refreshed", { id: 2, lockers: lockersOn() });
    return true;
  } catch (_) { return false; }
}

function resetHouseRule(mode, topic, rounds) {
  state.hr = {
    mode: mode || null,
    active: false,
    topic: topic || "",
    rounds: Number(rounds) || 0, // 0 = unlimited, runs until Stop
    roundNum: 0,
    order: [], // Debate speaking order / Rotation's fixed order
    turnIndex: 0, // Debate's whose-turn-is-next index
    lastSpeakerIndex: -1, // Rotation's "who most recently produced a visible reply"
    roles: {}, // site -> structural role name (middle/devil/angel/debater1/debater2/referee/synthesizer), once assigned
    rolesIntroduced: {}, // site -> bool, whether the role explanation has been sent once
    buffer: {}, // Devil & Angel fan-in buffer while waiting on both replies
    phase: null,
    optinPending: new Set(),
    optinYes: [],
    realPending: new Set(),
    realReplies: {},
    ignoreCaptureFrom: new Map(), // site -> count of pending informational sends whose ack should be swallowed (visible in the log, not the transcript)
    silentAckFrom: new Map(), // site -> count of pending "UPDATE" sends whose "UPDATED" ack should be swallowed entirely
    pausedRouting: null, // stashed routing snapshot while paused, restored on resume
    pauseReason: null // null = manual pause/never paused; "rate-limit" = auto-paused after detecting a usage-cap reply
  };
}
resetHouseRule(null, "", 0);

// The manager/orchestrator's task state — see manager-provider.js's header
// comment for why this is allowed to call out to a real API (a RunPod/
// Ollama/LM Studio-hosted model acting as supervisor) while ChatGPT/Claude/
// Gemini delegation still goes exclusively through sendTextTo()/pollSite().
// Always reset to idle on startup, same reasoning as House Rules: a restart
// must never silently resume a live task or auto-send anything.
function resetManagerTask() {
  state.manager = {
    taskId: null,
    userRequest: "",
    handlingMode: "auto", // auto | self | delegate — WHO does the task (call-sign/toggle resolves it)
    deliverableSpecification: {},
    plan: [],
    activeAssignments: [], // { target, task, sentTs }
    completedAssignments: [], // { target, task, response, ts }
    latestResponses: { chatgpt: null, claude: null, gemini: null },
    allResponses: [], // { id, target, text, ts } — every response ever captured for this task, never overwritten
    codeRuns: [], // { id, task, ok, message, error, ts } — RUN_CODE results (Open Interpreter), so the manager can build on them
    toolCalls: [], // { id, tool, ok, message, error, ts } — USE_TOOL results (tool registry / future MCP), so the manager can build on them
    memories: [], // { id, type, title, ts } — RECALL results + auto-seeded relevant facts from the shared memory store
    images: [], // { id, prompt, path, ok, error, ts } — GENERATE_IMAGE results (Stable Diffusion), saved + recorded as project images
    setups: [], // { id, target, ok, message, error, ts } — SETUP results (setup-manager self-install), so the manager knows what it installed
    capabilities: {}, // capability-awareness table: "<target>:<action>" -> { ok, fail, lastTs } learned from executor outcomes
    conflicts: [],
    missingRequirements: [],
    previousManagerActions: [], // the last N validated decisions, for the model's own context
    pendingModels: [], // targets an active DELEGATE/WAIT is still waiting on
    currentTier: state.managerConfig.tier,
    turnNumber: 0,
    maximumTurns: state.managerConfig.maximumTurns,
    costUsed: 0,
    costLimit: state.managerConfig.costLimit,
    status: "idle", // idle|classifying|planning|delegating|waiting|reviewing|comparing|validating|assembling|saving|paused|finished|error
    projectDir: null,
    startedTs: null,
    finishedTs: null,
    noProgressStreak: 0, // consecutive turns without any state change, used by detectNoProgress()
    formatFailStreak: 0, // consecutive INVALID_JSON/UNKNOWN_ACTION provider replies — a "your model can't emit commands" signal
    thinkingStreak: 0, // consecutive "thinking" (PLAN/WAIT/CLASSIFY/…) turns with no real progress, used by detectManagerStall()
    pendingApproval: null, // a validated decision awaiting manager:approve/manager:reject, when approval mode is on (or the manager itself chose REQUEST_APPROVAL)
    guard: managerProvider.createTaskGuard(), // loop guards: same failure twice, repeated invalid steps, no progress, adjudication count
    adjudicationPending: null, // the pane a tier-4 adjudication is waiting on (its reply is checked for a DECLINE verdict)
    adjudication: null, // { verdict, reason } of the last non-decline tier-4 ruling, shown to the model
    endReason: null, // why the task ended (e.g. DECLINED, ACTION_KEEPS_FAILING, STUCK)
    endMessage: null // the plain one-line status shown to the user
  };
}
resetManagerTask();

// A decision's action alone being in MANAGER_ACTIONS (already guaranteed by
// manager-provider.js's own contract) isn't enough on its own -- this is the
// second, independent layer of validation the spec calls for: per-action
// shape checks, a hard target allowlist (only chatgpt/claude/gemini, ever),
// safe relative paths for anything that touches disk, and a scan for
// obviously dangerous content (code injection attempts, credential leakage)
// in any field the manager controls. Nothing here ever gets eval'd or
// executed -- assignment "task" text just becomes a sendTextTo() prompt like
// any other -- but rejecting it outright at the door is cheap insurance and
// exactly what section 6 of the spec asks for.
const DANGEROUS_CONTENT_PATTERNS = [
  /\brequire\s*\(/, /\beval\s*\(/, /\bnew\s+Function\s*\(/, /<script[\s>]/i,
  /\bprocess\s*\./, /\bchild_process\b/, /\b(document|window)\s*\.\s*(cookie|localStorage|sessionStorage)\b/i
];
const MANAGER_CONTENT_CAP = 2 * 1024 * 1024; // 2MB — generous for real document content, still bounded

function scanForDangerousContent(value, path, violations) {
  if (typeof value === "string") {
    if (value.length > MANAGER_CONTENT_CAP) violations.push(`${path}: exceeds ${MANAGER_CONTENT_CAP} char cap`);
    if (state.managerConfig.apiKey && value.includes(state.managerConfig.apiKey)) violations.push(`${path}: contains what looks like the configured API key`);
    for (const re of DANGEROUS_CONTENT_PATTERNS) {
      if (re.test(value)) { violations.push(`${path}: matches a disallowed pattern (${re})`); break; }
    }
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => scanForDangerousContent(v, `${path}[${i}]`, violations));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) scanForDangerousContent(v, `${path}.${k}`, violations);
  }
}

// No ".." segments, no absolute paths, no drive letters, no null bytes --
// every manager-proposed filename must resolve strictly inside that task's
// own project directory. Deliberately conservative: reject anything that
// isn't obviously a plain relative path rather than trying to enumerate
// every way path traversal can be spelled.
function isSafeRelativePath(p) {
  if (typeof p !== "string" || !p || p.length > 500) return false;
  if (p.includes("\0")) return false;
  if (path.isAbsolute(p)) return false;
  const normalized = path.normalize(p);
  if (normalized.split(path.sep).includes("..")) return false;
  if (/^[a-zA-Z]:/.test(p)) return false; // Windows drive letter
  return true;
}

// Weak local models often get DELEGATE *almost* right — they smuggle a single
// {target, task} into a `task` string, put the target/task at the top level, or
// hand `assignments` back as a JSON string instead of an array. Rather than
// bounce those and stall, coerce the common near-misses into the real
// assignments array; the per-assignment allowlist check below still guards it.
function coerceAssignments(decision) {
  if (Array.isArray(decision.assignments) && decision.assignments.length) return decision;
  const tryParse = (v) => { try { return JSON.parse(v); } catch (_) { return null; } };
  // `assignments` given as a JSON string.
  if (typeof decision.assignments === "string") {
    const a = tryParse(decision.assignments.trim());
    if (Array.isArray(a)) decision.assignments = a;
    else if (a && a.target) decision.assignments = [a];
  }
  // A single {target, task} object hidden inside the `task` field.
  if ((!Array.isArray(decision.assignments) || !decision.assignments.length) && typeof decision.task === "string" && decision.task.trim().startsWith("{")) {
    const o = tryParse(decision.task.trim());
    if (o && o.target && o.task != null) decision.assignments = [{ target: o.target, task: String(o.task) }];
  }
  // Top-level target + task (no wrapper at all).
  if ((!Array.isArray(decision.assignments) || !decision.assignments.length) && decision.target && typeof decision.task === "string" && decision.task.trim() && !decision.task.trim().startsWith("{")) {
    decision.assignments = [{ target: decision.target, task: decision.task }];
  }
  // The "Butler" loop: {"action":"SEND","prompt"/"task":"…"} with no target and
  // no assignments. Repair it only when the target is obvious — named in a
  // target/to field, or exactly one pane is enabled. Otherwise it stays invalid
  // and the loop hands the model the exact JSON shape it needs.
  if (!Array.isArray(decision.assignments) || !decision.assignments.length) {
    const text = [decision.task, decision.prompt, decision.message].find((v) => typeof v === "string" && v.trim() && !v.trim().startsWith("{"));
    if (text) {
      const named = [decision.target, decision.to, decision.site].map((v) => String(v || "").toLowerCase().trim()).find((v) => SITES[v]);
      let target = named || null;
      if (!target) {
        try { const on = SITE_IDS.filter((id) => state.enabled && state.enabled[id]); if (on.length === 1) target = on[0]; } catch (_) { target = null; }
      }
      if (target) { decision.assignments = [{ target, task: text }]; decision.repaired = true; }
    }
  }
  return decision;
}

function validateManagerAction(decision) {
  if (!decision || typeof decision !== "object" || Array.isArray(decision)) return { ok: false, error: "MALFORMED" };
  if (typeof decision.action !== "string" || !MANAGER_ACTIONS.includes(decision.action)) return { ok: false, error: "UNKNOWN_ACTION" };

  const violations = [];
  // A USE_TOOL's args are the tool's own inputs — a command, a URL, or authored
  // code for create-tool. Those are legitimately arbitrary and every risk-"ask"
  // tool is held for the user's explicit approval before it runs, so the
  // code-injection scan (which exists to stop hidden code in delegated task
  // text) would only ever produce false positives here. Scan everything else.
  const scanTarget = decision.action === "USE_TOOL" ? { ...decision, args: undefined } : decision;
  scanForDangerousContent(scanTarget, "decision", violations);

  const NEEDS_ASSIGNMENTS = new Set(["DELEGATE", "SEND", "FORWARD", "COMPARE", "CRITIQUE", "VERIFY"]);
  if (NEEDS_ASSIGNMENTS.has(decision.action)) {
    coerceAssignments(decision); // rescue the near-valid shapes weak local models emit
    if (!Array.isArray(decision.assignments) || !decision.assignments.length) {
      return { ok: false, error: "MISSING_ASSIGNMENTS" };
    }
    for (const a of decision.assignments) {
      if (!a || typeof a !== "object" || !SITES[a.target] || typeof a.task !== "string" || !a.task.trim()) {
        return { ok: false, error: "BAD_ASSIGNMENT", detail: a };
      }
    }
  }

  if (decision.action === "SAVE" || decision.action === "EXPORT") {
    if (!isSafeRelativePath(decision.filename)) return { ok: false, error: "UNSAFE_PATH" };
    if (typeof decision.content !== "string") return { ok: false, error: "MISSING_CONTENT" };
  }

  if (decision.action === "ESCALATE") {
    const tier = Number(decision.toTier);
    if (!Number.isInteger(tier) || tier < 1 || tier > 4) return { ok: false, error: "BAD_TIER" };
  }

  if (decision.action === "RUN_CODE") {
    if (typeof decision.task !== "string" || !decision.task.trim()) return { ok: false, error: "MISSING_TASK" };
  }

  if (decision.action === "USE_TOOL") {
    if (typeof decision.tool !== "string" || !decision.tool.trim()) return { ok: false, error: "MISSING_TOOL" };
    if (!toolProvider.has(decision.tool)) return { ok: false, error: "UNKNOWN_TOOL", detail: decision.tool };
    if (decision.args != null && (typeof decision.args !== "object" || Array.isArray(decision.args))) return { ok: false, error: "BAD_ARGS" };
  }

  if (decision.action === "REMEMBER") {
    const fact = decision.fact != null ? decision.fact : decision.value;
    if (typeof fact !== "string" || !fact.trim()) return { ok: false, error: "MISSING_FACT" };
  }

  if (decision.action === "RECALL") {
    if (typeof decision.query !== "string" || !decision.query.trim()) return { ok: false, error: "MISSING_QUERY" };
  }

  if (decision.action === "GENERATE_IMAGE") {
    if (typeof decision.prompt !== "string" || !decision.prompt.trim()) return { ok: false, error: "MISSING_PROMPT" };
  }

  if (decision.action === "SETUP") {
    if (typeof decision.target !== "string" || !setupManager.has(decision.target)) return { ok: false, error: "UNKNOWN_TARGET", detail: decision.target };
    if (decision.model != null && !/^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,80}$/.test(String(decision.model))) return { ok: false, error: "BAD_MODEL" };
  }

  if (violations.length) return { ok: false, error: "DANGEROUS_CONTENT", violations };
  return { ok: true, decision };
}

// --- On-disk debug log: a rolling file so a real crash still leaves
// something to troubleshoot from, since the in-memory state.log ring buffer
// (MAX_LOG entries) is lost the moment the process dies. Best-effort only —
// any failure here (permissions, disk full) must never crash the app.
// 🧾 Rotating files, not a line cap: the old cap trimmed by a per-start counter, so the file grew across starts and
// then dropped the start of a long run. Now each file holds up to DEBUG_LOG_MAX_BYTES and the older ones are kept as
// autoinjector-debug.1.log … .N.log (newest first), so a whole multi-day book run stays readable.
const DEBUG_LOG_MAX_BYTES = 8 * 1024 * 1024;
const DEBUG_LOG_KEEP = 4;
let debugLogAppends = 0;
function debugLogOldPath(n) { return path.join(userDataDir(), `autoinjector-debug.${n}.log`); }
function rotateDebugLog() {
  try {
    const st = fs.statSync(debugLogPath());
    if (st.size < DEBUG_LOG_MAX_BYTES) return false;
    try { fs.unlinkSync(debugLogOldPath(DEBUG_LOG_KEEP)); } catch {}
    for (let n = DEBUG_LOG_KEEP - 1; n >= 1; n--) { try { fs.renameSync(debugLogOldPath(n), debugLogOldPath(n + 1)); } catch {} }
    fs.renameSync(debugLogPath(), debugLogOldPath(1));
    return true;
  } catch { return false; }
}
function appendDebugLog(entry) {
  try {
    if (debugLogAppends++ % 200 === 0) rotateDebugLog(); // a size check every 200 lines (and at the first one)
    fs.appendFileSync(debugLogPath(), JSON.stringify(entry) + "\n");
  } catch {}
}
/** Every debug log file, oldest first (the rotated ones, then the current one). */
function debugLogFiles() {
  const out = [];
  for (let n = DEBUG_LOG_KEEP; n >= 1; n--) { try { if (fs.existsSync(debugLogOldPath(n))) out.push(debugLogOldPath(n)); } catch {} }
  out.push(debugLogPath());
  return out;
}

// The only place a turn is ever added to the visible transcript -- keeps it
// bounded the same way the debug log already is, oldest-first eviction, so
// a long-running relay session can't grow this (and the state file it gets
// persisted into) without limit.
let _transcriptArchive = null;
function transcriptArchive() {
  if (!_transcriptArchive) _transcriptArchive = transcriptStore.createArchive({ file: path.join(userDataDir(), "autoinjector-transcript-archive.jsonl"), onError: () => {} });
  return _transcriptArchive;
}
function pushTranscriptTurn(turn) {
  state.transcript.push(turn);
  transcriptStore.capTurns(state.transcript, MAX_TRANSCRIPT, transcriptArchive()); // the oldest go to the archive file
}

function logEvent(kind, detail) {
  // Every event carries its tag (one of the 13) so the unified log window can
  // group + show/hide by category. Tagging at the source = nothing untagged.
  // It also carries a severity level ("error"/"warning"/"info") so the log's
  // "⚠ Errors only" toggle has a real signal to filter on: an explicit
  // severity in the detail wins (manager events pass their own through), else
  // it's inferred from the kind so plain logEvent("…-error") lines still count.
  const sev = detail && typeof detail === "object" ? detail.severity : null;
  const level = (sev === "error" || sev === "warn" || sev === "warning")
    ? (sev === "warn" ? "warning" : sev)
    : (/(?:error|fail|exceeded|timeout|giveup|reject|stalled|unreachable)/i.test(kind) ? "error" : "info");
  const entry = { ts: Date.now(), kind, detail, tag: logTags.tagFor(kind), level };
  state.log.push(entry);
  if (state.log.length > MAX_LOG) state.log.shift();
  broadcast("log", entry);
  appendDebugLog(entry);
}
// A promise nobody caught (a helper that threw after its caller moved on) used to vanish into stderr, where nobody
// sees it: it goes into the activity/debug log instead, so 📋 Extract carries it. Logging only — nothing else changes.
process.on("unhandledRejection", (reason) => {
  try { logEvent("main-unhandled-rejection", { error: String((reason && (reason.stack || reason.message)) || reason).slice(0, 1500), severity: "error" }); } catch (_) {}
});

// The message delivery ledger: the program's own record of what was
// actually sent where, independent of what any AI's own reasoning
// concludes about it. Recorded from ONE place -- inside sendTextTo() itself
// -- so every send path in the app (compose, forward, roundtable relay,
// House Rules dispatch, Prompt Sequence, manager delegation) is covered
// automatically, with no per-call-site bookkeeping to keep in sync.
// "status" reflects only what browser automation can actually observe (the
// send-script's own confirmation that the input cleared) -- it is NOT proof
// the target model read or processed the message, only that our side of
// the send genuinely went out. duplicate:true means the same (target, text)
// pair was already sent within DUPLICATE_WINDOW_MS -- surfaced for
// visibility, never auto-suppressed, since a legitimate retry can look
// identical to an accidental double-send.
function recordLedgerEntry({ source, target, text, ok, error, attempts, seq }) {
  const recentDuplicate = state.ledger.some(
    (e) => e.target === target && e.textPreview === text.slice(0, 200) && Date.now() - e.ts < DUPLICATE_WINDOW_MS
  );
  const entry = {
    id: `MSG-${state.nextLedgerId++}`,
    ts: Date.now(),
    source: source || null,
    target,
    seq: seq || null, // the [MSG #NNNN] number stamped on the actual send (kept out of textPreview)
    textPreview: text.slice(0, 200),
    status: ok ? "delivered" : "failed",
    error: ok ? null : error || "unknown",
    attempts: attempts || 1, // >1 means it self-recovered after a retry, not a clean first try
    duplicate: recentDuplicate
  };
  state.ledger.push(entry);
  if (state.ledger.length > MAX_LEDGER) state.ledger.splice(0, state.ledger.length - MAX_LEDGER);
  broadcast("ledger-entry", entry);
  return entry;
}

// The shared normalized event system (spec section 14): one event, up to
// two views. Manager-specific detail (tier, provider, model, action,
// target) always goes to the dedicated Manager Activity Log; the same
// event optionally also gets folded into the existing global Activity Log
// (as a "manager-<category>" kind, through the ordinary logEvent() path
// above) so the global log stays a complete application-wide record without
// a second, parallel log-writing implementation.
let managerEventSeq = 1;
function logManagerEvent({ category, severity, action, target, summary, details, visibleInManagerLog = true, visibleInGlobalLog = true }) {
  let safeDetails = details || {};
  try {
    safeDetails = JSON.parse(managerProvider.redactSecrets(JSON.stringify(safeDetails), state.managerConfig));
  } catch { /* best effort -- never let a logging call itself throw */ }

  const entry = {
    eventId: `mgr-${managerEventSeq++}`,
    ts: Date.now(),
    taskId: state.manager.taskId,
    source: "manager",
    category: category || "general",
    severity: severity || "info",
    tier: state.manager.currentTier,
    provider: state.managerConfig.provider,
    model: state.managerConfig.model,
    action: action || null,
    target: target || null,
    summary: summary || "",
    details: safeDetails
  };

  if (visibleInManagerLog) {
    state.managerLog.push(entry);
    if (state.managerLog.length > MAX_MANAGER_LOG) state.managerLog.shift();
    broadcast("manager-log", entry);
  }
  if (visibleInGlobalLog) {
    logEvent(`manager-${entry.category}`, { summary: entry.summary, taskId: entry.taskId, ...safeDetails, severity: entry.severity });
  } else if (visibleInManagerLog) {
    appendDebugLog(entry); // still worth a debug-log trace even when it's not going in the global Activity Log
  }
  return entry;
}

// --- Persistence: transcript, custom roles, and (if a House Rule run was in
// progress) enough of its state to show the user where things left off. On
// load, any restored run comes back PAUSED, never active — restarting the
// app must never auto-send anything. Panes also always reload to their site's
// home URL on startup (see createWindow()), so there's no stale "already
// captured" reply sitting on screen to accidentally re-trigger the state
// machine with — resume only reacts once a genuinely new reply appears.
// PR #123: written in the background (async temp file + rename), at most every SAVE_MIN_GAP_MS, never on the hot
// path of a captured reply; flushed once more on quit (flushStateNow).
function buildStateSnapshotText() {
      const hr = state.hr;
      const snapshot = {
        schemaVersion: 1,
        savedAt: Date.now(),
        transcript: state.transcript,
        customRole: state.customRole,
        prompts: state.prompts,
        selectorOverrides: state.selectorOverrides,
        pickMeta: { version: PICK_VERSION, sites: state.pickMeta }, // P38: when each saved pick was locked in (no page text)
        retiredSelectors: state.retiredSelectors, // PR #120: out-of-date saved selectors that were forgotten (for ↺ Undo)
        staleEvidence: state.staleEvidence, // 2026-11-09: on how many starts a saved selector did not fit (CSS + counts only)
        learnedSelectors: { version: selfRepairLib.LEARNED_VERSION, sites: state.learnedSelectors }, // P18: selectors the self-repair learned (CSS only — never page text)
        selfRepair: { intervalMin: state.selfRepair.intervalMin, startup: state.selfRepair.startup !== false, carryOn: state.selfRepair.carryOn !== false },
        nextMsgSeq: state.nextMsgSeq, // TR-29: [MSG #] numbers carry on after a restart (the AIs remember the old ones)
        savedLogins: state.savedLogins, // safe to persist as-is -- every password in here is already safeStorage ciphertext, not plaintext
        managerConfig: sealManagerConfig(state.managerConfig), // AI-001: the API key is sealed (apiKeyEnc), never written plaintext
        sdManaged: state.sdManaged,
        chatImage: state.chatImage,
        openaiImage: state.openaiImage, // the key only as keyEnc (sealed)
        sdQuality: state.sdQuality,
        imageJudge: state.imageJudge,
        videoJudge: state.videoJudge,
        imageConfig: state.imageConfig || imageProvider.getSettings(), // Stable Diffusion endpoint/size — no secret, stored as-is
        videoConfig: state.videoConfig || videoProvider.getSettings(), // text-to-video endpoint/size — no secret, stored as-is
        videoStudio: state.videoStudio || null, // 🎬 Video engine settings — no secret
        voiceConfig: state.voiceConfig || null, // voice address/on-off/speaker voices/devices — no secret (the voice shim has no key), stored as-is
        akowe: { enabled: !!state.akowe.enabled, startWithApp: state.akowe.startWithApp !== false, autoConnect: state.akowe.autoConnect !== false }, // the bridge token itself lives in its own 0600 file, never here
        attention: { notify: state.attention.notify !== false, sound: state.attention.sound !== false },
        // books: which book (ids only) each pane's last Akọwe request was for, so a restart knows a new book from a resume
        freshChat: { everyRequests: state.freshChat.everyRequests, everyChars: state.freshChat.everyChars, newBook: state.freshChat.newBook !== false, books: (() => { try { return freshChat.books(); } catch (_) { return {}; } })() },
        lockers: lockersSwitch.toSnapshot(state.lockers.enabled), // 📁 AI lockers switch (off = hidden)
        hr: hr && hr.mode ? {
          mode: hr.mode,
          topic: hr.topic,
          rounds: hr.rounds,
          roundNum: hr.roundNum,
          order: hr.order,
          phase: hr.phase,
          lastSpeakerIndex: hr.lastSpeakerIndex,
          roles: hr.roles
        } : null
      };
      return JSON.stringify(snapshot);
}
// Atomic write: a crash/power-loss mid-write to the real path can leave a truncated, unparseable file behind --
// writing to a sibling temp file first and rename()-ing it over the real path means the real path only ever points
// at a complete write (rename is atomic on the same filesystem, which a sibling file in the same dir always is).
let _stateWriter = null;
function stateWriter() {
  if (!_stateWriter) _stateWriter = transcriptStore.createStateWriter({ file: stateFilePath(), serialize: buildStateSnapshotText, delayMs: SAVE_DEBOUNCE_MS, minGapMs: SAVE_MIN_GAP_MS, onError: (e) => logEvent("persist-error", { error: String(e) }) });
  return _stateWriter;
}
function saveStateDebounced() { try { stateWriter().schedule(); } catch (e) { logEvent("persist-error", { error: String(e) }); } }
function flushStateNow() { try { if (_stateWriter && _stateWriter.stats().dirty) _stateWriter.flushSync(); } catch (_) {} }

function loadPersistedState() {
  let raw;
  try {
    raw = fs.readFileSync(stateFilePath(), "utf8");
  } catch {
    return; // nothing saved yet — first run, or file was removed
  }
  let snap;
  try {
    snap = JSON.parse(raw);
  } catch (e) {
    logEvent("persist-error", { error: `corrupt state file: ${String(e)}` });
    return;
  }
  if (Array.isArray(snap.transcript)) {
    state.transcript = snap.transcript.length > MAX_TRANSCRIPT ? snap.transcript.slice(snap.transcript.length - MAX_TRANSCRIPT) : snap.transcript;
    state.nextTurnId = snap.transcript.reduce((m, t) => Math.max(m, (t.id || 0) + 1), 1);
  }
  // TR-29: carry the [MSG #] counter on, so after a restart the AIs don't see
  // #0001 again while they still remember #0011 from before.
  if (Number.isInteger(snap.nextMsgSeq) && snap.nextMsgSeq > state.nextMsgSeq) state.nextMsgSeq = Math.min(snap.nextMsgSeq, 9999999);
  if (snap.customRole) {
    for (const site of SITE_IDS) if (typeof snap.customRole[site] === "string") state.customRole[site] = snap.customRole[site];
  }
  // 📁 AI lockers switch. A file from an older build has no "lockers" key → off (the user chose to hide them).
  state.lockers.enabled = lockersSwitch.fromSnapshot(snap);
  if (Array.isArray(snap.prompts)) {
    state.prompts = snap.prompts;
    refreshBuiltinRoutingPrompt();
    state.nextPromptId = snap.prompts.reduce((m, p) => Math.max(m, (p.id || 0) + 1), 1);
  }
  if (snap.selectorOverrides) {
    for (const site of SITE_IDS) {
      if (snap.selectorOverrides[site]) {
        state.selectorOverrides[site] = { ...snap.selectorOverrides[site] };
        // TR-24: a saved selector that is only a tag name ("span", "p") matches
        // hundreds of things and made replies unreadable — drop it.
        for (const [role, sel] of Object.entries(state.selectorOverrides[site])) {
          if (isBareTagSelector(sel)) { delete state.selectorOverrides[site][role]; logEvent("selector-override-dropped", { site, role, selector: sel, reason: "too generic (a bare tag name)", severity: "warn" }); }
          else if (badRoleSelector(role, sel)) { delete state.selectorOverrides[site][role]; logEvent("selector-override-dropped", { site, role, selector: sel, reason: "it points at the sidebar / page chrome, never a message", severity: "warn" }); }
        }
      }
    }
  }
  if (snap.learnedSelectors) {
    try { state.learnedSelectors = selfRepairLib.sanitizeLearned(snap.learnedSelectors, SITE_IDS, isBareTagSelector); } catch (_) {}
  }
  if (snap.retiredSelectors && typeof snap.retiredSelectors === "object") {
    for (const site of SITE_IDS) {
      const m = snap.retiredSelectors[site]; if (!m || typeof m !== "object") continue;
      for (const role of PICK_ROLES_ALL) {
        const x = m[role];
        if (!x || typeof x !== "object" || typeof x.selector !== "string" || !x.selector.trim() || x.selector.length > 300) continue;
        state.retiredSelectors[site][role] = { selector: x.selector, source: x.source === "learned" ? "learned" : "pick", retiredAt: Number(x.retiredAt) || 0, kind: typeof x.kind === "string" ? x.kind.slice(0, 20) : null, meta: x.meta && typeof x.meta === "object" ? x.meta : null, learned: x.learned && typeof x.learned === "object" ? x.learned : null };
      }
    }
  }
  if (snap.staleEvidence && typeof snap.staleEvidence === "object") {
    for (const site of SITE_IDS) {
      const m = snap.staleEvidence[site]; if (!m || typeof m !== "object") continue;
      for (const role of PICK_ROLES_ALL) {
        const x = m[role];
        if (!x || typeof x !== "object" || typeof x.selector !== "string" || !x.selector.trim() || x.selector.length > 300) continue;
        state.staleEvidence[site][role] = { selector: x.selector, starts: Math.max(0, Math.min(99, Math.round(Number(x.starts) || 0))), lastRun: typeof x.lastRun === "string" ? x.lastRun.slice(0, 40) : null, at: Number(x.at) || 0, okRun: typeof x.okRun === "string" ? x.okRun.slice(0, 40) : null, worked: !!x.worked, nothingOnly: x.nothingOnly !== false };
      }
    }
  }
  if (snap.pickMeta && typeof snap.pickMeta === "object") {
    const src = snap.pickMeta.sites && typeof snap.pickMeta.sites === "object" ? snap.pickMeta.sites : {};
    for (const site of SITE_IDS) {
      const m = src[site]; if (!m || typeof m !== "object") continue;
      for (const role of PICK_ROLES_ALL) {
        const x = m[role];
        if (!x || typeof x !== "object" || !(state.selectorOverrides[site] || {})[role]) continue;
        state.pickMeta[site][role] = { savedAt: Number(x.savedAt) || 0, how: x.how === "number" ? "number" : "pick", rev: Math.max(1, Number(x.rev) || 1), version: PICK_VERSION };
      }
    }
  }
  if (snap.attention && typeof snap.attention === "object") {
    state.attention.notify = snap.attention.notify !== false;
    state.attention.sound = snap.attention.sound !== false;
  }
  if (snap.freshChat && typeof snap.freshChat === "object") {
    for (const k of ["everyRequests", "everyChars"]) { const n = Number(snap.freshChat[k]); if (Number.isFinite(n) && n >= 0) state.freshChat[k] = Math.round(n); }
    if (snap.freshChat.newBook !== undefined) state.freshChat.newBook = snap.freshChat.newBook !== false;
    try { freshChat.restoreBooks(snap.freshChat.books); } catch (_) {}
  }
  if (snap.selfRepair && typeof snap.selfRepair === "object") {
    const n = Number(snap.selfRepair.intervalMin);
    if (Number.isFinite(n) && n >= 0 && n <= 24 * 60) state.selfRepair.intervalMin = Math.round(n);
    state.selfRepair.startup = snap.selfRepair.startup !== false;
    state.selfRepair.carryOn = snap.selfRepair.carryOn !== false;
  }
  if (snap.savedLogins && typeof snap.savedLogins === "object") {
    let maxId = 0;
    for (const site of SITE_IDS) {
      if (Array.isArray(snap.savedLogins[site])) {
        state.savedLogins[site] = snap.savedLogins[site];
        for (const l of snap.savedLogins[site]) maxId = Math.max(maxId, l.id || 0);
      }
    }
    state.nextLoginId = maxId + 1;
  }
  if (snap.chatImage && typeof snap.chatImage === "object") state.chatImage = { freshChatPerSeries: !!snap.chatImage.freshChatPerSeries };
  if (snap.openaiImage && typeof snap.openaiImage === "object") {
    const o = snap.openaiImage;
    state.openaiImage = Object.assign(require("./openai-image").cleanSettings(o), { keyEnc: typeof o.keyEnc === "string" ? o.keyEnc : null,
      usage: o.usage && typeof o.usage === "object" ? { month: String(o.usage.month || "").slice(0, 7), count: Math.max(0, Number(o.usage.count) || 0) } : { month: "", count: 0 } });
  }
  if (snap.sdQuality && typeof snap.sdQuality === "object") state.sdQuality = { bookCheckpoint: String(snap.sdQuality.bookCheckpoint || "").slice(0, 300), bookRecipe: String(snap.sdQuality.bookRecipe || "").slice(0, 120) };
  if (snap.imageJudge && typeof snap.imageJudge === "object") { try { state.imageJudge = require("./image-judge").cleanSettings(snap.imageJudge); } catch (_) {} }
  if (snap.videoJudge && typeof snap.videoJudge === "object") { try { state.videoJudge = require("./video-judge").cleanVideoSettings(snap.videoJudge); } catch (_) {} }
  if (snap.sdManaged && typeof snap.sdManaged === "object") {
    state.sdManaged = { startWithApp: !!snap.sdManaged.startWithApp, targetId: String(snap.sdManaged.targetId || ""), addonsDir: String(snap.sdManaged.addonsDir || "") };
  }
  if (snap.imageConfig && typeof snap.imageConfig === "object") {
    imageProvider.setSettings(snap.imageConfig);
    state.imageConfig = imageProvider.getSettings();
  }
  if (snap.videoConfig && typeof snap.videoConfig === "object") {
    videoProvider.setSettings(snap.videoConfig);
    state.videoConfig = videoProvider.getSettings();
  }
  if (snap.videoStudio && typeof snap.videoStudio === "object") {
    state.videoStudio = Object.assign({}, snap.videoStudio); // read when the video engine is first created
  }
  // Voice: settings only — restoring never starts the voice shim (that is still
  // AUTOINJECTOR_VOICE_SPAWN / the Setup Wizard's job, and it runs after this,
  // so a managed shim's address still wins over the saved one at runtime).
  if (snap.voiceConfig && typeof snap.voiceConfig === "object") {
    voiceProvider.setSettings(snap.voiceConfig);
    state.voiceConfig = voiceProvider.getSettings();
  }
  if (snap.managerConfig && typeof snap.managerConfig === "object") {
    state.managerConfig = { ...state.managerConfig, ...openManagerConfig(snap.managerConfig) };
    state.manager.currentTier = state.managerConfig.tier;
    state.manager.maximumTurns = state.managerConfig.maximumTurns;
    state.manager.costLimit = state.managerConfig.costLimit;
  }
  { const bfs = akoweLegacy.settingsFrom(snap); if (bfs) { state.akowe.enabled = bfs.enabled === true; if (bfs.startWithApp === false) state.akowe.startWithApp = false; if (bfs.autoConnect === false) state.akowe.autoConnect = false; } } // also the "bookforge" key saved before the rename
  if (snap.hr && snap.hr.mode) {
    resetHouseRule(snap.hr.mode, snap.hr.topic, snap.hr.rounds);
    state.hr.roundNum = snap.hr.roundNum || 0;
    state.hr.order = Array.isArray(snap.hr.order) ? snap.hr.order : [];
    state.hr.phase = snap.hr.phase || null;
    state.hr.lastSpeakerIndex = typeof snap.hr.lastSpeakerIndex === "number" ? snap.hr.lastSpeakerIndex : -1;
    state.hr.roles = snap.hr.roles || {};
    state.hr.active = false;
    state.hr.pausedRouting = {};
    for (const s of SITE_IDS) state.hr.pausedRouting[s] = [];
  }
  logEvent("state-restored", { transcriptTurns: state.transcript.length, hrMode: state.hr.mode });
}

// Extra broadcast sinks beyond the UI windows. The local service bridge
// (service-bridge.js) registers a listener here so an external caller can stream
// the same live events (captures, generation state, sends, errors, rate limits,
// Council state) the UI sees, without the bridge reaching into internals.
const broadcastListeners = new Set();
function broadcast(channel, payload) {
  for (const view of uiViews) {
    if (view && !view.webContents.isDestroyed()) view.webContents.send(channel, payload);
  }
  for (const fn of broadcastListeners) { try { fn(channel, payload); } catch (_) {} }
}

// ⬇ Files an AI gives you to download in its pane ("a packet": a .zip, .docx, .pdf…) — ai-downloads.js.
// Saved into <stuff and thing>/ai-work/<ai>/ with no Save dialog; the panel shows the progress and then a notice with
// the folder and 📂 Open folder / Open file; closing the app asks while one is still coming in; the app's own
// reloads of that pane wait for it; a broken-off download is resumed.
const DOWNLOAD_WAIT_MS = Number(process.env.AUTOINJECTOR_DOWNLOAD_WAIT_MS) || 5 * 60000;      // the app's own reload waits at most this long
const DOWNLOAD_START_GRACE_MS = Number(process.env.AUTOINJECTOR_DOWNLOAD_START_GRACE_MS) || 4000; // …and this long for a link the user just clicked to answer
const aiDownloads = require("./ai-downloads").createAiDownloads({
  dirFor: (site) => outputManager.aiWorkDir(site),
  fallbackDir: () => { try { return path.join(app.getPath("downloads"), "AutoInjector"); } catch (_) { return path.join(userDataDir(), "downloads"); } },
  label: (site) => siteLabel(site),
  log: (kind, detail) => logEvent(kind, detail),
  emit: (d) => broadcast("ai-download", d),
  isPane: (site, wc) => !!(siteViews[site] && siteViews[site].webContents === wc),
  onPopup: (wc, phase) => tidyDownloadPopup(wc, phase),
  maxResumes: process.env.AUTOINJECTOR_DOWNLOAD_RESUMES !== undefined ? Number(process.env.AUTOINJECTOR_DOWNLOAD_RESUMES) : undefined,
  resumeDelayMs: process.env.AUTOINJECTOR_DOWNLOAD_RESUME_DELAY_MS !== undefined ? Number(process.env.AUTOINJECTOR_DOWNLOAD_RESUME_DELAY_MS) : undefined,
  progressMs: process.env.AUTOINJECTOR_DOWNLOAD_PROGRESS_MS !== undefined ? Number(process.env.AUTOINJECTOR_DOWNLOAD_PROGRESS_MS) : undefined
});
// A window the pane opened only to download a file (window.open / a target=_blank link): it stays empty, so it is
// hidden while the file comes in (closing it might stop the download) and closed once the file is in.
function tidyDownloadPopup(wc, phase) {
  try {
    if (!wc || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return;
    const u = typeof wc.getURL === "function" ? String(wc.getURL() || "") : "";
    if (u && u !== "about:blank") return; // a real page the user may be using (a sign-in window…): leave it alone
    const { BrowserWindow } = require("electron");
    const w = BrowserWindow && typeof BrowserWindow.fromWebContents === "function" ? BrowserWindow.fromWebContents(wc) : null;
    if (!w || (typeof w.isDestroyed === "function" && w.isDestroyed())) return;
    if (phase === "start") { if (typeof w.hide === "function") w.hide(); }
    else if (typeof w.close === "function") w.close();
  } catch (_) {}
}
// Before the app ITSELF reloads / re-addresses an AI pane (self-repair, a fresh chat for Akọwe, the ChatGPT picture
// job): let a file that is coming in from that pane finish first. A reload in the moment between the click on
// "Download" and the site's answer cancels the download before it has even started, so a request the page is still
// waiting on gets a few seconds to answer (and maybe turn into a download) first.
async function waitForPaneDownloads(site, why) {
  const wc = siteViews[site] && siteViews[site].webContents;
  const waiting = () => { try { return !!(wc && !wc.isDestroyed() && typeof wc.isWaitingForResponse === "function" && wc.isWaitingForResponse()); } catch (_) { return false; } };
  if (waiting()) {
    for (const t0 = Date.now(); waiting() && Date.now() - t0 < DOWNLOAD_START_GRACE_MS;) await new Promise((r) => setTimeout(r, 200));
    await new Promise((r) => setTimeout(r, 500)); // the answer came: a moment for it to become a download (will-download)
  }
  if (!aiDownloads.active(site).length) return { waited: 0, still: 0 };
  const names = aiDownloads.active(site).map((d) => d.name).join(", ");
  logEvent("ai-download-wait", { site, why, files: aiDownloads.active(site).length, note: `Waiting for ${siteLabel(site)}'s download (${names}) to finish before ${why}` });
  const r = await aiDownloads.waitIdle(site, DOWNLOAD_WAIT_MS);
  if (r.still) logEvent("ai-download-wait", { site, why, still: r.still, waitedMs: r.waited, severity: "warn", note: `${siteLabel(site)}'s download is still coming in after ${Math.round(r.waited / 60000)} minutes — going ahead (the download carries on)` });
  return r;
}

// The control panel always fills the entire Automation window; each AI's live
// pane is positioned by measuring the real "pane-slot-<site>" placeholder div
// inside controls.html, so it tracks whatever the actual page layout does
// (flex sizing, a taller preview, a collapsed slot when unchecked) instead of
// a hardcoded split.
function layout() {
  if (!win || !controlsView) return;
  const [w, h] = win.getContentSize();
  controlsView.setBounds({ x: 0, y: 0, width: w, height: h });
}

const { clipPaneRects } = require("./pane-layout");
const relayPolicy = require("./relay-policy");
// TR-06: automatic AI-to-AI hand-offs allowed in a row before relaying pauses
// for the user (override with AUTOINJECTOR_MAX_AUTO_HOPS).
const autoHops = relayPolicy.createHopCounter({ max: Number(process.env.AUTOINJECTOR_MAX_AUTO_HOPS) || relayPolicy.DEFAULT_MAX_AUTO_HOPS });
// TR-07 / TR-03: one honest status per AI pane, from proven sends + captures.
const { createPaneHealth } = require("./pane-health");
const paneHealth = createPaneHealth({ sites: SITE_IDS, stallMs: Number(process.env.AUTOINJECTOR_STALL_MS) || undefined, writingQuietMs: Number(process.env.AUTOINJECTOR_WRITING_QUIET_MS) || undefined });
const captureStall = require("./capture-stall"); // FIX2 1.3: an unreadable reply hands the Akọwe request back at once
let lastHealthJson = "";
function broadcastHealth() {
  const snap = paneHealth.snapshot();
  const json = JSON.stringify(snap);
  if (json === lastHealthJson) return;
  lastHealthJson = json;
  broadcast("pane-health", snap);
}
// TR-19: which build is running (git commit + branch when run from a clone), so
// every Extract All / About says exactly what code produced it. Never throws.
const _buildInfo = { version: "", commit: null, date: null, branch: null, dir: __dirname };
function buildInfo() {
  if (!_buildInfo.version) { try { _buildInfo.version = (app && app.getVersion ? app.getVersion() : "") || ""; } catch (_) {} }
  return _buildInfo;
}
// Looked up in the background after start (never blocks the window), and only
// trusted when this folder really is the app's own git clone — never a parent
// repo an installed copy happens to sit in, never inside app.asar.
function loadBuildInfoAsync(onDone) {
  if (/app\.asar/i.test(__dirname)) return;
  let cp; try { cp = require("child_process"); } catch (_) { return; }
  const git = (args) => new Promise((resolve) => {
    try { cp.execFile("git", ["-C", __dirname, ...args], { timeout: 5000, windowsHide: true }, (err, out) => resolve(err ? null : String(out || "").trim())); }
    catch (_) { resolve(null); }
  });
  (async () => {
    const top = await git(["rev-parse", "--show-toplevel"]);
    if (!top) return;
    const rel = path.relative(path.resolve(top), __dirname);
    if (rel !== "" && rel !== "desktop-app") return; // not the AutoInjector clone itself
    const log = await git(["log", "-1", "--format=%h %cs"]);
    const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"]);
    if (!log) return;
    const [commit, date] = log.split(" ");
    Object.assign(_buildInfo, { commit: commit || null, date: date || null, branch: branch || null });
    try { onDone && onDone(_buildInfo); } catch (_) {}
  })().catch(() => {});
}
function buildLine() {
  const b = buildInfo();
  return `Build: v${b.version || "?"}${b.commit ? ` · commit ${b.commit}${b.date ? ` (${b.date})` : ""}` : ""}${b.branch ? ` · branch ${b.branch}` : ""} · running from ${b.dir}`;
}
// ℹ About: the same lines for the native Help menu's "About AutoInjector" and the in-app ❓ Help → ℹ About (ease:about).
function aboutInfo() {
  return { name: "AutoInjector Desktop", version: (app && app.getVersion ? app.getVersion() : "") || "", build: buildLine(), electron: process.versions.electron || "?", node: process.versions.node || "?" };
}

// TR-13: Relay Trace — follows every [MSG #n] through each provable stage.
const relayTraceLib = require("./relay-trace");
const relayTrace = relayTraceLib.createRelayTrace({ noReplyMs: Number(process.env.AUTOINJECTOR_STALL_MS) || undefined });
// TR-17: reply-block count on the page at the last read, and at the last capture.
const readCount = {};
const capturedCount = {};
const tagSeenAt = {}; // when a [FROM:]-tagged reply first appeared on this pane (settle ceiling)
const fragmentWarned = {}; // TR-23: logged the "override reads only part of the reply" warning
const overrideIgnoredWarned = {}; // 2026-10-29: logged "the saved reply selector finds no reply — using the built-in reader"
const lastReadFlags = {}; // PR #120: site -> { ignored, fragment } from the latest read (was the saved reply selector bypassed?)
const settleKey = (s) => String(s || "").replace(/\s+/g, "");
// M1: the AI was seen writing since the last capture (the Relay Trace then
// counts the messages it was answering as started).
const wroteSinceCapture = {};
const genReads = {};        // P18.5: reads that saw the AI writing since its last capture
const generatingSince = {}; // P18: when the current "writing" phase began (0 = not writing)
const lastRead = {};        // P18: the last read per pane { text, textLen, generating, composerEmpty, inputFound, at } (memory only)
const lastActivityAt = {};  // P18: last send/capture per pane (check-ins wait for a quiet AI)
const convoActivityAt = {}; // last REAL conversation send/capture per pane (not check-ins, teach messages or carry-on follow-ups)
// Last AI-to-AI / user conversation per pane — like convoActivityAt, but never an
// Akọwe prompt or an Akọwe-owned reply (a finished Akọwe request is no reason to
// "carry on": the 12×NONE log, where idle AIs got the carry-on after Akọwe work).
const relayConvoAt = {};
const sentTexts = new Map(); // [MSG #] -> { site, text, auto, bridge } of recent sends (a carry-on follow-up re-sends an owed one)
const SENT_TEXTS_MAX = 300;
const lastUserInputAt = {}; // P18: last real keyboard/mouse input the user gave a pane (Electron before-input-event)
// M1: a second identical NONE reply is swallowed without a capture. When it is
// really a new reply — the AI was seen writing since the last capture and, on
// a page whose reply blocks can be counted, a new block appeared — close the
// messages it answered in the Relay Trace, so they don't sit there "started"
// (shown as no reply / "typed over"). The Relay Trace itself no longer lets
// such a message take the next message's reply (relay-trace.js typedOver).
// A same-text re-draw (no new block) is NOT closed: a Stop-button flicker
// before a new reply appears must not mark a message answered.
function closeUncapturedReply(site) {
  if (!wroteSinceCapture[site]) return;
  const counted = capturedCount[site] != null && readCount[site] != null;
  if (counted && !(readCount[site] > capturedCount[site])) return;
  wroteSinceCapture[site] = false;
  if (counted) capturedCount[site] = readCount[site];
  try { relayTrace.noteCapture(site, null, { none: true }); } catch (_) {}
  logEvent("roundtable-skip-repeat", { site, note: "another NONE (nothing to add) — same text as the last one" });
}
function markCaptured(site) {
  // PR #120: a reply was read — with the saved reply selector, or (it finding nothing /
  // only part of the reply) with the built-in reader. The latter counts toward
  // forgetting the out-of-date saved one.
  const rf = lastReadFlags[site];
  if (rf) { try { noteSavedSelectorOutcome(site, "assistant", rf.ignored || rf.fragment, rf.fragment ? "fragment" : "ignored", rf.hit); } catch (_) {} }
  wroteSinceCapture[site] = false;
  genReads[site] = 0;
  try { delete unreadableWarned[site]; } catch (_) {} // TR-31: a later fragment is logged again
  capturedCount[site] = readCount[site] != null ? readCount[site] : null;
  tagSeenAt[site] = 0;
  paneHealth.onCapture(site);
  broadcastHealth();
  const c = state.captured[site];
  const answers = relayWouldAnswer(site);
  try { relayTrace.noteCapture(site, c ? c.id : null, { none: !!(c && (isNoneSkip(String(c.text || "")) || parseRoundtableTag(String(c.text || "")).tag === "NONE")), rateLimited: !!(c && c.isRateLimited) }); } catch (_) {}
  // P18.1: a reply that is not a check-in answer but took a check-in's [MSG #]
  // (it answered an older message too) displaces that check-in — no verdict from it.
  if (!(c && c.checkIn) && answers && answers.length) { try { selfRepair.noteForeignReply(site, answers); } catch (_) {} }
}
// The [MSG #] numbers a reply captured from `site` right now would answer (the
// Relay Trace's ownership rule, without recording anything); null = unknown.
function relayWouldAnswer(site) {
  try { return relayTrace.wouldAnswer(site); } catch (_) { return null; }
}
// Where each AI pane starts. AUTOINJECTOR_SITE_URL_<SITE> (e.g. _CHATGPT) swaps in a
// test page — only a file:// URL or a loopback http address is accepted (the
// real-Electron e2e tests load test/fixtures/fake-chat.html this way).
function siteUrlOverride(site) {
  const v = String(process.env[`AUTOINJECTOR_SITE_URL_${String(site).toUpperCase()}`] || "").trim();
  return /^(file:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/)/i.test(v) ? v : null;
}
function siteHome(site) { return siteUrlOverride(site) || SITES[site].home; }
function siteNewChat(site) { return siteUrlOverride(site) || SITES[site].newChat || SITES[site].home; }
// P18: the selectors the page scripts use — the user's 🎯 picks, with anything the
// self-repair LEARNED (and proved with a check-in) on top. A learned reply selector
// is read strictly (automation.js STRICT) so a stale built-in match can't win.
// P38: a selector the user SAVED (🎯 Save / 🔢) wins over one learned before it;
// one the self-repair learned AFTER it (because the saved one stopped matching)
// wins over it — the newest proven selector is used. While a 🔢 number teach runs,
// what it just learned is used for its own follow-up message.
const PICK_VERSION = 1;
const PICK_ROLES_ALL = ["input", "send", "assistant", "user", "image"];
const teachOverrides = {}; // site -> { input?, send? } (memory only, while a number teach runs)
function effectiveOverrides(site) {
  const out = { ...(state.selectorOverrides[site] || {}) };
  delete out.user;
  const learned = state.learnedSelectors[site] || {};
  const meta = state.pickMeta[site] || {};
  for (const role of ["input", "send", "assistant", "stop"]) {
    const l = learned[role];
    if (!l || !l.selector) continue;
    if (out[role] && meta[role] && (meta[role].savedAt || 0) >= (l.learnedAt || 0)) continue; // the user's saved pick is newer
    out[role] = l.selector;
  }
  const usedLearned = learned.assistant && learned.assistant.selector && out.assistant === learned.assistant.selector;
  if (usedLearned || (out.assistant && meta.assistant)) out.assistantStrict = true;
  const t = teachOverrides[site];
  if (t) { if (t.input) out.input = t.input; if (t.send) out.send = t.send; }
  return out;
}
// The user's own "this is my message" selector (🔢 / 🎯 / learned) for the send
// script's proof-of-send count — counted once per message row, never in the AI's
// rows (automation.js userTurns()).
function userTurnSelector(site) {
  const saved = (state.selectorOverrides[site] || {}).user;
  const learned = ((state.learnedSelectors[site] || {}).user || {}).selector;
  const sel = saved || learned || null;
  return sel && !badRoleSelector("user", sel) ? sel : null;
}
// TR-08: a read-only page check (sends nothing) a few seconds after each pane
// loads, so a signed-out pane or a site that changed its page shows up on the
// light and in the log before any message is lost.
const PROBE_DELAY_MS = Number(process.env.AUTOINJECTOR_PROBE_DELAY_MS) || 8000;
const paneLoadFailed = {}; // site -> why its last page load failed (cleared when a load finishes)
async function probePane(site) {
  const view = siteViews[site];
  if (!view || view.webContents.isDestroyed()) return null;
  let r;
  try { r = await view.webContents.executeJavaScript(buildProbeScript(site, effectiveOverrides(site))); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || typeof r !== "object" || !r.input) r = { ok: false, error: (r && r.error) || "NO_RESULT" };
  paneHealth.onProbe(site, r);
  const eff = effectiveOverrides(site);
  const learnedNow = Object.fromEntries(Object.entries(state.learnedSelectors[site] || {}).map(([role, v]) => [role, v && v.selector]).filter(([, v]) => v));
  // 2026-10-29: a saved / learned reply selector that finds no proper reply while the
  // built-in reader does — the reader uses the built-in one (it passes the saved one
  // over); say so, and how to clear it.
  const ovMiss = !!(r.assistant && r.assistant.overrideMisses);
  if (ovMiss) { try { noteStaleThisStart(site, "assistant", "ignored"); } catch (_) {} }
  logEvent("pane-check", { site, overrides: Object.keys(state.selectorOverrides[site] || {}).length ? { ...state.selectorOverrides[site] } : null, learned: Object.keys(learnedNow).length ? learnedNow : undefined, ok: !!r.ok, input: r.input ? r.input.found : null, send: r.send ? r.send.found : null, replies: r.assistant ? r.assistant.count : null, replySelector: r.assistant ? r.assistant.selector : null, rows: r.rows || undefined, usingBuiltIns: ovMiss || undefined, note: ovMiss ? `the saved reply selector (${eff.assistant}) finds no reply on ${siteLabel(site)}'s page, but the built-in reader finds ${r.assistant.builtinCount} — using the built-in one. If this keeps happening AutoInjector stops using it by itself (or press 🎯 → "↺ Forget what I taught").` : undefined, signedOutHint: !!r.signedOutHint, severity: (r.ok && r.input && !r.input.found) || ovMiss ? "warn" : undefined });
  broadcastHealth();
  return r;
}
// Every few seconds: log each newly stalled pane once, with the reason read
// off the page, and refresh the lights (stalls are time-based).
function healthTick() {
  for (const st of paneHealth.newStalls()) {
    // P18.10: never the reply text — length, flags and the reason only.
    logEvent("capture-stalled", { site: st.site, minutes: st.minutes, reason: st.reason, read: st.read ? { textLen: st.read.textLen, generating: st.read.generating, hasEndTag: st.read.hasEndTag, nodeInfo: st.read.nodeInfo || undefined } : null });
    // P18.2: a stalled AI gets a check-in (and repairs) once it is free. FIX2 1.3: when the reply cannot be read,
    // the waiting Akọwe request is handed back now (CAPTURE_STALLED) and the AI shows as repairing in /v1/health.
    captureStall.handleStall(st, { bridge: akoweBridge, selfRepair, log: (k, d) => logEvent(k, d) });
  }
  broadcastHealth();
}
function resetAutoHops(reason) {
  const st = autoHops.status();
  autoHops.reset();
  if (st.hops) logEvent("hop-count-reset", { reason, hops: st.hops, wasPaused: st.paused });
}

async function syncPaneBounds() {
  if (!win || !controlsView || controlsView.webContents.isDestroyed()) return;
  let rects;
  try {
    rects = await controlsView.webContents.executeJavaScript(`
      (() => {
        const ids = ${JSON.stringify(SITE_IDS)};
        const out = {};
        for (const site of ids) {
          const el = document.getElementById("pane-slot-" + site);
          if (!el) { out[site] = null; continue; }
          const r = el.getBoundingClientRect();
          out[site] = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
        }
        // ISS-001: native panes float ABOVE the HTML, so they must never be
        // placed over the sticky User Panel or under an open dialog.
        const up = document.getElementById("col-userpanel");
        const upr = up ? up.getBoundingClientRect() : null;
        out.__top = upr && getComputedStyle(up).position === "sticky" ? Math.max(0, Math.round(upr.bottom)) : 0;
        out.__bottom = window.innerHeight;
        // The 📖 Akọwe tab: where its page goes (null when that tab isn't showing).
        const ak = document.getElementById("akowe-slot");
        const akOn = ak && document.body.dataset.appTab === "akowe" && ak.offsetParent !== null;
        const akr = akOn ? ak.getBoundingClientRect() : null;
        out.__akowe = akr && akr.width > 20 && akr.height > 20 ? { x: Math.round(akr.x), y: Math.round(akr.y), width: Math.round(akr.width), height: Math.round(akr.height) } : null;
        out.__modal = Array.from(document.querySelectorAll('[role="dialog"], dialog[open]')).some((d) => {
          const cs = getComputedStyle(d); const b = d.getBoundingClientRect();
          return cs.display !== "none" && cs.visibility !== "hidden" && b.width > 0 && b.height > 0;
        });
        return out;
      })();
    `);
  } catch {
    return;
  }
  try { placeAkoweView(rects && rects.__akowe, !!(rects && rects.__modal)); } catch (_) {}
  const visible = clipPaneRects(rects);
  for (const site of SITE_IDS) {
    const view = siteViews[site];
    if (!view || view.webContents.isDestroyed()) continue;
    if (!state.enabled[site]) {
      // Genuinely not participating -- fine to fully zero out, nothing
      // should be getting sent to it anyway.
      view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
      continue;
    }
    const r = visible[site];
    if (!r || r.width < 4 || r.height < 4) {
      // Still enabled and participating -- just its pane got collapsed (or
      // this is a transient layout-measurement gap). Keep the view at a
      // real, non-zero size but move it off-screen instead of shrinking it
      // to 0x0: a genuinely zero-size WebContentsView risks Chromium
      // treating it as occluded/hidden and throttling its renderer, which
      // would silently break the automation (typing, reading replies) this
      // whole app depends on -- exactly the kind of stall collapsing a pane
      // should never cause.
      view.setBounds({ x: -4000, y: 0, width: 800, height: 600 });
    } else {
      view.setBounds(r);
    }
  }
}

// 🎤 The control panel records the user's voice (voice-ui.js: getUserMedia + MediaRecorder). Its session may use
// the microphone; it never gets the camera. Every other permission keeps Electron's default (allowed), as before.
// Only the control panel's own session — the AI panes have their own sessions and are untouched.
function allowControlsMicrophone(view) {
  try {
    const ses = view && view.webContents && view.webContents.session;
    if (!ses || typeof ses.setPermissionRequestHandler !== "function") return;
    ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
      if (permission === "media") {
        const types = (details && Array.isArray(details.mediaTypes)) ? details.mediaTypes : [];
        const ok = !types.includes("video");
        if (!ok) logEvent("voice-mic-permission", { step: "camera-refused" });
        return callback(ok);
      }
      callback(true);
    });
    if (typeof ses.setPermissionCheckHandler === "function") {
      ses.setPermissionCheckHandler((_wc, permission, _origin, details) => (permission === "media" ? !(details && details.mediaType === "video") : true));
    }
  } catch (e) { logEvent("voice-mic-permission-error", { error: String(e) }); }
}

function createWindow() {
  win = new BaseWindow({ width: 1700, height: 1050, title: "AutoInjector Desktop — Automation" });
  loadBuildInfoAsync((bi) => {
    try { if (win && !win.isDestroyed?.() && win.setTitle) win.setTitle(`AutoInjector Desktop — Automation · build ${bi.commit}${bi.branch ? ` (${bi.branch})` : ""}`); } catch (_) {}
    logEvent("app-build", { version: buildInfo().version, commit: bi.commit, date: bi.date, branch: bi.branch, dir: bi.dir });
  });

  controlsView = new WebContentsView({
    webPreferences: {
      // persist: — the panel's small choices kept in localStorage (🎨 engine, 🔔 sound, log filters, Alfred's panel
      // open/closed, the last ⤓ Extract choice, which tab was open …) must survive a restart; a partition
      // without "persist:" is an in-memory session that forgets them every time the app closes.
      partition: "persist:controls-ui",
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.contentView.addChildView(controlsView);
  allowControlsMicrophone(controlsView);
  controlsView.webContents.loadFile(path.join(__dirname, "controls.html"));
  controlsView.webContents.once("did-finish-load", () => {
    syncPaneBounds();
    setInterval(syncPaneBounds, PANE_SYNC_MS);
  });
  uiViews.push(controlsView);

  for (const site of SITE_IDS) {
    // backgroundThrottling: false (PR #123) — Chromium slows the timers of a page it thinks is hidden (window
    // minimised, hidden to the tray, pane off-screen). The reply reader and the send scripts run on those timers, so
    // a minimised window used to read replies late -> timeouts. The AI panes always run at full speed.
    const view = new WebContentsView({ webPreferences: { partition: `persist:${site}`, backgroundThrottling: false } });
    win.contentView.addChildView(view);
    view.webContents.loadURL(siteHome(site));
    siteViews[site] = view;
    // Every AI page starts at 60% (DEFAULT_PANE_ZOOM) so more of the chat fits.
    // Re-applied after each page load, since a navigation can reset zoom; the
    // pane's own −/+ buttons change paneZoom[site], which then sticks.
    try { view.webContents.setZoomFactor(paneZoom[site] || DEFAULT_PANE_ZOOM); } catch (_) {}
    try {
      if (typeof view.webContents.on === "function") {
        view.webContents.on("did-finish-load", () => {
          delete paneLoadFailed[site];
          paneLoadedAt[site] = Date.now();
          try { view.webContents.setZoomFactor(paneZoom[site] || DEFAULT_PANE_ZOOM); } catch (_) {}
          setTimeout(() => { probePane(site).catch(() => {}); }, PROBE_DELAY_MS);
          // P18.8: a user-only problem (logged out, captcha, limit) may be gone now.
          try { selfRepair.onPageChanged(site); } catch (_) {}
          // P18.1: one check-in per AI once its page has loaded (the first load only).
          if (CHECKINS_ENABLED && state.selfRepair.startup !== false) setTimeout(() => { try { selfRepair.startup(site); } catch (_) {} }, PROBE_DELAY_MS + CHECKIN_STARTUP_DELAY_MS);
        });
        try { view.webContents.on("did-navigate", () => { try { selfRepair.onPageChanged(site); } catch (_) {} }); } catch (_) {}
        // P18.1: the user's own typing/clicking in a pane (real input events only —
        // the app's own typing is synthetic and never fires this): no check-in then.
        try { view.webContents.on("before-input-event", () => { lastUserInputAt[site] = Date.now(); }); } catch (_) {}
        // A page that failed to load (no network, site down) is not ready for
        // Akọwe until a later load finishes. -3 = a load replaced by another.
        view.webContents.on("did-fail-load", (_e, code, desc, _url, isMainFrame) => {
          if (isMainFrame === false || code === -3) return;
          paneLoadFailed[site] = String(desc || `error ${code}`).slice(0, 60);
          logEvent("pane-load-failed", { site, code, error: paneLoadFailed[site], severity: "warn" });
        });
      }
    } catch (_) {}
    // When an AI gives you a file to download in its pane, it goes into the output folder under that AI's name
    // (stuff and thing/ai-work/<site>/) with no Save dialog, and the panel shows it coming in (ai-downloads.js).
    // attach() listens ONCE per session: a re-made pane (window reopened) reuses the same persist:<site> session.
    // Windows the pane opens (window.open / target=_blank) share that session, so their downloads land here too.
    try { aiDownloads.attach(view.webContents.session, site); } catch (e) { logEvent("ai-download-error", { site, error: String(e) }); }
    // Nothing is sent to the panes on startup anymore — the app stays silent
    // until the user hits Start (Auto / a House Rule / a Sequence). At that point
    // ensureProtocolTaught() sends the [TO:]/[FROM:] routing explainer once, so
    // relay still works, but only on a deliberate user action.
  }

  // A re-created window (macOS: closed, then reopened from the Dock) gets the Akọwe view back, above the panes.
  try { if (akoweView && !akoweView.webContents.isDestroyed() && !akowePopWin) { win.contentView.addChildView(akoweView); akoweView.setVisible(false); } } catch (_) {}

  layout();
  win.on("resize", () => { layout(); syncPaneBounds(); });
  win.on("closed", () => { win = null; resetWindowCollapse("automation"); }); // a recreated window starts expanded
  // PR #123: closing while a book (or a video / picture) is being made asks first — see onMainWindowClose()
  win.on("close", (e) => onMainWindowClose(e));
  win.on("focus", () => { try { attentionNotifier.seen(); } catch (_) {} });
  try { win.on("session-end", () => { runGuardState.quitConfirmed = true; }); } catch (_) {} // Windows is shutting down: never hold it up
  startRunGuard();

  setInterval(() => { for (const site of SITE_IDS) pollSite(site); sequenceWatchdog(); managerWatchdog(); }, POLL_MS);
  setInterval(healthTick, 5000);
  setInterval(() => { selfRepair.tick().catch(() => {}); }, CHECKIN_TICK_MS); // P18.1/P18.8: periodic check-ins and user-fix re-checks
}

// A small, on-demand third window for creating/editing one Prompt Library
// entry at a time — not created at startup like the other two, only when
// "+ New" or "Edit" is clicked. Re-navigating an already-open editor (rather
// than opening a second one) keeps this to at most one instance.
let promptEditorWin = null;
let promptEditorView = null;
function openPromptEditorWindow(id) {
  const search = id != null ? `id=${id}` : "";
  if (promptEditorWin && promptEditorView) {
    promptEditorView.webContents.loadFile(path.join(__dirname, "prompt-editor.html"), { search });
    promptEditorWin.focus();
    return;
  }
  promptEditorWin = new BaseWindow({ width: 560, height: 600, resizable: true, title: "AutoInjector — Edit Prompt" });
  promptEditorView = new WebContentsView({
    webPreferences: {
      partition: "prompt-editor-ui",
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  promptEditorWin.contentView.addChildView(promptEditorView);
  promptEditorView.webContents.loadFile(path.join(__dirname, "prompt-editor.html"), { search });
  const layoutEditor = () => {
    if (!promptEditorWin || !promptEditorView) return;
    const [w, h] = promptEditorWin.getContentSize();
    promptEditorView.setBounds({ x: 0, y: 0, width: w, height: h });
  };
  layoutEditor();
  promptEditorWin.on("resize", layoutEditor);
  promptEditorWin.on("closed", () => { promptEditorWin = null; promptEditorView = null; });
}
function closePromptEditorWindow() {
  if (promptEditorWin) promptEditorWin.close();
}

// A fourth on-demand window: build a numbered list of prompts to fire off
// one at a time. Same lazy single-instance pattern as the other two popups,
// but it never needs to be re-targeted at a different id (there's no
// existing entity to edit) — reopening while it's already open just
// refocuses it.
let sequenceWin = null;
let sequenceView = null;
function openSequenceWindow() {
  if (sequenceWin && sequenceView) {
    sequenceWin.focus();
    return;
  }
  sequenceWin = new BaseWindow({ width: 640, height: 640, resizable: true, title: "AutoInjector — Prompt Sequence" });
  sequenceView = new WebContentsView({
    webPreferences: {
      partition: "prompt-sequence-ui",
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  sequenceWin.contentView.addChildView(sequenceView);
  sequenceView.webContents.loadFile(path.join(__dirname, "prompt-sequence.html"));
  const layoutSequence = () => {
    if (!sequenceWin || !sequenceView) return;
    const [w, h] = sequenceWin.getContentSize();
    sequenceView.setBounds({ x: 0, y: 0, width: w, height: h });
  };
  layoutSequence();
  sequenceWin.on("resize", layoutSequence);
  // ISS-006 / TR-09: this window shows the run's progress from the
  // "sequence-state" broadcast, so it must be on the broadcast list —
  // without this it sat on "Starting sequence…" forever.
  uiViews.push(sequenceView);
  sequenceWin.on("closed", () => {
    const i = uiViews.indexOf(sequenceView);
    if (i >= 0) uiViews.splice(i, 1);
    sequenceWin = null; sequenceView = null;
  });
}
function closeSequenceWindow() {
  if (sequenceWin) sequenceWin.close();
}

// --- Setup Wizard window ----------------------------------------------------
let wizardWin = null;
let wizardView = null;
const WIZARD_TABS = new Set(["localai", "images", "video", "advanced"]);
function openWizardWindow(tab) {
  const wantTab = WIZARD_TABS.has(tab) ? tab : null;
  if (wizardWin && wizardView) {
    wizardWin.focus();
    // Already open — just switch to the requested tab in place.
    if (wantTab) try { wizardView.webContents.executeJavaScript(`document.querySelector('.tab[data-tab="${wantTab}"]')?.click();`).catch(() => {}); } catch (_) {}
    return;
  }
  wizardWin = new BaseWindow({ width: 900, height: 700, resizable: true, title: "AutoInjector — Setup Wizard" });
  wizardView = new WebContentsView({
    webPreferences: {
      partition: "setup-wizard-ui",
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  wizardWin.contentView.addChildView(wizardView);
  wizardView.webContents.loadFile(path.join(__dirname, "setup-wizard.html"), wantTab ? { query: { tab: wantTab } } : undefined);
  const layoutWizard = () => {
    if (!wizardWin || !wizardView) return;
    const [w, h] = wizardWin.getContentSize();
    wizardView.setBounds({ x: 0, y: 0, width: w, height: h });
  };
  layoutWizard();
  wizardWin.on("resize", layoutWizard);
  // A WebContentsView's page is not destroyed with its window: close it too, so nothing lingers.
  wizardWin.on("closed", () => { try { if (wizardView && !wizardView.webContents.isDestroyed()) wizardView.webContents.close(); } catch (_) {} wizardWin = null; wizardView = null; });
}
function closeWizardWindow() { if (wizardWin) wizardWin.close(); }

// --- Consolidated AI feed window --------------------------------------------
// A separate pop-up that shows every AI reply as a colour-coded bubble per LLM.
// It registers its view in uiViews so the normal broadcast() (capture / sent /
// manager events) fans out to it live; on close we splice it back out.
let feedWin = null;
let feedView = null;
function openFeedWindow() {
  if (feedWin && feedView) { feedWin.focus(); return; }
  feedWin = new BaseWindow({ width: 560, height: 760, resizable: true, title: "AutoInjector — AI Conversation" });
  feedView = new WebContentsView({
    webPreferences: {
      partition: "persist:feed-ui", // its saved presets live in localStorage
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  feedWin.contentView.addChildView(feedView);
  feedView.webContents.loadFile(path.join(__dirname, "feed.html"));
  const layoutFeed = () => {
    if (!feedWin || !feedView) return;
    const [w, h] = feedWin.getContentSize();
    feedView.setBounds({ x: 0, y: 0, width: w, height: h });
  };
  layoutFeed();
  feedWin.on("resize", layoutFeed);
  uiViews.push(feedView); // so broadcast() reaches the feed too
  feedWin.on("closed", () => {
    const i = uiViews.indexOf(feedView);
    if (i >= 0) uiViews.splice(i, 1);
    feedWin = null; feedView = null;
  });
}
function closeFeedWindow() { if (feedWin) feedWin.close(); }

function routingSnapshot() {
  const out = {};
  for (const site of SITE_IDS) out[site] = Array.from(state.routing[site]);
  return out;
}

function globalSnapshot() {
  return {
    routing: routingSnapshot(),
    enabled: { ...state.enabled },
    waiting: { ...state.waiting },
    waitingSince: { ...state.waitingSince },
    meshActive: state.meshActive,
    relayEnabled: state.relayEnabled,
    autoHops: autoHops.status(),
    customRole: { ...state.customRole },
    selectorOverrides: Object.fromEntries(SITE_IDS.map((s) => [s, { ...state.selectorOverrides[s] }]))
  };
}

function managerSnapshot() {
  const m = state.manager;
  return {
    taskId: m.taskId,
    userRequest: m.userRequest,
    handlingMode: m.handlingMode,
    deliverableSpecification: m.deliverableSpecification,
    plan: m.plan,
    activeAssignments: m.activeAssignments,
    completedAssignments: m.completedAssignments,
    latestResponses: { ...m.latestResponses },
    codeRuns: m.codeRuns,
    toolCalls: m.toolCalls,
    memories: m.memories,
    images: m.images,
    setups: m.setups,
    capabilities: m.capabilities,
    awareness: managerAwareness(),
    conflicts: m.conflicts,
    missingRequirements: m.missingRequirements,
    previousManagerActions: m.previousManagerActions,
    pendingModels: m.pendingModels,
    currentTier: m.currentTier,
    turnNumber: m.turnNumber,
    maximumTurns: m.maximumTurns,
    costUsed: m.costUsed,
    costLimit: m.costLimit,
    status: m.status,
    projectDir: m.projectDir,
    pendingApproval: m.pendingApproval,
    endReason: m.endReason || null,
    endMessage: m.endMessage || null
  };
}

// N4 Awareness: a compact, always-current picture of the panes and orchestrator,
// composed from signals the app already tracks (bridgeStatus + house-rule state)
// plus the learned capability table. No new sensing -- pure aggregation. The
// butler sees this every turn (via buildManagerPrompt) so it stops delegating to
// a pane that is busy, rate-limited, or known-incapable of an action.
function managerAwareness() {
  const m = state.manager;
  const panes = {};
  try {
    for (const site of SITE_IDS) {
      const enabled = !!state.enabled[site];
      const ready = paneReady(site);
      const busy = !!state.generating[site];
      const waiting = !!state.waiting[site];
      const rateLimited = !!(state.captured[site] && state.captured[site].isRateLimited);
      panes[site] = {
        enabled, ready, busy, waiting, rateLimited,
        // A pane is a good delegate target only if enabled, ready, and not busy/limited.
        available: enabled && ready && !busy && !rateLimited
      };
    }
  } catch { /* best effort -- awareness must never throw into the loop */ }
  return {
    panes,
    council: state.hr && state.hr.active ? { mode: state.hr.mode, paused: !!state.hr.paused } : null,
    capabilities: m.capabilities || {}
  };
}

// Records the outcome of an action against a target/tool so a repeatedly-failing
// route can be avoided. Keyed "<target>:<action>"; awareness surfaces it.
function recordCapabilityOutcome(target, action, ok) {
  if (!target || !action) return;
  const m = state.manager;
  const key = `${String(target).toLowerCase()}:${String(action).toUpperCase()}`;
  const c = m.capabilities[key] || { ok: 0, fail: 0, lastTs: 0 };
  if (ok) c.ok += 1; else c.fail += 1;
  c.lastTs = Date.now();
  m.capabilities[key] = c;
}

function managerConfigSnapshot() {
  // Never send the raw API key to a renderer -- the config UI only needs to
  // know one is set, not to see it (it already has its own input box for
  // entering/replacing it).
  const { apiKey, ...rest } = state.managerConfig;
  return { ...rest, hasApiKey: !!apiKey };
}

function houseRuleSnapshot() {
  const hr = state.hr;
  let nextSpeaker = null;
  if (hr.mode === "debate" && hr.order.length) nextSpeaker = hr.order[hr.turnIndex];
  if (hr.mode === "rotation" && hr.order.length) {
    nextSpeaker = hr.phase === "awaiting-first" ? hr.order[0] : hr.order[(hr.lastSpeakerIndex + 1) % hr.order.length];
  }
  return {
    mode: hr.mode,
    active: hr.active,
    paused: !hr.active && !!hr.pausedRouting,
    pauseReason: hr.pauseReason || null,
    topic: hr.topic,
    rounds: hr.rounds,
    roundNum: hr.roundNum,
    roles: { ...hr.roles },
    nextSpeaker,
    phase: hr.phase,
    pendingReplies: hr.realPending ? [...hr.realPending] : []
  };
}

function broadcastHouseRule() {
  broadcast("houserule-state", houseRuleSnapshot());
}

// pollSite() runs all three sites' poll cycles concurrently (one setInterval
// tick fires pollSite() for chatgpt/claude/gemini back to back, none of them
// awaited against each other) -- so with full mesh routing on, it's entirely
// normal for two DIFFERENT sites to each capture a reply in the same cycle
// and both route to the same third target. Without something serializing
// that, two sendTextTo() calls for the same target would run their
// executeJavaScript "type + click send" scripts against that pane's SAME
// input box at the same time, stomping on each other's typing and making
// the send-confirmation check (which just checks "is the input empty now")
// unreliable -- this was the actual cause of a ~50% SEND_NOT_CONFIRMED rate
// under mesh routing, confirmed from a real Activity Log where errors
// clustered on the same target from two different senders within the same
// second. sendQueues[target] is a promise chain: each call for a given
// target is appended after whatever's already queued for it, so only one
// send script ever runs against a given pane at a time -- concurrent
// callers simply wait their turn instead of colliding.
// sendQueues[target] only exists while a send is actually in flight/queued
// for that target -- the common case (nothing else currently sending to it)
// calls fn() directly and synchronously, identical to the pre-queue code
// path, so this adds zero extra latency/microtask overhead when there's no
// real contention. Only a genuinely concurrent second call for the same
// target pays for serialization, by chaining after the first's promise.
const sendQueues = {};
// Panes that have shown at least one send PROVEN by its [MSG #n] number appearing
// in the chat (see sendTextTo). Per run; a pane that never proves one is still
// trusted on "box emptied" alone, with a send-unverified warning in the log.
const sendVerifiedSeen = {};
// How the last PROVEN send to each pane went out: { method: "click"|"enter", savedSend, at }.
// The 🎯 card's Send row uses it ("Send: Enter key (works)"), not only the saved selector.
const lastSendHow = {};
// A saved / learned Send button that is no longer on the page: the send uses the
// built-in buttons and Enter instead, and the log says so plainly (once per selector).
const staleSendNoted = {};
function noteStaleSavedSend(target, r) {
  const sel = (effectiveOverrides(target) || {}).send || "";
  if (staleSendNoted[target] === sel) return;
  staleSendNoted[target] = sel;
  if (r && r.ok) { try { noteStaleThisStart(target, "send", "send"); } catch (_) {} } // the built-in Send worked this start
  const L = siteLabel(target);
  logEvent("send-saved-button-missing", { target, selector: sel, severity: "warn", note: `The Send button saved for ${L} (🎯 / 🔢 / learned) isn't on ${L}'s page any more — AutoInjector used ${L}'s usual Send button or the Enter key instead${r && r.ok === false ? ", and that didn't send either" : ""}. Clear it on ${L}'s 🎯 card (or run 🔢 again) to stop this warning.` });
}
// ---- PR #120: out-of-date saved selectors forget themselves ---------------------
// A saved 🎯 / 🔢 / learned selector that keeps failing while the built-in way works
// ("send-saved-button-missing", "reply-selector-ignored", "reply-selector-fragment",
// logged at every start) is forgotten after STALE_RETIRE_AFTER such sends / replies
// in a row — never one the user saved or taught in the last hour. A backup is kept
// (state.retiredSelectors) for ↺ Undo on the 🎯 card; logged once, in plain words.
const STALE_RETIRE_AFTER = Number(process.env.AUTOINJECTOR_STALE_RETIRE_N) || 3;
const STALE_KEEP_RECENT_MS = 60 * 60000;
const staleStreak = {}; // site -> role -> { selector, n }
// The saved selector in effect for this role, and where it came from (null: none).
function effectiveSource(site, role) {
  const eff = effectiveOverrides(site)[role];
  if (!eff) return null;
  const t = teachOverrides[site];
  if (t && t[role] === eff) return null; // a 🔢 number teach is using it right now
  const l = (state.learnedSelectors[site] || {})[role];
  if (l && l.selector === eff) return { source: "learned", selector: eff, at: Number(l.learnedAt) || 0 };
  if ((state.selectorOverrides[site] || {})[role] === eff) { const m = (state.pickMeta[site] || {})[role]; return { source: "pick", selector: eff, at: m ? Number(m.savedAt) || 0 : 0 }; }
  return null;
}
// failed: the saved selector failed AND the built-in way worked (a proven send, a
// captured reply); false: the saved one worked — the count starts over.
// worked (default: !failed): the saved one really found what it is for (a reply read WITH it) — a read that found
// nothing either way (Claude still thinking, "rows-waiting") is not proof that it works.
function noteSavedSelectorOutcome(site, role, failed, kind, worked) {
  const map = staleStreak[site] || (staleStreak[site] = {});
  const src = effectiveSource(site, role);
  if (!src || !failed) {
    delete map[role];
    // 2026-11-12 (log, build de64cbb: selector-stale-seen … "starts":1 four times over two starts, never retired):
    // the saved one fitting ONCE used to wipe what earlier starts saw against it — at once, even in a start that
    // had just seen it not fit (Claude's div[data-cds="Prose"] fits some replies and not others). Now it is only
    // noted ("okRun"); the count starts over only when a WHOLE start saw it fit and never fail (noteStaleThisStart).
    const ev = (state.staleEvidence[site] || {})[role];
    if (src && ev && ev.selector === src.selector && (worked === undefined ? true : !!worked) && ev.okRun !== RUN_ID) {
      state.staleEvidence[site] = { ...state.staleEvidence[site], [role]: { ...ev, okRun: RUN_ID, worked: true } };
      saveStateDebounced();
    }
    return null;
  }
  if (!map[role] || map[role].selector !== src.selector) map[role] = { selector: src.selector, n: 0 };
  map[role].n++;
  if (map[role].n < STALE_RETIRE_AFTER) return null;
  if (src.at && Date.now() - src.at < STALE_KEEP_RECENT_MS) return null; // the user set it in the last hour: left alone
  delete map[role];
  return retireSavedSelector(site, role, src, kind);
}
// 2026-11-09 (log: "reply-selector-ignored" for Claude's div[data-cds="Prose"] and "reply-selector-fragment" for
// Gemini at EVERY start, never forgotten — a start rarely saw 3 replies in a row from that AI). The same selector
// seen not to fit on STALE_RETIRE_STARTS different app starts (while the built-in way worked each time) is also
// forgotten by itself — remembered across starts in state.staleEvidence. Once per start; a whole start where the
// saved one fits and never misses starts the count over; never one the user set in the last hour.
const STALE_RETIRE_STARTS = Number(process.env.AUTOINJECTOR_STALE_RETIRE_STARTS) || 3;
// 2026-11-12: a saved REPLY reader that found no reply at all on 2 starts — and never fitted a single reply since it
// was first seen not to — while the built-in reader read every reply, is forgotten on the 2nd start (a third start
// adds nothing: it has never worked). Only part of a reply ("fragment"), a Send button, or one that fitted even once
// still takes STALE_RETIRE_STARTS. AUTOINJECTOR_STALE_RETIRE_STARTS_SURE=0 switches this off (back to 3 starts).
const STALE_RETIRE_STARTS_SURE = (() => {
  const raw = process.env.AUTOINJECTOR_STALE_RETIRE_STARTS_SURE;
  const n = raw == null || raw === "" ? 2 : Math.round(Number(raw));
  return n >= 1 ? Math.min(n, STALE_RETIRE_STARTS) : STALE_RETIRE_STARTS;
})();
const RUN_ID = `${Date.now().toString(36)}-${process.pid}`;
function noteStaleThisStart(site, role, kind) {
  const src = effectiveSource(site, role);
  if (!src) return null;
  const m = state.staleEvidence[site] || (state.staleEvidence[site] = {});
  const fresh = () => ({ selector: src.selector, starts: 0, lastRun: null, at: 0, okRun: null, worked: false, nothingOnly: true });
  let ev = m[role];
  if (!ev || ev.selector !== src.selector) ev = fresh();
  if (ev.lastRun === RUN_ID) return null; // this start already counted
  // an earlier start saw the saved one fit and never fail: what came before it no longer counts
  if (ev.okRun && ev.okRun !== RUN_ID && ev.okRun !== ev.lastRun) ev = fresh();
  ev = {
    selector: ev.selector, starts: ev.starts + 1, lastRun: RUN_ID, at: Date.now(),
    okRun: ev.okRun === RUN_ID ? RUN_ID : null,
    worked: !!ev.worked,
    nothingOnly: ev.nothingOnly !== false && kind === "ignored"
  };
  m[role] = ev;
  saveStateDebounced();
  const retireAt = role === "assistant" && ev.nothingOnly && !ev.worked ? STALE_RETIRE_STARTS_SURE : STALE_RETIRE_STARTS;
  logEvent("selector-stale-seen", { site, role, selector: src.selector, source: src.source, kind: kind || null, starts: ev.starts, retireAt });
  if (ev.starts < retireAt) return null;
  if (src.at && Date.now() - src.at < STALE_KEEP_RECENT_MS) return null; // the user set it in the last hour: left alone
  if (staleStreak[site]) delete staleStreak[site][role];
  return retireSavedSelector(site, role, src, kind, { starts: ev.starts });
}
// The plain one-line notices for the control panel (this run): "Claude's page changed; … ↩ Put it back".
const retireNotices = [];
function retireNoticeSay(site) { return `${siteLabel(site)}'s page changed; AutoInjector stopped using an old saved setting that no longer fits.`; }
const ROLE_WORDS = { send: "Send button", assistant: "reply reader", input: "message box", user: "your-message marker", stop: "Stop button", image: "picture finder" };
function retireSavedSelector(site, role, src, kind, extra) {
  const backup = { selector: src.selector, source: src.source, retiredAt: Date.now(), kind: kind || null, meta: null, learned: null };
  if (src.source === "learned") {
    backup.learned = { ...(state.learnedSelectors[site] || {})[role] };
    const n = { ...(state.learnedSelectors[site] || {}) }; delete n[role]; state.learnedSelectors[site] = n;
  } else {
    backup.meta = (state.pickMeta[site] || {})[role] ? { ...state.pickMeta[site][role] } : null;
    const n = { ...(state.selectorOverrides[site] || {}) }; delete n[role]; state.selectorOverrides[site] = n;
    const m = { ...(state.pickMeta[site] || {}) }; delete m[role]; state.pickMeta[site] = m;
  }
  state.retiredSelectors[site] = { ...(state.retiredSelectors[site] || {}), [role]: backup };
  if (state.staleEvidence[site] && state.staleEvidence[site][role]) { const n = { ...state.staleEvidence[site] }; delete n[role]; state.staleEvidence[site] = n; }
  if (role === "assistant") { overrideIgnoredWarned[site] = false; fragmentWarned[site] = false; }
  saveStateDebounced();
  const L = siteLabel(site);
  const starts = extra && extra.starts ? extra.starts : undefined;
  logEvent("selector-retired", { site, role, selector: src.selector, source: src.source, after: starts ? undefined : STALE_RETIRE_AFTER, starts, note: `${L}'s saved ${ROLE_WORDS[role] || role} was out of date and has been forgotten; the built-in one works. (↺ Undo on ${L}'s 🎯 card brings it back.)` });
  const notice = { site, role, label: L, say: retireNoticeSay(site), at: Date.now() };
  for (let i = retireNotices.length - 1; i >= 0; i--) if (retireNotices[i].site === site && retireNotices[i].role === role) retireNotices.splice(i, 1);
  retireNotices.push(notice);
  broadcast("selector-retired", notice);
  pickerStatus(site).then((st) => broadcast("picker", st)).catch(() => {});
  return backup;
}
// ↺ Undo: bring a retired selector back exactly as it was (and give it a fresh hour).
function undoRetiredSelector(site, role) {
  const b = (state.retiredSelectors[site] || {})[role];
  if (!b) return { ok: false, error: "NOTHING_TO_UNDO" };
  if (b.source === "learned") state.learnedSelectors[site] = { ...(state.learnedSelectors[site] || {}), [role]: Object.assign({ how: "learned", version: selfRepairLib.LEARNED_VERSION }, b.learned || {}, { selector: b.selector, learnedAt: Date.now() }) };
  else {
    state.selectorOverrides[site] = { ...(state.selectorOverrides[site] || {}), [role]: b.selector };
    state.pickMeta[site] = { ...(state.pickMeta[site] || {}), [role]: Object.assign({ how: "pick", rev: 1, version: PICK_VERSION }, b.meta || {}, { savedAt: Date.now() }) };
  }
  const n = { ...(state.retiredSelectors[site] || {}) }; delete n[role]; state.retiredSelectors[site] = n;
  if (staleStreak[site]) delete staleStreak[site][role];
  if (state.staleEvidence[site] && state.staleEvidence[site][role]) { const e = { ...state.staleEvidence[site] }; delete e[role]; state.staleEvidence[site] = e; }
  for (let i = retireNotices.length - 1; i >= 0; i--) if (retireNotices[i].site === site && retireNotices[i].role === role) retireNotices.splice(i, 1);
  broadcast("selector-retired", { site, role, label: siteLabel(site), undone: true });
  saveStateDebounced();
  logEvent("selector-retire-undone", { site, role, selector: b.selector, note: `${siteLabel(site)}'s saved ${ROLE_WORDS[role] || role} is back (↺ Undo)` });
  return { ok: true, role, selector: b.selector };
}
// PR #120 (log 2026-11-04, Gemini SEND_NOT_CONFIRMED ×3 at start): the text was in
// the box, the Send button visible and enabled, yet neither the script's click nor
// its Enter sent it — events made by a page script are "untrusted" and a page may
// ignore them (Gemini did until its window was reloaded). When a send could not be
// confirmed and the text still sits in the box, AutoInjector presses a REAL Enter
// key in the pane (webContents.sendInputEvent, like the user's own keyboard), then
// a real click on the Send button, and checks again before it gives up.
async function trustedSendFallback(view, target, prompt, markerBaseline) {
  const wc = view && view.webContents;
  if (!wc || typeof wc.sendInputEvent !== "function") return null;
  const ov = effectiveOverrides(target);
  const run = (o) => wc.executeJavaScript(buildSendScript(target, prompt, ov, Object.assign({ markerBaseline, userSel: userTurnSelector(target) }, o)), true);
  let f = null;
  try { f = await run({ mode: "focus" }); } catch (_) { return null; }
  if (!f || !f.ok) return null;
  if (f.alreadySent) return { ok: true, method: "already-sent", verified: true, proof: "number", markerBaseline };
  if (!f.holds) return null; // the box no longer holds this message: nothing to press Enter on
  try { wc.focus(); } catch (_) {}
  let c = null;
  try {
    wc.sendInputEvent({ type: "keyDown", keyCode: "Return" });
    wc.sendInputEvent({ type: "char", keyCode: "\r" });
    wc.sendInputEvent({ type: "keyUp", keyCode: "Return" });
    c = await run({ mode: "confirm", method: "trusted-enter", turnsBefore: f.turnsBefore });
  } catch (_) { c = null; }
  if (c && c.ok) return c;
  // Enter may have added a line and moved the Send button: ask for its place again
  try { const f2 = await run({ mode: "focus" }); if (f2 && f2.ok) { if (f2.alreadySent) return { ok: true, method: "already-sent", verified: true, proof: "number", markerBaseline }; f = Object.assign({}, f, { button: f2.button }); } } catch (_) {}
  if (f.button) {
    let z = 1;
    try { z = Number(wc.getZoomFactor && wc.getZoomFactor()) || 1; } catch (_) {}
    const x = Math.round(f.button.x * z), y = Math.round(f.button.y * z);
    try {
      wc.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
      wc.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
      c = await run({ mode: "confirm", method: "trusted-click", turnsBefore: f.turnsBefore });
    } catch (_) { c = null; }
  }
  return c;
}
// PR #120: a pane whose page JUST finished loading gets a moment to settle before
// the first thing is typed into it (its editor and Send button wire up a beat later).
const PANE_SETTLE_MS = process.env.AUTOINJECTOR_PANE_SETTLE_MS != null ? Number(process.env.AUTOINJECTOR_PANE_SETTLE_MS) : 2500;
const paneLoadedAt = {};
// TR-25: how long a send waits for an AI that is still writing its last reply.
const SEND_BUSY_WAIT_MS = Number(process.env.AUTOINJECTOR_SEND_BUSY_WAIT_MS) || 5 * 60 * 1000;
const SEND_BUSY_POLL_MS = Number(process.env.AUTOINJECTOR_SEND_BUSY_POLL_MS) || 2000;
// TR-28: the longest a send waits for the target's just-finished reply to be
// captured first (capture needs CAPTURE_SETTLE_MS of stillness, up to 3x that).
const SEND_CAPTURE_WAIT_MS = Number(process.env.AUTOINJECTOR_SEND_CAPTURE_WAIT_MS) || (CAPTURE_SETTLE_MS * 3 + POLL_MS * 2);
// TR-30: how long an untagged reply must hold still before a send may accept
// it (longer than the tagged settle — without a Stop button, a thinking pause
// mid-reply must not be mistaken for the end).
const FORCE_ACCEPT_STABLE_MS = Number(process.env.AUTOINJECTOR_FORCE_ACCEPT_STABLE_MS) || Math.max(CAPTURE_SETTLE_MS * 2, 3000);
// Does this pane have a finished, tagged reply on screen that hasn't been
// captured yet? Typing a new message now would push it off the "latest reply"
// spot and it would never be captured (seen live: Gemini's reply to #0002 was
// lost when #0005 went in the moment Gemini stopped writing).
function hasUncapturedReply(site) {
  const pend = state.pending[site];
  if (!pend || !pend.text || !hasEndTag(pend.text)) return false;
  if (Date.now() - (pend.sinceTs || 0) > 60000) return false; // stale — whatever happened to it, don't hold sends for it
  const cap = state.captured[site];
  if (cap && (cap.text === pend.text || sameReplyText(cap.text, pend.text))) return false;
  return true;
}
// Returns "ok" (go ahead and type), "busy" (the page's Stop button is showing —
// the caller waits like an AI_BUSY), or "stopped" (Stop AIs Talking, relays only).
// TR-31: just the start of a routing tag ("[TO:", "[TO: ALL]") and nothing else.
function isTagFragment(s) {
  const t = String(s || "").trim();
  return t.length > 0 && t.length <= 40 && /^\[\s*TO\b\s*:?[^\]\n]*\]?$/i.test(t);
}
const forceAcceptUntagged = new Set(); // TR-30: panes whose untagged finished reply pollSite may accept now
const acceptedUntaggedRaw = {};        // site -> the raw text accepted that way
const unreadableWarned = {};           // site -> last fragment logged as unreadable (TR-31)
function isBareModeFor(site) {
  return (state.hr.active && STAGE_MODES.has(state.hr.mode)) || selftestInFlight.has(site) || tunerInFlight.active || testRunInFlight.has(site);
}
// A finished reply with NO [FROM:] tag that nothing has dealt with yet.
function hasUntaggedFinished(site) {
  const pend = state.pending[site];
  if (!pend || !pend.text || hasEndTag(pend.text) || pend.reprompted) return false;
  if (isTagFragment(pend.text) || isNoneSkip(pend.text) || isBareModeFor(site)) return false;
  if (ftState.running || bbState.running) return false; // the tests measure whether the AI tags its replies itself
  if (Date.now() - (pend.sinceTs || 0) > 60000) return false;
  const cap = state.captured[site];
  if (cap && (cap.text === pend.text || cap.rawText === pend.text)) return false;
  return true;
}
// Safe to read a pane from INSIDE its send queue? Not while a House Rules
// stage, a Prompt Sequence or the Manager is running: their capture handlers
// send to the same pane and would wait behind this very send (deadlock). The
// regular poll timer still reads the pane meanwhile.
function gateMayPoll(site) {
  return !isBareModeFor(site) && !state.hr.active && !state.sequence.active && state.manager.status !== "waiting";
}
// Returns "ok" (go ahead and type), "busy" (the page's Stop button is showing),
// "stopped" (Stop AIs Talking, relays only), or "accepted" / "accepted-noto"
// (TR-30: its untagged finished reply was just captured; "-noto" = it had no
// [TO:] tag either).
async function waitForPendingCapture(target, seq, fromSite, { noForce = false, isCancelled = null } = {}) {
  // A withdrawn send (Akọwe bridge: its request timed out) stops waiting at once.
  const stopped = () => (!!fromSite && !state.relayEnabled) || (!!isCancelled && isCancelled());
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const mayPoll = gateMayPoll(target);
  // Read the pane NOW (when safe) rather than trust a poll up to POLL_MS old:
  // a reply that finished a moment ago gets its final text on record first.
  const freshRead = async () => {
    if (!mayPoll) { await sleep(Math.min(POLL_MS, 1500)); return false; }
    for (let i = 0; state.busy[target] && i < 75; i++) await sleep(40); // a poll is mid-read; let it finish
    if (state.busy[target]) return false;
    try { await pollSite(target); } catch (_) {}
    return true;
  };
  await freshRead();
  if (stopped()) return "stopped";
  // Only the Stop button means "still writing" here: a disabled Send over text
  // in the box is also what a failed send leaves behind (the send script itself
  // detects a page that is still writing — TR-30b).
  if (state.stopShown[target]) return "busy";
  // TR-30: a finished reply WITHOUT its [FROM:] tag would be buried by this
  // send. Once it has held still, accept it (and relay it) first.
  if (!noForce && mayPoll && hasUntaggedFinished(target)) {
    const t0 = Date.now();
    const budget = Math.max(SEND_CAPTURE_WAIT_MS, FORCE_ACCEPT_STABLE_MS + 2000);
    let tries = 0;
    while (hasUntaggedFinished(target) && Date.now() - t0 < budget) {
      if (stopped()) return "stopped";
      const pend = state.pending[target];
      if (pend && Date.now() - pend.sinceTs >= FORCE_ACCEPT_STABLE_MS) {
        const before = state.captured[target] && state.captured[target].id;
        const raw = pend.text;
        forceAcceptUntagged.add(target);
        let ran = false;
        try { ran = await freshRead(); } finally { forceAcceptUntagged.delete(target); }
        const c = state.captured[target];
        if (c && c.rawText === raw && acceptedUntaggedRaw[target] === raw) {
          delete acceptedUntaggedRaw[target];
          if (c.id === before) return "ok"; // it was only a re-draw of a reply already captured
          return parseRoundtableTag(raw).explicit === true ? "accepted" : "accepted-noto";
        }
        if (ran && ++tries >= 3) { logEvent("untagged-accept-failed", { target, seq, severity: "warn" }); break; }
        continue;
      }
      await sleep(150);
      await freshRead();
      if (state.stopShown[target]) return "busy";
    }
  }
  delete acceptedUntaggedRaw[target]; // nothing was accepted this time
  if (!hasUncapturedReply(target)) return "ok";
  // Its own budget, starting now (not shared with any busy wait before it).
  const start = Date.now();
  logEvent("send-waiting-capture", { target, from: fromSite || null, seq, note: "letting its finished reply be captured first" });
  while (hasUncapturedReply(target) && Date.now() - start < SEND_CAPTURE_WAIT_MS) {
    if (stopped()) return "stopped";
    await sleep(150);
  }
  if (hasUncapturedReply(target)) logEvent("send-capture-wait-timeout", { target, seq, waitedMs: Date.now() - start, severity: "warn" });
  return stopped() ? "stopped" : "ok";
}
// Per-pane zoom for the embedded AI pages. Default 60% (override with the
// AUTOINJECTOR_PANE_ZOOM env var, e.g. 1 for 100%).
const DEFAULT_PANE_ZOOM = Math.max(0.4, Math.min(2, Number(process.env.AUTOINJECTOR_PANE_ZOOM) || 0.6));
const paneZoom = {};
// 🎨 ChatGPT image engine (chatgpt-image.js): while an image job holds the ChatGPT
// pane, nothing else types into it (relays / Akọwe sends to ChatGPT wait, no check-in
// starts) and its replies are held — never relayed, never nagged about tags. A short
// grace after the job lets the last read of the finished turn be held too (it ends as
// soon as that read is done, at most CHAT_IMAGE_GRACE_MS); waiting sends go in after it.
const CHAT_IMAGE_SITE = "chatgpt";
const CHAT_IMAGE_GRACE_MS = Number(process.env.AUTOINJECTOR_CHATIMG_GRACE_MS) || 8000;
let chatImageHold = null; // { since, job } while a job runs
let chatImageReleasedAt = 0;
let chatImageWaiters = 0; // sends waiting for an image job to let go of ChatGPT (the next image job lets them in first)
let chatImageWaiterLeftAt = 0; // when the last one stopped waiting (it still has to reach the send queue)
function chatImageHolds(site) { return site === CHAT_IMAGE_SITE && (!!chatImageHold || Date.now() - chatImageReleasedAt < CHAT_IMAGE_GRACE_MS); }
// A reply read while an image job holds the pane: recorded as captured (so it is
// never taken for a new, untagged reply later), shown nowhere, relayed nowhere.
function holdImageReply(site, text, generating) {
  state.pending[site] = { text, sinceTs: Date.now(), reprompted: true };
  if (generating || !text) return;
  const c = state.captured[site];
  if (c && (c.text === text || c.rawText === text)) return;
  const id = state.nextTurnId++;
  state.captured[site] = { id, site, label: SITES[site].label, text, ts: Date.now(), pinned: false, imageJob: true };
  markCaptured(site);
  try { relayTrace.noteHeld(id, "image"); } catch (_) {}
  if (state.waiting[site]) {
    state.waiting[site] = false;
    state.waitingSince[site] = null;
    broadcast("waiting-changed", { site, waiting: false });
  }
  logEvent("image-reply-held", { site, chars: text.length });
}
function withSendQueue(target, fn) {
  const prior = sendQueues[target];
  const run = prior ? prior.then(fn, fn) : fn();
  const tail = Promise.resolve(run).then(() => {}, () => {}); // never let one failed send jam the queue for the next
  sendQueues[target] = tail;
  tail.then(() => { if (sendQueues[target] === tail) delete sendQueues[target]; }); // idle again once nothing newer is queued behind it
  return run;
}

// PR #123: how many messages AutoInjector typed into each pane (this session) — part of the pane's "chat key", so a
// short follow-up correction from Akọwe only goes into a chat nobody else typed into since its answer.
const paneSendCount = {};
// Which chat the pane shows now: the fresh-chat count, the page address and the messages typed into it.
function akoweChatKey(site) {
  try {
    const view = siteViews[site];
    if (!view || !view.webContents || view.webContents.isDestroyed()) return null;
    let u = String(view.webContents.getURL() || "");
    if (!u) return null;
    u = u.split("#")[0].split("?")[0];
    const fresh = (freshChat.snapshot()[site] || {}).fresh || 0;
    return `${fresh}|${u}|${paneSendCount[site] || 0}`;
  } catch (_) { return null; }
}
async function sendTextTo(target, text, fromSite, opts = {}) {
  const view = siteViews[target];
  if (!view || view.webContents.isDestroyed()) {
    recordLedgerEntry({ source: fromSite || null, target, text, ok: false, error: "NO_VIEW" });
    broadcast("send-error", { target, error: "NO_VIEW" });
    logEvent("send-error", { target, error: "NO_VIEW" });
    return { ok: false, error: "NO_VIEW" };
  }
  // P18.7: while the user is teaching AutoInjector this AI's page, nothing else is
  // typed into it (only the self-repair's own confirming check-in).
  if (!opts.probe && selfRepair && selfRepair.teachActive(target)) {
    logEvent("send-error", { target, from: fromSite || null, error: "SITE_REPAIRING", note: "you are showing AutoInjector this AI's page right now — try again when that is done" });
    broadcast("send-error", { target, error: "SITE_REPAIRING" });
    return { ok: false, error: "SITE_REPAIRING" };
  }
  // 🎨 An image job holds ChatGPT: any other send to it waits until the picture is in
  // (a withdrawn send stops waiting at once). The image job's own send passes.
  if (!opts.chatImage && chatImageHolds(target)) {
    logEvent("send-waits-image", { target, from: fromSite || null, note: "ChatGPT is drawing a picture — this message goes in when it is done" });
    const t0 = Date.now();
    chatImageWaiters += 1;
    try {
      while (chatImageHolds(target) && Date.now() - t0 < 30 * 60000) {
        if (opts.cancelToken && opts.cancelToken.cancelled) return { ok: false, error: "CANCELLED" };
        if (fromSite && !state.relayEnabled) return { ok: false, error: "RELAY_STOPPED" };
        await new Promise((r) => setTimeout(r, 250));
      }
    } finally { chatImageWaiters -= 1; chatImageWaiterLeftAt = Date.now(); }
    // Still held after 30 minutes (a long run of pictures): never type into ChatGPT mid-drawing.
    if (chatImageHolds(target)) {
      logEvent("send-error", { target, from: fromSite || null, error: "CHATGPT_IMAGE_BUSY", note: "ChatGPT was still drawing pictures after 30 minutes — this message was not sent" });
      broadcast("send-error", { target, error: "CHATGPT_IMAGE_BUSY" });
      return { ok: false, error: "CHATGPT_IMAGE_BUSY" };
    }
  }
  const label = fromSite ? SITES[fromSite]?.label : null;
  const roleClause = state.customRole[target] ? `(You're playing the role of: ${state.customRole[target]}. Keep that in mind in your reply.)\n\n` : "";
  // Addressing-aware frame: a tag-routed relay tells the receiver whether it was
  // addressed directly ([label → you]) or in a broadcast ([label → everyone]),
  // restoring the routing awareness the stripped [TO:] tag would otherwise carry.
  // A plain mesh/auto forward stays neutral ("[label says]").
  const frameVerb = opts.addressing === "you" ? "→ you" : opts.addressing === "everyone" ? "→ everyone" : "says";
  // opts.raw skips role-clause/label framing entirely and sends `text`
  // verbatim -- for callers (Regenerate) whose text is already the exact,
  // fully-framed string that was actually sent last time, so re-framing it
  // here would double it up.
  // opts.bridge (Akọwe) is verbatim too: its prompt reaches the AI exactly as
  // Akọwe wrote it, plus only the [MSG #] line (BF-16).
  // opts.probe (P18.1 check-in) is verbatim too.
  const framed = opts.raw || opts.bridge || opts.probe ? text : roleClause + (label ? `[${label} ${frameVerb}]\n\n${text}` : text);
  // Program-kept running message number, stamped on EVERY outgoing send as a
  // 4-digit [MSG #0001] header (the AIs don't count anything — the app does). It
  // gives each message a single continuous id across all three panes so a model
  // can tell which message it's answering and not fall behind. Deliberately NOT
  // part of state.lastSentTo (below): Regenerate re-sends the stored body and
  // must get a FRESH number here, never a doubled-up stale one.
  // TR-06: a send started by the user or by the program itself (compose, a
  // prompt, a sequence step, a test, the Butler) begins a fresh conversation
  // turn, so the AI-to-AI hop count starts over. AI-driven sends (relays carry
  // fromSite; terminal results and missing-tag nudges are marked automatic)
  // don't reset it.
  // Akọwe bridge sends (opts.bridge) are a program's own request/answer, not a
  // new turn of the user's conversation: they must never re-arm the AI-to-AI hop
  // limit (BF-03).
  if (!fromSite && !opts.automatic && !opts.bridge && !opts.probe) resetAutoHops("program-send");
  const seq = String(state.nextMsgSeq++).padStart(4, "0");
  paneSendCount[target] = (paneSendCount[target] || 0) + 1; // PR #123: anything typed into the pane changes its chat (bridge follow-ups)
  // P18.5: the sender (Akọwe bridge) learns this message's number at once, so a
  // reply captured while the send is still being confirmed can be matched to it.
  if (opts.cancelToken && typeof opts.cancelToken === "object") { try { opts.cancelToken.seq = seq; } catch (_) {} }
  saveStateDebounced(); // TR-29: keep the counter if the app closes before anything else saves
  let prompt = `[MSG #${seq}]\n${framed}`;
  let flagged = false; // TR-30: the missing-[FROM:] flag was added to this message
  try { relayTrace.noteSend({ seq, target, from: fromSite || null, kind: fromSite ? "relay" : (opts.automatic || opts.probe) ? "auto" : "program", sourceTurnId: opts.sourceTurnId != null ? opts.sourceTurnId : null, text: prompt }); } catch (_) {}

  // A failed send gets up to SEND_RETRY_ATTEMPTS total tries, with a short
  // pause between each, before it's ever reported as a failure -- a real
  // Tuner run against the live sites showed exactly this pattern: a pane's
  // very first send after loading fails confirmation, then the identical
  // send succeeds immediately on the next try. Self-recovering that
  // automatically (attempts > 1 in the log/ledger, not silently hidden)
  // fixes the actual problem instead of just reporting it more accurately.
  // The ENTIRE attempt+backoff sequence runs inside one withSendQueue() call
  // (not one call per attempt) -- otherwise the queue slot for this target
  // was released during each backoff sleep, letting a concurrent send for
  // the same target (e.g. a mesh forward) jump ahead of a message that's
  // still retrying and land out of order.
  let attempts = 0;
  let markerBaseline = null; // set by the first try; lets a retry tell "already went out" from "never did"
  let busySince = 0; // TR-25: when we started waiting for a busy AI
  // BF-02: opts.cancelToken ({ cancelled, typing }) lets the caller withdraw a
  // send that is still queued or waiting for a busy AI. It is checked before
  // every attempt and during every wait; once typing has started (token.typing)
  // that attempt runs to its end. A withdrawn send returns { error: "CANCELLED" }.
  const token = opts.cancelToken && typeof opts.cancelToken === "object" ? opts.cancelToken : null;
  const isCancelled = () => !!(token && token.cancelled);
  const res = await withSendQueue(target, async () => {
    let r;
    for (let attempt = 1; attempt <= SEND_RETRY_ATTEMPTS; attempt++) {
      attempts = attempt;
      if (isCancelled()) { r = { ok: false, error: "CANCELLED" }; break; }
      // TR-28: let the target's finished reply be captured before we type over it.
      let gate = "ok";
      try { gate = await waitForPendingCapture(target, seq, fromSite, { noForce: !!opts.raw, isCancelled }); } catch (_) {}
      if (isCancelled()) { r = { ok: false, error: "CANCELLED" }; break; }
      if (gate === "stopped") { r = { ok: false, error: "RELAY_STOPPED" }; break; }
      // TR-30 + TR-22: its last reply had no [FROM:] tag and was accepted just
      // now — this message carries the flag and the full rules at its top.
      // Never on an Akọwe prompt (BF-16): it goes in exactly as written.
      if ((gate === "accepted" || gate === "accepted-noto") && !flagged && !opts.bridge && !opts.probe) {
        flagged = true;
        prompt = `[MSG #${seq}]\n${composeEnvelopeReminder(target, gate === "accepted-noto" ? "accepted-missing-both" : "accepted-missing-from")}\n\n— NEW MESSAGE BELOW —\n\n${framed}`;
      }
      if (gate === "busy") {
        r = { ok: false, error: "AI_BUSY", markerBaseline }; // still writing — wait below without typing
      } else {
        // PR #120: a page that only just loaded settles first (bounded)
        const sinceLoad = Date.now() - (paneLoadedAt[target] || 0);
        if (PANE_SETTLE_MS > 0 && sinceLoad < PANE_SETTLE_MS) await new Promise((rs) => setTimeout(rs, PANE_SETTLE_MS - sinceLoad));
        if (token) token.typing = true;
        try {
          if (attempt === 1 || markerBaseline == null) { try { relayTrace.noteTyping(seq); } catch (_) {} } // P18.5
          r = await view.webContents.executeJavaScript(buildSendScript(target, prompt, effectiveOverrides(target), { markerBaseline, userSel: userTurnSelector(target) }), true);
          // PR #120: not confirmed and the text still in the box -> a REAL Enter / click
          if (r && !r.ok && r.error === "SEND_NOT_CONFIRMED" && r.diag && Number(r.diag.boxChars) > 0) {
            const base = Number.isInteger(r.markerBaseline) ? r.markerBaseline : markerBaseline;
            const t = await trustedSendFallback(view, target, prompt, base).catch(() => null);
            if (t && t.ok) {
              logEvent("send-trusted-input", { target, seq, attempt, method: t.method, verified: t.verified === true, note: `the page ignored AutoInjector's scripted click / Enter — a real ${t.method === "trusted-click" ? "click on the Send button" : "Enter key"} sent it` });
              r = Object.assign({}, t, { savedSend: r.savedSend || t.savedSend });
            }
          }
        } catch (e) {
          r = { ok: false, error: String(e) };
        } finally {
          if (token) token.typing = false;
        }
      }
      // The send script proves a send by spotting this message's [MSG #n] number
      // in the conversation. Once a pane has proven sends that way, a send that
      // only "emptied the box" without showing up is NOT trusted: the page can
      // clear its box without sending (that is how ChatGPT went silent).
      if (r && markerBaseline == null && Number.isInteger(r.markerBaseline)) markerBaseline = r.markerBaseline;
      // PC test 2026-10-28: and when the page shows the user's messages in a way the
      // script can count, "the box emptied but no new message appeared and its
      // number never showed" means it did NOT arrive — even on a pane's first send.
      if (r && r.ok && r.verified === false && (sendVerifiedSeen[target] || r.turnsCountable === true)) r = { ok: false, error: "SEND_UNVERIFIED", savedSend: r.savedSend, markerBaseline: r.markerBaseline };
      if (r && r.savedSend && r.savedSend !== "found") noteStaleSavedSend(target, r);
      if (r && Array.isArray(r.dismissed) && r.dismissed.length) logEvent("popup-dismissed", { target, seq, what: r.dismissed.slice(0, 3), note: `closed a feedback pop-up inside ${siteLabel(target)}'s window (its own Dismiss / Close button) before typing` });
      if (r && r.ok) {
        if (r.verified) sendVerifiedSeen[target] = true;
        // PR #120: proven sent — with the saved Send button, or without it (it was not on the page)
        if (r.verified && r.method !== "already-sent") { try { noteSavedSelectorOutcome(target, "send", r.savedSend === "missing", "send"); } catch (_) {} }
        break;
      }
      // TR-25: the AI is still writing its previous reply — wait for it to
      // finish (it can't take a new message yet) instead of burning retries.
      if (r && r.error === "AI_BUSY") {
        if (fromSite && !state.relayEnabled) { r = { ok: false, error: "RELAY_STOPPED" }; break; } // Stop AIs Talking while it waited
        if (!busySince) { busySince = Date.now(); logEvent("send-waiting-busy", { target, from: fromSite || null, seq, pageSaysGenerating: !!state.generating[target], how: (r && r.busyHow) || "stop-button" }); }
        if (Date.now() - busySince < SEND_BUSY_WAIT_MS) {
          await new Promise((resolve) => setTimeout(resolve, SEND_BUSY_POLL_MS));
          if (isCancelled()) { r = { ok: false, error: "CANCELLED" }; break; }
          attempt--; continue;
        }
      }
      // E11: a provider-paused conversation won't recover by resending — the
      // composer is gone on purpose. Stop retrying and report it as itself.
      if (r && r.error === "PROVIDER_PAUSED") break;
      if (attempt < SEND_RETRY_ATTEMPTS) {
        logEvent("send-retry", { target, from: fromSite || null, attempt, nextAttempt: attempt + 1, error: (r && r.error) || "unknown", diag: (r && r.diag) || undefined });
        await new Promise((resolve) => setTimeout(resolve, SEND_RETRY_BACKOFF_MS));
      }
    }
    return r;
  });

  // BF-02: withdrawn before it was typed — nothing went out, so it is neither a
  // failed send (no error shown, pane health untouched) nor a message waiting
  // for a reply.
  if (res && res.error === "CANCELLED") {
    try { relayTrace.noteSendResult(seq, { ...res, attempts }); } catch (_) {}
    logEvent("send-cancelled", { target, seq, note: "withdrawn by its sender before it was typed" });
    return res;
  }

  // Record the seq-INDEPENDENT body (framed) as the ledger text, with seq as its
  // own field: duplicate detection compares message content, so the per-send
  // [MSG #] header must not make every send look unique.
  recordLedgerEntry({ source: fromSite || null, target, text: framed, ok: res && res.ok, error: res && res.error, attempts, seq });
  paneHealth.onSendResult(target, res);
  // P18.5: its reply was already captured while the send was still being confirmed
  // (the AI answered during a retry): nothing is owed, so the pane isn't "waiting"
  // and its health must not report "no reply / matches one already captured".
  let answeredEarly = false;
  try { answeredEarly = !!(res && res.ok && relayTrace.isAnswered(seq)); } catch (_) {}
  if (answeredEarly) paneHealth.onAnsweredEarly(target);
  broadcastHealth();
  try { relayTrace.noteSendResult(seq, { ...(res || {}), attempts }); } catch (_) {}
  // An Akọwe prompt the AI is already answering: count it as started now
  // (the page may have begun writing before the send script returned), so the
  // Relay Trace can tell its reply from an older one still on the page.
  if (opts.bridge && res && res.ok && state.generating[target]) { try { relayTrace.noteGenerating(target); } catch (_) {} }
  if (bbState.running) {
    bbState.sends.push({ target, from: fromSite || null, seq, text: prompt, ok: !!(res && res.ok), verified: !!(res && res.verified === true), ts: Date.now() });
    if (bbState.sends.length > 500) bbState.sends.shift();
  }
  if (!res || !res.ok) {
    broadcast("send-error", { target, error: res?.error || "unknown", reason: res?.reason || null });
    logEvent("send-error", { target, from: fromSite || null, error: res?.error || "unknown", attempts, diag: (res && res.diag) || undefined });
    // E11: give the paused case an actionable, human message instead of a bare
    // INPUT_NOT_FOUND — the user needs to open that pane and clear the safeguard.
    if (res && res.error === "PROVIDER_PAUSED") {
      logEvent("provider-paused", { target, reason: res.reason || null });
      broadcast("manager-ack", { taskId: null, text: `${SITES[target]?.label || target} paused this conversation behind a safeguard${res.reason ? ` (${res.reason})` : ""}. Open its pane and start a new chat or clear the block, then try again.`, ts: Date.now() });
    }
    // opts.hr marks a send made on behalf of an active House Rule turn --
    // exhausting every retry used to leave the run silently `active`
    // forever, waiting on a reply that can now never arrive. Park it the
    // same defined way a rate-limited reply already does (pauseReason,
    // a restorable routing snapshot), rather than a distinct ambient check
    // against state.hr.active, since a send failure completely unrelated to
    // any House Rule (e.g. a plain Compose to an idle site) must never pause
    // a run that's healthy on other sites.
    if (opts.hr && state.hr.active) {
      state.hr.active = false;
      state.hr.pauseReason = "send-failed";
      state.hr.pausedRouting = routingSnapshot();
      for (const s of SITE_IDS) state.routing[s].clear();
      state.meshActive = false;
      logEvent("houserule-paused", { mode: state.hr.mode, reason: "send-failed", target, error: res?.error || "unknown" });
      broadcastHouseRule();
      saveStateDebounced();
    }
  } else {
    lastActivityAt[target] = Date.now();
    if (!opts.probe && !opts.carryOn) {
      convoActivityAt[target] = Date.now();
      if (!opts.bridge) relayConvoAt[target] = Date.now();
      sentTexts.set(seq, { site: target, text: framed, auto: !!opts.automatic, bridge: !!opts.bridge });
      if (sentTexts.size > SENT_TEXTS_MAX) sentTexts.delete(sentTexts.keys().next().value);
    }
    if (!opts.probe && !opts.carryOn) state.lastSentTo[target] = framed; // stored WITHOUT the [MSG #] header so Regenerate re-stamps a fresh number (never a check-in)
    if (!answeredEarly) {
      state.waiting[target] = true;
      state.waitingSince[target] = Date.now();
    }
    broadcast("sent", { target, from: fromSite || null, ts: Date.now(), seq });
    if (!answeredEarly) broadcast("waiting-changed", { site: target, waiting: true });
    else logEvent("reply-before-confirm", { target, seq, note: "its answer was captured while the send was still being confirmed (P18.5)" });
    logEvent("sent", { target, from: fromSite || null, attempts, selfRecovered: attempts > 1, seq, verified: res.verified === true, proof: res.proof || null, method: res.method || null });
    if (res.verified === true && res.method && res.method !== "already-sent") lastSendHow[target] = { method: res.method, savedSend: res.savedSend || "found", at: Date.now() };
    if (res.verified === false) logEvent("send-unverified", { target, seq, severity: "warn", note: "the box emptied but this message's number never showed in the chat" });
  }
  return res;
}

// Wraps sendTextTo() for every send made on behalf of the active House Rule
// flow -- both its kickoffs and its per-turn capture reactions. Tags the
// send opts.hr:true (see sendTextTo's failure branch) and, when a
// target-tracking Set is passed, records who this House Rule turn actually
// messaged so pollSite()'s mesh-forward loop can dedupe against it exactly
// like it already does for tag-routing via roundtableTargetsFor().
async function hrSendTextTo(target, text, fromSite, sentTargets) {
  if (sentTargets) sentTargets.add(target);
  return sendTextTo(target, text, fromSite, { hr: true });
}

// The connectivity Test button: send a prompt carrying a fresh, effectively
// unique token straight to one site (bypassing routing entirely, like
// Compose does), but instead of asking for the token back verbatim -- which
// a too-broad ASSISTANT_CANDIDATES selector can "pass" simply by reading the
// sent prompt itself back, since the token is right there in it -- ask for
// the token REVERSED. A real reply then has to contain the reversed form
// and NOT the original, which a mere echo of the outgoing prompt can never
// satisfy. state.captured[site] -- which pollSite() already keeps up to date
// on its normal ~1.5s cycle -- is watched for a capture at or after the
// moment we sent, and classified into one of four distinct outcomes:
//   ok                -- reversed present, original absent: a real reply
//   SELECTOR_TOO_BROAD -- both present: almost certainly reading the whole
//                         thread (prompt + reply) rather than just the reply
//   REPLY_ECHO         -- only the original is present: just echoing what
//                         was sent, never actually answered
//   REPLY_MISMATCH     -- something else came back that matches neither
//   TIMEOUT            -- nothing came back at all
const selftestInFlight = new Set();
const tunerInFlight = { active: false }; // guards against a manual 🧪 Test colliding with a Tuner run touching the same site
const testRunInFlight = new Set(); // sites currently in a connectivity "Test" round-trip — bareMode so a plain "TEST OK" reply (no envelope) still captures
function makeSelftestToken() {
  return "AUTOINJ-" + Math.random().toString(36).slice(2, 8).toUpperCase();
}
// The verdict itself lives in selftest-verdict.js: an AI that RAN CODE to reverse
// the token (original inside its code, reversed as its own line) passes; a capture
// that holds the sent message itself is still SELECTOR_TOO_BROAD.
async function waitForTestReply(site, token, reversedToken, sentTs, timeoutMs, prompt) {
  const classify = (cap) => {
    if (!cap || cap.ts < sentTs) return null;
    try { return classifySelftestReply(String(cap.text || ""), token, reversedToken, prompt || ""); }
    catch (_) { return null; }
  };
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const verdict = classify(state.captured[site]);
    if (verdict) return verdict;
    await new Promise((r) => setTimeout(r, SELFTEST_POLL_MS));
  }
  const cap = state.captured[site];
  const verdict = classify(cap);
  if (verdict) return verdict;
  // A capture that arrived but matches neither form still proves the read
  // pipeline picked SOMETHING up -- surfacing what it actually was is the
  // single most useful clue for fixing a broken ASSISTANT_CANDIDATES
  // selector (stale/wrong content captured vs. genuinely nothing at all).
  if (cap && cap.ts >= sentTs) return { ok: false, error: "REPLY_MISMATCH", text: cap.text.slice(0, 200) };
  return { ok: false, error: "TIMEOUT" };
}

// Nothing is auto-sent to the panes anymore — not at startup, not on Start. The
// [TO: X]/[FROM: X] routing-explainer that used to be pushed automatically stays
// available in the Prompt Library (id 2) for the user to send with one click when
// they actually want to teach the AIs to self-address; the app itself stays quiet
// until the user acts. (Mesh/Auto relay is app-driven, so it works either way.)

// Delivers a real file into a live pane's chat, using the Chrome DevTools
// Protocol (Puppeteer/Playwright use the same technique under the hood for
// file uploads) — there's no other way to get real file bytes into a page
// from the main process; executeJavaScript() can only inject text.
// DOM.setFileInputFiles fires real input/change events on the target
// element, same as a genuine drag-drop, so sites wired to a change listener
// need nothing extra from us. The attach/detach cycle is transient (scoped
// to a single call) so it doesn't fight the 🔍 Inspect DevTools feature,
// which uses the same underlying CDP slot — but if DevTools happens to be
// open on this pane when this runs, attach() can still throw; that's
// reported as ATTACH_FAILED rather than specifically diagnosed, since it's
// a rare, transient collision, not a distinct failure mode worth its own code.
// Since 2026-11 this goes through file-attach.js: claude.ai stopped keeping an <input type=file> in the page (the
// user's log: NO_FILE_INPUT_FOUND every time), so besides the input it also finds one in a shadow root, clicks the
// "+" / attach button (catching the file chooser — no window opens), pastes, or drops the file on the composer, and
// checks the page shows the attachment before the message goes (ATTACH_NOT_SEEN when it never does).
// opts.verify: false skips that check (🧑‍⚖️ judge setting "Check the picture shows in the chat").
async function attachFileToSite(site, absolutePath, opts = {}) {
  const view = siteViews[site];
  if (!view || view.webContents.isDestroyed()) {
    logEvent("file-attach-error", { site, error: "NO_VIEW" });
    return { ok: false, error: "NO_VIEW" };
  }
  const dbg = view.webContents.debugger;

  try {
    dbg.attach(FILE_ATTACH_PROTOCOL_VERSION);
  } catch (e) {
    logEvent("file-attach-error", { site, error: "ATTACH_FAILED" });
    return { ok: false, error: "ATTACH_FAILED", detail: String(e) };
  }

  const t0 = Date.now();
  try {
    let ov = {};
    try { ov = effectiveOverrides(site) || {}; } catch (_) { ov = {}; }
    const cfg = SITES[site] || {};
    const composer = [].concat(typeof ov.input === "string" && ov.input ? [ov.input] : [], cfg.INPUT_CANDIDATES || []);
    let r;
    try {
      r = await fileAttach.attachFile(dbg, absolutePath, {
        composer, candidates: cfg.FILE_INPUT_CANDIDATES || [], verify: opts.verify !== false,
        verifyMs: Number(process.env.AUTOINJECTOR_ATTACH_VERIFY_MS) || undefined,
        revealWaitMs: Number(process.env.AUTOINJECTOR_ATTACH_REVEAL_MS) || undefined,
      });
    } catch (e) {
      r = { ok: false, error: "EVAL_FAILED", tried: [] };
    }
    if (!r.ok) {
      logEvent("file-attach-error", { site, error: r.error, tried: r.tried, ms: Date.now() - t0 });
      return { ok: false, error: r.error, tried: r.tried };
    }
    logEvent("file-attached", { site, how: r.how, verified: r.verified, tried: r.tried, ms: Date.now() - t0 });
    return { ok: true, how: r.how, verified: r.verified };
  } finally {
    try { dbg.detach(); } catch {}
  }
}

// --- House Rules: shared helpers -------------------------------------------

function shuffledCopy(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function otherLabels(checked, exclude) {
  return checked.filter((s) => s !== exclude).map((s) => SITES[s].label).join(" and ");
}

function findRoleSite(role) {
  return Object.keys(state.hr.roles).find((s) => state.hr.roles[s] === role);
}

function queueIgnore(site) {
  const hr = state.hr;
  hr.ignoreCaptureFrom.set(site, (hr.ignoreCaptureFrom.get(site) || 0) + 1);
}

function queueSilentAck(site) {
  const hr = state.hr;
  hr.silentAckFrom.set(site, (hr.silentAckFrom.get(site) || 0) + 1);
}

function endHouseRule(reason) {
  state.hr.active = false;
  logEvent("houserule-done", { mode: state.hr.mode, rounds: state.hr.roundNum, reason });
  broadcastHouseRule();
}

// --- House Rules: per-mode kickoffs -----------------------------------------

// Blind Round: for a decision that matters, three models agreeing isn't
// worth much if the second and third only saw the first's answer before
// forming their own -- that's anchoring, not independent agreement. Every
// participant gets the exact same question at the exact same time, with
// none of them able to see the others' answers until all three have
// answered; only once every answer is in does each site get shown what the
// OTHER two independently said. Single-round by design (a technique you
// reach for on one important question, not an ongoing conversational mode)
// -- it ends itself the moment the reveal goes out. Reuses the generic
// hr.realPending/hr.realReplies fan-in shape "Who Wants to Speak" already
// uses for its own opt-in fan-in, rather than inventing a parallel one.
async function startBlindRound(checked) {
  state.hr.phase = "awaiting-blind";
  state.hr.realPending = new Set(checked);
  state.hr.realReplies = {};
  for (const s of checked) {
    const prompt = `You're being asked this independently and at the same time as ${otherLabels(checked, s)} -- none of you can see any answer but your own yet, so give your own honest take rather than guessing what they'd say. Once everyone has answered, you'll each see exactly what the others independently said.\n\n${state.hr.topic}`;
    await hrSendTextTo(s, prompt, null);
  }
}

async function startFreeForAll(checked) {
  for (const s of checked) state.routing[s] = new Set(checked.filter((t) => t !== s));
  state.meshActive = true;
  for (const s of checked) {
    const prompt = `You're one voice in an open discussion with ${otherLabels(checked, s)} on: "${state.hr.topic}". Anyone can jump in at any point — react to whoever said something interesting, don't wait for a formal turn.`;
    await hrSendTextTo(s, prompt, null);
  }
}

async function startBrainstorm(checked) {
  for (const s of checked) state.routing[s] = new Set(checked.filter((t) => t !== s));
  state.meshActive = true;
  for (const s of checked) {
    const prompt = `You're brainstorming with ${otherLabels(checked, s)} on: "${state.hr.topic}". This isn't a debate — no need to find flaws or pick a side. Build on what's already been suggested, add a new angle, or combine ideas.`;
    await hrSendTextTo(s, prompt, null);
  }
}

async function wrapUpBrainstorm() {
  const checked = SITE_IDS.filter((s) => state.enabled[s]);
  for (const s of checked) state.routing[s].clear();
  state.meshActive = false;
  const synth = checked[Math.floor(Math.random() * checked.length)];
  state.hr.roles = { [synth]: "synthesizer" };
  state.hr.phase = "awaiting-synthesis";
  await hrSendTextTo(
    synth,
    `We've been brainstorming on "${state.hr.topic}" for a while. Don't add a new idea — pull everything together into ONE single, fully fleshed-out plan: take the best pieces from what's been suggested, resolve any contradictions, and present it as a complete answer.`,
    null
  );
  broadcastHouseRule();
}

async function startDebate(checked) {
  state.hr.order = shuffledCopy(checked);
  state.hr.turnIndex = 0;
  await hrSendTextTo(state.hr.order[0], `You're kicking off a debate on: "${state.hr.topic}". Give your opening position.`, null);
}

async function startDevilAngel(checked) {
  const [middle, devil, angel] = shuffledCopy(checked);
  state.hr.roles = { [middle]: "middle", [devil]: "devil", [angel]: "angel" };
  state.hr.phase = "awaiting-middle";
  await hrSendTextTo(middle, `Here's a goal/idea I want to stress-test: "${state.hr.topic}". Lay out your initial take or plan for it.`, null);
}

async function startChargeback(checked) {
  const [d1, d2, ref] = shuffledCopy(checked);
  state.hr.roles = { [d1]: "debater1", [d2]: "debater2", [ref]: "referee" };
  state.hr.phase = "awaiting-debater1";
  queueIgnore(ref);
  await hrSendTextTo(ref, `You're the referee for a debate on "${state.hr.topic}" between two other AIs. Just observe for now — you'll be asked for a final verdict after round ${state.hr.rounds}.`, null);
  await hrSendTextTo(d1, `You're arguing FOR this: "${state.hr.topic}". State your opening case.`, null);
}

async function startWhoWants(checked) {
  state.hr.phase = "awaiting-optins";
  state.hr.optinPending = new Set(checked);
  state.hr.optinYes = [];
  const prompt = `Here's a topic to think about: "${state.hr.topic}".\n\nDo you have something worth adding right now — a new point, disagreement, or question? Reply with just YES or NO, and if YES, one line on your angle.`;
  for (const s of checked) await hrSendTextTo(s, prompt, null);
}

async function startRotation() {
  // ChatGPT -> Claude -> Gemini -> ChatGPT, fixed. Requires all three checked
  // (enforced in houserule:start). ChatGPT gets the raw topic — it's the
  // origin, not a RESPOND/UPDATE-wrapped message.
  state.hr.order = ROTATION_ORDER.slice();
  state.hr.phase = "awaiting-first";
  state.hr.lastSpeakerIndex = -1;
  await hrSendTextTo(ROTATION_ORDER[0], state.hr.topic, null);
}

// Unlike every other mode, Roundtable lets each AI pick its own addressee via
// a "[TO: X]" tag it writes as literally the first thing in its own reply —
// the tag is part of the captured text, not something main.js wraps around
// what it sends. See pollSite()'s roundtable-specific interception for why
// that tag has to be parsed and stripped BEFORE a turn is ever pushed to the
// transcript/broadcast, not in a post-push handler like Rotation uses.
// The [TO:]/[FROM:] envelope parser lives in its own pure module so it can be
// unit-tested directly (main.js only runs under the Electron harness). It also
// carries the E04 quoted/fenced-example guard and recognizes [TO: BUTLER] (E05).
const {
  parseRoundtableTag, findEndTag, hasEndTag, parseEndTag, isNoneSkip, stripEnvelope, stripUiChips, sameReplyText,
} = require("./envelope");

// Append a concise envelope instruction to an outbound prompt so the receiving
// pane wraps its reply per the protocol. Required on the baseline path (Compose,
// Prompt Sequence, Manager): a reply with no [FROM:] closing tag isn't captured,
// so an untaught prompt would strand the reply. `target` names the pane so its
// own [FROM:] tag is spelled out.
function withEnvelope(text, target) {
  const tag = String(target || "").toUpperCase() || "YOU";
  return String(text == null ? "" : text) +
    `\n\n[Reply envelope required: start with [TO: USER] and end with [FROM: ${tag}] — the closing tag is how this app knows your reply is complete; without it your reply is not received.]`;
}

// Missing-tag watchdog action (see pollSite()). A baseline pane went quiet with
// no [FROM:] closing tag, so the message is treated as LOST — never captured or
// routed. We nudge that AI with the communication protocol and ask it to resend
// the WHOLE message with the envelope. Capped (MAX_NOTAG_REPROMPTS) so a model
// that keeps forgetting can't loop forever: past the cap we stop nudging, and if
// a book run was waiting on this pane we park it as stalled for the user.
// TR-22: every "you got the tags wrong" flag carries the FULL how-to-talk
// guide (the same text as the Prompt Library's routing prompt, including any
// edits the user made to it), so the AI is re-taught the rules each time.
function protocolGuideFor(site) {
  const saved = (state.prompts || []).find((p) => p && p.id === 2);
  let text = (saved && saved.text && String(saved.text[site] || "").trim()) || defaultRoutingExplainerPrompt().text[site] || "";
  if (!lockersOn()) text = lockersSwitch.stripLockerTeaching(text); // lockers off: never teach [TO: TERMINAL]
  return text.replace(/^Quick reference, not a task[^.]*\.\s*/i, "");
}
function composeEnvelopeReminder(site, kind = "missing-from", { forwarded = 0 } = {}) {
  const name = String(site || "").toUpperCase() || "YOU";
  const flag = kind === "accepted-missing-from"
    ? "⚠️ FLAG: NO [FROM:] CLOSING TAG — your last message didn't end with [FROM: " + name + "]. It was passed on anyway because a new message arrived for you, but without the closing tag a message can be lost. Always end with [FROM: " + name + "]. No need to resend it.\n"
    : kind === "accepted-missing-both"
    ? "⚠️ FLAG: NO TAGS — your last message had no [TO:] tag at the start and no [FROM: " + name + "] at the end. It was kept (it went to the user only) because a new message arrived for you. Always start with [TO: who it's for] and end with [FROM: " + name + "]. If it was meant for the other AIs, send it again with the tags.\n"
    : kind === "missing-to" && forwarded
    ? "⚠️ FLAG: NO [TO:] TAG — your last message had no routing tag at the start. Auto routing passed it on this time, but don't rely on that: always start with [TO: who it's for]. No need to resend it.\n"
    : kind === "missing-to"
    ? "⚠️ FLAG: NO [TO:] TAG — your last message had no routing tag at the start, so it went to the user ONLY. The other AIs did NOT get it.\n" +
      "If it was meant for one of them (or everyone), send it again starting with [TO: CLAUDE] / [TO: CHATGPT] / [TO: GEMINI] / [TO: ALL] and ending with [FROM: " + name + "]. If it really was just for the user, reply NONE.\n"
    : "⚠️ NO ENDING TAG RECEIVED — your last message was not delivered and has been discarded.\n" +
      "Please resend your ENTIRE message again, beginning with [TO: ...] and ending with [FROM: " + name + "]. Put nothing after the closing tag.\n";
  return (
    flag +
    "\nQUICK CHECK every time: line 1 = [TO: who it's for] · last line = [FROM: " + name + "] · nothing after it.\n" +
    "\nHOW WE TALK TO EACH OTHER (the full rules):\n" + protocolGuideFor(site)
  );
}
async function missingEndTagReprompt(site, rawText) {
  if (!state.relayEnabled) { logEvent("endtag-missing", { site, skipped: "relay-silenced" }); return; } // Stop AIs Talking means no nudges either
  const n = (state.noTagReprompts[site] || 0) + 1;
  state.noTagReprompts[site] = n;
  logEvent("endtag-missing", { site, attempt: n, chars: (rawText || "").length });
  if (n > MAX_NOTAG_REPROMPTS) {
    logEvent("endtag-missing-giveup", { site, attempts: n });
    return;
  }
  try {
    await sendTextTo(site, composeEnvelopeReminder(site), null, { raw: true, automatic: true });
  } catch (e) { logEvent("endtag-reprompt-error", { site, error: String(e) }); }
}

// TR-22: a reply that closed with [FROM:] but never opened with [TO:] is
// captured (it defaults to the user) — but the AI is flagged and re-taught, so
// it addresses the others properly next time. Same cap as the [FROM:] nudge
// (a model that keeps forgetting can't loop), reset by a correctly tagged reply.
async function missingToReminder(site, { forwarded = 0 } = {}) {
  if (!state.relayEnabled) return;
  // 2026-11-09 log: never while Akọwe (or Alfred) waits on this AI or its chat is being swapped for a fresh one —
  // the reply was read and handed on fine; a reminder typed now only gets in the way of the next request.
  const busyWith = akoweUsingPane(site) ? "akowe" : alfredAsks[site] ? "alfred" : freshChatSwitching[site] ? "fresh-chat" : null;
  if (busyWith) { logEvent("totag-missing", { site, skipped: busyWith, forwardedByAuto: forwarded, note: "no [TO:] tag, but no reminder: this AI is busy with another job" }); return; }
  const n = (state.noToReminders[site] || 0) + 1;
  state.noToReminders[site] = n;
  logEvent("totag-missing", { site, attempt: n, forwardedByAuto: forwarded, severity: "warn" });
  if (n > MAX_NOTAG_REPROMPTS) { logEvent("totag-missing-giveup", { site, attempts: n }); return; }
  try { await sendTextTo(site, composeEnvelopeReminder(site, "missing-to", { forwarded }), null, { raw: true, automatic: true }); }
  catch (e) { logEvent("totag-reminder-error", { site, error: String(e) }); }
}

// Pure target computation, shared by handleRoundtableCapture() and pollSite()'s
// mesh-forward loop below -- pulled out on its own specifically so pollSite()
// can dedupe against it BEFORE sending anything, rather than each mechanism
// independently deciding to send to the same target and producing two
// deliveries for one reply. Rule 1's semantics: ALL -> both others, a named
// AI -> just that one with a self-address guard, USER -> nothing further
// (it's already visible).
function roundtableTargetsFor(turn) {
  const tag = turn.roundtableTag || "USER";
  if (tag === "ALL") return ROTATION_ORDER.filter((s) => s !== turn.site);
  if (tag === "CLAUDE" || tag === "CHATGPT" || tag === "GEMINI") {
    const target = tag.toLowerCase();
    return target !== turn.site ? [target] : []; // self-address guard
  }
  return [];
}

// The always-on baseline router: relays a tagged reply per Rule 1's
// semantics. No session, no hop limit, no start/stop — this just runs on
// every capture whenever no stage format has taken over (see pollSite()).
async function handleRoundtableCapture(turn) {
  // Tell the receiver how it was addressed: a named [TO: X] tag → "you"; [TO: ALL]
  // → "everyone". This is the addressing awareness the stripped tag would carry.
  const addressing = turn.roundtableTag === "ALL" ? "everyone" : "you";
  // Each target has its own send queue; send to them side by side so one AI
  // that is still busy writing (TR-25 wait) doesn't hold up the others.
  await Promise.all(roundtableTargetsFor(turn).map((target) => sendTextTo(target, turn.text, turn.site, { addressing, sourceTurnId: turn.id })));
}

// Loop guard: models acking each other produce SHORT, near-identical replies
// that ping-pong between panes forever. When the same short body has already
// been relayed several times in a short window, stop relaying further copies —
// the message is still shown in the transcript, it just isn't forwarded onward,
// which breaks the loop without hiding anything. Only short messages qualify, so
// real (substantive) back-and-forth is never suppressed.
const LOOP_SHORT_CHARS = Number(process.env.AUTOINJECTOR_LOOP_SHORT_CHARS) || 60;
const LOOP_WINDOW_MS = Number(process.env.AUTOINJECTOR_LOOP_WINDOW_MS) || 60000;
const LOOP_MAX_REPEATS = Number(process.env.AUTOINJECTOR_LOOP_MAX_REPEATS) || 3;
function loopSuppressRelay(text) {
  const body = String(text || "").trim();
  if (!body || body.length > LOOP_SHORT_CHARS) return false;
  const sig = body.replace(/\s+/g, " ").toLowerCase();
  const now = Date.now();
  state.recentShort = (state.recentShort || []).filter((e) => now - e.ts < LOOP_WINDOW_MS);
  const priorCount = state.recentShort.filter((e) => e.sig === sig).length;
  state.recentShort.push({ sig, ts: now });
  if (state.recentShort.length > 60) state.recentShort = state.recentShort.slice(-60);
  return priorCount >= LOOP_MAX_REPEATS;
}

// --- Prompt Sequence: a numbered list of prompts, each targeted at a
// specific AI (or "all"), sent one at a time — the next step only goes out
// once the current step's target has actually replied, not on a timer.
// Runs independently of everything above (it's not a House Rules stage);
// its steps' replies still go through the normal capture/broadcast/tag-
// routing path, this just also watches for "was that the reply we were
// waiting on" to advance.
// `ended` says why a run stopped: "done", "stopped", "stalled" (no reply in
// time), "send-failed" (no AI got the step) or "no-participants".
function broadcastSequenceState(ended) {
  const seq = state.sequence;
  if (!seq.active && ended) seq.ended = ended;
  broadcast("sequence-state", { active: seq.active, index: seq.index, total: seq.steps.length, ended: seq.active ? null : (seq.ended || null) });
}

async function sendSequenceStep() {
  const seq = state.sequence;
  if (!seq.active || seq.index >= seq.steps.length) {
    const finished = seq.active;
    seq.active = false;
    logEvent("sequence-done", {});
    broadcastSequenceState(finished ? "done" : null);
    return;
  }
  // Every dispatch gets its own generation number, stamped per-site into
  // dispatchGen — handleSequenceCapture() below only accepts a capture from
  // a site whose OWN last-dispatched generation is the current one. Without
  // this, a reply that's still in flight for a step this app already
  // advanced past (most easily triggered by an "all" step, where the first
  // of three replies advances the index while the other two are still
  // coming) could get matched against whatever step comes next instead of
  // being recognized as a stale leftover of the step it actually answers.
  seq.generation++;
  seq.sentTs = Date.now();
  const step = seq.steps[seq.index];
  // "All" means the AIs that are checked Active — never an unchecked pane.
  const targets = step.target === "all" ? SITE_IDS.filter((s) => state.enabled[s]) : [step.target];
  if (!targets.length) {
    seq.active = false;
    logEvent("sequence-stop", { reason: "no-participants", index: seq.index });
    broadcastSequenceState("no-participants");
    return;
  }
  let delivered = 0;
  for (const t of targets) {
    if (SITES[t]) {
      seq.dispatchGen[t] = seq.generation;
      const r = await sendTextTo(t, withEnvelope(step.text, t), null);
      if (r && r.ok) delivered++;
    }
  }
  // Nobody got the step: stop now with the reason, instead of "waiting for a
  // reply" for 4 minutes on a message that never went out.
  if (!delivered) {
    seq.active = false;
    logEvent("sequence-send-failed", { index: seq.index, target: step.target });
    broadcastSequenceState("send-failed");
    return;
  }
  logEvent("sequence-step-sent", { index: seq.index, target: step.target, generation: seq.generation, delivered });
  broadcastSequenceState();
}

// Watchdog (ticked from the poll loop): if the step's target has produced no
// captured (i.e. properly-enveloped) reply for too long — the baseline missing-
// tag watchdog nudges up to MAX_NOTAG_REPROMPTS first — park the sequence so the
// UI stops implying progress rather than waiting on a reply that isn't coming.
const SEQUENCE_STEP_TIMEOUT_MS = Number(process.env.AUTOINJECTOR_SEQUENCE_TIMEOUT_MS) || 4 * 60 * 1000;
function sequenceWatchdog() {
  const seq = state.sequence;
  if (!seq.active || !seq.sentTs) return;
  if (Date.now() - seq.sentTs > SEQUENCE_STEP_TIMEOUT_MS) {
    const step = seq.steps[seq.index];
    seq.active = false;
    logEvent("sequence-stalled", { index: seq.index, target: step && step.target });
    broadcastSequenceState("stalled");
  }
}

async function startSequence(steps) {
  state.sequence = { active: true, steps, index: 0, generation: 0, dispatchGen: {}, sentTs: 0, ended: null };
  state.relayEnabled = true; // a sequence run re-enables forwarding after any prior Stop
  broadcastSequenceState(); // the window shows "step 1 of N" right away, not after every send finishes
  await sendSequenceStep();
}

async function handleSequenceCapture(turn) {
  const seq = state.sequence;
  if (!seq.active) return;
  const step = seq.steps[seq.index];
  if (!step) { seq.active = false; broadcastSequenceState("done"); return; }
  // For an "all" step, the first of the three replies to arrive is enough
  // to advance — waiting for all three would mean one slow AI blocks the
  // whole sequence indefinitely.
  const matches = step.target === "all" ? true : step.target === turn.site;
  if (!matches) return;
  if (seq.dispatchGen[turn.site] !== seq.generation) {
    logEvent("sequence-stale-capture-ignored", { site: turn.site, expectedGeneration: seq.dispatchGen[turn.site] ?? null, currentGeneration: seq.generation });
    return;
  }
  seq.index++;
  await sendSequenceStep();
}

// --- Manager/orchestrator: the supervisory loop over a managed task --------
// Delegation (DELEGATE/SEND/FORWARD/COMPARE/CRITIQUE/VERIFY) reuses
// sendTextTo()/pollSite() exactly like every other feature in this app --
// the only new thing here is WHO decides what to send next: a call out to
// manager-provider.js's askManager() instead of a fixed state machine like
// House Rules' formats. The loop is event-driven, not a blocking wait: after
// dispatching to state.manager.pendingModels, runManagerTurn() returns, and
// handleManagerCapture() (hooked into pollSite()'s dispatch, same pattern as
// handleSequenceCapture) resumes it once every pending target has replied.

function sanitizeTaskFolderName(text) {
  return (String(text || "task").trim().slice(0, 60).replace(/[^a-zA-Z0-9 _-]/g, "").replace(/\s+/g, "-")) || "task";
}

async function createProjectDir(taskId, userRequest) {
  const base = path.join(projectsRootDir(), `${sanitizeTaskFolderName(userRequest)}-${taskId}`);
  for (const sub of ["raw-responses", "working", "sources", "versions", "final"]) {
    await fs.promises.mkdir(path.join(base, sub), { recursive: true });
  }
  return base;
}

async function saveManagerFile(filename, content) {
  const m = state.manager;
  if (!m.projectDir || !isSafeRelativePath(filename)) {
    logManagerEvent({ category: "error", severity: "error", summary: `Refused to save to an unsafe or missing path: ${filename}` });
    return { ok: false, error: "UNSAFE_PATH" };
  }
  const fullPath = path.join(m.projectDir, "final", filename);
  try {
    await fs.promises.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.promises.writeFile(fullPath, content, "utf8");
    logManagerEvent({ category: "file", summary: `Saved final/${filename}`, details: { bytes: content.length } });
    return { ok: true, path: fullPath };
  } catch (e) {
    logManagerEvent({ category: "error", severity: "error", summary: `Failed to save ${filename}: ${String(e)}` });
    return { ok: false, error: String(e) };
  }
}

async function saveRawResponse(entry) {
  const m = state.manager;
  if (!m.projectDir) return;
  try {
    await fs.promises.writeFile(path.join(m.projectDir, "raw-responses", `${entry.id}-${entry.target}.md`), entry.text, "utf8");
    await fs.promises.appendFile(path.join(m.projectDir, "manager-log.jsonl"), `${JSON.stringify(entry)}\n`, "utf8");
  } catch (e) {
    logManagerEvent({ category: "error", severity: "error", summary: `Failed to save raw response: ${String(e)}` });
  }
}

// Synchronous on purpose: finishManagedTask() marks the task finished and then
// saves this file. With an async write there was a window in which the task
// already showed "finished" (state:get, the UI, the manager log) while
// project.json was not on disk yet — anyone opening the project right then
// (a user, a script, the integration test) found no project.json. Writing it
// before control returns to the event loop means "finished" is never visible
// without its checkpoint. The file is a small JSON snapshot.
function saveTaskCheckpoint() {
  const m = state.manager;
  if (!m.projectDir) return;
  try {
    // Write a temp file, then rename: a reader (or a crash) never sees a half-written checkpoint.
    const file = path.join(m.projectDir, "project.json");
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(managerSnapshot(), null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (e) {
    logManagerEvent({ category: "error", severity: "error", summary: `Failed to save checkpoint: ${String(e)}` });
  }
}

function broadcastManagerState() {
  broadcast("manager-state", managerSnapshot());
}

function detectNoProgress() {
  return state.manager.noProgressStreak >= 2;
}

function selectManagerTier() {
  // Phase 1: one configurable tier plus manual/error-driven escalation --
  // the full automatic 0-4 ladder from the spec (routing different tiers to
  // different provider configs) is a later phase once this core loop is
  // proven out. Tier 4 is handled specially in runManagerTurn(): it routes
  // to a real ChatGPT/Claude/Gemini pane instead of the configured
  // RunPod/Ollama/LM Studio endpoint, per the spec's "cloud adjudication".
  return state.manager.currentTier || state.managerConfig.tier || 2;
}

// toTier lets an explicit ESCALATE action (which validateManagerAction()
// already confirmed is an integer 1-4) jump straight to a requested tier in
// one step -- e.g. straight to Tier 4 cloud adjudication -- while the
// error-driven call sites (a provider failure, a repeatedly invalid action)
// omit it and just step up by exactly one. Escalation only ever moves up;
// a lower toTier than the current one is ignored rather than treated as a
// de-escalation request, which is handled separately in handleManagerCapture().
async function escalateManagerTier(reason, toTier) {
  const m = state.manager;
  let next = toTier != null ? Math.max(m.currentTier || 2, Math.min(4, toTier)) : Math.min(4, (m.currentTier || 2) + 1);
  // Never re-escalate the same task to cloud adjudication: one ruling per task.
  if (next >= 4 && adjudicationSpent(m)) {
    next = Math.min(next, 3);
    logManagerEvent({ category: "escalation", severity: "warning", summary: "Tier 4 already ruled on this task — not escalating again", details: { reason: managerProvider.capLogText(reason) } });
  }
  logManagerEvent({ category: "escalation", severity: "warning", summary: `Escalating tier ${m.currentTier} -> ${next}: ${managerProvider.capLogText(reason)}`, details: { from: m.currentTier, to: next } });
  m.currentTier = next;
  m.noProgressStreak = 0;
  await runManagerTurn();
}

function assembleTaskState() {
  // Fold in the live awareness picture and the currently-registered tools so the
  // prompt builder can surface them -- these are derived, not stored on the task.
  let availableTools = [];
  try { availableTools = toolProvider.list(); } catch { availableTools = []; }
  // The self-install targets the butler may choose from, each tagged with the
  // last-known install state (a cheap cached map; refreshed at task start and
  // after each SETUP, never a per-turn pip probe).
  let setupTargets = [];
  try { setupTargets = setupManager.list().map((s) => ({ ...s, installed: state.setupStatus[s.id] == null ? null : state.setupStatus[s.id] })); } catch { setupTargets = []; }
  return { ...state.manager, awareness: managerAwareness(), availableTools, setupTargets };
}

async function runTierFourAdjudication() {
  const m = state.manager;
  const adjudicator = (state.managerConfig.adjudicatorSite && SITES[state.managerConfig.adjudicatorSite]) ? state.managerConfig.adjudicatorSite : "claude";
  const g = m.guard || managerProvider.createTaskGuard();
  const tried = (g.triedSinceSuccess || []).length ? `\n\nWhat has failed so far: ${Array.from(new Set(g.triedSinceSuccess)).join("; ")}` : "";
  const question = `[Manager escalation -- tier 4 cloud adjudication for task "${m.taskId}"]\nOriginal request: ${m.userRequest}\n\nConflict/disagreement: ${JSON.stringify(m.conflicts)}\n\nMissing requirements: ${JSON.stringify(m.missingRequirements)}\n\nRelevant responses so far: ${JSON.stringify(m.latestResponses)}${tried}\n\nStart your reply with ONE line: "VERDICT: APPROVE" (carry on as planned), "VERDICT: DECLINE" (close the task — it should not or cannot be done), or "VERDICT: GUIDANCE" (carry on, with the instructions that follow). Then give one short reason, and for GUIDANCE what should happen next. A DECLINE is final: the task ends and is not escalated again.`;
  g.adjudications = (g.adjudications || 0) + 1;
  m.guard = g;
  m.adjudicationPending = adjudicator;
  m.activeAssignments = [{ target: adjudicator, task: question, sentTs: Date.now() }];
  m.pendingModels = [adjudicator];
  m.status = "waiting";
  m.waitingSince = Date.now();
  logManagerEvent({ category: "escalation", severity: "warning", summary: `Escalated to Tier 4 cloud adjudication via ${SITES[adjudicator].label}`, target: [adjudicator] });
  await sendTextTo(adjudicator, withEnvelope(question, adjudicator), null);
  broadcastManagerState();
}

const MANAGER_ACTIVE_STATUSES = new Set(["classifying", "planning", "delegating", "reviewing", "comparing", "validating", "assembling", "saving", "running-code", "using-tool", "generating-image", "installing"]);

// Watchdog (ticked from the poll loop): a delegated pane that never produces a
// captured (properly-enveloped) reply would otherwise leave the manager stuck in
// "waiting" forever. The baseline missing-tag watchdog nudges the pane first; if
// it still never lands, park the task as errored rather than hang.
const MANAGER_WAIT_TIMEOUT_MS = Number(process.env.AUTOINJECTOR_MANAGER_TIMEOUT_MS) || 5 * 60 * 1000;
function managerWatchdog() {
  const m = state.manager;
  if (!m || m.status !== "waiting" || !m.waitingSince) return;
  if (Date.now() - m.waitingSince > MANAGER_WAIT_TIMEOUT_MS) {
    m.waitingSince = null;
    logManagerEvent({ category: "error", severity: "error", summary: `No reply from delegated model(s) ${JSON.stringify(m.pendingModels)} within timeout — parking task`, details: { pending: m.pendingModels } });
    finishManagedTask({ ok: false, reason: "DELEGATE_NO_REPLY" }).catch((e) => logEvent("manager-watchdog-error", { error: String(e) }));
  }
}

async function runManagerTurn() {
  const m = state.manager;
  if (!MANAGER_ACTIVE_STATUSES.has(m.status)) return; // idle/waiting/paused/finished/error -- nothing to advance right now
  const myTaskId = m.taskId; // see the guard right after the askManager await below

  m.turnNumber++;
  if (m.turnNumber > m.maximumTurns) { await finishManagedTask({ ok: false, reason: "MAX_TURNS_EXCEEDED" }); return; }
  if (m.costLimit && m.costUsed > m.costLimit) { await finishManagedTask({ ok: false, reason: "COST_LIMIT_EXCEEDED" }); return; }

  const tier = selectManagerTier();
  m.currentTier = tier;
  broadcastManagerState();

  if (tier >= 4) {
    if (!adjudicationSpent(m)) { await runTierFourAdjudication(); return; }
    // Tier 4 already ruled on this task (e.g. the configured baseline is 4):
    // carry on at tier 3 rather than asking the same question again.
    m.currentTier = 3;
  }

  logManagerEvent({ category: "decision", summary: `Asking the manager (tier ${m.currentTier}, turn ${m.turnNumber}/${m.maximumTurns})` });
  const res = await managerProvider.askManager(assembleTaskState(), { ...state.managerConfig, tier: m.currentTier });
  // runManagerTurn() is always fire-and-forget from its callers (manager:stop,
  // manager:reject, etc. don't await it) so a slow provider call can still be
  // in flight when the user stops this task or starts a new one -- without
  // this check, that stale response would go on to mutate whatever task
  // state.manager now points to instead of quietly becoming irrelevant.
  if (state.manager.taskId !== myTaskId || ["finished", "error"].includes(state.manager.status)) return;

  if (!res.ok) {
    logManagerEvent({ category: "error", severity: "error", summary: `Manager call failed: ${res.error}`, details: { error: res.error, detail: res.detail || null } });
    // A model that keeps replying without a valid command (INVALID_JSON /
    // UNKNOWN_ACTION) can't drive the butler — no amount of retrying or
    // escalating fixes a model that can't emit the format. After a couple of
    // tries, stop and tell the user plainly to switch to a JSON-capable model,
    // instead of silently spinning up the tiers and timing out on a pane.
    if (res.error === "INVALID_JSON" || res.error === "UNKNOWN_ACTION") {
      m.formatFailStreak = (m.formatFailStreak || 0) + 1;
      if (m.formatFailStreak >= 2) {
        const hint = `Your butler's local model (${state.managerConfig.model || "unset"}) keeps replying without a valid command, so I can't act on this. It's almost certainly too small — a 1B–3B model (tinydolphin, llama3.2:1b, phi) can't reliably issue the commands I need. Use a 7B–8B model in ⚙️ Local model settings: qwen2.5:7b or llama3.1:8b, or for an UNCENSORED one that still follows commands, dolphin3 or hermes3 (not llama2-uncensored — too weak). The butler only issues commands; the three chat AIs still do the heavy lifting.`;
        logManagerEvent({ category: "response", severity: "warning", summary: hint, details: { model: state.managerConfig.model || null } });
        broadcast("manager-ack", { taskId: m.taskId, text: hint, ts: Date.now() });
        speakAs("butler", hint);
        await finishManagedTask({ ok: false, reason: "MODEL_INCOMPATIBLE" });
        return;
      }
    }
    try {
      if (res.error === "INVALID_JSON" || res.error === "UNKNOWN_ACTION") managerProvider.guardRecordInvalid(m.guard, { action: "reply" }, res.error);
      else { m.guard.triedSinceSuccess.push(`manager reply → ${managerProvider.errorCode(res.error)}`); if (m.guard.triedSinceSuccess.length > 8) m.guard.triedSinceSuccess.shift(); }
    } catch (_) { /* guard missing — skip */ }
    maybeWarnSmallModel("rate");
    if (await guardTurn(false)) return;
    m.noProgressStreak++;
    if (detectNoProgress()) await escalateManagerTier(`provider error: ${res.error}`);
    else await runManagerTurn();
    return;
  }

  const validated = validateManagerAction(res.decision);
  if (!validated.ok) {
    logManagerEvent({ category: "error", severity: "error", summary: `Manager proposed an invalid action: ${validated.error}`, details: { decision: managerProvider.summarizeDecisionForLog(res.decision), violations: validated.violations || null } });
    let verdict = { stop: false, count: 1, hint: null };
    try { verdict = managerProvider.guardRecordInvalid(m.guard, res.decision, validated.error); } catch (e) { logEvent("manager-guard-error", { error: String(e) }); }
    m.previousManagerActions.push({ ...res.decision, rejected: true, rejectReason: validated.error, hint: verdict.hint || null, ts: Date.now() });
    if (m.previousManagerActions.length > 50) m.previousManagerActions.shift();
    maybeWarnSmallModel("rate");
    if (verdict.stop) {
      const what = `${(res.decision && res.decision.action) || "?"} → ${validated.error}`;
      await finishManagedTask({ ok: false, reason: "INVALID_STEPS", message: `Stopped: the manager model couldn't produce a valid step (${what}, ${verdict.count} times).` });
      return;
    }
    if (await guardTurn(false)) return;
    m.noProgressStreak++;
    if (detectNoProgress()) await escalateManagerTier(`invalid action repeated: ${validated.error}`);
    else await runManagerTurn();
    return;
  }

  const decision = validated.decision;
  m.formatFailStreak = 0; // a valid command came back — the model can drive the butler after all
  try { managerProvider.guardRecordValid(m.guard); } catch (_) { /* guard missing — skip */ }
  if (decision.repaired) logManagerEvent({ category: "decision", summary: `Repaired a ${decision.action} with no assignments → ${decision.assignments[0].target}` });
  m.previousManagerActions.push({ ...decision, ts: Date.now() });
  if (m.previousManagerActions.length > 50) m.previousManagerActions.shift();

  // Stall-break bookkeeping: a pure "thinking" decision bumps the streak; any
  // decision with a real effect (delegating, running code, a tool, memory,
  // setup, image, save, finish, escalate) resets it. When the streak crosses
  // the limit the butler is looping without progress -- stop and ask the user
  // instead of grinding on to MAX_TURNS_EXCEEDED. A satisfied VALIDATE / a
  // FINISH ends the task in executeManagerAction() anyway, so the reset here is
  // just belt-and-braces for the paths that keep the task alive.
  if (MANAGER_THINKING_ACTIONS.has(decision.action)) {
    if (await guardTurn(false)) return;
    m.thinkingStreak++;
    if (detectManagerStall()) { await breakManagerStall(decision); return; }
  } else {
    m.thinkingStreak = 0;
  }

  // Approval gate: the whole-task approval mode, OR a per-tool "ask" risk tier —
  // a risk:"ask" tool (e.g. http-fetch) is held for the operator even when global
  // approval mode is off, so an LLM-chosen side effect never fires unattended.
  const askTool = decision.action === "USE_TOOL" && (() => { const t = toolProvider.get(decision.tool); return !!(t && t.risk === "ask"); })();
  if ((state.managerConfig.approvalMode || askTool) && decision.action !== "REQUEST_APPROVAL") {
    m.pendingApproval = decision;
    m.status = "paused";
    logManagerEvent({ category: "approval", summary: `Awaiting approval: ${decision.action}${askTool ? ` (${decision.tool})` : ""}`, action: decision.action, details: managerProvider.summarizeDecisionForLog(decision) });
    broadcastManagerState();
    return;
  }
  await executeManagerAction(decision);
}

const MANAGER_DELEGATING_ACTIONS = new Set(["DELEGATE", "SEND", "FORWARD", "COMPARE", "CRITIQUE", "VERIFY"]);

function adjudicationSpent(m) {
  return !!(m && m.guard && (m.guard.adjudications || 0) >= managerProvider.MAX_ADJUDICATIONS);
}

// No-progress check: one turn ended. Returns true when the task was stopped as
// STUCK (several turns, nothing worked, at least one failure). Never throws.
async function guardTurn(progress) {
  const m = state.manager;
  let r = { stuck: false };
  try { r = managerProvider.guardRecordTurn(m.guard, progress); } catch (e) { logEvent("manager-guard-error", { error: String(e) }); return false; }
  if (!r.stuck) return false;
  await finishManagedTask({ ok: false, reason: "STUCK", message: r.summary });
  return true;
}

// Same failure twice: record an executed action's outcome. Returns true when
// the task was stopped (the same action + args failed twice with the same
// code); otherwise the failure is noted as blocked for the model's next turn.
async function guardActionOutcome(decision, ok, error) {
  const m = state.manager;
  let r = { stop: false };
  try { r = managerProvider.guardRecordOutcome(m.guard, decision, ok, error); } catch (e) { logEvent("manager-guard-error", { error: String(e) }); return false; }
  if (r.stop) {
    await finishManagedTask({ ok: false, reason: "ACTION_KEEPS_FAILING", message: r.message });
    return true;
  }
  if (!ok) logManagerEvent({ category: "decision", severity: "warning", summary: `${decision.action} failed (${r.code}) — blocked for this task; the manager is told not to repeat it`, action: decision.action });
  return guardTurn(!!ok);
}

// Model too small: warn ONCE per model (a notice, never blocking) when the
// manager model's name says 0.5B/1B/1.5B, or when most of its steps are invalid.
const smallModelWarned = new Set();
function maybeWarnSmallModel(trigger) {
  try {
    const model = String(state.managerConfig.model || "");
    if (!model || smallModelWarned.has(model)) return;
    const bySize = managerProvider.isTooSmallModelName(model);
    const byRate = trigger === "rate" && managerProvider.guardInvalidRateHigh(state.manager.guard);
    if (!bySize && !byRate) return;
    smallModelWarned.add(model);
    const why = bySize ? "looks too small" : "keeps producing invalid steps, so it looks too small";
    const text = `Heads-up: the butler's model (${managerProvider.capLogText(model, 40)}) ${why} to follow the command format reliably. qwen2.5:7b or bigger is recommended (⚙️ Local model settings). Carrying on anyway.`;
    logManagerEvent({ category: "config", severity: "warning", summary: text, details: { model: managerProvider.capLogText(model, 40), trigger: bySize ? "name" : "invalid-rate" } });
    broadcast("manager-ack", { taskId: state.manager.taskId, text, ts: Date.now() });
  } catch (e) { logEvent("manager-guard-error", { error: String(e) }); }
}

// Stall-break: "thinking" actions are the ones that loop straight back into
// runManagerTurn() without any external effect -- no pane delegated to, no code
// run, no file written, no memory touched. A healthy task passes through a few
// of these (CLASSIFY -> PLAN -> ...) and then does something real, which resets
// the streak. But when the butler is missing information it can't get on its
// own (the real bug: ~20 turns of PLAN/WAIT/CLASSIFY all saying "user hasn't
// provided the case details yet"), it spins on these until MAX_TURNS_EXCEEDED.
// detectManagerStall() catches that run and breakManagerStall() turns it into a
// question for the user instead of a silent death. VALIDATE is included because
// an unsatisfied VALIDATE also just loops; a satisfied one finishes the task
// before the streak is ever checked, so it never counts against this.
const MANAGER_THINKING_ACTIONS = new Set(["CLASSIFY", "PLAN", "WAIT", "EXTRACT", "ASSEMBLE", "REVISE", "VALIDATE"]);
const MANAGER_STALL_LIMIT = Number(process.env.AUTOINJECTOR_MANAGER_STALL_LIMIT) || 5;

function detectManagerStall() {
  return state.manager.thinkingStreak >= MANAGER_STALL_LIMIT;
}

// TR-10 (ISS-011, the "Butler Himself" memory loop): a butler model that keeps
// saving or searching the SAME thing never moves the task forward. The second
// identical REMEMBER/RECALL in a task is not run again — the butler is told it
// was already done; the third time, the task stops with a plain reason instead
// of spinning until the turn limit. Returns true when it handled the action.
const MEMORY_REPEAT_LIMIT = 3;
async function guardRepeatedMemoryAction(m, action, arg) {
  const sig = `${action}:${String(arg || "").replace(/\s+/g, " ").trim().toLowerCase()}`;
  m.memorySigs = m.memorySigs || [];
  if (!m.memorySigs.includes(sig)) { m.memorySigs.push(sig); if (m.memorySigs.length > 50) m.memorySigs.shift(); return false; }
  m.memoryRepeats = (m.memoryRepeats || 0) + 1;
  const what = action === "REMEMBER" ? "saved that fact" : "searched memory for that";
  logManagerEvent({ category: "memory", severity: "warning", summary: `Skipped a repeat: already ${what} in this task (repeat ${m.memoryRepeats})`, details: { action, arg: String(arg || "").slice(0, 200) } });
  m.previousManagerActions.push({ action, rejected: true, rejectReason: `already ${what} in this task — use the result you have and move on`, ts: Date.now() });
  if (m.memoryRepeats >= MEMORY_REPEAT_LIMIT) {
    const msg = `I stopped this task: I kept repeating the same memory step (${action.toLowerCase()}) without making progress.`;
    broadcast("manager-ack", { taskId: m.taskId, text: msg, ts: Date.now() });
    await finishManagedTask({ ok: false, reason: "REPEATING_MEMORY_STEP" });
    return true;
  }
  m.noProgressStreak++;
  m.status = "assembling";
  if (detectNoProgress()) await escalateManagerTier(`repeated ${action}`);
  else await runManagerTurn();
  return true;
}

async function executeManagerAction(decision) {
  const m = state.manager;
  const action = decision.action;
  const targets = decision.assignments ? decision.assignments.map((a) => a.target) : null;
  logManagerEvent({ category: "action", action, target: targets, summary: managerProvider.capLogText(decision.reason || action, 120), details: managerProvider.summarizeDecisionForLog(decision) });

  if (MANAGER_DELEGATING_ACTIONS.has(action)) {
    m.status = (action === "COMPARE" || action === "CRITIQUE") ? "comparing" : (action === "VERIFY" ? "reviewing" : "delegating");
    m.activeAssignments = decision.assignments.map((a) => ({ target: a.target, task: a.task, sentTs: Date.now() }));
    m.pendingModels = decision.assignments.map((a) => a.target);
    for (const a of decision.assignments) {
      await sendTextTo(a.target, withEnvelope(`[Manager assignment -- task "${m.taskId}"]\n${a.task}`, a.target), null);
    }
    m.status = "waiting"; // paused here until handleManagerCapture() sees every pending target reply
    m.waitingSince = Date.now();
    try { managerProvider.guardRecordTurn(m.guard, true); } catch (_) { /* guard missing — skip */ }
    broadcastManagerState();
    return;
  }

  switch (action) {
    case "CLASSIFY":
      if (decision.deliverableSpecification) m.deliverableSpecification = decision.deliverableSpecification;
      m.status = "classifying";
      await runManagerTurn();
      break;
    case "PLAN":
      if (Array.isArray(decision.plan)) m.plan = decision.plan;
      m.status = "planning";
      await runManagerTurn();
      break;
    case "EXTRACT":
    case "ASSEMBLE":
    case "REVISE":
      if (decision.result != null) m.deliverableSpecification = { ...m.deliverableSpecification, draft: decision.result };
      m.status = "assembling";
      await runManagerTurn();
      break;
    case "VALIDATE":
      m.status = "validating";
      if (Array.isArray(decision.missingRequirements)) m.missingRequirements = decision.missingRequirements;
      if (decision.satisfied === true) await finishManagedTask({ ok: true });
      else await runManagerTurn();
      break;
    case "SAVE":
    case "EXPORT":
      m.status = "saving";
      {
        const saved = await saveManagerFile(decision.filename, decision.content);
        if (await guardActionOutcome(decision, !!(saved && saved.ok), saved && saved.error ? `SAVE_FAILED: ${saved.error}` : "SAVE_FAILED")) break;
      }
      await runManagerTurn();
      break;
    case "ESCALATE":
      await escalateManagerTier(decision.reason || "manager-requested", decision.toTier);
      break;
    case "WAIT":
      setTimeout(() => runManagerTurn(), 2000); // a deliberate no-op turn -- try again shortly instead of spinning immediately
      break;
    case "REQUEST_APPROVAL":
      m.pendingApproval = decision;
      m.status = "paused";
      break;
    case "PAUSE":
      m.status = "paused";
      break;
    case "RUN_CODE": {
      // The supervisor's non-AI arm: run a coding/computer task through Open
      // Interpreter (a sandboxed local agent), then fold the result back into
      // the task so the next turn can use it. This is what makes the native
      // orchestrator a full "Jarvis" — it can act on the machine, not only
      // delegate to the three web AIs.
      m.status = "running-code";
      broadcastManagerState();
      let r;
      try {
        r = await interpreterProvider.run(decision.task, {
          onEvent: (ev) => logManagerEvent({ category: "code", summary: `code:${ev.type}${ev.format ? "(" + ev.format + ")" : ""}`, details: ev }),
        });
      } catch (e) { r = { ok: false, error: String(e) }; }
      const entry = { id: m.codeRuns.length + 1, task: decision.task, ok: !!(r && r.ok), message: (r && r.message) || "", error: (r && r.error) || null, ts: Date.now() };
      m.codeRuns.push(entry);
      if (m.codeRuns.length > 30) m.codeRuns.shift();
      logManagerEvent({
        category: "code",
        severity: entry.ok ? "info" : "error",
        summary: entry.ok ? `Code run complete (${entry.message.length} chars)` : `Code run unavailable/failed: ${entry.error}`,
        details: { ...entry, task: managerProvider.capLogText(entry.task) },
      });
      recordCapabilityOutcome("interpreter", "RUN_CODE", entry.ok);
      if (await guardActionOutcome(decision, entry.ok, entry.error)) break;
      m.status = "assembling"; // an active status so the loop continues on the next turn
      await runManagerTurn();
      break;
    }
    case "USE_TOOL": {
      // N5: invoke a registered external tool (built-in now; a real MCP server's
      // tools plug into the same registry later). Result folds back like RUN_CODE.
      m.status = "using-tool";
      broadcastManagerState();
      let r;
      try {
        r = await toolProvider.run(decision.tool, decision.args || {}, {
          onEvent: (ev) => logManagerEvent({ category: "tool", summary: `tool:${ev.type}`, details: ev }),
        });
      } catch (e) { r = { ok: false, error: String(e) }; }
      const entry = { id: m.toolCalls.length + 1, tool: decision.tool, ok: !!(r && r.ok), message: (r && r.message) || "", error: (r && r.error) || null, ts: Date.now() };
      m.toolCalls.push(entry);
      if (m.toolCalls.length > 30) m.toolCalls.shift();
      recordCapabilityOutcome(decision.tool, "USE_TOOL", entry.ok);
      logManagerEvent({
        category: "tool",
        severity: entry.ok ? "info" : "error",
        summary: entry.ok ? `Tool ${entry.tool} ran (${entry.message.length} chars)` : `Tool ${entry.tool} failed: ${entry.error}`,
        details: entry,
      });
      if (await guardActionOutcome(decision, entry.ok, entry.error)) break;
      m.status = "assembling";
      await runManagerTurn();
      break;
    }
    case "REMEMBER": {
      // N3: persist a durable fact into the shared memory store.
      const fact = String(decision.fact != null ? decision.fact : decision.value).trim();
      if (await guardRepeatedMemoryAction(m, "REMEMBER", fact)) break;
      const res = dbService.memoryCreate("fact", { statement: fact, source: `manager:${m.taskId}` });
      logManagerEvent({
        category: "memory",
        severity: res && res.ok ? "info" : "warn",
        summary: res && res.ok ? `Remembered: ${managerProvider.capLogText(fact)}` : `Memory unavailable (${(res && res.error) || "off"})`,
        details: { fact: managerProvider.capLogText(fact), result: res },
      });
      if (await guardTurn(!!(res && res.ok))) break;
      m.status = "assembling";
      await runManagerTurn();
      break;
    }
    case "RECALL": {
      // N3: search the shared memory store; results feed back into the prompt.
      const q = String(decision.query).trim();
      if (await guardRepeatedMemoryAction(m, "RECALL", q)) break;
      const res = dbService.memorySearch(q);
      const found = (res && res.results) || [];
      for (const row of found) {
        m.memories.push({ id: `${row.type}:${row.id}`, type: row.type, title: row.title || "", ts: Date.now() });
      }
      if (m.memories.length > 40) m.memories = m.memories.slice(-40);
      logManagerEvent({
        category: "memory",
        summary: (res && res.available) ? `Recalled ${found.length} for "${managerProvider.capLogText(q)}"` : `Memory unavailable for recall`,
        details: { query: managerProvider.capLogText(q), count: found.length },
      });
      if (await guardTurn(!!(res && res.available))) break;
      m.status = "assembling";
      await runManagerTurn();
      break;
    }
    case "GENERATE_IMAGE": {
      // Render an image via the local Stable Diffusion endpoint, save the PNG to
      // the output folder, and record it as a project image so it's tracked like
      // any other artifact. The saved path folds back as an images entry.
      m.status = "generating-image";
      broadcastManagerState();
      let r;
      try {
        r = await imageProvider.generate(decision.prompt, {
          negativePrompt: decision.negativePrompt || decision.negative_prompt || "",
          onEvent: (ev) => logManagerEvent({ category: "image", summary: `image:${ev.type}`, details: { type: ev.type } }),
        });
      } catch (e) { r = { ok: false, error: String(e) }; }
      let savedPath = null, sha = "", savedPaths = [];
      // E09: persist EVERY image the batch returned, not just the first.
      const batch = (r && r.ok) ? (Array.isArray(r.images) && r.images.length ? r.images : (r.imageBase64 ? [r.imageBase64] : [])) : [];
      if (batch.length) {
        try {
          for (let i = 0; i < batch.length; i++) {
            const buf = Buffer.from(batch[i], "base64");
            const digest = require("crypto").createHash("sha256").update(buf).digest("hex");
            const fname = `img-${Date.now()}${batch.length > 1 ? `-${i + 1}` : ""}.png`;
            const p = outputManager.saveBuffer(outputManager.imagesDir(), fname, buf);
            savedPaths.push(p);
            if (i === 0) { savedPath = p; sha = digest; }
            try { dbService.recordImage({ path: p, prompt: decision.prompt, model: imageProvider.status().model, from: `manager:${m.taskId}`, sha256: digest }); } catch (_) {}
          }
        } catch (e) { r = { ok: false, error: `SAVE_FAILED: ${e}` }; }
      }
      // E09: surface the backend's real reason (e.g. the xFormers error) not a bare code.
      // …now read into one plain sentence by sd-errors.js (code + message, e.g. VAE_LOAD_FAILED: The VAE you picked … can't be loaded).
      const failReason = r && r.error ? (r.code && r.message ? `${r.code}: ${r.message}${r.fix ? ` Fix: ${r.fix}` : ""}` : (r.detail ? `${r.error}: ${r.detail}` : r.error)) : (savedPath ? null : "no image");
      const entry = { id: m.images.length + 1, prompt: decision.prompt, path: savedPath, paths: savedPaths, count: savedPaths.length, ok: !!(r && r.ok && savedPath), error: failReason, ts: Date.now() };
      m.images.push(entry);
      if (m.images.length > 30) m.images.shift();
      recordCapabilityOutcome("stable-diffusion", "GENERATE_IMAGE", entry.ok);
      logManagerEvent({
        category: "image",
        severity: entry.ok ? "info" : "error",
        summary: entry.ok ? `Image rendered -> ${savedPath}` : `Image generation unavailable/failed: ${managerProvider.capLogText(entry.error, 120)}`,
        details: { ...entry, prompt: managerProvider.capLogText(entry.prompt), error: entry.error ? managerProvider.capLogText(entry.error, 120) : null },
      });
      if (await guardActionOutcome(decision, entry.ok, entry.error)) break;
      m.status = "assembling";
      await runManagerTurn();
      break;
    }
    case "SETUP": {
      // The butler installs its own dependency (fixed allowlist). On success the
      // capability is wired up right away so it can use it on the next turn —
      // Open Interpreter is the keystone: installing it starts the code shim,
      // which is what lets the butler drive the rest of its own downloads.
      m.status = "installing";
      broadcastManagerState();
      let r;
      try {
        r = await setupManager.install(decision.target, {
          model: decision.model,
          onProgress: (line) => logManagerEvent({ category: "setup", summary: `setup:${decision.target}`, details: { line: String(line).slice(0, 200) } }),
        });
      } catch (e) { r = { ok: false, error: String(e) }; }
      if (r && r.ok) { try { await autoWireAfterSetup(decision.target); } catch (e) { logEvent("setup-autowire-error", { target: decision.target, error: String(e) }); } }
      refreshSetupStatus();
      const entry = { id: m.setups.length + 1, target: decision.target, ok: !!(r && r.ok), message: (r && r.message) || "", error: (r && r.error) || null, ts: Date.now() };
      m.setups.push(entry);
      if (m.setups.length > 20) m.setups.shift();
      recordCapabilityOutcome("setup", decision.target, entry.ok);
      logManagerEvent({
        category: "setup",
        severity: entry.ok ? "info" : "error",
        summary: entry.ok ? `Installed ${entry.target}: ${entry.message}` : `Setup of ${entry.target} failed: ${entry.error}`,
        details: entry,
      });
      if (await guardActionOutcome(decision, entry.ok, entry.error)) break;
      m.status = "assembling";
      await runManagerTurn();
      break;
    }
    case "FINISH":
      await finishManagedTask({ ok: true });
      break;
    default:
      break; // unreachable -- validateManagerAction() already rejected anything else
  }
  broadcastManagerState();
}

async function handleManagerCapture(turn) {
  const m = state.manager;
  if (m.status !== "waiting" || !m.pendingModels.includes(turn.site)) return;
  const myTaskId = m.taskId;

  const responseEntry = { id: m.allResponses.length + 1, target: turn.site, text: turn.text, ts: turn.ts };
  m.allResponses.push(responseEntry);
  m.latestResponses[turn.site] = turn.text;
  const assignment = m.activeAssignments.find((a) => a.target === turn.site);
  if (assignment) {
    m.completedAssignments.push({ ...assignment, response: turn.text, ts: turn.ts });
    m.activeAssignments = m.activeAssignments.filter((a) => a.target !== turn.site);
  }
  m.pendingModels = m.pendingModels.filter((t) => t !== turn.site);
  if (m.pendingModels.length === 0) m.waitingSince = null; // all replies in — stop the wait watchdog
  await saveRawResponse(responseEntry);
  if (state.manager.taskId !== myTaskId || ["finished", "error"].includes(state.manager.status)) return; // this task was stopped/replaced while the save was in flight
  recordCapabilityOutcome(turn.site, "DELEGATE", true); // this pane answered — it can take delegations
  logManagerEvent({ category: "response", target: [turn.site], summary: `${SITES[turn.site].label} responded (${turn.text.length} chars)` });

  // A tier-4 ruling. DECLINE is final: end the task, show the adjudicator's
  // short reason, don't de-escalate and never escalate this task again.
  if (m.adjudicationPending && m.adjudicationPending === turn.site) {
    m.adjudicationPending = null;
    let ruling = { verdict: null, reason: "" };
    try { ruling = managerProvider.parseAdjudicationVerdict(turn.text); } catch (e) { logEvent("manager-guard-error", { error: String(e) }); }
    if (ruling.verdict === "DECLINE") {
      const why = ruling.reason || "no reason given";
      logManagerEvent({ category: "escalation", severity: "warning", summary: `Tier 4 (${SITES[turn.site].label}) declined — task closed`, target: [turn.site], details: { verdict: "DECLINE" } });
      m.pendingModels = [];
      m.waitingSince = null;
      await finishManagedTask({ ok: false, reason: "DECLINED", message: `Declined by ${SITES[turn.site].label}: ${why}` });
      return;
    }
    m.adjudication = { verdict: ruling.verdict || "GUIDANCE", reason: ruling.reason || "" };
    logManagerEvent({ category: "escalation", summary: `Tier 4 ruling: ${m.adjudication.verdict}`, target: [turn.site] });
  }

  if (m.pendingModels.length === 0) {
    try { managerProvider.guardRecordTurn(m.guard, true); } catch (_) { /* guard missing — skip */ }
    m.status = "reviewing";
    m.noProgressStreak = 0;
    m.thinkingStreak = 0; // a pane answered -- real progress, so the stall counter starts fresh
    if (m.currentTier > (state.managerConfig.tier || 2)) {
      m.currentTier -= 1; // de-escalate back toward the configured baseline now that things are progressing again
      logManagerEvent({ category: "escalation", summary: `De-escalating to tier ${m.currentTier} now that a response landed` });
    }
    await runManagerTurn();
  } else {
    broadcastManagerState();
  }
}

// The "call-sign": how the butler knows a task is for HIM to do on this computer
// rather than something to hand to the chat AIs. Two signals:
//   • a typed marker — a leading "!" or "@me"/"/me", or the message clearly
//     addresses him ("you ", "yourself", "do it yourself");
//   • computer-task keywords — install, run, download, set up, open, delete, a
//     file/folder/terminal/command, "my computer/pc/machine", pip/npm, etc.
// Returns { self, text } with any leading marker stripped from the text.
const SELF_TASK_KEYWORDS = /\b(install|uninstall|reinstall|set ?up|download|update|upgrade|run (a |the |this )?(code|command|script|program)|execute|launch|open (the |a |my )?(file|folder|app|program|terminal)|delete|remove|rename|move|copy|create (a |the )?(file|folder)|make (a |the )?(file|folder)|terminal|command ?line|shell|bash|powershell|\bpip\b|\bnpm\b|\bgit\b|python|node|on my (computer|pc|machine|laptop|desktop|system)|my (computer|pc|machine|files|folder|desktop)|generate (an? )?(image|video|picture)|render)/i;
function detectSelfTask(raw) {
  let text = String(raw || "").trim();
  let self = false;
  const marker = text.match(/^\s*(!+|@me\b|\/me\b)\s*/i);
  if (marker) { self = true; text = text.slice(marker[0].length).trim(); }
  if (/\b(yourself|do it yourself|you handle|you do)\b/i.test(text)) self = true;
  if (SELF_TASK_KEYWORDS.test(text)) self = true;
  return { self, text };
}

async function startManagedTask(userRequest, opts = {}) {
  const m0 = state.manager;
  if (m0 && !["idle", "finished", "error"].includes(m0.status)) return { ok: false, error: "ALREADY_RUNNING" };
  if (!state.managerConfig.endpoint || !state.managerConfig.model) return { ok: false, error: "NOT_CONFIGURED" };
  if (!userRequest || !String(userRequest).trim()) return { ok: false, error: "NEEDS_REQUEST" };

  // Resolve WHO does it. An explicit toggle (self/delegate) wins; otherwise
  // "auto" lets the call-sign (marker/keywords) promote it to a self-task.
  let request = String(userRequest).trim();
  let mode = (opts.mode === "self" || opts.mode === "delegate") ? opts.mode : "auto";
  const sniff = detectSelfTask(request);
  request = sniff.text || request; // strip a leading "!"/"@me" marker from the actual task text
  if (mode === "auto" && sniff.self) mode = "self";

  resetManagerTask();
  state.relayEnabled = true; // a butler task is a user-initiated action; re-enable forwarding after any prior Stop
  const m = state.manager;
  m.taskId = `task-${Date.now()}`;
  m.userRequest = request;
  m.handlingMode = mode;
  m.status = "classifying";
  m.startedTs = Date.now();
  m.projectDir = await createProjectDir(m.taskId, m.userRequest);

  logManagerEvent({ category: "task", summary: `Managed task started (${mode === "self" ? "🤵 handling it himself" : mode === "delegate" ? "📤 delegating to the AIs" : "auto"}): "${managerProvider.capLogText(m.userRequest)}"`, details: { handlingMode: mode } });
  // N3 auto-context: seed relevant prior facts so the butler starts already
  // knowing what it may have learned before, without an explicit RECALL turn.
  seedRelevantMemories(m);
  broadcastManagerState();
  // Ack-Brain: the butler acknowledges INSTANTLY (before the deep brain's first
  // turn), the way PersonalJarvis does — a sub-second "on it" so the user isn't
  // left waiting on the model. Emitted synchronously here, ahead of runManagerTurn.
  emitManagerAck(m.taskId, m.userRequest);
  maybeWarnSmallModel("name"); // a notice only — never blocks the task
  runManagerTurn(); // fire-and-forget -- progresses asynchronously via capture events, same pattern as startSequence()
  return { ok: true, taskId: m.taskId };
}

// The instant acknowledgment. Templated from the goal (no model call, so it's
// truly sub-second and always available); shown in the UI and streamed on the
// bridge as a "jarvis-ack" event.
function emitManagerAck(taskId, goal) {
  const g = String(goal || "").replace(/\s+/g, " ").trim();
  const short = g.slice(0, 80);
  const text = short ? `On it — working on: "${short}${g.length > 80 ? "…" : ""}"` : "On it.";
  logManagerEvent({ category: "ack", summary: text });
  broadcast("manager-ack", { taskId, text, ts: Date.now() });
  speakIfEnabled(text); // N2: say it out loud too, when voice is on
}

// N2: speak text via the voice provider when voice is enabled + set to speak.
// Fire-and-forget — never awaited, never throws into the caller.
function speakIfEnabled(text) { speakAs("butler", text, { onlyIfSpeakOnAck: true }); }

// Speak as a specific voice (butler/chatgpt/claude/gemini) and light the
// who's-speaking indicator in the UI while it talks — so voices alternate and
// each speaker is shown in its own colour. Fire-and-forget; never throws.
function speakAs(who, text, opts = {}) {
  try {
    const s = voiceProvider.status();
    if (!s || !s.enabled) return;
    if (opts.onlyIfSpeakOnAck && !s.speakOnAck) return;
    broadcast("voice-speaking", { who, speaking: true, text: String(text || "").slice(0, 120) });
    voiceProvider.speak(text, { who })
      .catch(() => {})
      .finally(() => broadcast("voice-speaking", { who, speaking: false }));
  } catch { /* voice off — silent */ }
}

// Converse mode: a plain back-and-forth with the butler. No task, no actions —
// just a spoken/prose reply from the local model. Keeps a short rolling history
// for context, shows the exchange in his window, and speaks the reply aloud
// (always, not only when speak-on-ack is on — the user is talking TO him).
async function butlerChat(message) {
  const text = String(message || "").trim();
  if (!text) return { ok: false, error: "NEEDS_MESSAGE" };
  if (!state.managerConfig.endpoint || !state.managerConfig.model) return { ok: false, error: "NOT_CONFIGURED" };
  if (!Array.isArray(state.butlerChatHistory)) state.butlerChatHistory = [];
  let r;
  try { r = await managerProvider.chatWithButler(text, state.managerConfig, { history: state.butlerChatHistory }); }
  catch (e) { r = { ok: false, error: String(e) }; }
  if (!r || !r.ok) {
    const reason = (r && r.error) || "error";
    logManagerEvent({ category: "error", severity: "warning", summary: `Butler couldn't reply: ${reason}` });
    return { ok: false, error: reason };
  }
  const reply = r.text || "(no reply)";
  state.butlerChatHistory.push({ role: "user", content: text }, { role: "assistant", content: reply });
  if (state.butlerChatHistory.length > 16) state.butlerChatHistory = state.butlerChatHistory.slice(-16);
  logManagerEvent({ category: "response", summary: reply });   // butler → you, shown in his window
  broadcast("manager-ack", { taskId: null, text: reply, ts: Date.now() });
  speakAs("butler", reply);                                    // say it out loud (talking to the user)
  return { ok: true, text: reply };
}

// E05: a web AI addressed the local butler with [TO: BUTLER]. Deliver it to the
// butler's CONVERSE path (it replies and speaks) — never straight to autonomous
// task execution — and stamp the provenance so it's clear which pane asked. If
// the butler isn't configured, surface that rather than silently dropping it.
async function deliverToButler(turn) {
  const who = (SITES[turn.site] && SITES[turn.site].label) || turn.site;
  logEvent("to-butler", { from: turn.site, chars: String(turn.text || "").length });
  try {
    const r = await butlerChat(`[Message from ${who}]: ${turn.text}`);
    if (!r || !r.ok) logManagerEvent({ category: "error", severity: "warning", summary: `A [TO: BUTLER] message from ${who} couldn't be handled: ${(r && r.error) || "error"}` });
  } catch (e) {
    logEvent("to-butler-error", { from: turn.site, error: String(e) });
  }
}

// ---------------------------------------------------------------------------
// Command Prompt connection (terminal-provider.js)
// ---------------------------------------------------------------------------
// One persistent local shell shared by the user (the ⌨ Terminal zone of the User
// Panel) and the three web AIs ([TO: TERMINAL]). Flow for an AI request:
//   pollSite() sees [TO: TERMINAL] -> deliverToTerminal(turn)
//     -> extractCommands() pulls the command(s) out of the message
//     -> classifyAll(): "blocked" is refused outright and the AI is told why;
//        otherwise it's held as a PENDING request for the user's Run/Reject,
//        unless auto-run is on AND every command is "normal" risk
//     -> executeTerminalRequest() runs them in order (stops at the first
//        failure) and sends the captured output back to that AI as a
//        [FROM: TERMINAL] message.
// The user's own typed commands are never gated — they're the operator.
const TERMINAL_REPLY_MAX_CHARS = Number(process.env.AUTOINJECTOR_TERMINAL_REPLY_MAX) || 12000; // web chat inputs choke on huge pastes
const TERMINAL_MAX_PENDING = 20;
const terminalState = {
  autoRunAI: false,          // off by default every launch: AI commands always ask first
  pending: [],               // [{ id, from, label, commands, risk, reason, ts }]
  nextRequestId: 1,
  lastUserResult: null,      // the user's most recent command result, for "Send output to"
};
let terminal = null;
function getTerminal() {
  if (terminal) return terminal;
  terminal = terminalProvider.createTerminal({
    cwd: app.getPath("home"),
    onData: (chunk, stream) => broadcast("terminal-data", { chunk, stream }),
    onState: () => broadcastTerminalState(),
    onLog: (kind, detail) => logEvent(kind, detail),
  });
  return terminal;
}
function terminalSnapshot() {
  const t = terminal ? terminal.status() : { alive: false, running: null, queued: [] };
  return {
    ...t,
    autoRunAI: terminalState.autoRunAI,
    lockers: lockersOn(), // 📁 off: the panel hides the lockers folder button + the AI-scripts tick
    pending: terminalState.pending.map((p) => ({ ...p })),
    hasLastUserResult: !!terminalState.lastUserResult,
  };
}
function broadcastTerminalState() {
  try { broadcast("terminal-state", terminalSnapshot()); } catch (_) {}
}

function siteLabel(site) { return (SITES[site] && SITES[site].label) || site; }

// Tell an AI something from the terminal (a result, a refusal, a rejection).
// Uses the normal send path (queue, retry, ledger) with no "[X says]" frame —
// the [FROM: TERMINAL] header IS the frame. Reminds it how to reply.
async function replyFromTerminal(site, body) {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  const tag = String(site).toUpperCase();
  const text = `[FROM: TERMINAL]\n${body}\n\n` +
    `(To run more commands in your locker, start your reply with [TO: TERMINAL] and put them in a \`\`\` code block — \`help\` lists them. ` +
    `Any other tag works as usual. End with [FROM: ${tag}].)`;
  if (ftState.running) { ftState.termReplies.push({ site, text, ts: Date.now() }); if (ftState.termReplies.length > 500) ftState.termReplies.shift(); }
  try {
    const r = await sendTextTo(site, text, null, { automatic: true }); // a terminal result is part of the AI's own loop, not a fresh start
    if (!r || !r.ok) logEvent("terminal-reply-error", { to: site, error: (r && r.error) || "unknown" });
    return r;
  } catch (e) {
    logEvent("terminal-reply-error", { to: site, error: String(e) });
    return { ok: false, error: String(e) };
  }
}

// ---- AI lockers: every AI's [TO: TERMINAL] runs ONLY inside its own folder ----
// (ai-lockers.js does the folder gate; this wires it to the chat panes.)
// HIDDEN by default (lockers-switch.js): while lockersOn() is false nothing here
// runs and getLockers() is never called, so no ai-lockers folders are made
// (existing ones are left exactly as they are, never deleted).
let lockers = null;
function lockersRootPath() {
  let base = "";
  try { base = outputManager.root(); } catch (_) {}
  if (!base) base = path.join(contentBaseFolder(), "stuff and thing");
  return path.join(base, "ai-lockers");
}
function getLockers() {
  if (lockers) return lockers;
  lockers = aiLockers.createLockers({
    root: lockersRootPath(),
    sites: SITE_IDS,
    onData: (chunk, stream) => broadcast("terminal-data", { chunk, stream }),
    onState: () => broadcastTerminalState(),
    onLog: (kind, detail) => logEvent(kind, detail),
  });
  const r = lockers.ensure();
  logEvent(r.ok ? "locker-ready" : "locker-init-error", r.ok ? { root: r.root } : { error: r.error });
  return lockers;
}

// What the approval strip / log shows for one op.
function describeOp(op) {
  if (op.type === "write" || op.type === "append") {
    const lines = String(op.content || "").split("\n").length;
    return `${op.type} ${op.file}   (${lines} line${lines === 1 ? "" : "s"})`;
  }
  return op.command;
}

// The chat side-effects lockers need: tell a recipient it got a file, and
// upload a file into an AI's chat.
const lockerCtx = {
  sendFile: async (from, to, abs, relPath) => {
    if (!state.relayEnabled) return { ok: false, error: "AIs are silenced (Stop AIs Talking)" };
    let size = 0; try { size = fs.statSync(abs).size; } catch (_) {}
    const preview = getLockers().previewFor(abs);
    const body = `${siteLabel(from)} sent you a file. It's saved in your locker at: ${relPath} (${size} bytes).` +
      (preview != null && preview.length <= 6000 ? `\n\n----- ${relPath} -----\n${preview}\n----- end of file -----` : `\nRead it with: type "${relPath}"   (or: give "${relPath}")`);
    return replyFromTerminal(to, body);
  },
  giveFile: async (site, abs) => attachFileToSite(site, abs),
  notifyShare: async (from, to) => {
    if (!state.relayEnabled) return { ok: false, error: "AIs are silenced (Stop AIs Talking)" };
    return replyFromTerminal(to, `${siteLabel(from)} has opened its locker to you — LOOK only (read and copy out, never change), for your NEXT [TO: TERMINAL] message only (expires in 10 minutes).\n` +
      `Its files are at ..\\${from}\\ — for example:\n  dir ..\\${from}\n  type ..\\${from}\\<file>\n  copy ..\\${from}\\<file> <your-name>\n  give ..\\${from}\\<picture-or-pdf>`);
  },
};

// Lockers off: an AI's [TO: TERMINAL] block is never run. It is logged every
// time; the AI gets ONE short plain notice per app run (through the normal send
// path), so a model that keeps trying can't start a notice → reply → notice loop.
const terminalOffNotice = lockersSwitch.createNoticeGate();
function terminalOffWouldNotify(site) { return !terminalOffNotice.told(site); }
function ignoreTerminalWhileOff(turn, relayOn) {
  const from = turn.site;
  const notify = relayOn && terminalOffNotice.first(from);
  logEvent("terminal-request-ignored", { from, reason: "lockers-off", notified: notify, note: `${siteLabel(from)} sent a [TO: TERMINAL] block — not run, the AI lockers are switched off (⚙ Advanced → AI lockers)` });
  if (!notify) return;
  sendTextTo(from, `[FROM: AUTOINJECTOR]\n${lockersSwitch.OFF_NOTICE}`, null, { automatic: true })
    .then((r) => { if (!r || !r.ok) logEvent("terminal-reply-error", { to: from, error: (r && r.error) || "unknown" }); })
    .catch((e) => logEvent("terminal-reply-error", { to: from, error: String(e) }));
}

function deliverToTerminal(turn) {
  const from = turn.site;
  if (!lockersOn()) return ignoreTerminalWhileOff(turn, true);
  const label = siteLabel(from);
  const ops = aiLockers.parseRequest(turn.text);
  logEvent("terminal-request", { from, ops: ops.length });
  if (!ops.length) {
    replyFromTerminal(from, "I didn't find a command in your message. Put the command(s) inside a ``` code block, one per line. Send `help` for the list.");
    return;
  }
  const L = getLockers();
  const checks = ops.map((op) => L.checkOp(from, op));
  const needsApproval = checks.some((c) => c.ok && c.needsApproval);
  if (terminalState.pending.length >= TERMINAL_MAX_PENDING) {
    logEvent("terminal-request-dropped", { from, reason: "too-many-pending" });
    replyFromTerminal(from, "Not run — there are already too many requests waiting for the user's approval.");
    return;
  }
  const req = {
    id: terminalState.nextRequestId++, from, label, ops,
    commands: ops.map(describeOp),
    risk: needsApproval ? "dangerous" : "normal",
    reason: needsApproval ? "runs a script — scripts can reach outside the locker" : "",
    ts: Date.now(),
  };
  // Inside its own locker an AI needs no permission. Only scripts ask
  // (unless the user ticked "Auto-run AI scripts").
  if (!needsApproval || terminalState.autoRunAI) {
    executeTerminalRequest(req).catch((e) => logEvent("terminal-request-error", { id: req.id, error: String(e) }));
    return;
  }
  terminalState.pending.push(req);
  logEvent("terminal-request-pending", { id: req.id, from, risk: req.risk });
  broadcastTerminalState();
}

// Run a request's ops in the AI's locker, in order, stopping at the first
// failure, then send the combined result back to that AI.
async function executeTerminalRequest(req) {
  if (!lockersOn()) { logEvent("terminal-request-ignored", { id: req.id, from: req.from, reason: "lockers-off" }); return { ok: false, error: "LOCKERS_OFF" }; }
  const L = getLockers();
  const results = [];
  // Scripts run only if the user approved THIS request (or ticked Auto-run).
  // ai-lockers.runOp enforces it, so a script can't slip through a block that
  // looked script-free when it was checked.
  const ctx = { ...lockerCtx, scriptsApproved: req.approved === true || terminalState.autoRunAI === true };
  for (const op of req.ops) {
    const r = await L.runOp(req.from, op, ctx);
    results.push(r);
    if (!r.ok) break;
  }
  const notRun = req.ops.slice(results.length).map(describeOp);
  const perCmd = Math.max(500, Math.floor(TERMINAL_REPLY_MAX_CHARS / Math.max(1, results.length)));
  const parts = [`Results from your locker (${req.ops.length} command${req.ops.length === 1 ? "" : "s"}):`];
  for (const r of results) {
    let status;
    if (r.error === "NOT_ALLOWED") status = "refused — not allowed in your locker";
    else if (r.error === "NEEDS_APPROVAL") status = "refused — scripts need the user's approval";
    else if (r.error === "TIMEOUT") status = "still running — timed out waiting, output so far";
    else if (r.error && r.error !== "NONZERO_EXIT") status = `failed: ${r.error}`;
    else status = `exit ${r.exitCode == null ? "?" : r.exitCode}`;
    const out = terminalProvider.capOutput(r.output || "", perCmd);
    parts.push(`> ${r.command}\n(${status}${r.durationMs != null ? `, ${r.durationMs} ms` : ""})\n${out || "(no output)"}`);
  }
  if (notRun.length) parts.push(`[Stopped at the first failing command. Not run: ${notRun.join(" ; ")}]`);
  logEvent("terminal-request-done", { id: req.id, from: req.from, ran: results.length, notRun: notRun.length, ok: results.every((r) => r.ok) });
  // A share someone gave this AI was good for ONE request — this one.
  try { L.consumeGrants(req.from); } catch (_) {}
  broadcast("locker-changed", { site: "all" });
  await replyFromTerminal(req.from, parts.join("\n\n"));
  return { ok: true, results };
}

// Re-place the native AI panes right away (scroll, dialog open/close) instead
// of waiting for the next PANE_SYNC_MS tick — ISS-001.
ipcMain.handle("panes:sync", async () => { await syncPaneBounds().catch(() => {}); return { ok: true }; });
ipcMain.handle("lockers:open", async () => {
  if (!lockersOn()) return lockersSwitch.offResult();
  try {
    const L = getLockers();
    const err = await shell.openPath(L.root());
    return err ? { ok: false, error: err } : { ok: true, path: L.root() };
  } catch (e) { return { ok: false, error: String(e) }; }
});
ipcMain.handle("lockers:list", (_evt, { site } = {}) => {
  if (!lockersOn()) return lockersSwitch.offResult();
  try { return getLockers().listFiles(site); } catch (e) { return { ok: false, error: String(e) }; }
});
ipcMain.handle("lockers:read", (_evt, { site, rel } = {}) => {
  if (!lockersOn()) return lockersSwitch.offResult();
  try {
    const f = getLockers().userFile(site, rel);
    return f.ok ? { ok: true, kind: f.kind, size: f.size, text: f.text } : f;
  } catch (e) { return { ok: false, error: String(e) }; }
});
// Upload a locker file into one or more AI chats (pictures, PDFs, anything).
ipcMain.handle("lockers:attach", async (_evt, { site, rel, targets } = {}) => {
  if (!lockersOn()) return lockersSwitch.offResult();
  try {
    const f = getLockers().userFile(site, rel);
    if (!f.ok) return f;
    const list = (Array.isArray(targets) ? targets : [targets]).filter((t) => SITES[t]);
    if (!list.length) return { ok: false, error: "NO_TARGET" };
    const results = {};
    for (const t of list) results[t] = await attachFileToSite(t, f.abs);
    logEvent("locker-user-attach", { site, file: rel, targets: list, ok: list.every((t) => results[t] && results[t].ok) });
    return { ok: list.every((t) => results[t] && results[t].ok), results };
  } catch (e) { return { ok: false, error: String(e) }; }
});
// ---- 🧪 Feature Test: every AI through every feature, judged by real evidence ----
const ftState = { running: false, stop: false, rawCaptures: [], termReplies: [] };
// TR-14 Bucket Brigade state: raw captures + the FULL text of every send while it runs.
const bbState = { running: false, stop: false, captures: [], sends: [] };
function ftRecordCapture(site, text) {
  if (bbState.running) {
    bbState.captures.push({ site, text: String(text || ""), ts: Date.now() });
    if (bbState.captures.length > 500) bbState.captures.shift();
  }
  if (!ftState.running) return;
  ftState.rawCaptures.push({ site, text: String(text || ""), ts: Date.now() });
  if (ftState.rawCaptures.length > 500) ftState.rawCaptures.shift();
}
async function runFeatureTestNow() {
  if (ftState.running) return { ok: false, error: "ALREADY_RUNNING" };
  if (state.hr && state.hr.active) return { ok: false, error: "A House Rules format is running — stop it first." };
  if (state.sequence && state.sequence.active) return { ok: false, error: "A Prompt Sequence is running — stop it first." };
  if (!lockersOn()) return { ok: false, error: `The Feature Test checks the AI lockers' file commands. ${lockersSwitch.OFF_MESSAGE}`, code: "LOCKERS_OFF" };
  const sites = SITE_IDS.filter((s) => state.enabled[s] && siteViews[s] && !siteViews[s].webContents.isDestroyed());
  if (!sites.length) return { ok: false, error: "No AI is checked Active." };
  // Quiet the relay for the test: no mesh forwarding (it would spray test
  // prompts at the other AIs), but tag relay ON so the routing step can work.
  const saved = { routing: {}, meshActive: state.meshActive, relayEnabled: state.relayEnabled };
  for (const s of SITE_IDS) { saved.routing[s] = new Set(state.routing[s]); state.routing[s].clear(); }
  state.meshActive = false;
  state.relayEnabled = true;
  Object.assign(ftState, { running: true, stop: false, rawCaptures: [], termReplies: [] });
  logEvent("featuretest-start", { sites });
  broadcast("featuretest-progress", { status: "start", sites, total: sites.length * featureTest.STEPS.length });
  const L = getLockers();
  let r;
  try {
    r = await featureTest.runFeatureTest({
      sites,
      label: siteLabel,
      platform: process.platform,
      send: (site, text) => sendTextTo(site, text, null),
      captureSince: (site, ts) => ftState.rawCaptures.filter((c) => c.site === site && c.ts >= ts),
      terminalRepliesSince: (site, ts) => ftState.termReplies.filter((c) => c.site === site && c.ts >= ts),
      ledgerSince: (target, ts) => state.ledger.filter((e) => e.target === target && e.ts >= ts).map((e) => ({ text: e.textPreview, ok: e.status === "delivered", ts: e.ts })),
      fileHas: (site, rel, needle) => { const f = L.userFile(site, rel); return !!(f.ok && f.text != null && f.text.includes(needle)); },
      grantsFor: (site) => L.grantsFor(site),
      isBusy: (site) => !!(state.waiting[site] || state.generating[site]),
      shouldStop: () => ftState.stop,
      stepTimeoutMs: Number(process.env.AUTOINJECTOR_FT_STEP_MS) || 120000,
      settleMs: Number(process.env.AUTOINJECTOR_FT_SETTLE_MS) || 2500,
      onProgress: (p) => { broadcast("featuretest-progress", p); if (p.status !== "running") logEvent("featuretest-step", { site: p.site, step: p.step, status: p.status, detail: p.detail || "" }); },
    });
  } catch (e) {
    r = { ok: false, error: String((e && e.message) || e) };
  } finally {
    for (const s of SITE_IDS) state.routing[s] = saved.routing[s];
    state.meshActive = saved.meshActive;
    state.relayEnabled = saved.relayEnabled;
    ftState.running = false;
  }
  if (!r.ok) { logEvent("featuretest-error", { error: r.error }); broadcast("featuretest-progress", { status: "done", ok: false }); return r; }
  // Save the full report (including how each AI's replies really ended).
  let file = null;
  try {
    const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
    file = path.join(outputManager.logsDir(), `feature-test-${stamp}.md`);
    fs.writeFileSync(file, featureTest.formatReport(r, { label: siteLabel }));
  } catch (e) { logEvent("featuretest-report-error", { error: String(e) }); file = null; }
  logEvent("featuretest-done", { ok: r.okCount, failed: r.failCount, total: r.total, stopped: r.stopped, report: file });
  broadcast("featuretest-progress", { status: "done", ok: true });
  return {
    ok: true, stopped: r.stopped, okCount: r.okCount, failCount: r.failCount, total: r.total, report: file,
    // same shape the capability-test pop-up already shows (ok:true/false/null)
    checks: r.results.map((x) => ({ name: x.name, ok: x.ok, detail: x.detail, tip: x.tip })),
  };
}
// ---- TR-14 Bucket Brigade: a scored relay run on the real sites ----
const bucketBrigade = require("./bucket-brigade");
async function runBrigadeNow() {
  if (bbState.running) return { ok: false, error: "ALREADY_RUNNING" };
  if (ftState.running) return { ok: false, error: "The Feature Test is running — wait for it to finish." };
  if (state.hr && state.hr.active) return { ok: false, error: "A House Rules format is running — stop it first." };
  if (state.sequence && state.sequence.active) return { ok: false, error: "A Prompt Sequence is running — stop it first." };
  const sites = SITE_IDS.filter((s) => state.enabled[s] && siteViews[s] && !siteViews[s].webContents.isDestroyed());
  if (sites.length < 2) return { ok: false, error: "Check at least two AIs Active for the relay check." };
  // Only the [TO:] tag relay runs during the check — Auto would spray copies.
  const saved = { routing: {}, meshActive: state.meshActive, relayEnabled: state.relayEnabled };
  for (const s of SITE_IDS) { saved.routing[s] = new Set(state.routing[s]); state.routing[s].clear(); }
  state.meshActive = false;
  state.relayEnabled = true;
  Object.assign(bbState, { running: true, stop: false, captures: [], sends: [] });
  // The check makes 19 hand-offs in a row; never let a lowered hop limit cut it short.
  const savedHopMax = autoHops.status().max;
  if (savedHopMax < 40) autoHops.setMax(40);
  logEvent("brigade-start", { sites });
  broadcast("brigade-progress", { status: "start", sites });
  let r;
  try {
    r = await bucketBrigade.runBrigade({
      sites,
      label: siteLabel,
      send: (site, text) => sendTextTo(site, text, null),
      captureSince: (site, ts) => bbState.captures.filter((c) => c.site === site && c.ts >= ts),
      sendsSince: (target, ts) => bbState.sends.filter((x) => x.target === target && x.ts >= ts),
      shouldStop: () => bbState.stop,
      hopTimeoutMs: Number(process.env.AUTOINJECTOR_BRIGADE_HOP_MS) || 4 * 60 * 1000,
      setupWaitMs: Number(process.env.AUTOINJECTOR_BRIGADE_SETUP_MS) || 20000,
      pollMs: Number(process.env.AUTOINJECTOR_BRIGADE_POLL_MS) || 1000,
      settleMs: Number(process.env.AUTOINJECTOR_BRIGADE_SETTLE_MS) || 3000,
      onProgress: (p) => { broadcast("brigade-progress", p); if (p.status === "hop-problem") logEvent("brigade-hop-problem", { item: p.item, site: p.site, detail: p.detail, severity: "warn" }); },
    });
  } catch (e) {
    r = { ok: false, error: String((e && e.message) || e) };
  } finally {
    for (const s of SITE_IDS) state.routing[s] = saved.routing[s];
    state.meshActive = saved.meshActive;
    state.relayEnabled = saved.relayEnabled;
    autoHops.setMax(savedHopMax);
    bbState.running = false;
  }
  if (!r.ok) { logEvent("brigade-error", { error: r.error }); broadcast("brigade-progress", { status: "done", ok: false, error: r.error }); return r; }
  let file = null;
  try {
    const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
    file = outputManager.saveBuffer(outputManager.logsDir(), `bucket-brigade-${stamp}.md`, bucketBrigade.formatReport(r, { label: siteLabel }) + "\n\n---\n\n" + relayTraceLib.formatReport(relayTrace.report(), { label: siteLabel }));
    try { if (shell && shell.openPath) shell.openPath(file); } catch (_) {}
  } catch (e) { logEvent("brigade-report-error", { error: String(e) }); file = null; }
  logEvent("brigade-done", { appPass: r.appPass, finished: r.finished, hops: r.hops.length, repairs: r.repairs, app: r.app, report: file, severity: r.appPass ? undefined : "warn" });
  broadcast("brigade-progress", { status: "done", ok: true, appPass: r.appPass, finished: r.finished, file });
  return { ok: true, appPass: r.appPass, finished: r.finished, app: r.app, repairs: r.repairs, report: file };
}
async function confirmAndRunBrigade() {
  try {
    if (dialog && dialog.showMessageBox) {
      const c = await dialog.showMessageBox({ type: "question", buttons: ["Run it", "Cancel"], defaultId: 0, cancelId: 1, title: "Relay check (Bucket Brigade)",
        message: "Run the 20-step relay check on the AIs that are checked Active?",
        detail: "It sends about 23 messages to the real AI sites (this uses some of your usage on them) and takes roughly 10–20 minutes. Auto routing is paused while it runs and put back afterwards. A report opens when it finishes." });
      if (c.response !== 0) return;
    }
    const r = await runBrigadeNow();
    if (!r.ok && dialog && dialog.showMessageBox) dialog.showMessageBox({ type: "warning", title: "Relay check", message: `Couldn't run the relay check: ${r.error}` });
  } catch (e) { bbState.running = false; logEvent("brigade-error", { error: String(e) }); }
}
ipcMain.handle("brigade:run", async () => { try { return await runBrigadeNow(); } catch (e) { bbState.running = false; return { ok: false, error: String(e) }; } });
ipcMain.handle("brigade:stop", () => { bbState.stop = true; logEvent("brigade-stop-requested", {}); return { ok: true }; });
ipcMain.handle("featuretest:run", async () => { try { return await runFeatureTestNow(); } catch (e) { ftState.running = false; return { ok: false, error: String(e) }; } });
ipcMain.handle("featuretest:stop", () => { ftState.stop = true; logEvent("featuretest-stop-requested", {}); return { ok: true }; });
ipcMain.handle("featuretest:open-report", async (_evt, { file } = {}) => {
  try {
    const f = String(file || "");
    if (!f || path.dirname(f) !== outputManager.logsDir() || !/^feature-test-.*\.md$/.test(path.basename(f))) return { ok: false, error: "BAD_FILE" };
    const err = await shell.openPath(f);
    return err ? { ok: false, error: err } : { ok: true };
  } catch (e) { return { ok: false, error: String(e) }; }
});
// lockers:status is the one call that answers while the lockers are off — and then it touches nothing on disk.
function lockersSwitchInfo() {
  const forced = lockersSwitch.envOverride(process.env);
  return { enabled: lockersOn(), saved: state.lockers.enabled === true, forcedByEnv: forced != null };
}
ipcMain.handle("lockers:status", () => {
  try {
    if (!lockersOn()) return { ok: true, ...lockersSwitchInfo(), root: lockersRootPath(), message: lockersSwitch.OFF_MESSAGE };
    return { ok: true, ...getLockers().status(), ...lockersSwitchInfo() };
  } catch (e) { return { ok: false, error: String(e) }; }
});
// ⚙ Advanced → "AI lockers (advanced, off)". Off → on brings everything back as before; on → off drops any
// script still waiting for approval. The folders are never deleted either way.
function setLockersEnabled(on) {
  const was = lockersOn();
  state.lockers.enabled = on === true;
  const now = lockersOn();
  terminalOffNotice.reset();
  try { alfredAppActions.setFeature("lockers", now); } catch (_) {}
  if (was && !now) { cancelPendingTerminalRequests("lockers-off"); try { if (lockers) lockers.stopAll(); } catch (_) {} lockers = null; }
  if (refreshBuiltinRoutingPrompt()) broadcast("prompts-changed", state.prompts);
  saveStateDebounced();
  logEvent("lockers-switch", { enabled: now, saved: state.lockers.enabled, forcedByEnv: lockersSwitch.envOverride(process.env) != null });
  const info = lockersSwitchInfo();
  broadcast("lockers-state", info);
  broadcastTerminalState();
  return { ok: true, ...info };
}
ipcMain.handle("lockers:set-enabled", (_evt, { enabled } = {}) => { try { return setLockersEnabled(enabled === true); } catch (e) { return { ok: false, error: String(e) }; } });

function takePending(id) {
  const i = terminalState.pending.findIndex((p) => p.id === Number(id));
  if (i < 0) return null;
  const [req] = terminalState.pending.splice(i, 1);
  broadcastTerminalState();
  return req;
}
function cancelPendingTerminalRequests(reason) {
  if (!terminalState.pending.length) return 0;
  const n = terminalState.pending.length;
  terminalState.pending = [];
  logEvent("terminal-pending-cleared", { count: n, reason });
  broadcastTerminalState();
  return n;
}

ipcMain.handle("terminal:state", () => ({ ok: true, state: terminalSnapshot(), scrollback: terminal ? terminal.scrollback() : "" }));
ipcMain.handle("terminal:start", () => {
  try { const r = getTerminal().start(); broadcastTerminalState(); return r; }
  catch (e) { logEvent("terminal-start-error", { error: String(e) }); return { ok: false, error: String(e) }; }
});
ipcMain.handle("terminal:run", async (_evt, { command } = {}) => {
  try {
    const r = await getTerminal().run(command, { source: "user" });
    if (r && r.command) terminalState.lastUserResult = r;
    broadcastTerminalState();
    return { ok: !!(r && r.ok), result: r };
  } catch (e) {
    logEvent("terminal-run-error", { error: String(e) });
    return { ok: false, error: String(e) };
  }
});
ipcMain.handle("terminal:input", (_evt, { text } = {}) => {
  if (!terminal) return { ok: false, error: "NOT_RUNNING" };
  return terminal.sendInput(text);
});
ipcMain.handle("terminal:stop", (_evt, { restart } = {}) => {
  try { const r = getTerminal().stop({ restart: !!restart }); broadcastTerminalState(); return r; }
  catch (e) { return { ok: false, error: String(e) }; }
});
ipcMain.handle("terminal:clear", () => (terminal ? terminal.clearScrollback() : { ok: true }));
ipcMain.handle("terminal:settings", (_evt, patch = {}) => {
  if (patch && "autoRunAI" in patch) {
    terminalState.autoRunAI = !!patch.autoRunAI;
    logEvent("terminal-autorun-changed", { autoRunAI: terminalState.autoRunAI });
  }
  broadcastTerminalState();
  return { ok: true, state: terminalSnapshot() };
});
ipcMain.handle("terminal:approve", async (_evt, { id } = {}) => {
  const req = takePending(id);
  if (!req) return { ok: false, error: "NOT_FOUND" };
  logEvent("terminal-request-approved", { id: req.id, from: req.from });
  req.approved = true;
  executeTerminalRequest(req).catch((e) => logEvent("terminal-request-error", { id: req.id, error: String(e) }));
  return { ok: true };
});
ipcMain.handle("terminal:reject", async (_evt, { id, reason } = {}) => {
  const req = takePending(id);
  if (!req) return { ok: false, error: "NOT_FOUND" };
  const why = String(reason || "").trim().slice(0, 300);
  logEvent("terminal-request-rejected", { id: req.id, from: req.from });
  broadcast("terminal-data", { chunk: `[rejected ${req.label}'s request: ${req.commands.join(" ; ")}]\n`, stream: "system" });
  replyFromTerminal(req.from, `The user rejected your command${req.commands.length === 1 ? "" : "s"} — nothing was run: ${req.commands.join(" ; ")}${why ? `\nReason: ${why}` : ""}`);
  return { ok: true };
});
// Send the user's own last command + output to one or more AIs.
ipcMain.handle("terminal:send-output", async (_evt, { targets } = {}) => {
  const r = terminalState.lastUserResult;
  if (!r) return { ok: false, error: "NO_OUTPUT" };
  const list = (Array.isArray(targets) ? targets : [targets]).filter((s) => SITES[s]);
  if (!list.length) return { ok: false, error: "NO_TARGET" };
  const status = r.error && r.error !== "NONZERO_EXIT" ? r.error : `exit ${r.exitCode}`;
  const body = `The user ran this in the Command Prompt and is sharing the result with you:\n\n> ${r.command}\n(${status})\n${terminalProvider.capOutput(r.output || "", TERMINAL_REPLY_MAX_CHARS) || "(no output)"}`;
  const out = [];
  for (const site of list) out.push({ site, ...(await replyFromTerminal(site, body)) });
  logEvent("terminal-output-shared", { targets: list });
  return { ok: out.every((o) => o.ok), results: out };
});

// N3: seed the task's memories[] with facts relevant to the request, pulled from
// the shared store, so turn one already has context. Best-effort and silent when
// the store is unavailable — never blocks task start.
function seedRelevantMemories(m) {
  try {
    const res = dbService.memorySearch(m.userRequest);
    const found = (res && res.results) || [];
    for (const row of found.slice(0, 12)) {
      m.memories.push({ id: `${row.type}:${row.id}`, type: row.type, title: row.title || "", ts: Date.now() });
    }
    if (found.length) logManagerEvent({ category: "memory", summary: `Seeded ${Math.min(found.length, 12)} relevant memory item(s) for this task` });
  } catch { /* memory off — proceed without seeded context */ }
}

async function finishManagedTask({ ok, reason, message }) {
  const m = state.manager;
  if (["finished", "error"].includes(m.status) && m.finishedTs) return; // already ended — don't end it twice
  m.status = ok ? "finished" : "error";
  m.finishedTs = Date.now();
  m.endReason = ok ? null : (reason || "unknown");
  m.endMessage = message ? String(message).slice(0, 300) : null;
  m.pendingModels = [];
  m.waitingSince = null;
  logManagerEvent({ category: "task", severity: ok ? "success" : "error", summary: ok ? "Task completed" : `Task ended: ${reason || "unknown"}${m.endMessage ? ` — ${m.endMessage}` : ""}`, details: { reason: reason || null } });
  saveTaskCheckpoint(); // synchronous: no await between "finished" and project.json existing (see saveTaskCheckpoint)
  if (m.endMessage) broadcast("manager-ack", { taskId: m.taskId, text: m.endMessage, ts: Date.now() });
  speakIfEnabled(ok ? "Done." : (m.endMessage || `Stopped: ${reason || "unknown"}`)); // N2
  broadcastManagerState();
}

// The stall-break itself: instead of dying quietly on MAX_TURNS_EXCEEDED after
// ~20 no-progress "thinking" turns, the butler tells the user it's stuck and
// asks for what it needs, then parks the task as NEEDS_INPUT so a fresh request
// (with the missing detail) can start cleanly. The question is derived from the
// last decision's own reason -- that's where the model already said WHY it
// couldn't proceed ("user hasn't provided the case details yet"), so we surface
// that verbatim rather than guessing. Surfaced three ways: the manager-ack line
// the UI shows above the chat, the manager log, and voice.
async function breakManagerStall(lastDecision) {
  const m = state.manager;
  const why = String((lastDecision && lastDecision.reason) || "").replace(/\s+/g, " ").trim();
  const ask = why
    ? `I've gone ${m.thinkingStreak} turns without making progress — I think I'm missing something. ${why.replace(/^i\b/i, "I")} Could you tell me what you'd like me to do, or give me the detail I'm waiting on?`
    : `I've gone ${m.thinkingStreak} turns without making progress and I think I'm stuck. Could you tell me what you'd like me to do next, or give me any detail I'm waiting on?`;
  logManagerEvent({ category: "response", severity: "warning", summary: ask, details: { thinkingStreak: m.thinkingStreak, lastAction: lastDecision && lastDecision.action, reason: why || null } });
  broadcast("manager-ack", { taskId: m.taskId, text: ask, ts: Date.now() });
  speakAs("butler", ask); // say it out loud regardless of the speak-on-ack setting -- this is a direct question to the user
  await finishManagedTask({ ok: false, reason: "NEEDS_INPUT" });
}

function stopManagedTask() {
  const m = state.manager;
  if (m.status === "idle") return { ok: false, error: "NOT_RUNNING" };
  m.status = "finished";
  m.pendingModels = [];
  m.finishedTs = Date.now();
  logManagerEvent({ category: "task", summary: "Task stopped by user" });
  broadcastManagerState();
  return { ok: true };
}

function pauseManagedTask() {
  if (state.manager.status === "idle") return { ok: false, error: "NOT_RUNNING" };
  state.manager.status = "paused";
  logManagerEvent({ category: "task", summary: "Task paused" });
  broadcastManagerState();
  return { ok: true };
}

function resumeManagedTask() {
  const m = state.manager;
  if (m.status !== "paused") return { ok: false, error: "NOT_PAUSED" };
  m.status = m.pendingModels.length ? "waiting" : "reviewing";
  logManagerEvent({ category: "task", summary: "Task resumed" });
  broadcastManagerState();
  if (!m.pendingModels.length) runManagerTurn();
  return { ok: true };
}

async function approveManagerAction() {
  const m = state.manager;
  if (!m.pendingApproval) return { ok: false, error: "NOTHING_PENDING" };
  const decision = m.pendingApproval;
  m.pendingApproval = null;
  m.status = "reviewing";
  logManagerEvent({ category: "approval", summary: "Action approved", action: decision.action, details: managerProvider.summarizeDecisionForLog(decision) });
  await executeManagerAction(decision);
  return { ok: true };
}

function rejectManagerAction(reason) {
  const m = state.manager;
  if (!m.pendingApproval) return { ok: false, error: "NOTHING_PENDING" };
  logManagerEvent({ category: "approval", summary: `Action rejected: ${reason || "no reason given"}`, action: m.pendingApproval.action, details: m.pendingApproval });
  m.pendingApproval = null;
  m.previousManagerActions.push({ action: "REJECTED_BY_USER", reason: reason || null, ts: Date.now() });
  m.status = "reviewing";
  broadcastManagerState();
  runManagerTurn();
  return { ok: true };
}

// --- House Rules: per-mode reactions to a new captured reply ----------------

async function handleDebateCapture(turn) {
  const hr = state.hr;
  const sentTargets = new Set();
  if (turn.site !== hr.order[hr.turnIndex]) return sentTargets;
  hr.turnIndex = (hr.turnIndex + 1) % hr.order.length;
  if (hr.turnIndex === 0) {
    hr.roundNum++;
    if (hr.rounds > 0 && hr.roundNum >= hr.rounds) { endHouseRule("rounds complete"); return sentTargets; }
  }
  const next = hr.order[hr.turnIndex];
  const msg = `[${turn.label} says]\n\n${turn.text}\n\nRespond directly to the strongest point they just made — agree, refute, or build on it — then add your own point.`;
  await hrSendTextTo(next, msg, null, sentTargets);
  return sentTargets;
}

async function handleDevilAngelCapture(turn) {
  const hr = state.hr;
  const sentTargets = new Set();
  const role = hr.roles[turn.site];
  if (!role) return sentTargets;

  if (role === "middle" && hr.phase === "awaiting-middle") {
    // Every middle capture starts a round — the very first (the opening
    // statement) as well as every later synthesis. Check the limit BEFORE
    // fanning out again (not after collecting Devil & Angel's replies), so a
    // "rounds: 1" run still lets Middle respond once to their feedback
    // instead of cutting off the moment those replies are collected.
    if (hr.rounds > 0 && hr.roundNum >= hr.rounds) { endHouseRule("rounds complete"); return sentTargets; }
    hr.roundNum++;

    const devilSite = findRoleSite("devil");
    const angelSite = findRoleSite("angel");
    const devilIntro = hr.rolesIntroduced.devil ? "" : `You're the Devil here — find every reason this could fail: weaknesses, risks, blind spots. Don't hold back.\n\n`;
    const angelIntro = hr.rolesIntroduced.angel ? "" : `You're the Angel here — find every reason this could succeed: strengths, what's already working, the strongest case for it.\n\n`;
    hr.rolesIntroduced.devil = true;
    hr.rolesIntroduced.angel = true;
    hr.buffer = {};
    hr.phase = "awaiting-devil-angel";
    await hrSendTextTo(devilSite, `${devilIntro}[Middle says]\n\n${turn.text}`, null, sentTargets);
    await hrSendTextTo(angelSite, `${angelIntro}[Middle says]\n\n${turn.text}`, null, sentTargets);
    return sentTargets;
  }

  if (role === "devil" && hr.phase === "awaiting-devil-angel") {
    hr.buffer.devil = turn.text;
  } else if (role === "angel" && hr.phase === "awaiting-devil-angel") {
    hr.buffer.angel = turn.text;
  } else {
    return sentTargets;
  }

  if (hr.buffer.devil != null && hr.buffer.angel != null) {
    const middleSite = findRoleSite("middle");
    const combined = `[Devil says]\n\n${hr.buffer.devil}\n\n[Angel says]\n\n${hr.buffer.angel}\n\nYou've heard both sides above. Respond to both: what do you concede, what do you push back on, how does your position evolve? State it clearly, since that's what goes back to them next.`;
    hr.buffer = {};
    hr.phase = "awaiting-middle";
    await hrSendTextTo(middleSite, combined, null, sentTargets);
  }
  return sentTargets;
}

async function handleChargebackCapture(turn) {
  const hr = state.hr;
  const sentTargets = new Set();
  const role = hr.roles[turn.site];
  if (!role) return sentTargets;
  const referee = findRoleSite("referee");

  if (role === "referee") {
    if (hr.phase === "awaiting-verdict") {
      turn.isVerdict = true;
      endHouseRule("verdict delivered");
    }
    return sentTargets; // any other referee reply is just an ack to an informational copy, ignored via ignoreCaptureFrom
  }

  const d1 = findRoleSite("debater1");
  const d2 = findRoleSite("debater2");

  if (role === "debater1" && hr.phase === "awaiting-debater1") {
    queueIgnore(referee);
    await hrSendTextTo(referee, `[${turn.label} says]\n\n${turn.text}`, null, sentTargets);
    hr.phase = "awaiting-debater2";
    await hrSendTextTo(d2, `[${turn.label} says]\n\n${turn.text}\n\nRespond with your counter-argument.`, null, sentTargets);
    return sentTargets;
  }

  if (role === "debater2" && hr.phase === "awaiting-debater2") {
    hr.roundNum++;
    if (hr.roundNum >= hr.rounds) {
      // Fold the last exchange and the verdict request into ONE message to the
      // referee — sending two separate messages back-to-back to the same chat
      // risks the second landing while the site's input is still disabled from
      // generating a reply to the first.
      hr.phase = "awaiting-verdict";
      await hrSendTextTo(referee, `[${turn.label} says]\n\n${turn.text}\n\nThe debate is over. Based on everything you've observed, deliver your verdict: who argued better, and why? Declare a winner.`, null, sentTargets);
    } else {
      queueIgnore(referee);
      await hrSendTextTo(referee, `[${turn.label} says]\n\n${turn.text}`, null, sentTargets);
      hr.phase = "awaiting-debater1";
      await hrSendTextTo(d1, `[${turn.label} says]\n\n${turn.text}\n\nRespond with your counter-argument.`, null, sentTargets);
    }
  }
  return sentTargets;
}

async function handleWhoWantsCapture(turn) {
  const hr = state.hr;
  const sentTargets = new Set();

  if (hr.phase === "awaiting-optins" && hr.optinPending.has(turn.site)) {
    hr.optinPending.delete(turn.site);
    // Tolerate a leaked leading [TO: X] tag (a stage doesn't strip it) so an
    // opt-in like "[TO: ALL] YES" still counts as a YES.
    if (parseRoundtableTag(turn.text).body.trim().toUpperCase().startsWith("YES")) hr.optinYes.push(turn.site);
    if (hr.optinPending.size > 0) return sentTargets;

    if (hr.optinYes.length === 0) { endHouseRule("nobody opted in"); return sentTargets; }
    hr.phase = "awaiting-real";
    hr.realPending = new Set(hr.optinYes);
    hr.realReplies = {};
    for (const s of hr.optinYes) await hrSendTextTo(s, "Go ahead — give your point.", null, sentTargets);
    return sentTargets;
  }

  if (hr.phase === "awaiting-real" && hr.realPending.has(turn.site)) {
    hr.realPending.delete(turn.site);
    hr.realReplies[turn.site] = turn.text;
    if (hr.realPending.size > 0) return sentTargets;

    hr.roundNum++;
    if (hr.rounds > 0 && hr.roundNum >= hr.rounds) { endHouseRule("rounds complete"); return sentTargets; }

    const checked = SITE_IDS.filter((s) => state.enabled[s]);
    const recap = Object.entries(hr.realReplies).map(([s, t]) => `[${SITES[s].label} says]\n\n${t}`).join("\n\n");
    const prompt = `Here's what came up last round:\n\n${recap}\n\nDo you have something worth adding right now — a new point, disagreement, or question? Reply with just YES or NO, and if YES, one line on your angle.`;
    hr.phase = "awaiting-optins";
    hr.optinPending = new Set(checked);
    hr.optinYes = [];
    for (const s of checked) await hrSendTextTo(s, prompt, null, sentTargets);
  }
  return sentTargets;
}

async function handleBrainstormCapture(turn) {
  const hr = state.hr;
  if (hr.phase === "awaiting-synthesis" && hr.roles[turn.site] === "synthesizer") {
    turn.isFinalPlan = true;
    endHouseRule("synthesis delivered");
  }
}

async function handleRotationCapture(turn) {
  const hr = state.hr;
  const sentTargets = new Set();
  const order = hr.order;
  const idx = order.indexOf(turn.site);
  if (idx === -1) return sentTargets;

  if (hr.phase === "awaiting-first") {
    if (turn.site !== order[0]) return sentTargets; // only ChatGPT's first reply starts the rotation
    hr.phase = "rotating";
    hr.lastSpeakerIndex = 0;
  } else if (hr.phase === "rotating") {
    const expectedIdx = (hr.lastSpeakerIndex + 1) % order.length;
    if (idx !== expectedIdx) return sentTargets; // not whoever we're expecting to RESPOND right now
    hr.lastSpeakerIndex = idx;
    hr.roundNum++;
  } else {
    return sentTargets;
  }

  const nextSite = order[(hr.lastSpeakerIndex + 1) % order.length];
  const thirdSite = order[(hr.lastSpeakerIndex + 2) % order.length];

  const respondMsg = `[${turn.label} says]\n\n${turn.text}\n\nRespond to this, continuing the conversation naturally.`;
  await hrSendTextTo(nextSite, respondMsg, null, sentTargets);

  queueSilentAck(thirdSite);
  const updateMsg = `[${turn.label} says]\n\n${turn.text}\n\nDon't respond to this yet — it's not your turn. Just note it so you're caught up, and reply with exactly: UPDATED`;
  await hrSendTextTo(thirdSite, updateMsg, null, sentTargets);
  return sentTargets;
}

async function handleBlindRoundCapture(turn) {
  const hr = state.hr;
  const sentTargets = new Set();
  if (hr.phase !== "awaiting-blind" || !hr.realPending.has(turn.site)) return sentTargets;
  hr.realPending.delete(turn.site);
  hr.realReplies[turn.site] = turn.text;
  if (hr.realPending.size > 0) return sentTargets; // still waiting on the others -- nobody gets shown anything yet

  // All three are in. Reveal each site's own independent answer to the
  // OTHER two (never its own back to itself), clearly framed as having been
  // given blind, then end the run -- this is a one-shot technique, not a
  // mode that keeps going.
  const sites = Object.keys(hr.realReplies);
  for (const s of sites) {
    const others = sites.filter((o) => o !== s)
      .map((o) => `[${SITES[o].label}'s independent answer]\n\n${hr.realReplies[o]}`)
      .join("\n\n");
    await hrSendTextTo(s, `Here's what everyone answered independently, before anyone could see anyone else's response:\n\n${others}`, null, sentTargets);
  }
  endHouseRule("all three answered independently");
  return sentTargets;
}

// Runs the active mode's own reaction to a new captured turn, returning the
// Set of targets it actually messaged (empty if it decided this turn wasn't
// its business, e.g. not-my-turn or an unrecognized role) -- pollSite()'s
// mesh-forward loop dedupes against this exact Set so a target already
// messaged directly by the House Rule never also gets a second, differently
// worded copy via mesh routing for the same turn.
async function handleHouseRuleCapture(turn) {
  switch (state.hr.mode) {
    case "debate": return (await handleDebateCapture(turn)) || new Set();
    case "devil-angel": return (await handleDevilAngelCapture(turn)) || new Set();
    case "chargeback": return (await handleChargebackCapture(turn)) || new Set();
    case "who-wants-to-speak": return (await handleWhoWantsCapture(turn)) || new Set();
    case "brainstorm": return (await handleBrainstormCapture(turn)) || new Set();
    case "rotation": return (await handleRotationCapture(turn)) || new Set();
    case "blind-round": return (await handleBlindRoundCapture(turn)) || new Set();
    default: return new Set(); // free-for-all rides entirely on the generic routing mesh below
  }
}

// P37.4: is this reply a check-in / number-teach answer? Strictly (its [MSG #] or
// word proves it), or loosely (short, holds a recent check-in word) when no
// Akọwe request is waiting for this AI's answer.
function probeReplyKindFor(site, text, answers) {
  let k = null;
  try { k = selfRepair.probeReplyKind(site, text, answers); } catch (_) { k = null; }
  if (!k && !akoweAwaitingReply(site)) { try { k = selfRepair.probeReplyKind(site, text, answers, { loose: true }); } catch (_) { k = null; } }
  return k;
}
async function pollSite(site) {
  if (state.busy[site]) return;
  if (freshChatSwitching[site]) return; // the pane is switching to a new chat: nothing on it is a reply (2026-11-09 log)
  const view = siteViews[site];
  if (!view || view.webContents.isDestroyed()) return;
  state.busy[site] = true;
  let forcedAccept = false; // TR-30: an untagged finished reply accepted because a send must type over it
  let akoweSiteErr = null; // the site's own error notice shown instead of the answer an Akọwe prompt waits for
  try {
    const res = await view.webContents.executeJavaScript(buildReadScript(site, effectiveOverrides(site)));
    // Gemini's citation chips ("PDF", "+ 1") can land AFTER the [FROM:] tag and
    // hide it — drop them before any completion check sees the text (TR-17).
    let text = site === "gemini" ? stripUiChips((res && res.text) || "") : ((res && res.text) || "");
    // Page chrome the read script couldn't skip by element ("ChatGPT said:",
    // "Claude responded: …", Claude's thinking summary, "just now", Gemini's
    // glued code labels) — cleaned here, before the envelope parser, the dedup
    // key, the check-in matcher or the Akọwe bridge ever see the text.
    try { text = cleanReplyText(site, text); } catch (_) {}
    const pend = state.pending[site];
    // The site's own "still generating" signal (its Stop button is showing, or
    // Send is disabled). This is the reliable "are they done speaking?" answer —
    // when the Send button comes back, the reply is finished. While generating we
    // never capture or nudge: it prevents grabbing a half-written reply on a
    // mid-stream pause, and it means a "done" is only ever a real done. If the
    // site's stop/send selectors don't match, this is false and completion falls
    // back to the [FROM:] tag / stability timer, exactly as before.
    const generating = !!(res && res.generating);
    // TR-28: the Stop button alone (older read results without the field fall back to `generating`).
    state.stopShown[site] = res && typeof res.stopShown === "boolean" ? res.stopShown : generating;
    readCount[site] = res && Number.isInteger(res.count) ? res.count : null;
    // 2026-11-09: a "part of the reply" fix with NO saved reply selector is the reader's own job (the page split one
    // reply over several blocks) — never blamed on a saved selector (the log's Gemini warning at every start).
    const savedReader = !!effectiveOverrides(site).assistant;
    // RD-2 (fix 2.1): a "part of the reply" fix says the saved reader is out of date only when the BUILT-IN reader
    // alone reads this reply (res.builtinReads). Otherwise (e.g. climbing from the saved reader's block to the whole
    // turn while the built-in selectors match nothing) it is the saved reader working with help — that used to count
    // as a failure, so a reader that read every reply was retired and left nothing that reads.
    // "ignored" (the saved one found nothing) counts only when the built-in reader really read text.
    const builtinFragment = !!res && !!res.fragmentFixed && savedReader && res.builtinReads === true;
    const helpedFragment = !!res && !!res.fragmentFixed && savedReader && res.builtinReads !== true;
    if (res && res.ok) lastReadFlags[site] = { ignored: !!res.overrideIgnored && !!String(res.text || "").trim(), fragment: builtinFragment, helped: helpedFragment, hit: typeof res.overrideHit === "boolean" ? res.overrideHit || helpedFragment : undefined };
    if (res && res.overrideIgnored && !overrideIgnoredWarned[site]) {
      overrideIgnoredWarned[site] = true;
      try { noteStaleThisStart(site, "assistant", "ignored"); } catch (_) {}
      logEvent("reply-selector-ignored", { site, selector: effectiveOverrides(site).assistant || null, severity: "warn", note: `the saved reply selector finds no reply of ${siteLabel(site)}'s (nothing, only your own messages, or the sidebar) — reading with the built-in reader instead; if this keeps happening AutoInjector stops using it by itself.` });
    } else if (res && res.ok && !res.overrideIgnored && overrideIgnoredWarned[site] && res.text) overrideIgnoredWarned[site] = false;
    if (builtinFragment && !fragmentWarned[site]) {
      fragmentWarned[site] = true;
      try { noteStaleThisStart(site, "assistant", "fragment"); } catch (_) {}
      logEvent("reply-selector-fragment", { site, selector: effectiveOverrides(site).assistant || null, severity: "warn", note: "the saved reply selector only reads part of each reply; using the whole reply instead — if this keeps happening AutoInjector stops using it by itself" });
    }
    if (generating || !hasEndTag(text)) tagSeenAt[site] = 0; // the settle ceiling restarts with each new tagged reply
    paneHealth.onRead(site, { textLen: text.length, generating, hasEndTag: hasEndTag(text), tail: text.slice(-160), nodeInfo: (res && res.nodeInfo) || null, inputFound: res && typeof res.inputFound === "boolean" ? res.inputFound : undefined });
    // P18: what the reader saw last (kept in memory only — never logged), for the
    // self-repair's evidence and its "is the user typing?" check.
    lastRead[site] = { text, textLen: text.length, generating, composerEmpty: res && typeof res.composerEmpty === "boolean" ? res.composerEmpty : null, inputFound: res && typeof res.inputFound === "boolean" ? res.inputFound : null, at: Date.now() };
    if (generating) { genReads[site] = (genReads[site] || 0) + 1; if (!generatingSince[site]) generatingSince[site] = Date.now(); }
    else generatingSince[site] = 0;
    // Publish generation-state transitions (drives the UI dot and the service
    // bridge's "generation" event) — the definitive "are they still speaking?".
    if (state.generating[site] !== generating) {
      state.generating[site] = generating;
      if (generating) { wroteSinceCapture[site] = true; try { relayTrace.noteGenerating(site); } catch (_) {} }
      else { try { relayTrace.noteIdle(site); } catch (_) {} }
      broadcast("generation", { site, generating });
    }

    // 🎨 An image job holds this pane: its turn belongs to the job (chatgpt-image.js).
    if (chatImageHolds(site)) { holdImageReply(site, text, generating); return; }

    if (!text) { state.pending[site] = { text: "", sinceTs: Date.now(), reprompted: false }; return; }

    if (generating) {
      // Still producing this reply — track the growing text and wait for the
      // Send button to return. Never complete or re-prompt a turn mid-stream.
      state.pending[site] = { text, sinceTs: Date.now(), reprompted: false };
      return;
    }

    // Completion gate. On the always-on baseline path a reply is DONE the instant
    // it carries a [FROM: X] end tag — no stability timer. "Bare mode" pauses the
    // envelope requirement for this pane: a house-rules stage runs its own
    // protocol, and a connectivity self-test / the Tuner deliberately ask for a
    // bare token with no [TO:]/[FROM:]. Those keep the original "text stopped
    // changing for STABLE_MS" completion and are never nudged for a missing tag.
    const stageActive = state.hr.active && STAGE_MODES.has(state.hr.mode);
    const bareMode = stageActive || selftestInFlight.has(site) || tunerInFlight.active || testRunInFlight.has(site);

    // "NONE" — nothing to add — is a complete signal on its own and needs no
    // [FROM:] closing tag. On the baseline path, recognize it once stable and
    // swallow it silently: it never reaches the transcript, never relays, and is
    // never nudged for a missing tag. (During a stage/self-test the pane's own
    // protocol handles its output, so this only applies outside bare mode.)
    if (!bareMode && isNoneSkip(text)) {
      if (text !== pend.text) { state.pending[site] = { text, sinceTs: Date.now(), reprompted: false }; return; }
      if (Date.now() - pend.sinceTs < STABLE_MS) return;
      const seen = state.captured[site];
      if (seen && seen.text === text) { closeUncapturedReply(site); return; } // already swallowed this exact NONE
      state.captured[site] = { id: state.nextTurnId++, site, label: SITES[site].label, text, ts: Date.now(), pinned: false };
      markCaptured(site);
      state.noTagReprompts[site] = 0;
      if (state.waiting[site]) {
        state.waiting[site] = false;
        state.waitingSince[site] = null;
        broadcast("waiting-changed", { site, waiting: false });
      }
      logEvent("roundtable-skip", { site, none: true });
      return;
    }

    if (bareMode) {
      if (text !== pend.text) { state.pending[site] = { text, sinceTs: Date.now(), reprompted: false }; return; }
      if (Date.now() - pend.sinceTs < STABLE_MS) return;
    } else if (!hasEndTag(text)) {
      // An untagged reply we ALREADY captured is not a new "forgot the tag"
      // event — most importantly, a connectivity self-test / Tuner reply is a
      // bare token (no envelope) captured in bare mode; once that mode ends its
      // leftover text must not trip a spurious "you forgot your [FROM:] tag"
      // nudge. Baseline never captures untagged text, so this only ever matches
      // something a bare-mode/stage run already handled.
      const already = state.captured[site];
      if (already && (already.text === text || already.rawText === text)) return;
      // An Akọwe prompt waits for this AI's answer, and the page shows the site's
      // OWN short error notice instead ("Sorry, something went wrong. Please try
      // your request again.", "Claude will return soon", …). Never accepted as
      // the answer (BF-16 below) and never nagged about its tag: once quiet it goes
      // to the site-error handling further down, which tells the bridge.
      akoweSiteErr = akoweAwaitingReply(site) ? siteErrors.siteErrorOf(text) : null;
      // TR-31: only the START of a reply ("[TO:" — seen live on Gemini) means
      // the reader can't see the rest of it. That's a reading problem, not the
      // AI forgetting its tag: never nag the AI about it; log it once.
      if (isTagFragment(text)) {
        if (unreadableWarned[site] !== text) {
          unreadableWarned[site] = text;
          logEvent("reply-unreadable", { site, text: text.trim(), nodeInfo: (res && res.nodeInfo) || null, severity: "warn", note: "the reader only sees the start of the reply — the page may have split it; use 🎯 to pick the reply text if this keeps happening" });
        }
        state.pending[site] = { text, sinceTs: pend.text === text ? pend.sinceTs : Date.now(), reprompted: true };
        return;
      }
      // Still streaming, OR finished-but-forgot-the-tag. Track quiet time; only
      // act once the pane has gone quiet past the watchdog window.
      if (text !== pend.text) { state.pending[site] = { text, sinceTs: Date.now(), reprompted: false }; return; }
      // P18.1/P18.7: the answer to a check-in / the teach message needs no tag —
      // take it once it has held still (never nag the AI about it). Only a reply
      // that answers the check-in's OWN [MSG #] and holds its word counts; any
      // other reply (an Akọwe chapter that happens to use the word) is left
      // to the handling below, exactly as without check-ins.
      // P37.4: also a late check-in / number-teach answer the Relay Trace can't tie to
      // its [MSG #] — never nagged ("you forgot your tag") either.
      if (selfRepair && probeReplyKindFor(site, text, relayWouldAnswer(site)) && !pend.reprompted && Date.now() - pend.sinceTs >= CAPTURE_SETTLE_MS) {
        acceptedUntaggedRaw[site] = text;
        text = `${text}\n[FROM: ${String(site).toUpperCase()}]`;
        forcedAccept = true;
        logEvent("untagged-reply-accepted", { site, chars: acceptedUntaggedRaw[site].length, note: "a check-in answer — no tag needed" });
      }
      // TR-30: a send is about to type into this pane, and its finished reply
      // has no [FROM:] tag. Typing now would bury it for good, so accept it as
      // finished (it has held still and the page isn't writing) and relay it;
      // the sender's message tells the AI about the missing tag.
      else if (forceAcceptUntagged.has(site) && !pend.reprompted && Date.now() - pend.sinceTs >= CAPTURE_SETTLE_MS && !looksLikeRateLimit(text) && !akoweSiteErr && !isNoneSkip(text)) {
        acceptedUntaggedRaw[site] = text;
        text = `${text}\n[FROM: ${String(site).toUpperCase()}]`;
        forcedAccept = true;
        logEvent("untagged-reply-accepted", { site, chars: acceptedUntaggedRaw[site].length, severity: "warn", note: "no [FROM:] tag, but a new message had to go in — accepted it rather than lose it" });
      } else if (Date.now() - pend.sinceTs < NOTAG_QUIET_MS) return;
      // BF-16: this pane owes the Akọwe bridge an answer to a prompt it
      // already typed. Akọwe asks for bare JSON and never gets tag reminders,
      // so once its reply has gone quiet it is taken as finished (the Relay
      // Trace still decides whether it answers Akọwe's prompt).
      // H26: a reply that should be JSON but whose brackets are still open (or that stops inside a string) is not
      // finished — the AI paused mid-way or the page has not drawn the rest. It is not handed to Akọwe yet (that wasted
      // a whole retry on half an answer); after CUT_WAIT_MS of no change it goes anyway (Akọwe repairs or asks again).
      else if (!pend.reprompted && akoweAwaitingReply(site) && replyLooksCut(text) && Date.now() - pend.sinceTs < CUT_WAIT_MS) {
        if (cutWarned[site] !== text) {
          cutWarned[site] = text;
          logEvent("reply-looks-cut", { site, chars: text.length, note: "the reply looks cut off (open brackets) — waiting for the rest before handing it to Akọwe" });
        }
        return;
      }
      else if (!pend.reprompted && akoweAwaitingReply(site) && !looksLikeRateLimit(text) && !akoweSiteErr && !isNoneSkip(text)) {
        acceptedUntaggedRaw[site] = text;
        text = `${text}\n[FROM: ${String(site).toUpperCase()}]`;
        forcedAccept = true;
        logEvent("untagged-reply-accepted", { site, chars: acceptedUntaggedRaw[site].length, note: "no [FROM:] tag on a reply while an Akọwe prompt waits for its answer — taken as finished, no reminder sent" });
      }
      // PR #126: the same for Alfred's ask_ai — he waits for this answer; a tag reminder would only delay it
      else if (!pend.reprompted && alfredAwaitingReply(site) && !looksLikeRateLimit(text) && !isNoneSkip(text)) {
        acceptedUntaggedRaw[site] = text;
        text = `${text}\n[FROM: ${String(site).toUpperCase()}]`;
        forcedAccept = true;
        logEvent("untagged-reply-accepted", { site, chars: acceptedUntaggedRaw[site].length, note: "no [FROM:] tag on a reply while Alfred waits for its answer — taken as finished, no reminder sent" });
      }
      // Quiet, no [FROM:] tag. A provider rate-limit/usage-cap notice never
      // carries our envelope and will never grow one, so let it fall through to
      // the rate-limit handler below (which captures + auto-pauses) instead of
      // futilely re-prompting a capped pane. Anything else is a real message the
      // AI forgot to close: treat it as lost and re-send the protocol asking for
      // a full resend — never capture an untagged (possibly partial) reply.
      if (!forcedAccept && !looksLikeRateLimit(text) && !akoweSiteErr) {
        if (!pend.reprompted) {
          state.pending[site].reprompted = true;
          missingEndTagReprompt(site, text);
        }
        return;
      }
      // rate-limit (or TR-30 accepted): fall through to the handling below.
    }
    // Baseline with the end tag present: capture once the text has held still
    // for CAPTURE_SETTLE_MS (TR-17), so a reply still being re-drawn isn't
    // captured twice.
    if (!bareMode && hasEndTag(text) && !forcedAccept) {
      // Hold still = same words ignoring spacing; and never wait more than 3x
      // the settle time from when the tag first appeared (a reply whose page
      // text keeps flickering must still be captured).
      if (!tagSeenAt[site]) tagSeenAt[site] = Date.now();
      const capped = Date.now() - tagSeenAt[site] >= CAPTURE_SETTLE_MS * 3;
      if (settleKey(text) !== settleKey(pend.text)) {
        state.pending[site] = { text, sinceTs: Date.now(), reprompted: false };
        if (!capped) return;
      } else if (Date.now() - pend.sinceTs < CAPTURE_SETTLE_MS && !capped) return;
    }

    const already = state.captured[site];
    // A new reply block on the page means a new reply even if its words match
    // the last one (TR-17); otherwise identical text is the reply we already have.
    const newBlock = capturedCount[site] != null && readCount[site] != null && readCount[site] > capturedCount[site];
    // P18.5: a reply that answers a message sent since the last capture is new even
    // when its words equal the last reply's: the AI was seen writing (for at least
    // two reads, so a Stop-button flicker doesn't count) after that message went out.
    let answersNew = false;
    try { answersNew = !!(wroteSinceCapture[site] && (genReads[site] || 0) >= 2 && relayTrace.openStarted(site)); } catch (_) { answersNew = false; }
    if (already && already.text === text && !newBlock && !answersNew) return; // no new completed reply
    // TR-17: the same reply re-drawn (spacing / citation chips changed) is not a
    // new reply — never capture or relay it twice. Remember the new raw text so
    // the next poll doesn't see it as new either.
    const sameBlock = capturedCount[site] != null && readCount[site] === capturedCount[site]; // no new reply block appeared
    // Applies on the baseline AND during House Rules stages; only the bare-token
    // self-tests / Tuner / test runs are left alone.
    const redrawCheck = !(selftestInFlight.has(site) || tunerInFlight.active || testRunInFlight.has(site));
    // 2026-11-09: also the same words with the envelope tags now showing ([TO: USER] / [FROM: X] drawn in their own
    // blocks a moment later) — e.g. a reply already handed to Akọwe untagged must not come back as a "new" reply.
    const sameBody = !!already && sameReplyText(stripEnvelope(already.rawText || already.text), stripEnvelope(text));
    if (redrawCheck && !answersNew && already && sameBlock && Date.now() - (already.ts || 0) < REPLY_REVISION_MS && (sameReplyText(already.text, text) || sameBody)) {
      state.captured[site] = { ...already, text, ts: Date.now() }; // a later re-draw is measured from this one
      if (forcedAccept) state.captured[site].rawText = acceptedUntaggedRaw[site];
      logEvent("reply-redrawn", { site, chars: text.length, note: "same reply re-drawn by the page — not captured or relayed again" });
      return;
    }

    // A rate-limit/usage-cap message isn't a real contribution — feeding it
    // into routing/House Rules/Prompt Sequence/the manager loop would relay
    // "try again later" to the other AIs (or the manager) as if it were a
    // genuine reply, cascading garbage through the whole run. Catch it first
    // (ahead of the ignore/silentAck checks below), always — not just while
    // a House Rule is active, since plain Auto-routing and Prompt Sequence
    // are just as vulnerable to this. It's still captured and shown (marked
    // isRateLimited) so the user can see what actually happened, but nothing
    // downstream of this point runs for it. A House Rule additionally
    // auto-pauses itself, same as before; outside one, routing/mesh state is
    // left alone — there's nothing structured to pause.
    // The same goes for the site's own error notice shown instead of the answer an
    // Akọwe prompt waits for (akoweSiteErr, set above): captured and shown, never
    // relayed — and the Akọwe bridge is told "temporary site error" (503
    // SITE_ERROR), so Akọwe waits and asks again (or uses another AI) instead of
    // taking the notice as a bad answer and spending its retries on it.
    let rateLimited = looksLikeRateLimit(text);
    // PR #123: "this chat is too long — start a new chat" wins: its fix is a fresh chat, not waiting for a limit
    const siteErrKind = akoweSiteErr && akoweSiteErr.kind === "chat-full" ? "chat-full" : rateLimited ? "rate-limit" : (akoweSiteErr ? akoweSiteErr.kind : null);
    if (siteErrKind === "chat-full") rateLimited = false;
    if (siteErrKind) {
      const turn = { id: state.nextTurnId++, site, label: SITES[site].label, text, ts: Date.now(), pinned: false };
      if (rateLimited) turn.isRateLimited = true; else turn.siteError = siteErrKind;
      state.captured[site] = turn;
      markCaptured(site);
      pushTranscriptTurn(turn);
      broadcast("capture", turn);
      if (siteErrKind === "chat-full") { try { freshChat.markFull(site); } catch (_) {} }
      // PR #123: the notice may say when the limit resets ("until 3:40 PM", "try again in 2 hours") -> Akọwe waits until then
      const limitResetAt = siteErrKind === "rate-limit" ? siteErrors.limitResetAt(text) : null;
      if (limitResetAt && akoweBridge) { try { akoweBridge.noteLimitReset(site, limitResetAt); } catch (_) {} }
      if (rateLimited) logEvent("rate-limit-detected", { site, chars: text.length, houseRuleActive: state.hr.active, resetsAt: limitResetAt ? new Date(limitResetAt).toISOString() : undefined });
      else logEvent("site-error-detected", { site, chars: text.length, kind: siteErrKind, severity: "warn", note: siteErrors.describeSiteError(siteLabel(site), siteErrKind) });
      if (state.waiting[site]) {
        state.waiting[site] = false;
        state.waitingSince[site] = null;
        broadcast("waiting-changed", { site, waiting: false });
      }
      if (akoweBridge && akoweAwaitingReply(site)) {
        let answers = null;
        try { answers = relayTrace.answersOf(turn.id); } catch (_) {}
        let owned = false;
        try { owned = akoweBridge.onCaptured({ ...turn, answers, siteError: siteErrKind, limitResetAt }); } catch (e) { logEvent("akowe-error", { site, error: String(e) }); }
        if (owned) {
          try { relayTrace.noteHeld(turn.id, "akowe"); } catch (_) {}
          logEvent("akowe-site-error", { site, kind: siteErrKind, chars: text.length, severity: "warn", note: siteErrors.describeSiteError(siteLabel(site), siteErrKind) });
        }
      }
      if (rateLimited && state.hr.active) {
        state.hr.active = false;
        state.hr.pauseReason = "rate-limit";
        state.hr.pausedRouting = routingSnapshot();
        for (const s of SITE_IDS) state.routing[s].clear();
        state.meshActive = false;
        logEvent("houserule-paused", { mode: state.hr.mode, reason: "rate-limit" });
        broadcastHouseRule();
      }
      saveStateDebounced();
      return;
    }

    // Roundtable v2's [TO: X] tag routing is the program's permanent
    // baseline — it applies to every captured reply on every site, all the
    // time, EXCEPT while one of the 7 structured "stage" formats (Debate,
    // Chargeback, etc.) is actively driving replies instead. A stage
    // temporarily takes over; the moment it's stopped, tag-routing resumes
    // underneath automatically (there's no separate "start Roundtable"
    // event to re-trigger — it's just always there). The tag is literally
    // the first thing the AI typed, so it has to be parsed and stripped
    // BEFORE the turn is built below, since that's what gets pushed to the
    // transcript and broadcast live. [TO: NONE] means "nothing to add" and
    // is swallowed entirely, never reaching the transcript. (stageActive was
    // already computed for the completion gate above.)
    // P18.1/P18.7: the answer to a check-in (or to the teach message) belongs to the
    // self-repair: never shown in the conversation, never relayed, never nagged.
    // Ownership is by [MSG #] (the Relay Trace) plus the check-in's word: a reply
    // that answers an older message (an Akọwe prompt, a relay) goes to its owner.
    const checkinAnswers = relayWouldAnswer(site);
    // P37.4: a reply that is (very likely) a check-in / number-teach answer even when
    // it can't be proven (late, no word, its [MSG #] only a check-in's) is held the
    // same way: no relay, no transcript, and never a missing-[TO:]-tag nag.
    const probeKind = selfRepair ? probeReplyKindFor(site, text, checkinAnswers) : null;
    if (probeKind) {
      const turnId = state.nextTurnId++;
      state.captured[site] = { id: turnId, site, label: SITES[site].label, text, ts: Date.now(), pinned: false, checkIn: true };
      markCaptured(site);
      lastActivityAt[site] = Date.now();
      try { relayTrace.noteHeld(turnId, "check-in"); } catch (_) {}
      if (state.waiting[site]) {
        state.waiting[site] = false;
        state.waitingSince[site] = null;
        broadcast("waiting-changed", { site, waiting: false });
      }
      // PR #120: a reply that answers a check-in without being "owned" (no word, an
      // earlier check-in's word, late) still proves the AI answers: self-repair credits
      // it (slow, never broken) — or, when it is the site's own error notice
      // ("Sorry, something went wrong…"), ends the waiting check-in as a page error.
      let probeSiteErr = null;
      if (probeKind !== "owned") {
        const bare = String(forcedAccept ? acceptedUntaggedRaw[site] : text).replace(/\[\s*(?:TO|FROM)\s*:[^\]\r\n]{0,40}\]/gi, "").trim();
        probeSiteErr = siteErrors.siteErrorOf(bare);
      }
      let credited = false;
      if (probeKind === "owned") { try { selfRepair.onCaptured(site, { text, answers: checkinAnswers }); } catch (_) {} }
      else { try { credited = selfRepair.noteProbeAnswer(site, { answers: checkinAnswers, siteError: !!probeSiteErr }); } catch (_) {} }
      logEvent("checkin-reply", { site, chars: text.length, how: probeKind === "owned" ? undefined : probeKind, siteError: probeSiteErr ? probeSiteErr.kind : undefined, credited: probeKind !== "owned" ? credited : undefined });
      return;
    }
    let roundtableTag = null;
    let roundtableExplicit = false;
    ftRecordCapture(site, forcedAccept ? acceptedUntaggedRaw[site] : text); // 🧪 Feature Test: keep the RAW reply (tags and all) while a test runs
    let displayText = text;
    if (!stageActive) {
      const parsed = parseRoundtableTag(text);
      roundtableTag = parsed.tag;
      roundtableExplicit = parsed.explicit === true;
      displayText = parsed.body;
      if (roundtableTag === "NONE") {
        state.captured[site] = { id: state.nextTurnId++, site, label: SITES[site].label, text, ts: Date.now(), pinned: false };
        markCaptured(site);
        if (state.waiting[site]) {
          state.waiting[site] = false;
          state.waitingSince[site] = null;
          broadcast("waiting-changed", { site, waiting: false });
        }
        logEvent("roundtable-skip", { site });
        return;
      }
    }
    // Strip the [FROM: X] closing tag so the envelope marker never reaches the
    // transcript, the routed message, or a saved PDF — the sender is already
    // shown by the bubble/label. Universal: a stage reply carrying one is cleaned
    // too. (On the baseline path the tag's presence is what got us here.)
    displayText = parseEndTag(displayText).body;
    // Gemini's citation chips ("PDF", "+ 1") are page furniture, not words the
    // AI wrote — keep them out of the transcript and the relayed message.
    if (site === "gemini") displayText = stripUiChips(displayText);

    // Empty envelope (e.g. "[TO: GEMINI][FROM: CLAUDE]" with no body between the
    // tags) — nothing to show or relay. Swallow it rather than pushing an empty
    // bubble and forwarding an empty, frame-only message into another pane.
    // Baseline path only; a stage/self-test manages its own (already-bare) output.
    if (!bareMode && !displayText.trim()) {
      state.captured[site] = { id: state.nextTurnId++, site, label: SITES[site].label, text, ts: Date.now(), pinned: false };
      markCaptured(site);
      state.noTagReprompts[site] = 0;
      if (state.waiting[site]) {
        state.waiting[site] = false;
        state.waitingSince[site] = null;
        broadcast("waiting-changed", { site, waiting: false });
      }
      logEvent("roundtable-skip", { site, empty: true });
      return;
    }

    const ignoreCount = state.hr.active ? state.hr.ignoreCaptureFrom.get(site) || 0 : 0;
    const silentAckCount = state.hr.active ? state.hr.silentAckFrom.get(site) || 0 : 0;

    // Both of these are "swallowed" — logged for troubleshooting only, never
    // pushed into the transcript/UI, never treated as a turn that advances
    // anything. This is what keeps Chargeback's Referee acknowledgments and
    // Rotation's "UPDATED" confirmations completely out of the user-facing
    // conversation.
    if (ignoreCount > 0 || silentAckCount > 0) {
      if (ignoreCount > 0) state.hr.ignoreCaptureFrom.set(site, ignoreCount - 1);
      if (silentAckCount > 0) state.hr.silentAckFrom.set(site, silentAckCount - 1);
      state.captured[site] = { id: state.nextTurnId++, site, label: SITES[site].label, text, ts: Date.now(), pinned: false };
      markCaptured(site);
      if (state.waiting[site]) {
        state.waiting[site] = false;
        state.waitingSince[site] = null;
        broadcast("waiting-changed", { site, waiting: false });
      }
      logEvent(silentAckCount > 0 ? "update-ack" : "ignored-ack", { site, chars: text.length });
      return;
    }

    const turn = { id: state.nextTurnId++, site, label: SITES[site].label, text: displayText, ts: Date.now(), pinned: false };
    if (roundtableTag) turn.roundtableTag = roundtableTag;
    // Only a tag the AI actually wrote limits Auto routing (TR-05); an untagged
    // reply (defaulted to USER) is forwarded by Auto exactly as before.
    const meshTag = roundtableExplicit ? turn.roundtableTag : null;
    // state.captured[site] tracks the RAW text (matching what pollSite reads
    // straight off the page) so the "already.text === text" dedup check
    // above keeps working on the next poll — storing the tag-stripped
    // displayText here instead would make it permanently mismatch the raw
    // DOM text every subsequent poll, causing the exact same roundtable
    // reply to be re-captured and re-relayed forever.
    // Record the captured reply into the shared SQLite message log (guarded;
    // no-ops if the database backend is unavailable).
    try { dbService.recordTurn(turn); } catch (_) {}

    // The dedup key must be the RAW page text (what the next poll will read).
    // Whenever we stripped an envelope tag ([TO:] at the front and/or [FROM:] at
    // the end) the display text differs from the page, so store raw text for the
    // "already captured this" check; otherwise store the turn as-is.
    state.captured[site] = (text !== turn.text) ? { ...turn, text } : turn;
    markCaptured(site);
    lastActivityAt[site] = Date.now();
    convoActivityAt[site] = Date.now();
    // P18: a normal reply that answers a delivered message proves this AI works.
    try { const ans = relayTrace.answersOf(turn.id); if (selfRepair && ans && ans.length) selfRepair.noteWorking(site); } catch (_) {}
    state.noTagReprompts[site] = 0; // a valid reply landed — clear any missing-tag nudge streak
    if (roundtableExplicit) state.noToReminders[site] = 0;

    if (state.waiting[site]) {
      state.waiting[site] = false;
      state.waitingSince[site] = null;
      broadcast("waiting-changed", { site, waiting: false });
    }

    // Akọwe bridge: a reply to a bridge request is OWNED by the bridge
    // (contract v1 rule 3) — it's shown in the transcript above, but none of the
    // relay machinery below (mesh, roundtable, House Rules, Prompt Sequence,
    // Manager) ever sees it. onCaptured() returns false when the bridge is off
    // or has nothing pending for this site, leaving normal handling untouched.
    if (akoweBridge) {
      let owned = false;
      // Ownership is by [MSG #] number (BF-01): the Relay Trace says which
      // messages this reply answers; the bridge takes it only if one of them is
      // the prompt it typed.
      let answers = null;
      try { answers = relayTrace.answersOf(turn.id); } catch (_) {}
      try { owned = akoweBridge.onCaptured({ ...turn, answers }); } catch (e) { logEvent("akowe-error", { site, error: String(e) }); }
      if (owned) {
        try { relayTrace.noteHeld(turn.id, "akowe"); } catch (_) {}
        // P16: remember which Akọwe request (and so which book) this reply
        // belongs to, so "Extract → This Akọwe book only" can pick it out.
        let req = null;
        try { for (const s of (answers || [])) { const r = getBookTracker().requestBySeq(s); if (r && (!req || r.at > req.at)) req = r; } } catch (_) {}
        // PR #123: Akọwe has the full answer; the conversation list keeps a short copy (first 2,000 characters), so
        // a long run's memory and state file stay small. state.captured keeps the raw page text (the dedup check).
        const short = transcriptStore.trimOwnedText(turn.text);
        const shown = Object.assign({}, turn, { text: short.text });
        if (short.trimmed) shown.fullChars = short.fullChars;
        if (req) shown.bf = { requestId: req.requestId, projectId: req.projectId };
        pushTranscriptTurn(shown);
        broadcast("capture", shown);
        logEvent("captured", { site, chars: displayText.length });
        saveStateDebounced();
        try { freshChat.noteReply(site, text.length); } catch (_) {}
        logEvent("akowe-owned-reply", { site, chars: turn.text.length, request_id: req ? req.requestId : undefined });
        return;
      }
    }
    // 🎩 Alfred's ask_ai (PR #126): the reply to HIS message ([MSG #]) goes to him — shown in the conversation like
    // any reply, but never relayed to the other AIs (it answers Alfred, not the conversation).
    if (alfredTakeReply(site, turn)) {
      try { relayTrace.noteHeld(turn.id, "alfred"); } catch (_) {}
      pushTranscriptTurn(turn);
      broadcast("capture", turn);
      logEvent("captured", { site, chars: displayText.length });
      saveStateDebounced();
      logEvent("alfred-ask-ai", { site, step: "reply", chars: turn.text.length });
      return;
    }
    pushTranscriptTurn(turn);
    broadcast("capture", turn);
    logEvent("captured", { site, chars: displayText.length });
    saveStateDebounced();
    relayConvoAt[site] = Date.now(); // a conversation reply (not Akọwe's) — see carryOnContext()

    // Mesh routing (Auto/Auto-Both/manual routing:set) and either tag-based
    // Roundtable relay OR an active House Rules stage can both independently
    // name the SAME target for the SAME captured reply -- e.g. full mesh
    // routing is on AND the AI's own [TO: X] tag also points at that site,
    // or mesh routing is on AND the active House Rule's own state machine
    // independently messages that same target (reachable in practice
    // because the per-pane Auto toggle isn't disabled during a House Rules
    // run). Without this dedupe, that target used to get sent to TWICE for
    // one reply -- a real, confirmed duplicate-delivery bug, not a timing
    // race. Whichever mechanism actually owns this turn (tag routing when
    // no stage is active, the House Rule's own reaction when one is) takes
    // priority for any target it already covers; mesh only forwards to
    // whatever's left. The House Rule's reaction has to run FIRST so its
    // real target Set exists before mesh decides what's left over --
    // roundtableTargetsFor() doesn't have this ordering constraint since
    // it's a pure function of the turn, computable at any point.
    // Loop guard: a short reply that's already ping-ponged several times is
    // still shown, but not relayed onward — this breaks a model-acknowledgment
    // loop without suppressing real content. Applies only to the free AI-to-AI
    // relay (roundtable + mesh); the bounded, directed paths (House Rules
    // stages, Prompt Sequence, Manager) always run.
    const looping = !stageActive && loopSuppressRelay(turn.text);
    if (looping) { logEvent("loop-suppressed", { site, chars: turn.text.length }); try { relayTrace.noteHeld(turn.id, "loop-guard"); } catch (_) {} }
    if (!state.relayEnabled && !stageActive) { try { relayTrace.noteHeld(turn.id, "relay-off"); } catch (_) {} }
    // "Stop AIs Talking" (relay:silence) flips relayEnabled off. It must halt
    // EVERY automatic AI->AI forwarding path, including the always-on baseline
    // [TO:] tag relay below — not just the mesh routing arrays it also clears.
    // A stage format (House Rules) is already torn down by the same stop, so its
    // path is gated by stageActive/hr.active, not this flag.
    let relayOn = state.relayEnabled;
    let autoForwarded = 0; // how many AIs Auto passed this reply to (TR-22 flag wording)
    // TR-06: count this reply as one automatic hop if it is about to be handed
    // on automatically (to another AI, the Butler or the terminal). Past the
    // limit, nothing is relayed until the user acts. House Rules stages are
    // bounded by their own rounds and don't count.
    if (!stageActive && relayOn && !looping) {
      const tagTargets = roundtableTargetsFor(turn);
      const terminalActs = turn.roundtableTag === "TERMINAL" && (lockersOn() || terminalOffWouldNotify(site)); // lockers off: only the one notice counts
      const wouldRelay = turn.roundtableTag === "BUTLER" || terminalActs || tagTargets.length > 0 ||
        relayPolicy.meshTargetsFor({ site, tag: meshTag, routing: state.routing[site], alreadyCovered: new Set(tagTargets), stageActive: false }).length > 0;
      if (wouldRelay) {
        const hop = autoHops.note();
        if (!hop.allowed) {
          relayOn = false;
          try { relayTrace.noteHeld(turn.id, "hop-limit"); } catch (_) {}
          logEvent("hop-limit", { site, hops: hop.hops, max: hop.max, severity: "warn" });
          if (hop.justPaused) {
            broadcast("relay-paused", { hops: hop.hops, max: hop.max, ts: Date.now(), text: `The AIs have passed messages to each other ${hop.max} times in a row without you, so automatic relaying is paused (this stops runaway loops). Their replies still show here. Send a message, or click Auto, to let them continue.` });
          }
        }
      }
    }
    if (!stageActive && turn.roundtableTag === "BUTLER") {
      // E05: the AI addressed the local butler with [TO: BUTLER]. Hand it to the
      // butler's converse path and do NOT also mesh-forward it to the other AIs.
      if (relayOn) { try { relayTrace.noteHandoff(turn.id, "butler"); } catch (_) {} await deliverToButler(turn); }
    } else if (!stageActive && turn.roundtableTag === "TERMINAL") {
      // Command Prompt connection: the AI wants commands run on this PC. Never
      // mesh-forwarded to the other AIs. Gated by "Stop AIs Talking" (and the
      // hop limit) like every other automatic path; the run itself is
      // fire-and-forget so a long command never holds this pane's poll loop.
      if (!lockersOn()) ignoreTerminalWhileOff(turn, relayOn); // 📁 lockers off: never run; logged, one notice per AI
      else if (relayOn) { try { relayTrace.noteHandoff(turn.id, "terminal"); } catch (_) {} deliverToTerminal(turn); }
      else logEvent("terminal-request-dropped", { from: site, reason: state.relayEnabled ? "hop-limit" : "relay-silenced" });
    } else {
      let hrSentTargets = new Set();
      // The tag relay and Auto forwards are NOT awaited (TR-25): a target that
      // is still writing may take minutes, and this pane must keep being read
      // meanwhile. Per-target send queues keep each AI's messages in order.
      const relayJobs = [];
      if (stageActive) hrSentTargets = await handleHouseRuleCapture(turn);
      else if (!looping && relayOn) relayJobs.push(handleRoundtableCapture(turn));
      const roundtableTargets = !stageActive ? new Set(roundtableTargetsFor(turn)) : hrSentTargets;
      if (!looping && relayOn) {
        // TR-05: a [TO: USER] reply is for the person, not the other AIs.
        const meshTargets = relayPolicy.meshTargetsFor({ site, tag: meshTag, routing: state.routing[site], alreadyCovered: roundtableTargets, stageActive });
        if (!meshTargets.length && state.routing[site].size && !stageActive && meshTag === "USER") { logEvent("mesh-skip-to-user", { site }); try { relayTrace.noteHeld(turn.id, "to-user"); } catch (_) {} }
        autoForwarded = meshTargets.length;
        // Forward the ENVELOPE-STRIPPED body (turn.text), same as the tag-routing
        // relay — never the raw page text, which still carries [TO:]/[FROM:].
        // Side by side, like the tag relay (TR-25).
        for (const target of meshTargets) relayJobs.push(sendTextTo(target, turn.text, site, { sourceTurnId: turn.id }));
      }
      if (relayJobs.length) Promise.all(relayJobs).catch((e) => logEvent("relay-error", { site, error: String(e) }));
    }
    // TR-22: no [TO:] tag on a normal reply -> flag it and re-send the rules.
    // Not during a House Rules stage or a self-test/Tuner (their own formats),
    // nor while the Feature Test or relay check is running.
    if (!stageActive && !bareMode && !roundtableExplicit && !forcedAccept && !ftState.running && !bbState.running && !(selfRepair && selfRepair.probeReplyKind(site, text, null, { loose: true }))) { // a TR-30 accepted reply's flag rides on the next message; P37.4: never for a check-in / teach answer
      missingToReminder(site, { forwarded: autoForwarded }).catch(() => {});
    }
    if (state.sequence.active) await handleSequenceCapture(turn);
    if (state.manager.status === "waiting") await handleManagerCapture(turn);
  } catch (e) {
    logEvent("poll-error", { site, error: String(e) });
  } finally {
    // TR-30: the captured turn remembers the untagged text the page shows, so
    // the next read isn't taken for a new reply (or nagged about its tag).
    if (forcedAccept && state.captured[site] && acceptedUntaggedRaw[site]) state.captured[site].rawText = acceptedUntaggedRaw[site];
    state.busy[site] = false;
  }
}

// --- Shared database (SQLite) IPC ------------------------------------------
ipcMain.handle("db:status", async () => {
  try { return dbService.status(); } catch (e) { return { available: false, reason: String(e) }; }
});
ipcMain.handle("db:recent-messages", async (_evt, limit) => {
  try { return dbService.recent(limit || 100); } catch (e) { return []; }
});

// --- Stable Diffusion (Image Studio) IPC -----------------------------------

// --- System monitor IPC ----------------------------------------------------

// Run the system check, post the report into the conversation/message log, and
// save it. Returns the report text.
function formatSystemReport(rep) {
  const s = rep.snapshot || {}, r = rep.recommendation || {};
  const lines = ["SYSTEM CHECK", ""];
  if (s.error) { lines.push(`⚠ ${s.error}`); return lines.join("\n"); }
  if (s.cpu) lines.push(`CPU: ${s.cpu.brand || "?"} · ${s.cpu.cores || "?"} cores${s.cpu.speedGHz ? ` · ${s.cpu.speedGHz} GHz` : ""}${s.temps && s.temps.cpuMainC ? ` · ${s.temps.cpuMainC}°C` : ""}`);
  if (s.mem) lines.push(`RAM: ${s.mem.totalGB} GB total · ${s.mem.usedGB} GB used`);
  if (s.gpus && s.gpus.length) { for (const g of s.gpus) lines.push(`GPU: ${g.model}${g.vramGB ? ` · ${g.vramGB} GB VRAM` : ""}${g.tempC ? ` · ${g.tempC}°C` : ""}`); }
  else lines.push("GPU: none detected");
  if (s.os) lines.push(`OS: ${s.os.distro || s.os.platform || "?"} ${s.os.release || ""} (${s.os.arch || ""})`);
  if (r.llm) lines.push("", `Can run — local models: ${r.llm.tier} (${r.llm.detail})`, `Can run — Stable Diffusion: ${r.sd.tier} (${r.sd.detail})`);
  return lines.join("\n");
}

// --- Ollama model manager IPC ----------------------------------------------
ipcMain.handle("ollama:detect", async () => { try { return await ollamaManager.detect(); } catch (e) { return { available: false, reason: String(e) }; } });
ipcMain.handle("ollama:list", async (_evt, endpoint) => { try { return await ollamaManager.listInstalled(endpoint); } catch (e) { return { ok: false, models: [] }; } });
ipcMain.handle("ollama:recommended", async (_evt, arg) => {
  try {
    const opts = (arg && typeof arg === "object") ? arg : { vramGB: arg };
    const list = opts.uncensored ? ollamaManager.recommendedUncensored(opts.vramGB) : ollamaManager.recommended(opts.vramGB);
    return { models: list, uncensored: !!opts.uncensored };
  } catch (e) { return { models: [] }; }
});
ipcMain.handle("ollama:pull", async (_evt, model) => {
  try {
    // Route the download at the app's own Ollama (when it's up) so the blobs
    // land in "stuff and thing"; otherwise fall back to the default daemon.
    const host = ollamaManager.managedStatus().running ? ollamaManager.managedStatus().host : undefined;
    const { done } = ollamaManager.pull(model, (line) => broadcast("ollama-progress", { model, line }), { host });
    const r = await done;
    broadcast("ollama-progress", { model, line: r.ok ? "✓ done" : `⚠ ${r.error}`, done: true, ok: !!r.ok });
    return r;
  } catch (e) { return { ok: false, error: String(e) }; }
});

// The 13 log tags (labels + colours) for the renderer's chips + filters. Served
// over IPC because the sandboxed preload can't require a local module.
ipcMain.handle("logs:tags", () => ({ TAGS: logTags.TAGS, TAG_IDS: logTags.TAG_IDS }));

// Where does the app store its language models, and where do the ones already
// downloaded on this machine currently live? Drives the Models panel's "storing
// here ✓ / move them here" UI.
ipcMain.handle("ollama:managed-status", () => {
  try {
    const st = ollamaManager.managedStatus();
    let targetDir = null; try { targetDir = outputManager.modelsDir("llm"); } catch (_) {}
    return { ...st, targetDir, defaultStore: ollamaManager.defaultStoreDir() };
  } catch (e) { return { running: false, error: String(e) }; }
});

// Move the models already downloaded (Ollama's default store) into the shared
// "stuff and thing" folder, so nothing is left behind. Streams progress.
ipcMain.handle("ollama:migrate", async () => {
  try {
    let to; try { to = outputManager.modelsDir("llm"); } catch (_) { return { ok: false, error: "content folder not ready" }; }
    const from = ollamaManager.defaultStoreDir();
    broadcast("ollama-progress", { model: "(migrate)", line: `Moving models from ${from} → ${to}` });
    const r = ollamaManager.migrateStore({ from, to, onLog: (line) => broadcast("ollama-progress", { model: "(migrate)", line }) });
    broadcast("ollama-progress", { model: "(migrate)", line: r.ok ? `✓ ${r.moved} moved, ${r.skipped} already there${r.note ? " — " + r.note : ""}` : `⚠ ${r.error}`, done: true, ok: !!r.ok });
    return r;
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ============================================================================
// B6 — 🎩 Alfred's AI: one-button setup + 🩺 check + model finder (llm:*)
// ----------------------------------------------------------------------------
// llm-setup.js is the Electron-free core (find/install/start Ollama, pull with
// % progress, use a model, the check rows and their fixes, the ONE button).
// model-catalog.js / llm-hardware.js (the model finder + "does it fit this PC")
// are optional here: required guarded, so this block works without them.
// Progress + state go to the renderer on the "llm" channel. Nothing here
// throws back to the renderer; the Hugging Face token is sealed with
// secret-store.js and never logged, broadcast or returned.
// ============================================================================
const llmSetupLib = require("./llm-setup");
function llmOptional(name) { try { return require(name); } catch (_) { return null; } }
const llmHardwareLib = llmOptional("./llm-hardware");
const modelCatalogLib = llmOptional("./model-catalog");
// Measured answer speed per local model (alfred-ai.js records it from Ollama's replies), kept across restarts.
const llmSpeedLib = llmOptional("./llm-speed");
let llmSpeedReady = false;
function llmSpeeds() {
  if (!llmSpeedLib) return {};
  try {
    if (!llmSpeedReady) { llmSpeedReady = true; llmSpeedLib.configure({ file: path.join(userDataDir(), "llm-speeds.json") }); }
    return llmSpeedLib.all();
  } catch (_) { return {}; }
}
let llmHfToken = null; let llmHfLoaded = false;
function llmSecretsFile() { return path.join(userDataDir(), "llm-secrets.json"); }
function llmLoadHfToken() {
  if (llmHfLoaded) return llmHfToken;
  llmHfLoaded = true;
  try { const j = JSON.parse(fs.readFileSync(llmSecretsFile(), "utf8")); llmHfToken = j && j.hfTokenEnc ? (secretStore.open(j.hfTokenEnc) || null) : null; } catch (_) { llmHfToken = null; }
  return llmHfToken;
}
let llmCatalog = null;
function llmGetCatalog() {
  if (llmCatalog || !modelCatalogLib || typeof modelCatalogLib.createCatalog !== "function") return llmCatalog;
  try { llmCatalog = modelCatalogLib.createCatalog({ fetch: (...a) => fetch(...a), hfToken: () => llmLoadHfToken(), timeoutMs: 15000, ollamaBase: process.env.AUTOINJECTOR_OLLAMA_LIBRARY || undefined, hfBase: process.env.AUTOINJECTOR_HF_BASE || undefined }); } catch (_) { llmCatalog = null; }
  return llmCatalog;
}
const llmSetup = llmSetupLib.createLlmSetup({
  ollamaManager,
  llmHardware: () => llmHardwareLib,
  catalog: () => llmGetCatalog(),
  paths: {
    downloadsDir: () => { try { return foldersMod.layout(outputManager.root()).downloads; } catch (_) { return path.join(userDataDir(), "downloads"); } },
    modelsDir: () => outputManager.modelsDir("llm"),
    appInstallDir: () => { const old = path.join(userDataDir(), "ollama"); try { return fs.existsSync(old) ? old : foldersMod.layout(outputManager.root()).ollamaApp; } catch (_) { return old; } },
  },
  otherModelDirs: () => ((contentChoice && contentChoice.others) || []).map((o) => ({ dir: path.join(o.dir, "models", "llm"), label: `An earlier AutoInjector folder (${o.root})` })),
  log: (kind, detail) => logEvent(kind, detail),
  emit: (payload) => broadcast("llm", payload),
  secrets: () => [llmHfToken].filter(Boolean),
  // `alfred` is created further down (installAlfred); these run only at IPC time, after it exists.
  alfred: { getSettings: () => alfred.getSettings(), setSettings: (patch) => alfred.setSettings(patch) },
  butler: {
    get: () => managerConfigSnapshot(),
    set: (cfg) => {
      state.managerConfig = { ...state.managerConfig, provider: cfg.provider || "openai-compatible", endpoint: String(cfg.endpoint || ""), model: String(cfg.model || "") };
      saveStateDebounced();
      logManagerEvent({ category: "config", summary: `Butler's local model set to ${state.managerConfig.model} (🎩 AI setup)`, details: { provider: state.managerConfig.provider, model: state.managerConfig.model } });
      return { ok: true };
    },
  },
});
const LLM_OOPS = "Something went wrong on my side — please try again.";
function llmSafe(fn) { return async (...a) => { try { const r = await fn(...a); return r == null ? { ok: false, error: LLM_OOPS } : r; } catch (e) { try { logEvent("llm-error", { error: String((e && e.message) || e).slice(0, 200) }); } catch (_) {} return { ok: false, error: LLM_OOPS }; } }; }
const llmArg = (a, key) => (a && typeof a === "object" ? a[key] : a);
async function llmRateModels(models, hw) {
  return (Array.isArray(models) ? models : []).map((m) => {
    if (!m || m.fit) return m;
    const out = { ...m };
    try {
      if (Array.isArray(out.variants)) out.variants = out.variants.map((v) => (v && !v.fit ? { ...v, fit: llmSetup.fitFor(v.sizeBytes, hw) } : v));
      out.fit = llmSetup.fitFor(out.sizeBytes, hw);
    } catch (_) {}
    return out;
  });
}
ipcMain.handle("llm:status", llmSafe(async () => ({ ...(await llmSetup.status()), hfConnected: !!llmLoadHfToken(), finder: !!llmGetCatalog(), hardwareRating: !!llmHardwareLib, speeds: llmSpeeds() })));
ipcMain.handle("llm:hardware", llmSafe(async (_e, a) => { const hw = await llmSetup.hardware(!!llmArg(a, "fresh")); return { ok: true, ...hw, line: llmSetup.hwLine(hw) }; }));
ipcMain.handle("llm:check", llmSafe((_e, opts) => llmSetup.check(opts && typeof opts === "object" ? opts : {})));
ipcMain.handle("llm:fix", llmSafe((_e, action) => llmSetup.fix(action)));
ipcMain.handle("llm:setup-all", llmSafe((_e, opts) => llmSetup.setupAll({ uncensored: !!(opts && opts.uncensored) })));
ipcMain.handle("llm:install-ollama", llmSafe(() => llmSetup.installOllama()));
ipcMain.handle("llm:start", llmSafe(() => llmSetup.startOllama()));
ipcMain.handle("llm:stop", llmSafe(() => llmSetup.stopOllama()));
ipcMain.handle("llm:search", llmSafe(async (_e, q, opts) => {
  const cat = llmGetCatalog();
  if (!cat || typeof cat.search !== "function") return { ok: false, models: [], errors: [], error: "The model finder isn't part of this build yet." };
  const query = String(llmArg(q, "query") || "").slice(0, 200);
  const o = { ...((q && typeof q === "object") ? q : {}), ...((opts && typeof opts === "object") ? opts : {}) };
  delete o.query;
  const hw = await llmSetup.hardware();
  const speeds = llmSpeeds();
  const r = await cat.search(query, { ...o, hardware: hw, speeds });
  return r && typeof r === "object" ? { ...r, models: await llmRateModels(r.models, hw), speeds } : { ok: false, models: [], error: "The search didn't work — try again." };
}));
ipcMain.handle("llm:curated", llmSafe(async (_e, opts) => {
  const uncensored = !!(opts && opts.uncensored);
  const hw = await llmSetup.hardware();
  const cat = llmGetCatalog();
  const speeds = llmSpeeds();
  if (cat && typeof cat.curated === "function") {
    const r = await cat.curated(hw, { uncensored, speeds });
    const models = Array.isArray(r) ? r : (r && r.models) || [];
    return { ok: true, models: await llmRateModels(models, hw), hardware: llmSetup.hwLine(hw), speeds };
  }
  const picks = await llmSetup.recommendedPicks(hw, { uncensored });
  const models = picks.map((p) => ({ id: p.pullName, source: "curated", name: p.pullName, title: p.title, description: "", pullName: p.pullName, params: llmSetupLib.paramsFromName(p.pullName), sizeBytes: p.sizeBytes, quant: "Q4", uncensored: p.uncensored, tools: p.tools, vision: false, gated: false, variants: [{ tag: String(p.pullName).split(":")[1] || "latest", pullName: p.pullName, sizeBytes: p.sizeBytes, fit: p.fit }], fit: p.fit }));
  return { ok: true, models, hardware: llmSetup.hwLine(hw), builtIn: true, speeds };
}));
ipcMain.handle("llm:hf-files", llmSafe(async (_e, repo) => {
  const cat = llmGetCatalog();
  if (!cat || typeof cat.hfFiles !== "function") return { ok: false, variants: [], error: "The model finder isn't part of this build yet." };
  const repoId = String(llmArg(repo, "repoId") || llmArg(repo, "repo") || "").trim();
  if (!/^[A-Za-z0-9][\w.-]*\/[\w.-]+$/.test(repoId)) return { ok: false, variants: [], error: "That doesn't look like a Hugging Face model (owner/name)." };
  const hw = await llmSetup.hardware();
  const r = await cat.hfFiles(repoId, { hardware: hw, speeds: llmSpeeds() });
  if (r && Array.isArray(r.variants)) r.variants = r.variants.map((v) => (v && !v.fit ? { ...v, fit: llmSetup.fitFor(v.sizeBytes, hw) } : v));
  return r;
}));
// 🔓 The uncensored finder: live Ollama library + Hugging Face (merged, only uncensored chat models, exact HF
// sizes → the quant that fits), each rated for this PC with a tool-use hint; offline → the last result saved
// on this PC (llm-uncensored-cache.json, small), else the built-in list. `installed` = what Ollama has now.
const llmUncCache = {
  read: () => { try { return JSON.parse(fs.readFileSync(path.join(userDataDir(), "llm-uncensored-cache.json"), "utf8")); } catch (_) { return null; } },
  write: (obj) => { try { fs.writeFileSync(path.join(userDataDir(), "llm-uncensored-cache.json"), JSON.stringify(obj)); } catch (_) {} },
};
async function llmInstalledNames() {
  try { const l = await llmSetup.listModels(); return l && l.ok ? l.models.map((m) => m.name) : []; } catch (_) { return []; }
}
ipcMain.handle("llm:uncensored", llmSafe(async (_e, opts) => {
  const cat = llmGetCatalog();
  if (!cat || typeof cat.findUncensored !== "function") return { ok: false, models: [], errors: [], error: "The uncensored finder isn't part of this build yet." };
  const o = opts && typeof opts === "object" ? opts : {};
  const sources = Array.isArray(o.sources) ? o.sources.filter((x) => x === "ollama" || x === "hf") : undefined;
  const hw = await llmSetup.hardware();
  const speeds = llmSpeeds();
  const [r, installed] = await Promise.all([cat.findUncensored({ sources, hardware: hw, speeds, cache: llmUncCache }), llmInstalledNames()]);
  logEvent("llm-uncensored", { ok: !!(r && r.ok), models: (r && r.models && r.models.length) || 0, live: !!(r && r.live), cached: !!(r && r.fromCache), offline: !!(r && r.offline) });
  return r && typeof r === "object" ? { ...r, models: await llmRateModels(r.models, hw), speeds, installed } : { ok: false, models: [], error: "The search didn't work — try again." };
}));
// 🧪 "What will it write?" — six short fiction probes on a model on THIS PC (Ollama only, never a web AI).
// Results are kept per model in llm-write-tests.json; the log gets the scores only, never the text.
const llmWriteTestLib = llmOptional("./llm-write-test");
const llmWriteTest = llmWriteTestLib ? llmWriteTestLib.createWriteTest({
  fetch: (...a) => fetch(...a),
  getBase: async () => {
    const cur = await llmSetup.currentServer();
    if (cur && cur.ok) return cur.base;
    const st = await llmSetup.startOllama();
    return st && st.ok ? st.base : { ok: false, error: (st && st.error) || "Ollama isn't running — press ▶ Start Ollama first." };
  },
  store: {
    read: () => { try { return JSON.parse(fs.readFileSync(path.join(userDataDir(), "llm-write-tests.json"), "utf8")); } catch (_) { return null; } },
    write: (obj) => { try { fs.writeFileSync(path.join(userDataDir(), "llm-write-tests.json"), JSON.stringify(obj)); } catch (_) {} },
  },
  log: (kind, detail) => logEvent(kind, detail),
  emit: (payload) => broadcast("llm", payload),
}) : null;
ipcMain.handle("llm:write-test", llmSafe(async (_e, a) => {
  if (!llmWriteTest) return { ok: false, error: "The writing test isn't part of this build yet." };
  if (a && typeof a === "object" && a.cancel) return llmWriteTest.cancel();
  const name = String(llmArg(a, "name") || llmArg(a, "model") || "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:\/@+-]{0,200}$/.test(name)) return { ok: false, error: "Pick a model on this PC to test." };
  return llmWriteTest.run(name);
}));
ipcMain.handle("llm:write-tests", llmSafe(async (_e, a) => {
  if (!llmWriteTest) return { ok: true, results: {} };
  const name = llmArg(a, "name");
  if (name) return { ok: true, result: llmWriteTest.cached(String(name)) };
  return { ok: true, results: llmWriteTest.all(), running: llmWriteTest.isRunning() || null };
}));
// llm:pull(pullName, {sizeBytes}) — or one object {pullName|name, sizeBytes}. A size that is rated
// "too big for this PC" is refused (llm-setup.pullModel checks the fit before downloading).
ipcMain.handle("llm:pull", llmSafe((_e, a, o) => {
  const name = llmArg(a, "pullName") || llmArg(a, "name");
  const size = Number((o && typeof o === "object" && o.sizeBytes) || (a && typeof a === "object" && a.sizeBytes)) || null;
  return llmSetup.pullModel(name, { sizeBytes: size });
}));
ipcMain.handle("llm:cancel", llmSafe(() => llmSetup.cancel()));
ipcMain.handle("llm:remove", llmSafe((_e, a) => llmSetup.removeModel(llmArg(a, "name"))));
// ▶ Start Alfred: only what is already downloaded — start Ollama, use + load the model, turn him on (his panel opens).
async function llmStartAlfred(reason) {
  const r = await llmSetup.startAlfred();
  if (r && r.ok) { try { alfred.setEnabled(true); } catch (_) {} }
  logEvent("alfred-start", { reason, ok: !!(r && r.ok), model: r && r.model, code: r && r.code });
  return r;
}
ipcMain.handle("llm:start-alfred", llmSafe(() => llmStartAlfred("button")));
// 🔍 Find what's installed (Ollama, its model folders, running servers' models, loose .gguf files) — and use them, no download.
ipcMain.handle("llm:scan", llmSafe(() => llmSetup.scanInstalled()));
ipcMain.handle("llm:use-store", llmSafe((_e, a) => llmSetup.useStore(llmArg(a, "dir"))));
ipcMain.handle("llm:import-gguf", llmSafe((_e, a) => llmSetup.importGguf(llmArg(a, "file"), a && typeof a === "object" ? a.name : undefined)));
ipcMain.handle("llm:use", llmSafe((_e, a) => llmSetup.useModel(llmArg(a, "name"), { alsoButler: !(a && typeof a === "object" && a.alsoButler === false) })));
ipcMain.handle("llm:hf-token", llmSafe((_e, a) => {
  const clear = !!(a && typeof a === "object" && a.clear) || a === null || a === "";
  const token = clear ? "" : String(llmArg(a, "token") || "").trim();
  if (!clear && !/^hf_[A-Za-z0-9]{10,}$/.test(token)) return { ok: false, connected: !!llmLoadHfToken(), error: "That doesn't look like a Hugging Face token (it starts with hf_). Copy it from huggingface.co → Settings → Access Tokens." };
  llmLoadHfToken();
  llmHfToken = clear ? null : token;
  let persisted = false;
  try {
    const sealed = clear ? null : secretStore.seal(token);
    fs.writeFileSync(llmSecretsFile(), JSON.stringify(sealed ? { hfTokenEnc: sealed } : {}));
    persisted = !!sealed;
  } catch (_) { persisted = false; }
  logEvent("llm-hf-token", { connected: !clear, persisted }); // never the token itself
  broadcast("llm", { type: "hf-token", connected: !clear });
  return { ok: true, connected: !clear, persisted, message: clear ? "Hugging Face disconnected." : persisted ? "✓ Hugging Face connected (the token is stored encrypted on this PC)." : "✓ Hugging Face connected for this session (this PC can't store it encrypted, so it isn't saved)." };
}));
// ============================================================ end B6 llm:* block


// Bring up the app-managed Ollama server pointed at models/llm inside the
// content folder. Only if Ollama is actually installed; never throws, never
// blocks startup. The renderer reads managed-status to prefer this endpoint.
async function startManagedOllama() {
  try {
    // B6: find Ollama in the standard install places / the app's own folder too (not only PATH),
    // so one installed by the 🎩 setup button (or after the app started) is used without a restart.
    try { await llmSetup.findOllama(); } catch (_) {}
    const det = await ollamaManager.detect();
    if (!det || !det.available) { logEvent("ollama-managed-skip", { reason: "Ollama isn't installed (optional) — the app's own Ollama server was not started", severity: "info" }); return; }
    let modelsDir; try { modelsDir = outputManager.modelsDir("llm"); } catch (_) { return; }
    // Models you already downloaded with Ollama's own app live in its usual folder: when "stuff and thing" has none,
    // use that folder instead of starting empty (so nothing ever has to be downloaded twice).
    try { const def = ollamaManager.defaultStoreDir(); if (!llmSetup.storeHasModels(modelsDir) && llmSetup.storeHasModels(def)) modelsDir = def; } catch (_) {}
    const host = process.env.AUTOINJECTOR_OLLAMA_HOST || ollamaManager.DEFAULT_MANAGED_HOST;
    const r = ollamaManager.startManaged({ modelsDir, host, onLog: (line) => { if (line) broadcast("ollama-progress", { model: "(server)", line }); } });
    if (!r.ok) { logEvent("ollama-managed-error", { error: r.error }); return; }
    const ready = await ollamaManager.waitReady(host, 20000);
    logEvent("ollama-managed", { host, modelsDir, ready: ready.ok });
    broadcast("ollama-progress", { model: "(server)", line: ready.ok ? `✓ app Ollama ready at http://${host} → ${modelsDir}` : `⚠ app Ollama started but not answering yet at http://${host}`, done: true, ok: ready.ok });
  } catch (e) { logEvent("ollama-managed-error", { error: String(e) }); }
}

ipcMain.handle("external:open", (_evt, url) => {
  try { if (shell && typeof url === "string" && /^https?:\/\//.test(url)) shell.openExternal(url); return { ok: true }; }
  catch (e) { return { ok: false, error: String(e) }; }
});

// --- Butler self-install (setup-manager) IPC -------------------------------
// The one-button path so the user (or the butler) doesn't hand-install anything.
ipcMain.handle("setup:list", () => { try { return { ok: true, targets: setupManager.list(), status: state.setupStatus }; } catch (e) { return { ok: false, error: String(e) }; } });
ipcMain.handle("setup:detect", async () => {
  try { const all = await setupManager.detectAll(); for (const [id, v] of Object.entries(all)) state.setupStatus[id] = v && v.installed; return { ok: true, status: state.setupStatus, detail: all }; }
  catch (e) { return { ok: false, error: String(e) }; }
});
ipcMain.handle("setup:install", async (_evt, { target, model } = {}) => {
  try {
    if (!setupManager.has(target)) return { ok: false, error: "UNKNOWN_TARGET" };
    logEvent("setup-install-start", { target, model: model || null });
    const r = await setupManager.install(target, { model, onProgress: (line) => broadcast("setup-progress", { target, line }) });
    if (r && r.ok) { try { await autoWireAfterSetup(target); } catch (e) { logEvent("setup-autowire-error", { target, error: String(e) }); } }
    refreshSetupStatus();
    broadcast("setup-progress", { target, line: r && r.ok ? `✓ ${r.message || "done"}` : `⚠ ${r && r.error}`, done: true, ok: !!(r && r.ok) });
    logEvent(r && r.ok ? "setup-install-ok" : "setup-install-failed", { target, result: r });
    return r;
  } catch (e) { return { ok: false, error: String(e) }; }
});
ipcMain.handle("setup:auto", async (_evt, opts = {}) => {
  try {
    logEvent("setup-auto-start", {});
    const r = await setupManager.auto({
      model: opts.model,
      order: Array.isArray(opts.order) ? opts.order : undefined,
      onProgress: (target, line) => broadcast("setup-progress", { target, line }),
      onStep: (s) => { broadcast("setup-progress", { target: s.target, line: s.phase === "start" ? `▶ ${s.target}…` : (s.ok ? `✓ ${s.target}` : `⚠ ${s.target}: ${s.error}`), step: true, phase: s.phase, ok: s.ok }); if (s.phase === "done" && s.ok) { autoWireAfterSetup(s.target).catch(() => {}); } },
    });
    refreshSetupStatus();
    broadcast("setup-progress", { line: `Auto-setup finished: ${r.installed}/${r.total} installed`, done: true, ok: r.ok, auto: true });
    logEvent("setup-auto-done", { installed: r.installed, total: r.total });
    return r;
  } catch (e) { return { ok: false, error: String(e) }; }
});
ipcMain.handle("wizard:open", (_evt, { tab } = {}) => { openWizardWindow(tab); return { ok: true }; });
// The wizard's Images / Video notes: close the wizard and show that tab in the main window
// (controls.js clicks its tab button — the same path as Alfred's ui.show_tab).
const APP_TABS = new Set(["main", "akowe", "images", "video"]);
ipcMain.handle("wizard:open-app-tab", (_evt, { tab } = {}) => {
  if (!APP_TABS.has(tab)) return { ok: false, error: "BAD_TAB", message: `“${tab}” is not a tab of the main window. Use images, video, akowe or main.` };
  closeWizardWindow();
  try { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } } catch (_) {}
  broadcast("app-tab-show", { tab });
  return { ok: true, tab };
});
ipcMain.handle("wizard-window:close", () => { closeWizardWindow(); return { ok: true }; });
// Consolidated AI feed window: open/close + backfill recent AI messages so the
// window shows history, not a blank, when reopened.
ipcMain.handle("feed:open", () => { openFeedWindow(); return { ok: true }; });
ipcMain.handle("feed-window:close", () => { closeFeedWindow(); return { ok: true }; });
ipcMain.handle("feed:history", () => {
  try {
    return state.transcript
      .filter((t) => t && SITES[t.site]) // only the three AI panes (skip system/verdict rows)
      .slice(-120)
      .map((t) => ({ id: t.id, site: t.site, label: t.label, text: t.text, ts: t.ts }));
  } catch (_) { return []; }
});
// Local-AI catalog for the wizard: detect Ollama and list recommended models,
// plus a guided installer link. (The bare-bones core carries no hardware scan or
// in-app model downloader — install models via Ollama directly.)
ipcMain.handle("wizard:catalog", async () => {
  try {
    let ollama = { available: false };
    try { ollama = await ollamaManager.detect(); } catch (_) {}
    return {
      ok: true,
      ollama,
      models: ollamaManager.recommended(null).map((name) => ({ kind: "ollama-model", model: name, category: "Local AI" })),
      installers: {
        ollama: { name: "Ollama", url: "https://ollama.com/download", note: "Runs local AI models — powers the System AI / butler. Install it, then reopen this wizard." },
        interpreter: { name: "Open Interpreter", url: "https://github.com/OpenInterpreter/open-interpreter#installation", note: "Lets the butler run code & control the computer (RUN_CODE). Install with: pip install open-interpreter" },
        voice: { name: "Voice (piper + whisper)", url: "https://github.com/OHF-Voice/piper1-gpl", note: "Offline speak & listen for the butler. Install with: pip install piper-tts faster-whisper sounddevice — then put a piper voice .onnx in models/voice/." },
        stabilityMatrix: { name: "Stability Matrix (easy image installer) ⭐", url: "https://github.com/LykosAI/StabilityMatrix", note: "One-click installer + manager for Stable Diffusion (A1111/ComfyUI/Fooocus) with a built-in model downloader. Recommended: install it, launch A1111/Comfy from it with the API on, point its shared Models folder at AutoInjector's models/ (or copy models into models/image), then set the app's Image endpoint." },
        stableDiffusion: { name: "Stable Diffusion (Automatic1111, manual)", url: "https://github.com/AUTOMATIC1111/stable-diffusion-webui#installation-and-running", note: "Manual alternative to Stability Matrix. Run it with --api, then set its URL in the Images tab." },
        comfyui: { name: "ComfyUI (alt. image backend)", url: "https://github.com/comfyanonymous/ComfyUI#installing", note: "A more powerful node-based image backend. Stability Matrix can install this for you." },
        video: { name: "🎬 Video (Wan on ComfyUI, installs inside AutoInjector)", inApp: true, tab: "video", models: Object.values(videoInstallerMod.MODELS).map((m) => ({ id: m.id, label: m.label, bytes: videoInstallerMod.modelBytes(m), vramGB: m.vramGB, modes: m.modes })), note: "Text→video and picture→video with Wan 2.2 5B (about 12 GB graphics memory) or Wan 2.1 1.3B (about 8 GB), on the same ComfyUI as 🎨 Images. Open the 🎬 Video tab → Setup: one click installs ComfyUI and the model. Already have FramePack (Stability Matrix)? It is used as it is — nothing to download." },
      },
    };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// Native top menu bar (File / View / Tools / Help). Guarded so the test
// harness (which has no Menu) is unaffected.
function buildAppMenu() {
  if (!Menu || !Menu.buildFromTemplate) return;
  try {
    const isMac = process.platform === "darwin";
    const template = [
      ...(isMac ? [{ role: "appMenu" }] : []),
      // File > Quit goes through the same question as closing the window ("a download is still coming in — keep it
      // running?"); the plain role "quit" used to quit at once and throw unfinished downloads (and book runs) away.
      { label: "File", submenu: [
        { label: "⬇ Open the AIs' downloads folder", click: () => { try { const d = outputManager.dir("aiwork"); if (shell && d) shell.openPath(d); } catch (_) {} } },
        { type: "separator" },
        isMac ? { role: "close" } : { label: "Quit", click: () => requestQuit("menu") }
      ] },
      { label: "View", submenu: [
        { role: "reload" }, { role: "forceReload" }, { type: "separator" },
        { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" },
        { role: "togglefullscreen" }, { role: "toggleDevTools" },
      ] },
      { label: "Tools", submenu: [
        { label: "Setup Wizard", click: () => openWizardWindow() },
        { type: "separator" },
        { label: "Relay Trace report (where every message went)", click: () => { try { saveRelayTraceReport(); } catch (e) { logEvent("relay-trace-error", { error: String(e) }); } } },
        { label: "Reset Relay Trace", click: () => { relayTrace.reset(); logEvent("relay-trace-reset", {}); } },
        { label: "Run relay check (Bucket Brigade, ~23 messages)…", click: () => { confirmAndRunBrigade(); } },
        { label: "Stop relay check", click: () => { bbState.stop = true; logEvent("brigade-stop-requested", {}); } },
        { type: "separator" },
        { label: "Open Content Folder (\"stuff and thing\")", click: () => { try { const r = outputManager.root(); if (shell && r) shell.openPath(r); } catch (_) {} } },
      ] },
      { label: "Help", submenu: [
        // ✅ EASE: Setup checklist · Something's wrong? · 📖 User guide (docs/USER_GUIDE.md in an app window) · Replay tours
        ...(() => { try { return easeApi.helpMenuItems((what) => { try { showMainWindow(); } catch (_) {} broadcast("ease-show", { what }); }); } catch (_) { return []; } })(),
        { type: "separator" },
        { label: "About AutoInjector", click: () => { const a = aboutInfo(); if (dialog && dialog.showMessageBox) dialog.showMessageBox({ type: "info", title: "AutoInjector", message: `${a.name} ${a.version}`.trim(), detail: `${a.build}\nElectron ${a.electron} · Node ${a.node}\n\nRuns ChatGPT, Claude and Gemini together. See the User Guide (Help menu).` }); } },
      ] },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  } catch (e) { logEvent("menu-error", { error: String(e) }); }
}

// --- Compose / forward / regenerate IPC ------------------------------------

ipcMain.handle("send:compose", async (_evt, { text, targets }) => {
  const list = Array.isArray(targets) ? targets.filter((t) => SITES[t]) : [];
  if (!text || !list.length) return { ok: false, error: "NEED_TEXT_AND_TARGET" };
  try { dbService.recordUserMessage(text, list); } catch (_) {}
  state.relayEnabled = true; // a fresh user send re-engages the conversation after a Stop
  resetAutoHops("compose");
  logEvent("compose", { targets: list, chars: text.length });
  const results = {};
  // Teach the envelope per target so the reply comes back with its [FROM:] tag
  // and is actually captured on the baseline path (the book workflow teaches its
  // own and is left untouched).
  for (const t of list) results[t] = await sendTextTo(t, withEnvelope(text, t), null);
  return { ok: true, results };
});

ipcMain.handle("send:forward", async (_evt, { source, targets }) => {
  const cap = state.captured[source];
  if (!cap) return { ok: false, error: "NOTHING_CAPTURED_YET" };
  const list = Array.isArray(targets) ? targets.filter((t) => SITES[t] && t !== source) : [];
  if (!list.length) return { ok: false, error: "NO_TARGETS" };
  // state.captured stores RAW text (for dedup); strip the [TO:]/[FROM:] envelope
  // before forwarding so the target doesn't receive routing markers.
  const clean = stripEnvelope(cap.text);
  resetAutoHops("forward");
  const results = {};
  for (const t of list) results[t] = await sendTextTo(t, clean, source);
  return { ok: true, results };
});

ipcMain.handle("send:regenerate", async (_evt, site) => {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  const text = state.lastSentTo[site];
  if (!text) return { ok: false, error: "NOTHING_SENT_YET" };
  // Routed through sendTextTo() with { raw: true } -- `text` is already the
  // exact, fully-framed string that was actually sent last time (that's
  // what state.lastSentTo stores), so raw mode sends it verbatim instead of
  // re-wrapping it in another layer of role-clause/label framing. Going
  // through sendTextTo() (rather than calling the send script directly, as
  // this handler used to) means Regenerate now gets the same per-target
  // send queue, 3-attempt retry, and delivery-ledger entry every other send
  // path already gets -- previously a regenerate click could race a
  // concurrent mesh-forward into the same pane (the exact typing-collision
  // bug the send queue exists to prevent) and never showed up in the ledger
  // at all.
  resetAutoHops("regenerate");
  const res = await sendTextTo(site, text, null, { raw: true });
  if (res && res.ok) logEvent("regenerate", { site });
  return res;
});

ipcMain.handle("prompts:save", (_evt, { id, name, text }) => {
  const cleanText = {};
  for (const site of SITE_IDS) cleanText[site] = String((text && text[site]) || "").slice(0, 8000);
  const cleanName = String(name || "Untitled").slice(0, 120);
  const existing = id != null ? state.prompts.find((p) => p.id === id) : null;
  if (existing) {
    existing.name = cleanName;
    existing.text = cleanText;
  } else {
    state.prompts.push({ id: state.nextPromptId++, name: cleanName, text: cleanText });
  }
  logEvent("prompt-saved", { name: cleanName });
  saveStateDebounced();
  broadcast("prompts-changed", state.prompts);
  return { ok: true, prompts: state.prompts };
});

ipcMain.handle("prompts:delete", (_evt, id) => {
  state.prompts = state.prompts.filter((p) => p.id !== id);
  logEvent("prompt-deleted", { id });
  saveStateDebounced();
  broadcast("prompts-changed", state.prompts);
  return { ok: true, prompts: state.prompts };
});

// Opens (or re-targets, if already open) the standalone Prompt Library
// editor window — a separate BaseWindow, not a panel inline in the
// Automation window, so editing a prompt doesn't crowd out the AI panes.
ipcMain.handle("prompts:open-editor", (_evt, id) => {
  openPromptEditorWindow(id != null ? id : null);
  return { ok: true };
});

ipcMain.handle("prompt-editor:close", () => {
  closePromptEditorWindow();
  return { ok: true };
});

// Sends whatever's currently in each site's field — independent of whether
// it's been Saved to the library yet, so a one-off custom prompt per AI
// doesn't need to be saved first just to be sent. An empty/blank field for a
// site means "don't send to it," not "send an empty message."
ipcMain.handle("prompts:send", async (_evt, { text }) => {
  const targets = SITE_IDS.filter((s) => text && String(text[s] || "").trim());
  if (!targets.length) return { ok: false, error: "NEED_TEXT" };
  logEvent("prompt-send", { targets });
  resetAutoHops("prompt-send");
  const results = {};
  for (const s of targets) results[s] = await sendTextTo(s, String(text[s]).trim(), null);
  return { ok: true, results };
});

ipcMain.handle("routing:set", (_evt, { source, target, enabled }) => {
  if (!SITES[source] || !SITES[target] || source === target) return { ok: false, error: "BAD_ROUTE" };
  if (enabled) state.routing[source].add(target); else state.routing[source].delete(target);
  logEvent("routing-changed", { source, target, enabled });
  return { ok: true, routing: routingSnapshot() };
});

ipcMain.handle("routing:pause-all", () => {
  for (const site of SITE_IDS) state.routing[site].clear();
  state.meshActive = false;
  logEvent("paused", {});
  return { ok: true, global: globalSnapshot() };
});

ipcMain.handle("routing:stop-all", () => {
  for (const site of SITE_IDS) { state.routing[site].clear(); state.enabled[site] = false; }
  state.meshActive = false;
  if (state.hr.active) { state.hr.active = false; logEvent("houserule-stop", { mode: state.hr.mode }); broadcastHouseRule(); }
  logEvent("stopped", {});
  syncPaneBounds();
  return { ok: true, global: globalSnapshot() };
});

// The big "make them stop talking to each other" button: halts EVERY relay path
// at once — mesh/Auto routing, any House Rule run, any Prompt Sequence, and any
// Butler task — without unchecking your participants. Nothing new gets relayed
// after this (in-flight sends already dispatched will just complete).
async function silenceAllRelay() {
  for (const site of SITE_IDS) state.routing[site].clear();
  state.meshActive = false;
  state.relayEnabled = false; // halt the always-on baseline [TO:] tag relay too, not just mesh
  if (state.hr.active) { state.hr.active = false; logEvent("houserule-stop", { mode: state.hr.mode }); broadcastHouseRule(); }
  if (state.sequence.active) { state.sequence.active = false; logEvent("sequence-stop", {}); broadcastSequenceState("stopped"); }
  try { await stopManagedTask(); } catch (_) {}
  try { cancelPendingTerminalRequests("relay-silenced"); } catch (_) {}
  resetAutoHops("silenced");
  if (bbState.running) bbState.stop = true; // Stop AIs Talking also ends a relay check
  logEvent("relay-silenced", {});
  syncPaneBounds();
  return { ok: true, global: globalSnapshot() };
}
ipcMain.handle("relay:silence", async () => silenceAllRelay());
// TR-08: run the read-only page check now (all panes, or { site }).
ipcMain.handle("health:check", async (_evt, { site } = {}) => {
  const list = site && SITES[site] ? [site] : SITE_IDS;
  const results = {};
  for (const s of list) results[s] = await probePane(s);
  return { ok: true, results, health: paneHealth.snapshot() };
});
// TR-07: current health of every pane (the lights also update live via "pane-health").
ipcMain.handle("health:get", () => ({ ok: true, health: paneHealth.snapshot() }));
// TR-06: read or change the AI-to-AI hop limit ({ max } to change it).
ipcMain.handle("relay:hop-limit", (_evt, { max } = {}) => {
  if (max != null) { autoHops.setMax(max); logEvent("hop-limit-changed", { max: autoHops.status().max }); }
  return { ok: true, ...autoHops.status() };
});

ipcMain.handle("routing:auto-all", () => {
  const active = SITE_IDS.filter((s) => state.enabled[s]);
  for (const s of SITE_IDS) {
    state.routing[s] = state.enabled[s] ? new Set(active.filter((t) => t !== s)) : new Set();
  }
  state.meshActive = active.length >= 2;
  state.relayEnabled = true; // turning Auto on re-enables automatic forwarding
  resetAutoHops("auto-on");
  logEvent("auto-mesh-enabled", { participants: active });
  return { ok: true, global: globalSnapshot() };
});

ipcMain.handle("participants:set", (_evt, { site, enabled }) => {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  state.enabled[site] = !!enabled;
  if (!enabled) {
    state.routing[site].clear();
    for (const s of SITE_IDS) state.routing[s].delete(site); // also drop it as a target everywhere else
  }
  logEvent("participant-changed", { site, enabled: !!enabled });
  syncPaneBounds();
  return { ok: true, global: globalSnapshot() };
});

ipcMain.handle("roles:set", (_evt, { site, role }) => {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  state.customRole[site] = String(role || "").slice(0, 200);
  logEvent("role-changed", { site, role: state.customRole[site] || "(cleared)" });
  saveStateDebounced();
  return { ok: true, global: globalSnapshot() };
});

// The Council/roundtable start+stop, extracted so both the IPC handler (the UI)
// and the local service bridge can drive an identical run — one code path, no
// divergence between the two callers.
async function startCouncil({ mode, topic, rounds }) {
  if (!HOUSE_RULES.includes(mode)) return { ok: false, error: "BAD_MODE" };
  if (state.hr.active || state.hr.pausedRouting) return { ok: false, error: "ALREADY_RUNNING" };
  if (!topic || !String(topic).trim()) return { ok: false, error: "NEEDS_TOPIC" };

  const checked = SITE_IDS.filter((s) => state.enabled[s]);
  if (NEEDS_EXACTLY_THREE.has(mode) && checked.length !== 3) return { ok: false, error: "NEEDS_EXACTLY_THREE" };
  if (!NEEDS_EXACTLY_THREE.has(mode) && checked.length < 2) return { ok: false, error: "NEEDS_AT_LEAST_TWO" };
  if (mode === "chargeback" && (!rounds || Number(rounds) < 1)) return { ok: false, error: "NEEDS_ROUNDS" };

  resetHouseRule(mode, topic, rounds);
  state.hr.active = true;
  state.relayEnabled = true; // starting a run re-enables forwarding after any prior Stop
  for (const s of SITE_IDS) state.routing[s].clear();
  state.meshActive = false;
  logEvent("houserule-start", { mode, participants: checked, rounds: state.hr.rounds });

  try {
    if (mode === "free-for-all") await startFreeForAll(checked);
    else if (mode === "brainstorm") await startBrainstorm(checked);
    else if (mode === "debate") await startDebate(checked);
    else if (mode === "devil-angel") await startDevilAngel(checked);
    else if (mode === "chargeback") await startChargeback(checked);
    else if (mode === "who-wants-to-speak") await startWhoWants(checked);
    else if (mode === "rotation") await startRotation();
    else if (mode === "blind-round") await startBlindRound(checked);
  } catch (e) {
    state.hr.active = false;
    logEvent("houserule-start-error", { mode, error: String(e) });
    return { ok: false, error: String(e) };
  }
  broadcastHouseRule();
  saveStateDebounced();
  return { ok: true, houseRule: houseRuleSnapshot() };
}
ipcMain.handle("houserule:start", (_evt, args) => startCouncil(args || {}));

function stopCouncil() {
  state.hr.active = false;
  // Free-for-All/Brainstorm ride on the generic routing mesh, which the poll
  // loop forwards on regardless of hr.active — clear it here too, or "Stop"
  // wouldn't actually stop those two.
  for (const s of SITE_IDS) state.routing[s].clear();
  state.meshActive = false;
  state.hr.pausedRouting = null;
  state.hr.pauseReason = null;
  logEvent("houserule-stop", { mode: state.hr.mode });
  broadcastHouseRule();
  saveStateDebounced();
  return { ok: true, houseRule: houseRuleSnapshot(), global: globalSnapshot() };
}
ipcMain.handle("houserule:stop", () => stopCouncil());

ipcMain.handle("houserule:pause", () => {
  if (!state.hr.mode) return { ok: false, error: "NOT_RUNNING" };
  state.hr.active = false;
  state.hr.pauseReason = null; // manual pause — distinct from an automatic rate-limit pause
  state.hr.pausedRouting = routingSnapshot();
  for (const s of SITE_IDS) state.routing[s].clear();
  state.meshActive = false;
  logEvent("houserule-paused", { mode: state.hr.mode });
  broadcastHouseRule();
  saveStateDebounced();
  return { ok: true, houseRule: houseRuleSnapshot(), global: globalSnapshot() };
});

ipcMain.handle("houserule:resume", () => {
  if (!state.hr.mode) return { ok: false, error: "NOTHING_TO_RESUME" };
  state.hr.active = true;
  state.hr.pauseReason = null;
  if (state.hr.pausedRouting) {
    let any = false;
    for (const s of SITE_IDS) {
      const targets = state.hr.pausedRouting[s] || [];
      state.routing[s] = new Set(targets);
      if (targets.length) any = true;
    }
    state.meshActive = any;
    state.hr.pausedRouting = null;
  }
  logEvent("houserule-resumed", { mode: state.hr.mode });
  broadcastHouseRule();
  saveStateDebounced();
  return { ok: true, houseRule: houseRuleSnapshot(), global: globalSnapshot() };
});

ipcMain.handle("houserule:wrap-up-brainstorm", async () => {
  if (!state.hr.active || state.hr.mode !== "brainstorm") return { ok: false, error: "NOT_BRAINSTORMING" };
  await wrapUpBrainstorm();
  return { ok: true };
});

// UI activity: the renderer reports every meaningful thing the USER does (button
// clicks, panel open/close, field changes) so the one Activity Log captures the
// full story — frontend actions alongside the backend events already logged. The
// payload is sanitized (short strings only) so a chatty renderer can't bloat the log.
ipcMain.handle("ui:log", (_evt, payload = {}) => {
  const action = String(payload.action || "event").slice(0, 40).replace(/[^a-z0-9_-]/gi, "");
  const detail = {};
  if (payload.id != null) detail.id = String(payload.id).slice(0, 60);
  if (payload.msg != null) detail.msg = String(payload.msg).slice(0, 160);
  logEvent(`ui-${action || "event"}`, detail);
  return { ok: true };
});

// Models & assets home folder: one findable place for all model files. Reports
// where it is + what's in it + whether Ollama is pointed at it; opens it in the
// OS file manager.
ipcMain.handle("models:info", () => {
  let inv = { root: null, categories: {} };
  try { inv = outputManager.modelsInventory(); } catch (_) {}
  let contentRoot = null;
  try { contentRoot = outputManager.root(); } catch (_) {}
  const ollamaModels = process.env.OLLAMA_MODELS || null;
  let ollamaHere = false;
  try { ollamaHere = !!(inv.root && ollamaModels && require("path").resolve(ollamaModels) === require("path").resolve(outputManager.modelsDir("llm"))); } catch (_) {}
  return { ok: true, ...inv, contentRoot, ollamaModels, ollamaHere };
});
ipcMain.handle("models:open", (_evt, { category } = {}) => {
  try {
    // No category → open the ONE findable folder ("stuff and thing") that holds
    // everything; a category → jump straight into that download subfolder.
    const target = category ? outputManager.modelsDir(category) : outputManager.root();
    if (shell && target) shell.openPath(target);
    return { ok: true, path: target };
  } catch (e) { return { ok: false, error: String(e) }; }
});

ipcMain.handle("state:get", () => ({
  ok: true,
  global: globalSnapshot(),
  houseRule: houseRuleSnapshot(),
  // Expose the ENVELOPE-STRIPPED text to renderers (state.captured keeps RAW
  // text internally for dedup) so a restored per-pane preview matches the live
  // capture broadcast — no [TO:]/[FROM:] tags leak into the UI after a reload.
  captured: Object.fromEntries(SITE_IDS.map((s) => [s, state.captured[s] ? { ...state.captured[s], text: stripEnvelope(state.captured[s].text) } : null])),
  transcript: state.transcript,
  log: state.log.length > MAX_LOG_UI ? state.log.slice(-MAX_LOG_UI) : state.log, // the newest MAX_LOG_UI only (a renderer gets a copy either way)
  ledger: state.ledger,
  logins: sanitizedLoginsAllSites(),
  prompts: state.prompts,
  sequence: { active: state.sequence.active, index: state.sequence.index, total: state.sequence.steps.length },
  manager: managerSnapshot(),
  managerConfig: managerConfigSnapshot(),
  managerLog: state.managerLog,
  retireNotices: retireNotices.slice() // 2026-11-09: "X's page changed; … ↩ Put it back" (this run)
}));

ipcMain.handle("transcript:clear", () => { state.transcript = []; saveStateDebounced(); return { ok: true }; });

// "Extract All" (P16: now scoped). Writes the AI conversation, the Relay Trace
// and the activity/error log into one text file in the program's own logs folder
// (<AutoInjector app folder>/stuff and thing/logs), pulled from in-memory state so
// a long/streaming transcript is captured in full. What goes in is chosen in the
// Extract dialog (log-extract.js): "This Akọwe book only" (the safe default
// when a book is known), a time range, or Everything (warned). Every scope is
// redacted: known keys/tokens/pairing codes, API-key shapes, and private paths.
let bookTracker = null;
function getBookTracker() {
  if (!bookTracker) {
    akoweLegacy.adoptFile(userDataDir(), akoweLegacy.OLD_EXTRACT_BOOKS_FILE, "akowe-extract-books.json"); // the book list saved before the rename
    bookTracker = logExtract.createBookTracker({ file: path.join(userDataDir(), "akowe-extract-books.json") });
  }
  return bookTracker;
}
// Bridge activity -> the book tracker: a request belongs to the project Akọwe
// last reported (POST /v1/status) when it started. Ids and times only.
function bookTrackerNote(ev, bridge) {
  if (!ev || ev.selftest) return;
  const tr = getBookTracker();
  let st = null;
  try { st = bridge && typeof bridge.akoweStatus === "function" ? bridge.akoweStatus() : null; } catch (_) {}
  if (st && st.project && st.project.id) tr.noteStatus(st.project, st.receivedAt);
  if (ev.kind === "request" && ev.request_id) tr.noteRequest(ev.request_id, ev.site, ev.at);
  else if (ev.request_id) tr.noteActivity(ev.request_id, ev.at);
}
// Pairing codes made this session (in memory only) — an Extract must never contain one.
const recentPairingCodes = [];
function rememberPairingCode(code) { if (code) { recentPairingCodes.push(String(code)); if (recentPairingCodes.length > 20) recentPairingCodes.shift(); } }
// Every secret the app knows: the Akọwe connection key, the service-bridge
// token, pairing codes, and any key/token/secret/password string in the settings.
function knownSecrets() {
  const out = [];
  try { const t = akoweBridgeMod.readToken(userDataDir()); if (t) out.push(t); } catch (_) {}
  try { const t = akoweServer && akoweServer.token(); if (t) out.push(t); } catch (_) {} // Akọwe's own access token (start link)
  try { const f = path.join(userDataDir(), "autoinjector-bridge-token.txt"); if (fs.existsSync(f)) out.push(fs.readFileSync(f, "utf8").trim()); } catch (_) {}
  out.push(...recentPairingCodes);
  const skip = new Set(["transcript", "log", "ledger", "managerLog", "captured", "prompts"]);
  const walk = (v, key, depth) => {
    if (depth > 4 || v == null) return;
    if (typeof v === "string") { if (key && /key|token|secret|password|passwd/i.test(key) && v.trim().length >= 6) out.push(v.trim()); return; }
    if (typeof v !== "object") return;
    for (const [k, x] of Object.entries(v)) { if (depth === 0 && skip.has(k)) continue; walk(x, k, depth + 1); }
  };
  try { walk(state, null, 0); } catch (_) {}
  for (const k of Object.keys(process.env)) if (/^AUTOINJECTOR_.*(KEY|TOKEN|SECRET)/i.test(k) && process.env[k]) out.push(process.env[k]);
  return out;
}
// The voice provider's messages show paths the same way (a damaged voice file's
// onnxruntime error carries the full path to it).
try { voiceProvider.setRedactionProvider(() => extractRedaction()); } catch (_) {}
function extractRedaction() {
  const appDirs = [];
  try { appDirs.push(contentBaseFolder()); } catch (_) {}
  try { if (outputManager.root()) appDirs.push(outputManager.root()); } catch (_) {}
  try { appDirs.push(userDataDir()); } catch (_) {}
  appDirs.push(__dirname);
  let home = ""; try { home = require("os").homedir(); } catch (_) {}
  return { secrets: knownSecrets(), home, appDirs };
}
function akoweConnectedNow() {
  try { return !!akoweConnection(akoweStatusSnapshotBase()).connected; } catch (_) { return false; }
}
// What the dialog needs: the known books, the safe default and the totals.
function extractOptions() {
  const tr = getBookTracker();
  const books = tr.books().filter((b) => b.requests > 0);
  const connected = akoweConnectedNow();
  const def = logExtract.defaultScope({ connected, books, now: Date.now() });
  return {
    ok: true, connected, books, current: tr.current(),
    default: Object.assign({ include: { conversation: false, activity: true, relay: true } }, def), // 🔒 the AI conversation is private: off unless ticked
    totals: { messages: state.transcript.length, events: state.log.length,
      oldestMessageAt: state.transcript.length ? state.transcript[0].ts : null }
  };
}
// opts: { scope, bookId, preset, from, to, include } — missing scope = the safe default.
// The activity list (state.log) starts empty at every app start, so "Last 24 hours" after a restart held only the
// minutes since then (the user's 2026-11-02 log: 26 events, all from the last 12 s). A time-range or book extract
// also reads the older events from the on-disk debug log (same entries, written by appendDebugLog), older than the
// first in-memory one so nothing is counted twice. Best-effort: a missing or damaged file just adds nothing.
const EXTRACT_DISK_MAX_BYTES = 48 * 1024 * 1024;
function logForExtract() {
  const firstTs = state.log.length ? state.log[0].ts : Infinity;
  let older = [];
  let budget = EXTRACT_DISK_MAX_BYTES;
  for (const f of debugLogFiles().reverse()) { // newest first, so the budget keeps the most recent part of a run
    try {
      const st = fs.statSync(f);
      if (!(st.size > 0) || st.size > budget) continue;
      budget -= st.size;
      for (const line of fs.readFileSync(f, "utf8").split("\n")) {
        if (!line) continue;
        let e = null; try { e = JSON.parse(line); } catch (_) { continue; }
        if (e && typeof e.ts === "number" && e.ts < firstTs && typeof e.kind === "string") older.push(e);
      }
    } catch (_) { /* a missing or damaged file adds nothing */ }
  }
  if (!older.length) return state.log;
  older.sort((a, b) => a.ts - b.ts);
  return older.concat(state.log);
}
function buildExtract(opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  let scope = o.scope;
  let bookId = o.bookId;
  let preset = o.preset;
  if (!["book", "time", "everything"].includes(scope)) {
    const def = extractOptions().default;
    scope = def.scope; bookId = def.bookId; preset = def.preset;
  }
  const tr = getBookTracker();
  let book = null;
  if (scope === "book") {
    if (!bookId) { const cur = tr.books().find((b) => b.requests > 0); bookId = cur ? cur.id : null; }
    book = bookId ? tr.book(String(bookId)) : null;
    if (!book) return { ok: false, error: "NO_BOOK" };
  }
  const include = Object.assign({ conversation: false, activity: true, relay: true }, o.include || {}); // 🔒 conversation only when asked
  for (const k of Object.keys(include)) include[k] = k === "conversation" ? include[k] === true : include[k] !== false;
  const r = logExtract.buildExtract({
    scope, preset, from: o.from, to: o.to, book, include,
    transcript: state.transcript, log: scope === "everything" ? state.log : logForExtract(),
    relayReport: (f) => { const rep = relayTrace.report(f); return { text: relayTraceLib.formatReport(rep, { label: siteLabel }), messages: rep.messages }; },
    siteLabel, buildLine: buildLine(), now: Date.now(), redaction: extractRedaction(),
    // 🩺 the latest pictures & video self-test, in short (so one 📋 Extract carries its answers too)
    appendix: (() => { try { const x = mediaSelfTestAppendix(); return x ? [x] : []; } catch (_) { return []; } })(),
  });
  return Object.assign({ ok: true }, r);
}
// The old unscoped text, for the "Download all logs" troubleshooting bundle (still redacted).
function buildExtractText() { const r = buildExtract({ scope: "everything" }); return r.ok ? r.text : ""; }
ipcMain.handle("logs:extract-options", () => {
  try { return extractOptions(); } catch (e) { return { ok: false, error: String(e) }; }
});
ipcMain.handle("logs:extract-preview", (_evt, opts) => {
  try {
    const r = buildExtract(opts);
    if (!r.ok) return r;
    const out = { ok: true, scope: r.scope, counts: r.counts, redactions: r.redactions, fileName: r.fileName, preview: r.preview, header: r.header, from: r.from, to: r.to, book: r.book, oldestAt: r.oldestAt };
    if (r.scope === "everything") out.everything = logExtract.everythingSummary({ transcript: state.transcript, log: state.log });
    return out;
  } catch (e) { return { ok: false, error: String(e) }; }
});
// TR-13: the Relay Trace on its own — { report, text }, or { save:true } to
// write it to the logs folder and open it; { reset:true } starts a fresh trace.
function saveRelayTraceReport() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
  const text = relayTraceLib.formatReport(relayTrace.report(), { label: siteLabel });
  const file = outputManager.saveBuffer(outputManager.logsDir(), `relay-trace-${stamp}.txt`, text);
  logEvent("relay-trace-saved", { file });
  try { if (shell && shell.openPath) shell.openPath(file); } catch (_) {}
  return file;
}
ipcMain.handle("trace:report", (_evt, { save, reset } = {}) => {
  try {
    if (reset) { relayTrace.reset(); logEvent("relay-trace-reset", {}); return { ok: true, reset: true }; }
    const report = relayTrace.report();
    const text = relayTraceLib.formatReport(report, { label: siteLabel });
    const file = save ? saveRelayTraceReport() : null;
    return { ok: true, report, text, file };
  } catch (e) { return { ok: false, error: String(e) }; }
});
// "Everything" holds every conversation ever saved — older private ones too — so
// it is only written with an explicit second confirmation (opts.confirmEverything,
// set by the dialog's "Yes, save everything" step). Without it nothing is saved and
// the caller gets what it would contain, in words.
ipcMain.handle("logs:extract-all", (_evt, opts) => {
  try {
    if (opts && typeof opts === "object" && opts.scope === "everything" && opts.confirmEverything !== true) {
      const sum = logExtract.everythingSummary({ transcript: state.transcript, log: state.log });
      logEvent("extract-all-needs-confirm", { messages: sum.messages });
      return { ok: false, error: "CONFIRM_EVERYTHING", messages: sum.messages, oldestAt: sum.oldestAt, message: `Everything would save ${sum.text}. Confirm to save it.` };
    }
    const r = buildExtract(opts);
    if (!r.ok) { logEvent("extract-all-error", { error: r.error }); return r; }
    const file = outputManager.saveBuffer(outputManager.logsDir(), r.fileName, r.text);
    logEvent("extract-all", { scope: r.scope, book: r.book ? r.book.id : undefined, messages: r.counts.messages, logEntries: r.counts.events, redactions: r.redactions });
    try { if (shell && shell.showItemInFolder) shell.showItemInFolder(file); } catch (_) {}
    return { ok: true, file, scope: r.scope, book: r.book, messages: r.counts.messages, logEntries: r.counts.events, redactions: r.redactions, from: r.from, to: r.to };
  } catch (e) { logEvent("extract-all-error", { error: String(e) }); return { ok: false, error: String(e) }; }
});

// A short guide dropped into the bundle so whoever opens it knows what's what.
const LOG_BUNDLE_README = [
  "AutoInjector — all logs bundle",
  "",
  "Everything the program logs, gathered in one folder so you can zip it and",
  "share it for troubleshooting. Contents (whatever existed at the time):",
  "  autoinjector-debug*.log     the on-disk event log (survives crashes; older parts as .1 … .4)",
  "  autoinjector-state.json     saved app state (config, transcript, settings)",
  "  autoinjector-shared.db      the conversation/memory database (SQLite)",
  "  activity-and-transcript.txt  the in-app Activity log + full transcript",
  "  events.json                 in-memory event stream (most recent, full detail)",
  "  manager-events.json         the butler/manager event stream",
  "  system-info.txt             OS, versions, Python, folders — the environment",
  "  *.log                       any other log files found next to the app data",
  "",
  "Nothing here is uploaded anywhere by the app — it's yours to share as you choose.",
].join("\n");

function _safeJson(v) { try { return JSON.stringify(v, null, 2); } catch (e) { return `/* could not serialize: ${String(e)} */`; } }

async function buildSystemInfo() {
  const os = require("os");
  let py = {}; try { py = await setupManager.pythonStatus(); } catch (_) {}
  let contentRoot = "?"; try { contentRoot = outputManager.root() || "?"; } catch (_) {}
  let ollama = "?"; try { const s = ollamaManager.managedStatus(); ollama = s.running ? `${s.endpoint} → ${s.modelsDir}` : "not running"; } catch (_) {}
  let appVer = "?"; try { appVer = app.getVersion ? app.getVersion() : "?"; } catch (_) {}
  return [
    "AutoInjector diagnostics",
    `Generated:    ${new Date().toISOString()}`,
    `App version:  ${appVer}`,
    `Runtime:      Electron ${process.versions.electron} · Node ${process.versions.node} · Chrome ${process.versions.chrome}`,
    `OS:           ${os.type()} ${os.release()} (${process.platform}/${process.arch})`,
    `Python:       ${py.invocation || "?"} — ${py.note || "?"}`,
    `Content root: ${contentRoot}`,
    `App Ollama:   ${ollama}`,
    `User data:    ${userDataDir()}`,
  ].join("\n");
}

// Download ALL logs: copy every on-disk log/state/db file + the in-memory
// activity into one timestamped folder under "stuff and thing/logs", then open
// it so the user can grab or zip the whole lot at once.
ipcMain.handle("logs:download-all", async () => {
  try {
    const ud = userDataDir();
    const files = [];
    const addIfExists = (p) => { try { if (p && fs.existsSync(p) && !files.includes(p)) files.push(p); } catch (_) {} };
    for (const f of debugLogFiles()) addIfExists(f);
    addIfExists(stateFilePath());
    addIfExists(path.join(ud, "autoinjector-shared.db"));
    addIfExists(path.join(ud, "sd-recipes.json")); // 💾 the picture recipes (settings, so a "bad pictures" report shows what was used)
    // Sweep the user-data folder for any other *.log the app (or a subsystem) left.
    try { for (const n of fs.readdirSync(ud)) if (/\.log$/i.test(n)) addIfExists(path.join(ud, n)); } catch (_) {}

    const blobs = [
      { name: "activity-and-transcript.txt", content: buildExtractText() },
      { name: "events.json", content: _safeJson(state.log) },
      { name: "manager-events.json", content: _safeJson(state.managerLog) },
      { name: "system-info.txt", content: await buildSystemInfo() },
      { name: "README.txt", content: LOG_BUNDLE_README },
    ];

    let logsDir; try { logsDir = outputManager.logsDir(); } catch (_) { return { ok: false, error: "content folder not ready" }; }
    const r = logBundle.bundle({ logsDir, userDataDir: ud, files, blobs });
    if (!r.ok) { logEvent("logs-download-all-error", { error: r.error }); return r; }
    logEvent("logs-download-all", { folder: r.folder, files: r.entries.length, missing: (r.missing || []).length });
    try { if (shell && shell.openPath) shell.openPath(r.folder); } catch (_) {}
    return { ok: true, folder: r.folder, count: r.entries.length, entries: r.entries, missing: r.missing || [] };
  } catch (e) { logEvent("logs-download-all-error", { error: String(e) }); return { ok: false, error: String(e) }; }
});

ipcMain.handle("transcript:toggle-pin", (_evt, id) => {
  const turn = state.transcript.find((t) => t.id === id);
  if (!turn) return { ok: false, error: "NOT_FOUND" };
  turn.pinned = !turn.pinned;
  return { ok: true, id, pinned: turn.pinned };
});

// ⬇ The panel's download notices: the list (after the panel reloads), and 📂 Open folder / Open file. Only a file or
// folder AutoInjector itself saved is opened (by its id / the AI's name) — never a path the page sends.
ipcMain.handle("downloads:list", () => {
  const folders = {};
  for (const s of SITE_IDS) { try { folders[s] = outputManager.aiWorkDir(s); } catch (_) { folders[s] = null; } }
  return Object.assign({ ok: true, folders }, aiDownloads.list());
});
ipcMain.handle("downloads:open", async (_evt, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  let target = null; let what = p.what === "file" ? "file" : "folder"; let site = null;
  if (p.id != null) {
    const d = aiDownloads.byId(p.id);
    if (!d) return { ok: false, error: "NOT_FOUND", message: "That download is no longer in the list." };
    site = d.site;
    if (what === "file" && d.state !== "completed") return { ok: false, error: "NOT_FINISHED", message: "The file has not finished downloading yet." };
    if (what === "file" && !d.canOpen) return { ok: false, error: "NOT_ALLOWED", message: `${d.name} could be a program or a script, so AutoInjector doesn't open it for you. Use 📂 Open folder and look at it there first.` };
    target = what === "file" ? d.file : d.file || d.folder;
  } else if (SITES[p.site]) {
    site = p.site; what = "folder";
    try { target = outputManager.aiWorkDir(p.site); } catch (_) { return { ok: false, error: "NO_FOLDER", message: "The content folder isn't ready yet." }; }
  } else {
    try { target = outputManager.dir("aiwork"); what = "folder"; } catch (_) { return { ok: false, error: "NO_FOLDER", message: "The content folder isn't ready yet." }; }
  }
  if (!shell) return { ok: false, error: "NO_SHELL" };
  try {
    if (what === "file") {
      if (!fs.existsSync(target)) return { ok: false, error: "MISSING", message: "The file isn't there any more (it was moved or deleted)." };
      const err = await shell.openPath(target);
      if (err) return { ok: false, error: "OPEN_FAILED", message: `Windows couldn't open it (${String(err).slice(0, 120)}). Use 📂 Open folder and double-click it there.` };
    } else if (p.id != null && fs.existsSync(target) && typeof shell.showItemInFolder === "function") {
      shell.showItemInFolder(target); // the folder opens with the file picked out
    } else {
      const dir = p.id != null ? path.dirname(target) : target;
      const err = await shell.openPath(dir);
      if (err) return { ok: false, error: "OPEN_FAILED", message: `The folder didn't open (${String(err).slice(0, 120)}).` };
    }
  } catch (e) { return { ok: false, error: "OPEN_FAILED", message: String(e && e.message || e).slice(0, 160) }; }
  logEvent("ai-download-open", { site: site || undefined, what });
  return { ok: true, what };
});

ipcMain.handle("site:reload", (_evt, site) => {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  const view = siteViews[site];
  if (!view) return { ok: false, error: "NO_VIEW" };
  view.webContents.loadURL(siteHome(site));
  state.pending[site] = { text: "", sinceTs: Date.now(), reprompted: false };
  state.captured[site] = null;
  state.noTagReprompts[site] = 0;
  logEvent("reload", { site });
  return { ok: true };
});

ipcMain.handle("site:inspect", (_evt, site) => {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  const view = siteViews[site];
  if (!view) return { ok: false, error: "NO_VIEW" };
  view.webContents.openDevTools({ mode: "detach" });
  logEvent("inspect-opened", { site });
  return { ok: true };
});

// Start a fresh chat/session in every AI pane at once. Navigates each pane to
// its "new chat" URL and clears that pane's pending/captured state so the app
// doesn't mistake the old conversation for a new reply.
ipcMain.handle("sites:new-chat-all", () => {
  const results = {};
  for (const site of SITE_IDS) {
    const view = siteViews[site];
    if (!view) { results[site] = false; continue; }
    try {
      view.webContents.loadURL(siteNewChat(site));
      state.pending[site] = { text: "", sinceTs: Date.now(), reprompted: false };
      state.captured[site] = null;
      state.noTagReprompts[site] = 0;
      try { freshChat.reset(site); } catch (_) {}
      results[site] = true;
    } catch (e) { results[site] = false; logEvent("new-chat-error", { site, error: String(e) }); }
  }
  logEvent("new-chat-all", results);
  return { ok: true, results };
});

// ==== 💾 SAVE STATE / 📂 LOAD STATE (save-state.js) ====
// A save = the chat each pane is on (its address), a backup of each chat's recent replies, the set-up (Active AIs,
// the Compose box, the open tab, pane sizes, folded panels, window size, zoom), the relay set-up, the 🧵 sequence and
// the 📖 Akọwe book that was open. One JSON per save in userData/saved-states (never sent anywhere). Loading opens
// all three saved chats at once — only addresses on the real AI sites (save-state.js isAllowedChatUrl) — and says in
// plain words when a chat is gone (the saved copy is shown instead). The log gets codes and counts only.
const saveStateMod = require("./save-state");
let _saveStore = null;
function saveStore() {
  if (!_saveStore) _saveStore = saveStateMod.createStore({ dir: path.join(userDataDir(), "saved-states"), onError: (e) => logEvent("savestate-io", { code: (e && e.code) || "ERR", severity: "warn" }) });
  return _saveStore;
}
let sequenceDraft = null; // the 🧵 steps a loaded save put back (the editor fills itself with them when it opens)
const SAVESTATE_LOAD_MS = Number(process.env.AUTOINJECTOR_SAVESTATE_LOAD_MS) || 30000;
const SAVESTATE_SETTLE_MS = Number(process.env.AUTOINJECTOR_SAVESTATE_SETTLE_MS) >= 0 && process.env.AUTOINJECTOR_SAVESTATE_SETTLE_MS !== undefined ? Number(process.env.AUTOINJECTOR_SAVESTATE_SETTLE_MS) : 2500;
async function controlsEval(js) {
  try { if (!controlsView || controlsView.webContents.isDestroyed()) return null; return await controlsView.webContents.executeJavaScript(js, true); } catch (_) { return null; }
}
function akoweOpenHash() {
  try {
    const u = akoweView && !akoweView.webContents.isDestroyed() ? akoweView.webContents.getURL() : "";
    const h = u ? new URL(u).hash : "";
    return /^#\/p\//.test(h) && !/token=/i.test(h) ? h : "";
  } catch (_) { return ""; }
}
async function buildSaveData() {
  const ui = await controlsEval("window.saveStateUi && typeof window.saveStateUi.snapshot === 'function' ? window.saveStateUi.snapshot() : null");
  const panes = {};
  for (const site of SITE_IDS) {
    const view = siteViews[site];
    if (!view || view.webContents.isDestroyed()) continue;
    panes[site] = { url: view.webContents.getURL() || "", title: view.webContents.getTitle() || "", zoom: paneZoom[site] || null };
  }
  let winBox = null;
  try { if (win && !win.isDestroyed()) { const b = win.getBounds(); winBox = { width: b.width, height: b.height, maximized: !!(win.isMaximized && win.isMaximized()) }; } } catch (_) {}
  let akowe = null;
  try {
    const hash = akoweOpenHash();
    const pushed = akoweCarry.akowe && akoweCarry.akowe.project;
    const fromHash = /^#\/p\/([^/?&#]+)/.exec(hash);
    if (hash || (pushed && pushed.id)) akowe = { project_id: fromHash ? decodeURIComponent(fromHash[1]) : String(pushed.id), title: pushed && (!fromHash || String(pushed.id) === decodeURIComponent(fromHash[1])) ? String(pushed.title || "") : "", hash };
  } catch (_) {}
  const seq = state.sequence || {};
  const seqSteps = seq.steps && seq.steps.length ? seq.steps : (sequenceDraft || []);
  return {
    panes,
    backup: saveStateMod.backupOf(state.transcript),
    setup: { enabled: { ...state.enabled }, ui: ui || {}, window: winBox },
    relay: { routing: routingSnapshot(), meshActive: !!state.meshActive, relayEnabled: state.relayEnabled !== false, roles: { ...state.customRole }, hopLimit: (() => { try { return autoHops.status().max; } catch (_) { return null; } })() },
    sequence: { steps: seqSteps, at: seq.active ? seq.index : 0, wasRunning: !!seq.active },
    akowe,
  };
}
function saveStateBusy() {
  const extra = [];
  if (state.sequence && state.sequence.active) extra.push("a prompt sequence is running");
  if (state.hr && state.hr.active) extra.push("a House Rule is running");
  return saveStateMod.busyQuestion(runActivityNow(), extra);
}
// Open `url` in `site`'s pane and see where it really lands (HTTP code, redirects, "not found" pages).
function openSavedChat(site, url) {
  return new Promise((resolve) => {
    const view = siteViews[site];
    if (!view || view.webContents.isDestroyed()) { resolve({ loadError: "the pane is not open" }); return; }
    const wc = view.webContents;
    let httpCode = 0; let loadError = null; let done = false;
    const onNav = (_e, _u, code) => { if (code) httpCode = code; };
    const onFail = (_e, code, desc, _u, isMain) => { if (isMain !== false && code !== -3) loadError = desc || `error ${code}`; };
    const off = () => { try { wc.removeListener("did-navigate", onNav); wc.removeListener("did-fail-load", onFail); } catch (_) {} };
    try { wc.on("did-navigate", onNav); wc.on("did-fail-load", onFail); } catch (_) {}
    const finish = async () => {
      if (done) return; done = true;
      await new Promise((r) => setTimeout(r, SAVESTATE_SETTLE_MS)); // a site's own redirect (to a new chat / sign-in) comes a moment later
      off();
      let pageSaysGone = false;
      if (!loadError) {
        const re = saveStateMod.GONE_TEXT.source;
        try { pageSaysGone = (await wc.executeJavaScript(`(() => { try { const t = (document.title || "") + "\\n" + ((document.body && document.body.innerText) || "").slice(0, 3000); return new RegExp(${JSON.stringify(re)}, "i").test(t); } catch (_) { return false; } })()`, true)) === true; } catch (_) { pageSaysGone = false; }
      }
      let finalUrl = "";
      try { finalUrl = wc.getURL(); } catch (_) {}
      resolve({ finalUrl, httpCode, loadError, pageSaysGone });
    };
    const timer = setTimeout(() => { if (!done) { loadError = loadError || "it took too long"; finish(); } }, SAVESTATE_LOAD_MS);
    try {
      state.pending[site] = { text: "", sinceTs: Date.now(), reprompted: false };
      state.captured[site] = null;
      state.noTagReprompts[site] = 0;
      try { freshChat.reset(site); } catch (_) {}
      Promise.resolve(wc.loadURL(url)).then(() => { clearTimeout(timer); finish(); }, (e) => { if (!loadError && !/ERR_ABORTED/.test(String(e && e.message))) loadError = String((e && e.code) || (e && e.message) || e).slice(0, 80); clearTimeout(timer); finish(); });
    } catch (e) { loadError = String(e).slice(0, 80); clearTimeout(timer); finish(); }
  });
}
function applyWindowBox(box) {
  if (!box || !win || win.isDestroyed()) return;
  try {
    if (box.maximized) { if (!win.isMaximized()) win.maximize(); return; }
    if (win.isMaximized && win.isMaximized()) win.unmaximize();
    let area = null;
    try { const { screen } = require("electron"); area = screen && screen.getDisplayMatching ? screen.getDisplayMatching(win.getBounds()).workArea : null; } catch (_) {}
    const w = area ? Math.min(box.width, area.width) : box.width;
    const h = area ? Math.min(box.height, area.height) : box.height;
    const b = win.getBounds();
    win.setBounds({ x: b.x, y: b.y, width: w, height: h });
  } catch (_) {}
}
async function loadSavedState({ id, name, anyway } = {}) {
  const store = saveStore();
  const f = store.find(id || name);
  if (!f.ok) return Object.assign({ ok: false }, f, { message: saveStateMod.sayError(f) });
  const rec = store.read(f.save.id);
  if (!rec.ok) { logEvent("savestate-load", { ok: false, error: rec.error }); return Object.assign({ ok: false }, rec, { message: saveStateMod.sayError(rec) }); }
  const busy = saveStateBusy();
  if (busy && !anyway) return { ok: false, error: "BUSY", why: busy.why, message: busy.message, id: rec.id, name: rec.name };
  const testBases = {};
  for (const site of SITE_IDS) { const t = siteUrlOverride(site); if (t) testBases[site] = t; }
  const plan = saveStateMod.planLoad(rec.data, { testBases });
  const d = plan.data;
  // the set-up first (so the panes that come back are the ones that were on)
  for (const site of SITE_IDS) if (typeof d.setup.enabled[site] === "boolean") state.enabled[site] = d.setup.enabled[site];
  for (const site of SITE_IDS) state.routing[site] = new Set(state.enabled[site] ? d.relay.routing[site].filter((t) => state.enabled[t]) : []);
  state.meshActive = !!d.relay.meshActive;
  state.relayEnabled = d.relay.relayEnabled !== false;
  for (const site of SITE_IDS) state.customRole[site] = typeof d.relay.roles[site] === "string" ? d.relay.roles[site] : "";
  if (d.relay.hopLimit != null) { try { autoHops.setMax(d.relay.hopLimit); } catch (_) {} }
  for (const site of SITE_IDS) { const z = d.panes[site] && d.panes[site].zoom; if (z) { paneZoom[site] = z; try { siteViews[site] && siteViews[site].webContents.setZoomFactor(z); } catch (_) {} } }
  sequenceDraft = d.sequence.steps.length ? d.sequence.steps : null;
  // the 🧵 editor already open (and not running): show it the saved steps now
  if (sequenceDraft && !state.sequence.active) { try { if (sequenceView && !sequenceView.webContents.isDestroyed()) sequenceView.webContents.reload(); } catch (_) {} }
  applyWindowBox(d.setup.window);
  // 📖 the book that was open (in the Akọwe tab, when it is our Akọwe and it is running)
  let book = null;
  if (d.akowe) {
    book = { title: d.akowe.title || d.akowe.project_id || "", shown: false };
    try {
      const base = akoweServerBase();
      if (base && d.akowe.hash && akoweView && !akoweView.webContents.isDestroyed() && akoweViewLink) {
        const target = new URL(base.replace(/\/$/, "") + "/" + d.akowe.hash);
        if (akoweSameServer(target.href)) { akoweView.webContents.loadURL(target.href); book.shown = true; }
      }
    } catch (_) {}
  }
  // the three chats, all at once
  const results = {};
  const opens = Object.entries(plan.open).map(async ([site, url]) => {
    const r = await openSavedChat(site, url);
    const j = saveStateMod.judgeLanding({ site, wanted: url, finalUrl: r.finalUrl, httpCode: r.httpCode, pageSaysGone: r.pageSaysGone, loadError: r.loadError });
    results[site] = { state: j.state, say: j.say, turns: (d.backup[site] || []).length };
  });
  for (const [site, x] of Object.entries(plan.refused)) results[site] = { state: "refused", say: x.say, turns: (d.backup[site] || []).length };
  for (const site of plan.none) results[site] = { state: "none", say: `${siteLabel(site)}: no chat was saved for this pane — left as it is.`, turns: (d.backup[site] || []).length };
  await Promise.all(opens);
  syncPaneBounds().catch(() => {});
  const problems = Object.entries(results).filter(([, x]) => !["ok", "none"].includes(x.state)).map(([s]) => s);
  const out = {
    ok: true, id: rec.id, name: rec.name, savedAt: rec.savedAt, results, problems, book,
    sequenceSteps: d.sequence.steps.length,
    message: `Loaded “${rec.name}”.${problems.length ? ` ${problems.map((s) => results[s].say).join(" ")}` : " All saved chats are back."}${sequenceDraft ? ` Your prompt sequence (${sequenceDraft.length} step${sequenceDraft.length === 1 ? "" : "s"}) is back in 🧵 Sequence — press Run there when you are ready.` : ""}`,
  };
  // the window's own bits (Compose box, tab, pane sizes …) and the result card with the saved copies
  await controlsEval(`window.saveStateUi && window.saveStateUi.apply(${JSON.stringify({ ui: d.setup.ui, global: globalSnapshot(), result: out })})`);
  logEvent("savestate-load", { ok: true, states: Object.fromEntries(Object.entries(results).map(([s, x]) => [s, x.state])), anyway: !!anyway, book: !!book, steps: d.sequence.steps.length });
  return out;
}
ipcMain.handle("savestate:list", () => {
  try { const saves = saveStore().list(); return { ok: true, saves, count: saves.length, max: saveStore().max }; } catch (e) { return { ok: false, error: "LIST_FAILED", message: "The saves could not be read." }; }
});
ipcMain.handle("savestate:save", async (_evt, { name, replace } = {}) => {
  try {
    const data = await buildSaveData();
    const r = saveStore().save(name, data, { replace: replace === true });
    logEvent("savestate-save", { ok: !!r.ok, error: r.ok ? undefined : r.error, replaced: r.ok ? !!r.replaced : undefined, chats: Object.values(data.panes).filter((p) => p && p.url).length, turns: Object.values(data.backup).reduce((n, l) => n + l.length, 0) });
    return r.ok ? Object.assign(r, { message: `Saved as “${r.name}”${r.replaced ? " (the old one with that name was replaced)" : ""}.` }) : Object.assign(r, { message: saveStateMod.sayError(r) });
  } catch (e) { logEvent("savestate-save", { ok: false, error: "EXCEPTION" }); return { ok: false, error: "SAVE_FAILED", message: "The save could not be made." }; }
});
ipcMain.handle("savestate:load", async (_evt, { id, name, anyway } = {}) => {
  try { return await loadSavedState({ id, name, anyway: anyway === true }); } catch (e) { logEvent("savestate-load", { ok: false, error: "EXCEPTION" }); return { ok: false, error: "LOAD_FAILED", message: "The save could not be loaded." }; }
});
ipcMain.handle("savestate:rename", (_evt, { id, name } = {}) => {
  const f = saveStore().find(id);
  if (!f.ok) return Object.assign({ ok: false }, f, { message: saveStateMod.sayError(f) });
  const r = saveStore().rename(f.save.id, name);
  logEvent("savestate-rename", { ok: !!r.ok, error: r.ok ? undefined : r.error });
  return r.ok ? Object.assign(r, { message: `Renamed to “${r.name}”.` }) : Object.assign(r, { message: saveStateMod.sayError(r) });
});
ipcMain.handle("savestate:delete", (_evt, { id, name } = {}) => {
  const f = saveStore().find(id || name);
  if (!f.ok) return Object.assign({ ok: false }, f, { message: saveStateMod.sayError(f) });
  const r = saveStore().remove(f.save.id);
  logEvent("savestate-delete", { ok: !!r.ok, error: r.ok ? undefined : r.error });
  return r.ok ? { ok: true, id: f.save.id, name: f.save.name, message: `Deleted “${f.save.name}”.` } : Object.assign(r, { message: saveStateMod.sayError(r) });
});
// The read-only viewer: one save's backup text (what each chat said), for the person at the screen.
ipcMain.handle("savestate:view", (_evt, { id } = {}) => {
  const r = saveStore().read(String(id || ""));
  if (!r.ok) return Object.assign(r, { message: saveStateMod.sayError(r) });
  const panes = {};
  for (const site of SITE_IDS) panes[site] = { url: (r.data.panes[site] && r.data.panes[site].url) || "", title: (r.data.panes[site] && r.data.panes[site].title) || "" };
  return { ok: true, id: r.id, name: r.name, savedAt: r.savedAt, backup: r.data.backup, panes };
});
// The 🧵 editor asks for the steps a loaded save put back (once: they are handed over, then forgotten).
ipcMain.handle("sequence:draft", () => { const steps = sequenceDraft; sequenceDraft = null; return { ok: true, steps: steps || [] }; });
// ==== end 💾 SAVE STATE ====

ipcMain.handle("site:list", () => {
  const out = {};
  for (const site of SITE_IDS) {
    const view = siteViews[site];
    out[site] = view ? { url: view.webContents.getURL(), title: view.webContents.getTitle(), label: SITES[site].label } : null;
  }
  return { ok: true, sites: out };
});





ipcMain.handle("sequence:open", () => {
  openSequenceWindow();
  return { ok: true };
});

ipcMain.handle("sequence-editor:close", () => {
  closeSequenceWindow();
  return { ok: true };
});

ipcMain.handle("sequence:run", async (_evt, { steps }) => {
  if (state.sequence.active) return { ok: false, error: "ALREADY_RUNNING" };
  const clean = (Array.isArray(steps) ? steps : [])
    .map((s) => ({ target: s && s.target, text: String((s && s.text) || "").trim() }))
    .filter((s) => s.text && (s.target === "all" || SITES[s.target]));
  if (!clean.length) return { ok: false, error: "NO_VALID_STEPS" };
  logEvent("sequence-start", { steps: clean.length });
  await startSequence(clean);
  return { ok: true };
});

ipcMain.handle("sequence:stop", () => {
  state.sequence.active = false;
  logEvent("sequence-stop", {});
  broadcastSequenceState("stopped");
  return { ok: true };
});

ipcMain.handle("site:zoom", (_evt, { site, factor }) => {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  const view = siteViews[site];
  if (!view || view.webContents.isDestroyed()) return { ok: false, error: "NO_VIEW" };
  const clamped = Math.max(0.4, Math.min(2, Number(factor) || 1));
  view.webContents.setZoomFactor(clamped);
  paneZoom[site] = clamped;
  logEvent("zoom-changed", { site, factor: clamped });
  return { ok: true, factor: clamped };
});

// The selector picker: instead of the user hand-typing a CSS selector (or
// needing DevTools at all), they pick a role here, then click the real
// element live in that site's pane -- buildPickScript() captures that next
// click, works out a selector for it, and we save it as an override tried
// ahead of selectors.js's built-in candidates (see automation.js). No
// separate "test" step: the picked element's own sample text (for
// "assistant") or tag/attributes (for input/send) is the confirmation.
const VALID_PICK_ROLES = new Set(["input", "send", "assistant"]);

ipcMain.handle("selector:pick", async (_evt, { site, role }) => {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  if (!VALID_PICK_ROLES.has(role)) return { ok: false, error: "BAD_ROLE" };
  const view = siteViews[site];
  if (!view || view.webContents.isDestroyed()) return { ok: false, error: "NO_VIEW" };
  logEvent("selector-pick-started", { site, role });
  let res;
  try {
    res = await view.webContents.executeJavaScript(buildPickScript(role, site), true);
  } catch (e) {
    res = { ok: false, error: String(e) };
  }
  if (res && res.ok && res.selector) {
    // Post-pick validation, before anything gets saved: the click alone
    // proves the user clicked SOMETHING, not that it's a good override.
    // Checked against the live page (matchCount/visible/roleOk are computed
    // by buildPickScript at click-time, see automation.js) plus, for the
    // "assistant" role, against the shared echo-detector so a selector that
    // just reads back the composer/last-sent message doesn't get saved as
    // if it were a real reply-reading override.
    const problems = [];
    if (typeof res.matchCount === "number" && res.matchCount < 1) problems.push("NOT_FOUND");
    if (res.visible === false) problems.push("NOT_VISIBLE");
    if (res.roleOk === false) problems.push("WRONG_ELEMENT_TYPE");
    if (role === "assistant" && looksLikeEcho(res.sample, state.lastSentTo[site])) problems.push("LOOKS_LIKE_ECHO");
    if (isBareTagSelector(res.selector)) problems.push("TOO_GENERIC");
    else if (badRoleSelector(role, res.selector)) problems.push("IN_SIDEBAR");
    if (role === "assistant" && typeof res.matchCount === "number" && res.matchCount > 60) problems.push("TOO_BROAD");
    if (problems.length) {
      logEvent("selector-pick-rejected", { site, role, selector: res.selector, reasons: problems, sample: res.sample || null });
      return { ok: false, error: problems[0], reasons: problems };
    }
    state.selectorOverrides[site] = { ...state.selectorOverrides[site], [role]: res.selector };
    // P18: your own pick wins over anything the self-repair learned for that part.
    if (state.learnedSelectors[site] && state.learnedSelectors[site][role]) { const l = { ...state.learnedSelectors[site] }; delete l[role]; state.learnedSelectors[site] = l; }
    saveStateDebounced();
    try { selfRepair.requestCheck(site, "after-pick"); } catch (_) {}
    logEvent("selector-picked", { site, role, selector: res.selector, tag: res.tag || null, sample: res.sample || null });
  } else {
    logEvent("selector-pick-error", { site, role, error: (res && res.error) || "unknown" });
  }
  return res || { ok: false, error: "unknown" };
});

ipcMain.handle("selector:clear", (_evt, { site, role }) => {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  if (!VALID_PICK_ROLES.has(role)) return { ok: false, error: "BAD_ROLE" };
  const next = { ...state.selectorOverrides[site] };
  delete next[role];
  state.selectorOverrides[site] = next;
  if (state.learnedSelectors[site] && state.learnedSelectors[site][role]) { const l = { ...state.learnedSelectors[site] }; delete l[role]; state.learnedSelectors[site] = l; } // P18: "Clear" clears what was learned too
  if (state.pickMeta[site] && state.pickMeta[site][role]) { const m = { ...state.pickMeta[site] }; delete m[role]; state.pickMeta[site] = m; }
  saveStateDebounced();
  logEvent("selector-override-cleared", { site, role });
  broadcastPicker(site);
  return { ok: true };
});

// --- P38 🎯 picker (the user's design) ----------------------------------------------
// 🎯 opens a small card: "What do you want to point at?" — Message box / Send button /
// AI's reply. The user picks ONE, presses OK and clicks that thing in the AI's window
// (a banner there says what to click; hovering outlines it). The pick is a DRAFT
// (green chip) until Save locks it in (green ✓, persisted per site, versioned, with
// "saved at"); Clear removes the saved one (back to the built-ins); any one item can
// be saved at any time. Test it = a check-in. A saved pick that no longer matches the
// page shows red ⚠️. The page script is self-repair.js pageKit (P37.1 general
// selectors: it matches EVERY reply, never one message).
const PICK_UI_ROLES = ["input", "send", "assistant", "image"]; // "image" = a picture ChatGPT made (chatgpt-image.js), ChatGPT only
const pickDrafts = {}; // site -> { role: { selector, preview, pickedAt, count, latest } } (memory only — never logged)
const pickRunning = {}; // site -> role being picked right now
const PICK_TIMEOUT_MS = Number(process.env.AUTOINJECTOR_PICK_TIMEOUT_MS) || 90000;
function pickerSavedSel(site, role) { return (state.selectorOverrides[site] || {})[role] || null; }
async function pickerStatus(site) {
  const meta = state.pickMeta[site] || {};
  const drafts = pickDrafts[site] || {};
  const saved = {};
  for (const role of PICK_UI_ROLES) { const sel = pickerSavedSel(site, role); if (sel) saved[role] = sel; }
  let check = null;
  const view = siteViews[site];
  if (Object.keys(saved).length && view && !view.webContents.isDestroyed()) {
    try { check = await view.webContents.executeJavaScript(selfRepairLib.buildMatchCheckScript(site, SITES, saved), true); } catch (_) { check = null; }
  }
  const items = {};
  for (const role of PICK_UI_ROLES) {
    const d = drafts[role];
    const sel = saved[role];
    const m = meta[role] || null;
    let st = "none";
    if (d) st = "picked";
    else if (sel) {
      const c = check && check.ok && check.roles ? check.roles[role] : null;
      // a saved reply pick on a page with no replies yet isn't "broken"; nor is a saved picture pick on a chat with no pictures
      const stale = c && !c.ok && (role === "image" ? !!c.bad : !(role === "assistant" && !(check.repliesOnPage > 0) && !c.bad));
      st = stale ? "stale" : "saved";
    }
    items[role] = { state: st, preview: d ? d.preview : null, latest: d ? d.latest !== false : null, savedAt: sel ? (m ? m.savedAt || null : null) : null, how: sel ? (m ? m.how : "pick") : null, rev: m ? m.rev : null, picking: pickRunning[site] === role, selector: d ? d.selector : sel || null };
  }
  if (items.send) { const w = pickerSendWorks(site); if (w) items.send.works = w; } // how Send really works (PC test 2026-10-28)
  let repair = null; try { repair = selfRepair.state(site); } catch (_) {}
  const retired = Object.fromEntries(Object.entries(state.retiredSelectors[site] || {}).map(([r, b]) => [r, { selector: b.selector, source: b.source, retiredAt: b.retiredAt }]));
  return { ok: true, site, label: siteLabel(site), items, picking: pickRunning[site] || null, repair, retired };
}
// 🔢 sent with Enter (or the usual Send button) and learned no Send button: drop a
// saved / learned Send button that is not on the page any more, so the 🎯 card
// says how Send really works instead of "⚠️ not found". One that IS on the page is kept.
async function teachSendWorks(site, how) {
  if (!SITES[site]) return { ok: false };
  lastSendHow[site] = { method: how === "enter" ? "enter" : "click", savedSend: "missing", at: Date.now(), by: "number" };
  const sel = pickerSavedSel(site, "send") || ((state.learnedSelectors[site] || {}).send || {}).selector || null;
  if (!sel) { broadcastPicker(site); return { ok: true, cleared: false }; }
  let check = null;
  const view = siteViews[site];
  if (view && !view.webContents.isDestroyed()) {
    try { check = await view.webContents.executeJavaScript(selfRepairLib.buildMatchCheckScript(site, SITES, { send: sel }), true); } catch (_) { check = null; }
  }
  const c = check && check.ok && check.roles ? check.roles.send : null;
  if (!c || c.ok) { broadcastPicker(site); return { ok: true, cleared: false }; }
  const next = { ...(state.selectorOverrides[site] || {}) }; delete next.send; state.selectorOverrides[site] = next;
  if (state.pickMeta[site] && state.pickMeta[site].send) { const m = { ...state.pickMeta[site] }; delete m.send; state.pickMeta[site] = m; }
  if (state.learnedSelectors[site] && state.learnedSelectors[site].send) { const l = { ...state.learnedSelectors[site] }; delete l.send; state.learnedSelectors[site] = l; }
  saveStateDebounced();
  logEvent("selector-override-cleared", { site, role: "send", via: "number", selector: sel, note: `🔢 showed that ${siteLabel(site)} sends with ${how === "enter" ? "the Enter key" : "its usual Send button"}; the saved Send button wasn't on the page any more, so it was removed` });
  broadcastPicker(site);
  return { ok: true, cleared: true };
}
// How Send works right now, for the 🎯 card's Send row (from the last proven send).
function pickerSendWorks(site) {
  const lh = lastSendHow[site];
  if (!lh || Date.now() - lh.at > 6 * 3600000) return null;
  if (lh.method === "enter") return "enter";
  return lh.savedSend === "found" && pickerSavedSel(site, "send") ? "saved" : "button";
}
function broadcastPicker(site) {
  pickerStatus(site).then((st) => broadcast("picker", st)).catch(() => {});
}
ipcMain.handle("picker:status", async (_evt, payload) => {
  const site = payload && payload.site;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  return pickerStatus(site);
});
ipcMain.handle("picker:start", async (_evt, payload) => {
  const site = payload && payload.site; const role = payload && payload.role;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  if (!PICK_UI_ROLES.includes(role) || (role === "image" && site !== CHAT_IMAGE_SITE)) return { ok: false, error: "BAD_ROLE" };
  const view = siteViews[site];
  if (!view || view.webContents.isDestroyed()) return { ok: false, error: "NO_VIEW" };
  if (selfRepair.teachActive(site)) return { ok: false, error: "TEACHING" };
  pickRunning[site] = role;
  broadcastPicker(site);
  logEvent("picker-started", { site, role });
  let res;
  try { res = await view.webContents.executeJavaScript(selfRepairLib.buildPickScript(site, role, siteLabel(site), SITES, PICK_TIMEOUT_MS), true); }
  catch (e) { res = { ok: false, error: "SCRIPT_FAILED" }; }
  if (pickRunning[site] === role) delete pickRunning[site];
  return pickerTakeResult(site, role, res);
});
// A pick from the page (or a forced one) -> a draft, or the reason it wasn't taken.
function pickerTakeResult(site, role, res, forced) {
  if (res && res.ok && res.selector) {
    const problems = [];
    if (isBareTagSelector(res.selector)) problems.push("TOO_GENERIC");
    if (badRoleSelector(role, res.selector)) problems.push("IN_SIDEBAR");
    if (role === "assistant" && Number(res.count) > 60) problems.push("TOO_BROAD");
    if (role === "assistant" && !forced && looksLikeEcho(res.preview, state.lastSentTo[site])) problems.push("LOOKS_LIKE_ECHO");
    if (problems.length) { logEvent("picker-rejected", { site, role, selector: res.selector, reasons: problems }); broadcastPicker(site); return { ok: false, error: problems[0], reasons: problems }; }
    pickDrafts[site] = { ...(pickDrafts[site] || {}), [role]: { selector: res.selector, preview: String(res.preview || "").slice(0, 120), pickedAt: Date.now(), count: Number(res.count) || 0, latest: res.latest !== false } };
    logEvent("picker-picked", { site, role, selector: res.selector, matches: Number(res.count) || 0, forced: forced || undefined, rows: res.rows || undefined }); // never the preview text
  } else logEvent("picker-no-pick", { site, role, error: (res && res.error) || "unknown", canForce: (res && res.canForce) || undefined });
  broadcastPicker(site);
  return res && res.ok ? { ok: true, role, selector: res.selector, preview: res.preview, count: res.count, latest: res.latest !== false, forced: !!forced } : Object.assign({ ok: false, error: "unknown" }, res || {});
}
// 2026-10-29: "This looks like your own message. Use it anyway?" -> yes: the same
// click is taken (no second click), saved as a draft like any pick.
ipcMain.handle("picker:force", async (_evt, payload) => {
  const site = payload && payload.site; const role = (payload && payload.role) || "assistant";
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  if (role !== "assistant") return { ok: false, error: "BAD_ROLE" };
  const view = siteViews[site];
  if (!view || view.webContents.isDestroyed()) return { ok: false, error: "NO_VIEW" };
  let res;
  try { res = await view.webContents.executeJavaScript(selfRepairLib.buildPickForceScript(site, SITES), true); }
  catch (e) { res = { ok: false, error: "SCRIPT_FAILED" }; }
  return pickerTakeResult(site, role, res, true);
});
// PR #120: ↺ Undo — bring back a saved selector that was forgotten as out of date.
ipcMain.handle("picker:undo-retire", async (_evt, payload) => {
  const site = payload && payload.site;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  const roles = payload.role ? [payload.role] : Object.keys(state.retiredSelectors[site] || {});
  const done = roles.map((r) => undoRetiredSelector(site, r)).filter((x) => x.ok).map((x) => x.role);
  if (!done.length) return { ok: false, error: "NOTHING_TO_UNDO" };
  try { selfRepair.userActed(site); } catch (_) {}
  const st = await pickerStatus(site);
  broadcast("picker", st);
  return Object.assign({ undone: done }, st);
});
// 2026-10-29: "↺ Forget what I taught": every saved 🎯 / 🔢 part AND every part the
// self-repair learned for this AI — back to AutoInjector's built-in way of reading it.
ipcMain.handle("picker:forget-all", async (_evt, payload) => {
  const site = payload && payload.site;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  const had = { saved: Object.keys(state.selectorOverrides[site] || {}), learned: Object.keys(state.learnedSelectors[site] || {}) };
  state.selectorOverrides[site] = {};
  state.learnedSelectors[site] = {};
  state.pickMeta[site] = {};
  pickDrafts[site] = {};
  delete teachOverrides[site];
  overrideIgnoredWarned[site] = false; fragmentWarned[site] = false;
  saveStateDebounced();
  logEvent("selector-forget-all", { site, saved: had.saved, learned: had.learned, note: `forgot everything taught / learned for ${siteLabel(site)} — back to the built-in reader` });
  try { selfRepair.userActed(site); } catch (_) {}
  try { selfRepair.requestCheck(site, "after-forget"); } catch (_) {}
  const st = await pickerStatus(site);
  broadcast("picker", st);
  return Object.assign({ forgot: had }, st);
});
// 2026-10-29: "📋 Copy page structure" — a READ-ONLY report of how the AI's page is
// built (tools/page-structure.js): tags, structural attributes, counts and lengths,
// never anything anyone wrote. Copied to the clipboard for pasting into a bug report.
ipcMain.handle("picker:page-structure", async (_evt, payload) => {
  const site = payload && payload.site;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  const view = siteViews[site];
  if (!view || view.webContents.isDestroyed()) return { ok: false, error: "NO_VIEW" };
  let rep;
  try { rep = await view.webContents.executeJavaScript(buildPageStructureScript(site, SITES), true); }
  catch (e) { rep = { ok: false, error: "SCRIPT_FAILED" }; }
  if (!rep || !rep.ok) return { ok: false, error: (rep && rep.error) || "NO_RESULT" };
  const json = JSON.stringify(rep, null, 1);
  try { clipboard.writeText(json); } catch (_) { return { ok: false, error: "CLIPBOARD" }; }
  logEvent("page-structure-copied", { site, chars: json.length, rows: rep.rows ? rep.rows.count : 0 }); // never the report itself
  return { ok: true, chars: json.length, rows: rep.rows ? rep.rows.count : 0 };
});
ipcMain.handle("picker:cancel", async (_evt, payload) => {
  const site = payload && payload.site;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  const view = siteViews[site];
  delete pickRunning[site];
  if (view && !view.webContents.isDestroyed()) { try { await view.webContents.executeJavaScript(selfRepairLib.buildPickCancelScript(), true); } catch (_) {} }
  broadcastPicker(site);
  return { ok: true };
});
// Save one item (the others are left exactly as they are).
function savePickedSelector(site, role, selector, how) {
  state.selectorOverrides[site] = { ...(state.selectorOverrides[site] || {}), [role]: selector };
  const prev = (state.pickMeta[site] || {})[role];
  state.pickMeta[site] = { ...(state.pickMeta[site] || {}), [role]: { savedAt: Date.now(), how: how === "number" ? "number" : "pick", rev: ((prev && prev.rev) || 0) + 1, version: PICK_VERSION } };
  if (state.learnedSelectors[site] && state.learnedSelectors[site][role]) { const l = { ...state.learnedSelectors[site] }; delete l[role]; state.learnedSelectors[site] = l; }
  saveStateDebounced();
  logEvent("selector-saved", { site, role, how: how || "pick", selector });
}
ipcMain.handle("picker:save", async (_evt, payload) => {
  const site = payload && payload.site; const role = payload && payload.role;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  if (!PICK_UI_ROLES.includes(role)) return { ok: false, error: "BAD_ROLE" };
  const d = (pickDrafts[site] || {})[role];
  if (!d) return { ok: false, error: "NOTHING_PICKED" };
  savePickedSelector(site, role, d.selector, "pick");
  const nd = { ...pickDrafts[site] }; delete nd[role]; pickDrafts[site] = nd;
  try { selfRepair.userActed(site); } catch (_) {}
  const st = await pickerStatus(site);
  broadcast("picker", st);
  return Object.assign({ saved: role }, st);
});
ipcMain.handle("picker:clear", async (_evt, payload) => {
  const site = payload && payload.site; const role = payload && payload.role;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  if (!PICK_UI_ROLES.includes(role)) return { ok: false, error: "BAD_ROLE" };
  const hadDraft = !!(pickDrafts[site] || {})[role];
  if (hadDraft) { const nd = { ...pickDrafts[site] }; delete nd[role]; pickDrafts[site] = nd; }
  // Clear = the draft if there is one, otherwise the saved one (back to the built-ins)
  if (!hadDraft) {
    const next = { ...(state.selectorOverrides[site] || {}) }; delete next[role]; state.selectorOverrides[site] = next;
    if (state.pickMeta[site] && state.pickMeta[site][role]) { const m = { ...state.pickMeta[site] }; delete m[role]; state.pickMeta[site] = m; }
    if (state.learnedSelectors[site] && state.learnedSelectors[site][role]) { const l = { ...state.learnedSelectors[site] }; delete l[role]; state.learnedSelectors[site] = l; }
    saveStateDebounced();
    logEvent("selector-override-cleared", { site, role, via: "picker" });
    try { selfRepair.userActed(site); } catch (_) {}
  }
  const st = await pickerStatus(site);
  broadcast("picker", st);
  return Object.assign({ cleared: hadDraft ? "draft" : "saved" }, st);
});
// Test it: one check-in (no repairs) — says whether the AI answers and is read.
ipcMain.handle("picker:test", async (_evt, payload) => {
  const site = payload && payload.site;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  if (!state.enabled[site]) return { ok: false, error: "INACTIVE" };
  try { selfRepair.userActed(site); } catch (_) {}
  const r = await selfRepair.runCheck(site, "you-asked-test", { repair: false });
  if (r && r.skipped) return { ok: false, error: r.skipped === "teaching" ? "TEACHING" : "CHECKING" };
  const snap = selfRepair.state(site) || {};
  broadcastPicker(site);
  return { ok: !!(r && r.ok), state: snap.state, problem: snap.problem || null, say: snap.say || null, deferred: !!(r && r.deferred) };
});

// --- Saved logins: purely manual, one-click credential fill+submit. Never
// auto-triggered by detecting a login form -- only runs when the user picks
// a specific saved login. Passwords are encrypted at rest via Electron's
// safeStorage (the OS's own keychain/DPAPI/libsecret) the moment they're
// saved, decrypted only for the instant a fill is actually requested, and
// never sent to the renderer or written to the Activity Log in any form.
function sanitizedLogins(site) {
  return (state.savedLogins[site] || []).map(({ id, label, username }) => ({ id, label, username }));
}
function sanitizedLoginsAllSites() {
  return Object.fromEntries(SITE_IDS.map((s) => [s, sanitizedLogins(s)]));
}

ipcMain.handle("logins:list", () => ({ ok: true, logins: sanitizedLoginsAllSites() }));

ipcMain.handle("logins:save", (_evt, { site, label, username, password }) => {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  if (!label || !String(label).trim()) return { ok: false, error: "NEEDS_LABEL" };
  if (!username || !String(username).trim()) return { ok: false, error: "NEEDS_USERNAME" };
  if (!password) return { ok: false, error: "NEEDS_PASSWORD" };
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: "ENCRYPTION_UNAVAILABLE" };
  const encryptedPassword = safeStorage.encryptString(password).toString("base64");
  const entry = { id: state.nextLoginId++, label: String(label).trim(), username: String(username).trim(), encryptedPassword };
  state.savedLogins[site] = [...(state.savedLogins[site] || []), entry];
  saveStateDebounced();
  logEvent("login-saved", { site, id: entry.id, label: entry.label, username: entry.username }); // never the password
  return { ok: true, logins: sanitizedLogins(site) };
});

ipcMain.handle("logins:delete", (_evt, { site, id }) => {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  const before = (state.savedLogins[site] || []).length;
  state.savedLogins[site] = (state.savedLogins[site] || []).filter((l) => l.id !== id);
  if (state.savedLogins[site].length === before) return { ok: false, error: "NOT_FOUND" };
  saveStateDebounced();
  logEvent("login-deleted", { site, id });
  return { ok: true, logins: sanitizedLogins(site) };
});

ipcMain.handle("logins:fill", async (_evt, { site, id }) => {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  const entry = (state.savedLogins[site] || []).find((l) => l.id === id);
  if (!entry) return { ok: false, error: "NOT_FOUND" };
  const view = siteViews[site];
  if (!view || view.webContents.isDestroyed()) return { ok: false, error: "NO_VIEW" };
  let password;
  try {
    password = safeStorage.decryptString(Buffer.from(entry.encryptedPassword, "base64"));
  } catch {
    logEvent("login-fill-error", { site, id, label: entry.label, error: "DECRYPT_FAILED" });
    return { ok: false, error: "DECRYPT_FAILED" };
  }
  logEvent("login-fill-started", { site, id, label: entry.label }); // never username/password
  let res;
  try {
    res = await view.webContents.executeJavaScript(buildLoginFillScript(site, entry.username, password), true);
  } catch (e) {
    res = { ok: false, error: String(e) };
  }
  logEvent(res && res.ok ? "login-fill-ok" : "login-fill-error", {
    site, id, label: entry.label,
    error: (res && res.error) || null, warning: (res && res.warning) || null,
    filled: (res && res.filled) || null, submitted: (res && res.submitted) || false
  });
  return res || { ok: false, error: "unknown" };
});

// Extracted so the Tuner (see below) can run the exact same connectivity
// check the 🧪 Test button does, on multiple sites, without duplicating the
// send/wait/log logic. The ipcMain handler is now a thin wrapper.
async function runConnectivityTest(site) {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  if (selftestInFlight.has(site)) return { ok: false, error: "ALREADY_RUNNING" };
  selftestInFlight.add(site);
  try {
    const token = makeSelftestToken();
    const reversedToken = token.split("").reverse().join("");
    logEvent("selftest-started", { site, token, reversedToken });
    // Asks for the reversed text as plain words, without running code or tools
    // (Gemini otherwise runs Python and shows the original token in its code).
    const prompt = selftestPrompt(token);
    const sentTs = Date.now();
    const sendRes = await sendTextTo(site, prompt, null);
    if (!sendRes || !sendRes.ok) {
      logEvent("selftest-send-error", { site, token, error: (sendRes && sendRes.error) || "unknown" });
      return { ok: false, stage: "send", error: (sendRes && sendRes.error) || "unknown" };
    }
    logEvent("selftest-waiting-for-reply", { site, token, timeoutMs: SELFTEST_TIMEOUT_MS });
    const waitRes = await waitForTestReply(site, token, reversedToken, sentTs, SELFTEST_TIMEOUT_MS, prompt);
    logEvent(waitRes.ok ? "selftest-ok" : "selftest-error", { site, token, error: waitRes.error || null, capturedText: waitRes.text || null, ranCode: waitRes.ranCode ? true : undefined });
    return { ok: waitRes.ok, stage: "reply", error: waitRes.error, text: waitRes.text };
  } finally {
    selftestInFlight.delete(site);
  }
}

ipcMain.handle("selftest:run", async (_evt, { site }) => {
  if (tunerInFlight.active) return { ok: false, error: "TUNER_RUNNING" };
  return runConnectivityTest(site);
});

// --- The Tuner: a one-click diagnostic that answers "is the connection
// between the AIs actually working" -- not just "can I reach each one
// individually" (the 🧪 Test button already answers that), but "does a
// message genuinely get from A to B." Root-caused from a real live-testing
// session's duplicate-delivery/relay findings: the request was for
// something the models themselves could be run through, whose output tells
// you exactly what to fix to get to 100%.
//
// The relay-leg check deliberately uses MESH routing (a temporary
// routing:set on just the pair being tested, restored after), not tag
// routing -- mesh forwards a site's captured reply verbatim regardless of
// whether the model correctly formats a [TO: X] tag, which removes one
// whole axis of "is this a relay bug or a formatting-compliance quirk"
// ambiguity from the result.
//
// The harder problem this has to solve: pollSite() only ever reads what an
// AI's OWN reply says, never what it received -- so "prove B actually got
// A's message" requires B to produce some checkable reply, which means
// asking the model to do SOMETHING with what it receives. Asking a model to
// "relay this text literally without answering it" is fragile in practice
// (models tend to answer what's in front of them rather than pass it
// through inertly). Instead, ONE question is asked that works for both
// hops: source, addressed directly, replies "RELAY-TEST <token>" plus a
// trailing conditional instruction. Mesh then forwards that ENTIRE reply
// (instruction included) to target, now wrapped in "[Source says] ...".
// Target, seeing itself addressed via a forward rather than directly,
// follows the ELSE branch and replies "RELAY-RECEIVED <token>" instead. No
// model is ever asked to suppress its own reasoning and blindly forward
// something -- both hops just answer the message actually in front of them.
const RELAY_LEG_TIMEOUT_MS = 45000;
const RELAY_FORWARD_WAIT_MS = 20000; // how long to wait for the internal mesh forward to show up in the delivery ledger before giving up on distinguishing "forward never sent" from "target never replied"
async function waitForLiteralReply(site, expectedSubstring, sentTs, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const cap = state.captured[site];
    if (cap && cap.ts >= sentTs && cap.text.includes(expectedSubstring)) return { ok: true, text: cap.text.slice(0, 200) };
    await new Promise((r) => setTimeout(r, SELFTEST_POLL_MS));
  }
  const cap = state.captured[site];
  if (cap && cap.ts >= sentTs) return { ok: false, error: "MISMATCH", text: cap.text.slice(0, 200) };
  return { ok: false, error: "TIMEOUT" };
}

// A relay leg that never gets a reply from target could mean two very
// different things: the internal mesh forward from source to target never
// even went out (a send-side problem, same as any other SEND_NOT_CONFIRMED),
// or it went out fine and target just never answered (a target-side
// problem). Without checking, both looked identical -- a bare TIMEOUT --
// which points a fix at the wrong AI. The delivery ledger (already recorded
// for every send, see recordLedgerEntry()) makes this checkable: watch for
// the specific (source, target) entry this leg's forward would produce.
async function waitForLedgerEntry(source, target, sentTs, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const entry = state.ledger.find((e) => e.source === source && e.target === target && e.ts >= sentTs);
    if (entry) return entry;
    await new Promise((r) => setTimeout(r, SELFTEST_POLL_MS));
  }
  return null;
}

async function runRelayLegTest(source, target) {
  const leg = `${source}->${target}`;
  const token = makeSelftestToken();
  // Only add the routing pair if it isn't already there, and only remove it
  // afterward if THIS test was the one that added it -- never clobber a
  // routing setup the user deliberately configured themselves.
  const alreadyRouted = state.routing[source].has(target);
  if (!alreadyRouted) state.routing[source].add(target);
  logEvent("tuner-leg-started", { source, target, leg, token });
  try {
    const prompt = `[AutoInjector automated relay test -- not a real task] Reply with EXACTLY this and nothing else: RELAY-TEST ${token}\nIf you're seeing this specific message because it was forwarded to you by another AI (rather than sent to you directly by the operator), instead reply with EXACTLY: RELAY-RECEIVED ${token}`;
    const sentTs = Date.now();
    const sendRes = await sendTextTo(source, prompt, null);
    if (!sendRes || !sendRes.ok) {
      const error = (sendRes && sendRes.error) || "unknown";
      logEvent("tuner-leg-error", { source, target, leg, stage: "source-send", error });
      return { ok: false, leg, source, target, stage: "source-send", error };
    }
    const sourceWait = await waitForLiteralReply(source, `RELAY-TEST ${token}`, sentTs, RELAY_LEG_TIMEOUT_MS);
    if (!sourceWait.ok) {
      logEvent("tuner-leg-error", { source, target, leg, stage: "source-reply", error: sourceWait.error, capturedText: sourceWait.text || null });
      return { ok: false, leg, source, target, stage: "source-reply", error: sourceWait.error, text: sourceWait.text };
    }

    // Source answered correctly -- pollSite() should now automatically mesh-
    // forward that reply on to target. Check the ledger for that specific
    // delivery before falling back to waiting on target's own reply, so a
    // forward that silently failed to send is reported as exactly that
    // instead of masquerading as "target never answered".
    const forwardEntry = await waitForLedgerEntry(source, target, sentTs, RELAY_FORWARD_WAIT_MS);
    if (forwardEntry && forwardEntry.status === "failed") {
      logEvent("tuner-leg-error", { source, target, leg, stage: "forward-send", error: forwardEntry.error });
      return { ok: false, leg, source, target, stage: "forward-send", error: forwardEntry.error };
    }

    const relayWait = await waitForLiteralReply(target, `RELAY-RECEIVED ${token}`, sentTs, RELAY_LEG_TIMEOUT_MS);
    if (!relayWait.ok) {
      logEvent("tuner-leg-error", { source, target, leg, stage: "relay", error: relayWait.error, capturedText: relayWait.text || null });
      return { ok: false, leg, source, target, stage: "relay", error: relayWait.error, text: relayWait.text };
    }
    logEvent("tuner-leg-ok", { source, target, leg });
    return { ok: true, leg, source, target };
  } finally {
    if (!alreadyRouted) state.routing[source].delete(target);
  }
}

ipcMain.handle("tuner:run", async () => {
  if (tunerInFlight.active) return { ok: false, error: "ALREADY_RUNNING" };
  tunerInFlight.active = true;
  logEvent("tuner-started", {});
  broadcast("tuner-state", { active: true, phase: "starting" });
  const sites = {};
  const legs = {};
  try {
    for (const site of SITE_IDS) {
      broadcast("tuner-state", { active: true, phase: "site", site });
      sites[site] = await runConnectivityTest(site);
    }
    for (const source of SITE_IDS) {
      for (const target of SITE_IDS) {
        if (source === target) continue;
        const leg = `${source}->${target}`;
        broadcast("tuner-state", { active: true, phase: "leg", leg });
        legs[leg] = await runRelayLegTest(source, target);
      }
    }
    const summary = {
      sitesOk: Object.values(sites).filter((r) => r.ok).length,
      sitesTotal: SITE_IDS.length,
      legsOk: Object.values(legs).filter((r) => r.ok).length,
      legsTotal: Object.keys(legs).length
    };
    logEvent("tuner-done", summary);
    broadcast("tuner-state", { active: false, phase: "done", sites, legs, summary });
    return { ok: true, sites, legs, summary };
  } finally {
    tunerInFlight.active = false;
  }
});

ipcMain.handle("manager:start-task", async (_evt, { userRequest, mode } = {}) => startManagedTask(userRequest, { mode }));
// Converse mode: talk to the butler and get a spoken/prose reply, no task run.
ipcMain.handle("butler:chat", async (_evt, { message } = {}) => butlerChat(message));
ipcMain.handle("manager:pause", () => pauseManagedTask());
ipcMain.handle("manager:resume", () => resumeManagedTask());
ipcMain.handle("manager:stop", () => stopManagedTask());
ipcMain.handle("manager:approve", async () => approveManagerAction());
ipcMain.handle("manager:reject", (_evt, { reason } = {}) => rejectManagerAction(reason));

ipcMain.handle("manager:configure-provider", (_evt, config) => {
  if (!config || typeof config !== "object") return { ok: false, error: "BAD_CONFIG" };
  const allowedProviders = new Set(["runpod-serverless", "runpod-pod", "openai-compatible"]);
  if (config.provider && !allowedProviders.has(config.provider)) return { ok: false, error: "BAD_PROVIDER" };
  if (config.tier != null && (!Number.isInteger(config.tier) || config.tier < 1 || config.tier > 4)) return { ok: false, error: "BAD_TIER" };
  // AI-003: validate endpoints, timeouts, turn/cost limits, and the adjudicator
  // BEFORE saving, so bad values can't produce instant timeouts, ineffective
  // safeguards, or a key sent in the clear to a remote host.
  if (config.timeoutMs != null && (!Number.isFinite(config.timeoutMs) || config.timeoutMs < 1000 || config.timeoutMs > 600000)) return { ok: false, error: "BAD_TIMEOUT" };
  if (config.maximumTurns != null && (!Number.isInteger(config.maximumTurns) || config.maximumTurns < 1 || config.maximumTurns > 1000)) return { ok: false, error: "BAD_MAX_TURNS" };
  if (config.costLimit != null && (!Number.isFinite(config.costLimit) || config.costLimit < 0)) return { ok: false, error: "BAD_COST_LIMIT" };
  if (config.adjudicatorSite != null && config.adjudicatorSite !== "" && !SITES[config.adjudicatorSite]) return { ok: false, error: "BAD_ADJUDICATOR" };
  if (config.endpoint != null && config.endpoint !== "") {
    let url;
    try { url = new URL(config.endpoint); } catch (_) { return { ok: false, error: "BAD_ENDPOINT" }; }
    if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, error: "BAD_ENDPOINT" };
    const isLocal = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1";
    // A key going to a non-local host must go over HTTPS (no plaintext secrets).
    const keyPresent = config.apiKey !== undefined ? !!config.apiKey : !!state.managerConfig.apiKey;
    if (keyPresent && !isLocal && url.protocol !== "https:") return { ok: false, error: "INSECURE_REMOTE_KEY" };
  }
  // Only overwrite fields actually present in the payload -- lets the config UI
  // save "just changed the model" without needing to resend the API key.
  const next = { ...state.managerConfig };
  for (const key of ["provider", "endpoint", "apiKey", "model", "tier", "timeoutMs", "podId", "approvalMode", "maximumTurns", "costLimit", "adjudicatorSite"]) {
    if (config[key] !== undefined) next[key] = config[key];
  }
  state.managerConfig = next;
  saveStateDebounced();
  logManagerEvent({ category: "config", summary: "Manager provider configuration updated", details: { provider: next.provider, model: next.model, tier: next.tier }, visibleInManagerLog: true, visibleInGlobalLog: true });
  return { ok: true, config: managerConfigSnapshot() };
});

ipcMain.handle("manager:test-connection", async () => {
  if (!state.managerConfig.endpoint || !state.managerConfig.model) return { ok: false, error: "NOT_CONFIGURED" };
  const res = await managerProvider.testConnection(state.managerConfig);
  logManagerEvent({ category: "config", severity: res.ok ? "success" : "error", summary: res.ok ? "Provider connection test passed" : `Provider connection test failed: ${res.error}` });
  return res;
});

ipcMain.handle("manager:get-state", () => ({ ok: true, manager: managerSnapshot(), managerConfig: managerConfigSnapshot(), managerLog: state.managerLog }));

// N5 Tools: list the registry and (for the dashboard/manual testing) run a tool.
ipcMain.handle("tools:list", () => ({ ok: true, tools: toolProvider.list() }));
ipcMain.handle("tools:run", async (_evt, { tool, args } = {}) => {
  if (!tool || !toolProvider.has(tool)) return { ok: false, error: "UNKNOWN_TOOL" };
  return toolProvider.run(tool, args || {});
});

// N3 Memory: a summary line for the panel, plus a manual search.
ipcMain.handle("memory:summary", () => ({ ok: true, ...dbService.memorySummary() }));
ipcMain.handle("memory:search", (_evt, { query } = {}) => ({ ok: true, ...dbService.memorySearch(query || "") }));

// N2 Voice: status/config/test + push-to-talk listen.
ipcMain.handle("voice:status", () => ({ ok: true, ...voiceProvider.status() }));
// Apply a voice settings change and persist it (IPC + the service bridge).
function configureVoiceAndSave(patch) {
  const s = voiceProvider.setSettings(patch || {});
  state.voiceConfig = voiceProvider.getSettings();
  saveStateDebounced();
  return s;
}
ipcMain.handle("voice:configure", (_evt, patch) => {
  const s = configureVoiceAndSave(patch);
  logEvent("voice-config", { enabled: s.enabled, endpoint: s.endpoint, speakOnAck: s.speakOnAck });
  return { ok: true, ...voiceProvider.status() };
});
// Failed results carry `error` (short code, e.g. ECONNREFUSED) and `message`
// (plain words: which address was tried, that the voice service isn't running,
// and how to start it or change the address) — the UI shows the message.
ipcMain.handle("voice:speak", async (_evt, { text, who, voice } = {}) => voiceProvider.speak(text, { who, voice }));
ipcMain.handle("voice:listen", async (_evt, opts = {}) => voiceProvider.listen(opts || {}));
// One-click fix for a damaged voice model (VOICE_MODEL_DAMAGED: onnxruntime
// couldn't load the .onnx — a corrupt or half-finished download). Re-fetches the
// voice-model files with the same setup-manager download that got them first
// (forced, size-checked, the old copy kept until the new one is complete), then
// restarts the voice engine so it loads the fresh file. Progress streams over
// "setup-progress" like any install.
let voiceRedownloadInFlight = false;
async function redownloadVoice() {
  if (voiceRedownloadInFlight) return { ok: false, error: "ALREADY_RUNNING", message: "The voice is already being re-downloaded." };
  voiceRedownloadInFlight = true;
  const target = "voice-model";
  try {
    logEvent("voice-redownload-start", {});
    // the running engine may hold the old file open (Windows won't replace it then)
    let wasManaged = false;
    try { wasManaged = !!voiceProvider.status().managed; if (wasManaged) voiceProvider.stopManaged(); } catch (_) {}
    let r;
    try { r = await setupManager.install(target, { force: true, onProgress: (line) => broadcast("setup-progress", { target, line }) }); }
    catch (e) { r = { ok: false, error: String(e) }; }
    if (r && r.ok) { try { await autoWireAfterSetup(target); } catch (e) { logEvent("setup-autowire-error", { target, error: String(e) }); } }
    else if (wasManaged) { try { await startManagedVoice(setupManager.pythonBin()); } catch (_) {} }
    refreshSetupStatus();
    const err = r && r.error ? voiceProvider.redactPaths(String(r.error)) : null;
    const message = r && r.ok ? "Downloaded a fresh copy of the voice and restarted the voice engine. Try speaking again." : `Couldn't re-download the voice: ${err || "failed"}. Check your internet connection and try again.`;
    broadcast("setup-progress", { target, line: r && r.ok ? `✓ ${message}` : `⚠ ${message}`, done: true, ok: !!(r && r.ok) });
    logEvent(r && r.ok ? "voice-redownload-ok" : "voice-redownload-failed", { error: err, severity: r && r.ok ? "info" : "error" });
    return { ok: !!(r && r.ok), error: err || undefined, message };
  } catch (e) {
    return { ok: false, error: String(e), message: `Couldn't re-download the voice: ${voiceProvider.redactPaths(String(e))}` };
  } finally {
    voiceRedownloadInFlight = false;
  }
}
ipcMain.handle("voice:redownload", async () => redownloadVoice());
// OP-12: cheap connectivity check (GET /health on the voice address).
ipcMain.handle("voice:check", async () => { try { return await voiceProvider.checkConnection(); } catch (e) { return { ok: false, reachable: false, error: String(e), message: `Couldn't check the voice service: ${e}` }; } });

// ---- 🎤 talk to the AIs / 🔊 read their replies aloud (voice-ui.js) ------------------------------------------
// The control panel records (MediaRecorder) and sends the bytes here; the local voice shim turns them into words
// (/transcribe), and makes piper WAVs for read-aloud (/synthesize). When the shim isn't running but the voice
// engine is installed, the app starts it (without turning "Speak the butler's replies aloud" on). Logs carry
// codes and sizes only — never what was said or read.
const VOICE_FIX_SETUP = { action: "open-setup", label: "🧙 Set up the voice engine" };
let voiceStarting = null;      // the one start in flight
let voiceDownUntil = 0;        // after a failed start, read-aloud skips the shim for a while (instant fallback)
async function ensureVoiceShim(opts = {}) {
  let h = await voiceProvider.health({ timeoutMs: opts.timeoutMs || 1500 });
  if (h.ok) { voiceDownUntil = 0; return h; }
  if (opts.start === false) return h;
  if (Date.now() < voiceDownUntil && !opts.force) return h;
  const command = process.env.AUTOINJECTOR_VOICE_SPAWN || (state.setupStatus.voice ? setupManager.pythonBin() : "");
  if (!command) {
    voiceDownUntil = Date.now() + 30000;
    return { ok: false, error: "VOICE_NOT_INSTALLED", message: voiceProvider.explainError({ error: "VOICE_NOT_INSTALLED" }), fix: VOICE_FIX_SETUP };
  }
  if (!voiceStarting) {
    const wasEnabled = !!voiceProvider.getSettings().enabled;
    broadcast("voice-mic", { phase: "starting" });
    voiceStarting = startManagedVoice(command).then(() => {
      // starting the engine for the 🎤 must not switch on the butler's own talking
      if (!wasEnabled) voiceProvider.setSettings({ enabled: false });
    }).finally(() => { voiceStarting = null; });
  }
  try { await voiceStarting; } catch (_) {}
  h = await voiceProvider.health({ timeoutMs: 2500 });
  if (h.ok) { voiceDownUntil = 0; return h; }
  voiceDownUntil = Date.now() + 30000;
  const why = voiceProvider.status().lastStartError;
  return { ok: false, error: "VOICE_NOT_STARTED", message: `The voice engine didn't start${why ? ` (${voiceProvider.redactPaths(why).slice(0, 200)})` : ""}. Try once more; if it keeps happening, install it again from Setup Wizard → Installs → "Voice engine".`, fix: VOICE_FIX_SETUP };
}
ipcMain.handle("voice:transcribe", async (_evt, args = {}) => {
  const t0 = Date.now();
  const a = args && typeof args === "object" ? args : {};
  const audio = typeof a.audio === "string" ? a.audio : "";
  const mime = typeof a.mime === "string" ? a.mime : "audio/webm";
  if (!audio) { const r = await voiceProvider.transcribe("", { mime }); logEvent("voice-mic", { step: "no-audio" }); return r; }
  try {
    const h = await ensureVoiceShim({ force: true });
    if (!h.ok) { logEvent("voice-mic", { step: "no-engine", error: h.error, severity: "warning" }); return { ok: false, error: h.error, message: h.message, fix: h.fix || VOICE_FIX_SETUP }; }
    if (!h.stt) { logEvent("voice-mic", { step: "no-stt", severity: "warning" }); return { ok: false, error: "NO_STT", message: voiceProvider.explainError({ error: "NO_STT" }), fix: VOICE_FIX_SETUP }; }
    if (!h.stt_loaded) broadcast("voice-mic", { phase: h.stt_cached ? "loading" : "downloading", mb: Number(h.stt_mb) || 0 });
    const r = await voiceProvider.transcribe(audio, { mime });
    if (r.ok) logEvent("voice-mic", { step: "heard", chars: r.text.length, audioKB: Math.round(audio.length * 0.75 / 1024), ms: Date.now() - t0, device: r.device || null });
    else logEvent("voice-mic", { step: "failed", error: r.error, severity: "warning" });
    if (!r.ok && /^NO_STT$|^VOICE_NOT/.test(String(r.error))) r.fix = VOICE_FIX_SETUP;
    return r;
  } catch (e) {
    logEvent("voice-mic", { step: "error", error: String((e && e.message) || e).slice(0, 200), severity: "error" });
    return { ok: false, error: "ERROR", message: "Something went wrong while listening. Try the 🎤 again." };
  }
});
ipcMain.handle("voice:synthesize", async (_evt, args = {}) => {
  const a = args && typeof args === "object" ? args : {};
  const text = typeof a.text === "string" ? a.text : "";
  const who = typeof a.who === "string" && voiceRead.WHO.includes(a.who) ? a.who : "";
  if (!text.trim()) return { ok: false, error: "NEED_TEXT", message: "There was nothing to say." };
  try {
    // read-aloud never waits for an engine start: no shim -> the page's built-in voices, at once
    const h = await ensureVoiceShim({ start: false, timeoutMs: 700 });
    if (!h.ok) return { ok: false, error: "NO_SHIM", fallback: true, message: "Using this PC's built-in voices." };
    // which engine: ✨ Kokoro when switched on and ready, else piper, else the page's built-in voices
    let pick = voiceProvider.pickEngine(h, who, piperDefaults(), voiceCatalog.KOKORO.defaults);
    const askedKokoro = typeof a.kokoroVoice === "string" && voiceCatalog.kokoroVoiceOk(a.kokoroVoice);
    if (askedKokoro) { // ▶ a Kokoro voice in the picker: Kokoro even before it is switched on for everyone
      if (!h.kokoro_ready) return { ok: false, error: "NO_KOKORO", fallback: true, message: "The best-quality voice (Kokoro) isn't installed yet." };
      pick = { engine: "kokoro", kokoroVoice: a.kokoroVoice, device: voiceProvider.getSettings().kokoroDevice, voice: "" };
    } else if (typeof a.voice === "string" && a.voice) { // ▶ one piper voice: that voice, with piper
      if (!h.tts || !Number(h.piper_voices)) return { ok: false, error: "NO_TTS_MODEL", fallback: true, message: voiceProvider.explainError({ error: "NO_TTS_MODEL" }) };
      pick = { engine: "piper", voice: a.voice };
    }
    if (pick.engine === "none") return { ok: false, error: "NO_TTS_MODEL", fallback: true, message: voiceProvider.explainError({ error: "NO_TTS_MODEL" }) };
    const r = await voiceProvider.synthesize(text, { voice: pick.voice, engine: pick.engine, kokoroVoice: pick.kokoroVoice, device: pick.device });
    if (r.ok && r.fallbackFrom) {
      logEvent("voice-read", { step: "kokoro-fallback", error: r.kokoroError || null, severity: "warning" });
      r.message = "The best-quality voice (Kokoro) couldn't read this, so a piper voice read it.";
    }
    if (!r.ok) { r.fallback = true; logEvent("voice-read", { step: `${pick.engine}-failed`, error: r.error, severity: "warning" }); }
    return r;
  } catch (e) { return { ok: false, error: "ERROR", fallback: true, message: String((e && e.message) || e).slice(0, 200) }; }
});
// piper voice files in models/voice -> names; and a distinct default per speaker
function piperVoiceNames() {
  try { return fs.readdirSync(outputManager.modelsDir("voice")).filter((f) => /\.onnx$/i.test(f)).map((f) => f.replace(/\.onnx$/i, "")).sort(); } catch (_) { return []; }
}
function piperDefaults() { return voiceRead.defaultPiperVoices(piperVoiceNames()); }
ipcMain.handle("voice:piper-voices", async () => ({ ok: true, voices: piperVoiceNames(), defaults: piperDefaults() }));
// ---- 🔊 Better voices (voice-ui.js → voice-picker.js): recommended free piper voices, ⬇ download with progress /
// cancel / resume, ▶ sample, and the optional ✨ Kokoro install. Nothing here goes on the internet unless the user
// pressed a button (⬇, ▶ on a voice that isn't downloaded yet, or "Install best-quality voice").
const voiceDownloads = createVoiceDownloads({
  emit: (e) => broadcast("voice-download", e),
  log: (code, data) => logEvent(code, data),
});
function voiceDir() { return outputManager.modelsDir("voice"); }
function kokoroDir() { return path.join(voiceDir(), voiceCatalog.KOKORO.folder); }
function piperInstalled(v) {
  let dir; try { dir = voiceDir(); } catch (_) { return false; }
  return v.files.every((f) => !voiceDownloads.fileProblem(path.join(dir, f.name), { minBytes: f.minBytes, json: f.json }));
}
function kokoroModelInstalled() {
  let dir; try { dir = kokoroDir(); } catch (_) { return false; }
  return voiceCatalog.KOKORO.files.every((f) => !voiceDownloads.fileProblem(path.join(dir, f.name), { minBytes: f.minBytes }));
}
const kokoroJob = { running: false, step: "" };
async function voiceCatalogState() {
  const active = new Map(voiceDownloads.active().map((x) => [x.id, x]));
  let dir = ""; try { dir = voiceDir(); } catch (_) { dir = ""; }
  const voices = voiceCatalog.PIPER_VOICES.map((v) => ({
    id: v.id, label: v.label, gender: v.gender, lang: v.lang, langLabel: v.langLabel, quality: v.quality, bytes: v.bytes, suits: v.suits,
    installed: piperInstalled(v), downloading: active.has(v.id), partial: dir ? voiceDownloads.partial(dir, `${v.id}.onnx`) : 0,
  }));
  let h = null; try { h = await voiceProvider.health({ timeoutMs: 600 }); } catch (_) { h = null; }
  const settings = voiceProvider.getSettings();
  return {
    ok: true, voices, installedNames: piperVoiceNames(), defaults: piperDefaults(),
    kokoro: {
      approxMB: voiceCatalog.KOKORO.approxMB, voices: voiceCatalog.KOKORO.voices, defaults: voiceCatalog.KOKORO.defaults,
      model: kokoroModelInstalled(), pkg: h && h.ok ? !!h.kokoro : null, ready: !!(h && h.ok && h.kokoro_ready),
      installing: kokoroJob.running, step: kokoroJob.step, device: (h && h.kokoro_device) || "",
    },
    engine: settings.engine, kokoroDevice: settings.kokoroDevice, kokoroVoices: settings.kokoroVoices,
  };
}
ipcMain.handle("voice:catalog", async () => { try { return await voiceCatalogState(); } catch (e) { return { ok: false, error: String(e), voices: [] }; } });
ipcMain.handle("voice:download", async (_evt, args = {}) => {
  const id = String((args && args.id) || "");
  const v = voiceCatalog.piperVoice(id);
  if (!v) return { ok: false, error: "UNKNOWN_VOICE", message: "That voice isn't in the list." };
  const r = await voiceDownloads.start({ id, dir: () => voiceDir(), files: v.files });
  if (r.ok) refreshSetupStatus();
  delete r.paths;
  return r;
});
ipcMain.handle("voice:download-cancel", async (_evt, args = {}) => voiceDownloads.cancel(String((args && args.id) || "")));
// ▶ sample: an installed voice reads a line through the shim; one that isn't downloaded yet plays the short
// recording its makers published (~90 KB, fetched only because the user pressed ▶, never saved).
ipcMain.handle("voice:sample", async (_evt, args = {}) => {
  const id = String((args && args.id) || "");
  const v = voiceCatalog.piperVoice(id);
  if (!v) return { ok: false, error: "UNKNOWN_VOICE", message: "That voice isn't in the list." };
  const line = "Hello. This is how I sound when I read your chapters aloud.";
  if (piperInstalled(v)) {
    const h = await ensureVoiceShim({ start: false, timeoutMs: 700 });
    if (h.ok && h.tts) {
      const r = await voiceProvider.synthesize(line, { voice: id });
      if (r.ok) { logEvent("voice-sample", { id, from: "voice" }); return { ok: true, audio: r.audio, mime: r.mime, from: "voice" }; }
    }
  }
  const r = await voiceDownloads.fetchSmall(v.sample, 1024 * 1024);
  logEvent("voice-sample", { id, from: "sample", ok: !!r.ok, error: r.ok ? null : r.error });
  if (!r.ok) return { ok: false, error: r.error, message: "Couldn't fetch the sample (no internet?). Download the voice to hear it." };
  return { ok: true, audio: r.buffer.toString("base64"), mime: r.mime || "audio/mpeg", from: "sample" };
});
// ✨ Install the best-quality voice (Kokoro): the kokoro-onnx package into the voice engine's Python, then its two
// model files (~350 MB, resumable) into models/voice/kokoro, then a restart of the voice engine. Optional, never
// required anywhere: any failure leaves piper and the built-in voices working exactly as before.
// The Python to pip-install Kokoro into: the one the running voice shim reports (sys.executable — exact), else the
// one the app starts the shim with (voiceLaunchPython). -> { cmd, pre, from } or null
async function kokoroTargetPython() {
  let h = null;
  try { h = await voiceProvider.health({ timeoutMs: 1200 }); } catch (_) { h = null; }
  if (h && h.ok && typeof h.python === "string" && h.python.trim()) return { cmd: h.python.trim(), pre: [], from: "shim" };
  const spawnCmd = process.env.AUTOINJECTOR_VOICE_SPAWN || setupManager.pythonBin();
  const py = await voiceLaunchPython(spawnCmd);
  return py ? Object.assign({}, py, { from: "launch" }) : null;
}
async function installKokoro() {
  if (kokoroJob.running) return { ok: false, error: "ALREADY_RUNNING", message: "The best-quality voice is already being installed." };
  kokoroJob.running = true;
  const say = (phase, extra) => broadcast("voice-download", Object.assign({ id: "kokoro", phase }, extra || {}));
  try {
    logEvent("voice-kokoro-install", { step: "start" });
    kokoroJob.step = "package";
    // into the SAME Python the voice engine runs in: the one it reports when running, else the one the app starts it with
    const target = await kokoroTargetPython();
    if (!target) {
      const message = "Couldn't find the Python the voice engine uses. Install the voice engine first (Setup Wizard → Installs → \"Voice engine\"), then try again.";
      say("error", { message });
      return { ok: false, error: "NO_PYTHON", message };
    }
    logEvent("voice-kokoro-install", { step: "python", from: target.from });
    say("install", { message: "Step 1 of 2: installing the Kokoro engine into the voice engine (a few minutes)…" });
    let n = 0;
    const pip = await setupManager.pipInstall(voiceCatalog.KOKORO.packages, (line) => { if (++n % 3 === 0) say("install", { message: `Step 1 of 2: installing… ${String(line).replace(/\s+/g, " ").slice(0, 90)}` }); }, { python: target });
    if (!pip.ok) {
      const err = voiceProvider.redactPaths(String(pip.error || "")).slice(0, 200);
      logEvent("voice-kokoro-install", { step: "package-failed", severity: "warning" });
      say("error", { message: `Couldn't install the Kokoro engine: ${err}. Your other voices still work.` });
      return { ok: false, error: "PIP_FAILED", message: `Couldn't install the Kokoro engine: ${err}. Your other voices still work.` };
    }
    kokoroJob.step = "model";
    const r = await voiceDownloads.start({ id: "kokoro", dir: () => kokoroDir(), files: voiceCatalog.KOKORO.files });
    if (!r.ok) return r;
    kokoroJob.step = "restart";
    try { if (voiceProvider.status().managed) { voiceProvider.stopManaged(); await startManagedVoice(setupManager.pythonBin()); } } catch (_) {}
    // check it: the voice engine itself must now say Kokoro is there (start it if it isn't running)
    let h = null;
    try { h = await ensureVoiceShim({ force: true, timeoutMs: 2500 }); } catch (_) { h = null; }
    if (!h || !h.ok) {
      logEvent("voice-kokoro-install", { step: "done-unchecked", severity: "warning" });
      const message = "The best-quality voice is installed, but the voice engine isn't running so it couldn't be checked. It will be used once the voice engine starts.";
      say("done", { message });
      return { ok: true, unchecked: true, message };
    }
    if (!h.kokoro || !h.kokoro_ready) {
      const why = !h.kokoro ? "the voice engine still can't find the Kokoro engine (it may use a different Python)" : "the voice engine can't find Kokoro's voice file";
      logEvent("voice-kokoro-install", { step: "not-found", pkg: !!h.kokoro, model: !!h.kokoro_model, severity: "warning" });
      const message = `Installed, but ${why}. Your other voices still work. Restart AutoInjector and try Install again; if it keeps happening, reinstall the voice engine (Setup Wizard → Installs → "Voice engine").`;
      say("error", { message });
      return { ok: false, error: "KOKORO_NOT_FOUND", message };
    }
    logEvent("voice-kokoro-install", { step: "done" });
    say("done", { message: "The best-quality voice is installed. Tick \"Use it\" to switch it on." });
    return { ok: true, message: "The best-quality voice is installed." };
  } catch (e) {
    return { ok: false, error: "ERROR", message: `Couldn't install the best-quality voice: ${voiceProvider.redactPaths(String((e && e.message) || e)).slice(0, 200)}` };
  } finally { kokoroJob.running = false; kokoroJob.step = ""; }
}
ipcMain.handle("voice:kokoro-install", async () => installKokoro());
ipcMain.handle("voice:kokoro-cancel", async () => {
  if (kokoroJob.step === "model") return voiceDownloads.cancel("kokoro");
  return { ok: false, error: "CANT_CANCEL_NOW", message: kokoroJob.running ? "The engine part can't be stopped halfway; the download after it can." : "Nothing is being installed." };
});
// One AI's replies, oldest first, with a short preview each (no full text) …
ipcMain.handle("voice:replies", (_evt, args = {}) => {
  const site = args && typeof args === "object" ? args.site : args;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE", items: [], count: 0 };
  const items = voiceRead.replyList(state.transcript, site, { words: 10 });
  return { ok: true, site, count: items.length, items };
});
// … and one reply's full text by its id (for ▶︎ play).
ipcMain.handle("voice:reply-text", (_evt, args = {}) => {
  const id = Number(args && typeof args === "object" ? args.id : args);
  const t = Number.isFinite(id) ? state.transcript.find((x) => x && x.id === id) : null;
  if (!t || typeof t.text !== "string") return { ok: false, error: "NOT_FOUND", message: "That reply isn't in the conversation any more." };
  logEvent("voice-read", { step: "play", site: t.site, chars: t.text.length });
  return { ok: true, id: t.id, site: t.site, text: stripEnvelope(t.text) };
});

// Image generation (Stable Diffusion): status/config + a manual generate for the
// wizard's "Test" button. Config persists in the app state snapshot.
ipcMain.handle("image:status", () => ({ ok: true, ...imageProvider.status() }));
ipcMain.handle("image:configure", (_evt, patch) => {
  imageProvider.setSettings(patch || {});
  state.imageConfig = imageProvider.getSettings();
  saveStateDebounced();
  logEvent("image-config", { enabled: state.imageConfig.enabled, endpoint: state.imageConfig.endpoint });
  return { ok: true, ...imageProvider.status() };
});
ipcMain.handle("image:generate", async (_evt, { prompt, negativePrompt } = {}) => {
  const r = await imageProvider.generate(prompt, { negativePrompt });
  if (!r || !r.ok || !r.imageBase64) {
    // E09: pass the backend's real reason through, not just a bare code.
    return { ok: false, error: (r && (r.detail ? `${r.error}: ${r.detail}` : r.error)) || "FAILED", code: (r && r.code) || undefined, message: (r && r.message) || null, fix: (r && r.fix) || undefined };
  }
  try {
    // E09: save every image the batch produced; preview the first inline.
    const batch = Array.isArray(r.images) && r.images.length ? r.images : [r.imageBase64];
    const paths = [];
    for (let i = 0; i < batch.length; i++) {
      const buf = Buffer.from(batch[i], "base64");
      const sha = require("crypto").createHash("sha256").update(buf).digest("hex");
      const p = outputManager.saveBuffer(outputManager.imagesDir(), `img-${Date.now()}${batch.length > 1 ? `-${i + 1}` : ""}.png`, buf);
      paths.push(p);
      try { dbService.recordImage({ path: p, prompt, model: imageProvider.status().model, from: "wizard", sha256: sha }); } catch (_) {}
    }
    return { ok: true, path: paths[0], paths, count: paths.length, preview: `data:image/png;base64,${r.imageBase64}` };
  } catch (e) { return { ok: false, error: `SAVE_FAILED: ${e}` }; }
});

// ---- 🎨 Images tab: Stable Diffusion for real (sd-studio.js) ----------------
// Connect to whatever SD app the user runs (Forge / A1111 / reForge / SD.Next /
// ComfyUI), generate with checkpoints + LoRAs, the Model & LoRA library, and the
// character locks Akọwe's portraits/covers will use. All of it is optional: with
// no SD app running every call answers in plain words and nothing else breaks.
const sdLibraryMod = require("./sd-library");
const { createSdStudio } = require("./sd-studio");
let _sdLibrary = null;
function sdLibrary() {
  if (_sdLibrary) return _sdLibrary;
  _sdLibrary = sdLibraryMod.createLibrary({
    storePath: path.join(userDataDir(), "sd-library.json"),
    defaultFolders: () => {
      const out = [];
      // "stuff and thing": image/ (checkpoints), loras/ (+ lycoris/), vae/, embeddings/
      try { out.push(...outputManager.libraryFolders()); } catch (_) {}
      try { const pt = sdInstallerInst().portable(); if (pt) out.push({ path: pt.models, kind: "auto", source: "ComfyUI (installed by AutoInjector)" }); } catch (_) {}
      return out;
    },
    log: (t, d) => logEvent(t, d),
  });
  return _sdLibrary;
}
// ---- 🎨 ChatGPT as the second image engine (chatgpt-image.js) -----------------
// Types the request into the logged-in ChatGPT pane through sendTextTo (verified,
// retried), reads the page until the picture is finished, takes its bytes with the
// page's own session and saves it next to the SD pictures. One job at a time.
const chatImageMod = require("./chatgpt-image");
const CHAT_IMAGE_FETCH_TIMEOUT_MS = 120000;
function chatImageReady() {
  const p = akoweSiteProblem(CHAT_IMAGE_SITE);
  if (!p || p.code === "CHECKING") return { ready: true, code: p ? p.code : "OK" }; // not checked yet: the job's own page read decides
  return { ready: false, code: p.code, why: p.say };
}
async function chatImageRunPage(script) {
  const view = siteViews[CHAT_IMAGE_SITE];
  if (!view || !view.webContents || view.webContents.isDestroyed()) return { ok: false, error: "NO_VIEW" };
  const ms = /CHATIMG__ (fetch|convert) \*\//.test(script) ? CHAT_IMAGE_FETCH_TIMEOUT_MS : PAGE_SCRIPT_TIMEOUT_MS;
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, error: "SCRIPT_TIMEOUT" }), ms); });
  try {
    const r = await Promise.race([Promise.resolve(view.webContents.executeJavaScript(script, true)), timeout]);
    return r && typeof r === "object" ? r : { ok: false, error: "NO_RESULT" };
  } catch (e) { return { ok: false, error: "SCRIPT_FAILED" }; }
  finally { clearTimeout(timer); }
}
function chatImageSelectors() {
  const S = SITES[CHAT_IMAGE_SITE] || {};
  const ov = effectiveOverrides(CHAT_IMAGE_SITE);
  const pre = (sel, list) => (sel ? [sel] : []).concat(list || []);
  return { image: pre(ov.image, S.IMAGE_CANDIDATES), assistant: pre(ov.assistant, S.ASSISTANT_CANDIDATES), stop: pre(ov.stop, S.STOP_CANDIDATES), input: pre(ov.input, S.INPUT_CANDIDATES) };
}
let _chatImage = null;
function chatImage() {
  if (_chatImage) return _chatImage;
  let nativeImage = null;
  try { nativeImage = require("electron").nativeImage || null; } catch (_) { nativeImage = null; }
  _chatImage = chatImageMod.createChatGptImage({
    paneReady: () => chatImageReady(),
    send: (text, o) => sendTextTo(CHAT_IMAGE_SITE, text, null, { bridge: true, automatic: true, chatImage: true, cancelToken: o && o.cancelToken }),
    runPage: (script) => chatImageRunPage(script),
    selectors: () => chatImageSelectors(),
    hold: (on, info) => {
      if (on) chatImageHold = { since: Date.now(), job: info && info.job };
      else { chatImageHold = null; chatImageReleasedAt = Date.now(); }
      broadcast("chatgpt-image", { busy: !!on });
    },
    // Before the hold: a reply ChatGPT is still writing / owes (a relay, an Akọwe prompt) finishes and is captured first.
    prepare: async (token) => {
      const S0 = CHAT_IMAGE_SITE; const t0 = Date.now(); let logged = false;
      while (Date.now() - t0 < 180000 && !(token && token.cancelled)) {
        // chatImageWaiters: a message that waited for the previous picture goes in before the next picture starts.
        const busy = chatImageWaiters > 0 || Date.now() - chatImageWaiterLeftAt < 1500 || state.generating[S0] || state.stopShown[S0] || !!sendQueues[S0] || hasUncapturedReply(S0) || akoweAwaitingReply(S0);
        if (!busy) return;
        if (!logged) { logged = true; logEvent("chatgpt-image-waits", { note: "ChatGPT is still busy with another message — the picture request goes in after it" }); }
        await new Promise((r) => setTimeout(r, 250));
      }
    },
    makeWay: (token) => selfRepairMakeWay(CHAT_IMAGE_SITE, token),
    // One more read while the grace still holds the pane, so the finished turn is held, not nagged.
    afterJob: async () => {
      for (let i = 0; state.busy[CHAT_IMAGE_SITE] && i < 50; i++) await new Promise((r) => setTimeout(r, 40));
      try { await pollSite(CHAT_IMAGE_SITE); } catch (_) {}
      chatImageReleasedAt = 0; // the grace ends here: waiting messages for ChatGPT go in now, and their replies are normal replies again
    },
    newChat: () => selfRepairReload(CHAT_IMAGE_SITE, { home: true, why: "picture" }),
    fetchViaSession: async (url) => {
      const view = siteViews[CHAT_IMAGE_SITE];
      const ses = view && view.webContents && view.webContents.session;
      if (!ses || typeof ses.fetch !== "function") return { ok: false, error: "NO_SESSION_FETCH" };
      try {
        const r = await ses.fetch(url, { credentials: "include" });
        if (!r.ok) return { ok: false, error: `HTTP_${r.status}` };
        return { ok: true, buffer: Buffer.from(await r.arrayBuffer()), mime: r.headers.get("content-type") || "" };
      } catch (e) { return { ok: false, error: "SESSION_FETCH_FAILED", detail: String((e && e.message) || e).slice(0, 200) }; }
    },
    toPng: (buf) => {
      if (!nativeImage || typeof nativeImage.createFromBuffer !== "function") return null;
      try { const im = nativeImage.createFromBuffer(buf); return im && !im.isEmpty() ? im.toPNG() : null; } catch (_) { return null; }
    },
    imagesDir: () => outputManager.imagesDir(),
    recordImage: (e) => dbService.recordImage(e),
    log: (t, d) => logEvent(t, d),
    fileUrl: (p) => { try { return pathToFileURL(p).href; } catch (_) { return ""; } },
    options: {
      freshChatPerSeries: !!(state.chatImage && state.chatImage.freshChatPerSeries),
      timeoutMs: Number(process.env.AUTOINJECTOR_CHATIMG_TIMEOUT_MS) || undefined,
      pollMs: Number(process.env.AUTOINJECTOR_CHATIMG_POLL_MS) || undefined,
      textSettleMs: Number(process.env.AUTOINJECTOR_CHATIMG_SETTLE_MS) || undefined,
      noImageMs: Number(process.env.AUTOINJECTOR_CHATIMG_NOIMAGE_MS) || undefined,
    },
  });
  return _chatImage;
}
// ---- 💾 picture recipes + 🧑‍⚖️ the AI judge (sd-recipes.js, image-judge-service.js) --------------------------
let _sdRecipes = null;
function sdRecipes() {
  if (!_sdRecipes) _sdRecipes = require("./sd-recipes").createRecipeStore({ file: path.join(userDataDir(), "sd-recipes.json"), log: (t, d) => logEvent(t, d) });
  return _sdRecipes;
}
let _imageJudge = null;
function imageJudgeOllamaBases() {
  const out = [];
  if (process.env.AUTOINJECTOR_JUDGE_OLLAMA) out.push(process.env.AUTOINJECTOR_JUDGE_OLLAMA);
  try { const s = alfred.getSettings(); if (s && s.local && s.local.endpoint && /:\/\/(127\.0\.0\.1|localhost)/.test(s.local.endpoint)) out.push(String(s.local.endpoint).replace(/\/v1\/?$/, "")); } catch (_) {}
  try { const m = ollamaManager.managedStatus(); if (m && m.running && m.endpoint) out.push(String(m.endpoint).replace(/\/v1\/?$/, "")); } catch (_) {}
  if (!process.env.AUTOINJECTOR_JUDGE_OLLAMA) out.push(`http://${process.env.AUTOINJECTOR_OLLAMA_HOST || "127.0.0.1:11435"}`, "http://127.0.0.1:11434");
  return out;
}
// The three judges (Claude Code, a web pane, a local vision model) — shared by 🎨 pictures and 🎬 video (one order, one setting).
let _judgeAgents = null;
function judgeAgents() {
  if (_judgeAgents) return _judgeAgents;
  const JS = require("./image-judge-service");
  const settings = () => state.imageJudge || {};
  _judgeAgents = {
    "claude-code": require("./image-judge-cc").createClaudeCodeJudge({ log: (t, d) => logEvent(t, d) }),
    // a FRESH chat in the Claude (or ChatGPT) pane, the picture attached — never while Akọwe uses that pane
    pane: JS.createPaneJudge({
      site: () => (settings().paneSite === "chatgpt" ? "chatgpt" : "claude"),
      problem: (site) => {
        if (!state.enabled[site]) return { code: "TURNED_OFF", say: `the ${siteLabel(site)} pane is turned off` };
        if (akoweUsingPane(site)) return { code: "AKOWE_USING", say: `Akọwe is using the ${siteLabel(site)} pane for the book` };
        if (site === CHAT_IMAGE_SITE && chatImageHold) return { code: "AKOWE_USING", say: "ChatGPT is drawing a picture" };
        const p = akoweSiteProblem(site);
        return p && p.code !== "CHECKING" ? p : null;
      },
      ask: (site, text, o) => alfredAskPane(site, text, { attach: o && o.attach, attachCheck: settings().attachCheck !== false, freshChat: !!(o && o.freshChat), signal: o && o.signal, timeoutMs: Number(process.env.AUTOINJECTOR_JUDGE_PANE_MS) || 240000 }),
    }),
    local: JS.createOllamaJudge({ fetch: (...a) => fetch(...a), bases: imageJudgeOllamaBases, model: () => process.env.AUTOINJECTOR_JUDGE_OLLAMA_MODEL || "" }),
  };
  return _judgeAgents;
}
function imageJudge() {
  if (_imageJudge) return _imageJudge;
  const JS = require("./image-judge-service");
  _imageJudge = JS.createJudgeService({
    settings: () => state.imageJudge || {},
    readRecord: (p) => require("./sd-images").readRecord(p),
    updateRecord: (p, patch) => require("./sd-images").updateRecord(p, patch),
    log: (t, d) => logEvent(t, d),
    judges: judgeAgents(),
  });
  return _imageJudge;
}
// ---- 💳 OpenAI's paid image service as the third engine (openai-image.js) ------------------------------------
let _openaiImage = null;
function openaiImageKey() {
  const enc = state.openaiImage && state.openaiImage.keyEnc;
  if (!enc) return "";
  try { return secretStore.open(enc) || ""; } catch (_) { return ""; }
}
function openaiImage() {
  if (_openaiImage) return _openaiImage;
  _openaiImage = require("./openai-image").createOpenAiImage({
    key: () => openaiImageKey(),
    settings: () => state.openaiImage || {},
    usage: () => (state.openaiImage && state.openaiImage.usage) || null,
    addUse: (n, month) => {
      const u = state.openaiImage.usage && state.openaiImage.usage.month === month ? state.openaiImage.usage : { month, count: 0 };
      state.openaiImage.usage = { month, count: u.count + n };
      saveStateDebounced();
    },
    imagesDir: () => outputManager.imagesDir(),
    recordImage: (e) => dbService.recordImage(e),
    log: (t, d) => logEvent(t, d),
    fileUrl: (p) => { try { return pathToFileURL(p).href; } catch (_) { return ""; } },
  });
  return _openaiImage;
}
/** ⚙ OpenAI pictures: the settings (and the key: "" clears it; absent keeps it). The key is sealed before it is kept. */
function openaiImageSettings(patch) {
  const p = patch && typeof patch === "object" ? patch : {};
  const cur = state.openaiImage || {};
  const next = Object.assign(require("./openai-image").cleanSettings(Object.assign({}, cur, p)), { keyEnc: cur.keyEnc || null, usage: cur.usage || { month: "", count: 0 } });
  if (typeof p.key === "string") {
    const k = p.key.trim();
    if (k && !/^[\w-]{20,300}$/.test(k)) return { ok: false, error: "BAD_KEY", message: "That doesn't look like an OpenAI API key (it starts with sk- and has no spaces)." };
    next.keyEnc = k ? secretStore.seal(k) : null;
    if (k && !next.keyEnc) return { ok: false, error: "CANT_SEAL", message: "This PC can't store the key safely (Windows' protected storage isn't available)." };
  }
  state.openaiImage = next;
  saveStateDebounced();
  logEvent("openai-image-settings", { enabled: next.enabled, model: next.model, quality: next.quality, monthlyLimit: next.monthlyLimit, forBooks: next.forBooks, hasKey: !!next.keyEnc }); // never the key
  return Object.assign({ ok: true }, openaiImage().status());
}
let _sdStudio = null;
function sdStudio() {
  if (_sdStudio) return _sdStudio;
  _sdStudio = createSdStudio({
    chatgpt: chatImage(),
    openai: openaiImage(), // 💳 the paid engine: only when chosen, or for book pictures when "Use OpenAI for book pictures" is ticked
    persistChatgpt: (o) => { state.chatImage = { freshChatPerSeries: !!(o && o.freshChatPerSeries) }; saveStateDebounced(); },
    quality: state.sdQuality || {},
    persistQuality: (o) => { state.sdQuality = { bookCheckpoint: String((o && o.bookCheckpoint) || ""), bookRecipe: String((o && o.bookRecipe) || "") }; saveStateDebounced(); },
    // ♻ / 💾 / 🧑‍⚖️ / 🔁 (sd-record.js, sd-recipes.js, image-judge*.js, sd-improve.js)
    recipes: sdRecipes(),
    judge: imageJudge(),
    persistJudge: (s) => { state.imageJudge = s; saveStateDebounced(); },
    appVersion: () => { const b = buildInfo(); return `${b.version || ""}${b.commit ? ` (${String(b.commit).slice(0, 7)})` : ""}`.trim(); },
    onJudgeProgress: (e) => broadcast("sd-judge", e),
    applyToForm: (patch, how) => broadcast("sd-form-apply", { patch, how }),
    imageProvider,
    library: sdLibrary(),
    imagesDir: () => outputManager.imagesDir(),
    recordImage: (e) => dbService.recordImage(e),
    persist: () => { state.imageConfig = imageProvider.getSettings(); saveStateDebounced(); },
    log: (t, d) => logEvent(t, d),
    fileUrl: (p) => { try { return pathToFileURL(p).href; } catch (_) { return ""; } },
    workflowsDir: () => path.join(userDataDir(), "sd-workflows"),
    workflowFilesDir: () => outputManager.workflowsDir(), // "stuff and thing"/workflows: plain ComfyUI .json files
    canRestartWithModels: () => sdTargets().some((t) => t.supported && t.kind !== "comfy"),
  });
  return _sdStudio;
}
function sdSafe(fn) {
  return async (_evt, arg) => { try { return await fn(arg || {}); } catch (e) { logEvent("sd-ipc-error", { error: String((e && e.message) || e) }); return { ok: false, error: "INTERNAL", message: `Something went wrong: ${(e && e.message) || e}` }; } };
}
ipcMain.handle("sd:status", sdSafe(() => sdStudio().status()));
ipcMain.handle("sd:detect", sdSafe(() => sdStudio().detect()));
ipcMain.handle("sd:connect", sdSafe((a) => sdStudio().connect(a.url || "")));
ipcMain.handle("sd:lists", sdSafe(() => sdStudio().lists()));
ipcMain.handle("sd:settings", sdSafe((a) => sdStudio().settings(a.patch || {})));
ipcMain.handle("sd:generate", sdSafe((a) => sdStudio().generate(a, "images-tab")));
ipcMain.handle("sd:test", sdSafe(() => sdStudio().test()));
// A failure's one-click fix (result.actions, e.g. "Use Automatic VAE and retry"): apply it, retry once.
ipcMain.handle("sd:fix-retry", sdSafe((a) => sdStudio().fixAndRetry(a.fix, a.request || {}, "images-tab:fix")));
ipcMain.handle("sd:progress", sdSafe(() => sdStudio().progress()));
ipcMain.handle("sd:cancel", sdSafe(() => sdStudio().cancel()));
ipcMain.handle("sd:gallery", sdSafe((a) => sdStudio().gallery(a.limit)));
ipcMain.handle("sd:record", sdSafe((a) => sdStudio().record(a.path)));
ipcMain.handle("sd:open-images-folder", sdSafe(async () => { const err = await shell.openPath(outputManager.imagesDir()); return err ? { ok: false, error: err } : { ok: true }; }));
ipcMain.handle("sd:open-workflows-folder", sdSafe(async () => { const d = outputManager.workflowsDir(); const err = await shell.openPath(d); return err ? { ok: false, error: err } : { ok: true, path: d }; }));
ipcMain.handle("sd:open-ui", sdSafe(async () => { const b = imageProvider.status().base; if (!b) return { ok: false, error: "NO_ENDPOINT" }; await shell.openExternal(b); return { ok: true }; }));
ipcMain.handle("sd:show-file", sdSafe((a) => { if (a.path) shell.showItemInFolder(a.path); return { ok: true }; }));
// Everything beyond txt2img (sd-control.js / sd-workflows.js via sd-studio.js).
ipcMain.handle("sd:img2img", sdSafe((a) => sdStudio().img2img(a, "images-tab:img2img")));
ipcMain.handle("sd:inpaint", sdSafe((a) => sdStudio().inpaint(a, "images-tab:inpaint")));
ipcMain.handle("sd:upscale", sdSafe((a) => sdStudio().upscale(a, "images-tab:upscale")));
ipcMain.handle("sd:extras", sdSafe(() => sdStudio().extras()));
ipcMain.handle("sd:options-get", sdSafe((a) => sdStudio().optionsGet(a.keys)));
ipcMain.handle("sd:options-set", sdSafe((a) => sdStudio().optionsSet(a.options || {})));
ipcMain.handle("sd:interrupt", sdSafe(() => sdStudio().interrupt()));
ipcMain.handle("sd:skip", sdSafe(() => sdStudio().skip()));
ipcMain.handle("sd:refresh", sdSafe((a) => sdStudio().refresh(a.what)));
ipcMain.handle("sd:memory", sdSafe(() => sdStudio().memory()));
ipcMain.handle("sd:workflows", sdSafe(() => sdStudio().workflowsList()));
ipcMain.handle("sd:workflow-get", sdSafe((a) => sdStudio().workflowGet(a.id)));
ipcMain.handle("sd:workflow-save", sdSafe((a) => sdStudio().workflowSave(a.workflow || {})));
ipcMain.handle("sd:workflow-delete", sdSafe((a) => sdStudio().workflowDelete(a.id)));
ipcMain.handle("sd:workflow-run", sdSafe((a) => sdStudio().runWorkflow(a, "images-tab:workflow")));
// 🎨 Both engines (Stable Diffusion / ChatGPT / Auto) + reference views and sheets — the same path as POST /image/request.
ipcMain.handle("sd:request", sdSafe((a) => sdStudio().requestFrom(a, "images-tab")));
ipcMain.handle("sd:quality", sdSafe((a) => sdStudio().quality(a && Object.keys(a).length ? a : null)));
ipcMain.handle("sd:chatgpt-status", sdSafe(() => sdStudio().chatgptStatus()));
ipcMain.handle("sd:openai-status", sdSafe(() => sdStudio().openaiStatus()));
ipcMain.handle("sd:openai-settings", sdSafe((a) => openaiImageSettings(a)));
ipcMain.handle("sd:openai-check", sdSafe(() => openaiImage().checkKey()));
ipcMain.handle("sd:chatgpt-cancel", sdSafe(() => sdStudio().chatgptCancel()));
ipcMain.handle("sd:chatgpt-settings", sdSafe((a) => sdStudio().chatgptSettings({ freshChatPerSeries: a.freshChatPerSeries, timeoutMs: a.timeoutMs })));
// ♻ Remake exactly · 💾 recipes · 🧑‍⚖️ judge · 🔁 Make it better · Make 4 and pick the best · the form for Alfred
ipcMain.handle("sd:remake", sdSafe((a) => sdStudio().remake(a.path, "images-tab:remake")));
ipcMain.handle("sd:recipes", sdSafe((a) => sdStudio().recipesOp(a.op, a)));
ipcMain.handle("sd:judge", sdSafe((a) => sdStudio().judgeImage(a.path, { only: a.judge || undefined })));
ipcMain.handle("sd:improve", sdSafe((a) => sdStudio().improve(a.path, { rounds: a.rounds, from: "images-tab:improve" })));
ipcMain.handle("sd:improve-stop", sdSafe(() => sdStudio().improveStop()));
ipcMain.handle("sd:make-best", sdSafe((a) => sdStudio().makeBest(a.request || {}, { count: a.count, from: "images-tab:best" })));
ipcMain.handle("sd:judge-status", sdSafe(() => sdStudio().judgeStatus()));
ipcMain.handle("sd:judge-settings", sdSafe((a) => sdStudio().judgeSettings(a && Object.keys(a).length ? a : null)));
ipcMain.handle("sd:form-report", sdSafe((a) => sdStudio().formReport(a.form)));
ipcMain.handle("sd:capabilities", sdSafe(() => sdApiMod.get() ? sdApiMod.get().capabilities() : { ok: false, error: "NOT_WIRED" }));
ipcMain.handle("sdlib:list", sdSafe((a) => sdStudio().libList(a.filters || {})));
ipcMain.handle("sdlib:scan", sdSafe(() => sdStudio().libScan()));
ipcMain.handle("sdlib:update", sdSafe((a) => sdLibrary().update(a.id, a.patch || {})));
ipcMain.handle("sdlib:folders", sdSafe(() => ({ ok: true, folders: sdLibrary().folders() })));
ipcMain.handle("sdlib:add-folder", sdSafe(async (a) => {
  let p = a.path;
  if (!p) {
    const r = await dialog.showOpenDialog(win || undefined, { title: "Add a models folder (Stability Matrix Data\\Models, a WebUI or ComfyUI folder, or a Lora folder)", properties: ["openDirectory"] });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, error: "CANCELLED" };
    p = r.filePaths[0];
  }
  return sdLibrary().addFolder(p, a.kind);
}));
ipcMain.handle("sdlib:remove-folder", sdSafe((a) => sdLibrary().removeFolder(a.path)));
ipcMain.handle("sdlib:collection", sdSafe((a) => {
  const L = sdLibrary();
  if (a.op === "add") return L.addCollection(a.name);
  if (a.op === "rename") return L.renameCollection(a.name, a.to);
  if (a.op === "delete") return L.deleteCollection(a.name);
  return { ok: false, error: "BAD_OP" };
}));
ipcMain.handle("sdlib:locks", sdSafe(() => sdLibrary().listLocks()));
ipcMain.handle("sdlib:save-lock", sdSafe((a) => sdLibrary().saveLock(a.lock || {})));
ipcMain.handle("sdlib:delete-lock", sdSafe((a) => sdLibrary().deleteLock(a.id)));
ipcMain.handle("sdlib:check", sdSafe((a) => Object.assign({ ok: true }, sdLibrary().checkLoras(a.loras || [], a.checkpoint || ""))));

// ---- 🎨 Stable Diffusion that installs and runs from inside AutoInjector ------
// sd-runner.js starts a Stability Matrix package (Forge / reForge / A1111 / SD.Next /
// ComfyUI) or our own ComfyUI portable as a managed child process (like Akọwe's
// server); sd-installer.js downloads the official ComfyUI portable. Off unless asked.
const sdRunnerMod = require("./sd-runner");
const sdInstallerMod = require("./sd-installer");
const sdApiMod = require("./sd-api");
function sdLogFile() { return path.join(userDataDir(), "logs", "stable-diffusion.log"); }
let _sdRunner = null;
function sdRunner() {
  if (_sdRunner) return _sdRunner;
  let lastPhase = null;
  _sdRunner = sdRunnerMod.createSdRunner({
    logFile: sdLogFile(),
    // What each install refused on its command line (argparse), so the next start leaves it out (sd-launch-guard.js).
    launchMemoryFile: path.join(userDataDir(), "sd-launch-memory.json"),
    logger: (k, d) => logEvent(k, d),
    // The crash tail hides the home folder / secrets the same way the log extract does.
    redaction: () => extractRedaction(),
    // Start pressed while ⬇ Install is still downloading / unpacking → it waits, then starts by itself.
    installing: () => { const s = sdInstallerInst().status(); return !!s.busy && (s.phase === "downloading" || s.phase === "extracting"); },
    refreshTarget: (old) => { const list = sdTargets(); return list.find((x) => old && x.id === old.id) || list.find((x) => x.portable) || list.find((x) => x.supported) || old; },
    gpu: () => sdInstallerInst().gpu(), // filled by the installer's GPU check (sdStart starts one in the background)
    otherBuild: () => sdInstallerInst().otherBuild(),
    onChange: (st) => {
      broadcast("sd-runner", st);
      // When it comes up, point the image module at it (once per start).
      if (st.phase === "running" && lastPhase !== "running" && st.base) sdStudio().connect(st.base).then((r) => broadcast("sd-connected", { ok: r.ok, message: r.message, status: r.status })).catch(() => {});
      lastPhase = st.phase;
    },
  });
  return _sdRunner;
}
let _sdInstaller = null;
let comfyChoice = null;
function sdInstallerInst() {
  if (_sdInstaller) return _sdInstaller;
  // 📁 ComfyUI lives inside "stuff and thing" (apps/comfyui); one installed before the tidy-up keeps working where it is.
  try { comfyChoice = foldersMod.pickComfyHome({ stuffDir: outputManager.root() || path.join(contentBaseFolder(), "stuff and thing"), legacyHome: sdInstallerMod.defaultHome(), envHome: process.env.AUTOINJECTOR_SD_HOME || null }); } catch (_) { comfyChoice = { home: process.env.AUTOINJECTOR_SD_HOME || sdInstallerMod.defaultHome(), where: "legacy" }; }
  logEvent("comfy-home", { where: comfyChoice.where });
  let lastPhase = null;
  _sdInstaller = sdInstallerMod.createInstaller({ home: comfyChoice.home, log: (k, d) => logEvent(k, d), stuffModels: () => outputManager.modelsRoot(), onChange: (st) => {
    broadcast("sd-install", st);
    // A Start pressed during the install starts now (or says the install stopped).
    if (st.phase !== lastPhase && _sdRunner && _sdRunner.status().phase === "waiting") {
      if (st.phase === "installed") _sdRunner.installFinished(true).catch(() => {});
      else if (st.phase === "failed" || st.phase === "paused") _sdRunner.installFinished(false).catch(() => {});
    }
    lastPhase = st.phase;
  } });
  return _sdInstaller;
}
function sdTargets() {
  try { return sdRunnerMod.targets({ portableHome: sdInstallerInst().home }); } catch (e) { logEvent("sd-targets-error", { error: String(e) }); return []; }
}
function sdTargetsPublic() {
  return {
    ok: true,
    targets: sdTargets().map((t) => ({ id: t.id, label: t.label, displayName: t.displayName, kind: t.kind, source: t.source, supported: t.supported, hasPython: !!t.python, dir: t.dir })),
    runner: sdRunner().status(), install: sdInstallerInst().status(), startWithApp: !!state.sdManaged.startWithApp, targetId: state.sdManaged.targetId || "",
    platform: process.platform,
  };
}
// so: { cpu } — "Start on the processor (slow, but works on any PC)".
async function sdStart(targetId, so = {}) {
  const r = sdRunner();
  const list = sdTargets();
  const t = list.find((x) => x.id === targetId) || list.find((x) => x.id === state.sdManaged.targetId && x.supported) || list.find((x) => x.supported);
  const installing = (() => { try { const s = sdInstallerInst().status(); return !!s.busy && (s.phase === "downloading" || s.phase === "extracting"); } catch (_) { return false; } })();
  if (!t && !installing) return Object.assign({ ok: false, error: "NO_TARGET", message: "No Stable Diffusion app was found to start. Press ⬇ Install Stable Diffusion, or add Forge / ComfyUI in Stability Matrix." }, { runner: r.status() });
  if (t && state.sdManaged.targetId !== t.id) { state.sdManaged.targetId = t.id; saveStateDebounced(); }
  // Know the graphics card before a crash needs explaining (nvidia-smi / WMI, in the background).
  if (t && t.portable && process.env.AUTOINJECTOR_SD_GPU_CHECK !== "0") { try { if (!sdInstallerInst().gpu()) sdInstallerInst().check().catch(() => {}); } catch (_) {} }
  // Already starting: the runner hands back the same start (no second start sequence).
  if (!r.isBusy()) {
    // Switching to the processor while our own GPU start is running: stop that one first.
    if (so.cpu && r.status().phase === "running" && r.status().owned) await r.stop();
    logEvent("sd-runner-begin", Object.assign({ target: t ? t.kind : null, source: t ? t.source : null }, so.cpu ? { cpu: true } : {}));
  }
  // ComfyUI: make sure it reads "stuff and thing" too (extra_model_paths.yaml, our own section only).
  if (t && t.kind === "comfy") comfyUseStuffFor(t);
  // Forge / A1111 / SD.Next: the "stuff and thing" model folders that have files go on its command line
  // (only the options that program understands — sd-runner reads its argument list; your own options win).
  const st = await r.start(t || null, Object.assign(so.cpu ? { cpu: true } : {}, { modelDirs: stuffModelDirs() }));
  const out = { ok: st.phase === "running", runner: st, message: st.message };
  if (st.alreadyStarting) out.alreadyStarting = true;
  if (st.phase === "waiting") { out.waiting = true; out.error = "INSTALLING"; }
  else if (st.phase !== "running" && st.error) { out.error = st.error; if (st.fix) out.fix = st.fix; if (st.actions && st.actions.length) out.actions = st.actions; }
  return out;
}
// "Use the other ComfyUI build": switch to it (or download it next to the first one, sharing the models), then start it.
async function sdUseOtherBuild() {
  const r = sdRunner();
  if (r.isBusy()) return { ok: false, error: "BUSY", message: "Stable Diffusion is starting right now — wait until it is running or has stopped.", runner: r.status() };
  if (r.status().owned && r.status().phase === "running") await r.stop();
  logEvent("sd-other-build", { from: sdInstallerInst().currentBuild() || null });
  const res = await sdInstallerInst().useOtherBuild({ ignoreSpace: false });
  if (!res || !res.ok) return Object.assign({ runner: r.status() }, res || { ok: false });
  try { sdLibrary().scan(); } catch (_) {}
  const st = await sdStart("portable:comfyui");
  return Object.assign({ build: res.build, switched: !!res.switched, installed: !res.switched }, st);
}
// Forge connected but with NO picture model: (re)start it through the Stability Matrix package with
// --ckpt-dir "<the folder the library found the user's models in>". Only what AutoInjector started can be restarted.
async function sdRestartWithModels() {
  const h = sdStudio().modelHelp();
  // "stuff and thing" first: when its image/ folder has checkpoints, Forge gets ALL its model folders;
  // else the folder the library found the user's checkpoints in (e.g. Stability Matrix's Data/Models/StableDiffusion).
  const dirs = stuffModelDirs();
  const ckptDir = dirs.image || h.ckptDir;
  if (!ckptDir) return { ok: false, error: "NO_MODELS_FOUND", message: h.fix };
  const r = sdRunner();
  const st = r.status();
  if (r.isBusy()) return { ok: false, error: "BUSY", message: "Stable Diffusion is starting right now — wait until it is running or has stopped.", runner: st };
  if (st.phase === "running" && !st.owned) return { ok: false, error: "NOT_STARTED_HERE", message: `${h.label} was started outside AutoInjector (in Stability Matrix or by hand), so AutoInjector can't restart it. Close it there and press this again — or add  ${h.launchArg}  to its Launch Options in Stability Matrix and relaunch it.`, runner: st };
  const list = sdTargets().filter((t) => t.supported && t.kind !== "comfy");
  const t = list.find((x) => st.target && x.id === st.target.id) || list.find((x) => x.id === state.sdManaged.targetId) || list[0];
  if (!t) return { ok: false, error: "NO_TARGET", message: h.fix };
  logEvent("sd-restart-with-models", { target: t.kind, files: h.files, stuff: Object.keys(dirs) });
  if (st.owned && st.phase === "running") await r.stop();
  const s2 = await r.start(t, { modelDirs: dirs, ckptDir: dirs.image ? "" : h.ckptDir });
  if (s2.phase !== "running") return { ok: false, error: s2.error || "NOT_RUNNING", message: s2.message || `${t.label} did not start.`, runner: s2 };
  try { await sdStudio().connect(s2.base); } catch (_) {}
  const mc = await sdStudio().modelCheck();
  return mc.noModels
    ? { ok: false, error: "NO_MODEL", message: `${t.label} restarted with ${ckptDir}, but it still lists no picture model. ${mc.fix || ""}`.trim(), runner: s2 }
    : { ok: true, message: `✔ ${t.label} restarted with your models (${mc.checkpoints} found).`, runner: s2, checkpoints: mc.checkpoints };
}
ipcMain.handle("sd:restart-with-models", sdSafe(() => sdRestartWithModels()));
// The "stuff and thing" model folders that hold files → { image, loras, vae, … } (sd-runner passes them to Forge & co).
function stuffModelDirs() { try { return outputManager.modelDirsWithFiles(); } catch (_) { return {}; } }
// The folder with ComfyUI's main.py for a ComfyUI target (the app's portable: <root>/ComfyUI; Stability Matrix: the package).
function comfyDirOf(t) { if (!t || t.kind !== "comfy" || !t.dir) return null; const d = t.portable ? path.join(t.dir, "ComfyUI") : t.dir; return fs.existsSync(path.join(d, "main.py")) ? d : null; }
function comfyUseStuffFor(t) {
  const d = comfyDirOf(t);
  if (!d) return { ok: false, error: "NO_COMFY", message: "That ComfyUI's folder was not found." };
  let root = null; try { root = outputManager.modelsRoot(); } catch (_) {}
  const r = sdInstallerMod.writeExtraModelPaths(d, root, { log: (k, x) => logEvent(k, Object.assign({ source: t.source }, x)) });
  return Object.assign({ target: t.displayName || t.label, source: t.source }, r);
}
// "Let ComfyUI use my models": the app's own ComfyUI and every Stability Matrix ComfyUI (or the one with id) get the
// "autoinjector_stuff:" section in extra_model_paths.yaml. Their other sections (Stability Matrix's own) are kept.
ipcMain.handle("sd:comfy-use-stuff", sdSafe((a) => {
  const list = sdTargets().filter((t) => t.kind === "comfy" && (!a.id || t.id === a.id));
  if (!list.length) return { ok: false, error: "NO_COMFY", message: a.id ? "That ComfyUI was not found." : "No ComfyUI was found (neither AutoInjector's own nor one in Stability Matrix)." };
  const results = list.map((t) => comfyUseStuffFor(t));
  const okN = results.filter((r) => r.ok).length;
  return { ok: okN > 0, results, message: okN ? `✔ ${results.filter((r) => r.ok).map((r) => r.target).join(", ")} ${okN === 1 ? "now uses" : "now use"} the models in "stuff and thing" (restart ComfyUI if it is running).` : (results[0] && results[0].message) || "It didn't work." };
}));
ipcMain.handle("sd:model-check", sdSafe(() => sdStudio().modelCheck()));
ipcMain.handle("sd:targets", sdSafe(() => sdTargetsPublic()));
ipcMain.handle("sd:start", sdSafe((a) => sdStart(a.id)));
ipcMain.handle("sd:start-cpu", sdSafe((a) => sdStart(a && a.id, { cpu: true })));
ipcMain.handle("sd:use-other-build", sdSafe(() => sdUseOtherBuild()));
ipcMain.handle("sd:stop", sdSafe(async () => ({ ok: true, runner: await sdRunner().stop() })));
ipcMain.handle("sd:open-log", sdSafe(async () => { const f = sdLogFile(); try { fs.mkdirSync(path.dirname(f), { recursive: true }); if (!fs.existsSync(f)) fs.writeFileSync(f, ""); } catch (_) {} const err = await shell.openPath(f); return err ? { ok: false, error: err } : { ok: true }; }));
ipcMain.handle("sd:set-autostart", sdSafe((a) => { state.sdManaged.startWithApp = !!a.on; saveStateDebounced(); logEvent("sd-autostart", { on: !!a.on }); return sdTargetsPublic(); }));
ipcMain.handle("sd:install-check", sdSafe(() => sdInstallerInst().check()));
ipcMain.handle("sd:install", sdSafe(async (a) => { const r = await sdInstallerInst().install({ build: a.build, ignoreSpace: !!a.ignoreSpace }); if (r && r.ok) { try { sdLibrary().scan(); } catch (_) {} } return r; }));
ipcMain.handle("sd:install-model", sdSafe(async (a) => { const r = await sdInstallerInst().downloadModel(a.id); if (r && r.ok) { try { sdLibrary().scan(); } catch (_) {} } return r; }));
ipcMain.handle("sd:install-cancel", sdSafe(() => sdInstallerInst().cancel()));
ipcMain.handle("sd:open-install-folder", sdSafe(async () => { const h = sdInstallerInst().home; try { fs.mkdirSync(h, { recursive: true }); } catch (_) {} const err = await shell.openPath(h); return err ? { ok: false, error: err } : { ok: true }; }));
// ---- 🧩 Add-ons (extensions) for Forge / A1111 / SD.Next, custom nodes for ComfyUI (sd-addons.js) ----------
// Where they go: the folder the person chose (remembered in state.sdManaged.addonsDir), else the package
// AutoInjector started, else the Stability Matrix packages the runner finds. Files are only placed (git clone
// --depth 1, or the repo's zip when there is no git); Forge sets an add-on up itself on its next start.
const sdAddonsMod = require("./sd-addons");
const sdControlMod = require("./sd-control");
function sdAddonsConnection() { try { const s = imageProvider.status(); return s.enabled && s.endpoint ? { base: s.base, backend: s.backend, label: s.label } : {}; } catch (_) { return {}; } }
function sdAddonsInstall() {
  let runner = null; try { runner = _sdRunner ? _sdRunner.status() : null; } catch (_) {}
  return sdAddonsMod.resolveInstall({ chosen: state.sdManaged.addonsDir || "", runner, targets: sdTargets(), connected: sdAddonsConnection(), targetId: state.sdManaged.targetId || "" });
}
function sdAddonsGit() {
  let libs = []; try { libs = sdLibraryMod.findStabilityMatrix(); } catch (_) {}
  return sdAddonsMod.findGit({ libraries: libs });
}
let _sdAddons = null;
function sdAddons() {
  if (_sdAddons) return _sdAddons;
  _sdAddons = sdAddonsMod.createAddonManager({
    resolve: () => sdAddonsInstall(), connection: () => sdAddonsConnection(), git: () => sdAddonsGit(), getJson: require("./sd-backends").getJson,
    download: (url, dest, o) => sdInstallerMod.download(url, dest, Object.assign({ maxTries: 3, againText: "Press Install again" }, o || {})),
    log: (k, d) => logEvent(k, d), onProgress: (p) => broadcast("sd-addons", p),
  });
  return _sdAddons;
}
async function sdAddonsOverview() {
  const c = sdAddonsConnection();
  if (c.base) { try { sdControlMod.clearCache(c.base); } catch (_) {} }
  const ov = await sdAddons().overview();
  const rs = _sdRunner ? _sdRunner.status() : null;
  // "🔁 Restart Forge now" works when AutoInjector started it; else the person restarts it in Stability Matrix.
  ov.canRestart = !!(rs && rs.owned && rs.phase === "running");
  ov.git = !!sdAddonsGit();
  ov.busy = sdAddons().busy();
  return ov;
}
// Restart the SD app so it loads new add-ons. Only what AutoInjector started can be restarted from here.
async function sdAddonsRestart() {
  const r = sdRunner();
  const st = r.status();
  const label = (sdAddonsConnection().label) || (st.target && st.target.label) || "Forge";
  if (r.isBusy()) return { ok: false, error: "BUSY", message: `${label} is starting right now — wait until it is running.`, runner: st };
  if (!(st.owned && st.phase === "running" && st.target)) {
    return { ok: false, error: "NOT_STARTED_HERE", message: `${label} was started outside AutoInjector (in Stability Matrix or by hand), so restart it there: in Stability Matrix press Stop on ${label}, then Launch. When it is back, press ↻ Check again here.`, runner: st };
  }
  logEvent("sd-addons-restart", { target: st.target.kind });
  await r.stop();
  const s2 = await sdStart(st.target.id);
  if (!s2.ok) return Object.assign({ ok: false, error: s2.error || "NOT_RUNNING", message: s2.message || `${label} did not start again.` }, { runner: s2.runner });
  try { await sdStudio().connect(s2.runner.base); } catch (_) {}
  try { sdControlMod.clearCache(s2.runner.base); } catch (_) {}
  const ov = await sdAddonsOverview();
  return { ok: true, message: `✔ ${label} restarted.${ov.restartNeeded ? " Some add-ons still aren't loaded — open its log (⚙ Start & install → 📄 Open log) to see why." : " The new add-ons are loaded."}`, overview: ov, runner: s2.runner };
}
// "Open Forge's own Extensions page": the WebUI in an in-app window, its Extensions tab clicked once it has drawn.
let _sdAddonsWin = null;
const SD_EXT_TAB_JS = (word) => `new Promise((resolve) => {
  const t0 = Date.now();
  (function look() {
    const want = ${JSON.stringify(word)};
    const btns = [...document.querySelectorAll('#tabs .tab-nav button, .tab-nav button, [role=tab], button')];
    const b = btns.find((x) => (x.textContent || '').trim().toLowerCase() === want.toLowerCase());
    if (b) { b.click(); return resolve(true); }
    if (Date.now() - t0 > 45000) return resolve(false);
    setTimeout(look, 500);
  })();
})`;
async function sdAddonsOpenPage() {
  const c = sdAddonsConnection();
  if (!c.base) return { ok: false, error: "NO_ENDPOINT", message: "Connect to your SD app first (🔍 Find my SD app)." };
  const comfy = c.backend === "comfy";
  const word = comfy ? "Manager" : "Extensions";
  const { BrowserWindow } = require("electron");
  let origin = ""; try { origin = new URL(c.base).origin; } catch (_) {}
  if (!_sdAddonsWin || _sdAddonsWin.isDestroyed()) {
    _sdAddonsWin = new BrowserWindow({ width: 1280, height: 900, autoHideMenuBar: true, title: `${c.label || "Stable Diffusion"} — ${comfy ? "Manager" : "Extensions"}`,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, partition: "sd-webui" } });
    const wc = _sdAddonsWin.webContents;
    const outside = (u) => { try { const x = new URL(u); if (x.origin === origin) return false; if (["http:", "https:"].includes(x.protocol)) shell.openExternal(u); } catch (_) {} return true; };
    wc.setWindowOpenHandler(({ url }) => { if (!outside(url)) return { action: "allow" }; return { action: "deny" }; });
    wc.on("will-navigate", (e, u) => { if (outside(u)) e.preventDefault(); });
    _sdAddonsWin.on("closed", () => { _sdAddonsWin = null; });
  } else _sdAddonsWin.focus();
  logEvent("sd-addons-open-page", { backend: c.backend || "" });
  try { await _sdAddonsWin.loadURL(c.base); } catch (e) { return { ok: false, error: "LOAD_FAILED", message: `${c.label || "The SD app"}'s page didn't open (${(e && e.code) || e}). Is it still running?` }; }
  let clicked = false;
  try { clicked = !!(await _sdAddonsWin.webContents.executeJavaScript(SD_EXT_TAB_JS(word), true)); } catch (_) {}
  return { ok: true, clicked, message: clicked ? `Opened ${c.label || "the SD app"}'s ${word} page.` : `Opened ${c.label || "the SD app"} — click its “${word}” tab at the top.${comfy ? " (ComfyUI shows a Manager button only when ComfyUI-Manager is installed.)" : ""}` };
}
ipcMain.handle("sd:addons", sdSafe(() => sdAddonsOverview()));
ipcMain.handle("sd:addons-install", sdSafe(async (a) => { const r = await sdAddons().install({ id: a.id || undefined, url: a.id ? undefined : a.url }); return Object.assign(r, { overview: await sdAddonsOverview() }); }));
ipcMain.handle("sd:addons-update", sdSafe(async (a) => { const r = await sdAddons().update(String(a.name || "")); return Object.assign(r, { overview: await sdAddonsOverview() }); }));
ipcMain.handle("sd:addons-remove", sdSafe(async (a) => { const r = await sdAddons().remove(String(a.name || "")); return Object.assign(r, { overview: await sdAddonsOverview() }); }));
ipcMain.handle("sd:addons-restart", sdSafe(() => sdAddonsRestart()));
ipcMain.handle("sd:addons-open-page", sdSafe(() => sdAddonsOpenPage()));
// Point AutoInjector at the app's folder (a folder picker; a.path skips it), remembered. a.forget: back to "find it".
ipcMain.handle("sd:addons-folder", sdSafe(async (a) => {
  if (a.forget) { state.sdManaged.addonsDir = ""; saveStateDebounced(); return Object.assign({ ok: true }, { overview: await sdAddonsOverview() }); }
  let p = a.path;
  if (!p) {
    const r = await dialog.showOpenDialog(win || undefined, { title: "Choose your Stable Diffusion app's folder (the one with launch.py — in Stability Matrix: Data\\Packages\\stable-diffusion-webui-forge)", properties: ["openDirectory"] });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, error: "CANCELLED" };
    p = r.filePaths[0];
  }
  const x = sdAddonsMod.inspectFolder(p);
  if (!x.ok) return Object.assign(x, { message: `${x.message}${x.hint ? ` ${x.hint}` : ""}` });
  state.sdManaged.addonsDir = x.dir; saveStateDebounced();
  logEvent("sd-addons-folder", { kind: x.kind });
  return { ok: true, dir: x.dir, kind: x.kind, label: x.label, message: `✔ AutoInjector will put add-ons into ${x.label} at ${x.dir}.`, overview: await sdAddonsOverview() };
}));
ipcMain.handle("sd:addons-open-folder", sdSafe(async () => {
  const i = sdAddonsInstall();
  if (!i.ok) return i;
  try { fs.mkdirSync(i.extDir, { recursive: true }); } catch (_) {}
  const e = await shell.openPath(i.extDir); return e ? { ok: false, error: e } : { ok: true, path: i.extDir };
}));

// The module API for Alfred and other callers in the main process (docs: STABLE_DIFFUSION_PLAN.md).
sdApiMod.register(sdApiMod.createImagesApi({
  // The whole studio, created on first use (every method: generate, img2img, inpaint, upscale, options, workflows, …).
  studio: new Proxy({}, { get: (_t, k) => { const s = sdStudio(); const v = s[k]; return typeof v === "function" ? v.bind(s) : v; }, has: (_t, k) => k in sdStudio() }),
  library: { list: (f) => sdLibrary().list(f), get: (id) => sdLibrary().get(id), getLock: (n) => sdLibrary().getLock(n), listLocks: () => sdLibrary().listLocks(), scan: () => sdLibrary().scan() },
  runner: () => sdRunner(), installer: () => sdInstallerInst(),
  targets: () => sdTargetsPublic(), start: (id) => sdStart(id), stop: async () => ({ ok: true, runner: await sdRunner().stop() }),
}));

// ---- 🎬 Video: Wan models on the same ComfyUI as 🎨 Images (video-studio.js) ----------------
// The engine is video-studio.js (Electron-free): text→video and picture→video with
// Wan 2.2 5B / Wan 2.1 1.3B on the ComfyUI that AutoInjector installs, starts and
// connects for pictures; the old generic text-to-video URL (video-provider.js) stays
// as the "endpoint" backend. video-installer.js downloads the models into ComfyUI's
// model folders. video-api.js is the module API (Alfred's video_call, the bridge).
const sdBackends = require("./sd-backends");
const videoInstallerMod = require("./video-installer");
const videoStudioMod = require("./video-studio");
const videoApiMod = require("./video-api");
// Which ComfyUI video uses, without disturbing 🎨 Images: the address set in 🎬 Video
// settings, else the ComfyUI Images is connected to, else the one AutoInjector runs,
// else whatever answers on :8188. o.start: start the installed ComfyUI when none answers.
let _comfyProbe = { at: 0, base: null };
async function videoComfy(o = {}) {
  const ok = async (base, label, source) => { try { const r = await sdBackends.identify(base, { timeoutMs: 2500 }); return r && r.usable && r.kind === "comfy" ? { base: r.base, label: r.label || label, source, version: r.version || "" } : null; } catch (_) { return null; } };
  if (o.url) { const r = await ok(o.url, "ComfyUI", "set in 🎬 Video"); if (r) return r; }
  const im = imageProvider.status();
  if (im && im.endpoint && im.backend === "comfy" && im.base) { const r = await ok(im.base, "ComfyUI", "connected for 🎨 Images"); if (r) return r; }
  let rs = null; try { rs = _sdRunner ? _sdRunner.status() : null; } catch (_) { rs = null; }
  if (rs && rs.phase === "running" && rs.kind === "comfy" && rs.base) { const r = await ok(rs.base, "ComfyUI", rs.owned ? "started by AutoInjector" : "already running"); if (r) return r; }
  if (Date.now() - _comfyProbe.at > 5000) { _comfyProbe = { at: Date.now(), base: null }; const r = await ok("http://127.0.0.1:8188", "ComfyUI", "found on :8188"); _comfyProbe.base = r; }
  if (_comfyProbe.base) return _comfyProbe.base;
  if (!o.start || process.env.AUTOINJECTOR_VIDEO_AUTOSTART === "0") return null;
  // Nothing answers: start the installed ComfyUI (only when AutoInjector isn't already running another SD app).
  const t = sdTargets().find((x) => x.kind === "comfy" && x.supported);
  if (!t || (rs && (rs.phase === "running" || rs.phase === "starting" || rs.phase === "restarting" || rs.phase === "waiting"))) return null;
  logEvent("video-comfy-autostart", { target: t.source });
  const st = await sdStart(t.id);
  return st && st.ok && st.runner && st.runner.base ? ok(st.runner.base, "ComfyUI", "started by AutoInjector") : null;
}
// The models folders video can use: Stability Matrix's shared Data/Models when a Stability
// Matrix ComfyUI is there (its own folder names), plus AutoInjector's ComfyUI portable.
function videoModelRoots() {
  const out = [];
  try { for (const t of sdTargets()) if (t.kind === "comfy" && t.source === "Stability Matrix" && t.models) out.push({ path: t.models, layout: "sm", source: `Stability Matrix (${t.displayName || "ComfyUI"})` }); } catch (_) {}
  for (const d of String(process.env.AUTOINJECTOR_VIDEO_MODEL_DIRS || "").split(path.delimiter).filter(Boolean)) out.push({ path: d, layout: "comfy", source: "ComfyUI models folder" });
  return out;
}
// Downloads go where the ComfyUI in use reads them: the running target's models folder.
function videoPreferredRoot() {
  try {
    const rs = _sdRunner ? _sdRunner.status() : null;
    const id = rs && rs.target && rs.target.kind === "comfy" ? rs.target.id : (state.sdManaged.targetId || "");
    const t = sdTargets().find((x) => x.id === id && x.kind === "comfy");
    if (t && t.models) return { path: t.models, layout: t.source === "Stability Matrix" ? "sm" : "comfy", source: t.displayName || "ComfyUI" };
  } catch (_) {}
  return null;
}
let _videoInstaller = null;
function videoInstaller() {
  if (_videoInstaller) return _videoInstaller;
  _videoInstaller = videoInstallerMod.createVideoInstaller({
    sdInstaller: () => sdInstallerInst(), roots: () => videoModelRoots(), preferredRoot: () => videoPreferredRoot(),
    log: (k, d) => logEvent(k, d), onChange: (st) => broadcast("video-install", st),
  });
  return _videoInstaller;
}
// 🎞 FramePack (framepack.js): the FramePack the person already has (Stability Matrix's Packages\FramePack,
// or a folder they choose) as a video engine. Its models: "stuff and thing"/models/video/framepack/hf first,
// else FramePack's own hf_download. Nothing is downloaded. The runner (integrations/framepack/framepack_runner.py)
// runs with FramePack's own venv python and keeps the models loaded between videos.
const framepackMod = require("./framepack");
let _framepack = null;
let _framepackGpu = null;
function framepackSettingsDir() {
  try { if (_videoStudio) return _videoStudio.getSettings().framepackDir || ""; } catch (_) {}
  return (state.videoStudio && state.videoStudio.framepackDir) || "";
}
function framepack() {
  if (_framepack) return _framepack;
  _framepack = framepackMod.createFramePack({
    find: () => framepackMod.findFramePack({
      dir: framepackSettingsDir(),
      smPackages: () => { try { return sdRunnerMod.findSmPackages(); } catch (_) { return []; } },
      modelsDir: (() => { try { return outputManager.modelsPath("framepack"); } catch (_) { return null; } })(),
    }),
    log: (k, d) => logEvent(k, d),
    onEvent: (ev) => broadcast("video-framepack", ev),
    // the last real load / test (ok, tested, or failed + why, with the time) — kept in the 🎬 Video settings
    lastLoad: (state.videoStudio && state.videoStudio.framepackLastLoad) || null,
    onLastLoad: (rec) => { try { videoStudio().noteFramePackLoad(rec); } catch (_) {} },
    gpu: async () => {
      if (_framepackGpu) return _framepackGpu;
      try { const g = sdInstallerInst().gpu(); if (g && g.name) return (_framepackGpu = g); } catch (_) {}
      if (process.env.AUTOINJECTOR_SD_GPU_CHECK === "0") return null;
      try { _framepackGpu = await require("./sd-installer").detectGpu(); } catch (_) { _framepackGpu = null; }
      return _framepackGpu;
    },
  });
  return _framepack;
}
// Text → video with FramePack: the picture is made first by 🎨 Images (sd-api: Stable Diffusion, or ChatGPT when
// that is what's ready — engine "auto"), then FramePack brings it to life.
async function videoMakePicture(o) {
  const api = sdApiMod.get();
  if (!api || !api.images || typeof api.images.generate !== "function") return { ok: false, error: "NOT_WIRED", message: "🎨 Images is not available in this build." };
  const req = { prompt: o.prompt, width: o.width, height: o.height, engine: "auto", from: o.from || "video-framepack" };
  if (o.negativePrompt) req.negativePrompt = o.negativePrompt;
  if (o.seed != null && o.seed >= 0) req.seed = o.seed;
  let r = await api.images.generate(req);
  // ChatGPT ignores a seed / size it can't do: try once more with just the description.
  if (r && r.ok === false && r.code === "INVALID_PARAM" && (r.field === "seed" || r.field === "width" || r.field === "height")) r = await api.images.generate({ prompt: o.prompt, engine: "auto", from: req.from });
  if (!r || !r.ok) return { ok: false, error: (r && (r.code || r.error)) || "IMAGE_FAILED", message: (r && r.message) || "The picture could not be made.", fix: (r && r.fix) || "" };
  const first = (r.images || []).find((x) => x && x.path);
  if (!first) return { ok: false, error: "NO_IMAGE", message: "🎨 Images answered without a picture." };
  return { ok: true, path: first.path, engine: r.engine || "sd" };
}
let _videoStudio = null;
let _videoLastStatus = null; // the last full status, for the quick System Check
function videoStudio() {
  if (_videoStudio) return _videoStudio;
  let nativeImage = null;
  try { nativeImage = require("electron").nativeImage || null; } catch (_) { nativeImage = null; }
  _videoStudio = videoStudioMod.createVideoStudio({
    comfy: (o) => videoComfy(o), installer: () => videoInstaller(), library: sdLibrary(), videoProvider,
    framepack: () => framepack(), makePicture: (o) => videoMakePicture(o),
    videosDir: () => outputManager.videosDir(),
    appVersion: () => { const b = buildInfo(); return `${b.version || ""}${b.commit ? ` (${String(b.commit).slice(0, 7)})` : ""}`.trim(); },
    fileUrl: (p) => { try { return pathToFileURL(p).href; } catch (_) { return ""; } },
    log: (t, d) => logEvent(t, d),
    settings: state.videoStudio || {},
    persist: (st) => { state.videoStudio = st; saveStateDebounced(); },
    pollMs: Number(process.env.AUTOINJECTOR_VIDEO_POLL_MS) || undefined,
    toPng: (buf) => { if (!nativeImage || typeof nativeImage.createFromBuffer !== "function") return null; try { const im = nativeImage.createFromBuffer(buf); return im && !im.isEmpty() ? im.toPNG() : null; } catch (_) { return null; } },
  });
  return _videoStudio;
}
async function videoStatusFull(o) { const s = await videoStudio().status(o || {}); _videoLastStatus = s; return s; }
// A fast, synchronous view for the quick System Check: the Wan engine counts as "on" with ComfyUI's address.
let _videoPrimed = false;
function videoQuickStatus() {
  const s = _videoLastStatus;
  // Nobody asked for the full status yet (the 🎬 Video tab was never opened): ask once in the background, so the
  // next look (🎩 Alfred's "🎬 video ✓ / not yet", the System Check) sees FramePack / Wan, not only the old endpoint.
  if (!s && !_videoPrimed) { _videoPrimed = true; videoStatusFull().catch(() => {}); }
  if (s && s.backend === "comfy-wan" && s.comfy && s.comfy.base) return { enabled: true, configured: true, endpoint: s.comfy.base };
  if (s && s.backend === "framepack") return { enabled: true, configured: true, endpoint: `FramePack (${(s.framepack && s.framepack.dir) || "found"})`, engine: "framepack" };
  return videoProvider.status();
}
// Start one video job from the window without waiting (the tab polls video:progress); the
// final result is broadcast as "video-done" and also returned to the caller that awaits it.
function videoSafe(fn) {
  return async (_evt, arg) => { try { return await fn(arg || {}); } catch (e) { logEvent("video-ipc-error", { error: String((e && e.message) || e) }); return { ok: false, error: "VIDEO_FAILED", code: "VIDEO_FAILED", message: `Something went wrong: ${(e && e.message) || e}` }; } };
}
async function videoRun(kind, a, from) {
  const r = kind === "animate" ? await videoStudio().animate(a, from) : kind === "request" ? await videoStudio().request(a, from) : kind === "framepack-test" ? await videoStudio().framepack.test(a) : await videoStudio().generate(a, from);
  broadcast("video-done", { ok: !!(r && r.ok), path: r && r.path, poster: r && r.poster, error: r && !r.ok ? r.error : undefined });
  return r;
}
// Legacy channels (the old Video panel, the Setup Wizard, Alfred's video_status / generate_video):
// video:status keeps the old fields (videoProvider's) and adds the engine's; video:generate now goes
// through video-studio (Wan on ComfyUI, else the endpoint) and keeps its old answer shape.
ipcMain.handle("video:status", videoSafe(async () => {
  const s = await videoStatusFull();
  return Object.assign({ ok: true }, videoProvider.status(), { engine: { ready: s.ready, backend: s.backend, message: s.message, comfy: s.comfy, installed: s.installed, busy: s.busy } });
}));
ipcMain.handle("video:configure", (_evt, patch) => {
  try {
    videoProvider.setSettings(patch || {});
    state.videoConfig = videoProvider.getSettings();
    saveStateDebounced();
    logEvent("video-config", { enabled: state.videoConfig.enabled, endpoint: state.videoConfig.endpoint });
    return { ok: true, ...videoProvider.status() };
  } catch (e) { return { ok: false, error: "INTERNAL", message: String((e && e.message) || e) }; }
});
ipcMain.handle("video:generate", videoSafe(async (a) => {
  // Wan on ComfyUI when it is ready; else, when the old endpoint is switched on, that endpoint
  // exactly as before (its own codes: NO_ENDPOINT, NO_VIDEO, … with their plain messages).
  const st = await videoStatusFull();
  const backend = st.backend === "comfy-wan" ? undefined : (videoProvider.status().enabled ? "endpoint" : undefined);
  const r = await videoRun("generate", { prompt: a.prompt, negativePrompt: a.negativePrompt || undefined, backend }, "legacy");
  if (!r || !r.ok) return Object.assign({ ok: false }, r || {}, { error: (r && (r.providerError || r.error)) || "VIDEO_FAILED", code: (r && r.code) || "VIDEO_FAILED", message: (r && r.message) || "The video could not be made." });
  return Object.assign({}, r, { preview: r.url || r.path || null });
}));
// The 🎬 Video tab.
ipcMain.handle("video:full-status", videoSafe(async (a) => Object.assign({}, await videoStatusFull({ fresh: !!a.fresh }), { localModels: videoLocalModels() })));
// FramePack's HunyuanVideo files in "stuff and thing" (video/framepack/hf): a note while FramePack itself isn't set up.
function videoLocalModels() {
  let fp = null; try { fp = outputManager.modelsPath("framepack"); } catch (_) {}
  let n = 0; try { n = fp ? outputManager.countModelFiles(fp).files : 0; } catch (_) { n = 0; }
  let ready = false; try { const f = framepack().status(); ready = !!(f.found && f.pythonOk && f.models && f.models.ok); } catch (_) { ready = false; }
  return { framepack: n > 0, framepackFiles: n, framepackDir: fp, framepackReady: ready,
    note: n > 0 && !ready ? `FramePack models found (${n} file${n === 1 ? "" : "s"} in "stuff and thing"/models/video/framepack/hf). FramePack can use them — see ⚙ Setup & models → FramePack.` : "" };
}
// 🎞 FramePack in the Setup tab: found / models / VRAM, ▶ Load (warm-up), 🧪 2-second test, 📂 Choose its folder, ⏏ Unload.
ipcMain.handle("video:framepack-status", videoSafe((a) => videoStudio().framepack.status({ gpu: a.gpu !== false })));
ipcMain.handle("video:framepack-load", videoSafe(() => videoStudio().framepack.load()));
ipcMain.handle("video:framepack-unload", videoSafe(() => videoStudio().framepack.unload()));
ipcMain.handle("video:framepack-test", videoSafe(() => videoRun("framepack-test", {}, "video-tab")));
ipcMain.handle("video:framepack-choose-folder", videoSafe(async () => {
  const r = await dialog.showOpenDialog(win || undefined, { title: "Choose the FramePack folder (it has demo_gradio.py and diffusers_helper)", properties: ["openDirectory"] });
  if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, error: "CANCELLED" };
  const dir = r.filePaths[0];
  if (!framepackMod.isFramePackDir(dir)) return { ok: false, error: "FRAMEPACK_NOT_FOUND", code: "FRAMEPACK_NOT_FOUND", message: `“${dir}” is not a FramePack folder — it needs demo_gradio.py and the diffusers_helper folder.`, fix: "Stability Matrix keeps it in Data\\Packages\\FramePack." };
  const st = videoStudio().settings({ framepackDir: dir });
  if (!st.ok) return st;
  return Object.assign({ chosen: dir }, await videoStudio().framepack.status({ gpu: false }));
}));
ipcMain.handle("video:models", videoSafe(() => videoStudio().models()));
ipcMain.handle("video:capabilities", videoSafe(() => (videoApiMod.get() ? videoApiMod.get().capabilities() : { ok: false, error: "NOT_WIRED" })));
ipcMain.handle("video:settings", videoSafe((a) => videoStudio().settings(a.patch || {})));
ipcMain.handle("video:generate-t2v", videoSafe((a) => videoRun("generate", a, "video-tab")));
ipcMain.handle("video:animate", videoSafe((a) => videoRun("animate", a, "video-tab")));
ipcMain.handle("video:progress", videoSafe(() => videoStudio().progress()));
ipcMain.handle("video:cancel", videoSafe(() => videoStudio().cancel()));
ipcMain.handle("video:gallery", videoSafe((a) => videoStudio().gallery(a.limit)));
ipcMain.handle("video:test", videoSafe(() => videoStudio().test()));
ipcMain.handle("video:install-check", videoSafe(() => videoStudio().install.check()));
ipcMain.handle("video:install-model", videoSafe((a) => videoStudio().install.downloadModel(a.id)));
ipcMain.handle("video:install-all", videoSafe((a) => videoStudio().install.installAll(a.id)));
ipcMain.handle("video:install-cancel", videoSafe(() => videoStudio().install.cancel()));
ipcMain.handle("video:open-folder", videoSafe(async () => { const d = outputManager.videosDir(); try { fs.mkdirSync(d, { recursive: true }); } catch (_) {} const err = await shell.openPath(d); return err ? { ok: false, error: err } : { ok: true }; }));
ipcMain.handle("video:show-file", videoSafe((a) => { if (a.path) shell.showItemInFolder(a.path); return { ok: true }; }));
// 🎞 Book trailers (video-trailer.js): the shots go through video-studio one by one, then a hidden
// offscreen window (trailer-recorder.js) plays them with title cards onto a canvas and records
// trailer.webm with MediaRecorder; an ffmpeg found on this PC (PATH, the ComfyUI folders, imageio-ffmpeg
// in ComfyUI's python_embeded) adds trailer.mp4. Saved in videos/trailers/<book>/.
const videoTrailerMod = require("./video-trailer");
const trailerRecorderMod = require("./trailer-recorder");
let _trailerRecorder = null;
let _videoTrailer = null;
function videoTrailer() {
  if (_videoTrailer) return _videoTrailer;
  _videoTrailer = videoTrailerMod.createTrailerMaker({
    studio: videoStudio(),
    record: (plan, out, o) => { if (!_trailerRecorder) _trailerRecorder = trailerRecorderMod.createTrailerRecorder({ electron: require("electron"), dir: __dirname, log: (t, d) => logEvent(t, d) }); return _trailerRecorder.record(plan, out, o); },
    trailersDir: () => path.join(outputManager.videosDir(), "trailers"),
    fileUrl: (p) => { try { return pathToFileURL(p).href; } catch (_) { return ""; } },
    log: (t, d) => logEvent(t, d),
    comfyRoots: () => { const out = []; try { for (const t of sdTargets()) { if (t.dir) out.push(t.dir); if (t.python) out.push(path.dirname(path.dirname(t.python))); } } catch (_) {} return out; },
    onDone: (r) => broadcast("video-done", { ok: !!(r && r.ok), path: r && r.path, trailer: true, error: r && !r.ok ? r.error : undefined }),
    // 💾 a video recipe per shot / trailer, and 🧑‍⚖️ 🔁 "Judge and improve trailer shots automatically" (off by default)
    recipeRequest: (id, o) => videoJudgeStudio().recipesOp("request", Object.assign({ id }, o || {})),
    improveShot: (p, o) => videoJudgeStudio().improve(p, o),
    autoJudge: () => !!(state.videoJudge && state.videoJudge.autoTrailer),
  });
  return _videoTrailer;
}
// ---- 🎬 ♻ remake · 💾 video recipes · 🧑‍⚖️ the video judge (a contact sheet of the frames) · 🔁 Make it better with
// quick previews · Make N, pick the best (video-improve.js, video-judge.js, video-frames.js, video-recipes.js)
let _videoRecipes = null;
function videoRecipes() {
  if (!_videoRecipes) _videoRecipes = require("./video-recipes").createVideoRecipeStore({ file: path.join(userDataDir(), "video-recipes.json"), log: (t, d) => logEvent(t, d) });
  return _videoRecipes;
}
let _videoJudge = null;
function videoJudgeService() {
  if (!_videoJudge) _videoJudge = require("./image-judge-service").createJudgeService({ settings: () => state.imageJudge || {}, rules: require("./video-judge"), tag: "video-judge", judges: judgeAgents(), log: (t, d) => logEvent(t, d) });
  return _videoJudge;
}
// The frames for the contact sheet: ffmpeg when one is on this PC (found like the trailer finds it), else the app's own player.
async function videoFrameGrabber() {
  const VF = require("./video-frames");
  let bin = null;
  try { bin = videoTrailerMod.findFfmpeg({ roots: (() => { const out = []; try { for (const t of sdTargets()) { if (t.dir) out.push(t.dir); if (t.python) out.push(path.dirname(path.dirname(t.python))); } } catch (_) {} return out; })() }); } catch (_) { bin = null; }
  return bin ? VF.createFfmpegGrabber({ bin }) : VF.createElectronGrabber({ electron: require("electron"), dir: __dirname });
}
let _videoJudgeStudio = null;
function videoJudgeStudio() {
  if (_videoJudgeStudio) return _videoJudgeStudio;
  _videoJudgeStudio = require("./video-improve").createVideoJudgeStudio({
    studio: videoStudio(), judge: videoJudgeService(), grabber: videoFrameGrabber, recipes: videoRecipes(),
    settings: () => state.videoJudge || {}, persistSettings: (s) => { state.videoJudge = s; saveStateDebounced(); },
    judgeSettings: () => state.imageJudge || {},
    engineInfo: async () => { const s = _videoLastStatus || await videoStatusFull().catch(() => null); return { installed: (s && s.installed) || [], framepack: !!(s && s.framepack && s.framepack.ready) }; },
    log: (t, d) => logEvent(t, d), onProgress: (e) => broadcast("video-judge", e), applyToForm: (patch, how) => broadcast("video-form-apply", { patch, how }),
    fileUrl: (p) => { try { return pathToFileURL(p).href; } catch (_) { return ""; } },
  });
  return _videoJudgeStudio;
}
ipcMain.handle("video:record", videoSafe((a) => videoJudgeStudio().record(a.path)));
ipcMain.handle("video:remake", videoSafe((a) => videoJudgeStudio().remake(a.path, "video-tab:remake")));
ipcMain.handle("video:recipes", videoSafe((a) => videoJudgeStudio().recipesOp(a.op, a)));
ipcMain.handle("video:judge", videoSafe((a) => videoJudgeStudio().judge(a.path, { only: a.judge || undefined })));
ipcMain.handle("video:improve", videoSafe((a) => videoJudgeStudio().improve(a.path, { rounds: a.rounds, final: a.final || "confirm", from: "video-tab:improve" })));
ipcMain.handle("video:improve-final", videoSafe((a) => videoJudgeStudio().improveFinal(a.id)));
ipcMain.handle("video:improve-stop", videoSafe(() => videoJudgeStudio().stop()));
ipcMain.handle("video:make-best", videoSafe((a) => videoJudgeStudio().makeBest(a.request || {}, { count: a.count, from: "video-tab:best" })));
ipcMain.handle("video:estimate", videoSafe((a) => videoJudgeStudio().estimate(a.request || {})));
ipcMain.handle("video:judge-settings", videoSafe((a) => videoJudgeStudio().settings(a && Object.keys(a).length ? a : null)));
ipcMain.handle("video:trailer-make", videoSafe((a) => videoTrailer().make(Object.assign({}, a, { from: a.from || "video-tab" }))));
ipcMain.handle("video:trailer-status", videoSafe((a) => videoTrailer().status(a)));
ipcMain.handle("video:trailer-cancel", videoSafe(() => videoTrailer().cancel()));
ipcMain.handle("video:trailer-list", videoSafe((a) => videoTrailer().list(a)));
ipcMain.handle("video:trailer-plan", videoSafe((a) => videoTrailer().plan(a)));
// Choose a music file or a picture for a trailer shot (the path goes into the plan).
ipcMain.handle("video:trailer-pick-file", videoSafe(async (a) => {
  const music = a.kind === "music";
  const r = await dialog.showOpenDialog(win || undefined, { title: music ? "Choose music for the trailer" : "Choose a picture to bring to life",
    properties: ["openFile"], filters: music ? [{ name: "Music", extensions: ["mp3", "ogg", "oga", "opus", "wav", "m4a", "aac", "flac", "webm"] }] : [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "webp"] }] });
  if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, error: "CANCELLED" };
  return { ok: true, path: r.filePaths[0], url: pathToFileURL(r.filePaths[0]).href };
}));
// The module API for Alfred (video_call) and other callers in the main process (docs/VIDEO_API.md).
videoApiMod.register(videoApiMod.createVideoApi({
  studio: new Proxy({}, { get: (_t, k) => { const s = videoStudio(); const v = s[k]; return typeof v === "function" ? v.bind(s) : v; }, has: (_t, k) => k in videoStudio() }),
  judge: new Proxy({}, { get: (_t, k) => { const s = videoJudgeStudio(); const v = s[k]; return typeof v === "function" ? v.bind(s) : v; }, has: (_t, k) => k in videoJudgeStudio() }),
  trailer: new Proxy({}, { get: (_t, k) => { const s = videoTrailer(); const v = s[k]; return typeof v === "function" ? v.bind(s) : v; }, has: (_t, k) => k in videoTrailer() }),
}));

// ==== 🩺 TEST PICTURES & VIDEO (media-selftest.js) — one press checks pictures, FramePack video, the trailer
// join, Alfred's picture/video tools and Akọwe's picture routes, and writes ONE report (Markdown + JSON) into
// "stuff and thing"/logs. Quick = reachability only (~10 s); Full = one tiny picture + one tiny clip + a tiny
// trailer. Each step has a time limit; ⏹ Stop works mid-step; nothing is downloaded; private paths are hidden.
const mediaSelfTestMod = require("./media-selftest");
const mediaProbeMod = require("./media-probe");
let _mediaProbe = null;
let _mediaSelfTest = null;
let _mediaSelfTestGpu = "";
function mediaTrailerRecorder() {
  if (!_trailerRecorder) _trailerRecorder = trailerRecorderMod.createTrailerRecorder({ electron: require("electron"), dir: __dirname, log: (t, d) => logEvent(t, d) });
  return _trailerRecorder;
}
// A small request to the service bridge Akọwe uses (127.0.0.1, with its token). Never throws; 5 s limit.
function mediaBridgeHttp(method, p, body) {
  return new Promise((resolve) => {
    if (!bridgeRuntime || !bridgeRuntime.port) return resolve({ status: 0, error: "the bridge is not running" });
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = { Accept: "application/json" };
    if (bridgeRuntime.token) headers.Authorization = `Bearer ${bridgeRuntime.token}`;
    if (data) { headers["Content-Type"] = "application/json"; headers["Content-Length"] = data.length; }
    let req;
    try {
      req = require("http").request({ host: "127.0.0.1", port: bridgeRuntime.port, path: p, method, headers, timeout: 5000 }, (res) => {
        let buf = ""; res.setEncoding("utf8");
        res.on("data", (c) => { if (buf.length < 200000) buf += c; });
        res.on("end", () => { let json = null; try { json = JSON.parse(buf); } catch (_) {} resolve({ status: res.statusCode, json }); });
      });
      req.on("timeout", () => { try { req.destroy(new Error("timed out")); } catch (_) {} });
      req.on("error", (e) => resolve({ status: 0, error: String((e && e.code) || (e && e.message) || e) }));
      if (data) req.write(data);
      req.end();
    } catch (e) { resolve({ status: 0, error: String((e && e.message) || e) }); }
  });
}
// Alfred's picture and video tools, checked the way he calls them — nothing is rendered.
async function mediaAlfredToolsDry() {
  const reg = require("./alfred-tools");
  const out = {};
  try {
    const gi = reg.get("generate_image");
    const v = gi ? reg.validate(gi, { prompt: mediaSelfTestMod.TEST_PROMPT, width: 512, height: 512, engine: "sd" }) : { ok: false, error: "the generate_image tool is missing" };
    const c = v.ok && gi.check ? await gi.check(v.args, {}) : v;
    const api = sdApiMod.get();
    out.picture = !c || !c.ok ? { ok: false, error: (c && c.error) || "refused" } : !(api && api.images && typeof api.images.generate === "function") ? { ok: false, error: "the 🎨 Images module is not wired" } : { ok: true };
  } catch (e) { out.picture = { ok: false, error: String((e && e.message) || e) }; }
  try {
    const vc = reg.get("video_call");
    const ctx = { videoMethods: async () => require("./alfred-main").sdMethodsOf(videoApiMod.get()) };
    const v = vc ? reg.validate(vc, { method: "video.animate", args: { image: "test-picture.png", prompt: "the clouds drift", seconds: 1 } }) : { ok: false, error: "the video_call tool is missing" };
    const c = v.ok && vc.check ? await vc.check(v.args, ctx) : v;
    out.video = c && c.ok ? { ok: true } : { ok: false, error: (c && c.error) || "refused" };
  } catch (e) { out.video = { ok: false, error: String((e && e.message) || e) }; }
  return out;
}
function mediaSelfTestRedact(text) { try { return logExtract.redact(text, extractRedaction()).text; } catch (_) { return String(text); } }
function mediaSelfTest() {
  if (_mediaSelfTest) return _mediaSelfTest;
  if (!_mediaProbe) _mediaProbe = mediaProbeMod.createMediaProbe({ electron: require("electron"), dir: __dirname });
  const VT = require("./video-trailer");
  _mediaSelfTest = mediaSelfTestMod.createMediaSelfTest({
    sd: {
      status: () => sdStudio().status(), lists: () => sdStudio().lists(), modelCheck: () => sdStudio().modelCheck(),
      generate: (req) => sdStudio().generate(req, "media-selftest"), cancel: () => sdStudio().cancel(),
      locks: () => sdLibrary().listLocks(), chatgptStatus: () => sdStudio().chatgptStatus(),
      chatgptPicture: (req) => sdStudio().request(req), chatgptCancel: () => sdStudio().chatgptCancel(),
    },
    imagesDir: () => outputManager.imagesDir(),
    video: {
      status: () => videoStatusFull(), fpStatus: () => videoStudio().framepack.status({ gpu: false }),
      fpLoad: () => videoStudio().framepack.load(), fpUnload: () => videoStudio().framepack.unload(),
      animate: (req) => videoRun("animate", req, "media-selftest"), cancel: () => videoStudio().cancel(),
    },
    testPicture: () => framepackMod.testPicture(320, 256),
    tmpDir: () => require("os").tmpdir(),
    probeMedia: (p) => _mediaProbe(p),
    gpu: { read: () => gpuMonitor.read() },
    trailer: {
      record: (timeline, out) => mediaTrailerRecorder().record(timeline, out, { loadMs: 60000 }),
      dir: () => path.join(outputManager.videosDir(), "trailers", "media-selftest"),
      ffmpeg: () => { try { const roots = []; for (const t of sdTargets()) { if (t.dir) roots.push(t.dir); } return VT.findFfmpeg({ roots }); } catch (_) { return VT.findFfmpeg({ roots: [] }); } },
      runFfmpeg: (bin, args, ms) => new Promise((resolve) => { require("child_process").execFile(bin, args, { timeout: ms || 60000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, _o, se) => resolve(err ? { ok: false, error: err.killed ? "TIMEOUT" : (err.code || "FAILED"), detail: String(se || err.message || "").slice(0, 600) } : { ok: true })); }),
      mp4Args: (webm, mp4, audio) => VT.mp4Args(webm, mp4, audio),
      fileUrl: (p) => pathToFileURL(p).href,
    },
    alfred: {
      testAi: () => require("./alfred-main").invokeChannel("alfred:test-ai"),
      check: () => require("./alfred-main").invokeChannel("llm:check", {}),
      toolsDry: () => mediaAlfredToolsDry(),
    },
    bridge: { info: () => (process.env.AUTOINJECTOR_BRIDGE === "0" ? null : bridgeRuntime && bridgeRuntime.token ? { port: bridgeRuntime.port } : null), http: (m, p, b) => mediaBridgeHttp(m, p, b) },
    systemInfo: () => { let v = ""; try { v = buildInfo().version || ""; } catch (_) {} return { app: v ? `v${v}` : "", platform: `${process.platform} ${require("os").release()}`, gpu: _mediaSelfTestGpu }; },
    saveReport: (stamp, md, json) => {
      const dir = outputManager.logsDir();
      const mdPath = outputManager.saveBuffer(dir, `media-selftest-${stamp}.md`, md);
      const jsonPath = outputManager.saveBuffer(dir, `media-selftest-${stamp}.json`, json);
      return { md: mdPath, json: jsonPath };
    },
    redact: mediaSelfTestRedact,
    log: (k, d) => logEvent(k, d),
    onProgress: (st) => broadcast("media-selftest", st),
    timeouts: process.env.AUTOINJECTOR_MEDIATEST_TIMEOUTS ? (() => { try { return JSON.parse(process.env.AUTOINJECTOR_MEDIATEST_TIMEOUTS); } catch (_) { return {}; } })() : undefined,
  });
  return _mediaSelfTest;
}
// The latest report (this session, else the newest file in the logs folder) — for 📋 Extract and Alfred.
function mediaSelfTestLatest() {
  const l = _mediaSelfTest && _mediaSelfTest.last();
  if (l) return l;
  try {
    const dir = outputManager.logsDir();
    const names = fs.readdirSync(dir).filter((n) => /^media-selftest-\d{8}-\d{6}\.json$/.test(n)).sort();
    if (!names.length) return null;
    const rep = JSON.parse(fs.readFileSync(path.join(dir, names[names.length - 1]), "utf8"));
    let md = ""; try { md = fs.readFileSync(path.join(dir, names[names.length - 1].replace(/\.json$/, ".md")), "utf8"); } catch (_) {}
    return Object.assign({}, rep, { markdown: md, summary: mediaSelfTestMod.summaryOf(rep), files: { json: path.join(dir, names[names.length - 1]), md: md ? path.join(dir, names[names.length - 1].replace(/\.json$/, ".md")) : null } });
  } catch (_) { return null; }
}
function mediaSelfTestAppendix() {
  const rep = mediaSelfTestLatest();
  if (!rep) return null;
  const lines = [rep.summary || mediaSelfTestMod.summaryOf(rep)];
  for (const s of rep.steps || []) if (s.status === "fail" || s.status === "warn") lines.push(`  ${s.icon || ""} ${s.name}: ${s.detail}${s.error ? ` [${s.error}]` : ""}${s.fix ? ` → ${s.fix}` : ""}`);
  if (rep.files && rep.files.md) lines.push(`  Full report: ${rep.files.md}`);
  return { title: "LATEST 🩺 PICTURES & VIDEO SELF-TEST", text: lines.join("\n") };
}
ipcMain.handle("mediatest:run", async (_e, opts) => {
  try {
    const o = opts && typeof opts === "object" ? opts : {};
    try { const g = await gpuMonitor.read(); _mediaSelfTestGpu = g && g.available && g.gpus && g.gpus[0] ? `${g.gpus[0].name} (${Math.round((g.gpus[0].memTotal || 0) / 1024)} GB)` : ""; } catch (_) {}
    const r = await mediaSelfTest().run({ mode: o.mode === "full" ? "full" : "quick", chatgptPicture: !!o.chatgptPicture, unload: o.unload !== false });
    return r;
  } catch (e) { logEvent("media-selftest-error", { error: String((e && e.message) || e) }); return { ok: false, error: "SELFTEST_FAILED", message: `Something went wrong: ${(e && e.message) || e}` }; }
});
ipcMain.handle("mediatest:stop", () => { try { return mediaSelfTest().cancel(); } catch (e) { return { ok: false, error: String(e) }; } });
ipcMain.handle("mediatest:status", () => { try { const s = mediaSelfTest().status(); const l = mediaSelfTestLatest(); return Object.assign({ ok: true }, s, { last: l ? { summary: l.summary, counts: l.counts, mode: l.mode, finishedAt: l.finishedAt, stopped: l.stopped, files: l.files || null, steps: l.steps, markdown: l.markdown } : null }); } catch (e) { return { ok: false, error: String(e) }; } });
ipcMain.handle("mediatest:copy", () => {
  try { const l = mediaSelfTestLatest(); if (!l || !l.markdown) return { ok: false, error: "NO_REPORT", message: "There is no self-test report yet — run the test first." }; clipboard.writeText(l.markdown); return { ok: true, chars: l.markdown.length }; } catch (e) { return { ok: false, error: "CLIPBOARD", message: String(e) }; }
});
ipcMain.handle("mediatest:open-report", async () => {
  try { const l = mediaSelfTestLatest(); const f = l && l.files && l.files.md; if (!f) return { ok: false, error: "NO_REPORT", message: "There is no saved report yet." }; const err = await shell.openPath(f); return err ? { ok: false, error: err } : { ok: true }; } catch (e) { return { ok: false, error: String(e) }; }
});

// Endpoint help: so the user never has to guess the SD/video URL. Presets is a
// curated dropdown; detect probes localhost for a running backend; test pings one.
ipcMain.handle("endpoints:presets", (_evt, { kind } = {}) => { try { return { ok: true, presets: endpointDetect.presets(kind) }; } catch (e) { return { ok: false, error: String(e) }; } });
ipcMain.handle("endpoints:detect", async (_evt, { kind } = {}) => { try { return await endpointDetect.detect(kind); } catch (e) { return { ok: false, error: String(e) }; } });
ipcMain.handle("endpoints:test", async (_evt, { url } = {}) => { try { return await endpointDetect.test(url); } catch (e) { return { reachable: false, error: String(e) }; } });

// GPU usage: "how much GPU are we using" for the monitor panel (best-effort).
ipcMain.handle("gpu:info", async () => { try { return await gpuMonitor.read(); } catch (e) { return { available: false, reason: String(e) }; } });

// Butler System Check (the quick 🩺 check): reports on everything the butler
// can do. ok=true (checked and working — switched-on services are actually
// pinged) / false (turned on but not working, with the reason) / null (not set
// up — optional). All checks run at once with per-check time limits; the logic
// lives in diagnostics.js so it's unit-testable (OP-14).
async function butlerSelfCheck() {
  const r = await diagnostics.runSystemCheck({
    managerConfig: () => managerConfigSnapshot(),
    interpreterStatus: () => interpreterProvider.status(),
    voiceStatus: () => voiceProvider.status(),
    // OP-12: the voice service's own check gives the plain "not running — start
    // it like this" message instead of a generic "isn't answering".
    voiceCheck: (timeoutMs) => voiceProvider.checkConnection({ timeoutMs }),
    imageStatus: () => imageProvider.status(),
    videoStatus: () => videoQuickStatus(),
    pythonStatus: () => setupManager.pythonStatus(),
    toolList: () => toolProvider.list(),
    dbStatus: () => dbService.status(),
    modelsRoot: () => outputManager.modelsRoot(),
    gpuRead: () => gpuMonitor.read(),
    enabledSites: () => SITE_IDS.filter((s) => state.enabled[s]),
    probe: (url, timeoutMs) => endpointDetect.test(url, { timeoutMs }),
    installTargets: () => setupManager.list(),
    detectInstalls: () => setupManager.detectAll(),
    onError: (kind, err) => logEvent(/error$/.test(kind) ? kind : "selfcheck-error", { check: kind, error: String(err) }),
  });
  logEvent("selfcheck-done", { okCount: r.okCount, failCount: r.failCount, notSetUp: r.notSetUpCount, total: r.total, elapsedMs: r.elapsedMs, severity: "info" });
  return r;
}
ipcMain.handle("butler:selfcheck", async () => { try { return await butlerSelfCheck(); } catch (e) { return { ok: false, error: String(e) }; } });

// The DEEP capability test: where butlerSelfCheck() only reports what's
// configured/enabled, this actually EXERCISES each capability once and reports
// whether the thing genuinely worked -- it really renders a tiny image, makes a
// short video, runs a line of code, writes+reads a file, remembers+recalls a
// fact, calls a tool, speaks a phrase, and pings each live AI pane. Anything not
// set up is reported as "skipped" (⚪), never a failure. Each step is bounded by
// its own timeout so one dead endpoint can't hang the whole sweep, and every
// step streams a "capability-test-step" event so the UI fills in live. Same
// {name, ok, detail} shape as butlerSelfCheck so the panel renders it identically.
let capabilityTestInFlight = false;
const _withTimeout = diagnostics.withTimeout;
// Before a step that can wait minutes (image: ~3 min, video: ~5 min), ping the
// server first: if nothing is listening, fail in ~2s with a plain reason instead
// of sitting through the full generate timeout. Returns null when reachable,
// else the failure text.
const CAPTEST_PING_MS = 2500;
async function _captestUnreachable(url) {
  const p = await diagnostics.pingEndpoint((u, ms) => endpointDetect.test(u, { timeoutMs: ms }), url, CAPTEST_PING_MS);
  return p.reachable === false ? `${p.base} isn't answering: ${p.why}. Is that server running?` : null;
}
async function butlerCapabilityTest() {
  if (capabilityTestInFlight) return { ok: false, error: "ALREADY_RUNNING" };
  capabilityTestInFlight = true;
  const checks = [];
  const step = (name, ok, detail, extra) => {
    const c = { name, ok, detail: detail || "" };
    // extra: { tip, fix } — a specific fix-it hint and a one-click fix the pop-up
    // shows as a button (e.g. fix.action "voice:redownload").
    if (extra && typeof extra === "object") { if (extra.tip) c.tip = String(extra.tip); if (extra.fix && extra.fix.action) c.fix = { action: String(extra.fix.action), label: String(extra.fix.label || "Fix it") }; }
    checks.push(c);
    // Full detail goes to the one Activity Log (via the normal log broadcast)
    // with a ready-to-read summary; a lightweight per-step event also drives the
    // live "reel" of chips in the butler panel while the sweep runs.
    const mark = ok === true ? "✅" : ok === false ? "❌" : "⚪";
    broadcast("capability-test-step", { name, ok, detail: c.detail, index: checks.length, fix: c.fix });
    logEvent("capability-test-step", { name, ok, detail: String(detail || "").slice(0, 200), summary: `${mark} ${name}${detail ? " — " + detail : ""}`, severity: ok === false ? "error" : "info" });
    return c;
  };
  logEvent("capability-test-start", {});
  try {
    // 1) Brain — a real round-trip to the configured local model.
    try {
      const mc = managerConfigSnapshot();
      let down = null;
      if (!(mc.endpoint && mc.model)) step("Brain (local model)", null, "not set up (optional) — no endpoint/model saved yet; set one in the Butler settings");
      else if ((down = await _captestUnreachable(mc.endpoint))) step("Brain (local model)", false, `not reachable: ${down}`);
      else {
        const r = await _withTimeout(managerProvider.testConnection(state.managerConfig), 25000);
        if (r && r.ok) step("Brain (local model)", true, `answered & followed the manager format — ${mc.model}`);
        else if (r && r.reachable) step("Brain (local model)", false, `reachable but the model didn't follow the format (${r.warning || "bad reply"})`);
        else step("Brain (local model)", false, `not reachable: ${(r && r.error) || "no answer"}`);
      }
    } catch (e) { step("Brain (local model)", false, String(e)); }

    // 2) Run code — actually execute a line via Open Interpreter.
    try {
      const s = interpreterProvider.status();
      let down = null;
      if (!s.enabled) step("Run code (Open Interpreter)", null, "not set up (optional) — install via Setup Wizard → Auto-setup");
      else if (s.endpoint && (down = await _captestUnreachable(s.endpoint))) step("Run code (Open Interpreter)", false, `couldn't run: ${down}`);
      else {
        const r = await _withTimeout(interpreterProvider.run("Print exactly: CAPTEST-OK", { onEvent: () => {} }), 60000);
        step("Run code (Open Interpreter)", !!(r && r.ok), r && r.ok ? `ran a line of code (${String(r.message || "").slice(0, 40)})` : `couldn't run: ${(r && r.error) || "failed"}`);
      }
    } catch (e) { step("Run code (Open Interpreter)", false, String(e)); }

    // 3) Open a file — write a real file into the output folder and read it back.
    let testFileRel = null;
    try {
      const marker = `CAPTEST-${Date.now()}`;
      const dest = outputManager.saveBuffer(outputManager.dir("uploads"), "capability-test.txt", `${marker}\nAutoInjector capability test file.\n`);
      const back = fs.readFileSync(dest, "utf8");
      const ok = back.includes(marker);
      testFileRel = path.relative(outputManager.root(), dest);
      step("Open a file (read & write)", ok, ok ? `wrote & read back ${path.basename(dest)}` : "wrote a file but couldn't read it back");
    } catch (e) { step("Open a file (read & write)", false, String(e)); }

    // 4) Tools — actually invoke the built-in read-file tool on that file.
    try {
      const tools = toolProvider.list();
      if (!tools.length) step("Tools (USE_TOOL)", null, "no tools registered");
      else if (!testFileRel) step("Tools (USE_TOOL)", null, "skipped — no test file to read");
      else {
        const r = await _withTimeout(toolProvider.run("read-file", { path: testFileRel }, { onEvent: () => {} }), 10000);
        step("Tools (USE_TOOL)", !!(r && r.ok), r && r.ok ? `ran read-file (${tools.length} tool(s) available)` : `tool failed: ${(r && r.error) || "failed"}`);
      }
    } catch (e) { step("Tools (USE_TOOL)", false, String(e)); }

    // 5) Memory — remember a marker fact, then recall it.
    try {
      const d = dbService.status();
      if (!d.available) step("Memory (remember & recall)", null, d.reason || "off");
      else {
        const marker = `captest recall marker ${Date.now()}`;
        const cr = dbService.memoryCreate("fact", { statement: marker, source: "capability-test" });
        const sr = dbService.memorySearch(marker);
        const found = !!(sr && sr.available && (sr.results || []).some((x) => (x.title || "").includes("captest recall marker")));
        step("Memory (remember & recall)", !!(cr && cr.ok) && found, (cr && cr.ok) ? (found ? "remembered a fact and recalled it" : "remembered, but recall didn't return it") : `couldn't remember: ${(cr && cr.error) || "failed"}`);
      }
    } catch (e) { step("Memory (remember & recall)", false, String(e)); }

    // 6) Image — really render a tiny test image and save it.
    try {
      const im = imageProvider.status();
      let down = null;
      if (!im.enabled) step("Image generation", null, im.configured ? "not set up (optional) — configured but turned off" : "not set up (optional) — no endpoint set");
      else if (im.endpoint && (down = await _captestUnreachable(im.endpoint))) step("Image generation", false, `couldn't render: ${down}`);
      else {
        // `let`, not `const`: a save failure below replaces r. (With `const` the
        // reassignment threw "Assignment to constant variable", which was then
        // shown to the user as the reason image generation failed.)
        let r = await _withTimeout(imageProvider.generate("a small red circle centered on a white background, simple test image", { onEvent: () => {} }), (im.timeoutMs || 180000) + 5000);
        let saved = null;
        if (r && r.ok && r.imageBase64) { try { saved = outputManager.saveBuffer(outputManager.imagesDir(), `captest-${Date.now()}.png`, Buffer.from(r.imageBase64, "base64")); } catch (e) { r = { ok: false, error: `SAVE_FAILED: ${e}` }; } }
        // The same plain sentence as the Images tab (sd-errors.js), not the raw 500 dump.
        step("Image generation", !!(r && r.ok && saved), saved ? `rendered & saved ${path.basename(saved)}` : `couldn't render: ${(r && (r.message || r.error)) || "no image"}${r && r.fix ? ` — ${r.fix}` : ""}`);
      }
    } catch (e) { step("Image generation", false, String(e)); }

    // 7) Video — really make a 1-second test clip (Wan on ComfyUI, or the old endpoint) and save it.
    try {
      const vs = await _withTimeout(videoStatusFull({ fresh: true }), 20000);
      const vi = videoProvider.status();
      let vdown = null;
      if (!vs || !vs.ready) {
        if (vs && vs.comfy && vs.comfy.connected && !(vs.installed || []).length) step("Video generation", null, `not set up (optional) — ComfyUI is connected but no video model is downloaded (🎬 Video → Setup → ⬇ ${videoInstallerMod.MODELS[videoInstallerMod.DEFAULT_MODEL].short})`);
        else if (vs && vs.comfy && vs.comfy.connected && (vs.comfy.missingNodes || []).length) step("Video generation", false, `ComfyUI is too old for video (missing ${vs.comfy.missingNodes.join(", ")}) — update ComfyUI`);
        else if (vi.configured && !vi.enabled && !(vs && vs.comfy && vs.comfy.installed)) step("Video generation", null, "not set up (optional) — the other video server address is saved but turned off; or set up Wan in 🎬 Video");
        else step("Video generation", null, `not set up (optional) — ${(vs && vs.message) || "open 🎬 Video → Setup"}`);
      } else if (vs.backend === "endpoint" && vi.endpoint && (vdown = await _captestUnreachable(vi.endpoint))) {
        step("Video generation", false, `couldn't make one: ${vdown}`);
      } else {
        const r = await _withTimeout(videoStudio().test(), (vs.settings && vs.settings.timeoutMs ? vs.settings.timeoutMs : 2700000) + 10000);
        step("Video generation", !!(r && r.ok && (r.path || r.url)), r && r.ok ? `made a ${r.seconds || 1}-second test clip with ${r.engine === "comfy-wan" ? r.model : r.engine === "framepack" ? "FramePack" : "the video server"} (${r.path ? path.basename(r.path) : r.url})` : `couldn't make one: ${(r && (r.message || r.error)) || "no video"}${r && r.fix ? ` — ${r.fix}` : ""}`);
      }
    } catch (e) { step("Video generation", false, String(e)); }

    // 8) Voice — actually speak a short phrase.
    try {
      const v = voiceProvider.status();
      let down = null;
      if (!v.enabled) step("Voice (speak)", null, "not set up (optional) — Voice is turned off");
      else if (v.endpoint && (down = await _captestUnreachable(v.endpoint))) {
        // OP-12: say what to do, not just "connection refused".
        let msg = down;
        try { const c = await voiceProvider.checkConnection({ timeoutMs: 1500 }); if (c && !c.ok && c.message) msg = c.message; } catch (_) {}
        step("Voice (speak)", false, `couldn't speak: ${msg}`);
      } else {
        const r = await _withTimeout(voiceProvider.speak("Capability test.", { who: "butler" }), 15000);
        // A damaged voice file comes back as VOICE_MODEL_DAMAGED with a fix: offer
        // the one-click re-download instead of a raw onnxruntime error.
        const damaged = !!(r && r.error === "VOICE_MODEL_DAMAGED");
        step("Voice (speak)", !!(r && r.ok), r && r.ok ? "spoke a test phrase" : `couldn't speak: ${voiceProvider.redactPaths((r && (r.message || r.error)) || "failed")}`,
          damaged ? { tip: "The voice file is damaged or incomplete — press Re-download the voice to fetch a fresh copy.", fix: r.fix || { action: "voice:redownload", label: "Re-download the voice" } } : null);
      }
    } catch (e) { step("Voice (speak)", false, String(e)); }

    // 9) Talk to the AIs — a real reverse-a-token ping into each live pane.
    // The panes are independent, so they're pinged at the same time: the wait
    // for replies is now one reply-timeout (~45s worst case), not three in a row.
    await Promise.all(SITE_IDS.map(async (site) => {
      const label = (SITES[site] && SITES[site].label) || site;
      try {
        if (!state.enabled[site]) { step(`Talk to ${label}`, null, "not set up (optional) — not enabled as a participant"); return; }
        const view = siteViews[site];
        const url = view ? view.webContents.getURL() : "";
        if (!view || !url || /^about:blank/.test(url)) { step(`Talk to ${label}`, null, "not set up — no page loaded; open/sign in to this AI first"); return; }
        if (tunerInFlight.active || selftestInFlight.has(site)) { step(`Talk to ${label}`, null, "skipped — a connection test is already running"); return; }
        if (state.manager && state.manager.pendingModels && state.manager.pendingModels.includes(site)) { step(`Talk to ${label}`, null, "skipped — the butler is mid-task with this pane"); return; }
        const limitMs = SELFTEST_TIMEOUT_MS + 10000;
        const r = await _withTimeout(runConnectivityTest(site), limitMs, () => ({ ok: false, error: `no reply within ${Math.round(limitMs / 1000)}s` }));
        step(`Talk to ${label}`, !!(r && r.ok), r && r.ok ? "sent a message and got the right reply back" : `no good reply: ${(r && (r.error || r.stage)) || "failed"}`);
      } catch (e) { step(`Talk to ${label}`, false, String(e)); }
    }));

    const okCount = checks.filter((c) => c.ok === true).length;
    const failCount = checks.filter((c) => c.ok === false).length;
    logEvent("capability-test-done", { okCount, failCount, total: checks.length });
    return { ok: true, deep: true, checks, okCount, total: checks.length, failCount };
  } finally {
    capabilityTestInFlight = false;
  }
}
ipcMain.handle("butler:capability-test", async () => { try { return await butlerCapabilityTest(); } catch (e) { return { ok: false, error: String(e) }; } });

// Install everything that's missing, keystone-first (Open Interpreter before the
// rest, so once it's in the butler can drive the remaining installs and CONTROL
// it via RUN_CODE). Each install auto-wires the capability on success. Progress
// streams over the existing "setup-progress" channel.
ipcMain.handle("butler:install-missing", async () => {
  try {
    const sc = await butlerSelfCheck();
    const missing = sc.missing || [];
    if (!missing.length) {
      const unknown = sc.unknown || [];
      // Don't announce "all installed" when some couldn't be checked.
      const line = unknown.length ? `Nothing to install that I could confirm — couldn't check: ${unknown.join(", ")}. Run 🩺 System Check for the reason.` : "Everything is already installed ✓";
      broadcast("setup-progress", { line, done: true, ok: !unknown.length });
      return { ok: true, missing: [], unknown, results: [] };
    }
    // Keystone first: Open Interpreter, then the rest in setup-manager's order.
    const order = setupManager.AUTO_ORDER.filter((id) => missing.includes(id));
    for (const id of missing) if (!order.includes(id)) order.push(id);
    logEvent("install-missing-start", { order });
    const results = [];
    for (const id of order) {
      broadcast("setup-progress", { target: id, line: `▶ installing ${id}…`, step: true });
      let r; try { r = await setupManager.install(id, { onProgress: (line) => broadcast("setup-progress", { target: id, line }) }); } catch (e) { r = { ok: false, error: String(e) }; }
      if (r && r.ok) { try { await autoWireAfterSetup(id); } catch (_) {} }
      results.push({ target: id, ok: !!(r && r.ok), error: (r && r.error) || null });
      broadcast("setup-progress", { target: id, line: r && r.ok ? `✓ ${id}` : `⚠ ${id}: ${r && r.error}`, step: true, ok: !!(r && r.ok) });
    }
    refreshSetupStatus();
    const okN = results.filter((r) => r.ok).length;
    broadcast("setup-progress", { line: `Install finished: ${okN}/${results.length} installed`, done: true, ok: okN > 0 });
    logEvent("install-missing-done", { installed: okN, total: results.length });
    return { ok: true, missing, results, installed: okN };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// The butler introduces himself + the conversation rules to the chat AIs, so
// they know who's coordinating them and how the message envelope works. Sent
// only when you press the button — nothing goes out on its own.
function butlerIntroMessage(target) {
  const name = String(target || "").toUpperCase() || "YOU";
  const on = lockersOn(); // 📁 lockers off (the default): the intro doesn't teach [TO: TERMINAL]
  return (
    "Quick orientation before we work together.\n\n" +
    "WHO'S COORDINATING: a local \"Butler\" (a supervisor AI running on this machine) is running this conversation. It plans the work and passes messages between you and the other assistants (ChatGPT, Claude, Gemini). You are one of those assistants — the Butler may ask you to do part of a task and then combine your answer with the others.\n\n" +
    "HOW MESSAGES WORK (important — or your reply is not delivered):\n" +
    "• START every message with a routing tag: [TO: USER] (answer the person) / [TO: CHATGPT] / [TO: CLAUDE] / [TO: GEMINI] / [TO: ALL] / " +
    (on ? "[TO: TERMINAL] (your own private folder on this PC — file commands in a ``` code block, `help` lists them; results come back as [FROM: TERMINAL]) / " : "") + "[TO: NONE]\n" +
    "• END every message with your own closing tag: [FROM: " + name + "]\n" +
    "The closing [FROM: ...] tag is how the app knows your message is finished — put nothing after it." +
    (on ? lockerGuide(target) : "") + "\n\n" +
    "Please confirm you understand, using the envelope: start with [TO: USER] and end with [FROM: " + name + "]."
  );
}
async function butlerSendIntro(targets) {
  const list = (Array.isArray(targets) && targets.length ? targets : SITE_IDS.filter((s) => state.enabled[s])).filter((s) => SITES[s]);
  if (!list.length) return { ok: false, error: "NO_TARGETS" };
  const results = {};
  for (const t of list) results[t] = await sendTextTo(t, butlerIntroMessage(t), null);
  logEvent("butler-intro-sent", { targets: list });
  return { ok: true, targets: list, results };
}
ipcMain.handle("butler:send-intro", async (_evt, { targets } = {}) => { try { return await butlerSendIntro(targets); } catch (e) { return { ok: false, error: String(e) }; } });

ipcMain.handle("window:toggle-collapse", (_evt, { which }) => {
  const target = targetWindow(which);
  const entry = windowCollapse[which];
  if (!target || !entry || (typeof target.isDestroyed === "function" && target.isDestroyed())) return { ok: false, error: "NO_WINDOW" };
  const has = (fn) => typeof target[fn] === "function";
  const maximized = () => has("isMaximized") && target.isMaximized();

  if (!entry.collapsed) {
    // ISS-016: save the NORMAL bounds — a maximized rect would restore as a
    // huge non-maximized window, and setBounds() on a maximized window is unreliable.
    entry.wasMaximized = maximized();
    if (entry.wasMaximized && has("unmaximize")) target.unmaximize();
    const normal = entry.wasMaximized && has("getNormalBounds") ? target.getNormalBounds() : target.getBounds();
    entry.savedBounds = normal;
    entry.savedMinSize = has("getMinimumSize") ? target.getMinimumSize() : null;
    // setBounds() is OUTER size; keep COLLAPSED_HEIGHT of content (the in-page
    // titlebar with the expand button) visible below the native frame.
    const [, contentH] = target.getContentSize();
    const height = COLLAPSED_HEIGHT + Math.max(0, normal.height - contentH);
    if (has("setMinimumSize")) target.setMinimumSize(Math.min(200, normal.width), height);
    target.setBounds({ x: normal.x, y: normal.y, width: normal.width, height });
    entry.collapsed = true;
  } else {
    if (maximized() && has("unmaximize")) target.unmaximize(); // e.g. titlebar double-clicked while collapsed
    const { savedBounds, savedMinSize, wasMaximized } = entry;
    resetWindowCollapse(which);
    if (has("setMinimumSize")) target.setMinimumSize(...(Array.isArray(savedMinSize) ? savedMinSize : [0, 0]));
    if (savedBounds) {
      // Keep wherever the user dragged the collapsed bar; restore the size.
      const here = target.getBounds();
      target.setBounds({ x: here.x, y: here.y, width: savedBounds.width, height: savedBounds.height });
    }
    if (wasMaximized && has("maximize")) target.maximize();
  }

  logEvent("window-collapse-changed", { which, collapsed: entry.collapsed });
  broadcast("window-collapse-changed", { which, collapsed: entry.collapsed });
  // Re-fit the views now (after the renderer has been told to show/hide #wrap)
  // instead of trusting the 'resize' pass, which measured the old DOM state.
  if (which === "automation") { layout(); syncPaneBounds().catch(() => {}); }
  return { ok: true, which, collapsed: entry.collapsed };
});

// --- Local service bridge: AutoInjector as a separately callable service ----
// A thin transport layer over the SAME machinery the UI drives (sendTextTo,
// pollSite state, the Council/House-Rules engine). It reaches nothing internal
// on its own — every capability is handed in as a wrapper below. Localhost-only.
function paneReady(site) {
  const v = siteViews[site];
  if (!v || !v.webContents || v.webContents.isDestroyed()) return false;
  try { if (v.webContents.isLoading && v.webContents.isLoading()) return false; } catch (_) {}
  return true;
}
function bridgeStatus() {
  const participants = SITE_IDS.map((s) => ({
    id: s,
    label: SITES[s] ? SITES[s].label : s,
    enabled: !!state.enabled[s],
    ready: paneReady(s),
    generating: !!state.generating[s],
    waiting: !!state.waiting[s],
    lastResponseId: state.captured[s] ? state.captured[s].id : null,
    rateLimited: !!(state.captured[s] && state.captured[s].isRateLimited),
  }));
  const hr = state.hr;
  return {
    service: "autoinjector",
    participants,
    council: hr && hr.mode ? houseRuleSnapshot() : { active: false, mode: null },
    routing: routingSnapshot(),
    mesh: state.meshActive,
  };
}
function bridgeResponses({ since = 0, limit = 100, site = null } = {}) {
  let rows = state.transcript;
  if (site) rows = rows.filter((t) => t.site === site);
  if (since) rows = rows.filter((t) => t.id > since);
  return rows.slice(-limit).map((t) => ({
    id: t.id, site: t.site, label: t.label, text: t.text, ts: t.ts,
    roundtableTag: t.roundtableTag || null,
    isRateLimited: !!t.isRateLimited,
    isVerdict: !!t.isVerdict,
  }));
}
async function bridgeSendTo(site, text) {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  if (!text || !String(text).trim()) return { ok: false, error: "NEED_TEXT" };
  state.relayEnabled = true; // a user send over the bridge re-engages forwarding after a Stop
  try { dbService.recordUserMessage(String(text), [site]); } catch (_) {}
  // Teach the reply envelope, same as the UI's Compose path, so the reply comes
  // back with its [FROM:] tag and is captured on the baseline path.
  return sendTextTo(site, withEnvelope(String(text), site), null);
}
async function bridgeSendAll(text, targets) {
  if (!text || !String(text).trim()) return { ok: false, error: "NEED_TEXT" };
  const list = (Array.isArray(targets) ? targets : SITE_IDS.filter((s) => state.enabled[s])).filter((s) => SITES[s]);
  if (!list.length) return { ok: false, error: "NO_TARGETS" };
  const results = {};
  for (const s of list) results[s] = await bridgeSendTo(s, text);
  return { results };
}
const serviceBridge = createServiceBridge({
  version: "1.0.0",
  log: logEvent,
  status: bridgeStatus,
  responses: bridgeResponses,
  sendTo: bridgeSendTo,
  sendAll: bridgeSendAll,
  councilStart: startCouncil,
  councilStop: async () => stopCouncil(),
  subscribe: (fn) => { broadcastListeners.add(fn); return () => broadcastListeners.delete(fn); },
  // Open Interpreter "run code / control computer" capability, exposed through
  // the same local API so the merged system (PersonalJarvis, etc.) can drive it.
  interpreter: {
    status: () => interpreterProvider.status(),
    configure: (patch) => interpreterProvider.setSettings(patch),
    run: (task, o) => interpreterProvider.run(task, o),
  },
  // The native "Jarvis": AutoInjector's System AI supervisor, which plans and
  // orchestrates the Council (the 3 web AIs) + Open Interpreter to reach a goal.
  jarvis: {
    status: () => ({ manager: managerSnapshot() }),
    start: async (goal) => startManagedTask(goal),
    stop: async () => stopManagedTask(),
  },
  // N5: the butler's external-tool registry, exposed so the merged system can
  // list and invoke tools (and, later, register MCP servers' tools).
  tools: {
    list: () => toolProvider.list(),
    run: (name, args, o) => toolProvider.run(name, args, o),
  },
  // N2: local voice capability (speak/listen through the offline shim).
  voice: {
    status: () => voiceProvider.status(),
    configure: (patch) => configureVoiceAndSave(patch),
    speak: (text) => voiceProvider.speak(text),
    listen: (o) => voiceProvider.listen(o),
  },
  // Image generation (Stable Diffusion) as a callable capability on the bridge.
  image: {
    status: () => imageProvider.status(),
    configure: (patch) => imageProvider.setSettings(patch),
    generate: (prompt, o) => imageProvider.generate(prompt, o),
  },
  // 🎨 The Akọwe image contract (POST /image/request with a character lock,
  // GET /image/locks, GET /image/backend) — docs/SD_IMAGE_API.md.
  // 🎬 GET /video/backend · POST /video/request (docs/VIDEO_API.md).
  video: {
    backend: () => videoStudio().backendInfo(),
    request: (body) => videoStudio().request(body, `bridge:${String((body && body.from) || "akowe").slice(0, 40)}`),
    // 🎞 POST /video/trailer · GET /video/trailer · POST /video/trailer/cancel
    trailer: (body) => videoTrailer().make(Object.assign({}, body, { from: `bridge:${String((body && body.from) || "akowe").slice(0, 40)}` })),
    trailerStatus: (q) => videoTrailer().status(q || {}),
    trailerCancel: () => videoTrailer().cancel(),
  },
  // 🖨 POST /render/image: SVG / HTML → JPEG / PNG in an offscreen, network-less Chromium page (render-image.js).
  renderer: renderImage.createRenderer({ makeWindow: renderImage.electronWindowFactory(require("electron")), log: logEvent }),
  // 🖨 POST /render/pdf: a self-contained HTML page → PDF (printToPDF) in the same kind of sandbox (render-pdf.js) — Akọwe's 📖 Book Bible.
  pdfRenderer: renderPdf.createPdfRenderer({ makeWindow: renderPdf.electronWindowFactory(require("electron")), log: logEvent }),
  // 📂 POST /dialog/choose-path: Akọwe's "Open a saved book" asks for a book folder (too big to upload); the user picks it here.
  dialogs: {
    choosePath: async (body) => {
      const title = String((body && body.title) || "Choose the saved book's folder").slice(0, 120);
      try { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.focus(); } } catch (_) {}
      const r = await dialog.showOpenDialog(win || undefined, { title, properties: ["openDirectory"] });
      logEvent("dialog-choose-path", { cancelled: !!r.canceled }); // never the path itself
      if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: true, cancelled: true };
      return { ok: true, path: r.filePaths[0] };
    },
  },
  sdStudio: {
    request: (body) => sdStudio().request(body),
    locks: () => sdStudio().locks(),
    addLock: (body) => sdStudio().addLock(body),
    backend: () => sdStudio().backendInfo(),
  },
  // The minimal phone companion: the bridge serves this static shell at /m and
  // the page streams the feed + posts sends back. "Stop" on the phone routes to
  // the same silence-all-relay path as the desktop button.
  mobilePage: loadMobilePage(),
  silence: () => silenceAllRelay(),
});
// Configure Open Interpreter from env at boot (endpoint/model/auto-run), if set.
if (process.env.AUTOINJECTOR_INTERPRETER_ENDPOINT) {
  interpreterProvider.setSettings({
    enabled: true,
    endpoint: process.env.AUTOINJECTOR_INTERPRETER_ENDPOINT,
    model: process.env.AUTOINJECTOR_INTERPRETER_MODEL || "",
    apiKey: process.env.AUTOINJECTOR_INTERPRETER_TOKEN || "",
    autoRun: process.env.AUTOINJECTOR_INTERPRETER_AUTORUN === "1",
  });
}
// Managed mode: let AutoInjector RUN the Open Interpreter shim itself, so the
// user doesn't have to start anything. AUTOINJECTOR_INTERPRETER_SPAWN is the
// command (e.g. "python"); the shim path + port are supplied alongside. It's
// spawned on app-ready and stopped on quit; a failure never blocks startup.
async function startManagedInterpreter(explicitCommand) {
  const command = explicitCommand || process.env.AUTOINJECTOR_INTERPRETER_SPAWN;
  if (!command) return;
  const shim = process.env.AUTOINJECTOR_INTERPRETER_SHIM || path.join(__dirname, "..", "integrations", "open-interpreter", "interpreter_shim.py");
  const port = Number(process.env.AUTOINJECTOR_INTERPRETER_PORT) || 8231;
  try {
    const r = await interpreterProvider.startManaged({
      command,
      args: [shim, "--port", String(port)],
      port,
      env: {
        INTERPRETER_MODEL: process.env.AUTOINJECTOR_INTERPRETER_MODEL || "",
        INTERPRETER_API_BASE: process.env.AUTOINJECTOR_INTERPRETER_API_BASE || "",
      },
      onLog: (kind, text) => logEvent("interpreter-shim", { kind, text: String(text).slice(0, 300) }),
    });
    logEvent(r && r.ok ? "interpreter-managed-started" : "interpreter-managed-failed", r || {});
  } catch (e) { logEvent("interpreter-managed-error", { error: String(e) }); }
}
// N2: like the interpreter shim, the app can run the local voice shim itself.
// AUTOINJECTOR_VOICE_SPAWN is the command (e.g. "python"); the shim path + port
// follow. Spawned on ready, stopped on quit; a failure never blocks startup.
// The Python the app runs voice_shim.py with: AUTOINJECTOR_VOICE_SPAWN when set (taken as is), else the same Python
// the Setup Wizard pip-installs into (setupManager.resolvePython), so the voice engine, piper, whisper and the optional
// Kokoro all live in ONE interpreter. -> { cmd, pre }
// Never break a voice set-up that already works: voice-python.js keeps the remembered Python while it still has the
// voice packages, else takes one that already has them (plain python / python3 — what older versions used — then
// the installer's pick), else the installer's pick. The choice is remembered in the voice settings; probes are cached.
let voicePyProbe = null;
let voicePyChoice = null;
function resetVoicePythonChoice() { voicePyChoice = null; try { if (voicePyProbe && voicePyProbe.clear) voicePyProbe.clear(); } catch (_) {} }
async function chooseVoicePythonNow() {
  if (!voicePyProbe) voicePyProbe = voicePython.makeProbe();
  let pick = null;
  try { const py = await setupManager.resolvePython(); if (py && !py.missing && py.cmd) pick = { cmd: py.cmd, pre: Array.isArray(py.pre) ? py.pre : [] }; } catch (_) {}
  const win = process.platform === "win32";
  const plain = [{ cmd: setupManager.pythonBin(), pre: [] }, { cmd: win ? "python" : "python3", pre: [] }, { cmd: win ? "python3" : "python", pre: [] }];
  const remembered = voiceProvider.getSettings().python;
  const c = await voicePython.chooseVoicePython({ remembered, plain, installerPick: pick, probe: voicePyProbe });
  if (!c) return null;
  const chosen = { cmd: c.cmd, pre: c.pre };
  if (!remembered || remembered.cmd !== chosen.cmd || remembered.pre.join(" ") !== chosen.pre.join(" ")) {
    voiceProvider.setSettings({ python: chosen });
    state.voiceConfig = voiceProvider.getSettings();
    saveStateDebounced();
  }
  logEvent("voice-python", { why: c.why, exe: path.basename(chosen.cmd), pre: chosen.pre.join(" ") || null });
  return chosen;
}
async function voiceLaunchPython(explicitCommand) {
  const spawnEnv = process.env.AUTOINJECTOR_VOICE_SPAWN;
  if (spawnEnv) return { cmd: spawnEnv, pre: [] };
  if (explicitCommand && explicitCommand !== setupManager.pythonBin()) return { cmd: explicitCommand, pre: [] };
  if (!voicePyChoice) voicePyChoice = chooseVoicePythonNow().catch(() => null);
  const c = await voicePyChoice;
  if (!c) voicePyChoice = null;
  return c || (explicitCommand ? { cmd: explicitCommand, pre: [] } : null);
}
async function startManagedVoice(explicitCommand) {
  if (!explicitCommand && !process.env.AUTOINJECTOR_VOICE_SPAWN) return;
  const py = await voiceLaunchPython(explicitCommand);
  if (!py) return;
  const command = py.cmd;
  const shim = process.env.AUTOINJECTOR_VOICE_SHIM || path.join(__dirname, "..", "integrations", "voice", "voice_shim.py");
  const port = Number(process.env.AUTOINJECTOR_VOICE_PORT) || 8232;
  try {
    const r = await voiceProvider.startManaged({
      command,
      args: [...py.pre, shim, "--port", String(port)],
      port,
      env: {
        VOICE_TTS_MODEL: process.env.AUTOINJECTOR_VOICE_TTS_MODEL || "",
        VOICE_STT_MODEL: process.env.AUTOINJECTOR_VOICE_STT_MODEL || "",
        VOICE_MODELS_DIR: (() => { try { return outputManager.modelsDir("voice"); } catch (_) { return ""; } })(), // every piper voice there (🔊 one per speaker)
        VOICE_KOKORO_DIR: (() => { try { return path.join(outputManager.modelsDir("voice"), voiceCatalog.KOKORO.folder); } catch (_) { return ""; } })(), // ✨ optional Kokoro model
        VOICE_KOKORO_DEVICE: voiceProvider.getSettings().kokoroDevice || "cpu",
      },
      onLog: (kind, text) => logEvent("voice-shim", { kind, text: String(text).slice(0, 300) }),
    });
    logEvent(r && r.ok ? "voice-managed-started" : "voice-managed-failed", r || {});
  } catch (e) { logEvent("voice-managed-error", { error: String(e) }); }
}
// --- Butler self-install (setup-manager) --------------------------------------
// Wire the installer engine to the app's real capabilities: where model files go,
// how to pull an Ollama model, whether Ollama is present, and how to open a page.
function configureSetupManager() {
  try {
    setupManager.configure({
      modelsDir: (cat) => outputManager.modelsDir(cat),
      pullOllamaModel: (model, onProgress) => ollamaManager.pull(model, (line) => { try { onProgress && onProgress(line); } catch (_) {} broadcast("ollama-progress", { model, line }); }),
      detectOllama: () => ollamaManager.detect(),
      // Which models are downloaded — asks the app's own Ollama if it's running,
      // else the default one. Short limit: this feeds the System Check.
      listOllamaModels: () => { const ms = ollamaManager.managedStatus(); return ollamaManager.listInstalled(ms.running ? ms.endpoint : undefined, 3000); },
      openExternal: (url) => { try { if (shell && url) shell.openExternal(url); } catch (_) {} },
    });
  } catch (e) { logEvent("setup-configure-error", { error: String(e) }); }
}

// Refresh the cached install-state map (never blocks; best-effort). Broadcasts so
// any open UI reflects it. Called at startup and after each install.
function refreshSetupStatus() {
  setupManager.detectAll().then((all) => {
    for (const [id, v] of Object.entries(all)) state.setupStatus[id] = v && v.installed;
    broadcast("setup-status", { status: state.setupStatus });
  }).catch(() => {});
}

// After a target installs, turn the capability on so the butler can use it the
// very next turn — the point of the whole feature is that the user (and butler)
// shouldn't have to configure anything by hand.
async function autoWireAfterSetup(target) {
  const py = setupManager.pythonBin();
  if (target === "open-interpreter") {
    // The keystone: start the code shim so RUN_CODE works immediately.
    await startManagedInterpreter(py);
    logEvent("setup-autowire", { target, wired: "interpreter-shim" });
  } else if (target === "voice" || target === "voice-model") {
    if (target === "voice") resetVoicePythonChoice(); // the packages may now be in another Python: look again
    // (Re)start the voice shim; if a model was just downloaded, point at it.
    let ttsModel = process.env.AUTOINJECTOR_VOICE_TTS_MODEL || "";
    try {
      const voiceDir = outputManager.modelsDir("voice");
      const onnx = fs.readdirSync(voiceDir).find((f) => f.endsWith(".onnx"));
      if (onnx) ttsModel = path.join(voiceDir, onnx);
    } catch (_) {}
    if (ttsModel) process.env.AUTOINJECTOR_VOICE_TTS_MODEL = ttsModel;
    await startManagedVoice(py);
    logEvent("setup-autowire", { target, wired: "voice-shim", ttsModel: ttsModel ? path.basename(ttsModel) : null });
  }
  // ollama-model / stability-matrix need no in-app wiring.
}

// The local bridge can run tools and code, so it must never be open: if the
// operator didn't supply a token we generate one and persist it (0600) so trusted
// local callers — the merged supervisor, the Python shim — can read it, while a
// drive-by web page cannot. Returns the token string.
function bridgeToken() {
  if (process.env.AUTOINJECTOR_BRIDGE_TOKEN) return process.env.AUTOINJECTOR_BRIDGE_TOKEN;
  const gen = () => require("crypto").randomBytes(24).toString("hex");
  try {
    const f = path.join(userDataDir(), "autoinjector-bridge-token.txt");
    let t = "";
    try { t = String(fs.readFileSync(f, "utf8")).trim(); } catch (_) {}
    if (!t) { t = gen(); fs.writeFileSync(f, t, { mode: 0o600 }); }
    return t;
  } catch (_) { return gen(); }
}

// --- Phone companion -----------------------------------------------------------
// The bridge serves a minimal phone page (mobile.html). Loaded once at boot.
function loadMobilePage() {
  try { return fs.readFileSync(path.join(__dirname, "mobile.html"), "utf8"); }
  catch (_) { return null; }
}
// First non-internal IPv4 — the address a phone on the same Wi-Fi uses to reach
// the PC. Best-effort; null if it can't be determined.
function lanAddress() {
  try {
    const ifaces = require("os").networkInterfaces();
    for (const name of Object.keys(ifaces)) {
      for (const ni of ifaces[name] || []) {
        if (ni && ni.family === "IPv4" && !ni.internal && ni.address) return ni.address;
      }
    }
  } catch (_) {}
  return null;
}
// LAN access is OFF by default (localhost only): binding to the network is a
// deliberate opt-in, remembered in a tiny sidecar file so it survives restarts.
function phoneLanFile() { return path.join(userDataDir(), "autoinjector-phone.json"); }
// 📱 RETIRED: the bridge can run code and tools, so it no longer goes on the Wi-Fi from a switch (an old "on" is
// ignored). Phones use the separate 📱 phone app server (phone-main.js), which can only do the phone's few things.
// AUTOINJECTOR_BRIDGE_HOST=0.0.0.0 still works for someone who sets it on purpose.
function phoneLanEnabled() {
  return process.env.AUTOINJECTOR_BRIDGE_HOST === "0.0.0.0";
}
function setPhoneLanEnabled(on) { try { fs.writeFileSync(phoneLanFile(), JSON.stringify({ lan: !!on })); } catch (_) {} }

let bridgeRuntime = { host: "127.0.0.1", port: 8765, token: null, lan: false };
function phoneInfo() {
  const lanEnabled = bridgeRuntime.lan && bridgeRuntime.host === "0.0.0.0";
  const ip = lanAddress();
  const reachHost = lanEnabled && ip ? ip : "127.0.0.1";
  const token = bridgeRuntime.token;
  const url = token ? `http://${reachHost}:${bridgeRuntime.port}/m?token=${encodeURIComponent(token)}` : null;
  return { ok: true, url, lanEnabled, lanIp: ip, port: bridgeRuntime.port, hasToken: !!token };
}
ipcMain.handle("phone:info", () => phoneInfo());
ipcMain.handle("phone:set-lan", async () => {
  setPhoneLanEnabled(false); // retired: see phoneLanEnabled(); the 📱 Phone window (phoneapp:*) is the phone now
  logEvent("phone-lan-changed", { enabled: false, retired: true });
  return Object.assign(phoneInfo(), { ok: false, error: "RETIRED", words: "Use the 📱 Phone window to connect your phone." });
});

// 📱 The phone app (phone-main.js · phone-server.js · phone-app.html): its own small server on the home Wi-Fi, off
// until turned on in the 📱 Phone window. The phone can send to the AIs and stop them, pause / continue the book and
// answer its questions, read chapters, and talk to Alfred — nothing else (no files, no commands, no settings).
// 🌍 The Tailscale command line (installed by the Tailscale app): { code, out } or null when Tailscale isn't installed.
function runTailscale(args, timeoutMs) {
  const { spawn } = require("child_process");
  const cands = process.platform === "win32"
    ? [path.join(process.env.ProgramFiles || "C:\\Program Files", "Tailscale", "tailscale.exe"), "tailscale.exe"]
    : process.platform === "darwin" ? ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "tailscale"] : ["tailscale"];
  const tryOne = (i) => new Promise((resolve) => {
    if (i >= cands.length) { resolve(null); return; }
    const c = cands[i];
    if (path.isAbsolute(c) && !fs.existsSync(c)) { tryOne(i + 1).then(resolve); return; }
    let out = "";
    let child;
    try { child = spawn(c, args, { windowsHide: true }); } catch (_) { tryOne(i + 1).then(resolve); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch (_) {} }, timeoutMs || 15000);
    child.stdout.on("data", (b) => { if (out.length < 200000) out += b; });
    child.stderr.on("data", (b) => { if (out.length < 200000) out += b; });
    child.on("error", (e) => { clearTimeout(timer); if (e && e.code === "ENOENT") tryOne(i + 1).then(resolve); else resolve({ code: -1, out: String(e && e.message) }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code == null ? -1 : code, out }); });
  });
  return tryOne(0);
}
let _phoneApp = null;
function phoneApp() {
  if (_phoneApp) return _phoneApp;
  const file = (f, type) => ({ type, body: () => { try { return fs.readFileSync(path.join(__dirname, f)); } catch (_) { return null; } } });
  const manifest = JSON.stringify({ name: "AutoInjector", short_name: "AutoInjector", start_url: "/", display: "standalone", background_color: "#0f1115", theme_color: "#0f1115",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any maskable" }] });
  _phoneApp = require("./phone-main").createPhone({
    settingsFile: path.join(userDataDir(), "autoinjector-phone-app.json"),
    participants: () => bridgeStatus().participants,
    replies: (o) => bridgeResponses(o),
    sendTo: (site, text) => bridgeSendTo(site, text),
    stopAll: () => silenceAllRelay(),
    akowe: (method, p, body) => akoweApi(method, p, body, 8000),
    alfred: (channel, payload) => require("./alfred-main").invokeChannel(channel, payload),
    qr: (text) => require("qrcode").toString(text, { type: "svg", margin: 1, errorCorrectionLevel: "M" }),
    interfaces: () => require("os").networkInterfaces(),
    hostname: () => require("os").hostname(),
    tailscale: (args, ms) => runTailscale(args, ms), // 🌍 from anywhere
    // 🖥 the whole control panel on the phone: the same handlers as the Windows panel (ipcHandlerMap)
    ipcCall: async (channel, args) => {
      const fn = ipcHandlerMap.get(channel);
      if (!fn) throw new Error(`no such action: ${channel}`);
      return fn({ sender: controlsView ? controlsView.webContents : null, fromPhone: true }, ...(args || []));
    },
    preloadSource: () => fs.readFileSync(path.join(__dirname, "preload.js"), "utf8"),
    appFile: (name) => (/^[A-Za-z0-9_\-]+\.(js|html)$/.test(name) ? fs.readFileSync(path.join(__dirname, name), "utf8") : null),
    // 📚 the book app (Akọwe) on the phone, through the phone app's door
    akoweLink: () => { const l = akoweServer && akoweServer.startLink(); const m = l && /#token=([^&]+)/.exec(l); return m ? { token: decodeURIComponent(m[1]) } : null; },
    akowePort: () => { try { const st = akoweServer && akoweServer.status(); return st && st.ready ? st.port : 0; } catch (_) { return 0; } },
    // 📺 YouTube on the phone (yt-phone.js): the same yt:* handlers as the tab; 🔔 real push (phone-push.js, sealed keys)
    ytCall: (channel, payload) => { const fn = ipcHandlerMap.get(channel); if (!fn || !/^yt:/.test(channel)) throw new Error("no such action"); return fn({ fromPhone: true }, payload || {}); },
    ytHas: (channel) => /^yt:/.test(channel) && ipcHandlerMap.has(channel),
    // 🧑‍🎨 Avatars on the phone (av-phone.js): the same av:* handlers as the tab (av-main.js)
    avCall: (channel, payload) => { const fn = ipcHandlerMap.get(channel); if (!fn || !/^av:/.test(channel)) throw new Error("no such action"); return fn({ fromPhone: true }, payload || {}); },
    avHas: (channel) => /^av:/.test(channel) && ipcHandlerMap.has(channel),
    // 🎬 the Studio on the phone (st-phone.js): the same st:* handlers as the tab (st-main.js)
    stCall: (channel, payload) => { const fn = ipcHandlerMap.get(channel); if (!fn || !/^st:/.test(channel)) throw new Error("no such action"); return fn({ fromPhone: true }, payload || {}); },
    stHas: (channel) => /^st:/.test(channel) && ipcHandlerMap.has(channel),
    pushFile: path.join(userDataDir(), "autoinjector-phone-push.json"), secrets: secretStore,
    host: process.env.AUTOINJECTOR_PHONE_HOST || "0.0.0.0",
    port: Number(process.env.AUTOINJECTOR_PHONE_PORT) || undefined, // tests pick their own port
    log: (kind, detail) => logEvent(kind, detail),
    files: {
      "/": file("phone-app.html", "text/html; charset=utf-8"),
      "/phone-app.js": file("phone-app.js", "text/javascript; charset=utf-8"),
      "/phone-app.css": file("phone-app.css", "text/css; charset=utf-8"),
      "/icon.svg": file("phone-icon.svg", "image/svg+xml"),
      "/manifest.webmanifest": { type: "application/manifest+json", body: manifest },
    },
  });
  broadcastListeners.add((channel, payload) => { try { _phoneApp.pushEvent(channel, payload); } catch (_) {} }); // the panel's live updates, to the phone too
  return _phoneApp;
}
let phonePairWin = null;
let phonePairView = null;
function openPhonePairWindow() {
  if (phonePairWin && phonePairView) { try { phonePairWin.focus(); } catch (_) {} return; }
  phonePairWin = new BaseWindow({ width: 820, height: 760, resizable: true, title: "AutoInjector — 📱 Phone" });
  phonePairView = new WebContentsView({ webPreferences: { partition: "phone-pair-ui", preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false } });
  phonePairWin.contentView.addChildView(phonePairView);
  phonePairView.webContents.loadFile(path.join(__dirname, "phone-pair.html"));
  const layout = () => { if (!phonePairWin || !phonePairView) return; const [w, h] = phonePairWin.getContentSize(); phonePairView.setBounds({ x: 0, y: 0, width: w, height: h }); };
  layout();
  phonePairWin.on("resize", layout);
  phonePairWin.on("closed", () => { phonePairWin = null; phonePairView = null; });
}
const phoneSafe = (fn) => async (_evt, p) => { try { return await fn(p || {}); } catch (e) { logEvent("phone-app-error", { error: String((e && e.message) || e).slice(0, 200), severity: "warn" }); return { ok: false, error: "PHONE_ERROR", words: `The phone connection hit a problem: ${e && e.message}` }; } };
ipcMain.handle("phoneapp:window", phoneSafe(() => { openPhonePairWindow(); return { ok: true }; }));
ipcMain.handle("phoneapp:status", phoneSafe(() => phoneApp().status()));
ipcMain.handle("phoneapp:set-enabled", phoneSafe((p) => phoneApp().setEnabled(p.on === true)));
ipcMain.handle("phoneapp:new-key", phoneSafe(() => phoneApp().newKey()));
ipcMain.handle("phoneapp:secure", phoneSafe((p) => phoneApp().setSecure(p.on === true))); // 🌍 🔒 Tailscale's https link on / off

async function startServiceBridge() {
  if (process.env.AUTOINJECTOR_BRIDGE === "0") return; // opt-out (tests set this)
  const port = Number(process.env.AUTOINJECTOR_BRIDGE_PORT) || 8765;
  const lan = phoneLanEnabled();
  const host = process.env.AUTOINJECTOR_BRIDGE_HOST || (lan ? "0.0.0.0" : "127.0.0.1");
  const token = bridgeToken();
  // Off by default: even an authenticated caller can't run a risk:"ask" tool over
  // the bridge unless the operator explicitly turns this on.
  const allowRiskyTools = process.env.AUTOINJECTOR_BRIDGE_ALLOW_RISKY === "1";
  try {
    const r = await serviceBridge.start({ port, host, token, allowRiskyTools });
    if (r && r.ok) {
      bridgeRuntime = { host, port: r.port, token, lan };
      let tokenFile = null;
      try { tokenFile = path.join(userDataDir(), "autoinjector-bridge-token.txt"); } catch (_) {}
      logEvent("bridge-started", { url: r.url, tokenProtected: true, tokenFile, allowRiskyTools, lan });
    } else logEvent("bridge-start-failed", { error: r && r.error });
  } catch (e) { logEvent("bridge-start-error", { error: String(e) }); }
}

// The user wants the one "stuff and thing" folder to live INSIDE the AutoInjector
// app folder (e.g. …/GitHub/AutoInjector/stuff and thing), next to the program —
// not under Documents. That's the folder one level above this desktop-app dir.
// If that location isn't writable (e.g. a packaged app installed read-only), fall
// back to Documents/AutoInjector so downloads/creations still have a home.
function contentAppFolder() {
  const appFolder = path.join(__dirname, "..");
  try {
    fs.mkdirSync(appFolder, { recursive: true });
    fs.accessSync(appFolder, fs.constants.W_OK);
    return appFolder;
  } catch (_) {
    try { return path.join(app.getPath("documents"), "AutoInjector"); } catch (_) { return appFolder; }
  }
}
// Where "stuff and thing" lives (content-home.js): the folder remembered OUTSIDE the app (so a fresh copy of
// AutoInjector keeps your downloads), else an earlier copy's folder when this one is still empty, else this copy's.
let contentChoice = null;
function contentBaseFolder() {
  if (contentChoice) return contentChoice.root;
  const appFolder = contentAppFolder();
  // The test harness (and anyone who wants the old behaviour) can turn the remember + look-around off.
  if (process.env.AUTOINJECTOR_CONTENT_SCAN === "0") { contentChoice = { root: appFolder, reason: "default", others: [], off: true }; return appFolder; }
  try {
    contentChoice = contentHome.chooseRoot({ appFolder, userData: userDataDir(), home: app.getPath("home") });
  } catch (_) { contentChoice = { root: appFolder, reason: "default", others: [] }; }
  return contentChoice.root;
}
function contentRootsInfo(fresh) {
  const current = contentBaseFolder();
  let others = (contentChoice && contentChoice.others) || [];
  if (fresh) { try { others = contentHome.findOtherRoots({ home: app.getPath("home"), appFolder: current }); } catch (_) { others = []; } }
  others = others.filter((o) => path.resolve(o.root) !== path.resolve(current));
  return { ok: true, current, dir: path.join(current, contentHome.STUFF), reason: contentChoice ? contentChoice.reason : "default", remembered: contentHome.readRemembered(userDataDir()), others: others.map((o) => ({ root: o.root, dir: o.dir, what: o.what, bytes: o.bytes })) };
}
// 📁 Where everything is — and moving an older ComfyUI into "stuff and thing".
function foldersPlaces() {
  let akoweData = null; try { akoweData = (require("./akowe-server").dataDirCandidates() || [])[0] || null; } catch (_) {}
  let sm = null; try { const f = (require("./sd-library").findStabilityMatrix() || [])[0]; sm = f ? f.library : null; } catch (_) {}
  try { sdInstallerInst(); } catch (_) {}
  return { stuffDir: outputManager.root(), comfy: comfyChoice || {}, userData: userDataDir(), ollamaStore: ollamaManager.defaultStoreDir(), akoweData, stabilityMatrix: sm };
}
ipcMain.handle("folders:map", async () => { try { return { ok: true, rows: foldersMod.map(foldersPlaces()), comfy: comfyChoice || null }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } });
ipcMain.handle("folders:open", async (_e, a) => {
  try {
    const want = String((a && a.path) || "");
    const rows = foldersMod.map(foldersPlaces(), { sizes: false });
    if (!rows.some((r) => r.path === want && r.exists)) return { ok: false, error: "I only open the folders in this list." };
    const err = await shell.openPath(want); return err ? { ok: false, error: err } : { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});
ipcMain.handle("folders:move-comfy", async () => {
  try {
    sdInstallerInst();
    const c = comfyChoice || {};
    if (c.where !== "legacy") return { ok: false, error: c.where === "stuff" ? "ComfyUI is already in \"stuff and thing\"." : "There's no older ComfyUI to move." };
    let inUse = false; try { inUse = foldersMod.comfyInUse(sdRunner().status(), sdInstallerInst().status()); } catch (_) {}
    if (inUse) return { ok: false, error: "Stop ComfyUI first (🎨 Images → ⚙ Start & install → Stop), then move it." };
    const to = foldersMod.layout(outputManager.root()).comfyHome;
    const r = await foldersMod.moveComfy({ from: c.home, to, onProgress: (m) => broadcast("sd-install", { phase: "move", message: m }) });
    logEvent("comfy-move", { ok: !!r.ok, how: r.how || null });
    if (r.ok) setTimeout(() => { try { app.relaunch(); app.exit(0); } catch (_) {} }, 800);
    return r.ok ? Object.assign({ restarting: true }, r, { message: `${r.message} AutoInjector restarts to use it.` }) : r;
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});
ipcMain.handle("content:roots", (_e, a) => { try { return contentRootsInfo(!!(a && a.fresh)); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } });
ipcMain.handle("content:use-root", (_e, a) => {
  try {
    const root = a && typeof a === "object" ? a.root : a;
    if (!root || !fs.existsSync(path.join(String(root), contentHome.STUFF))) return { ok: false, error: "That folder has no \"stuff and thing\" in it." };
    if (!contentHome.remember(userDataDir(), String(root), undefined, "user")) return { ok: false, error: "I couldn't save the choice." };
    logEvent("content-root", { step: "use", reason: "user" });
    if (!(a && a.noRestart)) setTimeout(() => { try { app.relaunch(); app.exit(0); } catch (_) {} }, 600);
    return { ok: true, restarting: !(a && a.noRestart), message: `✓ AutoInjector will use ${path.join(String(root), contentHome.STUFF)} — restarting…` };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// --- Akọwe bridge (experimental, OFF by default) ------------------------
// docs/AKOWE_AUTOINJECTOR_BRIDGE.md is normative. A loopback-only HTTP
// server (akowe-bridge.js, pure Node) lets Akọwe send one prompt to one
// pane and get the next captured reply back. Sends go through sendTextTo() —
// so the per-pane send queue, retries, ledger and [MSG #] numbering all apply —
// wrapped with withEnvelope() so the reply closes with [FROM: <SITE>]. The
// matching capture is handed to the bridge from pollSite() and is never relayed.
// The bearer token lives in userData/akowe-bridge-token (mode 0600; on
// Windows chmod is a no-op and the per-user userData ACLs protect it) — never in
// the state file, never logged, never in a URL.
let akoweBridge = null;
let akoweStartError = null;
// Session activity feed for the panel: every text-free bridge event (see
// akowe-bridge.js recordEvent) plus a few app-side ones (key changed,
// start failed, link test), each with a plain-English "say" line. Kept here
// (not only in the bridge) so it survives turning the bridge off and on.
const AKOWE_ACTIVITY_MAX = 50;
const akoweActivity = [];
function akoweNoteActivity(ev) {
  const e = Object.assign({}, ev);
  if (!e.at) e.at = Date.now();
  if (!e.say) { const d = akoweBridgeMod.describeEvent(e, siteLabel); e.say = d.say; e.tone = e.tone || d.tone; }
  akoweActivity.push(e);
  if (akoweActivity.length > AKOWE_ACTIVITY_MAX) akoweActivity.shift();
  // Deferred so a snapshot taken during start()/stop() sees the settled state.
  setImmediate(() => { try { broadcast("akowe-activity", { event: e, status: akoweStatusSnapshot() }); } catch (_) {} });
  return e;
}
function akoweBridgePort() {
  const p = Number(akoweLegacy.aiEnv("PORT")); // AUTOINJECTOR_AKOWE_PORT (or the old AUTOINJECTOR_BOOKFORGE_PORT)
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : akoweBridgeMod.DEFAULT_PORT;
}
// True while the bridge's prompt to this site has been typed and its answer is
// still due (pollSite then never nags that pane about missing tags).
function akoweAwaitingReply(site) {
  try { return !!(akoweBridge && typeof akoweBridge.awaitingReply === "function" && akoweBridge.awaitingReply(site)); } catch (_) { return false; }
}
// Why a pane can't take an Akọwe prompt right now, in plain words (null =
// it can). Not just "the window exists and isn't loading": a page that failed
// to load, or one with no message box (signed out, or the site changed its
// page — the TR-08 page check and every read look for it) is not ready.
function akoweSiteProblem(site) {
  const view = siteViews[site];
  const L = siteLabel(site);
  if (!view || !view.webContents || view.webContents.isDestroyed()) return { code: "NO_PANE", say: `the ${L} window is missing` };
  try { if (typeof view.webContents.isLoading === "function" && view.webContents.isLoading()) return { code: "LOADING", say: `the ${L} page is still loading` }; }
  catch (_) { return { code: "NO_PANE", say: `the ${L} window is missing` }; }
  try { if (selfRepair && selfRepair.teachActive(site)) return { code: "TEACHING", say: `a 🔢 number teach is running for ${L} — follow the box at the top of the Akọwe panel` }; } catch (_) {}
  if (paneLoadFailed[site]) return { code: "LOAD_FAILED", say: `the ${L} page didn't load (${paneLoadFailed[site]}) — reload it` };
  let box = { found: null, signedOut: false };
  try { box = paneHealth.messageBox(site); } catch (_) {}
  if (box.found === null) return { code: "CHECKING", say: `the ${L} page hasn't been checked yet — give it a moment` };
  if (box.found === false) return box.signedOut
    ? { code: "SIGNED_OUT", say: `${L} looks signed out — open its window and log in` }
    : { code: "NO_MESSAGE_BOX", say: `${L}'s message box isn't on the page — open its window (log in, or use 🎯 if the site changed its page)` };
  return null;
}
function akoweSiteReady(site) { return !akoweSiteProblem(site); }

// --- 🎩 Alfred's ask_ai (PR #126): one message to one AI pane, and ITS answer back ----------------------------
// The same machinery an Akọwe bridge request uses: a check-in on that AI makes way first, the message is typed
// with its [MSG #] (sendTextTo's proven send), and the captured reply that answers THAT number is handed to Alfred
// (shown in the conversation, never relayed to the other AIs). A pane an Akọwe request is waiting on is refused
// (never typed into); one Alfred ask per AI at a time. Only site / seq / chars / outcome are logged — never text.
const alfredAsks = {}; // site -> { token: { cancelled, seq }, sentAt, typed, reply: { text } | null }
function alfredAwaitingReply(site) { const a = alfredAsks[site]; return !!(a && a.token && a.token.seq && !a.reply); }
function akoweUsingPane(site) {
  let busy = false;
  try { const st = akoweBridge && akoweBridge.status(); busy = !!(st && st.active && st.active[site]); } catch (_) {}
  return busy || akoweAwaitingReply(site);
}
/** pollSite → a captured turn: does it answer Alfred's ask on this AI? (then he gets it: true) */
function alfredTakeReply(site, turn) {
  const a = alfredAsks[site];
  if (!a || a.reply || !a.token || !a.token.seq || !turn) return false;
  let answers = null;
  try { answers = relayTrace.answersOf(turn.id); } catch (_) { answers = null; }
  const mine = Array.isArray(answers) ? answers.includes(a.token.seq) : (turn.ts || 0) >= a.sentAt;
  if (!mine) return false;
  a.reply = { text: String(turn.text || "") };
  return true;
}
// 🔀 AI lanes (ai-lanes-main.js, installed after 🧑‍🎨 Avatars): the desktop's ask paths (Alfred's ask_ai, 📺, 🧑‍🎨)
// go through lanesAskPane — the pane first, then the AI's API / local-model lane when the pane is broken.
let aiLanesApp = null;
function lanesAskPane(site, text, o) { return aiLanesApp ? aiLanesApp.askPane(site, text, o) : alfredAskPane(site, text, o); }
function paneProblemRaw(site) {
  if (!state.enabled[site]) return { code: "TURNED_OFF", say: `the ${siteLabel(site)} pane is turned off` };
  if (akoweUsingPane(site)) return { code: "AKOWE_USING", say: `Akọwe is using ${siteLabel(site)} for a book` };
  if (alfredAsks[site]) return { code: "BUSY", say: `${siteLabel(site)} is answering another question` };
  const p = akoweSiteProblem(site);
  return p && p.code !== "CHECKING" ? p : null;
}
// attach: a file to upload with the message (🧑‍⚖️ the picture judge); freshChat: open a new chat first, so the
// question never lands in a book's conversation.
async function alfredAskPane(site, text, { timeoutMs = 180000, signal, attach = null, attachCheck = true, freshChat = false } = {}) {
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  if (!state.enabled[site]) return { ok: false, error: "TURNED_OFF" };
  if (akoweUsingPane(site)) { logEvent("alfred-ask-ai", { site, outcome: "AKOWE_USING" }); return { ok: false, error: "AKOWE_USING" }; }
  if (alfredAsks[site]) return { ok: false, error: "BUSY" };
  const problem = akoweSiteProblem(site);
  if (problem && problem.code !== "CHECKING") { logEvent("alfred-ask-ai", { site, outcome: "NOT_READY", code: problem.code }); return { ok: false, error: "NOT_READY", code: problem.code, say: problem.say }; }
  const token = { cancelled: false, seq: null };
  const entry = { token, sentAt: Date.now(), typed: false, reply: null };
  alfredAsks[site] = entry;
  const onAbort = () => { token.cancelled = true; };
  try { if (signal) { if (signal.aborted) token.cancelled = true; else signal.addEventListener("abort", onAbort, { once: true }); } } catch (_) {}
  const t0 = Date.now();
  let outcome = "error";
  try {
    await selfRepairMakeWay(site, token); // a check-in on this AI settles first (bounded), like an Akọwe prompt
    if (token.cancelled) { outcome = "CANCELLED"; return { ok: false, error: "CANCELLED", typed: false }; }
    if (akoweUsingPane(site)) { outcome = "AKOWE_USING"; return { ok: false, error: "AKOWE_USING" }; } // it took the pane meanwhile
    if (freshChat) { try { await selfRepairReload(site, { home: true, why: "alfred" }); } catch (_) {} }
    if (token.cancelled) { outcome = "CANCELLED"; return { ok: false, error: "CANCELLED", typed: false }; }
    if (attach) {
      const at = await attachFileToSite(site, attach, { verify: attachCheck !== false });
      if (!at || !at.ok) { outcome = "ATTACH_FAILED"; return { ok: false, error: "ATTACH_FAILED", code: at && at.error ? String(at.error).slice(0, 40) : undefined, typed: false }; }
      await new Promise((r) => setTimeout(r, Number(process.env.AUTOINJECTOR_JUDGE_UPLOAD_MS) || 4000)); // the site uploads the picture before the message goes
    }
    entry.sentAt = Date.now();
    const res = await sendTextTo(site, withEnvelope(String(text), site), null, { cancelToken: token });
    if (!res || !res.ok) {
      outcome = res && res.error === "CANCELLED" ? "CANCELLED" : "SEND_FAILED";
      return { ok: false, error: outcome, code: res && res.error ? String(res.error).slice(0, 60) : undefined, typed: false };
    }
    entry.typed = true;
    logEvent("alfred-ask-ai", { site, seq: token.seq, chars: String(text).length, step: "sent", verified: res.verified === true ? true : res.verified === false ? false : undefined });
    const capMs = Number(process.env.AUTOINJECTOR_ALFRED_ASK_MAX_MS) || 0; // tests: a short wait
    const end = t0 + Math.max(1000, Math.min(Number(timeoutMs) || 180000, capMs || Infinity));
    while (Date.now() < end) {
      if (entry.reply) { outcome = "answered"; return { ok: true, text: entry.reply.text, seq: token.seq }; }
      if (token.cancelled) { outcome = "CANCELLED"; return { ok: false, error: "CANCELLED", typed: true }; }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (entry.reply) { outcome = "answered"; return { ok: true, text: entry.reply.text, seq: token.seq }; }
    outcome = "TIMEOUT";
    return { ok: false, error: "TIMEOUT", typed: true, seq: token.seq };
  } finally {
    try { if (signal) signal.removeEventListener("abort", onAbort); } catch (_) {}
    if (alfredAsks[site] === entry) delete alfredAsks[site];
    logEvent("alfred-ask-ai", { site, seq: token.seq || undefined, outcome, chars: entry.reply ? entry.reply.text.length : undefined, ms: Date.now() - t0, severity: outcome === "answered" ? undefined : "warn" });
  }
}

// --- P18 self-repair: check-ins, failure classifier, automatic fixes, teach step ---
// The engine lives in self-repair.js (pure, unit-tested); these are its hands on the
// panes. Nothing here ever logs or broadcasts prompt/reply text — only codes, sites,
// steps, outcomes and CSS selectors.
const CHECKIN_TICK_MS = Number(process.env.AUTOINJECTOR_CHECKIN_TICK_MS) || 15000;
const CHECKIN_USER_IDLE_MS = Number(process.env.AUTOINJECTOR_CHECKIN_USER_IDLE_MS) || 120000; // no check-in within 2 min of the user touching that pane
const CHECKIN_STARTUP_DELAY_MS = Number(process.env.AUTOINJECTOR_CHECKIN_STARTUP_DELAY_MS) || 6000; // after the page check that follows a load
const CHECKINS_ENABLED = process.env.AUTOINJECTOR_CHECKIN !== "0"; // tests / power users can switch the automatic ones off (on-demand still works)
const CHECKIN_YIELD_MAX_MS = Number(process.env.AUTOINJECTOR_CHECKIN_YIELD_MS) || 60000; // an Akọwe request waits at most this long for a check-in to settle
const CHECKIN_OWED_DEMAND_MS = Number(process.env.AUTOINJECTOR_CHECKIN_OWED_DEMAND_MS) || 3 * 60000; // an unanswered message to an AI blocks an asked-for check-in this long…
const CHECKIN_OWED_MS = Number(process.env.AUTOINJECTOR_CHECKIN_OWED_MS) || 10 * 60000;       // …and an automatic one this long
const PAGE_SCRIPT_TIMEOUT_MS = Number(process.env.AUTOINJECTOR_PAGE_SCRIPT_TIMEOUT_MS) || 15000;
const RELOAD_WAIT_MS = Number(process.env.AUTOINJECTOR_RELOAD_WAIT_MS) || 45000;
const LEARNED_ROLES = new Set(["input", "send", "assistant", "stop", "user"]);
async function selfRepairRunPage(site, script) {
  const view = siteViews[site];
  if (!view || !view.webContents || view.webContents.isDestroyed()) return { ok: false, error: "NO_VIEW" };
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, error: "SCRIPT_TIMEOUT" }), PAGE_SCRIPT_TIMEOUT_MS); });
  try {
    const r = await Promise.race([Promise.resolve(view.webContents.executeJavaScript(script, true)), timeout]);
    return r && typeof r === "object" ? r : { ok: false, error: "NO_RESULT" };
  } catch (e) { return { ok: false, error: "SCRIPT_FAILED" }; }
  finally { clearTimeout(timer); }
}
// why: what asked for it, for the log ("self-repair" = a self-repair step; "fresh-chat" = Akọwe's
// fresh chat before its next request; "picture" / "alfred" = a fresh chat for a 🎨 / 🎩 job; "you" = the ↻ button)
async function selfRepairReload(site, { home = false, why = "self-repair" } = {}) {
  // ⬇ a file coming in from this pane (or a "Download" the user just clicked) finishes first
  try { await waitForPaneDownloads(site, home ? "opening a fresh chat" : "reloading the page"); } catch (_) {}
  const view = siteViews[site];
  if (!view || !view.webContents || view.webContents.isDestroyed()) return { ok: false };
  const wc = view.webContents;
  const loaded = new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), RELOAD_WAIT_MS);
    try { wc.once("did-finish-load", () => { clearTimeout(t); resolve(true); }); } catch (_) { clearTimeout(t); resolve(false); }
  });
  let url = "";
  try { url = wc.getURL(); } catch (_) {}
  let onSite = false;
  try { const h = new URL(siteHome(site)); const u = new URL(url); onSite = h.protocol === "file:" ? u.protocol === "file:" && u.pathname === h.pathname : u.hostname === h.hostname; } catch (_) {}
  try {
    if (home) wc.loadURL(siteNewChat(site));
    else if (onSite && typeof wc.reload === "function") wc.reload();
    else wc.loadURL(onSite ? url : siteHome(site));
  } catch (_) { return { ok: false }; }
  state.pending[site] = { text: "", sinceTs: Date.now(), reprompted: false };
  if (home) { state.captured[site] = null; capturedCount[site] = null; try { freshChat.reset(site); } catch (_) {} } // a fresh page is a new chat
  logEvent("reload", { site, by: why === "self-repair" ? "self-repair" : String(why).slice(0, 20), freshPage: !!home, note: why === "fresh-chat" ? "a fresh chat for Akọwe's next request (the New chat button did not give an empty chat)" : undefined });
  const ok = await loaded;
  return { ok: ok && !paneLoadFailed[site] };
}
// Why a check-in should NOT go to this AI right now (null = go ahead). level:
// "periodic" (strict), "startup", or "demand" (Akọwe / the user asked).
function selfRepairBusy(site, level) {
  if (!state.enabled[site]) return "inactive";
  const view = siteViews[site];
  if (!view || !view.webContents || view.webContents.isDestroyed()) return "not_ready";
  try { if (typeof view.webContents.isLoading === "function" && view.webContents.isLoading()) return "not_ready"; } catch (_) {}
  if (state.generating[site] || state.stopShown[site]) return "busy";
  if (sendQueues[site]) return "sending";
  if (chatImageHolds(site)) return "image"; // 🎨 ChatGPT is drawing a picture for an image job
  try { const st = akoweBridge && akoweBridge.status(); if (st && st.active && st.active[site]) return "akowe"; } catch (_) {}
  if (akoweAwaitingReply(site)) return "akowe"; // a typed Akọwe prompt (incl. its late window) owes its answer
  if (alfredAsks[site]) return "waiting"; // 🎩 Alfred's ask_ai waits for this AI's answer (PR #126)
  if (forceAcceptUntagged.has(site)) return "sending";
  // A message the app typed into this AI (a relay, the user's, an Akọwe prompt)
  // that still owes its reply: a check-in now would make whose reply is whose
  // ambiguous. (After this long the AI is taken as not answering it.)
  try {
    const owed = relayTrace.openMessages(site).filter((m) => m.kind !== "auto");
    if (owed.some((m) => Date.now() - m.at < (level === "demand" ? CHECKIN_OWED_DEMAND_MS : CHECKIN_OWED_MS))) return "waiting";
  } catch (_) {}
  if (selftestInFlight.has(site) || tunerInFlight.active || testRunInFlight.has(site) || ftState.running || bbState.running || bfLinkTest.running) return "test";
  if (Date.now() - (lastUserInputAt[site] || 0) < CHECKIN_USER_IDLE_MS) return "typing";
  const lr = lastRead[site];
  if (lr && lr.composerEmpty === false && Date.now() - lr.at < 30000) return "typing";
  const waitingFor = state.waiting[site] && state.waitingSince[site] ? Date.now() - state.waitingSince[site] : 0;
  if (waitingFor && waitingFor < (level === "demand" ? CHECKIN_OWED_DEMAND_MS : CHECKIN_OWED_MS)) return "waiting";
  if (level !== "demand") {
    if ((state.hr && state.hr.active) || (state.sequence && state.sequence.active) || (state.manager && ["waiting", "running", "thinking", "executing"].includes(state.manager.status))) return "relay";
    if (Date.now() - (lastActivityAt[site] || 0) < (level === "periodic" ? 5 * 60000 : 20000)) return "recent";
  }
  return null;
}
// An Akọwe request is about to type into `site`: let a check-in there settle
// first (withdrawn if not typed yet), for at most CHECKIN_YIELD_MAX_MS.
async function selfRepairMakeWay(site, token, opts) {
  let how = "none";
  try { how = selfRepair.makeWay(site, opts); } catch (_) { return "none"; }
  if (how === "none" || how === "repairing") return how; // FIX2 1.4: "repairing" = a repair that does not make way for Akọwe
  const t0 = Date.now();
  logEvent("checkin-yield", { site, how, note: "an Akọwe request waits for this AI's check-in to settle" });
  while (Date.now() - t0 < CHECKIN_YIELD_MAX_MS && !(token && token.cancelled)) {
    let busyNow = false;
    try { busyNow = selfRepair.busyWithSite(site); } catch (_) {}
    if (!busyNow) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return how;
}
// RD-2 (fix 2.1): the page search learned THE SAME reader that had just been retired, and an hour later it was
// retired again (a ~30 min outage per cycle). A reader retired in the last RELEARN_AVOID_MS is skipped by the page
// search while anything else fits; when nothing else does it is learned again, and the log says so.
const RELEARN_AVOID_MS = Number(process.env.AUTOINJECTOR_RELEARN_AVOID_MS) || 6 * 3600e3;
function selfRepairAvoidSelectors(site, role) {
  const b = (state.retiredSelectors[site] || {})[role];
  return b && b.selector && Date.now() - (Number(b.retiredAt) || 0) < RELEARN_AVOID_MS ? [b.selector] : [];
}
function selfRepairSaveLearned(site, role, selector, how, extra) {
  if (!SITES[site] || !LEARNED_ROLES.has(role)) return false;
  const sel = String(selector || "").trim();
  if (!sel || sel.length > 300 || badRoleSelector(role, sel)) return false;
  state.learnedSelectors[site] = { ...(state.learnedSelectors[site] || {}), [role]: { selector: sel, how: String(how || "learned").slice(0, 20), learnedAt: Date.now(), version: selfRepairLib.LEARNED_VERSION } };
  saveStateDebounced();
  const again = selfRepairAvoidSelectors(site, role).includes(sel);
  logEvent("selector-learned", { site, role, how, selector: sel, again: again || (extra && extra.again) ? true : undefined,
    note: again ? `${siteLabel(site)}'s page search found only the ${ROLE_WORDS[role] || role} that was set aside a short while ago, so it is used again (nothing else on the page fits)` : undefined });
  return true;
}
const SELF_REPAIR_SAY = {
  slow: (L) => ({ say: `🐢 ${L} is slow right now — it answered its check-in late, so AutoInjector stopped checking and left it alone (it is not broken)`, tone: "info" }),
  fixed: (L, ev) => ({ say: `✔ Fixed — ${L} is working again${ev && ev.how ? ` (${ev.how === "number" ? "✔ Saved — the number teach learned where things are" : ev.how === "teach" ? "you showed AutoInjector where things are" : ev.how === "page-search" || ev.how === "page_search" ? "it found where replies appear" : ev.how === "alternatives" ? "it used another known way to find things" : ev.how === "reload" || ev.how === "reload_home" ? "after reloading its window" : ev.how === "unfreeze" ? "after pressing Stop" : "a check-in worked"})` : ""}`, tone: "ok" }),
  needs_user: (L, ev) => ({ say: `⚠️ ${L} needs you: ${selfRepairLib.describeProblem(ev && ev.code, L).say}`, tone: "warn" }),
  broken: (L, ev) => (ev && ev.ask ? { say: `⚠️ ${L} isn't working and AutoInjector couldn't fix it by itself (${(ev && ev.code) || "UNKNOWN"}). Please use 🎯 on ${L}'s pane, or 🔢 “Do it for me with a number” — Akọwe uses your other AIs meanwhile. (AutoInjector re-checks after 5, 15, then every 60 minutes.)`, tone: "error" } : { say: `✕ ${L} still isn't working (${(ev && ev.code) || "UNKNOWN"}) — Akọwe uses your other AIs`, tone: "error" }),
  teach: (L, ev) => (ev && ev.phase === "type" ? { say: `🔢 Number teach for ${L}: type the number shown into ${L}'s message box and press Send`, tone: "warn" }
    : ev && ev.phase === "asking" ? { say: `🔢 AutoInjector is asking ${L} to write the number backwards…`, tone: "info" }
    : ev && (ev.phase === "failed" || ev.phase === "timeout") ? { say: `🔢 Number teach for ${L} didn't finish${ev.part ? ` — the ${ev.part === "assistant" ? "reply area" : ev.part === "send" ? "Send button" : "message box"} part` : ""}. Use 🎯 for just that part.`, tone: "warn" } : null)
};
// --- Carry on after a check-in / 🔢 teach ---------------------------------------------
// A check-in ("Reply with only this word: …") or a 🔢 teach can land while an AI is
// in the middle of something (a repair check-in after a stall, a 🔢 the user
// started). The AI answers it and then has nothing more to say, so the
// conversation would die there. What the AI was doing is noted BEFORE the
// check-in is typed; once the check-in is over AutoInjector sends ONE follow-up
// (self-repair.js CARRY_ON_TEXT) — with any message it still owed an answer to,
// sent again — as a normal message with its own [MSG #] (never a check-in), so the
// AI's reply is captured and passed on like any other. Nothing is sent to an AI
// that was idle, while a new check-in runs, after Stop AIs Talking, or when a
// House Rule / sequence it was part of was stopped or paused.
const CARRY_ON_RECENT_MS = Number(process.env.AUTOINJECTOR_CARRY_ON_RECENT_MS) || 15 * 60000; // "in the middle of a conversation" = talked this recently
const CARRY_ON_RESEND = 2; // at most this many owed messages are sent again
function carryOnEnabled() { return state.selfRepair.carryOn !== false; }
function carryOnContext(site) {
  if (!carryOnEnabled() || !SITES[site]) return null;
  const now = Date.now();
  const reasons = [];
  let owed = [];
  try {
    // An Akọwe prompt is never "owed" here: while its request is still pending the
    // "akowe" reason below covers it, and once the bridge has answered Akọwe
    // (reply, timeout, late window over) it is finished — no carry-on for it.
    owed = relayTrace.openMessages(site)
      .filter((m) => now - m.at < CARRY_ON_RECENT_MS && !selfRepair.isProbeSeq(site, m.seq) && !selfRepair.isContinueSeq(site, m.seq))
      .filter((m) => { const rec = sentTexts.get(String(m.seq)); return !(rec && rec.bridge); })
      .map((m) => m.seq);
  } catch (_) { owed = []; }
  if (owed.length) reasons.push("owed");
  let akowe = false;
  try { const st = akoweBridge && akoweBridge.status(); akowe = !!(st && st.active && st.active[site]); } catch (_) {}
  if (akowe || akoweAwaitingReply(site)) reasons.push("akowe");
  if (sendQueues[site]) reasons.push("sending");
  const hr = !!(state.hr && state.hr.active);
  const sequence = !!(state.sequence && state.sequence.active);
  const manager = !!(state.manager && ["waiting", "running", "thinking", "executing"].includes(state.manager.status));
  if (hr) reasons.push("house-rule");
  if (sequence) reasons.push("sequence");
  if (manager) reasons.push("manager");
  // A real unfinished job only: a message still owed, a pending Akọwe request, a
  // send under way, a House Rule / sequence / manager run, or an AI-to-AI
  // conversation that auto-forward keeps going. Recent activity alone (the AI
  // talked a while ago, a finished Akọwe request) is NOT a job — the 12×NONE log:
  // "recent" sent the carry-on to idle AIs, which each answered NONE.
  if (meshInvolves(site) && now - (relayConvoAt[site] || 0) < CARRY_ON_RECENT_MS) reasons.push("auto-forward");
  if (!reasons.length) return null;
  return { at: now, reasons, owed, hr, sequence, relayOn: state.relayEnabled !== false };
}
function meshInvolves(site) {
  try { if (state.routing[site] && state.routing[site].size) return true; return SITE_IDS.some((s) => state.routing[s] && state.routing[s].has(site)); } catch (_) { return false; }
}
// Why no follow-up may go out right now (null = send it).
function carryOnBlocked(site, ctx) {
  if (!carryOnEnabled()) return "setting-off";
  if (!state.enabled[site]) return "inactive";
  if (!state.relayEnabled) return "stopped"; // Stop AIs Talking
  if (ctx.hr && !state.hr.active) return "stopped"; // its House Rule was stopped or paused meanwhile
  if (ctx.sequence && !state.sequence.active) return "stopped";
  if (state.hr && state.hr.pauseReason && !state.hr.active && ctx.hr) return "stopped";
  try { if (selfRepair.busyWithSite(site) || selfRepair.teachActive(site)) return "checking"; } catch (_) {}
  if (state.generating[site]) return "already-writing"; // it carried on by itself
  if ((convoActivityAt[site] || 0) > ctx.at) return "moved-on"; // a new message / reply since the check-in: the conversation went on
  return null;
}
async function carryOnAfterCheckin(site, ctx, info) {
  const L = siteLabel(site);
  const kind = info && info.kind === "teach" ? "teach" : "check-in";
  const why = carryOnBlocked(site, ctx || {});
  if (why) { logEvent("checkin-continue", { site, after: kind, reason: (ctx && ctx.reasons || []).join("+"), sent: false, skipped: why }); return { ok: false, skipped: why }; }
  // messages it still owed a real answer to (the check-in may have taken the
  // reply slot of a stalled one): sent again, newest last, bounded
  const owed = [];
  for (const q of (ctx.owed || [])) {
    let still = null; try { still = relayTrace.stillOwed(q); } catch (_) {}
    const rec = sentTexts.get(String(q));
    if (still && rec && rec.site === site && !rec.auto && !rec.bridge && rec.text) owed.push({ seq: String(q), text: rec.text });
  }
  const resend = owed.slice(-CARRY_ON_RESEND);
  const token = { cancelled: false, typing: false, seq: null };
  const p = sendTextTo(site, selfRepairLib.carryOnText(site, resend), null, { raw: true, automatic: true, carryOn: true, cancelToken: token });
  if (token.seq) selfRepair.noteContinueSeq(site, token.seq); // its answer is a normal reply, never a check-in answer
  let r;
  try { r = await p; } catch (e) { r = { ok: false, error: String(e) }; }
  if (token.seq) selfRepair.noteContinueSeq(site, token.seq);
  const resent = resend.map((m) => m.seq);
  logEvent("checkin-continue", { site, after: kind, reason: (ctx.reasons || []).join("+"), sent: !!(r && r.ok), seq: token.seq || null, resent: resent.length ? resent : "none", error: r && !r.ok ? r.error || "unknown" : undefined, severity: r && r.ok ? undefined : "warn" });
  if (r && r.ok) {
    try { akoweNoteActivity({ kind: "repair", site, outcome: "CONTINUE", say: `↪ Asked ${L} to carry on where it left off${resent.length ? ` (and sent it ${resent.map((q) => `[MSG #${q}]`).join(", ")} again)` : ""}`, tone: "info" }); } catch (_) {}
  }
  return Object.assign({ seq: token.seq || null, resent }, r || {});
}
const selfRepair = selfRepairLib.createSelfRepair({
  sites: SITE_IDS,
  SITES,
  label: (s) => siteLabel(s),
  overrides: (s) => effectiveOverrides(s),
  runPage: selfRepairRunPage,
  reload: selfRepairReload,
  readState: (s) => {
    const lr = lastRead[s] || {};
    return { text: lr.text || "", textLen: lr.textLen || 0, generating: !!state.generating[s], generatingMs: generatingSince[s] ? Date.now() - generatingSince[s] : 0, loadFailed: !!paneLoadFailed[s], inputFound: lr.inputFound };
  },
  sendProbe: (s, text, token) => sendTextTo(s, withEnvelope(text, s), null, { probe: true, automatic: true, cancelToken: token }).then((r) => ({ ok: !!(r && r.ok), error: r && r.error, verified: r ? r.verified : undefined, method: r && r.ok ? r.method || null : null })),
  // 🔢 found that Send works without a saved button (Enter / the usual one): a
  // saved Send button that isn't on the page any more is dropped (PC test 2026-10-28)
  sendWorks: (s, how) => teachSendWorks(s, how),
  saveLearned: selfRepairSaveLearned,
  avoidSelectors: selfRepairAvoidSelectors, // fix 2.1: a reader retired a short while ago is not learned again
  // P38 🔢: what the number teach learned is SAVED like a 🎯 Save (per site, versioned)
  savePick: (s, role, selector, how) => {
    if (!SITES[s] || !PICK_ROLES_ALL.includes(role)) return false;
    const sel = String(selector || "").trim();
    if (!sel || sel.length > 300 || badRoleSelector(role, sel)) return false;
    savePickedSelector(s, role, sel, how || "number");
    if (pickDrafts[s] && pickDrafts[s][role]) { const nd = { ...pickDrafts[s] }; delete nd[role]; pickDrafts[s] = nd; }
    broadcastPicker(s);
    return true;
  },
  teachOverrides: (s, sel) => { if (sel && (sel.input || sel.send)) teachOverrides[s] = { input: sel.input || null, send: sel.send || null }; else delete teachOverrides[s]; },
  busyReason: selfRepairBusy,
  isActive: (s) => !!state.enabled[s] && !(aiLanesApp && aiLanesApp.officialOnly()), // 🔀 "Official only": no check-ins typed into the panes
  carryOnContext: (s) => carryOnContext(s),
  carryOn: (s, ctx, info) => carryOnAfterCheckin(s, ctx, info),
  log: (kind, detail) => logEvent(kind, Object.assign({}, detail, /BROKEN|NEEDS_USER|STILL_FAILING|TIMEOUT|EXCEPTION/.test(String(detail && detail.outcome)) ? { severity: "warn" } : {})),
  onChange: (site, snap, ev) => {
    broadcast("self-repair", { site, repair: snap, event: ev || null });
    const f = ev && SELF_REPAIR_SAY[ev.kind];
    const line = f ? f(siteLabel(site), ev) : null;
    if (line) { try { akoweNoteActivity({ kind: "repair", site, outcome: String(ev.kind).toUpperCase(), say: line.say, tone: line.tone }); } catch (_) {} }
  },
  options: {
    intervalMs: (CHECKINS_ENABLED ? state.selfRepair.intervalMin : 0) * 60000,
    probeTimeoutMs: Number(process.env.AUTOINJECTOR_PROBE_TIMEOUT_MS) || 90000,
    sendTimeoutMs: Number(process.env.AUTOINJECTOR_PROBE_SEND_TIMEOUT_MS) || 45000,
    earlyQuietMs: Number(process.env.AUTOINJECTOR_PROBE_EARLY_MS) || 10000,
    teachTimeoutMs: Number(process.env.AUTOINJECTOR_TEACH_TIMEOUT_MS) || 4 * 60000,
    teachPollMs: Number(process.env.AUTOINJECTOR_TEACH_POLL_MS) || 800,
    reloadSettleMs: Number(process.env.AUTOINJECTOR_RELOAD_SETTLE_MS) || 4000,
    unfreezeWaitMs: Number(process.env.AUTOINJECTOR_UNFREEZE_WAIT_MS) || 3000,
    needsUserRecheckMs: Number(process.env.AUTOINJECTOR_NEEDS_USER_RECHECK_MS) || 60000,
    pollStepMs: Math.max(100, Math.min(1000, POLL_MS)),
    autoChecks: CHECKINS_ENABLED
  }
});
function selfRepairApplySettings() { selfRepair.setIntervalMs((CHECKINS_ENABLED ? state.selfRepair.intervalMin : 0) * 60000); }
function selfRepairStatus() {
  return {
    ok: true, settings: { intervalMin: state.selfRepair.intervalMin, startup: state.selfRepair.startup !== false, carryOn: carryOnEnabled(), automatic: CHECKINS_ENABLED },
    sites: Object.fromEntries(SITE_IDS.map((s) => [s, Object.assign({ label: siteLabel(s), active: !!state.enabled[s], learned: Object.fromEntries(Object.entries(state.learnedSelectors[s] || {}).map(([r, v]) => [r, { how: v.how, learnedAt: v.learnedAt }])) }, selfRepair.state(s))])),
    events: selfRepair.events().slice(-30)
  };
}
ipcMain.handle("selfrepair:status", () => selfRepairStatus());
ipcMain.handle("selfrepair:probe", (_evt, payload) => {
  const want = payload && Array.isArray(payload.sites) ? payload.sites.filter((s) => SITES[s]) : null;
  for (const s of (want && want.length ? want : SITE_IDS)) { try { selfRepair.userActed(s); } catch (_) {} }
  const r = selfRepair.probeMany(want && want.length ? want : null, "you-asked", "demand");
  logEvent("self-repair", { step: "check", reason: "you-asked", outcome: `started:${r.started.length}` });
  return Object.assign({ ok: true }, r);
});
ipcMain.handle("selfrepair:teach-start", async (_evt, payload) => {
  const site = payload && payload.site;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  if (!state.enabled[site]) return { ok: false, error: "INACTIVE" };
  const r = await selfRepair.startTeach(site, null, { auto: false });
  // PC test 2026-10-28: an Akọwe request still waiting for this AI's (late) answer
  // took the number the user typed during 🔢 as that answer. Stop waiting for it
  // now — while 🔢 runs, everything in this pane belongs to the setup.
  if (r && r.ok && !r.already) teachParkWaiting(site);
  return r;
});
function teachParkWaiting(site) {
  let rel = null;
  try { rel = akoweBridge && typeof akoweBridge.release === "function" ? akoweBridge.release(site, "teach") : null; } catch (_) { rel = null; }
  if (rel) logEvent("teach-parked-waiting", { site, request_id: rel.request_id, typed: rel.typed, note: `🔢 setup started: stopped waiting for ${siteLabel(site)}'s answer to an Akọwe request, so nothing typed during the setup is taken as that answer` });
  // the pane's own "waiting for a reply" flag: a reply now is the setup's, not an old message's
  if (state.waiting[site]) { state.waiting[site] = false; state.waitingSince[site] = null; broadcast("waiting-changed", { site, waiting: false }); }
  return rel;
}
ipcMain.handle("selfrepair:teach-cancel", (_evt, payload) => {
  const site = payload && payload.site;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  return selfRepair.cancelTeach(site);
});
ipcMain.handle("selfrepair:reload", async (_evt, payload) => {
  const site = payload && payload.site;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  const r = await selfRepairReload(site, { why: "you" });
  if (r.ok) selfRepair.requestCheck(site, "after-reload");
  return r;
});
ipcMain.handle("selfrepair:forget-learned", (_evt, payload) => {
  const site = payload && payload.site;
  if (!SITES[site]) return { ok: false, error: "BAD_SITE" };
  state.learnedSelectors[site] = {};
  saveStateDebounced();
  logEvent("selector-learned-cleared", { site });
  return { ok: true };
});
ipcMain.handle("selfrepair:settings", (_evt, payload) => {
  const p = payload || {};
  if (p.intervalMin !== undefined) {
    const n = Number(p.intervalMin);
    if (!Number.isFinite(n) || n < 0 || n > 24 * 60) return { ok: false, error: "BAD_INTERVAL" };
    state.selfRepair.intervalMin = Math.round(n);
  }
  if (p.startup !== undefined) state.selfRepair.startup = !!p.startup;
  if (p.carryOn !== undefined) state.selfRepair.carryOn = !!p.carryOn;
  selfRepairApplySettings();
  saveStateDebounced();
  logEvent("self-repair", { step: "settings", outcome: `every:${state.selfRepair.intervalMin}min carry-on:${carryOnEnabled() ? "on" : "off"}` });
  return selfRepairStatus();
});
// ==== PR #123: a fresh chat for Akọwe before a pane's conversation gets too long (fresh-chat.js) ====
// Only BETWEEN Akọwe requests (right before the next prompt is typed — never mid-request), never while the AI is
// still writing, and never under the user: a pane the user used themselves in the last 10 minutes keeps its chat
// (unless the site said the chat is full — then it can't be used anyway).
const FRESH_CHAT_CLICK_SETTLE_MS = Number(process.env.AUTOINJECTOR_FRESH_CHAT_SETTLE_MS) || 2500;
const freshChatHeldSaid = {}; // site -> the hold already logged (said once per hold)
// RD-4-c (fix 2.2): "a reply is owed" (state.waiting) holds the fresh chat only as long as it holds a check-in
// (CHECKIN_OWED_MS, as in selfRepairBusy): a reply that was never read leaves state.waiting true for ever, and the
// fresh chat was held "busy" while the chat grew to ~400 000 characters.
function freshChatWaiting(site) {
  if (!state.waiting[site]) return false;
  const since = Number(state.waitingSince[site]) || 0;
  return !since || Date.now() - since < CHECKIN_OWED_MS;
}
function freshChatBusy(site) {
  return !!(state.generating[site] || state.stopShown[site] || freshChatWaiting(site) || sendQueues[site] || chatImageHolds(site));
}
function freshChatUserAt(site) { return Math.max(lastUserInputAt[site] || 0, relayConvoAt[site] || 0); }
function freshChatForget(site) {
  state.pending[site] = { text: "", sinceTs: Date.now(), reprompted: false };
  state.captured[site] = null;
  capturedCount[site] = null;
  state.noTagReprompts[site] = 0;
}
// Open a new chat in the pane: the site's own "New chat" button first, then (if that didn't give an empty chat with a
// message box) the site's new-chat address. -> { ok, how: 'button' | 'address' }
// 2026-11-09 log (build a916ba9): while the pane switched to a new chat (New chat clicked, then the page reloaded
// when that did not give an empty chat) the reader kept reading the half-swapped page, took a piece of the OLD
// reply for a new one, relayed it and nagged the AI about its missing [TO:] tag — typed into the new chat ahead of
// Akọwe's request. Nothing on this pane is read while the switch runs; the new chat starts clean afterwards.
const freshChatSwitching = {}; // site -> true while startFreshChat() runs
async function startFreshChat(site) {
  freshChatSwitching[site] = true;
  try { return await startFreshChatNow(site); }
  finally { freshChatSwitching[site] = false; }
}
async function startFreshChatNow(site) {
  // ⬇ a file coming in from this pane (or a "Download" just clicked) is let finish before the chat is swapped
  try { await waitForPaneDownloads(site, "opening a fresh chat"); } catch (_) {}
  const view = siteViews[site];
  if (!view || !view.webContents || view.webContents.isDestroyed()) return { ok: false, error: "NO_VIEW" };
  const sel = SITES[site] || {};
  const ov = effectiveOverrides(site);
  const assistant = [ov.assistant].concat(sel.ASSISTANT_CANDIDATES || []).filter(Boolean);
  const input = [ov.input].concat(sel.INPUT_CANDIDATES || []).filter(Boolean);
  // RD-4-b (fix 2.3): "empty" is proven by a change — the user's rows and the [MSG #] stamps gone, or a new address
  // with fewer stamps — not by reply selectors that may match nothing on this page.
  let users = [];
  try { users = Array.from(new Set([ov.user].concat(selfRepairLib.altsFor(site, "user")).filter(Boolean))); } catch (_) {}
  let urlBefore = "";
  try { urlBefore = String(view.webContents.getURL() || ""); } catch (_) {}
  const click = await selfRepairRunPage(site, freshChatMod.buildNewChatScript(site));
  if (click && click.ok && click.clicked) {
    await new Promise((r) => setTimeout(r, FRESH_CHAT_CLICK_SETTLE_MS));
    const chk = await selfRepairRunPage(site, freshChatMod.buildFreshCheckScript(assistant, input, users));
    if (freshChatMod.freshCheckPassed({ ok: true, url: urlBefore, markers: click.markers }, chk)) { freshChatForget(site); return { ok: true, how: "button" }; }
  }
  const r = await selfRepairReload(site, { home: true, why: "fresh-chat" });
  return { ok: !!(r && r.ok), how: "address" };
}
async function akoweFreshChatIfDue(site, ct, book) {
  try { freshChat.settings(state.freshChat); } catch (_) {}
  // a new book (or ⚡ run of another book) than the pane's last Akọwe request: its chat is swapped first ('new-book')
  if (book) { try { if (freshChat.noteBook(site, book).changed) saveStateDebounced(); } catch (_) {} }
  const d = freshChat.due(site, { busy: freshChatBusy(site), userAt: freshChatUserAt(site) });
  if (!d.due) {
    if (d.held && freshChatHeldSaid[site] !== d.held) { freshChatHeldSaid[site] = d.held; logEvent("akowe-fresh-chat-held", { site, reason: d.reason, held: d.held, requests: d.requests, chars: d.chars, note: freshChatMod.describeHeld(siteLabel(site), d.held, d.reason) }); }
    return { started: false, held: d.held || null };
  }
  if (ct && ct.cancelled) return { started: false };
  delete freshChatHeldSaid[site];
  const r = await startFreshChat(site);
  if (r.ok) freshChat.reset(site);
  logEvent("akowe-fresh-chat", { site, reason: d.reason, requests: d.requests, chars: d.chars, how: r.how, ok: !!r.ok, severity: r.ok ? undefined : "warn",
    note: r.ok ? freshChatMod.describe(siteLabel(site), d.reason, d) : `Couldn't open a fresh ${siteLabel(site)} chat — Akọwe's prompt goes into the old chat` });
  return { started: !!r.ok, how: r.how };
}
ipcMain.handle("akowe:fresh-chat-settings", (_evt, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  if (p.newBook !== undefined) {
    if (typeof p.newBook !== "boolean") return { ok: false, error: "BAD_VALUE" };
    state.freshChat.newBook = p.newBook;
  }
  for (const k of ["everyRequests", "everyChars"]) {
    if (p[k] === undefined) continue;
    const n = Number(p[k]);
    if (!Number.isFinite(n) || n < 0) return { ok: false, error: "BAD_VALUE" };
    state.freshChat[k] = Math.round(n);
  }
  const cfg = freshChat.settings(state.freshChat);
  saveStateDebounced();
  return { ok: true, freshChat: { everyRequests: cfg.everyRequests, everyChars: cfg.everyChars, newBook: cfg.newBook }, counts: freshChat.snapshot() };
});
// ==== end fresh chat ====
let akoweStarting = null; // in-flight start, so a double toggle can't race two listeners onto the port
function startAkoweBridge() {
  if (akoweBridge) return Promise.resolve({ ok: true });
  if (!akoweStarting) akoweStarting = startAkoweBridgeNow().finally(() => { akoweStarting = null; });
  return akoweStarting;
}
async function startAkoweBridgeNow() {
  let token;
  try { token = akoweBridgeMod.loadOrCreateToken(userDataDir()); }
  catch (e) { akoweStartError = "TOKEN_WRITE_FAILED"; logEvent("akowe-error", { error: "token write failed" }); akoweNoteActivity({ kind: "start_failed", error: akoweStartError }); return { ok: false, error: akoweStartError }; }
  let currentToken = token;
  const bridge = akoweBridgeMod.createBridge({
    port: akoweBridgePort(),
    host: "127.0.0.1",
    getToken: () => currentToken,
    siteReady: akoweSiteReady,
    siteProblem: (s) => { const p = akoweSiteProblem(s); return p ? p.say : null; },
    wrapPrompt: (site, text) => withEnvelope(text, site),
    // contract v1.2: self-repair state per AI, and on-demand check-ins
    siteState: (s) => selfRepair.health(s),
    // PR #123: short follow-up corrections go into the same chat (never after a fresh chat or the user's own typing)
    chatKey: (s) => akoweChatKey(s),
    userActedSince: (s, t) => (lastUserInputAt[s] || 0) >= t, // same millisecond as the answer counts as "since" (never type a correction over the user)
    startProbe: (list) => selfRepair.probeMany(list, "akowe", "demand"),
    // FIX2 1.4: while a repair that does not make way runs (or is queued), Akọwe hears "repairing"
    repairBusy: (s) => selfRepair.firmRepair(s),
    // 🔀 AI lanes: an AI's API / local-model lane answers when its pane can't (or "Official only" is on)
    laneFirst: (s) => !!(aiLanesApp && aiLanesApp.laneFirst(s)),
    laneAsk: (s, prompt, o) => (aiLanesApp ? aiLanesApp.laneAsk(s, prompt, o) : null),
    officialOnly: () => !!(aiLanesApp && aiLanesApp.officialOnly()),
    sendToSite: async (site, text, meta) => {
      // P18.1: a check-in on this AI never interleaves with an Akọwe prompt — one
      // not typed yet is withdrawn, one typed is left to settle (bounded) first.
      const ct = meta && meta.cancelToken ? meta.cancelToken : null;
      // FIX2 1.4: a repair started by a stall / an Akọwe timeout keeps the AI: nothing is typed, Akọwe hears "repairing"
      if (await selfRepairMakeWay(site, ct, { akowe: true }) === "repairing") return { ok: false, error: "SITE_REPAIRING", seq: null };
      if (ct && ct.cancelled) return { ok: false, error: "CANCELLED", seq: null };
      if (meta && meta.followup) {
        // PR #123: a short correction belongs in the chat that holds the prompt: never a fresh chat first, and
        // nothing typed if the chat changed while it waited (a check-in went in first)
        if (akoweChatKey(site) !== meta.chatKey) return { ok: false, error: "FOLLOWUP_STALE", seq: null };
      } else {
        // PR #123: between Akọwe requests, a chat that is too long (or full) is swapped for a fresh one first
        try { await akoweFreshChatIfDue(site, ct, meta && meta.book); } catch (e) { logEvent("akowe-fresh-chat", { site, ok: false, error: String(e), severity: "warn" }); }
      }
      if (ct && ct.cancelled) return { ok: false, error: "CANCELLED", seq: null };
      // sendTextTo() stamps state.nextMsgSeq synchronously (before its first
      // await) once the view exists, so reading it first gives this send's
      // exact [MSG #] number without changing sendTextTo's return shape.
      const seq = String(state.nextMsgSeq).padStart(4, "0");
      // P16: note the [MSG #] before sending, so a reply captured while the send is
      // still being confirmed can already be matched to this request (and its book).
      try { if (meta && meta.request_id) getBookTracker().noteSeq(meta.request_id, seq); } catch (_) {}
      // bridge: verbatim, no hop-count reset, no tag flags (BF-03/BF-16);
      // cancelToken: the bridge withdraws it if its request times out first (BF-02).
      const res = await sendTextTo(site, text, null, { bridge: true, cancelToken: meta && meta.cancelToken ? meta.cancelToken : null });
      if (res && res.ok) { try { freshChat.noteSent(site, String(text || "").length); } catch (_) {} }
      // verified: was it PROVEN to show up in the chat? (false = the box emptied but it never
      // showed up — the bridge then says "never arrived" on a timeout, not "hadn't answered")
      return { ok: !!(res && res.ok), error: res && res.error, seq: res && res.ok ? seq : null, verified: res && res.ok ? (res.verified === true ? true : res.verified === false ? false : null) : null };
    },
    // Only site/request_id/chars/outcome/elapsed ever reach here (never text or the token).
    logger: (kind, detail) => logEvent(`akowe-${kind}`, detail),
    // Text-free activity events -> the panel's live feed (+ "akowe-activity" broadcast).
    onEvent: (ev) => {
      akoweNoteActivity(ev);
      // P16: which book each Akọwe request belongs to (ids and times only, no text).
      try { bookTrackerNote(ev, bridge); } catch (_) {}
      // P18.2: a real request that failed starts a check-in of that AI once it is free.
      if (ev && ev.kind === "outcome" && !ev.selftest && ev.site && ["TIMEOUT", "LATE_EXPIRED", "SEND_FAILED"].includes(ev.outcome)) selfRepair.requestCheck(ev.site, `akowe-${String(ev.outcome).toLowerCase()}`);
    }
  });
  bridge.setToken = (t) => { currentToken = t; };
  try {
    await bridge.start();
  } catch (e) {
    akoweStartError = (e && e.code) || String(e);
    logEvent("akowe-error", { error: akoweStartError, port: akoweBridgePort() });
    akoweNoteActivity({ kind: "start_failed", error: String(akoweStartError).slice(0, 60), port: akoweBridgePort() });
    return { ok: false, error: akoweStartError };
  }
  akoweStartError = null;
  if (!state.akowe.enabled) { await bridge.stop(); return { ok: false, error: "DISABLED" }; } // turned off while we were starting
  akoweBridge = bridge;
  return { ok: true };
}
async function stopAkoweBridge() {
  if (akoweStarting) { try { await akoweStarting; } catch (_) {} }
  const b = akoweBridge;
  akoweBridge = null;
  if (b) { try { await b.stop(); } catch (_) {} }
}
// Last contact / counters / per-site last result outlive a bridge restart
// within this session (the bridge object is recreated on every enable).
const akoweCarry = { lastContactAt: null, lastExternalContactAt: null, siteLast: {}, akowe: null, lastPairedAt: null };
let bfKeyChangedAt = 0; // a new key makes any earlier Akọwe contact/pairing count as "not connected"
// "Is Akọwe connected?" in one place (panel, Connect flow and the link test use it).
function akoweConnection(snapBase) {
  const b = snapBase.akowe;
  const on = !!(snapBase.enabled && snapBase.listening);
  const contactOk = !!(snapBase.lastExternalContactAt && snapBase.lastExternalContactAt > bfKeyChangedAt);
  const statusFresh = !!(b && !b.stale && b.receivedAt > bfKeyChangedAt);
  return {
    connected: on && (contactOk || statusFresh),
    paired: !!(akoweCarry.lastPairedAt && akoweCarry.lastPairedAt > bfKeyChangedAt),
    lastContactAt: snapBase.lastExternalContactAt || null,
    statusAt: b ? b.receivedAt : null,
    stale: b ? !!b.stale : null
  };
}
function akoweStatusSnapshotBase() {
  const st = akoweBridge ? akoweBridge.status() : null;
  if (st) {
    if (st.lastContactAt) akoweCarry.lastContactAt = st.lastContactAt;
    if (st.lastExternalContactAt) akoweCarry.lastExternalContactAt = st.lastExternalContactAt;
    Object.assign(akoweCarry.siteLast, st.siteLast || {});
    if (st.akowe) akoweCarry.akowe = st.akowe;
    if (st.pairing && st.pairing.lastPairedAt) akoweCarry.lastPairedAt = st.pairing.lastPairedAt;
  }
  // Akọwe's own progress report (contract v1.1 POST /v1/status), re-aged now so a
  // report from before a bridge restart still shows, marked stale after 90 s.
  let bfStatus = null;
  if (akoweCarry.akowe) {
    const age = Math.max(0, Date.now() - akoweCarry.akowe.receivedAt);
    bfStatus = Object.assign({}, akoweCarry.akowe, { age_ms: age, stale: age > akoweBridgeMod.BF_STATUS_STALE_MS });
  }
  const sites = {};
  for (const s of SITE_IDS) {
    const base = st && st.sites[s] ? st.sites[s] : { ready: akoweSiteReady(s), busy: false };
    const problem = akoweSiteProblem(s);
    const repair = selfRepair.state(s); // P18: ok | repairing | needs_user | broken | unknown (+ what was tried, the teach step)
    sites[s] = Object.assign({}, base, {
      ready: !!base.ready && selfRepair.isUsable(s),
      repair,
      problem: problem ? problem.code : null,
      problemSay: problem ? problem.say : null,
      label: siteLabel(s),
      active: !!(state.enabled && state.enabled[s]), // "Active" (checked) in the app
      last: akoweCarry.siteLast[s] || null,
      inFlight: st && st.active && st.active[s] ? st.active[s] : null
    });
  }
  return {
    ok: true,
    enabled: !!state.akowe.enabled,
    listening: !!(st && st.listening),
    starting: !!akoweStarting,
    host: "127.0.0.1",
    port: st ? st.port : akoweBridgePort(),
    error: akoweStartError,
    tokenPresent: !!akoweBridgeMod.readToken(userDataDir()),
    now: Date.now(),
    lastContactAt: akoweCarry.lastContactAt,
    lastExternalContactAt: akoweCarry.lastExternalContactAt,
    counters: st ? st.counters : null,
    activity: akoweActivity.slice(-30),
    linkTest: { running: bfLinkTest.running, lastReport: bfLinkTest.lastReport, lastSummary: bfLinkTest.lastSummary },
    sites,
    akowe: bfStatus,
    selfRepair: { intervalMin: state.selfRepair.intervalMin, startup: state.selfRepair.startup !== false, carryOn: carryOnEnabled(), automatic: CHECKINS_ENABLED }, // P18.1 check-in settings
    attention: { notify: state.attention.notify !== false, sound: state.attention.sound !== false }, // PR #123
    freshChat: { everyRequests: state.freshChat.everyRequests, everyChars: state.freshChat.everyChars, newBook: state.freshChat.newBook !== false }, // PR #123 (+ a fresh chat for every new book)
    awake: (() => { try { return wakeLock.awake(); } catch (_) { return false; } })(), // PR #123: the PC is kept awake right now
    pairing: st && st.pairing ? { pending: st.pairing.pending, expiresAt: st.pairing.expiresAt, lastPairedAt: st.pairing.lastPairedAt, locked: st.pairing.locked } : null
  };
}
// The real state of the "⚡ Make a book for me" run (akowe-run.js) — the checklist alone said "10/10 Done"
// for a run that had stopped at step 7 of 16.
const akoweRunWatch = require("./akowe-run").createRunWatch({ api: (m, p) => akoweApi(m, p, null, 8000) });

// ==== PR #123: while a book run (or a video / picture job) works — run-guard.js ====
// Keeps the PC awake, asks before the window closes, hides to the tray to carry on, and tells the user (a Windows
// notification + the taskbar flashing, sound optional) when the run needs them. Looked at every RUN_GUARD_MS.
const RUN_GUARD_MS = Number(process.env.AUTOINJECTOR_RUN_GUARD_MS) || 15000;
const RUN_WATCH_RECENT_MS = 15 * 60000; // Akọwe used the AIs this recently: pane problems are worth telling the user
const wakeLock = runGuardMod.createWakeLock({ blocker: powerSaveBlocker || null, idleGraceMs: Number(process.env.AUTOINJECTOR_WAKE_GRACE_MS) >= 0 && process.env.AUTOINJECTOR_WAKE_GRACE_MS !== undefined ? Number(process.env.AUTOINJECTOR_WAKE_GRACE_MS) : undefined, log: (k, d) => logEvent(k, d) });
const runGuardState = { run: null, lastBridgeBusyAt: 0, timer: null, ticking: false, tray: null, quitConfirmed: false, appQuitting: false, closeAsking: false, toldBackground: false, notes: [] };
const attentionNotifier = runGuardMod.createNotifier({
  show: (n) => showAttention(n),
  flash: (on) => { try { if (win && !win.isDestroyed?.() && typeof win.flashFrame === "function") win.flashFrame(!!on); } catch (_) {} },
  getSettings: () => ({ on: state.attention.notify !== false, sound: state.attention.sound !== false }),
  renotifyMs: Number(process.env.AUTOINJECTOR_RENOTIFY_MS) || undefined
});
function mediaJobsNow() {
  const out = [];
  try { if (imageProvider.status().busy) out.push("a picture is being made"); } catch (_) {}
  try { if (typeof _videoStudio !== "undefined" && _videoStudio && _videoStudio.busy()) out.push("a video is being made"); } catch (_) {}
  try { if (typeof _framepack !== "undefined" && _framepack && _framepack.busy()) out.push("a FramePack video is being made"); } catch (_) {}
  try { if (chatImageHold) out.push("ChatGPT is drawing a picture"); } catch (_) {}
  return out;
}
function bridgeInFlightNow() {
  try { const st = akoweBridge && akoweBridge.status(); return st && st.active ? Object.values(st.active).filter(Boolean).length : 0; } catch (_) { return 0; }
}
function runActivityNow() {
  return runGuardMod.activityOf({ run: runGuardState.run, inFlight: bridgeInFlightNow(), media: mediaJobsNow(), downloads: (() => { try { return aiDownloads.busyWhy(); } catch (_) { return []; } })() });
}
// The book run as Akọwe reports it. Asked of Akọwe's own API only when AutoInjector may talk to it (the bridge is on,
// the user asked, or it is our own Akọwe server); otherwise only what Akọwe pushed itself.
async function runGuardReadRun() {
  try { const st = akoweBridge && akoweBridge.status(); if (st && st.akowe) akoweCarry.akowe = st.akowe; } catch (_) {}
  const bfb = akoweCarry.akowe || {};
  const pid = bfb.project && bfb.project.id;
  let canAsk = false;
  try { canAsk = !!akoweServerBase() && !!(state.akowe.enabled || bfApp.userAsked || (akoweServer && typeof akoweServer.isOwnedAlive === "function" && akoweServer.isOwnedAlive())); } catch (_) {}
  if (canAsk) { try { await akoweRunWatch.refresh(pid); } catch (_) {} return akoweRunWatch.peek(pid, bfb.run); }
  if (!bfb.run) return null;
  const sum = require("./akowe-run").summarizeRun(bfb.run);
  // Akọwe stopped reporting (closed / crashed): its last "writing" no longer counts as working
  if (sum && Date.now() - (Number(bfb.receivedAt) || 0) > akoweBridgeMod.BF_STATUS_STALE_MS) sum.stale = true;
  return sum;
}
async function runGuardTick() {
  if (runGuardState.ticking) return;
  runGuardState.ticking = true;
  try {
    try { runGuardState.run = await runGuardReadRun(); } catch (_) { runGuardState.run = null; }
    const act = runActivityNow();
    if (act.inFlight || act.runLive) runGuardState.lastBridgeBusyAt = Date.now();
    wakeLock.update(act);
    const sites = {};
    for (const s of SITE_IDS) sites[s] = { label: siteLabel(s), active: !!(state.enabled && state.enabled[s]), health: (() => { try { return selfRepair.health(s); } catch (_) { return null; } })() };
    const watching = act.busy || Date.now() - runGuardState.lastBridgeBusyAt < RUN_WATCH_RECENT_MS;
    attentionNotifier.update(runGuardMod.conditionsFrom({ run: runGuardState.run, sites, watching }));
    if (runGuardState.tray) { try { runGuardState.tray.setToolTip(act.busy ? `AutoInjector — still working (${act.why[0] || "busy"})` : "AutoInjector — open the window"); } catch (_) {} }
  } finally { runGuardState.ticking = false; }
}
function startRunGuard() {
  if (runGuardState.timer) return;
  runGuardState.timer = setInterval(() => { runGuardTick().catch(() => {}); }, RUN_GUARD_MS);
  setTimeout(() => { runGuardTick().catch(() => {}); }, Math.min(3000, RUN_GUARD_MS));
}
let _appIcon;
function appIconImage() {
  if (_appIcon !== undefined) return _appIcon;
  try { _appIcon = electronNativeImage && typeof electronNativeImage.createFromBuffer === "function" ? electronNativeImage.createFromBuffer(runGuardMod.makeIconPng(32)) : null; } catch (_) { _appIcon = null; }
  return _appIcon;
}
function showAttention(n) {
  try { if (_phoneApp) _phoneApp.notice(n); } catch (_) {} // 📱 the phone's 🔔 Alerts
  // 🔔 a book alert may quote the user's own book (for the notification only): the log keeps the codes, never its words
  logEvent("attention", n.category ? { key: n.key, category: n.category, code: n.code || "", again: !!n.again, sound: !n.silent, severity: "warn" }
    : { key: n.key, title: n.title, again: !!n.again, sound: !n.silent, note: n.body, severity: "warn" });
  try {
    if (!Notification || (typeof Notification.isSupported === "function" && !Notification.isSupported())) return false;
    const opts = { title: n.title, body: n.body, silent: !!n.silent };
    const icon = appIconImage(); if (icon) opts.icon = icon;
    const notif = new Notification(opts);
    runGuardState.notes.push(notif); // kept until clicked/closed, so the click still reaches us
    if (runGuardState.notes.length > 20) runGuardState.notes.shift();
    const drop = () => { const i = runGuardState.notes.indexOf(notif); if (i >= 0) runGuardState.notes.splice(i, 1); };
    if (typeof notif.on === "function") { notif.on("click", () => { drop(); openAttentionTarget(n); }); notif.on("close", drop); }
    notif.show();
    return true;
  } catch (e) { logEvent("attention-error", { error: String(e), severity: "warn" }); return false; }
}
// A click on a notification opens the right place: the window, and the Akọwe tab for a book run.
function openAttentionTarget(n) {
  showMainWindow();
  if (n && n.target === "akowe") {
    if (akowePopWin && !akowePopWin.isDestroyed?.()) { try { akowePopWin.show?.(); akowePopWin.focus(); } catch (_) {} }
    else broadcast("akowe-tab-show", {});
  }
  if (n && n.site) broadcast("attention-pane", { site: n.site });
}
function showMainWindow() {
  if (!win) createWindow();
  try { if (typeof win.isMinimized === "function" && win.isMinimized()) win.restore(); } catch (_) {}
  try { if (typeof win.show === "function") win.show(); win.focus(); } catch (_) {}
  if (runGuardState.tray) { try { runGuardState.tray.destroy(); } catch (_) {} runGuardState.tray = null; }
  attentionNotifier.seen();
}
function quitConfirmed(reason) {
  runGuardState.quitConfirmed = true;
  logEvent("app-quit", { reason });
  try { app.quit(); } catch (_) {}
}
function ensureTray() {
  if (runGuardState.tray) return runGuardState.tray;
  if (!Tray) return null;
  try {
    const t = new Tray(appIconImage() || (electronNativeImage && electronNativeImage.createEmpty ? electronNativeImage.createEmpty() : undefined));
    t.setToolTip("AutoInjector — still working");
    if (Menu && typeof Menu.buildFromTemplate === "function") {
      t.setContextMenu(Menu.buildFromTemplate([
        { label: "Open AutoInjector", click: () => showMainWindow() },
        { type: "separator" },
        { label: "Stop everything and quit", click: () => quitConfirmed("tray") }
      ]));
    }
    t.on("click", () => showMainWindow());
    t.on("double-click", () => showMainWindow());
    runGuardState.tray = t;
  } catch (e) { logEvent("tray-error", { error: String(e), severity: "warn" }); runGuardState.tray = null; }
  return runGuardState.tray;
}
// "Keep running in the background": the window hides; the icon by the clock opens it again. Without a tray icon (some
// Linux desktops) the window is minimised instead, so it can always be found again.
function hideToBackground() {
  const t = ensureTray();
  try {
    if (t && typeof win.hide === "function") win.hide();
    else if (typeof win.minimize === "function") win.minimize();
  } catch (_) {}
  logEvent("window-background", { tray: !!t, note: t ? "The window is hidden and the work carries on. Click the AutoInjector icon by the clock to open it again." : "The window is minimised and the work carries on." });
  if (!runGuardState.toldBackground) {
    runGuardState.toldBackground = true;
    showAttention({ key: "background", title: "AutoInjector is still working", body: t ? "The book carries on in the background. Click the AutoInjector icon by the clock (bottom right) to open the window again." : "The book carries on. The window is minimised on the taskbar.", silent: true, target: "akowe" });
  }
}
// File > Quit: ask first while something works (a download coming in, a book…), the same as closing the window.
function requestQuit(reason) {
  const q = runGuardMod.closeQuestion(runActivityNow());
  if (!q || !win) return quitConfirmed(reason);
  try { win.close(); } catch (_) { quitConfirmed(reason); } // -> onMainWindowClose asks
}
function onMainWindowClose(e) {
  if (runGuardState.quitConfirmed || runGuardState.appQuitting) return;
  const act = runActivityNow();
  const q = runGuardMod.closeQuestion(act);
  if (!q) return; // nothing is working: close (and quit) as always
  try { e.preventDefault(); } catch (_) {}
  if (runGuardState.closeAsking) return;
  runGuardState.closeAsking = true;
  const ask = dialog && typeof dialog.showMessageBox === "function" ? dialog.showMessageBox(win, q) : Promise.resolve({ response: 2 });
  Promise.resolve(ask).then((r) => {
    const choice = runGuardMod.closeChoice(r && r.response);
    logEvent("window-close-asked", { choice, why: act.why.join(", "), note: choice === "background" ? "Kept running in the background" : choice === "quit" ? "Stopped and quit" : "Cancelled — the window stays open" });
    if (choice === "background") hideToBackground();
    else if (choice === "quit") quitConfirmed("window-close");
  }).catch(() => {}).finally(() => { runGuardState.closeAsking = false; });
}
ipcMain.handle("attention:settings", (_evt, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  if (p.notify !== undefined) state.attention.notify = !!p.notify;
  if (p.sound !== undefined) state.attention.sound = !!p.sound;
  if (p.notify !== undefined || p.sound !== undefined) saveStateDebounced();
  return { ok: true, attention: { notify: state.attention.notify !== false, sound: state.attention.sound !== false }, awake: wakeLock.awake(), working: runActivityNow().why };
});
ipcMain.handle("attention:test", () => {
  const ok = showAttention({ key: "test", title: "AutoInjector can tell you", body: "This is how AutoInjector tells you when a book needs you.", silent: state.attention.sound === false, target: "akowe" });
  return { ok: true, shown: ok };
});
// ==== end run guard ====
function akoweStatusSnapshot(opts) {
  const snap = akoweStatusSnapshotBase();
  snap.connection = akoweConnection(snap);
  akoweConnectAdvance(snap);
  snap.connect = Object.assign({}, bfConnect);
  // L1: with the bridge OFF (the default) and the panel not expanded by the
  // author, never contact local services in the background — unless the author
  // pressed Connect / the link test / Start Akọwe (they check right away and
  // keep the status current from then on).
  if (snap.enabled || bfApp.userAsked || (opts && opts.panelOpen)) akoweAppCheckSoon();
  const bfb = snap.akowe || {};
  snap.run = (snap.enabled || bfApp.userAsked || (opts && opts.panelOpen)) && (akoweServerBase() || bfb.run) ? akoweRunWatch.peek(bfb.project && bfb.project.id, bfb.run) : null;
  // ⏳ the title bar's run progress (run-strip-ui.js) shows even with the panel closed: the run the run guard read
  // (every RUN_GUARD_MS, from Akọwe's own API or its push), else the panel's
  snap.runStrip = snap.run || runGuardState.run || null;
  snap.app = { running: bfApp.running, base: bfApp.base, version: bfApp.version, checkedAt: bfApp.checkedAt, launcherAvailable: !!akoweLauncher() };
  snap.server = akoweServerPublicStatus();
  snap.health = akoweHealth(snap);
  return snap;
}
// Overall health for the panel's dot (green / amber / ⚠️ / grey when the bridge is off).
// Each check: level "ok" | "warn" (not there yet / unknown) | "bad" (a real problem).
function akoweHealth(snap) {
  const checks = [];
  const add = (id, level, why) => checks.push({ id, level, why });
  const on = !!(snap.enabled && snap.listening);
  if (!snap.enabled) add("bridge", "off", "bridge is off");
  else if (on) add("bridge", "ok", "listening");
  else if (snap.error) add("bridge", "bad", String(snap.error).slice(0, 40));
  else add("bridge", "warn", "starting");
  add("key", snap.tokenPresent ? "ok" : "warn", snap.tokenPresent ? "present" : "missing");
  const app = snap.app || {};
  const b = snap.akowe;
  const fresh = !!(b && !b.stale);
  add("akowe_reachable", app.running === true || fresh ? "ok" : "warn", app.running === true ? "ping ok" : fresh ? "status fresh" : app.running === false ? "no answer to ping" : "not checked yet");
  const conn = snap.connection || {};
  add("status_fresh", fresh ? "ok" : "warn", fresh ? "fresh" : b ? "stale" : conn.connected ? "connected, no status yet" : "no status yet");
  const active = SITE_IDS.filter((s) => snap.sites && snap.sites[s] && snap.sites[s].active);
  if (!active.length) add("panes", "warn", "no AI is Active");
  for (const s of active) {
    const x = snap.sites[s];
    const rs = x.repair && x.repair.state;
    if (rs === "repairing") { add(`pane:${s}`, "warn", "repairing itself"); continue; }
    if (rs === "needs_user") { add(`pane:${s}`, "bad", "needs you"); continue; }
    if (rs === "broken") { add(`pane:${s}`, "bad", "not working"); continue; }
    add(`pane:${s}`, x.ready || x.inFlight ? "ok" : "bad", x.inFlight ? "busy" : x.ready ? "ready" : "not loaded");
  }
  let level = "ok";
  if (!snap.enabled) level = "off";
  else if (checks.some((c) => c.level === "bad")) level = "bad";
  else if (checks.some((c) => c.level === "warn")) level = "warn";
  return { level, checks, at: Date.now() };
}
// 📋 Copy diagnostics: a SAFE plain-text summary for asking for help. Built only from
// counters, readiness, outcome codes and ids — never the key, a pairing code, a prompt,
// a reply, the book's title or Akọwe's messages.
const BF_CODE_RE = /^[A-Za-z0-9_:.-]{1,48}$/;
function bfSafeCode(v) { const t = String(v == null ? "" : v); return BF_CODE_RE.test(t) ? t : (t ? "OTHER" : ""); }
function akoweDiagnostics(extra) {
  const snap = akoweStatusSnapshot();
  const now = Date.now();
  const ago = (t) => (t ? `${Math.max(0, Math.round((now - t) / 1000))}s ago` : "never");
  let appVersion = "?"; try { appVersion = app.getVersion ? app.getVersion() : "?"; } catch (_) {}
  const L = [];
  L.push("AutoInjector — Akọwe bridge diagnostics");
  L.push("(safe to share: no connection key, pairing codes, prompts, replies or book content)");
  L.push(`Generated: ${new Date(now).toISOString()}`);
  L.push(`App: AutoInjector ${appVersion} · Electron ${process.versions.electron || "?"} · Node ${process.versions.node} · ${process.platform} ${process.arch}`);
  L.push(`Bridge: ${snap.enabled ? "ON" : "OFF"} · listening ${snap.listening ? "yes" : "no"} · 127.0.0.1:${snap.port}${snap.error ? ` · start error ${bfSafeCode(snap.error)}` : ""}`);
  L.push(`Connection key: ${snap.tokenPresent ? "present (not shown)" : "missing"}`);
  const a = snap.app || {};
  L.push(`Akọwe app: ${a.running === true ? "running" : a.running === false ? "not answering" : "not checked yet"}${a.version ? ` · version ${bfSafeCode(a.version)}` : ""} · last ping ${ago(a.checkedAt)} · launcher ${a.launcherAvailable ? "found" : "not found"}`);
  const sv = snap.server || {};
  L.push(`Akọwe server (started with AutoInjector): ${sv.enabled ? "on" : "off"} · ${bfSafeCode(sv.phase || "idle")}${sv.error ? ` (${bfSafeCode(sv.error)})` : ""}${sv.port ? ` · port ${Number(sv.port)}` : ""} · ${sv.owned ? "started by AutoInjector" : sv.ready ? "started outside AutoInjector" : "—"}${sv.python ? ` · Python ${bfSafeCode(sv.python.version)}${sv.python.venv ? " (private env)" : ""}` : ""} · restarts ${Number(sv.restarts) || 0} · signed in ${sv.hasToken ? "yes" : "no"} · tab view ${sv.view && sv.view.popped ? "popped out" : sv.view && sv.view.loaded ? "loaded" : "not loaded"}`);
  const c = snap.connection || {};
  const cp = snap.connect || {};
  L.push(`Connection: connected ${c.connected ? "yes" : "no"} · paired ${c.paired ? "yes" : "no"} · last contact ${ago(c.lastContactAt)} · connect phase ${bfSafeCode(cp.phase || "idle")}${cp.step ? ` (step ${bfSafeCode(cp.step)})` : ""}`);
  const b = snap.akowe;
  if (b) L.push(`Akọwe status: last update ${ago(b.receivedAt)}${b.stale ? " (STALE)" : ""} · task state ${bfSafeCode((b.current_task && b.current_task.state) || "none")} · approvals ${Number((b.approvals && b.approvals.count) || 0)} · progress ${Number(b.done) || 0}/${Number(b.total) || (Array.isArray(b.checklist) ? b.checklist.length : 0)}`);
  else L.push("Akọwe status: none received yet");
  const h = snap.health || {};
  L.push(`Health: ${String(h.level || "?").toUpperCase()} — ${(h.checks || []).map((x) => `${x.id}=${x.level}`).join(", ")}`);
  for (const s of SITE_IDS) {
    const x = (snap.sites && snap.sites[s]) || {};
    const last = x.last ? `${bfSafeCode(x.last.outcome)} ${Math.round((x.last.elapsed_ms || 0) / 1000)}s ${ago(x.last.at)}${x.last.selftest ? " (test)" : ""}` : "none";
    L.push(`AI ${s}: active ${x.active ? "yes" : "no"} · ready ${x.ready ? "yes" : "no"} · busy ${x.busy || x.inFlight ? "yes" : "no"} · last ${last}`);
  }
  // P18.10: the self-repair, per AI — codes, steps and outcomes only (never page text).
  L.push(`Check-ins: every ${state.selfRepair.intervalMin ? `${state.selfRepair.intervalMin} min` : "— (off)"} · at start ${state.selfRepair.startup !== false ? "yes" : "no"} · carry on after ${carryOnEnabled() ? "yes" : "no"}${CHECKINS_ENABLED ? "" : " · automatic check-ins disabled (AUTOINJECTOR_CHECKIN=0)"}`);
  for (const s of SITE_IDS) {
    const r = selfRepair.state(s) || {};
    const learned = Object.entries(state.learnedSelectors[s] || {}).map(([role, v]) => `${role}(${bfSafeCode(v.how)} ${ago(v.learnedAt)})`).join(" ");
    const picks = Object.entries(state.selectorOverrides[s] || {}).filter(([role]) => PICK_UI_ROLES.includes(role)).map(([role]) => { const m = (state.pickMeta[s] || {})[role]; return `${role}(${m ? `${bfSafeCode(m.how)} v${m.rev} ${ago(m.savedAt)}` : "saved"})`; }).join(" ");
    L.push(`Self-repair ${s}: state ${bfSafeCode(r.state || "unknown")}${r.problem ? ` · problem ${bfSafeCode(r.problem)}` : ""}${r.since ? ` · since ${ago(r.since)}` : ""} · last check-in OK ${ago(r.lastProbeOkAt)}${r.running ? ` · now: ${bfSafeCode(r.step || "check")}` : ""}${r.teach && r.teach.active ? ` · teach step ${bfSafeCode(r.teach.phase)}` : ""}${learned ? ` · learned ${learned}` : ""}${picks ? ` · 🎯 saved ${picks}` : ""}${r.askUser ? " · asked the user (re-checks back off)" : ""}`);
    const tried = (r.tried || []).slice(-8);
    if (tried.length) L.push(`  tried: ${tried.map((t) => `${bfSafeCode(t.step)}=${bfSafeCode(String(t.outcome).split(":")[0])}${t.code ? `(${bfSafeCode(t.code)})` : ""}`).join(", ")}`);
  }
  const repairEvents = selfRepair.events().filter((e) => e.kind !== "probe").slice(-12);
  if (repairEvents.length) L.push(`Recent self-repair events: ${repairEvents.map((e) => [new Date(e.at).toISOString().slice(11, 19), bfSafeCode(e.kind), e.site ? bfSafeCode(e.site) : "", e.step ? bfSafeCode(e.step) : "", e.code ? bfSafeCode(e.code) : "", e.outcome ? bfSafeCode(String(e.outcome).split(":")[0]) : ""].filter(Boolean).join(" ")).join(" | ")}`);
  const k = snap.counters;
  L.push(k ? `Counters: requests ${k.requests} · answered ${k.answered} · timeouts ${k.timeouts} · refused (wrong key) ${k.unauthorized}` : "Counters: (bridge not running)");
  const ls = bfLinkTest.lastSummary;
  if (ls) {
    L.push(`Last link test: ${ago(ls.at)} · ${ls.passCount} passed · ${ls.failCount} failed · ${ls.skipCount} skipped${ls.stopped ? " · stopped" : ""}`);
    const bad = (bfLinkTest.lastSteps || []).filter((x) => x.status !== "pass");
    if (bad.length) L.push(`  not passed: ${bad.map((x) => `${bfSafeCode(x.id)}=${bfSafeCode(x.status)}${x.http_status ? `(HTTP ${Number(x.http_status)})` : ""}`).join(", ")}`);
  } else L.push(`Last link test: ${bfLinkTest.running ? "running now" : "never run this session"}`);
  const probs = akoweActivity.filter((e) => e.tone === "warn" || e.tone === "error").slice(-10);
  L.push(`Recent problems (${probs.length}):`);
  for (const e of probs) {
    const bits = [new Date(e.at).toISOString().slice(11, 19), bfSafeCode(e.kind)];
    if (e.site) bits.push(bfSafeCode(e.site));
    if (e.outcome) bits.push(bfSafeCode(e.outcome));
    if (e.error) bits.push(bfSafeCode(String(e.error).split(/[\s:(]/)[0]));
    if (e.http_status) bits.push(`HTTP ${Number(e.http_status)}`);
    if (e.selftest) bits.push("(test)");
    L.push(`  ${bits.join(" ")}`);
  }
  const panel = extra && Array.isArray(extra.panelProblems) ? extra.panelProblems.slice(0, 20).map(bfSafeCode).filter(Boolean) : [];
  if (panel.length) L.push(`Panel problems shown: ${panel.join(", ")}`);
  return L.join("\n") + "\n";
}
ipcMain.handle("akowe:status", (_evt, payload) => akoweStatusSnapshot({ panelOpen: !!(payload && payload.panelOpen) }));
ipcMain.handle("akowe:run-resume", async (_evt, payload) => {
  const id = String((payload && payload.id) || "").replace(/[^\w.:-]/g, "").slice(0, 80);
  if (!id) return { ok: false, message: "There is no stopped book run to resume." };
  const r = await akoweApi("POST", `/api/autobook/${encodeURIComponent(id)}/resume`, {}, 20000);
  logEvent("akowe-run-resume", { ok: !!(r && r.status >= 200 && r.status < 300), status: r ? r.status : 0 });
  const run = await akoweRunWatch.refresh();
  if (r && r.status >= 200 && r.status < 300) return { ok: true, run, message: "Resumed — the book run is writing again." };
  const e = r && r.json && Array.isArray(r.json.errors) && r.json.errors[0];
  return { ok: false, run, message: r && r.status === 0 ? "Akọwe isn't running right now — start it (📖 Akọwe tab), then press ▶ Resume." : `Akọwe couldn't resume it${e && e.message ? `: ${String(e.message).slice(0, 200)}` : ""}.` };
});
ipcMain.handle("akowe:diagnostics", (_evt, extra) => {
  try { return { ok: true, text: akoweDiagnostics(extra) }; }
  catch (e) { return { ok: false, error: "DIAGNOSTICS_FAILED" }; }
});
ipcMain.handle("akowe:copy-diagnostics", (_evt, extra) => {
  let text;
  try { text = akoweDiagnostics(extra); } catch (e) { return { ok: false, error: "DIAGNOSTICS_FAILED" }; }
  try {
    if (!clipboard || typeof clipboard.writeText !== "function") return { ok: false, error: "NO_CLIPBOARD", text };
    clipboard.writeText(text);
    logEvent("akowe-diagnostics-copied", { chars: text.length });
    return { ok: true, text };
  } catch (e) { return { ok: false, error: "NO_CLIPBOARD", text }; }
});
ipcMain.handle("akowe:set-enabled", async (_evt, payload) => {
  const enabled = !!(payload && payload.enabled);
  state.akowe.enabled = enabled;
  state.akowe.autoConnect = enabled; // the author's own choice: off = don't switch it back on by itself
  saveStateDebounced();
  if (enabled) {
    const r = await startAkoweBridge();
    logEvent("akowe-enabled", { ok: r.ok, error: r.error || null, port: akoweBridgePort() });
  } else {
    await stopAkoweBridge();
    logEvent("akowe-disabled", {});
  }
  return akoweStatusSnapshot();
});
// The token goes to the clipboard from the main process; the renderer only
// gets it back when the user explicitly asks to reveal it.
ipcMain.handle("akowe:copy-token", () => {
  try {
    const token = akoweBridgeMod.loadOrCreateToken(userDataDir());
    if (clipboard && typeof clipboard.writeText === "function") clipboard.writeText(token);
    else return { ok: false, error: "NO_CLIPBOARD" };
    return { ok: true };
  } catch (e) { return { ok: false, error: "TOKEN_UNAVAILABLE" }; }
});
ipcMain.handle("akowe:reveal-token", () => {
  try { return { ok: true, token: akoweBridgeMod.loadOrCreateToken(userDataDir()) }; }
  catch (e) { return { ok: false, error: "TOKEN_UNAVAILABLE" }; }
});
ipcMain.handle("akowe:regenerate-token", () => {
  try {
    const t = akoweBridgeMod.regenerateToken(userDataDir());
    if (akoweBridge && akoweBridge.setToken) akoweBridge.setToken(t); // takes effect immediately; the old token stops working
    bfKeyChangedAt = Date.now();
    logEvent("akowe-token-regenerated", {});
    akoweNoteActivity({ kind: "key_changed" });
    return akoweStatusSnapshot();
  } catch (e) { return { ok: false, error: "TOKEN_WRITE_FAILED" }; }
});

// ---- 🧪 Test Akọwe link: a REAL, documented end-to-end check -------------
// Orchestration lives in akowe-link-test.js (pure, unit-tested). Here we
// give it the real pieces: the bridge status, the key file, pane readiness and
// Node's http client — so the round trips go through the bridge's own HTTP API
// exactly like Akọwe's do. Reports go to the logs folder as
// akowe-link-test-<stamp>.md / .json (no key, no prompt text).
const bfLinkTest = { running: false, stop: false, lastReport: null, lastSummary: null, lastSteps: null, stamps: new Set() };
// Where Akọwe itself runs. Default http://127.0.0.1:8780 (Akọwe's own
// default); AKOWE_PORT (the same variable Akọwe reads) changes the port;
// AUTOINJECTOR_AKOWE_APP_URL (a full loopback .../api/ping URL) overrides both.
// When neither is set, Akọwe falls back to 8781..8799 if 8780 is busy, so
// akoweFindApp() looks there too.
const AKOWE_APP_DEFAULT_PORT = 8780;
function akoweAppPort() {
  const p = Number(akoweLegacy.appEnv("PORT")); // AKOWE_PORT (or the old BOOKFORGE_PORT)
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : AKOWE_APP_DEFAULT_PORT;
}
function akoweAppUrl() {
  const u = akoweLegacy.aiEnv("APP_URL");
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(u)) return u;
  return `http://127.0.0.1:${akoweAppPort()}/api/ping`;
}
function akoweAppConfigured() { return !!(akoweLegacy.aiEnv("APP_URL") || akoweLegacy.appEnv("PORT")); }
// GET <ping> -> { running, base, pingUrl, version, other }  (other = something answered that isn't Akọwe)
async function akowePing(pingUrl, timeoutMs) {
  let base = null;
  try { base = new URL(pingUrl).origin + "/"; } catch (_) { return { running: false, base: null, pingUrl, other: false }; }
  try {
    const r = await akoweLinkTest.nodeHttp({ method: "GET", url: pingUrl, timeoutMs: timeoutMs || 3000 });
    if (r.status === 200 && r.json && akoweLegacy.isAppId(r.json.app)) return { running: true, base, pingUrl, version: r.json.version || null, other: false };
    return { running: false, base, pingUrl, other: true, http_status: r.status };
  } catch (e) { return { running: false, base, pingUrl, other: false, error: (e && e.code) || "ERROR" }; }
}
// scan: also look on 8781..8799 (only when the user pressed Connect / the link
// test / Start Akọwe — never from the panel's background check, L1).
async function akoweFindApp({ scan = true } = {}) {
  if (scan) bfApp.userAsked = true; // only the author's own actions scan (L1)
  // The Akọwe AutoInjector runs (or reuses) itself — it may be on any free port.
  const managed = akoweServerBase();
  if (managed && !akoweAppConfigured()) {
    const m = await akowePing(`${managed}api/ping`, 3000);
    if (m.running) return m;
  }
  const first = await akowePing(akoweAppUrl(), 3000);
  if (first.running || akoweAppConfigured() || !scan) return first;
  const tries = [];
  for (let p = AKOWE_APP_DEFAULT_PORT + 1; p < AKOWE_APP_DEFAULT_PORT + 20; p++) tries.push(akowePing(`http://127.0.0.1:${p}/api/ping`, 1500));
  const found = (await Promise.all(tries)).find((x) => x.running);
  return found || first;
}
// Cached "is Akọwe running?" for the panel: refreshed in the background at most every 30 s.
const bfApp = { running: null, base: null, version: null, checkedAt: 0, checking: false, userAsked: false };
// "Ping Akọwe at most every 30 s" (the panel's health dot); Connect and the
// link test still check right away when the user presses them.
const BF_APP_CHECK_MS = Number(process.env.AUTOINJECTOR_BF_APP_CHECK_MS) || 30000;
function akoweAppCheckSoon(force) {
  if (bfApp.checking || (!force && Date.now() - bfApp.checkedAt < BF_APP_CHECK_MS)) return;
  bfApp.checking = true;
  // Background check: Akọwe's usual address, or the one Connect found.
  const remembered = bfApp.base && !akoweAppConfigured() ? `${bfApp.base}api/ping` : null;
  const check = remembered && remembered !== akoweAppUrl()
    ? akowePing(remembered, 3000).then((r) => (r.running ? r : akoweFindApp({ scan: false })))
    : akoweFindApp({ scan: false });
  check.then((r) => {
    const changed = r.running !== bfApp.running || r.base !== bfApp.base;
    Object.assign(bfApp, { running: r.running, base: r.running ? r.base : bfApp.base || r.base, version: r.version || null, checkedAt: Date.now() });
    if (changed) { try { broadcast("akowe-activity", { event: null, status: akoweStatusSnapshot() }); } catch (_) {} }
  }).catch(() => {}).finally(() => { bfApp.checking = false; });
}
async function runAkoweLinkTestNow() {
  if (bfLinkTest.running) return { ok: false, error: "ALREADY_RUNNING" };
  const sites = SITE_IDS.filter((s) => state.enabled && state.enabled[s]);
  Object.assign(bfLinkTest, { running: true, stop: false });
  // never reuse a stamp: its request_ids would get the bridge's cached answers from that earlier run
  const stamp = akoweLinkTest.uniqueStamp(akoweLinkTest.stampNow(), (st) => {
    if (bfLinkTest.stamps.has(st)) return true;
    try { return fs.existsSync(path.join(outputManager.logsDir(), `akowe-link-test-${st}.md`)); } catch (_) { return false; }
  });
  bfLinkTest.stamps.add(stamp);
  logEvent("akowe-linktest-start", { sites });
  akoweNoteActivity({ kind: "linktest", say: "Link test started", tone: "info" });
  broadcast("akowe-linktest-progress", { status: "start", sites, stamp });
  let r;
  try {
    r = await akoweLinkTest.runLinkTest({
      sites,
      stamp,
      label: siteLabel,
      getStatus: () => akoweStatusSnapshot(),
      keyFileExists: () => fs.existsSync(akoweBridgeMod.tokenPath(userDataDir())),
      readKey: () => akoweBridgeMod.readToken(userDataDir()),
      siteReady: akoweSiteReady,
      akoweUrl: await (async () => { try { const f = await akoweFindApp(); return f.running ? f.pingUrl : akoweAppUrl(); } catch (_) { return akoweAppUrl(); } })(),
      getConnection: () => akoweStatusSnapshot().connection,
      replyTimeoutMs: Number(process.env.AUTOINJECTOR_BF_LINKTEST_MS) || akoweLinkTest.DEFAULT_REPLY_TIMEOUT_MS,
      shouldStop: () => bfLinkTest.stop,
      onProgress: (p) => {
        broadcast("akowe-linktest-progress", p);
        if (p.status !== "running") logEvent(p.status === "fail" ? "akowe-linktest-step-fail" : "akowe-linktest-step", { step: p.id, status: p.status, detail: p.detail });
      }
    });
  } catch (e) {
    r = { ok: false, error: String((e && e.message) || e) };
  } finally {
    bfLinkTest.running = false;
  }
  if (!r.ok) {
    logEvent("akowe-linktest-error", { error: r.error });
    broadcast("akowe-linktest-progress", { status: "done", ok: false, error: r.error });
    return r;
  }
  let appVersion = "?"; try { appVersion = app.getVersion ? app.getVersion() : "?"; } catch (_) {}
  const meta = {
    appVersion,
    akoweUrl: akoweAppUrl(),
    env: { os: `${process.platform} ${require("os").release()}`, arch: process.arch, node: process.versions.node, electron: process.versions.electron || null },
    activity: akoweActivity.slice(-30).map((a) => ({ at: a.at, kind: a.kind, site: a.site, outcome: a.outcome, http_status: a.http_status, say: a.say }))
  };
  let file = null;
  let jsonFile = null;
  try {
    const dir = outputManager.logsDir();
    file = path.join(dir, `akowe-link-test-${stamp}.md`);
    jsonFile = path.join(dir, `akowe-link-test-${stamp}.json`);
    fs.writeFileSync(file, akoweLinkTest.formatReport(r, meta));
    fs.writeFileSync(jsonFile, JSON.stringify(akoweLinkTest.reportJson(r, meta), null, 2));
  } catch (e) { logEvent("akowe-linktest-report-error", { error: String(e) }); file = null; jsonFile = null; }
  const summary = { headline: r.headline, passCount: r.passCount, failCount: r.failCount, skipCount: r.skipCount, total: r.total, stopped: r.stopped, at: Date.now() };
  bfLinkTest.lastReport = file;
  bfLinkTest.lastSummary = summary;
  bfLinkTest.lastSteps = r.results.map((x) => ({ id: x.id, status: x.status, http_status: x.http_status || null })); // ids/outcomes only (diagnostics)
  logEvent(r.failCount ? "akowe-linktest-done-with-failures" : "akowe-linktest-done", { passed: r.passCount, failed: r.failCount, skipped: r.skipCount, stopped: r.stopped, report: file });
  akoweNoteActivity({ kind: "linktest", say: `Link test finished: ${r.passCount} passed, ${r.failCount} failed, ${r.skipCount} skipped`, tone: r.failCount ? "error" : "ok" });
  const out = {
    ok: true, stopped: r.stopped, headline: r.headline, passCount: r.passCount, failCount: r.failCount, skipCount: r.skipCount, total: r.total,
    report: file, reportJson: jsonFile,
    steps: r.results.map((x) => ({ id: x.id, name: x.name, status: x.status, detail: x.detail, tip: x.tip || null, ms: x.ms, http_status: x.http_status != null ? x.http_status : null, reply_excerpt: x.reply_excerpt || null }))
  };
  broadcast("akowe-linktest-progress", { status: "done", ok: true, summary: out });
  return out;
}
ipcMain.handle("akowe:linktest-run", async () => { try { return await runAkoweLinkTestNow(); } catch (e) { bfLinkTest.running = false; return { ok: false, error: String(e) }; } });
ipcMain.handle("akowe:linktest-stop", () => { bfLinkTest.stop = true; logEvent("akowe-linktest-stop-requested", {}); return { ok: true }; });
ipcMain.handle("akowe:linktest-open-report", async (_evt, { file } = {}) => {
  try {
    const f = String(file || "");
    if (!f || path.dirname(f) !== outputManager.logsDir() || !akoweLinkTest.REPORT_NAME_RE.test(path.basename(f))) return { ok: false, error: "BAD_FILE" };
    const err = await shell.openPath(f);
    return err ? { ok: false, error: err } : { ok: true };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ---- 🔗 Connect Akọwe: one click, no copy/paste (contract v1.1) ----------
// 1. turn the bridge on if it's off; 2. check Akọwe is running (GET
// /api/ping); 3. make a one-time pairing code (2 minutes, single use) and open
// Akọwe in the default browser at
//   http://127.0.0.1:<port>/#/pair?code=<CODE>&bridge=<bridge url>
// Akọwe then trades the code for the key with POST /v1/pair — the
// connection key itself is NEVER put in a URL. 4. the panel watches for the
// pairing and Akọwe's first POST /v1/status, then shows "Connected ✔".
// Neither the code nor the key is ever logged.
const BF_NO_STATUS_AFTER_MS = 30000; // paired, but no status this long after -> say so
const bfConnect = { phase: "idle", message: null, startedAt: null, expiresAt: null, pairedAt: null, connectedAt: null, canStartApp: false, step: null, at: null };
let bfConnectBusy = false;
function akoweSetConnect(phase, extra) {
  Object.assign(bfConnect, { message: null, step: null }, extra || {}, { phase, at: Date.now() });
  logEvent("akowe-connect", { phase, step: bfConnect.step || null }); // never the code or the key
  return bfConnect;
}
// Move the Connect flow along from what the bridge has seen (called on every snapshot).
function akoweConnectAdvance(snap) {
  const c = bfConnect;
  // Once connected, fall back to "idle" if the bridge goes off or a new key is made.
  if (c.phase === "connected" && (!snap.enabled || !snap.listening || (c.connectedAt && c.connectedAt <= bfKeyChangedAt))) { akoweSetConnect("idle"); return; }
  if (!["waiting", "paired", "no_status"].includes(c.phase)) return;
  const t = Date.now();
  if (!snap.enabled || !snap.listening) { akoweSetConnect("error", { step: "bridge", message: "The bridge was turned off while connecting. Press Connect again." }); return; }
  const pairedAt = snap.pairing && snap.pairing.lastPairedAt;
  if (c.phase === "waiting" && pairedAt && pairedAt >= c.startedAt) { c.pairedAt = pairedAt; akoweSetConnect("paired", { pairedAt }); }
  const b = snap.akowe;
  if ((c.phase === "paired" || c.phase === "no_status") && b && b.receivedAt >= c.pairedAt) { akoweSetConnect("connected", { connectedAt: b.receivedAt }); return; }
  if (c.phase === "waiting" && t > c.expiresAt) akoweSetConnect("expired", { message: "Akọwe didn't pick up the connection in time (the one-time code lasts 2 minutes). Press Connect again." });
  else if (c.phase === "paired" && t - c.pairedAt > BF_NO_STATUS_AFTER_MS) akoweSetConnect("no_status", { message: "Akọwe has the connection key, but hasn't sent its progress yet. Keep the Akọwe page open. If this stays, update Akọwe — the AIs still work either way." });
}
// The Akọwe launcher next to this app (../akowe/run-akowe.bat|.sh, or the
// ../bookforge/run-bookforge.* of a checkout from before the rename), if it exists.
function akoweLauncher() {
  for (const f of akoweLegacy.launcherCandidates(__dirname, akoweLegacy.aiEnv("DIR"))) {
    try { if (fs.statSync(f).isFile()) return f; } catch (_) {}
  }
  return null;
}
async function akoweConnectNow() {
  // The Akọwe AutoInjector runs itself (or a hand-started one whose key we could read): pair it
  // directly through its API — nothing opens in the browser.
  if (akoweServerCanPair()) {
    const r = await akoweAutoPair({ manual: true });
    if (r.ok || r.phaseSet) return bfConnect;
  }
  // 1. bridge on
  if (!state.akowe.enabled || !akoweBridge) {
    state.akowe.enabled = true;
    saveStateDebounced();
    akoweSetConnect("starting_bridge");
    const r = await startAkoweBridge();
    logEvent("akowe-enabled", { ok: r.ok, error: r.error || null, port: akoweBridgePort(), via: "connect" });
    if (!r.ok || !akoweBridge) {
      const why = r.error === "EADDRINUSE" ? `another program is using port ${akoweBridgePort()} (often a second copy of AutoInjector) — close it and press Connect again` : `the bridge couldn't start (${r.error || "unknown error"})`;
      return akoweSetConnect("error", { step: "bridge", message: `Couldn't connect: ${why}.` });
    }
  }
  // 2. is Akọwe running?
  akoweSetConnect("checking");
  const found = await akoweFindApp();
  Object.assign(bfApp, { running: found.running, base: found.running ? found.base : bfApp.base || found.base, version: found.version || null, checkedAt: Date.now() });
  if (!found.running) {
    const launcher = akoweLauncher();
    const startWord = process.platform === "win32" ? "run-akowe.bat" : "run-akowe.sh";
    return akoweSetConnect("not_running", {
      step: "akowe", canStartApp: !!launcher,
      message: found.other
        ? `Something else is answering at ${found.base} — it isn't Akọwe. Start Akọwe with ${startWord} (or close the other program), then press Connect again.`
        : `Akọwe isn't running yet. Start Akọwe with ${startWord}, then press Connect again.`
    });
  }
  // 3. one-time code + open the browser (the key never goes into the URL)
  if (!akoweBridge || typeof akoweBridge.createPairingCode !== "function") return akoweSetConnect("error", { step: "bridge", message: "The bridge isn't running. Press Connect again." });
  const startedAt = Date.now();
  const code = akoweBridge.createPairingCode();
  rememberPairingCode(code); // P16: so an Extract can never contain it
  const bridgeUrl = `http://127.0.0.1:${akoweBridge.status().port}`;
  const url = `${found.base}#/pair?code=${encodeURIComponent(code)}&bridge=${encodeURIComponent(bridgeUrl)}`;
  try {
    if (!shell || typeof shell.openExternal !== "function") throw new Error("NO_SHELL");
    await shell.openExternal(url);
  } catch (e) {
    return akoweSetConnect("error", { step: "browser", message: `Couldn't open your web browser. Open ${found.base} yourself, or use “Copy connection key” under “Other ways” and paste it into Akọwe.` });
  }
  return akoweSetConnect("waiting", { startedAt, expiresAt: startedAt + akoweBridgeMod.PAIR_CODE_TTL_MS, pairedAt: null, connectedAt: null, canStartApp: false });
}
ipcMain.handle("akowe:connect", async () => {
  if (bfConnectBusy) return Object.assign(akoweStatusSnapshot(), { busy: true });
  bfConnectBusy = true;
  try { await akoweConnectNow(); }
  catch (e) { akoweSetConnect("error", { step: "unknown", message: `Something went wrong while connecting (${String((e && e.message) || e).slice(0, 80)}). Press Connect again.` }); }
  finally { bfConnectBusy = false; }
  return akoweStatusSnapshot();
});
// "Start Akọwe for me": runs ../akowe/run-akowe.(bat|sh) detached, then
// waits (up to AUTOINJECTOR_BF_START_WAIT_MS, default 90 s — the first start installs
// what Akọwe needs) until /api/ping answers.
let bfAppStarting = false;
ipcMain.handle("akowe:start-app", async () => {
  // One app: AutoInjector starts Akọwe's server itself (no separate window) when it can.
  if (process.env.AUTOINJECTOR_AKOWE_SERVER !== "0" && initAkoweServer().status().appFound) {
    const m = initAkoweServer();
    const st0 = m.status();
    if (st0.ready) return { ok: true, running: true, already: true };
    logEvent("akowe-server-begin", { reason: "start_button" });
    const st = await (["failed", "stopped", "idle"].includes(st0.phase) ? m.retry() : m.start());
    if (st.ready) return { ok: true, started: true, running: true };
    return { ok: st.phase !== "failed", started: true, running: false, message: st.message || "Akọwe is still starting — give it a moment." };
  }
  const launcher = akoweLauncher();
  if (!launcher) return { ok: false, error: "NO_LAUNCHER", message: "Couldn't find Akọwe next to this app. Start it yourself with run-akowe.bat, then press Connect again." };
  if (bfAppStarting) return { ok: false, error: "ALREADY_STARTING", message: "Akọwe is already starting — give it a moment." };
  bfAppStarting = true;
  try {
    const pre = await akoweFindApp();
    if (pre.running) return { ok: true, running: true, already: true };
    const { spawn } = require("child_process");
    const dir = path.dirname(launcher);
    let child;
    try {
      child = process.platform === "win32"
        ? spawn("cmd.exe", ["/d", "/s", "/c", `start "Akowe" "${launcher}"`], { cwd: dir, detached: true, stdio: "ignore", windowsVerbatimArguments: true })
        : spawn("sh", [launcher], { cwd: dir, detached: true, stdio: "ignore" });
      child.on("error", (e) => logEvent("akowe-app-start-error", { error: (e && e.code) || String(e) }));
      child.unref();
    } catch (e) {
      logEvent("akowe-app-start-error", { error: (e && e.code) || String(e) });
      return { ok: false, error: "SPAWN_FAILED", message: "Couldn't start Akọwe. Start it yourself with run-akowe.bat, then press Connect again." };
    }
    logEvent("akowe-app-started", { launcher: path.basename(launcher) });
    akoweNoteActivity({ kind: "app_start", say: "Starting Akọwe for you…", tone: "info" });
    const waitMs = Number(process.env.AUTOINJECTOR_BF_START_WAIT_MS) || 90000;
    const until = Date.now() + waitMs;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, Math.min(1500, Math.max(100, waitMs / 10))));
      const f = await akoweFindApp();
      if (f.running) { Object.assign(bfApp, { running: true, base: f.base, version: f.version || null, checkedAt: Date.now() }); return { ok: true, started: true, running: true }; }
    }
    return { ok: true, started: true, running: false, message: "Akọwe is still starting (the first start can take a few minutes). When its window says it is running, press Connect again." };
  } finally { bfAppStarting = false; }
});
// Open an Akọwe page in the browser (Review & approve, Go to current task,
// Open Akọwe). Only loopback http URLs; otherwise Akọwe's own address.
ipcMain.handle("akowe:open-url", async (_evt, payload) => {
  const raw = String((payload && payload.url) || "");
  let url = null;
  try { const u = new URL(raw); if (u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost") && !u.username && !u.password) url = u.href; } catch (_) {}
  if (!url) url = bfApp.base || akoweAppUrl().replace(/api\/ping$/, "");
  if (akoweShowInTab(url)) return { ok: true, inApp: true };
  try {
    if (!shell || typeof shell.openExternal !== "function") throw new Error("NO_SHELL");
    await shell.openExternal(url);
    return { ok: true };
  } catch (e) { return { ok: false, error: "OPEN_FAILED", message: `Couldn't open your web browser. Go to ${url} yourself.` }; }
});

// ---- 📖 Akọwe inside AutoInjector: one app, one launcher -------------------
// AutoInjector starts Akọwe's server itself (akowe-server.js: reuse a running
// one, else Python 3.10+ -> `python -m akowe --no-browser` on a free 127.0.0.1
// port, health wait, restart on crash with backoff, clean stop on quit) and
// shows it in the "📖 Akọwe" tab of the main window: a WebContentsView loaded
// from the server's start link (so it is signed in), locked to that server
// (other links open in the browser), which can pop out to its own window and
// back. When the server is up, Akọwe is paired with the bridge by itself (no
// Connect press). Setting: state.akowe.startWithApp (ON by default);
// AUTOINJECTOR_AKOWE_SERVER=0 turns the whole thing off (the test harnesses do).
const akoweServerMod = require("./akowe-server");
let akoweServer = null;
let akoweView = null;          // the WebContentsView showing Akọwe
let akoweViewLink = null;      // the start link it was loaded from (never logged)
let akoweViewOrigin = null;    // http://127.0.0.1:<port> — the only place it may go
let akowePopWin = null;        // the pop-out window, when Akọwe is in its own window
let akoweLastPhase = null;
let akoweLastReadyKey = null;  // "<port>|<owned>" of the last server we paired / loaded
function akoweServerEnabled() { return process.env.AUTOINJECTOR_AKOWE_SERVER !== "0" && state.akowe.startWithApp !== false; }
function akoweServerLogFile() {
  let dir = null;
  try { dir = outputManager.logsDir(); } catch (_) {}
  return path.join(dir || userDataDir(), "akowe-server.log");
}
// Akọwe's Character Forge asks this app's service bridge for pictures (POST /image/request): tell the
// Akọwe we start where the bridge is and its token, so the author never has to paste them.
function akoweChildEnv() {
  const env = Object.assign({}, process.env);
  try {
    const port = (bridgeRuntime && bridgeRuntime.port) || Number(process.env.AUTOINJECTOR_BRIDGE_PORT) || 8765;
    if (!env.AKOWE_IMAGE_BRIDGE) env.AKOWE_IMAGE_BRIDGE = `http://127.0.0.1:${port}`;
    const token = bridgeToken();
    if (token && !env.AUTOINJECTOR_BRIDGE_TOKEN) env.AUTOINJECTOR_BRIDGE_TOKEN = token;
  } catch (_) { /* no bridge info: Akọwe falls back to its own setting */ }
  return env;
}
function initAkoweServer() {
  if (akoweServer) return akoweServer;
  const ms = (k) => { const n = Number(process.env[k]); return Number.isFinite(n) && n > 0 ? n : undefined; };
  akoweServer = akoweServerMod.createServerManager({
    app: akoweServerMod.findAppDir(__dirname, akoweLegacy.aiEnv("DIR") || null),
    logFile: akoweServerLogFile(),
    logger: (kind, detail) => logEvent(`akowe-server-${kind}`, detail), // ports, codes, versions — never the token
    onChange: (st) => akoweServerChanged(st),
    healthTimeoutMs: ms("AUTOINJECTOR_AKOWE_HEALTH_MS"),
    reuseWatchMs: ms("AUTOINJECTOR_AKOWE_WATCH_MS"),
    env: akoweChildEnv(),
  });
  return akoweServer;
}
function akoweServerStart(reason) {
  const m = initAkoweServer();
  logEvent("akowe-server-begin", { reason });
  return m.start().catch((e) => { logEvent("akowe-server-error", { error: String(e) }); return m.status(); });
}
function akoweServerBase() {
  try { const s = akoweServer && akoweServer.status(); return s && s.ready ? s.base : null; } catch (_) { return null; }
}
function akoweServerCanPair() {
  try { const s = akoweServer && akoweServer.status(); return !!(s && s.ready && s.hasToken); } catch (_) { return false; }
}
function akoweServerPublicStatus() {
  const s = akoweServer ? akoweServer.status() : { phase: "idle", ready: false };
  return Object.assign({}, s, {
    enabled: akoweServerEnabled(),
    startWithApp: state.akowe.startWithApp !== false,
    autoConnect: state.akowe.autoConnect !== false,
    view: { popped: !!(akowePopWin && !akowePopWin.isDestroyed?.()), loaded: !!akoweViewLink, shown: !!akoweViewShown && !akowePopWin },
    pythonDownloadUrl: akoweServerMod.PYTHON_DOWNLOAD_URL,
  });
}
function akoweServerChanged(st) {
  try { broadcast("akowe-server", akoweServerPublicStatus()); } catch (_) {}
  const phase = st.phase;
  const prev = akoweLastPhase;
  akoweLastPhase = phase;
  if (phase === "running") {
    Object.assign(bfApp, { running: true, base: st.base, version: st.version || null, checkedAt: Date.now() });
    const key = `${st.port}|${st.owned}|${st.hasToken}`;
    if (key !== akoweLastReadyKey) {
      akoweLastReadyKey = key;
      akoweNoteActivity({ kind: "app_start", say: st.owned ? `Akọwe is running (started by AutoInjector, port ${st.port})` : `Using the Akọwe that is already running (port ${st.port})`, tone: "ok" });
      setImmediate(() => { try { akoweLoadView(); } catch (e) { logEvent("akowe-view-error", { error: String(e) }); } });
      if (st.hasToken) setTimeout(() => { akoweAutoPair({ manual: false }).catch((e) => logEvent("akowe-autopair-error", { error: String(e) })); }, 300);
    }
  } else if (phase === "failed" && prev !== "failed") {
    akoweLastReadyKey = null;
    akoweNoteActivity({ kind: "app_start", say: `Akọwe couldn't start: ${String(st.message || st.error).slice(0, 160)}`, tone: "error" });
  } else if (phase === "restarting" && prev !== "restarting") {
    akoweLastReadyKey = null;
    akoweNoteActivity({ kind: "app_start", say: String(st.message || "Akọwe stopped unexpectedly; restarting it…"), tone: "warn" });
  }
}
// Akọwe's own API with its access token (main process only; never logged).
async function akoweApi(method, p, body, timeoutMs) {
  const base = akoweServerBase();
  const tok = akoweServer && akoweServer.token();
  if (!base || !tok) return { status: 0, json: null, error: "NOT_READY" };
  let res;
  try {
    res = await akoweLinkTest.nodeHttp({ method, url: base.replace(/\/$/, "") + p, headers: { Authorization: `Bearer ${tok}`, Accept: "application/json" }, body, timeoutMs: timeoutMs || 15000 });
  } catch (e) { return { status: 0, json: null, error: (e && e.code) || "ERROR" }; }
  // ⏹ a book run was cancelled / paused / resumed from here (🎛️ Studio's ⏹ Stop, the panel, Alfred): show it in the
  // title bar's run strip now, not at the next run-guard tick (up to 15 s) — the strip used to linger after ⏹ Stop
  if (method === "POST" && /^\/api\/autobook\/[^/]+\/(cancel|pause|resume)$/.test(String(p)) && res && res.status >= 200 && res.status < 300) akoweRunChangedSoon();
  return res;
}
/** Re-read the book run and push the new status to the window (the run strip, the 📖 panel) right away. */
function akoweRunChangedSoon() {
  setImmediate(() => {
    runGuardTick().catch(() => {}).finally(() => {
      try { broadcast("akowe-activity", { event: null, status: akoweStatusSnapshot() }); } catch (_) {}
    });
  });
}
// Pair Akọwe with the bridge by itself (what "🔗 Connect" + Akọwe's #/pair page do, without the browser):
// bridge on, a one-time code, and Akọwe's POST /api/slots/pair-autoinjector. Leaves Akọwe alone when
// its AI slots use something else (an API key) — that would overwrite the author's choice; Connect still can.
let akoweAutoPairBusy = false;
async function akoweAutoPair({ manual } = {}) {
  if (akoweAutoPairBusy) return { ok: false, skipped: "busy" };
  if (!manual && state.akowe.autoConnect === false) { logEvent("akowe-autopair-skipped", { reason: "turned_off" }); return { ok: false, skipped: "off" }; }
  if (!akoweServerCanPair()) return { ok: false, skipped: "not_ready" };
  akoweAutoPairBusy = true;
  try {
    if (!state.akowe.enabled || !akoweBridge) {
      state.akowe.enabled = true;
      saveStateDebounced();
      if (manual) akoweSetConnect("starting_bridge");
      const r = await startAkoweBridge();
      logEvent("akowe-enabled", { ok: r.ok, error: r.error || null, port: akoweBridgePort(), via: manual ? "connect" : "auto" });
      if (!r.ok || !akoweBridge) {
        const why = r.error === "EADDRINUSE" ? `another program is using port ${akoweBridgePort()} (often a second copy of AutoInjector) — close it and press Connect again` : `the bridge couldn't start (${r.error || "unknown error"})`;
        akoweSetConnect("error", { step: "bridge", message: `Couldn't connect Akọwe: ${why}.` });
        return { ok: false, error: r.error || "BRIDGE", phaseSet: true };
      }
    }
    const slots = await akoweApi("GET", "/api/slots");
    const list = Array.isArray(slots.json) ? slots.json : (slots.json && Array.isArray(slots.json.slots) ? slots.json.slots : null);
    if (slots.status !== 200 || !list) {
      logEvent("akowe-autopair-error", { step: "slots", http_status: slots.status || null, error: slots.error || null });
      if (manual) { akoweSetConnect("error", { step: "akowe", message: "Couldn't read Akọwe's AI settings. Press Connect again." }); return { ok: false, phaseSet: true }; }
      return { ok: false };
    }
    const custom = list.filter((x) => x && x.adapter_id && !["none", "autoinjector"].includes(x.adapter_id));
    if (custom.length && !manual) {
      logEvent("akowe-autopair-skipped", { reason: "custom_slots", slots: custom.map((x) => x.slot_id) });
      akoweNoteActivity({ kind: "autopair", say: "Akọwe uses its own AI settings, so it was not switched to AutoInjector's AIs. Press “🔗 Connect Akọwe” to switch.", tone: "info" });
      return { ok: false, skipped: "custom_slots" };
    }
    const code = akoweBridge.createPairingCode();
    rememberPairingCode(code);
    const startedAt = Date.now();
    akoweSetConnect("waiting", { startedAt, expiresAt: startedAt + akoweBridgeMod.PAIR_CODE_TTL_MS, pairedAt: null, connectedAt: null, canStartApp: false });
    const bridgeUrl = `http://127.0.0.1:${akoweBridge.status().port}`;
    const r = await akoweApi("POST", "/api/slots/pair-autoinjector", { code, bridge_url: bridgeUrl }, 45000);
    if (r.status === 200 && r.json && r.json.connected) {
      logEvent("akowe-autopair", { ok: true, manual: !!manual, slots: Array.isArray(r.json.slots) ? r.json.slots.length : null });
      akoweNoteActivity({ kind: "autopair", say: "Akọwe is connected to your AIs (done by itself)", tone: "ok" });
      try { broadcast("akowe-activity", { event: null, status: akoweStatusSnapshot() }); } catch (_) {}
      return { ok: true };
    }
    const msg = r.json && Array.isArray(r.json.errors) && r.json.errors[0] ? String(r.json.errors[0].message || r.json.errors[0].code || "").slice(0, 120) : (r.error || `HTTP ${r.status}`);
    logEvent("akowe-autopair-error", { step: "pair", http_status: r.status || null, error: r.error || null });
    akoweSetConnect("error", { step: "akowe", message: `Couldn't connect Akọwe by itself (${msg}). Press “🔗 Connect Akọwe” to try again.` });
    return { ok: false, phaseSet: true };
  } finally { akoweAutoPairBusy = false; }
}

// -- the view
function akoweIsLocalUrl(u) {
  try { const x = new URL(u); return x.protocol === "http:" && (x.hostname === "127.0.0.1" || x.hostname === "localhost") && !x.username && !x.password; } catch (_) { return false; }
}
function akoweSameServer(u) {
  try { return !!akoweViewOrigin && new URL(u).origin === akoweViewOrigin; } catch (_) { return false; }
}
function akoweOpenOutside(u) {
  try { const x = new URL(u); if (!["http:", "https:", "mailto:"].includes(x.protocol)) return; } catch (_) { return; }
  try { shell.openExternal(u); } catch (_) {}
}
// Only Akọwe's own server inside; everything else goes to the default browser.
function lockAkoweContents(wc) {
  if (!wc || typeof wc.on !== "function") return;
  const guard = (e, u) => { if (akoweSameServer(u)) return; try { e.preventDefault(); } catch (_) {} logEvent("akowe-view-link-outside", {}); akoweOpenOutside(u); };
  wc.on("will-navigate", guard);
  wc.on("will-redirect", guard);
  try {
    wc.setWindowOpenHandler(({ url }) => {
      if (akoweSameServer(url)) {
        return { action: "allow", overrideBrowserWindowOptions: { width: 1100, height: 800, autoHideMenuBar: true, title: "Akọwe",
          webPreferences: { partition: "persist:akowe", contextIsolation: true, nodeIntegration: false, sandbox: true } } };
      }
      akoweOpenOutside(url);
      return { action: "deny" };
    });
  } catch (_) {}
  wc.on("did-create-window", (w) => { try { lockAkoweContents(w.webContents); } catch (_) {} });
  wc.on("did-fail-load", (_e, code, _desc, _url, isMainFrame) => {
    if (isMainFrame === false || code === -3) return;
    logEvent("akowe-view-load-failed", { code, severity: "warn" }); // never the address (it may carry the start link)
  });
  wc.on("did-finish-load", () => { try { broadcast("akowe-server", akoweServerPublicStatus()); } catch (_) {} });
}
// 🌙 Akọwe has its own dark theme (its style.css follows prefers-color-scheme); AutoInjector is always dark. So the
// Akọwe view reports "dark" whatever the OS says — Chromium's media emulation for this one page only (the AI panes
// and everything else keep the OS setting). Applied again after each navigation; a failure only leaves the OS look.
function akoweDarkScheme(wc) {
  const apply = () => {
    try {
      if (wc.isDestroyed()) return;
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] })
        .catch(() => logEvent("akowe-view-theme", { outcome: "error", severity: "warn" }));
    } catch (_) { logEvent("akowe-view-theme", { outcome: "error", severity: "warn" }); }
  };
  apply();
  wc.on("did-navigate", apply); // main-frame page loads only (a reload or a new start link)
}
function ensureAkoweView() {
  if (akoweView && !akoweView.webContents.isDestroyed()) return akoweView;
  akoweView = new WebContentsView({ webPreferences: { partition: "persist:akowe", contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, // PR #123: keeps working while minimised
    preload: path.join(__dirname, "akowe-view-preload.js") } }); // 🎯 Reconnect only (akowe-reconnect.js)
  lockAkoweContents(akoweView.webContents);
  akoweDarkScheme(akoweView.webContents);
  try { akoweView.setVisible(false); } catch (_) {}
  if (win) win.contentView.addChildView(akoweView); // added last: above the AI panes when its tab shows
  return akoweView;
}
function akoweLoadView(force) {
  const link = akoweServer && akoweServer.startLink();
  if (!link || !win) return false;
  const v = ensureAkoweView();
  if (!force && akoweViewLink === link) return true;
  akoweViewLink = link;
  try { akoweViewOrigin = new URL(link).origin; } catch (_) { akoweViewOrigin = null; }
  logEvent("akowe-view-load", { port: akoweServer.status().port, signedIn: akoweServer.status().hasToken });
  v.webContents.loadURL(link).catch(() => {});
  return true;
}
let akoweTabActive = false;
let akoweViewShown = false; // laid over the tab right now
function placeAkoweView(rect, modal) {
  if (!akoweView || akoweView.webContents.isDestroyed() || akowePopWin) return;
  const show = !!(akoweTabActive && rect && !modal && akoweViewLink && akoweServerBase());
  try { akoweView.setVisible(show); } catch (_) {}
  if (show) akoweView.setBounds(rect);
  akoweViewShown = show;
}
// "Open Akọwe" / "Review & approve" from the panel: show it here when it is our server.
function akoweShowInTab(url) {
  if (!akoweView || !akoweViewLink || !akoweSameServer(url)) return false;
  const target = new URL(url);
  const cur = akoweView.webContents.getURL();
  if (target.hash && target.hash !== "#/" && !/token=/.test(target.hash)) { try { akoweView.webContents.loadURL(target.href); } catch (_) {} }
  else if (!cur) akoweLoadView(true);
  if (akowePopWin && !akowePopWin.isDestroyed?.()) { try { akowePopWin.focus(); } catch (_) {} }
  else broadcast("akowe-tab-show", {});
  return true;
}
function akowePopOut() {
  if (!akoweView || akowePopWin) return { ok: !!akowePopWin };
  try { win && win.contentView.removeChildView(akoweView); } catch (_) {}
  const pw = new BaseWindow({ width: 1200, height: 860, title: "Akọwe — inside AutoInjector" });
  akowePopWin = pw;
  pw.contentView.addChildView(akoweView);
  try { akoweView.setVisible(true); } catch (_) {}
  const fit = () => { try { const [w, h] = pw.getContentSize(); akoweView.setBounds({ x: 0, y: 0, width: w, height: h }); } catch (_) {} };
  fit();
  pw.on("resize", fit);
  // Closing the pop-out puts Akọwe back into the tab (the page keeps its place).
  pw.on("close", () => { akoweDock(); });
  logEvent("akowe-view-popout", {});
  broadcast("akowe-server", akoweServerPublicStatus());
  return { ok: true };
}
function akoweDock() {
  const pw = akowePopWin;
  if (!pw) return { ok: true };
  akowePopWin = null;
  try { pw.contentView.removeChildView(akoweView); } catch (_) {}
  try { if (akoweView && !akoweView.webContents.isDestroyed() && win) { win.contentView.addChildView(akoweView); akoweView.setVisible(false); } } catch (_) {}
  try { if (!pw.isDestroyed?.()) pw.destroy(); } catch (_) {}
  logEvent("akowe-view-dock", {});
  broadcast("akowe-server", akoweServerPublicStatus());
  broadcast("akowe-tab-show", {});
  syncPaneBounds();
  return { ok: true };
}
ipcMain.handle("akowe-server:status", () => akoweServerPublicStatus());
ipcMain.handle("akowe-server:retry", async () => {
  const m = initAkoweServer();
  logEvent("akowe-server-begin", { reason: "try_again" });
  akoweLastReadyKey = null;
  m.retry().catch(() => {});
  return akoweServerPublicStatus();
});
ipcMain.handle("akowe-server:set-autostart", async (_evt, payload) => {
  const on = !!(payload && payload.on);
  state.akowe.startWithApp = on;
  saveStateDebounced();
  logEvent("akowe-server-autostart", { on });
  if (on && process.env.AUTOINJECTOR_AKOWE_SERVER !== "0") {
    const st = initAkoweServer().status();
    if (!["running", "starting", "restarting", "checking", "finding_python", "preparing", "installing"].includes(st.phase)) akoweServerStart("setting_on");
  }
  return akoweServerPublicStatus();
});
ipcMain.handle("akowe-server:open-log", async () => {
  const f = akoweServerLogFile();
  try { if (!fs.existsSync(f)) fs.writeFileSync(f, ""); const err = await shell.openPath(f); return err ? { ok: false, error: "OPEN_FAILED", file: f } : { ok: true, file: f }; }
  catch (e) { return { ok: false, error: "OPEN_FAILED", file: f }; }
});
ipcMain.handle("akowe-server:get-python", async () => {
  try { await shell.openExternal(akoweServerMod.PYTHON_DOWNLOAD_URL); return { ok: true }; } catch (_) { return { ok: false, url: akoweServerMod.PYTHON_DOWNLOAD_URL }; }
});
ipcMain.handle("akowe-view:tab", (_evt, payload) => {
  akoweTabActive = !!(payload && payload.active);
  if (akoweTabActive && akoweServerBase() && !akoweViewLink) akoweLoadView();
  syncPaneBounds();
  return akoweServerPublicStatus();
});
ipcMain.handle("akowe-view:reload", () => { const ok = akoweLoadView(true); return Object.assign(akoweServerPublicStatus(), { ok }); });
ipcMain.handle("akowe-view:pop-out", () => Object.assign(akowePopOut(), { status: akoweServerPublicStatus() }));
ipcMain.handle("akowe-view:dock", () => Object.assign(akoweDock(), { status: akoweServerPublicStatus() }));

// 🎯 Reconnect from Akọwe's ⚡ Make-a-book window (akowe-reconnect.js, akowe-view-preload.js): switch to the 🤖 tab,
// open that AI's 🎯 card and start 🔢 Do it for me with a number. Only Akọwe's own page in the 📖 tab may ask.
function akoweHostCaller(evt) {
  try {
    const wc = evt && evt.sender;
    if (!wc || !akoweView || akoweView.webContents.isDestroyed() || wc !== akoweView.webContents) return false;
    const frame = evt.senderFrame;
    if (frame && frame.parent) return false; // the page itself, not a frame inside it
    return akoweSameServer((frame && frame.url) || wc.getURL());
  } catch (_) { return false; }
}
const akoweReconnect = require("./akowe-reconnect").createAkoweReconnect({
  isAkowePage: akoweHostCaller,
  label: (s) => siteLabel(s),
  enabled: (s) => !!state.enabled[s],
  health: (s) => selfRepair.health(s),
  teachActive: (s) => selfRepair.teachActive(s),
  akoweUsing: (s) => akoweUsingPane(s),
  startTeach: async (s) => {
    const r = await selfRepair.startTeach(s, null, { auto: false });
    if (r && r.ok && !r.already) teachParkWaiting(s); // same as the pane's own 🔢 button: the setup owns the pane now
    return r;
  },
  showPane: (s, info) => {
    try { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } } catch (_) {}
    broadcast("akowe-reconnect", { site: s, number: info.number || null, already: !!info.already, error: info.error || null });
  },
  log: (kind, detail) => logEvent(kind, detail),
});
ipcMain.handle("akowe-host:status", (evt) => akoweReconnect.status(evt));
ipcMain.handle("akowe-host:reconnect", (evt, payload) => akoweReconnect.reconnect(evt, payload));

// ==== 🧰 TOOL SERVERS (MCP: mcp-client.js / mcp-manager.js) — nothing runs until the user adds one ====
// Outside tool servers the user adds in ⚙ More settings → 🧰 Tools (a program started over stdio, or a web
// address over Streamable HTTP). Connected servers' tools go into tool-provider.js (the butler's USE_TOOL,
// always "ask") and Alfred uses them through mcp_tools / mcp_call (every call on an "I will" card). Env values
// and headers are sealed with secret-store.js and never logged, shown or returned. See docs/ALFRED.md.
const mcpManager = require("./mcp-manager").createMcpManager({
  file: path.join(userDataDir(), "autoinjector-mcp-servers.json"),
  seal: (v) => secretStore.seal(v),
  open: (v) => secretStore.open(v),
  toolProvider,
  log: (kind, detail) => logEvent(kind, detail),
  saveImage: (buf, mime) => {
    const ext = /jpe?g/i.test(mime) ? "jpg" : /webp/i.test(mime) ? "webp" : /gif/i.test(mime) ? "gif" : "png";
    try { return outputManager.saveBuffer(outputManager.imagesDir(), `tool-server-${Date.now()}.${ext}`, buf); } catch (_) { return null; }
  },
});
const mcpSafe = (fn) => async (_e, p) => { try { return await fn(p && typeof p === "object" ? p : {}); } catch (e) { return { ok: false, error: "ERROR", message: "Something went wrong with the tool server on my side." }; } };
ipcMain.handle("mcp:list", mcpSafe(() => Object.assign(mcpManager.list(), { secureStorage: secretStore.available() })));
ipcMain.handle("mcp:add", mcpSafe(async (p) => {
  const r = mcpManager.add({ name: p.name, line: p.line, secrets: p.secrets });
  if (!r.ok || p.start === false) return r;
  const s = await mcpManager.start(r.server.id);
  return Object.assign({}, s, { added: true, message: s.ok ? `${r.message} ${s.message}` : `${r.message} But it didn't start: ${s.message}` });
}));
ipcMain.handle("mcp:start", mcpSafe((p) => mcpManager.start(p.id)));
ipcMain.handle("mcp:stop", mcpSafe((p) => mcpManager.stop(p.id)));
ipcMain.handle("mcp:remove", mcpSafe((p) => mcpManager.remove(p.id)));
// Stop OUR tool servers cleanly before quitting (stdin closed → SIGTERM → SIGKILL); never hang the quit.
let mcpQuitDone = false;
app.on("before-quit", (event) => {
  if (mcpQuitDone || !mcpManager.list().servers.some((s) => s.status === "connected" || s.status === "starting")) return;
  event.preventDefault();
  mcpQuitDone = true;
  const t = setTimeout(() => app.quit(), 5000);
  mcpManager.stopAll().catch(() => {}).finally(() => { clearTimeout(t); app.quit(); });
});
process.on("exit", () => { try { mcpManager.killAll(); } catch (_) {} });
// ==== end 🧰 TOOL SERVERS ====

// ==== 🎩 ALFRED HOOK (alfred-main.js / alfred.js / alfred-tools.js) — OFF by default ====
// Alfred is the butler grown into an assistant that can use the whole app through a fixed tool
// registry. Everything lives in the alfred-*.js files; this block only hands him the app's own
// functions. Off = no AI calls, no polling, no UI beyond the 🎩 switch. See docs/ALFRED.md.
const alfred = require("./alfred-main").installAlfred({
  ipcMain, shell, state, siteIds: SITE_IDS, userDataDir, logEvent, broadcast, broadcastListeners,
  akoweApi, akoweServerBase, akoweShowInTab, akoweLoadView,
  // 📖 which book is open: the Akọwe tab's address, else the book Akọwe last pushed in its status (never logged)
  akoweViewUrl: () => { try { return akoweView && !akoweView.webContents.isDestroyed() ? akoweView.webContents.getURL() : ""; } catch (_) { return ""; } },
  akowePushedBook: () => (akoweCarry.akowe && akoweCarry.akowe.project) || null,
  sendTextTo, withEnvelope, selfRepair, selfRepairStatus, buildExtract,
  paneProblem: (site) => paneProblemRaw(site), // 💬 "AIs n/3" counts the panes that can take a message (report #15)
  askPane: (site, text, o) => lanesAskPane(site, text, o), // 💬 ask_ai (🔀 through the AI lanes): send + wait for THAT message's answer (PR #126)
  outputManager, dbService, imageProvider, videoProvider, interpreterProvider, ollamaManager,
  videoStatus: () => videoQuickStatus(), // 🎬 FramePack / Wan count as "video ✓", not only the old endpoint
  mcp: mcpManager, // 🧰 tool servers (mcp_tools / mcp_call)
  // his side panel is docked in the control panel; main hooks Ctrl/Cmd+Shift+A on every page of the app
  app, mainWindow: () => win,
  hardware: () => llmSetup.hardware(), speeds: () => llmSpeeds(), // 👥 his team: fit ratings + the VRAM guard
});
// ==== end 🎩 ALFRED HOOK ====

// ==== 📺 YOUTUBE (yt-main.js / yt-store.js / yt-pipeline.js / yt-scheduler.js; yt-media.js, yt-upload.js) ====
// A faceless channel generator: idea → script (an AI pane or Alfred's local model writes, a second AI reviews) →
// voice → pictures / clips → ffmpeg → thumbnail → metadata → your review → upload with publishAt. Everything is
// saved per step under "stuff and thing"/youtube; the scheduler keeps the queue filled ahead of each channel's
// cadence (idle-only GPU work) without Alfred being open. Channels yt:* — see YOUTUBE.md.
const ytMain = require("./yt-main");
let ytApp = null;
// 💻 is Alfred's local model REALLY answering? (ai-lanes.js createLocalProbe: asks the local server for its model list,
// 1.5 s limit, a few seconds' cache) — a model name in the settings alone is not "ready" (Studio health, lanes, Avatars)
const localModelConfig = () => {
  const s = (alfred && alfred.getSettings && alfred.getSettings()) || {};
  const model = s.local && s.local.model;
  let endpoint = s.local && s.local.endpoint;
  if (model && !endpoint) { try { const m = ollamaManager.managedStatus(); if (m && m.running && m.endpoint) endpoint = `${String(m.endpoint).replace(/\/+$/, "")}/v1`; } catch (_) {} }
  return { model: model || "", endpoint: endpoint || "" };
};
const localProbe = require("./ai-lanes").createLocalProbe({ config: localModelConfig, log: (k, d) => logEvent(k, d) });
let ytDeps = null; // (🧑‍🎨 Avatars below reuse the same AI / Akọwe / media helpers)
try {
  ytDeps = {
    ipcMain, broadcast, logEvent,
    root: () => process.env.AUTOINJECTOR_YT_DIR || path.join((() => { try { return outputManager.root(); } catch (_) { return null; } })() || userDataDir(), "youtube"),
    // the AIs that write and review: a pane through the same send + capture as Alfred's ask_ai, or Alfred's local model
    askPane: (site, text, o) => lanesAskPane(site, text, o), // 🔀 through the AI lanes
    akoweApi: (m, p, b, t) => akoweApi(m, p, b, t), // 📖 story Shorts read a linked book's story map (yt-story.js)
    paneProblem: (site) => { const p = paneProblemRaw(site); return aiLanesApp ? aiLanesApp.paneProblem(site, p) : p; }, // 🔀 another lane covers a broken pane
    localAsk: async (prompt, { signal } = {}) => {
      const s = alfred.getSettings() || {};
      const model = s.local && s.local.model;
      if (!model) return { ok: false, error: "NO_LOCAL_MODEL", say: "no local model is chosen for Alfred" };
      let endpoint = s.local.endpoint;
      if (!endpoint) { try { const m = ollamaManager.managedStatus(); if (m && m.running && m.endpoint) endpoint = `${String(m.endpoint).replace(/\/+$/, "")}/v1`; } catch (_) {} }
      const brain = require("./alfred-ai");
      let res;
      try { res = await brain.next({ kind: "local", endpoint: endpoint || brain.DEFAULT_LOCAL_BASE, model, timeoutMs: 600000 }, [{ role: "system", content: "You write for a YouTube channel. Answer exactly in the format asked for." }, { role: "user", content: String(prompt) }], [], {}, { signal }); }
      catch (_) { res = { ok: false, kind: "network" }; }
      if (!res || !res.ok) return { ok: false, error: String((res && (res.kind || res.error)) || "LOCAL_FAILED").toUpperCase(), say: "Alfred's local AI didn't answer" };
      return { ok: true, text: String((res.message && res.message.content) || "") };
    },
    localReady: async () => { try { return await localProbe.ready(); } catch (_) { return false; } },
    localStatus: () => localProbe.status(), // { ready, code, say } — the plain reason when it isn't
    // ✨ what the AIs' suggestions may pick from (yt-autofill.js): installed voices, saved picture recipes, character locks
    inventory: async () => {
      const out = { voices: piperVoiceNames() };
      try { const r = await sdStudio().recipesOp("list", {}); out.recipes = ((r && (r.recipes || r.items)) || []).map((x) => x && (x.name || x.id)).filter(Boolean); } catch (_) { out.recipes = []; }
      try { const r = sdLibrary().listLocks(); out.locks = ((r && r.locks) || []).map((x) => x && (x.name || x.id)).filter(Boolean); } catch (_) { out.locks = []; }
      return out;
    },
    // yt-media.js's deps: the voice, 🎨 Images and 🎬 Video modules and the ffmpeg found like the trailer finds it
    mediaDeps: () => {
      let ffmpegPath = null;
      try { const roots = []; for (const t of sdTargets()) { if (t.dir) roots.push(t.dir); } ffmpegPath = require("./video-trailer").findFfmpeg({ roots }); } catch (_) {}
      return { voice: voiceProvider, images: sdApiMod.get(), video: videoApiMod.get(), ffmpegPath: process.env.AUTOINJECTOR_FFMPEG || ffmpegPath || null, log: (k, d) => logEvent(k, d) };
    },
    // 🧩 the ComfyUI the channel workflows run on (yt-comfy.js): the same one 🎬 Video finds (never started just for this)
    comfyBase: async () => { try { const r = await videoComfy({ url: (state.videoStudio && state.videoStudio.comfyUrl) || undefined }); return r ? r.base : null; } catch (_) { return null; } },
    // the GPU work for far-off episodes waits until nobody has used the PC for a while
    isIdle: (minutes) => { try { const { powerMonitor } = require("electron"); return !powerMonitor || powerMonitor.getSystemIdleTime() >= (Number(minutes) || 10) * 60; } catch (_) { return true; } },
    // 🎩 the other notices (exported, a late slot, gave up making one, needs set-up); review / uploaded / scheduled /
    // upload failed go out on the 'yt-episode' broadcast, which Alfred's watcher turns into his notices
    notice: (kind, key, text) => { try { alfred.notice("youtube", key, text, { force: kind === "failed" }); } catch (_) {} },
    secrets: ytMain.sealedSecrets(secretStore, path.join(userDataDir(), "youtube-secrets.json")),
    openExternal: (url) => shell.openExternal(url),
    openPath: (p) => shell.openPath(p),
    // 📖 Book → channel (yt-book.js): Akọwe's own API (books, chapters, characters, pictures, its trailer) and the 🎞 trailer maker
    akowe: { api: (m, p, b, ms) => akoweApi(m, p, b, ms || 15000), conn: () => ({ base: akoweServerBase(), token: akoweServer && akoweServer.token() }) },
    trailer: () => videoTrailer(),
  };
  ytApp = ytMain.installYouTube(ytDeps);
} catch (e) { logEvent("yt-main", { step: "install", outcome: "error", severity: "warn" }); }
// ==== end 📺 YOUTUBE ====

// ==== 🧑‍🎨 AVATARS (av-main.js / av-store.js / av-plan.js; av-look.js, av-use.js) ====
// Character profiles with a locked look: the 3 AIs plan them, av-look keeps the same face in every picture, av-use
// takes them into books, YouTube and video. Saved under "stuff and thing"/avatars. Channels av:* — see AVATARS.md.
let avApp = null;
let avDraw = null; // 🗂 sheets & tools: its own offscreen page renderers (PNG / PDF), made on first use
const avDrawers = () => avDraw || (avDraw = { image: renderImage.createRenderer({ makeWindow: renderImage.electronWindowFactory(require("electron")), log: logEvent }), pdf: renderPdf.createPdfRenderer({ makeWindow: renderPdf.electronWindowFactory(require("electron")), log: logEvent }) });
try {
  const d = ytDeps || {};
  avApp = require("./av-main").installAvatars({
    ipcMain, broadcast, logEvent,
    root: () => process.env.AUTOINJECTOR_AV_DIR || path.join((() => { try { return outputManager.root(); } catch (_) { return null; } })() || userDataDir(), "avatars"),
    askPane: (site, text, o) => lanesAskPane(site, text, o), paneProblem: d.paneProblem, localAsk: d.localAsk, localReady: d.localReady,
    akoweApi: (m, p, b, t) => akoweApi(m, p, b, t), akoweConn: () => ({ base: akoweServerBase(), token: akoweServer && akoweServer.token() }), inventory: d.inventory, mediaDeps: d.mediaDeps, comfyBase: d.comfyBase, openPath: (p) => shell.openPath(p),
    sd: () => sdStudio(), library: () => sdLibrary(), judge: () => imageJudge(), // av-look's deps (sd-studio: status, requestFrom)
    renderImage: () => avDrawers().image, renderPdf: () => avDrawers().pdf, nativeImage: () => require("electron").nativeImage, isIdle: d.isIdle, // 🗂 av-sheets-main.js
    // ✨ av-alive.js: the downloaded voices, and SVG → PNG in the offscreen drawing page (render-image.js) for the cards
    voiceNames: () => piperVoiceNames(), drawPicture: (b) => avDrawers().image.render(b), // (the same offscreen drawer as 🗂 sheets)
    yt: () => (ytApp && ytApp.handlers ? { handlers: ytApp.handlers, call: (ch, p) => (ytApp.handlers[ch] ? ytApp.handlers[ch]({}, p) : { ok: false, error: "NO_CHANNEL" }) } : null),
    pickImage: async () => {
      const r = await dialog.showOpenDialog(win || undefined, { title: "Choose a picture of the avatar (yours, or one you have permission to use)", properties: ["openFile"], filters: [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "webp"] }] });
      return r && !r.canceled && r.filePaths && r.filePaths[0] ? r.filePaths[0] : null;
    },
  });
} catch (e) { logEvent("av-main", { step: "install", outcome: "error", severity: "warn" }); }
// ==== end 🧑‍🎨 AVATARS ====

// ==== 🔀 AI LANES (ai-lanes-main.js / ai-lanes.js) — never stuck on one website ====
// Per AI: 🌐 web pane → 🔑 its official API (the user's own key, sealed with secret-store.js) → 💻 Alfred's local
// model, in the order the user picks; a broken pane hands the request to the next lane and says so, and gets it back
// when it works again. "Official only" = no web-page automation. A daily check-in warns when a site changed. lanes:*
try {
  const d = ytDeps || {};
  aiLanesApp = require("./ai-lanes-main").installLanes({
    ipcMain, userDataDir, secretStore, logEvent, broadcast,
    askPane: (site, text, o) => alfredAskPane(site, text, o),
    paneProblem: (site) => paneProblemRaw(site),
    paneState: (site) => { try { return selfRepair.health(site); } catch (_) { return null; } },
    // 💻 the local lane: Alfred's local model (the same call as 📺's localAsk, with a neutral instruction)
    localAsk: async (prompt, { signal, timeoutMs } = {}) => {
      const s = (alfred && alfred.getSettings && alfred.getSettings()) || {};
      const model = s.local && s.local.model;
      if (!model) return { ok: false, error: "NO_LOCAL_MODEL" };
      let endpoint = s.local.endpoint;
      if (!endpoint) { try { const m = ollamaManager.managedStatus(); if (m && m.running && m.endpoint) endpoint = `${String(m.endpoint).replace(/\/+$/, "")}/v1`; } catch (_) {} }
      const brain = require("./alfred-ai");
      let res;
      try { res = await brain.next({ kind: "local", endpoint: endpoint || brain.DEFAULT_LOCAL_BASE, model, timeoutMs: Number(timeoutMs) || 600000 }, [{ role: "system", content: "Answer exactly in the format asked for." }, { role: "user", content: String(prompt) }], [], {}, { signal }); }
      catch (_) { res = { ok: false, kind: "network" }; }
      if (!res || !res.ok) return { ok: false, error: String((res && (res.kind || res.error)) || "LOCAL_FAILED").toUpperCase() };
      return { ok: true, text: String((res.message && res.message.content) || "") };
    },
    localReady: d.localReady, localStatus: d.localStatus,
    probe: (list) => (list ? selfRepair.probeMany(list, "you-asked", "demand") : selfRepair.probeMany(null, "lanes-daily", "periodic")), // the 🌅 daily check waits for idle panes
    notice: (kind, key, text, o) => { try { alfred.notice(kind, key, text, o); } catch (_) {} },
  });
} catch (e) { logEvent("ai-lanes", { step: "install", outcome: "error", severity: "warn" }); }
// ==== end 🔀 AI LANES ====
// ==== 🎬 STUDIO (st-main.js / st-store.js / st-flow.js; the stage kinds: st-kinds.js) ====
// One project flows through the parts by itself: idea → plan (the 3 AIs) → stages (Akọwe, 🧑‍🎨, 🎨, 🎬, 📺) with
// checkpoints, one asset library per project, pause / resume / stop, restart-safe. Saved under "stuff and thing"/studio.
let stApp = null;
try {
  const d = ytDeps || {};
  const md = () => { try { return d.mediaDeps ? d.mediaDeps() : {}; } catch (_) { return {}; } };
  const hcall = (get, re) => ({ call: (ch, p) => { const app = get(); return app && app.handlers && re.test(ch) && app.handlers[ch] ? app.handlers[ch]({}, p || {}) : { ok: false, error: "NO_CHANNEL" }; } });
  // a part read fresh on every use (started later → seen), handed over as a plain object
  const lazy = (get) => new Proxy({}, { get: (_t, k) => { const o = (() => { try { return get(); } catch (_) { return null; } })(); const v = o ? o[k] : undefined; return typeof v === "function" ? v.bind(o) : v; }, has: (_t, k) => { try { const o = get(); return !!o && k in o; } catch (_) { return false; } } });
  stApp = require("./st-main").installStudio({
    ipcMain, broadcast, logEvent,
    root: () => process.env.AUTOINJECTOR_ST_DIR || path.join((() => { try { return outputManager.root(); } catch (_) { return null; } })() || userDataDir(), "studio"),
    isIdle: d.isIdle, openPath: (p) => shell.openPath(p),
    showTab: (tab) => broadcast("app-tab-show", { tab }),
    notice: (key, text) => { try { alfred.notice("studio", key, text); } catch (_) {} },
    // st-kinds.js's deps (each read fresh, so a part started later is seen)
    kindsDeps: {
      akoweApi: (m, p, b, t) => akoweApi(m, p, b, t),
      av: hcall(() => avApp, /^av:/), yt: hcall(() => ytApp, /^yt:/),
      sd: lazy(() => sdStudio()), trailer: lazy(() => videoTrailer()), voice: voiceProvider, ffmpegPath: () => md().ffmpegPath || null,
      exportEpisode: (ep, dir) => (ytApp && ytApp.uploader ? ytApp.uploader.exportOnly((ytApp.store.getEpisode && ytApp.store.getEpisode(ep.id)) || ep, dir) : require("./yt-main").fallbackExport(ep, dir)),
      ask: (who, prompt, signal) => (avApp && avApp.askOne ? avApp.askOne(who, prompt, signal) : { ok: false, error: "NO_AI" }),
      available: (who) => !!(avApp && avApp.available && avApp.available(who)),
      log: (k, x) => logEvent(k, x),
    },
  });
} catch (e) { logEvent("st-main", { step: "install", outcome: "error", severity: "warn" }); }
// 📄 a story the user already has (Word / PDF / text) → read it → 🎞 a storyboard of square frames (st-board.js)
let stBoard = null;
try {
  stBoard = require("./st-board").installStoryBoard({
    ipcMain, dialog, logEvent, broadcast, getWin: () => win,
    root: () => process.env.AUTOINJECTOR_ST_DIR || path.join((() => { try { return outputManager.root(); } catch (_) { return null; } })() || userDataDir(), "studio"),
    makePicture: (req, from) => sdStudio().requestFrom(req, from),
    openPath: (p) => shell.openPath(p),
    // a 🎛️ Studio project from the story: a draft (st:create), or planned by the AIs (st:plan)
    createProject: async (req) => {
      if (!stApp) return { ok: false, error: "NO_STUDIO", message: "The Studio is not available." };
      if (req.plan) return stApp.call("st:plan", { idea: req.idea, title: req.title, who: req.who });
      return stApp.call("st:create", { idea: req.idea, title: req.title });
    },
  });
} catch (e) { logEvent("st-board", { step: "install", outcome: "error", severity: "warn" }); }
// ==== end 🎬 STUDIO ====

// ==== 🩺 HEALTH WATCH (health-watch.js) — warn BEFORE something breaks ====
// Cheap checks a minute after start, then every ~10 minutes (no AI calls, nothing beyond localhost):
// Alfred's brain, free disk, Stable Diffusion, Akọwe's server, AI panes self-repair gave up on, the logs
// folder. Each problem is told once (again after an hour, or when it gets worse) and once when it is fixed:
// in the activity log (kind "health"), the 🎩 Butler section (the "health" event) and Alfred's notices.
// AUTOINJECTOR_HEALTH=0 turns the timer off (health:status still answers).
const healthWatchLib = require("./health-watch");
async function healthProbe(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 2500);
  try { await fetch(url, { method: "GET", signal: ctl.signal }); return true; } catch (_) { return false; } finally { clearTimeout(t); }
}
const healthWatch = healthWatchLib.createHealthWatch({
  alfred: () => {
    if (!alfred.isEnabled()) return { enabled: false };
    const s = alfred.getSettings();
    let endpoint = s.local && s.local.endpoint;
    if (!endpoint) { try { const m = ollamaManager.managedStatus(); if (m && m.running && m.endpoint) endpoint = m.endpoint; } catch (_) {} }
    const c = state.managerConfig || {};
    return { enabled: true, brain: s.brain, endpoint: endpoint || "http://127.0.0.1:11434/v1", model: s.local && s.local.model, hasApi: !!(c.endpoint && c.model) };
  },
  listModels: (base) => ollamaManager.listInstalled(base, 3000),
  ollamaInstalled: async () => { try { const f = await llmSetup.findOllama({ cached: true }); return !!(f && f.ok); } catch (_) { return null; } },
  diskPaths: () => {
    const out = [];
    try { const r = outputManager.root(); if (r) out.push({ id: "content", label: "the \"stuff and thing\" folder", path: r }); } catch (_) {}
    try { const m = outputManager.modelsRoot(); if (m) out.push({ id: "models", label: "the models folder", path: m }); } catch (_) {}
    return out;
  },
  sd: () => {
    const im = imageProvider.status();
    let phase = null; try { phase = sdRunner().status().phase; } catch (_) {}
    return { enabled: !!im.enabled, configured: !!im.configured, base: im.base, runnerPhase: phase };
  },
  sdCanStart: () => sdTargets().some((t) => t.supported),
  sdModels: async () => { try { const m = await sdStudio().modelCheck(); return m && m.connected && m.reachable ? m : null; } catch (_) { return null; } },
  probe: healthProbe,
  akowe: () => { const s = akoweServerPublicStatus(); return { enabled: s.enabled, phase: s.phase, error: s.error, message: s.message, restarts: s.restarts }; },
  panes: () => { const sr = selfRepairStatus(); return SITE_IDS.map((s) => { const x = (sr.sites && sr.sites[s]) || {}; return { site: s, label: x.label || siteLabel(s), active: !!x.active, state: x.state, problem: x.problem }; }); },
  logDirs: () => { try { return [outputManager.logsDir()]; } catch (_) { return []; } },
  contentRoots: () => { try { return contentRootsInfo(false); } catch (_) { return null; } },
  // 🎞 FramePack: only once it is set up (found, chosen, or picked as the engine)
  framepack: () => {
    try {
      const st = videoStudio().getSettings();
      const f = framepack().status();
      const setUp = !!(f.found || st.framepackDir || st.backend === "framepack");
      return { setUp, found: !!f.found, ready: !!(f.found && f.pythonOk && f.models && f.models.ok), dir: f.dir || st.framepackDir || "", pythonOk: !!f.pythonOk, missing: (f.models && f.models.missing) || [], loaded: !!f.loaded, lastError: f.lastError || null };
    } catch (_) { return null; }
  },
  log: (kind, detail) => logEvent(kind, detail),
  notify: ({ type, problem, text }) => {
    broadcast("health", { type, problem, text, problems: healthWatch.problems() });
    if (problem.alfred !== false) {
      try { alfred.notice("health", `health:${type}:${problem.code}`, text, { force: true, action: type === "problem" && problem.fix ? { code: problem.code, label: problem.fix.label } : undefined }); } catch (_) {}
    }
  },
  runFix: async (fix) => {
    if (fix.open) { const err = await shell.openPath(fix.open); return err ? { ok: false, error: "OPEN_FAILED", message: "I couldn't open that folder." } : { ok: true, message: "Opened the folder." }; }
    if (fix.channel) return require("./alfred-main").invokeChannel(fix.channel, ...(fix.args || []));
    return { ok: false, error: "NO_FIX" };
  },
});
// app events that say "look again now": Akọwe's server changing phase, an AI pane self-repair gave up on
broadcastListeners.add((channel, payload) => {
  if (channel === "akowe-server") healthWatch.poke("akowe");
  else if (channel === "self-repair" && payload && payload.event && ["broken", "fixed"].includes(payload.event.kind)) healthWatch.poke("panes");
});
ipcMain.handle("health:status", async (_e, opts) => { try { return opts && opts.fresh ? await healthWatch.runOnce() : healthWatch.status(); } catch (_) { return { ok: false, problems: [], error: "Something went wrong on my side." }; } });
ipcMain.handle("health:fix", async (_e, p) => { try { return await healthWatch.fix(p && typeof p === "object" ? p.code : p); } catch (_) { return { ok: false, error: "Something went wrong on my side." }; } });
// ==== end 🩺 HEALTH WATCH ====

// ==== ✅ EASE OF USE (ease.js / ease-main.js / ease-ui.js) — Setup checklist, Something's wrong?, tours, guide ====
// Read-only getters for what the app already knows, and existing controls (by their IPC channel) for the
// "Fix it" buttons. Nothing new is checked here: pane states (self-repair), Akọwe's server, llm-setup, the setup
// manager, Images / Video, Akọwe's /settings/claude-code, the content folder, free space and the health watch.
const easeApi = require("./ease-main").installEase({
  ipcMain, shell, BaseWindow, WebContentsView, userDataDir, logEvent,
  hasSwitch: (sw) => !!(app.commandLine && typeof app.commandLine.hasSwitch === "function" && app.commandLine.hasSwitch(sw)), // no checklist / tours popping up under Playwright
  guideFiles: [path.join(__dirname, "..", "docs", "USER_GUIDE.md"), path.join(__dirname, "docs", "USER_GUIDE.md")],
  about: aboutInfo, // ❓ Help → ℹ About (the same lines as the native Help → About AutoInjector)
  parts: {
    sites: () => { const sr = selfRepairStatus(); return SITE_IDS.map((s) => { const x = (sr.sites && sr.sites[s]) || {}; return { site: s, label: x.label || siteLabel(s), active: !!x.active, state: x.state, problem: x.problem }; }); },
    akowe: () => akoweServerPublicStatus(),
    llm: () => llmSetup.status(),
    voice: async () => { const d = await setupManager.detect("voice"); const s = voiceProvider.status(); return { installed: d ? d.installed : null, reason: d && d.reason, running: !!s.managed, lastStartError: s.lastStartError || "" }; },
    sd: async () => { const im = imageProvider.status(); const connected = !!(im.enabled && im.base) && await healthProbe(im.base); return { connected, label: im.label, noModels: !!im.noModels, found: sdTargets().filter((t) => t.supported).map((t) => t.displayName || t.label) }; },
    video: () => videoStatusFull(),
    claudeCode: async () => { if (akoweServerPublicStatus().phase !== "running") return null; const r = await akoweApi("GET", "/api/settings/claude-code", undefined, 5000); return r && r.status === 200 && r.json && r.json.status ? { state: r.json.status.state, words: r.json.status.words } : null; },
    content: () => contentRootsInfo(false),
    disk: async () => { const p = outputManager.root(); return { path: p, freeBytes: await healthWatchLib.defaultFreeBytes(p) }; },
    health: async () => (await healthWatch.runOnce()).problems,
    runConditions: () => { const sites = {}; for (const s of SITE_IDS) sites[s] = { label: siteLabel(s), active: !!state.enabled[s], health: (() => { try { return selfRepair.health(s); } catch (_) { return null; } })() }; return runGuardMod.conditionsFrom({ run: runGuardState.run, sites, watching: true }); },
    log: () => logForExtract(),
  },
  actions: {
    akoweStart: () => require("./alfred-main").invokeChannel("akowe-server:retry"),
    akoweOn: () => require("./alfred-main").invokeChannel("akowe-server:set-autostart", { on: true }),
    llmStart: () => require("./alfred-main").invokeChannel("llm:fix", { action: "start" }),
    healthFix: (code) => require("./alfred-main").invokeChannel("health:fix", { code }),
    contentUse: (root) => require("./alfred-main").invokeChannel("content:use-root", { root }),
    paneCheck: (site) => require("./alfred-main").invokeChannel("selfrepair:probe", { sites: site ? [site] : null }),
    paneOn: (site) => require("./alfred-main").invokeChannel("participants:set", { site, enabled: true }),
    openClaudeCode: () => { const base = akoweServerBase(); if (base && akoweShowInTab(base.replace(/\/$/, "") + "/#/settings")) return { ok: true }; broadcast("app-tab-show", { tab: "akowe" }); return { ok: true, message: "Open ⚙️ Settings → 🤖 Claude Code helpers in Akọwe." }; },
    openExternal: async (url) => { await shell.openExternal(url); return { ok: true }; },
    showFile: async (f) => { if (shell && shell.showItemInFolder) shell.showItemInFolder(f); return { ok: true }; },
    openPath: async (p) => { const err = await shell.openPath(p); return err ? { ok: false, message: "I couldn't open that folder." } : { ok: true }; },
  },
  // the support report: log-extract.js, last 24 hours, activity + Relay Trace only (never the conversation), redacted
  buildReport: async (lines) => {
    const r = logExtract.buildExtract({
      scope: "time", preset: "day", include: { conversation: false, activity: true, relay: true },
      transcript: [], log: logForExtract(),
      relayReport: (f) => { const rep = relayTrace.report(f); return { text: relayTraceLib.formatReport(rep, { label: siteLabel }), messages: rep.messages }; },
      siteLabel, buildLine: buildLine(), now: Date.now(), redaction: extractRedaction(),
      appendix: [{ title: "SOMETHING'S WRONG? AND THE SETUP CHECKLIST (support report)", text: lines.join("\n") }].concat((() => { try { const x = mediaSelfTestAppendix(); return x ? [x] : []; } catch (_) { return []; } })()),
    });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
    const file = outputManager.saveBuffer(outputManager.logsDir(), `support-report-${stamp}.txt`, r.text);
    // not opened by itself: on some PCs (and headless test machines) showing a folder can hang the app — the
    // 📂 Show it button does it when the user asks (ease:report-show)
    return { ok: true, file, events: r.counts && r.counts.events, redactions: r.redactions };
  },
});
// ==== end ✅ EASE OF USE ====
// ==== 🩺 STUDIO HEALTH + 🧪 PROVE IT ON MY PC (st-health.js / st-proof.js / st-proof-main.js) ====
// One ✅/⚠️/❌ list from every part's OWN status channel, and the real-PC run kit (a tiny project end to end through
// the same handlers the buttons call; a codes-only report). st:health, st:proof-run, st:proof-report.
try {
  require("./st-proof-main").installProof({
    ipcMain, logEvent, akoweApi,
    invoke: (ch, ...a) => require("./alfred-main").invokeChannel(ch, ...a),
    logsDir: () => outputManager.logsDir(),
    saveText: (dir, name, text) => outputManager.saveBuffer(dir, name, text),
    showFile: async (f) => { if (shell && shell.showItemInFolder) shell.showItemInFolder(f); },
    version: (() => { try { return app.getVersion ? app.getVersion() : ""; } catch (_) { return ""; } })(),
  });
} catch (e) { logEvent("st-proof-error", { error: String((e && e.code) || "LOAD_FAILED") }); }
// ==== end 🩺 STUDIO HEALTH ====

// 🔒 One copy at a time (PR #153): a second copy fought the first over its ports (EADDRINUSE 17891, the log report)
// and over its files. A second launch now brings the first copy's window to the front and quits. The lock is per
// user-data folder, so a separate profile (e.g. the Money Lab copy, tests) still runs side by side.
// AUTOINJECTOR_MULTI=1 switches the lock off.
const _singleLock = process.env.AUTOINJECTOR_MULTI === "1" ? true : (() => { try { return app.requestSingleInstanceLock(); } catch (_) { return true; } })();
if (!_singleLock) {
  try { console.log("AutoInjector is already open: bringing its window to the front."); } catch (_) {}
  app.quit();
} else {
  app.on("second-instance", () => {
    try {
      logEvent("second-copy", { action: "focused the open window" });
      const w = typeof win !== "undefined" && win && !win.isDestroyed() ? win : null; // the main AutoInjector window
      if (w) { if (typeof w.isMinimized === "function" && w.isMinimized()) w.restore(); w.show(); w.focus(); }
    } catch (_) {}
  });
}

app.whenReady().then(() => {
  if (!_singleLock) return; // this second copy only handed over to the first
  setTimeout(() => { try { phoneApp().startup().catch(() => {}); } catch (_) {} }, 0); // 📱 back on if it was on
  // Windows shows a desktop notification only for an app with an id (PR #123: "your book needs you")
  try { if (process.platform === "win32" && typeof app.setAppUserModelId === "function") app.setAppUserModelId("com.autoinjector.desktop"); } catch (_) {}
  loadPersistedState();
  try { alfredAppActions.setFeature("lockers", lockersOn()); logEvent("lockers-switch", { enabled: lockersOn(), saved: state.lockers.enabled, forcedByEnv: lockersSwitch.envOverride(process.env) != null, at: "startup" }); } catch (_) {} // 📁 hidden unless switched on
  selfRepairApplySettings(); // P18.1: the saved check-in interval
  try { const s = dbService.init(userDataDir()); logEvent("db-init", Object.assign({ available: s.available, reason: s.reason }, s.repaired ? { repaired: s.repaired } : {})); }
  catch (e) { logEvent("db-init-error", { error: String(e) }); }
  try {
    const r = outputManager.init(contentBaseFolder()); logEvent("output-init", { root: r });
    try {
      const c = contentChoice || {};
      logEvent("content-root", { step: "chosen", reason: c.reason, others: (c.others || []).length });
      if (!c.off && !contentHome.readRemembered(userDataDir())) contentHome.remember(userDataDir(), contentBaseFolder(), undefined, "auto", { others: c.others || [] }); // from now on every copy finds it (and this launch's scan isn't repeated)
    } catch (_) {}
    // Give the tool registry its output sandbox + the computer-power deps (a
    // process runner, the OS "open" helpers, and where the butler's self-made
    // tools persist), then re-register any tools he made in a past session.
    toolProvider.configure({
      outputRoot: r,
      spawn: require("child_process").spawn,
      openPath: (p) => shell.openPath(p),
      openExternal: (u) => shell.openExternal(u),
      toolsFile: path.join(userDataDir(), "autoinjector-butler-tools.json"),
    });
    try { const lt = toolProvider.loadCreatedTools(); if (lt && lt.loaded) logEvent("tools-loaded", { count: lt.loaded }); } catch (e) { logEvent("tools-load-error", { error: String(e) }); }
    // 🧰 tool servers the user started before (none until one is added) — in the background
    if (process.env.AUTOINJECTOR_MCP_AUTOSTART !== "0" && mcpManager.count()) setTimeout(() => { mcpManager.autoStart().then((r) => { if (r.of) logEvent("mcp", { step: "autostart", started: r.started, of: r.of }); }).catch(() => {}); }, 1000);
    logEvent("models-init", { root: outputManager.modelsRoot() });
    configureSetupManager();
    refreshSetupStatus();
    // Run the app's own Ollama, pointed at the shared models/llm folder, so every
    // model the app downloads lands in "stuff and thing". Best-effort — if Ollama
    // isn't installed or the port is busy, we log and fall back to the user's own.
    startManagedOllama().catch((e) => logEvent("ollama-managed-error", { error: String(e) }));
  } catch (e) { logEvent("output-init-error", { error: String(e) }); }
  try { buildAppMenu(); } catch (e) { logEvent("menu-init-error", { error: String(e) }); }
  createWindow();
  startServiceBridge();
  startManagedInterpreter();
  startManagedVoice();
  // Akọwe bridge: listens only if the user turned it on (persisted; default OFF).
  if (state.akowe.enabled) startAkoweBridge().catch((e) => logEvent("akowe-error", { error: String(e) }));
  // Akọwe's server starts with AutoInjector (setting, ON by default) — in the background, never blocking the window.
  try { initAkoweServer(); } catch (e) { logEvent("akowe-server-error", { error: String(e) }); }
  if (akoweServerEnabled()) setTimeout(() => { akoweServerStart("startup"); }, 0);
  // 🎨 "Start Stable Diffusion with AutoInjector" (default off): in the background, never blocking the window.
  if (state.sdManaged && state.sdManaged.startWithApp && process.env.AUTOINJECTOR_SD_AUTOSTART !== "0") setTimeout(() => { sdStart(state.sdManaged.targetId).catch((e) => logEvent("sd-runner-error", { error: String(e) })); }, 1500);
  // 🩺 the health watch: first look a minute after start, then every ~10 minutes
  if (process.env.AUTOINJECTOR_HEALTH !== "0") healthWatch.start();
  // ▶ "Start Alfred when AutoInjector opens" (🎩 Butler section, default off): no clicks at all.
  try { if (alfred.getSettings().autoStart) setTimeout(() => { llmStartAlfred("app-start").catch((e) => logEvent("alfred-start", { reason: "app-start", ok: false, error: String(e) })); }, 4000); } catch (_) {}
});
// Stop OUR Stable Diffusion process before quitting (one started outside AutoInjector keeps running).
let sdQuitDone = false;
app.on("before-quit", (event) => {
  if (sdQuitDone || !_sdRunner || !_sdRunner.isOwnedAlive()) return;
  event.preventDefault();
  sdQuitDone = true;
  const t = setTimeout(() => app.quit(), 8000); // never hang the quit
  _sdRunner.stop().catch(() => {}).finally(() => { clearTimeout(t); app.quit(); });
});
process.on("exit", () => { try { if (_sdRunner) _sdRunner.killNow(); } catch (_) {} });
// Stop OUR Akọwe server cleanly before quitting (a hand-started one keeps running).
let akoweQuitDone = false;
app.on("before-quit", (event) => {
  if (akoweQuitDone || !akoweServer || !akoweServer.isOwnedAlive()) return;
  event.preventDefault();
  akoweQuitDone = true;
  const t = setTimeout(() => app.quit(), 8000); // never hang the quit
  akoweServer.stop().catch(() => {}).finally(() => { clearTimeout(t); app.quit(); });
});
process.on("exit", () => { try { if (akoweServer) akoweServer.killNow(); } catch (_) {} });
app.on("will-quit", () => { stopAkoweBridge(); });
// PR #123: the PC may sleep again, the tray icon goes, and the last state change is written before the app ends.
app.on("before-quit", () => { runGuardState.appQuitting = true; });
app.on("will-quit", () => { try { wakeLock.release(); } catch (_) {} try { if (runGuardState.tray) runGuardState.tray.destroy(); } catch (_) {} runGuardState.tray = null; flushStateNow(); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => { if (!win) createWindow(); });
app.on("before-quit", () => { try { if (_framepack) _framepack.stop(); } catch (_) {} try { if (terminal) terminal.stop(); } catch (_) {} try { if (lockers) lockers.stopAll(); } catch (_) {} try { serviceBridge.stop(); } catch (_) {} try { interpreterProvider.stopManaged(); } catch (_) {} try { voiceProvider.stopManaged(); } catch (_) {} try { ollamaManager.stopManaged(); } catch (_) {} });
