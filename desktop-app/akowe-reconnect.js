'use strict';
/*
 * akowe-reconnect.js — 🎯 Reconnect an AI from Akọwe's page.
 *
 * Akọwe's ⚡ Make-a-book window (its start window and the run window shown while a book is made) has one
 * "🎯 Reconnect" button per AI (ChatGPT, Claude, Gemini). Pressing it asks AutoInjector to:
 *   1. switch to the 🤖 AutoInjector tab and bring that AI's pane forward,
 *   2. open the pane's 🎯 card, and
 *   3. start "🔢 Do it for me with a number" by itself (self-repair.js startTeach), so the author only types the
 *      number into that AI's chat and presses Send — AutoInjector learns the message box, Send and the replies.
 *
 * How Akọwe asks: the Akọwe tab's WebContentsView has a tiny preload (akowe-view-preload.js) that offers
 * window.autoInjectorHost = { version, sites(), reconnect(site, {force}) }. Those go over two IPC channels
 * (akowe-host:status / akowe-host:reconnect) that main.js answers with this module. Only Akọwe's own page inside
 * AutoInjector may call them (isAkowePage), and only the three known sites can be named — nothing else can be
 * triggered this way.
 *
 * Error handling (plain words for the author, codes for the log — never book text):
 *   - the AI is working on Akọwe's own request → BUSY with canForce: the page offers "set it up anyway" (the
 *     request is let go: one not typed yet is withdrawn and asked again later, a typed one stops waiting) or wait;
 *   - a 🔢 setup is already running for that AI → just bring its 🎯 card forward (already: true);
 *   - the AI isn't switched on, or AutoInjector is checking it right now → the card is still shown, and the
 *     answer says what to do.
 *
 * Electron-free: createAkoweReconnect(deps) — main.js passes the real pieces; the tests pass fakes. Never throws.
 */

const SITES = Object.freeze(['chatgpt', 'claude', 'gemini']);
const LABELS = Object.freeze({ chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini' });
const STATES = new Set(['ok', 'repairing', 'needs_user', 'broken', 'unknown']);
const PROBLEM_RE = /^[A-Z][A-Z0-9_]{1,40}$/;

const safe = (fn, fallback) => { try { const v = fn(); return v === undefined ? fallback : v; } catch (_) { return fallback; } };

function createAkoweReconnect(deps) {
  const d = deps || {};
  const label = (s) => safe(() => (typeof d.label === 'function' ? d.label(s) : null), null) || LABELS[s] || s;
  const log = (outcome, site, extra) => { try { if (typeof d.log === 'function') d.log('akowe-reconnect', Object.assign({ site: site || null, outcome }, extra || {})); } catch (_) {} };
  const allowed = (evt) => !!safe(() => d.isAkowePage(evt), false);

  /** One AI's state for the buttons: the same self-repair state the bridge's /v1/health gives. */
  function siteInfo(site) {
    const h = safe(() => d.health(site), null) || {};
    const state = STATES.has(h.state) ? h.state : 'unknown';
    const problem = typeof h.problem === 'string' && PROBLEM_RE.test(h.problem) ? h.problem : null;
    return {
      site, name: label(site), state, problem,
      enabled: !!safe(() => d.enabled(site), false),
      teaching: !!safe(() => d.teachActive(site), false),
      busy: !!safe(() => d.akoweUsing(site), false),
    };
  }

  function status(evt) {
    if (!allowed(evt)) return { ok: false, error: 'NOT_ALLOWED' };
    const sites = {};
    for (const s of SITES) sites[s] = siteInfo(s);
    return { ok: true, version: 1, sites };
  }

  function show(site, info) {
    try { d.showPane(site, info || {}); return true; } catch (_) { log('SHOW_FAILED', site); return false; }
  }

  async function reconnect(evt, payload) {
    if (!allowed(evt)) { log('NOT_ALLOWED', null); return { ok: false, error: 'NOT_ALLOWED', message: 'Only Akọwe’s page inside AutoInjector can do this.' }; }
    const p = payload && typeof payload === 'object' ? payload : {};
    const site = typeof p.site === 'string' ? p.site : '';
    if (!SITES.includes(site)) { log('BAD_SITE', null); return { ok: false, error: 'BAD_SITE', message: 'AutoInjector can only set up ChatGPT, Claude or Gemini this way.' }; }
    const force = p.force === true;
    const L = label(site);

    // a 🔢 setup already runs for this AI: just bring its 🎯 card forward
    if (safe(() => d.teachActive(site), false)) {
      const shown = show(site, { already: true });
      log('ALREADY', site);
      return { ok: true, site, already: true, shown, message: `The 🔢 setup for ${L} is already open in AutoInjector — type the number shown on ${L}’s 🎯 card into ${L}’s message box and press Send.` };
    }
    // the pane is working on Akọwe's own request: say so, offer "anyway" or wait
    if (!force && safe(() => d.akoweUsing(site), false)) {
      log('BUSY', site);
      return { ok: false, site, error: 'BUSY', canForce: true,
        message: `${L} is working on a request from Akọwe right now. You can wait until it finishes, or set ${L} up anyway — that request is then let go and Akọwe asks again later.` };
    }
    if (!safe(() => d.enabled(site), false)) {
      const shown = show(site, { error: 'INACTIVE' });
      log('INACTIVE', site);
      return { ok: false, site, error: 'INACTIVE', shown,
        message: `${L} isn’t switched on in AutoInjector. AutoInjector shows its pane now: tick ${L}’s Active box, then press 🎯 Reconnect again.` };
    }
    let r;
    try { r = await d.startTeach(site, { force }); } catch (_) { r = { ok: false, error: 'EXCEPTION' }; }
    if (r && r.ok) {
      const number = /^\d{3,8}$/.test(String(r.number || '')) ? String(r.number) : null;
      const shown = show(site, { number, already: !!r.already });
      log(r.already ? 'ALREADY' : 'STARTED', site, { forced: force || undefined });
      return { ok: true, site, number, already: !!r.already, shown,
        message: number
          ? `AutoInjector is showing ${L} now. Type ${number} into ${L}’s message box and press Send — AutoInjector learns the rest by itself.`
          : `AutoInjector is showing ${L} now: follow the 🔢 box on ${L}’s 🎯 card.` };
    }
    const code = r && typeof r.error === 'string' && PROBLEM_RE.test(r.error) ? r.error : 'NOT_STARTED';
    const shown = show(site, { error: code });
    log(code, site);
    return { ok: false, site, error: code, shown,
      message: code === 'CHECKING'
        ? `AutoInjector is checking ${L} right now. Its 🎯 card is open — press 🔢 Do it for me with a number there in a moment, or press 🎯 Reconnect here again.`
        : `AutoInjector couldn’t start the 🔢 setup for ${L} by itself. Its 🎯 card is open in AutoInjector — press 🔢 Do it for me with a number there.` };
  }

  return { status, reconnect, SITES };
}

module.exports = { createAkoweReconnect, SITES, LABELS };
