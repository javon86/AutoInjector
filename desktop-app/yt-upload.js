'use strict';
/*
 * yt-upload.js — 📺 YouTube: connect the user's OWN Google account and upload / schedule finished episodes.
 *
 *   createYouTubeClient({ secrets, fetch, log, openExternal, dir? | stateFile?, endpoints?, now?, sleep?, chunkSize? })
 *     .setClient({ clientId, clientSecret })   the user's own Google Cloud "Desktop app" OAuth client (never shipped)
 *     .connect({ clientId?, clientSecret?, timeoutMs })
 *                                               OAuth 2 installed-app flow: loopback redirect + PKCE, the browser opens
 *     .status() · .disconnect({ forgetClient })
 *     .upload(episode, { onProgress, signal, extras })  resumable upload (resumes after a dropped connection / a
 *                                               restart), private + publishAt for a scheduled publish (no publish time
 *                                               → public now, unless meta.privacy says otherwise), synthetic-media
 *                                               flag, made-for-kids, category, tags; extras: true also sets the
 *                                               thumbnail and the playlist (yt-pipeline calls those itself)
 *     .setThumbnail(videoId, file) · .addToPlaylist(videoId, playlist) · .quota() · .setQuotaLimit(n)
 *   exportOnly(episode, dir)                    no OAuth client: MP4 + thumbnail + metadata + plain upload steps
 *
 * Every method RETURNS { ok, … } or { ok:false, code, message, retry, retryAt? } — plain words for the person;
 * logs carry codes and numbers only (never a token, a client secret, an upload session address, a title).
 * Tokens, the client secret and upload session addresses are sealed with secret-store (OS keychain). Where the
 * keychain is not available nothing secret is written to disk: the connection lasts until the app closes.
 *
 * Quota: YouTube Data API v3 gives a Google Cloud project 10 000 units a day by default, reset at midnight
 * Pacific time. Units are counted per call here (videos.insert 1600, thumbnails.set 50, playlistItems.insert 50 …)
 * and an upload that cannot fit is refused before anything is sent.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const GOOGLE = Object.freeze({
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  api: 'https://www.googleapis.com/youtube/v3',
  upload: 'https://www.googleapis.com/upload/youtube/v3',
  analytics: 'https://youtubeanalytics.googleapis.com/v2', // 📈 YouTube Analytics API (its own quota, not these units)
});
// yt-analytics.readonly: 📈 Insight reads the channel's own numbers (views, watch time, retention); youtube.force-ssl:
// 🌍 caption tracks (captions.insert) and 💬 posting comments / replies (yt-engage.js). Added later than the others,
// so a connection made before them needs one reconnect (grantedScopes() / hasScope() tell).
const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube', 'https://www.googleapis.com/auth/youtube.force-ssl', 'https://www.googleapis.com/auth/yt-analytics.readonly'];
const COMMENT_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
const COST = Object.freeze({
  'videos.insert': 1600, 'thumbnails.set': 50, 'playlistItems.insert': 50, 'playlists.insert': 50,
  'playlists.list': 1, 'channels.list': 1, 'videos.list': 1,
  'search.list': 100, 'videos.update': 50, // 📈 Insight: research / trend radar, the A/B title switch; 🌍 localizations
  'captions.insert': 400, 'captions.list': 50, // 🌍 yt-lang.js: caption tracks
  'commentThreads.list': 1, 'commentThreads.insert': 50, 'comments.insert': 50, // 💬 yt-engage.js
});
const DEFAULT_DAILY_QUOTA = 10000;
const CHUNK = 256 * 1024; // YouTube wants chunks in multiples of 256 KiB
const DEFAULT_CHUNK_SIZE = 32 * CHUNK; // 8 MiB
const MAX_THUMB_BYTES = 2 * 1024 * 1024;
const SESSION_MAX_AGE_MS = 6 * 24 * 3600 * 1000; // a resumable session lives about a week
const CATEGORIES = Object.freeze({
  'film & animation': 1, film: 1, animation: 1, 'autos & vehicles': 2, autos: 2, music: 10, 'pets & animals': 15, pets: 15, animals: 15,
  sports: 17, 'travel & events': 19, travel: 19, gaming: 20, 'people & blogs': 22, people: 22, blogs: 22, comedy: 23,
  entertainment: 24, 'news & politics': 25, news: 25, 'howto & style': 26, howto: 26, 'how-to': 26, education: 27,
  'science & technology': 28, science: 28, technology: 28, tech: 28, 'nonprofits & activism': 29,
});
const CATEGORY_NAME = { 1: 'Film & Animation', 2: 'Autos & Vehicles', 10: 'Music', 15: 'Pets & Animals', 17: 'Sports', 19: 'Travel & Events', 20: 'Gaming', 22: 'People & Blogs', 23: 'Comedy', 24: 'Entertainment', 25: 'News & Politics', 26: 'Howto & Style', 27: 'Education', 28: 'Science & Technology', 29: 'Nonprofits & Activism' };

// ---------------------------------------------------------------------------------------------- small helpers
const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function pkcePair() {
  const verifier = b64url(crypto.randomBytes(48)); // 64 characters (43–128 allowed)
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}
function fail(code, message, extra) {
  const out = Object.assign({ ok: false, code, error: code, message }, extra || {});
  if (out.retryAt) out.retry_at = out.retryAt; // (both spellings: yt-pipeline reads retry_at)
  return out;
}

/** The calendar day (YYYY-MM-DD) in Pacific time — the YouTube quota day. */
function pacificDay(ts) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
}
function pacificHour(ts) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', hourCycle: 'h23' }).format(new Date(ts)));
}
/** The next midnight in Pacific time after ts (handles PST / PDT). */
function nextPacificMidnight(ts) {
  const [y, m, d] = pacificDay(ts).split('-').map(Number);
  const next = pacificDay(Date.UTC(y, m - 1, d + 1, 12));
  for (const off of [7, 8]) { // PDT = UTC-7, PST = UTC-8
    const cand = Date.UTC(y, m - 1, d + 1, off, 0, 0);
    if (cand > ts && pacificDay(cand) === next && pacificHour(cand) === 0) return cand;
  }
  return Date.UTC(y, m - 1, d + 1, 8, 0, 0);
}
function localTime(ts) {
  try { return new Date(ts).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }); } catch (_) { return new Date(ts).toISOString(); }
}

function categoryId(c) {
  if (c == null || c === '') return '22';
  if (typeof c === 'number' || /^\d{1,3}$/.test(String(c))) return String(Number(c));
  const k = String(c).trim().toLowerCase();
  return CATEGORIES[k] ? String(CATEGORIES[k]) : '22';
}
/** YouTube's metadata limits, applied before anything is sent. */
function cleanMeta(meta, opts) {
  const m = meta || {};
  let title = String(m.title || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  if (!title) return { error: fail('NO_TITLE', 'This episode has no title yet — make or write its title first.') };
  if (title.length > 100) title = title.slice(0, 99).trimEnd() + '…';
  let description = String(m.description || '').replace(/[<>]/g, '');
  while (Buffer.byteLength(description, 'utf8') > 5000) description = description.slice(0, -50);
  const tags = [];
  let total = 0;
  for (const t0 of Array.isArray(m.tags) ? m.tags : String(m.tags || '').split(',')) {
    const t = String(t0 || '').replace(/[<>,]/g, '').trim();
    if (!t || tags.includes(t)) continue;
    const cost = t.length + (/\s/.test(t) ? 2 : 0) + (tags.length ? 1 : 0); // a tag with spaces counts its quotes
    if (total + cost > 500) break;
    tags.push(t); total += cost;
  }
  const lang = (opts && opts.language) || m.language || null;
  return {
    snippet: Object.assign({ title, description, tags, categoryId: categoryId(m.category) }, lang ? { defaultLanguage: lang, defaultAudioLanguage: lang } : {}),
    madeForKids: m.madeForKids === true,
    syntheticMedia: m.syntheticMedia !== false, // this tab's default: realistic AI content is disclosed
  };
}

/** The plain-words meaning of a YouTube / Google error. */
function explainApiError(status, json, ctx) {
  const err = (json && json.error) || {};
  const reason = (Array.isArray(err.errors) && err.errors[0] && err.errors[0].reason) || (typeof json?.error === 'string' ? json.error : '') || '';
  const c = ctx || {};
  const resetAt = c.resetAt ? ` (${localTime(c.resetAt)} your time)` : '';
  switch (reason) {
    case 'quotaExceeded': case 'dailyLimitExceeded':
      return fail('QUOTA_EXCEEDED', `Today's YouTube allowance for your Google Cloud project is used up. It starts again at midnight Pacific time${resetAt}; I'll try again then.`, { retry: true, retryAt: c.resetAt ? new Date(c.resetAt).toISOString() : undefined, reason });
    case 'uploadLimitExceeded':
      return fail('UPLOAD_LIMIT', 'YouTube says this channel has uploaded as many videos as it may for now. YouTube lifts this by itself — try again in about 24 hours.', { retry: true, retryAt: c.now ? new Date(c.now + 24 * 3600 * 1000).toISOString() : undefined, reason });
    case 'rateLimitExceeded': case 'userRateLimitExceeded':
      return fail('RATE_LIMIT', 'YouTube asked us to slow down. I\'ll try again in a few minutes.', { retry: true, reason });
    case 'youtubeSignupRequired':
      return fail('NO_CHANNEL', 'This Google account has no YouTube channel yet. Create one at youtube.com (signed in with the same account), then connect again.', { reason });
    case 'accessNotConfigured':
      return fail('API_OFF', 'The YouTube Data API v3 is not turned on in your Google Cloud project. In console.cloud.google.com → APIs & Services → Library, turn on "YouTube Data API v3", then try again.', { reason });
    case 'insufficientPermissions': case 'forbidden':
      if (c.what === 'thumbnail') return fail('THUMB_NOT_ALLOWED', 'YouTube does not let this channel use its own thumbnails yet. Verify the channel with a phone number at youtube.com/verify, then set the thumbnail again.', { reason });
      return fail('PERMISSION', 'Google did not give this app permission to do that. Press 🔗 Connect YouTube again and tick every box on Google\'s page.', { reason });
    case 'invalidPublishAt':
      return fail('BAD_PUBLISH_TIME', 'YouTube refused the publish time — it must be in the future. Pick a later time and try again.', { reason });
    case 'invalidTitle': case 'invalidDescription': case 'invalidTags': case 'invalidCategoryId': case 'invalidVideoMetadata':
      return fail('BAD_METADATA', `YouTube refused the ${reason.replace(/^invalid/, '').replace(/([A-Z])/g, ' $1').trim().toLowerCase() || 'details'} of this episode. Edit it in the review and try again.`, { reason });
    case 'mediaBodyRequired': case 'uploadedVideoInvalid': case 'invalidVideo':
      return fail('BAD_VIDEO', 'YouTube could not use this video file. Remake the video (🔁 Assemble) and try again.', { reason });
    case 'playlistNotFound': case 'playlistOperationUnsupported':
      return fail('PLAYLIST', 'The playlist was not found on this channel — check its name in the channel settings.', { reason });
    case 'videoNotFound':
      return fail('VIDEO_NOT_FOUND', 'That video is not on YouTube any more (it may have been deleted).', { reason });
    case 'invalid_grant': case 'authError': case 'unauthorized_client': case 'invalid_client':
      return reconnect(reason);
    default: break;
  }
  if (status === 401) return reconnect('401');
  if (status === 429) return fail('RATE_LIMIT', 'YouTube asked us to slow down. I\'ll try again in a few minutes.', { retry: true, reason: '429' });
  if (status >= 500) return fail('YOUTUBE_DOWN', `YouTube had a problem on its side (${status}). I'll try again a bit later.`, { retry: true, status });
  return fail('API_ERROR', `YouTube said no (${status}${reason ? `, ${reason}` : ''}).`, { status, reason });
}
function reconnect(reason) {
  return fail('RECONNECT', 'Google no longer accepts the saved YouTube connection (it expired or was removed). Press 🔗 Connect YouTube to sign in again. Tip: while your Google Cloud app is in "Testing", Google ends connections after 7 days — set it to "In production" to keep it.', { reason, reconnect: true });
}

// ---------------------------------------------------------------------------------------------- the client
function createYouTubeClient(o = {}) {
  const secrets = o.secrets || require('./secret-store');
  const doFetch = o.fetch || ((...a) => globalThis.fetch(...a));
  const log = typeof o.log === 'function' ? o.log : () => {};
  const openExternal = o.openExternal || null;
  const E = Object.assign({}, GOOGLE, o.endpoints || {});
  const now = o.now || (() => Date.now());
  const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const chunkSize = Math.max(CHUNK, Math.floor((o.chunkSize || DEFAULT_CHUNK_SIZE) / CHUNK) * CHUNK);
  const stateFile = o.stateFile || (o.dir ? path.join(o.dir, 'upload-state.json') : null);
  const maxRetries = o.maxRetries == null ? 8 : o.maxRetries;

  const canSeal = () => { try { return !!secrets.available(); } catch (_) { return false; } };
  const seal = (v) => (v && canSeal() ? secrets.seal(String(v)) : null);
  const unseal = (v) => { try { return v ? secrets.open(v) || '' : ''; } catch (_) { return ''; } };

  // persisted: { clientId, clientSecretSealed, tokensSealed, channel, quota:{day,used,calls,limit}, sessions:{epId:{…sealed}}, done:{epId:{videoId}} }
  let disk = {};
  try { if (stateFile && fs.existsSync(stateFile)) disk = JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {}; } catch (_) { disk = {}; log('yt-upload', { step: 'state-unreadable' }); }
  disk.sessions = disk.sessions || {};
  disk.done = disk.done || {};
  // in memory only (also what is used where nothing can be sealed)
  const mem = { clientSecret: unseal(disk.clientSecretSealed), tokens: null, sessions: {} };
  try { const t = unseal(disk.tokensSealed); mem.tokens = t ? JSON.parse(t) : null; } catch (_) { mem.tokens = null; }
  let pendingConnect = null;
  const uploading = new Set();

  function save() {
    if (!stateFile) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = `${stateFile}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(disk, null, 1));
      fs.renameSync(tmp, stateFile);
    } catch (e) { log('yt-upload', { step: 'state-save-failed', code: e && e.code }); }
  }
  function setTokens(t) {
    mem.tokens = t;
    disk.tokensSealed = t ? seal(JSON.stringify(t)) : null;
    save();
  }

  // ---- quota (units per call, the day resets at midnight Pacific time) ----
  function quotaState() {
    const day = pacificDay(now());
    if (!disk.quota || disk.quota.day !== day) disk.quota = { day, used: 0, calls: {}, limit: (disk.quota && disk.quota.limit) || DEFAULT_DAILY_QUOTA, exhausted: false };
    return disk.quota;
  }
  function spend(call) {
    const q = quotaState();
    q.used += COST[call] || 1;
    q.calls[call] = (q.calls[call] || 0) + 1;
    save();
  }
  function quota() {
    const q = quotaState();
    const resetsAt = nextPacificMidnight(now());
    const left = q.exhausted ? 0 : Math.max(0, q.limit - q.used);
    return { ok: true, day: q.day, used: q.used, limit: q.limit, left, uploadsLeft: Math.floor(left / (COST['videos.insert'] + COST['thumbnails.set'] + COST['playlistItems.insert'])), exhausted: !!q.exhausted || left < COST['videos.insert'], calls: Object.assign({}, q.calls), costs: COST, resetsAt: new Date(resetsAt).toISOString(), resetsAtLocal: localTime(resetsAt) };
  }
  function setQuotaLimit(n) {
    const v = Math.floor(Number(n));
    if (!(v >= 1600 && v <= 100000000)) return fail('BAD_LIMIT', 'The daily allowance must be a number of units of at least 1 600 (the default is 10 000).');
    quotaState().limit = v; save();
    return quota();
  }
  const quotaCtx = () => ({ resetAt: nextPacificMidnight(now()), now: now() });
  function noteApiError(r) { if (r && r.code === 'QUOTA_EXCEEDED') { quotaState().exhausted = true; save(); } return r; }

  // ---- the user's OAuth client ----
  function setClient(p) {
    const id = String((p && p.clientId) || '').trim();
    const secret = String((p && p.clientSecret) || '').trim();
    if (!/^[\w.-]{8,200}\.apps\.googleusercontent\.com$/.test(id)) return fail('BAD_CLIENT_ID', 'That does not look like a Google OAuth client ID — it ends in ".apps.googleusercontent.com". Copy it from Google Cloud → APIs & Services → Credentials (type "Desktop app").');
    if (!secret || secret.length > 200 || /\s/.test(secret)) return fail('BAD_CLIENT_SECRET', 'Paste the client secret from the same "Desktop app" OAuth client.');
    const changed = disk.clientId && disk.clientId !== id;
    disk.clientId = id;
    mem.clientSecret = secret;
    disk.clientSecretSealed = seal(secret);
    if (changed) { mem.tokens = null; disk.tokensSealed = null; disk.channel = null; }
    save();
    log('yt-upload', { step: 'client-set', saved: !!disk.clientSecretSealed });
    return { ok: true, saved: !!disk.clientSecretSealed, message: disk.clientSecretSealed ? 'Saved. Now press 🔗 Connect YouTube.' : 'Kept for this session only (this PC cannot lock it away safely). Now press 🔗 Connect YouTube.' };
  }
  const configured = () => !!(disk.clientId && mem.clientSecret);

  async function postForm(url, form) {
    const res = await doFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() });
    let json = null; try { json = await res.json(); } catch (_) { json = null; }
    return { status: res.status, json };
  }
  function keepTokens(json, old) {
    return {
      access_token: json.access_token,
      refresh_token: json.refresh_token || (old && old.refresh_token) || null,
      expires_at: now() + Math.max(60, Number(json.expires_in) || 3600) * 1000,
      scope: json.scope || (old && old.scope) || SCOPES.join(' '),
    };
  }

  /** A fresh access token (refreshing it when it has run out). */
  async function accessToken(force) {
    if (!mem.tokens) return { error: configured() ? fail('NOT_CONNECTED', 'YouTube is not connected yet. Press 🔗 Connect YouTube.', { reconnect: true }) : notConfigured() };
    if (!force && mem.tokens.access_token && mem.tokens.expires_at - 60000 > now()) return { token: mem.tokens.access_token };
    if (!mem.tokens.refresh_token) { setTokens(null); return { error: reconnect('no_refresh_token') }; }
    let r;
    try { r = await postForm(E.token, { client_id: disk.clientId, client_secret: mem.clientSecret, refresh_token: mem.tokens.refresh_token, grant_type: 'refresh_token' }); } catch (_) { return { error: fail('NETWORK', 'Could not reach Google to refresh the connection. Check the internet connection.', { retry: true }) }; }
    if (r.status === 200 && r.json && r.json.access_token) { setTokens(keepTokens(r.json, mem.tokens)); log('yt-upload', { step: 'token-refreshed' }); return { token: mem.tokens.access_token }; }
    const code = r.json && r.json.error;
    log('yt-upload', { step: 'token-refresh-failed', status: r.status, code: String(code || '').slice(0, 40) });
    if (code === 'invalid_grant' || code === 'invalid_client' || code === 'unauthorized_client') { setTokens(null); return { error: reconnect(code) }; }
    return { error: r.status >= 500 ? fail('YOUTUBE_DOWN', 'Google had a problem refreshing the connection. I\'ll try again a bit later.', { retry: true }) : reconnect(String(code || r.status)) };
  }
  function notConfigured() {
    return fail('NOT_SET_UP', 'YouTube is not set up yet: in the 📺 YouTube tab → Connect, paste your own Google Cloud OAuth client (type "Desktop app") ID and secret, then press 🔗 Connect YouTube. Until then, finished episodes are saved for a manual upload (Export only).', { exportOnly: true });
  }

  /** One API call with the token (one refresh + retry on 401). */
  async function api(method, url, { body, headers, call, what, raw } = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const t = await accessToken(attempt > 0);
      if (t.error) return t.error;
      let res;
      try {
        res = await doFetch(url, { method, redirect: 'manual', headers: Object.assign({ Authorization: `Bearer ${t.token}` }, body !== undefined && !raw ? { 'Content-Type': 'application/json; charset=UTF-8' } : {}, headers || {}), body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
      } catch (_) { return fail('NETWORK', 'Could not reach YouTube. Check the internet connection; I\'ll try again.', { retry: true }); }
      if (call) spend(call);
      let json = null; try { json = await res.json(); } catch (_) { json = null; }
      if (res.status === 401 && attempt === 0) continue;
      if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status, json, res };
      log('yt-upload', { step: 'api-error', call: call || method, status: res.status, reason: reasonOf(json) });
      return noteApiError(explainApiError(res.status, json, Object.assign({ what }, quotaCtx())));
    }
    return reconnect('401');
  }
  const reasonOf = (json) => String((json && json.error && Array.isArray(json.error.errors) && json.error.errors[0] && json.error.errors[0].reason) || (json && typeof json.error === 'string' ? json.error : '') || '').slice(0, 40);

  // ---- connect: OAuth 2 for installed apps, loopback redirect + PKCE ----
  async function connect(opts = {}) {
    if (opts.clientId || opts.clientSecret) { const sc = setClient(opts); if (!sc.ok) return sc; }
    if (!configured()) return notConfigured();
    if (typeof openExternal !== 'function') return fail('NO_BROWSER', 'I cannot open the browser from here.');
    if (pendingConnect) return fail('BUSY', 'Google\'s sign-in page is already open — finish there (or press Cancel and try again).');
    const timeoutMs = opts.timeoutMs || 5 * 60 * 1000;
    const { verifier, challenge } = pkcePair();
    const state = b64url(crypto.randomBytes(24));
    let server;
    const result = await new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (done) return; done = true; clearTimeout(timer); pendingConnect = null; try { server.close(); } catch (_) {} resolve(v); };
      const timer = setTimeout(() => finish(fail('TIMEOUT', 'No answer from Google\'s sign-in page within 5 minutes. Press 🔗 Connect YouTube to try again.')), timeoutMs);
      pendingConnect = { cancel: () => finish(fail('CANCELLED', 'Connecting was cancelled.')) };
      server = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        if (u.pathname !== '/' || (!u.searchParams.has('code') && !u.searchParams.has('error'))) { res.writeHead(404); res.end(); return; }
        const okState = u.searchParams.get('state') === state;
        const err = u.searchParams.get('error');
        const page = (msg) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(`<!doctype html><meta charset="utf-8"><title>AutoInjector</title><body style="font:16px system-ui;margin:3em">${msg}</body>`); };
        if (!okState) { page('This sign-in answer did not come from AutoInjector\'s request. Close this tab and try again from the app.'); finish(fail('BAD_STATE', 'The answer from Google did not match our request, so it was ignored. Press 🔗 Connect YouTube to try again.')); return; }
        if (err) { page('AutoInjector was not connected. You can close this tab.'); finish(err === 'access_denied' ? fail('DENIED', 'You said no on Google\'s page, so YouTube is not connected. Press 🔗 Connect YouTube whenever you are ready.') : fail('GOOGLE_REFUSED', `Google refused the sign-in (${String(err).slice(0, 40)}). Check that the OAuth client is a "Desktop app" and that your account is added as a test user.`)); return; }
        page('✔ YouTube is connected to AutoInjector. You can close this tab and go back to the app.');
        finish({ ok: true, code: u.searchParams.get('code'), redirect: `http://127.0.0.1:${server.address().port}` });
      });
      server.on('error', () => finish(fail('LOOPBACK', 'Could not open a local port for Google\'s answer.')));
      server.listen(0, '127.0.0.1', async () => {
        const redirect = `http://127.0.0.1:${server.address().port}`;
        const q = new URLSearchParams({ client_id: disk.clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '), code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent' });
        log('yt-upload', { step: 'connect-open-browser' });
        try { await openExternal(`${E.auth}?${q.toString()}`); } catch (_) { finish(fail('NO_BROWSER', 'Could not open the browser for Google\'s sign-in page.')); }
      });
    });
    if (!result.ok) { log('yt-upload', { step: 'connect-failed', code: result.code }); return result; }
    let r;
    try { r = await postForm(E.token, { code: result.code, client_id: disk.clientId, client_secret: mem.clientSecret, redirect_uri: result.redirect, grant_type: 'authorization_code', code_verifier: verifier }); } catch (_) { return fail('NETWORK', 'Could not reach Google to finish connecting. Check the internet connection and try again.', { retry: true }); }
    if (r.status !== 200 || !r.json || !r.json.access_token) {
      log('yt-upload', { step: 'token-exchange-failed', status: r.status, code: String((r.json && r.json.error) || '').slice(0, 40) });
      const code = r.json && r.json.error;
      if (code === 'invalid_client' || code === 'unauthorized_client') return fail('BAD_CLIENT', 'Google did not accept the OAuth client ID / secret. Check both in the 📺 YouTube tab → Connect (the client must be of type "Desktop app").');
      return fail('CONNECT_FAILED', `Google did not finish the sign-in (${String(code || r.status).slice(0, 40)}). Press 🔗 Connect YouTube to try again.`);
    }
    setTokens(keepTokens(r.json, null));
    const ch = await api('GET', `${E.api}/channels?part=snippet&mine=true`, { call: 'channels.list' });
    if (!ch.ok) return ch;
    const item = ch.json && Array.isArray(ch.json.items) && ch.json.items[0];
    if (!item) { setTokens(null); return fail('NO_CHANNEL', 'This Google account has no YouTube channel yet. Create one at youtube.com (signed in with the same account), then connect again.'); }
    disk.channel = { id: item.id, title: String((item.snippet && item.snippet.title) || '').slice(0, 120) };
    save();
    log('yt-upload', { step: 'connected', saved: !!disk.tokensSealed });
    return { ok: true, channel: disk.channel, saved: !!disk.tokensSealed, message: `Connected to the YouTube channel “${disk.channel.title}”.${disk.tokensSealed ? '' : ' (This PC cannot lock the connection away safely, so it lasts until AutoInjector closes.)'}` };
  }
  function cancelConnect() { if (pendingConnect) { pendingConnect.cancel(); return { ok: true }; } return { ok: true, idle: true }; }

  function status() {
    const q = quota();
    const connected = !!mem.tokens;
    return {
      ok: true, configured: configured(), connected, channel: connected ? disk.channel || null : null, canSave: canSeal(),
      connecting: !!pendingConnect, uploading: [...uploading], quota: q,
      message: !configured() ? notConfigured().message : !connected ? 'YouTube is not connected. Press 🔗 Connect YouTube.' : `Connected to “${(disk.channel && disk.channel.title) || 'your channel'}”. Today: ${q.used} of ${q.limit} units used (about ${q.uploadsLeft} more uploads).`,
    };
  }

  async function disconnect(opts = {}) {
    const t = mem.tokens;
    if (t && (t.refresh_token || t.access_token)) {
      try { await postForm(E.revoke, { token: t.refresh_token || t.access_token }); } catch (_) { /* best effort: the local copy is removed anyway */ }
    }
    setTokens(null);
    disk.channel = null;
    disk.sessions = {}; mem.sessions = {};
    if (opts.forgetClient) { disk.clientId = null; disk.clientSecretSealed = null; mem.clientSecret = ''; }
    save();
    log('yt-upload', { step: 'disconnected', forgetClient: !!opts.forgetClient });
    return { ok: true, message: opts.forgetClient ? 'YouTube is disconnected and the OAuth client is forgotten.' : 'YouTube is disconnected.' };
  }

  // ---- resumable upload ----
  function sessionOf(epId) {
    const s = disk.sessions[epId];
    if (!s) return null;
    const url = mem.sessions[epId] || unseal(s.urlSealed);
    return url ? Object.assign({}, s, { url }) : null;
  }
  function keepSession(epId, s) {
    mem.sessions[epId] = s.url;
    disk.sessions[epId] = { urlSealed: seal(s.url), size: s.size, mtimeMs: s.mtimeMs, startedAt: s.startedAt, publishAt: s.publishAt || null };
    save();
  }
  function dropSession(epId) { delete mem.sessions[epId]; delete disk.sessions[epId]; save(); }

  async function startSession(file, size, body) {
    const r = await api('POST', `${E.upload}/videos?uploadType=resumable&part=snippet,status`, {
      body, call: 'videos.insert', headers: { 'X-Upload-Content-Length': String(size), 'X-Upload-Content-Type': /\.webm$/i.test(file) ? 'video/webm' : /\.mov$/i.test(file) ? 'video/quicktime' : 'video/mp4' },
    });
    if (!r.ok) return r;
    const loc = r.res.headers.get('location');
    if (!loc) return fail('API_ERROR', 'YouTube did not start the upload (no upload address came back). Try again in a moment.', { retry: true });
    return { ok: true, url: loc };
  }
  /** Ask the session how much it has: { offset } or { done, json } or { gone } or { error }. */
  async function probe(url, size) {
    let res;
    try { res = await doFetch(url, { method: 'PUT', redirect: 'manual', headers: { 'Content-Length': '0', 'Content-Range': `bytes */${size}` } }); } catch (_) { return { error: 'NETWORK' }; }
    return readChunkResponse(res);
  }
  async function readChunkResponse(res) {
    if (res.status === 308) {
      const range = res.headers.get('range');
      const m = /bytes=\d+-(\d+)/.exec(range || '');
      return { offset: m ? Number(m[1]) + 1 : 0 };
    }
    let json = null; try { json = await res.json(); } catch (_) { json = null; }
    if (res.status === 200 || res.status === 201) return { done: true, json };
    if (res.status === 404 || res.status === 410) return { gone: true };
    if (res.status >= 500 || res.status === 429) return { error: 'SERVER', status: res.status };
    return { fatal: explainApiError(res.status, json, quotaCtx()) };
  }
  function readSlice(file, start, len) {
    const fd = fs.openSync(file, 'r');
    try { const buf = Buffer.alloc(len); const n = fs.readSync(fd, buf, 0, len, start); return n === len ? buf : buf.subarray(0, n); } finally { fs.closeSync(fd); }
  }

  /** Upload an episode: { ok, video_id, url, privacy, publish_at, scheduled, warnings[], quota } or a plain-words failure. */
  async function upload(episode, opts = {}) {
    const ep = episode || {};
    const epId = String(ep.id || '');
    if (!epId) return fail('BAD_EPISODE', 'No episode was given.');
    if (!configured()) return notConfigured();
    if (!mem.tokens) return fail('NOT_CONNECTED', 'YouTube is not connected yet. Press 🔗 Connect YouTube.', { reconnect: true });
    if (ep.youtube && ep.youtube.video_id && !opts.force) return { ok: true, already: true, video_id: ep.youtube.video_id, url: ep.youtube.url || `https://youtu.be/${ep.youtube.video_id}`, message: 'This episode is already on YouTube.' };
    if (disk.done[epId] && !opts.force) { const v = disk.done[epId].videoId; return { ok: true, already: true, video_id: v, url: `https://youtu.be/${v}`, message: 'This episode is already on YouTube.' }; }
    if (uploading.has(epId)) return fail('BUSY', 'This episode is already uploading.');
    const file = ep.files && ep.files.video;
    let st;
    try { st = file ? fs.statSync(file) : null; } catch (_) { st = null; }
    if (!st || !st.isFile() || !st.size) return fail('NO_VIDEO', 'The finished video file for this episode is missing — make the video (Assemble) again.');
    const meta = cleanMeta(ep.meta, opts);
    if (meta.error) return meta.error;
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};

    // the publish time: private + publishAt = YouTube makes it public at that time
    let publishAt = null;
    if (ep.publish_at) {
      const t = Date.parse(ep.publish_at);
      if (!Number.isFinite(t)) return fail('BAD_PUBLISH_TIME', 'The publish time of this episode is not a date. Set it again in the schedule.');
      if (t > now() + 60 * 1000) publishAt = new Date(t).toISOString();
    }
    // upload() is the last step of an APPROVED episode (by the user, or by "Publish for me", which the user turned
    // on): a future publish time → private + publishAt (YouTube publishes it then); none → public now, unless the
    // episode says private / unlisted. A publish time in the past is not sent (it would be refused).
    const wanted = String((ep.meta && ep.meta.privacy) || opts.privacy || '');
    const privacy = publishAt ? 'private' : (['public', 'unlisted', 'private'].includes(wanted) ? wanted : 'public');
    const status = { privacyStatus: privacy, selfDeclaredMadeForKids: meta.madeForKids, containsSyntheticMedia: meta.syntheticMedia, embeddable: true, license: 'youtube' };
    if (publishAt) status.publishAt = publishAt;
    const body = { snippet: meta.snippet, status };

    uploading.add(epId);
    try {
      let s = sessionOf(epId);
      if (s && (s.size !== st.size || Math.round(s.mtimeMs) !== Math.round(st.mtimeMs) || now() - s.startedAt > SESSION_MAX_AGE_MS)) { dropSession(epId); s = null; }
      let offset = 0;
      let finished = null;
      if (s) {
        const p = await probe(s.url, st.size);
        if (p.done) finished = p.json;
        else if (p.offset != null) { offset = p.offset; log('yt-upload', { step: 'resume', at: offset, total: st.size }); }
        else { dropSession(epId); s = null; }
      }
      if (!s && !finished) {
        const q = quota();
        if (q.exhausted || q.left < COST['videos.insert']) {
          log('yt-upload', { step: 'quota-low', left: q.left });
          return fail('QUOTA_EXCEEDED', `Today's YouTube allowance is used up (${q.used} of ${q.limit} units; an upload needs ${COST['videos.insert']}). It starts again at midnight Pacific time (${q.resetsAtLocal} your time); I'll try again then.`, { retry: true, retryAt: q.resetsAt });
        }
        const started = await startSession(file, st.size, body);
        if (!started.ok) return started;
        s = { url: started.url, size: st.size, mtimeMs: st.mtimeMs, startedAt: now(), publishAt };
        keepSession(epId, s);
        log('yt-upload', { step: 'session-started', total: st.size });
      }
      let retries = 0;
      let restarted = false;
      onProgress({ sent: offset, total: st.size, percent: Math.floor((offset / st.size) * 100) });
      while (!finished) {
        if (opts.signal && opts.signal.aborted) { log('yt-upload', { step: 'cancelled', at: offset, total: st.size }); return fail('CANCELLED', `The upload was stopped at ${Math.floor((offset / st.size) * 100)}%; it carries on from there next time.`, { resumable: true }); }
        const len = Math.min(chunkSize, st.size - offset);
        let r;
        try {
          const buf = readSlice(file, offset, len);
          const res = await doFetch(s.url, { method: 'PUT', redirect: 'manual', headers: { 'Content-Length': String(buf.length), 'Content-Range': `bytes ${offset}-${offset + buf.length - 1}/${st.size}` }, body: buf });
          r = await readChunkResponse(res);
        } catch (e) { r = { error: 'NETWORK' }; }
        if (r.error) { // the connection dropped / YouTube hiccuped: ask how much it has, then carry on from there
          if (++retries > maxRetries) return fail('NETWORK', `The upload kept failing (${retries - 1} tries). It will carry on from ${Math.floor((offset / st.size) * 100)}% next time.`, { retry: true, resumable: true });
          log('yt-upload', { step: 'chunk-retry', try: retries, at: offset, status: r.status || 0 });
          await sleep(Math.min(60000, 1000 * 2 ** (retries - 1)));
          const p = await probe(s.url, st.size);
          if (p.done) { finished = p.json; break; }
          if (p.offset != null) { offset = p.offset; onProgress({ sent: offset, total: st.size, percent: Math.floor((offset / st.size) * 100) }); continue; }
          if (p.gone || p.fatal) r = p;
          else continue; // the question failed too: wait and ask again
        }
        if (r.gone) {
          dropSession(epId);
          if (restarted) return fail('UPLOAD_EXPIRED', 'YouTube dropped the upload twice. Try again later.', { retry: true });
          restarted = true;
          const started = await startSession(file, st.size, body);
          if (!started.ok) return started;
          s = { url: started.url, size: st.size, mtimeMs: st.mtimeMs, startedAt: now(), publishAt };
          keepSession(epId, s); offset = 0;
          log('yt-upload', { step: 'session-restarted' });
          continue;
        }
        if (r.fatal) { dropSession(epId); log('yt-upload', { step: 'upload-refused', code: r.fatal.code }); return noteApiError(r.fatal); }
        if (r.done) { finished = r.json; break; }
        if (r.offset != null) { offset = r.offset; retries = 0; }
        onProgress({ sent: offset, total: st.size, percent: Math.floor((offset / st.size) * 100) });
      }
      const video = finished || {};
      const videoId = video.id;
      if (!videoId) { dropSession(epId); return fail('API_ERROR', 'YouTube finished the upload but sent no video ID back. Check YouTube Studio before trying again.'); }
      dropSession(epId);
      disk.done[epId] = { videoId, at: new Date(now()).toISOString() };
      save();
      onProgress({ sent: st.size, total: st.size, percent: 100 });
      log('yt-upload', { step: 'uploaded', bytes: st.size, scheduled: !!publishAt });

      const warnings = [];
      // unverified Google Cloud apps: YouTube locks the upload as private whatever was asked
      const vs = video.status || {};
      if ((publishAt && !vs.publishAt && vs.privacyStatus === 'private') || (privacy !== 'private' && vs.privacyStatus === 'private')) {
        warnings.push({ code: 'LOCKED_PRIVATE', message: 'YouTube kept this video private: Google has not audited your Google Cloud app yet, so YouTube locks its uploads to private (it will not publish at the scheduled time). Publish it yourself in YouTube Studio, or ask Google for the API audit (YouTube API Services — Audit and Quota Extension form) to lift this.' });
      }
      // the thumbnail and the playlist: yt-pipeline calls setThumbnail / addToPlaylist itself; { extras: true } does both here
      if (opts.extras && ep.files && ep.files.thumbnail) {
        const th = await setThumbnail(videoId, ep.files.thumbnail);
        if (!th.ok) warnings.push({ code: th.code, message: `The video is up, but the thumbnail was not set: ${th.message}` });
      }
      if (opts.extras && ep.meta && ep.meta.playlist) {
        const pl = await addToPlaylist(videoId, ep.meta.playlist);
        if (!pl.ok) warnings.push({ code: pl.code, message: `The video is up, but it was not added to the playlist: ${pl.message}` });
      }
      const url = `https://youtu.be/${videoId}`;
      const scheduled = !!publishAt && !warnings.some((w) => w.code === 'LOCKED_PRIVATE');
      return {
        ok: true, video_id: videoId, url, privacy: vs.privacyStatus || privacy, publish_at: publishAt, scheduled, warnings, quota: quota(),
        private_only: warnings.some((w) => w.code === 'LOCKED_PRIVATE'),
        message: scheduled ? `Uploaded. YouTube will publish it on ${localTime(Date.parse(publishAt))}.` : `Uploaded as ${vs.privacyStatus || privacy}.`,
      };
    } finally { uploading.delete(epId); }
  }

  async function setThumbnail(videoId, file) {
    if (!videoId) return fail('BAD_VIDEO_ID', 'No video was given for the thumbnail.');
    let buf;
    try { buf = fs.readFileSync(file); } catch (_) { return fail('NO_THUMBNAIL', 'The thumbnail picture is missing — make the thumbnail again.'); }
    if (buf.length > MAX_THUMB_BYTES) return fail('THUMB_TOO_BIG', `The thumbnail is ${(buf.length / 1048576).toFixed(1)} MB; YouTube takes at most 2 MB. Make it again (it is saved as a smaller JPEG).`);
    const type = buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png' : 'image/jpeg';
    const r = await api('POST', `${E.upload}/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`, { body: buf, raw: true, headers: { 'Content-Type': type, 'Content-Length': String(buf.length) }, call: 'thumbnails.set', what: 'thumbnail' });
    if (!r.ok) return r;
    log('yt-upload', { step: 'thumbnail-set', bytes: buf.length });
    return { ok: true };
  }

  const playlistCache = new Map(); // name (lower case) -> id
  async function playlistIdFor(p, create) {
    const s = String(p || '').trim();
    if (!s) return fail('PLAYLIST', 'No playlist was given.');
    if (/^(PL|UU|FL|OL|LL)[\w-]{10,}$/.test(s)) return { ok: true, id: s };
    const key = s.toLowerCase();
    if (playlistCache.has(key)) return { ok: true, id: playlistCache.get(key) };
    let pageToken = '';
    for (let page = 0; page < 5; page++) {
      const r = await api('GET', `${E.api}/playlists?part=snippet&mine=true&maxResults=50${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, { call: 'playlists.list' });
      if (!r.ok) return r;
      for (const it of (r.json && r.json.items) || []) playlistCache.set(String((it.snippet && it.snippet.title) || '').toLowerCase(), it.id);
      if (playlistCache.has(key)) return { ok: true, id: playlistCache.get(key) };
      pageToken = r.json && r.json.nextPageToken;
      if (!pageToken) break;
    }
    if (!create) return fail('PLAYLIST', `There is no playlist called “${s.slice(0, 80)}” on the channel.`);
    const c = await api('POST', `${E.api}/playlists?part=snippet,status`, { body: { snippet: { title: s.slice(0, 150) }, status: { privacyStatus: 'public' } }, call: 'playlists.insert' });
    if (!c.ok) return c;
    playlistCache.set(key, c.json.id);
    log('yt-upload', { step: 'playlist-created' });
    return { ok: true, id: c.json.id, created: true };
  }
  /** Add a video to a playlist (an ID, or a name — a missing one is made, public). */
  async function addToPlaylist(videoId, playlist, opts = {}) {
    if (!videoId) return fail('BAD_VIDEO_ID', 'No video was given for the playlist.');
    const pl = await playlistIdFor(playlist, opts.create !== false);
    if (!pl.ok) return pl;
    const r = await api('POST', `${E.api}/playlistItems?part=snippet`, { body: { snippet: { playlistId: pl.id, resourceId: { kind: 'youtube#video', videoId } } }, call: 'playlistItems.insert' });
    if (!r.ok) return r;
    log('yt-upload', { step: 'playlist-added', created: !!pl.created });
    return { ok: true, playlist_id: pl.id, created: !!pl.created };
  }

  /** The scopes Google granted to the saved connection ([] when not connected; an older connection may lack a newer
   *  one → reconnect once). */
  function grantedScopes() { return mem.tokens ? String(mem.tokens.scope || '').split(/\s+/).filter(Boolean) : []; }
  /**
   * One signed call for the other yt-*.js parts, with the same token refresh, quota count and plain errors. Two forms:
   *  · request(method, url, { body?, headers?, raw?, call?, what? }) — a full YouTube address (📈 yt-analytics.js,
   *    🌍 yt-lang.js); `call` names the Data API method for the quota count (omit it for the Analytics API, which has
   *    its own quota); `raw` + `headers` send a ready body (a multipart caption upload). → { ok, status, json }
   *  · request(method, resource, { query?, body?, call }) — a Data API resource ('commentThreads' | 'comments' …,
   *    💬 yt-engage.js), query = { part, … }. → { ok, json }
   *  Failures: { ok:false, code, message, … } in plain words.
   */
  async function request(method, target, opts = {}) {
    const t = String(target || '');
    if (/^https?:/i.test(t)) {
      if (!(t.startsWith(E.api) || t.startsWith(E.analytics) || t.startsWith(E.upload))) return fail('BAD_URL', 'Only YouTube addresses are allowed.');
      const cost = opts.call ? COST[opts.call] || 1 : 0;
      if (cost) { const q = quota(); if (q.left < cost) return fail('QUOTA_EXCEEDED', `Today's YouTube allowance is used up (${q.used} of ${q.limit} units). It starts again at midnight Pacific time.`, { retry: true, retryAt: q.resetsAt }); }
      return api(method, t, { body: opts.body, headers: opts.headers, raw: opts.raw, call: opts.call, what: opts.what });
    }
    if (!/^[a-zA-Z]{3,40}(?:\/[a-zA-Z]{3,40})?$/.test(t)) return fail('BAD_REQUEST', 'That YouTube call is not known.');
    if (!configured()) return notConfigured();
    if (!mem.tokens) return fail('NOT_CONNECTED', 'YouTube is not connected yet. Press 🔗 Connect YouTube.', { reconnect: true });
    const { query, body, call } = opts;
    const cost = COST[call] || 1;
    const q = quota();
    if (q.exhausted || q.left < cost) return fail('QUOTA_EXCEEDED', `Today's YouTube allowance is used up (${q.used} of ${q.limit} units). It starts again at midnight Pacific time (${q.resetsAtLocal} your time).`, { retry: true, retryAt: q.resetsAt });
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query || {})) if (v != null && v !== '') qs.set(k, String(v));
    const r = await api(String(method || 'GET').toUpperCase(), `${E.api}/${t}${qs.toString() ? `?${qs}` : ''}`, { body, call });
    return r.ok ? { ok: true, json: r.json } : r;
  }
  /** ♻ View / like / comment counts of the user's own videos (videos.list part=statistics: 1 unit per 50 ids). */
  async function videoStats(ids) {
    const list = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter((x) => /^[A-Za-z0-9_-]{6,20}$/.test(x)))].slice(0, 200);
    if (!list.length) return { ok: true, stats: {} };
    const stats = {};
    for (let i = 0; i < list.length; i += 50) {
      const r = await api('GET', `${E.api}/videos?part=statistics&id=${list.slice(i, i + 50).join(',')}&maxResults=50`, { call: 'videos.list' });
      if (!r.ok) return r;
      for (const it of (r.json && r.json.items) || []) { const st = it.statistics || {}; stats[it.id] = { views: Number(st.viewCount) || 0, likes: Number(st.likeCount) || 0, comments: Number(st.commentCount) || 0 }; }
    }
    log('yt-upload', { step: 'stats', videos: Object.keys(stats).length });
    return { ok: true, stats };
  }

  return {
    setClient, connect, cancelConnect, status, disconnect, upload, setThumbnail, addToPlaylist, quota, setQuotaLimit, videoStats,
    exportOnly, isConnected: () => !!mem.tokens, isConfigured: configured,
    request, grantedScopes, hasScope: (s) => grantedScopes().some((g) => g === s || g.endsWith(`/${s}`)), endpoints: E,
    channel: () => (mem.tokens ? disk.channel || null : null),
  };
}

// ---------------------------------------------------------------------------------------------- export only
function slugOf(s) {
  return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'episode';
}
/** No OAuth client: save the MP4, the thumbnail, the metadata and plain upload steps in `dir` for a manual upload. */
function exportOnly(episode, dir) {
  const ep = episode || {};
  const video = ep.files && ep.files.video;
  if (!video || !fs.existsSync(video)) return fail('NO_VIDEO', 'The finished video file for this episode is missing — make the video (Assemble) again.');
  if (!dir) return fail('NO_FOLDER', 'No folder was given for the export.');
  const meta = cleanMeta(ep.meta);
  if (meta.error) return meta.error;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const base = `${(ep.publish_at && !Number.isNaN(Date.parse(ep.publish_at)) ? `${new Date(ep.publish_at).toISOString().slice(0, 10)}-` : '')}${slugOf(meta.snippet.title)}`;
    const out = { video: path.join(dir, `${base}${path.extname(video) || '.mp4'}`) };
    fs.copyFileSync(video, out.video);
    const thumb = ep.files && ep.files.thumbnail;
    if (thumb && fs.existsSync(thumb)) { out.thumbnail = path.join(dir, `${base}-thumbnail${path.extname(thumb) || '.jpg'}`); fs.copyFileSync(thumb, out.thumbnail); }
    const cat = Number(meta.snippet.categoryId);
    const data = {
      title: meta.snippet.title, description: meta.snippet.description, tags: meta.snippet.tags,
      category: { id: cat, name: CATEGORY_NAME[cat] || String(cat) }, language: meta.snippet.defaultLanguage || null,
      madeForKids: meta.madeForKids, alteredOrSyntheticContent: meta.syntheticMedia, playlist: (ep.meta && ep.meta.playlist) || null,
      publishAt: ep.publish_at || null, visibility: ep.publish_at ? 'Schedule' : 'Private',
      files: { video: path.basename(out.video), thumbnail: out.thumbnail ? path.basename(out.thumbnail) : null }, episode: ep.id || null,
    };
    out.metadata = path.join(dir, `${base}.youtube.json`);
    fs.writeFileSync(out.metadata, JSON.stringify(data, null, 2));
    const when = ep.publish_at ? new Date(ep.publish_at) : null;
    const help = [
      `Upload "${meta.snippet.title}" to YouTube by hand`,
      '',
      '1. Open studio.youtube.com and press CREATE → Upload videos.',
      `2. Choose the video: ${path.basename(out.video)}`,
      '3. Title, description and tags: copy them from the .youtube.json file next to it.',
      out.thumbnail ? `4. Thumbnail: Upload thumbnail → ${path.basename(out.thumbnail)}` : '4. Thumbnail: (none was made for this episode)',
      `5. Audience: ${meta.madeForKids ? '"Yes, it\'s made for kids"' : '"No, it\'s not made for kids"'}`,
      `6. Show more → Altered content: ${meta.syntheticMedia ? '"Yes" (this video uses realistic AI-made pictures or voice)' : '"No"'}`,
      `7. Category: ${data.category.name}${data.playlist ? ` · Playlist: ${data.playlist}` : ''}`,
      when ? `8. Visibility → Schedule: ${when.toLocaleString()}` : '8. Visibility: Private (or Public when you are ready)',
      '',
      'To upload automatically instead: 📺 YouTube tab → Connect, paste your own Google Cloud OAuth client (Desktop app), press 🔗 Connect YouTube.',
    ].join('\n');
    out.help = path.join(dir, `${base}-how-to-upload.txt`);
    fs.writeFileSync(out.help, help);
    return { ok: true, dir, files: out, message: `Saved for a manual upload in ${dir}.` };
  } catch (e) {
    return fail('EXPORT_FAILED', `Could not save the export (${(e && e.code) || 'error'}). Check there is free space and the folder can be written.`);
  }
}

module.exports = {
  createYouTubeClient, exportOnly, COST, SCOPES, COMMENT_SCOPE, DEFAULT_DAILY_QUOTA, GOOGLE,
  _internal: { pacificDay, nextPacificMidnight, cleanMeta, categoryId, explainApiError, pkcePair, slugOf },
};
