// test/fix2-b2d.test.js — round-2 fixes, batch 2 (ChatGPT's reply reader; docs/stress/FIX_PLAN_ROUND2.md):
//   2.1 (RD-2) a reader that reads replies only through the reader's own "part of the reply" fix is WORKING — it is
//       retired only when the built-in reader alone reads the reply (automation.js builtinReads); the page search
//       prefers the whole turn over one of its blocks, and does not learn again a reader set aside a short while ago
//   2.2 (RD-4-c) an unread reply holds the due fresh chat ("busy") only as long as it holds a check-in
//   2.3 (RD-4-b) "New chat" counts as an empty chat only with a positive sign (stamps / user rows gone, new address)
//   2.4 (RD-6-b) a page stuck on "writing" whose text stopped changing is a stall after 5 min, not 12
// Parts 1-4 are pure (fake DOM); part 5 drives the REAL main.js under mock Electron.
// Run with: node test/fix2-b2d.test.js
"use strict";
const path = require("path");
const http = require("http");

let passed = 0, failed = 0;
function assert(cond, msg) { if (cond) { passed++; console.log(`  ok   - ${msg}`); } else { failed++; console.log(`  FAIL - ${msg}`); } return cond; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { parseHTML, runScript, append } = require("./fake-dom");
const SR = require("../self-repair");
const { buildReadScript } = require("../automation");
const freshChatMod = require("../fresh-chat");
const { createPaneHealth } = require("../pane-health");

const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");
// ChatGPT's page as in RD-2: a turn per message; a long reply split into one block per paragraph
function splitPage() {
  const doc = parseHTML(`<main><nav><div>[MSG #0001] question 1</div></nav><div id="thread"></div><form><div id="prompt-textarea" contenteditable="true" class="ProseMirror"></div><button data-testid="send-button" aria-label="Send prompt">Send</button></form></main>`, { url: "https://chatgpt.com/c/abc" });
  const th = doc.getElementById("thread");
  const user = (t) => append(doc, th, `<section class="turn"><div class="user-text">${esc(t)}</div></section>`);
  const split = (n) => append(doc, th, `<section class="turn"><div class="prose-block">[TO: USER]\nAnswer ${n}, part one.</div><div class="prose-block">Answer ${n}, part two.</div><div class="prose-block">Answer ${n}, part three.\n[FROM: CHATGPT]</div></section>`);
  const one = (w) => append(doc, th, `<section class="turn"><div class="prose-block">[TO: USER]\n${w}\n[FROM: CHATGPT]</div></section>`);
  return { doc, user, split, one };
}

async function pure() {
  console.log("\n== 2.1 the read script says whether the built-in reader alone reads the reply ==");
  {
    const p = splitPage();
    p.user("[MSG #0001]\nquestion 1"); p.split(1);
    const r = await runScript(buildReadScript("chatgpt", { assistant: "div.prose-block", assistantStrict: true }), p.doc);
    assert(r.ok && /Answer 1, part one[\s\S]*part three/.test(r.text) && r.fragmentFixed === "climb" && r.builtinReads === false, `a one-block reader climbs to the whole reply; the built-in selectors read nothing here (fragmentFixed=${r.fragmentFixed}, builtinReads=${r.builtinReads})`);
    const w = await runScript(buildReadScript("chatgpt", { assistant: "section.turn:has(div.prose-block)", assistantStrict: true }), p.doc);
    assert(w.ok && /part one[\s\S]*part three/.test(w.text) && !w.fragmentFixed && w.overrideHit === true && w.builtinReads === null, "the whole-turn reader reads the reply by itself (no fix, overrideHit)");
    const d = parseHTML(`<main><div id="t"><div data-message-author-role="user"><div class="whitespace-pre-wrap">[MSG #0001] hi</div></div><div data-message-author-role="assistant"><div class="markdown"><p>[TO: USER]</p><p>The answer.</p><p class="tail-line">[FROM: CHATGPT]</p></div></div></div><div id="prompt-textarea" contenteditable="true"></div></main>`, { url: "https://chatgpt.com/c/x" });
    const b = await runScript(buildReadScript("chatgpt", { assistant: "p.tail-line", assistantStrict: true }), d);
    assert(b.ok && b.fragmentFixed && b.builtinReads === true && /The answer/.test(b.text), `a saved reader that reads only the last line where the built-in reader reads the whole reply: builtinReads (fragmentFixed=${b.fragmentFixed}, builtinReads=${b.builtinReads})`);
  }

  console.log("\n== 2.1 the page search: the whole turn, not one block; a reader set aside is not learned again ==");
  {
    const p = splitPage();
    p.user("[MSG #0001]\nquestion 1"); p.split(1); p.user("[MSG #0002]\nquestion 2"); p.split(2);
    p.user("[MSG #0003]\nReply with only this word: amber"); p.one("amber");
    const r = await runScript(SR.buildLearnReplyScript("amber", SR.PROBE_PHRASE, "chatgpt"), p.doc);
    assert(r.ok && /^section\.turn:has\(/.test(r.selector) && !r.split && !r.again, `learns "${r.selector}" (the turn holding the blocks) from a one-block check-in answer`);
    const all = p.doc.querySelectorAll(r.selector);
    assert(all.length === 3 && all.every((e) => !/question/.test(e.textContent)), "it matches the AI's turns only (3), never the user's");
    // a plain page: each step avoids the last one learned; when only avoided ones fit, one comes back marked "again"
    const d = parseHTML(`<main><div id="t"><div class="me">[MSG #0001] hi</div><div class="reply-x">[TO: USER]\nolder\n[FROM: CHATGPT]</div><div class="me">[MSG #0002] Reply with only this word: amber</div><div class="reply-x">[TO: USER]\namber\n[FROM: CHATGPT]</div></div><div id="prompt-textarea" contenteditable="true"></div></main>`, { url: "https://chatgpt.com/c/y" });
    const avoid = [];
    let last = null, steps = 0;
    for (; steps < 12; steps++) {
      last = await runScript(SR.buildLearnReplyScript("amber", SR.PROBE_PHRASE, "chatgpt", avoid), d);
      if (!last.ok || last.again) break;
      assert(!avoid.includes(last.selector), `step ${steps + 1}: "${last.selector}" is not one set aside (${avoid.length} set aside)`);
      avoid.push(last.selector);
    }
    assert(last && last.ok && last.again === true && avoid.includes(last.selector), `when only set-aside readers fit, one is learned again and marked so ("${last && last.selector}", again=${last && last.again})`);
  }

  console.log("\n== 2.3 the empty-chat check needs a positive sign ==");
  {
    const users = SR.altsFor("chatgpt", "user");
    const old = parseHTML(`<main><nav><a data-testid="create-new-chat-button" href="/">New chat</a><div>[MSG #0001] my chat</div></nav><div id="t"><div class="x">[MSG #0001] hi</div><div class="x">[MSG #0002] more</div></div><div id="prompt-textarea" contenteditable="true">[MSG #0099] typed</div></main>`, { url: "https://chatgpt.com/c/old" });
    const click = await runScript(freshChatMod.buildNewChatScript("chatgpt"), old);
    assert(click.ok && click.clicked && click.markers === 2, `the New chat script counts the stamps before its click: ${click.markers} (not the sidebar's, not the message box's)`);
    const chk = await runScript(freshChatMod.buildFreshCheckScript(["div.nothing-matches"], ["#prompt-textarea"], users), old);
    assert(chk.ok && chk.replies === 0 && chk.input && chk.markers === 2, "the old chat: 0 replies (the reader matches nothing) but its stamps are still there");
    assert(!freshChatMod.freshCheckPassed({ ok: true, url: "https://chatgpt.com/c/old", markers: 2 }, chk), "…so it is NOT taken for an empty chat (RD-4-b)");
    const empty = parseHTML(`<main><nav><div>[MSG #0001] my chat</div></nav><div id="t"></div><div id="prompt-textarea" contenteditable="true"></div></main>`, { url: "https://chatgpt.com/c/old" });
    const e = await runScript(freshChatMod.buildFreshCheckScript(["div.nothing-matches"], ["#prompt-textarea"], users), empty);
    assert(freshChatMod.freshCheckPassed({ ok: true, url: "https://chatgpt.com/c/old", markers: 2 }, e) && e.markers === 0 && e.users === 0, "a really empty chat passes (no stamps, no user rows) even at the same address");
    assert(freshChatMod.freshCheckPassed({ ok: true, url: "https://chatgpt.com/c/old", markers: 5 }, { ok: true, replies: 0, input: true, url: "https://chatgpt.com/", markers: 1, users: 0 }), "a new address with fewer stamps passes");
    assert(!freshChatMod.freshCheckPassed({ ok: true, url: "https://chatgpt.com/c/old", markers: 2 }, { ok: true, replies: 0, input: true, url: "https://chatgpt.com/c/old", markers: 0, users: 3 }), "user rows still there: not empty");
    assert(!freshChatMod.freshCheckPassed(null, { ok: true, replies: 1, input: true, markers: 0, users: 0 }) && !freshChatMod.freshCheckPassed(null, { ok: true, replies: 0, input: false, markers: 0, users: 0 }), "replies on the page, or no message box: not empty (as before)");
    assert(!freshChatMod.freshCheckPassed(null, { ok: true, replies: 0, input: true }), "a check that says nothing about stamps is no positive sign");
  }

  console.log("\n== 2.4 pane health: a page stuck on \"writing\" whose text stopped changing ==");
  {
    const T0 = 1e6; let t = T0; const now = () => t; // (a send at 0 would read as "nothing sent yet")
    const MIN = 60000;
    const ph = createPaneHealth({ sites: ["chatgpt", "claude"], now });
    ph.onSendResult("chatgpt", { ok: true, verified: true });
    ph.onSendResult("claude", { ok: true, verified: true });
    let stuckAt = null, n = 0;
    for (; t <= T0 + 13 * MIN; t += 15000) {
      ph.onRead("chatgpt", { textLen: 0, generating: true, hasEndTag: false, tail: "" });
      n++; ph.onRead("claude", { textLen: 100 + n * 20, generating: true, hasEndTag: false, tail: `…part ${n}` }); // still writing
      for (const st of ph.newStalls()) if (st.site === "chatgpt" && stuckAt == null) stuckAt = { t: t - T0, reason: st.reason };
      if (t === T0 + 6 * MIN) assert(ph.evaluate("claude").level === "waiting" && /Still writing/.test(ph.evaluate("claude").text), "a reply whose text keeps changing is still \"writing\" at 6 min");
    }
    assert(stuckAt && stuckAt.t >= 5 * MIN && stuckAt.t < 6 * MIN, `the stuck page is a stall at ${stuckAt ? (stuckAt.t / MIN).toFixed(2) : "never"} min (was 12)`);
    assert(stuckAt && /still says it is writing/.test(stuckAt.reason) && /no reply text has appeared for 5 min/.test(stuckAt.reason), `reason in plain words: "${stuckAt && stuckAt.reason}"`);
    assert(ph.evaluate("claude").level === "stalled", "the changing one still becomes a stall at 4x the stall time (12 min), as before");
    const ph2 = createPaneHealth({ sites: ["x"], now, stallMs: 2000, writingQuietMs: 4000 });
    t = T0; ph2.onSendResult("x", { ok: true });
    t = T0 + 2000; ph2.onRead("x", { textLen: 50, generating: true, tail: "abc" });
    t = T0 + 3500; ph2.onRead("x", { textLen: 50, generating: true, tail: "abc" });
    assert(ph2.evaluate("x").level === "waiting", "writingQuietMs is honoured (quiet 1.5 s < 4 s: still writing)");
    t = T0 + 6100; ph2.onRead("x", { textLen: 50, generating: true, tail: "abc" });
    assert(ph2.evaluate("x").level === "stalled" && /its reply text has not changed for/.test(ph2.evaluate("x").reason), "…and a stall once the text stood still for 4 s");
  }
}

// ---- part 5: the REAL main.js (mock Electron) ------------------------------------------------------------------------
async function realMain() {
  Object.assign(process.env, {
    AUTOINJECTOR_POLL_MS: "50", AUTOINJECTOR_SAVE_DEBOUNCE_MS: "30", AUTOINJECTOR_RETRY_BACKOFF_MS: "50",
    AUTOINJECTOR_BRIDGE: "0", AUTOINJECTOR_CHECKIN: "0", AUTOINJECTOR_CHECKIN_OWED_MS: "700",
    AUTOINJECTOR_AKOWE_PORT: String(20000 + Math.floor(Math.random() * 20000)),
    AUTOINJECTOR_FRESH_CHAT_REQUESTS: "0", AUTOINJECTOR_FRESH_CHAT_CHARS: "0", AUTOINJECTOR_FRESH_CHAT_SETTLE_MS: "20",
    AUTOINJECTOR_FRESH_CHAT_USER_QUIET_MS: "50", AUTOINJECTOR_RELOAD_WAIT_MS: "300"
  });
  process.env.AUTOINJECTOR_AKOWE_APP_URL = `http://127.0.0.1:${Number(process.env.AUTOINJECTOR_AKOWE_PORT) + 1}/api/ping`;
  const Module = require("module");
  const mockElectronPath = path.join(__dirname, "mock-electron.js");
  const originalLoad = Module._load;
  Module._load = function (request) { if (request === "electron") return require(mockElectronPath); return originalLoad.apply(this, arguments); };
  const mockElectron = require(mockElectronPath);
  mockElectron.shell = { openExternal: async () => {}, openPath: async () => "" };
  const waitUntil = async (fn, timeout = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < timeout) { const r = await fn(); if (r) return r; await sleep(25); } return null; };
  const call = (ch, p) => mockElectron.__ipcHandlers[ch]({}, p);
  const reg = (s) => mockElectron.__registry[s];
  const PORT = Number(process.env.AUTOINJECTOR_AKOWE_PORT);
  const request = (method, urlPath, token, body) => new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = {}; if (token) headers.Authorization = `Bearer ${token}`;
    if (data) { headers["Content-Type"] = "application/json"; headers["Content-Length"] = data.length; }
    const req = http.request({ host: "127.0.0.1", port: PORT, method, path: urlPath, headers, agent: false }, (res) => {
      const ch = []; res.on("data", (c) => ch.push(c));
      res.on("end", () => { let json = null; try { json = JSON.parse(Buffer.concat(ch).toString("utf8")); } catch (_) {} resolve({ status: res.statusCode, json }); });
    });
    req.on("error", reject); if (data) req.write(data); req.end();
  });
  const logs = [];
  require(path.join(__dirname, "..", "main.js"));
  await waitUntil(() => reg("claude") && reg("gemini") && reg("controls-ui"));
  reg("controls-ui").webContents.on("ipc-send", (ch, payload) => { if (ch === "log") logs.push(payload); });
  const st = await call("akowe:set-enabled", { enabled: true });
  assert(st.listening, "bridge on");
  const token = (await call("akowe:reveal-token")).token;
  await waitUntil(async () => { const x = await call("akowe:status"); return x.sites && x.sites.claude && x.sites.claude.ready; });
  const wc = reg("claude").webContents;
  let page = { markers: 0, users: 0 }; // what the fake page shows after New chat
  const calls = [];
  wc.freshChatPage = (script) => {
    if (/new-chat/.test(script)) { calls.push("click"); return { ok: true, clicked: 'button[aria-label="New chat"]', markers: 4 }; }
    calls.push("check"); return { ok: true, replies: 0, input: true, url: wc.getURL(), markers: page.markers, users: page.users };
  };
  const ask = async (id, book, answer) => {
    const before = wc.sentLog.length;
    const p = request("POST", "/v1/complete", token, { site: "claude", prompt: `Prompt ${id}.`, request_id: id, timeout_ms: 20000, book_id: book });
    await waitUntil(() => wc.sentLog.length > before);
    await sleep(80);
    wc.currentText = `[TO: USER]\n${answer}\n[FROM: CLAUDE]`;
    return p;
  };
  const fresh = () => logs.filter((e) => e.kind === "akowe-fresh-chat");
  const reloads = () => logs.filter((e) => e.kind === "reload" && e.detail && e.detail.site === "claude" && e.detail.by === "fresh-chat");

  console.log("\n== 2.3 (real main.js) New chat clicked, but the old chat's stamps are still there -> the new-chat address ==");
  page = { markers: 4, users: 0 };
  let r = await ask("b2d-1", "proj-one", "one");
  let fe = fresh().pop();
  assert(r.status === 200 && fe && fe.detail.how === "address" && reloads().length === 1, `"0 replies + a message box" is no longer enough: how=${fe && fe.detail.how}, fresh-chat reloads ${reloads().length}`);
  page = { markers: 0, users: 0 };
  r = await ask("b2d-2", "proj-two", "two");
  fe = fresh().pop();
  assert(r.status === 200 && fe && fe.detail.how === "button" && reloads().length === 1, `an empty chat (stamps and user rows gone): how=${fe && fe.detail.how}`);

  console.log("\n== 2.2 (real main.js) an unread reply holds the fresh chat only as long as it holds a check-in ==");
  // a message that is never answered leaves the pane "waiting"
  let sent0 = wc.sentLog.length;
  await call("send:compose", { text: "a question nobody answers", targets: ["claude"] });
  await waitUntil(() => wc.sentLog.length > sent0, 2000);
  const nFresh = fresh().length;
  const pA = request("POST", "/v1/complete", token, { site: "claude", prompt: "Prompt b2d-3.", request_id: "b2d-3", timeout_ms: 20000, book_id: "proj-three" });
  const held = await waitUntil(() => logs.find((e) => e.kind === "akowe-fresh-chat-held" && e.detail.held === "busy"), 3000);
  assert(held && fresh().length === nFresh, `a reply owed a moment ago still holds it (held "${held && held.detail.held}")`);
  await sleep(100); wc.currentText = "[TO: USER]\nthree\n[FROM: CLAUDE]";
  await pA;
  await call("send:compose", { text: "another question nobody answers", targets: ["claude"] });
  await sleep(1000); // > CHECKIN_OWED_MS (700 ms here; 10 min in the app)
  r = await ask("b2d-4", "proj-four", "four");
  fe = fresh().pop();
  assert(r.status === 200 && fresh().length === nFresh + 1 && fe.detail.reason === "new-book", `an unread reply older than the check-in limit no longer holds it: fresh chat opened (${fe && fe.detail.reason}, how=${fe && fe.detail.how})`);
}

(async () => {
  await pure();
  await realMain();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
setTimeout(() => { console.error("fix2-b2d: still running after 90 s"); process.exit(1); }, 90000).unref();
