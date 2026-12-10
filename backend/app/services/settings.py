from __future__ import annotations

import hashlib
import logging
import re
from pathlib import Path
from urllib.parse import parse_qs, urlsplit, urlunsplit

from app.models.settings import (
    EggPoint,
    EggsUpdate,
    IntroContent,
    IntroUpdate,
    SiteSettings,
    SiteSettingsUpdate,
    UpstreamConfig,
)
from app.models.user import User
from app.permissions import Action, can
from app.errors import Forbidden
from app.errors import Invalid
from app.services import audit
from app.storage import paths
from app.storage.seeds import settings_store
from app.util import now_iso

logger = logging.getLogger(__name__)

IMAGE_SUFFIXES = {".png", ".webp", ".jpg", ".jpeg", ".avif"}
EGG_ASSET_RE = re.compile(r"^egg-[0-9a-f]{12}\.(png|jpg|jpeg|webp|avif)$")


def egg_images(eggs: list[dict]) -> set[str]:
    names: set[str] = set()
    for egg in eggs:
        for name in (egg.get("image"), egg.get("cover"), egg.get("avatar")):
            if isinstance(name, str) and EGG_ASSET_RE.match(name):
                names.add(name)
    return names

def drop_assets(names: set[str]) -> None:
    directory = paths.assets_dir()
    for name in sorted(names):
        try:
            (directory / name).unlink(missing_ok=True)
        except OSError as exc:
            logger.warning("删除彩蛋图片 %s 失败：%s", name, exc)


def get() -> SiteSettings:
    return SiteSettings.model_validate(settings_store.snapshot())

def public_payload(doc: SiteSettings, *, revision: int) -> dict:
    activity_ready = doc.activity.enabled and bool(doc.activity.link) and doc.activity.content is not None
    return {
        "title": doc.title,
        "revision": revision,
        "profile": doc.profile.model_dump(),
        "background_image": doc.background_image,
        "songlist": doc.songlist.model_dump(),
        "calendar": doc.calendar.model_dump(),
        "intro": doc.intro.model_dump(),
        "intro_enabled": doc.intro_enabled,
        "github_enabled": doc.github_enabled,
        "activity": {
            "enabled": activity_ready,
            "button_text": doc.activity.button_text,
            "show_delay_seconds": doc.activity.show_delay_seconds,
            "restore_filter_on_open": doc.activity.restore_filter_on_open,
            "link": doc.activity.link,
            "content": doc.activity.content.model_dump(mode="json") if activity_ready else None,
        },
        "eggs": [egg.model_dump(mode="json") for egg in doc.eggs] if doc.intro_enabled else [],
        "debut_date": doc.debut_date,
    }

def parse_starbot_link(raw: str) -> dict[str, str]:
    text = (raw or "").strip()
    if not text:
        raise Invalid("请填写 StarBot 链接")
    if "://" not in text:
        text = f"https://{text}"
    parts = urlsplit(text)
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.port is not None:
        raise Invalid("StarBot 链接格式不正确")
    host = parts.hostname.lower().rstrip(".")
    uid = ""
    for value in parse_qs(parts.query).get("uid", []):
        if value.strip().isdigit():
            uid = value.strip()
            break
    if not uid:
        for segment in reversed([item for item in parts.path.split("/") if item]):
            if segment.isdigit():
                uid = segment
                break
    if not uid:
        raise Invalid("无法从 StarBot 链接中解析 UID")
    return {
        "host": host,
        "uid": uid,
        "link": urlunsplit(("https", host, parts.path or "/", parts.query, "")),
    }


def update(actor: User, payload: SiteSettingsUpdate) -> SiteSettings:
    changes = payload.model_dump(exclude_unset=True, exclude_none=True)
    profile_fields = {"title", "profile", "favicon_image", "songlist", "github_enabled"}
    settings_fields = {"background_image", "calendar", "backend", "upstream"}
    intro_fields = {"debut_date"}
    if profile_fields.intersection(changes):
        if not can(actor, Action.PROFILE_WRITE):
            raise Forbidden()
    if settings_fields.intersection(changes):
        if not can(actor, Action.SETTINGS_WRITE):
            raise Forbidden()
    if intro_fields.intersection(changes):
        if not can(actor, Action.INTRO_WRITE):
            raise Forbidden()
    if "upstream" in changes and changes["upstream"].get("link"):
        changes["upstream"].update(parse_starbot_link(changes["upstream"]["link"]))
    SiteSettings.model_validate({**get().model_dump(mode="json"), **changes})

    holder: dict = {}

    def mutate(doc: dict) -> None:
        doc.update(changes)
        doc["updated_at"] = now_iso()
        doc["updated_by"] = actor.id
        doc["revision"] = doc.get("revision", 0) + 1
        holder.update(doc)

    settings_store.update(mutate)

    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="settings.update",
        detail={"fields": sorted(payload.model_dump(exclude_unset=True, exclude_none=True))},
    )
    return SiteSettings.model_validate(holder)

def update_upstream(actor: User, payload: UpstreamConfig) -> UpstreamConfig:
    changes = payload.model_dump(mode="json")
    if changes.get("link"):
        changes.update(parse_starbot_link(changes["link"]))
    resolved = UpstreamConfig.model_validate(changes).model_dump(mode="json")

    def mutate(doc: dict) -> None:
        doc["upstream"] = resolved
        doc["updated_at"] = now_iso()
        doc["updated_by"] = actor.id
        doc["revision"] = doc.get("revision", 0) + 1

    settings_store.update(mutate)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="sync.config",
        detail={"fields": ["upstream"]},
    )
    return UpstreamConfig.model_validate(resolved)

def update_intro(actor: User, payload: IntroUpdate) -> IntroContent:
    changes = payload.model_dump(exclude_unset=True, exclude_none=True)
    content_changes = {key: value for key, value in changes.items() if key in ("title", "body", "idcard_image")}
    merged = {**get().intro.model_dump(), **content_changes}
    resolved = IntroContent.model_validate(merged).model_dump(mode="json")
    holder: dict = {}

    def mutate(doc: dict) -> None:
        doc["intro"] = resolved
        if "enabled" in changes:
            doc["intro_enabled"] = changes["enabled"]
        if "debut_date" in changes:
            doc["debut_date"] = changes["debut_date"]
        doc["updated_at"] = now_iso()
        doc["updated_by"] = actor.id
        doc["revision"] = doc.get("revision", 0) + 1
        holder.update(resolved)

    settings_store.update(mutate)

    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="settings.intro",
        detail={"fields": sorted(changes)},
    )
    return IntroContent.model_validate(holder)

def update_eggs(actor: User, payload: EggsUpdate) -> list[EggPoint]:
    resolved = [egg.model_dump(mode="json") for egg in payload.eggs]
    holder: dict = {}

    def mutate(doc: dict) -> None:
        previous = doc.get("eggs") or []
        holder["orphans"] = egg_images(previous) - egg_images(resolved)
        doc["eggs"] = resolved
        doc["updated_at"] = now_iso()
        doc["updated_by"] = actor.id
        doc["revision"] = doc.get("revision", 0) + 1
        holder["eggs"] = resolved

    settings_store.update(mutate)

    orphans = holder.get("orphans") or set()
    drop_assets(orphans)

    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="settings.eggs",
        detail={"count": len(resolved), "dropped": sorted(orphans)},
    )
    return [EggPoint.model_validate(egg) for egg in resolved]

def store_image(data: bytes, suffix: str, *, prefix: str = "egg") -> str:
    digest = hashlib.sha256(data).hexdigest()[:12]
    filename = f"{prefix}-{digest}{suffix}"
    destination = paths.assets_dir() / filename
    destination.parent.mkdir(parents=True, exist_ok=True)
    if not destination.is_file():
        destination.write_bytes(data)
    return filename

def is_allowed_asset(filename: str) -> bool:
    if not filename or filename != Path(filename).name:
        return False
    if Path(filename).suffix.lower() not in IMAGE_SUFFIXES:
        return False
    return (paths.assets_dir() / filename).is_file()

def upstream_config() -> UpstreamConfig:
    return get().upstream

def record_sync(
    *,
    ok: bool,
    upstream_count: int,
    local_count: int,
    added: int,
    linked: int,
    message: str,
    merged: int = 0,
    resolved: int = 0,
    deleted: int = 0,
) -> None:
    def mutate(doc: dict) -> None:
        doc["last_sync"] = {
            "at": now_iso(),
            "ok": ok,
            "upstream_count": upstream_count,
            "local_count": local_count,
            "added": added,
            "merged": merged,
            "resolved": resolved,
            "deleted": deleted,
            "linked": linked,
            "message": message,
        }
        doc["revision"] = doc.get("revision", 0) + 1

    settings_store.update(mutate)
