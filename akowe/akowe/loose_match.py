"""🔎 Find an AI's quote in the book's text when the two differ only in typography.

Web AIs answer in JSON and routinely write straight quotes and apostrophes where the book has typographic ones (’ “ ”),
a hyphen or two where the book has a dash (– —), a plain space for a no-break space, or one space where the book has a
line break. A byte-exact match then refuses every quote (the stress log: “0 cuts in all 3 chapters”). ``find`` matches
after normalising those differences and maps the hit back to the REAL span of the text, so whatever is changed is
always the book's own characters — never the AI's spelling of them.

Only typography is forgiven: letters, digits and the other punctuation must be the same. No AI, never raises.
"""
from __future__ import annotations

import re

# one character -> its plain form (the AI's usual spelling)
_FOLD = {"‘": "'", "’": "'", "‚": "'", "‛": "'", "′": "'", "ʼ": "'",
         "“": '"', "”": '"', "„": '"', "‟": '"', "″": '"', "«": '"', "»": '"',
         "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "―": "-", "−": "-",
         "…": "...", " ": " ", " ": " ", " ": " ", " ": " "}
_SPACE = re.compile(r"\s+")
_DASHES = re.compile(r"\s*-{1,3}\s*")


def _fold_chars(s: str) -> tuple[str, list[int]]:
    """The folded text and, for each folded character, the index of the original character it came from."""
    out: list[str] = []
    idx: list[int] = []
    for i, ch in enumerate(s):
        f = _FOLD.get(ch, ch)
        for c in f:
            out.append(c)
            idx.append(i)
    return "".join(out), idx


def normalise(s: str) -> str:
    """The comparable form of ``s``: typographic quotes, dashes and spaces made plain; runs of spaces, line breaks and
    the spaces around a dash collapsed."""
    folded, _ = _fold_chars(str(s or ""))
    folded = _DASHES.sub("-", folded)
    return _SPACE.sub(" ", folded).strip()


def _normalised_with_map(text: str) -> tuple[str, list[int]]:
    """``normalise(text)`` (without the strip) plus, per normalised character, its start index in ``text``."""
    folded, idx = _fold_chars(text)
    out: list[str] = []
    pos: list[int] = []
    i, n = 0, len(folded)
    while i < n:
        m = _DASHES.match(folded, i)
        if m and "-" in m.group(0):
            out.append("-")
            pos.append(idx[i + m.group(0).index("-")])
            i = m.end()
            continue
        if folded[i].isspace():
            j = i
            while j < n and folded[j].isspace():
                j += 1
            out.append(" ")
            pos.append(idx[i])
            i = j
            continue
        out.append(folded[i])
        pos.append(idx[i])
        i += 1
    return "".join(out), pos


def find_all(text: str, quote: str) -> list[tuple[int, int]]:
    """Every (start, end) span of ``text`` that equals ``quote`` after normalising (see the module text)."""
    text, quote = str(text or ""), str(quote or "")
    q = normalise(quote)
    if not q:
        return []
    norm, pos = _normalised_with_map(text)
    out: list[tuple[int, int]] = []
    start = 0
    while True:
        k = norm.find(q, start)
        if k < 0:
            break
        a = pos[k]
        last = pos[k + len(q) - 1]
        out.append((a, last + 1))  # a folded "..." from one "…" ends after that one character
        start = k + 1
    # the same original span can be reached twice through a multi-character fold: keep each once
    return sorted(set(out))


def find(text: str, quote: str, *, ignore_case: bool = False) -> tuple[str, int]:
    """(the real text of the one match, how many matches). The exact quote wins; else the normalised match (and with
    ``ignore_case`` one that differs in letter case too). A quote found 0 or 2+ times returns ("", count)."""
    text, quote = str(text or ""), str(quote or "")
    if not quote:
        return "", 0
    n = text.count(quote)
    if n == 1:
        return quote, 1
    if n > 1:
        return "", n
    spans = find_all(text, quote)
    if not spans and ignore_case and len(text.lower()) == len(text):
        spans = find_all(text.lower(), quote.lower())
    if len(spans) == 1:
        a, b = spans[0]
        return text[a:b], 1
    return "", len(spans)
