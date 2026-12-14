'use strict';
/*
 * st-talk-ui.js — 🎛️ Studio: 🎙 Talk — a hands-free spoken conversation with 🎩 Alfred, like an assistant in the room.
 *
 *   🎙 Talk (Studio bar) opens the talk panel and starts: Alfred says hello OUT LOUD (the app's voice: a Piper voice
 *   when one is installed, else this PC's own voices), then LISTENS. You just speak; when you stop talking (about a
 *   second of quiet) your words are written out (the local speech engine, faster-whisper), he thinks (his brain: the
 *   local AI, an API, or a web AI — whatever 🎩 Alfred uses), ANSWERS OUT LOUD and listens again. Round and round
 *   until you say "goodbye" or press ⏹ End.
 *     • Interrupt him: start talking while he speaks (or press Space / ⏹ Stop talking) — he stops and listens.
 *     • When he wants to DO something (make the storyboard, plan a project, run it…) he says what and asks; say "yes"
 *       or "no" (or press ✔ / ✖). Nothing that changes things happens without that yes, the same as his panel.
 *     • Quick things work even before his brain is set up: "bring in a story", "read it to me", "make the
 *       storyboard" (with "nine frames", "anime"…), "play it", "stop", "make it a project", "plan it with the AIs".
 *     • ⌨ Type instead: the same conversation by typing (when there is no microphone or speech engine).
 *     • He knows what the Studio shows (the open story, its storyboard, the open project) — it goes with your words.
 *   Every word is shown with textContent (never as HTML). Nothing here logs what was said.
 *
 *   createStudioTalk({ win, doc, api, speaker, story, mic }) → { start(), end(), say(text), hear(text), state, ... }
 *     mic = { open(), level(), record(opts) → { ok, blob, mime } | { ok:false, error }, close() } (injectable for tests)
 *   In the page: window.StudioTalk.
 */
(function (root) {
  const YES = /^\s*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|go(?: ahead)?|do it|please do|please|confirm(?:ed)?|correct|right|absolutely|of course|alright|all right)\b/i;
  const NO = /^\s*(?:no|nope|nah|don'?t|do not|cancel|wait|hold on|never ?mind|not now|stop)\b/i;
  const BYE = /\b(?:good ?bye|bye(?: bye)?|stop listening|that'?s all|that is all|we'?re done|end (?:the )?(?:talk|conversation|chat)|go to sleep|thank you,? that'?s it)\b/i;
  const NUMS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, sixteen: 16, twenty: 20 };
  const LOOK_WORDS = [['anime', /\banime|manga\b/i], ['storybook', /\bstory ?book|children'?s book|picture book\b/i], ['comic', /\bcomic|graphic novel\b/i], ['watercolor', /\bwater ?colou?r\b/i], ['photo', /\bphoto|realistic|real life\b/i], ['sketch', /\bsketch|pencil|drawing\b/i], ['cinematic', /\bcinematic|film|movie\b/i]];

  /** A spoken request the Studio can do at once, without asking the AI (null = ask Alfred). */
  function quickIntent(text) {
    const t = String(text || '').toLowerCase().replace(/[.!?,]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) return null;
    if (/^(?:please )?(?:stop|quiet|be quiet|shush|hush|pause)(?: talking| reading| it| that)?(?: please)?$/.test(t)) return { kind: 'hush' };
    if (/\b(?:stop|cancel)\b.*\b(?:storyboard|pictures|frames|drawing)\b/.test(t)) return { kind: 'board-stop' };
    if (/\b(?:bring in|open|load|import|pick|choose|upload)\b.*\b(?:story|file|book|document|manuscript|pdf|word)\b/.test(t)) return { kind: 'pick' };
    if (/\b(?:read)\b.*\b(?:it|story|chapter|aloud|out loud|to me)\b/.test(t) && !/\bstoryboard\b/.test(t)) return { kind: 'read' };
    if (/\b(?:play|show|run)\b.*\b(?:sequence|storyboard|frames|it back|slideshow|animatic)\b/.test(t) || /^play(?: it)?$/.test(t)) return { kind: 'play' };
    if (/\b(?:make|create|do|draw|build|start|generate)\b.*\b(?:storyboard|frames|square pictures|shots)\b/.test(t)) {
      const m = t.match(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|sixteen|twenty)\s+(?:frames|pictures|shots|panels|images)\b/);
      const count = m ? (Number(m[1]) || NUMS[m[1]]) : null;
      const look = (LOOK_WORDS.find(([, re]) => re.test(t)) || [])[0] || null;
      return { kind: 'board', count: count ? Math.max(1, Math.min(24, count)) : null, style: look };
    }
    if (/\bplan\b.*\b(?:with|by)\b.*\b(?:ais?|three|everyone)\b/.test(t)) return { kind: 'project', plan: true };
    if (/\b(?:make|turn|create)\b.*\b(?:it|this|story)\b.*\b(?:into )?(?:a )?project\b/.test(t)) return { kind: 'project', plan: false };
    return null;
  }

  function createStudioTalk(opts) {
    const win = opts.win; const doc = opts.doc || win.document;
    const api = opts.api || {};
    const $ = (id) => doc.getElementById(id);
    const speaker = () => opts.speaker || (win.VoiceUI && win.VoiceUI.speaker) || null;
    const story = () => opts.story || win.StudioStory || null;
    const S = { on: false, phase: 'off', turns: [], card: null, idleRounds: 0, typed: false, muted: false, token: 0, lastContext: '', heardTimer: null };
    const prefs = { handsFree: true, interrupt: true };
    try { const p = JSON.parse(win.localStorage.getItem('st.talk') || '{}'); Object.assign(prefs, p); } catch (_) {}
    const savePrefs = () => { try { win.localStorage.setItem('st.talk', JSON.stringify(prefs)); } catch (_) {} };

    function h(tag, attrs, ...kids) {
      const el = doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (v == null || v === false) continue;
        if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'class') el.className = v; else el.setAttribute(k, v === true ? '' : String(v));
      }
      for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : doc.createTextNode(String(k)));
      return el;
    }
    const btn = (label, fn, attrs) => h('button', Object.assign({ type: 'button', onclick: fn }, attrs || {}), label);

    // ------------------------------------------------------------ the microphone: record one utterance (voice activity)
    const mic = opts.mic || (function browserMic() {
      const m = { stream: null, ctx: null, an: null, buf: null, floor: 0.01 };
      m.open = async () => {
        if (m.stream) return { ok: true };
        const md = win.navigator && win.navigator.mediaDevices;
        if (!md || typeof md.getUserMedia !== 'function' || typeof win.MediaRecorder !== 'function') return { ok: false, error: 'NO_MIC', message: 'This window can\'t use a microphone.' };
        try { m.stream = await md.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
        catch (e) { return { ok: false, error: 'MIC_DENIED', message: /NotFound|DevicesNotFound/.test(String(e && e.name)) ? 'No microphone was found.' : 'The microphone could not be used (blocked, or in use by another program).' }; }
        try {
          const AC = win.AudioContext || win.webkitAudioContext;
          m.ctx = new AC(); const src = m.ctx.createMediaStreamSource(m.stream);
          m.an = m.ctx.createAnalyser(); m.an.fftSize = 1024; src.connect(m.an); m.buf = new Float32Array(m.an.fftSize);
        } catch (_) { m.an = null; }
        return { ok: true };
      };
      m.level = () => { if (!m.an) return 0; m.an.getFloatTimeDomainData(m.buf); let s = 0; for (const v of m.buf) s += v * v; return Math.sqrt(s / m.buf.length); };
      m.close = () => { try { if (m.stream) m.stream.getTracks().forEach((t) => t.stop()); } catch (_) {} try { if (m.ctx) m.ctx.close(); } catch (_) {} m.stream = null; m.ctx = null; m.an = null; };
      // record until the person has spoken and then been quiet for endSilenceMs; 'SILENCE' if nobody spoke within waitMs
      m.record = ({ waitMs = 15000, endSilenceMs = 1100, maxMs = 30000, cancelled } = {}) => new Promise((resolve) => {
        if (!m.stream) return resolve({ ok: false, error: 'NO_MIC' });
        const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find((x) => win.MediaRecorder.isTypeSupported && win.MediaRecorder.isTypeSupported(x)) || '';
        let rec; try { rec = mime ? new win.MediaRecorder(m.stream, { mimeType: mime }) : new win.MediaRecorder(m.stream); } catch (_) { return resolve({ ok: false, error: 'NO_MIC' }); }
        const chunks = []; rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
        const t0 = Date.now(); let voiceMs = 0; let lastVoice = 0; let started = false; let done = false;
        const finish = (r) => { if (done) return; done = true; win.clearInterval(timer); rec.onstop = () => resolve(r.ok ? Object.assign(r, { blob: new win.Blob(chunks, { type: mime || 'audio/webm' }), mime: (mime || 'audio/webm').split(';')[0] }) : r); try { rec.stop(); } catch (_) { resolve(r); } };
        const timer = win.setInterval(() => {
          if (cancelled && cancelled()) return finish({ ok: false, error: 'CANCELLED' });
          const lv = m.level(); const now = Date.now();
          const loud = lv > Math.max(0.018, m.floor * 3.2);
          if (!loud && !started) m.floor = m.floor * 0.95 + lv * 0.05;
          if (loud) { voiceMs += 50; lastVoice = now; if (voiceMs >= 200) started = true; } else if (!started) voiceMs = Math.max(0, voiceMs - 25);
          if (started && now - lastVoice > endSilenceMs) return finish({ ok: true, ms: now - t0 });
          if (!started && now - t0 > waitMs) return finish({ ok: false, error: 'SILENCE' });
          if (now - t0 > maxMs) return finish({ ok: true, ms: now - t0, long: true });
        }, 50);
        try { rec.start(250); } catch (_) { finish({ ok: false, error: 'NO_MIC' }); }
      });
      // during his speech: true once the person talks over him for ~350 ms (louder than his voice leaking in)
      m.bargeIn = (cancelled) => new Promise((resolve) => {
        let loudMs = 0;
        const t = win.setInterval(() => {
          if (cancelled()) { win.clearInterval(t); return resolve(false); }
          const lv = m.level();
          if (lv > Math.max(0.07, m.floor * 7)) loudMs += 50; else loudMs = Math.max(0, loudMs - 50);
          if (loudMs >= 350) { win.clearInterval(t); resolve(true); }
        }, 50);
      });
      return m;
    })();

    async function toBase64(blob) {
      const buf = new Uint8Array(await blob.arrayBuffer());
      let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      return win.btoa(bin);
    }

    // ------------------------------------------------------------ the panel
    function build() {
      if ($('st-talk')) return;
      const panel = h('section', { id: 'st-talk', role: 'dialog', 'aria-label': 'Talk with Alfred', hidden: true },
        h('div', { class: 'stt-head' },
          h('div', { class: 'stt-orb', id: 'stt-orb', 'data-phase': 'off', 'aria-hidden': 'true' }),
          h('div', { class: 'stt-who' }, h('div', { class: 'stt-name' }, '🎩 Alfred'), h('div', { id: 'stt-phase', role: 'status', 'aria-live': 'polite' }, 'Off')),
          btn('✕', () => end(), { id: 'btn-stt-close', 'aria-label': 'End the conversation and close', title: 'End and close (Esc twice)' })),
        h('div', { id: 'stt-log', 'aria-live': 'polite', 'aria-label': 'What was said' }),
        h('div', { id: 'stt-card', hidden: true }),
        h('form', { id: 'stt-type', class: 'stt-row', onsubmit: (e) => { e.preventDefault(); const i = $('stt-input'); const t = i.value.trim(); if (t) { i.value = ''; hear(t, { typed: true }); } } },
          h('input', { id: 'stt-input', type: 'text', maxlength: '2000', 'aria-label': 'Type to Alfred', placeholder: 'Or type here and press Enter…', autocomplete: 'off' }),
          btn('➤', null, { type: 'submit', id: 'btn-stt-send', 'aria-label': 'Send' })),
        h('div', { class: 'stt-row' },
          btn('🔇 Mute mic', toggleMute, { id: 'btn-stt-mute', 'aria-pressed': 'false', title: 'Stop listening for a while (he still answers what you type)' }),
          btn('⏹ Stop talking', hush, { id: 'btn-stt-hush', title: 'Make him stop talking now (or press Space, or just start talking)' }),
          btn('⏹ End', () => end(), { id: 'btn-stt-end', title: 'End the conversation' })),
        h('details', { class: 'stt-set' }, h('summary', {}, '⚙ How he listens'),
          h('label', {}, h('input', { type: 'checkbox', id: 'stt-handsfree', checked: prefs.handsFree, onchange: (e) => { prefs.handsFree = e.target.checked; savePrefs(); } }), ' Hands-free: listen again after each answer'),
          h('label', {}, h('input', { type: 'checkbox', id: 'stt-interrupt', checked: prefs.interrupt, onchange: (e) => { prefs.interrupt = e.target.checked; savePrefs(); } }), ' I can interrupt him by talking (best with headphones)'),
          h('div', { class: 'stt-small' }, 'He hears you with the speech engine on this PC (nothing is sent anywhere to be written out). His voice: 🔊 Voice in the AI settings.'),
          btn('🔊 Voice settings', () => { try { if (win.VoiceUI && win.VoiceUI.openVoiceSettings) win.VoiceUI.openVoiceSettings(); } catch (_) {} }, { id: 'btn-stt-voice' })));
      doc.body.append(panel);
      doc.addEventListener('keydown', onKey, true);
    }
    let escAt = 0;
    function onKey(e) {
      if (!S.on) return;
      const typing = e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (e.key === 'Escape') { if (Date.now() - escAt < 1200) { end(); } else { escAt = Date.now(); hush(); } return; }
      if (e.key === ' ' && !typing && S.phase === 'speaking') { e.preventDefault(); hush(); }
    }
    const PHASE_TEXT = { off: 'Off', starting: 'Starting…', listening: '🎙 Listening — just talk', hearing: '✍ Writing down what you said…', thinking: '💭 Thinking…', working: '⚙ Working on it…', speaking: '🔊 Speaking — talk to interrupt', waiting: '✋ Say “yes” or “no”', muted: '🔇 Mic off — type, or unmute', typed: '⌨ Type to him below' };
    function phase(p, extra) {
      S.phase = p;
      const el = $('stt-phase'); if (el) el.textContent = extra || PHASE_TEXT[p] || p;
      const orb = $('stt-orb'); if (orb) orb.dataset.phase = p;
      const b = $('btn-st-talk'); if (b) { b.setAttribute('aria-pressed', String(S.on)); b.textContent = S.on ? `🎙 ${p === 'listening' ? 'Listening' : p === 'speaking' ? 'Speaking' : p === 'thinking' || p === 'working' ? 'Thinking' : 'Talking'}…` : '🎙 Talk'; }
    }
    function addTurn(who, text) {
      S.turns.push({ who, text }); if (S.turns.length > 40) S.turns.shift();
      const log = $('stt-log'); if (!log) return;
      log.append(h('div', { class: `stt-turn stt-${who}` }, h('b', {}, who === 'you' ? 'You' : who === 'alfred' ? 'Alfred' : ''), ' ', text));
      while (log.children.length > 40) log.firstChild.remove();
      log.scrollTop = log.scrollHeight;
    }

    // ------------------------------------------------------------ speaking (with interrupt)
    async function say(text, o) {
      const t = String(text || '').trim(); if (!t) return { ok: true };
      if (!(o && o.quiet)) addTurn('alfred', t);
      const sp = speaker();
      if (!sp) return { ok: false, error: 'NO_VOICE' };
      const my = ++S.token;
      phase('speaking');
      let interrupted = false;
      if (prefs.interrupt && !S.muted && !S.typed && mic.bargeIn) {
        mic.bargeIn(() => my !== S.token || S.phase !== 'speaking').then((yes) => { if (yes && my === S.token && S.phase === 'speaking') { interrupted = true; try { sp.stop(); } catch (_) {} } });
      }
      let r; try { r = await sp.speak(t.length > 1500 ? `${t.slice(0, 1500)}… The rest is on the screen.` : t, 'butler', { talk: true }); } catch (_) { r = { ok: false, error: 'NO_VOICE' }; }
      if (my === S.token && S.phase === 'speaking') phase(S.on ? 'listening' : 'off');
      if (r && !r.ok && r.error === 'NO_VOICE' && !S.warnedVoice) { S.warnedVoice = true; addTurn('note', '🔇 No voice could speak — his words are written here. Set a voice in 🔊 Voice settings.'); }
      return Object.assign({}, r || {}, { interrupted });
    }
    function hush() {
      S.token++;
      try { const sp = speaker(); if (sp) sp.stop(); } catch (_) {}
      try { const st = story(); if (st && st.stopReading) st.stopReading(); } catch (_) {}
      if (S.on && S.phase === 'speaking') { phase('listening'); kick(); }
    }

    // ------------------------------------------------------------ what the Studio shows (goes with your words)
    function context() {
      const parts = [];
      try {
        const st = story(); const c = st && st.current && st.current();
        if (c) parts.push(`open story “${c.title}” (id ${c.id}, ${c.words} words, chapters: ${c.chapters.slice(0, 12).join('; ')})${c.board ? `, storyboard ${c.board.made} of ${c.board.frames} square frames made${c.board.running ? ' (being made now)' : ''}, look ${c.board.style}` : ', no storyboard yet'}`);
      } catch (_) {}
      try { const t = doc.getElementById('st-title-shown'); const p = doc.querySelector('#st-head [data-id]'); if (t && p && !(doc.getElementById('st-main') || {}).classList?.contains('sb-open')) parts.push(`open project “${t.textContent}” (id ${p.dataset.id})`); } catch (_) {}
      return parts.join('; ');
    }

    // ------------------------------------------------------------ one thing said → an answer
    async function hear(text, o) {
      const t = String(text || '').trim();
      if (!t || !S.on) return { ok: false };
      S.idleRounds = 0;
      addTurn('you', t);
      S.token++; try { const sp = speaker(); if (sp) sp.stop(); } catch (_) {}
      if (BYE.test(t) && t.split(/\s+/).length <= 8) { await say('Very good. I\'m here whenever you need me — press 🎙 Talk.'); end({ quiet: true }); return { ok: true, bye: true }; }
      // an answer to his question ("shall I…?")
      if (S.card) {
        if (YES.test(t)) return answerCard(true);
        if (NO.test(t)) return answerCard(false);
        // anything else: the card is dropped and this is a new request
        await answerCard(false, { quiet: true });
      }
      const q = quickIntent(t);
      if (q) { const r = await doQuick(q); if (r) { next(); return r; } }
      return askAlfred(t);
    }
    async function doQuick(q) {
      const st = story();
      if (q.kind === 'hush') { hush(); return { ok: true }; }
      if (!st) return null;
      const cur = st.current && st.current();
      try { if (win.stShowTab && doc.body.dataset.appTab !== 'studio') win.stShowTab(); } catch (_) {}
      if (q.kind === 'pick') {
        await say('Of course. Choose the file — a Word document, a PDF or a text file.', { quiet: false });
        const r = await st.pick();
        if (r && r.ok) await say(`I have “${r.story.title}”: ${r.story.words.toLocaleString('en')} words in ${r.story.chapters.length} chapter${r.story.chapters.length === 1 ? '' : 's'}. Shall I read it to you, or make the storyboard?`);
        else if (r && r.error === 'CANCELLED') await say('No file chosen. Anything else?');
        else await say(`I couldn't read that file. ${(r && r.message) || ''} ${(r && r.todo) || ''}`);
        return { ok: true };
      }
      if (!cur) { await say('First bring in a story — say “bring in a story”, or drop the file on the Studio.'); return { ok: true }; }
      if (q.kind === 'read') {
        await say(`Reading “${cur.title}”. Just talk, or press Space, to stop me.`);
        phase('speaking', '📖 Reading — talk to interrupt');
        const my = ++S.token;
        if (prefs.interrupt && !S.muted && !S.typed && mic.bargeIn) mic.bargeIn(() => my !== S.token || S.phase !== 'speaking').then((yes) => { if (yes && my === S.token) { try { st.stopReading(); } catch (_) {} } });
        await st.read();
        if (my === S.token && S.on && S.phase === 'speaking') phase('listening');
        return { ok: true };
      }
      if (q.kind === 'board') {
        const r = await st.plan(q.count || (cur.board && cur.board.frames) || 9, q.style || (cur.board && cur.board.style) || 'cinematic');
        if (!r || !r.ok) { await say(`I couldn't plan the storyboard. ${(r && r.message) || ''}`); return { ok: true }; }
        const m = await st.make();
        await say(m && m.ok ? `Storyboarding “${cur.title}” as ${r.board.frames.length} square frames, ${q.style || 'film still'} look. They'll appear as each one is drawn — I'll tell you when it's done.` : `The frames are planned, but the pictures couldn't start: ${(m && m.message) || 'no picture engine answered.'}`);
        S.watchBoard = cur.id;
        return { ok: true };
      }
      if (q.kind === 'board-stop') { await st.stop(); await say('Stopping the pictures. Everything made so far is kept.'); return { ok: true }; }
      if (q.kind === 'play') { const r = st.play(); if (!r || !r.ok) await say('There are no pictures yet. Say “make the storyboard” first.'); else await say('Here is the sequence.'); return { ok: true }; }
      if (q.kind === 'project') {
        const r = await st.project(!!q.plan);
        await say(r && r.ok ? (q.plan ? 'The AIs are planning the video from your story now. You can change their plan before anything runs.' : 'I made it a Studio project. Check its steps, then say “run it”.') : `I couldn't make the project. ${(r && r.message) || ''}`);
        return { ok: true };
      }
      return null;
    }
    async function askAlfred(text) {
      if (typeof api.alfredAsk !== 'function') { await say('My thinking part isn\'t available in this build.'); next(); return { ok: false }; }
      const ctx = context();
      const msg = `${text}\n\n(Said out loud in the 🎛️ Studio's 🎙 Talk — answer in one to three short spoken sentences, no lists or markdown, then ask what to do next.${ctx ? ` On screen: ${ctx}.` : ''})`;
      phase('thinking');
      const slow = win.setTimeout(() => { if (S.phase === 'thinking') phase('working'); }, 6000);
      let r; try { r = await api.alfredAsk(msg); } catch (_) { r = { ok: false, error: 'ERROR' }; }
      win.clearTimeout(slow);
      if (!S.on) return r;
      if (r && r.ok === false && r.error === 'OFF') {
        S.card = { local: 'alfred-on', redo: text };
        showCard({ intro: 'Alfred is switched off.', steps: [{ n: 1, text: 'Switch 🎩 Alfred on (he is the one who answers here)' }] });
        await say('I\'m switched off at the moment. Shall I switch myself on?');
        phase('waiting'); next(); return r;
      }
      return handleResult(r);
    }
    async function handleResult(r) {
      if (!r || r.ok === false) {
        await say((r && r.message) || 'Something went wrong on my side — please say that again.');
        next(); return r;
      }
      if (r.type === 'confirm' && r.card) {
        S.card = r.card; showCard(r.card);
        const what = r.card.steps.map((s) => s.title || s.text).filter(Boolean).slice(0, 3).join(', then ');
        await say(`${r.card.intro ? `${r.card.intro} ` : ''}Shall I ${what ? lowerFirst(what) : 'do that'}? Say yes or no.`.slice(0, 700));
        phase('waiting'); next(); return r;
      }
      await say(r.text || 'Done.');
      next(); return r;
    }
    const lowerFirst = (s) => String(s).replace(/^[^\p{L}]*/u, '').replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase());
    function showCard(card) {
      const box = $('stt-card'); if (!box) return;
      box.textContent = '';
      box.append(h('div', { class: 'stt-small' }, card.intro || 'He would like to:'),
        h('ol', {}, (card.steps || []).map((s) => h('li', {}, s.text || s.title || ''))),
        h('div', { class: 'stt-row' }, btn('✔ Yes, do it', () => answerCard(true), { id: 'btn-stt-yes', class: 'primary' }), btn('✖ No', () => answerCard(false), { id: 'btn-stt-no' })));
      box.hidden = false;
    }
    async function answerCard(yes, o) {
      const card = S.card; S.card = null;
      const box = $('stt-card'); if (box) { box.hidden = true; box.textContent = ''; }
      if (!card) return { ok: false };
      if (card.local === 'alfred-on') {
        if (!yes) { if (!(o && o.quiet)) { await say('Very well. Quick things still work — like “bring in a story” or “make the storyboard”.'); next(); } return { ok: true }; }
        let r; try { r = await api.alfredSetEnabled(true); } catch (_) { r = { ok: false }; }
        if (r && r.ok === false) { await say('I couldn\'t switch myself on. Use the 🎩 switch at the top.'); next(); return r; }
        return askAlfred(card.redo);
      }
      if (!yes) {
        try { await api.alfredReject(card.id); } catch (_) {}
        if (!(o && o.quiet)) { await say('All right, I won\'t. What would you like instead?'); next(); }
        return { ok: true, rejected: true };
      }
      phase('working');
      let r; try { r = await api.alfredConfirm(card.id, []); } catch (_) { r = { ok: false, error: 'ERROR' }; }
      return handleResult(r);
    }

    // ------------------------------------------------------------ the listening loop
    let looping = false;
    function next() { if (S.on && prefs.handsFree && !S.muted && !S.typed) kick(); else if (S.on) phase(S.card ? 'waiting' : S.muted ? 'muted' : S.typed ? 'typed' : 'listening', S.typed || S.muted ? undefined : '🎙 Press 🎙 Talk to speak again'); }
    function kick() { if (!looping) loop(); }
    async function loop() {
      looping = true;
      try {
        while (S.on && !S.muted && !S.typed) {
          if (S.phase === 'speaking' || S.phase === 'thinking' || S.phase === 'working' || S.phase === 'hearing') { await new Promise((r) => win.setTimeout(r, 120)); continue; }
          phase(S.card ? 'waiting' : 'listening');
          const my = S.token;
          const rec = await mic.record({ waitMs: 15000, cancelled: () => !S.on || S.muted || S.typed || (my !== S.token && S.phase !== 'listening' && S.phase !== 'waiting') });
          if (!S.on || S.muted || S.typed) break;
          if (!rec.ok) {
            if (rec.error === 'SILENCE') {
              S.idleRounds++;
              if (S.idleRounds === 8) { await say('I\'ll stop listening for now. Press 🎙 Talk when you need me.'); end({ quiet: true }); break; }
              continue;
            }
            if (rec.error === 'CANCELLED') continue;
            typedMode('The microphone stopped working — type to me below.'); break;
          }
          phase('hearing');
          let words;
          try { words = typeof api.voiceTranscribe === 'function' ? await api.voiceTranscribe(await toBase64(rec.blob), rec.mime) : { ok: false, error: 'UNAVAILABLE' }; } catch (_) { words = { ok: false, error: 'ERROR' }; }
          if (!S.on) break;
          if (!words || !words.ok) {
            if (words && (words.fix || /NO_STT|VOICE_NOT|UNAVAILABLE|NO_ENGINE/.test(String(words.error)))) {
              typedMode('I can speak, but I can\'t hear you yet: the speech engine isn\'t set up on this PC. Type to me below — or set it up in 🔊 Voice settings (“Talk to the AIs”).');
              await say('I can speak, but I can\'t hear you yet — the speech engine isn\'t set up. Please type to me for now.', { quiet: true });
              break;
            }
            phase('listening'); continue;
          }
          const said = String(words.text || '').trim();
          if (!said || /^[\s.,!?…-]*$/.test(said)) { phase('listening'); continue; }
          await hear(said);
        }
      } finally { looping = false; }
    }
    function typedMode(why) {
      S.typed = true; addTurn('note', why); phase('typed');
      try { $('stt-input').focus(); } catch (_) {}
    }
    function toggleMute() {
      S.muted = !S.muted;
      const b = $('btn-stt-mute'); if (b) { b.setAttribute('aria-pressed', String(S.muted)); b.textContent = S.muted ? '🎙 Unmute mic' : '🔇 Mute mic'; }
      S.token++;
      if (S.muted) phase('muted'); else if (S.on) { phase('listening'); kick(); }
    }

    // ------------------------------------------------------------ start / end
    async function start() {
      build();
      if (S.on) { const p = $('st-talk'); if (p) p.hidden = false; return { ok: true, already: true }; }
      S.on = true; S.typed = false; S.muted = false; S.idleRounds = 0; S.card = null; S.warnedVoice = false;
      $('st-talk').hidden = false;
      phase('starting');
      const m = await mic.open();
      if (!m.ok) S.typed = true;
      const cur = (() => { try { const st = story(); return st && st.current && st.current(); } catch (_) { return null; } })();
      const hello = cur ? `Hello. I have “${cur.title}” open. Shall I read it to you, make the storyboard, or plan the video?` : 'Hello. What shall we make today? You can say “bring in a story”, or just tell me your idea.';
      await say(hello);
      if (!m.ok) typedMode(`${m.message || 'No microphone.'} You can type to me below; I'll still answer out loud.`);
      else next();
      return { ok: true, mic: m.ok };
    }
    function end(o) {
      if (!S.on && !(o && o.close === false)) { const p = $('st-talk'); if (p) p.hidden = true; return; }
      S.on = false; S.token++;
      if (S.card && S.card.id) { try { api.alfredReject(S.card.id); } catch (_) {} }
      S.card = null;
      try { const sp = speaker(); if (sp && !(o && o.quiet)) sp.stop(); } catch (_) {}
      try { mic.close(); } catch (_) {}
      phase('off');
      const p = $('st-talk'); if (p && !(o && o.quiet)) p.hidden = true;
      if (p && o && o.quiet) win.setTimeout(() => { if (!S.on) p.hidden = true; }, 2500);
    }

    // the storyboard finished while we talk → he says so
    if (api.st && typeof api.st.onBoard === 'function') api.st.onBoard((ev) => {
      if (!S.on || !ev || !S.watchBoard || ev.id !== S.watchBoard || ev.type === 'frame') return;
      S.watchBoard = null;
      const line = ev.type === 'done' ? `The storyboard is ready — ${ev.made} of ${ev.total} frames. Say “play it” to watch the sequence.` : ev.type === 'stopped' ? `Stopped with ${ev.made} of ${ev.total} frames made.` : `The pictures couldn't be made: ${ev.message || 'the picture engine didn\'t answer'}.`;
      if (!/^(?:speaking|thinking|working|hearing)$/.test(S.phase)) say(line).then(() => next()); else addTurn('alfred', line);
    });

    return { start, end, say, hear, hush, toggleMute, quickIntent, context, state: S, prefs, _mic: mic, build };
  }

  root.createStudioTalk = createStudioTalk;
  root.StudioTalkIntent = quickIntent;
  if (typeof module === 'object' && module.exports) module.exports = { createStudioTalk, quickIntent };
  if (root.document && root.document.getElementById('studio-tab') && !root.__noStudioTalk) {
    try {
      const doc = root.document;
      const css = `
        #st-talk { position:fixed; right:16px; bottom:16px; z-index:8000; width:min(380px, calc(100vw - 32px)); max-height:min(620px, calc(100vh - 80px)); display:flex; flex-direction:column; gap:8px; padding:12px; border-radius:14px; background:#141220; border:1px solid #4a3f8f; box-shadow:0 12px 40px rgba(0,0,0,.55); color:#eee; }
        #st-talk[hidden] { display:none; }
        #st-talk .stt-head { display:flex; align-items:center; gap:10px; }
        #st-talk .stt-who { flex:1; min-width:0; } #st-talk .stt-name { font-weight:700; } #stt-phase { font-size:12.5px; color:#c9c2ff; }
        .stt-orb { width:38px; height:38px; border-radius:50%; background:radial-gradient(circle at 35% 35%, #b9aefc, #5a4cc4 60%, #2a2260); flex:0 0 auto; transition:transform .2s; }
        .stt-orb[data-phase="listening"], .stt-orb[data-phase="waiting"] { animation:sttPulse 1.6s ease-in-out infinite; background:radial-gradient(circle at 35% 35%, #9ff0c0, #1d8a52 60%, #0d3a24); }
        .stt-orb[data-phase="speaking"] { animation:sttTalk .5s ease-in-out infinite alternate; }
        .stt-orb[data-phase="thinking"], .stt-orb[data-phase="working"], .stt-orb[data-phase="hearing"] { animation:sttSpin 1.2s linear infinite; background:conic-gradient(#b9aefc, #3a2f8a, #b9aefc); }
        .stt-orb[data-phase="off"], .stt-orb[data-phase="muted"], .stt-orb[data-phase="typed"] { filter:grayscale(1) brightness(.7); }
        @keyframes sttPulse { 0%,100% { transform:scale(1); } 50% { transform:scale(1.12); } }
        @keyframes sttTalk { from { transform:scale(.94); } to { transform:scale(1.1); } }
        @keyframes sttSpin { to { transform:rotate(360deg); } }
        @media (prefers-reduced-motion: reduce) { .stt-orb { animation:none !important; } }
        #stt-log { overflow:auto; min-height:80px; max-height:300px; display:flex; flex-direction:column; gap:6px; font-size:13px; line-height:1.4; }
        .stt-turn { padding:6px 8px; border-radius:9px; overflow-wrap:anywhere; } .stt-you { background:#1f2b23; align-self:flex-end; max-width:88%; } .stt-alfred { background:#221e3a; max-width:92%; } .stt-note { font-size:12px; color:#ffcf8a; }
        #stt-card { border:1px solid #a06a2c; border-radius:9px; padding:8px; background:#2a2114; font-size:12.5px; } #stt-card ol { margin:4px 0 6px 18px; padding:0; }
        #st-talk .stt-row { display:flex; gap:6px; flex-wrap:wrap; } #stt-input { flex:1; min-width:0; }
        #st-talk .stt-set { font-size:12px; } #st-talk .stt-set label { display:block; margin:4px 0; } .stt-small { font-size:11.5px; color:#b9b9b9; }
        #btn-st-talk[aria-pressed="true"] { background:#1d6b3c; border-color:#2f9a5a; color:#fff; }`;
      const style = doc.createElement('style'); style.id = 'stt-style'; style.textContent = css; doc.head.append(style);
      const talk = createStudioTalk({ win: root, doc, api: root.api || {} });
      root.StudioTalk = talk;
      const place = () => {
        const bar = doc.getElementById('st-bar');
        if (!bar || doc.getElementById('btn-st-talk')) return;
        const b = doc.createElement('button');
        b.type = 'button'; b.id = 'btn-st-talk'; b.className = 'primary'; b.textContent = '🎙 Talk'; b.setAttribute('aria-pressed', 'false');
        b.title = 'Talk with Alfred out loud — he answers with his voice, listens, and does the work (storyboards, projects…) when you say yes';
        b.addEventListener('click', () => { if (talk.state.on) talk.end(); else talk.start(); });
        const slot = doc.getElementById('st-health-slot');
        if (slot) slot.before(b); else bar.append(b);
      };
      place();
      (root.stStudioHooks = root.stStudioHooks || []).push({ bar: place });
    } catch (e) { try { console.error('st-talk', e); } catch (_) {} }
  }
})(typeof window !== 'undefined' ? window : globalThis);
