// test/yt-alfred.test.js — 🎩 Alfred's 📺 YouTube tools and notices:
//  · the yt.* app actions call exactly the yt:* IPC channels the shared brief names; read-only ones run directly,
//    the ones that make / change / publish / connect ask first (card → ✔ Do it); publishing is never "always allowed";
//  · notices: "ready to review", "uploaded / scheduled for <time>", "upload failed — what to do" (a newer one greys
//    out the older ones), no AI call, nothing for an unknown event;
//  · "❓ Everything I can do" lists them under 📺 YouTube; ui.show_tab knows the 📺 tab.   Run: node test/yt-alfred.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const appActions = require('../alfred-app-actions');
const registry = require('../alfred-tools');
const catalog = require('../alfred-catalog');
const ytNotices = require('../yt-notices');
const { createAlfred } = require('../alfred');
const { fakeLlm, toolCall, lastMsg } = require('./alfred-fakes');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-alfred-'));
// the channels agreed in reports/YT_BRIEF.md (core defines them in main.js)
const BRIEF = ['yt:channels', 'yt:channel-save', 'yt:episodes', 'yt:episode-make', 'yt:episode-step', 'yt:review', 'yt:approve', 'yt:remake', 'yt:schedule', 'yt:status', 'yt:connect', 'yt:disconnect'];
// 📈 Insight (ytx-insight): numbers → lessons, A/B tests, research, trend radar, the health dashboard
const INSIGHT = ['yt:insight', 'yt:insight-refresh', 'yt:insight-settings', 'yt:abtest', 'yt:research', 'yt:trends', 'yt:trends-scan', 'yt:trend-use', 'yt:dashboard'];
BRIEF.push(...INSIGHT);
// + the content features (yt-content.js)
BRIEF.push('yt:facts', 'yt:series', 'yt:pronounce', 'yt:story', 'yt:debate', 'yt:remix');
// + the media extras (yt-media-extras.js)
BRIEF.push('yt:shorts', 'yt:brand', 'yt:host', 'yt:cards');
// + 📖 Book → channel (yt-book.js), 🌍 languages (yt-lang.js)
BRIEF.push('yt:book', 'yt:book-make', 'yt:lang', 'yt:lang-run');
// + 🧩 ComfyUI workflows per channel (yt-comfy.js; yt:workflow-export is the tab's button only)
BRIEF.push('yt:workflows', 'yt:workflows-rebuild', 'yt:workflow-set');
// + 💬 yt-engage.js (feature 7)
BRIEF.push('yt:comments', 'yt:comment-draft', 'yt:comment-post', 'yt:comment-update', 'yt:engage-settings'); // 💬 yt-engage.js (feature 7)
// + 🪪 the channel profile (yt-profile.js; yt:profile-image is EXCLUDED — the user's own picture files)
BRIEF.push('yt:profile', 'yt:profile-save', 'yt:profile-fact', 'yt:profile-sister', 'yt:profile-copy');
// + 🤖 full coverage of the tab (the host pictures by path, the workflow export) and ✨ autofill / 🤖 Autopilot (the switch itself is the user's: yt:autopilot-set is EXCLUDED)
BRIEF.push('yt:profile-image', 'yt:workflow-export', 'yt:autofill', 'yt:autofill-apply', 'yt:autopilot', 'yt:autopilot-stop', 'yt:autopilot-undo');

async function main() {
  console.log('\n== the yt.* actions and their channels ==');
  const yt = appActions.ACTIONS.filter((a) => a.id.startsWith('yt.'));
  const chans = new Set(yt.map((a) => a.channel));
  assert(BRIEF.every((c) => chans.has(c)) && [...chans].every((c) => BRIEF.includes(c)), `every brief channel has an action and no other channel is used (${yt.length} actions)`);
  const reads = yt.filter((a) => !a.changes).map((a) => a.id).sort().join(',');
  // the read-only yt.* tools: the base tab's + each feature branch's
  const READS = ['yt.channels', 'yt.episodes', 'yt.review', 'yt.status', 'yt.week'];
  READS.push('yt.dashboard', 'yt.insight', 'yt.insight_refresh', 'yt.trends'); // 📈 Insight
  READS.push('yt.debate', 'yt.facts', 'yt.pronounce', 'yt.remix_candidates', 'yt.series', 'yt.story'); // the content features
  READS.push('yt.brand', 'yt.cards', 'yt.host', 'yt.shorts_plan'); // ✂ 🎨 🧑 💬 the media extras
  READS.push('yt.books', 'yt.languages'); // 📖 🌍
  READS.push('yt.comments', 'yt.engage_settings'); // 💬
  READS.push('yt.profile'); // 🪪
  READS.push('yt.workflows'); // 🧩
  READS.push('yt.ab_tests', 'yt.suggestion', 'yt.autopilot'); // 📈 the A/B list · ✨ a suggestion · 🤖 the autopilot's modes and log
  assert(reads === READS.slice().sort().join(','), `read-only: ${reads}`);
  assert(['yt.ab_test', 'yt.research', 'yt.trends_scan', 'yt.trend_use', 'yt.insight_settings'].every((id) => appActions.get(id).changes && !appActions.get(id).allowAlways), '📈 A/B tests (they change a live video), research / trend scans (AI panes, search allowance), making a timely episode and settings ask first');
  assert(['yt.shorts_make', 'yt.brand_save', 'yt.host_save', 'yt.host_test', 'yt.cards_save'].every((id) => appActions.get(id).changes && !appActions.get(id).allowAlways), 'the media extras\' changes ask first (never "always allowed")');
  assert(['yt.profile_save', 'yt.fact_add', 'yt.sister_link', 'yt.profile_copy'].every((id) => appActions.get(id).changes && !appActions.get(id).allowAlways) && !appActions.get('yt.profile').changes, '🪪 the profile is a look-up; saving it, a new fact, a sister link and duplicate / export / import ask first');
  assert(appActions.get('yt.comment_post').changes && !appActions.get('yt.comment_post').allowAlways && appActions.get('yt.comment_post').call({ episode_id: 'ep-1', kind: 'pinned' })[0].by === 'alfred', 'posting a comment always asks first and says it came from Alfred');
  assert(['yt.approve', 'yt.schedule', 'yt.connect', 'yt.disconnect', 'yt.make', 'yt.channel_save', 'yt.remake', 'yt.step', 'yt.drop', 'yt.book_make', 'yt.translate'].every((id) => appActions.get(id).changes && !appActions.get(id).allowAlways), 'making / publishing / connecting always ask first (never "always allowed")');
  assert(yt.every((a) => !registry.validate({ args: appActions.schemaOf(a) }, a.example).error), 'every example passes its schema');
  assert(yt.every((a) => { const c = a.call(a.example); return c.length === 1 && c[0] && typeof c[0] === 'object'; }), 'every channel gets one object');
  assert(JSON.stringify(appActions.get('yt.week').call({})) === JSON.stringify([{ days: 7 }]) && !('episode_id' in appActions.get('yt.week').call({ days: 3 })[0]), 'yt.week reads the calendar (yt:schedule without episode_id)');
  assert(registry.validate({ args: appActions.schemaOf(appActions.get('yt.step')) }, { episode_id: 'e', step: 'dance' }).error, 'a step that does not exist is refused');
  const callOf = (id, a) => { const e = appActions.get(id); return { ch: e.channel, arg: e.call(a)[0] }; };
  let k = callOf('yt.approve', { episode_id: 'ep-1' });
  assert(k.ch === 'yt:approve' && k.arg.id === 'ep-1' && k.arg.episode_id === 'ep-1' && k.arg.by === 'alfred', 'approve sends the episode id (id + episode_id) and says it came from Alfred');
  k = callOf('yt.schedule', { episode_id: 'ep-1', publish_at: '2026-12-07T17:00:00Z' });
  assert(k.ch === 'yt:episode-step' && k.arg.step === 'edit' && k.arg.id === 'ep-1' && k.arg.publish_at === '2026-12-07T17:00:00Z', 'a new publish time is an edit of the episode');
  k = callOf('yt.drop', { episode_id: 'ep-2' });
  assert(k.ch === 'yt:episode-step' && k.arg.step === 'drop' && k.arg.id === 'ep-2', 'drop = the episode-step "drop"');
  k = callOf('yt.plan', { channel_id: 'ch-1' });
  assert(k.ch === 'yt:schedule' && k.arg.action === 'plan' && k.arg.channel_id === 'ch-1', 'plan = the scheduler plans ahead (yt:schedule action plan)');
  assert(!registry.validate({ args: appActions.schemaOf(appActions.get('ui.show_tab')) }, { tab: 'youtube' }).error, 'ui.show_tab knows the 📺 YouTube tab');
  const desc = registry.get('app_control').describeNow ? registry.get('app_control').describeNow() : registry.get('app_control').description;
  assert(/yt\.approve/.test(desc) && /only when the user asked/.test(desc), 'app_control tells the AI the yt.* actions and that publishing needs the user\'s word');

  console.log('\n== through Alfred: fake LLM → (card → ✔) → the IPC channel ==');
  const q = [];
  const llm = await fakeLlm((body) => (lastMsg(body).role === 'tool' ? { content: `RESULT ${lastMsg(body).content}` } : q.shift() || { content: 'idle' }));
  const invoked = [];
  const file = path.join(TMP, 'alfred.json');
  fs.writeFileSync(file, JSON.stringify({ enabled: true, brain: 'local', local: { endpoint: llm.base, model: 'fake' } }));
  const a = createAlfred({ settingsFile: file, noTimers: true, ctx: { invoke: async (ch, ...args) => { if (ch === 'yt:autopilot-gate') return { ok: true, auto: false }; /* 🤖 Autopilot off: the card as always */ invoked.push({ ch, args }); return ch === 'yt:approve' ? { ok: false, error: 'NOT_CONNECTED', message: 'YouTube is not connected yet. Press 🔗 Connect YouTube.' } : { ok: true, episodes: [] }; }, local: async () => ({ ok: true }) } });
  let good = 0;
  for (const e of yt.filter((x) => x.id !== 'yt.approve')) {
    invoked.length = 0;
    q.push(toolCall(e.changes ? 'app_control' : 'app_info', { action: e.id, args: e.example }));
    let r = await a.ask(`do ${e.id}`);
    const carded = r.type === 'confirm';
    const beforeConfirm = invoked.length;
    if (carded) r = await a.confirm(r.card.id);
    if (carded === e.changes && (!e.changes || beforeConfirm === 0) && invoked.length === 1 && invoked[0].ch === e.channel && JSON.stringify(invoked[0].args) === JSON.stringify(e.call(e.example))) good++;
    else console.log(`      ! ${e.id}: carded=${carded} invoked=${JSON.stringify(invoked)}`);
  }
  assert(good === yt.length - 1, `${good} yt.* actions: read-only ones answer at once, the rest only after ✔ Do it — the right channel and arguments`);
  invoked.length = 0;
  q.push(toolCall('app_control', { action: 'yt.approve', args: { episode_id: 'ep-9' } }));
  let r = await a.ask('approve monday\'s video');
  assert(r.type === 'confirm' && /Approve an episode/.test(JSON.stringify(r.card)) && invoked.length === 0, 'approve shows the "I will" card first and sends nothing');
  r = await a.reject(r.card.id);
  assert(invoked.length === 0, '✖ on the card → nothing is approved');
  q.push(toolCall('app_control', { action: 'yt.approve', args: { episode_id: 'ep-9' } }));
  r = await a.ask('approve it');
  r = await a.confirm(r.card.id);
  assert(invoked.length === 1 && invoked[0].ch === 'yt:approve' && /NOT_CONNECTED|not connected/.test(r.raw || r.text || ''), 'a refusal from the channel comes back to Alfred in plain words');
  q.push(toolCall('app_info', { action: 'yt.approve', args: { episode_id: 'ep-9' } }));
  invoked.length = 0;
  await a.ask('sneak an approve through the read tool');
  assert(invoked.length === 0, 'approve cannot be reached through the read-only tool');
  assert(llm.requests.length > 0, '(the fake LLM was used for the tool calls)');

  console.log('\n== notices ==');
  const nreq = llm.requests.length;
  const notes = () => a.status().chat.filter((m) => m.role === 'notice');
  const ep = { id: 'ep-1', topic: 'octopus hearts', meta: { title: 'Why octopuses have three hearts' }, publish_at: '2026-12-07T17:00:00Z' };
  a.onAppEvent('yt-episode', { type: 'review', episode: ep, channel: { name: 'Ocean Facts' } });
  let n = notes();
  assert(n.length === 1 && /“Why octopuses have three hearts” \(Ocean Facts\) is ready for you to check/.test(n[0].text) && /📺 YouTube tab → Review/.test(n[0].text) && n[0].ref === 'yt:ep-1', `ready to review: "${n[0] && n[0].text}"`);
  a.onAppEvent('yt-episode', { type: 'scheduled', episode: Object.assign({}, ep, { youtube: { video_id: 'v1', url: 'https://youtu.be/v1' } }) });
  n = notes();
  assert(n.length === 2 && /uploaded and scheduled for /.test(n[1].text) && /https:\/\/youtu\.be\/v1/.test(n[1].text), `scheduled for <time>: "${n[1] && n[1].text}"`);
  assert(n[0].outdated === true && !n[1].outdated, 'the "ready to review" note is greyed out once it is scheduled');
  a.onAppEvent('yt', { type: 'failed', episode: { id: 'ep-2', meta: { title: 'Squid ink' } }, error: { code: 'QUOTA_EXCEEDED', message: 'Today\'s YouTube allowance for your Google Cloud project is used up. It starts again at midnight Pacific time.', retryAt: '2026-12-01T08:00:00.000Z' } });
  n = notes();
  assert(/upload of “Squid ink” failed: Today's YouTube allowance for your Google Cloud project is used up\. What to do: Nothing to do — .*midnight Pacific/.test(n[n.length - 1].text), `failed — what to do (quota): "${n[n.length - 1].text}"`);
  a.onAppEvent('yt-episode', { type: 'failed', episode: { id: 'ep-3', meta: { title: 'Eels' } }, error: { code: 'RECONNECT', message: 'Google no longer accepts the saved YouTube connection (it expired or was removed). Press …' } });
  n = notes();
  assert(/What to do: Press 🔗 Connect YouTube/.test(n[n.length - 1].text), 'failed — what to do (reconnect)');
  a.onAppEvent('yt-episode', { type: 'failed', episode: { id: 'ep-4', meta: { title: 'Rays' } }, error: { code: 'WEIRD', message: 'Something odd.' } });
  n = notes();
  assert(/What to do: Open the 📺 YouTube tab → the episode and press 🔁 Retry upload/.test(n[n.length - 1].text), 'failed — an unknown code still says what to do');
  const c0 = notes().length;
  a.onAppEvent('yt-episode', { type: 'dance', episode: ep });
  a.onAppEvent('yt-episode', { type: 'review' });
  a.onAppEvent('yt-episode', null);
  assert(notes().length === c0, 'unknown / incomplete events make no notice');
  assert(llm.requests.length === nreq, 'no AI call for any notice');
  a.setSettings({ notices: false });
  a.onAppEvent('yt-episode', { type: 'review', episode: { id: 'ep-5', meta: { title: 'x' } } });
  assert(notes().length === c0, 'notices off → none');
  assert(ytNotices.noticeFor({ type: 'uploaded', episode: { id: 'e', meta: { title: 't' }, youtube: { url: 'javascript:alert(1)' } } }).text.indexOf('javascript') === -1, 'only a real YouTube link is put in a notice');
  for (const code of ['QUOTA_EXCEEDED', 'UPLOAD_LIMIT', 'RECONNECT', 'NOT_SET_UP', 'NETWORK']) assert(typeof ytNotices.WHAT_TO_DO[code] === 'function', `what to do after ${code}`);
  // alfred-main forwards the broadcast to the watcher
  assert(/channel === 'yt-episode' \|\| channel === 'yt'/.test(fs.readFileSync(path.join(__dirname, '..', 'alfred-main.js'), 'utf8')), 'alfred-main forwards the yt-episode / yt broadcasts to his watcher');

  console.log('\n== ❓ Everything I can do ==');
  const cat = catalog.build({});
  const g = cat.groups.find((x) => x.id === 'youtube');
  assert(g && g.icon === '📺' && g.items.length === yt.length && g.items.every((i) => i.id.startsWith('yt.')), `the 📺 YouTube group lists all ${yt.length} controls`);
  assert(g && g.items.find((i) => i.id === 'yt.week').example === 'What\'s coming on my YouTube channel this week?', 'with requests in plain words');

  await llm.close();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
