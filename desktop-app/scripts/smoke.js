#!/usr/bin/env node
'use strict';
/*
 * scripts/smoke.js — `npm run test:smoke`: ONE fast check per part of AutoInjector (well under 3 minutes), so a change
 * that breaks a part is seen at once, without the full suite. Every check is an existing fast test of that part (fakes
 * only — never a real AI site, Google or paid API). docs/MAINTENANCE.md lists the same parts with their full tests.
 *
 * Runs 3 checks at a time; each has its own time limit; the whole run stops at 3 minutes. A check whose file is not in
 * this copy (a part still on another branch) or whose tool is missing (Python for Akọwe) is shown as ⏭ skipped.
 * Exit code 1 when any check fails or the time budget is used up.
 *   node scripts/smoke.js [--list] [--only=part,part]
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..');
const ROOT = path.join(APP, '..');
const BUDGET_MS = 180000;
const CHECK_MS = 60000;
const PARALLEL = 3;

// part → the one fast check (node test files are relative to desktop-app/test)
const CHECKS = [
  { part: 'app', label: '🧩 The whole app loads (real main.js, mock Electron)', node: ['ease-main'] },
  { part: 'ai-panes', label: '🤖 AI panes (health lights, relay rules)', node: ['pane-health', 'relay-policy'] },
  { part: 'ai-lanes', label: '🔀 AI lanes (web / API key / local)', node: ['ai-lanes'], optional: true },
  { part: 'keys', label: '🔑 Sealed keys + the API client', node: ['secret-store', 'openai-client'] },
  { part: 'alfred', label: '🎩 Alfred (quick answers)', node: ['alfred-quick'] },
  { part: 'akowe-link', label: '📖 Akọwe bridge + its server runner', node: ['akowe-bridge', 'akowe-server'] },
  { part: 'akowe', label: '📖 Akọwe itself (Python: JSON repair, kernel)', py: ['tests/test_json_repair.py', 'tests/test_kernel.py'] },
  { part: 'images', label: '🎨 Images (SD back-ends, errors)', node: ['sd-backends', 'sd-errors'] },
  { part: 'video', label: '🎬 Video (engine, trailer)', node: ['video-provider', 'video-trailer'] },
  { part: 'voice', label: '🔊 Voices', node: ['voice-provider', 'voice-read'] },
  { part: 'youtube', label: '📺 YouTube (store, pipeline)', node: ['yt-store', 'yt-pipeline'] },
  { part: 'avatars', label: '🧑‍🎨 Avatars (store, plan)', node: ['av-store', 'av-plan'] },
  { part: 'phone', label: '📱 Phone (PC side)', node: ['phone-pc'] },
  { part: 'studio', label: '🎛️ Studio (projects, runner)', node: ['st-store', 'st-flow'], optional: true },
  { part: 'health', label: '🩺 Studio health + 🧪 proof kit + health watch', node: ['st-health', 'st-proof', 'health-watch'] },
  { part: 'files', label: '📂 Content folder + build file list', node: ['output-manager', 'build-files'] },
];

function pythonCmd() {
  for (const c of [process.env.PYTHON, 'python3', 'python'].filter(Boolean)) {
    try { const r = spawnSync(c, ['-m', 'pytest', '--version'], { encoding: 'utf8', timeout: 15000 }); if (r.status === 0) return c; } catch (_) {}
  }
  return null;
}

function commandsOf(c, py) {
  if (c.node) {
    const files = c.node.map((n) => path.join(APP, 'test', `${n}.test.js`));
    const missing = files.filter((f) => !fs.existsSync(f));
    if (missing.length === files.length || (missing.length && !c.optional)) return { skip: c.optional ? 'not in this copy yet' : null, missing: missing.map((f) => path.basename(f)) };
    return { cmds: files.filter((f) => fs.existsSync(f)).map((f) => ({ cmd: process.execPath, args: [f], cwd: APP })) };
  }
  if (c.py) {
    if (!py) return { skip: 'Python with pytest not found' };
    const base = path.join(ROOT, 'akowe');
    if (!fs.existsSync(base)) return { skip: 'akowe/ not in this copy' };
    const tmp = path.join(require('os').tmpdir(), `smoke-akowe-${process.pid}`);
    return { cmds: [{ cmd: py, args: ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', `--basetemp=${tmp}`, ...c.py], cwd: base }] };
  }
  return { skip: 'nothing to run' };
}

function runOne(x, ms) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let out = '';
    const ch = spawn(x.cmd, x.args, { cwd: x.cwd, env: Object.assign({}, process.env, { AUTOINJECTOR_SMOKE: '1' }), stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (b) => { out = (out + b.toString()).slice(-4000); };
    ch.stdout.on('data', keep); ch.stderr.on('data', keep);
    const timer = setTimeout(() => { try { ch.kill('SIGKILL'); } catch (_) {} }, ms);
    ch.on('close', (code, signal) => { clearTimeout(timer); resolve({ ok: code === 0, code, timedOut: signal === 'SIGKILL', ms: Date.now() - t0, out }); });
    ch.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, code: -1, ms: Date.now() - t0, out: String(e.message || e) }); });
  });
}
const counts = (out) => { const m = /(\d+) passed(?:, (\d+) failed)?/.exec(out); return m ? `${m[1]} passed${m[2] ? `, ${m[2]} failed` : ''}` : ''; };

async function main() {
  const argv = process.argv.slice(2);
  const only = (argv.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
  const list = only.length ? CHECKS.filter((c) => only.includes(c.part)) : CHECKS;
  if (argv.includes('--list')) { for (const c of CHECKS) console.log(`${c.part.padEnd(11)} ${c.label}  ← ${(c.node || c.py).join(', ')}`); return 0; }
  const started = Date.now();
  const py = list.some((c) => c.py) ? pythonCmd() : null;
  const results = [];
  const queue = list.slice();
  async function worker() {
    while (queue.length) {
      const c = queue.shift();
      const plan = commandsOf(c, py);
      if (plan.skip) { results.push({ c, state: 'skip', why: plan.skip, ms: 0 }); continue; }
      if (!plan.cmds) { results.push({ c, state: 'fail', why: `missing ${plan.missing.join(', ')}`, ms: 0 }); continue; }
      let ok = true; let ms = 0; const notes = [];
      for (const x of plan.cmds) {
        const left = BUDGET_MS - (Date.now() - started);
        if (left <= 0) { ok = false; notes.push('no time left'); break; }
        const r = await runOne(x, Math.min(CHECK_MS, left));
        ms += r.ms;
        const n = counts(r.out); if (n) notes.push(n);
        if (!r.ok) { ok = false; notes.push(r.timedOut ? 'TIMED OUT' : `exit ${r.code}`); if (process.env.SMOKE_VERBOSE !== '0') notes.push(`\n${r.out.split('\n').filter((l) => /FAIL|Error|assert/i.test(l)).slice(0, 8).join('\n')}`); break; }
      }
      results.push({ c, state: ok ? 'ok' : 'fail', why: notes.join(' · '), ms });
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  const total = Date.now() - started;
  results.sort((a, b) => CHECKS.indexOf(a.c) - CHECKS.indexOf(b.c));
  console.log('\nAutoInjector smoke test — one fast check per part\n');
  for (const r of results) console.log(`${r.state === 'ok' ? '✅' : r.state === 'skip' ? '⏭ ' : '❌'} ${r.c.label.padEnd(52)} ${String(Math.round(r.ms / 100) / 10).padStart(5)} s  ${r.why || ''}`);
  const bad = results.filter((r) => r.state === 'fail');
  const over = total > BUDGET_MS;
  console.log(`\n${results.filter((r) => r.state === 'ok').length} ok, ${bad.length} failed, ${results.filter((r) => r.state === 'skip').length} skipped — ${Math.round(total / 1000)} s (budget ${BUDGET_MS / 1000} s)`);
  return bad.length || over ? 1 : 0;
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
