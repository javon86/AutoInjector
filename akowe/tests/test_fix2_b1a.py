"""Round 2, batch 1, Akọwe's side (docs/stress/FIX_PLAN_ROUND2.md 1.1, 1.2, 1.5, 1.6 and the capture-stalled contract):
an AI that cannot answer is held down (slot_down.py), a dead timeout moves to another working AI (assist), a TIMEOUT
stop is tried again on its own with another AI (timeout_retry.py), and the failed AI does not vote.

The end-to-end cases run Section R of the stress harness (the "What the Ice Kept" night)."""
from __future__ import annotations

import time

import pytest

from akowe import providers as prov_mod
from akowe import slot_down
from akowe.errors import AkoweError

from tools.stress import core


# ---------------------------------------------------------------------------------------------- the contract
def test_capture_stalled_contract_variants():
    assert slot_down.capture_stalled({"capture_stalled": True})
    assert slot_down.capture_stalled({"reason": "capture_stalled"})
    assert slot_down.capture_stalled({"reason": "unreadable"})
    assert slot_down.capture_stalled({"error": "CAPTURE_STALLED"})
    assert slot_down.capture_stalled({"problem": "capture_stalled"})
    assert not slot_down.capture_stalled({"typed": True, "late_expired": True})
    assert not slot_down.capture_stalled(None)


def test_a_stalled_hand_back_is_an_ai_that_is_down():
    err = prov_mod.AutoInjectorAdapter._classify_http(504, "", {"error": "TIMEOUT", "typed": True,
                                                                 "late_expired": True, "capture_stalled": True},
                                                      "chatgpt")
    assert err.code == "UPSTREAM_UNAVAILABLE" and err.site_state == "repairing"
    assert err.site_problem == "CAPTURE_STALLED" and err.capture_stalled
    assert "_" not in err.errors[0]["message"].replace("UPSTREAM_UNAVAILABLE", "")


def test_a_stalled_504_is_never_re_joined(monkeypatch):
    ad = prov_mod.AutoInjectorAdapter("k")
    calls = []

    def call(method, path, body, timeout_s):
        calls.append(body)
        err = AkoweError("TIMEOUT", "", "x")
        err.bridge_body = {"typed": True, "capture_stalled": True, "late_window_ms": 300000}
        raise err
    monkeypatch.setattr(ad, "_call", call)
    with pytest.raises(AkoweError):
        ad._post_collecting({"site": "chatgpt", "request_id": "r1", "prompt": "p"}, ("u", "chatgpt", "p"), 60000)
    assert len(calls) == 1


def test_health_capture_stalled_reads_as_being_repaired():
    info = prov_mod.normalize_site_info({"state": "ok", "ready": True, "capture_stalled": True})
    assert info["state"] == "repairing" and info["problem"] == "CAPTURE_STALLED"


def test_dead_timeout():
    web = {"adapter_id": "autoinjector", "site": "chatgpt"}

    def to(body, tried=False):
        e = AkoweError("TIMEOUT", "", "x")
        e.bridge_body, e.late_collect_tried = body, tried
        return e
    assert slot_down.dead_timeout(to({"typed": True, "late_expired": True}), web)
    assert slot_down.dead_timeout(to({"typed": True}, tried=True), web)
    assert not slot_down.dead_timeout(to({"typed": False}), web)       # never typed: a busy site
    assert not slot_down.dead_timeout(to({"typed": True}), web)        # its answer may still come
    assert not slot_down.dead_timeout(to({"typed": True, "late_expired": True}), {"adapter_id": "anthropic"})


# ---------------------------------------------------------------------------------------------- held down
class _States:
    """A test adapter that only reports site states (and check-in times)."""

    def __init__(self):
        self.ok_at = {}

    def site_state(self, slot):
        return {"state": "ok", "last_probe_ok_at": self.ok_at.get(slot["slot_id"])}


@pytest.fixture()
def reg(tmp_path):
    from akowe.server import App
    from test_server import TOKEN
    app = App(tmp_path / "d", token=TOKEN)
    pr = app.engine.providers
    pr.secret_path = tmp_path / "s.json"
    pr.test_adapter = _States()
    for sid, site in (("AI-1", "claude"), ("AI-2", "chatgpt"), ("AI-3", "gemini")):
        pr.configure_slot(sid, {"adapter_id": "autoinjector", "site": site})
    assert pr.health.hold_s > 0
    return pr


def _slot(pr, sid):
    return next(s for s in pr.slots() if s["slot_id"] == sid)


def test_a_held_down_slot_is_skipped_while_another_ai_works(reg):
    reg.health.mark_down("AI-2", "TIMEOUT", "TIMEOUT")
    assert not reg.available(_slot(reg, "AI-2"))
    st = reg.slot_status(_slot(reg, "AI-2"))
    assert st["state"] == "broken" and st["problem"] == "TIMEOUT" and not st["working"]
    assert "AI-2" not in [s["slot_id"] for s in reg.eligible("p", "text", 100)]
    err = reg.down_error([_slot(reg, "AI-2")])
    assert err.no_wait  # a job asking for exactly that AI goes on without it at once
    reg.health.clear("AI-2")  # one of its calls answered
    assert reg.available(_slot(reg, "AI-2"))


def test_with_one_ai_only_it_is_never_held_down(reg):
    for sid in ("AI-1", "AI-3"):
        reg.configure_slot(sid, {"adapter_id": "none"})
    reg.health.mark_down("AI-2", "TIMEOUT", "TIMEOUT")
    assert reg.available(_slot(reg, "AI-2"))
    pinned = prov_mod.PinnedProviders(reg, "AI-1")
    reg.configure_slot("AI-1", {"adapter_id": "autoinjector", "site": "claude"})
    reg.health.mark_down("AI-1", "TIMEOUT", "TIMEOUT")
    assert pinned.available(_slot(reg, "AI-1"))  # the author's pick has no other AI to go to


def test_a_check_in_brings_it_back_the_first_time_only(reg):
    reg.health.mark_down("AI-2", "TIMEOUT", "TIMEOUT")
    reg.test_adapter.ok_at["AI-2"] = time.time() + 5  # the bridge: a check-in after the failure passed
    assert reg.available(_slot(reg, "AI-2"))
    reg.health.mark_down("AI-2", "TIMEOUT", "TIMEOUT")  # it failed again: a check-in alone is no proof any more
    reg.test_adapter.ok_at["AI-2"] = time.time() + 10
    assert not reg.available(_slot(reg, "AI-2"))
    assert reg.health.downs.lift("AI-2")  # a check-in Akọwe asked for (a run's start / resume)
    assert reg.available(_slot(reg, "AI-2"))


def test_the_hold_ends(reg, monkeypatch):
    monkeypatch.setattr(slot_down, "DOWN_HOLD_S", (0.0, 0.0))
    reg.health.mark_down("AI-2", "TIMEOUT", "TIMEOUT")
    time.sleep(0.01)
    assert reg.available(_slot(reg, "AI-2"))


def test_hold_zero_switches_it_off(reg):
    reg.health.hold_s = 0.0
    reg.health.mark_down("AI-2", "TIMEOUT", "TIMEOUT")
    assert reg.available(_slot(reg, "AI-2"))


def test_failed_sends_hold_a_slot_down_though_its_health_reads_ok(reg):
    slot = _slot(reg, "AI-1")
    for _ in range(slot_down.SEND_FAILS_DOWN):
        reg._note_down(slot, AkoweError("UPSTREAM_UNAVAILABLE", "", "the web site pane is not available"))
    assert not reg.available(slot)
    assert reg.slot_status(slot)["problem"] == "SEND_FAILED"


def test_a_site_error_notice_is_not_a_failed_send(reg):
    slot = _slot(reg, "AI-1")
    for _ in range(5):
        e = AkoweError("UPSTREAM_UNAVAILABLE", "", "site error")
        e.retry_after_s = 30.0
        reg._note_down(slot, e)
    assert reg.available(slot)


# ---------------------------------------------------------------------------------------------- the night, end to end
@pytest.fixture(scope="module")
def section_r():
    yield core.load_section("R")
    core.cleanup_tmp()


END_TO_END = {
    "R-1-a": {core.HANDLED},   # review timeouts move to Gemini, no stop, ChatGPT is not asked again
    "R-1-g": {core.HANDLED},   # the writer's timeouts move to ChatGPT and stay there
    "R-2-b": {core.HANDLED},   # the second try goes to another AI, never the same one after 60 s
    "R-4-a": {core.SAFE},      # a stop no AI could avoid, then tried again on its own when Gemini works
    "R-4-b": {core.SAFE},      # ... and ChatGPT is not among the voters
    "R-10-c": {core.HANDLED},  # AutoInjector's capture-stalled hand-back: moved on within ~3 min
    "R-10-d": {core.HANDLED},  # ChatGPT unreadable on every call: one timeout in all, no stop
    "R-10-g": {core.HANDLED},  # failed sends while health reads ok: held down after two calls
}


@pytest.mark.parametrize("rid", sorted(END_TO_END))
def test_section_r_round_two(section_r, rid):
    _sec, part, letter = rid.split("-")
    o = core.run_one(section_r, section_r.stresses[(part, letter)], seed=0, verbose=False)
    assert o.result in END_TO_END[rid], (o.result, o.happened, o.issues, o.risks)


def test_the_assist_move_never_gives_a_review_to_its_writer(section_r):
    """R-3-a: every AI times out on reviews; the writer Claude is not asked, the stop is safe."""
    from tools.stress import section_r as R  # noqa: PLC0415
    with core.Harness("R-0-y", "R", "0", "y", "writer", time_limit=120) as h:
        R.real_app(h)
        h.chaos.add(core.Rule(core.timeout(), kinds="review"))
        res = R.author_loop(h, max_stops=1)
        assert res["stops"] == ["TIMEOUT@canon"] and res["status"] == "done"
        asked = {t[3] for t in h.chaos.trace if t[4] and t[2] == "canon"}
        assert asked == {"AI-2", "AI-3"}


def test_no_wait_errors_are_not_waited_on():
    from akowe.jobs import is_busy_error  # noqa: PLC0415
    e = AkoweError("UPSTREAM_UNAVAILABLE", "", "x")
    e.no_wait = True
    assert not is_busy_error(e)
