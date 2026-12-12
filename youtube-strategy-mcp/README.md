# YouTube Strategy MCP

Your own YouTube research tools for Claude: it finds niches, spots channels that are taking off,
picks video topics that already work, and tracks how your uploads perform. It does the same kind of
work as hosted YouTube connectors, but runs on your computer with **your own free YouTube API key**.
There's no subscription and your data stays local.

All data comes from the official **YouTube Data API v3**. Search suggestions come from YouTube's
public autocomplete. If autocomplete fails, the tools keep working without it.

## Tools (17)

| Tool | What it does | Quota cost* |
| --- | --- | --- |
| `find_rising_channels` | **New** channels in a niche with huge views/day (the "started 2 weeks ago, already 50M views" finder) | ~100/page |
| `niche_outliers` | Videos that beat their own channel's median by 3x+ across a niche's top channels | ~100 + 3/channel |
| `suggest_video_topics` | Proven outlier topics + winning title phrases + what people actually search | ~120 |
| `keyword_research` | Demand / competition / opportunity score (0-100) for a topic, related searches, top results | ~102 |
| `find_outliers` | Outlier videos for one channel, plus the title patterns they share | ~3-6 |
| `channel_stats` | Subs, views, channel age, uploads/week, median views, Shorts vs long-form mix | ~3 |
| `recent_videos` | Latest uploads sorted by newest / views / views-per-day / engagement | ~3 |
| `video_details` | Full stats, tags, title features, and how it compares to its channel | ~4 |
| `search_channels` | Channels for a niche or name with their numbers | ~101 |
| `trending_videos` / `list_categories` | Most-popular chart by country and category | 1-2 |
| `track_channel` / `check_performance` | Snapshots your channel, then reports subs/views gained, top movers, stalled uploads | ~3 |
| `list_tracked` / `untrack_channel` | Manage tracked channels | 0-1 |
| `quota_status` / `clear_cache` | See today's usage / force fresh data | 0 |

\*Google gives you **10,000 units per day for free**. That's roughly 60-90 searches plus thousands of
lookups. Answers are cached for 6 hours, so asking the same thing again costs nothing. A built-in guard stops
calls before you go over the limit and says so.

## Setup (Windows, about 5 minutes)

1. **Get a free API key**
   1. Open https://console.cloud.google.com/ and create a project (any name).
   2. Go to **APIs & Services → Library**, search **YouTube Data API v3**, and click **Enable**.
   3. Go to **APIs & Services → Credentials → Create credentials → API key**, then copy the key.
2. **Run `setup-windows.bat`** (double-click it). It creates a virtual environment, installs the
   dependencies, and opens `.env` so you can paste the key. Then it runs the tests and registers
   the server with Claude Code.
3. **Restart Claude Code** and run `/mcp`. You should see `youtube-strategy` listed.

### Connect to Claude manually (Mac/Linux, or if the script couldn't)

```bash
cd youtube-strategy-mcp
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp .env.example .env        # then put your key in it
claude mcp add youtube-strategy -s user -- "$PWD/.venv/bin/python" "$PWD/run_server.py"
```

**Claude Desktop:** add this to `claude_desktop_config.json` (on Windows, use the `.venv\Scripts\python.exe` paths):

```json
{
  "mcpServers": {
    "youtube-strategy": {
      "command": "C:\\path\\to\\youtube-strategy-mcp\\.venv\\Scripts\\python.exe",
      "args": ["C:\\path\\to\\youtube-strategy-mcp\\run_server.py"]
    }
  }
}
```

## Things to ask Claude

- "Find faceless channels under 60 days old blowing up in *animated history stories*."
- "What are the outlier videos in the *true crime animation* niche, and what do their titles have in common?"
- "Give me 10 video ideas for *space facts* backed by data, then run keyword research on the best 3."
- "Track my channel @MyHandle." Then a few days later: "How are my uploads performing?"

## Error handling

- A missing or bad key, an API that isn't enabled, or a restricted key: you get a plain message saying what to fix.
- Quota used up: a clear message with the reset time. Cached results still work.
- Network errors and YouTube 429/5xx responses: retried 3 times with backoff.
- Bad links, handles, regions or categories: you're told what's wrong and what's allowed.
- When a multi-channel scan hits a problem with one channel, that channel goes in an `errors` list and the rest of the scan still runs.
- Logs go to stderr, so they never corrupt the MCP stream.

## Development

```bash
python -m pytest -q tests     # 27 offline tests (a fake YouTube backend, no key needed)
```

Layout: `yt_strategy/config.py` (settings and .env), `youtube_client.py` (API, retries, cache, quota),
`analysis.py` (pure math: outliers, scores, patterns), `storage.py` (SQLite), `server.py` (MCP tools).
