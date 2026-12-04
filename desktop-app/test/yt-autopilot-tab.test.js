'use strict';
// test/yt-autopilot-tab.test.js — the 📺 tab's 🤖 Autopilot view (yt-autopilot-ui.js) in jsdom, wired through the real
// preload.js to the real yt-main.js handlers (test/fixtures/yt-dom-harness.js): ✨ suggest → the preview per section
// (before → after) → ✔ apply the ticked sections; the mode switch (asks to confirm; Off / 🤖 / 🗳); the ⏹ Stop in the
// bar; the activity log with ↩ Undo; AI text never becomes HTML.   Run: node test/yt-autopilot-tab.test.js
const harness = require('./fixtures/yt-dom-harness');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const EVIL = '<img src=x onerror="window.__pwned=1">';

(async () => {
  const t = await harness.build({ prefix: 'yt-ap-tab-', answer: (text) => (/You set up a YouTube channel that an AI makes/.test(text) ? JSON.stringify(Object.assign({}, harness.SUGGESTION, { why: `${EVIL} fits` })) : null) });
  const { $, w, click, settle, until } = t;
  console.log('\n== the view ==');
  assert($('yt-sub-autopilot') && $('yt-view-autopilot'), 'the 🤖 Autopilot sub-tab and view exist');
  click('yt-sub-autopilot'); await settle();
  assert(!$('yt-view-autopilot').hidden && $('yt-ap-mode-off').checked && $('btn-yt-ap-stop-bar').hidden, 'Off by default; the bar\'s ⏹ is hidden');

  console.log('\n== ✨ suggest → preview → apply ==');
  $('yt-af-target').value = t.chId;
  click('btn-yt-af-suggest');
  await until(() => $('btn-yt-af-apply'), 15000);
  const pv = $('yt-af-preview');
  assert(pv && pv.querySelectorAll('input[data-section]').length >= 8 && /Abyss Files/.test(pv.textContent) && /Lighthouse Tales/.test(pv.textContent), 'the preview: a box per section, the current value next to the suggested one');
  assert(!w.__pwned && !pv.querySelector('img[src="x"]') && /fits/.test(pv.textContent), 'the AI\'s words are shown as text, never as HTML');
  for (const b of pv.querySelectorAll('input[data-section]')) b.checked = b.dataset.section === 'channel';
  $('yt-af-pictures').checked = false;
  click('btn-yt-af-apply');
  await until(() => /Applied 1 section/.test($('yt-notice').textContent), 10000);
  const ch = t.app.store.getChannel(t.chId);
  assert(ch.name === 'Abyss Files' && !(ch.profile.about.tagline), 'only the ticked section (channel) is applied');

  console.log('\n== the mode: only the user, with a confirm ==');
  let asked = 0;
  w.confirm = () => { asked++; return false; };
  $('yt-ap-mode-autopilot').checked = true; $('yt-ap-mode-autopilot').dispatchEvent(new w.Event('change', { bubbles: true })); await settle();
  assert(asked === 1 && (await t.inv('yt:autopilot')({ channel_id: t.chId })).channels[0].mode === 'off', '“No” on the confirm → it stays Off');
  w.confirm = () => true;
  $('yt-ap-mode-roundtable').checked = true; $('yt-ap-mode-roundtable').dispatchEvent(new w.Event('change', { bubbles: true })); await settle();
  assert((await t.inv('yt:autopilot')({ channel_id: t.chId })).channels[0].mode === 'roundtable' && !$('btn-yt-ap-stop-bar').hidden, '🗳 Round Table on; the bar shows ⏹ Stop Autopilot');
  $('yt-ap-cap-uploads_per_day').value = '2'; click('btn-yt-ap-save'); await settle();
  assert((await t.inv('yt:autopilot')({ channel_id: t.chId })).channels[0].caps.uploads_per_day === 2, 'the limits are saved');

  console.log('\n== the log, ↩ undo, ⏹ ==');
  const r = await t.inv('yt:autopilot-run')({ action: 'yt.channel_save', channel: 'yt:channel-save', payload: { id: t.chId, tone: 'eerie' }, args: { id: t.chId }, why: 'a spookier tone' });
  assert(r.ok && t.app.store.getChannel(t.chId).tone === 'eerie', '(a Round Table change: all three AIs agree)');
  click('yt-sub-autopilot'); await settle();
  const li = [...$('yt-ap-log').querySelectorAll('li[data-entry]')].find((x) => /a spookier tone/.test(x.textContent));
  assert(li && /tone/.test(li.textContent) && /eerie/.test(li.textContent) && /agree/.test(li.textContent) && li.querySelector('button[data-undo]'), 'the log shows what changed (before → after), why, the votes, and ↩ Undo');
  click(li.querySelector('button[data-undo]')); await settle();
  assert(t.app.store.getChannel(t.chId).tone !== 'eerie', '↩ Undo puts it back');
  click('btn-yt-ap-stop-bar'); await settle();
  assert((await t.inv('yt:autopilot')({ channel_id: t.chId })).channels[0].mode === 'off' && $('btn-yt-ap-stop-bar').hidden, '⏹ Stop Autopilot (the bar) → Off everywhere');
  t.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
