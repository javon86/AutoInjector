'use strict';
/*
 * yt-pronounce.js — 📺 🗣 The pronunciation dictionary: per channel, "word = how to say it" (e.g. "Nguyen = win",
 * "GIF = jif", "Akọwe = ah-kaw-weh"). It is applied to each scene's narration just before the voice reads it — the
 * script, the captions and the description keep the real spelling. Whole words only (a word inside another word is
 * left alone), any letter case, the longest entries first. Pure, no I/O.
 */
const { contentOf, normWords } = require('./yt-content-settings');

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** text with every dictionary word replaced → { text, changed } */
function applyPronunciation(text, words) {
  const list = normWords(words).map((w) => ({ word: w.word.normalize('NFC'), say: w.say })).sort((a, b) => b.word.length - a.word.length);
  let out = String(text || '').normalize('NFC');
  let changed = 0;
  if (!list.length || !out) return { text: out, changed };
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${list.map((w) => esc(w.word)).join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
  const map = new Map(list.map((w) => [w.word.toLowerCase(), w.say]));
  out = out.replace(re, (m) => { const say = map.get(m.toLowerCase()); if (say == null) return m; changed++; return say; });
  return { text: out, changed };
}

function createPronounce({ store, log = () => {} } = {}) {
  function get(chId) {
    const ch = store.getChannel(chId);
    if (!ch) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    const p = contentOf(ch).pronunciation;
    return { ok: true, on: p.on, words: p.words };
  }
  function save(chId, { words, on } = {}) {
    const ch = store.getChannel(chId);
    if (!ch) return { ok: false, error: 'NO_CHANNEL', message: 'That channel was not found.' };
    const cur = contentOf(ch);
    const next = { on: typeof on === 'boolean' ? on : cur.pronunciation.on, words: words === undefined ? cur.pronunciation.words : normWords(words) };
    const r = store.saveChannel({ id: ch.id, content: Object.assign({}, cur, { pronunciation: next }) });
    if (!r.ok) return r;
    log('yt-pronounce', { channel: ch.id, step: 'saved', words: next.words.length, on: next.on });
    return { ok: true, on: next.on, words: contentOf(r.channel).pronunciation.words, message: 'Saved. It is used for every voice made from now on (🔁 Remake → Voice for an episode already made).' };
  }
  function test(chId, text) {
    const g = get(chId);
    if (!g.ok) return g;
    const r = applyPronunciation(String(text || '').slice(0, 3000), g.on ? g.words : []);
    return { ok: true, text: r.text, changed: r.changed, on: g.on };
  }
  const extension = {
    name: 'pronunciation',
    voiceScene(scene, opts, ch) {
      const p = contentOf(ch).pronunciation;
      if (!p.on || !p.words.length || !scene) return scene;
      const r = applyPronunciation(scene.narration, p.words);
      return r.changed ? Object.assign({}, scene, { narration: r.text }) : scene;
    },
  };
  return { get, save, test, extension };
}

module.exports = { createPronounce, applyPronunciation };
