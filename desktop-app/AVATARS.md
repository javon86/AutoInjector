# 🧑‍🎨 Avatars

(The overview, the store, the plan and the look are described by the core and look parts of this file.)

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
