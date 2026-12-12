"""Pure analysis functions (no network). Easy to test and reuse."""

from __future__ import annotations

import math
import re
from collections import Counter
from datetime import datetime, timezone
from statistics import median
from typing import Iterable

SHORTS_MAX_SECONDS = 180  # YouTube Shorts can be up to 3 minutes

_DURATION_RE = re.compile(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$")

STOPWORDS = set(
    """a an and are as at be but by for from has have how i in is it its my of on or so that the this to was
    what when where which who why will with you your we our they them he she his her vs not no do does did
    can just get got new full official video part ep episode 1 2 3 4 5 6 7 8 9 10 shorts short""".split()
)


def parse_iso_duration(value: str | None) -> int | None:
    """'PT1H2M3S' -> 3723 seconds. None for missing or live/unknown durations."""
    if not value:
        return None
    m = _DURATION_RE.match(value)
    if not m:
        return None
    d, h, mi, s = (int(x) if x else 0 for x in m.groups())
    return d * 86400 + h * 3600 + mi * 60 + s


def parse_time(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def age_days(published_at: str | None, now: datetime | None = None) -> float | None:
    ts = parse_time(published_at)
    if ts is None:
        return None
    now = now or datetime.now(timezone.utc)
    return max((now - ts).total_seconds() / 86400, 1 / 24)  # floor at one hour to avoid divide-by-zero


def per_day(total: int | None, published_at: str | None, now: datetime | None = None) -> float | None:
    days = age_days(published_at, now)
    if total is None or days is None:
        return None
    return round(total / days, 1)


def engagement_rate(video: dict) -> float | None:
    views = video.get("views")
    if not views:
        return None
    return round(100 * ((video.get("likes") or 0) + (video.get("comments") or 0)) / views, 2)


def video_format(video: dict) -> str:
    secs = parse_iso_duration(video.get("duration"))
    if secs is None:
        return "unknown"
    return "short" if secs <= SHORTS_MAX_SECONDS else "long"


def enrich_video(video: dict, now: datetime | None = None) -> dict:
    """Add derived metrics to a normalised video dict (returns a new dict)."""
    out = dict(video)
    out["age_days"] = round(age_days(video.get("published_at"), now) or 0, 1)
    out["views_per_day"] = per_day(video.get("views"), video.get("published_at"), now)
    out["engagement_pct"] = engagement_rate(video)
    out["format"] = video_format(video)
    out["duration_seconds"] = parse_iso_duration(video.get("duration"))
    return out


def channel_summary(channel: dict, videos: list[dict], now: datetime | None = None) -> dict:
    """Upload cadence and typical performance from a channel's recent uploads."""
    vids = [enrich_video(v, now) for v in videos]
    views = [v["views"] for v in vids if v.get("views") is not None]
    times = sorted(t for t in (parse_time(v.get("published_at")) for v in vids) if t)
    uploads_per_week = None
    if len(times) >= 2:
        span_days = max((times[-1] - times[0]).total_seconds() / 86400, 1)
        uploads_per_week = round((len(times) - 1) / span_days * 7, 2)
    fmt = Counter(v["format"] for v in vids)
    return {
        **channel,
        "channel_age_days": round(age_days(channel.get("created_at"), now) or 0, 1),
        "lifetime_views_per_day": per_day(channel.get("views"), channel.get("created_at"), now),
        "avg_views_per_video": round(channel["views"] / channel["videos"]) if channel.get("views") and channel.get("videos") else None,
        "recent_sample_size": len(vids),
        "recent_median_views": round(median(views)) if views else None,
        "recent_best_views": max(views) if views else None,
        "uploads_per_week": uploads_per_week,
        "recent_formats": dict(fmt),
        "last_upload_at": times[-1].isoformat() if times else None,
    }


def find_outliers(videos: list[dict], threshold: float = 3.0, min_age_days: float = 2.0,
                  now: datetime | None = None) -> list[dict]:
    """Videos whose views beat the channel's median by `threshold`x, compared within the same format.

    Shorts and long-form are compared separately because their view counts live on different scales.
    Videos younger than `min_age_days` are left out: they have not had time to settle.
    """
    enriched = [enrich_video(v, now) for v in videos if v.get("views") is not None]
    by_format: dict[str, list[dict]] = {}
    for v in enriched:
        by_format.setdefault(v["format"], []).append(v)

    results = []
    for fmt, group in by_format.items():
        mature = [v for v in group if v["age_days"] >= min_age_days]
        if len(mature) < 3:
            continue  # not enough baseline to call anything an outlier
        base = median(v["views"] for v in mature) or 1
        for v in mature:
            score = v["views"] / base
            if score >= threshold:
                results.append({**v, "outlier_score": round(score, 1), "baseline_median_views": round(base)})
    return sorted(results, key=lambda v: v["outlier_score"], reverse=True)


def _log_scale(x: float, lo: float, hi: float) -> float:
    """Map x onto 0..1 on a log scale between lo and hi."""
    if x <= lo:
        return 0.0
    if x >= hi:
        return 1.0
    return (math.log10(x) - math.log10(lo)) / (math.log10(hi) - math.log10(lo))


def keyword_scores(top_videos: list[dict], channels: dict[str, dict], now: datetime | None = None) -> dict:
    """Demand / competition / opportunity (0-100) for a keyword, from its top search results."""
    vids = [enrich_video(v, now) for v in top_videos if v.get("views") is not None]
    if not vids:
        return {"demand": 0, "competition": 0, "opportunity": 0, "note": "No results with view data."}

    vpd = [v["views_per_day"] or 0 for v in vids]
    med_vpd = median(vpd)
    subs = [channels.get(v["channel_id"], {}).get("subscribers") or 0 for v in vids]
    med_subs = median(subs)
    big_share = sum(1 for s in subs if s >= 1_000_000) / len(subs)
    # Small channels getting big views = the topic itself pulls viewers.
    small_wins = sum(
        1 for v, s in zip(vids, subs) if s and s < 100_000 and (v["views"] or 0) >= max(s, 1) * 2
    ) / len(vids)
    fresh_share = sum(1 for v in vids if v["age_days"] <= 180) / len(vids)

    demand = 100 * _log_scale(med_vpd, 10, 200_000)
    competition = 100 * (0.6 * _log_scale(med_subs, 1_000, 10_000_000) + 0.4 * big_share)
    opportunity = demand * 0.5 + (100 - competition) * 0.3 + 100 * small_wins * 0.2

    return {
        "demand": round(demand),
        "competition": round(competition),
        "opportunity": round(opportunity),
        "median_views_per_day_top_results": round(med_vpd),
        "median_channel_subscribers": round(med_subs),
        "share_big_channels_pct": round(100 * big_share),
        "share_small_channel_breakouts_pct": round(100 * small_wins),
        "share_uploaded_last_6_months_pct": round(100 * fresh_share),
    }


def title_patterns(titles: Iterable[str], top_n: int = 15) -> list[dict]:
    """Most repeated words and 2-3 word phrases across titles (what winning titles have in common)."""
    counts: Counter[str] = Counter()
    for title in titles:
        words = [w for w in re.findall(r"[a-z0-9']+", (title or "").lower()) if w]
        seen: set[str] = set()
        for n in (1, 2, 3):
            for i in range(len(words) - n + 1):
                gram = words[i : i + n]
                if gram[0] in STOPWORDS or gram[-1] in STOPWORDS:
                    continue
                phrase = " ".join(gram)
                if phrase not in seen:
                    seen.add(phrase)
                    counts[phrase] += 1
    patterns = [{"phrase": p, "count": c} for p, c in counts.most_common(top_n * 3) if c >= 2]
    # Prefer longer phrases when they are as common as their parts.
    patterns.sort(key=lambda d: (d["count"], len(d["phrase"].split())), reverse=True)
    return patterns[:top_n]


def title_features(title: str) -> dict:
    t = title or ""
    return {
        "length": len(t),
        "has_number": bool(re.search(r"\d", t)),
        "has_question": "?" in t,
        "has_caps_word": bool(re.search(r"\b[A-Z]{3,}\b", t)),
        "has_brackets": bool(re.search(r"[\[\(]", t)),
    }


def compare_snapshots(old: list[dict], new: list[dict]) -> list[dict]:
    """Per-video growth between two snapshots."""
    old_by_id = {v["video_id"]: v for v in old}
    out = []
    for v in new:
        prev = old_by_id.get(v["video_id"])
        gained = (v["views"] or 0) - (prev["views"] or 0) if prev else None
        out.append({
            "video_id": v["video_id"],
            "title": v["title"],
            "views_now": v["views"],
            "views_before": prev["views"] if prev else None,
            "views_gained": gained,
            "new_since_last_snapshot": prev is None,
        })
    return sorted(out, key=lambda d: d["views_gained"] or 0, reverse=True)
