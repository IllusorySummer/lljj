from __future__ import annotations

from datetime import timedelta

import pytest

from app.models.song import SongCreate, SongUpdate
from app.models.user import User
from app.services import songs
from app.storage.seeds import songs_store
from app.util import now, now_iso


@pytest.fixture
def actor() -> User:
    return User(
        id="u_marktest",
        nickname="标记测试",
        role="system_admin",
        key="jz_marktest",
        created_at=now_iso(),
    )

def seed(song_id: str, *, new_at: str | None = None, pinned_at: str | None = None) -> str:
    stamp = now_iso()
    record = {
        "id": song_id,
        "seq": 1,
        "name": "测试曲目",
        "singer": "测试歌手",
        "language": "国语",
        "style": "流行",
        "pay": None,
        "guard": 0,
        "remark": None,
        "video": None,
        "first": "C",
        "visible": True,
        "origin": "manual",
        "upstream_id": None,
        "upstream_raw": None,
        "pinned_at": pinned_at,
        "new_at": new_at,
        "rev": 1,
        "created_at": stamp,
        "added_at": stamp,
        "updated_at": stamp,
        "updated_by": None,
    }
    songs_store.update(lambda doc: doc["songs"].append(record) or doc)
    return song_id

def save(actor: User, song_id: str, **fields: object):
    return songs.update(
        actor, song_id, SongUpdate(rev=songs.locate(song_id).rev, **fields)
    )

def test_marking_new_stamps_now(actor: User) -> None:
    song_id = seed("s_a")
    assert songs.locate(song_id).new_at is None
    assert save(actor, song_id, is_new=True).new_at is not None

def test_cancelling_clears_and_marking_again_restamps(actor: User) -> None:
    first = (now() - timedelta(days=20)).replace(microsecond=0).isoformat()
    song_id = seed("s_b", new_at=first)

    save(actor, song_id, is_new=False)
    assert songs.locate(song_id).new_at is None

    save(actor, song_id, is_new=True)
    assert songs.locate(song_id).new_at > first

def test_untouched_new_survives_an_unrelated_save(actor: User) -> None:
    seeded = (now() - timedelta(days=2)).replace(microsecond=0).isoformat()
    song_id = seed("s_c", new_at=seeded)

    save(actor, song_id, name="改了名字", singer="改了歌手", is_new=True)

    located = songs.locate(song_id)
    assert located.new_at == seeded
    assert located.name == "改了名字"

def test_saving_without_the_is_new_key_leaves_the_stamp_alone(actor: User) -> None:
    seeded = (now() - timedelta(days=2)).replace(microsecond=0).isoformat()
    song_id = seed("s_d", new_at=seeded)

    save(actor, song_id, name="只改歌名")

    assert songs.locate(song_id).new_at == seeded

def test_expired_new_is_cleared_when_the_box_shows_unchecked(actor: User) -> None:
    stale = (now() - timedelta(days=songs.NEW_DAYS + 5)).replace(microsecond=0).isoformat()
    song_id = seed("s_e", new_at=stale)

    located = songs.locate(song_id)
    assert located.is_new is False
    assert located.new_at == stale

    save(actor, song_id, is_new=located.is_new)

    assert songs.locate(song_id).new_at is None

def test_pinned_and_new_are_independent(actor: User) -> None:
    song_id = seed("s_f")
    save(actor, song_id, is_new=True, pinned=True)
    both = songs.locate(song_id)
    assert both.is_new and both.pinned

    save(actor, song_id, pinned=False)
    assert songs.locate(song_id).new_at is not None
    assert songs.locate(song_id).pinned is False

def test_create_marks_new_and_optional_pin(actor: User) -> None:
    created = songs.create(actor, SongCreate(name="新歌", singer="歌手"))
    assert songs.locate(created.id).new_at is not None
    assert songs.locate(created.id).pinned_at is None

    pinned = songs.create(actor, SongCreate(name="新歌二", singer="歌手", pinned=True))
    assert songs.locate(pinned.id).pinned_at is not None

def test_remark_icon_can_be_configured_and_removed(actor: User) -> None:
    song_id = seed("s_remark_icon")
    url = "https://www.bilibili.com/video/BV1xx411c7XX"

    saved = save(actor, song_id, remark="文字备注", remark_icon={"kind": "bilibili", "url": url})

    assert saved.remark == "文字备注"
    assert saved.remark_icon is not None
    assert saved.remark_icon.kind == "bilibili"
    assert saved.remark_icon.url == url

    cleared = save(actor, song_id, remark_icon=None)
    assert cleared.remark == "文字备注"
    assert cleared.remark_icon is None

@pytest.mark.parametrize("url", ["", "javascript:alert(1)", "/video/BV1xx411c7XX"])
def test_remark_icon_rejects_unsafe_or_relative_urls(url: str) -> None:
    with pytest.raises(ValueError, match="HTTP"):
        SongCreate(name="测试", remark_icon={"kind": "bilibili", "url": url})
