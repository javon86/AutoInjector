'use strict';
/*
 * sd-launch-guard.js — the start options AutoInjector gives a Stable Diffusion app (ComfyUI, Forge, A1111 …),
 * checked against what that install really accepts, and a guard against crash loops.
 *
 * Why: a ComfyUI that does not know one option stops at once (Python argparse, exit code 2: "usage: main.py …"
 * then "main.py: error: unrecognized arguments: --x"), and restarting it the same way only repeats the crash.
 *
 *   parseArgparseError(text)          → null | { line, reason, args, option }   (the "error:" line, read)
 *   planDrop(argv, rejection, opts)   → { ok, argv, dropped:[{arg, withValue}], blocked, protectedArg }
 *   applyDrops(argv, drops)           → argv without those options (and their values)
 *   comfyAcceptedArgs(target)         → Set of "--names" from ComfyUI's comfy/cli_args.py, or null
 *   filterToAccepted(argv, accepted, keep) → { argv, dropped }   (ComfyUI: options it doesn't list are left out)
 *   installStamp(target)              → a short string that changes when the install is updated
 *   createLaunchMemory({ file })      → what each install rejected, remembered across app starts
 *   rejectedMessage(label, rej, opts) → { message, fix } in plain words
 *
 * argparse reasons: unknown (unrecognized arguments) · bad_value (invalid choice / invalid int value …) ·
 * missing_value (expected one argument) · conflict (not allowed with argument …) · ambiguous (could match …) ·
 * required (the following arguments are required) · other.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// "main.py: error: unrecognized arguments: --foo"  (prog can be a path; argparse prints it on its own line)
const ERR_LINE_RE = /(?:^|\s)(\S+): error: (.+)$/;
function _lines(text) { return String(text || '').split(/\r?\n|\r/).map((l) => l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim()).filter(Boolean); }
function _splitTokens(s) { return String(s || '').trim().split(/\s+/).filter(Boolean); }

/** The argparse error at the end of a program's output, read. null when there is none. */
function parseArgparseError(text) {
  const lines = _lines(text);
  let idx = -1;
  for (let i = lines.length - 1; i >= 0; i--) { if (ERR_LINE_RE.test(lines[i])) { idx = i; break; } }
  if (idx < 0) return null;
  const hasUsage = lines.some((l) => /^usage: /i.test(l));
  const m = lines[idx].match(ERR_LINE_RE);
  const msg = m[2].trim();
  const line = lines[idx].slice(0, 300);
  let r = null;
  let x;
  if ((x = msg.match(/^unrecognized arguments?: (.+)$/i))) {
    const args = _splitTokens(x[1]);
    r = { reason: 'unknown', args, option: args.find((a) => /^-/.test(a)) || args[0] || '' };
  } else if ((x = msg.match(/^ambiguous option: (\S+?)(?:=\S*)? could match (.+)$/i))) {
    r = { reason: 'ambiguous', args: [x[1]], option: x[1], matches: x[2].split(/,\s*/) };
  } else if ((x = msg.match(/^argument ([^:\s]+)(?:\/[^:\s]+)*: (.+)$/i))) {
    const option = x[1];
    const rest = x[2];
    const reason = /^expected (?:one|at least one|\d+) argument/i.test(rest) ? 'missing_value'
      : /^not allowed with argument/i.test(rest) ? 'conflict'
        : /^(invalid|ignored explicit argument)/i.test(rest) ? 'bad_value' : 'other';
    const val = rest.match(/'([^']*)'/);
    r = Object.assign({ reason, args: [option], option }, val && reason === 'bad_value' ? { value: val[1] } : {});
    if (reason === 'conflict') { const w = rest.match(/argument (\S+)/); if (w) r.with = w[1]; }
  } else if (/^the following arguments are required/i.test(msg)) {
    r = { reason: 'required', args: [], option: '' };
  } else {
    // Not argparse's own words, and no usage text: some other program's "error:" line — not ours to read.
    if (!hasUsage) return null;
    r = { reason: 'other', args: [], option: '' };
  }
  return Object.assign({ line }, r);
}

const ALWAYS_KEEP = ['--port'];
const _optName = (a) => String(a).split('=')[0];
// Does argv token `tok` mean option `opt`? (exact, --opt=value, or an argparse abbreviation of it)
function _means(tok, opt) {
  const n = _optName(tok);
  if (!/^--?[A-Za-z]/.test(n)) return false;
  return n === opt || (n.length >= 3 && opt.startsWith(n) && n.startsWith('--'));
}
// Index range [i, j) of option `opt` in argv (with its value when it has one), or null.
function _find(argv, opt, from, withValue) {
  for (let i = from; i < argv.length; i++) {
    if (!_means(argv[i], opt)) continue;
    let j = i + 1;
    if (withValue && !String(argv[i]).includes('=') && j < argv.length && !/^-/.test(String(argv[j]))) j++;
    return [i, j];
  }
  return null;
}

/**
 * What to leave out so the app accepts the rest. argv: the arguments after the Python executable.
 * opts: { start: index of the first option (after "-s main.py"), keep: options never dropped (default --port) }.
 */
function planDrop(argv, rej, opts = {}) {
  const start = opts.start || 0;
  const keep = new Set((opts.keep || ALWAYS_KEEP).concat(ALWAYS_KEEP));
  const no = (why, extra) => Object.assign({ ok: false, argv: argv.slice(), dropped: [], blocked: why }, extra || {});
  if (!rej) return no('none');
  const out = argv.slice();
  const dropped = [];
  const remove = (opt, withValue) => {
    if (keep.has(opt)) return 'kept';
    const at = _find(out, opt, start, withValue);
    if (!at) return 'absent';
    dropped.push({ arg: _optName(out[at[0]]), withValue: at[1] - at[0] > 1 });
    out.splice(at[0], at[1] - at[0]);
    return 'ok';
  };
  if (rej.reason === 'unknown') {
    // argparse lists every token it could not place ("--foo bar"): take each out, in order.
    const toks = rej.args.slice();
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k];
      if (/^-/.test(t)) {
        const name = _optName(t);
        if (keep.has(name)) return no('protected', { protectedArg: name });
        const nextIsValue = k + 1 < toks.length && !/^-/.test(toks[k + 1]) && !t.includes('=');
        const i = out.findIndex((a, n) => n >= start && a === t);
        if (i < 0) continue;
        const j = nextIsValue && out[i + 1] === toks[k + 1] ? i + 2 : i + 1;
        dropped.push({ arg: name, withValue: j - i > 1 || t.includes('=') });
        out.splice(i, j - i);
        if (j - i > 1) k++;
      } else {
        // a stray value with no option: take out exactly that token
        const i = out.findIndex((a, n) => n >= start && a === t);
        if (i < 0) continue;
        dropped.push({ arg: t, withValue: false, value: true });
        out.splice(i, 1);
      }
    }
  } else if (rej.reason === 'bad_value' || rej.reason === 'missing_value' || rej.reason === 'conflict' || rej.reason === 'ambiguous') {
    const opt = rej.option;
    if (keep.has(opt)) return no('protected', { protectedArg: opt });
    const r = remove(opt, rej.reason !== 'missing_value');
    if (r === 'kept') return no('protected', { protectedArg: opt });
  } else {
    return no(rej.reason || 'other');
  }
  if (!dropped.length) return no('not_found');
  return { ok: true, argv: out, dropped, blocked: null };
}

/** argv without the remembered options (drops: [{arg, withValue}]). Options in `keep` stay. */
function applyDrops(argv, drops, opts = {}) {
  const start = opts.start || 0;
  const keep = new Set((opts.keep || []).concat(ALWAYS_KEEP));
  let out = argv.slice();
  for (const d of Array.isArray(drops) ? drops : []) {
    if (!d || !d.arg || keep.has(d.arg)) continue;
    if (d.value) { const i = out.findIndex((a, n) => n >= start && a === d.arg); if (i >= 0) out.splice(i, 1); continue; }
    let at;
    while ((at = _find(out, d.arg, start, !!d.withValue))) out.splice(at[0], at[1] - at[0]);
  }
  return out;
}

// ------------------------------------------------------------ ComfyUI's own list of options
const ARG_RE = /add_argument\(\s*["'](--[A-Za-z0-9][A-Za-z0-9_-]*)["']((?:\s*,\s*["']--?[A-Za-z0-9][A-Za-z0-9_-]*["'])*)/g;
function _comfyRoot(t) {
  if (!t || !t.dir) return null;
  return path.dirname(path.resolve(t.dir, String(t.launchCommand || 'main.py').replace(/[\\/]+/g, path.sep)));
}
/** The options this ComfyUI's comfy/cli_args.py declares. null when it can't be read (then nothing is filtered). */
function comfyAcceptedArgs(t) {
  const root = _comfyRoot(t);
  if (!root) return null;
  let txt = '';
  try { txt = fs.readFileSync(path.join(root, 'comfy', 'cli_args.py'), 'utf8'); } catch { return null; }
  const set = new Set();
  for (const m of txt.matchAll(ARG_RE)) {
    set.add(m[1]);
    for (const a of (m[2] || '').matchAll(/["'](--?[A-Za-z0-9][A-Za-z0-9_-]*)["']/g)) set.add(a[1]);
  }
  // A file that doesn't even declare --port is not the list we think it is: trust nothing from it.
  if (!set.has('--port') || set.size < 5) return null;
  return set;
}
/** ComfyUI: leave out the options its list doesn't have (abbreviations of a listed option are fine). */
function filterToAccepted(argv, accepted, opts = {}) {
  if (!accepted) return { argv: argv.slice(), dropped: [] };
  const start = opts.start || 0;
  const keep = new Set((opts.keep || []).concat(ALWAYS_KEEP));
  const out = argv.slice(0, start);
  const dropped = [];
  for (let i = start; i < argv.length; i++) {
    const a = String(argv[i]);
    if (!/^--[A-Za-z]/.test(a)) { out.push(a); continue; }
    const n = _optName(a);
    const known = accepted.has(n) || keep.has(n) || [...accepted].filter((x) => x.startsWith(n)).length === 1;
    if (known) { out.push(a); continue; }
    const withValue = !a.includes('=') && i + 1 < argv.length && !/^-/.test(String(argv[i + 1]));
    dropped.push({ arg: n, withValue });
    if (withValue) i++;
  }
  return { argv: out, dropped };
}

// ------------------------------------------------------------ "is it still the same install?"
function _statOf(p) { try { const s = fs.statSync(p); return `${s.size}:${Math.floor(s.mtimeMs)}`; } catch { return '-'; } }
function installStamp(t) {
  if (!t) return '';
  const root = t.kind === 'comfy' ? _comfyRoot(t) : (t.dir || '');
  const files = t.kind === 'comfy'
    ? [path.join(root || '', 'main.py'), path.join(root || '', 'comfy', 'cli_args.py'), path.join(root || '', 'comfyui_version.py')]
    : [path.join(t.dir || '', t.launchCommand || 'launch.py'), path.join(t.dir || '', 'modules', 'cmd_args.py')];
  return crypto.createHash('sha1').update(files.map(_statOf).join('|')).digest('hex').slice(0, 12);
}
function argsKey(argv) { return crypto.createHash('sha1').update(JSON.stringify((argv || []).map(String))).digest('hex').slice(0, 12); }

// ------------------------------------------------------------ remembered per install
// { [targetId]: { stamp, drops:[{arg, withValue, value?}], blocked: { argsKey, line, arg, reason, at } | null } }
function createLaunchMemory(opts = {}) {
  const file = opts.file || null;
  let data = null;
  const load = () => {
    if (data) return data;
    data = {};
    if (file) { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) data = j; } catch {} }
    return data;
  };
  const save = () => {
    if (!file) return;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data, null, 1)); fs.renameSync(tmp, file); } catch {}
  };
  // The record for this target — reset when the install changed (an update may accept the option again).
  function get(t) {
    if (!t || !t.id) return { drops: [], blocked: null };
    const d = load();
    const rec = d[t.id];
    const stamp = installStamp(t);
    if (!rec || rec.stamp !== stamp) return { stamp, drops: [], blocked: null };
    return { stamp, drops: Array.isArray(rec.drops) ? rec.drops.slice() : [], blocked: rec.blocked || null };
  }
  function put(t, rec) {
    if (!t || !t.id) return;
    const d = load();
    d[t.id] = { stamp: installStamp(t), drops: (rec.drops || []).slice(0, 40), blocked: rec.blocked || null };
    save();
  }
  function addDrops(t, drops) {
    const r = get(t);
    for (const x of drops || []) if (x && x.arg && !r.drops.some((y) => y.arg === x.arg && !!y.value === !!x.value)) r.drops.push({ arg: x.arg, withValue: !!x.withValue, ...(x.value ? { value: true } : {}) });
    put(t, { drops: r.drops, blocked: null });
    return r.drops;
  }
  function block(t, b) { const r = get(t); put(t, { drops: r.drops, blocked: Object.assign({ at: Date.now() }, b) }); }
  function unblock(t) { const r = get(t); if (r.blocked) put(t, { drops: r.drops, blocked: null }); }
  function forget(t) { const d = load(); if (t && t.id && d[t.id]) { delete d[t.id]; save(); } }
  return { get, addDrops, block, unblock, forget, file };
}

// ------------------------------------------------------------ plain words
function rejectedMessage(label, rej, o = {}) {
  const app = label || 'Stable Diffusion';
  const arg = (o.arg || (rej && rej.option) || '').trim();
  const sm = o.source === 'Stability Matrix';
  const where = sm ? `In Stability Matrix open ${app}'s ⚙ Launch Options, remove or change ${arg || 'the option it named'}, then press Start again.`
    : `If you added ${arg || 'that option'} yourself, remove it. Otherwise update ${app} (its update script, or ⬇ Install Stable Diffusion again — your models are kept), then press Start again.`;
  const fix = o.kept ? `Update ${app} (its update script${sm ? ', or Update in Stability Matrix' : ', or ⬇ Install Stable Diffusion again — your models are kept'}), or use another Stable Diffusion app, then press Start again.` : where;
  let what;
  if (!rej) what = `${app} did not accept its start options`;
  else if (rej.reason === 'unknown') what = `${app} does not know the start option ${arg} (this version of ${app} doesn't have it)`;
  else if (rej.reason === 'bad_value') what = `${app} did not accept the value ${rej.value != null ? `“${rej.value}” ` : ''}for the start option ${arg}`;
  else if (rej.reason === 'missing_value') what = `${app}'s start option ${arg} needs a value and none was given`;
  else if (rej.reason === 'conflict') what = `${app}'s start option ${arg} can't be used together with ${rej.with || 'another option'}`;
  else if (rej.reason === 'ambiguous') what = `${app} could not tell which option ${arg} means`;
  else what = `${app} did not accept its start options`;
  const repeated = o.repeated ? ' It stopped the same way again after AutoInjector left that option out, so AutoInjector stopped trying.' : '';
  const kept = o.kept ? ` AutoInjector can't leave ${arg} out — it needs it to talk to ${app}.` : '';
  return { message: `${what}, so it stopped right away.${repeated}${kept}`, fix };
}

module.exports = { parseArgparseError, planDrop, applyDrops, comfyAcceptedArgs, filterToAccepted, installStamp, argsKey, createLaunchMemory, rejectedMessage, ALWAYS_KEEP };
