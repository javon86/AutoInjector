// phone-yt.js — 📱📺 the phone app's YouTube screen (feature 19; the PC side is yt-phone.js). Loaded by
// phone-app.html before phone-app.js, which creates it with its own helpers. It shows:
//   • the dashboard: agent insight's numbers when the PC has them (yt:dashboard), else episodes due this week,
//     waiting for you, failed, and today's YouTube quota;
//   • the review queue: tap one → its video (streamed from the PC), title, description, the checks and the facts the
//     second AI flagged → ✔ Approve · 🔁 Remake a part · 🕒 Reschedule · ✖ Drop;
//   • 🔔 "Tell me when an episode is ready": a real push notification (only on the 🔒 secure link — phones allow
//     push on https pages only; on an iPhone after Add to Home Screen).
// Every text from the PC (titles, descriptions, an AI's notes) is set with textContent, never as HTML.
(function (root) {
  'use strict';
  const PART_LABEL = { script: '📝 Script (and all after it)', voice: '🎙 Voice', visuals: '🖼 All pictures', video: '🎞 Video', thumbnail: '🖼 Thumbnail', metadata: '🏷 Title, description, tags' };
  const STATE_LABEL = { idea: 'Idea', script: 'Script', voice: 'Voice', visuals: 'Pictures', assembled: 'Video', thumbnail: 'Thumbnail', metadata: 'Title & tags', review: 'Waiting for you', approved: 'Approved', uploading: 'Uploading', scheduled: 'Scheduled', published: 'Published', failed: 'Failed', dropped: 'Dropped' };

  function when(iso) {
    if (!iso) return 'no time set';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    try { return d.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); } catch (_) { return d.toISOString(); }
  }
  function localInput(iso) {
    const d = iso ? new Date(iso) : new Date(Date.now() + 86400000);
    if (isNaN(d)) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function human(k) { const s = String(k).replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim(); return s.charAt(0).toUpperCase() + s.slice(1); }
  function keyBytes(b64u) {
    const s = String(b64u).replace(/-/g, '+').replace(/_/g, '/');
    const raw = root.atob(s + '='.repeat((4 - (s.length % 4)) % 4));
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function create(ctx) {
    const { doc, api, el, fill, toast, confirmBox } = ctx;
    const $ = (id) => doc.getElementById(id);
    const S = { view: null, open: null, detail: null, loading: false };

    // ---------------------------------------------------------- the dashboard
    function tile(label, value, note, tone) {
      return el(doc, 'div', { class: `yt-tile${tone ? ` ${tone}` : ''}` }, [el(doc, 'b', { text: String(value) }), el(doc, 'span', { text: label }), note ? el(doc, 'small', { text: note }) : null]);
    }
    function rowItem(r, extra) {
      return el(doc, 'button', { class: 'item', type: 'button', 'data-id': r.id || '', onclick: r.id && r.state === 'review' ? () => openEpisode(r.id) : null }, [
        el(doc, 'div', { class: 'grow' }, [el(doc, 'div', { class: 't', text: r.title || '(a fresh topic)' }), el(doc, 'div', { class: 's', text: [r.channel, STATE_LABEL[r.state] || r.state, r.publish_at ? when(r.publish_at) : ''].concat(extra || []).filter(Boolean).join(' · ') })]),
      ]);
    }
    function basic(d) {
      const kids = [el(doc, 'div', { class: 'card-head', text: '📊 Your channel' })];
      kids.push(el(doc, 'div', { class: 'yt-tiles' }, [
        tile('due this week', d.due ? d.due.count : 0),
        tile('waiting for you', d.review || 0, null, d.review ? 'warn' : ''),
        tile('failed', d.failed ? d.failed.count : 0, null, d.failed && d.failed.count ? 'bad' : ''),
        d.quota ? tile('quota left today', d.quota.left, `of ${d.quota.limit}${d.quota.resets ? ` · resets ${d.quota.resets}` : ''}`) : tile('quota', '—', d.connected ? '' : 'YouTube not connected'),
      ]));
      if (d.due && d.due.next && d.due.next.length) kids.push(el(doc, 'div', { class: 'card-head sub', text: 'Coming up' }), el(doc, 'div', { class: 'list' }, d.due.next.map((r) => rowItem(r))));
      if (d.failed && d.failed.list && d.failed.list.length) kids.push(el(doc, 'div', { class: 'card-head sub', text: 'Failed' }), el(doc, 'div', { class: 'list' }, d.failed.list.map((r) => rowItem(r, r.error ? [r.error] : []))));
      if (!d.connected) kids.push(el(doc, 'p', { class: 'dim', text: 'YouTube isn\'t connected on the PC — approved videos are saved there for a manual upload.' }));
      return el(doc, 'div', { class: 'card', 'data-testid': 'yt-dashboard', 'data-source': 'basic' }, kids);
    }
    /** agent insight's dashboard: any JSON — numbers become tiles, lists become short lists, words become lines. */
    function insight(data) {
      const kids = [el(doc, 'div', { class: 'card-head', text: '📊 Your channel' })];
      const tiles = [];
      const lists = [];
      const lines = [];
      const skip = new Set(['ok', 'source', 'error', 'message']);
      if (Array.isArray(data.cards)) for (const c of data.cards.slice(0, 12)) if (c && c.label != null) tiles.push(tile(String(c.label), c.value == null ? '—' : c.value, c.note ? String(c.note) : null, c.tone ? String(c.tone).replace(/[^a-z]/g, '') : ''));
      for (const [k, v] of Object.entries(data)) {
        if (skip.has(k) || k === 'cards') continue;
        if (typeof v === 'number' && isFinite(v)) tiles.push(tile(human(k), Math.round(v * 100) / 100));
        else if (typeof v === 'string' && v.length <= 300) lines.push(el(doc, 'p', { class: 'dim', text: `${human(k)}: ${v}` }));
        else if (Array.isArray(v) && v.length) {
          const items = v.slice(0, 6).map((x) => {
            if (!x || typeof x !== 'object') return el(doc, 'div', { class: 'item' }, [el(doc, 'div', { class: 'grow' }, [el(doc, 'div', { class: 't', text: String(x).slice(0, 200) })])]);
            const name = x.title || x.name || x.topic || x.label || x.text || x.lesson || x.id || '';
            const nums = Object.entries(x).filter(([, n]) => typeof n === 'number' && isFinite(n)).slice(0, 3).map(([nk, n]) => `${human(nk)} ${Math.round(n * 100) / 100}`);
            return el(doc, 'div', { class: 'item' }, [el(doc, 'div', { class: 'grow' }, [el(doc, 'div', { class: 't', text: String(name).slice(0, 200) }), nums.length ? el(doc, 'div', { class: 's', text: nums.join(' · ') }) : null])]);
          });
          lists.push(el(doc, 'div', { class: 'card-head sub', text: human(k) }), el(doc, 'div', { class: 'list' }, items));
        } else if (v && typeof v === 'object') {
          for (const [k2, v2] of Object.entries(v)) if (typeof v2 === 'number' && isFinite(v2) && tiles.length < 16) tiles.push(tile(`${human(k)} · ${human(k2).toLowerCase()}`, Math.round(v2 * 100) / 100));
        }
      }
      if (tiles.length) kids.push(el(doc, 'div', { class: 'yt-tiles' }, tiles.slice(0, 16)));
      kids.push(...lines.slice(0, 6), ...lists.slice(0, 12));
      if (kids.length === 1) kids.push(el(doc, 'p', { class: 'dim', text: 'No numbers yet.' }));
      return el(doc, 'div', { class: 'card', 'data-testid': 'yt-dashboard', 'data-source': 'insight' }, kids);
    }

    // ---------------------------------------------------------- 🔔 push
    function pushCard(info) {
      const box = el(doc, 'div', { class: 'card row-card', 'data-testid': 'yt-push' });
      const nav = root.navigator || {};
      const can = !!(root.isSecureContext && nav.serviceWorker && root.PushManager && root.Notification);
      if (!info) { box.hidden = true; return box; }
      if (!can) {
        fill(box, [el(doc, 'span', { class: 'big', text: '🔔' }), el(doc, 'div', { class: 'grow' }, [el(doc, 'b', { text: 'Notifications when an episode is ready' }), el(doc, 'div', { class: 'dim', text: 'Phones allow them only on the 🔒 secure link (📱 Phone window on the PC → secure link). On an iPhone, also Share → Add to Home Screen, then open it from there. Here you get the 🔔 alerts while the app is open.' })])]);
        return box;
      }
      const words = el(doc, 'div', { class: 'dim', text: 'Checking…' });
      const btn = el(doc, 'button', { class: 'btn', type: 'button', text: '…', disabled: true });
      fill(box, [el(doc, 'span', { class: 'big', text: '🔔' }), el(doc, 'div', { class: 'grow' }, [el(doc, 'b', { text: 'Tell me when an episode is ready' }), words]), btn]);
      (async () => {
        let reg = null, sub = null;
        try { reg = await nav.serviceWorker.register('/sw.js'); sub = await reg.pushManager.getSubscription(); } catch (_) { words.textContent = 'This browser can\'t do notifications here.'; return; }
        const paint = () => { btn.disabled = false; btn.textContent = sub ? 'Turn off' : 'Turn on'; words.textContent = sub ? '✓ On for this phone — even when the app is closed.' : 'Off for this phone.'; };
        paint();
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            if (sub) {
              const ep = sub.endpoint;
              await sub.unsubscribe();
              sub = null;
              await api('POST', '/api/push/unsubscribe', { endpoint: ep });
              toast('Notifications are off for this phone.');
            } else {
              const perm = await root.Notification.requestPermission();
              if (perm !== 'granted') { toast('Notifications are blocked — allow them for this page in the phone\'s settings.'); paint(); return; }
              sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(info.key) });
              const r = await api('POST', '/api/push/subscribe', { subscription: sub.toJSON() });
              toast((r && r.words) || (r && r.ok ? 'On.' : 'That did not work.'));
              if (!r || !r.ok) { try { await sub.unsubscribe(); } catch (_) { /* fine */ } sub = null; }
            }
          } catch (_) { toast('This phone could not turn notifications on.'); }
          paint();
        };
      })();
      return box;
    }

    // ---------------------------------------------------------- the queue
    function queueCard(q) {
      if (!q.length) return el(doc, 'div', { class: 'card' }, [el(doc, 'div', { class: 'card-head', text: '👀 Review' }), el(doc, 'p', { class: 'dim', text: 'Nothing waits for you. Finished episodes show up here before anything goes to YouTube.' })]);
      return el(doc, 'div', { class: 'card', 'data-testid': 'yt-queue' }, [
        el(doc, 'div', { class: 'card-head', text: `👀 Waiting for you (${q.length})` }),
        el(doc, 'div', { class: 'list' }, q.map((e) => el(doc, 'button', { class: 'item yt-ep', type: 'button', 'data-id': e.id, onclick: () => openEpisode(e.id) }, [
          e.thumb ? el(doc, 'img', { class: 'yt-thumb', src: e.thumb, alt: '' }) : el(doc, 'span', { class: 'big', text: '🎞' }),
          el(doc, 'div', { class: 'grow' }, [el(doc, 'div', { class: 't', text: e.title || '(untitled)' }), el(doc, 'div', { class: 's', text: [e.channel, when(e.publish_at)].filter(Boolean).join(' · ') })]),
          el(doc, 'span', { class: 'go', text: '›' }),
        ]))),
      ]);
    }

    async function load() {
      if (S.loading) return;
      S.loading = true;
      const r = await api('GET', '/api/yt');
      S.loading = false;
      if (!r || r.ok === false) { fill($('yt-dash'), el(doc, 'div', { class: 'card' }, [el(doc, 'p', { class: 'dim', text: (r && r.words) || 'YouTube can\'t be read now.' })])); return; }
      S.view = r;
      if (!r.available) { fill($('yt-dash'), el(doc, 'div', { class: 'card' }, [el(doc, 'div', { class: 'card-head', text: '📺 YouTube' }), el(doc, 'p', { class: 'dim', text: r.words || 'YouTube isn\'t set up on this PC.' })])); fill($('yt-queue'), null); return; }
      const d = r.dashboard || {};
      fill($('yt-dash'), d.source === 'insight' && d.data ? insight(d.data) : basic(d));
      if (r.autopilot && (r.autopilot.any_on || (r.autopilot.log || []).length)) { const dash = $('yt-dash'); dash.insertBefore(autopilotCard(r.autopilot), dash.firstChild); }
      if (!S.pushPainted) { fill($('yt-push'), pushCard(r.push)); S.pushPainted = true; }
      if (!S.open) fill($('yt-queue'), queueCard(r.queue || []));
      const b = $('yt-badge');
      if (b) { const n = (r.queue || []).length; b.hidden = !n; b.textContent = n > 9 ? '9+' : String(n); }
    }

    // ---------------------------------------------------------- 🤖 Autopilot: ⏹ Stop and what Alfred did (↩ undo)
    const OUT = { done: '✅', failed: '⚠️', blocked: '⛔', 'no-agreement': '🗳✖', paused: '⏸', cap: '🧢', undone: '↩', switched: '🔀', stopped: '⏹' };
    function autopilotCard(a) {
      const kids = [el(doc, 'div', { class: 'card-head', text: a.any_on ? `🤖 Autopilot on: ${a.channels.map((c) => `${c.name} (${c.mode})`).join(', ')}` : '🤖 Autopilot is off' })];
      if (a.any_on) kids.push(el(doc, 'button', { class: 'btn danger', type: 'button', 'data-testid': 'yt-ap-stop', text: '⏹ Stop Autopilot', onclick: async () => { if (!(await confirmBox('Stop Autopilot on every channel? Alfred asks first again.'))) return; const r = await api('POST', '/api/yt/action', { action: 'autopilot_stop' }); toast((r && r.words) || 'Done.'); load(); } }));
      kids.push(el(doc, 'div', { class: 'list', 'data-testid': 'yt-ap-log' }, (a.log || []).map((e) => el(doc, 'div', { class: 'item' }, [
        el(doc, 'div', { class: 'grow' }, [
          el(doc, 'div', { class: 't', text: `${OUT[e.outcome] || '•'} ${e.title}` }),
          el(doc, 'div', { class: 's', text: [e.channel, when(e.at), e.by ? `by ${e.by}` : ''].filter(Boolean).join(' · ') }),
          e.message ? el(doc, 'div', { class: 's', text: e.message }) : null,
          ...(e.changes || []).map((x) => el(doc, 'div', { class: 's', text: `${x.path}: ${x.before} → ${x.after}` })),
          ...(e.votes || []).map((v) => el(doc, 'div', { class: 's', text: `🗳 ${v}` })),
        ].filter(Boolean)),
        e.undo ? el(doc, 'button', { class: 'btn', type: 'button', text: e.undo === 'private' ? '🔒 Set private' : '↩ Undo', onclick: async () => { if (!(await confirmBox(e.undo === 'private' ? 'Set this video private on YouTube? (It is not deleted.)' : 'Undo this change?'))) return; const r = await api('POST', '/api/yt/action', { action: 'autopilot_undo', channel_id: e.channel_id, entry_id: e.id, private: e.undo === 'private', confirm: true }); toast((r && r.words) || 'Done.'); load(); } }) : null,
      ].filter(Boolean)))));
      return el(doc, 'div', { class: 'card', 'data-testid': 'yt-autopilot' }, kids);
    }

    // ---------------------------------------------------------- one episode
    async function openEpisode(id) {
      const r = await api('GET', `/api/yt/episode/${encodeURIComponent(id)}`);
      if (!r || r.ok === false) { toast((r && r.words) || 'That episode can\'t be opened now.'); return; }
      S.open = id;
      S.detail = r.episode;
      paintDetail(r.episode, r.parts || Object.keys(PART_LABEL));
      try { root.scrollTo(0, 0); } catch (_) { /* fine */ }
    }
    function close() { S.open = null; S.detail = null; if (S.view) fill($('yt-queue'), queueCard(S.view.queue || [])); load(); }
    async function act(body, sure) {
      if (sure && !(await confirmBox(sure))) return;
      const r = await api('POST', '/api/yt/action', Object.assign({ id: S.open }, body));
      toast((r && r.words) || (r && r.ok ? 'Done.' : 'That did not work.'));
      if (r && r.ok) close();
    }
    function paintDetail(e, parts) {
      const kids = [el(doc, 'div', { class: 'reader-bar' }, [el(doc, 'button', { type: 'button', class: 'ghost', id: 'yt-back', text: '‹ Queue', onclick: close })])];
      kids.push(e.video ? el(doc, 'video', { class: 'yt-player', id: 'yt-video', src: e.video, poster: e.thumb || null, controls: true, playsinline: true, preload: 'metadata' }) : el(doc, 'p', { class: 'dim', text: 'The video file is missing on the PC.' }));
      kids.push(el(doc, 'div', { class: 'book-title', text: e.title || '(untitled)' }), el(doc, 'div', { class: 'dim', text: [e.channel, `publishes ${when(e.publish_at)}`, e.seconds ? `${Math.round(e.seconds)} s` : ''].filter(Boolean).join(' · ') }));
      if (e.problems.length || e.warnings.length) kids.push(el(doc, 'ul', { class: 'yt-checks' }, e.problems.map((p) => el(doc, 'li', { class: 'bad', text: `✖ ${p}` })).concat(e.warnings.map((p) => el(doc, 'li', { text: `⚠ ${p}` })))));
      else kids.push(el(doc, 'p', { class: 'dim', text: '✔ Every check passes.' }));
      if (e.facts.length) kids.push(el(doc, 'div', { class: 'card-head sub', text: '❓ Facts the second AI asks you to check' }), el(doc, 'ul', { class: 'yt-checks' }, e.facts.map((f) => el(doc, 'li', { text: f }))));
      if (e.description) kids.push(el(doc, 'details', {}, [el(doc, 'summary', { text: 'Description & tags' }), el(doc, 'p', { class: 'yt-desc', text: e.description }), e.tags.length ? el(doc, 'p', { class: 'dim', text: e.tags.join(', ') }) : null]));
      if (e.busy) kids.push(el(doc, 'p', { class: 'dim', text: '⏳ The PC is working on this one right now.' }));
      if (e.canAct) {
        kids.push(el(doc, 'div', { class: 'btn-row' }, [
          el(doc, 'button', { class: 'btn primary', type: 'button', id: 'yt-approve', text: '✔ Approve', onclick: () => act({ action: 'approve', confirm: true }, `Approve “${e.title}”?\n\nIt is uploaded to YouTube and published ${e.publish_at ? `at ${when(e.publish_at)}` : 'now'}.`) }),
          el(doc, 'button', { class: 'btn', type: 'button', id: 'yt-drop', text: '✖ Drop', onclick: () => act({ action: 'drop', confirm: true }, 'Drop this episode? It is not uploaded; its files stay on the PC.') }),
        ]));
        const part = el(doc, 'select', { id: 'yt-part', 'aria-label': 'Part to remake' }, parts.map((p) => el(doc, 'option', { value: p, text: PART_LABEL[p] || p })));
        const note = el(doc, 'input', { type: 'text', id: 'yt-note', maxlength: '500', placeholder: 'What should change? (optional)' });
        kids.push(el(doc, 'div', { class: 'card-head sub', text: '🔁 Remake a part' }), el(doc, 'div', { class: 'yt-form' }, [part, note, el(doc, 'button', { class: 'btn', type: 'button', id: 'yt-remake', text: '🔁 Remake', onclick: () => act({ action: 'remake', part: part.value, note: note.value.trim() || undefined }) })]));
      }
      if (e.canAct || e.state === 'approved') {
        const t = el(doc, 'input', { type: 'datetime-local', id: 'yt-when', value: localInput(e.publish_at) });
        kids.push(el(doc, 'div', { class: 'card-head sub', text: '🕒 Publish at another time' }), el(doc, 'div', { class: 'yt-form' }, [t, el(doc, 'button', { class: 'btn', type: 'button', id: 'yt-reschedule', text: '🕒 Reschedule', onclick: () => { const d = new Date(t.value); if (isNaN(d)) { toast('Pick a date and time.'); return; } act({ action: 'reschedule', publish_at: d.toISOString() }); } })]));
      }
      fill($('yt-queue'), el(doc, 'div', { class: 'card', id: 'yt-detail', 'data-id': e.id }, kids));
    }

    return { load, openEpisode, close, state: S };
  }

  const out = { create, when, keyBytes };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (root) root.PhoneYt = out;
})(typeof window !== 'undefined' ? window : null);
