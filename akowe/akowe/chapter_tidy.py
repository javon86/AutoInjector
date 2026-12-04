"""🧹 Two copy mistakes an AI makes across chapters, fixed in the chapter before it is approved (no rewrite by an AI):

1. **A whole long sentence of an earlier chapter, word for word** (human_voice.sentence_repeats: at least
   ``SENTENCE_MIN_WORDS`` words, compared after normalising letter case, quotes, dashes and spaces). The copy in this
   chapter is cut, as a "repetition" cut through the cut pass's own checks (cut_pass.validate: never the heading or the
   last paragraph, never a planned item that is on the page, never dialogue that carries a plot fact). The earlier
   chapter is approved and stays as it is.
2. **A character named by a number** (number_names.py: “Crewman Two”). A name the cast sketch already renamed is
   swapped for its real name; a numbered name nobody named yet gets a real name in ONE AI answer (at most one per
   chapter); an ordinal stand-in (“the fifth of us”) or a name the AI could not replace is a ⚠️ note.

Both changes are applied together as one new version through the P5 machinery (``EditorService.apply`` with exact
replacements), then Akọwe's checks (VALIDATE) and the consistency reviewer (``review_one``) read it again: kept only
when both pass, else the earlier text is put back. Only for AI-made chapters (never the author's own text), once per
chapter version. Never holds up the book: any problem is a ⚠️ note (``CHAPTER_TIDY_FAILED``) and the chapter goes on
as it was; only a pause / cancel goes through. The journal says what was done (codes and counts; never book text in
the log).
"""
from __future__ import annotations

import logging
import re
from datetime import datetime, timezone

from .errors import AkoweError

log = logging.getLogger("akowe.chapter_tidy")

MAX_CUTS = 6       # repeated sentences cut in one chapter at most
SENTENCE_MAX = 900  # a sentence with a numbered name is replaced whole (editor.MAX_ORIGINAL leaves room)
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?…])[\"”’']?\s+|\n+")


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def repeated_sentences(text: str, earlier: list[dict]) -> list[str]:
    """The sentences of ``text`` (as written in it) that an earlier chapter already has word for word."""
    from . import human_voice as hv  # noqa: PLC0415
    from .prose_audit import paragraphs  # noqa: PLC0415
    by = {0: paragraphs(text)}
    for c in earlier:
        by[int(c.get("number") or 0) or -1 - len(by)] = paragraphs(str(c.get("text") or ""))
    out = []
    for _key, hits in hv.sentence_repeats(by).items():
        mine = [s for n, s in hits if n == 0]
        if mine and any(n != 0 for n, _s in hits) and mine[0] not in out:
            out.append(mine[0])
    return out[:MAX_CUTS]


def run_pass(svc, run: dict, st: dict, rid: str, label: str, chapter_id: str | None) -> dict:
    """⚡ The tidy pass of one chapter (see the module text). Returns the head revision. Never raises except a pause or
    cancel of the run."""
    bp = svc.bp(run)
    head = bp.rec(rid)
    try:
        if head is None or head.get("module_id") != "C02":
            return head
        mem = run.setdefault("tidy", {}).setdefault(rid, {"chapter_id": chapter_id, "label": label})
        if mem.get("done_version") == head["version"]:
            return head
        if not svc._ai_made(run, head):  # noqa: SLF001 - never the author's own text
            mem.update(done_version=head["version"], skipped="author")
            return head
        return _work(svc, run, st, bp, head, rid, label, chapter_id, mem)
    except Exception as exc:  # noqa: BLE001 - the tidy pass never holds up the book
        if getattr(exc, "control", False) or type(exc).__name__ in ("RunPaused", "RunCancelled", "Cancelled"):
            raise
        code = getattr(exc, "code", None) or type(exc).__name__
        log.info("chapter tidy: %s", code)
        svc.event(run, "note", f"⚠️ The check for copied sentences and numbered names in the {label} did not work "
                  f"({code}); the book goes on", code="CHAPTER_TIDY_FAILED", record_id=rid)
        cur = bp.rec(rid)
        (run.get("tidy") or {}).setdefault(rid, {})["done_version"] = (cur or {}).get("version")
        svc.save(run)
        return cur


def _work(svc, run, st, bp, head, rid, label, chapter_id, mem) -> dict:
    from . import cut_pass, human_voice as hv, number_names as nn, planned as planned_mod  # noqa: PLC0415
    from .fresh_names import numbers_checked  # noqa: PLC0415
    from .requests import candidate_payload  # noqa: PLC0415
    pid, branch = run["project_id"], run["branch_id"]
    text = str((head.get("data") or {}).get("text") or "")
    outline = bp.outline()
    earlier = hv.earlier_chapters(svc.store, pid, branch, outline, chapter_id) if outline and chapter_id else []
    # 1. whole sentences copied from an earlier chapter -> "repetition" cuts through the cut pass's own checks
    reps = repeated_sentences(text, earlier)
    cuts = []
    if reps:
        try:
            items = planned_mod.check_text(text, planned_mod.planned_items(bp, outline, chapter_id)) \
                if outline and chapter_id else []
        except AkoweError:
            items = []
        # (the repeat classifier's automatic "motif" label is not used here: a sentence of 12+ words copied word for
        # word is a copy, not a refrain — the shorter motif phrases of P30 are never long enough to be cut by this)
        cuts, refused = cut_pass.validate(text, {"cuts": [{"quote": q, "label": "repetition"} for q in reps]},
                                          planned_items=items, protect_last=False)
        if refused:
            mem["refused"] = dict(refused)
    # 2. characters named by a number -> their real names
    swaps: dict = {}
    left: list[str] = []
    if numbers_checked(run):
        found = nn.in_text(text)
        known = nn.mem(run)
        names_ = found["names"]
        swaps = {n: known[n] for n in names_ if known.get(n)}
        unknown = [n for n in names_ if n not in swaps]
        if unknown and not mem.get("asked"):
            mem["asked"] = True
            try:
                from .checkpoints import cast_names  # noqa: PLC0415
                others = cast_names(svc.store, pid, branch)
            except Exception:  # noqa: BLE001
                others = []
            try:
                got = nn.pairs_of(nn.ask(svc, run, unknown, others), unknown, {o.lower() for o in others})
            except Exception as exc:  # noqa: BLE001
                if getattr(exc, "control", False) or type(exc).__name__ in ("RunPaused", "RunCancelled", "Cancelled"):
                    raise
                got = {}
            known.update(got)
            swaps.update(got)
        left = [n for n in names_ if n not in swaps] + found["stand_ins"]
    if left:
        nn.note(svc, run, left, step=run.get("current"), record_id=rid,
                why=f" in the {label}" + ("" if all(n in found["stand_ins"] for n in left) else
                                          "; no real name could be found for it now"))
    if not cuts and not swaps:
        mem.update(done_version=head["version"])
        svc.save(run)
        return head
    # one new version with both changes, exactly replaced in the chapter's own text: the cuts first, then each
    # sentence with a numbered name (the replacements are applied in order, each on the text the one before left)
    new_items = [{"finding_id": c["id"], "original": c["original"], "replacement": c["replacement"], "ok": True,
                  "passage": c["original"], "dimension": "repetition", "why": "a sentence copied from an earlier "
                  "chapter"} for c in cuts]
    after_cuts = cut_pass.apply_cuts(text, cuts)
    seen: set = set()
    for piece in _SENTENCE_SPLIT.split(after_cuts):
        if piece in seen or not any(o in piece for o in swaps):
            continue
        seen.add(piece)
        new_piece = nn.swap(piece, swaps)
        if new_piece != piece and after_cuts.count(piece) == 1 and len(piece) <= SENTENCE_MAX:
            new_items.append({"finding_id": f"name-{len(new_items) + 1}", "original": piece,
                              "replacement": new_piece, "ok": True, "passage": piece, "dimension": "names",
                              "why": "a character named by a number"})
    if len(new_items) == len(cuts) and not cuts:
        mem.update(done_version=head["version"])
        svc.save(run)
        return head
    st["message"] = f"Tidying the {label}: copied sentences and numbered names"
    run["phase"] = st["message"]
    svc.save(run)
    rv = svc._review  # noqa: SLF001
    old = head
    res = rv.editor.apply(run["principal"], pid, branch, rid, head["version"], None, proposal={
        "record_id": rid, "version": head["version"], "items": new_items, "applied": len(new_items),
        "unresolved": 0, "keep": [], "slot": None, "at": _now()}, round_no=1, how="run")
    new = bp.rec(rid)
    if new["version"] == old["version"]:
        mem.update(done_version=old["version"])
        return old
    ok, why = False, None
    try:
        v = bp.dispatch(new["module_id"], "VALIDATE", base_ref=new["ref"], payload=candidate_payload(new["ref"], None))
        if v["status"] not in ("VALIDATED", "APPROVED"):
            why = "checks"
        else:
            r = rv.review_one(svc._sub_job(run, "review", rid), rid, auto=False)  # noqa: SLF001
            svc._note_review(run, st, label, r["review"])  # noqa: SLF001
            ok = r["review"]["verdict"] == "APPROVE"
            why = None if ok else f"review {r['review']['verdict']}"
    except Exception as exc:  # noqa: BLE001
        if getattr(exc, "control", False) or type(exc).__name__ in ("RunPaused", "RunCancelled", "Cancelled"):
            cut_pass._put_back(svc, run, rid, old)  # noqa: SLF001
            raise
        why = f"failed ({getattr(exc, 'code', None) or type(exc).__name__})"
    applied = {a.get("finding_id") for a in res.get("applied") or []}
    n_cut = sum(1 for c in cuts if c["id"] in applied)
    n_names = len(swaps) if any(str(a).startswith("name-") for a in applied) else 0
    if ok:
        svc._made(run, new["ref"])  # noqa: SLF001
        mem.update(done_version=new["version"], cut=n_cut, renamed=n_names, kept=True)
        bits = []
        if n_cut:
            bits.append(f"{n_cut} sentence(s) copied word for word from an earlier chapter cut")
        if n_names:
            bits.append(f"{n_names} character(s) named by number given their real name ("
                        + ", ".join(f"{o} → {n}" for o, n in list(swaps.items())[:3]) + ")")
        svc.event(run, "cut", f"🧹 The {label}: " + "; ".join(bits), code="CHAPTER_TIDY_KEPT", record_id=rid,
                  cut=n_cut, renamed=n_names)
        log.info("chapter tidy: cut=%d renamed=%d", n_cut, n_names)
        svc.save(run)
        return bp.rec(rid)
    cut_pass._put_back(svc, run, rid, old)  # noqa: SLF001
    mem.update(done_version=(bp.rec(rid) or {}).get("version"), kept=False, why=why)
    svc.event(run, "note", f"⚠️ The tidy-up of the {label} (copied sentences, numbered names) was not kept ({why}); "
              "the earlier text is used", code="CHAPTER_TIDY_NOT_KEPT", record_id=rid)
    svc.save(run)
    return bp.rec(rid)
