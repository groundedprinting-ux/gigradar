"""Local events: public iCalendar feeds the user subscribes to, plus manual events."""
from __future__ import annotations

import re
import time
from datetime import date, datetime, timedelta, timezone

from icalendar import Calendar

from .. import db, net
from ..geo import haversine_mi
from . import geocode

FEED_TTL = 6 * 3600
MAX_GEOCODES_PER_REFRESH = 10


def _to_dt(v) -> datetime | None:
    if v is None:
        return None
    v = v.dt if hasattr(v, "dt") else v
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=timezone.utc).astimezone()  # floating → local
    if isinstance(v, date):
        return datetime(v.year, v.month, v.day, 12, tzinfo=timezone.utc).astimezone()
    return None


def parse_ics(text: str, window_start: datetime, window_end: datetime) -> list[dict]:
    cal = Calendar.from_ical(text)
    out = []
    for ev in cal.walk("VEVENT"):
        start = _to_dt(ev.get("DTSTART"))
        if not start or not (window_start <= start <= window_end):
            continue
        end = _to_dt(ev.get("DTEND")) or start + timedelta(hours=3)
        geo = ev.get("GEO")
        item = {"title": str(ev.get("SUMMARY", "Event"))[:120], "start_ts": start.isoformat(), "end_ts": end.isoformat(),
                "location_text": str(ev.get("LOCATION", "") or "")[:200], "lat": None, "lon": None}
        if geo is not None:
            item["lat"], item["lon"] = float(geo.latitude), float(geo.longitude)
        out.append(item)
    return out


async def refresh_feed(feed: dict, near: tuple[float, float]) -> list[dict]:
    now = datetime.now(timezone.utc)

    async def loader():
        r = await net.fetch("GET", feed["url"], headers={"Accept": "text/calendar, */*"})
        items = parse_ics(r.text, now - timedelta(days=1), now + timedelta(days=9))
        geocoded = 0
        for it in items:
            if it["lat"] is None and it["location_text"] and geocoded < MAX_GEOCODES_PER_REFRESH:
                text = re.sub(r"\s+", " ", it["location_text"])
                try:
                    g = await geocode.geocode_text(text, near)
                    geocoded += 1
                    if g:
                        it["lat"], it["lon"] = g["lat"], g["lon"]
                except Exception:  # noqa: BLE001
                    pass
        return items, f"ics:{feed.get('label') or feed['url'][:40]}"

    try:
        c = await net.cached(f"ics:{feed['url']}", FEED_TTL, loader, stale_ok=3 * 86400)
        db.execute("UPDATE event_feeds SET last_fetch=?, last_error=? WHERE id=?",
                   (datetime.now().isoformat(timespec="seconds"), c.error, feed["id"]))
        for it in c.data:
            it["source"] = c.source
        return c.data
    except Exception as e:  # noqa: BLE001
        db.execute("UPDATE event_feeds SET last_error=? WHERE id=?", (str(e)[:300], feed["id"]))
        return []


async def get_events(lat: float, lon: float, radius_mi: float) -> net.Cached:
    now = datetime.now().astimezone()
    lo, hi = (now - timedelta(hours=12)).isoformat(), (now + timedelta(days=8)).isoformat()
    items = [dict(e, source="manual") for e in db.query("SELECT * FROM events WHERE start_ts BETWEEN ? AND ?", (lo[:16], hi[:16]))]
    errors = []
    for feed in db.query("SELECT * FROM event_feeds"):
        items += await refresh_feed(feed, (lat, lon))
        if feed.get("last_error"):
            errors.append(feed["last_error"])
    located = [e for e in items if e.get("lat") is not None and haversine_mi(lat, lon, e["lat"], e["lon"]) <= radius_mi + 5]
    unlocated = [e for e in items if e.get("lat") is None]
    c = net.Cached({"events": located, "unlocated": unlocated}, time.time(), False, "manual + ics feeds")
    c.error = "; ".join(errors) or None
    return c
