'use strict';
/*
 * ai-lanes-main.js — the 🔀 AI lanes in the main process: the lanes:* IPC channels, the sealed API keys, the
 * settings file, the desktop ask paths' wrapper and the 🌅 daily site-change check. The lane logic itself is in
 * ai-lanes.js (pure Node); main.js only hands over its pieces:
 *
 *   installLanes({
 *     ipcMain, userDataDir() -> dir, secretStore (secret-store.js), logEvent(kind, detail), broadcast(ch, payload),
 *     askPane(site, text, opts)      the pane path (main.js alfredAskPane)
 *     paneProblem(site)              -> {code, say}|null (TURNED_OFF / AKOWE_USING / BUSY / the page's own problem)
 *     paneState(site)                -> self-repair health {state, problem, since, last_probe_ok_at}
 *     localAsk(prompt, {signal}), localReady(), localStatus()?   Alfred's local model (Ollama; status → {ready, code, say})
 *     probe(sites|null)              -> {started, skipped}   (self-repair check-ins)
 *     notice(kind, key, text, opts)  Alfred's notices
 *     fetch?                         (tests)
 *   }) -> { lanes, askPane, paneProblem, laneFirst, laneAsk, officialOnly, daily, handlers }
 *
 * Keys: sealed with secret-store.js (the OS keychain) into autoinjector-lanes-keys.json; a key is never logged,
 * broadcast, returned or given to Alfred. If this PC can't seal (no keychain), no key is saved at all.
 */
const fs = require('fs');
const path = require('path');
const lanesLib = require('./ai-lanes');

const KEY_RE = /^[A-Za-z0-9._\-:+/=]{16,400}$/;

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } }
function writeJson(file, obj) {
  const tmp = `${file}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

/** The sealed key box: who -> sealed base64 (never plaintext on disk). */
function sealedKeys(secretStore, file) {
  const load = () => { const j = readJson(file); return j && typeof j === 'object' ? j : {}; };
  return {
    available: () => { try { return !!secretStore.available(); } catch (_) { return false; } },
    has: (who) => !!load()[who],
    get: (who) => { const v = load()[who]; if (!v) return ''; try { return secretStore.open(v) || ''; } catch (_) { return ''; } },
    set: (who, plain) => {
      const sealed = secretStore.seal(plain);
      if (!sealed) return false;
      const j = load(); j[who] = sealed; writeJson(file, j);
      return true;
    },
    clear: (who) => { const j = load(); if (!(who in j)) return false; delete j[who]; writeJson(file, j); return true; },
  };
}

function installLanes(h) {
  const log = (k, x) => { try { h.logEvent(k, x); } catch (_) {} };
  const dir = () => { try { return h.userDataDir(); } catch (_) { return process.cwd(); } };
  const settingsFile = () => path.join(dir(), 'autoinjector-lanes.json');
  const keys = sealedKeys(h.secretStore, path.join(dir(), 'autoinjector-lanes-keys.json'));
  const L = lanesLib.LABEL;

  function notify(n) {
    try { h.broadcast('lanes', { type: n.type, who: n.who, from: n.from, to: n.to, code: n.code, text: n.text }); } catch (_) {}
    try { if (typeof h.notice === 'function') h.notice('lanes', `lanes:${n.type}:${n.who}:${n.code || n.to || ''}`, `🔀 ${n.text}`, { force: n.type === 'warning' }); } catch (_) {}
  }

  const lanes = lanesLib.createLanes({
    secrets: keys,
    fetch: h.fetch || (typeof fetch === 'function' ? fetch : null),
    panes: {
      ask: (site, prompt, o) => h.askPane(site, prompt, o),
      problem: (site) => (typeof h.paneProblem === 'function' ? h.paneProblem(site) : null),
      state: (site) => (typeof h.paneState === 'function' ? h.paneState(site) : null),
    },
    local: typeof h.localAsk === 'function' ? Object.assign({ ask: (p, o) => h.localAsk(p, o || {}), ready: () => (typeof h.localReady === 'function' ? h.localReady() : true) },
      typeof h.localStatus === 'function' ? { status: () => h.localStatus() } : {}) : null,
    settings: { load: () => readJson(settingsFile()), save: (obj) => writeJson(settingsFile(), obj) },
    log, notify,
  });

  const daily = lanesLib.createDailyCheck({
    lanes, log, notify,
    probe: () => (typeof h.probe === 'function' ? h.probe(null) : { started: [], skipped: {} }),
    readStates: () => Object.fromEntries(lanesLib.SITES.map((s) => [s, (typeof h.paneState === 'function' && h.paneState(s)) || null])),
    settleMs: Number(process.env.AUTOINJECTOR_LANES_SETTLE_MS) || undefined,
    noTimers: process.env.AUTOINJECTOR_LANES_DAILY === '0',
  });

  // ---- IPC --------------------------------------------------------------------------------------------------
  const safe = (fn) => async (e, p) => {
    try { return await fn(p && typeof p === 'object' ? p : {}, e || {}); }
    catch (_) { log('lanes', { step: 'ipc', outcome: 'error', severity: 'warn' }); return { ok: false, error: 'ERROR', message: 'Something went wrong with the AI lanes on my side.' }; }
  };
  const handlers = {};
  handlers['lanes:get'] = safe(() => lanes.get());
  handlers['lanes:status'] = safe(() => lanes.status());
  handlers['lanes:set'] = safe((p, e) => {
    const out = {};
    // 🔑 keys: from the user's own window only — never from Alfred (or any AI) and never echoed back
    if (p.key !== undefined || p.clearKey !== undefined) {
      if (e && e.alfred) return { ok: false, error: 'NOT_FOR_ALFRED', message: 'API keys can only be added by you in ⚙ AI lanes.' };
      if (p.key !== undefined) {
        const who = p.key && p.key.who; const value = p.key && typeof p.key.value === 'string' ? p.key.value.trim() : '';
        if (!lanesLib.SITES.includes(who)) return { ok: false, error: 'BAD_ARGS', message: 'Which AI is the key for?' };
        if (!KEY_RE.test(value)) return { ok: false, error: 'BAD_KEY', message: "That doesn't look like an API key (paste the whole key, no spaces)." };
        if (!keys.available()) return { ok: false, error: 'NO_SECURE_STORAGE', message: "This PC can't lock the key away safely (no system keychain), so it wasn't saved." };
        if (!keys.set(who, value)) return { ok: false, error: 'SEAL_FAILED', message: "The key couldn't be locked away, so it wasn't saved." };
        log('lanes', { step: 'key', who, outcome: 'saved' });
        out.keySaved = who;
      }
      if (p.clearKey !== undefined) {
        if (!lanesLib.SITES.includes(p.clearKey)) return { ok: false, error: 'BAD_ARGS', message: 'Which AI\'s key should go?' };
        keys.clear(p.clearKey);
        log('lanes', { step: 'key', who: p.clearKey, outcome: 'removed' });
        out.keyRemoved = p.clearKey;
      }
    }
    const patch = Object.assign({}, p); delete patch.key; delete patch.clearKey;
    const r = lanes.set(patch);
    if (r.ok) try { h.broadcast('lanes', { type: 'settings' }); } catch (_) {}
    return Object.assign(r, out);
  });
  handlers['lanes:test'] = safe(async (p) => {
    if (p.daily === true) return daily.runNow({ reason: 'you-asked' });
    if (p.lane === 'web') {
      if (!lanesLib.SITES.includes(p.who)) return { ok: false, error: 'BAD_ARGS', message: 'Pick ChatGPT, Claude or Gemini.' };
      if (lanes.officialOnly()) return { ok: false, error: 'OFFICIAL_ONLY', message: '"Official only" is on, so the web panes are not used or tested.' };
      const r = typeof h.probe === 'function' ? h.probe([p.who]) : null;
      const started = !!(r && Array.isArray(r.started) && r.started.includes(p.who));
      return { ok: started, started, skipped: r && r.skipped ? r.skipped[p.who] : undefined, message: started ? `Checking ${L[p.who]}'s page now (a tiny check-in message) — its 🎯 card shows the result.` : `${L[p.who]}'s page can't be checked right now${r && r.skipped && r.skipped[p.who] ? ` (${r.skipped[p.who]})` : ''}.` };
    }
    return lanes.test({ who: p.who, lane: p.lane });
  });
  const ipcMain = h.ipcMain; // (literal channel names: test/alfred-coverage.test.js scans for them)
  ipcMain.handle('lanes:get', handlers['lanes:get']);
  ipcMain.handle('lanes:set', handlers['lanes:set']);
  ipcMain.handle('lanes:test', handlers['lanes:test']);
  ipcMain.handle('lanes:status', handlers['lanes:status']);
  daily.start();

  // ---- the desktop ask paths ----------------------------------------------------------------------------------
  /** The drop-in for askPane(site, text, opts) used by Alfred's ask_ai, 📺 YouTube and 🧑‍🎨 Avatars. */
  async function askPane(site, text, o) {
    const opts = o || {};
    const r = await lanes.ask({ who: site, prompt: String(text), attach: opts.attach || null, timeoutMs: opts.timeoutMs, signal: opts.signal, paneOpts: opts });
    if (!r.ok && r.error === 'BAD_WHO') return { ok: false, error: 'BAD_SITE' };
    return r;
  }
  /** yt / av "is this AI available?": a broken pane another lane covers is no problem. */
  const paneProblem = (site, p) => lanes.coverProblem(site, p);
  /** Akọwe bridge: the answer from an API / local lane, or a refusal the bridge turns into its own 503. */
  async function laneAsk(site, prompt, o) {
    const opts = o || {};
    const steps = await lanes.plan(site);
    if (!steps.some((x) => x.lane !== 'web' && x.ready)) {
      return { ok: false, error: 'NO_LANE', say: lanes.officialOnly() ? `"Official only" is on and ${L[site]} has no API key or local model lane` : `${L[site]} has no other lane set up` };
    }
    // never the pane from here: the bridge types into panes itself (one request, one place)
    return lanes.ask({ who: site, prompt, timeoutMs: opts.timeoutMs, signal: opts.signal, skipWeb: true });
  }
  return { lanes, keys, daily, handlers, askPane, paneProblem, laneAsk, laneFirst: (s) => lanes.laneFirst(s), officialOnly: () => lanes.officialOnly() };
}

module.exports = { installLanes, sealedKeys, KEY_RE };
