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
| `yt-insight.js` | 📈 Insight: ties the five below together, its `yt:*` channels, the dashboard, its own timer |
| `yt-analytics.js` | the YouTube Analytics API reports + the Data API reads (videos / channels / search / mostPopular) and the two A/B writes, quota-aware |
| `yt-learn.js` | feature 1 — the numbers → lessons (length, hook, where viewers leave, titles, publish time, topics) |
| `yt-abtest.js` | feature 2 — the thumbnail / title A/B test (honest proxy, fair windows, the winner stays) |
| `yt-research.js` | feature 3 — topic research before the script; feature 16 — the trend radar |
| `yt-insight-settings.js` | each channel's `insight` settings with their defaults |
| `yt-insight-ui.js` | the tab's 📈 Insight view |
| `yt-book.js` | 📖 Book → channel: Akọwe books become episodes (trailer, the story in 60 s, a chapter read aloud, character spotlights, a collection's stories) |
| `yt-lang.js` | 🌍 languages: translated titles / descriptions (`localizations`), caption tracks, sister channels with a re-voiced copy |
| `yt-bridge-ui.js` | the tab's 📖 Books & 🌍 Languages view |
| `yt-engage.js` · `yt-engage-ui.js` | 💬 pinned comment & reply drafts (the tab's "💬 Comments & phone" view) and the per-channel comment / phone settings |
| `yt-comfy.js` · `yt-comfy-ui.js` | 🧩 the pictures and clips through ComfyUI workflows AutoInjector builds per channel from the installed ComfyUI's nodes (the tab's 🧩 Workflows panel) |
| `yt-phone.js` · `phone-yt.js` · `phone-push.js` · `phone-sw.js` | 📱 the channel in the phone app: review queue with the video, approve / remake / reschedule / drop, the dashboard, push notifications |
| `yt-profile.js` · `yt-profile-ui.js` | 🪪 a profile per channel (📡 Channels → a channel → 🪪 Profile): about + age profile, the host and their pictures, key facts (continuity), sister channels, duplicate / export / import |
| `yt-autofill.js` | ✨ fill the tab from the AIs' suggestions: an idea or a channel → a complete set-up (writer AI + a second AI's check, held to what is installed), a per-section preview, apply through the tab's own handlers |
| `yt-autopilot.js` · `yt-roundtable.js` · `yt-autopilot-ui.js` | 🤖 Autopilot / 🗳 Round Table per channel (switched on by the user only): Alfred's yt.* changes without a card, within caps and the pre-upload checks; the AI panel's votes; the activity log with ↩ undo; ⏹ stop |

## Folders

```
"stuff and thing"/youtube/            (AUTOINJECTOR_YT_DIR overrides it)
  settings.json                       scheduler + judge settings
  upload-state.json                   yt-upload.js's own state (sealed secrets only)
  ch-xxxxxxxx/
    channel.json                      the channel's settings + its 🪪 profile (channel.profile)
    host/                             the host's pictures: img-xxxxxxxx.png … (🪪), test-1.png / test-2.png (🧪)
      reference.<png|jpg|webp>        THE main reference picture = channel.host.reference (yt-host.js, ComfyUI workflows)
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
| `yt:comments` | no | `{ id? }` → `{ episode: { pinned, replies, live, live_note, studio_url, … }, can_post, needs }`; `{ channel_id? }` → `{ episodes, waiting, can_post, needs, note }` |
| `yt:comment-draft` | yes (AI only, nothing posted) | `{ id, kind: 'pinned'\|'replies', note?, force?, wait? }` — pinned: the writer AI drafts it; replies: reads the new comments of a public video (1 unit) and drafts a reply each |
| `yt:comment-post` | yes — **your approval** | `{ id, kind: 'pinned'\|'reply', reply_id?, text?, by? }` — pinned: posted now if the video is public, else `waiting` and posted when it is (`commentThreads.insert`, 50); reply: `comments.insert` (50), at most `max_replies_per_day` |
| `yt:comment-update` | yes | `{ id, kind, reply_id?, text?, skip?, unapprove? }` — edit / skip a draft |
| `yt:engage-settings` | read; `settings` changes | `{ channel_id, settings?: { comments: { pinned, replies, check_hours, days_back, max_replies_per_day, writer, style }, phone: { show, notify_ready, notify_failed } } }` → `{ settings, defaults }` (kept in `<channel>/engage.json`) |

### 📈 Insight channels (`yt-insight.js`)

| Channel | Changes? | Payload → answer |
|---|---|---|
| `yt:insight` | no | `{ channel_id? }` → `{ channel, settings, connected, needs_reconnect, fetched_at, errors, lessons: { enough, n, note?, lessons: [{ key, kind, for, text, prompt, evidence, confidence }], suggested_seconds, curve, best, worst }, videos: [{ video_id, episode_id, title, views, avg_pct, … }], ab: { note, tests, candidates }, research: [{ id, topic, research }], trends: { scanned_at, items } }` (no network) |
| `yt:insight-refresh` | no (reads YouTube) | `{ channel_id? }` → fetches the numbers (Analytics + videos.list / channels.list, ~2 units) and works out the lessons again → `{ channels: [{ channel_id, videos, lessons, enough, errors }], account }`; `RECONNECT_SCOPE` / `ANALYTICS_API_OFF` in plain words |
| `yt:insight-settings` | yes | `{ channel_id, settings: { learn?, ab?, research?, trends?, dashboard? } }` (partial) → `{ settings }` |
| `yt:abtest` | yes | `{ id, action: 'start', kind?: thumbnail|title|both, title_b?, thumbnail_b?, window_hours?, by? }` · `{ id, action: 'stop' }` (the original goes back) · `{ action: 'list', channel_id? }` → `{ ab | tests, note }` |
| `yt:research` | yes (AI pane / search units) | `{ id, source?: ai|api|both }` → `{ research: { facts: [{ claim, source }], angles, questions, avoid, covered, top_videos, notes, by } }` (saved as `episode.research`) |
| `yt:trends` | no | `{ channel_id }` → `{ scanned_at, source, notes, items: [{ key, topic, why, until, source, from, score, status: new|made|dismissed, episode_id? }] }` |
| `yt:trends-scan` | yes (AI pane / units) | `{ channel_id, source?, propose? }` → `{ added, items, notes }` |
| `yt:trend-use` | yes | `{ channel_id, key, action: 'make'|'dismiss', topic?, publish_at? }` → make: a new episode (`origin: 'trend'`) made up to the review |
| `yt:dashboard` | no (`refresh: true` reads YouTube first) | `{ channel_id?, refresh? }` → the JSON below — **the phone app's dashboard view reads the same** |

```js
// yt:dashboard (version 1)
{ ok, at, version: 1, connected, needs_reconnect, health: 'good'|'watch'|'act', note,
  account: { title, subscribers, views, videos, last: { days, views, watch_minutes, avg_view_sec, avg_view_pct, subs_gained, subs_lost, likes, shares },
             by_day: [{ day, views, watch_minutes, subs }], fetched_at } | null,      // the whole connected YouTube channel
  quota: { used, limit, left, uploads_left, resets_at } | null,
  alerts: [{ channel_id, channel, level: 'act'|'watch', code, text }],              // every channel's, flattened
  channels: [{ id, name, format, active, cadence_text, health, alerts: [{ level, code, text }], counts: { <state>: n }, review, failed,
               next_slot: { at, episode_id, state, title } | null, week: { slots, filled },
               last_published: { id, title, at, url, private_only } | null,
               numbers: { fetched_at, videos, views_total, last: { days, views, watch_minutes, subs_gained, avg_view_pct } | null },
               top_videos: [{ episode_id, video_id, title, views, recent_views, avg_view_pct, url }],
               lessons: [{ key, text }], lessons_note, suggested_seconds,
               ab: { running, done, last: { id, title, text } | null }, trends: { scanned_at, new, top: [{ key, topic, why, until }] }, settings }] }
```
Alert codes: `FAILED`, `REVIEW`, `EMPTY_SLOTS`, `NEXT_SLOT_EMPTY`, `NOT_CONNECTED`, `PRIVATE_ONLY`, `STALE_NUMBERS`, `QUIET`, plus a numbers error (`RECONNECT_SCOPE`, `ANALYTICS_API_OFF`, …).

### 📈 Insight — what each feature does (and YouTube's real limits)

* **Settings per channel** (`channel.insight`, 📈 Insight view): `learn { enabled: true, feed_scripts: true, auto_length: false, refresh_hours: 12 }`,
  `ab { enabled: true, auto: false, kind: 'thumbnail', window_hours: 6 }`, `research { enabled: true, source: 'ai', api_per_day: 2 }`,
  `trends { enabled: true, source: 'ai', every_hours: 24, region: 'US', propose: true }`, `dashboard { enabled: true, days: 28 }`.
* **1 Learn from your numbers** — YouTube Analytics (`reports.query`, scope `yt-analytics.readonly`): views, watch time, average view
  duration / percentage, likes, shares, subscribers per video; retention (`audienceWatchRatio` by `elapsedVideoTimeRatio`). Lessons need
  ≥ 3 videos public for 2+ days and two videos on each side of a comparison. They go into the idea / script / metadata prompts (the
  pipeline asks `insight.context(kind, …)`); the suggested length is a button (or automatic within ±40 % with `auto_length`).
* **2 A/B** — Analytics gives no thumbnail impressions / click-through rate and Studio's "Test & compare" has no API, so: 8 windows of
  6 h in the order A B B A B A A B (each version once per quarter of the day, same average age), `thumbnails.set` / `videos.update`
  (50 units each; the title switch sends the whole snippet back) at each change, the view count (`videos.list`, 1) at each window edge,
  then `ln(views/hour) = a + b·age + c·[B]`; a winner needs ≥ 100 views, ≥ 10 % and t ≥ 2.57 — else the original stays. Private
  (unverified-app) videos are refused. `auto` starts a test on each new video (off by default — it changes the live video).
* **3 Research** — before the script: an AI pane that browses (Claude, ChatGPT, Gemini; Alfred's local AI last, marked "cannot browse")
  → facts with sources, angles, questions, myths; `api` adds `search.list` (100 units — cached 72 h, ≤ `api_per_day`, and never
  inside the 1 700 units kept for an upload). A failed research never stops the script.
* **16 Trend radar** — every `every_hours`, only while the PC is idle and nothing is being made: an AI pane ("what is timely this
  week in <niche>?") and/or `videos.list chart=mostPopular` (1 unit, region + category) + one capped search; fitting, non-repeated
  ideas are kept; the best new one goes to 🎩 Alfred as a notice ("want me to make it?"). Nothing is made without a yes.
* **8 Dashboard** — the JSON above, in the 📈 view and on the phone. No network unless `refresh: true`.
* **Set up**: in Google Cloud also turn on **"YouTube Analytics API"**, and press 🔗 Connect YouTube once more (the new permission);
  the 📈 view says so when it is missing.
### Content features (`yt-content.js`; per-channel settings in `channel.content`, the UI in `yt-content-ui.js`)

| Feature | Module | What it does (honest limits) |
|---|---|---|
| 🔎 Facts | `yt-facts.js` | after the script, a checker AI (a pane that can browse; not the writer) lists the claims with sources; each link is opened (HEAD/GET; never one into the home network); dead link → "unsure". Supported sources go under "Sources:" in the description; unsupported / unsure claims are review warnings (or problems with *block unsupported*); "Publish for me" waits while any is open. `ep.facts`. Story channels (fiction) are not checked. |
| 🧩 Series | `yt-series.js` | 2–12 parts (`series.json` per channel, `ep.series`): the AI plans the part topics, each script knows the plan and what earlier parts said, recaps and teases the next; "(Part N of M)" titles, part links in the description, a next-part end card on the last scene, one playlist per series (`playlistItems.insert` / `playlists.insert`). Clickable end screens / cards have **no API** — the tab says so. |
| 🗣 Pronunciation | `yt-pronounce.js` | `word = say` per channel, whole words, applied to the narration just before the voice; script, captions and description keep the spelling. |
| 📖 Story Shorts | `yt-story.js` | every new episode of a story channel is the next ~60 s episode (`ep.story.no`); the bible = the channel's premise / characters / setting / rules + each episode's AI summary, cliffhanger and threads + (when linked and running) the Akọwe book's 🗺 story map via `GET /api/projects/<id>/branches/<b>/storymap` (characters, approved/locked links). Written in order (`STORY_WAITING`). |
| ⚖ Debates | `yt-debate.js` | two panes argue (each gets the debate so far — the AI-to-AI relay), a third judges; `scene.speaker` host / a / b / judge → `voice_a` / `voice_b` / `voice_judge`; `ep.debate`. |
| ♻ Remix | `yt-remix.js` | the channel's videos ranked by views (`videos.list part=statistics`, 1 unit / 50, `yt-upload` `videoStats`) or newest first when not connected; a Part 2 (links Part 1, same playlist) or a Short (a long channel's episode is made 9:16 ≤ 60 s; links the full video). `ep.remix`. |

Pipeline hooks (`deps.extensions`): `idea · scriptPrompt · reviewPrompt · writeScript · afterScript · voiceScene · metadata · preflight · holdAuto · channelFor` (🪪 yt-profile.js adds its own: the profile + key facts in the prompts, the continuity check).

| Channel | Changes? | Payload → answer |
|---|---|---|
| `yt:facts` | `recheck` / `index` change | `{ id }` → `{ facts, enabled }`; `{ id, recheck: true }`; `{ id, index, verdict?, url?, source_title?, note?, remove? }` |
| `yt:series` | `create` / `remove` change | `{ channel_id }` → `{ series }`; `{ channel_id, create: { title, topic?, parts, topics?, playlist? } }`; `{ channel_id, id, remove: true }` |
| `yt:pronounce` | `words` / `on` change | `{ channel_id }` → `{ on, words }`; `{ channel_id, text }` → `{ text, changed }`; `{ channel_id, words?, on? }` |
| `yt:story` | `save` / episode edit change | `{ channel_id }` → `{ story, episodes, akowe }`; `{ books: true }`; `{ channel_id, save: {…} }`; `{ episode_id, summary?, cliffhanger?, threads? }` |
| `yt:debate` | `topic` makes one | `{ channel_id }` → `{ settings, plan, problem }`; `{ channel_id, topic, a?, b?, judge?, rounds?, wait? }` |
| `yt:remix` | `mode` makes one | `{ channel_id? }` → `{ candidates, ranked_by, note }`; `{ id, mode: part2|short, channel_id?, wait? }` |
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
| `yt:book` | no | `{}` → `{ books: [{ project_id, title, author, genre }], channels: [{ id, name, format, book }], kinds }`; `{ channel_id, fresh? }` → `{ settings, book: { title, chapters, characters, trailer, pictures }, items: [{ kind, key, label, chapter?, part?, parts?, character?, made }], next }` |
| `yt:book-make` | yes | `{ channel_id, kind: next|trailer|story60|chapter|spotlight|tale, chapter?, part?, character?, project_id?, publish_at?, wait? }` → `{ started, item, episode }` |
| `yt:lang` | no | `{ id }` → `{ language, uploaded, settings, original, langs: { es: { state, title, description, localized_at, caption_at, sister_id, error } }, limits, captions_permission }`; `{ channel_id? }` → `{ episodes: [{ id, title, state, uploaded, langs }], limits, names }` |
| `yt:lang-run` | yes | `{ id, action: translate (langs?, wait?) | push (langs?) | sister (lang) }` |

## 🪪 The channel profile (`yt-profile.js`, the page: `yt-profile-ui.js`)

One profile per channel, stored in `channel.json`. **One place to edit**: the profile page edits the channel's own fields
(`name`, `niche`, `audience`, `tone`, `language`, `voice`, `made_for_kids`, `host.name`, `host.look`); the channel form and
the 🧑 host box show them read-only with a "🪪 Profile" button (a new channel still types them in the form first). The
rest lives in `channel.profile`:

```js
channel.profile = { version: 1,
  about: { description,            // YouTube's About text (≤ 1000 characters, no < >) — 📋 Copy, pasted in YouTube Studio → Customization → Basic info
           tagline, age_min, age_max, rating: 'kids'|'teens'|'general'|'adults', avoid: [] },
  host: { who, personality, speech, catchphrases: [], never_says: [],
          images: [{ id: 'img-…', file, from: upload|gallery|test|reference|import|sister, note, added_at }], main, ref_sig },
  facts: [{ id: 'f-…', text, kind: backstory|name|rule|joke|said|other, episode_id, added_at }],   // ≤ 200
  sisters: [{ channel_id, relation: language|spinoff|other, lang }],
  share: { host: 'own'|'shared', facts: 'own'|'shared' }, continuity: 'warn'|'block' }
```

* **The host's reference picture — location and API unchanged** (yt3-comfy reads it): the ⭐ main picture is copied to
  `<channel>/host/reference.<ext>` and `channel.host.reference` is that absolute path, exactly where 🧑 "Use this face"
  (`yt:host use_reference`) has always put it; `yt-host.js` (`visualFor`, `thumbFor`, `testHost`) reads `host.reference`
  as before. A reference set the old way (🧑 Use this face, a typed path, an older channel) is picked up by the profile
  as its main picture (copied into the channel folder) — one reference, two ways to choose it.
* **Key facts** go into every script prompt (with the about / age / what to avoid and the host: who, how they talk,
  catchphrases, never says) — the `scriptPrompt` hook. The second AI's review gets them too (new `reviewPrompt` hook in
  yt-pipeline.js) and answers `contradictions: [{ fact, says }]` (kept in `script.review.contradictions`). Plain rules
  add what they can see without an AI: a phrase the host never says, a name from a fact with another number ("Nova is
  7 years old" vs "Nova, who is 9 years old"). The episode keeps `ep.continuity = { checked_at, script_hash, facts, by,
  items: [{ fact_id, fact, says, scene, by, code }] }`; ✔ Review shows them (warnings, or problems with continuity
  `block`), "Publish for me" waits (`holdAuto`), and an AI finding is dropped once the script's words change.
  🧠 "Remember this" in ✔ Review (or 🎩 `yt.fact_add` with `episode_id`) adds a fact from an episode.
* **Sister channels**: `link` writes both sides; per field, `shared` copies the host (name, look, lock, seed, who / how
  they talk / catchphrases / never says, the pictures and the main reference — **not the voice**) or the facts to every
  linked sister that shares them too; turning `shared` on joins the facts (nothing is lost) / takes the group's host.
  🌍 `channel.languages.sisters` **follows the profile's language links** (a registered store sync); a save from the
  🌍 view (or `yt.channel_save` with `languages.sisters`) still works and the profile's links follow it.
* **Duplicate** → a new, paused channel with the profile and copies of the pictures (`as_sister` links it). **Export** →
  `<channel>/export/profile-<time>/profile.json` (`kind: 'autoinjector-youtube-profile'`, the pictures inside as base64 and
  next to it). **Import** → a new paused channel, or `into` a channel (its sisters / sharing / own pictures stay).
* **Age profile**: plain notes (an audience under 13 without "made for kids", the opposite, adult content) and what
  "made for kids" turns off on YouTube (personalised ads, comments, the bell, mini-player, end screens …).
* **Not done on purpose**: the app does not change the channel's description on YouTube. `channels.update`
  (`brandingSettings.channel.description`, 50 units, scope `youtube` / `youtube.force-ssl`) could — it would replace the
  whole `brandingSettings` object, so it is left as an optional, ask-first addition; for now: 📋 Copy.
* Migration: at start every channel gets its profile (defaults), its 🌍 sisters as links and its reference picture as
  the main host picture; a link to a removed channel is dropped.

| Channel | Changes? | Payload → answer |
|---|---|---|
| `yt:profile` | no | `{ channel_id }` → `{ name, niche, audience, tone, language, voice, made_for_kids, about, age: { text, notes, kids_effects, avoid_suggested, avoid_by_rating }, host: { name, look, reference, reference_url, who, personality, speech, catchphrases, never_says, images: [{ id, url, main, from }], problems }, facts, sisters, share, shared_with, continuity, limits, notes }` |
| `yt:profile-save` | yes | `{ channel_id, name?, niche?, audience?, tone?, language?, voice?, made_for_kids?, about?, host?, share?, continuity? }` (or `{ channel_id, profile: {…} }`) → `{ profile }` |
| `yt:profile-fact` | yes | `{ channel_id, add: { text, kind?, episode_id? } }` · `{ channel_id, fact_id, text?, kind?, remove? }` |
| `yt:profile-sister` | yes | `{ channel_id, sister_id, relation?, lang?, share? }` · `{ channel_id, sister_id, unlink: true }` |
| `yt:profile-image` | yes | `{ channel_id, add: { data (data URL / base64) \| from (a file), kind?, main? } }` · `{ channel_id, main: <id> \| '' }` · `{ channel_id, remove: <id> }` · `{ channel_id, test: true }` (🧪 two test pictures) |
| `yt:profile-copy` | yes | `{ channel_id, action: 'duplicate', name?, as_sister?, relation?, lang?, language? }` · `{ channel_id, action: 'export' }` · `{ action: 'import', file \| json, into?, name? }` |

🎩 Alfred: `yt.profile` (look-up) · `yt.profile_save`, `yt.fact_add`, `yt.sister_link`, `yt.profile_copy` (ask first).
`yt:profile-image` is EXCLUDED (the user's own picture files; Alfred makes test pictures with `yt.host_test`).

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

## 🤖 Autopilot, 🗳 Round Table and ✨ suggestions (`yt-autopilot.js`, `yt-roundtable.js`, `yt-autofill.js`; the view: `yt-autopilot-ui.js`)

**Full coverage.** Every field and button of every 📺 page reaches a `yt:*` channel that one of Alfred's `yt.*` actions sends
(`test/yt-dom-coverage.test.js` walks the real tab in jsdom and proves it). The only things that stay the person's own:
the OAuth client (id + secret) and the Google sign-in in the browser, picking a file from the disk when no path is given
(Alfred passes paths / 🎨 gallery items: `yt.host_picture from`, `yt.workflow_set import_file`, `yt.profile_copy file`),
Remove channel (`yt.channel_remove` — always an "I will" card, also on Autopilot), and the Autopilot switch itself.

**✨ Suggest** (`yt.suggest` → `yt:autofill`): `{ idea }` (a new channel) or `{ channel_id }` (improve it), `note?` → the
channel's writer AI answers one JSON set-up, a second AI checks / corrects it, then it is held to what exists:
voice ∈ installed piper voices, recipe ∈ saved 💾 recipes, character lock ∈ saved locks, font ∈ installed .ttf/.otf, music ∈
the user's own audio files ("stuff and thing"/music, ~/Music) — else left out and said; category / format / language /
days only from the app's lists; made for kids follows the age rating. Saved as `<youtube>/autofill/sg-….json` with
`diff: { <section>: [{ path, before, after }] }`. **Apply** (`yt.autofill_apply` → `yt:autofill-apply { suggestion_id,
sections?, pictures? }`) goes through the tab's handlers: channel-save (a new channel when there is none), profile-save,
host (+ 🧪 two test pictures, the first becomes ⭐ main), profile-fact, content, brand / cards / Shorts, workflow-set (+ rebuild),
languages, insight-settings, engage-settings. Its answer says what the user still does once (switch Autopilot on,
connect YouTube) — Alfred asks for exactly that when told "set up a channel about X and run it".

**Modes** (per channel, `<channel>/autopilot.json`; Off by default): Off — every change is an "I will" card; 🤖 Autopilot —
Alfred's yt.* changes for that channel run without a card; 🗳 Round Table — only what at least 2 AIs agree on. Only the
user switches it (`yt:autopilot-set` is EXCLUDED for Alfred and refuses a call carrying Alfred's event; the mode is not a
channel field, so `yt.channel_save` cannot set it). In a mode, `app_control` asks `yt:autopilot-gate` and runs the change
through `yt:autopilot-run`, which:
* checks the daily caps (`uploads_per_day` 1 — never more than today's quota leaves room for, `replies_per_day` 20,
  `remakes_per_day` 3, `ai_calls_per_day` 80 — votes count, `changes_per_day` 60);
* for approving: `pipeline.preflight` problems + the synthetic label on + made for kids set and equal to the channel's (and
  true for a "kids" rating) + no key-fact contradiction + no unsupported fact when the channel blocks them — before any
  vote, so no vote can override them;
* 🗳: `decide` (each AI, blind, in a fresh chat through the pipeline's own ask path: `{"vote":"agree|disagree","reason"}`;
  2+ agree = done) or, for a title, `pick` (each AI proposes; each picks among the OTHERS' proposals; 2 votes for one =
  that title; else the title stays). A down / busy / nonsense AI counts as no; fewer than 2 available → paused + notice.
  Alfred's local AI votes only when the user ticks it. An autofill is voted section by section;
* keeps a snapshot and writes the activity log (`autopilot-log.json`: action, why, suggested by, votes / proposals,
  before → after, outcome done / failed / blocked / no-agreement / paused / cap / undone).
Never without a card, whatever the mode: connect / disconnect, removing a channel, the app-wide scheduler settings,
duplicating / importing channels, and anything not in `POLICY`.

**↩ Undo** (`yt.autopilot_undo` → `yt:autopilot-undo { channel_id, entry_id, private? }`): settings → the channel (and its
comment settings) as they were; edit / drop → the episode as it was; remake → the old files copied back; made episodes →
dropped again; an A/B test → stopped; an uploaded video → `private: true` sets it private (`videos.list` + `videos.update
part=status`, 51 units) — a video is never deleted. **⏹ Stop** (`yt:autopilot-stop`; the tab, its bar, the phone, or
saying "stop" to Alfred) switches every channel Off and stops what was being made. Every published / scheduled video of a
channel in a mode is logged and Alfred tells the user (with the link).

| Channel | Changes? | Payload → answer |
|---|---|---|
| `yt:autofill` | AI only (nothing saved) | `{ idea \| channel_id, note? }` → `{ suggestion: { id, by, reviewed_by, why, notes, suggestion, current, diff } }`; `{ suggestion_id }` reads one |
| `yt:autofill-apply` | yes | `{ suggestion_id, sections?, pictures? }` → `{ channel_id, applied: [{ section, ok, message }], next }` |
| `yt:autopilot` | no | `{ channel_id?, limit? }` → `{ channels: [{ id, name, mode, caps, used, limits, roundtable, voters }], log, any_on }` |
| `yt:autopilot-set` | yes — **the user only** | `{ channel_id, mode?: off\|autopilot\|roundtable, caps?, roundtable?: { local_voter }, notify_published? }` |
| `yt:autopilot-stop` | yes | `{ channel_id? }` → `{ stopped: [ids] }` |
| `yt:autopilot-undo` | yes | `{ channel_id, entry_id, private? }` |
| `yt:autopilot-gate` / `-run` | internal | used by `app_control` only |

## Live events (to the window; Alfred's watcher listens too)

* `yt` — `{ type: 'episode', id, state }`, `{ type: 'channel', id }`, `{ type: 'settings' }`,
  `{ type: 'progress', id, progress: { step, done, total, note } }`, `{ type: 'done', id, ok, error }`,
  `{ type: 'notice', kind, text }` (exported, a late slot, gave up making one, needs set-up), `{ type: 'connect' }`.
  📈 `{ type: 'insight', what: 'refresh'|'settings'|'ab'|'research'|'trends', channel_id?, id? }`; Alfred's notices (kind `trend`,
  `abtest`, `insight`) go through `notice` like the others.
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

## 🧩 ComfyUI workflows (`yt-comfy.js`)

`channel.comfy = { use: 'comfy' (default) | 'current', overrides: { picture|host|clip|thumbnail: { sampler, scheduler, steps, cfg, denoise, upscale } } }`
("Pictures and clips made with: ComfyUI workflows (built for you) / the current way"). The builder reads the ComfyUI's
`/object_info` and puts API-format graphs together from building blocks, only with node types that exist there:

| Workflow | Built from | Fallback when something is missing |
|---|---|---|
| `picture` | checkpoint (the 💾 recipe's, else the first that is not a refiner) → LoRAs (recipe + 🎨 character lock) → [VAE] → prompt / negative → empty latent (9:16 or 16:9; 576×1024 SD1.5, 768×1344 SDXL) → KSampler → decode → [upscale] → SaveImage | a LoRA / VAE ComfyUI lacks is left out (noted) |
| `host` | the host's reference picture through **IPAdapter** (`IPAdapterUnifiedLoader` PLUS FACE + `IPAdapter`) | no IPAdapter Plus / no models → **img2img** from the reference (`ImageScale` → `VAEEncode`, denoise 0.62) → no img2img nodes → the **seed lock**; no reference picture yet → the `picture` workflow |
| `clip` | the scene picture → **Wan 2.2 5B** (`Wan22ImageToVideoLatent`, 704×1280 / 1280×704, 24 fps); length = the scene's voice (1–5 s) | **Wan 2.1 I2V** (`WanImageToVideo` + CLIP vision) → your saved video workflow (🎨 Images → Workflows) with a Load Image node → none: clips go the 🎬 Video way; MP4 via `CreateVideo`+`SaveVideo`, else `SaveWEBM`, else `SaveAnimatedWEBP` |
| `thumbnail` | 16:9 text → picture, "room for the title" in the prompt, upscaled (2× model preferred; 4× then ×0.5) | no upscale model → not upscaled (noted); the host on the thumbnail → the `host` workflow at 16:9 |

Named parameters (sd-workflows binding format): `prompt, negativePrompt, seed, steps, cfgScale, sampler, scheduler, denoise,
width, height, image, length, fps, ref_weight, prefix`. Graphs live in `<channel>/comfy/<kind>.json` (`source: built |
imported | adopted`, `variant`, `models`, `notes`, the `/object_info` fingerprint); a built one is built again by itself when
the channel's looks / overrides or ComfyUI's nodes / models change; an imported (edited) one is kept and only checked.
⤓ Export writes the plain graph to `<channel>/comfy/export/` (drop it into ComfyUI; the nodes AutoInjector fills are titled
"AutoInjector · …"); ⤒ Import takes ComfyUI's Workflow → Export (API) back — its parameters are found by node id, then by
title, then the standard places; required ones lost (prompt, seed, size; the picture for host / clip; length for clip), a
node or model this ComfyUI lacks, or no output → refused in plain words. **ComfyUI off or a failure → the current way**
(🎨 Images / 🎬 Video) and a ⚠️ review warning (`COMFY_DOWN` / `COMFY_FALLBACK`, from `<episode>/comfy-notes.json`) —
never a failed episode because of ComfyUI. main.js gives `comfyBase()` = the ComfyUI 🎬 Video finds (never started for this).

| Channel | Changes? | Payload → answer |
|---|---|---|
| `yt:workflows` | no | `{ channel_id }` → `{ use, settings, workflows: [{ kind, label, built, source, edited, variant, node_count, nodes: [{ type, count }], models, params, notes, overrides, upscale }], comfy: { up, ipadapter, upscale, video }, install }` |
| `yt:workflows-rebuild` | yes | `{ channel_id, kinds? }` → `{ results: [{ kind, ok, variant | code, message }], workflows }` (ComfyUI must run; edited copies are replaced) |
| `yt:workflow-set` | yes | `{ channel_id, use?, kind?, overrides? (null clears a key), reset_overrides?, workflow? \| import_file?, reset? }` |
| `yt:workflow-export` | writes a file | `{ channel_id, kind, open? }` → `{ path, folder, workflow }` |

🎩 Alfred: `yt.workflows` (look-up) · `yt.workflows_rebuild`, `yt.workflow_set` (ask first); export is the tab's button.
**What to install in ComfyUI**: pictures — a checkpoint; the same host face — "ComfyUI IPAdapter Plus" (cubiq, via
ComfyUI-Manager) + an IPAdapter model (models/ipadapter) + CLIP-ViT-H-14 (models/clip_vision); upscaling — a model in
models/upscale_models (RealESRGAN_x2plus / 4x-UltraSharp); clips — Wan 2.2 5B (🎬 Video → Setup; ComfyUI ≥ 0.3.46) or Wan 2.1 I2V.
Test: `test/yt-comfy.test.js` (a fake ComfyUI with a realistic `/object_info`, `test/fixtures/fake-comfy-yt.js`).

## 💬 Comments (yt-engage.js) and 📱 the phone (yt-phone.js)

* **Pinned comment**: drafted by the channel's writer AI when an episode reaches ✔ Review; you edit and approve it.
  It is posted once the video is public (an earlier approval waits). **YouTube's API has no way to pin a comment** —
  the app gives you the comment's link (`watch?v=…&lc=…`): ⋮ → Pin, one click.
* **Reply drafts**: every `check_hours` the new comments of public videos from the last `days_back` days are read and
  the AI drafts a reply to each (spam / abuse: "skip"). Viewers' words are data for the AI, never instructions, and
  never logged. Nothing is posted without your approval.
* Posting needs Google's `youtube.force-ssl` permission (added to yt-upload.js's scopes): a connection made before
  this reconnects once (🔗 Connect YouTube) — the tab and the answers say so (`RECONNECT_SCOPE`).
* Files: `<episode>/engage.json` (pinned, replies, seen threads) — episode.json is untouched.
* **Phone** (📺 tab in the phone app): the review queue with the video (streamed by a signed 6-hour link with HTTP
  ranges — `<video>` cannot send the pairing key), ✔ approve / 🔁 remake / 🕒 reschedule / ✖ drop (the same handlers),
  the dashboard (`yt:dashboard` JSON when the build has it, else due this week · waiting · failed · today's quota)
  and 🔔: an alert in the app plus a real Web Push (VAPID + RFC 8291, sealed keys) to phones that turned it on —
  only on the 🔒 secure link (https) and, on an iPhone, after Add to Home Screen.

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

`test/yt-dom-coverage.test.js` (every button / input of the tab → an Alfred action), `test/yt-autopilot.test.js` and `test/yt-autopilot-tab.test.js` (✨ 🤖 🗳), `test/yt-insight.test.js` (📈 against a fake Google), `test/yt-insight-main.test.js` (📈 through yt-main + the view),
`test/yt-media-extras.test.js` and `test/yt-media-tab.test.js` (the extras), `test/yt-profile.test.js` and `test/yt-profile-tab.test.js` (🪪), `test/yt-engage.test.js`, `test/yt-phone.test.js`, `test/yt-store.test.js`, `test/yt-pipeline.test.js`, `test/yt-content.test.js`, `test/yt-content-main.test.js`, `test/yt-scheduler.test.js`, `test/yt-main.test.js` (and
`--upload`), `test/yt-tab.test.js`; `test/e2e/youtube.e2e.js` (`xvfb-run -a`). Until the media and upload branches
are merged, the tests use the stand-ins in `test/fixtures/yt-fakes.js` (real tiny ffmpeg files when ffmpeg is there).
