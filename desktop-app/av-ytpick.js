'use strict';
/*
 * av-ytpick.js — 📺 → 🪪 Profile → 🧑 The host: "pick one of your 🧑‍🎨 avatars as the host".
 * window.AvYtPick.mount({ channelId, channelName?, say(r), reload() }) → an element for the host card (null when the
 * avatars part is not in this build). 👀 Preview shows what av:use-youtube would fill and what is written differently
 * on the channel (tick to overwrite); ✔ makes the avatar the host (look, 🎨 lock, seed, main picture, who / personality
 * / how they talk). Talks only to window.api.av. Text is shown with textContent.
 */
(function () {
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v; else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v; else if (k === 'checked') e.checked = !!v; else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return e;
  }
  const api = () => (window.api && window.api.av) || null;
  async function call(fn, req) {
    const a = api();
    if (!a || typeof a[fn] !== 'function') return { ok: false, error: 'NO_API', message: 'Avatars are not available (restart AutoInjector).' };
    try { return (await a[fn](req)) || { ok: false }; } catch (e) { return { ok: false, error: 'ERROR', message: String((e && e.message) || e) }; }
  }

  function mount(ctx = {}) {
    if (!api()) return null;
    const say = ctx.say || (() => {});
    const sel = h('select', { id: 'yt-pf-avatar', 'aria-label': 'An avatar as the host' }, h('option', { value: '' }, 'Loading your avatars…'));
    const out = h('div', { id: 'yt-pf-avatar-out' });
    const preview = h('button', { type: 'button', id: 'yt-pf-avatar-preview', disabled: true, onclick: () => look() }, '👀 Preview');
    const box = h('div', { id: 'yt-pf-avatar-box', style: 'margin:6px 0 8px;' },
      h('label', { class: 'sd-l', for: 'yt-pf-avatar' }, '🧑‍🎨 Pick one of your avatars as the host (same face in every picture)'),
      h('div', { class: 'sd-row' }, sel, preview), out);
    (async () => {
      const r = await call('list');
      sel.textContent = '';
      const list = (r.ok && r.avatars) || [];
      if (!list.length) { sel.append(h('option', { value: '' }, r.ok ? 'No avatars yet — make one in 🧑‍🎨 Avatars' : 'Avatars are not available')); sel.disabled = true; return; }
      sel.append(h('option', { value: '' }, '— choose an avatar —'), ...list.map((a) => h('option', { value: a.id }, [a.name, a.role].filter(Boolean).join(' — '))));
      sel.addEventListener('change', () => { preview.disabled = !sel.value; out.textContent = ''; });
    })();
    async function look() {
      if (!sel.value) return;
      out.textContent = 'Looking at what would change…';
      const r = await call('useYoutube', { id: sel.value, channel_id: ctx.channelId, preview: true });
      out.textContent = '';
      if (!r.ok) { say(r); out.append(h('p', { class: 'yt-help', 'data-tone': 'warning' }, r.message || 'Could not look.')); return; }
      const items = (r.items || []).filter((x) => x.action !== 'same');
      const ul = h('ul', { class: 'yt-checks', id: 'yt-pf-avatar-items' });
      for (const it of items) {
        if (it.action === 'diff') ul.append(h('li', { 'data-key': it.key }, h('label', {}, h('input', { type: 'checkbox', class: 'yt-pf-avatar-diff', 'data-key': it.key }), ` ${it.label}: `, h('i', {}, it.book || '(empty)'), ' → ', h('b', {}, it.avatar || '(empty)'))));
        else ul.append(h('li', { 'data-key': it.key }, `＋ ${it.label}: `, h('b', {}, it.avatar || '')));
      }
      if (!items.length) ul.append(h('li', {}, 'The host already matches this avatar.'));
      const name = sel.selectedOptions[0] ? sel.selectedOptions[0].textContent.split(' — ')[0] : 'the avatar';
      out.append(h('p', { class: 'yt-help' }, items.some((x) => x.action === 'diff') ? 'Empty parts are filled. Parts the channel already has change only when you tick them.' : 'Empty parts are filled.'), ul,
        h('button', { type: 'button', id: 'yt-pf-avatar-go', class: 'primary', onclick: go }, `✔ Make ${name} the host`));
    }
    async function go(e) {
      const b = e.currentTarget; b.disabled = true;
      const apply = [...out.querySelectorAll('.yt-pf-avatar-diff')].filter((x) => x.checked).map((x) => x.dataset.key);
      const r = await call('useYoutube', { id: sel.value, channel_id: ctx.channelId, apply, channel_name: ctx.channelName || undefined });
      b.disabled = false;
      say(r);
      if (r.ok) { out.textContent = ''; out.append(h('p', { class: 'yt-help' }, r.message || 'Done.')); if (typeof ctx.reload === 'function') await ctx.reload(); }
    }
    return box;
  }
  window.AvYtPick = { mount };
})();
