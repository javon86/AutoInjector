// pane-health.js — one honest status per AI pane (TR-07), built only from what
// the program can prove: did the last send land, and did a reply come back?
//
// Levels (shown as the light in each AI column's header):
//   idle     grey   nothing sent yet this run
//   ok       green  the last message was delivered and its reply was captured
//   waiting  amber  delivered, reply not back yet (still inside stallMs)
//   warn     amber  delivered but NOT proven (box cleared, message never seen)
//   stalled  red    delivered, but no reply captured for stallMs — with the
//                   reason read off the page (TR-03 diagnostics)
//   error    red    the last send failed
//
// Pure: main.js feeds it events and a clock; it never touches Electron.

const DEFAULT_STALL_MS = 3 * 60 * 1000;
// RD-6-b (fix 2.4): a page that keeps saying "writing" (its Stop button stuck) while the reply text has not changed
// for this long gets no more grace: it is a stall then (5 min instead of 12). A long reply that is still being written
// keeps changing, so it still gets the full 4x grace; 5 min leaves room for a model that "thinks" before it writes.
const DEFAULT_WRITING_QUIET_MS = 5 * 60 * 1000;

function createPaneHealth({ sites, now = () => Date.now(), stallMs = DEFAULT_STALL_MS, writingQuietMs } = {}) {
  const quietMs = Number(writingQuietMs) > 0 ? Number(writingQuietMs) : Math.max(stallMs, Math.min(DEFAULT_WRITING_QUIET_MS, stallMs * 2));
  const s = {};
  for (const site of sites || []) s[site] = { sentAt: 0, verified: null, sendError: null, capturedAt: 0, read: null, stallLogged: false, probe: null, textKey: null, textChangedAt: 0 };

  function onSendResult(site, res) {
    const p = s[site]; if (!p) return;
    if (res && res.ok) {
      p.sentAt = now(); p.sendError = null; p.verified = res.verified === true ? true : res.verified === false ? false : null; p.stallLogged = false;
    } else {
      p.sendError = (res && res.error) || "unknown";
    }
  }
  function onCapture(site) { const p = s[site]; if (p) { p.capturedAt = now(); p.stallLogged = false; } }
  // P18.5: the reply to the message just sent was captured BEFORE its send result
  // came in (the AI answered while the send was still being confirmed).
  function onAnsweredEarly(site) { const p = s[site]; if (p) { p.capturedAt = Math.max(now(), p.sentAt + 1); p.stallLogged = false; } }
  // What the read script saw on the last poll: { textLen, generating, hasEndTag, tail }
  // The text's length and tail are remembered (in memory only) to tell a reply still being written from a page stuck
  // on "writing" whose text has stopped changing (RD-6-b).
  function onRead(site, info) {
    const p = s[site]; if (!p) return;
    p.read = info || null; p.readAt = now();
    const key = info ? `${Number(info.textLen) || 0}:${String(info.tail || "")}` : null;
    if (key !== p.textKey) { p.textKey = key; p.textChangedAt = p.readAt; }
  }
  // TR-08: result of the read-only page check (automation.buildProbeScript).
  function onProbe(site, probe) { const p = s[site]; if (p) { p.probe = probe || null; p.probeAt = now(); } }
  // Is the AI's message box on the page, by the NEWEST evidence (the last read
  // or the last page check)? true / false, or null when nothing says yet.
  // signedOut: the page check also saw a log-in / sign-up prompt.
  function messageBox(site) {
    const p = s[site]; if (!p) return { found: null, signedOut: false };
    const pr = p.probe && p.probe.ok && p.probe.input ? p.probe : null;
    const rd = p.read && typeof p.read.inputFound === "boolean" ? p.read : null;
    const useRead = rd && (!pr || (p.readAt || 0) >= (p.probeAt || 0));
    const found = useRead ? rd.inputFound : pr ? !!pr.input.found : null;
    return { found, signedOut: found === false && !!(pr && !pr.input.found && pr.signedOutHint) };
  }

  function stallReason(p) {
    const r = p.read;
    if (!r) return "the page hasn't been read yet";
    if (r.generating && p.stuckWriting) return `the page still says it is writing (a Stop button is showing), but ${r.textLen ? "its reply text has not changed" : "no reply text has appeared"} for ${Math.max(1, Math.round(p.stuckWriting / 60000))} min — it may be stuck`;
    if (!r.textLen) return "no reply found on the page — the reply selector matches nothing (use 🎯 to pick the reply text)";
    if (r.generating) return "the page still says it is generating (a Stop button is showing)";
    if (!r.hasEndTag && r.textLen <= 40 && /^\s*\[\s*TO\b/i.test(String(r.tail || ""))) return `the reader only sees the start of the reply ("${String(r.tail || "").trim().slice(0, 40)}") — the page may have split it; use 🎯 to pick the reply text`;
    if (!r.hasEndTag) return "a reply is on the page but it has no closing [FROM:] tag, so it isn't accepted";
    if (r.textLen <= 40) return `the reply selector reads only the last line of the reply ("${String(r.tail || "").trim().slice(0, 40)}") — use 🎯 → Clear Overrides on this pane`;
    return "a tagged reply is on the page but it matches one already captured";
  }

  function evaluate(site) {
    const p = s[site]; if (!p) return null;
    if (p.sendError) return { level: "error", text: `Last send failed: ${p.sendError}` };
    if (!p.sentAt) {
      const pr = p.probe;
      if (pr && pr.ok && !pr.input.found) return { level: "error", text: pr.signedOutHint ? "Signed out? Its message box isn't on the page — open the pane and sign in" : "Can't find its message box on the page — open the pane (and use 🎯 to pick the box if the site changed)" };
      if (p.capturedAt) return { level: "ok", text: "Reply captured" };
      if (pr && pr.ok) return { level: "idle", text: `Page check OK: message box found${pr.send.found ? ", Send button found" : " (Send button not found yet — it may appear once you type)"}. Nothing sent yet.` };
      return { level: "idle", text: "Nothing sent yet" };
    }
    if (p.capturedAt > p.sentAt) return { level: "ok", text: "Working: last message delivered and its reply captured" };
    const age = now() - p.sentAt;
    // A long reply still being written is not a stall (until it runs 4x as long) — unless its text has stopped changing
    // (RD-6-b: a Stop button stuck for 40 min was "still writing" for 12 min).
    p.stuckWriting = 0;
    if (age >= stallMs && p.read && p.read.generating && age < stallMs * 4) {
      const quiet = now() - (Math.max(p.textChangedAt || 0, p.sentAt) || now());
      if (quiet < quietMs) return { level: "waiting", text: `Still writing its reply (${Math.round(age / 60000)} min)` };
      p.stuckWriting = quiet;
    }
    if (age >= stallMs) {
      const reason = stallReason(p);
      return { level: "stalled", text: `No reply for ${Math.round(age / 60000)} min: ${reason}`, reason, stalledMs: age };
    }
    if (p.verified === false) return { level: "warn", text: "Sent, but not proven: the box cleared and the message never showed in the chat" };
    return { level: "waiting", text: "Delivered, waiting for the reply" };
  }

  // Returns the sites whose stall should be logged now (once per stall).
  function newStalls() {
    const out = [];
    for (const site of Object.keys(s)) {
      const e = evaluate(site);
      if (e && e.level === "stalled" && !s[site].stallLogged) {
        s[site].stallLogged = true;
        out.push({ site, reason: e.reason, minutes: Math.round(e.stalledMs / 60000), read: s[site].read });
      }
    }
    return out;
  }

  function snapshot() { const o = {}; for (const site of Object.keys(s)) o[site] = evaluate(site); return o; }
  return { onSendResult, onCapture, onAnsweredEarly, onRead, onProbe, messageBox, evaluate, newStalls, snapshot };
}

module.exports = { createPaneHealth, DEFAULT_STALL_MS, DEFAULT_WRITING_QUIET_MS };
