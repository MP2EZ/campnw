"""Analytics consent on the user record, and the server honouring it (item 14).

App Review 5.1.1(ii): collection needs consent, and withdrawing it must stop
it. The browser/app opt-out only stops client events; the server sends its
own (subscription_started, notification_sent, share_link_viewed, ...) and
tags LLM traces with the user id, so the server checks the stored choice.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

import pnw_campsites.api as api_module
import pnw_campsites.posthog_client as phmod
from pnw_campsites.monitor.db import User, WatchDB
from tests.conftest import signup_and_auth


def _user(db: WatchDB, name: str = "a") -> User:
    return db.create_user(User(email=f"{name}@example.com", password_hash="x"))


class TestConsentColumn:
    def test_new_user_has_no_recorded_choice(self, watch_db: WatchDB):
        user = _user(watch_db)
        assert user.analytics_consent == ""
        assert watch_db.is_analytics_denied(user.id) is False

    def test_denied_is_stored(self, watch_db: WatchDB):
        user = _user(watch_db)
        watch_db.update_user(user.id, analytics_consent="denied")
        assert watch_db.get_user_by_id(user.id).analytics_consent == "denied"
        assert watch_db.is_analytics_denied(user.id) is True

    def test_granted_is_not_denied(self, watch_db: WatchDB):
        user = _user(watch_db)
        watch_db.update_user(user.id, analytics_consent="granted")
        assert watch_db.is_analytics_denied(user.id) is False

    def test_unknown_user_is_not_denied(self, watch_db: WatchDB):
        assert watch_db.is_analytics_denied(999) is False

    def test_migration_adds_column_to_old_users_table(self, tmp_path: Path):
        path = tmp_path / "old.db"
        conn = sqlite3.connect(path)
        conn.execute(
            "CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT,"
            " email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,"
            " created_at TEXT NOT NULL)"
        )
        conn.execute(
            "INSERT INTO users (email, password_hash, created_at)"
            " VALUES ('old@example.com', 'x', '2025-01-01')"
        )
        conn.commit()
        conn.close()
        # Twice: the migration must be idempotent.
        WatchDB(path).close()
        db = WatchDB(path)
        user = db.get_user_by_id(1)
        assert user.analytics_consent == ""
        assert db.is_analytics_denied(user.id) is False
        db.close()


class TestProfileEndpoint:
    def test_me_reports_no_choice_by_default(self, api_client: TestClient):
        _, headers = signup_and_auth(api_client, "c1@test.com")
        me = api_client.get("/api/auth/me", headers=headers).json()["user"]
        assert me["analytics_consent"] == ""

    @pytest.mark.parametrize("value", ["granted", "denied"])
    def test_patch_stores_choice(self, api_client: TestClient, value: str):
        _, headers = signup_and_auth(api_client, "c2@test.com")
        resp = api_client.patch(
            "/api/auth/me", json={"analytics_consent": value}, headers=headers,
        )
        assert resp.status_code == 200
        assert resp.json()["user"]["analytics_consent"] == value
        me = api_client.get("/api/auth/me", headers=headers).json()["user"]
        assert me["analytics_consent"] == value

    def test_patch_rejects_other_values(self, api_client: TestClient):
        _, headers = signup_and_auth(api_client, "c3@test.com")
        resp = api_client.patch(
            "/api/auth/me", json={"analytics_consent": "maybe"}, headers=headers,
        )
        assert resp.status_code == 422


@pytest.fixture
def ph_client():
    client = MagicMock()
    with patch.object(phmod, "get_posthog_client", return_value=client):
        yield client


class TestServerHonoursOptOut:
    def test_capture_skipped_for_denied_user(self, watch_db: WatchDB, ph_client):
        user = _user(watch_db)
        watch_db.update_user(user.id, analytics_consent="denied")
        with patch.object(api_module, "_watch_db", watch_db):
            phmod.capture_event(str(user.id), "subscription_started")
        ph_client.capture.assert_not_called()

    @pytest.mark.parametrize("consent", ["", "granted"])
    def test_capture_sent_otherwise(self, watch_db: WatchDB, ph_client, consent):
        user = _user(watch_db)
        watch_db.update_user(user.id, analytics_consent=consent)
        with patch.object(api_module, "_watch_db", watch_db):
            phmod.capture_event(str(user.id), "subscription_started")
        ph_client.capture.assert_called_once()

    def test_anonymous_ids_are_sent(self, watch_db: WatchDB, ph_client):
        with patch.object(api_module, "_watch_db", watch_db):
            phmod.capture_event("watch:12", "watch_triggered")
            phmod.capture_event("share:abc", "share_link_viewed")
        assert ph_client.capture.call_count == 2

    def test_capture_works_without_a_db(self, ph_client):
        # CLI runs (watch poll) have no API database.
        with patch.object(api_module, "_watch_db", None):
            phmod.capture_event("7", "notification_sent")
        ph_client.capture.assert_called_once()

    def test_lookup_failure_never_raises_and_does_not_send(self, ph_client):
        broken = MagicMock()
        broken.is_analytics_denied.side_effect = sqlite3.OperationalError("locked")
        with patch.object(api_module, "_watch_db", broken):
            phmod.capture_event("7", "notification_sent")
        ph_client.capture.assert_not_called()


class TestLlmTraceDistinctId:
    def test_none_without_user(self):
        assert phmod.analytics_distinct_id(None) is None

    def test_user_id_when_allowed(self, watch_db: WatchDB):
        user = _user(watch_db)
        with patch.object(api_module, "_watch_db", watch_db):
            assert phmod.analytics_distinct_id(user.id) == str(user.id)

    def test_none_when_denied(self, watch_db: WatchDB):
        user = _user(watch_db)
        watch_db.update_user(user.id, analytics_consent="denied")
        with patch.object(api_module, "_watch_db", watch_db):
            assert phmod.analytics_distinct_id(user.id) is None


# ---------------------------------------------------------------------------
# Item 53: no answer yet counts as no; declined users send no LLM traces.
# ---------------------------------------------------------------------------


class TestPendingCountsAsNo:
    def test_pending_is_stored_and_treated_as_declined(self, watch_db: WatchDB):
        user = _user(watch_db, "pend")
        watch_db.update_user(user.id, analytics_consent="pending")
        assert watch_db.is_analytics_denied(user.id) is True

    def test_patch_accepts_pending(self, api_client: TestClient):
        _, headers = signup_and_auth(api_client, "pend@test.com")
        resp = api_client.patch(
            "/api/auth/me", json={"analytics_consent": "pending"}, headers=headers,
        )
        assert resp.status_code == 200
        assert resp.json()["user"]["analytics_consent"] == "pending"

    def test_capture_skipped_for_pending(self, watch_db: WatchDB, ph_client):
        user = _user(watch_db, "pend2")
        watch_db.update_user(user.id, analytics_consent="pending")
        with patch.object(api_module, "_watch_db", watch_db):
            phmod.capture_event(str(user.id), "notification_sent")
        ph_client.capture.assert_not_called()


class TestUntrackedLlmClient:
    def test_allowed_users_get_the_tracking_client(self, watch_db: WatchDB):
        user = _user(watch_db, "llm1")
        with patch.object(api_module, "_watch_db", watch_db):
            assert phmod.llm_tracking_allowed(user.id) is True
            assert phmod.llm_tracking_allowed(None) is True

    def test_declined_users_dont(self, watch_db: WatchDB):
        user = _user(watch_db, "llm2")
        watch_db.update_user(user.id, analytics_consent="denied")
        with patch.object(api_module, "_watch_db", watch_db):
            assert phmod.llm_tracking_allowed(user.id) is False

    async def test_untracked_client_drops_posthog_kwargs(self):
        inner = MagicMock()
        seen = {}

        async def create(**kwargs):
            seen.update(kwargs)
            return "ok"

        inner.messages.create = create
        client = phmod._UntrackedAnthropic(inner)
        out = await client.messages.create(
            model="m", messages=[], posthog_distinct_id="7", posthog_privacy_mode=True,
        )
        assert out == "ok"
        assert seen == {"model": "m", "messages": []}

    def test_get_anthropic_client_untracked(self):
        client = phmod.get_anthropic_client("sk-test", track=False)
        assert isinstance(client, phmod._UntrackedAnthropic)


class TestPendingNeverOverwritesAnswer:
    """Item 53 review: a late "pending" PATCH can't undo an answer."""

    @pytest.mark.parametrize("answer", ["granted", "denied"])
    def test_pending_after_answer_is_ignored(self, api_client: TestClient, answer: str):
        _, headers = signup_and_auth(api_client, f"po-{answer}@test.com")
        api_client.patch("/api/auth/me", json={"analytics_consent": answer}, headers=headers)
        resp = api_client.patch(
            "/api/auth/me", json={"analytics_consent": "pending"}, headers=headers,
        )
        assert resp.status_code == 200
        assert resp.json()["user"]["analytics_consent"] == answer

    def test_pending_on_a_fresh_account_is_stored(self, api_client: TestClient):
        _, headers = signup_and_auth(api_client, "po-new@test.com")
        resp = api_client.patch(
            "/api/auth/me", json={"analytics_consent": "pending"}, headers=headers,
        )
        assert resp.json()["user"]["analytics_consent"] == "pending"


class TestPollerHonoursConsent:
    async def test_alert_text_untracked_for_declined_owner(self, watch_db: WatchDB):
        from pnw_campsites.monitor.db import Watch

        user = _user(watch_db, "poll1")
        watch_db.update_user(user.id, analytics_consent="denied")
        watch = watch_db.add_watch(Watch(
            facility_id="1", name="Camp", start_date="2026-06-01",
            end_date="2026-06-30", user_id=user.id, notify_topic="t",
        ))
        result = MagicMock(has_changes=True, watch=watch)
        result.changes = [MagicMock(new_dates=["2026-06-10"])]
        seen = {}

        async def fake_enrich(name, count, dates, api_key=None, track=True):
            seen["track"] = track
            return "msg"

        with (
            patch.object(api_module, "_watch_db", watch_db),
            patch("pnw_campsites.enrichment.notifications.enrich_notification", fake_enrich),
        ):
            await api_module._enrich_poll_results([result])
        assert seen["track"] is False
