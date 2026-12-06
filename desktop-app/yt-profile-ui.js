'use strict';
/*
 * yt-profile-ui.js — 🪪 the channel profile page of the 📺 YouTube tab (📡 Channels → a channel → 🪪 Profile).
 *   📣 About the channel   name, tagline, the public description (📋 Copy — for YouTube Studio), niche, audience, tone, language
 *   👶 Age profile         target ages, "made for kids" (and what it changes), the rating, what to avoid
 *   🧑 The host            name, look (a made-up character), who they are, personality, how they talk, catchphrases,
 *                          never says, the voice, the pictures (⬆ upload · 🎨 from Images · 🧪 test pictures; ⭐ main)
 *   📌 Key facts           the continuity every script keeps to (＋ add, ✕ remove; warn or hold when a script goes against one)
 *   👯 Sister channels     link / unlink, what linked sisters share (host, facts)
 *   📄 Duplicate · ⬇ Export · ⬆ Import
 * Also: ✔ Review → 🪪 continuity of the episode + 🧠 "Remember this" (a key fact from the episode), and the read-only
 * summary the channel form shows (the profile is the one place those fields are edited).
 * window.ytProfileUI = { render(el, ctx), reviewSection(ep, ctx), channelSummary(channel, ctx) }
 * Talks only to window.api.yt (profile*). Text from the user or an AI is shown with textContent (never as HTML).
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
  const T = (id, val, rows, extra) => { const t = h('textarea', Object.assign({ id, rows: String(rows || 3) }, extra || {})); t.value = val || ''; return t; };
  const S = (id, opts, val) => h('select', { id }, opts.map(([k, l]) => h('option', { value: k, selected: String(val) === String(k) }, l)));
  const btn = (label, id, fn, primary) => h('button', { type: 'button', id, class: primary ? 'primary' : null, onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } finally { b.disabled = false; } } }, label);
  const lines = (t) => String(t || '').split('\n').map((x) => x.trim()).filter(Boolean);
  const RATINGS = [['kids', 'Children (under 13)'], ['teens', 'Teens (13–17)'], ['general', 'Everyone'], ['adults', 'Adults (18+)']];
  const RELATIONS = [['language', '🌍 Same channel, another language'], ['spinoff', '🌱 Spin-off'], ['other', '🔗 Related']];
  const SHARE = [['own', 'Own (each channel its own)'], ['shared', 'Shared with the linked sisters']];
  const counter = (input, max) => { const c = h('span', { class: 'yt-help', style: 'font-size:11px;' }); const upd = () => { c.textContent = `${input.value.length} / ${max}`; c.dataset.tone = input.value.length > max ? 'warning' : ''; }; input.addEventListener('input', upd); upd(); return c; };
  function readFile(file, as) {
    return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error || new Error('read failed')); if (as === 'text') r.readAsText(file); else r.readAsDataURL(file); });
  }
  async function copyText(text) {
    try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; } } catch (_) {}
    try { const t = h('textarea', { style: 'position:fixed;left:-9999px;' }); t.value = text; document.body.append(t); t.select(); const ok = document.execCommand && document.execCommand('copy'); t.remove(); return !!ok; } catch (_) { return false; }
  }

  // ------------------------------------------------------------ the page
  async function render(el, ctx = {}) {
    const say = ctx.say || (() => {});
    el.textContent = '';
    el.append(h('p', { class: 'yt-help' }, 'Loading the profile…'));
    const r = await call('profile', { channel_id: ctx.channelId });
    el.textContent = '';
    if (!r.ok) { el.append(h('p', { class: 'yt-help', 'data-tone': 'warning' }, r.message || 'The profile could not be read.'), ctx.back ? h('button', { type: 'button', id: 'yt-pf-back', onclick: () => ctx.back() }, '← Channel settings') : null); return; }
    draw(el, r, ctx, say);
  }
  function draw(el, p, ctx, say) {
    el.textContent = '';
    const again = async (res) => { if (res && res.profile) { if (ctx.reload) await ctx.reload(); draw(el, res.profile, ctx, say); } };
    const channels = (ctx.channels || []).filter((c) => c.id !== p.channel_id);
    // 📣
    const a = { name: I('yt-pf-name', p.name, { maxlength: '100' }), tagline: I('yt-pf-tagline', p.about.tagline, { maxlength: String(p.limits.tagline), placeholder: 'one line: what the channel is, e.g. "Ocean facts in 60 seconds"' }),
      desc: T('yt-pf-desc', p.about.description, 6, { maxlength: String(p.limits.description), placeholder: 'What viewers read on the channel\'s About page: what it is about, how often new videos come, who it is for.' }),
      niche: I('yt-pf-niche', p.niche), audience: I('yt-pf-audience', p.audience, { placeholder: 'who watches, e.g. curious kids and their parents' }), tone: I('yt-pf-tone', p.tone, { placeholder: 'e.g. warm, playful, never scary' }),
      language: I('yt-pf-lang', p.language, { maxlength: '12', placeholder: 'en, fr, pt-BR …' }) };
    const aboutCard = h('div', { class: 'sd-card', id: 'yt-pf-about' }, h('h3', { style: 'margin:0 0 6px;' }, '📣 About the channel'),
      h('div', { class: 'yt-form' }, field('Channel name', a.name), field('Tagline', a.tagline), field('Channel description (YouTube\'s About text)', a.desc, true),
        h('div', { class: 'yt-wide sd-row' }, counter(a.desc, p.limits.description), btn('📋 Copy the description', 'yt-pf-copy-desc', async () => { const ok = await copyText(a.desc.value); say({ ok }, ok ? 'Copied — paste it in YouTube Studio → Customization → Basic info → Description.' : 'Copying did not work here — select the text and press Ctrl+C.'); })),
        field('Niche', a.niche), field('Audience', a.audience), field('Tone', a.tone), field('Language', a.language)),
      h('p', { class: 'yt-help' }, p.notes[0]));
    // 👶
    const g = { min: I('yt-pf-age-min', p.about.age_min || '', { type: 'number', min: '1', max: '120', placeholder: 'from' }), max: I('yt-pf-age-max', p.about.age_max || '', { type: 'number', min: '1', max: '120', placeholder: 'to' }),
      kids: h('input', { type: 'checkbox', id: 'yt-pf-kids', checked: p.made_for_kids }), rating: S('yt-pf-rating', RATINGS, p.about.rating), avoid: T('yt-pf-avoid', (p.about.avoid || []).join('\n'), 4, { placeholder: 'one per line — never in a script or a picture' }) };
    const ageCard = h('div', { class: 'sd-card', id: 'yt-pf-age' }, h('h3', { style: 'margin:0 0 6px;' }, '👶 Age profile'),
      h('div', { class: 'yt-form' }, field('Viewers aged from', g.min), field('to', g.max), field('Content rating', g.rating), h('label', { title: 'YouTube (and the COPPA law) require it for videos made for children' }, g.kids, ' Made for kids'),
        field('What to avoid for this age (one per line)', g.avoid, true),
        h('div', { class: 'yt-wide sd-row' }, btn('💡 Suggest for this rating', 'yt-pf-avoid-suggest', async () => { const s = ((p.age.avoid_by_rating || {})[g.rating.value] || p.age.avoid_suggested || []); const cur = lines(g.avoid.value); g.avoid.value = [...new Set(cur.concat(s))].join('\n'); }))),
      p.age.notes.length ? h('ul', { class: 'yt-checks', id: 'yt-pf-age-notes' }, p.age.notes.map((n) => h('li', { 'data-tone': 'warning', 'data-code': n.code }, `⚠ ${n.text}`))) : null,
      h('details', { id: 'yt-pf-kids-effects' }, h('summary', {}, 'What "made for kids" changes on YouTube'), h('ul', {}, p.age.kids_effects.map((t) => h('li', {}, t)))));
    // 🧑
    const ho = p.host;
    const hs = { name: I('yt-pf-host-name', ho.name, { maxlength: '60', placeholder: 'e.g. Captain Nova' }), look: T('yt-pf-host-look', ho.look, 2, { placeholder: 'a made-up character: e.g. a friendly cartoon octopus with round glasses and a yellow scarf' }),
      who: T('yt-pf-host-who', ho.who, 2, { placeholder: 'who they are, their story in a few lines' }), personality: I('yt-pf-host-personality', ho.personality, { placeholder: 'e.g. curious, kind, a little clumsy' }),
      speech: I('yt-pf-host-speech', ho.speech, { placeholder: 'how they talk, e.g. short sentences, asks the viewer questions' }),
      catch: T('yt-pf-host-catch', (ho.catchphrases || []).join('\n'), 2, { placeholder: 'one per line' }), never: T('yt-pf-host-never', (ho.never_says || []).join('\n'), 2, { placeholder: 'one per line — the review flags a script that says it' }),
      voice: I('yt-pf-voice', p.voice, { list: 'yt-pf-voices', placeholder: 'a voice from 🔊 Better voices (empty = the default)' }) };
    const voices = h('datalist', { id: 'yt-pf-voices' });
    (async () => { try { const v = window.api && typeof window.api.voicePiperVoices === 'function' ? await window.api.voicePiperVoices() : null; for (const n of ((v && v.voices) || []).slice(0, 200)) voices.append(h('option', { value: typeof n === 'string' ? n : (n && (n.id || n.name)) || '' })); } catch (_) {} })();
    const picOut = h('div', { id: 'yt-pf-pic-out' });
    const pics = h('div', { class: 'yt-thumbs', id: 'yt-pf-pics' }, ho.images.length ? ho.images.map((m) => h('div', { 'data-image': m.id, style: 'display:inline-block;margin:0 8px 8px 0;text-align:center;' },
      m.url ? h('img', { src: m.url, alt: m.main ? 'The host — main reference picture' : 'The host', style: `max-width:150px;display:block;border:2px solid ${m.main ? '#e0b84a' : 'transparent'};border-radius:6px;` }) : h('div', { class: 'yt-help' }, '(file missing)'),
      m.main ? h('span', { class: 'yt-chip' }, '⭐ Main reference') : btn('⭐ Make main', null, async () => { const x = await call('profileImage', { channel_id: p.channel_id, main: m.id }); say(x); again(x); }),
      btn('✕', null, async () => { if (!confirm('Remove this host picture from the channel folder?')) return; const x = await call('profileImage', { channel_id: p.channel_id, remove: m.id }); say(x); again(x); }))) : h('p', { class: 'yt-help' }, 'No host picture yet — upload one, pick one from 🎨 Images, or make 🧪 test pictures.'));
    const upload = h('input', { type: 'file', id: 'yt-pf-upload', accept: 'image/png,image/jpeg,image/webp', style: 'max-width:220px;', onchange: async (e) => {
      const f = e.target.files && e.target.files[0]; if (!f) return;
      if (f.size > 12 * 1024 * 1024) { say({ ok: false, message: 'That picture is over 12 MB.' }); return; }
      let data; try { data = await readFile(f, 'data'); } catch (_) { say({ ok: false, message: 'The picture could not be read.' }); return; }
      const x = await call('profileImage', { channel_id: p.channel_id, add: { data, kind: 'upload' } }); say(x); again(x);
    } });
    const galleryBtn = btn('🎨 From 🎨 Images', 'yt-pf-gallery', async () => {
      picOut.textContent = 'Loading the 🎨 Images gallery…';
      let g2 = null; try { g2 = window.api && window.api.sd && typeof window.api.sd.gallery === 'function' ? await window.api.sd.gallery(40) : null; } catch (_) {}
      picOut.textContent = '';
      const items = (g2 && g2.items) || [];
      if (!items.length) { picOut.append(h('p', { class: 'yt-help' }, 'No pictures in the 🎨 Images gallery yet.')); return; }
      picOut.append(h('p', { class: 'yt-help' }, 'Pick the host:'), h('div', { class: 'yt-thumbs', id: 'yt-pf-gallery-list' }, items.map((it) => h('button', { type: 'button', title: 'Use this picture', style: 'padding:2px;', onclick: async () => {
        const x = await call('profileImage', { channel_id: p.channel_id, add: { from: it.path, kind: 'gallery' } }); say(x); again(x);
      } }, h('img', { src: it.url, alt: 'Gallery picture', style: 'max-width:110px;display:block;' })))));
    });
    const testBtn = btn('🧪 Test pictures', 'yt-pf-test', async () => {
      picOut.textContent = 'Making two test pictures (🎨 Stable Diffusion) — save the host\'s look first…';
      const x = await call('profileImage', { channel_id: p.channel_id, test: true });
      picOut.textContent = '';
      if (!x.ok) { picOut.append(h('p', { class: 'yt-help', 'data-tone': 'warning' }, x.message || 'The test pictures could not be made.')); return; }
      picOut.append(h('p', { class: 'yt-help' }, x.message || ''), h('div', { class: 'yt-thumbs' }, (x.paths || []).map((f, i) => h('div', { style: 'display:inline-block;margin-right:8px;' }, h('img', { src: x.urls[i], alt: `Host test ${i + 1}`, style: 'max-width:160px;display:block;' }),
        btn('✔ Keep as the main picture', null, async () => { const y = await call('profileImage', { channel_id: p.channel_id, add: { from: f, kind: 'test', main: true } }); say(y); again(y); })))));
    });
    const shareHost = S('yt-pf-share-host', SHARE, p.share.host);
    const hostCard = h('div', { class: 'sd-card', id: 'yt-pf-host' }, h('h3', { style: 'margin:0 0 6px;' }, '🧑 The host'),
      // 🧑‍🎨 pick one of the user's avatars as the host (av-ytpick.js; null without the Avatars part)
      window.AvYtPick ? window.AvYtPick.mount({ channelId: p.channel_id, say, reload: async () => { const x = await call('profile', { channel_id: p.channel_id }); if (x.ok) again({ profile: x }); } }) : null,
      h('div', { class: 'yt-form' }, field('Name', hs.name), field('Voice (the narration voice)', hs.voice), voices, field('Look (what the pictures show)', hs.look, true), field('Who they are', hs.who, true),
        field('Personality', hs.personality), field('How they talk', hs.speech), field('Catchphrases (one per line)', hs.catch), field('Never says (one per line)', hs.never)),
      h('div', { class: 'sd-l', style: 'margin-top:8px;' }, 'Host pictures (kept in the channel folder — the ⭐ main one is the reference every host picture and thumbnail starts from)'), pics,
      h('div', { class: 'sd-row' }, h('label', { class: 'sd-l', for: 'yt-pf-upload' }, '⬆ Upload'), upload, galleryBtn, testBtn), picOut,
      ho.problems && ho.problems.length ? h('ul', { class: 'yt-checks' }, ho.problems.map((x) => h('li', { 'data-tone': 'warning' }, `⚠ ${x.message}`))) : null,
      h('p', { class: 'yt-help' }, `${p.notes[1]} Where and how often the host appears, the 🎨 character lock and animation: 📡 Channels → 🧑 Recurring host.`));
    // 📌
    const kinds = Object.entries(p.fact_kinds || {});
    const fText = I('yt-pf-fact-text', '', { maxlength: '300', placeholder: 'e.g. Captain Nova grew up on a lighthouse with her cat Biscuit' });
    const fKind = S('yt-pf-fact-kind', kinds, 'backstory');
    const continuity = S('yt-pf-continuity', [['warn', '⚠ Warn me in ✔ Review'], ['block', '✖ Hold it — it cannot be approved until fixed']], p.continuity);
    const shareFacts = S('yt-pf-share-facts', SHARE, p.share.facts);
    const factsCard = h('div', { class: 'sd-card', id: 'yt-pf-facts' }, h('h3', { style: 'margin:0 0 6px;' }, `📌 Key facts (${p.facts.length})`),
      h('p', { class: 'yt-help' }, 'What this channel must always get right: the host\'s backstory, recurring names, the channel\'s rules, running jokes, what earlier episodes said. Every script prompt gets them, and the review flags a script that goes against one.'),
      h('ol', { id: 'yt-pf-fact-list' }, p.facts.map((f) => h('li', { 'data-fact': f.id }, h('span', { class: 'yt-chip' }, (p.fact_kinds || {})[f.kind] || f.kind), ' ', h('span', {}, f.text), f.episode_id ? h('span', { class: 'yt-help' }, ` (from ${f.episode_id})`) : null, ' ',
        btn('✕', null, async () => { const x = await call('profileFact', { channel_id: p.channel_id, fact_id: f.id, remove: true }); say(x); again(x); })))),
      h('div', { class: 'sd-row' }, fKind, h('span', { style: 'flex:1 1 260px;' }, fText), btn('＋ Add', 'yt-pf-fact-add', async () => {
        if (!fText.value.trim()) { say({ ok: false, message: 'Write the fact first.' }); return; }
        const x = await call('profileFact', { channel_id: p.channel_id, add: { text: fText.value, kind: fKind.value } }); say(x); again(x);
      })),
      h('div', { class: 'yt-form', style: 'margin-top:6px;' }, field('When a script goes against a key fact', continuity), field('Key facts with sister channels', shareFacts)));
    // 👯
    const sisCh = S('yt-pf-sis-ch', [['', '— pick a channel —']].concat(channels.map((c) => [c.id, `${c.name} (${c.language})`])), '');
    const sisRel = S('yt-pf-sis-rel', RELATIONS, 'language');
    const sisLang = I('yt-pf-sis-lang', '', { maxlength: '12', placeholder: 'its language (empty = the channel\'s)', style: 'max-width:200px;' });
    const sistersCard = h('div', { class: 'sd-card', id: 'yt-pf-sisters' }, h('h3', { style: 'margin:0 0 6px;' }, '👯 Sister channels'),
      p.sisters.length ? h('ul', { id: 'yt-pf-sis-list' }, p.sisters.map((s) => h('li', { 'data-sister': s.channel_id }, `${s.name}${s.language ? ` (${s.language})` : ''} — ${(RELATIONS.find((x) => x[0] === s.relation) || [0, s.relation])[1]}${s.lang ? ` · ${s.lang}` : ''} `,
        ctx.open && s.exists ? h('button', { type: 'button', onclick: () => ctx.open(s.channel_id) }, '🪪 Open') : null,
        btn('✕ Unlink', null, async () => { const x = await call('profileSister', { channel_id: p.channel_id, sister_id: s.channel_id, unlink: true }); say(x); again(x); })))) : h('p', { class: 'yt-help' }, 'No sister channels. Link a language version or a spin-off; a language sister gets the 🌍 re-voiced copies.'),
      channels.length ? h('div', { class: 'sd-row' }, sisCh, sisRel, sisLang, btn('＋ Link', 'yt-pf-sis-add', async () => {
        if (!sisCh.value) { say({ ok: false, message: 'Pick the channel to link.' }); return; }
        const x = await call('profileSister', { channel_id: p.channel_id, sister_id: sisCh.value, relation: sisRel.value, lang: sisLang.value.trim() || undefined }); say(x); again(x);
      })) : h('p', { class: 'yt-help' }, 'Make another channel first (or 📄 Duplicate this one).'),
      h('div', { class: 'yt-form', style: 'margin-top:6px;' }, field('The host with sister channels', shareHost)),
      p.shared_with.host.length || p.shared_with.facts.length ? h('p', { class: 'yt-help', id: 'yt-pf-shared-with' }, [p.shared_with.host.length ? `The host is shared with ${p.shared_with.host.join(', ')}.` : '', p.shared_with.facts.length ? ` The key facts are shared with ${p.shared_with.facts.join(', ')}.` : ''].join('')) : null,
      h('p', { class: 'yt-help' }, '"Shared" copies the host (name, look, who they are, how they talk, pictures — not the voice: a language sister needs its own) or the key facts to every linked sister that shares them too. "Own" keeps them separate.'));
    // the page
    const read = () => ({
      channel_id: p.channel_id, name: a.name.value, niche: a.niche.value, audience: a.audience.value, tone: a.tone.value, language: a.language.value.trim() || p.language, voice: hs.voice.value.trim(), made_for_kids: g.kids.checked,
      about: { tagline: a.tagline.value, description: a.desc.value, age_min: Number(g.min.value) || 0, age_max: Number(g.max.value) || 0, rating: g.rating.value, avoid: lines(g.avoid.value) },
      host: { name: hs.name.value, look: hs.look.value, who: hs.who.value, personality: hs.personality.value, speech: hs.speech.value, catchphrases: lines(hs.catch.value), never_says: lines(hs.never.value) },
      share: { host: shareHost.value, facts: shareFacts.value }, continuity: continuity.value,
    });
    const save = btn('💾 Save profile', 'yt-pf-save', async () => { const x = await call('profileSave', read()); say(x); again(x); }, true);
    const importIn = h('input', { type: 'file', id: 'yt-pf-import', accept: '.json,application/json', style: 'max-width:200px;', onchange: async (e) => {
      const f = e.target.files && e.target.files[0]; if (!f) return;
      let json; try { json = await readFile(f, 'text'); } catch (_) { say({ ok: false, message: 'The file could not be read.' }); return; }
      const x = await call('profileCopy', { action: 'import', json }); say(x);
      if (x.ok && x.channel) { if (ctx.reload) await ctx.reload(); if (ctx.open) ctx.open(x.channel.id); }
    } });
    el.append(
      h('div', { class: 'sd-row', id: 'yt-profile-bar', style: 'margin-bottom:8px;align-items:center;' }, h('h2', { style: 'margin:0;flex:1 1 auto;font-size:17px;' }, `🪪 Profile — ${p.name}`),
        ctx.back ? h('button', { type: 'button', id: 'yt-pf-back', onclick: () => ctx.back() }, '← Channel settings') : null,
        btn('📄 Duplicate', 'yt-pf-dup', async () => {
          const name = window.prompt ? window.prompt('Name of the new channel:', `${p.name} (copy)`) : `${p.name} (copy)`; if (name == null) return;
          const x = await call('profileCopy', { channel_id: p.channel_id, action: 'duplicate', name }); say(x);
          if (x.ok && x.channel) { if (ctx.reload) await ctx.reload(); if (ctx.open) ctx.open(x.channel.id); }
        }),
        btn('⬇ Export', 'yt-pf-export', async () => { const x = await call('profileCopy', { channel_id: p.channel_id, action: 'export' }); say(x); }),
        h('label', { class: 'sd-l', for: 'yt-pf-import', style: 'margin:0;' }, '⬆ Import'), importIn),
      h('div', { id: 'yt-profile-page', 'data-channel': p.channel_id }, aboutCard, ageCard, hostCard, h('div', { class: 'sd-row', style: 'margin:8px 0;' }, save, h('span', { class: 'yt-help' }, 'Saves About, Age, the host and what sisters share. Facts, sisters and pictures are kept as soon as you add them.')), factsCard, sistersCard));
  }

  // ------------------------------------------------------------ ✔ Review: continuity + 🧠 Remember this
  function reviewSection(ep, ctx = {}) {
    const say = ctx.say || (() => {});
    const c = ep.continuity || null;
    const items = (c && c.items) || [];
    const text = I('yt-pf-remember-text', '', { maxlength: '300', placeholder: 'a fact from this episode to keep (select words in the script, then ✂)' });
    const kind = S('yt-pf-remember-kind', [['said', 'Said in an episode'], ['name', 'Recurring name'], ['backstory', 'Backstory'], ['joke', 'Running joke'], ['rule', 'Channel rule'], ['other', 'Other']], 'said');
    return h('details', { id: 'yt-pf-review', open: items.length ? true : null },
      h('summary', {}, c && c.facts != null ? `🪪 Continuity: ${items.length ? `${items.length} thing${items.length === 1 ? '' : 's'} go${items.length === 1 ? 'es' : ''} against the key facts` : `✔ nothing goes against the ${c.facts} key fact${c.facts === 1 ? '' : 's'}`}` : '🪪 Continuity & 🧠 remember'),
      items.length ? h('ul', { class: 'yt-checks', id: 'yt-pf-contradictions' }, items.map((x) => h('li', { 'data-tone': 'warning' }, `⚠ “${x.says}” — ${x.code === 'HOST_NEVER_SAYS' ? x.fact : `goes against: ${x.fact}`}${Number.isInteger(x.scene) ? ` (scene ${x.scene + 1})` : ''}${x.by === 'rules' ? '' : ` · found by ${x.by}`}`))) : null,
      h('div', { class: 'sd-row' }, kind, h('span', { style: 'flex:1 1 240px;' }, text),
        btn('✂ Use the selected words', 'yt-pf-use-sel', async () => { const s = String((window.getSelection && window.getSelection()) || '').trim(); if (s) text.value = s.slice(0, 300); }),
        btn('🧠 Remember this', 'yt-pf-remember', async () => {
          if (!text.value.trim()) { say({ ok: false, message: 'Write (or select) the fact to remember.' }); return; }
          const x = await call('profileFact', { channel_id: ep.channel_id, add: { text: text.value, kind: kind.value, episode_id: ep.id } }); say(x);
          if (x.ok) text.value = '';
        })),
      h('p', { class: 'yt-help' }, 'Remembered facts go to the channel\'s 🪪 Profile → 📌 Key facts: every new script keeps to them.'));
  }

  // ------------------------------------------------------------ 📡 the channel form: the profile's fields, read-only
  function channelSummary(c, ctx = {}) {
    const row = (k, v) => h('div', {}, h('span', { class: 'sd-l', style: 'display:inline;' }, `${k}: `), h('span', {}, v || '—'));
    return h('div', { class: 'yt-wide sd-card', id: 'yt-ch-profile-summary', style: 'margin:0;' },
      h('div', { class: 'sd-row', style: 'align-items:center;' }, h('strong', { style: 'flex:1 1 auto;' }, '🪪 From the profile'), h('button', { type: 'button', id: 'btn-yt-ch-profile', class: 'primary', onclick: () => ctx.open && ctx.open(c.id) }, '🪪 Profile')),
      row('Niche', c.niche), row('Audience', c.audience), row('Tone', c.tone), row('Language', c.language), row('Voice', c.voice), row('Made for kids', c.made_for_kids ? 'yes' : 'no'),
      h('p', { class: 'yt-help', style: 'margin:4px 0 0;' }, 'The name, niche, audience, tone, language, voice, age profile, the host, the key facts and the sister channels are edited in 🪪 Profile.'));
  }

  window.ytProfileUI = { render, reviewSection, channelSummary };
})();
