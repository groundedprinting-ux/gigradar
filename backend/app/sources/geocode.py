"""ZIP and reverse geocoding: Zippopotam.us, Nominatim (≤1 req/s, cached, attribution)."""
from __future__ import annotations

import json
import time

from .. import db, net
from ..geo import snap


def _gc_get(key: str, max_age: float):
    r = db.query("SELECT body, fetched_at FROM geocode_cache WHERE key=?", (key,))
    if r and time.time() - r[0]["fetched_at"] < max_age:
        return json.loads(r[0]["body"])
    return None


def _gc_put(key: str, body) -> None:
    db.execute("INSERT INTO geocode_cache(key,body,fetched_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET body=excluded.body, fetched_at=excluded.fetched_at",
               (key, json.dumps(body), time.time()))


async def zip_lookup(zipcode: str, country: str = "us") -> dict:
    zipcode = zipcode.strip()
    key = f"zip:{country}:{zipcode}"
    if (hit := _gc_get(key, 365 * 86400)):
        return hit
    try:
        j = (await net.fetch("GET", f"https://api.zippopotam.us/{country}/{zipcode}")).json()
        p = j["places"][0]
        res = {"lat": float(p["latitude"]), "lon": float(p["longitude"]),
               "label": f"{p['place name']}, {p.get('state abbreviation', '')} {zipcode}".strip(), "source": "zippopotam.us"}
    except Exception:  # noqa: BLE001
        net.bump_usage("nominatim")
        j = (await net.fetch("GET", "https://nominatim.openstreetmap.org/search",
                             params={"postalcode": zipcode, "country": country, "format": "jsonv2", "limit": 1})).json()
        if not j:
            raise net.SourceError(f"ZIP {zipcode} not found")
        res = {"lat": float(j[0]["lat"]), "lon": float(j[0]["lon"]), "label": j[0].get("display_name", zipcode)[:80],
               "source": "nominatim"}
    _gc_put(key, res)
    return res


async def reverse(lat: float, lon: float) -> dict:
    slat, slon = snap(lat, 0.01), snap(lon, 0.01)
    key = f"rev:{slat},{slon}"
    if (hit := _gc_get(key, 30 * 86400)):
        return hit
    net.bump_usage("nominatim")
    j = (await net.fetch("GET", "https://nominatim.openstreetmap.org/reverse",
                         params={"lat": slat, "lon": slon, "format": "jsonv2", "zoom": 14, "addressdetails": 1})).json()
    a = j.get("address", {})
    city = a.get("city") or a.get("town") or a.get("village") or a.get("hamlet") or a.get("county") or ""
    area = a.get("neighbourhood") or a.get("suburb") or ""
    res = {"label": ", ".join(x for x in [area, city, a.get("state", "")] if x), "city": city,
           "country_code": (a.get("country_code") or "").upper(), "source": "nominatim"}
    _gc_put(key, res)
    return res


async def geocode_text(text: str, near: tuple[float, float] | None = None) -> dict | None:
    key = f"q:{text.strip().lower()}"
    hit = _gc_get(key, 3650 * 86400)
    if hit is not None:
        return hit or None
    params = {"q": text, "format": "jsonv2", "limit": 1}
    if near:
        lat, lon = near
        params.update({"viewbox": f"{lon-0.6},{lat+0.6},{lon+0.6},{lat-0.6}", "bounded": 1})
    net.bump_usage("nominatim")
    j = (await net.fetch("GET", "https://nominatim.openstreetmap.org/search", params=params)).json()
    res = {"lat": float(j[0]["lat"]), "lon": float(j[0]["lon"])} if j else {}
    _gc_put(key, res)
    return res or None
