'use strict';
/*
 * yt-profile.js — 🪪 a profile per YouTube channel (📺 → 📡 Channels → a channel → 🪪 Profile).
 *
 *   About the channel   name, niche, audience, tone, language (the channel's own fields — ONE place: the profile page
 *                       edits them), the public description (YouTube's About text, ≤ 1000 characters, 📋 copy), a
 *                       tagline, the age profile (target ages, "made for kids" and what it changes, a content rating
 *                       and what to avoid for that age)
 *   The host            name and look (channel.host — yt-host.js reads them), who they are, personality, how they
 *                       talk, catchphrases, what they never say, the voice (channel.voice), and the host pictures kept
 *                       in <channel>/host/ — ONE main reference picture: copied to <channel>/host/reference.<ext> and
 *                       set as channel.host.reference (the place yt-host.js and the ComfyUI workflows read; unchanged)
 *   Key facts           the channel's continuity bible: backstory, recurring names, rules, running jokes, what earlier
 *                       episodes said — fed into every script prompt and checked at the review (a script that goes
 *                       against one is flagged: a warning, or a problem with continuity 'block'; "Publish for me" waits)
 *   Sister channels     links between channels (a language version, a spin-off); per field (host, facts) "shared" or
 *                       "own" — shared values are copied to every linked sister that shares them too. The 🌍
 *                       languages feature (yt-lang.js) reads channel.languages.sisters, which follows these links.
 *   Duplicate · export · import   a new channel from a profile; one JSON file (with the host pictures inside) + the
 *                       pictures next to it.
 *
 * Stored on the channel (channel.json) as channel.profile = { version, about, host, facts, sisters, share, continuity }.
 * Older channels are brought up to date when the app starts (reconcile): defaults, the 🌍 sister links, an existing
 * reference picture kept as the main host picture inside the channel folder.
 * Logs: ids, codes and counts only — never a fact, a description or a name.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const storeLib = require('./yt-store');

const VERSION = 1;
const RATINGS = Object.freeze(['kids', 'teens', 'general', 'adults']);
const FACT_KINDS = Object.freeze(['backstory', 'name', 'rule', 'joke', 'said', 'other']);
const RELATIONS = Object.freeze(['language', 'spinoff', 'other']);
const SHARE = Object.freeze(['own', 'shared']);
const LIMITS = Object.freeze({ description: 1000, tagline: 150, facts: 200, fact: 300, sisters: 20, images: 24, image_bytes: 12 * 1024 * 1024, list: 30 });
const LANG_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/;
const CH_RE = /^ch-[a-z0-9-]{4,60}$/;
const FACT_KIND_LABEL = Object.freeze({ backstory: 'Backstory', name: 'Recurring name', rule: 'Channel rule', joke: 'Running joke', said: 'Said in an episode', other: 'Other' });
// What YouTube turns off on a video (or a whole channel) that is "made for kids" — YouTube Help, "Determining if your
// content is made for kids" (COPPA). Shown as it is, so the user knows the cost before ticking the box.
const KIDS_EFFECTS = Object.freeze([
  'No personalised ads (usually much less income per view).',
  'Comments are turned off.',
  'No notification bell, no Stories, no "save to playlist" or "watch later".',
  'No mini-player, no end screens or cards with links.',
  'No channel memberships, Super Chat / Super Thanks or merchandise.',
  'It is required by law (COPPA) when the video is made for children — mark it honestly, whatever it costs.',
]);
const AVOID = Object.freeze({
  kids: ['violence or scary scenes', 'bad words', 'dangerous stunts a child could copy', 'asking viewers for personal details', 'pressure to buy things'],
  teens: ['graphic violence', 'strong swearing', 'sexual content', 'drugs, alcohol or gambling shown as fun', 'dangerous challenges'],
  general: ['graphic violence', 'strong swearing', 'sexual content', 'shock content'],
  adults: ['anything against YouTube\'s community guidelines', 'graphic content without context (YouTube may age-restrict it: no ads, fewer viewers)'],
});
const RATING_LABEL = Object.freeze({ kids: 'Children (under 13)', teens: 'Teens (13–17)', general: 'Everyone', adults: 'Adults (18+)' });

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, n) => String(v == null ? '' : v).replace(/\u0000/g, '').slice(0, n);
const line = (v, n) => str(v, n * 2).replace(/\s+/g, ' ').trim().slice(0, n);
const rid = (n = 4) => crypto.randomBytes(n).toString('hex');
const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } };
const list = (v, n, max = LIMITS.list) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/\n/)).map((x) => line(x, n)).filter(Boolean))].slice(0, max);
const intIn = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : 0; };
class ProfileError extends Error { constructor(code, message) { super(message); this.code = code; } }
const err = (code, message) => new ProfileError(code, message);

// ------------------------------------------------------------------ the shape (registered with yt-store)
function normFact(f) {
  const o = isObj(f) ? f : { text: f };
  const text = line(o.text, LIMITS.fact);
  if (!text) return null;
  return { id: /^f-[a-z0-9]{4,20}$/.test(String(o.id)) ? String(o.id) : `f-${rid(4)}`, text, kind: FACT_KINDS.includes(o.kind) ? o.kind : 'other', episode_id: /^ep-[a-z0-9-]{4,60}$/.test(String(o.episode_id || '')) ? String(o.episode_id) : null, added_at: line(o.added_at, 40) || new Date().toISOString() };
}
function normImage(m) {
  const o = isObj(m) ? m : {};
  const file = path.basename(String(o.file || ''));
  if (!/^[\w.-]{1,80}\.(png|jpe?g|webp)$/i.test(file) || !/^img-[a-z0-9]{4,20}$/.test(String(o.id))) return null;
  return { id: String(o.id), file, from: ['upload', 'gallery', 'test', 'reference', 'import', 'sister'].includes(o.from) ? o.from : 'upload', note: line(o.note, 120), added_at: line(o.added_at, 40) || new Date().toISOString() };
}
function normSister(s) {
  const o = isObj(s) ? s : {};
  if (!CH_RE.test(String(o.channel_id || ''))) return null;
  const relation = RELATIONS.includes(o.relation) ? o.relation : 'other';
  return { channel_id: String(o.channel_id), relation, lang: LANG_RE.test(String(o.lang || '')) ? String(o.lang) : '' };
}
/** channel.profile, cleaned. v = what is being saved (merged key by key over prev, so a partial save keeps the rest). */
function normProfile(v, prev) {
  const p = isObj(prev) ? prev : {};
  const o = isObj(v) ? v : {};
  const a = Object.assign({}, isObj(p.about) ? p.about : {}, isObj(o.about) ? o.about : {});
  const h = Object.assign({}, isObj(p.host) ? p.host : {}, isObj(o.host) ? o.host : {});
  const sh = Object.assign({}, isObj(p.share) ? p.share : {}, isObj(o.share) ? o.share : {});
  let ageMin = intIn(a.age_min, 1, 120), ageMax = intIn(a.age_max, 1, 120);
  if (ageMin && ageMax && ageMin > ageMax) [ageMin, ageMax] = [ageMax, ageMin];
  const images = []; const seenImg = new Set();
  for (const m of (Array.isArray(h.images) ? h.images : [])) { const x = normImage(m); if (x && !seenImg.has(x.id)) { seenImg.add(x.id); images.push(x); } if (images.length >= LIMITS.images) break; }
  const facts = []; const seenFact = new Set();
  for (const f of (Array.isArray(o.facts) ? o.facts : Array.isArray(p.facts) ? p.facts : [])) { const x = normFact(f); const k = x && x.text.toLowerCase(); if (x && !seenFact.has(k) && !facts.some((y) => y.id === x.id)) { seenFact.add(k); facts.push(x); } if (facts.length >= LIMITS.facts) break; }
  const sisters = []; const seenSis = new Set();
  for (const s of (Array.isArray(o.sisters) ? o.sisters : Array.isArray(p.sisters) ? p.sisters : [])) { const x = normSister(s); if (x && !seenSis.has(x.channel_id)) { seenSis.add(x.channel_id); sisters.push(x); } if (sisters.length >= LIMITS.sisters) break; }
  return {
    version: VERSION,
    about: {
      description: str(a.description, LIMITS.description * 2).replace(/[<>]/g, '').trim().slice(0, LIMITS.description), // YouTube refuses < and > in the About text
      tagline: line(a.tagline, LIMITS.tagline), age_min: ageMin, age_max: ageMax,
      rating: RATINGS.includes(a.rating) ? a.rating : (ageMax && ageMax < 13 ? 'kids' : 'general'),
      avoid: list(a.avoid, 160),
    },
    host: {
      who: line(h.who, 600), personality: line(h.personality, 400), speech: line(h.speech, 400),
      catchphrases: list(h.catchphrases, 160, 12), never_says: list(h.never_says, 160, 20),
      images, main: images.some((x) => x.id === h.main) ? String(h.main) : '', ref_sig: line(h.ref_sig, 80),
    },
    facts, sisters,
    share: { host: SHARE.includes(sh.host) ? sh.host : 'own', facts: SHARE.includes(sh.facts) ? sh.facts : 'own' },
    continuity: o.continuity === 'block' || (o.continuity === undefined && p.continuity === 'block') ? 'block' : 'warn',
  };
}
storeLib.registerChannelField('profile', normProfile);

/** The profile's language sisters ↔ 🌍 channel.languages.sisters (one thing, two places the code reads it from). */
function syncSisters(out, input) {
  if (!isObj(out.profile)) return;
  const prof = out.profile;
  prof.sisters = prof.sisters.filter((s) => s.channel_id !== out.id);
  if (!isObj(out.languages)) return; // (yt-lang.js not loaded)
  const langIn = isObj(input.languages) && input.languages.sisters !== undefined;
  const profIn = isObj(input.profile) && input.profile.sisters !== undefined;
  const map = isObj(out.languages.sisters) ? out.languages.sisters : {};
  const hasLang = prof.sisters.some((s) => s.relation === 'language');
  if ((langIn && !profIn) || (!profIn && !hasLang && Object.keys(map).length)) {
    // the 🌍 Languages view, Alfred's yt.channel_save or an older channel set them: the profile's links follow
    const keep = prof.sisters.filter((s) => s.relation !== 'language' && !Object.values(map).includes(s.channel_id));
    prof.sisters = keep.concat(Object.entries(map).filter(([l, id]) => LANG_RE.test(l) && CH_RE.test(String(id)) && id !== out.id).map(([lang, id]) => ({ channel_id: id, relation: 'language', lang }))).slice(0, LIMITS.sisters);
  }
  const next = {};
  for (const s of prof.sisters) if (s.relation === 'language' && s.lang && !next[s.lang]) next[s.lang] = s.channel_id;
  out.languages.sisters = next;
}
if (typeof storeLib.registerChannelSync === 'function') storeLib.registerChannelSync(syncSisters);

const profileOf = (ch) => normProfile(ch && ch.profile, null);

// ------------------------------------------------------------------ age profile
function ageText(about, kids) {
  const a = about || {};
  const range = a.age_min && a.age_max ? `${a.age_min}–${a.age_max}` : a.age_min ? `${a.age_min}+` : a.age_max ? `up to ${a.age_max}` : '';
  return `${range ? `viewers aged ${range}` : 'no age range set'} · ${RATING_LABEL[a.rating] || RATING_LABEL.general}${kids ? ' · made for kids' : ''}`;
}
/** Plain-word notes about the age profile and "made for kids". → [{ code, text }] */
function ageNotes(about, kids) {
  const a = about || {}; const out = [];
  if (a.age_max && a.age_max < 13 && !kids) out.push({ code: 'KIDS_AUDIENCE', text: 'Your audience is under 13: YouTube (and the US COPPA law) asks you to mark videos made for children as "made for kids", even when older people watch them too.' });
  if (a.rating === 'kids' && !kids) out.push({ code: 'KIDS_RATING', text: 'The rating is "Children" but "made for kids" is off — if the videos are made for children, tick it.' });
  if (kids && a.age_min >= 13) out.push({ code: 'KIDS_MISMATCH', text: '"Made for kids" is on, but the audience is 13 or older — kids\' videos lose comments, notifications and personalised ads. Untick it if the videos are not made for children.' });
  if (a.rating === 'adults') out.push({ code: 'ADULTS', text: 'Adult content: YouTube may age-restrict a video (no ads on it, fewer viewers) and never shows it to signed-out viewers.' });
  return out;
}

// ------------------------------------------------------------------ prompts (to the AIs; never logged)
function hostLines(ch, p) {
  const h = (ch && ch.host) || {}; const ph = p.host;
  if (!(h.name || ph.who || ph.personality || ph.speech || ph.catchphrases.length || ph.never_says.length)) return '';
  const parts = [`The host${h.name ? `: ${h.name}` : ''} — a made-up character${h.look ? ` (${h.look})` : ''}.`];
  if (ph.who) parts.push(`Who they are: ${ph.who}`);
  if (ph.personality) parts.push(`Personality: ${ph.personality}`);
  if (ph.speech) parts.push(`How they talk: ${ph.speech}`);
  if (ph.catchphrases.length) parts.push(`Catchphrases (use one naturally at most, never force it): ${ph.catchphrases.map((c) => `“${c}”`).join(', ')}`);
  if (ph.never_says.length) parts.push(`The host NEVER says: ${ph.never_says.map((c) => `“${c}”`).join(', ')}`);
  return parts.join('\n');
}
function factList(p, max = 120) {
  let n = 0;
  return p.facts.slice(0, max).map((f, i) => `${i + 1}. ${f.text}`).filter((t) => (n += t.length + 1) <= 8000).join('\n');
}
/** Script prompt blocks: the channel's about / age, the host, the key facts. */
function profileLines(ch) {
  const p = profileOf(ch); const a = p.about; const out = [];
  const about = [a.tagline ? `Tagline: ${a.tagline}` : '', a.age_min || a.age_max || ch.made_for_kids || a.rating !== 'general' ? `Audience: ${ageText(a, ch.made_for_kids)} — keep every word and picture right for that age.` : '', a.avoid.length ? `Never include: ${a.avoid.join('; ')}.` : ''].filter(Boolean);
  if (about.length) out.push(`About the channel:\n${about.join('\n')}`);
  const hl = hostLines(ch, p); if (hl) out.push(hl);
  if (p.facts.length) out.push(`Key facts of this channel — its continuity. They are always true; never contradict them (names, ages, backstory, rules, running jokes, what earlier episodes said). If the topic touches one, keep it exactly as written:\n${factList(p)}`);
  return out;
}
/** Review prompt blocks: the reviewer lists every place the script goes against a key fact. */
function reviewLines(ch) {
  const p = profileOf(ch);
  if (!p.facts.length && !p.host.never_says.length) return [];
  const out = [`(5) continuity — these key facts of the channel are always true. In "contradictions" list every place the script (your corrected scenes, if you give them) goes against one: the fact's number and the script's words. None → [].${p.facts.length ? `\n${factList(p)}` : ''}`];
  if (p.host.never_says.length) out.push(`The host never says: ${p.host.never_says.map((c) => `“${c}”`).join(', ')} — if the script does, it is a contradiction (fact 0).`);
  return out;
}

// ------------------------------------------------------------------ continuity check (no AI): what plain rules can see
const NAME_STOP = new Set('The A An And But Or If In On At To Of For With From By It Its This That These Those He She They We You I His Her Their Our Your My Every Each No Not Never Always When Why How What Who Where Mr Mrs Ms Dr'.split(' '));
function sentences(text) { return String(text || '').split(/(?<=[.!?…])\s+/).map((s) => s.trim()).filter(Boolean); }
function names(text) { return [...new Set((String(text).match(/\b[A-Z][a-zA-Z'’-]{2,}\b/g) || []).filter((w) => !NAME_STOP.has(w)))]; }
function unitOf(w) { return String(w || '').toLowerCase().replace(/[^a-z]/g, '').replace(/ies$/, 'y').replace(/(?<=[a-z]{2})s$/, ''); }
function numbersIn(text) {
  const out = [];
  const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
  for (const m of String(text).matchAll(/\b(\d+(?:[.,]\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)[\s-]+([A-Za-z]+)/gi)) {
    const raw = m[1].toLowerCase(); const n = WORDS[raw] != null ? WORDS[raw] : Number(raw.replace(',', '.'));
    const unit = unitOf(m[2]);
    if (Number.isFinite(n) && unit.length >= 3) out.push({ n, unit });
  }
  return out;
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** → [{ fact_id, fact, says, scene, by: 'rules', code }] — a phrase the host never says, or a name with another number. */
function localContradictions(ch, scenes) {
  const p = profileOf(ch); const out = [];
  const sc = Array.isArray(scenes) ? scenes : [];
  sc.forEach((s, i) => {
    const text = String((s && s.narration) || '');
    for (const ph of p.host.never_says) {
      if (ph.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${esc(ph)}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(text)) out.push({ fact_id: null, fact: `The host never says “${ph}”.`, says: ph, scene: i, by: 'rules', code: 'HOST_NEVER_SAYS' });
    }
    for (const f of p.facts) {
      const nums = numbersIn(f.text); const who = names(f.text);
      if (!nums.length || !who.length) continue;
      for (const sen of sentences(text)) {
        if (!who.some((w) => new RegExp(`\\b${esc(w)}\\b`).test(sen))) continue;
        for (const x of numbersIn(sen)) {
          const same = nums.filter((y) => y.unit === x.unit);
          if (same.length === 1 && same[0].n !== x.n) { out.push({ fact_id: f.id, fact: f.text, says: sen.slice(0, 300), scene: i, by: 'rules', code: 'CONTRADICTS_FACT' }); break; }
        }
      }
    }
  });
  return out;
}
function scriptHash(scenes) { return crypto.createHash('sha1').update((scenes || []).map((s) => (s && s.narration) || '').join('\n')).digest('hex').slice(0, 16); }
function dedupe(items) { const seen = new Set(); return items.filter((x) => { const k = `${x.fact_id || x.fact}|${String(x.says).toLowerCase().slice(0, 80)}`; if (seen.has(k)) return false; seen.add(k); return true; }); }
/** What the review sees: the AI's findings for this exact script + the plain-rule findings (always fresh). */
function continuityItems(ep, ch) {
  const scenes = (ep && ep.script && ep.script.scenes) || [];
  const c = ep && ep.continuity;
  const ai = c && c.script_hash === scriptHash(scenes) ? (c.items || []).filter((x) => x.by !== 'rules') : [];
  return dedupe(ai.concat(localContradictions(ch, scenes)));
}
const clip = (s, n) => { const t = String(s || ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
function checksOf(ep, ch) {
  const p = profileOf(ch);
  if (!p.facts.length && !p.host.never_says.length) return { problems: [], warnings: [] };
  const list = continuityItems(ep, ch).map((x) => ({ code: x.code || 'CONTRADICTS_FACT', message: x.code === 'HOST_NEVER_SAYS' ? `🪪 The host never says “${clip(x.says, 80)}” — the script does${Number.isInteger(x.scene) ? ` (scene ${x.scene + 1})` : ''}.` : `🪪 Goes against a key fact (“${clip(x.fact, 120)}”): “${clip(x.says, 140)}”${Number.isInteger(x.scene) ? ` (scene ${x.scene + 1})` : ''}.` }));
  return p.continuity === 'block' ? { problems: list, warnings: [] } : { problems: [], warnings: list };
}

// ------------------------------------------------------------------ pictures
function sniff(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: '.png', mime: 'image/png' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: '.jpg', mime: 'image/jpeg' };
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return { ext: '.webp', mime: 'image/webp' };
  return null;
}
function decodeData(data) {
  const s = String(data || '');
  const m = s.match(/^data:image\/[a-z+.-]+;base64,(.*)$/is);
  const b64 = (m ? m[1] : s).replace(/\s+/g, '');
  if (!b64 || b64.length > Math.ceil(LIMITS.image_bytes * 4 / 3) + 8 || !/^[A-Za-z0-9+/=]+$/.test(b64)) return null;
  return Buffer.from(b64, 'base64');
}
const sigOf = (file) => { try { const s = fs.statSync(file); return `${s.size}:${Math.round(s.mtimeMs)}`; } catch (_) { return ''; } };

// ------------------------------------------------------------------ the profile service
/**
 * deps: { store, log, now, mediaDeps: () → yt-media deps (🧪 test pictures), fileUrl(path) }
 */
function createYtProfile(deps) {
  const { store } = deps;
  const log = deps.log || (() => {});
  const now = deps.now || Date.now;
  const fileUrl = deps.fileUrl || ((p) => { try { return require('url').pathToFileURL(p).href; } catch (_) { return null; } });
  const iso = () => new Date(now()).toISOString();
  const busy = new Set();

  function need(id) {
    const ch = store.getChannel(String(id || ''));
    if (!ch) throw err('NO_CHANNEL', 'That channel was not found.');
    return ch;
  }
  const hostDir = (id) => path.join(store.channelDir(id), 'host');
  const imgPath = (id, m) => path.join(hostDir(id), m.file);
  function save(ch, patch) {
    const r = store.saveChannel(Object.assign({ id: ch.id }, patch));
    if (!r.ok) throw err(r.error || 'SAVE_FAILED', r.message || 'The profile could not be saved.');
    return r.channel;
  }
  function saveProfile(ch, prof, extra) { return save(ch, Object.assign({}, extra || {}, { profile: prof })); }

  // ---------------- the main reference picture: <channel>/host/reference.<ext> = channel.host.reference
  function refFile(chId, ext) { return path.join(hostDir(chId), `reference${ext}`); }
  function writeReference(chId, src) {
    const ext = (path.extname(src) || '.png').toLowerCase();
    fs.mkdirSync(hostDir(chId), { recursive: true });
    for (const e of ['.png', '.jpg', '.jpeg', '.webp']) if (e !== ext) { try { fs.unlinkSync(refFile(chId, e)); } catch (_) {} }
    const to = refFile(chId, ext);
    if (path.resolve(src) !== path.resolve(to)) fs.copyFileSync(src, to);
    return to;
  }
  function setMain(chId, imgId, o = {}) {
    const ch = need(chId); const p = profileOf(ch);
    if (!imgId) {
      for (const e of ['.png', '.jpg', '.jpeg', '.webp']) { try { fs.unlinkSync(refFile(ch.id, e)); } catch (_) {} }
      const out = saveProfile(ch, { host: { main: '', ref_sig: '' } }, { host: { reference: '' } });
      if (!o.noShare) shareOut(out.id, 'host');
      return out;
    }
    const m = p.host.images.find((x) => x.id === imgId);
    if (!m) throw err('NO_PICTURE', 'That picture is not in the profile.');
    if (!exists(imgPath(ch.id, m))) throw err('PICTURE_MISSING', 'That picture\'s file is not in the channel folder any more.');
    const ref = writeReference(ch.id, imgPath(ch.id, m));
    const out = saveProfile(ch, { host: { main: m.id, ref_sig: sigOf(ref) } }, { host: { reference: ref } });
    log('yt-profile', { id: ch.id, step: 'main-picture' });
    if (!o.noShare) shareOut(out.id, 'host');
    return out;
  }
  /** Keep a picture (bytes) in <channel>/host/ as img-<id>.<ext>. → the new image entry */
  function keepPicture(chId, buf, from, o = {}) {
    const kind = sniff(buf);
    if (!kind) throw err('NOT_A_PICTURE', 'That is not a PNG, JPEG or WebP picture.');
    if (buf.length > LIMITS.image_bytes) throw err('TOO_BIG', 'That picture is over 12 MB.');
    const ch = need(chId); const p = profileOf(ch);
    if (p.host.images.length >= LIMITS.images) throw err('TOO_MANY', `A profile keeps at most ${LIMITS.images} host pictures — remove one first.`);
    const id = o.id && /^img-[a-z0-9]{4,20}$/.test(o.id) && !p.host.images.some((x) => x.id === o.id) ? o.id : `img-${rid(4)}`;
    fs.mkdirSync(hostDir(ch.id), { recursive: true });
    const file = `${id}${kind.ext}`;
    fs.writeFileSync(path.join(hostDir(ch.id), file), buf);
    const entry = { id, file, from, note: line(o.note, 120), added_at: iso() };
    saveProfile(ch, { host: { images: p.host.images.concat([entry]) } });
    log('yt-profile', { id: ch.id, step: 'picture-added', from, bytes: buf.length });
    return entry;
  }
  /** add: { data (base64 / data URL) | from (a picture file: an upload, the 🎨 gallery, a 🧪 test picture), main? } */
  function addPicture(chId, o = {}) {
    let buf = null; let from = ['upload', 'gallery', 'test'].includes(o.kind) ? o.kind : 'upload';
    if (o.data) { buf = decodeData(o.data); if (!buf) throw err('BAD_PICTURE', 'The picture could not be read (PNG, JPEG or WebP, at most 12 MB).'); }
    else if (o.from) {
      const f = path.resolve(String(o.from));
      let st = null; try { st = fs.statSync(f); } catch (_) {}
      if (!st || !st.isFile()) throw err('NO_FILE', 'That picture file was not found.');
      if (st.size > LIMITS.image_bytes) throw err('TOO_BIG', 'That picture is over 12 MB.');
      buf = fs.readFileSync(f);
      if (path.dirname(f) === path.resolve(hostDir(need(chId).id)) && /^test-\d+\./.test(path.basename(f))) from = 'test';
    } else throw err('NO_PICTURE', 'Give a picture (upload one, pick one from 🎨 Images, or make 🧪 test pictures).');
    const entry = keepPicture(chId, buf, from, { note: o.note });
    if (o.main || !profileOf(need(chId)).host.main) setMain(chId, entry.id); // the first picture is the main one
    else shareOut(chId, 'host');
    return { entry, channel: need(chId) };
  }
  function removePicture(chId, imgId) {
    const ch = need(chId); const p = profileOf(ch);
    const m = p.host.images.find((x) => x.id === imgId);
    if (!m) throw err('NO_PICTURE', 'That picture is not in the profile.');
    try { fs.unlinkSync(imgPath(ch.id, m)); } catch (_) {}
    saveProfile(ch, { host: { images: p.host.images.filter((x) => x.id !== imgId) } });
    if (p.host.main === imgId) setMain(ch.id, '', { noShare: true });
    shareOut(ch.id, 'host');
    log('yt-profile', { id: ch.id, step: 'picture-removed' });
    return need(ch.id);
  }

  // ---------------- sisters: links both ways, sharing per field
  function group(chId) {
    const seen = new Set([chId]); const queue = [chId];
    while (queue.length) {
      const c = store.getChannel(queue.shift()); if (!c) continue;
      for (const s of profileOf(c).sisters) if (!seen.has(s.channel_id) && store.getChannel(s.channel_id)) { seen.add(s.channel_id); queue.push(s.channel_id); }
    }
    return [...seen];
  }
  const HOST_KEYS = ['name', 'look', 'character_lock', 'seed'];
  const PERSONA_KEYS = ['who', 'personality', 'speech', 'catchphrases', 'never_says'];
  function copyHost(src, dst) {
    const ps = profileOf(src); const pd = profileOf(dst);
    const images = pd.host.images.slice();
    for (const m of ps.host.images) {
      if (images.some((x) => x.id === m.id)) continue;
      if (!exists(imgPath(src.id, m))) continue;
      fs.mkdirSync(hostDir(dst.id), { recursive: true });
      fs.copyFileSync(imgPath(src.id, m), path.join(hostDir(dst.id), m.file));
      images.push(Object.assign({}, m, { from: 'sister' }));
    }
    const kept = images.filter((x) => ps.host.images.some((y) => y.id === x.id) || x.from !== 'sister').slice(0, LIMITS.images); // a picture the sister removed goes here too
    for (const x of images) if (!kept.includes(x)) { try { fs.unlinkSync(imgPath(dst.id, x)); } catch (_) {} }
    const hostPatch = {}; for (const k of HOST_KEYS) hostPatch[k] = (src.host || {})[k];
    const persona = {}; for (const k of PERSONA_KEYS) persona[k] = ps.host[k];
    let out = saveProfile(dst, { host: Object.assign(persona, { images: kept }) }, { host: hostPatch });
    if (ps.host.main && kept.some((x) => x.id === ps.host.main)) out = setMain(dst.id, ps.host.main, { noShare: true });
    else if (!ps.host.main && profileOf(out).host.main) out = setMain(dst.id, '', { noShare: true });
    return out;
  }
  /** Copy a shared field to every sister in the group that shares it too. → the ids that got it */
  function shareOut(chId, field) {
    const src = store.getChannel(chId); if (!src) return [];
    if (profileOf(src).share[field] !== 'shared') return [];
    const got = [];
    for (const id of group(chId)) {
      if (id === chId) continue;
      const dst = store.getChannel(id);
      if (!dst || profileOf(dst).share[field] !== 'shared') continue;
      if (field === 'facts') saveProfile(dst, { facts: profileOf(src).facts });
      else copyHost(src, dst);
      got.push(id);
    }
    if (got.length) log('yt-profile', { id: chId, step: 'shared', field, sisters: got.length });
    return got;
  }
  /** Turning "shared" on: facts → the union of this channel's and the group's; host → the group's if a sister already shares it. */
  function joinShare(chId, field) {
    const ch = need(chId);
    const mates = group(chId).filter((id) => id !== chId).map((id) => store.getChannel(id)).filter((c) => c && profileOf(c).share[field] === 'shared');
    if (!mates.length) return;
    if (field === 'facts') {
      const all = profileOf(ch).facts.slice();
      for (const m of mates) for (const f of profileOf(m).facts) if (!all.some((x) => x.id === f.id || x.text.toLowerCase() === f.text.toLowerCase())) all.push(f);
      saveProfile(ch, { facts: all.slice(0, LIMITS.facts) });
      shareOut(chId, 'facts');
    } else copyHost(mates[0], ch);
  }
  function link(chId, sisterId, o = {}) {
    const a = need(chId); const b = store.getChannel(String(sisterId || ''));
    if (!b) throw err('NO_SISTER', 'That sister channel was not found.');
    if (a.id === b.id) throw err('SAME_CHANNEL', 'A channel cannot be its own sister.');
    const relation = RELATIONS.includes(o.relation) ? o.relation : (b.language !== a.language ? 'language' : 'spinoff');
    const pa = profileOf(a); const pb = profileOf(b);
    if (pa.sisters.length >= LIMITS.sisters && !pa.sisters.some((s) => s.channel_id === b.id)) throw err('TOO_MANY', `At most ${LIMITS.sisters} sister channels.`);
    const langB = relation === 'language' ? (LANG_RE.test(String(o.lang || '')) ? String(o.lang) : b.language) : '';
    const langA = relation === 'language' ? a.language : '';
    if (relation === 'language' && langB === a.language) throw err('SAME_LANGUAGE', `Both channels speak ${a.language} — a language sister speaks another language (use "spin-off" instead).`);
    const share = isObj(o.share) ? o.share : null;
    const upd = (p, id, lang) => p.sisters.filter((s) => s.channel_id !== id && !(relation === 'language' && s.relation === 'language' && s.lang === lang)).concat([{ channel_id: id, relation, lang }]);
    saveProfile(a, Object.assign({ sisters: upd(pa, b.id, langB) }, share ? { share } : {}));
    saveProfile(b, Object.assign({ sisters: upd(pb, a.id, langA) }, share ? { share } : {}));
    if (share) for (const f of ['host', 'facts']) if (share[f] === 'shared') shareOut(a.id, f);
    log('yt-profile', { id: a.id, step: 'sister-linked', sister: b.id, relation });
    return { a: need(a.id), b: need(b.id) };
  }
  function unlink(chId, sisterId) {
    const a = need(chId);
    saveProfile(a, { sisters: profileOf(a).sisters.filter((s) => s.channel_id !== sisterId) });
    const b = store.getChannel(String(sisterId || ''));
    if (b) saveProfile(b, { sisters: profileOf(b).sisters.filter((s) => s.channel_id !== a.id) });
    log('yt-profile', { id: a.id, step: 'sister-unlinked', sister: String(sisterId).slice(0, 70) });
    return need(a.id);
  }

  // ---------------- facts
  function addFact(chId, f = {}) {
    const ch = need(chId); const p = profileOf(ch);
    const x = normFact({ text: f.text, kind: f.kind || (f.episode_id ? 'said' : 'other'), episode_id: f.episode_id, added_at: iso() });
    if (!x) throw err('NO_TEXT', 'Write the fact first.');
    if (p.facts.some((y) => y.text.toLowerCase() === x.text.toLowerCase())) return { channel: ch, fact: p.facts.find((y) => y.text.toLowerCase() === x.text.toLowerCase()), existing: true };
    if (p.facts.length >= LIMITS.facts) throw err('TOO_MANY', `A profile keeps at most ${LIMITS.facts} key facts — remove an old one first.`);
    const out = saveProfile(ch, { facts: p.facts.concat([x]) });
    shareOut(ch.id, 'facts');
    log('yt-profile', { id: ch.id, step: 'fact-added', kind: x.kind, from_episode: x.episode_id ? 1 : 0, facts: p.facts.length + 1 });
    return { channel: out, fact: x };
  }
  function editFact(chId, id, f = {}) {
    const ch = need(chId); const p = profileOf(ch);
    const i = p.facts.findIndex((x) => x.id === id);
    if (i < 0) throw err('NO_FACT', 'That fact is not in the profile.');
    const facts = p.facts.slice();
    if (f.remove) facts.splice(i, 1);
    else { const x = normFact(Object.assign({}, facts[i], { text: f.text !== undefined ? f.text : facts[i].text, kind: f.kind || facts[i].kind })); if (!x) throw err('NO_TEXT', 'A fact cannot be empty (remove it instead).'); facts[i] = x; }
    const out = saveProfile(ch, { facts });
    shareOut(ch.id, 'facts');
    log('yt-profile', { id: ch.id, step: f.remove ? 'fact-removed' : 'fact-edited', facts: facts.length });
    return out;
  }

  // ---------------- save (the profile page / Alfred): the channel's own fields + the profile
  const TOP = ['name', 'niche', 'audience', 'tone', 'language', 'voice'];
  function saveAll(chId, x = {}) {
    const ch = need(chId); const before = profileOf(ch);
    const patch = {};
    for (const k of TOP) if (x[k] !== undefined) patch[k] = x[k];
    if (typeof x.made_for_kids === 'boolean') patch.made_for_kids = x.made_for_kids;
    if (patch.language !== undefined && !LANG_RE.test(String(patch.language).trim())) throw err('BAD_LANGUAGE', 'The language is a code like en, fr or pt-BR.');
    if (patch.language !== undefined) patch.language = String(patch.language).trim();
    const hostIn = isObj(x.host) ? x.host : {};
    const hostPatch = {}; for (const k of ['name', 'look', 'enabled']) if (hostIn[k] !== undefined) hostPatch[k] = hostIn[k];
    if (Object.keys(hostPatch).length) patch.host = hostPatch;
    const prof = {};
    if (isObj(x.about)) prof.about = x.about;
    const persona = {}; for (const k of PERSONA_KEYS) if (hostIn[k] !== undefined) persona[k] = hostIn[k];
    if (Object.keys(persona).length) prof.host = persona;
    if (isObj(x.share)) prof.share = x.share;
    if (x.continuity !== undefined) prof.continuity = x.continuity === 'block' ? 'block' : 'warn';
    if (Array.isArray(x.facts)) prof.facts = x.facts;
    let out = save(ch, Object.assign(patch, { profile: prof }));
    const after = profileOf(out);
    for (const f of ['host', 'facts']) {
      if (after.share[f] === 'shared' && before.share[f] !== 'shared') joinShare(out.id, f);
      else if (after.share[f] === 'shared' && (f === 'facts' ? Array.isArray(x.facts) : Object.keys(hostPatch).length || Object.keys(persona).length)) shareOut(out.id, f);
    }
    if (patch.language !== undefined && patch.language !== ch.language) {
      // a language sister of this channel is linked by this channel's language
      for (const s of after.sisters) { const b = store.getChannel(s.channel_id); if (b && s.relation === 'language') { const pb = profileOf(b); saveProfile(b, { sisters: pb.sisters.map((y) => (y.channel_id === out.id ? Object.assign({}, y, { lang: patch.language }) : y)) }); } }
    }
    out = need(out.id);
    log('yt-profile', { id: out.id, step: 'saved', facts: after.facts.length, sisters: after.sisters.length });
    return out;
  }

  // ---------------- what the page / Alfred see
  function view(chId) {
    const ch = need(chId); const p = profileOf(ch); const h = ch.host || {};
    const v = Date.now();
    const sisters = p.sisters.map((s) => { const b = store.getChannel(s.channel_id); return Object.assign({}, s, { exists: !!b, name: b ? b.name : '(removed)', language: b ? b.language : '', share: b ? profileOf(b).share : null }); });
    const sharedWith = (f) => (p.share[f] === 'shared' ? group(ch.id).filter((id) => id !== ch.id).map((id) => store.getChannel(id)).filter((b) => b && profileOf(b).share[f] === 'shared').map((b) => b.name) : []);
    let problems = [];
    try { problems = require('./yt-host').check(require('./yt-host').normHost(h)); } catch (_) {}
    return {
      ok: true, channel_id: ch.id, name: ch.name, niche: ch.niche, audience: ch.audience, tone: ch.tone, language: ch.language, voice: ch.voice || '', made_for_kids: ch.made_for_kids === true, format: ch.format,
      about: p.about, age: { text: ageText(p.about, ch.made_for_kids), notes: ageNotes(p.about, ch.made_for_kids), kids_effects: KIDS_EFFECTS, avoid_suggested: AVOID[p.about.rating] || AVOID.general, avoid_by_rating: AVOID, ratings: RATING_LABEL },
      host: {
        enabled: h.enabled === true, name: h.name || '', look: h.look || '', character_lock: h.character_lock || '', reference: h.reference || '', reference_url: h.reference && exists(h.reference) ? `${fileUrl(h.reference)}?v=${v}` : null,
        who: p.host.who, personality: p.host.personality, speech: p.host.speech, catchphrases: p.host.catchphrases, never_says: p.host.never_says, main: p.host.main,
        images: p.host.images.map((m) => Object.assign({}, m, { main: m.id === p.host.main, missing: !exists(imgPath(ch.id, m)), url: exists(imgPath(ch.id, m)) ? `${fileUrl(imgPath(ch.id, m))}?v=${v}` : null })),
        problems, folder: hostDir(ch.id),
      },
      facts: p.facts, fact_kinds: FACT_KIND_LABEL, sisters, share: p.share, shared_with: { host: sharedWith('host'), facts: sharedWith('facts') }, continuity: p.continuity,
      limits: { description: LIMITS.description, tagline: LIMITS.tagline, facts: LIMITS.facts, images: LIMITS.images },
      notes: ['The channel description is for YouTube Studio → Customization → Basic info → Description (📋 Copy, then paste it there). The app does not change your channel on YouTube.', 'The host is a made-up character — never a real person\'s face or name.'],
    };
  }

  // ---------------- duplicate · export · import
  const PORTABLE = ['name', 'niche', 'topics', 'audience', 'tone', 'format', 'target_seconds', 'language', 'voice', 'visual', 'meta_style', 'made_for_kids', 'synthetic_media', 'writer', 'reviewer', 'cadence', 'approval'];
  const HOST_PORTABLE = ['enabled', 'name', 'look', 'character_lock', 'seed', 'appears', 'every_n', 'animate', 'in_thumbnail'];
  function duplicate(chId, o = {}) {
    const src = need(chId); const p = profileOf(src);
    const c = JSON.parse(JSON.stringify(src));
    for (const k of ['id', 'created_at', 'updated_at', 'book']) delete c[k];
    c.name = line(o.name, 100) || `${src.name} (copy)`;
    c.active = false; // the scheduler plans nothing until you turn it on
    if (LANG_RE.test(String(o.language || ''))) c.language = String(o.language);
    c.host = Object.assign({}, c.host, { reference: '' });
    if (isObj(c.languages)) c.languages = Object.assign({}, c.languages, { sisters: {} });
    c.profile = Object.assign({}, p, { sisters: [], host: Object.assign({}, p.host, { images: [], main: '', ref_sig: '' }) });
    const r = store.saveChannel(c);
    if (!r.ok) throw err(r.error || 'SAVE_FAILED', r.message || 'The copy could not be made.');
    const nu = r.channel;
    for (const m of p.host.images) { if (exists(imgPath(src.id, m))) { try { keepPicture(nu.id, fs.readFileSync(imgPath(src.id, m)), m.from, { id: m.id, note: m.note }); } catch (_) {} } }
    if (p.host.main && profileOf(need(nu.id)).host.images.some((x) => x.id === p.host.main)) setMain(nu.id, p.host.main, { noShare: true });
    if (o.as_sister) link(src.id, nu.id, { relation: o.relation, lang: o.lang || o.language, share: isObj(o.share) ? o.share : undefined });
    log('yt-profile', { id: src.id, step: 'duplicated', copy: nu.id, pictures: p.host.images.length, sister: o.as_sister ? 1 : 0 });
    return need(nu.id);
  }
  function exportProfile(chId, o = {}) {
    const ch = need(chId); const p = profileOf(ch);
    const d = new Date(now()); const pad = (n) => String(n).padStart(2, '0');
    const dir = o.dir ? path.resolve(String(o.dir)) : path.join(store.channelDir(ch.id), 'export', `profile-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`);
    fs.mkdirSync(dir, { recursive: true });
    const channel = {}; for (const k of PORTABLE) if (ch[k] !== undefined) channel[k] = ch[k];
    const host = {}; for (const k of HOST_PORTABLE) if (ch.host && ch.host[k] !== undefined) host[k] = ch.host[k];
    const images = [];
    for (const m of p.host.images) {
      if (!exists(imgPath(ch.id, m))) continue;
      const buf = fs.readFileSync(imgPath(ch.id, m));
      fs.copyFileSync(imgPath(ch.id, m), path.join(dir, m.file));
      images.push({ id: m.id, file: m.file, from: m.from, note: m.note, main: m.id === p.host.main, mime: (sniff(buf) || {}).mime || 'image/png', data: buf.toString('base64') });
    }
    const data = { kind: 'autoinjector-youtube-profile', version: VERSION, exported_at: iso(), channel, host, profile: Object.assign({}, p, { sisters: [], host: Object.assign({}, p.host, { images: [], main: '', ref_sig: '' }) }), images };
    const file = path.join(dir, 'profile.json');
    storeLib.writeJson(file, data);
    log('yt-profile', { id: ch.id, step: 'exported', pictures: images.length, facts: p.facts.length });
    return { ok: true, dir, file, pictures: images.length, message: `Exported to ${dir} — profile.json holds the profile and the host pictures (the pictures are next to it too).` };
  }
  function readImport(o) {
    let text = null; let base = null;
    if (o.json !== undefined) { text = typeof o.json === 'string' ? o.json : JSON.stringify(o.json); }
    else if (o.file) {
      let f = path.resolve(String(o.file));
      try { if (fs.statSync(f).isDirectory()) f = path.join(f, 'profile.json'); } catch (_) {}
      let st = null; try { st = fs.statSync(f); } catch (_) {}
      if (!st || !st.isFile()) throw err('NO_FILE', 'That profile file was not found.');
      if (st.size > 400 * 1024 * 1024) throw err('TOO_BIG', 'That file is too big to be a profile.');
      text = fs.readFileSync(f, 'utf8'); base = path.dirname(f);
    } else throw err('NO_FILE', 'Choose a profile file (profile.json) to import.');
    if (text.length > 400 * 1024 * 1024) throw err('TOO_BIG', 'That file is too big to be a profile.');
    let data = null; try { data = JSON.parse(text); } catch (_) {}
    if (!isObj(data) || data.kind !== 'autoinjector-youtube-profile' || !isObj(data.profile)) throw err('NOT_A_PROFILE', 'That file is not a channel profile exported from AutoInjector.');
    if (Number(data.version) > VERSION) throw err('NEWER_VERSION', 'That profile was made by a newer AutoInjector — update the app first.');
    return { data, base };
  }
  function importProfile(o = {}) {
    const { data, base } = readImport(o);
    const prof = normProfile(Object.assign({}, data.profile, { sisters: [], host: Object.assign({}, data.profile.host, { images: [], main: '', ref_sig: '' }) }), null);
    const hostIn = {}; for (const k of HOST_PORTABLE) if (isObj(data.host) && data.host[k] !== undefined) hostIn[k] = data.host[k];
    let ch;
    if (o.into) {
      const t = need(o.into);
      const keep = profileOf(t);
      const top = {}; for (const k of ['niche', 'audience', 'tone', 'voice', 'made_for_kids']) if (isObj(data.channel) && data.channel[k] !== undefined) top[k] = data.channel[k];
      ch = save(t, Object.assign(top, { host: hostIn, profile: Object.assign({}, prof, { sisters: keep.sisters, share: keep.share, host: Object.assign({}, prof.host, { images: keep.host.images, main: keep.host.main, ref_sig: keep.host.ref_sig }) }) }));
    } else {
      const c = {}; for (const k of PORTABLE) if (isObj(data.channel) && data.channel[k] !== undefined) c[k] = data.channel[k];
      if (o.name) c.name = line(o.name, 100);
      const r = store.saveChannel(Object.assign(c, { active: false, host: hostIn, profile: prof }));
      if (!r.ok) throw err(r.error || 'SAVE_FAILED', r.message || 'The profile could not be imported.');
      ch = r.channel;
    }
    let added = 0, mainId = null, skipped = 0;
    for (const m of (Array.isArray(data.images) ? data.images : []).slice(0, LIMITS.images)) {
      let buf = m && m.data ? decodeData(m.data) : null;
      if (!buf && base && m && m.file) { const f = path.join(base, path.basename(String(m.file))); if (exists(f) && fs.statSync(f).size <= LIMITS.image_bytes) buf = fs.readFileSync(f); }
      if (!buf || !sniff(buf)) { skipped++; continue; }
      try { const e = keepPicture(ch.id, buf, 'import', { id: m.id, note: m.note }); added++; if (m.main) mainId = e.id; } catch (_) { skipped++; }
    }
    if (mainId) setMain(ch.id, mainId);
    log('yt-profile', { id: ch.id, step: o.into ? 'imported-into' : 'imported', pictures: added, skipped, facts: prof.facts.length });
    return { ok: true, channel: need(ch.id), pictures: added, skipped, created: !o.into, message: o.into ? `The profile was loaded into “${ch.name}” (${added} host picture${added === 1 ? '' : 's'}).` : `A new channel “${ch.name}” was made from the profile (${added} host picture${added === 1 ? '' : 's'}). It is paused — turn it on in 📡 Channels when you are ready.` };
  }

  // ---------------- 🧪 test pictures of the host (yt-host.js), kept in <channel>/host/test-N.png
  async function testPictures(chId) {
    const ch = need(chId);
    const host = require('./yt-host');
    const r = await host.testHost(Object.assign({}, ch.host, { enabled: true }), { dir: hostDir(ch.id), channelId: ch.id, format: ch.format, style: ch.visual && ch.visual.style }, (typeof deps.mediaDeps === 'function' ? deps.mediaDeps() : deps.mediaDeps) || {});
    if (!r.ok) return r;
    return Object.assign({}, r, { urls: r.paths.map((f) => `${fileUrl(f)}?v=${Date.now()}`) });
  }

  // ---------------- keeping old channels and outside changes in step
  /** One channel: profile defaults; a reference picture set elsewhere (🧑 Use this face, a typed path, an older
   *  channel) becomes the main host picture inside the channel folder; no link to a removed channel. (Links are made
   *  both ways by link() / unlink(); a link set in 🌍 Languages stays one-way, as it always was.) */
  function reconcile(chId) {
    if (busy.has(chId)) return false;
    busy.add(chId);
    let changed = false;
    try {
      let ch = store.getChannel(chId); if (!ch) return false;
      if (!isObj(ch.profile) || ch.profile.version !== VERSION) { ch = saveProfile(ch, {}); changed = true; }
      const p = profileOf(ch); const ref = ch.host && ch.host.reference;
      if (ref && exists(ref) && sigOf(ref) !== p.host.ref_sig) {
        const buf = fs.readFileSync(ref);
        if (sniff(buf) && buf.length <= LIMITS.image_bytes && p.host.images.length < LIMITS.images) {
          const e = keepPicture(ch.id, buf, 'reference', { note: 'the reference picture' });
          setMain(ch.id, e.id);
          changed = true;
        } else { saveProfile(ch, { host: { ref_sig: sigOf(ref) } }); }
      } else if (!ref && p.host.main) {
        const m = p.host.images.find((x) => x.id === p.host.main);
        if (m && exists(imgPath(ch.id, m))) { setMain(ch.id, m.id, { noShare: true }); changed = true; }
      }
      ch = store.getChannel(chId);
      const pp = profileOf(ch);
      const alive = pp.sisters.filter((s) => store.getChannel(s.channel_id));
      if (alive.length !== pp.sisters.length) { ch = saveProfile(ch, { sisters: alive }); changed = true; }
    } catch (e) { log('yt-profile', { id: chId, step: 'reconcile', outcome: String((e && e.code) || 'ERROR').slice(0, 40), severity: 'warn' }); }
    finally { busy.delete(chId); }
    return changed;
  }
  function migrateAll() { let n = 0; for (const c of store.listChannels()) if (reconcile(c.id)) n++; if (n) log('yt-profile', { step: 'migrated', channels: n }); return n; }
  function onStoreEvent(what, data) {
    if (what !== 'channel' || !data || !data.id) return;
    if (!data.removed) { reconcile(data.id); return; }
    for (const c of store.listChannels()) if (profileOf(c).sisters.some((s) => s.channel_id === data.id)) reconcile(c.id); // its sisters forget it
  }

  // ---------------- the pipeline hooks (yt-pipeline.js deps.extensions)
  const extension = {
    scriptPrompt: (ep, ch) => profileLines(ch),
    reviewPrompt: (ep, ch) => reviewLines(ch),
    afterScript(ep, ch) {
      const p = profileOf(ch);
      if (!p.facts.length && !p.host.never_says.length) return null;
      const scenes = (ep.script && ep.script.scenes) || [];
      const rv = (ep.script && ep.script.review) || {};
      const ai = (Array.isArray(rv.contradictions) ? rv.contradictions : []).map((c) => {
        const f = Number.isInteger(c.fact) && c.fact >= 1 ? p.facts[c.fact - 1] : null;
        return { fact_id: f ? f.id : null, fact: f ? f.text : (c.fact === 0 && p.host.never_says.length ? 'What the host never says' : 'A key fact'), says: String(c.says || '').slice(0, 300), scene: null, by: rv.by || 'ai', code: c.fact === 0 ? 'HOST_NEVER_SAYS' : 'CONTRADICTS_FACT' };
      }).filter((x) => x.says);
      const items = dedupe(ai.concat(localContradictions(ch, scenes)));
      log('yt-profile', { id: ep.id, step: 'continuity', facts: p.facts.length, flagged: items.length });
      return { continuity: { checked_at: iso(), script_hash: scriptHash(scenes), facts: p.facts.length, by: rv.by || null, items } };
    },
    preflight: (ep, ch) => checksOf(ep, ch),
    holdAuto: (ep, ch) => continuityItems(ep, ch).length > 0,
  };

  return { view, saveAll, addFact, editFact, link, unlink, addPicture, removePicture, setMain, testPictures, duplicate, exportProfile, importProfile, reconcile, migrateAll, onStoreEvent, extension, group, shareOut, decorate: (ep, ch) => ({ continuity: ep && ch ? Object.assign({}, ep.continuity || {}, { items: continuityItems(ep, ch) }) : (ep && ep.continuity) || null }) };
}

// ------------------------------------------------------------------ IPC (yt-main.js calls this)
/**
 *   yt:profile         { channel_id } → the profile page's data (read)
 *   yt:profile-save    { channel_id, name?, niche?, audience?, tone?, language?, voice?, made_for_kids?, about?, host?, share?, continuity? }
 *   yt:profile-fact    { channel_id, add: { text, kind?, episode_id? } } · { channel_id, id, text?, kind?, remove? }
 *   yt:profile-sister  { channel_id, sister_id, relation?, lang?, share? } · { channel_id, sister_id, unlink: true }
 *   yt:profile-image   { channel_id, add: { data | from, kind?, main? } } · { channel_id, main: <image id> | '' } · { channel_id, remove: <image id> } · { channel_id, test: true }
 *   yt:profile-copy    { channel_id, action: 'duplicate', name?, as_sister?, relation?, lang?, share? } · { channel_id, action: 'export' } · { action: 'import', file | json, into?, name? }
 */
const CHANNELS = Object.freeze(['yt:profile', 'yt:profile-save', 'yt:profile-fact', 'yt:profile-sister', 'yt:profile-image', 'yt:profile-copy']);
function installProfile({ ipcMain, store, safe, log, mediaDeps, broadcast, extensions }) {
  const profile = createYtProfile({ store, log, mediaDeps });
  if (Array.isArray(extensions)) extensions.push(profile.extension);
  const ok = (ch, extra) => Object.assign({ ok: true }, extra || {}, { profile: profile.view(ch.id) });
  const run = (fn) => safe(async (p) => {
    try { return await fn(p); } catch (e) { if (e instanceof ProfileError) return { ok: false, error: e.code, message: e.message }; throw e; }
  });
  const chId = (p) => { const id = String(p.channel_id || ''); if (id) return id; const all = store.listChannels(); return all.length === 1 ? all[0].id : ''; };
  const tell = (id) => { try { if (broadcast) broadcast('yt', { type: 'profile', channel_id: id }); } catch (_) {} };

  ipcMain.handle('yt:profile', run(async (p) => profile.view(chId(p))));
  ipcMain.handle('yt:profile-save', run(async (p) => { const src = isObj(p.profile) ? Object.assign({}, p.profile, { channel_id: p.channel_id }) : p; const ch = profile.saveAll(chId(src), src); tell(ch.id); return ok(ch, { message: 'Profile saved.' }); }));
  ipcMain.handle('yt:profile-fact', run(async (p) => {
    const id = chId(p);
    if (isObj(p.add)) { const r = profile.addFact(id, p.add); tell(id); return ok(r.channel, { fact: r.fact, existing: !!r.existing, message: r.existing ? 'That fact is already in the profile.' : 'Remembered — every new script keeps to it.' }); }
    if (p.fact_id || (p.id && p.channel_id)) { const ch = profile.editFact(id, String(p.fact_id || p.id), { text: p.text, kind: p.kind, remove: !!p.remove }); tell(id); return ok(ch, { message: p.remove ? 'Fact removed.' : 'Fact saved.' }); }
    return { ok: false, error: 'BAD_REQUEST', message: 'Say what to do: add: { text } or the fact\'s id with text / remove.' };
  }));
  ipcMain.handle('yt:profile-sister', run(async (p) => {
    const id = chId(p);
    if (p.unlink) { const ch = profile.unlink(id, String(p.sister_id || '')); tell(id); return ok(ch, { message: 'Unlinked.' }); }
    const r = profile.link(id, String(p.sister_id || ''), { relation: p.relation, lang: p.lang, share: p.share });
    tell(id);
    return ok(r.a, { message: `“${r.a.name}” and “${r.b.name}” are sister channels now.` });
  }));
  ipcMain.handle('yt:profile-image', run(async (p) => {
    const id = chId(p);
    if (p.test) return profile.testPictures(id);
    if (isObj(p.add)) { const r = profile.addPicture(id, p.add); tell(id); return ok(r.channel, { image: r.entry, message: profile.view(id).host.main === r.entry.id ? 'Kept — this is the host\'s main reference picture now.' : 'Kept in the channel folder.' }); }
    if (p.remove) { const ch = profile.removePicture(id, String(p.remove)); tell(id); return ok(ch, { message: 'Picture removed.' }); }
    if (p.main !== undefined) { const ch = profile.setMain(id, String(p.main || '')); tell(id); return ok(ch, { message: p.main ? 'This is the main reference picture now — every new host picture and thumbnail starts from it.' : 'No main reference picture.' }); }
    return { ok: false, error: 'BAD_REQUEST', message: 'Say what to do: add, main, remove or test.' };
  }));
  ipcMain.handle('yt:profile-copy', run(async (p) => {
    const action = String(p.action || '');
    if (action === 'duplicate') { const ch = profile.duplicate(chId(p), p); tell(ch.id); return ok(ch, { channel: ch, message: `“${ch.name}” was made from this profile. It is paused — turn it on in 📡 Channels when it is ready.` }); }
    if (action === 'export') return profile.exportProfile(chId(p), {});
    if (action === 'import') { const r = profile.importProfile({ file: p.file, json: p.json, into: p.into, name: p.name }); tell(r.channel.id); return Object.assign(r, { profile: profile.view(r.channel.id) }); }
    return { ok: false, error: 'BAD_ACTION', message: 'Actions: duplicate, export, import.' };
  }));
  store.subscribe((what, data) => profile.onStoreEvent(what, data));
  profile.migrateAll();
  return profile;
}

module.exports = { createYtProfile, installProfile, normProfile, profileOf, profileLines, reviewLines, localContradictions, continuityItems, checksOf, ageNotes, ageText, syncSisters, sniff, CHANNELS, VERSION, RATINGS, FACT_KINDS, RELATIONS, KIDS_EFFECTS, AVOID, LIMITS };
