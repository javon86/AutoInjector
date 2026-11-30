'use strict';
/*
 * yt-content-ui.js — the 📺 tab's parts for the content features (the engine is yt-content.js in main):
 *   ✔ Review       🔎 the fact check (each claim ✔ / ✖ / ? with its source; correct one; check again) and what kind
 *                  of episode it is (🧩 Part N of M · 📖 story episode · ⚖ debate · ♻ remix)
 *   📡 Channels    "🧩 Content" settings per channel: facts, series, pronunciation, story, debate, remix
 *   🧩 Series & more  make a series, a debate, a remix of your best video; the story bible; try the pronunciation
 * yt-studio.js calls window.ytContentUI with its own helpers (kit: h, field, call, say, refresh, st …).
 * Every text the user or an AI wrote is shown with textContent (never as HTML); links are opened only when they
 * are http(s).
 */
(function () {
  const SITES = [['claude', 'Claude'], ['chatgpt', 'ChatGPT'], ['gemini', 'Gemini']];
  const LABEL = { claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini' };
  const CHECKERS = [['auto', 'Automatic (a pane that can browse, not the writer)'], ['claude', 'Claude pane'], ['chatgpt', 'ChatGPT pane'], ['gemini', 'Gemini pane'], ['local', '🎩 Alfred\'s local AI (can\'t browse)']];
  const VERDICT = { supported: ['✔', 'supported'], unsupported: ['✖', 'no source backs it'], unsure: ['?', 'not confirmed'] };
  const yt = () => (window.api && window.api.yt) || null;
  async function ask(fn, req) {
    const a = yt();
    if (!a || typeof a[fn] !== 'function') return { ok: false, error: 'NO_API', message: 'This part of the app is not available (restart AutoInjector).' };
    try { return (await a[fn](req || {})) || { ok: false }; } catch (e) { return { ok: false, error: 'ERROR', message: String((e && e.message) || e) }; }
  }
  function openLink(u) { if (!/^https?:\/\//i.test(String(u || ''))) return; try { if (window.api && window.api.openExternal) window.api.openExternal(u); else window.open(u); } catch (_) {} }
  const defaults = () => ({
    facts: { on: true, sources_in_description: true, verify_links: true, block_unsupported: false, checker: 'auto' },
    series: { on: true, part_in_title: true, end_card: true, auto_playlist: true },
    pronunciation: { on: true, words: [] },
    story: { on: false, title: '', premise: '', characters: '', setting: '', rules: '', akowe_project: '', akowe_branch: 'main' },
    debate: { on: false, side_a: 'claude', side_b: 'chatgpt', judge: 'gemini', voice_a: '', voice_b: '', voice_judge: '', rounds: 2 },
    remix: { on: true, short_channel_id: '', link_back: true },
  });
  function cfgOf(ch) { const d = defaults(); const c = (ch && ch.content) || {}; for (const k of Object.keys(d)) d[k] = Object.assign(d[k], c[k] || {}); return d; }

  // ------------------------------------------------------------ ✔ Review: kind + 🔎 facts
  function kindLine(ep, kit) {
    const { h } = kit;
    if (ep.series) return h('p', { class: 'yt-help', id: 'yt-rv-kind' }, `🧩 Part ${ep.series.part} of ${ep.series.of} of “${ep.series.title}”${ep.series.end_card ? ` · end card: “${ep.series.end_card}”` : ''} · YouTube's clickable end screens have no API — add one in YouTube Studio if you want it.`);
    if (ep.story) return h('p', { class: 'yt-help', id: 'yt-rv-kind' }, `📖 Story episode ${ep.story.no}${ep.story.cliffhanger ? ` · ends on: “${ep.story.cliffhanger}”` : ''}`);
    if (ep.debate) return h('p', { class: 'yt-help', id: 'yt-rv-kind' }, `⚖ Debate: ${LABEL[ep.debate.a] || ep.debate.a} for, ${LABEL[ep.debate.b] || ep.debate.b} against, ${LABEL[ep.debate.judge] || ep.debate.judge} judged${ep.debate.winner ? ` — ${ep.debate.winner === 'draw' ? 'a draw' : `${ep.debate.winner.toUpperCase()} won`}` : ''}.`);
    if (ep.remix) return h('p', { class: 'yt-help', id: 'yt-rv-kind' }, `♻ ${ep.remix.mode === 'part2' ? 'A Part 2 of' : 'A Short of'} “${ep.remix.source_title}”`);
    return null;
  }
  function factsBox(ep, kit) {
    const { h, say } = kit;
    const f = ep.facts;
    const box = h('details', { id: 'yt-rv-facts', open: f && (f.error || f.stale || (f.claims || []).some((c) => c.verdict !== 'supported')) ? true : null });
    const c = (f && f.counts) || { supported: 0, unsupported: 0, unsure: 0 };
    box.append(h('summary', {}, !f ? '🔎 Facts: not checked' : f.error ? `🔎 Facts: not checked — ${f.message || f.error}` : `🔎 Facts: ${c.supported} with a source · ${c.unsupported} without · ${c.unsure} to check${f.stale ? ' · ⚠ the script changed since' : ''}`));
    const reload = async (r) => { say(r, r && r.ok ? 'Saved.' : null); if (r && r.ok && kit.renderReview) kit.renderReview(); };
    const recheck = h('button', { type: 'button', id: 'btn-yt-facts-recheck', onclick: async (e) => { e.currentTarget.disabled = true; kit.say({ ok: true }, 'Checking the facts — this asks an AI and opens the source links…'); await reload(await ask('facts', { id: ep.id, recheck: true })); } }, '🔎 Check the facts again');
    if (f && (f.claims || []).length) {
      const list = h('ol', { class: 'yt-claims' });
      f.claims.forEach((cl, i) => {
        const v = VERDICT[cl.verdict] || VERDICT.unsure;
        const li = h('li', { 'data-verdict': cl.verdict, 'data-index': String(i) },
          h('span', { title: v[1] }, `${v[0]} `), h('span', {}, cl.claim),
          cl.url ? h('div', { class: 'yt-help' }, `${cl.source_title ? `${cl.source_title} — ` : ''}`, h('a', { href: '#', onclick: (e) => { e.preventDefault(); openLink(cl.url); } }, cl.url), cl.link === 'dead' ? ' (the link does not open)' : cl.link === 'unreachable' ? ' (could not reach it)' : '') : null,
          cl.note ? h('div', { class: 'yt-help' }, cl.note) : null,
          h('div', { class: 'sd-row' },
            h('button', { type: 'button', 'data-act': 'supported', title: 'I checked it myself', onclick: async () => reload(await ask('facts', { id: ep.id, index: i, verdict: 'supported' })) }, '✔ It\'s right'),
            h('button', { type: 'button', 'data-act': 'unsupported', onclick: async () => reload(await ask('facts', { id: ep.id, index: i, verdict: 'unsupported' })) }, '✖ No source'),
            h('button', { type: 'button', 'data-act': 'link', onclick: async () => { const u = window.prompt('A source link for this claim (https://…):', cl.url || ''); if (u == null) return; reload(await ask('facts', { id: ep.id, index: i, url: u.trim(), verdict: u.trim() ? 'supported' : cl.verdict })); } }, '🔗 Source…'),
            h('button', { type: 'button', 'data-act': 'remove', title: 'Not a claim — take it off the list', onclick: async () => reload(await ask('facts', { id: ep.id, index: i, remove: true })) }, '🗑')));
        list.append(li);
      });
      box.append(list, h('p', { class: 'yt-help' }, 'The claims with a source are listed under “Sources:” in the description. Claims without one are flagged here; “Publish for me” waits for you while any claim is open.'));
    } else if (f && !f.error) box.append(h('p', { class: 'yt-help' }, 'No checkable claims were found.'));
    box.append(h('div', { class: 'sd-row' }, recheck));
    return box;
  }
  function reviewPanel(ep, kit) {
    const wrap = kit.h('div', { id: 'yt-rv-content' });
    const k = kindLine(ep, kit); if (k) wrap.append(k);
    if (!ep.story) wrap.append(factsBox(ep, kit));
    return wrap;
  }

  // ------------------------------------------------------------ 📡 Channels: the content settings
  function channelFields(ch, kit) {
    const { h, field } = kit;
    const c = cfgOf(ch);
    const cb = (id, on, label, title) => { const i = h('input', { type: 'checkbox', id, checked: !!on }); return { i, el: h('label', { title: title || null }, i, ` ${label}`) }; };
    const sel = (id, opts, val) => h('select', { id }, opts.map(([k, l]) => h('option', { value: k, selected: String(val) === String(k) }, l)));
    const inp = (id, val, extra) => h('input', Object.assign({ type: 'text', id, value: val == null ? '' : val }, extra || {}));
    const ta = (id, val, rows) => { const t = h('textarea', { id, rows: String(rows || 3) }); t.value = val || ''; return t; };
    const f = {
      facts_on: cb('yt-cc-facts-on', c.facts.on, '🔎 Check the facts of every script'), facts_src: cb('yt-cc-facts-src', c.facts.sources_in_description, 'Put the sources in the description'),
      facts_links: cb('yt-cc-facts-links', c.facts.verify_links, 'Open each source link to see it works'), facts_block: cb('yt-cc-facts-block', c.facts.block_unsupported, 'A claim without a source stops the approval', 'Off: it is a warning you can approve past'),
      facts_checker: sel('yt-cc-facts-checker', CHECKERS, c.facts.checker),
      series_on: cb('yt-cc-series-on', c.series.on, '🧩 Series allowed'), series_title: cb('yt-cc-series-title', c.series.part_in_title, '“(Part N of M)” in the title'),
      series_card: cb('yt-cc-series-card', c.series.end_card, 'Next-part end card text on the last scene'), series_pl: cb('yt-cc-series-pl', c.series.auto_playlist, 'One playlist per series (made on YouTube when missing)'),
      pr_on: cb('yt-cc-pr-on', c.pronunciation.on, '🗣 Use the pronunciation dictionary'),
      pr_words: ta('yt-cc-pr-words', (c.pronunciation.words || []).map((w) => `${w.word} = ${w.say}`).join('\n'), 4),
      st_on: cb('yt-cc-story-on', c.story.on, '📖 This channel tells one serialized story (each new episode is the next one, ~60 s)'),
      st_title: inp('yt-cc-story-title', c.story.title, { maxlength: '150' }), st_premise: ta('yt-cc-story-premise', c.story.premise), st_chars: ta('yt-cc-story-chars', c.story.characters),
      st_setting: ta('yt-cc-story-setting', c.story.setting, 2), st_rules: ta('yt-cc-story-rules', c.story.rules, 2), st_book: inp('yt-cc-story-book', c.story.akowe_project, { placeholder: 'an Akọwe book id (optional) — its 🗺 story map then keeps the continuity', maxlength: '80' }),
      db_on: cb('yt-cc-debate-on', c.debate.on, '⚖ Every episode of this channel is a debate'),
      db_a: sel('yt-cc-debate-a', SITES, c.debate.side_a), db_b: sel('yt-cc-debate-b', SITES, c.debate.side_b), db_j: sel('yt-cc-debate-judge', SITES, c.debate.judge),
      db_va: inp('yt-cc-debate-va', c.debate.voice_a, { placeholder: 'voice for FOR' }), db_vb: inp('yt-cc-debate-vb', c.debate.voice_b, { placeholder: 'voice for AGAINST' }), db_vj: inp('yt-cc-debate-vj', c.debate.voice_judge, { placeholder: 'voice for the judge (empty = narration voice)' }),
      db_rounds: inp('yt-cc-debate-rounds', c.debate.rounds, { type: 'number', min: '1', max: '4' }),
      rx_on: cb('yt-cc-remix-on', c.remix.on, '♻ Remixes allowed'), rx_link: cb('yt-cc-remix-link', c.remix.link_back, 'Link the remix back to the original'),
      rx_short: sel('yt-cc-remix-short', [['', 'this channel']].concat(((kit.st && kit.st.channels) || []).filter((x) => !ch || x.id !== ch.id).map((x) => [x.id, x.name])), c.remix.short_channel_id),
    };
    const el = h('details', { id: 'yt-cc', class: 'yt-wide' }, h('summary', {}, '🧩 Content: facts, series, pronunciation, story, debate, remix'),
      h('div', { class: 'yt-form' },
        f.facts_on.el, f.facts_src.el, f.facts_links.el, f.facts_block.el, field('Fact checker', f.facts_checker),
        f.series_on.el, f.series_title.el, f.series_card.el, f.series_pl.el,
        f.pr_on.el, field('Pronunciation: one per line, word = how to say it (e.g. Nguyen = win)', f.pr_words, true),
        f.st_on.el, field('Story title', f.st_title), field('Linked Akọwe book', f.st_book), field('Premise', f.st_premise, true), field('Characters (name — who they are, one per line)', f.st_chars, true), field('Setting', f.st_setting), field('Rules that never break', f.st_rules),
        f.db_on.el, field('Argues FOR', f.db_a), field('Argues AGAINST', f.db_b), field('Judges', f.db_j), field('Rounds (1–4)', f.db_rounds), field('FOR voice', f.db_va), field('AGAINST voice', f.db_vb), field('Judge voice', f.db_vj),
        f.rx_on.el, f.rx_link.el, field('Shorts remixes go to', f.rx_short)),
      h('p', { class: 'yt-help' }, 'Debates use three AI panes (two argue — each answers the other — and one judges); pick two different voices from 🔊 Better voices. The voice reads the pronunciation; the captions and description keep the real spelling.'));
    const read = () => ({
      facts: { on: f.facts_on.i.checked, sources_in_description: f.facts_src.i.checked, verify_links: f.facts_links.i.checked, block_unsupported: f.facts_block.i.checked, checker: f.facts_checker.value },
      series: { on: f.series_on.i.checked, part_in_title: f.series_title.i.checked, end_card: f.series_card.i.checked, auto_playlist: f.series_pl.i.checked },
      pronunciation: { on: f.pr_on.i.checked, words: f.pr_words.value },
      story: { on: f.st_on.i.checked, title: f.st_title.value, premise: f.st_premise.value, characters: f.st_chars.value, setting: f.st_setting.value, rules: f.st_rules.value, akowe_project: f.st_book.value.trim() },
      debate: { on: f.db_on.i.checked, side_a: f.db_a.value, side_b: f.db_b.value, judge: f.db_j.value, voice_a: f.db_va.value, voice_b: f.db_vb.value, voice_judge: f.db_vj.value, rounds: Number(f.db_rounds.value) || 2 },
      remix: { on: f.rx_on.i.checked, link_back: f.rx_link.i.checked, short_channel_id: f.rx_short.value },
    });
    return { el, read };
  }

  // ------------------------------------------------------------ 🧩 Series & more
  let cur = { channel: null };
  async function render(v, kit) {
    const { h, field, say, st } = kit;
    v.textContent = '';
    if (!st.channels.length) { v.append(h('p', { class: 'yt-help' }, 'Make a channel first (📡 Channels).')); return; }
    if (!st.channels.some((c) => c.id === cur.channel)) cur.channel = st.filter || st.channels[0].id;
    const ch = st.channels.find((c) => c.id === cur.channel);
    const c = cfgOf(ch);
    const pickCh = h('select', { id: 'yt-cx-channel', 'aria-label': 'Channel', onchange: (e) => { cur.channel = e.target.value; render(v, kit); } }, st.channels.map((x) => h('option', { value: x.id, selected: x.id === cur.channel }, x.name)));
    v.append(h('div', { class: 'sd-card', style: 'margin-bottom:10px;' }, h('div', { class: 'sd-row' }, h('span', {}, 'Channel'), h('span', { style: 'flex:0 1 240px;' }, pickCh), h('span', { class: 'yt-help', style: 'flex:1 1 auto;' }, 'Turn each feature on or off per channel in 📡 Channels → 🧩 Content.'))));
    const card = (title, ...kids) => h('div', { class: 'sd-card', style: 'margin-bottom:10px;' }, h('h3', { style: 'margin:0 0 6px;' }, title), ...kids);
    const msg = (id) => h('div', { id, role: 'status', 'aria-live': 'polite', class: 'yt-help' });

    // 🧩 series
    const sr = await ask('series', { channel_id: ch.id });
    const sTitle = h('input', { type: 'text', id: 'yt-sr-title', maxlength: '90', placeholder: 'e.g. The deep sea' });
    const sTopic = h('input', { type: 'text', id: 'yt-sr-topic', maxlength: '500', placeholder: 'what it is about (optional)' });
    const sParts = h('input', { type: 'number', id: 'yt-sr-parts', min: '2', max: '12', value: '3' });
    const sTopics = h('textarea', { id: 'yt-sr-topics', rows: '3', placeholder: 'one topic per part (optional — else the AI plans them)' });
    const sMsg = msg('yt-sr-msg');
    const seriesList = h('div', { id: 'yt-series-list' }, ((sr.ok && sr.series) || []).map((s) => h('div', { class: 'yt-series', 'data-id': s.id }, h('div', {}, h('b', {}, s.title), ` · ${s.parts} parts · playlist “${s.playlist}”`),
      h('ol', {}, (s.parts_info || []).map((p) => h('li', {}, kit.chip(p.state), ' ', p.title || p.topic, p.url ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); openLink(p.url); } }, ' ▶') : ''))),
      h('button', { type: 'button', onclick: async () => { if (!confirm('Take this series off the list? Its episodes stay.')) return; say(await ask('series', { channel_id: ch.id, id: s.id, remove: true })); render(v, kit); } }, '🗑 Remove from the list'))));
    v.append(card('🧩 Series & playlists', c.series.on ? null : h('p', { class: 'yt-help' }, '⏸ Series are turned off for this channel.'), seriesList,
      h('div', { class: 'yt-form' }, field('Series title', sTitle), field('Parts', sParts), field('About', sTopic, true), field('Part topics', sTopics, true)),
      h('div', { class: 'sd-row' }, h('button', { type: 'button', class: 'primary', id: 'btn-yt-series-make', disabled: !c.series.on, onclick: async (e) => {
        const b = e.currentTarget; b.disabled = true; sMsg.textContent = 'Planning the parts…';
        const r = await ask('series', { channel_id: ch.id, create: { title: sTitle.value, topic: sTopic.value, parts: Number(sParts.value), topics: sTopics.value.split('\n').map((x) => x.trim()).filter(Boolean) } });
        b.disabled = false; sMsg.textContent = r.ok ? r.message : r.message || 'That didn\'t work.'; say(r); if (r.ok) render(v, kit);
      } }, '＋ Make the series')), sMsg,
      h('p', { class: 'yt-help' }, 'Each part knows the plan and what the earlier parts said, recaps in one line, and teases the next part. Titles get “(Part N of M)”. The next-part end card is text in the video: YouTube\'s clickable end screens and cards can\'t be set through its API.')));

    // ⚖ debate
    const dr = await ask('debate', { channel_id: ch.id });
    const pl = (dr.ok && dr.plan) || { a: c.debate.side_a, b: c.debate.side_b, judge: c.debate.judge, rounds: c.debate.rounds };
    const motion = h('input', { type: 'text', id: 'yt-db-motion', maxlength: '200', placeholder: 'the motion, e.g. Cats make better pets than dogs' });
    const dMsg = msg('yt-db-msg');
    v.append(card('⚖ Debate video', h('p', { class: 'yt-help' }, `${LABEL[pl.a]} argues for, ${LABEL[pl.b]} against, ${LABEL[pl.judge]} judges · ${pl.rounds} round${pl.rounds === 1 ? '' : 's'}. Each AI reads what the other just said (AutoInjector's AI-to-AI relay). Change who and the voices in 📡 Channels → 🧩 Content.`), dr.problem ? h('p', { class: 'yt-help' }, `⚠ ${dr.problem}`) : null,
      h('div', { class: 'sd-row' }, h('span', { style: 'flex:1 1 300px;' }, motion), h('button', { type: 'button', class: 'primary', id: 'btn-yt-debate-make', onclick: async (e) => {
        const b = e.currentTarget; b.disabled = true; const r = await ask('debate', { channel_id: ch.id, topic: motion.value.trim() }); b.disabled = false; dMsg.textContent = r.message || ''; say(r); if (r.ok) { motion.value = ''; kit.refresh(); }
      } }, '⚖ Make the debate')), dMsg));

    // ♻ remix
    const rx = await ask('remix', { channel_id: ch.id });
    const rMsg = msg('yt-rx-msg');
    const cands = (rx.ok && rx.candidates) || [];
    v.append(card('♻ Remix your best video', c.remix.on ? null : h('p', { class: 'yt-help' }, '⏸ Remixes are turned off for this channel.'),
      rx.note ? h('p', { class: 'yt-help' }, rx.note) : null,
      cands.length ? h('table', { class: 'yt-table', id: 'yt-remix-table' }, h('tbody', {}, cands.map((x) => h('tr', { 'data-id': x.id }, h('td', {}, x.title), h('td', {}, x.views == null ? '' : `${x.views} views`),
        h('td', {}, h('button', { type: 'button', 'data-mode': 'part2', disabled: !c.remix.on || !!x.remixed.part2, onclick: async () => { const r = await ask('remix', { id: x.id, mode: 'part2' }); rMsg.textContent = r.message || ''; say(r); if (r.ok) render(v, kit); } }, x.remixed.part2 ? 'Part 2 made' : '➕ Part 2'),
          h('button', { type: 'button', 'data-mode': 'short', disabled: !c.remix.on || !!x.remixed.short, onclick: async () => { const r = await ask('remix', { id: x.id, mode: 'short' }); rMsg.textContent = r.message || ''; say(r); if (r.ok) render(v, kit); } }, x.remixed.short ? 'Short made' : '📱 As a Short')))))) : h('p', { class: 'yt-help' }, 'No video of this channel is on YouTube yet.'),
      rMsg));

    // 📖 story bible
    if (c.story.on) {
      const sb = await ask('story', { channel_id: ch.id });
      const ak = sb.ok && sb.akowe;
      v.append(card(`📖 Story bible${c.story.title ? ` — ${c.story.title}` : ''}`,
        h('p', { class: 'yt-help' }, c.story.akowe_project ? (ak && ak.ok ? `Linked to the Akọwe book “${c.story.akowe_project}”: ${ak.characters.length} characters and ${ak.rules.length} fixed connections from its 🗺 story map keep the continuity.` : `⚠ ${(ak && ak.message) || 'Akọwe could not be read.'}`) : 'The channel\'s own story bible (📡 Channels → 🧩 Content → Story) plus what each episode told.'),
        h('ol', { id: 'yt-story-episodes' }, ((sb.ok && sb.episodes) || []).map((e) => {
          const sum = h('textarea', { rows: '2', 'aria-label': `Episode ${e.no} summary` }); sum.value = e.summary || '';
          const cl = h('input', { type: 'text', value: e.cliffhanger || '', 'aria-label': `Episode ${e.no} ending` });
          return h('li', { value: String(e.no) }, kit.chip(e.state), ' ', e.title || '', field('What happened', sum, true), field('How it ended', cl, true),
            h('button', { type: 'button', onclick: async () => say(await ask('story', { episode_id: e.id, summary: sum.value, cliffhanger: cl.value }), 'Saved — the next episodes follow it.') }, '💾 Save'));
        }))));
    }

    // 🗣 pronunciation
    const pText = h('input', { type: 'text', id: 'yt-pr-text', placeholder: 'type a sentence to hear how the voice will read it' });
    const pOut = h('div', { id: 'yt-pr-out', class: 'yt-help', role: 'status', 'aria-live': 'polite' });
    v.append(card('🗣 Pronunciation', h('p', { class: 'yt-help' }, `${(c.pronunciation.words || []).length} word${(c.pronunciation.words || []).length === 1 ? '' : 's'} in this channel's dictionary${c.pronunciation.on ? '' : ' (turned off)'} — edit them in 📡 Channels → 🧩 Content.`),
      h('div', { class: 'sd-row' }, h('span', { style: 'flex:1 1 300px;' }, pText), h('button', { type: 'button', id: 'btn-yt-pr-test', onclick: async () => { const r = await ask('pronounce', { channel_id: ch.id, text: pText.value }); pOut.textContent = r.ok ? `The voice reads: “${r.text}” (${r.changed} change${r.changed === 1 ? '' : 's'})` : r.message || ''; } }, '▶ Try')), pOut));
  }

  window.ytContentUI = { reviewPanel, channelFields, render, cfgOf };
})();
