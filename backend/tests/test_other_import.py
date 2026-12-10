from __future__ import annotations

import json
from collections.abc import Iterator
from types import SimpleNamespace

import pytest

from app.errors import Invalid, StaleSnapshot, UpstreamUnavailable
from app.models.other_import import OtherImportConfig, OtherImportSong, OtherImportSongBatch
from app.models.song import Song
from app.models.sync import SyncApplyRequest
from app.models.user import User
from app.services import other_import
from app.storage import paths
from app.storage.jsonstore import atomic_write_json
from app.storage.seeds import other_import_store, songs_store
from app.util import now_iso


@pytest.fixture
def actor() -> User:
    return User(
        id="u_other_admin",
        nickname="其它导入测试",
        role="system_admin",
        key="jz_other_test",
        created_at=now_iso(),
    )


@pytest.fixture
def manager() -> User:
    return User(
        id="u_other_manager",
        nickname="其它导入协管",
        role="manager",
        key="jz_other_manager",
        created_at=now_iso(),
    )


@pytest.fixture(autouse=True)
def clean() -> Iterator[None]:
    def reset(doc: dict) -> dict:
        doc.clear()
        doc.update(
            {
                "schema_version": 1,
                "url": "https://example.com",
                "ai_base_url": "https://ai.example.com/v1",
                "ai_api_key": "saved-secret",
                "ai_model": "test-model",
                "prompt": "",
            }
        )
        return doc

    other_import_store.update(reset)
    paths.other_import_snapshot_file().unlink(missing_ok=True)
    yield
    paths.other_import_snapshot_file().unlink(missing_ok=True)


def config(**changes) -> OtherImportConfig:
    values = {
        "url": "https://example.com",
        "ai_base_url": "https://ai.example.com/v1",
        "ai_api_key": "saved-secret",
        "ai_model": "test-model",
        "prompt": "",
    }
    values.update(changes)
    return OtherImportConfig.model_validate(values)


def seed_local(name: str = "旧歌", singer: str = "歌手") -> dict:
    stamp = now_iso()
    record = Song(
        id="s_local",
        seq=1,
        name=name,
        singer=singer,
        language="国语",
        style="流行",
        created_at=stamp,
        updated_at=stamp,
    ).model_dump(mode="json")
    songs_store.update(lambda doc: doc.update(songs=[record]) or doc)
    return record


def test_default_prompt_is_generic_and_key_is_masked(manager: User) -> None:
    result = other_import.config(manager)

    assert result["ai_api_key"] == "***"
    assert "任意歌单网站" in result["prompt"]
    assert "不要猜测或补造" in result["prompt"]
    assert "不要猜测或补造歌曲信息" not in result["prompt"]


def test_save_config_preserves_masked_key(manager: User) -> None:
    result = other_import.save_config(manager, config(ai_api_key="***"))

    assert other_import_store.snapshot()["ai_api_key"] == "saved-secret"
    assert result["ai_api_key"] == "***"


@pytest.mark.asyncio
async def test_preview_unmasks_key_and_new_song_gets_new_mark(
    actor: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured = {}

    async def fake_extract(selected: OtherImportConfig):
        captured["key"] = selected.ai_api_key
        return [OtherImportSong(name="新歌", singer="歌手")], "https://example.com"

    monkeypatch.setattr(other_import, "_extract_songs", fake_extract)
    preview = await other_import.preview(actor, config(ai_api_key="***"))

    assert captured["key"] == "saved-secret"
    assert len(preview.new) == 1
    assert preview.warnings[0] == "来源：https://example.com"

    result = other_import.apply(
        actor,
        SyncApplyRequest(
            snapshot_id=preview.snapshot_id,
            new_upstream_ids=[preview.new[0].upstream_id],
        ),
    )
    stored = songs_store.snapshot()["songs"][0]

    assert result.added == 1
    assert stored["name"] == "新歌"
    assert stored["new_at"] is not None
    assert stored["origin"] == "manual"


@pytest.mark.asyncio
async def test_merge_only_updates_selected_local_song(
    actor: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = seed_local()
    imported = [
        OtherImportSong(name="旧歌", singer="歌手", language="日语", style="摇滚"),
        OtherImportSong(name="未选择的新歌", singer="别人"),
    ]

    async def fake_extract(selected: OtherImportConfig):
        return imported, "https://example.com"

    monkeypatch.setattr(other_import, "_extract_songs", fake_extract)
    preview = await other_import.preview(actor)

    assert len(preview.mergeable) == 1
    assert len(preview.new) == 1

    result = other_import.apply(
        actor,
        SyncApplyRequest(
            snapshot_id=preview.snapshot_id,
            merge_local_ids=[local["id"]],
        ),
    )
    stored = songs_store.snapshot()["songs"]

    assert result.merged == 1
    assert result.added == 0
    assert stored[0]["language"] == "日语"
    assert stored[0]["style"] == "摇滚"
    assert all(song["name"] != "未选择的新歌" for song in stored)


@pytest.mark.asyncio
async def test_ai_config_succeeds_and_unmasks_key(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = {}

    class Connection:
        async def ainvoke(self, messages):
            captured["key"] = "saved-secret"
            return SimpleNamespace(completion="ok")

    monkeypatch.setattr(other_import, "_chat_model", lambda selected, force: Connection())
    result = await other_import.test_ai_config(config(ai_api_key="***"))

    assert result["ok"] is True
    assert captured["key"] == "saved-secret"


@pytest.mark.asyncio
async def test_ai_config_sanitizes_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    class Connection:
        async def ainvoke(self, messages):
            raise RuntimeError("连接失败：saved-secret")

    monkeypatch.setattr(other_import, "_chat_model", lambda selected, force: Connection())
    result = await other_import.test_ai_config(config())

    assert result["ok"] is False
    assert "saved-secret" not in result["message"]


class FakeRegistry:
    async def execute_action(self, name, params, browser_session):
        if name == "navigate":
            return SimpleNamespace(error=None)
        if name == "scroll":
            return SimpleNamespace(error="stop")
        if name == "evaluate" and "el.click()" in params["code"]:
            return SimpleNamespace(error=None, extracted_content="false")
        if name == "evaluate":
            rows = [
                {"i": 0, "cells": ["第一首", "歌手"]},
                {"i": 1, "cells": ["第二首"]},
            ]
            return SimpleNamespace(
                error=None,
                extracted_content=json.dumps(
                    {
                        "total": 2,
                        "unitTotal": 2,
                        "split": False,
                        "next": False,
                        "signature": "page",
                        "rows": rows,
                    }
                ),
            )
        raise AssertionError(name)


class FakeTools:
    def __init__(self) -> None:
        self.registry = FakeRegistry()


class FakeBrowser:
    instances = []

    def __init__(self, **kwargs) -> None:
        self.kwargs = kwargs
        self.killed = False
        self.__class__.instances.append(self)

    async def start(self) -> None:
        return None

    async def kill(self) -> None:
        self.killed = True


class FakeLLM:
    instances = []
    invalid = False

    def __init__(self, **kwargs) -> None:
        self.kwargs = kwargs
        self.__class__.instances.append(self)

    async def ainvoke(self, messages, output_format=None, **kwargs):
        if self.__class__.invalid:
            return SimpleNamespace(completion="not-json")
        return SimpleNamespace(
            completion=OtherImportSongBatch(
                songs=[
                    OtherImportSong(name="第一首", singer="歌手"),
                    OtherImportSong(name="第二首"),
                ]
            )
        )


@pytest.mark.asyncio
async def test_browser_uses_independent_chromium_and_validated_batches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_resolve(url: str):
        return url, ["example.com", "*.example.com"]

    monkeypatch.setattr(other_import, "_resolve_browser_url", fake_resolve)
    monkeypatch.setattr(other_import, "Browser", FakeBrowser)
    monkeypatch.setattr(other_import, "_CompatibleChatOpenAI", FakeLLM)
    monkeypatch.setattr(other_import, "Tools", FakeTools)
    FakeBrowser.instances = []
    FakeLLM.instances = []
    FakeLLM.invalid = False

    songs, final_url = await other_import._extract_songs(config())
    browser = FakeBrowser.instances[0]

    assert [song.name for song in songs] == ["第一首", "第二首"]
    assert final_url == "https://example.com"
    assert browser.kwargs["is_local"] is True
    assert browser.kwargs["use_cloud"] is False
    assert browser.kwargs["headless"] is True
    assert browser.kwargs["user_data_dir"] is None
    assert browser.kwargs["keep_alive"] is False
    assert browser.killed is True
    assert FakeLLM.instances[0].kwargs["api_key"] == "saved-secret"
    assert FakeLLM.instances[0].kwargs["dont_force_structured_output"] is False


@pytest.mark.asyncio
async def test_browser_rejects_invalid_batch(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_resolve(url: str):
        return url, ["example.com"]

    monkeypatch.setattr(other_import, "_resolve_browser_url", fake_resolve)
    monkeypatch.setattr(other_import, "Browser", FakeBrowser)
    monkeypatch.setattr(other_import, "_CompatibleChatOpenAI", FakeLLM)
    monkeypatch.setattr(other_import, "Tools", FakeTools)
    FakeLLM.invalid = True

    with pytest.raises(UpstreamUnavailable):
        await other_import._extract_songs(config())


@pytest.mark.asyncio
async def test_extract_requires_complete_ai_config() -> None:
    with pytest.raises(Invalid):
        await other_import._extract_songs(config(ai_api_key=""))


def test_apply_rejects_stale_snapshot(actor: User) -> None:
    atomic_write_json(
        paths.other_import_snapshot_file(),
        {
            "snapshot_id": "sha256:stale",
            "fetched_at": "2000-01-01T00:00:00+00:00",
            "songs": [],
        },
    )

    with pytest.raises(StaleSnapshot):
        other_import.apply(actor, SyncApplyRequest(snapshot_id="sha256:stale"))


def test_public_url_rejects_private_addresses() -> None:
    with pytest.raises(Invalid):
        other_import._validate_public_url("http://127.0.0.1:8000")


def test_code_fence_is_removed_from_model_output() -> None:
    assert other_import._strip_code_fence('```json\n{"songs":[]}\n```') == '{"songs":[]}'
    assert other_import._strip_code_fence('{"songs":[]}') == '{"songs":[]}'


def test_batch_tool_exposes_complete_song_schema() -> None:
    schema = OtherImportSongBatch.model_json_schema()

    assert schema["properties"]["songs"]["minItems"] == 1
    assert schema["properties"]["songs"]["maxItems"] == 100
    assert schema["properties"]["songs"]["items"]["$ref"] == "#/$defs/OtherImportSong"
