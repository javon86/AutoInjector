'use strict';
/*
 * av-keep.js — 🧑‍🎨 keeping avatars: update everywhere, history & undo, the consistency check, back up & share,
 * library tools. av-main.js installs it (install(ctx)) after its own channels; AVATARS.md "Agent keep" lists them.
 *
 *   🔄 Update everywhere   a change to the name / 🔒 identity / locked appearance / main face of an avatar that is used
 *                          somewhere marks it "places to update"; av:places lists each place (📖 book character + art,
 *                          📺 YouTube host, the 🎨 character lock) with what would change (av-use's preview), and
 *                          av:update-places updates the ticked ones (diffs only when ticked) and re-renders chosen pictures.
 *   🕘 History & undo      every profile / look / preset change keeps a snapshot (<avatar>/history.json, newest 100):
 *                          what changed (before → after) and who wrote it (you / which AI / the app); restore any version.
 *   🩺 Consistency check   av-check.js rules + one AI (+ the linked book's canon) → a plain list; fix (one click, the
 *                          new words credited to whoever wrote them) or ignore.
 *   📦 Back up & share     av-share.js: export one or all as a .avatar file; import as a copy.
 *   📚 Library tools       ⭐ favourites, tags, collections (<avatar>/keep.json), search + sort + filter (av:library),
 *                          gallery filters (av:gallery), delete pictures / keep the best (av:render-remove).
 *
 * The extra per-avatar state lives in <avatar>/keep.json so avatar.json keeps its shape. Logs: ids, codes, counts.
 */
const fs = require('fs');
const path = require('path');
const storeLib = require('./av-store');
const checkLib = require('./av-check');
const shareLib = require('./av-share');

const HISTORY_MAX = 100;
const LOCKED = storeLib.FIELDS.filter((f) => f.locked === true).map((f) => f.path);
const IDENTITY_PATHS = ['identity.name', 'identity_text', ...LOCKED];
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const short = (v, n = 300) => { const t = Array.isArray(v) ? v.map((x) => (isObj(x) ? [x.with, x.tension, x.history].filter(Boolean).join(' — ') : x)).join('; ') : v == null ? '' : String(v); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const WHO = Object.assign({ app: 'the app', restore: 'you (restored)', book: 'the book' }, storeLib.WHO_LABEL);

function readJson(f) { try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); return v; } catch (_) { return null; } }
function writeJson(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); }

// ------------------------------------------------------------------ what a snapshot / a change is
function snapshot(a) {
  return {
    name: a.name, profile: a.profile, sources: a.sources,
    look: { refs: a.look.refs.map((r) => ({ path: r.path, view: r.view, main: r.main, consent: r.consent, own: r.own })), lock_id: a.look.lock_id, seed: a.look.seed },
    wardrobe: a.wardrobe, poses: a.poses, places: a.places,
  };
}
const mainRefs = (look) => (look && Array.isArray(look.refs) ? look.refs : []).filter((r) => r.main).map((r) => `${r.view}:${r.path}`).sort();
/** before / after avatar → [{ path, label, before, after, who }] of what the history keeps (not renders / used_in / method) */
function diff(prev, next) {
  const out = [];
  if (!prev) return out;
  if (prev.name !== next.name) out.push({ path: 'name', label: 'Name', before: short(prev.name), after: short(next.name), who: 'user' });
  for (const f of storeLib.FIELDS) {
    const a = storeLib.getPath(prev.profile, f.path), b = storeLib.getPath(next.profile, f.path);
    if (same(a, b)) continue;
    out.push({ path: f.path, label: f.label, before: short(a), after: short(b), who: (next.sources && next.sources[f.path]) || 'user' });
  }
  const pl = prev.look || {}, nl = next.look || {};
  if (!same(mainRefs(pl), mainRefs(nl))) out.push({ path: 'look.main', label: 'Main face picture', before: mainRefs(pl).map((x) => path.basename(x.split(':').slice(1).join(':'))).join(', '), after: mainRefs(nl).map((x) => path.basename(x.split(':').slice(1).join(':'))).join(', '), who: 'user' });
  const rp = (l) => (l.refs || []).map((r) => r.path).sort();
  if (!same(rp(pl), rp(nl))) out.push({ path: 'look.refs', label: 'Reference pictures', before: `${(pl.refs || []).length}`, after: `${(nl.refs || []).length}`, who: (nl.refs || []).length > (pl.refs || []).length ? 'app' : 'user' });
  if ((pl.lock_id || null) !== (nl.lock_id || null)) out.push({ path: 'look.lock_id', label: '🎨 Character lock', before: short(pl.lock_id), after: short(nl.lock_id), who: 'app' });
  if ((pl.seed == null ? null : pl.seed) !== (nl.seed == null ? null : nl.seed)) out.push({ path: 'look.seed', label: 'Seed', before: short(pl.seed), after: short(nl.seed), who: 'user' });
  for (const k of storeLib.PRESET_KINDS) {
    if (same(prev[k], next[k])) continue;
    out.push({ path: k, label: { wardrobe: 'Outfits', poses: 'Poses', places: 'Places' }[k], before: (prev[k] || []).map((x) => x.name).join(', '), after: (next[k] || []).map((x) => x.name).join(', '), who: 'user' });
  }
  return out;
}
/** what changed about who the avatar IS (so the places it is used show the old one) */
function identityWhy(changes) {
  const why = new Set();
  for (const c of changes) {
    if (c.path === 'name' || c.path === 'identity.name') why.add('name');
    else if (c.path === 'identity_text') why.add('identity');
    else if (LOCKED.includes(c.path)) why.add('appearance');
    else if (c.path === 'look.main') why.add('face');
  }
  return [...why];
}

// ------------------------------------------------------------------ the library (pure, for tests)
function textOf(a) { return [a.name, ...Object.values(storeLib.flatten(a.profile)).map((v) => short(v, 2000))].join(' \n ').toLowerCase(); }
function libraryView(avatars, metaOf, q = {}) {
  const words = String(q.q || q.search || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  const tag = String(q.tag || '').trim().toLowerCase(), coll = String(q.collection || '').trim();
  let rows = avatars.map((a) => ({ a, m: metaOf(a.id) }));
  if (q.favorites) rows = rows.filter((r) => r.m.favorite);
  if (tag) rows = rows.filter((r) => r.m.tags.some((t) => t.toLowerCase() === tag));
  if (coll) rows = rows.filter((r) => (coll === '(none)' ? !r.m.collection : r.m.collection === coll));
  if (words.length) rows = rows.filter((r) => { const t = `${textOf(r.a)} ${r.m.tags.join(' ')} ${r.m.collection}`.toLowerCase(); return words.every((w) => t.includes(w)); });
  const sort = ['updated', 'name', 'created', 'renders', 'favorites'].includes(q.sort) ? q.sort : 'updated';
  const cmp = {
    updated: (x, y) => String(y.a.updated_at || '').localeCompare(String(x.a.updated_at || '')),
    created: (x, y) => String(y.a.created_at || '').localeCompare(String(x.a.created_at || '')),
    name: (x, y) => String(x.a.name).localeCompare(String(y.a.name), undefined, { sensitivity: 'base' }),
    renders: (x, y) => y.a.renders.length - x.a.renders.length,
  };
  rows.sort((x, y) => (sort === 'favorites' || q.favorites_first ? (y.m.favorite ? 1 : 0) - (x.m.favorite ? 1 : 0) : 0) || (cmp[sort] || cmp.updated)(x, y));
  const all = avatars.map((a) => metaOf(a.id));
  return {
    rows, sort,
    tags: [...new Set(all.flatMap((m) => m.tags))].sort((x, y) => x.localeCompare(y)),
    collections: [...new Set(all.map((m) => m.collection).filter(Boolean))].sort((x, y) => x.localeCompare(y)),
    favorites: all.filter((m) => m.favorite).length,
  };
}
/** the renders of an avatar that pass the filters: { outfit, pose, place, text, min_score, passed, from, to, sort } */
function galleryFilter(renders, q = {}) {
  const has = (v, w) => !w || String(v || '').toLowerCase().includes(String(w).toLowerCase());
  let out = (Array.isArray(renders) ? renders : []).filter((r) => has(r.outfit, q.outfit) && has(r.pose, q.pose) && has(r.place, q.place)
    && (!q.text || has([r.outfit, r.pose, r.place, r.expression, r.camera, r.style].join(' '), q.text)));
  const min = q.min_score != null && q.min_score !== '' ? Number(q.min_score) : null;
  if (min != null && Number.isFinite(min)) out = out.filter((r) => r.same && r.same.score != null && r.same.score >= (min > 1 ? min / 100 : min)); // "couldn't check" is not a score
  if (q.passed) out = out.filter((r) => r.same && r.same.ok === true);
  if (q.from) out = out.filter((r) => String(r.at || '') >= String(q.from));
  if (q.to) out = out.filter((r) => String(r.at || '').slice(0, String(q.to).length) <= String(q.to));
  const sort = q.sort === 'oldest' ? 'oldest' : q.sort === 'score' ? 'score' : 'newest';
  out = out.slice();
  if (sort === 'newest') out.sort((x, y) => String(y.at || '').localeCompare(String(x.at || '')));
  else if (sort === 'oldest') out.sort((x, y) => String(x.at || '').localeCompare(String(y.at || '')));
  else out.sort((x, y) => (y.same && y.same.score != null ? y.same.score : -1) - (x.same && x.same.score != null ? x.same.score : -1));
  return out;
}
/** keep the best `keep` of the scored pictures among `renders`; → the ids to remove (unscored ones are never removed) */
function keepBest(renders, keep) {
  const scored = renders.filter((r) => r.same && r.same.score != null).sort((x, y) => y.same.score - x.same.score);
  return scored.slice(Math.max(1, Number(keep) || 1)).map((r) => r.id);
}
/** used_in book ref → { pid, branch, rid } ('pid/rid' from av-main, 'pid/branch/rid' from av-use) */
function bookRef(ref) {
  const parts = String(ref || '').split('/');
  if (parts.length >= 3) return { pid: parts[0], branch: parts[1] || 'main', rid: parts.slice(2).join('/') };
  return { pid: parts[0], branch: 'main', rid: parts[1] || undefined };
}

// ------------------------------------------------------------------ install
function install(ctx) {
  const { ipcMain, store, decorate, startJob, jobReply, log, safe, need, NO_AVATAR } = ctx;
  const root = store.root;
  const keepFile = (id) => path.join(store.dir(id), 'keep.json');
  const histFile = (id) => path.join(store.dir(id), 'history.json');
  function meta(id) {
    const m = (store.dir(id) && readJson(keepFile(id))) || {};
    return {
      favorite: !!m.favorite, tags: Array.isArray(m.tags) ? m.tags.map(String).slice(0, 30) : [], collection: typeof m.collection === 'string' ? m.collection : '',
      pending: isObj(m.pending) ? m.pending : null, ignored: Array.isArray(m.ignored) ? m.ignored.map(String) : [], check: isObj(m.check) ? m.check : null,
    };
  }
  function setMeta(id, patch) { const m = Object.assign(meta(id), patch); writeJson(keepFile(id), m); return m; }
  const history = (id) => { const h = store.dir(id) ? readJson(histFile(id)) : null; return Array.isArray(h) ? h : []; };
  let whoNext = null; // 'restore' while a restore writes

  // every write: a history entry (+ "places to update" when who the avatar is changed and it is used somewhere)
  store.onWrite((prev, next) => {
    if (!prev || !next || !store.dir(next.id)) return;
    const changes = diff(prev, next);
    if (!changes.length) return;
    if (whoNext) for (const c of changes) c.who = whoNext;
    const h = history(next.id);
    if (!h.length) h.push({ v: 0, at: prev.updated_at || prev.created_at || new Date().toISOString(), by: [], changes: [], snapshot: snapshot(prev), first: true });
    h.push({ v: h[h.length - 1].v + 1, at: next.updated_at, by: [...new Set(changes.map((c) => c.who))], changes, snapshot: snapshot(next), restored: whoNext === 'restore' ? true : undefined });
    while (h.length > HISTORY_MAX) h.splice(h[0].first && h.length > 1 ? 1 : 0, 1); // the very first version stays
    try { writeJson(histFile(next.id), h); } catch (_) { log('av-keep', { step: 'history', outcome: 'error', severity: 'warn' }); }
    const why = identityWhy(changes);
    if (why.length && next.used_in.length) {
      const m = meta(next.id);
      const all = [...new Set([...(m.pending ? m.pending.why : []), ...why])];
      try { setMeta(next.id, { pending: { why: all, at: next.updated_at } }); } catch (_) {}
      ctx.broadcast({ type: 'places', id: next.id, why: all });
    }
  });

  const decorated = (id) => decorate(store.get(id));
  const fail = (error, message, extra) => Object.assign({ ok: false, error, message }, extra || {});

  // ================================================================ 🔄 update everywhere
  const WHY_WORDS = { name: 'the name', identity: 'what never changes', appearance: 'the face or body', face: 'the main face picture' };
  async function placesOf(a, withPreview) {
    const U = ctx.use();
    const places = [];
    for (const u of a.used_in) {
      if (u.kind === 'book') {
        const b = bookRef(u.ref);
        places.push({ key: `book:${u.ref}`, kind: 'book', ref: u.ref, label: u.label || 'a book', words: `📖 ${u.label || 'a book'}: the character's record, look, pictures and lock`, can: !!(U && U.toBook && b.pid), book: b });
      } else if (u.kind === 'youtube') places.push({ key: `youtube:${u.ref}`, kind: 'youtube', ref: u.ref, label: u.label || 'a channel', words: `📺 ${u.label || 'a channel'}: the host's name, look, lock and main picture`, can: !!(U && U.toYouTubeHost) });
      else places.push({ key: `${u.kind}:${u.ref}`, kind: u.kind, ref: u.ref, label: u.label || '', words: `${u.kind === 'video' ? '🎬 a clip' : '🎨 a picture'} made with the old look — make it again below to show the new one`, can: false });
    }
    if (withPreview) {
      for (const pl of places) {
        if (!pl.can) continue;
        try {
          const r = pl.kind === 'book'
            ? await U.toBook(a, { pid: pl.book.pid, branch: pl.book.branch, rid: pl.book.rid, preview: true, akoweApi: ctx.h.akoweApi }, ctx.useDeps())
            : await U.toYouTubeHost(a, { channel_id: pl.ref, preview: true, yt: ctx.useDeps().yt }, ctx.useDeps());
          if (r && r.ok) {
            const items = (r.items || []).filter((x) => x && x.action !== 'same').map((x) => ({ key: x.key, label: x.label, action: x.action, now: short(x.book, 400), avatar: short(x.avatar, 400) }));
            pl.preview = { items, diffs: items.filter((x) => x.action === 'diff').length, fills: items.filter((x) => x.action === 'fill').length, message: r.message || '' };
          } else pl.preview = { error: (r && r.error) || 'NO_ANSWER', message: (r && r.message) || 'Could not look.' };
        } catch (e) { pl.preview = { error: e.code || 'ERROR', message: 'Could not look.' }; }
      }
    }
    const lookPart = ctx.look();
    const lock = { key: 'lock', label: '🎨 Character lock', has: !!a.look.lock_id, can: !!(lookPart && (lookPart.syncLock || lookPart.lockFor)), words: a.look.lock_id ? 'the lock 🎨 Images, 🎬 Video and the book\'s pictures use: its reference pictures and words' : 'no lock yet — making one keeps the face in 🎨 Images and 🎬 Video' };
    return { places, lock };
  }
  ipcMain.handle('av:places', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const m = meta(a.id);
    const { places, lock } = await placesOf(a, p.preview !== false);
    const renders = a.renders.slice(-24).reverse().map((r) => ({ id: r.id, what: [r.outfit, r.pose, r.place].filter(Boolean).join(' · ') || 'a picture', at: r.at }));
    const pending = m.pending ? Object.assign({}, m.pending, { words: `Changed: ${m.pending.why.map((w) => WHY_WORDS[w] || w).join(', ')}.` }) : null;
    return { ok: true, id: a.id, pending, places, lock, renders, message: places.length ? `${a.name} is used in ${places.length} place${places.length === 1 ? '' : 's'}.` : `${a.name} is not used anywhere yet.` };
  }));
  // { id, places: [keys], apply: { [place key]: [diff keys the user ticked] }, lock: bool, rerender: [render ids], dismiss?, wait? }
  ipcMain.handle('av:update-places', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    if (p.dismiss) { setMeta(a.id, { pending: null }); return { ok: true, id: a.id, dismissed: true, message: 'Left the places as they are.' }; }
    const want = new Set((Array.isArray(p.places) ? p.places : []).map(String));
    const rer = (Array.isArray(p.rerender) ? p.rerender : []).map(String).filter((rid) => a.renders.some((r) => r.id === rid)).slice(0, 12);
    if (!want.size && !p.lock && !rer.length) return fail('NOTHING', 'Tick at least one place or picture to update.');
    const job = startJob('update', a.id, async ({ step }) => {
      const done = [];
      const U = ctx.use();
      const { places } = await placesOf(store.get(a.id), false);
      if (p.lock) {
        step('locking');
        try { const lockId = await ctx.syncLock(a.id); done.push({ key: 'lock', ok: !!lockId, message: lockId ? 'The lock has the new face.' : 'The lock could not be updated (🎨 Images part missing).' }); }
        catch (e) { done.push({ key: 'lock', ok: false, error: e.code || 'ERROR', message: 'The lock could not be updated.' }); }
      }
      for (const pl of places.filter((x) => want.has(x.key))) {
        if (!pl.can) { done.push({ key: pl.key, ok: false, error: 'CANNOT', message: 'This place cannot be updated from here.' }); continue; }
        step(pl.kind === 'book' ? 'updating-book' : 'updating-host');
        const apply = isObj(p.apply) && Array.isArray(p.apply[pl.key]) ? p.apply[pl.key].map(String).slice(0, 80) : [];
        const cur = store.get(a.id);
        let r;
        try {
          r = pl.kind === 'book'
            ? await U.toBook(cur, { pid: pl.book.pid, branch: pl.book.branch, rid: pl.book.rid, apply, akoweApi: ctx.h.akoweApi }, ctx.useDeps())
            : await U.toYouTubeHost(cur, { channel_id: pl.ref, apply, yt: ctx.useDeps().yt }, ctx.useDeps());
        } catch (e) { r = { ok: false, error: e.code || 'ERROR', message: 'That place could not be updated.' }; }
        if (r && r.ok) store.addUse(a.id, { kind: pl.kind, ref: pl.ref, label: pl.label });
        done.push({ key: pl.key, ok: !!(r && r.ok), error: r && r.error, message: (r && r.message) || '' , kept: r && Array.isArray(r.diffs) ? r.diffs.length : 0 });
      }
      for (const rid of rer) {
        step('rendering');
        const r0 = store.get(a.id).renders.find((x) => x.id === rid);
        if (!r0) continue;
        const req = { id: a.id, wait: true };
        for (const k of ['outfit', 'pose', 'place', 'expression', 'camera', 'lighting', 'style', 'aspect']) if (r0[k]) req[k] = r0[k];
        const h = ctx.handlers['av:render'];
        let r;
        try { r = h ? await h({}, req) : { ok: false, error: 'NOT_SET_UP' }; } catch (e) { r = { ok: false, error: e.code || 'ERROR' }; }
        done.push({ key: `render:${rid}`, ok: !!(r && r.ok), error: r && r.error, message: (r && r.message) || '', render_id: r && r.render ? r.render.id : null });
      }
      const ok = done.filter((x) => x.ok).length;
      if (done.every((x) => x.ok)) setMeta(a.id, { pending: null });
      log('av-keep', { step: 'update-places', id: a.id, done: ok, failed: done.length - ok });
      return { ok: ok > 0 || !done.length, id: a.id, done, avatar: decorated(a.id), message: `Updated ${ok} of ${done.length}.${done.length - ok ? ' The rest said why below.' : ''}` };
    });
    return jobReply(job, p.wait);
  }));

  // ================================================================ 🕘 history & undo
  ipcMain.handle('av:history', safe((p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const h = history(a.id);
    const limit = Math.min(HISTORY_MAX, Math.max(1, Number(p.limit) || 50));
    const entries = h.slice().reverse().slice(0, limit).map((e) => ({ v: e.v, at: e.at, by: e.by, by_labels: (e.by || []).map((w) => WHO[w] || w), first: !!e.first, restored: !!e.restored, changes: e.changes || [] }));
    return { ok: true, id: a.id, count: h.length, current: h.length ? h[h.length - 1].v : null, entries, who: WHO };
  }));
  // { id, v } restores that version · { id, undo: true } goes back one
  ipcMain.handle('av:history-restore', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const h = history(a.id);
    if (h.length < 2) return fail('NO_HISTORY', 'There is nothing to go back to yet.');
    const e = p.undo ? h[h.length - 2] : h.find((x) => x.v === Number(p.v));
    if (!e || !e.snapshot) return fail('NO_VERSION', 'That version is not in the history any more.');
    if (e === h[h.length - 1]) return fail('SAME', 'That is the version you have now.');
    const s = e.snapshot;
    const skipped = [];
    whoNext = 'restore';
    let r;
    try {
      r = store.update(a.id, (x) => {
        x.name = s.name; x.profile = s.profile; x.sources = s.sources;
        const refs = (s.look.refs || []).filter((ref) => { const okf = fs.existsSync(ref.path); if (!okf) skipped.push(path.basename(ref.path)); return okf; });
        x.look = Object.assign({}, x.look, { refs, lock_id: s.look.lock_id, seed: s.look.seed });
        for (const k of storeLib.PRESET_KINDS) x[k] = s[k] || [];
        return x;
      });
    } finally { whoNext = null; }
    if (!r.ok) return r;
    if (!same(mainRefs(a.look), mainRefs(r.avatar.look))) { try { await ctx.syncLock(a.id); } catch (_) {} }
    log('av-keep', { step: 'restore', id: a.id, v: e.v, skipped: skipped.length });
    return { ok: true, id: a.id, restored: e.v, skipped, avatar: decorated(a.id), message: `Back to version ${e.v}${skipped.length ? ` (${skipped.length} reference picture${skipped.length === 1 ? ' was' : 's were'} gone)` : ''}. This restore is in the history too — you can undo it.` };
  }));

  // ================================================================ 🩺 consistency check
  async function bookCanon(a) {
    const U = ctx.use();
    const u = a.used_in.find((x) => x.kind === 'book');
    if (!u || !U || typeof U.toBook !== 'function') return { problems: [], canon: [] };
    const b = bookRef(u.ref);
    try {
      const r = await U.toBook(a, { pid: b.pid, branch: b.branch, rid: b.rid, preview: true, akoweApi: ctx.h.akoweApi }, ctx.useDeps());
      if (!r || !r.ok) return { problems: [], canon: [], note: 'The book could not be read.' };
      const items = r.items || [];
      return { problems: checkLib.bookProblems(items, u.label || 'the book'), canon: items.filter((x) => x.book && checkLib.bookKeyPath(x.key)).map((x) => ({ field: checkLib.bookKeyPath(x.key), book: x.book })) };
    } catch (_) { return { problems: [], canon: [], note: 'The book could not be read.' }; }
  }
  // { id, ai?: true (default) | false, who?: chatgpt|claude|gemini|local, wait? } → a job (with an AI) or the answer
  ipcMain.handle('av:consistency', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const run = async (step) => {
      const cur = store.get(a.id);
      step && step('checking');
      const found = checkLib.rules(cur);
      const book = await bookCanon(cur);
      found.push(...book.problems);
      let by = null, aiNote = null;
      if (p.ai !== false) {
        const order = p.who ? [String(p.who)] : ['claude', 'chatgpt', 'gemini', 'local'];
        const who = order.find((w) => ctx.available(w));
        if (!who) aiNote = 'No AI was free, so only the app\'s own checks ran.';
        else {
          step && step('asking');
          let r;
          try { r = await ctx.askOne(who, checkLib.aiPrompt(cur, { canon: book.canon })); } catch (_) { r = null; }
          const list = r && r.ok ? checkLib.parseAi(r.text, who) : null;
          if (list) { by = who; found.push(...list); } else aiNote = `${WHO[who] || who} gave no usable answer, so only the app's own checks ran.`;
        }
      }
      const seen = new Set();
      const problems = found.filter((x) => (seen.has(x.key) ? false : seen.add(x.key)));
      const m = setMeta(a.id, { check: { at: new Date().toISOString(), by, problems } });
      const shown = problems.filter((x) => !m.ignored.includes(x.key));
      log('av-keep', { step: 'consistency', id: a.id, rules: problems.filter((x) => x.kind === 'rule').length, book: book.problems.length, ai: problems.filter((x) => x.kind === 'ai').length, by: by || 'none' });
      return { ok: true, id: a.id, problems: shown, ignored: problems.length - shown.length, by, by_label: by ? WHO[by] : null, note: [aiNote, book.note].filter(Boolean).join(' ') || null,
        message: shown.length ? `${shown.length} thing${shown.length === 1 ? '' : 's'} to look at.` : 'No contradictions found.' };
    };
    if (p.ai === false) return run(null);
    const job = startJob('check', a.id, ({ step }) => run(step));
    return jobReply(job, p.wait);
  }));
  // { id, key, action: 'fix' | 'ignore' | 'unignore' } — and { id } alone returns the last check
  ipcMain.handle('av:consistency-fix', safe((p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const m = meta(a.id);
    const all = (m.check && m.check.problems) || [];
    if (!p.key) return { ok: true, id: a.id, check: m.check, problems: all.filter((x) => !m.ignored.includes(x.key)), ignored: all.filter((x) => m.ignored.includes(x.key)) };
    const pr = all.find((x) => x.key === p.key);
    if (p.action === 'unignore') { setMeta(a.id, { ignored: m.ignored.filter((k) => k !== p.key) }); return { ok: true, id: a.id, message: 'Shown again.' }; }
    if (!pr) return fail('NO_PROBLEM', 'That item is not in the last check — check again.');
    if (p.action === 'ignore') { setMeta(a.id, { ignored: [...new Set([...m.ignored, p.key])].slice(-500) }); return { ok: true, id: a.id, message: 'Ignored — it won\'t show up again.' }; }
    const fx = checkLib.fixOf(pr);
    if (!fx) return fail('NO_FIX', 'There is no one-click fix for this one — change it on 📝 Profile.');
    // the user clicked "fix": the new words go in, credited to whoever wrote them (the AI, the app, or the book = yours)
    const r = store.update(a.id, (x) => {
      storeLib.setPath(x.profile, fx.path, fx.value);
      x.sources[fx.path] = storeLib.WRITERS.includes(fx.by) ? fx.by : 'user';
      if (fx.path === 'identity.name' && fx.value) x.name = String(fx.value).slice(0, 120);
      return x;
    });
    if (!r.ok) return r;
    setMeta(a.id, { check: Object.assign({}, m.check, { problems: all.filter((x) => x.key !== p.key) }) });
    log('av-keep', { step: 'consistency-fix', id: a.id, kind: pr.kind });
    return { ok: true, id: a.id, fixed: fx.path, avatar: decorated(a.id), message: `Fixed: ${storeLib.FIELD_BY_PATH[fx.path].label}. (It is in 🕘 History if you want it back.)` };
  }));

  // ================================================================ 📦 back up & share
  const backups = () => path.join(root, '.backups');
  function electronDialog() { try { const e = require('electron'); return e && e.dialog ? e : null; } catch (_) { return null; } }
  function canPick(kind) { if (typeof ctx.h[kind === 'save' ? 'saveFile' : 'openFile'] === 'function') return true; const e = electronDialog(); return !!(e && typeof e.dialog[kind === 'save' ? 'showSaveDialog' : 'showOpenDialog'] === 'function'); }
  async function pickSave(defaultPath) {
    if (typeof ctx.h.saveFile === 'function') return ctx.h.saveFile(defaultPath);
    const e = electronDialog(); if (!e || typeof e.dialog.showSaveDialog !== 'function') return null;
    const r = await e.dialog.showSaveDialog({ title: 'Back up the avatar', defaultPath, filters: [{ name: 'Avatar', extensions: ['avatar'] }] });
    return r && !r.canceled && r.filePath ? r.filePath : null;
  }
  async function pickOpen() {
    if (typeof ctx.h.openFile === 'function') return ctx.h.openFile();
    const e = electronDialog(); if (!e || typeof e.dialog.showOpenDialog !== 'function') return null;
    const r = await e.dialog.showOpenDialog({ title: 'Bring in an avatar (.avatar file)', properties: ['openFile'], filters: [{ name: 'Avatar', extensions: ['avatar', 'zip'] }] });
    return r && !r.canceled && r.filePaths && r.filePaths[0] ? r.filePaths[0] : null;
  }
  // { id | ids: [] | all: true, renders: 'all'|'none'|'passed', render_ids?, videos?, pick?: true (a save dialog), to? }
  ipcMain.handle('av:export', safe(async (p) => {
    const ids = p.all ? store.list().map((a) => a.id) : Array.isArray(p.ids) && p.ids.length ? p.ids.map(String) : p.id ? [String(p.id)] : [];
    const list = ids.map((id) => store.get(id)).filter(Boolean);
    if (!list.length) return p.all ? fail('EMPTY', 'There are no avatars to back up yet.') : NO_AVATAR;
    let to = null;
    const name = shareLib.defaultName(list);
    if (p.pick && canPick('save')) { to = await pickSave(path.join(backups(), name)); if (!to) return fail('CANCELLED', 'Not saved.'); }
    else if (p.to && /\.(avatar|zip)$/i.test(String(p.to)) && path.isAbsolute(String(p.to))) to = String(p.to);
    else to = path.join(backups(), name);
    const r = shareLib.exportAvatars(store, list.map((a) => a.id), { renders: p.renders, render_ids: p.render_ids, videos: !!p.videos, library: ctx.lookDeps().library, to });
    log('av-keep', { step: 'export', count: r.count || 0, pictures: r.pictures || 0, outcome: r.ok ? 'ok' : r.error });
    return r.ok ? Object.assign(r, { folder: path.dirname(r.file), message: `Backed up ${r.count} avatar${r.count === 1 ? '' : 's'} (${r.pictures} picture${r.pictures === 1 ? '' : 's'}) to ${path.basename(r.file)}.` }) : r;
  }));
  // { file | pick: true | open_folder: true } → { avatars: [{id, name}] } (always new avatars)
  ipcMain.handle('av:import', safe(async (p) => {
    if (p.open_folder) { fs.mkdirSync(backups(), { recursive: true }); if (typeof ctx.h.openPath === 'function') await ctx.h.openPath(backups()); return { ok: true, folder: backups() }; }
    let file = p.file ? String(p.file) : null;
    if (!file && p.pick) { if (!canPick('open')) return fail('NO_DIALOG', 'Choosing a file is not possible here — give the file\'s path.'); file = await pickOpen(); if (!file) return fail('CANCELLED', 'No file chosen.'); }
    if (!file) return fail('NO_FILE', 'Which .avatar file?');
    if (!/\.(avatar|zip)$/i.test(file) || !fs.existsSync(file)) return fail('BAD_FILE', 'Choose a .avatar file.');
    const r = await shareLib.importAvatars(file, store, { library: ctx.lookDeps().library, log });
    if (!r.ok) return r;
    // with av-look here, each imported avatar gets its lock re-made from its own references (when the file had none)
    for (const x of r.avatars) if (!x.lock) { try { await ctx.syncLock(x.id); } catch (_) {} }
    return Object.assign(r, { message: `Brought in ${r.count} avatar${r.count === 1 ? '' : 's'} as new ${r.count === 1 ? 'copy' : 'copies'}${r.skipped ? ` (${r.skipped} could not be read)` : ''}. Nothing here was overwritten.` });
  }));

  // ================================================================ 📚 library tools
  // { q?, tag?, collection?, favorites?, sort?: updated|name|created|renders|favorites }
  ipcMain.handle('av:library', safe((p) => {
    const v = libraryView(store.list(), meta, p);
    const avatars = v.rows.map((r) => { const s = store.summary(r.a); return Object.assign(s, { favorite: r.m.favorite, tags: r.m.tags, collection: r.m.collection, pending: !!r.m.pending }); });
    return { ok: true, avatars, ids: avatars.map((x) => x.id), count: avatars.length, sort: v.sort, tags: v.tags, collections: v.collections, favorites: v.favorites };
  }));
  // { id, favorite?, tags?: [] | 'a, b', collection? }
  ipcMain.handle('av:meta-set', safe((p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const patch = {};
    if (p.favorite != null) patch.favorite = !!p.favorite;
    if (p.tags != null) patch.tags = [...new Set((Array.isArray(p.tags) ? p.tags : String(p.tags).split(',')).map((t) => String(t).trim().replace(/\s+/g, ' ').slice(0, 40)).filter(Boolean))].slice(0, 30);
    if (p.collection != null) patch.collection = String(p.collection).trim().slice(0, 60);
    if (!Object.keys(patch).length) return fail('NOTHING', 'Nothing to change.');
    const m = setMeta(a.id, patch);
    ctx.broadcast({ type: 'meta', id: a.id });
    return { ok: true, id: a.id, favorite: m.favorite, tags: m.tags, collection: m.collection, message: 'Saved.' };
  }));
  // { id, outfit?, pose?, place?, text?, min_score?, passed?, from?, to?, sort?: newest|oldest|score }
  ipcMain.handle('av:gallery', safe((p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const d = decorate(a);
    const list = galleryFilter(d.renders, p);
    const uniq = (k) => [...new Set(a.renders.map((r) => r[k]).filter(Boolean))].slice(0, 60);
    return { ok: true, id: a.id, total: a.renders.length, count: list.length, renders: list, ids: list.map((r) => r.id), outfits: uniq('outfit'), places: uniq('place'), poses: uniq('pose') };
  }));
  // { id, render_ids: [] } deletes those pictures · { id, keep_best: n, render_ids?: [] } keeps the n best-scored
  // (the files move to avatars/.removed/, never deleted outright; pictures that couldn't be checked are never removed by keep_best)
  ipcMain.handle('av:render-remove', safe((p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const pick = Array.isArray(p.render_ids) && p.render_ids.length ? p.render_ids.map(String) : null;
    const among = pick ? a.renders.filter((r) => pick.includes(r.id)) : a.renders;
    const ids = p.keep_best != null ? keepBest(among, p.keep_best) : pick ? among.map((r) => r.id) : []; // never "all" by accident
    if (!ids.length) return fail('NOTHING', p.keep_best != null ? 'Nothing to remove — the pictures left are the best ones (or could not be checked).' : 'Tick the pictures to remove first.');
    const to = path.join(root, '.removed', `${a.id}-pictures-${Date.now()}`);
    let moved = 0;
    const r = store.update(a.id, (x) => {
      for (const ren of x.renders.filter((y) => ids.includes(y.id))) {
        for (const f of [ren.path, `${ren.path}.json`, ren.path.replace(/\.[a-z0-9]+$/i, '.json'), ren.video].filter(Boolean)) {
          try { if (fs.existsSync(f) && fs.statSync(f).isFile()) { fs.mkdirSync(to, { recursive: true }); const dest = path.join(to, path.basename(f)); try { fs.renameSync(f, dest); } catch (_) { fs.copyFileSync(f, dest); fs.unlinkSync(f); } if (f === ren.path) moved++; } } catch (_) {}
        }
      }
      x.renders = x.renders.filter((y) => !ids.includes(y.id));
      return x;
    });
    if (!r.ok) return r;
    log('av-keep', { step: 'render-remove', id: a.id, removed: ids.length, keep_best: p.keep_best != null });
    return { ok: true, id: a.id, removed: ids, moved, kept_in: to, avatar: decorated(a.id), message: `Removed ${ids.length} picture${ids.length === 1 ? '' : 's'} (kept in avatars/.removed for now).` };
  }));

  log('av-keep', { step: 'install' });
  return { meta, setMeta, history, placesOf };
}

module.exports = { install, diff, identityWhy, snapshot, libraryView, galleryFilter, keepBest, bookRef, IDENTITY_PATHS };
