@echo off
setlocal
cd /d "%~dp0"
echo === YouTube Strategy MCP setup ===

where python >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Python not found. Install Python 3.10+ from https://www.python.org/downloads/ and tick "Add to PATH".
  pause & exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
  echo Creating virtual environment...
  python -m venv .venv || (echo [ERROR] Could not create .venv & pause & exit /b 1)
)

echo Installing dependencies...
".venv\Scripts\python.exe" -m pip install --upgrade pip >nul
".venv\Scripts\python.exe" -m pip install -r requirements.txt || (echo [ERROR] pip install failed & pause & exit /b 1)

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo.
  echo [ACTION NEEDED] Opening .env - paste your YouTube API key after YOUTUBE_API_KEY= and save.
  notepad ".env"
)

echo Running self-tests...
".venv\Scripts\python.exe" -m pytest -q tests || (echo [WARN] Some tests failed - see above.)

where claude >nul 2>nul
if errorlevel 1 (
  echo.
  echo Claude Code CLI not found on PATH. Add the server manually - see README.md, "Connect to Claude".
) else (
  echo Registering with Claude Code...
  claude mcp remove youtube-strategy -s user >nul 2>nul
  claude mcp add youtube-strategy -s user -- "%~dp0.venv\Scripts\python.exe" "%~dp0run_server.py"
)

echo.
echo Done. Restart Claude, then ask: "use youtube-strategy to find rising faceless channels in animated stories"
pause
