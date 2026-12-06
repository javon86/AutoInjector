'use strict';
/*
 * av-share.js — 🧑‍🎨 Back up & share: one avatar (or all of them) as a single `.avatar` file, and back in on any PC.
 *
 * A `.avatar` file is a plain zip:
 *   manifest.json                     { format: 'autoinjector.avatar', version: 1, made_at, count, avatars: [{ n, name }] }
 *   avatars/<n>/avatar.json           the avatar (av-store shape); picture paths are relative ('refs/x.png', 'renders/y.png')
 *   avatars/<n>/refs/<file>           the face references (the consent / own flags stay on each one)
 *   avatars/<n>/renders/<file>        the chosen pictures (all, none, or the ones named)
 *   avatars/<n>/poses/<file>          pose pictures of saved poses
 *   avatars/<n>/lock.json             the 🎨 character lock (sd-library), when there is one
 *   avatars/<n>/presets.json          { wardrobe, poses, places } (also inside avatar.json; kept for people who unzip it)
 *   avatars/<n>/extra/<path>          every other file in the avatar's folder (other parts' data: alive.json, alive/, …;
 *                                     keep.json as ⭐ / tags / collection only). Not: history.json, temp / hidden / runnable
 *                                     files. The avatar folder's own path in .json / .txt files becomes {{AVATAR_DIR}}.
 *
 * Import is always "import as copy": every avatar gets a NEW id, a name that is already taken gets " (copy)", the
 * consent flags come along unchanged, the places it was used in on the other PC are dropped, and nothing on this PC is
 * overwritten (a lock with the same name is saved as a new lock). Only the paths above are read from a file; anything
 * else in the zip is ignored; sizes are capped (no zip bombs, no "../" paths).
 * Pure Node (zlib); no Electron. Logs: counts and codes only.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const FORMAT = 'autoinjector.avatar';
const VERSION = 1;
const LIMITS = { entries: 5000, file: 64 * 1024 * 1024, total: 1536 * 1024 * 1024, avatars: 200 };
const MEDIA_EXT = /\.(png|jpe?g|webp)$/i;
const VIDEO_EXT = /\.(mp4|webm)$/i;

// ------------------------------------------------------------------ a small zip (deflate), enough for .avatar files
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function dosTime(d) {
  const t = ((d.getHours() << 11) | (d.getMinutes() << 5) | (Math.floor(d.getSeconds() / 2))) & 0xffff;
  const day = (((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;
  return { t, day };
}
/** entries: [{ name, data: Buffer }] → a zip Buffer (pictures are stored, text is deflated) */
function zipBuffers(entries, when = new Date()) {
  const locals = [], centrals = [];
  let offset = 0;
  const { t, day } = dosTime(when);
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data));
    const store = MEDIA_EXT.test(e.name) || VIDEO_EXT.test(e.name); // already compressed
    const body = store ? raw : zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(store ? 0 : 8, 8);
    lh.writeUInt16LE(t, 10); lh.writeUInt16LE(day, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, name, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(store ? 0 : 8, 10);
    ch.writeUInt16LE(t, 12); ch.writeUInt16LE(day, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
function zipError(code, message) { const e = new Error(message); e.code = code; return e; }
/** a zip Buffer → [{ name, data }] for the names `want(name)` accepts (sizes capped) */
function unzipBuffers(buf, want = () => true, limits = LIMITS) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw zipError('BAD_FILE', 'That is not a .avatar file.');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw zipError('BAD_FILE', 'That is not a .avatar file (it is not a zip).');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (count > limits.entries) throw zipError('TOO_BIG', 'That file has too many parts.');
  const out = [];
  let p = cdOff, total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw zipError('BAD_FILE', 'That .avatar file is damaged.');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    p += 46 + nlen + xlen + clen;
    if (!want(name)) continue;
    if (usize > limits.file) throw zipError('TOO_BIG', 'A picture in that file is too big.');
    total += usize;
    if (total > limits.total) throw zipError('TOO_BIG', 'That file is too big to bring in.');
    if (lho + 30 > buf.length || buf.readUInt32LE(lho) !== 0x04034b50) throw zipError('BAD_FILE', 'That .avatar file is damaged.');
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const body = buf.slice(start, start + csize);
    let data;
    if (method === 0) data = body;
    else if (method === 8) { try { data = zlib.inflateRawSync(body, { maxOutputLength: limits.file }); } catch (_) { throw zipError('BAD_FILE', 'That .avatar file is damaged.'); } }
    else throw zipError('BAD_FILE', 'That .avatar file uses a packing this app does not read.');
    if (data.length !== usize) throw zipError('BAD_FILE', 'That .avatar file is damaged.');
    out.push({ name, data });
  }
  return out;
}

// ------------------------------------------------------------------ helpers
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
function safeBase(p, i) { const b = path.basename(String(p || '')).replace(/[^A-Za-z0-9._-]/g, '_').slice(-100); return /^[A-Za-z0-9]/.test(b) ? b : `f${i}-${b}`.slice(0, 110); }
function slug(s) { return String(s || 'avatar').normalize('NFKD').replace(/[^A-Za-z0-9 _-]/g, '').trim().replace(/\s+/g, '-').slice(0, 40) || 'avatar'; }
function readOk(f) { try { return fs.statSync(f).isFile() ? fs.readFileSync(f) : null; } catch (_) { return null; } }
/** does the buffer look like the picture / video its name says? (the first bytes) */
function looksLike(name, buf) {
  if (!buf || buf.length < 12) return false;
  if (/\.png$/i.test(name)) return buf.readUInt32BE(0) === 0x89504e47;
  if (/\.jpe?g$/i.test(name)) return buf[0] === 0xff && buf[1] === 0xd8;
  if (/\.webp$/i.test(name)) return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  if (/\.(mp4)$/i.test(name)) return buf.toString('ascii', 4, 8) === 'ftyp';
  if (/\.(webm)$/i.test(name)) return buf.readUInt32BE(0) === 0x1a45dfa3;
  return false;
}

// ---- the avatar folder's other files (other parts keep their own data there, e.g. alive.json + alive/): they travel too
const SEG = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,119}$/;
const OWN = new Set(['avatar.json', 'history.json', 'refs', 'renders', 'poses']); // carried their own way (history: paths of this PC)
const NOT_EXTRA = /(\.tmp|\.bak|~)$|^\./i;
const RUNNABLE = /\.(exe|bat|cmd|ps1|psm1|sh|js|mjs|cjs|vbs|lnk|dll|msi|scr|com|jar|py|reg|hta)$/i;
const TEXTY = /\.(json|txt|md|srt|vtt|csv)$/i;
const DIR_TOKEN = '{{AVATAR_DIR}}';
/** every extra file under the avatar's folder → [{ rel, file }] (temporary / hidden / runnable files left out) */
function extraFiles(dir) {
  const out = [];
  const walk = (abs, rel, depth) => {
    let names = [];
    try { names = fs.readdirSync(abs, { withFileTypes: true }); } catch (_) { return; }
    for (const d of names) {
      if (!SEG.test(d.name) || NOT_EXTRA.test(d.name) || (depth === 0 && OWN.has(d.name))) continue;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) { if (depth < 5) walk(path.join(abs, d.name), r, depth + 1); }
      else if (d.isFile() && !RUNNABLE.test(d.name) && !/\.json\.\d+\./.test(d.name)) out.push({ rel: r, file: path.join(abs, d.name) });
      if (out.length > 2000) return;
    }
  };
  walk(dir, '', 0);
  return out;
}
/** the avatar folder's own path inside a text file ↔ a token (raw and JSON-escaped), so links in alive.json etc. still work after import */
function swapDir(buf, from, to) {
  let t = buf.toString('utf8');
  for (const [a, b] of [[from, to], [JSON.stringify(from).slice(1, -1), JSON.stringify(to).slice(1, -1)]]) if (a && a !== b) t = t.split(a).join(b);
  return Buffer.from(t, 'utf8');
}

/**
 * exportAvatars(store, ids, { renders: 'all'|'none'|'passed', render_ids?: [], videos?: bool, library?, to }) →
 *   { ok, file, count, pictures, bytes }. `to` is the .avatar path to write (its folder is made).
 */
function exportAvatars(store, ids, opts = {}) {
  const list = (Array.isArray(ids) ? ids : [ids]).map((id) => store.get(String(id))).filter(Boolean);
  if (!list.length) return { ok: false, error: 'NO_AVATAR', message: 'There is no avatar to back up.' };
  if (!opts.to) return { ok: false, error: 'NO_FILE', message: 'Where should the file go?' };
  const lib = opts.library || null;
  const entries = [];
  const manifest = { format: FORMAT, version: VERSION, made_at: new Date().toISOString(), count: list.length, avatars: [] };
  let pictures = 0, missing = 0;
  list.forEach((a, n) => {
    const dir = `avatars/${n}`;
    const used = new Set();
    const put = (sub, file, i) => {
      const buf = readOk(file);
      if (!buf) { missing++; return null; }
      let b = safeBase(file, i);
      while (used.has(`${sub}/${b}`)) b = `${i}-${b}`;
      used.add(`${sub}/${b}`);
      entries.push({ name: `${dir}/${sub}/${b}`, data: buf });
      pictures++;
      return `${sub}/${b}`;
    };
    const out = JSON.parse(JSON.stringify(a));
    out.look.refs = a.look.refs.map((r, i) => { const rel = put('refs', r.path, i); return rel ? Object.assign({}, r, { path: rel }) : null; }).filter(Boolean);
    const pickIds = Array.isArray(opts.render_ids) && opts.render_ids.length ? new Set(opts.render_ids.map(String)) : null;
    const mode = pickIds ? 'ids' : ['all', 'none', 'passed'].includes(opts.renders) ? opts.renders : 'all';
    out.renders = a.renders.filter((r) => (mode === 'ids' ? pickIds.has(r.id) : mode === 'none' ? false : mode === 'passed' ? !(r.same && r.same.ok === false) : true))
      .map((r, i) => {
        const rel = put('renders', r.path, i);
        if (!rel) return null;
        const o = Object.assign({}, r, { path: rel });
        delete o.url; delete o.video_url;
        if (r.video && opts.videos) { const v = put('renders', r.video, `v${i}`); if (v) o.video = v; else delete o.video; } else delete o.video;
        return o;
      }).filter(Boolean);
    out.poses = a.poses.map((p, i) => { if (!p.pose_image) return p; const rel = put('poses', p.pose_image, i); const o = Object.assign({}, p); if (rel) o.pose_image = rel; else delete o.pose_image; return o; });
    out.used_in = []; // the places on this PC mean nothing on another one
    delete out.id;
    entries.push({ name: `${dir}/avatar.json`, data: Buffer.from(JSON.stringify(out, null, 2)) });
    entries.push({ name: `${dir}/presets.json`, data: Buffer.from(JSON.stringify({ wardrobe: out.wardrobe, poses: out.poses, places: out.places }, null, 2)) });
    let lock = null;
    try { lock = a.look.lock_id && lib && typeof lib.getLock === 'function' ? lib.getLock(a.look.lock_id) : null; } catch (_) { lock = null; }
    if (lock) { const l = Object.assign({}, lock); delete l.refs; delete l.id; entries.push({ name: `${dir}/lock.json`, data: Buffer.from(JSON.stringify(l, null, 2)) }); }
    let extras = 0;
    const adir = store.dir(a.id);
    if (opts.extras !== false && adir) {
      for (const x of extraFiles(adir)) {
        let buf = readOk(x.file);
        if (!buf || buf.length > LIMITS.file) { missing++; continue; }
        if (TEXTY.test(x.rel)) buf = swapDir(buf, adir, DIR_TOKEN);
        if (x.rel === 'keep.json') { try { const k = JSON.parse(buf.toString('utf8')); buf = Buffer.from(JSON.stringify({ favorite: !!k.favorite, tags: k.tags || [], collection: k.collection || '' })); } catch (_) { continue; } }
        entries.push({ name: `${dir}/extra/${x.rel}`, data: buf });
        extras++;
      }
    }
    manifest.avatars.push({ n, name: a.name, refs: out.look.refs.length, renders: out.renders.length, lock: !!lock, extras });
  });
  entries.unshift({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) });
  const total = entries.reduce((s, e) => s + e.data.length, 0);
  if (total > LIMITS.total) return { ok: false, error: 'TOO_BIG', message: 'That is too much to put in one file — leave the pictures out, or back up fewer avatars.' };
  const buf = zipBuffers(entries);
  fs.mkdirSync(path.dirname(opts.to), { recursive: true });
  const tmp = `${opts.to}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, opts.to);
  return { ok: true, file: opts.to, count: list.length, pictures, missing, bytes: buf.length };
}

const NAME_RE = /^(manifest\.json|avatars\/(\d{1,3})\/(avatar\.json|lock\.json|presets\.json|(refs|renders|poses)\/([A-Za-z0-9][A-Za-z0-9._-]{0,119})|extra\/((?:[A-Za-z0-9][A-Za-z0-9._ -]{0,119}\/){0,5}[A-Za-z0-9][A-Za-z0-9._ -]{0,119})))$/;

/**
 * async importAvatars(buf | file, store, { library?, log? }) → { ok, count, avatars: [{ id, name, from }], skipped, notes }
 * Every avatar comes in as a NEW avatar (new id); nothing here is overwritten.
 */
async function importAvatars(input, store, opts = {}) {
  const log = opts.log || (() => {});
  let buf = input;
  if (typeof input === 'string') { try { buf = fs.readFileSync(input); } catch (_) { return { ok: false, error: 'NO_FILE', message: 'That file could not be read.' }; } }
  let parts;
  try { parts = unzipBuffers(buf, (n) => NAME_RE.test(n)); } catch (e) { return { ok: false, error: e.code || 'BAD_FILE', message: e.message }; }
  const man = parts.find((x) => x.name === 'manifest.json');
  let manifest = null;
  try { manifest = man ? JSON.parse(man.data.toString('utf8')) : null; } catch (_) { manifest = null; }
  if (!isObj(manifest) || manifest.format !== FORMAT) return { ok: false, error: 'BAD_FILE', message: 'That is not a .avatar file from this app.' };
  if (Number(manifest.version) > VERSION) return { ok: false, error: 'TOO_NEW', message: 'That file was made by a newer version of the app — update first.' };
  const byN = new Map();
  for (const p of parts) {
    const m = NAME_RE.exec(p.name);
    if (!m || m[2] == null) continue;
    if (!byN.has(m[2])) byN.set(m[2], { files: new Map() });
    const g = byN.get(m[2]);
    if (m[3] === 'avatar.json' || m[3] === 'lock.json' || m[3] === 'presets.json') g[m[3]] = p.data;
    else if (m[6]) { (g.extra = g.extra || new Map()).set(m[6], p.data); }
    else g.files.set(`${m[4]}/${m[5]}`, p.data);
  }
  if (byN.size > LIMITS.avatars) return { ok: false, error: 'TOO_BIG', message: 'That file has too many avatars.' };
  const taken = new Set(store.list().map((a) => String(a.name).toLowerCase()));
  const lib = opts.library || null;
  const out = [], notes = [];
  let skipped = 0;
  for (const [n, g] of [...byN.entries()].sort((x, y) => Number(x[0]) - Number(y[0]))) {
    let raw = null;
    try { raw = g['avatar.json'] ? JSON.parse(g['avatar.json'].toString('utf8')) : null; } catch (_) { raw = null; }
    if (!isObj(raw)) { skipped++; continue; }
    let name = String(raw.name || (raw.profile && raw.profile.identity && raw.profile.identity.name) || 'Avatar').slice(0, 110);
    while (taken.has(name.toLowerCase())) name = `${name} (copy)`.slice(0, 120);
    taken.add(name.toLowerCase());
    const c = store.create({ name, profile: raw.profile || {}, wardrobe: raw.wardrobe, places: raw.places }, { sources: isObj(raw.sources) ? raw.sources : {} });
    if (!c.ok) { skipped++; continue; }
    const id = c.avatar.id;
    const dirs = { refs: store.refsDir(id), renders: store.rendersDir(id), poses: path.join(store.dir(id), 'poses') };
    const written = new Map();
    const place = (rel) => {
      if (written.has(rel)) return written.get(rel);
      const m = /^(refs|renders|poses)\/([A-Za-z0-9][A-Za-z0-9._-]{0,119})$/.exec(String(rel || ''));
      const data = m ? g.files.get(rel) : null;
      if (!data || !(MEDIA_EXT.test(m[2]) || (m[1] === 'renders' && VIDEO_EXT.test(m[2]))) || !looksLike(m[2], data)) { written.set(rel, null); return null; }
      fs.mkdirSync(dirs[m[1]], { recursive: true });
      const to = path.join(dirs[m[1]], m[2]);
      fs.writeFileSync(to, data);
      written.set(rel, to);
      return to;
    };
    const refs = (Array.isArray(raw.look && raw.look.refs) ? raw.look.refs : []).map((r) => { const p = isObj(r) ? place(r.path) : null; return p ? Object.assign({}, r, { path: p }) : null; }).filter(Boolean);
    const renders = (Array.isArray(raw.renders) ? raw.renders : []).map((r) => {
      const p = isObj(r) ? place(r.path) : null;
      if (!p) return null;
      const o = Object.assign({}, r, { path: p });
      if (r.video) { const v = place(r.video); if (v) o.video = v; else delete o.video; }
      return o;
    }).filter(Boolean);
    const poses = (Array.isArray(raw.poses) ? raw.poses : []).map((x) => { if (!isObj(x)) return null; const o = Object.assign({}, x); if (x.pose_image) { const p = place(x.pose_image); if (p) o.pose_image = p; else delete o.pose_image; } return o; }).filter(Boolean);
    let lockId = null;
    if (g['lock.json'] && lib && typeof lib.saveLock === 'function') {
      try {
        const l = JSON.parse(g['lock.json'].toString('utf8'));
        if (isObj(l)) {
          delete l.id; // never the id of a lock on this PC
          let character = String(l.character || name).slice(0, 110);
          const exists = (nm) => { try { return !!(typeof lib.getLock === 'function' && lib.getLock(nm)); } catch (_) { return false; } };
          while (exists(character)) character = `${character} (copy)`.slice(0, 120);
          l.character = character;
          l.refs = refs.filter((r) => r.main).concat(refs.filter((r) => !r.main)).map((r) => r.path).slice(0, 6);
          const r = await lib.saveLock(l);
          lockId = (r && (r.id || (r.lock && r.lock.id))) || null;
          if (!lockId) notes.push('lock');
        }
      } catch (_) { notes.push('lock'); }
    }
    const u = store.update(id, (a) => {
      a.look = Object.assign({}, a.look, { refs, lock_id: lockId, seed: raw.look && raw.look.seed, method: raw.look && raw.look.method, checkpoint: raw.look && raw.look.checkpoint });
      a.renders = renders; a.poses = poses; a.used_in = [];
      return a;
    });
    // the other parts' files (alive.json, alive/, …): into the new avatar's folder, never over a file the import made
    let extras = 0;
    const adir = path.resolve(store.dir(id));
    for (const [rel, data] of g.extra || []) {
      const segs = rel.split('/');
      if (segs.some((x) => !SEG.test(x) || x === '..' || NOT_EXTRA.test(x)) || RUNNABLE.test(rel) || OWN.has(segs[0]) || rel === 'avatar.json') continue;
      const to = path.resolve(adir, ...segs);
      if (!to.startsWith(adir + path.sep) || fs.existsSync(to)) continue;
      try { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, TEXTY.test(rel) ? swapDir(data, DIR_TOKEN, adir) : data); extras++; } catch (_) {}
    }
    out.push({ id, name, from: Number(n), refs: refs.length, renders: renders.length, lock: !!lockId, extras, ok: !!u.ok });
  }
  log('av-share', { step: 'import', count: out.length, skipped });
  if (!out.length) return { ok: false, error: 'EMPTY', message: 'There was no avatar in that file.', skipped };
  return { ok: true, count: out.length, avatars: out, skipped, notes };
}

function defaultName(avatars) {
  const d = new Date().toISOString().slice(0, 10);
  return avatars.length === 1 ? `${slug(avatars[0].name)}-${d}.avatar` : `avatars-${avatars.length}-${d}.avatar`;
}

module.exports = { exportAvatars, importAvatars, zipBuffers, unzipBuffers, crc32, defaultName, looksLike, FORMAT, VERSION, LIMITS };
