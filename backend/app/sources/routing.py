"""Travel time: OSRM demo server (light non-commercial use) with a transparent estimate fallback."""
from __future__ import annotations

from .. import net
from ..config import settings
from ..geo import haversine_mi, snap

ROAD_FACTOR = 1.35
AVG_MPH = 28.0


def estimate(origin: tuple[float, float], dests: list[tuple[float, float]]) -> list[dict]:
    out = []
    for d in dests:
        mi = haversine_mi(*origin, *d) * ROAD_FACTOR
        out.append({"miles": round(mi, 2), "minutes": round(mi / AVG_MPH * 60 + 2, 1), "method": "estimate"})
    return out


async def table(origin: tuple[float, float], dests: list[tuple[float, float]], enabled: bool = True) -> dict:
    dests = dests[:8]
    if not dests:
        return {"results": [], "source": "none"}
    if not (enabled and settings.osrm_enabled):
        return {"results": estimate(origin, dests), "source": "estimate (routing disabled)"}
    o = (snap(origin[0], 0.008), snap(origin[1], 0.008))  # ~0.5 mi privacy rounding
    ds = [(round(a, 4), round(b, 4)) for a, b in dests]
    coords = ";".join(f"{lon},{lat}" for lat, lon in [o, *ds])
    key = f"osrm:{coords}"

    async def loader():
        net.bump_usage("osrm", cap=300)
        r = await net.fetch("GET", f"https://router.project-osrm.org/table/v1/driving/{coords}",
                            params={"sources": 0, "annotations": "duration,distance"})
        j = r.json()
        if j.get("code") != "Ok":
            raise net.SourceError(j.get("message", "osrm error"))
        res = []
        for i in range(1, len(ds) + 1):
            dur, dist = j["durations"][0][i], j["distances"][0][i]
            if dur is None:
                res.append(estimate(o, [ds[i - 1]])[0])
            else:
                res.append({"miles": round(dist / 1609.34, 2), "minutes": round(dur / 60, 1), "method": "osrm"})
        return res, "osrm (no live traffic)"

    try:
        c = await net.cached(key, 15 * 60, loader, stale_ok=86400)
        return {"results": c.data, "source": c.source, "stale": c.stale}
    except Exception as e:  # noqa: BLE001
        return {"results": estimate(origin, dests), "source": "estimate", "error": str(e)}
