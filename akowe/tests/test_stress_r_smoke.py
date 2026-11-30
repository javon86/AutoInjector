"""Smoke test of the stress harness's Section R (the real-world run) with its quick ✅ / 🟡 cases (never ❌ / ⚠️).

The full Section R run and its report: ``python -m tools.stress.run --section R`` (docs/stress/R-real-world-run.md).
"""
from __future__ import annotations

import pytest

from tools.stress import core

QUICK = {  # result ID -> the results it may have (✅ HANDLED / 🟡 SAFE STOP)
    "R-2-a": {core.HANDLED},   # a late reviewer answer inside the late window is used
    "R-2-c": {core.HANDLED},   # a late chapter inside the late window is used
    "R-3-a": {core.SAFE},      # no AI can review: a safe stop, Try again finishes
    "R-3-b": {core.SAFE},      # no AI can write: a safe stop, Try again finishes
    "R-5-b": {core.HANDLED},   # a typed pen name: no placeholder author anywhere
    "R-7-a": {core.HANDLED},   # valid exact cuts are kept
    "R-9-b": {core.HANDLED},   # matching planned-detail fixes put everything on the page
    "R-10-a": {core.HANDLED},  # Claude's pane broken all run: the work moves, no stop
    # round-2 fixes, batch 4 (the finished book)
    "R-5-a": {core.HANDLED},   # no pen name: no placeholder author in any file, and a ⚠️ note
    "R-6-a": {core.HANDLED},   # a long sentence copied into a later chapter is cut there
    "R-7-c": {core.HANDLED},   # cuts quoted with ' for ’ are matched and kept
    "R-8-a": {core.HANDLED},   # the editor's notes are about the final version
    "R-9-a": {core.HANDLED},   # planned details still missing: a second try, then listed
    "R-10-f": {core.HANDLED},  # "Crewman Two" gets a real name
    # round 3 (rev): the reviewers will not approve a record — the run decides, the notes are kept
    "R-11-a": {core.HANDLED},  # REVISE forever on chapter 3: no stop, approved by the AIs' vote, notes kept
    "R-11-b": {core.HANDLED},  # REVISE forever on a character sheet: the same
    "R-11-c": {core.HANDLED},  # small notes only: approved with the notes, no extra AI calls
    "R-11-d": {core.SAFE},     # the vote cannot decide: the author's stop, saying why
    "R-11-e": {core.SAFE},     # "Show me first": the author's stop, as chosen
    # Q3 craft (the "Scionwood" book): counts, cuts, payoffs, technical realism
    "R-13-a": {core.HANDLED},  # 16 ≠ 8 + 5 + 2 and lost oats eaten: confirmed, fixed, later writers told
    "R-13-b": {core.HANDLED},  # the counts check times out: the book goes on, Akọwe's candidates listed
    "R-13-c": {core.HANDLED},  # chapters over their share the chapter rounds did not cut: cut before assembly
    "R-13-d": {core.HANDLED},  # the reviewer does not pass the shorter text: the smaller, safer set is kept
    "R-13-e": {core.HANDLED},  # a chapter the author approved anyway still gets its cut round
    "R-13-f": {core.HANDLED},  # an overdue payoff is worked into its chapter and checked again
    "R-13-g": {core.HANDLED},  # a trade detail the trade card lists as wrong is put right
}


@pytest.fixture(scope="module")
def section_r():
    yield core.load_section("R")
    core.cleanup_tmp()  # the harness's own /dev/shm folder


@pytest.mark.parametrize("rid", sorted(QUICK))
def test_section_r_quick_case(section_r, rid):
    _sec, part, letter = rid.split("-")
    o = core.run_one(section_r, section_r.stresses[(part, letter)], seed=0, verbose=False)
    assert o.result in QUICK[rid], (o.result, o.happened, o.issues, o.risks)
    assert not any("key" in i.lower() or "book text" in i for i in o.issues)


def test_clock_bridge_counts_a_real_timeout_and_its_late_window(section_r):
    from tools.stress import section_r as R  # noqa: PLC0415
    with core.Harness("R-0-z", "R", "0", "z", "clock", time_limit=120) as h:
        b = R.real_app(h)
        h.chaos.add(core.Rule(core.timeout(), kinds="review", slots="AI-2", times=1))
        res = R.author_loop(h)
        assert res["status"] == "done" and not res["hang"]
        assert b.outcomes("TIMEOUT") == 1 and b.outcomes("LATE_EXPIRED") == 1
        assert b.clock > 15 * 60   # the whole timeout Akọwe asked for + the late window


def test_generated_chapter_sentences_are_distinct():
    from tools.stress import section_r as R  # noqa: PLC0415
    a, b = R.gen_chapter(1, 1500), R.gen_chapter(3, 1500)
    sa = {s for p in a.split("\n\n") for s in p.split(". ")}
    sb = {s for p in b.split("\n\n") for s in p.split(". ")}
    assert len(a.split()) >= 1500 and not (sa & sb)
