'use strict';
/*
 * yt-studio.js — the 📺 YouTube tab in the control panel (the engine is yt-main.js / yt-*.js in main).
 *   📋 Episodes   every episode of every channel with its state, what it is doing now, ＋ Make an episode
 *   ✔ Review      the queue "Show me first" waits in: the video player, the thumbnails (pick one), the title /
 *                 description / tags / category / kids / synthetic-content label, the publish time, the script
 *                 with the second AI's notes, the checks — ✔ Approve · 💾 Save · 🔁 Remake a part · ✖ Drop
 *   📅 Calendar   the cadence's slots for the next two weeks and which episode fills each
 *   📡 Channels   each channel's settings (topics, format, look, music, metadata style, cadence, approval mode, which
 *                 AI writes / reviews) and its 🪪 Profile (yt-profile-ui.js: about, age, the host, key facts, sisters)
 *   ⚙ Settings   the scheduler (make-ahead days, idle only …), connect YouTube (your own OAuth client), help
 * Talks only to window.api.yt. Every text the user or an AI wrote is shown with textContent (never as HTML).
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const api = (window.api && window.api.yt) || null;
  if (!$('youtube-tab')) return;

  const STATE_LABEL = { idea: '💡 Idea', script: '📝 Script', voice: '🎙 Voice', visuals: '🖼 Pictures', assembled: '🎞 Video', thumbnail: '🖼 Thumbnail', metadata: '🏷 Title & tags', review: '👀 Waiting for you', approved: '✔ Approved', uploading: '⬆ Uploading', scheduled: '⏰ Scheduled', published: '✅ Published', failed: '⚠ Failed', dropped: '✖ Dropped', empty: '— empty slot', missed: '⌛ Missed (nothing was made)' };
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const WRITER_LABEL = { auto: 'Automatic (first free)', local: '🎩 Alfred\'s local AI', chatgpt: 'ChatGPT pane', claude: 'Claude pane', gemini: 'Gemini pane' };
  const REMAKE_PARTS = [['script', '📝 Script (and everything after it)'], ['voice', '🎙 Voice'], ['visuals', '🖼 All pictures'], ['video', '🎞 Video (put together again)'], ['thumbnail', '🖼 Thumbnail'], ['metadata', '🏷 Title, description, tags']];
  const st = { loaded: false, view: 'episodes', channels: [], categories: {}, status: null, reviewId: null, channelId: null, filter: '', progress: {}, profile: false };
  const pf = () => window.ytProfileUI || null; // 🪪 the channel profile page (yt-profile-ui.js)

  async function call(fn, ...args) {
    if (!api || typeof api[fn] !== 'function') return { ok: false, error: 'NO_API', message: 'This part of the app is not available (restart AutoInjector).' };
    try { return (await api[fn](...args)) || { ok: false }; } catch (e) { return { ok: false, error: 'ERROR', message: String((e && e.message) || e) }; }
  }
  /** h('div', { class, id, onclick, … }, child, 'text', …) — text children become text nodes. */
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
  const field = (label, input, wide) => h('div', { class: wide ? 'yt-wide' : null }, h('label', { class: 'sd-l', for: input.id || null }, label), input);
  const chip = (state) => h('span', { class: 'yt-chip', 'data-state': state }, STATE_LABEL[state] || state);
  function when(iso) { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function toLocalInput(iso) { if (!iso) return ''; const d = new Date(iso); if (Number.isNaN(d.getTime())) return ''; const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; }
  function fromLocalInput(v) { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); }
  function chName(id) { const c = st.channels.find((x) => x.id === id); return c ? c.name : ''; }
  function notice(text, tone) {
    const n = $('yt-notice'); if (!n) return;
    n.textContent = ''; n.hidden = !text; n.dataset.tone = tone || 'ok';
    if (text) n.append(h('span', { style: 'flex:1 1 auto;' }, text), h('button', { type: 'button', 'aria-label': 'Close', onclick: () => { n.hidden = true; } }, '✕'));
  }
  function say(r, okText) { if (r && r.ok) { if (okText || r.message) notice(okText || r.message, 'ok'); } else notice((r && (r.message || r.error)) || 'That didn\'t work.', 'error'); return r; }

  // ------------------------------------------------------------ the tab
  const OTHER = [['tab-app-main', 'wrap'], ['tab-app-akowe', 'akowe-tab'], ['tab-app-images', 'images-tab'], ['tab-app-video', 'video-tab']];
  function showTab() {
    document.body.dataset.appTab = 'youtube';
    for (const [b, p] of OTHER) { if ($(b)) $(b).setAttribute('aria-selected', 'false'); if (p !== 'wrap' && $(p)) $(p).hidden = true; }
    $('tab-app-youtube').setAttribute('aria-selected', 'true');
    $('youtube-tab').hidden = false;
    try { if (window.api && window.api.akoweTab) window.api.akoweTab(false); } catch (_) {}
    if (!st.loaded) { st.loaded = true; init(); } else refresh();
  }
  function hideTab() { $('youtube-tab').hidden = true; $('tab-app-youtube').setAttribute('aria-selected', 'false'); }
  window.ytShowTab = showTab;
  $('tab-app-youtube').addEventListener('click', showTab);
  for (const [b] of OTHER) if ($(b)) $(b).addEventListener('click', () => { if (document.body.dataset.appTab !== 'youtube' || !$('youtube-tab').hidden) hideTab(); });
  // another tab shown by code (arrow keys, the wizard, Alfred): hide this one
  try { new MutationObserver(() => { if (document.body.dataset.appTab !== 'youtube' && !$('youtube-tab').hidden) hideTab(); }).observe(document.body, { attributes: true, attributeFilter: ['data-app-tab'] }); } catch (_) {}

  const VIEWS = ['episodes', 'review', 'calendar', 'channels', 'content', 'settings'].concat($('yt-sub-insight') ? ['insight'] : []); // 📈 yt-insight-ui.js
  // 🧩 the content features' UI (yt-content-ui.js) gets this tab's own helpers
  const kit = () => ({ h, field, chip, call, say, notice, st, refresh, renderReview: () => renderReview() });
  const cx = () => window.ytContentUI || null;
  if ($('yt-view-books') && window.ytBridgeUI) VIEWS.splice(VIEWS.indexOf('settings'), 0, 'books'); // 📖 Books & 🌍 Languages (yt-bridge-ui.js)
  function subTab(which) {
    st.view = which;
    for (const w of VIEWS) { $(`yt-sub-${w}`).setAttribute('aria-selected', String(w === which)); $(`yt-view-${w}`).hidden = w !== which; }
    renderView();
  }
  window.ytSubTab = subTab;
  for (const w of VIEWS) $(`yt-sub-${w}`).onclick = () => subTab(w);

  // ------------------------------------------------------------ status line
  async function refreshStatus() {
    const s = await call('status');
    st.status = s;
    if (!s.ok) { $('yt-status-text').textContent = 'YouTube: not available'; $('yt-dot').dataset.tone = 'error'; return; }
    const up = s.upload || {};
    const conn = up.connected ? `Connected${up.channel && up.channel.title ? ` to “${up.channel.title}”` : ''}` : up.available ? 'Not connected — Export only' : 'Export only (no uploader in this build)';
    const quota = up.quota && up.quota.limit ? ` · quota ${up.quota.used || 0}/${up.quota.limit}` : '';
    const run = s.running && s.running.running ? ` · making ${s.running.running.step || '…'}` : '';
    $('yt-status-text').textContent = `${conn}${quota} · ${s.channels} channel${s.channels === 1 ? '' : 's'} · ${s.review || 0} to review${run}`;
    const tone = s.running && s.running.running ? 'busy' : s.review ? 'warn' : up.connected ? 'ok' : 'standby';
    $('yt-dot').dataset.tone = tone; if ($('yt-tab-dot')) $('yt-tab-dot').dataset.tone = s.review ? 'warn' : tone === 'busy' ? 'busy' : 'off';
    $('yt-review-count').textContent = s.review ? `(${s.review})` : '';
  }
  async function loadChannels() { const r = await call('channels'); if (r.ok) { st.channels = r.channels; st.categories = r.categories || {}; st.writers = r.writers || []; st.folder = r.folder; } return r; }
  // (an open 🪪 profile page is not drawn again by a live event — that would lose what is being typed; it redraws itself after a save)
  const profileOpen = () => st.view === 'channels' && st.profile && $('yt-profile-view') && $('yt-profile-view').dataset.channel === st.channelId;
  async function refresh() { await Promise.all([refreshStatus(), loadChannels()]); if (!profileOpen()) renderView(); }
  function renderView() {
    if (st.view === 'episodes') renderEpisodes(); else if (st.view === 'review') renderReview();
    else if (st.view === 'calendar') renderCalendar(); else if (st.view === 'channels') renderChannels();
    else if (st.view === 'insight') { if (window.ytInsight) window.ytInsight.render(st.channelId); }
    else if (st.view === 'content') { if (cx()) cx().render($('yt-view-content'), kit()); }
    else if (st.view === 'books') window.ytBridgeUI.render($('yt-view-books'), { channels: st.channels, notice, reload: loadChannels }); else renderSettings();
  }

  // ------------------------------------------------------------ 📋 Episodes
  async function renderEpisodes() {
    const v = $('yt-view-episodes');
    const r = await call('episodes', st.filter ? { channel_id: st.filter } : {});
    v.textContent = '';
    if (!st.channels.length) {
      v.append(h('div', { class: 'sd-card' }, h('h3', { style: 'margin:0 0 6px;' }, 'Start a channel'), h('p', { class: 'yt-help' }, 'Make a channel profile first (niche, format, voice, look, how often to publish). Then episodes are planned ahead of your schedule and made while the PC is idle; each one waits for you to check it.'), h('button', { type: 'button', class: 'primary', id: 'btn-yt-first-channel', onclick: () => { st.channelId = null; subTab('channels'); } }, '📡 Make a channel')));
      return;
    }
    const sel = h('select', { id: 'yt-ep-filter', 'aria-label': 'Channel', onchange: (e) => { st.filter = e.target.value; renderEpisodes(); } }, h('option', { value: '' }, 'All channels'), st.channels.map((c) => h('option', { value: c.id, selected: st.filter === c.id }, c.name)));
    const topic = h('input', { type: 'text', id: 'yt-make-topic', placeholder: 'Topic (empty = a fresh one from the list or the AIs)', maxlength: '200' });
    const makeCh = h('select', { id: 'yt-make-channel', 'aria-label': 'Channel for the new episode' }, st.channels.map((c) => h('option', { value: c.id, selected: (st.filter || st.channels[0].id) === c.id }, c.name)));
    const make = h('button', { type: 'button', class: 'primary', id: 'btn-yt-make', onclick: async () => {
      make.disabled = true;
      const res = await call('make', { channel_id: makeCh.value, topic: topic.value.trim() || undefined });
      make.disabled = false; say(res); topic.value = ''; refresh();
    } }, '＋ Make an episode');
    v.append(h('div', { class: 'sd-card', style: 'margin-bottom:10px;' }, h('div', { class: 'sd-row' }, h('span', { style: 'flex:0 0 auto;' }, 'Show'), h('span', { style: 'flex:0 1 220px;' }, sel), h('span', { style: 'flex:1 1 auto;' }), h('span', { style: 'flex:0 1 180px;' }, makeCh), h('span', { style: 'flex:1 1 260px;' }, topic), make)));
    const eps = (r.ok && r.episodes) || [];
    if (!eps.length) { v.append(h('p', { class: 'yt-help' }, 'No episodes yet. Press ＋ Make an episode, or wait for the scheduler to plan the next ones.')); return; }
    const rows = eps.slice().reverse().map((e) => {
      const p = st.progress[e.id];
      const doing = e.busy ? (p ? `⏳ ${p.step}${p.total ? ` ${p.done || 0}/${p.total}` : ''}${p.note ? ` — ${p.note}` : ''}` : '⏳ working…') : e.needs === 'media' ? 'needs the voice / picture part' : e.needs === 'ai' ? 'waiting for a free AI' : e.needs === 'connect' ? 'connect YouTube again' : e.errors && e.errors.length && !['scheduled', 'published', 'review', 'approved'].includes(e.state) ? `⚠ ${e.errors[e.errors.length - 1].message}` : e.exported ? '💾 saved for a manual upload' : '';
      const acts = h('div', { class: 'sd-row' });
      if (e.state === 'review') acts.append(h('button', { type: 'button', onclick: () => { st.reviewId = e.id; subTab('review'); } }, '👀 Review'));
      if (e.busy) acts.append(h('button', { type: 'button', onclick: async () => { say(await call('step', e.id, 'stop'), 'Stopped.'); refresh(); } }, '⏹ Stop'));
      else if (['idea', 'script', 'voice', 'visuals', 'assembled', 'thumbnail', 'metadata', 'failed'].includes(e.state)) acts.append(h('button', { type: 'button', 'data-act': 'next', onclick: async () => { say(await call('step', e.id, 'next'), 'Carrying on…'); refresh(); } }, '▶ Carry on'));
      if (e.state === 'approved' && !e.busy) acts.append(h('button', { type: 'button', onclick: async () => { say(await call('step', e.id, 'upload'), 'Uploading…'); refresh(); } }, e.exported ? '⬆ Upload now' : '🔁 Retry upload'));
      if (e.youtube && e.youtube.url) acts.append(h('button', { type: 'button', onclick: () => { try { window.api.openExternal ? window.api.openExternal(e.youtube.url) : window.open(e.youtube.url); } catch (_) {} } }, '▶ On YouTube'));
      acts.append(h('button', { type: 'button', title: 'Open this episode\'s folder', onclick: async () => say(await call('step', e.id, 'open')) }, '📂'));
      if (!['scheduled', 'published', 'uploading', 'dropped'].includes(e.state)) acts.append(h('button', { type: 'button', title: 'Drop this episode', onclick: async () => { if (!confirm('Drop this episode? Its files stay on disk.')) return; say(await call('step', e.id, 'drop'), 'Dropped.'); refresh(); } }, '✖'));
      return h('tr', { 'data-id': e.id }, h('td', {}, e.thumbnail_url ? h('img', { src: e.thumbnail_url, alt: '', style: 'width:64px;height:36px;object-fit:cover;border-radius:4px;' }) : ''), h('td', {}, h('div', {}, e.title || e.topic || '(a fresh topic will be chosen)'), h('div', { class: 'yt-sub', style: 'font-size:11.5px;opacity:.7;' }, `${chName(e.channel_id)}${doing ? ` · ${doing}` : ''}`)), h('td', {}, chip(e.state)), h('td', {}, when(e.publish_at)), h('td', {}, acts));
    });
    v.append(h('table', { class: 'yt-table', id: 'yt-episodes-table' }, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Episode'), h('th', {}, 'Step'), h('th', {}, 'Publish'), h('th', {}, ''))), h('tbody', {}, rows)));
  }

  // ------------------------------------------------------------ ✔ Review
  async function renderReview() {
    const v = $('yt-view-review');
    const r = await call('review');
    v.textContent = '';
    const q = (r.ok && r.queue) || [];
    if (!q.length) { v.append(h('p', { class: 'yt-help', id: 'yt-review-empty' }, 'Nothing waits for you. Finished episodes show up here ("Show me first") before anything goes to YouTube.')); return; }
    if (!q.some((e) => e.id === st.reviewId)) st.reviewId = q[0].id;
    const list = h('div', { class: 'yt-list', role: 'list' }, q.map((e) => h('button', { type: 'button', class: 'yt-item', role: 'listitem', 'aria-current': String(e.id === st.reviewId), onclick: () => { st.reviewId = e.id; renderReview(); } },
      e.urls && e.urls.thumbnail ? h('img', { src: e.urls.thumbnail, alt: '' }) : h('span', {}, '🎞'), h('span', { class: 'yt-t' }, h('div', {}, e.meta.title || e.topic), h('div', { class: 'yt-sub' }, `${chName(e.channel_id)} · ${when(e.publish_at)}`)))));
    const ep = q.find((e) => e.id === st.reviewId);
    v.append(h('div', { class: 'yt-grid' }, list, reviewDetail(ep)));
  }
  function reviewDetail(ep) {
    const m = ep.meta || {};
    const pick = { i: Math.max(0, (ep.files.thumbnails || []).indexOf(ep.files.thumbnail)) };
    const thumbs = h('div', { class: 'yt-thumbs', role: 'group', 'aria-label': 'Thumbnails — pick one' }, (ep.urls.thumbnails || []).map((u, i) => h('button', { type: 'button', 'aria-pressed': String(i === pick.i), title: `Thumbnail ${i + 1}`, onclick: (e) => { pick.i = i; for (const b of thumbs.querySelectorAll('button')) b.setAttribute('aria-pressed', 'false'); e.currentTarget.setAttribute('aria-pressed', 'true'); } }, h('img', { src: u, alt: `Thumbnail ${i + 1}` }))));
    const title = h('input', { type: 'text', id: 'yt-rv-title', value: m.title || '', maxlength: '100' });
    const desc = h('textarea', { id: 'yt-rv-desc', rows: '5' }); desc.value = m.description || '';
    const tags = h('input', { type: 'text', id: 'yt-rv-tags', value: (m.tags || []).join(', ') });
    const cat = h('select', { id: 'yt-rv-cat' }, Object.entries(st.categories).map(([id, n]) => h('option', { value: id, selected: String(m.category) === id }, n)));
    const kids = h('input', { type: 'checkbox', id: 'yt-rv-kids', checked: m.madeForKids === true });
    const synth = h('input', { type: 'checkbox', id: 'yt-rv-synth', checked: m.syntheticMedia !== false });
    const when2 = h('input', { type: 'datetime-local', id: 'yt-rv-when', value: toLocalInput(ep.publish_at) });
    const edits = () => ({ meta: { title: title.value, description: desc.value, tags: tags.value.split(',').map((x) => x.trim()).filter(Boolean), category: cat.value, madeForKids: kids.checked, syntheticMedia: synth.checked }, publish_at: fromLocalInput(when2.value), thumbnail: pick.i });
    const part = h('select', { id: 'yt-rv-part', 'aria-label': 'Part to remake' }, REMAKE_PARTS.map(([k, l]) => h('option', { value: k }, l)));
    const note = h('input', { type: 'text', id: 'yt-rv-note', placeholder: 'What should change? (for the script; optional)', maxlength: '500' });
    const checks = ep.checks || { problems: [], warnings: [] };
    const rv = (ep.script && ep.script.review) || null;
    const msg = h('div', { id: 'yt-rv-msg', role: 'status', 'aria-live': 'polite', class: 'yt-help' });
    const btn = (label, id, fn, primary) => h('button', { type: 'button', id, class: primary ? 'primary' : null, onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } finally { b.disabled = false; } } }, label);
    return h('div', { class: 'sd-card', id: 'yt-review-detail', 'data-id': ep.id },
      ep.urls.video ? h('video', { class: 'yt-player', id: 'yt-rv-video', src: ep.urls.video, controls: true, preload: 'metadata', poster: ep.urls.thumbnail || null }) : h('p', {}, 'The video file is missing.'),
      h('div', { class: 'sd-l' }, 'Thumbnail'), thumbs,
      h('div', { class: 'yt-form' }, field('Title', title, true), field('Description', desc, true), field('Tags (comma between)', tags, true), field('Category', cat), field('Publish at (your time)', when2),
        h('label', {}, kids, ' Made for kids'), h('label', { title: 'YouTube asks creators to label realistic AI-made pictures, voices or video' }, synth, ' Altered or synthetic content (AI)')),
      checks.problems.length || checks.warnings.length ? h('ul', { class: 'yt-checks' }, checks.problems.map((p) => h('li', { 'data-tone': 'problem' }, `✖ ${p.message}`)), checks.warnings.map((p) => h('li', { 'data-tone': 'warning' }, `⚠ ${p.message}`))) : h('p', { class: 'yt-help' }, '✔ Every check passes.'),
      cx() ? cx().reviewPanel(ep, kit()) : null, // 🔎 the fact check, 🧩 / 📖 / ⚖ / ♻ what kind of episode
      rv ? h('details', { open: rv.flagged_facts && rv.flagged_facts.length ? true : null }, h('summary', {}, `🧐 Second AI's review${rv.by ? ` (${WRITER_LABEL[rv.by] || rv.by})` : ''}: ${rv.flagged_facts.length} fact${rv.flagged_facts.length === 1 ? '' : 's'} to check${rv.revised ? ' · it corrected the script' : ''}`),
        h('ul', {}, rv.flagged_facts.map((f) => h('li', {}, `❓ ${f}`)), rv.issues.map((f) => h('li', {}, f)), (rv.rules || []).map((f) => h('li', {}, f.message)))) : null,
      h('details', {}, h('summary', {}, `📝 Script — ${ep.script.scenes.length} scenes`), ep.script.scenes.map((s, i) => h('div', { class: 'yt-scene' }, h('div', {}, `${i + 1}. ${s.narration}`), h('div', { class: 'yt-help' }, `🖼 ${s.visual}${s.onscreen ? ` · on screen: “${s.onscreen}”` : ''}`), h('button', { type: 'button', style: 'font-size:11px;', onclick: async () => { say(await call('remake', ep.id, 'visuals', { scene: i }), `Making picture ${i + 1} again…`); renderReview(); } }, '🔁 New picture')))),
      window.ytMediaExtras ? window.ytMediaExtras.reviewSection(ep, { channel: st.channels.find((x) => x.id === ep.channel_id), say, refresh }) : null, // 💬 ✂ (yt-media-studio.js)
      pf() ? pf().reviewSection(ep, { say }) : null, // 🪪 continuity against the key facts, 🧠 remember this (yt-profile-ui.js)
      h('div', { class: 'sd-row', style: 'margin-top:10px;' },
        btn('✔ Approve', 'btn-yt-approve', async () => { const r = await call('approve', ep.id, edits()); say(r); msg.textContent = r.ok ? r.message || 'Approved.' : r.message || ''; if (r.ok) refresh(); }, true),
        btn('💾 Save changes', 'btn-yt-save', async () => { const r = await call('step', ep.id, 'edit', edits()); say(r, 'Saved.'); if (r.ok) renderReview(); }),
        h('span', { style: 'flex:0 1 220px;' }, part), h('span', { style: 'flex:1 1 200px;' }, note),
        btn('🔁 Remake', 'btn-yt-remake', async () => { const r = await call('remake', ep.id, part.value, { note: note.value.trim() || undefined }); say(r, 'Remaking — it comes back here when it is ready.'); refresh(); }),
        btn('✖ Drop', 'btn-yt-drop', async () => { if (!confirm('Drop this episode? Its files stay on disk.')) return; const r = await call('step', ep.id, 'drop'); say(r, 'Dropped.'); refresh(); })),
      msg);
  }

  // ------------------------------------------------------------ 📅 Calendar
  async function renderCalendar() {
    const v = $('yt-view-calendar');
    const today = new Date(); today.setHours(0, 0, 0, 0); // from the start of today: yesterday's slots are not open any more
    const r = await call('schedule', { days: 14, from: today.toISOString() });
    v.textContent = '';
    const s = r.scheduler || {};
    v.append(h('div', { class: 'sd-card', style: 'margin-bottom:10px;' }, h('div', { class: 'sd-row' },
      h('span', { style: 'flex:1 1 auto;' }, s.enabled ? `⏰ The scheduler is on: it plans ${s.make_ahead_days} day${s.make_ahead_days === 1 ? '' : 's'} ahead${s.idle_only ? ' and makes far-off episodes while the PC is idle' : ''}. Last look: ${s.last_tick ? when(s.last_tick) : 'not yet'}.` : '⏸ The scheduler is off (⚙ Settings).'),
      h('button', { type: 'button', id: 'btn-yt-plan', onclick: async () => { const x = await call('schedule', { action: 'plan' }); say(x, x.action ? `Planned: ${x.action.created} new, ${x.action.assigned} moved into a slot.` : null); renderCalendar(); } }, '🗓 Plan now'),
      h('button', { type: 'button', id: 'btn-yt-run', onclick: async () => { const x = await call('schedule', { action: 'run' }); say(x, 'Checked the queue now.'); refresh(); } }, '▶ Run now'))));
    const items = (r.ok && r.calendar) || [];
    if (!items.length) { v.append(h('p', { class: 'yt-help' }, 'Nothing planned in the next two weeks. Give a channel publishing days (📡 Channels → Cadence).')); return; }
    let day = '';
    const box = h('div', { id: 'yt-calendar' });
    for (const it of items) {
      const d = new Date(it.at).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
      if (d !== day) { day = d; box.append(h('div', { class: 'yt-day' }, d)); }
      box.append(h('div', { class: 'sd-row', style: 'padding:3px 0;border-bottom:1px solid #1e1e1e;' }, h('span', { style: 'width:52px;' }, new Date(it.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })), chip(it.state), h('span', { style: 'opacity:.7;' }, it.channel), h('span', {}, it.title || ''),
        it.state === 'review' ? h('button', { type: 'button', onclick: () => { st.reviewId = it.episode_id; subTab('review'); } }, '👀 Review') : null));
    }
    v.append(box);
  }

  // ------------------------------------------------------------ 📡 Channels
  function renderChannels() {
    const v = $('yt-view-channels');
    v.textContent = '';
    const list = h('div', { class: 'yt-list' }, st.channels.map((c) => h('button', { type: 'button', class: 'yt-item', 'aria-current': String(c.id === st.channelId), onclick: () => { st.channelId = c.id; st.profile = false; renderChannels(); } }, h('span', { class: 'yt-t' }, h('div', {}, `${c.active ? '' : '⏸ '}${c.name}`), h('div', { class: 'yt-sub' }, `${c.format === 'shorts' ? 'Shorts' : 'Long videos'} · ${c.cadence_text} · ${c.approval === 'auto' ? 'Publish for me' : 'Show me first'}`)))),
      h('button', { type: 'button', id: 'btn-yt-new-channel', onclick: () => { st.channelId = null; st.profile = false; renderChannels(); } }, '＋ New channel'));
    const cur = st.channels.find((c) => c.id === st.channelId) || null;
    if (cur && st.profile && pf()) { // 🪪 the channel's profile page in place of its settings
      const page = h('div', { id: 'yt-profile-view', 'data-channel': cur.id });
      v.append(h('div', { class: 'yt-grid' }, list, page));
      pf().render(page, { channelId: cur.id, channels: st.channels, say, back: () => { st.profile = false; renderChannels(); }, reload: loadChannels, open: openProfile });
      return;
    }
    v.append(h('div', { class: 'yt-grid' }, list, channelForm(cur)));
  }
  function openProfile(id) { st.channelId = id; st.profile = true; if (st.view !== 'channels') subTab('channels'); else renderChannels(); }
  window.ytOpenProfile = openProfile;
  function channelForm(c) {
    const ch = c || { format: 'shorts', target_seconds: 50, language: 'en', approval: 'review', writer: 'auto', reviewer: 'auto', synthetic_media: true, made_for_kids: false, active: true, cadence: { days: [1, 3, 5], time: '17:00' }, visual: {}, music: {}, meta_style: { category: '27' }, topics: [] };
    const I = (id, val, extra) => h('input', Object.assign({ type: 'text', id, value: val == null ? '' : val }, extra || {}));
    const T = (id, val) => { const t = h('textarea', { id }); t.value = val || ''; return t; };
    const S = (id, opts, val) => h('select', { id }, opts.map(([k, l]) => h('option', { value: k, selected: String(val) === String(k) }, l)));
    const f = {
      name: I('yt-ch-name', ch.name, { maxlength: '100' }), niche: I('yt-ch-niche', ch.niche), audience: I('yt-ch-audience', ch.audience), tone: I('yt-ch-tone', ch.tone),
      topics: T('yt-ch-topics', (ch.topics || []).join('\n')),
      format: S('yt-ch-format', [['shorts', 'Shorts (9:16, up to 60 s)'], ['long', 'Long video (16:9)']], ch.format),
      seconds: I('yt-ch-seconds', ch.target_seconds, { type: 'number', min: '15', max: '3600' }), language: I('yt-ch-lang', ch.language, { maxlength: '12' }),
      voice: I('yt-ch-voice', ch.voice, { placeholder: 'a voice name from 🔊 Better voices (empty = the default)' }),
      style: I('yt-ch-style', ch.visual.style, { placeholder: 'e.g. moody oil painting, deep blues' }), recipe: I('yt-ch-recipe', ch.visual.recipe, { placeholder: 'a saved 💾 picture recipe (optional)' }), lock: I('yt-ch-lock', ch.visual.character_lock, { placeholder: 'a 🎨 character lock (optional)' }),
      clips: h('input', { type: 'checkbox', id: 'yt-ch-clips', checked: ch.visual.clips === true }),
      music: I('yt-ch-music', ch.music.file, { placeholder: 'a music file YOU supply (full path; optional)' }), musicVol: I('yt-ch-musicvol', ch.music.volume == null ? 0.15 : ch.music.volume, { type: 'number', min: '0', max: '1', step: '0.05' }),
      titleStyle: I('yt-ch-title-style', ch.meta_style.title), descStyle: T('yt-ch-desc-style', ch.meta_style.description), tags: I('yt-ch-tags', (ch.meta_style.tags || []).join(', ')),
      category: S('yt-ch-category', Object.entries(st.categories), ch.meta_style.category), playlist: I('yt-ch-playlist', ch.meta_style.playlist),
      kids: h('input', { type: 'checkbox', id: 'yt-ch-kids', checked: ch.made_for_kids === true }), synth: h('input', { type: 'checkbox', id: 'yt-ch-synth', checked: ch.synthetic_media !== false }),
      time: I('yt-ch-time', ch.cadence.time, { type: 'time' }),
      writer: S('yt-ch-writer', Object.entries(WRITER_LABEL), ch.writer), reviewer: S('yt-ch-reviewer', Object.entries(WRITER_LABEL), ch.reviewer),
      active: h('input', { type: 'checkbox', id: 'yt-ch-active', checked: ch.active !== false }),
    };
    const days = h('div', { class: 'yt-days', role: 'group', 'aria-label': 'Publishing days' }, DAYS.map((d, i) => h('label', {}, h('input', { type: 'checkbox', value: String(i), 'data-day': String(i), checked: (ch.cadence.days || []).includes(i) }), d)));
    const approval = h('div', { role: 'radiogroup', 'aria-label': 'Approval', class: 'sd-row' },
      h('label', {}, h('input', { type: 'radio', name: 'yt-approval', value: 'review', id: 'yt-ch-approval-review', checked: ch.approval !== 'auto' }), ' 👀 Show me first (you check every video)'),
      h('label', {}, h('input', { type: 'radio', name: 'yt-approval', value: 'auto', id: 'yt-ch-approval-auto', checked: ch.approval === 'auto' }), ' 🤖 Publish for me (after the same checks)'));
    const cc = cx() ? cx().channelFields(c, kit()) : null; // 🧩 Content: facts, series, pronunciation, story, debate, remix
    const xs = window.ytMediaExtras ? window.ytMediaExtras.channelSection(c, { channels: st.channels, say, openProfile: pf() ? openProfile : undefined }) : null; // ✂ 🎨 🧑 💬 (yt-media-studio.js)
    const prof = c && pf() ? pf().channelSummary(c, { open: openProfile }) : null; // 🪪 name, niche, audience, tone, language, voice, kids: edited in the profile
    const wf = window.ytComfyUi ? window.ytComfyUi.channelSection(c, { say }) : null; // 🧩 ComfyUI workflows (yt-comfy-ui.js)
    const read = () => { const out = Object.assign({
      content: cc ? cc.read() : undefined,
      id: c ? c.id : undefined, name: f.name.value, niche: f.niche.value, audience: f.audience.value, tone: f.tone.value, topics: f.topics.value.split('\n'),
      format: f.format.value, target_seconds: Number(f.seconds.value), language: f.language.value.trim() || 'en', voice: f.voice.value,
      visual: { style: f.style.value, recipe: f.recipe.value, character_lock: f.lock.value, clips: f.clips.checked }, music: { file: f.music.value.trim(), volume: Number(f.musicVol.value) },
      meta_style: { title: f.titleStyle.value, description: f.descStyle.value, tags: f.tags.value.split(','), category: f.category.value, playlist: f.playlist.value },
      made_for_kids: f.kids.checked, synthetic_media: f.synth.checked,
      cadence: { days: [...days.querySelectorAll('input:checked')].map((x) => Number(x.value)), time: f.time.value || '17:00' },
      approval: (approval.querySelector('input:checked') || {}).value || 'review', writer: f.writer.value, reviewer: f.reviewer.value, active: f.active.checked,
    }, xs ? xs.read() : {}, wf ? wf.read() : {});
      if (prof) for (const k of ['name', 'niche', 'audience', 'tone', 'language', 'voice', 'made_for_kids']) delete out[k];
      return out; };
    const save = h('button', { type: 'button', class: 'primary', id: 'btn-yt-ch-save', onclick: async () => {
      const data = read();
      if (!prof) { // the name is edited here (a new channel, or one without a 🪪 profile): never blank, never a second one
        const name = String(data.name || '').trim();
        if (!name) { notice('Give the channel a name first.', 'error'); f.name.focus(); return; }
        const twin = (st.channels || []).find((x) => x && x.id !== (c && c.id) && String(x.name || '').trim().toLowerCase() === name.toLowerCase());
        if (twin) { notice(`You already have a channel called “${twin.name}”. Give this one a different name.`, 'error'); f.name.focus(); return; }
        data.name = name;
      }
      const r = await call('channelSave', data);
      say(r, r.ok ? (r.created ? `Channel “${r.channel.name}” made. Its next episodes are planned.` : 'Saved.') : null);
      if (r.ok) { st.channelId = r.channel.id; await loadChannels(); renderChannels(); refreshStatus(); }
    } }, c ? '💾 Save channel' : '＋ Make channel');
    const del = c ? h('button', { type: 'button', id: 'btn-yt-ch-remove', onclick: async () => {
      if (!confirm(`Remove the channel “${c.name}”? Its folder and videos stay on disk.`)) return;
      say(await call('channelRemove', c.id), 'Removed (the folder is kept).'); st.channelId = null; await loadChannels(); renderChannels();
    } }, '🗑 Remove') : null;
    return h('div', { class: 'sd-card', id: 'yt-channel-form' }, h('h3', { style: 'margin:0 0 6px;' }, c ? c.name : 'New channel'),
      h('div', { class: 'yt-form' }, prof || [field('Name', f.name), field('Niche', f.niche), field('Audience', f.audience), field('Tone', f.tone)],
        field('Topics (one per line — used first, never repeated)', f.topics, true),
        field('Format', f.format), field('Target length (seconds)', f.seconds), prof ? null : [field('Language (e.g. en, fr, pt-BR)', f.language), field('Narration voice', f.voice)],
        field('Picture style', f.style, true), field('Picture recipe', f.recipe), field('Character lock', f.lock), h('label', { title: 'When the 🎬 Video module is set up: short clips instead of moving pictures' }, f.clips, ' Short AI clips (🎬 Video)'),
        field('Music bed', f.music), field('Music volume (0–1)', f.musicVol),
        field('Title style', f.titleStyle), field('Tags (comma between)', f.tags), field('Description style / footer', f.descStyle, true), field('Category', f.category), field('Playlist', f.playlist),
        prof ? null : h('label', {}, f.kids, ' Made for kids'), h('label', {}, f.synth, ' Label as altered / synthetic content (AI)'),
        h('div', { class: 'yt-wide' }, h('span', { class: 'sd-l' }, 'Publishing days'), days), field('Time (your time)', f.time),
        field('Script written by', f.writer), field('Reviewed by (a second AI)', f.reviewer),
        h('div', { class: 'yt-wide' }, h('span', { class: 'sd-l' }, 'Approval'), approval), h('label', {}, f.active, ' Active (the scheduler plans episodes)'), cc ? cc.el : null, xs ? xs.el : null, wf ? wf.el : null),
      h('div', { class: 'sd-row', style: 'margin-top:10px;' }, save, del, c ? h('button', { type: 'button', onclick: async () => say(await call('step', null, 'open', { channel_id: c.id })) }, '📂 Folder') : null),
      h('p', { class: 'yt-help' }, 'Music: only files you supply (and have the rights to). The AIs avoid repeating an earlier topic or script of this channel.'));
  }

  // ------------------------------------------------------------ ⚙ Settings & connect
  async function renderSettings() {
    const v = $('yt-view-settings');
    const r = await call('schedule', { days: 1 });
    await refreshStatus();
    v.textContent = '';
    const s = (r.settings && r.settings.scheduler) || {};
    const en = h('input', { type: 'checkbox', id: 'yt-set-enabled', checked: s.enabled !== false });
    const ahead = h('input', { type: 'number', id: 'yt-set-ahead', min: '0', max: '14', value: s.make_ahead_days == null ? 3 : s.make_ahead_days });
    const idle = h('input', { type: 'checkbox', id: 'yt-set-idle', checked: s.idle_only !== false });
    const idleMin = h('input', { type: 'number', id: 'yt-set-idle-min', min: '1', max: '240', value: s.idle_minutes || 10 });
    const tries = h('input', { type: 'number', id: 'yt-set-tries', min: '1', max: '10', value: s.max_attempts || 3 });
    const judge = h('input', { type: 'checkbox', id: 'yt-set-judge', checked: !(r.settings && r.settings.judge_thumbnails === false) });
    const up = (st.status && st.status.upload) || {};
    const cid = h('input', { type: 'text', id: 'yt-client-id', placeholder: '…apps.googleusercontent.com', autocomplete: 'off' });
    const csec = h('input', { type: 'password', id: 'yt-client-secret', placeholder: 'client secret', autocomplete: 'off' });
    const cmsg = h('div', { id: 'yt-connect-msg', role: 'status', 'aria-live': 'polite', class: 'yt-help' }, up.message || '');
    v.append(
      h('div', { class: 'sd-card', style: 'margin-bottom:10px;' }, h('h3', { style: 'margin:0 0 6px;' }, '⏰ Scheduler'),
        h('div', { class: 'yt-form' }, h('label', {}, en, ' On (runs inside AutoInjector, Alfred doesn\'t have to be open)'), field('Make episodes this many days ahead', ahead), h('label', {}, idle, ' Only use the graphics card while the PC is idle'), field('Idle means: no mouse / keys for (minutes)', idleMin), field('Tries before giving up on a step', tries), h('label', {}, judge, ' 🧑‍⚖️ Let the picture judge pick the thumbnail (uses AI answers)')),
        h('div', { class: 'sd-row', style: 'margin-top:8px;' }, h('button', { type: 'button', class: 'primary', id: 'btn-yt-set-save', onclick: async () => {
          const x = await call('schedule', { settings: { scheduler: { enabled: en.checked, make_ahead_days: Number(ahead.value), idle_only: idle.checked, idle_minutes: Number(idleMin.value), max_attempts: Number(tries.value) }, judge_thumbnails: judge.checked } });
          say(x, 'Saved.'); refreshStatus();
        } }, '💾 Save'))),
      h('div', { class: 'sd-card', style: 'margin-bottom:10px;' }, h('h3', { style: 'margin:0 0 6px;' }, `🔗 YouTube — ${up.connected ? `connected${up.channel && up.channel.title ? ` to “${up.channel.title}”` : ''}` : 'not connected'}`),
        up.available === false ? h('p', { class: 'yt-help' }, 'This build has no uploader: approved videos are saved in the channel\'s export folder with their thumbnail and metadata, for you to upload in YouTube Studio.') : null,
        up.quota && up.quota.limit ? h('p', { class: 'yt-help', id: 'yt-quota' }, `Today: ${up.quota.used || 0} of ${up.quota.limit} quota units used${up.quota.uploadsLeft != null ? ` (about ${up.quota.uploadsLeft} more uploads)` : ''}. An upload costs about 1 600 units; the allowance resets at midnight Pacific time.`) : null,
        h('div', { class: 'yt-form' }, field('Your OAuth client ID', cid), field('Client secret', csec)),
        h('div', { class: 'sd-row', style: 'margin-top:8px;' },
          h('button', { type: 'button', class: 'primary', id: 'btn-yt-connect', onclick: async () => {
            cmsg.textContent = 'A Google sign-in page opens in your browser — sign in there and allow access…';
            const x = await call('connect', cid.value.trim() ? { clientId: cid.value.trim(), clientSecret: csec.value.trim() } : {});
            csec.value = ''; cmsg.textContent = x.message || (x.ok ? 'Connected.' : 'It didn\'t connect.'); say(x); refreshStatus();
          } }, '🔗 Connect YouTube'),
          up.connected ? h('button', { type: 'button', id: 'btn-yt-disconnect', onclick: async () => { const x = await call('disconnect'); say(x, 'Disconnected.'); renderSettings(); } }, 'Disconnect') : null),
        cmsg,
        h('details', {}, h('summary', {}, 'How do I get an OAuth client? (once, about 10 minutes)'), h('ol', { class: 'yt-help' },
          h('li', {}, 'Open console.cloud.google.com with the Google account that owns your channel and make a project.'),
          h('li', {}, 'APIs & Services → Library → turn on “YouTube Data API v3” (and “YouTube Analytics API” for 📈 Insight — your channel\'s numbers).'),
          h('li', {}, 'OAuth consent screen: “External”, add yourself as a test user.'),
          h('li', {}, 'Credentials → Create credentials → OAuth client ID → type “Desktop app”. Paste its ID and secret above.'),
          h('li', {}, 'Until Google verifies your app, YouTube keeps API uploads private — you then make them public in YouTube Studio.')))),
      h('div', { class: 'sd-card' }, h('h3', { style: 'margin:0 0 6px;' }, '📜 Good to know'), h('ul', { class: 'yt-help' },
        h('li', {}, 'Everything is saved step by step in ', h('button', { type: 'button', onclick: async () => say(await call('step', null, 'open')) }, '📂 the YouTube folder'), ' — a restart carries on where it stopped.'),
        h('li', {}, 'AI-made pictures, voices and video are labelled “altered or synthetic content”, as YouTube asks. Keep it on unless nothing realistic is shown.'),
        h('li', {}, 'YouTube does not pay for mass-produced or repetitive content (its “inauthentic content” rule). Give each channel a real angle, check the facts the second AI flags, and keep “Show me first” on until you trust the results.'),
        h('li', {}, 'Music: only files you supply and have the rights to. Use only your own account and OAuth client; no fake views, likes or comments.'))));
  }

  // ------------------------------------------------------------ live updates
  let pending = null;
  function soon() { if (pending) return; pending = setTimeout(() => { pending = null; if (!$('youtube-tab').hidden) refresh(); else refreshStatus(); }, 400); }
  function init() {
    if (api && api.onEvent) api.onEvent((ev) => {
      if (!ev) return;
      if (ev.type === 'progress') { st.progress[ev.id] = ev.progress; if (st.view === 'episodes' && !$('youtube-tab').hidden) soon(); return; }
      if (ev.type === 'notice') notice(ev.text, /fail|gave up|isn't up/i.test(ev.text) ? 'error' : 'ok');
      if (ev.type === 'done') delete st.progress[ev.id];
      soon();
    });
    if (api && api.onEpisode) api.onEpisode((ev) => {
      if (!ev || !ev.episode) return;
      const t = (ev.episode.meta && ev.episode.meta.title) || ev.episode.topic || '';
      if (ev.type === 'review') notice(`👀 “${t}” is ready for you to check.`, 'ok');
      else if (ev.type === 'scheduled') notice(`⏰ “${t}” is uploaded and scheduled for ${when(ev.episode.publish_at)}.`, 'ok');
      else if (ev.type === 'published' || ev.type === 'uploaded') notice(`✅ “${t}” is on YouTube.`, 'ok');
      else if (ev.type === 'failed') notice(`⚠ The upload of “${t}” failed: ${(ev.error && ev.error.message) || 'unknown'}${ev.error && ev.error.retryAt ? ` — I'll try again ${when(ev.error.retryAt)}.` : ''}`, 'error');
      soon();
    });
    refresh();
    setInterval(() => { if (!$('youtube-tab').hidden) refreshStatus(); }, 15000);
  }
  // the dot on the tab button: a light status read once at start (no AI calls)
  setTimeout(() => { if (!st.loaded) refreshStatus().catch(() => {}); }, 4000);
})();
