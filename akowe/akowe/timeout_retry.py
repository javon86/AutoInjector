"""Round 2, batch 1 (1.5): a ⚡ run that stopped because an AI could not answer tries again on its own, with another AI.

The real night: the run stopped on a TIMEOUT while two other AIs worked and waited ~5 hours for the author (the 🗳
vote is off by default, and with it on the AI that could not answer was a voter). Now, when a run waits on a TIMEOUT
stop and Akọwe KNOWS the AI that timed out cannot answer (it is held down: its prompt was typed and nothing came even
after the late window, or AutoInjector said its reply cannot be read — slot_down.py), then after ``WAIT_MIN`` minutes:

* if another AI works (not one held down at the stop, not the one that failed), the run tries the step again by
  itself — like the author's 🔁 Try again — with the AIs that could not answer avoided by every job of the run while
  another works (``settings.avoid_slots``: the writer, the reviewers, the checks, the votes);
* at most ``MAX_PER_STEP`` times per step and error in a run, never when the author picked that AI for the book (the
  author's own choice), never for a paid API's timeout (it may have run: the author decides, as always);
* the alert stays readable: an event in the run window says what happened and why, and the run's notice says it was
  tried again on its own.

``tick`` runs from the stand-in clock (stand_in.tick, every 15 s), whatever the stand-in settings. Never raises.
Logs: run ids, slot ids and codes only.
"""
from __future__ import annotations

import logging
import time
from datetime import datetime

log = logging.getLogger("akowe.autobook")

WAIT_MIN = 3          # minutes after the stop (a short pause first: a site that just recovered gets its check-in)
MAX_PER_STEP = 2      # automatic retries per step and error code in one run
CODE = "TIMEOUT_RETRIED"


def _base(app):
    prov = app.engine.providers
    return getattr(prov, "_base", prov)


def dead_slots(app) -> list[str]:
    """The AI slots held down right now (they could not answer), for the stop's record. Never raises."""
    try:
        prov = _base(app)
        return [s["slot_id"] for s in prov.ai_slots() if prov._down_record(s) is not None]  # noqa: SLF001
    except Exception:  # noqa: BLE001
        log.debug("could not list the AIs that could not answer", exc_info=True)
        return []


def _at(prob: dict) -> float | None:
    try:
        return datetime.fromisoformat(str(prob.get("at")).replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        return None


def _names(prov, ids) -> str:
    from . import providers as providers_mod  # noqa: PLC0415
    out = []
    for s in prov.ai_slots():
        if s["slot_id"] in ids:
            nm = providers_mod.SITE_NAMES.get(s.get("site") or "", None) or providers_mod.ai_label(s) or s["slot_id"]
            out.append(nm)
    return " and ".join(out) if len(out) < 3 else ", ".join(out[:-1]) + " and " + out[-1]


def consider(app, run: dict, now: float) -> dict | None:
    """One waiting run: try its TIMEOUT step again with another AI when everything allows it (see the docstring)."""
    ab = app.autobook
    prob = run.get("problem") or {}
    if prob.get("code") != "TIMEOUT" or "retry" not in (prob.get("options") or []) or ab.alive(run["id"]):
        return None
    dead = [x for x in prob.get("dead_slots") or [] if isinstance(x, str)]
    if not dead:
        return None  # nothing says the AI cannot answer (e.g. a paid API's timeout): the author decides
    at = _at(prob)
    if at is None or now < at + 60 * WAIT_MIN:
        return None
    key = f"{prob.get('step') or run.get('current')}:TIMEOUT"
    done = run.setdefault("timeout_retries", {})
    if prob.get("auto_retry_key") == prob.get("at") or int(done.get(key) or 0) >= MAX_PER_STEP:
        return None
    settings = run.setdefault("settings", {})
    if settings.get("slot_id") and settings["slot_id"] in dead:
        return None  # the author picked that AI for this book: their choice, they decide
    prov = _base(app)
    avoid = set(dead)
    others = [s for s in prov.ai_slots() if s["slot_id"] not in avoid and s.get("healthy", True)
              and prov.site_state(s)["state"] not in ("repairing", "needs_user", "broken")
              and prov._down_record(s) is None]  # noqa: SLF001
    if not others:
        return None  # no other AI works right now: it keeps waiting (the next tick looks again)
    done[key] = int(done.get(key) or 0) + 1
    prob["auto_retry_key"] = prob.get("at")
    settings["avoid_slots"] = sorted(set(settings.get("avoid_slots") or []) | avoid)
    line = (f"⏱ {_names(prov, avoid) or 'The AI'} could not answer in time, so Akọwe tried this step again on its own "
            f"with {_names(prov, {s['slot_id'] for s in others})} (no need to wait for you); "
            f"{_names(prov, avoid) or 'that AI'} is left out while another AI works.")
    ab.event(run, "retry", line, code=CODE, step=prob.get("step"))
    run["notice"] = {"key": f"timeout-retry-{prob.get('at')}", "title": "Tried again on its own",
                     "body": line[:300], "at": prob.get("at")}
    log.info("make-a-book run %s: TIMEOUT stop tried again automatically (avoid %s)", run["id"], ",".join(sorted(avoid)))
    counts = run.setdefault("fix_counts", {})  # like 🔁 Try again: the AI gets new attempts at the step
    if prob.get("record_id"):
        counts[prob["record_id"]] = 0
    for k in [k for k in counts if str(k).startswith("redo:")]:
        counts[k] = 0
    ab.save(run)
    try:
        ab.resume(run["principal"], run["id"])
    except Exception as exc:  # noqa: BLE001 - e.g. another run works now: it waits for the author as before
        log.info("make-a-book run %s: automatic retry not possible (%s)", run["id"], getattr(exc, "code", "error"))
        return {"code": "TIMEOUT_RETRY_LATER"}
    return {"code": CODE}


def tick(app, now: float | None = None) -> list[dict]:
    """Every ⚡ run waiting on a TIMEOUT stop. Returns [{run_id, code}] for the tests. Never raises."""
    now = time.time() if now is None else float(now)
    out = []
    try:
        from . import stand_in  # noqa: PLC0415
        ab = app.autobook
        for j in app.jobstore.list(kind=ab.KIND, limit=40):
            run = ab.get(j["id"]) or j
            if not stand_in.waiting_on(run) or ab.alive(run["id"]):
                continue
            lock = stand_in._run_lock(run["id"])  # noqa: SLF001 - never at the same time as a vote on it
            if not lock.acquire(blocking=False):
                continue
            try:
                res = consider(app, run, now)
            finally:
                lock.release()
            if res:
                out.append(dict(res, run_id=run["id"]))
    except Exception:  # noqa: BLE001 - an automatic retry never breaks Akọwe
        log.exception("timeout retry tick failed")
    return out
