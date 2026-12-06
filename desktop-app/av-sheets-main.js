'use strict';
/*
 * av-sheets-main.js — the 🗂 Sheets & tools channels of 🧑‍🎨 Avatars (av-main.js installs it when it is in the build):
 * 🧾 model sheet, 🙂 expression sheet, 👗 lookbook (av-sheets.js), 📸 photo shoot queue (av-shoot.js), 👶🧓 life
 * stages (av-sheets.js), 👥 group scenes (av-group.js), ✂ cut-out / ⬆ upscale / 🔲 crop (av-clean.js).
 * Every picture is made through av-main's own av:render (the same face, the same-person check, the same job events);
 * the sheets are drawn by the app's offscreen page renderer (render-image.js → PNG, render-pdf.js → PDF), passed in
 * by main.js as h.renderImage / h.renderPdf; Electron's nativeImage (h.nativeImage) reads the palette colours.
 * Long ones are av-main jobs (kinds: sheet, expressions, lookbook, stages, group, cutout, upscale) → av:event.
 * AVATARS.md ("🗂 Sheets & tools") lists the channels.
 */
const path = require('path');
const sheets = require('./av-sheets');
const clean = require('./av-clean');
const group = require('./av-group');
const { createShootQueue } = require('./av-shoot');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const pick = (fn) => { try { return typeof fn === 'function' ? fn() : fn || null; } catch (_) { return null; } };

/** ctx (from av-main.installAvatars): { h, ipcMain, safe, store, need, decorate, startJob, jobReply, jobs, handlers, look, lookDeps, log, broadcast, root, NO_AVATAR } */
function install(ctx) {
  const { h, ipcMain, safe, store, need, decorate, startJob, jobReply, jobs, handlers, NO_AVATAR } = ctx;
  const log = (k, d) => ctx.log(k, d);

  // ---------------- what the parts get
  function renderer(x) { const r = pick(x); if (!r) return null; if (typeof r === 'function') return r; if (typeof r.render === 'function') return (b) => r.render(b); return null; }
  /** one picture through av:render (a job of its own, stopped with ours) → its end result */
  async function renderOne(id, opts, o = {}) {
    const fn = handlers['av:render'];
    if (typeof fn !== 'function') return { ok: false, error: 'NOT_SET_UP', message: 'Making pictures of avatars is not set up yet in this build.' };
    const r = await fn({}, Object.assign({}, opts, { id }));
    if (!r || !r.ok || !r.job) return r || { ok: false, error: 'NO_PICTURE' };
    const j = jobs.get(r.job);
    if (!j) return { ok: false, error: 'NO_JOB', message: 'The picture job went missing.' };
    const onAbort = () => { try { j.ctl.abort(); } catch (_) {} };
    if (o.signal) { if (o.signal.aborted) onAbort(); else o.signal.addEventListener('abort', onAbort, { once: true }); }
    try { return await j.promise; } finally { if (o.signal) o.signal.removeEventListener('abort', onAbort); }
  }
  function linkStage(origId, entry) {
    return store.update(origId, (a) => { a.stages = (Array.isArray(a.stages) ? a.stages : []).filter((x) => x.label !== entry.label && x.id !== entry.id).concat(entry); return a; });
  }
  const C = () => ({
    store, renderOne, linkStage, log, look: ctx.look, lookDeps: ctx.lookDeps,
    draw: renderer(h.renderImage), print: renderer(h.renderPdf), image: pick(h.nativeImage),
  });
  const shoot = createShootQueue({
    dir: path.join(ctx.root, '.shoots'), store, renderOne, log,
    isIdle: (min) => (typeof h.isIdle === 'function' ? h.isIdle(min) : true),
    broadcast: (p) => ctx.broadcast(p), tickMs: Number(process.env.AUTOINJECTOR_AV_SHOOT_TICK_MS) || 60000,
  });

  const withAvatar = (p) => need(p);
  const done = (r, id) => Object.assign({}, r, { avatar: decorate(store.get(id)) });
  /** a job for one avatar: run(c, step, signal) */
  function job(kind, p, run) {
    const a = withAvatar(p); if (!a) return NO_AVATAR;
    if ([...jobs.values()].some((j) => j.state === 'running' && j.id === a.id && j.kind === kind)) return { ok: false, error: 'BUSY', message: 'That is already being made for this avatar.' };
    const j = startJob(kind, a.id, async ({ step, signal }) => done(await run(C(), step, signal, a), a.id));
    return jobReply(j, p.wait);
  }

  // ================================================================ IPC
  // what the tools can do here (look-up): drawing / PDF, cut-out, upscale, crop shapes, group scenes, stages, shoots
  ipcMain.handle('av:tools', safe(async (p) => {
    const c = C();
    const a = p.id ? need(p) : null;
    const ids = Array.isArray(p.ids) ? p.ids.map(String) : [];
    const avs = ids.map((x) => store.get(x)).filter(Boolean);
    const [cl, gr] = await Promise.all([clean.capabilities(c.lookDeps(), c), group.capabilities(avs, c)]);
    return {
      ok: true, draw: !!c.draw, pdf: !!c.print, palette: !!(c.image && c.image.createFromPath), clean: cl, group: gr,
      expressions: sheets.EXPRESSIONS, turnaround: sheets.TURNAROUND.map((t) => ({ key: t.key, label: t.label })),
      stages: sheets.STAGE_KEYS.map((k) => ({ key: k, label: sheets.STAGES[k].label, age: sheets.STAGES[k].age })),
      stage_of: a && a.stage ? a.stage : null, stage_list: a && a.stages ? a.stages : [],
      shoots: shoot.status(a ? { id: a.id } : {}).shoots, idle_rule: { idle_only: true, idle_minutes: 10 },
    };
  }));
  // 🧾 { id, fill? (make missing turnaround views + a few expressions, default true), outfit?, wait? }
  ipcMain.handle('av:model-sheet', safe((p) => job('sheet', p, (c, step, signal, a) => sheets.modelSheet(a.id, { fill: p.fill !== false, outfit: p.outfit ? String(p.outfit) : undefined, signal }, c, step))));
  // 🙂 { id, expressions? (≤ 9), outfit?, place?, fresh?, wait? }
  ipcMain.handle('av:expressions', safe((p) => job('expressions', p, (c, step, signal, a) => sheets.expressionSheet(a.id, { expressions: Array.isArray(p.expressions) ? p.expressions : undefined, outfit: p.outfit, place: p.place, fresh: !!p.fresh, signal }, c, step))));
  // 👗 { id, outfits? (preset ids / names; none = all), pose?, place?, expression?, fresh?, wait? }
  ipcMain.handle('av:lookbook', safe((p) => job('lookbook', p, (c, step, signal, a) => sheets.lookbook(a.id, { outfits: Array.isArray(p.outfits) ? p.outfits.map(String) : undefined, pose: p.pose, place: p.place, expression: p.expression, fresh: !!p.fresh, signal }, c, step))));

  // 📸 the photo shoot queue
  ipcMain.handle('av:shoot-start', safe((p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    return shoot.start(a.id, { outfits: p.outfits, places: p.places, poses: p.poses, tries: p.tries, expression: p.expression, camera: p.camera, idle_only: p.idle_only, idle_minutes: p.idle_minutes, name: p.name });
  }));
  ipcMain.handle('av:shoot-status', safe((p) => shoot.status({ id: p.id ? String(p.id) : undefined, shoot_id: p.shoot_id ? String(p.shoot_id) : undefined })));
  // ⏹ { shoot_id, remove? (take a stopped / finished shoot off the list — its pictures stay) }
  ipcMain.handle('av:shoot-stop', safe((p) => (p.remove ? shoot.remove(String(p.shoot_id || '')) : shoot.stop(String(p.shoot_id || '')))));
  ipcMain.handle('av:shoot-resume', safe((p) => shoot.resume(String(p.shoot_id || ''), { retry_failed: !!p.retry_failed, idle_only: p.idle_only })));

  // 👶🧓 { id, stages: ['child','teen','adult','elder' | {key, age}], face_ref?, render?, preview?, again?, wait? }
  ipcMain.handle('av:life-stages', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    if (p.preview) return sheets.lifeStages(a.id, { stages: p.stages, preview: true }, C());
    return job('stages', p, async (c, step, signal) => {
      const r = await sheets.lifeStages(a.id, { stages: p.stages, face_ref: p.face_ref, render: !!p.render, again: !!p.again, signal }, c, step);
      return r;
    });
  }));

  // 👥 { ids: [2–4 avatar ids], scene, place?, style?, lighting?, aspect?, mode: auto|regional|composite, wait? }
  ipcMain.handle('av:group', safe((p) => {
    const ids = Array.isArray(p.ids) ? p.ids.map(String) : [];
    if (ids.length < 2) return { ok: false, error: 'NEED_TWO', message: 'Pick at least two avatars for a group picture.' };
    if (ids.some((x) => !store.get(x))) return NO_AVATAR;
    const j = startJob('group', ids[0], async ({ step, signal }) => {
      const r = await group.groupScene(ids, { scene: p.scene, place: p.place, style: p.style, lighting: p.lighting, aspect: p.aspect, mode: p.mode, expressions: p.expressions, outfits: p.outfits, signal }, C(), step);
      return done(r, ids[0]);
    });
    return jobReply(j, p.wait);
  }));

  // ✂ ⬆ 🔲 clean-up (a new picture next to the old one; the original is never changed)
  ipcMain.handle('av:cutout', safe((p) => job('cutout', p, (c, step, signal, a) => { step('cutting'); return clean.cutout(a.id, String(p.render_id || ''), { signal }, c); })));
  ipcMain.handle('av:upscale', safe((p) => job('upscale', p, (c, step, signal, a) => { step('upscaling'); return clean.upscale(a.id, String(p.render_id || ''), { factor: p.factor, upscaler: p.upscaler, signal }, c); })));
  ipcMain.handle('av:crop', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    return done(await clean.crop(a.id, String(p.render_id || ''), { aspect: String(p.aspect || '') }, C()), a.id);
  }));
  // 📂 open a picture or a sheet's PDF in the system viewer: { id, render_id, pdf? }
  ipcMain.handle('av:open', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const r = a.renders.find((x) => x.id === p.render_id);
    if (!r) return { ok: false, error: 'NO_RENDER', message: 'That picture was not found.' };
    const file = p.pdf ? r.path.replace(/\.[^.]+$/, '.pdf') : r.path;
    if (!require('fs').existsSync(file)) return { ok: false, error: 'NO_FILE', message: p.pdf ? 'This sheet has no PDF.' : 'The file is gone (moved or deleted?).' };
    if (typeof h.openPath !== 'function') return { ok: false, error: 'NOT_WIRED', message: 'Opening files is not available here.' };
    await h.openPath(file);
    log('av-sheets', { op: 'open', pdf: !!p.pdf });
    return { ok: true, opened: true };
  }));

  return { shoot, renderOne, channels: ['av:tools', 'av:model-sheet', 'av:expressions', 'av:lookbook', 'av:shoot-start', 'av:shoot-status', 'av:shoot-stop', 'av:shoot-resume', 'av:life-stages', 'av:group', 'av:cutout', 'av:upscale', 'av:crop', 'av:open'] };
}

const CHANNELS = Object.freeze(['av:tools', 'av:model-sheet', 'av:expressions', 'av:lookbook', 'av:shoot-start', 'av:shoot-status', 'av:shoot-stop', 'av:shoot-resume', 'av:life-stages', 'av:group', 'av:cutout', 'av:upscale', 'av:crop', 'av:open']);
module.exports = { install, CHANNELS };
