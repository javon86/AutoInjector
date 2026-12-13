'use strict';
// phone-server.js — 📱 the phone app's own little web server (Node's http, no extra packages).
//
// Separate from the service bridge on purpose: the bridge can run code and tools for local programs and stays on
// this PC only (127.0.0.1). This server is the ONLY thing a phone on the Wi-Fi can reach, and it can only do the
// phone's few things (phone-core.js). It is off until you turn it on in the 📱 Phone window.
//
//   GET  /                         the phone app (a page; no key needed to load it — it carries the key itself)
//   GET  /phone-app.js, /phone-app.css, /manifest.webmanifest, /icon.svg
//   — everything below needs the pairing key (Authorization: Bearer <key>) —
//   GET  /api/state                AIs, the book card, alerts, Alfred on/off, the PC's name
//   GET  /api/chat                 the conversation with the AIs
//   POST /api/chat {text, to?}     send to the AIs (to: ["claude", …]; none = every AI that is on)
//   POST /api/stop                 ⏹ stop the AIs
//   POST /api/book/pause | /api/book/continue
//   POST /api/book/answer {action, confirm?}
//   GET  /api/book/chapters        the written chapters; GET /api/book/chapters/<n> one chapter's text
//   GET  /api/alfred · POST /api/alfred {text}
//   POST /api/alerts/seen {id|"all"}
//   🖥 the whole control panel (phone-pc.js):
//   GET  /pc/ · /pc/<script>.js    the PC's own control panel page and its scripts (code only, no key needed)
//   POST /api/ipc {channel, args}  one of the panel's own actions (only the channels its preload.js uses)
//   GET  /api/ipc/events?since=n&wait=ms   the panel's live updates (long-poll)
//   GET  /api/akowe/link           📚 the book app (Akọwe) on the phone: its address + a cookie the book door checks
//   📺 YouTube (yt-phone.js): GET /api/yt (queue + dashboard) · GET /api/yt/episode/<id> · POST /api/yt/action
//   GET  /ytmedia/<id>/<video|thumb>?e=&s=   an episode's video / thumbnail (a signed link, no key: <video> can't send it)
//   🧑‍🎨 Avatars (av-phone.js): GET /api/av · GET /api/av/avatar/<id> · POST /api/av/render · GET /api/av/job/<id>
//   🎛️ Studio (st-phone.js): GET /api/st · GET /api/st/project/<id> · POST /api/st/action
//   GET  /avmedia/<id>/<ref|render>/<n>?e=&s=   an avatar's picture (a signed link, no key: <img> can't send it)
//   🔔 push (phone-push.js): GET /api/push/key · POST /api/push/subscribe {subscription} · POST /api/push/unsubscribe {endpoint}

const http = require('http');
const core = require('./phone-core');

const MAX_BODY = 32 * 1024;
const MAX_IPC_BODY = 4 * 1024 * 1024; // a panel action may carry a long prompt or a picture's settings

function createPhoneServer(deps) {
  const d = deps || {};
  const now = d.now || (() => Date.now());
  const log = d.log || (() => {});
  const files = d.files || {}; // { '/': {type, body}, ... }
  const guard = core.createGuard();
  const phones = new Map(); // ip → { ip, agent, lastSeen }
  let server = null;
  let info = null;

  const SEC = {
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  };
  // the control panel page: its own scripts (same origin), the AIs' pictures it shows (data:, blob:, the PC's https
  // previews) — still no other site's scripts, and never inside another site's frame
  const PC_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'none'";
  const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

  function send(res, code, body, headers) {
    const isBuf = Buffer.isBuffer(body);
    const data = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, SEC, headers || {}));
    res.end(data);
  }
  const fail = (res, code, error, words) => send(res, code, { ok: false, error, words });

  function readBody(req, limit = MAX_BODY) {
    return new Promise((resolve) => {
      const chunks = [];
      let size = 0;
      let over = false;
      req.on('data', (c) => { if (over) return; size += c.length; if (size > limit) { over = true; resolve({ tooBig: true }); return; } chunks.push(c); });
      req.on('end', () => { if (over) return; const raw = Buffer.concat(chunks).toString('utf8'); if (!raw.trim()) { resolve({ body: {} }); return; } try { resolve({ body: JSON.parse(raw) }); } catch (_) { resolve({ bad: true }); } });
      req.on('error', () => resolve({ bad: true }));
    });
  }

  function ipOf(req) { return String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, ''); }

  // A page the phone app served posts back to the same host; a random website on the phone must not.
  // 🌍 Through Tailscale's secure link (`tailscale serve`) the page is https://<pc>.<tailnet>.ts.net and the request
  // arrives from Tailscale on this PC: that one name (this PC's own) is trusted too.
  function originOk(req) {
    const o = req.headers.origin;
    if (!o) return true;
    let u;
    try { u = new URL(o); } catch (_) { return false; }
    if (u.host === String(req.headers.host || '')) return true;
    let trusted = [];
    try { trusted = (d.trustedHosts && d.trustedHosts()) || []; } catch (_) { trusted = []; }
    return u.protocol === 'https:' && trusted.includes(u.hostname.toLowerCase());
  }

  async function api(req, res, path) {
    const ip = ipOf(req);
    const t = now();
    if (guard.blocked(ip, t)) return fail(res, 429, 'TOO_MANY_TRIES', 'Too many wrong keys — wait a minute.');
    const h = String(req.headers.authorization || '');
    const key = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (!core.sameToken(key, d.token && d.token())) { guard.fail(ip, t); return fail(res, 401, 'NOT_PAIRED', 'This phone is not paired. Scan the code in AutoInjector\'s 📱 Phone window again.'); }
    guard.ok(ip);
    phones.set(ip, { ip, agent: String(req.headers['user-agent'] || '').slice(0, 160), lastSeen: t });
    if (req.method === 'POST' && !originOk(req)) return fail(res, 403, 'FOREIGN_PAGE', 'Only the phone app itself may do that.');
    let body = {};
    if (req.method === 'POST') {
      const b = await readBody(req, path === '/api/ipc' ? MAX_IPC_BODY : MAX_BODY);
      if (b.tooBig) return fail(res, 413, 'TOO_BIG', 'That is too long.');
      if (b.bad || !b.body || typeof b.body !== 'object' || Array.isArray(b.body)) return fail(res, 400, 'BAD_REQUEST', 'The phone sent something odd — reload the app.');
      body = b.body;
    }
    const call = async (fn, ...a) => { try { return await fn(...a); } catch (e) { log('phone-error', { path, error: String((e && e.message) || e).slice(0, 200) }); return { ok: false, error: 'PC_ERROR', words: 'The PC hit a problem doing that — try again.' }; } };
    const m = req.method;
    const out = (r) => send(res, 200, r == null ? { ok: false, error: 'PC_ERROR', words: 'No answer from the PC.' } : r);
    if (m === 'GET' && path === '/api/state') return out(await call(d.state));
    if (m === 'GET' && path === '/api/chat') return out(await call(d.chat));
    if (m === 'POST' && path === '/api/chat') {
      const text = String(body.text || '').trim();
      if (!text) return fail(res, 400, 'EMPTY', 'Write the message first.');
      if (text.length > 8000) return fail(res, 400, 'TOO_LONG', 'Keep it under 8,000 characters.');
      return out(await call(d.send, { text, to: Array.isArray(body.to) ? body.to.map(String) : [] }));
    }
    if (m === 'POST' && path === '/api/stop') return out(await call(d.stop));
    if (m === 'POST' && path === '/api/book/pause') return out(await call(d.bookPause));
    if (m === 'POST' && path === '/api/book/continue') return out(await call(d.bookAnswer, 'resume', false));
    if (m === 'POST' && path === '/api/book/answer') return out(await call(d.bookAnswer, String(body.action || ''), body.confirm === true));
    if (m === 'GET' && path === '/api/book/chapters') return out(await call(d.chapters));
    const ch = /^\/api\/book\/chapters\/(\d{1,4})$/.exec(path);
    if (m === 'GET' && ch) return out(await call(d.chapter, Number(ch[1])));
    if (m === 'GET' && path === '/api/alfred') return out(await call(d.alfred));
    if (m === 'POST' && path === '/api/alfred') {
      const text = String(body.text || '').trim();
      if (!text) return fail(res, 400, 'EMPTY', 'Write the message first.');
      if (text.length > 6000) return fail(res, 400, 'TOO_LONG', 'Keep it under 6,000 characters.');
      return out(await call(d.alfredAsk, text));
    }
    if (m === 'POST' && path === '/api/alerts/seen') return out(await call(d.alertsSeen, String(body.id || '')));
    // 🖥 the whole control panel: the same actions the Windows panel has (phone-pc.js)
    if (m === 'POST' && path === '/api/ipc') {
      if (!d.ipc) return fail(res, 404, 'NOT_HERE', 'This PC has no full controls for the phone.');
      const channel = String(body.channel || '');
      const args = Array.isArray(body.args) ? body.args : [];
      return out(await call(d.ipc, channel, args));
    }
    if (m === 'GET' && path === '/api/ipc/events') {
      if (!d.ipcEvents) return fail(res, 404, 'NOT_HERE', 'This PC has no full controls for the phone.');
      const q = new URL(req.url, 'http://phone').searchParams;
      return out(await call(d.ipcEvents, Number(q.get('since')) || 0, Math.min(25000, Number(q.get('wait')) || 0)));
    }
    if (m === 'GET' && path === '/api/akowe/link') {
      if (!d.akoweLink) return fail(res, 404, 'NOT_HERE', 'The book app is not on this PC.');
      const r = await call(d.akoweLink, String(req.headers.host || ''));
      if (r && r.ok && r.cookie) {
        const { cookie, ...rest } = r;
        return send(res, 200, rest, { 'Set-Cookie': `${cookie.name}=${cookie.value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${cookie.secure ? '; Secure' : ''}` });
      }
      return out(r);
    }
    // 📺 the YouTube channel (yt-phone.js) and 🔔 push notifications (phone-push.js)
    if (path === '/api/yt' || path.startsWith('/api/yt/') || path.startsWith('/api/push/')) {
      const y = path.startsWith('/api/push/') ? d.push : d.yt;
      if (!y) return fail(res, 404, 'NOT_HERE', path.startsWith('/api/push/') ? 'Notifications aren\'t set up on this PC.' : 'YouTube isn\'t on this PC.');
      if (m === 'GET' && path === '/api/yt') return out(await call(y.view));
      const ye = /^\/api\/yt\/episode\/(ep-[a-z0-9-]{4,60})$/.exec(path);
      if (m === 'GET' && ye) return out(await call(y.episode, ye[1]));
      if (m === 'POST' && path === '/api/yt/action') return out(await call(y.act, body));
      if (m === 'GET' && path === '/api/push/key') return out({ ok: true, key: y.publicKey(), phones: y.count() });
      if (m === 'POST' && path === '/api/push/subscribe') return out(await call(y.subscribe, body.subscription, { agent: String(req.headers['user-agent'] || '').slice(0, 60) }));
      if (m === 'POST' && path === '/api/push/unsubscribe') return out(await call(y.unsubscribe, String(body.endpoint || '')));
    }
    // 🧑‍🎨 the avatars (av-phone.js)
    if (path === '/api/av' || path.startsWith('/api/av/')) {
      const a = d.av;
      if (!a) return fail(res, 404, 'NOT_HERE', 'Avatars aren\'t on this PC.');
      if (m === 'GET' && path === '/api/av') return out(await call(a.view));
      const aa = /^\/api\/av\/avatar\/([A-Za-z0-9_-]{1,80})$/.exec(path);
      if (m === 'GET' && aa) return out(await call(a.avatar, aa[1]));
      const aj = /^\/api\/av\/job\/([A-Za-z0-9_-]{1,80})$/.exec(path);
      if (m === 'GET' && aj) return out(await call(a.job, aj[1]));
      if (m === 'POST' && path === '/api/av/render') return out(await call(a.render, body));
    }
    // 🎬 the Studio (st-phone.js)
    if (path === '/api/st' || path.startsWith('/api/st/')) {
      const s = d.st;
      if (!s) return fail(res, 404, 'NOT_HERE', 'The Studio isn\'t on this PC.');
      if (m === 'GET' && path === '/api/st') return out(await call(s.view));
      const sp = /^\/api\/st\/project\/(st-[a-z0-9]{4,40})$/.exec(path);
      if (m === 'GET' && sp) return out(await call(s.project, sp[1]));
      if (m === 'POST' && path === '/api/st/action') return out(await call(s.act, body));
    }
    return fail(res, 404, 'NOT_FOUND', 'The phone app asked for something this PC does not have — update both.');
  }

  async function handle(req, res) {
    let path = '/';
    try { path = new URL(req.url, 'http://phone').pathname; } catch (_) { return fail(res, 400, 'BAD_REQUEST', 'Bad address.'); }
    if (req.method === 'OPTIONS') return send(res, 204, '', { 'Content-Type': 'text/plain' });
    if (path.startsWith('/api/')) return api(req, res, path);
    // 📺 an episode's video / thumbnail for the phone's player: a signed, short-lived link (yt-phone.js checks it)
    if (path.startsWith('/ytmedia/') && d.ytMedia && (req.method === 'GET' || req.method === 'HEAD')) return d.ytMedia(req, res, path, new URL(req.url, 'http://phone').searchParams);
    // 🧑‍🎨 an avatar's picture: a signed, short-lived link (av-phone.js checks it)
    if (path.startsWith('/avmedia/') && d.avMedia && (req.method === 'GET' || req.method === 'HEAD')) return d.avMedia(req, res, path, new URL(req.url, 'http://phone').searchParams);
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'NOT_ALLOWED', 'Not allowed.');
    if (path === '/pc' || path.startsWith('/pc/')) {
      if (path === '/pc') return send(res, 302, '', { Location: '/pc/', 'Content-Type': 'text/plain' });
      const pf = d.pcFile ? d.pcFile(path.slice(4) || '') : null; // '' = the page
      if (!pf || pf.body == null) return fail(res, 404, 'NOT_FOUND', 'Not here.');
      return send(res, 200, pf.body, Object.assign({ 'Content-Type': pf.type, 'Cache-Control': 'no-cache' },
        pf.type.startsWith('text/html') ? { 'Content-Security-Policy': PC_CSP } : {}));
    }
    const f = files[path === '/index.html' ? '/' : path];
    if (!f) return fail(res, 404, 'NOT_FOUND', 'Not here.');
    const body = typeof f.body === 'function' ? f.body() : f.body;
    if (body == null) return fail(res, 404, 'NOT_FOUND', 'Not here.');
    return send(res, 200, body, Object.assign({ 'Content-Type': f.type, 'Cache-Control': 'no-cache' }, f.type.startsWith('text/html') ? { 'Content-Security-Policy': CSP } : {}));
  }

  return {
    start({ port, host } = {}) {
      return new Promise((resolve) => {
        if (server) { resolve({ ok: true, port: info.port, host: info.host, already: true }); return; }
        const s = http.createServer((req, res) => { handle(req, res).catch((e) => { try { fail(res, 500, 'PC_ERROR', 'The PC hit a problem.'); } catch (_) { /* closed */ } log('phone-error', { error: String(e).slice(0, 200) }); }); });
        s.headersTimeout = 20000;
        s.requestTimeout = 60000;
        s.keepAliveTimeout = 5000;
        s.once('error', (e) => { resolve({ ok: false, error: e.code || 'START_FAILED', words: e.code === 'EADDRINUSE' ? `Another program is using port ${port}.` : `The phone server could not start (${e.code || e.message}).` }); });
        s.listen(port, host || '0.0.0.0', () => {
          server = s;
          info = { port: s.address().port, host: host || '0.0.0.0' };
          log('phone-server', { step: 'started', port: info.port, host: info.host });
          resolve({ ok: true, port: info.port, host: info.host });
        });
      });
    },
    stop() {
      return new Promise((resolve) => {
        if (!server) { resolve({ ok: true }); return; }
        const s = server;
        server = null;
        info = null;
        try { if (s.closeAllConnections) s.closeAllConnections(); } catch (_) { /* old Node */ }
        s.close(() => resolve({ ok: true }));
        log('phone-server', { step: 'stopped' });
      });
    },
    running() { return !!server; },
    info() { return info ? Object.assign({}, info) : null; },
    phones(t = now()) { return [...phones.values()].filter((p) => t - p.lastSeen < 24 * 3600000).sort((a, b) => b.lastSeen - a.lastSeen); },
    forgetPhones() { phones.clear(); },
    handle,
  };
}

module.exports = { createPhoneServer, MAX_BODY, MAX_IPC_BODY };
