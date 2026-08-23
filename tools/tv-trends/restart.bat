@echo off
setlocal
cd /d "%~dp0"

echo Stopping anything on port 4177...
for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":4177" ^| findstr "LISTENING"') do (
  echo Killing PID %%P
  taskkill /PID %%P /T /F >nul 2>&1
)

echo.
echo Starting TV Trend Dashboard...
echo Open http://127.0.0.1:4177/
echo Leave this window open. Press Ctrl+C to stop.
echo.

call npm start
endlocal
