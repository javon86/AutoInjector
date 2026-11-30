"""📜 Overdue payoffs and planned details not on the page: one targeted fix before the book is put together.

Why ("Scionwood"): the promise ledger said a payoff was "overdue" — due by the last chapter and never delivered — and
one planned detail was not on the page. Both were only listed: the planned-to-page check of a chapter had used its
fix rounds (or the chapter was approved without it), and the story-beat / ending fixes do not look at the ledger.

So after the last chapter and the ending check, before the book is put together (``run_pass``, run setting
``payoff_fix``, on; nothing when the run's planned-to-page check is switched off):

1. Akọwe lists what is still owed (no AI): each promise the ledger says is overdue (promise_ledger.status with the
   whole book written), with the chapter it is due in (its ``payoff_by`` chapter), and each required planned item the
   book-level planned check finds missing (planned.book), with its chapter.
2. For at most ``MAX_CHAPTERS`` chapters (the most owed first; never a chapter the author wrote, never one that is not
   approved): ONE targeted fix — the items as planned-to-page findings, each anchored at the sentence where it fits
   best (planned.findings_for) → the P5 rewrite machinery → the usual review and approval under the run consent
   (craft_check.fix_chapter) — then the chapter is **checked again**: the planned-to-page check of the approved
   version (one AI call for what is still unclear) is stored, so the ledger counts a payoff found on the page as paid.
3. What is still owed is listed for the author (⚠️ journal note, the ledger's report section).

Resume safe (``run["payoff_fix"]``); never holds up the book (an AI problem is a note); only a pause / cancel, or a
review decision the run leaves to the author, goes through. Journal lines carry codes and numbers only.
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone

from .errors import AkoweError

log = logging.getLogger("akowe.payoff_fix")

MAX_CHAPTERS = 3
SETTING = "payoff_fix"


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def enabled(run: dict) -> bool:
    return (run.get("settings") or {}).get(SETTING) is True


def owed(svc, run: dict) -> dict:
    """{chapter_id: {"number", "record_id", "items": [planned items still owed, each required]}} — no AI."""
    from . import planned as planned_mod  # noqa: PLC0415
    from . import promise_ledger  # noqa: PLC0415
    pid, branch = run["project_id"], run["branch_id"]
    bp = svc.bp(run)
    outline = bp.outline()
    chapters = bp.outline_chapters(outline) if outline else []
    out: dict = {}
    if not chapters:
        return out
    order = [c["chapter_id"] for c in chapters]
    stored = svc.store.get_setting(f"planned_checks:{pid}:{branch}") or {}

    def row(cid):
        _c, _l, appr = bp.chapter_prose(outline, cid)
        if not appr:
            return None
        if cid not in out:
            st = stored.get(f"{appr['record_id']}:{appr['version']}") or {}
            try:
                items = st.get("items") or planned_mod.check_text(_text(appr), planned_mod.planned_items(
                    bp, outline, cid))
            except AkoweError:
                items = []
            out[cid] = {"number": order.index(cid) + 1, "record_id": appr["record_id"], "version": appr["version"],
                        "items": [], "all": items}
        return out[cid]
    # 1. promises the ledger says are overdue: due in their payoff_by chapter (never past the last one)
    for r in promise_ledger.status(svc.store, pid, branch, outline, len(chapters)):
        if r.get("status") != "overdue":
            continue
        due = max(1, min(int(r.get("payoff_by") or len(chapters)), len(chapters)))
        x = row(order[due - 1])
        if x is None:
            continue
        have = next((i for i in x["all"] if i.get("promise") == r["id"] and i.get("kind") ==
                     promise_ledger.KIND_PAYOFF), None)
        it = dict(have or {"id": f"pay-{r['id']}", "kind": promise_ledger.KIND_PAYOFF, "promise": r["id"],
                           "label": f"{planned_mod.KIND_WORDS['promise_payoff']}: {r['payoff']}",
                           "text": r["payoff"], "words": planned_mod.keywords(r["payoff"]), "name": None},
                  required=True, status="missing" if not have or have.get("status") == "on_page" else have["status"],
                  overdue=True)
        if not any(i["id"] == it["id"] for i in x["items"]):
            x["items"].append(it)
    # 2. required planned items still missing (the book-level check of the newest approved texts)
    for cid in order:
        x = row(cid)
        if x is None:
            continue
        for i in x["all"]:
            if i.get("required") and i.get("status") != "on_page" and not any(j["id"] == i["id"] for j in x["items"]):
                x["items"].append(dict(i))
    return {cid: x for cid, x in out.items() if x["items"]}


def _text(rec: dict | None) -> str:
    return str(((rec or {}).get("data") or {}).get("text") or "")


def run_pass(svc, run: dict, st: dict) -> dict | None:
    """The fix of what is still owed (see the module text). Returns {line, rows} or None when nothing was owed."""
    if not enabled(run) or not svc._on(run, "planned"):  # noqa: SLF001 - the planned-to-page check switched off
        return None
    mem = run.setdefault("payoff_fix", {})
    if mem.get("done"):
        return mem.get("info")
    from . import craft_check  # noqa: PLC0415
    from . import planned as planned_mod  # noqa: PLC0415
    rows = mem.setdefault("rows", {})
    for cid, f in list(rows.items()):  # resumed while a fixed chapter waited for its review
        if (f.get("fix") or {}).get("status") == "applied":
            svc._review_until_approved(run, st, f["fix"]["record_id"], f"chapter {cid}", chapter_id=cid)  # noqa: SLF001
            f["fix"]["status"] = "reviewed"
            _recheck(svc, run, cid, f)
            svc.save(run)
    todo = owed(svc, run)
    if not todo and not rows:
        mem.update(done=True, info=None)
        return None
    es = svc._editor_settings(run)  # noqa: SLF001
    notes_only = bool(es.get("enabled") and int(es.get("rounds") or 0) == 0)
    ranked = sorted(todo.items(), key=lambda kv: (-sum(2 if i.get("overdue") else 1 for i in kv[1]["items"]),
                                                  kv[1]["number"]))
    for cid, x in ranked[:MAX_CHAPTERS]:
        if cid in rows:
            continue
        svc.check(run)
        row = rows.setdefault(cid, {"number": x["number"], "owed": len(x["items"]),
                                    "overdue": sum(1 for i in x["items"] if i.get("overdue")),
                                    "labels": [i["label"][:160] for i in x["items"]][:6]})
        try:
            bp = svc.bp(run)
            head = bp.rec(x["record_id"])
            approved = head and (head["lifecycle"] in ("APPROVED", "LOCKED") or head.get("approved_version") ==
                                 head["version"])
            if not approved:
                row["status"] = "not_approved"
                continue
            if not svc._ai_made(run, head):  # noqa: SLF001 - the author's own text is never changed
                row["status"] = "author_text"
                continue
            if notes_only:
                row["status"] = "notes_only"
                continue
            findings = planned_mod.findings_for(_text(head), x["items"])
            if not findings:
                row["status"] = "no_place"
                continue
            row["fix"] = {}
            svc.save(run)
            status, appr = craft_check.fix_chapter(
                svc, run, st, cid=cid, number=x["number"], rec=head, findings=findings, kind="payoff",
                message=f"The writer works what is still owed into chapter {x['number']} (a payoff that is due, a "
                        "planned detail)", code="PAYOFF_FIX", mem=row["fix"],
                why=f"to deliver {len(findings)} payoff(s) or planned detail(s) still owed")
            row["status"] = status
            if status in ("fixed", "not_kept"):
                _recheck(svc, run, cid, row, x["items"])
        except AkoweError as exc:
            if getattr(exc, "control", False):
                raise
            row.update(status="failed", code=exc.code)
            svc.event(run, "note", f"⚠️ What chapter {x['number']} still owes could not be worked in now ({exc.code}); "
                      "the book goes on", step="chapters", code="PAYOFF_FIX_FAILED")
        svc.save(run)
    left = owed(svc, run)
    still = sum(len(x["items"]) for x in left.values())
    overdue = sum(1 for x in left.values() for i in x["items"] if i.get("overdue"))
    fixed = sum(1 for r in rows.values() if r.get("status") == "fixed")
    info = {"line": f"📜 Before the book was put together: {sum(r.get('owed') or 0 for r in rows.values())} "
                    f"payoff(s) or planned detail(s) still owed in {len(rows)} chapter(s); {fixed} chapter(s) "
                    f"fixed and checked again; {still} still not on the page"
                    + (f" ({overdue} overdue payoff(s))" if overdue else ""),
            "still": still, "overdue": overdue, "rows": {k: dict(v) for k, v in rows.items()}, "at": _now()}
    if rows:
        svc.event(run, "note", info["line"] + "".join(
            f"; chapter {r['number']}: " + WORDS.get(r.get("status"), "not fixed") for r in rows.values()
            if r.get("status") != "fixed"), step="chapters", code="PAYOFF_STILL_OPEN" if still else "PAYOFF_FIXED")
    mem.update(done=True, info=info)
    svc.save(run)
    return info


WORDS = {"author_text": "your own text is never changed", "notes_only": "the editor is set to notes only",
         "not_approved": "it is not approved yet", "no_place": "no sentence to work it into",
         "unresolved": "the writer's change did not match the text", "refused": "the change was refused",
         "failed": "the writer could not answer", "not_kept": "the fix did not pass Akọwe's checks (the earlier "
         "text is used)"}


def _recheck(svc, run, cid: str, row: dict, items: list | None = None) -> None:
    """The approved chapter checked again: its planned-to-page check (stored for the approved version, so the
    promise ledger sees a payoff that is now on the page), plus the overdue payoffs that are not planned items of
    this chapter (one more AI read only for what is still unclear). Never raises (except a pause / cancel)."""
    from . import planned as planned_mod  # noqa: PLC0415
    pid, branch = run["project_id"], run["branch_id"]
    try:
        rid = row.get("fix", {}).get("record_id") or (svc.bp(run).rec(row.get("record_id") or "") or {}).get(
            "record_id")
        rec = svc.bp(run).rec(rid) if rid else None
        if rec is None:
            return
        checker = svc._review.planned  # noqa: SLF001
        stored = (svc.store.get_setting(f"planned_checks:{pid}:{branch}") or {}).get(f"{rid}:{rec['version']}")
        res = stored or checker.check(svc._sub_job(run, "planned_check", rid), rid)  # noqa: SLF001
        extra = [dict(i) for i in items or [] if i.get("overdue") and not any(j.get("promise") == i.get("promise")
                                                                              for j in res.get("items") or [])]
        if extra:
            text = _text(rec)
            checked = planned_mod.check_text(text, [dict(i, status=None) for i in extra])
            open_ = [i for i in checked if i["status"] != "on_page"]
            if open_:
                rv = svc._review  # noqa: SLF001
                job = svc._sub_job(run, "planned_check", rid)  # noqa: SLF001
                rv.plan_reviewer(job, rv.writer_of(pid, branch, rec))
                raw = rv.assist._call_ai(job, op_for_roles="C02", task=planned_mod.CHECK_TASK,  # noqa: SLF001
                                         schema=planned_mod.AI_SCHEMA, protected=[], context={
                                             "chapter_text": text[:planned_mod.MAX_TEXT_CHARS],
                                             "planned": [{"id": i["id"], "what": i["text"],
                                                          "kind": planned_mod.KIND_WORDS.get(i["kind"], i["kind"])}
                                                         for i in open_]})
                checked = planned_mod.apply_ai(checked, raw, text)
            res = dict(res, items=list(res.get("items") or []) + checked, at=_now(), payoff_recheck=True)
            res["counts"] = planned_mod.counts(res["items"])
            svc._review._put(f"planned_checks:{pid}:{branch}", f"{rid}:{rec['version']}", res)  # noqa: SLF001
        missing = [i for i in res.get("items") or [] if i.get("required") and i.get("status") != "on_page"]
        row.update(rechecked=True, missing_after=len(missing))
    except AkoweError as exc:
        if getattr(exc, "control", False):
            raise
        row.update(rechecked=False, recheck_error=exc.code)
    except Exception:  # noqa: BLE001
        log.exception("payoff fix: the check again")
        row.update(rechecked=False)
