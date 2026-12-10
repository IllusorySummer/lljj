from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone

import pytest
from pydantic import ValidationError

from app.errors import UpstreamUnavailable
from app.models.calendar import SyncConfigUpdate
from app.models.user import User
from app.permissions import Action, can
from app.services import calendar_sync
from app.services.calendar_sync import (
    _auto_slot,
    _due_pipelines,
    _extract_json,
    _normalize_schedule,
    _replay_start,
    expire_tentative,
    merge,
    parse_cookies,
)
from app.storage.seeds import calendar_store, calendar_sync_store, settings_store
from app.util import now_iso

CN = timezone(timedelta(hours=8))
TODAY = date(2026, 10, 19)
TEST_AI_SETTINGS = {
    "schedule_ai_base_url": "https://api.example.com/v1",
    "schedule_ai_api_key": "sk-test",
    "schedule_ai_model": "test-model",
    "replay_ai_base_url": "https://api.example.com/v1",
    "replay_ai_api_key": "sk-test",
    "replay_ai_model": "test-model",
    "schedule_prompt": "test schedule prompt",
    "replay_prompt": "test replay prompt",
}
TEST_AI_CONFIG = {
    "base_url": "https://api.example.com/v1",
    "api_key": "sk-test",
    "model": "test-model",
}


@pytest.fixture(autouse=True)
def sync_series() -> None:
    calendar_sync_store.update(lambda doc: {**doc, "series_id": "test-series"})


def test_default_ai_prompts_do_not_depend_on_streamer_specific_wording() -> None:
    schedule = calendar_sync.schedule_prompt()
    replay = calendar_sync.replay_prompt()

    assert "鹿" not in schedule
    assert "鹿" not in replay
    assert "打球" in schedule
    assert "歇" in schedule


def test_parse_cookies_accepts_pairs() -> None:
    assert parse_cookies("SESSDATA=abc123; bili_jct=xyz") == {
        "SESSDATA": "abc123",
        "bili_jct": "xyz",
    }

def test_parse_cookies_accepts_netscape() -> None:
    raw = ".bilibili.com\tTRUE\t/\tFALSE\t1999999999\tSESSDATA\tabc123\n# 注释\n"
    assert parse_cookies(raw) == {"SESSDATA": "abc123"}

def test_extract_json_accepts_fence_and_prefix() -> None:
    assert _extract_json('```json\n{"is_schedule": true}\n```') == {"is_schedule": True}
    assert _extract_json('结果如下：{"is_schedule": false} 谢谢') == {"is_schedule": False}
    assert _extract_json("不是 JSON") is None

def test_normalize_schedule_filters_bad_rows() -> None:
    raw = [
        {
            "date": "2026-10-14",
            "time": "20:00",
            "cat": "sing",
            "special": False,
            "tentative": True,
            "title": " 试一下歌杂 ",
        },
        {"date": "2026-10-15", "time": "25:00", "cat": "sing"},
        {"date": "2026-12-01", "time": "20:00", "cat": "sing"},
        {"date": "2026-10-16", "time": "20:00", "cat": "music"},
        {"date": "2026-10-14", "time": "20:00", "cat": "game"},
    ]

    sessions = _normalize_schedule(raw, date(2026, 10, 12))

    assert sessions == [{
        "date": "2026-10-14",
        "time": "20:00",
        "cat": "sing",
        "special": False,
        "tentative": True,
        "bvid": None,
        "title": "试一下歌杂",
        "source": "schedule",
    }]

def test_replay_start_prefers_title_session_mark() -> None:
    archive = {"title": "【直播回放】小聊大聊 2026年10月11日21点场"}
    pub = datetime(2026, 10, 12, 13, 4)

    assert _replay_start(archive, pub) == (date(2026, 10, 11), "21:00")

def test_replay_start_falls_back_to_pubdate() -> None:
    archive = {"title": "随便播播"}
    pub = datetime(2026, 10, 12, 13, 4)

    assert _replay_start(archive, pub) == (date(2026, 10, 12), "13:00")

def test_merge_adds_new_schedule() -> None:
    fetched = [{
        "date": "2026-10-20", "time": "19:30", "cat": "chat", "special": False,
        "tentative": False, "bvid": None, "title": "鉴赏", "source": "schedule",
    }]

    merged, report = merge([], fetched, today=TODAY)

    assert report["added"] == 1
    assert report["corrected"] == 0
    assert report["removed"] == 0
    assert merged[0]["id"].startswith("c_")
    assert merged[0]["source"] == "schedule"
    assert merged[0]["cat"] == "chat"

def test_merge_backfills_replay_before_latest_date() -> None:
    existing = [{
        "id": "c_1", "date": "2026-10-16", "time": "20:00", "cat": "sing",
        "special": False, "bvid": None, "title": None,
    }]
    fetched = [{
        "date": "2026-10-16", "time": "20:00", "cat": "sing", "special": False,
        "tentative": False, "bvid": "BV1gwAJ86HEyo", "title": "想唱歌", "source": "replay",
    }]

    merged, report = merge(existing, fetched, today=TODAY)

    assert report["corrected"] == 1
    assert merged[0]["id"] == "c_1"
    assert merged[0]["bvid"] == "BV1gwAJ86HEyo"
    assert merged[0]["title"] == "想唱歌"
    assert merged[0]["source"] == "replay"
    assert set(report["items"][0]["fields"]) == {"bvid", "title"}

def test_merge_corrects_unconfirmed_schedule_before_latest_date() -> None:
    existing = [{
        "id": "c_1", "date": "2026-10-24", "time": "13:30", "cat": "sing",
        "special": False, "bvid": None, "title": None,
    }]
    fetched = [{
        "date": "2026-10-24", "time": "13:30", "cat": "game", "special": False,
        "tentative": True, "bvid": None, "title": "（可能继续bigwalk?)", "source": "schedule",
    }]

    merged, report = merge(existing, fetched, today=TODAY)

    assert report["corrected"] == 1
    assert merged[0]["id"] == "c_1"
    assert merged[0]["cat"] == "game"
    assert merged[0]["tentative"] is True
    assert merged[0]["title"] == "（可能继续bigwalk?)"

def test_merge_keeps_confirmed_replay_over_schedule() -> None:
    existing = [{
        "id": "c_1", "date": "2026-10-24", "time": "13:30", "cat": "game",
        "special": False, "bvid": "BV1aaaaaaaa1", "title": "实际回放",
    }]
    fetched = [{
        "date": "2026-10-24", "time": "13:30", "cat": "sing", "special": False,
        "tentative": False, "bvid": None, "title": "周表写错了", "source": "schedule",
    }]

    merged, report = merge(existing, fetched, today=TODAY)

    assert report["skipped"] == 1
    assert merged[0]["cat"] == "game"
    assert merged[0]["bvid"] == "BV1aaaaaaaa1"

def test_merge_skips_old_schedule_without_match() -> None:
    fetched = [{
        "date": "2026-10-01", "time": "20:00", "cat": "sing", "special": False,
        "tentative": False, "bvid": None, "title": None, "source": "schedule",
    }]

    merged, report = merge([], fetched, today=TODAY)

    assert report["skipped"] == 1
    assert merged == []

def test_merge_adds_replay_without_match_even_when_old() -> None:
    existing = [{
        "id": "c_1", "date": "2026-10-24", "time": "13:30", "cat": "sing",
        "special": False, "bvid": None, "title": None,
    }]
    fetched = [{
        "date": "2026-10-01", "time": "20:00", "cat": "sing", "special": False,
        "tentative": False, "bvid": "BV1cccccccc1", "title": "补录回放", "source": "replay",
    }]

    merged, report = merge(existing, fetched, today=TODAY)

    assert report["added"] == 1
    assert any(session["bvid"] == "BV1cccccccc1" for session in merged)

def test_merge_prefers_replay_over_schedule_same_slot() -> None:
    fetched = [
        {
            "date": "2026-10-09", "time": "20:00", "cat": "sing", "special": False,
            "tentative": False, "bvid": None, "title": None, "source": "schedule",
        },
        {
            "date": "2026-10-09", "time": "20:00", "cat": "sing", "special": False,
            "tentative": False, "bvid": "BV1cccccccc1", "title": "歌杂回放", "source": "replay",
        },
    ]

    merged, report = merge([], fetched, today=TODAY)

    assert report["added"] == 1
    assert merged[0]["bvid"] == "BV1cccccccc1"

def test_merge_adds_extra_slot_on_latest_day() -> None:
    existing = [{
        "id": "c_1", "date": "2026-10-24", "time": "20:00", "cat": "sing",
        "special": False, "bvid": None, "title": None,
    }]
    fetched = [{
        "date": "2026-10-24", "time": "15:00", "cat": "chat", "special": False,
        "tentative": False, "bvid": None, "title": None, "source": "schedule",
    }]

    merged, report = merge(existing, fetched, today=TODAY)

    assert report["added"] == 1
    assert len(merged) == 2

def test_expire_tentative_removes_past_unconfirmed() -> None:
    past = (TODAY - timedelta(days=1)).isoformat()
    future = (TODAY + timedelta(days=1)).isoformat()
    sessions = [
        {"id": "c_1", "date": past, "time": "13:30", "cat": "game", "tentative": True, "bvid": None},
        {"id": "c_2", "date": past, "time": "20:00", "cat": "sing", "tentative": True, "bvid": "BV1aaaaaaaa1"},
        {"id": "c_3", "date": past, "time": "15:00", "cat": "chat", "tentative": False, "bvid": None},
        {"id": "c_4", "date": future, "time": "13:30", "cat": "game", "tentative": True, "bvid": None},
    ]

    kept, removed = expire_tentative(sessions, TODAY)

    assert [session["id"] for session in removed] == ["c_1"]
    assert [session["id"] for session in kept] == ["c_2", "c_3", "c_4"]
    assert kept[0]["tentative"] is False

def test_migrate_pipeline_clears_seen_dynamics() -> None:
    calendar_sync_store.update(
        lambda doc: {**doc, "pipeline_version": 1, "seen_dynamics": ["9001"]}
    )

    calendar_sync._migrate_pipeline()

    cfg = calendar_sync_store.snapshot()
    assert cfg["pipeline_version"] == calendar_sync.PIPELINE_VERSION
    assert cfg["seen_dynamics"] == []

def _feed_item(
    id_str: str,
    pub_ts: int,
    text: str | None = None,
    images: list[str] | None = None,
) -> dict:
    dynamic: dict = {}
    if text is not None:
        dynamic["desc"] = {"text": text}
    if images:
        dynamic["major"] = {"draw": {"items": [{"src": url} for url in images]}}
    return {
        "id_str": id_str,
        "modules": {
            "module_author": {"pub_ts": str(pub_ts)},
            "module_dynamic": dynamic,
        },
    }

class _FakeResp:
    content = b"png-bytes"

def test_fetch_schedule_uses_ai_for_text_and_image(monkeypatch: pytest.MonkeyPatch) -> None:
    pub = int(datetime(2026, 10, 18, 12, 0, tzinfo=CN).timestamp())
    items = [_feed_item("9001", pub, text="10/20 19:30 鉴赏！", images=["https://i0.hdslb.com/bfs/sched.png"])]
    monkeypatch.setattr(
        calendar_sync, "_feed_page",
        lambda *args, **kwargs: {"items": items, "has_more": False},
    )
    monkeypatch.setattr(calendar_sync.httpx.Client, "get", lambda *args, **kwargs: _FakeResp())
    monkeypatch.setattr(
        calendar_sync, "_load_images",
        lambda client, urls, headers: [("https://i0.hdslb.com/bfs/sched.png", b"img")],
    )
    captured: dict = {}

    def fake_analyze(dynamic_id, published, texts, images, context, ai_config, prompt=None):
        captured.update({
            "dynamic_id": dynamic_id,
            "pub": published,
            "texts": texts,
            "images": images,
            "context": context,
            "ai_config": ai_config,
        })
        return [{
            "date": "2026-10-20", "time": "19:30", "cat": "chat", "special": False,
            "tentative": False, "bvid": None, "title": "鉴赏！", "source": "schedule",
        }]

    monkeypatch.setattr(calendar_sync, "_analyze_dynamic", fake_analyze)
    calendar_sync_store.update(
        lambda doc: {**doc, **TEST_AI_SETTINGS, "seen_dynamics": []}
    )

    sessions = calendar_sync.fetch_schedule("123", {}, date(2026, 10, 1), [], TEST_AI_CONFIG)

    assert captured["dynamic_id"] == "9001"
    assert captured["pub"] == date(2026, 10, 18)
    assert captured["texts"] == ["10/20 19:30 鉴赏！"]
    assert captured["images"] == [("https://i0.hdslb.com/bfs/sched.png", b"img")]
    assert captured["ai_config"] == TEST_AI_CONFIG
    assert [(s["date"], s["time"], s["cat"]) for s in sessions] == [
        ("2026-10-20", "19:30", "chat"),
    ]
    assert calendar_sync_store.snapshot()["seen_dynamics"] == ["9001"]

def test_fetch_schedule_skips_seen_dynamic(monkeypatch: pytest.MonkeyPatch) -> None:
    pub = int(datetime(2026, 10, 18, 12, 0, tzinfo=CN).timestamp())
    items = [_feed_item("9001", pub, text="10/20 19:30 鉴赏！")]
    monkeypatch.setattr(
        calendar_sync, "_feed_page",
        lambda *args, **kwargs: {"items": items, "has_more": False},
    )
    monkeypatch.setattr(calendar_sync.httpx.Client, "get", lambda *args, **kwargs: _FakeResp())

    def forbidden(*args, **kwargs):
        raise AssertionError("已处理的动态不应再调用 AI")

    monkeypatch.setattr(calendar_sync, "_analyze_dynamic", forbidden)
    calendar_sync_store.update(
        lambda doc: {**doc, **TEST_AI_SETTINGS, "seen_dynamics": ["9001"]}
    )

    assert calendar_sync.fetch_schedule("123", {}, date(2026, 10, 1), [], TEST_AI_CONFIG) == []

def test_fetch_schedule_retries_when_analysis_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    pub = int(datetime(2026, 10, 18, 12, 0, tzinfo=CN).timestamp())
    items = [_feed_item("9001", pub, text="10/20 19:30 鉴赏！")]
    monkeypatch.setattr(
        calendar_sync, "_feed_page",
        lambda *args, **kwargs: {"items": items, "has_more": False},
    )
    monkeypatch.setattr(calendar_sync.httpx.Client, "get", lambda *args, **kwargs: _FakeResp())
    monkeypatch.setattr(calendar_sync, "_analyze_dynamic", lambda *args: None)
    calendar_sync_store.update(
        lambda doc: {**doc, **TEST_AI_SETTINGS, "seen_dynamics": []}
    )

    assert calendar_sync.fetch_schedule("123", {}, date(2026, 10, 1), [], TEST_AI_CONFIG) == []
    assert calendar_sync_store.snapshot()["seen_dynamics"] == []

def test_fetch_schedule_marks_non_schedule_seen(monkeypatch: pytest.MonkeyPatch) -> None:
    pub = int(datetime(2026, 10, 18, 12, 0, tzinfo=CN).timestamp())
    items = [_feed_item("9001", pub, text="今天不发周表")]
    monkeypatch.setattr(
        calendar_sync, "_feed_page",
        lambda *args, **kwargs: {"items": items, "has_more": False},
    )
    monkeypatch.setattr(calendar_sync.httpx.Client, "get", lambda *args, **kwargs: _FakeResp())
    monkeypatch.setattr(calendar_sync, "_analyze_dynamic", lambda *args: [])
    calendar_sync_store.update(
        lambda doc: {**doc, **TEST_AI_SETTINGS, "seen_dynamics": []}
    )

    assert calendar_sync.fetch_schedule("123", {}, date(2026, 10, 1), [], TEST_AI_CONFIG) == []
    assert calendar_sync_store.snapshot()["seen_dynamics"] == ["9001"]

def test_classify_replay_titles_uses_ai(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(calendar_sync, "replay_prompt", lambda: "prompt")
    monkeypatch.setattr(
        calendar_sync, "_ai_request",
        lambda messages, config: json.dumps({
            "items": [
                {"i": 0, "cat": "sing", "special": False},
                {"i": 1, "cat": "game", "special": True},
            ],
        }),
    )

    result = calendar_sync._classify_replay_titles(
        [{"i": 0, "title": "严肃唱3h"}, {"i": 1, "title": "社内联动涂鸦躲猫猫"}],
        TEST_AI_CONFIG,
    )

    assert result == {0: ("sing", False), 1: ("game", True)}

def test_prepare_replays_falls_back_to_existing_category(monkeypatch: pytest.MonkeyPatch) -> None:
    existing = [{
        "date": "2026-10-16", "time": "20:00", "cat": "sing", "special": False,
        "bvid": None, "title": None,
    }]
    replays = [{
        "date": "2026-10-16", "time": "20:00", "cat": None, "special": False,
        "tentative": False, "bvid": "BV1gwAJ86HEyo", "title": "想唱歌", "source": "replay",
    }]
    monkeypatch.setattr(calendar_sync, "_classify_replay_titles", lambda rows, config, prompt=None: {})

    prepared = calendar_sync._prepare_replays(replays, existing, TEST_AI_CONFIG)

    assert len(prepared) == 1
    assert prepared[0]["cat"] == "sing"
    assert prepared[0]["bvid"] == "BV1gwAJ86HEyo"

def test_prepare_replays_skips_unknown_when_ai_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    replays = [{
        "date": "2026-10-16", "time": "20:00", "cat": None, "special": False,
        "tentative": False, "bvid": "BV1gwAJ86HEyo", "title": "想唱歌", "source": "replay",
    }]
    monkeypatch.setattr(calendar_sync, "_classify_replay_titles", lambda rows, config, prompt=None: {})

    assert calendar_sync._prepare_replays(replays, [], TEST_AI_CONFIG) == []

def test_prepare_replays_skips_known_bvid(monkeypatch: pytest.MonkeyPatch) -> None:
    existing = [{
        "date": "2026-10-11", "time": "21:00", "cat": "chat", "special": False,
        "bvid": "BV179pQ6qEBD", "title": "小聊大聊",
    }]
    replays = [{
        "date": "2026-10-11", "time": "21:00", "cat": None, "special": False,
        "tentative": False, "bvid": "BV179pQ6qEBD", "title": "小聊大聊", "source": "replay",
    }]

    def forbidden(rows, config):
        raise AssertionError("已知回放不应再调用 AI")

    monkeypatch.setattr(calendar_sync, "_classify_replay_titles", forbidden)

    assert calendar_sync._prepare_replays(replays, existing, TEST_AI_CONFIG) == []

def test_prompt_files_are_loaded() -> None:
    assert "is_schedule" in calendar_sync.schedule_prompt()
    assert "bigwalk" in calendar_sync.schedule_prompt()
    assert "items" in calendar_sync.replay_prompt()

def test_sync_config_rejects_non_digit_series_id() -> None:
    with pytest.raises(ValidationError):
        SyncConfigUpdate(series_id="abc")

def test_status_masks_cookies_for_non_system_admin() -> None:
    calendar_sync_store.update(
        lambda doc: {
            **doc,
            "cookies": "SESSDATA=secret",
            "schedule_ai_base_url": TEST_AI_SETTINGS["schedule_ai_base_url"],
            "schedule_ai_api_key": "sk-ai-secret",
            "schedule_ai_model": TEST_AI_SETTINGS["schedule_ai_model"],
            "replay_ai_base_url": TEST_AI_SETTINGS["replay_ai_base_url"],
            "replay_ai_api_key": "sk-replay-secret",
            "replay_ai_model": TEST_AI_SETTINGS["replay_ai_model"],
        }
    )

    admin = User(id="u_admin", nickname="管理员", role="admin", key="jz_admin", created_at=now_iso())
    root = User(id="u_root", nickname="系统管理员", role="system_admin", key="jz_root", created_at=now_iso())

    assert calendar_sync.status(admin)["cookies"] == "***"
    assert calendar_sync.status(admin)["schedule_ai_api_key"] == "***"
    assert calendar_sync.status(admin)["replay_ai_api_key"] == "***"
    assert calendar_sync.status(root)["cookies"] == "SESSDATA=secret"
    assert calendar_sync.status(root)["schedule_ai_api_key"] == "sk-ai-secret"
    assert calendar_sync.status(root)["replay_ai_api_key"] == "sk-replay-secret"

def test_status_migrates_legacy_kimi_config() -> None:
    calendar_sync_store.update(
        lambda doc: {
            **doc,
            "ai_base_url": "",
            "ai_api_key": "",
            "ai_model": "",
            "schedule_ai_base_url": "",
            "schedule_ai_api_key": "",
            "schedule_ai_model": "",
            "replay_ai_base_url": "",
            "replay_ai_api_key": "",
            "replay_ai_model": "",
            "kimi_api_key": "sk-legacy-secret",
        }
    )
    root = User(
        id="u_root", nickname="系统管理员", role="system_admin", key="jz_root", created_at=now_iso()
    )

    current = calendar_sync.status(root)

    assert current["schedule_ai_base_url"] == "https://api.kimi.com/coding/v1"
    assert current["schedule_ai_api_key"] == "sk-legacy-secret"
    assert current["schedule_ai_model"] == "k3"
    assert current["replay_ai_api_key"] == "sk-legacy-secret"
    assert "kimi_api_key" not in current
    assert "kimi_api_key" not in calendar_sync_store.snapshot()

def test_default_prompts_keep_name_placeholder() -> None:
    assert "$name" in calendar_sync.schedule_prompt()
    assert "$name" in calendar_sync.replay_prompt()

def test_ai_request_uses_vercel_sdk_with_saved_provider_config(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict = {}

    class Result:
        returncode = 0
        stdout = "model response"
        stderr = ""

    def fake_run(command, **kwargs):
        captured["command"] = command
        captured["payload"] = json.loads(kwargs["input"])
        return Result()

    monkeypatch.setattr(calendar_sync.shutil, "which", lambda name: "node.exe")
    monkeypatch.setattr(calendar_sync.subprocess, "run", fake_run)
    messages = [{"role": "user", "content": "prompt"}]

    response = calendar_sync._ai_request(messages, TEST_AI_CONFIG)

    assert response == "model response"
    assert captured["command"][0] == "node.exe"
    assert captured["command"][1].replace("\\", "/").endswith("frontend/scripts/calendar-ai.mjs")
    assert captured["payload"] == {
        "baseURL": TEST_AI_CONFIG["base_url"],
        "apiKey": TEST_AI_CONFIG["api_key"],
        "model": TEST_AI_CONFIG["model"],
        "messages": messages,
        "timeoutMs": 180000,
    }

def test_sync_config_permission_is_system_admin_only() -> None:
    admin = User(id="u_admin", nickname="管理员", role="admin", key="jz_admin", created_at=now_iso())
    manager = User(id="u_manager", nickname="协管", role="manager", key="jz_manager", created_at=now_iso())
    root = User(id="u_root", nickname="系统管理员", role="system_admin", key="jz_root", created_at=now_iso())

    assert can(root, Action.CALENDAR_SYNC_CONFIG)
    assert not can(admin, Action.CALENDAR_SYNC_CONFIG)
    assert not can(manager, Action.CALENDAR_SYNC_CONFIG)

def test_sync_config_saves_independent_ai_and_prompts() -> None:
    root = User(
        id="u_config",
        nickname="系统管理员",
        role="system_admin",
        key="jz_config",
        created_at=now_iso(),
    )
    payload = SyncConfigUpdate(
        schedule_enabled=True,
        replay_enabled=False,
        schedule_ai_base_url="https://schedule.example/v1",
        schedule_ai_api_key="schedule-key",
        schedule_ai_model="schedule-model",
        replay_ai_base_url="https://replay.example/v1",
        replay_ai_api_key="replay-key",
        replay_ai_model="replay-model",
        schedule_prompt="custom schedule prompt",
        replay_prompt="custom replay prompt",
    )

    saved = calendar_sync.configure(root, payload)

    assert saved["schedule_enabled"] is True
    assert saved["replay_enabled"] is False
    assert saved["schedule_ai_api_key"] == "schedule-key"
    assert saved["replay_ai_api_key"] == "replay-key"
    assert saved["schedule_prompt"] == "custom schedule prompt"
    assert saved["replay_prompt"] == "custom replay prompt"

def test_test_ai_config_uses_submitted_provider_values(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict = {}

    def fake_request(messages, config, timeout_seconds, raise_errors):
        captured["messages"] = messages
        captured["config"] = config
        captured["timeout_seconds"] = timeout_seconds
        captured["raise_errors"] = raise_errors
        return "OK"

    monkeypatch.setattr(calendar_sync, "_ai_request", fake_request)
    payload = SyncConfigUpdate(
        schedule_ai_base_url="https://draft.example/v1",
        schedule_ai_api_key="draft-secret",
        schedule_ai_model="draft-model",
    )

    result = calendar_sync.test_ai_config("schedule", payload)

    assert result["ok"] is True
    assert captured["config"] == {
        "base_url": "https://draft.example/v1",
        "api_key": "draft-secret",
        "model": "draft-model",
    }
    assert captured["messages"] == [{"role": "user", "content": "."}]
    assert captured["timeout_seconds"] == 8
    assert captured["raise_errors"] is True

def test_test_ai_config_reports_provider_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(calendar_sync, "_ai_request", lambda *args, **kwargs: None)
    payload = SyncConfigUpdate(
        replay_ai_base_url="https://draft.example/v1",
        replay_ai_api_key="draft-secret",
        replay_ai_model="draft-model",
    )

    result = calendar_sync.test_ai_config("replay", payload)

    assert result["ok"] is False
    assert "测试失败" in result["message"]

def test_test_ai_config_returns_provider_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_request(*args, **kwargs):
        raise RuntimeError("weekly usage limit reached")

    monkeypatch.setattr(calendar_sync, "_ai_request", fail_request)
    payload = SyncConfigUpdate(
        replay_ai_base_url="https://draft.example/v1",
        replay_ai_api_key="draft-secret",
        replay_ai_model="draft-model",
    )

    result = calendar_sync.test_ai_config("replay", payload)

    assert result["ok"] is False
    assert "weekly usage limit" in result["message"]

def test_test_cookies_reports_authenticated_session(monkeypatch: pytest.MonkeyPatch) -> None:
    class Response:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return {"code": 0, "data": {"isLogin": True}}

    captured: dict = {}

    def fake_get(url, **kwargs):
        captured["url"] = url
        captured["cookies"] = kwargs["cookies"]
        return Response()

    monkeypatch.setattr(calendar_sync.httpx, "get", fake_get)

    result = calendar_sync.test_cookies("SESSDATA=session-token; bili_jct=csrf-token")

    assert result == {"ok": True, "message": "BiliBili Cookies 有效。"}
    assert captured["url"].endswith("/x/web-interface/nav")
    assert captured["cookies"] == {"SESSDATA": "session-token", "bili_jct": "csrf-token"}

def test_test_cookies_reports_expired_session(monkeypatch: pytest.MonkeyPatch) -> None:
    class Response:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return {"code": 0, "data": {"isLogin": False}}

    monkeypatch.setattr(calendar_sync.httpx, "get", lambda *args, **kwargs: Response())

    result = calendar_sync.test_cookies("SESSDATA=expired")

    assert result["ok"] is False
    assert "无效或已过期" in result["message"]

def test_schedule_pipeline_does_not_fetch_replays(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_uid()
    calendar_sync_store.update(lambda doc: {**doc, **TEST_AI_SETTINGS})
    monkeypatch.setattr(calendar_sync, "fetch_schedule", lambda *args: [])
    monkeypatch.setattr(
        calendar_sync,
        "fetch_replays",
        lambda *args: (_ for _ in ()).throw(AssertionError("schedule pipeline fetched replays")),
    )

    result = calendar_sync.run(None, trigger="manual", pipeline="schedule")

    assert result["ok"] is True
    assert result["pipeline"] == "schedule"

def test_replay_pipeline_does_not_fetch_schedule(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_uid()
    calendar_sync_store.update(lambda doc: {**doc, **TEST_AI_SETTINGS})
    monkeypatch.setattr(
        calendar_sync,
        "fetch_schedule",
        lambda *args: (_ for _ in ()).throw(AssertionError("replay pipeline fetched schedule")),
    )
    monkeypatch.setattr(calendar_sync, "fetch_replays", lambda *args: [])

    result = calendar_sync.run(None, trigger="manual", pipeline="replay")

    assert result["ok"] is True
    assert result["pipeline"] == "replay"

def _stub_uid() -> None:
    def mutate(doc: dict) -> None:
        doc.setdefault("profile", {})["uid"] = "3546912221301376"

    settings_store.update(mutate)

def test_run_merges_records_and_removes(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_uid()
    today = datetime.now(tz=CN).date()
    past = (today - timedelta(days=1)).isoformat()
    near = (today + timedelta(days=1)).isoformat()
    future = (today + timedelta(days=5)).isoformat()
    existing = [
        {
            "id": "c_old", "date": past, "time": "13:30", "cat": "sing",
            "special": False, "bvid": None, "title": None, "tentative": True,
        },
        {
            "id": "c_last", "date": future, "time": "13:30", "cat": "sing",
            "special": False, "bvid": None, "title": None,
        },
    ]
    calendar_store.update(lambda doc: {**doc, "sessions": existing})
    calendar_sync_store.update(
        lambda doc: {**doc, **TEST_AI_SETTINGS, "seen_dynamics": []}
    )

    monkeypatch.setattr(calendar_sync, "fetch_schedule", lambda *args: [
        {
            "date": near, "time": "19:30", "cat": "chat", "special": False,
            "tentative": False, "bvid": None, "title": "鉴赏", "source": "schedule",
        },
        {
            "date": future, "time": "13:30", "cat": "game", "special": False,
            "tentative": True, "bvid": None, "title": "继续 bigwalk", "source": "schedule",
        },
    ])
    monkeypatch.setattr(calendar_sync, "fetch_replays", lambda *args: [
        {
            "date": past, "time": "20:00", "cat": None, "special": False,
            "tentative": False, "bvid": "BV1gwAJ86HEyo", "title": "想唱歌", "source": "replay",
        },
    ])
    monkeypatch.setattr(
        calendar_sync, "_classify_replay_titles",
        lambda rows, config, prompt=None: {0: ("sing", False)},
    )

    entry = calendar_sync.run(None, trigger="auto")

    assert entry["ok"] is True
    assert (entry["added"], entry["corrected"], entry["removed"]) == (2, 1, 1)

    sessions = calendar_store.snapshot()["sessions"]
    assert len(sessions) == 3
    assert not any(session["id"] == "c_old" for session in sessions)
    last = next(session for session in sessions if session["id"] == "c_last")
    assert last["cat"] == "game"
    assert last["tentative"] is True
    replay = next(session for session in sessions if session["bvid"] == "BV1gwAJ86HEyo")
    assert replay["cat"] == "sing"

    cfg = calendar_sync_store.snapshot()
    assert cfg["last_run"]["ok"] is True
    assert cfg["schedule_last_run"]["removed"] == 1
    assert cfg["last_schedule_auto_slot"] is not None
    assert len(cfg["logs"]) == 2

def test_run_isolates_fetch_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_uid()
    calendar_sync_store.update(lambda doc: {**doc, **TEST_AI_SETTINGS})

    def boom(*args: object) -> list[dict]:
        raise UpstreamUnavailable("B 站接口不可用")

    monkeypatch.setattr(calendar_sync, "fetch_schedule", boom)

    entry = calendar_sync.run(None, trigger="auto")

    assert entry["ok"] is False
    assert "B 站接口不可用" in entry["error"]
    assert calendar_store.snapshot()["sessions"] == []
    assert calendar_sync_store.snapshot()["last_run"]["ok"] is False

def test_run_requires_uid(monkeypatch: pytest.MonkeyPatch) -> None:
    settings_store.update(lambda doc: {**doc, "profile": {**doc.get("profile", {}), "uid": ""}})
    calendar_sync_store.update(lambda doc: {**doc, **TEST_AI_SETTINGS})

    entry = calendar_sync.run(None, trigger="manual")

    assert entry["ok"] is False
    assert "UID" in entry["error"]

def test_run_requires_ai_config(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_uid()
    calendar_sync_store.update(lambda doc: {**doc, "schedule_ai_api_key": ""})

    entry = calendar_sync.run(None, trigger="manual")

    assert entry["ok"] is False
    assert "API Key" in entry["error"]


def test_auto_slot_supports_all_schedule_options() -> None:
    morning = datetime(2026, 10, 19, 8, 0)
    afternoon = datetime(2026, 10, 19, 15, 0)

    assert _auto_slot(morning, "00:00") == "2026-10-19T00"
    assert _auto_slot(morning, "12:00") is None
    assert _auto_slot(afternoon, "00:00") is None
    assert _auto_slot(afternoon, "12:00") == "2026-10-19T12"
    assert _auto_slot(morning, "both") == "2026-10-19T00"
    assert _auto_slot(afternoon, "both") == "2026-10-19T12"


def test_schedule_config_exposes_value_and_label() -> None:
    root = User(
        id="u_schedule",
        nickname="系统管理员",
        role="system_admin",
        key="jz_schedule",
        created_at=now_iso(),
    )

    calendar_sync.configure(root, SyncConfigUpdate(schedule="00:00"))
    status = calendar_sync.status(root)

    assert status["schedule"] == "00:00"
    assert status["schedule_label"] == "每天 00:00"

def test_scheduler_tracks_calendar_and_replays_independently() -> None:
    slot = "2026-10-19T00"
    config = {
        "schedule_enabled": True,
        "replay_enabled": False,
        "last_schedule_auto_slot": None,
        "last_replay_auto_slot": None,
    }

    assert _due_pipelines(config, slot) == ["schedule"]
    config["schedule_enabled"] = False
    config["replay_enabled"] = True
    assert _due_pipelines(config, slot) == ["replay"]
    config["last_replay_auto_slot"] = slot
    assert _due_pipelines(config, slot) == []
