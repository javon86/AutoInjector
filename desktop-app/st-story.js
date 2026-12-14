'use strict';
/*
 * st-story.js — 🎛️ Studio: read a story the user already has, and cut it into storyboard shots. Plain Node, no
 * dependencies (the same idea as Akọwe's book_import.py, which reads with the standard library only).
 *
 *   readStory(name, bytes) → { ok, kind, title, words, chapters:[{ title, text, words }], text }
 *                          | { ok:false, error:'STORY_*', message, todo }
 *       .txt / .text       UTF-8 (with or without BOM), UTF-16 (BOM), else Windows-1252
 *       .md / .markdown    "#" headings become chapter headings
 *       .docx              word/document.xml (Heading 1/2/Title styles → headings, tracked deletions left out)
 *       .odt               content.xml (text:h → headings)
 *       .pdf               the text of the pages (FlateDecode streams, Tj / TJ / ' / " text) — a scanned PDF (a
 *                          picture of the page) has no text and is refused in plain words
 *       .doc / .rtf / .pages and anything else: refused with what to do (save it as .docx or .txt)
 *   splitChapters(blocks)  heading blocks, or lines like "Chapter 3", "CHAPTER ONE", "Prologue", "Part 2", "IV"
 *   makeShots(story, { count, style }) → [{ n, chapter, caption, prompt }]  — `count` beats spread evenly over the
 *       story (by words), the most "visual" sentence of each beat, one prompt per square frame. The cast (names
 *       that keep coming back) is added to every prompt so the frames look like one film.
 *   STYLES                 the looks the storyboard offers
 *
 * Nothing here logs and nothing here keeps the text: callers decide. Errors never contain story text.
 */
const zlib = require('zlib');
const path = require('path');

const MAX_FILE = 40 * 1024 * 1024;        // a 300 000-word .docx is about 3 MB
const MAX_UNZIPPED = 80 * 1024 * 1024;    // a zip that unpacks bigger than this is refused (zip bomb guard)
const MAX_WORDS = 400000;

const TODO_SAVE_AS = 'Open it in Word (or LibreOffice, or Google Docs) and save it as a Word file (.docx) or a text file (.txt), then try again.';
function fail(error, message, todo) { return { ok: false, error, message, todo: todo || TODO_SAVE_AS }; }

// ------------------------------------------------------------------ text helpers
const countWords = (t) => (String(t || '').match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
const clean = (t) => String(t || '').replace(/ /g, ' ').replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').trim();
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function unxml(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return Number.isFinite(n) ? String.fromCodePoint(n) : m; } catch (_) { return m; } }
    return ENT[e.toLowerCase()] != null ? ENT[e.toLowerCase()] : m;
  });
}
const CP1252 = { 0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ' };
function decodeText(buf) {
  const b = Buffer.from(buf);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3).toString('utf8');
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) { const s = Buffer.from(b.subarray(2)); s.swap16(); return s.toString('utf16le'); }
  const u = b.toString('utf8');
  if (!u.includes('�')) return u;
  let out = '';
  for (const c of b) out += c >= 0x80 && c <= 0x9f ? (CP1252[c] || '') : String.fromCharCode(c);
  return out;
}

// ------------------------------------------------------------------ a tiny zip reader (stored + deflate)
function unzip(buf) {
  const b = Buffer.from(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw Object.assign(new Error('not a zip'), { code: 'NOT_ZIP' });
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  const files = new Map();
  let total = 0;
  for (let i = 0; i < count && p + 46 <= b.length; i++) {
    if (b.readUInt32LE(p) !== 0x02014b50) break;
    const method = b.readUInt16LE(p + 10), csize = b.readUInt32LE(p + 20), usize = b.readUInt32LE(p + 24);
    const nlen = b.readUInt16LE(p + 28), xlen = b.readUInt16LE(p + 30), clen = b.readUInt16LE(p + 32), off = b.readUInt32LE(p + 42);
    const name = b.subarray(p + 46, p + 46 + nlen).toString('utf8');
    p += 46 + nlen + xlen + clen;
    files.set(name, { method, csize, usize, off });
  }
  return {
    names: () => [...files.keys()],
    read(name) {
      const f = files.get(name); if (!f) return null;
      if (f.off + 30 > b.length || b.readUInt32LE(f.off) !== 0x04034b50) throw Object.assign(new Error('bad entry'), { code: 'BAD_ZIP' });
      const start = f.off + 30 + b.readUInt16LE(f.off + 26) + b.readUInt16LE(f.off + 28);
      const data = b.subarray(start, start + f.csize);
      total += f.usize;
      if (f.usize > MAX_UNZIPPED || total > MAX_UNZIPPED) throw Object.assign(new Error('too big'), { code: 'TOO_BIG' });
      if (f.method === 0) return Buffer.from(data);
      if (f.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_UNZIPPED });
      throw Object.assign(new Error('method'), { code: 'BAD_ZIP' });
    },
  };
}

// ------------------------------------------------------------------ the readers → blocks [{ text, level }]
const HEADING_NAME = /^(?:heading\s*([1-3])|title|subtitle|überschrift\s*([1-3])|titre\s*([1-3]))$/i;
function docxStyles(z) {
  const map = {};
  let xml; try { xml = z.read('word/styles.xml'); } catch (_) { xml = null; }
  if (!xml) return map;
  const s = xml.toString('utf8');
  for (const m of s.matchAll(/<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
    const name = (m[2].match(/<w:name\b[^>]*w:val="([^"]+)"/) || [])[1] || '';
    const outline = (m[2].match(/<w:outlineLvl\b[^>]*w:val="(\d)"/) || [])[1];
    const hm = name.match(HEADING_NAME);
    if (hm) map[m[1]] = /^title$/i.test(name) ? 0 : /^subtitle$/i.test(name) ? 9 : Number(hm[1] || hm[2] || hm[3] || 1);
    else if (outline != null && Number(outline) < 3) map[m[1]] = Number(outline) + 1;
  }
  return map;
}
function readDocx(bytes) {
  const z = unzip(bytes);
  const doc = z.read('word/document.xml');
  if (!doc) return { error: fail('STORY_BAD_FILE', 'This Word file has no text in it (it may be damaged).') };
  const styles = docxStyles(z);
  const xml = doc.toString('utf8').replace(/<w:del\b[\s\S]*?<\/w:del>/g, '').replace(/<w:delText\b[\s\S]*?<\/w:delText>/g, '');
  const blocks = [];
  for (const m of xml.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)) {
    const body = m[1] || '';
    const sid = (body.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/) || [])[1];
    const outline = (body.match(/<w:outlineLvl\b[^>]*w:val="(\d)"/) || [])[1];
    let level = sid ? (styles[sid] != null ? styles[sid] : (/^title$/i.test(sid) ? 0 : HEADING_NAME.test(sid) ? Number((sid.match(/\d/) || [1])[0]) : null)) : null;
    if (!level && outline != null && Number(outline) < 3) level = Number(outline) + 1;
    // only the run text counts (w:t), plus tabs and line breaks, in document order
    let text = '';
    for (const r of body.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:(?:br|cr)\b[^>]*\/>/g)) {
      if (r[1] != null) text += r[1]; else text += /^<w:tab/.test(r[0]) ? ' ' : '\n';
    }
    const t = clean(unxml(text));
    if (!t) continue;
    if (level === 0) { blocks.push({ text: t, level: null, title: true }); continue; }
    blocks.push({ text: t, level: level && level < 9 ? level : null });
  }
  let title = '';
  try { const core = z.read('docProps/core.xml'); if (core) title = clean(unxml((core.toString('utf8').match(/<dc:title>([\s\S]*?)<\/dc:title>/) || [])[1] || '')); } catch (_) {}
  return { blocks, title };
}
function readOdt(bytes) {
  const z = unzip(bytes);
  const c = z.read('content.xml');
  if (!c) return { error: fail('STORY_BAD_FILE', 'This OpenDocument file has no text in it (it may be damaged).') };
  const xml = c.toString('utf8').replace(/<text:tracked-changes\b[\s\S]*?<\/text:tracked-changes>/g, '');
  const blocks = [];
  for (const m of xml.matchAll(/<text:(h|p)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/text:\1>)/g)) {
    const lvl = m[1] === 'h' ? Number((m[2].match(/text:outline-level="(\d)"/) || [])[1] || 1) : null;
    const t = clean(unxml(String(m[3] || '').replace(/<text:s\b[^>]*\/>/g, ' ').replace(/<text:tab\/>/g, ' ').replace(/<text:line-break\/>/g, '\n').replace(/<[^>]+>/g, '')));
    if (t) blocks.push({ text: t, level: lvl });
  }
  return { blocks, title: '' };
}
function readMarkdown(text) {
  const blocks = [];
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let para = [];
  const flush = () => { const t = clean(para.join(' ')); if (t) blocks.push({ text: t, level: null }); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const hm = l.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (hm) { flush(); blocks.push({ text: clean(hm[2]), level: Math.min(3, hm[1].length) }); continue; }
    if (/^\s*(?:=+|-+)\s*$/.test(l) && para.length === 1 && lines[i - 1].trim()) { const t = clean(para[0]); para = []; blocks.push({ text: t, level: /=/.test(l) ? 1 : 2 }); continue; }
    if (!l.trim()) { flush(); continue; }
    para.push(l.replace(/^\s*>\s?/, '').replace(/[*_`]{1,3}([^*_`]+)[*_`]{1,3}/g, '$1'));
  }
  flush();
  return { blocks, title: '' };
}
function readPlain(text) {
  const blocks = [];
  const t = String(text).replace(/\r\n?/g, '\n');
  const paras = /\n\s*\n/.test(t) ? t.split(/\n\s*\n+/) : t.split('\n');
  for (const p of paras) { const c = clean(p.replace(/\n/g, ' ')); if (c) blocks.push({ text: c, level: null }); }
  return { blocks, title: '' };
}

// PDF: the text of the page content streams. Fonts with a ToUnicode map (what Word, LibreOffice and most PDF makers
// write for embedded fonts) are decoded through it; simple fonts are read as Windows-1252. A scanned page has no text.
function pdfLiteral(s) { // the bytes of a (literal string), escapes resolved
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (s[i] !== '\\') { out.push(c & 0xff); continue; }
    const n = s[++i];
    if (n === undefined) break;
    if (n === 'n') out.push(10); else if (n === 'r') out.push(13); else if (n === 't') out.push(9); else if (n === 'b') out.push(8); else if (n === 'f') out.push(12);
    else if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(s[i + 1])) o += s[++i]; out.push(parseInt(o, 8) & 0xff); }
    else if (n === '\r') { if (s[i + 1] === '\n') i++; } else if (n === '\n') { /* line continuation */ }
    else out.push(n.charCodeAt(0) & 0xff);
  }
  return out;
}
function pdfHexBytes(h) { const x = h.replace(/[^0-9a-f]/gi, ''); const out = []; for (let i = 0; i < x.length; i += 2) out.push(parseInt((x.slice(i, i + 2) + '0').slice(0, 2), 16)); return out; }
const winAnsi = (bytes) => bytes.map((c) => (c >= 0x80 && c <= 0x9f ? CP1252[c] || '' : c === 9 || c === 10 || c === 13 || c >= 32 ? String.fromCharCode(c) : '')).join('');
function utf16be(hex) { let o = ''; for (let i = 0; i + 3 < hex.length; i += 4) o += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16)); return o; }
function parseCMap(text) {
  const map = new Map(); let width = 1;
  const cs = text.match(/begincodespacerange\s*<([0-9a-fA-F]+)>/);
  if (cs) width = Math.max(1, Math.round(cs[1].length / 2));
  for (const blk of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) { map.set(parseInt(m[1], 16), utf16be(m[2])); width = Math.max(width, Math.round(m[1].length / 2)); }
  for (const blk of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16);
      if (hi - lo > 65535) continue;
      width = Math.max(width, Math.round(m[1].length / 2));
      if (m[3] != null) { const base = m[3]; const last = parseInt(base.slice(-4), 16); for (let c = lo; c <= hi; c++) map.set(c, utf16be(base.slice(0, -4)) + String.fromCharCode(last + (c - lo))); }
      else { const arr = [...m[4].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => x[1]); for (let c = lo; c <= hi && c - lo < arr.length; c++) map.set(c, utf16be(arr[c - lo])); }
    }
  }
  return { map, width };
}
function ascii85(buf) {
  const t = Buffer.from(buf).toString('latin1').replace(/^\s*<~/, '').replace(/~>[\s\S]*$/, '').replace(/\s+/g, '');
  const out = []; let group = [];
  for (const ch of t) {
    if (ch === 'z' && !group.length) { out.push(0, 0, 0, 0); continue; }
    const c = ch.charCodeAt(0) - 33; if (c < 0 || c > 84) return null;
    group.push(c);
    if (group.length === 5) { let v = 0; for (const g of group) v = v * 85 + g; out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); group = []; }
  }
  if (group.length) { const n = group.length; while (group.length < 5) group.push(84); let v = 0; for (const g of group) v = v * 85 + g; const bytes = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]; out.push(...bytes.slice(0, n - 1)); }
  return Buffer.from(out);
}
function pdfObjects(b) {
  const s = b.toString('latin1');
  const objs = new Map(); // num → { dict, raw (latin1 text of the object), data (decoded stream Buffer|null) }
  const inflate = (data, dict) => {
    const fm = dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/);
    if (!fm) return data;
    let out = data;
    for (const f of fm[1].match(/\/\w+/g) || []) {
      if (f === '/ASCII85Decode' || f === '/A85') { out = ascii85(out); if (!out) return null; }
      else if (f === '/FlateDecode' || f === '/Fl') {
        try { out = zlib.inflateSync(out, { maxOutputLength: MAX_UNZIPPED }); } catch (_) { try { out = zlib.inflateSync(out, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: MAX_UNZIPPED }); } catch (__) { return null; } }
      } else return null; // pictures (DCT, JBIG2 …) and rare filters: not text
    }
    return out;
  };
  const re = /(\d+)\s+(\d+)\s+obj\b/g; let m;
  while ((m = re.exec(s))) {
    const num = Number(m[1]); const from = m.index + m[0].length;
    const endobj = s.indexOf('endobj', from); if (endobj < 0) break;
    let raw = s.slice(from, endobj); let data = null;
    const st = raw.search(/\bstream\r?\n/);
    if (st >= 0) {
      const dict = raw.slice(0, st);
      const ds = from + st + raw.slice(st).match(/^stream\r?\n/)[0].length;
      let de = s.indexOf('endstream', ds); if (de < 0) de = endobj;
      const lenM = dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
      const end = lenM && ds + Number(lenM[1]) <= de ? ds + Number(lenM[1]) : de;
      data = inflate(b.subarray(ds, end), dict);
      raw = dict;
      re.lastIndex = Math.max(re.lastIndex, de);
    }
    objs.set(num, { dict: raw, data });
  }
  // objects packed inside object streams (PDF 1.5+: Word and LibreOffice do this)
  for (const o of [...objs.values()]) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict) || !o.data) continue;
    const n = Number((o.dict.match(/\/N\s+(\d+)/) || [])[1] || 0), first = Number((o.dict.match(/\/First\s+(\d+)/) || [])[1] || 0);
    const t = o.data.toString('latin1'); const head = t.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) { const num = head[2 * i], off = head[2 * i + 1], next = i + 1 < n ? head[2 * i + 3] : t.length - first; if (!objs.has(num)) objs.set(num, { dict: t.slice(first + off, first + next), data: null }); }
  }
  return objs;
}
function readPdf(bytes) {
  const b = Buffer.from(bytes);
  const head = b.toString('latin1');
  if (/\/Encrypt\s/.test(head)) return { error: fail('STORY_PDF_LOCKED', 'This PDF is locked (encrypted), so its text can\'t be read.', 'Open it, print or save it as a new PDF without a password (or save it as .docx / .txt), then try again.') };
  const objs = pdfObjects(b);
  const ref = (v) => { const m = String(v || '').match(/^\s*(\d+)\s+\d+\s+R/); return m ? objs.get(Number(m[1])) : null; };
  // fonts: resource name → { cmap?, width }
  const cmapCache = new Map();
  const fontInfo = (fontObj) => {
    if (!fontObj) return null;
    const tu = (fontObj.dict.match(/\/ToUnicode\s+(\d+\s+\d+\s+R)/) || [])[1];
    if (!tu) return { cmap: null, width: /\/Identity-H|\/Identity-V/.test(fontObj.dict) ? 2 : 1 };
    if (!cmapCache.has(tu)) { const c = ref(tu); cmapCache.set(tu, c && c.data ? parseCMap(c.data.toString('latin1')) : null); }
    const cm = cmapCache.get(tu);
    return cm ? { cmap: cm.map, width: cm.width } : { cmap: null, width: 1 };
  };
  const fonts = new Map();
  for (const o of objs.values()) {
    const fm = o.dict.match(/\/Font\s*(<<[\s\S]*?>>|\d+\s+\d+\s+R)/);
    if (!fm) continue;
    let fd = fm[1];
    if (/R$/.test(fd)) { const x = ref(fd); fd = x ? x.dict : ''; }
    for (const e of fd.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+\s+\d+\s+R)/g)) if (!fonts.has(e[1])) fonts.set(e[1], fontInfo(ref(e[2])));
  }
  const decode = (bytesArr, f) => {
    if (!f || !f.cmap) return f && f.width === 2 ? '' : winAnsi(bytesArr);
    let o = '';
    for (let i = 0; i < bytesArr.length; i += f.width) { let c = 0; for (let k = 0; k < f.width; k++) c = (c << 8) | (bytesArr[i + k] || 0); const u = f.cmap.get(c); o += u != null ? u : (f.width === 1 ? winAnsi([c]) : ''); }
    return o;
  };
  // the page content streams, in page order when the page tree can be followed
  const contents = [];
  const pages = [...objs.entries()].filter(([, o]) => /\/Type\s*\/Page\b/.test(o.dict)).map(([, o]) => o);
  for (const p of pages) {
    const c = p.dict.match(/\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/);
    if (!c) continue;
    for (const r of c[1].matchAll(/(\d+\s+\d+\s+R)/g)) { const x = ref(r[1]); if (x && x.data) contents.push(x.data.toString('latin1')); }
  }
  if (!contents.length) for (const o of objs.values()) if (o.data && /\b(?:Tj|TJ)\b/.test(o.data.toString('latin1').slice(0, 200000))) contents.push(o.data.toString('latin1'));
  let text = '';
  const tokRe = /\((?:\\[\s\S]|[^\\()]|\((?:\\[\s\S]|[^\\()])*\))*\)|<<|>>|<[0-9a-fA-F\s]*>|\[|\]|-?\d*\.?\d+|\/[^\s/\[\]()<>]+|[A-Za-z'"*]+/g;
  for (const content of contents) {
    let font = null; let arr = null; let last = []; let lastName = null; let y = null;
    const nums = [];
    for (const m of content.matchAll(tokRe)) {
      const tok = m[0];
      if (tok === '[') { arr = []; continue; }
      if (tok === ']') { last = arr || []; arr = null; continue; }
      if (tok[0] === '(' || (tok[0] === '<' && tok !== '<<')) {
        const s2 = decode(tok[0] === '(' ? pdfLiteral(tok.slice(1, -1)) : pdfHexBytes(tok.slice(1, -1)), font);
        if (arr) arr.push(s2); else last = [s2];
        continue;
      }
      if (/^-?\d*\.?\d+$/.test(tok)) { if (arr) { if (Number(tok) < -180) arr.push(' '); } else { nums.push(Number(tok)); if (nums.length > 6) nums.shift(); } continue; }
      if (tok[0] === '/') { lastName = tok.slice(1); continue; }
      switch (tok) {
        case 'Tf': font = fonts.get(lastName) || null; break;
        case 'Tj': case 'TJ': text += last.join(''); last = []; break;
        case "'": case '"': text += `\n${last.join('')}`; last = []; break;
        case 'T*': text += '\n'; break;
        case 'Td': case 'TD': { const dy = nums[nums.length - 1]; if (dy) text += Math.abs(dy) > 30 ? '\n\n' : '\n'; else text += ' '; break; }
        case 'Tm': { const ny = nums[nums.length - 1]; if (y == null || Math.abs(ny - y) > 1) text += y != null && Math.abs(ny - y) > 30 ? '\n\n' : '\n'; y = ny; break; }
        case 'BT': y = null; break;
        case 'ET': text += '\n'; break;
        default: break;
      }
      nums.length = 0;
    }
    text += '\n\n\n';
  }
  // lines → paragraphs: a blank line or a short line ending a sentence closes a paragraph; "-" at a line end joins
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim());
  const paras = []; let cur = ''; let blank = 0;
  for (const l of lines) {
    if (!l) { blank++; if (cur && blank >= 1) { paras.push(cur); cur = ''; } continue; }
    blank = 0;
    if (/^(?:page\s+)?\d{1,4}(?:\s+of\s+\d+)?$/i.test(l)) continue; // a page number
    cur = cur ? (/[a-z]-$/.test(cur) ? cur.slice(0, -1) + l : `${cur} ${l}`) : l;
  }
  if (cur) paras.push(cur);
  const blocks = paras.map((p) => ({ text: clean(p), level: null })).filter((x) => x.text);
  const joined = blocks.map((x) => x.text).join(' ');
  const letters = (joined.match(/\p{L}/gu) || []).length;
  if (countWords(joined) < 20 || letters / (joined.replace(/\s/g, '').length || 1) < 0.6) {
    return { error: fail('STORY_PDF_NO_TEXT', 'I couldn\'t find readable words in this PDF — it may be scanned pages (pictures of text) or use an unusual font.', 'If you have the original Word or text file, use that. Otherwise open the PDF in Word or Google Docs (they can turn it into text), save it as .docx, then try again.') };
  }
  let title = '';
  const infoRef = (head.match(/\/Info\s+(\d+\s+\d+\s+R)/) || [])[1];
  const info = infoRef ? ref(infoRef) : null;
  for (const o of info ? [info] : []) {
    const tm = o.dict.match(/\/Title\s*(\((?:\\[\s\S]|[^\\)])*\)|<[0-9a-fA-F\s]*>)/);
    if (!tm) continue;
    const raw = tm[1][0] === '(' ? pdfLiteral(tm[1].slice(1, -1)) : pdfHexBytes(tm[1].slice(1, -1));
    title = raw[0] === 0xfe && raw[1] === 0xff ? utf16be(raw.slice(2).map((x) => x.toString(16).padStart(2, '0')).join('')) : winAnsi(raw);
    title = clean(title).replace(/^Microsoft Word - /i, '').replace(/\.(docx?|odt|txt)$/i, '');
    if (title) break;
  }
  return { blocks, title };
}

// ------------------------------------------------------------------ chapters
const NUM_WORDS = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty';
const CHAPTER_LINE = new RegExp(`^(?:(?:chapter|ch\\.|part|book|act|scene)\\s+(?:\\d+|[ivxlc]+|${NUM_WORDS})\\b.*|prologue\\b.*|epilogue\\b.*|interlude\\b.*|(?:\\d{1,3}|[IVXLC]{1,7})\\.?)$`, 'i');
function isChapterLine(t) { return t.length <= 90 && countWords(t) <= 12 && CHAPTER_LINE.test(t.trim()); }
function splitChapters(blocks, fallbackTitle) {
  blocks = blocks.slice();
  let bookTitle = '';
  const tb = blocks.findIndex((b) => b.title);
  if (tb >= 0) { bookTitle = blocks[tb].text; blocks.splice(tb, 1); }
  const heads = blocks.filter((b) => b.level);
  if (!bookTitle && heads.length >= 3 && blocks[0].level && heads.slice(1).every((b) => b.level > blocks[0].level)) { bookTitle = blocks[0].text; blocks.shift(); }
  const anyHeading = blocks.some((b) => b.level);
  const chapters = [];
  let cur = null; const front = [];
  const push = (title) => { cur = { title: title || `Part ${chapters.length + 1}`, paras: [] }; chapters.push(cur); };
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const head = anyHeading ? !!b.level && b.level <= 2 : isChapterLine(b.text);
    if (head) {
      // "Chapter One" followed by a short title line → one heading
      const nxt = blocks[i + 1];
      let title = b.text;
      if (/^(?:chapter|part)\s+\S+$/i.test(b.text) && nxt && !nxt.level && nxt.text.length < 70 && countWords(nxt.text) <= 9 && !/[.!?]$/.test(nxt.text)) { title = `${b.text}: ${nxt.text}`; i++; }
      push(title);
      continue;
    }
    if (!cur) { front.push(b.text); continue; }
    cur.paras.push(b.text);
  }
  // front matter: a long opening with no chapter yet is the story itself
  const frontIsStory = front.length && (!chapters.length || countWords(front.join(' ')) > 300);
  if (frontIsStory) chapters.unshift({ title: chapters.length ? 'Opening' : (fallbackTitle || 'The story'), paras: front });
  const out = chapters.map((c) => ({ title: clean(c.title).slice(0, 160), text: c.paras.join('\n\n'), words: countWords(c.paras.join(' ')) })).filter((c) => c.words > 0);
  return { chapters: out, front: frontIsStory ? [] : front, bookTitle };
}

function kindOf(name, bytes) {
  const low = String(name || '').toLowerCase();
  const b = Buffer.from(bytes.subarray ? bytes.subarray(0, 8) : bytes);
  if (b.subarray(0, 5).toString('latin1') === '%PDF-' || low.endsWith('.pdf')) return 'pdf';
  if (low.endsWith('.docx')) return 'docx';
  if (low.endsWith('.odt')) return 'odt';
  if (/\.(md|markdown)$/.test(low)) return 'md';
  if (/\.(txt|text|fountain)$/.test(low)) return 'txt';
  if (/\.(doc|rtf|pages|wps|epub|mobi)$/.test(low)) return 'unsupported';
  if (b[0] === 0x50 && b[1] === 0x4b) return 'docx'; // a zip with no extension: try Word
  if (b.includes(0)) return b[0] === 0xff || b[0] === 0xfe ? 'txt' : 'unsupported';
  return 'txt';
}
const KIND_LABEL = { pdf: 'PDF', docx: 'Word document', odt: 'OpenDocument', md: 'Markdown', txt: 'text file' };

function readStory(name, bytes) {
  try {
    if (!bytes || !bytes.length) return fail('STORY_EMPTY', 'That file is empty.', 'Pick the file that has your story in it.');
    if (bytes.length > MAX_FILE) return fail('STORY_TOO_BIG', `That file is too big (${Math.round(bytes.length / 1048576)} MB; 40 MB at most).`, 'Save just the story text as a .docx or .txt file, then try again.');
    const kind = kindOf(name, bytes);
    const ext = path.extname(String(name || '')).toLowerCase() || 'this kind of file';
    if (kind === 'unsupported') return fail('STORY_UNKNOWN_KIND', `I can't read ${ext} files yet.`, `${TODO_SAVE_AS} PDF, .odt and .md work too.`);
    let r;
    if (kind === 'docx' || kind === 'odt') {
      try { r = kind === 'docx' ? readDocx(bytes) : readOdt(bytes); }
      catch (e) { return e && e.code === 'TOO_BIG' ? fail('STORY_TOO_BIG', 'That file unpacks to something far too big to be a story.', 'Save just the story as a new .docx or .txt file.') : fail('STORY_BAD_FILE', `This ${KIND_LABEL[kind]} looks damaged, or isn't really a ${ext} file.`); }
    } else if (kind === 'pdf') r = readPdf(bytes);
    else { const t = decodeText(bytes); r = kind === 'md' ? readMarkdown(t) : readPlain(t); }
    if (r.error) return r.error;
    const fileTitle = path.basename(String(name || 'Story'), path.extname(String(name || ''))).replace(/[_]+/g, ' ').trim();
    const { chapters, front, bookTitle } = splitChapters(r.blocks, r.title || fileTitle);
    const text = chapters.map((c) => c.text).join('\n\n');
    const words = countWords(text);
    if (!words) return fail('STORY_NO_TEXT', 'I couldn\'t find any story text in that file.', 'Check it is the right file. If it is, save it again as .docx or .txt and try again.');
    if (words > MAX_WORDS) return fail('STORY_TOO_BIG', `That story is very long (${words.toLocaleString('en')} words; ${MAX_WORDS.toLocaleString('en')} at most).`, 'Bring in one book or part at a time.');
    let title = r.title || bookTitle || '';
    if (!title && front.length && countWords(front[0]) <= 12) title = front[0];
    if (!title) title = fileTitle || 'Untitled story';
    return { ok: true, kind, kindLabel: KIND_LABEL[kind], title: clean(title).slice(0, 200), words, chapters, text };
  } catch (e) {
    return fail('STORY_READ_ERROR', 'Something went wrong while reading that file.', 'Try again. If it keeps happening, save it as .docx or .txt and bring that in.');
  }
}

// ------------------------------------------------------------------ storyboard shots
const STYLES = {
  cinematic: { label: '🎬 Film still', words: 'cinematic film still, dramatic lighting, shallow depth of field, rich color grade' },
  storybook: { label: '📕 Storybook', words: 'storybook illustration, soft painterly colors, warm and detailed' },
  anime: { label: '✨ Anime', words: 'anime key frame, clean line art, vivid colors, detailed background' },
  comic: { label: '💥 Comic', words: 'comic book panel, bold ink lines, flat colors, dynamic angle' },
  watercolor: { label: '🖌 Watercolor', words: 'loose watercolor painting, soft edges, paper texture' },
  photo: { label: '📷 Photo-real', words: 'photorealistic, natural light, 35mm photo, highly detailed' },
  sketch: { label: '✏ Pencil sketch', words: 'storyboard pencil sketch, grayscale, rough lines, clear staging' },
};
const VISUAL = /\b(?:light|dark|shadow|sun|moon|star|sky|sea|ocean|wave|shore|beach|river|rain|snow|storm|fog|mist|wind|fire|flame|smoke|lamp|lantern|candle|window|door|stair|tower|lighthouse|castle|house|room|hall|street|road|city|forest|tree|mountain|hill|field|garden|ship|boat|car|train|horse|sword|gun|blood|face|eyes|hand|hands|hair|coat|dress|mask|ran|run|running|fell|jumped|stood|walked|climbed|turned|looked|stared|smiled|screamed|cried|held|reached|opened|burst|kneel|knelt|danced|fought|kissed|red|blue|green|gold|golden|silver|black|white|grey|gray|bright|glow|glowing|shining)\b/gi;
const COMMON_CAPS = new Set('The A An And But Or If When Then He She It They We You I His Her Their Our My Your This That These Those There Here What Who Why How Where Chapter Part Mr Mrs Ms Dr Sir Lady Lord Yes No Oh God Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September October November December English'.split(' '));

function sentencesOf(text) {
  return String(text || '').replace(/\s+/g, ' ').match(/[^.!?…]+(?:[.!?…]+["”’)]*|$)/g) || [];
}
/** The names that keep coming back (capitalised words not at the start of a sentence), most frequent first. */
function castOf(text, max = 3) {
  const counts = new Map(); const mid = new Set();
  for (const s of sentencesOf(text)) {
    const words = s.trim().split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      const w = words[i].replace(/^[“"‘'(]+|[”"’'),.;:!?]+$/g, '').replace(/['’]s$/, '');
      if (!/^\p{Lu}[\p{Ll}]{2,}$/u.test(w) || COMMON_CAPS.has(w)) continue;
      counts.set(w, (counts.get(w) || 0) + 1);
      if (i > 0 && !/[“"‘']$/.test(words[i - 1])) mid.add(w);
    }
  }
  return [...counts.entries()].filter(([w, n]) => n >= 2 && mid.has(w)).sort((a, b) => b[1] - a[1]).slice(0, max).map(([w]) => w);
}
function visualScore(s) {
  const v = (s.match(VISUAL) || []).length;
  const dialog = /["“”]/.test(s) ? 1 : 0;
  const len = s.length;
  return v * 2 - dialog + (len > 40 && len < 260 ? 1 : -1);
}
function makeShots(story, opts = {}) {
  const count = Math.max(1, Math.min(24, Number(opts.count) || 9));
  const style = STYLES[opts.style] || STYLES.cinematic;
  const chapters = (story && story.chapters) || [];
  // every sentence with its chapter, in order
  const all = [];
  chapters.forEach((c, ci) => { for (const s of sentencesOf(c.text)) { const t = s.trim(); if (countWords(t) >= 4) all.push({ t, ci }); } });
  if (!all.length) return [];
  const cast = castOf(chapters.map((c) => c.text).join('\n'));
  const castWords = cast.length ? `recurring characters: ${cast.join(', ')}` : '';
  const shots = [];
  const per = all.length / count;
  for (let n = 0; n < count && n < all.length; n++) {
    const slice = all.slice(Math.floor(n * per), Math.max(Math.floor(n * per) + 1, Math.floor((n + 1) * per)));
    let best = slice[0];
    for (const x of slice) if (visualScore(x.t) > visualScore(best.t)) best = x;
    const caption = best.t.replace(/\s+/g, ' ').slice(0, 240);
    const scene = caption.replace(/["“”]/g, '').replace(/\s+/g, ' ').replace(/[.!?…,;:\s]+$/, '').slice(0, 220);
    const prompt = [scene, style.words, 'square composition, one clear moment', castWords].filter(Boolean).join(', ');
    shots.push({ n: n + 1, chapter: chapters[best.ci] ? chapters[best.ci].title : '', caption, prompt: prompt.slice(0, 900) });
  }
  return shots;
}

module.exports = { readStory, splitChapters, makeShots, castOf, sentencesOf, unzip, decodeText, countWords, STYLES, MAX_FILE };
