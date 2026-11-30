"""🔧 Technical realism: what a chapter's trade, procedure and number claims are checked against (no AI here).

Why: "technical realism" was the weakest whole-book score three books running (7.5 in "Scionwood"); the reviewers'
notes were about procedures and numbers (how a job is really done, in what order, how long it takes, how much of a
thing it needs). The 🔧 trade card (trade_card.py) already tells the writer and the editor how the trade is done, but
nothing checked the finished chapter's claims against it and the story's own rules, and the reviewers' realism notes
were only read by the end-of-book improve pass.

This module gathers, for one chapter, what the AI check in craft_check.py reads (pure logic, never raises):

* ``card_block`` — the trade card(s) the chapter shows (compact) and the passages whose words match one of the card's
  listed mistakes (trade_card.flags, no AI — candidates, never fixed without the AI's confirmation);
* ``rules_block`` — the story's world rules that matter for the chapter (story_rules.chapter_rules, bounded);
* ``reviewer_notes`` — what the AI reviewers and the editor said about this chapter's realism (its consistency
  reviews in ``ai_reviews:<project>:<branch>``, the editor's notes in ``craft_reviews:…``): routed to the check, which
  confirms each against the text with an exact quote;
* ``is_realism`` — does a note talk about realism (procedure, tools, technique, numbers, plausibility)?
* ``route_report`` — the whole-book reviewers' realism weaknesses (book_report) are queued for the final improve pass
  of the chapter they quote (improve_pass.queue), each with the trade card's right way when the card covers it.
"""
from __future__ import annotations

import logging
import re

log = logging.getLogger("akowe.realism")

CARD_CHARS = 1600
RULES_CHARS = 1200
NOTE_MAX = 300
MAX_NOTES = 6
WORDS = ("realis", "procedure", "technique", "tool", "implausib", "plausib", "accura", "inaccura", "how it is done",
         "how it's done", "the trade", "craft detail", "technical", "physics", "mechanic", "too fast", "too quickly",
         "would take", "takes longer", "not how", "wrong tool", "wrong order", "measure", "quantit", "the numbers",
         "the math", "the maths", "arithmetic", "doesn't add up", "does not add up", "wouldn't work",
         "would not work", "unrealistic", "graft", "rootstock")


def is_realism(text) -> bool:
    low = str(text or "").lower()
    return any(w in low for w in WORDS)


def _clip(v, n: int) -> str:
    s = " ".join(str(v or "").split())
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def card_block(store, pid: str, branch: str, text: str) -> dict:
    """{"trade_card": [...], "trade_flags": [{quote, wrong, right, craft}]} for a chapter that shows the trade (or
    whose words match a listed mistake); {} without a card."""
    try:
        from . import trade_card  # noqa: PLC0415
        cards = trade_card.cards_of(store, pid, branch)
        if not cards:
            return {}
        shown = [c for c in cards if trade_card._mentions(c, text)]  # noqa: SLF001
        flags = trade_card.flags(cards, text)
        if not shown and not flags:
            return {}
        use = shown or cards[:1]
        out = {"trade_card": [trade_card.compact(c, CARD_CHARS // len(use)) for c in use]}
        if flags:
            out["trade_flags"] = flags
        return out
    except Exception:  # noqa: BLE001
        log.exception("realism: the trade card")
        return {}


def rules_block(store, pid: str, branch: str, text: str) -> list[dict]:
    try:
        from . import story_rules  # noqa: PLC0415
        return story_rules.chapter_rules(story_rules.get_entry(store, pid, branch), text[:4000], limit=8,
                                         budget=RULES_CHARS)
    except Exception:  # noqa: BLE001
        log.exception("realism: the story rules")
        return []


def reviewer_notes(store, pid: str, branch: str, record_id: str) -> list[str]:
    """The realism notes of the AI reviewers (any version of this chapter) and of the editor, newest first."""
    out: list[str] = []
    try:
        rows = []
        reviews = store.get_setting(f"ai_reviews:{pid}:{branch}") or {}
        for k, r in reviews.items() if isinstance(reviews, dict) else []:
            if str(k).startswith(f"{record_id}:") and isinstance(r, dict):
                for x in list(r.get("reasons") or []) + list(r.get("suggested_changes") or []):
                    rows.append((r.get("at") or "", x if isinstance(x, str) else (x or {}).get("change") or
                                 (x or {}).get("text") or ""))
        crafts = store.get_setting(f"craft_reviews:{pid}:{branch}") or {}
        for k, c in crafts.items() if isinstance(crafts, dict) else []:
            if str(k).startswith(f"{record_id}:") and isinstance(c, dict):
                for f in c.get("findings") or []:
                    if isinstance(f, dict):
                        txt = " — ".join(x for x in (str(f.get("why") or ""), str(f.get("suggestion") or "")) if x)
                        if f.get("dimension") in ("trade_terms", "realism", "technical_realism") or is_realism(txt):
                            rows.append((c.get("at") or "", txt))
        rows.sort(key=lambda x: x[0], reverse=True)
        for _at, t in rows:
            t = _clip(t, NOTE_MAX)
            if t and is_realism(t) and t not in out:
                out.append(t)
    except Exception:  # noqa: BLE001
        log.exception("realism: the reviewers' notes")
    return out[:MAX_NOTES]


def _card_right(cards: list[dict], text: str) -> str:
    """The trade card's right way for a note: the listed mistake whose words the note shares most, else ''."""
    from .planned import keywords  # noqa: PLC0415
    ws = set(keywords(text))
    best, score = "", 0
    for c in cards:
        for m in c.get("mistakes") or []:
            s = len(ws & set(keywords(f"{m.get('wrong')} {' '.join(m.get('watch_words') or [])}")))
            if s > score:
                best, score = f"{m.get('right')} (trade card: {c.get('craft')})", s
    return best


def route_report(svc, run: dict) -> int:
    """🔧 The whole-book reviewers' realism weaknesses → the final improve pass of the chapter each one quotes
    (improve_pass.queue: the notes the pass weighs most). Only AI-made chapters; no AI call. Returns how many notes
    were queued. Never raises (except a pause / cancel of the run)."""
    try:
        if (run.get("settings") or {}).get("realism_check") is not True or run.get("realism_routed"):
            return 0
        rp = getattr(svc.app, "reports", None)
        rep = rp.latest(run["project_id"], run["branch_id"]) if rp else None
        if not rep:
            return 0
        from . import improve_pass, trade_card  # noqa: PLC0415
        from .book_path import BookPath  # noqa: PLC0415
        from .book_report import book_chapters  # noqa: PLC0415
        pid, branch = run["project_id"], run["branch_id"]
        bp = BookPath(svc.app.engine, run["principal"], pid, branch)
        chapters = book_chapters(bp)
        cards = trade_card.cards_of(svc.store, pid, branch)
        notes = []
        for r in rep.get("reviews") or []:
            for w in r.get("weaknesses") or []:
                if isinstance(w, dict) and is_realism(w.get("point")) and w.get("quote"):
                    notes.append(w)
        queued = 0
        norm = lambda s: re.sub(r"\s+", " ", str(s or "")).strip().lower()  # noqa: E731
        for w in notes[:MAX_NOTES]:
            q = norm(w["quote"]).strip("“”\"")
            ch = next((c for c in chapters if q and q in norm(c["text"])), None)
            if ch is None:
                continue
            rec = bp.rec(ch["record_id"], ch["version"])
            if rec is None or not svc._ai_made(run, rec):  # noqa: SLF001 - never the author's own text
                continue
            passage = next((s for s in re.split(r"(?<=[.!?])\s+", ch["text"]) if q[:60] in norm(s)), "")
            right = _card_right(cards, f"{w.get('point')} {w.get('quote')}")
            improve_pass.queue(svc.store, pid, branch, ch["chapter_id"], rec, [{
                "id": f"real{queued + 1}", "dimension": "technical_realism", "passage": passage,
                "why": f"Technical realism (a reviewer): {w.get('point')}",
                "suggestion": ("Make the procedure, tools and numbers right"
                               + (f": {right}" if right else " for the trade and the period")
                               + "; keep what happens.")}],
                "realism_notes")
            queued += 1
        run["realism_routed"] = {"queued": queued, "notes": len(notes)}
        if queued:
            svc.event(run, "note", f"🔧 {queued} technical-realism note(s) of the book's reviewers are kept for the "
                      "final improve pass", step="improve", code="REALISM_NOTES_QUEUED")
        return queued
    except Exception as exc:  # noqa: BLE001
        if getattr(exc, "control", False):
            raise
        log.exception("realism: the reviewers' notes for the improve pass")
        return 0
