// phone-av.js — 📱🧑‍🎨 the phone app's Avatars screen (the PC side is av-phone.js). Loaded by phone-app.html before
// phone-app.js, which creates it with its own helpers. It shows:
//   • the avatars (the main face, name, role, how many pictures);
//   • one avatar: the face references, the gallery with each picture's same-person score (✔ 92 % same person /
//     ⚠ 58 % — may have drifted), and "🎨 New picture": outfit / pose / place (a saved preset or your own words),
//     expression and camera → the PC makes it with the same face; this screen follows it and shows the score.
// Every text from the PC (names, roles, preset names) is set with textContent, never as HTML.
(function (root) {
  'use strict';
  const LABEL = { '': '— any —' };

  function scoreText(g) {
    if (g.score == null) return g.same === false ? '⚠ may not be the same person' : '';
    return g.same === false ? `⚠ ${g.score} % — may not be the same person` : `✔ ${g.score} % same person`;
  }

  function create(ctx) {
    const { doc, api, el, fill, toast } = ctx;
    const $ = (id) => doc.getElementById(id);
    const S = { list: null, open: null, detail: null, job: null, timer: null, loading: false };

    function tile(a) {
      return el(doc, 'button', { class: 'item av-item', type: 'button', 'data-id': a.id, onclick: () => openAvatar(a.id) }, [
        a.thumb ? el(doc, 'img', { class: 'av-thumb', src: a.thumb, alt: '', loading: 'lazy' }) : el(doc, 'span', { class: 'big', text: '🧑‍🎨' }),
        el(doc, 'div', { class: 'grow' }, [el(doc, 'div', { class: 't', text: `${a.favorite ? '⭐ ' : ''}${a.name}` }), el(doc, 'div', { class: 's', text: [a.role, `${a.pictures} picture${a.pictures === 1 ? '' : 's'}`].filter(Boolean).join(' · ') })]),
      ]);
    }

    async function load() {
      if (S.loading) return;
      S.loading = true;
      try {
        const r = await api('GET', '/api/av');
        S.list = r;
        if (S.open) return;
        if (!r || r.ok === false) { fill($('av-main'), el(doc, 'div', { class: 'empty', text: (r && r.words) || 'The avatars could not be read.' })); return; }
        if (!r.available) { fill($('av-main'), el(doc, 'div', { class: 'empty', text: r.words || 'Avatars aren\'t set up on this PC.' })); return; }
        fill($('av-main'), el(doc, 'div', { class: 'card' }, [
          el(doc, 'div', { class: 'card-head', text: '🧑‍🎨 Your avatars' }),
          r.avatars.length ? el(doc, 'div', { class: 'list', id: 'av-list' }, r.avatars.map(tile)) : el(doc, 'p', { class: 'dim', text: 'No avatars yet — make one in the 🧑‍🎨 Avatars tab on the PC (or ask 🎩 Alfred).' }),
        ]));
      } finally { S.loading = false; }
    }

    function select(id, label, items, withFree) {
      const opts = [el(doc, 'option', { value: '', text: LABEL[''] })].concat(items.map((x) => el(doc, 'option', { value: x.id != null ? x.id : x, text: x.name != null ? x.name : x })));
      const sel = el(doc, 'select', { id, 'aria-label': label }, opts);
      const kids = [el(doc, 'label', { class: 'av-lbl', for: id, text: label }), sel];
      if (withFree) kids.push(el(doc, 'input', { type: 'text', id: `${id}-free`, maxlength: '400', placeholder: `or describe the ${label.toLowerCase()}…` }));
      return el(doc, 'div', { class: 'av-field' }, kids);
    }

    async function openAvatar(id) {
      S.open = id;
      const r = await api('GET', `/api/av/avatar/${encodeURIComponent(id)}`);
      if (!r || !r.ok) { toast((r && r.words) || 'That avatar was not found.'); S.open = null; load(); return; }
      S.detail = r;
      paint();
    }

    function paint() {
      const r = S.detail; const a = r.avatar;
      const kids = [
        el(doc, 'div', { class: 'card-head' }, [el(doc, 'button', { type: 'button', class: 'ghost', id: 'av-back', text: '‹ Avatars', onclick: close }), el(doc, 'span', { text: ` ${a.name}` })]),
      ];
      if (a.role) kids.push(el(doc, 'p', { class: 'dim', text: a.role }));
      if (a.identity) kids.push(el(doc, 'p', { class: 's', text: `Never changes: ${a.identity}` }));
      if (a.refs.length) kids.push(el(doc, 'div', { class: 'av-refs' }, a.refs.map((x) => el(doc, 'img', { class: `av-ref${x.main ? ' main' : ''}`, src: x.url, alt: x.main ? 'main face' : (x.view || 'face') }))));
      // 🎨 a new picture
      if (r.can_render) {
        const form = el(doc, 'div', { class: 'av-form', id: 'av-form' }, [
          r.can_words ? el(doc, 'div', { class: 'av-field' }, [el(doc, 'label', { class: 'av-lbl', for: 'av-words', text: '💬 Say it in plain words' }),
            el(doc, 'textarea', { id: 'av-words', rows: '2', maxlength: '1200', placeholder: `e.g. ${a.name} in a red raincoat on a rainy pier, laughing, close-up` }),
            el(doc, 'div', { class: 'dim', text: 'Or pick the parts below.' })]) : null,
          select('av-outfit', 'Outfit', a.wardrobe, true), select('av-pose', 'Pose', a.poses, true), select('av-place', 'Place', a.places, true),
          select('av-expression', 'Expression', r.expressions.filter(Boolean), false), select('av-camera', 'Camera', r.cameras.filter(Boolean), false),
          el(doc, 'button', { type: 'button', class: 'primary', id: 'av-make', text: '🎨 Make a new picture', onclick: make }),
          el(doc, 'div', { class: 'dim', id: 'av-job', 'aria-live': 'polite' }),
        ]);
        kids.push(el(doc, 'div', { class: 'card-head sub', text: '🎨 New picture — same face' }), form);
      }
      kids.push(el(doc, 'div', { class: 'card-head sub', text: `🖼 Gallery (${a.gallery.length})` }));
      kids.push(a.gallery.length ? el(doc, 'div', { class: 'av-gallery', id: 'av-gallery' }, a.gallery.map((g) => el(doc, 'figure', { class: `av-pic${g.same === false ? ' drift' : ''}`, 'data-id': g.id }, [
        el(doc, 'img', { src: g.url, alt: g.what || 'a picture of the avatar', loading: 'lazy' }),
        el(doc, 'figcaption', {}, [g.what ? el(doc, 'div', { class: 's', text: g.what }) : null, el(doc, 'div', { class: `av-score${g.same === false ? ' bad' : ''}`, text: scoreText(g) })]),
      ]))) : el(doc, 'p', { class: 'dim', text: 'No pictures yet.' }));
      fill($('av-main'), el(doc, 'div', { class: 'card', id: 'av-detail', 'data-id': a.id }, kids));
    }

    function value(id) {
      const sel = $(id); const free = $(`${id}-free`);
      const f = free && free.value.trim();
      return f || (sel ? sel.value : '');
    }

    async function make() {
      if (!S.open) return;
      const body = { id: S.open, outfit: value('av-outfit'), pose: value('av-pose'), place: value('av-place'), expression: value('av-expression'), camera: value('av-camera') };
      const said = $('av-words') ? $('av-words').value.trim() : '';
      if (said) body.words = said; // the PC splits it into outfit / pose / place / … (av-ease.js)
      const btn = $('av-make'); if (btn) btn.disabled = true;
      const r = await api('POST', '/api/av/render', body);
      toast((r && r.words) || (r && r.ok ? 'Making it…' : 'That did not work.'));
      if (!r || !r.ok) { if (btn) btn.disabled = false; return; }
      S.job = r.job_id;
      if (!S.job) { openAvatar(S.open); return; }
      follow();
    }

    function follow() {
      clearTimeout(S.timer);
      S.timer = setTimeout(async () => {
        if (!S.job || !S.open) return;
        const j = await api('GET', `/api/av/job/${encodeURIComponent(S.job)}`);
        const line = $('av-job');
        if (line) line.textContent = j && j.ok ? `${j.words}${j.progress != null ? ` (${Math.round(j.progress * 100)} %)` : ''}` : ((j && j.words) || '');
        if (!j || !j.ok || j.done) {
          S.job = null;
          if (j && j.ok) toast(j.failed ? j.words : `Ready${j.score != null ? ` — ${j.same === false ? '⚠' : '✔'} ${j.score} % same person` : ''}.`);
          openAvatar(S.open);
          return;
        }
        follow();
      }, S.every || ctx.every || 3000);
    }

    function close() { S.open = null; S.detail = null; S.job = null; clearTimeout(S.timer); load(); }

    return { load, openAvatar, close, make, state: S };
  }

  const out = { create, scoreText };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (root) root.PhoneAv = out;
})(typeof window !== 'undefined' ? window : null);
