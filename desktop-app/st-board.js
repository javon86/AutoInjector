'use strict';
/*
 * st-board.js — 🎛️ Studio: 📄 bring in a story and 🎞 storyboard it as square frames (main process).
 *
 *   installStoryBoard(h) — h = { ipcMain, dialog?, getWin?, root (the Studio folder, or a function), makePicture(req, from),
 *                               broadcast(channel, payload), logEvent?, openPath?, createProject?(req) }
 *
 *   st:story-pick                      a file dialog (.docx .odt .pdf .txt .md) → read it → saved as a story
 *   st:story-open   { path }           the same from a path (drag and drop, 🎙 Jarvis, Alfred)
 *   st:story-list · st:story-get { id } · st:story-remove { id }
 *   st:board-plan   { id, count, style }        cut the story into `count` shots (no pictures yet; nothing runs)
 *   st:board-make   { id, frames? }             make the square pictures one by one, in the background
 *   st:board-stop   { id }                      stop after the picture being made now (what is made is kept)
 *   st:board-frame  { id, n, prompt?, caption?, remake? }   change one frame's words, and/or make it again
 *   st:board-status { id }
 *   st:board-sheet  { id, png }                 save the whole storyboard as one picture (the page draws it)
 *   st:story-folder { id }                      open the story's folder
 *   st:story-project { id, plan?, who? }        make a 🎛️ Studio project from the story (idea = title + chapters +
 *                                               the storyboard's moments); plan:true asks the AIs to plan it
 *   Events on 'st:board': { id, type:'frame'|'done'|'stopped'|'failed', n?, frame?, made, total, message? }
 *
 * Storage: <root>/stories/<id>/story.json (title, chapters, words — the user's own text, kept on this PC only),
 *          board.json (style, frames: n, chapter, caption, prompt, state, path), frames/*.png (copies of the pictures).
 * Logs: ids, codes and counts only — never a title, a caption, a prompt or story text.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const story = require('./st-story');

const FILTERS = [{ name: 'Stories (Word, PDF, text)', extensions: ['docx', 'odt', 'pdf', 'txt', 'md', 'markdown', 'text'] }, { name: 'All files', extensions: ['*'] }];
const ID_RE = /^sty-[0-9a-f]{8}$/;

function installStoryBoard(h) {
  const log = (k, d) => { try { if (h.logEvent) h.logEvent(k, d); } catch (_) {} };
  const emit = (p) => { try { if (h.broadcast) h.broadcast('st:board', p); } catch (_) {} };
  const rootDir = () => path.join(typeof h.root === 'function' ? h.root() : h.root, 'stories');
  const dirOf = (id) => path.join(rootDir(), id);
  const jobs = new Map(); // id → { stop:boolean }

  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return d; } };
  function writeJson(f, v) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(v, null, 1));
    fs.renameSync(tmp, f);
  }
  const loadStory = (id) => (ID_RE.test(String(id || '')) ? readJson(path.join(dirOf(id), 'story.json'), null) : null);
  const loadBoard = (id) => readJson(path.join(dirOf(id), 'board.json'), null);
  const saveBoard = (id, b) => writeJson(path.join(dirOf(id), 'board.json'), b);
  const NOT_FOUND = { ok: false, error: 'NO_STORY', message: 'That story was not found (it may have been removed).' };
  const fileUrl = (p) => { try { return require('url').pathToFileURL(p).href; } catch (_) { return null; } };
  const frameOut = (f) => Object.assign({}, f, { url: f.path && fs.existsSync(f.path) ? `${fileUrl(f.path)}?v=${f.made_at || 0}` : null });
  const boardOut = (b) => (b ? Object.assign({}, b, { frames: b.frames.map(frameOut), running: false }) : null);
  function summary(s) {
    const b = loadBoard(s.id);
    return { id: s.id, title: s.title, kind: s.kind, kindLabel: s.kindLabel, words: s.words, chapters: s.chapters.length, file: s.file, created_at: s.created_at, frames: b ? b.frames.length : 0, made: b ? b.frames.filter((f) => f.state === 'done').length : 0, running: jobs.has(s.id) };
  }
  function full(id) {
    const s = loadStory(id); if (!s) return NOT_FOUND;
    const b = boardOut(loadBoard(id));
    if (b) b.running = jobs.has(id);
    return { ok: true, story: s, board: b, folder: dirOf(id) };
  }

  // ------------------------------------------------------------ bring a story in
  function importFile(file) {
    let st;
    try { st = fs.statSync(file); } catch (_) { return { ok: false, error: 'STORY_NOT_FOUND', message: 'That file could not be found.', todo: 'Check where it is and try again.' }; }
    if (!st.isFile()) return { ok: false, error: 'STORY_NOT_FOUND', message: 'That is a folder, not a file.', todo: 'Pick the story file itself.' };
    if (st.size > story.MAX_FILE) return { ok: false, error: 'STORY_TOO_BIG', message: `That file is too big (${Math.round(st.size / 1048576)} MB; 40 MB at most).`, todo: 'Save just the story as a .docx or .txt file, then try again.' };
    let bytes;
    try { bytes = fs.readFileSync(file); } catch (_) { return { ok: false, error: 'STORY_CANT_OPEN', message: 'That file could not be opened (another program may have it locked).', todo: 'Close it in Word (or the other program) and try again.' }; }
    const r = story.readStory(path.basename(file), bytes);
    if (!r.ok) { log('st-story', { step: 'read', outcome: 'refused', error: r.error }); return r; }
    const id = `sty-${crypto.randomBytes(4).toString('hex')}`;
    const s = { id, title: r.title, kind: r.kind, kindLabel: r.kindLabel, words: r.words, chapters: r.chapters, file: path.basename(file), created_at: new Date().toISOString() };
    try { writeJson(path.join(dirOf(id), 'story.json'), s); } catch (_) { return { ok: false, error: 'STORY_CANT_SAVE', message: 'The story could not be saved on this PC (the disk may be full).', todo: 'Free some space, then try again.' }; }
    log('st-story', { step: 'read', outcome: 'ok', id, kind: r.kind, words: r.words, chapters: r.chapters.length });
    return { ok: true, story: s, summary: summary(s) };
  }
  async function pick() {
    if (!h.dialog) return { ok: false, error: 'NO_DIALOG', message: 'Picking a file is not available here.' };
    const win = h.getWin ? h.getWin() : null;
    let r;
    try { r = await h.dialog.showOpenDialog(win || undefined, { title: 'Bring in a story', properties: ['openFile'], filters: FILTERS }); } catch (_) { r = { canceled: true }; }
    if (!r || r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, error: 'CANCELLED', message: '' };
    return importFile(r.filePaths[0]);
  }
  function list() {
    let ids = [];
    try { ids = fs.readdirSync(rootDir()).filter((x) => ID_RE.test(x)); } catch (_) {}
    const out = ids.map(loadStory).filter(Boolean).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return { ok: true, stories: out.map(summary) };
  }
  function remove(id) {
    if (!loadStory(id)) return NOT_FOUND;
    if (jobs.has(id)) return { ok: false, error: 'BUSY', message: 'The storyboard is being made — stop it first.' };
    try { fs.rmSync(dirOf(id), { recursive: true, force: true }); } catch (_) { return { ok: false, error: 'CANT_REMOVE', message: 'The story folder could not be removed (a file in it may be open).' }; }
    log('st-story', { step: 'remove', id });
    return { ok: true };
  }

  // ------------------------------------------------------------ 🎞 the storyboard
  function plan(id, count, style) {
    const s = loadStory(id); if (!s) return NOT_FOUND;
    if (jobs.has(id)) return { ok: false, error: 'BUSY', message: 'The storyboard is being made — stop it first.' };
    const look = story.STYLES[style] ? style : 'cinematic';
    const shots = story.makeShots(s, { count: Number(count) || 9, style: look });
    if (!shots.length) return { ok: false, error: 'NO_SHOTS', message: 'The story is too short to storyboard (it needs a few sentences).' };
    const old = loadBoard(id);
    const b = { style: look, count: shots.length, created_at: new Date().toISOString(), frames: shots.map((x) => ({ n: x.n, chapter: x.chapter, caption: x.caption, prompt: x.prompt, state: 'waiting' })) };
    // the pictures of the old board stay in frames/ (renamed by time) — a new plan never deletes the user's pictures
    if (old) log('st-board', { step: 'replan', id, frames: b.frames.length });
    saveBoard(id, b);
    log('st-board', { step: 'plan', id, frames: b.frames.length, style: look });
    return { ok: true, board: boardOut(b) };
  }
  function copyFrame(id, n, src) {
    const dir = path.join(dirOf(id), 'frames');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `frame-${String(n).padStart(2, '0')}-${Date.now()}${path.extname(src) || '.png'}`);
    fs.copyFileSync(src, dest);
    return dest;
  }
  async function makeOne(id, b, f, job) {
    f.state = 'making'; delete f.error; delete f.message;
    saveBoard(id, b);
    emit({ id, type: 'frame', n: f.n, frame: frameOut(f), made: b.frames.filter((x) => x.state === 'done').length, total: b.frames.length });
    let r;
    try { r = await h.makePicture({ prompt: f.prompt, size: { width: 1, height: 1 }, engine: b.engine || 'auto' }, 'studio-board'); }
    catch (e) { r = { ok: false, error: 'ERROR', message: 'Something went wrong while making the picture.' }; }
    const img = r && r.ok && r.images && r.images[0];
    if (img && img.path && fs.existsSync(img.path)) {
      try { f.path = copyFrame(id, f.n, img.path); } catch (_) { f.path = img.path; }
      f.state = 'done'; f.made_at = Date.now(); f.engine = r.engine || null;
    } else {
      f.state = 'failed'; f.error = (r && (r.code || r.error)) || 'ERROR';
      f.message = String((r && r.message) || 'The picture could not be made.').slice(0, 400);
      f.todo = String((r && r.hint) || '').slice(0, 300) || undefined;
    }
    saveBoard(id, b);
    emit({ id, type: 'frame', n: f.n, frame: frameOut(f), made: b.frames.filter((x) => x.state === 'done').length, total: b.frames.length });
    return f.state === 'done';
  }
  async function runJob(id, which) {
    const job = jobs.get(id);
    const b = loadBoard(id);
    let made = 0, failedInRow = 0, failedCode = null, lastMsg = '';
    for (const f of b.frames) {
      if (job.stop) break;
      if (which ? !which.includes(f.n) : f.state === 'done') continue;
      const ok = await makeOne(id, b, f, job);
      if (ok) { made++; failedInRow = 0; } else {
        failedInRow++; failedCode = f.error; lastMsg = f.message;
        // the same "not set up" failure twice in a row: stop instead of failing every frame the same way
        if (failedInRow >= 2 && /NOT_CONNECTED|NOT_READY|NO_ENGINE|LIMIT|NEED/.test(String(failedCode))) break;
      }
    }
    for (const f of b.frames) if (f.state === 'making') f.state = 'waiting';
    saveBoard(id, b);
    jobs.delete(id);
    const total = b.frames.length; const done = b.frames.filter((x) => x.state === 'done').length;
    const type = job.stop ? 'stopped' : failedInRow >= 2 ? 'failed' : 'done';
    log('st-board', { step: 'make', id, outcome: type, made, done, total, error: type === 'failed' ? failedCode : undefined });
    emit({ id, type, made: done, total, message: type === 'failed' ? lastMsg : undefined, error: type === 'failed' ? failedCode : undefined });
  }
  function make(id, frames, engine) {
    const s = loadStory(id); if (!s) return NOT_FOUND;
    const b = loadBoard(id); if (!b) return { ok: false, error: 'NO_BOARD', message: 'Plan the storyboard first (choose how many frames and the look).' };
    if (jobs.has(id)) return { ok: true, already: true, message: 'The storyboard is already being made.' };
    if (typeof h.makePicture !== 'function') return { ok: false, error: 'NO_PICTURES', message: 'Making pictures is not available in this build.' };
    if (engine && ['auto', 'sd', 'chatgpt', 'openai'].includes(engine)) { b.engine = engine; saveBoard(id, b); }
    const which = Array.isArray(frames) && frames.length ? frames.map(Number).filter((n) => b.frames.some((f) => f.n === n)) : null;
    const todo = which ? which.length : b.frames.filter((f) => f.state !== 'done').length;
    if (!todo) return { ok: true, nothing: true, message: 'Every frame is already made. Use 🔁 on a frame to make it again.' };
    jobs.set(id, { stop: false });
    runJob(id, which).catch(() => { jobs.delete(id); emit({ id, type: 'failed', message: 'Something went wrong while making the storyboard.' }); });
    return { ok: true, started: true, frames: todo };
  }
  function stop(id) {
    const j = jobs.get(id);
    if (!j) return { ok: true, running: false };
    j.stop = true;
    return { ok: true, stopping: true, message: 'Stopping after the picture being made now — everything made is kept.' };
  }
  function editFrame(id, n, p) {
    const s = loadStory(id); if (!s) return NOT_FOUND;
    const b = loadBoard(id); if (!b) return { ok: false, error: 'NO_BOARD', message: 'Plan the storyboard first.' };
    const f = b.frames.find((x) => x.n === Number(n)); if (!f) return { ok: false, error: 'NO_FRAME', message: `There is no frame ${n}.` };
    if (typeof p.prompt === 'string' && p.prompt.trim()) { f.prompt = p.prompt.trim().slice(0, 900); f.edited = true; }
    if (typeof p.caption === 'string') f.caption = p.caption.trim().slice(0, 300);
    saveBoard(id, b);
    if (p.remake) return make(id, [f.n]);
    return { ok: true, frame: frameOut(f) };
  }
  function status(id) {
    const b = loadBoard(id); if (!b) return loadStory(id) ? { ok: true, running: false, board: null } : NOT_FOUND;
    return { ok: true, running: jobs.has(id), made: b.frames.filter((f) => f.state === 'done').length, total: b.frames.length, failed: b.frames.filter((f) => f.state === 'failed').length };
  }
  function sheet(id, png) {
    if (!loadStory(id)) return NOT_FOUND;
    const m = String(png || '').match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return { ok: false, error: 'BAD_IMAGE', message: 'The storyboard picture could not be made.' };
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length > 60 * 1024 * 1024 || buf.subarray(1, 4).toString() !== 'PNG') return { ok: false, error: 'BAD_IMAGE', message: 'The storyboard picture could not be made.' };
    const f = path.join(dirOf(id), `storyboard-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`);
    try { fs.writeFileSync(f, buf); } catch (_) { return { ok: false, error: 'CANT_SAVE', message: 'The storyboard picture could not be saved (the disk may be full).' }; }
    log('st-board', { step: 'sheet', id, kb: Math.round(buf.length / 1024) });
    return { ok: true, path: f };
  }
  async function folder(id) {
    if (!loadStory(id)) return NOT_FOUND;
    if (typeof h.openPath !== 'function') return { ok: false, error: 'NO_OPEN' };
    const err = await h.openPath(dirOf(id));
    return err ? { ok: false, error: 'CANT_OPEN', message: 'The folder could not be opened.' } : { ok: true };
  }
  // The project's idea (4000 characters at most): the title, the chapters and the storyboard's moments — so the AIs
  // plan from the user's real story. The full text stays in the story folder.
  function ideaOf(s, b) {
    const parts = [`Make this story into a video (and anything else that fits): “${s.title}” — the user's own story (${s.words} words, ${s.chapters.length} chapter${s.chapters.length === 1 ? '' : 's'}).`];
    parts.push(`Chapters: ${s.chapters.map((c) => c.title).join('; ')}.`);
    if (b && b.frames.length) parts.push(`Storyboard (${b.frames.length} square frames, look: ${(story.STYLES[b.style] || {}).label || b.style}): ${b.frames.map((f) => `${f.n}. ${f.caption}`).join(' ')}`);
    else parts.push(`It begins: ${s.chapters[0].text.slice(0, 1200)}`);
    parts.push('Keep the author\'s story as it is; do not rewrite it.');
    return parts.join('\n').slice(0, 4000);
  }
  async function toProject(id, p) {
    const s = loadStory(id); if (!s) return NOT_FOUND;
    if (typeof h.createProject !== 'function') return { ok: false, error: 'NO_STUDIO', message: 'The Studio is not available.' };
    const idea = ideaOf(s, loadBoard(id));
    const r = await h.createProject({ idea, title: s.title.slice(0, 200), plan: p.plan === true, who: p.who });
    log('st-story', { step: 'project', id, ok: !!(r && r.ok), plan: p.plan === true });
    return r;
  }

  // ------------------------------------------------------------ IPC
  const safe = (fn) => async (_e, p) => { try { return (await fn(p || {})) || { ok: false }; } catch (e) { log('st-board', { step: 'ipc', outcome: 'error' }); return { ok: false, error: 'ERROR', message: 'Something went wrong — try again.' }; } };
  if (h.ipcMain) {
    h.ipcMain.handle('st:story-pick', safe(() => pick()));
    h.ipcMain.handle('st:story-open', safe((p) => (typeof p.path === 'string' && p.path ? importFile(p.path) : { ok: false, error: 'NO_PATH', message: 'No file was given.' })));
    h.ipcMain.handle('st:story-list', safe(() => list()));
    h.ipcMain.handle('st:story-get', safe((p) => full(String(p.id || ''))));
    h.ipcMain.handle('st:story-remove', safe((p) => remove(String(p.id || ''))));
    h.ipcMain.handle('st:board-plan', safe((p) => plan(String(p.id || ''), p.count, p.style)));
    h.ipcMain.handle('st:board-make', safe((p) => make(String(p.id || ''), p.frames, p.engine)));
    h.ipcMain.handle('st:board-stop', safe((p) => stop(String(p.id || ''))));
    h.ipcMain.handle('st:board-frame', safe((p) => editFrame(String(p.id || ''), p.n, p)));
    h.ipcMain.handle('st:board-status', safe((p) => status(String(p.id || ''))));
    h.ipcMain.handle('st:board-sheet', safe((p) => sheet(String(p.id || ''), p.png)));
    h.ipcMain.handle('st:story-folder', safe((p) => folder(String(p.id || ''))));
    h.ipcMain.handle('st:story-project', safe((p) => toProject(String(p.id || ''), p)));
  }
  return { importFile, pick, list, full, remove, plan, make, stop, editFrame, status, sheet, toProject, ideaOf, _jobs: jobs };
}

module.exports = { installStoryBoard, FILTERS };
