'use strict';
// test/yt-tab.test.js — the 📺 YouTube tab (controls.html + yt-studio.js) in jsdom, wired to the REAL yt-main.js
// handlers (a fake ipcMain; the script is "typed" into a fake pane that answers; test-only stand-in media from
// test/fixtures/yt-fakes.js, no uploader → Export only): the tab switch (and back; Alfred's show-tab clicks the
// same button), first channel, ＋ Make an episode, the review queue (player, thumbnails, metadata edit, approve),
// the calendar, settings and connect, live notices, and that AI / user text is never turned into HTML.
// Run: node test/yt-tab.test.js
process.env.AUTOINJECTOR_YT_SCHEDULER = '0';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');
const fakes = require('./fixtures/yt-fakes');
fakes.install(Module, { withUpload: false });
const { installYouTube } = require('../yt-main');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(40); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-tab-'));

// ---- main side: the real handlers on a fake ipcMain
const handlers = {};
const listeners = { yt: [], 'yt-episode': [] };
let n = 0;
const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
installYouTube({
  ipcMain, root: () => TMP, logEvent: () => {},
  broadcast: (ch, p) => { for (const fn of listeners[ch] || []) fn(p); },
  askPane: async (site, text) => { n++; await tick(5); return { ok: true, text: fakes.answerYouTubePrompt(text, n).replace('Secrets of the lighthouse', '<img src=x onerror="window.__pwned=1">Secrets') }; },
  paneProblem: () => null,
  mediaDeps: () => ({ ffmpegPath: fakes.FF }),
  openPath: async () => '',
});
const inv = (ch) => (p) => handlers[ch]({}, p);

(async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'controls.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/controls.html' });
  const w = dom.window;
  const yt = {
    channels: () => inv('yt:channels')({}), channelSave: (channel) => inv('yt:channel-save')({ channel }), channelRemove: (id) => inv('yt:channel-save')({ id, remove: true }),
    episodes: (f) => inv('yt:episodes')(f || {}), episode: (id) => inv('yt:episodes')({ id }), make: (r) => inv('yt:episode-make')(r || {}),
    step: (id, step, extra) => inv('yt:episode-step')(Object.assign({}, extra || {}, { id, step })), review: () => inv('yt:review')({}),
    approve: (id, extra) => inv('yt:approve')(Object.assign({}, extra || {}, { id })), remake: (id, part, extra) => inv('yt:remake')(Object.assign({}, extra || {}, { id, part })),
    schedule: (r) => inv('yt:schedule')(r || {}), status: () => inv('yt:status')({}), connect: (c) => inv('yt:connect')(c || {}), disconnect: () => inv('yt:disconnect')({}),
    onEvent: (cb) => listeners.yt.push(cb), onEpisode: (cb) => listeners['yt-episode'].push(cb),
  };
  const akoweTabCalls = [];
  w.api = new Proxy({ yt, akoweTab: async (a) => { akoweTabCalls.push(a); return {}; } }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  w.confirm = () => true;
  try { w.eval(fs.readFileSync(path.join(__dirname, '..', 'controls.js'), 'utf8')); } catch (e) { console.log('controls.js threw (ignored for this test):', e.message); }
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'yt-studio.js'), 'utf8'));
  const d = w.document;
  const $ = (id) => d.getElementById(id);
  const click = (el) => (typeof el === 'string' ? $(el) : el).dispatchEvent(new w.Event('click', { bubbles: true }));
  const setVal = (id, v) => { $(id).value = v; $(id).dispatchEvent(new w.Event('input', { bubbles: true })); };

  console.log('\n== the tab ==');
  assert($('tab-app-youtube') && $('youtube-tab').hidden, 'the 📺 YouTube tab button exists; its panel starts hidden');
  click('tab-app-youtube');
  assert(!$('youtube-tab').hidden && d.body.dataset.appTab === 'youtube' && $('tab-app-youtube').getAttribute('aria-selected') === 'true' && akoweTabCalls.includes(false), 'clicking it shows the panel (the Akọwe view is hidden)');
  await until(() => /channel/.test($('yt-status-text').textContent));
  assert(/Export only/.test($('yt-status-text').textContent) && /0 channels/.test($('yt-status-text').textContent), `the status line (${$('yt-status-text').textContent})`);
  click('tab-app-main');
  assert($('youtube-tab').hidden && $('tab-app-youtube').getAttribute('aria-selected') === 'false', '🤖 AutoInjector hides it again');
  $('tab-app-youtube').click(); // what Alfred's show-tab "youtube" does (alfred-panel.js clicks tab-app-<tab>)
  assert(!$('youtube-tab').hidden, 'Alfred\'s show-tab for "youtube" (a click on tab-app-youtube) shows it');
  d.body.dataset.appTab = 'video'; await tick(10);
  assert($('youtube-tab').hidden, 'another tab shown by code (arrow keys, wizard) hides it');
  $('tab-app-youtube').click();

  console.log('\n== the first channel ==');
  await until(() => $('btn-yt-first-channel'));
  click('btn-yt-first-channel');
  await until(() => $('yt-channel-form'));
  assert(!$('yt-view-channels').hidden && $('yt-ch-approval-review').checked && $('yt-ch-synth').checked && !$('yt-ch-kids').checked, 'the channel form: "Show me first", synthetic label on, not for kids by default');
  click('btn-yt-ch-save'); // every field blank (report #6: it used to make "My channel", and again a second one)
  await until(() => /Give the channel a name first/.test($('yt-notice').textContent));
  assert(/Give the channel a name first/.test($('yt-notice').textContent) && d.activeElement === $('yt-ch-name'), 'a blank name is refused: "Give the channel a name first." and the Name box gets the focus');
  assert((await yt.channels()).channels.length === 0, 'nothing was saved');
  setVal('yt-ch-name', 'Lighthouse Tales'); setVal('yt-ch-niche', 'lighthouses'); setVal('yt-ch-seconds', '40'); setVal('yt-ch-writer', 'claude');
  for (const cb of $('yt-channel-form').querySelectorAll('input[data-day]')) cb.checked = cb.value === '2' || cb.value === '6';
  setVal('yt-ch-time', '09:15');
  click('btn-yt-ch-save');
  await until(() => /Channel “Lighthouse Tales” made/.test($('yt-notice').textContent));
  const ch = (await yt.channels()).channels[0];
  assert(ch && ch.name === 'Lighthouse Tales' && ch.cadence.days.join() === '2,6' && ch.cadence.time === '09:15' && ch.writer === 'claude' && ch.target_seconds === 40, 'saved: days, time, writer, length');
  assert($('yt-view-channels').querySelectorAll('.yt-item').length === 1 && /Tue, Sat at 09:15/.test($('yt-view-channels').textContent), 'listed with its cadence in words');
  click('btn-yt-new-channel');
  await until(() => $('yt-ch-name') && !$('yt-ch-name').value);
  setVal('yt-ch-name', '  lighthouse TALES ');
  click('btn-yt-ch-save');
  await until(() => /already have a channel called/.test($('yt-notice').textContent));
  assert(/already have a channel called “Lighthouse Tales”/.test($('yt-notice').textContent) && d.activeElement === $('yt-ch-name'), 'the same name again (case and spaces aside) is refused, the Name box focused');
  assert((await yt.channels()).channels.length === 1, 'no second channel with that name was made');

  console.log('\n== ＋ Make an episode → review ==');
  click('yt-sub-episodes');
  await until(() => $('btn-yt-make'));
  for (const e of (await yt.episodes({})).episodes) await yt.step(e.id, 'drop'); // the planned slots: not this test
  setVal('yt-make-topic', 'The keeper who vanished');
  click('btn-yt-make');
  await until(() => /Started/.test($('yt-notice').textContent));
  const rq = await until(async () => { const r = await yt.review(); return r.count ? r : null; }, 60000);
  assert(rq && rq.count === 1, 'the episode is made and waits in the review queue');
  await until(() => /ready for you to check/.test($('yt-notice').textContent));
  assert(/ready for you to check/.test($('yt-notice').textContent), 'the live "ready to check" notice shows in the tab');
  await until(() => /\(1\)/.test($('yt-review-count').textContent), 3000);
  assert($('yt-review-count').textContent === '(1)', 'the ✔ Review button shows the count');
  click('yt-sub-review');
  await until(() => $('yt-review-detail'));
  const v = $('yt-rv-video');
  assert(v && /^file:\/\//.test(v.getAttribute('src')) && /video\.mp4/.test(v.getAttribute('src')), 'the video player plays the episode\'s MP4');
  const thumbs = $('yt-review-detail').querySelectorAll('.yt-thumbs button');
  assert(thumbs.length === 2 && thumbs[0].getAttribute('aria-pressed') === 'true', 'two thumbnails, the first picked');
  assert(/onerror/.test($('yt-rv-title').value) === false && !w.__pwned && !$('yt-review-detail').querySelector('img[src="x"]'), 'an AI\'s "<img onerror>" title is cleaned and never becomes HTML');
  assert($('yt-rv-synth').checked && !$('yt-rv-kids').checked && /flagged|fact/.test($('yt-review-detail').textContent), 'synthetic label on; the second AI\'s flagged fact is shown');
  setVal('yt-rv-title', 'The keeper who vanished');
  setVal('yt-rv-tags', 'lighthouse, mystery');
  click(thumbs[1]);
  click('btn-yt-save');
  await until(() => /Saved/.test($('yt-notice').textContent));
  let ep = (await yt.episode(rq.queue[0].id)).episode;
  assert(ep.meta.title === 'The keeper who vanished' && ep.meta.tags.join() === 'lighthouse,mystery' && /thumb-2/.test(ep.files.thumbnail), '💾 Save: title, tags and the picked thumbnail are saved');
  await until(() => $('btn-yt-approve'));
  click('btn-yt-approve');
  await until(() => /manual upload/.test($('yt-notice').textContent));
  ep = await until(async () => { const e = (await yt.episode(rq.queue[0].id)).episode; return e.exported ? e : null; });
  assert(ep && ep.state === 'approved' && fs.existsSync(path.join(ep.exported.dir, 'video.mp4')), '✔ Approve without YouTube connected → saved for a manual upload (Export only)');

  console.log('\n== 📅 Calendar ==');
  click('yt-sub-calendar');
  await until(() => $('btn-yt-plan'));
  click('btn-yt-plan');
  await until(() => $('yt-calendar') && /Planned/.test($('yt-notice').textContent));
  assert($('yt-calendar') && $('yt-calendar').querySelectorAll('.yt-chip').length >= 2 && /Lighthouse Tales/.test($('yt-calendar').textContent), 'the calendar lists the slots with their episodes');

  console.log('\n== ⚙ Settings & connect ==');
  click('yt-sub-settings');
  await until(() => $('btn-yt-set-save'));
  setVal('yt-set-ahead', '5'); $('yt-set-idle').checked = false;
  click('btn-yt-set-save');
  await until(() => /Saved/.test($('yt-notice').textContent));
  const s = await yt.schedule({});
  assert(s.settings.scheduler.make_ahead_days === 5 && s.settings.scheduler.idle_only === false, 'scheduler settings saved');
  assert(/no uploader/.test($('yt-view-settings').textContent) && /inauthentic content/.test($('yt-view-settings').textContent) && /synthetic/.test($('yt-view-settings').textContent), 'help: Export only, the monetisation rule, the synthetic label');
  click('btn-yt-connect');
  await until(() => /isn't in this build/.test($('yt-connect-msg').textContent));
  assert(/isn't in this build/.test($('yt-connect-msg').textContent), 'Connect without the upload part → said plainly');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
