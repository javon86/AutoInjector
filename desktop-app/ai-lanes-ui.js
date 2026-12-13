/*
 * ai-lanes-ui.js — 🔀 AI lanes in the control panel (ai-lanes.js / ai-lanes-main.js in main).
 *
 *   ⚙ More settings → 🔀 AI lanes  (#lanes-settings): "Official only" (and what it costs), switch by itself, and per AI
 *       the lane order (↑ moves a lane earlier), 🔑 its API lane (on/off, model, the key — typed in, locked in the
 *       system keychain, never shown again), 💻 Alfred's local model as a lane, 🧪 a test per lane, this month's API
 *       use (and a cost estimate from the prices the user types), and 🌅 "Check every page now".
 *   Each AI's 🎯 card: one line "🔀 Lanes: 🌐 web ✓ → 🔑 API (off) → 💻 local (off)" + "⚙ Change".
 *
 * createLanesUI({ win, doc, api }) builds it (the jsdom test does that with stubs); in the page it starts by itself
 * and is window.AiLanesUI. Keys are only ever sent (lanesSet({ key:{who,value} })) — nothing here can read one back.
 */
(function (root) {
  'use strict';
  const SITES = ['chatgpt', 'claude', 'gemini'];
  const LABEL = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', local: "Alfred's local model" };
  const ICON = { web: '🌐', api: '🔑', local: '💻' };
  const NAME = { web: 'web pane', api: 'API', local: 'local model' };

  function createLanesUI(opts) {
    const win = opts.win;
    const doc = opts.doc || win.document;
    const api = opts.api || {};
    const has = (fn) => typeof api[fn] === 'function';
    const $ = (id) => doc.getElementById(id);
    let cfg = null;     // lanes:get
    let stat = null;    // lanes:status
    let msg = '';
    let testMsg = null; // { who, text, tone } — a 🧪 result, shown right under the buttons that were pressed

    function mk(tag, attrs, text) {
      const e = doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (k === 'class') e.className = v; else if (k === 'on') { for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn); } else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : String(v));
      }
      if (text != null) e.textContent = text;
      return e;
    }
    function say(text, tone) { msg = text || ''; const m = $('lanes-msg'); if (m) { m.textContent = msg; if (tone) m.dataset.tone = tone; else delete m.dataset.tone; } }

    /** A 🧪 result for one AI: next to the button pressed, scrolled into view if it isn't. */
    function sayTest(who, text, tone) {
      testMsg = { who, text: text || '', tone: tone || null };
      const m = $(`lanes-test-msg-${who}`);
      if (!m) { say(text, tone); return; }
      m.textContent = testMsg.text;
      if (tone) m.dataset.tone = tone; else delete m.dataset.tone;
      try { m.scrollIntoView({ block: 'nearest' }); } catch (_) {}
    }

    async function refresh() {
      try { if (has('lanesGet')) cfg = await api.lanesGet(); } catch (_) {}
      try { if (has('lanesStatus')) stat = await api.lanesStatus(); } catch (_) {}
      render();
      for (const s of SITES) { const m = doc.getElementById(`pick-menu-${s}`); if (m) renderCard(s, m); }
    }
    async function setPatch(patch, okText) {
      if (!has('lanesSet')) return null;
      let r = null;
      try { r = await api.lanesSet(patch); } catch (_) { r = null; }
      if (!r || !r.ok) { say((r && r.message) || "That couldn't be saved.", 'err'); return r; }
      cfg = r;
      try { if (has('lanesStatus')) stat = await api.lanesStatus(); } catch (_) {}
      render();
      say([okText || 'Saved.'].concat(r.warnings || []).join(' '), (r.warnings || []).length ? 'warn' : 'ok');
      return r;
    }

    function laneState(who, lane) {
      const w = stat && stat.who && stat.who[who];
      const st = w && (w.lanes || []).find((x) => x.lane === lane);
      if (!st) return { text: 'not used', tone: 'off' };
      if (st.ready) return { text: w.active === lane ? 'in use' : 'ready', tone: w.active === lane ? 'on' : 'ok' };
      const why = { LANE_OFF: 'off', NO_KEY: 'no key', NO_LOCAL_MODEL: 'no local model', LOCAL_NOT_ANSWERING: 'not answering', LOCAL_MODEL_MISSING: 'model not downloaded', LOCAL_BAD_ANSWER: 'not answering', OFFICIAL_ONLY: 'not used (Official only)', NEEDS_WEB_FOR_PICTURE: 'web only' }[st.why] || `not working (${st.why})`;
      return { text: why, tone: st.why === 'LANE_OFF' ? 'off' : 'warn' };
    }

    function renderWho(who) {
      const s = cfg.settings;
      const box = mk('div', { class: 'lanes-who', 'data-who': who });
      const head = mk('div', { class: 'lanes-head' });
      head.appendChild(mk('b', {}, LABEL[who]));
      const w = stat && stat.who && stat.who[who];
      head.appendChild(mk('span', { class: 'lanes-now' }, w && w.active ? `  now: ${ICON[w.active]} ${NAME[w.active]}` : '  now: no lane works'));
      box.appendChild(head);
      // the order: chips, ↑ moves a lane one place earlier
      const order = (s.order[who] || []).slice();
      const ol = mk('div', { class: 'lanes-order' });
      order.forEach((lane, i) => {
        if (s.officialOnly && lane === 'web') return;
        const st = laneState(who, lane);
        const chip = mk('span', { class: 'lanes-chip', 'data-lane': lane, 'data-tone': st.tone, title: `${NAME[lane]}: ${st.text}` }, `${ICON[lane]} ${NAME[lane]} · ${st.text}`);
        if (i > 0) {
          const up = mk('button', { type: 'button', class: 'mini lanes-up', title: `Try the ${NAME[lane]} earlier`, 'aria-label': `Move ${NAME[lane]} earlier for ${LABEL[who]}` }, '↑');
          up.onclick = () => { const o = order.slice(); [o[i - 1], o[i]] = [o[i], o[i - 1]]; setPatch({ order: { [who]: o } }, `${LABEL[who]}: lane order saved.`); };
          ol.appendChild(up);
        }
        ol.appendChild(chip);
        if (i < order.length - 1) ol.appendChild(mk('span', { class: 'lanes-arrow' }, '→'));
      });
      box.appendChild(ol);
      // 🔑 the API lane
      const P = cfg.providers[who];
      const apiRow = mk('div', { class: 'lanes-row' });
      const on = mk('input', { type: 'checkbox', id: `lanes-api-on-${who}` });
      on.checked = !!s.api[who].enabled;
      on.onchange = () => setPatch({ api: { [who]: { enabled: on.checked } } }, on.checked ? `${LABEL[who]}'s API lane is on — it is used only when the lanes before it can't answer, and each answer is a small charge on your key.` : `${LABEL[who]}'s API lane is off.`);
      const lab = mk('label', { for: `lanes-api-on-${who}` }); lab.append(on, doc.createTextNode(` 🔑 ${P.name} lane (paid, your own key)`));
      apiRow.appendChild(lab);
      box.appendChild(apiRow);
      const keyRow = mk('div', { class: 'lanes-row' });
      const hasKey = !!cfg.keys[who];
      keyRow.appendChild(mk('span', { class: 'lanes-key-state', 'data-tone': hasKey ? 'ok' : 'off' }, hasKey ? '✓ key saved (locked in your system keychain)' : 'no key'));
      const key = mk('input', { type: 'password', id: `lanes-key-${who}`, placeholder: hasKey ? 'paste a new key to replace it' : `paste your key (${P.keys})`, autocomplete: 'off', spellcheck: 'false' });
      const saveK = mk('button', { type: 'button', class: 'mini', id: `lanes-key-save-${who}` }, 'Save key');
      saveK.onclick = async () => { const v = key.value; key.value = ''; if (!v.trim()) return say('Paste the key first.', 'warn'); await setPatch({ key: { who, value: v } }, `${LABEL[who]}'s key is saved and locked away.`); };
      keyRow.append(key, saveK);
      if (hasKey) { const rm = mk('button', { type: 'button', class: 'mini', id: `lanes-key-rm-${who}` }, 'Remove key'); rm.onclick = () => setPatch({ clearKey: who }, `${LABEL[who]}'s key is removed from this PC.`); keyRow.appendChild(rm); }
      if (cfg.secureStorage === false) keyRow.appendChild(mk('div', { class: 'lanes-hint', 'data-tone': 'warn' }, "This PC has no system keychain AutoInjector can use, so keys can't be saved here."));
      box.appendChild(keyRow);
      const modelRow = mk('div', { class: 'lanes-row' });
      const model = mk('input', { type: 'text', id: `lanes-model-${who}`, value: s.api[who].model, title: `The model to ask (default ${P.defaultModel}). Any model your key may use.`, spellcheck: 'false' });
      model.onchange = () => setPatch({ api: { [who]: { model: model.value.trim() || P.defaultModel } } }, `${LABEL[who]}'s API model saved.`);
      modelRow.append(mk('span', {}, 'Model '), model);
      box.appendChild(modelRow);
      // 💻 the local lane
      const locRow = mk('div', { class: 'lanes-row' });
      const loc = mk('input', { type: 'checkbox', id: `lanes-local-on-${who}` });
      loc.checked = !!s.localFor[who];
      loc.onchange = () => setPatch({ localFor: { [who]: loc.checked } }, loc.checked ? `${LABEL[who]} can fall back to Alfred's local model (free, on this PC, usually weaker).` : `${LABEL[who]}'s local lane is off.`);
      const ll = mk('label', { for: `lanes-local-on-${who}` }); ll.append(loc, doc.createTextNode(" 💻 Alfred's local model as a lane (free, on this PC)"));
      locRow.appendChild(ll);
      box.appendChild(locRow);
      // 🧪 tests
      const tests = mk('div', { class: 'lanes-row lanes-tests' });
      for (const lane of ['web', 'api', 'local']) {
        if (lane === 'web' && s.officialOnly) continue;
        const b = mk('button', { type: 'button', class: 'mini', 'data-test': `${who}:${lane}`, title: lane === 'api' ? 'One small paid call on your key' : '' }, `🧪 ${ICON[lane]} ${lane === 'web' ? 'Check the page' : `Test ${NAME[lane]}`}`);
        b.onclick = async () => {
          if (!has('lanesTest')) return;
          b.disabled = true; sayTest(who, `Testing ${LABEL[who]}'s ${NAME[lane]}…`);
          let r = null; try { r = await api.lanesTest({ who, lane }); } catch (_) { r = null; }
          b.disabled = false;
          sayTest(who, (r && r.message) || (r && r.ok ? 'It works.' : "The test didn't work."), r && r.ok ? 'ok' : 'err');
          refresh();
        };
        tests.appendChild(b);
      }
      box.appendChild(tests);
      // the 🧪 result sits right under its buttons (the bottom message line is often off-screen)
      const tm = mk('div', { class: 'lanes-msg lanes-test-msg', id: `lanes-test-msg-${who}`, 'aria-live': 'polite' }, testMsg && testMsg.who === who ? testMsg.text : '');
      if (testMsg && testMsg.who === who && testMsg.tone) tm.dataset.tone = testMsg.tone;
      box.appendChild(tm);
      // 💳 use this month
      const u = w && w.usage;
      const use = mk('div', { class: 'lanes-row lanes-use' });
      const cost = u && u.cost != null ? ` ≈ $${u.cost.toFixed(2)} at your prices` : '';
      use.appendChild(mk('span', {}, u && u.calls ? `API this month: ${u.calls} answers, ${u.in} tokens in / ${u.out} out${cost}` : 'API this month: nothing yet'));
      const pIn = mk('input', { type: 'number', min: '0', step: '0.01', class: 'lanes-price', id: `lanes-price-in-${who}`, placeholder: '$ / 1M in', value: s.prices[who].in == null ? '' : String(s.prices[who].in), title: "Your plan's price per million input tokens (from the provider's price page) — only for the estimate" });
      const pOut = mk('input', { type: 'number', min: '0', step: '0.01', class: 'lanes-price', id: `lanes-price-out-${who}`, placeholder: '$ / 1M out', value: s.prices[who].out == null ? '' : String(s.prices[who].out), title: 'Price per million output tokens — only for the estimate' });
      const savePrices = () => setPatch({ prices: { [who]: { in: pIn.value === '' ? null : Number(pIn.value), out: pOut.value === '' ? null : Number(pOut.value) } } }, 'Prices saved (only used for the estimate).');
      pIn.onchange = savePrices; pOut.onchange = savePrices;
      use.append(pIn, pOut);
      box.appendChild(use);
      return box;
    }

    function render() {
      const host = $('lanes-settings');
      if (!host) return;
      host.textContent = '';
      if (!cfg || !cfg.ok) { host.appendChild(mk('p', { class: 'lanes-hint' }, 'The AI lanes are not available in this build.')); return; }
      const s = cfg.settings;
      host.appendChild(mk('p', { class: 'lanes-hint' }, 'Each AI can be reached three ways. When its web pane breaks (the site changed, logged out, blocked), the request goes to the next lane by itself and I tell you; it goes back to the pane when the pane works again.'));
      const oo = mk('input', { type: 'checkbox', id: 'lanes-official-only' }); oo.checked = !!s.officialOnly;
      oo.onchange = () => setPatch({ officialOnly: oo.checked }, oo.checked ? '"Official only" is on: no web-page automation — only API keys and the local model are used.' : '"Official only" is off: the web panes are used again.');
      const ool = mk('label', { for: 'lanes-official-only', class: 'lanes-big' }); ool.append(oo, doc.createTextNode(' Official only — never automate the AI websites'));
      host.appendChild(ool);
      host.appendChild(mk('p', { class: 'lanes-hint', id: 'lanes-official-why' }, 'Stays inside the sites\' terms of use. The trade-off: the web panes are free with your normal account; API keys are paid per answer (usually cents, more for long books), and the local model is free but weaker. AIs with no API key or local lane are not usable while this is on. (Messages you send yourself from Compose, the relay and House Rules still go to the panes.)'));
      const au = mk('input', { type: 'checkbox', id: 'lanes-auto-switch' }); au.checked = s.autoSwitch !== false;
      au.onchange = () => setPatch({ autoSwitch: au.checked }, au.checked ? 'Lanes switch by themselves when a pane breaks.' : 'Lanes never switch by themselves (a broken pane just fails, as before).');
      const aul = mk('label', { for: 'lanes-auto-switch' }); aul.append(au, doc.createTextNode(' Switch to the next lane by itself when a pane breaks'));
      host.appendChild(aul);
      for (const who of SITES) host.appendChild(renderWho(who));
      const tail = mk('div', { class: 'lanes-row' });
      const daily = mk('button', { type: 'button', class: 'mini', id: 'lanes-daily-now', title: 'A tiny check-in to every AI pane (its message box, Send and reply reading), then plain words for any page that changed' }, '🌅 Check every page now');
      daily.onclick = async () => {
        if (!has('lanesTest')) return;
        daily.disabled = true; say('Checking every AI page (a tiny check-in each)… this takes a few minutes.');
        let r = null; try { r = await api.lanesTest({ daily: true }); } catch (_) { r = null; }
        daily.disabled = false;
        const reps = (r && r.reports) || [];
        say(r && r.skipped === 'OFFICIAL_ONLY' ? '"Official only" is on, so the pages are not checked.' : reps.length ? reps.map((x) => x.text).join(' ') : r && r.ok ? 'Every page checked: nothing changed.' : "The check couldn't run.", reps.some((x) => x.code !== 'OK') ? 'warn' : 'ok');
        refresh();
      };
      tail.appendChild(daily);
      tail.appendChild(mk('span', { class: 'lanes-hint' }, s.lastDailyAt ? `  last daily check: ${new Date(s.lastDailyAt).toLocaleString()}` : '  (done by itself once a day)'));
      host.appendChild(tail);
      const m = mk('div', { id: 'lanes-msg', class: 'lanes-msg', 'aria-live': 'polite' }, msg);
      host.appendChild(m);
    }

    /** The one line on an AI's 🎯 card. */
    function renderCard(site, menu) {
      if (!menu || !SITES.includes(site)) return;
      let line = menu.querySelector('.pk-lanes');
      if (!line) {
        line = mk('div', { class: 'pk-lanes' });
        const status = menu.querySelector('.pick-status');
        if (status) menu.insertBefore(line, status); else menu.appendChild(line);
      }
      line.textContent = '';
      const s = cfg && cfg.settings;
      const w = stat && stat.who && stat.who[site];
      if (!s) { line.appendChild(mk('span', {}, '🔀 Lanes: web pane only')); }
      else {
        const parts = (s.order[site] || []).filter((l) => !(s.officialOnly && l === 'web')).map((l) => { const st = laneState(site, l); return `${ICON[l]} ${NAME[l]}${w && w.active === l ? ' ✓' : st.tone === 'off' ? ' (off)' : st.tone === 'warn' ? ` (${st.text})` : ''}`; });
        line.appendChild(mk('span', { class: 'pk-lanes-text' }, `🔀 Lanes: ${parts.join(' → ')}${s.officialOnly ? ' · Official only' : ''}`));
      }
      const b = mk('button', { type: 'button', class: 'pk-lanes-open', title: 'Choose the lanes for this AI: its API key, the local model, the order' }, '⚙ Change');
      b.onclick = () => open(site);
      line.appendChild(b);
    }

    /** Scroll the section to the top of the page, below the sticky User Panel (#col-userpanel) when it sticks —
     *  scrollIntoView alone put the "🔀 AI lanes" heading behind it (re-test N2). */
    function bringIntoView(sec, smooth) {
      try {
        const up = doc.getElementById('col-userpanel');
        const sticky = up && win.getComputedStyle && win.getComputedStyle(up).position === 'sticky';
        const h = sticky ? Math.ceil(up.getBoundingClientRect().height || 0) : 0;
        sec.style.scrollMarginTop = `${h + 8}px`;
      } catch (_) {}
      try { sec.scrollIntoView(smooth ? { block: 'start', behavior: 'smooth' } : { block: 'start' }); } catch (_) {}
    }
    /** Open the 🔀 AI lanes section, bring it into view and highlight it for a moment (⚙ Change, 🩺 Studio health). */
    function open(site) {
      const sec = $('lanes-sec');
      if (sec) {
        for (let e = sec; e; e = e.parentElement) if (e.tagName === 'DETAILS') e.open = true; // and any section it sits in
        bringIntoView(sec, true);
        sec.classList.add('lanes-flash');
        try { win.setTimeout(() => sec.classList.remove('lanes-flash'), 4000); } catch (_) {}
      }
      const more = $('butler-more'); if (more && 'open' in more) more.open = true;
      return refresh().then(() => {
        if (sec) bringIntoView(sec, false); // its contents just changed height
        const f = site && doc.getElementById(`lanes-key-${site}`); if (f) try { f.focus(); } catch (_) {}
        return !!sec;
      });
    }
    if (!$('lanes-flash-style') && doc.head) {
      const css = mk('style', { id: 'lanes-flash-style' });
      css.textContent = '#lanes-sec.lanes-flash { outline:3px solid #e0b84a; outline-offset:2px; border-radius:6px; transition:outline-color .3s; }';
      doc.head.appendChild(css);
    }

    if (has('onLanes')) {
      api.onLanes((ev) => {
        if (ev && ev.text && (ev.type === 'switched' || ev.type === 'back' || ev.type === 'warning')) say(`🔀 ${ev.text}`, ev.type === 'back' ? 'ok' : 'warn');
        refresh();
      });
    }
    const sec = $('lanes-sec');
    if (sec) sec.addEventListener('toggle', () => { if (sec.open) refresh(); });
    refresh();
    return { refresh, render, renderCard, open, state: () => ({ cfg, stat, msg }) };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { createLanesUI };
  if (root && root.document && root.api && !root.AiLanesUI) {
    try { root.AiLanesUI = createLanesUI({ win: root, doc: root.document, api: root.api }); } catch (_) {}
  }
})(typeof window !== 'undefined' ? window : null);
