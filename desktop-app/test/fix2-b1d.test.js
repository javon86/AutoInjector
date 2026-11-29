// test/fix2-b1d.test.js — round-2 fixes, desktop side of batch 1 + batch 3 (agent b1d):
//   1.3  a capture stall that means "the reply cannot be read" hands the Akọwe request back at once
//        (504 error CAPTURE_STALLED) and /v1/health says "repairing" until a check-in proves the AI works;
//   1.4  a repair started by a stall / an Akọwe timeout does not make way for Akọwe's next request
//        (Akọwe hears 503 SITE_NOT_READY state "repairing" meanwhile);
//   1.6  "X needs you" is backed off (30 min, 2 h, 6 h) while other AIs carry the book;
//   3.1  a reply is never handed to Akọwe when the author typed in that pane after Akọwe's prompt (409 SITE_BUSY,
//        user_used_pane).
// Pure Node: the REAL akowe-bridge.js, self-repair.js, capture-stall.js and run-guard.js.
// Run with: node test/fix2-b1d.test.js
"use strict";
const http = require("http");
const bridgeMod = require("../akowe-bridge");
const SR = require("../self-repair");
const captureStall = require("../capture-stall");
const runGuard = require("../run-guard");

let passed = 0, failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log(`  ok   - ${msg}`); }
  else { failed++; console.log(`  FAIL - ${msg}`); }
  return cond;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = "fix2-b1d-token-abcdefghijklmnopqrstuvwxyz";
function request(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? Buffer.from(JSON.stringify(body)) : null;
    const h = { Authorization: `Bearer ${TOKEN}` };
    if (data) { h["Content-Type"] = "application/json"; h["Content-Length"] = data.length; }
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers: h, agent: false }, (res) => {
      const c = []; res.on("data", (x) => c.push(x)); res.on("end", () => { let json = null; try { json = JSON.parse(Buffer.concat(c).toString("utf8")); } catch (_) {} resolve({ status: res.statusCode, json }); });
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}
const hasIdOrUnderscore = (t) => /\b[A-Z]+_[A-Z_]+\b/.test(String(t || "").replace(/\[MSG #\d+\]/g, ""));

// A bridge whose sends succeed at once ([MSG #seq]) and whose replies come only when the test says so.
async function makeBridge(o) {
  let seq = 1;
  const x = Object.assign({ T: 1000000, states: {}, userAt: {}, firm: {}, sendErr: null, sends: [], events: [] }, o || {});
  const bridge = bridgeMod.createBridge({
    port: 0, getToken: () => TOKEN, siteReady: () => true, timeScale: 0.001, now: () => x.T,
    siteState: (s) => x.states[s] || null,
    userActedSince: (s, t) => (x.userAt[s] || 0) >= t,
    repairBusy: (s) => !!x.firm[s],
    sendToSite: async (site, text, meta) => {
      x.sends.push({ site, meta });
      if (x.sendErr) return { ok: false, error: x.sendErr, seq: null };
      const q = String(seq++).padStart(4, "0");
      if (meta && meta.cancelToken) meta.cancelToken.seq = q;
      return { ok: true, seq: q, verified: true };
    },
    onEvent: (e) => x.events.push(e)
  });
  await bridge.start();
  x.bridge = bridge;
  x.port = bridge.status().port;
  x.post = (body) => request(x.port, "POST", "/v1/complete", body);
  x.health = async () => (await request(x.port, "GET", "/v1/health")).json.sites;
  x.waitTyped = async (site) => { for (let i = 0; i < 200 && !bridge.awaitingReply(site); i++) await sleep(5); return bridge.awaitingReply(site); };
  return x;
}

async function testCaptureStalled() {
  console.log("== 1.3 a stall that means 'the reply cannot be read' hands the request back: 504 CAPTURE_STALLED ==");
  const x = await makeBridge();
  try {
    const p = x.post({ site: "chatgpt", prompt: "Write the next part.", request_id: "b1d-1", timeout_ms: 900000 });
    assert(await x.waitTyped("chatgpt"), "the prompt is typed and awaits its answer");
    const h = captureStall.handleStall({ site: "chatgpt", minutes: 3, reason: "no reply found on the page — the reply selector matches nothing (use 🎯 to pick the reply text)" }, { bridge: x.bridge, selfRepair: null });
    const r = await p;
    assert(h.kind === "unreadable" && h.handedBack && h.handedBack.typed === true, "capture-stall.js: kind unreadable, the typed request handed back");
    const b = r.json || {};
    assert(r.status === 504 && b.error === "CAPTURE_STALLED" && b.typed === true && b.seq === "0001" && b.late_expired === true && b.released === true && b.capture_stalled === true && b.reason === "unreadable" && b.state === "repairing" && b.problem === "NO_REPLY_FOUND",
      `504 {error CAPTURE_STALLED, typed, seq, late_expired, released, capture_stalled, reason unreadable, state repairing, problem NO_REPLY_FOUND}`);
    assert(/use another AI/.test(b.message) && !/undefined/.test(b.message), `plain message: "${b.message}"`);
    const ev = x.events.find((e) => e.kind === "outcome" && e.outcome === "CAPTURE_STALLED");
    assert(ev && ev.http_status === 504 && ev.state === "repairing" && x.bridge.status().counters.timeouts === 1, "activity event CAPTURE_STALLED (504), counted with the timeouts");
    const say = bridgeMod.describeEvent(ev, () => "ChatGPT").say;
    assert(/can't read the reply/.test(say) && !hasIdOrUnderscore(say), `panel line in plain words: "${say}"`);

    let s = await x.health();
    assert(s.chatgpt.ready === false && s.chatgpt.state === "repairing" && s.chatgpt.problem === "NO_REPLY_FOUND", "/v1/health: ChatGPT ready false, state repairing, problem NO_REPLY_FOUND");
    assert(s.claude.ready === true && s.claude.state === "unknown", "other AIs are untouched");
    const r2 = await x.post({ site: "chatgpt", prompt: "again", request_id: "b1d-2", timeout_ms: 300000 });
    assert(r2.status === 503 && r2.json.error === "SITE_NOT_READY" && r2.json.state === "repairing" && r2.json.problem === "NO_REPLY_FOUND" && x.sends.length === 1, "the next request is refused at once: 503 SITE_NOT_READY (repairing), nothing typed");

    // a check-in that worked BEFORE the stall does not end the hold; one after it does
    x.states.chatgpt = { state: "ok", last_probe_ok_at: x.T - 1000 };
    s = await x.health();
    assert(s.chatgpt.state === "repairing", "an older check-in does not end the hold");
    x.T += 60000;
    x.states.chatgpt = { state: "ok", last_probe_ok_at: x.T };
    s = await x.health();
    assert(s.chatgpt.ready === true && s.chatgpt.state === "ok" && x.bridge.stallHold("chatgpt") === null, "a check-in after the stall proves it works: ready again, hold gone");

    // a captured reply also proves the reader works
    captureStall.handleStall({ site: "claude", minutes: 3, reason: "the reader only sees the start of the reply (\"[TO: USER]\")" }, { bridge: x.bridge });
    assert((await x.health()).claude.state === "repairing", "'only sees the start' holds the site too (no request waiting: nothing to hand back)");
    x.bridge.onCaptured({ site: "claude", text: "[TO: USER]\nhello\n[FROM: CLAUDE]", answers: [] });
    assert((await x.health()).claude.state === "unknown", "a reply read on that page ends the hold");

    // the hold never lasts for ever
    captureStall.handleStall({ site: "gemini", minutes: 3, reason: "no reply found on the page — the reply selector matches nothing" }, { bridge: x.bridge });
    x.T += bridgeMod.STALL_HOLD_MAX_MS + 1;
    assert((await x.health()).gemini.state === "unknown", "the hold ends by itself after STALL_HOLD_MAX_MS (when no check-in can run)");

    // every stall reason hands the request back (lead: b2d's "stuck writing" stall too); only "never read" does not
    const calls = [];
    const sr = { requestCheck: (site, why) => { calls.push([site, why]); return true; } };
    let p2 = x.post({ site: "gemini", prompt: "Write.", request_id: "b1d-w", timeout_ms: 900000 });
    assert(await x.waitTyped("gemini"), "typed into Gemini");
    const h3 = captureStall.handleStall({ site: "gemini", minutes: 5, reason: "the page still says it is writing (a Stop button is showing), but its reply text has not changed for 5 min — it may be stuck" }, { bridge: x.bridge, selfRepair: sr });
    let rw = await p2;
    assert(h3.kind === "writing" && h3.handedBack && h3.checkQueued && calls[0][1] === "stalled", "a 'stuck writing' stall queues the check-in and hands the request back");
    assert(rw.status === 504 && rw.json.error === "CAPTURE_STALLED" && rw.json.reason === "writing" && rw.json.problem === "STUCK_GENERATING" && /keeps saying it is writing/.test(rw.json.message), `504 CAPTURE_STALLED {reason writing, problem STUCK_GENERATING} ("${rw.json && rw.json.message}")`);
    const evw = x.events.filter((e) => e.outcome === "CAPTURE_STALLED").slice(-1)[0];
    assert(/kept saying it was writing/.test(bridgeMod.describeEvent(evw, () => "Gemini").say), "its panel line says so");
    x.T += 60000; x.states.gemini = { state: "ok", last_probe_ok_at: x.T };
    p2 = x.post({ site: "gemini", prompt: "Write.", request_id: "b1d-w2", timeout_ms: 900000 });
    assert(await x.waitTyped("gemini"), "typed into Gemini again (after a check-in proved it)");
    const h4 = captureStall.handleStall({ site: "gemini", minutes: 3, reason: "a reply is on the page but it has no closing [FROM:] tag, so it isn't accepted" }, { bridge: x.bridge, selfRepair: sr });
    rw = await p2;
    assert(h4.kind === "other" && rw.status === 504 && rw.json.error === "CAPTURE_STALLED" && rw.json.problem === "NO_REPLY_FOUND", "a reply without its closing tag: handed back too (NO_REPLY_FOUND)");
    assert(captureStall.stallKind("a tagged reply is on the page but it matches one already captured") === "duplicate" && captureStall.problemFor("duplicate") === "FALSE_DUPLICATE", "taken for an old reply -> FALSE_DUPLICATE");
    const h5 = captureStall.handleStall({ site: "claude", minutes: 3, reason: "the page hasn't been read yet" }, { bridge: x.bridge, selfRepair: sr });
    assert(h5.kind === "unread" && !h5.handedBack && (await x.health()).claude.state === "unknown", "a stall before the page was ever read hands nothing back and holds nothing");
  } finally { await x.bridge.stop(); }

  console.log("== 1.3 a prompt not typed yet when the stall comes: withdrawn, 503 repairing ==");
  const y = await makeBridge();
  try {
    let release;
    y.bridge.stop();
    const gate = new Promise((r) => { release = r; });
    const b2 = bridgeMod.createBridge({ port: 0, getToken: () => TOKEN, siteReady: () => true, timeScale: 0.001, sendToSite: async (s, t, meta) => { await gate; return meta.cancelToken.cancelled ? { ok: false, error: "CANCELLED" } : { ok: true, seq: "0009" }; } });
    await b2.start();
    const p = request(b2.status().port, "POST", "/v1/complete", { site: "chatgpt", prompt: "queued", request_id: "b1d-q", timeout_ms: 900000 });
    for (let i = 0; i < 100 && !(b2.status().active || {}).chatgpt; i++) await sleep(5);
    const out = b2.captureStalled("chatgpt", { minutes: 3 });
    release();
    const r = await p;
    assert(out && out.typed === false && r.status === 503 && r.json.error === "SITE_NOT_READY" && r.json.typed === false && r.json.state === "repairing", `withdrawn before typing: 503 SITE_NOT_READY {typed false, state repairing} (${r.json && r.json.message})`);
    await b2.stop();
  } catch (e) { assert(false, `withdraw case threw ${e && e.stack}`); }
}

async function testRepairing() {
  console.log("== 1.4 a repair that does not make way: health 'repairing', 503 before and at the send ==");
  const x = await makeBridge();
  try {
    x.firm.chatgpt = true;
    let s = await x.health();
    assert(s.chatgpt.ready === false && s.chatgpt.state === "repairing", "/v1/health: repairing while the firm repair runs");
    let r = await x.post({ site: "chatgpt", prompt: "hi", request_id: "b1d-r1", timeout_ms: 10000 });
    assert(r.status === 503 && r.json.state === "repairing" && x.sends.length === 0, "a request meanwhile: 503 SITE_NOT_READY (repairing), never typed");
    x.firm.chatgpt = false;
    x.states.chatgpt = { state: "broken", problem: "TYPE_FAILED" };
    x.firm.chatgpt = true;
    s = await x.health();
    assert(s.chatgpt.state === "broken", "a broken AI stays 'broken' (not turned into repairing)");
    x.firm.chatgpt = false; x.states.chatgpt = null;
    // the race: the repair starts between the health check and the send -> the host answers SITE_REPAIRING
    x.sendErr = "SITE_REPAIRING";
    r = await x.post({ site: "chatgpt", prompt: "hi", request_id: "b1d-r2", timeout_ms: 10000 });
    assert(r.status === 503 && r.json.error === "SITE_NOT_READY" && r.json.state === "repairing" && /nothing was typed/.test(r.json.message), `the host's SITE_REPAIRING -> 503 repairing ("${r.json && r.json.message}")`);
  } finally { await x.bridge.stop(); }

  console.log("== 1.4 self-repair: a stall / Akọwe-timeout check does not make way for Akọwe ==");
  let T = 0;
  const sends = [];
  let answer = null;
  const sr = SR.createSelfRepair({
    sites: ["chatgpt"], SITES: require("../selectors"), now: () => T, sleep: async (ms) => { T += ms; await sleep(0); },
    runPage: async () => ({ ok: true, codes: [] }), reload: async () => ({ ok: true }), readState: () => ({ text: "", textLen: 0 }),
    sendProbe: async (s, text, token) => { sends.push(text); token.seq = "0100"; await new Promise((r) => { answer = r; }); return { ok: true, verified: true }; },
    saveLearned: () => {}, busyReason: () => null, isActive: () => true, options: { autoChecks: true }
  });
  assert(sr.firmRepair("chatgpt") === false && sr.makeWay("chatgpt", { akowe: true }) === "none", "nothing running: makeWay 'none'");
  sr.requestCheck("chatgpt", "stalled");
  assert(sr.firmRepair("chatgpt") === true && sr.makeWay("chatgpt", { akowe: true }) === "repairing", "a queued 'stalled' check counts already: makeWay(akowe) 'repairing'");
  T += 6 * 60000;
  assert(sr.firmRepair("chatgpt") === false, "a queued firm check older than 5 min no longer holds the AI");
  sr.requestCheck("chatgpt", "akowe-late_expired");
  const run = sr.tick();
  for (let i = 0; i < 50 && !answer; i++) await sleep(2);
  assert(sr.state("chatgpt").running && sr.firmRepair("chatgpt") && sr.makeWay("chatgpt", { akowe: true }) === "repairing", "the running 'akowe-late_expired' check: makeWay(akowe) 'repairing', no yield asked");
  assert(sr.events().some((e) => e.kind === "yield" && e.outcome === "REFUSED"), "logged as a refused yield");
  const other = sr.makeWay("chatgpt");
  assert(other === "wait" || other === "withdrawn", `another caller (no akowe flag) still gets the old make-way (${other})`);
  if (answer) answer();
  await run;
  const sr2 = SR.createSelfRepair({ sites: ["chatgpt"], now: () => T, sleep: async () => {}, runPage: async () => ({}), sendProbe: async () => ({ ok: false }), busyReason: () => "busy", options: { autoChecks: true } });
  sr2.requestCheck("chatgpt", "periodic-ish");
  assert(sr2.firmRepair("chatgpt") === false, "an ordinary check (not a stall / Akọwe timeout) still makes way");
  sr2.requestCheck("chatgpt", "akowe-timeout");
  assert(sr2.firmRepair("chatgpt") === true, "'akowe-timeout' is firm");
}

async function testAuthorUsedPane() {
  console.log("== 3.1 the author typed in the pane after Akọwe's prompt: never handed to Akọwe ==");
  const x = await makeBridge();
  try {
    let p = x.post({ site: "chatgpt", prompt: "Write the next part.", request_id: "b1d-u1", timeout_ms: 900000 });
    assert(await x.waitTyped("chatgpt"), "typed");
    x.T += 60000;
    x.userAt.chatgpt = x.T; // the author types a question by hand
    x.T += 20000;
    const owned = x.bridge.onCaptured({ site: "chatgpt", text: "[TO: USER]\nIcebound works.\n[FROM: CHATGPT]", answers: ["0001"] });
    let r = await p;
    assert(owned === false, "the reply is not owned by the bridge (it stays the author's)");
    assert(r.status === 409 && r.json.error === "SITE_BUSY" && r.json.user_used_pane === true && r.json.typed === true && r.json.seq === "0001" && !r.json.text, `409 SITE_BUSY {user_used_pane, typed, seq} ("${r.json && r.json.message}")`);
    assert(!x.bridge.awaitingReply("chatgpt") && !(x.bridge.status().active || {}).chatgpt, "the site is free again");
    const ev = x.events.find((e) => e.kind === "outcome" && e.outcome === "SITE_BUSY" && e.reason === "user");
    const say = ev ? bridgeMod.describeEvent(ev, () => "ChatGPT").say : "";
    assert(/You typed in ChatGPT's pane/.test(say) && !hasIdOrUnderscore(say), `panel line: "${say}"`);
    // no input from the author: the normal answer is handed over
    p = x.post({ site: "chatgpt", prompt: "Write more.", request_id: "b1d-u2", timeout_ms: 900000 });
    assert(await x.waitTyped("chatgpt"), "typed again");
    x.T += 30000;
    assert(x.bridge.onCaptured({ site: "chatgpt", text: "[TO: USER]\nthe answer\n[FROM: CHATGPT]", answers: ["0002"] }) === true, "without the author's input the reply is owned");
    r = await p;
    assert(r.status === 200 && r.json.text === "the answer", "200 with the answer");
    // the author's input BEFORE the prompt was typed does not count
    x.userAt.chatgpt = x.T - 1;
    p = x.post({ site: "chatgpt", prompt: "And more.", request_id: "b1d-u3", timeout_ms: 900000 });
    assert(await x.waitTyped("chatgpt"), "typed a third time");
    x.T += 30000;
    assert(x.bridge.onCaptured({ site: "chatgpt", text: "[TO: USER]\nthird\n[FROM: CHATGPT]", answers: ["0003"] }) === true && (await p).status === 200, "typing before the prompt went in does not count");
  } finally { await x.bridge.stop(); }
}

function testReminders() {
  console.log("== 1.6 'X needs you' backs off while other AIs carry the book ==");
  const MIN = 60000;
  let t = 0;
  const shows = [];
  const n = runGuard.createNotifier({ now: () => t, show: (c) => shows.push({ at: t, key: c.key, quiet: !!c.quiet, body: c.body }) });
  const sites = (gem, gpt) => ({ claude: { label: "Claude", active: true, health: { state: "broken", problem: "SEND_NOT_CONFIRMED" } }, gemini: { label: "Gemini", active: true, health: { state: gem } }, chatgpt: { label: "ChatGPT", active: true, health: { state: gpt } } });
  const run = { id: "r", state: "writing" };
  let c = runGuard.conditionsFrom({ run, sites: sites("ok", "unknown"), watching: true });
  assert(c.length === 1 && c[0].quiet === true && c[0].key === "pane:claude:broken:SEND_NOT_CONFIRMED" && /Gemini and ChatGPT carry on/.test(c[0].body), `quiet while Gemini and ChatGPT work ("${c[0] && c[0].body}")`);
  for (; t <= 12 * 60 * MIN; t += MIN) n.update(runGuard.conditionsFrom({ run, sites: sites("ok", "ok"), watching: true }));
  const gaps = shows.slice(1).map((s, i) => Math.round((s.at - shows[i].at) / MIN));
  assert(shows.length === 4 && gaps.join(",") === "30,120,360", `said ${shows.length}× in 12 h, gaps ${gaps.join(", ")} min (30 min, 2 h, 6 h)`);
  // Claude becomes the last AI: said at once, then on the normal 30 minutes
  shows.length = 0;
  for (let i = 0; i < 61; i++, t += MIN) n.update(runGuard.conditionsFrom({ run, sites: sites("broken", "needs_user"), watching: true }));
  const cl = shows.filter((s) => s.key.startsWith("pane:claude"));
  assert(cl.length === 3 && cl[0].key.endsWith(":alone") && !cl[0].quiet, `as the last working AI: said at once and every 30 min (${cl.length}× in 1 h, key ${cl[0] && cl[0].key})`);
  c = runGuard.conditionsFrom({ run, sites: { claude: sites().claude }, watching: true });
  assert(c.length === 1 && !c[0].quiet && /Open AutoInjector/.test(c[0].body), "the only AI: the normal reminder");
  assert(runGuard.QUIET_BACKOFF_MS.join(",") === [30 * MIN, 120 * MIN, 360 * MIN].join(","), "QUIET_BACKOFF_MS exported");
}

async function main() {
  await testCaptureStalled();
  await testRepairing();
  await testAuthorUsedPane();
  testReminders();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
setTimeout(() => { console.error("fix2-b1d: still running after 60 s"); process.exit(1); }, 60000).unref();
main().catch((e) => { console.error(e); process.exit(1); });
