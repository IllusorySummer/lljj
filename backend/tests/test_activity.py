from __future__ import annotations

from pathlib import Path

import httpx
import pytest

from app.errors import Invalid, UpstreamUnavailable
from app.models.activity import ActivityUpdate
from app.models.settings import SiteSettings
from app.models.user import User
from app.services import activity as activity_service
from app.services import settings as settings_service
from app.util import now_iso

REAL_ASYNC_CLIENT = activity_service.httpx.AsyncClient


@pytest.fixture
def actor() -> User:
    return User(
        id="u_activitytest",
        nickname="活动测试",
        role="system_admin",
        key="jz_activitytest",
        created_at=now_iso(),
    )


@pytest.fixture
def assets(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(settings_service.paths, "assets_dir", lambda: tmp_path)
    return tmp_path


def opus_payload(opus_id: str = "123") -> dict:
    return {
        "code": 0,
        "data": {
            "item": {
                "id_str": opus_id,
                "basic": {"title": "动态"},
                "modules": [
                    {"module_title": {"text": "活动标题"}},
                    {
                        "module_content": {
                            "paragraphs": [
                                {
                                    "para_type": 1,
                                    "text": {
                                        "nodes": [
                                            {"word": {"words": "第一行\n\n第二行"}},
                                        ]
                                    },
                                },
                                {
                                    "para_type": 2,
                                    "pic": {
                                        "pics": [
                                            {"url": "http://i0.hdslb.com/bfs/one.png", "width": 100, "height": 200},
                                            {"url": "http://i0.hdslb.com/bfs/two.png", "width": 300, "height": 300},
                                        ]
                                    },
                                },
                            ]
                        }
                    },
                ],
            }
        },
    }


def mock_bilibili(monkeypatch: pytest.MonkeyPatch, *, fail_images: bool = False) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "api.bilibili.com":
            return httpx.Response(200, json=opus_payload(request.url.params["id"]))
        if request.url.host == "i0.hdslb.com":
            if fail_images:
                return httpx.Response(503)
            return httpx.Response(
                200,
                content=("image:" + request.url.path).encode(),
                headers={"content-type": "image/png"},
            )
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    original = REAL_ASYNC_CLIENT
    monkeypatch.setattr(
        activity_service.httpx,
        "AsyncClient",
        lambda **kwargs: original(transport=transport),
    )


def test_activity_defaults_to_disabled() -> None:
    doc = SiteSettings()

    assert doc.activity.enabled is False
    assert doc.activity.button_text == "查看活动"
    assert doc.activity.show_delay_seconds == 3
    assert doc.activity.restore_filter_on_open is True
    assert settings_service.public_payload(doc, revision=1)["activity"]["content"] is None


def test_opus_link_accepts_common_forms_and_rejects_other_links() -> None:
    assert activity_service.parse_opus_link("www.bilibili.com/opus/123?spm=1") == (
        "https://www.bilibili.com/opus/123?spm=1",
        "123",
    )
    assert activity_service.parse_opus_link("https://t.bilibili.com/456")[1] == "456"

    with pytest.raises(Invalid):
        activity_service.parse_opus_link("https://example.com/opus/123")
    with pytest.raises(Invalid):
        activity_service.parse_opus_link("https://www.bilibili.com/video/BV123")


@pytest.mark.asyncio
async def test_fetch_activity_stores_text_and_all_images(assets: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    mock_bilibili(monkeypatch)

    content = await activity_service.fetch_content("https://www.bilibili.com/opus/123")

    assert content.title == "活动标题"
    assert content.body == "第一行\n\n第二行"
    assert len(content.images) == 2
    assert [image.width for image in content.images] == [100, 300]
    for image in content.images:
        assert image.filename.startswith("activity-")
        assert image.thumb_filename.startswith("activity-")
        assert (assets / image.filename).is_file()
        assert (assets / image.thumb_filename).is_file()


@pytest.mark.asyncio
async def test_activity_update_saves_config_and_cleans_up(assets: Path, actor: User, monkeypatch: pytest.MonkeyPatch) -> None:
    mock_bilibili(monkeypatch)

    result = await activity_service.update(
        actor,
        ActivityUpdate(
            enabled=True,
            button_text="生日活动",
            show_delay_seconds=0,
            restore_filter_on_open=False,
            link="https://www.bilibili.com/opus/123?spm_id_from=333",
        ),
    )

    assert result.enabled is True
    assert result.button_text == "生日活动"
    assert result.show_delay_seconds == 0
    assert result.restore_filter_on_open is False
    assert result.link == "https://www.bilibili.com/opus/123?spm_id_from=333"
    assert len(result.content.images) == 2
    public = settings_service.public_payload(settings_service.get(), revision=1)["activity"]
    assert public["enabled"] is True
    assert public["content"]["title"] == "活动标题"

    disabled = await activity_service.update(actor, ActivityUpdate(enabled=False))
    assert disabled.content is not None
    assert settings_service.public_payload(settings_service.get(), revision=1)["activity"]["content"] is None

    await activity_service.update(actor, ActivityUpdate(link=""))
    assert settings_service.get().activity.content is None
    assert not any(
        (assets / filename).exists()
        for image in result.content.images
        for filename in (image.filename, image.thumb_filename)
    )


@pytest.mark.asyncio
async def test_failed_refresh_preserves_existing_activity(assets: Path, actor: User, monkeypatch: pytest.MonkeyPatch) -> None:
    mock_bilibili(monkeypatch)
    original = await activity_service.update(
        actor,
        ActivityUpdate(enabled=True, link="https://www.bilibili.com/opus/123"),
    )
    mock_bilibili(monkeypatch, fail_images=True)

    with pytest.raises(UpstreamUnavailable):
        await activity_service.update(actor, ActivityUpdate(link="https://www.bilibili.com/opus/456", refresh=True))

    current = settings_service.get().activity
    assert current.link == original.link
    assert current.content.title == "活动标题"
    assert all((assets / image.filename).is_file() for image in original.content.images)
