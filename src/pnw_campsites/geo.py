"""Geospatial utilities — haversine distance, known bases, geocoding."""

from __future__ import annotations

import math

import httpx

# ---------------------------------------------------------------------------
# Known base locations (lat, lon)
# ---------------------------------------------------------------------------

KNOWN_BASES: dict[str, tuple[float, float]] = {
    "seattle": (47.6062, -122.3321),
    "bellevue": (47.6101, -122.2015),
    "portland": (45.5152, -122.6784),
    "spokane": (47.6588, -117.4260),
    "bellingham": (48.7519, -122.4787),
    "moscow": (46.7324, -117.0002),
    "bozeman": (45.6770, -111.0429),
    "missoula": (46.8721, -113.9940),
    "jackson": (43.4799, -110.7624),
    "sacramento": (38.5816, -121.4944),
    "reno": (39.5296, -119.8138),
    "bend": (44.0582, -121.3153),
}

# PNW terrain makes straight-line distance misleading (mountains, water).
# 1.4x multiplier on haversine approximates actual drive distance.
DRIVE_DISTANCE_MULTIPLIER = 1.4
AVERAGE_SPEED_MPH = 55

EARTH_RADIUS_MILES = 3958.8


# ---------------------------------------------------------------------------
# Haversine
# ---------------------------------------------------------------------------


def haversine_miles(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in miles between two points."""
    lat1, lon1, lat2, lon2 = map(math.radians, [lat1, lon1, lat2, lon2])
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    a = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_MILES * math.asin(math.sqrt(a))


def estimated_drive_minutes(
    lat1: float, lon1: float, lat2: float, lon2: float
) -> int:
    """Approximate drive time in minutes using haversine + terrain multiplier."""
    miles = haversine_miles(lat1, lon1, lat2, lon2) * DRIVE_DISTANCE_MULTIPLIER
    return round(miles / AVERAGE_SPEED_MPH * 60)


def format_drive_time(minutes: int) -> str:
    """Format minutes as '~Xh Ym'."""
    h, m = divmod(minutes, 60)
    if h == 0:
        return f"~{m}m"
    if m == 0:
        return f"~{h}h"
    return f"~{h}h {m}m"


# ---------------------------------------------------------------------------
# Base resolution
# ---------------------------------------------------------------------------


def resolve_base(name: str) -> tuple[float, float]:
    """Look up a known base by name (case-insensitive).

    Raises ValueError if not a known base.
    """
    coords = KNOWN_BASES.get(name.lower())
    if coords is None:
        raise ValueError(
            f"Unknown base '{name}'. "
            f"Known bases: {', '.join(KNOWN_BASES.keys())}"
        )
    return coords


def is_known_base(name: str) -> bool:
    return name.lower() in KNOWN_BASES


# ---------------------------------------------------------------------------
# Geocoding (Nominatim — free, no API key, 1 req/sec)
# ---------------------------------------------------------------------------


# Normalized address -> (lat, lon). Nominatim's policy is 1 req/s, and the
# same custom address is geocoded on every search from it.
_geocode_cache: dict[str, tuple[float, float]] = {}
_GEOCODE_CACHE_SIZE = 512


class GeocodeError(ValueError):
    """An address couldn't be geocoded. The message never contains the
    address, and the httpx error (whose message holds the ?q= URL) is not
    chained: both reach logs and PostHog's exception capture (SEC-16)."""


# A "near me" origin from the phone's location: "@lat,lon". Rounded to two
# decimals (~1 km), plenty for drive times, so the server never keeps or
# routes a more exact position than that (FEAT-25).
COORDINATE_ORIGIN_PREFIX = "@"
_COORDINATE_DECIMALS = 2


def parse_coordinate_origin(origin: str) -> tuple[float, float] | None:
    """(lat, lon) for an "@lat,lon" origin, None for anything else.

    Raises GeocodeError for a malformed or out-of-range one, without the
    value in the message (SEC-16)."""
    text = origin.strip()
    if not text.startswith(COORDINATE_ORIGIN_PREFIX):
        return None
    parts = text[len(COORDINATE_ORIGIN_PREFIX):].split(",")
    try:
        if len(parts) != 2:
            raise ValueError
        lat, lon = (float(p) for p in parts)
    except ValueError:
        raise GeocodeError("Malformed location") from None
    if not (math.isfinite(lat) and math.isfinite(lon)) or abs(lat) > 90 or abs(lon) > 180:
        raise GeocodeError("Location out of range")
    return round(lat, _COORDINATE_DECIMALS), round(lon, _COORDINATE_DECIMALS)


async def geocode_address(address: str) -> tuple[float, float]:
    """Geocode an address via Nominatim. Returns (lat, lon).

    A "near me" origin ("@lat,lon") is parsed here and never sent on.
    Raises GeocodeError if the address can't be resolved.
    """
    coords = parse_coordinate_origin(address)
    if coords is not None:
        return coords
    if not address.strip() or len(address) > 200:
        raise ValueError("Address must be 1-200 characters")
    key = " ".join(address.lower().split())
    if key in _geocode_cache:
        return _geocode_cache[key]
    try:
        async with httpx.AsyncClient() as client:
            resp = await client.get(
                "https://nominatim.openstreetmap.org/search",
                params={"q": address, "format": "json", "limit": 1},
                headers={"User-Agent": "PNW-Campsites/1.0 (personal camping tool)"},
                timeout=10.0,
            )
            resp.raise_for_status()
            results = resp.json()
    except (httpx.HTTPError, ValueError) as e:
        raise GeocodeError(f"Geocoding failed ({type(e).__name__})") from None

    if not results:
        raise GeocodeError("Could not geocode that address")

    coords = float(results[0]["lat"]), float(results[0]["lon"])
    if len(_geocode_cache) >= _GEOCODE_CACHE_SIZE:
        del _geocode_cache[next(iter(_geocode_cache))]
    _geocode_cache[key] = coords
    return coords


# ---------------------------------------------------------------------------
# Accurate drive time (Mapbox with haversine fallback)
# ---------------------------------------------------------------------------


async def get_accurate_drive_minutes(
    lat1: float, lon1: float, lat2: float, lon2: float
) -> int:
    """Drive time via Mapbox road-network routing, falling back to haversine.

    Uses the Mapbox Directions API for a single origin-destination pair.
    Falls back to the haversine estimate if the token is missing or the API
    call fails for any reason.
    """
    try:
        from pnw_campsites.mapbox import get_drive_time

        result = await get_drive_time((lat1, lon1), (lat2, lon2))
        return result["drive_minutes"]
    except Exception:
        return estimated_drive_minutes(lat1, lon1, lat2, lon2)
