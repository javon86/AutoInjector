'use strict';
/*
 * sd-runner.js — AutoInjector starts and looks after Stable Diffusion itself,
 * the same way akowe-server.js runs Akọwe: a managed child process started
 * hidden, a health wait, restart with backoff after a crash, a clean stop on
 * quit, a log file without secrets, and never blocking the app's start.
 *
 * What it can start (targets()):
 *   • Stability Matrix packages — read from <library>/settings.json
 *     "InstalledPackages" (or found in <library>/Packages): Forge, reForge, A1111,
 *     SD.Next, ComfyUI. Launched like Stability Matrix does it: the package's own
 *     venv Python running its launch command (launch.py / main.py) with the launch
 *     options saved in Stability Matrix, plus --api (ComfyUI needs none) and
 *     --port. Their shared model folders (Data/Models) keep working because the
 *     package folder already links to them.
 *   • The ComfyUI portable that sd-installer.js installed:
 *     python_embeded\python.exe -s ComfyUI\main.py --windows-standalone-build --port N
 *
 *   const r = createSdRunner({ logFile, logger, onChange });
 *   r.start(target) → Promise<status>   (reuses an SD app already answering on the port)
 *   r.stop()        → Promise<status>   (only stops what WE started)
 *   r.status()      → { phase, target, port, base, kind, owned, pid, error, message, restarts }
 *   r.start(target, { cpu:true }) — ComfyUI on the processor (slow, works on any PC)
 *   r.installFinished(ok) — main.js calls it when sd-installer finishes; a Start pressed
 *                    during the install (phase 'waiting') then starts by itself
 *   r.start(target, { ckptDir }) — Forge / A1111 with --ckpt-dir <folder> (the user's models, when it had none)
 *   r.start(target, { modelDirs }) — Forge / A1111 / SD.Next with the "stuff and thing" model folders that have
 *                    files (--ckpt-dir(s), --lora-dir(s), --vae-dir(s), --embeddings-dir, … — see MODEL_ARGS)
 * Phases: idle · waiting (for the install) · starting · running · restarting · failed · stopped.
 * Errors: NO_TARGET | NO_PYTHON | INSTALLING | INSTALL_NOT_FINISHED | SPAWN_FAILED | HEALTH_TIMEOUT | CRASHED | UNSUPPORTED.
 *
 * Pressing Start while it is starting returns the same start (no second start sequence).
 * A crash keeps the last ~40 lines the app printed (in memory); the crash event and
 * status carry a short redacted `tail`, and sd-errors.explainExit() turns the exit code
 * (0xC0000005 access violation, 0xC0000409, 0xC0000135 missing DLL, 1 = Python error …)
 * into a plain message + fix + actions. After the 2nd identical access violation of a
 * ComfyUI it restarts ONCE with --disable-cuda-malloc; if that crashes too it stops and
 * offers "Start on the processor" / "Use the other ComfyUI build" (never run by itself).
 * The overall cap stays maxRestarts + 1 starts.
 * Start options the app does not accept (Python argparse, exit code 2 — sd-launch-guard.js): the "error:" line is
 * read, that option is left out and it starts again at once (each rejected option once); what an install rejected is
 * remembered (launchMemoryFile) so the next start leaves it out from the beginning. ComfyUI's own option list
 * (comfy/cli_args.py) is read first, so an option it doesn't list is never passed. The same rejection again, or one
 * of an option it can't do without (--port), stops with ARGS_REJECTED, a plain message naming the option and what
 * to do; later starts with the same options and the same install don't spawn again. The same deterministic crash
 * (a Python error, a missing module, the wrong build …) twice in a row stops the restarts too.
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const child_process = require('child_process');
const sdBackends = require('./sd-backends');
const sdLibrary = require('./sd-library');
const sdInstaller = require('./sd-installer');
const sdErrors = require('./sd-errors');
const logExtract = require('./log-extract');
const guard = require('./sd-launch-guard');

const DEFAULTS = { healthTimeoutMs: 15 * 60 * 1000, healthPollMs: 1500, maxRestarts: 3, backoffMs: [3000, 10000, 30000], stableMs: 120000, stopGraceMs: 6000, logMaxBytes: 2 * 1024 * 1024, exitDrainMs: 400, argRetryMs: 300, maxArgRetries: 4 };
// Crashes that come back the same on every start (restarting can't help): the 2nd identical one stops the restarts.
const DETERMINISTIC = new Set(['PYTHON_ERROR', 'MISSING_MODULE', 'WRONG_BUILD', 'DRIVER_OLD', 'DLL_NOT_FOUND', 'DLL_INIT_FAILED', 'ILLEGAL_INSTRUCTION', 'ARGS_REJECTED']);

// ------------------------------------------------------------ helpers
function redact(line) {
  return String(line)
    .replace(/(token|api[_-]?key|apikey|password|secret)=([^&\s"']+)/gi, '$1=***')
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/g, 'Bearer ***')
    .replace(/\bhf_[A-Za-z0-9]{10,}\b/g, 'hf_***')
    .replace(/(--(?:api-auth|gradio-auth|civitai-api-key|hf-token)[=\s]+)\S+/gi, '$1***');
}
function kindOfPackage(name, dir) {
  const s = `${name || ''} ${path.basename(dir || '')}`.toLowerCase();
  if (/comfy/.test(s)) return 'comfy';
  if (/reforge/.test(s)) return 'reforge';
  if (/forge/.test(s)) return 'forge';
  if (/automatic|sd\.?next|vlad/.test(s)) return 'sdnext';
  if (/fooocus/.test(s)) return 'fooocus';
  if (/invoke/.test(s)) return 'invoke';
  if (/stable-diffusion-webui|automatic1111|a1111/.test(s)) return 'a1111';
  if (dir) {
    if (fs.existsSync(path.join(dir, 'comfy')) && fs.existsSync(path.join(dir, 'main.py'))) return 'comfy';
    if (fs.existsSync(path.join(dir, 'modules_forge'))) return 'forge';
    if (fs.existsSync(path.join(dir, 'launch.py')) && fs.existsSync(path.join(dir, 'modules'))) return 'a1111';
  }
  return 'other';
}
const LABEL = { comfy: 'ComfyUI', forge: 'SD WebUI Forge', reforge: 'SD WebUI reForge', a1111: 'Automatic1111', sdnext: 'SD.Next', fooocus: 'Fooocus', invoke: 'InvokeAI', other: 'package' };
const SUPPORTED = new Set(['comfy', 'forge', 'reforge', 'a1111', 'sdnext']);
function venvPythonOf(dir, platform) {
  const win = (platform || process.platform) === 'win32';
  const cands = win ? [path.join(dir, 'venv', 'Scripts', 'python.exe'), path.join(dir, '.venv', 'Scripts', 'python.exe')] : [path.join(dir, 'venv', 'bin', 'python'), path.join(dir, 'venv', 'bin', 'python3'), path.join(dir, '.venv', 'bin', 'python')];
  return cands.find((p) => fs.existsSync(p)) || null;
}
// Stability Matrix LaunchArgs → argv (skipping the ones AutoInjector sets itself).
function smArgs(list) {
  const out = [];
  for (const o of Array.isArray(list) ? list : []) {
    if (!o || !o.Name) continue;
    // A choice is saved as one Bool option whose name holds the flag AND its value ("--preview-method auto"):
    // all its words are passed (only the first would leave the flag without its value — argparse exit 2).
    const words = String(o.Name).trim().split(/\s+/);
    const name = words[0];
    if (!/^-/.test(name)) continue; // a display title, not an option
    if (/^--(port|api|listen|nowebui)$/.test(name)) continue;
    const v = o.OptionValue;
    if (v === true || v === 'True' || v === 'true') out.push(...words);
    else if (v !== false && v != null && v !== '' && v !== 'False' && v !== 'false' && typeof v !== 'object') out.push(...words, String(v));
  }
  return out;
}

// Every Stability Matrix package on this PC.
function findSmPackages(opts = {}) {
  const libs = (opts.findStabilityMatrix || sdLibrary.findStabilityMatrix)({ env: opts.env, home: opts.home, drives: opts.drives });
  const out = [];
  const seen = new Set();
  for (const lib of libs) {
    let settings = null;
    try { settings = JSON.parse(fs.readFileSync(path.join(lib.library, 'settings.json'), 'utf8').replace(/^﻿/, '')); } catch {}
    const listed = settings && Array.isArray(settings.InstalledPackages) ? settings.InstalledPackages : [];
    const add = (dir, meta) => {
      const key = path.resolve(dir).toLowerCase();
      if (seen.has(key) || !fs.existsSync(dir)) return;
      seen.add(key);
      const kind = kindOfPackage(meta.PackageName, dir);
      const launchCommand = meta.LaunchCommand || (kind === 'comfy' ? 'main.py' : kind === 'fooocus' ? 'entry_with_update.py' : 'launch.py');
      out.push({
        id: `sm:${meta.Id || path.basename(dir)}`, source: 'Stability Matrix', kind, label: LABEL[kind], displayName: meta.DisplayName || path.basename(dir),
        packageName: meta.PackageName || '', dir, library: lib.library, models: lib.models, python: venvPythonOf(dir, opts.platform), launchCommand,
        extraArgs: smArgs(meta.LaunchArgs), supported: SUPPORTED.has(kind),
      });
    };
    for (const p of listed) if (p && p.LibraryPath) add(path.join(lib.library, p.LibraryPath), p);
    const pk = path.join(lib.library, 'Packages');
    try { for (const e of fs.readdirSync(pk, { withFileTypes: true })) if (e.isDirectory()) add(path.join(pk, e.name), {}); } catch {}
  }
  return out;
}

// Everything the runner could start: SM packages + our own ComfyUI portable.
function targets(opts = {}) {
  const list = findSmPackages(opts);
  const portable = sdInstaller.findPortable(opts.portableHome || sdInstaller.defaultHome(opts.platform, opts.env));
  if (portable) list.push({ id: 'portable:comfyui', source: 'AutoInjector', kind: 'comfy', label: 'ComfyUI', displayName: `ComfyUI (installed by AutoInjector${portable.build && sdInstaller.BUILDS[portable.build] ? `, ${sdInstaller.BUILDS[portable.build].label} build` : ''})`, dir: portable.root, models: portable.models, python: portable.python, launchCommand: path.join('ComfyUI', 'main.py'), extraArgs: [], supported: true, portable: true, build: portable.build || null });
  // Supported first; ComfyUI/Forge before the rest.
  const rank = { forge: 0, reforge: 1, comfy: 2, a1111: 3, sdnext: 4 };
  return list.sort((a, b) => (b.supported - a.supported) || ((rank[a.kind] ?? 9) - (rank[b.kind] ?? 9)));
}

// ------------------------------------------------------------ model folders on the command line
// "stuff and thing"/models/<kind> → the WebUI's own option. The FIRST name the package understands is used.
// Checked against the real argument lists (2026): A1111 (modules/cmd_args.py + extensions-builtin/*/preload.py):
//   --ckpt-dir --vae-dir --embeddings-dir --lora-dir --lyco-dir-backcompat --esrgan-models-path
//   --codeformer-models-path --gfpgan-models-path (+ --controlnet-dir from the sd-webui-controlnet extension);
// Forge: the same + --text-encoder-dir --controlnet-dir; Forge Neo (sd-webui-forge-classic, neo): --ckpt-dirs
//   --lora-dirs --vae-dirs --text-encoder-dirs (each may be given more than once) --embeddings-dir
//   --esrgan-models-path --codeformer-models-path --gfpgan-models-path; SD.Next: --lora-dir --vae-dir
//   --embeddings-dir (it has NO checkpoint-folder option — only its Settings page).
// A1111 / Forge / SD.Next refuse to start on an option they don't know, so nothing is guessed: the package's own
// source is read (acceptedArgs) and only those options are passed; the user's own options always win.
const MODEL_ARGS = [
  { key: 'image', args: ['--ckpt-dirs', '--ckpt-dir'] },
  { key: 'diffusion_models', args: ['--ckpt-dirs'] }, // only where it can be ADDED next to the checkpoints (Forge Neo)
  { key: 'loras', args: ['--lora-dirs', '--lora-dir'] },
  { key: 'lycoris', args: ['--lyco-dir', '--lyco-dir-backcompat'], unlessKey: 'loras' }, // lycoris/ is inside loras/ (searched with it)
  { key: 'vae', args: ['--vae-dirs', '--vae-dir'] },
  { key: 'embeddings', args: ['--embeddings-dir'] },
  { key: 'controlnet', args: ['--controlnet-dirs', '--controlnet-dir'] },
  { key: 'text_encoders', args: ['--text-encoder-dirs', '--text-encoder-dir'] },
  { key: 'upscale', args: ['--esrgan-models-path'] },
  { key: 'faces', args: ['--codeformer-models-path'], has: /codeformer/i },
  { key: 'faces', args: ['--gfpgan-models-path'], has: /gfpgan/i },
];
// When the package's source can't be read: only options these packages have had for years
// (Forge Neo accepts these too — argparse takes "--ckpt-dir" as short for its "--ckpt-dirs").
const FALLBACK_ARGS = {
  a1111: ['--ckpt-dir', '--lora-dir', '--vae-dir', '--embeddings-dir'],
  forge: ['--ckpt-dir', '--lora-dir', '--vae-dir', '--embeddings-dir'],
  reforge: ['--ckpt-dir', '--lora-dir', '--vae-dir', '--embeddings-dir'],
  sdnext: ['--lora-dir', '--vae-dir', '--embeddings-dir'],
};
const ARG_RE = /add_argument\(\s*["'](--[A-Za-z0-9][A-Za-z0-9_-]*)["']/g;
function _argsIn(file, set) { let txt = ''; try { txt = fs.readFileSync(file, 'utf8'); } catch { return false; } for (const m of txt.matchAll(ARG_RE)) set.add(m[1]); return true; }
/**
 * The command-line options a WebUI package (A1111 / Forge / Forge Neo / SD.Next) understands, read from its own
 * files: modules/cmd_args.py and the preload.py of its built-in extensions and of the
 * enabled user extensions (config.json "disabled_extensions" / "disable_all_extensions" are respected).
 * → Set of "--names", or null when there is no modules/cmd_args.py to read.
 */
function acceptedArgs(dir) {
  if (!dir) return null;
  const set = new Set();
  if (!_argsIn(path.join(dir, 'modules', 'cmd_args.py'), set)) return null;
  // (modules_forge/shared.py is NOT read: in Forge Neo it adds --controlnet-dir(s) to a pre-parser only, so the
  //  strict main parser would refuse them. Forge has --controlnet-dir in cmd_args.py itself.)
  let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')) || {}; } catch {}
  const disabled = new Set(Array.isArray(cfg.disabled_extensions) ? cfg.disabled_extensions : []);
  const all = cfg.disable_all_extensions;
  for (const [sub, builtin] of [['extensions-builtin', true], ['extensions', false]]) {
    if (all === 'all' || (!builtin && all === 'extra')) continue;
    let ents = []; try { ents = fs.readdirSync(path.join(dir, sub), { withFileTypes: true }); } catch {}
    for (const e of ents) if (e.isDirectory() && !disabled.has(e.name)) _argsIn(path.join(dir, sub, e.name, 'preload.py'), set);
  }
  return set;
}
/**
 * The model-folder options for one WebUI start. dirs: { image, loras, lycoris, vae, … } (only folders with files).
 * accepted: Set from acceptedArgs (null → FALLBACK_ARGS for the kind). user: the user's own args (they win: a
 * kind the user already set — under either name — is left alone). → ['--ckpt-dir', '<path>', …]
 */
function modelDirArgs(kind, dirs, accepted, user, opts = {}) {
  if (!dirs || kind === 'comfy') return [];
  const ok = accepted || new Set(FALLBACK_ARGS[kind] || []);
  const mine = new Set((user || []).map((a) => String(a).split('=')[0]));
  const out = [];
  const used = new Set();
  const listFiles = opts.listFiles || ((p) => { try { return fs.readdirSync(p); } catch { return []; } });
  for (const m of MODEL_ARGS) {
    const p = dirs[m.key];
    if (!p) continue;
    if (m.args.some((a) => mine.has(a))) continue;
    if (m.unlessKey && used.has(m.unlessKey)) continue;
    if (m.has && !listFiles(p).some((n) => m.has.test(n))) continue;
    const a = m.args.find((x) => ok.has(x));
    if (!a) continue;
    // a single-folder option is given once only (the first kind that wanted it)
    if (!a.endsWith('dirs') && out.includes(a)) continue;
    out.push(a, String(p));
    used.add(m.key);
  }
  return out;
}

function defaultPort(kind) { return kind === 'comfy' ? 8188 : 7860; }
// Safer start flags after repeated crashes (ComfyUI only): no CUDA malloc (the async
// allocator crashes some driver / card combinations with 0xC0000005).
const SAFE_FLAGS = ['--disable-cuda-malloc'];
function safeFlagsFor(t) {
  if (!t || t.kind !== 'comfy') return [];
  const have = new Set(t.extraArgs || []);
  if (have.has('--cpu')) return [];
  return SAFE_FLAGS.filter((f) => !have.has(f));
}
// opts: { cpu, safe, env } — the user's own launch options (t.extraArgs) are always kept;
// AutoInjector only adds a flag that isn't there yet.
function launchSpec(t, port, opts = {}) {
  if (!t || !t.supported) return null;
  const env = Object.assign({}, opts.env || process.env, { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' });
  const user = Array.isArray(t.extraArgs) ? t.extraArgs : [];
  const extra = [];
  if (opts.safe) for (const f of safeFlagsFor(t)) extra.push(f);
  if (opts.cpu && t.kind === 'comfy' && !user.includes('--cpu')) extra.push('--cpu');
  // The "stuff and thing" model folders that have files (Forge / A1111 / SD.Next: only the options the package
  // understands); "Restart Forge with my models" without a stuff-and-thing checkpoint: the folder the library
  // found the user's checkpoints in.
  if (t.kind !== 'comfy') {
    const dirs = Object.assign({}, opts.modelDirs || {});
    if (!dirs.image && opts.ckptDir) dirs.image = String(opts.ckptDir);
    const accepted = t.acceptedArgs !== undefined ? t.acceptedArgs : acceptedArgs(t.dir);
    extra.push(...modelDirArgs(t.kind, dirs, accepted, user));
  }
  let args;
  if (t.portable) args = ['-s', t.launchCommand, '--windows-standalone-build', '--port', String(port), ...user, ...extra];
  else {
    args = [t.launchCommand, ...user, ...extra];
    if (t.kind !== 'comfy') args.push('--api');
    args.push('--port', String(port));
  }
  return _checkedArgs({ cmd: t.python, args, cwd: t.dir, env, argStart: t.portable ? 2 : 1 }, t, opts);
}
// The options this install is known not to accept are left out: what it rejected before (opts.drops) and,
// for ComfyUI, what its own comfy/cli_args.py doesn't list. spec.leftOut: [{ arg, withValue, why }].
function _checkedArgs(spec, t, opts) {
  const leftOut = [];
  let args = spec.args;
  if (Array.isArray(opts.drops) && opts.drops.length) {
    const next = guard.applyDrops(args, opts.drops, { start: spec.argStart });
    for (const d of opts.drops) if (args.some((a, i) => i >= spec.argStart && String(a).split('=')[0] === d.arg) && !next.some((a, i) => i >= spec.argStart && String(a).split('=')[0] === d.arg)) leftOut.push({ arg: d.arg, withValue: !!d.withValue, why: 'rejected before' });
    args = next;
  }
  if (t.kind === 'comfy') {
    const accepted = t.comfyAccepted !== undefined ? t.comfyAccepted : guard.comfyAcceptedArgs(t);
    const f = guard.filterToAccepted(args, accepted, { start: spec.argStart });
    for (const d of f.dropped) leftOut.push(Object.assign({}, d, { why: 'not in its option list' }));
    args = f.argv;
  }
  return Object.assign(spec, { args, leftOut });
}
// The options of a start, without the port number (it can differ between starts).
function argsKeyOf(args) { const a = (args || []).slice(); const i = a.indexOf('--port'); if (i >= 0 && i + 1 < a.length) a[i + 1] = 'N'; return guard.argsKey(a); }

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '127.0.0.1');
  });
}

// The last lines a process printed, kept in memory (for "why did it crash?").
const TAIL_LINES = 40, TAIL_MAX = 600;
function pushTail(buf, text) {
  const parts = (buf.__partial || '') + String(text);
  const lines = parts.split(/\r?\n|\r/);
  buf.__partial = lines.pop();
  for (const l of lines) { const t = l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trimEnd(); if (t.trim()) buf.push(t.slice(0, 400)); }
  if (buf.__partial.length > 2000) buf.__partial = buf.__partial.slice(-2000);
  while (buf.length > TAIL_LINES) buf.shift();
}
// The useful end of it: progress bars and blank lines dropped, ≤600 chars, secrets and the home folder hidden.
function usefulTail(buf, redactFn) {
  const all = buf.concat(buf.__partial && buf.__partial.trim() ? [buf.__partial.trim()] : []);
  const lines = all.filter((l) => !/\d+%\|[█▏▎▍▌▋▊▉ #]*\|/.test(l) && !/^\s*[-=_*]{5,}\s*$/.test(l));
  const out = [];
  let len = 0;
  for (let i = lines.length - 1; i >= 0 && out.length < 12; i--) {
    const l = (redactFn ? redactFn(lines[i]) : lines[i]).slice(0, 300);
    if (len + l.length + 1 > TAIL_MAX && out.length) break;
    out.unshift(l); len += l.length + 1;
  }
  return out.join('\n').slice(-TAIL_MAX);
}
let _home = ''; try { _home = os.homedir(); } catch { _home = ''; }
// Secrets (redact above) + your home folder as ~ — the same path redaction as the rest of the app's logs (log-extract.js).
function redactOutput(text, redaction) {
  let o = null;
  try { o = typeof redaction === 'function' ? redaction() : redaction; } catch { o = null; }
  if (!o || typeof o !== 'object') o = { home: _home };
  let s = redact(text);
  try { s = logExtract.redact(s, o).text; } catch {}
  return s;
}

// ------------------------------------------------------------ the manager
// opts (besides the DEFAULTS): logFile, logger, onChange, spawn, identify, platform, cpu, env,
//   redaction()      → { home, secrets, appDirs } for hiding paths in the crash tail (main.js: the log-extract options)
//   installing()     → true while sd-installer is downloading / unpacking (Start then waits for it)
//   refreshTarget(t) → the same target found again after the install finished (now with its Python)
//   gpu()            → { vendor, name } for the crash explanation
//   otherBuild(t)    → { build, label } | null — whether "Use the other ComfyUI build" can be offered
const BUSY = new Set(['starting', 'restarting']);
const SETTLED = new Set(['running', 'failed', 'stopped', 'idle', 'waiting']);
const INSTALLING_MSG = 'ComfyUI is still being installed — it starts by itself when the install finishes.';
function createSdRunner(opts = {}) {
  const o = Object.assign({}, DEFAULTS, opts);
  const spawnFn = opts.spawn || child_process.spawn;
  const identify = opts.identify || ((base) => sdBackends.identify(base, { timeoutMs: 2500 }));
  const logger = opts.logger || (() => {});
  const onChange = opts.onChange || (() => {});
  const platform = opts.platform || process.platform;
  const setT = opts.setTimeout || setTimeout; const clearT = opts.clearTimeout || clearTimeout;
  const now = opts.now || Date.now;
  const sleep = (ms) => new Promise((r) => setT(r, ms));
  const call = (fn, ...a) => { try { return typeof fn === 'function' ? fn(...a) : null; } catch { return null; } };
  let st = { phase: 'idle', target: null, port: null, base: null, kind: null, owned: false, pid: null, error: null, message: '', restarts: 0, startedAt: null, readyAt: null, mode: null, cause: null, fix: '', actions: [], crash: null, tried: [] };
  let child = null, gen = 0, stopping = false, restartTimer = null, stableTimer = null, current = null;
  let mode = { cpu: false, safe: false };   // this start sequence: --cpu (asked for) / safer flags (after repeated crashes)
  let crashes = [];                          // this start sequence's crash causes, in order
  let inflight = null;                       // the start sequence running now (pressing Start again returns it)
  let pending = null;                        // { target, so } waiting for the install to finish
  let settleWaiters = [];
  let crashSigs = [];                        // this start sequence's crash signatures (cause + line), in order
  let argSeen = new Set();                   // this start sequence's argparse error lines (the same one twice → stop)
  let argRetries = 0;
  // What each install rejected, remembered across app starts (main.js gives a file in the app's data folder).
  const memory = opts.launchMemory || guard.createLaunchMemory({ file: opts.launchMemoryFile || null });

  function set(p) {
    st = Object.assign({}, st, p);
    try { onChange(status()); } catch {}
    if (SETTLED.has(st.phase) && settleWaiters.length) { const w = settleWaiters; settleWaiters = []; for (const f of w) { try { f(); } catch {} } }
  }
  function waitSettled() { return new Promise((r) => settleWaiters.push(r)); }
  function status() {
    const t = current;
    return Object.assign({}, st, { ready: st.phase === 'running', busy: BUSY.has(st.phase), target: t ? { id: t.id, label: t.label, displayName: t.displayName, kind: t.kind, source: t.source } : null,
      message: st.message || (st.phase === 'running' ? `✔ ${t ? t.label : 'Stable Diffusion'} running on :${st.port}${st.owned ? ' (managed)' : ' (started outside AutoInjector)'}${st.mode === 'cpu' ? ' — on the processor (slow)' : st.mode === 'safe' ? ' — with safer settings' : ''}` : '') });
  }
  function writeLog(text) {
    if (!o.logFile) return;
    try {
      fs.mkdirSync(path.dirname(o.logFile), { recursive: true });
      try { if (fs.statSync(o.logFile).size > o.logMaxBytes) fs.renameSync(o.logFile, `${o.logFile}.old`); } catch {}
      fs.appendFileSync(o.logFile, String(text).split(/\r?\n/).filter((l) => l.length).map(redact).join('\n') + '\n');
    } catch {}
  }
  function fail(error, message, extra) { logger('sd-runner-failed', Object.assign({ error }, extra && extra.cause ? { cause: extra.cause } : {})); set(Object.assign({ phase: 'failed', error, message, pid: null }, extra || {})); return status(); }
  const installing = () => !!call(opts.installing);
  const pythonOk = (t) => !!(t && t.python && fs.existsSync(t.python));

  // Start (or reuse) target. Pressing Start again while it is starting returns the same
  // start (no second start sequence). so: { port, cpu }.
  function start(target, so = {}) {
    if (st.phase === 'running') return Promise.resolve(status());
    if (st.phase === 'waiting') { logger('sd-runner-already-starting', { phase: 'waiting' }); return Promise.resolve(Object.assign(status(), { alreadyStarting: true })); }
    if (inflight || BUSY.has(st.phase)) {
      logger('sd-runner-already-starting', { phase: st.phase });
      return (inflight || waitSettled().then(() => status())).then((s) => Object.assign({}, s, { alreadyStarting: true }));
    }
    const p = (async () => {
      let s = await begin(target, so);
      while (BUSY.has(st.phase)) { await waitSettled(); s = status(); }
      return s;
    })();
    inflight = p;
    const clear = () => { if (inflight === p) inflight = null; };
    p.then(clear, clear);
    return p;
  }

  async function begin(target, so) {
    const t = target;
    // Start pressed before the install finished: wait for it, then start by itself.
    if ((!t || (t.portable && !pythonOk(t))) && installing()) {
      pending = { target: t, so };
      current = t || current;
      logger('sd-runner-wait-install', { target: t ? t.kind : null });
      set({ phase: 'waiting', error: 'INSTALLING', message: INSTALLING_MSG, pid: null });
      return Object.assign(status(), { error: 'INSTALLING' });
    }
    if (!t) return fail('NO_TARGET', 'No Stable Diffusion app to start. Install one (⬇ Install Stable Diffusion) or add a package in Stability Matrix.');
    if (!t.supported) return fail('UNSUPPORTED', `${t.label || 'This package'} can't be driven by AutoInjector. Add “SD WebUI Forge” or “ComfyUI” in Stability Matrix.`);
    current = t; stopping = false; gen++;
    const myGen = gen;
    mode = { cpu: !!(so.cpu || opts.cpu), safe: false, ckptDir: so.ckptDir ? String(so.ckptDir) : '', modelDirs: so.modelDirs && typeof so.modelDirs === 'object' ? Object.assign({}, so.modelDirs) : null, drops: [] };
    crashes = []; crashSigs = []; argSeen = new Set(); argRetries = 0;
    set({ phase: 'starting', error: null, cause: null, fix: '', actions: [], crash: null, tried: [], message: `Starting ${t.label}${mode.cpu ? ' on the processor' : ''}…`, restarts: so.keepRestarts ? st.restarts : 0, kind: t.kind === 'comfy' ? 'comfy' : 'a1111', mode: mode.cpu ? 'cpu' : null });
    // Already running (started by hand / by Stability Matrix)? Use it.
    const want = so.port || defaultPort(t.kind);
    const pre = await identify(`http://127.0.0.1:${want}`).catch(() => null);
    if (myGen !== gen) return status();
    if (pre && pre.usable) {
      logger('sd-runner-reuse', { port: want, kind: pre.kind });
      set({ phase: 'running', owned: false, port: want, base: pre.base, readyAt: now(), message: `✔ Using the ${pre.label} that is already running on :${want}` });
      return status();
    }
    let port = want;
    if (!(await portFree(port))) { for (let p = want + 1; p < want + 20; p++) if (await portFree(p)) { port = p; break; } }
    // What this install rejected before is left out from the start; the same options it already refused
    // (same install, nothing changed) are not tried again — no crash loop across starts.
    const mem = call(memory.get, t) || { drops: [], blocked: null };
    mode.drops = mem.drops || [];
    if (mem.blocked && pythonOk(t)) {
      const spec = launchSpec(t, port, { cpu: mode.cpu, safe: false, ckptDir: mode.ckptDir, modelDirs: mode.modelDirs, env: opts.env, drops: mode.drops });
      if (spec && argsKeyOf(spec.args) === mem.blocked.argsKey) {
        logger('sd-runner-args-blocked', { kind: t.kind, arg: mem.blocked.arg || null, reason: mem.blocked.reason || null });
        const w = guard.rejectedMessage(t.label, { reason: mem.blocked.reason, option: mem.blocked.arg, value: mem.blocked.value, with: mem.blocked.with }, { source: t.source, kept: !!mem.blocked.kept, repeated: !!mem.blocked.repeated });
        return fail('ARGS_REJECTED', `${w.message} Nothing has changed since, so it was not started again.`, { cause: 'ARGS_REJECTED', fix: w.fix, actions: [sdErrors.OPEN_LOG_ACTION], crash: { exitCode: 2, cause: 'ARGS_REJECTED', line: mem.blocked.line || '', tail: '', at: now() }, lastOutput: '' });
      }
    }
    return spawnIt(t, port, myGen);
  }

  // The install finished (ok) or stopped (not ok): start what was waiting for it.
  function installFinished(ok) {
    if (st.phase !== 'waiting' || !pending) return Promise.resolve(status());
    const p = pending; pending = null;
    if (!ok) { logger('sd-runner-wait-install-cancelled', {}); return Promise.resolve(fail('INSTALL_NOT_FINISHED', 'The ComfyUI install did not finish, so it was not started. Press ⬇ Install Stable Diffusion to continue the install, then Start.')); }
    const t = call(opts.refreshTarget, p.target) || p.target;
    logger('sd-runner-install-done-start', { target: t ? t.kind : null });
    set({ phase: 'idle', error: null, message: '' });
    return start(t, p.so);
  }

  async function spawnIt(t, port, myGen) {
    if (myGen !== gen || stopping) return status();
    if (!pythonOk(t)) {
      if (t.portable) return fail('NO_PYTHON', `${t.label}'s install is not finished (its Python is missing). Press ⬇ Install Stable Diffusion to finish it — or, if it is installing now, wait: it starts by itself when the install finishes.`);
      return fail('NO_PYTHON', `${t.label}'s Python was not found (${t.python || 'no venv folder'}). Start it once from Stability Matrix so it finishes installing, then try again.`);
    }
    const spec = launchSpec(t, port, { cpu: mode.cpu, safe: mode.safe, ckptDir: mode.ckptDir, modelDirs: mode.modelDirs, env: opts.env, drops: mode.drops });
    if (spec.leftOut && spec.leftOut.length) {
      logger('sd-runner-args-left-out', { kind: t.kind, args: spec.leftOut.map((d) => d.arg).slice(0, 10), why: [...new Set(spec.leftOut.map((d) => d.why))] });
      writeLog(`[AutoInjector] left out start options ${t.label} does not accept: ${spec.leftOut.map((d) => d.arg).join(' ')}`);
    }
    let c;
    try { c = spawnFn(spec.cmd, spec.args, { cwd: spec.cwd, env: spec.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return fail('SPAWN_FAILED', `${t.label} could not be started (${(e && e.code) || 'error'}). Details are in the log.`); }
    child = c; c.__gen = myGen; c.__startedAt = now(); c.__tail = []; c.__mode = Object.assign({}, mode); c.__args = spec.args.slice(); c.__argStart = spec.argStart || 0; c.__leftOut = spec.leftOut || [];
    const flags = [mode.cpu ? '--cpu' : null, ...(mode.safe ? safeFlagsFor(t) : [])].filter(Boolean);
    logger('sd-runner-start', Object.assign({ kind: t.kind, port, pid: c.pid || null, attempt: st.restarts + 1, source: t.source }, flags.length ? { flags } : {}));
    writeLog(`[AutoInjector] starting ${t.label} on 127.0.0.1:${port}: ${path.basename(spec.cmd)} ${spec.args.join(' ')}`);
    set({ phase: 'starting', owned: true, port, base: `http://127.0.0.1:${port}`, pid: c.pid || null, startedAt: now(), readyAt: null, mode: mode.cpu ? 'cpu' : mode.safe ? 'safe' : null,
      message: st.restarts ? `Restarting ${t.label} (try ${st.restarts + 1})${mode.safe ? ' with safer settings (--disable-cuda-malloc)' : ''}…` : `Starting ${t.label}${mode.cpu ? ' on the processor' : ''}… the first start can take several minutes while it gets ready.` });
    const onData = (b) => { const s = b.toString('utf8'); pushTail(c.__tail, s); writeLog(s); };
    if (c.stdout && c.stdout.on) c.stdout.on('data', onData);
    if (c.stderr && c.stderr.on) c.stderr.on('data', onData);
    c.on('error', (e) => { c.__spawnError = (e && e.code) || 'error'; writeLog(`[AutoInjector] could not run: ${c.__spawnError}`); setT(() => { if (!c.__exited) onExit(c, null, null); }, 30); });
    // 'exit' can come before the last output is read (argparse prints its "error:" line last): wait for
    // 'close' (all output read), at most exitDrainMs.
    c.on('exit', (code, sig) => {
      if (c.__exitSeen) return; c.__exitSeen = { code, sig };
      if (!c.stdout && !c.stderr) { onExit(c, code, sig); return; }
      c.__drainTimer = setT(() => onExit(c, code, sig), o.exitDrainMs);
    });
    c.on('close', (code, sig) => { if (c.__drainTimer) { clearT(c.__drainTimer); c.__drainTimer = null; } const e = c.__exitSeen || { code, sig }; onExit(c, e.code, e.sig); });
    // Health wait.
    const t0 = now();
    while (now() - t0 < o.healthTimeoutMs) {
      if (c !== child || c.__exited || myGen !== gen || stopping) return status();
      const r = await identify(`http://127.0.0.1:${port}`).catch(() => null);
      if (c !== child || c.__exited || myGen !== gen) return status();
      if (r && r.usable) {
        c.__ready = true;
        logger('sd-runner-ready', Object.assign({ port, ms: now() - c.__startedAt, kind: r.kind }, flags.length ? { flags } : {}));
        writeLog(`[AutoInjector] ${t.label} is ready on port ${port}`);
        set({ phase: 'running', readyAt: now(), message: c.__leftOut.length ? `✔ ${t.label} running on :${port} (managed) — started without ${c.__leftOut.map((d) => d.arg).join(' ')} (this ${t.label} doesn't accept ${c.__leftOut.length > 1 ? 'them' : 'it'}).` : '', error: null });
        call(memory.unblock, t);
        if (stableTimer) clearT(stableTimer);
        stableTimer = setT(() => { stableTimer = null; if (c === child && st.phase === 'running') { crashes = []; crashSigs = []; set({ restarts: 0 }); } }, o.stableMs);
        return status();
      }
      await sleep(o.healthPollMs);
    }
    if (c !== child) return status();
    logger('sd-runner-health-timeout', { port });
    c.__abandoned = true; killChild(c); child = null;
    return fail('HEALTH_TIMEOUT', `${t.label} started but did not answer within ${Math.round(o.healthTimeoutMs / 60000)} minutes. Open the log to see why, then press Start again.`);
  }

  function onExit(c, code, sig) {
    if (c.__exited) return; c.__exited = true;
    const waiters = c.__waiters || []; c.__waiters = [];
    try {
      if (c !== child) return;
      child = null;
      if (stableTimer) { clearT(stableTimer); stableTimer = null; }
      if (stopping || c.__gen !== gen) { logger('sd-runner-stopped', { code }); writeLog('[AutoInjector] stopped'); set({ phase: 'stopped', pid: null, readyAt: null, message: 'Stable Diffusion is stopped.' }); return; }
      const n = st.restarts + 1;
      const t = current;
      // Why: the exit code (Windows NTSTATUS) + the last lines it printed.
      const tail = usefulTail(c.__tail || [], (l) => redactOutput(l, opts.redaction));
      const other = t && t.portable ? call(opts.otherBuild, t) : null;
      const ex = sdErrors.explainExit(code, { tail, label: t ? t.label : 'Stable Diffusion', kind: t ? t.kind : undefined, source: t ? t.source : undefined, canCpu: !!(t && t.kind === 'comfy' && !c.__mode.cpu), gpu: call(opts.gpu) || undefined, otherBuild: other || null });
      // A start option it does not accept (argparse, exit code 2): read the "error:" line itself (unredacted
      // for matching the option; the redacted one is shown / logged).
      const raw = (c.__tail || []).concat(c.__tail && c.__tail.__partial && c.__tail.__partial.trim() ? [c.__tail.__partial] : []).join('\n');
      const rej = Number(code) === 2 ? guard.parseArgparseError(raw) : null;
      const argLine = rej ? redactOutput(rej.line, opts.redaction).slice(0, 300) : '';
      const crash = { exitCode: code == null ? null : code, hex: ex.hex || null, signal: sig || null, cause: ex.code, line: argLine || ex.line || '', tail, mode: c.__mode.cpu ? 'cpu' : c.__mode.safe ? 'safe' : 'normal', at: now() };
      if (rej) Object.assign(crash, { argError: argLine, rejected: rej.args.slice(0, 6) });
      crashes.push(ex.code);
      const sigOf = `${ex.code}|${crash.line}`;
      const sameAgain = crashSigs.length > 0 && crashSigs[crashSigs.length - 1] === sigOf;
      crashSigs.push(sigOf);
      logger('sd-runner-crash', Object.assign({ code: code == null ? null : code }, ex.hex ? { hex: ex.hex } : {}, { signal: sig || null, crashes: n, cause: ex.code }, rej ? { argError: argLine, rejected: rej.args.slice(0, 6), reason: rej.reason } : {}, c.__mode.safe ? { flags: SAFE_FLAGS } : {}, c.__mode.cpu ? { cpu: true } : {}, tail ? { tail } : {}, { severity: 'error' }));
      writeLog(`[AutoInjector] stopped unexpectedly (exit ${code == null ? sig || c.__spawnError || '?' : `${code}${ex.hex ? ` = ${ex.hex}` : ''}`}) — ${ex.code}`);
      const info = { cause: ex.code, fix: ex.fix || '', actions: ex.actions || [], crash, lastOutput: tail };
      const label = t ? t.label : 'Stable Diffusion';
      if (c.__spawnError === 'ENOENT') { set({ restarts: n }); fail('NO_PYTHON', 'Its Python could not be started. Start the package once from Stability Matrix (or reinstall), then try again.'); return; }
      if (rej) { onArgsRejected(c, t, rej, argLine, info); return; }
      // The same deterministic crash twice in a row: restarting would only repeat it.
      // (Only crashes while starting: one after it was ready may be something it did, not how it starts.)
      if (sameAgain && !c.__ready && DETERMINISTIC.has(ex.code) && (ex.code !== 'PYTHON_ERROR' || /\b\w*(Error|Exception)\b/.test(crash.line))) {
        logger('sd-runner-crash-repeated', { cause: ex.code, crashes: n });
        set({ restarts: n });
        fail('CRASHED', `${label} stopped the same way ${crashSigs.length} times in a row, so AutoInjector stopped restarting it (another restart would only repeat it). ${ex.message}`, info);
        return;
      }
      const av = ex.code === 'ACCESS_VIOLATION';
      // The safer flags crashed the same way too: don't keep trying — offer the processor / the other build.
      if (c.__mode.safe && av) {
        logger('sd-runner-safe-mode-failed', { crashes: n, tried: st.tried, offered: info.actions.map((a) => a.id) });
        set({ restarts: n });
        fail('CRASHED', `${label} crashed ${n} times while starting, also with safer settings (${SAFE_FLAGS.join(' ')}). ${ex.message}`, info);
        return;
      }
      if (n > o.maxRestarts) { set({ restarts: n }); fail('CRASHED', `${label} stopped unexpectedly ${n} times in a row, so AutoInjector stopped restarting it. ${ex.message}`, info); return; }
      // Self-recovery: the 2nd identical access violation → restart ONCE with safer flags.
      let note = '';
      if (av && crashes.length >= 2 && crashes[crashes.length - 2] === 'ACCESS_VIOLATION' && !mode.safe && !mode.cpu && t && safeFlagsFor(t).length) {
        mode = Object.assign({}, mode, { safe: true });
        logger('sd-runner-safe-mode', { flags: safeFlagsFor(t), after: n, reason: ex.code });
        writeLog(`[AutoInjector] crashed twice with ${ex.hex || ex.code}: restarting once with ${safeFlagsFor(t).join(' ')}`);
        set({ tried: st.tried.concat([`restart with ${safeFlagsFor(t).join(' ')}`]) });
        note = ` Trying once more with safer settings (${safeFlagsFor(t).join(' ')}).`;
      }
      const wait = o.backoffMs[Math.min(n - 1, o.backoffMs.length - 1)];
      const myGen = gen; const port = st.port;
      set(Object.assign({ phase: 'restarting', restarts: n, pid: null, readyAt: null, message: `${label} stopped unexpectedly${ex.hex ? ` (${ex.hex})` : ''}. Restarting in ${Math.round(wait / 1000)} s (try ${n + 1} of ${o.maxRestarts + 1}).${note}` }, info));
      restartTimer = setT(() => { restartTimer = null; spawnIt(t, port, myGen).catch(() => {}); }, wait);
    } finally { for (const w of waiters) { try { w(); } catch {} } }
  }
  // The app refused a start option: leave it out and start again at once (each rejected option once); the same
  // refusal again, an option it can't do without, or too many → stop with a plain message, remembered.
  function onArgsRejected(c, t, rej, argLine, info) {
    const label = t ? t.label : 'Stable Diffusion';
    const repeated = argSeen.has(rej.line);
    argSeen.add(rej.line);
    const plan = repeated ? { ok: false, blocked: 'repeated' } : guard.planDrop(c.__args, rej, { start: c.__argStart, keep: t && t.kind !== 'comfy' ? ['--api'] : [] });
    const arg = (plan.dropped && plan.dropped[0] && plan.dropped[0].arg) || plan.protectedArg || rej.option || (rej.args && rej.args[0]) || '';
    if (plan.ok && argRetries < o.maxArgRetries && t) {
      argRetries++;
      const drops = call(memory.addDrops, t, plan.dropped) || (mode.drops || []).concat(plan.dropped);
      mode = Object.assign({}, mode, { drops });
      const names = plan.dropped.map((d) => d.arg).join(' ');
      logger('sd-runner-args-rejected', { kind: t.kind, reason: rej.reason, dropped: plan.dropped.map((d) => d.arg).slice(0, 6), retry: argRetries });
      writeLog(`[AutoInjector] ${label} did not accept ${names} (${rej.reason}): starting again without it`);
      const myGen = gen; const port = st.port;
      set(Object.assign({ phase: 'restarting', pid: null, readyAt: null, tried: st.tried.concat([`start without ${names}`]), message: `${label} did not accept the start option ${names}. Starting it again without it…` }, info, { cause: 'ARGS_REJECTED' }));
      restartTimer = setT(() => { restartTimer = null; spawnIt(t, port, myGen).catch(() => {}); }, o.argRetryMs);
      return;
    }
    const kept = plan.blocked === 'protected';
    const w = guard.rejectedMessage(label, rej, { arg, source: t && t.source, repeated, kept });
    logger('sd-runner-args-stopped', { kind: t ? t.kind : null, reason: rej.reason, arg: arg || null, why: plan.blocked || 'too_many' });
    if (t) call(memory.block, t, { argsKey: argsKeyOf(c.__args), line: argLine, arg, reason: rej.reason, value: rej.value, with: rej.with, kept, repeated });
    set({ restarts: st.restarts + 1 });
    fail('ARGS_REJECTED', `${w.message}${argLine ? ` It said: “${argLine.slice(0, 220)}”.` : ''}`, Object.assign({}, info, { cause: 'ARGS_REJECTED', fix: w.fix, actions: [sdErrors.OPEN_LOG_ACTION] }));
  }
  function killChild(c, sig) {
    try {
      if (platform === 'win32' && c.pid && !opts.spawn) child_process.execFile('taskkill', ['/pid', String(c.pid), '/T', '/F'], { windowsHide: true }, () => {}); // the whole tree (python spawns children)
      else c.kill(sig || 'SIGINT');
    } catch {}
  }
  function stop() {
    stopping = true; gen++;
    pending = null;
    if (restartTimer) { clearT(restartTimer); restartTimer = null; }
    if (stableTimer) { clearT(stableTimer); stableTimer = null; }
    const c = child;
    if (!c || c.__exited) { if (st.phase !== 'idle') set({ phase: 'stopped', pid: null, readyAt: null, owned: st.owned && false, message: st.owned ? 'Stable Diffusion is stopped.' : (st.phase === 'running' ? 'AutoInjector did not start this one, so it keeps running.' : 'Stopped.') }); return Promise.resolve(status()); }
    logger('sd-runner-stop', { pid: c.pid || null });
    return new Promise((resolve) => {
      let hard = null;
      (c.__waiters = c.__waiters || []).push(() => { if (hard) clearT(hard); resolve(status()); });
      killChild(c);
      hard = setT(() => { if (c.__exited) return; try { c.kill('SIGKILL'); } catch {} setT(() => { if (!c.__exited) onExit(c, null, 'SIGKILL'); }, 800); }, o.stopGraceMs);
    });
  }
  function killNow() { const c = child; if (c && !c.__exited) { try { c.kill(platform === 'win32' ? undefined : 'SIGKILL'); } catch {} } }
  return { start, stop, status, killNow, installFinished, isBusy: () => !!inflight || BUSY.has(st.phase) || st.phase === 'waiting', isOwnedAlive: () => !!(child && !child.__exited), logFile: o.logFile };
}

module.exports = { argsKeyOf, DETERMINISTIC, acceptedArgs, modelDirArgs, MODEL_ARGS, FALLBACK_ARGS, createSdRunner, findSmPackages, targets, launchSpec, safeFlagsFor, SAFE_FLAGS, smArgs, kindOfPackage, redact, redactOutput, pushTail, usefulTail, venvPythonOf, defaultPort, portFree, DEFAULTS, INSTALLING_MSG };
