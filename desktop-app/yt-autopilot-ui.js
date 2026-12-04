'use strict';
/*
 * yt-autopilot-ui.js — the 📺 YouTube tab's "🤖 Autopilot" view (the engine is yt-autopilot.js + yt-autofill.js).
 *   • per channel: the mode — Off · 🤖 Autopilot (Alfred's yt.* changes run without a card) · 🗳 Round Table (only
 *     what 2 of the AIs agree on) — switched by YOU only; the daily limits; Alfred's local AI as an extra voter;
 *   • ✨ Suggest a set-up: an idea or a channel → the AIs' complete set-up as a preview, section by section (before →
 *     after, with the notes) → ✔ Apply the ticked sections;
 *   • the activity log: what Alfred changed, before → after, why, which AI suggested it, the votes — ↩ Undo each one
 *     (an uploaded video: 🔒 Set private, never deleted);
 *   • ⏹ Stop Autopilot — here and in the bar above the tab (shown while any channel is on).
 * Adds its own sub-tab and view. Talks only to window.api.yt. Every AI / user text goes in with textContent.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const api = (window.api && window.api.yt) || null;
  const bar = $('yt-sub-settings') && $('yt-sub-settings').parentElement;
  const after = $('yt-view-settings');
  if (!bar || !after) return;
  const st = { channelId: '', suggestion: null, data: null };
  const CAPS = [['uploads_per_day', 'Uploads a day', 'never more than today\'s YouTube allowance'], ['replies_per_day', 'Comment replies a day', ''], ['remakes_per_day', 'Remakes a day', ''], ['ai_calls_per_day', 'AI calls a day', 'votes count too'], ['changes_per_day', 'Changes a day', 'everything Alfred does']];
  const OUTCOME = { done: '✅', failed: '⚠️', blocked: '⛔', 'no-agreement': '🗳✖', paused: '⏸', cap: '🧢', undone: '↩', switched: '🔀', stopped: '⏹' };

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
  const btn = (label, attrs, fn) => h('button', Object.assign({ type: 'button' }, attrs || {}, { onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } finally { b.disabled = false; } } }), label);
  const L = (label, input, note) => h('div', {}, h('label', { class: 'sd-l', for: input.id || null }, label), input, note ? h('div', { class: 'sd-hint' }, note) : null);

  // ------------------------------------------------------------ the sub-tab + the ⏹ in the bar
  const tab = h('button', { class: 'sd-subtab', id: 'yt-sub-autopilot', role: 'tab', 'aria-selected': 'false', 'aria-controls': 'yt-view-autopilot' }, '🤖 Autopilot');
  bar.insertBefore(tab, $('yt-sub-settings'));
  const view = h('div', { id: 'yt-view-autopilot', role: 'tabpanel', 'aria-labelledby': 'yt-sub-autopilot', hidden: true });
  after.parentElement.insertBefore(view, after);
  function showMine() {
    for (const b of bar.querySelectorAll('.sd-subtab')) b.setAttribute('aria-selected', String(b === tab));
    for (const v of after.parentElement.querySelectorAll('[id^="yt-view-"]')) v.hidden = v !== view;
    render();
  }
  tab.addEventListener('click', showMine);
  for (const b of bar.querySelectorAll('.sd-subtab')) if (b !== tab) b.addEventListener('click', () => { view.hidden = true; tab.setAttribute('aria-selected', 'false'); });
  window.ytAutopilotShow = showMine;
  const ytBar = $('yt-bar');
  const barStop = h('button', { type: 'button', id: 'btn-yt-ap-stop-bar', class: 'danger', hidden: true, title: 'Stop Autopilot / Round Table on every channel — Alfred asks first again' }, '⏹ Stop Autopilot');
  barStop.addEventListener('click', () => stopAll());
  if (ytBar) ytBar.append(barStop);
  async function stopAll(cid) {
    const r = await call('autopilotStop', cid ? { channel_id: cid } : {});
    say(r);
    await refreshBar();
    if (!view.hidden) render();
  }
  async function refreshBar() {
    const r = await call('autopilot', { limit: 1 });
    barStop.hidden = !(r && r.ok && r.any_on);
    return r;
  }

  // ------------------------------------------------------------ render
  async function render() {
    const r = await call('autopilot', { limit: 80 });
    view.textContent = '';
    if (!r.ok) { view.append(h('p', {}, r.message || 'Autopilot is not available.')); return; }
    st.data = r;
    barStop.hidden = !r.any_on;
    const chans = r.channels || [];
    view.append(suggestCard(chans));
    if (!chans.length) { view.append(h('p', { class: 'sd-hint' }, 'Make a channel first (📡 Channels), or let ✨ Suggest make one from an idea.')); return; }
    if (!chans.some((c) => c.id === st.channelId)) st.channelId = chans[0].id;
    const c = chans.find((x) => x.id === st.channelId);
    view.append(modeCard(chans, c, r));
    view.append(logCard(r.log || [], c));
  }

  function modeCard(chans, c, r) {
    const sel = h('select', { id: 'yt-ap-channel', 'aria-label': 'Channel', onchange: (e) => { st.channelId = e.target.value; render(); } }, chans.map((x) => h('option', { value: x.id, selected: x.id === c.id }, `${x.name} — ${x.mode_label}`)));
    const radios = ['off', 'autopilot', 'roundtable'].map((m) => {
      const id = `yt-ap-mode-${m}`;
      const input = h('input', { type: 'radio', name: 'yt-ap-mode', id, value: m, checked: c.mode === m });
      input.addEventListener('change', async () => {
        if (m !== 'off') {
          const text = m === 'autopilot'
            ? `Turn 🤖 Autopilot on for “${c.name}”? Alfred will make, approve, schedule and publish episodes and reply to comments for this channel WITHOUT asking you — within the limits below; the checks still block anything unsafe and you can ⏹ stop and ↩ undo at any time.`
            : `Turn 🗳 Round Table on for “${c.name}”? Every decision is put to ChatGPT, Claude and Gemini; Alfred only does what at least two of them agree on — without asking you.`;
          if (!window.confirm(text)) { render(); return; }
        }
        say(await call('autopilotSet', { channel_id: c.id, mode: m }));
        render();
      });
      return h('label', { class: 'sd-check', for: id }, input, ` ${r.labels[m]}`);
    });
    const caps = CAPS.map(([k, label, note]) => L(label, h('input', { type: 'number', id: `yt-ap-cap-${k}`, min: '0', max: String((r.cap_max || {})[k] || 999), value: c.caps[k] }), `${note ? `${note} · ` : ''}today: ${c.used[k.replace('_per_day', '')] || 0}${k === 'uploads_per_day' && c.limits && c.limits.quota_uploads_left != null ? ` · the allowance has room for ${c.limits.quota_uploads_left}` : ''}`));
    const local = h('input', { type: 'checkbox', id: 'yt-ap-local', checked: c.roundtable && c.roundtable.local_voter });
    const pub = h('input', { type: 'checkbox', id: 'yt-ap-notify', checked: c.notify_published !== false });
    const save = btn('💾 Save limits', { id: 'btn-yt-ap-save' }, async () => {
      const capsOut = {}; for (const [k] of CAPS) capsOut[k] = Number($(`yt-ap-cap-${k}`).value);
      say(await call('autopilotSet', { channel_id: c.id, caps: capsOut, roundtable: { local_voter: local.checked }, notify_published: pub.checked }), 'Saved.');
      render();
    });
    const voters = (c.voters || []).length;
    return h('section', { class: 'sd-card' },
      h('h3', {}, '🤖 Autopilot for 🎩 Alfred'),
      L('Channel', sel),
      h('div', { class: 'sd-row', role: 'radiogroup', 'aria-label': 'Mode' }, radios),
      h('p', { class: 'sd-hint' }, c.mode === 'off'
        ? 'Off: Alfred shows you an "I will" card before every change.'
        : c.mode === 'autopilot' ? '🤖 On: Alfred runs this channel by himself — every change is in the log below, with ↩ Undo.'
          : `🗳 On: only what at least 2 AIs agree on is done (${voters} can vote right now${voters < 2 ? ' — paused until two can' : ''}). Each vote and reason is in the log.`),
      h('p', { class: 'sd-hint' }, 'Always asks you, whatever the mode: removing a channel, deleting a YouTube video (never done — an undo sets it private), connecting YouTube, your OAuth client, picking files from your computer.'),
      h('div', { class: 'yt-form' }, caps, L('🗳 Alfred\'s local AI votes too', local), L('Tell me about every published video', pub)),
      h('div', { class: 'sd-row' }, save, btn('⏹ Stop Autopilot', { id: 'btn-yt-ap-stop', class: 'danger' }, () => stopAll())));
  }

  // ------------------------------------------------------------ ✨ suggest a set-up
  function suggestCard(chans) {
    const target = h('select', { id: 'yt-af-target', 'aria-label': 'For' }, h('option', { value: '' }, '＋ a new channel'), chans.map((x) => h('option', { value: x.id, selected: x.id === st.channelId && !!st.suggestion && st.suggestion.channel_id === x.id }, `improve “${x.name}”`)));
    const idea = h('textarea', { id: 'yt-af-idea', rows: '2', maxlength: '1500', placeholder: 'e.g. a channel about deep-sea creatures for teens' });
    const note = h('input', { type: 'text', id: 'yt-af-note', maxlength: '800', placeholder: 'anything the AIs should keep in mind (optional)' });
    const out = h('div', { id: 'yt-af-preview' });
    const go = btn('✨ Suggest a set-up', { id: 'btn-yt-af-suggest' }, async () => {
      notice('Asking the AIs for a set-up — this takes a minute…');
      const r = await call('autofill', target.value ? { channel_id: target.value, note: note.value } : { idea: idea.value, note: note.value });
      if (!say(r, 'Here is the suggestion — tick what to keep and press ✔ Apply.').ok) return;
      st.suggestion = r.suggestion; st.labels = r.labels;
      drawPreview(out);
    });
    if (st.suggestion) drawPreview(out);
    return h('section', { class: 'sd-card' }, h('h3', {}, '✨ Fill it in from the AIs\' suggestions'),
      h('p', { class: 'sd-hint' }, 'The channel\'s writer AI suggests everything (channel, profile and host, key facts, content, brand, workflows, languages, insight, comments) and a second AI checks it. Only what is installed here is picked; music only from your own files.'),
      h('div', { class: 'yt-form' }, L('For', target), L('Idea (for a new channel)', idea), L('Note', note)), h('div', { class: 'sd-row' }, go), out);
  }
  function drawPreview(out) {
    const s = st.suggestion; out.textContent = '';
    if (!s) return;
    const labels = st.labels || {};
    out.append(h('p', {}, `By ${s.by || 'an AI'}${s.reviewed_by ? `, checked by ${s.reviewed_by}` : ''}${s.why ? ` — ${s.why}` : ''}`));
    for (const n of s.notes || []) out.append(h('p', { class: 'sd-hint' }, `ℹ ${n}`));
    const boxes = [];
    for (const [sec, rows] of Object.entries(s.diff || {})) {
      if (!rows.length) continue;
      const cb = h('input', { type: 'checkbox', 'data-section': sec, id: `yt-af-sec-${sec}`, checked: true });
      boxes.push(cb);
      const table = h('table', { class: 'yt-table' }, h('tr', {}, h('th', {}, 'Field'), h('th', {}, 'Now'), h('th', {}, 'Suggested')), rows.map((r) => h('tr', {}, h('td', {}, r.path), h('td', {}, r.before), h('td', {}, r.after))));
      out.append(h('details', { open: true }, h('summary', {}, h('label', { for: cb.id }, cb, ` ${labels[sec] || sec} (${rows.length})`)), table));
    }
    if (!boxes.length) { out.append(h('p', {}, 'Nothing to change — the channel already matches the suggestion.')); return; }
    const pics = h('input', { type: 'checkbox', id: 'yt-af-pictures', checked: true });
    out.append(h('div', { class: 'sd-row' }, h('label', { class: 'sd-check', for: pics.id }, pics, ' make 🧪 host test pictures and pick the main one'),
      btn('✔ Apply the ticked sections', { id: 'btn-yt-af-apply' }, async () => {
        const sections = boxes.filter((b) => b.checked).map((b) => b.dataset.section);
        if (!sections.length) { notice('Tick at least one section.', 'error'); return; }
        const r = await call('autofillApply', { suggestion_id: s.id, sections, pictures: pics.checked });
        if (say(r).ok) { st.channelId = r.channel_id || st.channelId; st.suggestion = null; render(); }
      }),
      btn('✖ Discard', { id: 'btn-yt-af-discard' }, async () => { st.suggestion = null; out.textContent = ''; })));
  }

  // ------------------------------------------------------------ the activity log
  function logCard(entries, c) {
    const list = h('ol', { class: 'yt-claims', id: 'yt-ap-log' });
    for (const e of entries.filter((x) => x.channel_id === c.id)) {
      const li = h('li', { 'data-entry': e.id, 'data-outcome': e.outcome });
      li.append(h('div', {}, h('b', {}, `${OUTCOME[e.outcome] || '•'} ${e.title || e.action}`), ` · ${when(e.at)}${e.mode && e.mode !== 'off' ? ` · ${e.mode === 'roundtable' ? '🗳' : '🤖'}` : ''}${e.suggested_by ? ` · suggested by ${e.suggested_by}` : ''}`));
      if (e.message) li.append(h('div', {}, e.message));
      if (e.why) li.append(h('div', { class: 'sd-hint' }, `Why: ${e.why}`));
      if (Array.isArray(e.votes) && e.votes.length) li.append(h('ul', {}, e.votes.map((v) => h('li', {}, `${v.section ? `[${v.section}] ` : ''}${v.label || v.who}: ${v.vote || (v.pick && v.pick !== 'none' ? `picked ${v.pick}` : 'no vote')}${v.error ? ` (${v.error === 'NOT_AVAILABLE' ? 'not available' : v.error})` : ''}${v.reason ? ` — ${v.reason}` : ''}`))));
      if (Array.isArray(e.proposals) && e.proposals.length) li.append(h('ul', {}, e.proposals.map((p) => h('li', {}, `${p.label || p.who} proposed: ${p.text}`))));
      if (Array.isArray(e.changes) && e.changes.length) li.append(h('table', { class: 'yt-table' }, e.changes.slice(0, 30).map((x) => h('tr', {}, h('td', {}, x.path), h('td', {}, x.before), h('td', {}, '→'), h('td', {}, x.after)))));
      if (e.undo && e.undo.can && !e.undone_at) {
        const priv = e.undo.kind === 'approve';
        li.append(h('div', { class: 'sd-row' }, btn(priv ? '🔒 Set private' : (e.undo.label || '↩ Undo'), { 'data-undo': e.id }, async () => {
          let r = await call('autopilotUndo', { channel_id: c.id, entry_id: e.id, private: priv });
          if (r && r.error === 'UPLOADED' && r.can_private && window.confirm(`${r.message} Set it private?`)) r = await call('autopilotUndo', { channel_id: c.id, entry_id: e.id, private: true });
          say(r); render();
        })));
      } else if (e.undone_at) li.append(h('div', { class: 'sd-hint' }, `↩ undone ${when(e.undone_at)}`));
      else if (e.undo && e.undo.note) li.append(h('div', { class: 'sd-hint' }, e.undo.note));
      list.append(li);
    }
    if (!list.children.length) list.append(h('li', {}, 'Nothing yet.'));
    return h('section', { class: 'sd-card' }, h('h3', {}, '📜 What Alfred did'), list);
  }

  if (api && typeof api.onEvent === 'function') api.onEvent((ev) => { if (ev && ev.type === 'autopilot') { refreshBar(); if (!view.hidden && !st.suggestion) render(); } });
  refreshBar();
})();
