from __future__ import annotations

import asyncio
import json
import logging
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import urljoin, urlsplit, urlunsplit

import httpx

from app.config import settings
from app.errors import Invalid, UpstreamUnavailable
from app.services import settings as settings_service
from app.storage import paths
from app.storage.jsonstore import atomic_write_json
from app.util import now, now_iso, parse_iso

logger = logging.getLogger(__name__)

VIEW_API = "https://api.bilibili.com/x/web-interface/view"
PAGE_DOMAINS = ("bilibili.com", "b23.tv")
SHORT_DOMAINS = ("b23.tv",)
IMAGE_HOST_SUFFIX = ".hdslb.com"
BV_RE = re.compile(r"^BV[0-9A-Za-z]{10}$")
BV_IN_URL_RE = re.compile(r"(?<![0-9A-Za-z])BV[0-9A-Za-z]{10}(?![0-9A-Za-z])")
SUFFIX_BY_MIME = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/avif": ".avif",
}
SUFFIX_BY_EXT = {
    ".png": ".png",
    ".jpg": ".jpg",
    ".jpeg": ".jpg",
    ".webp": ".webp",
    ".avif": ".avif",
}
MAX_IMAGE_BYTES = 4 * 1024 * 1024
MAX_HOPS = 4
MAX_TITLE = 200
MAX_OWNER = 60
MAX_DURATION = 86400
CN_TZ = timezone(timedelta(hours=8))
_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Referer": "https://www.bilibili.com/",
}

_memory: dict[str, dict] = {}
_lock = asyncio.Lock()


def _host_matches(host: str, domains: tuple[str, ...]) -> bool:
    lowered = host.lower()
    return any(lowered == item or lowered.endswith(f".{item}") for item in domains)

def _split(text: str):
    cleaned = (text or "").strip()
    if not cleaned:
        return None
    return urlsplit(cleaned if "//" in cleaned else f"https://{cleaned}")

def parse_bvid(text: str) -> str | None:
    cleaned = (text or "").strip()
    if BV_RE.match(cleaned):
        return cleaned

    parts = _split(cleaned)
    if parts is None or not parts.hostname:
        return None
    if not _host_matches(parts.hostname, PAGE_DOMAINS):
        return None

    found = BV_IN_URL_RE.search(parts.path)
    return found.group(0) if found else None

def short_link(text: str) -> str | None:
    parts = _split(text)
    if parts is None or not parts.hostname:
        return None
    if not _host_matches(parts.hostname, SHORT_DOMAINS):
        return None
    return urlunsplit(("https", parts.hostname.lower(), parts.path or "/", parts.query, ""))

def normalize_image_url(raw: str) -> str | None:
    value = (raw or "").strip()
    if not value:
        return None
    if value.startswith("//"):
        value = f"https:{value}"

    parts = urlsplit(value)
    if parts.scheme not in ("http", "https"):
        return None

    host = (parts.hostname or "").lower()
    if not host.endswith(IMAGE_HOST_SUFFIX):
        return None
    return urlunsplit(("https", host, parts.path, parts.query, ""))

def image_suffix(content_type: str, url: str) -> str | None:
    mime = (content_type or "").split(";")[0].strip().lower()
    if mime in SUFFIX_BY_MIME:
        return SUFFIX_BY_MIME[mime]

    path = urlsplit(url).path.lower()
    for extension, suffix in SUFFIX_BY_EXT.items():
        if path.endswith(extension):
            return suffix
    return None

def format_date(pubdate: object) -> str:
    try:
        seconds = int(pubdate)
    except (TypeError, ValueError):
        return ""
    if seconds <= 0:
        return ""

    try:
        moment = datetime.fromtimestamp(seconds, tz=CN_TZ)
    except (OverflowError, OSError, ValueError):
        return ""
    return moment.strftime("%Y-%m-%d")

def _text(value: object, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]

def parse_view(body: object) -> dict:
    if not isinstance(body, dict):
        raise Invalid("B 站返回的视频信息无法识别")

    if body.get("code") != 0:
        message = _text(body.get("message"), 60) or "视频不可用"
        raise Invalid(f"获取视频信息失败：{message}")

    data = body.get("data")
    if not isinstance(data, dict):
        raise Invalid("B 站返回的视频信息无法识别")

    owner = data.get("owner") if isinstance(data.get("owner"), dict) else {}
    try:
        duration = int(data.get("duration") or 0)
    except (TypeError, ValueError):
        duration = 0

    return {
        "title": _text(data.get("title"), MAX_TITLE),
        "date": format_date(data.get("pubdate")),
        "duration": max(0, min(duration, MAX_DURATION)),
        "cover_url": normalize_image_url(str(data.get("pic") or "")),
        "avatar_url": normalize_image_url(str(owner.get("face") or "")),
        "owner": _text(owner.get("name"), MAX_OWNER),
    }


def cached_view(bvid: str) -> dict | None:
    return _read(bvid)

def is_fresh(entry: dict) -> bool:
    stamp = entry.get("fetched_at") or ""
    if not stamp:
        return False
    try:
        age = (now() - parse_iso(stamp)).total_seconds()
    except (ValueError, TypeError):
        return False
    return age < settings.bilibili_cache_ttl_minutes * 60

def _read(bvid: str) -> dict | None:
    entry = _memory.get(bvid)
    if entry is not None:
        return entry

    path = paths.bilibili_cache_file(bvid)
    if not path.is_file():
        return None
    try:
        with open(path, encoding="utf-8") as handle:
            loaded = json.load(handle)
    except (OSError, ValueError):
        return None
    if not isinstance(loaded, dict):
        return None

    _memory[bvid] = loaded
    return loaded

def _write(entry: dict) -> None:
    _memory[entry["bvid"]] = entry
    atomic_write_json(paths.bilibili_cache_file(entry["bvid"]), entry)

def _asset_ready(name: object) -> bool:
    return isinstance(name, str) and settings_service.is_allowed_asset(name)

async def _download_image(url: object) -> str | None:
    target = normalize_image_url(str(url or ""))
    if target is None:
        return None

    try:
        async with httpx.AsyncClient(
            timeout=settings.bilibili_timeout, follow_redirects=False
        ) as client:
            response = await client.get(target, headers=_HEADERS)
            response.raise_for_status()

            declared = response.headers.get("content-length", "")
            if declared.isdigit() and int(declared) > MAX_IMAGE_BYTES:
                raise ValueError("图片超过体积上限")

            data = response.content
            if not data or len(data) > MAX_IMAGE_BYTES:
                raise ValueError("图片为空或超过体积上限")

            suffix = image_suffix(response.headers.get("content-type", ""), str(response.url))
    except (httpx.HTTPError, ValueError, OSError) as exc:
        logger.warning("下载 B 站图片失败 %s：%s", target, exc)
        return None

    if suffix is None:
        logger.warning("B 站图片格式不受支持：%s", target)
        return None
    return settings_service.store_image(data, suffix)

async def _fetch_view(bvid: str) -> dict:
    try:
        async with httpx.AsyncClient(
            timeout=settings.bilibili_timeout, follow_redirects=False
        ) as client:
            response = await client.get(VIEW_API, params={"bvid": bvid}, headers=_HEADERS)
            response.raise_for_status()
            body = response.json()
    except httpx.HTTPError as exc:
        raise UpstreamUnavailable("无法连接 B 站接口，请稍后重试", detail=str(exc)) from exc
    except ValueError as exc:
        raise UpstreamUnavailable("B 站返回的不是合法 JSON", detail=str(exc)) from exc

    return parse_view(body)

def _profile_link(value: str) -> tuple[str, str]:
    text = value.strip()
    try:
        parts = urlsplit(text if "://" in text else f"https://{text}")
        port = parts.port
    except ValueError as exc:
        raise Invalid("请输入有效的 B 站主页或直播间链接") from exc
    host = (parts.hostname or "").lower()
    if parts.scheme not in {"http", "https"} or port is not None:
        raise Invalid("请输入有效的 B 站主页或直播间链接")
    identifier = next((part for part in parts.path.split("/") if part), "")
    if not identifier.isdigit():
        raise Invalid("链接中没有有效的 UID 或房间号")
    if host == "space.bilibili.com":
        return "uid", identifier
    if host == "live.bilibili.com":
        return "room", identifier
    raise Invalid("仅支持 B 站个人主页或直播间链接")

async def import_profile_from_link(value: str) -> dict:
    link_type, identifier = _profile_link(value)
    async with httpx.AsyncClient(
        timeout=settings.bilibili_timeout,
        follow_redirects=False,
    ) as client:
        try:
            if link_type == "room":
                response = await client.get(
                    "https://api.live.bilibili.com/room/v1/Room/room_init",
                    params={"id": identifier},
                    headers=_HEADERS,
                )
                response.raise_for_status()
                room_result = response.json()
                if not isinstance(room_result, dict):
                    raise Invalid("无法解析此直播间，请确认链接有效")
                room_data = room_result.get("data")
                if room_result.get("code") != 0 or not isinstance(room_data, dict):
                    raise Invalid("无法解析此直播间，请确认链接有效")
                uid = str(room_data.get("uid") or "")
                room_id = str(room_data.get("room_id") or identifier)
                if not uid.isdigit():
                    raise Invalid("无法从直播间获取主播 UID")
            else:
                uid = identifier
                room_id = ""
                response = await client.get(
                    "https://api.live.bilibili.com/room/v1/Room/getRoomInfoOld",
                    params={"mid": uid},
                    headers=_HEADERS,
                )
                response.raise_for_status()
                room_result = response.json()
                if isinstance(room_result, dict):
                    room_data = room_result.get("data")
                else:
                    room_data = None
                if isinstance(room_result, dict) and room_result.get("code") == 0 and isinstance(room_data, dict):
                    candidate = str(room_data.get("roomid") or "")
                    if candidate.isdigit() and int(candidate) > 0:
                        room_id = candidate

            response = await client.get(
                "https://api.bilibili.com/x/web-interface/card",
                params={"mid": uid},
                headers=_HEADERS,
            )
            response.raise_for_status()
            card_result = response.json()
            if not isinstance(card_result, dict):
                raise Invalid("B 站返回的主播资料无法识别")
            data = card_result.get("data")
            card = data.get("card") if isinstance(data, dict) else None
            if card_result.get("code") != 0 or not isinstance(card, dict):
                message = _text(card_result.get("message"), 100)
                raise Invalid(f"获取 B 站主播资料失败：{message or '接口暂不可用'}")

            name = _text(card.get("name"), 60)
            avatar_url = normalize_image_url(str(card.get("face") or ""))
            if not name or avatar_url is None:
                raise Invalid("B 站资料缺少主播名称或头像")

            image_response = await client.get(avatar_url, headers=_HEADERS)
            image_response.raise_for_status()
            image = image_response.content
            if not image or len(image) > MAX_IMAGE_BYTES:
                raise Invalid("B 站头像为空或超过体积限制")
            suffix = image_suffix(image_response.headers.get("content-type", ""), avatar_url)
            if suffix not in {".png", ".jpg", ".webp"}:
                raise Invalid("B 站头像格式不受支持")
        except Invalid:
            raise
        except (httpx.HTTPError, ValueError) as exc:
            raise UpstreamUnavailable("无法从 B 站获取主播资料，请稍后重试", detail=str(exc)) from exc

    avatar = settings_service.store_image(image, suffix, prefix="avatar")
    return {
        "name": name,
        "avatar": avatar,
        "room_id": room_id,
        "uid": uid,
        "title": f"{name}的歌单",
    }

async def _follow_short(url: str) -> str:
    current = url

    async with httpx.AsyncClient(
        timeout=settings.bilibili_timeout, follow_redirects=False
    ) as client:
        for _ in range(MAX_HOPS):
            try:
                response = await client.get(current, headers=_HEADERS)
            except httpx.HTTPError as exc:
                raise UpstreamUnavailable("无法解析短链，请改用完整链接", detail=str(exc)) from exc

            location = response.headers.get("location")
            if not location:
                return current

            current = urljoin(current, location)
            parts = urlsplit(current)
            if parts.scheme not in ("http", "https") or not parts.hostname:
                raise Invalid("短链跳转到了不受支持的地址")
            if not _host_matches(parts.hostname, PAGE_DOMAINS):
                raise Invalid("短链跳转到了不受支持的地址")

    raise Invalid("短链跳转次数过多")

async def _restore(entry: dict) -> dict | None:
    cover = entry.get("cover_file") or ""
    avatar = entry.get("avatar_file") or ""

    renewed_cover = cover if _asset_ready(cover) else await _download_image(entry.get("cover_url"))
    renewed_avatar = (
        avatar if _asset_ready(avatar) else await _download_image(entry.get("avatar_url"))
    )

    if (cover and not renewed_cover) or (avatar and not renewed_avatar):
        return None
    if renewed_cover == cover and renewed_avatar == avatar:
        return entry

    updated = {**entry, "cover_file": renewed_cover or "", "avatar_file": renewed_avatar or ""}
    _write(updated)
    return updated

def _payload(entry: dict, *, cached: bool, warnings: list[str] | None = None) -> dict:
    bvid = str(entry.get("bvid") or "")
    return {
        "bvid": bvid,
        "url": f"https://www.bilibili.com/video/{bvid}" if bvid else "",
        "title": str(entry.get("title") or ""),
        "date": str(entry.get("date") or ""),
        "duration": int(entry.get("duration") or 0),
        "cover": str(entry.get("cover_file") or ""),
        "avatar": str(entry.get("avatar_file") or ""),
        "owner": str(entry.get("owner") or ""),
        "cached": cached,
        "warnings": list(warnings or []),
    }

async def resolve(raw: str, *, force: bool = False) -> dict:
    bvid = parse_bvid(raw)
    if bvid is None:
        link = short_link(raw)
        if link is None:
            raise Invalid("链接里没找到 BV 号")
        bvid = parse_bvid(await _follow_short(link))
        if bvid is None:
            raise Invalid("短链没有跳转到视频页")

    async with _lock:
        entry = _read(bvid)

        if entry is not None and not force and is_fresh(entry):
            restored = await _restore(entry)
            if restored is not None:
                return _payload(restored, cached=True)

        try:
            info = await _fetch_view(bvid)
        except UpstreamUnavailable:
            if entry is None:
                raise
            logger.warning("抓取 B 站视频失败，回退到本地缓存：%s", bvid)
            return _payload(entry, cached=True)

        cover = await _download_image(info["cover_url"])
        avatar = await _download_image(info["avatar_url"])

        warnings: list[str] = []
        if info["cover_url"] and not cover:
            warnings.append("封面下载失败，卡片暂时没有封面")
        if info["avatar_url"] and not avatar:
            warnings.append("头像下载失败")

        saved = {
            "bvid": bvid,
            "fetched_at": now_iso(),
            "title": info["title"],
            "date": info["date"],
            "duration": info["duration"],
            "owner": info["owner"],
            "cover_url": info["cover_url"] or "",
            "avatar_url": info["avatar_url"] or "",
            "cover_file": cover or "",
            "avatar_file": avatar or "",
        }
        _write(saved)
        return _payload(saved, cached=False, warnings=warnings)
