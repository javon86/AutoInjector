'use strict';
// test/st-story.test.js — 🎛️ Studio: reading the user's story (st-story.js) from every kind of file, and cutting it
// into storyboard shots. The fixtures are REAL files: a Word file made with python-docx, the same story converted by
// LibreOffice to .odt and PDF, a reportlab PDF (ASCII85 + Flate), Markdown, and text in UTF-8, UTF-16 and Windows-1252.
//      node test/st-story.test.js
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const S = require('../st-story');

let passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; console.log(`  ok   - ${m}`); } else { failed++; console.log(`  FAIL - ${m}`); } return c; }
const DIR = path.join(__dirname, 'fixtures', 'stories');
const read = (f) => S.readStory(f, fs.readFileSync(path.join(DIR, f)));
const CHAPTERS = ['Chapter One: The Lamp', 'Chapter Two: The Stranger', 'Chapter Three: The Light Goes Out'];

console.log('\n== every kind of file reads to the same story ==');
for (const f of ['keeper.docx', 'keeper.odt', 'keeper-libreoffice.pdf', 'keeper-reportlab.pdf', 'keeper.md', 'keeper.txt', 'keeper-utf16.txt', 'keeper-1252.txt']) {
  const r = read(f);
  assert(r.ok && r.title === "The Keeper's Light", `${f}: the title is "The Keeper's Light" (${r.title || r.error})`);
  assert(r.ok && JSON.stringify(r.chapters.map((c) => c.title)) === JSON.stringify(CHAPTERS), `${f}: three chapters with their names (${r.ok ? r.chapters.map((c) => c.title).join(' / ') : r.message})`);
  assert(r.ok && r.words === 189, `${f}: all 189 words, nothing lost or doubled (${r.words})`);
  assert(r.ok && /“Someone has been here,” she whispered/.test(r.text), `${f}: curly quotes and dialogue survive`);
  assert(r.ok && /Mara lit the lamp with shaking hands, and the beam swept across the sea just in time\.$/.test(r.chapters[2].text), `${f}: the last sentence is whole`);
}
const docx = read('keeper.docx');
assert(docx.kind === 'docx' && docx.kindLabel === 'Word document', 'a .docx says "Word document"');
assert(!/For everyone who waits/.test(docx.text), 'the dedication (front matter) is not part of the story');
assert(read('keeper-libreoffice.pdf').chapters[0].text.split('\n\n').length === 4, 'PDF: the four paragraphs of chapter one stay four paragraphs');

console.log('\n== plain-words refusals ==');
const bad = read('broken.docx');
assert(!bad.ok && bad.error === 'STORY_BAD_FILE' && /damaged/.test(bad.message) && /save it as a Word file/.test(bad.todo), `a damaged .docx: "${bad.message}"`);
const doc = S.readStory('old.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 1, 2, 3]));
assert(!doc.ok && doc.error === 'STORY_UNKNOWN_KIND' && /\.doc files/.test(doc.message) && /\.docx/.test(doc.todo), 'an old .doc: say to save it as .docx');
const empty = S.readStory('x.txt', Buffer.alloc(0));
assert(!empty.ok && empty.error === 'STORY_EMPTY', 'an empty file is refused');
const huge = S.readStory('x.txt', { length: S.MAX_FILE + 1 });
assert(!huge.ok && huge.error === 'STORY_TOO_BIG', 'a file over 40 MB is refused before it is read');
const scanned = S.readStory('scan.pdf', Buffer.from('%PDF-1.4\n1 0 obj << /Type /Page /Contents 2 0 R >> endobj\n2 0 obj << /Length 9 >> stream\nq 1 0 0 Q\nendstream endobj\ntrailer << >>\n%%EOF', 'latin1'));
assert(!scanned.ok && scanned.error === 'STORY_PDF_NO_TEXT' && /scanned/.test(scanned.message) && /Google Docs/.test(scanned.todo), 'a PDF with no text (scanned pages) says so and what to do');
const locked = S.readStory('locked.pdf', Buffer.from('%PDF-1.4\ntrailer << /Encrypt 5 0 R >>\n%%EOF', 'latin1'));
assert(!locked.ok && locked.error === 'STORY_PDF_LOCKED', 'a password-locked PDF says so');
// a zip that unpacks enormous is refused (zip bomb guard), never unpacked
{
  const big = zlib.deflateRawSync(Buffer.alloc(1)); const name = Buffer.from('word/document.xml');
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(big.length, 18); lh.writeUInt32LE(900 * 1024 * 1024, 22); lh.writeUInt16LE(name.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(big.length, 20); cd.writeUInt32LE(900 * 1024 * 1024, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(0, 42);
  const local = Buffer.concat([lh, name, big]); const central = Buffer.concat([cd, name]);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(central.length, 12); eocd.writeUInt32LE(local.length, 16);
  const r = S.readStory('bomb.docx', Buffer.concat([local, central, eocd]));
  assert(!r.ok && r.error === 'STORY_TOO_BIG', `a zip claiming 900 MB inside is refused (${r.error})`);
}
// no error message ever carries the story's own words
assert(![bad, doc, empty, scanned, locked].some((r) => /Mara|lighthouse/.test(JSON.stringify(r))), 'refusals never contain story text');

console.log('\n== a story with no headings ==');
const plain = S.readStory('notes.txt', Buffer.from('Ada walked to the harbour in the rain.\n\nThe ships were grey and silent.\n\nAda found the letter under a stone, sealed with red wax.\n\nShe opened it with cold fingers and read her own name.\n\nThen the lights of the town went out, one by one, and Ada ran.'));
assert(plain.ok && plain.chapters.length === 1 && plain.title === 'notes' && plain.words > 40, `no headings: one part, titled after the file (${plain.title}, ${plain.chapters.length} part)`);
const romans = S.readStory('r.txt', Buffer.from('I\n\nThe first night was cold and the sea was black.\n\nII\n\nThe second night the lamp burned gold and bright.\n\nIII\n\nOn the third night the ship came home at last.'));
assert(romans.ok && romans.chapters.map((c) => c.title).join(',') === 'I,II,III', `"I / II / III" lines are chapters (${romans.chapters.map((c) => c.title).join(',')})`);

console.log('\n== storyboard shots ==');
const shots = S.makeShots(docx, { count: 6, style: 'cinematic' });
assert(shots.length === 6 && shots.every((s, i) => s.n === i + 1), 'six shots, numbered 1–6');
assert(shots[0].chapter === CHAPTERS[0] && shots[5].chapter === CHAPTERS[2], 'they run through the story in order (first in chapter one, last in chapter three)');
assert(shots.every((s) => s.caption.length > 20 && docx.text.includes(s.caption)), 'each caption is a real sentence from the story');
assert(shots.every((s) => /cinematic film still/.test(s.prompt) && /square composition/.test(s.prompt)), 'every prompt asks for the chosen look and a square frame');
assert(shots.every((s) => /recurring characters: Mara, Tobias/.test(s.prompt)), 'the cast (Mara, Tobias) is in every prompt so the frames match');
assert(!shots.some((s) => /“|”/.test(s.prompt)), 'quotation marks are left out of the prompts');
assert(S.makeShots(docx, { count: 9, style: 'anime' }).every((s) => /anime key frame/.test(s.prompt)), 'another look → another style in the prompt');
assert(S.makeShots(docx, { count: 500 }).length <= 24, 'at most 24 frames');
assert(S.makeShots({ chapters: [] }, { count: 6 }).length === 0, 'no story → no shots (no crash)');
assert(Object.keys(S.STYLES).length >= 6 && Object.values(S.STYLES).every((x) => x.label && x.words), 'the looks offered each have a label and words');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
