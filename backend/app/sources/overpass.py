"""OpenStreetMap points of interest through the Overpass API (ODbL data)."""
from __future__ import annotations

import json
import time

from .. import db, net
from ..config import settings
from ..geo import contains

ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]
TTL = 24 * 3600
STALE_OK = 30 * 86400

FOOD = {"restaurant", "fast_food", "cafe", "food_court", "ice_cream"}


def build_query(bbox: tuple) -> str:
    s, w, n, e = bbox
    return f"""[out:json][timeout:90][bbox:{s},{w},{n},{e}];
(
  nwr["amenity"~"^(restaurant|fast_food|cafe|food_court|ice_cream)$"];
  nwr["shop"~"^(mall|department_store|supermarket)$"];
  nwr["landuse"="retail"]["name"];
  nwr["amenity"~"^(school|university|college|hospital)$"];
  nwr["building"="warehouse"]["name"];
  nwr["industrial"~"^(warehouse|distribution)$"];
  nwr["office"]["name"];
  nwr["amenity"="parking"]["access"!~"^(private|no|customers_only)$"];
  node["place"~"^(city|town)$"];
);
out tags center qt;"""


def classify(tags: dict) -> str | None:
    a = tags.get("amenity")
    if tags.get("place") in {"city", "town"}:
        return "place"
    if a in FOOD:
        return "food"
    if a == "parking":
        return "parking"
    if a in {"school", "university", "college"}:
        return "education"
    if a == "hospital":
        return "hospital"
    if tags.get("shop") in {"mall", "department_store"} or tags.get("landuse") == "retail":
        return "shopping"
    if tags.get("shop") == "supermarket":
        return "grocery"
    if tags.get("building") == "warehouse" or tags.get("industrial") in {"warehouse", "distribution"}:
        return "warehouse"
    if "office" in tags:
        return "office"
    return None


KEEP = ("name", "population", "place", "brand", "cuisine", "amenity", "opening_hours", "shop", "addr:street", "addr:housenumber",
        "addr:city", "takeaway", "delivery", "drive_through", "capacity")


def normalize(raw: dict) -> list[dict]:
    out = []
    for el in raw.get("elements", []):
        tags = el.get("tags") or {}
        kind = classify(tags)
        if not kind:
            continue
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lon = el.get("lon") or (el.get("center") or {}).get("lon")
        if lat is None or lon is None:
            continue
        item = {"id": f"{el['type'][0]}{el['id']}", "kind": kind, "lat": round(lat, 6), "lon": round(lon, 6)}
        if kind == "parking":
            item["capacity"] = tags.get("capacity")
        else:
            item.update({k.replace("addr:", "addr_"): tags[k] for k in KEEP if k in tags})
        out.append(item)
    return out


def _reuse_cached(bbox: tuple, allow_stale: bool) -> net.Cached | None:
    now = time.time()
    rows = db.query("SELECT * FROM http_cache WHERE key LIKE 'overpass2:%' ORDER BY fetched_at DESC")
    for r in rows:
        if not r["bbox"]:
            continue
        cb = tuple(json.loads(r["bbox"]))
        fresh = r["expires_at"] >= now
        if contains(cb, bbox) and (fresh or (allow_stale and r["expires_at"] + STALE_OK >= now)):
            data = [p for p in json.loads(r["body"]) if bbox[0] <= p["lat"] <= bbox[2] and bbox[1] <= p["lon"] <= bbox[3]]
            return net.Cached(data, r["fetched_at"], not fresh, r["source"])
    return None


async def get_pois(bbox: tuple) -> net.Cached:
    hit = _reuse_cached(bbox, allow_stale=False)
    if hit:
        return hit
    q = build_query(bbox)
    errors = []
    for url in ENDPOINTS:
        try:
            net.bump_usage("overpass", cap=settings.overpass_daily_cap)
            r = await net.fetch("POST", url, data={"data": q}, retries=1)
            pois = normalize(r.json())
            source = f"overpass ({url.split('/')[2]})"
            net.cache_put(f"overpass2:{bbox}", source, pois, TTL, bbox)
            return net.Cached(pois, time.time(), False, source)
        except net.QuotaExceeded as e:
            errors.append(str(e))
            break
        except Exception as e:  # noqa: BLE001
            errors.append(f"{url}: {e}")
    stale = _reuse_cached(bbox, allow_stale=True)
    if stale:
        stale.error = "; ".join(errors)
        return stale
    raise net.SourceError("; ".join(errors))
