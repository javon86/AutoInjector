"""Q3 craft ("Scionwood", 2026-11-29): 🔢 running counts across chapters, ✂ a cut round for every chapter over its
share (and why a cut was not kept), 🔧 technical realism against the trade card and the world rules (the reviewers'
realism notes routed to it), 📜 overdue payoffs / planned details fixed once before the book is put together."""
from __future__ import annotations

import json  # noqa: F401
import types

import pytest
from test_failover_review import SlotFake
from test_world_planned import book, chapters

from akowe import craft_check, cut_pass, improve_pass, payoff_fix, realism, run_forecast, tallies
from akowe.errors import AkoweError

SUM = ("Of the sixteen cuttings she had carried up the hill, eight were lost to the frost, five burned in the shed, "
       "and two are left in the window.")
LOST = "The oats were swept away when the cart went into the river at the ford."
EATEN = "That night she cooked the oats into a thin porridge for the children."
CH2 = ("Down in the harbor the fishing boats knocked together like restless teeth. Mara asked every captain about the "
       "night the light went dark.\n\n" + SUM + "\n\n" + LOST + " Only old Nessa at the net sheds would talk.")
CH3 = ("At low tide the reef rose out of the water like the spine of something sleeping. Mara found the keeper's brass "
       "key wedged between two stones.\n\n" + EATEN + " When she turned the key in the lighthouse door that night, "
       "the great lamp blazed for the first time in a week.")


# ====================================================================== 🔢 tallies (pure)
def test_number_words_and_counts():
    assert [tallies.value(x) for x in ("sixteen", "twenty-three", "a dozen", "two hundred and five", "1,200",
                                       "half a dozen", "nope")] == [16, 23, 12, 205, 1200, 6, None]
    cs = tallies.counts_in("She carried sixteen cuttings. Three days later the mill.")
    assert [(c["key"], c["value"]) for c in cs] == [("cutting", 16), ("day", 3)]
    assert tallies.noun_key("Children") == "child" and tallies.noun_key("berries") == "berry"


def test_parts_that_do_not_add_up_are_flagged_and_ones_that_do_are_not():
    bad = tallies.arithmetic(SUM)
    assert len(bad) == 1 and bad[0]["total"] == 16 and bad[0]["detail"].endswith("= 15")
    assert tallies.arithmetic(SUM.replace("two are left", "three are left")) == []
    # without "left" the parts only must not add up to more than the total
    assert tallies.arithmetic("Of the ten jars, four broke and three were stolen.") == []
    assert len(tallies.arithmetic("Of the ten jars, seven broke and five were stolen.")) == 1


def test_lost_then_used_and_a_count_that_went_up():
    lost = tallies.lost_items(CH2)
    assert [x["key"] for x in lost] == ["oat"]  # a counted loss ("eight were lost") is not "all lost"
    used = tallies.used_after_lost([dict(lost[0], chapter=2)], CH3)
    assert used and used[0]["quote"] == EATEN and used[0]["lost_in"] == 2
    assert tallies.used_after_lost(lost, "She bought more oats at the mill. She cooked the oats.") == []
    e2 = tallies.chapter_entry(CH2, 2)
    assert e2["left"] == [{"key": "cutting", "thing": "cuttings", "value": 2}]
    up = tallies.count_went_up([e2], tallies.chapter_entry("Four cuttings sat in the window now.", 3))
    assert up and up[0]["before"] == 2 and up[0]["now"] == 4
    assert tallies.count_went_up([e2], tallies.chapter_entry("She bought four cuttings at the fair.", 3)) == []


def test_running_tallies_block_is_bounded():
    entries = [dict(tallies.chapter_entry(CH2, 2), chapter_id="ch2")]
    r = tallies.running(entries)
    assert any(ln.startswith("cutting: 16 (chapter 2)") and "2 left" in ln for ln in r["lines"])
    assert any(ln.startswith("oats: lost in chapter 2") for ln in r["lost"])
    many = [dict(tallies.chapter_entry(" ".join(f"{n} {w} and {n + 1} {w}." for w in ("apples", "barrels", "coins",
                                                                                       "ropes", "sacks", "lamps")),
                                       n), chapter_id=f"c{n}") for n in range(2, 14)]
    r = tallies.running(many)
    assert len(r["lines"]) <= tallies.MAX_LINES


# ====================================================================== ✂ the cut pass (pure)
def _cut(i, label, words):
    return {"id": f"cut-{i}", "label": label, "words": words, "target": False}


def test_the_second_try_keeps_only_the_safest_half():
    cuts = [_cut(1, "structural", 60), _cut(2, "padding", 20), _cut(3, "repetition", 15), _cut(4, "telling", 10),
            _cut(5, "over_explaining", 12)]
    out = cut_pass.safer(cuts)
    assert {c["label"] for c in out} <= set(cut_pass.SAFE_LABELS)
    assert sum(c["words"] for c in out) <= 117 // 2 and 0 < len(out) < len(cuts)
    assert cut_pass.safer([_cut(1, "structural", 30)]) == []


def test_why_a_cut_was_not_kept_in_plain_words():
    assert cut_pass.why_words("review REVISE") == "the AI reviewer did not pass the shorter text (it said REVISE)"
    assert cut_pass.why_words("checks") == "Akọwe's checks refused the shorter text"
    assert cut_pass.why_words("failed (TIMEOUT)") == "the shorter text could not be checked (TIMEOUT)"
    info = {"line": "✂ Cut pass: 1 of 3", "chapters": [
        {"number": 1, "kept": False, "outcome": "not_kept", "why": "review REVISE", "rounds": [{}]},
        {"number": 2, "kept": False, "outcome": "skipped", "skipped": "author", "rounds": [{}]},
        {"number": 3, "kept": True, "cut_words": 90, "share": 0.06, "labels": {"padding": 2},
         "rounds": [{"round": "chapter", "kept": False, "outcome": "not_kept", "why": "checks"},
                    {"round": "sweep", "kept": True, "outcome": "kept"}]}]}
    md = "\n".join(cut_pass.report_md(info))
    assert "Chapter 1: cuts not kept — the AI reviewer did not pass the shorter text (it said REVISE)" in md
    assert "Chapter 2: not cut: your own text is never cut" in md
    assert "its own round: cuts not kept — Akọwe's checks refused the shorter text" in md
    assert "_" not in md.replace("##", "")


# ====================================================================== 🔧 realism (pure + storage)
def test_realism_notes_and_the_trade_card(tmp_path):
    from test_failover_review import make_app
    from akowe import trade_card
    app = make_app(tmp_path, SlotFake(), slots=("AI-1",))
    st = app.store
    assert realism.is_realism("The grafting procedure is not how it is done") and not realism.is_realism("Lovely")
    st.set_setting("ai_reviews:p:main", {"r1:2": {"at": "2", "reasons": ["The grafting procedure is implausible: "
                                                                          "a cleft graft is not wrapped in wet cloth"],
                                                   "suggested_changes": ["Fix the pacing"]},
                                         "r9:1": {"at": "1", "reasons": ["Unrealistic tools"]}})
    st.set_setting("craft_reviews:p:main", {"r1:2": {"at": "3", "findings": [
        {"dimension": "trade_terms", "why": "wrong tool", "suggestion": "use a grafting knife"}]}})
    notes = realism.reviewer_notes(st, "p", "main", "r1")
    assert notes[0].startswith("wrong tool") and any("cleft graft" in n for n in notes)
    assert not any("Unrealistic tools" in n for n in notes) and not any("pacing" in n for n in notes)
    card = {"craft": "grafting", "how_it_works": "Join a scion to a rootstock.", "tools": ["grafting knife"],
            "steps": ["cut", "join", "bind"], "terms": [{"term": "scion", "meaning": "the cutting"}],
            "mistakes": [{"wrong": "binding a graft with wet cloth", "right": "bind it with grafting tape or raffia "
                          "and seal it with wax", "watch_words": ["wet cloth"]}], "sensory": []}
    trade_card.save(st, "p", "main", [card], by="test", crafts=["grafting"])
    text = "She made the cleft with her grafting knife. Then she bound the scion with wet cloth and waited."
    blk = realism.card_block(st, "p", "main", text)
    assert blk["trade_card"][0]["craft"] == "grafting" and blk["trade_flags"][0]["quote"].startswith("Then she bound")
    assert realism.card_block(st, "p", "main", "Nothing about the work here.") == {}


def test_reviewers_realism_notes_go_to_the_improve_pass(tmp_path):
    from test_failover_review import make_app
    from akowe import trade_card
    from akowe.book_path import BookPath  # noqa: F401
    app = make_app(tmp_path, SlotFake(), slots=("AI-1",))
    trade_card.save(app.store, "p", "main", [{"craft": "grafting", "how_it_works": "", "tools": [], "steps": [],
                                              "terms": [], "sensory": [], "mistakes": [
                                                  {"wrong": "binding a graft with wet cloth", "right": "bind it with "
                                                   "raffia and seal it with wax", "watch_words": ["wet cloth"]}]}],
                    by="t", crafts=["grafting"])
    chs = [{"chapter_id": "ch1", "number": 1, "record_id": "r1", "version": 3,
            "text": "She bound the scion with wet cloth and waited. The frost came."}]
    rep = {"reviews": [{"weaknesses": [{"point": "The grafting procedure is implausible", "quote": "She bound the "
                                        "scion with wet cloth and waited."}, {"point": "Slow middle", "quote": "x"}]}]}
    events = []
    svc = types.SimpleNamespace(
        app=types.SimpleNamespace(reports=types.SimpleNamespace(latest=lambda p, b: rep), engine=None),
        store=app.store, _ai_made=lambda run, rec: True,
        event=lambda run, kind, msg, **kw: events.append(kw.get("code")))
    import akowe.book_report as br
    import akowe.book_path as bpm
    orig_chapters, orig_bp = br.book_chapters, bpm.BookPath
    br.book_chapters = lambda bp: chs
    bpm.BookPath = lambda *a, **k: types.SimpleNamespace(rec=lambda rid, v=None: {"record_id": rid, "version": v})
    try:
        run = {"project_id": "p", "branch_id": "main", "principal": "author", "settings": {"realism_check": True}}
        assert realism.route_report(svc, run) == 1
        assert realism.route_report(svc, run) == 0  # once per run
    finally:
        br.book_chapters, bpm.BookPath = orig_chapters, orig_bp
    q = improve_pass.queued(app.store, "p", "main")["ch1"]
    assert q["record_id"] == "r1" and q["findings"][0]["dimension"] == "technical_realism"
    assert "raffia" in q["findings"][0]["suggestion"] and q["findings"][0]["passage"].startswith("She bound")
    assert events == ["REALISM_NOTES_QUEUED"]


# ====================================================================== settings, excerpts, forecast
def test_run_options_excerpts_and_findings():
    assert craft_check.clean_run_option({}) == {"tally_check": True, "realism_check": True, "payoff_fix": True}
    with pytest.raises(AkoweError):
        craft_check.clean_run_option({"tally_check": "yes"})
    pars = [f"Paragraph {i} has {i + 2} lamps in it." for i in range(400)]
    ex = craft_check.excerpts("\n\n".join(["# Chapter 1", "No numbers here at all."] + pars), quotes=[pars[399]])
    assert ex[-1] == pars[399] and sum(len(p) for p in ex) <= craft_check.EXCERPT_CHARS
    assert "No numbers here at all." not in ex and not any(p.startswith("#") for p in ex)
    fs = craft_check.findings_for([{"kind": "count", "quote": SUM, "problem": "16 is not 8 + 5 + 2",
                                    "fix": "say three are left"}])
    assert fs[0]["dimension"] == "running_counts" and fs[0]["passage"] == SUM and "three are left" in \
        fs[0]["suggestion"]


def test_the_forecast_counts_the_craft_checks_and_their_off_switches():
    on = run_forecast.option_calls({}, 10, 2)["craft_checks"]
    assert on["calls"] > 0 and "craft_checks" in run_forecast.INSIDE_MEASURED
    off = run_forecast.option_calls({"tally_check": False, "realism_check": False, "payoff_fix": False,
                                     "cut_pass": False}, 10, 2)["craft_checks"]
    assert off["calls"] == 0
    assert run_forecast.options_of(None, {"tally_check": False})["tally_check"] is False


# ====================================================================== ⚡ in a run
def _confirm_sum(ctx):
    for ex in ctx["excerpts"]:
        if SUM in ex:
            return {"craft_problems": [{"kind": "count", "quote": SUM, "problem": "16 cuttings are not 8 + 5 + 2",
                                        "fix": "three are left", "candidate": "k1"}]}
    return {"craft_problems": []}


def _briefs(fake):
    return [((c.get("writing_brief") or (c.get("request_payload") or {}).get("writing_brief")) or {})
            for _s, c in fake.prompts.get("C02") or []]


def test_a_count_that_does_not_add_up_is_confirmed_fixed_and_told_to_later_chapters(tmp_path):
    fake = SlotFake()
    fake.chapter_texts = {"ch2": CH2, "ch3": CH3}
    fake.craft_check_script = [_confirm_sum] * 6
    fake.craft_fixes = {"two are left": "three are left"}
    app, fake, run = book(tmp_path, fake)
    pid = run["project_id"]
    codes = [e.get("code") for e in run["events"]]
    assert "CRAFT_FIX" in codes
    _bp, _o, chs = chapters(app, pid)
    texts = {cid: str((rec.get("data") or {}).get("text") or "") for cid, rec in chs}
    assert "three are left" in texts["ch2"] and "two are left" not in texts["ch2"]
    # the check got the candidate (Akọwe's own arithmetic) and, for chapter 3, the oats that were lost
    ctxs = [c for _s, c in fake.prompts.get("craft_check") or []]
    assert any(any("= 15" in k["note"] for k in c["candidates"]) for c in ctxs)
    ch3 = [c for c in ctxs if c["chapter"].startswith("3 ")]
    assert ch3 and any("oat" in k["note"] and "lost in chapter 2" in k["note"] for k in ch3[0]["candidates"])
    assert any(ln.startswith("cutting:") for ln in ch3[0]["tallies_so_far"])
    # chapter 3's writer got the running tallies (with the fixed count and the lost oats)
    tb = [b["running_tallies"] for b in _briefs(fake) if b.get("running_tallies")]
    assert tb and any("3 left" in ln for t in tb for ln in t.get("lines") or [])
    assert any(tallies.RULE in (b.get("rules") or []) for b in _briefs(fake) if b.get("running_tallies"))
    info = craft_check.report_info(app.store, pid, "main")
    assert info and info["counts"]["fixed"] == 1 and info["items"][0]["chapter"] == 2
    from akowe.book_report import render_markdown
    latest = app.reports.latest(pid, "main")
    assert latest and "## Counts and technical details" in render_markdown(latest)
    for e in run["events"]:  # journal lines carry no book text
        if str(e.get("code") or "").startswith("CRAFT"):
            assert "cuttings" not in e["message"] and "oats" not in e["message"]


def test_an_ai_that_cannot_check_lists_the_candidates_and_changes_nothing(tmp_path):
    fake = SlotFake()
    fake.chapter_texts = {"ch2": CH2}
    fake.fail_kind("craft_check", *[AkoweError("TIMEOUT", "/", "too slow")] * 6)
    app, fake, run = book(tmp_path, fake)
    codes = [e.get("code") for e in run["events"]]
    assert "CRAFT_CHECK_FAILED" in codes and "CRAFT_FIX" not in codes
    _bp, _o, chs = chapters(app, run["project_id"])
    assert SUM in str((chs[1][1].get("data") or {}).get("text") or "")
    info = craft_check.report_info(app.store, run["project_id"], "main")
    assert any(i["status"] == "possible" and i["chapter"] == 2 for i in info["items"])


def test_switched_off_nothing_is_checked_or_told(tmp_path):
    fake = SlotFake()
    fake.chapter_texts = {"ch2": CH2, "ch3": CH3}
    fake.craft_check_script = [_confirm_sum] * 6
    app, fake, run = book(tmp_path, fake, body={"tally_check": False, "realism_check": False})
    assert not fake.prompts.get("craft_check")
    assert not any(b.get("running_tallies") for b in _briefs(fake))
    assert craft_check.report_info(app.store, run["project_id"], "main") is None


# ====================================================================== 📜 payoffs still owed
PAYOFF = "the silver whistle summons the drowned sailors"


def _ledger(ctx):
    n = len(ctx["chapters"])
    return {"promises": [{"promise": "Mara keeps a brass key from the reef", "plant": 1, "payoff": PAYOFF,
                          "payoff_from": n, "payoff_by": n}]}


def test_an_overdue_payoff_is_worked_into_its_chapter_and_checked_again(tmp_path):
    fake = SlotFake()
    fake.ledger_script = [_ledger]
    fake.planned_fix = False   # the chapter's own planned rounds do not deliver it …
    app, fake, run = book(tmp_path, fake)
    pf = run.get("payoff_fix") or {}
    # … so before the book is put together it is owed, and one targeted fix is tried in the last chapter
    rows = (pf.get("info") or {}).get("rows") or {}
    assert rows, run.get("payoff_fix")
    last = max(rows.values(), key=lambda r: r["number"])
    assert last["overdue"] >= 1 and last["status"] in ("unresolved", "fixed")
    codes = [e.get("code") for e in run["events"]]
    assert "PAYOFF_STILL_OPEN" in codes  # the fake writer's planned fix changes nothing: still listed for the author


def test_an_overdue_payoff_fix_that_works_resolves_the_ledger(tmp_path):
    from akowe import promise_ledger
    fake = SlotFake()
    fake.ledger_script = [_ledger]
    fake.planned_fix = False
    calls = {"n": 0}
    orig = payoff_fix.run_pass

    def run_pass(svc, run, st):  # the writer starts working planned details in only at the end of the book
        fake.planned_fix = True
        calls["n"] += 1
        return orig(svc, run, st)
    payoff_fix.run_pass = run_pass
    try:
        app, fake, run = book(tmp_path, fake)
    finally:
        payoff_fix.run_pass = orig
    pid = run["project_id"]
    assert calls["n"] >= 1
    rows = ((run.get("payoff_fix") or {}).get("info") or {}).get("rows") or {}
    assert any(r["status"] == "fixed" and r.get("rechecked") for r in rows.values()), rows
    _bp, outline, chs = chapters(app, pid)
    st = promise_ledger.status(app.store, pid, "main", outline, len(chs))
    assert st and st[0]["status"] == "resolved", st
    codes = [e.get("code") for e in run["events"]]
    assert "PAYOFF_FIX" in codes


def test_payoff_fix_switched_off(tmp_path):
    fake = SlotFake()
    fake.ledger_script = [_ledger]
    app, fake, run = book(tmp_path, fake, body={"payoff_fix": False})
    assert not run.get("payoff_fix")
    assert "PAYOFF_FIX" not in [e.get("code") for e in run["events"]]


# ====================================================================== ✂ every chapter over its share
def _long(n, words=1700):
    from tools.stress.section_r import gen_chapter
    return gen_chapter(n, words)


def _cuts(ctx):
    import re
    text = str(ctx.get("chapter_text") or "")
    pars = [p for p in text.split("\n\n") if p.strip()]
    want = int((ctx.get("cut_rules") or {}).get("cut_about_words") or len(text.split()) // 10)
    out, n = [], 0
    for p in pars[1:-1]:
        s = re.split(r"(?<=[.!?])\s+", p.strip())
        if len(s) > 2 and n < want:
            out.append({"quote": s[1], "label": "padding"})
            n += len(s[1].split())
    return {"cuts": out, "fat_percent": 12}


def test_a_long_chapter_the_chapter_round_did_not_cut_gets_a_cut_round_before_assembly(tmp_path):
    fake = SlotFake()
    fake.chapter_texts = {f"ch{n}": _long(n) for n in (1, 2, 3)}
    fake.cut_script = [{"cuts": [], "fat_percent": 0}] * 3 + [_cuts] * 6  # the chapter rounds find nothing usable
    app, fake, run = book(tmp_path, fake)
    pid = run["project_id"]
    sw = (run.get("cut_sweep") or {}).get("info") or {}
    assert sw and len(sw["rows"]) == 3, run.get("cut_sweep")
    assert all(r["status"] == "done" for r in sw["rows"].values())
    assert sum(1 for r in sw["rows"].values() if r.get("kept")) == 3
    assert "CUT_SWEEP" in [e.get("code") for e in run["events"]]
    _bp, _o, chs = chapters(app, pid)
    for cid, rec in chs:  # every chapter is approved, and shorter than it was
        assert rec["lifecycle"] in ("APPROVED", "LOCKED") or rec.get("approved_version") == rec["version"]
        assert len(str((rec.get("data") or {}).get("text") or "").split()) < 1700
    info = cut_pass.report_info(app.store, pid, "main")
    assert info and all(r["kept"] for r in info["chapters"]) and len(info["chapters"][0]["rounds"]) == 2


def test_a_cut_the_reviewer_does_not_pass_is_tried_again_smaller_and_why_is_said(tmp_path):
    fake = SlotFake()
    fake.chapter_texts = {f"ch{n}": _long(n) for n in (1, 2, 3)}
    fake.cut_script = [_cuts] * 9
    seen = {"revised": 0}

    def verdict(ctx):  # the reviewer objects once: to the first cut version of chapter 1 (the full set of cuts)
        if ctx.get("revision") and not seen["revised"]:
            seen["revised"] = 1
            return "REVISE"
        return "APPROVE"
    fake.verdicts = [verdict] * 400
    app, fake, run = book(tmp_path, fake)
    pid = run["project_id"]
    e = cut_pass.stored(app.store, pid, "main")
    assert seen["revised"] == 1
    ch1 = e["ch1"].get("earlier") or e["ch1"]   # chapter 1's own round (the length check may have cut it again)
    assert ch1["outcome"] == "kept_smaller", e["ch1"]
    kept_smaller = [ev for ev in run["events"] if ev.get("code") == "CUT_PASS_KEPT" and ev.get("tries") == 2]
    assert kept_smaller and "the smaller, safer set" in kept_smaller[0]["message"]
