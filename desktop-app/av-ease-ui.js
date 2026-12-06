'use strict';
/*
 * av-ease-ui.js — the 🧑‍🎨 Avatars tab's easy part (av-ease.js in main). Mounts on av-studio.js through
 * window.avStudio.extend({ side, view, figure }) (the shared window.avStudioHooks list; view(el, avatar|null, viewName)):
 *   13 🚀 Quick start      (left, under "A new avatar") ten templates → 🧠 plan from it / ＋ just its presets; 🎲 Surprise me
 *                          (see the random ideas first, 🎲 again, then 🧠 invent it)
 *   14 🪜 the step bar     Idea → Plan → Face → Looks → Use above every view (click a step to go there), and on 📝 Profile
 *                          "What's missing": a completeness meter + ✨ Fill the gaps with AI (empty fields only)
 *   15 💬 plain words      on 🎬 New picture: one box → the parts (outfit / pose / place / expression / camera …) fill
 *                          the form (preview), or 🎬 make it now; 🔁 Again with… on every picture (one thing changed)
 *   16 📥 drag & drop      a picture onto Outfit / Pose / Place (🎬 New picture, 👗 presets) or onto the reference
 *                          pictures (Face, only with the consent tick); keyboard shortcuts on 🎬 New picture; hover tips
 *   17 🎙 Interview        chat with the avatar in character; new facts come back as suggestions (✚ Keep / Ignore)
 * Every text from the user or an AI is shown with textContent (never as HTML).
 */
(function () {
  const S = window.avStudio;
  const doc = document;
  const $ = (id) => doc.getElementById(id);
  if (!S || typeof S.extend !== 'function' || !$('avatars-tab')) return;
  const { h, card, btn, options, call, say, notice } = S;
  const st = S.state;

  const AIS = [['', 'Whoever is free'], ['claude', 'Claude'], ['chatgpt', 'ChatGPT'], ['gemini', 'Gemini'], ['local', '🎩 Alfred\'s local AI']];
  const PARTS = [['outfit', '👗 Outfit'], ['pose', '🧍 Pose'], ['place', '🏞 Place'], ['expression', '🙂 Expression'], ['camera', '📷 Camera'], ['lighting', '💡 Lighting'], ['style', '🎨 Style'], ['aspect', '📐 Shape']];
  const PART_LABEL = Object.fromEntries(PARTS);
  const TIPS = {
    'av-r-outfit': 'What they wear in this picture. Drop a photo of an outfit here and an AI describes it.',
    'av-r-pose': 'How they stand, sit or move. Drop a photo here to copy its pose.',
    'av-r-place': 'Where the picture happens. Drop a photo of a place here and an AI describes it.',
    'av-r-expression': 'Their face in this picture — the face itself never changes.',
    'av-r-camera': 'How close the camera is, and from which angle.',
    'av-r-lighting': 'The light and the time of day.', 'av-r-style': 'How the picture is drawn or photographed.', 'av-r-aspect': 'The shape of the picture.',
  };
  const QUESTIONS = ['What do you want more than anything?', 'What are you afraid of?', 'Tell me about where you grew up.', 'What would you never say out loud?', 'Who do you trust?', 'What does a perfect day look like?'];
  const E = { templates: null, tpl: '', surprise: null, interview: {}, words: {}, progress: null, keysOn: false };

  // ------------------------------------------------------------ 13 · quick start (left side)
  async function side(el) {
    if (!E.templates) { const r = await call('templates'); E.templates = r.ok ? r.templates : []; }
    if (!E.templates.length || $('av-quick')) return;
    const grid = h('div', { class: 'av-tpl-grid', id: 'av-tpl-grid', role: 'group', 'aria-label': 'Templates' });
    for (const t of E.templates) {
      grid.append(btn(`${t.emoji} ${t.label}`, () => { E.tpl = E.tpl === t.id ? '' : t.id; for (const b of grid.children) b.setAttribute('aria-pressed', String(b.dataset.tpl === E.tpl)); paintTpl(); },
        { 'data-tpl': t.id, 'aria-pressed': String(E.tpl === t.id), title: t.idea, class: 'av-tpl' }));
    }
    const box = card('🚀 Quick start', h('p', { style: 'font-size:12px;opacity:.8;margin:0 0 4px;' }, 'Pick a kind of character — your words above are added to it.'), grid,
      h('p', { id: 'av-tpl-idea', style: 'font-size:12px;opacity:.85;margin:4px 0;' }),
      h('div', { class: 'sd-row' }, btn('🧠 Plan from this', () => startTpl(false), { id: 'btn-av-tpl-plan', class: 'primary', title: 'The AIs plan a full profile from the template and your words' }),
        btn('＋ Just the presets', () => startTpl(true), { id: 'btn-av-tpl-empty', title: 'A new avatar with the template\'s outfit, pose and place — you write the rest' })),
      h('div', { style: 'margin-top:8px;' }, btn('🎲 Surprise me', () => surprise(), { id: 'btn-av-surprise', title: 'The AIs invent a character from a random seed of ideas' })),
      h('div', { id: 'av-surprise-box', style: 'margin-top:6px;' }));
    box.id = 'av-quick';
    const first = el.firstChild;
    if (first && first.nextSibling) el.insertBefore(box, first.nextSibling); else el.append(box);
    paintTpl(); paintSurprise();
  }
  function paintTpl() {
    const t = (E.templates || []).find((x) => x.id === E.tpl);
    const p = $('av-tpl-idea'); if (p) p.textContent = t ? `${t.emoji} ${t.idea}` : 'No template picked.';
    for (const id of ['btn-av-tpl-plan', 'btn-av-tpl-empty']) if ($(id)) $(id).disabled = !t;
  }
  function createOpts() {
    const ais = ['chatgpt', 'claude', 'gemini', 'local'].filter((w) => $(`av-ai-${w}`) && $(`av-ai-${w}`).checked);
    return { text: $('av-create-text') ? $('av-create-text').value : '', mode: $('av-plan-mode') ? $('av-plan-mode').value : 'vote', ais: ais.length ? ais : undefined };
  }
  async function started(r, okText) {
    if (!say(r, okText).ok) return;
    if (r.job) st.running[r.job] = { step: 'starting', id: r.id, type: 'plan' };
    if ($('av-create-text')) $('av-create-text').value = '';
    await S.refresh();
    const id = r.id || (r.avatar && r.avatar.id);
    if (id) await S.open(id);
    S.renderStatus();
  }
  async function startTpl(empty) {
    if (!E.tpl) return notice('Pick a template first.', 'error');
    const o = createOpts();
    const r = await call('start', Object.assign({ template: E.tpl, empty: !!empty }, o));
    await started(r, r.message);
  }
  async function surprise(seed) {
    const r = await call('surprise', { preview: true, seed: seed || undefined });
    if (!r.ok) return say(r);
    E.surprise = r; paintSurprise();
  }
  function paintSurprise() {
    const box = $('av-surprise-box'); if (!box) return;
    box.textContent = '';
    const sp = E.surprise; if (!sp) return;
    box.append(h('p', { id: 'av-surprise-ideas', style: 'font-size:12px;margin:4px 0;' }, `🎲 ${sp.text}`),
      h('div', { class: 'sd-row' }, btn('🧠 Invent it', async () => { const r = await call('surprise', Object.assign({ seed: sp.seed, template: E.tpl || undefined }, createOpts())); E.surprise = null; paintSurprise(); await started(r, r.message); }, { id: 'btn-av-surprise-go', class: 'primary' }),
        btn('🎲 Again', () => surprise(), { id: 'btn-av-surprise-again', title: 'Other random ideas' }),
        btn('✕', () => { E.surprise = null; paintSurprise(); }, { 'aria-label': 'Never mind' })));
  }

  // ------------------------------------------------------------ 14 · the step bar + what's missing
  function stepBar() {
    let bar = $('av-steps');
    if (!bar) { bar = h('nav', { id: 'av-steps', 'aria-label': 'Steps' }); const main = $('av-main'); main.insertBefore(bar, main.firstChild); }
    return bar;
  }
  async function loadProgress(a) {
    const r = await call('progress', { id: a.id });
    E.progress = r.ok ? r : null;
    return E.progress;
  }
  function paintSteps(pr) {
    const bar = stepBar();
    bar.textContent = '';
    bar.hidden = !pr;
    if (!pr) return;
    pr.steps.forEach((s, i) => {
      if (i) bar.append(h('span', { class: 'av-step-arrow', 'aria-hidden': 'true' }, '→'));
      bar.append(btn(`${s.done ? '✓ ' : ''}${s.label}`, () => S.subTab(s.view), { class: 'av-step', 'data-step': s.key, 'data-done': String(s.done), 'aria-current': s.current ? 'step' : null, title: s.done ? `${s.label}: done` : s.hint }));
    });
    const next = pr.steps.find((s) => s.current);
    bar.append(h('span', { id: 'av-step-hint', style: 'font-size:12px;opacity:.8;margin-left:6px;' }, next ? `Next: ${next.hint}` : '✓ All steps done.'));
  }
  function missingCard(pr, a) {
    const busy = (a.busy || []).includes('gaps');
    const who = h('select', { id: 'av-gaps-who', 'aria-label': 'Which AI fills the gaps' }, options(AIS));
    const list = h('p', { id: 'av-missing', style: 'font-size:12px;opacity:.85;margin:4px 0;' });
    if (pr.missing.length) list.textContent = `Empty: ${pr.missing.slice(0, 14).map((m) => `${m.face ? '🔒 ' : ''}${m.label}`).join(', ')}${pr.missing.length > 14 ? ` and ${pr.missing.length - 14} more` : ''}.`;
    else list.textContent = 'Every field has something in it.';
    const c = card(`What's missing — ${pr.percent}% filled (${pr.filled} of ${pr.total})`,
      h('div', { class: 'av-meter', role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pr.percent), 'aria-label': 'How complete the profile is' }, h('span', { style: `width:${pr.percent}%;` })),
      h('p', { style: 'font-size:12px;margin:2px 0;' }, pr.groups.map((g) => `${g.label} ${g.filled}/${g.total}`).join(' · ')),
      list,
      pr.face_missing.length ? h('p', { style: 'font-size:12px;margin:2px 0;color:#ffcf8a;' }, '🔒 marks a face or body fact — the pictures keep the same face better when these are written.') : null,
      pr.missing.length ? h('div', { class: 'sd-row' }, who, btn(busy ? '⏳ Filling…' : '✨ Fill the gaps with AI', () => fillGaps(who.value), { id: 'btn-av-fill-gaps', class: 'primary sd-fixed', disabled: busy, title: 'An AI writes only the EMPTY fields — nothing you or another AI wrote is changed' })) : null);
    c.id = 'av-missing-card';
    return c;
  }
  async function fillGaps(who) {
    const r = await call('fillGaps', { id: st.current.id, who: who || undefined });
    if (!say(r, r.message).ok) return;
    if (r.job) { st.running[r.job] = { step: 'writing', id: st.current.id, type: 'gaps' }; S.renderStatus(); if ($('btn-av-fill-gaps')) { $('btn-av-fill-gaps').disabled = true; $('btn-av-fill-gaps').textContent = '⏳ Filling…'; } }
  }

  // ------------------------------------------------------------ 15 · plain words + again with…
  function wordsCard(a) {
    const text = h('textarea', { id: 'av-words-text', rows: '2', placeholder: `e.g. ${a.name} in a red raincoat on a rainy pier, laughing, close-up`, 'aria-label': 'Say it in plain words', title: 'Press / to come here; Ctrl+Shift+Enter makes it at once', oninput: (e) => { E.words[a.id] = e.target.value; } });
    text.value = E.words[a.id] || ''; // kept while the view is redrawn (a job ending, a refresh)
    const out = h('div', { id: 'av-words-out', style: 'font-size:12px;margin-top:4px;' });
    const c = card('💬 Say it in plain words', text,
      h('div', { class: 'sd-row' }, btn('🔎 Split it up', () => words(false), { id: 'btn-av-words', title: 'The parts fill the form below — check them, then 🎬 Make the picture' }),
        btn('🎬 Make it now', () => words(true), { id: 'btn-av-words-render', class: 'primary' })),
      out,
      h('p', { class: 'av-keys', id: 'av-keys', style: 'font-size:11.5px;opacity:.75;margin:6px 0 0;' }, 'Keys: ', h('kbd', {}, 'Ctrl+Enter'), ' make the picture · ', h('kbd', {}, 'Ctrl+Shift+Enter'), ' make it from your words · ', h('kbd', {}, '/'), ' write here · ', h('kbd', {}, 'G'), ' the gallery. Drop a photo on Outfit, Pose or Place.'));
    c.id = 'av-words-card';
    return c;
  }
  function setPart(k, v) {
    if (['outfit', 'pose', 'place'].includes(k)) {
      const sel = $(`av-r-${k}`), txt = $(`av-r-${k}-text`);
      if (sel && [...sel.options].some((o) => o.value === v)) { sel.value = v; if (txt) txt.value = ''; } else if (txt) { txt.value = v; if (sel) sel.value = ''; }
      return;
    }
    const sel = $(`av-r-${k}`); if (!sel) return;
    if (![...sel.options].some((o) => o.value === v)) sel.append(h('option', { value: v }, v));
    sel.value = v;
  }
  async function words(now) {
    const text = $('av-words-text').value.trim();
    if (!text) return notice('Write what the picture should show first.', 'error');
    const out = $('av-words-out'); out.textContent = '⏳ Splitting it up…';
    const r = await call('words', { id: st.current.id, text, render: !!now });
    out.textContent = '';
    if (!r.ok) { say(r); return; }
    const shown = r.shown || r.settings || {};
    for (const [k, v] of Object.entries(r.settings || {})) setPart(k, v);
    out.append(h('ul', { id: 'av-words-parts', style: 'margin:2px 0;padding-left:18px;' }, Object.entries(shown).map(([k, v]) => h('li', { 'data-part': k }, `${PART_LABEL[k] || k}: `, String(v)))),
      h('span', { style: 'opacity:.7;' }, `Split by ${r.by === 'rules' ? 'simple rules (no AI was free)' : r.by_label || r.by}.`));
    if (now && r.job) { st.running[r.job] = { step: 'rendering', id: st.current.id, type: 'render' }; S.renderStatus(); notice('Making the picture — it shows up here and in the gallery.', 'ok'); }
    else if (!now) notice('The parts are in the form below — change anything, then 🎬 Make the picture.', 'ok');
  }
  function figure(fig, r) {
    const row = fig.querySelector('figcaption .sd-row');
    if (!row || !st.current) return;
    const box = h('div', { class: 'av-again-box', hidden: true, style: 'margin-top:4px;' });
    row.append(btn('🔁 Again with…', () => { box.hidden = !box.hidden; if (!box.hidden && !box.childNodes.length) againForm(box, r); if (!box.hidden) { const i = box.querySelector('input'); if (i) i.focus(); } }, { class: 'av-again', title: 'The same picture settings with one thing changed' }));
    fig.querySelector('figcaption').append(box);
  }
  function againForm(box, r) {
    const which = h('select', { 'aria-label': 'What to change', class: 'av-again-which' }, h('option', { value: '' }, 'say what changes'), options(PARTS));
    const val = h('input', { type: 'text', class: 'av-again-text', placeholder: 'e.g. at night · in a green coat · smiling', 'aria-label': 'The change' });
    const go = async () => {
      const v = val.value.trim();
      if (!v) return notice('Say what to change.', 'error');
      const req = { id: st.current.id, render_id: r.id };
      if (which.value) req.change = { [which.value]: v }; else req.text = v;
      const x = await call('again', req);
      if (!say(x, 'Making it again with the change — it shows up in the gallery.').ok) return;
      if (x.job) { st.running[x.job] = { step: 'rendering', id: st.current.id, type: 'render' }; S.renderStatus(); }
      box.hidden = true;
    };
    val.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } if (e.key === 'Escape') box.hidden = true; });
    const was = [r.outfit, r.pose, r.place, r.expression, r.camera].filter(Boolean).join(' · ');
    box.append(was ? h('span', { style: 'display:block;opacity:.7;' }, `Was: ${was}`) : null, which, val, btn('🔁 Make it', go, { class: 'av-again-go primary' }));
  }

  // ------------------------------------------------------------ 16 · drag & drop + shortcuts
  function dropZone(el, target, opts) {
    if (!el || el.dataset.avDrop) return;
    el.dataset.avDrop = target;
    el.classList.add('av-drop');
    if (!el.title) el.title = target === 'face' ? 'Drop a face picture here (tick the consent box first)' : `Drop a picture here: ${target === 'pose' ? 'its pose is copied' : `an AI describes the ${target}`}`;
    const over = (on) => el.classList.toggle('av-drop-over', on);
    el.addEventListener('dragover', (e) => { e.preventDefault(); over(true); });
    el.addEventListener('dragenter', (e) => { e.preventDefault(); over(true); });
    el.addEventListener('dragleave', () => over(false));
    el.addEventListener('drop', (e) => {
      e.preventDefault(); over(false);
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      dropFile(f, target, opts || {});
    });
  }
  function readData(f) {
    return new Promise((resolve) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result || '')); fr.onerror = () => resolve(''); fr.readAsDataURL(f); });
  }
  async function dropFile(f, target, opts) {
    if (!f) return notice('Drop a picture file (PNG, JPG or WebP).', 'error');
    if (f.type && !/^image\/(png|jpe?g|webp)$/i.test(f.type)) return notice('Drop a PNG, JPG or WebP picture.', 'error');
    if (f.size > 15 * 1024 * 1024) return notice('That picture is too big (15 MB at most).', 'error');
    const req = { id: st.current.id, target };
    if (target === 'face') {
      req.consent = !!($('av-own-consent') && $('av-own-consent').checked);
      if (!req.consent) return notice('Tick "This is me, or I have permission" first — a real person\'s face is only used with their say-so.', 'error');
      req.view = $('av-own-view') ? $('av-own-view').value : 'front';
    }
    if (opts.name) req.name = opts.name();
    if (opts.text) req.text = opts.text();
    notice(target === 'outfit' || target === 'place' ? (req.text ? 'Saving…' : `An AI is looking at the ${target}…`) : 'Saving…', 'ok');
    req.data = await readData(f);
    const r = await call('drop', req);
    if (!say(r, r.message).ok) return;
    st.current = r.avatar || st.current;
    if (r.preset && target !== 'face' && st.view === 'render') { S.renderView(); setPart(target, r.preset.id); return; }
    S.renderView();
  }
  function onKey(e) {
    if ($('avatars-tab').hidden || !st.current) return;
    const typing = e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    const mod = e.ctrlKey || e.metaKey;
    if (st.view === 'render' && mod && e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) { if ($('av-words-text') && $('av-words-text').value.trim()) words(true); else notice('Write your words first (press / to go there).', 'error'); }
      else if ($('btn-av-render') && !$('btn-av-render').disabled) $('btn-av-render').click();
      return;
    }
    if (typing || mod || e.altKey) return;
    if (st.view === 'render' && e.key === '/') { e.preventDefault(); if ($('av-words-text')) $('av-words-text').focus(); }
    else if (st.view === 'render' && (e.key === 'g' || e.key === 'G')) { e.preventDefault(); S.subTab('look'); }
  }

  // ------------------------------------------------------------ 17 · interview
  function interviewView(el, a) {
    const I = E.interview[a.id] || (E.interview[a.id] = { turns: [], who: '' });
    const who = h('select', { id: 'av-iv-who', 'aria-label': 'Which AI plays them', onchange: (e) => { I.who = e.target.value; } }, options(AIS, I.who));
    const chat = h('div', { class: 'av-chat', id: 'av-iv-chat', 'aria-live': 'polite' });
    const q = h('textarea', { id: 'av-iv-q', rows: '2', placeholder: `Ask ${a.name} anything…`, 'aria-label': 'Your question', oninput: (e) => { I.draft = e.target.value; } });
    q.value = I.draft || '';
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(a, q.value); } });
    el.append(card(`🎙 Interview ${a.name}`,
      h('p', { style: 'font-size:12px;opacity:.8;margin:0 0 6px;' }, `${a.name} answers in character, from the profile and the voice card. When an answer reveals something new, it shows up as a suggestion — nothing is written unless you press ✚ Keep, and your own words are never changed.`),
      h('div', { class: 'sd-row' }, h('label', { class: 'sd-l', for: 'av-iv-who' }, 'Who plays them'), who,
        I.turns.length ? btn('🧹 Start over', () => { I.turns = []; S.renderView(); }, { id: 'btn-av-iv-clear', class: 'sd-fixed' }) : null),
      chat,
      h('div', { class: 'sd-row', style: 'flex-wrap:wrap;gap:4px;margin:6px 0;' }, QUESTIONS.map((x) => btn(x, () => ask(a, x), { class: 'av-iv-chip', style: 'font-size:11.5px;' }))),
      q, h('div', { class: 'sd-row' }, btn(I.waiting ? '⏳ Thinking…' : '🎙 Ask', () => ask(a, q.value), { id: 'btn-av-iv-ask', class: 'primary', disabled: !!I.waiting }))));
    paintChat(a, I);
  }
  function paintChat(a, I) {
    const chat = $('av-iv-chat'); if (!chat) return;
    chat.textContent = '';
    if (!I.turns.length) chat.append(h('p', { style: 'opacity:.7;margin:0;' }, 'No questions yet.'));
    I.turns.forEach((t, ti) => {
      chat.append(h('div', { class: 'av-q' }, t.q));
      if (t.a == null) { chat.append(h('div', { class: 'av-a', style: 'opacity:.7;' }, `${a.name} is thinking…`)); return; }
      chat.append(h('div', { class: 'av-a', 'data-who': t.who || '' }, t.a));
      if (t.suggestions && t.suggestions.length) {
        const ul = h('ul', { class: 'av-sugg', style: 'list-style:none;padding:0;margin:0 0 4px;' });
        t.suggestions.forEach((s, si) => {
          const verb = { fill: 'new', add: 'add to', replace: 'instead of the AI\'s words in', yours: 'you wrote' }[s.action] || '';
          const done = s.state === 'kept' ? '✓ kept' : s.state === 'ignored' ? 'ignored' : null;
          ul.append(h('li', { 'data-path': s.path, 'data-action': s.action },
            h('span', {}, `💡 ${s.label} (${verb}): `, s.value),
            done ? h('em', {}, done) : s.action === 'yours' ? h('em', { title: 'Your own words are never changed by an AI — copy it in on 📝 Profile if you want it' }, '✍ yours — not changed')
              : [btn('✚ Keep', () => keep(a, ti, si), { class: 'av-iv-keep' }), btn('Ignore', () => { s.state = 'ignored'; paintChat(a, I); }, { class: 'av-iv-ignore' })]));
        });
        chat.append(ul);
      }
    });
    chat.scrollTop = chat.scrollHeight;
  }
  async function ask(a, text) {
    const I = E.interview[a.id];
    const q = String(text || '').trim();
    if (!q || I.waiting) return;
    I.waiting = true;
    const turn = { q, a: null };
    const history = I.turns.filter((t) => t.a).map((t) => ({ q: t.q, a: t.a }));
    I.turns.push(turn);
    I.draft = ''; if ($('av-iv-q')) $('av-iv-q').value = '';
    if ($('btn-av-iv-ask')) { $('btn-av-iv-ask').disabled = true; $('btn-av-iv-ask').textContent = '⏳ Thinking…'; }
    paintChat(a, I);
    const r = await call('interview', { id: a.id, question: q, history, who: I.who || undefined });
    I.waiting = false;
    if (!r.ok) { I.turns.pop(); say(r); }
    else Object.assign(turn, { a: r.answer, who: r.who, suggestions: r.suggestions || [] });
    if (st.view === 'interview' && st.current && st.current.id === a.id) S.renderView();
  }
  async function keep(a, ti, si) {
    const I = E.interview[a.id];
    const s = I.turns[ti].suggestions[si];
    const r = await call('interviewKeep', { id: a.id, path: s.path, value: s.value, from: s.from });
    if (!say(r, r.message).ok) return;
    s.state = 'kept';
    st.current = r.avatar || st.current;
    paintChat(a, I);
  }

  // ------------------------------------------------------------ the views
  async function view(el, a, name) { // the shared hook order: (el, avatar | null, viewName)
    if (!a) { paintSteps(null); return; }
    if (name === 'interview') interviewView(el, a);
    if (name === 'render') {
      const first = el.firstChild;
      el.insertBefore(wordsCard(a), first);
      for (const [k, t] of [['outfit', 'outfit'], ['pose', 'pose'], ['place', 'place']]) { const sel = $(`av-r-${k}`); if (sel) dropZone(sel.parentElement, t); }
      for (const [id, tip] of Object.entries(TIPS)) { const x = $(id); if (x && !x.title) x.title = tip; }
    }
    if (name === 'look') { const refs = $('av-refs'); if (refs) dropZone(refs.closest('.sd-card'), 'face'); }
    if (name === 'presets') {
      for (const [kind, t] of [['wardrobe', 'outfit'], ['poses', 'pose'], ['places', 'place']]) {
        const ul = $(`av-presets-${kind}`);
        if (ul) dropZone(ul.closest('.sd-card'), t, { name: () => ($(`av-preset-${kind}-name`) ? $(`av-preset-${kind}-name`).value.trim() : ''), text: () => ($(`av-preset-${kind}-text`) ? $(`av-preset-${kind}-text`).value.trim() : '') });
      }
    }
    const pr = await loadProgress(a);
    if (!st.current || st.current.id !== a.id) return;
    paintSteps(pr);
    if (name === 'profile' && pr && st.view === 'profile' && !$('av-missing-card')) {
      const first = el.firstChild;
      const c = missingCard(pr, a);
      if (first && first.nextSibling) el.insertBefore(c, first.nextSibling); else el.append(c);
    }
  }

  if (!E.keysOn) { doc.addEventListener('keydown', onKey); E.keysOn = true; }
  S.extend({ side, view, figure });
  window.avEase = { state: E, words, dropFile, ask };
})();
