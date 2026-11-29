"""🎯 Reconnect an AI from the ⚡ Make-a-book window (reconnect.js; AutoInjector side: desktop-app/akowe-reconnect.js).

Inside AutoInjector the page has window.autoInjectorHost (its 📖 Akọwe tab's preload): one 🎯 Reconnect button per AI
with AutoInjector's state, a broken AI's button stands out, pressing it asks AutoInjector to open that AI's 🎯 card
and start 🔢 Do it for me with a number; "busy with Akọwe's request" offers anyway / wait. The run window has the same
bar. Without AutoInjector the buttons are not shown (one line says where they are when Akọwe uses AutoInjector)."""
from __future__ import annotations

import time

import pytest

from .ui_helpers import assert_clean, open_app, open_make_book

# A stand-in for desktop-app/akowe-view-preload.js: Gemini is broken, ChatGPT is busy with Akọwe's request (once).
FAKE_HOST = """
(() => {
  const calls = [];
  let chatgptBusy = true;
  const sites = () => ({ ok: true, version: 1, sites: {
    chatgpt: { site: 'chatgpt', name: 'ChatGPT', state: 'ok', problem: null, enabled: true, teaching: false, busy: chatgptBusy },
    claude: { site: 'claude', name: 'Claude', state: 'ok', problem: null, enabled: true, teaching: false, busy: false },
    gemini: { site: 'gemini', name: 'Gemini', state: 'broken', problem: 'NO_REPLY_FOUND', enabled: true, teaching: false, busy: false } } });
  window.__rcCalls = calls;
  window.autoInjectorHost = Object.freeze({
    version: 1,
    sites: async () => sites(),
    reconnect: async (site, opts) => {
      const force = !!(opts && opts.force);
      calls.push({ site, force });
      if (site === 'chatgpt' && chatgptBusy && !force) return { ok: false, site, error: 'BUSY', canForce: true,
        message: 'ChatGPT is working on a request from Akọwe right now. You can wait until it finishes, or set ChatGPT up anyway — that request is then let go and Akọwe asks again later.' };
      if (site === 'chatgpt') chatgptBusy = false;
      return { ok: true, site, number: '4821', already: false, shown: true,
        message: `AutoInjector is showing ${site === 'gemini' ? 'Gemini' : site === 'claude' ? 'Claude' : 'ChatGPT'} now. Type 4821 into its message box and press Send — AutoInjector learns the rest by itself.` };
    },
  });
})();
"""


def calls(page):
    return page.evaluate("window.__rcCalls")


def test_reconnect_buttons_inside_autoinjector(make_context, ai_server):
    ctx = make_context()
    ctx.add_init_script(FAKE_HOST)
    page = open_app(ctx, ai_server)
    open_make_book(page)
    dlg = page.locator("#mab-dialog")
    bar = dlg.locator("[data-testid=mb-reconnect]")
    bar.locator("[data-testid=mb-reconnect-gemini][data-state=broken]").wait_for(timeout=10000)
    for site, name in (("chatgpt", "ChatGPT"), ("claude", "Claude"), ("gemini", "Gemini")):
        assert f"Reconnect {name}" in bar.locator(f"[data-testid=mb-reconnect-{site}]").inner_text()
    # the broken AI stands out; the working ones say so
    assert "rc-bad" in bar.locator("[data-testid=mb-reconnect-gemini]").get_attribute("class")
    assert "needs fixing" in bar.locator("[data-testid=mb-reconnect-gemini]").inner_text()
    assert "rc-bad" not in bar.locator("[data-testid=mb-reconnect-claude]").get_attribute("class")
    assert "working" in bar.locator("[data-testid=mb-reconnect-claude]").inner_text()

    # press Gemini's: AutoInjector is asked for Gemini, the words say type the number and press Send
    bar.locator("[data-testid=mb-reconnect-gemini]").click()
    msg = bar.locator("[data-testid=mb-reconnect-msg]")
    msg.wait_for(timeout=5000)
    page.wait_for_function("() => /4821/.test(document.querySelector('[data-testid=mb-reconnect-msg]').textContent)", timeout=5000)
    assert calls(page) == [{"site": "gemini", "force": False}]
    assert "press Send" in msg.inner_text() and "📖 Akọwe tab" in msg.inner_text()

    # ChatGPT is busy with Akọwe's request: say so, offer anyway / wait; nothing forced by itself
    bar.locator("[data-testid=mb-reconnect-chatgpt]").click()
    bar.locator("[data-testid=mb-reconnect-anyway]").wait_for(timeout=5000)
    assert "working on a request from Akọwe" in msg.inner_text()
    assert bar.locator("[data-testid=mb-reconnect-wait]").is_visible()
    assert calls(page)[-1] == {"site": "chatgpt", "force": False}
    bar.locator("[data-testid=mb-reconnect-wait]").click()
    assert "again when it has finished" in msg.inner_text()
    assert len(calls(page)) == 2
    bar.locator("[data-testid=mb-reconnect-chatgpt]").click()
    bar.locator("[data-testid=mb-reconnect-anyway]").wait_for(timeout=5000)
    bar.locator("[data-testid=mb-reconnect-anyway]").click()
    page.wait_for_function("() => window.__rcCalls.length === 4", timeout=5000)
    assert calls(page)[-1] == {"site": "chatgpt", "force": True}
    page.wait_for_function("() => /4821/.test(document.querySelector('[data-testid=mb-reconnect-msg]').textContent)", timeout=5000)
    assert bar.locator("[data-testid=mb-reconnect-anyway]").count() == 0
    assert_clean(page, "reconnect bar")


@pytest.fixture
def slow_ai(bridge):
    bridge.delay = 0.35
    yield bridge
    bridge.delay = 0.0


def test_reconnect_bar_in_the_run_window(make_context, ai_server, slow_ai):
    ctx = make_context()
    ctx.add_init_script(FAKE_HOST)
    page = open_app(ctx, ai_server)
    open_make_book(page)
    dlg = page.locator("#mab-dialog")
    dlg.get_by_role("button", name="⚡ Start — let the AI choose everything").click()
    dlg.locator(".mb-steps").wait_for(timeout=15000)
    bar = dlg.locator("[data-testid=mb-reconnect]")
    bar.locator("[data-testid=mb-reconnect-claude]").wait_for(timeout=10000)
    bar.locator("[data-testid=mb-reconnect-claude]").click()
    page.wait_for_function("() => window.__rcCalls.length === 1", timeout=5000)
    assert calls(page) == [{"site": "claude", "force": False}]
    # the message survives the run window's redraws (progress keeps moving)
    page.wait_for_timeout(1500)
    assert "4821" in dlg.locator("[data-testid=mb-reconnect-msg]").inner_text()
    # stop the run so the other tests get a quiet server
    run = ai_server.api("GET", "/autobook")["runs"][0]
    ai_server.api("POST", f"/autobook/{run['id']}/cancel", {})
    t0 = time.time()
    while time.time() - t0 < 30 and ai_server.api("GET", f"/autobook/{run['id']}").get("alive"):
        time.sleep(0.2)
    assert_clean(page, "reconnect in the run window")


def test_without_autoinjector_the_buttons_are_not_shown(make_context, ai_server, server):
    # Akọwe in a normal browser, using its AIs through AutoInjector: one line says where the buttons are
    page = open_app(make_context(), ai_server)
    open_make_book(page)
    dlg = page.locator("#mab-dialog")
    dlg.locator("[data-testid=mb-reconnect-hint]").wait_for(timeout=10000)
    assert "inside AutoInjector" in dlg.locator("[data-testid=mb-reconnect-hint]").inner_text()
    assert dlg.locator("[data-testid=mb-reconnect-chatgpt]").count() == 0
    assert_clean(page, "no host, AutoInjector slots")
    # no AI through AutoInjector at all: nothing is shown
    page2 = open_app(make_context(), server)
    open_make_book(page2)
    page2.locator("#mab-dialog [data-testid=mb-start]").wait_for(timeout=10000)
    page2.wait_for_timeout(500)
    assert page2.locator("#mab-dialog [data-testid=mb-reconnect]").is_hidden()
    assert page2.locator("#mab-dialog [data-testid=mb-reconnect-hint]").count() == 0
    assert_clean(page2, "no host, no AutoInjector")
