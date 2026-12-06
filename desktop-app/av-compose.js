'use strict';
/*
 * av-compose.js — 🗂 the pages av-sheets / av-group / av-clean draw: a printable model sheet, a picture grid (the 3×3
 * expression sheet, the outfit lookbook), a side-by-side group composite and a crop. Pure Node: it only builds
 * self-contained HTML / SVG (every picture inlined as a data: URI) that the app's own offscreen Chromium turns into a
 * PNG (render-image.js) or a PDF (render-pdf.js) — no image library, no network, scripts off.
 *
 * Also the colour palette of a reference picture (paletteFromPixels): the background is read from the border and
 * left out, the rest is bucketed and the most common, clearly different colours come back as #rrggbb.
 * Every text the user or an AI wrote is escaped (escapeHtml) before it goes into a page.
 */
const fs = require('fs');
const path = require('path');

const IMG_RE = /\.(png|jpe?g|webp)$/i;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const isFile = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } };
function escapeHtml(t) {
  return String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
const clip = (t, n) => { const s = String(t == null ? '' : t).replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

/**
 * A picture as a data: URI for a page. image = Electron's nativeImage (optional): with it big pictures are scaled
 * down (maxSide) so a page with many pictures stays small; alpha: true keeps see-through parts (PNG).
 * → 'data:…' | null (no such file / not a picture)
 */
function dataUri(p, image, o = {}) {
  if (!p || !IMG_RE.test(String(p)) || !isFile(p)) return null;
  const maxSide = o.maxSide || 900;
  try {
    if (image && typeof image.createFromPath === 'function') {
      let img = image.createFromPath(p);
      if (img && !(img.isEmpty && img.isEmpty())) {
        const sz = img.getSize();
        if (Math.max(sz.width, sz.height) > maxSide) img = img.resize(sz.width >= sz.height ? { width: maxSide, quality: 'best' } : { height: maxSide, quality: 'best' });
        const alpha = o.alpha || /\.png$/i.test(p);
        return alpha ? `data:image/png;base64,${img.toPNG().toString('base64')}` : `data:image/jpeg;base64,${img.toJPEG(88).toString('base64')}`;
      }
    }
  } catch (_) { /* fall back to the file as it is */ }
  const ext = String(p).split('.').pop().toLowerCase();
  try { return `data:${MIME[ext] || 'image/png'};base64,${fs.readFileSync(p).toString('base64')}`; } catch (_) { return null; }
}

// ------------------------------------------------------------------ colour palette
const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
const toHex = (c) => `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}`;
const dist = (a, b) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
/**
 * bmp: { width, height, data (Buffer/Uint8Array, 4 bytes a pixel), order: 'bgra' (nativeImage.toBitmap) | 'rgba' }
 * → [{ hex, share }] — up to `max` colours, most common first, the background (read from the border) left out.
 */
function paletteFromPixels(bmp, max = 6) {
  if (!bmp || !bmp.data || !bmp.width || !bmp.height) return [];
  const { width: w, height: h, data } = bmp;
  if (data.length < w * h * 4) return [];
  const bgra = bmp.order !== 'rgba';
  const px = (i) => (bgra ? [data[i + 2], data[i + 1], data[i]] : [data[i], data[i + 1], data[i + 2]]);
  const border = [];
  for (let x = 0; x < w; x++) { border.push(px(x * 4)); border.push(px(((h - 1) * w + x) * 4)); }
  for (let y = 0; y < h; y++) { border.push(px((y * w) * 4)); border.push(px((y * w + w - 1) * 4)); }
  const bg = [0, 1, 2].map((k) => border.map((c) => c[k]).sort((a, b) => a - b)[Math.floor(border.length / 2)]);
  const buckets = new Map();
  let total = 0;
  for (let i = 0; i < w * h * 4; i += 4) {
    if (data[i + 3] < 128) continue; // see-through
    const c = px(i);
    if (dist(c, bg) < 36) continue; // the plain background of a reference picture
    const key = ((c[0] >> 4) << 8) | ((c[1] >> 4) << 4) | (c[2] >> 4);
    const b = buckets.get(key) || { n: 0, r: 0, g: 0, b: 0 };
    b.n++; b.r += c[0]; b.g += c[1]; b.b += c[2];
    buckets.set(key, b);
    total++;
  }
  if (!total) return [];
  const sorted = [...buckets.values()].sort((a, b) => b.n - a.n);
  const out = [];
  for (const b of sorted) {
    const c = [b.r / b.n, b.g / b.n, b.b / b.n];
    const near = out.find((o) => dist(o.c, c) < 48);
    if (near) { near.n += b.n; continue; }
    if (out.length < max) out.push({ c, n: b.n });
  }
  return out.filter((o) => o.n / total >= 0.01).map((o) => ({ hex: toHex(o.c), share: Math.round((o.n / total) * 100) / 100 }));
}
/** The palette of the avatar's reference pictures (main first) through nativeImage. → [{hex, share}] (empty when it can't read them) */
function paletteOf(paths, image, max = 6) {
  if (!image || typeof image.createFromPath !== 'function') return [];
  const merged = new Map();
  for (const p of (paths || []).filter(isFile).slice(0, 3)) {
    try {
      let img = image.createFromPath(p);
      if (!img || (img.isEmpty && img.isEmpty())) continue;
      img = img.resize({ width: 64, quality: 'good' });
      const sz = img.getSize();
      for (const c of paletteFromPixels({ width: sz.width, height: sz.height, data: img.toBitmap(), order: 'bgra' }, max)) merged.set(c.hex, (merged.get(c.hex) || 0) + c.share);
    } catch (_) { /* skip a picture that can't be read */ }
  }
  return [...merged.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([hex, share]) => ({ hex, share: Math.round(share * 100) / 100 }));
}

// ------------------------------------------------------------------ pages
const BASE_CSS = '*{box-sizing:border-box}html,body{margin:0;padding:0}body{font-family:"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#1d1d24;background:#f6f4ef}'
  + 'h1,h2,h3,p{margin:0}.lbl{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#6b6575;font-weight:600}'
  + '.ph{background:#e6e2da;border-radius:8px;overflow:hidden;display:flex;align-items:center;justify-content:center;color:#8b8494;font-size:12px}'
  + '.ph img{width:100%;height:100%;object-fit:contain;display:block}';
const PAGE = { width: 1122, height: 793 }; // A4 landscape at 96 dpi (the PDF page); the PNG is drawn at 2×

function pic(src, alt, h, extra) {
  return `<div class="ph" style="height:${h}px;${extra || ''}">${src ? `<img src="${src}" alt="${escapeHtml(alt)}">` : `<span>${escapeHtml(alt)}</span>`}</div>`;
}
function wrap(title, css, body, o = {}) {
  const zoom = o.zoom && o.zoom !== 1 ? `html{zoom:${o.zoom}}` : '';
  const page = o.pdf ? `@page{size:${o.pageSize || 'A4'} ${o.landscape === false ? 'portrait' : 'landscape'};margin:0}` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${BASE_CSS}${zoom}${page}${css || ''}</style></head><body>${body}</body></html>`;
}

/**
 * The model sheet. m: { name, tagline, face, views: [{label, src}], expressions: [{label, src}], outfits: [{label, src, text}],
 *   palette: [{hex}], build, facts: [[label, text]], never, made } (src = data: URIs) · o: { pdf, zoom }
 */
function modelSheetHtml(m, o = {}) {
  const css = `.page{width:${PAGE.width}px;height:${PAGE.height}px;padding:22px 26px;display:grid;grid-template-columns:300px 1fr;grid-template-rows:auto 1fr auto;gap:14px 20px;overflow:hidden;page-break-after:always}`
    + '.hd{grid-column:1/3;display:flex;align-items:baseline;gap:16px;border-bottom:3px solid #1d1d24;padding-bottom:8px}.hd h1{font-size:34px;letter-spacing:-.01em}.hd p{font-size:14px;color:#4a4552}'
    + '.left{display:flex;flex-direction:column;gap:10px;min-height:0}.right{display:flex;flex-direction:column;gap:10px;min-height:0}'
    + '.row{display:flex;gap:8px}.row>div{flex:1 1 0;min-width:0;display:flex;flex-direction:column;gap:3px}.cap{font-size:11px;color:#4a4552;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    + '.sw{display:flex;gap:6px;flex-wrap:wrap}.sw div{display:flex;flex-direction:column;align-items:center;font-size:10px;color:#4a4552}.sw i{display:block;width:34px;height:34px;border-radius:6px;border:1px solid rgba(0,0,0,.15)}'
    + '.facts{font-size:12px;line-height:1.35}.facts b{display:inline-block;min-width:74px;color:#6b6575;font-weight:600}.facts div{margin-bottom:2px}'
    + '.ft{grid-column:1/3;font-size:11.5px;color:#4a4552;border-top:1px solid #c9c3b8;padding-top:6px;display:flex;justify-content:space-between;gap:20px}.ft span:first-child{flex:1 1 auto}'
    + '.empty{font-size:12px;color:#8b8494;padding:6px 0}';
  const row = (list, h, emptyText) => (list && list.length
    ? `<div class="row">${list.map((x) => `<div>${pic(x.src, x.label, h)}<div class="cap">${escapeHtml(clip(x.label, 40))}</div></div>`).join('')}</div>`
    : `<p class="empty">${escapeHtml(emptyText)}</p>`);
  const sw = (m.palette || []).length ? `<div class="sw">${m.palette.map((c) => `<div><i style="background:${/^#[0-9a-f]{6}$/i.test(c.hex) ? c.hex : '#ccc'}"></i>${escapeHtml(c.hex)}</div>`).join('')}</div>` : '<p class="empty">No palette (no reference picture to read the colours from).</p>';
  const facts = (m.facts || []).filter((f) => f && f[1]).map(([k, v]) => `<div><b>${escapeHtml(k)}</b> ${escapeHtml(clip(v, 220))}</div>`).join('');
  const body = `<div class="page"><div class="hd"><h1>${escapeHtml(clip(m.name, 60))}</h1><p>${escapeHtml(clip(m.tagline, 160))}</p></div>`
    + `<div class="left">${pic(m.face, 'No main face yet', 300)}<div class="lbl">Colour palette</div>${sw}`
    + `<div class="lbl">Height &amp; build</div><div class="facts">${escapeHtml(clip(m.build || 'Not written yet.', 240))}</div>`
    + `<div class="lbl">Key facts</div><div class="facts">${facts || '<span class="empty">Not written yet.</span>'}</div></div>`
    + `<div class="right"><div class="lbl">Turnaround</div>${row(m.views, 210, 'No turnaround views yet.')}`
    + `<div class="lbl">Expressions</div>${row((m.expressions || []).slice(0, 6), 120, 'No expressions yet (🙂 Expression sheet).')}`
    + `<div class="lbl">Outfits</div>${row((m.outfits || []).slice(0, 5), 150, 'No saved outfits yet.')}</div>`
    + `<div class="ft"><span>🔒 Never changes: ${escapeHtml(clip(m.never || '—', 300))}</span><span>${escapeHtml(m.made || '')}</span></div></div>`;
  return wrap(`${m.name} — model sheet`, css, body, o);
}

/**
 * A picture grid (the expression sheet, the lookbook). g: { title, subtitle, cells: [{src, label, sub?}], cols, cellH, note }
 * → { html, width, height } (the PNG's size at zoom 1). o: { pdf, perPage (cells a PDF page holds), zoom }
 */
function gridHtml(g, o = {}) {
  const cols = Math.max(1, Math.min(6, g.cols || 3));
  const width = o.width || 1122;
  const cellW = Math.floor((width - 52 - (cols - 1) * 12) / cols);
  const cellH = g.cellH || Math.round(cellW * 1.25);
  const cells = (g.cells || []).slice(0, 120);
  const pages = o.pdf && o.perPage ? Array.from({ length: Math.max(1, Math.ceil(cells.length / o.perPage)) }, (_, i) => cells.slice(i * o.perPage, (i + 1) * o.perPage)) : [cells];
  const css = `.page{width:${width}px;padding:22px 26px;page-break-after:always}`
    + '.hd{display:flex;align-items:baseline;gap:14px;border-bottom:3px solid #1d1d24;padding-bottom:8px;margin-bottom:14px}.hd h1{font-size:28px}.hd p{font-size:13px;color:#4a4552}'
    + `.grid{display:grid;grid-template-columns:repeat(${cols},${cellW}px);gap:12px}.cell{display:flex;flex-direction:column;gap:4px}`
    + '.cap{font-size:13px;font-weight:600;text-align:center}.sub{font-size:11px;color:#6b6575;text-align:center;overflow:hidden;max-height:30px}.note{margin-top:12px;font-size:11px;color:#6b6575}';
  const body = pages.map((list, i) => `<div class="page"><div class="hd"><h1>${escapeHtml(clip(g.title, 80))}</h1><p>${escapeHtml(clip(g.subtitle || '', 160))}${pages.length > 1 ? ` · page ${i + 1} of ${pages.length}` : ''}</p></div>`
    + `<div class="grid">${list.map((c) => `<div class="cell">${pic(c.src, c.src ? c.label : `${c.label} — no picture`, cellH)}<div class="cap">${escapeHtml(clip(c.label, 40))}</div>${c.sub ? `<div class="sub">${escapeHtml(clip(c.sub, 120))}</div>` : ''}</div>`).join('')}</div>`
    + `${g.note ? `<p class="note">${escapeHtml(clip(g.note, 300))}</p>` : ''}</div>`).join('');
  const rows = Math.max(1, Math.ceil(cells.length / cols));
  const height = 22 + 50 + rows * (cellH + 4 + 18 + (cells.some((c) => c.sub) ? 32 : 0)) + (rows - 1) * 12 + (g.note ? 30 : 0) + 26;
  return { html: wrap(g.title, css, body, o), width, height: Math.min(4096, Math.max(300, Math.ceil(height))) };
}

/** Two or more pictures side by side — a group composite (each person made on their own), said so on the picture. */
function sideBySideHtml(s, o = {}) {
  const n = Math.max(1, (s.cells || []).length);
  const width = o.width || 1600; const height = o.height || 1000;
  const css = `html,body{width:${width}px;height:${height}px;overflow:hidden;background:${/^#[0-9a-f]{6}$/i.test(s.background || '') ? s.background : '#20202a'}}`
    + `.row{display:flex;width:${width}px;height:${height - 34}px}.row div{flex:1 1 0;position:relative;overflow:hidden}.row img{width:100%;height:100%;object-fit:cover;object-position:50% 25%;display:block}`
    + '.row span{position:absolute;left:0;right:0;bottom:0;padding:6px 10px;font:600 18px "Segoe UI",Arial,sans-serif;color:#fff;background:linear-gradient(transparent,rgba(0,0,0,.6))}'
    + '.ft{height:34px;display:flex;align-items:center;padding:0 12px;font:13px "Segoe UI",Arial,sans-serif;color:#d8d4e0}';
  const body = `<div class="row">${(s.cells || []).map((c) => `<div>${c.src ? `<img src="${c.src}" alt="">` : ''}<span>${escapeHtml(clip(c.label, 40))}</span></div>`).join('')}</div>`
    + `<div class="ft">${escapeHtml(clip(s.note || `A composite: ${n} pictures side by side`, 200))}</div>`;
  return { html: wrap(s.title || 'Group', css, body), width, height };
}

/** Crop to a shape through SVG (keeps see-through parts of a cut-out): the picture covers the frame; a taller picture keeps its top (the face). */
function cropSvg(src, srcSize, w, h) {
  const taller = srcSize && srcSize.width && srcSize.height ? (srcSize.height / srcSize.width) > (h / w) : true;
  const align = taller ? 'xMidYMin' : 'xMidYMid';
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><image href="${src}" xlink:href="${src}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="${align} slice"/></svg>`;
}

/** Save a base64 picture / PDF the renderer sent back. → the path */
function saveBase64(b64, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(String(b64 || ''), 'base64'));
  return file;
}
const stamp = (t) => new Date(t || Date.now()).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');

module.exports = { escapeHtml, clip, dataUri, paletteFromPixels, paletteOf, modelSheetHtml, gridHtml, sideBySideHtml, cropSvg, saveBase64, stamp, isFile, PAGE };
