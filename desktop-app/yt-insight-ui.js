'use strict';
/*
 * yt-insight-ui.js — 📺 YouTube → 📈 Insight (the engine is yt-insight.js in main; channels in YOUTUBE.md):
 *   🩺 Channel health      the same JSON the phone app shows (yt:dashboard): health, alerts, last 28 days, top videos
 *   📚 Lessons             what the channel's own numbers say, fed into the next scripts (+ "use this length")
 *   🔀 A/B tests           thumbnail / title, with the honest note on what YouTube does and doesn't let apps measure
 *   🔎 Research            before each script: settings + the notes of the latest episodes
 *   📡 Trend radar         timely ideas: 🎬 Make it · ✖ Dismiss · 🔎 Look now
 * Every per-channel setting is here. Talks only to window.api.yt. All AI / user / YouTube text is shown with
 * textContent (never as HTML); links are shown as text, not opened.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const api = (window.api && window.api.yt) || null;
  if (!$('yt-view-insight')) return;
  const st = { channelId: null };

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
  const card = (title, ...kids) => h('div', { class: 'sd-card' }, h('h3', { style: 'margin:0 0 6px;' }, title), ...kids);
  const help = (...t) => h('p', { class: 'yt-help' }, ...t);
  const chk = (id, on, label, title) => h('label', { title: title || null }, h('input', { type: 'checkbox', id, checked: !!on }), ` ${label}`);
  const sel = (id, opts, val) => h('select', { id }, opts.map(([k, l]) => h('option', { value: k, selected: String(val) === String(k) }, l)));
  const num = (id, val, min, max) => h('input', { type: 'number', id, value: val, min: String(min), max: String(max), style: 'width:80px;' });
  const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString());
  function when(iso) { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function notice(text, tone) {
    const n = $('yt-notice'); if (!n) return;
    n.textContent = ''; n.hidden = !text; n.dataset.tone = tone || 'ok';
    if (text) n.append(h('span', { style: 'flex:1 1 auto;' }, text), h('button', { type: 'button', 'aria-label': 'Close', onclick: () => { n.hidden = true; } }, '✕'));
  }
  function say(r, okText) { if (r && r.ok) { if (okText || r.message) notice(okText || r.message, 'ok'); } else notice((r && (r.message || r.error)) || 'That didn\'t work.', 'error'); return r; }
  async function saveSet(patch, okText) { const r = await call('insightSettings', st.channelId, patch); say(r, okText || 'Saved.'); if (r.ok) render(); return r; }

  // ------------------------------------------------------------ the view
  async function render(channelId) {
    const v = $('yt-view-insight');
    if (channelId) st.channelId = channelId;
    const chs = await call('channels');
    const channels = (chs.ok && chs.channels) || [];
    v.textContent = '';
    if (!channels.length) { v.append(card('📈 Insight', help('Make a channel first (📡 Channels). Once its videos are on YouTube, this shows how they do and what the next scripts learn from it.'))); return; }
    if (!channels.some((c) => c.id === st.channelId)) st.channelId = channels[0].id;
    const [ins, dash] = await Promise.all([call('insight', st.channelId), call('dashboard', { channel_id: st.channelId })]);
    if (!ins.ok) { v.append(card('📈 Insight', help(ins.message || 'Not available.'))); return; }
    const set = ins.settings;
    const pick = sel('yti-channel', channels.map((c) => [c.id, c.name]), st.channelId);
    pick.onchange = () => { st.channelId = pick.value; render(); };
    const refresh = h('button', { type: 'button', class: 'primary', id: 'btn-yti-refresh', onclick: async () => {
      refresh.disabled = true; refresh.textContent = '↻ Getting the numbers…';
      say(await call('insightRefresh', st.channelId)); render();
    } }, '↻ Get the latest numbers');
    v.append(h('div', { class: 'sd-row', style: 'margin-bottom:8px; align-items:center;' }, h('label', { class: 'sd-l', for: 'yti-channel' }, 'Channel'), pick, refresh,
      h('span', { class: 'yt-help', id: 'yti-fetched' }, ins.fetched_at ? `Numbers from ${when(ins.fetched_at)} (YouTube's are 2–3 days behind)` : 'No numbers fetched yet')));
    if (ins.needs_reconnect) v.append(h('div', { class: 'sd-card', id: 'yti-reconnect', style: 'border-color:#6b5a2a; margin-bottom:8px;' }, '🔗 One more permission is needed: reading your channel\'s numbers (YouTube Analytics). Press 🔗 Connect YouTube in ⚙ Settings once more and allow it. Also turn on "YouTube Analytics API" in your Google Cloud project (APIs & Services → Library).'));
    for (const e of ins.errors || []) v.append(h('div', { class: 'yt-help', style: 'color:#f0cf7a;' }, `⚠ ${e.message || e.code}`));
    const grid = h('div', { class: 'yti-cards' });
    grid.append(healthCard(dash, ins), lessonsCard(ins, set), abCard(ins, set), researchCard(ins, set), trendsCard(ins, set));
    v.append(grid);
  }

  // ------------------------------------------------------------ 🩺 health (yt:dashboard — the phone shows the same)
  function healthCard(dash, ins) {
    const ch = dash && dash.ok ? dash.channels.find((c) => c.id === st.channelId) : null;
    if (!ch) return card('🩺 Channel health', help((dash && dash.message) || 'Not available.'));
    const acct = dash.account;
    const last = ch.numbers.last || {};
    const H = { good: '✅ Good', watch: '👀 Keep an eye on it', act: '⚠ Needs you' };
    const kpi = (val, label) => h('div', { class: 'yti-kpi' }, h('b', {}, val), h('span', {}, label));
    const kids = [
      h('div', { class: 'yti-health', id: 'yti-health', 'data-h': ch.health }, H[ch.health] || ch.health),
      h('div', { class: 'yti-kpis' },
        acct && acct.subscribers != null ? kpi(fmt(acct.subscribers), 'subscribers (whole YouTube channel)') : null,
        kpi(fmt(last.views), `views, last ${last.days || 28} days`), kpi(last.watch_minutes != null ? fmt(Math.round(last.watch_minutes / 60)) : '—', 'hours watched'),
        kpi(last.avg_view_pct != null ? `${last.avg_view_pct}%` : '—', 'of each video watched'), kpi(fmt(last.subs_gained), 'subscribers gained'),
        kpi(String(ch.review), 'waiting for your check'), kpi(String(ch.failed), 'failed'), kpi(`${ch.week.filled}/${ch.week.slots}`, 'slots filled this week')),
    ];
    const days = (acct && acct.by_day) || [];
    if (days.length > 1) {
      const max = Math.max(1, ...days.map((d) => d.views));
      kids.push(h('div', { class: 'yti-bars', role: 'img', 'aria-label': `Views by day, last ${days.length} days (whole channel)` }, days.map((d) => h('i', { style: `height:${Math.max(2, Math.round((d.views / max) * 100))}%`, title: `${d.day}: ${d.views} views` }))));
    }
    if (ch.alerts.length) kids.push(h('ul', { class: 'yti-alerts yt-help', id: 'yti-alerts' }, ch.alerts.map((a) => h('li', { 'data-level': a.level }, a.text))));
    kids.push(help(`Next slot: ${ch.next_slot ? `${when(ch.next_slot.at)}${ch.next_slot.episode_id ? ` — ${ch.next_slot.title || 'an episode'}` : ' — empty'}` : '—'} · Last upload: ${ch.last_published ? `${ch.last_published.title} (${when(ch.last_published.at)})` : '—'}`));
    if (ch.top_videos.length) {
      kids.push(h('table', { class: 'yt-table', id: 'yti-top' }, h('tr', {}, h('th', {}, 'Top videos'), h('th', {}, 'Views'), h('th', {}, 'Watched')),
        ch.top_videos.map((t) => h('tr', {}, h('td', {}, t.title || t.video_id), h('td', {}, fmt(t.views)), h('td', {}, `${t.avg_view_pct}%`)))));
    }
    if (dash.quota) kids.push(help(`YouTube allowance today: ${fmt(dash.quota.used)} of ${fmt(dash.quota.limit)} units used.`));
    kids.push(help(dash.note || ''));
    const dset = ins.settings.dashboard;
    const dd = num('yti-dash-days', dset.days, 7, 90);
    kids.push(h('div', { class: 'sd-row' }, h('label', { for: 'yti-dash-days' }, 'Count the last'), dd, h('span', {}, 'days'),
      h('button', { type: 'button', id: 'btn-yti-dash-save', onclick: () => saveSet({ dashboard: { days: Number(dd.value) } }) }, '💾')));
    return card('🩺 Channel health', ...kids);
  }

  // ------------------------------------------------------------ 📚 lessons (feature 1)
  function lessonsCard(ins, set) {
    const L = ins.lessons || {};
    const kids = [];
    if (!L.enough) kids.push(help(L.note || 'Not enough numbers yet.'));
    for (const l of L.lessons || []) kids.push(h('div', { class: 'yti-lesson', 'data-key': l.key }, l.text, h('br'), h('small', {}, `${l.for && l.for.length ? `Fed into: ${l.for.join(', ')}` : 'Shown to you only'} · confidence ${l.confidence}`)));
    if (L.suggested_seconds && L.suggested_seconds !== ins.channel.target_seconds) {
      kids.push(h('div', { class: 'sd-row' }, h('span', {}, `Suggested length: ${L.suggested_seconds} s (now ${ins.channel.target_seconds} s)`),
        h('button', { type: 'button', id: 'btn-yti-use-length', onclick: async () => { const r = await call('channelSave', { id: ins.channel.id, target_seconds: L.suggested_seconds }); say(r, `The next scripts aim for ${L.suggested_seconds} s.`); render(); } }, `Use ${L.suggested_seconds} s`)));
    }
    const a = chk('yti-learn-on', set.learn.enabled, 'Learn from the numbers'), b = chk('yti-learn-feed', set.learn.feed_scripts, 'Feed the lessons into the next ideas, scripts and titles'), c = chk('yti-learn-length', set.learn.auto_length, 'Change the target length by itself (within ±40 %)');
    const hrs = num('yti-learn-hours', set.learn.refresh_hours, 2, 168);
    kids.push(h('div', { class: 'yt-form', style: 'margin-top:6px;' }, a, b, c, h('label', {}, 'Fetch new numbers every ', hrs, ' hours')),
      h('div', { class: 'sd-row' }, h('button', { type: 'button', id: 'btn-yti-learn-save', onclick: () => saveSet({ learn: { enabled: a.querySelector('input').checked, feed_scripts: b.querySelector('input').checked, auto_length: c.querySelector('input').checked, refresh_hours: Number(hrs.value) } }) }, '💾 Save')),
      help('Ask 🎩 Alfred "what have my numbers taught us?" — he explains each lesson. Lessons need at least two videos on each side of a comparison; with few videos they are a hint, not a rule.'));
    return card('📚 Lessons from your numbers', ...kids);
  }

  // ------------------------------------------------------------ 🔀 A/B (feature 2)
  function abCard(ins, set) {
    const A = ins.ab || { tests: [], candidates: [] };
    const kids = [help(A.note || '')];
    const S = { waiting: '⏳ starts when the video is public', running: '🔀 running', done: '✅ done', stopped: '⏹ stopped', failed: '⚠ stopped by a problem' };
    for (const t of A.tests.slice().reverse()) {
      const ab = t.ab;
      const row = h('div', { class: 'yt-scene', 'data-ab': t.id }, h('b', {}, t.title), ` — ${ab.kind} · ${S[ab.status] || ab.status}`,
        ab.status === 'running' ? ` · window ${ab.windows.length} of 8, now showing ${ab.current}, next switch ${when(ab.next_at ? new Date(ab.next_at).toISOString() : null)}` : '');
      if (ab.kind !== 'thumbnail') row.append(h('div', { class: 'yt-help' }, `A: “${ab.variants.A.title}” · B: “${ab.variants.B.title}”`));
      if (ab.result) row.append(h('div', {}, ab.result.text));
      if (ab.error) row.append(h('div', { class: 'yt-help', style: 'color:#f0cf7a;' }, ab.error.message));
      if (['waiting', 'running'].includes(ab.status)) row.append(h('button', { type: 'button', 'data-stop': t.id, onclick: async () => { say(await call('abTest', { id: t.id, action: 'stop' })); render(); } }, '⏹ Stop (put the original back)'));
      kids.push(row);
    }
    if (set.ab.enabled) {
      const cands = A.candidates.filter((c) => !c.private_only);
      if (cands.length) {
        const ep = sel('yti-ab-ep', cands.map((c) => [c.id, `${c.title}${c.thumbnails > 1 ? '' : ' (one thumbnail)'}`]), cands[0].id);
        const kind = sel('yti-ab-kind', [['thumbnail', 'Thumbnail'], ['title', 'Title'], ['both', 'Thumbnail + title together']], set.ab.kind);
        const tb = h('input', { type: 'text', id: 'yti-ab-title', maxlength: '100', placeholder: 'second title (empty = an AI writes one)' });
        kids.push(h('div', { class: 'yt-form' }, h('div', {}, h('label', { class: 'sd-l', for: 'yti-ab-ep' }, 'Published video'), ep), h('div', {}, h('label', { class: 'sd-l', for: 'yti-ab-kind' }, 'Test'), kind), h('div', { class: 'yt-wide' }, h('label', { class: 'sd-l', for: 'yti-ab-title' }, 'Title B'), tb)),
          h('div', { class: 'sd-row' }, h('button', { type: 'button', class: 'primary', id: 'btn-yti-ab-start', onclick: async () => {
            if (!confirm('This switches the LIVE video between the two versions every few hours for two days, then keeps the better one. Start?')) return;
            say(await call('abTest', { id: ep.value, action: 'start', kind: kind.value, title_b: tb.value.trim() || undefined })); render();
          } }, '🔀 Start the test')));
      } else kids.push(help('No public video to test yet (tests run on published, public videos).'));
    }
    const on = chk('yti-ab-on', set.ab.enabled, 'A/B tests on'), auto = chk('yti-ab-auto', set.ab.auto, 'Start a test by itself on each new video', 'It switches your live videos — only with this ticked');
    const kd = sel('yti-ab-defkind', [['thumbnail', 'Thumbnail'], ['title', 'Title'], ['both', 'Both']], set.ab.kind), wh = num('yti-ab-hours', set.ab.window_hours, 2, 12);
    kids.push(h('div', { class: 'yt-form', style: 'margin-top:6px;' }, on, auto, h('label', {}, 'By itself, test the ', kd), h('label', {}, 'Each window ', wh, ' hours (×8)')),
      h('div', { class: 'sd-row' }, h('button', { type: 'button', id: 'btn-yti-ab-save', onclick: () => saveSet({ ab: { enabled: on.querySelector('input').checked, auto: auto.querySelector('input').checked, kind: kd.value, window_hours: Number(wh.value) } }) }, '💾 Save')));
    return card('🔀 Thumbnail & title A/B', ...kids);
  }

  // ------------------------------------------------------------ 🔎 research (feature 3)
  function researchCard(ins, set) {
    const kids = [help('Before a script is written, an AI pane that can browse looks up checkable facts with their sources, the angles most videos miss and what viewers ask; "YouTube search" also looks at what popular videos already cover (100 of the 10 000 daily units a search — capped, cached, and never the room an upload needs).')];
    const on = chk('yti-rs-on', set.research.enabled, 'Research each topic before the script');
    const src = sel('yti-rs-source', [['ai', 'AI panes (browse the web, no YouTube units)'], ['api', 'YouTube search only'], ['both', 'Both']], set.research.source);
    const cap = num('yti-rs-cap', set.research.api_per_day, 0, 20);
    kids.push(h('div', { class: 'yt-form' }, on, h('div', {}, h('label', { class: 'sd-l', for: 'yti-rs-source' }, 'With'), src), h('label', {}, 'YouTube searches a day at most ', cap)),
      h('div', { class: 'sd-row' }, h('button', { type: 'button', id: 'btn-yti-rs-save', onclick: () => saveSet({ research: { enabled: on.querySelector('input').checked, source: src.value, api_per_day: Number(cap.value) } }) }, '💾 Save')));
    for (const x of ins.research || []) {
      const r = x.research || {};
      const d = h('details', { 'data-research': x.id }, h('summary', {}, `${x.topic || ''} — ${(r.facts || []).length} facts (${(r.facts || []).filter((f) => f.source).length} with a source)${r.by ? ` · by ${r.by}` : ''}`));
      if ((r.facts || []).length) d.append(h('ul', { class: 'yt-help' }, r.facts.map((f) => h('li', {}, f.claim, f.source ? h('code', { style: 'margin-left:6px; opacity:.7;' }, f.source) : ' (no source)'))));
      if ((r.angles || []).length) d.append(help(`Angles: ${r.angles.join(' · ')}`));
      if ((r.top_videos || []).length) d.append(help(`Popular videos: ${r.top_videos.map((t) => `“${t.title}” (${fmt(t.views)})`).join(' · ')}`));
      for (const n of r.notes || []) d.append(help(`⚠ ${n}`));
      d.append(h('button', { type: 'button', onclick: async () => { notice('Researching… (an AI pane is looking it up)'); say(await call('research', x.id, { source: src.value })); render(); } }, '🔎 Research again'));
      kids.push(d);
    }
    return card('🔎 Topic research', ...kids);
  }

  // ------------------------------------------------------------ 📡 trend radar (feature 16)
  function trendsCard(ins, set) {
    const tr = ins.trends || { items: [] };
    const kids = [help(`Timely ideas for this channel — 🎩 Alfred proposes the best new one and makes it only when you say yes. ${tr.scanned_at ? `Last look: ${when(tr.scanned_at)}.` : 'Not looked yet.'}`)];
    for (const n of tr.notes || []) kids.push(help(`⚠ ${n}`));
    const fresh = (tr.items || []).filter((x) => x.status === 'new');
    for (const it of fresh) {
      kids.push(h('div', { class: 'yt-scene', 'data-trend': it.key }, h('b', {}, it.topic), h('div', { class: 'yt-help' }, `${it.why || ''}${it.until ? ` · timely until ${it.until}` : ''}`), it.source ? h('code', { class: 'yt-help' }, it.source) : null,
        h('div', { class: 'sd-row' },
          h('button', { type: 'button', 'data-make': it.key, onclick: async () => { say(await call('trendUse', { channel_id: st.channelId, key: it.key, action: 'make' })); render(); } }, '🎬 Make it'),
          h('button', { type: 'button', 'data-dismiss': it.key, onclick: async () => { say(await call('trendUse', { channel_id: st.channelId, key: it.key, action: 'dismiss' }), 'Dismissed.'); render(); } }, '✖ Dismiss'))));
    }
    if (!fresh.length) kids.push(help('No timely ideas waiting.'));
    const scan = h('button', { type: 'button', id: 'btn-yti-scan', onclick: async () => { scan.disabled = true; scan.textContent = '🔎 Looking…'; say(await call('trendsScan', st.channelId)); render(); } }, '🔎 Look now');
    const on = chk('yti-tr-on', set.trends.enabled, 'Look for timely ideas by itself (only while the PC is idle)');
    const src = sel('yti-tr-source', [['ai', 'AI panes (browse the news)'], ['api', 'YouTube\'s popular-now chart (+1 search a day)'], ['both', 'Both']], set.trends.source);
    const ev = num('yti-tr-hours', set.trends.every_hours, 3, 168);
    const reg = h('input', { type: 'text', id: 'yti-tr-region', value: set.trends.region, maxlength: '2', style: 'width:50px;' });
    const prop = chk('yti-tr-propose', set.trends.propose, '🎩 Alfred tells me about the best new one');
    kids.push(h('div', { class: 'sd-row' }, scan),
      h('div', { class: 'yt-form', style: 'margin-top:6px;' }, on, h('div', {}, h('label', { class: 'sd-l', for: 'yti-tr-source' }, 'With'), src), h('label', {}, 'Every ', ev, ' hours'), h('label', {}, 'Country (for YouTube\'s chart) ', reg), prop),
      h('div', { class: 'sd-row' }, h('button', { type: 'button', id: 'btn-yti-tr-save', onclick: () => saveSet({ trends: { enabled: on.querySelector('input').checked, source: src.value, every_hours: Number(ev.value), region: reg.value.trim().toUpperCase(), propose: prop.querySelector('input').checked } }) }, '💾 Save')));
    return card('📡 Trend radar', ...kids);
  }

  window.ytInsight = { render }; // yt-studio.js calls it when 📈 Insight is shown (and on its live 'yt' updates)
})();
