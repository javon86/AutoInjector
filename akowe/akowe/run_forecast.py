"""⏱ 3d An estimate before a book starts: how long, how many answers per AI, and whether a usage limit will stop it.

Built on ``costs.estimate`` (P28: AI calls per run step, calibrated from this computer's finished runs, and seconds
per AI answer measured in them). This module adds what the Make-a-book screen's options change and what P28 did not
count yet, splits the answers per AI, and lays them over each AI's usage limit (usage_meter.py) to say whether — and
around which chapter — a limit will probably pause it:

* **options** (``OPTION_MODEL``): how many AIs check for mistakes (all / two / one), the writers' room, beta readers,
  character pictures (Stable Diffusion: time, no AI answers), "fill the whole Book Bible", the end-of-book "sounds like
  a person" pass (PR #133: about 2 answers), the 🧑‍⚖️ stand-in's votes at the story checkpoints (at most one vote
  per AI per checkpoint, up to its decisions per run — only when the author does not answer), the 🗳 votes when
  something goes wrong (stand_in_errors.py: at most one per AI per stop, the extra Claude Code helper voters with the
  helpers), ✍ chapter 1 rewritten
  last (1 rewrite + the reviewers' re-read + 1 review) and the two first pages (2 answers), 📏 the chapter polish
  (≤ 1 rewrite per chapter, only when needed), the 🔁 final improve pass (rounds × (rewrites + the reviewers'
  re-read) + the kept chapters' reviews; 🎯 by default 1 round of 3 scene rewrites), the 🤖 Claude Code helpers and
  "when only one AI works". With measured
  runs, the options whose answers fall inside the measured steps (the checkers, the writers' room, the end pass and
  the chapter polish) count only as the DIFFERENCE from the options those runs had (they are already in the measured
  numbers), and the optional steps P28 does not model (beta readers, the whole Book Bible) use their own measured
  answers when there are some;
* **per AI**: the writer (the AI picked, else the first) writes, the other AIs review and check; measured runs' share
  of answers per AI replaces that guess; option answers go where the option sends them (the checkers to every AI,
  beta readers and the end pass to the AIs that did not write, the helpers to Claude Code);
* **limits**: each AI's answers spread over the run; an AI that would give more answers in its window than its plan
  usually allows (``usage_meter.limit_of``: a rough public guess, or what this computer saw before) hits its limit
  — the forecast says roughly when (which chapter) and for how long. Answers already used in the current window
  (the meter) count. When another AI can carry on (more than one AI, not "wait for a second AI", the writer not
  pinned), only part of that pause makes the run longer.

Everything is an estimate and is labelled so. Numbers only: no prompt, answer or book text.
"""
from __future__ import annotations

import logging
import math

from . import costs as costs_mod
from . import usage_meter

log = logging.getLogger("akowe.run_forecast")

CHECKER_LIMIT = {"all": 3, "two": 2, "one": 1}
SINGLE_AI = ("continue", "wait", "ask")
WRITER_SHARE = 0.55            # share of the run's answers the writer gives (before any run was measured)
PICTURE_MIN = 1.0              # minutes per character picture (Stable Diffusion)
PICTURES = costs_mod.CHARACTERS - 1 + 5   # a portrait each, the full set (5) for the main character
CARRY_ON_SHARE = 0.25          # share of a limit pause that still makes the run longer when another AI carries on
CHAPTERS_FROM, CHAPTERS_TO = 0.15, 0.9   # where the chapters lie in the run's time (the rest: planning, the end)
DEFAULT_AIS = (("AI-1", "AI-1 · Claude", "claude"), ("AI-2", "AI-2 · ChatGPT", "chatgpt"),
               ("AI-3", "AI-3 · Gemini", "gemini"))
VOICE_SHARE = 0.4             # 🗣 share of books whose voice cards need the one rewrite answer (an estimate)
SUBTEXT_SHARE = 0.5           # 💬 share of chapters whose dialogue has a line that says a feeling outright (an estimate)
GUARD_SHARE, GUARD_FIX_SHARE = 0.15, 0.05   # 🧭🤫 share of chapters with a possible / a confirmed scope or knowledge
#                                              problem (new names are only looked for in the last ~30% of the book)
PREDICT_SHARE = 0.3           # 🔮 share of plans whose turns are too easy to guess (one revision each, an estimate)
DOCTOR_REVISED_SHARE = 0.5    # ⚖ share of plans the story doctor revises (then first vs revised meet head to head)
FIT_RETRY_SHARE = 0.3         # 📏 refused very long checker prompts asked once more, shorter, per run (estimate)
DECIDE_SHARE = 0.1            # ⚖️ share of records the reviewers still do not approve after the fixes (an estimate)
# 🔢🔧 craft_check.py: share of chapters with something to check (a count the book already counted, a candidate, the
# trade on the page, a reviewer's realism note) and share with a confirmed problem (one fix + its review); 📜
# payoff_fix.py: share of books with a payoff or planned detail still owed at the end (≤ 3 chapters: fix, review,
# check again); ✂ cut_pass.sweep: share of chapters still over their share before assembly (editor + ≤ 2 reviews)
CRAFT_SHARE, CRAFT_FIX_SHARE, PAYOFF_SHARE, SWEEP_SHARE = 0.6, 0.15, 0.4, 0.3
FRESH_SHARE = 0.5             # 🔁 share of books where a repeated title word or name is renamed (one answer each)
INSIDE_MEASURED = ("checkers", "writers_room", "human_pass", "first_page", "chapter_polish", "story_doctor",
                   "voice_contrast", "trade_card", "fresh_names", "voice_test", "subtext_check", "story_guards",
                   "craft_checks",
                   "predictability_probe", "key_scene_versions", "key_scene_picks",
                   "pairwise", "fit_prompts", "review_decide")   # their answers are inside costs' measured steps
OWN_STEP = {"beta": "beta", "bible": "bible", "improve": "improve", "opening": "opening", "reread": "reread"}   # option -> its own run step (measured when made)


# ====================================================================== the options of a run
def options_of(app, body: dict | None) -> dict:
    """The run options this estimate is for, from a ⚡ Make-a-book start body (defaults like the run's)."""
    b = body if isinstance(body, dict) else {}
    ck = b.get("checkers") if b.get("checkers") in CHECKER_LIMIT else "all"
    n_beta = 0
    if b.get("beta_reader") is True:
        n = b.get("beta_readers", 1)
        n_beta = n if isinstance(n, int) and not isinstance(n, bool) and 1 <= n <= 3 else 1
    pics = b.get("pictures")
    if not isinstance(pics, bool):
        try:
            from . import book_pictures  # noqa: PLC0415
            pics = bool(book_pictures.settings(app.store)["run"])
        except Exception:  # noqa: BLE001
            pics = True
    cc_on = b.get("claude_code")
    if not isinstance(cc_on, bool):
        try:
            from . import claude_code as cc  # noqa: PLC0415
            cc_on = bool(cc.enabled(app.store) and (cc.cached_status() or {}).get("state") == "ready")
        except Exception:  # noqa: BLE001
            cc_on = False
    try:  # 🧑‍⚖️ the stand-in may vote at the story checkpoints when the author does not answer (stand_in.py)
        from . import stand_in  # noqa: PLC0415
        si = stand_in.settings(app.store)
        si_cp = si["max_per_run"] if (si["enabled"] or si["errors"]) and si["checkpoints"] else 0
        # 🗳 when something goes wrong the AIs vote (stand_in_errors.py), with the extra Claude Code helper voters
        si_err = si["max_per_run"] if si["errors"] else 0
        si_cc = si["cc_voters"] if si["errors"] and cc_on else 0
    except Exception:  # noqa: BLE001
        si_cp = si_err = si_cc = 0
    return {"checkers": ck, "writers_room": b.get("writers_room") is True, "stand_in_checkpoints": si_cp, "beta_readers": n_beta,
            "stand_in_errors": si_err, "stand_in_cc_voters": si_cc,
            "pictures": pics, "fill_bible": b.get("fill_bible") is True, "human_pass": b.get("human_pass") is not False,
            "improve_pass": b.get("improve_pass") is not False,
            "opening_pass": b.get("opening_pass") is not False, "first_page": b.get("first_page") is not False,
            "chapter_polish": b.get("chapter_polish") is not False, "polish_share": _polish_share(app),
            "reread_after_rewrites": b.get("reread_after_rewrites") is not False,
            "beta_reread": b.get("beta_reread") is not False,
            "fit_prompts": b.get("fit_prompts") is not False,
            "improve_mode": "chapters" if b.get("improve_mode") == "chapters" else "scenes",
            "scene_cut_retry": b.get("scene_cut_retry") is not False,
            "story_doctor": b.get("story_doctor") is not False, "voice_contrast": b.get("voice_contrast") is not False,
            "trade_card": b.get("trade_card") is not False, "fresh_names": b.get("fresh_names") is not False,
            "voice_test": b.get("voice_test") is not False, "subtext_check": b.get("subtext_check") is not False,
            "scope_guard": b.get("scope_guard") is not False, "knowledge_grid": b.get("knowledge_grid") is not False,
            "tally_check": b.get("tally_check") is not False, "realism_check": b.get("realism_check") is not False,
            "payoff_fix": b.get("payoff_fix") is not False, "cut_pass": b.get("cut_pass") is not False,
            "predictability_probe": b.get("predictability_probe") is not False,
            "key_scene_versions": b.get("key_scene_versions") is not False, "pairwise": b.get("pairwise") is not False,
            "doctor_rounds": b.get("doctor_rounds") if isinstance(b.get("doctor_rounds"), int)
            and not isinstance(b.get("doctor_rounds"), bool) and 1 <= b.get("doctor_rounds") <= 3 else 2,
            "improve_rounds": b.get("improve_rounds") if isinstance(b.get("improve_rounds"), int)
            and not isinstance(b.get("improve_rounds"), bool) and 1 <= b.get("improve_rounds") <= 3 else
            (2 if b.get("improve_mode") == "chapters" else 1),
            "review_decide": "show_me" if b.get("review_decide") == "show_me" else "decide",  # ⚖️ run_decides.py
            "claude_code": cc_on, "single_ai": b.get("single_ai") if b.get("single_ai") in SINGLE_AI else "continue",
            "slot_id": b.get("slot_id") if isinstance(b.get("slot_id"), str) and b.get("slot_id") else None}


def _polish_share(app) -> float:
    from . import chapter_polish  # noqa: PLC0415
    return chapter_polish.expected_share(getattr(app, "store", None), getattr(app, "principal_id", None))


def option_calls(opts: dict, n: int, ais: int) -> dict:
    """AI answers each option adds to a run of ``n`` chapters with ``ais`` different AIs:
    {option: {"calls", "to" (writer / others / all / helpers), "label", "minutes" (extra time without answers)}}."""
    n, ais = max(1, int(n)), max(1, int(ais))
    out = {}
    k = max(0, min(CHECKER_LIMIT[opts.get("checkers") or "all"], ais) - 1)  # checkers beyond the first
    out["checkers"] = {"calls": k * (2 * n + math.ceil(n / 5) + 1), "to": "all",
                       "label": f"More AIs checking for mistakes ({k + 1} AI{'s' if k else ''})"}
    rooms = 3 if n >= 3 else 1
    out["writers_room"] = {"calls": (rooms * (2 * ais if ais >= 2 else 1)) if opts.get("writers_room") else 0,
                           "to": "all", "label": "Writers' room for the big twists"}
    out["beta"] = {"calls": int(opts.get("beta_readers") or 0), "to": "others", "label": "Beta readers"}
    out["bible"] = {"calls": (6 + int(round(0.4 * n))) if opts.get("fill_bible") else 0, "to": "writer",
                    "label": "Fill the whole Book Bible"}
    hp = 2 if opts.get("human_pass") else 0   # PR #133: the AI read + the rewrites
    out["human_pass"] = {"calls": hp, "to": "others", "label": "End-of-book “sounds like a person” pass"}
    # 🔁 the final improve pass (improve_pass.py): per round one rewrite per chapter worked on (≤ 3) and the same
    # reviewers' re-read (the AIs that did not write it); a kept round adds each chapter's review and editor read
    # 🎯 the weakest scenes (weak_scenes.py, the default): per round one rewrite per scene (3), the same re-read and
    # the kept chapters' review; 1 round by default (at most 2)
    if opts.get("improve_pass") and opts.get("improve_mode", "scenes") == "scenes":
        from . import weak_scenes  # noqa: PLC0415
        c, r = min(3, n), max(1, min(ais - 1, 3)) if ais > 1 else 1
        rounds = min(int(opts.get("improve_rounds") or 1), weak_scenes.ROUNDS_MAX)
        cut = weak_scenes.CUT_EXPECTED if opts.get("scene_cut_retry", True) else 0  # 📏 a too-long scene cut back
        out["improve"] = {"calls": rounds * (weak_scenes.MAX_SCENES + r + cut) + 3 * c, "to": "all",
                          "label": f"Rewrite the {weak_scenes.MAX_SCENES} weakest scenes (up to {rounds} "
                                   f"round{'s' if rounds != 1 else ''})"}
    elif opts.get("improve_pass"):
        c, r = min(3, n), max(1, min(ais - 1, 3)) if ais > 1 else 1
        rounds = int(opts.get("improve_rounds") or 2)
        out["improve"] = {"calls": rounds * (c + r) + 3 * c, "to": "all",
                          "label": f"Improve until better (up to {rounds} round{'s' if rounds != 1 else ''})"}
    else:
        out["improve"] = {"calls": 0, "to": "all", "label": "Improve until better"}
    # ✍ chapter 1 rewritten last (opening_pass.py): 1 rewrite + the same reviewers' re-read + the kept chapter's
    # review; two first pages (first_page.py): the writer's two openings in one answer + one reviewer's pick
    r = max(1, min(ais - 1, 3)) if ais > 1 else 1
    out["opening"] = {"calls": (1 + r + 1) if opts.get("opening_pass") else 0, "to": "all",
                      "label": "Rewrite chapter 1 last (with the whole book in view)"}
    out["first_page"] = {"calls": 2 if opts.get("first_page") else 0, "to": "all",
                         "label": "Two first pages for chapter 1, keep the better one"}
    # 📏 chapter polish (chapter_polish.py): at most one rewrite request per chapter, only for a chapter that reads
    # under the floor or repeats earlier chapters: every chapter when the author's last book did, else about a quarter
    share = opts.get("polish_share")
    share = share if isinstance(share, (int, float)) and 0 <= share <= 1 else 1.0
    out["chapter_polish"] = {"calls": math.ceil(share * n) if opts.get("chapter_polish") else 0, "to": "writer",
                             "label": "Polish each chapter's sentences when it reads too simply or repeats (only "
                                      "when needed)"}
    # 🔁 final_reads.py: after the end rewrites (chapter 1 last, the improve pass) the final whole-book check is read
    # again by each checking AI (about one part per 15 chapters) and the beta readers read the final book once more —
    # only when a rewrite was kept (counted as if it always is: an upper bound)
    rw = opts.get("opening_pass") or opts.get("improve_pass")
    k_all = min(CHECKER_LIMIT[opts.get("checkers") or "all"], ais)
    rr = (k_all * (1 + n // 15) if opts.get("reread_after_rewrites", True) else 0) + \
        (int(opts.get("beta_readers") or 0) if opts.get("beta_reread", True) else 0)
    out["reread"] = {"calls": rr if rw else 0, "to": "others",
                     "label": "Read the final book again after the end rewrites (only if something changed)"}
    # 🩺 the story doctor (story_doctor.py): every AI scores the plan once; a plan under the target is revised (1 fix +
    # its review) and scored again — counted as one revision (most plans need one; at most doctor_rounds)
    rounds = int(opts.get("doctor_rounds") or 2)
    sc = max(1, min(ais - 1, 3)) if ais >= 3 else min(ais, 2)   # the AIs that did not write the plan (else all, ≤ 2)
    out["story_doctor"] = {"calls": (sc + 2 + sc) if opts.get("story_doctor") else 0, "to": "others",
                           "label": f"🩺 Story doctor: the AIs score the plan before chapter 1 and it is revised when "
                                    f"weak (up to {rounds} revision{'s' if rounds != 1 else ''})"}
    # 🗣 voice cards made distinct (voice_contrast.py): one answer, only when two cards sound alike or one is thin —
    # counted as its expected share (cards made with the whole cast in view usually differ already)
    out["voice_contrast"] = {"calls": VOICE_SHARE if opts.get("voice_contrast") else 0, "to": "all",
                             "label": "🗣 Voice cards made distinct (only when two sound alike)"}
    # 🔧 the trade card (trade_card.py): one research request at planning (a web AI; with the helpers ready also one
    # Claude Code job, counted with the helpers below) — none when the book centres on no trade
    out["trade_card"] = {"calls": 1 if opts.get("trade_card") else 0, "to": "all",
                         "label": "🔧 Trade card: how the main characters' trade is really done (one research)"}
    # 🔁 kept fresh (fresh_names.py): at most one rename answer for a repeated title word or name in the profile and one
    # in the cast, only when one repeats a recent book's — counted as its expected share
    out["fresh_names"] = {"calls": 2 * FRESH_SHARE if opts.get("fresh_names") else 0, "to": "all",
                          "label": "🔁 Kept fresh: rename a title word or name your recent books used (only when "
                                   "needed)"}
    # 🗣 voices on the page (voice_test.py): one blind speaker test in the middle of the book (4+ chapters) and one at
    # the end; 💬 subtext (subtext_check.py): one check per chapter whose dialogue has on-the-nose lines (counted as
    # SUBTEXT_SHARE of the chapters), plus the review of a rewrite for about half of those
    out["voice_test"] = {"calls": (2 if n >= 4 else 1) if opts.get("voice_test") else 0, "to": "others",
                         "label": "🗣 Voice test on the page: can an AI tell who is speaking?"}
    out["subtext_check"] = {"calls": round(SUBTEXT_SHARE * n * 1.5, 1) if opts.get("subtext_check") else 0,
                            "to": "others", "label": "💬 Subtext check: lines that say a feeling outright (only "
                                                     "when found)"}
    # 🧭🤫 story guards (story_guards.py): one answer for the who-knows-what grid (the planning AI);
    # per chapter with a possible problem one independent confirm answer, and for a confirmed one the writer's fix and
    # its review — counted as expected shares, spread over the AIs (the checks go to another AI than the writer)
    sg, kg = opts.get("scope_guard", True), opts.get("knowledge_grid", True)
    out["story_guards"] = {"calls": ((1 if kg else 0) + (GUARD_SHARE + 2 * GUARD_FIX_SHARE) * n) if (sg or kg) else 0,
                           "to": "all", "label": "🧭 Scope guard and 🤫 who knows what (checked after each chapter; "
                                                 "fixed once when needed)"}
    out["craft_checks"] = craft_calls(opts, n)
    # 🔮 the predictability probe (predictability.py): one probe answer; a plan whose turns are too easy to guess
    # (counted as its expected share) gets one revision (1 fix + its review), a second probe and the head-to-head pick
    judges = min(2, ais - 1) if ais > 1 else 0
    pw = bool(opts.get("pairwise", True))
    out["predictability_probe"] = {"calls": (1 + PREDICT_SHARE * (2 + 1 + (judges if pw else 0)))
                                   if opts.get("predictability_probe") else 0, "to": "others",
                                   "label": "🔮 Predictability probe: can an AI guess the plan's turning points? (a "
                                            "revision only when it can)"}
    # 🎭 key scenes written twice (key_scenes.py): for each key chapter (the climax and the major setback, else the
    # last chapter; at most 3) one more chapter answer by the writer and the head-to-head pick by up to 2 other AIs
    from . import key_scenes  # noqa: PLC0415
    keys = min(key_scenes.MAX_KEY, 2 if n >= 6 else 1, max(0, n - 1))   # a short book's setback and climax share
    ks = bool(opts.get("key_scene_versions"))
    out["key_scene_versions"] = {"calls": keys if ks else 0, "to": "writer",
                                 "label": f"🎭 Key scenes written twice, the better kept ({keys} "
                                          f"chapter{'s' if keys != 1 else ''}: the writer's second versions)"}
    out["key_scene_picks"] = {"calls": keys * judges if ks and pw else 0, "to": "others",
                              "label": "🎭 Key scenes: the other AIs pick the better version head to head"}
    # ⚖ head to head (pairwise.py): the story doctor's first plan against its best revision, when it revised the plan
    out["pairwise"] = {"calls": DOCTOR_REVISED_SHARE * judges if pw and opts.get("story_doctor") else 0,
                       "to": "others", "label": "⚖ Head-to-head comparisons instead of two separate scores"}
    out["pictures"] = {"calls": 0, "to": "none", "label": "Character pictures (Stable Diffusion: no AI answers)",
                       "minutes": PICTURES * PICTURE_MIN if opts.get("pictures") else 0}
    # 🧑‍⚖️ the stand-in vote at a story checkpoint the author does not answer: every AI votes on each waiting problem
    # (counted as one problem per checkpoint, at most the stand-in's decisions per run; none when you answer)
    si_cp = min(int(opts.get("stand_in_checkpoints") or 0), math.ceil(n / 5) + 1) if ais >= 2 else 0
    out["stand_in"] = {"calls": si_cp * ais, "to": "all",
                       "label": "Stand-in votes at the story checkpoints (at most; only if you don't answer)"}
    # 🗳 when something goes wrong, the AIs vote instead of stopping (stand_in_errors.py): at most one vote per AI per
    # stop, up to the stand-in's decisions per run (counted as one stop per 10 chapters, plus two) — none when nothing
    # goes wrong; the extra Claude Code helper voters are counted with the helpers
    si_err = min(int(opts.get("stand_in_errors") or 0), math.ceil(n / 10) + 2) if ais >= 2 else 0
    out["stand_in_errors"] = {"calls": si_err * ais, "to": "all",
                              "label": "🗳 Votes when something goes wrong (at most; only when a stop needs a choice)"}
    # 📏 prompt_budget.py: a refusal / short error on a very long checker prompt is asked once more, shorter (rare)
    out["fit_prompts"] = {"calls": FIT_RETRY_SHARE if opts.get("fit_prompts") else 0, "to": "others",
                          "label": "📏 Checker prompts cut to size; a refusal of a very long one asked once more, "
                                   "shorter (only when needed)"}
    # ⚖️ the run decides when the AI reviewers won't approve a record (run_decides.py): for the share of records that
    # reach it (counted as DECIDE_SHARE of the chapters and a few sheets) one fix by another AI and its review, and
    # for about half of those a vote (one answer per AI) — none with "Show me first" or when the reviewers approve
    dec = opts.get("review_decide", "decide") == "decide" and ais >= 2
    out["review_decide"] = {"calls": round(DECIDE_SHARE * (n + 2) * (2 + 0.5 * ais), 1) if dec else 0, "to": "all",
                            "label": "⚖️ When the AI reviewers won't approve something: one more fix by another AI, "
                                     "then the AIs vote (only when needed)"}
    helpers = (3 * n + 2 * math.ceil(n / 5) + (1 if opts.get("trade_card") else 0)) if opts.get("claude_code") else 0
    if opts.get("claude_code"):
        helpers += (si_err + si_cp) * int(opts.get("stand_in_cc_voters") or 0)  # 🗳 the extra helper voters
    out["helpers"] = {"calls": helpers, "to": "helpers", "label": "Claude Code helpers (research, fact checks, "
                      "“sounds like AI” pass)"}
    return out


def craft_calls(opts: dict, n: int) -> dict:
    """🔢🔧 the counts / technical-details check after each chapter, 📜 the payoffs still owed and ✂ the length check
    before the book is put together — counted as expected shares (each part has its own off switch)."""
    from . import payoff_fix  # noqa: PLC0415
    tc, rc = opts.get("tally_check", True), opts.get("realism_check", True)
    calls = (CRAFT_SHARE + 2 * CRAFT_FIX_SHARE) * n if (tc or rc) else 0
    if opts.get("payoff_fix", True):
        calls += PAYOFF_SHARE * min(n, payoff_fix.MAX_CHAPTERS) * 3
    if opts.get("cut_pass", True):
        calls += SWEEP_SHARE * n * 3
    # the checks, the length check's editor and the reviews go to an AI that did not write the chapter
    return {"calls": round(calls, 1), "to": "others",
            "label": "🔢 Counts that add up and 🔧 technical details checked after each chapter; 📜 payoffs still "
                     "owed and ✂ chapters over their length fixed once before the book is put together (only when "
                     "needed)"}


# ====================================================================== calibration from this computer's runs
def _measured_runs(app) -> list[dict]:
    try:
        jobs = app.jobstore.list(kind="autobook", limit=200)
    except Exception:  # noqa: BLE001
        return []
    out = []
    for j in jobs:
        t = j.get("timing") or {}
        if j.get("status") != "done" or int(t.get("calls") or 0) < costs_mod.MIN_CALLS_FOR_AVG:
            continue
        out.append(j)
        if len(out) >= costs_mod.RUNS_MEASURED:
            break
    return out


def _run_chapters(j: dict) -> int:
    return max(1, len([i for s in j.get("steps") or [] if s.get("id") == "chapters" for i in s.get("items") or []]))


def _run_opts(j: dict) -> dict:
    s = j.get("settings") or {}
    return {"checkers": s.get("checkers") or "all", "writers_room": bool(s.get("writers_room")),
            "human_pass": s.get("human_pass") is not False, "beta_readers": (s.get("beta_readers") or 1)
            if s.get("beta_reader") else 0, "fill_bible": bool(s.get("fill_bible")),
            "improve_pass": bool(s.get("improve_pass")), "improve_mode": s.get("improve_mode") or "chapters",
            "improve_rounds": s.get("improve_rounds") or (1 if s.get("improve_mode") == "scenes" else 2),
            "opening_pass": s.get("opening_pass") is True, "first_page": s.get("first_page") is True,
            "chapter_polish": s.get("chapter_polish") is True,
            "reread_after_rewrites": s.get("reread_after_rewrites") is not False,
            "beta_reread": s.get("beta_reread") is not False, "fit_prompts": s.get("fit_prompts") is not False,
            "story_doctor": s.get("story_doctor") is True, "voice_contrast": s.get("voice_contrast") is True,
            "trade_card": s.get("trade_card") is True, "fresh_names": s.get("fresh_names") is True,
            # 🗣 / 💬 counted as part of every measured run unless it was switched off (their few answers are in the
            # measured chapters already)
            "voice_test": s.get("voice_test") is not False, "subtext_check": s.get("subtext_check") is not False,
            "scope_guard": s.get("scope_guard") is True, "knowledge_grid": s.get("knowledge_grid") is True,
            "tally_check": s.get("tally_check") is True, "realism_check": s.get("realism_check") is True,
            "payoff_fix": s.get("payoff_fix") is True, "cut_pass": s.get("cut_pass") is not False,
            "predictability_probe": s.get("predictability_probe") is True,
            "key_scene_versions": s.get("key_scene_versions") is True, "pairwise": s.get("pairwise") is True,
            "doctor_rounds": s.get("doctor_rounds") or 2}


def calibration(app, n: int, opts: dict, ais: int) -> dict:
    """Per option: the calls to ADD to costs.estimate for this run ({option: calls}), and per-AI shares and seconds
    per answer from the measured runs."""
    runs = _measured_runs(app)
    want = option_calls(opts, n, ais)
    add = {k: float(v["calls"]) for k, v in want.items()}
    shares: dict[str, float] = {}
    secs: dict[str, list] = {}
    if not runs:
        return {"add": add, "shares": {}, "per_ai_s": {}, "runs": 0}
    base = {k: 0.0 for k in INSIDE_MEASURED}
    own = {k: [] for k in OWN_STEP}
    for j in runs:
        rn = _run_chapters(j)
        by_ai = (j.get("timing") or {}).get("by_ai") or {}
        r_ais = max(1, len([s for s in by_ai if s not in (costs_mod.UNKNOWN_AI, usage_meter.CLAUDE_CODE)]))
        had = option_calls(dict(_run_opts(j), pictures=False, claude_code=False), rn, r_ais)
        for k in INSIDE_MEASURED:  # per chapter, so a run of another length still compares
            base[k] += had[k]["calls"] / rn
        steps = (j.get("timing") or {}).get("by_step") or {}
        for k, step in OWN_STEP.items():
            m = steps.get(step) or {}
            if m.get("calls") and had[k]["calls"]:
                own[k].append(float(m["calls"]) / had[k]["calls"])  # measured answers per modelled answer
        total = sum(int(v.get("calls") or 0) for s, v in by_ai.items() if s != costs_mod.UNKNOWN_AI)
        for s, v in by_ai.items():
            if s == costs_mod.UNKNOWN_AI or not total:
                continue
            shares[s] = shares.get(s, 0.0) + int(v.get("calls") or 0) / total / len(runs)
            if int(v.get("calls") or 0):
                secs.setdefault(s, []).append(float(v.get("s") or 0) / int(v["calls"]))
    for k in INSIDE_MEASURED:
        add[k] = want[k]["calls"] - base[k] / len(runs) * n
    for k, ratios in own.items():
        if ratios and add[k]:
            add[k] = add[k] * sum(ratios) / len(ratios)
    return {"add": add, "shares": shares, "per_ai_s": {s: round(sum(v) / len(v), 1) for s, v in secs.items() if v},
            "runs": len(runs)}


# ====================================================================== the AIs
def ais_of(app) -> tuple[list[dict], bool]:
    """One entry per different AI (two slots on the same website are the same AI): [{key, name, family}], and whether
    they are assumed (no AI connected yet: Claude, ChatGPT and Gemini)."""
    from .providers import slot_family, slot_name  # noqa: PLC0415
    try:
        slots = app.engine.providers.ai_slots()
    except Exception:  # noqa: BLE001
        slots = []
    out, seen = [], set()
    for s in slots:
        fam = slot_family(s) or s["slot_id"]
        if fam in seen:
            continue
        seen.add(fam)
        name = slot_name(s)
        out.append({"key": s["slot_id"], "name": name, "family": usage_meter.family_of(s["slot_id"], name)})
    if out:
        return out, False
    return [{"key": k, "name": n, "family": f} for k, n, f in DEFAULT_AIS], True


def _split(total: float, to: str, ais: list[dict], writer: str, shares: dict | None = None) -> dict:
    keys = [a["key"] for a in ais]
    if not keys or total <= 0:
        return {}
    others = [k for k in keys if k != writer] or [writer]
    if to == "writer":
        return {writer: total}
    if to == "others":
        return {k: total / len(others) for k in others}
    if to == "all":
        return {k: total / len(keys) for k in keys}
    # the run's own answers: measured shares when they name these AIs, else the writer writes and the others check
    sh = {k: v for k, v in (shares or {}).items() if k in keys}
    if sh and sum(sh.values()) > 0.5:
        s = sum(sh.values())
        return {k: total * v / s for k, v in sh.items()}
    if len(keys) == 1:
        return {writer: total}
    out = {writer: total * WRITER_SHARE}
    for k in others:
        out[k] = total * (1 - WRITER_SHARE) / len(others)
    return out


# ====================================================================== limits over the run
def _pauses(calls: float, run_min: float, lim: dict | None, used_now: int) -> list[dict]:
    """When (share of the run's working time) this AI hits its limit and how long it waits each time."""
    if not lim or calls <= 0 or run_min <= 0:
        return []
    W = lim["window_s"] / 60.0
    L = max(1, int(lim["answers"]))
    r = calls / run_min                       # answers per minute of working time
    remaining, t_run, clock, w_end = calls, 0.0, 0.0, W
    cap = max(0, L - used_now)
    out = []
    for _ in range(60):
        to_end = max(0.0, w_end - clock)
        if remaining <= cap and remaining / r <= to_end + 1e-9:
            break
        if cap / r < to_end:                 # the allowance runs out before the window resets: a pause
            t_run += cap / r
            remaining -= cap
            out.append({"at": min(1.0, t_run / run_min), "minutes": round(w_end - (clock + cap / r)),
                        "left": round(remaining)})
            clock = w_end
        else:                                # the window resets first
            t_run += to_end
            remaining -= r * to_end
            clock = w_end
        w_end = clock + W
        cap = L
        if remaining <= 0:
            break
    return [p for p in out if p["minutes"] > 0 and p["left"] >= 3]  # a last answer or two: absorbed, no pause


def chapter_at(frac: float, n: int) -> int | None:
    if frac < CHAPTERS_FROM:
        return None
    return max(1, min(n, int(round((frac - CHAPTERS_FROM) / (CHAPTERS_TO - CHAPTERS_FROM) * n)) + 1))


def hours_words(minutes: float) -> str:
    h = minutes / 60.0
    if h < 1:
        return f"~{max(5, int(round(minutes / 5.0)) * 5)}-minute"
    return f"~{h:.0f}-hour" if h >= 1.5 else "~1-hour"


def duration_words(lo: float, hi: float) -> str:
    """'about 40–80 minutes' / 'about 6–8 hours' / 'about 2–3 days' (plain, rounded)."""
    lo, hi = max(1.0, float(lo)), max(1.0, float(hi))
    if hi < 90:
        return f"about {int(round(lo))}–{int(round(hi))} minutes"
    if hi < 48 * 60:
        a, b = max(1, int(math.floor(lo / 60))), max(1, int(math.ceil(hi / 60)))
        return f"about {a} hour{'s' if b > 1 else ''}" if a == b else f"about {a}–{b} hours"
    a, b = max(1, int(round(lo / 1440))), max(1, int(round(hi / 1440)))
    return f"about {a} day{'s' if b > 1 else ''}" if a == b else f"about {a}–{b} days"


# ====================================================================== the estimate
def estimate(app, body: dict | None) -> dict:
    """costs.estimate plus the run options, the answers per AI and the usage-limit forecast (an estimate)."""
    body = body if isinstance(body, dict) else {}
    base = costs_mod.estimate(app, body)
    opts = options_of(app, body)
    ais, assumed = ais_of(app)
    n = int(base["chapters"])
    cal = calibration(app, n, opts, len(ais))
    want = option_calls(opts, n, len(ais))
    writer = opts["slot_id"] if opts["slot_id"] in {a["key"] for a in ais} else ais[0]["key"]
    per_call, overhead = float(base["per_call_s"]), float(base["overhead"])
    # ---- answers per AI
    per_ai: dict[str, float] = {}
    for k, v in _split(base["calls"]["expected"], "run", ais, writer, cal["shares"]).items():
        per_ai[k] = per_ai.get(k, 0.0) + v
    rows = list(base["steps"])
    extra_calls, helpers = 0.0, 0.0
    for k, v in want.items():
        add = cal["add"].get(k, 0.0)
        if k == "helpers":
            helpers = add
            continue
        if abs(add) >= 0.5:
            rows.append({"step": f"option:{k}", "label": v["label"], "calls": int(round(add)),
                         "basis": "measured" if cal["runs"] and k in INSIDE_MEASURED else "model"})
        extra_calls += add
        for key, c in _split(add, v["to"], ais, writer).items():
            per_ai[key] = max(0.0, per_ai.get(key, 0.0) + c)
    # the helpers read for Claude in the per-chapter check (when Claude did not write): fewer answers in Claude's pane
    claude = next((a["key"] for a in ais if a["family"] == "claude"), None)
    if helpers and claude and claude != writer:
        per_ai[claude] = max(0.0, per_ai.get(claude, 0.0) - n)
    calls = max(1, int(round(base["calls"]["expected"] + extra_calls)))
    # ---- time (the helpers run beside the web AIs: they add no time and save some of the checks' waiting)
    work_min = base["minutes"]["expected"] + extra_calls * per_call * overhead / 60.0 + want["pictures"].get("minutes", 0)
    if helpers:
        work_min -= 0.5 * n * per_call / 60.0
    work_min = max(1.0, work_min)
    # ⏳ run_clock.py: how long the last finished runs really worked against their estimate (0.6–1.8×)
    from . import run_clock  # noqa: PLC0415
    learned = run_clock.learned_ratio(app)
    work_min = max(1.0, work_min * learned["ratio"])
    # ---- limits
    limits, wait_min = [], 0.0
    out_ais = []
    many = len(ais) >= 2 and opts["single_ai"] != "wait"
    entries = [(a, per_ai.get(a["key"], 0.0)) for a in ais]
    if helpers:
        entries.append(({"key": usage_meter.CLAUDE_CODE, "name": "Claude Code helpers", "family": "claude_code"},
                        helpers))
    for a, c in entries:
        lim = usage_meter.limit_of(a["family"])
        used_now = usage_meter.used(a["key"], lim["window_s"]) if lim else 0
        pauses = _pauses(c, work_min, lim, used_now)
        carry = many and not (opts["slot_id"] and a["key"] == writer) and a["key"] != usage_meter.CLAUDE_CODE
        name = usage_meter.FAMILY_NAMES.get(a["family"]) or a["name"]
        status, line = "ok", f"{name}: about {int(round(c))} answers"
        if lim and not pauses and c + used_now > 0.8 * lim["answers"] * max(1.0, work_min / (lim["window_s"] / 60)):
            status = "close"
            line += " — close to its usual limit, but should get through"
        elif lim and not pauses:
            line += " — should stay within its usual limit"
        elif not lim:
            line += " — no message limit Akọwe knows of"
        for p in pauses:
            ch = chapter_at(p["at"], n)
            p.update(chapter=ch, hours=round(p["minutes"] / 60.0, 1))
            if carry:
                wait_min += CARRY_ON_SHARE * p["minutes"]
            else:
                wait_min += p["minutes"]
        if pauses:
            status = "limit"
            p = pauses[0]
            ch = p["chapter"]
            where = f"around chapter {ch}" if ch else "before the chapters start"
            more = f" (and {len(pauses) - 1} more time{'s' if len(pauses) > 2 else ''} later)" if len(pauses) > 1 else ""
            if carry:
                sent = (f"{name} will probably reach its limit {where}{more}; the other AIs carry on and it is back "
                        f"about {max(1, round(p['minutes'] / 60))} hour(s) later")
            else:
                sent = f"{name} will probably need a {hours_words(p['minutes'])} pause {where}{more}"
            limits.append(sent)
            line += " — " + sent[len(name) + 1:]
        out_ais.append({"key": a["key"], "name": a["name"], "family": a["family"], "calls": int(round(c)),
                        "used_now": used_now, "typical": lim["answers"] if lim else None,
                        "window_s": lim["window_s"] if lim else None, "typical_learned": bool(lim and lim["learned"]),
                        "status": status, "pauses": pauses, "line": line,
                        "per_answer_s": cal["per_ai_s"].get(a["key"])})
    exp = work_min + wait_min
    lo_r, hi_r = costs_mod.RANGE
    lo, hi = work_min * lo_r + 0.5 * wait_min, work_min * hi_r + wait_min
    out = dict(base)
    out.update({
        "calls": {"expected": calls, "low": int(math.floor(calls * lo_r)), "high": int(math.ceil(calls * hi_r))},
        "minutes": {"expected": int(round(exp)), "low": max(1, int(math.floor(lo))), "high": max(1, int(math.ceil(hi)))},
        "time_words": duration_words(lo, hi), "steps": rows, "options": opts, "ais": out_ais, "ais_assumed": assumed,
        "helpers_calls": int(round(helpers)), "limits": limits, "will_hit_limit": bool(limits),
        "wait_minutes": int(round(wait_min)), "is_estimate": True, "learned": learned,
        "about": base["about"] + (" Per AI: from your earlier runs." if cal["shares"] else "") +
        " Usage limits: rough guesses (the AI sites do not publish them), or what this computer saw before." +
        (f" Corrected by your last {learned['runs']} finished run(s): they took about {learned['ratio']:.1f}× "
         "their estimate." if learned["runs"] and learned["ratio"] != 1.0 else ""),
    })
    out.update(pen_name_check(app, body))
    return out


def pen_name_check(app, body: dict) -> dict:
    """✒️ The plan check of the pen name: which one the new book gets (typed here, else the saved one, else none) and
    a ⚠️ when it is also a character's name in another book on the shelf (or the book this run is a variant of)."""
    from . import pen_name  # noqa: PLC0415
    try:
        name, how = pen_name.for_new_book(app.store, body.get("pen_name"))
        warn = pen_name.warning(app.store, None, name) if name else None
    except Exception:  # noqa: BLE001 - a plan hint never breaks the estimate
        return {"pen_name": {"name": "", "from": ""}, "warnings": []}
    return {"pen_name": {"name": name, "from": how, "saved": pen_name.saved(app.store)},
            "warnings": [warn] if warn else []}
