from __future__ import annotations

from datetime import datetime, timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.models.song import Song
from app.routers import public
from app.services import songs
from app.storage.seeds import settings_store, songs_store
from app.util import now, now_iso


def _clear_public_cache() -> None:
    with songs._cache_lock:
        songs._public_cache.update(revision=None, expires_at=None, payload=None)


@pytest.fixture(autouse=True)
def reset_public_cache():
    _clear_public_cache()
    yield
    _clear_public_cache()


def _seed(song_id: str, name: str, new_at: str, seq: int) -> None:
    stamp = now_iso()
    record = Song(
        id=song_id,
        seq=seq,
        name=name,
        singer="测试歌手",
        new_at=new_at,
        created_at=stamp,
        updated_at=stamp,
    ).model_dump(mode="json")
    songs_store.update(lambda doc: doc["songs"].append(record) or doc)


def _at(monkeypatch: pytest.MonkeyPatch, value: str) -> None:
    moment = datetime.fromisoformat(value)
    monkeypatch.setattr(songs, "now", lambda: moment)
    monkeypatch.setattr(songs, "now_iso", lambda: moment.isoformat())


def _new_flags(payload: dict) -> dict[str, bool]:
    return {song["id"]: song["is_new"] for song in payload["songs"]}


def test_public_cache_refreshes_at_each_new_expiry(monkeypatch: pytest.MonkeyPatch) -> None:
    _seed("early", "较早到期", "2026-10-08T14:00:00+00:00", 1)
    _seed("late", "较晚到期", "2026-10-08T15:00:00+00:00", 2)
    revision = songs_store.snapshot()["revision"]

    _at(monkeypatch, "2026-10-28T13:59:00+00:00")
    payload, _ = songs.public_payload()
    assert _new_flags(payload) == {"late": True, "early": True}

    _at(monkeypatch, "2026-10-28T14:00:00+00:00")
    payload, current_revision = songs.public_payload()
    assert _new_flags(payload) == {"late": True, "early": False}
    assert current_revision == revision
    assert {song.id: song.is_new for song in songs.list_admin()} == {
        "late": True,
        "early": False,
    }

    _at(monkeypatch, "2026-10-28T15:00:00+00:00")
    payload, current_revision = songs.public_payload()
    assert _new_flags(payload) == {"late": False, "early": False}
    assert current_revision == revision


def test_songs_etag_changes_when_new_expires(monkeypatch: pytest.MonkeyPatch) -> None:
    _seed("expiring", "即将到期", "2026-10-08T14:00:00+00:00", 1)
    app = FastAPI()
    app.include_router(public.router)
    client = TestClient(app)

    _at(monkeypatch, "2026-10-28T13:59:00+00:00")
    first = client.get("/api/songs")
    assert first.status_code == 200
    assert first.json()["songs"][0]["is_new"] is True

    _at(monkeypatch, "2026-10-28T14:00:00+00:00")
    second = client.get("/api/songs", headers={"If-None-Match": first.headers["ETag"]})
    assert second.status_code == 200
    assert second.json()["songs"][0]["is_new"] is False
    assert second.headers["ETag"] != first.headers["ETag"]

    revalidated = client.get("/api/songs", headers={"If-None-Match": second.headers["ETag"]})
    assert revalidated.status_code == 304


def test_new_days_setting_invalidates_public_cache() -> None:
    _seed("configurable", "可配置", (now() - timedelta(days=2)).isoformat(), 1)
    app = FastAPI()
    app.include_router(public.router)
    client = TestClient(app)
    first = client.get("/api/songs")
    assert first.json()["songs"][0]["is_new"] is True

    def shorten(current: dict) -> None:
        current["songlist"]["new_days"] = 1

    settings_store.update(shorten)

    second = client.get("/api/songs")
    assert second.json()["songs"][0]["is_new"] is False


def test_public_song_includes_optional_bilibili_remark_icon() -> None:
    _seed("remark-icon", "备注图标", "2026-10-08T14:00:00+00:00", 1)
    url = "https://www.bilibili.com/video/BV1xx411c7XX"

    def configure(doc: dict) -> None:
        doc["songs"][0]["remark"] = "文字备注"
        doc["songs"][0]["remark_icon"] = {"kind": "bilibili", "url": url}

    songs_store.update(configure)
    payload, _ = songs.public_payload()

    assert payload["songs"][0]["remark"] == "文字备注"
    assert payload["songs"][0]["remark_icon"] == {"kind": "bilibili", "url": url}
