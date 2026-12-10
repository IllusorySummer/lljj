from __future__ import annotations

import asyncio
import json
import logging

import httpx

from app.models.live import LiveStatus
from app.services import settings as settings_service
from app.storage import paths
from app.storage.jsonstore import atomic_write_json
from app.util import now, now_iso, parse_iso

logger = logging.getLogger(__name__)

ROOM_API = "https://api.live.bilibili.com/room/v1/Room/get_info"
MIN_INTERVAL_SECONDS = 60
_TIMEOUT = 8.0
_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Referer": "https://live.bilibili.com/",
}

_cache: dict | None = None
_lock = asyncio.Lock()


def _default() -> dict:
    return {"live": False, "room_id": "", "title": "", "checked_at": "", "ok": False}


def _doc() -> dict:
    global _cache
    if _cache is not None:
        return _cache

    path = paths.live_status_file()
    if path.is_file():
        try:
            with open(path, encoding="utf-8") as f:
                loaded = json.load(f)
            if isinstance(loaded, dict):
                _cache = {**_default(), **loaded}
                return _cache
        except (OSError, ValueError):
            pass

    _cache = _default()
    return _cache


def _write(doc: dict) -> None:
    global _cache
    _cache = doc
    atomic_write_json(paths.live_status_file(), doc)


def _due() -> bool:
    checked = _doc().get("checked_at") or ""
    if not checked:
        return True
    try:
        return (now() - parse_iso(checked)).total_seconds() >= MIN_INTERVAL_SECONDS
    except (ValueError, TypeError):
        return True


def cached() -> LiveStatus:
    return LiveStatus(**_doc())


async def refresh() -> LiveStatus:
    profile = settings_service.get().profile
    room_id = (profile.room_id or "").strip()
    if not room_id:
        return cached()

    async with _lock:
        if not _due():
            return cached()

        doc = {**_doc(), "room_id": room_id, "checked_at": now_iso()}

        try:
            async with httpx.AsyncClient(
                timeout=_TIMEOUT, follow_redirects=True
            ) as client:
                response = await client.get(
                    ROOM_API, params={"room_id": room_id}, headers=_HEADERS
                )
                response.raise_for_status()
                body = response.json()
        except Exception as exc:
            doc["ok"] = False
            _write(doc)
            logger.warning("查询直播间状态失败：%s", exc)
            return cached()

        data = body.get("data") if isinstance(body, dict) else None
        if not isinstance(body, dict) or body.get("code") != 0 or not isinstance(data, dict):
            doc["ok"] = False
            _write(doc)
            logger.warning("直播间状态响应异常：%s", str(body)[:200])
            return cached()

        doc["live"] = data.get("live_status") == 1
        doc["title"] = (data.get("title") or "").strip()
        doc["ok"] = True
        _write(doc)
        return cached()
