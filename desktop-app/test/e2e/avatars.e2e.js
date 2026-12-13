'use strict';
// avatars.e2e.js — the REAL app's 🧑‍🎨 Avatars tab: describe an avatar → 🧠 Plan (only 🎩 Alfred's local AI ticked =
// a fake OpenAI-compatible server here, so one AI writes and the answer says nobody checked) → the pitch → the
// profile editor with who wrote each field → an edit becomes "✍ You" → an outfit preset → the render panel (without
// the look part in this build: a plain "not set up yet") → used in. Screenshots go to SD_SHOT_DIR (or __screenshots__).
//      xvfb-run -a node test/e2e/avatars.e2e.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { findWindow, makeAsserts, APP_DIR, SHOT_DIR, revealClick } = require('./helpers');

let electron;
try { electron = require('playwright')._electron; } catch (_) { console.error('needs playwright'); process.exit(2); }

const PROFILE = {
  identity: { name: 'Mara Quell', age: '34', pronouns: 'she/her', role: 'lighthouse keeper', origin: 'a northern island' },
  appearance: { face: 'square jaw, a thin scar through the left eyebrow', eyes: 'storm grey', hair: 'black, cropped', skin: 'weathered, freckled', physique: 'tall, wiry' },
  traits: ['patient', 'dry humour'], background: 'Kept the light for ten years after her father.', goals: 'Keep the light burning through the winter.',
  sheet: { wants: 'to be left alone', fear: 'deep water' }, voice: { rhythm: 'short, blunt', phrases: ['Mind the tide'] },
  identity_text: 'square jaw, scar through the left eyebrow, storm-grey eyes', changeable_text: 'clothes, hair length',
};
/** A fake OpenAI-compatible model server (not Ollama: /api/version is 404). */
function fakeLocalAi() {
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.method === 'POST' && /\/chat\/completions$/.test(req.url)) {
        n++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        // 🎙 the interview (av-ease.js) gets an in-character answer; everything else the profile
        const answer = /in an interview/.test(body) ? { answer: 'The sea? I respect it. I do not swim in it.', facts: [{ field: 'sheet.private_memory', text: 'the night her father did not come back' }] } : PROFILE;
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: `Here it is:\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\`` } }] }));
        return;
      }
      if (/\/models$/.test(req.url)) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'fake-writer' }] })); return; }
      res.writeHead(404); res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}/v1`, count: () => n })));
}

async function main() {
  const { assert, state } = makeAsserts();
  const shotDir = process.env.SD_SHOT_DIR || SHOT_DIR;
  fs.mkdirSync(shotDir, { recursive: true });
  const shot = async (page, name) => { try { await page.screenshot({ path: path.join(shotDir, `${name}.png`) }); } catch (_) {} };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'av-e2e-'));
  const ai = await fakeLocalAi();
  const avDir = path.join(tmp, 'avatars');
  const app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', `--user-data-dir=${path.join(tmp, 'userdata')}`],
    cwd: APP_DIR,
    env: Object.assign({}, process.env, {
      AUTOINJECTOR_AKOWE_SERVER: '0', AUTOINJECTOR_SD_HOME: path.join(tmp, 'sdhome'), AUTOINJECTOR_SD_AUTOSTART: '0', AUTOINJECTOR_VIDEO_AUTOSTART: '0',
      AUTOINJECTOR_YT_DIR: path.join(tmp, 'youtube'), AUTOINJECTOR_YT_SCHEDULER: '0', AUTOINJECTOR_AV_DIR: avDir,
    }),
  });
  try {
    const c = await findWindow(app, '#tab-app-avatars', 40000);
    assert(!!c, 'the control panel shows the 🧑‍🎨 Avatars tab');
    if (!c) throw new Error('no window');
    await c.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
    c.on('dialog', (d) => d.accept().catch(() => {}));
    await c.evaluate((base) => window.api.alfredSettings({ local: { endpoint: base, model: 'fake-writer' } }), ai.base);
    // 🔀 "Official only": no AI web panes — this test talks to Alfred's local AI only. Without it the "auto" asks
    // (plain words, the interview) try the panes first, and on CI the real AI sites load and take minutes to refuse.
    { const lr = await c.evaluate(() => (window.api.lanesSet ? window.api.lanesSet({ officialOnly: true }) : { ok: true, skipped: true })); assert(lr && lr.ok !== false, '🔀 Official only is on (local AI only, no web panes)'); }
    await c.click('#tab-app-avatars');
    await c.waitForSelector('#avatars-tab:not([hidden])', { timeout: 10000 });
    assert(await c.evaluate(() => document.body.dataset.appTab === 'avatars' && document.getElementById('youtube-tab').hidden && getComputedStyle(document.getElementById('wrap')).display === 'none'), 'the tab opens (the others hidden)');
    await c.waitForSelector('#btn-av-plan');
    await shot(c, 'av01-empty');

    // describe → plan with Alfred's local AI only
    await c.fill('#av-create-text', 'A lighthouse keeper on a northern island, with a scar through one eyebrow.');
    for (const w of ['chatgpt', 'claude', 'gemini']) await c.uncheck(`#av-ai-${w}`);
    await c.check('#av-ai-local');
    await c.click('#btn-av-plan');
    await c.waitForSelector('#av-pitch-grid', { timeout: 30000 });
    assert(ai.count() >= 1, 'the AI was asked');
    assert(/wrote it/.test(await c.textContent('#av-plan-how')) && /nobody checked/i.test(await c.textContent('#av-plan-check')), 'one AI wrote it — and the tab says nobody checked it');
    assert(await c.$$eval('.av-pitch', (x) => x.length) === 1 && /storm grey/.test(await c.textContent('#av-pitch-grid')), 'the pitch is shown');
    await shot(c, 'av02-pitch');

    await c.click('#av-sub-profile');
    await c.waitForSelector('#av-f-appearance-eyes');
    assert((await c.inputValue('#av-f-appearance-eyes')) === 'storm grey' && /Alfred/.test(await c.textContent('label[for="av-f-appearance-eyes"]')), 'the profile: the AI\'s eyes, credited to Alfred\'s local AI');
    assert((await c.inputValue('#av-name')) === 'Mara Quell', 'named from the profile');
    await c.fill('#av-f-appearance-eyes', 'storm grey with a gold fleck');
    await c.click('#btn-av-save');
    await c.waitForFunction(() => /You/.test(document.querySelector('label[for="av-f-appearance-eyes"]').textContent), null, { timeout: 10000 });
    assert(true, 'the edited field now says ✍ You');
    await shot(c, 'av03-profile');

    await c.click('#av-sub-presets');
    await c.fill('#av-preset-wardrobe-name', 'Storm gear');
    await c.fill('#av-preset-wardrobe-text', 'oilskin coat, wool cap');
    await c.click('#btn-av-preset-wardrobe');
    await c.waitForFunction(() => /Storm gear/.test(document.getElementById('av-presets-wardrobe').textContent), null, { timeout: 10000 });
    assert(true, 'an outfit preset saved');

    await c.click('#av-sub-render');
    await c.waitForSelector('#btn-av-render');
    assert(await c.evaluate(() => [...document.getElementById('av-r-outfit').options].some((o) => o.textContent === 'Storm gear')), 'the render panel offers the avatar\'s outfits');
    await c.fill('#av-r-place-text', 'a pier at dusk');
    await c.click('#btn-av-render');
    await c.waitForFunction(() => !document.getElementById('av-notice').hidden, null, { timeout: 10000 });
    const look = await c.evaluate(async () => (await window.api.av.status()).look);
    if (!look) assert(/not set up yet/.test(await c.textContent('#av-notice')), 'without the look part: a plain "not set up yet"');
    else assert(true, 'the look part is in this build: the render started');
    await shot(c, 'av04-render');

    // 🙂 the easy part (av-ease.js / av-ease-ui.js): quick start, the step bar, plain words, the interview
    assert(await c.$$eval('#av-quick .av-tpl', (x) => x.length) === 10, '🚀 Quick start: the ten templates are on the left');
    assert(await c.$$eval('#av-steps .av-step', (x) => x.length) === 5 && /Next:/.test(await c.textContent('#av-step-hint')), '🪜 the step bar (Idea → Plan → Face → Looks → Use) with the next step');
    await c.fill('#av-words-text', 'Mara in a yellow raincoat on a rainy pier, laughing, close-up');
    await c.click('#btn-av-words');
    await c.waitForSelector('#av-words-parts', { timeout: 20000 });
    assert((await c.inputValue('#av-r-outfit-text')) === 'a yellow raincoat' && (await c.inputValue('#av-r-place-text')) === 'on a rainy pier', '💬 plain words: split into the form');
    await revealClick(c, '#av-sub-interview');
    await c.fill('#av-iv-q', 'Do you like the sea?');
    await c.click('#btn-av-iv-ask');
    await c.waitForSelector('#av-iv-chat .av-a[data-who]', { timeout: 20000 });
    assert(/I respect it/.test(await c.textContent('#av-iv-chat')) && await c.$$eval('#av-iv-chat .av-iv-keep', (x) => x.length) === 1, '🎙 interview: an answer in character and a suggestion to keep');
    await shot(c, 'av04b-interview');

    await revealClick(c, '#av-sub-used');
    await c.waitForSelector('#av-used-list');
    assert(/Not used anywhere yet/.test(await c.textContent('#av-used-list')), '"used in" lists nothing yet');
    const st = await c.evaluate(async () => window.api.av.status());
    assert(st.ok && st.count === 1 && st.folder === avDir, 'av:status: one avatar in the avatars folder');
    const files = fs.readdirSync(avDir).filter((x) => x.startsWith('av-'));
    assert(files.length === 1 && fs.existsSync(path.join(avDir, files[0], 'avatar.json')), 'saved as avatars/<id>/avatar.json');
    assert(await c.evaluate(() => { const b = document.getElementById('av-body'); return b.scrollWidth <= b.clientWidth + 2; }), 'nothing sticks out sideways');
    await shot(c, 'av05-used');

    // keep (av-keep.js / av-keep-ui.js): the library card, 🕘 History, a backup in the real app
    assert(await c.evaluate(() => !!document.getElementById('av-lib-q') && !!document.getElementById('btn-av-places')), 'keep: the library card and 🔄 Update everywhere are in the real tab');
    await revealClick(c, '#av-sub-history');
    await c.waitForSelector('#av-history-list');
    assert(await c.evaluate(() => !document.getElementById('av-view-history').hidden && document.getElementById('av-view-used').hidden), 'keep: 🕘 History opens as its own view');
    const ex = await c.evaluate(async () => window.api.av.exportAvatars({ all: true }));
    assert(ex.ok && fs.existsSync(ex.file) && ex.file.startsWith(path.join(avDir, '.backups')), 'keep: 📦 back up all writes a .avatar file in avatars/.backups');
    await c.click('#av-sub-profile');
    await shot(c, 'av06-keep');
    // ✨ Alive (av-alive-ui.js / av-alive.js): the sub-tab, the voice picker, a REAL card PNG drawn offscreen
    await revealClick(c, '#av-sub-alive');
    await c.waitForSelector('#btn-av-card', { timeout: 10000 });
    assert(await c.evaluate(() => !document.getElementById('av-view-alive').hidden && document.getElementById('av-view-used').hidden && !!document.getElementById('av-voice-piper')), '✨ Alive opens in place of the other views, with the voice picker');
    assert(/no lip-sync/.test(await c.textContent('#av-view-alive')), 'the talking clip says plainly: no lip-sync');
    await c.fill('#av-card-tagline', 'Keeper of the northern light');
    await c.fill('#av-card-stat-0', 'Patience'); await c.fill('#av-card-val-0', '9');
    await c.click('#btn-av-card');
    await c.waitForSelector('#av-view-alive .av-gallery img[alt="trading card"]', { timeout: 30000 });
    const al = await c.evaluate(async () => (await window.api.av.alive({ id: window.avStudio.state.current.id })).alive);
    const pngFile = al && al.cards[0] && al.cards[0].png;
    const head = pngFile && fs.existsSync(pngFile) ? fs.readFileSync(pngFile).subarray(0, 8).toString('hex') : '';
    assert(head === '89504e470d0a1a0a' && fs.statSync(pngFile).size > 5000, `the trading card is a real PNG drawn by the app (${pngFile ? fs.statSync(pngFile).size : 0} bytes)`);
    await shot(c, 'av06-alive');
  } catch (e) {
    assert(false, `error: ${e && e.message}`);
  } finally {
    await app.close().catch(() => {});
    ai.server.close();
  }
  console.log(`\n${state.passed} passed, ${state.failed} failed`);
  process.exit(state.failed ? 1 : 0);
}
main();
