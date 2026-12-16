"""GigRadar API server."""
from __future__ import annotations

import asyncio
import hmac
import io
import json
import time
import zipfile
from contextlib import asynccontextmanager
from datetime import date, datetime
from typing import Any

from fastapi import Body, FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles

from . import db, net, tracker
from .config import settings
from .geo import area_query_box
from .sources import census, events, geocode, holidays, overpass, routing, traffic, weather

@asynccontextmanager
async def lifespan(_app):
    db.connect()
    yield


app = FastAPI(title="GigRadar", version="1.0.0", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=2000)


@app.middleware("http")
async def auth_and_headers(request: Request, call_next):
    path = request.url.path
    if settings.token and path.startswith("/api/") and path != "/api/health":
        hdr = request.headers.get("authorization", "")
        supplied = hdr[7:] if hdr.lower().startswith("bearer ") else request.query_params.get("token", "")
        if not hmac.compare_digest(supplied.encode(), settings.token.encode()):
            return JSONResponse({"detail": "unauthorized"}, status_code=401)
    resp = await call_next(request)
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    if path.startswith("/api/"):
        resp.headers.setdefault("Cache-Control", "no-store")
    return resp


@app.exception_handler(ValueError)
async def _value_error(_: Request, exc: ValueError):
    return JSONResponse({"detail": str(exc)}, status_code=422)


def status(c: net.Cached | None, err: str | None = None) -> dict:
    if c is None:
        return {"ok": False, "error": err, "fetched_at": None, "stale": False, "source": None}
    return {"ok": True, "error": c.error, "fetched_at": c.fetched_at, "stale": c.stale, "source": c.source}


async def _safe(coro):
    try:
        return await coro, None
    except Exception as e:  # noqa: BLE001 - every source failure is reported, never hidden
        return None, str(e)


# ------------------------------------------------------------------ public data
@app.get("/api/health")
def health():
    return {"ok": True, "time": datetime.now().isoformat(timespec="seconds"), "auth_required": bool(settings.token)}


@app.get("/api/area")
async def area(lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=180),
               radius_mi: float = Query(10, ge=1, le=30), country: str = "US"):
    bbox, slat, slon = area_query_box(lat, lon, radius_mi)
    (pois, e1), (tracts, e2), (wx, e3), (hol, e4), (ev, e5), (cl, e6) = await asyncio.gather(
        _safe(overpass.get_pois(bbox)),
        _safe(census.get_tracts(bbox)) if country.upper() == "US" else _safe(_unavailable("Census data is US-only")),
        _safe(weather.get_weather(lat, lon)),
        _safe(holidays.get_holidays(country, date.today())),
        _safe(events.get_events(slat, slon, radius_mi)),
        _safe(traffic.get_closures(slat, slon, radius_mi, bbox)),
    )
    return {
        "query": {"center": [slat, slon], "bbox": bbox, "radius_mi": radius_mi, "generated_at": time.time()},
        "pois": pois.data if pois else [], "tracts": tracts.data if tracts else [],
        "weather": wx.data if wx else None, "holidays": hol.data if hol else [],
        "events": ev.data if ev else {"events": [], "unlocated": []}, "closures": cl.data if cl else [],
        "status": {"pois": status(pois, e1), "tracts": status(tracts, e2), "weather": status(wx, e3),
                   "holidays": status(hol, e4), "events": status(ev, e5), "closures": status(cl, e6),
                   "traffic_speed": {"ok": False, "error": "No free live traffic-speed feed; not used.", "source": None}},
        "attribution": ["© OpenStreetMap contributors (ODbL)", "U.S. Census Bureau TIGERweb",
                        (wx.data or {}).get("attribution") if wx else "Weather unavailable", "Caltrans CWWP2 (CA closures)"],
    }


async def _unavailable(msg: str):
    raise net.SourceError(msg)


@app.post("/api/route-table")
async def route_table(payload: dict = Body(...)):
    o = payload["origin"]
    dests = [(d[0], d[1]) for d in payload.get("destinations", [])]
    return await routing.table((o[0], o[1]), dests, enabled=db.get_settings().get("routing_enabled", True))


@app.get("/api/geocode/zip/{zipcode}")
async def geocode_zip(zipcode: str, country: str = "us"):
    try:
        return await geocode.zip_lookup(zipcode, country)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(404, f"Could not look up ZIP {zipcode}: {e}")


@app.get("/api/geocode/reverse")
async def geocode_reverse(lat: float, lon: float):
    try:
        return await geocode.reverse(lat, lon)
    except Exception as e:  # noqa: BLE001
        return {"label": None, "error": str(e)}


@app.get("/api/sources/status")
def sources_status():
    rows = db.query("SELECT source, MAX(fetched_at) AS last, COUNT(*) AS entries FROM http_cache GROUP BY source")
    return {"usage_today": net.usage_today(), "cache": rows,
            "limits": {"overpass_daily_cap": settings.overpass_daily_cap, "nominatim": "1 req/s",
                       "open-meteo": "<10k/day non-commercial", "osrm": "light use"}}


# ------------------------------------------------------------------ settings
@app.get("/api/settings")
def get_settings():
    return db.get_settings()


@app.put("/api/settings")
def put_settings(values: dict = Body(...)):
    return db.put_settings(values)


# ------------------------------------------------------------------ shifts & deliveries
@app.get("/api/shifts")
def list_shifts(limit: int = 500):
    return db.query("SELECT * FROM shifts ORDER BY date DESC, start_time DESC LIMIT ?", (limit,))


@app.post("/api/shifts")
def add_shift(r: dict = Body(...)):
    return {"id": tracker.insert("shifts", tracker.validate_shift(r))}


@app.put("/api/shifts/{sid}")
def edit_shift(sid: int, r: dict = Body(...)):
    tracker.update("shifts", sid, tracker.validate_shift(r))
    return {"ok": True}


@app.delete("/api/shifts/{sid}")
def del_shift(sid: int):
    db.execute("DELETE FROM shifts WHERE id=?", (sid,))
    return {"ok": True}


@app.get("/api/deliveries")
def list_deliveries(limit: int = 1000):
    return db.query("SELECT * FROM deliveries ORDER BY ts DESC LIMIT ?", (limit,))


@app.post("/api/deliveries")
def add_delivery(r: dict = Body(...)):
    return {"id": tracker.insert("deliveries", tracker.validate_delivery(r))}


@app.put("/api/deliveries/{did}")
def edit_delivery(did: int, r: dict = Body(...)):
    tracker.update("deliveries", did, tracker.validate_delivery(r))
    return {"ok": True}


@app.delete("/api/deliveries/{did}")
def del_delivery(did: int):
    db.execute("DELETE FROM deliveries WHERE id=?", (did,))
    return {"ok": True}


@app.get("/api/stats")
def get_stats():
    return tracker.stats()


@app.get("/api/history")
def history():
    """Compact history for the in-browser learning engine."""
    return {
        "shifts": db.query("SELECT date, platform, start_time, end_time, online_minutes, active_minutes, miles, earnings, tips, start_lat, start_lon, weather_code FROM shifts"),
        "deliveries": db.query("SELECT ts, platform, restaurant_name, osm_id, pickup_lat, pickup_lon, payout, tip, miles, duration_minutes, wait_minutes, weather_code FROM deliveries"),
        "restaurants": tracker.restaurant_stats(),
    }


# ------------------------------------------------------------------ restaurant prefs
@app.get("/api/restaurants/prefs")
def prefs():
    return db.query("SELECT * FROM restaurant_prefs")


@app.put("/api/restaurants/prefs/{osm_id}")
def set_pref(osm_id: str, r: dict = Body(...)):
    if r.get("status") not in ("favorite", "avoid"):
        raise HTTPException(422, "status must be favorite or avoid")
    db.execute("INSERT INTO restaurant_prefs(osm_id,name,status,note) VALUES(?,?,?,?) ON CONFLICT(osm_id) DO UPDATE SET name=excluded.name, status=excluded.status, note=excluded.note",
               (osm_id, r.get("name"), r["status"], r.get("note")))
    return {"ok": True}


@app.delete("/api/restaurants/prefs/{osm_id}")
def clear_pref(osm_id: str):
    db.execute("DELETE FROM restaurant_prefs WHERE osm_id=?", (osm_id,))
    return {"ok": True}


# ------------------------------------------------------------------ events
@app.get("/api/events")
def list_events():
    return {"events": db.query("SELECT * FROM events ORDER BY start_ts DESC LIMIT 200"),
            "feeds": db.query("SELECT * FROM event_feeds")}


@app.post("/api/events")
def add_event(r: dict = Body(...)):
    if not r.get("title") or not r.get("start_ts"):
        raise HTTPException(422, "title and start_ts are required")
    return {"id": db.execute("INSERT INTO events(title,start_ts,end_ts,lat,lon,expected_size) VALUES(?,?,?,?,?,?)",
                             (r["title"], r["start_ts"], r.get("end_ts"), r.get("lat"), r.get("lon"), r.get("expected_size", "medium")))}


@app.delete("/api/events/{eid}")
def del_event(eid: int):
    db.execute("DELETE FROM events WHERE id=?", (eid,))
    return {"ok": True}


@app.post("/api/event-feeds")
def add_feed(r: dict = Body(...)):
    url = (r.get("url") or "").strip()
    if not url.startswith(("https://", "http://", "webcal://")):
        raise HTTPException(422, "Feed URL must start with https:// or webcal://")
    url = url.replace("webcal://", "https://", 1)
    return {"id": db.execute("INSERT OR IGNORE INTO event_feeds(url,label) VALUES(?,?)", (url, r.get("label")))}


@app.delete("/api/event-feeds/{fid}")
def del_feed(fid: int):
    db.execute("DELETE FROM event_feeds WHERE id=?", (fid,))
    return {"ok": True}


# ------------------------------------------------------------------ import / export / delete
@app.get("/api/export/{table}.csv")
def export_csv(table: str):
    if table not in ("shifts", "deliveries"):
        raise HTTPException(404)
    return PlainTextResponse(tracker.to_csv(table), media_type="text/csv",
                             headers={"Content-Disposition": f'attachment; filename="gigradar_{table}_{date.today()}.csv"'})


@app.get("/api/export/template/{table}.csv")
def export_template(table: str):
    cols = tracker.SHIFT_COLS if table == "shifts" else tracker.DELIVERY_COLS
    return PlainTextResponse(",".join(cols) + "\n", media_type="text/csv",
                             headers={"Content-Disposition": f'attachment; filename="gigradar_{table}_template.csv"'})


@app.post("/api/import/{table}")
async def import_csv(table: str, file: UploadFile = File(...)):
    if table not in ("shifts", "deliveries"):
        raise HTTPException(404)
    raw = await file.read()
    if len(raw) > 10_000_000:
        raise HTTPException(413, "CSV too large (10 MB max)")
    return tracker.import_csv(table, raw.decode("utf-8", errors="replace"))


@app.get("/api/export/all.zip")
def export_all():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("shifts.csv", tracker.to_csv("shifts"))
        z.writestr("deliveries.csv", tracker.to_csv("deliveries"))
        z.writestr("settings.json", json.dumps(db.get_settings(), indent=2))
        z.writestr("restaurant_prefs.json", json.dumps(db.query("SELECT * FROM restaurant_prefs"), indent=2))
        z.writestr("events.json", json.dumps(db.query("SELECT * FROM events"), indent=2))
    return Response(buf.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="gigradar_export_{date.today()}.zip"'})


@app.delete("/api/data")
def delete_data(scope: str = "history"):
    """scope=history → shifts + deliveries; scope=all → also prefs, events, settings, cache."""
    tables = ["shifts", "deliveries"]
    if scope == "all":
        tables += ["restaurant_prefs", "events", "event_feeds", "settings", "http_cache", "geocode_cache", "api_usage"]
    with db.tx() as conn:
        for t in tables:
            conn.execute(f"DELETE FROM {t}")
    db.connect().execute("VACUUM")
    return {"deleted": tables}


# ------------------------------------------------------------------ frontend
dist = settings.frontend_dist
if dist.exists():
    if (dist / "assets").exists():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        f = (dist / path).resolve()
        if path and f.is_file() and dist.resolve() in f.parents:
            headers = {"Cache-Control": "no-cache"} if f.name in ("sw.js", "index.html", "manifest.webmanifest") else {}
            return FileResponse(f, headers=headers)
        if path.startswith("api/"):
            raise HTTPException(404)
        return FileResponse(dist / "index.html", headers={"Cache-Control": "no-cache"})
