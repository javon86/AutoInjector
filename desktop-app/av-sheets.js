'use strict';
/*
 * av-sheets.js — 🗂 sheets of one avatar (the 🧑‍🎨 tab's 🗂 Sheets & tools view; channels in av-sheets-main.js):
 *   modelSheet       a printable character sheet (PNG + PDF): the main face, turnaround views, expressions, outfits,
 *                    the colour palette read from the reference pictures, height / build, key facts, the 🔒 identity
 *   expressionSheet  a 3×3 grid of emotions — every face made through av:render, so the same person
 *   lookbook         every saved outfit (or the ones picked), full body, on one page (PNG + PDF)
 *   lifeStages       the same person as a child / teen / adult / elder: new avatars linked to the original
 *                    (stage.of / stages), identity kept, the age changed honestly in the words (and said so)
 *
 * Pure Node. ctx (from av-sheets-main.js): { store, renderOne(id, opts, {signal}) → {ok, render, same} (av:render),
 * draw(body) (render-image: HTML/SVG → PNG), print(body) (render-pdf: HTML → PDF), image (Electron nativeImage, for
 * the palette and smaller pages; optional), log, now }. step(code, extra) reports progress.
 * Pictures that already fit are used again (fresh: true makes new ones). Logs: ids, counts, codes — never text.
 */
const fs = require('fs');
const path = require('path');
const C = require('./av-compose');

const TAG = 'av-sheets';
const PLAIN_PLACE = 'a plain light grey studio background';
const TURNAROUND = Object.freeze([
  { key: 'front', label: 'Front', pose: 'standing straight, facing the camera, arms relaxed at the sides' },
  { key: 'three-quarter', label: 'Three-quarter', pose: 'standing straight, body turned three-quarters to the side' },
  { key: 'side', label: 'Side', pose: 'standing straight, in side profile' },
  { key: 'back', label: 'Back', pose: 'standing straight, seen from behind' },
]);
const EXPRESSIONS = Object.freeze(['neutral', 'happy', 'sad', 'angry', 'surprised', 'afraid', 'disgusted', 'thoughtful', 'laughing']);
const SHEET_EXPRESSIONS = Object.freeze(['neutral', 'happy', 'angry', 'sad']);
const STAGES = Object.freeze({
  child: { label: 'Child', age: 8, words: 'as a child of about {age} years old — a child\'s face and body proportions, the same eye colour, skin tone and hair colour; scars or tattoos from later life are not there yet' },
  teen: { label: 'Teen', age: 15, words: 'as a teenager of about {age} years old — a teenager\'s face and build, still growing; the same eye colour, skin tone and hair colour' },
  adult: { label: 'Adult', age: 30, words: 'as an adult of about {age} years old' },
  elder: { label: 'Elder', age: 75, words: 'as an elderly person of about {age} years old — the same face aged honestly: wrinkles, greying or white hair, an older body' },
});
const STAGE_KEYS = Object.keys(STAGES);

function fail(code, message) { const e = new Error(message); e.code = code; throw e; }
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, n) => (v == null ? '' : String(v)).trim().slice(0, n || 600);
const logger = (ctx) => (d) => { try { if (ctx && typeof ctx.log === 'function') ctx.log(TAG, d); } catch (_) {} };
const nowOf = (ctx) => (ctx && typeof ctx.now === 'function' ? ctx.now() : Date.now());
const aborted = (signal) => !!(signal && signal.aborted);

function avatarOf(ctx, id) { const a = ctx.store.get(String(id || '')); if (!a) fail('NO_AVATAR', 'That avatar was not found.'); return a; }
function sheetsDir(ctx, id) { const d = path.join(ctx.store.dir(id), 'sheets'); fs.mkdirSync(d, { recursive: true }); return d; }
function needDraw(ctx) { if (!ctx || typeof ctx.draw !== 'function') fail('NO_DRAW', 'Drawing sheets needs the AutoInjector window (its built-in page renderer) — open the app and try again.'); }
const mainRefPath = (a) => { const r = a.look.refs.filter((x) => C.isFile(x.path)); const m = r.find((x) => x.main) || r[0]; return m ? m.path : null; };
const usable = (r) => r && C.isFile(r.path) && !(r.same && r.same.ok === false);
const latest = (list) => list.slice().sort((x, y) => String(y.at || '').localeCompare(String(x.at || '')))[0] || null;

/** One picture through av:render, tagged with its set. → the saved render or null (with the reason in notes) */
async function makeOne(ctx, id, opts, set, signal, notes) {
  const r = await ctx.renderOne(id, opts, { signal });
  if (!r || !r.ok || !r.render) { if (notes) notes.push((r && r.message) || 'A picture could not be made.'); return { error: (r && r.error) || 'NO_PICTURE', message: r && r.message }; }
  try { ctx.store.updateRender(id, r.render.id, { set }); } catch (_) {}
  return Object.assign({}, r.render, { set });
}
/** Draw a page to PNG (and optionally PDF) next to the avatar. → { png, pdf, warnings } */
async function drawPage(ctx, id, base, png, pdf) {
  const dir = sheetsDir(ctx, id);
  const stem = path.join(dir, `${base}-${C.stamp(nowOf(ctx))}`);
  const out = { png: null, pdf: null, warnings: [] };
  const r = await ctx.draw(Object.assign({ format: 'png' }, png));
  if (!r || !r.ok) fail((r && (r.error || r.code)) || 'DRAW_FAILED', (r && r.message) || 'The sheet could not be drawn.');
  out.png = C.saveBase64(r.imageBase64, `${stem}.png`);
  if (pdf) {
    if (typeof ctx.print !== 'function') out.warnings.push('The PDF needs the AutoInjector window — only the PNG was made.');
    else {
      const p = await ctx.print(Object.assign({ printBackground: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } }, pdf));
      if (p && p.ok) out.pdf = C.saveBase64(p.pdfBase64, `${stem}.pdf`);
      else out.warnings.push((p && p.message) || 'The PDF could not be made — the PNG is there.');
    }
  }
  return out;
}
function recordSheet(ctx, id, file, method, set, extra) {
  const s = ctx.store.addRender(id, Object.assign({ path: file, method, set }, extra || {}));
  if (!s || !s.ok) fail('NOT_SAVED', 'The sheet was drawn but could not be added to the gallery.');
  return s.render;
}

// ------------------------------------------------------------------ 🧾 the model sheet
function tagline(a) {
  const i = a.profile.identity || {};
  return [i.role, i.age ? `age ${i.age}` : '', i.pronouns, i.origin].map((x) => str(x, 80)).filter(Boolean).join(' · ');
}
function facts(a) {
  const p = a.profile; const s = p.sheet || {};
  return [
    ['Traits', (p.traits || []).slice(0, 6).join(', ')], ['Wants', s.wants], ['Fears', s.fear], ['Goals', p.goals],
    ['Hair', p.appearance.hair], ['Eyes', p.appearance.eyes], ['Marks', p.appearance.markings], ['Voice', p.voice && p.voice.register],
  ].map(([k, v]) => [k, str(v, 300)]);
}
async function modelSheet(id, o = {}, ctx, step = () => {}) {
  const log = logger(ctx); const t0 = nowOf(ctx);
  needDraw(ctx);
  let a = avatarOf(ctx, id);
  const fill = o.fill !== false; const notes = [];
  const outfit = o.outfit || (a.wardrobe[0] && a.wardrobe[0].id) || undefined;
  let made = 0;
  // turnaround: a full-body picture per view (made when missing), else the reference of that view
  const views = [];
  for (const v of TURNAROUND) {
    let r = latest(a.renders.filter((x) => x.set === 'turnaround' && x.pose === v.pose && usable(x)));
    if (!r && fill && !aborted(o.signal)) {
      step('rendering', { what: 'turnaround', n: views.length + 1, of: TURNAROUND.length });
      const m = await makeOne(ctx, id, { pose: v.pose, camera: 'full body', expression: 'neutral', place: PLAIN_PLACE, outfit }, 'turnaround', o.signal, notes);
      if (m && m.path) { r = m; made++; }
    }
    const ref = a.look.refs.find((x) => x.view === v.key && C.isFile(x.path));
    views.push({ label: v.label, src: C.dataUri(r ? r.path : ref ? ref.path : null, ctx.image, { maxSide: 700 }) });
  }
  // expressions: the latest of each (a few made when there are none)
  a = avatarOf(ctx, id);
  let exp = [];
  for (const e of EXPRESSIONS) { const r = latest(a.renders.filter((x) => x.set === 'expressions' && x.expression === e && usable(x))); if (r) exp.push({ label: e, path: r.path }); }
  if (!exp.length && fill) {
    for (const e of SHEET_EXPRESSIONS) {
      if (aborted(o.signal)) break;
      step('rendering', { what: 'expressions', n: exp.length + 1, of: SHEET_EXPRESSIONS.length });
      const m = await makeOne(ctx, id, { expression: e, camera: 'close-up of the face', place: PLAIN_PLACE }, 'expressions', o.signal, notes);
      if (m && m.path) { exp.push({ label: e, path: m.path }); made++; }
    }
  }
  if (aborted(o.signal)) fail('CANCELLED', 'Stopped.');
  exp = exp.slice(0, 6).map((x) => ({ label: x.label, src: C.dataUri(x.path, ctx.image, { maxSide: 400 }) }));
  a = avatarOf(ctx, id);
  const outfits = a.wardrobe.slice(0, 5).map((w) => { const r = latest(a.renders.filter((x) => x.outfit === w.text && usable(x) && x.set !== 'sheet')); return { label: w.name, src: r ? C.dataUri(r.path, ctx.image, { maxSide: 500 }) : null }; });
  const palette = C.paletteOf([mainRefPath(a), ...a.look.refs.map((r) => r.path)].filter(Boolean), ctx.image, 6);
  if (!palette.length) notes.push(mainRefPath(a) ? 'The colours could not be read from the reference pictures here.' : 'No reference picture yet, so no colour palette.');
  const ap = a.profile.appearance; const i = a.profile.identity;
  const m = {
    name: a.name, tagline: tagline(a), face: C.dataUri(mainRefPath(a) || (latest(a.renders.filter(usable)) || {}).path, ctx.image, { maxSide: 900 }),
    views, expressions: exp, outfits, palette,
    build: [i.age ? `Age ${str(i.age, 40)}.` : '', str(ap.physique, 300), str(ap.posture, 160), str(ap.gait, 120)].filter(Boolean).join(' '),
    facts: facts(a), never: str(a.profile.identity_text, 400), made: `Model sheet · ${new Date(nowOf(ctx)).toISOString().slice(0, 10)}`,
  };
  step('composing');
  const files = await drawPage(ctx, id, 'model-sheet', { html: C.modelSheetHtml(m, { zoom: 2 }), width: C.PAGE.width * 2, height: C.PAGE.height * 2 }, { html: C.modelSheetHtml(m, { pdf: true }), title: `${a.name} — model sheet`, pageSize: 'A4', landscape: true });
  const render = recordSheet(ctx, id, files.png, 'Model sheet', 'sheet');
  log({ op: 'model-sheet', id, made, views: views.filter((v) => v.src).length, expressions: exp.length, outfits: outfits.length, colours: palette.length, pdf: !!files.pdf, ms: nowOf(ctx) - t0 });
  return { ok: true, id, render, png: files.png, pdf: files.pdf, palette, made, notes: [...new Set([...notes, ...files.warnings])].slice(0, 8), message: `The model sheet is ready${files.pdf ? ' (PNG + PDF)' : ' (PNG)'}${made ? ` — ${made} new picture${made === 1 ? '' : 's'} made for it` : ''}.` };
}

// ------------------------------------------------------------------ 🙂 the expression sheet
async function expressionSheet(id, o = {}, ctx, step = () => {}) {
  const log = logger(ctx); const t0 = nowOf(ctx);
  needDraw(ctx);
  let a = avatarOf(ctx, id);
  const list = (Array.isArray(o.expressions) && o.expressions.length ? o.expressions : EXPRESSIONS).map((x) => str(x, 60)).filter(Boolean).slice(0, 9);
  const outfit = o.outfit ? str(o.outfit, 600) : undefined; const place = str(o.place, 600) || PLAIN_PLACE;
  const outfitText = outfit ? ((a.wardrobe.find((w) => w.id === outfit) || {}).text || outfit) : null;
  const notes = []; const cells = []; let made = 0;
  for (const [n, e] of list.entries()) {
    if (aborted(o.signal)) fail('CANCELLED', 'Stopped.');
    a = avatarOf(ctx, id);
    let r = o.fresh ? null : latest(a.renders.filter((x) => x.set === 'expressions' && x.expression === e && usable(x) && (!outfitText || x.outfit === outfitText)));
    if (!r) {
      step('rendering', { what: 'expressions', n: n + 1, of: list.length });
      const m = await makeOne(ctx, id, { expression: e, camera: 'close-up of the face', place, outfit }, 'expressions', o.signal, notes);
      if (m && m.path) { r = m; made++; }
    }
    cells.push({ label: e, src: r ? C.dataUri(r.path, ctx.image, { maxSide: 600 }) : null, render_id: r ? r.id : null });
  }
  if (!cells.some((c) => c.src)) fail((notes.length && 'NO_PICTURE') || 'NO_PICTURE', notes[0] || 'No expression could be made.');
  step('composing');
  const g = C.gridHtml({ title: `${a.name} — expressions`, subtitle: 'The same person, nine feelings', cells, cols: 3, cellH: 300, note: cells.some((c) => !c.src) ? 'A blank square: that expression could not be made this time.' : '' }, { zoom: 2 });
  const files = await drawPage(ctx, id, 'expressions', { html: g.html, width: g.width * 2, height: Math.min(4096, g.height * 2) }, null);
  const render = recordSheet(ctx, id, files.png, 'Expression sheet', 'expression-sheet');
  log({ op: 'expressions', id, made, cells: cells.length, missing: cells.filter((c) => !c.src).length, ms: nowOf(ctx) - t0 });
  return { ok: true, id, render, png: files.png, made, expressions: cells.map((c) => ({ expression: c.label, render_id: c.render_id })), notes: [...new Set(notes)].slice(0, 6), message: `The expression sheet is ready${made ? ` — ${made} new face${made === 1 ? '' : 's'}` : ''}.` };
}

// ------------------------------------------------------------------ 👗 the outfit lookbook
async function lookbook(id, o = {}, ctx, step = () => {}) {
  const log = logger(ctx); const t0 = nowOf(ctx);
  needDraw(ctx);
  let a = avatarOf(ctx, id);
  const want = Array.isArray(o.outfits) && o.outfits.length ? a.wardrobe.filter((w) => o.outfits.includes(w.id) || o.outfits.includes(w.name)) : a.wardrobe;
  if (!want.length) fail('NO_OUTFITS', 'Save an outfit first (👗 Outfits, poses, places) — the lookbook shows every saved outfit.');
  const pose = str(o.pose, 600) || 'standing, relaxed'; const place = str(o.place, 600) || PLAIN_PLACE;
  const notes = []; const cells = []; let made = 0;
  for (const [n, w] of want.slice(0, 24).entries()) {
    if (aborted(o.signal)) fail('CANCELLED', 'Stopped.');
    a = avatarOf(ctx, id);
    let r = o.fresh ? null : latest(a.renders.filter((x) => x.set === 'lookbook' && x.outfit === w.text && usable(x)));
    if (!r) {
      step('rendering', { what: 'lookbook', n: n + 1, of: Math.min(24, want.length) });
      const m = await makeOne(ctx, id, { outfit: w.id, pose, place, camera: 'full body', expression: o.expression || undefined }, 'lookbook', o.signal, notes);
      if (m && m.path) { r = m; made++; }
    }
    cells.push({ label: w.name, sub: w.text !== w.name ? w.text : '', src: r ? C.dataUri(r.path, ctx.image, { maxSide: 700 }) : null, render_id: r ? r.id : null });
  }
  if (!cells.some((c) => c.src)) fail('NO_PICTURE', notes[0] || 'No outfit picture could be made.');
  step('composing');
  const cols = cells.length > 6 ? 4 : 3;
  const g = C.gridHtml({ title: `${a.name} — lookbook`, subtitle: `${cells.length} outfit${cells.length === 1 ? '' : 's'}, the same person`, cells, cols }, {});
  const zoom = Math.max(1, Math.min(2, 4096 / g.height));
  const gp = C.gridHtml({ title: `${a.name} — lookbook`, subtitle: `${cells.length} outfit${cells.length === 1 ? '' : 's'}, the same person`, cells, cols }, { zoom });
  const pdf = C.gridHtml({ title: `${a.name} — lookbook`, subtitle: 'The same person in every outfit', cells, cols: 3, cellH: 280 }, { pdf: true, perPage: 6, width: 794, landscape: false });
  const files = await drawPage(ctx, id, 'lookbook', { html: gp.html, width: Math.round(g.width * zoom), height: Math.min(4096, Math.round(g.height * zoom)) }, { html: pdf.html, title: `${a.name} — lookbook`, pageSize: 'A4', landscape: false });
  const render = recordSheet(ctx, id, files.png, 'Lookbook', 'lookbook-sheet');
  log({ op: 'lookbook', id, made, outfits: cells.length, pdf: !!files.pdf, ms: nowOf(ctx) - t0 });
  return { ok: true, id, render, png: files.png, pdf: files.pdf, made, outfits: cells.map((c) => ({ name: c.label, render_id: c.render_id })), notes: [...new Set([...notes, ...files.warnings])].slice(0, 6), message: `The lookbook is ready${files.pdf ? ' (PNG + PDF)' : ''}${made ? ` — ${made} new picture${made === 1 ? '' : 's'}` : ''}.` };
}

// ------------------------------------------------------------------ 👶🧓 life stages
function stageWords(key, age) { return STAGES[key].words.replace(/\{age\}/g, String(age)); }
/** What a stage would change (nothing is saved). → [{ key, label, age, name, identity_text, physique }] */
function planStages(a, stages) {
  const ident = str(a.profile.identity_text, 3000);
  const out = [];
  for (const s of stages) {
    const key = isObj(s) ? s.key : s;
    if (!STAGE_KEYS.includes(key)) continue;
    const st = STAGES[key];
    const want = isObj(s) && Number.isFinite(Number(s.age)) ? Math.round(Number(s.age)) : st.age;
    const age = key === 'adult' && !(isObj(s) && s.age) && Number.isFinite(parseInt(a.profile.identity.age, 10)) ? parseInt(a.profile.identity.age, 10) : Math.max(1, Math.min(110, want));
    const words = `${a.name} ${stageWords(key, age)}`.replace(/\s+/g, ' ');
    const phys = str(a.profile.appearance.physique, 1200);
    const physique = key === 'child' ? 'a child\'s build (the grown-up build comes later)' : key === 'teen' ? `a teenager's build, still growing${phys ? ` (grown up: ${phys})` : ''}` : phys;
    out.push({ key, label: st.label, age, name: `${a.name} (${st.label.toLowerCase()})`, identity_text: `${words}.${ident ? ` Same person throughout life: ${ident}` : ''}`.slice(0, 3900), physique });
  }
  return out;
}
/**
 * New avatars for the stages (linked: variant.stage.of = original, original.stages = [{id, age, label}]).
 * o: { stages: ['child', 'teen', {key:'elder', age: 80}], face_ref (copy the original's main face picture as the starting
 * face — closest likeness, but a face model may keep the adult age; default only for 'adult'), render, preview }
 */
async function lifeStages(id, o = {}, ctx, step = () => {}) {
  const log = logger(ctx);
  const a = avatarOf(ctx, id);
  if (a.stage && a.stage.of) fail('IS_A_STAGE', 'This avatar is itself a life stage — make the stages from the original.');
  const asked = Array.isArray(o.stages) && o.stages.length ? o.stages : ['child', 'teen', 'adult', 'elder'];
  const plan = planStages(a, asked);
  if (!plan.length) fail('BAD_STAGE', `Stages: ${STAGE_KEYS.join(', ')}.`);
  if (o.preview) return { ok: true, id, preview: true, stages: plan.map((p) => ({ key: p.key, label: p.label, age: p.age, name: p.name, identity_text: p.identity_text, exists: !!(a.stages || []).find((x) => x.label === p.label) })) };
  const out = []; const notes = [];
  for (const p of plan) {
    if (aborted(o.signal)) break;
    const existing = (avatarOf(ctx, id).stages || []).find((x) => x.label === p.label && ctx.store.get(x.id));
    if (existing && !o.again) { out.push({ id: existing.id, key: p.key, label: p.label, age: existing.age, existed: true }); continue; }
    step('making', { what: 'stage', stage: p.key });
    const profile = JSON.parse(JSON.stringify(a.profile));
    profile.identity.age = String(p.age);
    profile.identity_text = p.identity_text;
    profile.appearance.physique = p.physique;
    const sources = Object.assign({}, a.sources, { 'identity.age': 'user', identity_text: 'user', 'appearance.physique': 'user' });
    const c = ctx.store.create({ name: p.name, profile, wardrobe: a.wardrobe, poses: a.poses, places: a.places, stage: { of: a.id, age: String(p.age), label: p.label } }, { sources });
    if (!c.ok) { notes.push(c.message || 'A stage could not be saved.'); continue; }
    const vid = c.avatar.id;
    const faceRef = o.face_ref === true || (o.face_ref == null && p.key === 'adult');
    const src = a.look.refs.find((r) => r.main && C.isFile(r.path)) || a.look.refs.find((r) => C.isFile(r.path));
    if (faceRef && src) {
      const to = path.join(ctx.store.refsDir(vid), `from-original${path.extname(src.path).toLowerCase() || '.png'}`);
      try { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(src.path, to); ctx.store.addRef(vid, Object.assign({ path: to, view: src.view, main: true }, src.consent ? { consent: true } : {}, src.own ? { own: true } : {})); } catch (_) { notes.push('The original\'s face picture could not be copied.'); }
    }
    const link = ctx.linkStage ? ctx.linkStage(a.id, { id: vid, age: String(p.age), label: p.label }) : null;
    if (link && link.ok === false) notes.push('The stage was made but could not be linked to the original.');
    const item = { id: vid, key: p.key, label: p.label, age: String(p.age), face_ref: !!(faceRef && src) };
    if (o.render && !aborted(o.signal)) {
      step('rendering', { what: 'stage', stage: p.key });
      const m = await makeOne(ctx, vid, { camera: 'portrait (head and shoulders)', expression: 'neutral', place: PLAIN_PLACE }, 'stage', o.signal, notes);
      if (m && m.id) item.render_id = m.id;
    }
    out.push(item);
  }
  if (out.some((x) => !x.existed && !x.face_ref)) notes.push('Without the original\'s face picture each stage starts from the words: make its reference pictures, then pick the one that looks right.');
  log({ op: 'life-stages', id, made: out.filter((x) => !x.existed).length, kept: out.filter((x) => x.existed).length, rendered: out.filter((x) => x.render_id).length });
  const madeN = out.filter((x) => !x.existed).length;
  return { ok: true, id, stages: out, notes: [...new Set(notes)].slice(0, 6), message: madeN ? `${madeN} life stage${madeN === 1 ? '' : 's'} made — each a linked avatar with the age changed in its words.` : 'Those stages are already there.' };
}

module.exports = { modelSheet, expressionSheet, lookbook, lifeStages, planStages, TURNAROUND, EXPRESSIONS, STAGES, STAGE_KEYS, PLAIN_PLACE };
