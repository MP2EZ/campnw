"""CORS for the native shells (MAINT-15)."""

from __future__ import annotations

from fastapi.testclient import TestClient


def _preflight(client: TestClient, origin: str):
    return client.options(
        "/api/auth/me",
        headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
    )


def test_ios_shell_origin_is_allowed(api_client: TestClient):
    resp = _preflight(api_client, "capacitor://localhost")
    assert resp.headers.get("access-control-allow-origin") == "capacitor://localhost"


def test_android_origin_is_not_allowed_until_there_is_an_android_app(api_client: TestClient):
    # https://localhost is any local HTTPS dev server, not only an Android shell.
    resp = _preflight(api_client, "https://localhost")
    assert "access-control-allow-origin" not in resp.headers
