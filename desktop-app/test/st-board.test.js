'use strict';
// test/st-board.test.js — 🎛️ Studio: 📄 bring in a story → 🎞 storyboard of square frames (st-board.js), with a fake
// picture maker: plan, make (events, one by one, square), stop, a "not set up" failure that stops early, edit + remake
// one frame, the storyboard sheet, a Studio project from the story, remove, and the safety rules (ids, logs).
//      node test/st-board.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installStoryBoard } = require('../st-board');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(10); } return null; }
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'st-board-'));
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const FIX = path.join(__dirname, 'fixtures', 'stories');

function kit(opts) {
  const o = opts || {};
  const root = path.join(TMP, `r${Math.random().toString(36).slice(2, 8)}`);
  const events = []; const logs = []; const calls = []; const handlers = {};
  let n = 0;
  const makePicture = o.makePicture || (async (req, from) => {
    calls.push({ req, from });
    await sleep(o.delay || 5);
    const f = path.join(root, '..', `pic-${Math.random().toString(36).slice(2)}.png`);
    fs.writeFileSync(f, PNG);
    n++;
    return { ok: true, engine: 'sd', images: [{ path: f }] };
  });
  const created = [];
  const sb = installStoryBoard({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    root, makePicture, broadcast: (ch, p) => events.push({ ch, p }), logEvent: (k, d) => logs.push({ k, d }),
    dialog: { showOpenDialog: async () => (o.pickPath ? { canceled: false, filePaths: [o.pickPath] } : { canceled: true }) },
    openPath: async () => '',
    createProject: async (req) => { created.push(req); return { ok: true, project: { id: 'st-11112222', title: req.title } }; },
  });
  const ipc = (ch, p) => handlers[ch]({}, p || {});
  return { sb, ipc, events, logs, calls, created, root, handlers };
}

(async () => {
  console.log('\n== 📄 bring a story in ==');
  {
    const k = kit({ pickPath: path.join(FIX, 'keeper.docx') });
    for (const ch of ['st:story-pick', 'st:story-open', 'st:story-list', 'st:story-get', 'st:story-remove', 'st:board-plan', 'st:board-make', 'st:board-stop', 'st:board-frame', 'st:board-status', 'st:board-sheet', 'st:story-folder', 'st:story-project']) assert(typeof k.handlers[ch] === 'function', `IPC ${ch}`);
    const r = await k.ipc('st:story-pick');
    assert(r.ok && /^sty-[0-9a-f]{8}$/.test(r.story.id) && r.story.title === "The Keeper's Light" && r.story.chapters.length === 3, 'the picked Word file is read and saved as a story');
    assert(fs.existsSync(path.join(k.root, 'stories', r.story.id, 'story.json')), 'kept in studio/stories/<id>/story.json');
    const pdf = await k.ipc('st:story-open', { path: path.join(FIX, 'keeper-libreoffice.pdf') });
    assert(pdf.ok && pdf.story.kind === 'pdf' && pdf.story.words === 189, 'a PDF by path (drag and drop) too');
    const l = await k.ipc('st:story-list');
    assert(l.ok && l.stories.length === 2 && l.stories.every((s) => s.title && s.words && s.chapters === 3 && s.frames === 0), 'the list shows both, with words and chapters');
    const missing = await k.ipc('st:story-open', { path: path.join(FIX, 'nope.docx') });
    assert(!missing.ok && missing.error === 'STORY_NOT_FOUND' && missing.todo, 'a missing file: plain words + what to do');
    const bad = await k.ipc('st:story-open', { path: path.join(FIX, 'broken.docx') });
    assert(!bad.ok && bad.error === 'STORY_BAD_FILE', 'a damaged file is refused (nothing saved)');
    assert((await k.ipc('st:story-list')).stories.length === 2, '…and nothing was added for it');
    const cancelled = await kit().ipc('st:story-pick');
    assert(!cancelled.ok && cancelled.error === 'CANCELLED', 'closing the file dialog is not an error message');
    assert(!(await k.ipc('st:story-get', { id: '../../etc' })).ok && !(await k.ipc('st:story-remove', { id: '..' })).ok, 'ids that are not story ids are refused (no paths outside the folder)');
    assert(!JSON.stringify(k.logs).includes('Keeper') && !JSON.stringify(k.logs).includes('Mara'), 'the logs never carry the title or the story');
  }

  console.log('\n== 🎞 the storyboard: plan, then make the square frames ==');
  {
    const k = kit({ delay: 15 });
    const { story } = await k.ipc('st:story-open', { path: path.join(FIX, 'keeper.docx') });
    const notYet = await k.ipc('st:board-make', { id: story.id });
    assert(!notYet.ok && notYet.error === 'NO_BOARD', 'making before planning says to plan first');
    const p = await k.ipc('st:board-plan', { id: story.id, count: 6, style: 'storybook' });
    assert(p.ok && p.board.frames.length === 6 && p.board.style === 'storybook' && p.board.frames.every((f) => f.state === 'waiting' && f.caption && /storybook illustration/.test(f.prompt)), 'plan: six waiting frames with captions and storybook prompts — no pictures yet');
    assert(k.calls.length === 0, 'planning makes no pictures');
    const m = await k.ipc('st:board-make', { id: story.id });
    assert(m.ok && m.started && m.frames === 6, 'make: started in the background (6 frames)');
    const again = await k.ipc('st:board-make', { id: story.id });
    assert(again.ok && again.already, 'pressing it twice does not start it twice');
    assert(!(await k.ipc('st:board-plan', { id: story.id, count: 3 })).ok, 'no re-plan while it is making');
    const done = await until(() => k.events.find((e) => e.p.type === 'done'));
    assert(!!done && done.p.made === 6 && done.p.total === 6, '"done" when all six are made');
    assert(k.calls.length === 6 && k.calls.every((c) => c.req.size.width === 1 && c.req.size.height === 1 && c.from === 'studio-board'), 'every picture asked for a SQUARE shape, from "studio-board"');
    assert(k.calls.map((c) => c.req.prompt).join('|') === p.board.frames.map((f) => f.prompt).join('|'), 'one by one, in story order');
    const frameEv = k.events.filter((e) => e.ch === 'st:board' && e.p.type === 'frame');
    assert(frameEv.length === 12 && frameEv.some((e) => e.p.frame.state === 'making') && frameEv.some((e) => e.p.frame.state === 'done' && /^file:/.test(e.p.frame.url)), 'each frame: "making", then "done" with a picture the page can show');
    const g = await k.ipc('st:story-get', { id: story.id });
    assert(g.ok && g.board.frames.every((f) => f.state === 'done' && f.path.startsWith(path.join(k.root, 'stories', story.id, 'frames'))), 'the pictures are copied into the story\'s own frames folder');
    const nothing = await k.ipc('st:board-make', { id: story.id });
    assert(nothing.ok && nothing.nothing, 'all made → "every frame is already made"');

    console.log('\n== ✏ one frame: new words, made again ==');
    const before = g.board.frames[1].path;
    const e1 = await k.ipc('st:board-frame', { id: story.id, n: 2, prompt: 'Mara on the tower stairs holding a lantern, storybook illustration' });
    assert(e1.ok && e1.frame.prompt.startsWith('Mara on the tower') && e1.frame.edited, 'the frame\'s prompt is changed (marked as yours)');
    const e2 = await k.ipc('st:board-frame', { id: story.id, n: 2, remake: true });
    assert(e2.ok && e2.started && e2.frames === 1, '🔁 makes just that frame again');
    await until(() => k.events.filter((e) => e.p.type === 'done').length >= 2);
    const g2 = await k.ipc('st:story-get', { id: story.id });
    assert(g2.board.frames[1].path !== before && fs.existsSync(before), 'the new picture replaces it on the board; the old file is kept');
    assert(k.calls[k.calls.length - 1].req.prompt.startsWith('Mara on the tower'), 'with the new words');
    assert(!(await k.ipc('st:board-frame', { id: story.id, n: 99 })).ok, 'frame 99 does not exist → refused');

    console.log('\n== 📸 the storyboard sheet ==');
    const png = `data:image/png;base64,${PNG.toString('base64')}`;
    const sh = await k.ipc('st:board-sheet', { id: story.id, png });
    assert(sh.ok && fs.existsSync(sh.path) && /storyboard-.*\.png$/.test(sh.path), 'saved as one picture in the story folder');
    assert(!(await k.ipc('st:board-sheet', { id: story.id, png: 'data:image/png;base64,AAAA' })).ok, 'something that is not a PNG is refused');
    assert(!(await k.ipc('st:board-sheet', { id: story.id, png: 'data:text/html;base64,PGI+' })).ok, 'not an image → refused');

    console.log('\n== 🎛️ a Studio project from the story ==');
    const pr = await k.ipc('st:story-project', { id: story.id, plan: true, who: ['claude'] });
    const req = k.created[0] || {};
    assert(pr.ok && req.plan === true && req.title === "The Keeper's Light" && req.who[0] === 'claude', 'it asks the Studio to plan it (title, who)');
    assert(req.idea.length <= 4000 && /Chapter Two: The Stranger/.test(req.idea) && /Storyboard \(6 square frames/.test(req.idea) && /do not rewrite it/.test(req.idea), 'the idea carries the chapters, the storyboard moments and "keep the author\'s story"');

    console.log('\n== 🗑 remove ==');
    assert((await k.ipc('st:story-remove', { id: story.id })).ok && !fs.existsSync(path.join(k.root, 'stories', story.id)), 'removed with its frames');
  }

  console.log('\n== ⏹ stop keeps what is made ==');
  {
    const k = kit({ delay: 60 });
    const { story } = await k.ipc('st:story-open', { path: path.join(FIX, 'keeper.txt') });
    await k.ipc('st:board-plan', { id: story.id, count: 8 });
    await k.ipc('st:board-make', { id: story.id });
    await until(() => k.calls.length >= 2);
    const s = await k.ipc('st:board-stop', { id: story.id });
    assert(s.ok && s.stopping, '⏹ answers "stopping after the picture being made now"');
    const ev = await until(() => k.events.find((e) => e.p.type === 'stopped'));
    const g = await k.ipc('st:story-get', { id: story.id });
    const made = g.board.frames.filter((f) => f.state === 'done').length;
    assert(!!ev && made >= 2 && made < 8 && g.board.frames.every((f) => f.state === 'done' || f.state === 'waiting'), `stopped: ${made} made and kept, the rest waiting (none stuck "making")`);
    assert(!g.board.running, 'not running any more');
    await k.ipc('st:board-make', { id: story.id });
    await until(() => k.events.find((e) => e.p.type === 'done'));
    assert((await k.ipc('st:story-get', { id: story.id })).board.frames.every((f) => f.state === 'done'), '▶ again carries on with only the missing frames');
    assert(k.calls.length === 8, `no frame was made twice (${k.calls.length} pictures for 8 frames)`);
  }

  console.log('\n== ⚠ no picture engine set up: it stops early and says why ==');
  {
    const k = kit({ makePicture: async () => ({ ok: false, error: 'SD_NOT_CONNECTED', code: 'SD_NOT_CONNECTED', message: 'No Stable Diffusion app is connected.', hint: 'Start Forge.' }) });
    const { story } = await k.ipc('st:story-open', { path: path.join(FIX, 'keeper.md') });
    await k.ipc('st:board-plan', { id: story.id, count: 9 });
    await k.ipc('st:board-make', { id: story.id });
    const ev = await until(() => k.events.find((e) => e.p.type === 'failed'));
    assert(!!ev && /No Stable Diffusion app/.test(ev.p.message) && ev.p.error === 'SD_NOT_CONNECTED', 'one "failed" event with the reason');
    const g = await k.ipc('st:story-get', { id: story.id });
    assert(g.board.frames.filter((f) => f.state === 'failed').length === 2 && g.board.frames.filter((f) => f.state === 'waiting').length === 7, 'it stopped after 2 frames failed the same way (not 9 failures)');
    assert(g.board.frames[0].todo === 'Start Forge.', 'the frame keeps what to do');
  }
  {
    let i = 0;
    const k = kit({ makePicture: async () => { i++; if (i === 2) throw new Error('boom'); const f = path.join(TMP, `x${i}.png`); fs.writeFileSync(f, PNG); return { ok: true, images: [{ path: f }] }; } });
    const { story } = await k.ipc('st:story-open', { path: path.join(FIX, 'keeper.md') });
    await k.ipc('st:board-plan', { id: story.id, count: 4 });
    await k.ipc('st:board-make', { id: story.id });
    await until(() => k.events.find((e) => e.p.type === 'done'));
    const g = await k.ipc('st:story-get', { id: story.id });
    assert(g.board.frames.filter((f) => f.state === 'done').length === 3 && g.board.frames[1].state === 'failed', 'one crashed picture fails only that frame; the rest are made');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
