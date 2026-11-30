'use strict';
/*
 * yt-bridge-ui.js — the 📺 YouTube tab's "📖 Books & 🌍 Languages" view (yt-studio.js calls render()).
 *   📖 Book → channel   pick one of your Akọwe books for a channel, what to make from it (trailer, the story in 60
 *                       seconds, chapter 1 read aloud, character spotlights, the stories of a collection), "feed the
 *                       channel from the book" for the scheduler, and ▶ Make for each item
 *   🌍 Languages        the languages to translate into, subtitles, sister channels per language, "do it for me";
 *                       per episode: 🌍 Translate · ⬆ Send to YouTube · 🎙 Sister copy — with YouTube's real limits
 * Talks only to window.api.yt (book / bookMake / lang / langRun / channelSave). Text from the user, an AI or a book
 * is always shown with textContent.
 */
(function () {
  const api = () => (window.api && window.api.yt) || null;
  const ui = { channelId: null, epId: null, books: null, booksError: null };
  const KIND_LABEL = { trailer: '🎞 Book trailer', story60: '⏱ The story in 60 seconds', chapter: '🎙 Chapter 1 read aloud', spotlight: '🧑 Character spotlights', tale: '📚 Stories of a collection' };
  const STATE_LABEL = { none: '—', ready: '✔ translated', pushed: '⬆ on YouTube', failed: '⚠ failed' };

  async function call(fn, ...args) {
    const a = api();
    if (!a || typeof a[fn] !== 'function') return { ok: false, error: 'NO_API', message: 'This part of the app is not available (restart AutoInjector).' };
    try { return (await a[fn](...args)) || { ok: false }; } catch (e) { return { ok: false, error: 'ERROR', message: String((e && e.message) || e) }; }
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
  const field = (label, input, wide) => h('div', { class: wide ? 'yt-wide' : null }, h('label', { class: 'sd-l', for: input.id || null }, label), input);
  const check = (id, label, on, title) => h('label', { title: title || null }, h('input', { type: 'checkbox', id, checked: !!on }), ` ${label}`);

  let ctx = null;
  let box = null;
  function say(r, okText) { if (!ctx) return r; if (r && r.ok) { if (okText || r.message) ctx.notice(okText || r.message, 'ok'); } else ctx.notice((r && (r.message || r.error)) || 'That didn\'t work.', 'error'); return r; }
  const btn = (label, id, fn, primary) => h('button', { type: 'button', id, class: primary ? 'primary' : null, onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } finally { b.disabled = false; } } }, label);

  /** yt-studio.js → render(container, { channels, notice, reload }) */
  async function render(container, c) {
    ctx = c; box = container;
    // someone is typing in this view: do not throw their edits away on a live refresh
    if (container.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) && container.dataset.rendered === ui.channelId) return;
    const channels = c.channels || [];
    if (!channels.length) { container.textContent = ''; container.append(h('p', { class: 'yt-help', id: 'yt-bk-nochannel' }, 'Make a channel first (📡 Channels). Then choose a book for it here, and the languages it is translated into.')); return; }
    if (!channels.some((x) => x.id === ui.channelId)) ui.channelId = channels[0].id;
    const ch = channels.find((x) => x.id === ui.channelId);
    const [books, plan, langs] = await Promise.all([
      ui.books ? Promise.resolve(ui.books) : call('book', {}),
      ch.book && ch.book.project_id ? call('book', { channel_id: ch.id }) : Promise.resolve(null),
      call('lang', { channel_id: ch.id }),
    ]);
    if (books && books.ok) ui.books = books;
    container.textContent = '';
    container.dataset.rendered = ch.id;
    const pick = h('select', { id: 'yt-bk-channel', 'aria-label': 'Channel', onchange: (e) => { ui.channelId = e.target.value; ui.epId = null; render(container, ctx); } }, channels.map((x) => h('option', { value: x.id, selected: x.id === ch.id }, x.name)));
    container.append(h('div', { class: 'sd-row', style: 'margin-bottom:10px;gap:8px;' }, h('span', { class: 'sd-l' }, 'Channel'), pick,
      h('button', { type: 'button', id: 'btn-yt-bk-refresh', onclick: () => { ui.books = null; render(container, ctx); } }, '↻ Refresh')));
    container.append(h('div', { class: 'yt-grid', style: 'grid-template-columns:minmax(0,1fr) minmax(0,1fr);' }, bookCard(ch, books, plan), langCard(ch, channels, langs)));
  }

  // ------------------------------------------------------------ 📖 Book → channel
  function bookCard(ch, books, plan) {
    const s = ch.book || { kinds: ['trailer', 'story60', 'chapter', 'spotlight'], trailer: 'auto', characters: 6 };
    const list = (books && books.ok && books.books) || [];
    const book = h('select', { id: 'yt-bk-book' }, h('option', { value: '' }, list.length ? '— choose a book —' : '— no books —'), list.map((b) => h('option', { value: b.project_id, selected: b.project_id === s.project_id }, `${b.title}${b.author ? ` — ${b.author}` : ''}`)));
    const kinds = h('div', { class: 'yt-days', role: 'group', 'aria-label': 'What to make' }, Object.entries(KIND_LABEL).map(([k, l]) => h('label', {}, h('input', { type: 'checkbox', 'data-kind': k, checked: (s.kinds || []).includes(k) }), ` ${l}`)));
    const trailer = h('select', { id: 'yt-bk-trailer' }, [['auto', 'Reuse a finished trailer (🎬 Video or Akọwe), else a narrated teaser'], ['make', 'Make one from the book\'s pictures (🎞 trailer maker)'], ['scripted', 'Always a narrated teaser (voice + pictures)']].map(([k, l]) => h('option', { value: k, selected: (s.trailer || 'auto') === k }, l)));
    const count = h('input', { type: 'number', id: 'yt-bk-characters', min: '1', max: '20', value: s.characters || 6 });
    const read = () => ({ id: ch.id, book: { project_id: book.value, kinds: [...kinds.querySelectorAll('input:checked')].map((x) => x.dataset.kind), collection: box.querySelector('#yt-bk-collection').checked, feed: box.querySelector('#yt-bk-feed').checked, spoilers: box.querySelector('#yt-bk-spoilers').checked, trailer: trailer.value, characters: Number(count.value) || 6 } });
    const card = h('div', { class: 'sd-card', id: 'yt-book-card' }, h('h3', { style: 'margin:0 0 6px;' }, '📖 Book → channel'),
      books && !books.ok ? h('p', { class: 'yt-help', 'data-tone': 'warning', id: 'yt-bk-akowe' }, `⚠ ${books.message || 'Akọwe is not reachable.'}`) : null,
      h('div', { class: 'yt-form' }, field('Book (from 📖 Akọwe)', book, true), h('div', { class: 'yt-wide' }, h('span', { class: 'sd-l' }, 'Make from it'), kinds),
        field('Trailer', trailer, true), field('Character spotlights (how many)', count),
        check('yt-bk-collection', 'It is a short-story collection (each chapter is one story)', s.collection), check('yt-bk-feed', 'Feed this channel from the book (the scheduler takes the next item)', s.feed),
        check('yt-bk-spoilers', 'Spoilers allowed (the ending may be told)', s.spoilers)),
      h('div', { class: 'sd-row', style: 'margin-top:8px;' }, btn('💾 Save', 'btn-yt-bk-save', async () => {
        const r = await call('channelSave', read());
        say(r, 'Saved.');
        if (r.ok && ctx.reload) { await ctx.reload(); render(box, ctx); }
      }, true)),
      h('p', { class: 'yt-help' }, 'Your own books only. Scripts are written from the book and checked by a second AI ("nothing the book doesn\'t say, no spoilers"); a chapter read aloud uses your words as they are. Every episode waits in ✔ Review like any other.'));
    if (plan && plan.ok) {
      const b = plan.book || {};
      card.append(h('div', { class: 'sd-l', style: 'margin-top:8px;' }, `What “${b.title || ''}” can become — ${b.chapters || 0} chapters, ${(b.characters || []).length} characters${b.trailer ? ', a finished trailer in Akọwe' : ''}${b.pictures ? `, ${b.pictures} pictures` : ''}`));
      const rows = h('div', { id: 'yt-bk-items' }, (plan.items || []).map((it) => h('div', { class: 'sd-row', style: 'padding:3px 0;border-bottom:1px solid #1e1e1e;', 'data-key': it.key },
        h('span', { style: 'flex:1 1 auto;' }, it.label), it.made ? h('span', { class: 'yt-chip', 'data-state': it.made.state }, `made (${it.made.state})`) : null,
        btn(it.made ? '▶ Again' : '▶ Make', null, async () => { const r = await call('bookMake', { channel_id: ch.id, kind: it.kind, chapter: it.chapter, part: it.part, character: it.character }); say(r); render(box, ctx); }))));
      card.append(rows, h('div', { class: 'sd-row', style: 'margin-top:6px;' }, btn('▶ Make the next one', 'btn-yt-bk-next', async () => { const r = await call('bookMake', { channel_id: ch.id, kind: 'next' }); say(r); render(box, ctx); })));
    } else if (plan && !plan.ok) card.append(h('p', { class: 'yt-help', 'data-tone': 'warning' }, `⚠ ${plan.message || 'The book could not be read.'}`));
    return card;
  }

  // ------------------------------------------------------------ 🌍 Languages
  function langCard(ch, channels, data) {
    const s = ch.languages || { targets: [], localize: true, captions: true, original_captions: true, auto: false, sisters: {} };
    const targets = h('input', { type: 'text', id: 'yt-lg-targets', value: (s.targets || []).join(', '), placeholder: 'e.g. es, fr, pt-BR' });
    const others = channels.filter((x) => x.id !== ch.id);
    // 🪪 with the channel profile (yt-profile-ui.js) the sister channels are linked in one place — the Profile; shown here
    const viaProfile = !!(window.ytProfileUI && window.ytOpenProfile);
    const sisters = viaProfile
      ? h('div', { id: 'yt-lg-sisters' }, (s.targets || []).map((l) => { const o = others.find((x) => x.id === (s.sisters || {})[l]); return h('div', { class: 'sd-row', 'data-lang': l }, h('span', { style: 'width:70px;' }, l), h('span', {}, o ? `${o.name} (${o.language})` : '— none —')); }),
        h('button', { type: 'button', id: 'btn-yt-lg-profile', onclick: () => window.ytOpenProfile(ch.id) }, '🪪 Link sister channels in the Profile'))
      : h('div', { id: 'yt-lg-sisters' }, (s.targets || []).map((l) => h('div', { class: 'sd-row' }, h('span', { style: 'width:70px;' }, l),
        h('select', { 'data-lang': l, 'aria-label': `Sister channel for ${l}` }, h('option', { value: '' }, '— none —'), others.map((o) => h('option', { value: o.id, selected: (s.sisters || {})[l] === o.id }, `${o.name} (${o.language})`))))));
    const read = () => {
      const out = { targets: targets.value.split(/[\s,]+/).filter(Boolean), localize: box.querySelector('#yt-lg-localize').checked, captions: box.querySelector('#yt-lg-captions').checked, original_captions: box.querySelector('#yt-lg-orig').checked, auto: box.querySelector('#yt-lg-auto').checked };
      if (!viaProfile) { const sis = {}; for (const sel of sisters.querySelectorAll('select')) if (sel.value) sis[sel.dataset.lang] = sel.value; out.sisters = sis; }
      return { id: ch.id, languages: out };
    };
    const card = h('div', { class: 'sd-card', id: 'yt-lang-card' }, h('h3', { style: 'margin:0 0 6px;' }, '🌍 Languages'),
      h('div', { class: 'yt-form' }, field(`Translate into (this channel speaks ${ch.language})`, targets, true),
        check('yt-lg-localize', 'Translated titles & descriptions', s.localize !== false), check('yt-lg-captions', 'Subtitles in each language', s.captions !== false),
        check('yt-lg-orig', `Subtitles in ${ch.language} too`, s.original_captions !== false), check('yt-lg-auto', 'Do it for me (translate at review, send after the upload, start the sister copies when I approve)', s.auto),
        h('div', { class: 'yt-wide' }, h('span', { class: 'sd-l' }, viaProfile ? 'Sister channel per language (a re-voiced copy goes there — linked in 🪪 Profile → 👯 Sister channels)' : 'Sister channel per language (a re-voiced copy — save the languages first)'), sisters)),
      h('div', { class: 'sd-row', style: 'margin-top:8px;' }, btn('💾 Save', 'btn-yt-lg-save', async () => {
        const r = await call('channelSave', read());
        say(r, 'Saved.');
        if (r.ok && ctx.reload) { await ctx.reload(); render(box, ctx); }
      }, true)),
      h('details', { id: 'yt-lg-limits' }, h('summary', {}, 'What YouTube allows (and what it doesn\'t)'), h('ul', {}, ((data && data.limits) || []).map((t) => h('li', {}, t)))));
    if (data && data.captions_permission === false) card.append(h('p', { class: 'yt-help', 'data-tone': 'warning', id: 'yt-lg-scope' }, '⚠ Subtitles need one more YouTube permission: press 🔗 Connect YouTube (⚙ Settings) once more.'));
    const eps = (data && data.ok && data.episodes) || [];
    if (!eps.length) { card.append(h('p', { class: 'yt-help' }, 'Episodes with a title show up here, with their translations.')); return card; }
    if (!eps.some((e) => e.id === ui.epId)) ui.epId = eps[eps.length - 1].id;
    const tbl = h('table', { class: 'yt-table', id: 'yt-lg-episodes' }, h('tr', {}, h('th', {}, 'Episode'), h('th', {}, 'Languages')),
      eps.slice().reverse().map((e) => h('tr', { 'data-id': e.id, 'aria-current': String(e.id === ui.epId), style: e.id === ui.epId ? 'background:#211515;' : null, onclick: () => { ui.epId = e.id; render(box, ctx); } },
        h('td', {}, e.title), h('td', {}, Object.keys(e.langs).length ? Object.entries(e.langs).map(([l, x]) => h('span', { class: 'yt-chip', title: x.error || '' }, `${l} ${x.localized || x.captions ? '⬆' : x.state === 'ready' ? '✔' : x.state === 'failed' ? '⚠' : ''}`)) : '—'))));
    card.append(h('div', { class: 'sd-l', style: 'margin-top:8px;' }, 'Episodes'), tbl, episodeLang(ui.epId));
    return card;
  }
  function episodeLang(id) {
    const holder = h('div', { id: 'yt-lg-detail', 'data-id': id }, h('p', { class: 'yt-help' }, '…'));
    call('lang', { id }).then((st) => {
      holder.textContent = '';
      if (!st || !st.ok) { holder.append(h('p', { class: 'yt-help' }, (st && st.message) || '')); return; }
      const rows = Object.entries(st.langs || {}).map(([l, x]) => h('div', { class: 'sd-card', style: 'margin:6px 0;padding:6px 8px;', 'data-lang': l },
        h('div', { class: 'sd-row' }, h('b', {}, `${x.name} (${l})`), h('span', { class: 'yt-chip' }, STATE_LABEL[x.state] || x.state),
          x.localized_at ? h('span', { class: 'yt-chip' }, 'title ⬆') : null, x.caption_at ? h('span', { class: 'yt-chip' }, 'subtitles ⬆') : null,
          x.sister_channel ? btn(x.sister_id ? '🎙 Sister copy made' : '🎙 Make the sister copy', null, async () => { const r = await call('langRun', { id, action: 'sister', lang: l }); say(r); render(box, ctx); }) : null),
        x.title ? h('div', {}, x.title) : null, x.error ? h('div', { class: 'yt-help', 'data-tone': 'warning' }, `⚠ ${x.error}`) : null));
      holder.append(h('div', { class: 'sd-row', style: 'margin-top:6px;' },
        btn('🌍 Translate', 'btn-yt-lg-translate', async () => { const r = await call('langRun', { id, action: 'translate' }); say(r); }),
        btn('⬆ Send to YouTube', 'btn-yt-lg-push', async () => { const r = await call('langRun', { id, action: 'push' }); say(r); render(box, ctx); }),
        st.uploaded ? null : h('span', { class: 'yt-help' }, 'Translations go up after the upload.')), ...rows);
      if (st.original && st.original.srt) holder.append(h('p', { class: 'yt-help' }, `Subtitles in ${st.language}: ${st.original.caption_at ? 'on YouTube' : 'made (sent with the translations)'}.`));
    });
    return holder;
  }

  window.ytBridgeUI = { render };
})();
