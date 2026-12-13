'use strict';
/**
 * simple-ui.js — the simple user interface: the parts that make AutoInjector easy to start with.
 *
 *   🏠 Home      the first page: what the app does, "What would you like to do?" cards that open the right tab (each
 *                with how that part is doing, in plain words), the setup checklist's needed items, help.
 *                Shown when the app starts (a tick on the page turns that off). Under automation (Playwright /
 *                ease prefs `auto` false) the app starts on 💬 Chat as before, so scripted runs keep their old start.
 *   ⋯ More tools on 💬 Chat: the everyday buttons stay; the rest (Sequence, AI Feed, checks, tests, Extract…) fold away
 *                under one button. Nothing is removed — the same buttons, ids and actions.
 *   ⌨ Terminal   on 💬 Chat: the command terminal and the AIs' messages are hidden until wanted (a badge counts what
 *                is waiting); an AI asking to run a command shows it by itself.
 *   ⋯ More (sub-tabs)  rows with many views (🎨 Pictures, 📺 YouTube, 🧑‍🎨 Characters) keep the everyday views in sight
 *                and put the rest in a ⋯ More menu; the button shows the open view's name when it is one of those.
 *
 * Everything here only moves or shows existing controls; their ids and handlers stay the same. Each part is wrapped
 * on its own, so one failing never stops the others or the rest of the app.
 *
 * window.SimpleUI = { showHome, refreshHome, setMoreTools, setTerminal, wireSubMore, START_KEY, ... } (tests use it)
 */
(function () {
  const doc = document;
  const $ = (id) => doc.getElementById(id);
  const api = window.api || {};
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (_) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };
  const START_KEY = 'ui.startOnHome', MORE_KEY = 'ui.moreTools', TERM_KEY = 'ui.terminal';

  function h(tag, attrs, ...kids) {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'onclick' || k === 'onchange') n[k] = v;
      else if (k === 'hidden') n.hidden = !!v;
      else n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : String(c));
    return n;
  }
  const safe = (label, fn) => { try { return fn(); } catch (e) { try { console.error(`simple-ui: ${label} failed`, e); } catch (_) {} return null; } };

  // ------------------------------------------------------------------ 🏠 Home
  // Each card: which tab it opens, the words, and (optional) the title-bar dot whose tone says how that part is doing.
  const CARDS = [
    { id: 'chat', tab: 'main', icon: '💬', title: 'Ask the AIs', text: 'Type once and get answers from ChatGPT, Claude and Gemini side by side. Pass the best reply on, or let them work together.' },
    { id: 'books', tab: 'akowe', icon: '📖', title: 'Write a book', sub: 'Akọwe', text: 'Plan a whole book with the AIs, then write it chapter by chapter. You approve the plan; nothing overwrites your own text.', dot: 'akowe-tab-dot' },
    { id: 'pictures', tab: 'images', icon: '🎨', title: 'Make pictures', text: 'Describe a picture in your own words and make it — on this PC (Stable Diffusion) or with ChatGPT.', dot: 'sd-tab-dot' },
    { id: 'videos', tab: 'video', icon: '🎬', title: 'Make a video', text: 'Turn a sentence or a picture into a short clip, or join shots into a book trailer.', dot: 'vd-tab-dot' },
    { id: 'youtube', tab: 'youtube', icon: '📺', title: 'Run a YouTube channel', text: 'Plan episodes, write scripts and make the video. Every episode waits for you to check it before anything is uploaded.', dot: 'yt-tab-dot' },
    { id: 'characters', tab: 'avatars', icon: '🧑‍🎨', title: 'Create a character', text: 'A person with a fixed face and look. Change the outfit, pose and place — and use them in books, videos and YouTube.' },
    { id: 'studio', tab: 'studio', icon: '🎛️', title: 'Do a whole project', sub: 'Studio', text: 'Describe an idea once; it goes through the plan, the story, the characters, pictures, video and upload, asking you at each checkpoint.' },
  ];
  // the dot's tone → plain words, per card (a tone not listed falls back to the shared words)
  const TONE_WORDS = {
    shared: { ok: 'Ready', busy: 'Starting…', error: 'Needs attention — open it to see why', warn: 'Needs a look', standby: 'Ready (starts when needed)', off: 'Not set up yet' },
    books: { off: 'Not running — open it to start', ok: 'Ready' },
    pictures: { off: 'Not connected — open it to connect, or use ChatGPT pictures', ok: 'Connected' },
    videos: { off: 'Not set up yet — one-click install inside' },
    youtube: { off: 'Not connected — you can still plan and export', ok: 'Connected' },
  };
  const TONE_CLASS = { ok: 'ok', standby: 'ok', busy: 'busy', warn: 'warn', error: 'error', off: 'off' };

  function toneOf(dotId) { const d = dotId && $(dotId); return (d && d.dataset.tone) || 'off'; }
  function statusFor(card) {
    if (!card.dot) return null;
    const tone = toneOf(card.dot);
    const words = (TONE_WORDS[card.id] && TONE_WORDS[card.id][tone]) || TONE_WORDS.shared[tone] || TONE_WORDS.shared.off;
    return { tone: TONE_CLASS[tone] || 'off', words };
  }

  function openTab(tab) {
    // the title-bar tab button does the real switching (each tab module listens to its own button)
    const b = $(`tab-app-${tab}`);
    if (b) { b.click(); try { b.focus({ preventScroll: true }); } catch (_) {} return true; }
    return false;
  }

  let homeBuilt = false;
  const home = { checklist: null, lastChecked: 0 };
  function buildHome() {
    const panel = $('home-tab');
    if (!panel || homeBuilt) return panel;
    homeBuilt = true;
    const cards = CARDS.filter((c) => !!$(`tab-app-${c.tab}`)).map((c) => h('button', { type: 'button', class: 'home-card', id: `home-card-${c.id}`, 'data-tab': c.tab, onclick: () => openTab(c.tab), 'aria-describedby': `home-card-${c.id}-text` },
      h('span', { class: 'home-card-icon', 'aria-hidden': 'true' }, c.icon),
      h('span', { class: 'home-card-title' }, c.title, c.sub ? h('span', { class: 'home-card-sub' }, ` · ${c.sub}`) : null),
      h('span', { class: 'home-card-text', id: `home-card-${c.id}-text` }, c.text),
      h('span', { class: 'home-status', id: `home-status-${c.id}`, 'data-tone': 'off', hidden: !c.dot && c.id !== 'chat' }, ''),
      h('span', { class: 'home-card-go', 'aria-hidden': 'true' }, 'Open →')));
    const show = h('input', { type: 'checkbox', id: 'home-show-start' });
    show.checked = lsGet(START_KEY, '1') !== '0';
    show.onchange = () => lsSet(START_KEY, show.checked ? '1' : '0');
    panel.append(h('div', { class: 'home-wrap' },
      h('header', { class: 'home-hero' },
        h('h1', { id: 'home-title' }, 'Welcome to AutoInjector'),
        h('p', { class: 'home-lead' }, 'Ask ChatGPT, Claude and Gemini together — then turn the ideas into books, pictures, videos and YouTube episodes. It all runs on this PC, and nothing is published or uploaded without you.'),
        h('div', { class: 'home-actions' },
          h('button', { type: 'button', class: 'primary big', id: 'home-start-chat', onclick: () => openTab('main') }, '💬 Start chatting with the AIs'),
          h('button', { type: 'button', class: 'big', id: 'home-tour', onclick: startHomeTour }, '🧭 Show me around'),
          h('button', { type: 'button', class: 'big', id: 'home-checklist', onclick: () => easeCall('openChecklist') }, '✅ Setup checklist'))),
      h('section', { class: 'home-section', 'aria-labelledby': 'home-do-h' },
        h('h2', { id: 'home-do-h' }, 'What would you like to do?'),
        h('div', { class: 'home-cards', id: 'home-cards' }, cards)),
      h('div', { class: 'home-cols' },
        h('section', { class: 'home-section home-box', id: 'home-setup', 'aria-labelledby': 'home-setup-h' },
          h('h2', { id: 'home-setup-h' }, 'Getting set up'),
          h('p', { class: 'home-dim', id: 'home-setup-sum', role: 'status', 'aria-live': 'polite' }, 'Checking what is ready…'),
          h('ul', { class: 'home-checks', id: 'home-checks' }),
          h('div', { class: 'home-row' },
            h('button', { type: 'button', id: 'home-setup-open', onclick: () => easeCall('openChecklist') }, 'Open the full checklist'),
            h('button', { type: 'button', id: 'home-setup-recheck', onclick: () => refreshChecklist(true) }, '↻ Check again'))),
        h('section', { class: 'home-section home-box', id: 'home-help', 'aria-labelledby': 'home-help-h' },
          h('h2', { id: 'home-help-h' }, 'Need help?'),
          h('ul', { class: 'home-tips' },
            h('li', {}, 'Each tab shows a short tour the first time you open it. ', h('b', {}, '❓ Help'), ' (top right) has the tours, the user guide and “Something’s wrong?”.'),
            h('li', {}, 'Keyboard: ', h('kbd', {}, 'Tab'), ' moves between buttons, ', h('kbd', {}, '←'), ' ', h('kbd', {}, '→'), ' switch tabs when a tab is selected, ', h('kbd', {}, 'Esc'), ' closes a popup.'),
            h('li', {}, 'Settings that most people never need are folded away under ', h('b', {}, '⋯ More'), ' and ', h('b', {}, 'Advanced'), ' — open them any time.')),
          h('div', { class: 'home-row' },
            h('button', { type: 'button', id: 'home-guide', onclick: openGuide }, '📖 User guide'),
            h('button', { type: 'button', id: 'home-problems', onclick: () => easeCall('openProblems') }, "🩺 Something's wrong?")))),
      h('label', { class: 'home-start-pref', for: 'home-show-start' }, show, ' Show this page when AutoInjector starts')));
    paintStatuses();
    // the dots change as parts start and stop: keep the cards' words in step
    if (typeof MutationObserver === 'function') {
      const mo = new MutationObserver(() => paintStatuses());
      for (const c of CARDS) { const d = c.dot && $(c.dot); if (d) mo.observe(d, { attributes: true, attributeFilter: ['data-tone'] }); }
    }
    return panel;
  }

  function paintStatuses() {
    for (const c of CARDS) {
      const s = $(`home-status-${c.id}`); if (!s) continue;
      if (c.id === 'chat') { paintChatStatus(s); continue; }
      const st = statusFor(c); if (!st) continue;
      s.hidden = false; s.dataset.tone = st.tone; s.textContent = st.words;
    }
  }
  // 💬 how many of the three AIs are signed in, from the checklist's pane rows (when known)
  function paintChatStatus(s) {
    const items = (home.checklist && home.checklist.items) || [];
    const panes = items.filter((i) => /^pane-/.test(String(i.id || '')));
    if (!panes.length) { s.hidden = true; return; }
    const ok = panes.filter((i) => i.ok === true).length;
    s.hidden = false;
    s.dataset.tone = ok === panes.length ? 'ok' : ok ? 'warn' : 'off';
    s.textContent = ok === panes.length ? `All ${panes.length} AIs signed in` : ok ? `${ok} of ${panes.length} AIs signed in — sign in to the others in their panes` : 'Sign in to the AIs in their panes first';
  }

  async function refreshChecklist(force) {
    const list = $('home-checks'), sum = $('home-setup-sum');
    if (!list || !sum) return null;
    if (!force && home.checklist && Date.now() - home.lastChecked < 20000) return home.checklist;
    const ease = api.ease;
    if (!ease || typeof ease.checklist !== 'function') { sum.textContent = 'The setup checklist is not available in this build.'; return null; }
    sum.textContent = 'Checking what is ready…';
    let r = null;
    try { r = await ease.checklist(); } catch (_) { r = null; }
    if (!r || !r.ok || !Array.isArray(r.items)) { sum.textContent = 'Could not check right now. Try ↻ Check again, or open the full checklist.'; return null; }
    home.checklist = r; home.lastChecked = Date.now();
    sum.textContent = r.summary || '';
    list.textContent = '';
    const needed = r.items.filter((i) => i.group === 'needed');
    for (const i of needed) {
      const mark = i.ok === true ? '✔' : i.ok === false ? '✖' : '⏳';
      const tone = i.ok === true ? 'ok' : i.ok === false ? 'error' : 'busy';
      list.append(h('li', { 'data-tone': tone }, h('span', { class: 'home-mark', 'aria-hidden': 'true' }, mark), h('span', {}, h('b', {}, i.title || ''), i.text ? ` — ${i.text}` : ''),
        h('span', { class: 'sr-only' }, i.ok === true ? ' (done)' : i.ok === false ? ' (needs fixing)' : ' (checking)')));
    }
    const optional = r.items.filter((i) => i.group !== 'needed');
    if (optional.length) {
      const ready = optional.filter((i) => i.ok === true).length;
      list.append(h('li', { class: 'home-dim', 'data-tone': 'off' }, h('span', { class: 'home-mark', 'aria-hidden': 'true' }, '＋'), h('span', {}, `Optional extras: ${ready} of ${optional.length} set up (Alfred's AI, voice, pictures, video…) — see the full checklist.`)));
    }
    paintStatuses();
    return r;
  }

  function easeCall(fn) {
    const E = window.EaseUI;
    if (E && typeof E[fn] === 'function') { try { E[fn](); return true; } catch (_) {} }
    sayStatus('That part of ❓ Help is still starting — try again in a moment.');
    return false;
  }
  async function openGuide() {
    try { const r = api.ease && await api.ease.guide(); if (!r || !r.ok) sayStatus('The user guide could not be opened.'); } catch (_) { sayStatus('The user guide could not be opened.'); }
  }
  function startHomeTour() {
    const E = window.EaseUI;
    if (E && typeof E.startTour === 'function') { try { if (E.startTour('home', { force: true })) return; } catch (_) {} }
    sayStatus('The tour could not start — ❓ Help → 🧭 Replay tours has every tour.');
  }
  function sayStatus(text) { const s = $('status'); if (s) s.textContent = text; }

  const OTHER_PANELS = ['akowe-tab', 'images-tab', 'video-tab', 'youtube-tab', 'avatars-tab', 'studio-tab'];
  function showHome() {
    const panel = buildHome();
    if (!panel) return false;
    doc.body.dataset.appTab = 'home'; // 🎛️ / 🧑‍🎨 / 📺 hide themselves when this changes
    for (const b of doc.querySelectorAll('#app-tabs .app-tab')) b.setAttribute('aria-selected', String(b.id === 'tab-app-home'));
    for (const id of OTHER_PANELS) { const p = $(id); if (p) p.hidden = true; }
    panel.hidden = false;
    try { if (api.akoweTab) api.akoweTab(false); } catch (_) {}
    try { localStorage.setItem('akoweTab', 'main'); } catch (_) {}
    refreshChecklist(false);
    return true;
  }
  function hideHome() {
    const panel = $('home-tab'); if (panel) panel.hidden = true;
    const b = $('tab-app-home'); if (b) b.setAttribute('aria-selected', 'false');
  }

  function wireHome() {
    const b = $('tab-app-home'), panel = $('home-tab');
    if (!b || !panel) return;
    b.addEventListener('click', showHome);
    // any other tab (a click, Alfred, the phone, the arrow keys) — home steps aside
    for (const t of doc.querySelectorAll('#app-tabs .app-tab')) if (t !== b) t.addEventListener('click', hideHome);
    if (typeof MutationObserver === 'function') new MutationObserver(() => { if (doc.body.dataset.appTab !== 'home' && !panel.hidden) hideHome(); })
      .observe(doc.body, { attributes: true, attributeFilter: ['data-app-tab'] });
    window.homeShowTab = showHome;
  }

  // Start on 🏠 Home (unless the person turned that off). Under automation the app keeps its old 💬 start.
  async function startPage() {
    if (lsGet(START_KEY, '1') === '0') return false;
    let auto = true;
    try { const p = api.ease && typeof api.ease.prefs === 'function' ? await api.ease.prefs() : null; if (p && p.auto === false) auto = false; } catch (_) {}
    if (!auto) return false;
    // something already chose a tab on purpose (a saved session, the phone, Alfred) — leave it
    const cur = doc.body.dataset.appTab || 'main';
    if (cur !== 'main' && cur !== 'akowe') return false;
    return showHome();
  }

  // ------------------------------------------------------------------ ⋯ More tools (💬 Chat)
  function setMoreTools(open) {
    const box = $('up-actions-extra'), b = $('btn-more-tools');
    if (!box || !b) return;
    box.classList.toggle('show-more', !!open);
    b.setAttribute('aria-expanded', String(!!open));
    b.textContent = open ? '▴ Fewer tools' : '⋯ More tools';
    lsSet(MORE_KEY, open ? '1' : '0');
  }
  function wireMoreTools() {
    const b = $('btn-more-tools'); if (!b) return;
    b.addEventListener('click', () => setMoreTools(!$('up-actions-extra').classList.contains('show-more')));
    setMoreTools(lsGet(MORE_KEY, '0') === '1');
  }

  // ------------------------------------------------------------------ ⌨ Terminal show / hide (💬 Chat)
  function setTerminal(show, remember) {
    const zone = $('up-zone-messages'), b = $('btn-toggle-terminal');
    if (!zone || !b) return;
    doc.body.classList.toggle('term-hidden', !show);
    b.setAttribute('aria-pressed', String(!!show));
    b.firstChild.nodeValue = show ? '⌨ Hide terminal ' : '⌨ Terminal ';
    if (remember !== false) lsSet(TERM_KEY, show ? 'shown' : 'hidden');
  }
  function badgeCount(id) { const n = $(id); if (!n || n.hasAttribute('data-zero')) return 0; const v = parseInt(n.textContent, 10); return Number.isFinite(v) ? v : 0; }
  function paintTermBadge() {
    const t = $('term-toggle-badge'); if (!t) return;
    const n = badgeCount('term-pending-badge') + badgeCount('messages-badge');
    t.textContent = String(n);
    if (n > 0) t.removeAttribute('data-zero'); else t.setAttribute('data-zero', '');
  }
  function wireTerminal() {
    const b = $('btn-toggle-terminal'); if (!b) return;
    b.addEventListener('click', () => setTerminal(doc.body.classList.contains('term-hidden')));
    setTerminal(lsGet(TERM_KEY, 'hidden') === 'shown', false);
    if (typeof MutationObserver === 'function') {
      const mo = new MutationObserver(paintTermBadge);
      for (const id of ['term-pending-badge', 'messages-badge']) { const n = $(id); if (n) mo.observe(n, { attributes: true, childList: true, characterData: true, subtree: true }); }
      // an AI asked to run a command: it waits for your OK in the terminal — show it (not remembered)
      const pend = $('term-pending');
      if (pend) new MutationObserver(() => { if (pend.children.length && doc.body.classList.contains('term-hidden')) setTerminal(true, false); }).observe(pend, { childList: true });
    }
    paintTermBadge();
  }

  // ------------------------------------------------------------------ ⋯ More on busy sub-tab rows
  // { row: the tablist, keep: the views always in sight; every other tab (also ones other modules add later) goes in ⋯ More }
  const SUB_ROWS = [
    { key: 'sd', row: '#sd-bar [role="tablist"]', keep: ['sd-sub-generate', 'sd-sub-library', 'sd-sub-setup'] },
    { key: 'yt', row: '#yt-bar [role="tablist"]', keep: ['yt-sub-episodes', 'yt-sub-review', 'yt-sub-calendar', 'yt-sub-channels', 'yt-sub-settings'] },
    { key: 'av', row: '#av-bar [role="tablist"]', keep: ['av-sub-profile', 'av-sub-look', 'av-sub-render', 'av-sub-presets'] },
  ];
  function wireSubMore(def) {
    const row = doc.querySelector(def.row);
    if (!row || row.dataset.moreWired) return null;
    row.dataset.moreWired = '1';
    const wrap = h('span', { class: 'sub-more' });
    const btn = h('button', { type: 'button', class: 'sd-subtab sub-more-btn', id: `${def.key}-sub-more`, 'aria-haspopup': 'true', 'aria-expanded': 'false', title: 'More views' }, '⋯ More');
    const menu = h('div', { class: 'sub-more-menu', id: `${def.key}-sub-more-menu`, role: 'group', 'aria-label': 'More views', hidden: true });
    wrap.append(btn, menu);
    row.append(wrap);
    const close = (focusBtn) => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); if (focusBtn) try { btn.focus(); } catch (_) {} };
    const open = () => {
      menu.hidden = false; btn.setAttribute('aria-expanded', 'true');
      // keep the menu inside the window
      menu.style.left = ''; menu.style.right = '0';
      const first = menu.querySelector('button:not([disabled])'); if (first) try { first.focus(); } catch (_) {}
    };
    btn.addEventListener('click', (e) => { e.stopPropagation(); if (menu.hidden) open(); else close(); });
    menu.addEventListener('click', (e) => { if (e.target.closest('button')) close(false); });
    menu.addEventListener('keydown', (e) => {
      const items = [...menu.querySelectorAll('button')];
      const i = items.indexOf(doc.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = items.length; if (n) items[(i + (e.key === 'ArrowDown' ? 1 : n - 1) + n) % n].focus(); }
    });
    doc.addEventListener('click', (e) => { if (!menu.hidden && !wrap.contains(e.target)) close(false); });
    // the button carries the open view's name when it is one in the menu, so you always see where you are
    const paint = () => {
      const sel = menu.querySelector('[aria-selected="true"]');
      const want = sel ? `${sel.textContent.trim()} ▾` : '⋯ More';
      if (btn.getAttribute('aria-selected') !== (sel ? 'true' : 'false')) btn.setAttribute('aria-selected', sel ? 'true' : 'false');
      if (btn.textContent !== want) btn.textContent = want;
      if (wrap.hidden !== !menu.children.length) wrap.hidden = !menu.children.length;
    };
    const sweep = () => {
      for (const t of [...row.querySelectorAll(':scope > button, :scope > .sd-subtab')]) {
        if (t === btn || def.keep.includes(t.id) || !t.id) continue;
        t.classList.add('sub-more-item');
        menu.append(t);
      }
      // the always-shown ones keep the order they were written in, with ⋯ More last
      row.append(wrap);
      paint();
    };
    sweep();
    if (typeof MutationObserver === 'function') {
      new MutationObserver((list) => { if (list.some((m) => [...m.addedNodes].some((n) => n !== wrap && n.nodeType === 1))) sweep(); }).observe(row, { childList: true });
      new MutationObserver(paint).observe(menu, { subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
    }
    return { row, btn, menu, wrap, open, close, sweep };
  }

  // ------------------------------------------------------------------ 🎨 Advanced picture settings: open by themselves when needed
  function wireAdvancedGroup() {
    const g = $('sd-adv-group'); if (!g) return;
    const sum = $('sd-adv-group-sum');
    const paint = () => {
      const on = [...g.querySelectorAll('.sd-adv-body .sd-on')].filter((n) => n.id !== 'sd-adv-group-sum' && n.textContent.trim()).length;
      const want = on ? `${on} on` : '';
      if (sum && sum.textContent !== want) sum.textContent = want; // only on a real change: writing it is itself a change the observer sees
    };
    // code (Remake, a recipe, a test) opening one of the inner sections opens the group too
    g.addEventListener('toggle', (e) => { if (e.target !== g && e.target.open && !g.open) g.open = true; }, true);
    if (typeof MutationObserver === 'function') new MutationObserver(paint).observe(g, { subtree: true, childList: true, characterData: true });
    paint();
  }

  // ------------------------------------------------------------------ start
  safe('home', wireHome);
  safe('more tools', wireMoreTools);
  safe('terminal', wireTerminal);
  safe('advanced pictures', wireAdvancedGroup);
  for (const d of SUB_ROWS) safe(`sub-tabs ${d.key}`, () => wireSubMore(d));
  // late modules (📺 Autopilot, 🧑‍🎨 Alive …) add tabs after load: sweep again once everything has run
  setTimeout(() => { for (const d of SUB_ROWS) safe(`sub-tabs ${d.key}`, () => wireSubMore(d)); }, 0);
  Promise.resolve().then(() => safe('start page', () => startPage())).catch(() => {});

  window.SimpleUI = { showHome, hideHome, refreshHome: () => { paintStatuses(); return refreshChecklist(true); }, setMoreTools, setTerminal, wireSubMore, openTab, statusFor, CARDS, SUB_ROWS, START_KEY, MORE_KEY, TERM_KEY };
})();
