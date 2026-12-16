# GigRadar data sources (checked 2026-12-16)

Every source below is free and needs no paid key. GigRadar never touches DoorDash or Uber Eats
systems: no scraping, no private APIs, no account logins. **All demand figures are predictions,
never verified platform demand.**

| Purpose | Source | Limits / terms (as checked) | How GigRadar complies | Fallback |
|---|---|---|---|---|
| Restaurants, malls, schools, hospitals, warehouses, offices, parking | **Overpass API** (OpenStreetMap data, ODbL) `overpass-api.de` | ~10,000 queries/day and 1 GB/day for one-off use; regular apps should stay ~100x lower (<100 queries, <10 MB per day). Must send identifying User-Agent. | One query per area, cached 24 h in SQLite; any cached area that *contains* the new one is reused; daily self-cap (default 60) enforced in the DB; min 2 s between calls; custom User-Agent. | Mirror `overpass.private.coffee`, then stale cache (up to 30 days, labelled stale). |
| Current + 7-day hourly weather | **Open-Meteo** `api.open-meteo.com` | No key. Free tier is for **non-commercial use**, <10,000 calls/day, 5,000/h, 600/min, CC BY 4.0 attribution. | Cached 30 min per ~3-mile cell → a few dozen calls/day at most. Attribution shown in the app. | **US National Weather Service** `api.weather.gov` (public domain, any use). If you consider your use commercial, set `GIGRADAR_WEATHER_PRIMARY=nws`. |
| Population & household density | **US Census TIGERweb** `Census2020/Tracts_Blocks/MapServer/0` (2020 tracts: POP100, HU100, AREALAND, CENTLAT/LON) | Public US government service, no key. | Cached 90 days (census data doesn't change). Only tract attributes, no geometry. | None needed often; if unavailable the population factor is dropped and its weight redistributed. Non-US locations: factor unavailable. |
| Holidays | **Computed locally** (5 U.S.C. 6103 federal holiday rules + delivery-relevant observances: Super Bowl Sunday, Valentine's, Mother's Day, Halloween, NYE…) | No network. | — | Non-US: Nager.Date v3 (free; note its v3 API is announced to end 2027-01-31 — GigRadar handles failure by marking holidays unavailable). |
| Local events | **Public iCalendar (.ics) feeds** you add (most city / venue / college calendars publish them) + events you enter manually | Standard public feeds. | Fetched every 6 h, cached. Locations geocoded with Nominatim (≤1 req/s, ≤10 per refresh, cached forever). | Manual events. |
| ZIP → coordinates | **Zippopotam.us** | Free, no key. | Cached 1 year. | Nominatim postal-code search. |
| Place names (reverse geocode) | **Nominatim** (OSMF) | Max **1 request/second** for the whole app, identifying User-Agent, attribution, cache results. | Global 1.1 s throttle, cached per ~0.6-mile cell for 30 days. | Coordinates shown instead. |
| Travel time | **OSRM demo server** `router.project-osrm.org` | Demo service: light, non-commercial use only, may be offline. | Only the top ≤8 zones, one `table` call, cached 15 min; origin rounded to ~0.6 mi. Off by default can be toggled. | Straight-line distance × 1.35 road factor at 28 mph average (labelled *estimate*). |
| Road closures | **Caltrans CWWP2 Lane Closure System** JSON (`cwwp2.dot.ca.gov/data/d{N}/lcs/lcsStatusD{NN}.json`), updated every 5 min, free | Caltrans Conditions of Use. | California only; cached 10 min; only active closures (started, not ended/cancelled) near you. | Outside California: "traffic data unavailable". |
| Live traffic speed | — | No free, legal, nationwide live-speed feed exists. | Shown as **unavailable**; never invented. | — |
| Map tiles | **OpenStreetMap standard tiles** (default) or **CARTO Dark Matter** (needs a free CARTO key) | OSM: interactive viewing OK, attribution, valid Referer, **no prefetching / offline tile caching**. CARTO: free key, attribution. | Tiles are loaded only for the visible map; the service worker explicitly does **not** cache tiles; dark look for OSM tiles done with a CSS filter. Tile URL is configurable. | Switch provider in Settings. |
| Your history | Your own manual entries / CSV imports | — | Stored only in your SQLite file. | — |

## What GigRadar cannot know
- Actual order volume, surge/peak pay, or which restaurant has orders right now — those live only
  inside DoorDash/Uber Eats and have no authorized public API. GigRadar labels every score as
  "predicted" and shows its confidence and the factors used.
- Restaurant hours exist only where OSM volunteers tagged `opening_hours`. Restaurants without hours
  are shown as "hours unknown" and excluded from the open-restaurant factor (never assumed open).
