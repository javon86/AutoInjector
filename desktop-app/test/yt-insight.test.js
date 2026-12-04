'use strict';
// test/yt-insight.test.js — 📈 Insight (yt-insight.js + yt-analytics.js + yt-learn.js + yt-abtest.js + yt-research.js)
// with the REAL yt-upload.js client against a FAKE local Google (never the real one): YouTube Analytics reports
// (per video, retention, channel, by day), videos.list / channels.list / search.list / chart=mostPopular /
// videos.update / thumbnails.set, quota counting, the scope check ("reconnect once"), the Analytics API being off.
// Covers: 1 lessons from the numbers (+ fed into the REAL pipeline's prompts), 2 the A/B test end to end with an
// honest proxy (fair windows, the winner stays, stop puts the original back, title switch keeps the rest of the
// snippet), 3 research before writing (AI + capped / cached search), 16 the trend radar (proposal, dedupe, make,
// dismiss), 8 the dashboard JSON, per-channel settings, and that logs carry no topic / title.
// Run: node test/yt-insight.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const yt = require('../yt-upload');
const storeLib = require('../yt-store');
const { createYtInsight } = require('../yt-insight');
const { createYtPipeline } = require('../yt-pipeline');
const learn = require('../yt-learn');
const { analyse, ORDER, HONEST_NOTE } = require('../yt-abtest');
const { normInsight } = require('../yt-insight-settings');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-insight-'));
const DAY = 86400000, HOUR = 3600000;
const SCOPES_ALL = yt.SCOPES.join(' ');
const SCOPES_OLD = yt.SCOPES.filter((s) => !/yt-analytics/.test(s)).join(' ');

// ------------------------------------------------------------------ the fake Google
function fakeGoogle() {
  const S = { hits: {}, videos: {}, analyticsOff: false, retention: {}, thumbs: [], updates: [], snippets: {}, searchItems: [], popular: [], forbidAnalytics: false };
  const hit = (k) => { S.hits[k] = (S.hits[k] || 0) + 1; };
  const json = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const apiErr = (res, status, reason) => json(res, status, { error: { code: status, message: reason, errors: [{ reason }] } });
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const body = Buffer.concat(chunks);
      if (req.headers.authorization !== 'Bearer at-1') return apiErr(res, 401, 'authError');
      hit(`${req.method} ${u.pathname}`);
      const q = Object.fromEntries(u.searchParams);
      if (u.pathname === '/analytics/reports') {
        hit(`analytics:${q.dimensions || 'none'}`);
        if (S.analyticsOff) return apiErr(res, 403, 'accessNotConfigured');
        if (S.forbidAnalytics) return apiErr(res, 403, 'forbidden');
        if (q.ids !== 'channel==MINE' || !q.startDate || !q.endDate || !q.metrics) return apiErr(res, 400, 'badRequest');
        const metrics = q.metrics.split(',');
        if (q.dimensions === 'video') {
          const ids = (/^video==(.+)$/.exec(q.filters || '') || [])[1].split(',');
          const recent = q.startDate !== '2005-02-14';
          return json(res, 200, { columnHeaders: [{ name: 'video' }].concat(metrics.map((m) => ({ name: m }))), rows: ids.filter((id) => S.videos[id]).map((id) => [id].concat(metrics.map((m) => { const v = S.videos[id]; const x = { views: v.views, estimatedMinutesWatched: v.views * 0.5, averageViewDuration: v.avg_sec, averageViewPercentage: v.avg_pct, likes: 3, shares: 1, comments: 2, subscribersGained: 1 }[m]; return recent && m === 'views' ? Math.round(x / 2) : x; }))) });
        }
        if (q.dimensions === 'elapsedVideoTimeRatio') {
          const id = (/^video==(.+)$/.exec(q.filters || '') || [])[1];
          const curve = S.retention[id] || [];
          return json(res, 200, { columnHeaders: [{ name: 'elapsedVideoTimeRatio' }, { name: 'audienceWatchRatio' }], rows: curve });
        }
        if (q.dimensions === 'day') return json(res, 200, { columnHeaders: [{ name: 'day' }, { name: 'views' }, { name: 'estimatedMinutesWatched' }, { name: 'subscribersGained' }], rows: [['2026-11-01', 100, 40, 2], ['2026-11-02', 150, 60, 3], ['2026-11-03', 90, 30, 1]] });
        return json(res, 200, { columnHeaders: metrics.map((m) => ({ name: m })), rows: [metrics.map((m) => ({ views: 340, estimatedMinutesWatched: 130, averageViewDuration: 31, averageViewPercentage: 64.5, subscribersGained: 6, subscribersLost: 1, likes: 20, shares: 4 }[m]))] });
      }
      if (req.method === 'GET' && u.pathname === '/api/channels') return json(res, 200, { items: [{ id: 'UC123', snippet: { title: 'Lighthouse Tales' }, statistics: { subscriberCount: '1234', viewCount: '56789', videoCount: '12' } }] });
      if (req.method === 'GET' && u.pathname === '/api/search') { S.lastSearch = q; return json(res, 200, { items: S.searchItems }); }
      if (req.method === 'GET' && u.pathname === '/api/videos') {
        if (q.chart === 'mostPopular') { S.lastChart = q; return json(res, 200, { items: S.popular }); }
        const ids = String(q.id || '').split(',');
        return json(res, 200, { items: ids.filter((id) => S.videos[id]).map((id) => ({ id, snippet: Object.assign({ title: S.videos[id].title, publishedAt: S.videos[id].published_at, categoryId: '27', description: 'The description.', tags: ['a', 'b'], defaultLanguage: 'en' }, S.snippets[id] || {}), statistics: { viewCount: String(S.videos[id].public_views != null ? S.videos[id].public_views : S.videos[id].views), likeCount: '3', commentCount: '2' }, contentDetails: { duration: `PT${S.videos[id].seconds}S` } })) });
      }
      if (req.method === 'PUT' && u.pathname === '/api/videos') { const b = JSON.parse(body.toString()); S.updates.push(b); S.snippets[b.id] = b.snippet; return json(res, 200, b); }
      if (req.method === 'POST' && u.pathname === '/upload/thumbnails/set') { S.thumbs.push({ videoId: q.videoId, body: body.toString() }); return json(res, 200, { items: [] }); }
      return apiErr(res, 404, 'notFound');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve({ S, server, endpoints: { api: `${base}/api`, upload: `${base}/upload`, analytics: `${base}/analytics`, token: `${base}/token`, revoke: `${base}/revoke`, auth: `${base}/auth` } });
  }));
}
const fakeSecrets = { available: () => true, seal: (v) => `sealed:${Buffer.from(String(v)).toString('base64')}`, open: (v) => Buffer.from(String(v).replace(/^sealed:/, ''), 'base64').toString() };
function connectedClient(g, dir, scope) {
  const stateFile = path.join(dir, 'upload-state.json');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ clientId: '1234567890-abcdefgh.apps.googleusercontent.com', clientSecretSealed: fakeSecrets.seal('GOCSPX-x'), tokensSealed: fakeSecrets.seal(JSON.stringify({ access_token: 'at-1', refresh_token: 'rt-1', expires_at: Date.now() + 10 * DAY, scope })), channel: { id: 'UC123', title: 'Lighthouse Tales' } }));
  return yt.createYouTubeClient({ secrets: fakeSecrets, stateFile, endpoints: g.endpoints, log: () => {} });
}

async function main() {
  // ================================================================== pure parts
  console.log('\n== settings (per channel, sensible defaults) ==');
  const d0 = normInsight(null);
  assert(d0.learn.enabled && d0.learn.feed_scripts && !d0.learn.auto_length && d0.ab.enabled && !d0.ab.auto && d0.ab.kind === 'thumbnail' && d0.research.enabled && d0.research.source === 'ai' && d0.trends.enabled && d0.trends.source === 'ai' && d0.dashboard.days === 28, 'defaults: learn + feed on, A/B available but never by itself, research + radar with the AI panes (no YouTube units), 28-day dashboard');
  const d1 = normInsight({ ab: { auto: true, kind: 'dance', window_hours: 99 }, trends: { region: 'gb', every_hours: 1 } }, d0);
  assert(d1.ab.auto && d1.ab.kind === 'thumbnail' && d1.ab.window_hours === 12 && d1.trends.region === 'GB' && d1.trends.every_hours === 3 && d1.learn.enabled, 'partial changes merge; junk is clamped or ignored');

  console.log('\n== 1: lessons from the numbers (yt-learn) ==');
  const now0 = Date.parse('2026-11-30T12:00:00Z');
  const mkRow = (i, o) => ({ episode: { id: `ep-${i}`, topic: o.title, meta: { title: o.title }, youtube: { video_id: `v${i}` }, files: { video_seconds: o.sec }, script: { scenes: [{ narration: o.hook || 'Why do lighthouses blink?' }] } }, stat: { views: o.views, avg_pct: o.pct, published_at: new Date(now0 - (o.age || 6) * DAY).toISOString(), retention: o.curve || null } });
  let L = learn.computeLessons({ format: 'shorts' }, [mkRow(1, { title: 'A', sec: 30, views: 100, pct: 70 }), mkRow(2, { title: 'B', sec: 30, views: 100, pct: 70, age: 1 })], now0);
  assert(!L.enough && /Lessons start once 3 videos/.test(L.note) && L.n === 1, 'too few videos (a 1-day-old one does not count: the numbers are late) → no lessons, says why');
  const curve = (early) => [[0, 1], [0.05, 0.85], [0.1, early], [0.2, early - 0.05], [0.3, early - 0.08], [0.4, early - 0.1], [0.5, early - 0.12], [0.55, early - 0.25], [0.6, early - 0.27], [0.8, early - 0.3], [1, early - 0.33]];
  const rows = [
    mkRow(1, { title: 'Why do lighthouses blink?', sec: 30, views: 900, pct: 82, curve: curve(0.62) }),
    mkRow(2, { title: 'How tall is the tallest lighthouse?', sec: 34, views: 800, pct: 79, curve: curve(0.6) }),
    mkRow(3, { title: 'Lighthouse keepers', sec: 56, views: 200, pct: 51, curve: curve(0.5), hook: 'Long ago on a distant rocky shore far away from any town lived a keeper who every single night climbed up the stairs.' }),
    mkRow(4, { title: 'The lamp room', sec: 58, views: 150, pct: 48, curve: curve(0.48), hook: 'There was once a very old lamp in a very old tower that people in the village talked about for years and years and years.' }),
    mkRow(5, { title: 'Is this the oldest lighthouse?', sec: 32, views: 700, pct: 77 }),
    mkRow(6, { title: 'Fog horns', sec: 59, views: 120, pct: 50 }),
  ];
  L = learn.computeLessons({ format: 'shorts', target_seconds: 50 }, rows, now0);
  const key = (k) => L.lessons.find((x) => x.key === k);
  assert(L.enough && L.n === 6, `6 videos → lessons (${L.lessons.map((x) => x.key).join(', ')})`);
  assert(key('length') && /Shorter videos keep people watching better/.test(key('length').text) && L.suggested_seconds >= 30 && L.suggested_seconds <= 40 && /aim for about \d+ seconds/.test(key('length').prompt), `length: shorter wins, suggests ${L.suggested_seconds} s`);
  assert(key('hook') && /gone by the first tenth/.test(key('hook').text) && key('hook').evidence.watching_at_10pct < 75, 'hook: the retention curves show the opening losing viewers');
  assert(key('pacing') && key('pacing').evidence.at_ratio > 0.5 && key('pacing').evidence.at_ratio < 0.6, 'pacing: the dip after half-way is found (where viewers leave)');
  assert(key('hook_short') && /12 words or fewer/.test(key('hook_short').text), 'short first sentences kept more viewers');
  assert(key('title_question') && /phrased as a question get/.test(key('title_question').text), 'titles: questions get more views per day');
  assert(key('topics') && /Why do lighthouses blink/.test(key('topics').text), 'the best topics are named');
  const pScript = learn.promptLines(L.lessons, 'script'), pMeta = learn.promptLines(L.lessons, 'metadata'), pIdeas = learn.promptLines(L.lessons, 'ideas');
  assert(pScript.some((x) => /Length: aim/.test(x)) && pScript.some((x) => /^Hook:/.test(x)) && !pScript.some((x) => /^Title:/.test(x)) && pMeta.some((x) => /^Title:/.test(x)) && pIdeas.some((x) => /Topics that worked/.test(x)), 'each prompt gets its own lessons (script: length / hook / pacing; metadata: titles; ideas: topics)');
  const flat = learn.computeLessons({ format: 'shorts' }, [1, 2, 3, 4].map((i) => mkRow(i, { title: `T${i}`, sec: 30 + i * 5, views: 300, pct: 70 })), now0);
  assert(flat.enough && !flat.lessons.some((x) => ['length', 'title_question', 'time'].includes(x.key)), 'no difference in the numbers → no made-up lesson');

  console.log('\n== 2: the A/B analysis (honest proxy) ==');
  const t0 = Date.parse('2026-11-01T17:00:00Z');
  const wins = (rateA, rateB, noise, decay) => ORDER.map((v, i) => { const start = t0 + i * 6 * HOUR; const base = (v === 'B' ? rateB : rateA) * 6 * Math.exp(-(decay || 0) * i) * (noise ? noise[i] : 1); return { variant: v, start, end: start + 6 * HOUR, views_start: 1000 * i, views_end: 1000 * i + Math.round(base) }; });
  const noise = [1.04, 0.97, 1.02, 0.96, 1.03, 0.98, 1.01, 0.99];
  let a = analyse(wins(30, 45, noise, 0.15));
  assert(a.verdict === 'b_wins' && a.winner === 'B' && a.lift > 0.4 && a.lift < 0.6, `B +50 % on a decaying video → B wins (lift ${a.lift}, t ${a.t})`);
  a = analyse(wins(30, 30, [1.15, 0.85, 1.1, 0.9, 1.2, 0.8, 1.05, 0.95], 0.15));
  assert(a.verdict === 'no_clear' && a.winner === null && /No clear winner/.test(a.text), `same versions + noise + decay → no clear winner, the original stays (lift ${a.lift})`);
  a = analyse(wins(1, 1.5, noise, 0));
  assert(a.verdict === 'too_few' && /too few/.test(a.text), 'a handful of views → "too few to tell"');
  a = analyse(wins(30, 45, noise, 0).slice(0, 2));
  assert(a.verdict === 'too_short', 'stopped after two windows → nothing fair to compare');
  const slots = (vv) => [0, 1, 2, 3].map((q) => ORDER.filter((x, i) => i % 4 === q && x === vv).length);
  assert(slots('A').every((n) => n === 1) && slots('B').every((n) => n === 1) && ORDER.reduce((s, v, i) => s + (v === 'A' ? i : -i), 0) === 0, 'the window order is fair: each version once in every quarter of the day, same average age');
  assert(/does not give apps thumbnail impressions or click-through rate/.test(HONEST_NOTE) && /Test & compare/.test(HONEST_NOTE), 'the honest note says what YouTube does not give apps');

  // ================================================================== against the fake Google
  const g = await fakeGoogle();
  const root = path.join(TMP, 'youtube');
  let clock = Date.parse('2026-11-30T12:00:00Z');
  const now = () => clock;
  const logs = [];
  const log = (k, d) => logs.push({ k, d });
  const store = storeLib.createYtStore({ root, log, now });
  const ch = store.saveChannel({ name: 'Lighthouse Tales', niche: 'lighthouses and their keepers', format: 'shorts', target_seconds: 50, topics: ['lighthouse keepers'] }).channel;
  assert(ch.insight && ch.insight.learn.enabled && ch.insight.trends.source === 'ai', 'a new channel gets the insight settings with their defaults');
  let client = connectedClient(g, root, SCOPES_ALL);
  const prompts = [];
  const notices = [];
  const ai = { async ask({ who, prompt }) {
    prompts.push({ who, prompt });
    if (/You research a topic/.test(prompt)) return { ok: true, who, text: JSON.stringify({ facts: [{ claim: 'Eddystone was rebuilt four times.', source: 'https://example.org/eddystone' }, { claim: 'Keepers wound the clockwork.', source: 'not a url' }], angles: ['their families'], questions: ['Did they live alone?'], avoid: ['all are haunted'], covered: ['ghost stories'] }) };
    if (/Find what is timely RIGHT NOW/.test(prompt)) return { ok: true, who, text: `Sure! ${JSON.stringify({ ideas: [{ topic: 'Lighthouse Day: the oldest working lighthouses', why_now: 'National Lighthouse Day is this week.', until: '2026-12-09', source: 'https://example.org/day' }, { topic: 'Lighthouse keepers', why_now: 'repeat', until: '2026-12-09' }] })}` };
    if (/alternative YouTube title/.test(prompt)) return { ok: true, who, text: '{"title": "What did the keeper see?"}' };
    if (/Suggest \d+ fresh/.test(prompt)) return { ok: true, who, text: '{"topics": ["Lighthouse cats"]}' };
    if (/second reviewer/.test(prompt)) return { ok: true, who: 'gemini', text: '{"ok": true, "scenes": []}' };
    return { ok: true, who: 'claude', text: JSON.stringify({ title: 'Lamps', scenes: [{ narration: 'Why do lamps turn? Because ships need to know where they are at night.', visual: 'lamp', onscreen: '' }, { narration: 'The lens bends the light into a beam that reaches far over the dark sea for miles.', visual: 'lens', onscreen: '' }, { narration: 'And so the keepers kept it turning every single night of the year, whatever the weather.', visual: 'keeper', onscreen: '' }] }) };
  } };
  let pipeline = null;
  const ins = createYtInsight({ store, ai, client: () => client, log, now, notify: (kind, k, text) => notices.push({ kind, key: k, text }), pipeline: { run: async (id, o) => { ins.__runs = (ins.__runs || []).concat([{ id, o }]); return { ok: true }; }, isBusy: () => false } });

  // six published episodes with their numbers on the fake YouTube
  const specs = [
    ['Why do lighthouses blink?', 30, 900, 82, 0.62], ['How tall is the tallest lighthouse?', 34, 800, 79, 0.6], ['Lighthouse keepers', 56, 200, 51, 0.5],
    ['The lamp room', 58, 150, 48, 0.48], ['Is this the oldest lighthouse?', 32, 700, 77, null], ['Fog horns', 59, 120, 50, null],
  ];
  const eps = [];
  specs.forEach(([title, sec, views, pct, early], i) => {
    const e = store.createEpisode(ch.id, { topic: title }).episode;
    const vid = `vid${i + 1}xxxxxx`;
    const pub = new Date(clock - (4 + i) * DAY).toISOString();
    store.updateEpisode(e.id, { state: 'published', meta: Object.assign({}, e.meta, { title }), publish_at: pub, youtube: { video_id: vid, url: `https://youtu.be/${vid}`, uploaded_at: pub }, files: { video_seconds: sec, thumbnails: [], thumbnail: null }, script: { scenes: [{ narration: i < 2 ? 'Why do lighthouses blink?' : 'Long ago on a distant rocky shore far away from any town lived a keeper who every single night climbed.' }] } });
    g.S.videos[vid] = { title, views, avg_pct: pct, avg_sec: sec * pct / 100, seconds: sec, published_at: pub };
    if (early) g.S.retention[vid] = curve(early);
    eps.push(store.getEpisode(e.id));
  });

  console.log('\n== 1: ↻ get the latest numbers → lessons ==');
  const q0 = client.quota().used;
  let r = await ins.refresh(ch.id);
  assert(r.ok && r.channels[0].videos === 6 && r.channels[0].lessons >= 4 && /2–3 days behind/.test(r.message), `refresh: 6 videos, ${r.channels[0].lessons} lessons — "${r.message}"`);
  assert(g.S.hits['analytics:video'] === 2 && g.S.hits['analytics:elapsedVideoTimeRatio'] === 6 && g.S.hits['analytics:day'] === 1 && g.S.hits['analytics:none'] === 1, 'Analytics: per video (lifetime + last 28 days), retention per video, the channel by day and in total');
  assert(client.quota().used - q0 === 2, `the Data API units spent: videos.list + channels.list = 2 (Analytics has its own quota) — spent ${client.quota().used - q0}`);
  let I = ins.insight(ch.id);
  assert(I.ok && I.lessons.enough && I.lessons.lessons.some((l) => l.key === 'length') && I.lessons.lessons.some((l) => l.key === 'hook') && I.videos.length === 6 && I.videos[0].avg_pct > 0 && !I.needs_reconnect, 'yt:insight: the lessons, every video with views / % watched');
  const stats = JSON.parse(fs.readFileSync(path.join(root, ch.id, 'insight', 'stats.json'), 'utf8'));
  assert(stats.videos['vid1xxxxxx'].retention.length === 11 && stats.videos['vid1xxxxxx'].recent.views === 450, 'saved per video: retention curve, the last-28-days numbers');
  r = await ins.refresh(ch.id);
  assert(g.S.hits['analytics:elapsedVideoTimeRatio'] === 6, `retention is read again at most once a day (${g.S.hits['analytics:elapsedVideoTimeRatio']})`);

  console.log('\n== 8: the dashboard (the tab + the phone) ==');
  const hits0 = JSON.stringify(g.S.hits);
  store.createEpisode(ch.id, { topic: 'waiting one' });
  const fe = store.createEpisode(ch.id, { topic: 'broken one' }).episode; store.updateEpisode(fe.id, { state: 'failed' });
  const D = await ins.dashboard({});
  const dc = D.channels[0];
  assert(D.ok && D.version === 1 && D.connected && D.account.subscribers === 1234 && D.account.last.views === 340 && D.account.by_day.length === 3 && D.quota && D.quota.limit === 10000, 'the whole YouTube channel: subscribers, last 28 days, views by day, quota');
  assert(dc.health === 'act' && dc.alerts.some((x) => x.code === 'FAILED') && dc.failed === 1 && dc.numbers.videos === 6 && dc.numbers.last.views > 0 && dc.top_videos[0].title === 'Why do lighthouses blink?' && dc.lessons.length >= 3 && dc.last_published && dc.settings.dashboard.days === 28, `per channel: health "${dc.health}" with alerts, numbers, top videos, lessons, last upload`);
  assert(JSON.stringify(g.S.hits) === hits0, 'the dashboard reads no network unless refresh: true');
  assert(D.alerts.every((x) => x.channel_id === ch.id && x.text), 'alerts are flattened with their channel for the phone');

  console.log('\n== 1 + 3: the lessons and the research go into the REAL pipeline\'s prompts ==');
  pipeline = createYtPipeline({ store, ai, log, now, insight: () => ins });
  const ne = store.createEpisode(ch.id, { topic: 'How lighthouse lenses work' }).episode;
  prompts.length = 0;
  await pipeline.run(ne.id, { only: 'script' });
  const sp = prompts.find((p) => /You write the narration script/.test(p.prompt));
  const rp = prompts.find((p) => /You research a topic/.test(p.prompt));
  assert(rp && prompts.indexOf(rp) < prompts.indexOf(sp) && rp.who === 'claude', 'research is asked first, of a pane that can browse');
  assert(sp && /What this channel's own YouTube numbers say/.test(sp.prompt) && /Length: aim for about \d+ seconds/.test(sp.prompt) && /Hook:/.test(sp.prompt), 'the script prompt carries the lessons (length, hook)');
  assert(sp && /Research notes for this topic/.test(sp.prompt) && /Eddystone was rebuilt four times\. \(source: example\.org\)/.test(sp.prompt) && /no source — only use if you are sure/.test(sp.prompt) && /Do NOT repeat these myths/.test(sp.prompt), 'the script prompt carries the research (facts with their source, unsourced ones marked, myths to avoid)');
  let ep = store.getEpisode(ne.id);
  assert(ep.research && ep.research.ok && ep.research.facts.length === 2 && ep.research.facts[1].source === '' && ep.script.scenes.length === 3, 'the research is saved on the episode (a bad URL is dropped), the script is written');
  prompts.length = 0;
  await pipeline.run(ne.id, { only: 'script', force: true });
  assert(!prompts.some((p) => /You research/.test(p.prompt)) && prompts.some((p) => /Research notes/.test(p.prompt)), 'a remade script reuses the research (no second lookup)');
  prompts.length = 0;
  await pipeline.run(ne.id, { only: 'metadata' });
  assert(prompts.some((p) => /title, description and tags/.test(p.prompt) && /Title: prefer a title phrased as a question/.test(p.prompt)), 'the metadata prompt carries the title lesson');
  store.saveChannel({ id: ch.id, insight: { learn: { feed_scripts: false }, research: { enabled: false } } });
  const ne2 = store.createEpisode(ch.id, { topic: 'Lighthouse lenses part two' }).episode;
  prompts.length = 0;
  await pipeline.run(ne2.id, { only: 'script' });
  assert(!prompts.some((p) => /You research|own YouTube numbers/.test(p.prompt)), 'switched off per channel → no lessons, no research in the prompt');
  store.saveChannel({ id: ch.id, insight: { learn: { feed_scripts: true }, research: { enabled: true } } });
  const failAi = { ask: async () => ({ ok: false, error: 'BUSY', say: 'busy' }) };
  const ins2 = createYtInsight({ store, ai: failAi, client: () => client, log, now });
  const ctx = await ins2.context('script', store.getEpisode(ne2.id), store.getChannel(ch.id), {});
  assert(Array.isArray(ctx) && ctx.some((x) => /own YouTube numbers/.test(x)) && !ctx.some((x) => /Research notes/.test(x)) && store.getEpisode(ne2.id).research.ok === false, 'no AI free for research → the script still gets written with the lessons (the failed research is noted)');

  console.log('\n== 3: research with YouTube search (100 units — capped, cached, never the upload\'s room) ==');
  g.S.searchItems = [{ id: { videoId: 'vid1xxxxxx' }, snippet: { title: 'How lenses work', channelTitle: 'Other', publishedAt: '2026-01-01T00:00:00Z' } }];
  const before = client.quota().used;
  r = await ins.research.research(ne.id, { source: 'api', force: true });
  assert(r.ok && r.research.top_videos.length === 1 && r.research.top_videos[0].views === 900 && g.S.lastSearch.type === 'video' && g.S.lastSearch.order === 'viewCount', 'search.list + videos.list for the view counts');
  assert(client.quota().used - before === 101, `quota counted: 100 + 1 (${client.quota().used - before})`);
  r = await ins.research.research(ne.id, { source: 'api', force: true });
  assert(r.ok && g.S.hits['GET /api/search'] === 1 && client.quota().used - before === 101, 'the same question again → from the cache, no units');
  r = await ins.research.research(ne2.id, { source: 'api', force: true });
  r = await ins.research.research(eps[0].id, { source: 'api', force: true });
  assert(!r.ok && /searches for research are used/.test(r.research.notes.join(' ')) && g.S.hits['GET /api/search'] === 2, 'the daily cap (2 by default) stops the third search, in plain words');
  client.setQuotaLimit(1800);
  const capCh = store.saveChannel({ name: 'Cap test', niche: 'x', insight: { research: { api_per_day: 10 } } }).channel;
  const capEp = store.createEpisode(capCh.id, { topic: 'Something else entirely' }).episode;
  r = await ins.research.research(capEp.id, { source: 'api' });
  assert(!r.ok && /room is kept for uploads/.test(r.research.notes.join(' ')), 'never eats into the room an upload needs');
  client.setQuotaLimit(10000);
  store.removeChannel(capCh.id);

  console.log('\n== 2: an A/B test on a live video (thumbnails.set every switch, the winner stays) ==');
  const abEp = eps[0];
  const thA = path.join(abEp.dir, 'thumb-1.jpg'), thB = path.join(abEp.dir, 'thumb-2.jpg');
  fs.writeFileSync(thA, 'AAAA'); fs.writeFileSync(thB, 'BBBB');
  store.updateEpisode(abEp.id, (e) => { e.files.thumbnails = [thA, thB]; e.files.thumbnail = thA; return e; });
  const vid = abEp.youtube.video_id;
  g.S.videos[vid].public_views = 5000;
  store.updateEpisode(eps[1].id, (e) => { e.youtube.private_only = true; return e; });
  r = await ins.ab.start(eps[1].id, {});
  assert(!r.ok && r.code === 'PRIVATE_ONLY', 'a private video (unverified app) is refused: nobody would see either version');
  r = await ins.ab.start(eps[2].id, { kind: 'thumbnail' });
  assert(!r.ok && r.code === 'NO_SECOND_THUMBNAIL', 'no second thumbnail → says what to do');
  store.saveChannel({ id: ch.id, insight: { learn: { refresh_hours: 168 }, trends: { enabled: false } } }); // (only the test moves on in this loop)
  const qAb = client.quota().used;
  r = await ins.ab.start(abEp.id, { kind: 'thumbnail', by: 'you' });
  assert(r.ok && r.ab.status === 'running' && r.ab.windows.length === 1 && r.ab.windows[0].views_start === 5000 && r.ab.variants.B.thumbnail === thB, 'started: the first window (A) opens with the view count now');
  let shown = 'A';
  const noiseAb = [1.03, 0.98, 1.02, 0.97, 1.01, 0.99, 1.04, 0.96];
  for (let i = 0; i < ORDER.length; i++) {
    clock += 6 * HOUR;
    const rate = (shown === 'B' ? 45 : 30) * Math.exp(-0.1 * i) * noiseAb[i];
    g.S.videos[vid].public_views += Math.round(rate * 6);
    await ins.tick();
    const last = g.S.thumbs[g.S.thumbs.length - 1];
    if (last) shown = last.body === 'BBBB' ? 'B' : 'A';
  }
  ep = store.getEpisode(abEp.id);
  assert(ep.ab.status === 'done' && ep.ab.windows.length === 8 && ep.ab.result.winner === 'B' && ep.ab.result.kept === 'B', `done after 8 windows: ${ep.ab.result.text}`);
  assert(g.S.thumbs.length === 5 && g.S.thumbs.map((t) => t.body[0]).join('') === 'BABAB', `the thumbnail switched at each change of version (${g.S.thumbs.map((t) => t.body[0]).join('')}), and B stayed`);
  assert(ep.files.thumbnail === thB, 'the episode\'s record follows what is on YouTube now');
  assert(client.quota().used - qAb === 5 * 50 + 9, `units: 5 switches × 50 + 9 view reads (${client.quota().used - qAb})`);
  assert(notices.some((n) => n.kind === 'abtest' && /A\/B test finished/.test(n.text) && /Version B won/.test(n.text)), '🎩 Alfred is told the result');

  console.log('\n== 2: a title test — videos.update keeps the rest of the snippet; ⏹ Stop puts the original back ==');
  const tEp = eps[4];
  r = await ins.ab.start(tEp.id, { kind: 'title' });
  assert(r.ok && r.ab.variants.B.title === 'What did the keeper see?' && prompts.some((p) => /alternative YouTube title/.test(p.prompt)), 'title B written by the AI when none is given');
  clock += 6 * HOUR; g.S.videos[tEp.youtube.video_id].public_views = (g.S.videos[tEp.youtube.video_id].public_views || 700) + 100;
  await ins.tick();
  const up = g.S.updates[g.S.updates.length - 1];
  assert(up && up.id === tEp.youtube.video_id && up.snippet.title === 'What did the keeper see?' && up.snippet.description === 'The description.' && up.snippet.tags.join() === 'a,b' && up.snippet.categoryId === '27' && up.snippet.defaultLanguage === 'en', 'the title switch sends the whole snippet back (description, tags, category, language kept)');
  r = await ins.ab.stop(tEp.id);
  ep = store.getEpisode(tEp.id);
  assert(r.ok && ep.ab.status === 'stopped' && g.S.updates[g.S.updates.length - 1].snippet.title === 'Is this the oldest lighthouse?' && ep.meta.title === 'Is this the oldest lighthouse?', 'stopped → the original title is back');

  console.log('\n== 16: the trend radar ==');
  notices.length = 0;
  store.saveChannel({ id: ch.id, insight: { trends: { enabled: true } } });
  r = await ins.research.scan(ch.id);
  let T = ins.research.trends(ch.id);
  assert(r.ok && r.added === 1 && T.items[0].topic === 'Lighthouse Day: the oldest working lighthouses' && T.items[0].source === 'https://example.org/day' && T.items[0].until === '2026-12-09', 'a timely idea is kept (a repeat of an earlier topic is not)');
  assert(notices.length === 1 && notices[0].kind === 'trend' && /A timely idea for Lighthouse Tales/.test(notices[0].text) && /Want me to make it\?/.test(notices[0].text), '🎩 Alfred proposes it (asks; makes nothing)');
  r = await ins.research.scan(ch.id);
  assert(r.ok && r.added === 0 && notices.length === 1, 'the same idea again is not added or proposed twice');
  r = ins.useTrend({ channel_id: ch.id, key: T.items[0].key, action: 'make' });
  ep = store.getEpisode(r.episode_id);
  assert(r.ok && ep.origin === 'trend' && ep.topic === 'Lighthouse Day: the oldest working lighthouses' && ins.__runs.some((x) => x.id === r.episode_id && /Why now/.test(x.o.note)), 'Make it → an episode (origin trend) is made up to the review, with why it is timely');
  T = ins.research.trends(ch.id);
  assert(T.items[0].status === 'made' && T.items[0].episode_id === r.episode_id, 'the idea is marked made');
  g.S.popular = [{ id: 'pop1', snippet: { title: 'Secret tunnels found under an old lighthouse', channelTitle: 'Mystery', tags: ['lighthouse', 'keepers'] }, statistics: { viewCount: '900000' } }, { id: 'pop2', snippet: { title: 'Best football goals', channelTitle: 'Sport' }, statistics: { viewCount: '5000000' } }];
  g.S.searchItems = [];
  store.saveChannel({ id: ch.id, insight: { trends: { source: 'api', region: 'gb' } } });
  r = await ins.research.scan(ch.id);
  T = ins.research.trends(ch.id);
  assert(r.ok && T.items.some((x) => x.from === 'youtube' && /tunnels/.test(x.topic) && /never a copy/.test(x.why)) && !T.items.some((x) => /football/.test(x.topic)) && g.S.lastChart.regionCode === 'GB' && g.S.lastChart.videoCategoryId === '27', 'YouTube\'s popular-now chart (region, category): only what fits the niche');
  r = ins.useTrend({ channel_id: ch.id, key: T.items.find((x) => /tunnels/.test(x.topic)).key, action: 'dismiss' });
  assert(r.ok && ins.research.trends(ch.id).items.find((x) => /tunnels/.test(x.topic)).status === 'dismissed', 'dismiss');

  console.log('\n== the connection: the new permission, the Analytics API switched off ==');
  client = connectedClient(g, path.join(TMP, 'old'), SCOPES_OLD);
  r = await ins.refresh(ch.id);
  assert(!r.ok && r.error === 'RECONNECT_SCOPE' && /Connect YouTube once more/.test(r.message) && ins.insight(ch.id).needs_reconnect, 'connected before 📈 Insight → "reconnect once and allow reading your numbers"');
  assert(yt.SCOPES.some((s) => /yt-analytics\.readonly$/.test(s)), 'the connect asks for yt-analytics.readonly');
  client = connectedClient(g, path.join(TMP, 'new'), SCOPES_ALL);
  g.S.analyticsOff = true;
  r = await ins.refresh(ch.id);
  assert(!r.ok && r.error === 'ANALYTICS_API_OFF' && /turn on "YouTube Analytics API"/.test(r.message), 'the Analytics API off in Google Cloud → says where to turn it on');
  g.S.analyticsOff = false;
  client = null;
  r = await ins.refresh(ch.id);
  assert(!r.ok && r.code === 'NO_UPLOADER', 'no uploader in the build → plain words');
  assert((await ins.dashboard({})).ok && !(await ins.dashboard({})).connected, 'the dashboard still answers offline (the saved numbers)');

  console.log('\n== logs ==');
  const all = JSON.stringify(logs);
  assert(logs.some((l) => l.k === 'yt-abtest') && logs.some((l) => l.k === 'yt-research') && logs.some((l) => l.k === 'yt-trends') && logs.some((l) => l.k === 'yt-insight'), 'each part logs its steps');
  assert(!/lighthouse|Lighthouse|keeper|Eddystone|at-1|rt-1/.test(all.replace(/"k":"[^"]*"/g, '')), 'no topic, title, fact or token in any log line');

  g.server.close();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
