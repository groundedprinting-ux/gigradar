# Database schema (SQLite, `backend/data/gigradar.db`)

| Table | Purpose | Key columns |
|---|---|---|
| `settings` | user settings (JSON values) | key PK, value |
| `shifts` | one row per work session | id, date, platform (`doordash`/`ubereats`/`both`), start_time, end_time, online_minutes, active_minutes, miles, fuel_cost, earnings, tips, notes, start_lat/lon |
| `deliveries` | one row per order (optional detail) | id, ts, platform, restaurant_name, osm_id, pickup_lat/lon, payout, tip, miles, duration_minutes, wait_minutes, notes |
| `restaurant_prefs` | favorites / avoid | osm_id PK, name, status (`favorite`/`avoid`), note |
| `events` | manual local events | id, title, start_ts, end_ts, lat, lon, expected_size |
| `event_feeds` | public .ics URLs | id, url, label, last_fetch, last_error |
| `http_cache` | cached public data | key PK, source, fetched_at, expires_at, bbox, body |
| `api_usage` | per-source daily call counters (quota enforcement) | source+day PK, count |
| `geocode_cache` | geocode results | key PK, body, fetched_at |

All money in USD, distances in miles, times ISO-8601 local.

# Phased implementation plan (as built)

1. **Phase 1 – Data layer:** source adapters (Overpass, Open-Meteo/NWS, TIGERweb, holidays, ICS
   events, Zippopotam/Nominatim, OSRM, Caltrans LCS) with cache, quotas, fallbacks. Tests with
   mocked HTTP.
2. **Phase 2 – Storage & tracker API:** shifts/deliveries CRUD, stats, CSV import/export, delete-all,
   settings, prefs, events. Tests.
3. **Phase 3 – Scoring engine:** transparent rules, weight redistribution, confidence,
   explanations. Unit tests.
4. **Phase 4 – UI:** dashboard, live map/heatmap, schedule, restaurants, earnings, calculator,
   relocation, settings. Mobile-first dark UI.
5. **Phase 5 – PWA/offline & deployment:** manifest, service worker (no tile caching), IndexedDB
   snapshot + offline outbox, Windows/macOS/Linux start scripts, HTTPS via Cloudflare Tunnel or
   Tailscale.
6. **Phase 6 – Learning:** as history grows, the time-of-day factor blends toward your actual
   $/hour by weekday+hour, per-zone history factor activates, per-restaurant wait/earnings
   appear. Machine learning deliberately deferred until there is enough real data (≥ several
   hundred deliveries).
