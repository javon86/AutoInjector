# AutoInjector

AutoInjector is one desktop program that puts **ChatGPT, Claude and Gemini side by side** and lets them work
together. It uses the websites you are already signed in to, so you need no API keys and get no API bills. Around
those three AIs it adds a book writer (**📖 Akọwe**), an assistant (**🎩 Alfred**), pictures (**🎨 Images**), video
(**🎬 Video**), a faceless YouTube channel maker (**📺 YouTube**) and characters that keep their face
(**🧑‍🎨 Avatars**). Everything runs on your own computer.

> ⚠️ Automating these sites' web pages may be against their terms of service. AutoInjector only drives sessions
> where *you* are signed in, on *your* computer. Use it at your own discretion and risk.

**This README is the one complete guide.** Part 1 is for people using the app, in plain words. Part 2 is the
technical part: how it is built, the APIs, the tests and the installers. Some topics also have a detailed guide of
their own; this page links to them where they help.

## Contents

**Part 1 — Using AutoInjector**

1. [What it is](#1-what-it-is)
2. [What's new](#2-whats-new)
3. [Install and start](#3-install-and-start)
4. [The window at a glance](#4-the-window-at-a-glance)
5. [🤖 AutoInjector: three AIs in one window](#5--autoinjector-three-ais-in-one-window)
6. [AIs that repair themselves](#6-ais-that-repair-themselves)
7. [Checking that it works: diagnostics](#7-checking-that-it-works-diagnostics)
8. [📖 Akọwe: the book writer](#8--akọwe-the-book-writer)
9. [🎨 Images](#9--images)
10. [🎬 Video](#10--video)
11. [📺 YouTube](#11--youtube)
12. [🧑‍🎨 Avatars](#12--avatars)
    - [🎛️ Studio: one idea → everything](#12b--studio-one-idea--everything)
13. [🎩 Alfred, your assistant](#13--alfred-your-assistant)
14. [📱 Your phone](#14--your-phone)
15. [🎤 Voice and the microphone](#15--voice-and-the-microphone)
16. [📁 Where things are saved](#16--where-things-are-saved)
17. [Troubleshooting](#17-troubleshooting)

**Part 2 — Technical details**

18. [How the parts fit together](#18-how-the-parts-fit-together)
19. [The service bridge and other APIs](#19-the-service-bridge-and-other-apis)
20. [Integrations: Open Interpreter, PersonalJarvis, voice](#20-integrations-open-interpreter-personaljarvis-voice)
21. [How the desktop app is built](#21-how-the-desktop-app-is-built)
22. [Akọwe for developers](#22-akọwe-for-developers)
23. [Testing](#23-testing)
24. [Building installers](#24-building-installers)
25. [Other ways to run it](#25-other-ways-to-run-it)
26. [Claude Code skills (for developers)](#26-claude-code-skills-for-developers)
27. [What's next](#27-whats-next)
28. [Project layout](#28-project-layout)
29. [All the detailed guides](#29-all-the-detailed-guides)

---

# Part 1 — Using AutoInjector

## 1. What it is

AutoInjector is one window on your PC. Inside it, ChatGPT, Claude and Gemini each run in their own pane: these are
the real websites, signed in with your own subscriptions. AutoInjector types into those panes and reads the replies,
just as you would, and can pass the replies from one AI to another so they talk among themselves.

Next to the AIs sits **Akọwe** (Yoruba for *scribe*), the book writer. It turns an idea into a finished book —
characters, places, plot, outline, chapters, checks — and exports **PDF, EPUB and Word**. Akọwe is a small Python
program that AutoInjector starts for you and shows in its 📖 Akọwe tab. When Akọwe needs an AI, it asks AutoInjector
through a private connection called **the bridge**.

AutoInjector also drives a picture program on your own graphics card (Forge, A1111, SD.Next or ComfyUI, or
ChatGPT's own image maker), **FramePack** or **Wan** for video, a YouTube channel maker and an avatar studio.
**🎩 Alfred** is an assistant who can press the app's buttons for you; he thinks with a local AI (Ollama), an AI you
connect with a key, or one of the web panes. You can use most of it from your **📱 phone**, and talk to the AIs with
the **🎤 microphone**.

For the whole picture in plain words, with diagrams, read **[How AutoInjector works](docs/HOW_IT_WORKS.md)**. The
in-app **❓ Help → 📖 User guide** opens the [user guide](docs/USER_GUIDE.md), a writer's walk-through.

## 2. What's new

**December 2026**

- **🎛️ Studio** — a new tab, first in the row. Describe one idea; pick a template or let the AIs plan it; the Studio
  runs the steps across Akọwe, 🎨 Images, 🎬 Video, 🧑‍🎨 Avatars and 📺 YouTube by itself, waits for you where you
  said so (uploads always ask first), and keeps everything it made in one asset library. See [§12b](#12b--studio-one-idea--everything).
- **🔀 AI lanes** — never stuck on one website. Each AI can answer through its web page, its official API (your own
  key) or Alfred's local model, in the order you choose; when a page breaks or changes, the request moves to the next
  lane by itself and tells you, and comes back when the page works again. **Official only** skips web-page automation.
  See [§6](#6-ais-that-repair-themselves).
- **🩺 Studio health** and **🧪 Prove it on my PC** — one ✅/⚠️/❌ page for every part with the one thing to do, and a
  guided tiny real project end to end that saves a codes-only report to send back. In ❓ Help and the 🎛️ Studio tab.
  See [§7](#7-checking-that-it-works-diagnostics) and [docs/REAL_PC_TEST.md](docs/REAL_PC_TEST.md).
- **🧑‍🎨 Avatars** — a new tab. Describe a character; ChatGPT, Claude and Gemini each pitch a full profile and vote
  (or merge the best of each). Pick their face once, then put them in any outfit, pose or place — the same person
  every time, with a same-person score on every picture. Plus 22 extras (backups, history & undo, model sheets,
  photo shoots, life stages, group scenes, a voice, talking clips, trading cards, story sparks…). See
  [§12](#12--avatars).
- **📺 YouTube** — a new tab: a faceless, automated channel. Idea → script → voice → pictures / clips → video →
  thumbnails → title and description → your review → upload and schedule. 19 extras, per-channel profiles, ComfyUI
  workflows built for you, **🤖 Autopilot** and **🗳 Round Table** (only what two of the three AIs agree on). See
  [§11](#11--youtube).
- **📏 Prove quality** — a blind test of your book against human-written reference stories, so quality is measured,
  not claimed.
- **🎯 Reconnect** buttons in Akọwe's book windows: one per AI. A click takes you to that AI's pane and starts
  🔢 Do it for me with a number, so a broken AI is fixed in a minute without stopping the book.
- **Books that wait less** — a timed-out AI hands its job to another working AI, review decisions settle themselves
  when the AI reviewers agree, long prompts are trimmed to fit, and the ComfyUI launcher no longer crashes at start.

**October 2026**

- **📖 Book Bible binder** (12 page templates, 7 looks), **★ Story roles** (exactly one main character per book),
  **🎞 Book trailers**, the **⬇ ebook cover JPG** and the map in the Word file, **🎬 motion clips** for items, places
  and magic, **＋ New character** from scratch, a quiet save every 10 minutes and big books opened from a folder.
- **🎬 FramePack** as a second video engine (it uses the FramePack you already have; nothing is downloaded).
- **📦 Your models**: one model folder per kind in "stuff and thing", named like Stability Matrix's, and
  **🧩 Let ComfyUI use these models**.
- **🧰 Tool servers (MCP)** for Alfred, and **🎩 Alfred** in one docked side panel (Ctrl/Cmd+Shift+A) with 8 big
  buttons and a one-button AI setup.
- **Claude's new page layout** (29 October) is read correctly; the 🎯 card has **↺ Forget what I taught** and
  **📋 Copy page structure**. After a check-in, an AI that was busy is asked to carry on where it left off.
- **One app, one launcher**: start AutoInjector and Akọwe starts with it, already connected. Akọwe was called
  BookForge until 25 October 2026 (see [Renamed from BookForge](#renamed-from-bookforge)).

For the full history of what changed and when, see [`docs/PROJECT_HISTORY.md`](docs/PROJECT_HISTORY.md).

## 3. Install and start

### What you need (once)

- **[Node.js](https://nodejs.org/)** — press the **LTS** button and keep the default options. This is what runs the
  app; there is no separate installer and no app store.
- **[Python 3.10 or newer](https://www.python.org/)** — for Akọwe, the book writer. On Windows tick
  **"Add python.exe to PATH"** when you install it. Without Python everything else still works; the 📖 Akọwe tab
  says what to install.
- A **Windows, macOS or Linux** desktop. Phones cannot run the desktop app (but see [§14 Your phone](#14--your-phone)
  and [Android](#android)).

### Start it

1. Get the code: on the GitHub page press the green **Code** button → **Download ZIP** and unzip it anywhere, or
   `git clone` it.
2. Open the `desktop-app` folder and double-click the launcher for your system:
   - **Windows:** [`desktop-app/run-windows.bat`](desktop-app/run-windows.bat)
   - **macOS:** [`desktop-app/run-mac.command`](desktop-app/run-mac.command) — the first time macOS warns about an
     "unidentified developer": right-click the file → **Open** → **Open**.
   - **Linux:** [`desktop-app/run-linux.sh`](desktop-app/run-linux.sh) — in a terminal in that folder run
     `./run-linux.sh` (or double-click it if your file manager runs `.sh` files).
3. The first start opens a terminal window and installs what it needs (a minute or two, once). After that the app
   opens in a few seconds.
4. **Sign in** to ChatGPT, Claude and Gemini inside their panes, once. Each site gets its own private, lasting
   session, so they stay signed in across restarts.

Nothing is installed system-wide: everything lives inside the `desktop-app` folder (in `node_modules`), so deleting
the folder removes it cleanly.

**macOS Gatekeeper:** if double-clicking `run-mac.command` does nothing or says the file is damaged, open Terminal in
the `desktop-app` folder and run `xattr -d com.apple.quarantine run-mac.command`, then double-click it again.

**From the terminal** (if you prefer):

```bash
cd desktop-app
npm install
npm start
```

### Akọwe starts with it

**One app, one launcher.** Starting AutoInjector also starts Akọwe, signed in and already connected to the three
AIs; it shows in the **📖 Akọwe** tab. You don't need a second launcher. (The setting **Start with AutoInjector** in
the 📖 Akọwe panel is on by default.) The first time, AutoInjector makes Akọwe's own Python environment and installs
its one dependency (it needs the internet once).

**Akọwe on its own** (optional): double-click [`akowe/run-akowe.bat`](akowe/run-akowe.bat) on Windows or run
`./run-akowe.sh` on macOS/Linux. If Python 3.10+ is missing the window says so and opens python.org. The first start
makes Akọwe's environment (`%LOCALAPPDATA%\Akowe\venv`) and your browser opens the workspace. If port 8780 is busy
Akọwe takes the next free one; if Akọwe is already running it just opens it again. Keep the window open while you
work and close it to stop. `create-shortcut.bat` puts an **Akọwe** shortcut on your Desktop. By hand:
`python -m pip install -r requirements.txt`, then `python -m akowe` (options `--port 8780`, `--data-dir PATH`,
`--no-browser`). If AutoInjector already runs an Akọwe, it uses that one instead of starting a second.

### The first start: setup checklist and tours

- **✅ Setup checklist** opens the first time. It shows ✅ or ❌ for everything the app can use, with a **Fix it**
  button for each. *Needed for books:* signed in to the three AIs, Akọwe running, the content folder ("stuff and
  thing") chosen, enough free disk space. *Optional extras* (⚪ when not set up — nothing is broken): Alfred's AI
  (Ollama and a model), the voice engine, Stable Diffusion, the video engine and the Claude Code helpers. It opens by
  itself on later starts only while something needed is ❌; **❓ Help → ✅ Setup checklist** opens it any time.
- **🧭 Guided tours**: the first time you open each main page (🎛️ Studio, 🤖 AutoInjector, 📖 Akọwe, 🎨 Images,
  🎬 Video, 📺 YouTube, 🧑‍🎨 Avatars and Alfred's panel) a short tour points at the important parts.
  **❓ Help → 🧭 Replay tours** shows them again. Akọwe's My books page has its own tour (Akọwe → ❓ Help).
- Trying it for the first time with the real AIs? Follow [`docs/FIRST_REAL_TEST.md`](docs/FIRST_REAL_TEST.md).

### Updating the app

1. Close AutoInjector (if a book is being written, let it finish or pause it first).
2. Pull the newest version: in **GitHub Desktop** choose the AutoInjector repository, **Fetch origin**, then
   **Pull origin** (or `git pull` in a terminal).
3. Start `desktop-app/run-windows.bat` (or your system's launcher) again. It installs anything new by itself.

Your books, settings, sign-ins and the "stuff and thing" folder are kept when you update.

## 4. The window at a glance

The window opens on **🏠 Home**: what the app does, **"What would you like to do?"** cards that open the right tab
(each says whether that part is ready), what is still needed to get set up, and help. Untick **"Show this page when
AutoInjector starts"** to start where you left off instead.

There are **eight tabs** at the top: **🏠 Home**, **💬 Chat** (the three AIs — it used to be called "AutoInjector"),
**📖 Books** (Akọwe, your books), **🎨 Pictures**, **🎬 Videos** (clips and trailers), **📺 YouTube** (channels),
**🧑‍🎨 Characters** (your avatars) and **🎛️ Studio** (one idea → everything, see [§12b](#12b--studio-one-idea--everything)).
Rarely needed things are folded away, never removed: **⋯ More tools** and **⌨ Terminal** on 💬 Chat, **⋯ More** at the
end of a busy row of views, and **🧰 Advanced picture settings** on 🎨 Pictures.

The top bar also has:

- **🎤** — talk to the AIs (see [§15](#15--voice-and-the-microphone)).
- **💾 Save session / 📂 Open session** — come back to exactly where you were (see [below](#-save-state---load-state)).
- **❓ Help** — ✅ Setup checklist, 🩺 Something's wrong?, 📖 User guide, 🧭 Replay tours, **ℹ About** (the app's
  version, build and branch, Electron and Node — the same as the window's Help → About AutoInjector), and the Studio's
  🩺 Studio health and 🧪 Prove it.
- **🎩 Alfred: Off / On** — the assistant's switch (see [§13](#13--alfred-your-assistant)).
- While a book is being written, a **⏳ run line** ("⏳ 1 h 40 m left · ~11:05 · 12/19"); hover it for more, click it
  to open the run.

## 5. 🤖 AutoInjector: three AIs in one window

### The panes and the User Panel

Each AI gets one column: a compact control strip on top (zoom, status light, last reply, Forward / Auto / Regenerate
buttons) with its live browser pane right below. Above the columns is the **User Panel**, the one strip that never
folds away:

- **Compose** — type a message and press **→ ChatGPT**, **→ Claude**, **→ Gemini** or **→ All**. This is also how you
  step in at any time, whatever is running. It warns you when a message is long enough that a site might choke on it.
- **Participants (Active)** — untick an AI to leave it out of Auto and "All"; its pane folds away too.
- **💬 Messages to you** — every reply an AI addresses to you (or leaves untagged) lands here, with a count; the three
  newest show inline, **see all →** opens the full list.
- **🎭 Roles** — give each AI an optional persona (Project Manager, Detective, Research Analyst, Editor, Skeptical
  Engineer, Strategist, Devil's Advocate, Fact-Checker, Summarizer, or your own). It is put in front of every message
  to that AI, however it is sent. Picking a preset only fills the box; **Apply** sets it, **Clear** removes it. A role
  shapes *what* an AI says, never *who* it talks to.
- **📎 Attach** — pick a real file (picture, PDF, text, anything), preview it in its own window, highlight parts as a
  note to yourself (highlights are never sent), tick which AIs get it and press **Send**. The real file lands in each
  AI's chat as an upload, exactly as if you had dragged it there.
- **🧵 Sequence** — build a numbered list of prompts, each aimed at one AI or **All**. **Run Sequence** sends step 1,
  waits for that AI's real reply (for **All**, the first reply), then sends step 2, and so on. A run that can't
  deliver a step stops at once and says why.
- **🎨 Images / 🎬 Video** buttons open those tabs; **🔬 Feature Test** checks every feature (see
  [§7](#7-checking-that-it-works-diagnostics)).
- **⌨ Terminal** — a real command prompt on your PC (cmd.exe on Windows, `sh`/`bash` elsewhere) in the third zone of
  the User Panel: one lasting session (`cd` sticks), ↑ / ↓ history, **■ Stop** ends the whole command. You can also type
  a command in Compose and press Enter (sentences don't run on Enter; Ctrl+Enter forces). **📤 Send output** shares
  your last command and its output with an AI. Full-screen programs (vim, htop) don't work, and a command still
  running after 2 minutes is reported as timed out.

When a reply finishes, a soft chime plays, the column's preview updates and the reply goes into the transcript. While
an AI is busy its light pulses amber; when one AI sends something to another, the receiver's column glows briefly so
you can follow who is talking to whom. Forwarded replies are always labelled (`[ChatGPT says] …`). **⟳** reloads a
pane, **🆕 New Chat** starts a fresh chat in all three, and **－ / ＋** zooms the real page in a pane (40–200 %).

### How the AIs talk to each other (the relay)

Every reply is wrapped in a two-tag **envelope**. It starts with a routing tag on its own line — `[TO: CHATGPT]`,
`[TO: CLAUDE]`, `[TO: GEMINI]`, `[TO: ALL]`, `[TO: USER]` or `[TO: NONE]` — and ends with the sender's own tag,
`[FROM: CHATGPT]`, `[FROM: CLAUDE]` or `[FROM: GEMINI]`. This is called **Roundtable v2** and it is always on; there is
nothing to start.

- **`[FROM: X]` is the "finished" signal.** The reply is captured the moment it appears. A reply that ends without
  it is treated as lost: the AI is asked (at most twice in a row) to send it again with the envelope.
- AutoInjector removes both tags before showing a reply, then routes it: `[TO: CLAUDE]` goes to Claude only (shown to
  you with a small "→ Claude" badge); `[TO: ALL]` goes to both other AIs ("→ Everyone"); `[TO: USER]` stays with you
  and lands in 💬 Messages to you; `[TO: NONE]` ("nothing to add") is hidden. A reply with no `[TO:]` tag is treated
  as meant for you, and the AI gets one reminder with the full how-to-talk guide.
- Each AI is taught these rules automatically, once per start, the moment its pane first loads. The same text is in
  the Prompt Library as **"System Prompt (How Routing Works)"** if you need to send it again.
- **Every message starts with a number**, `[MSG #n]`. A send only counts when that number shows up in the chat; a
  retry first checks whether the last try already landed, so a slow page never gets the same message twice.
- **Hop limit:** after 30 automatic hand-offs in a row, relaying pauses until you send something, press Auto, or press
  **🛑 Stop AIs Talking** (which stops every relay at once).
- **Busy AIs:** a message for an AI that is still writing waits for it to finish (up to 5 minutes) instead of failing.
- **Usage limits:** a reply that looks like a usage-limit notice ("try again later") is shown, marked ⚠ USAGE LIMIT,
  but never passed on.

**By hand or on autopilot.** Each column has **Forward**, **Auto → X**, **Auto → Both** and **↻ Regenerate** — always
visible and always clickable. The global **Auto** forwards every reply between all Active AIs (a three-way
conversation); **Pause** halts forwarding but keeps your choices; **Stop** halts it and unticks everyone. A reply's
own `[TO:]` tag always wins over Auto for the AI it names, so nobody gets the same message twice; `[TO: USER]` stays
with you even under Auto.

### House Rules: structured conversations

House Rules (in the Global area) lay a format over the conversation. Pick one, type the topic in Compose and press
**Start**; it runs by itself until **Stop**. While a format runs, tag routing is paused; it comes back by itself when
you stop. Your Forward / Auto buttons keep working the whole time.

| Format | What happens |
|---|---|
| **Who Wants to Speak?** | Each round every AI says YES or NO; only those with something to add speak, and the points are recapped to everyone. |
| **Debate** | A shuffled, fixed speaking order; each speaker answers the one before. Runs for the **Rounds** you set (0 = until Stop). |
| **Free-for-All** | Everyone hears the topic and can jump in on anyone, until you stop it. |
| **Devil & Angel** *(all 3)* | One AI states the goal, one attacks it, one defends it; Devil and Angel never see each other. |
| **Chargeback** *(all 3 + Rounds)* | Two AIs argue opposite sides; the third is a silent Referee who gives a verdict (🏆) at the end. |
| **Brainstorm** | Everyone builds on each other's ideas; **Wrap Up** asks one AI for the final plan (✅). |
| **Rotation** *(all 3)* | Fixed ChatGPT → Claude → Gemini cycle; the AI not yet on turn just gets a silent "stay caught up" update. |
| **Blind Round** *(all 3)* | All three answer the same question without seeing the others; then each sees the other two answers. Ends by itself. |

Roles a format gives out (Devil, Referee…) show as a badge next to the AI's name. A usage-limit reply during a
format pauses the run so you can Resume once the limit clears. The same formats can be started from other programs
as a "Council" (see [§19](#19-the-service-bridge-and-other-apis)).

### The Prompt Library

Saved, reusable prompts, fired with one click: a dropdown plus **Send / + New / Edit / Delete**. **+ New** and **Edit**
open a small window with a name and one text box per AI (a blank box skips that AI; **→ All** copies one draft into
all three). It ships with **System Test** (a one-click check that messages between the AIs arrive) and **System Prompt
(How Routing Works)**.

### The transcript

One running transcript of everything, next to the **Activity / Troubleshooting** log. **📌** pins a turn; **Copy
Transcript** and **Download .md** save it (pinned turns are marked). The transcript keeps the newest 1,000 turns.

### Making room: folding things away

Nothing closes or resets when you fold it:

- **An AI's column:** **⌄** in its header folds it into a short bar (the AI keeps working; folded panes are moved off
  screen rather than shrunk to nothing, so the browser never pauses them).
- **Global, House Rules and Prompt Library:** **⌄** moves each into a row of small tabs at the top; click a tab to
  bring it back. The User Panel never folds.
- **The Transcript / Activity panel** and **the whole window** (a ⌄ in the thin title bar) fold too.

### 💾 Save state / 📂 Load state

- **💾 Save state** (top bar): type a name (*Salt Keeper ch 12*) and press **💾 Save**. AutoInjector remembers the
  chat each AI is on, a copy of their recent replies, the Compose box, which AIs are Active, the open tab, pane sizes,
  folded panels, the window size, who forwards to whom, the roles, your 🧵 sequence and the 📖 book that was open.
- **📂 Load state** lists your saves; **📂 Load** sends all three AIs back to their saved chats at once and puts
  everything else back. A loaded 🧵 sequence waits until you press Run.
- If a chat is gone (deleted, signed out, the site opened a new chat), the result says so and shows **the saved copy**
  of its replies. **✎ Rename**, **🗑 Delete**; up to 200 saves. While a book, picture or video is being made, Load asks
  first. Alfred can save and load too ("save this as …").
- Saves only ever open chats on chatgpt.com, chat.openai.com, claude.ai and gemini.google.com, and stay on your PC.

### Files the AIs give you

When ChatGPT, Claude or Gemini offers a file and you click it, AutoInjector saves it into that AI's folder,
`stuff and thing/ai-work/<the AI>/`. The column shows the progress, then **✅ … gave you …** with **📂 Open folder** and
**Open file**. The **⬇** button on each AI, and **File → ⬇ Open the AIs' downloads folder**, open it any time. A
download that breaks off is tried again by itself.

### 📁 AI lockers (hidden, off by default)

An older feature gave each AI its own private folder (`stuff and thing/ai-lockers/<ai>/`) and let it run file
commands there by writing `[TO: TERMINAL]` (file commands only, every path inside its own locker; scripts ask first;
`write`, `append`, `give`, `send <file> to <ai>` and a one-request `share with <ai>`). It was not being used, so it is
**switched off and out of sight**, but the code is kept. While off, the AIs are not taught `[TO: TERMINAL]`, nothing
runs, and an AI that still sends one is told once. To turn it back on: System AI panel → ⚙ More settings → ⚙ Advanced
→ tick **AI lockers (advanced, off)** (or start with `AUTOINJECTOR_LOCKERS=1` for one run).

### 🔑 Saved logins

Each AI column has a **🔑** button. **+ Add Login**: a label ("Personal", "Work" — several per site are fine), your
username or email and your password, then **Save Login**. When that site's login page shows, click 🔑 → the saved
login: it types your details into the fields that are on screen and presses Sign In. It never does anything by
itself.

- Your password is encrypted the moment you save it, with your system's keychain (macOS Keychain, Windows DPAPI, Linux
  libsecret / kwallet). It is never stored as plain text and is decrypted only for the fill you clicked. With no
  keychain available, saving is refused rather than stored unencrypted.
- Logins on two screens (email first, password next) are normal: click the same saved login again on the second screen.

### Picking up where you left off

Your transcript, roles, prompts and an unfinished House Rules run are saved as you go and restored the next time. A
restored run always comes back **paused** — the app never sends anything just because you started it again. Saves are
written to a temporary file and then renamed, so a crash can't leave a broken file. The file is
`autoinjector-state.json` in the app's data folder (see [§16](#16--where-things-are-saved)); delete it, with the app
closed, for a completely clean slate.

## 6. AIs that repair themselves

**Check-ins.** AutoInjector checks that each Active AI still answers by sending it a tiny test ("Reply with only this
word: marigold"): once when its page has loaded, about every 20 minutes while it is idle (📖 Akọwe panel → 🤖 Your
AIs → *Check-ins*: off / 10 / 20 / 30 / 60 min), when you press **🩺 Check now**, and when Akọwe asks before a book.
Never while you are typing in that AI or it is busy. Check-ins are not shown in the conversation and never passed on.

**After a check-in, the AI carries on** (on by default): if the AI was in the middle of something — it owed an answer,
an Akọwe request or a House Rule was running, or it had talked in the last 15 minutes — AutoInjector sends it one more
message: *"Thanks — that was only a quick connection check from AutoInjector; please ignore it. Continue exactly
where you left off."* An idle AI gets no extra message.

**Self-repair.** When a check-in fails, the AI's card says **🔧 Repairing…** and AutoInjector works out why (can't
type, message not sent, can't find replies, stuck writing, logged out, an "are you human?" check, a usage limit, a page
error) and fixes what it can: other known ways to find the message box, Send button and replies; searching the page
for the check-in word to learn where replies appear; reloading the window; pressing Stop on a stuck AI. Slow is not
broken: each AI's wait follows how long its check-ins really take (🐢 slow, not broken). If that doesn't work the AI
shows **✕ Not working** and AutoInjector tells you **once** (its card flashes, the ⚠️ offers **🎯 Point at it** and
**🔢 Do it for me with a number**, and a sound plays if you tick 🔔). It re-checks after 5, 15, then every 60 minutes
until you act. Logged out, captcha and usage limits show **⚠️ Needs you** with what to do; it notices by itself when
you've done it. **✔ Fixed** shows when it works again. `AUTOINJECTOR_CHECKIN=0` switches automatic check-ins off.

### 🎯 Point at it

Websites change their layout. Click **🎯** on an AI's pane (or **🎯 Point at it** in a ⚠️ pop-over): choose **Message
box**, **Send button** or **AI's reply**, press **OK — point at it**, then click that thing in the AI's window (the
click itself is swallowed, so nothing is sent). Each item has a chip — blue *Not set* (the built-in way is used),
green *Picked* (with a short preview), green *✓ Saved 10:42*, or red *⚠️ Saved — not found on the page now* — and its
own **Clear** and **Save**; save any one at any time. **Test it** sends a check-in. The old round-trip test is the
small **🧪 Test** button in the same card.

- **↺ Forget what I taught** clears everything saved with 🎯 / 🔢 and everything the self-repair learned for that AI,
  and goes back to the built-in way.
- **📋 Copy page structure** copies a report of how that AI's page is built (tags and counts only, never what anyone
  wrote) for a bug report. `desktop-app/tools/page-structure.js` makes the same report.
- Anything picked or learned is made **general**: it must match every reply of that kind, never one message.
- A saved part that keeps failing while the built-in way works is forgotten by itself (after 3 failures in a row, or
  when it did not fit on 3 different starts; 2 if it never found a single reply). One you saved in the last hour is
  left alone. You may then see *"Claude's page changed; AutoInjector stopped using an old saved setting that no longer
  fits."* — nothing to do; **↩ Put it back** undoes it.
- **Claude's page of 29 October 2026** puts every message — yours and its own — in identical rows. AutoInjector works
  out who wrote each row, reads Claude's latest row after yours and never takes the sidebar's list of chats for a reply.

The manual route still works: **🔍** on an AI's card opens the browser's DevTools on that pane, so you can inspect
the real message box, Send button or reply and fix [`desktop-app/selectors.js`](desktop-app/selectors.js).

### 🔢 Do it for me with a number

From an AI's 🎯 card or its ⚠️ pop-over (and from Akọwe's **🎯 Reconnect** buttons). A box says *Type 4827 into
ChatGPT's message box and press Send*. While you do, AutoInjector watches: where the digits appear is the message
box, what empties the box is the Send button, and the digits in a new block are your message. Then AutoInjector
sends *"Write the number 4827 backwards, digits only."* and learns the reply area from where **7284** appears. All
three are saved, a check-in confirms them, and the box says **✔ Saved — ChatGPT is working again.** If a part fails it
says which one and offers 🎯 for just that part. It gives up after 4 minutes and never starts by itself.

### 🔀 AI lanes: never stuck on one website

The web panes depend on the AI websites: if ChatGPT, Claude or Gemini change their page, block automation or log you
out, that AI stops answering until self-repair (or you, with 🎯) fixes it. **AI lanes** give each AI up to three ways
in, tried in the order you choose:

| Lane | What it is | Cost |
|---|---|---|
| 🌐 **web pane** | the AI's pane in AutoInjector (as always) | free with your normal account |
| 🔑 **API** | the AI maker's official API with **your own key**: OpenAI (Responses API), Anthropic (Messages API), Google Gemini (generateContent) | paid per answer, on your key |
| 💻 **local model** | 🎩 Alfred's local model (Ollama) on this PC | free, private, usually weaker |

Set them up in **🎩 Alfred → ⚙ More settings → 🔀 AI lanes** (each AI's **🎯** card shows its lanes in one line and
**⚙ Change** opens them). Per AI: the order (**↑** moves a lane earlier), the **🔑 API lane** switch, its **key**
(pasted once, locked in your system keychain with the same protection as saved logins, never shown, logged or given to
Alfred; *Remove key* deletes it), the **model** (defaults `gpt-6.2-astra`, `claude-opus-5-5`, `gemini-3.8-flash` — type
any model your key may use), the **💻 local** switch, **🧪 tests** per lane, and this month's API use (answers, tokens,
and a cost estimate if you type your plan's prices).

- **Automatic switching.** When a pane is broken (no message box, signed out, didn't load, turned off, self-repair gave
  up, or a repair takes over 2 minutes) or a message can't be sent, the request goes to the next lane and you are told
  once: *"ChatGPT's page changed — I switched to its API lane (paid, your key). I'll go back to the pane when it works
  again."* As soon as a check-in proves the pane works (or after 10 quiet minutes) it is used again — *"…back to using
  its web pane."* A pane that is just **busy**, or a prompt that was already typed and is still being answered, never
  moves to a paid lane. Pictures (the judge, avatar looks) only go through the web panes.
- **Nothing paid without you.** An API lane is used only after you added its key **and** switched it on; a key alone
  does nothing. Each 🧪 API test is one tiny paid call.
- **Who uses the lanes.** Alfred's *ask an AI*, 📺 YouTube and 🧑‍🎨 Avatars (planning, round tables, scripts), and
  📖 Akọwe through the bridge: when a pane can't take Akọwe's prompt, that AI's API / local lane answers it instead
  (Akọwe records `api:claude` / `local:claude` as the model).
- **🌅 Site-change early warning.** Once a day (and on **🌅 Check every page now**) every pane gets a check-in, which
  tests its message box, Send button and reply reading together. A page that broke is told in plain words — what
  changed and whether another lane took over — in Alfred's notices and the 🔀 box.
- **"Official only".** One switch that uses **only** the API and local lanes for everything AutoInjector asks by
  itself — Alfred, 📺, 🧑‍🎨, Akọwe — and stops the automatic check-ins on the panes, for people who want to stay inside
  the sites' terms. (What you send yourself from the Compose box, the relay and House Rules still type into the panes —
  don't use those while it is on if you want no automation at all.) The trade-off: the panes are free, API answers
  cost money (usually cents, more for long books), and an AI with no key or local lane can't be used while it is on.
- **Switch lanes by itself** can be turned off: a broken pane then just fails, as before.

## 7. Checking that it works: diagnostics

- **Health lights** — the light before each AI's name is green when its last message was delivered and the reply
  captured, amber while waiting or when a send couldn't be proven, red when a send failed or no reply came for
  3 minutes. Hover it for the reason.
- **🧪 Test** (in each AI's 🎯 card) — sends a one-off token and asks for it back **reversed**. Green when the reversed
  token comes back without the original; otherwise red with the reason: *too broad* (reading the whole thread),
  *echo* (reading your own message), *mismatch* (reading the wrong element) or *timeout* (nothing in 45 s).
- **🎛️ Run Tuner** (Global panel) — runs the test on all three AIs, then tests all **6 directed pairs**
  (ChatGPT → Claude, Claude → ChatGPT, …) for real. A failed leg names where it failed: the first send, the first
  reply, the forward itself, or the second AI's reply. Takes a few minutes.
- **🔬 Feature Test** (User Panel) — walks every Active AI through every feature, one step at a time, judged only by
  what the program can see (files, the delivery record), never by an AI's claim. Results pop up and a report is saved
  in `logs/feature-test-<time>.md`.
- **Tools → Run relay check** (the "bucket brigade") — the AIs pass a 20-item list round the normal relay (line breaks,
  accents, quotes, code, symbols, a URL, a long paragraph); each hand-off is scored and the blame is split between the
  app and the AI. About 23 messages, 10–20 minutes.
- **Tools → Relay Trace report** — follows every `[MSG #n]` through typed → proven → reply started → captured → handed
  on, and shows per AI where messages stop, duplicates, retries and timings. It sends nothing.
- **🩺 Test pictures & video** (🎬 Video tab) and **🩺 Check everything** (Alfred) — see their sections.
- **The 📖 Akọwe panel** has its own **🧪 Test the connection** (see [§8](#autoinjector-and-akọwe-the-connection)).
- **❓ Help → 🩺 Studio health** — ONE ✅ / ⚠️ / ❌ list of every part: each AI (its lane — 🌐 web page, 🔑 API key or
  💻 local — when the lanes module is in, else its pane), Alfred's AI, Akọwe, Stable Diffusion and its face / cut-out
  add-ons, the video engine, ffmpeg, voices, the YouTube connection, the phone app, the health watch and the last
  pictures & video self-test. Every row comes from that part's own check, with the one thing to do as a button. The
  same list can sit in the 🎛️ Studio tab.
- **❓ Help → 🧪 Prove it on my PC** — a tiny real project end to end on your PC: a 1-chapter story in Akọwe → an
  avatar → 3 pictures → a 10-second clip → a YouTube episode made from the story and saved (uploaded, as private, only
  if you tick ⬆). Each step is timed and checked; **📤 Save report** writes a codes-only report (no story text,
  prompts, keys or paths) to the logs folder for you to send back. The checklist:
  **[docs/REAL_PC_TEST.md](docs/REAL_PC_TEST.md)**.

## 8. 📖 Akọwe: the book writer

**Akọwe — your book's scribe** (Yoruba *akọwe*: scribe, secretary — from *kọ*, write, and *ìwé*, book) turns an idea
into a finished book: characters, places, world, plot, outline, chapters, pictures, then **PDF, EPUB and Word**. The
three AIs do the writing and checking; you approve. Open the **📖 Akọwe** tab: Akọwe's pages show inside AutoInjector.
If the page looks stuck press **↻ Reload** above it; **⇱ Pop out** gives Akọwe its own window (**⇲ Bring back**
returns it).

### Getting around

- **Top bar:** *Akọwe · 📚 My books · the book's name ▾* (switch book) *· 💾 Save · ⚙️ Settings · ❓ Help · ⋯ More*.
  Outside a book there is **➕ New book** instead. While the AI writes a whole book, one chip shows **⚡ AI working
  3/10** (it turns into **⚡ AI needs you** only when the run is paused). **⋯ More** holds the book's journal, scene
  grid, time and AI use, activity, files, your writing style and help.
- **Side bar inside a book:** **▶ Next step** (one button to the next thing the book needs) · **📝 Waiting for your OK
  (n)** · **🏠 Book home** · **🧑 Characters & places** · **🗺 Plan** · **✍ Write** · **📖 Book Bible** · **🖼 Pictures &
  cover** · **🎬 Trailer** · **🧭 Fix mistakes** · **📤 Export**. On phones it is behind **Menu**.
- **Simple / Advanced view** (🛠 switch at the bottom of the side bar; Simple is the default). Advanced adds the 11
  step sets A–K, **🔍 Jump**, **🧩 Sets**, **❤️ Health**, **🧪 Test workflow**, 🧪 Test everything, record IDs and more.
  **Ctrl+K** (or **/**) jumps to any step, set, page or record in both views. Breadcrumbs are clickable, and step pages
  have **◀ Previous / Next ▶**.
- **Colours mean the same everywhere:** green = done, amber = needs you, purple = AI can do it, blue = working,
  grey = waiting, yellow ⚠️ = problem. It works on phones (390 px) and desktops.
- **Copy and paste:** a record has 📋 Copy text / JSON / ID and ⧉ Duplicate as new draft; New and Edit forms have
  📥 Paste (JSON fills the matching fields; text goes into the main field).

### Three ways to make a book

- **➕ New book — ✍ Write it with me:** a short wizard asks for your **book profile** (title, author or pen name,
  genre, readers, length, tone, your idea in a paragraph, and the optional 🎚️ ending and style choices), which **AI**
  to use (or *Manual — I'll write it myself*) and what to make first. Then **🏠 Book home** is one checklist for the
  whole book, in order: profile → characters and places → premise → main plot → chapter outline → each chapter → book
  format → put it together → export → a content check. Each step says **Done**, **Your turn**, **AI can do it**,
  **Ready** or **Waiting**, and **▶ Do the next step** does the next one. Every piece the AI makes waits for your OK.
- **⚡ AI writes the whole book** (⚡ Make a book for me): the AIs write a whole **new** book from start to finish (see
  below).
- **📖 Start from my own chapters** (📖 Grow my start into a novel): you wrote the opening; the AI writes the rest in
  your voice (see below).

### ⚡ Make a book for me

On 📚 My books or under ➕ New book. Quick settings are optional — genre, length (default short story), which AI (or
Automatic), an idea, your **pen name** (never invented by the AI), the kind of story and its shape, how many AIs check
for mistakes, the Claude Code helpers, the 🩺 plan check, ✍ chapter 1 options and the extras — or press **⚡ Start —
let the AI choose everything**. Before you press Start the screen shows an estimate ("about 4–6 hours"); a long book
takes a day or two. 💡 For the best book, pick the strongest model in each AI window first.

Akọwe saves a backup, creates a **separate new book** (your other books are never touched) and walks every step: the
AI invents the book (title, genre, readers, tone, idea), drafts the characters and places, their sheets and voices,
the story rules and world, the premise, main plot, chapter outline and scene cards, writes every chapter, then sets up
the format, puts the book together, exports **PDF, EPUB and Word** and runs the content check and the 📊 report.

- **Your consent.** Pressing Start is your consent for *this run only*: each draft is checked by an AI reviewer; when
  it says *approve*, the draft is approved and logged as *"approved under your Make-a-book-for-me consent"*. When it
  asks for changes the AI fixes the draft (at most twice). If it still does not pass, the run **pauses with a ⚠️** and
  you choose **✔ Approve anyway**, **✏️ Edit it myself** (then Continue) or **🔁 Try again**. Nothing is ever approved
  outside a run you started.
- **The run window** shows every step (waiting, working, done, ⏸ paused, ⚠️ problem) with how long it took;
  **⏸ Pause**, **▶ Resume** and **✖ Cancel** are always there. You can close it and work elsewhere — the run keeps
  going. Runs survive reloading the page and even a restart (they show *Interrupted — ▶ Resume*).
- **⏳ How long?** The top of every page shows *"📖 "The Salt Road" · Step 12 of 19 — Writing chapter 2 of 10 · ⏳ about
  1 h 40 m left · should finish around 11:05"*, also in AutoInjector's title bar. The time left follows how fast this
  run really goes, waiting for you does not count, and Akọwe remembers how long your runs took.
- **Keep AutoInjector open** — Akọwe asks the AIs through it. If you close its window during a run it asks first:
  **Keep running in the background** hides it (an AutoInjector icon sits by the clock; right-click for *Stop everything
  and quit*). The PC is kept awake while the book is written; a Windows restart still stops the run (press ▶ Resume).
- **It tells you when it needs you:** a desktop notification and a flashing taskbar button, saying what kind of issue
  it is (🧑 character, 🔗 continuity, ⏳ timeline, 📍 world rule, 📖 chapter quality, ⚠ AI problem…), what it is about,
  what is wrong, why it stopped and what to do. When the reviewer and the writer keep disagreeing you get **one**
  question with before → after: **✔ Accept change**, **↩ Keep the original** or **✏️ Let me edit**.
- **When an AI is busy or breaks, the others take over.** Akọwe waits and retries (15 s, 30 s, 60 s, 120 s … up to about
  10 minutes; Settings → *When the AI is busy*) or gives the work to another AI. A timed-out answer is first collected
  late (the prompt is never typed twice), then the work moves on. When **every** AI is at its usage limit, Akọwe waits
  for one to reset (up to 6 hours) and carries on by itself, at the reset time the site showed. Before a run, Akọwe
  asks AutoInjector to check in with every AI; one that is being repaired, logged out or broken is skipped and used
  again as soon as it works. **🎯 Reconnect ChatGPT / Claude / Gemini** in the ⚡ windows takes you to that AI's pane and
  starts 🔢 Do it for me with a number, without stopping the book.
- **Writer ≠ reviewer.** The reviewer is always a different working AI from the writer, and each step shows *"written
  by AI-1 · Claude · reviewed by AI-3 · Gemini"*. When only one AI works, it reviews its own writing and the run says ⚠️
  *"Reviews are not independent"*.
- **Fresh chats:** each new book starts in a fresh chat in every AI (nothing from your last book slips in), and after
  about 15 Akọwe requests in one chat AutoInjector opens a new one. Resuming the same book keeps its chat.
- **Optional deciders (off until you switch them on, ⚙️ Settings):** **🧑‍⚖️ Stand-in when I don't answer** — after 10–60
  minutes without your answer on an AI disagreement, every working AI is asked and they decide **only if they all
  agree**; **🗳 Let the AIs vote instead of stopping** — the same all-agree rule for errors (try again, another AI, skip
  an optional step, or wait for you), with optional extra Claude Code voters. The plot, the ending, the main
  character, point of view, tense, approved facts, content limits and your lock list always wait for you. **↩ Undo**
  is on every such decision.

### 📖 Grow my start into a novel

You wrote one to a dozen chapters (or three pages) and want the rest written in your voice, with your characters,
world and rules. Press **📖 Start from my own chapters** on My books, ➕ New book or the ⚡ screen.

1. **Give Akọwe your chapters:** paste them or choose a Word (.docx), PDF, OpenDocument (.odt), text or Markdown file.
   Headings show where chapters start. Choose the finished length. (A scanned PDF can't be read.)
2. **✨ Read my chapters and fill the Book Bible:** one screen, *"Here's what I understood from your chapters — fix
   anything"*: the story (genre, readers, tone, person and tense measured from your prose, premise), the people (what
   they want, fear and hide, their looks word for word, how they talk), places and world, every magic system as a
   counted rule ("2 tide-stones", "3 times a day", "a nosebleed", who holds what), protected mysteries and your style.
   Change anything, then **✔ Use this**.
3. **🗺 Plan the rest** from exactly where you stopped (add a note if you like), then **✔ Use this plan**.
4. **⚡ Write the rest of my book** — a normal ⚡ run from chapter N+1, ending with PDF, EPUB and Word.

**Your chapters are never changed**: every improve, rewrite and polish pass skips them.

### Writing with the AI

- **✍ Write alongside me:** on a chapter's page, highlight a passage (or put the cursor) and press **✍ Continue from
  here**, **🔁 Rewrite** (with a note such as "more tense"), **🎨 Describe more**, **➕ Expand** or **✂ Tighten**. You see
  the suggestion next to your text (with ⚠️ when it slips person or tense or changes a locked detail). Nothing changes
  until **✔ Use this**, which saves a new version for you to approve.
- **🗳 Writers' room:** for a big decision (a twist, an ending, a secret), each working AI pitches one idea; the AIs
  rank each other's pitches blind; using one saves it as a draft.
- **✍ Write all chapters:** once the outline is approved, writes every unwritten chapter in turn (with ✖ Stop after
  this chapter). The chapters wait in 📝 Waiting for your OK.
- **✨ Fill with AI:** on every Universe page and on every AI step of planning, writing, art, editing and front/back
  matter. Type what you want ("a grumpy lighthouse keeper who hides a secret"), pick an AI, optionally tick records to
  use as context, press **Generate**. The answer is checked against the form and your canon (made-up links are
  removed and listed); **Use this in the form** fills it for you to review. Nothing is saved until you press Create.
- **🧑 Character & place maker** (formerly "Bible Builder"): drafts characters and the world from your idea, section by
  section (characters, species, worlds, locations, governments, factions, cultures, religions, magic, technology,
  weapons, items, history, timeline, languages, economy, laws, relationships), with a "how many" for each and **Tick
  the starter set**. Pick what to keep, then **Create selected as drafts**.
- **✒️ My writing style:** paste a few paragraphs of your own writing so every AI writes in your voice.

### Characters, scenes and story roles

- **Character sheet** (every character): what they **want**, **need**, **fear**, **hide**, **wrongly believe**, do
  **under pressure**, would **never say**, a private memory, how they stand with each other main character, how far
  they can change — and for side characters a wish of their own.
- **Voice card:** sentence rhythm, register, words from their job, era and place, favourite phrases, words they'd never
  use, habits, how they talk under fear, anger or grief, and sample lines. Akọwe compares the cards without AI and makes
  two that sound alike distinct; the editor checks every character sounds like their card.
- **Scene cards** (every chapter, before it is written): place and time, who is there, what each wants and hides, an
  **obstacle from the book's world** (never a random accident), what changes and what stays unsaid. Another AI checks
  them.
- **★ Story roles:** every character has one — ★ Main character, ☆ Second lead, ♥ Love interest, 🗡️ Villain,
  👊 Henchman, ⚡ Rival, 🦉 Mentor, 🤝 Sidekick, 🛡️ Ally, 🏠 Family, 👤 Supporting character, • Minor character or
  👥 Extra. A book has **exactly one ★ main character**: Akọwe warns when none is set, asks before moving the ★, keeps
  it even when a name is spelled differently, and makes the outline and chapters follow the main character.

### 🗂 Character Forge: a dossier for every character

Every character gets a **dossier** (🗂 Character Forge on the character's card): 14 numbered sections — record, inner
life, relationships, voice card, detailed appearance, fighting style, weapons and possessions, powers and their rules,
skills, physical limits, knowledge, a backstory timeline, the storyline and a continuity reference — in a dark,
gold-and-teal look with the portrait and a **ten-view reference plate** (front, ¾ front, side, ¾ back, back, idle, tool
reach, attack, dash, defend).

- **Letters** on every entry (C Canon · P Personality · V Voice · A Appearance · F Fighting · M Magic · K Knowledge ·
  R Relationships · S Story · E Essential) filter the cards; each chapter gets only the approved details it needs.
- **✨ Invent the rest** fills empty fields as **proposals**; your own text and 🔒 protected fields never change.
  ✔ Approve each, or ✔ Approve all.
- **Pictures** through 🎨 Stable Diffusion or 💬 ChatGPT (portrait, each view, all ten with one seed, or a turnaround
  sheet), or ⬆ upload your own. **🎬 Motion clips** (idle motion; for items a turntable, places a slow pan, magic the
  effect in use). **⬇ Dossier PDF**, also saved in `Character Forge/`.
- **Items, places and magic systems** get dossiers too. **＋ New character** makes one from a name (and a role).
  **🧪 Load the Moki Vey example** shows a finished dossier. Details: [`docs/CHARACTER_FORGE.md`](docs/CHARACTER_FORGE.md).

### Story rules, world texture, magic and style

- **🎚️ Ending and style** (book profile, all optional, default *Let the AI choose*): the **ending** (neat /
  bittersweet / open / dark), **how much is explained**, **darkness and peril**, **dialogue**, **pace** and **humor**.
  **More ending options** sets single rows of the ending table (plot complete, the main decision, relationships, guilt,
  the mystery, future identity…).
- **📏 Story rules** (🧑 Characters & places → 🌍 Story rules and world): what is **law** in this world, what people have
  only **seen**, what characters **believe**, and which **mysteries must stay unexplained**, each with its limits. The
  writer never breaks a hard rule or turns a belief into fact; the editor and reviewer flag violations with the exact
  passage. A special rule (a ghost, a curse, a device) must say where and when it works, what it costs and what it can
  never do.
- **✨ Magic rules:** tick **✨ This rule is an ability, spell or magical device** and fill in plain words — what it does,
  what it **needs** ("2 anchor stones · at night only"), **limits** ("3 times a day · cooldown 1 hour"), the **price** ("a
  nosebleed"), who can use it, exceptions and who holds what at the start. Things with a number are counted in a
  **ledger**; every use in every chapter is checked with no extra AI, and a broken rule is a must-fix note. Write
  "deliberate twist" in the outline (or use 🎭 Deliberate rule-breaks) to break one on purpose.
- **🧺 World texture:** concrete details of work and trade, weather, institutions, local people and money, each with what
  it can cause. Scene obstacles come from it, and Akọwe counts how often each is used.
- **🔧 The trade card:** when the story centres on a trade (a piano tuner, a lighthouse keeper…), Akọwe asks for one
  "how it's really done" card (tools, steps, terms, the usual mistakes), researched with sources when the Claude Code
  helpers are ready. The editor checks the chapters against it.
- **✅ Planned to page:** on every chapter page, a checklist of what the plan says must reach the reader (the outline
  beat, each scene's obstacle and change, the narrator's name, the "must show" details) with ✔ / ⚠️, and **✨ Fix with
  AI** for the missing items.
- **🗺 Story map** (📖 Book Bible → 🗺 Story map): a live map of who and what is connected — family, love and hate, who
  knows which secret, who owns what, clues and subplots. It fills itself after every chapter; a connection shown on the
  page becomes 🔒 locked, and a later change turns the line red for you to decide. **As of chapter** shows any point of
  the book. **Series:** names, personality and voice stay fixed across books; **✨ Find what changed in this book**
  before a sequel.

### How the book is checked

Every chapter is checked several times before it counts:

- **Akọwe's own checks** and **two independent reviewers** (AIs that did not write it). An AI never approves its own
  writing.
- **🖋 The editor** reads like a demanding human editor: subtext, characters with their own goals, distinct voices,
  obstacles from the world, theme carried not stated, varied prose, real stakes, an earned ending, mysteries kept. Each
  dimension gets 1–10, every note quotes the passage, and it lists what to **keep**. In a ⚡ run a chapter marked
  *revise* goes back to its writer, who rewrites **only the flagged passages**; the rewrite is kept only if nothing got
  worse (at most 2 rounds). On a chapter page, **🖋 Editor review** and **✍ Apply editor's fixes** (before → after).
  Settings → 🖋 Editor: on/off, rounds 0–3, strictness.
- **🔎 Pattern check** (no AI): stillness and gesture phrases, "Not X. Not Y.", lists of three, moral endings, feelings
  named in dialogue, same-length sentences, overused words, and a voice check per speaker.
- **🔎 All-AI chapter check** against the plan, the Book Bible and the **running notes** (injuries, belongings, who is
  where, the day, secrets, money). What two or more AIs agree on is fixed. A continuity checkpoint every 5 chapters and
  an **ending check** (does every setup pay off?).
- **🕰️ Clock, days and tides:** impossible times, tides and day counts are flagged. **💬 Dialogue in any style** ("…",
  “…”, '…', — dashes) is recognised.
- **✍ Sounding human:** the writer is told the AI habits to avoid and, at the end, Akọwe suggests rewrites of the most
  machine-sounding lines for you to tick.
- **🩺 Plan check** (before any chapter): the **story doctor** — every working AI scores the plan with quotes and fixes;
  under your aim (8.5) the outline is revised (at most 2 times) and the best plan is kept. Also distinct voices, the
  trade card and **🔁 Keep it fresh** (avoids the titles, names and settings of your last 8 books).
- **✍ Chapter 1:** two first pages, the better one kept; and **rewrite chapter 1 last**, knowing the ending — kept only
  if the reviewers' score is at least as good.
- **🔁 Improve until better:** at the end Akọwe finds the **🎯 3 weakest scenes** and rewrites only those (or whole
  chapters, if you choose); kept only if the score went up and nothing dropped by more than a point. **📏 Sentence
  polish**, **📏 Keep the book's length** (at most about 115 % of the target) and **🔁 Read the final book again** follow.
- **📊 Who checks:** **How good is each checker** (how often their corrections held up), **🏆 Who writes best** (the AI
  whose chapters score best writes most), and **🔢 Which AI checks first**. Only numbers are kept, never your words.
- **🔎 Check consistency now** runs the all-AI review on chosen chapters at any time.

### 📖 The Book Bible binder

Your whole book's reference, one page per thing, in a look that fits your genre. Open it from the side bar, 🏠 Book
home, or any book in 📚 My books.

- **12 page templates:** Cover · Contents · At a glance · Cast list (grouped by role, ★ first) · Character page ·
  Relationship map · Place page · Magic system / Item / Other world entry · Map page · Story plan · Chapter page ·
  Rules & facts (with a timeline strip).
- **7 looks**, picked from the genre (**🎨 Look** changes it): Classic (literary, historical), Fantasy (fantasy,
  adventure), Science fiction, Noir case file (mystery, thriller), Romance, Horror, Playful (comedy, children's).
- **Search** and the contents list jump to any page. **✨ Fill from the book** (or **✨ Fill this page**) proposes the
  small facts that are missing; you ✔ approve each. **🎨 Make picture** fills a missing picture.
- **⬇ PDF** and **⬇ Word**, **🖨 Print**. Every save also writes `Book Bible/Book Bible.pdf` and `.docx` in the book's
  folder (the PDF is made by AutoInjector, so it must be running). Which code fills which field:
  [`docs/CODE_MAP.md`](docs/CODE_MAP.md).

### Reports and proving quality

- **📊 Book report** (end of a ⚡ run, or from the book page): scores 1–10 for atmosphere, premise, plot continuity,
  structure, prose clarity, world, character differentiation, psychological complexity, realism, rule rigor, peril,
  subtext and the ending; **strengths and weaknesses with quotes** (⚠️ when a quote is not in the book word for word);
  what the editor and checks found; words per chapter; which AI wrote, reviewed and edited what; and **what to try
  next**. The book is read by every working AI that did not write most of it; the median score is shown, with ⚠️ where
  they disagree by 3+. **⬇ Markdown** and **⬇ PDF**. **📈 Your books over time** and **🧠 Lessons for the next book**
  use only the numbers.
- **🧪 Variants and ⚖️ Compare:** switch off the editor, scene cards, voice cards, story rules or the planned-to-page
  check (*Pipeline (advanced)*), make the same book again with other switches, and let your AIs compare two books or
  two chapter versions **blind**.
- **📏 Prove quality** (a card on the 📊 report page): a blind benchmark of your book against human-written stories you
  provide. Matched excerpts are judged blind by every AI that did not write the book (both orders, hidden controls),
  giving a win rate with its range, how often the judges guessed "AI-written", and a trust verdict. A readers' kit
  (printable survey, answer sheet, answer key) lets real people judge too. Saved as `Reports/Quality proof.md`.
- **📏 Lengths:** short story (~3,000–5,000 words, 3–5 chapters), novelette (~10,000–15,000, 5–8), novella
  (~20,000–40,000, 8–15) and novel (~60,000–90,000, 20–35). Long chapters are written scene by scene so web AIs never
  hit their reply limit.

### 🎨 Cover, 🖼 Pictures, 🎞 Trailer, 📣 Mockups and 🚀 Launch kit

Pictures and clips are made by AutoInjector (🎨 Images, 🎬 Video), so it must be running. Pictures never hold up a
book; in a ⚡ run each character gets a portrait that becomes their face lock.

- **🎨 Cover:** seven templates, colours, title fitting, AI art or your own picture, an ebook cover and a print wrap
  with spine and back. **⬇ Ebook cover (JPG)** at 1600 × 2560 (also 2560 × 4096, 1000 × 1600, 625 × 1000); EPUB files
  then use it. Details: [`docs/COVERS.md`](docs/COVERS.md).
- **🖼 Pictures:** a book-wide art style, 🖼 Illustrate per chapter or scene, captions and placement, and the map (Word
  gets a picture copy; **🖨 Make the Word copy**). Details: [`docs/PICTURES.md`](docs/PICTURES.md).
- **🎞 Trailer:** **🎬 Plan a trailer** builds 5–8 shots from the book (title and logline cards, the main place, key
  chapters but never the ending, the characters' approved looks). Change anything, add music, **🎞 Make the trailer**.
  Stopped shots are kept, so making it again continues. Saved in the book's `Trailer/`.
- **📣 Mockups & ads:** your book as a 3D paperback, hardcover, stack or on a phone, tablet or e-reader; ads at the
  sizes Instagram, Facebook, X and Amazon ask for; 13-second teaser clips.
- **🚀 Launch kit** (📤 Export → 🚀 Launch kit): the back-cover blurb, store description, hook, author bio, 7 keywords,
  3 categories, "for readers of…", the age range and an A+ content plan — written from the Book Bible without spoilers
  past your chosen point, checked against KDP's rules, and approved part by part.

### Your books folder: save, open again, make again

**Where books are saved:** every book has its own folder in your books folder — `Documents\Akowe Books` on Windows
(elsewhere `Akowe Books` in your home folder). Change it in **Settings → 📁 Where books are saved**. A book's folder is
called "*Book title* (abc123)" and keeps that name when you rename the book.

| Folder / file | What it holds |
|---|---|
| `Book/` | the finished book: PDF, EPUB and Word |
| `Chapters/` | every chapter as a text file; one not approved yet says **DRAFT** at the top |
| `Book Bible/` | everything the book is built on, `Book Bible.pdf` / `.docx`, `book-bible.md` to read, `book-bible.json` for Akọwe |
| `Reports/` | the book report, the editor's and planned-to-page summaries, the quality proof |
| `Log/` | the book journal and `run-events.json` (never keys or prompts) |
| `Progress/` | `progress.json`: what is done and what comes next |
| `Cover/`, `Pictures/`, `Character Forge/`, `Trailer/`, `Launch kit/`, `Marketing/` | when the book has them |
| `book.akowe` | the **whole book in one file** (every version, with checksums) — to open it again, also on another PC |

- **💾 Save** (book page, top bar, run window) says *Saved to …*. Akọwe only replaces files it wrote itself.
  **Auto-save** runs after each step and approval while a book is made, and a **quiet save every 10 minutes** saves each
  book that changed. **⚠ Saved, except …** names a file that could not be written (for example a PDF open in another
  program).
- **📂 Open a saved book:** pick one from your books folder or upload its `book.akowe`. A book you already have asks
  **⟳ Update the one I have** or **📄 Open as a copy**. Books over 64 MB open straight from their folder
  (**📁 Choose the folder (AutoInjector)**). An unfinished book shows **▶ Continue making this book**.
- **🔁 Make a new book from this one's plan:** a new book with the same profile, characters, places, rules and (if you
  keep the tick) plot and outline — with new chapters. You can also upload a `book-bible.json`.
- **💾 Automatic backups:** once a day, before ⚡ Make a book, before assembling and before exporting; the newest 10 are
  kept. **💾 Back up now**; **↩ Restore** (asks you to type RESTORE and first saves a safety backup). Keys are never in a
  backup.
- **📝 Word count** on 🏠 Book home and every chapter; **📚 My finished books** lists every exported book with a
  fingerprint check; **📜 Book journal** is a readable timeline of everything that happened (who did what, which AI,
  every approval and its kind), never keys, prompts or your text.

### ▶ Next step and 📝 Waiting for your OK

- **▶ Next step** takes you to exactly what the book needs next. **📝 Waiting for your OK (N)** opens the **review
  queue**: every draft waiting for you, in book order, with who made it and the AI reviewer's verdict. Each has
  **Open**, **✅ Approve**, **✏️ Edit**, **⏭ Skip** and **🤖 AI review**. **▶ Step through them one by one** shows one draft
  at a time; **✅ Approve all shown (N)** asks once.
- **🤖 AI review** asks an AI to act as a strict editor (*approve*, *revise* or *reject* with reasons). It is advice
  only; **🤖 Ask AI to fix it** makes a new version for you to review.
- **Auto-approve (optional, off):** tick *Auto-approve drafts that pass the AI review* at the bottom of the queue. Akọwe
  records who turned it on and when, and every automatic approval appears in Activity.

### Problems, health and tests inside Akọwe

- **⚠️ Problems are shown where they are:** a yellow ⚠️ sits on the exact step, field, AI slot or run step. Click it for
  **Where**, **What happened**, **How to fix it** and a button that does it (🔁 Try again, ✏️ Open the form, ⚙️ Open
  Settings), plus 📋 Copy diagnostics.
- **❤️ Health** (top bar) checks about once a minute: the database, free disk space, backups, each AI slot, the
  AutoInjector link, your exported files and stuck background work. **🧵 Background work** lists runs and jobs, also
  ones interrupted by a restart, with ▶ Resume. **📋 Copy diagnostics** / **⬇ Download diagnostics** never contain keys,
  tokens, prompts, replies, titles or book text.
- **🧪 Test workflow** (top bar, Advanced): test each part of making a book with your real AI, row by row (connection,
  premise, plot, outline, chapter, review, approvals, format, assembly, exports, content check), in a separate test book.
  Reports: `reports/workflow-test-<stamp>.md` / `.json`.
- **🧪 Test everything** (Advanced → ⋯ More, or `python -m akowe selftest`): a real self-test in a separate
  *"Self-test <date>"* project — kernel checks, then a two-chapter book through the real operations, exports re-read by
  independent parsers, quality checks and final readiness. Fixed text by default (**MANUAL (no AI)**, a few seconds);
  tick **Use my AI slots too** (`--ai`) to really ask your AI. Report: `reports/selftest-<stamp>.md` / `.json`.

### AutoInjector and Akọwe: the connection

Usually there is nothing to do: when AutoInjector starts Akọwe it connects them by itself (AI-1 = Claude, AI-2 =
ChatGPT, AI-3 = Gemini). The **📖 Akọwe panel** in the 🤖 AutoInjector tab shows it:

- **Header:** a health dot (green = all good, amber = waiting, ⚠️ = something to fix, grey = bridge off), the state
  (Off / Starting / Not connected / Connecting / Connected / Working / Problem), **🔗 Connect Akọwe**, the **Bridge**
  switch, **📋 Copy diagnostics** and ▾ / ▸ to fold it into a slim status bar.
- **Your AIs** (Ready / Not loaded / Busy / Not active), a **Connection check** row of chips, **🧪 Test the connection**
  (a real round trip through every Active AI, with a report in the logs folder), **Now working on** (the current step,
  N need your OK, ✅ Review & approve) and the **Book checklist**.
- **🔗 Connect Akọwe** is for an Akọwe you started on its own: it opens your browser at Akọwe with a one-time pairing
  code (12 characters, 2 minutes, single use); Akọwe trades it for the connection key itself, so you copy nothing and
  the key never goes into an address. If Akọwe isn't running, **▶ Start Akọwe for me** starts it.
- Problems are shown on the exact element with **Where / What happened / How to fix** and 🔁 Try again.
- **🆕 Fresh chat for Akọwe** (after 15 requests or ~300,000 characters, and **and for every new book**) is set here.
- While Akọwe waits for an answer, that AI's card shows *"📖 Akọwe is using Claude right now…"* — don't type in that
  AI's window until it is done. A reply to an Akọwe request is never relayed to the other AIs.

### AI slots: API keys, web sessions and the cost cap

Akọwe has three AI slots (AI-1, AI-2, AI-3) in **⚙️ Settings**. They are optional: without one, every creative step
offers a **Manual candidate** form so you write it yourself; checks, tracking and exports never need AI.

- **AutoInjector web sessions** (the default inside AutoInjector, adapter `autoinjector`): the ChatGPT, Claude and
  Gemini sessions you are signed in to. Each slot shows a status strip (Not set up, Needs connection key, Connected ·
  Ready, Busy, 🔧 Being repaired, Needs you, Not working, Error). A slot may list `roles` (operation IDs such as `C02`
  or set letters such as `B`) to route that work to it.
- **An API key:** the bundled adapter uses Anthropic's Claude (default model `claude-opus-5-5`); install the optional
  SDK with `python -m pip install --upgrade anthropic` and enter the key in Settings (kept in a local secret file, never
  in project data or exports) or set `ANTHROPIC_API_KEY`.
- **Cost cap:** with a cost ledger set for the month, every paid call first reserves its worst-case cost; when the cap
  has no room the work is held (`QUOTA_EXCEEDED`) and the AI is not called. Paid generation is never silently retried
  after an ambiguous timeout.

### 🤖 Claude Code helpers (optional, makes books faster)

When Anthropic's **Claude Code** command-line tool is on your PC and signed in, Akọwe runs small side jobs through it
(3 helpers at once by default, 1–5) while the web AIs do the main writing: **research ahead** with real sources (each
note labelled fact, disputed, legend or invented), **fact checks** with sources, the trade card, **checks side by side**,
the **"sounds like AI"** pass, planning the next chapter early, filling the Book Bible side by side, extras in the
background, and specialist reviewers (dialogue, senses, subtext). It uses your own Claude plan and shares its limits.

Set it up in **⚙️ Settings → 🤖 Claude Code helpers**: **⬇ Install Claude Code** runs Anthropic's official installer,
**⌨ Open Claude Code** opens a window to sign in once, then **↻ Check again** should say *"✔ Claude Code … found, signed
in"*. Without it nothing breaks — every job goes to the web AIs. Each job runs in its own empty folder with no
file-editing or command tools; the log keeps only codes, counts and times.

### How work flows inside Akọwe

- Every piece of a book is a **record** (a character, a place, the premise, a chapter). **CREATE** makes an immutable
  **draft**; **VALIDATE** runs the checks; **ACCEPT** approves that exact version (some steps — protected canon changes,
  polish, release — also need a recorded approval for that exact candidate). **UPDATE** makes a new version; approved
  content is never edited in place.
- The approved records are the book's **canon**. Every record pins its inputs by version and SHA-256: when an approved
  input changes, what was built from it is marked **STALE**. Retries are safe (each submit carries an idempotency key).
- The project's **feature manifest** selects art, magic, mystery, foreshadowing, character arcs and release profiles
  (manuscript PDF, print interior, print wrap cover, EPUB, DOCX); disabled features answer NOT_APPLICABLE.
- **H10 Final Readiness** says READY only when every chosen mandatory check passes against the exact exported files.

Akọwe is built from the **Akọwe Final Build Plan** (contract `BF-IRB-1.0.0`, closure revision `BF-CLOSURE-1.1`): one
application with **11 independently owned modules (A–K) and all 142 operations**, sharing a transactional storage
kernel. Every operation supports CREATE / UPDATE / READ / VALIDATE / ACCEPT and can be run on its own.

| Set | Workspace | Operations |
|---|---|---|
| A | Universe / bible | characters, species, worlds, locations, governments, factions, cultures, religions, magic, technology, weapons, items, history, timeline, languages, economy, laws, relationships (A01–A18) |
| B | Planning | premise, genre/tone, main plot, subplots, arcs, structure, conflicts, mystery, foreshadowing, story timeline, chapter outline, scenes, pacing, ending (B01–B14) |
| C | Writing | context loader, chapter/scene/dialogue/description/action/emotion/transition/opening/ending writers, rewrite, writing style (C01–C12) |
| D | Art | visual style, character/environment/creature/item art, scene illustration, comic panels, composition, consistency checks, cover art, maps (D01–D12) |
| E | Story state | character, location, timeline, relationship, knowledge, injury, inventory, magic, plot-thread, unresolved-event, continuity and canon-vs-manuscript tracking (E01–E12) |
| F | Editing | developmental, structure, pacing, characterization, dialogue, prose, repetition, clarity, grammar, transition, line edit, final polish (F01–F12) |
| G | Assembly / export | compile, ordering, illustrations, layout, typography, title pages, TOC, front/back matter, cover, **PDF / EPUB / DOCX**, print spec (G01–G14) |
| H | Quality | read-through, canon, plot, arcs, missing/duplicate content, art, layout, TOC, file integrity, final readiness (H01–H10) |
| I | Storage / context | canon DB, schemas, registry, validation, missing info, retrieval, context packages, approvals/locks, history, completion, dependencies, provenance, compression (I01–I15) |
| J | Reconciliation | contradictions, cross-bible checks, duplicates, reconciler, minimal-change solver, ripple analysis, patches, canon updates, impact, revalidation, decisions (J01–J11) |
| K | Orchestration | projects, scheduler, router, dependency resolver, job queue, auto/manual mode, retries, progress, approval checkpoints, pause/resume, model/tool selection, cost control (K01–K12) |

### Known limits

- Exports use the PDF base-14 fonts (Times / Helvetica / Courier), not embedded, so print interiors fail the H09
  font-embedding check until font embedding is added. (Accented letters get a font that has them.)
- The official EPUB validator **EPUBCheck** is optional. Without it the EPUB is still checked by Akọwe and the report
  notes "not checked by EPUBCheck". To add it: install Java 11+, unzip EPUBCheck from
  <https://www.w3.org/publishing/epubcheck/> into `akowe/tools/` (so `akowe/tools/epubcheck-<version>/epubcheck.jar`
  exists), or set `AKOWE_EPUBCHECK` to the jar or program, and restart Akọwe.
- Single-author local use: no multi-user server or cloud sync. The server listens only on `127.0.0.1`.
- Everything has been tested with stand-in AIs; real books with the real websites are the real test.

### Renamed from BookForge

Akọwe was called BookForge until 25 October 2026. An existing install keeps everything; nothing is deleted:

- **Data folder:** `%LOCALAPPDATA%\Bookforge` (elsewhere `~/.local/share/bookforge`) is moved to `%LOCALAPPDATA%\Akowe`
  (`~/.local/share/akowe`) on the first start, Python environment included. If it cannot be moved it is copied and the
  old folder gets a `MOVED-TO-AKOWE.txt` note. `bookforge.sqlite3` becomes `akowe.sqlite3`; old backups still restore.
- **Books folder:** a folder you chose stays. Without one, an existing `Documents\BookForge Books` keeps being used.
- **Saved books:** `book.bookforge` files still open; the next save writes `book.akowe`.
- **Keys:** `~/.bookforge/secrets.json` is copied to `~/.akowe/secrets.json`, so the pairing survives.
- **Environment variables:** `AKOWE_*` (`AKOWE_PORT`, `AKOWE_DATA`, `AKOWE_BOOKS_DIR`, `AKOWE_AUTOSAVE`,
  `AKOWE_SECRETS`, `AKOWE_EPUBCHECK`, …); the old `BOOKFORGE_*` names are still read when the new one is not set.

## 9. 🎨 Images

The **🎨 Images** tab makes pictures on your own PC. Step-by-step Windows setup (Stability Matrix, the one-click
ComfyUI install, or a standalone Forge / A1111 / ComfyUI): **[docs/STABLE_DIFFUSION_SETUP.md](docs/STABLE_DIFFUSION_SETUP.md)**.

- **Engine:** **Stable Diffusion** on your PC (Forge, reForge, A1111, SD.Next or ComfyUI, also through Stability
  Matrix), **ChatGPT** (it draws in its own pane, 30–180 s per picture, one at a time), **💳 OpenAI** (paid, your own
  key) or **Auto**.
- **Connect:** **🔍 Find my SD app** checks your PC (Forge / A1111 / reForge / SD.Next on ports 7860–7865, ComfyUI on
  8188 / 8000) and says which app answers ("✔ Connected to Forge on :7860 — model X") — or, for a WebUI started
  without `--api`, exactly what to tick in Stability Matrix or put in `webui-user.bat`. **🧪 Test** makes one picture.
- **⚙ Start & install** starts a Stability Matrix package (Forge, reForge, A1111, SD.Next, ComfyUI) hidden with the API
  on, restarts it after a crash and stops it on quit — or **⬇ Install Stable Diffusion** downloads the official ComfyUI
  portable (GPU and disk check, resumable, verified) and a starter model. *Advanced: another server* connects an SD
  app on another PC.
- **🖌 Generate:** prompt, negative prompt, style chips (📷 Photo-real, 🎬 Cinematic, 🖊 Illustration, ✨ Anime,
  🖌 Painting), size, checkpoint, VAE, sampler, steps, CFG, seed, batch, progress and Stop. **Good pictures by
  default:** AutoInjector sees the model family (SDXL, SD 1.5, Pony, Flux) and uses its own sizes, best sampler,
  steps, CFG and a sensible "things to avoid" list; long descriptions are shortened for the model, looks first.
- **🧩 LoRAs:** a LoRA browser with search, "fits this model", ★, previews, the base model and trigger words; each
  chosen LoRA gets a weight slider and its trigger words. A red warning shows when a LoRA was made for another kind of
  model. Model files are never changed (only their small header is read).
- **🔒 Character locks:** LoRA + trigger words + fixed looks (or a portrait) for one character — the same face every
  time. In a ⚡ book run each character's portrait becomes its lock; avatars bring their own lock (see
  [§12](#12--avatars)).
- **📚 Library:** checkpoints, LoRAs, embeddings and VAEs from Stability Matrix's `Data/Models`, the "stuff and thing"
  model folders and folders you add, with your tags, collections, ★ and notes (`sd-library.json`).
- **🧩 Add-ons:** the extensions of Forge / A1111 / SD.Next or ComfyUI's custom nodes — useful ones listed (ADetailer,
  Regional Prompter, Dynamic Prompts, Ultimate SD Upscale…) with Install, Update and Remove. Something you turn on that
  the SD app lacks is left out with a ⚠ line and a **🧩 Install it** button.
- **Everything is saved with each picture** in `stuff and thing/images/`: the settings inside the PNG and in a `.json`
  next to it (the real seed, model and hash, LoRAs, who asked). **Settings used** shows them; **♻ Remake** and
  **🎲 Variation** reuse them. **💾 Recipes** are named sets of settings (with starters per model family); **📖 Book
  pictures use** picks the checkpoint or recipe for Akọwe's pictures.
- **🧑‍⚖️ Judge** asks an AI (Claude Code on your PC, a Claude or ChatGPT pane, or a local vision model) to score a
  picture and say keep / fix / redo; **🔁 Make it better** changes the settings it suggests and tries again (up to 3
  rounds); **Make 4, pick the best**. Each judgement uses one AI answer. When a web pane judges, AutoInjector uploads the
  picture into a new chat and checks it really shows there before asking.
- **Reference views** for a character: a portrait, any of ten full-body views (front, ¾ front, side, ¾ back, back,
  idle, draw, attack, dash, defend), all ten as one series or one turnaround sheet — what Akọwe's Character Forge asks
  for.
- ComfyUI workflow `.json` files in `stuff and thing/workflows/` are listed in the tab.
- If ChatGPT changes its page and its pictures stop being picked up: 🎯 on ChatGPT's pane → **Generated picture**.

**💳 OpenAI pictures** (paid, your API key): get a key at platform.openai.com → API keys (and add credit). In
🎨 Images → **💳 ⚙ OpenAI pictures** paste it → **💾 Save key** (kept sealed on this PC), tick **Use OpenAI pictures**,
**✔ Check key** (free). Pick **Engine: 💳 OpenAI**, or tick **Use OpenAI for book pictures**. Model (default
`gpt-image-1`), quality and **Pictures per month** (default 30 — at the limit it stops, so there is no surprise bill).

## 10. 🎬 Video

The **🎬 Video** tab makes short clips on your own graphics card. It has three views: **🎬 Make video**,
**🎞 Trailer** and **⚙ Setup & models**. Full details: **[docs/VIDEO_API.md](docs/VIDEO_API.md)** (§7 trailers,
§8 FramePack).

**Two engines** (the **Video engine** picker: Auto / ComfyUI + Wan / FramePack):

- **Wan on ComfyUI** — the same ComfyUI 🎨 Images installs and starts. Wan 2.2 TI2V 5B does text → video and
  picture → video (about 12 GB of graphics memory); Wan 2.1 T2V 1.3B does text → video (about 8 GB). The models
  download inside the app (resumable, size-checked). Making a video starts ComfyUI by itself when nothing answers.
- **FramePack** — the FramePack you **already have** (Stability Matrix's `Packages\FramePack`, or a folder you choose).
  Nothing is downloaded: it runs offline with FramePack's own Python and keeps its models loaded between videos.
  **Auto** picks FramePack when it is found and Wan isn't installed.

**⚙ Setup & models** says what is missing in plain words: ComfyUI found / running / too old, each Wan model
(**⬇ Download**, or **⬇ Install ComfyUI + video model** on a PC without ComfyUI, **▶ Start ComfyUI**), and a
**FramePack card** (found or not, its folder and Python, each model ✔ / ✖, **▶ Load FramePack**, **🧪 Test** — a
2-second clip — **📂 Choose FramePack folder** and **⏏ Unload**).

**🎬 Make video:** **✍ Text → video** (with FramePack a picture is made first with 🎨 Images, then brought to life) or
**🖼 Picture → video** (drop a picture, choose a file or pick from the 🎨 gallery). Prompt, negative prompt, a character
lock, purpose (Free / Character clip 4 s / Trailer shot 5 s) and each engine's own settings. Progress, **Stop**, a
player, the gallery and **♻ Remake**. Clips are saved in `stuff and thing/videos/` with a poster picture and a `.json`
of everything that made them; **💾 Recipes**, **🧑‍⚖️ Judge** (an AI looks at a contact sheet of frames, plus a frame check
that needs no AI) and **🔁 Make it better** work as for pictures.

**🎞 Trailer** joins **shots** (a prompt or a picture, 1–5 s each) and **title cards** (text on black) into one trailer
with fades and optional music. Finished shots are kept, so after a Stop **🎞 Make trailer** continues. The join needs no
extra program: AutoInjector records the timeline as **WebM** and adds an **MP4** when it finds ffmpeg. Saved in
`stuff and thing/videos/trailers/<book>/`. Akọwe's 🎬 Trailer page plans trailers through the bridge.

**🩺 Test pictures & video:** *Quick* checks that everything is reachable; *Full* makes one picture, one clip and a
tiny trailer, and each ❌ says what to try. Video on a real graphics card is not yet fully confirmed (it is tested with a
fake ComfyUI and a fake FramePack runner); this test shows what works on your PC.

## 11. 📺 YouTube

A faceless, automated channel made from the tools already in AutoInjector, with 🎩 Alfred keeping the calendar. Full
technical detail: [`desktop-app/YOUTUBE.md`](desktop-app/YOUTUBE.md).

1. **📡 Channels → ＋ New channel:** a name (each channel needs its own), topic, audience, tone, Shorts or long videos,
   voice, picture style, host, key facts and when to publish (for example Mon / Wed / Fri at 5 pm). Or open
   **🤖 Autopilot → ✨ Suggest a set-up**, choose **＋ a new channel** and let the AIs fill it in from one sentence (you
   see it as a preview first). The **📅 Calendar** starts today; a slot that passed with nothing made shows as ⌛ Missed.
2. **Episodes are made ahead of time, while the PC is idle:** idea → script (the channel's writer AI, checked by a
   second AI) → voice → pictures and clips → video with captions → thumbnails → title, description and tags. Every step
   is saved, so ⏹ Stop loses nothing; a failure is retried later.
3. **✔ Review:** watch it, look at the thumbnail and text, then ✔ approve, ✏ edit, 🔁 remake a part (or one scene's
   picture) or ✖ drop. Nothing is published unless you approve it (or choose *Publish for me* — only when every check
   passes and a second AI reviewed it — or turn on 🤖 Autopilot).
4. **⚙ Settings → 🔗 Connect YouTube** with your own Google account and your own Google Cloud OAuth client ("YouTube
   Data API v3", a "Desktop app" client; the tab explains it) to upload and schedule. Until Google verifies your app,
   uploads stay private. Without it, the video, thumbnail and text are saved in the channel's folder with a
   `HOW-TO-UPLOAD.txt` (*Export only*).

The tab has **Episodes · Review · Calendar · Channels · Settings** and views for the extras. YouTube's "altered or
synthetic content" label is on by default; music only comes from files you supply; topics and scripts are never
repeated; the daily API quota is respected (an upload costs about 1,600 of 10,000 units).

**The 19 extras**

| Group | Extra | What it does |
|---|---|---|
| 📈 Insight | Learn from your numbers | YouTube Analytics → lessons (length, hook, where viewers leave, titles, times, topics) fed into new scripts |
| | Thumbnail / title A/B test | alternates two versions in fair time windows and keeps a winner only when the numbers prove it |
| | Topic research | an AI that browses gathers facts with sources, angles and myths before the script |
| | Trend radar | while the PC is idle, finds timely ideas for your niche and offers the best one (nothing is made without a yes) |
| | Dashboard | the channel's health at a glance, also on the phone |
| ✍ Content | Fact checks | a second AI lists the claims with sources; dead links are "unsure"; sources go in the description |
| | Series and playlists | 2–12 planned parts with recaps, "(Part N of M)" titles and one playlist per series |
| | Pronunciation dictionary | `word = say` for the voice; the text keeps its spelling |
| | Story Shorts | a story channel's next ~60 s episode, kept consistent (and linked to an Akọwe book's story map) |
| | Debates | two AIs argue, a third judges, each with its own voice |
| | Remix | a Part 2 or a Short from your best videos |
| 🎞 Media | Shorts from long videos | 1–5 Shorts cut from whole scenes, re-framed 9:16 with big captions |
| | Brand kit | your logo watermark, fonts, colours and an intro sting |
| | Recurring AI host | a made-up presenter with the same face (character lock, one seed, a reference picture), animated when 🎬 Video is set up |
| | Key-moment cards | animated callouts for numbers, quotes and place names |
| 🔗 Reach | Book → channel | Akọwe books become episodes: the trailer, the story in 60 s, a chapter read aloud, character spotlights |
| | Languages | translated titles, descriptions and caption tracks, and sister channels with a re-voiced copy |
| | Comment drafts | a pinned comment and reply drafts for new comments — nothing is posted without your OK |
| | Phone control | the review queue with the video, approve / remake / reschedule / drop, the dashboard and alerts |

**🪪 Channel profiles:** one per channel (📡 Channels → a channel → 🪪 Profile): about and age profile, the host and their
pictures, key facts kept consistent across episodes, sister channels, and duplicate / export / import.

**🧩 ComfyUI workflows, built for you:** AutoInjector reads your ComfyUI's installed nodes and builds each channel's
picture, host, clip and thumbnail workflows only from what exists (IPAdapter for the host's face, Wan 2.2 / 2.1 for
clips, an upscaler for thumbnails), with plain fallbacks when something is missing. ⤓ Export a workflow to edit it in
ComfyUI and ⤒ Import it back. ComfyUI off or failing → the normal 🎨 Images / 🎬 Video way and a ⚠️ review note, never a
failed episode.

**🤖 Autopilot and 🗳 Round Table** (🤖 Autopilot page, per channel, **Off** until *you* switch it on — Alfred cannot):
with Autopilot, Alfred runs the channel himself within **daily caps** (1 upload, 20 replies, 3 remakes, 80 AI calls, 60
changes by default). With Round Table, only what at least **two of ChatGPT, Claude and Gemini** agree on (voted blind)
is done. The checks before an upload always run first and no vote can override them. Every change is in the log with
**↩ Undo** (an uploaded video can be set back to private; a video is never deleted). **⏹ Stop** works from the tab, the
phone, or by telling Alfred "stop". Removing a channel or connecting YouTube always asks you.

**What you set up:** an AI to write (a signed-in pane, or Alfred's local model), a voice (see [§15](#15--voice-and-the-microphone)),
Stable Diffusion (🎨 Images) and ffmpeg (found like the trailer finds it; `AUTOINJECTOR_FFMPEG` overrides). 🎬 Video only
when you want clips. Channels and episodes live in `stuff and thing/youtube/` (`AUTOINJECTOR_YT_DIR` overrides).

## 12. 🧑‍🎨 Avatars

Characters you can use anywhere, who keep the same face. Full technical detail:
[`desktop-app/AVATARS.md`](desktop-app/AVATARS.md).

1. **Create:** type an idea and press **🧠 Plan with the 3 AIs**. ChatGPT, Claude and Gemini each pitch a full
   character — looks, personality, background, wants and fears, how they talk — then vote (or merge the best of each).
   The pitches sit side by side: **take this** on any part. What you typed yourself is never overwritten, and every
   field records who wrote it.
2. **Face:** make the reference pictures (front, three-quarter, side) and pick the ones you like. A photo of a real
   person needs the **"this is me, or I have permission"** tick.
3. **Pictures:** choose outfit, pose (or copy a pose from a photo), place, expression, camera, lighting and style.
   Each picture gets a **same-person score**; a miss is remade once by itself. Save outfits, poses and places you like.
4. **Use it:** 📖 send it into an Akọwe book (empty fields are filled; your text is only changed where you tick), make it
   a 📺 channel's host, pick it in 🎨 Images or 🎬 Video, or 🎬 animate a picture. Alfred (`av.*` tools) and the 📱 phone
   can do all of this too.

**How the face is kept:** the strongest method your Stable Diffusion really has is used — ComfyUI **InstantID** →
**PuLID** → **IP-Adapter FaceID** → **IP-Adapter Plus Face** → Forge / A1111 **ControlNet** face reference →
**img2img** → the **seed** alone — plus an openpose pose and a face pass when installed. The **Look** section says which
method is in use and exactly what to install for a better one. Avatars live in `stuff and thing/avatars/<id>/`
(`AUTOINJECTOR_AV_DIR` overrides); a removed avatar is moved to `.removed/`, never deleted outright.

**The 22 extras**

| Group | Extras |
|---|---|
| ⭐ Keep it safe | 1 🔄 **Update everywhere** after a face or name change (tick the book, channel host, lock, pictures to redo) · 2 **📦 `.avatar` backups** to move or share (an import is always a copy) · 3 **History** with undo of any version · 4 **Consistency check** (✔ Fix or Ignore) · 5 **📚 Library tools**: search, ⭐ favourites, tags, collections, gallery filters, ⚖ compare, keep the best |
| 🗂 Sheets & tools | 6 **Model sheet** (PNG + PDF) · 7 **Expression sheet** (3×3) and **outfit lookbook** · 8 **📸 Photo shoot**: outfits × places × poses made while the PC is idle, best try marked · 9 **Life stages** (child, teen, adult, elder) · 10 **Group scenes** (a side-by-side composite when ComfyUI can't do it for real — it says so) · 11 **Cut-out, upscale, crop** (a new file; the original stays) |
| 🙂 Easy | 12 **Templates** (hero, villain, host, mascot…) and **🎲 Surprise me** · 13 the **step bar** and **what's missing** meter with ✨ Fill the gaps · 14 **💬 Say it in plain words** and **🔁 Again with…** · 15 **Drag & drop** a photo onto Pose / Outfit / Place / Face, Ctrl+Enter to make the picture · 16 **🎙 Interview** your character (new facts are only suggestions) |
| ✨ Alive | 17 **A voice** with ▶ Hear it · 18 **Talking clip** (voice + moving picture; the lips don't follow the words) · 19 **Round Table picks** (two of three AIs agree → ⭐) · 20 **Trading card** · 21 **Profile card** · 22 **Short story spark**: the AIs pitch stories starring your avatars; 📖 Make it in Akọwe starts the book |

## 12b. 🎛️ Studio: one idea → everything

One idea, many finished things — a book with a cover and trailer, a YouTube series, a character with stories and
cards — made by the other tabs, in the right order, mostly by themselves. The 🎬 **Studio** tab is the first tab.

1. **Start:** describe the idea once. Either pick a **template** (Story → book + cover + trailer · Idea → YouTube
   series · Book → YouTube channel · Character → short stories + cards · Short story collection · One video) and press
   **📋 Start from this template**, or press **🧠 Plan with the 3 AIs**: each ticked AI pitches a plan, they vote, and
   the winner arrives as a draft (if the AIs can't be reached you get a plain plan from your words and are told so).
2. **📋 Plan:** edit everything — the title, logline, cast, and the steps: rename, change the kind, what each step
   waits for, move up / down, add or remove, and per step **✅ Go ahead** (runs by itself) or **✋ Ask me first**.
   Your edits are yours: a later AI plan never replaces them — it is shown next to yours (**Use their plan** /
   **Keep mine**). Nothing runs until you press **▶ Run**.
3. **🗂 Board** and **⏱ Timeline:** every step's state (waiting, working with % and time left, ✋ needs you, done,
   failed) and the whole project's time left, learned from how long your own runs took. **✔ Go ahead** on a step that
   waits, **🔁 Retry** / **⏭ Skip** a failed one (the error says what to do in plain words), **🔁 Redo** a done one.
   **⏸ Pause** lets the step that is working finish; **⏹ Stop** stops now — everything made so far is kept, a book
   the story step was writing is cancelled in 📖 Akọwe too, and the project reads **⏹ Stopped** until **▶ Resume**.
4. **🖼 Assets:** everything the project made (books, pictures, avatars, clips, episodes, exports), filtered by kind or
   step; **open it in its workshop** (the Akọwe book, the 🎨 picture, the 📺 episode…) or open the file.

**What asks you first:** anything public (an upload or post) always waits for your OK unless you set that step to
✅ Go ahead yourself — and ✔ Go ahead on an upload asks once more. Long graphics-card work (about 20 minutes or more)
asks too. Starting a **story** or **collection** step counts as your OK as the author, the same as pressing
⚡ Make a book for me (the step says so). Steps that need the graphics card run one at a time across all projects;
steps marked "when idle" wait until nobody has used the PC for a while. A step that needs something set up first
(Stable Diffusion, YouTube sign-in…) stops with ✋ and says what; **🔁 Try again** once it is done.

**Safe across restarts:** each project is saved after every change (`stuff and thing/studio/<id>/project.json`, with a
`.bak`; `AUTOINJECTOR_ST_DIR` overrides). If the app closes mid-step, that step simply starts again on the next run
(steps remember what they already finished). **🗑 Remove** moves a project to `studio/.removed/`; what it made stays
in its own tab. 🎩 Alfred can do all of it (`st.*` tools — starting, planning, editing, running, approving) and the
📱 phone has a 🎛️ Studio screen (projects, the stage board, ✔ Go ahead / ⏸ / ⏹ / 🔁 / ⏭).

**For developers:** `st-store.js` (projects on disk, the stage graph), `st-flow.js` (the runner: order, gates,
pause / resume / stop, restart safety, idle and graphics-card rules, estimates), `st-main.js` (the `st:*` IPC
channels), `st-studio.js` (the tab), `st-phone.js` + `phone-st.js` (the phone). The step kinds themselves (what a
"cover" or "episode" step really does in the other tabs) live in `st-kinds.js`. `AUTOINJECTOR_ST_DEMO=1` swaps in
small demo kinds that only write text files — for tests and trying the tab out.

## 13. 🎩 Alfred, your assistant

Alfred can use everything in AutoInjector for you: your Akọwe books, pictures, video, YouTube, avatars, the three AI
panes, saved states and the output folders. He is **off** until you turn him on. Full guide, including installing a
local model on Windows: **[docs/ALFRED.md](docs/ALFRED.md)**.

- **Switch:** **🎩 Alfred: Off / On** in the title bar. Off = the app behaves exactly as without him. On = his panel
  docks on the right, on every tab, and the app moves over to make room. **Ctrl+Shift+A** (Cmd+Shift+A on a Mac) or
  **▸ Panel** shows / hides it; **×** hides it while he stays on. You talk to him in the panel and set him up in the
  **🎩 Butler section** of the 🤖 AutoInjector tab.
- **8 big buttons:** 🧑 Make a character, 🎨 Make a picture, 🎬 Make a video, 🖼 Design a cover, 📖 My book,
  ✍ Continue / make my book, 🩺 Check everything, ❓ Everything I can do (a searchable list). Or just ask in your own
  words.
- **One-button AI setup** (🎩 Butler section): **▶ Start Alfred** uses what is already downloaded (finds and starts
  Ollama, picks your best model); **⚡ Set up (first time)** installs Ollama and a model that fits your PC;
  **🩺 Check everything** has one-click Fix buttons; **🔎 Find & download more models** rates models for your PC
  (★★★ / ★★ / ★ / ✖), including uncensored ones.
- **His AI ("brain"):** a local model through Ollama (`http://127.0.0.1:11434/v1`, for example `ollama pull
  qwen2.5:7b`; nothing leaves your PC), an AI you connect with a key, or one of the web panes — **⚙** in his panel. If
  it can't be reached he says so in plain words; everything else keeps working.
- **👥 Alfred's team:** several local models at once, each for its own job — 🎩 **Butler** (talks with you),
  🧰 **Assistant** (does jobs in the app), 🎬 **Director** (plans big jobs and hands out the steps), 🎨 **Prompt writer**
  (writes picture and video prompts) and 😈 **Bad boy** (uncensored, text only, within your book's content limits).
  Say who you want ("director, plan my book launch"). Each role shows ★1–5 for how well each model on your PC fits;
  **✨ Pick the best for each role**. A role left empty uses the Butler's model, and only one big model is kept on the
  graphics card at a time. A line at the top of the 🤖 tab says whether the team is ready.
- **"I will…" cards:** looking runs directly; anything that changes or creates something shows an **"I will: …"** card
  and runs only after **✔ Do it** (optional *Always allow* for harmless jobs like making a picture). He never approves
  your book drafts or gets around Akọwe's approvals. At most 8 steps per request, timeouts, **■ Stop** any time.
- **What he can do:** books (status, ⚡ Make a book with your ✔ as the consent for that one run, pause / resume /
  cancel, profile, character sheets, story rules, a chapter rewrite that waits for your approval, the report, saving);
  pictures (every Stable Diffusion setting through `sd_call`, character locks, the library, judge, make it better);
  video (`generate_video`, `video_call`, `make_trailer`); Character Forge dossiers; YouTube (`yt.*`) and Avatars
  (`av.*`); the AI panes (`ask_ai` asks an AI and waits for its answer, send, read, health, check-in); files and logs;
  💾 saved states. `app_info` / `app_control` reach every other control of the app (about 380 actions, the same
  handlers as the buttons). A few things are deliberately off-limits — saved passwords and keys, the phone/LAN switch,
  opening any web address, free command execution, developer tools — each with its reason in
  `desktop-app/alfred-app-actions.js`.
- **🧪 Open Interpreter** (optional) only if you tick it in ⚙ — and then he always shows the exact code first.
- **Records:** every action goes to the Activity log (the tool, a fixed title and the outcome — never your words,
  prompts or keys) and, for books, to the Akọwe journal; **What Alfred did** in his panel lists them.
- **Notices** (no AI involved, with "Tell me when something happens" on): an AI pane broke or was fixed, a book run
  paused / needs you / finished, a picture finished — at most one of each every 5 minutes.

### 🧰 Tool servers (MCP)

AutoInjector can use outside **tool servers** that speak MCP (the Model Context Protocol), the same kind Claude Desktop
uses: one for your files, one for a database, one for a web service. Nothing runs until you add one.

- **Add one:** 🎩 Butler section → ⚙ More settings → **🧰 Tools** → **➕ Add a tool server**: a name, a command line (for
  example `npx -y @modelcontextprotocol/server-filesystem C:\Users\me\Documents\Books`) or a web address, and optional
  keys (`NAME=value` for a program, `Authorization: Bearer …` for a web address). Press **➕ Add and start**.
- Each server shows its state in plain words (**connected · 12 tools**, or what went wrong), its tools, and **▶ Start /
  ■ Stop / ✖ Remove**. A server you started starts again next time.
- **Alfred** sees the tools (`mcp_tools`) and uses one (`mcp_call`) only after an "I will" card that names the server,
  the tool and the arguments; a tool call can **never** be "always allowed". The arguments are checked against the
  server's own schema first.
- **Safety:** a command-line server is a program on your computer with your permissions — add only ones you trust, and
  give a filesystem server only the folders it needs. Keys are stored encrypted and never shown, logged or sent to the
  AI. 90 s to start, 60 s per call; a crashing server is restarted at most 3 times a minute.

## 14. 📱 Your phone

Use AutoInjector from your phone, on its own screen made for a thumb; the PC does all the work.

- **Pair it once:** on the PC press **📱 Phone** (in the side panel), tick **Let my phone connect** and point your
  phone's camera at the code. Add it to your home screen (iPhone: Share → Add to Home Screen; Android: ⋮ → Add to Home
  screen). The first time Windows may ask whether AutoInjector may use the network — choose **Allow** (private
  networks). The phone and PC must be on the same Wi-Fi.
- **Five tabs:** **🏠 Home** (the book's progress, ⏸ Pause / ▶ Continue, what needs you, which AIs are on), **💬 Chat**
  (talk to the three AIs, a big ⏹ Stop), **📖 Book** (the book's questions with big answer buttons, and a comfortable
  chapter reader), **🎩 Alfred** (anything he wants to *do* still waits for your OK on the PC) and **🔔 Alerts**. Plus a
  **📺 YouTube** screen (review queue with the video, approve / remake / reschedule / drop, the dashboard, ⏹ stop
  Autopilot) and a **🧑‍🎨 Avatars** screen (browse, make a picture, see the same-person score) and a **🎛️ Studio** screen (your
  projects, each one's steps, ✔ Go ahead on what waits, ⏸ Pause / ⏹ Stop / 🔁 Retry / ⏭ Skip).
- **🌍 From anywhere (Tailscale):** install the free Tailscale app on the PC and the phone with the same account; the
  📱 Phone window then shows a **From anywhere** code. **🔒 Turn on the secure link** makes an `https://…ts.net` address
  through Tailscale — on it the phone's own 🎤 works inside the app, it installs as a real app, and YouTube alerts can
  arrive as push notifications. Tailscale links only your own devices; nothing is opened to the internet.
- **Safe by design:** off until you turn it on; only a phone that scanned the code can connect; the phone cannot open,
  change or delete files, run commands or change settings. **🔒 Un-pair all phones** makes a new code.

## 15. 🎤 Voice and the microphone

- **🎤 in the top bar:** click and speak (it turns red and counts the seconds), click again and your words are typed into
  the AIs. The box beside it picks who hears it: **All**, one AI, or 🎩 Alfred. **Esc** stops without sending. **🎤 in
  each AI's header** sends to that AI only.
- **◀ 🔊 ▶ on each AI** steps through its replies; **🔊** reads one aloud and **⏹** stops.
- **Speaking to the AIs** needs the free, offline **voice engine** (Setup Wizard → 📦 Installs → "Voice engine"). The
  first time it downloads the speech model (about 150 MB). What you say stays on your PC; the log notes only that
  something was heard.
- **Hearing the replies** needs nothing: it uses your system's built-in voices.
- **✨ Better voices (free):** System AI → 🔊 Voice → ✨ Better voices lists good free Piper voices (British and American,
  men and women) with **▶ Sample**, **⬇ Download** (60–115 MB each, into `stuff and thing/models/voice`, then offline)
  and **Use for…** (Alfred, ChatGPT, Claude or Gemini each get their own voice). They run on the processor, leaving the
  graphics card free.
- **✨ Best quality (optional): Kokoro** — **Install best-quality voice (Kokoro, ~350 MB)**, tick **Use it**, choose
  **Processor** (recommended) or **Graphics card**, and a Kokoro voice per speaker. Any problem falls back to Piper, then
  to the system voices.
- Alfred (the butler) can also **speak his replies aloud** and take a goal by **🎤 Talk** in the System AI panel's
  🔊 Voice section. How the voice engine works: [§20](#voice-shim).

## 16. 📁 Where things are saved

| What | Where |
|---|---|
| Pictures, videos, trailers | `stuff and thing/images/`, `stuff and thing/videos/` (`videos/trailers/`) |
| Files the AIs give you | `stuff and thing/ai-work/<the AI>/` |
| Models (pictures, video, Ollama, voices…) | `stuff and thing/models/` |
| ComfyUI workflows | `stuff and thing/workflows/` |
| YouTube channels and episodes | `stuff and thing/youtube/` (one folder per channel) |
| Avatars | `stuff and thing/avatars/` (one folder per avatar) |
| 🎛️ Studio projects | `stuff and thing/studio/<id>/` (`project.json` + the step files; removed ones in `.removed/`) |
| Reports, test results, support reports, logs | `stuff and thing/logs/` |
| Your books (one folder each) | `Documents\Akowe Books\` — change it in Akọwe → ⚙️ Settings → 📁 Where books are saved |
| Akọwe's working data, settings and backups | `%LOCALAPPDATA%\Akowe` (Windows), `~/.local/share/akowe` (elsewhere) |
| AutoInjector's settings, sign-ins, transcript | Windows `%APPDATA%\autoinjector-desktop\`, macOS `~/Library/Application Support/autoinjector-desktop/`, Linux `~/.config/autoinjector-desktop/` |
| Your 💾 saved states | `saved-states/` in that same folder (one file each) |
| Manager task folders | `Documents/AutoInjector Projects/` |

**"stuff and thing"** is one folder inside the AutoInjector folder that holds everything the app makes or downloads:
`images/`, `videos/`, `books/`, `uploads/`, `ai-work/`, `logs/`, `workflows/` and `models/`. You choose it in the setup
checklist; **📁 Where everything is** (🎩 Butler section → ⚙ More settings → 📁 Downloads & creations) lists every folder
the app uses.

**📦 Your models:** `models/` has one folder per kind, named to match **Stability Matrix's `Data\Models`** so you can
move models over: `image/` (checkpoints), `loras/` (with `lycoris/`), `vae/`, `embeddings/`, `controlnet/`, `upscale/`,
`text_encoders/`, `diffusion_models/`, `clip_vision/`, `ipadapter/`, `detectors/`, `faces/`, `video/` (with
`video/framepack/hf/`), `llm/` (Ollama), `voice/` and `assets/`. Each has a `README.txt` naming the matching Stability
Matrix folder. Forge / A1111 / SD.Next started by AutoInjector get these folders on their command line (your own launch
options win). **🧩 Let ComfyUI use these models** adds an `autoinjector_stuff:` section to ComfyUI's
`extra_model_paths.yaml` (your other sections are kept and a backup is made). **📦 Your models** (same settings page)
shows how many files each folder holds.

Your book's text is sent to the AI websites you use — that is how they write it. Logs keep what happened, not your
prompts or replies.

## 17. Troubleshooting

- **❓ Help → 🩺 Something's wrong?** looks at the AI panes, Akọwe, a running book, the AIs' usage limits, Ollama, Stable
  Diffusion, the voice engine and the last 24 hours of the activity log, and shows the top problems in plain words, each
  with a fix button. **📄 Make a report for support** (same window) saves the last 24 hours of the log and the message
  trace with keys and private folder names removed — never your conversations or files.
- **An AI shows ⚠️ Needs you** (logged out, an "are you human?" check, a usage limit): fix it in that AI's pane;
  AutoInjector notices by itself. Meanwhile Akọwe gives the work to the other AIs.
- **An AI never shows a reply, or messages stop going out:** the site probably changed its layout. Wait for the
  self-repair, then use **🎯 Point at it** or **🔢 Do it for me with a number** ([§6](#6-ais-that-repair-themselves)), or
  **↺ Forget what I taught** if a saved pick went wrong. A send that doesn't really go through is reported as
  `SEND_NOT_CONFIRMED` in the Activity log (after 3 tries), never silently ignored.
- **A book run pauses with ⚠️:** read the message on that step; it says what happened and what to do.
- **Pictures or video fail:** run **🩺 Test pictures & video**. "The picture couldn't be uploaded to the Claude (web
  pane)": check you are signed in and a new chat shows, then judge again.
- **Akọwe doesn't start:** without Python the tab says *"Akọwe needs Python 3.10 or newer"* with **⬇ Get Python** and
  **↻ Try again**; otherwise **📄 Open log** (`stuff and thing/logs/akowe-server.log`).
- **The Activity / Troubleshooting panel** logs every internal action live (captures, sends, forwards, errors, picks and
  test results with the exact selector and a sample of what was read). A rolling copy, `autoinjector-debug.log` (about
  2,000 lines), sits next to the state file — the most useful thing to send with a description of what happened.

### ⤓ Extract: sharing a log without your other conversations

**⤓ Extract All** (Activity / Troubleshooting) asks what goes into the file:

- **📖 This Akọwe book only** — the default when Akọwe has been working on a book: only the AIs' replies to Akọwe's
  requests for that book, their activity events and their relay trace. Your own conversations and other books are left
  out.
- **🕒 Time range** — last hour, today, **last 24 hours** (the default otherwise) or a custom range.
- **🗂 Everything** — includes **all** conversations, including older private ones. Never the default; don't send it.

Before anything is written you see the counts and the first lines; **Save** writes it, **Cancel** writes nothing. Every
scope is **redacted**: connection keys, tokens, pairing codes and any key or password in the settings are removed by
value, API-key shapes and `Bearer …` values by pattern, and private paths become `~` or `[private path]`.

# Part 2 — For developers

## 18. How the parts fit together

```
                       ┌────────────────────── AutoInjector desktop app (Electron) ──────────────────────┐
  you ── window ──────►│ 🤖 AutoInjector tab: ChatGPT / Claude / Gemini panes + control panel              │
                       │ 📖 Akọwe · 🎨 Images · 🎬 Video · 📺 YouTube · 🧑‍🎨 Avatars tabs · 🎩 Alfred panel   │
                       │                                                                                   │
                       │  Akọwe bridge      127.0.0.1:17891  (Akọwe's AI slots use the panes; contract v1.2)│
                       │  service bridge    127.0.0.1:8765   (HTTP + SSE for other local programs)          │
                       │  phone server      your Wi-Fi / Tailscale (only when you turn it on)               │
                       └───────┬───────────────────────┬─────────────────────────┬────────────────────────┘
                               │ starts and watches     │ HTTP                    │ spawns (optional)
                     Akọwe server (Python)      Stable Diffusion / ComfyUI    Open Interpreter shim :8231
                     127.0.0.1:8780 (8781–8799) Forge 7860–7865, ComfyUI 8188  voice shim :8232
                                                FramePack runner, Ollama :11434
```

- **AutoInjector** (`desktop-app/`) is the window and everything in it. It starts **Akọwe** (`akowe/`) as a local
  Python server and shows Akọwe's own web page in the 📖 tab.
- Akọwe asks the AIs for text through the **Akọwe bridge**; AutoInjector types the prompt into a pane, waits for the
  reply and hands it back. Pictures, PDFs and covers go the other way through the **service bridge**
  (`/image/request`, `/render/image`, `/render/pdf`…).
- Everything listens on `127.0.0.1` only, except the phone server, which you switch on yourself.

### 🎛️ Studio: how a project flows through the parts (the stage kinds)

A 🎛️ Studio project is a list of **stages**; each stage kind calls one part through the very handlers its own tab
uses (`desktop-app/st-kinds.js` — no second pipeline). What one stage makes (its **assets**) is what the next takes in:

| Stage | Calls | Takes in → makes | Asks first? |
|---|---|---|---|
| 🧠 plan | the 3 AIs: each pitches a plan blind, each ranks the others' (never its own), Borda decides | the idea → title, logline, cast, outputs, stages | — |
| 🧑‍🎨 cast | `av:plan` (one avatar per cast member; an avatar you linked is used as it is) | the plan → characters | go ahead |
| 🖼 faces | `av:refs-make`, the first face made the main one (`av:ref-set`) | characters → face pictures + the character lock | go ahead |
| 📖 story | Akọwe: a new book, the cast put in (`av:use-book`), then ⚡ Make a book for me on it, followed to the end — or one of your books, taken as it is | characters → book + chapters | go ahead |
| 📚 collection | Akọwe 📥 bring in a book: each short story becomes one chapter of a new book (the stories are untouched) | books → one book | go ahead |
| 🎨 cover / pictures | 🎨 Images (`requestFrom`, with the cast's character lock); the picture prompts from one AI or yours | book, characters → cover, pictures | go ahead |
| 🎞 trailer | `video-trailer.js`: title cards + the pictures as moving stills (or video shots: asks first) | pictures, cover → video | go ahead |
| 🗣 voice | the app's voice (piper / Kokoro) reads chapter 1 or your text | book / chapter → audio | go ahead |
| 📺 episode / series | the project's own channel (made once, your avatar as host), then `yt:book-make` (from the book) or `yt:episode-make` / `yt:series` — made to ✔ Review, never uploaded | book, characters → videos + thumbnails | **asks** (long GPU work) |
| ✂ shorts | `yt:shorts` | videos → Shorts | go ahead |
| 🃏 card | `av:card` | characters → cards | go ahead |
| 📤 upload | `yt:approve` (or "export only" when YouTube isn't connected) | videos → uploads | **always asks** |
| 📦 export | every file the project made, one folder, each episode with its metadata | everything → a folder | go ahead |

Templates are fixed output lists turned into stages the same way the plan is: **Story → book + cover + trailer**,
**Idea → YouTube series**, **Book → YouTube channel** (you pick the book), **Character → short stories + cards**,
**Short story collection** and **One video**. A stage that stops says what to do in plain words (Akọwe not running,
Akọwe waiting for your decision, 🎨 Images not connected …); 🔁 Retry carries on where it stopped (the same Akọwe
run, the pictures already made, the episodes already approved are not made again). Every asset opens in its
workshop tab (📖 Akọwe, 🧑‍🎨 Avatars, 🎨 Images, 🎬 Video, 📺 YouTube).

## 19. The service bridge and other APIs

### The service bridge (127.0.0.1:8765)

While the app runs, a small HTTP + Server-Sent-Events server lets another local program (for example PersonalJarvis)
drive the relay without touching its internals. It owns no relay logic; it only wraps what `main.js` already does.
Full reference: **[desktop-app/SERVICE_BRIDGE.md](desktop-app/SERVICE_BRIDGE.md)**.

| Variable | Default | Meaning |
|---|---|---|
| `AUTOINJECTOR_BRIDGE` | on | `0` turns the bridge off |
| `AUTOINJECTOR_BRIDGE_HOST` | `127.0.0.1` | bind host — localhost only by default; do not expose it |
| `AUTOINJECTOR_BRIDGE_PORT` | `8765` | port (if it is busy the app logs it and carries on) |
| `AUTOINJECTOR_BRIDGE_TOKEN` | none | when set, every request needs `Authorization: Bearer <token>` (`?token=` for SSE) |

| Routes | What |
|---|---|
| `GET /health`, `/status`, `/participants`, `/responses?since=&limit=&site=` | state and captured replies (`chatgpt`, `claude`, `gemini`) |
| `POST /send {text, targets?}`, `POST /participants/:site/send {text}` | send to everyone or one AI |
| `POST /council/start {mode, topic, rounds?}`, `POST /council/stop` | a House Rules run: `debate`, `devil-angel`, `chargeback` (needs `rounds`), `who-wants-to-speak`, `free-for-all`, `brainstorm`, `rotation`, `blind-round` |
| `/interpreter/status · settings · run` | Open Interpreter ([§20](#open-interpreter-shim)) |
| `/jarvis/status · start {goal} · stop` | the built-in supervisor (System AI): plans, asks the Council, runs code with a verify gate |
| `/voice/…` | the voice shim ([§20](#voice-shim)) |
| `/image/status · settings · generate · backend · locks · request` | pictures — contract in [docs/SD_IMAGE_API.md](docs/SD_IMAGE_API.md) |
| `GET /video/backend`, `POST /video/request` | video — contract in [docs/VIDEO_API.md](docs/VIDEO_API.md) |
| `POST /render/image`, `POST /render/pdf` | draw SVG/HTML to JPEG/PNG, or print HTML to a PDF, offline and sandboxed |
| `POST /dialog/choose-path` | a folder picker in AutoInjector's window |
| `GET /events` | SSE: `hello`, `response`, `generation`, `sent`, `status`, `council`, `error`, `rate-limit` |

```bash
curl -s http://127.0.0.1:8765/status
curl -s -X POST http://127.0.0.1:8765/send -H 'Content-Type: application/json' -d '{"text":"Round-table: best next step?"}'
curl -s -X POST http://127.0.0.1:8765/council/start -H 'Content-Type: application/json' \
  -d '{"mode":"debate","topic":"X vs Y","rounds":2}'
curl -sN http://127.0.0.1:8765/events
```

### The Akọwe bridge (127.0.0.1:17891, contract v1.2)

Lets Akọwe's three AI slots use the signed-in web panes, with no API keys. It is off until you turn it on (the
one-app start pairs it by itself). Localhost only, a Bearer **connection key** on every request except `POST /v1/pair`,
bodies up to 1 MiB, a DNS-rebinding guard, and prompts and replies are never logged. Endpoints: `GET /v1/health`
(each site's ready / busy / self-repair state), `POST /v1/complete {site, prompt, request_id, timeout_ms}`,
`POST /v1/pair`, `POST /v1/status` (what Akọwe is doing) and `POST /v1/probe`. `AUTOINJECTOR_AKOWE_PORT` changes the
port. Full contract: **[docs/AKOWE_AUTOINJECTOR_BRIDGE.md](docs/AKOWE_AUTOINJECTOR_BRIDGE.md)**.
With 🔀 AI lanes (`desktop-app/ai-lanes.js`), a `/v1/complete` the pane can't take (not ready, repairing, broken, or
"Official only") is answered by that AI's API / local lane: the same 200 plus `lane: "api"|"local"`, `seq = reply_to =
"<lane>-<n>"` and `followup: false`; no lane → the usual 503 `SITE_NOT_READY`.

### 🔀 AI lanes (`ai-lanes.js`, `ai-lanes-main.js`, `ai-lanes-ui.js`)

`createLanes({secrets, fetch, panes, local, log, settings, notify})` → `ask({who, prompt, attach?, timeoutMs, signal})
→ {ok, text, who, lane:'web'|'api'|'local', switched?}`, `status()`, `checkSites()`; `createDailyCheck()` is the daily
site check (self-repair check-ins). main.js routes Alfred's `askPane`, the 📺 / 🧑‍🎨 `askOne` and the Akọwe bridge
(`laneFirst` / `laneAsk`) through it. IPC: `lanes:get`, `lanes:set` (keys go in via `{key:{who,value}}`, refused from
Alfred, never come back), `lanes:test` (`{who, lane}` or `{daily:true}`), `lanes:status` (for 🩺 health); event `lanes`.
Files: `autoinjector-lanes.json` (settings, no keys) and `autoinjector-lanes-keys.json` (sealed with
`secret-store.js`) in the app data folder. Logs carry codes and numbers only. `AUTOINJECTOR_LANES_DAILY=0` stops the
daily check. Tests: `test/ai-lanes.test.js`, `test/ai-lanes-main.test.js`, `test/ai-lanes-ui.test.js` (fake fetch only).

### Akọwe's own API (127.0.0.1:8780)

Akọwe's web page talks to its server over `/api/…` (for example `/api/ping`, `/api/selftest`, `/api/sets`, the
project, branch, book and review routes). Every change is a normal operation through the engine, so the same rules
and approvals apply. The module-by-module list is in [akowe/DEVELOPING.md](akowe/DEVELOPING.md).

## 20. Integrations: Open Interpreter, PersonalJarvis, voice

### Open Interpreter shim

AutoInjector's `RUN_CODE` action, the `/interpreter/*` bridge routes and the supervisor's code arm talk to a tiny
local endpoint. `integrations/open-interpreter/interpreter_shim.py` (stdlib + the Python `open-interpreter` package)
provides it: `GET /health` and `POST /run {task, auto_run}`, streaming Open Interpreter's events as JSON lines and a
final `{"type":"done"}`. `auto_run` is **off** unless asked for (or `SHIM_AUTO_RUN=1`), so code waits for
confirmation. Localhost only.

- **Let AutoInjector run it** (least work): `pip install open-interpreter` once, then set
  `AUTOINJECTOR_INTERPRETER_SPAWN=python` (and optionally `AUTOINJECTOR_INTERPRETER_PORT=8231`,
  `AUTOINJECTOR_INTERPRETER_API_BASE=http://localhost:11434`, `AUTOINJECTOR_INTERPRETER_MODEL=ollama/llama3.1` to run
  fully local). It is started with the app, health-checked and stopped on quit.
- **Or run it yourself:** `python integrations/open-interpreter/interpreter_shim.py --port 8231` and set
  `AUTOINJECTOR_INTERPRETER_ENDPOINT=http://127.0.0.1:8231/run` (or `POST /interpreter/settings`).
- **Check it:** `node integrations/open-interpreter/smoke-test.js` (no AutoInjector needed; "no model" is reported,
  not failed), or `curl -s http://127.0.0.1:8231/health`.
- The newer Rust build of Open Interpreter speaks ACP instead; point `AUTOINJECTOR_INTERPRETER_ENDPOINT` at any
  `/run`-compatible endpoint.

### PersonalJarvis tools

`integrations/personaljarvis/` holds two ready-to-paste PersonalJarvis plugin tools that drive AutoInjector:
**`council-ask`** (ask one or all of the three AIs, or run a debate / brainstorm / rotation, and read the replies;
risk tier `monitor`) and **`run-code`** (a coding task through Open Interpreter via the bridge; risk tier `ask`).
Copy `jarvis/plugins/tool/council_ask.py` and `interpreter_run.py` into your PersonalJarvis checkout, add the entry
points from `pyproject-entrypoints.snippet.toml` under `[project.entry-points."jarvis.tool"]`, and run
`pip install -e . --no-deps`. They read `AUTOINJECTOR_BRIDGE_URL` (default `http://127.0.0.1:8765`) and the optional
`AUTOINJECTOR_BRIDGE_TOKEN`.

### Voice shim

`integrations/voice/voice_shim.py` (stdlib + optional `piper-tts`, `faster-whisper`, `sounddevice`, `kokoro-onnx`)
is the offline voice engine behind 🎤 and 🔊 ([§15](#15--voice-and-the-microphone)). The app normally installs and runs
it for you; by hand: `AUTOINJECTOR_VOICE_SPAWN=python` (optionally `AUTOINJECTOR_VOICE_PORT=8232`,
`AUTOINJECTOR_VOICE_TTS_MODEL`, `AUTOINJECTOR_VOICE_STT_MODEL`), or run
`python integrations/voice/voice_shim.py --port 8232` and set that address in the System AI panel's Voice box.

- Routes: `GET /health`, `POST /speak {text}`, `POST /listen {seconds?}`, `POST /transcribe {audio_b64, mime}`,
  `POST /synthesize {text, voice}` (a WAV back; Kokoro with `engine:"kokoro"`), `GET /voices`.
- Speech-to-text runs whisper on the graphics card when CUDA works, else on the processor (`base.en` by default,
  about 150 MB on first use). Piper voices are the `.onnx` files in `VOICE_MODELS_DIR` (the app passes
  `stuff and thing/models/voice`). Kokoro falls back to Piper on any problem.
- Errors are codes (`NEED_AUDIO`, `BAD_AUDIO`, `NO_STT`, `STT_FAILED`, `NEED_TEXT`, `BAD_VOICE`, `TEXT_TOO_LONG`,
  `NO_TTS`, `NO_TTS_MODEL`, `TTS_FAILED`) that the app turns into plain words. A voice is only ever a name, never a
  path.
- **Check it:** `node integrations/voice/smoke-test.js`; tests: `python -m pytest -q integrations/voice`.

## 21. How the desktop app is built

- **One window:** `main.js` (the Electron main process) holds one `BaseWindow` with a `WebContentsView` per AI site and
  one for the control panel (`controls.html` / `controls.js`), plus small popups made only when needed (Prompt Editor,
  Prompt Sequence). Each pane is placed by measuring an empty placeholder (`#pane-slot-<site>`) in the control panel,
  so it sits exactly under its AI's strip. `preload.js` is the only bridge between the pages and the main process
  (`contextBridge`, no Node in the pages).
- **Reading and typing:** `automation.js` builds the small scripts run inside each pane (type and send, read the
  latest reply, the 🎯 picker, the login fill, the file-input finder); `selectors.js` lists the candidates per site.
  A send counts only when the input box really emptied; 📎 files go in through the DevTools protocol
  (`DOM.setFileInputFiles`). `pollSite()` reads each pane about every 1.5 s, notices when a reply has finished and
  routes it: `[TO:]` tags always, unless a House Rules format is running, in which case its own state machine decides.
- **Safety nets:** rate-limit phrases are captured but never relayed; state is saved atomically (temp file + rename)
  and always reloads **paused**; the transcript keeps the last 1,000 entries; manager and sequence replies are checked
  against the task or step they belong to, so a late reply can't advance the wrong one. Self-repair
  (`self-repair.js`, `pane-health.js`), the relay policy and trace (`relay-policy.js`, `relay-trace.js`) and the
  delivery ledger keep the relay honest.
- **The rest, by prefix:** `akowe-*` (server manager, bridge, tab, reconnect), `alfred-*` (assistant, team, tools,
  app actions), `sd-*` and `image-*` (pictures), `video-*`, `framepack.js` and `integrations/framepack/` (video),
  `yt-*` (YouTube), `av-*` (Avatars), `phone-*` (phone app), `voice-*` (voice), `llm-*` / `ollama-manager.js` /
  `model-catalog.js` (local models), `mcp-*` (tool servers), `service-bridge.js`, `log-*` (logs and Extract),
  `secret-store.js` (encrypted keys), `output-manager.js` and `folders.js` ("stuff and thing"), `shared/` (storage
  helpers). `manager-provider.js` is the optional manager's backend (RunPod, Ollama, LM Studio or any OpenAI-style
  endpoint); the manager has IPC handlers but no panel in the window today.
- **Electron is pinned** to `~43.0.0` (patch updates only), because `BaseWindow` / `WebContentsView` is a newer part
  of Electron and the app is tested against that minor version.
- When a site changes its page, `selectors.js` (and the extension's copy, checked by `test/selectors-sync.test.js`)
  is the first place to fix — or teach it with 🎯 in the app.

## 22. Akọwe for developers

Akọwe is one Python application: 11 modules (sets A–K, 142 operations) on one transactional SQLite storage kernel,
built from the blueprint in `akowe/package/` (contract `BF-IRB-1.0.0`). Every change goes through `engine.dispatch`,
so validation, approvals, receipts and the audit trail always apply. The layout, each module's job, the provider
adapters (Anthropic and the AutoInjector bridge), the exporters (PDF, EPUB, DOCX in pure Python) and how to add an
operation are in **[akowe/DEVELOPING.md](akowe/DEVELOPING.md)**. The Book Bible's sections and their code are in
[docs/CODE_MAP.md](docs/CODE_MAP.md).

Run it by hand: `akowe/run-akowe.bat` (Windows) or `akowe/run-akowe.sh`, or `python -m akowe` from the `akowe` folder
after `python -m pip install -r requirements.txt`. It listens on `127.0.0.1:8780` (the next free port up to 8799).

## 23. Testing

### Desktop app (from `desktop-app/`)

| Command | What runs |
|---|---|
| `npm test` (= `npm run test:unit`) | every unit test (`test/*.test.js`): no browser, no display — jsdom for the pages and fakes for servers and child processes |
| `npm run test:integration` | `test/run.js`: the real `main.js` against a fake Electron (`test/mock-electron.js`), driven through its IPC handlers — House Rules state machines, the `[TO:]` relay, Pause / Resume, roles, folding |
| `npm run test:e2e` | the real app in Electron (needs a display, or `xvfb-run` on Linux): smoke, rendering, self-repair, the one-app Akọwe start and reconnect, pictures, video, trailer, FramePack, ChatGPT pictures, Alfred, model setup, MCP, media self-test, long runs, voice, downloads, ease, judges, file attach, pane fixes, save state, the run strip, phone, YouTube, Avatars and the 🎛️ Studio (demo kinds) — all with fake sites and servers |
| `npm run test:all` | unit + integration + e2e |
| `npm run test:browser` | `test/browser.test.js`: the real send / read scripts in a real Chromium against the fixtures in `test/fixtures/`. Playwright is deliberately not a dependency: `npm install --no-save playwright` and `npx playwright install chromium` first |
| `npm run test:stress` | `test/stress.test.js` |
| `npm run quality` | `scripts/quality-check.js` |
| `npm run test:smoke` | `scripts/smoke.js`: **one fast check per part** (the app loading, AI panes and lanes, keys, Alfred, the Akọwe bridge and Akọwe's Python, Images, Video, Voices, YouTube, Avatars, Phone, the Studio, Studio health) in well under 3 minutes; `--list`, `--only=youtube,avatars`. Every part, its tests, its health check and its owner module: **[docs/MAINTENANCE.md](docs/MAINTENANCE.md)** |

**Live checks:** `node scripts/live-check.js` (needs internet; `--only "video"`, `--markdown out.md --json out.json`)
checks that the outside sites the app depends on still answer the way it expects — the model finder, the Ollama
installers, the ComfyUI builds, the starter checkpoints, the exact video model sizes and setup pages. **ok**,
**CHANGED** (the app needs a fix) or **UNREACHABLE** (maybe temporary); exit code 0 / 1 / 2. Nothing big is
downloaded. It runs weekly on GitHub Actions (`.github/workflows/live-sites.yml`) and opens an issue "Live check: an
outside site changed" when something changed. The AI sites' own pages need a login, so they are covered by
`test:browser` and the in-app 🩺 checks instead.

No local test can see a real logged-in ChatGPT, Claude or Gemini (login walls, bot checks, live layout changes); the
suites cover everything short of that.

### Akọwe (from `akowe/`)

```bash
python -m pip install -r requirements.txt -r requirements-test.txt
python -m pytest -q tests
```

The tests use a throw-away data folder and turn off the real books folder, auto-save, the picture bridge and the
Claude Code helpers (`tests/conftest.py`).

### ⚡ The make-a-book stress harness (`akowe/tools/stress/`)

Findings only — it never changes product code. It injects faults from the outside, runs a whole book with the Practice
AI in a throw-away data folder, and marks each result:

| Mark | Meaning |
|---|---|
| ✅ HANDLED | the book still finished, nothing lost |
| 🟡 SAFE STOP | paused with a clear problem (code, plain words, a fix, no traceback); after the fault was removed, Resume finished the book |
| ❌ PROBLEM | a crash, a traceback, a hang, stuck "running", lost work, Resume can't finish, a wrong message, book text or keys in logs |
| ⚠️ WORKED BUT RISKY | for example an optional part stops the book, or a message blames the wrong thing |

```bash
python -m tools.stress.run --section A                 # every part and stress of section A, writes the report
python -m tools.stress.run --section A --parts 2       # one part (subsections: --parts 10.2,10.3)
python -m tools.stress.run --section A --stress a,k    # some stresses
python -m tools.stress.run --section A --no-write      # print only
python -m tools.stress.run --section A --list          # the scenario IDs
python -m tools.stress.run --section A --render        # rewrite the .md from the JSON
python -m pytest tests/test_stress_*_smoke.py          # the quick checks
```

Sections: A, B, C, D, E1, E2, F, G (plus R and RD from a real run). A section takes a few minutes; run one at a time.
Stresses a–j are the standard ones (a timeout · b busy · c usage limit · d garbage answer · e empty answer ·
f refusals · g a crash in the part's own code · h program restart · i pause / cancel · j the most likely real-life
problem); k, l, m… are out-of-the-box ones. Result IDs look like `C-10.2-k`.

Reports: `docs/stress/<L>-<slug>.md` and `docs/stress/<L>-results.json` (merged by result ID) and the index
**[docs/stress/INDEX.md](docs/stress/INDEX.md)**, rewritten on every write. Start with
[docs/stress/SUMMARY.md](docs/stress/SUMMARY.md).

**Add a section** (no edit of `core.py` needed): create `tools/stress/section_<letter>.py` with a `Section`, its
parts, `SEC.std(part, Target(step=…, kinds=…))` for the standard a–i, and `@SEC.stress(part, "j")` functions for your
own. The toolbox in `core.py`: faults (`h.chaos.add(Rule(timeout() | busy() | usage_limit() | declined() | fail() |
replace() | text() | crash() | hang() | callback(), kinds=…, step=…))`), own-code patches (`h.patch`, `h.at_step`),
flows (`h.standard`, `h.crash_restart`, `h.pause`, `h.cancel`, `h.resume`…) and checks (`h.book_check`,
`h.problem_check`, `h.scan_logs`, `h.new_projects`). Put quick ✅ / 🟡 cases in `tests/test_stress_<letter>_smoke.py`
(see `tests/test_stress_a_smoke.py`), never the ❌ ones. The harness uses the same safety switches as
`tests/conftest.py` and makes the providers' retry sleeps instant. An example section:

```python
from .core import LIKELY, UNLIKELY, Harness, Outcome, Rule, Section, Target, busy, replace, text, timeout

SEC = Section("B", "Characters and world", "characters-and-world")
SEC.part("7", "world (story rules & world texture)", "What is law in this world …", step="world")
SEC.std("7", Target(step="world", kinds=("rules", "texture")))     # the standard a–i stresses

@SEC.stress("7", "j", "the most likely real-life problem: …")
def b7_j(h: Harness) -> Outcome:
    h.make_app()                                       # wire="bridge", slots=3 for raw reply text
    h.chaos.add(Rule(replace(lambda c: dict(c.out, rules=[])), kinds="rules", step="world"))
    return h.standard(label="No rules at all: ", check=lambda h, run: ([], []))

SEC.finding("B-7-k", where="akowe/akowe/x.py f() line ~N", cause="…", fix="…",
            severity="would lose work", likely=UNLIKELY, what="one line")   # analysed ❌ / ⚠️ details
```

Then `python -m tools.stress.run --section B`.

### Continuous integration

- `.github/workflows/desktop-app-tests.yml` — `npm test`, the voice-shim tests (`pytest integrations/voice`), the
  real-browser tests and the e2e tests under xvfb, on every push and pull request.
- `.github/workflows/akowe-tests.yml` — Akọwe's `pytest`.
- `.github/workflows/live-sites.yml` — the weekly live check.
- `.github/workflows/smoke.yml` — `npm run test:smoke` on every push and pull request (any folder).

## 24. Building installers

```bash
cd desktop-app
npm install
npm run dist          # for the OS you are on
npm run dist:win      # dist/*.exe (NSIS installer)
npm run dist:mac      # dist/*.dmg
npm run dist:linux    # dist/*.AppImage
```

[electron-builder](https://www.electron.build/) puts the installer in `desktop-app/dist/`: one file someone can
double-click, with no Node.js needed on their side. Build on the target OS itself — building for another OS can need
extra tools. The configuration is in `package.json` (`build`); an installer build has not been tested end to end
here, so report what `npm run dist` prints if it fails.

## 25. Other ways to run it

**Chrome extension** ([`AutoInjector/extension/`](AutoInjector/extension/)): an older, simpler version with a fixed
turn order. Open `chrome://extensions`, turn on **Developer mode**, **Load unpacked** and pick that folder. Then click
the AutoInjector icon → **Open AI Roundtable**. Sign in to the three sites in normal tabs first.

### Android

Phones can't run the desktop app (but the [📱 phone app](#14--your-phone) controls it from your phone). To run the
three AIs on an Android phone itself, install [Kiwi Browser](https://kiwibrowser.com/) and load the same extension
folder there (Extensions → Developer mode → Load unpacked).

**Fake OpenAI bridge** ([`AutoInjector/server/`](AutoInjector/server/)): a local server
(`fake_api_server.py`, HTTP on 17890 and a WebSocket on 8765) that lets an OpenAI-style program talk to the ChatGPT
web page through the extension. Start it with `start_server.bat` (or `start_server.ps1`). It only works with the
extension, and its WebSocket uses the same port as the desktop app's service bridge, so don't run both at once.

## 26. Claude Code skills (for developers)

These skills help **Claude Code** develop and maintain AutoInjector. They do not give Alfred any abilities — Alfred
gets abilities only from `desktop-app/alfred-tools.js`, `alfred-app-actions.js` and MCP tool servers.

| Skill | Where from | Use it for |
|---|---|---|
| systematic-debugging, test-driven-development, verification-before-completion | `.claude/skills/`, from github.com/obra/superpowers @ 22f0b46 (MIT) | general good practice |
| webapp-testing, mcp-builder, skill-creator | `.claude/skills/`, from github.com/anthropics/skills @ ca45fc4 | web testing, building MCP servers, making skills |
| autoinjector-pane-repair | `claude-skills/` | a site changed its page: box not found, send not confirmed, wrong or partial reply |
| autoinjector-relay-debug | `claude-skills/` | messages lost, doubled or looping, `[TO:]` / `[FROM:]` problems, hop limit, Stop / Resume |
| autoinjector-verify-change | `claude-skills/` | which tests to run for a change, packaging check, an honest status report |
| alfred-add-tool | `claude-skills/` | adding a tool to Alfred's fixed registry the house way |
| autoinjector-media-diagnostics | `claude-skills/` | picture and video failures: endpoint, backend, models, GPU, job, output file |
| autoinjector-electron-review | `claude-skills/` | security and correctness review of main, preload, IPC, panes, secrets, processes |

The custom skills live in `claude-skills/`; run `claude-skills/install-skills.cmd` to copy them into `.claude/skills/`
(and again after editing one). webapp-testing assumes Python Playwright against a web server; AutoInjector's own e2e
tests use JavaScript Playwright's Electron launcher (`desktop-app/test/e2e/helpers.js`).

## 27. What's next

From the waiting list ([docs/WAITING_LIST.md](docs/WAITING_LIST.md)) — none of these is started:

- **📚 A short story collection book** — the short stories Akọwe makes, put together into one book.
- **📋 A play-by-play step** — the whole book scene by scene, approved before any chapter is written
  ([plan](docs/stress/PLAY_BY_PLAY_PLAN.md)).
- **Controlling the Claude / ChatGPT desktop apps** like a person (asked about, not decided).
- **CLI mode** (on the back burner).
- **🎯 Reconnect from the phone app** (today the phone shows a hint; the buttons work in the 📖 Akọwe tab).
- **Prompt size limits** for the continuity checkpoints and the end-of-book report.
- **Updating the YouTube channel description automatically** (today: a 📋 Copy button).

## 28. Project layout

```
AutoInjector/
  extension/          the Chrome extension (older, fixed turn order) — also for Kiwi Browser on Android
  server/             the fake OpenAI bridge for the extension
desktop-app/          the AutoInjector desktop app (Electron): main.js, controls, every tab, tests in test/
  integrations/framepack/   the FramePack runner
  scripts/            ensure-deps, live-check, quality-check
akowe/                Akọwe, the book writer (Python): akowe/ (the app), tests/, tools/stress/, package/ (blueprint)
integrations/         Open Interpreter shim, PersonalJarvis tools, voice shim
claude-skills/        custom Claude Code skills (copied into .claude/skills/)
docs/                 the detailed guides, plans, API contracts and stress reports
.github/workflows/    desktop-app tests, Akọwe tests, the weekly live check
```

## 29. All the detailed guides

**Using it:** [docs/USER_GUIDE.md](docs/USER_GUIDE.md) (the plain guide shown in ❓ Help) ·
[docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md) (every feature, what it does) · [docs/ALFRED.md](docs/ALFRED.md) ·
[docs/STABLE_DIFFUSION_SETUP.md](docs/STABLE_DIFFUSION_SETUP.md) · [docs/VIDEO_API.md](docs/VIDEO_API.md) ·
[desktop-app/YOUTUBE.md](desktop-app/YOUTUBE.md) · [desktop-app/AVATARS.md](desktop-app/AVATARS.md) ·
[docs/CHARACTER_FORGE.md](docs/CHARACTER_FORGE.md) · [docs/COVERS.md](docs/COVERS.md) ·
[docs/PICTURES.md](docs/PICTURES.md) · [docs/MEDIA_SELFTEST.md](docs/MEDIA_SELFTEST.md) ·
[docs/FIRST_REAL_TEST.md](docs/FIRST_REAL_TEST.md) · [docs/REAL_PC_TEST.md](docs/REAL_PC_TEST.md) (🧪 prove the Studio on your PC) · [docs/3AI-Rules-of-Conduct.md](docs/3AI-Rules-of-Conduct.md) ·
[docs/WRITING_TOOL_PROMPTS.md](docs/WRITING_TOOL_PROMPTS.md)

**For developers:** [desktop-app/FEATURES.md](desktop-app/FEATURES.md) (the feature list) ·
[desktop-app/SERVICE_BRIDGE.md](desktop-app/SERVICE_BRIDGE.md) ·
[docs/AKOWE_AUTOINJECTOR_BRIDGE.md](docs/AKOWE_AUTOINJECTOR_BRIDGE.md) · [docs/SD_IMAGE_API.md](docs/SD_IMAGE_API.md) ·
[akowe/DEVELOPING.md](akowe/DEVELOPING.md) · [docs/CODE_MAP.md](docs/CODE_MAP.md) ·
[docs/stress/INDEX.md](docs/stress/INDEX.md) · [desktop-app/LIVE_VERIFICATION.md](desktop-app/LIVE_VERIFICATION.md) ·
[desktop-app/QUALITY_AUDIT.md](desktop-app/QUALITY_AUDIT.md) · [docs/MAINTENANCE.md](docs/MAINTENANCE.md) (every part, its tests and health check)

**Plans and history:** [docs/WAITING_LIST.md](docs/WAITING_LIST.md) ·
[docs/AKOWE_IMPROVEMENT_PLAN.md](docs/AKOWE_IMPROVEMENT_PLAN.md) · [desktop-app/FUTURE_PLANS.md](desktop-app/FUTURE_PLANS.md) ·
[desktop-app/MERGE_ROADMAP.md](desktop-app/MERGE_ROADMAP.md) · [docs/PROJECT_HISTORY.md](docs/PROJECT_HISTORY.md)
