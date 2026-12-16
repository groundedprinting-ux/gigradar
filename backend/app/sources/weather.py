"""Weather: Open-Meteo (CC BY 4.0, free non-commercial) with US NWS (public domain) fallback."""
from __future__ import annotations

from .. import net
from ..config import settings
from ..geo import snap

TTL = 30 * 60

WMO = {
    0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Overcast", 45: "Fog", 48: "Fog",
    51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle",
    61: "Light rain", 63: "Rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Freezing rain",
    71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains", 80: "Rain showers", 81: "Rain showers",
    82: "Violent rain showers", 85: "Snow showers", 86: "Snow showers", 95: "Thunderstorm", 96: "Thunderstorm", 99: "Thunderstorm",
}


async def _open_meteo(lat: float, lon: float) -> tuple[dict, str]:
    net.bump_usage("open-meteo", cap=2000)
    r = await net.fetch("GET", "https://api.open-meteo.com/v1/forecast", params={
        "latitude": lat, "longitude": lon,
        "current": "temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m",
        "hourly": "temperature_2m,precipitation_probability,precipitation,weather_code",
        "temperature_unit": "fahrenheit", "wind_speed_unit": "mph", "precipitation_unit": "inch",
        "timezone": "auto", "forecast_days": 7,
    })
    j = r.json()
    c, h = j["current"], j["hourly"]
    hourly = [
        {"time": t, "temp_f": h["temperature_2m"][i], "precip_prob": h["precipitation_probability"][i],
         "precip_in": h["precipitation"][i], "code": h["weather_code"][i], "desc": WMO.get(h["weather_code"][i], "")}
        for i, t in enumerate(h["time"])
    ]
    return {
        "timezone": j.get("timezone"),
        "current": {"temp_f": c["temperature_2m"], "apparent_f": c["apparent_temperature"], "precip_in": c["precipitation"],
                    "code": c["weather_code"], "desc": WMO.get(c["weather_code"], ""), "wind_mph": c["wind_speed_10m"]},
        "hourly": hourly,
        "attribution": "Weather data by Open-Meteo.com (CC BY 4.0)",
    }, "open-meteo"


def _nws_code(text: str) -> int:
    t = text.lower()
    if "thunder" in t:
        return 95
    if "snow" in t:
        return 73
    if "heavy rain" in t:
        return 65
    if "rain" in t or "shower" in t:
        return 63
    if "drizzle" in t:
        return 53
    if "fog" in t:
        return 45
    if "cloudy" in t:
        return 3 if "mostly" in t else 2
    return 0


async def _nws(lat: float, lon: float) -> tuple[dict, str]:
    net.bump_usage("nws", cap=2000)
    hdr = {"Accept": "application/geo+json"}
    p = (await net.fetch("GET", f"https://api.weather.gov/points/{lat:.4f},{lon:.4f}", headers=hdr)).json()
    url = p["properties"]["forecastHourly"]
    tz = p["properties"].get("timeZone")
    periods = (await net.fetch("GET", url, headers=hdr)).json()["properties"]["periods"]
    hourly = []
    for per in periods[:168]:
        code = _nws_code(per.get("shortForecast", ""))
        prob = (per.get("probabilityOfPrecipitation") or {}).get("value") or 0
        hourly.append({"time": per["startTime"][:16], "temp_f": per["temperature"], "precip_prob": prob,
                       "precip_in": None, "code": code, "desc": per.get("shortForecast", "")})
    cur = hourly[0] if hourly else {}
    return {
        "timezone": tz,
        "current": {"temp_f": cur.get("temp_f"), "apparent_f": None, "precip_in": None, "code": cur.get("code"),
                    "desc": cur.get("desc"), "wind_mph": None},
        "hourly": hourly,
        "attribution": "Weather data: U.S. National Weather Service",
    }, "nws"


async def get_weather(lat: float, lon: float) -> net.Cached:
    slat, slon = snap(lat, 0.05), snap(lon, 0.05)
    order = [_nws, _open_meteo] if settings.weather_primary == "nws" else [_open_meteo, _nws]

    async def loader():
        errs = []
        for fn in order:
            try:
                return await fn(slat, slon)
            except Exception as e:  # noqa: BLE001
                errs.append(f"{fn.__name__.strip('_')}: {e}")
        raise net.SourceError("; ".join(errs))

    return await net.cached(f"weather:{slat},{slon}", TTL, loader, stale_ok=6 * 3600)
