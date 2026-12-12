'use strict';
// studio-health.e2e.js — the REAL app (fake AI sites, Akọwe off, nothing connected): ❓ Help → 🩺 Studio health opens
// and lists every part from its own check; ❓ Help → 🧪 Prove it on my PC opens with ⬆ upload NOT ticked; a proof run of
// just the 🩺 step finishes, its report is codes only (no paths), and 📤 Save report writes it into the logs folder.
//   xvfb-run -a node test/e2e/studio-health.e2e.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findWindow, makeAsserts, APP_DIR, SHOT_DIR } = require('./helpers');

let electron;
try { electron = require('playwright')._electron; } catch (_) { console.error('needs playwright'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function findFiles(dir, re, out = [], depth = 0) {
  if (depth > 6) return out;
  let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of list) { const p = path.join(dir, e.name); if (e.isDirectory()) findFiles(p, re, out, depth + 1); else if (re.test(e.name)) out.push(p); }
  return out;
}

async function main() {
  const { assert, state } = makeAsserts();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-health-e2e-'));
  const userData = path.join(tmp, 'userdata');
  fs.mkdirSync(userData, { recursive: true });
  const fake = 'file://' + path.join(APP_DIR, 'test', 'fixtures', 'fake-chat.html');
  const app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', `--user-data-dir=${userData}`],
    cwd: APP_DIR,
    env: Object.assign({}, process.env, {
      HOME: tmp, AUTOINJECTOR_EASE_AUTO: '0', AUTOINJECTOR_AKOWE_SERVER: '0', AUTOINJECTOR_CHECKIN: '0', AUTOINJECTOR_BRIDGE: '0', AUTOINJECTOR_HEALTH: '0',
      AUTOINJECTOR_CONTENT_SCAN: '0', AUTOINJECTOR_SD_AUTOSTART: '0', AUTOINJECTOR_SD_HOME: path.join(tmp, 'sdhome'), AUTOINJECTOR_SD_MODEL_DIRS: path.join(tmp, 'models'),
      AUTOINJECTOR_SITE_URL_CHATGPT: fake, AUTOINJECTOR_SITE_URL_CLAUDE: fake, AUTOINJECTOR_SITE_URL_GEMINI: fake,
      NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
    }),
  });
  let saved = null;
  try {
    const c = await findWindow(app, '#up-zone-compose', 40000);
    assert(!!c, 'the control panel appears');
    if (!c) throw new Error('no window');

    console.log('\n== ❓ Help → 🩺 Studio health ==');
    await c.waitForFunction(() => !!window.StudioProof, null, { timeout: 15000 }).catch(() => {});
    await c.click('#btn-ease-help');
    const items = await c.$$eval('.ease-menu button', (bs) => bs.map((b) => b.textContent));
    assert(items.includes('🩺 Studio health') && items.includes('🧪 Prove it on my PC'), `❓ Help has both items (${items.join(' | ')})`);
    await c.click('#ease-m-st-health');
    await c.waitForSelector('#stp-health .stp-row', { timeout: 40000 }).catch(() => {});
    const rows = await c.$$eval('#stp-health .stp-row', (rs) => rs.map((r) => ({ id: r.dataset.id, s: r.dataset.status })));
    const ids = rows.map((r) => r.id);
    assert(rows.length >= 12, `the one list has every part (${rows.length} rows)`);
    for (const id of ['akowe', 'sd', 'sd-face', 'sd-cutout', 'video', 'ffmpeg', 'voice', 'youtube', 'phone']) assert(ids.includes(id), `row: ${id}`);
    assert(ids.some((x) => /^(pane|lane)-chatgpt$/.test(x)), 'a row for ChatGPT (its lane, or its pane)');
    assert(rows.every((r) => ['ok', 'warn', 'bad'].includes(r.s)), 'every row is ✅ / ⚠️ / ❌');
    assert(await c.$('#stp-health[role="dialog"]') !== null, 'a dialog (the AI panes step aside)');
    try { fs.mkdirSync(SHOT_DIR, { recursive: true }); await c.screenshot({ path: path.join(SHOT_DIR, 'studio-health.png') }); } catch (_) {}
    await c.keyboard.press('Escape');
    await sleep(300);
    assert(!(await c.$('#stp-health')), 'Esc closes it');

    console.log('\n== ❓ Help → 🧪 Prove it on my PC (the 🩺 step only) ==');
    await c.click('#btn-ease-help');
    await c.click('#ease-m-st-proof');
    await c.waitForSelector('#stp-proof [data-testid="stp-start"]', { timeout: 10000 });
    assert((await c.$eval('#stp-proof [data-testid="stp-upload"]', (b) => b.checked)) === false, '⬆ upload is not ticked');
    await c.$$eval('#stp-proof input[data-step]', (bs) => bs.forEach((b) => { b.checked = b.dataset.step === 'health'; }));
    await c.click('#stp-proof [data-testid="stp-start"]');
    await c.waitForSelector('#stp-proof [data-testid="stp-report"]:not([hidden])', { timeout: 90000 }).catch(() => {});
    const states = await c.$$eval('#stp-proof .stp-step', (ss) => ss.map((s) => `${s.dataset.step}:${s.dataset.state}`));
    assert(states.includes('health:done') && states.includes('story:skipped') && states.includes('upload:skipped'), `the run: ${states.join(' ')}`);
    const text = await c.$eval('#stp-proof [data-testid="stp-report"]', (e) => e.textContent).catch(() => '');
    assert(/codes only/.test(text) && !text.includes(tmp) && !/[A-Za-z]:\\|\/home\/|\/Users\//.test(text), 'the report on screen is codes only (no paths)');
    await c.click('#stp-proof [data-testid="stp-save"]');
    await sleep(1500);
    assert(/proof-report-.*\.txt/.test(await c.$eval('#stp-proof .stp-sum', (e) => e.textContent)), '📤 Save report says the file name');
    // the logs folder of "stuff and thing" (next to the app in a test run, or under HOME)
    const name = ((await c.$eval('#stp-proof .stp-sum', (e) => e.textContent)).match(/proof-report-[\w-]+\.txt/) || [])[0];
    const files = [...findFiles(tmp, /^proof-report-.*\.txt$/), ...findFiles(path.join(APP_DIR, '..', 'stuff and thing', 'logs'), /^proof-report-.*\.txt$/)].filter((f) => path.basename(f) === name);
    saved = files[0] || null;
    assert(files.length === 1 && /[\\/]logs[\\/]/.test(files[0]), 'the file is in the logs folder');
    if (files[0]) { const t = fs.readFileSync(files[0], 'utf8'); assert(t.includes('"kind":"autoinjector-proof-report"') && !t.includes(tmp) && !t.includes(APP_DIR), 'the saved file is the codes-only report'); }
  } finally {
    let t = null;
    const done = await Promise.race([app.close().then(() => true, () => true), new Promise((r) => { t = setTimeout(() => r(false), 20000); })]);
    clearTimeout(t);
    if (!done) { try { const pr = app.process && app.process(); if (pr && pr.pid) process.kill(pr.pid, 'SIGKILL'); } catch (_) {} }
    if (saved) { try { fs.unlinkSync(saved); } catch (_) {} }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n${state.passed} passed, ${state.failed} failed`);
  process.exit(state.failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
