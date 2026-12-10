from __future__ import annotations

import hashlib
import json
import logging
from pathlib import Path
from typing import Any

import httpx

from app.config import settings
from app.errors import UpstreamUnavailable
from app.upstream.schema import UpstreamFetch, UpstreamSong, UpstreamView
from app.util import now_iso

logger = logging.getLogger(__name__)

FIXTURE_PATH = (
    Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "upstream_690.json"
)

_HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/plain, */*",
    "Origin": "https://bot.starlwr.com",
    "Referer": "https://bot.starlwr.com/",
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
}


def snapshot_id(raw: dict[str, Any]) -> str:
    canonical = json.dumps(raw, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()

async def fetch_songlist(
    *, host: str | None = None, uid: str | None = None
) -> UpstreamFetch:
    host = (host or settings.upstream_host).strip()
    uid = str(uid or settings.upstream_uid).strip()

    if settings.upstream_mode == "fixture":
        return _load_fixture()

    payload = {"url": host, "uid": uid}

    try:
        async with httpx.AsyncClient(
            timeout=settings.upstream_timeout, follow_redirects=True
        ) as client:
            response = await client.post(
                settings.upstream_endpoint, json=payload, headers=_HEADERS
            )
            response.raise_for_status()
            body = response.json()
    except httpx.HTTPError as exc:
        raise UpstreamUnavailable(
            "无法连接上游接口，本地歌单不受影响", detail=str(exc)
        ) from exc
    except ValueError as exc:
        raise UpstreamUnavailable(
            "上游返回的不是合法 JSON", detail=str(exc)
        ) from exc

    if not isinstance(body, dict):
        raise UpstreamUnavailable("上游返回结构异常")

    code = body.get("code")
    if code != 0:
        message = body.get("message") or body.get("msg") or "未知错误"
        raise UpstreamUnavailable(f"上游拒绝了请求：{message}", detail={"code": code})

    data = body.get("data")
    if not isinstance(data, dict):
        raise UpstreamUnavailable("上游响应里没有 data")

    warnings: list[str] = []
    songs = _parse_songs(data.get("songs"), warnings)
    view = UpstreamView.model_validate(data)

    songs, extra_warnings = await _maybe_follow_pagination(
        songs, data, host=host, uid=uid, warnings=warnings
    )
    warnings.extend(extra_warnings)

    if not view.enabled:
        warnings.append("上游歌单当前处于关闭状态，本地数据不受影响。")

    return UpstreamFetch(
        view=view,
        songs=songs,
        raw=data,
        fetched_at=now_iso(),
        warnings=warnings,
    )

def _parse_songs(raw_songs: Any, warnings: list[str]) -> list[UpstreamSong]:
    if not isinstance(raw_songs, list):
        raise UpstreamUnavailable("上游响应里的 songs 不是数组")

    parsed: list[UpstreamSong] = []
    skipped = 0
    for item in raw_songs:
        if not isinstance(item, dict):
            skipped += 1
            continue
        try:
            parsed.append(UpstreamSong.model_validate(item))
        except Exception:
            skipped += 1

    if skipped:
        warnings.append(f"上游有 {skipped} 条记录无法解析，已跳过。")
    return parsed

async def _maybe_follow_pagination(
    songs: list[UpstreamSong],
    data: dict[str, Any],
    *,
    host: str,
    uid: str,
    warnings: list[str],
) -> tuple[list[UpstreamSong], list[str]]:
    if not data.get("page"):
        return songs, []

    total = data.get("total")
    if not isinstance(total, int) or total <= len(songs):
        return songs, []

    page_size = data.get("pageSize") or len(songs) or 20
    if not isinstance(page_size, int) or page_size <= 0:
        return songs, []

    seen_ids = {s.id for s in songs}
    collected = list(songs)
    max_pages = min(settings.upstream_max_pages, (total // page_size) + 2)

    async with httpx.AsyncClient(
        timeout=settings.upstream_timeout, follow_redirects=True
    ) as client:
        for page in range(2, max_pages + 1):
            try:
                response = await client.post(
                    settings.upstream_endpoint,
                    json={"url": host, "uid": uid, "page": page, "pageSize": page_size},
                    headers=_HEADERS,
                )
                response.raise_for_status()
                body = response.json()
            except (httpx.HTTPError, ValueError):
                warnings.append(f"抓取第 {page} 页失败，已使用前 {len(collected)} 首。")
                break

            chunk = ((body or {}).get("data") or {}).get("songs")
            page_songs = _parse_songs(chunk, warnings)
            fresh = [s for s in page_songs if s.id not in seen_ids]
            if not fresh:
                warnings.append(
                    "上游似乎启用了分页，但接口不接受我们猜测的分页参数；"
                    "本次同步只拿到第一页，请人工核对后再确认。"
                )
                break

            seen_ids.update(s.id for s in fresh)
            collected.extend(fresh)
            if len(collected) >= total:
                break

    if len(collected) < total:
        warnings.append(
            f"上游声明共 {total} 首，实际只抓到 {len(collected)} 首。"
        )
    return collected, []

def _load_fixture() -> UpstreamFetch:
    path = FIXTURE_PATH
    if not path.is_file():
        raise UpstreamUnavailable(
            "fixture 模式已开启，但找不到 tests/fixtures/upstream_690.json"
        )
    with open(path, encoding="utf-8") as f:
        body = json.load(f)

    data = body.get("data", body)
    warnings: list[str] = ["当前运行在 fixture 模式（离线），数据来自本地快照。"]
    return UpstreamFetch(
        view=UpstreamView.model_validate(data),
        songs=_parse_songs(data.get("songs"), warnings),
        raw=data,
        fetched_at=now_iso(),
        warnings=warnings,
    )
