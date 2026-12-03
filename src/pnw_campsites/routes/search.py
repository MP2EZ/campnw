"""Search, check, and campground listing routes."""

from __future__ import annotations

import json
import logging
import os
import zlib
from collections.abc import AsyncIterator
from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from pnw_campsites.geo import geocode_address, is_known_base
from pnw_campsites.posthog_client import analytics_distinct_id, llm_tracking_allowed
from pnw_campsites.registry.models import BookingSystem
from pnw_campsites.routes.deps import (
    _FACILITY_ID_RE,
    check_ip_quota,
    get_client_ip,
    get_current_user,
    get_engine,
    get_registry,
    get_search_timings,
)
from pnw_campsites.search.engine import (
    DateRangeError,
    SearchQuery,
    StreamCoverageEvent,
    StreamDiagnosisEvent,
    StreamNotReleasedEvent,
    StreamProgressEvent,
    StreamTimingEvent,
    StreamWarningsEvent,
    check_date_range,
)
from pnw_campsites.urls import (
    availability_url,
    or_state_campsite_booking_url,
    recgov_campsite_booking_url,
    wa_state_site_booking_url,
)

router = APIRouter(prefix="/api", tags=["search"])

_search_logger = logging.getLogger("pnw_campsites.api")

# The `who` filter's rig (search/who.py)
Equipment = Literal["tent", "van", "trailer"]

# ---------------------------------------------------------------------------
# Response models
# ---------------------------------------------------------------------------


class WindowResponse(BaseModel):
    campsite_id: str
    site_name: str
    loop: str
    campsite_type: str
    start_date: str
    end_date: str
    nights: int
    max_people: int
    # False when max_people is a provider placeholder (unseeded WA, RA without
    # the attribute): show no capacity rather than a made-up 8.
    max_people_known: bool = True
    is_fcfs: bool = False
    booking_url: str | None = None
    # Site fit; None = the booking system doesn't say. fits_rv with no
    # max_rv_ft means RVs fit but no length is listed.
    fits_tent: bool | None = None
    fits_van: bool | None = None
    fits_rv: bool | None = None
    max_rv_ft: int | None = None
    hookups: bool | None = None
    walk_in: bool | None = None


class NotReleasedRangeResponse(BaseModel):
    """Consecutive not-released nights. Night N of the range opens for
    booking on releases_on + N days; None when the system has no rule."""

    start: date
    end: date
    releases_on: date | None = None


class NightRangeResponse(BaseModel):
    start: date
    end: date


class CampgroundResultResponse(BaseModel):
    facility_id: str
    name: str
    state: str
    region: str = ""
    booking_system: str
    latitude: float
    longitude: float
    total_available_sites: int
    fcfs_sites: int
    tags: list[str] = []
    vibe: str = ""
    elevator_pitch: str = ""
    description_rewrite: str = ""
    best_for: str = ""
    estimated_drive_minutes: int | None = None
    boat_in: bool = False  # only reachable by boat; no drive time is shown
    availability_url: str | None = None
    windows: list[WindowResponse]
    error: str | None = None
    weather_temp_high_f: int | None = None
    weather_temp_low_f: int | None = None
    weather_precip_pct: int | None = None
    image_urls: list[str] = []
    image_attribution: str = ""
    # Requested nights not yet released for booking, and when the first opens
    # (None when the booking system has no reliable rule).
    not_released_nights: int = 0
    releases_on: date | None = None
    not_released_ranges: list[NotReleasedRangeResponse] = []
    # Nights nothing can be reserved online: closed, first-come only, no data.
    closed_ranges: list[NightRangeResponse] = []


class SearchWarningResponse(BaseModel):
    kind: str
    count: int
    source: str
    message: str


# Human labels for BookingSystem values. A warning must name the source that
# actually failed, not a fixed one.
SOURCE_LABELS = {
    "recgov": "Recreation.gov",
    "wa_state": "WA State Parks",
    "or_state": "Oregon State Parks",
    "id_state": "Idaho State Parks",
    "fcfs": "First-come, first-served",
}

# (named, generic) per warning kind. The generic form is used when the source is
# unrecognised — staying vague is better than blaming the wrong provider.
WARNING_TEMPLATES: dict[str, tuple[str, str]] = {
    "rate_limited": (
        "Some {source} results may be missing — the booking site is rate"
        " limiting. Try a narrower search.",
        "Some results may be missing — a booking site is rate limiting."
        " Try a narrower search.",
    ),
    "waf_blocked": (
        "{source} results unavailable — the booking site is blocking requests.",
        "Some results are unavailable — a booking site is blocking requests.",
    ),
    "unavailable": (
        "Some {source} campgrounds couldn't be checked due to a service issue.",
        "Some campgrounds couldn't be checked due to a service issue.",
    ),
    "pending": (
        "Still checking {count} {source} {campgrounds}. Check again in a minute"
        " to add them.",
        "Still checking some campgrounds. Check again in a minute to add them.",
    ),
    "timeout": (
        "Some {source} campgrounds took too long to check. Try again, or"
        " narrow the search.",
        "Some campgrounds took too long to check. Try again, or narrow the"
        " search.",
    ),
}

_UNKNOWN_KIND_MESSAGE = "Some campgrounds couldn't be checked."


def warning_message(kind: str, source: str, count: int = 0) -> str:
    """Build a user-facing warning naming the source that actually failed."""
    label = SOURCE_LABELS.get(source)
    named, generic = WARNING_TEMPLATES.get(
        kind, (None, _UNKNOWN_KIND_MESSAGE)
    )
    if label and named:
        return named.format(
            source=label, count=count,
            campgrounds="campground" if count == 1 else "campgrounds",
        )
    return generic


class DiagnosisResponse(BaseModel):
    registry_matches: int
    distance_filtered: int
    checked_for_availability: int
    binding_constraint: str
    explanation: str


class DateSuggestionResponse(BaseModel):
    start_date: str
    end_date: str
    campgrounds_with_availability: int
    reason: str


class ActionChipResponse(BaseModel):
    action: str
    label: str
    params: dict


class SearchResponse(BaseModel):
    campgrounds_checked: int
    # Everything that passed the registry, tag and distance filters — the pool
    # the `limit` cap selects from. matched > checked means the search was capped.
    campgrounds_matched: int
    campgrounds_with_availability: int
    results: list[CampgroundResultResponse]
    warnings: list[SearchWarningResponse] = []
    diagnosis: DiagnosisResponse | None = None
    date_suggestions: list[DateSuggestionResponse] = []
    action_chips: list[ActionChipResponse] = []
    # Checked campgrounds with requested nights not yet released, including
    # those with no availability (which aren't in `results`), and the span of
    # release dates from their first to their last not-released night.
    not_released_campgrounds: int = 0
    releases_on_earliest: date | None = None
    releases_on_latest: date | None = None


class CampgroundResponse(BaseModel):
    id: int | None
    facility_id: str
    name: str
    booking_system: str
    state: str
    region: str
    latitude: float
    longitude: float
    tags: list[str]
    vibe: str = ""
    drive_minutes_from_base: int | None
    notes: str
    rating: int | None
    total_sites: int | None
    enabled: bool


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _warning_responses(warnings) -> list[SearchWarningResponse]:
    return [
        SearchWarningResponse(
            kind=w.kind,
            count=w.count,
            source=w.source,
            message=warning_message(w.kind, w.source, w.count),
        )
        for w in warnings
    ]


def _diagnosis_response(d) -> DiagnosisResponse | None:
    if not d:
        return None
    return DiagnosisResponse(
        registry_matches=d.registry_matches,
        distance_filtered=d.distance_filtered,
        checked_for_availability=d.checked_for_availability,
        binding_constraint=d.binding_constraint,
        explanation=d.explanation,
    )


def _date_suggestion_responses(suggestions) -> list[DateSuggestionResponse]:
    return [
        DateSuggestionResponse(
            start_date=s.start_date,
            end_date=s.end_date,
            campgrounds_with_availability=s.campgrounds_with_availability,
            reason=s.reason,
        )
        for s in suggestions
    ]


def _action_chip_responses(chips) -> list[ActionChipResponse]:
    return [
        ActionChipResponse(action=c.action, label=c.label, params=c.params)
        for c in chips
    ]


def _iso(d: date | None) -> str | None:
    return d.isoformat() if d else None


def _build_booking_url(
    facility_id: str,
    w,
    booking_system: BookingSystem,
    slug: str = "",
) -> str | None:
    """The window's own booking page. Its end_date is the last night, so the
    booking sites get the checkout day after it."""
    start = date.fromisoformat(w.start_date)
    checkout = date.fromisoformat(w.end_date) + timedelta(days=1)
    if booking_system == BookingSystem.RECGOV:
        return recgov_campsite_booking_url(facility_id, w.campsite_id, start, checkout)
    if booking_system == BookingSystem.OR_STATE and slug:
        return or_state_campsite_booking_url(facility_id, slug, w.campsite_id, start, checkout)
    if booking_system == BookingSystem.WA_STATE:
        return wa_state_site_booking_url(facility_id, w.loop_map_id, start, checkout)
    return None


def _format_result(
    r,
    booking_system: BookingSystem,
    weather: tuple[float, float, float] | None = None,
) -> CampgroundResultResponse:
    cg = r.campground
    start = None
    end = None
    reservable = [w for w in r.available_windows if not w.is_fcfs]
    if reservable:
        start = date.fromisoformat(reservable[0].start_date)
        end = date.fromisoformat(reservable[-1].end_date)

    windows = []
    for w in r.available_windows:
        booking_url = None
        if not w.is_fcfs:
            booking_url = _build_booking_url(
                cg.facility_id, w, cg.booking_system, slug=cg.booking_url_slug,
            )
        windows.append(
            WindowResponse(
                campsite_id=w.campsite_id,
                site_name=w.site_name,
                loop=w.loop,
                campsite_type=w.campsite_type,
                start_date=w.start_date,
                end_date=w.end_date,
                nights=w.nights,
                max_people=w.max_people,
                max_people_known=w.max_people_known,
                is_fcfs=w.is_fcfs,
                booking_url=booking_url,
                **w.fit.model_dump(),
            )
        )

    photos_disabled = os.getenv("DISABLE_HERO_PHOTOS") == "1"
    return CampgroundResultResponse(
        facility_id=cg.facility_id,
        name=cg.name,
        state=cg.state,
        region=cg.region,
        booking_system=cg.booking_system.value,
        latitude=cg.latitude,
        longitude=cg.longitude,
        total_available_sites=r.total_available_sites,
        fcfs_sites=r.fcfs_sites,
        tags=cg.tags,
        vibe=cg.vibe,
        elevator_pitch=cg.elevator_pitch,
        description_rewrite=cg.description_rewrite,
        best_for=cg.best_for,
        estimated_drive_minutes=None if r.boat_in else r.estimated_drive_minutes,
        boat_in=r.boat_in,
        availability_url=availability_url(
            cg.facility_id, cg.booking_system, start, end,
            slug=cg.booking_url_slug,
        ) if start else None,
        windows=windows,
        error=r.error,
        weather_temp_high_f=round(weather[0]) if weather else None,
        weather_temp_low_f=round(weather[1]) if weather else None,
        weather_precip_pct=round(weather[2]) if weather else None,
        image_urls=[] if photos_disabled else cg.image_urls,
        image_attribution="" if photos_disabled else cg.image_attribution,
        not_released_nights=r.not_released_nights,
        releases_on=r.releases_on,
        not_released_ranges=[
            NotReleasedRangeResponse(start=x.start, end=x.end, releases_on=x.releases_on)
            for x in r.not_released_ranges
        ],
        closed_ranges=[NightRangeResponse(start=x.start, end=x.end) for x in r.closed_ranges],
    )


# ---------------------------------------------------------------------------
# Weather enrichment helpers
# ---------------------------------------------------------------------------


def _weather_date(start_date: date, end_date: date) -> tuple[int, int]:
    """Return the (month, day) of the midpoint of a date range."""
    mid = start_date + (end_date - start_date) / 2
    return mid.month, mid.day


def _build_weather_map(
    results: list, start_date: date, end_date: date,
) -> dict[str, tuple[float, float, float]]:
    """Batch-fetch weather normals for a list of CampgroundResults.

    Returns {facility_id: (high, low, precip)}.
    """
    registry = get_registry()
    month, day = _weather_date(start_date, end_date)
    locations = []
    fid_to_key: dict[str, tuple[float, float, int]] = {}
    for r in results:
        cg = r.campground
        if cg.latitude and cg.longitude:
            key = (round(cg.latitude, 2), round(cg.longitude, 2), month)
            locations.append((cg.latitude, cg.longitude, month, day))
            fid_to_key[cg.facility_id] = key
    if not locations:
        return {}
    cache = registry.get_weather_normals_batch(locations)
    return {
        fid: cache[key]
        for fid, key in fid_to_key.items()
        if key in cache
    }


def _lookup_weather_single(
    cg_lat: float, cg_lon: float, start_date: date, end_date: date,
) -> tuple[float, float, float] | None:
    """Single-campground weather lookup for streaming/check paths."""
    if not cg_lat or not cg_lon:
        return None
    registry = get_registry()
    month, day = _weather_date(start_date, end_date)
    return registry.get_weather_normals(cg_lat, cg_lon, month, day)


def _require_sane_range(start_date: date, end_date: date) -> None:
    """422 before any provider is asked: the range is the upstream fan-out."""
    try:
        check_date_range(start_date, end_date)
    except DateRangeError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e


# Searches from a custom address per client IP per day. Each can cost a
# Nominatim lookup (1 req/s policy) and up to 5 billed Mapbox Matrix calls.
_custom_origin_rate_limit: dict[str, tuple[str, int]] = {}
_CUSTOM_ORIGIN_DAILY_LIMIT = 100


def _require_origin_quota(request: Request, from_location: str | None) -> None:
    if not from_location or is_known_base(from_location):
        return
    if not check_ip_quota(
        _custom_origin_rate_limit, get_client_ip(request), _CUSTOM_ORIGIN_DAILY_LIMIT,
    ):
        raise HTTPException(
            status_code=429,
            detail="Too many searches from a custom address today; try a listed city",
        )


async def _resolve_custom_origin(from_location: str | None) -> tuple[float, float] | None:
    """Geocode a typed origin before the search starts, so a failure is a
    labelled 422 rather than an empty or cut-off result, and never a 500
    whose traceback carries the address (SEC-16). Known bases resolve in the
    engine."""
    if not from_location or is_known_base(from_location):
        return None
    try:
        return await geocode_address(from_location)
    except ValueError:
        raise HTTPException(
            status_code=422,
            detail="We couldn't find that starting address. Try a nearby town or a listed city.",
        ) from None


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@router.get("/search", response_model=SearchResponse)
async def search(
    request: Request,
    start_date: date = Query(..., description="Start date (YYYY-MM-DD)"),
    end_date: date = Query(..., description="End date (YYYY-MM-DD)"),
    state: str | None = Query(None, description="Filter by state: WA, OR, ID"),
    nights: int = Query(2, description="Minimum consecutive nights"),
    mode: str | None = Query(None, description="Search mode: find or exact"),
    days_of_week: str | None = Query(
        None, description="Comma-separated day numbers (0=Mon..6=Sun)"
    ),
    tags: str | None = Query(None, description="Comma-separated tags"),
    max_drive: int | None = Query(None, description="Max drive minutes"),
    from_location: str | None = Query(
        None, alias="from",
        description="Origin: seattle, bellevue, portland, spokane, or address",
    ),
    name: str | None = Query(None, description="Campground name filter"),
    source: str | None = Query(None, description="recgov or wa_state"),
    no_groups: bool = Query(False, description="Exclude group sites"),
    include_fcfs: bool = Query(False, description="Include FCFS sites"),
    limit: int = Query(20, ge=1, le=50, description="Max campgrounds to check"),
    people: int | None = Query(None, ge=1, le=50, description="Party size"),
    equipment: Equipment | None = Query(None, description="tent, van or trailer"),
    rig_length: int | None = Query(
        None, ge=1, le=100, description="Trailer/RV length in feet (trailer only)",
    ),
):
    _require_sane_range(start_date, end_date)
    _require_origin_quota(request, from_location)
    engine = get_engine()
    days_set = (
        {int(d) for d in days_of_week.split(",")}
        if days_of_week
        else None
    )
    booking_system = BookingSystem(source) if source else None
    # Exact dates are arrival and checkout; everything else sends nights.
    exact = mode == "exact"

    query = SearchQuery(
        state=state,
        start_date=start_date,
        end_date=end_date,
        end_is_checkout=exact,
        min_consecutive_nights=nights,
        days_of_week=days_set,
        tags=tags.split(",") if tags else None,
        max_drive_minutes=max_drive,
        from_location=from_location,
        name_like=name,
        include_group_sites=not no_groups,
        include_fcfs=include_fcfs,
        max_campgrounds=limit,
        booking_system=booking_system,
        max_people=people,
        equipment=equipment,
        rig_length=rig_length if equipment == "trailer" else None,
    )
    query.from_coords = await _resolve_custom_origin(from_location)

    # Redact custom addresses in logs — only log known base names
    logged_from = (
        from_location if from_location and is_known_base(from_location)
        else "[custom]" if from_location else None
    )
    _search_logger.info(
        "API search: mode=%s state=%s source=%s from=%s max_drive=%s "
        "days=%s tags=%s nights=%s name=%s limit=%s",
        mode, state, source, logged_from, max_drive,
        days_of_week, tags, nights, name, limit,
    )

    results = await engine.search(query)

    weather_map = _build_weather_map(
        results.results, start_date, end_date,
    )

    return SearchResponse(
        campgrounds_checked=results.campgrounds_checked,
        campgrounds_matched=results.campgrounds_matched,
        campgrounds_with_availability=results.campgrounds_with_availability,
        results=[
            _format_result(
                r,
                booking_system or BookingSystem.RECGOV,
                weather=weather_map.get(r.campground.facility_id),
            )
            for r in results.results
        ],
        warnings=_warning_responses(results.warnings),
        diagnosis=_diagnosis_response(results.diagnosis),
        date_suggestions=_date_suggestion_responses(results.date_suggestions),
        action_chips=_action_chip_responses(results.action_chips),
        not_released_campgrounds=results.not_released.campgrounds,
        releases_on_earliest=results.not_released.releases_on_earliest,
        releases_on_latest=results.not_released.releases_on_latest,
    )


# Natural-language parses per client IP per day. Each one is a paid Claude
# call that needs no account.
_nl_rate_limit: dict[str, tuple[str, int]] = {}
_NL_DAILY_LIMIT = 50


@router.get("/search/stream")
async def search_stream(
    request: Request,
    start_date: date | None = Query(None, description="Start date"),
    end_date: date | None = Query(None, description="End date"),
    state: str | None = Query(None),
    nights: int = Query(2),
    mode: str | None = Query(None),
    days_of_week: str | None = Query(None),
    tags: str | None = Query(None),
    max_drive: int | None = Query(None),
    from_location: str | None = Query(None, alias="from"),
    name: str | None = Query(None),
    source: str | None = Query(None),
    no_groups: bool = Query(False),
    include_fcfs: bool = Query(False),
    limit: int = Query(20, ge=1, le=50),
    people: int | None = Query(None, ge=1, le=50),
    equipment: Equipment | None = Query(None),
    rig_length: int | None = Query(None, ge=1, le=100),
    q: str | None = Query(
        None, max_length=300, description="Natural language search query",
    ),
):
    """SSE streaming search — yields results as each batch completes."""
    engine = get_engine()
    nl_parsed: dict | None = None
    # Exact dates are arrival and checkout; dates parsed from `q` are nights.
    exact_dates_given = start_date is not None and end_date is not None
    user_id = get_current_user(request)
    ph_distinct_id = analytics_distinct_id(user_id)

    # Natural language query -> structured params
    if q and not start_date:
        api_key = os.getenv("ANTHROPIC_API_KEY", "")
        if api_key:
            from pnw_campsites.search.nl_parser import parse_natural_query

            if not check_ip_quota(_nl_rate_limit, get_client_ip(request), _NL_DAILY_LIMIT):
                raise HTTPException(
                    status_code=429,
                    detail="Too many natural-language searches today; try the filters instead",
                )
            nl_parsed = await parse_natural_query(
                q, api_key, posthog_distinct_id=ph_distinct_id,
                track=llm_tracking_allowed(user_id),
            )
            # Apply NL-parsed values as defaults (explicit params override)
            if "start_date" in nl_parsed:
                start_date = date.fromisoformat(nl_parsed["start_date"])
            if "end_date" in nl_parsed:
                end_date = date.fromisoformat(nl_parsed["end_date"])
            if not state and "state" in nl_parsed:
                state = nl_parsed["state"]
            if not tags and "tags" in nl_parsed:
                tags = ",".join(nl_parsed["tags"])
            if not from_location and "from_location" in nl_parsed:
                from_location = nl_parsed["from_location"]
            if not max_drive and "max_drive_minutes" in nl_parsed:
                max_drive = nl_parsed["max_drive_minutes"]
            if not name and "name_like" in nl_parsed:
                name = nl_parsed["name_like"]
            if "min_consecutive_nights" in nl_parsed:
                nights = nl_parsed["min_consecutive_nights"]
            if not days_of_week and "days_of_week" in nl_parsed:
                days_of_week = nl_parsed["days_of_week"]

    # Require dates (either from query params or NL parse)
    if not start_date or not end_date:
        # Default: 2 weeks out, 30-day window
        start_date = start_date or (date.today() + timedelta(days=14))
        end_date = end_date or (start_date + timedelta(days=30))
    _require_sane_range(start_date, end_date)
    _require_origin_quota(request, from_location)

    days_set = (
        {int(d) for d in days_of_week.split(",")} if days_of_week else None
    )
    booking_system = BookingSystem(source) if source else None
    exact = mode == "exact" and exact_dates_given

    query = SearchQuery(
        state=state,
        start_date=start_date,
        end_date=end_date,
        end_is_checkout=exact,
        min_consecutive_nights=nights,
        days_of_week=days_set,
        tags=tags.split(",") if tags else None,
        max_drive_minutes=max_drive,
        from_location=from_location,
        name_like=name,
        include_group_sites=not no_groups,
        include_fcfs=include_fcfs,
        max_campgrounds=limit,
        booking_system=booking_system,
        max_people=people,
        equipment=equipment,
        rig_length=rig_length if equipment == "trailer" else None,
    )
    query.from_coords = await _resolve_custom_origin(from_location)

    async def event_generator():
        # An SSE comment, so headers go out now. Otherwise nothing reaches the
        # client until the first park finishes: up to a minute for one big
        # Oregon park. Clients ignore comment lines.
        yield ": searching\n\n"
        # Emit parsed params so the frontend can show what was understood
        if nl_parsed:
            parsed_event = {
                "type": "parsed_params",
                "params": {
                    "start_date": start_date.isoformat(),
                    "end_date": end_date.isoformat(),
                    "state": state,
                    "nights": nights,
                    "tags": tags,
                    "from_location": from_location,
                    "max_drive": max_drive,
                    "name": name,
                    "days_of_week": days_of_week,
                },
            }
            yield f"data: {json.dumps(parsed_event)}\n\n"

        async for item in engine.search_stream(query):
            # StreamProgressEvent = checked but no availability
            if isinstance(item, StreamProgressEvent):
                progress = {"type": "progress", "checked": item.checked, "total": item.total}
                yield f"data: {json.dumps(progress)}\n\n"
                # The campground itself, for the "Full or not released yet"
                # group. A failed check is a warning, not "full".
                if item.result is not None and not item.result.error:
                    unavailable = _format_result(
                        item.result, booking_system or BookingSystem.RECGOV,
                    )
                    payload = {"type": "unavailable", "result": unavailable.model_dump(mode="json")}
                    yield f"data: {json.dumps(payload)}\n\n"
                continue

            # StreamWarningsEvent = a provider degraded. Reuses
            # warning_message() so the stream names the source that actually
            # failed, the same as /api/search.
            if isinstance(item, StreamWarningsEvent):
                if item.warnings:
                    payload = {
                        "type": "warnings",
                        "warnings": [
                            w.model_dump() for w in _warning_responses(item.warnings)
                        ],
                    }
                    yield f"data: {json.dumps(payload)}\n\n"
                continue

            # StreamCoverageEvent = matched vs checked, so a capped search is
            # never mistaken for a complete one.
            if isinstance(item, StreamCoverageEvent):
                coverage = {
                    "type": "coverage",
                    "campgrounds_matched": item.campgrounds_matched,
                    "campgrounds_checked": item.campgrounds_checked,
                }
                yield f"data: {json.dumps(coverage)}\n\n"
                continue

            # StreamTimingEvent = per-source completion, last from the engine.
            # Its total is the stream's real duration; the HTTP middleware
            # only sees the response start (~50 ms) for a stream.
            if isinstance(item, StreamTimingEvent):
                get_search_timings().append(item.total_ms)
                payload = {
                    "type": "timing",
                    "sources": item.sources,
                    "first_result_ms": item.first_result_ms,
                    "total_ms": item.total_ms,
                }
                yield f"data: {json.dumps(payload)}\n\n"
                continue

            if isinstance(item, StreamNotReleasedEvent):
                s = item.summary
                payload = {
                    "type": "not_released",
                    "not_released_campgrounds": s.campgrounds,
                    "releases_on_earliest": _iso(s.releases_on_earliest),
                    "releases_on_latest": _iso(s.releases_on_latest),
                }
                yield f"data: {json.dumps(payload)}\n\n"
                continue

            # StreamDiagnosisEvent = zero results, emit diagnosis
            if isinstance(item, StreamDiagnosisEvent):
                if item.diagnosis or item.date_suggestions:
                    diagnosis = _diagnosis_response(item.diagnosis)
                    meta = {
                        "type": "diagnosis",
                        "diagnosis": diagnosis.model_dump() if diagnosis else None,
                        "date_suggestions": [
                            d.model_dump()
                            for d in _date_suggestion_responses(item.date_suggestions)
                        ],
                        "action_chips": [
                            c.model_dump()
                            for c in _action_chip_responses(item.action_chips)
                        ],
                    }
                    yield f"data: {json.dumps(meta)}\n\n"
                continue

            weather = _lookup_weather_single(
                item.campground.latitude,
                item.campground.longitude,
                start_date,
                end_date,
            )
            data = _format_result(
                item, booking_system or BookingSystem.RECGOV,
                weather=weather,
            )
            yield f"data: {json.dumps(data.model_dump(mode='json'))}\n\n"

        yield "data: [DONE]\n\n"

    if "gzip" in request.headers.get("accept-encoding", ""):
        return StreamingResponse(
            _gzip_events(event_generator()),
            media_type="text/event-stream",
            headers={"Content-Encoding": "gzip", "Vary": "Accept-Encoding"},
        )
    return StreamingResponse(
        event_generator(), media_type="text/event-stream"
    )


async def _gzip_events(events: AsyncIterator[str]) -> AsyncIterator[bytes]:
    """gzip an SSE stream, flushed after every event so each still arrives
    when it's sent. A broad search is megabytes of repetitive JSON and
    Cloudflare won't compress text/event-stream itself (R2)."""
    z = zlib.compressobj(6, zlib.DEFLATED, 31)
    async for event in events:
        yield z.compress(event.encode()) + z.flush(zlib.Z_SYNC_FLUSH)
    yield z.flush()


@router.get("/check/{facility_id}", response_model=CampgroundResultResponse)
async def check(
    facility_id: str,
    start_date: date = Query(...),
    end_date: date = Query(...),
    nights: int = Query(1),
    source: str | None = Query(None, description="recgov or wa_state"),
):
    if not _FACILITY_ID_RE.fullmatch(facility_id):
        raise HTTPException(status_code=400, detail="Invalid facility_id")
    _require_sane_range(start_date, end_date)
    engine = get_engine()
    booking_system = BookingSystem(source) if source else None
    result = await engine.check_specific(
        facility_id=facility_id,
        start_date=start_date,
        end_date=end_date,
        min_nights=nights,
        booking_system=booking_system,
    )
    weather = _lookup_weather_single(
        result.campground.latitude,
        result.campground.longitude,
        start_date,
        end_date,
    )
    return _format_result(
        result, booking_system or BookingSystem.RECGOV,
        weather=weather,
    )


@router.get("/campgrounds", response_model=list[CampgroundResponse])
async def list_campgrounds(
    state: str | None = Query(None),
    tags: str | None = Query(None),
    max_drive: int | None = Query(None),
    name: str | None = Query(None),
    source: str | None = Query(None),
    # Unbounded, this returns all 1,368 campgrounds: ~556ms of blocking
    # pydantic hydration and ~560KB of JSON, on a public unauthenticated route.
    limit: int = Query(100, ge=1, le=500),
):
    registry = get_registry()
    booking_system = BookingSystem(source) if source else None
    results = registry.search(
        state=state,
        tags=tags.split(",") if tags else None,
        max_drive_minutes=max_drive,
        name_like=name,
        booking_system=booking_system,
        limit=limit,
    )
    return [
        CampgroundResponse(
            id=cg.id,
            facility_id=cg.facility_id,
            name=cg.name,
            booking_system=cg.booking_system.value,
            state=cg.state,
            region=cg.region,
            latitude=cg.latitude,
            longitude=cg.longitude,
            tags=cg.tags,
            vibe=cg.vibe,
            drive_minutes_from_base=cg.drive_minutes_from_base,
            notes=cg.notes,
            rating=cg.rating,
            total_sites=cg.total_sites,
            enabled=cg.enabled,
        )
        for cg in results
    ]
