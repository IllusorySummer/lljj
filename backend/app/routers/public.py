from __future__ import annotations

import hashlib
import json
import logging

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import FileResponse

from app.branding import streamer_name
from app.errors import NotFound
from app.models.auth import SetupStatus
from app.models.live import LiveStatus
from app.services import calendar as calendar_service
from app.services import live, settings as settings_service, songs, users
from app.storage import paths
from app.storage.seeds import songs_store

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["public"])


@router.get("/health")
def health() -> dict:
    return {"ok": True}

@router.get("/favicon")
def favicon() -> FileResponse:
    config = settings_service.get()
    filename = config.favicon_image or config.profile.avatar
    if filename and settings_service.is_allowed_asset(filename):
        path = paths.assets_dir() / filename
    else:
        path = paths.frontend_out() / "icon.png"
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Favicon 不存在")
    return FileResponse(path, headers={"Cache-Control": "no-cache"})


@router.get("/live", response_model=LiveStatus)
def live_status(response: Response) -> LiveStatus:
    response.headers["Cache-Control"] = "no-cache"
    return live.cached()


@router.post("/live/refresh", response_model=LiveStatus)
async def live_refresh(response: Response) -> LiveStatus:
    response.headers["Cache-Control"] = "no-cache"
    return await live.refresh()


@router.get("/songs")
def list_songs(request: Request, response: Response) -> dict:
    payload, revision = songs.public_payload()
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    etag = f'W/"songs-{revision}-{digest}"'

    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag})

    response.headers["ETag"] = etag
    response.headers["Cache-Control"] = "no-cache"
    return payload


@router.get("/settings")
def get_settings(response: Response) -> dict:
    response.headers["Cache-Control"] = "no-cache"
    return settings_service.public_payload(
        settings_service.get(), revision=songs_store.snapshot().get("revision", 0)
    )


@router.get("/calendar")
def get_calendar(response: Response) -> dict:
    response.headers["Cache-Control"] = "no-cache"
    if not settings_service.get().calendar.public_enabled:
        raise NotFound("公开日历未开启")

    path = paths.calendar_file()
    if not path.is_file():
        return {"updated_at": None, "sessions": []}
    try:
        with open(path, encoding="utf-8") as handle:
            doc = json.load(handle)
    except (OSError, json.JSONDecodeError):
        logger.warning("calendar.json 读取失败", exc_info=True)
        return {"updated_at": None, "sessions": []}
    sessions = doc.get("sessions")
    return {
        "updated_at": doc.get("updated_at"),
        "sessions": sessions if isinstance(sessions, list) else [],
    }


@router.get("/calendar.ics")
def calendar_ics() -> Response:
    config = settings_service.get().calendar
    if not config.public_enabled:
        raise NotFound("公开日历未开启")
    return Response(
        content=calendar_service.build_ics(config=config),
        media_type="text/calendar; charset=utf-8",
        headers={"Cache-Control": "no-cache"},
    )


@router.get("/setup/status", response_model=SetupStatus)
def setup_status() -> SetupStatus:
    builtin = users.find_builtin()
    doc = settings_service.get()
    return SetupStatus(
        bootstrapped=builtin is not None,
        site_title=doc.title,
        streamer_name=streamer_name(),
    )
