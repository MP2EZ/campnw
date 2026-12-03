"""Export data covers every table that holds a user's rows (item 18).

The export used to stop at the profile, watches and search history, leaving
out trips, shared links, push registrations, planner sessions, billing
events and notification history.
"""

from __future__ import annotations

import json

from pnw_campsites.monitor.db import User, Watch, WatchDB

# A table holds a person's rows if it has one of these columns.
OWNER_COLUMNS = {"user_id", "created_by"}


def _tables_with_owner(db: WatchDB) -> set[str]:
    tables = [
        r[0] for r in db._conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
            " AND name NOT LIKE 'sqlite_%'"
        )
    ]
    return {
        t for t in tables
        if OWNER_COLUMNS & {r[1] for r in db._conn.execute(f"PRAGMA table_info({t})")}
    }


def _seed(db: WatchDB) -> int:
    user = db.create_user(User(
        email="camper@example.com", password_hash="secret-hash",
        display_name="Camper", supabase_id="sb-123",
    ))
    uid = user.id
    db.update_user(uid, stripe_customer_id="cus_secret", subscription_id="sub_secret")
    watch = db.add_watch(Watch(
        facility_id="232465", name="Ohanapecosh", start_date="2026-06-01",
        end_date="2026-06-30", user_id=uid, days_of_week="fri,sat",
        notify_topic="secret-ntfy-topic", session_token="anon-token",
    ))
    db.log_notification(watch.id, "push", "sent", changes_count=2)
    db.save_search(uid, json.dumps({"state": "WA"}), result_count=3)
    trip = db.create_trip(uid, "Rainier weekend")
    db.add_campground_to_trip(trip.id, "232465", name="Ohanapecosh")
    db.create_shared_link(uid, trip_id=trip.id)
    db.save_push_subscription(uid, "", "https://push.example/abc", "p256dh-key", "auth-secret")
    db.save_device_token(uid, "apns-device-token", "ios")
    db.log_subscription_event(uid, "checkout.session.completed", "free", "pro")
    db.log_planner_session(user_id=uid)
    return uid


def test_every_owned_table_is_exported(watch_db: WatchDB):
    """A new table with a user_id or created_by must be added to the export.
    (Tables reached through a watch or trip, like trip_campgrounds and
    notification_log, are exported under their parent; snapshots hold
    campground availability, not the person's data.)"""
    uid = _seed(watch_db)
    export = watch_db.get_user_export(uid)
    owned = _tables_with_owner(watch_db) - {"users"}
    missing = {t for t in owned if not export.get(t)}
    assert missing == set()


def test_children_of_owned_rows_are_exported(watch_db: WatchDB):
    uid = _seed(watch_db)
    export = watch_db.get_user_export(uid)
    assert export["trips"][0]["campgrounds"][0]["facility_id"] == "232465"
    assert export["notification_log"][0]["channel"] == "push"
    assert export["notification_log"][0]["changes_count"] == 2


def test_profile_has_preferences_and_plan(watch_db: WatchDB):
    uid = _seed(watch_db)
    user = watch_db.get_user_export(uid)["user"]
    assert user["email"] == "camper@example.com"
    for key in (
        "recommendations_enabled", "preferred_tags", "onboarding_complete",
        "subscription_status", "subscription_expires_at", "last_login_at",
    ):
        assert key in user


def test_no_secrets_or_internal_ids(watch_db: WatchDB):
    uid = _seed(watch_db)
    text = json.dumps(watch_db.get_user_export(uid))
    for secret in (
        "secret-hash", "sb-123", "auth-secret", "p256dh-key", "apns-device-token",
        "cus_secret", "sub_secret", "secret-ntfy-topic", "anon-token",
    ):
        assert secret not in text
    assert "password_hash" not in text


def test_other_users_rows_stay_out(watch_db: WatchDB):
    uid = _seed(watch_db)
    other = watch_db.create_user(User(email="other@example.com", password_hash="x"))
    watch_db.create_trip(other.id, "Not mine")
    watch_db.log_subscription_event(other.id, "customer.subscription.deleted")
    export = watch_db.get_user_export(uid)
    assert [t["name"] for t in export["trips"]] == ["Rainier weekend"]
    assert len(export["subscription_events"]) == 1


def test_every_users_column_is_classified(watch_db: WatchDB):
    """A new users column must be listed as exported or withheld, so a new
    secret can't slip into exports by default."""
    cols = {r[1] for r in watch_db._conn.execute("PRAGMA table_info(users)")}
    assert cols == WatchDB._EXPORT_USER_FIELDS | WatchDB._EXPORT_SKIP_USER


def test_watches_export_every_setting(watch_db: WatchDB):
    uid = _seed(watch_db)
    watch = watch_db.get_user_export(uid)["watches"][0]
    for key in ("days_of_week", "booking_system", "notification_channel", "site_types"):
        assert key in watch
    assert "fri,sat" in watch["days_of_week"]
    assert watch["enabled"] is True


def test_live_share_links_leave_out_their_key(watch_db: WatchDB):
    """The uuid opens the shared page; an export shouldn't hand it on."""
    uid = _seed(watch_db)
    link = watch_db.get_user_export(uid)["shared_links"][0]
    assert "uuid" not in link
    assert link["trip_id"]
