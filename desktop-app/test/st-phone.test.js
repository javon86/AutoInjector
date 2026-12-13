'use strict';
// test/st-phone.test.js — 📱🎛️ the Studio on the phone, end to end on this PC: the REAL phone server (phone-main.js +
// phone-server.js + st-phone.js) over HTTP, fed by the REAL st:* handlers (st-main.js) with the built-in demo kinds (no
// AI, no GPU): the key is needed, the project list, one project's board (no file paths), ▶ run from the phone, ✔ Go
// ahead on the upload that waits, bad ids / actions refused; then phone-app.js + phone-st.js in jsdom: the 🎛️ tab, the
// list, a project, a title with "<img onerror>" stays text. Logs: no idea text.
//      node test/st-phone.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createPhone } = require('../phone-main');
const { createStPhone } = require('../st-phone');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await tick(40); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'st-phone-'));
const DIR = path.join(__dirname, '..');

function req(port, method, p, { key, body } = {}) {
  return new Promise((resolve) => {
    const h = {};
    if (key) h.Authorization = `Bearer ${key}`;
    let data = null;
    if (body !== undefined) { data = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const buf = Buffer.concat(chunks); let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch (_) { /* not json */ } resolve({ status: res.statusCode, buf, json }); });
    });
    r.on('error', (e) => resolve({ status: 0, error: e.code }));
    if (data) r.write(data);
    r.end();
  });
}

async function main() {
  // the real st:* handlers, demo kinds (no st-kinds.js needed)
  const handlers = {};
  const studio = require('../st-main').installStudio({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, broadcast: () => {}, logEvent: () => {},
    root: path.join(TMP, 'studio'), isIdle: () => true, demoKinds: { ms: 5 }, kinds: null, kindsModule: false, notice: () => {},
  });
  const ipc = (ch, p) => handlers[ch]({}, p || {});

  const port = 20000 + Math.floor(Math.random() * 20000);
  const logs = [];
  const f = (x, type) => ({ type, body: () => fs.readFileSync(path.join(DIR, x)) });
  const phone = createPhone({
    settingsFile: path.join(TMP, 'phone.json'), host: '127.0.0.1', port, log: (k, d) => logs.push(JSON.stringify([k, d])),
    files: { '/': f('phone-app.html', 'text/html; charset=utf-8'), '/phone-app.js': f('phone-app.js', 'text/javascript'), '/phone-app.css': f('phone-app.css', 'text/css') },
    participants: () => [], replies: () => [], sendTo: async () => ({ ok: true }), stopAll: async () => {}, akowe: async () => ({ status: 503 }), alfred: async () => null,
    interfaces: () => ({}), hostname: () => 'TEST-PC',
    stCall: (ch, p) => { const fn = handlers[ch]; if (!fn || !/^st:/.test(ch)) throw new Error('no such action'); return fn({ fromPhone: true }, p); }, stHas: (ch) => /^st:/.test(ch) && !!handlers[ch],
  });
  await phone.setEnabled(true);
  const key = phone.load().key;

  console.log('\n== the phone server: /api/st ==');
  assert((await req(port, 'GET', '/api/st')).status === 401, 'the Studio screen needs the pairing key');
  let r = await req(port, 'GET', '/api/st', { key });
  assert(r.json && r.json.ok && r.json.available && r.json.projects.length === 0, 'no projects yet');
  const t = await ipc('st:templates');
  const tpl = t.templates.find((x) => x.stages.some((s) => s.kind === 'upload')) || t.templates[0];
  const c = await ipc('st:create', { idea: 'SECRET IDEA about a lighthouse cat', template: tpl.id, title: '<img src=x onerror="window.__pwned=1">' });
  const id = c.project.id;
  r = await req(port, 'GET', '/api/st', { key });
  assert(r.json.projects.length === 1 && r.json.projects[0].id === id && r.json.projects[0].state === 'draft' && /^0 of \d+$/.test(r.json.projects[0].steps), 'the project: state and "0 of N steps"');
  r = await req(port, 'GET', `/api/st/project/${id}`, { key });
  const p = (r.json || {}).project || {};
  assert(r.json.ok && p.stages.length === tpl.stages.length && p.stages.every((s) => s.id && s.state === 'waiting'), 'one project: its stage board');
  assert((await req(port, 'GET', '/api/st/project/..%2F..%2Fetc', { key })).status === 404 || !(await req(port, 'GET', '/api/st/project/..%2F..%2Fetc', { key })).json.ok, 'a bad id never reaches the handlers');
  assert((await req(port, 'POST', '/api/st/action', { key, body: { id, action: 'remove' } })).json.error === 'BAD_ACTION', 'remove is not a phone action');
  assert((await req(port, 'POST', '/api/st/action', { key, body: { id, action: 'approve' } })).json.error === 'NO_STAGE', 'approve needs the step');

  console.log('\n== ▶ run and ✔ go ahead from the phone ==');
  r = await req(port, 'POST', '/api/st/action', { key, body: { id, action: 'run' } });
  assert(r.json.ok && r.json.words === 'Running.', '▶ run → "Running."');
  const up = tpl.stages.find((s) => s.kind === 'upload');
  if (up) {
    const w = await until(async () => { const g = await req(port, 'GET', `/api/st/project/${id}`, { key }); const s = g.json.project.stages.find((x) => x.id === up.id); return s.state === 'needs_you' ? s : null; });
    assert(w && w.waiting_for === 'ok' && w.public === true, 'the upload waits for the user\'s OK (marked public)');
    r = await req(port, 'POST', '/api/st/action', { key, body: { id, action: 'approve', stage: up.id } });
    assert(r.json.ok, '✔ go ahead from the phone');
  }
  const done = await until(async () => { const g = await req(port, 'GET', `/api/st/project/${id}`, { key }); return g.json.project.state === 'done' ? g.json.project : null; });
  assert(done && Object.keys(done.assets).length > 0, 'the project runs to done; the phone sees how many things of each kind it made');
  assert(!JSON.stringify(done).match(/[\\/](studio|tmp|shm)[\\/]/), 'no file paths go to the phone');

  console.log('\n== the phone\'s 🎬 screen (jsdom) ==');
  const { JSDOM } = require('jsdom');
  assert((await req(port, 'GET', '/phone-st.js')).status === 200, 'phone-st.js is served');
  const html = fs.readFileSync(path.join(DIR, 'phone-app.html'), 'utf8').replace(/<script[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { url: `http://127.0.0.1:${port}/#k=${encodeURIComponent(key)}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.__PHONE_APP_NO_AUTOSTART = true;
  w.scrollTo = () => {};
  w.eval(fs.readFileSync(path.join(DIR, 'phone-st.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(DIR, 'phone-app.js'), 'utf8'));
  const fetchFn = async (p2, o) => { const r2 = await req(port, o.method, p2, { key: (o.headers.Authorization || '').replace('Bearer ', ''), body: o.body ? JSON.parse(o.body) : undefined }); return { status: r2.status, json: async () => r2.json }; };
  w.PhoneApp.start(w.document, { fetch: fetchFn, poll: false, location: w.location, history: w.history });
  const $ = (x) => w.document.getElementById(x);
  await tick(100);
  assert(!!w.document.querySelector('#tabs button[data-tab="st"]'), 'a 🎛️ Studio tab in the bar');
  w.document.querySelector('#tabs button[data-tab="st"]').click();
  const item = await until(() => w.document.querySelector(`#st-list .st-item[data-id="${id}"]`));
  assert(!!item && /Done/.test(item.textContent), 'the list shows the project, done');
  assert(!w.__pwned && !w.document.querySelector('#st-main img') && /<img src=x/.test(item.textContent), 'a title with "<img onerror>" stays text');
  item.click();
  const det = await until(() => $('st-detail'));
  assert(det && det.querySelectorAll('.st-stage').length === tpl.stages.length && /Made so far/.test(det.textContent), 'a project: its steps and what it made');
  $('st-back').click();
  assert(!!(await until(() => $('st-list'))), '‹ Projects goes back to the list');

  console.log('\n== without the Studio ==');
  const lone = createStPhone({ call: async () => ({ ok: true }), has: () => false });
  r = await lone.view();
  assert(r.ok && r.available === false && /isn't set up/.test(r.words), 'no st:* handlers → "The Studio isn\'t set up on this PC."');
  assert(!logs.join('\n').match(/SECRET IDEA|lighthouse/), 'the logs carry no idea text');
  await phone.setEnabled(false);
  studio.dispose();
  dom.window.close();
}

main().catch((e) => { failed++; console.log(`  FAIL - crashed: ${e && e.stack}`); }).finally(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* ok */ }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
