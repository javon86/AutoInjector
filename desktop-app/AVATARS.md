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

## Look — keeping the same person

`av-look.js` is the identity engine: the same face, the same person, in any outfit, pose or place. It has no
Electron in it; everything comes in through `deps`:

```
deps = { sd, comfyBase, library, judge, faceSimilarity, root | dirOf, log, a1111Base, timeoutMs }
  sd          sd-studio.js (requestFrom, status) — the 🎨 Images engine (Forge / A1111 / reForge / SD.Next)
  comfyBase   the ComfyUI address (string or function) — av-look builds and runs its own graphs there
  library     sd-library.js — the 🎨 character locks
  judge       { compare(ref, img) } (two pictures) or { judge(img, opts) } / a function (the 🧑‍⚖️ judge service)
  root        the app's avatars folder (files go to <root>/<id>/refs and <root>/<id>/renders), or dirOf(avatar)
```

| Call | Returns |
|---|---|
| `capabilities(deps, {avatar})` | `{method, label, backend, available:[…], missing:[{method, what, why, install, oneClick?, extra?}], extras:{pose, pose_from_photo, face_fix, face_check}, notes}` |
| `makeReferences(avatar, {count, views, upload:{path, consent}}, deps)` | `[paths]` in `refs/` (candidates; the user marks one main) |
| `render(avatar, {outfit, pose, place, expression, camera, lighting, style, aspect, pose_image, seed, check, reroll, face_fix}, deps)` | `{ok, path, method, label, seed, same, rerolled, notes}` in `renders/` (+ a `.json` sidecar) |
| `samePerson(avatar, imagePath, deps)` | `{score 0..1 \| null, ok true\|false\|null, by:'face'\|'judge'\|'none', banded?}` |
| `lockFor(avatar, deps)` / `syncLock(avatar, deps)` | the 🎨 lock object / the saved lock (store its id in `look.lock_id`) |

Failures throw an `Error` with `.code` and a plain-words `.message` (e.g. `NO_CONSENT`, `SD_NOT_CONNECTED`, `NO_LOOK`,
`BAD_IMAGE`, `BAD_ASPECT`, ComfyUI codes). `outfit` / `pose` / `place` take a preset id or name from the avatar's
wardrobe / poses / places, or free text. `aspect`: 1:1, 2:3 (default), 3:2, 3:4, 4:3, 9:16, 16:9.
`camera`: close-up, portrait, half, full, or free text.

### The methods, strongest first

The strongest one that is really installed is used. ComfyUI's live `/object_info` decides — a node it does not
list is never used, every graph is validated before it is queued (`yt-comfy.js` `newGraph` / `validateGraph`, now
exported for reuse).

| Method | Where | Nodes / units used |
|---|---|---|
| InstantID | ComfyUI, SDXL only | InstantIDModelLoader, InstantIDFaceAnalysis, ControlNetLoader (InstantID), ApplyInstantID |
| PuLID | ComfyUI, SDXL only | PulidModelLoader, PulidEvaClipLoader, PulidInsightFaceLoader, ApplyPulid |
| IP-Adapter FaceID | ComfyUI | IPAdapterUnifiedLoaderFaceID (FACEID PLUS V2 …), IPAdapterFaceID |
| IP-Adapter Plus Face | ComfyUI | IPAdapterUnifiedLoader (PLUS FACE), IPAdapterAdvanced |
| ControlNet face reference | Forge / A1111 | an InstantID (SDXL) / FaceID Plus / FaceID / CLIP IP-Adapter unit — names from the WebUI's own `/controlnet` lists |
| img2img | any | the reference picture as the start (denoise 0.6) |
| seed | any | the lock's seed and words only |

On top, when installed: an openpose ControlNet from a pose picture (ComfyUI: ControlNetLoader +
ControlNetApplyAdvanced, the picture read by OpenposePreprocessor / DWPreprocessor; A1111: an openpose unit), and a
face pass (ComfyUI Impact Pack FaceDetailer + UltralyticsDetectorProvider; A1111 ADetailer). The prompt is the
lock's trigger words, then the never-changing identity facts (`identity_text`, then the face / eyes / hair / skin /
markings / physique fields), then expression, outfit, pose, place, camera, lighting, style. Clothing and accessories
of the profile are left out (the outfit replaces them).

### What to install (exact names)

- **InstantID** — custom node `ComfyUI_InstantID` (cubiq). `ip-adapter.bin` (InstantX/InstantID) → `models/instantid/`;
  the InstantID ControlNet (`diffusion_pytorch_model.safetensors`, ControlNetModel folder of InstantX/InstantID, renamed
  so its name has "instantid") → `models/controlnet/`; antelopev2 → `models/insightface/models/antelopev2/`; Python
  `insightface` + `onnxruntime(-gpu)`. SDXL checkpoints only.
- **PuLID** — custom node `PuLID_ComfyUI` (cubiq). `ip-adapter_pulid_sdxl_fp16.safetensors` → `models/pulid/`;
  EVA02-CLIP-L-14-336 downloads itself; antelopev2 as above; Python `facexlib insightface onnxruntime ftfy timm`. SDXL only.
- **IP-Adapter FaceID** — custom node `ComfyUI_IPAdapter_plus` (cubiq). `ip-adapter-faceid-plusv2_sd15.bin` (or `_sdxl.bin`)
  → `models/ipadapter/`; `ip-adapter-faceid-plusv2_sd15_lora.safetensors` → `models/loras/`;
  `CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors` → `models/clip_vision/`; Python `insightface`.
- **IP-Adapter Plus Face** — the same custom node. `ip-adapter-plus-face_sd15.safetensors` or
  `ip-adapter-plus-face_sdxl_vit-h.safetensors` → `models/ipadapter/`; CLIP-ViT-H-14 → `models/clip_vision/`.
- **Forge / A1111** — ControlNet is built into Forge / reForge; A1111 needs `sd-webui-controlnet`. IP-Adapter models
  (`ip-adapter-faceid-plusv2_sd15.bin` + LoRA + `insightface`, or `ip-adapter-plus-face_sd15.safetensors`; for SDXL
  InstantID `ip-adapter_instant_id_sdxl.bin` + `control_instant_id_sdxl.safetensors`) → `models/ControlNet`.
- **Pose** — an openpose ControlNet model; ComfyUI also `comfyui_controlnet_aux` to read a pose from a photo.
- **Face pass** — ComfyUI `ComfyUI-Impact-Pack` + `ComfyUI-Impact-Subpack` + `face_yolov8m.pt` → `models/ultralytics/bbox/`;
  A1111 / Forge: ADetailer.
- **Face similarity** — custom node `ComfyUI_FaceAnalysis` (cubiq) with `insightface` (or dlib).

One click: every custom node above goes through the existing add-on installer (`sd-addons.js` `install(inst, {url})`
or a catalog id) — `missing[].oneClick` says which (`{kind:'addon', app, url|id}`). Model files have no one-click
install; the text names each file and its folder.

### References and consent

`makeReferences` makes candidates per view (front, three_quarter, side; `count` 1–4 each) from the identity text
with a neutral outfit and a plain background. Before a main reference exists they are plain pictures; after, new
views are anchored to the main one. An uploaded picture is taken **only** with `upload.consent === true` (the tick
"this is me / I have permission"); otherwise `NO_CONSENT` with plain words. Uploads get a sidecar noting the consent.

### Same person

`samePerson` order: an injected `faceSimilarity` → ComfyUI face analysis (FaceAnalysisModels + FaceEmbedDistance,
cosine distance; those nodes do not hand a number back through the API, so the check runs at thresholds and gives
a **band**: 0.8 / 0.6 pass, 0.4 / 0.2 fail, `banded: true`) → the AI judge (`compare` with both pictures when
provided; else the one-picture judge's "looks like the character" score against the written identity, 1–10 → 0..1,
pass ≥ 0.6) → `{score:null, ok:null, by:'none'}` with the reason (never a made-up score). `render` re-rolls once with
a new seed when `ok === false`, keeps the better picture and deletes the other.

### The lock in 🎨 Images / 🎬 Video / 📺 YouTube

`sd-library` locks may now carry `refs` (paths, main first, ≤ 6) and `identity_method` — only when given, so old
locks are byte-for-byte as before. `applyLock` adds `identity: {ref, refs, method}` when the lock has refs and the
caller gave no `initImage` (`scene.identity === false` turns it off). `sd-studio buildRequest` passes it on,
`image-provider` keeps it (paths only) and, at generate time:
- ComfyUI → `av-look.comfyGenerateWithIdentity`: the usual 🎨 graph, then the identity nodes put in front of every
  sampler that used the base model (InstantID also rewires the conditioning), validated; when not installed, the
  plain picture with a soft warning.
- Forge / A1111 → `av-look.a1111WithIdentity`: the face unit(s) added to `controlnet` (+ the FaceID LoRA when listed);
  when the WebUI can't, unchanged with a soft warning.

Logs (`av-look`): op, method, backend, codes, numbers — never profile text, prompts or paths.

## Use — books, YouTube, images, video, Alfred, phone

`av-use.js` takes an avatar into other places. `av-main.js` calls it; it never writes the avatar store itself.

### The rule for someone else's text

The same rule holds everywhere an avatar goes.

- An **empty** field is filled.
- A field that **already has text** is never overwritten. It comes back as a diff (`{key, label, book|place, avatar}`), and it changes only when the user ticks it: `apply: ['appearance:hair', 'sheet:wants', …]`.
- `preview: true` changes nothing. It returns the plan as `items`, each `{key, action: fill | diff | same | fixed}`.

### 📖 Into a book (Akọwe) — `toBook(avatar, {pid, branch?, rid?, akoweApi, akoweConn?, apply?, preview?, renders?, bookTitle?}, deps)`

- Finds the character by `rid` or by name, or creates it with POST `forge/characters`.
- **Record fields** (age, pronouns, role, …) go into the dossier's record section.
  - A01 canon attributes are not written directly. Canon-backed (readonly) fields are left alone, and Akọwe owns them.
- **Detailed appearance** goes into the dossier's appearance section.
- **Character sheet and voice card** go in one versioned PUT to `review/characters/:rid`. The author's other fields are kept. A 409 means "the book changed — look again".
- **Pictures** are the main face, sheet, front, three-quarter and side. They go as raw PNG or JPEG to `forge/characters/:rid/art/:slot`.
  - WebP is skipped with a plain warning.
  - Uploading needs `akoweConn` (`{base, token}` or a function returning it), or an `akoweApi` object with `raw`. main.js's JSON-only `akoweApi` function sends the words and warns about the pictures.
  - Only localhost bases are ever contacted.
- **Lock sync:** the avatar's character lock is copied under the character's name in the book. This is the name Forge and the book's pictures ask for, so the book's pictures keep the face.
  - Notes: "Kept in step with the 🧑‍🎨 avatar …".
  - A lock the user made under that name is changed only when `lock` is ticked.
- Every GET adds `?peek=1`, because looking is not opening the book.
- Result: `{ok, rid, label, created, done, diffs, items, warnings, used_in:{kind:'book', ref:'pid/branch/rid', label, at, lock}, message}`.

`fromBook({pid, branch?, rid, akoweApi, dir?})`

- Builds a new avatar draft from the book's accepted text (proposals are ignored). The sources are `'user'`, because it is the user's book.
- The character's art is downloaded as face references; the portrait is the main one.

`listBooks` and `listBookCharacters` serve the pickers.

### 📺 YouTube host — `toYouTubeHost(avatar, {channel_id, apply?, preview?, channelName?}, {yt})`

Uses the yt handlers through `yt.call`:

- `yt:profile`, then `yt:profile-save` (host: who, personality, speech, catchphrases, never_says).
- `yt:host` sets the host.
- `yt:profile-image` adds the main face as the channel's main gallery picture.
- The fill/diff rule above applies.
- `used_in` is `{kind:'youtube', ref: channel_id}`.

### 🎬 Video — `animate(avatar, render_id, {seconds?, prompt?}, {video, library})`

- Calls `video.animate` with the render as the image.
- `characterLock` is the avatar's lock and its seed, so the clip keeps the face. When the lock is gone (`NO_LOCK`), it tries once without it.
- `used_in` is `{kind:'video'}`.

### Bookkeeping

- `markUsed(av, use)` and `forgetUsed(av, kind, ref)` keep one entry per place.
- `identityChanged(before, after)` reports a change to the name, identity text, appearance or main face.
- `placesToUpdate(av)` lists each place with the av:* call that updates it ("The identity changed → update these places?").

### IPC payloads (handled in av-main.js)

| Channel | Payload |
|---|---|
| `av:use-book` | `{id, pid, branch?, rid?, apply?, preview?, renders?, book_title?}`. Without `pid`: the list of books. |
| `av:from-book` | `{}` gives the books; `{pid}` gives its characters; `{pid, rid}` gives a new avatar. |
| `av:use-youtube` | `{id, channel_id, apply?, preview?, channel_name?}`. Without a channel: the channels. |
| `av:animate` | `{id, render_id, seconds?, prompt?}` |

`av-use.js` also exports `ipcHandlers(deps)` with the same four handlers, for a host that does not have av-main's own.

### 🎨 Images and 🎬 Video lock pickers — `av-pick.js` (window.AvPick)

An avatar is a character lock. Its `look.lock_id` carries the face references.

- The pickers in Images (the lock and the reference views) and in Video list "🧑‍🎨 Avatars" first, then "🔒 Character locks". The option value is still the lock id.
- Without avatars, the pickers are filled exactly as before.

### 🎩 Alfred

**Actions.** There are 22 `av.*` actions, one or more for each `av:*` channel.

- **Look-ups run directly:** `av.list`, `av.show`, `av.plan_status`, `av.capabilities`, `av.status`, `av.book_preview`, `av.book_characters`, `av.youtube_preview`.
- **Changes ask first:**
  - `av.create`, `av.edit`, `av.remove`
  - `av.plan`, `av.refs_make`, `av.ref_set`, `av.render`, `av.check`
  - `av.preset_save`, `av.preset_remove`
  - `av.to_book`, `av.from_book`, `av.to_youtube`, `av.animate`

**Tabs.** `ui.show_tab` accepts `avatars`: button `tab-app-avatars`, panel `avatars-tab`.

**Tool text.** The tool text teaches the "make me an avatar … put her in my book / on my channel" flow:

1. create
2. plan
3. refs
4. render
5. to_book or to_youtube, previewing first and ticking the diffs the user agrees to

**Coverage.** `test/alfred-coverage.test.js` drives the av channels once they are in the app.

### 📱 Phone — `av-phone.js` (PC) + `phone-av.js` (screen)

| Route | What it does |
|---|---|
| `GET /api/av` | The avatars: name, role, main face, number of pictures. |
| `GET /api/av/avatar/<id>` | Identity, face references, the gallery with each picture's same-person score, and the saved outfits, poses and places. |
| `POST /api/av/render` | `{id, outfit?, pose?, place?, expression?, camera?}`: a saved preset by id or the user's own words, then `av:render` with `from:'phone'`. |
| `GET /api/av/job/<id>` | Progress, read from `av:status {job_id}`. |
| `GET /avmedia/<id>/<ref\|render>/<n>?e=&s=` | A short-lived HMAC link that serves only image files the avatar lists. |

Everything goes through the same av:* handlers as the tab. Logs carry ids, steps and codes, never names or prompts.

## ✨ Alive — agent "alive" (features 18–22)

`av-alive.js` (main; installed by `av-main.js` when it is in the build, with the same job / `safe` / `need` helpers)
and `av-alive-ui.js` (the **✨ Alive** sub-tab it adds next to the studio's views). Everything it saves sits next to
the avatar, never inside `avatar.json`:

```
avatars/<id>/alive.json        { voice, clips[], cards[], picks[], stars{render_id: {at, votes}}, pitch_star, followed{channel: voice} }
avatars/<id>/alive/            voice samples (.wav), talking clips (.mp4 + .wav), cards (.png + .svg), contact sheets
avatars/.alive/stories.json    { sparks[], stories[] }  — story ideas and the short-story collection made in Akọwe
```

(Back up / share should carry `alive.json` and `alive/` along with the avatar folder.)

| # | Feature | Channels | How |
|---|---|---|---|
| 18 | 🗣 A voice | `av:voices {id?}` → `{piper, kokoro, recommended, choice, hosts}` · `av:voice-set {id, engine: piper\|kokoro, voice, kokoro_voice, youtube_apply?, preview?}` · `av:voice-sample {id, line?, ai?, voice?…}` → `{line, by, audio (base64 WAV), url}` | The downloaded piper voices (`voiceNames` from main) or ✨ Kokoro; read through `yt-media.makeVoice` (the same voice path as 📺 narration). The sample line is the user's, else the voice card's first sample, else (✍ `ai`) an AI writes one from the voice card. **Follows the avatar:** the talking clip speaks with it; a 📺 channel it hosts (`used_in` youtube) gets it as `channel.voice` when that channel has no voice (also automatically when the avatar becomes a host later); a channel with its own voice is a diff and changes only when ticked (`youtube_apply`). YouTube narration takes piper names only (said when only Kokoro is chosen). |
| 19 | 🎬 Talking clip | `av:talk {id, render_id?, line?, ai?, prompt?, still?, wait?}` → job → `{clip, message}` | line → voice WAV → `av-use.animate` (🎬 Video, ~ the line's length, 2–10 s) → ffmpeg mux (the clip loops under a longer voice). **Honest:** `motion: 'picture-model'`, `lip_sync: false`, and the message says the lips do not follow the words. Without 🎬 Video: the still picture + the voice, said so. Lip-sync hook: main may pass `lipSync({video, audio, picture, out}) → {ok, path}`; when it answers, `lip_sync: true`. Needs ffmpeg (`NO_FFMPEG` in plain words). |
| 20 | 🗳 Round Table picks | `av:picks {id, what: renders\|pitches, render_ids? (2–6), wait?}` → job → `{picks: {options, votes, winner, agreed}}` | Pictures: one contact sheet (ffmpeg xstack, lettered A, B, C … in the prompt) attached to each pane AI (av-main `askOne(…, {attach})` → `askPane`'s `attach`). Pitches: each AI picks among the *others'* pitches. 2+ agree (`yt-roundtable` NEED, its `voters`) → ⭐ (`stars` / `pitch_star`); no agreement → nothing marked; < 2 AIs → `TOO_FEW_AIS`. |
| 21 | 🃏 Trading & profile card | `av:card {id, kind: trading\|profile, style: classic\|neon\|parchment\|minimal, render_id?, tagline?, stats?, quote?, ai?}` → `{card: {png, svg, …, by}}` | SVG (escaped text, the picture inlined as data:) → PNG through `drawPicture` (render-image.js's offscreen page; main passes it). Picture: chosen render, else the ⭐ pick, else the main face. The user's tagline / stats / quote go on as written; `ai` fills only what is empty; without AI the profile fills it (role · origin, traits, a sample line). 750 × 1050 / 1200 × 630. |
| 22 | ✍ Short story spark | `av:story-spark {ids: 1–3, ais?, wait?}` → job → `{spark: {cast, pitches, failed}}` · `av:story-make {spark_id, pitch: index \| {title, idea, genre, tone}, start?}` | Each AI pitches `{title, logline, idea, genre, tone}` from the avatars' profiles and voice cards. "📖 Make it in Akọwe" (asks first): `POST /api/projects {name, profile: {title, idea, length: short_story, genre, tone}}` → each avatar via `av-use.toBook` (fills only empty fields) → `POST /api/autobook {author_confirms: true, continue_project, length: short_story}` (409 / failure → the book stays, the user is told to press ⚡ in Akọwe). Recorded in `stories.json` (📚 the short-story collection) and each avatar's `used_in`. |
| — | look-up | `av:alive {id?}` | one avatar's voice, clips, cards, picks, ⭐, its sparks and stories; no id → all sparks + the collection |

Jobs (`talk`, `picks`, `spark`) use av-main's job runner: `av:event` progress steps `writing the line`, `speaking`,
`animating`, `mixing`, `making the contact sheet`, `voting`, `pitching stories`; `av:plan-status {job}` reads them.
A sidecar change broadcasts `{type: 'alive', id}`.

**Alfred:** `av.voices`, `av.stories` (look-ups, direct); `av.voice_set`, `av.voice_sample`, `av.talk`, `av.picks`,
`av.card`, `av.story_spark`, `av.story_make` (ask first). **main.js** passes `voiceNames` (the downloaded piper voices)
and `drawPicture` (SVG → PNG). **Phone:** not added — the phone screen is about pictures and renders; the cards and
clips are files in the avatar's folder.

**Tests:** `test/av-alive.test.js` (every channel through the real av-main; real ffmpeg when present: the clip has
picture + sound, the contact sheet is attached), `test/av-alive-ui.test.js` (jsdom), the ✨ Alive steps in
`test/e2e/avatars.e2e.js` (a real card PNG drawn by the app).
