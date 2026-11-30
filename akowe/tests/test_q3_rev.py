"""⚖️ Round 3 (rev): the run decides when the AI reviewers will not approve a record (run_decides.py) — the Scionwood
run waited ~2¼ h on a character sheet and ~4 h on chapter 3 (REVIEW_DECISION) with three AIs working.

Small notes only → approved, notes kept; a big note → one fix by ANOTHER AI and an independent re-review; still not
approved → the AIs vote (all must agree); the stop stands only when the vote cannot decide, for author-only topics,
or with "Show me first". The book report / approval list say which records the run approved and why."""
from __future__ import annotations

import json

import pytest

from akowe import approval_trust, run_decides, run_forecast
from akowe.errors import AkoweError

from autobook_fake import BookFakeAI
from test_autobook import make_app, run_book, steps

MINOR = {"verdict": "REVISE", "reasons": ["The middle could be a touch tighter."],
         "suggested_changes": ["Trim one sentence."], "confidence": 0.8}
MAJOR = {"verdict": "REVISE", "reasons": ["His age contradicts the timeline in the plan."],
         "suggested_changes": ["Make his age agree with the timeline."], "confidence": 0.8}
DECIDE = {"review_decide": "decide"}  # the product default (run_book defaults to "Show me first")
OK = {"verdict": "APPROVE", "reasons": ["It fits."], "suggested_changes": [], "confidence": 0.9}


def per_record(plan: dict, default=None):
    """A reviewer that answers per record (A01 concept, else module id) from ``plan``: key -> [review, …] (the last
    one repeats) ; others ``default`` (APPROVE)."""
    seen: dict[str, int] = {}

    def rv(ctx):
        d = json.loads(ctx["draft"]["data_json"])
        key = d.get("concept") if ctx["draft"]["module_id"] == "A01" else ctx["draft"]["module_id"]
        answers = plan.get(key)
        if not answers:
            return dict(default or OK)
        n = seen.get(key, 0)
        seen[key] = n + 1
        return dict(answers[min(n, len(answers) - 1)])
    return rv


def events(app, run, code):
    return [e for e in app.autobook.get(run["id"])["events"] if e.get("code") == code]


# ---------------------------------------------------------------------------------------------- the pure parts
@pytest.mark.parametrize("note,minor", [
    ("The middle could be a touch tighter.", True),
    ("Consider a stronger verb in the last line.", True),
    ("His age contradicts the timeline in the plan.", False),
    ("The count of cuttings does not add up.", False),
    ("Consider fixing the missing scene.", False),   # a polish word, but something is missing: major
    ("The weather arrives too late.", False),        # unclear: major (conservative)
])
def test_triage_minor_only_when_nothing_is_broken(note, minor):
    assert run_decides.is_minor(note) is minor


def test_triage_reject_is_always_major_and_empty_notes_are_not():
    t = run_decides.triage({"verdict": "REJECT", "reasons": ["Could be smoother."]})
    assert t["major"] and not t["minor"]
    t = run_decides.triage({"verdict": "REVISE", "reasons": [], "suggested_changes": []})
    assert not t["major"] and not t["notes"]
    t = run_decides.triage({"verdict": "REVISE", "reasons": ["Could be smoother.", "The timeline is wrong."]})
    assert len(t["major"]) == 1 and len(t["minor"]) == 1


def test_run_setting_default_choices_and_old_runs():
    assert run_decides.clean_run_option({}) == {"review_decide": "decide"}
    assert run_decides.clean_run_option({"review_decide": "show_me"}) == {"review_decide": "show_me"}
    with pytest.raises(AkoweError):
        run_decides.clean_run_option({"review_decide": "maybe"})
    assert run_decides.mode_of({"settings": {"review_decide": "decide"}}) == "decide"
    assert run_decides.mode_of({"settings": {}}) == "show_me"  # a run started before the setting: as it was


def test_forecast_counts_the_extra_calls_only_when_deciding(tmp_path):
    app = make_app(tmp_path, fake=BookFakeAI())
    on = run_forecast.option_calls(run_forecast.options_of(app, {}), 3, 3)["review_decide"]
    off = run_forecast.option_calls(run_forecast.options_of(app, {"review_decide": "show_me"}), 3, 3)
    assert on["calls"] > 0 and off["review_decide"]["calls"] == 0 and "⚖️" in on["label"]
    assert run_forecast.option_calls(run_forecast.options_of(app, {}), 3, 1)["review_decide"]["calls"] == 0


# ---------------------------------------------------------------------------------------------- whole runs
def test_small_notes_on_chapters_are_approved_with_the_notes_kept(tmp_path):
    fake = BookFakeAI()
    fake.verdicts = [per_record({"C02": [MINOR]})] * 200
    app = make_app(tmp_path, fake=fake)
    run = run_book(app, DECIDE)
    assert run["status"] == "done", (run["phase"], run.get("problem"))
    dec = run["run_decided"]
    assert dec and {d["how"] for d in dec} == {"minor_notes"} and all(d["notes"] for d in dec)
    assert any("only small notes" in d["why"] for d in dec)
    assert not events(app, run, "RUN_DECIDES_FIX")  # nothing major: no extra fix round
    assert any("approved by the run's decision" in x for x in run["check_later"])
    lines = [e["line"] for e in approval_trust.entries(app.store, run["project_id"], "main")
             if e["how"] == "run_decided"]
    assert lines and all("approved by the run's decision, not by the AI reviewers" in x for x in lines)
    rep = app.reports.make("author", run["project_id"], "main", ai=False)  # the book report says it too
    assert rep["run_decided"] and all(e["how"] == "run_decided" and e["why"] for e in rep["run_decided"])
    assert any("approved by the run's decision" in w for w in rep["warnings"])


def test_a_big_note_gets_one_fix_by_another_ai_and_an_independent_review(tmp_path):
    fake = BookFakeAI()
    fake.verdicts = [per_record({"Tom Reed": [MAJOR, MAJOR, OK]})] * 200  # the same note twice: a loop
    app = make_app(tmp_path, fake=fake)
    run = run_book(app, DECIDE)
    assert run["status"] == "done", (run["phase"], run.get("problem"))
    fix = events(app, run, "RUN_DECIDES_FIX")
    assert len(fix) == 1 and "Tom Reed (character)" in fix[0]["message"]
    # the reviewer approved the extra fix: the usual approval, nothing decided by the run for Tom Reed
    assert not [d for d in run.get("run_decided") or [] if "Tom Reed" in d["subject"]]
    rid = fix[0]["record_id"]
    fixes = app.review.fixes(run["project_id"], "main")
    slots = [v["slot"] for k, v in fixes.items() if k.startswith(rid + ":")]
    assert len(slots) == 2 and slots[1] != slots[0], slots  # the extra fix by another AI than the one that fixed it
    reviews = app.review.reviews(run["project_id"], "main")
    last = max((v for k, v in reviews.items() if k.startswith(rid + ":")), key=lambda v: v["version"])
    assert last["verdict"] == "APPROVE" and last["independent"] and last["slot"] != slots[-1]


def test_reviewers_keep_saying_revise_on_a_character_sheet_the_ais_vote_and_the_book_finishes(tmp_path):
    fake = BookFakeAI()
    fake.verdicts = [per_record({"Tom Reed": [MAJOR]})] * 200
    app = make_app(tmp_path, fake=fake)
    run = run_book(app, DECIDE)
    assert run["status"] == "done", (run["phase"], run.get("problem"))
    dec = [d for d in run["run_decided"] if "Tom Reed" in d["subject"]]
    assert len(dec) == 1 and dec[0]["how"] == "vote" and "agreed" in dec[0]["why"] and dec[0]["notes"]
    assert events(app, run, "RUN_DECIDES_FIX") and events(app, run, "RUN_DECIDES_VOTE")
    assert fake.kinds.count("stand_in") >= 2


def test_reviewers_keep_saying_revise_on_a_chapter_the_book_finishes_with_notes(tmp_path):
    fake = BookFakeAI()
    fake.verdicts = [per_record({"C02": [MAJOR]})] * 400
    app = make_app(tmp_path, fake=fake)
    run = run_book(app, DECIDE)
    assert run["status"] == "done", (run["phase"], run.get("problem"))
    chs = [d for d in run["run_decided"] if d["subject"].startswith("Chapter")]
    assert chs and all(d["how"] == "vote" and d["notes"] for d in chs)
    assert steps(run)["chapters"]["state"] == "done"


def test_a_split_vote_stops_for_the_author_with_the_votes_in_the_message(tmp_path):
    fake = BookFakeAI()
    fake.verdicts = [per_record({"Tom Reed": [MAJOR]})] * 200
    fake.stand_in_default = {"pick": "unsure", "confident": 0.3, "why": "Hard to tell."}
    app = make_app(tmp_path, fake=fake)
    run = run_book(app, DECIDE)
    assert run["status"] == "paused", run["phase"]
    prob = run["problem"]
    assert prob["code"] in ("REVIEW_NOT_PASSED", "REVIEW_DECISION") and prob["subject"] == "Tom Reed (character)"
    assert prob["run_decides"]["code"] == "UNSURE" and "waiting for you" in prob["message"]
    assert events(app, run, "RUN_DECIDES_WAITS")


def test_a_reviewer_that_keeps_rejecting_gets_one_more_fix_then_the_author_decides(tmp_path):
    fake = BookFakeAI()
    fake.verdicts = [per_record({"Tom Reed": [dict(MAJOR, verdict="REJECT")]})] * 200
    app = make_app(tmp_path, fake=fake)
    run = run_book(app, DECIDE)
    assert run["status"] == "paused" and run["problem"]["subject"] == "Tom Reed (character)"
    assert run["problem"]["run_decides"]["code"] == "REJECTED" and "wrong for the book" in run["problem"]["message"]
    assert events(app, run, "RUN_DECIDES_FIX") and not events(app, run, "RUN_DECIDES_VOTE")
    assert not [d for d in run.get("run_decided") or [] if "Tom Reed" in d["subject"]]


def test_show_me_first_stops_as_before(tmp_path):
    fake = BookFakeAI(verdicts=["REVISE", "REVISE", "REJECT"])
    app = make_app(tmp_path, fake=fake)
    run = run_book(app, {"review_decide": "show_me"})
    assert run["status"] == "paused" and run["problem"]["code"] == "REVIEW_NOT_PASSED"
    assert fake.kinds.count("fix") == 2 and not run.get("run_decided")


def test_content_limits_stay_the_authors(tmp_path):
    bad = dict(MAJOR, content_limits_breach="A scene is more graphic than your limits allow.")
    fake = BookFakeAI()
    fake.verdicts = [per_record({"Tom Reed": [bad]})] * 200
    app = make_app(tmp_path, fake=fake)
    run = run_book(app, DECIDE)
    assert run["status"] == "paused" and run["problem"]["subject"] == "Tom Reed (character)"
    assert events(app, run, "RUN_DECIDES_AUTHOR") and not events(app, run, "RUN_DECIDES_FIX")


def test_logs_hold_codes_only(tmp_path, caplog):
    import logging
    caplog.set_level(logging.INFO, logger="akowe.run_decides")
    fake = BookFakeAI()
    fake.verdicts = [per_record({"Tom Reed": [MAJOR]})] * 200
    app = make_app(tmp_path, fake=fake)
    run_book(app, DECIDE)
    text = "\n".join(r.getMessage() for r in caplog.records if r.name == "akowe.run_decides")
    assert "run-decides" in text and "timeline" not in text and "Tom Reed" not in text


# ---------------------------------------------------------------------------------------------- 🧭 checkpoints
class _Svc:
    def __init__(self, app):
        self.app, self.store, self.events = app, app.store, []

    def event(self, run, kind, msg, **kw):
        self.events.append((kind, msg, kw.get("code")))

    def save(self, run):
        pass


def test_checkpoint_goes_on_only_when_safe(tmp_path, monkeypatch):
    from akowe import checkpoints, stand_in, stand_in_checkpoint as sic
    app = make_app(tmp_path, fake=BookFakeAI())
    svc = _Svc(app)
    run = {"id": "r1", "project_id": "p", "branch_id": "main", "settings": {"review_decide": "decide"}}
    monkeypatch.setattr(checkpoints, "_texts", lambda s, r: {"ch1": {"text": "x"}, "ch2": {"text": "y"}})
    monkeypatch.setattr(checkpoints, "_locked", lambda *a: [])
    monkeypatch.setattr(sic, "_main_names", lambda *a: ["Mara"])
    monkeypatch.setattr(stand_in, "_is_last_chapter", lambda a, r, p: p.get("chapter_id") == "ch2")
    cp = {"id": "cp1", "problems": [{"id": "x1", "chapter_id": "ch1", "number": 1, "status": "waiting",
                                     "problem": "The lamp is green here but blue earlier.", "source": "ai"}]}
    assert run_decides.checkpoint_goes_on(svc, run, cp, "Checkpoint after chapter 2")
    assert cp["paused_once"] and run["check_later"] and run["run_decided"][0]["how"] == "checkpoint"
    # about the main character: the stop stands
    cp2 = {"id": "cp2", "problems": [{"id": "x2", "chapter_id": "ch1", "number": 1, "status": "waiting",
                                      "problem": "Mara acts out of character.", "source": "ai"}]}
    assert not run_decides.checkpoint_goes_on(svc, run, cp2, "Checkpoint")
    # the ending in the last chapter: nothing builds on it — goes on; in an earlier chapter: stands
    cp3 = {"id": "cp3", "problems": [{"id": "x3", "chapter_id": "ch2", "number": 2, "status": "waiting",
                                      "problem": "The ending lands softly.", "source": "ai"}]}
    assert run_decides.checkpoint_goes_on(svc, run, cp3, "Final check")
    cp4 = {"id": "cp4", "problems": [{"id": "x4", "chapter_id": "ch1", "number": 1, "status": "waiting",
                                      "problem": "The ending is foreshadowed wrongly.", "source": "ai"}]}
    assert not run_decides.checkpoint_goes_on(svc, run, cp4, "Checkpoint")
    # "Show me first": always stands
    cp5 = {"id": "cp5", "problems": [dict(cp["problems"][0], id="x5")]}
    assert not run_decides.checkpoint_goes_on(svc, dict(run, settings={"review_decide": "show_me"}), cp5, "C")
