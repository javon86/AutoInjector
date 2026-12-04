"""📏 Q3 "prove quality": the blind benchmark (quality_proof.py) — excerpts, blinding, the controls, the statistics,
the plain-words report, the readers' kit, the API job with the Practice AI judges, and the command line's self-test.
Texts here are generated (quality_proof.sample_story) or the Practice AI's; no real book is used."""
from __future__ import annotations

import json
import logging
import random
import re
import time

import pytest

from akowe import quality_proof as qp
from akowe.errors import AkoweError

from test_failover_review import SlotFake, make_app, run_book


def _book(n=3, words=900, seed=1):
    return [qp.sample_story(seed * 10 + i, words) for i in range(n)]


def _sources(n=3, words=1500):
    return [{"label": f"Story {i + 1}", "file": f"s{i + 1}.txt", "chapters": [qp.sample_story(200 + i, words)],
             "words": words} for i in range(n)]


def _judges(n):
    return [{"slot_id": f"J{i + 1}", "name": f"Judge {i + 1}"} for i in range(n)]


def _bench(kind_by_judge, *, max_calls=48, words=200, seed=5, book=None):
    prep = qp.prepare(book or _book(), _sources(), excerpt_words=words, max_calls=max_calls,
                      n_judges=len(kind_by_judge), rng=random.Random(seed))
    js = _judges(prep["plan"]["judges"])
    fns = {j["slot_id"]: (k if callable(k) else qp.scripted_judge(k)) for j, k in zip(js, kind_by_judge)}
    answers = qp.run_judges(prep["items"], js, lambda sid, ctx: (fns[sid](ctx), sid), rng=random.Random(seed),
                            parallel=False)
    return prep, js, answers, qp.analyse(prep, js, answers)


# ====================================================================== text: blind, matched excerpts
def test_typography_is_made_identical():
    t = qp.typography("“Wait…” she said -- it’s *late* – and  he left... <i>Now</i>")
    assert t == '"Wait…" she said—it\'s late—and he left… Now'


def test_titles_headings_bylines_and_breaks_are_stripped():
    text = ("# The Long Way Home\n\nby A. Writer\n\nChapter One\n\nThe rain came down on the yard all night, and "
            "nobody went out.\n\n* * *\n\nIn the morning the yard was a lake.")
    pars = qp.paragraphs(text)
    assert pars == ["The rain came down on the yard all night, and nobody went out.",
                    "In the morning the yard was a lake."]


def test_names_that_would_give_a_text_away_are_neutral_on_both_sides():
    text = ("Elara Voss walked into Brightwater at dawn. The guards let Elara pass, and Kael watched her from the "
            "wall. Later Kael said nothing. She left Brightwater by noon, and Elara did not look back.")
    names = qp.find_names(text)
    assert {"Elara", "Kael", "Brightwater"} <= set(names) and names["Brightwater"] == "place"
    out = qp.blind_names(text, qp.name_map(text, names))
    assert not re.search(r"Elara|Kael|Brightwater|Voss", out)
    assert out.split()[0] in qp.NAME_POOL  # the main character gets the first neutral name
    assert "The guards" in out  # ordinary capitalised words stay


@pytest.mark.parametrize("pos", qp.POSITIONS)
def test_excerpts_are_whole_sentences_of_matched_length(pos):
    pars = qp.paragraphs(qp.sample_story(9, 2000))
    e = qp.excerpt(pars, pos, 300)
    assert e and 300 * (1 - qp.SLACK) <= e["words"] <= 300 * (1 + qp.SLACK)
    assert e["text"].rstrip()[-1] in '.!?"'
    whole = "\n\n".join(pars)
    if pos == "opening":
        assert whole.startswith(e["text"].split("\n\n")[0][:60])
    if pos == "ending":
        assert whole.endswith(e["text"][-60:])
    assert qp.excerpt(pars[:1], pos, 600) is None or len(pars[0].split()) >= 500  # too short: no excerpt


def test_the_degraded_copy_is_scrambled_and_flattened():
    pars = qp.paragraphs(qp.sample_story(4, 600))
    e = qp.excerpt(pars, "opening", 200)["text"]
    d = qp.degrade(e, random.Random(1))
    assert d != e and "\n\n" not in d and "," not in d
    assert qp.sentences(d)[:3] != qp.sentences(e.replace(",", ""))[:3]


def test_prepare_pairs_match_positions_and_hide_the_kind():
    prep = qp.prepare(_book(), _sources(), excerpt_words=200, max_calls=60, n_judges=3, rng=random.Random(2))
    pl = prep["plan"]
    assert pl["calls"] <= 60 and pl["calls"] == 2 * pl["judges"] * (pl["pairs"] + pl["degraded"] + pl["same"])
    real = [it for it in prep["items"] if it["kind"] == "real"]
    assert len(real) == pl["pairs"] and {it["position"] for it in real} == set(qp.POSITIONS)
    assert len({it["id"] for it in prep["items"]}) == len(prep["items"])
    ctx = qp.judge_context(real[0], ["book", "other"])
    assert set(ctx) == {"akowe_task", "passages", "rubric"}  # nothing says which side is which, or what kind
    assert [p["id"] for p in ctx["passages"]] == ["1", "2"] and ctx["passages"][0]["text"] == real[0]["sides"]["book"]


def test_plan_stays_within_the_message_limit():
    for calls in (12, 20, 48, 60, 120, 240):
        for j in (1, 2, 3):
            pl = qp.plan(30, j, calls)
            assert pl and pl["calls"] <= calls and pl["pairs"] >= qp.MIN_PAIRS
    assert qp.plan(30, 3, 6) is None
    assert qp.plan(30, 3, 12)["judges"] == 1  # too few messages for 3 judges: fewer judges, never more messages


# ====================================================================== statistics
def test_wilson_interval():
    lo, hi = qp.wilson(5, 10)
    assert round(lo, 3) == 0.237 and round(hi, 3) == 0.763
    assert qp.wilson(0, 0) == (None, None)
    lo, hi = qp.wilson(10, 10)
    assert hi == 1.0 and 0.69 < lo < 0.73


def test_fleiss_kappa():
    assert qp.fleiss_kappa([["book", "book"], ["other", "other"], ["tie", "tie"]]) == 1.0
    k = qp.fleiss_kappa([["book", "other"], ["other", "book"], ["book", "other"]])
    assert k is not None and k < 0


def test_a_fair_judge_passes_the_controls_and_the_result_is_trustworthy():
    prep, js, answers, st = _bench(["fair", "fair"])
    assert len(answers) == prep["plan"]["calls"]
    assert st["trustworthy"] and st["controls"]["ok"] and all(j["trusted"] for j in st["judges"])
    assert st["controls"]["degraded"]["original_won"] == st["controls"]["degraded"]["n"] > 0
    assert st["controls"]["same"]["decided"] == 0
    assert st["win"]["n"] == 2 * prep["plan"]["pairs"] and st["win"]["low"] <= st["win"]["rate"] <= st["win"]["high"]
    assert st["agreement"]["percent"] == 1.0  # two judges with the same rule always agree


def test_a_position_biased_judge_fails_and_cannot_win_a_comparison():
    prep, js, answers, st = _bench(["first", "first"])
    assert not st["trustworthy"] and "CONTROL_DEGRADED_FAILED" in st["reasons"]
    assert st["position"]["rate"] == 1.0 and st["position"]["biased"]
    outs = qp.outcomes(answers)
    assert set(outs.values()) == {"split"}  # both orders: the order alone never wins
    lines = qp.report_lines({"stats": st, "judges_planned": 2, "trustworthy": False})
    assert lines[0].startswith("⚠️ Not trustworthy:") and "scrambled copy" in lines[0]


def test_a_judge_that_prefers_the_scrambled_copy_is_left_out():
    prep, js, answers, st = _bench(["fair", "degraded"])
    good, bad = st["judges"]
    assert good["trusted"] and not bad["trusted"] and st["trusted"] == ["J1"]
    assert st["win"]["n"] == prep["plan"]["pairs"]  # only the trusted judge counts
    res = {"stats": st, "judges_planned": 2, "trustworthy": st["trustworthy"], "excerpts": {"pairs": 1}}
    assert any(x.startswith("⚠️ Left out: Judge 2") for x in qp.report_lines(res))


def test_identical_passages_must_tie():
    def picky(ctx):  # on identical texts always "1": the same position both times
        a = qp.practice_answer(ctx)
        ps = ctx["passages"]
        if ps[0]["text"] == ps[1]["text"]:
            a["better"] = "1"
        return a
    calls = {"n": 0}

    def flip(ctx):  # on identical texts: "1" then "2" -> the same side both times -> a decided "preference"
        a = qp.practice_answer(ctx)
        if ctx["passages"][0]["text"] == ctx["passages"][1]["text"]:
            calls["n"] += 1
            a["better"] = "1" if calls["n"] % 2 else "2"
        return a
    _p, _j, answers, st = _bench([flip])
    assert not st["controls"]["same"]["ok"] and "CONTROL_SAME_FAILED" in st["reasons"] and not st["trustworthy"]
    _p, _j, _a, st2 = _bench([picky])
    assert st2["controls"]["same"]["ok"]  # the same position both times is a split, not a preference


def test_win_rate_detection_rubric_and_plain_words():
    book_mark = "BOOKMARK"

    def likes_book(ctx):
        a = qp.practice_answer(ctx)
        t1, t2 = ctx["passages"][0]["text"], ctx["passages"][1]["text"]
        if t1 == t2 or a["better"] == "same":
            return a
        if (book_mark.lower() in t1) != (book_mark.lower() in t2) and "," in t1 and "," in t2:
            n = "1" if book_mark.lower() in t1 else "2"
            a.update(better=n, ai_written=n)
            a["scores"][f"passage_{n}"] = {d: 8 for d in qp.DIMS}
            a["scores"][f"passage_{3 - int(n)}"] = {d: 6 for d in qp.DIMS}
        return a
    book = [qp.sample_story(i, 900).replace("The ferryman", "The ferryman bookmark") for i in range(3)]
    book = [b.replace("The driver", "The driver bookmark") for b in book]
    prep, js, answers, st = _bench([likes_book, likes_book], book=book)
    assert st["trustworthy"]
    assert st["win"]["rate"] > 0.5 and st["detection"]["book"] is not None
    rub = {r["key"]: r for r in st["rubric"]}
    assert rub["voice"]["book"] is not None and rub["voice"]["other"] is not None
    res = {"stats": st, "judges_planned": 2, "trustworthy": True, "calls_used": len(answers),
           "excerpts": {"pairs": prep["plan"]["pairs"], "words": 200, "stories": 3}}
    lines = qp.report_lines(res)
    assert re.match(r"Your book (beat|lost to|tied with) the human stories", lines[0])
    assert re.search(r"\(95 % range \d+ %–\d+ % that your book wins", lines[0])
    assert any(x.startswith("The judges guessed your book's passage was AI-written") for x in lines)
    assert any(x.startswith("✔ Controls passed") for x in lines)
    md = qp.render_markdown(dict(res, at="2026-11-30T00:00:00Z", lines=lines))
    assert "## Judges" in md and "## Rubric" in md and "bookmark" not in md.lower()


def test_a_judge_failure_only_leaves_that_answer_out():
    n = {"i": 0}

    def flaky(ctx):
        n["i"] += 1
        if n["i"] % 5 == 0:
            raise AkoweError("UPSTREAM_UNAVAILABLE", "", "slow")
        return qp.practice_answer(ctx)
    prep, js, answers, st = _bench([flaky])
    assert len(answers) == prep["plan"]["calls"]
    assert st["judges"][0]["failed"].get("UPSTREAM_UNAVAILABLE")
    assert st["win"]["n"] < prep["plan"]["pairs"]  # a pair answered once (one order only) is not counted


def test_moved_answers_are_not_counted():
    prep = qp.prepare(_book(), _sources(), excerpt_words=200, max_calls=24, n_judges=1, rng=random.Random(1))
    js = _judges(1)
    ans = qp.run_judges(prep["items"], js, lambda sid, ctx: (qp.practice_answer(ctx), "OTHER"), parallel=False)
    assert all(a["code"] == "MOVED" and a["vote"] is None for a in ans)
    st = qp.analyse(prep, js, ans)
    assert not st["trustworthy"]


def test_selftest_command():
    res = qp.selftest()
    assert res["ok"] and res["fair"]["trustworthy"] and not res["first"]["trustworthy"]
    assert qp.main(["selftest"]) == 0


# ====================================================================== the readers' kit
def test_reader_kit_is_blind_randomised_and_keeps_the_key_apart():
    prep = qp.prepare(_book(), _sources(), excerpt_words=200, n_judges=0, rng=random.Random(3))
    survey, key = qp.make_kit(prep, random.Random(3))
    n = len(survey["questions"])
    assert n == min(qp.KIT_MAX_QUESTIONS, prep["available_pairs"]) + 1
    assert sum(1 for q in key["questions"] if q["kind"] == "attention") == 1
    page = qp.survey_html(survey)
    for word in ("your book", "Story 1", "s1.txt", "human", "degraded", "scrambled", "Akọwe"):
        assert word not in page
    assert "<script" not in page and page.count("<section") == n
    sides = [q["A"] for q in key["questions"] if q["kind"] == "real"]
    assert set(sides) == {"book", "other"} or len(sides) < 4  # the book is on A for some questions, B for others
    assert "reader,question,better,ai_written" in qp.answer_sheet(survey)
    assert "QUESTION 1" in qp.survey_text(survey)


def test_reader_answers_are_scored_with_the_attention_check():
    prep = qp.prepare(_book(), _sources(), excerpt_words=200, n_judges=0, rng=random.Random(3))
    survey, key = qp.make_kit(prep, random.Random(3))
    rows = ["reader,question,better,ai_written"]
    for q in key["questions"]:
        book_side = "A" if q["A"] in ("book", "orig") else "B"
        other = "B" if book_side == "A" else "A"
        rows.append(f"Ann,{q['question']},{book_side},{other}")      # prefers the book, thinks the other is AI
        rows.append(f"Ben,{q['question']},{other},neither")          # prefers the other (fails the attention check)
        rows.append(f"Cy,{q['question']},same,unsure")
    res = qp.score_readers(key, qp.parse_answers("\n".join(rows)))
    assert res["readers"] == 3 and res["left_out"] == 1 and res["counted_readers"] == 2
    real = sum(1 for q in key["questions"] if q["kind"] == "real")
    assert res["n"] == 2 * real and res["wins"] == real and res["ties"] == real and res["rate"] == 0.75
    assert res["ai"]["book"] == 0 and res["ai"]["other"] == 1.0
    assert res["line"].startswith("2 reader(s) (1 left out: they preferred the scrambled copy): your book was "
                                  "preferred in 75 %")
    with pytest.raises(AkoweError):
        qp.parse_answers("reader,question,better\nAnn,x,A")
    with pytest.raises(AkoweError):
        qp.parse_answers("reader,question,better\nAnn,1,maybe")
    one = qp.parse_answers(json.dumps([{"reader": "Z", "question": 1, "better": "b", "ai_written": "both"}]))
    assert one[0]["ai"] == {"A", "B"} and one[0]["better"] == "B"


def test_settings_are_checked():
    assert qp.settings_of({}) == {"excerpt_words": 300, "max_calls": 60}
    assert qp.settings_of({"excerpt_words": "200", "max_calls": 30}) == {"excerpt_words": 200, "max_calls": 30}
    for bad in ({"excerpt_words": 50}, {"max_calls": 1000}, {"max_calls": True}, {"excerpt_words": "lots"}):
        with pytest.raises(AkoweError):
            qp.settings_of(bad)


# ====================================================================== the app: API, job, judges, book folder
def _stories(tmp_path, n=3):
    d = tmp_path / "stories"
    d.mkdir()
    for i in range(n):
        (d / f"story-{i + 1}.txt").write_text(f"The Title {i}\n\n" + qp.sample_story(300 + i, 1500), encoding="utf-8")
    (d / "notes.jpg").write_bytes(b"\xff\xd8")  # not a text: ignored
    return d


def _wait(app, base, job_id):
    for _ in range(600):
        code, j = app.route("GET", f"{base}/job/{job_id}", {}, None, "author", {})
        if j["status"] not in ("queued", "running"):
            return j
        time.sleep(0.05)
    raise AssertionError("the job did not finish")


@pytest.fixture(scope="module")
def book_app(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("proof")
    fake = SlotFake()
    for i in range(1, 7):
        fake.chapter_texts[f"ch{i}"] = qp.sample_story(40 + i, 520).replace("The ferryman", "Mara Vell")
    app = make_app(tmp, fake)
    run = run_book(app, {"slot_id": "AI-1", "human_pass": False})
    assert run["status"] == "done", run.get("problem")
    return app, fake, run["project_id"], tmp


def test_api_forecast_job_result_and_book_folder(book_app, caplog):
    app, fake, pid, tmp = book_app
    (tmp / "a").mkdir()
    folder = _stories(tmp / "a")
    base = f"/api/projects/{pid}/branches/main/quality-proof"
    code, ov = app.route("GET", base, {}, None, "author", {})
    assert code == 200 and ov["written"] >= 1 and ov["latest"] is None
    wrote = {c["slot_id"] for c in ov["candidates"] if c["wrote"]}
    assert "AI-1" in wrote
    body = {"folder": str(folder), "excerpt_words": 150, "max_calls": 40}
    code, fc = app.route("POST", f"{base}/forecast", {}, body, "author", {})
    assert code == 200 and fc["plan"] and fc["calls"] <= 40
    assert {j["slot_id"] for j in fc["judges"]}.isdisjoint(wrote) and len(fc["judges"]) == 2
    assert re.match(r"\d+ AI message\(s\): ", fc["line"])
    before = len(fake.prompts.get("quality_proof", []))
    caplog.set_level(logging.INFO, logger="akowe.quality_proof")
    code, job = app.route("POST", base, {}, body, "author", {})
    assert code == 202 and job["total"] == fc["calls"]
    with pytest.raises(AkoweError):  # one blind test of a book at a time
        app.route("POST", base, {}, body, "author", {})
    j = _wait(app, base, job["id"])
    assert j["status"] == "done", j
    sent = fake.prompts["quality_proof"][before:]
    assert len(sent) == fc["calls"]  # exactly the forecast's number of AI messages
    for _sys, ctx in sent:
        txt = json.dumps(ctx)
        assert "Mara" not in txt and "Vell" not in txt and "The Title" not in txt  # names and titles blinded
        assert set(ctx) == {"akowe_task", "passages", "rubric"}
    assert {c["slot"] for c in fake.calls[-fc["calls"]:]}.isdisjoint(wrote)  # never the AI that wrote the book
    code, ov = app.route("GET", base, {}, None, "author", {})
    r = ov["latest"]
    assert r["id"] == j["result_id"] and r["trustworthy"], r["reasons"]
    assert r["stats"]["controls"]["ok"] and r["calls_used"] == fc["calls"]
    assert ov["line"] and ov["line"].startswith("Your book")
    assert any("🧪 The judges were the Practice AI" in x for x in r["lines"]) is False  # autoinjector judges here
    md = qp.service_of(app).markdown(pid, "main")
    assert md.startswith("# 📏 Quality proof") and "✔ trustworthy" in md
    code, raw = app.route("GET", f"{base}/report.md", {}, None, "author", {})
    assert raw[0] == "__binary__" and raw[2].decode("utf-8") == md
    stored = json.dumps(app.store.get_setting(f"quality_proof:{pid}:main"))
    assert "Mara" not in stored and "ferryman" not in stored.lower()  # numbers, never the excerpts
    for rec in caplog.records:
        msg = rec.getMessage()
        assert "ferryman" not in msg.lower() and "Mara" not in msg and "story-1" not in msg


def test_api_kit_files_and_answers(book_app):
    app, fake, pid, tmp = book_app
    (tmp / "b").mkdir()
    folder = _stories(tmp / "b")
    base = f"/api/projects/{pid}/branches/main/quality-proof"
    code, kit = app.route("POST", f"{base}/kit", {}, {"folder": str(folder), "excerpt_words": 150}, "author", {})
    assert code == 201 and kit["questions"] >= 3
    code, page = app.route("GET", f"{base}/kit/{kit['id']}/survey.html", {}, None, "author", {})
    assert page[0] == "__binary__" and page[1].startswith("text/html") and b"Mara" not in page[2]
    code, keyf = app.route("GET", f"{base}/kit/{kit['id']}/answer-key.json", {}, None, "author", {})
    key = json.loads(keyf[2])
    with pytest.raises(AkoweError):
        app.route("GET", f"{base}/kit/{kit['id']}/../../secret", {}, None, "author", {})
    rows = ["reader,question,better,ai_written"] + [
        f"R,{q['question']},{'A' if q['A'] in ('book', 'orig') else 'B'},neither" for q in key["questions"]]
    code, rec = app.route("POST", f"{base}/kit/{kit['id']}/answers", {}, {"text": "\n".join(rows)}, "author", {})
    assert code == 200 and rec["results"]["rate"] == 1.0 and rec["results"]["left_out"] == 0
    with pytest.raises(AkoweError):
        app.route("POST", f"{base}/kit/{kit['id']}/answers", {}, {"text": "reader,question,better\nR,999,A"},
                  "author", {})
    assert "Readers' survey" in qp.service_of(app).markdown(pid, "main")
    files, _info = app.saver.collect(pid, "main")  # 💾 saved with the book
    saved = files["Reports/Quality proof.md"]
    saved = saved.decode("utf-8") if isinstance(saved, bytes) else saved
    assert saved.startswith("# 📏 Quality proof") and "Readers' survey" in saved


def test_cancel_and_refusals(book_app):
    app, fake, pid, tmp = book_app
    (tmp / "c").mkdir()
    folder = _stories(tmp / "c")
    base = f"/api/projects/{pid}/branches/main/quality-proof"
    with pytest.raises(AkoweError):
        app.route("POST", f"{base}/forecast", {}, {}, "author", {})  # no stories chosen
    with pytest.raises(AkoweError):
        app.route("POST", f"{base}/forecast", {}, {"folder": str(tmp / "nope")}, "author", {})
    with pytest.raises(AkoweError):  # the AI that wrote the book cannot be chosen as a judge
        app.route("POST", f"{base}/forecast", {}, {"folder": str(folder), "slots": ["AI-1"]}, "author", {})
    import threading
    fake.gate = threading.Event()
    fake.waiting.clear()
    try:
        code, job = app.route("POST", base, {}, {"folder": str(folder), "excerpt_words": 150, "max_calls": 24},
                              "author", {})
        assert fake.waiting.wait(10)
        app.route("POST", f"{base}/job/{job['id']}/cancel", {}, {}, "author", {})
    finally:
        fake.gate.set()
        fake.gate = None
    j = _wait(app, base, job["id"])
    assert j["status"] == "cancelled"


def test_no_independent_ai_means_no_blind_test(tmp_path):
    fake = SlotFake()
    for i in range(1, 7):
        fake.chapter_texts[f"ch{i}"] = qp.sample_story(60 + i, 520)
    app = make_app(tmp_path, fake, slots=("AI-1",))
    run = run_book(app, {"slot_id": "AI-1", "human_pass": False})
    pid = run["project_id"]
    folder = _stories(tmp_path)
    base = f"/api/projects/{pid}/branches/main/quality-proof"
    code, fc = app.route("POST", f"{base}/forecast", {}, {"folder": str(folder)}, "author", {})
    assert fc["plan"] is None and fc["calls"] == 0 and "reader survey" in fc["line"]
    with pytest.raises(AkoweError):
        app.route("POST", base, {}, {"folder": str(folder)}, "author", {})
    code, kit = app.route("POST", f"{base}/kit", {}, {"folder": str(folder), "excerpt_words": 150}, "author", {})
    assert code == 201  # the readers' kit needs no AI
