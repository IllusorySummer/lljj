from __future__ import annotations

import json

import pytest
from pydantic import ValidationError

from app.errors import NotFound
from app.models.calendar import SessionCreate, SessionUpdate
from app.models.user import User
from app.services import calendar
from app.storage import paths
from app.util import now_iso


@pytest.fixture
def actor() -> User:
    return User(
        id="u_calendartest",
        nickname="日历测试",
        role="system_admin",
        key="jz_calendartest",
        created_at=now_iso(),
    )

@pytest.fixture
def legacy_file() -> None:
    payload = {
        "updated_at": "2026-10-11T00:00:00+00:00",
        "sessions": [
            {"date": "2025-07-10", "time": "20:00", "cat": "sing", "special": False, "plan": False},
            {"date": "2025-07-09", "time": "19:00", "cat": "chat", "special": True, "plan": False},
        ],
    }
    paths.calendar_file().write_text(json.dumps(payload), encoding="utf-8")

def test_legacy_sessions_gain_ids_on_first_read(actor: User, legacy_file: None) -> None:
    sessions = calendar.list_admin()

    assert len(sessions) == 2
    assert all(session.id for session in sessions)
    ids = [session.id for session in sessions]
    assert len(set(ids)) == 2

    again = calendar.list_admin()
    assert [session.id for session in again] == ids

    raw = json.loads(paths.calendar_file().read_text(encoding="utf-8"))
    assert all("plan" not in item for item in raw["sessions"])

def test_list_is_sorted_by_date_and_time(actor: User, legacy_file: None) -> None:
    sessions = calendar.list_admin()

    assert [(s.date, s.time) for s in sessions] == [("2025-07-09", "19:00"), ("2025-07-10", "20:00")]

def test_create_appends_a_session(actor: User) -> None:
    created = calendar.create(actor, SessionCreate(
        date="2026-10-12",
        time="21:30",
        cat="game",
        special=True,
        title="联动回",
        bvid="https://www.bilibili.com/video/BV1ejGgzvE1s",
    ))

    assert created.id.startswith("c_")
    assert created.bvid == "BV1ejGgzvE1s"
    assert calendar.list_admin()[0].id == created.id

def test_create_rejects_bad_date(actor: User) -> None:
    with pytest.raises(ValidationError):
        SessionCreate(date="2026-13-01", time="20:00", cat="sing")

def test_create_rejects_bad_time(actor: User) -> None:
    with pytest.raises(ValidationError):
        SessionCreate(date="2026-10-12", time="25:00", cat="sing")

def test_create_rejects_garbage_bvid(actor: User) -> None:
    with pytest.raises(ValidationError):
        SessionCreate(date="2026-10-12", time="20:00", cat="sing", bvid="随便一段文字")

def test_update_patches_only_sent_fields(actor: User) -> None:
    created = calendar.create(actor, SessionCreate(date="2026-10-12", time="20:00", cat="sing"))

    updated = calendar.update(actor, created.id, SessionUpdate(cat="chat", title="改标题"))

    assert updated.cat == "chat"
    assert updated.title == "改标题"
    assert updated.date == "2026-10-12"
    assert calendar.list_admin()[0].cat == "chat"

def test_update_can_clear_optional_fields(actor: User) -> None:
    created = calendar.create(actor, SessionCreate(
        date="2026-10-12", time="20:00", cat="sing", title="有标题", bvid="BV1ejGgzvE1s",
    ))

    updated = calendar.update(actor, created.id, SessionUpdate(title=None, bvid=None))

    assert updated.title is None
    assert updated.bvid is None

def test_update_missing_session_raises(actor: User) -> None:
    with pytest.raises(NotFound):
        calendar.update(actor, "c_不存在", SessionUpdate(cat="chat"))

def test_delete_removes_the_session(actor: User) -> None:
    created = calendar.create(actor, SessionCreate(date="2026-10-12", time="20:00", cat="sing"))

    calendar.delete(actor, created.id)

    assert calendar.list_admin() == []
    with pytest.raises(NotFound):
        calendar.delete(actor, created.id)
