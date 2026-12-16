# GigRadar architecture

```
 iPhone (PWA) / Windows browser
 ┌───────────────────────────────────────────────┐
 │ React + TypeScript + Tailwind + Leaflet       │
 │  • GPS / ZIP location                          │
 │  • Scoring engine (lib/scoring.ts) ← transparent rules, runs every minute
 │  • Schedule planner, relocation, calculator     │
 │  • IndexedDB: last area snapshot (offline view)│
 │    + outbox for entries made while offline     │
 │  • Service worker: app shell only (no tiles)   │
 └──────────────┬────────────────────────────────┘
                │ HTTPS (Cloudflare Tunnel / Tailscale / local)
 ┌──────────────▼────────────────────────────────┐
 │ FastAPI (backend/app)                          │
 │  • /api/area  → one bundle of all public data  │
 │  • Source adapters with cache, rate limit,     │
 │    daily quotas, mirror + stale fallback       │
 │  • Shifts / deliveries / prefs / events CRUD   │
 │  • CSV import/export, full JSON export, delete │
 │  • Optional bearer token (GIGRADAR_TOKEN)      │
 │  • Serves the built frontend                    │
 └──────────────┬────────────────────────────────┘
                │
        SQLite (data/gigradar.db)
```

**Why scoring runs in the browser:** it re-scores every minute as the clock, GPS position, weather
and open/closed status change, without extra server calls, and keeps working from the cached
snapshot when you lose signal. The backend is the data gatekeeper (caching, quotas, privacy) and the
system of record for your history.

**Privacy:** coordinates sent to third parties for area data are rounded to a ~3.5-mile grid
(0.05°). Only OSRM routing gets a ~0.6-mile-rounded origin. Your precise GPS track is never stored —
only the pickup location you choose to save with a delivery.

## Scoring (0–100 per zone)
Zones are grid cells (size depends on radius). For each cell:

| Factor | Default weight | Data | Unavailable when |
|---|---|---|---|
| Restaurant density | 20 | OSM restaurants/fast food/cafes within 1.2 km, log-scaled vs. 95th percentile of the area | POIs failed to load |
| Time of day & historical demand | 25 | Meal-time curve (labelled *heuristic*) blended with your earnings-by-hour once you have ≥ 8 shifts covering that hour | never (heuristic) |
| Open restaurants | 15 | Restaurants open *now* per OSM `opening_hours` | < 25 % of nearby restaurants have hours |
| Residential population | 10 | 2020 Census population within 3 km | Census failed / non-US |
| Weather | 10 | Rain, heat, cold from Open-Meteo/NWS | weather failed |
| Events & holidays | 5 | Holiday rules + your events within 3 km | never (holidays computed locally) |
| Personal history | 15 | Your $/active-hour for pickups within 1.5 km vs. your overall | < 5 deliveries nearby |

Score = Σ(weightᵢ·scoreᵢ) / Σ(weightᵢ) over **available** factors (weights redistributed, nothing
invented). Confidence = available-weight share × data-quality penalties (heuristic time curve,
unknown hours share, small samples). Confidence < 35 → gray "insufficient data".

Zone **ranking** additionally applies distance, fuel + maintenance cost, unpaid relocation time,
active road closures and parking knowledge (see `lib/relocation.ts`).
