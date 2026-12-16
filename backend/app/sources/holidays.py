"""US federal holidays (5 U.S.C. 6103) and delivery-relevant observances, computed locally.

`impact` values are *heuristic* adjustments (points on the 0-100 events factor, baseline 50) for
meal periods. They are rules of thumb, shown to the user as such, and are easy to edit here.
"""
from __future__ import annotations

from datetime import date, timedelta

from .. import net


def nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    d = date(year, month, 1)
    d += timedelta(days=(weekday - d.weekday()) % 7)
    return d + timedelta(weeks=n - 1)


def last_weekday(year: int, month: int, weekday: int) -> date:
    d = date(year, month + 1, 1) - timedelta(days=1) if month < 12 else date(year, 12, 31)
    return d - timedelta(days=(d.weekday() - weekday) % 7)


def observed(d: date) -> date:
    if d.weekday() == 5:
        return d - timedelta(days=1)
    if d.weekday() == 6:
        return d + timedelta(days=1)
    return d


MON, THU, SUN = 0, 3, 6
OFF_WORK = {"lunch": 8, "dinner": 5}


def us_holidays(year: int) -> list[dict]:
    H = []

    def add(d: date, hid: str, name: str, kind: str, impact: dict):
        H.append({"date": d.isoformat(), "id": hid, "name": name, "kind": kind, "impact": impact})

    add(observed(date(year, 1, 1)), "new_years_day", "New Year's Day", "federal", {"lunch": 12, "dinner": 8})
    add(nth_weekday(year, 1, MON, 3), "mlk_day", "Martin Luther King Jr. Day", "federal", OFF_WORK)
    add(nth_weekday(year, 2, MON, 3), "presidents_day", "Washington's Birthday", "federal", OFF_WORK)
    add(last_weekday(year, 5, MON), "memorial_day", "Memorial Day", "federal", {"lunch": 5, "dinner": 0})
    add(observed(date(year, 6, 19)), "juneteenth", "Juneteenth", "federal", OFF_WORK)
    add(observed(date(year, 7, 4)), "independence_day", "Independence Day", "federal", {"lunch": 0, "dinner": -10, "late": -10})
    add(nth_weekday(year, 9, MON, 1), "labor_day", "Labor Day", "federal", {"lunch": 5, "dinner": 0})
    add(nth_weekday(year, 10, MON, 2), "columbus_day", "Columbus Day", "federal", {"lunch": 3})
    add(observed(date(year, 11, 11)), "veterans_day", "Veterans Day", "federal", {"lunch": 3})
    add(nth_weekday(year, 11, THU, 4), "thanksgiving", "Thanksgiving Day", "federal", {"lunch": -20, "dinner": -25, "late": -10})
    add(observed(date(year, 12, 25)), "christmas", "Christmas Day", "federal", {"breakfast": -10, "lunch": -15, "dinner": -10})
    # Observances (not days off, but they move delivery demand)
    add(nth_weekday(year, 2, SUN, 2), "super_bowl", "Super Bowl Sunday (2nd Sun of Feb)", "observance", {"lunch": 5, "dinner": 40, "late": 10})
    add(date(year, 2, 14), "valentines", "Valentine's Day", "observance", {"dinner": 20})
    add(date(year, 5, 5), "cinco_de_mayo", "Cinco de Mayo", "observance", {"dinner": 10})
    add(nth_weekday(year, 5, SUN, 2), "mothers_day", "Mother's Day", "observance", {"breakfast": 25, "lunch": 15, "dinner": 5})
    add(nth_weekday(year, 6, SUN, 3), "fathers_day", "Father's Day", "observance", {"lunch": 10, "dinner": 5})
    add(date(year, 10, 31), "halloween", "Halloween", "observance", {"dinner": 10})
    add(nth_weekday(year, 11, THU, 4) + timedelta(days=1), "black_friday", "Black Friday", "observance", {"lunch": 10, "dinner": 5})
    add(date(year, 12, 24), "christmas_eve", "Christmas Eve", "observance", {"dinner": -10})
    add(date(year, 12, 31), "new_years_eve", "New Year's Eve", "observance", {"dinner": 20, "late": 25})
    return sorted(H, key=lambda h: h["date"])


async def get_holidays(country: str, start: date, days: int = 8) -> net.Cached:
    years = sorted({start.year, (start + timedelta(days=days)).year})
    end = start + timedelta(days=days)
    if country.upper() == "US":
        items = [h for y in years for h in us_holidays(y) if start.isoformat() <= h["date"] <= end.isoformat()]
        import time
        return net.Cached(items, time.time(), False, "computed (5 U.S.C. 6103 + observances)")

    async def loader():
        items = []
        for y in years:
            r = await net.fetch("GET", f"https://date.nager.at/api/v3/PublicHolidays/{y}/{country.upper()}")
            for h in r.json():
                items.append({"date": h["date"], "id": h["name"].lower().replace(" ", "_"), "name": h["name"],
                              "kind": "public", "impact": OFF_WORK})
        return [h for h in items if start.isoformat() <= h["date"] <= end.isoformat()], "nager.date"

    return await net.cached(f"holidays:{country}:{start}", 86400, loader, stale_ok=30 * 86400)
