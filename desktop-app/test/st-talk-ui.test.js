'use strict';
// test/st-talk-ui.test.js — st-talk-ui.js (🎙 Talk in the Studio) in jsdom with a fake microphone, voice, story room and
// Alfred: quick spoken requests (bring in a story, storyboard N frames in a look, play, stop, project), questions go to
// Alfred with what the Studio shows, his "shall I…?" cards answered by voice (yes / no / anything else), Alfred off →
// "shall I switch myself on?", no speech engine → typed mode, no microphone → typed mode, talking over him stops him,
// "goodbye" ends, End rejects a pending card, the storyboard finishing is announced, and words are shown as text only.
// Run: node test/st-talk-ui.test.js
const { JSDOM } = require('jsdom');
const { createStudioTalk, quickIntent } = require('../st-talk-ui.js');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 1500) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await tick(10); } return !!fn(); }

function setup(o = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="studio-tab"><div id="st-bar"></div></div></body></html>', { url: 'http://localhost/' });
  const win = dom.window;
  const heard = [];                 // what the fake person will say next (each record() takes one)
  const spoken = [];
  const calls = { asks: [], confirms: [], rejects: [], enabled: [], transcribe: 0, plan: [], make: 0, stop: 0, play: 0, pick: 0, project: [], read: 0, stopReading: 0, speakerStop: 0 };
  let boardCb = null;
  const speaker = {
    hang: false, _release: null,
    speak(text) { spoken.push(text); if (!speaker.hang) return Promise.resolve({ ok: true }); return new Promise((r) => { speaker._release = () => r({ ok: true }); }); },
    stop() { calls.speakerStop++; if (speaker._release) { const f = speaker._release; speaker._release = null; f(); } },
  };
  const mic = {
    open: async () => (o.noMic ? { ok: false, error: 'NO_MIC', message: 'No microphone was found.' } : { ok: true }),
    level: () => 0, close() { mic.closed = true; },
    bargeNext: false,
    bargeIn: (cancelled) => new Promise((resolve) => { const t = setInterval(() => { if (cancelled()) { clearInterval(t); resolve(false); } else if (mic.bargeNext) { mic.bargeNext = false; clearInterval(t); resolve(true); } }, 10); }),
    record: ({ cancelled } = {}) => new Promise((resolve) => {
      const t = setInterval(() => {
        if (cancelled && cancelled()) { clearInterval(t); return resolve({ ok: false, error: 'CANCELLED' }); }
        if (heard.length) { clearInterval(t); mic.pending = heard.shift(); resolve({ ok: true, blob: { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }, mime: 'audio/webm' }); }
      }, 10);
    }),
  };
  const cur = { id: 'sty-0123abcd', title: "The Keeper's Light", words: 189, chapters: ['Chapter One: The Lamp', 'Chapter Two: The Stranger'], board: null };
  let open = o.storyOpen === false ? null : cur;
  const story = {
    current: () => open,
    pick: async () => { calls.pick++; open = cur; return { ok: true, story: { id: cur.id, title: cur.title, words: 189, chapters: [{}, {}, {}] } }; },
    plan: async (count, style) => { calls.plan.push([count, style]); open.board = { frames: count, made: 0, running: false, style }; return { ok: true, board: { frames: new Array(count).fill({}) } }; },
    make: async () => { calls.make++; return { ok: true }; },
    stop: async () => { calls.stop++; return { ok: true }; },
    play: () => { calls.play++; return { ok: true }; },
    project: async (plan) => { calls.project.push(plan); return { ok: true }; },
    read: async () => { calls.read++; return new Promise((r) => { story._endRead = r; }); },
    stopReading: () => { calls.stopReading++; if (story._endRead) { story._endRead(); story._endRead = null; } },
  };
  const api = {
    alfredAsk: async (text) => { calls.asks.push(text); return (o.ask || (() => ({ ok: true, type: 'reply', text: 'Certainly.' })))(text, calls); },
    alfredConfirm: async (id) => { calls.confirms.push(id); return { ok: true, type: 'reply', text: 'Done — the project is made.' }; },
    alfredReject: async (id) => { calls.rejects.push(id); return { ok: true }; },
    alfredSetEnabled: async (on) => { calls.enabled.push(on); return { ok: true }; },
    voiceTranscribe: async () => { calls.transcribe++; return o.noStt ? { ok: false, error: 'NO_STT', message: 'Not installed', fix: { action: 'open-setup' } } : { ok: true, text: mic.pending }; },
    st: { onBoard: (cb) => { boardCb = cb; } },
  };
  const talk = createStudioTalk({ win, doc: win.document, api, speaker, story, mic });
  return { win, doc: win.document, talk, heard, spoken, calls, speaker, mic, story, cur, board: (ev) => boardCb && boardCb(ev), last: () => spoken[spoken.length - 1] || '' };
}

(async () => {
  console.log('# quickIntent');
  assert(quickIntent('Bring in a story').kind === 'pick', '"bring in a story" → pick');
  assert(quickIntent('open my Word document').kind === 'pick', '"open my Word document" → pick');
  assert(quickIntent('read it to me').kind === 'read', '"read it to me" → read');
  const b = quickIntent('Make the storyboard with nine frames, anime style');
  assert(b.kind === 'board' && b.count === 9 && b.style === 'anime', '"…nine frames, anime" → board 9 anime');
  assert(quickIntent('make a storyboard of 12 shots like a watercolor').count === 12 && quickIntent('make a storyboard of 12 shots like a watercolor').style === 'watercolor', '"12 shots … watercolor" → 12, watercolor');
  assert(quickIntent('draw the storyboard').count === null, 'no number → count null (keeps the current one)');
  assert(quickIntent('stop the pictures').kind === 'board-stop', '"stop the pictures" → board-stop');
  assert(quickIntent('play it').kind === 'play' && quickIntent('show me the sequence').kind === 'play', '"play it" / "show me the sequence" → play');
  assert(quickIntent('make it into a project').kind === 'project' && quickIntent('make it into a project').plan === false, '"make it into a project" → project');
  assert(quickIntent('plan it with the AIs').plan === true, '"plan it with the AIs" → planned project');
  assert(quickIntent('stop').kind === 'hush', '"stop" → hush');
  assert(quickIntent('what is the weather like') === null && quickIntent('') === null, 'anything else → ask Alfred');

  console.log('# start, hello, a quick request by voice');
  {
    const t = setup();
    const r = await t.talk.start();
    assert(r.ok && r.mic, 'start → ok, microphone on');
    assert(!t.doc.getElementById('st-talk').hidden, 'the talk panel shows');
    assert(/Keeper's Light/.test(t.spoken[0]) && /storyboard/.test(t.spoken[0]), 'he greets out loud and names the open story');
    assert(await until(() => t.talk.state.phase === 'listening'), 'then he listens');
    t.heard.push('Make the storyboard with six frames in storybook style');
    assert(await until(() => t.calls.make === 1), 'spoken "make the storyboard…" → the frames are made');
    assert(t.calls.plan[0][0] === 6 && t.calls.plan[0][1] === 'storybook', '…6 frames, storybook look');
    assert(await until(() => /6 square frames/.test(t.last())), 'he says what he is doing');
    assert(t.calls.asks.length === 0, 'no AI needed for that');
    assert(t.calls.transcribe === 1, 'the words came from the speech engine');
    t.board({ id: t.cur.id, type: 'done', made: 6, total: 6 });
    assert(await until(() => /storyboard is ready/.test(t.last())), 'when the storyboard finishes he says so');
    t.heard.push('play it');
    assert(await until(() => t.calls.play === 1), '"play it" → the sequence plays');
    const log = t.doc.getElementById('stt-log').textContent;
    assert(/You/.test(log) && /six frames/.test(log) && /Alfred/.test(log), 'the transcript shows both sides');
    t.talk.end();
    assert(!t.talk.state.on && t.doc.getElementById('st-talk').hidden && t.mic.closed, 'End → off, panel hidden, microphone released');
  }

  console.log('# a question goes to Alfred, with what the Studio shows');
  {
    const t = setup({ ask: () => ({ ok: true, type: 'reply', text: 'It is a story about a lighthouse keeper. Shall I storyboard it?' }) });
    await t.talk.start();
    t.heard.push('What is my story about?');
    assert(await until(() => t.calls.asks.length === 1), 'asked Alfred');
    const q = t.calls.asks[0];
    assert(q.startsWith('What is my story about?'), 'with the words said');
    assert(/Keeper's Light/.test(q) && /sty-0123abcd/.test(q) && /no storyboard yet/.test(q), 'and the open story (title, id, storyboard state)');
    assert(/short spoken sentences/.test(q), 'and the ask for a short spoken answer');
    assert(await until(() => /lighthouse keeper/.test(t.last())), 'his reply is spoken');
    t.talk.end();
  }

  console.log('# his "shall I…?" card: yes by voice');
  {
    const t = setup({ ask: () => ({ ok: true, type: 'confirm', card: { id: 'card-1', intro: 'I can make a Studio project.', steps: [{ n: 1, tool: 'st.create', title: 'Create the project', text: 'Create the project “Keeper”' }] } }) });
    await t.talk.start();
    t.heard.push('Can you set up a video project for this?');
    assert(await until(() => /Shall I create the project\? Say yes or no/.test(t.last())), 'he asks "Shall I create the project? Say yes or no."');
    assert(!t.doc.getElementById('stt-card').hidden && /Create the project/.test(t.doc.getElementById('stt-card').textContent), 'the card shows its steps');
    assert(await until(() => t.talk.state.phase === 'waiting'), 'waiting for yes or no');
    t.heard.push('Yes, go ahead.');
    assert(await until(() => t.calls.confirms[0] === 'card-1'), '"yes, go ahead" → confirmed');
    assert(await until(() => /project is made/.test(t.last())), 'the result is spoken');
    assert(t.doc.getElementById('stt-card').hidden, 'card gone');
    t.talk.end();
  }

  console.log('# the card: no, by voice; and by button; and "something else" drops it');
  {
    const t = setup({ ask: (_, c) => ({ ok: true, type: 'confirm', card: { id: `card-${c.asks.length}`, intro: '', steps: [{ n: 1, title: 'Run it' }] } }) });
    await t.talk.start();
    t.heard.push('Run the project');
    await until(() => t.talk.state.phase === 'waiting');
    t.heard.push('No, not now');
    assert(await until(() => t.calls.rejects[0] === 'card-1'), '"no, not now" → rejected');
    assert(await until(() => /won't/.test(t.last())), 'he says he won\'t');
    t.heard.push('Run the project');
    await until(() => t.calls.asks.length === 2 && t.talk.state.phase === 'waiting');
    t.doc.getElementById('btn-stt-yes').click();
    assert(await until(() => t.calls.confirms[0] === 'card-2'), '✔ Yes button → confirmed');
    t.heard.push('Run the project');
    await until(() => t.calls.asks.length === 3 && t.talk.state.phase === 'waiting');
    t.heard.push('Actually tell me a joke');
    assert(await until(() => t.calls.rejects.includes('card-3') && t.calls.asks.length === 4), 'something else → the card is dropped and it is a new request');
    t.talk.end();
  }

  console.log('# Alfred off → "shall I switch myself on?"');
  {
    let on = false;
    const t = setup({ ask: () => (on ? { ok: true, type: 'reply', text: 'Hello again.' } : { ok: false, error: 'OFF', message: 'Alfred is off.' }) });
    await t.talk.start();
    t.heard.push('How are you?');
    assert(await until(() => /switch myself on/.test(t.last())), 'he offers to switch himself on');
    on = true;
    t.heard.push('yes please');
    assert(await until(() => t.calls.enabled[0] === true), '"yes" → Alfred switched on');
    assert(await until(() => t.calls.asks.length === 2 && /How are you/.test(t.calls.asks[1])), 'and the question is asked again');
    assert(await until(() => /Hello again/.test(t.last())), 'his answer is spoken');
    t.talk.end();
  }

  console.log('# no speech engine → typed mode (he still speaks)');
  {
    const t = setup({ noStt: true });
    await t.talk.start();
    t.heard.push('anything');
    assert(await until(() => t.talk.state.typed), 'speech engine missing → typed mode');
    assert(/can't hear you yet/.test(t.doc.getElementById('stt-log').textContent), 'he explains (written)');
    assert(await until(() => /can't hear you yet/.test(t.last())), '…and out loud');
    const inp = t.doc.getElementById('stt-input'); inp.value = 'Plan it with the AIs';
    t.doc.getElementById('stt-type').dispatchEvent(new t.win.Event('submit', { cancelable: true }));
    assert(await until(() => t.calls.project[0] === true), 'typing still works: "plan it with the AIs" → planned project');
    t.talk.end();
  }

  console.log('# no microphone → typed mode');
  {
    const t = setup({ noMic: true });
    const r = await t.talk.start();
    assert(r.ok && !r.mic && t.talk.state.typed, 'start without a mic → typed mode');
    assert(/No microphone/.test(t.doc.getElementById('stt-log').textContent), 'says why');
    assert(t.talk.state.phase === 'typed', 'phase: type below');
    t.talk.end();
  }

  console.log('# talking over him stops him; Space too; reading aloud stops when you talk');
  {
    const t = setup({ ask: () => ({ ok: true, type: 'reply', text: 'A very long answer that goes on and on.' }) });
    await t.talk.start();
    t.speaker.hang = true;
    t.heard.push('Tell me everything');
    assert(await until(() => t.talk.state.phase === 'speaking' && /very long answer/.test(t.last())), 'he is speaking');
    t.mic.bargeNext = true;
    assert(await until(() => t.calls.speakerStop >= 1 && t.talk.state.phase === 'listening'), 'you talk over him → he stops and listens');
    t.heard.push('Tell me everything');
    await until(() => t.talk.state.phase === 'speaking' && t.calls.asks.length === 2);
    const stops = t.calls.speakerStop;
    t.doc.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    assert(await until(() => t.calls.speakerStop > stops && t.talk.state.phase === 'listening'), 'Space → he stops');
    t.speaker.hang = false;
    t.heard.push('read it to me');
    assert(await until(() => t.calls.read === 1), '"read it to me" → reading aloud');
    t.mic.bargeNext = true;
    assert(await until(() => t.calls.stopReading >= 1), 'you talk → the reading stops');
    assert(await until(() => t.talk.state.phase === 'listening'), 'and he listens');
    t.talk.end();
  }

  console.log('# goodbye; End rejects a pending card; no story yet; text only');
  {
    const t = setup();
    await t.talk.start();
    t.heard.push('Thank you, goodbye');
    assert(await until(() => !t.talk.state.on), '"goodbye" → the conversation ends');
    assert(/whenever you need me/.test(t.last()), 'he signs off');
  }
  {
    const t = setup({ ask: () => ({ ok: true, type: 'confirm', card: { id: 'card-x', steps: [{ n: 1, title: 'Delete it' }] } }) });
    await t.talk.start();
    t.heard.push('remove that project');
    await until(() => t.talk.state.phase === 'waiting');
    t.talk.end();
    assert(t.calls.rejects.includes('card-x'), 'End with a card waiting → the card is rejected (nothing runs)');
  }
  {
    const t = setup({ storyOpen: false, ask: () => ({ ok: true, type: 'reply', text: '<img src=x onerror="window.__x=1">' }) });
    await t.talk.start();
    assert(/What shall we make today/.test(t.spoken[0]), 'no story open → a general hello');
    t.heard.push('make the storyboard');
    assert(await until(() => /First bring in a story/.test(t.last())), 'storyboard without a story → "first bring in a story"');
    t.heard.push('<b>hi</b> there');
    await until(() => t.calls.asks.length === 1 && t.spoken.length >= 3);
    await tick(50);
    const log = t.doc.getElementById('stt-log');
    assert(!log.querySelector('img') && ![...log.querySelectorAll('b')].some((b) => b.textContent === 'hi') && /<b>hi<\/b> there/.test(log.textContent) && /<img src=x/.test(log.textContent), 'words are shown as text, never as HTML');
    assert(!t.win.__x, 'nothing ran');
    t.heard.push('bring in a story');
    assert(await until(() => t.calls.pick === 1 && /I have “The Keeper's Light”: 189 words in 3 chapters/.test(t.last())), '"bring in a story" → file picked, he says what it is');
    t.talk.end();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
