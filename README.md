# AutoInjector

AutoInjector is one desktop program that puts **ChatGPT, Claude and Gemini side by side** and lets them work
together. It uses the websites you are already signed in to — no API keys. Around those three AIs it adds a
book writer (**📖 Akọwe**), an assistant (**🎩 Alfred**), pictures (**🎨 Images**), video (**🎬 Video**), a
faceless YouTube channel maker (**📺 YouTube**) and characters that keep their face (**🧑‍🎨 Avatars**).

> 🧭 New here? **[How AutoInjector works](docs/HOW_IT_WORKS.md)** explains how all the parts fit together, in plain words.

> Automating these sites' web pages may be against their terms of service. AutoInjector only drives sessions
> where *you* are signed in, on *your* computer. Use it at your own discretion and risk.

> 📖 Using the app? The **[User guide](docs/USER_GUIDE.md)** explains it in plain words (also in the app: ❓ Help → 📖 User guide).

## What's new (December 2026)

- **🧑‍🎨 Avatars** — a new tab. Describe a character; ChatGPT, Claude and Gemini each pitch a full profile and vote
  (or merge the best of each). Pick their face once, then put them in any outfit, pose or place — the same person
  every time, with a same-person score on every picture. Send them into a book, make them a YouTube host, or use
  them in 🎨 Images and 🎬 Video. See [`desktop-app/AVATARS.md`](desktop-app/AVATARS.md).
- **📺 YouTube** — a new tab: a faceless, automated channel. Idea → script (the AIs) → voice → pictures / clips →
  assembled video → thumbnails → title and description → your review → upload and schedule, with 🎩 Alfred
  keeping the calendar. Extras: learn from your numbers, thumbnail A/B tests, fact checks with sources, series and
  playlists, Shorts from long videos, a brand kit, a recurring AI host, the book → channel bridge, translations,
  comment drafts, and phone control. Per-channel profiles and ComfyUI workflows built for you.
  **🤖 Autopilot** lets Alfred run a channel inside daily limits; **🗳 Round Table** only does what at least two of the
  three AIs agree on. Only you can switch either on. See [`desktop-app/YOUTUBE.md`](desktop-app/YOUTUBE.md).
- **📏 Prove quality** — a blind test of your books against reference books, so quality is measured, not claimed.
- **🎯 Reconnect** buttons in Akọwe's book windows: one per AI. A click brings you to that AI's pane and starts
  🔢 Do it for me with a number, so a broken AI is fixed in a minute without stopping the book.
- **Books that wait less** — a timed-out AI hands its job to another working AI, review decisions settle themselves
  when the AI reviewers agree, long prompts are trimmed to fit, and the ComfyUI launcher no longer crashes at start.

### Earlier (October 2026)

- **📖 Book Bible binder** — every character, place, world entry and chapter of your book on its own page:
  12 page templates, 7 looks picked by genre, ✨ Fill from the book, ⬇ PDF and ⬇ Word.
- **★ Story roles** — every character has a title (★ Main character, Villain, Mentor, Extra…). Each book has
  exactly one main character, and Akọwe keeps track of them even when a name is spelled differently.
- **🎬 FramePack** — a second video engine. It uses the FramePack you already have; nothing is downloaded.
- **🎞 Book trailers** — shots and title cards joined into one trailer, with optional music.
- **📦 Your models** — the "stuff and thing" folder now has one model folder per kind, named like Stability
  Matrix's. **🧩 Let ComfyUI use these models** points ComfyUI at them.
- **🧰 Tool servers (MCP)** — add outside tools (files, databases, web services) for Alfred to use.
- **🎩 Alfred** lives in a docked side panel (Ctrl/Cmd+Shift+A) with 8 big buttons and a one-button AI setup.
- **Claude's new page layout** (29 October) is read correctly. New buttons on the 🎯 card:
  **↺ Forget what I taught** and **📋 Copy page structure**.
- **Check-ins carry on** — after a quick check-in, an AI that was busy is asked to continue where it left off.
- **Akọwe**: ebook cover as a JPG, the map in the Word file, motion clips for items, places and magic,
  new characters from scratch, a quiet save every 10 minutes, and big books opened straight from a folder.

## Start it

You need [Node.js](https://nodejs.org/) (the LTS button) once. For Akọwe you also need
[Python 3.10 or newer](https://www.python.org/) (tick "Add python.exe to PATH").

1. Download the repo (green **Code** button → **Download ZIP**) and unzip it, or clone it.
2. Open the `desktop-app` folder and double-click:
   - **Windows:** [`desktop-app/run-windows.bat`](desktop-app/run-windows.bat)
   - **macOS:** [`desktop-app/run-mac.command`](desktop-app/run-mac.command) (right-click → **Open** the first time)
   - **Linux:** [`desktop-app/run-linux.sh`](desktop-app/run-linux.sh)
3. The first start installs what it needs (a minute or two). After that it opens in a few seconds.
4. Sign in to ChatGPT, Claude and Gemini inside their panes, once. They stay signed in.

**One app, one launcher:** Akọwe starts with AutoInjector and is already connected. You don't need
`akowe/run-akowe.bat` any more (it still works if you want Akọwe on its own).

Trying it for the first time with the real AIs? Follow [`docs/FIRST_REAL_TEST.md`](docs/FIRST_REAL_TEST.md).

## What it does

The window has six tabs at the top: **🤖 AutoInjector**, **📖 Akọwe**, **🎨 Images**, **🎬 Video**, **📺 YouTube**
and **🧑‍🎨 Avatars**.

### 🤖 Three AIs in one window

- ChatGPT, Claude and Gemini each get a live pane. You watch them answer.
- Send a message to one, some or all of them. Pass replies between them by hand or on autopilot.
- Every AI can address the others (`[TO: CLAUDE]`), so they can talk among themselves.
- One running transcript you can copy or download. House Rules, Roles, Prompt Library and Prompt Sequences
  help you steer the conversation.

### 📖 Akọwe — the book writer (its own tab)

- Akọwe turns an idea into a finished book: characters, places, plot, outline, chapters, then **PDF, EPUB and
  Word**. The three AIs do the writing; you approve.
- **⚡ Make a book for me** does the whole book in one go. One AI writes, a different one reviews.
- 🗂 Character Forge dossiers, 🎨 Cover, 🖼 Pictures, 🎞 Trailer, a 📊 book report and a 💾 books folder.
- Guide: [`akowe/README.md`](akowe/README.md).

### 📖 The Book Bible binder

- One binder for the whole book: cover, contents, at a glance, cast list, a page per character, relationship
  map, a page per place, magic systems, items, other world entries, the map, story plan, a page per chapter,
  rules & facts. That is **12 page templates**.
- **7 looks** (Classic, Fantasy, Science fiction, Noir case file, Romance, Horror, Playful). Akọwe picks one
  from the genre; **🎨 Look** changes it.
- **✨ Fill from the book** — the AI proposes the small facts that are missing. You approve each one.
- **⬇ PDF** and **⬇ Word**. Both are also saved in the book's folder, under `Book Bible/`.

### ★ Story roles and the main character

- Every character has a story role: ★ Main character, Second lead, Love interest, Villain, Henchman, Rival,
  Mentor, Sidekick, Ally, Family, Supporting character, Minor character or Extra.
- A book has exactly one ★ main character. Akọwe warns when none is set and asks before moving the ★.
- The outline and chapters always follow the main character.

### 🎩 Alfred — your assistant (off until you turn him on)

- Press **🎩 Alfred: Off** in the title bar. His panel docks on the right, on every tab.
  **Ctrl+Shift+A** (Cmd+Shift+A on a Mac) shows or hides it.
- **One-button AI setup:** ▶ Start Alfred, or ⚡ Set up (first time). It installs Ollama and a model that fits
  your PC, or uses what you already have.
- **8 big buttons:** 🧑 Make a character, 🎨 Make a picture, 🎬 Make a video, 🖼 Design a cover, 📖 My book,
  ✍ Continue / make my book, 🩺 Check everything, ❓ Everything I can do.
- Before he changes anything he shows an **"I will…"** card. Nothing happens until you press **✔ Do it**.
- Guide: [`docs/ALFRED.md`](docs/ALFRED.md).

### 🎨 Images

- Makes pictures with Stable Diffusion on your own PC: **Forge, A1111, SD.Next or ComfyUI** (also through
  Stability Matrix). It can find, start or install one for you.
- **🔒 Character locks** keep a character's face the same in every picture.
- **ChatGPT picture engine:** ChatGPT can draw too, in its own pane. Choose Stable Diffusion, ChatGPT or Auto.
- Guide: [`docs/STABLE_DIFFUSION_SETUP.md`](docs/STABLE_DIFFUSION_SETUP.md).

### 🎬 Video

- **Wan** on ComfyUI: text → video and picture → video. The models download inside the app.
- **FramePack:** uses the FramePack already on your PC (for example from Stability Matrix). No downloads.
- **🎞 Trailer:** several shots and title cards joined into one trailer (WebM, plus MP4 when ffmpeg is found).
- Details: [`docs/VIDEO_API.md`](docs/VIDEO_API.md).

### 📺 YouTube — a faceless channel, conducted by Alfred

- Make one or more channels, each with a profile: topic, audience, tone, format (Shorts or long videos), voice,
  picture style, host, key facts, sister channels, and a publishing schedule.
- Each episode goes idea → script → voice → pictures and clips → video → thumbnails → title and description, using
  the tools already in AutoInjector. It waits for you in a review queue (watch it, ✔ approve, ✏ edit, 🔁 remake a part).
- Uploads and scheduled publishing use your own Google account (you connect it once). Without that, everything is
  saved in the channel's folder for a manual upload. The "altered or synthetic content" label is on by default.
- 🎩 Alfred keeps the calendar and tells you when an episode is ready. **🤖 Autopilot** and **🗳 Round Table**
  let him run the channel himself, within daily limits, with every change in a log you can ↩ undo.
- Guide: [`desktop-app/YOUTUBE.md`](desktop-app/YOUTUBE.md).

### 🧑‍🎨 Avatars — characters that keep their face

- Type an idea; the three AIs each pitch a full character (looks, personality, background, wants and fears, how they
  talk) and vote or merge. Take any part from any pitch. Your own words are never overwritten.
- Pick the face once (front, three-quarter, side). Then change outfit, pose, place, expression, camera, lighting
  and style — every picture keeps the same person and gets a same-person score.
- It uses the strongest face-keeping method your Stable Diffusion has (InstantID, PuLID, IP-Adapter…) and tells you
  what to install for a better one. Your own photo only with the "this is me, or I have permission" tick.
- Use an avatar in a book (📖 Akọwe), as a YouTube host, or in 🎨 Images and 🎬 Video; animate a picture.
  Alfred and the 📱 phone app can do all of this too.
- More in Avatars: ⭐ update everywhere when a face changes, `.avatar` backups, history & undo, a consistency
  check, library tools (tags, collections, compare); model sheets, expression sheets and lookbooks, idle-time photo
  shoots, life stages (child → elder), group scenes, cut-out / upscale / crop; templates and 🎲 Surprise me, guided
  steps, "say it in plain words", drag & drop, interview your character; a voice, talking clips, Round Table picks,
  trading cards and short-story sparks that start a book in Akọwe.
- Guide: [`desktop-app/AVATARS.md`](desktop-app/AVATARS.md).

### 📱 Your phone

- Pair your phone once (press **📱 Phone** in the side panel and scan the code) and use it as a remote: the three AIs, your books,
  Alfred, the 📺 YouTube review queue and dashboard, and 🧑‍🎨 Avatars. See the [User guide](docs/USER_GUIDE.md#-your-phone).

### 📁 "stuff and thing" and 📦 Your models

- One folder, `stuff and thing`, inside the AutoInjector folder holds everything the app makes or downloads.
- Its `models/` folder has one subfolder per kind (checkpoints, LoRAs, VAEs, embeddings, ControlNet, upscalers,
  text encoders, FramePack…), named to match Stability Matrix's `Data\Models`.
- **⚙ More settings → 📁 Downloads & creations → 📦 Your models** shows what is in each folder.
  **🧩 Let ComfyUI use these models** lets ComfyUI read them too.

### 🧰 Tool servers (MCP)

- Add an outside tool server (a program or a web address) in **🎩 Butler → ⚙ More settings → 🧰 Tools**.
- Alfred can then use its tools. Every use shows an "I will" card first.

### 🔧 AIs that repair themselves

- AutoInjector sends each AI a tiny **check-in** now and then. If an AI stops answering, it tries to fix itself.
- If it can't, it tells you once. **🎯 Point at it** or **🔢 Do it for me with a number** teach it again.
- After a check-in, an AI that was in the middle of something is asked to **carry on where it left off**.

## Where things are saved

| What | Where |
|---|---|
| Pictures, videos, trailers, downloaded models | `stuff and thing/` inside the AutoInjector folder (`images/`, `videos/`, `models/`) |
| Your books (one folder each) | `Documents\Akowe Books\` — change it in Akọwe → Settings → 📁 Where books are saved |
| Akọwe's projects and settings | `%LOCALAPPDATA%\Akowe` (Windows), `~/.local/share/akowe` (elsewhere) |
| YouTube channels and episodes, avatars | the app's data folder: `youtube/` and `avatars/` (one folder per channel / avatar) |
| AutoInjector's transcript and settings | `%APPDATA%\autoinjector-desktop\` (Windows) |

## More to read

- [`desktop-app/README.md`](desktop-app/README.md) — the full AutoInjector guide.
- [`akowe/README.md`](akowe/README.md) — the full Akọwe guide.
- [`docs/ALFRED.md`](docs/ALFRED.md) — Alfred, his AI and tool servers.
- [`docs/STABLE_DIFFUSION_SETUP.md`](docs/STABLE_DIFFUSION_SETUP.md) — set up pictures on Windows.
- [`docs/VIDEO_API.md`](docs/VIDEO_API.md) — video, trailers and FramePack.
- [`desktop-app/YOUTUBE.md`](desktop-app/YOUTUBE.md) — the 📺 YouTube tab, Autopilot and Round Table.
- [`desktop-app/AVATARS.md`](desktop-app/AVATARS.md) — the 🧑‍🎨 Avatars tab.
- [`docs/WAITING_LIST.md`](docs/WAITING_LIST.md) — what's planned next.
- [`docs/CHARACTER_FORGE.md`](docs/CHARACTER_FORGE.md), [`docs/COVERS.md`](docs/COVERS.md),
  [`docs/PICTURES.md`](docs/PICTURES.md) — dossiers, covers and pictures in books.
- [`docs/FIRST_REAL_TEST.md`](docs/FIRST_REAL_TEST.md) — the first test with the real AIs.
- [`docs/AKOWE_IMPROVEMENT_PLAN.md`](docs/AKOWE_IMPROVEMENT_PLAN.md) — what is done and what is next.
- [`desktop-app/SERVICE_BRIDGE.md`](desktop-app/SERVICE_BRIDGE.md) — the local service other programs can call.
- [`docs/AKOWE_AUTOINJECTOR_BRIDGE.md`](docs/AKOWE_AUTOINJECTOR_BRIDGE.md) — how Akọwe talks to the AIs.

## Other ways to run it

**Chrome extension** ([`AutoInjector/extension/`](AutoInjector/extension/)): an older, simpler version with a
fixed turn order. Open `chrome://extensions`, turn on **Developer mode**, **Load unpacked** and pick that folder.
Then click the AutoInjector icon → **Open AI Roundtable**. Sign in to the three sites in normal tabs first.

**Android:** phones can't run the desktop app. Install [Kiwi Browser](https://kiwibrowser.com/) and load the
same extension folder there (Extensions → Developer mode → Load unpacked).

**Fake OpenAI bridge** ([`AutoInjector/server/`](AutoInjector/server/)): a local server that lets an
OpenAI-style program talk to the ChatGPT web page. Start it with `start_server.bat`. It only works with the
extension.
