from __future__ import annotations

from app.services import settings as settings_service
from app.services.sessions import _cap_per_user, _ttl_days


def _session(user_id: str, created_at: str) -> dict:
    return {"user_id": user_id, "created_at": created_at, "token_hash": created_at}


def test_cap_keeps_only_the_newest_per_user() -> None:
    sessions = [_session("u_a", f"2026-01-01T00:00:{i:02d}+00:00") for i in range(30)]
    sessions.append(_session("u_b", "2026-01-01T00:00:00+00:00"))
    _cap_per_user(sessions, "u_a")

    mine = [s for s in sessions if s["user_id"] == "u_a"]
    assert len(mine) == settings_service.get().backend.max_sessions_per_user
    assert mine[-1]["created_at"] == "2026-01-01T00:00:29+00:00"
    assert [s for s in sessions if s["user_id"] == "u_b"] == [
        _session("u_b", "2026-01-01T00:00:00+00:00")
    ]


def test_cap_does_nothing_below_the_limit() -> None:
    sessions = [_session("u_a", f"2026-01-01T00:00:0{i}+00:00") for i in range(3)]
    _cap_per_user(sessions, "u_a")
    assert len(sessions) == 3


def test_remember_uses_the_longer_ttl() -> None:
    assert _ttl_days(True) == settings_service.get().backend.remember_ttl_days
    assert _ttl_days(False) == settings_service.get().backend.session_ttl_days
