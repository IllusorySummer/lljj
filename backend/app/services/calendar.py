from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.errors import NotFound
from app.models.calendar import CalendarSession, SessionCreate, SessionUpdate
from app.models.settings import CalendarConfig
from app.models.user import User
from app.security import generate_calendar_id
from app.services import audit
from app.services import settings as settings_service
from app.storage.seeds import calendar_store
from app.util import now_iso

_ICS_CAT_LABEL = {"sing": "歌杂", "chat": "聊天", "game": "游戏", "other": "其它"}


def _doc() -> dict:
    doc = calendar_store.load()
    sessions = doc.get("sessions", [])
    if not any(not item.get("id") or "plan" in item for item in sessions):
        return doc

    def assign(draft: dict) -> None:
        for item in draft.get("sessions", []):
            if not item.get("id"):
                item["id"] = generate_calendar_id()
            item.pop("plan", None)

    return calendar_store.update(assign)

def _ordered(doc: dict) -> list[dict]:
    return sorted(
        doc.get("sessions", []),
        key=lambda item: (item.get("date", ""), item.get("time", ""), item.get("id", "")),
    )

def list_admin() -> list[CalendarSession]:
    return [CalendarSession.model_validate(item) for item in _ordered(_doc())]

def updated_at() -> str | None:
    return _doc().get("updated_at")

def _ics_escape(text: str) -> str:
    return (
        text.replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
    )

def _ics_dtstamp(updated_at: str | None) -> str:
    try:
        moment = datetime.fromisoformat(str(updated_at))
    except ValueError:
        moment = datetime.now(tz=timezone.utc)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")

def build_ics(doc: dict | None = None, config: CalendarConfig | None = None) -> str:
    doc = _doc() if doc is None else doc
    config = config or settings_service.get().calendar
    dtstamp = _ics_dtstamp(doc.get("updated_at"))
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//suzuka-songlist//live-calendar//CN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        f"X-WR-CALNAME:{_ics_escape(config.name)}",
        "X-WR-TIMEZONE:Asia/Shanghai",
        "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
        "BEGIN:VTIMEZONE",
        "TZID:Asia/Shanghai",
        "BEGIN:STANDARD",
        "DTSTART:19700101T000000",
        "TZOFFSETFROM:+0800",
        "TZOFFSETTO:+0800",
        "TZNAME:CST",
        "END:STANDARD",
        "END:VTIMEZONE",
    ]
    for item in _ordered(doc):
        try:
            start = datetime.strptime(f"{item['date']} {item['time']}", "%Y-%m-%d %H:%M")
        except (KeyError, ValueError):
            continue
        label = _ICS_CAT_LABEL.get(item.get("cat"), "其它")
        if item.get("special"):
            label = f"{label}/特别活动"
        summary = f"{label} {item['time']}"
        if item.get("title"):
            summary = f"{summary} · {item['title']}"
        lines += [
            "BEGIN:VEVENT",
            f"UID:{item.get('id') or summary}@suzuka-songlist",
            f"DTSTAMP:{dtstamp}",
            f"DTSTART;TZID=Asia/Shanghai:{start.strftime('%Y%m%dT%H%M%S')}",
            f"DTEND;TZID=Asia/Shanghai:{(start + timedelta(minutes=config.duration_minutes)).strftime('%Y%m%dT%H%M%S')}",
            f"SUMMARY:{_ics_escape(summary)}",
        ]
        if item.get("bvid"):
            lines.append(f"URL:https://www.bilibili.com/video/{item['bvid']}")
        lines.append("END:VEVENT")
    lines.append("END:VCALENDAR")
    return "\r\n".join(lines) + "\r\n"

def create(actor: User, payload: SessionCreate) -> CalendarSession:
    _doc()
    session = CalendarSession(id=generate_calendar_id(), **payload.model_dump())

    def mutate(doc: dict) -> None:
        doc.setdefault("sessions", []).append(session.model_dump(mode="json"))
        doc["updated_at"] = now_iso()

    calendar_store.update(mutate)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="calendar.create",
        target=session.id,
        detail={"date": session.date, "time": session.time, "cat": session.cat},
    )
    return session

def update(actor: User, session_id: str, payload: SessionUpdate) -> CalendarSession:
    _doc()
    changes = payload.model_dump(exclude_unset=True)
    holder: dict = {}

    def mutate(doc: dict) -> None:
        target = next(
            (item for item in doc.get("sessions", []) if item.get("id") == session_id),
            None,
        )
        if target is None:
            raise NotFound("场次不存在")
        target.update(changes)
        doc["updated_at"] = now_iso()
        holder.update(target)

    calendar_store.update(mutate)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="calendar.update",
        target=session_id,
        detail={"fields": sorted(changes)},
    )
    return CalendarSession.model_validate(holder)

def delete(actor: User, session_id: str) -> None:
    _doc()

    def mutate(doc: dict) -> None:
        sessions = doc.get("sessions", [])
        kept = [item for item in sessions if item.get("id") != session_id]
        if len(kept) == len(sessions):
            raise NotFound("场次不存在")
        doc["sessions"] = kept
        doc["updated_at"] = now_iso()

    calendar_store.update(mutate)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="calendar.delete",
        target=session_id,
    )
