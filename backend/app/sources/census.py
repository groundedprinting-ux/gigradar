"""2020 Census tract population/housing via the Census Bureau's public TIGERweb service."""
from __future__ import annotations

from .. import net

URL = "https://tigerweb.geo.census.gov/arcgis/rest/services/Census2020/Tracts_Blocks/MapServer/0/query"
TTL = 90 * 86400


def normalize(j: dict) -> list[dict]:
    out = []
    for f in j.get("features", []):
        a = f.get("attributes", {})
        try:
            lat, lon = float(a["CENTLAT"]), float(a["CENTLON"])
            land_km2 = float(a.get("AREALAND") or 0) / 1e6
        except (KeyError, TypeError, ValueError):
            continue
        pop = float(a.get("POP100") or 0)
        out.append({
            "geoid": a.get("GEOID"), "lat": lat, "lon": lon, "pop": pop, "housing": float(a.get("HU100") or 0),
            "land_km2": round(land_km2, 4), "density_km2": round(pop / land_km2, 1) if land_km2 > 0 else 0,
        })
    return out


async def get_tracts(bbox: tuple) -> net.Cached:
    s, w, n, e = bbox

    async def loader():
        net.bump_usage("census", cap=500)
        r = await net.fetch("GET", URL, params={
            "where": "1=1", "geometry": f"{w},{s},{e},{n}", "geometryType": "esriGeometryEnvelope",
            "inSR": 4326, "spatialRel": "esriSpatialRelIntersects",
            "outFields": "GEOID,POP100,HU100,AREALAND,CENTLAT,CENTLON", "returnGeometry": "false", "f": "json",
        })
        j = r.json()
        if "error" in j:
            raise net.SourceError(str(j["error"]))
        return normalize(j), "us-census-tigerweb-2020"

    return await net.cached(f"census:{bbox}", TTL, loader, stale_ok=365 * 86400)
