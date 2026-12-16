@echo off
REM Starts GigRadar on http://localhost:8000 (also reachable from your phone on the same Wi-Fi).
REM Optional: set GIGRADAR_TOKEN=your-secret before starting to require a password.
cd /d "%~dp0..\backend"
start "" http://localhost:8000
".venv\Scripts\python.exe" -m uvicorn app.main:app --host 0.0.0.0 --port 8000
pause
