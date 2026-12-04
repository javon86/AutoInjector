"""Round-2 fixes, batch 4 (the finished book) and batch 5 (honest numbers): regression tests.

4.1 no "Unknown author" (and no placeholder) in the files when there is no pen name, plus a ⚠️ note;
4.2 the cut pass matches quotes after normalising quotes / dashes / spaces and cuts the REAL text;
4.3 a whole long sentence repeated across chapters is ONE major finding, and the copy is cut in AI text;
4.4 the editor reads the final version (re-read after the later changes) or the line says "read version N of M";
4.5 a planned-details fix round that did not work gets one more round (another AI when one works);
4.6 names made of a role and a number are found and get real names;
5.1 the clean-run score counts timeouts, failed calls, failovers, skipped checks and the time lost.
"""
from __future__ import annotations

from collections import Counter

from akowe import ai_activity, chapter_tidy, clean_run, cut_pass, human_voice, loose_match, number_names
from akowe.editor import apply_replacements
from akowe.exporters import book as bookmod

REPEAT = ("Somewhere beyond the breakwater a bell kept time with the waves, slow and patient, as if it had been "
          "counting the drowned for a hundred years and meant to go on counting them.")


# ------------------------------------------------------------------ 4.2 loose matching
def test_loose_find_maps_typography_back_to_the_real_text():
    text = "She said, “It’s late.” The bell — slow — rang.\n\nNext  para…"
    assert loose_match.find(text, "It's late.") == ("It’s late.", 1)
    assert loose_match.find(text, '"It\'s late."') == ("“It’s late.”", 1)
    assert loose_match.find(text, "The bell - slow - rang.") == ("The bell — slow — rang.", 1)
    assert loose_match.find(text, "bell--slow--rang") == ("bell — slow — rang", 1)
    assert loose_match.find(text, "Next para...") == ("Next  para…", 1)
    assert loose_match.find(text, "nothing like it") == ("", 0)
    assert loose_match.find("It’s here. It's here.", "It's here.")[1] == 1  # the exact one wins
    assert loose_match.find("It’s here. It’s here.", "It's here.") == ("", 2)  # ambiguous: never guessed
    assert loose_match.find("Mara ran.", "MARA RAN.", ignore_case=True) == ("Mara ran.", 1)
    assert loose_match.find("Mara ran.", "MARA RAN.") == ("", 0)


def _chapter():
    pars = ["# Chapter 1", "The lamp was lit early that night.",
            "Mara’s boots were wet. She didn’t mind the cold at all, not tonight. The keeper’s dog barked twice.",
            "Nothing else happened before morning.", "The last paragraph stays."]
    return "\n\n".join(pars)


def test_cut_pass_keeps_a_cut_quoted_with_straight_apostrophes():
    text = _chapter()
    raw = {"cuts": [{"quote": "She didn't mind the cold at all, not tonight.", "label": "padding",
                     "shorter": "She didn't mind the cold."},
                    {"quote": "This sentence is not in the chapter at all.", "label": "padding"}]}
    cuts, refused = cut_pass.validate(text, raw)
    assert refused["NOT_FOUND"] == 1
    assert len(cuts) == 1 and cuts[0]["retyped"]
    c = cuts[0]
    assert c["quote"] == "She didn’t mind the cold at all, not tonight."  # the chapter's own characters
    assert c["original"] in text and "didn’t" in c["replacement"]       # the trim in the chapter's typography
    out = cut_pass.apply_cuts(text, cuts)
    assert "not tonight" not in out and "She didn’t mind the cold." in out


def test_cut_pass_protect_last_off_allows_a_sentence_in_the_last_paragraph_but_never_all_of_it():
    text = "# H\n\nFirst paragraph here today.\n\nA tail sentence of the end. " + REPEAT
    raw = {"cuts": [{"quote": REPEAT, "label": "repetition"}]}
    assert cut_pass.validate(text, raw)[1]["PROTECTED_END"] == 1
    cuts, _r = cut_pass.validate(text, raw, protect_last=False)
    assert len(cuts) == 1
    whole = "# H\n\nFirst paragraph here today.\n\n" + REPEAT
    assert cut_pass.validate(whole, raw, protect_last=False)[1]["PROTECTED_END"] == 1


def test_rewrite_original_with_straight_quotes_is_applied_to_the_real_text():
    text = "Mara’s lamp — the old one — was lit. The end."
    f = [{"id": "f1", "passage": "Mara’s lamp — the old one — was lit."}]
    res = apply_replacements(text, [{"finding_id": "f1", "original": "Mara's lamp - the old one - was lit.",
                                     "replacement": "Mara lit the old lamp."}], f, [])
    assert res["applied"] and res["text"] == "Mara lit the old lamp. The end."


# ------------------------------------------------------------------ 4.1 no pen name
def test_no_pen_name_prints_no_author_anywhere_in_the_built_book():
    meta = {"title": "The Keeper", "author": bookmod.NO_AUTHOR, "identifier": "urn:x", "rights": "Copyright 2026."}
    front = [{"item_id": "title_page", "title": "The Keeper", "text": bookmod.NO_AUTHOR}]
    back = [{"item_id": "colophon", "title": "Colophon", "text": f"The Keeper\n{bookmod.NO_AUTHOR}\nurn:x"}]
    b = bookmod.build_book(meta, [{"id": "c1", "text": "Once."}], front=front, back=back)
    assert b["meta"]["author"] == ""
    blob = repr(b["sections"])
    assert bookmod.NO_AUTHOR not in blob and "Unknown author" not in blob
    assert bookmod.shown_meta({"author": "Ada"})["author"] == "Ada"


def test_title_author_without_a_pen_name_is_no_placeholder(tmp_path):
    from akowe.book_path import BookPath
    bp = BookPath.__new__(BookPath)
    bp.profile = {"title": "A Book"}
    assert BookPath.title_author(bp) == ("A Book", bookmod.NO_AUTHOR)
    bp.profile = {"title": "A Book", "author": "Ada Quill"}
    assert BookPath.title_author(bp) == ("A Book", "Ada Quill")


# ------------------------------------------------------------------ 4.3 a whole sentence repeated
def test_a_repeated_long_sentence_is_one_major_finding_not_five_phrases():
    chs = [("ch1", "Mara walked to the quay. " + REPEAT + " She stopped.\n\nThe end came."),
           ("ch2", "Nothing here at all today. Just rain."),
           ("ch3", "Tom sat down. " + REPEAT.replace("’", "'") + "\n\nLast.")]
    fs = human_voice.repeats(chs)["findings"]
    sent = [f for f in fs if f["kind"] == "sentence"]
    assert len(sent) == 1 and sent[0]["severity"] == "major" and sent[0]["chapters"] == [1, 3]
    assert sent[0]["examples"][0]["quote"].startswith("Somewhere beyond")  # the chapter's own words
    assert not [f for f in fs if f["kind"] == "phrase" and "bell kept time" in f["what"]]
    assert any("Never repeat a sentence" in x for x in human_voice.offenders(chs))


def test_the_tidy_pass_finds_the_copied_sentence_of_an_earlier_chapter():
    earlier = [{"number": 1, "text": "Mara walked. " + REPEAT}]
    assert chapter_tidy.repeated_sentences("Tom sat. " + REPEAT + " He left.", earlier) == [REPEAT]
    assert chapter_tidy.repeated_sentences("Tom sat. A short line.", earlier) == []


# ------------------------------------------------------------------ 4.6 names made of a role and a number
def test_numbered_names():
    for n in ("Crewman Two", "Guard 3", "Agent 47", "Number Six", "the Fifth", "Sailor No. 4", "Unit IX",
              "Crewman Twenty-two"):
        assert number_names.numbered(n), n
    for n in ("Henry V", "Louis XIV", "Mara Vell", "Juno Hale", "Ilse Marrow"):
        assert not number_names.numbered(n), n
    got = number_names.in_text("Crewman Two's log lay open. Henry V slept. I was the fifth of us to go; "
                               "Number Six ran.")
    assert got["names"] == ["Crewman Two", "Number Six"] and got["stand_ins"] == ["the fifth of us"]
    pairs = number_names.pairs_of({"real_names": [{"old": "crewman two", "new": "Juno Hale"},
                                                  {"old": "Number Six", "new": "Guard Four"}]},
                                  ["Crewman Two", "Number Six"], set())
    assert pairs == {"Crewman Two": "Juno Hale"}  # a "real name" that is numbered again is refused
    assert number_names.swap("Crewman Two's log. Crewman Twofold.", pairs) == "Juno Hale's log. Crewman Twofold."


# ------------------------------------------------------------------ 5.1 the clean-run score
def _run(**tally):
    return {"id": "run-x", "tally": {f"code:{k}" if k.isupper() else k: v for k, v in tally.items()}}


def test_clean_run_counts_timeouts_skipped_checks_failovers_and_lost_time():
    calm = clean_run.score(_run())
    assert calm["score"] == 10.0 and calm["clean"]
    run = _run(EDITOR_FAILED=3, AI_MOVED=2)
    run["costs"] = {"timeouts": 6, "failed": 1, "lost_s": 7200.0, "wait_s": 0}
    sc = clean_run.score(run)
    assert not sc["clean"]
    c = sc["counts"]
    assert (c["timeouts"], c["skipped"], c["failovers"], c["failed_calls"]) == (6, 3, 2, 1)
    assert sc["score"] <= 10 - 3.0 - 1.5 - 0.5 - 0.1 - 2.0 + 0.01
    assert "timed out" in sc["line"] and "3 checks skipped" in sc["line"] and "2.0 h lost" in sc["line"]


def test_the_tracker_counts_a_timed_out_call_of_a_run():
    from akowe.errors import AkoweError
    tr = clean_run._Tracker()  # noqa: SLF001
    clock = [100.0]
    tr.clock = lambda: clock[0]
    with ai_activity.doing("Reviewing chapter 1", run_id="run-t"):
        tr("start", "AI-2", None)
        clock[0] += 240
        tr("end", None, AkoweError("TIMEOUT", "", "no answer"))
        tr("wait", None, {"message": "waiting", "retry_in_s": 30})
        clock[0] += 30
        tr("start", "AI-3", None)
        tr("end", None, None)
    got = tr.take("run-t")
    assert got["timeouts"] == 1 and got["lost_s"] == 240 and got["wait_s"] == 30
    assert tr.take("run-t") == {}


def test_collect_adds_to_the_run():
    run = {"id": "run-c", "costs": {"timeouts": 1, "failed": 0, "lost_s": 10.0, "wait_s": 0.0}}
    with clean_run.TRACKER._lock:  # noqa: SLF001
        clean_run.TRACKER._runs["run-c"] = {"timeouts": 2, "failed": 1, "lost_s": 5.0, "wait_s": 1.0}  # noqa: SLF001
    cur = clean_run.collect(run)
    assert cur == {"timeouts": 3, "failed": 1, "lost_s": 15.0, "wait_s": 1.0}


def test_refused_counter_unchanged_by_retyped_cuts():
    text = _chapter()
    _c, refused = cut_pass.validate(text, {"cuts": [{"quote": "Mara's boots were wet.", "label": "padding"}]})
    assert refused == Counter()


def test_editor_line_says_which_version_the_editor_read():
    from akowe.autobook import AutoBookService
    line = AutoBookService._editor_line({"verdict": "REVISE", "read_version": {"read": 2, "final": 4}})
    assert "read version 2 of 4" in line
    assert "read version" not in AutoBookService._editor_line({"verdict": "PASS"})
