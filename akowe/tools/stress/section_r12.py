"""Section R, part 12 — long prompts on the checker steps (the "Scionwood" run of 2026-11-29, build b43043a).

The log (codes only): ChatGPT TIMEOUT ×3 (the whole 895 s + LATE_EXPIRED at 1195 s each, ≈ 60 min) on the writers'
room and the editor with ≈ 57 000-character prompts; Gemini refused one review ("I can't help with that") and errored
on an editor call with the same prompts. Akọwe's side of the fix is akowe/akowe/prompt_budget.py (a size budget per
checker step, a deadline that fits a checker / optional call, one shorter retry after a refusal of a very long prompt).

Loaded by section_r.py (one import line at its end) so the scenarios live in Section R's report; the ClockBridge,
``author_loop`` and the round-2 ``grade`` of section_r.py are used as they are.
"""
from __future__ import annotations

import json
import threading

from akowe import prompt_budget

from .core import LIKELY, Harness, Outcome, RawText, Rule, text, timeout
from .section_r import SEC, _clock, answered_by, author_loop, gen_chapter, gen_sentence, grade, mins, real_app

SEC.part("12", "long prompts on the checker steps", "The “Scionwood” log: ChatGPT went silent three times on the "
         "writers' room and the editor with ≈ 57 000-character prompts (≈ 60 min lost, no stall detected) and Gemini "
         "refused a review with the same prompts. How long are those prompts after the fix, what does a silent AI "
         "cost an optional step, and is a refusal of a very long prompt asked again shorter?")

EDITOR_SCHEMA_KEYS = ('"scores"', '"keep"', '"verdict"', '"findings"')
CHAPTER_WORDS = 3600          # a short-story chapter at 119 % of its share (the log's book)
BIBLE_RECORDS = 10            # approved Book Bible records (canon_context gives the editor up to 40)
PROTECTED = 12
CAST = 6


# ================================================================================================ a book of real size
def _sentences(i: int, n: int) -> str:
    return " ".join(gen_sentence(i * 97 + k) for k in range(n))


def real_size(h: Harness) -> dict:
    """Make the fake book as big as the log's: ~3 600-word chapters, a Book Bible of 10 approved records with key
    facts, 12 protected facts and a cast of 6 with full sheets (the editor's context is built by the real code from
    these; only their SOURCES are padded). Returns a dict the bridge fills with the typed prompt sizes per kind."""
    from akowe import editor as editor_mod  # noqa: PLC0415

    h.chaos.chapter_texts = {f"ch{n}": gen_chapter(n, CHAPTER_WORDS) for n in (1, 2, 3)}
    real_canon = editor_mod.canon_context

    def canon_context(engine, pid, branch, *, max_approved=80, max_drafts=80):
        approved, drafts, protected = real_canon(engine, pid, branch, max_approved=max_approved,
                                                 max_drafts=max_drafts)
        for i in range(max(0, min(max_approved, BIBLE_RECORDS) - len(approved))):
            approved.append({"module_id": "A05", "kind": "Place", "record_id": f"rec-pad-{i}", "version": 1,
                             "lifecycle": "APPROVED", "ref": {"record_id": f"rec-pad-{i}", "version": 1},
                             "concept": _sentences(i, 2), "names": [f"Place {i}"],
                             "subject_ids": [f"place.pad{i}"],
                             "key_facts": [_sentences(i * 12 + k, 1) for k in range(6)]})
        for i in range(max(0, PROTECTED - len(protected))):
            protected.append({"subject_id": f"place.pad{i % BIBLE_RECORDS}", "predicate": "place.detail",
                              "value": _sentences(5000 + i, 2), "assertion_type": "FACT",
                              "source": f"A05:rec-pad-{i % BIBLE_RECORDS} v1"})
        return approved, drafts, protected

    h.patch(editor_mod, "canon_context", canon_context)
    real_voices = editor_mod.EditorService._voices

    def voices(self, pid, branch):
        rows = real_voices(self, pid, branch)
        for i in range(max(0, CAST - len(rows))):
            rows.append({"name": f"Crew {i}", "sheet": {k: _sentences(900 + i * 9 + j, 2) for j, k in
                                                        enumerate(("role", "look", "past", "wants"))},
                         "voice_card": {"speech": _sentences(700 + i, 2), "never_says": _sentences(800 + i, 1)}})
        return rows

    h.patch(editor_mod.EditorService, "_voices", voices)
    return {}


def tap_prompts(h: Harness, sizes: dict) -> None:
    """Count every typed prompt's length at the ClockBridge: ``sizes["editor"]`` / ``["room"]`` / ``["all"]``."""
    b = h.bridges[0]
    orig = b.complete
    lock = threading.Lock()

    def complete(body):
        p = str(body.get("prompt") or "")
        sch = p.split("JSON_SCHEMA:\n", 1)[1].split("\nEND_JSON_SCHEMA", 1)[0] if "JSON_SCHEMA:\n" in p else ""
        kind = "editor" if all(k in sch for k in EDITOR_SCHEMA_KEYS) else \
            "room" if ('"why_it_fits"' in sch or '"ranking"' in sch) else "other"
        with lock:
            sizes.setdefault(kind, []).append(len(p))
            sizes.setdefault("all", []).append(len(p))
            if kind == "editor":
                sizes.setdefault("editor_parts", []).append(_parts(p))
        return orig(body)
    b.complete = complete


def _parts(p: str) -> dict:
    """One typed prompt split: the instructions (system words + task + JSON_SCHEMA + answer rules), the text under
    review (the chapter) and the rest (the context and the protected facts)."""
    try:
        head, rest = p.split("Project context package (JSON):\n", 1)
        pkg, tail = rest.split("\n\nJSON_SCHEMA:", 1)
        text_chars = prompt_budget.size((json.loads(pkg).get("context") or {}).get("chapter_text") or "")
        return {"total": len(p), "instructions": len(head) + len(tail), "text": text_chars,
                "rest": len(pkg) - text_chars}
    except (ValueError, IndexError):
        return {"total": len(p), "instructions": 0, "text": 0, "rest": len(p)}


def _editor_texts_whole(h: Harness) -> tuple[int, int]:
    """(editor contexts seen, of those whose chapter text was cut) — the text under review is never cut."""
    rows = h.chaos.prompts.get("craft") or []
    cut = sum(1 for _s, c in rows if str(c.get("chapter_text") or "").endswith(prompt_budget.ELLIPSIS))
    return len(rows), cut


# ================================================================================================ part 12
@SEC.stress("12", "a", "a ≈ 57 000-character editor prompt (a real-size chapter and Book Bible): its size after the "
            "fix", likely=LIKELY, time_limit=300)
def r12_a(h: Harness) -> Outcome:
    before: dict = {}
    real_app(h)
    real_size(h)
    tap_prompts(h, before)
    res0 = author_loop(h, {"fit_prompts": False})   # the old prompts (the run setting switched off) ...
    after: dict = {}
    before_n = {k: len(v) for k, v in before.items()}
    h.chaos.prompts.pop("craft", None)
    res = author_loop(h)                            # ... and the same book again with the fix on (the default)
    for k, v in list(before.items()):
        after[k] = v[before_n.get(k, 0):]
        before[k] = v[:before_n.get(k, 0)]
    seen, cut = _editor_texts_whole(h)
    o = h.outcome()
    b_max, a_max = max(before.get("editor") or [0]), max(after.get("editor") or [0])
    r_max = max(after.get("room") or [0])
    bp = max(before.get("editor_parts") or [{"total": 0}], key=lambda x: x["total"])
    ap = max(after.get("editor_parts") or [{"total": 0}], key=lambda x: x["total"])
    budget = prompt_budget.STEPS["editor"]["context"]
    o.happened = (f"With the fix off the editor's prompts were up to {b_max:,} characters (the log's ≈ 57 000); "
                  f"with it on up to {a_max:,} ({(1 - a_max / b_max) * 100 if b_max else 0:.0f} % shorter). "
                  f"The chapter text was whole in {seen - cut} of {seen} editor prompt(s); the biggest prompt of any "
                  f"kind was {max(after.get('all') or [0]):,} characters"
                  + (f"; the writers' room's {r_max:,}" if r_max else "") + ". "
                  f"Of the longest editor prompt, before → after: the chapter {bp.get('text', 0):,} → "
                  f"{ap.get('text', 0):,} (never cut), the editor's instructions and answer schema "
                  f"{bp.get('instructions', 0):,} → {ap.get('instructions', 0):,} (never cut), the Book Bible context "
                  f"and protected facts {bp.get('rest', 0):,} → {ap.get('rest', 0):,} (budget {budget:,} + what the "
                  "step's rules point at).")
    o.notes.append(f"The book with the fix off: status {res0.get('status')}, {len(res0.get('stops') or [])} stop(s).")
    if not b_max or b_max < 50000:
        o.risks.append(f"the real-size book did not give a long editor prompt (only {b_max:,} characters): the "
                       "scenario measures nothing")
    if ap.get("rest", 0) > budget + 6000 or a_max >= b_max:
        o.risks.append(f"the editor's context is still {ap.get('rest', 0):,} characters after the fix (budget "
                       f"{budget:,})")
    if cut:
        o.issues.append(f"the chapter under review was cut in {cut} editor prompt(s)")
    return grade(h, o, res, others_worked=False)


def _silent(kinds, step=None, body=None, label=""):
    def fn(h: Harness) -> Outcome:
        b = real_app(h)
        b.probe_fails.add("chatgpt")  # silent on its check-ins too: it stays held down (deterministic timing)
        h.chaos.add(Rule(timeout(), kinds=kinds, step=step, slots="AI-2"))
        res = author_loop(h, body)
        o = h.outcome()
        waited = _clock(h)
        o.happened = (f"ChatGPT was silent on every {label} call (typed, no answer); Claude and Gemini worked. "
                      f"{b.outcomes('TIMEOUT')} TIMEOUT(s), ≈ {mins(waited)} lost in all (≈ 19.9 min per silent call "
                      f"before the fix: the whole 895 s + the 300 s late window); "
                      + (f"{len(res['stops'])} stop(s)" if res["stops"] else "no stop")
                      + f"; the {label} calls were answered by " + (", ".join(answered_by(h, kinds, step)) or "nobody")
                      + ".")
        per = waited / max(1, b.outcomes("TIMEOUT"))
        if per > prompt_budget.worst_wait_s(60000) + 30:
            o.risks.append(f"each silent {label} call still costs ≈ {mins(per)} (the fix aims at ≈ "
                           f"{mins(prompt_budget.worst_wait_s(30000))}–{mins(prompt_budget.worst_wait_s(60000))})")
        o.notes.append(f"Per silent call ≈ {mins(per)} (a deadline of ≈ {prompt_budget.QUICK_MIN_S:.0f}–"
                       f"{prompt_budget.QUICK_MAX_S:.0f} s scaled with the prompt + a {prompt_budget.QUICK_LATE_S:.0f} s "
                       "late window, only while another AI can take the call).")
        return grade(h, o, res, others_worked=True, kinds=kinds, step=step)
    return fn


SEC.stress("12", "b", "ChatGPT silent on every editor call (an optional step): minutes lost", likely=LIKELY,
           time_limit=240)(_silent("craft", label="editor"))
SEC.stress("12", "c", "ChatGPT silent in the writers' room (an optional step): minutes lost", likely=LIKELY,
           time_limit=240)(_silent("generic", ("plot", "chapters"), {"writers_room": True}, "writers' room"))
SEC.stress("12", "d", "ChatGPT silent on every planned-to-page check: minutes lost", likely=LIKELY,
           time_limit=240)(_silent("planned", label="planned-to-page check"))


@SEC.stress("12", "e", "every AI refuses an editor prompt over 30 000 characters (“I can't help with that”)",
            likely=LIKELY, time_limit=300)
def r12_e(h: Harness) -> Outcome:
    real_app(h)
    real_size(h)
    limit = 30000
    h.chaos.add(Rule(text(RawText("I can't help with that.")), kinds="craft",
                     when=lambda c: len(json.dumps(c.ctx, ensure_ascii=False)) > limit))
    res = author_loop(h)
    o = h.outcome()
    refused = sum(1 for t in h.chaos.trace if t[1] == "craft" and t[4])
    answered = sum(1 for t in h.chaos.trace if t[1] == "craft" and not t[4])
    o.happened = (f"Every AI refused the editor's prompt while its context was over {limit:,} characters: "
                  f"{refused} refusal(s), then {answered} editor answer(s) to the shorter prompt"
                  + (f"; {len(res['stops'])} stop(s)" if res["stops"] else "; no stop") + ".")
    if not answered:
        o.risks.append("the editor never read a chapter: a refusal of a very long prompt was not asked again shorter")
    return grade(h, o, res, others_worked=False)
