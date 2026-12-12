"""SQLite storage: API response cache, daily quota counter, and performance snapshots."""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

SCHEMA = """
CREATE TABLE IF NOT EXISTS cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    stored_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS quota (
    day TEXT PRIMARY KEY,          -- UTC date; Google resets quota at midnight Pacific, close enough
    units INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tracked_channels (
    channel_id TEXT PRIMARY KEY,
    title TEXT,
    added_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS channel_snapshots (
    channel_id TEXT NOT NULL,
    taken_at TEXT NOT NULL,
    subscribers INTEGER,
    views INTEGER,
    videos INTEGER,
    PRIMARY KEY (channel_id, taken_at)
);
CREATE TABLE IF NOT EXISTS video_snapshots (
    video_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    taken_at TEXT NOT NULL,
    title TEXT,
    published_at TEXT,
    views INTEGER,
    likes INTEGER,
    comments INTEGER,
    PRIMARY KEY (video_id, taken_at)
);
CREATE INDEX IF NOT EXISTS idx_video_snap_channel ON video_snapshots(channel_id, taken_at);
"""


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


class Storage:
    def __init__(self, db_path: Path):
        self.db_path = Path(db_path)
        self._lock = threading.Lock()
        with self._connect() as conn:
            conn.executescript(SCHEMA)

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            with self._lock:
                yield conn
                conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    # ---- cache -------------------------------------------------------------
    def cache_get(self, key: str, ttl_seconds: int) -> Any | None:
        if ttl_seconds <= 0:
            return None
        with self._connect() as conn:
            row = conn.execute("SELECT value, stored_at FROM cache WHERE key = ?", (key,)).fetchone()
        if row is None or time.time() - row["stored_at"] > ttl_seconds:
            return None
        try:
            return json.loads(row["value"])
        except json.JSONDecodeError:
            return None  # corrupt entry: treat as a miss, it will be overwritten

    def cache_set(self, key: str, value: Any) -> None:
        with self._connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO cache(key, value, stored_at) VALUES (?, ?, ?)",
                (key, json.dumps(value), time.time()),
            )

    def cache_clear(self) -> int:
        with self._connect() as conn:
            return conn.execute("DELETE FROM cache").rowcount

    # ---- quota -------------------------------------------------------------
    @staticmethod
    def _today() -> str:
        return datetime.now(timezone.utc).date().isoformat()

    def quota_used(self) -> int:
        with self._connect() as conn:
            row = conn.execute("SELECT units FROM quota WHERE day = ?", (self._today(),)).fetchone()
        return int(row["units"]) if row else 0

    def quota_add(self, units: int) -> None:
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO quota(day, units) VALUES (?, ?) "
                "ON CONFLICT(day) DO UPDATE SET units = units + excluded.units",
                (self._today(), units),
            )

    # ---- tracking ----------------------------------------------------------
    def track_channel(self, channel_id: str, title: str) -> None:
        with self._connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO tracked_channels(channel_id, title, added_at) VALUES (?, ?, ?)",
                (channel_id, title, utc_now_iso()),
            )
            conn.execute("UPDATE tracked_channels SET title = ? WHERE channel_id = ?", (title, channel_id))

    def untrack_channel(self, channel_id: str) -> bool:
        with self._connect() as conn:
            return conn.execute("DELETE FROM tracked_channels WHERE channel_id = ?", (channel_id,)).rowcount > 0

    def tracked_channels(self) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM tracked_channels ORDER BY added_at").fetchall()
        return [dict(r) for r in rows]

    def save_snapshot(self, channel: dict, videos: list[dict], taken_at: str | None = None) -> str:
        taken_at = taken_at or utc_now_iso()
        with self._connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO channel_snapshots VALUES (?, ?, ?, ?, ?)",
                (channel["id"], taken_at, channel.get("subscribers"), channel.get("views"), channel.get("videos")),
            )
            conn.executemany(
                "INSERT OR REPLACE INTO video_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    (v["id"], channel["id"], taken_at, v.get("title"), v.get("published_at"),
                     v.get("views"), v.get("likes"), v.get("comments"))
                    for v in videos
                ],
            )
        return taken_at

    def channel_snapshots(self, channel_id: str) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM channel_snapshots WHERE channel_id = ? ORDER BY taken_at", (channel_id,)
            ).fetchall()
        return [dict(r) for r in rows]

    def video_snapshots(self, channel_id: str, taken_at: str) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM video_snapshots WHERE channel_id = ? AND taken_at = ?", (channel_id, taken_at)
            ).fetchall()
        return [dict(r) for r in rows]
