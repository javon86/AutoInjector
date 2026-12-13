# Simple user interface — before and after

This folder shows the `simple-user-interface` redesign. Nothing was removed: every button, tab, setting and integration is still there.
Things an ordinary person rarely needs are folded away behind **⋯ More tools**, **⋯ More** or **🧰 Advanced picture settings**.

## What changed

| Before | After |
|---|---|
| The app opened on a busy chat screen. Nothing said where to start. | A **🏠 Home** page with one card per job: *Chat with AIs, Write a book, Make pictures, Make videos, YouTube, Characters, Studio*. Each card says whether its part is ready. |
| Tab names were insider words (AutoInjector, Akọwe, Images, Avatars). Studio came first. | Plain names in task order: **Home · Chat · Books · Pictures · Videos · YouTube · Characters · Studio**. |
| The chat screen showed about 20 buttons, a terminal panel and terse labels ("→ All", "Fwd", "Auto"). | One green **➤ Send** button and plain labels (*Your message, Send to, Include, Pass reply to*). Rare tools sit behind **⋯ More tools**. The terminal is hidden until you click **⌨ Terminal**, or until something needs your answer. |
| Long sub-tab rows ran off the edge of the window in Pictures, YouTube and Characters. | Each row shows only the everyday views. The rest are under **⋯ More**, which works with the keyboard: arrows to move, Esc to close. |
| Every extra Pictures option was open at once. | They sit behind one **🧰 Advanced picture settings** fold, which says how many are switched on. |
| Buttons and focus outlines looked different from tab to tab. | One look everywhere: green main buttons, one colour for the selected tab, a visible focus ring for keyboard users, and less motion when the computer asks for it. |
| No setup overview. | Home lists what still needs setting up (✔ / ✖ / ⏳), with **Open setup checklist** and **Check again** buttons. |

To get the old start screen back, untick **"Show this page when AutoInjector starts"** at the bottom of Home.

## Screenshots

| | |
|---|---|
| Before — chat | ![](before-chat.png) |
| After — Home | ![](after-home.png) |
| After — Home (bottom) | ![](after-home-bottom.png) |
| After — Home in a narrow window | ![](after-home-narrow.png) |
| After — Chat | ![](after-chat.png) |
| After — Chat with ⋯ More tools open | ![](after-chat-more-tools.png) |
| Before — Images | ![](before-pictures.png) |
| After — Pictures | ![](after-pictures.png) |
| After — Pictures, Advanced open | ![](after-pictures-advanced.png) |
| After — YouTube | ![](after-youtube.png) |
| After — YouTube ⋯ More menu | ![](after-youtube-more-menu.png) |
| Before — Avatars | ![](before-characters.png) |
| After — Characters | ![](after-characters.png) |
| After — Studio | ![](after-studio.png) |

## Where the code is

- `desktop-app/simple-ui.js`: the Home page, ⋯ More tools, the Terminal switch, the sub-tab ⋯ More menus and the Advanced fold.
- `desktop-app/ui-simple.css`: the shared look (colours, focus ring, Home layout, menus).
- `desktop-app/controls.html`: the new tab names and labels.
- `desktop-app/test/simple-ui.test.js`: the tests for all of the above.
