'use strict';
// story-board.e2e.js — the REAL app: 🎛️ Studio → 📄 Bring in a story (a Word file, then a PDF, then a broken file) →
// 📖 Read it (chapters, ◀ ▶) → 🎞 Storyboard: 6 frames, storybook look → ▶ Make the pictures with a fake Forge →
// six SQUARE frames → ▶ Play the sequence → ✏ one frame → 📸 storyboard sheet → 🧠 / 🎛️ a Studio project from it.
//      xvfb-run -a node test/e2e/story-board.e2e.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findWindow, makeAsserts, APP_DIR, SHOT_DIR } = require('./helpers');
const { fakeA1111 } = require('../fixtures/fake-sd');

let electron;
try { electron = require('playwright')._electron; } catch (_) { console.error('needs playwright'); process.exit(2); }
const FIX = path.join(__dirname, '..', 'fixtures', 'stories');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { assert, state } = makeAsserts();
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const shot = async (page, name) => { try { await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) }); } catch (_) {} };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'story-e2e-'));
  const stDir = path.join(tmp, 'studio');
  const forge = await fakeA1111({ flavor: 'forge' });
  const app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', `--user-data-dir=${path.join(tmp, 'userdata')}`],
    cwd: APP_DIR,
    env: Object.assign({}, process.env, { AUTOINJECTOR_AKOWE_SERVER: '0', AUTOINJECTOR_SD_AUTOSTART: '0', AUTOINJECTOR_SD_HOME: path.join(tmp, 'sdhome'), AUTOINJECTOR_ST_DIR: stDir, AUTOINJECTOR_ST_DEMO: '1' }),
  });
  // the file dialog hands over the file this test names (a person would pick it)
  const pickNext = (file) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => (f ? { canceled: false, filePaths: [f] } : { canceled: true, filePaths: [] }); }, file);
  try {
    const c = await findWindow(app, '#tab-app-studio', 40000);
    if (!c) throw new Error('no window');
    await c.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
    const con = await c.evaluate((u) => window.api.sd.connect(u), forge.base);
    assert(con && con.ok, 'a fake Forge is connected (the picture engine)');
    await c.click('#tab-app-studio');
    await c.waitForSelector('#sb-stories', { timeout: 15000 }).catch(() => {});
    assert(!!(await c.$('#btn-sb-pick')), '🎛️ Studio shows 📄 Your stories with ➕ Bring in a story');

    console.log('\n== 📄 bring in a Word file ==');
    await pickNext(path.join(FIX, 'keeper.docx'));
    await c.click('#btn-sb-pick');
    await c.waitForSelector('#sb-title', { timeout: 15000 }).catch(() => {});
    assert(/The Keeper's Light/.test(await c.textContent('#sb-title').catch(() => '')), 'the story room opens with its title');
    assert(/Word document “keeper\.docx” · 189 words · 3 chapters/.test(await c.textContent('#sb-meta')), 'it says what it read: Word document, 189 words, 3 chapters');
    assert(await c.isHidden('#st-head'), 'the room takes the place of the project view');
    assert(/Chapter One: The Lamp/.test(await c.textContent('#sb-read-text')) && /Mara climbed the iron stairs/.test(await c.textContent('#sb-read-text')), '📖 Read shows chapter one\'s text');
    await shot(c, 'story-01-read');
    await c.click('#btn-sb-next');
    assert(/At dawn a small red boat/.test(await c.textContent('#sb-read-text')), '▶ goes to chapter two');
    await c.selectOption('#sb-chapter', '2');
    assert(/the great lamp went dark/.test(await c.textContent('#sb-read-text')), 'the chapter list jumps to chapter three');
    assert(!!(await c.$('#btn-sb-read')), '🔊 Read aloud is there');
    assert((await c.$$('#sb-list .sb-item')).length === 1, 'it is listed under 📄 Your stories');

    console.log('\n== 🎞 storyboard: plan, then make square pictures ==');
    await c.click('#sb-tab-board');
    assert(/Nothing is drawn until you press/.test(await c.textContent('#sb-progress')), 'nothing is drawn before you say so');
    await c.selectOption('#sb-count', '6');
    await c.selectOption('#sb-look', 'storybook');
    await c.click('#btn-sb-plan');
    await c.waitForSelector('.sb-frame', { timeout: 10000 }).catch(() => {});
    assert((await c.$$('.sb-frame')).length === 6, '📋 six frames planned');
    const caps = await c.$$eval('.sb-cap', (els) => els.map((e) => e.textContent));
    assert(caps.length === 6 && /Mara climbed/.test(caps[0]) && caps.every((x) => x.length > 20), `each frame shows its moment from the story ("${caps[0].slice(0, 40)}…")`);
    await shot(c, 'story-02-planned');
    await c.click('#btn-sb-make');
    await c.waitForFunction(() => document.querySelectorAll('.sb-frame[data-state="done"] img').length === 6, null, { timeout: 60000 }).catch(() => {});
    assert((await c.$$('.sb-frame[data-state="done"] img')).length === 6, 'six pictures made, shown as they are done');
    const sq = await c.$$eval('.sb-sq', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return Math.abs(r.width - r.height) < 2; }));
    assert(sq.length === 6 && sq.every(Boolean), 'every frame is shown SQUARE');
    const last = forge.state.lastTxt2img || {};
    assert(last.width && last.width === last.height && forge.state.txt2imgCalls >= 6, `Forge was asked for square pictures (${last.width}×${last.height}, ${forge.state.txt2imgCalls} pictures)`);
    assert(/storybook illustration/.test(last.prompt || ''), 'with the storybook look in the prompt');
    await c.waitForFunction(() => /storyboard is ready/.test((document.getElementById('sb-note') || {}).textContent || ''), null, { timeout: 10000 }).catch(() => {});
    assert(/storyboard is ready — 6 of 6/.test(await c.textContent('#sb-note')), '"✅ The storyboard is ready — 6 of 6"');
    await shot(c, 'story-03-storyboard');

    console.log('\n== ▶ play the sequence ==');
    await c.click('#btn-sb-play');
    await c.waitForSelector('#sb-player', { timeout: 5000 }).catch(() => {});
    assert(/Frame 1 · 1 of 6 · Chapter One/.test(await c.textContent('#sb-player').catch(() => '')), 'the player opens on frame 1');
    await shot(c, 'story-04-player');
    await c.keyboard.press('ArrowRight');
    assert(/Frame 2 · 2 of 6/.test(await c.textContent('#sb-player')), '→ shows the next frame');
    await c.keyboard.press('Escape');
    assert(!(await c.$('#sb-player')), 'Esc closes it');

    console.log('\n== ✏ one frame, 📸 the sheet ==');
    await c.click('#sb-frame-3 .sb-edit');
    await c.fill('#sb-frame-3 textarea', 'Mara holding a lantern on the spiral stairs, storybook illustration');
    await c.click('#sb-frame-3 >> text=💾 Save and redraw');
    await c.waitForFunction(() => /storyboard is ready|Stopped/.test(document.getElementById('sb-note').textContent), null, { timeout: 20000 }).catch(() => {});
    assert(/Mara holding a lantern on the spiral stairs/.test((forge.state.lastTxt2img || {}).prompt || ''), '💾 Save and redraw draws frame 3 again with the new words');
    await c.click('#btn-sb-sheet');
    await c.waitForFunction(() => /Saved the storyboard sheet/.test(document.getElementById('sb-note').textContent), null, { timeout: 15000 }).catch(() => {});
    const storyDir = fs.readdirSync(path.join(stDir, 'stories')).find((x) => /^sty-/.test(x));
    const sheet = storyDir && fs.readdirSync(path.join(stDir, 'stories', storyDir)).find((x) => /^storyboard-.*\.png$/.test(x));
    assert(!!sheet && fs.statSync(path.join(stDir, 'stories', storyDir, sheet)).size > 20000, '📸 a storyboard sheet PNG is saved in the story folder');
    assert(fs.readdirSync(path.join(stDir, 'stories', storyDir, 'frames')).length >= 7, 'the frames are kept in the story\'s own folder');

    console.log('\n== a PDF, and a broken file ==');
    await pickNext(path.join(FIX, 'keeper-libreoffice.pdf'));
    await c.click('#btn-sb-pick');
    await c.waitForFunction(() => /PDF/.test((document.getElementById('sb-meta') || {}).textContent || ''), null, { timeout: 10000 }).catch(() => {});
    assert(/PDF “keeper-libreoffice\.pdf” · 189 words · 3 chapters/.test(await c.textContent('#sb-meta')), 'a PDF reads the same story');
    await pickNext(path.join(FIX, 'broken.docx'));
    await c.click('#btn-sb-pick');
    await c.waitForFunction(() => (document.getElementById('sb-note') || {}).dataset && document.getElementById('sb-note').dataset.tone === 'error', null, { timeout: 10000 }).catch(() => {});
    assert(/looks damaged/.test(await c.textContent('#sb-note')) && /save it as a Word file/.test(await c.textContent('#sb-note')), 'a broken file: what went wrong and what to do');
    await pickNext(null);
    await c.click('#btn-sb-pick');
    await sleep(300);
    assert((await c.$$('#sb-list .sb-item')).length === 2, 'cancelling the dialog adds nothing; two stories listed');
    await shot(c, 'story-05-error');

    console.log('\n== 🎛️ a Studio project from the story ==');
    await c.click('#sb-list .sb-item >> nth=1');
    await c.waitForFunction(() => /Word document/.test((document.getElementById('sb-meta') || {}).textContent || ''), null, { timeout: 10000 }).catch(() => {});
    await c.click('#btn-sb-project');
    await c.waitForFunction(() => document.getElementById('st-title-shown') && /Keeper/.test(document.getElementById('st-title-shown').textContent), null, { timeout: 15000 }).catch(() => {});
    assert(/The Keeper's Light/.test(await c.textContent('#st-title-shown').catch(() => '')) && await c.isHidden('#sb-room'), '🎛️ Make it a project: the room closes and the new project opens');
    const proj = await c.evaluate(async () => { const l = await window.api.st.list(); const p = l.projects.find((x) => /Keeper/.test(x.title)); return p ? (await window.api.st.get(p.id)).project : null; });
    assert(proj && /Chapter Two: The Stranger/.test(proj.idea) && /Storyboard \(6 square frames/.test(proj.idea), 'the project\'s idea carries the chapters and the storyboard');
    await shot(c, 'story-06-project');

    console.log('\n== 🎙 Talk: a spoken conversation with Alfred (typed here: no microphone on this machine) ==');
    await c.evaluate(() => {
      window.__said = [];
      // no microphone here, and the voice is recorded instead of played
      try { navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('none'), { name: 'NotFoundError' })); } catch (_) {}
      if (window.VoiceUI && window.VoiceUI.speaker) { window.VoiceUI.speaker.speak = async (t) => { window.__said.push(t); return { ok: true }; }; window.VoiceUI.speaker.stop = () => {}; }
    });
    assert(!!(await c.$('#st-bar #btn-st-talk')), 'the Studio bar has 🎙 Talk');
    await c.click('#btn-st-talk');
    await c.waitForSelector('#st-talk:not([hidden])', { timeout: 5000 }).catch(() => {});
    await c.waitForFunction(() => /No microphone/.test((document.getElementById('stt-log') || {}).textContent || ''), null, { timeout: 8000 }).catch(() => {});
    assert(/What shall we make today|Hello/.test(await c.evaluate(() => window.__said.join(' | '))), 'he says hello out loud');
    assert(/No microphone was found/.test(await c.textContent('#stt-log')) && /Type to him/.test(await c.textContent('#stt-phase')), 'no microphone → he says so and you type instead');
    const typeTo = async (t) => { await c.fill('#stt-input', t); await c.press('#stt-input', 'Enter'); };
    await pickNext(path.join(FIX, 'keeper.txt'));
    await typeTo('Bring in a story');
    await c.waitForFunction(() => /I have “The Keeper's Light”/.test((window.__said || []).join(' ')), null, { timeout: 15000 }).catch(() => {});
    assert(/I have “The Keeper's Light”: 189 words in 3 chapters/.test(await c.evaluate(() => window.__said.join(' '))), '"bring in a story" → the file is read and he says what it is');
    assert(/The Keeper's Light/.test(await c.textContent('#sb-title').catch(() => '')), 'the story room opens');
    await typeTo('Make the storyboard with four frames in comic style');
    await c.waitForFunction(() => document.querySelectorAll('#sb-grid .sb-frame[data-state="done"]').length === 4, null, { timeout: 60000 }).catch(() => {});
    assert(await c.evaluate(() => document.querySelectorAll('#sb-grid .sb-frame[data-state="done"]').length) === 4, '"…four frames in comic style" → 4 square frames are drawn');
    await c.waitForFunction(() => /storyboard is ready/.test((window.__said || []).join(' ')), null, { timeout: 10000 }).catch(() => {});
    assert(/storyboard is ready — 4 of 4/.test(await c.evaluate(() => window.__said.join(' '))), 'he announces when the storyboard is ready');
    const look = await c.evaluate(async () => { const id = window.StudioStory.current().id; return (await window.api.st.storyGet(id)).board.style; }).catch(() => '');
    assert(look === 'comic', 'in the look asked for (comic)');
    await typeTo('Who is the main character?');
    await c.waitForFunction(() => document.getElementById('btn-stt-yes') || /couldn|thinking part|went wrong/i.test((window.__said || []).slice(-1)[0] || ''), null, { timeout: 15000 }).catch(() => {});
    const offered = !!(await c.$('#btn-stt-yes'));
    assert(offered || /\S/.test(await c.evaluate(() => window.__said.slice(-1)[0] || '')), 'a question goes to Alfred (here: he is off, so he offers to switch on)');
    await shot(c, 'story-08-talk');
    if (offered) { await c.click('#btn-stt-no'); await c.waitForFunction(() => /Very well/.test((window.__said || []).slice(-1)[0] || ''), null, { timeout: 5000 }).catch(() => {}); assert(/Very well/.test(await c.evaluate(() => window.__said.slice(-1)[0])), '✖ No → he carries on (quick things still work)'); }
    await c.click('#btn-stt-end');
    assert(await c.isHidden('#st-talk') && /🎙 Talk/.test(await c.textContent('#btn-st-talk')), '⏹ End closes the conversation');

    console.log('\n== narrow window ==');
    await c.setViewportSize({ width: 820, height: 700 }).catch(() => {});
    await c.click('#sb-list .sb-item >> nth=1');
    await c.waitForSelector('#sb-tab-board', { timeout: 5000 }).catch(() => {});
    await c.click('#sb-tab-board');
    const sideways = await c.evaluate(() => { const r = document.getElementById('sb-room'); return r.scrollWidth > r.clientWidth + 2; });
    assert(!sideways, '820 px wide: the room never scrolls sideways');
    await shot(c, 'story-07-narrow');
    const errs = await c.evaluate(() => (window.__pageErrors || []).length).catch(() => 0);
    assert(errs === 0, 'no page errors');
  } finally {
    await app.close().catch(() => {});
    await forge.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n${state.passed} passed, ${state.failed} failed`);
  process.exit(state.failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
