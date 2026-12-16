# GigRadar one-time setup for Windows (PowerShell). Needs Python 3.11+ and Node.js 20+.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location "$root\backend"
if (-not (Test-Path ".venv")) { python -m venv .venv }
& ".\.venv\Scripts\python.exe" -m pip install --upgrade pip
& ".\.venv\Scripts\python.exe" -m pip install -r requirements.txt
Set-Location "$root\frontend"
npm ci
npx vite build --mode server
Write-Host "`nSetup complete. Start GigRadar with scripts\start.bat" -ForegroundColor Green
