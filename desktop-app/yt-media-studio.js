'use strict';
/*
 * yt-media-studio.js — the media extras' parts of the 📺 YouTube tab (yt-studio.js puts them in place):
 *   📡 Channels → four boxes: ✂ Shorts from long videos · 🎨 Brand kit (🖼 Preview) · 🧑 Recurring host (🧪 Test
 *                 pictures, "Use this face") · 💬 Key-moment cards
 *   ✔ Review    → 💬 the episode's cards (edit / remove / add, save, save & put the video together again) and
 *                 ✂ Make Shorts from this video (👁 the moments first)
 * window.ytMediaExtras = { channelSection(channel, { channels, say, openProfile? }) → { el, read() }, reviewSection(ep, { channel, say, refresh }) → el }
 * With openProfile (🪪 yt-profile-ui.js), the host's name, look and main reference picture are shown here and edited in the Profile.
 * Talks only to window.api.yt (shorts / brand / host / cards). Text from the user or an AI is shown with textContent.
 */
(function () {
  const api = (window.api && window.api.yt) || null;
  async function call(fn, req) {
    if (!api || typeof api[fn] !== 'function') return { ok: false, error: 'NO_API', message: 'This part of the app is not available (restart AutoInjector).' };
    try { return (await api[fn](req)) || { ok: false }; } catch (e) { return { ok: false, error: 'ERROR', message: String((e && e.message) || e) }; }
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
  const I = (id, val, extra) => h('input', Object.assign({ type: 'text', id, value: val == null ? '' : val }, extra || {}));
  const C = (id, on, label, title) => { const i = h('input', { type: 'checkbox', id, checked: !!on }); return { i, el: h('label', { title: title || null }, i, ` ${label}`) }; };
  const S = (id, opts, val) => h('select', { id }, opts.map(([k, l]) => h('option', { value: k, selected: String(val) === String(k) }, l)));
  const btn = (label, id, fn) => h('button', { type: 'button', id, onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } finally { b.disabled = false; } } }, label);
  const problemsList = (list) => h('ul', { class: 'yt-checks' }, (list || []).map((p) => h('li', { 'data-tone': 'warning' }, `⚠ ${p.message}`)));

  // ------------------------------------------------------------ 📡 Channels: the four boxes
  function channelSection(ch, o = {}) {
    const c = ch || {};
    const say = o.say || (() => {});
    const sc = c.shorts_cut || { enabled: true, auto: false, count: 3, reframe: 'fill', min_seconds: 15, max_seconds: 58, captions: true, channel_id: '' };
    const b = c.brand || { enabled: false, corner: 'top-right', size: 0.1, opacity: 0.85, watermark: true, on_thumbnails: true, accent: '#FFE14D', text: '#FFFFFF', sting_seconds: 3 };
    const ho = c.host || { enabled: false, appears: 'intro_outro', every_n: 3, animate: true, in_thumbnail: true, seed: -1 };
    const kc = c.key_cards || { enabled: true, numbers: true, quotes: true, places: true, max_per_scene: 1, seconds: 2.8 };
    const saved = !!c.id;
    const needSave = h('p', { class: 'yt-help' }, 'Save the channel first, then preview / test here.');

    // ✂
    const s = { on: C('yt-sc-on', sc.enabled, 'Offer Shorts for long videos'), auto: C('yt-sc-auto', sc.auto, 'Make them by themselves when a long video is ready', 'When a long episode reaches ✔ Review, its Shorts are made too and wait in ✔ Review'),
      count: I('yt-sc-count', sc.count, { type: 'number', min: '1', max: '5' }), reframe: S('yt-sc-reframe', [['fill', 'Whole picture over a blurred copy (nothing cut off)'], ['crop', 'Crop the centre (fills the screen)']], sc.reframe),
      caps: C('yt-sc-caps', sc.captions, 'Big captions'), min: I('yt-sc-min', sc.min_seconds, { type: 'number', min: '10', max: '45' }), max: I('yt-sc-max', sc.max_seconds, { type: 'number', min: '20', max: '59' }),
      target: S('yt-sc-channel', [['', 'This channel'], ...(o.channels || []).filter((x) => x.id !== c.id).map((x) => [x.id, x.name])], sc.channel_id) };
    const shortsBox = h('details', { class: 'yt-wide', id: 'yt-x-shorts' }, h('summary', {}, '✂ Shorts from long videos'),
      h('div', { class: 'yt-form' }, s.on.el, s.auto.el, field('How many (1–5)', s.count), field('Re-frame to 9:16', s.reframe), s.caps.el, field('Shortest (s)', s.min), field('Longest (s)', s.max), field('Put them on', s.target)),
      h('p', { class: 'yt-help' }, 'The best moments (whole scenes, the strongest hook first — the writer AI picks them when one is free) are made again from the long video\'s own narration and pictures, re-framed to 9:16 with big captions. Each Short waits in ✔ Review; its description points to the full video (the link is added once that is on YouTube).'));

    // 🎨
    const br = { on: C('yt-br-on', b.enabled, 'Use the brand kit on every video and thumbnail'), logo: I('yt-br-logo', b.logo, { placeholder: 'full path of your logo (PNG, transparent is best)' }),
      corner: S('yt-br-corner', [['top-right', 'Top right'], ['top-left', 'Top left'], ['bottom-right', 'Bottom right'], ['bottom-left', 'Bottom left']], b.corner),
      size: I('yt-br-size', b.size, { type: 'number', min: '0.04', max: '0.3', step: '0.01' }), opacity: I('yt-br-opacity', b.opacity, { type: 'number', min: '0.1', max: '1', step: '0.05' }),
      wm: C('yt-br-wm', b.watermark, 'Logo as a watermark on the video'), th: C('yt-br-th', b.on_thumbnails, 'Logo on the thumbnails'),
      font: I('yt-br-font', b.font_file, { placeholder: 'full path of a .ttf / .otf font (optional)' }),
      accent: h('input', { type: 'color', id: 'yt-br-accent', value: b.accent || '#FFE14D' }), text: h('input', { type: 'color', id: 'yt-br-text', value: b.text || '#FFFFFF' }),
      sting: I('yt-br-sting', b.intro_sting, { placeholder: 'full path of a short intro video or picture (optional)' }), stingSec: I('yt-br-sting-sec', b.sting_seconds, { type: 'number', min: '1', max: '8', step: '0.5' }) };
    const brOut = h('div', { id: 'yt-br-out' });
    const brandBox = h('details', { class: 'yt-wide', id: 'yt-x-brand' }, h('summary', {}, `🎨 Brand kit${b.enabled ? ' · on' : ''}`),
      h('div', { class: 'yt-form' }, br.on.el, field('Logo', br.logo, true), field('Logo corner', br.corner), field('Logo size (share of the width)', br.size), field('Logo opacity', br.opacity), br.wm.el, br.th.el,
        field('Font', br.font, true), field('Accent colour (on-screen text, cards)', br.accent), field('Caption colour', br.text), field('Intro sting', br.sting, true), field('Sting length if it is a picture (s)', br.stingSec)),
      saved ? h('div', { class: 'sd-row' }, btn('🖼 Preview thumbnails', 'btn-yt-br-preview', async () => {
        brOut.textContent = 'Making a preview…';
        const r = await call('brand', { channel_id: c.id, preview: true });
        brOut.textContent = '';
        if (!r.ok) { brOut.textContent = r.message || 'The preview could not be made.'; return; }
        brOut.append(problemsList(r.problems), h('div', { class: 'yt-thumbs' }, (r.preview_urls || []).map((u) => h('img', { src: u, alt: 'Brand preview', style: 'max-width:240px;' }))), h('p', { class: 'yt-help' }, 'Save the channel first if you just changed the kit — the preview uses the saved kit.'));
      })) : needSave, brOut,
      h('p', { class: 'yt-help' }, 'Only files you supply. The logo sits in a corner of every video (and the thumbnails), the font and colours are used for the captions, on-screen text, key-moment cards and thumbnail titles, and the sting plays before every video.'));

    // 🧑
    const hs = { on: C('yt-ho-on', ho.enabled, 'A recurring AI host'), name: I('yt-ho-name', ho.name, { maxlength: '60', placeholder: 'e.g. Captain Nova' }),
      look: (() => { const t = h('textarea', { id: 'yt-ho-look', rows: '2', placeholder: 'a made-up character: e.g. a friendly cartoon octopus with round glasses and a yellow scarf' }); t.value = ho.look || ''; return t; })(),
      lock: I('yt-ho-lock', ho.character_lock, { placeholder: 'a 🎨 character lock (keeps the face the same)' }), seed: I('yt-ho-seed', ho.seed >= 0 ? ho.seed : '', { type: 'number', min: '0', placeholder: 'empty = a fixed one for this channel' }),
      appears: S('yt-ho-appears', [['intro_outro', 'First and last scene'], ['intro', 'First scene only'], ['every_n', 'First, last and every Nth scene'], ['all', 'Every scene']], ho.appears),
      everyN: I('yt-ho-every', ho.every_n, { type: 'number', min: '2', max: '10' }), animate: C('yt-ho-anim', ho.animate, 'Animate the host (🎬 Video; a still picture when it is not set up)'),
      thumb: C('yt-ho-thumb', ho.in_thumbnail, 'Host on the thumbnails'), ref: I('yt-ho-ref', ho.reference, { placeholder: 'the face every host picture starts from (pick one below)' }) };
    const hoOut = h('div', { id: 'yt-ho-out' });
    // 🪪 who the host is (name, look, the main reference picture) is edited in the channel's Profile — shown here as it is
    const inProfile = saved && typeof o.openProfile === 'function';
    const who = inProfile ? h('div', { class: 'yt-wide', id: 'yt-ho-who' }, h('div', { class: 'sd-row', style: 'align-items:center;' },
      ho.reference ? h('span', { class: 'yt-help', id: 'yt-ho-ref-text' }, '⭐ main reference picture set') : h('span', { class: 'yt-help', id: 'yt-ho-ref-text' }, 'no reference picture yet'),
      h('span', { style: 'flex:1 1 auto;' }, h('strong', { id: 'yt-ho-name-text' }, ho.name || '(no name)'), ' — ', h('span', { id: 'yt-ho-look-text' }, ho.look || '(no look described)')),
      h('button', { type: 'button', id: 'btn-yt-ho-profile', onclick: () => o.openProfile(c.id) }, '🪪 Edit in Profile'))) : null;
    const hostBox = h('details', { class: 'yt-wide', id: 'yt-x-host' }, h('summary', {}, `🧑 Recurring host${ho.enabled ? ' · on' : ''}`),
      h('div', { class: 'yt-form' }, hs.on.el, who || [field('Name', hs.name), field('Look', hs.look, true)], field('Character lock', hs.lock), field('Seed', hs.seed), field('Appears in', hs.appears), field('Every Nth scene', hs.everyN), hs.animate.el, hs.thumb.el, who ? null : field('Reference picture', hs.ref, true)),
      saved ? h('div', { class: 'sd-row' }, btn('🧪 Test pictures', 'btn-yt-ho-test', async () => {
        hoOut.textContent = 'Making two test pictures (🎨 Stable Diffusion)…';
        const r = await call('host', { channel_id: c.id, test: true });
        hoOut.textContent = '';
        if (!r.ok) { hoOut.textContent = r.message || 'The test pictures could not be made.'; return; }
        hoOut.append(h('p', { class: 'yt-help' }, r.message || ''), h('div', { class: 'yt-thumbs' }, (r.paths || []).map((p, i) => h('div', {}, h('img', { src: r.urls[i], alt: `Host test ${i + 1}`, style: 'max-width:180px;display:block;' }),
          btn('✔ Use this face', null, async () => { const x = await call('host', { channel_id: c.id, use_reference: p }); say(x); if (x.ok) { hs.ref.value = x.host.reference; if (who) who.querySelector('#yt-ho-ref-text').textContent = '⭐ main reference picture set'; } })))));
      })) : needSave.cloneNode(true), hoOut,
      h('p', { class: 'yt-help' }, 'The host is a made-up character (never a real person). The same 🎨 character lock, one fixed seed and — once you pick one — the same reference picture keep the face the same in every episode. Without the 🎬 Video module the host is a still picture that moves slowly.'));

    // 💬
    const k = { on: C('yt-kc-on', kc.enabled, 'Key-moment cards'), num: C('yt-kc-num', kc.numbers, 'Numbers'), quo: C('yt-kc-quo', kc.quotes, 'Quotes'), pla: C('yt-kc-pla', kc.places, 'Places & names'),
      max: I('yt-kc-max', kc.max_per_scene, { type: 'number', min: '1', max: '3' }), sec: I('yt-kc-sec', kc.seconds, { type: 'number', min: '1.5', max: '6', step: '0.1' }) };
    const cardsBox = h('details', { class: 'yt-wide', id: 'yt-x-cards' }, h('summary', {}, `💬 Key-moment cards${kc.enabled ? ' · on' : ''}`),
      h('div', { class: 'yt-form' }, k.on.el, k.num.el, k.quo.el, k.pla.el, field('Cards per scene (at most)', k.max), field('Seconds on screen', k.sec)),
      h('p', { class: 'yt-help' }, 'Animated callouts at the moment the narration says them: a number that counts up, a short quote, a place or name label. Places get a label card, not a map (no map service is built in). Edit them per episode in ✔ Review.'));

    const num = (el, d) => { const n = Number(el.value); return Number.isFinite(n) && el.value !== '' ? n : d; };
    const read = () => ({
      shorts_cut: { enabled: s.on.i.checked, auto: s.auto.i.checked, count: num(s.count, 3), reframe: s.reframe.value, captions: s.caps.i.checked, min_seconds: num(s.min, 15), max_seconds: num(s.max, 58), channel_id: s.target.value },
      brand: { enabled: br.on.i.checked, logo: br.logo.value.trim(), corner: br.corner.value, size: num(br.size, 0.1), opacity: num(br.opacity, 0.85), watermark: br.wm.i.checked, on_thumbnails: br.th.i.checked, font_file: br.font.value.trim(), accent: br.accent.value, text: br.text.value, intro_sting: br.sting.value.trim(), sting_seconds: num(br.stingSec, 3) },
      host: Object.assign({ enabled: hs.on.i.checked, character_lock: hs.lock.value.trim(), seed: hs.seed.value === '' ? -1 : num(hs.seed, -1), appears: hs.appears.value, every_n: num(hs.everyN, 3), animate: hs.animate.i.checked, in_thumbnail: hs.thumb.i.checked },
        inProfile ? {} : { name: hs.name.value, look: hs.look.value, reference: hs.ref.value.trim() }), // (in the 🪪 Profile once the channel is saved)
      key_cards: { enabled: k.on.i.checked, numbers: k.num.i.checked, quotes: k.quo.i.checked, places: k.pla.i.checked, max_per_scene: num(k.max, 1), seconds: num(k.sec, 2.8) },
    });
    return { el: h('div', { class: 'yt-wide', id: 'yt-media-extras' }, shortsBox, brandBox, hostBox, cardsBox), read };
  }

  // ------------------------------------------------------------ ✔ Review: the episode's cards and its Shorts
  const KIND = [['number', '🔢 Number'], ['quote', '💬 Quote'], ['place', '▼ Place / name']];
  function reviewSection(ep, o = {}) {
    const say = o.say || (() => {});
    const box = h('div', { id: 'yt-x-review' });
    // 💬
    const cardsEl = h('div', { id: 'yt-x-cards-list' }, h('p', { class: 'yt-help' }, 'Loading…'));
    const details = h('details', { id: 'yt-x-cards-edit' }, h('summary', {}, '💬 Key-moment cards'), cardsEl);
    let loaded = false;
    details.addEventListener('toggle', () => { if (details.open && !loaded) { loaded = true; loadCards(); } });
    async function loadCards() {
      const r = await call('cards', { id: ep.id });
      cardsEl.textContent = '';
      if (!r.ok) { cardsEl.append(h('p', { class: 'yt-help' }, r.message || 'The cards could not be read.')); return; }
      const rows = (r.cards || []).map((list) => list.map((c) => Object.assign({}, c)));
      const render = () => {
        cardsEl.textContent = '';
        cardsEl.append(h('p', { class: 'yt-help' }, r.edited ? 'Your own cards (edited).' : r.settings && r.settings.enabled ? 'Found in the narration — change, remove or add, then save.' : 'Cards are off for this channel (📡 Channels → 💬); cards you add here are still used.'));
        (ep.script.scenes || []).forEach((sc, i) => {
          const list = rows[i] || (rows[i] = []);
          cardsEl.append(h('div', { class: 'yt-scene', 'data-scene': String(i) }, h('div', { class: 'yt-help' }, `${i + 1}. ${String(sc.narration || '').slice(0, 140)}${String(sc.narration || '').length > 140 ? '…' : ''}`),
            list.map((c, j) => h('div', { class: 'sd-row', 'data-card': `${i}-${j}` },
              (() => { const s = S(null, KIND, c.kind); s.onchange = () => { c.kind = s.value; }; return s; })(),
              (() => { const t = I(null, c.text, { maxlength: '160', 'aria-label': 'Card text' }); t.oninput = () => { c.text = t.value; }; return t; })(),
              (() => { const t = I(null, c.sub, { maxlength: '40', placeholder: 'small line (optional)', 'aria-label': 'Small line' }); t.oninput = () => { c.sub = t.value; }; return t; })(),
              (() => { const t = I(null, Math.round((c.at || 0) * 100), { type: 'number', min: '0', max: '98', style: 'width:64px;', title: 'When, as a share of this scene\'s narration (%)' }); t.oninput = () => { c.at = Math.max(0, Math.min(98, Number(t.value) || 0)) / 100; }; return t; })(),
              h('button', { type: 'button', title: 'Remove', onclick: () => { list.splice(j, 1); render(); } }, '✕'))),
            list.length < 3 ? h('button', { type: 'button', style: 'font-size:11px;', onclick: () => { list.push({ kind: 'number', text: '', sub: '', at: 0.3 }); render(); } }, '＋ Card') : null));
        });
        const save = (remake) => async () => { const x = await call('cards', { id: ep.id, cards: rows, remake }); say(x); if (x.ok && remake && o.refresh) o.refresh(); };
        cardsEl.append(h('div', { class: 'sd-row', style: 'margin-top:6px;' }, btn('💾 Save cards', 'btn-yt-cards-save', save(false)), btn('💾 Save & put the video together again', 'btn-yt-cards-remake', save(true)),
          r.edited ? btn('↺ Back to automatic', 'btn-yt-cards-reset', async () => { await call('cards', { id: ep.id, reset: true }); loaded = false; loadCards(); }) : null));
      };
      render();
    }
    box.append(details);
    // ✂
    const ch = o.channel || {};
    if (ep.derived_from) box.append(h('p', { class: 'yt-help', id: 'yt-x-derived' }, `✂ A Short cut from a long video (scenes ${ep.derived_from.from + 1}–${ep.derived_from.to + 1}, ${Math.round(ep.derived_from.seconds || 0)} s).`));
    else if ((ep.format || ch.format) === 'long' && (!ch.shorts_cut || ch.shorts_cut.enabled !== false)) {
      const out = h('div', { id: 'yt-x-moments' });
      const made = ep.shorts_cut && ep.shorts_cut.ids ? ep.shorts_cut.ids.length : 0;
      box.append(h('details', { id: 'yt-x-shorts-make' }, h('summary', {}, `✂ Shorts from this video${made ? ` · ${made} made` : ''}`),
        h('div', { class: 'sd-row' },
          btn('👁 Show the best moments', 'btn-yt-shorts-plan', async () => {
            out.textContent = 'Looking for the best moments…';
            const r = await call('shorts', { id: ep.id, plan: true });
            out.textContent = '';
            if (!r.ok && !(r.moments && r.moments.length)) { out.append(h('p', { class: 'yt-help' }, r.message || 'No moments found.'), problemsList(r.problems)); return; }
            out.append(problemsList(r.problems), h('ol', {}, r.moments.map((m) => h('li', {}, `${m.title} — scenes ${m.from + 1}–${m.to + 1}, ${Math.round(m.seconds)} s (from ${Math.floor(m.start / 60)}:${String(Math.round(m.start % 60)).padStart(2, '0')})`))),
              h('p', { class: 'yt-help' }, r.method === 'ai' ? 'Picked by the writer AI.' : 'Picked by plain rules (making them asks the writer AI first).'));
          }),
          btn('✂ Make the Shorts', 'btn-yt-shorts-make', async () => { const r = await call('shorts', { id: ep.id }); say(r); })),
        out, h('p', { class: 'yt-help' }, 'Made from this video\'s own narration and pictures, re-framed to 9:16. They wait here in ✔ Review — nothing is uploaded without you.')));
    }
    return box;
  }

  window.ytMediaExtras = { channelSection, reviewSection };
})();
