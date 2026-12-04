// test/q3-sd.test.js — the ComfyUI launcher crash from the user's PC (2026-11-29: sd-runner-crash code 2,
// PYTHON_ERROR, argparse usage text, 20 times in a row): a start option the app does not accept.
// Real Python argparse scripts stand in for ComfyUI's main.py / Forge's launch.py; each one lacks one option.
// Checks: the "error:" line is read (not only the usage), the option is left out and it starts again once,
// what the install rejected is remembered (and forgotten when the install changes), ComfyUI's own option list
// is read first, an option it can't do without stops at once with plain words, the same refusal twice stops,
// and later starts with nothing changed don't spawn again (no crash loop). Run: node test/q3-sd.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { EventEmitter } = require('events');
const R = require('../sd-runner');
const G = require('../sd-launch-guard');
const E = require('../sd-errors');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const PY = (() => { for (const p of [process.env.PYTHON, 'python3', 'python']) { if (!p) continue; try { return execFileSync(p, ['-c', 'import argparse, sys; print(sys.executable)'], { encoding: 'utf8' }).trim() || null; } catch {} } return null; })();

// The options a recent ComfyUI declares (a subset is enough; the usage text mentions --front-end-* like the user's).
const COMFY_OPTS = [
  ['--listen', 'nargs="?", const="0.0.0.0", default="127.0.0.1"'], ['--port', 'type=int, default=8188'],
  ['--cpu', 'action="store_true"'], ['--lowvram', 'action="store_true"'], ['--windows-standalone-build', 'action="store_true"'],
  ['--disable-cuda-malloc', 'action="store_true"'], ['--preview-method', 'type=str, default="none", choices=["none", "auto", "latent2rgb", "taesd"]'],
  ['--front-end-version', 'type=str, default="comfyanonymous/ComfyUI@latest"'], ['--front-end-root', 'type=str, default=None'],
  ['--reserve-vram', 'type=float, default=None'], ['--extra-model-paths-config', 'type=str, default=None, action="append"'],
];
// A fake app: argparse with `opts` minus `without`; on success it writes started.json (its argv) and stays up.
function fakeApp(dir, file, { without = [], always = '', extra = '', cliArgs = false } = {}) {
  const opts = COMFY_OPTS.filter(([n]) => !without.includes(n));
  const decl = opts.map(([n, a]) => `parser.add_argument("${n}", ${a})`).join('\n');
  const body = [
    'import argparse, json, os, sys, time',
    'parser = argparse.ArgumentParser()',
    decl, extra,
    always ? `parser.error(${JSON.stringify(always)})` : '',
    'args = parser.parse_args()',
    'here = os.path.dirname(os.path.abspath(__file__))',
    'json.dump(sys.argv[1:], open(os.path.join(here, "started.json"), "w"))',
    'print("Starting server", flush=True)',
    'time.sleep(60)',
  ].join('\n');
  const p = path.join(dir, file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  try { fs.unlinkSync(path.join(path.dirname(p), 'started.json')); } catch {}
  fs.writeFileSync(p, body + '\n');
  if (cliArgs) { fs.mkdirSync(path.join(path.dirname(p), 'comfy'), { recursive: true }); fs.writeFileSync(path.join(path.dirname(p), 'comfy', 'cli_args.py'), 'import argparse\nparser = argparse.ArgumentParser()\n' + decl + '\n'); }
  return p;
}
const started = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'started.json'), 'utf8')); } catch { return null; } };
// identify(): "usable" once the fake wrote started.json.
const identifyFor = (dir) => async () => (started(dir) ? { usable: true, kind: 'comfy', base: 'http://127.0.0.1:1', label: 'ComfyUI' } : null);
function countingSpawn() { const cp = require('child_process'); const calls = []; const fn = (cmd, args, o) => { calls.push(args.slice()); return cp.spawn(cmd, args, o); }; fn.calls = calls; return fn; }
const fast = { healthPollMs: 40, healthTimeoutMs: 20000, backoffMs: [20, 20, 20], argRetryMs: 20, exitDrainMs: 400 };

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'q3sd-'));
  const memFile = (n) => path.join(tmp, `launch-memory-${n}.json`);

  console.log('\n== reading argparse\'s own error line ==');
  {
    const usage = 'usage: main.py [-h] [--listen [IP]] [--port PORT]\n               [--front-end-version FRONT_END_VERSION] [--front-end-root FRONT_END_ROOT]';
    let r = G.parseArgparseError(`${usage}\nmain.py: error: unrecognized arguments: --windows-standalone-build`);
    assert(r && r.reason === 'unknown' && r.option === '--windows-standalone-build' && /^main\.py: error:/.test(r.line), 'unrecognized arguments → the option, and the "error:" line itself');
    r = G.parseArgparseError(`${usage}\nmain.py: error: argument --preview-method: invalid choice: 'Auto' (choose from 'none', 'auto')`);
    assert(r && r.reason === 'bad_value' && r.option === '--preview-method' && r.value === 'Auto', 'invalid choice → bad value of --preview-method ("Auto")');
    r = G.parseArgparseError(`${usage}\nmain.py: error: argument --preview-method: expected one argument`);
    assert(r && r.reason === 'missing_value' && r.option === '--preview-method', 'expected one argument → missing value');
    r = G.parseArgparseError(`${usage}\nmain.py: error: ambiguous option: --front could match --front-end-version, --front-end-root`);
    assert(r && r.reason === 'ambiguous' && r.option === '--front' && r.matches.length === 2, 'ambiguous option (--front could match --front-end-version, --front-end-root)');
    r = G.parseArgparseError(`${usage}\nC:\\x\\ComfyUI\\main.py: error: argument --cpu: not allowed with argument --lowvram`);
    assert(r && r.reason === 'conflict' && r.option === '--cpu' && r.with === '--lowvram', 'not allowed with … → conflict (a Windows path as the program name is fine)');
    assert(G.parseArgparseError('Traceback (most recent call last):\nValueError: x') === null && G.parseArgparseError(usage) === null, 'no "error:" line → nothing (a plain traceback, or usage alone)');
    // The crash explanation shows the error line, not the usage tail.
    const x = E.explainExit(2, { label: 'ComfyUI', tail: `${usage}\nmain.py: error: unrecognized arguments: --disable-cuda-malloc` });
    assert(x.code === 'ARGS_REJECTED' && x.line === 'main.py: error: unrecognized arguments: --disable-cuda-malloc' && /--disable-cuda-malloc/.test(x.message) && !/FRONT_END/.test(x.message), `explainExit(2, usage + error) → ARGS_REJECTED naming the option ("${x.message.slice(0, 90)}…")`);
    assert(/update ComfyUI/i.test(x.fix) && E.importantLine(`${usage}\nmain.py: error: unrecognized arguments: --x`) === 'main.py: error: unrecognized arguments: --x', 'the fix says what to do; importantLine picks the "error:" line over the usage');
    const sm = E.explainExit(2, { label: 'ComfyUI', source: 'Stability Matrix', tail: `${usage}\nmain.py: error: unrecognized arguments: --foo` });
    assert(/Stability Matrix/.test(sm.fix) && /Launch Options/.test(sm.fix) && /--foo/.test(sm.fix), 'a Stability Matrix package: "remove it from its Launch Options in Stability Matrix"');
  }

  console.log('\n== leaving one option out (and only that one) ==');
  {
    const argv = ['-s', 'ComfyUI/main.py', '--windows-standalone-build', '--port', '8188', '--preview-method', 'Auto', '--lowvram'];
    let p = G.planDrop(argv, { reason: 'bad_value', option: '--preview-method', args: ['--preview-method'] }, { start: 2 });
    assert(p.ok && p.argv.join(' ') === '-s ComfyUI/main.py --windows-standalone-build --port 8188 --lowvram' && p.dropped[0].withValue, 'a bad value: the option and its value are left out');
    p = G.planDrop(argv, { reason: 'unknown', option: '--lowvram', args: ['--lowvram'] }, { start: 2 });
    assert(p.ok && !p.argv.includes('--lowvram') && p.argv.includes('Auto'), 'unrecognized: exactly those tokens');
    p = G.planDrop(argv, { reason: 'unknown', option: '--port', args: ['--port', '8188'] }, { start: 2 });
    assert(!p.ok && p.blocked === 'protected' && p.protectedArg === '--port', '--port is never left out (AutoInjector needs it)');
    p = G.planDrop(argv, { reason: 'unknown', option: '--ghost', args: ['--ghost'] }, { start: 2 });
    assert(!p.ok && p.blocked === 'not_found', 'an option that is not on the command line: nothing to leave out → not ok');
    assert(G.applyDrops(['main.py', '--a', '--b', 'v', '--b=w', '--port', '1'], [{ arg: '--b', withValue: true }], { start: 1 }).join(' ') === 'main.py --a --port 1', 'remembered drops: every form of the option goes (--b v, --b=w)');
    assert(R.smArgs([{ Name: '--preview-method auto', Type: 'Bool', OptionValue: true }, { Name: 'Cross Attention Method', OptionValue: true }, { Name: '--reserve-vram', OptionValue: '1.5' }]).join(' ') === '--preview-method auto --reserve-vram 1.5', 'Stability Matrix: a choice saved as "--preview-method auto" keeps its value; a display title is not passed as an option');
  }

  if (!PY) { console.log('\n(no Python here: the real-argparse part is skipped)'); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); }

  console.log('\n== a real argparse ComfyUI that lacks each option AutoInjector passes ==');
  const cases = [
    { name: '--windows-standalone-build (the portable always gets it)', without: ['--windows-standalone-build'], so: {} },
    { name: '--cpu (Start on the processor)', without: ['--cpu'], so: { cpu: true } },
    { name: '--lowvram (the user\'s own launch option)', without: ['--lowvram'], so: {}, user: ['--lowvram'] },
    { name: '--front-end-version (a Stability Matrix option with a value)', without: ['--front-end-version'], so: {}, user: ['--front-end-version', 'Comfy-Org/ComfyUI_frontend@latest'] },
  ];
  let k = 0;
  for (const cs of cases) {
    k++;
    const dir = path.join(tmp, `portable-${k}`);
    fakeApp(dir, path.join('ComfyUI', 'main.py'), { without: cs.without });
    const t = { id: 'portable:comfyui', label: 'ComfyUI', kind: 'comfy', supported: true, portable: true, source: 'AutoInjector', python: PY, launchCommand: path.join('ComfyUI', 'main.py'), extraArgs: cs.user || [], dir };
    const ev = [];
    const sp = countingSpawn();
    const r = R.createSdRunner(Object.assign({ spawn: sp, identify: identifyFor(path.join(dir, 'ComfyUI')), logger: (a, d) => ev.push([a, d]), launchMemoryFile: memFile(k) }, fast));
    const s = await r.start(t, { port: 18188 + k, ...cs.so });
    const crash = ev.find(([a]) => a === 'sd-runner-crash');
    const opt = cs.without[0];
    assert(s.phase === 'running' && sp.calls.length === 2 && !started(path.join(dir, 'ComfyUI')).includes(opt), `${cs.name}: rejected once, started again without it → running (2 starts, ${s.phase})`);
    assert(crash && crash[1].code === 2 && crash[1].cause === 'ARGS_REJECTED' && crash[1].argError === `main.py: error: unrecognized arguments: ${opt}${opt === '--front-end-version' ? ' Comfy-Org/ComfyUI_frontend@latest' : ''}` && /error: unrecognized/.test(crash[1].tail), `…the crash report carries the argparse "error:" line (“${crash && crash[1].argError}”), also in its tail`);
    assert(ev.some(([a, d]) => a === 'sd-runner-args-rejected' && d.dropped.includes(opt)) && new RegExp(opt).test(s.message) && /without/.test(s.message), `…logged, and the status says it runs without ${opt}`);
    await r.stop();
    // The next start (a new app session, same install) leaves it out from the beginning: no crash at all.
    fs.unlinkSync(path.join(dir, 'ComfyUI', 'started.json'));
    const sp2 = countingSpawn(); const ev2 = [];
    const r2 = R.createSdRunner(Object.assign({ spawn: sp2, identify: identifyFor(path.join(dir, 'ComfyUI')), logger: (a, d) => ev2.push([a, d]), launchMemoryFile: memFile(k) }, fast));
    const s2 = await r2.start(t, { port: 18188 + k, ...cs.so });
    assert(s2.phase === 'running' && sp2.calls.length === 1 && !sp2.calls[0].includes(opt) && !ev2.some(([a]) => a === 'sd-runner-crash') && ev2.some(([a, d]) => a === 'sd-runner-args-left-out' && d.args.includes(opt)), '…remembered: the next start leaves it out at once (1 start, no crash)');
    await r2.stop();
  }

  console.log('\n== ComfyUI\'s own option list is read first ==');
  {
    const dir = path.join(tmp, 'portable-list');
    fakeApp(dir, path.join('ComfyUI', 'main.py'), { without: ['--windows-standalone-build', '--disable-cuda-malloc'], cliArgs: true });
    const t = { id: 'portable:comfyui', label: 'ComfyUI', kind: 'comfy', supported: true, portable: true, source: 'AutoInjector', python: PY, launchCommand: path.join('ComfyUI', 'main.py'), extraArgs: [], dir };
    const acc = G.comfyAcceptedArgs(t);
    assert(acc && acc.has('--port') && acc.has('--front-end-root') && !acc.has('--windows-standalone-build'), 'comfy/cli_args.py is read (its add_argument names)');
    const spec = R.launchSpec(t, 8188, { safe: true });
    assert(!spec.args.includes('--windows-standalone-build') && !spec.args.includes('--disable-cuda-malloc') && spec.args.includes('--port') && spec.leftOut.length === 2, `an option it doesn't list is never passed (${spec.args.join(' ')})`);
    const sp = countingSpawn(); const ev = [];
    const r = R.createSdRunner(Object.assign({ spawn: sp, identify: identifyFor(path.join(dir, 'ComfyUI')), logger: (a, d) => ev.push([a, d]) }, fast));
    const s = await r.start(t, { port: 18200 });
    assert(s.phase === 'running' && sp.calls.length === 1 && !ev.some(([a]) => a === 'sd-runner-crash'), 'so it starts first time (no crash)');
    await r.stop();
    assert(G.comfyAcceptedArgs({ dir: path.join(tmp, 'nothing'), launchCommand: 'main.py' }) === null, 'no cli_args.py → null (nothing filtered, the reactive check still works)');
  }

  console.log('\n== a bad value, and Forge (A1111 family) ==');
  {
    const dir = path.join(tmp, 'sm-comfy');
    fakeApp(dir, 'main.py');
    const t = { id: 'sm:c1', label: 'ComfyUI', kind: 'comfy', supported: true, source: 'Stability Matrix', python: PY, launchCommand: 'main.py', extraArgs: ['--preview-method', 'Auto'], dir };
    const sp = countingSpawn(); const ev = [];
    const r = R.createSdRunner(Object.assign({ spawn: sp, identify: identifyFor(dir), logger: (a, d) => ev.push([a, d]) }, fast));
    const s = await r.start(t, { port: 18201 });
    assert(s.phase === 'running' && sp.calls.length === 2 && !sp.calls[1].includes('--preview-method') && !sp.calls[1].includes('Auto'), 'invalid choice ("--preview-method Auto"): the option and its value are left out, then it runs');
    await r.stop();
    const fdir = path.join(tmp, 'forge');
    fakeApp(fdir, 'launch.py', { extra: 'parser.add_argument("--api", action="store_true")\nparser.add_argument("--ckpt-dir", type=str)' });
    const ft = { id: 'sm:f1', label: 'SD WebUI Forge', kind: 'forge', supported: true, source: 'Stability Matrix', python: PY, launchCommand: 'launch.py', extraArgs: [], dir: fdir, acceptedArgs: new Set(['--ckpt-dir', '--lora-dir']) };
    const sp2 = countingSpawn();
    const r2 = R.createSdRunner(Object.assign({ spawn: sp2, identify: identifyFor(fdir) }, fast));
    const s2 = await r2.start(ft, { port: 18202, modelDirs: { image: tmp, loras: tmp } });
    assert(s2.phase === 'running' && sp2.calls.length === 2 && sp2.calls[0].includes('--lora-dir') && !sp2.calls[1].includes('--lora-dir') && sp2.calls[1].includes('--ckpt-dir') && sp2.calls[1].includes('--api'), 'Forge refusing --lora-dir: started again without it, keeping --ckpt-dir and --api');
    await r2.stop();
  }

  console.log('\n== never a crash loop ==');
  {
    // An option it can't do without (--port): stop at once, plain words naming it, remembered.
    const dir = path.join(tmp, 'noport');
    fakeApp(dir, path.join('ComfyUI', 'main.py'), { without: ['--port'] });
    const t = { id: 'portable:comfyui', label: 'ComfyUI', kind: 'comfy', supported: true, portable: true, source: 'AutoInjector', python: PY, launchCommand: path.join('ComfyUI', 'main.py'), extraArgs: [], dir };
    const ev = [];
    const sp = countingSpawn();
    const mk = (spn, evs) => R.createSdRunner(Object.assign({ spawn: spn, identify: identifyFor(path.join(dir, 'ComfyUI')), logger: (a, d) => evs.push([a, d]), launchMemoryFile: memFile('noport') }, fast));
    const s = await mk(sp, ev).start(t, { port: 18203 });
    assert(s.phase === 'failed' && s.error === 'ARGS_REJECTED' && sp.calls.length === 1, `--port rejected: stops after ONE start (${sp.calls.length})`);
    assert(/--port/.test(s.message) && /doesn't have it|does not know/.test(s.message) && /can't leave --port out/.test(s.message) && /update ComfyUI/i.test(s.fix) && !/_/.test(s.message.replace(/main\.py: error.*$/, '')), `…in plain words naming it: "${s.message.slice(0, 120)}…" / fix: "${s.fix.slice(0, 80)}…"`);
    assert(s.crash && s.crash.line === `main.py: error: unrecognized arguments: --port 18203` && s.lastOutput && /error: unrecognized/.test(s.lastOutput), 'status.crash.line is the argparse "error:" line');
    // 20 more starts (the app's autostart, video, the user pressing Start…): none of them spawns.
    const sp2 = countingSpawn(); const ev2 = [];
    const r2 = mk(sp2, ev2);
    let last = null;
    for (let i = 0; i < 20; i++) last = await r2.start(t, { port: 18203 });
    assert(sp2.calls.length === 0 && last.error === 'ARGS_REJECTED' && /not started again/.test(last.message) && ev2.filter(([a]) => a === 'sd-runner-args-blocked').length === 20, '20 more starts with nothing changed: 0 spawns, each says why (sd-runner-args-blocked)');
    // The install changed (updated): it is tried again.
    fakeApp(dir, path.join('ComfyUI', 'main.py'), {});
    fs.utimesSync(path.join(dir, 'ComfyUI', 'main.py'), new Date(), new Date(Date.now() + 5000));
    const sp3 = countingSpawn();
    const r3 = mk(sp3, []);
    const s3 = await r3.start(t, { port: 18203 });
    assert(s3.phase === 'running' && sp3.calls.length === 1, 'after an update of ComfyUI (main.py changed) it is started again — and runs');
    await r3.stop();
    // The user changed the launch options: a different set of options is tried again too.
    const dir2 = path.join(tmp, 'noport2');
    fakeApp(dir2, 'main.py', { without: ['--port'] });
    const t2 = { id: 'sm:np', label: 'ComfyUI', kind: 'comfy', supported: true, source: 'Stability Matrix', python: PY, launchCommand: 'main.py', extraArgs: [], dir: dir2 };
    const m = G.createLaunchMemory({ file: memFile('np2') });
    const sp4 = countingSpawn();
    await R.createSdRunner(Object.assign({ spawn: sp4, identify: identifyFor(dir2), launchMemory: m }, fast)).start(t2, { port: 18204 });
    await R.createSdRunner(Object.assign({ spawn: sp4, identify: identifyFor(dir2), launchMemory: m }, fast)).start(t2, { port: 18204 });
    await R.createSdRunner(Object.assign({ spawn: sp4, identify: identifyFor(dir2), launchMemory: m }, fast)).start(Object.assign({}, t2, { extraArgs: ['--lowvram'] }), { port: 18204 });
    assert(sp4.calls.length === 2, `same options → not again; changed launch options → tried again (${sp4.calls.length} starts for 3 presses)`);
  }
  {
    // The same refusal again after leaving the option out (it prints the same error whatever it gets): stop.
    const dir = path.join(tmp, 'same-again');
    fakeApp(dir, path.join('ComfyUI', 'main.py'), { always: 'unrecognized arguments: --lowvram' });
    const t = { id: 'portable:comfyui', label: 'ComfyUI', kind: 'comfy', supported: true, portable: true, source: 'AutoInjector', python: PY, launchCommand: path.join('ComfyUI', 'main.py'), extraArgs: ['--lowvram'], dir };
    const sp = countingSpawn(); const ev = [];
    const s = await R.createSdRunner(Object.assign({ spawn: sp, identify: identifyFor(path.join(dir, 'ComfyUI')), logger: (a, d) => ev.push([a, d]) }, fast)).start(t, { port: 18205 });
    assert(s.phase === 'failed' && s.error === 'ARGS_REJECTED' && sp.calls.length === 2 && /stopped the same way again/.test(s.message) && /--lowvram/.test(s.message), `the identical refusal again: stops after 2 starts, naming --lowvram (${sp.calls.length})`);
    assert(ev.some(([a, d]) => a === 'sd-runner-args-stopped' && d.why === 'repeated'), '…logged as sd-runner-args-stopped (repeated)');
    // An error about an option that isn't on the command line: nothing to leave out → stop at once.
    const dir2 = path.join(tmp, 'ghost');
    fakeApp(dir2, path.join('ComfyUI', 'main.py'), { always: 'unrecognized arguments: --ghost' });
    const sp2 = countingSpawn();
    const s2 = await R.createSdRunner(Object.assign({ spawn: sp2, identify: identifyFor(path.join(dir2, 'ComfyUI')) }, fast)).start(Object.assign({}, t, { dir: dir2, extraArgs: [] }), { port: 18206 });
    assert(s2.error === 'ARGS_REJECTED' && sp2.calls.length === 1 && /--ghost/.test(s2.message), 'an option AutoInjector did not pass: 1 start, stops naming it');
  }

  console.log('\n== the last output is read before the crash is judged ==');
  {
    // 'exit' before the last chunk (argparse writes the usage, then the error line): wait for 'close'.
    const spawn = () => {
      const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 77; c.kill = () => true;
      setTimeout(() => {
        c.stderr.emit('data', Buffer.from('usage: main.py [-h] [--port PORT]\n               [--front-end-version FRONT_END_VERSION] [--front-end-root FRONT_END_ROOT]\n'));
        c.emit('exit', 2, null);
        setTimeout(() => { c.stderr.emit('data', Buffer.from('main.py: error: unrecognized arguments: --windows-standalone-build\n')); c.emit('close', 2, null); }, 30);
      }, 5);
      return c;
    };
    const ev = [];
    const t = { id: 'portable:x', label: 'ComfyUI', kind: 'comfy', supported: true, portable: true, source: 'AutoInjector', python: process.execPath, launchCommand: path.join('ComfyUI', 'main.py'), extraArgs: [], dir: tmp, comfyAccepted: null };
    const r = R.createSdRunner(Object.assign({ spawn, identify: async () => null, logger: (a, d) => ev.push([a, d]) }, fast, { maxArgRetries: 0 }));
    const s = await r.start(t, { port: 18207 });
    const crash = ev.find(([a]) => a === 'sd-runner-crash');
    assert(crash && crash[1].argError === 'main.py: error: unrecognized arguments: --windows-standalone-build' && /error: unrecognized/.test(crash[1].tail), 'the "error:" line that came after "exit" is in the crash report');
    assert(s.error === 'ARGS_REJECTED', 'maxArgRetries 0: stops at once with ARGS_REJECTED');
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
