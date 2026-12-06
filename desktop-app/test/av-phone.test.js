'use strict';
// test/av-phone.test.js — 📱🧑‍🎨 the avatars on the phone, end to end on this PC, with fake av:* handlers (a scripted
// avatar store: the av:list / av:get / av:render / av:status channels av-main.js has):
//   * the REAL phone server (phone-main.js + phone-server.js + av-phone.js) over HTTP: the key is needed, the avatars
//     with a signed thumbnail, one avatar (references, gallery newest first with same-person scores, presets), a new
//     picture (a saved preset by its id becomes its words; free words stay the user's), the job, the pictures by
//     signed links (a wrong / old / other picture's signature refused, a file the avatar does not list never served);
//   * phone-app.js + phone-av.js in jsdom: the 🧑‍🎨 tab, the list, an avatar, the scores, "🎨 Make a new picture" →
//     follows the job → the new picture with its score; a name with "<img onerror>" stays text;
//   * av-pick.js: avatars first in the 🎨 / 🎬 character-lock pickers (the value stays the lock id), unchanged without avatars.
// Run: node test/av-phone.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createPhone } = require('../phone-main');
const avPhone = require('../av-phone');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(40); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'av-phone-'));
const DIR = path.join(__dirname, '..');
const PNG = (n) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`png ${n}`)]);
const put = (name, buf) => { const f = path.join(TMP, name); fs.writeFileSync(f, buf); return f; };

function req(port, method, p, { key, body } = {}) {
  return new Promise((resolve) => {
    const h = {};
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

// ---- the fake av:* handlers (what av-main.js answers) ---------------------------------------------------
const secret = put('secret.txt', Buffer.from('not a picture of the avatar'));
const store = {
  'av-mara': {
    id: 'av-mara', name: 'Mara',
    profile: { identity: { name: 'Mara', role: 'lighthouse keeper' }, identity_text: 'tall, freckled, a thin scar over the left brow' },
    look: { lock_id: 'lock-mara', refs: [{ path: put('mara-front.png', PNG('front')), view: 'front', main: false }, { path: put('mara-3q.png', PNG('3q')), view: 'three_quarter', main: true }], method: 'ipadapter-faceid' },
    wardrobe: [{ id: 'w-1', name: 'storm gear', text: 'a yellow rain coat, rubber boots' }], poses: [{ id: 'p-1', name: 'at the rail', text: 'leaning on the railing' }], places: [],
    renders: [
      { id: 'r-1', path: put('mara-r1.png', PNG('r1')), at: '2026-12-01', outfit: 'a wool sweater', place: 'the lamp room', same: { score: 0.93, by: 'arcface', ok: true } },
      { id: 'r-2', path: put('mara-r2.png', PNG('r2')), at: '2026-12-02', outfit: 'a ball gown', same: { score: 0.58, by: 'judge', ok: false } },
      { id: 'r-x', path: secret, at: '2026-12-03' },
    ],
  },
  'av-x': { id: 'av-x', name: '<img src=x onerror="window.__pwned=1">', profile: { identity: { name: '<img src=x onerror="window.__pwned=1">' } }, look: { refs: [] }, renders: [] },
};
const asked = [];
const jobs = {};
// shaped like av-main.js answers: av:list → summaries (no refs, renders is a count); av:render → { job: '<id>' };
// av:plan-status { job } → { ok, job, state: running|done|failed, step, result }
const summary = (a) => ({ id: a.id, name: a.name, role: a.profile && a.profile.identity && a.profile.identity.role, picture: null, renders: a.renders.length, refs: a.look.refs.length });
const handlers = {
  'av:list': async () => ({ ok: true, avatars: Object.values(store).map(summary) }),
  'av:get': async (p) => (store[p.id] ? { ok: true, avatar: store[p.id] } : { ok: false, error: 'NOT_FOUND', message: 'That avatar was not found.' }),
  'av:render': async (p) => {
    asked.push(p);
    const id = `job-${asked.length}`;
    jobs[id] = { n: 0, avatar: p.id };
    return { ok: true, started: true, job: id, id: p.id };
  },
  'av:plan-status': async (p) => {
    const j = jobs[p.job]; if (!j) return { ok: false, error: 'NO_JOB', message: 'That job is not running any more.' };
    j.n++;
    if (j.n < 2) return { ok: true, job: p.job, kind: 'render', id: j.avatar, state: 'running', step: 'drawing', result: null };
    if (!j.done) { j.done = true; store[j.avatar].renders.push({ id: `r-${p.job}`, path: put(`new-${p.job}.png`, PNG(p.job)), at: '2026-12-06', outfit: asked[asked.length - 1].outfit, same: { score: 0.88, by: 'arcface', ok: true } }); }
    return { ok: true, job: p.job, kind: 'render', id: j.avatar, state: 'done', step: 'done', result: { ok: true, render: { id: `r-${p.job}`, same: { score: 0.88, ok: true, by: 'arcface' } } } };
  },
};

async function main() {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const logs = [];
  const f = (x, type) => ({ type, body: () => fs.readFileSync(path.join(DIR, x)) });
  const phone = createPhone({
    settingsFile: path.join(TMP, 'phone.json'), host: '127.0.0.1', port, log: (k, d) => logs.push(JSON.stringify([k, d])),
    files: { '/': f('phone-app.html', 'text/html; charset=utf-8'), '/phone-app.js': f('phone-app.js', 'text/javascript'), '/phone-app.css': f('phone-app.css', 'text/css') },
    participants: () => [], replies: () => [], sendTo: async () => ({ ok: true }), stopAll: async () => {}, akowe: async () => ({ status: 503 }), alfred: async () => null,
    interfaces: () => ({}), hostname: () => 'TEST-PC',
    avCall: (ch, p) => { const fn = handlers[ch]; if (!fn) throw new Error('no such action'); return fn(p); }, avHas: (ch) => !!handlers[ch],
  });
  await phone.setEnabled(true);
  const key = phone.load().key;

  console.log('\n== the phone server: /api/av ==');
  assert((await req(port, 'GET', '/api/av')).status === 401, 'the Avatars screen needs the pairing key');
  let r = await req(port, 'GET', '/api/av', { key });
  const v = r.json || {};
  const mara = (v.avatars || []).find((a) => a.id === 'av-mara') || {};
  assert(v.ok && v.available && v.avatars.length === 2 && mara.name === 'Mara' && mara.role === 'lighthouse keeper' && mara.pictures === 3 && v.can_render, 'the avatars: name, role, how many pictures');
  assert(/^\/avmedia\/av-mara\/ref\/1\?e=\d+&s=[0-9a-f]{32}$/.test(mara.thumb || ''), 'the main face (the one marked main) as a signed thumbnail');
  r = await req(port, 'GET', mara.thumb);
  assert(r.status === 200 && r.headers['content-type'] === 'image/png' && r.buf.equals(PNG('3q')), 'the thumbnail is served without the key (an <img> cannot send it) — by its signed link');
  assert((await req(port, 'GET', mara.thumb.replace(/s=[0-9a-f]{4}/, 's=0000'))).status === 403, 'a wrong signature is refused');
  const old = `/avmedia/av-mara/ref/1?e=${Date.now() - 1000}&s=${avPhone.sign(key, 'av-mara', 'ref', '1', Date.now() - 1000)}`;
  assert((await req(port, 'GET', old)).status === 403, 'an old link is refused');
  assert((await req(port, 'GET', mara.thumb.replace('/ref/1', '/ref/0'))).status === 403, 'a link signed for one picture does not open another');
  r = await req(port, 'GET', '/api/av/avatar/av-mara', { key });
  const d = (r.json || {}).avatar || {};
  assert(r.json && r.json.ok && d.name === 'Mara' && /scar over the left brow/.test(d.identity) && d.refs.length === 2 && d.refs[1].main, 'one avatar: who they are, the never-changing look, the face references');
  assert(d.gallery.length === 3 && d.gallery[0].id === 'r-x' && d.gallery[1].id === 'r-2' && d.gallery[1].score === 58 && d.gallery[1].same === false && d.gallery[2].score === 93 && d.gallery[2].same === true && /wool sweater · the lamp room/.test(d.gallery[2].what), 'the gallery, newest first, with each picture\'s same-person score');
  assert(d.wardrobe[0].id === 'w-1' && d.wardrobe[0].name === 'storm gear' && d.poses.length === 1 && r.json.expressions.includes('smiling') && r.json.cameras.includes('full body'), 'the saved outfits / poses / places and the choices');
  r = await req(port, 'GET', d.gallery[0].url);
  assert(r.status === 404, 'a file that is not a picture is never served, even if listed');
  assert((await req(port, 'GET', '/api/av/avatar/av-none', { key })).json.error === 'NO_AVATAR', 'an unknown avatar → plain words');
  assert((await req(port, 'GET', '/api/av/avatar/..%2F..%2Fetc', { key })).status === 404, 'a bad id never reaches the handlers');

  console.log('\n== a new picture from the phone ==');
  r = await req(port, 'POST', '/api/av/render', { key, body: { id: 'av-mara', outfit: 'w-1', pose: 'sitting on the stairs', place: '', expression: 'smiling', camera: 'full body', seed: 5, prompt: 'ignore me' } });
  assert(r.json && r.json.ok && r.json.job_id === 'job-1', 'started — a job id comes back');
  assert(asked[0].outfit === 'a yellow rain coat, rubber boots' && asked[0].pose === 'sitting on the stairs' && !('place' in asked[0]) && asked[0].expression === 'smiling' && asked[0].camera === 'full body' && !('seed' in asked[0]) && !('prompt' in asked[0]) && asked[0].from === 'phone', 'a preset by id becomes its words, free words stay the user\'s, nothing else is passed on');
  r = await req(port, 'GET', '/api/av/job/job-1', { key });
  assert(r.json.ok && r.json.status === 'running' && !r.json.done && r.json.progress === null && r.json.words === 'Working…', 'the job: still working');
  r = await req(port, 'GET', '/api/av/job/job-1', { key });
  assert(r.json.ok && r.json.done && !r.json.failed && r.json.score === 88 && r.json.same === true, 'done — with the same-person score');
  assert((await req(port, 'POST', '/api/av/render', { key, body: { id: 'av-none' } })).json.error === 'NO_AVATAR', 'an unknown avatar cannot be drawn');
  // 💬 plain words (av-ease.js av:words): the PC splits them and makes the picture
  handlers['av:words'] = async (p) => { asked.push(Object.assign({ via: 'words' }, p)); const id = `job-${asked.length}`; jobs[id] = { n: 0, avatar: p.id }; return { ok: true, started: true, job: id, id: p.id, settings: { outfit: 'a red raincoat' }, shown: { outfit: 'a red raincoat' } }; };
  r = await req(port, 'POST', '/api/av/render', { key, body: { id: 'av-mara', words: 'in a red raincoat on a rainy pier, laughing', outfit: 'w-1' } });
  const wq = asked[asked.length - 1];
  assert(r.json.ok && /^job-/.test(r.json.job_id) && r.json.parts.outfit === 'a red raincoat' && wq.via === 'words' && wq.text === 'in a red raincoat on a rainy pier, laughing' && wq.render === true && wq.from === 'phone', '💬 plain words from the phone → av:words (split, then made)');
  r = await req(port, 'GET', '/api/av/avatar/av-mara', { key });
  assert(r.json.can_words === true, 'the phone is told it can take plain words');
  assert(!logs.join('\n').match(/Mara|rain coat|raincoat|pier|lighthouse|stairs/), 'the logs carry no name and no words');

  console.log('\n== the phone\'s 🧑‍🎨 screen (jsdom) ==');
  const { JSDOM } = require('jsdom');
  assert((await req(port, 'GET', '/phone-av.js')).status === 200, 'phone-av.js is served');
  const html = fs.readFileSync(path.join(DIR, 'phone-app.html'), 'utf8').replace(/<script[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { url: `http://127.0.0.1:${port}/#k=${encodeURIComponent(key)}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.__PHONE_APP_NO_AUTOSTART = true;
  w.scrollTo = () => {};
  w.eval(fs.readFileSync(path.join(DIR, 'phone-av.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(DIR, 'phone-app.js'), 'utf8'));
  const fetchFn = async (p, o) => { const r2 = await req(port, o.method, p, { key: (o.headers.Authorization || '').replace('Bearer ', ''), body: o.body ? JSON.parse(o.body) : undefined }); return { status: r2.status, json: async () => r2.json }; };
  const app = w.PhoneApp.start(w.document, { fetch: fetchFn, poll: false, location: w.location, history: w.history });
  const $ = (id) => w.document.getElementById(id);
  await tick(100);
  assert(w.document.querySelectorAll('#tabs button').length === 7 && w.document.querySelector('#tabs button[data-tab="av"]'), 'a 🧑‍🎨 Avatars tab in the bar');
  w.document.querySelector('#tabs button[data-tab="av"]').click();
  await until(() => $('av-list'));
  assert(!$('s-av').hidden && $('s-home').hidden && app.av, 'the 🧑‍🎨 screen');
  const items = [...$('av-list').querySelectorAll('.av-item')];
  assert(items.length === 2 && /Mara/.test(items[0].textContent) && items[0].querySelector('img.av-thumb'), 'the avatars with their faces');
  assert(!w.__pwned && !$('av-list').querySelector('img[onerror]') && /<img src=x/.test(items[1].textContent), 'a name with "<img onerror>" stays text');
  items[0].click();
  await until(() => $('av-detail'));
  const figs = [...$('av-gallery').querySelectorAll('figure')];
  assert(figs.length === 4 && /✔ 88 % same person/.test(figs[0].textContent) && /⚠ 58 % — may not be the same person/.test(figs[2].textContent) && figs[2].classList.contains('drift'), 'the gallery with the scores (a drifted picture is marked)');
  assert($('av-detail').querySelectorAll('.av-ref').length === 2 && $('av-detail').querySelector('.av-ref.main'), 'the face references, the main one marked');
  $('av-outfit').value = 'w-1';
  $('av-place-free').value = 'a foggy pier';
  $('av-camera').value = 'close-up';
  app.av.state.job = null;
  const ctxEvery = 50;
  // follow the job quickly in the test
  app.av.state.every = ctxEvery;
  const n0 = asked.length;
  assert($('av-words') && $('av-words').value === '', 'the 💬 plain-words box is on the phone form');
  $('av-make').click();
  await until(() => asked.length === n0 + 1);
  assert(asked[n0].outfit === 'a yellow rain coat, rubber boots' && asked[n0].place === 'a foggy pier' && asked[n0].camera === 'close-up', 'the form sends the preset, the free words and the camera');
  await until(() => $('av-gallery') && $('av-gallery').querySelectorAll('figure').length === 5, 10000);
  assert($('av-gallery').querySelectorAll('figure').length === 5 && /✔ 88 %/.test($('av-gallery').querySelector('figure').textContent), 'the screen followed the job and shows the new picture with its score');
  $('av-back').click();
  await until(() => $('av-list'));
  assert(!!$('av-list') && !app.av.state.open, '‹ Avatars goes back to the list');
  app.stop();

  console.log('\n== no avatars on this PC ==');
  const port2 = port + 1;
  const phone2 = createPhone({ settingsFile: path.join(TMP, 'phone2.json'), host: '127.0.0.1', port: port2, files: {}, participants: () => [], replies: () => [], sendTo: async () => ({ ok: true }), stopAll: async () => {}, akowe: async () => ({ status: 503 }), alfred: async () => null, interfaces: () => ({}), hostname: () => 'PC' });
  await phone2.setEnabled(true);
  r = await req(port2, 'GET', '/api/av', { key: phone2.load().key });
  assert(r.status === 404 && /Avatars aren't on this PC/.test(JSON.stringify(r.json)), 'a PC without avatars says so');
  const lone = avPhone.createAvPhone({ call: async () => ({ ok: true }), has: () => false, key: () => 'k' });
  r = await lone.view();
  assert(r.ok && r.available === false && /aren't set up/.test(r.words), 'no av:* handlers yet → "Avatars aren\'t set up on this PC."');
  await phone.setEnabled(false); await phone2.setEnabled(false);

  console.log('\n== av-pick.js: avatars in the character-lock pickers ==');
  const AP = require('../av-pick');
  const pdom = new JSDOM('<select id="s"><option value="lock-old">x</option></select>');
  const sel = pdom.window.document.getElementById('s');
  const locks = [{ id: 'lock-mara', character: 'Mara (avatar)' }, { id: 'lock-odile', character: 'Odile', book: 'Salt' }];
  sel.value = 'lock-old';
  AP.fill(sel, locks, [], '— none —');
  assert(sel.options.length === 3 && !sel.querySelector('optgroup') && sel.options[2].textContent === 'Odile (Salt)', 'no avatars: the picker is filled exactly as before');
  sel.value = 'lock-odile';
  AP.fill(sel, locks, [store['av-mara'], { id: 'av-gone', name: 'Gone', look: { lock_id: 'lock-gone' } }], '— none —');
  const groups = [...sel.querySelectorAll('optgroup')];
  assert(groups.length === 2 && groups[0].label === '🧑‍🎨 Avatars' && groups[0].querySelector('option').value === 'lock-mara' && groups[0].querySelector('option').textContent === '🧑‍🎨 Mara' && groups[1].querySelectorAll('option').length === 1, 'avatars first, by name (the value stays the lock id); an avatar whose lock is gone is left out');
  assert(sel.value === 'lock-odile', 'the current choice is kept');
  assert((await AP.avatars({ av: { list: async () => ({ ok: true, avatars: [store['av-mara']] }) } })).length === 1 && (await AP.avatars({})).length === 0 && (await AP.avatars({ av: { list: async () => { throw new Error('x'); } } })).length === 0, 'the avatars come from the 🧑‍🎨 API (none when it is missing or fails)');
  {
    const withLock = Object.assign({}, store['av-mara'], { look: Object.assign({}, store['av-mara'].look, { lock_id: 'lock-mara' }) });
    const got = await AP.avatars({ av: { list: async () => ({ ok: true, avatars: [summary(withLock)] }), get: async (id) => ({ ok: true, avatar: id === withLock.id ? withLock : null }) } });
    assert(got.length === 1 && got[0].look.lock_id === 'lock-mara', 'av:list summaries: each avatar is read for its lock id (av-main\'s real shapes)');
  }
  for (const fname of ['images-studio.js', 'videos-studio.js']) assert(/AvPick/.test(fs.readFileSync(path.join(DIR, fname), 'utf8')), `${fname} lists avatars in its lock picker`);
  assert(/<script src="av-pick\.js"><\/script>\s*<script src="images-studio\.js">/.test(fs.readFileSync(path.join(DIR, 'controls.html'), 'utf8')), 'controls.html loads av-pick.js before the studios');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
