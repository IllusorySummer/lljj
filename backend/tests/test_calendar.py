from __future__ import annotations

import json

import pytest
from fastapi import Response

from app.errors import NotFound
from app.routers.public import calendar_ics, get_calendar
from app.storage import paths
from app.storage.seeds import calendar_store, settings_store


@pytest.fixture(autouse=True)
def public_calendar() -> None:
    def enable(doc: dict) -> dict:
        doc["calendar"] = {**doc.get("calendar", {}), "public_enabled": True}
        return doc

    settings_store.update(enable)


def test_calendar_missing_file_reads_empty() -> None:
    assert get_calendar(Response()) == {"updated_at": None, "sessions": []}

def test_calendar_serves_the_file() -> None:
    payload = {
        "updated_at": "2026-10-11T00:00:00+00:00",
        "sessions": [
            {"date": "2025-07-09", "time": "19:00", "cat": "sing", "special": True},
            {"date": "2025-07-10", "time": "20:00", "cat": "sing", "special": False},
        ],
    }
    paths.calendar_file().write_text(json.dumps(payload), encoding="utf-8")

    doc = get_calendar(Response())

    assert doc["updated_at"] == "2026-10-11T00:00:00+00:00"
    assert len(doc["sessions"]) == 2
    assert doc["sessions"][0]["cat"] == "sing"

def test_calendar_broken_file_reads_empty() -> None:
    paths.calendar_file().write_text("这不是 JSON", encoding="utf-8")

    assert get_calendar(Response()) == {"updated_at": None, "sessions": []}

def test_calendar_bad_shape_reads_empty_sessions() -> None:
    paths.calendar_file().write_text('{"updated_at": "x", "sessions": "不是列表"}', encoding="utf-8")

    assert get_calendar(Response())["sessions"] == []

def test_calendar_ics_renders_events() -> None:
    calendar_store.update(lambda doc: {
        **doc,
        "updated_at": "2026-10-12T13:10:02+00:00",
        "sessions": [
            {"id": "c_1", "date": "2026-10-14", "time": "20:00", "cat": "sing", "special": False, "bvid": "BV1aaaaaaaa1", "title": "歌杂,标题"},
            {"id": "c_2", "date": "2026-10-17", "time": "13:30", "cat": "game", "special": True},
        ],
    })

    response = calendar_ics()
    text = bytes(response.body).decode("utf-8")

    assert response.media_type.startswith("text/calendar")
    assert text.startswith("BEGIN:VCALENDAR")
    assert text.count("BEGIN:VEVENT") == 2
    assert "X-WR-CALNAME:直播日历" in text
    assert "DTSTART;TZID=Asia/Shanghai:20261014T200000" in text
    assert "DTEND;TZID=Asia/Shanghai:20261014T230000" in text
    assert "SUMMARY:歌杂 20:00 · 歌杂\\,标题" in text
    assert "SUMMARY:游戏/特别活动 13:30" in text
    assert "URL:https://www.bilibili.com/video/BV1aaaaaaaa1" in text
    assert text.endswith("END:VCALENDAR\r\n")

def test_calendar_ics_skips_sessions_with_bad_time() -> None:
    calendar_store.update(lambda doc: {
        **doc,
        "sessions": [{"id": "c_1", "date": "2026-10-14", "time": "八点", "cat": "sing"}],
    })

    text = bytes(calendar_ics().body).decode("utf-8")
    assert "BEGIN:VEVENT" not in text


def test_public_calendar_can_be_hidden_without_deleting_admin_data() -> None:
    def disable(doc: dict) -> dict:
        doc["calendar"] = {**doc.get("calendar", {}), "public_enabled": False}
        return doc

    settings_store.update(disable)
    calendar_store.update(
        lambda doc: {
            **doc,
            "sessions": [
                {"id": "c_1", "date": "2026-10-14", "time": "20:00", "cat": "sing"}
            ],
        }
    )

    with pytest.raises(NotFound):
        get_calendar(Response())
    with pytest.raises(NotFound):
        calendar_ics()
    assert len(calendar_store.snapshot()["sessions"]) == 1
