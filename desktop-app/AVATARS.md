# 🧑‍🎨 Avatars

Character profiles with a locked look. You describe someone; ChatGPT, Claude and Gemini each pitch a full profile and
then vote (or merge); you keep what you like. Then you change the outfit, pose, place — everything — and it stays the
same person. An avatar can go into a 📖 Akọwe book, host a 📺 YouTube channel, and be brought to life in 🎬 Video.

| Part | File | Branch |
|---|---|---|
| The library (JSON files) | `av-store.js` | core |
| 🧠 Planning with the 3 AIs | `av-plan.js` | core |
| Every `av:*` channel, jobs, `av:event` | `av-main.js` (installed from `main.js`, after 📺 YouTube) | core |
| The 🧑‍🎨 tab | `av-studio.js` + `controls.html` (`#tab-app-avatars`, `#avatars-tab`) | core |
| References, identity-keeping renders, same-person check, lock sync | `av-look.js` | look |
| Books in / out, YouTube host, animate, Alfred `av.*`, 📱 phone | `av-use.js`, `alfred-*`, `phone-av.js`, `av-phone.js` | use |

Without `av-look.js` / `av-use.js` in a build, their channels answer `{ ok:false, error:'NOT_SET_UP', message }`
(plain words) and everything else works.

## Where it is saved

`"stuff and thing"/avatars/` (or `AUTOINJECTOR_AV_DIR`):

```
avatars/<id>/avatar.json      the avatar (below); written to a temp file and renamed, the old one kept as .bak
avatars/<id>/refs/            reference pictures (candidates, your own photo with consent)
avatars/<id>/renders/         pictures av-look makes
avatars/.removed/<id>-<time>/ a removed avatar (never deleted outright)
```

Ids look like `av-1a2b3c4d5e` (no name in them: ids go into the logs).

## The avatar

```js
{ id, name, created_at, updated_at,
  profile: {
    identity:   { name, age, pronouns, role, origin },
    appearance: { physique, face, eyes, hair, skin, markings, anatomy, clothing, accessories, posture, gait, presence },
    traits: [], background, goals,
    sheet: { wants, needs, fear, secret, false_belief, stress, never_say, private_memory, change_limits, own_wish,
             must_show: [], relationships: [{ with, tension, history }] },
    voice: { rhythm, register, under_pressure, talks_around, deflects, vocabulary: [], phrases: [], never_words: [], habits: [], samples: [] },
    identity_text,     // 🔒 the face and body facts that NEVER change
    changeable_text }, // ✨ what may change between pictures
  sources: { 'appearance.face': 'user' | 'chatgpt' | 'claude' | 'gemini' | 'local', … },   // who wrote each field
  plan: { pitches: [{ who, label, profile, error? }], votes: [{ who, ranking: [who…], reason }], method, winner, check, mode, at },
  look: { lock_id, refs: [{ path, view: front|three-quarter|side|body|other, main, consent?, own? }], seed, method, checkpoint },
  wardrobe: [{ id, name, text }], poses: [{ id, name, text, pose_image? }], places: [{ id, name, text }],
  renders: [{ id, path, at, outfit, pose, place, expression, camera, lighting, style, aspect, method, seed,
              same: { score: 0..1 | null, by, ok: true|false|null }, rerolled?, video? }],
  used_in: [{ kind: 'book'|'youtube'|'images'|'video', ref, label, at }] }
```

The field vocabulary is Akọwe's: `akowe/forge.py` `APPEARANCE_KEYS` (+ gait, presence as in the Forge dossier) and
`akowe/characters.py` `SHEET_FIELDS` / the voice card — so an avatar goes into a book without loss. `av:list` returns
`fields` (path, group, plain label, help, kind, 🔒/✨) and `groups`; the tab builds its editor from them.

**Your words win.** A field whose source is `user` and is not empty is never changed by an AI (`mergeProfile`). A field
you edit in the tab becomes yours. "take this" on a pitch is your choice: the field gets that AI's words and is credited
to it.

## 🧠 Planning (`av-plan.js`)

`planAvatar(input, { askOne, available, log, mode: 'vote'|'merge', ais?, signal?, onProgress? }) → { ok, profile, pitches, votes, sources, method, winner, check }`

1. **pitch** — each available pane AI writes a full profile, blind, as JSON in the avatar's shape.
2. **vote** — each AI ranks the *other* pitches (never its own); Borda points (then first places, then order) pick
   the winner; the winner's empty fields are filled from the next best pitches, each credited to who wrote it.
   **merge** — one AI (Claude first) merges the best of each; a field equal to a pitch word for word is credited to
   that pitch, the rest to the merger; a failed merge falls back to the vote.
3. **fewer than 2 pane AIs** (or only one usable pitch) — one writes, another checks (Alfred's local AI counts);
   the checker's fixes are applied and credited. Only one AI → it writes and `check.note` says nobody checked it.
4. Your fields (`input.profile`, and every `user` field of the avatar as it is) are put back on top.

Uses `yt-pipeline.parseJson` and the same pane path as 📺 YouTube (`askPane` with a fresh chat; `AUTOINJECTOR_AV_AI_MS`
is the per-answer timeout, default 300 s).

## Channels (`av-main.js`)

All answer `{ ok, … }`; failures carry `error` (a code) and `message` (plain words). Long jobs return
`{ ok, started, job, id }` at once, or the end result with `wait: true`.

| Channel | Payload | Answer |
|---|---|---|
| `av:list` | — | `{ avatars: [summary], fields, groups, who, views, folder }` |
| `av:get` | `{ id }` | `{ avatar }` (decorated: `url` on refs and renders, `source_labels`, `folder`, `busy`) |
| `av:save` | `{ id?, name?, profile?, take?: {path, from}, look?, wardrobe?/poses?/places? }` | no id → creates (`created: true`); `changed: [paths]` |
| `av:remove` | `{ id }` | moved to `.removed` (`kept_in`) |
| `av:plan` | `{ id?, text, mode: vote\|merge, ais?: [chatgpt, claude, gemini, local], profile?, name?, wait? }` | job; no id → a new avatar first; end: `{ avatar, method, winner, check, kept, message }` |
| `av:plan-status` | `{ job }` or `{ id? }` | `{ state: running\|done\|failed, step, result }` / `{ jobs }` |
| `av:refs-make` | `{ id, count?, views?, wait? }` | job → `av-look.makeReferences`; adds candidates (not main) |
| `av:ref-set` | `{ id, path, view?, main?, remove? }` · own picture: `{ id, pick: true \| file, consent: true, view, main? }` | `{ avatar }`; no consent → `NEED_CONSENT`; then the lock is synced (`look.lock_id`) |
| `av:render` | `{ id, outfit, pose, place, expression, camera, lighting, style, aspect, pose_image?, wait? }` (outfit / pose / place may be a preset id) | job → `av-look.render` (+ `samePerson`; a failed check is made again once) → `{ render, avatar, same, tries }` |
| `av:same-check` | `{ id, render_id }` | `{ same }` (saved on the render) |
| `av:preset-save` | `{ id, kind: wardrobe\|poses\|places, preset: {id?, name, text, pose_image?} }` | `{ preset, avatar }` |
| `av:preset-remove` | `{ id, kind, preset_id }` | `{ avatar }` |
| `av:capabilities` | `{ id? }` | `av-look.capabilities` → `{ method, label, available, missing: [{what, why, install}] }` |
| `av:use-book` | `{ id, pid?, branch?, rid? }` | no pid → `NEED_BOOK` + `books: [{pid, title}]`; else `av-use.toBook`, recorded in `used_in` |
| `av:from-book` | `{ pid, branch?, rid }` | `av-use.fromBook` → a new avatar (the book's words count as yours) |
| `av:use-youtube` | `{ id, channel_id? }` | no channel → `NEED_CHANNEL` + `channels: [{id, name}]`; else `av-use.toYouTubeHost` |
| `av:animate` | `{ id, render_id, seconds?, prompt?, wait? }` | job → `av-use.animate`; the video goes on the render (`video`) |
| `av:status` | — | `{ count, renders, look, use, ai: {panes, local}, running }` |

### Live events

`broadcast('av:event', …)` (preload: `window.api.av.onEvent`):

- `{ type: 'plan'|'refs'|'render'|'animate', job, id, state: 'running', step }` — steps: `pitching`, `voting`,
  `merging`, `writing`, `checking`, `making`, `rendering`, `re-rolling`, `animating`, `done`
- `{ type, job, id, state: 'done'|'failed', ok, error?, message? }`
- `{ type: 'avatar', id }` / `{ type: 'removed', id }` — the store changed

### What the parts get

`av-look.js` functions get `deps = { sd (sd-studio: status, requestFrom), video, comfyBase (fn), fetch, library
(sd-library), judge (the image judge service), log, root (the avatars folder), store }`, read fresh on every call.
`capabilities(deps, { avatar })`. `render(avatar, opts, deps)` is called with `check: true`; when its answer has `same`
(it checked and re-rolled itself) core keeps that, otherwise core calls `samePerson` and makes the picture again once.
A thrown `Error` with a `.code` (`NO_CONSENT`, `SD_NOT_CONNECTED`, `BAD_ASPECT` …) comes back as
`{ ok:false, error: code, message }`. A same-person `score: null` means "couldn't check" and is shown that way, never as 0.
`syncLock(avatar, deps)` (or `lockFor` + `library.saveLock`) runs after the references change; its id goes into `look.lock_id`.
av-look never writes `avatar.json` — core records refs and renders.

`av-use.js` functions get the same plus `akoweApi`, `akoweConn()` → `{ base, token }` (for raw uploads such as PNG art; `akoweApi` sends JSON only), `yt: { handlers, call(channel, payload) }` (📺's own handlers) and `look`. `fromBook` may return `look.refs` (the book's art, downloaded): they become the new avatar's face references.

## The tab

🤖 · 📖 · 🎨 · 🎬 · 📺 · **🧑‍🎨 Avatars** (arrow keys move between them). Left: describe → 🧠 Plan with the 3 AIs (vote or
merge, which AIs help) or start empty, 📥 bring in a book's character, the library. Views: 📝 Profile (grouped fields,
who wrote each), 🧠 The AIs' pitches (side by side, "take this"), 🖼 Look & gallery (method in use and what to
install, reference picker, your own picture behind a consent tick, gallery with the same-person score, 🔎 check,
🎬 animate), 🎬 New picture (outfit, pose, place, expression, camera, lighting, style, shape), 👗 Outfits, poses,
places, 🔗 Used in. All user / AI text is shown with `textContent`.

## 🎩 Alfred

The `av:*` channels are in `alfred-app-actions.js` EXCLUDED for now ("av: actions come with the use branch"); the use
branch adds the `av.*` tools and the `avatars` tab to `ui.show_tab`.

## Tests

`test/av-store.test.js`, `test/av-plan.test.js` (scripted AIs), `test/av-main.test.js` (every channel, with and
without the parts, plus the real `main.js` under mock Electron), `test/av-tab.test.js` (jsdom), and
`xvfb-run -a node test/e2e/avatars.e2e.js` (the real app, Alfred's local AI = a fake server).
