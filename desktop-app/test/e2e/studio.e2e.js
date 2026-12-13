'use strict';
// studio.e2e.js — the REAL app's 🎛️ Studio tab with the built-in demo kinds (AUTOINJECTOR_ST_DEMO=1: every step writes
// a small file — no AI, no GPU, nothing public): describe an idea → 📋 start from the "Idea → YouTube series" template →
// the plan editor (an edit is saved as the user's) → ▶ Run → the stage board runs by itself up to the upload, which
// waits for the user → ✔ Go ahead (the "this makes something public" question) → done → the timeline → the asset
// library ("open in workshop"); a "Story → book" project shows the author-consent note on its writing step; the
// projects are saved as studio/<id>/project.json. Screenshots go to SD_SHOT_DIR (or __screenshots__).
//      xvfb-run -a node test/e2e/studio.e2e.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findWindow, makeAsserts, APP_DIR, SHOT_DIR } = require('./helpers');

let electron;
try { electron = require('playwright')._electron; } catch (_) { console.error('needs playwright'); process.exit(2); }

async function main() {
  const { assert, state } = makeAsserts();
  const shotDir = process.env.SD_SHOT_DIR || SHOT_DIR;
  fs.mkdirSync(shotDir, { recursive: true });
  const shot = async (page, name) => { try { await page.screenshot({ path: path.join(shotDir, `${name}.png`) }); } catch (_) {} };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-e2e-'));
  const stDir = path.join(tmp, 'studio');
  const app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', `--user-data-dir=${path.join(tmp, 'userdata')}`],
    cwd: APP_DIR,
    env: Object.assign({}, process.env, {
      AUTOINJECTOR_AKOWE_SERVER: '0', AUTOINJECTOR_SD_HOME: path.join(tmp, 'sdhome'), AUTOINJECTOR_SD_AUTOSTART: '0', AUTOINJECTOR_VIDEO_AUTOSTART: '0',
      AUTOINJECTOR_YT_DIR: path.join(tmp, 'youtube'), AUTOINJECTOR_YT_SCHEDULER: '0', AUTOINJECTOR_AV_DIR: path.join(tmp, 'avatars'),
      AUTOINJECTOR_ST_DIR: stDir, AUTOINJECTOR_ST_DEMO: '1', AUTOINJECTOR_ST_DEMO_MS: '60',
    }),
  });
  try {
    const c = await findWindow(app, '#tab-app-studio', 40000);
    assert(!!c, 'the control panel shows the 🎛️ Studio tab');
    if (!c) throw new Error('no window');
    await c.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
    const dialogs = [];
    c.on('dialog', (d) => { dialogs.push(d.message()); d.accept().catch(() => {}); });
    await c.click('#tab-app-studio');
    await c.waitForSelector('#studio-tab:not([hidden])', { timeout: 10000 });
    assert(await c.evaluate(() => document.body.dataset.appTab === 'studio' && document.getElementById('avatars-tab').hidden && getComputedStyle(document.getElementById('wrap')).display === 'none'), 'the tab opens (the others hidden)');
    await c.waitForSelector('#st-template option[value="youtube-series"]', { state: 'attached', timeout: 10000 });
    assert(await c.$$eval('#st-template option', (o) => o.filter((x) => x.value).length) >= 6, 'the start box offers the templates');
    await shot(c, 'st01-empty');

    // 📋 start from a template
    await c.fill('#st-idea', 'A cozy mystery about a lighthouse keeper\'s cat, as a short YouTube series.');
    await c.selectOption('#st-template', 'youtube-series');
    assert(/steps/.test(await c.textContent('#st-template-about')), 'the template says what it makes');
    await c.click('#btn-st-create');
    await c.waitForSelector('#st-plan-stages .st-plan-stage', { timeout: 10000 });
    const nStages = await c.$$eval('#st-plan-stages .st-plan-stage', (x) => x.length);
    assert(nStages === 5, `the plan editor shows the template's ${nStages} steps`);
    assert((await c.$$eval('#st-list .st-item', (x) => x.length)) === 1, 'the project is in the list');
    await c.fill('#st-logline', 'A cat keeps the light burning.');
    await c.click('#btn-st-save');
    await c.waitForFunction(() => document.getElementById('btn-st-save') && document.getElementById('btn-st-save').disabled, null, { timeout: 10000 });
    const id = await c.evaluate(() => document.querySelector('#st-list .st-item').dataset.id);
    const saved = JSON.parse(fs.readFileSync(path.join(stDir, id, 'project.json'), 'utf8'));
    assert(saved.plan.logline === 'A cat keeps the light burning.' && saved.plan.by === 'you', 'the edit is saved as the user\'s (studio/<id>/project.json)');
    await shot(c, 'st02-plan');

    // ▶ run → the board → the upload waits → ✔ Go ahead
    await c.click('#btn-st-run');
    await c.click('#st-sub-board');
    await c.waitForSelector('#st-board .st-stage[data-stage="upload"][data-state="needs_you"] .st-approve', { timeout: 30000 });
    assert((await c.$$eval('#st-board .st-stage[data-state="done"]', (x) => x.length)) === 4, 'it runs by itself up to the upload, which waits for the user');
    assert(await c.$$eval('#st-board .st-col[data-col="needs_you"] .st-stage', (x) => x.map((e) => e.dataset.stage).join()) === 'upload', 'the upload is in the ✋ Needs you column');
    // #9 the banner follows the project: no longer "Running" once a step waits for the user
    await c.waitForFunction(() => /waiting for you/.test(document.getElementById('st-notice').textContent), null, { timeout: 10000 }).catch(() => {});
    assert(/A step is waiting for you/.test(await c.textContent('#st-notice')) && !/^Running/.test(await c.textContent('#st-notice')), `the banner follows the project's state (“${(await c.textContent('#st-notice')).trim()}”)`);
    // #20 a stage's kind is shown under its title only when it says something new (no bold + grey twice)
    const dup = await c.$$eval('#st-board .st-stage', (els) => els.filter((e) => { const t = e.querySelector('.t'); const k = e.querySelector('.st-kind'); const w = (x) => String(x || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase(); return k && w(k.textContent) === w(t.textContent); }).length);
    assert(dup === 0, 'no board card shows its title twice');
    await shot(c, 'st03-board');
    await c.click('#st-board .st-stage[data-stage="upload"] .st-approve');
    await c.waitForFunction(() => { const s = document.getElementById('st-state'); return s && /Done/.test(s.textContent); }, null, { timeout: 30000 });
    assert(dialogs.some((m) => /makes something public/.test(m)), '✔ Go ahead on an upload asks "this makes something public?" first');
    await c.waitForFunction(() => /Every step is done/.test(document.getElementById('st-notice').textContent), null, { timeout: 10000 }).catch(() => {});
    assert(/Every step is done/.test(await c.textContent('#st-notice')), 'the banner says it is done when it is done');
    const st = await c.evaluate(async (pid) => window.api.st.get(pid), id);
    assert(st.ok && st.project.state === 'done' && st.project.stages.every((s) => s.state === 'done'), 'the project is done');
    await shot(c, 'st04-done');

    // the timeline and the assets
    await c.click('#st-sub-timeline');
    await c.waitForSelector('#st-timeline');
    assert(/Upload/.test(await c.textContent('#st-timeline')), 'the timeline lists the steps');
    await c.click('#st-sub-assets');
    await c.waitForSelector('#st-assets .st-asset', { timeout: 10000 });
    const nAssets = await c.$$eval('#st-assets .st-asset', (x) => x.length);
    assert(nAssets >= 5, `the asset library shows what it made (${nAssets})`);
    assert((await c.$$eval('#st-assets .st-open-tab', (x) => x.length)) >= 1, 'an asset can be opened in its workshop');
    assert(await c.evaluate(() => { const b = document.getElementById('st-main'); return b.scrollWidth <= b.clientWidth + 2; }), 'nothing sticks out sideways');
    await shot(c, 'st05-assets');

    // ✍ the author-consent note on a writing step
    await c.fill('#st-idea', 'A short story about the lighthouse cat.');
    await c.selectOption('#st-template', 'story-book');
    await c.click('#btn-st-create');
    await c.waitForFunction(() => document.querySelectorAll('#st-list .st-item').length === 2, null, { timeout: 10000 });
    await c.click('#st-sub-plan');
    await c.waitForSelector('#st-plan-stages .st-consent', { timeout: 10000 });
    assert(/counts as your OK as the author/.test(await c.textContent('#st-plan-stages .st-consent')), 'a writing step says that starting it is the user\'s OK as the author');
    const s2 = await c.evaluate(async () => window.api.st.status());
    assert(s2.ok && s2.projects === 2 && s2.running.length === 0 && s2.needs_you.length === 0, 'st:status: two projects, nothing running, nothing waiting');
    await shot(c, 'st06-consent');

    // #20 the kind dropdowns show their whole label (no "The cast (avat")
    const cut = await c.$$eval('#st-plan-stages .st-plan-stage > select', (sels) => sels.filter((sel) => {
      const m = document.createElement('span'); const cs = getComputedStyle(sel);
      m.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${cs.font};`;
      m.textContent = sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].textContent : '';
      document.body.append(m); const w = m.offsetWidth; m.remove();
      return w > sel.clientWidth - 8; // the arrow and padding take a little
    }).map((sel) => sel.value));
    assert(cut.length === 0, `the step-kind dropdowns are wide enough for their labels (${cut.join(', ') || 'none cut'})`);
    // #10 a blank title is not "saved" (the old one quietly coming back): the user is told and the field is focused
    const pid2 = await c.evaluate(() => document.querySelector('#st-head .st-card').dataset.id);
    const before = JSON.parse(fs.readFileSync(path.join(stDir, pid2, 'project.json'), 'utf8')).title;
    await c.fill('#st-title', '   ');
    await c.click('#btn-st-save');
    await c.waitForFunction(() => /Give the project a title/.test(document.getElementById('st-notice').textContent), null, { timeout: 5000 }).catch(() => {});
    assert(/Give the project a title/.test(await c.textContent('#st-notice')) && !/Plan saved/.test(await c.textContent('#st-notice')), 'a blank title → "Give the project a title." (not "Plan saved.")');
    assert(await c.evaluate(() => document.activeElement && document.activeElement.id === 'st-title'), 'the title field gets the focus');
    assert(JSON.parse(fs.readFileSync(path.join(stDir, pid2, 'project.json'), 'utf8')).title === before, 'nothing was saved');
    // #18 a long unbroken title wraps instead of pushing the page sideways
    await c.fill('#st-title', 'L'.repeat(200));
    await c.click('#btn-st-save');
    await c.waitForFunction(() => /Plan saved/.test(document.getElementById('st-notice').textContent), null, { timeout: 5000 }).catch(() => {});
    await c.click('#st-sub-board');
    const wide = await c.evaluate(() => { const b = document.getElementById('st-body'); return { sw: b.scrollWidth, cw: b.clientWidth }; });
    assert(wide.sw <= wide.cw + 2, `a 200-letter title does not overflow the Studio (#st-body ${wide.sw} vs ${wide.cw})`);
    await shot(c, 'st07-long-title');

    // 🩺 / 🧪 proof's panels (st-proof-ui.js, in this build): mounted in the tab when it opens
    await c.waitForSelector('#st-health:not([hidden])', { timeout: 5000 });
    assert(await c.evaluate(() => !!window.StudioProof && document.getElementById('st-health-body').childElementCount > 0 && document.getElementById('st-proof-body').childElementCount > 0 && !document.getElementById('btn-st-proof').hidden), 'the real 🩺 Health and 🧪 Prove it panels are mounted in the tab');
    await c.evaluate(() => { window.__opened = []; window.StudioProof.openHealth = () => window.__opened.push('health'); window.StudioProof.openProof = () => window.__opened.push('proof'); });
    await c.click('#btn-st-health'); await c.click('#btn-st-proof');
    assert((await c.evaluate(() => window.__opened.join())) === 'health,proof', 'the 🩺 / 🧪 buttons open them as pop-ups');
  } catch (e) {
    assert(false, `error: ${e && e.message}`);
  } finally {
    await app.close().catch(() => {});
  }
  console.log(`\n${state.passed} passed, ${state.failed} failed`);
  process.exit(state.failed ? 1 : 0);
}
main();
