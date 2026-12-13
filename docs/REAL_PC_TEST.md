# 🧪 Prove it on my PC — the real-PC test

The automatic tests use fakes for the AI sites, Stable Diffusion, the video engine and YouTube. They cannot see your
real logged-in AIs, your GPU or your YouTube channel. This checklist — and the **🧪 Prove it on my PC** button that does
most of it for you — proves the newest parts (the Studio, YouTube, Avatars) on **your** PC, and gives you a short
report to send back if something fails.

The report has **codes, counts and seconds only**: no story text, no prompts, no keys, no file paths. You can open it
and read every line before you send it.

## Before you start (about 10 minutes)

- [ ] AutoInjector is updated and open.
- [ ] **❓ Help → 🩺 Studio health** shows no ❌ in the parts you want to prove. Each ⚠️ / ❌ row has its one thing to
      do (a button). Optional parts (voice, phone, YouTube connection) may stay ⚠️.
- [ ] Signed in to ChatGPT, Claude and Gemini in their panes (or their API / local lanes are on).
- [ ] 📖 Akọwe is running (its tab shows the start page).
- [ ] 🎨 Stable Diffusion (ComfyUI or Forge) is connected, with a picture model.
- [ ] 🎬 The video engine is ready (Wan on ComfyUI or FramePack) — the 🎬 Video tab says "Ready".
- [ ] ffmpeg is found (🩺 Studio health → 🎞 ffmpeg ✅).
- [ ] Optional: 📺 YouTube connected — only if you want to try the upload too.
- [ ] Nothing else big is running (a book, a picture batch, a video). Plug a laptop in.

## Run it (30–90 minutes, mostly waiting)

1. **❓ Help → 🧪 Prove it on my PC.**
2. Keep all six steps ticked (untick one only to skip it):

   | Step | What it makes, through the part's own controls | Passes when |
   |---|---|---|
   | 🩺 Check every part | the 🩺 Studio health list | it answers (its ⚠️ / ❌ are recorded, not a failure) |
   | 📖 A 1-chapter story | a new short story in Akọwe ("The Lighthouse Cat (proof run)"), written by ⚡ Make a book for me | the run ends **done** |
   | 🧑‍🎨 An avatar | "Saffron (proof run)", a ginger cat, with one reference picture | the avatar is saved and has its reference |
   | 🎨 3 pictures | three pictures of the avatar in three places | 3 of 3 made |
   | 🎬 A 10-second clip | the first picture brought to life (or a clip from words when there is no picture) | a clip file of about 10 s |
   | 📺 A YouTube episode | an episode on the "🧪 Proof run" channel, made **from chapter 1 of the story** (the book → YouTube bridge) — voice, visuals, video, thumbnail, metadata | it reaches **Review** with its video file |

3. **⬆ Upload:** leave it **unticked** unless you want to test the upload. Ticked, the episode is uploaded to your
   connected channel **as private** (only you can see it). Unticked, nothing is posted anywhere — the episode waits in
   📺 YouTube → Review, and you can delete it there.
4. Press **▶ Start the proof run.** Each step shows ⏳ while it works, then ✅ / ❌ / ⏭ with its seconds and a code. You
   can use the PC meanwhile, but leave AutoInjector open. **⏹ Stop** asks the working part to stop and skips the rest.
5. When it ends, the report appears. Press **📤 Save report**. It is saved as `proof-report-<time>.txt` in the logs
   folder ("stuff and thing" → `logs`); **📂 Show it** opens that folder.
6. Send that file back. That is all that is needed.

## Reading the result yourself

- ✅ **done** — the step worked on this PC.
- ⏭ **skipped** — `NOT_CHOSEN` (you unticked it), `NOT_TICKED` (upload), `NEEDS_AVATAR` / `NEEDS_EPISODE` (an earlier
  step it needs failed), `STOPPED` (you pressed ⏹).
- ❌ **failed** — the code says why, in the part's own words. Common ones:

  | Code | Means | Try |
  |---|---|---|
  | `AKOWE_DOWN` | Akọwe is not running | 📖 Akọwe tab → start it |
  | `AKOWE_BUSY` | another book is being written | wait for it, then run again |
  | `RUN_NEEDS_YOU_…` | the story run paused for your decision | answer it in Akọwe, run again |
  | `SD_NOT_CONNECTED` | no Stable Diffusion app is connected | 🎨 Images → connect / start it |
  | `NO_LOOK`, `NOT_SET_UP` | the Avatars part could not draw | 🎨 Images → 🧩 Add-ons; 🩺 Studio health |
  | `CLIP_FAILED`, `NO_ENGINE` … | the video engine could not make the clip | 🎬 Video → 🩺 Test pictures & video |
  | `NO_VIDEO_FILE`, `EPISODE_FAILED` | the episode was not assembled | 🩺 → 🎞 ffmpeg; 📺 YouTube → the episode's errors |
  | `NOT_CONNECTED_SAVED_FOR_MANUAL` | upload ticked, YouTube not connected: saved for a manual upload | 📺 YouTube → 🔗 Connect |
  | `TIMEOUT` | the step took longer than its limit (story 60 min, clip 40 min, episode 60 min) | a slower PC: run that part alone from its tab |

## The checklist by hand (what the button cannot see)

Tick these while or after the run:

- [ ] The three AI panes stayed signed in the whole time (no "are you a human?" check).
- [ ] The story opens in 📖 Akọwe and reads like one chapter.
- [ ] The avatar's three pictures look like the same cat.
- [ ] The clip plays and moves (not a still).
- [ ] The episode plays in 📺 YouTube → Review with voice, pictures and the thumbnail.
- [ ] If you ticked upload: the video is on your channel as **Private**.
- [ ] 📱 Optional: the phone app shows the episode / the Studio while it runs.
- [ ] Nothing was posted that you did not ask for.

Write any "no" next to the report when you send it. Afterwards you can delete the proof run's book (📖 Akọwe), avatar
(🧑‍🎨 Avatars) and channel (📺 YouTube → Channels) — or keep them as a demo.

## For developers

The kit is `desktop-app/st-proof.js` (the steps, the report and its codes-only guard), `st-health.js` (the health
list), `st-proof-main.js` (IPC `st:health`, `st:proof-run`, `st:proof-report`) and `st-proof-ui.js` (❓ Help and the
mount points the 🎛️ Studio tab uses). Each step calls an existing part through its IPC handler (`av:save`,
`av:refs-make`, `av:render`, `video:animate`, `yt:channel-save`, `yt:book-make`, `yt:approve`) or Akọwe's own API
(`/api/projects`, `/api/autobook`) — no new pipelines. The report is JSON at the end of the text file:

```json
{"kind":"autoinjector-proof-report","v":1,"made_at":"…","app":{"version":"…"},"pc":{"platform":"win32","arch":"x64","os_major":10,"cpus":16,"ram_gb":32},
 "state":"done","upload_ticked":false,"seconds":2710,
 "steps":[{"id":"story","state":"done","code":"OK","seconds":1520,"counts":{"polls":300,"steps_done":9,"steps_total":9}}, …],
 "health":{"counts":{"ok":14,"warn":4,"bad":0},"rows":[{"id":"ffmpeg","status":"ok","code":"OK"}, …]}}
```

`assertCodesOnly()` refuses the report if any string in it is not a short code, so text or a path cannot slip in.
See [MAINTENANCE.md](MAINTENANCE.md) for every part's tests and health check.
