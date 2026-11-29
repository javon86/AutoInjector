"""Round 2, batch 1 (the "What the Ice Kept" night): an AI that cannot answer is held "down" until it proves it works.

The real run lost ~10 hours to one web AI whose replies could not be read: every call waited the whole timeout and the
late window, then the same AI was asked again, and at the next chapter it was asked first again (the failed-slot hold
was 15 s). This module keeps the facts that decide "this AI cannot answer right now" in one place:

* ``dead_timeout(exc, slot)`` — a web AI's TIMEOUT whose prompt WAS typed and whose late window is over
  (``late_expired`` / the re-join also timed out): nothing more will come for that prompt, so it counts like an AI
  that is down (1.1). A TIMEOUT before the prompt was typed (``typed: false``) is a busy site, not a dead one, and a
  paid API's TIMEOUT stays ambiguous (the author decides), as before.
* ``capture_stalled(body)`` — AutoInjector's early hand-back (agent b1d, desktop side): when the reply reader matches
  nothing on the page, the bridge answers the waiting request at once instead of letting it run to its deadline. The
  contract Akọwe accepts (any one of these marks the answer):

  - ``capture_stalled: true`` on the 504/503 body (the bridge's ``release(site, "capture_stalled")``), or
  - ``reason`` "capture_stalled" (also "capture-stalled", "stalled", "unreadable"), or
  - ``error`` or ``problem`` "CAPTURE_STALLED".

  Akọwe treats it like an AI that is down: UPSTREAM_UNAVAILABLE with the site state "repairing" and the problem
  CAPTURE_STALLED, the call moves to another working AI at once (no late-answer re-join, no same-AI retry) and the
  slot is held down. In ``/v1/health`` a site entry with ``state`` "repairing"/"broken" (problem CAPTURE_STALLED) or
  ``capture_stalled: true`` makes the slot unavailable while it lasts (providers.normalize_site_info).
* ``DownBook`` — which slots are held down (1.2, 1.6): after a dead timeout, a capture-stalled hand-back, or
  ``SEND_FAILS_DOWN`` calls in a row whose sends all failed (each already tried 3 times) while the bridge's health
  still reads ok. A held-down slot is not used while another AI that is not held down works (with one AI only, the
  work still waits and retries on it as before). It comes back when:

  - one of its calls answers (any job);
  - a check-in proves it works: the bridge's ``last_probe_ok_at`` is newer than the mark (the first time it went
    down), or a check-in Akọwe itself asked for (a run's start / resume) passed — a second failure soon after a
    check-in brought it back means a check-in alone is no proof any more;
  - the hold is over (``DOWN_HOLD_S``: 20 min the first time, 60 min after that), so it is tried again.

Logs: slot ids, codes and counts only.
"""
from __future__ import annotations

import logging
import threading
import time

log = logging.getLogger("akowe.providers")

DOWN_HOLD_S = (1200.0, 3600.0)   # by strike: the first time an AI goes down, then each time after that
STRIKE_FORGET_S = 2 * 3600.0     # a strike older than this is forgotten (the AI worked in between)
SEND_FAILS_DOWN = 2              # calls in a row whose sends all failed (the adapter tries each one 3 times)
STALL_REASONS = {"capture_stalled", "capture-stalled", "stalled", "unreadable"}
STALL_CODE = "CAPTURE_STALLED"


def capture_stalled(body) -> bool:
    """AutoInjector answered early because the reply on the page cannot be read (see the module docstring)."""
    if not isinstance(body, dict):
        return False
    if body.get("capture_stalled") is True:
        return True
    if str(body.get("reason") or "").strip().lower() in STALL_REASONS:
        return True
    return STALL_CODE in (str(body.get("error") or "").strip().upper(), str(body.get("problem") or "").strip().upper())


def dead_timeout(exc, slot: dict | None) -> bool:
    """A web AI's TIMEOUT after which nothing more will come for that prompt (typed, the late window over)."""
    if getattr(exc, "code", None) != "TIMEOUT" or (slot or {}).get("adapter_id") != "autoinjector":
        return False
    body = getattr(exc, "bridge_body", None) or {}
    if body.get("typed") is False:
        return False  # never typed: the site was busy with something else (asking again is safe and quick)
    return bool(body.get("late_expired") or getattr(exc, "late_collect_tried", False) or capture_stalled(body))


def send_failure(exc) -> bool:
    """The prompt could not be sent (the bridge said the pane is not available) while the site state read ok."""
    return (getattr(exc, "code", None) == "UPSTREAM_UNAVAILABLE" and not getattr(exc, "site_state", None)
            and not getattr(exc, "retry_after_s", None) and not getattr(exc, "declined", False))


class DownBook:
    """Thread-safe record of the slots held down (see the module docstring). ``hold`` (seconds, the failed-slot hold
    of SlotHealth) 0 switches it off — the tests and stress sections that retry a failed AI at once."""

    def __init__(self):
        self._lock = threading.Lock()
        self._down: dict[str, dict] = {}
        self._strikes: dict[str, tuple[int, float]] = {}   # slot -> (strikes, monotonic time of the last)
        self._send_fails: dict[str, int] = {}

    def mark(self, slot_id: str, code: str, problem: str | None = None) -> dict:
        now = time.monotonic()
        with self._lock:
            n, last = self._strikes.get(slot_id, (0, 0.0))
            n = 1 if not n or now - last > STRIKE_FORGET_S else n + 1
            self._strikes[slot_id] = (n, now)
            rec = {"at": now, "wall": time.time(), "code": code, "problem": problem, "strikes": n}
            self._down[slot_id] = rec
            self._send_fails.pop(slot_id, None)
        log.warning("AI slot %s held down (%s, strike %s)", slot_id, problem or code, n)
        return dict(rec)

    def get(self, slot_id: str, last_probe_ok_at: float | None = None) -> dict | None:
        """The down record of a slot, or None when it is not (or no longer) held down."""
        with self._lock:
            d = self._down.get(slot_id)
            if not d:
                return None
            hold = DOWN_HOLD_S[min(d["strikes"], len(DOWN_HOLD_S)) - 1]
            if time.monotonic() - d["at"] > hold:
                self._down.pop(slot_id, None)
                return None
            if d["strikes"] == 1 and isinstance(last_probe_ok_at, (int, float)) and last_probe_ok_at > d["wall"] + 1:
                self._down.pop(slot_id, None)  # a check-in after the failure proved it works
                log.info("AI slot %s back after a check-in", slot_id)
                return None
            return dict(d)

    def lift(self, slot_id: str) -> bool:
        """A check-in Akọwe asked for passed: not held down any more (its strikes are kept)."""
        with self._lock:
            return self._down.pop(slot_id, None) is not None

    def clear(self, slot_id: str) -> None:
        """One of its calls answered: everything is forgotten."""
        with self._lock:
            self._down.pop(slot_id, None)
            self._strikes.pop(slot_id, None)
            self._send_fails.pop(slot_id, None)

    def send_failed(self, slot_id: str) -> int:
        with self._lock:
            n = self._send_fails.get(slot_id, 0) + 1
            self._send_fails[slot_id] = n
            return n

    def ids(self) -> list[str]:
        with self._lock:
            return sorted(self._down)
