'use strict';
// akowe-reconnect.e2e.js — 🎯 Reconnect from Akọwe's ⚡ Make-a-book window, end to end in the REAL app: AutoInjector
// starts the real Akọwe (../akowe), the 📖 tab's page gets window.autoInjectorHost (akowe-view-preload.js), the ⚡
// window shows one 🎯 Reconnect button per AI, and pressing Claude's switches to the 🤖 tab with Claude's 🎯 card open
// and the 🔢 number teach started. The control panel itself has no such door.
//   xvfb-run -a node test/e2e/akowe-reconnect.e2e.js
// Env: AKOWE_E2E_PYTHON (default python3) — a Python 3.10+ with jsonschema.
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { makeAsserts, APP_DIR } = require('./helpers');
const electron = require('playwright')._electron;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function freePort() {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}
async function until(fn, ms, every = 250) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (_) {} await sleep(every); }
  return null;
}

async function main() {
  const { assert, state } = makeAsserts();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-reconnect-home-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-reconnect-akowe-'));
  const fake = 'file://' + path.join(APP_DIR, 'test', 'fixtures', 'fake-chat.html');
  const app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'], cwd: APP_DIR,
    env: Object.assign({}, process.env, {
      HOME: home, AKOWE_DATA: data, AUTOINJECTOR_AKOWE_SERVER: '1', AUTOINJECTOR_AKOWE_PYTHON: process.env.AKOWE_E2E_PYTHON || 'python3',
      AUTOINJECTOR_AKOWE_PORT: String(await freePort()), AUTOINJECTOR_CHECKIN: '0', AUTOINJECTOR_BRIDGE: '0',
      AUTOINJECTOR_SITE_URL_CHATGPT: fake, AUTOINJECTOR_SITE_URL_CLAUDE: fake, AUTOINJECTOR_SITE_URL_GEMINI: fake,
      NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
    }),
  });
  try {
    const controls = await until(async () => { for (const w of app.windows()) { if (await w.$('#tab-app-akowe').catch(() => null)) return w; } return null; }, 40000, 400);
    assert(!!controls, 'the control panel appears');
    if (!controls) return 1;
    const st = await until(async () => { const s = await controls.evaluate(() => window.api.akoweServerStatus()); return s && (s.phase === 'running' || s.phase === 'failed') ? s : null; }, 90000, 300);
    assert(st && st.phase === 'running', `the Akọwe server is running (${st && st.phase})`);
    if (!st || st.phase !== 'running') return 1;
    assert(await controls.evaluate(() => typeof window.autoInjectorHost === 'undefined'), 'the control panel has no autoInjectorHost (only the Akọwe view does)');

    await controls.click('#tab-app-akowe');
    const page = await until(async () => app.windows().find((w) => { try { return w.url().startsWith(`http://127.0.0.1:${st.port}/`); } catch (_) { return false; } }), 30000, 300);
    assert(!!page, 'the Akọwe page loads in the tab');
    if (!page) return 1;
    await page.waitForSelector('main h1, h1', { state: 'visible', timeout: 30000 });
    const host = await page.evaluate(() => { const x = window.autoInjectorHost; return x ? { v: x.version, keys: Object.keys(x).sort().join() } : null; });
    assert(host && host.v === 1 && host.keys === 'reconnect,sites,version', `the Akọwe page has window.autoInjectorHost v1 with two calls (${JSON.stringify(host)})`);
    const sites = await page.evaluate(() => window.autoInjectorHost.sites());
    assert(sites && sites.ok && ['chatgpt', 'claude', 'gemini'].every((s) => sites.sites[s] && typeof sites.sites[s].state === 'string'), 'sites(): AutoInjector answers the three AIs\' states');
    const bad = await page.evaluate(() => window.autoInjectorHost.reconnect('grok'));
    assert(bad && bad.error === 'BAD_SITE', 'an unknown site is refused');

    // the ⚡ window: ➕ New book → ⚡ AI writes the whole book
    await page.evaluate(() => { location.hash = '#/start'; });
    await page.click('[data-testid=start-ai]', { timeout: 20000 });
    await page.waitForSelector('#mab-dialog[open] [data-testid=mb-reconnect-claude]', { timeout: 20000 });
    const labels = await page.$$eval('#mab-dialog [data-testid^=mb-reconnect-]', (els) => els.filter((e) => e.dataset.site).map((e) => e.textContent));
    assert(labels.length === 3 && /Reconnect ChatGPT/.test(labels[0]) && /Reconnect Claude/.test(labels[1]) && /Reconnect Gemini/.test(labels[2]), `one 🎯 Reconnect button per AI (${labels.join(' | ')})`);
    await page.click('#mab-dialog [data-testid=mb-reconnect-claude]');
    const tab = await until(() => controls.evaluate(() => document.body.dataset.appTab === 'main'), 10000, 200);
    assert(!!tab, 'AutoInjector switched to its 🤖 tab');
    const open = await until(() => controls.evaluate(() => { const m = document.getElementById('pick-menu-claude'); return !!m && !m.classList.contains('collapsed'); }), 8000, 200);
    assert(!!open, 'Claude\'s 🎯 card is open');
    const msg = await until(() => page.evaluate(() => { const m = document.querySelector('[data-testid=mb-reconnect-msg]'); return m && !/Opening/.test(m.textContent) ? m.textContent : null; }), 15000, 200);
    assert(!!msg, `the Akọwe window says what happened (${msg})`);
    const teach = await controls.evaluate(() => window.api.pickerStatus('claude'));
    const started = /Type \d{4} into Claude/.test(msg || '');
    if (started) assert(!!(teach && teach.repair && teach.repair.teach && teach.repair.teach.active), 'the 🔢 number teach is running for Claude');
    else assert(/Active box|checking Claude|couldn’t start/.test(msg || ''), 'or the plain reason it could not start yet');
    if (started) {
      const again = await page.evaluate(() => window.autoInjectorHost.reconnect('claude'));
      assert(again && again.ok && again.already, 'pressing again while it runs just brings the card forward');
      await controls.evaluate(() => window.api.selfRepairTeachCancel('claude'));
    }
  } finally {
    await app.close().catch(() => {});
  }
  console.log(`\n${state.passed} passed, ${state.failed} failed`);
  return state.failed ? 1 : 0;
}

main().then((code) => process.exit(code)).catch((e) => { console.error(e); process.exit(1); });
