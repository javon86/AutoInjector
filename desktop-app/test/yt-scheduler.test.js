'use strict';
// test/yt-scheduler.test.js — 📺 YouTube scheduler with the REAL store + pipeline (fake AI, stand-in media and
// uploader): cadence slots in local time, make-ahead planning (idempotent, spare episodes reused), idle-only
// work (a slot under a day away is made anyway), approved → uploaded with publishAt, quota → told + waits,
// late slots told once, the calendar, off = nothing happens, and a restart (an upload cut off → approved again).
// Run: node test/yt-scheduler.test.js
process.env.TZ = 'Europe/Berlin';
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('../yt-store');
const P = require('../yt-pipeline');
const Y = require('../yt-scheduler');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-sched-'));
let t = Date.parse('2026-11-30T08:00:00Z'); // Monday 09:00 in Berlin
const now = () => t;
const waitIdle = (pipe) => new Promise((res) => { const iv = setInterval(() => { if (!pipe.isBusy()) { clearInterval(iv); res(); } }, 15); });

let n = 0;
const ai = { async ask({ prompt }) {
  n++;
  if (/second reviewer/.test(prompt)) return { ok: true, who: 'claude', text: '{"ok":true,"flagged_facts":[],"issues":[],"scenes":[]}' };
  if (/Suggest \d+ fresh/.test(prompt)) return { ok: true, who: 'claude', text: JSON.stringify({ topics: [`Topic number ${n} about corals`, `Topic number ${n} about krill`] }) };
  if (/title, description and tags/.test(prompt)) return { ok: true, who: 'claude', text: `{"title":"Video ${n}","description":"d","tags":["x"]}` };
  const w = (i) => `Scene ${i} run ${n} ${'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma'.split(' ').map((x, k) => `${x}${(n * 7 + i * 3 + k) % 11}`).join(' ')}.`;
  return { ok: true, who: 'chatgpt', text: JSON.stringify({ title: 'w', scenes: [1, 2, 3, 4].map((i) => ({ narration: w(i), visual: `v${i}` })) }) };
} };
const media = {
  async makeVoice(s, o) { const p = path.join(o.dir, `v${o.index}.wav`); fs.writeFileSync(p, 'x'); return { path: p, seconds: 10 }; },
  async makeVisual(s, o) { const p = path.join(o.dir, `p${o.index}.png`); fs.writeFileSync(p, 'x'); return p; },
  async assembleVideo(e, o) { const p = path.join(o.dir, 'video.mp4'); fs.writeFileSync(p, 'x'); return p; },
  async makeThumbnails(e, o) { const p = path.join(o.dir, 'thumb.jpg'); fs.writeFileSync(p, 'x'); return [p]; },
};
const up = { connected: true, result: null, calls: [], async status() { return { connected: this.connected }; }, async upload(ep) { this.calls.push(ep); return this.result || { ok: true, video_id: `v${this.calls.length}` }; } };
const notices = [], events = [];
const store = S.createYtStore({ root: TMP, now });
const pipe = P.createYtPipeline({ store, ai, media, uploader: up, now, notify: (kind, key, text) => notices.push({ kind, key, text }), onEpisodeEvent: (type, ep, error) => events.push({ type, id: ep.id, error }) });
let idle = false;
const timers = [];
const sched = Y.createYtScheduler({ store, pipeline: pipe, now, notify: (kind, key, text) => notices.push({ kind, key, text }), isIdle: () => idle, setInterval: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearInterval: () => {} });

async function main() {
  console.log('\n== cadence slots (local time) ==');
  const ch = store.saveChannel({ name: 'Reef', cadence: { days: [1, 3, 5], time: '17:00' }, writer: 'chatgpt' }).channel;
  const sl = Y.slots(ch, t, 7);
  assert(sl.length === 3 && new Date(sl[0]).toISOString() === '2026-11-30T16:00:00.000Z' && new Date(sl[1]).toISOString() === '2026-12-02T16:00:00.000Z', `Mon/Wed/Fri 17:00 Berlin (${sl.map((x) => new Date(x).toISOString()).join(', ')})`);
  assert(Y.cadenceText(ch) === '3 a week · Mon, Wed, Fri at 17:00', 'cadence in words');
  const summer = Y.slots(ch, Date.parse('2026-07-06T08:00:00Z'), 1);
  assert(summer.length === 1 && new Date(summer[0]).toISOString() === '2026-07-06T15:00:00.000Z', 'summer time is followed (17:00 CEST = 15:00 UTC)');

  console.log('\n== make-ahead planning ==');
  const spare = store.createEpisode(ch.id, { topic: 'Clownfish homes' }).episode;
  let r = sched.plan();
  let eps = store.listEpisodes({ channel_id: ch.id });
  assert(r.created === 1 && r.assigned === 1 && eps.length === 2, `3 days ahead → Mon + Wed slots: the spare episode took one, one was created (${JSON.stringify(r)})`);
  assert(store.getEpisode(spare.id).publish_at === '2026-11-30T16:00:00.000Z', 'the oldest spare episode got the first slot');
  r = sched.plan();
  assert(r.created === 0 && r.assigned === 0, 'planning again changes nothing (idempotent)');
  const cal = sched.calendar({ from: '2026-11-30T00:00:00Z', days: 7 });
  assert(cal.length === 3 && cal[0].state === 'idea' && cal[0].title === 'Clownfish homes' && cal[2].state === 'empty', 'the calendar: two planned, Friday still empty');
  { // report #12: the calendar started yesterday and showed its passed slots as open "— empty slot"
    const def = sched.calendar({ days: 7 });
    assert(Y.startOfDay(t) === Date.parse('2026-11-29T23:00:00Z') && def.length === 3 && def.every((x) => Date.parse(x.at) >= Y.startOfDay(t)) && def[0].state === 'idea', `no "from": it starts at the beginning of today, local time (${def.map((x) => x.at).join(', ')})`);
    const past = sched.calendar({ from: '2026-11-23T00:00:00Z', days: 7 });
    assert(past.length === 3 && past.every((x) => x.state === 'missed'), `last week's slots with nothing made are "missed", not open empty slots (${past.map((x) => x.state).join(', ')})`);
    assert(cal[2].state === 'empty' && Date.parse(cal[2].at) > t, 'a slot still to come stays "empty" (open)');
  }

  console.log('\n== work: idle only (a slot under a day away is made anyway) ==');
  sched.start();
  assert(timers.length === 1 && timers[0].ms === 60000, 'start: a one-minute timer');
  r = await sched.tick();
  assert(r.ok && r.started === spare.id, 'Monday\'s episode (8 h away) is made even though the PC is busy');
  await waitIdle(pipe);
  assert(store.getEpisode(spare.id).state === 'review', '…up to the review queue');
  assert(events.some((x) => x.type === 'review' && x.id === spare.id), 'Alfred is told Monday\'s video is ready to check (the "review" episode event)');
  r = await sched.tick();
  assert(!r.started && r.waiting === 'idle', 'Wednesday\'s (2 days away) waits until the PC is idle');
  idle = true;
  r = await sched.tick();
  const wed = r.started;
  assert(!!wed, 'idle → it is made');
  await waitIdle(pipe);
  assert(store.getEpisode(wed).state === 'review', 'Wednesday\'s is in review too');

  console.log('\n== approved → uploaded with publishAt; quota → told, waits ==');
  await pipe.approve(spare.id, { upload: false });
  up.result = { ok: false, code: 'QUOTA_EXCEEDED', message: 'quota' };
  r = await sched.tick();
  assert(r.uploads.length === 1 && !r.uploads[0].ok && events.some((x) => x.type === 'failed' && x.error.code === 'QUOTA_EXCEEDED' && x.error.retryAt), 'quota exceeded → the "failed" event with the retry time (Alfred says what to do)');
  up.result = null;
  r = await sched.tick();
  assert(r.uploads.length === 0, 'it waits for the retry time');
  t = Date.parse(store.getEpisode(spare.id).retry_at) + 1000; // the next day (the slot passed meanwhile)
  r = await sched.tick();
  assert(r.uploads.length === 1 && r.uploads[0].ok && store.getEpisode(spare.id).state === 'published', 'after the reset it goes up (its slot had passed → public right away)');
  assert(notices.some((x) => x.kind === 'late'), 'the late slot was told');
  const lateCount = notices.filter((x) => x.kind === 'late').length;
  await sched.tick();
  assert(notices.filter((x) => x.kind === 'late').length === lateCount, '…only once');

  await pipe.approve(wed, { upload: false });
  r = await sched.tick();
  assert(r.uploads[0] && r.uploads[0].ok && store.getEpisode(wed).state === 'scheduled' && up.calls.slice(-1)[0].publish_at === '2026-12-02T16:00:00.000Z', 'Wednesday\'s goes up now as private with publishAt = its slot');

  console.log('\n== a restart ==');
  const ep = store.createEpisode(ch.id, { topic: 'Sea turtles' }).episode;
  store.updateEpisode(ep.id, { state: 'uploading' });
  const sched2 = Y.createYtScheduler({ store: S.createYtStore({ root: TMP, now }), pipeline: pipe, now, setInterval: () => 1, clearInterval: () => {} });
  r = sched2.start();
  assert(r.resumed === 1 && store.getEpisode(ep.id).state === 'approved', 'an upload cut off by a restart goes back to "approved"');
  assert(sched2.calendar({ from: new Date(t).toISOString(), days: 7 }).length >= 3, 'the new scheduler sees everything from disk');

  console.log('\n== off ==');
  store.saveSettings({ scheduler: { enabled: false } });
  r = await sched.tick();
  assert(r.skipped === 'off', 'scheduler off → nothing happens');
  assert(sched.status().enabled === false && sched.status().running === true, 'status');
  r = await sched.tick({ force: true });
  assert(r.ok && !r.skipped, '"Run now" works even while it is off');

  console.log(`\n${passed} passed, ${failed} failed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
