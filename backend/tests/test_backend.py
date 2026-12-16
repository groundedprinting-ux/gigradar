import importlib
import json
import time
from datetime import date, datetime, timedelta, timezone

import httpx
import pytest
import respx
from fastapi.testclient import TestClient


@pytest.fixture()
def app_client(tmp_path, monkeypatch):
    monkeypatch.setenv("GIGRADAR_DB", str(tmp_path / "t.db"))
    monkeypatch.setenv("GIGRADAR_FRONTEND", str(tmp_path / "nodist"))
    from app import config, db
    importlib.reload(config)
    db.settings = config.settings
    db.reset_connection()
    from app import net
    net.settings = config.settings
    net._host_last.clear()
    for m in ("app.sources.overpass", "app.sources.weather", "app.sources.routing", "app.main"):
        mod = importlib.import_module(m)
        if hasattr(mod, "settings"):
            mod.settings = config.settings
    import app.main as main
    importlib.reload(main)
    with TestClient(main.app) as c:
        yield c
    db.reset_connection()


# ---------------------------------------------------------------- holidays
def test_us_holidays_2026():
    from app.sources.holidays import us_holidays
    h = {x["id"]: x["date"] for x in us_holidays(2026)}
    assert h["thanksgiving"] == "2026-11-26"
    assert h["super_bowl"] == "2026-02-08"
    assert h["independence_day"] == "2026-07-03"  # July 4 2026 is a Saturday → observed Friday
    assert h["memorial_day"] == "2026-05-25"
    assert h["mothers_day"] == "2026-05-10"
    assert h["christmas"] == "2026-12-25"


# ---------------------------------------------------------------- overpass
OVERPASS_SAMPLE = {"elements": [
    {"type": "node", "id": 1, "lat": 34.09, "lon": -117.43, "tags": {"amenity": "fast_food", "name": "Taco Spot", "opening_hours": "Mo-Su 10:00-22:00"}},
    {"type": "way", "id": 2, "center": {"lat": 34.08, "lon": -117.44}, "tags": {"shop": "mall", "name": "Big Mall"}},
    {"type": "node", "id": 3, "lat": 34.07, "lon": -117.45, "tags": {"amenity": "parking"}},
    {"type": "node", "id": 4, "lat": 34.07, "lon": -117.45, "tags": {"amenity": "bench"}},
    {"type": "way", "id": 5, "tags": {"amenity": "restaurant"}},  # no coords → dropped
]}


def test_overpass_normalize():
    from app.sources.overpass import normalize
    out = normalize(OVERPASS_SAMPLE)
    kinds = {p["id"]: p["kind"] for p in out}
    assert kinds == {"n1": "food", "w2": "shopping", "n3": "parking"}
    assert out[0]["opening_hours"] == "Mo-Su 10:00-22:00"


# ---------------------------------------------------------------- full /api/area with mocked upstreams
def _mock_all(router):
    router.post("https://overpass-api.de/api/interpreter").mock(return_value=httpx.Response(200, json=OVERPASS_SAMPLE))
    router.get(url__startswith="https://tigerweb.geo.census.gov").mock(return_value=httpx.Response(200, json={"features": [
        {"attributes": {"GEOID": "06071002401", "POP100": 6000, "HU100": 1800, "AREALAND": 2_000_000, "CENTLAT": "+34.09", "CENTLON": "-117.43"}}]}))
    hours = [f"2026-12-16T{h:02d}:00" for h in range(24)]
    router.get(url__startswith="https://api.open-meteo.com").mock(return_value=httpx.Response(200, json={
        "timezone": "America/Los_Angeles",
        "current": {"temperature_2m": 61, "apparent_temperature": 60, "precipitation": 0.0, "weather_code": 61, "wind_speed_10m": 5},
        "hourly": {"time": hours, "temperature_2m": [60] * 24, "precipitation_probability": [70] * 24,
                   "precipitation": [0.02] * 24, "weather_code": [61] * 24}}))
    router.get(url__startswith="https://cwwp2.dot.ca.gov").mock(return_value=httpx.Response(200, json={"data": [
        {"lcs": {"index": "x1", "location": {"begin": {"beginLatitude": "34.09", "beginLongitude": "-117.44", "beginRoute": "I-10", "beginLocationName": "Cherry Ave"}},
                 "closure": {"closureTimestamp": {"closureStartEpoch": str(int(time.time()) - 600), "closureEndEpoch": str(int(time.time()) + 3600)},
                             "code1097": {"isCode1097": "true"}, "code1098": {"isCode1098": "false"}, "code1022": {"isCode1022": "false"},
                             "typeOfClosure": "Lane", "facility": "Mainline", "lanesClosed": "1"}}},
        {"lcs": {"index": "x2", "location": {"begin": {"beginLatitude": "34.09", "beginLongitude": "-117.44"}},
                 "closure": {"closureTimestamp": {"closureStartEpoch": "1", "closureEndEpoch": "2"},
                             "code1022": {"isCode1022": "true"}}}}]}))


def test_area_endpoint_and_cache(app_client):
    with respx.mock(assert_all_called=False) as router:
        _mock_all(router)
        r = app_client.get("/api/area", params={"lat": 34.0922, "lon": -117.435, "radius_mi": 5})
        assert r.status_code == 200
        j = r.json()
        assert j["status"]["pois"]["ok"] and len(j["pois"]) == 3
        assert j["tracts"][0]["density_km2"] == 3000.0
        assert j["weather"]["current"]["desc"] == "Light rain"
        assert [c["id"] for c in j["closures"]] == ["x1"]  # cancelled closure filtered
        assert j["status"]["traffic_speed"]["ok"] is False
        # centre snapped to the privacy grid
        assert j["query"]["center"] == [34.1, -117.45]
        overpass_calls = router.routes[0].call_count
        # second call within radius served from cache (no new Overpass hit)
        r2 = app_client.get("/api/area", params={"lat": 34.093, "lon": -117.436, "radius_mi": 3})
        assert r2.status_code == 200
        assert router.routes[0].call_count == overpass_calls


def test_area_survives_upstream_failure(app_client):
    with respx.mock(assert_all_called=False) as router:
        router.route(host__regex=r".*").mock(return_value=httpx.Response(503))
        r = app_client.get("/api/area", params={"lat": 34.0922, "lon": -117.435, "radius_mi": 5})
        assert r.status_code == 200
        st = r.json()["status"]
        assert st["pois"]["ok"] is False and st["pois"]["error"]
        assert st["weather"]["ok"] is False
        assert st["holidays"]["ok"] is True  # computed locally, needs no network


def test_weather_falls_back_to_nws(app_client):
    with respx.mock(assert_all_called=False) as router:
        router.get(url__startswith="https://api.open-meteo.com").mock(return_value=httpx.Response(503))
        router.get("https://api.weather.gov/points/34.1000,-117.4500").mock(return_value=httpx.Response(200, json={
            "properties": {"forecastHourly": "https://api.weather.gov/gridpoints/SGX/1,1/forecast/hourly", "timeZone": "America/Los_Angeles"}}))
        router.get("https://api.weather.gov/gridpoints/SGX/1,1/forecast/hourly").mock(return_value=httpx.Response(200, json={
            "properties": {"periods": [{"startTime": "2026-12-16T10:00:00-08:00", "temperature": 58,
                                        "probabilityOfPrecipitation": {"value": 80}, "shortForecast": "Rain Showers"}]}}))
        import asyncio
        from app.sources import weather
        c = asyncio.run(weather.get_weather(34.0922, -117.435))
        assert c.source == "nws" and c.data["hourly"][0]["code"] == 63


# ---------------------------------------------------------------- tracker
def test_shift_crud_and_stats(app_client):
    today = date.today().isoformat()
    r = app_client.post("/api/shifts", json={"date": today, "platform": "DoorDash", "start_time": "17:00", "end_time": "21:00",
                                             "active_minutes": 180, "miles": 60, "earnings": 80, "tips": 40})
    assert r.status_code == 200
    app_client.post("/api/shifts", json={"date": today, "platform": "Uber Eats", "online_minutes": 60, "miles": 20,
                                         "earnings": 20, "tips": 5, "fuel_cost": 3})
    s = app_client.get("/api/stats").json()["today"]
    assert s["gross"] == 145 and s["tips"] == 45 and s["online_hours"] == 5 and s["miles"] == 80
    # fuel: 60mi/28mpg*4.90 = 10.50 (estimated) + 3 entered; maintenance 80*0.12 = 9.6
    assert s["fuel"] == pytest.approx(13.5, abs=0.01)
    assert s["maintenance"] == pytest.approx(9.6)
    assert s["net_hourly"] == pytest.approx((145 - 13.5 - 9.6) / 5, abs=0.01)
    assert s["per_mile"] == pytest.approx(145 / 80, abs=0.01)
    assert s["by_platform"] == {"doordash": 120, "ubereats": 25}
    assert s["fuel_estimated"] is True
    bad = app_client.post("/api/shifts", json={"date": today, "earnings": -5})
    assert bad.status_code == 422


def test_csv_round_trip_with_aliases(app_client):
    csv_text = "Date/Time,App,Restaurant,Total Pay,Tip,Mileage,Wait\n12/01/2026 18:30,Uber Eats,In-N-Out,$7.50,4,3.2,6\nbad,,,,,,\n"
    r = app_client.post("/api/import/deliveries", files={"file": ("d.csv", csv_text, "text/csv")})
    j = r.json()
    assert j["imported"] == 1 and j["error_count"] == 1
    d = app_client.get("/api/deliveries").json()[0]
    assert d["ts"] == "2026-12-01T18:30" and d["platform"] == "ubereats" and d["payout"] == 7.5 and d["wait_minutes"] == 6
    out = app_client.get("/api/export/deliveries.csv").text
    assert "In-N-Out" in out.splitlines()[1]
    rest = app_client.get("/api/history").json()["restaurants"][0]
    assert rest["deliveries"] == 1 and rest["avg_earnings"] == 11.5
    assert app_client.get("/api/export/all.zip").status_code == 200
    app_client.delete("/api/data")
    assert app_client.get("/api/deliveries").json() == []


def test_prefs_and_settings(app_client):
    assert app_client.put("/api/restaurants/prefs/n1", json={"status": "favorite", "name": "Taco Spot"}).status_code == 200
    assert app_client.put("/api/restaurants/prefs/n2", json={"status": "maybe"}).status_code == 422
    s = app_client.put("/api/settings", json={"mpg": 40, "bogus": 1}).json()
    assert s["mpg"] == 40 and "bogus" not in s


def test_token_auth(tmp_path, monkeypatch):
    monkeypatch.setenv("GIGRADAR_TOKEN", "s3cret")
    monkeypatch.setenv("GIGRADAR_DB", str(tmp_path / "a.db"))
    from app import config, db
    importlib.reload(config)
    db.settings = config.settings
    db.reset_connection()
    import app.main as main
    main.settings = config.settings
    with TestClient(main.app) as c:
        assert c.get("/api/health").status_code == 200
        assert c.get("/api/settings").status_code == 401
        assert c.get("/api/settings", headers={"Authorization": "Bearer s3cret"}).status_code == 200
    monkeypatch.delenv("GIGRADAR_TOKEN")
    importlib.reload(config)
    main.settings = config.settings
    db.reset_connection()


# ---------------------------------------------------------------- ics + routing estimate
def test_ics_parse():
    from app.sources.events import parse_ics
    start = datetime.now(timezone.utc) + timedelta(days=1)
    ics = ("BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nSUMMARY:Fontana Days Parade\n"
           f"DTSTART:{start:%Y%m%dT%H%M%SZ}\nGEO:34.0922;-117.4350\nLOCATION:Sierra Ave\nEND:VEVENT\nEND:VCALENDAR\n")
    ev = parse_ics(ics, datetime.now(timezone.utc), datetime.now(timezone.utc) + timedelta(days=3))
    assert ev[0]["title"] == "Fontana Days Parade" and ev[0]["lat"] == pytest.approx(34.0922)


def test_routing_estimate():
    from app.sources.routing import estimate
    r = estimate((34.0922, -117.435), [(34.1064, -117.5931)])[0]  # Fontana → Rancho Cucamonga ≈ 9 mi straight
    assert 11 < r["miles"] < 14 and r["method"] == "estimate"
