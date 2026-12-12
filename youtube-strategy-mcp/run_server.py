"""Launcher: lets Claude start the server by file path from any working directory."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from yt_strategy.server import main  # noqa: E402

if __name__ == "__main__":
    main()
