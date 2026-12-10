from __future__ import annotations

from fastapi import APIRouter, File, UploadFile
from fastapi.responses import JSONResponse

from app.deps import CurrentUser, EggWriter, IntroWriter, ProfileWriter, SettingsWriter, require_can
from app.errors import Invalid, NotFound
from app.models.activity import ActivityConfig, ActivityUpdate
from app.models.settings import (
    EggPoint,
    EggResolveRequest,
    EggsUpdate,
    BilibiliProfileImportRequest,
    IntroContent,
    IntroUpdate,
    SiteSettings,
    SiteSettingsUpdate,
)
from app.permissions import Action
from app.services import activity as activity_service
from app.services import audit, backup, bilibili, settings as settings_service
from app.storage.seeds import songs_store

router = APIRouter(prefix="/api/admin", tags=["admin:settings"])

MAX_UPLOAD_BYTES = 2 * 1024 * 1024
_UPLOAD_SUFFIXES = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
}


async def _read_image(file: UploadFile) -> tuple[bytes, str]:
    suffix = _UPLOAD_SUFFIXES.get((file.content_type or "").lower())
    if suffix is None:
        raise Invalid("只支持 PNG / JPEG / WebP 图片")
    data = await file.read()
    if not data:
        raise Invalid("文件是空的")
    if len(data) > MAX_UPLOAD_BYTES:
        raise Invalid("图片不能超过 2MB")
    return data, suffix


@router.get("/settings", response_model=SiteSettings)
def get_settings(actor: CurrentUser) -> SiteSettings:
    return settings_service.get()

@router.patch("/settings", response_model=SiteSettings)
def update_settings(
    payload: SiteSettingsUpdate, actor: CurrentUser
) -> SiteSettings:
    return settings_service.update(actor, payload)

@router.patch("/settings/intro", response_model=IntroContent)
def update_intro(payload: IntroUpdate, actor: IntroWriter) -> IntroContent:
    return settings_service.update_intro(actor, payload)

@router.post("/settings/intro/idcard")
async def upload_intro_idcard(actor: IntroWriter, file: UploadFile = File(...)) -> dict:
    data, suffix = await _read_image(file)
    filename = settings_service.store_image(data, suffix, prefix="idcard")
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="settings.idcard_upload",
        target=filename,
        detail={"bytes": len(data)},
    )
    return {"filename": filename}

@router.get("/settings/activity", response_model=ActivityConfig)
def get_activity(actor: CurrentUser) -> ActivityConfig:
    return settings_service.get().activity

@router.put("/settings/activity", response_model=ActivityConfig)
async def update_activity(payload: ActivityUpdate, actor: SettingsWriter) -> ActivityConfig:
    return await activity_service.update(actor, payload)

@router.patch("/settings/eggs", response_model=list[EggPoint])
def update_eggs(payload: EggsUpdate, actor: EggWriter) -> list[EggPoint]:
    return settings_service.update_eggs(actor, payload)

@router.post("/settings/eggs/upload")
async def upload_egg_image(actor: EggWriter, file: UploadFile = File(...)) -> dict:
    data, suffix = await _read_image(file)
    filename = settings_service.store_image(data, suffix)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="settings.egg_upload",
        target=filename,
        detail={"bytes": len(data)},
    )
    return {"filename": filename}

@router.post("/settings/profile/avatar")
async def upload_profile_avatar(actor: ProfileWriter, file: UploadFile = File(...)) -> dict:
    data, suffix = await _read_image(file)
    filename = settings_service.store_image(data, suffix, prefix="avatar")
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="settings.avatar_upload",
        target=filename,
        detail={"bytes": len(data)},
    )
    return {"filename": filename}

@router.post("/settings/profile/hover-avatar")
async def upload_hover_avatar(actor: ProfileWriter, file: UploadFile = File(...)) -> dict:
    data, suffix = await _read_image(file)
    filename = settings_service.store_image(data, suffix, prefix="hover-avatar")
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="settings.hover_avatar_upload",
        target=filename,
        detail={"bytes": len(data)},
    )
    return {"filename": filename}

@router.post("/settings/profile/favicon")
async def upload_favicon(actor: ProfileWriter, file: UploadFile = File(...)) -> dict:
    data, suffix = await _read_image(file)
    filename = settings_service.store_image(data, suffix, prefix="favicon")
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="settings.favicon_upload",
        target=filename,
        detail={"bytes": len(data)},
    )
    return {"filename": filename}

@router.post("/settings/profile/import-bilibili")
async def import_bilibili_profile(
    payload: BilibiliProfileImportRequest, actor: ProfileWriter
) -> dict:
    return await bilibili.import_profile_from_link(payload.link)

@router.post("/settings/background")
async def upload_background(actor: SettingsWriter, file: UploadFile = File(...)) -> dict:
    data, suffix = await _read_image(file)
    filename = settings_service.store_image(data, suffix, prefix="background")
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="settings.background_upload",
        target=filename,
        detail={"bytes": len(data)},
    )
    return {"filename": filename}

@router.post("/settings/eggs/resolve")
async def resolve_egg_video(payload: EggResolveRequest, actor: EggWriter) -> dict:
    result = await bilibili.resolve(payload.url)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="settings.egg_resolve",
        target=result.get("bvid", ""),
        detail={"cached": result.get("cached", False)},
    )
    return result

@router.get("/audit")
def get_audit(actor: CurrentUser, limit: int = 100) -> dict:
    require_can(Action.SETTINGS_WRITE, actor)
    return {"entries": audit.tail(min(max(limit, 1), 500))}

@router.get("/backups")
def get_backups(actor: CurrentUser) -> dict:
    require_can(Action.SETTINGS_WRITE, actor)
    doc = songs_store.snapshot()
    return {
        "backups": backup.list_backups(),
        "current_revision": doc.get("revision", 0),
    }

@router.post("/backups/{filename}/restore")
def restore_backup(filename: str, actor: SettingsWriter) -> dict:
    payload = backup.restore_backup(filename)
    incoming = payload.get("songs")
    if not isinstance(incoming, list):
        raise NotFound("备份内容里没有歌曲列表")

    from app.services import songs

    count = songs.replace_all(actor, incoming, source="restore")
    return {"ok": True, "restored": count}

@router.get("/export")
def export_all(actor: SettingsWriter) -> JSONResponse:
    return JSONResponse(
        content={
            "songs": songs_store.snapshot().get("songs", []),
            "settings": settings_service.get().model_dump(mode="json"),
        },
        headers={"Content-Disposition": 'attachment; filename="songlist-export.json"'},
    )
