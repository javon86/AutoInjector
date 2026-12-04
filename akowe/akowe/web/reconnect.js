/* 🎯 Reconnect an AI from the ⚡ Make-a-book window (its start window and the run window).
 *
 * Inside AutoInjector (its 📖 Akọwe tab) the page has window.autoInjectorHost (desktop-app/akowe-view-preload.js):
 * one "🎯 Reconnect ChatGPT / Claude / Gemini" button per AI, each with that AI's state from AutoInjector (the same
 * state its bridge health gives: working, being repaired, needs fixing). A broken AI's button stands out. Pressing it
 * switches AutoInjector to its 🤖 tab, opens that AI's 🎯 card and starts "🔢 Do it for me with a number" by itself —
 * the author types the number into that AI's chat and presses Send, and AutoInjector learns the rest.
 *
 * If the AI is working on Akọwe's own request, the bar says so and offers "set it up anyway" or wait.
 * Without AutoInjector (Akọwe in a normal browser) the buttons are not shown; when Akọwe uses an AI through
 * AutoInjector, one line says where the buttons are. Nothing here is logged.
 */

const SITES = [['chatgpt', 'ChatGPT'], ['claude', 'Claude'], ['gemini', 'Gemini']];
const LOOK = {   // state → [icon, word, tone]; tone "bad" = the button stands out
  ok: ['✔', 'working', 'ok'], repairing: ['🔧', 'being repaired', 'warn'], needs_user: ['⚠️', 'needs fixing', 'bad'],
  broken: ['⚠️', 'needs fixing', 'bad'], unknown: ['○', 'not checked yet', 'info'],
};
const REFRESH_MS = 10000;
const live = new Set();   // the bars on the page now (refreshed every REFRESH_MS and when the page shows again)
let timer = null;

/** AutoInjector's host calls, or null when Akọwe does not run inside AutoInjector. */
export function host() {
  try {
    const x = window.autoInjectorHost;
    return x && Number(x.version) >= 1 && typeof x.reconnect === 'function' && typeof x.sites === 'function' ? x : null;
  } catch { return null; }
}

function ensureTimer() {
  if (timer) return;
  timer = setInterval(() => {
    for (const b of [...live]) { if (!document.contains(b.el)) live.delete(b); else if (document.visibilityState === 'visible') b.refresh(); }
    if (!live.size) { clearInterval(timer); timer = null; }
  }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') for (const b of live) if (document.contains(b.el)) b.refresh(); });
}

/**
 * The 🎯 bar. ctx: {h, api, toast?, announce?}. Returns {el, refresh}; el stays empty (hidden) when there is nothing
 * to show. Keep one bar per window and re-append its el when the window redraws (its message survives).
 */
export function reconnectBar(ctx, { testid = 'ai-reconnect' } = {}) {
  const { h } = ctx;
  const el = h('div', { class: 'ai-reconnect', 'data-testid': testid, hidden: true, role: 'group', 'aria-label': 'Set an AI up again in AutoInjector' });
  const st = { sites: null, msg: null, busySite: null, pending: null, hint: false };
  const say = text => { try { if (ctx.announce) ctx.announce(text); } catch { /* ignore */ } };

  function draw() {
    while (el.firstChild) el.removeChild(el.firstChild);
    const hst = host();
    if (!hst) {
      el.hidden = !st.hint;
      if (st.hint) el.appendChild(h('p', { class: 'small muted', 'data-testid': `${testid}-hint` },
        '🎯 To set an AI up again (ChatGPT, Claude or Gemini), open Akọwe inside AutoInjector — its 📖 Akọwe tab. There this window has a 🎯 Reconnect button for each AI.'));
      return;
    }
    el.hidden = false;
    const btns = SITES.map(([site, name]) => {
      const info = (st.sites && st.sites[site]) || null;
      const look = LOOK[info && info.state] || LOOK.unknown;
      const tone = info ? look[2] : 'info';
      const word = !info ? 'asking AutoInjector…' : info.teaching ? 'being set up now' : look[1];
      const title = tone === 'bad'
        ? `${name} ${look[1]}. Press to open its 🎯 card in AutoInjector and set it up again with a number.`
        : `Opens ${name}’s 🎯 card in AutoInjector and sets it up again with a number (you type the number into ${name} and press Send).`;
      return h('button', { type: 'button', class: `rc-btn rc-${tone}`, 'data-site': site, 'data-state': info ? info.state : 'unknown',
        'data-testid': `${testid}-${site}`, disabled: st.pending === site, title, onclick: () => press(site, false) },
        h('span', { 'aria-hidden': 'true' }, '🎯 '), `Reconnect ${name}`,
        h('span', { class: 'rc-state' }, ` · ${tone === 'bad' ? '⚠️ ' : look[0] === '✔' ? '✔ ' : ''}${word}`));
    });
    el.appendChild(h('div', { class: 'rc-row' }, h('span', { class: 'small rc-label' }, 'AI not working? '), ...btns));
    if (st.msg) {
      const m = h('p', { class: `small rc-msg rc-msg-${st.msg.tone}`, role: 'status', 'data-testid': `${testid}-msg` }, st.msg.text);
      if (st.busySite) {
        const [site, name] = SITES.find(x => x[0] === st.busySite) || [st.busySite, st.busySite];
        m.appendChild(h('span', { class: 'rc-acts' }, ' ',
          h('button', { type: 'button', class: 'small primary', 'data-testid': `${testid}-anyway`, onclick: () => press(site, true) }, `🎯 Set ${name} up anyway`), ' ',
          h('button', { type: 'button', class: 'small', 'data-testid': `${testid}-wait`, onclick: () => { st.busySite = null; st.msg = { tone: 'info', text: `OK — press 🎯 Reconnect ${name} again when it has finished.` }; draw(); } }, '⏳ Wait')));
      }
      el.appendChild(m);
    }
  }

  async function press(site, force) {
    const hst = host();
    const name = (SITES.find(x => x[0] === site) || [site, site])[1];
    if (!hst) return;
    st.pending = site; st.busySite = null; st.msg = { tone: 'info', text: `Opening ${name} in AutoInjector…` }; draw();
    let r;
    try { r = await hst.reconnect(site, { force }); } catch { r = null; }
    st.pending = null;
    if (!r || typeof r !== 'object') {
      st.msg = { tone: 'bad', text: `AutoInjector didn’t answer. Open its 🤖 AutoInjector tab and press 🎯 on ${name}’s pane, then 🔢 Do it for me with a number.` };
    } else if (r.ok) {
      st.msg = { tone: 'ok', text: `${r.message || `AutoInjector is showing ${name} now.`} Come back to the 📖 Akọwe tab when it is done.` };
      try { if (ctx.toast) ctx.toast(`🎯 ${name}: see AutoInjector`); } catch { /* ignore */ }
    } else if (r.error === 'BUSY') {
      st.busySite = site;
      st.msg = { tone: 'warn', text: r.message || `${name} is working on a request from Akọwe right now.` };
    } else {
      st.msg = { tone: 'warn', text: r.message || `AutoInjector couldn’t set ${name} up from here. Press 🎯 on ${name}’s pane in AutoInjector.` };
    }
    say(st.msg.text);
    draw();
    refresh();
  }

  async function refresh() {
    live.add(bar); ensureTimer();   // (again) on the page: keep it fresh
    const hst = host();
    if (hst) {
      try { const r = await hst.sites(); if (r && r.ok && r.sites) st.sites = r.sites; } catch { /* keep the last answer */ }
    } else if (!st.hint && ctx.api) {
      try {   // Akọwe on its own: say where the buttons are only when it uses an AI through AutoInjector
        const r = await ctx.api('GET', '/slots/states');
        st.hint = ((r && r.slots) || []).some(s => s.adapter_id === 'autoinjector');
      } catch { st.hint = false; }
    }
    draw();
  }

  const bar = { el, refresh };
  draw();
  refresh();
  return bar;
}
