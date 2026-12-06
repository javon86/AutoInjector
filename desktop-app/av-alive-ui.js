'use strict';
/*
 * av-alive-ui.js — the ✨ Alive view of the 🧑‍🎨 Avatars tab (the engine is av-alive.js in main). It adds its own
 * sub-tab next to av-studio.js's views and reads the avatar the studio has open (window.avStudio.state.current).
 *   🗣 A voice              pick a voice, ▶ hear a line in the avatar's voice, use it (and for the 📺 channels it hosts)
 *   🎬 Talking clip         the voice + a picture brought to life (not lip-sync — said plainly)
 *   🗳 Round Table picks    the AIs vote on the best picture / pitch; 2+ agree → ⭐
 *   🃏 Cards                trading card / profile card (PNG + SVG), four styles
 *   ✍ Short story spark     1–3 avatars → story ideas → 📖 Make it in Akọwe; the short-story collection
 * Talks only to window.api.av. Every text the user or an AI wrote is shown with textContent (never as HTML).
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const api = (window.api && window.api.av) || null;
  if (!$('avatars-tab') || !$('av-main')) return;

  const st = { shown: false, id: null, data: null, voices: null, busy: false };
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
  const opts = (list, cur) => list.map(([v, l]) => h('option', { value: v, selected: v === cur }, l));
  const note = (t) => h('p', { class: 'av-alive-note', style: 'opacity:.75;font-size:12px;margin:4px 0;' }, t);
  function notice(text, tone) {
    const n = $('av-notice'); if (!n) return;
    n.textContent = ''; n.hidden = !text; n.dataset.tone = tone || 'ok';
    if (text) n.append(h('span', { style: 'flex:1 1 auto;' }, text), h('button', { type: 'button', 'aria-label': 'Close', onclick: () => { n.hidden = true; } }, '✕'));
  }
  function say(r, okText) { if (r && r.ok) { if (okText || r.message) notice(okText || r.message, 'ok'); } else notice((r && (r.message || r.error)) || 'That didn\'t work.', 'error'); return r; }
  const cur = () => (window.avStudio && window.avStudio.state && window.avStudio.state.current) || null;
  const avatars = () => (window.avStudio && window.avStudio.state && window.avStudio.state.avatars) || [];

  // ------------------------------------------------------------ the sub-tab (added next to the studio's)
  const tablist = document.querySelector('#av-bar [role="tablist"]');
  const tabBtn = h('button', { class: 'sd-subtab', id: 'av-sub-alive', role: 'tab', 'aria-selected': 'false', 'aria-controls': 'av-view-alive', title: 'A voice, a talking clip, the Round Table\'s picks, cards and short-story ideas' }, '✨ Alive');
  const view = h('div', { id: 'av-view-alive', role: 'tabpanel', 'aria-labelledby': 'av-sub-alive', hidden: true });
  if (tablist) tablist.append(tabBtn);
  $('av-main').append(view);
  function show() {
    st.shown = true;
    for (const b of document.querySelectorAll('#av-bar [role="tab"]')) b.setAttribute('aria-selected', String(b === tabBtn));
    for (const p of $('av-main').querySelectorAll(':scope > [role="tabpanel"]')) p.hidden = p !== view;
    load();
  }
  function hide() { st.shown = false; tabBtn.setAttribute('aria-selected', 'false'); view.hidden = true; }
  tabBtn.addEventListener('click', show);
  // any other view's tab (the studio's, or one added later) hides this one
  if (tablist) tablist.addEventListener('click', (e) => { const t = e.target && e.target.closest ? e.target.closest('[role="tab"]') : null; if (t && t !== tabBtn) hide(); });
  window.avAliveShow = show;
  // the studio opened another avatar (it rebuilds the list on the left): load that one
  // (through the studio's shared hook list — its side hook runs each time the left side is rebuilt; an older studio
  // without extend(): watch the left side instead)
  const onSide = () => { if (st.shown && ((cur() && cur().id) || null) !== st.id) load(); };
  if (window.avStudio && typeof window.avStudio.extend === 'function') window.avStudio.extend({ side: onSide });
  else { try { new MutationObserver(onSide).observe($('av-side'), { childList: true, subtree: true }); } catch (_) {} }
  if (api && typeof api.onEvent === 'function') {
    api.onEvent((ev) => {
      if (!st.shown || !ev) return;
      if (ev.type === 'alive' && ev.id === st.id) load();
      else if (['talk', 'picks', 'spark'].includes(ev.type) && ev.state && ev.state !== 'running') load();
      else if (['talk', 'picks', 'spark'].includes(ev.type) && ev.state === 'running') { const p = $('av-alive-progress'); if (p) p.textContent = `⏳ ${ev.step || 'working'}…`; }
    });
  }

  async function load() {
    const a = cur();
    st.id = a ? a.id : null;
    const [d, v] = await Promise.all([call('alive', a ? { id: a.id } : {}), a ? call('voices', { id: a.id }) : Promise.resolve(null)]);
    st.data = d && d.ok ? d : null; st.voices = v && v.ok ? v : null;
    render();
  }
  function render() {
    // keep what the user picked / typed while the view is rebuilt (a sample, a finished job, another tab's change)
    const keep = st.keepFor === st.id ? {} : null;
    if (keep) for (const el of view.querySelectorAll('input[id], select[id], textarea[id]')) keep[el.id] = el.type === 'checkbox' ? el.checked : el.value;
    view.textContent = '';
    const a = cur();
    view.append(h('div', { id: 'av-alive-progress', role: 'status', 'aria-live': 'polite', style: 'font-size:12px;opacity:.8;margin-bottom:6px;' }));
    if (!a) { view.append(card(null, h('p', {}, 'Pick an avatar on the left.')), storyCard(null)); return; }
    const al = (st.data && st.data.alive) || { clips: [], cards: [], picks: [], stars: {} };
    view.append(voiceCard(a, al), talkCard(a, al), picksCard(a, al), cardsCard(a, al), storyCard(a));
    if (keep) for (const [k, v] of Object.entries(keep)) { const el = $(k); if (!el) continue; if (el.type === 'checkbox') el.checked = v; else if (el.tagName !== 'SELECT' || [...el.options].some((o) => o.value === v)) el.value = v; }
    st.keepFor = st.id;
  }
  const renderLabel = (a, r, stars) => `${stars && stars[r.id] ? '⭐ ' : ''}${[r.outfit, r.place, r.expression].filter(Boolean).join(' · ').slice(0, 60) || r.id}`;
  function pictureSelect(id, a, al, emptyLabel) {
    const list = a.renders.slice().reverse();
    return h('select', { id, 'aria-label': 'Picture' }, h('option', { value: '' }, emptyLabel), opts(list.map((r) => [r.id, renderLabel(a, r, al.stars)])));
  }

  // ------------------------------------------------------------ 🗣 A voice
  function voiceCard(a, al) {
    const v = st.voices || { piper: [], kokoro: [], hosts: [] };
    const choice = al.voice || v.choice || {};
    const engine = h('select', { id: 'av-voice-engine', 'aria-label': 'Voice engine' }, opts([['piper', 'Downloaded voices (piper)'], ['kokoro', '✨ Best quality (Kokoro, when installed)']], choice.engine || 'piper'));
    const piper = h('select', { id: 'av-voice-piper', 'aria-label': 'Voice' }, h('option', { value: '' }, v.piper.length ? '— pick a voice —' : '— no voice downloaded yet —'), opts(v.piper.map((x) => [x.id, x.label]), choice.voice));
    const kokoro = h('select', { id: 'av-voice-kokoro', 'aria-label': 'Kokoro voice' }, h('option', { value: '' }, '— Kokoro voice —'), opts(v.kokoro.map((x) => [x.id, x.label]), choice.kokoro_voice));
    const line = h('input', { type: 'text', id: 'av-voice-line', placeholder: 'A line to say (empty = from the voice card, or an AI writes one)', maxlength: '400' });
    const ai = h('input', { type: 'checkbox', id: 'av-voice-ai' });
    const hosts = h('div', { id: 'av-voice-hosts' });
    const pick = () => ({ id: a.id, engine: engine.value, voice: piper.value, kokoro_voice: kokoro.value });
    async function sample() {
      const r = await call('voiceSample', Object.assign(pick(), { line: line.value.trim() || undefined, ai: ai.checked }));
      if (!say(r, r.ok ? `🔊 ${r.by === 'user' ? '' : `(${r.by_label} wrote the line) `}${r.line}` : '').ok) return;
      try { if (r.audio) new Audio(`data:${r.mime || 'audio/wav'};base64,${r.audio}`).play(); else if (r.url) new Audio(r.url).play(); } catch (_) {}
    }
    async function save() {
      const ticked = [...hosts.querySelectorAll('input[data-ch]:checked')].map((x) => x.dataset.ch);
      const r = await call('voiceSet', Object.assign(pick(), { youtube_apply: ticked }));
      if (!say(r).ok) return;
      showHosts(r.youtube || []);
      load();
    }
    function showHosts(rows) {
      hosts.textContent = '';
      if (!rows.length) return;
      const W = { filled: '✅ now narrates with it', changed: '✅ changed', same: '= already this voice', diff: 'has its own voice', skipped: '—', failed: '⚠', fill: 'will be filled', change: 'will change' };
      hosts.append(h('p', { style: 'margin:6px 0 2px;font-size:12px;' }, '📺 Channels this avatar hosts:'),
        h('ul', { style: 'margin:0;padding-left:18px;font-size:12px;' }, rows.map((x) => h('li', {}, `${x.label || x.channel_id}: ${W[x.action] || x.action}${x.why ? ` (${x.why})` : ''}${x.action === 'diff' ? ` — now "${x.current}"` : ''} `,
          x.action === 'diff' ? h('label', {}, h('input', { type: 'checkbox', 'data-ch': x.channel_id }), ' change it to this voice') : null))));
    }
    if (v.hosts && v.hosts.length) showHosts(v.hosts.map((x) => ({ channel_id: x.channel_id, label: x.label, action: 'preview' })));
    async function previewHosts() { const r = await call('voiceSet', Object.assign(pick(), { preview: true })); if (r.ok) showHosts(r.youtube || []); else say(r); }
    return card('🗣 A voice',
      v.message ? note(v.message) : null,
      h('div', { class: 'sd-row' }, engine, piper, kokoro),
      h('div', { class: 'sd-row', style: 'margin-top:6px;' }, line, h('label', { style: 'font-size:12px;white-space:nowrap;' }, ai, ' ✍ an AI writes it')),
      h('div', { class: 'sd-row', style: 'margin-top:6px;' }, btn('▶ Hear it', sample, { id: 'btn-av-voice-sample' }), btn('💾 Use this voice', save, { id: 'btn-av-voice-save', class: 'primary' }), v.hosts && v.hosts.length ? btn('📺 What changes on the channels?', previewHosts, { id: 'btn-av-voice-preview' }) : null),
      al.voice ? note(`Now: ${al.voice.engine === 'kokoro' ? `✨ ${al.voice.kokoro_voice}` : al.voice.voice}${al.voice.sample_line ? ` — last sample: "${al.voice.sample_line}"` : ''}`) : note('No voice yet. The voice goes with the avatar: into its talking clips and, as the narration voice, to a 📺 channel it hosts that has no voice of its own.'),
      al.voice && al.voice.sample_url ? h('audio', { controls: true, src: al.voice.sample_url, style: 'width:100%;margin-top:4px;' }) : null,
      hosts);
  }

  // ------------------------------------------------------------ 🎬 Talking clip
  function talkCard(a, al) {
    const pic = pictureSelect('av-talk-picture', a, al, '— the newest picture —');
    const line = h('textarea', { id: 'av-talk-line', rows: '2', placeholder: 'What they say (empty = a line from the voice card, or an AI writes one)', maxlength: '400' });
    const ai = h('input', { type: 'checkbox', id: 'av-talk-ai' });
    const still = h('input', { type: 'checkbox', id: 'av-talk-still' });
    const motion = h('input', { type: 'text', id: 'av-talk-motion', placeholder: 'The motion (optional): turns to the camera and smiles…', maxlength: '600' });
    async function make() {
      const r = await call('talk', { id: a.id, render_id: pic.value || undefined, line: line.value.trim() || undefined, ai: ai.checked, still: still.checked, prompt: motion.value.trim() || undefined });
      if (say(r).ok) { const p = $('av-alive-progress'); if (p) p.textContent = '⏳ Making the talking clip…'; }
    }
    const list = h('div', { class: 'av-gallery' }, (al.clips || []).slice(0, 12).map((c) => h('figure', {},
      c.path_url ? h('video', { src: c.path_url, controls: true, preload: 'metadata' }) : null,
      h('figcaption', {}, `"${c.line}" · ${c.seconds ? `${Math.round(c.seconds)} s` : ''} · ${c.lip_sync ? 'lip-sync' : c.motion === 'picture-model' ? 'moving picture, no lip-sync' : 'still picture'}`))));
    return card('🎬 Talking clip',
      note('The avatar\'s voice saying a line, over one of its pictures brought to life by 🎬 Video. Honest: the motion comes from the picture model — the lips do not follow the words (no lip-sync model yet). Without 🎬 Video it is the still picture with the voice.'),
      h('div', { class: 'sd-row' }, pic, h('label', { style: 'font-size:12px;' }, still, ' still picture only')),
      line, motion,
      h('div', { class: 'sd-row', style: 'margin-top:6px;' }, h('label', { style: 'font-size:12px;' }, ai, ' ✍ an AI writes the line'), btn('🎬 Make the clip', make, { id: 'btn-av-talk', class: 'primary', disabled: !(al.voice) || (!a.renders.length && !a.look.refs.length) })),
      !al.voice ? note('Give the avatar a voice first (above).') : null,
      list);
  }

  // ------------------------------------------------------------ 🗳 Round Table picks
  function picksCard(a, al) {
    const recent = a.renders.slice(-12).reverse();
    const grid = h('div', { class: 'av-gallery', id: 'av-picks-grid' }, recent.map((r, i) => h('figure', {},
      r.url ? h('img', { src: r.url, alt: '' }) : null,
      h('figcaption', {}, h('label', {}, h('input', { type: 'checkbox', 'data-render': r.id, checked: i < 6 }), ` ${al.stars && al.stars[r.id] ? '⭐ ' : ''}${r.same && r.same.score != null ? `${Math.round(r.same.score * 100)}% same` : ''}`)))));
    async function pick(what) {
      const ids = [...grid.querySelectorAll('input[data-render]:checked')].map((x) => x.dataset.render);
      if (what === 'renders' && (ids.length < 2 || ids.length > 6)) return notice('Tick two to six pictures.', 'error');
      const r = await call('picks', { id: a.id, what, render_ids: what === 'renders' ? ids : undefined });
      if (say(r).ok) { const p = $('av-alive-progress'); if (p) p.textContent = '⏳ The Round Table is voting…'; }
    }
    const hasPitches = !!(a.plan && (a.plan.pitches || []).filter((x) => x && x.profile && !x.error).length >= 2);
    const last = (al.picks || []).slice(0, 3).map((k) => h('div', { class: 'av-alive-vote', style: 'border-top:1px solid #242424;margin-top:6px;padding-top:4px;font-size:12px;' },
      h('b', {}, `${k.what === 'pitches' ? '🧠 Pitches' : '🖼 Pictures'} — ${k.agreed ? `⭐ ${(k.options.find((o) => o.key === k.winner) || {}).label || k.winner}` : 'no two agreed, nothing marked'}`),
      h('ul', { style: 'margin:2px 0;padding-left:18px;' }, (k.votes || []).map((v) => h('li', {}, `${v.label}: ${v.letter ? `${v.letter}` : v.error ? `(no vote — ${v.error})` : 'none'}${v.reason ? ` — ${v.reason}` : ''}`)))));
    return card('🗳 Round Table picks',
      note('ChatGPT, Claude and Gemini each pick the best one on their own (never their own pitch). When two or more agree, it is marked ⭐.'),
      recent.length >= 2 ? grid : note('Make at least two pictures to choose between.'),
      h('div', { class: 'sd-row', style: 'margin-top:6px;' }, btn('🗳 Pick the best picture', () => pick('renders'), { id: 'btn-av-picks-renders', disabled: recent.length < 2 }), btn('🗳 Pick the best pitch', () => pick('pitches'), { id: 'btn-av-picks-pitches', disabled: !hasPitches })),
      al.pitch_star ? note(`⭐ Best pitch so far: ${al.pitch_star.who} (${al.pitch_star.votes} votes)`) : null,
      last);
  }

  // ------------------------------------------------------------ 🃏 Cards
  function cardsCard(a, al) {
    const d = st.data || {};
    const kind = h('select', { id: 'av-card-kind', 'aria-label': 'Card' }, opts((d.kinds || [{ id: 'trading', label: 'Trading card' }, { id: 'profile', label: 'Profile card' }]).map((x) => [x.id, x.label]), 'trading'));
    const style = h('select', { id: 'av-card-style', 'aria-label': 'Style' }, opts((d.styles || [{ id: 'classic', label: 'Classic gold' }]).map((x) => [x.id, x.label]), 'classic'));
    const pic = pictureSelect('av-card-picture', a, al, '— ⭐ pick, else the main face —');
    const tagline = h('input', { type: 'text', id: 'av-card-tagline', placeholder: 'Tagline (empty = role · origin, or the AI\'s)', maxlength: '120' });
    const stats = [0, 1, 2].map((i) => h('div', { class: 'sd-row' }, h('input', { type: 'text', id: `av-card-stat-${i}`, placeholder: `Stat or trait ${i + 1}`, maxlength: '30' }), h('input', { type: 'number', id: `av-card-val-${i}`, min: '1', max: '10', placeholder: '1–10', style: 'width:70px;' })));
    const quote = h('input', { type: 'text', id: 'av-card-quote', placeholder: 'A quote in their voice (empty = a sample line)', maxlength: '200' });
    const ai = h('input', { type: 'checkbox', id: 'av-card-ai' });
    async function make() {
      const s = stats.map((_, i) => ({ label: $(`av-card-stat-${i}`).value.trim(), value: $(`av-card-val-${i}`).value ? Number($(`av-card-val-${i}`).value) : undefined })).filter((x) => x.label);
      const r = await call('card', { id: a.id, kind: kind.value, style: style.value, render_id: pic.value || undefined, tagline: tagline.value.trim() || undefined, stats: s, quote: quote.value.trim() || undefined, ai: ai.checked });
      if (say(r).ok) load();
    }
    const list = h('div', { class: 'av-gallery' }, (al.cards || []).slice(0, 12).map((c) => h('figure', {},
      h('img', { src: c.png_url || c.svg_url || '', alt: `${c.kind} card` }),
      h('figcaption', {}, `${c.kind === 'profile' ? 'Profile' : 'Trading'} · ${c.style}${c.png_url ? '' : ' · SVG'}`))));
    return card('🃏 Trading card & profile card',
      h('div', { class: 'sd-row' }, kind, style, pic), tagline, ...stats, quote,
      h('div', { class: 'sd-row', style: 'margin-top:6px;' }, h('label', { style: 'font-size:12px;' }, ai, ' ✍ an AI fills what I left empty'), btn('🃏 Make the card', make, { id: 'btn-av-card', class: 'primary' })),
      note('Your words go on the card as you wrote them; the AI only fills empty parts. Saved as PNG and SVG in the avatar\'s folder (alive/).'),
      list);
  }

  // ------------------------------------------------------------ ✍ Short story spark
  function storyCard(a) {
    const d = st.data || {};
    const all = avatars();
    const boxes = h('div', { id: 'av-story-cast' }, all.map((x) => h('label', { style: 'display:inline-flex;gap:4px;align-items:center;margin-right:10px;font-size:12px;' }, h('input', { type: 'checkbox', 'data-av': x.id, checked: !!(a && x.id === a.id) }), x.name)));
    async function spark() {
      const ids = [...boxes.querySelectorAll('input[data-av]:checked')].map((x) => x.dataset.av);
      if (!ids.length || ids.length > 3) return notice('Tick one to three avatars.', 'error');
      const r = await call('storySpark', { ids });
      if (say(r).ok) { const p = $('av-alive-progress'); if (p) p.textContent = '⏳ The AIs are pitching stories…'; }
    }
    async function make(s, i, titleEl, ideaEl) {
      const p = s.pitches[i];
      if (!window.confirm(`Make "${titleEl.value.trim() || p.title}" a new short story in Akọwe with ${s.cast.map((c) => c.name).join(', ')} as the cast, and start ⚡ Make a book for me on it?`)) return;
      const r = await call('storyMake', { spark_id: s.id, pitch: Object.assign({}, p, { title: titleEl.value.trim() || p.title, idea: ideaEl.value.trim() || p.idea }) });
      say(r); if (r.ok) load();
    }
    const sparks = (d.sparks || []).slice(0, 4).map((s) => h('div', { class: 'av-alive-spark', style: 'border-top:1px solid #242424;margin-top:8px;padding-top:6px;' },
      h('div', { style: 'font-size:12px;opacity:.8;' }, `Starring ${s.cast.map((c) => c.name).join(', ')}`),
      h('div', { class: 'av-pitches' }, s.pitches.map((p, i) => {
        const title = h('input', { type: 'text', value: p.title, maxlength: '200', 'aria-label': 'Title' });
        const idea = h('textarea', { rows: '4', value: p.idea, maxlength: '3800', 'aria-label': 'The idea' });
        return h('div', { class: 'sd-card av-pitch' }, h('div', { style: 'font-size:11px;opacity:.7;' }, `🤖 ${p.label}${p.genre ? ` · ${p.genre}` : ''}${p.tone ? ` · ${p.tone}` : ''}`), title, p.logline ? h('p', { class: 'av-pv' }, p.logline) : null, idea, btn('📖 Make it in Akọwe', () => make(s, i, title, idea), { class: 'primary' }));
      }))));
    const stories = (d.stories || []).slice(0, 20);
    return card('✍ Short story spark',
      note('Pick one to three avatars; the AIs each pitch a short story starring them. "Make it in Akọwe" makes a new short-story book with them as the cast (only empty fields are filled) and starts writing it.'),
      all.length ? boxes : note('No avatars yet.'),
      h('div', { class: 'sd-row', style: 'margin-top:6px;' }, btn('✨ Spark story ideas', spark, { id: 'btn-av-spark', class: 'primary', disabled: !all.length })),
      sparks,
      stories.length ? h('div', { style: 'margin-top:8px;' }, h('b', {}, '📚 Your short stories'), h('ul', { id: 'av-story-list', style: 'margin:2px 0;padding-left:18px;font-size:12px;' }, stories.map((x) => h('li', {}, `${x.title} — ${x.cast.map((c) => c.name).join(', ')}${x.run ? ' · ⚡ writing started' : ''}`)))) : null);
  }
})();
