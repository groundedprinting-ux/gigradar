from __future__ import annotations

import math

EARTH_MI = 3958.8


def haversine_mi(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_MI * math.asin(math.sqrt(a))


def bbox_around(lat: float, lon: float, radius_mi: float) -> tuple[float, float, float, float]:
    """(south, west, north, east)"""
    dlat = radius_mi / 69.0
    dlon = radius_mi / (69.0 * max(0.2, math.cos(math.radians(lat))))
    return (round(lat - dlat, 4), round(lon - dlon, 4), round(lat + dlat, 4), round(lon + dlon, 4))


def snap(v: float, step: float) -> float:
    return round(round(v / step) * step, 6)


def contains(outer: tuple, inner: tuple) -> bool:
    return outer[0] <= inner[0] and outer[1] <= inner[1] and outer[2] >= inner[2] and outer[3] >= inner[3]


def intersects(a: tuple, b: tuple) -> bool:
    return not (a[2] < b[0] or a[0] > b[2] or a[3] < b[1] or a[1] > b[3])


def area_query_box(lat: float, lon: float, radius_mi: float) -> tuple[tuple, float, float]:
    """Privacy + cache friendly: snap centre to a 0.05° (~3.5 mi) grid and pad the radius so the
    snapped box still covers the requested circle. Third parties never see the precise position."""
    slat, slon = snap(lat, 0.05), snap(lon, 0.05)
    padded = radius_mi + 3.0
    return bbox_around(slat, slon, padded), slat, slon
