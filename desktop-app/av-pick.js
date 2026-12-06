// av-pick.js — 🧑‍🎨 avatars in every "character lock" picker (🎨 Images: the 🔒 lock and the reference views,
// 🎬 Video). An avatar IS a character lock (its look.lock_id, carrying the face references), so a picker lists the
// avatars first, by name, in their own group — the option's value stays the lock's id, so everything that reads the
// picker works as before. Without avatars the picker is filled exactly as it always was.
// Runs in the window (window.AvPick) and in node (tests).
(function (root) {
  'use strict';
  const lockLabel = (l) => `${l.character}${l.book ? ` (${l.book})` : ''}`;

  /** The avatars, from the 🧑‍🎨 tab's API (av:list) — [] when this build has none. */
  async function avatars(api) {
    const a = api && (api.av || api.avatars);
    if (!a || typeof a.list !== 'function') return [];
    let list = [];
    try { const r = await a.list(); list = r && r.ok !== false && Array.isArray(r.avatars) ? r.avatars : []; } catch (_) { return []; }
    if (typeof a.get !== 'function') return list;
    // av:list gives summaries without the lock id: read each avatar that lacks it
    return Promise.all(list.slice(0, 100).map(async (x) => {
      if (!x || (x.look && x.look.lock_id) || !x.id) return x;
      try { const g = await a.get(x.id); return g && g.ok !== false && g.avatar ? g.avatar : x; } catch (_) { return x; }
    }));
  }
  /** lock id → the avatar's name (an avatar whose lock is in the list). */
  function avatarLocks(locks, avs) {
    const out = new Map();
    const ids = new Set((locks || []).map((l) => l && l.id));
    for (const a of avs || []) {
      const id = a && a.look && a.look.lock_id;
      const name = a && ((a.profile && a.profile.identity && a.profile.identity.name) || a.name);
      if (id && ids.has(id) && name && !out.has(id)) out.set(id, String(name));
    }
    return out;
  }
  /** Fill a <select> with "none", then the avatars, then the other locks. Keeps the current choice when it is still there. */
  function fill(sel, locks, avs, noneText) {
    if (!sel) return;
    const doc = sel.ownerDocument;
    const cur = sel.value;
    sel.textContent = '';
    const opt = (value, text) => { const o = doc.createElement('option'); o.value = value; o.textContent = text; return o; };
    sel.appendChild(opt('', noneText || '— none —'));
    const list = (locks || []).filter((l) => l && l.id);
    const av = avatarLocks(list, avs);
    if (!av.size) { for (const l of list) sel.appendChild(opt(l.id, lockLabel(l))); }
    else {
      const g1 = doc.createElement('optgroup'); g1.label = '🧑‍🎨 Avatars';
      for (const l of list) if (av.has(l.id)) g1.appendChild(opt(l.id, `🧑‍🎨 ${av.get(l.id)}`));
      sel.appendChild(g1);
      const rest = list.filter((l) => !av.has(l.id));
      if (rest.length) { const g2 = doc.createElement('optgroup'); g2.label = '🔒 Character locks'; for (const l of rest) g2.appendChild(opt(l.id, lockLabel(l))); sel.appendChild(g2); }
    }
    sel.value = list.some((l) => l.id === cur) ? cur : '';
  }

  const out = { avatars, avatarLocks, fill, lockLabel };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (root) root.AvPick = out;
})(typeof window !== 'undefined' ? window : null);
