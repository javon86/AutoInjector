'use strict';
// test/st-proof-ui.test.js — st-proof-ui.js in jsdom with a stub window.api: the two ❓ Help items (through ease-ui.js'
// EASE_MENU_EXTRA), 🩺 Studio health (grouped ✅/⚠️/❌ rows, each one thing to do: a tab, or the ✅ checklist's own fix),
// mounting both views into any element (what the 🎛️ Studio tab calls), and 🧪 Prove it on my PC (steps, the ⬆ upload
// tick off by default, ▶ Start / ⏹ Stop, live steps, the codes-only report, 📤 Save report, 📂 Show it).
// Run: node test/st-proof-ui.test.js
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const EASE = fs.readFileSync(path.join(__dirname, '..', 'ease-ui.js'), 'utf8');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'st-proof-ui.js'), 'utf8');
const HTML = fs.readFileSync(path.join(__dirname, '..', 'controls.html'), 'utf8');

const HEALTH = {
  ok: true, verdict: 'bad', summary: '❌ 1 thing needs fixing · ⚠️ 1 to look at · ✅ 1 ready', counts: { ok: 1, warn: 1, bad: 1 },
  parts: [{ id: 'ai', label: '🤖 The AIs' }, { id: 'pictures', label: '🎨 Pictures' }, { id: 'pc', label: '💻 This PC' }],
  rows: [
    { id: 'pane-chatgpt', part: 'ai', title: 'Signed in to ChatGPT', status: 'bad', icon: '❌', text: 'Not signed in.', code: 'X', todo: { label: 'Check now', action: 'pane-check', args: { site: 'chatgpt' } } },
    { id: 'sd-cutout', part: 'pictures', title: 'Cut-out add-on', status: 'warn', icon: '⚠️', text: 'Not installed.', code: 'NO_CUTOUT', todo: { label: 'Open 🎨 Images → 🧩 Add-ons', action: 'tab', args: { tab: 'images' } } },
    { id: 'disk', part: 'pc', title: 'Free disk', status: 'ok', icon: '✅', text: '200 GB free.', code: 'OK' },
  ],
};

function setup() {
  const dom = new JSDOM(`<!doctype html><body data-app-tab="main">
    <div id="window-titlebar"><div id="app-tabs"><button id="tab-app-main">🤖</button><button id="tab-app-images">🎨</button></div>
      <button id="btn-ease-help" type="button">❓ Help</button><button id="btn-collapse-window">⌄</button></div>
    <div id="studio-slot"></div>
  </body>`, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/controls.html' });
  const w = dom.window;
  w.Element.prototype.getBoundingClientRect = function () { return { x: 40, y: 60, left: 40, top: 60, width: 200, height: 40, right: 240, bottom: 100 }; };
  const calls = [];
  const st = { running: false, steps: null, finished: false, saved: false };
  const stepsView = (state) => ['health', 'story', 'avatar', 'pictures', 'clip', 'episode', 'upload'].map((id, i) => ({ id, title: id, state: state(i), code: state(i) === 'done' ? 'OK' : state(i) === 'skipped' ? 'NOT_TICKED' : null, seconds: state(i) === 'done' ? 3 : null }));
  const api = {
    syncPanes: () => { calls.push(['syncPanes']); return Promise.resolve(); },
    uiLog: (a, d) => { calls.push(['uiLog', a, d]); return Promise.resolve(); },
    ease: {
      prefs: async () => ({ ok: true, auto: false, toursSeen: {} }), setPrefs: async () => ({ ok: true }),
      checklist: async () => ({ ok: true, items: [] }), problems: async () => ({ ok: true, problems: [] }),
      fix: async (action, args) => { calls.push(['ease.fix', action, args]); return { ok: true }; }, guide: async () => ({ ok: true }), onShow: () => {},
    },
    stProof: {
      health: async (o) => { calls.push(['health', o]); return JSON.parse(JSON.stringify(HEALTH)); },
      run: async (o) => { calls.push(['run', o]); st.running = true; return { ok: true, started: true }; },
      stop: async () => { calls.push(['stop']); st.running = false; st.finished = true; return { ok: true, stopping: true }; },
      report: async (o) => {
        calls.push(['report', o]);
        if (o && o.save) { st.saved = true; return { ok: true, saved: true, file_name: 'proof-report-1.txt', message: 'Saved as proof-report-1.txt in the logs folder.' }; }
        if (o && o.show) return { ok: true };
        if (st.running) return { ok: true, running: true, run: { state: 'running', seconds: 12, steps: stepsView((i) => (i < 2 ? 'done' : i === 2 ? 'running' : 'waiting')) } };
        if (st.finished) return { ok: true, running: false, run: { state: 'done', seconds: 99, steps: stepsView((i) => (i < 6 ? 'done' : 'skipped')) }, text: 'AutoInjector — 🧪 real-PC proof report (codes only)\nJSON\n{}', report: {} };
        return { ok: false, error: 'NO_RUN', running: false, run: null };
      },
    },
  };
  w.api = api;
  w.__EASE_NO_AUTOSTART = true;
  w.__STP_NO_AUTOSTART = true;
  w.eval(EASE);
  w.eval(SRC);
  const tabClicks = [];
  for (const b of w.document.querySelectorAll('#app-tabs button')) b.addEventListener('click', () => tabClicks.push(b.id));
  w.EaseUI = w.createEaseUI(api, w.document);
  const ui = w.createStudioProofUI(api, w.document);
  return { w, d: w.document, ui, api, calls, st, tabClicks };
}

(async () => {
  console.log('== controls.html loads it after ease-ui.js ==');
  assert(HTML.indexOf('<script src="st-proof-ui.js">') > HTML.indexOf('<script src="ease-ui.js">'), 'controls.html: st-proof-ui.js after ease-ui.js');

  console.log('\n== ❓ Help has the two items ==');
  const t = setup();
  const { d } = t;
  d.getElementById('btn-ease-help').click();
  const items = [...d.querySelectorAll('.ease-menu button')].map((b) => b.textContent);
  assert(items.includes('🩺 Studio health') && items.includes('🧪 Prove it on my PC') && items[0] === '✅ Setup checklist', `the menu: ${items.join(' | ')}`);
  t.ui.state.overlay = null;
  t.w.createStudioProofUI(t.api, d);
  assert(t.w.EASE_MENU_EXTRA.length === 2, 'starting it twice does not add the items twice');

  console.log('\n== 🩺 Studio health (pop-up) ==');
  d.getElementById('ease-m-st-health').click();
  await tick(40);
  const ov = d.getElementById('stp-health');
  assert(ov && ov.getAttribute('role') === 'dialog' && ov.getAttribute('aria-modal') === 'true', 'opens as a dialog (so the AI panes step aside)');
  assert(t.calls.some((c) => c[0] === 'syncPanes'), 'the panes are re-synced');
  assert(t.calls.some((c) => c[0] === 'health' && c[1].fresh === true), 'asks st:health (fresh)');
  assert([...d.querySelectorAll('#stp-health .stp-group')].map((g) => g.textContent).join('|') === '🤖 The AIs|🎨 Pictures|💻 This PC', 'grouped by part');
  const rows = [...d.querySelectorAll('#stp-health .stp-row')];
  assert(rows.map((r) => r.querySelector('.stp-ic').textContent).join('') === '❌⚠️✅' && rows.map((r) => r.dataset.status).join(',') === 'bad,warn,ok', '✅ / ⚠️ / ❌ per row');
  assert(d.querySelector('#stp-health .stp-sum').textContent === HEALTH.summary, 'the summary line');
  assert(!rows[2].querySelector('button') && rows[0].querySelector('button').classList.contains('primary'), 'a ready row has no button; a ❌ row\'s button stands out');
  rows[0].querySelector('button').click(); await tick(30);
  assert(t.calls.some((c) => c[0] === 'ease.fix' && c[1] === 'pane-check' && c[2].site === 'chatgpt'), 'the one thing to do runs through the ✅ checklist\'s own fix (ease:fix)');
  assert(/Checking now/.test(rows[0].querySelector('.stp-msg').textContent), 'and the row says what happened');
  const nHealth = t.calls.filter((c) => c[0] === 'health').length;
  d.querySelector('[data-testid="stp-health-again"]').click(); await tick(30);
  assert(t.calls.filter((c) => c[0] === 'health').length === nHealth + 1, '↻ Check again asks again');
  d.querySelector('#stp-health .stp-row[data-id="sd-cutout"] button').click(); await tick(30);
  assert(t.tabClicks.includes('tab-app-images') && !d.getElementById('stp-health'), 'a "tab" todo shows that tab and closes the pop-up');

  console.log('\n== mounted into the 🎛️ Studio tab ==');
  const slot = d.getElementById('studio-slot');
  const m = t.ui.mountHealth(slot);
  await m.ready;
  assert(slot.querySelectorAll('.stp-row').length === 3 && !d.querySelector('.stp-overlay'), 'mountHealth(el) draws the list in place (no pop-up)');
  const slot2 = d.createElement('div'); d.body.appendChild(slot2);
  const mp = t.ui.mountProof(slot2);
  await mp.ready;
  assert(slot2.querySelector('[data-testid="stp-start"]') && /Not run yet/.test(slot2.textContent), 'mountProof(el) draws the run kit in place');
  slot2.remove();

  console.log('\n== 🧪 Prove it on my PC ==');
  t.ui.openProof();
  await tick(30);
  const pr = d.getElementById('stp-proof');
  assert(pr && pr.getAttribute('role') === 'dialog', 'opens as a dialog');
  const up = d.querySelector('#stp-proof [data-testid="stp-upload"]');
  assert(up && up.checked === false, '⬆ upload is NOT ticked by default');
  assert(d.querySelectorAll('#stp-proof [data-step]').length === 6 && [...d.querySelectorAll('#stp-proof input[data-step]')].every((b) => b.checked), 'six steps, all ticked');
  assert(d.querySelector('#stp-proof [data-testid="stp-save"]').disabled, '📤 Save report is off until there is a report');
  d.querySelector('#stp-proof input[data-step="story"]').checked = false;
  d.querySelector('#stp-proof [data-testid="stp-start"]').click();
  await tick(40);
  const run = t.calls.find((c) => c[0] === 'run');
  assert(run && run[1].upload === false && !run[1].steps.includes('story') && run[1].steps.includes('episode'), 'Start sends the ticked steps, upload: false');
  assert(d.querySelector('#stp-proof [data-testid="stp-stop"]').disabled === false && d.querySelector('#stp-proof [data-testid="stp-start"]').disabled, 'while running: ⏹ Stop on, ▶ Start off');
  const stepRows = [...d.querySelectorAll('#stp-proof .stp-step')];
  assert(stepRows.length === 7 && stepRows[2].dataset.state === 'running' && /Running… 12 s/.test(d.querySelector('#stp-proof .stp-sum').textContent), 'the steps live, with the time so far');
  assert(up.disabled, 'the choices are locked while it runs');
  d.querySelector('#stp-proof [data-testid="stp-stop"]').click();
  await tick(40);
  assert(t.calls.some((c) => c[0] === 'stop'), '⏹ Stop asks main to stop');
  const rep = d.querySelector('#stp-proof [data-testid="stp-report"]');
  assert(!rep.hidden && /codes only/.test(rep.textContent), 'when it ends, the codes-only report is shown');
  assert(!d.querySelector('#stp-proof [data-testid="stp-save"]').disabled, '📤 Save report is on');
  d.querySelector('#stp-proof [data-testid="stp-save"]').click();
  await tick(30);
  assert(t.calls.some((c) => c[0] === 'report' && c[1].save === true) && /proof-report-1\.txt/.test(d.querySelector('#stp-proof .stp-sum').textContent), '📤 Save report saves and says the file name');
  const show = d.querySelector('#stp-proof [data-testid="stp-show"]');
  assert(!show.hidden, '📂 Show it appears');
  show.click(); await tick(10);
  assert(t.calls.some((c) => c[0] === 'report' && c[1].show === true), '📂 Show it asks main to show the file');
  // tick upload, start again
  t.st.finished = false;
  up.checked = true;
  d.querySelector('#stp-proof [data-testid="stp-start"]').click();
  await tick(30);
  assert(t.calls.filter((c) => c[0] === 'run').pop()[1].upload === true, 'ticked ⬆ → upload: true');
  d.dispatchEvent(new t.w.KeyboardEvent('keydown', { key: 'Escape' }));
  assert(!d.getElementById('stp-proof'), 'Esc closes it');
  assert(t.calls.filter((c) => c[0] === 'uiLog').every((c) => JSON.stringify(c[2]).length < 80), 'ui log lines are short codes / counts');

  console.log('\n== without the channels (an older build) ==');
  {
    const dom = new JSDOM('<!doctype html><body><div id="x"></div></body>', { runScripts: 'outside-only' });
    dom.window.__STP_NO_AUTOSTART = true;
    dom.window.eval(SRC);
    const ui = dom.window.createStudioProofUI({}, dom.window.document);
    const h = ui.mountHealth(dom.window.document.getElementById('x'));
    await h.ready;
    assert(/not in this build/.test(dom.window.document.getElementById('x').textContent), 'no api.stProof → says so, no crash');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
