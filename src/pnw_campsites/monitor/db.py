"""SQLite-backed watch state for campground monitoring."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from dataclasses import dataclass, field, fields
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

_docker_db = Path("/app/data/watches.db")

MAX_DEVICE_TOKENS_PER_USER = 5
_local_db = Path(__file__).resolve().parents[3] / "data" / "watches.db"
DEFAULT_DB_PATH = _docker_db if _docker_db.parent.exists() else _local_db

SCHEMA = """\
CREATE TABLE IF NOT EXISTS watches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    facility_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    min_nights INTEGER DEFAULT 1,
    days_of_week TEXT,           -- JSON array of ints, null means all days
    notify_topic TEXT DEFAULT '', -- ntfy topic or Pushover key
    session_token TEXT DEFAULT '',  -- anonymous ownership token
    user_id INTEGER,
    enabled INTEGER DEFAULT 1,
    created_at TEXT,
    booking_system TEXT NOT NULL DEFAULT 'recgov'
);

CREATE TABLE IF NOT EXISTS snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    watch_id INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
    polled_at TEXT NOT NULL,
    available_sites TEXT NOT NULL DEFAULT '{}',  -- JSON: {site_id: [dates]}
    UNIQUE(watch_id, polled_at)
);

CREATE INDEX IF NOT EXISTS idx_snapshots_watch ON snapshots(watch_id);
"""


@dataclass
class Watch:
    """A watched campground + date range."""

    id: int | None = None
    facility_id: str = ""
    name: str = ""
    start_date: str = ""  # YYYY-MM-DD
    end_date: str = ""  # YYYY-MM-DD
    min_nights: int = 1
    days_of_week: list[int] | None = None
    notify_topic: str = ""
    session_token: str = ""
    user_id: int | None = None
    notification_channel: str = ""  # ntfy, pushover, web_push, or ""
    enabled: bool = True
    created_at: str = ""
    booking_system: str = "recgov"
    trip_id: int | None = None
    watch_type: str = "single"  # "single", "template" or "release"
    search_params: str = ""  # JSON search pattern for template watches
    # Site filters, the search's `who` rules (search/who.py).
    # None = any site; a site the booking system says nothing about passes.
    min_people: int | None = None
    equipment: str | None = None  # tent | van | trailer
    rig_length: int | None = None  # feet, trailers only
    site_types: list[str] | None = None  # any of who.SITE_TYPES
    # Release reminders: the day the stay's first night opens.
    releases_on: str | None = None  # YYYY-MM-DD, release watches only

    @property
    def has_site_filters(self) -> bool:
        return bool(self.min_people or self.equipment or self.site_types)


_WATCH_FIELDS = {f.name for f in fields(Watch)}


@dataclass
class User:
    """A registered user."""

    id: int | None = None
    email: str = ""
    password_hash: str = ""
    display_name: str = ""
    home_base: str = ""
    default_state: str = ""
    default_nights: int = 2
    default_from: str = ""
    recommendations_enabled: bool = False
    preferred_tags: list[str] | None = None
    onboarding_complete: bool = False
    created_at: str = ""
    last_login_at: str | None = None
    supabase_id: str | None = None
    subscription_status: str = "free"  # "free" or "pro"
    stripe_customer_id: str = ""
    subscription_id: str = ""
    subscription_expires_at: str = ""
    # "" = no choice recorded (the web's opt-out model), "granted",
    # "denied", or "pending" (the app is asking and has no answer yet). Set
    # from the app's prompt or an analytics toggle; the server skips its own
    # PostHog events for "denied" and "pending" (posthog_client).
    analytics_consent: str = ""


@dataclass
class Snapshot:
    """A point-in-time availability snapshot for a watch."""

    watch_id: int
    polled_at: str
    available_sites: dict[str, list[str]] = field(
        default_factory=dict
    )  # site_id -> [available dates]


@dataclass
class Trip:
    """A trip grouping campgrounds together."""

    id: int | None = None
    user_id: int | None = None
    name: str = ""
    start_date: str = ""
    end_date: str = ""
    notes: str = ""
    created_at: str = ""
    updated_at: str = ""


@dataclass
class TripCampground:
    """A campground associated with a trip."""

    id: int | None = None
    trip_id: int | None = None
    facility_id: str = ""
    source: str = "recgov"
    name: str = ""
    sort_order: int = 0
    notes: str = ""
    added_at: str = ""


@dataclass
class SharedLink:
    """A shareable link for a watch or trip."""

    id: int | None = None
    uuid: str = ""
    watch_id: int | None = None
    trip_id: int | None = None
    created_by: int | None = None
    expires_at: str = ""
    revoked: bool = False
    created_at: str = ""


_USER_FIELDS = {f.name for f in fields(User)}


def _as_iso_date(value: date | str | None) -> str | None:
    """Normalize a date or ISO string to YYYY-MM-DD for cache range columns."""
    if value is None:
        return None
    if isinstance(value, str):
        return value[:10]
    return value.isoformat()


class WatchDB:
    """CRUD for watch state."""

    def __init__(self, db_path: Path | str = DEFAULT_DB_PATH) -> None:
        self._db_path = Path(db_path)
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(str(self._db_path))
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA foreign_keys=ON")
        self._conn.executescript(SCHEMA)
        self._migrate()

    def close(self) -> None:
        self._conn.close()

    def __enter__(self) -> WatchDB:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def _migrate(self) -> None:
        """Run schema migrations for columns/tables added after initial release."""
        cols = [r[1] for r in self._conn.execute("PRAGMA table_info(watches)")]
        if "session_token" not in cols:
            self._conn.execute(
                'ALTER TABLE watches ADD COLUMN session_token TEXT DEFAULT ""'
            )
        if "user_id" not in cols:
            self._conn.execute(
                "ALTER TABLE watches"
                " ADD COLUMN user_id INTEGER"
            )
        # Drop UNIQUE(facility_id, start_date, end_date) — now per-user
        table_sql = self._conn.execute(
            "SELECT sql FROM sqlite_master"
            " WHERE type='table' AND name='watches'"
        ).fetchone()
        if table_sql and "UNIQUE" in table_sql[0]:
            self._conn.executescript("""\
                CREATE TABLE watches_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    facility_id TEXT NOT NULL,
                    name TEXT NOT NULL DEFAULT '',
                    start_date TEXT NOT NULL,
                    end_date TEXT NOT NULL,
                    min_nights INTEGER DEFAULT 1,
                    days_of_week TEXT,
                    notify_topic TEXT DEFAULT '',
                    session_token TEXT DEFAULT '',
                    user_id INTEGER,
                    enabled INTEGER DEFAULT 1,
                    created_at TEXT
                );
                INSERT INTO watches_new
                    SELECT id, facility_id, name, start_date,
                           end_date, min_nights, days_of_week,
                           notify_topic, session_token, user_id,
                           enabled, created_at
                    FROM watches;
                DROP TABLE watches;
                ALTER TABLE watches_new RENAME TO watches;
            """)
        # Users table
        self._conn.executescript("""\
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                display_name TEXT DEFAULT '',
                home_base TEXT DEFAULT '',
                default_state TEXT DEFAULT '',
                default_nights INTEGER DEFAULT 2,
                default_from TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                last_login_at TEXT
            );
            CREATE TABLE IF NOT EXISTS search_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                params TEXT NOT NULL,
                result_count INTEGER DEFAULT 0,
                searched_at TEXT NOT NULL
            );
        """)
        # v0.5 tables: cache, history, notification log
        self._conn.executescript("""\
            CREATE TABLE IF NOT EXISTS availability_cache (
                campground_id TEXT NOT NULL,
                month TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'recgov',
                payload TEXT NOT NULL,
                cached_at TEXT NOT NULL,
                -- The date span this payload actually covers. Without it the
                -- cache was keyed on the start month alone, so a narrow
                -- payload would satisfy a later wider request and return
                -- incomplete availability.
                range_start TEXT,
                range_end TEXT,
                PRIMARY KEY (campground_id, month, source)
            );
            -- Oregon (ReserveAmerica) availability, one row per fetched
            -- window: every page of [arrival, departure] for one park. Searches
            -- look rows up by night, so windows that start on different days
            -- still answer each other's nights.
            CREATE TABLE IF NOT EXISTS ra_window_cache (
                park_id TEXT NOT NULL,
                arrival TEXT NOT NULL,
                departure TEXT NOT NULL,
                payload TEXT NOT NULL,
                -- When the window's first page was requested: its oldest data.
                fetched_at TEXT NOT NULL,
                PRIMARY KEY (park_id, arrival, departure)
            );
            CREATE TABLE IF NOT EXISTS availability_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                campground_id TEXT NOT NULL,
                site_id TEXT NOT NULL,
                date TEXT NOT NULL,
                status TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'recgov',
                observed_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_avail_hist_lookup
                ON availability_history(campground_id, date);
            CREATE INDEX IF NOT EXISTS idx_avail_hist_observed
                ON availability_history(observed_at);
            CREATE TABLE IF NOT EXISTS status_transitions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                campground_id TEXT NOT NULL,
                site_id TEXT NOT NULL,
                date TEXT NOT NULL,
                old_status TEXT NOT NULL,
                new_status TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'recgov',
                observed_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_transitions_lookup
                ON status_transitions(campground_id, date);
            CREATE TABLE IF NOT EXISTS availability_daily (
                campground_id TEXT NOT NULL,
                site_id TEXT NOT NULL,
                date TEXT NOT NULL,
                status TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'recgov',
                first_seen TEXT NOT NULL,
                last_seen TEXT NOT NULL,
                observation_count INTEGER DEFAULT 1,
                PRIMARY KEY (campground_id, site_id, date)
            );
            -- The PK's second column is site_id, so it cannot seek on a date
            -- range. record_availability_history diffs one month at a time and
            -- needs (campground_id, date) to avoid scanning the campground's
            -- whole accumulated partition.
            CREATE INDEX IF NOT EXISTS idx_availability_daily_cg_date
                ON availability_daily(campground_id, date);
            CREATE TABLE IF NOT EXISTS notification_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                watch_id INTEGER REFERENCES watches(id)
                    ON DELETE CASCADE,
                channel TEXT NOT NULL,
                status TEXT NOT NULL,
                changes_count INTEGER DEFAULT 0,
                sent_at TEXT NOT NULL
            );
        """)
        # availability_cache range tracking. CREATE TABLE IF NOT EXISTS leaves
        # an existing table alone, so add the columns explicitly. Existing rows
        # keep NULL ranges and are treated as misses until refetched — see
        # get_cached_availability.
        cache_cols = [
            r[1] for r in self._conn.execute(
                "PRAGMA table_info(availability_cache)"
            )
        ]
        for col in ("range_start", "range_end"):
            if cache_cols and col not in cache_cols:
                self._conn.execute(
                    f"ALTER TABLE availability_cache ADD COLUMN {col} TEXT"
                )
                self._conn.commit()

        # v0.5 watch column: notification_channel
        watch_cols = [
            r[1] for r in self._conn.execute(
                "PRAGMA table_info(watches)"
            )
        ]
        if "notification_channel" not in watch_cols:
            self._conn.execute(
                "ALTER TABLE watches ADD COLUMN"
                " notification_channel TEXT DEFAULT ''"
            )
        # v0.5 push subscriptions table
        self._conn.executescript("""\
            CREATE TABLE IF NOT EXISTS push_subscriptions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                session_token TEXT DEFAULT '',
                endpoint TEXT NOT NULL UNIQUE,
                p256dh TEXT NOT NULL,
                auth TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            -- Native (APNs) device tokens. Signed-in users only, so user_id
            -- is required and account deletion cascades.
            CREATE TABLE IF NOT EXISTS device_push_tokens (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                token TEXT NOT NULL UNIQUE,
                platform TEXT NOT NULL DEFAULT 'ios',
                created_at TEXT NOT NULL,
                last_seen_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_device_push_tokens_user
                ON device_push_tokens(user_id);
        """)
        # recommendations opt-in flag
        user_cols = [
            r[1] for r in self._conn.execute("PRAGMA table_info(users)")
        ]
        if "recommendations_enabled" not in user_cols:
            self._conn.execute(
                "ALTER TABLE users ADD COLUMN"
                " recommendations_enabled INTEGER DEFAULT 0"
            )
        if "preferred_tags" not in user_cols:
            self._conn.execute(
                "ALTER TABLE users ADD COLUMN"
                " preferred_tags TEXT DEFAULT '[]'"
            )
        if "onboarding_complete" not in user_cols:
            self._conn.execute(
                "ALTER TABLE users ADD COLUMN"
                " onboarding_complete INTEGER DEFAULT 0"
            )
        # Supabase Auth: supabase_id on users
        if "supabase_id" not in user_cols:
            self._conn.execute(
                "ALTER TABLE users ADD COLUMN supabase_id TEXT"
            )
            self._conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_supabase_id "
                "ON users(supabase_id) WHERE supabase_id IS NOT NULL"
            )
        # trips
        self._conn.executescript("""\
            CREATE TABLE IF NOT EXISTS trips (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL DEFAULT '',
                start_date TEXT DEFAULT '',
                end_date TEXT DEFAULT '',
                notes TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_trips_user ON trips(user_id);
            CREATE TABLE IF NOT EXISTS trip_campgrounds (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
                facility_id TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'recgov',
                name TEXT NOT NULL DEFAULT '',
                sort_order INTEGER DEFAULT 0,
                notes TEXT DEFAULT '',
                added_at TEXT NOT NULL,
                UNIQUE(trip_id, facility_id, source)
            );
        """)
        # link watches to trips
        watch_cols2 = [
            r[1] for r in self._conn.execute("PRAGMA table_info(watches)")
        ]
        if "trip_id" not in watch_cols2:
            self._conn.execute(
                "ALTER TABLE watches ADD COLUMN trip_id INTEGER"
            )
        # booking_system on watches
        if "booking_system" not in watch_cols2:
            self._conn.execute(
                "ALTER TABLE watches ADD COLUMN"
                " booking_system TEXT NOT NULL DEFAULT 'recgov'"
            )
        # shared links
        self._conn.executescript("""\
            CREATE TABLE IF NOT EXISTS shared_links (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                uuid TEXT NOT NULL UNIQUE,
                watch_id INTEGER REFERENCES watches(id) ON DELETE CASCADE,
                trip_id INTEGER REFERENCES trips(id) ON DELETE CASCADE,
                created_by INTEGER NOT NULL REFERENCES users(id),
                expires_at TEXT NOT NULL,
                revoked INTEGER DEFAULT 0,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_shared_uuid ON shared_links(uuid);
        """)
        self._conn.commit()

        # analytics digests
        self._conn.executescript("""\
            CREATE TABLE IF NOT EXISTS analytics_digests (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                digest_type TEXT NOT NULL,
                period TEXT NOT NULL,
                content TEXT NOT NULL,
                generated_at TEXT NOT NULL,
                UNIQUE(digest_type, period)
            );
        """)
        # template watches
        watch_cols3 = [
            r[1] for r in self._conn.execute("PRAGMA table_info(watches)")
        ]
        if "watch_type" not in watch_cols3:
            self._conn.execute(
                "ALTER TABLE watches ADD COLUMN"
                " watch_type TEXT DEFAULT 'single'"
            )
        if "search_params" not in watch_cols3:
            self._conn.execute(
                "ALTER TABLE watches ADD COLUMN"
                " search_params TEXT DEFAULT ''"
            )
        # Site filters. NULL on existing rows = unfiltered, as before.
        for col, kind in (
            ("min_people", "INTEGER"), ("equipment", "TEXT"),
            ("rig_length", "INTEGER"), ("site_types", "TEXT"),
            ("releases_on", "TEXT"),
        ):
            if col not in watch_cols3:
                self._conn.execute(f"ALTER TABLE watches ADD COLUMN {col} {kind}")
        # billing: subscription state on users
        user_cols2 = [
            r[1] for r in self._conn.execute("PRAGMA table_info(users)")
        ]
        if "subscription_status" not in user_cols2:
            self._conn.execute(
                "ALTER TABLE users ADD COLUMN"
                " subscription_status TEXT NOT NULL DEFAULT 'free'"
            )
        if "stripe_customer_id" not in user_cols2:
            self._conn.execute(
                "ALTER TABLE users ADD COLUMN"
                " stripe_customer_id TEXT NOT NULL DEFAULT ''"
            )
            self._conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS"
                " idx_users_stripe_customer_id"
                " ON users(stripe_customer_id)"
                " WHERE stripe_customer_id != ''"
            )
        if "subscription_id" not in user_cols2:
            self._conn.execute(
                "ALTER TABLE users ADD COLUMN"
                " subscription_id TEXT NOT NULL DEFAULT ''"
            )
        if "subscription_expires_at" not in user_cols2:
            self._conn.execute(
                "ALTER TABLE users ADD COLUMN"
                " subscription_expires_at TEXT NOT NULL DEFAULT ''"
            )
        if "analytics_consent" not in user_cols2:
            self._conn.execute(
                "ALTER TABLE users ADD COLUMN"
                " analytics_consent TEXT NOT NULL DEFAULT ''"
            )
        # webhook event idempotency + subscription audit trail
        self._conn.executescript("""\
            CREATE TABLE IF NOT EXISTS stripe_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id TEXT NOT NULL UNIQUE,
                event_type TEXT NOT NULL,
                payload TEXT NOT NULL,
                processed_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_stripe_events_type
                ON stripe_events(event_type);
            CREATE TABLE IF NOT EXISTS subscription_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                event_type TEXT NOT NULL,
                old_status TEXT NOT NULL DEFAULT '',
                new_status TEXT NOT NULL DEFAULT '',
                source TEXT NOT NULL DEFAULT 'webhook',
                occurred_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_subscription_events_user
                ON subscription_events(user_id, occurred_at DESC);
            CREATE TABLE IF NOT EXISTS planner_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                session_token TEXT NOT NULL DEFAULT '',
                started_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_planner_sessions_user
                ON planner_sessions(user_id, started_at DESC);
            CREATE INDEX IF NOT EXISTS idx_planner_sessions_session
                ON planner_sessions(session_token, started_at DESC);
            -- Supabase ids of deleted accounts, hashed. A sign-in token stays
            -- valid for up to an hour after the Supabase user is deleted, and
            -- without this the next request would re-provision the account.
            CREATE TABLE IF NOT EXISTS deleted_accounts (
                supabase_id_hash TEXT PRIMARY KEY,
                deleted_at TEXT NOT NULL
            );
        """)
        planner_cols = [
            r[1] for r in self._conn.execute("PRAGMA table_info(planner_sessions)")
        ]
        if "conversation_id" not in planner_cols:
            self._conn.execute(
                "ALTER TABLE planner_sessions ADD COLUMN"
                " conversation_id TEXT NOT NULL DEFAULT ''"
            )
        self._conn.commit()

    # -------------------------------------------------------------------
    # Availability cache
    # -------------------------------------------------------------------

    _CACHE_TTL_SECONDS = 600  # 10 minutes

    def get_cached_availability(
        self,
        campground_id: str,
        source: str = "recgov",
        *,
        range_start: date | str,
        range_end: date | str,
    ) -> str | None:
        """Return a fresh cached payload that *covers* the requested range.

        Coverage, not equality: a payload spanning Jun-Sep legitimately answers
        a request for Jun 10-12 (it is a superset), which is what lets
        poll_all's per-facility prefetch dedupe across watches. The reverse is
        not true — serving a narrow payload for a wide request returns
        incomplete availability, which for a cancellation-alert product means
        silently missing the sites the user is waiting for.

        Note the lookup deliberately ignores the `month` partition column that
        writes use. Keying reads on the requester's start month is what broke
        the prefetch: it stores one wide range under *its* start month, so a
        watch beginning in any later month looked in the wrong partition and
        re-hit the provider.

        Rows written before range tracking existed have no recorded extent, so
        they cannot be proven to cover anything and are treated as a miss. The
        next fetch rewrites them with a range.
        """
        want_start = _as_iso_date(range_start)
        want_end = _as_iso_date(range_end)

        rows = self._conn.execute(
            "SELECT payload, cached_at FROM availability_cache"
            " WHERE campground_id=? AND source=?"
            "   AND range_start IS NOT NULL AND range_end IS NOT NULL"
            "   AND range_start <= ? AND range_end >= ?"
            " ORDER BY cached_at DESC",
            (campground_id, source, want_start, want_end),
        ).fetchall()

        for row in rows:
            cached_at = datetime.fromisoformat(row["cached_at"])
            if (datetime.now() - cached_at).total_seconds() <= self._CACHE_TTL_SECONDS:
                return row["payload"]
        return None

    def set_cached_availability(
        self,
        campground_id: str,
        month: str,
        payload: str,
        source: str = "recgov",
        *,
        range_start: date | str | None = None,
        range_end: date | str | None = None,
    ) -> None:
        now = datetime.now().isoformat()
        self._conn.execute(
            "INSERT OR REPLACE INTO availability_cache"
            " (campground_id, month, source, payload, cached_at,"
            "  range_start, range_end)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                campground_id, month, source, payload, now,
                _as_iso_date(range_start), _as_iso_date(range_end),
            ),
        )
        self._conn.commit()

    def get_ra_windows(
        self,
        park_id: str,
        first_night: date,
        last_night: date,
        *,
        max_age_s: float,
        now: datetime | None = None,
    ) -> list[tuple[date, date, datetime, str]]:
        """Fresh windows of a park that hold any night in [first, last], as
        (arrival, departure, fetched_at, payload)."""
        cutoff = (now or datetime.now()) - timedelta(seconds=max_age_s)
        rows = self._conn.execute(
            "SELECT arrival, departure, fetched_at, payload FROM ra_window_cache"
            " WHERE park_id=? AND arrival <= ? AND departure >= ? AND fetched_at >= ?",
            (park_id, last_night.isoformat(), first_night.isoformat(), cutoff.isoformat()),
        ).fetchall()
        return [
            (
                date.fromisoformat(r["arrival"]), date.fromisoformat(r["departure"]),
                datetime.fromisoformat(r["fetched_at"]), r["payload"],
            )
            for r in rows
        ]

    def put_ra_window(
        self, park_id: str, arrival: date, departure: date, payload: str,
        fetched_at: datetime,
    ) -> None:
        self._conn.execute(
            "INSERT OR REPLACE INTO ra_window_cache"
            " (park_id, arrival, departure, payload, fetched_at) VALUES (?, ?, ?, ?, ?)",
            (park_id, arrival.isoformat(), departure.isoformat(), payload,
             fetched_at.isoformat()),
        )
        self._conn.commit()

    def prune_ra_windows(self, max_age_s: float, *, now: datetime | None = None) -> int:
        """Delete windows older than max_age_s. A Fort Stevens window is ~300 KB,
        so rows for past searches add up fast. Returns rows removed."""
        cutoff = (now or datetime.now()) - timedelta(seconds=max_age_s)
        cursor = self._conn.execute(
            "DELETE FROM ra_window_cache WHERE fetched_at < ?", (cutoff.isoformat(),),
        )
        self._conn.commit()
        return cursor.rowcount

    # -------------------------------------------------------------------
    # Availability history
    # -------------------------------------------------------------------

    def record_availability_history(
        self,
        campground_id: str,
        records: list[tuple[str, str, str]],
        source: str = "recgov",
    ) -> None:
        """Record availability, detecting per-site status transitions.

        `records` is a list of (site_id, date, status) tuples.

        The prior-status read is bounded to the date range being written: only
        those rows can produce a transition, and the unbounded version read the
        campground's entire accumulated partition on every call — 18,705 rows
        for one facility on the production DB versus the 4,350 a month's poll
        actually diffs — growing permanently with observation history, once per
        watch per poll cycle.
        """
        if not records:
            return

        now = datetime.now().isoformat()

        dates = [dt for _, dt, _ in records]
        min_date, max_date = min(dates), max(dates)

        existing: dict[tuple[str, str], str] = {}
        for row in self._conn.execute(
            "SELECT site_id, date, status FROM availability_daily"
            " WHERE campground_id=? AND date BETWEEN ? AND ?",
            (campground_id, min_date, max_date),
        ).fetchall():
            existing[(row[0], row[1])] = row[2]

        transitions = []
        for sid, dt, status in records:
            old = existing.get((sid, dt), "")
            if status != old:
                transitions.append(
                    (campground_id, sid, dt, old, status, source, now)
                )

        if transitions:
            self._conn.executemany(
                "INSERT INTO status_transitions"
                " (campground_id, site_id, date, old_status,"
                "  new_status, source, observed_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                transitions,
            )

        self._conn.executemany(
            "INSERT INTO availability_daily"
            " (campground_id, site_id, date, status, source,"
            "  first_seen, last_seen, observation_count)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, 1)"
            " ON CONFLICT(campground_id, site_id, date) DO UPDATE SET"
            " status=excluded.status, last_seen=excluded.last_seen,"
            " observation_count=observation_count+1",
            [
                (campground_id, sid, dt, st, source, now, now)
                for sid, dt, st in records
            ],
        )

        self._conn.commit()

    def prune_availability_history(self, before: date) -> int:
        """Delete history for nights before `before`. Returns rows removed.

        By night, not by observation time, so a night's history is kept or
        dropped whole.
        """
        cutoff = before.isoformat()
        removed = 0
        for table in ("status_transitions", "availability_daily"):
            removed += self._conn.execute(
                f"DELETE FROM {table} WHERE date < ?", (cutoff,),  # noqa: S608 — fixed names
            ).rowcount
        self._conn.commit()
        return removed

    # -------------------------------------------------------------------
    # Notification log
    # -------------------------------------------------------------------

    def log_notification(
        self, watch_id: int, channel: str,
        status: str, changes_count: int = 0,
    ) -> None:
        now = datetime.now().isoformat()
        self._conn.execute(
            "INSERT INTO notification_log"
            " (watch_id, channel, status, changes_count, sent_at)"
            " VALUES (?, ?, ?, ?, ?)",
            (watch_id, channel, status, changes_count, now),
        )
        self._conn.commit()

    def get_recent_notifications(
        self, limit: int = 10, user_id: int | None = None,
    ) -> list[dict]:
        if user_id is not None:
            rows = self._conn.execute(
                "SELECT n.*, w.name as watch_name"
                " FROM notification_log n"
                " LEFT JOIN watches w ON n.watch_id = w.id"
                " WHERE w.user_id = ?"
                " ORDER BY n.sent_at DESC LIMIT ?",
                (user_id, limit),
            ).fetchall()
        else:
            rows = self._conn.execute(
                "SELECT n.*, w.name as watch_name"
                " FROM notification_log n"
                " LEFT JOIN watches w ON n.watch_id = w.id"
                " ORDER BY n.sent_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    # -------------------------------------------------------------------
    # Push subscriptions
    # -------------------------------------------------------------------

    def save_push_subscription(
        self,
        user_id: int | None,
        session_token: str,
        endpoint: str,
        p256dh: str,
        auth: str,
    ) -> None:
        """Upsert a web push subscription."""
        now = datetime.now().isoformat()
        self._conn.execute(
            "INSERT OR REPLACE INTO push_subscriptions"
            " (user_id, session_token, endpoint, p256dh, auth, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (user_id, session_token, endpoint, p256dh, auth, now),
        )
        self._conn.commit()

    def get_push_subscriptions_for_user(self, user_id: int) -> list[dict]:
        """Return all active push subscriptions for a user."""
        rows = self._conn.execute(
            "SELECT endpoint, p256dh, auth FROM push_subscriptions"
            " WHERE user_id=?",
            (user_id,),
        ).fetchall()
        return [dict(r) for r in rows]

    def delete_push_subscription_scoped(
        self,
        endpoint: str,
        user_id: int | None = None,
        session_token: str = "",
    ) -> None:
        """Remove a push subscription only if owned by user/session."""
        if user_id:
            self._conn.execute(
                "DELETE FROM push_subscriptions"
                " WHERE endpoint=? AND user_id=?",
                (endpoint, user_id),
            )
        elif session_token:
            self._conn.execute(
                "DELETE FROM push_subscriptions"
                " WHERE endpoint=? AND session_token=?",
                (endpoint, session_token),
            )
        self._conn.commit()

    # -------------------------------------------------------------------
    # Native device tokens (APNs)
    # -------------------------------------------------------------------

    def save_device_token(
        self, user_id: int, token: str, platform: str = "ios",
    ) -> None:
        """Register a device token. A token already held by another account
        moves to this one: the phone now belongs to whoever signed in last."""
        now = datetime.now().isoformat()
        self._conn.execute(
            "INSERT INTO device_push_tokens"
            " (user_id, token, platform, created_at, last_seen_at)"
            " VALUES (?, ?, ?, ?, ?)"
            " ON CONFLICT(token) DO UPDATE SET"
            " user_id=excluded.user_id, platform=excluded.platform,"
            " last_seen_at=excluded.last_seen_at",
            (user_id, token, platform, now, now),
        )
        # Cap per user: each token costs an APNs call per alert, and phones
        # replace their tokens, so keep the most recently seen few.
        self._conn.execute(
            "DELETE FROM device_push_tokens WHERE user_id=? AND id NOT IN ("
            " SELECT id FROM device_push_tokens WHERE user_id=?"
            " ORDER BY last_seen_at DESC, id DESC LIMIT ?)",
            (user_id, user_id, MAX_DEVICE_TOKENS_PER_USER),
        )
        self._conn.commit()

    def get_device_tokens_for_user(self, user_id: int) -> list[str]:
        rows = self._conn.execute(
            "SELECT token FROM device_push_tokens WHERE user_id=? ORDER BY id",
            (user_id,),
        ).fetchall()
        return [r[0] for r in rows]

    def delete_device_token(self, token: str, user_id: int | None = None) -> None:
        """Remove a token: scoped to user_id when given (sign-out), unscoped
        when APNs reports the token dead."""
        if user_id is None:
            self._conn.execute(
                "DELETE FROM device_push_tokens WHERE token=?", (token,),
            )
        else:
            self._conn.execute(
                "DELETE FROM device_push_tokens WHERE token=? AND user_id=?",
                (token, user_id),
            )
        self._conn.commit()

    # -------------------------------------------------------------------
    # Users
    # -------------------------------------------------------------------

    def create_user(self, user: User) -> User:
        now = datetime.now().isoformat()
        self._conn.execute(
            """\
            INSERT INTO users
                (email, password_hash, display_name, home_base,
                 default_state, default_nights, default_from,
                 supabase_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user.email,
                user.password_hash,
                user.display_name,
                user.home_base,
                user.default_state,
                user.default_nights,
                user.default_from,
                user.supabase_id,
                now,
            ),
        )
        self._conn.commit()
        user.id = self._conn.execute("SELECT last_insert_rowid()").fetchone()[0]
        user.created_at = now
        return user

    def get_user_by_supabase_id(self, supabase_id: str) -> User | None:
        row = self._conn.execute(
            "SELECT * FROM users WHERE supabase_id=?", (supabase_id,)
        ).fetchone()
        return self._row_to_user(row) if row else None

    def get_user_by_stripe_customer_id(self, customer_id: str) -> User | None:
        if not customer_id:
            return None
        row = self._conn.execute(
            "SELECT * FROM users WHERE stripe_customer_id=?", (customer_id,)
        ).fetchone()
        return self._row_to_user(row) if row else None

    def get_user_by_id(self, user_id: int) -> User | None:
        row = self._conn.execute(
            "SELECT * FROM users WHERE id=?", (user_id,)
        ).fetchone()
        return self._row_to_user(row) if row else None

    def is_analytics_denied(self, user_id: int) -> bool:
        row = self._conn.execute(
            "SELECT analytics_consent FROM users WHERE id=?", (user_id,)
        ).fetchone()
        # "pending": the app asked and hasn't had an answer yet. Nothing is
        # sent before a yes (item 53).
        return row is not None and row[0] in ("denied", "pending")

    def update_user(self, user_id: int, **fields: object) -> User | None:
        allowed = {
            "display_name", "home_base", "default_state",
            "default_nights", "default_from", "last_login_at",
            "recommendations_enabled", "preferred_tags",
            "onboarding_complete", "analytics_consent",
            "subscription_status", "stripe_customer_id",
            "subscription_id", "subscription_expires_at",
        }
        updates = {k: v for k, v in fields.items() if k in allowed}
        if not updates:
            return self.get_user_by_id(user_id)
        # Serialize list fields to JSON
        if "preferred_tags" in updates and isinstance(updates["preferred_tags"], list):
            updates["preferred_tags"] = json.dumps(updates["preferred_tags"])
        set_clause = ", ".join(f"{k}=?" for k in updates)
        self._conn.execute(
            f"UPDATE users SET {set_clause} WHERE id=?",
            (*updates.values(), user_id),
        )
        self._conn.commit()
        return self.get_user_by_id(user_id)

    @staticmethod
    def _supabase_id_hash(supabase_id: str) -> str:
        return hashlib.sha256(supabase_id.encode()).hexdigest()

    def is_deleted_supabase_id(self, supabase_id: str) -> bool:
        row = self._conn.execute(
            "SELECT 1 FROM deleted_accounts WHERE supabase_id_hash=?",
            (self._supabase_id_hash(supabase_id),),
        ).fetchone()
        return row is not None

    def delete_user(self, user_id: int) -> bool:
        user = self.get_user_by_id(user_id)
        if user and user.supabase_id:
            self._conn.execute(
                "INSERT OR IGNORE INTO deleted_accounts (supabase_id_hash, deleted_at)"
                " VALUES (?, ?)",
                (self._supabase_id_hash(user.supabase_id), datetime.now(UTC).isoformat()),
            )
        # Delete watches and search history (cascade), then user
        self._conn.execute("DELETE FROM watches WHERE user_id=?", (user_id,))
        self._conn.execute("DELETE FROM search_history WHERE user_id=?", (user_id,))
        cursor = self._conn.execute("DELETE FROM users WHERE id=?", (user_id,))
        self._conn.commit()
        return cursor.rowcount > 0

    def _row_to_user(self, row: sqlite3.Row) -> User:
        d = dict(row)
        d["recommendations_enabled"] = bool(d.get("recommendations_enabled", 0))
        d["onboarding_complete"] = bool(d.get("onboarding_complete", 0))
        tags_raw = d.pop("preferred_tags", "[]") or "[]"
        d["preferred_tags"] = json.loads(tags_raw) if isinstance(tags_raw, str) else tags_raw
        return User(**{k: v for k, v in d.items() if k in _USER_FIELDS})

    # -------------------------------------------------------------------
    # Billing
    # -------------------------------------------------------------------

    def has_stripe_event(self, event_id: str) -> bool:
        """Return True if a Stripe webhook event ID has already been processed."""
        if not event_id:
            return False
        row = self._conn.execute(
            "SELECT 1 FROM stripe_events WHERE event_id=?", (event_id,)
        ).fetchone()
        return row is not None

    def save_stripe_event(
        self, event_id: str, event_type: str, payload: str,
    ) -> bool:
        """Atomically claim a Stripe webhook event id for processing.

        Returns True if this call inserted the event row (caller should
        dispatch the handler), False if the event_id was already present
        (caller should skip — already processed).

        This is the atomic primitive that prevents duplicate dispatch under
        concurrent webhook deliveries: the DB-level UNIQUE constraint on
        event_id + cursor.rowcount check happen as a single statement, so
        only one caller ever sees rowcount=1 for a given event_id.
        """
        cursor = self._conn.execute(
            "INSERT OR IGNORE INTO stripe_events"
            " (event_id, event_type, payload, processed_at)"
            " VALUES (?, ?, ?, ?)",
            (event_id, event_type, payload, datetime.now().isoformat()),
        )
        self._conn.commit()
        return cursor.rowcount > 0

    def log_subscription_event(
        self,
        user_id: int,
        event_type: str,
        old_status: str = "",
        new_status: str = "",
        source: str = "webhook",
    ) -> None:
        """Append an audit-trail entry for a subscription state change."""
        self._conn.execute(
            "INSERT INTO subscription_events"
            " (user_id, event_type, old_status, new_status, source, occurred_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (
                user_id, event_type, old_status, new_status, source,
                datetime.now().isoformat(),
            ),
        )
        self._conn.commit()

    def list_subscription_events(
        self, user_id: int, limit: int = 50,
    ) -> list[dict]:
        """Return recent subscription events for a user (newest first)."""
        rows = self._conn.execute(
            "SELECT event_type, old_status, new_status, source, occurred_at"
            " FROM subscription_events WHERE user_id=?"
            " ORDER BY occurred_at DESC LIMIT ?",
            (user_id, limit),
        ).fetchall()
        return [dict(r) for r in rows]

    # --- Planner session tracking (trip-planner gating) ----------------

    def log_planner_session(
        self,
        user_id: int | None = None,
        session_token: str = "",
    ) -> str:
        """Record a new trip-planner conversation start; return its id.

        Exactly one of user_id / session_token should be populated. Anonymous
        sessions are tracked by session_token so the per-month cap can't be
        bypassed by signing out. Later turns present the id to show they
        continue this conversation rather than start a new one.
        """
        import uuid as _uuid

        conversation_id = _uuid.uuid4().hex
        self._conn.execute(
            "INSERT INTO planner_sessions"
            " (user_id, session_token, started_at, conversation_id)"
            " VALUES (?, ?, ?, ?)",
            (user_id, session_token, datetime.now().isoformat(), conversation_id),
        )
        self._conn.commit()
        return conversation_id

    def planner_conversation_exists(
        self,
        conversation_id: str,
        user_id: int | None = None,
        session_token: str = "",
    ) -> bool:
        """Whether this user (or anonymous session) started that conversation
        this month. A conversation from an earlier month counts as new."""
        if not conversation_id:
            return False
        month_prefix = datetime.now().strftime("%Y-%m")
        if user_id is not None:
            owner_sql, owner = "user_id=?", user_id
        elif session_token:
            owner_sql, owner = "user_id IS NULL AND session_token=?", session_token
        else:
            return False
        row = self._conn.execute(
            "SELECT 1 FROM planner_sessions WHERE conversation_id=?"
            f" AND {owner_sql} AND started_at LIKE ?",
            (conversation_id, owner, f"{month_prefix}-%"),
        ).fetchone()
        return row is not None

    def count_planner_sessions_this_month(
        self,
        user_id: int | None = None,
        session_token: str = "",
    ) -> int:
        """Count this user's (or session's) planner sessions so far this month.

        Used by the free-tier cap (3/mo) vs Pro (20/mo). "This month"
        is calendar-month UTC — the simplest definition that doesn't require
        tracking subscription anniversaries.
        """
        month_prefix = datetime.now().strftime("%Y-%m")
        if user_id is not None:
            row = self._conn.execute(
                "SELECT COUNT(*) FROM planner_sessions"
                " WHERE user_id=? AND started_at LIKE ?",
                (user_id, f"{month_prefix}-%"),
            ).fetchone()
        else:
            if not session_token:
                return 0
            row = self._conn.execute(
                "SELECT COUNT(*) FROM planner_sessions"
                " WHERE user_id IS NULL AND session_token=?"
                " AND started_at LIKE ?",
                (session_token, f"{month_prefix}-%"),
            ).fetchone()
        return int(row[0]) if row else 0

    # --- Tier-filtered watch listing (5-min Pro polling) --------------

    def list_watches_for_polling(self, tier: str = "all") -> list[Watch]:
        """Return enabled watches filtered by owner subscription tier.

        - tier="all": every enabled watch (legacy poll_all behaviour)
        - tier="pro": only watches whose user has subscription_status="pro"
        - tier="free": anonymous (user_id IS NULL) or non-Pro users

        Pro watches NEVER appear in the "free" set so we don't double-poll
        them once we have separate APScheduler jobs per tier.
        """
        if tier == "all":
            return self.list_watches(enabled_only=True)
        if tier == "pro":
            rows = self._conn.execute(
                "SELECT w.* FROM watches w"
                " INNER JOIN users u ON u.id = w.user_id"
                " WHERE w.enabled = 1 AND u.subscription_status = 'pro'"
            ).fetchall()
        elif tier == "free":
            rows = self._conn.execute(
                "SELECT w.* FROM watches w"
                " LEFT JOIN users u ON u.id = w.user_id"
                " WHERE w.enabled = 1"
                " AND (u.id IS NULL OR u.subscription_status != 'pro')"
            ).fetchall()
        else:
            raise ValueError(f"Unknown tier: {tier!r}")
        return [self._row_to_watch(r) for r in rows]

    # -------------------------------------------------------------------
    # Search history
    # -------------------------------------------------------------------

    def save_search(self, user_id: int, params: str, result_count: int = 0) -> None:
        now = datetime.now().isoformat()
        self._conn.execute(
            "INSERT INTO search_history (user_id, params, result_count, searched_at)"
            " VALUES (?, ?, ?, ?)",
            (user_id, params, result_count, now),
        )
        self._conn.commit()

    def get_search_history(self, user_id: int, limit: int = 10) -> list[dict]:
        rows = self._conn.execute(
            "SELECT params, result_count, searched_at"
            " FROM search_history WHERE user_id=?"
            " ORDER BY searched_at DESC LIMIT ?",
            (user_id, limit),
        ).fetchall()
        return [
            {
                "params": json.loads(r["params"]),
                "result_count": r["result_count"],
                "searched_at": r["searched_at"],
            }
            for r in rows
        ]

    def get_recommendation_affinities(
        self, user_id: int, history_limit: int = 20,
    ) -> dict:
        """Extract tag/state affinity from recent search history.

        Returns {"tags": {"lakeside": 3.2, ...}, "states": {"WA": 5.0, ...},
                 "watched_facility_ids": set[str]}.
        """
        import math

        history = self.get_search_history(user_id, limit=history_limit)
        tag_scores: dict[str, float] = {}
        state_scores: dict[str, float] = {}

        for i, entry in enumerate(history):
            # Exponential decay: most recent = 1.0, oldest ≈ 0.37
            weight = math.exp(-i * 0.05)
            params = entry["params"]

            # Tags
            if params.get("tags"):
                for tag in str(params["tags"]).split(","):
                    tag = tag.strip()
                    if tag:
                        tag_scores[tag] = tag_scores.get(tag, 0) + weight

            # State
            if params.get("state"):
                st = params["state"]
                state_scores[st] = state_scores.get(st, 0) + weight

        # Watched facility IDs — exclude from recommendations
        watched_rows = self._conn.execute(
            "SELECT DISTINCT facility_id FROM watches WHERE user_id=?",
            (user_id,),
        ).fetchall()
        watched = {r["facility_id"] for r in watched_rows}

        return {
            "tags": tag_scores,
            "states": state_scores,
            "watched_facility_ids": watched,
        }

    # Every users column is one or the other (tests/test_user_export_complete
    # .py): credentials and internal ids stay out, since they are ours, not
    # the person's data, and a leaked export must not grant access.
    _EXPORT_USER_FIELDS = frozenset({
        "email", "display_name", "home_base", "default_state", "default_nights",
        "default_from", "created_at", "last_login_at", "recommendations_enabled",
        "preferred_tags", "onboarding_complete", "subscription_status",
        "subscription_expires_at", "analytics_consent",
    })
    _EXPORT_SKIP_USER = frozenset({
        "id", "password_hash", "supabase_id", "stripe_customer_id", "subscription_id",
    })
    # An ntfy topic or Pushover key delivers alerts to whoever holds it.
    _EXPORT_SKIP_WATCH = frozenset({"user_id", "session_token", "notify_topic"})

    def _export_rows(
        self, sql: str, params: tuple, skip: frozenset[str] = frozenset(),
    ) -> list[dict]:
        return [
            {k: v for k, v in dict(r).items() if k not in skip}
            for r in self._conn.execute(sql, params).fetchall()
        ]

    def get_user_export(self, user_id: int) -> dict:
        """Everything stored about a user, one key per table that holds their
        rows (tests/test_user_export_complete.py keeps this complete)."""
        row = self._conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if not row:
            return {}
        profile = {k: v for k, v in dict(row).items() if k in self._EXPORT_USER_FIELDS}
        user = self._row_to_user(row)
        profile["recommendations_enabled"] = user.recommendations_enabled
        profile["onboarding_complete"] = user.onboarding_complete
        profile["preferred_tags"] = user.preferred_tags or []

        watches = self._export_rows(
            "SELECT * FROM watches WHERE user_id=? ORDER BY created_at",
            (user_id,), self._EXPORT_SKIP_WATCH,
        )
        for watch in watches:
            watch["enabled"] = bool(watch.get("enabled"))
        trips = self._export_rows(
            "SELECT * FROM trips WHERE user_id=? ORDER BY created_at", (user_id,),
            frozenset({"user_id"}),
        )
        for trip in trips:
            trip["campgrounds"] = self._export_rows(
                "SELECT * FROM trip_campgrounds WHERE trip_id=? ORDER BY sort_order",
                (trip["id"],), frozenset({"trip_id"}),
            )
        return {
            "user": profile,
            "watches": watches,
            "notification_log": self._export_rows(
                "SELECT n.* FROM notification_log n JOIN watches w ON w.id = n.watch_id"
                " WHERE w.user_id=? ORDER BY n.sent_at",
                (user_id,),
            ),
            # All of it (LIMIT -1 is no limit in SQLite).
            "search_history": self.get_search_history(user_id, limit=-1),
            "trips": trips,
            # Without the uuid: it opens the shared page.
            "shared_links": self._export_rows(
                "SELECT * FROM shared_links WHERE created_by=? ORDER BY created_at",
                (user_id,), frozenset({"created_by", "uuid"}),
            ),
            # Where alerts go, without the keys and tokens that deliver them.
            "push_subscriptions": self._export_rows(
                "SELECT id, created_at FROM push_subscriptions WHERE user_id=?", (user_id,),
            ),
            "device_push_tokens": self._export_rows(
                "SELECT id, platform, created_at, last_seen_at FROM device_push_tokens"
                " WHERE user_id=?",
                (user_id,),
            ),
            "subscription_events": self._export_rows(
                "SELECT * FROM subscription_events WHERE user_id=? ORDER BY occurred_at",
                (user_id,), frozenset({"user_id"}),
            ),
            "planner_sessions": self._export_rows(
                "SELECT id, started_at FROM planner_sessions WHERE user_id=?"
                " ORDER BY started_at",
                (user_id,),
            ),
        }

    # -------------------------------------------------------------------
    # Watch migration helpers
    # -------------------------------------------------------------------

    def migrate_watches_to_user(self, session_token: str, user_id: int) -> int:
        """Migrate anonymous watches to a user account. Returns count migrated."""
        cursor = self._conn.execute(
            "UPDATE watches SET user_id=?, session_token='' WHERE session_token=?",
            (user_id, session_token),
        )
        self._conn.commit()
        return cursor.rowcount

    def list_watches_by_user(self, user_id: int) -> list[Watch]:
        rows = self._conn.execute(
            "SELECT * FROM watches WHERE user_id=? ORDER BY created_at DESC",
            (user_id,),
        ).fetchall()
        return [self._row_to_watch(r) for r in rows]

    # -------------------------------------------------------------------
    # Watches
    # -------------------------------------------------------------------

    def has_duplicate_watch(self, watch: Watch) -> bool:
        """Check if an equivalent watch already exists for this owner."""
        if watch.user_id:
            row = self._conn.execute(
                "SELECT 1 FROM watches WHERE facility_id=?"
                " AND start_date=? AND end_date=? AND user_id=?",
                (watch.facility_id, watch.start_date,
                 watch.end_date, watch.user_id),
            ).fetchone()
        elif watch.session_token:
            row = self._conn.execute(
                "SELECT 1 FROM watches WHERE facility_id=?"
                " AND start_date=? AND end_date=?"
                " AND session_token=?",
                (watch.facility_id, watch.start_date,
                 watch.end_date, watch.session_token),
            ).fetchone()
        else:
            return False
        return row is not None

    def add_watch(self, watch: Watch) -> Watch:
        """Add a new watch. Returns it with its id."""
        now = datetime.now().isoformat()
        self._conn.execute(
            """\
            INSERT INTO watches
                (facility_id, name, start_date, end_date, min_nights,
                 days_of_week, notify_topic, notification_channel,
                 session_token, user_id, enabled, created_at,
                 booking_system, watch_type, search_params,
                 min_people, equipment, rig_length, site_types,
                 releases_on)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                watch.facility_id,
                watch.name,
                watch.start_date,
                watch.end_date,
                watch.min_nights,
                json.dumps(watch.days_of_week) if watch.days_of_week else None,
                watch.notify_topic,
                watch.notification_channel,
                watch.session_token,
                watch.user_id,
                int(watch.enabled),
                now,
                watch.booking_system,
                watch.watch_type,
                watch.search_params,
                watch.min_people,
                watch.equipment,
                watch.rig_length,
                json.dumps(watch.site_types) if watch.site_types else None,
                watch.releases_on,
            ),
        )
        self._conn.commit()
        watch.id = self._conn.execute(
            "SELECT last_insert_rowid()"
        ).fetchone()[0]
        watch.created_at = now
        return watch

    def remove_watch(self, watch_id: int) -> bool:
        """Remove a watch and its snapshots. Returns True if it existed."""
        cursor = self._conn.execute(
            "DELETE FROM watches WHERE id=?", (watch_id,)
        )
        self._conn.commit()
        return cursor.rowcount > 0

    def list_watches(self, *, enabled_only: bool = True) -> list[Watch]:
        where = "enabled = 1" if enabled_only else "1=1"
        rows = self._conn.execute(
            f"SELECT * FROM watches WHERE {where} ORDER BY created_at"
        ).fetchall()
        return [self._row_to_watch(r) for r in rows]

    def get_watch(self, watch_id: int) -> Watch | None:
        row = self._conn.execute(
            "SELECT * FROM watches WHERE id=?", (watch_id,)
        ).fetchone()
        return self._row_to_watch(row) if row else None

    def _row_to_watch(self, row: sqlite3.Row) -> Watch:
        d = dict(row)
        d["enabled"] = bool(d["enabled"])
        d["days_of_week"] = (
            json.loads(d["days_of_week"]) if d["days_of_week"] else None
        )
        d["site_types"] = json.loads(d["site_types"]) if d.get("site_types") else None
        # Ignore columns this code doesn't know: a newer release (rolled back,
        # or sharing the staging DB) may have added them.
        return Watch(**{k: v for k, v in d.items() if k in _WATCH_FIELDS})

    def list_watches_by_session(self, session_token: str) -> list[Watch]:
        """List watches owned by a session token."""
        rows = self._conn.execute(
            "SELECT * FROM watches WHERE session_token=? ORDER BY created_at DESC",
            (session_token,),
        ).fetchall()
        return [self._row_to_watch(r) for r in rows]

    def list_release_watches(self) -> list[Watch]:
        """Enabled release reminders still waiting for their release day."""
        rows = self._conn.execute(
            "SELECT * FROM watches WHERE enabled = 1 AND watch_type = 'release'"
        ).fetchall()
        return [self._row_to_watch(r) for r in rows]

    def convert_release_watch(self, watch_id: int) -> bool:
        """Turn a release reminder into a cancellation watch for the same stay.

        Returns False if it was already converted, so a caller that converts
        before pushing pushes at most once.
        """
        cursor = self._conn.execute(
            "UPDATE watches SET watch_type = 'single'"
            " WHERE id = ? AND watch_type = 'release'",
            (watch_id,),
        )
        self._conn.commit()
        return cursor.rowcount == 1

    def update_watch_booking_system(
        self, watch_id: int, booking_system: str,
    ) -> None:
        """Update the booking_system for a watch (self-heal migration)."""
        self._conn.execute(
            "UPDATE watches SET booking_system=? WHERE id=?",
            (booking_system, watch_id),
        )
        self._conn.commit()

    def toggle_enabled(self, watch_id: int) -> bool:
        """Toggle a watch's enabled state. Returns new state."""
        row = self._conn.execute(
            "SELECT enabled FROM watches WHERE id=?",
            (watch_id,),
        ).fetchone()
        if not row:
            return False
        new_state = not bool(row[0])
        self._conn.execute(
            "UPDATE watches SET enabled=? WHERE id=?",
            (int(new_state), watch_id),
        )
        self._conn.commit()
        return new_state

    # -------------------------------------------------------------------
    # Snapshots
    # -------------------------------------------------------------------

    def save_snapshot(self, snapshot: Snapshot) -> None:
        """Save an availability snapshot for a watch."""
        self._conn.execute(
            """\
            INSERT OR REPLACE INTO snapshots (watch_id, polled_at, available_sites)
            VALUES (?, ?, ?)
            """,
            (
                snapshot.watch_id,
                snapshot.polled_at,
                json.dumps(snapshot.available_sites),
            ),
        )
        self._conn.commit()

    def get_latest_snapshot(self, watch_id: int) -> Snapshot | None:
        """Get the most recent snapshot for a watch."""
        row = self._conn.execute(
            """\
            SELECT * FROM snapshots
            WHERE watch_id=?
            ORDER BY polled_at DESC LIMIT 1
            """,
            (watch_id,),
        ).fetchone()
        if not row:
            return None
        return Snapshot(
            watch_id=row["watch_id"],
            polled_at=row["polled_at"],
            available_sites=json.loads(row["available_sites"]),
        )

    # -------------------------------------------------------------------
    # Trips
    # -------------------------------------------------------------------

    MAX_TRIPS_PER_USER = 10

    def create_trip(self, user_id: int, name: str, **fields: object) -> Trip:
        """Create a new trip. Raises ValueError if user has too many trips."""
        count = self._conn.execute(
            "SELECT COUNT(*) FROM trips WHERE user_id=?", (user_id,),
        ).fetchone()[0]
        if count >= self.MAX_TRIPS_PER_USER:
            raise ValueError(
                f"Maximum {self.MAX_TRIPS_PER_USER} trips per user"
            )
        now = datetime.now().isoformat()
        row = self._conn.execute(
            "INSERT INTO trips (user_id, name, start_date, end_date, notes,"
            " created_at, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                user_id,
                name,
                fields.get("start_date", ""),
                fields.get("end_date", ""),
                fields.get("notes", ""),
                now,
                now,
            ),
        )
        self._conn.commit()
        return Trip(
            id=row.lastrowid,
            user_id=user_id,
            name=name,
            start_date=str(fields.get("start_date", "")),
            end_date=str(fields.get("end_date", "")),
            notes=str(fields.get("notes", "")),
            created_at=now,
            updated_at=now,
        )

    def get_trip(self, trip_id: int) -> Trip | None:
        row = self._conn.execute(
            "SELECT * FROM trips WHERE id=?", (trip_id,),
        ).fetchone()
        if not row:
            return None
        return self._row_to_trip(row)

    def list_trips_by_user(self, user_id: int) -> list[Trip]:
        rows = self._conn.execute(
            "SELECT * FROM trips WHERE user_id=? ORDER BY updated_at DESC",
            (user_id,),
        ).fetchall()
        return [self._row_to_trip(r) for r in rows]

    def update_trip(self, trip_id: int, **fields: object) -> Trip | None:
        allowed = {"name", "start_date", "end_date", "notes"}
        updates = {k: v for k, v in fields.items() if k in allowed}
        if not updates:
            return self.get_trip(trip_id)
        updates["updated_at"] = datetime.now().isoformat()
        set_clause = ", ".join(f"{k}=?" for k in updates)
        self._conn.execute(
            f"UPDATE trips SET {set_clause} WHERE id=?",
            (*updates.values(), trip_id),
        )
        self._conn.commit()
        return self.get_trip(trip_id)

    def delete_trip(self, trip_id: int) -> bool:
        cursor = self._conn.execute(
            "DELETE FROM trips WHERE id=?", (trip_id,),
        )
        self._conn.commit()
        return cursor.rowcount > 0

    def _row_to_trip(self, row: sqlite3.Row) -> Trip:
        return Trip(
            id=row["id"],
            user_id=row["user_id"],
            name=row["name"],
            start_date=row["start_date"],
            end_date=row["end_date"],
            notes=row["notes"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    # -------------------------------------------------------------------
    # Trip campgrounds
    # -------------------------------------------------------------------

    def add_campground_to_trip(
        self, trip_id: int, facility_id: str, source: str = "recgov",
        name: str = "", notes: str = "",
    ) -> TripCampground:
        """Add a campground to a trip. Raises IntegrityError if duplicate."""
        now = datetime.now().isoformat()
        # Get next sort_order
        max_order = self._conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) FROM trip_campgrounds"
            " WHERE trip_id=?",
            (trip_id,),
        ).fetchone()[0]
        row = self._conn.execute(
            "INSERT INTO trip_campgrounds"
            " (trip_id, facility_id, source, name, sort_order, notes, added_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            (trip_id, facility_id, source, name, max_order + 1, notes, now),
        )
        self._conn.commit()
        # Touch trip updated_at
        self._conn.execute(
            "UPDATE trips SET updated_at=? WHERE id=?",
            (now, trip_id),
        )
        self._conn.commit()
        return TripCampground(
            id=row.lastrowid,
            trip_id=trip_id,
            facility_id=facility_id,
            source=source,
            name=name,
            sort_order=max_order + 1,
            notes=notes,
            added_at=now,
        )

    def remove_campground_from_trip(
        self, trip_id: int, facility_id: str, source: str = "recgov",
    ) -> bool:
        cursor = self._conn.execute(
            "DELETE FROM trip_campgrounds"
            " WHERE trip_id=? AND facility_id=? AND source=?",
            (trip_id, facility_id, source),
        )
        self._conn.commit()
        if cursor.rowcount > 0:
            now = datetime.now().isoformat()
            self._conn.execute(
                "UPDATE trips SET updated_at=? WHERE id=?", (now, trip_id),
            )
            self._conn.commit()
        return cursor.rowcount > 0

    def get_trip_campgrounds(self, trip_id: int) -> list[TripCampground]:
        rows = self._conn.execute(
            "SELECT * FROM trip_campgrounds WHERE trip_id=?"
            " ORDER BY sort_order",
            (trip_id,),
        ).fetchall()
        return [
            TripCampground(
                id=r["id"],
                trip_id=r["trip_id"],
                facility_id=r["facility_id"],
                source=r["source"],
                name=r["name"],
                sort_order=r["sort_order"],
                notes=r["notes"],
                added_at=r["added_at"],
            )
            for r in rows
        ]

    # -------------------------------------------------------------------
    # Shared links
    # -------------------------------------------------------------------

    def create_shared_link(
        self, user_id: int,
        watch_id: int | None = None,
        trip_id: int | None = None,
        expires_days: int = 30,
    ) -> SharedLink:
        """Create a shareable link for a watch or trip."""
        import uuid as _uuid

        if not watch_id and not trip_id:
            raise ValueError("Must specify watch_id or trip_id")

        link_uuid = _uuid.uuid4().hex
        now = datetime.now()
        expires_at = (now + timedelta(days=expires_days)).isoformat()

        self._conn.execute(
            "INSERT INTO shared_links"
            " (uuid, watch_id, trip_id, created_by, expires_at, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (link_uuid, watch_id, trip_id, user_id, expires_at, now.isoformat()),
        )
        self._conn.commit()
        return SharedLink(
            uuid=link_uuid,
            watch_id=watch_id,
            trip_id=trip_id,
            created_by=user_id,
            expires_at=expires_at,
            created_at=now.isoformat(),
        )

    def get_shared_link(self, uuid: str) -> SharedLink | None:
        row = self._conn.execute(
            "SELECT * FROM shared_links WHERE uuid=?", (uuid,),
        ).fetchone()
        if not row:
            return None
        return SharedLink(
            id=row["id"],
            uuid=row["uuid"],
            watch_id=row["watch_id"],
            trip_id=row["trip_id"],
            created_by=row["created_by"],
            expires_at=row["expires_at"],
            revoked=bool(row["revoked"]),
            created_at=row["created_at"],
        )

    def revoke_shared_link(self, uuid: str, user_id: int) -> bool:
        cursor = self._conn.execute(
            "UPDATE shared_links SET revoked=1"
            " WHERE uuid=? AND created_by=?",
            (uuid, user_id),
        )
        self._conn.commit()
        return cursor.rowcount > 0

    def cleanup_expired_links(self) -> int:
        now = datetime.now().isoformat()
        cursor = self._conn.execute(
            "DELETE FROM shared_links WHERE expires_at < ?", (now,),
        )
        self._conn.commit()
        return cursor.rowcount
