"""FastAPI backend exposing the campsite search library as a REST API."""

from __future__ import annotations

import asyncio
import logging
import os
import sqlite3
import time
from collections import deque
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from functools import partial
from itertools import groupby
from pathlib import Path

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from pnw_campsites.auth import warm_jwks_client
from pnw_campsites.monitor.db import DEFAULT_DB_PATH, WatchDB
from pnw_campsites.monitor.pacific import pacific_today
from pnw_campsites.posthog_client import capture_event, get_posthog_client
from pnw_campsites.providers.goingtocamp import GoingToCampClient
from pnw_campsites.providers.recgov import RecGovClient
from pnw_campsites.providers.reserveamerica import ReserveAmericaClient
from pnw_campsites.registry.db import CampgroundRegistry
from pnw_campsites.search.engine import SearchEngine, SearchQuery

# Surfaced by /healthz so monitors can confirm what's deployed.
APP_VERSION = "1.52.0"

# ---------------------------------------------------------------------------
# App state — initialized in lifespan
# ---------------------------------------------------------------------------

_registry: CampgroundRegistry | None = None
_recgov: RecGovClient | None = None
_goingtocamp: GoingToCampClient | None = None
_reserveamerica: ReserveAmericaClient | None = None
_engine: SearchEngine | None = None
_watch_db: WatchDB | None = None
_posthog_client: httpx.AsyncClient | None = None
_poll_state: dict = {
    "last_poll": None,
    "next_poll": None,
    "active_watches": 0,
    "last_changes": 0,
    "last_errors": 0,
}

# Search timing
_search_timings: deque[float] = deque(maxlen=200)

_poll_logger = logging.getLogger("pnw_campsites.poller")


def _capture_notification(result, channel: str, status: str) -> None:
    """Mirror a notification dispatch into PostHog."""
    watch = result.watch
    capture_event(
        distinct_id=str(watch.user_id) if watch.user_id else f"watch:{watch.id}",
        event="notification_sent" if status == "sent" else "notification_failed",
        properties={
            "watch_id": watch.id,
            "facility_id": watch.facility_id,
            "channel": channel,
            "source": watch.booking_system,
            "sites_in_message": len(result.changes),
        },
    )


async def _cleanup_expired_links() -> None:
    """Background job: purge expired share links.

    Runs on the event loop, not an executor thread: the WatchDB sqlite
    connection is bound to the thread that opened it.
    """
    if not _watch_db:
        return
    removed = _watch_db.cleanup_expired_links()
    if removed:
        _poll_logger.info("Purged %d expired share link(s)", removed)


async def _refresh_booking_tips() -> None:
    """Background job: rewrite the booking tips on campground profile pages.

    Runs on the event loop for the same reason as _cleanup_expired_links.
    """
    if not _watch_db or not _registry:
        return
    from pnw_campsites.analytics.patterns import refresh_all_tips

    await refresh_all_tips(_watch_db, _registry)


async def _record_history() -> None:
    """Background job: record availability history for HISTORY_FACILITIES.

    Runs on the event loop for the same reason as _cleanup_expired_links.
    """
    if not _watch_db or not _recgov:
        return
    from pnw_campsites.monitor.history import record_history

    await record_history(_recgov, _watch_db)


# Thirteen months, so a campground's tips can compare a month with the same
# month a year earlier.
HISTORY_RETENTION = timedelta(days=400)


async def _prune_history() -> None:
    """Background job: drop availability history older than HISTORY_RETENTION."""
    if not _watch_db:
        return
    removed = _watch_db.prune_availability_history(
        before=pacific_today() - HISTORY_RETENTION,
    )
    if removed:
        _poll_logger.info("Pruned %d availability history row(s)", removed)


async def _enrich_poll_results(results) -> None:
    """Add LLM context to each alert (3s timeout, plain fallback). A watch
    owner who declined analytics gets no PostHog trace (item 53)."""
    from pnw_campsites.enrichment import notifications
    from pnw_campsites.posthog_client import llm_tracking_allowed

    for result in results:
        if result.has_changes and (
            result.watch.notification_channel or result.watch.notify_topic
        ):
            all_dates: list[str] = []
            for change in result.changes:
                all_dates.extend(change.new_dates)
            try:
                msg = await asyncio.wait_for(
                    notifications.enrich_notification(
                        result.watch.name,
                        len(result.changes),
                        sorted(set(all_dates)),
                        track=llm_tracking_allowed(result.watch.user_id),
                    ),
                    timeout=3.0,
                )
            except Exception:
                msg = (
                    f"{result.watch.name}: "
                    f"{len(result.changes)} site(s) available"
                )
            for change in result.changes:
                change.context_message = msg


async def _poll_tranche(
    tranche: int | None = None,
    tier_filter: str = "all",
) -> None:
    """Background job: poll a tranche of watches and dispatch notifications.

    When tranche is 0 or 1, only polls watches where id % 2 == tranche.
    This splits the API load into two cycles offset by ~7.5 minutes.
    tier_filter restricts to "pro" or "free" watches so the 5-min Pro job and
    the 15-min free job don't double-poll Pro watches.
    """
    from pnw_campsites.monitor.notify import notify_ntfy
    from pnw_campsites.monitor.watcher import poll_all

    if not _watch_db:
        return

    label = f"tranche {tranche} tier={tier_filter}"
    _poll_logger.info("Starting watch poll cycle (%s)", label)
    results = await poll_all(
        _recgov, _goingtocamp, _watch_db, _registry, tranche=tranche,
        reserveamerica=_reserveamerica, tier_filter=tier_filter,
        oregon=_engine.oregon if _engine else None,
    )

    await _enrich_poll_results(results)

    from pnw_campsites.monitor import notify as notify_mod

    async with notify_mod.open_apns_sender() as apns_sender:
        total_changes = 0
        total_errors = 0
        for result in results:
            if result.error:
                total_errors += 1
                continue
            if not result.has_changes:
                continue
            total_changes += len(result.changes)
            capture_event(
                distinct_id=(
                    str(result.watch.user_id) if result.watch.user_id
                    else f"watch:{result.watch.id}"
                ),
                event="watch_triggered",
                properties={
                    "watch_id": result.watch.id,
                    "facility_id": result.watch.facility_id,
                    "source": result.watch.booking_system,
                    "sites_freed": len(result.changes),
                    "current_available": result.current_available,
                },
            )
            channel = result.watch.notification_channel or ""
            topic = result.watch.notify_topic
            # Dispatch notification based on channel
            if channel == "ntfy" and topic:
                try:
                    await notify_ntfy(topic, result)
                    _watch_db.log_notification(
                        result.watch.id, "ntfy", "sent",
                        len(result.changes),
                    )
                    _capture_notification(result, "ntfy", "sent")
                except Exception as e:
                    _poll_logger.warning(
                        "ntfy failed for watch %s: %s",
                        result.watch.id, e,
                    )
                    _watch_db.log_notification(
                        result.watch.id, "ntfy", "failed",
                    )
                    _capture_notification(result, "ntfy", "failed")
            elif channel == "web_push" and result.watch.user_id:
                # "web_push" predates the app: it means every device the user
                # registered, browsers and phones.
                cg = _registry.get_by_facility_id(result.watch.facility_id) if _registry else None
                sent = await notify_mod.push_to_user(
                    _watch_db, result.watch.user_id,
                    notify_mod.web_push_payload(result),
                    notify_mod.native_alert(result, cg.name if cg else result.watch.name),
                    sender=apns_sender,
                )
                for device_channel, status in sent:
                    _watch_db.log_notification(
                        result.watch.id, device_channel, status,
                        len(result.changes) if status == "sent" else 0,
                    )
                    _capture_notification(result, device_channel, status)
            elif topic:
                # Legacy: if notify_topic is set but no channel,
                # treat as ntfy for backward compatibility
                try:
                    await notify_ntfy(topic, result)
                    _watch_db.log_notification(
                        result.watch.id, "ntfy", "sent",
                        len(result.changes),
                    )
                except Exception:
                    pass

    now = datetime.now(UTC)
    _poll_state["last_poll"] = now.isoformat()
    _poll_state["next_poll"] = (now + timedelta(minutes=15)).isoformat()
    _poll_state["last_changes"] = total_changes
    _poll_state["last_errors"] = total_errors
    _poll_state["active_watches"] = len(results)
    _poll_logger.info(
        "Poll cycle complete: %d watches, %d changes, %d errors",
        len(results), total_changes, total_errors,
    )


@asynccontextmanager
async def lifespan(app: FastAPI):
    global _registry, _recgov, _goingtocamp, _reserveamerica, _engine, _watch_db, _posthog_client
    load_dotenv()

    _registry = CampgroundRegistry()
    api_key = os.getenv("RIDB_API_KEY")
    if api_key:
        _recgov = RecGovClient(ridb_api_key=api_key)
        await _recgov.__aenter__()

    _goingtocamp = GoingToCampClient()
    await _goingtocamp.__aenter__()

    _reserveamerica = ReserveAmericaClient()
    await _reserveamerica.__aenter__()

    _watch_db = WatchDB()
    from pnw_campsites.monitor.watcher import heal_booking_systems

    healed = heal_booking_systems(_watch_db, _registry)
    if healed:
        _poll_logger.info("Corrected booking_system on %d watch(es)", healed)

    # Fetch the Supabase JWK set now, off the request path — otherwise the
    # first authenticated request after boot (and after each hourly expiry)
    # pays a blocking urllib fetch on the event loop.
    await asyncio.to_thread(warm_jwks_client)

    # Share the poller's availability_cache with discovery search: the two ask
    # the providers for exactly the same payloads, and rec.gov returns whole
    # months even for a 3-day query.
    _engine = SearchEngine(
        _registry, _recgov, _goingtocamp, _reserveamerica, watch_db=_watch_db,
    )

    # Start background watch poller — two tranches offset by 7.5 minutes
    # to halve the burst of rec.gov API calls per cycle
    scheduler = None
    if os.getenv("DISABLE_SCHEDULER") != "1":
        from apscheduler.schedulers.asyncio import AsyncIOScheduler

        scheduler = AsyncIOScheduler()
        # Free-tier watches: 15-min interval in 2 offset tranches
        scheduler.add_job(
            partial(_poll_tranche, tranche=0, tier_filter="free"),
            "interval",
            minutes=15,
            id="watch_poller_t0",
            max_instances=1,
            coalesce=True,
            # Fire immediately on startup so watches don't wait 15 min
            next_run_time=datetime.now(),
        )
        scheduler.add_job(
            partial(_poll_tranche, tranche=1, tier_filter="free"),
            "interval",
            minutes=15,
            id="watch_poller_t1",
            max_instances=1,
            coalesce=True,
            # Offset by 7.5 minutes from tranche 0
            next_run_time=datetime.now() + timedelta(minutes=7, seconds=30),
        )
        # Pro-tier watches: 5-min interval, no tranche split (volumes are
        # low; split adds complexity without API-load benefit until we
        # have 100+ Pro users).
        scheduler.add_job(
            partial(_poll_tranche, tier_filter="pro"),
            "interval",
            minutes=5,
            id="watch_poller_pro",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now() + timedelta(minutes=1),
        )
        # Release reminders: push at 6:55 am PT on release day, then
        # convert to a cancellation watch. Also at startup, so a restart across
        # 6:55 still sends that day's pushes. Idempotent.
        from pnw_campsites.monitor.reminders import run_release_reminders

        scheduler.add_job(
            partial(run_release_reminders, _watch_db, registry=_registry),
            "cron",
            hour=6,
            minute=55,
            timezone="America/Los_Angeles",
            id="release_reminders",
            max_instances=1,
            coalesce=True,
            misfire_grace_time=3600,
            next_run_time=datetime.now(),
        )
        # Weekly analytics digest — Monday 8am Pacific
        async def _weekly_digest():
            from pnw_campsites.analytics.digest import generate_weekly_digest

            report = await generate_weekly_digest(_watch_db)
            _poll_logger.info("Weekly digest:\n%s", report)
            topic = os.getenv("DIGEST_NTFY_TOPIC")
            if topic and report:
                try:
                    async with httpx.AsyncClient() as c:
                        await c.post(
                            f"https://ntfy.sh/{topic}",
                            content=report[:4000].encode(),
                            headers={"Title": "campable Weekly Digest"},
                        )
                except Exception as e:
                    _poll_logger.warning("Digest ntfy send failed: %s", e)

        scheduler.add_job(
            _weekly_digest,
            "cron",
            day_of_week="mon",
            hour=8,
            id="weekly_digest",
            max_instances=1,
            coalesce=True,
        )

        scheduler.add_job(
            _cleanup_expired_links,
            "cron",
            hour=3,
            minute=30,
            timezone="America/Los_Angeles",
            id="cleanup_expired_links",
            max_instances=1,
            coalesce=True,
        )

        # Booking tips' data source. Off where the history isn't wanted
        # (staging sets HISTORY_POLLER=0 at deploy).
        if os.getenv("HISTORY_POLLER", "1") != "0":
            scheduler.add_job(
                _record_history,
                "interval",
                minutes=15,
                id="history_poller",
                max_instances=1,
                coalesce=True,
                # Between the two watch tranches, to spread rec.gov load.
                next_run_time=datetime.now() + timedelta(minutes=3),
            )
        scheduler.add_job(
            _prune_history,
            "cron",
            hour=3,
            minute=45,
            timezone="America/Los_Angeles",
            id="prune_history",
            max_instances=1,
            coalesce=True,
        )

        scheduler.add_job(
            _refresh_booking_tips,
            "cron",
            day_of_week="sun",
            hour=4,
            minute=15,
            timezone="America/Los_Angeles",
            id="booking_tips",
            max_instances=1,
            coalesce=True,
        )

        # "This weekend" availability cache refresh
        async def _refresh_weekend_cache():
            """Populate the /this-weekend page cache with live availability."""
            from pnw_campsites.routes.seo import (
                STATE_NAMES,
                _booking_url,
                get_weekend_cache,
            )

            log = logging.getLogger("pnw_campsites.weekend")

            today = date.today()
            days_to_fri = (4 - today.weekday()) % 7
            fri = today + timedelta(days=days_to_fri)
            sun = fri + timedelta(days=2)

            query = SearchQuery(
                start_date=fri,
                end_date=sun,
                min_consecutive_nights=1,
                max_campgrounds=50,
            )
            try:
                results = await _engine.search(query, _skip_diagnosis=True)
            except Exception as e:
                log.warning("Weekend cache refresh failed: %s", e)
                return

            items = []
            for r in results.results:
                if r.total_available_sites > 0:
                    items.append({
                        "cg": r.campground,
                        "available_sites": r.total_available_sites,
                        "booking_url": _booking_url(r.campground),
                    })
            items.sort(key=lambda x: x["available_sites"], reverse=True)

            items.sort(key=lambda x: x["cg"].state)
            groups = []
            for state_code, state_items in groupby(items, key=lambda x: x["cg"].state):
                groups.append((
                    STATE_NAMES.get(state_code, state_code),
                    list(state_items),
                ))

            cache = get_weekend_cache()
            cache["results"] = items
            cache["groups"] = groups
            cache["date_range"] = f"{fri.strftime('%b %d')} – {sun.strftime('%b %d, %Y')}"
            cache["refreshed_at"] = datetime.now(UTC).strftime("%I:%M %p UTC")
            log.info(
                "Weekend cache refreshed: %d campgrounds with availability",
                len(items),
            )

        scheduler.add_job(
            _refresh_weekend_cache,
            "interval",
            minutes=30,
            id="weekend_cache",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now() + timedelta(minutes=2),
        )

        scheduler.start()
        next_t0 = scheduler.get_job("watch_poller_t0").next_run_time
        _poll_state["next_poll"] = (
            next_t0.isoformat() if next_t0 else None
        )
        _poll_logger.info(
            "Watch poller started (free: 2 tranches × 15 min @ 7.5-min offset;"
            " pro: 1 tranche × 5 min)"
        )

    _posthog_client = httpx.AsyncClient(timeout=10.0)

    yield

    if _posthog_client:
        await _posthog_client.aclose()

    if scheduler:
        scheduler.shutdown(wait=False)

    # Background Oregon windows write to the DB and use the RA session.
    if _engine and _engine.oregon:
        await _engine.oregon.aclose()

    if _watch_db:
        _watch_db.close()

    if _recgov:
        await _recgov.__aexit__(None, None, None)
    if _goingtocamp:
        await _goingtocamp.__aexit__(None, None, None)
    if _reserveamerica:
        await _reserveamerica.__aexit__(None, None, None)
    if _registry:
        _registry.close()


logging.basicConfig(level=logging.INFO)
# httpx logs every request URL at INFO. APNs URLs contain the device token,
# which must stay out of Fly logs.
for _name in ("httpx", "httpcore"):
    logging.getLogger(_name).setLevel(logging.WARNING)


class _AccessLogRedactor(logging.Filter):
    """Drop query strings from uvicorn's access lines. Search URLs carry the
    typed origin address and the natural-language query, which must stay out
    of Fly logs (SEC-16)."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3 and isinstance(args[2], str):
            path, sep, _ = args[2].partition("?")
            if sep:
                record.args = (*args[:2], f"{path}?[redacted]", *args[3:])
        return True


# uvicorn configures its loggers before it imports this module, so the filter
# added here survives.
logging.getLogger("uvicorn.access").addFilter(_AccessLogRedactor())

app = FastAPI(title="PNW Campsites", lifespan=lifespan)

_cors_origins = os.getenv(
    "ALLOWED_ORIGINS", "http://localhost:5173,http://localhost:5177,http://localhost:3000"
).split(",")
# The iOS app requests from its bundled origin, capacitor://localhost, not
# campable.co. Always allow it regardless of ALLOWED_ORIGINS. Android's origin
# (https://localhost) is also any local HTTPS dev server, so it stays out until
# there is an Android app (MAINT-15).
_cors_origins += ["capacitor://localhost"]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_methods=["GET", "POST", "DELETE", "PATCH"],
    allow_headers=["Content-Type", "Authorization"],
    expose_headers=["X-Plan-Conversation"],
    allow_credentials=True,
)


_POSTHOG_CAPTURE_TIMEOUT_S = 2.0


async def _send_exception_to_posthog(
    exc: BaseException,
    path: str,
    method: str,
    url: str,
) -> None:
    # PostHog SDK calls were implicated in /ingest proxy 502s when invoked
    # synchronously from the response path. This coroutine runs as an
    # independent asyncio task: bounded by wait_for, isolated from the event
    # loop via to_thread, and swallows all errors so observability can never
    # wedge a request.
    try:
        client = get_posthog_client()
        if client is None:
            return
        await asyncio.wait_for(
            asyncio.to_thread(
                client.capture_exception,
                exc,
                properties={"path": path, "method": method, "$current_url": url},
            ),
            timeout=_POSTHOG_CAPTURE_TIMEOUT_S,
        )
    except Exception:
        pass


@app.exception_handler(Exception)
async def capture_unhandled_exception(request: Request, exc: Exception) -> JSONResponse:
    # FastAPI's HTTPException handler is more specific (MRO dispatch), so this
    # only fires for truly unexpected errors. asyncio.create_task spawns the
    # capture as an independent task on the event loop, so the 500 response is
    # returned regardless of SDK latency or failure.
    asyncio.create_task(
        _send_exception_to_posthog(
            exc,
            request.url.path,
            request.method,
            # Without the query string: search URLs carry the typed origin
            # address and the natural-language query (SEC-16).
            str(request.url.replace(query="")),
        )
    )
    return JSONResponse(status_code=500, content={"detail": "Internal Server Error"})


# ---------------------------------------------------------------------------
# Middleware
# ---------------------------------------------------------------------------

_search_logger = logging.getLogger("pnw_campsites.timing")


def _supabase_csp_origin() -> str:
    """Return the Supabase URL in CSP `connect-src` form, defensively.

    Operators sometimes set SUPABASE_URL to a bare hostname (e.g.
    `wvtsutjdtzztaghaskze.supabase.co`). Without a scheme the browser
    treats the value as an unknown token and refuses the connection,
    silently breaking Supabase auth in production. Prepend `https://`
    when missing so the CSP is always well-formed regardless of how
    the secret was set.

    Empty input → empty output (no Supabase configured = no rule needed).
    """
    raw = os.getenv("SUPABASE_URL", "").strip()
    if not raw:
        return ""
    if raw.startswith(("https://", "http://")):
        return raw
    return f"https://{raw}"


@app.middleware("http")
async def timing_middleware(request: Request, call_next):
    start = time.monotonic()
    response = await call_next(request)
    elapsed_ms = (time.monotonic() - start) * 1000
    response.headers["Server-Timing"] = f"total;dur={elapsed_ms:.0f}"
    # The stream records its own duration (routes/search.py, timing frame):
    # here it would only measure the time to start the response.
    if request.url.path.startswith("/api/search") and request.url.path != "/api/search/stream":
        _search_timings.append(elapsed_ms)
        _search_logger.info("search_timing path=%s elapsed_ms=%.0f", request.url.path, elapsed_ms)
    # Security headers
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com; "
        "img-src 'self' data:"
        " https://*.tile.openstreetmap.org"
        " https://api.mapbox.com"
        " https://cdn.recreation.gov"
        " https://www.reserveamerica.com; "
        f"connect-src 'self' https://*.tile.openstreetmap.org {_supabase_csp_origin()}; "
        "frame-ancestors 'none'"
    )
    return response


# ---------------------------------------------------------------------------
# Route modules
# ---------------------------------------------------------------------------

from pnw_campsites.routes.auth import router as auth_router  # noqa: E402
from pnw_campsites.routes.billing import router as billing_router  # noqa: E402
from pnw_campsites.routes.planner import router as planner_router  # noqa: E402
from pnw_campsites.routes.poll import router as poll_router  # noqa: E402
from pnw_campsites.routes.push import router as push_router  # noqa: E402
from pnw_campsites.routes.recommendations import router as recs_router  # noqa: E402
from pnw_campsites.routes.search import router as search_router  # noqa: E402
from pnw_campsites.routes.seo import router as seo_router  # noqa: E402
from pnw_campsites.routes.sharing import router as sharing_router  # noqa: E402
from pnw_campsites.routes.tracking import router as tracking_router  # noqa: E402
from pnw_campsites.routes.trips import router as trips_router  # noqa: E402
from pnw_campsites.routes.watches import router as watches_router  # noqa: E402

app.include_router(search_router)
app.include_router(auth_router)
app.include_router(watches_router)
app.include_router(push_router)
app.include_router(planner_router)
app.include_router(tracking_router)
app.include_router(recs_router)
app.include_router(trips_router)
app.include_router(sharing_router)
app.include_router(poll_router)
app.include_router(billing_router)
# SEO routes MUST be before the SPA catch-all so /campgrounds/{state}/{slug}
# takes precedence over /{path:path}
app.include_router(seo_router)


@app.get("/healthz")
async def healthz() -> JSONResponse:
    """Liveness + DB readiness probe for synthetic monitoring.

    Returns 200 when SQLite is reachable, 503 otherwise. Defined as an
    explicit route so it takes precedence over the SPA catch-all at
    /{path:path} — without it, unknown paths fall through to index.html
    and any /healthz check would be falsely green during a DB outage.
    """
    db_ok = False
    try:
        conn = sqlite3.connect(str(DEFAULT_DB_PATH))
        try:
            conn.execute("SELECT 1")
        finally:
            conn.close()
        db_ok = True
    except Exception:
        logging.getLogger(__name__).exception("healthz: SQLite check failed")

    return JSONResponse(
        {
            "status": "ok" if db_ok else "degraded",
            "db": db_ok,
            "version": APP_VERSION,
        },
        status_code=200 if db_ok else 503,
    )

# Mount SEO static assets (tokens.css, seo.css)
_seo_static_candidates = [
    Path("/app/seo-static"),
    Path(__file__).resolve().parent / "seo-static",
]
for _seo_candidate in _seo_static_candidates:
    if _seo_candidate.is_dir():
        app.mount("/seo-static", StaticFiles(directory=str(_seo_candidate)), name="seo-static")
        break

# Re-export for test compatibility
from pnw_campsites.routes.deps import SESSION_COOKIE  # noqa: E402, F401

# ---------------------------------------------------------------------------
# PostHog reverse proxy — avoids ad blockers
# ---------------------------------------------------------------------------

_posthog_host = "https://eu.i.posthog.com"
_posthog_asset_host = "https://eu-assets.i.posthog.com"


# posthog-js keeps each batch, session-recording snapshots included, under
# about 1 MB before compression.
_INGEST_MAX_BODY = 2 * 1024 * 1024


@app.api_route("/ingest/{path:path}", methods=["GET", "POST", "OPTIONS"])
async def posthog_proxy(request: Request, path: str):
    """Proxy PostHog requests through our domain to bypass ad blockers.

    Routing follows PostHog's documented reverse proxy setup:
      /static/* → asset CDN (JS bundles, recorder)
      everything else → API host (events, decide, config, flags)
    """
    host = _posthog_asset_host if path.startswith("static/") else _posthog_host
    target = f"{host}/{path}"

    forward = {"content-type", "accept", "user-agent", "origin", "referer"}
    headers = {
        k: v for k, v in request.headers.items()
        if k.lower() in forward
    }
    # Anonymous and schema-less, so never buffer an unbounded body: check the
    # declared length, then count the bytes actually read (chunked bodies).
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > _INGEST_MAX_BODY:
        return Response(status_code=413)
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > _INGEST_MAX_BODY:
            return Response(status_code=413)
        chunks.append(chunk)
    body = b"".join(chunks)

    if not _posthog_client:
        return Response(status_code=503)
    try:
        resp = await _posthog_client.request(
            method=request.method,
            url=target,
            headers=headers,
            content=body,
            params=dict(request.query_params),
            follow_redirects=True,
        )
    except httpx.TimeoutException:
        return Response(
            status_code=502,
            headers={"Cache-Control": "no-store"},
        )

    _strip = {"transfer-encoding", "content-encoding", "content-length", "connection"}
    resp_headers = {
        k: v for k, v in resp.headers.items()
        if k.lower() not in _strip
    }
    resp_headers["Cache-Control"] = "no-store"

    return Response(
        content=resp.content,
        status_code=resp.status_code,
        headers=resp_headers,
    )


# ---------------------------------------------------------------------------
# Static file serving (production — serves React build from /static)
# ---------------------------------------------------------------------------

# Serve React build in production. Check the Docker location (/app/static)
# first, then fall back to relative paths for local dev.
_static_candidates = [
    Path("/app/static"),
    Path(__file__).resolve().parents[3] / "static",
    Path(__file__).resolve().parents[2] / "static",
]
_static_dir: Path | None = None


def _static_file(static_dir: Path, path: str) -> Path | None:
    """The file `path` names inside `static_dir`, or None if it isn't one."""
    if not path:
        return None
    root = static_dir.resolve()
    file_path = (root / path).resolve()
    if file_path.is_relative_to(root) and file_path.is_file():
        return file_path
    return None


for _candidate in _static_candidates:
    if _candidate.is_dir():
        _static_dir = _candidate
        break

if _static_dir is not None:

    @app.get("/{path:path}")
    async def spa_fallback(path: str) -> FileResponse:
        """Serve index.html for SPA client-side routes (e.g. /map, /plan)."""
        # Let API routes and actual static files pass through
        if path.startswith("api/"):
            raise HTTPException(404)
        # Serve actual file if it exists (JS, CSS, images, etc.)
        file_path = _static_file(_static_dir, path)
        if file_path:
            return FileResponse(file_path)
        # Everything else gets index.html for React Router
        index = _static_dir / "index.html"
        if index.exists():
            return FileResponse(index, media_type="text/html")
        raise HTTPException(404)
