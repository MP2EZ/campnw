"""Tests for geospatial utilities — haversine, base resolution, geocoding."""

import httpx
import pytest
import respx

from pnw_campsites.geo import (
    KNOWN_BASES,
    GeocodeError,
    estimated_drive_minutes,
    format_drive_time,
    geocode_address,
    get_accurate_drive_minutes,
    haversine_miles,
    is_known_base,
    parse_coordinate_origin,
    resolve_base,
)


class TestHaversineMiles:
    """Test haversine great-circle distance calculations."""

    def test_same_point_returns_zero(self):
        lat, lon = 47.6062, -122.3321  # Seattle
        result = haversine_miles(lat, lon, lat, lon)
        assert result == pytest.approx(0.0, abs=0.01)

    def test_seattle_to_portland_approximately_145_miles(self):
        """Seattle to Portland is ~145 miles."""
        seattle_lat, seattle_lon = 47.6062, -122.3321
        portland_lat, portland_lon = 45.5152, -122.6784
        result = haversine_miles(seattle_lat, seattle_lon, portland_lat, portland_lon)
        # ~145 miles, within 5% tolerance (137–153 miles)
        assert 137 < result < 153, f"Expected ~145 mi, got {result:.1f} mi"

    def test_seattle_to_nyc_sanity_check(self):
        """Seattle to NYC should be ~2400 miles."""
        seattle_lat, seattle_lon = 47.6062, -122.3321
        nyc_lat, nyc_lon = 40.7128, -74.0060
        result = haversine_miles(seattle_lat, seattle_lon, nyc_lat, nyc_lon)
        # ~2400 miles, broad sanity check
        assert 2300 < result < 2500, f"Expected ~2400 mi, got {result:.1f} mi"

    def test_returns_float(self):
        result = haversine_miles(47.6, -122.3, 45.5, -122.7)
        assert isinstance(result, float)

    def test_symmetric(self):
        lat1, lon1 = 47.6062, -122.3321
        lat2, lon2 = 45.5152, -122.6784
        forward = haversine_miles(lat1, lon1, lat2, lon2)
        backward = haversine_miles(lat2, lon2, lat1, lon1)
        assert forward == pytest.approx(backward)


class TestEstimatedDriveMinutes:
    """Test drive time estimation (haversine + terrain multiplier)."""

    def test_seattle_to_portland_reasonable_range(self):
        """Seattle to Portland drive time should be 170–230 minutes."""
        seattle_lat, seattle_lon = 47.6062, -122.3321
        portland_lat, portland_lon = 45.5152, -122.6784
        result = estimated_drive_minutes(
            seattle_lat, seattle_lon, portland_lat, portland_lon
        )
        assert isinstance(result, int)
        assert 170 <= result <= 230, f"Expected 170–230 min, got {result} min"

    def test_same_point_returns_zero(self):
        lat, lon = 47.6062, -122.3321
        result = estimated_drive_minutes(lat, lon, lat, lon)
        assert result == 0

    def test_symmetric(self):
        lat1, lon1 = 47.6062, -122.3321
        lat2, lon2 = 45.5152, -122.6784
        forward = estimated_drive_minutes(lat1, lon1, lat2, lon2)
        backward = estimated_drive_minutes(lat2, lon2, lat1, lon1)
        assert forward == backward


class TestFormatDriveTime:
    """Test drive time formatting."""

    def test_under_one_hour(self):
        result = format_drive_time(45)
        assert result == "~45m"

    def test_exact_hours(self):
        result = format_drive_time(120)
        assert result == "~2h"

    def test_hours_and_minutes(self):
        result = format_drive_time(90)
        assert result == "~1h 30m"

    def test_one_hour(self):
        result = format_drive_time(60)
        assert result == "~1h"

    def test_zero_minutes(self):
        result = format_drive_time(0)
        assert result == "~0m"

class TestResolveBase:
    """Test known base lookup."""

    def test_resolve_seattle_lowercase(self):
        result = resolve_base("seattle")
        assert result == KNOWN_BASES["seattle"]
        assert isinstance(result, tuple)
        assert len(result) == 2
        assert all(isinstance(x, float) for x in result)

    def test_resolve_seattle_uppercase(self):
        result = resolve_base("SEATTLE")
        assert result == KNOWN_BASES["seattle"]

    def test_resolve_seattle_mixed_case(self):
        result = resolve_base("SeAtTle")
        assert result == KNOWN_BASES["seattle"]

    def test_unknown_base_raises_value_error(self):
        with pytest.raises(ValueError, match="Unknown base 'unknown'"):
            resolve_base("unknown")

    def test_unknown_base_error_lists_known_bases(self):
        with pytest.raises(ValueError, match="Known bases:"):
            resolve_base("nowhere")

    def test_empty_string_raises_value_error(self):
        with pytest.raises(ValueError):
            resolve_base("")


class TestIsKnownBase:
    """Test base existence checking."""

    def test_bellevue_uppercase_is_known(self):
        assert is_known_base("BELLEVUE") is True

    def test_unknown_is_not_known(self):
        assert is_known_base("somewhere") is False

    def test_empty_string_is_not_known(self):
        assert is_known_base("") is False

    def test_all_known_bases_recognized(self):
        for base_name in KNOWN_BASES:
            assert is_known_base(base_name) is True


class TestGeocodeAddress:
    """Test Nominatim geocoding."""

    @respx.mock
    async def test_geocode_seattle(self):
        respx.get(
            "https://nominatim.openstreetmap.org/search",
            params={"q": "Seattle, WA", "format": "json", "limit": 1},
        ).mock(
            return_value=httpx.Response(
                200,
                json=[{"lat": "47.6", "lon": "-122.3"}],
            )
        )
        result = await geocode_address("Seattle, WA")
        assert result == (47.6, -122.3)

    @respx.mock
    async def test_geocode_portland(self):
        respx.get(
            "https://nominatim.openstreetmap.org/search",
            params={"q": "Portland, OR", "format": "json", "limit": 1},
        ).mock(
            return_value=httpx.Response(
                200,
                json=[{"lat": "45.5152", "lon": "-122.6784"}],
            )
        )
        result = await geocode_address("Portland, OR")
        assert result == (45.5152, -122.6784)

    async def test_empty_address_raises_value_error(self):
        with pytest.raises(ValueError, match="Address must be 1-200 characters"):
            await geocode_address("")

    async def test_whitespace_only_raises_value_error(self):
        with pytest.raises(ValueError, match="Address must be 1-200 characters"):
            await geocode_address("   ")

    async def test_address_too_long_raises_value_error(self):
        long_address = "x" * 201
        with pytest.raises(ValueError, match="Address must be 1-200 characters"):
            await geocode_address(long_address)

    @respx.mock
    async def test_nonexistent_address_raises_value_error(self):
        respx.get(
            "https://nominatim.openstreetmap.org/search",
            params={"q": "Nonexistent", "format": "json", "limit": 1},
        ).mock(return_value=httpx.Response(200, json=[]))
        with pytest.raises(GeocodeError) as exc:
            await geocode_address("Nonexistent")
        # The message reaches logs and PostHog's exception list: never the
        # address the user typed (SEC-16).
        assert "Nonexistent" not in str(exc.value)

    @respx.mock
    async def test_upstream_error_hides_the_address(self):
        respx.get("https://nominatim.openstreetmap.org/search").mock(
            return_value=httpx.Response(503),
        )
        with pytest.raises(GeocodeError) as exc:
            await geocode_address("123 Main St, Tacoma")
        assert "Main" not in str(exc.value)
        # raise_for_status's message carries the ?q= URL; it must not ride
        # along as the cause or context in a traceback.
        assert exc.value.__cause__ is None
        assert exc.value.__suppress_context__ is True

    @respx.mock
    async def test_network_error_hides_the_address(self):
        respx.get("https://nominatim.openstreetmap.org/search").mock(
            side_effect=httpx.ConnectError("boom"),
        )
        with pytest.raises(GeocodeError) as exc:
            await geocode_address("123 Main St, Tacoma")
        assert "Main" not in str(exc.value)
        assert exc.value.__suppress_context__ is True

    @respx.mock
    async def test_uses_user_agent_header(self):
        route = respx.get(
            "https://nominatim.openstreetmap.org/search",
            params={"q": "Test", "format": "json", "limit": 1},
        ).mock(return_value=httpx.Response(200, json=[{"lat": "0", "lon": "0"}]))
        await geocode_address("Test")
        request = route.calls[0].request
        assert "User-Agent" in request.headers
        assert "PNW-Campsites" in request.headers["User-Agent"]

    @respx.mock
    async def test_address_at_boundary_200_chars(self):
        """A 200-char address passes validation and reaches Nominatim."""
        address_200 = "a" * 200
        route = respx.get("https://nominatim.openstreetmap.org/search").mock(
            return_value=httpx.Response(200, json=[{"lat": "1", "lon": "2"}]),
        )
        assert await geocode_address(address_200) == (1.0, 2.0)
        assert route.calls[0].request.url.params["q"] == address_200

    @respx.mock
    async def test_repeat_address_is_served_from_cache(self):
        """Nominatim allows 1 req/s; the same address isn't looked up twice."""
        route = respx.get("https://nominatim.openstreetmap.org/search").mock(
            return_value=httpx.Response(200, json=[{"lat": "3", "lon": "4"}]),
        )
        assert await geocode_address("12 Cache St, Olympia") == (3.0, 4.0)
        assert await geocode_address("  12 cache st, olympia ") == (3.0, 4.0)
        assert route.call_count == 1

DIRECTIONS_URL = "https://api.mapbox.com/directions/v5/mapbox/driving"


class TestGetAccurateDriveMinutes:
    @respx.mock
    async def test_uses_mapbox_when_available(self, monkeypatch):
        monkeypatch.setenv("MAPBOX_ACCESS_TOKEN", "pk.test")
        respx.get(
            DIRECTIONS_URL + "/-122.3321,47.6062;-122.6784,45.5152",
        ).mock(
            return_value=httpx.Response(
                200,
                json={"routes": [{"duration": 10200, "distance": 280000}]},
            )
        )
        result = await get_accurate_drive_minutes(
            47.6062, -122.3321, 45.5152, -122.6784,
        )
        assert result == 170

    async def test_falls_back_to_haversine_without_token(self, monkeypatch):
        monkeypatch.delenv("MAPBOX_ACCESS_TOKEN", raising=False)
        result = await get_accurate_drive_minutes(
            47.6062, -122.3321, 45.5152, -122.6784,
        )
        # Should return haversine estimate (not raise)
        assert isinstance(result, int)
        assert result > 0

    @respx.mock
    async def test_falls_back_on_api_error(self, monkeypatch):
        monkeypatch.setenv("MAPBOX_ACCESS_TOKEN", "pk.test")
        respx.get(
            DIRECTIONS_URL + "/-122.3,47.6;-122.7,45.5",
        ).mock(return_value=httpx.Response(500))
        result = await get_accurate_drive_minutes(47.6, -122.3, 45.5, -122.7)
        # Should return haversine estimate (not raise)
        assert isinstance(result, int)
        assert result > 0


class TestKnownBases:
    def test_all_bases_have_valid_coords(self):
        for name, (lat, lon) in KNOWN_BASES.items():
            assert 30.0 < lat < 50.0, f"{name} lat {lat} out of range"
            assert -130.0 < lon < -100.0, f"{name} lon {lon} out of range"


class TestCoordinateOrigin:
    """A "near me" origin is "@lat,lon" from the phone. It never goes to
    Nominatim, and it's rounded to ~1 km whatever the client sent."""

    def test_parses_and_rounds(self):
        assert parse_coordinate_origin("@47.6062,-122.3321") == (47.61, -122.33)

    def test_tolerates_spaces(self):
        assert parse_coordinate_origin(" @45.5, -122.6 ") == (45.5, -122.6)

    def test_not_a_coordinate(self):
        assert parse_coordinate_origin("Seattle, WA") is None
        assert parse_coordinate_origin("47.6,-122.3") is None

    @pytest.mark.parametrize(
        "bad", ["@91,0", "@0,181", "@-91,0", "@abc,def", "@47.6", "@nan,0", "@inf,0", "@"]
    )
    def test_malformed_raises_without_echoing(self, bad):
        with pytest.raises(GeocodeError) as exc:
            parse_coordinate_origin(bad)
        assert bad.strip("@") not in str(exc.value) or bad == "@"

    @respx.mock(assert_all_called=False)
    async def test_geocode_address_skips_nominatim(self, respx_mock):
        route = respx_mock.get("https://nominatim.openstreetmap.org/search")
        assert await geocode_address("@47.6062,-122.3321") == (47.61, -122.33)
        assert not route.called

    @respx.mock(assert_all_called=False)
    async def test_malformed_coordinate_never_reaches_nominatim(self, respx_mock):
        route = respx_mock.get("https://nominatim.openstreetmap.org/search")
        with pytest.raises(GeocodeError):
            await geocode_address("@200,200")
        assert not route.called
