"""📏 Prompt budgets for the checker / optional steps (round 3, "long-prompt silences / refusals").

The 2026-11-29 run ("Scionwood") lost ≈ 60 min to ChatGPT timing out three times on the writers' room and the editor
(the whole 895 s + the late window each), and Gemini refused one review and errored on an editor call — all with
≈ 57 000-character prompts. Those prompts were mostly CONTEXT, not the text being judged: the editor got the chapter
plus up to 40 approved Book Bible records with their key facts, every protected fact twice (once in the package, once
inside its context), the voice cards twice (the cast list and the chapter brief), the world texture, the fact checks
and the pattern report; the consistency review got every record the draft depends on (up to 8 × 6 000 characters) and
the whole canon; the writers' room's ~14 000-character bound trimmed only four of its keys.

This module does three things, all deterministic and logged with numbers and codes only (never text):

* ``fit`` — a size budget per step: the context sent to the writers' room, the editor, the consistency review, the
  planned-to-page check and the scene-plan check is cut to what that step needs, the LEAST useful context first (a
  duplicate first, then the long lists and the long texts), never the text under review (``keep``) and never below
  a small floor per item (a list keeps its first items, a text its beginning). ``prompt size`` is logged for every
  AI call of those steps.
* ``deadline_s`` / ``late_cap_s`` — a deadline that fits a checker / optional step (≈ 4½–6 min, scaled with the
  prompt's size) and a short late-answer window, used only while another AI could take the call: a silent AI then
  costs minutes, and round 2's code moves the call to another working AI (assist ``_call_ai_once``). With one AI the
  normal 900 s deadline stays (nothing else could answer).
* ``smaller`` — a refusal or short error on a very long prompt is asked once more with a tighter budget (the same
  AI or another; assist ``_call_ai``).

Run setting ``fit_prompts`` (on by default): off keeps the old prompts and deadlines for that run's checker jobs.
"""
from __future__ import annotations

import contextvars
import copy
import json
import logging

log = logging.getLogger("akowe.prompt_budget")

# The part of the prompt around the context package (system words, JSON_SCHEMA framing and answer rules): measured on
# providers.AutoInjectorAdapter.build_prompt, rounded up.
FRAME_CHARS = 900
LONG_PROMPT = 30000           # a refusal / short error on a prompt at least this long is asked once more, smaller
RETRY_FACTOR = 0.5            # ... with this share of the step's context budget
STR_FLOOR = 160               # a long text is never cut below this many characters
LIST_FLOOR = 2                # a list keeps at least this many items (each shrunk)
ELLIPSIS = "…"

# job kind -> the step's budget. ``context``: characters for everything EXCEPT ``keep`` (the text under review and
# what the step's own rules point at); ``order``: what goes first (least useful first; dotted paths reach inside a
# dict); anything else not kept is trimmed after those, largest first; ``drop``: may go entirely when the floors are
# not enough. ``quick``: a checker / optional step that gets the short deadline when another AI can take the call.
# ``protected_max``: a step that only JUDGES (it writes nothing the protected facts could be broken in) gets at most
# this many of the book's protected facts in the package (the first ones; the consistency review keeps them all).
STEPS: dict[str, dict] = {
    "writers_room": {
        "context": 12000, "quick": True, "protected_max": 0,
        "keep": ("pitches", "brief.book_profile", "brief.character_mode", "brief.premise", "brief.question",
                 "brief.this_character.name"),
        "order": ("already_pitched", "brief.chapters", "brief.chapter_brief", "brief.characters", "brief.main_plot",
                  "brief.this_chapter.scene_cards", "brief.this_chapter", "brief.this_character", "brief.story_rules"),
        "drop": ("already_pitched", "brief.chapters", "brief.chapter_brief"),
    },
    "editor": {
        "context": 12000, "quick": True, "protected_max": 12,
        "keep": ("chapter_text", "draft_json", "outline", "must_fix", "akowe_in_chapter", "operation", "pov",
                 "book_profile", "fact_checks.note", "fact_checks.trade_card"),
        "order": ("protected_facts", "canon", "characters", "ai_sounding", "world_texture", "fact_checks",
                  "pattern_report", "scene_cards", "voice_cards", "story_rules", "narrator_style", "magic_rules"),
        "drop": ("protected_facts", "canon", "characters"),
    },
    "review": {
        "context": 26000, "quick": False,
        "keep": ("draft", "operation", "book_profile", "akowe_in_chapter", "character_mode", "magic_rules"),
        "order": ("depends_on", "continuity_note", "continuity", "story_map", "ending_brief", "canon"),
        "drop": (),
    },
    "planned_check": {
        "context": 8000, "quick": True, "protected_max": 0, "keep": ("chapter_text", "planned"), "order": (), "drop": (),
    },
    "scenes_check": {
        "context": 14000, "quick": True, "protected_max": 12,
        "keep": ("scene_cards", "chapter", "akowe_check", "writers_room"),
        "order": ("earlier_chapters", "world_texture", "characters", "code_sections", "world"),
        "drop": (),
    },
}
# job kinds that run the same step under another name
ALIASES = {"craft": "editor", "alongside": "review", "planned": "planned_check", "scene_review": "scenes_check"}

# the short deadline of a checker / optional step: BASE + PER_KCHAR s per 1 000 prompt characters, within the bounds
QUICK_BASE_S = 240.0
QUICK_PER_KCHAR_S = 2.0
QUICK_MIN_S = 270.0
QUICK_MAX_S = 360.0
QUICK_LATE_S = 60.0           # the late-answer window of such a call (the normal window is the bridge's, ≈ 300 s)

_late_cap: contextvars.ContextVar = contextvars.ContextVar("akowe_late_cap_s", default=None)
_min_call_s: contextvars.ContextVar = contextvars.ContextVar("akowe_min_call_s", default=None)


def size(v) -> int:
    try:
        return len(json.dumps(v, ensure_ascii=False, sort_keys=True))
    except (TypeError, ValueError):
        return len(str(v))


def step_of(kind) -> dict | None:
    k = str(kind or "")
    return STEPS.get(ALIASES.get(k, k))


def enabled(job) -> bool:
    """The run setting ``fit_prompts`` (default on); a job outside a run uses the default."""
    rs = getattr(job, "run_settings", None)
    return not (isinstance(rs, dict) and rs.get("fit_prompts") is False)


# ====================================================================== shrinking one value
def shrink(v, target: int):
    """A copy of ``v`` whose JSON is about ``target`` characters or less (never below the floors): a text keeps its
    beginning, a list its first items, a dict loses from its largest children first. Numbers, booleans and short
    texts (ids, codes) are never touched."""
    target = max(0, int(target))
    if isinstance(v, str):
        if len(v) + 2 <= target or len(v) <= STR_FLOOR:
            return v
        return v[:max(STR_FLOOR, target - 3)].rstrip() + ELLIPSIS
    if isinstance(v, list):
        if size(v) <= target or not v:
            return v
        out = list(v)
        while len(out) > LIST_FLOOR and size(out) > target:
            out.pop()
        if size(out) > target:
            each = max(STR_FLOOR, target // max(1, len(out)) - 2)
            out = [shrink(x, each) for x in out]
        return out
    if isinstance(v, dict):
        if size(v) <= target:
            return v
        out = dict(v)
        for _ in range(4 * len(out) + 4):
            cur = size(out)
            if cur <= target:
                break
            k = max(out, key=lambda key: size(out[key]))
            s = size(out[k])
            new = shrink(out[k], max(0, s - (cur - target)))
            if size(new) >= s:
                break  # the largest child is at its floor: nothing more to take here
            out[k] = new
        return out
    return v


# ====================================================================== paths inside the context
def _get(ctx: dict, path: str):
    cur = ctx
    for p in path.split("."):
        if not isinstance(cur, dict) or p not in cur:
            return None, False
        cur = cur[p]
    return cur, True


def _set(ctx: dict, path: str, value, *, drop: bool = False) -> None:
    parts = path.split(".")
    cur = ctx
    for p in parts[:-1]:
        nxt = cur.get(p)
        if not isinstance(nxt, dict):
            return
        nxt = dict(nxt)  # copy on write: the caller's context is never changed
        cur[p] = nxt
        cur = nxt
    if drop:
        cur.pop(parts[-1], None)
    else:
        cur[parts[-1]] = value


def _kept_size(ctx: dict, keep: tuple) -> int:
    return sum(size(v) for v, ok in (_get(ctx, p) for p in keep) if ok)


def _is_kept(path: str, keep: tuple) -> bool:
    """A path is kept when it, a parent or a child of it is in ``keep`` (a child: only its siblings may shrink)."""
    return any(path == k or path.startswith(k + ".") for k in keep)


def _has_kept_child(path: str, keep: tuple) -> bool:
    return any(k.startswith(path + ".") for k in keep)


def _trimmable(ctx: dict, keep: tuple, prefix: str = "") -> list[str]:
    """Every top-level (or, under a dict holding kept children, nested) path that may shrink, largest first."""
    out = []
    for k, v in ctx.items():
        p = f"{prefix}{k}"
        if _is_kept(p, keep):
            continue
        if _has_kept_child(p, keep) and isinstance(v, dict):
            out += _trimmable(v, keep, p + ".")
        else:
            out.append(p)
    return sorted(out, key=lambda p: -size(_get(ctx, p)[0]))


# ====================================================================== fitting one call
class Fit:
    """The result of ``fit``: the context / protected list to send and the numbers for the log."""

    __slots__ = ("kind", "context", "protected", "before", "after", "kept", "cut", "budget", "step")

    def __init__(self, kind, context, protected, before, after, kept, cut, budget, step):
        self.kind, self.context, self.protected = kind, context, protected
        self.before, self.after, self.kept, self.cut, self.budget, self.step = before, after, kept, cut, budget, step

    def numbers(self) -> dict:
        return {"kind": self.kind, "before": self.before, "after": self.after, "kept": self.kept,
                "budget": self.budget, "cut": list(self.cut)}


def prompt_chars(task: str, schema, context, protected) -> int:
    """About how long the typed prompt is (system words + task + package JSON + schema + the answer rules)."""
    return FRAME_CHARS + len(task or "") + size({"protected_facts": protected or [], "context": context or {}}) \
        + size(schema or {})


def _same_facts(a, b) -> bool:
    try:
        return bool(a) and all(x in b for x in a)
    except TypeError:
        return False


def fit(kind, task: str, schema, context: dict, protected: list | None, *, factor: float = 1.0) -> Fit:
    """Cut ``context`` (and, for a checker, a duplicated protected-facts list inside it) to the step's budget.
    Never raises: a problem returns the context unchanged. ``factor`` < 1 tightens the budget (the retry)."""
    protected = list(protected or [])
    spec = step_of(kind)
    if spec is None:  # not a budgeted step: nothing measured, nothing changed
        return Fit(str(kind or ""), context, protected, 0, 0, 0, (), None, None)
    before = prompt_chars(task, schema, context, protected)
    if not isinstance(context, dict):
        return Fit(str(kind or ""), context, protected, before, before, 0, (), None, None)
    try:
        ctx = copy.copy(context)
        keep = tuple(spec.get("keep") or ())
        cut: list[str] = []
        # 1. a duplicate first: the protected facts inside the context that the package carries already
        dup = ctx.get("protected_facts")
        if isinstance(dup, list) and protected and "protected_facts" not in keep and _same_facts(dup, protected):
            ctx.pop("protected_facts")
            cut.append("protected_facts")
        pm = spec.get("protected_max")
        if isinstance(pm, int) and len(protected) > pm:
            protected = protected[:pm]
            cut.append("@protected_facts")
        budget = max(1000, int(spec["context"] * factor))
        kept = _kept_size(ctx, keep)

        def rest() -> int:
            return size(ctx) - kept

        order = [p for p in spec.get("order") or () if _get(ctx, p)[1] and not _is_kept(p, keep)]
        # 2. least useful first, then everything else not kept (largest first): each shrinks by what is over
        for path in order + [p for p in _trimmable(ctx, keep) if p not in order]:
            over = rest() - budget
            if over <= 0:
                break
            val, ok = _get(ctx, path)
            if not ok:
                continue
            s = size(val)
            if _has_kept_child(path, keep) and isinstance(val, dict):
                continue  # its own children are listed separately
            new = shrink(val, max(0, s - over))
            if size(new) < s:
                _set(ctx, path, new)
                cut.append(path)
        # 3. still over: what may go entirely goes, in order
        for path in spec.get("drop") or ():
            if rest() <= budget:
                break
            if _get(ctx, path)[1]:
                _set(ctx, path, None, drop=True)
                if path not in cut:
                    cut.append(path)
        after = prompt_chars(task, schema, ctx, protected)
        return Fit(str(kind), ctx, protected, before, after, kept, tuple(dict.fromkeys(cut)), budget, spec)
    except Exception:  # noqa: BLE001 - a budget is a nicety; the call goes out as it was
        log.exception("prompt budget kind=%s", kind)
        return Fit(str(kind), context, protected, before, before, 0, (), None, None)


def log_size(f: Fit, op: str | None = None, why: str = "fit") -> None:
    """``prompt size`` in the log: numbers and context-key codes only (never text)."""
    log.info("prompt size kind=%s op=%s %s chars=%s->%s kept=%s budget=%s cut=%s", f.kind, op or "-", why, f.before,
             f.after, f.kept, f.budget if f.budget is not None else "-", ",".join(f.cut[:12]) or "-")


def smaller(f: Fit, exc, task: str, schema, original: dict) -> Fit | None:
    """The retry of ``f`` after a refusal or a short error: a tighter fit of the ORIGINAL context, or None when the
    prompt was not very long, the step has no budget, or the error is not one a shorter prompt could help."""
    if f.step is None or f.before < LONG_PROMPT and f.after < LONG_PROMPT:
        return None
    if not retryable(exc):
        return None
    g = fit(f.kind, task, schema, original, f.protected, factor=RETRY_FACTOR)
    if g.after >= f.after:
        return None  # nothing more to take: the same prompt again would not help
    return g


def retryable(exc) -> bool:
    """A refusal ("I can't help with that"), an answer that could not be used, or a page error from the AI site —
    never a timeout (that call moves to another AI), a busy / missing AI, a usage limit or a pause / cancel."""
    code = getattr(exc, "code", None)
    if getattr(exc, "usage_limited", False) or getattr(exc, "control", False):
        return False
    if code == "AI_DECLINED" or getattr(exc, "refusal", False):
        return True
    if code == "UPSTREAM_UNAVAILABLE":
        return getattr(exc, "site_state", None) in (None, "error", "unknown") and not getattr(exc, "reset_at", None)
    return bool(getattr(exc, "unusable", False) or getattr(exc, "try_other_ai", False))


# ====================================================================== the deadline of a checker / optional call
def quick(kind) -> bool:
    spec = step_of(kind)
    return bool(spec and spec.get("quick"))


def deadline_s(chars: int) -> float:
    """The deadline of a checker / optional call of ``chars`` prompt characters (≈ 4½–6 min)."""
    return max(QUICK_MIN_S, min(QUICK_MAX_S, QUICK_BASE_S + QUICK_PER_KCHAR_S * max(0, int(chars)) / 1000.0))


def worst_wait_s(chars: int) -> float:
    """What a silent AI costs such a call before it moves: its deadline + the short late window."""
    return deadline_s(chars) + QUICK_LATE_S


class quick_call:
    """``with quick_call(seconds):`` — inside, a web AI's late-answer window is at most ``QUICK_LATE_S`` and the
    providers' per-call floor is ``seconds`` (providers ``_post_collecting`` / ``call_deadline`` read these)."""

    def __init__(self, seconds: float | None):
        self.seconds = seconds
        self._t = None

    def __enter__(self):
        if self.seconds:
            self._t = (_late_cap.set(QUICK_LATE_S), _min_call_s.set(float(self.seconds)))
        return self

    def __exit__(self, *exc):
        if self._t:
            _late_cap.reset(self._t[0])
            _min_call_s.reset(self._t[1])
        return False


def late_cap_s() -> float | None:
    return _late_cap.get()


def min_call_s() -> float | None:
    return _min_call_s.get()
