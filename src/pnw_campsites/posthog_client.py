"""Shared PostHog Python client for server-side analytics."""

import logging
import os

import httpx
from posthog import Posthog

logger = logging.getLogger(__name__)

_client: Posthog | None = None


def get_posthog_client() -> Posthog | None:
    """Get or create the PostHog client. Returns None if no token configured."""
    global _client
    if _client is not None:
        return _client
    token = os.getenv("POSTHOG_PROJECT_TOKEN") or os.getenv("VITE_PUBLIC_POSTHOG_PROJECT_TOKEN", "")
    if not token:
        return None
    _client = Posthog(
        token,
        host=os.getenv("POSTHOG_HOST", "https://eu.i.posthog.com"),
        enable_exception_autocapture=True,
    )
    return _client


def _analytics_denied(distinct_id: str) -> bool:
    """True when `distinct_id` is a user who declined analytics.

    Server events key signed-in users on str(user.id); anything else
    ("watch:12", "share:<uuid>") is anonymous and has no stored choice. If
    the choice can't be read, nothing is sent: a declined user must never be
    tracked because the database was busy.
    """
    if not distinct_id.isdigit():
        return False
    import pnw_campsites.api as api

    db = api._watch_db
    if db is None:  # CLI runs have no API database
        return False
    try:
        return db.is_analytics_denied(int(distinct_id))
    except Exception:
        logger.warning("Analytics consent lookup failed", exc_info=True)
        return True


def llm_tracking_allowed(user_id: int | None) -> bool:
    """Whether this request's LLM call may be traced in PostHog at all. A
    user who declined (or hasn't answered) gets the untracked client: even
    an anonymous, privacy-mode trace is usage data (item 53)."""
    return user_id is None or not _analytics_denied(str(user_id))


def analytics_distinct_id(user_id: int | None) -> str | None:
    """The distinct id for LLM traces: the user's, unless they declined.

    None makes the PostHog Anthropic wrapper record an anonymous,
    person-less trace (privacy mode already drops the prompt and reply).
    """
    if user_id is None:
        return None
    distinct_id = str(user_id)
    return None if _analytics_denied(distinct_id) else distinct_id


def capture_event(
    distinct_id: str,
    event: str,
    properties: dict | None = None,
    set_properties: dict | None = None,
) -> None:
    """Emit a server-side product event. Never raises.

    `distinct_id` must be `str(user.id)` — the same value the browser passes to
    posthog.identify() — or the server and client events land on two different
    people for the same human.

    Analytics is never load-bearing: a PostHog outage must not fail the caller
    (in particular it must not 500 a Stripe webhook, which would trigger
    redelivery of an event we already processed).

    Skipped for a user who declined analytics (App Review 5.1.1(ii)).
    """
    client = get_posthog_client()
    if client is None or _analytics_denied(distinct_id):
        return
    try:
        payload = dict(properties or {})
        if set_properties:
            payload["$set"] = set_properties
        client.capture(distinct_id=distinct_id, event=event, properties=payload)
    except Exception:
        logger.warning("PostHog capture failed for event %s", event, exc_info=True)


async def delete_person(distinct_id: str) -> bool:
    """Delete the PostHog person behind `distinct_id`, with its events and
    recordings. Never raises; returns True when PostHog accepted it.

    Needs a personal API key with the person:write scope and the numeric
    project id. Skipped when either is unset (local dev). PostHog queues the
    deletion and returns 202.
    """
    key = os.getenv("POSTHOG_PERSONAL_API_KEY", "")
    project_id = os.getenv("POSTHOG_PROJECT_ID", "")
    if not key or not project_id:
        # Expected in local dev; in prod it means deleted users stay in PostHog.
        log = logger.error if os.getenv("FLY_APP_NAME") else logger.warning
        log("PostHog person delete skipped: admin API not configured")
        return False
    url = f"{_api_host()}/api/projects/{project_id}/persons/bulk_delete/"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                url,
                headers={"Authorization": f"Bearer {key}"},
                json={
                    "distinct_ids": [distinct_id],
                    "delete_events": True,
                    "delete_recordings": True,
                },
            )
        resp.raise_for_status()
    except Exception:
        # Not only HTTPError: a malformed host raises InvalidURL, and the
        # account is already deleted by the time this runs.
        logger.error("PostHog person delete failed for user %s", distinct_id, exc_info=True)
        return False
    return True


def _api_host() -> str:
    """The private API host for this project's region.

    POSTHOG_HOST is the ingestion host (eu.i.posthog.com); the REST API lives
    on eu.posthog.com.
    """
    host = os.getenv("POSTHOG_API_HOST") or os.getenv("POSTHOG_HOST", "https://eu.i.posthog.com")
    return host.rstrip("/").replace(".i.posthog.com", ".posthog.com")


# ---------------------------------------------------------------------------
# Anthropic clients
# ---------------------------------------------------------------------------

HAIKU_MODEL = "claude-haiku-4-5-20251001"
SONNET_MODEL = "claude-sonnet-4-20250514"


class _UntrackedMessages:
    def __init__(self, messages):
        self._messages = messages

    def create(self, **kwargs):
        clean = {k: v for k, v in kwargs.items() if not k.startswith("posthog_")}
        return self._messages.create(**clean)

    def __getattr__(self, name):
        return getattr(self._messages, name)


class _UntrackedAnthropic:
    """The plain Anthropic SDK behind the same call shape as PostHog's
    wrapper: callers pass posthog_* options either way, and they are
    dropped here (the plain SDK rejects unknown arguments)."""

    def __init__(self, client):
        self._client = client
        self.messages = _UntrackedMessages(client.messages)

    def __getattr__(self, name):
        return getattr(self._client, name)


def get_anthropic_client(api_key: str, track: bool = True):
    """Return an AsyncAnthropic wrapped for PostHog LLM observability, or
    the untracked client when `track` is False (a user who declined
    analytics) or the PostHog integration is unavailable: `posthog.ai` is
    an optional extra, and PostHog raises ValueError when it is installed
    but not configured.
    """
    if track:
        try:
            from posthog.ai.anthropic import AsyncAnthropic

            return AsyncAnthropic(api_key=api_key, posthog_client=get_posthog_client())
        except (ImportError, ValueError):
            pass
    import anthropic

    return _UntrackedAnthropic(anthropic.AsyncAnthropic(api_key=api_key))


def get_sync_anthropic_client(api_key: str):
    """Synchronous counterpart to `get_anthropic_client` (batch enrichment)."""
    try:
        from posthog.ai.anthropic import Anthropic

        return Anthropic(api_key=api_key, posthog_client=get_posthog_client())
    except (ImportError, ValueError):
        import anthropic

        return anthropic.Anthropic(api_key=api_key)
