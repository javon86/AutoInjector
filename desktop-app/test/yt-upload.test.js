// test/yt-upload.test.js — 📺 YouTube upload (yt-upload.js) against a FAKE local Google (never the real one):
// OAuth installed-app flow (loopback + PKCE, state check, denial), sealed tokens, refresh + invalid_grant, resumable
// upload in chunks with a dropped connection and a resume after a "restart", private + publishAt, synthetic-media /
// made-for-kids / category / tags, thumbnails.set, playlist (by name, created), quota (units, Pacific-midnight reset,
// refused before sending), plain-words errors (quotaExceeded, uploadLimitExceeded, unverified → locked private),
// disconnect (revoke), exportOnly.                                     Run: node test/yt-upload.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const yt = require('../yt-upload');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'yt-upload-'));
const CLIENT_ID = '1234567890-abcdefgh.apps.googleusercontent.com';
const CLIENT_SECRET = 'GOCSPX-very-secret-value';

// ------------------------------------------------------------------ the fake Google
function fakeGoogle() {
  const S = {
    mode: { deny: false, refresh: 'ok', insert: 'ok', thumb: 'ok', unverified: false, dropAt: null, dropForever: false, expireAccess: false },
    challenges: new Map(), codes: new Map(), access: new Set(), refresh: new Set(), revoked: [], sessions: new Map(),
    inserted: [], thumbs: [], playlists: [{ id: 'PLexisting0000001', snippet: { title: 'Old stuff' } }], playlistItems: [], hits: {}, nextVideo: 1,
  };
  const hit = (k) => { S.hits[k] = (S.hits[k] || 0) + 1; };
  const json = (res, status, obj, headers) => { res.writeHead(status, Object.assign({ 'Content-Type': 'application/json' }, headers || {})); res.end(JSON.stringify(obj)); };
  const apiErr = (res, status, reason) => json(res, status, { error: { code: status, message: reason, errors: [{ reason, domain: 'youtube' }] } });
  const authed = (req) => { const m = /^Bearer (.+)$/.exec(req.headers.authorization || ''); return m && S.access.has(m[1]); };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const chunks = [];
    let aborted = false;
    // a dropped connection: cut the socket once part of the chunk has arrived
    if (req.method === 'PUT' && u.pathname.startsWith('/session/') && S.mode.dropAt != null) {
      const sess = S.sessions.get(u.pathname.split('/')[2]);
      const range = /bytes (\d+)-(\d+)\/(\d+)/.exec(req.headers['content-range'] || '');
      if (sess && range && Number(range[1]) >= S.mode.dropAt) {
        req.once('data', (d) => { sess.partial = (sess.partial || 0) + d.length; aborted = true; hit('drop'); if (!S.mode.dropForever) S.mode.dropAt = null; req.socket.destroy(); });
      }
    }
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      if (aborted) return;
      const body = Buffer.concat(chunks);
      const form = () => Object.fromEntries(new URLSearchParams(body.toString()));
      hit(`${req.method} ${u.pathname}`);
      // ---- OAuth
      if (req.method === 'GET' && u.pathname === '/auth') {
        const p = Object.fromEntries(u.searchParams);
        S.lastAuth = p;
        const redirect = new URL(p.redirect_uri);
        if (S.mode.deny) redirect.search = new URLSearchParams({ error: 'access_denied', state: p.state }).toString();
        else { const code = `code-${crypto.randomBytes(6).toString('hex')}`; S.codes.set(code, { challenge: p.code_challenge, redirect: p.redirect_uri, client: p.client_id }); redirect.search = new URLSearchParams({ code, state: S.mode.badState ? 'forged' : p.state, scope: p.scope }).toString(); }
        res.writeHead(302, { Location: redirect.toString() }); res.end(); return;
      }
      if (req.method === 'POST' && u.pathname === '/token') {
        const f = form();
        if (f.client_id !== CLIENT_ID || f.client_secret !== CLIENT_SECRET) return json(res, 401, { error: 'invalid_client' });
        if (f.grant_type === 'authorization_code') {
          const c = S.codes.get(f.code);
          const ok = c && c.redirect === f.redirect_uri && crypto.createHash('sha256').update(f.code_verifier || '').digest('base64url') === c.challenge;
          S.lastPkceOk = !!ok;
          if (!ok) return json(res, 400, { error: 'invalid_grant' });
          S.codes.delete(f.code);
          const at = `at-${crypto.randomBytes(6).toString('hex')}`; const rt = `rt-${crypto.randomBytes(6).toString('hex')}`;
          S.access.add(at); S.refresh.add(rt);
          return json(res, 200, { access_token: at, refresh_token: rt, expires_in: 3599, scope: S.lastAuth.scope, token_type: 'Bearer' });
        }
        if (f.grant_type === 'refresh_token') {
          if (S.mode.refresh === 'invalid_grant' || !S.refresh.has(f.refresh_token)) return json(res, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
          const at = `at-${crypto.randomBytes(6).toString('hex')}`; S.access.add(at);
          return json(res, 200, { access_token: at, expires_in: 3599 });
        }
        return json(res, 400, { error: 'unsupported_grant_type' });
      }
      if (req.method === 'POST' && u.pathname === '/revoke') { S.revoked.push(form().token); S.refresh.delete(form().token); return json(res, 200, {}); }
      // ---- the API
      if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/upload/')) {
        if (!authed(req)) return json(res, 401, { error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError' }] } });
      }
      if (req.method === 'GET' && u.pathname === '/api/channels') return json(res, 200, { items: [{ id: 'UCfake', snippet: { title: 'Faceless Facts' } }] });
      if (req.method === 'POST' && u.pathname === '/upload/videos') {
        if (u.searchParams.get('uploadType') !== 'resumable') return apiErr(res, 400, 'badRequest');
        if (S.mode.insert === 'quota') return apiErr(res, 403, 'quotaExceeded');
        if (S.mode.insert === 'uploadLimit') return apiErr(res, 400, 'uploadLimitExceeded');
        const meta = JSON.parse(body.toString());
        const id = crypto.randomBytes(5).toString('hex');
        S.sessions.set(id, { meta, total: Number(req.headers['x-upload-content-length']), type: req.headers['x-upload-content-type'], data: [], received: 0 });
        S.inserted.push(meta);
        res.writeHead(200, { Location: `${base}/session/${id}` }); res.end(); return;
      }
      if (req.method === 'PUT' && u.pathname.startsWith('/session/')) {
        const sess = S.sessions.get(u.pathname.split('/')[2]);
        if (!sess) return json(res, 404, { error: { code: 404, errors: [{ reason: 'notFound' }] } });
        const cr = req.headers['content-range'] || '';
        const finish = () => {
          const id = `vid${S.nextVideo++}`;
          sess.videoId = id;
          const st = Object.assign({}, sess.meta.status);
          if (S.mode.unverified) { st.privacyStatus = 'private'; delete st.publishAt; }
          return json(res, 200, { kind: 'youtube#video', id, snippet: sess.meta.snippet, status: st });
        };
        if (/^bytes \*\/\d+$/.test(cr)) { hit('probe'); if (sess.received >= sess.total) return finish(); res.writeHead(308, sess.received ? { Range: `bytes=0-${sess.received - 1}` } : {}); res.end(); return; }
        const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(cr);
        if (!m || Number(m[1]) !== sess.received) return json(res, 400, { error: { code: 400, errors: [{ reason: 'badContentRange' }] } });
        sess.data.push(body); sess.received += body.length;
        if (sess.received >= sess.total) return finish();
        res.writeHead(308, { Range: `bytes=0-${sess.received - 1}` }); res.end(); return;
      }
      if (req.method === 'POST' && u.pathname === '/upload/thumbnails/set') {
        if (S.mode.thumb === 'forbidden') return apiErr(res, 403, 'forbidden');
        S.thumbs.push({ videoId: u.searchParams.get('videoId'), bytes: body.length, type: req.headers['content-type'] });
        return json(res, 200, { items: [{ default: { url: 'x' } }] });
      }
      if (req.method === 'GET' && u.pathname === '/api/playlists') return json(res, 200, { items: S.playlists });
      if (req.method === 'POST' && u.pathname === '/api/playlists') { const p = JSON.parse(body.toString()); const id = `PLnew${S.playlists.length}xxxxxxxxxx`; S.playlists.push({ id, snippet: p.snippet, status: p.status }); return json(res, 200, { id, snippet: p.snippet }); }
      if (req.method === 'POST' && u.pathname === '/api/playlistItems') { const p = JSON.parse(body.toString()); S.playlistItems.push(p.snippet); return json(res, 200, { id: 'pli1', snippet: p.snippet }); }
      json(res, 404, { error: { code: 404, errors: [{ reason: 'notFound' }] } });
    });
  });
  let base;
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve({ S, base, endpoints: { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke`, api: `${base}/api`, upload: `${base}/upload` }, close: () => new Promise((r) => { server.closeAllConnections && server.closeAllConnections(); server.close(() => r()); }) });
  }));
}

// a stand-in keychain: sealed values are NOT the plaintext
const fakeSecrets = {
  available: () => true,
  seal: (v) => `sealed:${Buffer.from(String(v)).reverse().toString('base64')}`,
  open: (v) => (String(v).startsWith('sealed:') ? Buffer.from(String(v).slice(7), 'base64').reverse().toString() : ''),
};
// the "browser": follows Google's redirect back to the app's loopback address
const browser = (opened) => async (url) => { opened.push(url); const r = await fetch(url, { redirect: 'follow' }); await r.text(); };

async function main() {
  const g = await fakeGoogle();
  const logs = [];
  const log = (tag, obj) => logs.push(JSON.stringify([tag, obj]));
  const stateFile = path.join(TMP, 'youtube', 'connection.json');
  let clock = Date.parse('2026-11-30T18:00:00Z'); // 10:00 Pacific
  const opened = [];
  const mk = (extra) => yt.createYouTubeClient(Object.assign({ secrets: fakeSecrets, log, openExternal: browser(opened), stateFile, endpoints: g.endpoints, now: () => clock, sleep: async () => {}, chunkSize: 256 * 1024 }, extra || {}));
  let c = mk();

  console.log('\n== not set up: plain words, export only ==');
  let r = c.status();
  assert(r.ok && !r.configured && !r.connected && /Desktop app/.test(r.message), 'status says how to set up (own OAuth client, Desktop app)');
  r = await c.connect();
  assert(!r.ok && r.code === 'NOT_SET_UP' && r.exportOnly, 'connect without a client → NOT_SET_UP, export only');
  r = await c.upload({ id: 'e0', files: { video: __filename }, meta: { title: 'x' } });
  assert(!r.ok && r.code === 'NOT_SET_UP', 'upload without a client → NOT_SET_UP');
  assert(!c.setClient({ clientId: 'nope', clientSecret: 'x' }).ok, 'a wrong-looking client ID is refused');

  console.log('\n== connect: loopback + PKCE, the browser opens, tokens sealed ==');
  r = c.setClient({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  assert(r.ok && r.saved, 'the client is saved (secret sealed)');
  g.S.mode.deny = true;
  r = await c.connect({ timeoutMs: 5000 });
  assert(!r.ok && r.code === 'DENIED' && /said no/.test(r.message), 'saying no on Google\'s page → DENIED in plain words');
  g.S.mode.deny = false; g.S.mode.badState = true;
  r = await c.connect({ timeoutMs: 5000 });
  assert(!r.ok && r.code === 'BAD_STATE', 'an answer with the wrong state is ignored');
  g.S.mode.badState = false;
  r = await c.connect({ timeoutMs: 5000 });
  assert(r.ok && r.channel && r.channel.title === 'Faceless Facts', `connected to the channel (${r.message})`);
  const a = g.S.lastAuth;
  assert(a.code_challenge_method === 'S256' && a.code_challenge && /^http:\/\/127\.0\.0\.1:\d+$/.test(a.redirect_uri) && a.access_type === 'offline' && /youtube\.upload/.test(a.scope) && a.state, 'auth request: PKCE S256, loopback redirect, offline access, youtube scopes, state');
  assert(g.S.lastPkceOk === true, 'the token exchange proved the PKCE verifier');
  assert(opened.length === 3 && opened.every((u) => u.startsWith(g.endpoints.auth)), 'openExternal opened Google\'s page (only that)');
  const disk = fs.readFileSync(stateFile, 'utf8');
  assert(!disk.includes(CLIENT_SECRET) && ![...g.S.access, ...g.S.refresh].some((t) => disk.includes(t)), 'the state file holds no readable secret or token');
  assert(!logs.some((l) => l.includes(CLIENT_SECRET) || [...g.S.access, ...g.S.refresh].some((t) => l.includes(t)) || l.includes('session/')), 'logs carry no secret, token or upload address');
  r = c.status();
  assert(r.connected && r.canSave && r.quota.used === 1 && r.quota.limit === 10000, `status: connected, quota counted (channels.list = 1 unit): ${r.message}`);

  console.log('\n== a restart keeps the connection (sealed); without a keychain nothing is saved ==');
  c = mk();
  assert(c.status().connected && c.status().channel.title === 'Faceless Facts', 'a new client from the same file is still connected');
  const noKey = yt.createYouTubeClient({ secrets: { available: () => false, seal: () => null, open: () => '' }, stateFile: path.join(TMP, 'nokey.json'), endpoints: g.endpoints, openExternal: browser([]), now: () => clock });
  r = noKey.setClient({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  assert(r.ok && !r.saved && !fs.readFileSync(path.join(TMP, 'nokey.json'), 'utf8').includes(CLIENT_SECRET), 'no keychain: the secret is kept in memory only, never written');

  // the episode
  const video = path.join(TMP, 'ep1.mp4');
  const bytes = crypto.randomBytes(256 * 1024 * 3 + 12345); // 4 chunks
  fs.writeFileSync(video, bytes);
  const thumb = path.join(TMP, 'ep1.jpg');
  fs.writeFileSync(thumb, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(5000)]));
  const publishAt = new Date(clock + 2 * 24 * 3600 * 1000).toISOString();
  const ep = { id: 'ep1', channel_id: 'ch1', state: 'approved', files: { video, thumbnail: thumb }, publish_at: publishAt,
    meta: { title: 'Why <octopuses> have three hearts', description: 'Chapters:\n0:00 Intro', tags: ['octopus', 'ocean facts', 'octopus', 'x'.repeat(600)], category: 'Education', madeForKids: false, syntheticMedia: true, playlist: 'Ocean Facts' } };

  console.log('\n== upload: resumable, scheduled, a dropped connection, thumbnail, playlist ==');
  g.S.mode.dropAt = 256 * 1024; // cut the 2nd chunk once
  const progress = [];
  r = await c.upload(ep, { extras: true, onProgress: (p) => progress.push(p.percent) });
  assert(r.ok && r.video_id === 'vid1' && r.url === 'https://youtu.be/vid1' && r.scheduled && r.publish_at === publishAt, `uploaded and scheduled (${r.message})`);
  const sess = [...g.S.sessions.values()][0];
  assert(Buffer.concat(sess.data).equals(bytes), 'YouTube got exactly the file, byte for byte, after the dropped connection');
  assert(g.S.hits.drop === 1 && g.S.hits.probe >= 1, 'the dropped chunk was noticed, YouTube was asked how much it had, and the upload carried on');
  assert(progress[0] === 0 && progress[progress.length - 1] === 100 && progress.every((p, i) => !i || p >= progress[i - 1]), `progress went 0 → 100 (${progress.join(',')})`);
  const m = g.S.inserted[0];
  assert(m.status.privacyStatus === 'private' && m.status.publishAt === publishAt, 'private + publishAt for the scheduled publish');
  assert(m.status.containsSyntheticMedia === true && m.status.selfDeclaredMadeForKids === false, 'altered/synthetic content disclosed; made-for-kids as set');
  assert(m.snippet.categoryId === '27' && m.snippet.title === 'Why octopuses have three hearts' && m.snippet.tags.join('|') === 'octopus|ocean facts', 'category Education = 27, no < > in the title, tags de-duplicated and within 500 characters');
  assert(sess.type === 'video/mp4', 'the upload says it is an MP4');
  assert(g.S.thumbs.length === 1 && g.S.thumbs[0].videoId === 'vid1' && g.S.thumbs[0].type === 'image/jpeg', 'thumbnails.set got the JPEG for the video');
  assert(g.S.playlists.some((p) => p.snippet.title === 'Ocean Facts') && g.S.playlistItems[0].playlistId.startsWith('PLnew') && g.S.playlistItems[0].resourceId.videoId === 'vid1', 'a missing playlist is made and the video added to it');
  let q = c.quota();
  assert(q.used === 1 + 1600 + 50 + 1 + 50 + 50 && q.calls['videos.insert'] === 1 && q.calls['thumbnails.set'] === 1, `quota counted per call (${q.used} units: ${JSON.stringify(q.calls)})`);
  assert(q.day === '2026-11-30' && q.resetsAt === '2026-12-01T08:00:00.000Z', `the quota day is Pacific time and resets at Pacific midnight (${q.resetsAt})`);
  r = await c.upload(ep);
  assert(r.ok && r.already && g.S.inserted.length === 1, 'the same episode is never uploaded twice');

  console.log('\n== resume after a restart (the connection stayed down) ==');
  const ep2 = Object.assign({}, ep, { id: 'ep2', publish_at: null, meta: Object.assign({}, ep.meta, { playlist: 'PLexisting0000001', title: 'Episode two' }), files: { video } });
  g.S.mode.dropAt = 256 * 1024 * 2; g.S.mode.dropForever = true;
  r = await mk({ maxRetries: 2 }).upload(ep2);
  assert(!r.ok && r.code === 'NETWORK' && r.resumable && /carry on from/.test(r.message), `a long outage stops the upload in plain words (${r.message})`);
  const sessionsBefore = g.S.sessions.size;
  g.S.mode.dropAt = null; g.S.mode.dropForever = false;
  c = mk(); // "the app was restarted"
  r = await c.upload(ep2);
  const s2 = [...g.S.sessions.values()][1];
  assert(r.ok && g.S.sessions.size === sessionsBefore && Buffer.concat(s2.data).equals(bytes), 'after the restart it carried on in the SAME upload session and YouTube got the whole file');
  assert(g.S.inserted[1].status.privacyStatus === 'public' && !g.S.inserted[1].status.publishAt && !r.scheduled && r.privacy === 'public', 'no publish time (approved now) → public');
  assert(g.S.thumbs.length === 1 && g.S.playlistItems.length === 1, 'without extras the thumbnail / playlist are left to the caller (yt-pipeline)');
  r = await c.addToPlaylist(r.video_id, 'PLexisting0000001');
  assert(g.S.playlistItems[1].playlistId === 'PLexisting0000001', 'a playlist ID is used as it is');

  console.log('\n== unverified Google Cloud app → locked private ==');
  g.S.mode.unverified = true;
  r = await c.upload(Object.assign({}, ep, { id: 'ep3', files: { video } }));
  assert(r.ok && !r.scheduled && r.private_only && r.warnings.some((w) => w.code === 'LOCKED_PRIVATE' && /audit/.test(w.message)), 'YouTube kept it private → private_only + a plain warning about the app audit');
  g.S.mode.unverified = false;
  r = await c.upload({ id: 'ep3b', files: { video }, meta: { title: 'Kept private', privacy: 'private' } });
  assert(r.ok && g.S.inserted[g.S.inserted.length - 1].status.privacyStatus === 'private' && !r.private_only, 'meta.privacy private → uploaded private (no warning)');
  const ac = new AbortController(); ac.abort();
  r = await c.upload({ id: 'ep3c', files: { video }, meta: { title: 'Stopped' } }, { signal: ac.signal });
  assert(!r.ok && r.code === 'CANCELLED' && r.error === 'CANCELLED' && r.resumable, 'a stopped upload says so and can carry on later');

  console.log('\n== thumbnail not allowed, too big ==');
  g.S.mode.thumb = 'forbidden';
  r = await c.setThumbnail('vid1', thumb);
  assert(!r.ok && r.code === 'THUMB_NOT_ALLOWED' && /youtube\.com\/verify/.test(r.message), 'thumbnails forbidden → verify the channel (plain words)');
  const big = path.join(TMP, 'big.jpg'); fs.writeFileSync(big, Buffer.alloc(2 * 1024 * 1024 + 1, 1));
  r = await c.setThumbnail('vid1', big);
  assert(!r.ok && r.code === 'THUMB_TOO_BIG', 'a thumbnail over 2 MB is refused before sending');
  g.S.mode.thumb = 'ok';

  console.log('\n== quota: YouTube says quotaExceeded; the local count refuses before sending; Pacific reset ==');
  g.S.mode.insert = 'quota';
  r = await c.upload(Object.assign({}, ep, { id: 'ep4', files: { video } }));
  assert(!r.ok && r.code === 'QUOTA_EXCEEDED' && r.retry && r.retryAt === '2026-12-01T08:00:00.000Z' && r.retry_at === r.retryAt && /midnight Pacific/.test(r.message), `quotaExceeded → plain words + retry at Pacific midnight (${r.message})`);
  const insertsBefore = g.S.hits['POST /upload/videos'];
  r = await c.upload(Object.assign({}, ep, { id: 'ep5', files: { video } }));
  assert(!r.ok && r.code === 'QUOTA_EXCEEDED' && g.S.hits['POST /upload/videos'] === insertsBefore, 'after that, uploads are refused locally until the reset (nothing sent)');
  g.S.mode.insert = 'ok';
  clock = Date.parse('2026-12-01T07:59:00Z'); // still 23:59 Pacific on the 30th
  assert(c.quota().exhausted && c.quota().day === '2026-11-30', 'one minute before Pacific midnight: still today, still used up');
  clock = Date.parse('2026-12-01T08:00:30Z');
  q = c.quota();
  assert(!q.exhausted && q.used === 0 && q.day === '2026-12-01' && q.left === 10000, 'after Pacific midnight: a fresh 10 000 units');
  assert(c.setQuotaLimit(50000).limit === 50000 && !c.setQuotaLimit(5).ok, 'the daily limit can be raised (granted extension), not set to nonsense');
  c.setQuotaLimit(10000);

  console.log('\n== uploadLimitExceeded, bad metadata ==');
  g.S.mode.insert = 'uploadLimit';
  r = await c.upload(Object.assign({}, ep, { id: 'ep6', files: { video } }));
  assert(!r.ok && r.code === 'UPLOAD_LIMIT' && /24 hours/.test(r.message) && r.retry, `uploadLimitExceeded → plain words, retry later (${r.message})`);
  g.S.mode.insert = 'ok';
  r = await c.upload({ id: 'ep7', files: { video }, meta: { title: '  ' } });
  assert(!r.ok && r.code === 'NO_TITLE', 'no title → refused before sending');
  r = await c.upload({ id: 'ep8', files: { video: path.join(TMP, 'missing.mp4') }, meta: { title: 'x' } });
  assert(!r.ok && r.code === 'NO_VIDEO', 'missing video file → plain words');

  console.log('\n== token refresh, then invalid_grant → reconnect ==');
  clock += 2 * 3600 * 1000; // the access token has run out
  r = await c.addToPlaylist('vid1', 'Old stuff');
  assert(r.ok && r.playlist_id === 'PLexisting0000001', 'an expired access token is refreshed silently; a playlist found by its name');
  g.S.mode.refresh = 'invalid_grant';
  clock += 2 * 3600 * 1000;
  r = await c.upload(Object.assign({}, ep, { id: 'ep9', files: { video } }));
  assert(!r.ok && r.code === 'RECONNECT' && r.reconnect && /Connect YouTube/.test(r.message) && /7 days/.test(r.message), `invalid_grant → RECONNECT in plain words (${r.message.slice(0, 80)}…)`);
  assert(!c.status().connected, 'the dead connection is forgotten');
  g.S.mode.refresh = 'ok';

  console.log('\n== yt-main style: dir + connect({ clientId, clientSecret }) ==');
  const dirClient = yt.createYouTubeClient({ secrets: fakeSecrets, openExternal: browser([]), dir: path.join(TMP, 'ytdir'), endpoints: g.endpoints, now: () => clock });
  r = await dirClient.connect({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, timeoutMs: 5000 });
  assert(r.ok && fs.existsSync(path.join(TMP, 'ytdir', 'upload-state.json')) && dirClient.status().connected, 'connect takes the client too; state kept in <dir>/upload-state.json');

  console.log('\n== disconnect revokes ==');
  r = await c.connect({ timeoutMs: 5000 });
  assert(r.ok, 'connect again');
  r = await c.disconnect();
  assert(r.ok && g.S.revoked.length === 1 && !c.status().connected && c.status().configured, 'disconnect revokes the token at Google and forgets it (the client stays)');
  r = await c.disconnect({ forgetClient: true });
  assert(!c.status().configured && !fs.readFileSync(stateFile, 'utf8').includes('sealed:'), 'disconnect + forget client leaves nothing sealed behind');

  console.log('\n== export only ==');
  const out = path.join(TMP, 'export');
  r = yt.exportOnly(ep, out);
  assert(r.ok && fs.existsSync(r.files.video) && fs.readFileSync(r.files.video).equals(bytes) && fs.existsSync(r.files.thumbnail), 'MP4 + thumbnail copied to the channel folder');
  const md = JSON.parse(fs.readFileSync(r.files.metadata, 'utf8'));
  assert(md.title === 'Why octopuses have three hearts' && md.category.name === 'Education' && md.alteredOrSyntheticContent === true && md.madeForKids === false && md.publishAt === publishAt && md.visibility === 'Schedule', 'metadata file: title, category, synthetic disclosure, made-for-kids, schedule');
  const help = fs.readFileSync(r.files.help, 'utf8');
  assert(/studio\.youtube\.com/.test(help) && /Altered content: "Yes"/.test(help) && /Connect YouTube/.test(help), 'plain upload steps (incl. the altered-content answer and how to connect)');
  assert(!yt.exportOnly({ id: 'x', files: {}, meta: { title: 't' } }, out).ok, 'export without a video → plain-words failure');

  console.log('\n== helpers ==');
  const I = yt._internal;
  assert(I.categoryId('Science & Technology') === '28' && I.categoryId(20) === '20' && I.categoryId('???') === '22', 'category names → IDs (default People & Blogs)');
  assert(new Date(I.nextPacificMidnight(Date.parse('2026-07-01T12:00:00Z'))).toISOString() === '2026-07-02T07:00:00.000Z' && new Date(I.nextPacificMidnight(Date.parse('2026-03-07T20:00:00Z'))).toISOString() === '2026-03-08T08:00:00.000Z', 'Pacific midnight in summer (PDT) and on the DST change day');
  const pk = I.pkcePair();
  assert(pk.verifier.length >= 43 && pk.verifier.length <= 128 && crypto.createHash('sha256').update(pk.verifier).digest('base64url') === pk.challenge, 'PKCE pair (RFC 7636)');
  assert(I.explainApiError(500, null, {}).code === 'YOUTUBE_DOWN' && I.explainApiError(403, { error: { errors: [{ reason: 'accessNotConfigured' }] } }, {}).code === 'API_OFF' && I.explainApiError(403, { error: { errors: [{ reason: 'youtubeSignupRequired' }] } }, {}).code === 'NO_CHANNEL', 'other errors in plain words (YouTube down, API off, no channel)');

  await g.close();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
