"""🧼 The clean-run score: how cleanly a Make-a-book run went (stops, fixes, repairs, waits, and — R-10-e — the AI calls
that timed out or failed, the calls that moved to another AI, the checks that were skipped and the time lost waiting),
for the book report and the log.

Built from the run's tally (``AutoBookService.event`` counts every journal line by kind and code, so a long run whose
journal was trimmed is still counted whole) and the run's ``costs`` (the AI calls of this run, counted here as they
end: ``track`` listens to ai_activity; ``collect`` adds them to the run before it is scored). An older run without a
tally falls back to its journal. Numbers only — never the book's text.
"""
from __future__ import annotations

import threading
import time

# what each counted thing costs out of 10 (a stop for the author costs most: that is what an unattended run is for)
COST = {"stops": 2.0, "restored": 1.0, "fix_failed": 0.5, "repairs": 0.25, "rewrites": 0.5, "fixes": 0.1,
        "waits": 0.05, "timeouts": 0.5, "failed_calls": 0.1, "failovers": 0.25, "skipped": 0.5}
LOST_COST_PER_HOUR = 1.0   # … plus this per hour lost on calls that failed and on waits for an AI …
LOST_COST_MAX = 3.0        # … at most this much in all


def _counts(run: dict) -> dict:
    tally = run.get("tally") if isinstance(run.get("tally"), dict) else None
    if tally is None:  # an older run: count its journal
        tally = {}
        for e in run.get("events") or []:
            for k in (f"kind:{e.get('kind')}", f"code:{e.get('code')}" if e.get("code") else None):
                if k:
                    tally[k] = tally.get(k, 0) + 1
            if e.get("kind") == "fix" and "write it again" in str(e.get("message") or ""):
                tally["rewrite"] = tally.get("rewrite", 0) + 1
    g = lambda k: int(tally.get(k) or 0)  # noqa: E731
    costs = run.get("costs") if isinstance(run.get("costs"), dict) else {}
    c = lambda k: int(costs.get(k) or 0)  # noqa: E731
    # a check or an optional step that did not run (its ⚠️ note ends in _FAILED: EDITOR_FAILED, PLANNED_CHECK_FAILED…)
    skipped = sum(int(v or 0) for k, v in tally.items() if k.startswith("code:") and k.endswith("_FAILED"))
    return {"stops": g("kind:problem"), "fixes": max(0, g("kind:fix") - g("rewrite")), "rewrites": g("rewrite"),
            "fix_failed": g("kind:fix_failed"), "repairs": g("kind:repair"), "restored": g("code:FIX_UNDONE"),
            "waits": g("kind:wait"), "resumes": g("kind:resume"), "timeouts": c("timeouts"),
            "failed_calls": c("failed"), "failovers": max(g("code:AI_MOVED"), int(run.get("failovers") or 0)),
            "skipped": skipped, "lost_s": int(float(costs.get("lost_s") or 0) + float(costs.get("wait_s") or 0))}


def _lost_words(s: int) -> str:
    return f"{s / 3600:.1f} h" if s >= 5400 else f"{round(s / 60)} min"


def score(run: dict | None) -> dict | None:
    """{score (0–10), clean (no stop, nothing put back, no timeout, no skipped check), counts, line} or None without
    a run."""
    if not isinstance(run, dict):
        return None
    c = _counts(run)
    lost = sum(COST[k] * c[k] for k in COST)
    lost += min(LOST_COST_MAX, LOST_COST_PER_HOUR * c["lost_s"] / 3600.0)
    s = max(0.0, round(10.0 - lost, 1))
    clean = c["stops"] == 0 and c["restored"] == 0 and c["timeouts"] == 0 and c["skipped"] == 0
    bits = [f"{c['stops']} stop{'s' if c['stops'] != 1 else ''} for you",
            f"{c['fixes']} AI fix{'es' if c['fixes'] != 1 else ''}"]
    if c["repairs"]:
        bits.append(f"{c['repairs']} repaired after Akọwe's checks")
    if c["restored"]:
        bits.append(f"{c['restored']} fix{'es' if c['restored'] != 1 else ''} undone")
    if c["rewrites"]:
        bits.append(f"{c['rewrites']} draft{'s' if c['rewrites'] != 1 else ''} written again")
    if c["fix_failed"]:
        bits.append(f"{c['fix_failed']} fix{'es' if c['fix_failed'] != 1 else ''} refused")
    if c["waits"]:
        bits.append(f"{c['waits']} wait{'s' if c['waits'] != 1 else ''} for an AI")
    if c["timeouts"]:
        bits.append(f"{c['timeouts']} AI answer{'s' if c['timeouts'] != 1 else ''} that never came (timed out)")
    if c["failed_calls"]:
        bits.append(f"{c['failed_calls']} AI call{'s' if c['failed_calls'] != 1 else ''} that failed")
    if c["failovers"]:
        bits.append(f"{c['failovers']} job{'s' if c['failovers'] != 1 else ''} moved to another AI")
    if c["skipped"]:
        bits.append(f"{c['skipped']} check{'s' if c['skipped'] != 1 else ''} skipped")
    if c["lost_s"] >= 60:
        bits.append(f"about {_lost_words(c['lost_s'])} lost waiting on AIs")
    line = f"🧼 Clean-run score: {s:g}/10 — " + ("a clean run: " if clean else "") + ", ".join(bits) + "."
    return {"score": s, "clean": clean, "counts": c, "line": line}


def log_line(run: dict) -> str:
    """The code-only line for akowe.log (numbers only, never the book's text)."""
    sc = score(run) or {}
    c = sc.get("counts") or {}
    return "clean-run run=%s score=%s clean=%s %s" % (run.get("id"), sc.get("score"), sc.get("clean"),
                                                     " ".join(f"{k}={v}" for k, v in sorted(c.items())))


# ====================================================================== the run's AI calls, as they end
class _Tracker:
    """Per run id: timeouts, failed calls and the seconds they took, and the seconds spent waiting for an AI. Fed by
    ai_activity (the providers' choke point); which run a call belongs to comes from what the code said it is doing
    (``ai_activity.current()["run_id"]``). Thread-safe; never raises into an AI call."""

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self._lock = threading.Lock()
        self._tl = threading.local()
        self._runs: dict[str, dict] = {}

    def __call__(self, kind: str, _slot, extra) -> None:
        from . import ai_activity  # noqa: PLC0415
        rid = ai_activity.current().get("run_id")
        now = self.clock()
        if kind == "start":
            self._end_wait(rid, now)
            self._tl.started = now
            return
        if kind == "wait":
            if extra:
                if getattr(self._tl, "wait_since", None) is None:
                    self._tl.wait_since = now
            else:
                self._end_wait(rid, now)
            return
        if kind != "end" or extra is None or not rid:
            return
        out = ai_activity.outcome_of(extra)
        if out not in ("timeout", "failed"):
            return  # a pause / cancel of the run is not the AI's trouble
        took = max(0.0, now - float(getattr(self._tl, "started", now) or now))
        with self._lock:
            r = self._runs.setdefault(rid, {"timeouts": 0, "failed": 0, "lost_s": 0.0, "wait_s": 0.0})
            r["timeouts" if out == "timeout" else "failed"] += 1
            r["lost_s"] += took

    def _end_wait(self, rid, now: float) -> None:
        since = getattr(self._tl, "wait_since", None)
        self._tl.wait_since = None
        if since is None or not rid:
            return
        with self._lock:
            r = self._runs.setdefault(rid, {"timeouts": 0, "failed": 0, "lost_s": 0.0, "wait_s": 0.0})
            r["wait_s"] += max(0.0, now - since)

    def take(self, run_id: str) -> dict:
        with self._lock:
            return self._runs.pop(run_id, None) or {}


TRACKER = _Tracker()
_ARMED = []


def track() -> None:
    """Start counting (once per process; the Make-a-book service calls it)."""
    if not _ARMED:
        from . import ai_activity  # noqa: PLC0415
        ai_activity.on_activity(TRACKER)
        _ARMED.append(True)


def collect(run: dict) -> dict:
    """Add the AI calls counted since the last collect to ``run["costs"]`` (kept with the run, so a resumed run keeps
    counting). Returns the run's costs. Never raises."""
    try:
        got = TRACKER.take(run.get("id"))
        cur = run.setdefault("costs", {})
        for k in ("timeouts", "failed"):
            cur[k] = int(cur.get(k) or 0) + int(got.get(k) or 0)
        for k in ("lost_s", "wait_s"):
            cur[k] = round(float(cur.get(k) or 0) + float(got.get(k) or 0), 1)
        return cur
    except Exception:  # noqa: BLE001 - numbers for a score: never a reason to stop
        return run.get("costs") or {}
