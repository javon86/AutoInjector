"""🔢 Running tallies: the counts a story sets up, chapter by chapter, and arithmetic that does not add up (no AI).

Why: in "Scionwood" a reader questioned a running count across chapters (sixteen cuttings = eight lost + five burned +
three left, and one split that went in the bin) and food that was lost but was still eaten later. Nothing in Akọwe
followed counts from one chapter to the next: the story ledger keeps "numbers that matter" (money, prices,
distances), not the running count of what people carry, how many are left, or what was lost.

This module is pure logic plus storage (the AI part, the fixes and the run hook are in craft_check.py):

* ``counts_in(text)`` — every "number + thing" the text states ("sixteen cuttings", "3 days", "twelve shillings"),
  with the sentence it is in; number words up to the hundreds ("twenty-three", "a dozen") are read like digits;
* ``arithmetic(text)`` — inside one paragraph, a total followed by its parts ("Of the sixteen cuttings, eight were
  lost, five burned and two are left"): when a part is "what is left" the parts must add up to the total; without
  one they must not add up to more;
* ``lost_items(text)`` / ``used_after_lost(...)`` — a supply the page says is lost, ruined or gone ("the oats were
  swept away") and a later sentence that eats, burns, spends or uses it again with no word of it found or bought;
* ``count_went_up(...)`` — a thing whose last count was "N left" and that a later chapter has more of, with no word
  of more being found, bought or made;
* ``chapter_entry`` / ``save_chapter`` / ``running`` — what each approved chapter established, stored per book
  (setting ``tallies:<project>:<branch>``), and the "running tallies" block of the next chapter's writing brief
  (``writer_brief``, bounded to ``BRIEF_CHARS``): the counts so far, what is lost, and what did not add up.

Everything here is a candidate: only the AI check of craft_check.py confirms a problem before anything is changed.
Never raises into the caller; logs carry counts only (never the book's text). English only.
"""
from __future__ import annotations

import json
import logging
import re
import threading
from datetime import datetime, timezone

log = logging.getLogger("akowe.tallies")

KEY = "tallies:{pid}:{branch}"
BRIEF_CHARS = 1100        # characters of JSON for the block in one chapter's writing brief
MAX_COUNTS = 24           # counts kept per chapter
MAX_LINES = 10            # tally lines in the brief
QUOTE_MAX = 300
_LOCK = threading.RLock()

UNITS = {"zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
         "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15,
         "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19}
TENS = {"twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60, "seventy": 70, "eighty": 80,
        "ninety": 90}
_WORDNUM = (r"(?:" + "|".join(sorted(TENS, key=len, reverse=True)) + r")(?:[-\s](?:"
            + "|".join(k for k in UNITS if UNITS[k] and UNITS[k] < 10) + r"))?|"
            + "|".join(sorted(UNITS, key=len, reverse=True)))
NUM = (r"(?:half\s+a\s+dozen|a\s+dozen|(?:a|one|two|three|four|five|six|seven|eight|nine)\s+hundred(?:\s+and\s+(?:"
       + _WORDNUM + r"))?|" + _WORDNUM + r"|\d{1,3}(?:,\d{3})+|\d{1,6})")
_NUM_RX = re.compile(r"(?<![\w-])(" + NUM + r")(?![\w-])", re.I)

# words after a number that are not the thing counted
STOP = frozenset("""of the a an and or but more less than times time ways way things thing words word years year
ago minutes minute seconds second o'clock oclock am pm percent per cent inches inch feet foot yards yard miles mile
metres meters metre meter degrees degree in on at to by for from with as that this those these them they he she it
we you i was were is are be been had have has do did does could would should will can may might must not no yes
too very so such then there here what which who whom whose where when why how all both each every either neither
other others another same own few many much most some any none nothing another's again""".split())
# what a part of a total is (a total "of the sixteen", then "eight lost …, three left")
REMAIN = frozenset("left remained remaining remain survived survive kept saved still alive living rest".split())
LOSS = frozenset("""lost burned burnt dead died gone ruined rotted rotten stolen spoiled spoilt eaten used sold broken
drowned missing split wasted taken dropped cracked failed withered dried killed binned thrown discarded broke
smashed shattered fled deserted escaped sank""".split())
_LINK = (r"(?:(?:of\s+(?:them|those|these|it|the\s+\w+)|were|was|are|is|had|have|has|been|got|went|lay|stood|"
         r"were\s+already|had\s+been)\s+){0,3}")
_PART_RX = re.compile(r"(?<![\w-])(" + NUM + r")\s+(?:([a-z][a-z'’-]{2,})\s+)?" + _LINK + r"(" + "|".join(
    sorted(REMAIN | LOSS, key=len, reverse=True)) + r")\b", re.I)
_REST_RX = re.compile(r"\bthe\s+(?:other|remaining|last)\s+(" + NUM + r")\b", re.I)
SUPPLIES = frozenset("""food oats oat bread flour rations ration supplies provisions water grain meat cheese salt
matches match oil candles candle rope money coins coin purse ammunition powder fuel firewood wood medicine map knife
biscuits biscuit apples apple potatoes potato rice beans flask wine ale milk eggs egg fish jerky porridge seeds seed
cuttings cutting lamp torch tinder""".split())
_LOST_RX = re.compile(r"\b(lost|ruined|spoiled|spoilt|gone|swept\s+away|washed\s+away|stolen|burned|burnt|drowned|"
                      r"spilled|spilt|abandoned|left\s+behind|rotted)\b", re.I)
USE = frozenset("""ate eat eating eats cooked cook cooking boiled boil porridge chewed chew shared share fed feed drank
drink drinking poured pour lit light lighting spent spend paid pay handed sliced slice baked bake planted plant
used using""".split())
REGAIN = frozenset("""found find bought buy buying traded trade gathered gather picked fresh new more another refilled
refill restocked caught borrowed begged given gave replaced replacement saved salvaged recovered""".split())
GAIN = REGAIN | frozenset("made grew grown added struck rooted took".split())
ADJ = frozenset("""small big large old new young fresh green dry good whole tiny little long short heavy full empty
spare extra last first other remaining good bad wet sound healthy sickly thin fat brown black white red grey gray
silver gold copper iron wooden clay glass stone""".split())


def _thing_word(w: str | None) -> bool:
    if not w:
        return False
    lw = w.lower()
    return lw not in STOP and lw not in REMAIN and lw not in LOSS and lw not in ADJ and noun_key(lw) not in STOP \
        and lw not in ("dozen", "hundred") and not lw.endswith("ly")


_SENT_RX = re.compile(r"[^.!?\n]+[.!?]+[\"”’']?|[^.!?\n]+$")


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _clip(v, n: int = 200) -> str:
    s = " ".join(str(v or "").split())
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


# ====================================================================== numbers
def value(word: str) -> int | None:
    """The value of a number as written ("16", "sixteen", "twenty-three", "a dozen", "two hundred and five")."""
    w = " ".join(str(word or "").lower().replace("-", " ").split())
    if not w:
        return None
    if re.fullmatch(r"\d{1,3}(?:,\d{3})+|\d{1,6}", w):
        return int(w.replace(",", ""))
    if w == "a dozen":
        return 12
    if w == "half a dozen":
        return 6
    m = re.fullmatch(r"(a|\w+) hundred(?: and (.+))?", w)
    if m:
        head = 1 if m.group(1) == "a" else UNITS.get(m.group(1))
        tail = value(m.group(2)) if m.group(2) else 0
        return None if head is None or tail is None else head * 100 + tail
    parts = w.split()
    if len(parts) == 1:
        return UNITS.get(w, TENS.get(w))
    if len(parts) == 2 and parts[0] in TENS and parts[1] in UNITS and 0 < UNITS[parts[1]] < 10:
        return TENS[parts[0]] + UNITS[parts[1]]
    return None


def noun_key(word: str) -> str:
    """A counted thing in a comparable form: lower case, no possessive, singular ("cuttings" → "cutting")."""
    w = str(word or "").lower().replace("’", "'").strip("'-")
    w = re.sub(r"'s$", "", w)
    if len(w) > 4 and w.endswith("ies"):
        return w[:-3] + "y"
    if len(w) > 4 and w.endswith(("sses", "shes", "ches", "xes")):
        return w[:-2]
    if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
        return w[:-1]
    if w in ("men", "women", "children", "people", "geese", "mice", "teeth", "feet"):
        return {"men": "man", "women": "woman", "children": "child", "geese": "goose", "mice": "mouse",
                "teeth": "tooth", "feet": "foot"}.get(w, w)
    return w


def sentences(text: str) -> list[tuple[int, int, str]]:
    """(start, end, sentence) of every sentence of ``text`` (a heading line counts as one)."""
    return [(m.start(), m.end(), m.group(0)) for m in _SENT_RX.finditer(str(text or "")) if m.group(0).strip()]


def _sentence_at(sents, pos: int) -> str:
    for a, b, s in sents:
        if a <= pos < b:
            return s.strip()
    return ""


def _quote(s: str) -> str:
    s = s.strip()
    return s if len(s) <= QUOTE_MAX else s[:QUOTE_MAX].rsplit(" ", 1)[0]


def counts_in(text: str) -> list[dict]:
    """Every "number + thing" of the text: [{thing, key, value, quote, at}] in text order (≤ MAX_COUNTS * 4)."""
    text = str(text or "")
    sents = sentences(text)
    out = []
    for m in _NUM_RX.finditer(text):
        v = value(m.group(1))
        if v is None:
            continue
        rest = text[m.end():m.end() + 40]
        wm = re.match(r"\s+(?:([a-z][a-z'’-]{2,})\s+)?([a-z][a-z'’-]{2,})", rest, re.I)
        if not wm:
            continue
        w1, w2 = (wm.group(1), wm.group(2)) if wm.group(1) else (wm.group(2), None)
        thing = w2 if (w1.lower() in ADJ and w2 and _thing_word(w2)) else w1
        if not _thing_word(thing):
            continue
        out.append({"thing": thing.lower(), "key": noun_key(thing), "value": v,
                    "quote": _quote(_sentence_at(sents, m.start())), "at": m.start()})
    return out[: MAX_COUNTS * 4]


# ====================================================================== arithmetic inside a paragraph
def _paragraphs(text: str) -> list[tuple[int, str]]:
    out, pos = [], 0
    for part in re.split(r"(\n\s*\n)", str(text or "")):
        if part.strip() and not re.fullmatch(r"\n\s*\n", part):
            out.append((pos, part))
        pos += len(part)
    return out


def totals(text: str) -> list[dict]:
    """Inside each paragraph, a total and the parts that follow it ("Of the sixteen cuttings, eight were lost, five
    burned and two are left"): [{thing, key, total, parts: [(value, word)], sum, remainder, quote}] (one per
    paragraph, only when it has at least two parts)."""
    out = []
    for _p_at, par in _paragraphs(text):
        for c in counts_in(par):
            if c["value"] < 2:
                continue
            parts = []
            for m in _PART_RX.finditer(par, c["at"] + 1):
                own = m.group(2)
                if own and _thing_word(own) and noun_key(own) != c["key"]:
                    break  # a count of another thing: the parts of this total end here
                v = value(m.group(1))
                if v is not None:
                    parts.append((v, m.group(3).lower(), m.start()))
            for m in _REST_RX.finditer(par, c["at"] + 1):
                v = value(m.group(1))
                if v is not None and not any(abs(m.start() - x[2]) < 4 for x in parts):
                    parts.append((v, "rest", m.start()))
            parts = sorted((x for x in parts if x[0] < c["value"]), key=lambda x: x[2])
            if len(parts) < 2:
                continue
            rem = [v for v, w, _a in parts if w in REMAIN or w == "rest"]
            out.append({"thing": c["thing"], "key": c["key"], "total": c["value"],
                        "parts": [(v, w) for v, w, _a in parts], "sum": sum(x[0] for x in parts),
                        "remainder": rem[-1] if rem else None, "quote": c["quote"]})
            break  # one total per paragraph is enough to read
    return out


def arithmetic(text: str) -> list[dict]:
    """Totals and their parts that do not add up: [{kind: "sum", thing, key, total, parts, quote, detail}]. A part
    that says what is left means the parts must add up to the total exactly; otherwise they must not add up to more."""
    out = []
    for t in totals(text):
        bad = t["sum"] != t["total"] if t["remainder"] is not None else t["sum"] > t["total"]
        if bad:
            said = " + ".join(f"{v} {w}" for v, w in t["parts"])
            out.append({"kind": "sum", "thing": t["thing"], "key": t["key"], "total": t["total"], "parts": t["parts"],
                        "quote": t["quote"], "detail": f"{t['total']} {t['thing']} but {said} = {t['sum']}"})
    return out


# ====================================================================== lost, then used
def lost_items(text: str) -> list[dict]:
    """Supplies the text says are lost / ruined / gone: [{key, word, quote, at}] (only the SUPPLIES words)."""
    out, seen = [], set()
    for a, _b, s in sentences(text):
        if not _LOST_RX.search(s):
            continue
        if re.search(r"\b(?:almost|nearly|not|never|no longer)\s+(?:\w+\s+)?(?:lost|gone|ruined)\b", s, re.I):
            continue
        counted = {c["key"] for c in counts_in(s)}  # "eight of the cuttings were lost": a count, not all of them
        for w in re.findall(r"[A-Za-z]+", s):
            k = noun_key(w)
            if (k in SUPPLIES or w.lower() in SUPPLIES) and k not in counted:
                if k not in seen:
                    seen.add(k)
                    out.append({"key": k, "word": w.lower(), "quote": _quote(s), "at": a})
    return out


def used_after_lost(lost: list[dict], text: str, *, after: int = 0, gained: set | None = None) -> list[dict]:
    """Sentences of ``text`` (from ``after``) that use a lost supply again: [{key, quote, lost_quote, lost_in}].
    A sentence or an earlier one of the text that finds, buys or gets more of it again clears it."""
    out = []
    gained = set(gained or ())
    sents = [x for x in sentences(text) if x[0] >= after]
    for a, _b, s in sents:
        words = {w.lower() for w in re.findall(r"[A-Za-z]+", s)}
        keys = {noun_key(w) for w in words}
        if words & REGAIN:
            gained |= keys
        for it in lost:
            if it["key"] in gained or it["key"] not in keys or it.get("quote") == s.strip():
                continue
            if words & USE and not _LOST_RX.search(s):
                out.append({"key": it["key"], "quote": _quote(s), "lost_quote": it.get("quote"),
                            "lost_in": it.get("chapter")})
                gained.add(it["key"])  # one flag per lost supply is enough
    return out


# ====================================================================== the book so far
def chapter_entry(text: str, number: int, *, version: int | None = None, record_id: str | None = None) -> dict:
    """What one chapter establishes: its counts (deduplicated, the last of each thing kept in order), the supplies it
    loses, the "left" counts, and the no-AI arithmetic flags."""
    cs = counts_in(text)
    seen: dict = {}
    for c in cs:
        seen[(c["key"], c["value"])] = c
    counts = [{"thing": c["thing"], "key": c["key"], "value": c["value"], "quote": c["quote"]}
              for c in sorted(seen.values(), key=lambda x: x["at"])][:MAX_COUNTS]
    left = [{"key": t["key"], "thing": t["thing"], "value": t["remainder"]} for t in totals(text)
            if t["remainder"] is not None]
    for m in _PART_RX.finditer(text):
        if m.group(3).lower() in REMAIN and _thing_word(m.group(2)):
            v = value(m.group(1))
            if v is not None:
                left.append({"key": noun_key(m.group(2)), "thing": m.group(2).lower(), "value": v})
    gained = sorted({noun_key(w) for a, _b, s in sentences(text) for w in re.findall(r"[A-Za-z]+", s)
                     if set(x.lower() for x in re.findall(r"[A-Za-z]+", s)) & GAIN})
    return {"number": number, "version": version, "record_id": record_id, "counts": counts,
            "lost": [{k: x[k] for k in ("key", "word", "quote")} for x in lost_items(text)][:8],
            "left": left[:8], "gained": gained[:60], "sums": arithmetic(text)[:4], "at": _now()}


def _key(pid: str, branch: str) -> str:
    return KEY.format(pid=pid, branch=branch)


def get_all(store, pid: str, branch: str) -> dict:
    try:
        v = store.get_setting(_key(pid, branch))
        return v if isinstance(v, dict) else {}
    except Exception:  # noqa: BLE001
        log.exception("tallies: read")
        return {}


def save_chapter(store, pid: str, branch: str, chapter_id: str, entry: dict) -> None:
    try:
        with _LOCK:
            cur = get_all(store, pid, branch)
            cur[chapter_id] = entry
            store.set_setting(_key(pid, branch), cur)
    except Exception:  # noqa: BLE001
        log.exception("tallies: save")


def note_problems(store, pid: str, branch: str, chapter_id: str, problems: list[dict]) -> None:
    """The confirmed count problems of a chapter (kept with its entry for the later chapters' briefs)."""
    try:
        with _LOCK:
            cur = get_all(store, pid, branch)
            e = cur.get(chapter_id)
            if isinstance(e, dict):
                e["problems"] = [{k: p.get(k) for k in ("problem", "fix", "status")} for p in problems][:6]
                store.set_setting(_key(pid, branch), cur)
    except Exception:  # noqa: BLE001
        log.exception("tallies: problems")


def before(store, pid: str, branch: str, order: list[str], chapter_id: str) -> list[dict]:
    """The stored entries of the chapters before ``chapter_id`` (in book order), each with its chapter id."""
    cur = get_all(store, pid, branch)
    idx = order.index(chapter_id) if chapter_id in order else len(order)
    return [dict(cur[c], chapter_id=c) for c in order[:idx] if isinstance(cur.get(c), dict)]


def count_went_up(entries: list[dict], entry: dict) -> list[dict]:
    """A thing whose last "N left" count (an earlier chapter) is lower than a count of it in this chapter, with no
    word of more being found, bought or made in this chapter: [{key, before, now, quote, chapter}]."""
    last: dict = {}
    for e in entries:
        for x in e.get("left") or []:
            last[x["key"]] = (x["value"], e.get("number"))
    out = []
    gained = set(entry.get("gained") or [])
    for c in entry.get("counts") or []:
        k = c["key"]
        if k in last and c["value"] > last[k][0] and k not in gained:
            out.append({"key": k, "thing": c["thing"], "before": last[k][0], "now": c["value"], "quote": c["quote"],
                        "chapter": last[k][1]})
            last.pop(k)
    return out


def running(entries: list[dict]) -> dict:
    """{lines: ["cutting: 16 (chapter 1) → 3 left (chapter 2)"], lost: [...], problems: [...]} — the counts that
    matter so far: things counted more than once, a "left" count, a supply; the latest values last."""
    seq: dict = {}
    for e in entries:
        n = e.get("number")
        for c in e.get("counts") or []:
            seq.setdefault(c["key"], []).append((c["value"], n, ""))
        for x in e.get("left") or []:
            seq.setdefault(x["key"], []).append((x["value"], n, " left"))
    keep = []
    for k, vals in seq.items():
        uniq = []
        for v in vals:
            if not uniq or uniq[-1][:2] != v[:2] or uniq[-1][2] != v[2]:
                uniq.append(v)
        matters = len(uniq) > 1 or any(v[2] for v in uniq) or k in SUPPLIES or k in ("person", "man", "woman", "child",
                                                                                    "day", "hour", "coin", "shilling")
        if matters:
            keep.append((max(v[1] or 0 for v in uniq), k, uniq[-4:]))
    keep.sort(key=lambda x: -x[0])
    lines = [f"{k}: " + " → ".join(f"{v}{w} (chapter {n})" for v, n, w in vals) for _m, k, vals in keep[:MAX_LINES]]
    lost = []
    for e in entries:
        for x in e.get("lost") or []:
            if not any(x["key"] in (e2.get("gained") or []) for e2 in entries if (e2.get("number") or 0) >
                       (e.get("number") or 0)):
                lost.append(f"{x['word']}: lost in chapter {e.get('number')} — not on hand later unless the page "
                            "shows more found, bought or made")
    probs = []
    for e in entries:
        for p in e.get("problems") or []:
            if p.get("problem"):
                probs.append(f"chapter {e.get('number')}: {_clip(p['problem'], 140)}"
                             + (" (fixed)" if p.get("status") == "fixed" else ""))
    return {"lines": lines, "lost": lost[:6], "problems": probs[-4:]}


RULE = ("Running tallies (context.writing_brief.running_tallies): the counts the story has set up so far (things "
        "carried, people, supplies, days, money), what was lost, and counts that did not add up before. Keep every "
        "number consistent with them: a count only changes when the page shows why (used, lost, found, bought, "
        "made); parts must add up to their total; something lost or used up is not used again unless the page shows "
        "more found or bought.")


def writer_brief(store, pid: str, branch: str, outline: dict | None, chapter_id: str) -> dict | None:
    """The "running tallies" block of one chapter's writing brief (bounded; None when there is nothing yet)."""
    try:
        if not outline:
            return None
        from .book_path import BookPath  # noqa: PLC0415
        order = [c["chapter_id"] for c in BookPath.outline_chapters(None, outline)]
        r = running(before(store, pid, branch, order, chapter_id))
        out = {k: v for k, v in r.items() if v}
        if not out:
            return None
        while len(json.dumps(out, ensure_ascii=False)) > BRIEF_CHARS:
            k = next((k for k in ("problems", "lost", "lines") if len(out.get(k) or []) > 1), None)
            if k is None:
                break
            out[k].pop()
        return out
    except Exception:  # noqa: BLE001 - help for the writer, never a reason to fail a chapter
        log.exception("tallies: the writing brief")
        return None
