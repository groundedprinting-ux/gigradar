"""Road closures: Caltrans CWWP2 Lane Closure System (California only, free, 5-minute updates).
No free nationwide live-speed feed exists, so speeds are reported as unavailable, never invented."""
from __future__ import annotations

import time

from .. import net
from ..geo import haversine_mi, intersects

# Rough district extents (south, west, north, east) used only to decide which feeds to fetch.
DISTRICTS = {
    1: (38.7, -124.5, 42.0, -122.3), 2: (39.5, -123.2, 42.0, -119.9), 3: (38.0, -122.5, 40.5, -119.9),
    4: (36.9, -123.1, 38.9, -121.2), 5: (34.3, -121.9, 37.3, -119.4), 6: (35.0, -120.9, 37.8, -117.9),
    7: (33.7, -119.5, 34.9, -117.6), 8: (33.4, -117.8, 35.8, -114.1), 9: (35.0, -119.7, 38.7, -115.6),
    10: (36.8, -121.6, 38.9, -119.2), 11: (32.5, -117.6, 33.6, -114.4), 12: (33.3, -118.15, 33.95, -117.4),
}
TTL = 10 * 60


def _truthy(v) -> bool:
    return str(v).lower() == "true"


def parse_lcs(j: dict, now: float) -> list[dict]:
    out = []
    data = j.get("data", [])
    if isinstance(data, dict):
        data = [data]
    for rec in data:
        lcs = rec.get("lcs", rec)
        try:
            c = lcs["closure"]
            b = lcs["location"]["begin"]
            ts = c.get("closureTimestamp", {})
            start = float(ts.get("closureStartEpoch") or 0)
            end = float(ts.get("closureEndEpoch") or 0)
            if _truthy((c.get("code1022") or {}).get("isCode1022")) or _truthy((c.get("code1098") or {}).get("isCode1098")):
                continue
            started = _truthy((c.get("code1097") or {}).get("isCode1097"))
            if not (started or (start and start <= now and (not end or end >= now))):
                continue
            lat, lon = float(b["beginLatitude"]), float(b["beginLongitude"])
        except (KeyError, TypeError, ValueError):
            continue
        out.append({"id": lcs.get("index"), "lat": lat, "lon": lon, "route": b.get("beginRoute"),
                    "location": b.get("beginLocationName"), "type": c.get("typeOfClosure"),
                    "facility": c.get("facility"), "lanes_closed": c.get("lanesClosed"),
                    "ends": ts.get("closureEndDate", "") + " " + ts.get("closureEndTime", "")})
    return out


async def get_closures(lat: float, lon: float, radius_mi: float, bbox: tuple) -> net.Cached:
    districts = [d for d, box in DISTRICTS.items() if intersects(box, bbox)]
    if not districts:
        c = net.Cached([], time.time(), False, "unavailable outside California")
        c.error = "No free road-closure feed configured for this region"
        return c
    closures, errors, sources = [], [], []
    for d in districts:
        async def loader(d=d):
            net.bump_usage("caltrans-lcs", cap=1000)
            r = await net.fetch("GET", f"https://cwwp2.dot.ca.gov/data/d{d}/lcs/lcsStatusD{d:02d}.json")
            return parse_lcs(r.json(), time.time()), f"caltrans-lcs-d{d}"
        try:
            c = await net.cached(f"lcs:{d}", TTL, loader, stale_ok=2 * 3600)
            closures += c.data
            sources.append(c.source)
        except Exception as e:  # noqa: BLE001
            errors.append(f"D{d}: {e}")
    if not sources:
        raise net.SourceError("; ".join(errors))
    near = [x for x in closures if haversine_mi(lat, lon, x["lat"], x["lon"]) <= radius_mi + 3]
    c = net.Cached(near, time.time(), False, ", ".join(sources) or "caltrans-lcs")
    c.error = "; ".join(errors) or None
    return c
