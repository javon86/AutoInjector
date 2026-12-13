'use strict';
// youtube.e2e.js — the REAL app's 📺 YouTube tab: the first channel (writer: 🎩 Alfred's local AI = a fake
// OpenAI-compatible server here), ＋ Make an episode → the AI writes and reviews → voice / pictures / video /
// thumbnails (test-only stand-ins making real tiny ffmpeg files, put into the main process by yt-fakes-hook.js) → the review queue
// with a playing <video>, thumbnails, metadata edit → ✔ Approve → Export only; the calendar; settings.
// Screenshots go to SD_SHOT_DIR (or __screenshots__).      xvfb-run -a node test/e2e/youtube.e2e.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { findWindow, makeAsserts, APP_DIR, SHOT_DIR, revealClick } = require('./helpers');
const { answerYouTubePrompt, FF } = require('../fixtures/yt-fakes');

let electron;
try { electron = require('playwright')._electron; } catch (_) { console.error('needs playwright'); process.exit(2); }

/** A fake OpenAI-compatible model server (not Ollama: /api/version is 404). */
function fakeLocalAi() {
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method === 'POST' && /\/chat\/completions$/.test(req.url)) {
        let msgs = [];
        try { msgs = JSON.parse(body).messages || []; } catch (_) {}
        const prompt = String((msgs.filter((m) => m.role === 'user').pop() || {}).content || '');
        n++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: answerYouTubePrompt(prompt, n) } }] }));
        return;
      }
      if (/\/models$/.test(req.url)) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'fake-writer' }] })); return; }
      res.writeHead(404); res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}/v1`, count: () => n })));
}
function findExport(dir) {
  const found = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name === 'video.mp4' && p.includes(`${path.sep}export${path.sep}`)) found.push(p); } })(dir);
  return found[0] || null;
}

async function main() {
  const { assert, state } = makeAsserts();
  const shotDir = process.env.SD_SHOT_DIR || SHOT_DIR;
  fs.mkdirSync(shotDir, { recursive: true });
  const shot = async (page, name) => { try { await page.screenshot({ path: path.join(shotDir, `${name}.png`) }); } catch (_) {} };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-e2e-'));
  const ai = await fakeLocalAi();
  const ytDir = path.join(tmp, 'youtube');
  const app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', `--user-data-dir=${path.join(tmp, 'userdata')}`],
    cwd: APP_DIR,
    env: Object.assign({}, process.env, {
      AUTOINJECTOR_AKOWE_SERVER: '0', AUTOINJECTOR_SD_HOME: path.join(tmp, 'sdhome'), AUTOINJECTOR_SD_AUTOSTART: '0', AUTOINJECTOR_VIDEO_AUTOSTART: '0',
      AUTOINJECTOR_YT_DIR: ytDir, AUTOINJECTOR_YT_SCHEDULER: '0',
    }),
  });
  // the test-only stand-ins for yt-media / yt-upload, put into the app's main process before the tab asks for them
  await app.evaluate((_e, hook) => { process.mainModule.require(hook); }, path.join(__dirname, 'yt-fakes-hook.js'));
  try {
    const c = await findWindow(app, '#tab-app-youtube', 40000);
    assert(!!c, 'the control panel shows the 📺 YouTube tab');
    if (!c) throw new Error('no window');
    await c.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
    // 🎩 Alfred's local AI = the fake model server (the channel's writer)
    await c.evaluate((base) => window.api.alfredSettings({ local: { endpoint: base, model: 'fake-writer' } }), ai.base);
    await c.click('#tab-app-youtube');
    await c.waitForSelector('#youtube-tab:not([hidden])', { timeout: 10000 });
    assert(await c.evaluate(() => document.body.dataset.appTab === 'youtube' && document.getElementById('video-tab').hidden), 'the tab opens (the others hidden)');
    await c.waitForFunction(() => /channel/.test(document.getElementById('yt-status-text').textContent), null, { timeout: 10000 });
    assert(/Export only/.test(await c.textContent('#yt-status-text')), 'status: Export only (no uploader in this build)');
    await shot(c, 'yt01-empty');

    // the first channel
    await c.click('#btn-yt-first-channel');
    await c.waitForSelector('#yt-channel-form');
    await c.fill('#yt-ch-name', 'Lighthouse Tales');
    await c.fill('#yt-ch-niche', 'lighthouses and their keepers');
    await c.fill('#yt-ch-seconds', '40');
    await c.selectOption('#yt-ch-writer', 'local');
    await c.selectOption('#yt-ch-reviewer', 'local');
    await shot(c, 'yt02-channel-form');
    await c.click('#btn-yt-ch-save');
    await c.waitForFunction(() => /made/.test(document.getElementById('yt-notice').textContent), null, { timeout: 10000 });
    assert((await c.$$('#yt-view-channels .yt-item')).length === 1, 'the channel is saved and listed');
    assert(fs.existsSync(ytDir) && fs.readdirSync(ytDir).some((d) => d.startsWith('ch-')), 'its folder is under the youtube folder');

    // 🔎 topic research asks the AI web panes first (they browse); this test is the writer → review flow, and on CI
    // the real AI sites load and take minutes to refuse — so research is off for this channel (yt-research tests cover it)
    await c.evaluate(async () => { const chs = await window.api.yt.channels(); const id = chs.channels[0].id; await window.api.yt.insightSettings(id, { research: { enabled: false } }); });
    // 🔀 Official only: the fake local AI only — on CI the real ChatGPT site loads and takes ~80 s to refuse each review ask
    { const lr = await c.evaluate(() => (window.api.lanesSet ? window.api.lanesSet({ officialOnly: true }) : { ok: true, skipped: true })); assert(lr && lr.ok !== false, '🔀 Official only is on (local AI only, no web panes)'); }

    // make an episode
    await c.click('#yt-sub-episodes');
    await c.waitForSelector('#btn-yt-make');
    await c.fill('#yt-make-topic', 'The keeper who vanished');
    await c.click('#btn-yt-make');
    await c.waitForFunction(() => /\(\d\)/.test(document.getElementById('yt-review-count').textContent), null, { timeout: 90000 }).catch(() => {});
    assert(/\(\d\)/.test(await c.textContent('#yt-review-count')), `the episode reaches the review queue (${ai.count()} AI answers)`);
    if (!/\(\d\)/.test(await c.textContent('#yt-review-count'))) {
      const eps = await c.evaluate(() => window.api.yt.episodes({}));
      console.log('  episodes:', JSON.stringify((eps.episodes || []).map((e) => ({ state: e.state, errors: e.errors, needs: e.needs }))).slice(0, 800));
      // what the runner is doing, and the app's own 📺 / 🔀 log lines (codes and numbers only) — so a CI-only stall says where
      const st = await c.evaluate(() => window.api.yt.status()).catch((e) => ({ error: String(e && e.message) }));
      console.log('  yt:status:', JSON.stringify(st && (st.pipeline || st.queue || st)).slice(0, 600));
      const lines = [];
      (function walk(d, depth) { let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; } for (const e of ents) { const f = path.join(d, e.name); if (e.isDirectory()) { if (depth < 6) walk(f, depth + 1); } else if (/\.(log|jsonl|ndjson|txt)$/.test(e.name)) { try { for (const l of fs.readFileSync(f, 'utf8').split('\n')) if (/yt-(ai|step|episode|pipeline)|lanes|local/.test(l)) lines.push(l.slice(0, 300)); } catch (_) {} } } })(tmp, 0);
      console.log(`  app log (${lines.length} 📺/🔀 lines, last 25):\n    ${lines.slice(-25).join('\n    ')}`);
    }
    await shot(c, 'yt03-episodes');
    await c.click('#yt-sub-review');
    await c.waitForSelector('#yt-review-detail');
    const vid = await c.waitForFunction(() => { const v = document.getElementById('yt-rv-video'); return v && v.readyState >= 1 && v.duration > 0 ? { d: v.duration, w: v.videoWidth, h: v.videoHeight } : null; }, null, { timeout: 15000 }).then((x) => x.jsonValue()).catch(() => null);
    if (!FF) console.log('  (ffmpeg not found — the stand-in video is not a playable MP4, so the player check is skipped)');
    else assert(vid && vid.d > 0 && vid.h > vid.w, `the review player loads the real MP4 (${vid ? `${vid.d.toFixed(1)} s, ${vid.w}×${vid.h}, vertical` : 'not loaded'})`);
    assert((await c.$$('#yt-review-detail .yt-thumbs img')).length === 2, 'two thumbnails to pick from');
    assert(await c.evaluate(() => document.getElementById('yt-rv-synth').checked), 'the synthetic-content label is on');
    assert(/reviewed by the AI that wrote it/.test(await c.textContent('#yt-review-detail')), 'one AI wrote and reviewed it → the review page says so');
    await shot(c, 'yt04-review');
    await c.fill('#yt-rv-title', 'The keeper who vanished');
    await c.click('#btn-yt-approve');
    await c.waitForFunction(() => /manual upload/.test(document.getElementById('yt-notice').textContent), null, { timeout: 20000 }).catch(() => {});
    assert(/manual upload/.test(await c.textContent('#yt-notice')), '✔ Approve → saved for a manual upload (not connected)');
    let exp = null;
    for (let i = 0; i < 50 && !exp; i++) { exp = findExport(ytDir); if (!exp) await new Promise((r) => setTimeout(r, 200)); }
    assert(!!exp && fs.existsSync(path.join(path.dirname(exp), 'metadata.json')), 'the export folder has video.mp4 + metadata.json');

    // calendar + settings
    await c.click('#yt-sub-calendar');
    await c.waitForSelector('#btn-yt-plan');
    await c.click('#btn-yt-plan');
    await c.waitForSelector('#yt-calendar', { timeout: 10000 }).catch(() => {});
    assert(!!(await c.$('#yt-calendar')), 'the calendar shows the planned slots');
    await shot(c, 'yt05-calendar');
    await c.click('#yt-sub-settings');
    await c.waitForSelector('#btn-yt-connect');
    assert(/inauthentic content/.test(await c.textContent('#yt-view-settings')), 'settings carry the help text (monetisation rule, synthetic label)');
    await shot(c, 'yt06-settings');
    assert(await c.evaluate(() => { const b = document.getElementById('yt-body'); return b.scrollWidth <= b.clientWidth + 2; }), 'nothing sticks out sideways');
    // re-test N4: at 900 px the 📺 and 🧑‍🎨 sub-tab rows wrap — every sub-tab can be seen and clicked (🤖 Autopilot / ⚙ Settings,
    // 🕘 History / 🩺 Check were cut off at the right edge)
    {
      const vp = c.viewportSize();
      await c.setViewportSize({ width: 900, height: 650 }).catch(() => {});
      await c.waitForTimeout(300);
      const cut = async (bar) => c.evaluate((id) => [...document.querySelectorAll(`#${id} [role="tab"]`)].filter((t) => !t.closest('.sub-more-menu')).filter((t) => { const r = t.getBoundingClientRect(); return !(r.width > 0 && r.left >= 0 && r.right <= window.innerWidth + 0.5); }).map((t) => t.textContent.trim()), bar);
      const ytCut = await cut('yt-bar');
      await c.click('#tab-app-avatars'); await c.waitForTimeout(400);
      const avCut = await cut('av-bar');
      const moreOk = await c.evaluate(() => [...document.querySelectorAll('.sub-more-btn')].filter((b) => b.offsetParent).every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth + 0.5; }));
      assert(moreOk, '900 px: the ⋯ More button (the rest of the sub-tabs) is on the screen');
      assert(!ytCut.length && !avCut.length, `900 px: every 📺 / 🧑‍🎨 sub-tab is on the screen (cut off: ${JSON.stringify(ytCut.concat(avCut))})`);
      await shot(c, 'yt07-subtabs-900');
      await c.click('#tab-app-youtube'); await c.waitForTimeout(300);
      if (vp) await c.setViewportSize(vp).catch(() => {});
    }
    // 🤖 Autopilot: the user's switch (with a confirm), the ⏹ in the bar
    c.on('dialog', (d) => d.accept().catch(() => {}));
    await revealClick(c, '#yt-sub-autopilot');
    await c.waitForSelector('#yt-ap-mode-off');
    assert(await c.isChecked('#yt-ap-mode-off'), '🤖 Autopilot is Off by default');
    await c.check('#yt-ap-mode-autopilot');
    await c.waitForFunction(async () => (await window.api.yt.autopilot({})).any_on, null, { timeout: 10000 }).catch(() => {});
    assert(await c.evaluate(async () => (await window.api.yt.autopilot({})).channels[0].mode === 'autopilot'), 'the user switches it on (after the confirm)');
    await c.waitForSelector('#btn-yt-ap-stop-bar:not([hidden])', { timeout: 10000 }).catch(() => {});
    await shot(c, 'yt07-autopilot');
    await c.click('#btn-yt-ap-stop-bar');
    await c.waitForFunction(async () => !(await window.api.yt.autopilot({})).any_on, null, { timeout: 10000 }).catch(() => {});
    assert(await c.evaluate(async () => !(await window.api.yt.autopilot({})).any_on), '⏹ Stop Autopilot in the bar turns it off');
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
