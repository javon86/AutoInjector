"""Round 3 (agent opt): long-prompt silences / refusals — akowe/akowe/prompt_budget.py and its three hooks
(assist ``_call_ai`` / ``_call_ai_once``, providers ``call_deadline`` / ``_post_collecting``), the run setting
``fit_prompts`` and the R-12 stress scenarios (tools/stress/section_r12.py)."""
from __future__ import annotations

import copy
import json
import types
from datetime import datetime, timezone

import pytest

from akowe import prompt_budget as pb
from akowe import providers as prov_mod
from akowe.errors import AkoweError

from tools.stress import core


def _words(n: int, seed: int = 0) -> str:
    return " ".join(f"w{(seed * 31 + i) % 997}" for i in range(n))


def editor_ctx() -> tuple[dict, list]:
    """An editor context in the real shape and about the log's size (≈ 57 000 characters with the task)."""
    protected = [{"subject_id": f"s{i}", "predicate": "place.detail", "value": _words(30, i), "source": f"A05:r{i} v1"}
                 for i in range(20)]
    ctx = {
        "book_profile": {"genre": "sf", "content_limits": "no gore"},
        "canon": {"approved_records": [{"record_id": f"r{i}", "concept": _words(30, i),
                                        "key_facts": [_words(14, i * 7 + k) for k in range(8)]} for i in range(18)]},
        "characters": [{"name": f"C{i}", "sheet": {"past": _words(60, i), "wants": _words(30, i)},
                        "voice_card": {"speech": _words(40, i)}} for i in range(8)],
        "protected_facts": protected[:20],
        "chapter_text": _words(3300, 5),
        "outline": {"chapter_id": "ch2", "number": 2, "of": 3},
        "voice_cards": {"cards": [{"name": "C1", "speech": _words(60, 1)}], "others": []},
        "scene_cards": [{"id": f"s{i}", "goal": _words(25, i)} for i in range(5)],
        "pattern_report": {"notes": [_words(20, i) for i in range(12)]},
        "world_texture": [_words(20, i) for i in range(10)],
        "must_fix": [{"habit": "said_bookisms", "label": "x", "count": 4}],
        "fact_checks": {"note": "check", "trade_card": {"steps": [_words(10, 1)]}, "terms": [_words(30, i)
                                                                                           for i in range(10)]},
    }
    return ctx, protected


TASK = "Task: " + _words(1200, 9)
SCHEMA = {"type": "object", "required": ["scores", "findings", "keep", "verdict"], "properties": {}}


# ====================================================================== shrink
def test_shrink_keeps_beginnings_and_floors():
    assert pb.shrink("short", 1) == "short"                      # ids and codes are never cut
    long = "x" * 5000
    out = pb.shrink(long, 1000)
    assert out.endswith(pb.ELLIPSIS) and len(out) <= 1000 and out.startswith("xxx")
    assert len(pb.shrink(long, 10)) == pb.STR_FLOOR + 1          # never below the floor
    lst = [{"a": _words(50, i)} for i in range(20)]
    sl = pb.shrink(lst, 2000)
    assert pb.LIST_FLOOR <= len(sl) < 20 and sl[0] == lst[0] and pb.size(sl) <= 2000
    d = {"big": _words(2000), "small": "keep me", "n": 7}
    sd = pb.shrink(d, 1500)
    assert sd["small"] == "keep me" and sd["n"] == 7 and pb.size(sd) <= 1500
    assert pb.shrink(12, 1) == 12 and pb.shrink(None, 1) is None


# ====================================================================== fit: the editor
def test_editor_fit_never_cuts_the_chapter_and_meets_its_budget():
    ctx, protected = editor_ctx()
    keep = copy.deepcopy(ctx)
    f = pb.fit("editor", TASK, SCHEMA, ctx, protected)
    assert ctx == keep                                             # the caller's context is never changed
    assert f.before > 55000                                        # the log's size
    assert f.after < f.before * 0.75
    assert f.context["chapter_text"] == ctx["chapter_text"]       # the text under review, whole
    assert f.context["must_fix"] == ctx["must_fix"] and f.context["outline"] == ctx["outline"]
    assert f.context["fact_checks"]["trade_card"] == ctx["fact_checks"]["trade_card"]
    assert "protected_facts" not in f.context                      # the duplicate goes first
    assert len(f.protected) == pb.STEPS["editor"]["protected_max"]
    rest = pb.size(f.context) - f.kept
    assert rest <= pb.STEPS["editor"]["context"] + 200
    assert "canon" in f.cut and f.numbers()["after"] == f.after
    assert json.dumps(f.numbers())                                 # numbers and codes only


def test_editor_fit_of_a_short_prompt_changes_nothing():
    ctx = {"chapter_text": "A short chapter.", "outline": {"number": 1}, "canon": {"approved_records": []}}
    f = pb.fit("editor", "task", SCHEMA, ctx, [])
    assert f.context == ctx and f.cut == () and f.after == f.before


def test_unknown_kind_is_measured_but_untouched():
    ctx, protected = editor_ctx()
    f = pb.fit("assist", TASK, SCHEMA, ctx, protected)
    assert f.step is None and f.context is ctx and f.after == f.before == 0


def test_fit_aliases_and_a_broken_context_never_raise():
    assert pb.step_of("craft") is pb.STEPS["editor"] and pb.step_of("nothing") is None
    f = pb.fit("editor", "t", SCHEMA, "not a dict", [])
    assert f.context == "not a dict"


# ====================================================================== fit: the writers' room (nested paths)
def test_writers_room_fit_trims_inside_the_brief_and_keeps_the_promises():
    brief = {"book_profile": {"content_limits": "no gore", "pov": "first"}, "character_mode": {"m": "agency"},
             "premise": {"premise": _words(80)}, "story_rules": [_words(40, i) for i in range(30)],
             "main_plot": _words(500), "chapters": [{"number": i, "summary": _words(40, i)} for i in range(40)],
             "characters": [{"name": f"C{i}", "wants": _words(30, i)} for i in range(12)],
             "this_chapter": {"number": 7, "scene_cards": [{"id": i, "goal": _words(60, i)} for i in range(8)]}}
    ctx = {"brief": brief, "pitches": [{"letter": "A", "idea": _words(60)}, {"letter": "B", "idea": _words(60, 2)}]}
    f = pb.fit("writers_room", "task", {}, ctx, [])
    assert f.before > 20000 and pb.size(f.context) - f.kept <= pb.STEPS["writers_room"]["context"] + 200
    assert f.context["pitches"] == ctx["pitches"]
    b = f.context["brief"]
    assert b["book_profile"] == brief["book_profile"] and b["character_mode"] == brief["character_mode"]
    assert b["premise"] == brief["premise"]
    assert len(b.get("chapters") or []) < 40
    assert ctx["brief"]["chapters"] == brief["chapters"] and len(brief["chapters"]) == 40   # never mutated


# ====================================================================== the retry after a refusal
def _declined():
    e = AkoweError("AI_DECLINED", "", "declined")
    e.refusal = e.declined = e.try_other_ai = True
    return e


def test_a_refusal_of_a_long_prompt_is_retried_once_smaller():
    ctx, protected = editor_ctx()
    f = pb.fit("editor", TASK, SCHEMA, ctx, protected)
    assert f.before >= pb.LONG_PROMPT
    g = pb.smaller(f, _declined(), TASK, SCHEMA, ctx)
    assert g is not None and g.after < f.after and g.context["chapter_text"] == ctx["chapter_text"]
    assert pb.size(g.context) - g.kept <= pb.STEPS["editor"]["context"] * pb.RETRY_FACTOR + 200


def test_no_retry_for_a_timeout_a_limit_a_short_prompt_or_an_unbudgeted_step():
    ctx, protected = editor_ctx()
    f = pb.fit("editor", TASK, SCHEMA, ctx, protected)
    assert pb.smaller(f, AkoweError("TIMEOUT", "", "x"), TASK, SCHEMA, ctx) is None
    lim = AkoweError("UPSTREAM_UNAVAILABLE", "", "x")
    lim.usage_limited = True
    assert pb.smaller(f, lim, TASK, SCHEMA, ctx) is None
    assert pb.smaller(f, AkoweError("RATE_LIMITED", "", "x"), TASK, SCHEMA, ctx) is None
    small = pb.fit("editor", "t", SCHEMA, {"chapter_text": "short"}, [])
    assert pb.smaller(small, _declined(), "t", SCHEMA, {"chapter_text": "short"}) is None
    other = pb.fit("assist", TASK, SCHEMA, ctx, protected)
    assert pb.smaller(other, _declined(), TASK, SCHEMA, ctx) is None
    page = AkoweError("UPSTREAM_UNAVAILABLE", "", "something went wrong")
    assert pb.retryable(page)                                     # a page error ("Something went wrong")


# ====================================================================== the deadline of a checker / optional call
def test_quick_deadline_scales_with_the_prompt_within_bounds():
    assert pb.deadline_s(0) == pb.QUICK_MIN_S
    assert pb.deadline_s(57000) == pytest.approx(pb.QUICK_BASE_S + 114)
    assert pb.deadline_s(10 ** 6) == pb.QUICK_MAX_S
    assert pb.worst_wait_s(57000) < 7 * 60 < 895 + 300            # minutes, not 20
    assert pb.quick("editor") and pb.quick("writers_room") and pb.quick("planned_check")
    assert pb.quick("scenes_check") and not pb.quick("review") and not pb.quick("assist")


def test_quick_call_sets_and_resets_the_late_cap_and_the_call_floor():
    assert pb.late_cap_s() is None and pb.min_call_s() is None
    with pb.quick_call(300.0):
        assert pb.late_cap_s() == pb.QUICK_LATE_S and pb.min_call_s() == 300.0
    assert pb.late_cap_s() is None and pb.min_call_s() is None
    with pb.quick_call(None):
        assert pb.late_cap_s() is None


def test_call_deadline_honours_the_quick_floor():
    slot = {"adapter_id": "autoinjector"}
    soon = datetime.now(timezone.utc).timestamp() + 280
    ctx = types.SimpleNamespace(request={"deadline": datetime.fromtimestamp(soon, timezone.utc)
                                         .strftime("%Y-%m-%dT%H:%M:%SZ")}, op=None)

    def secs(dl):
        return datetime.fromisoformat(dl.replace("Z", "+00:00")).timestamp() - datetime.now(timezone.utc).timestamp()
    assert secs(prov_mod.ProviderRegistry.call_deadline(ctx, slot)) > 295       # the normal 300 s floor
    with pb.quick_call(270.0):
        assert secs(prov_mod.ProviderRegistry.call_deadline(ctx, slot)) < 285   # the quick call's own deadline


def test_the_late_window_of_a_quick_call_is_short(monkeypatch):
    ad = prov_mod.AutoInjectorAdapter("k", "http://127.0.0.1:9")
    sent = []

    def call(method, path, body, timeout_s):
        sent.append(body["timeout_ms"])
        exc = AkoweError("TIMEOUT", "", "late")
        exc.bridge_body = {"typed": True, "late_window_ms": 300000} if len(sent) == 1 else \
            {"typed": True, "late_expired": True}
        raise exc
    monkeypatch.setattr(ad, "_call", call)
    with pb.quick_call(270.0):
        with pytest.raises(AkoweError) as ei:
            ad._post_collecting({"site": "chatgpt", "request_id": "r1", "timeout_ms": 265000}, ("u", "s", "p"),
                                265000)
    assert sent == [265000, int(pb.QUICK_LATE_S * 1000)] and getattr(ei.value, "late_collect_tried", False)
    prov_mod._late_drop(("u", "s", "p"))
    sent.clear()
    with pytest.raises(AkoweError):
        ad._post_collecting({"site": "chatgpt", "request_id": "r2", "timeout_ms": 265000}, ("u", "s", "q"), 265000)
    assert sent[1] == 300000                                       # outside a quick call: the bridge's own window
    prov_mod._late_drop(("u", "s", "q"))


# ====================================================================== the run setting and the forecast
def test_run_setting_fit_prompts(tmp_path):
    from akowe.server import App  # noqa: PLC0415
    app = App(tmp_path / "d", token="t")
    try:
        assert app.autobook._clean_settings({})["fit_prompts"] is True
        assert app.autobook._clean_settings({"fit_prompts": False})["fit_prompts"] is False
        with pytest.raises(AkoweError):
            app.autobook._clean_settings({"fit_prompts": "no"})
    finally:
        try:
            app.close()
        except Exception:  # noqa: BLE001
            pass
    assert pb.enabled(types.SimpleNamespace(run_settings={"fit_prompts": False})) is False
    assert pb.enabled(types.SimpleNamespace()) is True


def test_forecast_counts_the_rare_retry():
    from akowe import run_forecast  # noqa: PLC0415
    on = run_forecast.option_calls({"fit_prompts": True, "checkers": "all"}, 3, 3)["fit_prompts"]
    off = run_forecast.option_calls({"fit_prompts": False, "checkers": "all"}, 3, 3)["fit_prompts"]
    assert on["calls"] > 0 and off["calls"] == 0 and "fit_prompts" in run_forecast.INSIDE_MEASURED


# ====================================================================== the R-12 scenarios
QUICK = {"R-12-a": {core.HANDLED}, "R-12-b": {core.HANDLED}, "R-12-c": {core.HANDLED}, "R-12-d": {core.HANDLED},
         "R-12-e": {core.HANDLED}}


@pytest.fixture(scope="module")
def section_r():
    yield core.load_section("R")
    core.cleanup_tmp()


@pytest.mark.parametrize("rid", sorted(QUICK))
def test_section_r12(section_r, rid):
    _sec, part, letter = rid.split("-")
    o = core.run_one(section_r, section_r.stresses[(part, letter)], seed=0, verbose=False)
    assert o.result in QUICK[rid], (o.result, o.happened, o.issues, o.risks)
    if letter in "bcd":   # a silent AI on an optional step costs minutes, not 20
        assert "≈ 19.9 min lost" not in o.happened and "Per silent call ≈ 5." in " ".join(o.notes)
