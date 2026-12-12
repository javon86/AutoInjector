"""Thin YouTube Data API v3 client: retries, caching, quota accounting, friendly errors.

Uses only the standard library for HTTP so the only dependency is the MCP SDK.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Iterable

from .errors import ApiError, ConfigError, InvalidInputError, NotFoundError, QuotaExceededError
from .storage import Storage

log = logging.getLogger(__name__)

API_BASE = "https://www.googleapis.com/youtube/v3/"
SUGGEST_URL = "https://suggestqueries.google.com/complete/search"

# Official quota costs (units) per call.
COSTS = {"search": 100, "videos": 1, "channels": 1, "playlistItems": 1, "videoCategories": 1}

RETRYABLE_STATUS = {429, 500, 502, 503, 504}
MAX_RETRIES = 3

_CHANNEL_ID_RE = re.compile(r"^UC[\w-]{22}$")
_VIDEO_ID_RE = re.compile(r"^[\w-]{11}$")

Transport = Callable[[str, float], tuple[int, bytes]]


def _default_transport(url: str, timeout: float) -> tuple[int, bytes]:
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "yt-strategy-mcp/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read() or b""


def _chunks(items: list[str], size: int = 50) -> Iterable[list[str]]:
    for i in range(0, len(items), size):
        yield items[i : i + size]


# ---- input parsing ---------------------------------------------------------

def parse_video_id(value: str) -> str:
    """Accept a video ID or any common YouTube video URL."""
    value = (value or "").strip()
    if _VIDEO_ID_RE.match(value):
        return value
    try:
        parsed = urllib.parse.urlparse(value if "://" in value else "https://" + value)
    except ValueError as exc:
        raise InvalidInputError(f"Not a YouTube video link or ID: {value!r}") from exc
    host = (parsed.hostname or "").lower()
    if host.endswith("youtu.be"):
        candidate = parsed.path.strip("/").split("/")[0]
    else:
        qs = urllib.parse.parse_qs(parsed.query)
        candidate = qs.get("v", [""])[0]
        if not candidate:
            parts = [p for p in parsed.path.split("/") if p]
            if len(parts) >= 2 and parts[0] in {"shorts", "embed", "live", "v"}:
                candidate = parts[1]
    if _VIDEO_ID_RE.match(candidate or ""):
        return candidate
    raise InvalidInputError(f"Not a YouTube video link or ID: {value!r}")


def parse_channel_ref(value: str) -> tuple[str, str]:
    """Classify a channel reference. Returns (kind, value) where kind is id|handle|username|query."""
    value = (value or "").strip()
    if not value:
        raise InvalidInputError("Give a channel: an @handle, a channel URL, a channel ID (UC...), or a name.")
    if _CHANNEL_ID_RE.match(value):
        return "id", value
    if value.startswith("@"):
        return "handle", value
    if "youtube.com" in value or "youtu.be" in value:
        parsed = urllib.parse.urlparse(value if "://" in value else "https://" + value)
        parts = [urllib.parse.unquote(p) for p in parsed.path.split("/") if p]
        if parts:
            if parts[0].startswith("@"):
                return "handle", parts[0]
            if parts[0] == "channel" and len(parts) > 1 and _CHANNEL_ID_RE.match(parts[1]):
                return "id", parts[1]
            if parts[0] == "user" and len(parts) > 1:
                return "username", parts[1]
            if parts[0] == "c" and len(parts) > 1:
                return "query", parts[1]
        raise InvalidInputError(f"Could not read a channel from the link {value!r}")
    return "query", value


# ---- client ----------------------------------------------------------------

class YouTubeClient:
    def __init__(
        self,
        api_key: str,
        storage: Storage,
        cache_ttl: int = 6 * 3600,
        daily_quota: int = 10_000,
        timeout: float = 20.0,
        transport: Transport | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ):
        if not api_key:
            raise ConfigError("YOUTUBE_API_KEY is empty.")
        self.api_key = api_key
        self.storage = storage
        self.cache_ttl = cache_ttl
        self.daily_quota = daily_quota
        self.timeout = timeout
        self._transport = transport or _default_transport
        self._sleep = sleep

    # -- low level --
    def _get(self, resource: str, params: dict[str, Any], use_cache: bool = True) -> dict:
        clean = {k: v for k, v in params.items() if v is not None and v != ""}
        cache_key = hashlib.sha256(f"{resource}?{json.dumps(clean, sort_keys=True)}".encode()).hexdigest()
        if use_cache:
            cached = self.storage.cache_get(cache_key, self.cache_ttl)
            if cached is not None:
                return cached

        cost = COSTS.get(resource, 1)
        used = self.storage.quota_used()
        if used + cost > self.daily_quota:
            raise QuotaExceededError(
                f"Local quota guard: {used}/{self.daily_quota} units used today and this call needs {cost}. "
                "Quota resets at midnight Pacific time. Cached results still work; "
                "raise YT_STRATEGY_DAILY_QUOTA if Google gave you more."
            )

        url = API_BASE + resource + "?" + urllib.parse.urlencode({**clean, "key": self.api_key})
        last_error: Exception | None = None
        for attempt in range(MAX_RETRIES + 1):
            try:
                status, body = self._transport(url, self.timeout)
            except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError, OSError) as exc:
                last_error = ApiError(f"Network problem reaching YouTube: {exc}")
                status, body = None, b""
            if status is not None:
                self.storage.quota_add(cost)  # Google charges for failed calls too
                if 200 <= status < 300:
                    try:
                        data = json.loads(body or b"{}")
                    except json.JSONDecodeError as exc:
                        raise ApiError("YouTube sent a response that is not valid JSON.", status) from exc
                    if use_cache:
                        self.storage.cache_set(cache_key, data)
                    return data
                err = self._to_error(status, body)
                if status not in RETRYABLE_STATUS:
                    raise err
                last_error = err
            if attempt < MAX_RETRIES:
                delay = 2 ** attempt
                log.warning("YouTube %s call failed (%s); retrying in %ss", resource, last_error, delay)
                self._sleep(delay)
        assert last_error is not None
        raise last_error

    @staticmethod
    def _to_error(status: int, body: bytes) -> Exception:
        reason, message = "", ""
        try:
            err = json.loads(body or b"{}").get("error", {})
            message = err.get("message", "")
            errors = err.get("errors") or [{}]
            reason = errors[0].get("reason", "")
        except (json.JSONDecodeError, AttributeError):
            message = body[:200].decode("utf-8", "replace")
        if reason in {"quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"} and status == 403:
            return QuotaExceededError(
                "YouTube's daily API quota is used up (10,000 units by default). It resets at midnight "
                "Pacific time. Cached results still work until then."
            )
        if reason in {"keyInvalid", "keyExpired"} or "API key not valid" in message:
            return ConfigError("Your YOUTUBE_API_KEY is invalid or expired. Create a new one in Google Cloud Console.")
        if reason == "accessNotConfigured" or "has not been used in project" in message:
            return ConfigError("YouTube Data API v3 is not enabled for your key's Google Cloud project. Enable it, wait a minute, retry.")
        if reason in {"forbidden", "ipRefererBlocked"}:
            return ConfigError(f"Your API key is restricted and YouTube refused it: {message}")
        if status == 404:
            return NotFoundError(message or "Not found on YouTube.")
        return ApiError(f"YouTube API error {status}: {message or reason or 'unknown'}", status, reason)

    # -- normalisers --
    @staticmethod
    def _channel(item: dict) -> dict:
        sn, st = item.get("snippet", {}), item.get("statistics", {})
        uploads = item.get("contentDetails", {}).get("relatedPlaylists", {}).get("uploads")
        return {
            "id": item.get("id"),
            "title": sn.get("title"),
            "handle": sn.get("customUrl"),
            "description": (sn.get("description") or "")[:300],
            "country": sn.get("country"),
            "created_at": sn.get("publishedAt"),
            "subscribers": None if st.get("hiddenSubscriberCount") else _int(st.get("subscriberCount")),
            "views": _int(st.get("viewCount")),
            "videos": _int(st.get("videoCount")),
            "uploads_playlist": uploads,
            "url": f"https://www.youtube.com/channel/{item.get('id')}",
        }

    @staticmethod
    def _video(item: dict) -> dict:
        sn, st, cd = item.get("snippet", {}), item.get("statistics", {}), item.get("contentDetails", {})
        thumbs = sn.get("thumbnails", {})
        thumb = (thumbs.get("maxres") or thumbs.get("high") or thumbs.get("medium") or thumbs.get("default") or {}).get("url")
        return {
            "id": item.get("id"),
            "title": sn.get("title"),
            "channel_id": sn.get("channelId"),
            "channel_title": sn.get("channelTitle"),
            "published_at": sn.get("publishedAt"),
            "duration": cd.get("duration"),
            "views": _int(st.get("viewCount")),
            "likes": _int(st.get("likeCount")),
            "comments": _int(st.get("commentCount")),
            "tags": (sn.get("tags") or [])[:20],
            "category_id": sn.get("categoryId"),
            "thumbnail": thumb,
            "url": f"https://www.youtube.com/watch?v={item.get('id')}",
        }

    # -- high level --
    def get_channels(self, channel_ids: list[str]) -> list[dict]:
        out: list[dict] = []
        for batch in _chunks(list(dict.fromkeys(channel_ids))):
            data = self._get("channels", {"part": "snippet,statistics,contentDetails", "id": ",".join(batch), "maxResults": 50})
            out.extend(self._channel(i) for i in data.get("items", []))
        return out

    def resolve_channel(self, ref: str) -> dict:
        kind, value = parse_channel_ref(ref)
        params = {"part": "snippet,statistics,contentDetails"}
        if kind == "id":
            params["id"] = value
        elif kind == "handle":
            params["forHandle"] = value
        elif kind == "username":
            params["forUsername"] = value
        else:
            hits = self.search(value, type_="channel", max_results=1)
            if not hits:
                raise NotFoundError(f"No channel found for {ref!r}.")
            params["id"] = hits[0]["channel_id"]
        items = self._get("channels", params).get("items", [])
        if not items:
            raise NotFoundError(f"No channel found for {ref!r}. Check the spelling, or use the @handle or channel URL.")
        return self._channel(items[0])

    def get_videos(self, video_ids: list[str]) -> list[dict]:
        out: list[dict] = []
        for batch in _chunks(list(dict.fromkeys(video_ids))):
            data = self._get("videos", {"part": "snippet,statistics,contentDetails", "id": ",".join(batch), "maxResults": 50})
            out.extend(self._video(i) for i in data.get("items", []))
        return out

    def recent_uploads(self, channel: dict, max_results: int = 50) -> list[dict]:
        playlist = channel.get("uploads_playlist")
        if not playlist:
            return []
        ids: list[str] = []
        page_token = None
        while len(ids) < max_results:
            try:
                data = self._get("playlistItems", {
                    "part": "contentDetails", "playlistId": playlist,
                    "maxResults": min(50, max_results - len(ids)), "pageToken": page_token,
                })
            except NotFoundError:
                return []  # channel with no public uploads
            ids.extend(i["contentDetails"]["videoId"] for i in data.get("items", []) if i.get("contentDetails"))
            page_token = data.get("nextPageToken")
            if not page_token:
                break
        return self.get_videos(ids)

    def search(
        self,
        query: str,
        type_: str = "video",
        max_results: int = 25,
        order: str = "relevance",
        published_after: str | None = None,
        region: str | None = None,
        duration: str | None = None,
    ) -> list[dict]:
        """search.list costs 100 units per page; results are cached."""
        if not query or not query.strip():
            raise InvalidInputError("Search query is empty.")
        data = self._get("search", {
            "part": "snippet", "q": query.strip(), "type": type_, "order": order,
            "maxResults": max(1, min(50, max_results)), "publishedAfter": published_after,
            "regionCode": region, "videoDuration": duration if type_ == "video" else None,
        })
        results = []
        for item in data.get("items", []):
            sn, ident = item.get("snippet", {}), item.get("id", {})
            results.append({
                "video_id": ident.get("videoId"),
                "channel_id": ident.get("channelId") or sn.get("channelId"),
                "title": sn.get("title"),
                "channel_title": sn.get("channelTitle"),
                "published_at": sn.get("publishedAt"),
            })
        self._last_total_results = data.get("pageInfo", {}).get("totalResults")
        return results

    def last_total_results(self) -> int | None:
        return getattr(self, "_last_total_results", None)

    def trending(self, region: str = "US", category_id: str | None = None, max_results: int = 25) -> list[dict]:
        data = self._get("videos", {
            "part": "snippet,statistics,contentDetails", "chart": "mostPopular",
            "regionCode": region, "videoCategoryId": category_id, "maxResults": max(1, min(50, max_results)),
        })
        return [self._video(i) for i in data.get("items", [])]

    def categories(self, region: str = "US") -> dict[str, str]:
        data = self._get("videoCategories", {"part": "snippet", "regionCode": region})
        return {i["id"]: i["snippet"]["title"] for i in data.get("items", []) if i.get("snippet", {}).get("assignable")}

    def autocomplete(self, query: str) -> list[str]:
        """YouTube search suggestions (no quota). Returns [] on any failure — it's a bonus signal."""
        url = SUGGEST_URL + "?" + urllib.parse.urlencode({"client": "firefox", "ds": "yt", "q": query})
        try:
            status, body = self._transport(url, min(self.timeout, 8))
            if status != 200:
                return []
            data = json.loads(body.decode("utf-8", "replace"))
            return [s for s in data[1] if isinstance(s, str)][:15]
        except Exception as exc:  # noqa: BLE001 - optional enrichment must never break a tool
            log.info("autocomplete unavailable: %s", exc)
            return []


def _int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None
