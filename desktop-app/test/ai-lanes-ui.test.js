// test/ai-lanes-ui.test.js — 🔀 AI lanes in the control panel (ai-lanes-ui.js) in jsdom, against a stub window API:
//   * ⚙ More settings → 🔀 AI lanes: "Official only" + its trade-off, per AI the lanes in order, the API lane switch,
//     a key field that only ever SENDS the key (cleared at once, never shown), the model, the local lane, tests,
//     this month's use, 🌅 "Check every page now"; switch notices show in plain words
//   * the line on each AI's 🎯 card ("🔀 Lanes: 🌐 web pane ✓ → …" + ⚙ Change)
//   * the real controls.html has the section and loads the script
// Run: node test/ai-lanes-ui.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { createLanesUI } = require('../ai-lanes-ui');
const lanesLib = require('../ai-lanes');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const KEY = 'sk-test-UIKEY-0123456789abcdef';

(async () => {
  // a real lanes engine behind a stub window API (fake panes, no fetch)
  const keys = {};
  const lanes = lanesLib.createLanes({ secrets: { available: () => true, has: (w) => !!keys[w], get: (w) => keys[w] || '' }, fetch: async () => { throw new Error('no network in tests'); },
    panes: { ask: async () => ({ ok: true, text: 'x' }), problem: () => null, state: () => ({ state: 'ok' }) }, local: { ask: async () => ({ ok: true, text: 'READY' }), ready: () => true } });
  const sent = [];
  let onLanes = null;
  const api = {
    lanesGet: async () => Object.assign(lanes.get(), { keys: Object.fromEntries(lanesLib.SITES.map((w) => [w, !!keys[w]])) }),
    lanesStatus: async () => lanes.status(),
    lanesSet: async (p) => { sent.push(JSON.parse(JSON.stringify(p))); if (p.key) { keys[p.key.who] = p.key.value; } if (p.clearKey) delete keys[p.clearKey]; const q = Object.assign({}, p); delete q.key; delete q.clearKey; const r = lanes.set(q); r.keys = Object.fromEntries(lanesLib.SITES.map((w) => [w, !!keys[w]])); return r; },
    lanesTest: async (p) => (p.daily ? { ok: true, reports: [{ who: 'chatgpt', code: 'NO_REPLY_FOUND', text: "ChatGPT's page changed — I switched to its API lane (paid, your key) until it works again." }] } : p.lane === 'web' ? { ok: true, message: 'Checking ChatGPT\'s page now' } : lanes.test(p)),
    onLanes: (cb) => { onLanes = cb; },
  };
  const dom = new JSDOM(`<!doctype html><body><details id="lanes-sec"><summary>🔀</summary><div id="lanes-settings"></div></details>
    <div class="pick-menu picker-card" id="pick-menu-claude"><div class="pick-status"></div></div></body>`);
  const doc = dom.window.document;
  const ui = createLanesUI({ win: dom.window, doc, api });
  await tick(40);

  console.log('⚙ More settings → 🔀 AI lanes');
  const host = doc.getElementById('lanes-settings');
  assert(doc.getElementById('lanes-official-only') && !doc.getElementById('lanes-official-only').checked, '"Official only" is there, off');
  assert(/terms of use/.test(doc.getElementById('lanes-official-why').textContent) && /paid per answer/.test(doc.getElementById('lanes-official-why').textContent) && /free/.test(doc.getElementById('lanes-official-why').textContent), 'it explains the trade-off (terms vs cost)');
  assert(['chatgpt', 'claude', 'gemini'].every((w) => host.querySelector(`.lanes-who[data-who="${w}"]`)), 'a box per AI');
  const claudeBox = host.querySelector('.lanes-who[data-who="claude"]');
  assert([...claudeBox.querySelectorAll('.lanes-chip')].map((c) => c.dataset.lane).join() === 'web,api,local', 'the lanes in order: web → API → local');
  assert(/in use/.test(claudeBox.querySelector('.lanes-chip[data-lane="web"]').textContent) && /off/.test(claudeBox.querySelector('.lanes-chip[data-lane="api"]').textContent), 'the web pane is in use, the API lane is off');
  assert(doc.getElementById('lanes-model-claude').value === 'claude-opus-5-5', 'the model field shows the default model');

  console.log('the key: sent once, never shown');
  const keyField = doc.getElementById('lanes-key-claude');
  assert(keyField.type === 'password', 'the key field is a password field');
  keyField.value = KEY;
  doc.getElementById('lanes-key-save-claude').click();
  await tick(40);
  assert(sent.some((p) => p.key && p.key.who === 'claude' && p.key.value === KEY), 'Save key sends it to main');
  assert(!doc.body.innerHTML.includes(KEY) && doc.getElementById('lanes-key-claude').value === '', 'the page never shows it again (the field is empty)');
  assert(/key saved/.test(host.querySelector('.lanes-who[data-who="claude"] .lanes-key-state').textContent) && doc.getElementById('lanes-key-rm-claude'), '"✓ key saved" + Remove key');

  console.log('switching lanes');
  const on = doc.getElementById('lanes-api-on-claude');
  on.checked = true; on.dispatchEvent(new dom.window.Event('change'));
  await tick(40);
  assert(sent.some((p) => p.api && p.api.claude && p.api.claude.enabled === true), 'the API switch sends api.claude.enabled');
  assert(/small charge on your key/.test(doc.getElementById('lanes-msg').textContent), 'and says it costs money');
  const up = host.querySelector('.lanes-who[data-who="claude"] .lanes-up');
  up.click();
  await tick(40);
  assert(sent.some((p) => p.order && p.order.claude && p.order.claude.join() === 'api,web,local'), '↑ moves the API lane before the web pane');
  const loc = doc.getElementById('lanes-local-on-gemini');
  loc.checked = true; loc.dispatchEvent(new dom.window.Event('change'));
  await tick(40);
  assert(lanes.settings().localFor.gemini === true, 'the local lane switch saves localFor');
  const model = doc.getElementById('lanes-model-gemini');
  model.value = 'bad model!'; model.dispatchEvent(new dom.window.Event('change'));
  await tick(40);
  assert(doc.getElementById('lanes-msg').dataset.tone === 'err', 'a bad model name is refused with a message');
  const pin = doc.getElementById('lanes-price-in-claude'); pin.value = '3'; pin.dispatchEvent(new dom.window.Event('change'));
  await tick(40);
  assert(lanes.settings().prices.claude.in === 3, 'the user\'s price is saved (for the estimate only)');

  console.log('tests and the daily check');
  host.querySelector('[data-test="gemini:local"]').click();
  await tick(60);
  assert(/works/.test(doc.getElementById('lanes-test-msg-gemini').textContent), '🧪 Test local model → "works", shown right under Gemini\'s 🧪 buttons (not the far-off bottom line)');
  // report #8: a refused test ("switch the API lane on first") also shows next to the button pressed, not off-screen
  const apiWasOn = lanes.get().settings.api.chatgpt.enabled;
  lanes.set({ api: { chatgpt: { enabled: false } } }); await ui.refresh();
  host.querySelector('[data-test="chatgpt:api"]').click();
  await tick(60);
  const tmC = doc.getElementById('lanes-test-msg-chatgpt');
  assert(tmC && /Switch ChatGPT's API lane on first/.test(tmC.textContent) && tmC.dataset.tone === 'err' && tmC.closest('[data-who]').dataset.who === 'chatgpt', '🧪 a refused API test is shown under ChatGPT\'s own 🧪 buttons, as an error');
  assert(!/Switch ChatGPT's API lane/.test(doc.getElementById('lanes-test-msg-gemini').textContent), '… and only there (Gemini\'s line is not touched)');
  lanes.set({ api: { chatgpt: { enabled: apiWasOn } } }); await ui.refresh();
  doc.getElementById('lanes-daily-now').click();
  await tick(60);
  assert(/ChatGPT's page changed — I switched to its API lane/.test(doc.getElementById('lanes-msg').textContent), '🌅 Check every page now → the warning in plain words');

  console.log('"Official only"');
  const oo = doc.getElementById('lanes-official-only');
  oo.checked = true; oo.dispatchEvent(new dom.window.Event('change'));
  await tick(40);
  assert(lanes.officialOnly() && !host.querySelector('.lanes-chip[data-lane="web"]') && !host.querySelector('[data-test$=":web"]'), 'on: the web lane and its test are gone from every AI');
  oo.checked = false; oo.dispatchEvent(new dom.window.Event('change'));
  await tick(40);

  console.log('the 🎯 card line and live notices');
  const card = doc.getElementById('pick-menu-claude');
  ui.renderCard('claude', card);
  const line = card.querySelector('.pk-lanes');
  assert(line && /🔀 Lanes: 🔑 API ✓ → 🌐 web pane → 💻 local model \(off\)/.test(line.textContent), `the card shows the lanes in order and which one is used (${line && line.textContent})`);
  assert(line.nextElementSibling && line.nextElementSibling.classList.contains('pick-status'), 'it sits above the card\'s status line');
  line.querySelector('.pk-lanes-open').click();
  await tick(40);
  assert(doc.getElementById('lanes-sec').open, '⚙ Change opens the 🔀 AI lanes section');
  // report #5: open() (🩺 Studio health's "🔀 Open the AI lanes" uses it) opens, scrolls to and highlights the section
  doc.getElementById('lanes-sec').open = false;
  let scrolled = 0; doc.getElementById('lanes-sec').scrollIntoView = () => { scrolled++; };
  const opened = await ui.open();
  assert(opened === true && doc.getElementById('lanes-sec').open && scrolled >= 1 && doc.getElementById('lanes-sec').classList.contains('lanes-flash'), 'open(): the section is opened, scrolled into view and highlighted');
  // re-test N2: the heading must not land behind the sticky User Panel
  { const up = doc.getElementById('col-userpanel') || doc.body.appendChild(Object.assign(doc.createElement('div'), { id: 'col-userpanel' }));
    up.style.position = 'sticky'; up.getBoundingClientRect = () => ({ height: 240, top: 0, bottom: 240, left: 0, right: 800, width: 800 });
    await ui.open();
    assert(doc.getElementById('lanes-sec').style.scrollMarginTop === '248px', `open(): it stops below the sticky User Panel (scroll-margin-top ${doc.getElementById('lanes-sec').style.scrollMarginTop})`);
    up.style.position = 'static'; await ui.open();
    assert(doc.getElementById('lanes-sec').style.scrollMarginTop === '8px', 'a User Panel that does not stick (narrow page) leaves no gap'); }
  onLanes({ type: 'switched', who: 'gemini', text: "Gemini's page changed — I switched to its local model lane." });
  await tick(40);
  assert(/🔀 Gemini's page changed/.test(doc.getElementById('lanes-msg').textContent), 'a switch is shown as it happens');

  console.log('the real control panel');
  const html = fs.readFileSync(path.join(__dirname, '..', 'controls.html'), 'utf8');
  assert(/id="lanes-sec"/.test(html) && /id="lanes-settings"/.test(html) && /<script src="ai-lanes-ui.js">/.test(html), 'controls.html has the section and loads ai-lanes-ui.js');
  assert(/AiLanesUI\.renderCard\(site, menu\)/.test(fs.readFileSync(path.join(__dirname, '..', 'controls.js'), 'utf8')), 'controls.js puts the lanes line on each 🎯 card');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert(['ai-lanes.js', 'ai-lanes-main.js', 'ai-lanes-ui.js'].every((f) => pkg.build.files.includes(f)), 'the three files ship in the installed app');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
