from __future__ import annotations

import asyncio
import json
from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from app.errors import Invalid, UpstreamUnavailable
from app.services import bilibili, settings as settings_service
from app.storage import paths
from app.storage.jsonstore import atomic_write_json
from app.util import now, now_iso

FIXTURES = Path(__file__).resolve().parent / "fixtures"
BV = "BV1irbN6DEYs"
LINK = f"https://www.bilibili.com/video/{BV}"

INFO = {
    "title": "想要上演一出疯狂的独角戏",
    "date": "2026-09-07",
    "duration": 213,
    "cover_url": "https://i2.hdslb.com/bfs/archive/cover.jpg",
    "avatar_url": "https://i1.hdslb.com/bfs/face/avatar.jpg",
    "owner": "四时小路Komichi",
}


@pytest.fixture(autouse=True)
def clean() -> Iterator[None]:
    _purge()
    yield
    _purge()

@pytest.fixture
def assets(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "dist"
    directory.mkdir()
    monkeypatch.setattr(settings_service.paths, "assets_dir", lambda: directory)
    return directory

def _purge() -> None:
    bilibili._memory.clear()
    directory = paths.bilibili_cache_dir()
    if directory.is_dir():
        for path in directory.glob("*.json"):
            path.unlink(missing_ok=True)

def _write_entry(bvid: str = BV, **fields) -> dict:
    entry = {
        "bvid": bvid,
        "fetched_at": now_iso(),
        "title": "缓存标题",
        "date": "2026-09-07",
        "duration": 213,
        "owner": "四时小路Komichi",
        "cover_url": INFO["cover_url"],
        "avatar_url": INFO["avatar_url"],
        "cover_file": "",
        "avatar_file": "",
    }
    entry.update(fields)
    atomic_write_json(paths.bilibili_cache_file(bvid), entry)
    return entry

def _fake_view(monkeypatch: pytest.MonkeyPatch, info: dict | None = None) -> list[str]:
    seen: list[str] = []

    async def fetch(bvid: str) -> dict:
        seen.append(bvid)
        return {**INFO, **(info or {})}

    monkeypatch.setattr(bilibili, "_fetch_view", fetch)
    return seen

def _fake_images(assets: Path, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    seen: list[str] = []

    async def download(url: object) -> str | None:
        if not url:
            return None
        seen.append(str(url))
        return settings_service.store_image(f"bytes:{url}".encode(), ".jpg")

    monkeypatch.setattr(bilibili, "_download_image", download)
    return seen

def _no_network(monkeypatch: pytest.MonkeyPatch) -> None:
    async def boom(bvid: str) -> dict:
        raise AssertionError("这条路径不该联网")

    monkeypatch.setattr(bilibili, "_fetch_view", boom)


class _FakeResponse:
    def __init__(self, location: str | None) -> None:
        self.headers = {"location": location} if location else {}

class _FakeClient:
    locations: list[str | None] = []

    def __init__(self, *args, **kwargs) -> None:
        self._queue = list(type(self).locations)

    async def __aenter__(self) -> _FakeClient:
        return self

    async def __aexit__(self, *args) -> bool:
        return False

    async def get(self, url: str, **kwargs) -> _FakeResponse:
        location = self._queue.pop(0) if self._queue else None
        return _FakeResponse(location)


def test_full_link_yields_the_bvid() -> None:
    assert bilibili.parse_bvid(LINK) == BV

def test_link_with_query_keeps_the_bvid_clean() -> None:
    assert bilibili.parse_bvid(f"{LINK}/?spm_id_from=333.999&t=1.2") == BV

def test_mobile_and_bare_forms_are_accepted() -> None:
    assert bilibili.parse_bvid(f"https://m.bilibili.com/video/{BV}") == BV
    assert bilibili.parse_bvid(BV) == BV

def test_foreign_hosts_are_rejected() -> None:
    assert bilibili.parse_bvid(f"https://evil.com/video/{BV}") is None
    assert bilibili.parse_bvid(f"https://bilibili.com.evil.com/video/{BV}") is None

def test_short_links_and_garbage_are_rejected() -> None:
    assert bilibili.parse_bvid("https://b23.tv/abc123") is None
    assert bilibili.parse_bvid("随便一段话") is None
    assert bilibili.parse_bvid("") is None
    assert bilibili.parse_bvid(f"{LINK}XXXX") is None

def test_short_link_is_normalised_to_https() -> None:
    assert bilibili.short_link("https://b23.tv/abc123") == "https://b23.tv/abc123"
    assert bilibili.short_link("b23.tv/abc123") == "https://b23.tv/abc123"

def test_profile_link_accepts_space_and_live_pages() -> None:
    assert bilibili._profile_link("https://space.bilibili.com/3546912221301376") == (
        "uid",
        "3546912221301376",
    )
    assert bilibili._profile_link("https://live.bilibili.com/1880050526") == (
        "room",
        "1880050526",
    )

def test_profile_link_rejects_untrusted_urls() -> None:
    with pytest.raises(Invalid):
        bilibili._profile_link("https://space.bilibili.com.evil.com/3546912221301376")
    with pytest.raises(Invalid):
        bilibili._profile_link("https://live.bilibili.com/not-a-room")

class _ProfileResponse:
    def __init__(self, body: dict | None = None, content: bytes = b"", headers: dict | None = None) -> None:
        self._body = body
        self.content = content
        self.headers = headers or {}

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict:
        return self._body

class _ProfileClient:
    responses: list[_ProfileResponse] = []

    def __init__(self, *args, **kwargs) -> None:
        self._responses = list(type(self).responses)

    async def __aenter__(self) -> _ProfileClient:
        return self

    async def __aexit__(self, *args) -> bool:
        return False

    async def get(self, url: str, **kwargs) -> _ProfileResponse:
        return self._responses.pop(0)

def test_import_profile_from_space_link(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bilibili.httpx, "AsyncClient", _ProfileClient)
    _ProfileClient.responses = [
        _ProfileResponse({"code": 0, "data": {"roomid": 1880050526}}),
        _ProfileResponse({
            "code": 0,
            "data": {"card": {
                "mid": "3546912221301376",
                "name": "示例主播",
                "face": "https://i1.hdslb.com/bfs/face/avatar.jpg",
            }},
        }),
        _ProfileResponse(content=b"avatar", headers={"content-type": "image/jpeg"}),
    ]

    result = asyncio.run(
        bilibili.import_profile_from_link("https://space.bilibili.com/3546912221301376")
    )

    assert result["name"] == "示例主播"
    assert result["uid"] == "3546912221301376"
    assert result["room_id"] == "1880050526"
    assert result["title"] == "示例主播的歌单"
    assert result["avatar"].startswith("avatar-")
    assert (assets / result["avatar"]).read_bytes() == b"avatar"

def test_import_profile_from_live_link_resolves_uid(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bilibili.httpx, "AsyncClient", _ProfileClient)
    _ProfileClient.responses = [
        _ProfileResponse({"code": 0, "data": {"uid": 3546912221301376, "room_id": 1880050526}}),
        _ProfileResponse({
            "code": 0,
            "data": {"card": {
                "mid": "3546912221301376",
                "name": "示例主播",
                "face": "https://i1.hdslb.com/bfs/face/avatar.jpg",
            }},
        }),
        _ProfileResponse(content=b"avatar", headers={"content-type": "image/jpeg"}),
    ]

    result = asyncio.run(
        bilibili.import_profile_from_link("https://live.bilibili.com/1880050526")
    )

    assert result["uid"] == "3546912221301376"
    assert result["room_id"] == "1880050526"

def test_short_link_rejects_normal_pages() -> None:
    assert bilibili.short_link(LINK) is None
    assert bilibili.short_link("https://evil.com/abc") is None

def test_image_urls_are_forced_to_https() -> None:
    assert bilibili.normalize_image_url("http://i2.hdslb.com/x.jpg") == "https://i2.hdslb.com/x.jpg"
    assert bilibili.normalize_image_url("//i1.hdslb.com/y.jpg") == "https://i1.hdslb.com/y.jpg"

def test_foreign_and_unsafe_image_urls_are_rejected() -> None:
    assert bilibili.normalize_image_url("https://127.0.0.1/x.jpg") is None
    assert bilibili.normalize_image_url("https://i2.hdslb.com.evil.com/x.jpg") is None
    assert bilibili.normalize_image_url("javascript:alert(1)") is None
    assert bilibili.normalize_image_url("") is None

def test_content_type_beats_a_lying_url_suffix() -> None:
    assert bilibili.image_suffix("image/jpeg; charset=utf-8", f"{INFO['cover_url']}@140w_140h_1c.webp") == ".jpg"
    assert bilibili.image_suffix("image/png", "https://i2.hdslb.com/x.jpg") == ".png"

def test_url_suffix_is_the_fallback() -> None:
    assert bilibili.image_suffix("", "https://i2.hdslb.com/x.png") == ".png"
    assert bilibili.image_suffix("", "https://i2.hdslb.com/x.jpeg") == ".jpg"
    assert bilibili.image_suffix("image/gif", "https://i2.hdslb.com/x.gif") is None

def test_dates_are_read_in_beijing_time() -> None:
    late = datetime(2026, 9, 7, 23, 50, tzinfo=timezone.utc)

    assert bilibili.format_date(int(late.timestamp())) == "2026-09-08", "跨过 UTC 午夜要算作北京的次日"

def test_bad_dates_fall_back_to_empty() -> None:
    assert bilibili.format_date(0) == ""
    assert bilibili.format_date(None) == ""
    assert bilibili.format_date("abc") == ""
    assert bilibili.format_date(10**18) == ""

def test_real_response_is_parsed() -> None:
    body = json.loads((FIXTURES / "bilibili_view.json").read_text(encoding="utf-8"))

    info = bilibili.parse_view(body)

    assert info["title"] == "想要上演一出疯狂的独角戏 | 「大女優さん / いよわ」【四时小路】"
    assert info["date"] == "2026-09-07"
    assert info["duration"] == 213
    assert info["cover_url"] == "https://i2.hdslb.com/bfs/archive/8806686a525a2384577105203c614960c641358d.jpg"
    assert info["avatar_url"] == "https://i1.hdslb.com/bfs/face/684639af2e074b39e0f5c979e5665dbad14f8961.jpg"
    assert info["owner"] == "四时小路Komichi"

def test_error_codes_become_invalid() -> None:
    with pytest.raises(Invalid):
        bilibili.parse_view({"code": -404, "message": "啥都木有"})
    with pytest.raises(Invalid):
        bilibili.parse_view({"code": 0, "data": "nope"})
    with pytest.raises(Invalid):
        bilibili.parse_view("nope")

def test_missing_owner_and_pic_are_tolerated() -> None:
    info = bilibili.parse_view({"code": 0, "data": {"title": "没有头图的稿子", "duration": 9}})

    assert info["cover_url"] is None
    assert info["avatar_url"] is None
    assert info["owner"] == ""
    assert info["date"] == ""

def test_cached_view_reads_what_was_written() -> None:
    _write_entry(title="落盘标题")

    assert bilibili.cached_view(BV)["title"] == "落盘标题"

def test_cached_view_of_a_missing_entry_is_none() -> None:
    assert bilibili.cached_view(BV) is None

def test_freshness_follows_the_configured_ttl() -> None:
    fresh = _write_entry(fetched_at=(now() - timedelta(hours=23)).isoformat())
    stale = {"fetched_at": (now() - timedelta(days=2)).isoformat()}

    assert bilibili.is_fresh(fresh)
    assert not bilibili.is_fresh(stale)
    assert not bilibili.is_fresh({"fetched_at": ""})
    assert not bilibili.is_fresh({"fetched_at": "not-a-date"})

def test_resolve_fills_every_field(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_images(assets, monkeypatch)
    _fake_view(monkeypatch)

    result = asyncio.run(bilibili.resolve(LINK))

    assert result["url"] == LINK
    assert result["title"] == INFO["title"]
    assert result["date"] == INFO["date"]
    assert result["duration"] == 213
    assert result["owner"] == INFO["owner"]
    assert result["cached"] is False
    assert result["warnings"] == []
    assert (assets / result["cover"]).is_file()
    assert (assets / result["avatar"]).is_file()

def test_resolve_accepts_a_short_link(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_images(assets, monkeypatch)
    seen = _fake_view(monkeypatch)

    async def follow(url: str) -> str:
        return f"{LINK}?spm_id_from=333.999"

    monkeypatch.setattr(bilibili, "_follow_short", follow)

    result = asyncio.run(bilibili.resolve("https://b23.tv/abc123"))

    assert seen == [BV]
    assert result["url"] == LINK, "回填的必须是规范化后的完整链接"

def test_second_call_is_served_from_cache(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_images(assets, monkeypatch)
    seen = _fake_view(monkeypatch)

    first = asyncio.run(bilibili.resolve(LINK))
    second = asyncio.run(bilibili.resolve(LINK))

    assert first["cached"] is False
    assert second["cached"] is True
    assert seen == [BV], "一天之内不该重复请求 B 站"
    assert second["cover"] == first["cover"]

def test_force_refetches_through_a_fresh_cache(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_images(assets, monkeypatch)
    seen = _fake_view(monkeypatch)

    asyncio.run(bilibili.resolve(LINK))
    forced = asyncio.run(bilibili.resolve(LINK, force=True))

    assert forced["cached"] is False
    assert len(seen) == 2

def test_fresh_cache_with_local_images_skips_the_network(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cover = settings_service.store_image(b"still-here", ".jpg")
    avatar = settings_service.store_image(b"still-here-too", ".jpg")
    _write_entry(cover_file=cover, avatar_file=avatar)
    _no_network(monkeypatch)

    result = asyncio.run(bilibili.resolve(LINK))

    assert result["cached"] is True
    assert result["cover"] == cover
    assert result["avatar"] == avatar

def test_cache_hit_redownloads_images_deleted_from_disk(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _write_entry(cover_file="egg-000000000000.jpg", avatar_file="egg-111111111111.jpg")
    calls = _fake_images(assets, monkeypatch)
    _no_network(monkeypatch)

    result = asyncio.run(bilibili.resolve(LINK))

    assert result["cached"] is True, "只是补图，不算重新抓取"
    assert calls == [INFO["cover_url"], INFO["avatar_url"]]
    assert (assets / result["cover"]).is_file()
    assert (assets / result["avatar"]).is_file()

def test_failed_fetch_falls_back_to_a_stale_entry(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    stale = _write_entry(fetched_at=(now() - timedelta(days=3)).isoformat())

    async def boom(bvid: str) -> dict:
        raise UpstreamUnavailable("B 站挂了")

    monkeypatch.setattr(bilibili, "_fetch_view", boom)

    result = asyncio.run(bilibili.resolve(LINK))

    assert result["cached"] is True
    assert result["title"] == "缓存标题"
    assert bilibili.cached_view(BV)["fetched_at"] == stale["fetched_at"], "回退不该刷新抓取时间"

def test_failed_fetch_without_cache_raises(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    async def boom(bvid: str) -> dict:
        raise UpstreamUnavailable("B 站挂了")

    monkeypatch.setattr(bilibili, "_fetch_view", boom)

    with pytest.raises(UpstreamUnavailable):
        asyncio.run(bilibili.resolve(LINK))

def test_image_failure_degrades_with_warnings(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    async def stubborn(url: object) -> str | None:
        return None

    monkeypatch.setattr(bilibili, "_download_image", stubborn)
    _fake_view(monkeypatch)

    result = asyncio.run(bilibili.resolve(LINK))

    assert result["cover"] == ""
    assert result["avatar"] == ""
    assert len(result["warnings"]) == 2
    assert result["title"] == INFO["title"], "丢一张图不该把标题也丢了"

def test_resolve_writes_a_cache_file(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_images(assets, monkeypatch)
    _fake_view(monkeypatch)

    asyncio.run(bilibili.resolve(LINK))

    saved = json.loads(paths.bilibili_cache_file(BV).read_text(encoding="utf-8"))
    assert saved["bvid"] == BV
    assert saved["fetched_at"]
    assert saved["cover_file"].startswith("egg-")
    assert settings_service.is_allowed_asset(saved["cover_file"]), "抓下来的图要能过 /static/ 白名单"

def test_unparsable_links_are_rejected_without_network(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _no_network(monkeypatch)

    with pytest.raises(Invalid):
        asyncio.run(bilibili.resolve("随便一段话"))
    with pytest.raises(Invalid):
        asyncio.run(bilibili.resolve("https://evil.com/video/BV1irbN6DEYs"))

def test_short_link_redirects_to_bilibili(monkeypatch: pytest.MonkeyPatch) -> None:
    class Client(_FakeClient):
        locations = [f"{LINK}?spm_id_from=333.999", None]

    monkeypatch.setattr(bilibili.httpx, "AsyncClient", Client)

    assert asyncio.run(bilibili._follow_short("https://b23.tv/abc123")) == Client.locations[0]

def test_short_link_may_not_hop_off_site(monkeypatch: pytest.MonkeyPatch) -> None:
    class Client(_FakeClient):
        locations = [f"http://127.0.0.1/video/{BV}", None]

    monkeypatch.setattr(bilibili.httpx, "AsyncClient", Client)

    with pytest.raises(Invalid):
        asyncio.run(bilibili._follow_short("https://b23.tv/abc123"))

def test_short_link_hopping_too_many_times_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    class Client(_FakeClient):
        locations = [f"{LINK}?p={index}" for index in range(9)]

    monkeypatch.setattr(bilibili.httpx, "AsyncClient", Client)

    with pytest.raises(Invalid):
        asyncio.run(bilibili._follow_short("https://b23.tv/abc123"))
