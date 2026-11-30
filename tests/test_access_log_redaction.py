"""uvicorn's access log must not carry query strings: search URLs hold the
typed origin address and the natural-language query (SEC-16)."""

from __future__ import annotations

import logging

import pnw_campsites.api as api_module


def _record(path: str) -> logging.LogRecord:
    # The shape uvicorn.protocols.http uses for access lines.
    return logging.LogRecord(
        "uvicorn.access", logging.INFO, __file__, 0,
        '%s - "%s %s HTTP/%s" %d',
        ("1.2.3.4:5678", "GET", path, "1.1", 200),
        None,
    )


def test_query_string_is_redacted():
    record = _record("/api/search/stream?from_location=123+Main+St&q=near+me")
    assert api_module._AccessLogRedactor().filter(record) is True
    line = record.getMessage()
    assert "Main" not in line
    assert "near" not in line
    assert "/api/search/stream?[redacted]" in line


def test_path_without_query_is_unchanged():
    record = _record("/api/watches")
    api_module._AccessLogRedactor().filter(record)
    assert '"GET /api/watches HTTP/1.1" 200' in record.getMessage()


def test_filter_is_installed_on_uvicorn_access():
    filters = logging.getLogger("uvicorn.access").filters
    assert any(isinstance(f, api_module._AccessLogRedactor) for f in filters)


def test_httpx_request_urls_stay_out_of_logs():
    """httpx logs each request URL at INFO: Nominatim's ?q=<address>, Mapbox's
    access_token and APNs device tokens. The server keeps it at WARNING."""
    for name in ("httpx", "httpcore"):
        assert logging.getLogger(name).getEffectiveLevel() >= logging.WARNING
