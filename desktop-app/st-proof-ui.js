// st-proof-ui.js — 🩺 Studio health and 🧪 Prove it on my PC, in the window. Vanilla JS, no libraries.
// Talks to main only through window.api.stProof (st-proof-main.js). Lives in ❓ Help (two menu items, through
// window.EASE_MENU_EXTRA, which ease-ui.js adds to its menu) and can be mounted anywhere else — the 🎛️ Studio tab calls
//
//   window.StudioProof.mountHealth(el)  → draws the health list into el (↻ Check again; each row's one thing to do)
//   window.StudioProof.mountProof(el)   → draws the run kit into el (steps, ⬆ upload tick, ▶ Start / ⏹ Stop, 📤 Save report)
//   window.StudioProof.openHealth() / openProof()   → the same in a pop-up (role="dialog", so main hides the AI panes)
//
//   createStudioProofUI(api, doc?) → { mountHealth, mountProof, openHealth, openProof, close, runTodo, state }
//   (it starts by itself once window.api is there; the unit test calls it with a stub api)
(function () {
  'use strict';

  const CSS = `
  .stp-overlay { position:fixed; inset:0; z-index:10000; background:rgba(0,0,0,.6); display:flex; align-items:center; justify-content:center; padding:16px; }
  .stp-box { width:min(980px, 100%); max-height:calc(100vh - 32px); display:flex; flex-direction:column; background:#151515; border:1px solid #333; border-radius:10px; box-shadow:0 12px 40px rgba(0,0,0,.6); color:#eee; }
  .stp-head { display:flex; align-items:center; gap:10px; padding:10px 14px; border-bottom:1px solid #2a2a2a; }
  .stp-head h2 { margin:0; font-size:15.5px; flex:1 1 auto; }
  .stp-x { background:none; border:0; color:#ccc; font-size:16px; cursor:pointer; padding:2px 6px; }
  .stp-pane { overflow:auto; padding:8px 14px 12px; flex:1 1 auto; min-height:0; color:#eee; font-size:12.5px; }
  .stp-bar { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin:4px 0 8px; }
  .stp-bar .sp { flex:1 1 auto; }
  .stp-sum { font-size:13px; }
  .stp-group { margin:8px 0 2px; font-size:11.5px; letter-spacing:.04em; text-transform:uppercase; color:#9fb0a4; }
  .stp-row { display:flex; align-items:center; gap:10px; padding:4px 8px; border:1px solid #242424; border-radius:7px; margin:3px 0; background:#181818; }
  .stp-row[data-status="ok"] { border-color:#24402c; }
  .stp-row[data-status="warn"] { border-color:#4a4022; }
  .stp-row[data-status="bad"] { border-color:#5a2a2a; background:#1d1515; }
  .stp-ic { flex:0 0 22px; font-size:15px; text-align:center; }
  .stp-txt { flex:1 1 auto; min-width:0; line-height:1.35; }
  .stp-msg { color:#f3dfa6; }
  .stp-pane button { flex:0 0 auto; font-size:12px; padding:4px 10px; border-radius:6px; border:1px solid #3a3a3a; background:#202020; color:#eee; cursor:pointer; white-space:nowrap; }
  .stp-pane button.primary { background:#1f3a28; border-color:#3f6b4c; }
  .stp-pane button:disabled { opacity:.5; cursor:default; }
  .stp-steps label { display:flex; align-items:center; gap:6px; margin:2px 0; cursor:pointer; }
  .stp-upload { margin:6px 0; padding:6px 8px; border:1px dashed #5a4a2a; border-radius:7px; }
  .stp-step { display:flex; gap:8px; align-items:baseline; padding:3px 6px; border-bottom:1px solid #222; }
  .stp-step .t { flex:1 1 auto; }
  .stp-step .c { font-family:ui-monospace,Consolas,monospace; font-size:11.5px; color:#bbb; }
  .stp-report { white-space:pre-wrap; font-family:ui-monospace,Consolas,monospace; font-size:11px; background:#101010; border:1px solid #2a2a2a; border-radius:6px; padding:8px; max-height:240px; overflow:auto; }
  .stp-note { color:#aab; font-size:12px; margin:4px 0; }
  `;
  const STATE_ICON = { done: '✅', failed: '❌', skipped: '⏭', running: '⏳', waiting: '·' };

  function createStudioProofUI(api, docArg) {
    const doc = docArg || document;
    const win = doc.defaultView || window;
    const sp = api && api.stProof;
    const state = { overlay: null, timers: new Set(), lastHealth: null, lastReport: null };
    const $ = (id) => doc.getElementById(id);
    function h(tag, attrs, ...kids) {
      const e = doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (v == null || v === false) continue;
        if (k === 'onclick' || k === 'onchange') e.addEventListener(k.slice(2), v);
        else if (k === 'class') e.className = v;
        else e.setAttribute(k, v === true ? '' : String(v));
      }
      for (const c of kids.flat()) if (c != null && c !== false) e.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
      return e;
    }
    const sync = () => { try { if (api && typeof api.syncPanes === 'function') { const p = api.syncPanes(); if (p && p.catch) p.catch(() => {}); } } catch (_) {} };
    const uiLog = (action, detail) => { try { if (api && api.uiLog) { const p = api.uiLog(`stproof-${action}`, detail || {}); if (p && p.catch) p.catch(() => {}); } } catch (_) {} };
    if (!$('stp-style')) { const st = h('style', { id: 'stp-style' }); st.textContent = CSS; (doc.head || doc.body).appendChild(st); }

    // ---------------------------------------------------------------- the one thing to do (the ✅ checklist's fixes)
    function showTab(t) { const b = $(`tab-app-${t}`); if (b) { b.click(); return true; } return false; }
    // a section inside the tab (🔀 'lanes': AiLanesUI opens, scrolls to and highlights it)
    function openSection(sec) { if (sec === 'lanes' && win.AiLanesUI && typeof win.AiLanesUI.open === 'function') { try { const p = win.AiLanesUI.open(); if (p && p.catch) p.catch(() => {}); } catch (_) {} } }
    async function runTodo(todo) {
      if (!todo || !todo.action) return { ok: false };
      uiLog('todo', { action: todo.action });
      if (todo.action === 'tab') { close(); const ok = showTab(todo.args && todo.args.tab); openSection(todo.args && todo.args.section); return { ok, closed: true }; }
      const E = win.EaseUI;
      if (E && typeof E.runFix === 'function') { const r = await E.runFix(todo); if (r && r.closed) close(); return r || { ok: false }; }
      if (api && api.ease && typeof api.ease.fix === 'function') return (await api.ease.fix(todo.action, todo.args || {})) || { ok: false };
      return { ok: false, message: 'That is not available here.' };
    }

    // ---------------------------------------------------------------- 🩺 health
    function mountHealth(el) {
      if (!el) return null;
      el.textContent = '';
      el.classList.add('stp-pane');
      el.setAttribute('data-stp', 'health');
      const sum = h('span', { class: 'stp-sum', role: 'status', 'aria-live': 'polite' }, 'Checking every part…');
      const again = h('button', { type: 'button', 'data-testid': 'stp-health-again', onclick: () => load(true) }, '↻ Check again');
      const list = h('div', { class: 'stp-list' });
      el.appendChild(h('div', { class: 'stp-bar' }, sum, h('span', { class: 'sp' }), again));
      el.appendChild(h('p', { class: 'stp-note' }, 'One list for the whole studio: each part answers from its own check. ✅ ready · ⚠️ look at it (optional parts too) · ❌ needs fixing — with the one thing to do.'));
      el.appendChild(list);
      function rowFor(r) {
        const msg = h('div', { class: 'stp-msg', hidden: true });
        const btn = r.todo ? h('button', { type: 'button', class: r.status === 'bad' ? 'primary' : '', 'data-todo': r.todo.action, onclick: async () => {
          btn.disabled = true;
          let res; try { res = await runTodo(r.todo); } catch (_) { res = { ok: false }; }
          btn.disabled = false;
          if (res && res.message) { msg.textContent = res.message; msg.hidden = false; }
        } }, r.todo.label) : null;
        return h('div', { class: 'stp-row', 'data-id': r.id, 'data-status': r.status },
          h('span', { class: 'stp-ic', 'aria-label': r.status === 'ok' ? 'ready' : r.status === 'bad' ? 'needs fixing' : 'look at it' }, r.icon || ''),
          h('div', { class: 'stp-txt' }, h('b', null, r.title || ''), h('br'), h('span', null, r.text || ''), msg), btn);
      }
      function draw(res) {
        list.textContent = '';
        if (!res || !res.ok || !Array.isArray(res.rows)) { sum.textContent = (res && res.message) || 'The health check did not answer. Press ↻ Check again.'; return; }
        state.lastHealth = res;
        sum.textContent = res.summary || '';
        for (const p of res.parts || []) {
          const rows = res.rows.filter((r) => r.part === p.id);
          if (!rows.length) continue;
          list.appendChild(h('div', { class: 'stp-group' }, p.label));
          for (const r of rows) list.appendChild(rowFor(r));
        }
      }
      async function load(fresh) {
        if (!sp) { draw({ ok: false, message: 'The health check is not in this build.' }); return null; }
        again.disabled = true; sum.textContent = 'Checking every part…';
        let res; try { res = await sp.health({ fresh: fresh !== false }); } catch (_) { res = { ok: false }; }
        again.disabled = false;
        draw(res);
        return res;
      }
      const ready = load(true);
      return { el, reload: load, ready };
    }

    // ---------------------------------------------------------------- 🧪 the run kit
    function mountProof(el) {
      if (!el) return null;
      el.textContent = '';
      el.classList.add('stp-pane');
      el.setAttribute('data-stp', 'proof');
      const steps = [
        ['health', '🩺 Check every part'], ['story', '📖 A 1-chapter story (Akọwe and the AIs write it)'], ['avatar', '🧑‍🎨 An avatar (a ginger cat)'],
        ['pictures', '🎨 3 pictures of it'], ['clip', '🎬 A 10-second clip'], ['episode', '📺 A YouTube episode — made and saved, not uploaded'],
      ];
      const boxes = steps.map(([id, label]) => { const b = h('input', { type: 'checkbox', 'data-step': id }); b.checked = true; return [id, b, label]; });
      const up = h('input', { type: 'checkbox', id: 'stp-upload', 'data-testid': 'stp-upload' }); up.checked = false;
      const startBtn = h('button', { type: 'button', class: 'primary', 'data-testid': 'stp-start', onclick: () => start() }, '▶ Start the proof run');
      const stopBtn = h('button', { type: 'button', 'data-testid': 'stp-stop', disabled: true, onclick: () => stop() }, '⏹ Stop');
      const saveBtn = h('button', { type: 'button', 'data-testid': 'stp-save', disabled: true, onclick: () => save() }, '📤 Save report');
      const showBtn = h('button', { type: 'button', 'data-testid': 'stp-show', hidden: true, onclick: () => { try { sp.report({ show: true }); } catch (_) {} } }, '📂 Show it');
      const status = h('div', { class: 'stp-sum', role: 'status', 'aria-live': 'polite' });
      const stepList = h('div', { class: 'stp-steplist' });
      const rep = h('div', { class: 'stp-report', hidden: true, 'data-testid': 'stp-report' });
      el.appendChild(h('p', { class: 'stp-note' }, 'A tiny real project, start to finish, on this PC — each step timed and checked. It uses your AIs, Stable Diffusion and the video engine for real, so it can take 30–90 minutes. Nothing is posted anywhere unless you tick ⬆ below.'));
      el.appendChild(h('div', { class: 'stp-steps' }, boxes.map(([id, b, label]) => h('label', null, b, label))));
      el.appendChild(h('label', { class: 'stp-upload' }, up, '⬆ Also upload the episode to my connected YouTube channel (as private). Leave unticked to only save it.'));
      el.appendChild(h('div', { class: 'stp-bar' }, startBtn, stopBtn, h('span', { class: 'sp' }), saveBtn, showBtn));
      el.appendChild(status);
      el.appendChild(stepList);
      el.appendChild(h('p', { class: 'stp-note' }, 'The report has codes, counts and seconds only — no story text, prompts, keys or file paths — so you can send it back for analysis.'));
      el.appendChild(rep);
      let timer = null;
      function drawRun(r) {
        stepList.textContent = '';
        const run = r && r.run;
        const running = !!(r && r.running);
        startBtn.disabled = running; stopBtn.disabled = !running;
        for (const [, b] of boxes) b.disabled = running;
        up.disabled = running;
        if (!run) { status.textContent = 'Not run yet.'; return; }
        status.textContent = running ? `Running… ${run.seconds} s so far.` : run.state === 'done' ? `✅ Done in ${run.seconds} s.` : run.state === 'stopped' ? `⏹ Stopped after ${run.seconds} s.` : `Finished with problems after ${run.seconds} s — the codes below say where.`;
        for (const s of run.steps || []) {
          stepList.appendChild(h('div', { class: 'stp-step', 'data-step': s.id, 'data-state': s.state },
            h('span', null, STATE_ICON[s.state] || '·'), h('span', { class: 't' }, s.title || s.id),
            h('span', { class: 'c' }, `${s.seconds != null ? `${s.seconds} s ` : ''}${s.code || ''}`)));
        }
        if (r.text && !running) { rep.textContent = r.text; rep.hidden = false; saveBtn.disabled = false; state.lastReport = r; }
      }
      async function refresh() {
        if (!sp) return null;
        let r; try { r = await sp.report({}); } catch (_) { r = null; }
        drawRun(r);
        if (r && r.running) schedule(); else stopTimer();
        return r;
      }
      function stopTimer() { if (timer) { clearTimeout(timer); state.timers.delete(timer); timer = null; } }
      function schedule() { stopTimer(); timer = setTimeout(() => { state.timers.delete(timer); timer = null; if (el.isConnected) refresh(); }, 2000); state.timers.add(timer); }
      async function start() {
        if (!sp) return null;
        const chosen = boxes.filter(([, b]) => b.checked).map(([id]) => id);
        startBtn.disabled = true;
        let r; try { r = await sp.run({ steps: chosen, upload: up.checked === true }); } catch (_) { r = { ok: false }; }
        uiLog('start', { steps: chosen.length, upload: up.checked === true });
        if (!r || !r.ok) { startBtn.disabled = false; status.textContent = (r && r.message) || 'It did not start.'; return r; }
        rep.hidden = true; saveBtn.disabled = true; showBtn.hidden = true;
        await refresh();
        return r;
      }
      async function stop() { stopBtn.disabled = true; try { await sp.stop(); } catch (_) {} return refresh(); }
      async function save() {
        saveBtn.disabled = true;
        let r; try { r = await sp.report({ save: true }); } catch (_) { r = { ok: false }; }
        saveBtn.disabled = false;
        status.textContent = (r && r.message) || (r && r.ok ? 'Saved.' : 'The report could not be saved.');
        if (r && r.saved) showBtn.hidden = false;
        return r;
      }
      const ready = refresh();
      return { el, refresh, start, stop, save, ready };
    }

    // ---------------------------------------------------------------- pop-ups
    function close() {
      for (const t of state.timers) clearTimeout(t);
      state.timers.clear();
      if (!state.overlay) return;
      state.overlay.remove(); state.overlay = null;
      sync();
    }
    function open(kind, title) {
      close();
      const pane = h('div', { id: `stp-${kind}-pane` });
      const box = h('div', { class: 'stp-box' },
        h('div', { class: 'stp-head' }, h('h2', { id: `stp-${kind}-title` }, title), h('button', { class: 'stp-x', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => close() }, '✕')),
        pane);
      const ov = h('div', { class: 'stp-overlay', id: `stp-${kind}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': `stp-${kind}-title` }, box);
      ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
      doc.body.appendChild(ov);
      state.overlay = ov;
      sync();
      uiLog('open', { what: kind });
      return pane;
    }
    const openHealth = () => mountHealth(open('health', '🩺 Studio health'));
    const openProof = () => mountProof(open('proof', '🧪 Prove it on my PC'));
    doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.overlay) close(); });

    // ---------------------------------------------------------------- ❓ Help (ease-ui.js shows EASE_MENU_EXTRA)
    const extra = (win.EASE_MENU_EXTRA = Array.isArray(win.EASE_MENU_EXTRA) ? win.EASE_MENU_EXTRA : []);
    for (const item of [{ id: 'ease-m-st-health', label: '🩺 Studio health', run: () => openHealth() }, { id: 'ease-m-st-proof', label: '🧪 Prove it on my PC', run: () => openProof() }]) {
      const i = extra.findIndex((x) => x && x.id === item.id);
      if (i >= 0) extra[i] = item; else extra.push(item);
    }

    return { mountHealth, mountProof, openHealth, openProof, close, runTodo, state };
  }

  window.createStudioProofUI = createStudioProofUI;
  function start() {
    if (window.__STP_NO_AUTOSTART) return true; // the unit test starts it itself
    if (window.StudioProof || !window.api || !window.api.stProof) return false;
    try { window.StudioProof = createStudioProofUI(window.api, document); } catch (e) { try { console.error('studio proof ui init failed', e); } catch (_) {} }
    return true;
  }
  if (!start()) { let n = 0; const t = setInterval(() => { if (start() || ++n > 50) clearInterval(t); }, 200); }
})();
