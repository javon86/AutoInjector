'use strict';
/*
 * av-ease.js — 🧑‍🎨 Avatars, the "easy" part (features 13–17). Installed by av-main.js (install(ext)); the tab side is
 * av-ease-ui.js. Pure Node: every AI answer comes through ext.askOne (the same pane path as 🧠 planning) or, for a
 * picture, ext.askPane(who, text, { attach }).
 *
 *   13 🚀 quick-start templates + 🎲 Surprise me   av:templates · av:start · av:surprise
 *   14 🪜 guided steps + what's missing            av:progress · av:fill-gaps (an AI fills EMPTY fields only)
 *   15 💬 say it in plain words + 🔁 again with…   av:words (split into outfit / pose / place / …) · av:again
 *   16 📥 drag & drop a picture                    av:drop (pose from a photo, describe an outfit / a place → preset,
 *                                                   a face → reference, only with the consent tick)
 *   17 🎙 interview your character                 av:interview (in character; new facts come back as SUGGESTIONS)
 *                                                   · av:interview-keep (the user keeps one: never over their own words)
 *
 * The user's own text is never overwritten by an AI (av-store mergeProfile keeps every 'user' field).
 * Logs: ids, steps, codes and numbers only — never profile text, a prompt, an answer or a path.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const storeLib = require('./av-store');
const pipelineLib = require('./yt-pipeline'); // parseJson (lenient)

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const ASK_ORDER = ['claude', 'chatgpt', 'gemini', 'local'];
const RENDER_KEYS = ['outfit', 'pose', 'place', 'expression', 'camera', 'lighting', 'style', 'aspect'];
const ASPECTS = ['portrait', 'square', 'landscape', 'wide', 'tall'];
const DROP_TARGETS = ['pose', 'outfit', 'place', 'face'];
const MAX_DROP = 15 * 1024 * 1024;

// ============================================================ 13 · quick-start templates
const T = (id, emoji, label, idea, starter) => Object.freeze({ id, emoji, label, idea, wardrobe: starter.wardrobe || [], poses: starter.poses || [], places: starter.places || [], style: starter.style || '' });
const TEMPLATES = Object.freeze([
  T('hero', '🦸', 'Hero', 'A hero: brave but not flawless — a clear goal, a real weakness, a face people remember. Give them a reason to fight that is personal.',
    { wardrobe: [['Adventure gear', 'practical travel clothes, a worn jacket, sturdy boots']], poses: [['Ready stance', 'standing tall, weight forward, ready to act']], places: [['Hilltop at dawn', 'a windy hilltop at dawn, a valley below']], style: 'cinematic' }),
  T('villain', '🦹', 'Villain', 'A villain who believes they are right: a clear, almost sympathetic motive, a striking look, a calm, dangerous presence. Not evil for its own sake.',
    { wardrobe: [['Signature coat', 'a long dark tailored coat with one bold detail']], poses: [['Looking down', 'looking down at the viewer, hands folded behind the back']], places: [['High office', 'a high office at night, city lights through tall windows']], style: 'cinematic' }),
  T('sidekick', '🤝', 'Sidekick', 'A loyal sidekick: funny, practical, with skills the hero lacks and a small dream of their own. Warm, quick to react, easy to like.',
    { wardrobe: [['Everyday', 'comfortable layered clothes with lots of pockets']], poses: [['Thumbs up', 'grinning, giving a thumbs up']], places: [['Workshop', 'a cluttered, cosy workshop']], style: 'digital painting' }),
  T('youtube-host', '📺', 'YouTube host', 'A recurring YouTube host: friendly and recognisable at a glance, a clear speaking style and catchphrases, a look that works in a thumbnail (bold colours, readable face).',
    { wardrobe: [['On camera', 'a bright, simple top in one bold colour']], poses: [['Talking to camera', 'facing the camera, mid-sentence, one hand gesturing']], places: [['Studio desk', 'a tidy studio desk with soft lights and a plant']], style: 'photo' }),
  T('mascot', '🐾', 'Mascot', 'A mascot: a simple, friendly, instantly readable design (could be an animal or a creature), a few strong shapes and colours, a big personality in one trait.',
    { wardrobe: [['Brand colours', 'a scarf and cap in the brand colours']], poses: [['Waving', 'waving happily at the viewer']], places: [['Plain backdrop', 'a clean, plain coloured background']], style: '3D render' }),
  T('childrens-book', '📚', 'Children\'s-book character', 'A children\'s-book character: gentle, curious, simple shapes, a soft colour palette, a small everyday problem to solve, kind to others.',
    { wardrobe: [['Favourite outfit', 'a knitted jumper and dungarees']], poses: [['Curious', 'leaning forward, looking at something small with wonder']], places: [['Garden', 'a sunny garden with tall flowers']], style: 'watercolour' }),
  T('realistic', '🧑', 'Realistic person', 'A realistic, ordinary person: a believable job, a believable face with small imperfections, real-world clothes and a life that could happen. Not based on any real person.',
    { wardrobe: [['Casual', 'jeans and a plain shirt']], poses: [['Relaxed', 'standing relaxed, hands in pockets']], places: [['City street', 'a city street on an overcast afternoon']], style: 'photo' }),
  T('anime', '🌸', 'Anime', 'An anime-style character: an expressive face, a distinctive hairstyle and colour, a clear archetype with a twist, a signature item.',
    { wardrobe: [['School uniform', 'a neat school uniform with one personal touch']], poses: [['Dynamic', 'a dynamic pose, hair and clothes moving in the wind']], places: [['Rooftop', 'a school rooftop at sunset']], style: 'anime' }),
  T('fantasy', '🐉', 'Fantasy', 'A fantasy character: a place in a magical world (a guild, a kingdom, a wild land), a skill or gift, a cost that comes with it, and a look full of craft detail.',
    { wardrobe: [['Travelling cloak', 'a hooded travelling cloak over leather armour']], poses: [['Casting', 'raising one hand, a faint glow at the fingertips']], places: [['Ancient forest', 'an ancient forest with mossy stones and shafts of light']], style: 'digital painting' }),
  T('sci-fi', '🚀', 'Sci-fi', 'A science-fiction character: a role on a ship, a station or a future city, technology that shapes their body or life, and a very human worry.',
    { wardrobe: [['Flight suit', 'a fitted flight suit with patches and a worn harness']], poses: [['At the console', 'leaning over a glowing console']], places: [['Space station', 'a space station corridor with a window onto a planet']], style: 'cinematic' }),
]);
function templateOf(id) { return TEMPLATES.find((t) => t.id === String(id || '')) || null; }
function presetsOf(t, kind) { return (t[kind] || []).map(([name, text]) => ({ name, text })); }
function templateView(t) { return { id: t.id, emoji: t.emoji, label: t.label, idea: t.idea, style: t.style, wardrobe: presetsOf(t, 'wardrobe'), poses: presetsOf(t, 'poses'), places: presetsOf(t, 'places') }; }
function templateText(t, text) {
  return [t ? `Starting point (${t.label}): ${t.idea}${t.style ? ` Pictures will mostly be in a ${t.style} style.` : ''}` : '', String(text || '').trim() ? `The person's own words (these come first):\n${String(text).trim()}` : ''].filter(Boolean).join('\n\n');
}

// ============================================================ 13 · 🎲 surprise me (a seed of random ideas)
const POOLS = Object.freeze({
  who: ['a retired astronaut', 'a night-shift baker', 'a lighthouse keeper', 'a street magician', 'a beekeeper', 'a court translator', 'a deep-sea diver', 'a travelling tailor', 'a museum night guard', 'a storm chaser', 'a mapmaker', 'a puppet maker', 'a tram driver', 'a forest ranger', 'a radio DJ', 'a clockmaker', 'a chess hustler', 'a ferry captain', 'a perfumer', 'a stunt double'],
  where: ['in a floating market town', 'in a city built on old bridges', 'on a tiny northern island', 'in a desert research station', 'in a rainy harbour city', 'in a mountain monastery', 'on a generation starship', 'in a village where it is always autumn', 'in a 1920s seaside resort', 'in a city under a glass dome', 'in a jungle river port', 'in a snowed-in railway hotel'],
  quirk: ['collects broken compasses', 'hums when lying', 'never sits with their back to a door', 'names every plant they meet', 'keeps a diary in a code nobody else knows', 'is terrified of birds', 'always carries spare buttons', 'can\'t whistle and keeps trying', 'talks to the moon', 'writes letters they never send'],
  look: ['a silver streak in dark curly hair', 'a scar shaped like a crescent on one cheek', 'mismatched eyes', 'freckles across the nose and hands', 'a burn mark on the left forearm', 'very tall and stooping a little', 'a gap between the front teeth', 'tattooed star charts on both wrists', 'close-cropped white hair at a young age', 'round glasses held together with wire'],
  want: ['wants to find a missing sibling', 'wants to win back a lost family business', 'wants to be forgiven for an old mistake', 'wants to see the sea for the first time', 'wants to finish what a mentor started', 'wants to leave home and is afraid to', 'wants to prove an old legend is true', 'wants a quiet life and keeps getting dragged out of it'],
  genre: ['cozy mystery', 'adventure', 'comedy', 'fairy tale', 'space opera', 'ghost story', 'slice of life', 'heist', 'myth retold', 'steampunk'],
});
/** mulberry32: the same seed → the same ideas (so 🎲 again is a new seed, and a seed can be shared) */
function rng(seed) { let a = (Number(seed) >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function surpriseIdeas(seed) {
  const s = Number.isFinite(Number(seed)) && Number(seed) > 0 ? Math.floor(Number(seed)) % 4294967296 : crypto.randomBytes(4).readUInt32BE(0) || 1;
  const r = rng(s);
  const pick = (k) => POOLS[k][Math.floor(r() * POOLS[k].length)];
  const ideas = { who: pick('who'), where: pick('where'), quirk: pick('quirk'), look: pick('look'), want: pick('want'), genre: pick('genre') };
  return { seed: s, ideas, text: `${ideas.who} ${ideas.where}, who ${ideas.quirk} and ${ideas.want}; ${ideas.look}. Genre: ${ideas.genre}.` };
}
function surpriseText(sp, t) {
  return [`🎲 Surprise me: invent an original, surprising character. Starting ideas — use them, twist them or combine them, but make it your own:\n${sp.text}`, t ? `Kind of character: ${t.label} — ${t.idea}` : ''].filter(Boolean).join('\n\n');
}

// ============================================================ 14 · guided steps + what's missing
const STEPS = Object.freeze([
  { key: 'idea', label: 'Idea', view: 'profile', hint: 'Give it a name or a few words about who it is.' },
  { key: 'plan', label: 'Plan', view: 'pitches', hint: 'Plan it with the AIs, or fill in the profile yourself.' },
  { key: 'face', label: 'Face', view: 'look', hint: 'Make reference pictures and pick the main face (★ Use this).' },
  { key: 'looks', label: 'Looks', view: 'render', hint: 'Make a first picture: an outfit, a pose, a place.' },
  { key: 'use', label: 'Use', view: 'used', hint: 'Send it to a book, make it a YouTube host, or bring a picture to life.' },
]);
const FACE_PATHS = ['identity_text', 'appearance.face', 'appearance.eyes', 'appearance.hair', 'appearance.skin', 'appearance.physique'];
function progressOf(a) {
  const flat = storeLib.flatten(a.profile);
  const filled = Object.keys(flat).length, total = storeLib.PATHS.length;
  const done = {
    idea: filled > 0 || (a.name && a.name !== 'New avatar'),
    plan: !!(a.plan && a.plan.ok !== false && Array.isArray(a.plan.pitches) && a.plan.pitches.some((p) => p && p.profile)) || filled >= Math.ceil(total * 0.6),
    face: a.look.refs.some((r) => r.main),
    looks: a.renders.length > 0,
    use: a.used_in.length > 0,
  };
  const steps = STEPS.map((s) => ({ key: s.key, label: s.label, view: s.view, hint: s.hint, done: !!done[s.key] }));
  const next = steps.find((s) => !s.done) || null;
  for (const s of steps) s.current = !!next && s.key === next.key;
  const groups = storeLib.GROUPS.map((g) => {
    const fs2 = storeLib.FIELDS.filter((f) => f.group === g.key);
    return { key: g.key, label: g.label, filled: fs2.filter((f) => flat[f.path] !== undefined).length, total: fs2.length };
  });
  const missing = storeLib.FIELDS.filter((f) => flat[f.path] === undefined).map((f) => ({ path: f.path, label: f.label, group: f.group, face: FACE_PATHS.includes(f.path) }));
  return { steps, next: next ? next.key : null, filled, total, percent: Math.round((filled / total) * 100), groups, missing, face_missing: missing.filter((m) => m.face).map((m) => m.path) };
}
function gapPrompt(a, paths) {
  const flat = storeLib.flatten(a.profile);
  const want = paths.map((p) => `"${p}": ${storeLib.FIELD_BY_PATH[p].kind === 'list' ? '["…"]' : storeLib.FIELD_BY_PATH[p].kind === 'rels' ? '[{"with": "", "tension": "", "history": ""}]' : '"…"'}  (${storeLib.FIELD_BY_PATH[p].label}: ${storeLib.FIELD_BY_PATH[p].help})`);
  return [
    'You are helping a person finish an avatar: a character with a fixed look that will be drawn again and again and may appear in a book or a video.',
    `What is already written (keep it all true — do not contradict it):\n${clip(JSON.stringify(flat), 6000) || '(nothing yet)'}`,
    `Fill ONLY these empty fields, specific and consistent with the rest. Appearance must be concrete enough to draw the same face every time. Never base the look on a real, famous person.\n${want.join('\n')}`,
    'Answer with JSON only, nothing else: one object whose keys are exactly the field paths above.',
  ].join('\n\n');
}

// ============================================================ 15 · say it in plain words / again with…
const WORDS = Object.freeze({
  expression: ['laughing', 'smiling', 'grinning', 'serious', 'thoughtful', 'surprised', 'angry', 'sad', 'crying', 'determined', 'shy', 'scared', 'worried', 'calm', 'neutral', 'bored', 'confused', 'proud', 'smirking'],
  camera: [['extreme close-up', 'extreme close-up'], ['close-up', 'close-up of the face'], ['close up', 'close-up of the face'], ['portrait', 'portrait (head and shoulders)'], ['head and shoulders', 'portrait (head and shoulders)'], ['half body', 'half body'], ['waist-up', 'half body'], ['waist up', 'half body'], ['full body', 'full body'], ['full-body', 'full body'], ['from below', 'from a low angle'], ['low angle', 'from a low angle'], ['from above', 'from a high angle'], ['high angle', 'from a high angle'], ['side profile', 'side profile'], ['in profile', 'side profile'], ['three-quarter', 'three-quarter view'], ['wide shot', 'full body']],
  lighting: [['golden hour', 'golden hour'], ['sunset', 'golden hour'], ['sunrise', 'golden hour'], ['candle', 'candle light'], ['candlelight', 'candle light'], ['neon', 'night, city lights'], ['city lights', 'night, city lights'], ['at night', 'night, city lights'], ['overcast', 'overcast'], ['studio light', 'studio light'], ['dramatic', 'dramatic, high contrast'], ['daylight', 'soft daylight'], ['sunny', 'soft daylight']],
  style: [['photo', 'photo'], ['photograph', 'photo'], ['realistic', 'photo'], ['cinematic', 'cinematic'], ['anime', 'anime'], ['comic', 'comic book'], ['watercolour', 'watercolour'], ['watercolor', 'watercolour'], ['oil painting', 'oil painting'], ['3d', '3D render'], ['digital painting', 'digital painting']],
  aspect: [['square', 'square'], ['1:1', 'square'], ['16:9', 'wide'], ['widescreen', 'wide'], ['wide', 'wide'], ['9:16', 'tall'], ['phone wallpaper', 'tall'], ['vertical', 'tall'], ['landscape', 'landscape'], ['3:2', 'landscape'], ['2:3', 'portrait']],
  pose: ['sitting', 'standing', 'walking', 'running', 'leaning', 'kneeling', 'waving', 'jumping', 'dancing', 'lying', 'crouching', 'reading', 'holding', 'pointing', 'arms crossed', 'hands in pockets', 'looking over the shoulder', 'reaching', 'climbing', 'riding'],
});
const CLOTHES = /\b(coat|raincoat|jacket|dress|suit|shirt|t-shirt|hoodie|sweater|jumper|uniform|armou?r|cloak|robe|gown|jeans|trousers|skirt|hat|boots|scarf|kimono|tuxedo|overalls|dungarees|apron|vest|cape|costume|outfit|pyjamas|swimsuit|leather|sneakers|trainers|gloves|blazer|cardigan|parka|sari|hijab|helmet|glasses)\b/i;
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const has = (t, w) => new RegExp(`(^|[^a-z])${esc(w)}($|[^a-z])`, 'i').test(t);
/**
 * Offline rules (no AI): "Mara in a red raincoat on a rainy pier, laughing, close-up" → { outfit: 'a red raincoat',
 * place: 'on a rainy pier', expression: 'laughing', camera: 'close-up of the face' }. Saved presets are matched by name.
 */
function splitByRules(text, a) {
  const out = {};
  let rest = ` ${String(text || '').replace(/\s+/g, ' ').trim()} `;
  const take = (k, v, found) => { if (!out[k] && v) out[k] = v; if (found) rest = rest.replace(new RegExp(esc(found), 'i'), ' '); };
  // presets by name first (they carry the user's own description)
  for (const [kind, k] of [['wardrobe', 'outfit'], ['poses', 'pose'], ['places', 'place']]) {
    for (const p of (a && a[kind]) || []) if (p.name && p.name.length >= 3 && has(rest, p.name)) { take(k, p.id, p.name); break; }
  }
  for (const k of ['camera', 'lighting', 'style', 'aspect']) {
    for (const [w, v] of WORDS[k]) if (has(rest, w)) { take(k, v, w); break; }
  }
  for (const w of WORDS.expression) if (has(rest, w)) { take('expression', w, w); break; }
  const name = String((a && a.name) || '').trim();
  for (let part of rest.split(/[,;]/).map((x) => x.trim()).filter(Boolean)) {
    if (name && part.toLowerCase().startsWith(name.toLowerCase())) part = part.slice(name.length).trim();
    let m;
    // an outfit: "wearing / dressed in …", or "in a … <clothing word>"
    if (!out.outfit && (m = /\b(wearing|dressed in|in)\s+((?:an?|his|her|their|a pair of)\s+.+?)(?=\s+\b(?:on|at|by|under|inside|near|in)\s+(?:the|an?|his|her|their)\b|$)/i.exec(part))
      && (m[1].toLowerCase() !== 'in' || CLOTHES.test(m[2]))) { out.outfit = m[2].trim(); part = part.replace(m[0], ' ').trim(); }
    if (!out.place && (m = /\b(on|at|by|under|inside|near|in)\s+((?:the|an?)\s+.+)$/i.exec(part))) { out.place = `${m[1].toLowerCase() === 'in' ? 'in ' : `${m[1].toLowerCase()} `}${m[2].trim()}`; part = part.replace(m[0], ' ').trim(); }
    if (!out.pose && part && WORDS.pose.some((x) => has(part, x))) out.pose = part.replace(/^(is|was)\s+/i, '').trim();
  }
  for (const k of ['outfit', 'place', 'pose']) if (out[k] && typeof out[k] === 'string') out[k] = clip(out[k], 400);
  return out;
}
function wordsPrompt(a, text) {
  const pres = (kind) => (a[kind] || []).map((p) => `${p.id} = ${clip(p.name, 60)}`).join('; ') || 'none';
  return [
    `Split this request for a picture of the character "${clip(a.name, 80)}" into its parts. Keep the person's own words where you can.`,
    `The request:\n${clip(text, 1200)}`,
    `Saved outfits: ${pres('wardrobe')}\nSaved poses: ${pres('poses')}\nSaved places: ${pres('places')}\nIf the request means one of those, answer with its id.`,
    'Answer with JSON only: {"outfit": "", "pose": "", "place": "", "expression": "", "camera": "", "lighting": "", "style": "", "aspect": "portrait|square|landscape|wide|tall"}. Leave a part empty ("") when the request does not say it. Never describe the face or the body: those never change.',
  ].join('\n\n');
}
function cleanSettings(j, a) {
  const out = {};
  if (!isObj(j)) return out;
  for (const k of RENDER_KEYS) {
    const v = j[k];
    if (v == null || typeof v === 'object') continue;
    const s = clip(v, k === 'expression' || k === 'camera' || k === 'lighting' || k === 'style' ? 200 : 400);
    if (!s || /^(none|n\/a|-|any)$/i.test(s)) continue;
    if (k === 'aspect') { const m = ASPECTS.find((x) => x === s.toLowerCase()) || ((WORDS.aspect.find(([w]) => has(s, w)) || [])[1]); if (m) out.aspect = m; continue; }
    out[k] = s;
  }
  // a preset id the AI named must be the avatar's own
  for (const [kind, k] of [['wardrobe', 'outfit'], ['poses', 'pose'], ['places', 'place']]) {
    const p = out[k] && (a[kind] || []).find((x) => x.id === out[k] || x.name.toLowerCase() === String(out[k]).toLowerCase());
    if (p) out[k] = p.id;
  }
  return out;
}
const CHANGE_WORDS = { outfit: /\b(wear|wearing|dress|dressed|outfit|clothes|coat|jacket|shirt|suit|hat|armou?r|uniform)\b/i, place: /\b(at|on|in|inside|by|under|place|background|beach|city|forest|room|street|night sky|mountain|park|market|kitchen)\b/i, pose: /\b(sitting|standing|walking|running|leaning|kneeling|waving|jumping|dancing|lying|crouching|pose)\b/i, expression: new RegExp(`\\b(${WORDS.expression.join('|')}|expression|mood)\\b`, 'i'), camera: /\b(close-?up|portrait|full body|half body|angle|profile|camera|shot)\b/i, lighting: /\b(night|sunset|sunrise|golden hour|candle|neon|light|lighting|dark|overcast|sunny)\b/i, style: /\b(anime|watercolou?r|comic|oil painting|3d|cinematic|photo|style)\b/i };

// ============================================================ 17 · interview
function interviewPrompt(a, question, history) {
  const p = a.profile;
  const flat = storeLib.flatten(p);
  const voice = Object.fromEntries(Object.entries(flat).filter(([k]) => k.startsWith('voice.')));
  const rest = Object.fromEntries(Object.entries(flat).filter(([k]) => !k.startsWith('voice.')));
  const past = (history || []).map((x) => `Q: ${clip(x.q, 400)}\nA: ${clip(x.a, 700)}`).join('\n\n');
  return [
    `You are playing ${clip(a.name, 80)}, a character, in an interview. Answer IN CHARACTER, in first person, in their voice (below): their rhythm, register, words and habits; never the words they would never use. Stay consistent with everything already known. You may invent new details where the profile is silent — keep them small and believable.`,
    `Their voice card:\n${clip(JSON.stringify(voice), 2000) || '(not written yet — find a voice that fits the profile)'}`,
    `Everything known about them:\n${clip(JSON.stringify(rest), 5000) || '(very little yet)'}`,
    past ? `The interview so far:\n${past}` : '',
    `The interviewer asks:\n${clip(question, 1000)}`,
    `Answer with JSON only: {"answer": "what ${clip(a.name, 60)} says (1–6 sentences, in character)", "facts": [{"field": "a field path", "text": "a NEW fact your answer revealed, written as profile text"}]}. Only list facts that are new (not already known). Field paths: ${storeLib.PATHS.join(', ')}.`,
  ].filter(Boolean).join('\n\n');
}

// ============================================================ 16 · drop a picture
function sniff(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.length > 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return '.webp';
  return null;
}
function describePrompt(target, name) {
  const what = target === 'outfit' ? 'the OUTFIT the person in this picture is wearing (garments, colours, materials, fit, shoes, accessories) — not their face, body, age or hair' : 'the PLACE in this picture (where it is, the setting, time of day, weather, light, mood, key details) — ignore any people';
  return `Describe ${what}, so it can be drawn again on another character. ${name ? `It will be saved as "${clip(name, 60)}". ` : ''}Answer with JSON only: {"name": "a short name (2–4 words)", "text": "one or two sentences, comma-separated details, no people or faces"}.`;
}

// ============================================================ install (av-main.js calls this with its helpers)
function install(ext) {
  const { ipcMain, handlers, store, safe, need, NO_AVATAR, decorate, startJob, jobReply, log } = ext;
  const err = (error, message, extra) => Object.assign({ ok: false, error, message }, extra || {});
  const aiOrder = (who) => { const list = who && ASK_ORDER.includes(who) ? [who].concat(ASK_ORDER.filter((w) => w !== who)) : ASK_ORDER; return list.filter((w) => { try { return ext.available(w); } catch (_) { return false; } }); };
  const NO_AI = () => err('NO_AI', 'No AI is free to help: open ChatGPT, Claude or Gemini in 🤖 AutoInjector, or choose a local model for Alfred.');
  /** ask the first AI that answers with JSON → { ok, who, json } */
  async function askJson(order, prompt, op, signal) {
    let last = null;
    for (const who of order) {
      if (signal && signal.aborted) return err('CANCELLED', 'Stopped.');
      const t0 = Date.now();
      let r;
      try { r = await ext.askOne(who, prompt, signal); } catch (_) { r = { ok: false, error: 'ERROR' }; }
      const j = r && r.ok ? pipelineLib.parseJson(r.text) : null;
      log('av-ease', { op, who, outcome: !r || !r.ok ? String((r && r.error) || 'NO_ANSWER').slice(0, 40) : j ? 'answered' : 'BAD_ANSWER', ms: Date.now() - t0 });
      if (j && typeof j === 'object') return { ok: true, who, json: j };
      last = r && !r.ok ? r : { error: 'BAD_ANSWER' };
    }
    return err(last && last.error === 'BAD_ANSWER' ? 'BAD_ANSWER' : 'NO_ANSWER', last && last.error === 'BAD_ANSWER' ? 'The AI answered, but not in a way I could use. Try again.' : `No AI answered${last && last.say ? ` (${clip(last.say, 120)})` : ''}. Check the AI panes and try again.`);
  }
  const plan = (p) => handlers['av:plan']({}, p);
  const render = (p) => handlers['av:render']({}, p);
  const chosenAis = (p) => (Array.isArray(p.ais) ? p.ais.map(String).filter((w) => ASK_ORDER.includes(w)) : undefined);

  // ---------------- 13 · templates
  ipcMain.handle('av:templates', safe(() => ({ ok: true, templates: TEMPLATES.map(templateView) })));
  /** { template, text?, mode?, ais?, empty?: true, wait? } — plan from a template (or start with just its presets) */
  ipcMain.handle('av:start', safe(async (p) => {
    const t = templateOf(p.template);
    if (!t) return err('NO_TEMPLATE', 'Pick one of the quick-start templates.', { templates: TEMPLATES.map((x) => x.id) });
    const addPresets = (id) => { for (const kind of ['wardrobe', 'poses', 'places']) for (const pr of presetsOf(t, kind)) store.savePreset(id, kind, pr); };
    if (p.empty) {
      const name = clip(p.name || String(p.text || '').split('\n')[0], 80) || `New ${t.label.toLowerCase()}`;
      const c = store.create({ name });
      if (!c.ok) return c;
      addPresets(c.avatar.id);
      log('av-ease', { op: 'start', template: t.id, empty: true, id: c.avatar.id });
      return { ok: true, created: true, template: t.id, avatar: decorate(store.get(c.avatar.id)), message: `A new ${t.label.toLowerCase()} with its starter outfit, pose and place — fill in the rest, or ask the AIs to fill the gaps.` };
    }
    const r = await plan({ text: templateText(t, p.text), mode: p.mode, ais: chosenAis(p), name: p.name, wait: p.wait });
    if (r && r.ok !== false && (r.id || (r.avatar && r.avatar.id))) addPresets(r.id || r.avatar.id);
    log('av-ease', { op: 'start', template: t.id, outcome: r && r.ok !== false ? 'ok' : String((r && r.error) || 'failed').slice(0, 40) });
    return Object.assign({}, r, { template: t.id });
  }));
  /** { seed?, template?, preview?: true, mode?, ais?, wait? } — 🎲 a random seed of ideas → the AIs invent one */
  ipcMain.handle('av:surprise', safe(async (p) => {
    const sp = surpriseIdeas(p.seed);
    const t = p.template ? templateOf(p.template) : null;
    if (p.preview) return { ok: true, seed: sp.seed, ideas: sp.ideas, text: sp.text };
    const r = await plan({ text: surpriseText(sp, t), mode: p.mode, ais: chosenAis(p), wait: p.wait });
    if (r && r.ok !== false && t && (r.id || (r.avatar && r.avatar.id))) for (const kind of ['wardrobe', 'poses', 'places']) for (const pr of presetsOf(t, kind)) store.savePreset(r.id || r.avatar.id, kind, pr);
    log('av-ease', { op: 'surprise', seed: sp.seed, outcome: r && r.ok !== false ? 'ok' : String((r && r.error) || 'failed').slice(0, 40) });
    return Object.assign({}, r, { seed: sp.seed, ideas: sp.ideas, message: r && r.ok !== false ? `🎲 Seed ${sp.seed}: the AIs are inventing someone — ${sp.text}` : r && r.message });
  }));

  // ---------------- 14 · steps + what's missing
  ipcMain.handle('av:progress', safe((p) => { const a = need(p); return a ? Object.assign({ ok: true, id: a.id }, progressOf(a)) : NO_AVATAR; }));
  /** { id, paths? (only these empty fields), who?, wait? } — an AI fills EMPTY fields only (job) */
  ipcMain.handle('av:fill-gaps', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const want = Array.isArray(p.paths) ? p.paths.map(String).filter((x) => storeLib.FIELD_BY_PATH[x]) : null;
    const gaps = storeLib.missingFields(a.profile).filter((x) => !want || want.includes(x));
    if (!gaps.length) return { ok: true, filled: 0, id: a.id, message: 'Nothing is missing — every field has something in it.' };
    const order = aiOrder(p.who);
    if (!order.length) return NO_AI();
    const job = startJob('gaps', a.id, async ({ step, signal }) => {
      step('writing', { fields: gaps.length });
      const r = await askJson(order, gapPrompt(store.get(a.id), gaps), 'gaps', signal);
      if (!r.ok) return Object.assign(r, { id: a.id });
      const src = isObj(r.json.profile) ? r.json.profile : r.json;
      const cur = store.get(a.id);
      const still = new Set(storeLib.missingFields(cur.profile)); // the user may have typed meanwhile: only what is STILL empty
      const incoming = {};
      for (const g of gaps) {
        if (!still.has(g)) continue;
        const v = Object.prototype.hasOwnProperty.call(src, g) ? src[g] : storeLib.getPath(src, g);
        const c = storeLib.cleanValue(g, v);
        if (!storeLib.isEmpty(c)) storeLib.setPath(incoming, g, c);
      }
      const n = Object.keys(storeLib.flatten(incoming)).length;
      if (!n) return { ok: false, error: 'NOTHING_FILLED', id: a.id, message: `${ext.LABEL[r.who] || r.who} didn't fill any of the empty fields. Try again.` };
      const s = store.applyProfile(a.id, incoming, r.who);
      if (!s.ok) return s;
      return { ok: true, id: a.id, who: r.who, filled: s.changed.length, paths: s.changed, avatar: decorate(s.avatar), message: `${ext.LABEL[r.who] || r.who} filled ${s.changed.length} empty field${s.changed.length === 1 ? '' : 's'} — nothing you wrote was touched.` };
    });
    return jobReply(job, p.wait, { message: `Filling ${gaps.length} empty field${gaps.length === 1 ? '' : 's'}…` });
  }));

  // ---------------- 15 · plain words / again with…
  async function split(a, text, who, signal) {
    const order = who === 'rules' ? [] : aiOrder(who);
    if (order.length) {
      const r = await askJson(order, wordsPrompt(a, text), 'words', signal);
      if (r.ok) { const s = cleanSettings(r.json, a); if (Object.keys(s).length) return { settings: s, by: r.who }; }
    }
    return { settings: cleanSettings(splitByRules(text, a), a), by: 'rules' };
  }
  const labelOf = (a, k, v) => { const kind = { outfit: 'wardrobe', pose: 'poses', place: 'places' }[k]; const pr = kind && (a[kind] || []).find((x) => x.id === v); return pr ? `${pr.name} (saved)` : v; };
  /** { id, text, who?: 'rules'|ai, render?: true, wait? } → { settings, by, shown } (and a render job when render) */
  ipcMain.handle('av:words', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const text = clip(p.text, 1200);
    if (!text) return err('EMPTY', 'Say what the picture should show, e.g. "in a red raincoat on a rainy pier, laughing, close-up".');
    const s = await split(a, text, p.who);
    if (!Object.keys(s.settings).length) return err('NOTHING_FOUND', 'I couldn\'t find an outfit, a pose or a place in that — try "in a … on/at …, smiling, close-up".', { by: s.by });
    const shown = Object.fromEntries(Object.entries(s.settings).map(([k, v]) => [k, labelOf(a, k, v)]));
    log('av-ease', { op: 'words', id: a.id, by: s.by, parts: Object.keys(s.settings).length, render: !!p.render });
    if (!p.render) return { ok: true, id: a.id, settings: s.settings, shown, by: s.by, by_label: s.by === 'rules' ? 'simple rules (no AI)' : ext.LABEL[s.by] || s.by };
    const r = await render(Object.assign({ id: a.id, wait: p.wait }, s.settings));
    return Object.assign({}, r, { settings: s.settings, shown, by: s.by });
  }));
  /** { id, render_id, change?: {key: value}, text?: "…but at night", wait? } — the same settings, one thing changed */
  ipcMain.handle('av:again', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const old = a.renders.find((x) => x.id === p.render_id) || (p.render_id === 'last' ? a.renders[a.renders.length - 1] : null);
    if (!old) return err('NO_RENDER', 'Pick a picture of the avatar to make again.');
    const base = {};
    for (const k of RENDER_KEYS) if (old[k]) base[k] = old[k];
    let change = {};
    if (isObj(p.change)) { for (const k of RENDER_KEYS) if (p.change[k] != null && clip(p.change[k], 400)) change[k] = clip(p.change[k], 400); }
    else if (clip(p.text, 600)) {
      const t = clip(p.text, 600).replace(/^(the same|same|again)\s*(but|with)?\s*/i, '').replace(/^(but|with)\s+/i, '');
      const s = await split(a, t, p.who);
      change = s.settings;
      if (!Object.keys(change).length) { const k = Object.keys(CHANGE_WORDS).find((x) => CHANGE_WORDS[x].test(t)) || 'place'; change = { [k]: t }; }
    }
    if (!Object.keys(change).length) return err('NO_CHANGE', 'Say what to change, e.g. "at night" or pick outfit / pose / place and write the new one.');
    const settings = Object.assign(base, change);
    log('av-ease', { op: 'again', id: a.id, changed: Object.keys(change).join('+') });
    const r = await render(Object.assign({ id: a.id, wait: p.wait }, settings));
    return Object.assign({}, r, { settings, changed: Object.keys(change), from: old.id });
  }));

  // ---------------- 16 · drop a picture
  async function describe(target, file, name, who) {
    if (typeof ext.askPane !== 'function') return err('NO_VISION', 'No AI that can see pictures is connected.');
    const sites = (who && ext.SITES.includes(who) ? [who] : ['claude', 'chatgpt', 'gemini']).filter((w) => { try { return ext.available(w); } catch (_) { return false; } });
    if (!sites.length) return err('NO_VISION', 'No AI pane is free to look at the picture (ChatGPT, Claude or Gemini in 🤖 AutoInjector). Write a few words about it instead.');
    let last = null;
    for (const w of sites) {
      const t0 = Date.now();
      let r;
      try { r = await ext.askPane(w, describePrompt(target, name), { attach: file, freshChat: true, timeoutMs: Number(process.env.AUTOINJECTOR_AV_AI_MS) || 300000 }); } catch (_) { r = { ok: false, error: 'ERROR' }; }
      const j = r && r.ok ? pipelineLib.parseJson(r.text) : null;
      log('av-ease', { op: 'describe', target, who: w, outcome: !r || !r.ok ? String((r && r.error) || 'NO_ANSWER').slice(0, 40) : j ? 'answered' : 'BAD_ANSWER', ms: Date.now() - t0 });
      if (j && clip(j.text, 1200)) return { ok: true, who: w, name: clip(j.name, 60), text: clip(j.text, 1200) };
      last = r;
    }
    return err('NO_VISION', `The AI couldn't look at the picture${last && last.error === 'ATTACH_FAILED' ? ' (it could not be uploaded to the chat)' : ''}. Write a few words about it instead.`);
  }
  /**
   * { id, target: pose|outfit|place|face, data: 'data:image/…;base64,…' | file: path, name?, text?, consent?, view?, who? }
   * pose → a pose preset with the picture (pose from photo) · outfit / place → an AI describes it → a preset (or the
   * user's own words in text) · face → a face reference, only with consent (this is me / I have permission).
   */
  ipcMain.handle('av:drop', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const target = String(p.target || '');
    if (!DROP_TARGETS.includes(target)) return err('BAD_TARGET', 'Drop the picture on Pose, Outfit, Place or Face.');
    if (target === 'face' && !p.consent) return err('NEED_CONSENT', 'Tick "this is me, or I have permission" first — a real person\'s face is only used with their say-so.');
    let buf = null;
    if (typeof p.data === 'string' && p.data) {
      if (p.data.length > MAX_DROP * 1.4 + 100) return err('BAD_FILE', 'That picture is too big (15 MB at most).');
      const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(p.data);
      if (!m) return err('BAD_FILE', 'Drop a PNG, JPG or WebP picture.');
      buf = Buffer.from(m[2], 'base64');
    } else if (p.file) {
      const f = String(p.file);
      try { const st = fs.statSync(f); if (!st.isFile() || st.size > MAX_DROP) return err('BAD_FILE', 'That picture is too big (15 MB at most).'); buf = fs.readFileSync(f); } catch (_) { return err('BAD_FILE', 'That picture could not be read.'); }
    } else return err('NO_PICTURE', 'Drop a picture first.');
    if (!buf || buf.length < 16) return err('BAD_FILE', 'Drop a PNG, JPG or WebP picture.');
    if (buf.length > MAX_DROP) return err('BAD_FILE', 'That picture is too big (15 MB at most).');
    const ext2 = sniff(buf);
    if (!ext2) return err('BAD_FILE', 'That file is not a PNG, JPG or WebP picture.');
    if (target === 'face') {
      const tmpDir = path.join(store.dir(a.id), 'drops');
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmp = path.join(tmpDir, `face-${Date.now()}${ext2}`);
      fs.writeFileSync(tmp, buf);
      const r = await handlers['av:ref-set']({}, { id: a.id, file: tmp, consent: true, view: p.view || 'front', main: p.main !== false });
      try { fs.unlinkSync(tmp); } catch (_) {} // av:ref-set copied it into refs/
      log('av-ease', { op: 'drop', target, id: a.id, outcome: r && r.ok ? 'ok' : String((r && r.error) || 'failed').slice(0, 40) });
      return Object.assign({}, r, { target, message: r && r.ok ? 'Added the picture as a face reference.' : r && r.message });
    }
    const dir = path.join(store.dir(a.id), 'drops');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${target}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}${ext2}`);
    fs.writeFileSync(file, buf);
    const own = clip(p.text, 1200);
    const name = clip(p.name, 80);
    let preset, kind, how;
    if (target === 'pose') {
      kind = 'poses';
      preset = { name: name || `Pose from a photo ${new Date().toLocaleDateString('en-GB')}`, text: own || 'the same pose as in the dropped photo', pose_image: file };
      how = 'Saved as a pose — the pose is read from the photo when the picture is made (needs the openpose add-on).';
    } else {
      kind = target === 'outfit' ? 'wardrobe' : 'places';
      if (own) { preset = { name: name || own.split(/[,.\n]/)[0].slice(0, 60), text: own }; how = 'Saved with your words.'; }
      else {
        const d = await describe(target, file, name, p.who);
        if (!d.ok) { try { fs.unlinkSync(file); } catch (_) {} log('av-ease', { op: 'drop', target, id: a.id, outcome: d.error }); return Object.assign(d, { target }); }
        preset = { name: name || d.name || `Dropped ${target}`, text: d.text };
        how = `${ext.LABEL[d.who] || d.who} described it — check the words on 👗 Outfits, poses, places.`;
      }
    }
    const s = store.savePreset(a.id, kind, preset);
    log('av-ease', { op: 'drop', target, id: a.id, outcome: s.ok ? 'ok' : s.error });
    if (!s.ok) return s;
    return { ok: true, target, kind, preset: s.preset, avatar: decorate(s.avatar), message: `${target === 'pose' ? 'Pose' : target === 'outfit' ? 'Outfit' : 'Place'} "${s.preset.name}" saved. ${how}` };
  }));

  // ---------------- 17 · interview
  function suggestion(a, field, text, who) {
    const f = storeLib.FIELD_BY_PATH[field];
    if (!f) return null;
    const value = storeLib.cleanValue(field, f.kind === 'list' || f.kind === 'rels' ? (Array.isArray(text) ? text : [text]) : text);
    if (storeLib.isEmpty(value)) return null;
    const cur = storeLib.getPath(a.profile, field);
    const by = a.sources[field] || null;
    const curText = Array.isArray(cur) ? cur.map((x) => (isObj(x) ? x.with : x)).join(' · ') : cur || '';
    const valText = Array.isArray(value) ? value.map((x) => (isObj(x) ? [x.with, x.tension].filter(Boolean).join(' — ') : x)).join(' · ') : value;
    if (curText && curText.toLowerCase().includes(String(valText).toLowerCase())) return null; // already known
    const action = storeLib.isEmpty(cur) ? 'fill' : by === 'user' ? 'yours' : f.kind === 'list' || f.kind === 'rels' ? 'add' : 'replace';
    return { path: field, label: f.label, value: valText, current: clip(curText, 300) || null, current_by: by, action, from: who };
  }
  /** { id, question, history?: [{q, a}], who? } → { answer, who, suggestions:[{path, label, value, current, action}] } — changes nothing */
  ipcMain.handle('av:interview', safe(async (p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const q = clip(p.question, 1000);
    if (!q) return err('EMPTY', 'Ask them something first.');
    const order = aiOrder(p.who);
    if (!order.length) return NO_AI();
    const history = (Array.isArray(p.history) ? p.history : []).filter(isObj).slice(-8).map((x) => ({ q: clip(x.q, 400), a: clip(x.a, 700) }));
    const r = await askJson(order, interviewPrompt(a, q, history), 'interview');
    if (!r.ok) return r;
    const answer = clip(r.json.answer || r.json.reply || '', 2000);
    if (!answer) return err('BAD_ANSWER', 'The AI answered, but not in character. Ask again.');
    const seen = new Set();
    const suggestions = [];
    for (const x of (Array.isArray(r.json.facts) ? r.json.facts : []).slice(0, 12)) {
      if (!isObj(x)) continue;
      const s = suggestion(a, String(x.field || x.path || ''), x.text != null ? x.text : x.value, r.who);
      if (s && !seen.has(s.path + s.value)) { seen.add(s.path + s.value); suggestions.push(s); }
    }
    log('av-ease', { op: 'interview', id: a.id, who: r.who, turns: history.length + 1, suggestions: suggestions.length });
    return { ok: true, id: a.id, who: r.who, who_label: ext.LABEL[r.who] || r.who, answer, suggestions: suggestions.slice(0, 6) };
  }));
  /** { id, path, value, from } — keep ONE suggestion the user ticked: fills / adds; never over the user's own words */
  ipcMain.handle('av:interview-keep', safe((p) => {
    const a = need(p); if (!a) return NO_AVATAR;
    const f = storeLib.FIELD_BY_PATH[String(p.path || '')];
    if (!f) return err('BAD_FIELD', 'That field is not part of an avatar.');
    const from = ASK_ORDER.includes(p.from) ? p.from : 'claude';
    const cur = storeLib.getPath(a.profile, f.path);
    if (a.sources[f.path] === 'user' && !storeLib.isEmpty(cur)) return err('YOURS', `You wrote "${f.label}" yourself, so no AI changes it — copy the new fact in on 📝 Profile if you want it.`);
    let v = storeLib.cleanValue(f.path, f.kind === 'list' || f.kind === 'rels' ? (Array.isArray(p.value) ? p.value : String(p.value || '').split(/\s+·\s+|\n/)) : p.value);
    if (storeLib.isEmpty(v)) return err('EMPTY', 'That suggestion is empty.');
    if ((f.kind === 'list' || f.kind === 'rels') && Array.isArray(cur)) v = storeLib.cleanValue(f.path, cur.concat(v));
    const incoming = {}; storeLib.setPath(incoming, f.path, v);
    const s = store.applyProfile(a.id, incoming, from);
    if (!s.ok) return s;
    log('av-ease', { op: 'interview-keep', id: a.id, who: from, changed: s.changed.length });
    return { ok: true, id: a.id, path: f.path, changed: s.changed, avatar: decorate(s.avatar), message: `Kept in "${f.label}" (credited to ${ext.LABEL[from] || from}).` };
  }));

  log('av-ease', { step: 'install', templates: TEMPLATES.length });
}

module.exports = { install, TEMPLATES, templateOf, templateText, surpriseIdeas, surpriseText, progressOf, splitByRules, cleanSettings, interviewPrompt, wordsPrompt, gapPrompt, sniff, STEPS, ASK_ORDER };
