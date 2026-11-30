# 📺 YouTube — a faceless channel, made step by step, published on a schedule

The 📺 YouTube tab turns a channel profile into finished videos: **idea → script → voice → pictures / clips →
video → thumbnail → title & tags → your review → upload with a publish time**. 🎩 Alfred conducts it (his `yt.*`
tools), but the scheduler runs inside AutoInjector whether Alfred is open or not.

| File | What it does |
|---|---|
| `yt-store.js` | channels, episodes, steps, settings — JSON files under `"stuff and thing"/youtube/` (safe writes, `.bak`) |
| `yt-pipeline.js` | the steps (resumable, saved per step and per scene), the AI writer + second-AI reviewer, the checks, approve / edit / remake / drop |
| `yt-scheduler.js` | cadence slots, make-ahead planning, idle-only GPU work, uploads of approved episodes, retries, restart-safe |
| `yt-main.js` | wires the three into the app (AIs, media deps, uploader, secrets) and registers the `yt:*` IPC channels |
| `yt-studio.js` | the 📺 tab (Episodes · Review · Calendar · Channels · Settings) |
| `yt-media.js` | *(media branch)* voice, visuals, ffmpeg assembly, captions, thumbnails |
| `yt-upload.js` | *(upload branch)* OAuth (your own client), resumable upload, `publishAt`, thumbnails, playlists, quota, export only |
| `yt-book.js` | 📖 Book → channel: Akọwe books become episodes (trailer, the story in 60 s, a chapter read aloud, character spotlights, a collection's stories) |
| `yt-lang.js` | 🌍 languages: translated titles / descriptions (`localizations`), caption tracks, sister channels with a re-voiced copy |
| `yt-bridge-ui.js` | the tab's 📖 Books & 🌍 Languages view |

## Folders

```
"stuff and thing"/youtube/            (AUTOINJECTOR_YT_DIR overrides it)
  settings.json                       scheduler + judge settings
  upload-state.json                   yt-upload.js's own state (sealed secrets only)
  ch-xxxxxxxx/
    channel.json                      the profile
    episodes/ep-YYYYMMDD-xxxxxx/
      episode.json                    the episode (shape below)
      voice-01.wav, scene-01.png, video.mp4, thumb-1.jpg …
    export/ep-…/                      "Export only": video.mp4 + thumbnail + metadata.json + HOW-TO-UPLOAD.txt
```

## The episode

```js
{ id, channel_id,
  state: 'idea'|'script'|'voice'|'visuals'|'assembled'|'thumbnail'|'metadata'|'review'|'approved'|'uploading'|'scheduled'|'published'|'failed'|'dropped',
  topic,
  script: { title, writer, scenes: [{ narration, visual, onscreen }],
            review: { by, same_ai, ok, revised, hook_ok, length_ok, flagged_facts: [], issues: [], rules: [] } },
  files: { voice: [path], voice_seconds: [s], visuals: [path], visual_kinds: ['picture'|'clip'],
           video, video_seconds, thumbnails: [path], thumbnail },
  meta: { title, description, tags, category, madeForKids, syntheticMedia, playlist, language },
  publish_at,                        // ISO; the cadence slot (or the time you set)
  youtube: { video_id, url, uploaded_at, private_only, privacy },
  errors: [{ step, code, message, at }], attempts, retry_at, needs: null|'media'|'ai'|'connect',
  steps: { <step>: { done_at } }, checks: { ok, problems: [], warnings: [] },
  approved_by: 'you'|'alfred'|'auto', exported: { dir, at } | null,
  created_at, updated_at }
```

A step is skipped when `steps.<step>.done_at` is set; voice and visuals skip each scene whose file exists. A
failure records `errors[]`, sets `retry_at` (30 min × attempts; a quota error waits for midnight Pacific) and after
`max_attempts` the episode is `failed`. ⏹ Stop loses nothing.

## The AIs

`script`, `idea` (when the channel's topic list is used up) and `metadata` are written by the channel's **writer**:
`auto` (Alfred's local model, else Claude, ChatGPT, Gemini — the first one free), `local`, `chatgpt`, `claude` or
`gemini`. The panes are asked through `alfredAskPane` — the same send + capture path as Alfred's `ask_ai` (a fresh
chat, the `[MSG #]` that answers it, never a pane Akọwe is using). Alfred's local model is called with
`alfred-ai.next()` on his local endpoint / model.

The **reviewer** is a second AI (`auto` = Claude, Gemini, ChatGPT, local — never the writer; only when no other AI
is free does the writer review in a fresh chat, and the review says so: `same_ai`). It flags facts, checks the hook
and the length, and may return corrected scenes, which replace the draft. Plain rules run too (length for the
format at ~2.5 words a second, scenes, the hook in the first sentence) and an episode never repeats an earlier
topic or script of its channel (word overlap).

## Approval

* **Show me first** (default): the episode waits in ✔ Review. ✔ Approve · ✏ edit (title, description, tags,
  category, kids, synthetic label, publish time, thumbnail pick, scenes) · 🔁 remake a part (or one scene's
  picture) · ✖ drop.
* **Publish for me**: approved by itself only when every check passes, no fact was flagged and a *second* AI
  reviewed it.

Checks: the video and a thumbnail ≤ 2 MB exist, a title ≤ 100 characters, no `<` `>`, description ≤ 5000 bytes,
tags ≤ 500 characters, made-for-kids set, a Short ≤ 60 s; warnings for the synthetic label off, a passed publish
time, a near-duplicate title, a same-AI review.

## IPC channels (`yt:*`, in `yt-main.js`)

All take one object and answer `{ ok, … }` or `{ ok:false, error, message }` (plain words). Episode channels read
`id` (or `episode_id`). `wait: true` waits for a long job; without it the job runs in the background and the
answer says `started: true`.

| Channel | Changes? | Payload → answer |
|---|---|---|
| `yt:channels` | no | `{}` → `{ channels: [profile + cadence_text, counts, folder], categories, writers, folder }` |
| `yt:channel-save` | yes | `{ channel: {…} }` or a flat profile (`id` = edit; day names like `'mon'` ok; `playlist` / `tags` / `category` flat ok) → `{ channel, created }`; `{ id, remove: true }` removes it (the folder is kept, renamed). Saving plans the channel's next slots. |
| `yt:episodes` | no | `{ channel_id?, state?, limit? }` → `{ episodes: [summary], counts }`; `{ id }` → `{ episode }` (full, with `urls` for the player) |
| `yt:episode-make` | yes | `{ channel_id, topic?, publish_at?, until?: 'review'|'upload'|<step>, note?, wait? }` → `{ started, episode }` |
| `yt:episode-step` | yes | `{ id, step }`: `next` (carry on to review), one step name (`idea` … `upload`, `force?`), `edit` (+ `meta`, `publish_at`, `thumbnail` index, `topic`, `scenes`), `drop`, `stop`, `open` (opens the episode folder; with `channel_id` or nothing: the channel / youtube folder) |
| `yt:review` | no | `{}` → `{ count, queue: [full episodes] }` |
| `yt:approve` | yes | `{ id, meta?, publish_at?, thumbnail?, by?, wait? }` → checks, then upload (or export) → `{ checks, uploading | exporting, episode }` |
| `yt:remake` | yes | `{ id, part: script|voice|visuals|video|thumbnail|metadata, scene?, note?, wait? }` |
| `yt:schedule` | read; `settings` / `action` change | `{ from?, days?, channel_id? }` → `{ settings, scheduler, calendar: [{ at, channel_id, channel, episode_id, state, title }] }`; `{ settings: { scheduler: { enabled, make_ahead_days, idle_only, idle_minutes, max_attempts }, judge_thumbnails } }` saves; `{ action: 'plan' }` plans now, `{ action: 'run' }` runs one scheduler pass now |
| `yt:status` | no | `{}` → `{ folder, channels, counts, review, running, scheduler, week, upload: { available, connected, channel, quota, … }, media: { available, ffmpeg }, ai: { local, panes } }` |
| `yt:connect` | yes | `{ clientId?, clientSecret? }` → yt-upload `connect()` (the browser opens Google's sign-in) |
| `yt:disconnect` | yes | `{}` |

| `yt:book` | no | `{}` → `{ books: [{ project_id, title, author, genre }], channels: [{ id, name, format, book }], kinds }`; `{ channel_id, fresh? }` → `{ settings, book: { title, chapters, characters, trailer, pictures }, items: [{ kind, key, label, chapter?, part?, parts?, character?, made }], next }` |
| `yt:book-make` | yes | `{ channel_id, kind: next|trailer|story60|chapter|spotlight|tale, chapter?, part?, character?, project_id?, publish_at?, wait? }` → `{ started, item, episode }` |
| `yt:lang` | no | `{ id }` → `{ language, uploaded, settings, original, langs: { es: { state, title, description, localized_at, caption_at, sister_id, error } }, limits, captions_permission }`; `{ channel_id? }` → `{ episodes: [{ id, title, state, uploaded, langs }], limits, names }` |
| `yt:lang-run` | yes | `{ id, action: translate (langs?, wait?) | push (langs?) | sister (lang) }` |

## 📖 Book → channel (`yt-book.js`)

`channel.book = { project_id, kinds: [trailer, story60, chapter, spotlight, tale], feed, collection, trailer: auto|make|scripted, spoilers, characters }`
(the profile keeps extra fields through `yt-store.registerChannelField`). The book is read with Akọwe's own API
(`/api/projects`, `…/chapters`, `…/chapters/N`, `…/review/characters`, `…/pictures`, `…/trailer`, `…/assets/<id>/<v>`;
reads carry `?peek=1`, like Alfred's, so looking is not "opening" the book). A book episode carries
`book: { project_id, title, author, kind, key, chapter?, part?, parts?, character? }`; yt-pipeline's script step asks
`writeScript()` first: a script written from the book and checked by a second AI for faithfulness and spoilers, or —
for a chapter — the author's own words split into "Part N of M" (Shorts: the opening as a teaser) with the chapter's
own pictures from Akọwe for the first scenes. A trailer reuses a finished one (🎬 Video → 🎞 Trailer for that book,
else Akọwe's), re-framed 9:16 and cut to 59 s for a Short, or (`trailer: make`) is made by video-trailer.js from the
book's pictures (title card → slow-zoom stills → "Read the book"); otherwise a narrated teaser. `feed: true` → the
scheduler's new slots of that channel take the next item of the book (the plan saved in `book-plan.json`). At the
review the description gets "📖 From “Title” by Author." and a part's title "(Part N of M)".

## 🌍 Languages (`yt-lang.js`)

`channel.languages = { targets: ['es', …], localize, captions, original_captions, auto, sisters: { es: <channel id> } }`.
Translate (the channel's writer AI: title, description, the narration line by line) → `captions/<lang>.srt` timed
from the voice files. Push (after the upload): `videos.list` + one `videos.update` (`part=snippet,localizations`, 50
units) and `captions.insert` (multipart, 400 units each; needs `youtube.force-ssl` — added to yt-upload's scopes, so
people connected before press 🔗 Connect once more; the tab says so). Sister: a re-voiced copy on that language's
channel (the translated script, the same pictures copied, a new voice and video) that waits in ✔ Review. YouTube's
API cannot add an extra (dubbed) audio track to a video — the tab says that too. `auto`: translate at review, sister
copies on approval, push after the upload.

## Live events (to the window; Alfred's watcher listens too)

* `yt` — `{ type: 'episode', id, state }`, `{ type: 'channel', id }`, `{ type: 'settings' }`,
  `{ type: 'progress', id, progress: { step, done, total, note } }`, `{ type: 'done', id, ok, error }`,
  `{ type: 'notice', kind, text }` (exported, a late slot, gave up making one, needs set-up), `{ type: 'connect' }`.
* `yt-episode` — the three moments Alfred tells you about (his wording: `yt-notices.js`):
  `{ type: 'review'|'scheduled'|'published'|'uploaded'|'failed', episode: <full episode>, channel: { id, name }, error?: { code, message, retryAt } }`
  (`failed` = an upload failure; `uploaded` = up but private).

## What yt-pipeline expects from the other two parts

* `yt-media.js`: `makeVoice(scene, opts, deps)` and `makeVisual(scene, opts, deps)` → a path or `{ ok, path, seconds?, kind? }`
  (opts: `index, count, dir, channel, episode, language, voice, format, visual, signal`); `assembleVideo(episode, { channel, dir, format, music, language, signal, onProgress }, deps)` → path or `{ path, seconds }`;
  `makeThumbnails(episode, { channel, dir, count: 3, title, signal }, deps)` → `[paths]`; `probeMedia(path, deps)` → `{ seconds }`.
  `deps = { voice: voice-provider, images: sd-api module, video: video-api module, ffmpegPath, log }`.
  Failures: `{ ok:false, error|code, message }` or a thrown error.
* `yt-upload.js`: `createYouTubeClient({ secrets, fetch, log, openExternal, dir })` with `status()`,
  `upload(episode, { onProgress, signal })` (video only), `setThumbnail(videoId, file)`, `addToPlaylist(videoId, playlist)`,
  `quota()`, `connect({ clientId, clientSecret })`, `disconnect()`; and `exportOnly(episode, dir)`. Without the
  module, `yt-main.js` exports by itself (video + thumbnail + metadata.json + HOW-TO-UPLOAD.txt).
  `secrets` = secret-store (`available / seal / open`, plus `get / set / remove` over `userData/youtube-secrets.json`).

## What you set up

* An AI to write: a ChatGPT / Claude / Gemini pane signed in, or 🎩 Alfred's local model (⚙ → Alfred's AI).
* A voice (🔊 Better voices: piper / Kokoro), Stable Diffusion (🎨 Images) and ffmpeg (found like the 🎞 trailer
  finds it: PATH, ComfyUI's python, imageio-ffmpeg; `AUTOINJECTOR_FFMPEG` overrides). 🎬 Video (Wan / FramePack)
  only when you want clips.
* To upload: your own Google Cloud project with "YouTube Data API v3" on and a "Desktop app" OAuth client (⚙ Settings
  explains it). Until Google verifies your app, API uploads stay private. No client → Export only.

## Rules it keeps

YouTube's "altered or synthetic content" label is on by default; your own account and OAuth client only; music only
from files you supply; no repeated topics / scripts; quota respected (an upload is ~1 600 of 10 000 daily units).
The tab's help notes YouTube's monetisation rule on mass-produced / repetitive ("inauthentic") content. Logs carry
ids, steps, codes and numbers only (`yt-*` kinds, tag *media*) — never a script, a title, a prompt or a token.

## Tests

`test/yt-store.test.js`, `test/yt-pipeline.test.js`, `test/yt-scheduler.test.js`, `test/yt-main.test.js` (and
`--upload`), `test/yt-tab.test.js`; `test/e2e/youtube.e2e.js` (`xvfb-run -a`). Until the media and upload branches
are merged, the tests use the stand-ins in `test/fixtures/yt-fakes.js` (real tiny ffmpeg files when ffmpeg is there).
