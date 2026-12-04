"""A typed origin that can't be geocoded is a labelled 422, never a 500: a 500
puts the exception (and once, the address) into the uvicorn traceback and
PostHog's exception capture (SEC-16)."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from pnw_campsites.geo import GeocodeError

ADDRESS = "123 Main St, Tacoma"


@pytest.mark.parametrize("path", ["/api/search", "/api/search/stream"])
def test_unresolvable_origin_is_a_labelled_422(api_client: TestClient, path: str, caplog):
    posthog = MagicMock()
    with (
        patch(
            "pnw_campsites.routes.search.geocode_address",
            side_effect=GeocodeError("Could not find that address"),
        ),
        patch("pnw_campsites.api.get_posthog_client", return_value=posthog),
    ):
        resp = api_client.get(
            path,
            params={"start_date": "2026-12-10", "end_date": "2026-12-12", "from": ADDRESS},
        )

    assert resp.status_code == 422
    assert "starting address" in resp.json()["detail"]
    assert "Main" not in resp.text
    posthog.capture_exception.assert_not_called()
    assert "Main" not in caplog.text


def test_known_base_skips_geocoding(api_client: TestClient):
    with patch("pnw_campsites.routes.search.geocode_address") as geo:
        api_client.get(
            "/api/search/stream",
            params={"start_date": "2026-12-10", "end_date": "2026-12-12", "from": "seattle"},
        )
    geo.assert_not_called()


@pytest.mark.parametrize("path", ["/api/search", "/api/search/stream"])
def test_out_of_range_location_is_a_422_without_geocoding_or_echo(
    api_client: TestClient, path: str, caplog
):
    """A "near me" origin is parsed, never sent to Nominatim (FEAT-25)."""
    with patch("pnw_campsites.geo.httpx.AsyncClient") as http:
        resp = api_client.get(
            path,
            params={"start_date": "2026-12-10", "end_date": "2026-12-12", "from": "@123.45,-122.33"},
        )
    assert resp.status_code == 422
    http.assert_not_called()
    assert "123.45" not in resp.text
    assert "123.45" not in caplog.text
