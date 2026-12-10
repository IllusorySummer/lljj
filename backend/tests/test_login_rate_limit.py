from __future__ import annotations

import pytest
from starlette.requests import Request

from app.config import settings
from app.errors import RateLimited
from app.routers.auth import (
    _attempts,
    _check_rate_limit,
    _client_ip,
    _record_attempt,
)


def _request(client: tuple[str, int] | None, forwarded_for: str | None = None) -> Request:
    headers = [(b"x-forwarded-for", forwarded_for.encode())] if forwarded_for else []
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/auth/login",
            "headers": headers,
            "client": client,
        }
    )


def test_spoofed_forwarded_for_is_ignored() -> None:
    assert _client_ip(_request(("198.51.100.7", 1234), "203.0.113.9")) == "198.51.100.7"


def test_forwarded_for_chain_is_ignored() -> None:
    chain = "203.0.113.9, 198.51.100.7, 10.0.0.1"
    assert _client_ip(_request(("198.51.100.7", 1234), chain)) == "198.51.100.7"


def test_rotating_forwarded_for_yields_one_key() -> None:
    keys = {_client_ip(_request(("198.51.100.7", 1234), f"203.0.113.{i}")) for i in range(10)}
    assert keys == {"198.51.100.7"}


def test_missing_client_is_unknown() -> None:
    assert _client_ip(_request(None)) == "unknown"


def test_limit_still_triggers_under_rotating_forwarded_for() -> None:
    _attempts.clear()
    try:
        for i in range(settings.login_max_attempts):
            address = "203.0.113.%d" % i
            key = _client_ip(_request(("198.51.100.7", 1234), address))
            _check_rate_limit(key)
            _record_attempt(key)

        spoofed = _client_ip(_request(("198.51.100.7", 1234), "203.0.113.99"))
        with pytest.raises(RateLimited):
            _check_rate_limit(spoofed)
    finally:
        _attempts.clear()
