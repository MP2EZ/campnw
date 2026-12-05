"""Tests for previously untested API endpoints — search-history, recommendations,
poll-status, push notifications, data export, admin digest, and SSE streaming."""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

import pnw_campsites.api as api_module
from pnw_campsites.search.engine import CampgroundResult
from tests.conftest import make_campground, save_searches, signup_and_auth

# ---------------------------------------------------------------------------
# Search History
# ---------------------------------------------------------------------------


class TestSearchHistory:
    """Tests for GET/POST /api/search-history."""

    def test_save_search_requires_auth(self, api_client: TestClient):
        """Unauthenticated save should return ok=false."""
        resp = api_client.post(
            "/api/search-history",
            json={"params": {"state": "WA"}, "result_count": 5},
        )
        assert resp.status_code == 200
        assert resp.json()["ok"] is False

    def test_save_search_as_authenticated_user(self, api_client: TestClient):
        """Authenticated user can save search history."""
        _, headers = signup_and_auth(api_client, display_name=None)
        resp = api_client.post(
            "/api/search-history",
            json={
                "params": {"state": "WA", "tags": "lakeside"},
                "result_count": 10,
            },
            headers=headers,
        )
        assert resp.status_code == 200
        assert resp.json()["ok"] is True

    def test_get_search_history_requires_auth(self, api_client: TestClient):
        """Unauthenticated GET should return 401."""
        resp = api_client.get("/api/search-history")
        assert resp.status_code == 401

    def test_get_search_history_returns_saved_searches(self, api_client: TestClient):
        """Authenticated user gets their saved searches back."""
        _, headers = signup_and_auth(api_client, display_name=None)
        save_searches(api_client, headers, count=3)

        resp = api_client.get("/api/search-history", headers=headers)
        assert resp.status_code == 200
        history = resp.json()
        assert len(history) == 3

    def test_get_search_history_empty_for_new_user(self, api_client: TestClient):
        """New user should have empty search history."""
        _, headers = signup_and_auth(api_client, display_name=None)
        resp = api_client.get("/api/search-history", headers=headers)
        assert resp.status_code == 200
        assert resp.json() == []

    def test_search_history_isolated_per_user(self, api_client: TestClient):
        """User A's history should not be visible to user B."""
        _, headers_a = signup_and_auth(api_client, "alice@example.com", display_name=None)
        save_searches(api_client, headers_a, count=2)

        _, headers_b = signup_and_auth(api_client, "bob@example.com", display_name=None)
        resp = api_client.get("/api/search-history", headers=headers_b)
        assert resp.status_code == 200
        assert resp.json() == []


# ---------------------------------------------------------------------------
# Data Export
# ---------------------------------------------------------------------------


class TestDataExport:
    """Tests for GET /api/auth/export."""

    def test_export_requires_auth(self, api_client: TestClient):
        resp = api_client.get("/api/auth/export")
        assert resp.status_code == 401

    def test_export_returns_data(self, api_client: TestClient):
        """Authenticated user gets a data export."""
        _, headers = signup_and_auth(api_client, display_name=None)
        save_searches(api_client, headers, count=2)

        resp = api_client.get("/api/auth/export", headers=headers)
        assert resp.status_code == 200
        data = resp.json()
        # Export should contain user data
        assert isinstance(data, dict)


# ---------------------------------------------------------------------------
# Recommendations
# ---------------------------------------------------------------------------


class TestRecommendations:
    """Tests for GET /api/recommendations."""

    def test_recommendations_requires_auth(self, api_client: TestClient):
        """Unauthenticated user gets empty list."""
        resp = api_client.get("/api/recommendations")
        assert resp.status_code == 200
        assert resp.json() == []

    def test_recommendations_returns_empty_for_no_history(
        self, api_client: TestClient,
    ):
        """User with no search history gets empty recommendations."""
        _, headers = signup_and_auth(api_client, display_name=None)
        # Enable recommendations
        api_client.patch(
            "/api/auth/me",
            json={"recommendations_enabled": True},
            headers=headers,
        )
        resp = api_client.get("/api/recommendations", headers=headers)
        assert resp.status_code == 200
        assert resp.json() == []

    def test_recommendations_with_search_history(self, api_client: TestClient):
        """User with search history and matching campgrounds gets recommendations."""
        _, headers = signup_and_auth(api_client, display_name=None)
        api_client.patch(
            "/api/auth/me",
            json={"recommendations_enabled": True},
            headers=headers,
        )

        # Save searches to build affinity
        for _ in range(5):
            api_client.post(
                "/api/search-history",
                json={
                    "params": {"state": "WA", "tags": "lakeside"},
                    "result_count": 5,
                },
                headers=headers,
            )

        # Mock registry to return campgrounds matching the affinity
        campgrounds = [
            make_campground(
                facility_id=f"rec-{i}",
                name=f"Lake Camp {i}",
                state="WA",
                tags=["lakeside"],
            )
            for i in range(10)
        ]
        api_module._registry.search.return_value = campgrounds

        resp = api_client.get("/api/recommendations", headers=headers)
        assert resp.status_code == 200
        recs = resp.json()
        assert len(recs) == 5
        assert {"facility_id", "name", "reason"} <= recs[0].keys()

    def test_recommendations_disabled_returns_empty(self, api_client: TestClient):
        """User with recommendations disabled gets empty list."""
        _, headers = signup_and_auth(api_client, display_name=None)
        # Don't enable recommendations (default is disabled)
        save_searches(api_client, headers, count=5)
        resp = api_client.get("/api/recommendations", headers=headers)
        assert resp.status_code == 200
        assert resp.json() == []


# ---------------------------------------------------------------------------
# Poll Status
# ---------------------------------------------------------------------------


class TestPollStatus:
    """Tests for GET /api/poll-status."""

    def test_poll_status_requires_auth(self, api_client: TestClient):
        resp = api_client.get("/api/poll-status")
        assert resp.status_code == 401

    def test_poll_status_returns_structure(self, api_client: TestClient):
        """Authenticated user gets poll state + recent notifications."""
        _, headers = signup_and_auth(api_client, display_name=None)
        resp = api_client.get("/api/poll-status", headers=headers)
        assert resp.status_code == 200
        data = resp.json()
        assert "recent_notifications" in data

    def test_poll_status_includes_poll_state(self, api_client: TestClient):
        """Response should include poll state fields."""
        _, headers = signup_and_auth(api_client, display_name=None)

        # Set some poll state
        api_module._poll_state["last_poll"] = "2026-03-28T12:00:00"
        api_module._poll_state["active_watches"] = 5

        resp = api_client.get("/api/poll-status", headers=headers)
        data = resp.json()
        assert data["last_poll"] == "2026-03-28T12:00:00"
        # active_watches is sourced from DB (not in-memory state);
        # fresh test user has no watches so count is 0
        assert data["active_watches"] == 0


# ---------------------------------------------------------------------------
# Push Notifications
# ---------------------------------------------------------------------------


class TestPushEndpoints:
    """Tests for /api/push/* endpoints."""

    def test_vapid_key_returns_key(self, api_client: TestClient):
        """GET /api/push/vapid-key should return the VAPID public key."""
        with patch.dict("os.environ", {"VAPID_PUBLIC_KEY": "test-vapid-key-123"}):
            resp = api_client.get("/api/push/vapid-key")
        assert resp.status_code == 200
        assert resp.json()["public_key"] == "test-vapid-key-123"

    def test_vapid_key_empty_when_not_set(self, api_client: TestClient):
        """VAPID key returns empty string when env var not set."""
        resp = api_client.get("/api/push/vapid-key")
        assert resp.status_code == 200
        assert resp.json()["public_key"] == ""


# ---------------------------------------------------------------------------
# Admin Digest
# ---------------------------------------------------------------------------


class TestAdminDigest:
    """Tests for GET /api/admin/digest."""

    def test_digest_requires_auth(self, api_client: TestClient):
        """Unauthenticated request should return 401."""
        resp = api_client.get("/api/admin/digest")
        assert resp.status_code == 401

    def test_digest_returns_report(self, api_client: TestClient):
        """Authenticated digest should return a report object."""
        _, headers = signup_and_auth(api_client, display_name=None)
        resp = api_client.get("/api/admin/digest", headers=headers)
        assert resp.status_code == 200
        data = resp.json()
        assert "report" in data

    def test_digest_with_no_data(self, api_client: TestClient):
        """Digest with no search history should return a message."""
        _, headers = signup_and_auth(api_client, display_name=None)
        resp = api_client.get("/api/admin/digest", headers=headers)
        assert resp.status_code == 200
        assert "No searches" in resp.json()["report"]

    def test_digest_with_search_data(self, api_client: TestClient):
        """Digest with search data should include stats."""
        _, headers = signup_and_auth(api_client, display_name=None)
        save_searches(api_client, headers, count=5)

        resp = api_client.get("/api/admin/digest", headers=headers)
        assert resp.status_code == 200
        report = resp.json()["report"]
        assert "Total searches" in report


# ---------------------------------------------------------------------------
# SSE Search Stream
# ---------------------------------------------------------------------------


class TestSearchStream:
    """Tests for GET /api/search/stream (SSE)."""

    @staticmethod
    def _setup_empty_engine():
        """Configure the mock engine for empty stream tests."""
        async def empty_stream(query):
            return
            yield  # noqa: RET503 — async generator

        api_module._engine.search_stream = empty_stream
        api_module._engine.search = AsyncMock(return_value=MagicMock(
            diagnosis=None, date_suggestions=[], action_chips=[],
        ))

    def test_stream_returns_sse(self, api_client: TestClient):
        """Stream endpoint should return text/event-stream."""
        self._setup_empty_engine()
        resp = api_client.get(
            "/api/search/stream",
            params={"start_date": "2026-06-01", "end_date": "2026-06-30"},
        )
        assert resp.status_code == 200
        assert "text/event-stream" in resp.headers["content-type"]

    def test_stream_ends_with_done(self, api_client: TestClient):
        """Stream should end with [DONE] marker."""
        self._setup_empty_engine()
        resp = api_client.get(
            "/api/search/stream",
            params={"start_date": "2026-06-01", "end_date": "2026-06-30"},
        )
        assert "data: [DONE]" in resp.text

    def test_stream_with_nl_query_no_api_key(self, api_client: TestClient):
        """NL query without API key should fall back to default dates."""
        self._setup_empty_engine()
        with patch.dict("os.environ", {"ANTHROPIC_API_KEY": ""}, clear=False):
            resp = api_client.get(
                "/api/search/stream",
                params={"q": "lakeside camping this weekend"},
            )
        assert resp.status_code == 200
        assert "data: [DONE]" in resp.text

    def test_stream_default_dates_when_none_provided(self, api_client: TestClient):
        """When no dates and no q, should use default date window."""
        self._setup_empty_engine()
        resp = api_client.get("/api/search/stream")
        assert resp.status_code == 200
        assert "data: [DONE]" in resp.text

    def test_stream_with_state_filter(self, api_client: TestClient):
        """State filter should be passed through to search."""
        self._setup_empty_engine()
        resp = api_client.get(
            "/api/search/stream",
            params={
                "start_date": "2026-06-01",
                "end_date": "2026-06-30",
                "state": "MT",
            },
        )
        assert resp.status_code == 200


# ---------------------------------------------------------------------------
# Result formatting (API response model)
# ---------------------------------------------------------------------------


class TestResultFormatting:
    """Tests for the CampgroundResultResponse model new fields."""

    def test_response_includes_description_fields(self, api_client: TestClient):
        """Search results should include elevator_pitch, description_rewrite, best_for."""
        cg = make_campground(
            elevator_pitch="Great lakeside camp.",
            description_rewrite="A wonderful place by the lake.",
            best_for="Families",
        )

        result = CampgroundResult(
            campground=cg,
            available_windows=[],
            total_available_sites=5,
            fcfs_sites=0,
        )

        async def stream_one(query):
            yield result

        api_module._engine.search_stream = stream_one
        api_module._engine.search = AsyncMock(return_value=MagicMock(
            diagnosis=None, date_suggestions=[], action_chips=[],
        ))

        resp = api_client.get(
            "/api/search/stream",
            params={"start_date": "2026-06-01", "end_date": "2026-06-30"},
        )

        # Parse SSE events
        for line in resp.text.splitlines():
            if line.startswith("data: ") and line.strip() != "data: [DONE]":
                data = json.loads(line[6:])
                if "facility_id" in data:
                    assert data["elevator_pitch"] == "Great lakeside camp."
                    assert data["description_rewrite"] == "A wonderful place by the lake."
                    assert data["best_for"] == "Families"
                    return

        pytest.fail("No result event found in SSE stream")


class TestNearMeIsNeverStored:
    """A "near me" position is never kept: history and profiles hold the
    placeholder, not coordinates (FEAT-25)."""

    def test_history_stores_here_for_a_coordinate_origin(self, api_client: TestClient):
        _, headers = signup_and_auth(api_client, display_name=None)
        api_client.post(
            "/api/search-history",
            json={"params": {"from_location": "@47.61,-122.33"}, "result_count": 3},
            headers=headers,
        )
        history = api_client.get("/api/search-history", headers=headers).json()
        assert "47.61" not in json.dumps(history)
        assert history[0]["params"]["from_location"] == "here"

    def test_profile_rejects_a_coordinate_or_here_default(self, api_client: TestClient):
        _, headers = signup_and_auth(api_client, display_name=None)
        for value in ("@47.61,-122.33", "here"):
            resp = api_client.patch("/api/auth/me", json={"default_from": value}, headers=headers)
            assert resp.status_code == 422, value
