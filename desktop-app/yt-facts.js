'use strict';
/*
 * yt-facts.js — 📺 🔎 Fact checking with sources.
 *
 * After the script is written (and reviewed by the second AI), a checker AI lists every checkable claim in the
 * narration and gives a source for each one — an AI pane can browse, so "auto" asks Claude / Gemini / ChatGPT
 * first (never the AI that wrote the script when another one is free). Then, unless turned off, every source link
 * is opened (HEAD, then GET) to see that the page is really there: a dead link turns "supported" into "unsure".
 * Nothing is invented here: a claim without a working source is never shown as supported.
 *
 *   ep.facts = { at, by, script_hash, claims: [{ scene, claim, verdict: supported|unsupported|unsure,
 *                source_title, url, link: ok|dead|unreachable|skipped|null, note, by_user? }],
 *                counts: { supported, unsupported, unsure }, error? }
 *
 *   • the description gets "Sources:" with the supported claims' pages (channel setting, on by default);
 *   • the review shows each claim (✔ / ✖ / ?) with its source; unsupported ones are warnings (or, with "block
 *     unsupported", problems that stop the approval); "Publish for me" waits for you while any claim is open;
 *   • a script edited after the check: the review says the check is old, and the metadata step checks again.
 * Logs: ids, counts, codes — never a claim, a URL or a prompt.
 */
const crypto = require('crypto');
const { contentOf } = require('./yt-content-settings');

const MAX_CLAIMS = 20;
const VERDICTS = ['supported', 'unsupported', 'unsure'];
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clip = (v, n) => String(v == null ? '' : v).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);

function scriptHash(ep) {
  const t = ep && ep.script && Array.isArray(ep.script.scenes) ? ep.script.scenes.map((s) => s.narration || '').join('\n') : '';
  return crypto.createHash('sha1').update(t).digest('hex').slice(0, 16);
}
function cleanUrl(u) {
  const s = String(u || '').trim();
  if (!/^https?:\/\/[^\s<>"]+$/i.test(s) || s.length > 500) return '';
  try { const x = new URL(s); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : ''; } catch (_) { return ''; }
}
/** Links an AI gives are opened from the user's PC — never one into the home network. */
function privateHost(u) {
  let host = '';
  try { host = new URL(u).hostname.toLowerCase(); } catch (_) { return true; }
  host = host.replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.local') || host.endsWith('.localhost') || host.endsWith('.internal') || !host.includes('.') && !host.includes(':')
    || /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host);
}

function prompt(ch, ep) {
  const scenes = (ep.script && ep.script.scenes) || [];
  return [
    'You are a careful fact checker for a YouTube video. Below is its narration, scene by scene.',
    `Topic: ${ep.topic || ''}`,
    `List every checkable factual claim (numbers, dates, names, records, science, history) — at most ${MAX_CLAIMS}, the most important first. Skip opinions and jokes.`,
    'For each claim give the best source you can find: a reputable page (an encyclopedia, a scientific body or journal, a government agency, a museum, a major news outlet). If you can browse the web, open the page and check it says so.',
    'NEVER invent a link. If you do not know an exact page that supports the claim, give "url": "" and say "unsure". If the claim is wrong or you find nothing that supports it, say "unsupported" and explain in "note".',
    'Answer with ONLY a JSON object: {"claims": [{"scene": 1, "claim": "…", "verdict": "supported|unsupported|unsure", "source_title": "…", "url": "https://…", "note": "…"}]}',
    `The narration:\n${scenes.map((s, i) => `Scene ${i + 1}: ${s.narration}`).join('\n').slice(0, 9000)}`,
  ].join('\n\n');
}

function normClaims(list) {
  const out = [];
  for (const c of Array.isArray(list) ? list : []) {
    if (!isObj(c)) continue;
    const claim = clip(c.claim, 300);
    if (!claim) continue;
    const url = cleanUrl(c.url);
    let verdict = VERDICTS.includes(String(c.verdict).toLowerCase()) ? String(c.verdict).toLowerCase() : 'unsure';
    if (verdict === 'supported' && !url) verdict = 'unsure'; // no page, no "supported"
    out.push({ scene: Number.isInteger(Number(c.scene)) && Number(c.scene) > 0 ? Number(c.scene) : null, claim, verdict, source_title: clip(c.source_title, 150), url, link: null, note: clip(c.note, 300) });
    if (out.length >= MAX_CLAIMS) break;
  }
  return out;
}
function counts(claims) {
  const c = { supported: 0, unsupported: 0, unsure: 0 };
  for (const x of claims || []) c[x.verdict] = (c[x.verdict] || 0) + 1;
  return c;
}

/** Open one source link: 'ok' | 'dead' (404 / 410 / no such site) | 'unreachable' (timeout, refused, blocked). */
async function probeLink(url, { fetch: f, timeoutMs = 8000, allowHosts = [] } = {}) {
  if (!url) return null;
  if (privateHost(url) && !allowHosts.includes(new URL(url).hostname)) return 'skipped';
  if (typeof f !== 'function') return null;
  for (const method of ['HEAD', 'GET']) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await f(url, { method, redirect: 'follow', signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (link check)', Accept: 'text/html,*/*' } });
      try { if (r && r.body && typeof r.body.cancel === 'function') r.body.cancel().catch(() => {}); } catch (_) {}
      const s = r && r.status;
      if (s >= 200 && s < 400) return 'ok';
      if (s === 404 || s === 410) return 'dead';
      if (method === 'HEAD') continue; // 403 / 405 / 5xx on HEAD: some sites only answer GET
      return s >= 500 || s === 401 || s === 403 || s === 429 ? 'unreachable' : 'dead';
    } catch (e) {
      if (method === 'HEAD') continue;
      return e && e.cause && /ENOTFOUND/.test(String(e.cause.code || '')) ? 'dead' : 'unreachable';
    } finally { clearTimeout(t); }
  }
  return 'unreachable';
}

/** "Sources:" block for the description (replaces an older one). */
const SOURCES_HEAD = 'Sources:';
function withSources(description, facts, { maxBytes = 4900 } = {}) {
  // take out an older block, keep a trailing hashtag line ("#Shorts") last
  const ls = String(description || '').split('\n');
  for (let i = 0; i < ls.length; i++) {
    if (ls[i] !== SOURCES_HEAD || (i > 0 && ls[i - 1] !== '')) continue;
    let j = i + 1; while (j < ls.length && ls[j].startsWith('•')) j++;
    ls.splice(i, j - i); i--;
  }
  let body = ls.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
  let tag = '';
  const m = /(?:^|\n\n)(#[A-Za-z0-9_]+(?: #[A-Za-z0-9_]+)*)$/.exec(body);
  if (m) { tag = m[1]; body = body.slice(0, m.index).replace(/\s+$/, ''); }
  const seen = new Set();
  const lines = [];
  for (const c of (facts && facts.claims) || []) {
    if (c.verdict !== 'supported' || !c.url || c.link === 'dead' || seen.has(c.url)) continue;
    seen.add(c.url);
    lines.push(`• ${(c.source_title || c.url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]).replace(/[<>\n]/g, ' ').slice(0, 90)} — ${c.url}`);
    if (lines.length >= 12) break;
  }
  const join = (parts) => parts.filter(Boolean).join('\n\n');
  while (lines.length) {
    const out = join([body, `${SOURCES_HEAD}\n${lines.join('\n')}`, tag]);
    if (Buffer.byteLength(out, 'utf8') <= maxBytes) return out;
    lines.pop();
  }
  return join([body, tag]);
}

function createFacts({ ai, fetch: f, log = () => {}, allowLinkHosts = [], now = Date.now } = {}) {
  /** Check the claims of an episode's script now. Never throws for an AI that can't answer: { ok:false, … }. */
  async function check(ep, ch, { signal } = {}) {
    const cfg = contentOf(ch).facts;
    if (!ai || typeof ai.ask !== 'function') return { ok: false, error: 'NO_AI', message: 'No AI is connected to check the facts.' };
    if (!ep.script || !(ep.script.scenes || []).length) return { ok: false, error: 'NO_SCRIPT', message: 'There is no script to check yet.' };
    const t0 = now();
    const r = await ai.ask({ who: cfg.checker, role: 'reviewer', prompt: prompt(ch, ep), signal, avoid: ep.script.writer || undefined });
    if (signal && signal.aborted) { const e = new Error('Stopped.'); e.code = 'CANCELLED'; throw e; }
    if (!r || !r.ok) {
      log('yt-facts', { id: ep.id, outcome: String((r && r.error) || 'AI_FAILED').slice(0, 40), severity: 'warn' });
      return { ok: false, error: 'AI_FAILED', message: `The fact checker could not answer${r && r.say ? ` (${String(r.say).slice(0, 120)})` : ''}.` };
    }
    const { parseJson } = require('./yt-pipeline');
    const obj = parseJson(r.text);
    if (!obj || !Array.isArray(obj.claims)) return { ok: false, error: 'BAD_AI_ANSWER', message: 'The fact checker\'s answer had no list of claims in it.' };
    const claims = normClaims(obj.claims);
    // the second reviewer's flagged facts are claims too (unless the checker covered them)
    const flagged = (ep.script.review && ep.script.review.flagged_facts) || [];
    const { sameTopic } = require('./yt-store');
    for (const fl of flagged) if (claims.length < MAX_CLAIMS && !claims.some((c) => sameTopic(c.claim, fl))) claims.push({ scene: null, claim: clip(fl, 300), verdict: 'unsure', source_title: '', url: '', link: null, note: 'Flagged by the second reviewer.' });
    if (cfg.verify_links) {
      for (const c of claims) {
        if (!c.url) continue;
        if (signal && signal.aborted) break;
        c.link = await probeLink(c.url, { fetch: f, allowHosts: allowLinkHosts });
        if (c.link === 'dead' && c.verdict === 'supported') { c.verdict = 'unsure'; c.note = clip(`${c.note ? `${c.note} ` : ''}(The source link does not open.)`, 300); }
      }
    }
    const facts = { at: new Date(now()).toISOString(), by: r.who || null, script_hash: scriptHash(ep), claims, counts: counts(claims) };
    log('yt-facts', { id: ep.id, outcome: 'checked', claims: claims.length, supported: facts.counts.supported, unsupported: facts.counts.unsupported, unsure: facts.counts.unsure, ms: now() - t0 });
    return { ok: true, facts };
  }

  // 📖 a serialized story, or an episode made from one of the user's books (yt-book.js), is fiction: nothing to check
  const isFiction = (ch, ep) => contentOf(ch).story.on || !!(ep && ep.book && typeof ep.book === 'object');
  const enabled = (ep, ch) => contentOf(ch).facts.on && !isFiction(ch, ep);

  const extension = {
    name: 'facts',
    async afterScript(ep, ch, ctx) {
      if (!enabled(ep, ch)) return null;
      const r = await check(ep, ch, ctx);
      return { facts: r.ok ? r.facts : { at: new Date(now()).toISOString(), error: r.error, message: r.message, claims: [], counts: counts([]), script_hash: scriptHash(ep) } };
    },
    async metadata(ep, ch, meta, ctx) {
      if (!enabled(ep, ch)) return meta;
      let facts = ep.facts;
      if (!facts || facts.error || facts.script_hash !== scriptHash(ep)) { // edited after the check, or the checker failed: once more
        const r = await check(ep, ch, ctx).catch((e) => { if (e && e.code === 'CANCELLED') throw e; return { ok: false }; });
        if (r.ok) { facts = r.facts; ep.facts = facts; if (typeof extension.save === 'function') extension.save(ep.id, facts); }
      }
      if (!facts || !contentOf(ch).facts.sources_in_description) return meta;
      return Object.assign({}, meta, { description: withSources(meta.description, facts) });
    },
    preflight(ep, ch) {
      if (!ch || !enabled(ep, ch) || !ep.script || !(ep.script.scenes || []).length) return null;
      const cfg = contentOf(ch).facts;
      const out = { problems: [], warnings: [] };
      const f = ep.facts;
      if (!f || f.error) { out.warnings.push({ code: 'FACTS_NOT_CHECKED', message: `The facts were not checked${f && f.message ? ` (${f.message})` : ''} — press 🔎 Check the facts, or check them yourself.` }); return out; }
      if (f.script_hash && f.script_hash !== scriptHash(ep)) out.warnings.push({ code: 'FACTS_STALE', message: 'The script changed after the facts were checked — check them again.' });
      const bad = (f.claims || []).filter((c) => c.verdict === 'unsupported');
      const open = (f.claims || []).filter((c) => c.verdict === 'unsure');
      if (bad.length) (cfg.block_unsupported ? out.problems : out.warnings).push({ code: 'UNSUPPORTED_CLAIMS', message: `${bad.length} claim${bad.length === 1 ? ' has' : 's have'} no source that backs ${bad.length === 1 ? 'it' : 'them'}: ${bad.slice(0, 3).map((c) => `“${c.claim.slice(0, 90)}”`).join('; ')}${bad.length > 3 ? ' …' : ''} — change the script or mark them checked.` });
      if (open.length) out.warnings.push({ code: 'CLAIMS_TO_CHECK', message: `${open.length} claim${open.length === 1 ? '' : 's'} could not be confirmed with a working source — see 🔎 Facts.` });
      return out;
    },
    holdAuto(ep, ch) {
      if (!enabled(ep, ch)) return false;
      const f = ep.facts;
      return !f || !!f.error || (f.claims || []).some((c) => c.verdict !== 'supported') || (f.script_hash && f.script_hash !== scriptHash(ep));
    },
  };

  /** The user marks / corrects a claim from the review (✔ checked it myself, a better link, remove it). */
  function editClaim(facts, index, patch) {
    const f = Object.assign({ claims: [] }, facts || {});
    const claims = (f.claims || []).slice();
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i >= claims.length) return { ok: false, error: 'NO_CLAIM', message: 'That claim was not found.' };
    if (patch && patch.remove) claims.splice(i, 1);
    else {
      const c = Object.assign({}, claims[i]);
      if (patch.url !== undefined) { const u = cleanUrl(patch.url); if (patch.url && !u) return { ok: false, error: 'BAD_URL', message: 'That doesn\'t look like a web address (https://…).' }; c.url = u; c.link = null; }
      if (patch.source_title !== undefined) c.source_title = clip(patch.source_title, 150);
      if (patch.verdict !== undefined) { if (!VERDICTS.includes(patch.verdict)) return { ok: false, error: 'BAD_VERDICT', message: 'A claim is supported, unsupported or unsure.' }; c.verdict = patch.verdict; }
      if (patch.note !== undefined) c.note = clip(patch.note, 300);
      c.by_user = true;
      claims[i] = c;
    }
    f.claims = claims; f.counts = counts(claims);
    return { ok: true, facts: f };
  }

  return { check, extension, editClaim, probeLink: (u) => probeLink(u, { fetch: f, allowHosts: allowLinkHosts }) };
}

module.exports = { createFacts, withSources, normClaims, scriptHash, probeLink, privateHost, cleanUrl, counts, prompt, SOURCES_HEAD };
