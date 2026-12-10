from __future__ import annotations

from datetime import timedelta

from app.services import sessions
from app.services import settings as settings_service
from app.services.songs import RECENT_DAYS, _count_recent
from app.util import now


def _song(added_at: str | None) -> dict:
    return {"id": "s_x", "added_at": added_at}


def test_counts_only_songs_with_added_at() -> None:
    songs = [_song(None), _song(""), _song(now().isoformat())]
    assert _count_recent(songs, RECENT_DAYS) == 1

def test_boundary_is_inside_the_window() -> None:
    inside = now() - timedelta(days=RECENT_DAYS - 1)
    outside = now() - timedelta(days=RECENT_DAYS + 1)
    songs = [_song(inside.isoformat()), _song(outside.isoformat())]
    assert _count_recent(songs, RECENT_DAYS) == 1

def test_broken_timestamp_is_skipped() -> None:
    songs = [_song("not-a-date"), _song(now().isoformat())]
    assert _count_recent(songs, RECENT_DAYS) == 1

def test_empty_list_is_zero() -> None:
    assert _count_recent([], RECENT_DAYS) == 0

def test_remember_ttl_matches_config() -> None:
    assert sessions._ttl_days(True) == settings_service.get().backend.remember_ttl_days
    assert sessions._ttl_days(False) == settings_service.get().backend.session_ttl_days

def test_remember_ttl_is_thirty_days() -> None:
    assert sessions._ttl_days(True) == 30
