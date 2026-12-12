from __future__ import annotations

import hashlib
import logging
import re
from urllib.parse import urlsplit, urlunsplit

import httpx
from botocore.exceptions import BotoCoreError, ClientError

from app.config import settings
from app.errors import Invalid, UpstreamUnavailable
from app.models.activity import ActivityConfig, ActivityContent, ActivityImage, ActivityUpdate
from app.models.user import User
from app.services import audit
from app.services import settings as settings_service
from app.services.bilibili import image_suffix, normalize_image_url
from app.services.object_storage import ObjectStorageNotConfigured, object_storage
from app.storage import paths
from app.storage.seeds import settings_store
from app.util import now_iso

OPUS_API = "https://api.bilibili.com/x/polymer/web-dynamic/v1/opus/detail"
MAX_IMAGE_BYTES = 10 * 1024 * 1024
ACTIVITY_ASSET_RE = re.compile(r"^activity-[0-9a-f]{12}\.(png|jpg|jpeg|webp|avif)$")
ACTIVITY_CONTENT_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".avif": "image/avif",
}
logger = logging.getLogger(__name__)
_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Referer": "https://www.bilibili.com/",
}
_OPUS_PATH = re.compile(r"^/opus/(\d+)(?:/)?$")
_SHORT_OPUS_PATH = re.compile(r"^/(\d+)(?:/)?$")


def store_activity_image(data: bytes, suffix: str) -> str:
    if not object_storage.configured:
        return settings_service.store_image(data, suffix, prefix="activity")
    digest = hashlib.sha256(data).hexdigest()[:12]
    filename = f"activity-{digest}{suffix}"
    object_storage.put_bytes(
        filename,
        data,
        content_type=ACTIVITY_CONTENT_TYPES[suffix],
        cache_control="public, max-age=31536000, immutable",
    )
    return filename


def drop_activity_assets(names: set[str]) -> None:
    if not object_storage.configured:
        settings_service.drop_assets(names)
        return
    for name in sorted(names):
        if not ACTIVITY_ASSET_RE.fullmatch(name):
            continue
        try:
            object_storage.delete(name)
        except (BotoCoreError, ClientError) as exc:
            logger.warning("删除活动图片 %s 失败：%s", name, exc)


def activity_asset_url(filename: str) -> str | None:
    if not object_storage.configured or not ACTIVITY_ASSET_RE.fullmatch(filename):
        return None
    return object_storage.presigned_get(filename, expires_seconds=300)


def migrate_activity_assets() -> dict[str, int]:
    if not object_storage.configured:
        raise ObjectStorageNotConfigured("未配置对象存储，活动图片继续保存在本机")
    uploaded = 0
    already_current = 0
    for path in sorted(paths.assets_dir().glob("activity-*")):
        if not path.is_file() or not ACTIVITY_ASSET_RE.fullmatch(path.name):
            continue
        size = path.stat().st_size
        try:
            metadata = object_storage.head(path.name)
            if metadata["size"] == size:
                already_current += 1
                continue
        except ClientError as exc:
            code = str(exc.response.get("Error", {}).get("Code") or "")
            status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
            if status != 404 and code not in {"404", "NoSuchKey", "NotFound"}:
                raise
        object_storage.put_bytes(
            path.name,
            path.read_bytes(),
            content_type=ACTIVITY_CONTENT_TYPES[path.suffix.lower()],
            cache_control="public, max-age=31536000, immutable",
        )
        if object_storage.head(path.name)["size"] != size:
            raise RuntimeError(f"活动图片 {path.name} 上传后校验失败")
        uploaded += 1
    return {"uploaded": uploaded, "already_current": already_current}


def parse_opus_link(raw: str) -> tuple[str, str]:
    text = (raw or "").strip()
    if not text:
        raise Invalid("请填写 B 站动态链接")
    if "://" not in text:
        text = f"https://{text}"
    parts = urlsplit(text)
    host = (parts.hostname or "").lower().rstrip(".")
    if (
        parts.scheme not in {"http", "https"}
        or parts.port is not None
        or parts.username is not None
        or parts.password is not None
    ):
        raise Invalid("B 站动态链接格式不正确")
    match = None
    if host in {"www.bilibili.com", "bilibili.com"}:
        match = _OPUS_PATH.match(parts.path)
    elif host == "t.bilibili.com":
        match = _SHORT_OPUS_PATH.match(parts.path)
    if match is None:
        raise Invalid("请填写有效的 B 站动态链接")
    opus_id = match.group(1)
    return urlunsplit(("https", "www.bilibili.com", f"/opus/{opus_id}", parts.query, "")), opus_id


def content_images(content: ActivityContent | None) -> set[str]:
    if content is None:
        return set()
    return {
        filename
        for image in content.images
        for filename in (image.filename, image.thumb_filename)
        if filename.startswith("activity-")
    }


def public_payload(config: ActivityConfig) -> dict:
    ready = config.enabled and bool(config.link) and config.content is not None
    return {
        "enabled": ready,
        "button_text": config.button_text,
        "show_delay_seconds": config.show_delay_seconds,
        "restore_filter_on_open": config.restore_filter_on_open,
        "link": config.link,
        "content": config.content.model_dump(mode="json") if ready else None,
    }


def _text_of(paragraph: dict) -> str:
    nodes = (paragraph.get("text") or {}).get("nodes") or []
    parts = []
    for node in nodes:
        word = (node.get("word") or {}).get("words")
        if word:
            parts.append(str(word))
            continue
        rich = (node.get("rich") or {}).get("text")
        if rich:
            parts.append(str(rich))
    return "".join(parts)


def _download_name(data: bytes, suffix: str) -> str:
    return store_activity_image(data, suffix)


async def _download_image(client: httpx.AsyncClient, url: str, downloaded: set[str]) -> str:
    response = await client.get(url, headers=_HEADERS)
    response.raise_for_status()
    declared = response.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > MAX_IMAGE_BYTES:
        raise UpstreamUnavailable("动态图片超过 10MB，无法保存")
    data = response.content
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise UpstreamUnavailable("动态图片为空或超过 10MB")
    suffix = image_suffix(response.headers.get("content-type", ""), url)
    if suffix is None:
        raise UpstreamUnavailable("动态图片格式不受支持")
    filename = _download_name(data, suffix)
    downloaded.add(filename)
    return filename


async def fetch_content(link: str, *, preserve: set[str] | None = None) -> ActivityContent:
    normalized, opus_id = parse_opus_link(link)
    preserved = preserve or set()
    downloaded: set[str] = set()
    try:
        async with httpx.AsyncClient(
            timeout=settings.bilibili_timeout,
            follow_redirects=True,
        ) as client:
            response = await client.get(OPUS_API, params={"id": opus_id}, headers=_HEADERS)
            response.raise_for_status()
            payload = response.json()
            if payload.get("code") != 0:
                raise UpstreamUnavailable(
                    f"读取 B 站动态失败：{payload.get('message') or payload.get('msg') or '接口暂不可用'}"
                )
            item = (payload.get("data") or {}).get("item") or {}
            raw_modules = item.get("modules") or []
            modules = list(raw_modules.values()) if isinstance(raw_modules, dict) else raw_modules
            title = next(
                (
                    str((module.get("module_title") or {}).get("text") or "").strip()
                    for module in modules
                    if isinstance(module, dict) and (module.get("module_title") or {}).get("text")
                ),
                "",
            )
            paragraphs = [
                paragraph
                for module in modules
                if isinstance(module, dict)
                for paragraph in ((module.get("module_content") or {}).get("paragraphs") or [])
            ]
            body = "\n".join(
                text
                for paragraph in paragraphs
                if paragraph.get("para_type") == 1
                if (text := _text_of(paragraph).strip())
            ).strip()
            pictures = [
                picture
                for paragraph in paragraphs
                if paragraph.get("para_type") == 2
                for picture in ((paragraph.get("pic") or {}).get("pics") or [])
            ]
            if not title and not body and not pictures:
                raise Invalid("这条动态没有可展示的标题、正文或图片")
            images = []
            for picture in pictures:
                source = normalize_image_url(str(picture.get("url") or ""))
                if source is None:
                    raise UpstreamUnavailable("动态里包含不支持的图片地址")
                filename = await _download_image(client, source, downloaded)
                width = int(picture.get("width") or 0)
                height = int(picture.get("height") or 0)
                parts = urlsplit(source)
                style = "!header" if height > width else "1e_1c"
                thumb_url = urlunsplit(
                    (parts.scheme, parts.netloc, f"{parts.path}@264w_264h_{style}", parts.query, "")
                )
                thumb_filename = await _download_image(client, thumb_url, downloaded)
                images.append(
                    ActivityImage(
                        filename=filename,
                        thumb_filename=thumb_filename,
                        width=width,
                        height=height,
                    )
                )
    except UpstreamUnavailable:
        drop_activity_assets(downloaded - preserved)
        raise
    except (httpx.HTTPError, ValueError, TypeError, OSError) as exc:
        drop_activity_assets(downloaded - preserved)
        raise UpstreamUnavailable("读取 B 站动态失败，请稍后重试", detail=str(exc)) from exc

    return ActivityContent(
        opus_id=opus_id,
        title=title or str((item.get("basic") or {}).get("title") or "B站动态"),
        body=body,
        images=images,
        fetched_at=now_iso(),
    )


async def update(actor: User, payload: ActivityUpdate) -> ActivityConfig:
    current = settings_service.get().activity
    changes = payload.model_dump(exclude_unset=True, exclude_none=True)
    refresh = bool(changes.pop("refresh", False))
    candidate = current.model_copy(update=changes)
    if candidate.enabled and not candidate.link:
        raise Invalid("开启活动按钮前，请填写 B 站动态链接")

    if not candidate.link:
        candidate.link = ""
        candidate.content = None
    else:
        normalized, _ = parse_opus_link(candidate.link)
        candidate.link = normalized
        if refresh or normalized != current.link or candidate.content is None:
            candidate.content = await fetch_content(
                normalized,
                preserve=content_images(current.content),
            )
        if candidate.enabled and candidate.content is None:
            raise Invalid("请先读取并保存动态内容")

    resolved = ActivityConfig.model_validate(candidate.model_dump(mode="json"))

    def mutate(doc: dict) -> None:
        doc["activity"] = resolved.model_dump(mode="json")
        doc["updated_at"] = now_iso()
        doc["updated_by"] = actor.id
        doc["revision"] = doc.get("revision", 0) + 1

    settings_store.update(mutate)
    drop_activity_assets(content_images(current.content) - content_images(resolved.content))
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="settings.activity",
        detail={
            "enabled": resolved.enabled,
            "link": resolved.link,
            "images": len(resolved.content.images) if resolved.content else 0,
        },
    )
    return resolved
