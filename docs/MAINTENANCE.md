# Keeping AutoInjector working: the parts, their tests and their checks

AutoInjector is broad: three AI panes plus their lanes, Alfred, Akọwe, Images, Video, YouTube, Avatars, the phone app
and the 🎛️ Studio that runs a project through all of them. This page says, for every part, **where it lives**, **which
tests cover it**, **what its health check is** and **which module owns it**. When something breaks, start here.

Three layers keep the parts working:

1. **`npm run test:smoke`** (from `desktop-app/`): one fast check per part, under 3 minutes (about 10 s on a normal
   PC). Runs in CI on every push and pull request (`.github/workflows/smoke.yml`). Run it after any change.
   `node scripts/smoke.js --list` shows the checks, `--only=youtube,avatars` runs some.
2. **The full suites:** `npm test` (every unit test), `npm run test:e2e` (the real app in Electron under xvfb), Akọwe's
   `pytest` — CI runs them for changes in their folders (`desktop-app-tests.yml`, `akowe-tests.yml`).
3. **On the user's PC:** **❓ Help → 🩺 Studio health** (one ✅/⚠️/❌ list, each part's own check) and
   **❓ Help → 🧪 Prove it on my PC** (a tiny real project end to end, with a codes-only report —
   [REAL_PC_TEST.md](REAL_PC_TEST.md)). No CI can see a real logged-in ChatGPT / Claude / Gemini, a real GPU or a real
   YouTube channel; these two can.

Rules that hold for every part: fakes only in tests (never a real AI site, Google or a paid API); logs carry codes and
numbers only (no book text, prompts, keys or personal paths); every IPC channel is listed in
`desktop-app/alfred-app-actions.js` (an Alfred action or EXCLUDED with a reason) or `test/alfred-coverage.test.js`
fails; every file the app loads is in `package.json` → `build.files` or `test/build-files.test.js` fails.

## The parts

Paths are under `desktop-app/` unless they start with `akowe/` or `integrations/`. "Health row" is the row id in
🩺 Studio health and the existing status channel it comes from (`st-health.js` asks that channel; it never checks
anything itself).

| Part | Where it lives (owner module first) | Tests (unit · e2e) | Smoke check | Health row ← its own check |
|---|---|---|---|---|
| 🤖 **AI panes** (ChatGPT, Claude, Gemini as web pages) | `main.js` (panes, relay), `automation.js`, `selectors.js`, `pane-health.js`, `relay-policy.js`, `self-repair.js`, `site-errors.js`, `file-attach.js` | `pane-health`, `relay-policy`, `self-repair*`, `stale-selectors*`, `pane-fixes-main`, `test:browser` · `self-repair.e2e`, `pane-fixes.e2e` | `ai-panes` | `pane-<site>` ← `ease:checklist` (self-repair status) |
| 🔀 **AI lanes** (web page / API key / local) | `ai-lanes.js` (the lanes branch), `openai-client.js`, `secret-store.js` | `ai-lanes` (when merged), `secret-store`, `openai-client` | `ai-lanes`, `keys` | `lane-<who>` ← `lanes:status` (when the lanes module is in the app; else the pane rows) |
| 🎩 **Alfred** | `alfred.js`, `alfred-main.js`, `alfred-tools.js`, `alfred-app-actions.js`, `alfred-panel.js`, `llm-*.js`, `ollama-manager.js` | `alfred*`, `llm-*`, `alfred-coverage` (every IPC channel) · `alfred.e2e`, `llm-setup.e2e` | `alfred` | `alfred-ai` ← `ease:checklist` (llm-setup status) |
| 📖 **Akọwe link** (start, connect, run strip) | `akowe-server.js`, `akowe-bridge.js`, `akowe-run.js`, `akowe-reconnect.js`, `akowe-link-test.js` | `akowe-*` · `akowe-oneapp.e2e`, `akowe-reconnect.e2e`, `run-strip.e2e` | `akowe-link` | `akowe` ← `ease:checklist` (`akowe-server:status`) |
| 📖 **Akọwe itself** (the book writer, Python) | `akowe/akowe/` (`autobook.py`, `providers.py`, `server*.py`, …) | `akowe/tests/` (`pytest`), stress harness `akowe/tools/stress/` | `akowe` (`test_json_repair`, `test_kernel`) | `akowe`, `claude-code` ← `ease:checklist` |
| 🎨 **Images** (Stable Diffusion: Forge / A1111 / ComfyUI) | `sd-studio.js`, `sd-api.js`, `sd-backends.js`, `sd-runner.js`, `sd-installer.js`, `sd-errors.js`, `images-studio.js`, `image-judge*.js`, `chatgpt-image.js` | `sd-*`, `images-*`, `chatgpt-image`, `q3-sd` · `sd-images.e2e`, `images-judge.e2e`, `chatgpt-image.e2e` | `images` | `sd` ← `ease:checklist` (Images status); `selftest` ← `mediatest:status` |
| 🧩 **SD add-ons** (face keeping, cut-out) | `sd-addons.js` (installs), `av-look.js` (face methods), `av-clean.js` (cut-out) | `sd-addons*`, `av-look` | `avatars` | `sd-face` ← `av:capabilities`; `sd-cutout` ← `av:tools` |
| 🎬 **Video** (Wan on ComfyUI, FramePack, trailers) | `video-studio.js`, `video-api.js`, `video-provider.js`, `framepack.js`, `video-trailer.js`, `videos-*.js`, `media-selftest.js` | `video*`, `framepack*`, `media-selftest` · `video.e2e`, `trailer.e2e`, `framepack.e2e`, `media-selftest.e2e` | `video` | `video` ← `ease:checklist` (video status); `ffmpeg` ← `yt:status` |
| 🔊 **Voices** (read aloud, 🎤 talk) | `voice-provider.js`, `voice-read.js`, `voice-picker.js`, `voice-ui.js`, `integrations/voice/` | `voice-*`, `pytest integrations/voice` · `voice.e2e` | `voice` | `voice` ← `ease:checklist` (setup detect + voice status) |
| 📺 **YouTube** | `yt-main.js`, `yt-store.js`, `yt-pipeline.js`, `yt-upload.js`, `yt-book.js` (book → channel bridge), `yt-*.js` | `yt-*` · `youtube.e2e` | `youtube` | `youtube` ← `yt:status` (upload configured / connected) |
| 🧑‍🎨 **Avatars** | `av-main.js`, `av-store.js`, `av-look.js`, `av-plan.js`, `av-*.js` | `av-*` · `avatars.e2e` | `avatars` | `sd-face`, `sd-cutout` (above) |
| 📱 **Phone** | `phone-main.js`, `phone-server.js`, `phone-app.*`, `phone-av.js`, `phone-yt.js` | `phone`, `phone-pc`, `av-phone`, `yt-phone` · `phone.e2e` | `phone` | `phone` ← `phoneapp:status` |
| 🎬 **Studio** (one project through every part) | `st-store.js`, `st-flow.js`, `st-main.js` (the flow branch), `st-kinds.js` (the links branch) | `st-store`, `st-flow`, `st-kinds` · `studio.e2e` (when merged) | `studio` | — (it uses every row above) |
| 🩺 **Studio health + 🧪 proof kit** | `st-health.js`, `st-proof.js`, `st-proof-main.js`, `st-proof-ui.js` | `st-health`, `st-proof`, `st-proof-ui` | `health` | it is the list |
| ✅ **Ease of use** (checklist, Something's wrong?, tours, ❓ Help) | `ease.js`, `ease-main.js`, `ease-ui.js`, `health-watch.js` | `ease*`, `health-watch` · `ease.e2e` | `app` (real `main.js` under mock Electron), `health` | `watch` ← `health:status` |
| 📂 **Files** (the "stuff and thing" folder, logs) | `output-manager.js`, `content-home.js`, `folders.js`, `log-*.js` | `output-manager`, `content-home`, `folders`, `log-*`, `build-files` | `files` | `content`, `disk` ← `ease:checklist` |
| 🌉 **Service bridge** (127.0.0.1:8765) | `service-bridge.js`, `envelope.js` | `service-bridge`, `envelope` | — (in `npm test`) | — |

## When a part breaks

1. Run `npm run test:smoke`. The failing row names the part and its first failing lines.
2. Run that part's full tests (the "Tests" column), fix, then `npm test`.
3. If it only breaks on a real PC: ask for the **🧪 proof report** ([REAL_PC_TEST.md](REAL_PC_TEST.md)) — its step
   codes and the 🩺 row codes say which part and how (e.g. `episode failed NO_VIDEO_FILE`, `ffmpeg bad NO_FFMPEG`).
4. A website changed (an AI pane stops answering): self-repair and 🎯 Point at it come first; with the lanes module the
   request moves to the AI's next lane by itself. `node scripts/live-check.js` covers the other outside sites.

## Adding a new part

- New logic in its own files; small, local edits to `main.js`, `preload.js`, `controls.*`, `alfred-*.js`.
- Its IPC channels in `alfred-app-actions.js`; its files in `build.files`; its tests in `test:unit`.
- One fast check in `scripts/smoke.js` (`CHECKS`), a row in the table above.
- If it has a status: let `st-health.js` ask its status channel (one function that turns the answer into a row), so
  🩺 Studio health shows it — never a second check of the same thing.
