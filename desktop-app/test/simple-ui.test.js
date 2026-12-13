// test/simple-ui.test.js — the simple user interface (simple-ui.js) on the real controls.html in jsdom:
//   * 🏠 Home: the first tab, cards that open the right tab, each card's status in plain words (following the title-bar
//     dots), the setup checklist's needed rows, the "show on start" tick; the app starts on Home (not under automation)
//   * ⋯ More tools on 💬 Chat: the rarer buttons fold away and come back, remembered; nothing is removed
//   * ⌨ Terminal: hidden until wanted, a badge counts what waits, an AI asking to run a command shows it
//   * ⋯ More on busy sub-tab rows: everyday views stay, the rest (also ones added later) go in the menu; the button
//     names the open view; Esc closes and gives focus back
//   * 🧰 Advanced picture settings: opening an inner section opens the group; the "n on" count settles (no loop)
// Run with: node test/simple-ui.test.js
"use strict";
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log(`  ok   - ${msg}`); }
  else { failed++; console.log(`  FAIL - ${msg}`); }
  return cond;
}
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const ROOT = path.join(__dirname, "..");
const HTML = fs.readFileSync(path.join(ROOT, "controls.html"), "utf8").replace(/<script\b[^>]*src=[^>]*><\/script>/g, "");
const SRC = fs.readFileSync(path.join(ROOT, "simple-ui.js"), "utf8");

function checklist() {
  return { ok: true, neededOk: false, neededBad: 1, summary: "1 thing needed for books needs fixing.", items: [
    { id: "pane-chatgpt", group: "needed", title: "Signed in to ChatGPT", ok: true, text: "Signed in." },
    { id: "pane-claude", group: "needed", title: "Signed in to Claude", ok: false, text: "Not signed in." },
    { id: "pane-gemini", group: "needed", title: "Signed in to Gemini", ok: null, text: "Checking." },
    { id: "disk", group: "needed", title: "Enough free disk space", ok: true, text: "90 GB free." },
    { id: "sd", group: "optional", title: "Stable Diffusion", ok: false, text: "Not found." },
    { id: "voice", group: "optional", title: "Voice engine", ok: true, text: "Ready." },
  ] };
}

async function load({ auto = true, storage = {}, before } = {}) {
  const dom = new JSDOM(HTML, { runScripts: "outside-only", url: "http://localhost/controls.html" });
  const w = dom.window;
  for (const [k, v] of Object.entries(storage)) w.localStorage.setItem(k, v);
  const calls = [];
  w.api = {
    akoweTab: (on) => calls.push(["akoweTab", on]),
    ease: { prefs: async () => ({ auto }), checklist: async () => { calls.push(["checklist"]); return checklist(); }, guide: async () => ({ ok: true }) },
  };
  w.EaseUI = { startTour: (id, o) => { calls.push(["tour", id, o]); return true; }, openChecklist: () => calls.push(["openChecklist"]), openProblems: () => calls.push(["openProblems"]) };
  // a stand-in for the tab modules: each tab button shows its own panel and names itself in data-app-tab
  const doc = w.document;
  const tabs = { main: "wrap", akowe: "akowe-tab", images: "images-tab", video: "video-tab", youtube: "youtube-tab", avatars: "avatars-tab", studio: "studio-tab" };
  for (const [t, p] of Object.entries(tabs)) {
    const b = doc.getElementById(`tab-app-${t}`);
    b.addEventListener("click", () => { calls.push(["tab", t]); doc.body.dataset.appTab = t; if (p !== "wrap") doc.getElementById(p).hidden = false; b.setAttribute("aria-selected", "true"); });
  }
  doc.body.dataset.appTab = "main";
  if (before) before(w);
  w.eval(SRC);
  await tick(30);
  return { dom, w, doc, calls, $: (id) => doc.getElementById(id) };
}

(async () => {
  console.log("== 🏠 Home is the first tab and the start page ==");
  {
    const t = await load();
    const tabs = [...t.doc.querySelectorAll("#app-tabs .app-tab")].map((b) => b.id);
    assert(tabs[0] === "tab-app-home" && tabs[1] === "tab-app-main" && tabs[tabs.length - 1] === "tab-app-studio" && tabs.length === 8, `tabs in order: Home first, Studio last (${tabs.join(",")})`);
    const labels = [...t.doc.querySelectorAll("#app-tabs .tab-lbl")].map((n) => n.textContent);
    assert(JSON.stringify(labels) === JSON.stringify(["Home", "Chat", "Books", "Pictures", "Videos", "YouTube", "Characters", "Studio"]), `plain tab names: ${labels.join(" · ")}`);
    assert(t.doc.body.dataset.appTab === "home" && !t.$("home-tab").hidden && t.$("tab-app-home").getAttribute("aria-selected") === "true", "a normal start opens 🏠 Home");
    assert(t.doc.querySelectorAll("#app-tabs [aria-selected=\"true\"]").length === 1, "only Home is selected");
    assert(t.calls.some((c) => c[0] === "akoweTab" && c[1] === false), "Akọwe's page is told to step aside");
    const cards = [...t.doc.querySelectorAll(".home-card")].map((c) => c.dataset.tab);
    assert(JSON.stringify(cards) === JSON.stringify(["main", "akowe", "images", "video", "youtube", "avatars", "studio"]), `one card per thing you can do (${cards.join(",")})`);
    assert([...t.doc.querySelectorAll(".home-card")].every((c) => c.tagName === "BUTTON" && c.querySelector(".home-card-title").textContent && c.getAttribute("aria-describedby")), "cards are real buttons with a title and a description for screen readers");
    // statuses follow the title-bar dots
    assert(t.$("home-status-books").textContent === "Not running — open it to start" && t.$("home-status-books").dataset.tone === "off", `📖 off: “${t.$("home-status-books").textContent}”`);
    t.$("akowe-tab-dot").dataset.tone = "ok"; t.$("sd-tab-dot").dataset.tone = "busy"; t.$("vd-tab-dot").dataset.tone = "error";
    await tick(5);
    assert(t.$("home-status-books").textContent === "Ready" && t.$("home-status-books").dataset.tone === "ok", "📖 dot turns green → “Ready”");
    assert(t.$("home-status-pictures").textContent === "Starting…" && t.$("home-status-pictures").dataset.tone === "busy", "🎨 busy → “Starting…”");
    assert(/Needs attention/.test(t.$("home-status-videos").textContent) && t.$("home-status-videos").dataset.tone === "error", "🎬 error → “Needs attention…”");
    assert(t.$("home-status-characters").hidden, "cards without a status say nothing rather than guess");
    // the checklist rows
    const rows = [...t.doc.querySelectorAll("#home-checks li")];
    assert(rows.length === 5 && rows[0].dataset.tone === "ok" && rows[1].dataset.tone === "error" && rows[2].dataset.tone === "busy", `needed rows with ✔ ✖ ⏳ (${rows.length} rows)`);
    assert(/Optional extras: 1 of 2/.test(rows[4].textContent), "the optional extras in one line");
    assert(t.$("home-setup-sum").textContent === "1 thing needed for books needs fixing.", "the checklist's own summary");
    assert(t.$("home-status-chat").textContent === "1 of 3 AIs signed in — sign in to the others in their panes" && t.$("home-status-chat").dataset.tone === "warn", `💬 card: “${t.$("home-status-chat").textContent}”`);
    // a card opens its tab, and Home steps aside
    t.$("home-card-pictures").click();
    await tick(5);
    assert(t.calls.some((c) => c[0] === "tab" && c[1] === "images") && t.$("home-tab").hidden && t.$("tab-app-home").getAttribute("aria-selected") === "false", "🎨 card → the Pictures tab, Home hidden");
    // another tab chosen by code (no click): Home hides too
    t.$("tab-app-home").click(); await tick(5);
    assert(!t.$("home-tab").hidden && t.$("images-tab").hidden, "🏠 again: Home shows, the other panels hide");
    t.doc.body.dataset.appTab = "youtube"; await tick(5);
    assert(t.$("home-tab").hidden, "a tab shown by code (Alfred, the phone) hides Home");
    // buttons
    t.$("tab-app-home").click(); await tick(5);
    t.$("home-tour").click(); t.$("home-checklist").click(); t.$("home-problems").click();
    assert(t.calls.some((c) => c[0] === "tour" && c[1] === "home") && t.calls.some((c) => c[0] === "openChecklist") && t.calls.some((c) => c[0] === "openProblems"), "🧭 Show me around, ✅ Setup checklist, 🩺 Something's wrong? reach ❓ Help");
    t.$("home-start-chat").click(); await tick(5);
    assert(t.calls.filter((c) => c[0] === "tab" && c[1] === "main").length === 1, "💬 Start chatting opens Chat");
    // the tick
    const cb = t.$("home-show-start"); cb.checked = false; cb.dispatchEvent(new t.w.Event("change"));
    assert(t.w.localStorage.getItem("ui.startOnHome") === "0", "unticking “Show this page when AutoInjector starts” is remembered");
  }
  {
    const t = await load({ auto: false });
    assert(t.doc.body.dataset.appTab === "main" && t.$("home-tab").hidden, "under automation (ease auto off) the app starts on 💬 Chat as before");
    const u = await load({ storage: { "ui.startOnHome": "0" } });
    assert(u.doc.body.dataset.appTab === "main", "with the tick off, the start page is the last place you were");
    const v = await load({ before: (w) => { w.document.body.dataset.appTab = "video"; } });
    assert(v.doc.body.dataset.appTab === "video" && v.$("home-tab").hidden, "a tab chosen on purpose before start (a saved session) is left alone");
  }

  console.log("\n== 💬 ⋯ More tools: rarer buttons fold away, nothing removed ==");
  {
    const t = await load();
    const box = t.$("up-actions-extra");
    const more = [...box.querySelectorAll(".up-more")].map((b) => b.id);
    for (const id of ["btn-open-sequence", "btn-open-feed", "btn-capability-test", "btn-feature-test", "btn-extract-all", "btn-open-image", "btn-open-video", "btn-ai-toggle"]) assert(more.includes(id), `${id} is in ⋯ More tools`);
    for (const id of ["btn-new-chat-all", "btn-open-roles", "btn-open-wizard", "btn-open-phone", "btn-silence", "btn-butler-status"]) assert(t.$(id) && !t.$(id).classList.contains("up-more"), `${id} stays in sight`);
    assert(!box.classList.contains("show-more") && t.$("btn-more-tools").getAttribute("aria-expanded") === "false", "folded by default");
    t.$("btn-more-tools").click();
    assert(box.classList.contains("show-more") && t.$("btn-more-tools").getAttribute("aria-expanded") === "true" && t.$("btn-more-tools").textContent === "▴ Fewer tools", "⋯ More tools opens them (aria-expanded)");
    assert(t.w.localStorage.getItem("ui.moreTools") === "1", "remembered");
    const u = await load({ storage: { "ui.moreTools": "1" } });
    assert(u.$("up-actions-extra").classList.contains("show-more"), "…next start too");
  }

  console.log("\n== ⌨ Terminal: hidden until wanted, a badge, shows itself for an AI's command ==");
  {
    const t = await load();
    assert(t.doc.body.classList.contains("term-hidden") && t.$("btn-toggle-terminal").getAttribute("aria-pressed") === "false", "hidden by default");
    t.$("btn-toggle-terminal").click();
    assert(!t.doc.body.classList.contains("term-hidden") && t.$("btn-toggle-terminal").getAttribute("aria-pressed") === "true" && /Hide terminal/.test(t.$("btn-toggle-terminal").textContent), "⌨ shows it");
    assert(t.w.localStorage.getItem("ui.terminal") === "shown", "remembered");
    t.$("btn-toggle-terminal").click();
    const mb = t.$("messages-badge"); mb.textContent = "2"; mb.removeAttribute("data-zero");
    const tb = t.$("term-pending-badge"); tb.textContent = "1"; tb.removeAttribute("data-zero");
    await tick(5);
    assert(t.$("term-toggle-badge").textContent === "3" && !t.$("term-toggle-badge").hasAttribute("data-zero"), "the badge counts messages + commands waiting");
    t.$("term-pending").appendChild(t.doc.createElement("div"));
    await tick(5);
    assert(!t.doc.body.classList.contains("term-hidden") && t.w.localStorage.getItem("ui.terminal") === "hidden", "an AI asking to run a command shows the terminal (not remembered)");
  }

  console.log("\n== ⋯ More on busy sub-tab rows ==");
  {
    const t = await load();
    const row = t.doc.querySelector("#yt-bar [role=\"tablist\"]");
    const shown = [...row.querySelectorAll(":scope > button")].map((b) => b.id);
    assert(JSON.stringify(shown) === JSON.stringify(["yt-sub-episodes", "yt-sub-review", "yt-sub-calendar", "yt-sub-channels", "yt-sub-settings"]), `📺 everyday views in sight: ${shown.join(", ")}`);
    const menu = t.$("yt-sub-more-menu");
    assert(["yt-sub-insight", "yt-sub-content", "yt-sub-books"].every((id) => menu.contains(t.$(id))), "the rest are in ⋯ More (same buttons, same ids)");
    assert(row.lastElementChild.classList.contains("sub-more"), "⋯ More sits last");
    // a module adding a view later
    const late = t.doc.createElement("button"); late.className = "sd-subtab"; late.id = "yt-sub-autopilot"; late.setAttribute("aria-selected", "false"); late.textContent = "🤖 Autopilot";
    row.appendChild(late); await tick(5);
    assert(menu.contains(late) && row.lastElementChild.classList.contains("sub-more"), "a view added later goes in ⋯ More too");
    // open, Esc, focus back
    t.$("yt-sub-more").click();
    assert(!menu.hidden && t.$("yt-sub-more").getAttribute("aria-expanded") === "true" && t.doc.activeElement === menu.querySelector("button"), "opening focuses the first view");
    menu.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    assert(t.doc.activeElement === menu.querySelectorAll("button")[1], "↓ moves through the views");
    menu.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert(menu.hidden && t.doc.activeElement === t.$("yt-sub-more"), "Esc closes and gives focus back");
    // the open view's name on the button
    t.$("yt-sub-insight").setAttribute("aria-selected", "true"); await tick(5);
    assert(t.$("yt-sub-more").textContent === `${t.$("yt-sub-insight").textContent.trim()} ▾` && t.$("yt-sub-more").getAttribute("aria-selected") === "true", `the button names the open view: “${t.$("yt-sub-more").textContent}”`);
    t.$("yt-sub-insight").setAttribute("aria-selected", "false"); await tick(5);
    assert(t.$("yt-sub-more").textContent === "⋯ More", "…and goes back to ⋯ More");
    // a click on a view closes the menu
    t.$("yt-sub-more").click(); t.$("yt-sub-books").click();
    assert(menu.hidden, "choosing a view closes the menu");
    const sd = t.doc.querySelector("#sd-bar [role=\"tablist\"]");
    assert([...sd.querySelectorAll(":scope > button")].map((b) => b.id).join(",") === "sd-sub-generate,sd-sub-library,sd-sub-setup", "🎨 Generate, Library, Set up in sight");
    assert(t.$("sd-sub-setup").textContent.trim() === "⚙ Set up", "plain “⚙ Set up” label");
    assert(t.$("sd-sub-more-menu").contains(t.$("sd-sub-locks")) && t.$("sd-sub-more-menu").contains(t.$("btn-sd-mediatest")), "Character locks, Add-ons and the test in ⋯ More");
  }

  console.log("\n== 🧰 Advanced picture settings ==");
  {
    const t = await load();
    const g = t.$("sd-adv-group");
    assert(g && g.tagName === "DETAILS" && !g.open && g.contains(t.$("sd-sec-hires")) && g.contains(t.$("sd-sec-cn")) && !g.contains(t.$("btn-sd-generate")), "the extra steps are folded in one group; 🎨 Generate stays outside");
    t.$("sd-hr-badge").textContent = "on"; t.$("sd-cn-badge").textContent = "on";
    await tick(20);
    assert(t.$("sd-adv-group-sum").textContent === "2 on", `the group says how many are on: “${t.$("sd-adv-group-sum").textContent}”`);
    t.$("sd-sec-hires").open = true;
    t.$("sd-sec-hires").dispatchEvent(new t.w.Event("toggle"));
    await tick(5);
    assert(g.open, "opening an inner section (e.g. a Remake) opens the group");
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
