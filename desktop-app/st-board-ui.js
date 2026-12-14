'use strict';
/*
 * st-board-ui.js — 🎛️ Studio: 📄 Your stories + the story room (📖 Read · 🎞 Storyboard). The engine is st-board.js.
 *
 *   Left side   📄 Your stories: ➕ Bring in a story (Word .docx, .odt, PDF, .txt, .md) — or drop the file anywhere on
 *               the Studio — and the stories brought in (title, words, frames made). Click one to open its room.
 *   The room    replaces the project view while it is open (✕ Close goes back):
 *     📖 Read        the chapters (pick one) and their text, exactly as written; 🔊 Read aloud / ⏹ Stop (the app's voice)
 *     🎞 Storyboard  how many frames · the look · the picture engine → 📋 Plan the frames (captions + prompts, no
 *                    pictures yet) → ▶ Make the pictures (one by one, square) / ⏹ Stop. Each frame: its number, chapter
 *                    and moment, ✏ change what it draws, 🔁 make it again, a click shows it big. ▶ Play the sequence
 *                    steps through the frames like a rough cut of the video; 📸 Save as one picture makes a storyboard
 *                    sheet. 🎛️ Make it a project hands the story to the Studio planner.
 *   window.StudioStory = { pick(), open(id), close(), current(), plan(count, style), make(), stop(), play(), list() }
 *                        — 🎙 Jarvis uses it.
 * Every text from the story, a caption or a prompt is shown with textContent (never as HTML).
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const api = (window.api && window.api.st) || null;
  const panel = $('studio-tab');
  if (!panel || !api || typeof api.storyList !== 'function') return;

  const LOOKS = [['cinematic', '🎬 Film still'], ['storybook', '📕 Storybook'], ['anime', '✨ Anime'], ['comic', '💥 Comic'], ['watercolor', '🖌 Watercolor'], ['photo', '📷 Photo-real'], ['sketch', '✏ Pencil sketch']];
  const ENGINES = [['auto', 'Whatever is set up'], ['sd', 'Stable Diffusion (free, on this PC)'], ['chatgpt', 'ChatGPT (your account)'], ['openai', 'OpenAI pictures (paid, your key)']];
  const COUNTS = [4, 6, 9, 12, 16];
  const STATE_WORD = { waiting: '⏳ Waiting', making: '🎨 Making…', done: '', failed: '⚠ Not made' };
  const S = { list: [], cur: null, view: 'read', chapter: 0, reading: false, playing: null, mounted: false };

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v; else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
    return el;
  }
  const btn = (label, fn, attrs) => h('button', Object.assign({ type: 'button', onclick: fn }, attrs || {}), label);
  async function call(fn, ...args) {
    if (typeof api[fn] !== 'function') return { ok: false, error: 'NO_API', message: 'This part of the app is not available (restart AutoInjector).' };
    try { return (await api[fn](...args)) || { ok: false }; } catch (e) { return { ok: false, error: 'ERROR', message: 'Something went wrong — try again.' }; }
  }
  function note(text, tone) {
    const n = $('sb-note'); if (!n) return;
    n.textContent = text || ''; n.dataset.tone = tone || ''; n.hidden = !text;
  }
  function fail(r) { if (r && r.error === 'CANCELLED') return; note(`${(r && r.message) || 'That didn\'t work.'}${r && r.todo ? ` ${r.todo}` : ''}`, 'error'); }

  const css = `
    #sb-stories .sb-item { display:block; width:100%; text-align:left; padding:6px 8px; margin:3px 0; border:1px solid #2c2c2c; border-radius:8px; background:#161616; color:inherit; cursor:pointer; }
    #sb-stories .sb-item[aria-current="true"] { border-color:#6d5fd6; background:#1c1a2e; }
    #sb-stories .sb-item .t { font-weight:600; overflow-wrap:anywhere; } #sb-stories .sb-item .s { font-size:11.5px; color:#a9a9a9; }
    .sb-drop { border:1px dashed #3a3a3a; border-radius:8px; padding:8px; font-size:12px; color:#a9a9a9; text-align:center; margin-top:6px; }
    #studio-tab.sb-dragging .sb-drop, #studio-tab.sb-dragging #st-main { outline:2px dashed #6d5fd6; outline-offset:-4px; }
    #st-main.sb-open > :not(#sb-room) { display:none !important; }
    #sb-room { display:flex; flex-direction:column; gap:10px; min-width:0; }
    #sb-room h2 { margin:0; font-size:18px; overflow-wrap:anywhere; }
    .sb-meta { font-size:12px; color:#a9a9a9; }
    .sb-row { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
    .sb-row select { width:auto !important; }
    #sb-note { padding:6px 9px; border-radius:7px; background:#1b2a1f; border:1px solid #2f5a3a; font-size:12.5px; overflow-wrap:anywhere; }
    #sb-note[data-tone="error"] { background:#2a1717; border-color:#6a2f2f; }
    #sb-read-text { max-height:62vh; overflow:auto; padding:10px 14px; background:#141414; border:1px solid #262626; border-radius:8px; line-height:1.6; font-size:14px; }
    #sb-read-text p { margin:0 0 10px; overflow-wrap:anywhere; }
    .sb-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(180px, 1fr)); gap:10px; }
    .sb-frame { border:1px solid #2c2c2c; border-radius:10px; background:#161616; padding:6px; display:flex; flex-direction:column; gap:5px; min-width:0; }
    .sb-frame[data-state="making"] { border-color:#6d5fd6; } .sb-frame[data-state="failed"] { border-color:#7a3a3a; }
    .sb-sq { position:relative; aspect-ratio:1 / 1; border-radius:7px; background:#0d0d0d; overflow:hidden; display:flex; align-items:center; justify-content:center; text-align:center; font-size:12px; color:#9a9a9a; padding:6px; cursor:default; }
    .sb-sq img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; cursor:zoom-in; }
    .sb-n { position:absolute; left:6px; top:6px; z-index:1; background:rgba(0,0,0,.7); color:#fff; border-radius:6px; padding:1px 7px; font-weight:700; font-size:12px; }
    .sb-cap { font-size:12px; line-height:1.35; overflow-wrap:anywhere; }
    .sb-ch { font-size:11px; color:#a9a9a9; overflow-wrap:anywhere; }
    .sb-frame textarea { width:100%; min-height:70px; font-size:12px; }
    .sb-err { font-size:11.5px; color:#ffb0a0; overflow-wrap:anywhere; }
    #sb-player { position:fixed; inset:0; z-index:9000; background:rgba(0,0,0,.92); display:flex; flex-direction:column; align-items:center; justify-content:center; gap:12px; padding:16px; }
    #sb-player img { max-width:min(86vw, 86vh); max-height:min(86vw, 78vh); aspect-ratio:1 / 1; object-fit:contain; border-radius:10px; background:#000; }
    #sb-player .sb-pcap { max-width:760px; text-align:center; color:#eee; font-size:15px; overflow-wrap:anywhere; }
    @media (prefers-reduced-motion: reduce) { #sb-player img { transition:none; } }`;
  document.head.append(h('style', { id: 'sb-style' }, css));

  // ------------------------------------------------------------ 📄 Your stories (left side)
  function mount() {
    if (S.mounted || !$('st-side') || !$('st-main')) return;
    S.mounted = true;
    $('st-side').append(h('div', { class: 'st-card', id: 'sb-stories' },
      h('h3', { id: 'sb-list-head' }, '📄 Your stories'),
      h('div', { class: 'st-small' }, 'Have a story already? Bring it in to read it, storyboard it as square pictures, and make it into a video.'),
      h('div', { class: 'sb-row' }, btn('➕ Bring in a story', pick, { id: 'btn-sb-pick', class: 'primary', title: 'A Word file (.docx), PDF, OpenDocument (.odt), text (.txt) or Markdown (.md) file' })),
      h('div', { class: 'sb-drop', id: 'sb-drop' }, 'or drop a Word, PDF or text file here'),
      h('div', { id: 'sb-list', role: 'list' })));
    $('st-main').prepend(h('section', { id: 'sb-room', hidden: true, 'aria-label': 'Story room' }));
    // a project chosen on the left closes the room
    $('st-side').addEventListener('click', (e) => { if (e.target.closest('#st-list .st-item, #btn-st-plan, #btn-st-create')) close(); });
    refreshList();
  }
  async function refreshList() {
    const r = await call('storyList');
    if (r.ok) S.list = r.stories;
    const box = $('sb-list'); if (!box) return;
    // right under ✨ Start a project (st-studio.js adds that card when the tab first opens)
    const start = $('st-start'); const card = $('sb-stories');
    if (start && card && start.nextElementSibling !== card) start.after(card);
    box.textContent = '';
    $('sb-list-head').textContent = S.list.length ? `📄 Your stories (${S.list.length})` : '📄 Your stories';
    for (const s of S.list) {
      box.append(h('button', { class: 'sb-item', role: 'listitem', 'data-id': s.id, 'aria-current': String(!!(S.cur && S.cur.story.id === s.id)), onclick: () => open(s.id) },
        h('div', { class: 't' }, s.title),
        h('div', { class: 's' }, `${s.kindLabel || s.kind} · ${Number(s.words).toLocaleString('en')} words · ${s.chapters} chapter${s.chapters === 1 ? '' : 's'}${s.frames ? ` · 🎞 ${s.made} of ${s.frames} frames` : ''}${s.running ? ' · making…' : ''}`)));
    }
  }
  async function bringIn(r) {
    if (!r.ok) { if (r.error !== 'CANCELLED') { ensureRoomForNote(); fail(r); } return r; }
    await refreshList();
    await open(r.story.id);
    note(`📄 “${r.story.title}” is in — ${Number(r.story.words).toLocaleString('en')} words, ${r.story.chapters.length} chapter${r.story.chapters.length === 1 ? '' : 's'}. Read it here, or make its storyboard in 🎞 Storyboard.`);
    return r;
  }
  async function pick() { return bringIn(await call('storyPick')); }
  function ensureRoomForNote() {
    if (S.cur) return;
    const room = $('sb-room'); if (!room) return;
    room.textContent = ''; room.hidden = false; $('st-main').classList.add('sb-open');
    room.append(h('div', { class: 'sb-row' }, h('h2', {}, '📄 Bring in a story'), h('span', { style: 'flex:1' }), btn('✕ Close', close, { id: 'btn-sb-close' })), h('div', { id: 'sb-note', role: 'status', 'aria-live': 'polite', hidden: true }));
  }

  // drop a file anywhere on the Studio
  panel.addEventListener('dragover', (e) => { if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')) { e.preventDefault(); panel.classList.add('sb-dragging'); } });
  panel.addEventListener('dragleave', (e) => { if (!panel.contains(e.relatedTarget)) panel.classList.remove('sb-dragging'); });
  panel.addEventListener('drop', async (e) => {
    panel.classList.remove('sb-dragging');
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    e.preventDefault();
    await bringIn(await call('storyOpen', f));
  });

  // ------------------------------------------------------------ the room
  async function open(id) {
    mount();
    const r = await call('storyGet', id);
    if (!r.ok) { ensureRoomForNote(); fail(r); return r; }
    const same = S.cur && S.cur.story.id === id;
    S.cur = r;
    if (!same) { S.chapter = 0; stopReading(); S.view = r.board && r.board.frames.length ? 'board' : 'read'; }
    drawRoom();
    [...document.querySelectorAll('#sb-list .sb-item')].forEach((b) => b.setAttribute('aria-current', String(b.dataset.id === id)));
    return r;
  }
  function close() {
    stopReading(); stopPlay();
    S.cur = null;
    const room = $('sb-room'); if (room) { room.hidden = true; room.textContent = ''; }
    if ($('st-main')) $('st-main').classList.remove('sb-open');
    [...document.querySelectorAll('#sb-list .sb-item')].forEach((b) => b.setAttribute('aria-current', 'false'));
  }
  function drawRoom() {
    const room = $('sb-room'); if (!room || !S.cur) return;
    const s = S.cur.story;
    room.textContent = ''; room.hidden = false; $('st-main').classList.add('sb-open');
    room.append(
      h('div', { class: 'st-card' },
        h('div', { class: 'sb-row' }, h('h2', { id: 'sb-title' }, `📄 ${s.title}`), h('span', { style: 'flex:1' }), btn('✕ Close', close, { id: 'btn-sb-close', title: 'Back to the projects' })),
        h('div', { class: 'sb-meta', id: 'sb-meta' }, `${s.kindLabel || s.kind} “${s.file}” · ${Number(s.words).toLocaleString('en')} words · ${s.chapters.length} chapter${s.chapters.length === 1 ? '' : 's'} · about ${Math.max(1, Math.round(s.words / 230))} min to read`),
        h('div', { class: 'sb-row', style: 'margin-top:6px;' },
          btn('🎛️ Make it a project', () => toProject(false), { id: 'btn-sb-project', title: 'A Studio project from this story (you choose its steps)' }),
          btn('🧠 Plan it with the AIs', () => toProject(true), { id: 'btn-sb-plan-project', title: 'The AIs plan the video (and more) from your story — nothing runs until you press ▶ Run' }),
          btn('📂 Folder', () => call('storyFolder', s.id), { id: 'btn-sb-folder', title: 'Open the folder with the story and its pictures' }),
          btn('🗑 Remove', removeStory, { id: 'btn-sb-remove', title: 'Remove this story and its storyboard pictures from the Studio (your original file is not touched)' }))),
      h('div', { id: 'sb-note', role: 'status', 'aria-live': 'polite', hidden: true }),
      h('div', { role: 'tablist', class: 'sb-row', 'aria-label': 'Story room' },
        ['read', 'board'].map((v) => h('button', { type: 'button', role: 'tab', class: 'st-sub', id: `sb-tab-${v}`, 'aria-selected': String(S.view === v), 'aria-controls': `sb-view-${v}`, onclick: () => { S.view = v; drawRoom(); } }, v === 'read' ? '📖 Read' : '🎞 Storyboard'))),
      h('div', { id: 'sb-view-read', role: 'tabpanel', 'aria-labelledby': 'sb-tab-read', hidden: S.view !== 'read' }),
      h('div', { id: 'sb-view-board', role: 'tabpanel', 'aria-labelledby': 'sb-tab-board', hidden: S.view !== 'board' }));
    if (S.view === 'read') drawRead(); else drawBoard();
  }

  // ------------------------------------------------------------ 📖 Read
  function drawRead() {
    const box = $('sb-view-read'); const s = S.cur.story;
    const ch = s.chapters[Math.min(S.chapter, s.chapters.length - 1)];
    const sel = h('select', { id: 'sb-chapter', 'aria-label': 'Chapter', onchange: () => { S.chapter = Number(sel.value); stopReading(); drawRead(); } },
      s.chapters.map((c, i) => h('option', { value: String(i), selected: i === S.chapter }, `${i + 1}. ${c.title} (${Number(c.words).toLocaleString('en')} words)`)));
    const text = h('div', { id: 'sb-read-text', tabindex: '0', 'aria-label': `The text of ${ch.title}` });
    text.append(h('h3', {}, ch.title));
    for (const p of ch.text.split(/\n\n+/)) text.append(h('p', {}, p));
    box.textContent = '';
    box.append(h('div', { class: 'sb-row' },
      sel,
      btn('◀', () => { if (S.chapter > 0) { S.chapter--; stopReading(); drawRead(); } }, { id: 'btn-sb-prev', 'aria-label': 'Previous chapter', disabled: S.chapter === 0 }),
      btn('▶', () => { if (S.chapter < s.chapters.length - 1) { S.chapter++; stopReading(); drawRead(); } }, { id: 'btn-sb-next', 'aria-label': 'Next chapter', disabled: S.chapter >= s.chapters.length - 1 }),
      btn(S.reading ? '⏹ Stop reading' : '🔊 Read aloud', toggleRead, { id: 'btn-sb-read', title: 'Read this chapter out loud with the app\'s voice' })), text);
  }
  function speaker() { return window.VoiceUI && window.VoiceUI.speaker; }
  async function toggleRead() {
    if (S.reading) { stopReading(); drawRead(); return; }
    const sp = speaker();
    if (!sp) { note('Reading aloud isn\'t available in this window.', 'error'); return; }
    const ch = S.cur.story.chapters[S.chapter];
    S.reading = true; drawRead();
    const r = await sp.speak(`${ch.title}. ${ch.text}`, 'butler', { story: S.cur.story.id });
    S.reading = false;
    if ($('sb-view-read') && !$('sb-view-read').hidden) drawRead();
    if (r && !r.ok && r.error === 'NO_VOICE') note('No voice could read it — check 🔊 Voice in the AI settings (this PC\'s voices or a Piper voice).', 'error');
  }
  function stopReading() { if (S.reading) { try { const sp = speaker(); if (sp) sp.stop(); } catch (_) {} } S.reading = false; }

  // ------------------------------------------------------------ 🎞 Storyboard
  function drawBoard() {
    const box = $('sb-view-board'); if (!box) return;
    const b = S.cur.board;
    const style = (b && b.style) || 'cinematic';
    const count = (b && b.frames.length) || 9;
    const made = b ? b.frames.filter((f) => f.state === 'done').length : 0;
    box.textContent = '';
    const countSel = h('select', { id: 'sb-count', 'aria-label': 'How many frames' }, COUNTS.map((n) => h('option', { value: String(n), selected: n === count }, `${n} frames`)));
    if (!COUNTS.includes(count)) countSel.append(h('option', { value: String(count), selected: true }, `${count} frames`));
    const lookSel = h('select', { id: 'sb-look', 'aria-label': 'The look' }, LOOKS.map(([v, l]) => h('option', { value: v, selected: v === style }, l)));
    const engSel = h('select', { id: 'sb-engine', 'aria-label': 'Picture engine' }, ENGINES.map(([v, l]) => h('option', { value: v, selected: v === ((b && b.engine) || 'auto') }, l)));
    box.append(h('div', { class: 'st-card' },
      h('div', { class: 'sb-row' }, countSel, lookSel, h('label', { class: 'st-small', for: 'sb-engine' }, 'made with'), engSel),
      h('div', { class: 'sb-row', style: 'margin-top:6px;' },
        btn(b ? '📋 Plan again' : '📋 Plan the frames', planBoard, { id: 'btn-sb-plan', class: b ? '' : 'primary', disabled: b && b.running, title: 'Pick the moments from your story — captions and picture prompts, no pictures yet' }),
        b ? btn(b.running ? '⏹ Stop' : made && made < b.frames.length ? '▶ Make the rest' : made ? '✔ All made' : '▶ Make the pictures', b.running ? stopBoard : makeBoard, { id: 'btn-sb-make', class: b.running ? '' : 'primary', disabled: !b.running && made === b.frames.length, title: b.running ? 'Stop after the picture being made now — everything made is kept' : 'Make the square pictures one by one' }) : null,
        b && made ? btn('▶ Play the sequence', () => play(0), { id: 'btn-sb-play', title: 'Show the frames one after another, like a rough cut of the video' }) : null,
        b && made ? btn('📸 Save as one picture', saveSheet, { id: 'btn-sb-sheet', title: 'One storyboard sheet with every frame, numbered, in the story folder' }) : null),
      h('div', { class: 'st-small', id: 'sb-progress', role: 'status', 'aria-live': 'polite' }, b ? `${made} of ${b.frames.length} pictures made${b.running ? ' — making…' : ''}${b.frames.some((f) => f.state === 'failed') ? ` · ⚠ ${b.frames.filter((f) => f.state === 'failed').length} not made` : ''}` : 'Choose how many frames and the look, then 📋 Plan the frames. Nothing is drawn until you press ▶ Make the pictures.')));
    if (!b) return;
    const grid = h('div', { class: 'sb-grid', id: 'sb-grid' });
    for (const f of b.frames) grid.append(frameEl(f));
    box.append(grid);
  }
  function frameEl(f) {
    const sq = h('div', { class: 'sb-sq' }, h('span', { class: 'sb-n' }, String(f.n)));
    if (f.url && f.state === 'done') sq.append(h('img', { src: f.url, alt: `Frame ${f.n}: ${f.caption}`, onclick: () => play(S.cur.board.frames.indexOf(S.cur.board.frames.find((x) => x.n === f.n)), true) }));
    else sq.append(h('span', {}, STATE_WORD[f.state] || ''));
    const el = h('div', { class: 'sb-frame', 'data-n': String(f.n), 'data-state': f.state, id: `sb-frame-${f.n}` },
      sq,
      f.chapter ? h('div', { class: 'sb-ch' }, f.chapter) : null,
      h('div', { class: 'sb-cap' }, f.caption),
      f.state === 'failed' ? h('div', { class: 'sb-err' }, `${f.message || 'Not made.'}${f.todo ? ` ${f.todo}` : ''}`) : null,
      h('div', { class: 'sb-row' },
        btn('✏', () => editFrame(f.n), { 'aria-label': `Change what frame ${f.n} draws`, title: 'Change what this frame draws', class: 'sb-edit' }),
        btn('🔁', () => remake(f.n), { 'aria-label': `Make frame ${f.n} again`, title: 'Make this picture again', class: 'sb-redo', disabled: S.cur.board.running })));
    return el;
  }
  function editFrame(n) {
    const el = $(`sb-frame-${n}`); const f = S.cur.board.frames.find((x) => x.n === n);
    if (!el || !f || el.querySelector('textarea')) return;
    const ta = h('textarea', { 'aria-label': `What frame ${n} draws`, maxlength: '900' }); ta.value = f.prompt;
    const row = h('div', { class: 'sb-row' },
      btn('💾 Save', async () => { const r = await call('boardFrame', S.cur.story.id, n, { prompt: ta.value }); if (!r.ok) return fail(r); await open(S.cur.story.id); note(`Frame ${n}: saved. Press 🔁 to draw it again with the new words.`); }, { class: 'primary' }),
      btn('💾 Save and redraw', async () => { const r = await call('boardFrame', S.cur.story.id, n, { prompt: ta.value, remake: true }); if (!r.ok) return fail(r); await open(S.cur.story.id); note(`Frame ${n}: drawing it again…`); }),
      btn('Cancel', () => drawBoard()));
    el.append(ta, row); ta.focus();
  }
  async function planBoard(countArg, styleArg) {
    if (!S.cur) return { ok: false, error: 'NO_STORY', message: 'Open a story first.' };
    const count = Number(countArg) || Number(($('sb-count') || {}).value) || 9;
    const style = (typeof styleArg === 'string' && styleArg) || ($('sb-look') || {}).value || 'cinematic';
    const r = await call('boardPlan', S.cur.story.id, count, style);
    if (!r.ok) { fail(r); return r; }
    S.view = 'board';
    await open(S.cur.story.id);
    note(`📋 ${r.board.frames.length} frames planned from your story. Check the moments (✏ to change one), then ▶ Make the pictures.`);
    return r;
  }
  async function makeBoard() {
    if (!S.cur) return { ok: false, error: 'NO_STORY', message: 'Open a story first.' };
    if (!S.cur.board) { const p = await planBoard(); if (!p.ok) return p; }
    const r = await call('boardMake', S.cur.story.id, null, ($('sb-engine') || {}).value || 'auto');
    if (!r.ok) { fail(r); return r; }
    await open(S.cur.story.id);
    note(r.nothing ? r.message : `🎨 Making ${r.frames} square picture${r.frames === 1 ? '' : 's'}, one by one — they appear here as each is done.`);
    return r;
  }
  async function stopBoard() {
    if (!S.cur) return { ok: true };
    const r = await call('boardStop', S.cur.story.id);
    if (r.message) note(r.message);
    return r;
  }
  async function remake(n) {
    const r = await call('boardFrame', S.cur.story.id, n, { remake: true });
    if (!r.ok) return fail(r);
    await open(S.cur.story.id);
  }
  async function removeStory() {
    const s = S.cur && S.cur.story; if (!s) return;
    if (!window.confirm(`Remove “${s.title}” and its storyboard pictures from the Studio?\n\nYour original file (${s.file}) is not touched.`)) return;
    const r = await call('storyRemove', s.id);
    if (!r.ok) return fail(r);
    close(); await refreshList();
  }
  async function toProject(planIt) {
    const s = S.cur && S.cur.story; if (!s) return { ok: false };
    const r = await call('storyProject', s.id, planIt ? { plan: true, who: ['chatgpt', 'claude', 'gemini'] } : {});
    if (!r.ok) { fail(r); return r; }
    const pid = r.id || (r.project && r.project.id);
    close();
    try { if (window.stShowTab) window.stShowTab(); } catch (_) {}
    // let the Studio list pick it up, then open it (st-studio.js listens to its own buttons; a click on the item opens it)
    setTimeout(() => { const item = document.querySelector(`#st-list .st-item[data-id="${pid}"]`); if (item) item.click(); }, 700);
    return r;
  }

  // ------------------------------------------------------------ ▶ the sequence player + 📸 the sheet
  function madeFrames() { return S.cur && S.cur.board ? S.cur.board.frames.filter((f) => f.state === 'done' && f.url) : []; }
  function play(start, still) {
    const frames = madeFrames();
    if (!frames.length) { note('No pictures yet — press ▶ Make the pictures first.', 'error'); return { ok: false }; }
    stopPlay();
    let i = Math.max(0, Math.min(frames.length - 1, Number(start) || 0));
    if (still) { const all = S.cur.board.frames; const f = all[start]; i = Math.max(0, frames.indexOf(f)); }
    const img = h('img', { alt: '' }); const cap = h('div', { class: 'sb-pcap', role: 'status', 'aria-live': 'polite' });
    const count = h('div', { class: 'st-small' });
    const pp = btn(still ? '▶ Play' : '⏸ Pause', () => { if (S.playing && S.playing.timer) { clearInterval(S.playing.timer); S.playing.timer = null; pp.textContent = '▶ Play'; } else { S.playing.timer = setInterval(() => show(i + 1), 2600); pp.textContent = '⏸ Pause'; } }, { id: 'btn-sb-pp' });
    const box = h('div', { id: 'sb-player', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'The storyboard, frame by frame' }, img, cap, count,
      h('div', { class: 'sb-row' }, btn('◀', () => show(i - 1), { 'aria-label': 'Previous frame' }), pp, btn('▶|', () => show(i + 1), { 'aria-label': 'Next frame' }), btn('✕ Close', stopPlay, { id: 'btn-sb-player-close' })));
    function show(k) {
      if (k >= frames.length) { if (S.playing && S.playing.timer) { clearInterval(S.playing.timer); S.playing.timer = null; pp.textContent = '▶ Play'; } k = frames.length - 1; }
      i = Math.max(0, k);
      const f = frames[i];
      img.src = f.url; img.alt = `Frame ${f.n}`; cap.textContent = f.caption; count.textContent = `Frame ${f.n} · ${i + 1} of ${frames.length}${f.chapter ? ` · ${f.chapter}` : ''}`;
    }
    const onKey = (e) => { if (e.key === 'Escape') stopPlay(); else if (e.key === 'ArrowRight') show(i + 1); else if (e.key === 'ArrowLeft') show(i - 1); };
    document.addEventListener('keydown', onKey);
    document.body.append(box);
    S.playing = { box, onKey, timer: still ? null : setInterval(() => show(i + 1), 2600), back: document.activeElement };
    show(i);
    $('btn-sb-player-close').focus();
    return { ok: true, frames: frames.length };
  }
  function stopPlay() {
    if (!S.playing) return;
    if (S.playing.timer) clearInterval(S.playing.timer);
    document.removeEventListener('keydown', S.playing.onKey);
    S.playing.box.remove();
    try { if (S.playing.back && S.playing.back.focus) S.playing.back.focus(); } catch (_) {}
    S.playing = null;
  }
  async function saveSheet() {
    const frames = madeFrames(); if (!frames.length) return;
    note('📸 Making the storyboard sheet…');
    const cols = frames.length <= 4 ? 2 : frames.length <= 9 ? 3 : 4;
    const cell = 360, capH = 64, pad = 18, head = 64;
    const rows = Math.ceil(frames.length / cols);
    const c = document.createElement('canvas');
    c.width = pad + cols * (cell + pad); c.height = head + rows * (cell + capH + pad) + pad;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#111111'; g.font = 'bold 26px system-ui, sans-serif'; g.fillText(`${S.cur.story.title} — storyboard`, pad, 42);
    const load = (src) => new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = src; });
    for (let k = 0; k < frames.length; k++) {
      const f = frames[k]; const x = pad + (k % cols) * (cell + pad); const y = head + Math.floor(k / cols) * (cell + capH + pad);
      const im = await load(f.url);
      g.fillStyle = '#e9e9e9'; g.fillRect(x, y, cell, cell);
      if (im) { const s = Math.min(im.width, im.height); g.drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, x, y, cell, cell); }
      g.fillStyle = '#111'; g.fillRect(x, y, 34, 28); g.fillStyle = '#fff'; g.font = 'bold 17px system-ui, sans-serif'; g.fillText(String(f.n), x + 9, y + 20);
      g.fillStyle = '#222'; g.font = '14px system-ui, sans-serif';
      const words = f.caption.split(/\s+/); let line = ''; let ly = y + cell + 18; let lines = 0;
      for (const w of words) { const t = line ? `${line} ${w}` : w; if (g.measureText(t).width > cell && line) { g.fillText(line, x, ly); ly += 18; line = w; if (++lines >= 2) { line += ' …'; break; } } else line = t; }
      if (line && lines < 3) g.fillText(line, x, ly);
    }
    let data;
    try { data = c.toDataURL('image/png'); } catch (_) { note('The storyboard sheet could not be drawn.', 'error'); return; }
    const r = await call('boardSheet', S.cur.story.id, data);
    if (!r.ok) return fail(r);
    note('📸 Saved the storyboard sheet in the story folder (📂 Folder opens it).');
  }

  // ------------------------------------------------------------ live updates
  if (typeof api.onBoard === 'function') api.onBoard((ev) => {
    if (!ev || !S.cur || ev.id !== S.cur.story.id) { if (ev && (ev.type !== 'frame')) refreshList(); return; }
    const b = S.cur.board; if (!b) return;
    if (ev.type === 'frame' && ev.frame) {
      const i = b.frames.findIndex((f) => f.n === ev.n); if (i >= 0) b.frames[i] = ev.frame;
      b.running = true;
      const old = $(`sb-frame-${ev.n}`); if (old && !old.querySelector('textarea')) old.replaceWith(frameEl(ev.frame));
      const pr = $('sb-progress'); if (pr) pr.textContent = `${ev.made} of ${ev.total} pictures made — making…`;
      return;
    }
    b.running = false;
    open(S.cur.story.id).then(() => {
      if (ev.type === 'done') note(`✅ The storyboard is ready — ${ev.made} of ${ev.total} pictures. ▶ Play the sequence to see it run.`);
      else if (ev.type === 'stopped') note(`⏹ Stopped — ${ev.made} of ${ev.total} pictures made and kept. Press ▶ Make the rest to carry on.`);
      else if (ev.type === 'failed') note(`⚠ The pictures could not be made: ${ev.message || 'the picture engine did not answer.'} Set one up in 🎨 Pictures (⚙ Set up), or choose another engine above.`, 'error');
    });
    refreshList();
  });

  // mount when the Studio is shown (st-studio.js builds #st-side / #st-main at load)
  mount();
  const tabBtn = $('tab-app-studio'); if (tabBtn) tabBtn.addEventListener('click', () => { mount(); refreshList(); });

  window.StudioStory = {
    pick, open, close, list: async () => { await refreshList(); return S.list; },
    current: () => (S.cur ? { id: S.cur.story.id, title: S.cur.story.title, words: S.cur.story.words, chapters: S.cur.story.chapters.map((c) => c.title), board: S.cur.board ? { frames: S.cur.board.frames.length, made: S.cur.board.frames.filter((f) => f.state === 'done').length, running: !!S.cur.board.running, style: S.cur.board.style } : null } : null),
    plan: (count, style) => planBoard(count, style), make: () => makeBoard(), stop: () => stopBoard(), play: () => play(0), stopPlay,
    read: () => { if (!S.cur) return { ok: false }; S.view = 'read'; drawRoom(); return toggleRead(); }, stopReading: () => { stopReading(); if (S.cur && S.view === 'read') drawRead(); },
    project: (planIt) => toProject(planIt),
  };
})();
