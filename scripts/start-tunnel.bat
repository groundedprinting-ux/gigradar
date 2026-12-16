@echo off
REM Free HTTPS for iPhone GPS via a Cloudflare quick tunnel (no account needed).
REM 1) Install cloudflared once:  winget install --id Cloudflare.cloudflared
REM 2) Run scripts\start.bat in another window first.
REM 3) Open the https://....trycloudflare.com link this prints on your iPhone in Safari.
REM Strongly recommended: start the server with GIGRADAR_TOKEN set, because the link is public.
cloudflared tunnel --url http://localhost:8000
pause
