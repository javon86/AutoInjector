'use strict';
/*
 * phone-push.js — 📱 real push notifications to the phone app (Web Push), so "an episode is ready" reaches the phone
 * even when the app is closed. Pure Node `crypto` + `fetch`, no extra packages:
 *   • VAPID (RFC 8292): the PC signs a short ES256 token for the phone's push service;
 *   • message encryption (RFC 8291, "aes128gcm" / RFC 8188): only the phone can read the notification — the push
 *     service (Google / Mozilla / Apple / Microsoft) carries it without seeing it.
 *
 * Honest limits (the phone app says so): browsers allow push only on an https page — the phone app's 🔒 secure link
 * (Tailscale) — after you allow notifications; on an iPhone only once the app is added to the Home Screen (iOS 16.4+).
 * On the plain Wi-Fi link the app shows the same alerts (🔔, a buzz) while it is open.
 *
 * Secrets: the VAPID private key and each phone's subscription (its push address and keys) are sealed with
 * secret-store.js (the OS keychain) in one file; where nothing can be sealed they live in memory until the app
 * closes. Logs: counts and HTTP status codes only — never an address or a key.
 *
 *   createPhonePush({ file, secrets, fetch, log, now, subject })
 *     .publicKey()                       the VAPID public key (base64url) the phone subscribes with
 *     .subscribe(sub, { agent })         sub = PushSubscription.toJSON(): { endpoint, keys: { p256dh, auth } }
 *     .unsubscribe(endpoint) · .count() · .saved()
 *     .send({ title, body, tag, url })   → { ok, sent, failed, removed }
 *   encrypt(payload, uaPublic, authSecret, { asKeys?, salt? })   (exported for the tests)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Only the browsers' own push services (never an address a page could pick to make the PC call somewhere else).
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
const RECORD_SIZE = 4096;
const MAX_PAYLOAD = 3000; // push services take about 4 KB
const MAX_SUBS = 10;

const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

/** A P-256 key pair as raw bytes: { publicKey: 65 bytes (uncompressed), privateKey: 32 bytes }. */
function newKeys() {
  const ec = crypto.createECDH('prime256v1');
  ec.generateKeys();
  return { publicKey: ec.getPublicKey(), privateKey: ec.getPrivateKey() };
}
function ecdh(privateKey) { const ec = crypto.createECDH('prime256v1'); ec.setPrivateKey(privateKey); return ec; }

/** RFC 8291 §3.4 + RFC 8188: one record, aes128gcm. → the request body. */
function encrypt(payload, uaPublic, authSecret, opts = {}) {
  const plain = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  if (!Buffer.isBuffer(uaPublic) || uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('BAD_UA_KEY');
  if (!Buffer.isBuffer(authSecret) || authSecret.length < 16) throw new Error('BAD_AUTH');
  const as = opts.asKeys || newKeys();
  const ec = ecdh(as.privateKey);
  const asPublic = ec.getPublicKey();
  const shared = ec.computeSecret(uaPublic);
  const salt = opts.salt || crypto.randomBytes(16);
  const prkKey = hmac(authSecret, shared);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'latin1'), uaPublic, asPublic]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'latin1')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'latin1')).subarray(0, 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** RFC 8292: "vapid t=<ES256 JWT>, k=<public key>" for one push service (its origin is the audience). */
function vapidHeader(endpoint, keys, nowMs, subject) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: subject }));
  const jwk = { kty: 'EC', crv: 'P-256', d: b64u(keys.privateKey), x: b64u(keys.publicKey.subarray(1, 33)), y: b64u(keys.publicKey.subarray(33, 65)) };
  const key = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${b64u(keys.publicKey)}`;
}

/** A subscription the phone sent → a clean one, or { error }. */
function checkSubscription(sub) {
  const s = sub && typeof sub === 'object' ? sub : {};
  let u;
  try { u = new URL(String(s.endpoint || '')); } catch (_) { return { error: 'BAD_ENDPOINT' }; }
  if (u.protocol !== 'https:' || !PUSH_HOSTS.some((re) => re.test(u.hostname)) || String(s.endpoint).length > 1000) return { error: 'NOT_A_PUSH_SERVICE' };
  const k = s.keys || {};
  const p256dh = unb64u(k.p256dh);
  const auth = unb64u(k.auth);
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length < 16 || auth.length > 64) return { error: 'BAD_KEYS' };
  try { ecdh(newKeys().privateKey).computeSecret(p256dh); } catch (_) { return { error: 'BAD_KEYS' }; } // a point on the curve
  return { endpoint: u.href, keys: { p256dh: b64u(p256dh), auth: b64u(auth) } };
}

function createPhonePush(o = {}) {
  const log = o.log || (() => {});
  const now = o.now || (() => Date.now());
  const doFetch = o.fetch || ((...a) => globalThis.fetch(...a));
  const secrets = o.secrets || null;
  const subject = o.subject || 'mailto:autoinjector@example.com';
  const canSeal = () => { try { return !!(secrets && secrets.available()); } catch (_) { return false; } };
  let state = null; // { privateKey (b64u), publicKey (b64u), subs: [{ endpoint, keys, agent, added_at }] }

  function load() {
    if (state) return state;
    let v = null;
    try {
      const raw = o.file && fs.existsSync(o.file) ? JSON.parse(fs.readFileSync(o.file, 'utf8')) : null;
      if (raw && raw.sealed && canSeal()) v = JSON.parse(secrets.open(raw.sealed) || 'null');
    } catch (_) { v = null; log('phone-push', { step: 'state-unreadable' }); }
    if (!v || !v.privateKey || !v.publicKey) { const k = newKeys(); v = { privateKey: b64u(k.privateKey), publicKey: b64u(k.publicKey), subs: [] }; state = v; save(); }
    state = v;
    state.subs = Array.isArray(state.subs) ? state.subs : [];
    return state;
  }
  function save() {
    if (!o.file || !canSeal()) return false; // nothing secret is ever written readable: memory only then
    try {
      const sealed = secrets.seal(JSON.stringify(state));
      if (!sealed) return false;
      fs.mkdirSync(path.dirname(o.file), { recursive: true });
      const tmp = `${o.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ sealed }), { mode: 0o600 });
      fs.renameSync(tmp, o.file);
      return true;
    } catch (e) { log('phone-push', { step: 'save-failed', code: e && e.code }); return false; }
  }
  const keys = () => { const s = load(); return { privateKey: unb64u(s.privateKey), publicKey: unb64u(s.publicKey) }; };

  function subscribe(sub, meta = {}) {
    const c = checkSubscription(sub);
    if (c.error) return { ok: false, error: c.error, words: c.error === 'NOT_A_PUSH_SERVICE' ? 'That is not a browser push service address.' : 'The phone sent an odd subscription — reload the app and try again.' };
    const s = load();
    s.subs = s.subs.filter((x) => x.endpoint !== c.endpoint);
    s.subs.push(Object.assign(c, { agent: String(meta.agent || '').slice(0, 60), added_at: new Date(now()).toISOString() }));
    if (s.subs.length > MAX_SUBS) s.subs = s.subs.slice(-MAX_SUBS);
    const saved = save();
    log('phone-push', { step: 'subscribed', count: s.subs.length, saved });
    return { ok: true, count: s.subs.length, saved, words: saved ? 'This phone gets a notification when an episode is ready.' : 'This phone gets notifications until AutoInjector closes (this PC cannot lock the key away safely).' };
  }
  function unsubscribe(endpoint) {
    const s = load();
    const before = s.subs.length;
    s.subs = s.subs.filter((x) => x.endpoint !== String(endpoint || ''));
    if (s.subs.length !== before) save();
    return { ok: true, removed: before - s.subs.length, count: s.subs.length };
  }

  async function sendOne(sub, body, ttl, urgency) {
    let enc;
    try { enc = encrypt(body, unb64u(sub.keys.p256dh), unb64u(sub.keys.auth)); } catch (_) { return { gone: true, status: 0 }; }
    let res;
    try {
      res = await doFetch(sub.endpoint, { method: 'POST', redirect: 'manual', headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: urgency, Authorization: vapidHeader(sub.endpoint, keys(), now(), subject) }, body: enc });
    } catch (_) { return { ok: false, status: 0 }; }
    if (res.status === 404 || res.status === 410) return { gone: true, status: res.status }; // the phone unsubscribed / the app was removed
    return { ok: res.status >= 200 && res.status < 300, status: res.status };
  }
  /** One notification to every subscribed phone. */
  async function send(msg = {}) {
    const s = load();
    if (!s.subs.length) return { ok: true, sent: 0, failed: 0, removed: 0 };
    const payload = JSON.stringify({ title: String(msg.title || 'AutoInjector').slice(0, 120), body: String(msg.body || '').slice(0, 400), tag: String(msg.tag || '').slice(0, 80), url: /^\/[\w\-/#?=&.]*$/.test(String(msg.url || '')) ? msg.url : '/' });
    const body = Buffer.from(payload.length > MAX_PAYLOAD ? payload.slice(0, MAX_PAYLOAD) : payload, 'utf8');
    let sent = 0, failed = 0;
    const gone = [];
    const statuses = [];
    for (const sub of s.subs.slice()) {
      const r = await sendOne(sub, body, Number(msg.ttl) || 24 * 3600, msg.urgency || 'normal');
      statuses.push(r.status);
      if (r.gone) gone.push(sub.endpoint); else if (r.ok) sent++; else failed++;
    }
    if (gone.length) { s.subs = s.subs.filter((x) => !gone.includes(x.endpoint)); save(); }
    log('phone-push', { step: 'sent', sent, failed, removed: gone.length, statuses: statuses.slice(0, 10) });
    return { ok: failed === 0, sent, failed, removed: gone.length };
  }

  return { publicKey: () => load().publicKey, subscribe, unsubscribe, send, count: () => load().subs.length, saved: canSeal };
}

module.exports = { createPhonePush, encrypt, vapidHeader, checkSubscription, newKeys, b64u, unb64u, PUSH_HOSTS };
