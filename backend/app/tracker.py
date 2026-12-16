"""Earnings/mileage tracker: validation, statistics, CSV import/export."""
from __future__ import annotations

import csv
import io
from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Any

from . import db

PLATFORMS = {"doordash", "ubereats", "both", "other"}

SHIFT_COLS = ["date", "platform", "start_time", "end_time", "online_minutes", "active_minutes", "miles", "fuel_cost",
              "earnings", "tips", "start_lat", "start_lon", "weather_code", "notes"]
DELIVERY_COLS = ["ts", "platform", "restaurant_name", "osm_id", "pickup_lat", "pickup_lon", "payout", "tip", "miles",
                 "duration_minutes", "wait_minutes", "weather_code", "notes"]
NUMERIC = {"online_minutes", "active_minutes", "miles", "fuel_cost", "earnings", "tips", "start_lat", "start_lon",
           "pickup_lat", "pickup_lon", "payout", "tip", "duration_minutes", "wait_minutes", "weather_code"}

# Header aliases so exports from spreadsheets / other trackers import without editing.
ALIASES = {
    "date": ["date", "day", "shift date"], "ts": ["ts", "timestamp", "datetime", "date/time", "time", "date"],
    "platform": ["platform", "app", "service", "company"],
    "earnings": ["earnings", "base pay", "pay", "total pay", "payout", "amount"], "tips": ["tips", "tip", "customer tips"],
    "payout": ["payout", "pay", "base pay", "total pay", "earnings", "amount"], "tip": ["tip", "tips", "customer tip"],
    "miles": ["miles", "mileage", "distance", "distance (mi)"], "online_minutes": ["online_minutes", "online minutes", "dash time (min)", "online time (min)"],
    "active_minutes": ["active_minutes", "active minutes", "active time (min)"], "fuel_cost": ["fuel_cost", "fuel", "gas", "fuel cost"],
    "restaurant_name": ["restaurant_name", "restaurant", "store", "merchant", "pickup"],
    "duration_minutes": ["duration_minutes", "duration", "minutes"], "wait_minutes": ["wait_minutes", "wait", "wait time"],
}


def _num(v: Any) -> float | None:
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).replace("$", "").replace(",", "").strip()
    return float(s) if s else None


def _platform(v: Any) -> str:
    s = str(v or "doordash").lower().replace(" ", "").replace("_", "")
    if "uber" in s:
        return "ubereats"
    if "door" in s or s == "dd":
        return "doordash"
    return s if s in PLATFORMS else "other"


def clean(row: dict, cols: list[str]) -> dict:
    out: dict[str, Any] = {}
    for c in cols:
        v = row.get(c)
        out[c] = _num(v) if c in NUMERIC else (str(v).strip() if v not in (None, "") else None)
    out["platform"] = _platform(row.get("platform"))
    return out


def validate_shift(r: dict) -> dict:
    r = clean(r, SHIFT_COLS)
    if not r["date"]:
        raise ValueError("date is required")
    r["date"] = _parse_date(r["date"]).isoformat()
    if r["online_minutes"] is None and r["start_time"] and r["end_time"]:
        st, en = datetime.strptime(r["start_time"][:5], "%H:%M"), datetime.strptime(r["end_time"][:5], "%H:%M")
        r["online_minutes"] = ((en - st).seconds) / 60
    for k in ("online_minutes", "miles", "earnings", "tips"):
        r[k] = r[k] or 0.0
        if r[k] < 0:
            raise ValueError(f"{k} cannot be negative")
    return r


def validate_delivery(r: dict) -> dict:
    r = clean(r, DELIVERY_COLS)
    if not r["ts"]:
        raise ValueError("ts (date/time) is required")
    r["ts"] = _parse_dt(r["ts"]).isoformat(timespec="minutes")
    r["payout"] = r["payout"] or 0.0
    r["tip"] = r["tip"] or 0.0
    if r["payout"] < 0 or r["tip"] < 0:
        raise ValueError("payout/tip cannot be negative")
    return r


def _parse_date(s: str) -> date:
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%Y/%m/%d"):
        try:
            return datetime.strptime(s[:10].strip(), fmt).date()
        except ValueError:
            pass
    return datetime.fromisoformat(s).date()


def _parse_dt(s: str) -> datetime:
    s = s.strip()
    try:
        return datetime.fromisoformat(s.replace("Z", "")).replace(tzinfo=None, second=0, microsecond=0)
    except ValueError:
        pass
    for fmt in ("%m/%d/%Y %H:%M", "%m/%d/%Y %I:%M %p", "%m/%d/%y %H:%M", "%m/%d/%y %I:%M %p", "%m/%d/%Y", "%Y/%m/%d %H:%M"):
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            pass
    raise ValueError(f"unrecognized date/time: {s!r}")


# ------------------------------------------------------------------ CRUD
def insert(table: str, r: dict) -> int:
    cols = list(r.keys())
    return db.execute(f"INSERT INTO {table}({','.join(cols)}) VALUES({','.join('?' * len(cols))})", tuple(r[c] for c in cols))


def update(table: str, rid: int, r: dict) -> None:
    sets = ",".join(f"{c}=?" for c in r)
    db.execute(f"UPDATE {table} SET {sets} WHERE id=?", (*r.values(), rid))


# ------------------------------------------------------------------ stats
def _costs(miles: float, fuel_cost: float | None, s: dict) -> tuple[float, float, bool]:
    est = fuel_cost is None
    fuel = fuel_cost if fuel_cost is not None else (miles / max(1e-6, float(s["mpg"]))) * float(s["fuel_price"])
    return fuel, miles * float(s["maintenance_per_mile"]), est


def summarize(rows: list[dict]) -> dict:
    gross = sum(r["gross"] for r in rows)
    tips = sum(r["tips"] for r in rows)
    online = sum(r["online_min"] for r in rows) / 60
    active_rows = [r for r in rows if r["active_min"]]
    active = sum(r["active_min"] for r in active_rows) / 60
    miles = sum(r["miles"] for r in rows)
    fuel = sum(r["fuel"] for r in rows)
    maint = sum(r["maint"] for r in rows)
    net = gross - fuel - maint
    by_platform: dict[str, float] = defaultdict(float)
    for r in rows:
        by_platform[r["platform"]] += r["gross"]
    return {
        "days": len({r["date"] for r in rows}), "gross": round(gross, 2), "tips": round(tips, 2),
        "base": round(gross - tips, 2), "online_hours": round(online, 2), "active_hours": round(active, 2),
        "miles": round(miles, 1), "fuel": round(fuel, 2), "maintenance": round(maint, 2), "net": round(net, 2),
        "per_mile": round(gross / miles, 2) if miles else None,
        "gross_hourly": round(gross / online, 2) if online else None,
        "active_hourly": round(sum(r["gross"] for r in active_rows) / active, 2) if active else None,
        "net_hourly": round(net / online, 2) if online else None,
        "fuel_estimated": any(r["fuel_est"] for r in rows),
        "by_platform": {k: round(v, 2) for k, v in by_platform.items()},
    }


def work_rows(start: str | None = None, end: str | None = None) -> list[dict]:
    s = db.get_settings()
    shifts = db.query("SELECT * FROM shifts WHERE (? IS NULL OR date>=?) AND (? IS NULL OR date<=?)", (start, start, end, end))
    rows = []
    shift_days = set()
    for sh in shifts:
        fuel, maint, est = _costs(sh["miles"] or 0, sh["fuel_cost"], s)
        shift_days.add(sh["date"])
        rows.append({"date": sh["date"], "platform": sh["platform"], "gross": (sh["earnings"] or 0) + (sh["tips"] or 0),
                     "tips": sh["tips"] or 0, "online_min": sh["online_minutes"] or 0, "active_min": sh["active_minutes"] or 0,
                     "miles": sh["miles"] or 0, "fuel": fuel, "maint": maint, "fuel_est": est})
    # Days with deliveries but no shift record: use the deliveries themselves.
    dels = db.query("SELECT * FROM deliveries WHERE (? IS NULL OR substr(ts,1,10)>=?) AND (? IS NULL OR substr(ts,1,10)<=?)",
                    (start, start, end, end))
    for d in dels:
        day = d["ts"][:10]
        if day in shift_days:
            continue
        miles = d["miles"] or 0
        fuel, maint, est = _costs(miles, None, s)
        mins = d["duration_minutes"] or 0
        rows.append({"date": day, "platform": d["platform"], "gross": d["payout"] + d["tip"], "tips": d["tip"],
                     "online_min": mins, "active_min": mins, "miles": miles, "fuel": fuel, "maint": maint, "fuel_est": est})
    return rows


def stats(period: str = "week", ref: date | None = None) -> dict:
    ref = ref or date.today()
    rows = work_rows()
    week_start = ref - timedelta(days=ref.weekday())
    month_start = ref.replace(day=1)
    sel = lambda lo, hi: [r for r in rows if lo.isoformat() <= r["date"] <= hi.isoformat()]  # noqa: E731
    daily = defaultdict(list)
    for r in rows:
        daily[r["date"]].append(r)
    weekly = defaultdict(list)
    monthly = defaultdict(list)
    for r in rows:
        d = date.fromisoformat(r["date"])
        weekly[(d - timedelta(days=d.weekday())).isoformat()].append(r)
        monthly[r["date"][:7]].append(r)
    return {
        "today": summarize(sel(ref, ref)),
        "this_week": summarize(sel(week_start, ref)),
        "this_month": summarize(sel(month_start, ref)),
        "all_time": summarize(rows),
        "daily": [{"period": k, **summarize(v)} for k, v in sorted(daily.items())[-60:]],
        "weekly": [{"period": k, **summarize(v)} for k, v in sorted(weekly.items())[-26:]],
        "monthly": [{"period": k, **summarize(v)} for k, v in sorted(monthly.items())[-24:]],
    }


def restaurant_stats() -> list[dict]:
    return db.query("""
        SELECT COALESCE(osm_id, lower(restaurant_name)) AS key, MAX(restaurant_name) AS name, MAX(osm_id) AS osm_id,
               COUNT(*) AS deliveries, ROUND(AVG(payout+tip),2) AS avg_earnings, ROUND(AVG(wait_minutes),1) AS avg_wait,
               SUM(CASE WHEN wait_minutes IS NOT NULL THEN 1 ELSE 0 END) AS wait_samples
        FROM deliveries WHERE restaurant_name IS NOT NULL OR osm_id IS NOT NULL GROUP BY key ORDER BY deliveries DESC""")


# ------------------------------------------------------------------ CSV
def to_csv(table: str) -> str:
    cols = SHIFT_COLS if table == "shifts" else DELIVERY_COLS
    order = "date" if table == "shifts" else "ts"
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=["id", *cols], extrasaction="ignore")
    w.writeheader()
    for r in db.query(f"SELECT * FROM {table} ORDER BY {order}"):
        w.writerow(r)
    return buf.getvalue()


def _map_headers(headers: list[str], cols: list[str]) -> dict[str, str]:
    low = {h.strip().lower(): h for h in headers if h}
    mapping = {}
    for c in cols:
        for alias in [c, *ALIASES.get(c, [])]:
            if alias in low and low[alias] not in mapping.values():
                mapping[c] = low[alias]
                break
    return mapping


def import_csv(table: str, text: str) -> dict:
    cols = SHIFT_COLS if table == "shifts" else DELIVERY_COLS
    validate = validate_shift if table == "shifts" else validate_delivery
    reader = csv.DictReader(io.StringIO(text.lstrip("﻿")))
    mapping = _map_headers(reader.fieldnames or [], cols)
    ok, errors = 0, []
    with db.tx() as conn:
        for i, raw in enumerate(reader, start=2):
            try:
                r = validate({c: raw.get(src) for c, src in mapping.items()})
                keys = list(r)
                conn.execute(f"INSERT INTO {table}({','.join(keys)}) VALUES({','.join('?' * len(keys))})", tuple(r[k] for k in keys))
                ok += 1
            except Exception as e:  # noqa: BLE001
                errors.append({"line": i, "error": str(e)})
    return {"imported": ok, "errors": errors[:50], "error_count": len(errors), "columns_used": mapping}
