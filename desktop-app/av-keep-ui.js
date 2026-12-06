'use strict';
/*
 * av-keep-ui.js — the "keep" tools inside the 🧑‍🎨 Avatars tab (the engine is av-keep.js in main). It plugs into
 * av-studio.js through window.avStudioHooks and adds two views of its own:
 *   left (library)   🔎 search, sort, filter (⭐ favourites, a collection, a tag); 📦 back up all, 📥 bring in a .avatar file
 *   📝 Profile       ⭐ favourite, tags, collection, 📦 back up this avatar; "changed — update the places it is used?" banner
 *   🖼 Look          gallery filters (outfit, place, score, dates, sort), tick pictures → ⚖ compare two side by side,
 *                    🗑 delete, 🏆 keep the best N
 *   🔗 Used in       🔄 Update everywhere: each place with what would change (tick the differences to overwrite), the
 *                    🎨 lock, pictures to make again
 *   🕘 History       every change (before → after, who), ↩ restore any version, ↩ undo the last change
 *   🩺 Check         contradictions in the profile (the app's checks + an AI + the book's canon): ✔ fix or ignore
 * Talks only to window.api.av. Every text from the user or an AI is shown with textContent.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  if (!$('avatars-tab')) return;
  const api = (window.api && window.api.av) || null;
  const S = { lib: { q: '', sort: 'updated', filter: '' }, libData: null, gal: {}, galFor: null, picked: new Set(), active: null, places: null };
  const MY = [['history', '🕘 History'], ['check', '🩺 Check']];

  async function call(fn, ...args) {
    if (!api || typeof api[fn] !== 'function') return { ok: false, error: 'NO_API', message: 'This part of the app is not available (restart AutoInjector).' };
    try { return (await api[fn](...args)) || { ok: false }; } catch (e) { return { ok: false, error: 'ERROR', message: String((e && e.message) || e) }; }
  }
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v; else if (k === 'checked') e.checked = !!v; else if (k === 'selected') e.selected = !!v;
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return e;
  }
  const card = (title, ...kids) => h('div', { class: 'sd-card', style: 'margin-bottom:10px;' }, title ? h('h3', {}, title) : null, ...kids);
  const btn = (label, onclick, attrs) => h('button', Object.assign({ type: 'button', onclick }, attrs || {}), label);
  const options = (list, cur) => list.map(([v, l]) => h('option', { value: v, selected: v === cur }, l));
  const studio = () => window.avStudio || {};
  const cur = () => (studio().state && studio().state.current) || null;
  const notice = (t, tone) => { if (studio().notice) studio().notice(t, tone); };
  const say = (r, okText) => { if (r && r.ok) { if (okText || r.message) notice(okText || r.message, 'ok'); } else notice((r && (r.message || r.error)) || 'That didn\'t work.', 'error'); return r || { ok: false }; };
  const when = (iso) => { if (!iso) return ''; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
  const fieldLabel = (p) => { const f = ((studio().state && studio().state.fields) || []).find((x) => x.path === p); return f ? f.label : p; };
  const busyBtn = async (b, text, fn) => { const old = b.textContent; b.disabled = true; b.textContent = text; try { return await fn(); } finally { b.disabled = false; b.textContent = old; } };

  // ------------------------------------------------------------ my own views (🕘 History, 🩺 Check)
  function mount() {
    if ($('av-sub-history') || !$('av-sub-profile') || !$('av-main')) return;
    const bar = $('av-sub-profile').parentNode;
    for (const [w, label] of MY) {
      bar.append(h('button', { class: 'sd-subtab', id: `av-sub-${w}`, role: 'tab', 'aria-selected': 'false', 'aria-controls': `av-view-${w}`, onclick: () => show(w) }, label));
      $('av-main').append(h('div', { id: `av-view-${w}`, role: 'tabpanel', 'aria-labelledby': `av-sub-${w}`, hidden: true }));
    }
    // a built-in view's button hides mine — in the capture phase, before av-studio re-renders (its hooks run right after)
    bar.addEventListener('click', (e) => { const t = e.target && e.target.closest && e.target.closest('[role="tab"]'); if (t && !MY.some(([w]) => t.id === `av-sub-${w}`)) hideMine(); }, true);
  }
  function show(which) {
    S.active = which;
    const bar = $('av-sub-profile').parentNode;
    for (const b of bar.querySelectorAll('[role="tab"]')) b.setAttribute('aria-selected', String(b.id === `av-sub-${which}`));
    for (const p of $('av-main').querySelectorAll(':scope > [role="tabpanel"]')) p.hidden = p.id !== `av-view-${which}`;
    draw();
  }
  function hideMine() { S.active = null; for (const [w] of MY) { if ($(`av-sub-${w}`)) $(`av-sub-${w}`).setAttribute('aria-selected', 'false'); if ($(`av-view-${w}`)) $(`av-view-${w}`).hidden = true; } }
  function draw() {
    if (!S.active) return;
    const el = $(`av-view-${S.active}`); el.textContent = '';
    const a = cur();
    if (!a) { el.append(card(null, h('p', { style: 'opacity:.8;' }, 'Pick an avatar on the left.'))); return; }
    (S.active === 'history' ? viewHistory : viewCheck)(el, a);
  }

  // ---- 🕘 History
  async function viewHistory(el, a) {
    const list = h('ol', { id: 'av-history-list', reversed: true, style: 'padding-left:20px;' });
    el.append(card(`🕘 ${a.name}: every change`,
      h('p', { style: 'font-size:12px;opacity:.8;margin:0 0 6px;' }, 'Every change to the profile, the face pictures and the saved outfits / poses / places is kept, with who made it. Restoring a version is a change too — you can undo it.'),
      h('div', { class: 'sd-row' }, btn('↩ Undo the last change', () => restore({ undo: true }), { id: 'btn-av-undo' })), list));
    const r = await call('history', { id: a.id });
    if (!r.ok) { list.append(h('li', {}, r.message || 'The history could not be read.')); return; }
    if (!r.entries.length) { list.append(h('li', { style: 'opacity:.7;' }, 'No changes yet.')); $('btn-av-undo').disabled = true; return; }
    for (const e of r.entries) {
      const head = e.first ? 'The first version' : `${e.restored ? '↩ Restored' : 'Changed'} by ${(e.by_labels || []).join(', ') || 'you'}`;
      const li = h('li', { 'data-v': String(e.v), class: 'av-hist' },
        h('b', {}, `v${e.v} · `), head, h('span', { style: 'opacity:.7;' }, ` · ${when(e.at)}`),
        e.v === r.current ? h('span', { class: 'av-who', style: 'margin-left:6px;' }, 'now') : btn('↩ Restore this version', () => restore({ v: e.v }), { class: 'av-hist-restore', style: 'margin-left:6px;' }));
      if ((e.changes || []).length) {
        const ul = h('ul', { style: 'font-size:12px;margin:2px 0 6px;' });
        for (const c of e.changes) ul.append(h('li', {}, h('b', {}, `${c.label}: `), h('span', { class: 'av-before' }, c.before || '(empty)'), ' → ', h('span', { class: 'av-after' }, c.after || '(empty)'), h('span', { style: 'opacity:.7;' }, ` (${(r.who && r.who[c.who]) || c.who})`)));
        li.append(h('details', { open: e.v === r.current }, h('summary', {}, `${e.changes.length} change${e.changes.length === 1 ? '' : 's'}`), ul));
      }
      list.append(li);
    }
  }
  async function restore(req) {
    const a = cur(); if (!a) return;
    if (!window.confirm(req.undo ? 'Undo the last change?' : `Go back to version ${req.v}? (This is kept in the history too.)`)) return;
    const r = say(await call('historyRestore', Object.assign({ id: a.id }, req)));
    if (r.ok) { if (studio().state) studio().state.current = r.avatar; if (studio().refresh) await studio().refresh(); draw(); }
  }

  // ---- 🩺 Check
  async function viewCheck(el, a) {
    const ai = h('input', { type: 'checkbox', id: 'av-check-ai', checked: true });
    const list = h('ul', { id: 'av-check-list', style: 'list-style:none;padding:0;' });
    const run = btn('🩺 Check for contradictions', async (e) => busyBtn(e.currentTarget, '⏳ Checking…', async () => { const r = await call('consistency', { id: a.id, ai: ai.checked, wait: true }); say(r); if (r.ok) showProblems(list, a, r.problems, r); }), { id: 'btn-av-check-run', class: 'primary' });
    el.append(card(`🩺 Does ${a.name} contradict themselves?`,
      h('p', { style: 'font-size:12px;opacity:.8;margin:0 0 6px;' }, 'Looks for things that cannot both be true: the age and the appearance, what never changes and a picture\'s words, the character sheet and the voice card — and the book\'s canon when the avatar is in a book. Nothing changes until you press ✔ Fix.'),
      h('label', { style: 'display:flex;gap:6px;align-items:center;font-size:12px;' }, ai, 'Ask an AI too (it reads the profile)'),
      h('div', { class: 'sd-row' }, run), h('p', { id: 'av-check-note', style: 'font-size:12px;opacity:.8;' }), list));
    const last = await call('consistencyFix', { id: a.id });
    if (last.ok && last.check) showProblems(list, a, last.problems, { at: last.check.at, ignored: (last.ignored || []).length });
    else list.append(h('li', { style: 'opacity:.7;' }, 'Not checked yet.'));
  }
  function showProblems(list, a, problems, r) {
    list.textContent = '';
    const note = $('av-check-note');
    if (note) note.textContent = [r.at ? `Last checked ${when(r.at)}.` : '', r.by_label ? `${r.by_label} helped.` : '', r.note || '', r.ignored ? `${r.ignored} ignored.` : ''].filter(Boolean).join(' ');
    if (!problems || !problems.length) { list.append(h('li', { style: 'opacity:.8;' }, '✔ No contradictions found.')); return; }
    for (const p of problems) {
      const li = h('li', { 'data-key': p.key, class: 'sd-card av-problem', style: 'margin:6px 0;padding:6px 8px;' },
        h('div', {}, { rule: '🔎 ', book: '📖 ', ai: '🤖 ' }[p.kind] || '', p.what),
        p.fields && p.fields.length ? h('div', { style: 'font-size:11.5px;opacity:.75;' }, `Fields: ${p.fields.map(fieldLabel).join(', ')}`) : null,
        p.fix ? h('div', { style: 'font-size:12px;margin-top:3px;' }, h('b', {}, `Fix → ${fieldLabel(p.fix.path)}: `), h('span', { class: 'av-fix-value' }, Array.isArray(p.fix.value) ? p.fix.value.join('; ') : String(p.fix.value))) : null,
        h('div', { class: 'sd-row', style: 'margin-top:4px;' },
          p.fix ? btn('✔ Fix', () => fix(p.key, 'fix'), { class: 'av-check-fix' }) : h('span', { style: 'font-size:11.5px;opacity:.75;' }, 'Change it on 📝 Profile.'),
          btn('Ignore', () => fix(p.key, 'ignore'), { class: 'av-check-ignore' })));
      list.append(li);
    }
  }
  async function fix(key, action) {
    const a = cur(); if (!a) return;
    const r = say(await call('consistencyFix', { id: a.id, key, action }));
    if (!r.ok) return;
    const li = [...document.querySelectorAll('#av-check-list li[data-key]')].find((x) => x.dataset.key === key); if (li) li.remove();
    if (r.avatar && studio().state) { studio().state.current = r.avatar; }
  }

  // ------------------------------------------------------------ the library (left side)
  function sideHook(side) {
    const listCard = $('av-list') && $('av-list').closest('.sd-card');
    if (!listCard) return;
    const q = h('input', { type: 'search', id: 'av-lib-q', value: S.lib.q, placeholder: '🔎 Search names, roles, any words…', 'aria-label': 'Search the avatars' });
    const sort = h('select', { id: 'av-lib-sort', 'aria-label': 'Sort' }, options([['updated', 'Last changed'], ['name', 'Name A–Z'], ['created', 'Newest'], ['renders', 'Most pictures'], ['favorites', '⭐ first']], S.lib.sort));
    const filter = h('select', { id: 'av-lib-filter', 'aria-label': 'Show' }, options(filterOptions(), S.lib.filter));
    let t = null;
    q.addEventListener('input', () => { S.lib.q = q.value; clearTimeout(t); t = setTimeout(applyLib, 200); });
    sort.addEventListener('change', () => { S.lib.sort = sort.value; applyLib(); });
    filter.addEventListener('change', () => { S.lib.filter = filter.value; applyLib(); });
    side.insertBefore(card('📚 Library', q, h('div', { class: 'sd-row' }, sort, filter),
      h('div', { class: 'sd-row', style: 'margin-top:6px;' }, btn('📦 Back up all', exportAll, { id: 'btn-av-export-all' }), btn('📥 Bring in a .avatar file', importFile, { id: 'btn-av-import' })),
      h('p', { id: 'av-lib-count', style: 'font-size:11.5px;opacity:.7;margin:4px 0 0;' })), listCard);
    applyLib();
  }
  function filterOptions() {
    const d = S.libData || { tags: [], collections: [] };
    return [['', 'All'], ['fav', '⭐ Favourites'], ...d.collections.map((c) => [`c:${c}`, `📁 ${c}`]), ...d.tags.map((x) => [`t:${x}`, `🏷 ${x}`])];
  }
  async function applyLib() {
    const f = S.lib.filter || '';
    const req = { q: S.lib.q, sort: S.lib.sort, favorites: f === 'fav', collection: f.startsWith('c:') ? f.slice(2) : undefined, tag: f.startsWith('t:') ? f.slice(2) : undefined };
    const r = await call('library', req);
    if (!r.ok) return;
    S.libData = r;
    const sel = $('av-lib-filter');
    if (sel && sel.options.length !== filterOptions().length) { sel.textContent = ''; sel.append(...options(filterOptions(), S.lib.filter)); }
    const list = $('av-list'); if (!list) return;
    const byId = new Map(r.avatars.map((x) => [x.id, x]));
    const items = [...list.querySelectorAll('.av-item')];
    for (const it of items) {
      const x = byId.get(it.dataset.id);
      it.hidden = !x;
      it.querySelectorAll('.av-lib-mark').forEach((m) => m.remove());
      if (x) {
        const b = it.querySelector('b');
        if (b && (x.favorite || x.pending)) b.prepend(h('span', { class: 'av-lib-mark', title: x.pending ? 'Changed — the places it is used may need an update' : 'Favourite' }, `${x.favorite ? '⭐ ' : ''}${x.pending ? '🔄 ' : ''}`));
        const small = it.querySelector('small');
        if (small && (x.tags.length || x.collection)) small.append(h('span', { class: 'av-lib-mark' }, ` · ${[x.collection ? `📁 ${x.collection}` : '', ...x.tags.map((t2) => `🏷 ${t2}`)].filter(Boolean).join(' ')}`));
      }
    }
    for (const id of r.ids) { const it = items.find((x) => x.dataset.id === id); if (it) list.append(it); }
    const c = $('av-lib-count'); if (c) c.textContent = r.count === items.length ? '' : `${r.count} of ${items.length} shown`;
  }
  async function exportAll(e) { await busyBtn(e.currentTarget, '⏳ Backing up…', async () => say(await call('exportAvatars', { all: true, pick: true }))); }
  async function exportOne(e) { const a = cur(); if (!a) return; await busyBtn(e.currentTarget, '⏳ Backing up…', async () => say(await call('exportAvatars', { id: a.id, pick: true }))); }
  async function importFile(e) {
    await busyBtn(e.currentTarget, '⏳ Bringing in…', async () => {
      const r = say(await call('importAvatars', { pick: true }));
      if (r.ok && studio().refresh) { await studio().refresh(); if (r.avatars && r.avatars[0] && studio().open) await studio().open(r.avatars[0].id); }
    });
  }

  // ------------------------------------------------------------ 📝 profile: favourite, tags, collection, export, the update banner
  function profileHook(el, a) {
    const x = (S.libData && S.libData.avatars.find((y) => y.id === a.id)) || { favorite: false, tags: [], collection: '' };
    const fav = btn(x.favorite ? '⭐ Favourite' : '☆ Favourite', async () => { const r = say(await call('metaSet', { id: a.id, favorite: !x.favorite }), x.favorite ? 'Not a favourite any more.' : 'A favourite now.'); if (r.ok) { x.favorite = r.favorite; fav.textContent = r.favorite ? '⭐ Favourite' : '☆ Favourite'; fav.setAttribute('aria-pressed', String(r.favorite)); applyLib(); } }, { id: 'btn-av-fav', 'aria-pressed': String(!!x.favorite) });
    const tags = h('input', { type: 'text', id: 'av-meta-tags', value: x.tags.join(', '), placeholder: 'tags, comma separated', 'aria-label': 'Tags' });
    const coll = h('input', { type: 'text', id: 'av-meta-collection', value: x.collection, placeholder: 'a folder / collection', list: 'av-meta-collections', 'aria-label': 'Collection' });
    const dl = h('datalist', { id: 'av-meta-collections' }, ((S.libData && S.libData.collections) || []).map((c) => h('option', { value: c })));
    const box = card(null, h('div', { class: 'sd-row', style: 'flex-wrap:wrap;' }, fav, tags, coll, dl,
      btn('💾 Save tags', async () => { const r = say(await call('metaSet', { id: a.id, tags: tags.value, collection: coll.value })); if (r.ok) applyLib(); }, { id: 'btn-av-meta-save', class: 'sd-fixed' }),
      btn('📦 Back up this avatar', exportOne, { id: 'btn-av-export-one', class: 'sd-fixed' })),
      h('div', { id: 'av-update-banner', hidden: true }));
    box.id = 'av-keep-meta';
    el.prepend(box);
    banner(a);
  }
  async function banner(a) {
    const b = $('av-update-banner'); if (!b) return;
    const r = await call('places', { id: a.id, preview: false });
    b.textContent = '';
    if (!r.ok || !r.pending || !r.places.length) { b.hidden = true; return; }
    b.hidden = false;
    b.append(h('p', { style: 'margin:8px 0 4px;padding:6px 8px;border:1px solid #5a4ca0;border-radius:6px;background:#1c1a29;' },
      `🔄 ${a.name} changed (${r.pending.words.replace(/^Changed: /, '').replace(/\.$/, '')}). It is used in ${r.places.length} place${r.places.length === 1 ? '' : 's'} that still show the old one.`,
      h('span', { class: 'sd-row', style: 'margin-top:4px;' }, btn('🔄 Review & update', () => { if (studio().subTab) studio().subTab('used'); setTimeout(() => { if ($('btn-av-places')) $('btn-av-places').click(); }, 0); }, { id: 'btn-av-update-review', class: 'primary' }),
        btn('Leave them', async () => { if (say(await call('updatePlaces', { id: a.id, dismiss: true })).ok) { b.hidden = true; applyLib(); } }, { id: 'btn-av-update-dismiss' }))));
  }

  // ------------------------------------------------------------ 🔗 used in: update everywhere
  function usedHook(el, a) {
    el.append(card('🔄 Update everywhere',
      h('p', { style: 'font-size:12px;opacity:.8;margin:0 0 6px;' }, `When ${a.name}'s face, identity or name changes, the book, the channel and the lock still show the old one. Look first: empty parts are filled; parts someone wrote there change only when you tick them.`),
      h('div', { class: 'sd-row' }, btn('👀 What would change', () => loadPlaces(a), { id: 'btn-av-places' })),
      h('div', { id: 'av-places-list' }), h('div', { id: 'av-update-out', style: 'margin-top:6px;' })));
    if (S.updated && S.updated.id === a.id) showUpdated(S.updated.r); // the tab re-draws when the job ends: keep the results
  }
  function showUpdated(r) {
    const out = $('av-update-out'); if (!out) return;
    out.textContent = '';
    if (r && r.done) out.append(h('ul', { id: 'av-update-results' }, r.done.map((d) => h('li', { 'data-ok': String(!!d.ok) }, `${d.ok ? '✔' : '✖'} ${d.key.startsWith('render:') ? 'A picture made again' : d.key === 'lock' ? '🎨 The lock' : d.label || d.key}${d.message ? ` — ${d.message}` : ''}`))));
  }
  async function loadPlaces(a) {
    const box = $('av-places-list'); if (!box) return;
    box.textContent = 'Looking at each place…';
    const r = await call('places', { id: a.id });
    box.textContent = '';
    if (!r.ok) { say(r); return; }
    S.places = r;
    if (r.pending) box.append(h('p', { style: 'font-size:12px;' }, `🔄 ${r.pending.words}`));
    const ul = h('ul', { style: 'list-style:none;padding:0;' });
    for (const p of r.places) {
      const li = h('li', { class: 'sd-card', 'data-place': p.key, style: 'margin:6px 0;padding:6px 8px;' },
        h('label', { style: 'display:flex;gap:6px;align-items:center;' }, h('input', { type: 'checkbox', class: 'av-place-pick', 'data-key': p.key, checked: p.can, disabled: !p.can }), p.words));
      const pv = p.preview;
      if (pv && pv.error) li.append(h('div', { style: 'font-size:12px;color:#ff9a9a;' }, pv.message || 'Could not look.'));
      else if (pv) {
        li.append(h('div', { style: 'font-size:12px;opacity:.8;' }, pv.items.length ? `${pv.fills} to fill · ${pv.diffs} written differently there (tick to overwrite)` : 'Nothing would change there.'));
        for (const it of pv.items.filter((x) => x.action === 'diff')) {
          li.append(h('label', { style: 'display:flex;gap:6px;align-items:flex-start;font-size:12px;margin:2px 0 2px 18px;' }, h('input', { type: 'checkbox', class: 'av-place-diff', 'data-place': p.key, 'data-key': it.key }),
            h('span', {}, h('b', {}, `${it.label}: `), h('span', { class: 'av-before' }, it.now || '(empty)'), ' → ', h('span', { class: 'av-after' }, it.avatar || '(empty)'))));
        }
      }
      ul.append(li);
    }
    if (!r.places.length) ul.append(h('li', { style: 'opacity:.7;' }, `${a.name} is not used anywhere yet.`));
    ul.append(h('li', { class: 'sd-card', style: 'margin:6px 0;padding:6px 8px;' }, h('label', { style: 'display:flex;gap:6px;align-items:center;' }, h('input', { type: 'checkbox', id: 'av-place-lock', checked: r.lock.can && !!r.pending, disabled: !r.lock.can }), `${r.lock.label}: ${r.lock.words}`)));
    box.append(ul);
    if (r.renders.length) {
      box.append(h('p', { style: 'font-size:12px;margin:6px 0 2px;' }, 'Make these pictures again with the new look (same outfit, pose, place):'),
        h('div', { id: 'av-place-renders' }, r.renders.slice(0, 12).map((x) => h('label', { style: 'display:block;font-size:12px;' }, h('input', { type: 'checkbox', class: 'av-place-render', 'data-id': x.id }), ` ${x.what} · ${when(x.at)}`))));
    }
    box.append(h('div', { class: 'sd-row', style: 'margin-top:6px;' }, btn('🔄 Update the ticked places', (e) => updateGo(a, e.currentTarget), { id: 'btn-av-update-go', class: 'primary' }),
      r.pending ? btn('Leave them as they are', async () => { if (say(await call('updatePlaces', { id: a.id, dismiss: true })).ok) loadPlaces(a); }, { id: 'btn-av-update-leave' }) : null));
  }
  async function updateGo(a, b) {
    const places = [...document.querySelectorAll('.av-place-pick')].filter((x) => x.checked && !x.disabled).map((x) => x.dataset.key);
    const apply = {};
    for (const x of document.querySelectorAll('.av-place-diff')) if (x.checked && places.includes(x.dataset.place)) (apply[x.dataset.place] = apply[x.dataset.place] || []).push(x.dataset.key);
    const rerender = [...document.querySelectorAll('.av-place-render')].filter((x) => x.checked).map((x) => x.dataset.id);
    const lock = !!($('av-place-lock') && $('av-place-lock').checked);
    const labels = Object.fromEntries(((S.places && S.places.places) || []).map((p) => [p.key, p.label]));
    await busyBtn(b, '⏳ Updating…', async () => {
      const r = say(await call('updatePlaces', { id: a.id, places, apply, lock, rerender, wait: true }));
      for (const d of r.done || []) d.label = labels[d.key];
      S.updated = { id: a.id, r };
      if (r.ok && studio().refresh) await studio().refresh();
      showUpdated(r);
    });
  }

  // ------------------------------------------------------------ 🖼 gallery: filters, compare, delete, keep the best
  function figureHook(fig, r) {
    if (!r || !r.id) return;
    const cap = fig.querySelector('figcaption'); if (!cap) return;
    cap.prepend(h('label', { style: 'display:flex;gap:4px;align-items:center;font-size:11.5px;' }, h('input', { type: 'checkbox', class: 'av-pick-render', 'data-render': r.id, checked: S.picked.has(r.id), onchange: (e) => { if (e.target.checked) S.picked.add(r.id); else S.picked.delete(r.id); } }), 'pick'));
  }
  function lookHook(el, a) {
    const gal = $('av-gallery'); if (!gal || !(a.renders || []).length) return;
    if (S.galFor !== a.id) { S.gal = {}; S.picked = new Set(); S.galFor = a.id; }
    const g = S.gal;
    const inp = (id, key, ph, type) => { const i = h('input', { type: type || 'text', id, value: g[key] || '', placeholder: ph, 'aria-label': ph, style: 'max-width:150px;' }); i.addEventListener(type === 'date' ? 'change' : 'input', () => { g[key] = i.value; applyGallery(a); }); return i; };
    const score = h('select', { id: 'av-gal-score', 'aria-label': 'Same-person score' }, options([['', 'Any score'], ['50', '50%+'], ['60', '60%+'], ['80', '80%+'], ['passed', 'Passed the check']], g.score || ''));
    score.addEventListener('change', () => { g.score = score.value; applyGallery(a); });
    const sort = h('select', { id: 'av-gal-sort', 'aria-label': 'Sort the pictures' }, options([['newest', 'Newest first'], ['oldest', 'Oldest first'], ['score', 'Best score first']], g.sort || 'newest'));
    sort.addEventListener('change', () => { g.sort = sort.value; applyGallery(a); });
    const keepN = h('input', { type: 'number', id: 'av-keep-n', min: '1', max: '50', value: g.keep || '3', style: 'width:56px;', 'aria-label': 'How many to keep' });
    const tools = h('div', { id: 'av-gal-tools', style: 'margin-bottom:8px;' },
      h('div', { class: 'sd-row', style: 'flex-wrap:wrap;' }, inp('av-gal-outfit', 'outfit', 'Outfit has…'), inp('av-gal-place', 'place', 'Place has…'), score, inp('av-gal-from', 'from', 'From', 'date'), inp('av-gal-to', 'to', 'To', 'date'), sort),
      h('div', { class: 'sd-row', style: 'flex-wrap:wrap;margin-top:4px;' },
        btn('⚖ Compare two', () => compare(a), { id: 'btn-av-compare' }), btn('🗑 Delete the picked', () => removePicked(a), { id: 'btn-av-del' }),
        h('span', { style: 'font-size:12px;' }, 'Keep the best'), keepN, btn('🏆 Keep the best', () => keepBest(a, keepN.value), { id: 'btn-av-keepbest', title: 'Of the picked pictures (or all of them): keep the ones with the best same-person score; pictures that could not be checked are kept' }),
        h('span', { id: 'av-gal-count', style: 'font-size:11.5px;opacity:.7;' })),
      h('div', { id: 'av-compare' }));
    gal.parentNode.insertBefore(tools, gal);
    applyGallery(a);
  }
  async function applyGallery(a) {
    const g = S.gal;
    const req = { id: a.id, outfit: g.outfit, place: g.place, from: g.from, to: g.to ? `${g.to}T23:59:59` : undefined, sort: g.sort || 'newest' };
    if (g.score === 'passed') req.passed = true; else if (g.score) req.min_score = Number(g.score);
    const r = await call('gallery', req);
    const gal = $('av-gallery'); if (!r.ok || !gal) return;
    const figs = [...gal.querySelectorAll('figure[data-render]')];
    const show = new Set(r.ids);
    for (const f of figs) f.hidden = !show.has(f.dataset.render);
    for (const rid of r.ids) { const f = figs.find((x) => x.dataset.render === rid); if (f) gal.append(f); }
    const c = $('av-gal-count'); if (c) c.textContent = r.count === r.total ? `${r.total} picture${r.total === 1 ? '' : 's'}` : `${r.count} of ${r.total} shown`;
  }
  function compare(a) {
    const box = $('av-compare'); if (!box) return;
    box.textContent = '';
    const ids = [...S.picked].filter((id) => (a.renders || []).some((r) => r.id === id));
    if (ids.length !== 2) { notice('Pick exactly two pictures to compare.', 'error'); return; }
    const pick = ids.map((id) => a.renders.find((r) => r.id === id));
    const rows = [['Same person', (r) => (r.same && r.same.score != null ? `${Math.round(r.same.score * 100)}%${r.same.ok === false ? ' ✗' : r.same.ok ? ' ✓' : ''}` : r.same ? 'couldn\'t check' : 'not checked')],
      ['Outfit', (r) => r.outfit], ['Pose', (r) => r.pose], ['Place', (r) => r.place], ['Expression', (r) => r.expression], ['Camera', (r) => r.camera], ['Style', (r) => r.style], ['Method', (r) => r.method], ['Made', (r) => when(r.at)]];
    box.append(card('⚖ Side by side', h('div', { class: 'av-compare-grid', style: 'display:grid;grid-template-columns:1fr 1fr;gap:8px;' },
      pick.map((r) => h('figure', { 'data-render': r.id, style: 'margin:0;' }, h('img', { src: r.url, alt: [r.outfit, r.place].filter(Boolean).join(', ') || 'avatar picture', style: 'width:100%;border-radius:6px;' }),
        h('table', { style: 'font-size:11.5px;width:100%;' }, rows.map(([l, f]) => h('tr', {}, h('th', { style: 'text-align:left;opacity:.7;' }, l), h('td', {}, f(r) || '—'))))))),
      btn('✕ Close', () => { box.textContent = ''; }, { id: 'btn-av-compare-close' })));
  }
  async function removePicked(a) {
    const ids = [...S.picked];
    if (!ids.length) { notice('Pick the pictures to delete first.', 'error'); return; }
    if (!window.confirm(`Delete ${ids.length} picture${ids.length === 1 ? '' : 's'}? They are kept in "avatars/.removed" for now.`)) return;
    const r = say(await call('renderRemove', { id: a.id, render_ids: ids }));
    if (r.ok) { S.picked = new Set(); if (studio().state) studio().state.current = r.avatar; if (studio().renderView) studio().renderView(); }
  }
  async function keepBest(a, n) {
    const ids = [...S.picked];
    const k = Math.max(1, Math.min(50, Number(n) || 3));
    S.gal.keep = String(k);
    if (!window.confirm(`Keep the ${k} best-scored of ${ids.length ? 'the picked pictures' : 'all the pictures'} and delete the other scored ones? (Pictures that could not be checked are kept.)`)) return;
    const r = say(await call('renderRemove', Object.assign({ id: a.id, keep_best: k }, ids.length ? { render_ids: ids } : {})));
    if (r.ok) { S.picked = new Set(); if (studio().state) studio().state.current = r.avatar; if (studio().renderView) studio().renderView(); }
  }

  // ------------------------------------------------------------ wiring
  window.avStudioHooks = window.avStudioHooks || [];
  window.avStudioHooks.push({
    side: (el) => { mount(); sideHook(el); },
    view: (el, a, view) => {
      mount();
      if (!a) return; // no avatar open: nothing of mine to add
      if (view === 'profile') profileHook(el, a);
      else if (view === 'used') usedHook(el, a);
      else if (view === 'look') lookHook(el, a);
      if (S.active) show(S.active); // an avatar was opened while 🕘 / 🩺 was showing: draw it for this one
    },
    figure: (fig, r) => figureHook(fig, r),
  });
  if (api && typeof api.onEvent === 'function') {
    api.onEvent((ev) => {
      const a = cur();
      if (!ev || !a || ev.id !== a.id) return;
      if (ev.type === 'places' && $('av-update-banner')) banner(a);
      if (ev.type === 'meta' || ev.type === 'places') applyLib();
    });
  }
  window.avKeepUI = { applyLib, show, state: S };
})();
