from __future__ import annotations

from fastapi import APIRouter

from app.deps import CalendarSyncConfigurer, CalendarWriter
from app.models.calendar import (
    CalendarSession,
    SessionAdminPage,
    SessionCreate,
    SessionUpdate,
    SyncConfigUpdate,
)
from app.services import calendar
from app.services import calendar_sync

router = APIRouter(prefix="/api/admin/calendar", tags=["admin:calendar"])


@router.get("", response_model=SessionAdminPage)
def list_sessions(actor: CalendarWriter) -> SessionAdminPage:
    sessions = calendar.list_admin()
    return SessionAdminPage(
        total=len(sessions),
        updated_at=calendar.updated_at(),
        sessions=sessions,
    )

@router.post("", response_model=CalendarSession, status_code=201)
def create_session(payload: SessionCreate, actor: CalendarWriter) -> CalendarSession:
    return calendar.create(actor, payload)

@router.patch("/{session_id}", response_model=CalendarSession)
def update_session(
    session_id: str, payload: SessionUpdate, actor: CalendarWriter
) -> CalendarSession:
    return calendar.update(actor, session_id, payload)

@router.delete("/{session_id}")
def delete_session(session_id: str, actor: CalendarWriter) -> dict:
    calendar.delete(actor, session_id)
    return {"ok": True}

@router.get("/sync")
def sync_status(actor: CalendarWriter) -> dict:
    return calendar_sync.status(actor)

@router.put("/sync")
def sync_configure(payload: SyncConfigUpdate, actor: CalendarSyncConfigurer) -> dict:
    return calendar_sync.configure(actor, payload)

@router.post("/sync/test-ai/{pipeline}")
def sync_test_ai(
    pipeline: str, payload: SyncConfigUpdate, actor: CalendarSyncConfigurer
) -> dict:
    return calendar_sync.test_ai_config(pipeline, payload)

@router.post("/sync/test-cookies")
def sync_test_cookies(payload: SyncConfigUpdate, actor: CalendarSyncConfigurer) -> dict:
    return calendar_sync.test_cookies(payload.cookies or "")

@router.post("/sync/run")
def sync_run(actor: CalendarWriter) -> dict:
    return calendar_sync.run(actor, trigger="manual")

@router.post("/sync/run/{pipeline}")
def sync_run_pipeline(pipeline: str, actor: CalendarWriter) -> dict:
    if pipeline not in {"schedule", "replay"}:
        from app.errors import NotFound

        raise NotFound("同步类型不存在")
    return calendar_sync.run(actor, trigger="manual", pipeline=pipeline)

@router.get("/sync/logs")
def sync_logs(actor: CalendarWriter) -> dict:
    return {"logs": calendar_sync.logs()}
