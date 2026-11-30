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
| `yt-media-extras.js` | ✂ Shorts from long videos (`yt-shorts.js`), 🎨 brand kit (`yt-brand.js`), 🧑 recurring host (`yt-host.js`), 💬 key-moment cards (`yt-cards.js`); the tab part is `yt-media-studio.js` |
| `yt-upload.js` | *(upload branch)* OAuth (your own client), resumable upload, `publishAt`, thumbnails, playlists, quota, export only |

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

### The media extras (`yt-media-extras.js`; per channel, each with a default — 📡 Channels shows four boxes)

| Setting (on the channel) | What it does | Module |
|---|---|---|
| `shorts_cut` `{ enabled: true, auto: false, count: 3, reframe: 'fill'\|'crop', min_seconds: 15, max_seconds: 58, captions: true, channel_id: '' }` | ✂ one long video → 1–5 Shorts: runs of whole scenes (the writer AI picks them when free — its answer is checked — else plain rules: hook first), made again from the long video's own narration + pictures, re-framed 9:16 (blurred fill or centre crop), big captions; each is an episode (`format: 'shorts'`, `derived_from`) waiting in ✔ Review. The description points to the full video (the link is filled in once the long one is on YouTube). `auto`: made when a long episode reaches review. | `yt-shorts.js` |
| `brand` `{ enabled: false, logo, corner, size, opacity, watermark, on_thumbnails, font_file, accent, text, intro_sting, sting_seconds }` | 🎨 the logo as a watermark (and on thumbnails), the font and colours for captions / on-screen text / cards / thumbnail titles, an intro sting (video or picture) in front of every video — left out of a Short it would push over 60 s. Only files the user supplies. | `yt-brand.js` |
| `host` `{ enabled: false, name, look, character_lock, seed: -1, reference, appears: 'intro_outro'\|'intro'\|'every_n'\|'all', every_n: 3, animate: true, in_thumbnail: true }` | 🧑 a recurring made-up presenter: the host's scenes use the 🎨 character lock, ONE seed per channel and (once picked from 🧪 two test pictures) a reference picture as the img2img start; animated by 🎬 Video when it is set up, a still picture when not; on the thumbnail. | `yt-host.js` |
| `key_cards` `{ enabled: true, numbers: true, quotes: true, places: true, max_per_scene: 1, seconds: 2.8 }` | 💬 animated callouts when the narration says them: a number (counts up), a short quote, a place / name label (a label, not a map — no map service is built in). Per-episode edits in ✔ Review are kept as `episode.key_cards` (one list per scene). | `yt-cards.js` |

| Channel | Changes? | Payload → answer |
|---|---|---|
| `yt:shorts` | `plan` read; else yes | `{ id, plan: true, count? }` → `{ moments: [{ from, to, start, seconds, title }], method: 'ai'\|'rules', problems }`; `{ id, count?, wait? }` → makes them → `{ episodes: [ids], failed, method }` |
| `yt:brand` | `brand` / `preview` change | `{ channel_id }` → `{ brand, problems }`; `{ channel_id, brand: {…} }` saves the named keys; `{ channel_id, preview: true }` → two sample thumbnails |
| `yt:host` | `host` / `test` / `use_reference` change | `{ channel_id }` → `{ host, problems, seed }`; `{ channel_id, host: {…} }` saves; `{ channel_id, test: true }` → two test pictures; `{ channel_id, use_reference: <a test picture> }` |
| `yt:cards` | `cards` / `reset` change | `{ id }` → `{ cards: [[card]], times, edited, settings }`; `{ id, cards, remake? }` saves (and puts the video together again); `{ id, reset: true }` back to automatic |

🎩 Alfred: `yt.shorts_plan`, `yt.brand`, `yt.host`, `yt.cards` (look-ups, direct) · `yt.shorts_make`, `yt.brand_save`, `yt.host_save`,
`yt.host_test`, `yt.cards_save` (ask first). No YouTube API is used by any of these (no quota).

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

`test/yt-media-extras.test.js` and `test/yt-media-tab.test.js` (the extras), `test/yt-store.test.js`, `test/yt-pipeline.test.js`, `test/yt-scheduler.test.js`, `test/yt-main.test.js` (and
`--upload`), `test/yt-tab.test.js`; `test/e2e/youtube.e2e.js` (`xvfb-run -a`). Until the media and upload branches
are merged, the tests use the stand-ins in `test/fixtures/yt-fakes.js` (real tiny ffmpeg files when ffmpeg is there).
