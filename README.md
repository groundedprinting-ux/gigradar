# GigRadar: delivery driver intelligence (free and self-hosted)

GigRadar helps you decide **where to wait, when to work, and which orders to take** on DoorDash and
Uber Eats. It uses only free public data and your own records. It has no subscriptions, no paid APIs
and no platform logins.

> **Important:** every demand score is a *prediction* built from public data and your history.
> GigRadar cannot see real orders, surge pay or a restaurant's queue. No authorized public API
> exposes them, so the app never claims to.

## What's inside
| Screen | What it does |
|---|---|
| **Home** | Current predicted demand with reasons and confidence, best move (stay, relocate or wait), best upcoming window, mini heatmap, top 5 zones, today's hourly forecast, earnings snapshot, quick calculator, data freshness |
| **Map** | Leaflet heatmap (red, orange, yellow, green, gray = not enough data), numbered hotspots, restaurants (open, closed or unknown), shopping centers, schools/hospitals/warehouses/offices, Caltrans road closures, radius of 3/5/10/15/25 mi. Tap a cell to see its factor breakdown. |
| **Schedule** | 7-day × 24-hour demand grid; shift plans for morning, evening, split, full day, max earnings and minimum driving; break suggestions; where to be at the start of each block |
| **Food** | Ranked restaurants and clusters with distance, hours, category, nearby population, and your deliveries, average pay and wait time there. You can mark favorites and restaurants to avoid. |
| **Earnings** | Log shifts or single deliveries (works offline and syncs later). See daily, weekly and monthly gross and net pay, $/hr, $/active hr, $/mi, fuel (entered or estimated) and maintenance, plus platform comparison, your best hours, seasonality and rain effect. CSV import/export. |
| **Tools** | Order profitability calculator (Accept / Consider / Decline against your own minimums) and a relocation planner that weighs fuel, wear, unpaid drive time and how much of the rush is left |
| **Settings** | Vehicle costs, thresholds, scoring weights, home location, map tiles, routing, local events and public .ics calendar feeds, access token, export, delete history or everything, API usage |

Read `docs/DATA_SOURCES.md` (verified sources and limits), `docs/ARCHITECTURE.md` (how scoring
works) and `docs/SCHEMA_AND_PLAN.md`.

## Phone-only (no computer): the default
The app in `frontend/` runs **entirely on your phone**. It fetches OpenStreetMap, Census, weather and
Caltrans data directly from the phone and stores your shifts and deliveries in the phone's own storage.
It is published as a static site on GitHub Pages: open the link in Safari, tap **Share → Add to Home
Screen**, and allow location when asked.

- To keep your data, install it to the Home Screen. iOS may clear storage for sites you haven't installed.
- Use **Settings → Back up everything** now and then. It saves one file you can restore later or on a
  new phone.
- Phone mode can't read .ics calendar feeds, because most calendar sites block that from browsers.
  Add events by hand instead. Caltrans closures show only if Caltrans allows browser access;
  otherwise they're listed as unavailable.
- To update the hosted copy: `cd frontend && VITE_BASE=/gigradar/ npm run build`, then publish `dist/` to the `gh-pages` branch.

## Optional: run the PC server instead
The FastAPI backend is optional. Build the frontend in server mode with `VITE_SERVER=1 npm run build`.
The server adds calendar feeds, SQLite storage and access from several devices.

## Install on Windows
1. Install **Python 3.11+** (python.org; tick "Add to PATH") and **Node.js 20+ LTS** (nodejs.org).
2. Unzip GigRadar somewhere such as `C:\GigRadar`.
3. Double-click **`scripts\setup.bat`** (one time, about 2 minutes). It builds server mode.
4. Double-click **`scripts\start.bat`**. Your browser opens at http://localhost:8000.
5. Open **Settings**. Enter your fuel price, MPG, minimum $/hr and $/mile, and set your home location.

macOS/Linux: `scripts/setup.sh`, then `scripts/start.sh`. Docker: `docker build -t gigradar . && docker run -p 8000:8000 -v gigradar:/data gigradar`.

## Use it on your iPhone (HTTPS is needed for GPS)
iPhones only share GPS with HTTPS sites. Two free options:

**A. Cloudflare quick tunnel (simplest, no account)**
1. On the PC: `winget install --id Cloudflare.cloudflared`
2. Set a password, then start the app:
   `set GIGRADAR_TOKEN=pick-a-long-secret` and then `scripts\start.bat` (in the same window)
3. Run `scripts\start-tunnel.bat`. It prints an `https://xxxx.trycloudflare.com` link.
4. On the iPhone, open that link in **Safari**, enter your token, then tap **Share → Add to Home Screen**.
   The quick-tunnel link changes each time you start it. A free named Cloudflare tunnel gives you a
   permanent address.

**B. Tailscale (private, permanent address)**: install Tailscale (free personal plan) on the PC and
the iPhone, run `tailscale serve --bg 8000` on the PC, and open the `https://<pc-name>.<tailnet>.ts.net`
address on the phone.

Without HTTPS, everything still works with **ZIP code entry**; only live GPS needs HTTPS.
Your PC must be on and running GigRadar. If you lose signal, the phone keeps the last snapshot, and
entries you log are queued and synced later.

## How the score works (short version)
Each zone scores 0–100 from these weighted factors (weights are adjustable):
restaurant density 20 · time of day + your history 25 · open restaurants 15 · population 10 ·
weather 10 · events and holidays 5 · your history in that zone 15.
If a factor has no data, for example missing restaurant hours, census data outside the US, or too
few of your own deliveries, it is **dropped and its weight redistributed**. Nothing is filled in.
Confidence drops accordingly, and below 35 the zone turns gray. Every zone lists the factors that
drove its score.

Learning: once you log shifts with start and end times, the generic meal-time curve gradually gives
way to your real $/hour by weekday and hour (up to 80%). Zones where you have logged 5 or more
deliveries get a personal-history factor. Rain-vs-dry earnings adjust the weather factor. There is
deliberately no machine learning until you have hundreds of real deliveries.

## Configuration (optional environment variables)
See `.env.example`: `GIGRADAR_TOKEN`, `GIGRADAR_CONTACT` (your email for the OSM User-Agent, as their
policies request), `GIGRADAR_WEATHER_PRIMARY=nws`, `GIGRADAR_OVERPASS_DAILY_CAP`, `GIGRADAR_OSRM=0`.

**Open-Meteo's free tier is for non-commercial use.** If you consider your use commercial, set
`GIGRADAR_WEATHER_PRIMARY=nws` to use the US National Weather Service (public domain) instead.

## Privacy
- Everything is stored in one SQLite file on your PC: `backend/data/gigradar.db`.
- Public-data lookups send a location rounded to about 3.5 miles. Routing sends about 0.5 miles.
  Your GPS track is never stored.
- No DoorDash or Uber Eats credentials are ever requested. Nothing interacts with your platform accounts.
- Settings → *Export everything* gives you a zip. *Delete history* and *Delete everything* wipe the data.

## Development and tests
```
cd backend && pip install -r requirements-dev.txt && python -m pytest      # 11 API/data-source tests (mocked HTTP)
cd frontend && npm ci && npm test                                         # 21 scoring/schedule/calculator tests
npm run dev   # UI on :5173 proxied to the API on :8000
```

## Known limits
- No free, legal source of live traffic speeds or real platform demand exists, so the app reports
  them as unavailable.
- Restaurant hours depend on OpenStreetMap volunteers. In many areas a third or less have hours.
  You can add missing hours at openstreetmap.org; it helps every user.
- Road closures cover California only (Caltrans).
- City event calendars aren't standardized. Add any public .ics feed, or enter events by hand.
- The Nager.Date holiday API is used only for non-US locations. Its v3 endpoint is announced to end
  in January 2027. US holidays are computed locally.
