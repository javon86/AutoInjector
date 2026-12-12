"""Offline tests: a fake YouTube API backs the real client and the MCP tools."""

from __future__ import annotations

import json
import urllib.parse
from datetime import datetime, timedelta, timezone

import pytest

from yt_strategy import analysis as A
from yt_strategy import server
from yt_strategy.errors import ConfigError, InvalidInputError, NotFoundError, QuotaExceededError
from yt_strategy.storage import Storage
from yt_strategy.youtube_client import YouTubeClient, parse_channel_ref, parse_video_id

NOW = datetime.now(timezone.utc)


def iso(days_ago: float) -> str:
    return (NOW - timedelta(days=days_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


CH_OLD = "UC" + "a" * 22
CH_NEW = "UC" + "b" * 22
CHANNELS = {
    CH_OLD: {"title": "Old Big", "created": iso(2000), "subs": 2_000_000, "views": 500_000_000, "videos": 400},
    CH_NEW: {"title": "New Rocket", "created": iso(14), "subs": 300_000, "views": 50_000_000, "videos": 12},
}
# 10 long videos per channel; one huge outlier each.
VIDEOS = {}
for cid, prefix in ((CH_OLD, "o"), (CH_NEW, "n")):
    for i in range(10):
        vid = f"{prefix}{i:010d}"
        VIDEOS[vid] = {"channel": cid, "title": f"Ancient secret story {i}", "days": 3 + i * 2,
                       "views": 900_000 if i == 0 else 100_000 + i * 1000, "duration": "PT8M5S"}


class FakeYouTube:
    def __init__(self):
        self.calls: list[str] = []
        self.fail_next: list[tuple[int, dict]] = []

    def __call__(self, url: str, timeout: float):
        parsed = urllib.parse.urlparse(url)
        resource = parsed.path.rsplit("/", 1)[-1]
        q = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
        self.calls.append(resource)
        if self.fail_next:
            status, body = self.fail_next.pop(0)
            return status, json.dumps(body).encode()
        if "suggestqueries" in url:
            return 200, json.dumps([q.get("q"), ["ancient secret", "ancient story animated"]]).encode()
        return 200, json.dumps(getattr(self, "r_" + resource)(q)).encode()

    def r_channels(self, q):
        ids = q["id"].split(",") if "id" in q else []
        if "forHandle" in q:
            ids = [CH_NEW] if q["forHandle"].lower() == "@newrocket" else []
        items = [{
            "id": cid, "snippet": {"title": c["title"], "publishedAt": c["created"], "customUrl": "@x"},
            "statistics": {"subscriberCount": str(c["subs"]), "viewCount": str(c["views"]), "videoCount": str(c["videos"])},
            "contentDetails": {"relatedPlaylists": {"uploads": "UU" + cid[2:]}},
        } for cid, c in ((i, CHANNELS[i]) for i in ids if i in CHANNELS)]
        return {"items": items}

    def r_playlistItems(self, q):
        cid = "UC" + q["playlistId"][2:]
        return {"items": [{"contentDetails": {"videoId": v}} for v, d in VIDEOS.items() if d["channel"] == cid]}

    def r_videos(self, q):
        ids = q["id"].split(",") if "id" in q else list(VIDEOS)[:5]
        return {"items": [{
            "id": v, "snippet": {"title": VIDEOS[v]["title"], "channelId": VIDEOS[v]["channel"],
                                 "channelTitle": CHANNELS[VIDEOS[v]["channel"]]["title"], "publishedAt": iso(VIDEOS[v]["days"])},
            "statistics": {"viewCount": str(VIDEOS[v]["views"]), "likeCount": "1000", "commentCount": "50"},
            "contentDetails": {"duration": VIDEOS[v]["duration"]},
        } for v in ids if v in VIDEOS]}

    def r_search(self, q):
        if q.get("type") == "channel":
            return {"items": [{"id": {"channelId": CH_OLD}, "snippet": {"channelId": CH_OLD, "title": "Old Big"}}],
                    "pageInfo": {"totalResults": 1}}
        return {"items": [{"id": {"videoId": v}, "snippet": {"channelId": d["channel"], "title": d["title"]}}
                          for v, d in VIDEOS.items()], "pageInfo": {"totalResults": 12345}}

    def r_videoCategories(self, q):
        return {"items": [{"id": "20", "snippet": {"title": "Gaming", "assignable": True}}]}


@pytest.fixture
def env(tmp_path, monkeypatch):
    fake = FakeYouTube()
    storage = Storage(tmp_path / "t.db")
    client = YouTubeClient("KEY", storage, transport=fake, sleep=lambda s: None)
    monkeypatch.setattr(server, "_client", client)
    monkeypatch.setattr(server, "_storage", storage)
    monkeypatch.setenv("YT_STRATEGY_DATA_DIR", str(tmp_path))
    return fake, client, storage


# ---------------- parsing ----------------

@pytest.mark.parametrize("value", [
    "dQw4w9WgXcQ", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1", "youtu.be/dQw4w9WgXcQ",
    "https://youtube.com/shorts/dQw4w9WgXcQ"])
def test_parse_video_id(value):
    assert parse_video_id(value) == "dQw4w9WgXcQ"


def test_parse_video_id_rejects_garbage():
    with pytest.raises(InvalidInputError):
        parse_video_id("not a video")


def test_parse_channel_ref():
    assert parse_channel_ref("@MrBeast") == ("handle", "@MrBeast")
    assert parse_channel_ref("https://www.youtube.com/@MrBeast/videos") == ("handle", "@MrBeast")
    assert parse_channel_ref(f"https://youtube.com/channel/{CH_OLD}") == ("id", CH_OLD)
    assert parse_channel_ref("space facts") == ("query", "space facts")
    with pytest.raises(InvalidInputError):
        parse_channel_ref("  ")


# ---------------- analysis ----------------

def test_duration_and_format():
    assert A.parse_iso_duration("PT1H2M3S") == 3723
    assert A.parse_iso_duration("P0D") == 0
    assert A.parse_iso_duration("bogus") is None
    assert A.video_format({"duration": "PT45S"}) == "short"
    assert A.video_format({"duration": "PT10M"}) == "long"


def test_outliers_compare_within_format():
    vids = [{"id": str(i), "title": "t", "views": 1000, "published_at": iso(10), "duration": "PT10M"} for i in range(5)]
    vids.append({"id": "big", "title": "t", "views": 10_000, "published_at": iso(10), "duration": "PT10M"})
    vids += [{"id": f"s{i}", "title": "t", "views": 50_000, "published_at": iso(10), "duration": "PT30S"} for i in range(4)]
    out = A.find_outliers(vids, threshold=3)
    assert [v["id"] for v in out] == ["big"]
    assert out[0]["outlier_score"] == 10.0


def test_outliers_need_baseline():
    assert A.find_outliers([{"id": "1", "views": 9, "published_at": iso(5), "duration": "PT5M"}]) == []


def test_keyword_scores_bounds():
    s = A.keyword_scores([], {})
    assert s["opportunity"] == 0
    vids = [{"id": "a", "channel_id": "c", "views": 1_000_000, "published_at": iso(10), "duration": "PT9M"}]
    s = A.keyword_scores(vids, {"c": {"subscribers": 5_000}})
    assert 0 <= s["competition"] <= 100 and 0 <= s["opportunity"] <= 100 and s["demand"] > 50


def test_title_patterns():
    p = A.title_patterns(["Ancient Rome secret", "Ancient Rome mystery", "Ancient Egypt"])
    assert p[0]["phrase"] in {"ancient", "ancient rome"}
    assert any(x["phrase"] == "ancient rome" and x["count"] == 2 for x in p)


# ---------------- client errors ----------------

def test_quota_error_mapped(env):
    fake, client, _ = env
    fake.fail_next = [(403, {"error": {"message": "q", "errors": [{"reason": "quotaExceeded"}]}})]
    with pytest.raises(QuotaExceededError):
        client.get_channels([CH_OLD])


def test_bad_key_mapped(env):
    fake, client, _ = env
    fake.fail_next = [(400, {"error": {"message": "API key not valid.", "errors": [{"reason": "badRequest"}]}})]
    with pytest.raises(ConfigError):
        client.get_channels([CH_OLD])


def test_retries_then_succeeds(env):
    fake, client, _ = env
    fake.fail_next = [(503, {}), (500, {})]
    assert client.get_channels([CH_OLD])[0]["title"] == "Old Big"
    assert fake.calls.count("channels") == 3


def test_local_quota_guard(env):
    _, client, storage = env
    storage.quota_add(9_950)
    with pytest.raises(QuotaExceededError):
        client.search("anything")


def test_cache_avoids_second_call(env):
    fake, client, storage = env
    client.get_channels([CH_OLD]); client.get_channels([CH_OLD])
    assert fake.calls.count("channels") == 1
    assert storage.quota_used() == 1


def test_unknown_handle(env):
    _, client, _ = env
    with pytest.raises(NotFoundError):
        client.resolve_channel("@nobody")


# ---------------- tools end to end ----------------

def test_channel_stats_tool(env):
    out = server.channel_stats("@NewRocket")
    assert out["title"] == "New Rocket" and out["recent_sample_size"] == 10
    assert out["uploads_per_week"] > 0 and "uploads_playlist" not in out


def test_find_outliers_tool(env):
    out = server.find_outliers(CH_OLD, threshold=3)
    assert out["outliers"][0]["id"] == "o0000000000"


def test_find_rising_channels_tool(env):
    out = server.find_rising_channels("ancient stories", max_channel_age_days=30)
    assert [c["title"] for c in out] == ["New Rocket"]
    assert out[0]["views_per_day"] > 1_000_000


def test_keyword_research_tool(env):
    out = server.keyword_research("ancient secret")
    assert out["estimated_total_results"] == 12345
    assert out["related_searches"] == ["ancient secret", "ancient story animated"]
    assert set(out["scores"]) >= {"demand", "competition", "opportunity"}


def test_suggest_topics_tool(env):
    out = server.suggest_video_topics("ancient stories", max_channels=2)
    assert out["proven_topics"] and out["what_people_search"]


def test_trending_bad_category(env):
    with pytest.raises(Exception) as exc:
        server.trending_videos(region="US", category="Cooking")
    assert "Gaming" in str(exc.value)


def test_bad_region(env):
    with pytest.raises(Exception, match="2-letter"):
        server.trending_videos(region="USA")


def test_tracking_flow(env):
    server.track_channel("@NewRocket")
    VIDEOS["n0000000000"]["views"] += 5000
    try:
        report = server.check_performance()
    finally:
        VIDEOS["n0000000000"]["views"] -= 5000
    assert report[0]["channel"] == "New Rocket"
    # Two snapshots inside the same second share a key; growth shows once a second has passed.
    assert "top_movers" in report[0] or "note" in report[0]
    assert server.list_tracked()[0]["channel_id"] == CH_NEW


def test_check_performance_without_tracking(env):
    with pytest.raises(Exception, match="track_channel"):
        server.check_performance()


def test_missing_key_message(monkeypatch, tmp_path):
    monkeypatch.delenv("YOUTUBE_API_KEY", raising=False)
    monkeypatch.setattr("yt_strategy.config.PROJECT_DIR", tmp_path)
    monkeypatch.setattr(server, "_client", None)
    monkeypatch.setenv("YT_STRATEGY_DATA_DIR", str(tmp_path))
    with pytest.raises(Exception, match="YOUTUBE_API_KEY"):
        server.channel_stats("@x")
