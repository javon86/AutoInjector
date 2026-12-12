"""Error types. Every message is written so the user (or Claude) knows what to do next."""


class YTStrategyError(Exception):
    """Base error for this package."""


class ConfigError(YTStrategyError):
    """Missing or invalid configuration (for example, no API key)."""


class QuotaExceededError(YTStrategyError):
    """The daily YouTube API quota is used up."""


class NotFoundError(YTStrategyError):
    """A channel or video could not be found."""


class InvalidInputError(YTStrategyError):
    """The caller passed something we cannot use."""


class ApiError(YTStrategyError):
    """YouTube answered with an error we could not recover from."""

    def __init__(self, message: str, status: int | None = None, reason: str | None = None):
        super().__init__(message)
        self.status = status
        self.reason = reason
