"""Configuration, read from environment variables (or a .env file next to the package)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from .errors import ConfigError

PROJECT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_DATA_DIR = PROJECT_DIR / "data"


def _load_dotenv(path: Path) -> None:
    """Minimal .env loader (KEY=VALUE lines). Real environment variables win."""
    if not path.is_file():
        return
    try:
        for raw in path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key, value = key.strip(), value.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = value
    except OSError:
        # An unreadable .env is not fatal; get_settings() reports a missing key clearly.
        pass


@dataclass(frozen=True)
class Settings:
    api_key: str
    data_dir: Path
    region: str
    cache_ttl_seconds: int
    daily_quota: int
    request_timeout: float


def get_settings(require_key: bool = True) -> Settings:
    _load_dotenv(PROJECT_DIR / ".env")
    api_key = os.environ.get("YOUTUBE_API_KEY", "").strip()
    if require_key and not api_key:
        raise ConfigError(
            "YOUTUBE_API_KEY is not set. Get a free key at "
            "https://console.cloud.google.com/apis/credentials (enable 'YouTube Data API v3'), "
            "then put YOUTUBE_API_KEY=your_key in youtube-strategy-mcp/.env"
        )

    def _int(name: str, default: int) -> int:
        try:
            return int(os.environ.get(name, default))
        except ValueError as exc:
            raise ConfigError(f"{name} must be a whole number") from exc

    def _float(name: str, default: float) -> float:
        try:
            return float(os.environ.get(name, default))
        except ValueError as exc:
            raise ConfigError(f"{name} must be a number") from exc

    data_dir = Path(os.environ.get("YT_STRATEGY_DATA_DIR", DEFAULT_DATA_DIR)).expanduser()
    try:
        data_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise ConfigError(f"Cannot create data folder {data_dir}: {exc}") from exc

    return Settings(
        api_key=api_key,
        data_dir=data_dir,
        region=os.environ.get("YT_STRATEGY_REGION", "US").upper(),
        cache_ttl_seconds=_int("YT_STRATEGY_CACHE_TTL", 6 * 3600),
        daily_quota=_int("YT_STRATEGY_DAILY_QUOTA", 10_000),
        request_timeout=_float("YT_STRATEGY_TIMEOUT", 20.0),
    )
