'use strict';
// test/yt-phone.test.js — 📺 feature 19, the channel from the phone app, end to end on this PC:
//   * phone-push.js: RFC 8291's own worked example (byte for byte), the VAPID token (RFC 8292, verified with the
//     public key), only browsers' push services, sealed on disk (never readable), a push the phone can decrypt,
//     a gone phone (410) forgotten;
//   * the REAL yt-main.js handlers (test stand-in media: real tiny ffmpeg files) behind the REAL phone server
//     (phone-main.js + phone-server.js + yt-phone.js) over HTTP: the queue + plain dashboard, the dashboard from a
//     `yt:dashboard` handler when there is one, the video / thumbnail by signed links (ranges, a wrong / old / other
//     episode's signature refused), approve / remake / reschedule / drop (confirms, plain refusals), the key and
//     origin checks, an episode ready → 🔔 alert + a push (per channel on / off, hidden channels);
//   * phone-app.js + phone-yt.js in jsdom: the 📺 tab, dashboard tiles, the queue, the player, approve, reschedule,
//     an AI's "<img onerror>" title stays text, insight's dashboard drawn from any JSON;
//   * the 📺 tab's "💬 Comments & phone" view (yt-engage-ui.js) in jsdom: settings saved, a pinned draft, approve.
// Run: node test/yt-phone.test.js
process.env.AUTOINJECTOR_YT_SCHEDULER = '0';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const Module = require('module');
const fakes = require('./fixtures/yt-fakes');
fakes.install(Module, { withUpload: false });
const { installYouTube } = require('../yt-main');
const { createPhone } = require('../phone-main');
const push = require('../phone-push');
const ytPhoneLib = require('../yt-phone');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(40); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-phone-'));
const DIR = path.join(__dirname, '..');
const secrets = { available: () => true, seal: (v) => `S${Buffer.from(String(v)).toString('base64')}`, open: (v) => Buffer.from(String(v).slice(1), 'base64').toString() };

function req(port, method, p, { key, body, headers } = {}) {
  return new Promise((resolve) => {
    const h = Object.assign({}, headers || {});
    if (key) h.Authorization = `Bearer ${key}`;
    let data = null;
    if (body !== undefined) { data = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const buf = Buffer.concat(chunks); let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch (_) { /* binary */ } resolve({ status: res.statusCode, headers: res.headers, buf, json }); });
    });
    r.on('error', (e) => resolve({ status: 0, error: e.code }));
    if (data) r.write(data);
    r.end();
  });
}
/** What the phone's browser does with a push: decrypt it with its own key (RFC 8291, the receiving side). */
function decrypt(body, uaPrivate, auth) {
  const salt = body.subarray(0, 16); const idlen = body[20]; const asPublic = body.subarray(21, 21 + idlen); const ct = body.subarray(21 + idlen);
  const ec = crypto.createECDH('prime256v1'); ec.setPrivateKey(uaPrivate);
  const uaPublic = ec.getPublicKey(); const shared = ec.computeSecret(asPublic);
  const H = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
  const ikm = H(H(auth, shared), Buffer.concat([Buffer.from('WebPush: info\0', 'latin1'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = H(salt, ikm);
  const cek = H(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'latin1')).subarray(0, 16);
  const nonce = H(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'latin1')).subarray(0, 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return plain.subarray(0, plain.lastIndexOf(2)).toString('utf8');
}
function phoneSub(endpoint) {
  const ec = crypto.createECDH('prime256v1'); ec.generateKeys();
  const auth = crypto.randomBytes(16);
  return { priv: ec.getPrivateKey(), auth, json: { endpoint, keys: { p256dh: push.b64u(ec.getPublicKey()), auth: push.b64u(auth) } } };
}

(async () => {
  console.log('== phone-push.js ==');
  const u = push.unb64u;
  const rfc = push.encrypt(u('V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24'), u('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'), u('BTBZMqHH6r4Tts7J_aSIgg'), { asKeys: { privateKey: u('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw') }, salt: u('DGv6ra1nlYgDCS1FRnbzlw') });
  assert(push.b64u(rfc) === 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN', 'encryption matches RFC 8291 Appendix A byte for byte');
  assert(decrypt(rfc, u('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94'), u('BTBZMqHH6r4Tts7J_aSIgg')) === 'When I grow up, I want to be a watermelon', '…and the receiving side reads it back');
  const vk = push.newKeys();
  const hdr = push.vapidHeader('https://fcm.googleapis.com/fcm/send/abc', vk, Date.parse('2026-11-30T00:00:00Z'), 'mailto:a@example.com');
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(hdr);
  const claims = m && JSON.parse(Buffer.from(m[2], 'base64').toString());
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: push.b64u(vk.publicKey.subarray(1, 33)), y: push.b64u(vk.publicKey.subarray(33)) }, format: 'jwk' });
  assert(m && claims.aud === 'https://fcm.googleapis.com' && claims.exp === Date.parse('2026-11-30T12:00:00Z') / 1000 && claims.sub === 'mailto:a@example.com' && m[4] === push.b64u(vk.publicKey), 'VAPID: audience = the push service, 12 h, subject, the public key');
  assert(m && crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, u(m[3])), 'VAPID: the ES256 signature verifies with the public key');
  const okSub = phoneSub('https://fcm.googleapis.com/fcm/send/xyz');
  assert(!push.checkSubscription(okSub.json).error && push.checkSubscription(Object.assign({}, okSub.json, { endpoint: 'http://127.0.0.1:8080/x' })).error === 'NOT_A_PUSH_SERVICE' && push.checkSubscription(Object.assign({}, okSub.json, { endpoint: 'https://evil.example/push' })).error === 'NOT_A_PUSH_SERVICE', 'only the browsers\' push services (never the PC\'s own network or another site)');
  assert(push.checkSubscription({ endpoint: okSub.json.endpoint, keys: { p256dh: 'AAAA', auth: 'x' } }).error === 'BAD_KEYS' && !push.checkSubscription(phoneSub('https://web.push.apple.com/abc').json).error && !push.checkSubscription(phoneSub('https://updates.push.services.mozilla.com/wpush/v2/abc').json).error, 'odd keys refused; Apple and Mozilla accepted');
  const sent = [];
  let status = 201;
  const fakeFetch = async (url, o) => { sent.push({ url, o }); return { status }; };
  const pfile = path.join(TMP, 'push.json');
  let pp = push.createPhonePush({ file: pfile, secrets, fetch: fakeFetch });
  const key1 = pp.publicKey();
  let r = pp.subscribe(okSub.json, { agent: 'iPhone' });
  assert(r.ok && r.saved && r.count === 1, 'a phone subscribes (saved, sealed)');
  const disk = fs.readFileSync(pfile, 'utf8');
  assert(!disk.includes('fcm.googleapis.com') && !disk.includes(okSub.json.keys.auth) && JSON.parse(disk).sealed, 'on disk only sealed (no address, no key readable)');
  pp = push.createPhonePush({ file: pfile, secrets, fetch: fakeFetch });
  assert(pp.publicKey() === key1 && pp.count() === 1, 'after a restart: the same VAPID key and the phone');
  r = await pp.send({ title: '📺 Ready', body: 'Episode X', tag: 't', url: '/#yt' });
  const got = sent[0] || { o: { headers: {} } };
  assert(r.sent === 1 && got.url === okSub.json.endpoint && got.o.headers['Content-Encoding'] === 'aes128gcm' && /^vapid t=/.test(got.o.headers.Authorization) && got.o.headers.TTL, 'sent: aes128gcm, VAPID, TTL');
  assert(JSON.parse(decrypt(got.o.body, okSub.priv, okSub.auth)).title === '📺 Ready', 'the phone decrypts the notification');
  status = 410;
  r = await pp.send({ title: 'x' });
  assert(r.removed === 1 && pp.count() === 0, 'a phone that unsubscribed (410) is forgotten');
  status = 201;
  const nofile = path.join(TMP, 'push-none.json');
  const pm = push.createPhonePush({ file: nofile, secrets: { available: () => false }, fetch: fakeFetch });
  assert(pm.subscribe(okSub.json).saved === false && !fs.existsSync(nofile), 'no keychain → kept in memory only, nothing written');

  console.log('\n== the PC: real yt handlers behind the real phone server ==');
  const handlers = {};
  const listeners = [];
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  let n = 0;
  installYouTube({
    ipcMain, root: () => path.join(TMP, 'youtube'), logEvent: () => {},
    broadcast: (ch, p) => { for (const fn of listeners) fn(ch, p); },
    askPane: async (site, text) => { n++; await tick(5); if (/pin under its new video/.test(text)) return { ok: true, text: 'Which lighthouse should we visit next?' }; return { ok: true, text: fakes.answerYouTubePrompt(text, n).replace('Secrets of the lighthouse', '<img src=x onerror="window.__pwned=1">Secrets') }; },
    paneProblem: () => null, mediaDeps: () => ({ ffmpegPath: fakes.FF }), openPath: async () => '',
  });
  const inv = (ch, p) => handlers[ch]({}, p || {});
  const chA = (await inv('yt:channel-save', { channel: { name: 'Lighthouse Tales', niche: 'lighthouses' } })).channel;
  const chB = (await inv('yt:channel-save', { channel: { name: 'Hidden one', niche: 'x' } })).channel;
  for (const e of (await inv('yt:episodes')).episodes) await inv('yt:episode-step', { id: e.id, step: 'drop' });
  const mk = async (cid, topic) => (await inv('yt:episode-make', { channel_id: cid, topic, wait: true, publish_at: new Date(Date.now() + 2 * 86400000).toISOString() })).episode;
  const e1 = await mk(chA.id, 'The keeper who vanished');
  const e2 = await mk(chA.id, 'The light that never went out');
  const e3 = await mk(chB.id, 'Hidden channel episode');
  assert(e1 && e1.state === 'review' && e2 && e2.state === 'review' && e3 && e3.state === 'review', 'three episodes made (real handlers, stand-in media) and waiting for review');
  await inv('yt:engage-settings', { channel_id: chB.id, settings: { phone: { show: false } } });

  const pushes = [];
  const fakeFetch2 = async (url, o) => { pushes.push({ url, o }); return { status: 201 }; };
  const port = 20000 + Math.floor(Math.random() * 20000);
  const logs = [];
  const files = () => { const f = (x, type) => ({ type, body: () => fs.readFileSync(path.join(DIR, x)) }); return { '/': f('phone-app.html', 'text/html; charset=utf-8'), '/phone-app.js': f('phone-app.js', 'text/javascript'), '/phone-app.css': f('phone-app.css', 'text/css'), '/icon.svg': f('phone-icon.svg', 'image/svg+xml') }; };
  const phone = createPhone({
    settingsFile: path.join(TMP, 'phone.json'), host: '127.0.0.1', port, files: files(), log: (k, d) => logs.push(JSON.stringify([k, d])),
    participants: () => [], replies: () => [], sendTo: async () => ({ ok: true }), stopAll: async () => {}, akowe: async () => ({ status: 503 }), alfred: async () => null,
    interfaces: () => ({}), hostname: () => 'TEST-PC',
    ytCall: (ch, p) => { const fn = handlers[ch]; if (!fn) throw new Error('no such action'); return fn({ fromPhone: true }, p); }, ytHas: (ch) => !!handlers[ch],
    pushFile: path.join(TMP, 'phone-push.json'), secrets, fetch: fakeFetch2,
  });
  listeners.push((ch, p) => phone.pushEvent(ch, p));
  await phone.setEnabled(true);
  const key = phone.load().key;
  assert((await req(port, 'GET', '/api/yt')).status === 401, 'the YouTube screen needs the pairing key');
  r = await req(port, 'GET', '/api/yt', { key });
  const v = r.json || {};
  assert(v.ok && v.available && v.queue.length === 2 && v.queue.every((q) => q.channel === 'Lighthouse Tales'), 'the review queue (the channel hidden from the phone is left out)');
  assert(v.queue[0].thumb && /^\/ytmedia\/ep-[^/]+\/thumb\?e=\d+&s=[0-9a-f]{32}$/.test(v.queue[0].thumb) && /\/video\?/.test(v.queue[0].video), 'each with signed links to its thumbnail and video');
  // 📈 the merged build has insight's yt:dashboard: the phone shows it (adapted to tiles / short lists)
  const idsh = v.dashboard || {};
  assert(idsh.source === 'insight' && idsh.data && idsh.data.cards[0].label === 'Health' && idsh.data.connection && (idsh.data.channels || []).some((c) => /Lighthouse Tales/.test(c.name) && c.review === 2), 'insight\'s yt:dashboard is the phone\'s dashboard (health, channels waiting for review, not connected)');
  const insightDash = handlers['yt:dashboard'];
  delete handlers['yt:dashboard'];
  const dsh = ((await req(port, 'GET', '/api/yt', { key })).json || {}).dashboard || {};
  handlers['yt:dashboard'] = insightDash;
  assert(dsh.source === 'basic' && dsh.review === 3 && dsh.due.count === 3 && dsh.failed.count === 0 && dsh.connected === false && dsh.quota === null, 'no yt:dashboard → the plain dashboard: due this week, waiting, failed, quota (not connected)');
  assert(v.push && v.push.key && v.push.phones === 0, 'the push key for the phone to subscribe with');
  assert((await req(port, 'GET', '/phone-yt.js')).status === 200 && /javascript/.test((await req(port, 'GET', '/sw.js')).headers['content-type']), 'the phone\'s YouTube screen and its service worker are served');

  console.log('\n== the video and thumbnail by signed link ==');
  const vid = v.queue.find((q) => q.id === e1.id);
  r = await req(port, 'GET', vid.video);
  const mp4 = fs.readFileSync((await inv('yt:episodes', { id: e1.id })).episode.files.video);
  assert(r.status === 200 && r.headers['content-type'] === 'video/mp4' && r.buf.equals(mp4) && r.headers['accept-ranges'] === 'bytes', 'the video streams without the key header (the link is signed)');
  const end = Math.min(99, mp4.length - 2); // a real MP4 → 0-99; the tiny no-ffmpeg stand-in (CI) → a shorter range, still partial
  r = await req(port, 'GET', vid.video, { headers: { Range: `bytes=0-${end}` } });
  assert(r.status === 206 && r.buf.length === end + 1 && r.buf.equals(mp4.subarray(0, end + 1)) && r.headers['content-range'] === `bytes 0-${end}/${mp4.length}`, 'ranges (phones seek with them)');
  r = await req(port, 'GET', vid.thumb);
  assert(r.status === 200 && /^image\//.test(r.headers['content-type']), 'the thumbnail');
  assert((await req(port, 'GET', vid.video.replace(/s=[0-9a-f]+/, 's=' + '0'.repeat(32)))).status === 403, 'a wrong signature → refused');
  assert((await req(port, 'GET', vid.video.replace(e1.id, e2.id))).status === 403, 'another episode with this signature → refused');
  const old = Date.now() - 1000;
  assert((await req(port, 'GET', `/ytmedia/${e1.id}/video?e=${old}&s=${ytPhoneLib.sign(key, e1.id, 'video', old)}`)).status === 403, 'an expired link → refused');
  assert((await req(port, 'GET', `/ytmedia/${e1.id}/../../main.js?e=1&s=1`)).status !== 200, 'no path tricks');

  console.log('\n== one episode, approve / remake / reschedule / drop ==');
  r = await req(port, 'GET', `/api/yt/episode/${e1.id}`, { key });
  const de = (r.json && r.json.episode) || {};
  assert(r.json.ok && de.canAct && de.facts.length === 1 && de.description && Array.isArray(de.tags) && de.synthetic === true && r.json.parts.includes('thumbnail'), 'the episode: description, tags, the flagged fact, the parts to remake');
  r = await req(port, 'POST', '/api/yt/action', { key, body: { id: e1.id, action: 'approve' } });
  assert(r.json.error === 'CONFIRM_NEEDED', 'approve needs the phone\'s confirm');
  r = await req(port, 'POST', '/api/yt/action', { key, body: { id: e1.id, action: 'approve', confirm: true }, headers: { Origin: 'https://evil.example' } });
  assert(r.status === 403, 'a foreign web page cannot act');
  r = await req(port, 'POST', '/api/yt/action', { key, body: { id: e1.id, action: 'remake', part: 'dance' } });
  assert(r.json.error === 'BAD_PART', 'remake: an unknown part is refused');
  r = await req(port, 'POST', '/api/yt/action', { key, body: { id: e2.id, action: 'reschedule', publish_at: new Date(Date.now() - 60000).toISOString() } });
  assert(r.json.error === 'BAD_TIME', 'reschedule into the past → refused');
  const when = new Date(Date.now() + 5 * 86400000); when.setSeconds(0, 0);
  r = await req(port, 'POST', '/api/yt/action', { key, body: { id: e2.id, action: 'reschedule', publish_at: when.toISOString() } });
  assert(r.json.ok && (await inv('yt:episodes', { id: e2.id })).episode.publish_at === when.toISOString(), '🕒 reschedule: the new publish time is saved');
  r = await req(port, 'POST', '/api/yt/action', { key, body: { id: e2.id, action: 'drop' } });
  assert(r.json.error === 'CONFIRM_NEEDED', 'drop needs the confirm');
  r = await req(port, 'POST', '/api/yt/action', { key, body: { id: e2.id, action: 'drop', confirm: true } });
  assert(r.json.ok && (await inv('yt:episodes', { id: e2.id })).episode.state === 'dropped', '✖ drop');
  r = await req(port, 'POST', '/api/yt/action', { key, body: { id: e2.id, action: 'approve', confirm: true } });
  assert(r.json.error === 'NOT_NOW', 'an episode no longer waiting → "it moved on"');
  r = await req(port, 'POST', '/api/yt/action', { key, body: { id: e1.id, action: 'approve', confirm: true } });
  const a1 = await until(async () => { const e = (await inv('yt:episodes', { id: e1.id })).episode; return e.exported ? e : null; });
  assert(r.json.ok && a1 && a1.state === 'approved' && a1.approved_by === 'you', '✔ approve from the phone: the same as the tab (here: saved for a manual upload)');
  r = await req(port, 'POST', '/api/yt/action', { key, body: { id: 'ep-nothere-1', action: 'approve', confirm: true } });
  assert(r.json.error === 'NO_EPISODE', 'an unknown episode → plain words');

  console.log('\n== insight\'s dashboard, when the PC has it ==');
  handlers['yt:dashboard'] = async () => ({ ok: true, cards: [{ label: 'Views (28 days)', value: 1234 }], lessons: [{ text: 'Hooks with a question keep 12% more viewers', delta: 0.12 }] });
  r = await req(port, 'GET', '/api/yt', { key });
  assert(r.json.dashboard.source === 'insight' && r.json.dashboard.data.cards[0].value === 1234, 'a yt:dashboard handler → its JSON is the dashboard');
  // 📈 insight's real answer (version 1, YOUTUBE.md) → tiles + short lists for the phone
  handlers['yt:dashboard'] = async () => ({ ok: true, at: '2026-11-30T10:00:00Z', version: 1, connected: true, needs_reconnect: true, health: 'watch', note: '1 to look at',
    account: { title: 'Deep', subscribers: 1200, views: 50000, videos: 30, last: { days: 28, views: 4321, watch_minutes: 900, avg_view_pct: 41.26, subs_gained: 25 } },
    quota: { used: 100, limit: 10000, left: 9900, uploads_left: 5 }, alerts: [{ channel_id: 'c1', channel: 'Deep', level: 'watch', code: 'REVIEW', text: '2 waiting for review' }],
    channels: [{ id: 'c1', name: 'Deep', health: 'watch', review: 2, failed: 0, top_videos: [{ title: 'Octopus', views: 900 }], lessons: [{ key: 'len', text: 'Shorter videos are watched longer' }] }] });
  r = await req(port, 'GET', '/api/yt', { key });
  const dv = r.json.dashboard.data;
  assert(r.json.dashboard.source === 'insight' && dv.cards[0].label === 'Health' && dv.cards[0].tone === 'warn' && dv.cards.some((c) => c.label === 'Subscribers' && c.value === 1200) && dv.cards.some((c) => /Views \(28/.test(c.label) && c.value === 4321)
    && dv.alerts[0].text.includes('2 waiting for review') && dv.channels[0].review === 2 && dv.top_videos[0].title === 'Octopus' && dv.lessons[0].text && dv.reconnect && !('version' in dv), 'insight\'s yt:dashboard (version 1) → health / subscribers / views tiles, alerts, channels, top videos, lessons for the phone');
  handlers['yt:dashboard'] = insightDash;

  console.log('\n== ready → 🔔 + a push ==');
  const sub = phoneSub('https://fcm.googleapis.com/fcm/send/phone1');
  r = await req(port, 'POST', '/api/push/subscribe', { key, body: { subscription: sub.json } });
  assert(r.json.ok && r.json.count === 1, 'the phone subscribes for notifications');
  r = await req(port, 'POST', '/api/push/subscribe', { key, body: { subscription: Object.assign({}, sub.json, { endpoint: 'https://127.0.0.1/x' }) } });
  assert(r.json.error === 'NOT_A_PUSH_SERVICE', 'an address that is not a push service is refused');
  const e4 = await mk(chA.id, 'The fog bell');
  await until(() => pushes.length);
  const pushed = pushes[0] ? JSON.parse(decrypt(pushes[0].o.body, sub.priv, sub.auth)) : {};
  assert(e4 && pushed.title === '📺 Ready for you to check' && /Lighthouse Tales/.test(pushed.body) && pushed.url === '/#yt', `an episode ready → a push the phone can read (${pushed.body})`);
  r = await req(port, 'GET', '/api/state', { key });
  assert(r.json.alerts.some((a) => a.kind === 'youtube' && /Ready for you to check/.test(a.title)), '…and a 🔔 alert in the app');
  await inv('yt:engage-settings', { channel_id: chA.id, settings: { phone: { notify_ready: false } } });
  const before = pushes.length;
  await mk(chA.id, 'The keeper\'s cat');
  await tick(300);
  assert(pushes.length === before, 'the channel\'s "tell my phone" off → no push');
  await inv('yt:engage-settings', { channel_id: chA.id, settings: { phone: { notify_ready: true } } });
  assert(!logs.join('\n').match(/keeper|lighthouse|fog bell|fcm\.googleapis/i), 'the phone logs carry no title and no push address');

  console.log('\n== the phone\'s 📺 screen (jsdom) ==');
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.join(DIR, 'phone-app.html'), 'utf8').replace(/<script[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { url: `http://127.0.0.1:${port}/#k=${encodeURIComponent(key)}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.__PHONE_APP_NO_AUTOSTART = true;
  w.scrollTo = () => {};
  w.confirm = () => true;
  w.eval(fs.readFileSync(path.join(DIR, 'phone-yt.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(DIR, 'phone-app.js'), 'utf8'));
  const fetchFn = async (p, o) => { const r2 = await req(port, o.method, p, { key: (o.headers.Authorization || '').replace('Bearer ', ''), body: o.body ? JSON.parse(o.body) : undefined }); return { status: r2.status, json: async () => r2.json }; };
  const app = w.PhoneApp.start(w.document, { fetch: fetchFn, poll: false, location: w.location, history: w.history });
  const $ = (id) => w.document.getElementById(id);
  await tick(100);
  w.document.querySelector('#tabs button[data-tab="yt"]').click();
  await until(() => $('yt-dash').querySelector('[data-testid="yt-dashboard"]'));
  assert(!$('s-yt').hidden && $('s-home').hidden && app.yt, 'the 📺 tab');
  const tiles = [...$('yt-dash').querySelectorAll('.yt-tile')].map((t) => t.textContent);
  // (📈 insight's yt:dashboard in the merged build: health + the same waiting / failed / due tiles)
  assert(tiles.length >= 4 && tiles.some((t) => /Health/.test(t)) && tiles.some((t) => /waiting for you/.test(t)) && tiles.some((t) => /failed/.test(t)) && tiles.some((t) => /due this week/.test(t)), `the dashboard tiles (${tiles.join(' | ')})`);
  assert(/Notifications/.test($('yt-push').textContent) && /secure link/.test($('yt-push').textContent), 'on the plain Wi-Fi link: it says notifications need the 🔒 secure link');
  const items = $('yt-queue').querySelectorAll('.yt-ep');
  assert(items.length === 2 && $('yt-badge').textContent === '2', 'the queue (2 waiting) and the tab\'s badge');
  assert(!w.__pwned && !$('s-yt').querySelector('img[src="x"]'), 'an AI\'s "<img onerror>" title stays text');
  items[0].click();
  await until(() => $('yt-detail'));
  const video = $('yt-video');
  assert(video && /^\/ytmedia\/.+\/video\?e=/.test(video.getAttribute('src')) && video.hasAttribute('playsinline') && video.hasAttribute('controls'), 'the episode opens with its video player (signed link, inline)');
  assert($('yt-approve') && $('yt-drop') && $('yt-remake') && $('yt-reschedule') && /check/.test($('yt-detail').textContent), 'approve · drop · remake · reschedule, and the fact to check');
  const openId = $('yt-detail').dataset.id;
  $('yt-when').value = '2027-01-05T09:30';
  $('yt-reschedule').click();
  await until(() => /publish time is changed/.test($('toast').textContent));
  assert(new Date((await inv('yt:episodes', { id: openId })).episode.publish_at).getTime() === new Date('2027-01-05T09:30').getTime(), '🕒 reschedule from the phone');
  await until(() => !$('yt-detail'));
  await until(() => $('yt-queue').querySelectorAll('.yt-ep').length);
  $('yt-queue').querySelector(`.yt-ep[data-id="${openId}"]`).click();
  await until(() => $('yt-approve'));
  $('yt-approve').click();
  await until(() => /Approved/.test($('toast').textContent));
  assert((await until(async () => { const e = (await inv('yt:episodes', { id: openId })).episode; return e.state === 'approved' ? e : null; })), '✔ approve from the phone screen');
  // insight's JSON, drawn without knowing its shape
  const yt2 = w.PhoneYt.create({ doc: w.document, api: async () => ({ ok: true, available: true, queue: [], dashboard: { source: 'insight', data: { ok: true, cards: [{ label: 'Views', value: 99, note: '28 days' }], retention: { avg_percent: 41.5 }, lessons: [{ lesson: '<b>Short hooks</b>', views: 10 }] } } }), el: (d, t, a, k) => { const e = d.createElement(t); for (const [x, y] of Object.entries(a || {})) { if (y == null || y === false) continue; if (x === 'text') e.textContent = String(y); else if (x === 'class') e.className = y; else if (x.startsWith('on')) e.addEventListener(x.slice(2), y); else e.setAttribute(x, y === true ? '' : String(y)); } for (const c of [].concat(k || [])) if (c) e.appendChild(c); return e; }, fill: (b, nodes) => { b.textContent = ''; for (const x of [].concat(nodes)) if (x) b.appendChild(x); }, toast: () => {}, confirmBox: async () => true });
  await yt2.load();
  const txt = $('yt-dash').textContent;
  assert($('yt-dash').querySelector('[data-source="insight"]') && /99/.test(txt) && /Views/.test(txt) && /41\.5/.test(txt) && /<b>Short hooks<\/b>/.test(txt) && !$('yt-dash').querySelector('b b'), 'insight\'s dashboard: tiles, numbers inside objects, lists — its words as text');
  app.stop();

  console.log('\n== the 📺 tab: 💬 Comments & phone (yt-engage-ui.js) ==');
  const chtml = fs.readFileSync(path.join(DIR, 'controls.html'), 'utf8');
  const cdom = new JSDOM(chtml, { runScripts: 'outside-only', url: 'http://localhost/controls.html' });
  const cw = cdom.window;
  const ytApi = { channels: () => inv('yt:channels'), comments: (q) => inv('yt:comments', q), commentDraft: (q) => inv('yt:comment-draft', q), commentPost: (q) => inv('yt:comment-post', q), commentUpdate: (q) => inv('yt:comment-update', q), engageSettings: (q) => inv('yt:engage-settings', q), onEvent: () => {}, onEpisode: () => {} };
  cw.api = new Proxy({ yt: ytApi }, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'string' && /^on[A-Z]/.test(k)) return () => {}; return async () => ({}); } });
  cw.confirm = () => true;
  cw.eval(fs.readFileSync(path.join(DIR, 'yt-engage-ui.js'), 'utf8'));
  const c$ = (id) => cw.document.getElementById(id);
  assert(c$('yt-sub-engage') && c$('yt-view-engage') && c$('yt-view-engage').hidden, 'its sub-tab is added beside ⚙ Settings');
  c$('yt-sub-engage').click();
  await until(() => c$('yt-en-settings'));
  assert(!c$('yt-view-engage').hidden && c$('yt-view-settings').hidden && c$('yt-en-pinned').checked && c$('yt-en-phone-ready').checked, 'shown; the settings with their defaults');
  assert(/cannot pin|has no way to pin/.test(c$('yt-view-engage').textContent) && /force-ssl/.test(c$('yt-view-engage').textContent), 'it says YouTube has no pin API and about the extra permission');
  c$('yt-en-max').value = '7';
  c$('btn-yt-en-save').click();
  await until(async () => (await inv('yt:engage-settings', { channel_id: chA.id })).settings.comments.max_replies_per_day === 7);
  assert((await inv('yt:engage-settings', { channel_id: chA.id })).settings.comments.max_replies_per_day === 7, '💾 per-channel settings saved');
  await until(() => c$('yt-view-engage').querySelector('[data-testid="yt-en-episode"] [data-act="draft"]'));
  const card = [...c$('yt-view-engage').querySelectorAll('[data-testid="yt-en-episode"]')].find((x) => x.querySelector('[data-act="draft"]'));
  const cid = card.dataset.id;
  card.querySelector('[data-act="draft"]').click();
  await until(async () => (await inv('yt:comments', { id: cid })).episode.pinned);
  assert((await inv('yt:comments', { id: cid })).episode.pinned.text === 'Which lighthouse should we visit next?', '✍ Draft: the AI writes the pinned comment');
  const card2 = await until(() => { const x = c$('yt-view-engage').querySelector(`[data-id="${cid}"] [data-act="approve"]`); return x && !x.disabled ? x : null; });
  card2.click();
  const ap = await until(async () => { const p2 = (await inv('yt:comments', { id: cid })).episode.pinned; return p2 && p2.status === 'approved' ? p2 : null; });
  assert(ap && ap.approved_by === 'you', '✔ Approve: it waits for the video to be public (nothing posted)');

  await phone.stopServer();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
