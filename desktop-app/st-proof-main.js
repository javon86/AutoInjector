'use strict';
/*
 * st-proof-main.js — the main-process side of 🩺 Studio health and the 🧪 real-PC run kit. main.js installs it in a
 * try/catch (like av-main / yt-main) and hands in:
 *   ipcMain, invoke (alfred-main's invokeChannel: the SAME handlers the buttons call), akoweApi, logEvent,
 *   logsDir() (the app's logs folder), saveText(dir, name, text) -> file, showFile(file), env() -> { version, … }
 *
 * IPC:
 *   st:health        { fresh? }                         -> { ok, rows, counts, verdict, summary, parts, checkedAt }
 *   st:proof-run     { action: 'start'|'stop', upload?, steps? } -> start: { ok, started, run } · stop: { ok, stopping }
 *   st:proof-report  {}                                 -> { ok, running, run, report (codes only), text }
 *                    { save: true }                     -> + { saved: true, file_name }   📤 Save report (logs folder)
 *                    { show: true }                     -> shows the saved report in its folder
 * Answers never carry a file path except the folder-relative file name; logs carry codes and counts only.
 */
const os = require('os');
const { createHealth } = require('./st-health');
const { createProofRun } = require('./st-proof');

const CHANNELS = Object.freeze(['st:health', 'st:proof-run', 'st:proof-report']);

function defaultEnv(version) {
  return { version, platform: process.platform, arch: process.arch, release: os.release(), cpus: (os.cpus() || []).length, ramBytes: os.totalmem() };
}

function installProof(deps = {}) {
  const log = (k, d) => { try { if (deps.logEvent) deps.logEvent(k, d); } catch (_) {} };
  const health = deps.health || createHealth({ invoke: deps.invoke, log, timeoutMs: deps.partMs });
  const proof = deps.proof || createProofRun({ invoke: deps.invoke, akoweApi: deps.akoweApi, health, log, pollMs: deps.pollMs, limits: deps.limits });
  const env = () => { try { return typeof deps.env === 'function' ? deps.env() : defaultEnv(deps.version || ''); } catch (_) { return {}; } };
  let lastSaved = null;

  async function reportOf(a = {}) {
    const st = proof.status();
    const r = proof.report(env());
    if (!r.ok) return Object.assign({ running: st.running, run: st.run, steps: st.steps }, r);
    const out = { ok: true, running: st.running, run: st.run, steps: st.steps, report: r.report, text: r.text };
    if (a.save) {
      if (typeof deps.saveText !== 'function' || typeof deps.logsDir !== 'function') return Object.assign(out, { ok: false, error: 'NOT_AVAILABLE', message: 'Saving is not available in this build.' });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
      const name = `proof-report-${stamp}.txt`;
      const file = await deps.saveText(deps.logsDir(), name, r.text);
      lastSaved = file;
      log('st-proof', { step: 'report-saved', steps: r.report.steps.length });
      return Object.assign(out, { saved: true, file_name: name, message: `Saved as ${name} in the logs folder ("stuff and thing" → logs). Send that file — it has codes only.` });
    }
    return out;
  }

  const ipcMain = deps.ipcMain;
  if (ipcMain) {
    const safe = (fn) => async (_e, a) => {
      try { return await fn(a && typeof a === 'object' ? a : {}); } catch (e) {
        log('st-proof', { step: 'ipc-error', code: String((e && e.code) || 'ERROR').slice(0, 40) });
        return { ok: false, error: 'FAILED', message: 'Something went wrong on my side.' };
      }
    };
    ipcMain.handle('st:health', safe((a) => health.check({ fresh: a.fresh !== false })));
    ipcMain.handle('st:proof-run', safe(async (a) => {
      const action = String(a.action || 'start');
      if (action === 'stop') return proof.stop();
      if (action === 'status') return proof.status();
      if (action !== 'start') return { ok: false, error: 'BAD_ACTION', message: 'action is start, stop or status.' };
      return proof.start({ upload: a.upload === true, steps: Array.isArray(a.steps) ? a.steps : undefined });
    }));
    ipcMain.handle('st:proof-report', safe(async (a) => {
      if (a.show) {
        if (!lastSaved) return { ok: false, error: 'NOT_SAVED', message: 'Press 📤 Save report first.' };
        if (typeof deps.showFile === 'function') await deps.showFile(lastSaved);
        return { ok: true };
      }
      return reportOf(a);
    }));
  }
  return { health, proof, report: reportOf, channels: CHANNELS };
}

module.exports = { installProof, CHANNELS, defaultEnv };
