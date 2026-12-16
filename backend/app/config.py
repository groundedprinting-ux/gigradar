"""Runtime configuration from environment variables (all optional)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


def _env_bool(name: str, default: bool) -> bool:
    v = os.environ.get(name)
    if v is None:
        return default
    return v.strip().lower() in {"1", "true", "yes", "on"}


@dataclass
class Settings:
    db_path: Path = field(default_factory=lambda: Path(os.environ.get("GIGRADAR_DB", BASE_DIR / "data" / "gigradar.db")))
    # Optional shared secret. When set, every /api call needs "Authorization: Bearer <token>".
    token: str = field(default_factory=lambda: os.environ.get("GIGRADAR_TOKEN", ""))
    # Identify ourselves to OSM/Nominatim/Overpass as their policies require.
    contact: str = field(default_factory=lambda: os.environ.get("GIGRADAR_CONTACT", "personal-use"))
    weather_primary: str = field(default_factory=lambda: os.environ.get("GIGRADAR_WEATHER_PRIMARY", "open-meteo"))
    overpass_daily_cap: int = field(default_factory=lambda: int(os.environ.get("GIGRADAR_OVERPASS_DAILY_CAP", "60")))
    osrm_enabled: bool = field(default_factory=lambda: _env_bool("GIGRADAR_OSRM", True))
    offline: bool = field(default_factory=lambda: _env_bool("GIGRADAR_OFFLINE", False))
    frontend_dist: Path = field(default_factory=lambda: Path(os.environ.get("GIGRADAR_FRONTEND", BASE_DIR.parent / "frontend" / "dist")))

    @property
    def user_agent(self) -> str:
        return f"GigRadar/1.0 (self-hosted personal delivery planner; contact: {self.contact})"


settings = Settings()
