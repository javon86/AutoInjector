"""MCP server exposing YouTube strategy tools to Claude.

Run:  python -m yt_strategy.server      (stdio transport, which Claude Code/Desktop use)
"""

from __future__ import annotations

import functools
import logging
import sys
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any, Callable, Literal

from pydantic import Field

try:  # mcp >= 2.0
    from mcp.server import MCPServer as _Server
    from mcp.server.mcpserver.exceptions import ToolError
except ImportError:  # mcp 1.x
    from mcp.server.fastmcp import FastMCP as _Server  # type: ignore[no-redef]
    from mcp.server.fastmcp.exceptions import ToolError  # type: ignore[no-redef]

from . import analysis as A
from .config import get_settings
from .errors import InvalidInputError, YTStrategyError
from .storage import Storage
from .youtube_client import YouTubeClient, parse_channel_ref, parse_video_id

# Logs go to stderr: stdout belongs to the MCP protocol.
logging.basicConfig(stream=sys.stderr, level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("yt_strategy")

INSTRUCTIONS = """YouTube strategy tools backed by the official YouTube Data API.
Typical flow: keyword_research / find_rising_channels to pick a niche -> niche_outliers and
suggest_video_topics for proven topics -> track_channel on your own channel -> check_performance later.
Quota: the API gives 10,000 units/day. Tools that search cost ~100+ units; lookups cost 1-5.
Results are cached for hours, so repeating a question is free. Call quota_status if unsure."""

mcp = _Server("youtube-strategy", instructions=INSTRUCTIONS)

_client: YouTubeClient | None = None
_storage: Storage | None = None


def _get_storage() -> Storage:
    global _storage
    if _storage is None:
        settings = get_settings(require_key=False)
        _storage = Storage(settings.data_dir / "yt_strategy.sqlite3")
    return _storage


def _get_client() -> YouTubeClient:
    global _client
    if _client is None:
        s = get_settings(require_key=True)
        _client = YouTubeClient(s.api_key, _get_storage(), s.cache_ttl_seconds, s.daily_quota, s.request_timeout)
    return _client


def _region(region: str | None) -> str:
    r = (region or get_settings(require_key=False).region).upper()
    if len(r) != 2 or not r.isalpha():
        raise InvalidInputError("region must be a 2-letter country code like US, GB, IN.")
    return r


def tool_errors(fn: Callable[..., Any]) -> Callable[..., Any]:
    """Turn our errors into readable tool errors; log anything unexpected with a traceback."""

    @functools.wraps(fn)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        try:
            return fn(*args, **kwargs)
        except ToolError:
            raise
        except YTStrategyError as exc:
            raise ToolError(f"{type(exc).__name__}: {exc}") from exc
        except Exception as exc:  # noqa: BLE001
            log.exception("Unexpected error in %s", fn.__name__)
            raise ToolError(f"Unexpected error in {fn.__name__}: {exc}. Details are in the server log.") from exc

    return wrapper


def _slim_video(v: dict) -> dict:
    keep = ("id", "title", "channel_title", "published_at", "age_days", "format", "views", "views_per_day",
            "likes", "comments", "engagement_pct", "outlier_score", "baseline_median_views", "url")
    return {k: v[k] for k in keep if k in v}


def _slim_channel(c: dict) -> dict:
    drop = {"uploads_playlist", "description"}
    return {k: v for k, v in c.items() if k not in drop}


# =========================== channel & video lookups ===========================

@mcp.tool()
@tool_errors
def channel_stats(
    channel: Annotated[str, Field(description="@handle, channel URL, channel ID (UC...), or channel name")],
    sample_size: Annotated[int, Field(ge=5, le=100, description="How many recent uploads to analyse")] = 30,
) -> dict:
    """Subscribers, views, age, upload cadence, typical views and format mix for a channel. (~3 units; +100 if given a name)"""
    yt = _get_client()
    ch = yt.resolve_channel(channel)
    vids = yt.recent_uploads(ch, sample_size)
    return _slim_channel(A.channel_summary(ch, vids))


@mcp.tool()
@tool_errors
def search_channels(
    query: Annotated[str, Field(description="Niche or channel name to search for")],
    max_results: Annotated[int, Field(ge=1, le=25)] = 10,
) -> list[dict]:
    """Find channels for a niche or name, with subscriber and view counts. (~101 units)"""
    yt = _get_client()
    hits = yt.search(query, type_="channel", max_results=max_results)
    channels = yt.get_channels([h["channel_id"] for h in hits if h["channel_id"]])
    now = datetime.now(timezone.utc)
    return [
        {**_slim_channel(c), "lifetime_views_per_day": A.per_day(c["views"], c["created_at"], now),
         "channel_age_days": round(A.age_days(c["created_at"], now) or 0)}
        for c in channels
    ]


@mcp.tool()
@tool_errors
def recent_videos(
    channel: Annotated[str, Field(description="@handle, channel URL, channel ID, or name")],
    max_results: Annotated[int, Field(ge=1, le=100)] = 20,
    sort_by: Literal["newest", "views", "views_per_day", "engagement"] = "newest",
) -> list[dict]:
    """A channel's latest uploads with views/day, engagement and format. (~3 units)"""
    yt = _get_client()
    ch = yt.resolve_channel(channel)
    vids = [A.enrich_video(v) for v in yt.recent_uploads(ch, max_results)]
    key = {"newest": "published_at", "views": "views", "views_per_day": "views_per_day", "engagement": "engagement_pct"}[sort_by]
    vids.sort(key=lambda v: v.get(key) or 0, reverse=True)
    return [_slim_video(v) for v in vids]


@mcp.tool()
@tool_errors
def video_details(
    video: Annotated[str, Field(description="Video URL (watch, youtu.be, shorts) or 11-character ID")],
) -> dict:
    """Full stats, tags, title features and how the video compares to its channel's median. (~4 units)"""
    yt = _get_client()
    vids = yt.get_videos([parse_video_id(video)])
    if not vids:
        raise ToolError("Video not found (it may be private or deleted).")
    v = A.enrich_video(vids[0])
    v["title_features"] = A.title_features(v["title"])
    try:
        ch = yt.resolve_channel(v["channel_id"])
        siblings = [A.enrich_video(x) for x in yt.recent_uploads(ch, 30)]
        same = [x["views"] for x in siblings if x["format"] == v["format"] and x["views"] is not None and x["id"] != v["id"]]
        if same:
            base = sorted(same)[len(same) // 2] or 1
            v["channel_median_views_same_format"] = base
            v["vs_channel_median"] = round((v["views"] or 0) / base, 2)
        v["channel_subscribers"] = ch.get("subscribers")
    except YTStrategyError as exc:  # comparison is a bonus; keep the main result
        v["comparison_error"] = str(exc)
    return v


# =========================== research tools ===========================

@mcp.tool()
@tool_errors
def find_outliers(
    channel: Annotated[str, Field(description="@handle, channel URL, channel ID, or name")],
    threshold: Annotated[float, Field(ge=1.5, le=100, description="Minimum multiple of the channel's median views")] = 3.0,
    lookback: Annotated[int, Field(ge=10, le=200, description="How many recent uploads to scan")] = 50,
) -> dict:
    """Videos that massively beat their own channel's normal views (the topics that 'hit'). (~3-6 units)"""
    yt = _get_client()
    ch = yt.resolve_channel(channel)
    vids = yt.recent_uploads(ch, lookback)
    outliers = A.find_outliers(vids, threshold)
    return {
        "channel": ch["title"], "subscribers": ch["subscribers"], "videos_scanned": len(vids),
        "outliers": [_slim_video(v) for v in outliers],
        "title_patterns": A.title_patterns(v["title"] for v in outliers),
    }


@mcp.tool()
@tool_errors
def niche_outliers(
    niche: Annotated[str, Field(description="Topic, e.g. 'animated history stories'")],
    max_channels: Annotated[int, Field(ge=2, le=15)] = 8,
    threshold: Annotated[float, Field(ge=1.5, le=100)] = 3.0,
    lookback: Annotated[int, Field(ge=10, le=100)] = 30,
) -> dict:
    """Outlier videos across the top channels in a niche — proven ideas to copy the angle of. (~100 + 3 per channel)"""
    yt = _get_client()
    hits = yt.search(niche, type_="video", max_results=50, order="viewCount")
    seen: list[str] = []
    for h in hits:
        if h["channel_id"] and h["channel_id"] not in seen:
            seen.append(h["channel_id"])
    channels = yt.get_channels(seen[:max_channels])
    all_out, scanned, errors = [], [], []
    for ch in channels:
        try:
            outs = A.find_outliers(yt.recent_uploads(ch, lookback), threshold)
        except YTStrategyError as exc:
            errors.append({"channel": ch["title"], "error": str(exc)})
            continue
        scanned.append({"channel": ch["title"], "subscribers": ch["subscribers"], "outliers": len(outs)})
        all_out.extend(outs)
    all_out.sort(key=lambda v: v["outlier_score"], reverse=True)
    return {
        "niche": niche, "channels_scanned": scanned, "errors": errors,
        "outliers": [_slim_video(v) for v in all_out[:40]],
        "title_patterns": A.title_patterns(v["title"] for v in all_out),
    }


@mcp.tool()
@tool_errors
def find_rising_channels(
    niche: Annotated[str, Field(description="Topic to scan, e.g. 'faceless animated stories'. Use broad terms.")],
    max_channel_age_days: Annotated[int, Field(ge=7, le=730, description="Only channels created within this many days")] = 90,
    videos_published_within_days: Annotated[int, Field(ge=1, le=365)] = 30,
    min_total_views: Annotated[int, Field(ge=0)] = 50_000,
    shorts: Literal["any", "only_shorts", "no_shorts"] = "any",
    region: Annotated[str | None, Field(description="2-letter country code; default from settings")] = None,
    pages: Annotated[int, Field(ge=1, le=3, description="Search pages; each page costs 100 units")] = 1,
) -> list[dict]:
    """Find NEW channels blowing up in a niche (young channel + huge views/day). (~100 per page + few units)"""
    yt = _get_client()
    after = (datetime.now(timezone.utc) - timedelta(days=videos_published_within_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    duration = {"any": None, "only_shorts": "short", "no_shorts": "medium"}[shorts]
    hits: list[dict] = []
    for order in ("viewCount", "relevance", "date")[:pages]:
        hits.extend(yt.search(niche, max_results=50, order=order, published_after=after,
                              region=_region(region), duration=duration))
    channel_ids = list(dict.fromkeys(h["channel_id"] for h in hits if h["channel_id"]))
    now = datetime.now(timezone.utc)
    rising = []
    for ch in yt.get_channels(channel_ids):
        age = A.age_days(ch["created_at"], now)
        if age is None or age > max_channel_age_days or (ch["views"] or 0) < min_total_views:
            continue
        rising.append({
            **_slim_channel(ch),
            "channel_age_days": round(age, 1),
            "views_per_day": A.per_day(ch["views"], ch["created_at"], now),
            "views_per_video": round(ch["views"] / ch["videos"]) if ch.get("videos") else None,
        })
    rising.sort(key=lambda c: c["views_per_day"] or 0, reverse=True)
    return rising


@mcp.tool()
@tool_errors
def keyword_research(
    keyword: Annotated[str, Field(description="Search term to evaluate as a video topic")],
    region: Annotated[str | None, Field(description="2-letter country code")] = None,
) -> dict:
    """Demand, competition and opportunity scores (0-100) for a keyword, plus related searches. (~102 units)"""
    yt = _get_client()
    reg = _region(region)
    hits = yt.search(keyword, max_results=25, region=reg)
    total = yt.last_total_results()
    vids = yt.get_videos([h["video_id"] for h in hits if h["video_id"]])
    chans = {c["id"]: c for c in yt.get_channels([v["channel_id"] for v in vids if v["channel_id"]])}
    scores = A.keyword_scores(vids, chans)
    top = sorted((A.enrich_video(v) for v in vids), key=lambda v: v["views_per_day"] or 0, reverse=True)
    return {
        "keyword": keyword, "region": reg,
        "scores": scores,
        "how_to_read": "opportunity >= 60 is promising; high demand + low competition is the sweet spot.",
        "estimated_total_results": total,
        "related_searches": yt.autocomplete(keyword),
        "top_results": [_slim_video(v) for v in top[:10]],
        "title_patterns": A.title_patterns(v["title"] for v in vids),
    }


@mcp.tool()
@tool_errors
def suggest_video_topics(
    niche: Annotated[str, Field(description="Your niche, e.g. 'space facts for kids'")],
    max_channels: Annotated[int, Field(ge=2, le=10)] = 6,
) -> dict:
    """Topic ideas backed by data: niche outliers, recurring winning phrases and live search suggestions. (~120 units)"""
    data = niche_outliers(niche, max_channels=max_channels, threshold=2.5, lookback=30)
    yt = _get_client()
    suggestions = yt.autocomplete(niche)
    for extra in ("how", "why", "what if"):
        suggestions += yt.autocomplete(f"{extra} {niche}")
    return {
        "niche": niche,
        "proven_topics": [
            {"title": v["title"], "outlier_score": v.get("outlier_score"), "views": v["views"],
             "channel": v.get("channel_title"), "url": v["url"]}
            for v in data["outliers"][:20]
        ],
        "winning_title_phrases": data["title_patterns"],
        "what_people_search": list(dict.fromkeys(suggestions))[:30],
        "next_step": "Pick topics where a proven outlier angle overlaps with a real search phrase; "
                     "run keyword_research on the best 2-3 before filming.",
    }


@mcp.tool()
@tool_errors
def trending_videos(
    region: Annotated[str | None, Field(description="2-letter country code")] = None,
    category: Annotated[str | None, Field(description="Category name or ID (see list_categories), e.g. 'Gaming'")] = None,
    max_results: Annotated[int, Field(ge=1, le=50)] = 25,
) -> list[dict]:
    """YouTube's current most-popular chart for a country/category. (~1-2 units)"""
    yt = _get_client()
    reg = _region(region)
    cat_id = None
    if category:
        cats = yt.categories(reg)
        if category in cats:
            cat_id = category
        else:
            matches = [cid for cid, name in cats.items() if name.lower() == category.lower()]
            if not matches:
                raise InvalidInputError(f"Unknown category {category!r}. Options: {', '.join(sorted(cats.values()))}")
            cat_id = matches[0]
    return [_slim_video(A.enrich_video(v)) for v in yt.trending(reg, cat_id, max_results)]


@mcp.tool()
@tool_errors
def list_categories(region: Annotated[str | None, Field(description="2-letter country code")] = None) -> dict:
    """Video category IDs and names for trending_videos. (1 unit)"""
    return _get_client().categories(_region(region))


# =========================== tracking your uploads ===========================

def _snapshot(yt: YouTubeClient, channel_ref: str, lookback: int = 50) -> tuple[dict, str]:
    ch = yt.resolve_channel(channel_ref)
    # Fresh data: bypass the cache for tracking snapshots.
    saved_ttl, yt.cache_ttl = yt.cache_ttl, 0
    try:
        ch = yt.get_channels([ch["id"]])[0]
        vids = yt.recent_uploads(ch, lookback)
    finally:
        yt.cache_ttl = saved_ttl
    taken_at = _get_storage().save_snapshot(ch, vids)
    return ch, taken_at


@mcp.tool()
@tool_errors
def track_channel(
    channel: Annotated[str, Field(description="Your channel (or a competitor): @handle, URL, ID, or name")],
) -> dict:
    """Start tracking a channel and save a first performance snapshot. Use check_performance later. (~3 units)"""
    yt = _get_client()
    ch, taken_at = _snapshot(yt, channel)
    _get_storage().track_channel(ch["id"], ch["title"])
    return {"tracking": ch["title"], "channel_id": ch["id"], "snapshot_at": taken_at,
            "subscribers": ch["subscribers"], "views": ch["views"], "videos": ch["videos"]}


@mcp.tool()
@tool_errors
def untrack_channel(channel: Annotated[str, Field(description="Channel ID (UC...) or @handle")]) -> dict:
    """Stop tracking a channel (its saved snapshots are kept)."""
    kind, value = parse_channel_ref(channel)
    cid = value if kind == "id" else _get_client().resolve_channel(channel)["id"]
    return {"removed": _get_storage().untrack_channel(cid), "channel_id": cid}


@mcp.tool()
@tool_errors
def list_tracked() -> list[dict]:
    """Channels being tracked, with how many snapshots each has."""
    st = _get_storage()
    return [{**c, "snapshots": len(st.channel_snapshots(c["channel_id"]))} for c in st.tracked_channels()]


@mcp.tool()
@tool_errors
def check_performance(
    channel: Annotated[str | None, Field(description="One tracked channel; leave empty for all tracked channels")] = None,
) -> list[dict]:
    """Take a new snapshot and report growth since the previous one: subs, views, and which uploads are moving. (~3 units per channel)"""
    st = _get_storage()
    tracked = st.tracked_channels()
    if channel:
        ch = _get_client().resolve_channel(channel)
        tracked = [t for t in tracked if t["channel_id"] == ch["id"]] or [{"channel_id": ch["id"], "title": ch["title"]}]
        st.track_channel(ch["id"], ch["title"])
    if not tracked:
        raise InvalidInputError("No channels tracked yet. Call track_channel with your channel first.")
    yt = _get_client()
    reports = []
    for t in tracked:
        try:
            ch, taken_at = _snapshot(yt, t["channel_id"])
        except YTStrategyError as exc:
            reports.append({"channel": t.get("title"), "error": str(exc)})
            continue
        snaps = st.channel_snapshots(ch["id"])
        if len(snaps) < 2:
            reports.append({"channel": ch["title"], "note": "First snapshot saved; run again later to see growth."})
            continue
        prev, cur = snaps[-2], snaps[-1]
        hours = (A.parse_time(cur["taken_at"]) - A.parse_time(prev["taken_at"])).total_seconds() / 3600
        videos = A.compare_snapshots(st.video_snapshots(ch["id"], prev["taken_at"]), st.video_snapshots(ch["id"], taken_at))
        reports.append({
            "channel": ch["title"],
            "since": prev["taken_at"], "hours_elapsed": round(hours, 1),
            "subscribers_gained": (cur["subscribers"] or 0) - (prev["subscribers"] or 0) if cur["subscribers"] is not None else None,
            "views_gained": (cur["views"] or 0) - (prev["views"] or 0),
            "new_uploads": [v for v in videos if v["new_since_last_snapshot"]],
            "top_movers": [v for v in videos if not v["new_since_last_snapshot"]][:10],
            "stalled_uploads": [v for v in videos if v["views_gained"] == 0][:10],
        })
    return reports


# =========================== housekeeping ===========================

@mcp.tool()
@tool_errors
def quota_status() -> dict:
    """API units used today (as counted locally), the daily limit, and what common calls cost."""
    s = get_settings(require_key=False)
    used = _get_storage().quota_used()
    return {
        "used_today": used, "daily_limit": s.daily_quota, "remaining": max(0, s.daily_quota - used),
        "api_key_configured": bool(s.api_key),
        "costs": {"any search (keyword_research, niche_outliers, find_rising_channels, search_channels)": "~100+",
                  "channel_stats / recent_videos / find_outliers / tracking": "~3-6", "trending_videos": "1-2"},
    }


@mcp.tool()
@tool_errors
def clear_cache() -> dict:
    """Delete cached API responses so the next calls fetch fresh data."""
    return {"entries_removed": _get_storage().cache_clear()}


def main() -> None:
    try:
        get_settings(require_key=False)
    except YTStrategyError as exc:
        log.error("Configuration problem: %s", exc)
    mcp.run()


if __name__ == "__main__":
    main()
