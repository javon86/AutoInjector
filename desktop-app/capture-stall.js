'use strict';
/*
 * capture-stall.js — what AutoInjector does when pane health reports a stalled pane (FIX2 1.3, RD-1).
 *
 * Pane health (pane-health.js) says once per stall why no reply was captured (3 min after the send; a page that
 * still says it is writing only once its text has stopped changing or after 4× that). Whatever the reason —
 * the reply cannot be read ("the reply selector matches nothing", "the reader only sees the start"), the page
 * seems stuck writing, a reply without its closing tag, one taken for an old one — waiting on is useless: the
 * Akọwe request would run into its timeout and the late window (~20 + 10 min in the real run) while the repair
 * that could fix it is not allowed to run. So, for every stall:
 *   1. a check-in (and its repairs) is queued as before — reason "stalled", which does not make way for Akọwe
 *      (self-repair.js firmRepair, FIX2 1.4);
 *   2. the bridge hands the waiting Akọwe request back at once (akowe-bridge.js captureStalled: 504 error
 *      CAPTURE_STALLED, or 503 "repairing" for a prompt not typed yet), so Akọwe uses another AI;
 *   3. the bridge shows the site as "repairing" (ready: false) in /v1/health until a check-in proves it works.
 * The problem code given to Akọwe follows the reason: STUCK_GENERATING (still "writing"), FALSE_DUPLICATE (taken
 * for an old reply), NO_REPLY_FOUND (everything else). A stall before the page was ever read hands nothing back.
 *
 * Pure: main.js (healthTick) and the stress rig pass the bridge, the self-repair engine and a logger.
 */

const UNREADABLE = [
  /reply selector matches nothing/i,
  /reader only sees the start of the reply/i
];

/** 'unreadable' (the reply cannot be read off the page), 'writing' (the page keeps saying it is writing),
 *  'duplicate' (taken for a reply already captured), 'unread' (the page was never read: no evidence), else 'other'. */
function stallKind(reason) {
  const r = String(reason || '');
  if (UNREADABLE.some((re) => re.test(r))) return 'unreadable';
  if (/says it is (?:writing|generating)/i.test(r)) return 'writing';
  if (/matches one already captured/i.test(r)) return 'duplicate';
  if (/hasn't been read yet/i.test(r)) return 'unread';
  return 'other';
}
const PROBLEM = { writing: 'STUCK_GENERATING', duplicate: 'FALSE_DUPLICATE' };
/** The problem code Akọwe is told for a stall of this kind. */
function problemFor(kind) { return PROBLEM[kind] || 'NO_REPLY_FOUND'; }

/**
 * Handle one new stall from paneHealth.newStalls(): { site, reason, minutes, read }.
 *   deps: { bridge?, selfRepair?, log?(kind, detail) }
 * -> { kind, checkQueued, handedBack: null | { request_id, typed, phase } }
 * Never throws (a stall is reported from a timer).
 */
function handleStall(st, deps) {
  const d = deps || {};
  const out = { kind: 'other', checkQueued: false, handedBack: null };
  if (!st || typeof st.site !== 'string') return out;
  out.kind = stallKind(st.reason);
  try { out.checkQueued = !!(d.selfRepair && d.selfRepair.requestCheck(st.site, 'stalled')); } catch (_) {}
  if (out.kind === 'unread' || !d.bridge || typeof d.bridge.captureStalled !== 'function') return out;
  try {
    const r = d.bridge.captureStalled(st.site, { problem: problemFor(out.kind), minutes: st.minutes, kind: out.kind });
    if (r) out.handedBack = { request_id: r.request_id, typed: !!r.typed, phase: r.phase };
  } catch (_) {}
  if (typeof d.log === 'function') {
    // codes and numbers only (never reply text)
    try { d.log('capture-stall-handback', { site: st.site, kind: out.kind, check: out.checkQueued, handedBack: out.handedBack ? (out.handedBack.typed ? 'typed' : 'withdrawn') : 'none', minutes: st.minutes }); } catch (_) {}
  }
  return out;
}

module.exports = { stallKind, problemFor, handleStall, UNREADABLE };
