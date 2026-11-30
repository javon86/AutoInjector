// 📏 Prove quality: a card on the 📊 report page (quality_proof.py). A blind benchmark of the book against
// human-written stories the author provides: matched excerpts, judged blind by every AI that did not write the book
// (both orders, hidden controls), with a win rate and its range, the AI-detection rate and a trust verdict. Also the
// readers' kit: the same blind excerpts as a printable survey, an answer sheet, a separate answer key, and an import
// of the readers' answers. app.js passes its helpers in (the same ones as section7c.js), so this module never reaches
// into app.js. All data is rendered with DOM APIs (never innerHTML with server data). It never blocks the book.

const pct = x => (x == null ? '–' : `${Math.round(100 * x)} %`);

export function proofCard(c) {
  const { h, clear } = c;
  const body = h('div', { 'aria-live': 'polite' }, c.loadingState('Loading the blind test…'));
  const sec = h('section', { class: 'card', 'data-testid': 'proof-card', 'aria-labelledby': 'proof-h' },
    h('h2', { id: 'proof-h' }, '📏 Prove quality (blind test)'), body);
  let files = [];
  let ov = null;
  const keep = { folder: '', words: null, calls: null };  // what the author typed survives a redraw
  const step = 'Prove quality';
  const fail = (box, e, retry) => clear(box).appendChild(c.problemBox(c.toProblem(e, { step }), retry ? { retry } : {}));
  const load = async () => {
    try { ov = await c.api('GET', c.bpath('/quality-proof')); } catch (e) { fail(body, e, load); return; }
    draw();
  };
  const readFiles = async list => Promise.all([...list].slice(0, 20).map(f => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res({ name: f.name, data: String(r.result).replace(/^data:[^,]*,/, '') });
    r.onerror = () => rej(new Error(`${f.name} could not be read`));
    r.readAsDataURL(f);
  })));
  const download = async (path, name) => {
    try {
      const blob = await c.api('GET', c.bpath(path), { blob: true });
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: name }); document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      c.toast(`Downloading ${name}`);
    } catch (e) { c.toast(`The download did not work: ${(c.toProblem(e, { step }) || {}).message || ''}`); }
  };

  function draw() {
    clear(body);
    body.appendChild(h('p', { class: 'small' }, 'Akọwe’s own reviewers giving the book a score is not proof. This test is: excerpts of the same length from your book and from human-written stories you choose (openings, middles and endings; titles removed, names and typography made the same) are compared blind by every AI that did not write the book. Each pair is shown both ways round, and hidden checks prove the judges can tell good from bad: a scrambled copy of your own passage must lose and a passage set against itself must tie. If the checks fail, the result says it cannot be trusted. Nothing in the book changes.'));
    if (!ov.written) { body.appendChild(h('p', { class: 'small muted' }, 'No chapters written yet.')); return; }
    if (ov.line) body.appendChild(h('p', { 'data-testid': 'proof-line' }, h('strong', null, ov.line)));
    inputs();
    if (ov.latest) result(ov.latest);
    kits();
    if ((ov.runs || []).length > 1) body.appendChild(h('details', null, h('summary', null, `Earlier blind tests (${ov.runs.length - 1})`),
      h('ul', { class: 'small' }, ov.runs.slice(1).map(r => h('li', null, `${fmt(c, r.at)} · your book’s share ${pct(r.rate)}${r.trustworthy ? '' : ' · ⚠️ not trustworthy'}`)))));
  }

  function inputs() {
    const d = ov.defaults || {};
    const folder = h('input', { type: 'text', id: 'proof-folder', 'data-testid': 'proof-folder', value: keep.folder, placeholder: 'A folder on this computer, e.g. C:\\Users\\me\\Documents\\Stories', style: 'min-width:18rem', oninput: () => { keep.folder = folder.value; } });
    const pick = h('input', { type: 'file', multiple: true, accept: '.txt,.md,.markdown,.docx,.odt,.pdf', 'aria-label': 'Or choose the story files', onchange: async () => {
      try { files = await readFiles(pick.files); c.announce(`${files.length} file(s) chosen`); } catch (e) { c.toast(e.message); files = []; }
    } });
    const words = h('select', { id: 'proof-words', 'aria-label': 'Words per excerpt' }, [150, 200, 300, 400, 500, 600].filter(n => n >= (d.words_min || 150) && n <= (d.words_max || 600)).map(n => h('option', { value: n, selected: n === (keep.words || d.excerpt_words || 300) }, `${n} words`)));
    words.addEventListener('change', () => { keep.words = Number(words.value); });
    const calls = h('input', { type: 'number', id: 'proof-calls', min: d.calls_min || 12, max: d.calls_max || 240, value: keep.calls || d.max_calls || 60, style: 'width:6rem', 'aria-label': 'Most AI messages', oninput: () => { keep.calls = Number(calls.value) || null; } });
    const plan = h('div', { class: 'rp-progress', 'data-testid': 'proof-plan' });
    const prog = h('div', { class: 'rp-progress' });
    const req = () => ({ folder: folder.value.trim() || null, files: files.length ? files : null, excerpt_words: Number(words.value), max_calls: Number(calls.value) });
    const judges = (ov.candidates || []);
    body.appendChild(h('h3', null, '1. The human stories to compare with'));
    body.appendChild(h('p', { class: 'small' }, 'Published or human-written short stories you own (.txt, .md, .docx, .odt or .pdf, each at least a few hundred words). They stay on this computer: only short excerpts are sent to the judging AIs.'));
    body.appendChild(h('div', { class: 'row' }, folder, pick));
    body.appendChild(h('div', { class: 'row small' }, h('label', { for: 'proof-words' }, 'Excerpts of '), words, h('label', { for: 'proof-calls' }, ' · at most '), calls, ' AI messages'));
    body.appendChild(h('p', { class: 'small muted' }, 'Judges: ', judges.length ? judges.map((j, i) => [i ? ' · ' : '', `${j.name}${j.wrote ? ' (wrote the book: never a judge)' : j.working ? '' : ' (not working now)'}`]) : 'no AI is connected (Settings).'));
    const startBtn = h('button', { type: 'button', class: 'primary', 'data-testid': 'proof-start', disabled: true }, '📏 Start the blind test');
    const checkBtn = h('button', { type: 'button', 'data-testid': 'proof-check', onclick: async () => {
      checkBtn.disabled = true; startBtn.disabled = true;
      try {
        const fc = await c.api('POST', c.bpath('/quality-proof/forecast'), { body: req() });
        clear(plan).appendChild(h('p', { class: fc.plan ? 'small' : 'words-warn small', 'data-testid': 'proof-forecast' }, fc.line));
        if ((fc.notes || []).length) plan.appendChild(h('ul', { class: 'small muted' }, fc.notes.map(n => h('li', null, n))));
        if ((fc.left_out || []).length) plan.appendChild(h('p', { class: 'small muted' }, 'Not judging: ', fc.left_out.map(x => `${x.name} (${x.why})`).join(' · ')));
        if (fc.plan) { startBtn.disabled = false; startBtn.textContent = `📏 Start the blind test (${fc.calls} AI messages)`; }
      } catch (e) { fail(plan, e); }
      checkBtn.disabled = false;
    } }, '🔎 Check what it will send');
    startBtn.onclick = async () => {
      startBtn.disabled = true;
      try {
        const j = await c.api('POST', c.bpath('/quality-proof'), { body: req() });
        watch(j, prog);
      } catch (e) { fail(prog, e); startBtn.disabled = false; }
    };
    const kitBtn = h('button', { type: 'button', 'data-testid': 'proof-kit', onclick: async () => {
      kitBtn.disabled = true;
      try { await c.api('POST', c.bpath('/quality-proof/kit'), { body: req() }); c.toast('The reader survey is ready'); await load(); } catch (e) { fail(plan, e); kitBtn.disabled = false; }
    } }, '🧑‍🤝‍🧑 Make a reader survey (no AI)');
    body.appendChild(h('h3', null, '2. Check, then start'));
    body.appendChild(h('div', { class: 'row' }, checkBtn, startBtn, kitBtn));
    body.appendChild(plan);
    body.appendChild(prog);
    if (ov.job) watch(ov.job, prog);
  }

  function watch(j, prog) {
    const stop = h('button', { type: 'button', 'data-testid': 'proof-stop', onclick: async () => {
      stop.disabled = true;
      try { await c.api('POST', c.bpath(`/quality-proof/job/${encodeURIComponent(j.id)}/cancel`), { body: {} }); } catch (e) { stop.disabled = false; }
    } }, '⏹ Stop');
    const holder = h('div');
    clear(prog).append(holder, stop);
    c.pollQualityJob(c.bpath(`/quality-proof/job/${encodeURIComponent(j.id)}`), holder).then(async end => {
      stop.remove();
      if (end.status === 'done') { c.toast('The blind test has finished'); c.announce('The blind test has finished'); await load(); return; }
      if (end.status === 'cancelled') { clear(prog).appendChild(h('p', { class: 'small muted' }, 'Stopped. Nothing was saved.')); return; }
      clear(prog).appendChild(c.problemBox({ code: (end.error || {}).code || 'PROOF_FAILED', message: (end.error || {}).message || end.phase, where: { step } }));
    }).catch(e => fail(prog, e));
  }

  function result(r) {
    const s = r.stats || {};
    body.appendChild(h('h3', null, 'The latest blind test'));
    body.appendChild(h('p', { class: r.trustworthy ? 'small' : 'words-warn small', 'data-testid': 'proof-trust' },
      r.trustworthy ? '✔ Trustworthy: the hidden checks passed.' : '⚠️ Not trustworthy: see why below.', ` · ${fmt(c, r.at)}`,
      ov.stale ? ' · ⚠️ a chapter changed since this test' : ''));
    body.appendChild(h('ul', { 'data-testid': 'proof-lines' }, (r.lines || []).map(x => h('li', { class: /^⚠️/.test(x) ? 'words-warn' : '' }, x))));
    const rub = (s.rubric || []).filter(x => x.book != null);
    if (rub.length) body.appendChild(h('div', { class: 'table-wrap' }, h('table', { class: 'rp-table', 'data-testid': 'proof-rubric' },
      h('caption', { class: 'small' }, 'The judges’ scores from 1 to 10 (average, judges that passed their checks).'),
      h('thead', null, h('tr', null, ['', 'Your book', 'Human stories'].map(x => h('th', null, x)))),
      h('tbody', null, rub.map(x => h('tr', null, h('th', { scope: 'row' }, x.label), h('td', { class: 'num' }, String(x.book)), h('td', { class: 'num' }, x.other == null ? '–' : String(x.other))))))));
    if ((s.judges || []).length) body.appendChild(h('details', null, h('summary', null, 'Each judge and its hidden checks'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'rp-table', 'data-testid': 'proof-judges' },
        h('thead', null, h('tr', null, ['Judge', 'Answers', 'Shown-first chosen', 'Scrambled copy lost', 'Identical = tie', 'Counted'].map(x => h('th', null, x)))),
        h('tbody', null, s.judges.map(j => h('tr', { class: j.trusted ? '' : 'low' }, h('th', { scope: 'row' }, j.name),
          h('td', { class: 'num' }, `${j.answered} of ${j.asked}`), h('td', { class: 'num' }, `${pct(j.position.rate)}${j.position.biased ? ' ⚠️' : ''}`),
          h('td', { class: 'num' }, `${j.controls.degraded.original_won} of ${j.controls.degraded.n}`),
          h('td', { class: 'num' }, `${j.controls.same.n - j.controls.same.decided} of ${j.controls.same.n}`), h('td', null, j.trusted ? '✔' : '✖ left out'))))))));
    body.appendChild(h('div', { class: 'row' }, h('button', { type: 'button', 'data-testid': 'proof-md', onclick: () => download('/quality-proof/report.md', 'Quality proof.md') }, '⬇ Markdown')));
  }

  function kits() {
    const ks = ov.kits || [];
    if (!ks.length) return;
    body.appendChild(h('h3', null, '🧑‍🤝‍🧑 Reader surveys'));
    body.appendChild(h('p', { class: 'small' }, 'Give real readers the survey (print it or send the file) and the answer sheet. The passages carry no names, the questions are in random order and the sides are mixed; one question is an attention check. Keep the answer key to yourself. Then bring the filled-in answer sheets back here.'));
    for (const k of ks.slice(0, 3)) {
      const dl = (file, name) => h('button', { type: 'button', onclick: () => download(`/quality-proof/kit/${encodeURIComponent(k.id)}/${file}`, `${k.id} - ${name}`) }, name);
      const box = h('textarea', { rows: 3, 'aria-label': 'The readers’ answers (CSV)', placeholder: 'reader,question,better,ai_written', style: 'width:100%' });
      const pickA = h('input', { type: 'file', accept: '.csv,.txt,.json', 'aria-label': 'Or choose the answers file', onchange: () => { const f = pickA.files[0]; if (!f) return; const r = new FileReader(); r.onload = () => { box.value = String(r.result); }; r.readAsText(f); } });
      const out = h('div', { class: 'rp-progress' });
      const imp = h('button', { type: 'button', 'data-testid': 'proof-import', onclick: async () => {
        imp.disabled = true;
        try { await c.api('POST', c.bpath(`/quality-proof/kit/${encodeURIComponent(k.id)}/answers`), { body: { text: box.value } }); c.toast('The readers’ answers are counted'); await load(); } catch (e) { fail(out, e); imp.disabled = false; }
      } }, '📥 Count the answers');
      body.appendChild(h('div', { class: 'rp-reviewer', 'data-testid': 'proof-kit-row' },
        h('p', { class: 'small' }, h('strong', null, `${k.id}`), ` · ${fmt(c, k.at)} · ${k.questions} question(s), excerpts of ${k.words} words`),
        k.results ? h('p', { class: 'small', 'data-testid': 'proof-readers' }, h('strong', null, k.results.line)) : null,
        h('div', { class: 'row' }, dl('survey.html', 'Reading survey.html'), dl('survey.txt', 'Reading survey.txt'), dl('answer-sheet.csv', 'Answer sheet.csv'), dl('answer-key.json', 'Answer key (keep it to yourself).json')),
        h('details', null, h('summary', null, 'Bring back the readers’ answers'), box, h('div', { class: 'row' }, pickA, imp), out)));
    }
  }

  load();
  return sec;
}

function fmt(c, iso) { try { return c.fmtTime(iso); } catch { return iso || ''; } }
