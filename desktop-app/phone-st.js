// phone-st.js — 📱🎛️ the phone app's Studio screen (the PC side is st-phone.js). Loaded by phone-app.html before
// phone-app.js, which creates it with its own helpers. It shows the projects (how far, time left, ✋ what needs you) and
// one project's stage board: ✔ Go ahead on a stage that waits for you, 🔁 Retry / ⏭ Skip a failed one, ▶ / ⏸ / ⏹.
// Every text from the PC is set with textContent, never as HTML.
(function (root) {
  'use strict';
  const STATE = { waiting: '⏳ Waiting', ready: '⏳ Next', running: '⚙ Working', needs_you: '✋ Needs you', done: '✅ Done', failed: '⚠ Failed', skipped: '⏭ Skipped' };
  const PROJECT = { draft: '📝 Draft', running: '⚙ Running', paused: '⏸ Paused', done: '✅ Done', failed: '⚠ Needs a fix' };
  const WHY = { ok: 'Waiting for your OK', review: 'Made — have a look, then go ahead', fix: 'Needs something from you first', idle: 'Waits until the PC is idle', gpu: 'Waits for the graphics card' };
  function left(s) { if (!(s > 0)) return ''; const m = Math.round(s / 60); return m < 1 ? 'under a minute left' : m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} m left` : `${m} min left`; }

  function create(ctx) {
    const { doc, api, el, fill, toast, confirmBox } = ctx;
    const $ = (id) => doc.getElementById(id);
    const S = { list: null, open: null, detail: null, loading: false };

    async function load() {
      if (S.open) return openProject(S.open);
      if (S.loading) return null;
      S.loading = true;
      try {
        const r = await api('GET', '/api/st');
        S.list = r;
        if (!r || r.ok === false) { fill($('st-main'), el(doc, 'div', { class: 'empty', text: (r && r.words) || 'The projects could not be read.' })); return r; }
        if (!r.available) { fill($('st-main'), el(doc, 'div', { class: 'empty', text: r.words || 'The Studio isn\'t set up on this PC.' })); return r; }
        fill($('st-main'), el(doc, 'div', { class: 'card' }, [
          el(doc, 'div', { class: 'card-head', text: '🎛️ Studio projects' }),
          r.projects.length ? el(doc, 'div', { class: 'list', id: 'st-list' }, r.projects.map((p) => el(doc, 'button', { class: 'item st-item', type: 'button', 'data-id': p.id, onclick: () => openProject(p.id) }, [
            el(doc, 'span', { class: 'big', text: p.needs_you ? '✋' : p.state === 'running' ? '⚙' : p.state === 'done' ? '✅' : '🎛️' }),
            el(doc, 'div', { class: 'grow' }, [el(doc, 'div', { class: 't', text: p.title }), el(doc, 'div', { class: 's', text: [PROJECT[p.state] || p.state, `${p.steps} steps`, p.now, p.state === 'running' ? left(p.left_s) : '', p.needs_you ? `${p.needs_you} need you` : ''].filter(Boolean).join(' · ') })]),
          ]))) : el(doc, 'p', { class: 'dim', text: 'No projects yet — start one in the 🎛️ Studio tab on the PC (or ask 🎩 Alfred).' }),
        ]));
        return r;
      } finally { S.loading = false; }
    }

    async function openProject(id) {
      S.open = id;
      const r = await api('GET', `/api/st/project/${encodeURIComponent(id)}`);
      if (!r || !r.ok) { toast((r && r.words) || 'That project was not found.'); S.open = null; return load(); }
      S.detail = r.project;
      paint();
      return r;
    }

    async function act(action, stage, ask) {
      if (ask && confirmBox && !(await confirmBox(ask))) return;
      const r = await api('POST', '/api/st/action', Object.assign({ id: S.open, action }, stage ? { stage } : {}));
      toast((r && r.words) || (r && r.ok ? 'Done.' : 'That did not work.'));
      if (S.open) openProject(S.open);
    }

    function paint() {
      const p = S.detail;
      const kids = [el(doc, 'div', { class: 'card-head' }, [el(doc, 'button', { type: 'button', class: 'ghost', id: 'st-back', text: '‹ Projects', onclick: close }), el(doc, 'span', { text: ` ${p.title}` })])];
      if (p.logline) kids.push(el(doc, 'p', { class: 'dim', text: p.logline }));
      kids.push(el(doc, 'p', { class: 's', id: 'st-state', text: [PROJECT[p.state] || p.state, `${Math.round((p.progress || 0) * 100)} %`, p.state === 'running' ? left(p.left_s) : ''].filter(Boolean).join(' · ') }));
      kids.push(el(doc, 'div', { class: 'btn-row' }, [
        p.state !== 'running' && p.state !== 'done' ? el(doc, 'button', { type: 'button', class: 'primary', id: 'st-run', text: p.state === 'draft' ? '▶ Run' : '▶ Resume', onclick: () => act('run') }) : null,
        p.state === 'running' ? el(doc, 'button', { type: 'button', class: 'ghost', id: 'st-pause', text: '⏸ Pause', onclick: () => act('pause') }) : null,
        p.state === 'running' ? el(doc, 'button', { type: 'button', class: 'ghost', id: 'st-stop', text: '⏹ Stop', onclick: () => act('stop') }) : null,
      ]));
      for (const s of p.stages) {
        const lines = [el(doc, 'div', { class: 't', text: s.title }), el(doc, 'div', { class: 's', text: [STATE[s.state] || s.state, s.kind, s.state === 'running' ? `${Math.round(s.progress * 100)} %` : '', s.state === 'running' ? left(s.left_s) : ''].filter(Boolean).join(' · ') })];
        if (s.state === 'needs_you' || s.waiting_for) lines.push(el(doc, 'div', { class: 's', text: WHY[s.waiting_for] || WHY.ok }));
        if (s.error) lines.push(el(doc, 'div', { class: 's st-err', text: `${s.error.message}${s.error.todo ? ` → ${s.error.todo}` : ''}` }));
        const btns = [];
        if (s.state === 'needs_you') btns.push(el(doc, 'button', { type: 'button', class: 'primary st-approve', text: s.waiting_for === 'fix' ? '🔁 Try again' : '✔ Go ahead', onclick: () => act('approve', s.id, s.public && s.waiting_for === 'ok' ? `Go ahead with “${s.title}”? This makes something public.` : null) }));
        if (s.state === 'failed') btns.push(el(doc, 'button', { type: 'button', class: 'ghost st-retry', text: '🔁 Retry', onclick: () => act('retry', s.id) }));
        if (s.state === 'failed' || s.state === 'needs_you') btns.push(el(doc, 'button', { type: 'button', class: 'ghost st-skip', text: '⏭ Skip', onclick: () => act('skip', s.id) }));
        if (btns.length) lines.push(el(doc, 'div', { class: 'btn-row' }, btns));
        kids.push(el(doc, 'div', { class: `item st-stage${s.state === 'needs_you' ? ' unseen' : ''}`, 'data-stage': s.id, 'data-state': s.state }, [el(doc, 'div', { class: 'grow' }, lines)]));
      }
      const made = Object.entries(p.assets || {}).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(' · ');
      if (made) kids.push(el(doc, 'p', { class: 'dim', text: `Made so far: ${made}` }));
      fill($('st-main'), el(doc, 'div', { class: 'card', id: 'st-detail', 'data-id': p.id }, kids));
    }

    function close() { S.open = null; S.detail = null; load(); }
    return { load, openProject, act, close, state: S };
  }

  const out = { create };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (root) root.PhoneSt = out;
})(typeof window !== 'undefined' ? window : null);
