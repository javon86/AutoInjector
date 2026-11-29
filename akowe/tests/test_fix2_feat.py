"""🎯 Reconnect an AI from the ⚡ Make-a-book window — the checks that need no browser (the browser test is
tests/campaign/ui/test_ui_reconnect.py; AutoInjector's side is desktop-app/test/fix2-feat.test.js)."""
from __future__ import annotations

import re
from pathlib import Path

WEB = Path(__file__).resolve().parents[1] / "akowe" / "web"


def test_reconnect_module_is_wired_into_both_windows():
    app = (WEB / "app.js").read_text(encoding="utf-8")
    assert "import * as RC from './reconnect.js';" in app
    setup = app[app.index("async function renderMakeSetup"):app.index("function renderRun()")]
    run = app[app.index("function renderRun()"):app.index("function runAiAlerts")]
    assert "mbReconnect().el" in setup, "the ⚡ start window has the 🎯 bar"
    assert "mbReconnect().el" in run, "the run window has the 🎯 bar"


def test_reconnect_module_names_only_the_three_ais_and_logs_nothing():
    src = (WEB / "reconnect.js").read_text(encoding="utf-8")
    sites = re.search(r"const SITES = \[(.*?)\];", src, re.S).group(1)
    assert re.findall(r"\['(\w+)', '", sites) == ["chatgpt", "claude", "gemini"]
    assert "console." not in src and "noteClientError" not in src, "nothing is logged"
    assert "autoInjectorHost" in src and "/slots/states" in src
    # the words the author sees: no underscores / codes
    msgs = re.findall(r"text: `([^`]*)`", src)
    assert len(msgs) >= 4
    for words in msgs:
        assert "_" not in words, words
