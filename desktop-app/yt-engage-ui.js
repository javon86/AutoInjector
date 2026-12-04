'use strict';
/*
 * yt-engage-ui.js — the 📺 YouTube tab's "💬 Comments & phone" view (the engine is yt-engage.js in main).
 *   • per channel: draft a pinned comment for each episode, draft replies to new comments (how often, how far back,
 *     how many a day, which AI, the style) and what the 📱 phone app shows / tells you;
 *   • per episode: the pinned-comment draft (✍ draft again · 💾 save · ✔ approve → posted when the video is public ·
 *     skip), and once posted its link to pin it in ONE click (YouTube's API has no pin); the reply drafts under each
 *     viewer comment (✔ post · skip). Nothing is posted without your approval.
 * It adds its own sub-tab button and view (yt-studio.js keeps the other five). Talks only to window.api.yt.
 * Every text from a viewer or an AI is shown with textContent / input values (never as HTML).
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const api = (window.api && window.api.yt) || null;
  const bar = $('yt-sub-settings') && $('yt-sub-settings').parentElement;
  const after = $('yt-view-settings');
  if (!bar || !after) return;

  const WRITERS = [['channel', 'The channel\'s writer'], ['auto', 'Automatic (first free)'], ['local', '🎩 Alfred\'s local AI'], ['chatgpt', 'ChatGPT pane'], ['claude', 'Claude pane'], ['gemini', 'Gemini pane']];
  const st = { channelId: '', busy: false };

  async function call(fn, arg) {
    if (!api || typeof api[fn] !== 'function') return { ok: false, error: 'NO_API', message: 'This part of the app is not available (restart AutoInjector).' };
    try { return (await api[fn](arg)) || { ok: false }; } catch (e) { return { ok: false, error: 'ERROR', message: String((e && e.message) || e) }; }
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
  function when(iso) { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function notice(text, tone) {
    const n = $('yt-notice'); if (!n) return;
    n.textContent = ''; n.hidden = !text; n.dataset.tone = tone || 'ok';
    if (text) n.append(h('span', { style: 'flex:1 1 auto;' }, text), h('button', { type: 'button', 'aria-label': 'Close', onclick: () => { n.hidden = true; } }, '✕'));
  }
  function say(r, okText) { if (r && r.ok) { if (okText || r.message) notice(okText || r.message, 'ok'); } else notice((r && (r.message || r.error)) || 'That didn\'t work.', 'error'); return r; }
  function openUrl(u) { try { if (window.api && window.api.openExternal) window.api.openExternal(u); else window.open(u); } catch (_) {} }
  const btn = (label, attrs, fn) => h('button', Object.assign({ type: 'button' }, attrs || {}, { onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } finally { b.disabled = false; } } }), label);

  // ------------------------------------------------------------ the sub-tab
  const tab = h('button', { class: 'sd-subtab', id: 'yt-sub-engage', role: 'tab', 'aria-selected': 'false', 'aria-controls': 'yt-view-engage' }, '💬 Comments & phone');
  bar.insertBefore(tab, $('yt-sub-settings'));
  const view = h('div', { id: 'yt-view-engage', role: 'tabpanel', 'aria-labelledby': 'yt-sub-engage', hidden: true });
  after.parentElement.insertBefore(view, after);
  function showMine() {
    for (const b of bar.querySelectorAll('.sd-subtab')) b.setAttribute('aria-selected', String(b === tab));
    for (const v of after.parentElement.querySelectorAll('[id^="yt-view-"]')) v.hidden = v !== view;
    render();
  }
  tab.addEventListener('click', showMine);
  for (const b of bar.querySelectorAll('.sd-subtab')) if (b !== tab) b.addEventListener('click', () => { view.hidden = true; tab.setAttribute('aria-selected', 'false'); });
  window.ytEngageShow = showMine;

  // ------------------------------------------------------------ settings for one channel
  async function settingsCard(channels) {
    const sel = h('select', { id: 'yt-en-channel', 'aria-label': 'Channel', onchange: (e) => { st.channelId = e.target.value; render(); } }, channels.map((c) => h('option', { value: c.id, selected: c.id === st.channelId }, c.name)));
    const r = await call('engageSettings', { channel_id: st.channelId });
    const s = (r.ok && r.settings) || { comments: {}, phone: {} };
    const c = s.comments || {}; const p = s.phone || {};
    const f = {
      pinned: h('input', { type: 'checkbox', id: 'yt-en-pinned', checked: c.pinned !== false }),
      replies: h('input', { type: 'checkbox', id: 'yt-en-replies', checked: c.replies !== false }),
      hours: h('input', { type: 'number', id: 'yt-en-hours', min: '1', max: '72', value: c.check_hours || 6 }),
      days: h('input', { type: 'number', id: 'yt-en-days', min: '1', max: '90', value: c.days_back || 14 }),
      max: h('input', { type: 'number', id: 'yt-en-max', min: '0', max: '200', value: c.max_replies_per_day == null ? 20 : c.max_replies_per_day }),
      writer: h('select', { id: 'yt-en-writer' }, WRITERS.map(([k, l]) => h('option', { value: k, selected: (c.writer || 'channel') === k }, l))),
      style: h('input', { type: 'text', id: 'yt-en-style', maxlength: '400', value: c.style || '', placeholder: 'e.g. warm, a little nerdy, sign off with — the Ocean Facts team' }),
      show: h('input', { type: 'checkbox', id: 'yt-en-phone-show', checked: p.show !== false }),
      ready: h('input', { type: 'checkbox', id: 'yt-en-phone-ready', checked: p.notify_ready !== false }),
      failed: h('input', { type: 'checkbox', id: 'yt-en-phone-failed', checked: p.notify_failed !== false }),
    };
    const L = (label, input) => h('div', {}, h('label', { class: 'sd-l', for: input.id }, label), input);
    return h('div', { class: 'sd-card', style: 'margin-bottom:10px;', id: 'yt-en-settings' },
      h('div', { class: 'sd-row' }, h('h3', { style: 'margin:0;flex:1 1 auto;' }, '💬 Comments & 📱 phone'), h('span', { style: 'flex:0 1 220px;' }, sel)),
      h('div', { class: 'yt-form' },
        h('label', {}, f.pinned, ' ✍ Draft a pinned comment for each new episode'), h('label', {}, f.replies, ' 💬 Draft replies to new comments (live videos)'),
        L('Look for new comments every (hours)', f.hours), L('…on videos from the last (days)', f.days), L('Replies posted per day, at most', f.max), L('Written by', f.writer),
        h('div', { class: 'yt-wide' }, L('Comment style (optional)', f.style)),
        h('label', {}, f.show, ' 📱 Show this channel in the phone app'), h('label', {}, f.ready, ' 📱 Tell my phone when an episode is ready'), h('label', {}, f.failed, ' 📱 Tell my phone when an upload fails')),
      h('div', { class: 'sd-row', style: 'margin-top:8px;' }, btn('💾 Save', { class: 'primary', id: 'btn-yt-en-save' }, async () => {
        const x = await call('engageSettings', { channel_id: st.channelId, settings: { comments: { pinned: f.pinned.checked, replies: f.replies.checked, check_hours: Number(f.hours.value), days_back: Number(f.days.value), max_replies_per_day: Number(f.max.value), writer: f.writer.value, style: f.style.value }, phone: { show: f.show.checked, notify_ready: f.ready.checked, notify_failed: f.failed.checked } } });
        say(x, 'Saved.');
      })),
      h('details', {}, h('summary', {}, 'Good to know'), h('ul', { class: 'yt-help' },
        h('li', {}, 'Nothing is ever posted without your approval. An approved pinned comment waits until the video is public, then it is posted.'),
        h('li', {}, 'YouTube\'s API has no way to pin a comment: once it is posted, press “📌 Open to pin” → ⋮ → Pin. One click.'),
        h('li', {}, 'Posting needs Google\'s “manage your YouTube account” (youtube.force-ssl) permission: if YouTube was connected before this feature, press 🔗 Connect YouTube once more (⚙ Settings).'),
        h('li', {}, 'Quota: reading comments costs 1 unit, each posted comment or reply 50 (an upload ~1 600, of 10 000 a day).'),
        h('li', {}, 'Phone notifications work on the phone app\'s 🔒 secure link after you allow them on the phone (iPhone: Add to Home Screen first).'))));
  }

  // ------------------------------------------------------------ one episode
  function pinnedBlock(ep, canPost) {
    const p = ep.pinned || null;
    const posted = p && p.status === 'posted';
    const ta = h('textarea', { rows: '3', class: 'yt-en-pinned-text', 'aria-label': 'Pinned comment', maxlength: '2000', disabled: posted || null });
    ta.value = (p && p.text) || '';
    const note = h('input', { type: 'text', maxlength: '300', placeholder: 'Ask for a change (optional)', class: 'yt-en-note' });
    const status = !p ? 'No draft yet.' : p.status === 'draft' ? `Draft by ${p.by || 'the AI'} — check it, then approve.` : p.status === 'approved' ? `✔ Approved — ${ep.live ? 'posting…' : `posted when the video is public${ep.live_at ? ` (${when(ep.live_at)})` : ''}`}.${p.error ? ` Last try: ${p.error.message}` : ''}` : p.status === 'posted' ? `📌 Posted ${when(p.posted_at)} — now pin it on YouTube (⋮ → Pin).` : p.status === 'skipped' ? 'Skipped for this episode.' : '';
    const row = h('div', { class: 'sd-row', style: 'margin-top:6px;' });
    if (posted) {
      row.append(h('button', { type: 'button', class: 'primary', onclick: () => openUrl(p.url) }, '📌 Open to pin'), ep.studio_url ? h('button', { type: 'button', onclick: () => openUrl(ep.studio_url) }, 'All comments in Studio') : null);
    } else {
      row.append(
        btn(p ? '✍ Draft again' : '✍ Draft', { 'data-act': 'draft' }, async () => { notice('The AI is writing the comment…'); say(await call('commentDraft', { id: ep.id, kind: 'pinned', note: note.value.trim() || undefined, force: true })); render(); }),
        h('span', { style: 'flex:1 1 180px;' }, note),
        btn('💾 Save', { 'data-act': 'save' }, async () => { say(await call('commentUpdate', { id: ep.id, kind: 'pinned', text: ta.value }), 'Saved.'); render(); }),
        btn(ep.live ? '✔ Approve & post' : '✔ Approve', { class: 'primary', 'data-act': 'approve', title: canPost ? null : 'Connect YouTube first (⚙ Settings)' }, async () => {
          if (ep.live && !confirm('Post this comment under the video now?')) return;
          say(await call('commentPost', { id: ep.id, kind: 'pinned', text: ta.value })); render();
        }),
        p && p.status !== 'skipped' ? btn('Skip', { 'data-act': 'skip' }, async () => { say(await call('commentUpdate', { id: ep.id, kind: 'pinned', skip: true })); render(); }) : null,
        p && p.status === 'approved' ? btn('Undo approval', { 'data-act': 'unapprove' }, async () => { say(await call('commentUpdate', { id: ep.id, kind: 'pinned', text: ta.value, unapprove: true }), 'Back to a draft.'); render(); }) : null);
    }
    return h('div', { class: 'yt-en-pinned' }, h('div', { class: 'sd-l' }, '📌 Pinned comment'), ta, h('div', { class: 'yt-help' }, status), row);
  }
  function repliesBlock(ep, canPost) {
    const box = h('div', { class: 'yt-en-replies', style: 'margin-top:10px;' }, h('div', { class: 'sd-row' }, h('span', { class: 'sd-l', style: 'flex:1 1 auto;' }, `💬 Replies${ep.checked_at ? ` — comments last read ${when(ep.checked_at)}` : ''}`),
      ep.live ? btn('📥 Read new comments', { 'data-act': 'read', disabled: canPost ? null : true }, async () => { notice('Reading the new comments…'); say(await call('commentDraft', { id: ep.id, kind: 'replies' })); render(); }) : h('span', { class: 'yt-help' }, ep.live_note || '')));
    const list = (ep.replies || []).filter((r) => r.status !== 'skipped' || r.skip_reason !== 'you skipped it').slice(-30).reverse();
    for (const r of list) {
      const ta = h('textarea', { rows: '2', 'aria-label': 'Reply', maxlength: '2000', disabled: r.status === 'posted' || null });
      ta.value = r.draft || '';
      box.append(h('div', { class: 'yt-en-reply', 'data-id': r.id, style: 'border-top:1px solid #222;padding:6px 0;' },
        h('div', { class: 'yt-help' }, h('b', {}, r.author || 'A viewer'), ` · ${when(r.comment_at)}${r.likes ? ` · 👍 ${r.likes}` : ''}`),
        h('div', { style: 'white-space:pre-wrap;margin:2px 0 4px;' }, r.comment),
        r.status === 'skipped' ? h('div', { class: 'yt-help' }, `The AI skipped it: ${r.skip_reason || ''}`) : ta,
        h('div', { class: 'sd-row' },
          r.status === 'posted' ? h('span', { class: 'yt-help' }, `✔ Replied ${when(r.posted_at)}`) : r.status === 'skipped' ? btn('✍ Reply anyway', {}, async () => { say(await call('commentUpdate', { id: ep.id, kind: 'reply', reply_id: r.id, text: '' })); render(); })
            : [btn('✔ Post reply', { class: 'primary', 'data-act': 'post-reply', disabled: canPost ? null : true }, async () => { say(await call('commentPost', { id: ep.id, kind: 'reply', reply_id: r.id, text: ta.value })); render(); }),
              btn('💾', { title: 'Save the edit' }, async () => { say(await call('commentUpdate', { id: ep.id, kind: 'reply', reply_id: r.id, text: ta.value }), 'Saved.'); }),
              btn('Skip', { 'data-act': 'skip-reply' }, async () => { say(await call('commentUpdate', { id: ep.id, kind: 'reply', reply_id: r.id, skip: true })); render(); })],
          r.error ? h('span', { class: 'yt-help' }, `⚠ ${r.error.message}`) : null)));
    }
    if (!list.length && ep.live) box.append(h('p', { class: 'yt-help' }, 'No reply drafts. New comments are read by themselves (see the settings above), or press 📥.'));
    return box;
  }

  async function render() {
    if (st.busy) return;
    st.busy = true;
    try {
      const ch = await call('channels');
      const channels = (ch.ok && ch.channels) || [];
      view.textContent = '';
      if (!channels.length) { view.append(h('p', { class: 'yt-help' }, 'Make a channel first (📡 Channels).')); return; }
      if (!channels.some((c) => c.id === st.channelId)) st.channelId = channels[0].id;
      view.append(await settingsCard(channels));
      const r = await call('comments', { channel_id: st.channelId });
      if (r.needs) view.append(h('div', { class: 'sd-card', id: 'yt-en-needs', style: 'margin-bottom:10px;border-color:#6b5a2a;' }, h('b', {}, '🔗 '), r.needs.message));
      const eps = (r.ok && r.episodes) || [];
      if (!eps.length) { view.append(h('p', { class: 'yt-help', id: 'yt-en-empty' }, 'No episodes here yet: an episode gets its pinned-comment draft when it reaches ✔ Review.')); return; }
      for (const ep of eps) {
        view.append(h('div', { class: 'sd-card', style: 'margin-bottom:10px;', 'data-id': ep.id, 'data-testid': 'yt-en-episode' },
          h('div', { class: 'sd-row' }, h('b', { style: 'flex:1 1 auto;' }, ep.title || '(untitled)'), h('span', { class: 'yt-chip', 'data-state': ep.state }, ep.live ? '🟢 Public' : ep.state), ep.waiting ? h('span', { class: 'yt-help' }, `${ep.waiting} waiting for you`) : null),
          pinnedBlock(ep, r.can_post), ['scheduled', 'published'].includes(ep.state) ? repliesBlock(ep, r.can_post) : null));
      }
    } finally { st.busy = false; }
  }
  if (api && api.onEvent) api.onEvent((ev) => { if (ev && ev.type === 'engage' && !view.hidden && !view.contains(document.activeElement)) render(); });
})();
