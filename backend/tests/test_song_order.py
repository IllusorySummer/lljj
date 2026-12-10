from __future__ import annotations

from datetime import timedelta

from app.services.songs import NEW_DAYS, is_fresh, order_key
from app.util import now


def song(
    song_id: str,
    seq: int,
    *,
    new: str | None = None,
    pinned: str | None = None,
    hidden: bool = False,
) -> dict:
    return {
        "id": song_id,
        "seq": seq,
        "new_at": new,
        "pinned_at": pinned,
        "visible": not hidden,
    }

def order(songs: list[dict], moment) -> list[str]:
    return [s["id"] for s in sorted(songs, key=lambda s: order_key(s, moment))]

def test_new_ranks_above_pinned_and_plain() -> None:
    moment = now()
    fresh = (moment - timedelta(days=1)).isoformat()
    pin = (moment - timedelta(days=90)).isoformat()
    songs = [song("plain", 1), song("pin", 2, pinned=pin), song("new", 3, new=fresh)]
    assert order(songs, moment) == ["new", "pin", "plain"]

def test_new_songs_sort_newest_first() -> None:
    moment = now()
    songs = [
        song("older", 1, new=(moment - timedelta(days=10)).isoformat()),
        song("newest", 2, new=(moment - timedelta(hours=1)).isoformat()),
        song("middle", 3, new=(moment - timedelta(days=5)).isoformat()),
    ]
    assert order(songs, moment) == ["newest", "middle", "older"]

def test_pinned_songs_sort_newest_first() -> None:
    moment = now()
    songs = [
        song("early", 1, pinned=(moment - timedelta(days=30)).isoformat()),
        song("late", 2, pinned=(moment - timedelta(days=1)).isoformat()),
    ]
    assert order(songs, moment) == ["late", "early"]

def test_plain_songs_keep_their_stored_seq() -> None:
    moment = now()
    songs = [song("c", 3), song("a", 1), song("b", 2)]
    assert order(songs, moment) == ["a", "b", "c"]

def test_new_expires_after_the_window() -> None:
    moment = now()
    stale = (moment - timedelta(days=NEW_DAYS + 1)).isoformat()
    edge = (moment - timedelta(days=NEW_DAYS - 1)).isoformat()
    assert not is_fresh(song("stale", 1, new=stale), moment)
    assert is_fresh(song("edge", 2, new=edge), moment)

def test_expired_new_falls_back_to_pinned() -> None:
    moment = now()
    stale = (moment - timedelta(days=NEW_DAYS + 5)).isoformat()
    pin = (moment - timedelta(days=2)).isoformat()
    songs = [song("plain", 1), song("wasnew", 2, new=stale, pinned=pin)]
    assert order(songs, moment) == ["wasnew", "plain"]

def test_expired_new_without_pin_returns_to_plain_order() -> None:
    moment = now()
    stale = (moment - timedelta(days=NEW_DAYS + 5)).isoformat()
    songs = [song("a", 1), song("wasnew", 2, new=stale), song("b", 3)]
    assert order(songs, moment) == ["a", "wasnew", "b"]

def test_new_wins_over_pinned_while_fresh() -> None:
    moment = now()
    fresh = (moment - timedelta(days=1)).isoformat()
    pin = (moment - timedelta(days=1)).isoformat()
    bare_pin = song("onlypin", 1, pinned=pin)
    both = song("both", 2, new=fresh, pinned=pin)
    assert order([bare_pin, both], moment) == ["both", "onlypin"]

def test_hidden_songs_sort_last_even_when_new_or_pinned() -> None:
    moment = now()
    fresh = (moment - timedelta(days=1)).isoformat()
    pin = (moment - timedelta(days=1)).isoformat()
    songs = [
        song("hidden_new", 1, new=fresh, hidden=True),
        song("hidden_pin", 2, pinned=pin, hidden=True),
        song("visible_new", 3, new=fresh),
        song("visible_plain", 4),
    ]
    assert order(songs, moment) == [
        "visible_new",
        "visible_plain",
        "hidden_new",
        "hidden_pin",
    ]

def test_hiding_a_song_does_not_shift_the_others() -> None:
    moment = now()
    songs = [song("a", 1, hidden=True), song("b", 2), song("c", 3)]
    ordered = order(songs, moment)
    assert ordered == ["b", "c", "a"]
    assert {name: index for index, name in enumerate(ordered, start=1)}["b"] == 1

def test_invalid_timestamp_is_treated_as_absent() -> None:
    moment = now()
    broken = song("broken", 1, new="not-a-date")
    assert not is_fresh(broken, moment)
    assert order([broken, song("ok", 2)], moment) == ["broken", "ok"]
