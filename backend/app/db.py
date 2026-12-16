"""SQLite storage. Plain sqlite3 keeps the dependency list short and the file portable."""
from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from typing import Any, Iterator

from .config import settings

SCHEMA = """
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'doordash',
  start_time TEXT, end_time TEXT,
  online_minutes REAL NOT NULL DEFAULT 0,
  active_minutes REAL,
  miles REAL NOT NULL DEFAULT 0,
  fuel_cost REAL,
  earnings REAL NOT NULL DEFAULT 0,
  tips REAL NOT NULL DEFAULT 0,
  start_lat REAL, start_lon REAL,
  weather_code INTEGER,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_shifts_date ON shifts(date);
CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'doordash',
  restaurant_name TEXT, osm_id TEXT,
  pickup_lat REAL, pickup_lon REAL,
  payout REAL NOT NULL DEFAULT 0,
  tip REAL NOT NULL DEFAULT 0,
  miles REAL, duration_minutes REAL, wait_minutes REAL,
  weather_code INTEGER,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_deliveries_ts ON deliveries(ts);
CREATE TABLE IF NOT EXISTS restaurant_prefs (
  osm_id TEXT PRIMARY KEY, name TEXT, status TEXT NOT NULL CHECK(status IN ('favorite','avoid')), note TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, start_ts TEXT NOT NULL, end_ts TEXT,
  lat REAL, lon REAL, expected_size TEXT DEFAULT 'medium', source TEXT DEFAULT 'manual'
);
CREATE TABLE IF NOT EXISTS event_feeds (
  id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE, label TEXT, last_fetch TEXT, last_error TEXT
);
CREATE TABLE IF NOT EXISTS http_cache (
  key TEXT PRIMARY KEY, source TEXT NOT NULL, fetched_at REAL NOT NULL, expires_at REAL NOT NULL,
  bbox TEXT, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cache_source ON http_cache(source);
CREATE TABLE IF NOT EXISTS api_usage (source TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(source, day));
CREATE TABLE IF NOT EXISTS geocode_cache (key TEXT PRIMARY KEY, body TEXT NOT NULL, fetched_at REAL NOT NULL);
"""

_lock = threading.RLock()
_conn: sqlite3.Connection | None = None


def connect() -> sqlite3.Connection:
    global _conn
    with _lock:
        if _conn is None:
            settings.db_path.parent.mkdir(parents=True, exist_ok=True)
            _conn = sqlite3.connect(settings.db_path, check_same_thread=False, isolation_level=None)
            _conn.row_factory = sqlite3.Row
            _conn.executescript(SCHEMA)
        return _conn


def reset_connection() -> None:
    """Used by tests to point at a fresh database."""
    global _conn
    with _lock:
        if _conn is not None:
            _conn.close()
        _conn = None


@contextmanager
def tx() -> Iterator[sqlite3.Connection]:
    conn = connect()
    with _lock:
        conn.execute("BEGIN")
        try:
            yield conn
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise


def query(sql: str, params: tuple | dict = ()) -> list[dict[str, Any]]:
    with _lock:
        return [dict(r) for r in connect().execute(sql, params).fetchall()]


def execute(sql: str, params: tuple | dict = ()) -> int:
    with _lock:
        cur = connect().execute(sql, params)
        return cur.lastrowid or cur.rowcount


DEFAULT_SETTINGS: dict[str, Any] = {
    "fuel_price": 4.90,           # USD per gallon — update to your local price
    "mpg": 28.0,
    "maintenance_per_mile": 0.12,  # tires, oil, depreciation allowance you choose
    "min_hourly": 22.0,
    "min_per_mile": 1.50,
    "target_hourly": 22.0,        # used as baseline earning rate until you have history
    "max_hours_per_day": 10,
    "radius_mi": 10,
    "home": {"lat": 34.0922, "lon": -117.4350, "label": "Fontana, CA"},
    "weights": {
        "restaurant_density": 20, "time_of_day": 25, "open_restaurants": 15,
        "population": 10, "weather": 10, "events": 5, "history": 15,
    },
    "tiles": {"provider": "osm", "carto_key": ""},
    "routing_enabled": True,
    "city_lock": True,
}


def get_settings() -> dict[str, Any]:
    out = json.loads(json.dumps(DEFAULT_SETTINGS))
    for row in query("SELECT key, value FROM settings"):
        out[row["key"]] = json.loads(row["value"])
    return out


def put_settings(values: dict[str, Any]) -> dict[str, Any]:
    with tx() as conn:
        for k, v in values.items():
            if k not in DEFAULT_SETTINGS:
                continue
            conn.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, json.dumps(v)))
    return get_settings()
