"""Shared HTTP plumbing: caching, per-host throttling, daily quotas, mirrors, stale fallback."""
from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass
from datetime import date
from typing import Any, Awaitable, Callable

import httpx

from . import db
from .config import settings


class SourceError(Exception):
    pass


class QuotaExceeded(SourceError):
    pass


# --------------------------------------------------------------------- throttling
_host_locks: dict[str, asyncio.Lock] = {}
_host_last: dict[str, float] = {}
MIN_INTERVAL = {  # seconds between calls to one host, per published policies
    "nominatim.openstreetmap.org": 1.1,
    "overpass-api.de": 2.0,
    "overpass.private.coffee": 2.0,
    "router.project-osrm.org": 1.1,
}


async def throttle(host: str) -> None:
    lock = _host_locks.setdefault(host, asyncio.Lock())
    async with lock:
        gap = MIN_INTERVAL.get(host, 0.2)
        wait = _host_last.get(host, 0) + gap - time.monotonic()
        if wait > 0:
            await asyncio.sleep(wait)
        _host_last[host] = time.monotonic()


def bump_usage(source: str, cap: int | None = None) -> None:
    day = date.today().isoformat()
    row = db.query("SELECT count FROM api_usage WHERE source=? AND day=?", (source, day))
    count = row[0]["count"] if row else 0
    if cap is not None and count >= cap:
        raise QuotaExceeded(f"{source}: self-imposed daily cap of {cap} calls reached")
    db.execute(
        "INSERT INTO api_usage(source,day,count) VALUES(?,?,1) ON CONFLICT(source,day) DO UPDATE SET count=count+1",
        (source, day),
    )


def usage_today() -> dict[str, int]:
    day = date.today().isoformat()
    return {r["source"]: r["count"] for r in db.query("SELECT source,count FROM api_usage WHERE day=?", (day,))}


# --------------------------------------------------------------------- client
_client: httpx.AsyncClient | None = None


def client() -> httpx.AsyncClient:
    global _client
    if _client is None or _client.is_closed:
        _client = httpx.AsyncClient(
            timeout=httpx.Timeout(45.0, connect=10.0),
            headers={"User-Agent": settings.user_agent, "Accept": "application/json"},
            follow_redirects=True,
        )
    return _client


async def fetch(method: str, url: str, *, retries: int = 1, **kw: Any) -> httpx.Response:
    if settings.offline:
        raise SourceError("offline mode (GIGRADAR_OFFLINE=1)")
    host = httpx.URL(url).host
    last: Exception | None = None
    for attempt in range(retries + 1):
        await throttle(host)
        try:
            r = await client().request(method, url, **kw)
            if r.status_code == 429 or r.status_code >= 500:
                raise SourceError(f"{host} returned HTTP {r.status_code}")
            if r.status_code >= 400:
                raise SourceError(f"{host} returned HTTP {r.status_code}: {r.text[:200]}")
            return r
        except (httpx.HTTPError, SourceError) as e:
            last = e
            if attempt < retries:
                await asyncio.sleep(1.5 * (attempt + 1))
    raise SourceError(str(last))


# --------------------------------------------------------------------- cache
@dataclass
class Cached:
    data: Any
    fetched_at: float
    stale: bool
    source: str
    error: str | None = None


def cache_get(key: str, allow_stale_seconds: float = 0) -> Cached | None:
    rows = db.query("SELECT * FROM http_cache WHERE key=?", (key,))
    if not rows:
        return None
    r = rows[0]
    now = time.time()
    if r["expires_at"] >= now:
        return Cached(json.loads(r["body"]), r["fetched_at"], False, r["source"])
    if allow_stale_seconds and r["expires_at"] + allow_stale_seconds >= now:
        return Cached(json.loads(r["body"]), r["fetched_at"], True, r["source"])
    return None


def cache_put(key: str, source: str, data: Any, ttl: float, bbox: tuple | None = None) -> None:
    now = time.time()
    db.execute(
        "INSERT INTO http_cache(key,source,fetched_at,expires_at,bbox,body) VALUES(?,?,?,?,?,?) "
        "ON CONFLICT(key) DO UPDATE SET source=excluded.source, fetched_at=excluded.fetched_at, "
        "expires_at=excluded.expires_at, bbox=excluded.bbox, body=excluded.body",
        (key, source, now, now + ttl, json.dumps(bbox) if bbox else None, json.dumps(data)),
    )


async def cached(
    key: str,
    ttl: float,
    loader: Callable[[], Awaitable[tuple[Any, str]]],
    stale_ok: float = 7 * 86400,
) -> Cached:
    """Return fresh cache, else call loader; on failure fall back to stale cache (labelled)."""
    hit = cache_get(key)
    if hit:
        return hit
    try:
        data, source = await loader()
        cache_put(key, source, data, ttl)
        return Cached(data, time.time(), False, source)
    except Exception as e:  # noqa: BLE001 - we surface the error to the UI
        stale = cache_get(key, allow_stale_seconds=stale_ok)
        if stale:
            stale.error = str(e)
            return stale
        raise SourceError(str(e)) from e
