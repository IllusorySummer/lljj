from __future__ import annotations

import base64
import json
import logging
import re
import shutil
import subprocess
import threading
import time
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any

import httpx

from app.branding import replace_name
from app.config import settings
from app.errors import Invalid, UpstreamUnavailable
from app.models.calendar import SyncConfigUpdate
from app.models.user import User
from app.security import generate_calendar_id
from app.services import audit
from app.services import settings as settings_service
from app.storage.seeds import calendar_store, calendar_sync_store
from app.util import now_iso

logger = logging.getLogger(__name__)

DYNAMIC_API = "https://api.bilibili.com/x/space/dynamic/search"
FEED_API = "https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/space"
SPI_API = "https://api.bilibili.com/x/frontend/finger/spi"
SERIES_API = "https://api.bilibili.com/x/series/archives"
LEGACY_SCHEDULE_KEYWORD = "周表"
MAX_DYNAMIC_PAGES = 3
MAX_FEED_PAGES = 5
FEED_RETRIES = 6
MAX_REPLAY_PAGES = 5
MAX_SCHEDULE_IMAGES = 4
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_TOTAL_IMAGE_BYTES = 10 * 1024 * 1024
SEEN_KEEP = 200
LOG_KEEP = 50
SYNC_LOOKBACK_DAYS = 30
SCHEDULE_ADD_LOOKBACK_DAYS = 7
CONTEXT_LOOKBACK_DAYS = 45
CONTEXT_LOOKAHEAD_DAYS = 45
MAX_CONTEXT_SESSIONS = 60
PIPELINE_VERSION = 2
CN_TZ = timezone(timedelta(hours=8))

LEGACY_KIMI_BASE_URL = "https://api.kimi.com/coding/v1"
LEGACY_KIMI_MODEL = "k3"
AI_TIMEOUT = 180
AI_SDK_SCRIPT = Path(__file__).resolve().parents[3] / "frontend" / "scripts" / "calendar-ai.mjs"

_SCHEDULE_LABELS = {
    "00:00": "每天 00:00",
    "12:00": "每天 12:00",
    "both": "每天 00:00 / 12:00",
}

PROMPTS_DIR = Path(__file__).resolve().parents[1] / "prompts"
SCHEDULE_PROMPT_FILE = PROMPTS_DIR / "calendar_schedule.md"
REPLAY_PROMPT_FILE = PROMPTS_DIR / "calendar_replay.md"

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Referer": "https://space.bilibili.com/",
}

_REPLAY_PREFIX_RE = re.compile(r"^【直播回放】\s*")
_REPLAY_MARK_RE = re.compile(r"(\d{4})年(\d{2})月(\d{2})日(\d{1,2})点场\s*$")
_REPLAY_SUFFIX_RE = re.compile(r"\s*\d{4}年\d{2}月\d{2}日\d{1,2}点场\s*$")
_TIME_RE = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")
_CAT_VALUES = {"sing", "chat", "game", "other"}
_SCHEDULE_DATE_RANGE_DAYS = 21
_REPLAY_BATCH_SIZE = 40

_scheduler_started = False


@lru_cache(maxsize=2)
def _load_prompt(path: str) -> str:
    try:
        return Path(path).read_text(encoding="utf-8").strip()
    except OSError as exc:
        raise Invalid(f"缺少提示词文件：{Path(path).name}") from exc

def schedule_prompt() -> str:
    return _load_prompt(str(SCHEDULE_PROMPT_FILE))

def replay_prompt() -> str:
    return _load_prompt(str(REPLAY_PROMPT_FILE))

def parse_cookies(raw: str) -> dict[str, str]:
    cookies: dict[str, str] = {}
    for line in (raw or "").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if "\t" in line:
            parts = line.split("\t")
            if len(parts) >= 7 and parts[5]:
                cookies[parts[5]] = parts[6]
            continue
        for pair in line.split(";"):
            name, sep, value = pair.partition("=")
            if sep and name.strip():
                cookies[name.strip()] = value.strip()
    return cookies

def _generic_ai_config(config: dict[str, Any]) -> dict[str, str] | None:
    base_url = str(config.get("ai_base_url") or "").strip()
    api_key = str(config.get("ai_api_key") or "").strip()
    model = str(config.get("ai_model") or "").strip()
    if not any((base_url, api_key, model)):
        return None
    if not all((base_url, api_key, model)):
        raise Invalid("通用 AI 配置需要填写 Base URL、API Key 和模型")
    return {"base_url": base_url, "api_key": api_key, "model": model}

def _selected_ai_config(config: dict[str, Any]) -> dict[str, str]:
    generic = _generic_ai_config(config)
    if generic is None:
        raise Invalid("请填写 AI Base URL、API Key 和模型")
    return generic

def _ai_config_for(config: dict[str, Any], pipeline: str) -> dict[str, str]:
    prefix = f"{pipeline}_ai_"
    return _selected_ai_config({
        "ai_base_url": config.get(f"{prefix}base_url"),
        "ai_api_key": config.get(f"{prefix}api_key"),
        "ai_model": config.get(f"{prefix}model"),
    })

def test_ai_config(pipeline: str, payload: SyncConfigUpdate) -> dict[str, Any]:
    if pipeline not in {"schedule", "replay"}:
        raise Invalid("AI 配置类型无效")
    values = payload.model_dump(exclude_unset=True)
    try:
        config = _ai_config_for(values, pipeline)
    except Invalid as exc:
        return {"ok": False, "message": str(exc)}
    try:
        response = _ai_request(
            [{"role": "user", "content": "."}],
            config,
            timeout_seconds=8,
            raise_errors=True,
        )
    except RuntimeError as exc:
        return {"ok": False, "message": f"AI 接口测试失败：{exc}"}
    if response is None:
        return {"ok": False, "message": "AI 接口测试失败，请检查地址、密钥或模型。"}
    return {"ok": True, "message": "AI 接口连接成功。"}

def test_cookies(raw: str) -> dict[str, Any]:
    cookies = parse_cookies(raw)
    if not cookies:
        return {"ok": False, "message": "请先填写 BiliBili Cookies。"}
    try:
        response = httpx.get(
            "https://api.bilibili.com/x/web-interface/nav",
            headers=_HEADERS,
            cookies=cookies,
            timeout=min(settings.bilibili_timeout, 8),
        )
        response.raise_for_status()
        body = response.json()
    except Exception:
        logger.warning("BiliBili Cookies 测试请求失败", exc_info=True)
        return {"ok": False, "message": "Cookies 测试失败，请检查网络或 Cookies。"}
    data = body.get("data") if isinstance(body, dict) else None
    if isinstance(body, dict) and body.get("code") == 0 and isinstance(data, dict) and data.get("isLogin") is True:
        return {"ok": True, "message": "BiliBili Cookies 有效。"}
    return {"ok": False, "message": "BiliBili Cookies 无效或已过期。"}

def _vercel_ai_request(
    messages: list[dict[str, Any]],
    config: dict[str, str],
    timeout_seconds: int = AI_TIMEOUT,
    raise_errors: bool = False,
) -> str | None:
    node = shutil.which("node")
    if node is None:
        message = "服务端没有安装 Node.js"
        logger.error("%s", message)
        if raise_errors:
            raise RuntimeError(message)
        return None
    payload = {
        "baseURL": config["base_url"],
        "apiKey": config["api_key"],
        "model": config["model"],
        "messages": messages,
        "timeoutMs": timeout_seconds * 1000,
    }
    try:
        result = subprocess.run(
            [node, str(AI_SDK_SCRIPT)],
            input=json.dumps(payload, ensure_ascii=False),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=timeout_seconds + 2,
            check=False,
        )
    except subprocess.TimeoutExpired:
        message = f"请求超时（{timeout_seconds} 秒）"
        logger.warning("Vercel AI SDK %s", message)
        if raise_errors:
            raise RuntimeError(message) from None
        return None
    except OSError as exc:
        message = "无法启动 Node.js AI 请求"
        logger.warning("Vercel AI SDK 调用失败", exc_info=True)
        if raise_errors:
            raise RuntimeError(message) from exc
        return None
    if result.returncode != 0:
        message = result.stderr.strip()[:500].replace(config["api_key"], "***")
        logger.warning("Vercel AI SDK 调用失败：%s", message)
        if raise_errors:
            raise RuntimeError(message or "AI 服务返回错误")
        return None
    text = result.stdout.strip()
    return text or None

def _ai_request(
    messages: list[dict[str, Any]],
    config: dict[str, str],
    timeout_seconds: int = AI_TIMEOUT,
    raise_errors: bool = False,
) -> str | None:
    return _vercel_ai_request(messages, config, timeout_seconds, raise_errors)

def migrate_ai_config() -> dict[str, Any]:
    current = calendar_sync_store.snapshot()
    legacy_key = str(current.get("kimi_api_key") or "").strip()
    generic_values = (
        str(current.get("ai_base_url") or "").strip(),
        str(current.get("ai_api_key") or "").strip(),
        str(current.get("ai_model") or "").strip(),
    )
    has_legacy_fields = any(
        key in current
        for key in ("enabled", "kimi_api_key", "ai_base_url", "ai_api_key", "ai_model")
    )
    if not has_legacy_fields:
        return current

    def migrate(doc: dict) -> None:
        if has_legacy_fields:
            shared_base = generic_values[0] or LEGACY_KIMI_BASE_URL
            shared_key = generic_values[1] or legacy_key
            shared_model = generic_values[2] or LEGACY_KIMI_MODEL
            for pipeline in ("schedule", "replay"):
                doc.setdefault(f"{pipeline}_enabled", bool(doc.get("enabled", False)))
                doc[f"{pipeline}_ai_base_url"] = doc.get(f"{pipeline}_ai_base_url") or shared_base
                doc[f"{pipeline}_ai_api_key"] = doc.get(f"{pipeline}_ai_api_key") or shared_key
                doc[f"{pipeline}_ai_model"] = doc.get(f"{pipeline}_ai_model") or shared_model
            doc.pop("enabled", None)
            doc.pop("ai_base_url", None)
            doc.pop("ai_api_key", None)
            doc.pop("ai_model", None)
            doc.pop("kimi_api_key", None)
    return calendar_sync_store.update(migrate)

def _extract_json(text: str) -> dict[str, Any] | None:
    cleaned = (text or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```[A-Za-z0-9_-]*\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        value = json.loads(cleaned[start : end + 1])
    except (json.JSONDecodeError, ValueError):
        return None
    return value if isinstance(value, dict) else None

def _image_data_url(data: bytes, url: str) -> str:
    path = url.split("?", 1)[0].lower()
    mime = "image/jpeg" if path.endswith((".jpg", ".jpeg")) else "image/png"
    return f"data:{mime};base64,{base64.b64encode(data).decode()}"

def _clean_title(value: Any) -> str | None:
    text = " ".join(str(value or "").split())[:200]
    return text or None

def _normalize_schedule(raw_sessions: Any, pub: date) -> list[dict]:
    if not isinstance(raw_sessions, list):
        return []
    low = pub - timedelta(days=_SCHEDULE_DATE_RANGE_DAYS)
    high = pub + timedelta(days=_SCHEDULE_DATE_RANGE_DAYS)
    sessions: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for raw in raw_sessions:
        if not isinstance(raw, dict):
            continue
        try:
            session_date = date.fromisoformat(str(raw.get("date") or "").strip())
        except (TypeError, ValueError):
            continue
        if not low <= session_date <= high:
            continue
        time_text = str(raw.get("time") or "").strip()
        if not _TIME_RE.match(time_text):
            continue
        cat = str(raw.get("cat") or "").strip()
        if cat not in _CAT_VALUES:
            continue
        key = (session_date.isoformat(), time_text)
        if key in seen:
            continue
        seen.add(key)
        sessions.append({
            "date": session_date.isoformat(),
            "time": time_text,
            "cat": cat,
            "special": bool(raw.get("special")),
            "tentative": bool(raw.get("tentative")),
            "bvid": None,
            "title": _clean_title(raw.get("title")),
            "source": "schedule",
        })
    sessions.sort(key=lambda item: (item["date"], item["time"]))
    return sessions

def _context_row(session: dict) -> dict:
    return {
        "date": session.get("date"),
        "time": session.get("time"),
        "cat": session.get("cat"),
        "special": bool(session.get("special")),
        "title": session.get("title"),
        "tentative": bool(session.get("tentative")),
        "bvid": session.get("bvid") or None,
    }

def _context_items(sessions: list[dict], today: date) -> list[dict]:
    low = today - timedelta(days=CONTEXT_LOOKBACK_DAYS)
    high = today + timedelta(days=CONTEXT_LOOKAHEAD_DAYS)
    rows: list[dict] = []
    for session in sessions:
        try:
            session_date = date.fromisoformat(str(session.get("date") or ""))
        except (TypeError, ValueError):
            continue
        if not low <= session_date <= high:
            continue
        rows.append(_context_row(session))
    rows.sort(key=lambda item: (str(item.get("date") or ""), str(item.get("time") or "")))
    return rows[-MAX_CONTEXT_SESSIONS:]

def _analyze_dynamic(
    dynamic_id: str,
    pub: date,
    texts: list[str],
    images: list[tuple[str, bytes]],
    context: list[dict],
    ai_config: dict[str, str],
    prompt: str | None = None,
) -> list[dict] | None:
    header = "\n".join([
        f"发布时间：{pub.isoformat()}（北京时间）",
        f"动态ID：{dynamic_id or '未知'}",
        "",
        "【已有日历（JSON，仅供参考，不要重复输出已有场次）】",
        json.dumps(context, ensure_ascii=False, separators=(",", ":")),
        "",
        "【本次动态文字】",
        "\n".join(texts) if texts else "（无文字）",
        "",
        "【本次动态图片】",
        f"共 {len(images)} 张，按顺序附后。" if images else "（无图片）",
    ])
    parts: list[dict[str, Any]] = [{"type": "text", "text": header}]
    for index, (url, data) in enumerate(images, start=1):
        parts.append({"type": "text", "text": f"图片{index}："})
        parts.append({"type": "image_url", "image_url": {"url": _image_data_url(data, url)}})
    messages = [
        {"role": "system", "content": replace_name(prompt or schedule_prompt())},
        {"role": "user", "content": parts},
    ]
    answer = _ai_request(messages, ai_config)
    if answer is None:
        return None
    payload = _extract_json(answer)
    if payload is None:
        logger.warning("AI 返回的不是合法 JSON：动态 %s", dynamic_id)
        return None
    if not bool(payload.get("is_schedule")):
        return []
    return _normalize_schedule(payload.get("sessions"), pub)

def _load_images(
    client: httpx.Client,
    urls: list[str],
    headers: dict[str, str],
) -> list[tuple[str, bytes]]:
    images: list[tuple[str, bytes]] = []
    total = 0
    for url in urls[:MAX_SCHEDULE_IMAGES]:
        try:
            response = client.get(url.replace("http://", "https://"), headers=headers)
            response.raise_for_status()
        except Exception:
            logger.warning("周表图片下载失败：%s", url, exc_info=True)
            continue
        data = response.content
        if not data or len(data) > MAX_IMAGE_BYTES:
            logger.warning("周表图片为空或超过体积上限：%s", url)
            continue
        if total + len(data) > MAX_TOTAL_IMAGE_BYTES:
            logger.info("周表图片总量超过上限，忽略后续图片：%s", url)
            break
        images.append((url, data))
        total += len(data)
    return images

def _replay_start(archive: dict, pub: datetime) -> tuple[date, str]:
    mark = _REPLAY_MARK_RE.search(str(archive.get("title") or ""))
    if mark:
        try:
            year, month, day, hour = (int(group) for group in mark.groups())
            return date(year, month, day), f"{hour:02d}:00"
        except ValueError:
            pass
    return pub.date(), f"{pub.hour:02d}:00"

def _feed_page(client: httpx.Client, mid: str, offset: str, allow_empty: bool) -> dict:
    params = {"host_mid": mid, "web_location": "333.999"}
    if offset:
        params["offset"] = offset
    headers = {
        **_HEADERS,
        "Referer": f"https://space.bilibili.com/{mid}/dynamic",
        "Origin": "https://space.bilibili.com",
    }
    body = None
    for attempt in range(FEED_RETRIES):
        try:
            body = client.get(FEED_API, params=params, headers=headers).json()
        except Exception:
            body = None
        if body and body.get("code") == 0:
            data = body.get("data") or {}
            if allow_empty or data.get("items"):
                return data
        time.sleep(min(2 ** (attempt + 1), 45))
    detail = ""
    if body:
        detail = f"：{body.get('message') or body.get('code')}"
    raise UpstreamUnavailable(f"B 站动态接口报错{detail}（可能触发风控，可配置 Cookies 后重试）")

def _item_pub_date(item: dict) -> date | None:
    timestamp = ((item.get("modules") or {}).get("module_author") or {}).get("pub_ts")
    try:
        seconds = int(timestamp)
    except (TypeError, ValueError):
        return None
    if seconds <= 0:
        return None
    return datetime.fromtimestamp(seconds, tz=CN_TZ).date()

def _item_contents(item: dict) -> tuple[list[str], list[str]]:
    texts: list[str] = []
    images: list[str] = []
    nodes = [item]
    origin = item.get("orig")
    if isinstance(origin, dict):
        nodes.append(origin)
    for node in nodes:
        dynamic = ((node.get("modules") or {}).get("module_dynamic")) or {}
        desc = dynamic.get("desc") or {}
        if desc.get("text"):
            texts.append(str(desc["text"]))
        major = dynamic.get("major") or {}
        opus = major.get("opus") or {}
        if opus:
            parts = [opus.get("title") or "", (opus.get("summary") or {}).get("text") or ""]
            text = " ".join(part for part in parts if part).strip()
            if text:
                texts.append(text)
            for pic in opus.get("pics") or []:
                if pic.get("url"):
                    images.append(str(pic["url"]))
        for draw_item in (major.get("draw") or {}).get("items") or []:
            if draw_item.get("src"):
                images.append(str(draw_item["src"]))
    return texts, images

def _remember_seen(ids: list[str]) -> None:
    if not ids:
        return

    def mutate(doc: dict) -> None:
        doc["seen_dynamics"] = ([*doc.get("seen_dynamics", []), *ids])[-SEEN_KEEP:]

    calendar_sync_store.update(mutate)

def _fetch_feed_items(client: httpx.Client, mid: str, since: date) -> list[dict]:
    items: list[dict] = []
    offset = ""
    for page in range(MAX_FEED_PAGES):
        data = _feed_page(client, mid, offset, allow_empty=page > 0)
        page_items = data.get("items") or []
        if not page_items:
            break
        items.extend(page_items)
        dates = [d for d in (_item_pub_date(i) for i in page_items) if d]
        oldest = min(dates) if dates else None
        if not data.get("has_more") or (oldest and oldest < since - timedelta(days=7)):
            break
        offset = str(data.get("offset") or "")
        if not offset:
            break
        time.sleep(1)
    unique: dict[str, dict] = {}
    for item in items:
        unique.setdefault(str(item.get("id_str") or id(item)), item)
    return sorted(
        unique.values(),
        key=lambda item: (_item_pub_date(item) or date.min, str(item.get("id_str") or "")),
    )

def _legacy_entry(card: dict) -> tuple[str, date, list[str], str] | None:
    desc = card.get("desc") if isinstance(card.get("desc"), dict) else {}
    try:
        seconds = int(desc.get("timestamp"))
    except (TypeError, ValueError):
        return None
    if seconds <= 0:
        return None
    inner = card.get("card")
    if isinstance(inner, str):
        try:
            inner = json.loads(inner)
        except json.JSONDecodeError:
            inner = {}
    item = (inner or {}).get("item") or {}
    text = str(item.get("description") or item.get("content") or "")
    images: list[str] = []
    for picture in item.get("pictures") or []:
        if not isinstance(picture, dict):
            continue
        url = picture.get("img_src") or picture.get("src")
        if url:
            images.append(str(url))
    dynamic_id = str(desc.get("dynamic_id") or desc.get("rid") or "")
    return text, datetime.fromtimestamp(seconds, tz=CN_TZ).date(), images, dynamic_id

def _fetch_schedule_legacy(
    mid: str,
    cookies: dict[str, str],
    since: date,
    context: list[dict],
    ai_config: dict[str, str],
    prompt: str | None = None,
) -> list[dict]:
    sessions: list[dict] = []
    context = list(context)
    with httpx.Client(
        headers=_HEADERS, cookies=cookies,
        timeout=settings.bilibili_timeout, follow_redirects=True,
    ) as client:
        for page in range(1, MAX_DYNAMIC_PAGES + 1):
            response = client.get(
                DYNAMIC_API,
                params={"mid": mid, "keyword": LEGACY_SCHEDULE_KEYWORD, "pn": page, "ps": 30},
            )
            body = response.json()
            if body.get("code") != 0:
                raise UpstreamUnavailable(
                    f"B 站动态接口报错：{body.get('message') or body.get('code')}"
                )
            cards = body.get("data", {}).get("cards") or []
            if not cards:
                break
            oldest = None
            for card in cards:
                entry = _legacy_entry(card)
                if entry is None:
                    continue
                text, pub, image_urls, dynamic_id = entry
                oldest = pub if oldest is None else min(oldest, pub)
                if not text and not image_urls:
                    continue
                images = _load_images(client, image_urls, _HEADERS) if image_urls else []
                if not text and not images:
                    continue
                parsed = _analyze_dynamic(
                    dynamic_id, pub, [text] if text else [], images, context, ai_config, prompt
                )
                if parsed is None:
                    continue
                sessions.extend(parsed)
                context.extend(_context_row(session) for session in parsed)
                context = context[-MAX_CONTEXT_SESSIONS:]
            if oldest is not None and oldest < since - timedelta(days=14):
                break
            time.sleep(1)
    return [session for session in sessions if session["date"] >= since.isoformat()]

def fetch_schedule(
    mid: str,
    cookies: dict[str, str],
    since: date,
    context: list[dict],
    ai_config: dict[str, str],
    prompt: str | None = None,
) -> list[dict]:
    cfg = calendar_sync_store.snapshot()
    seen = set(cfg.get("seen_dynamics", []))
    context = list(context)
    sessions: list[dict] = []
    newly_seen: list[str] = []
    with httpx.Client(
        headers=_HEADERS, cookies=cookies,
        timeout=settings.bilibili_timeout, follow_redirects=True,
    ) as client:
        try:
            client.get(SPI_API)
            client.get(
                f"https://space.bilibili.com/{mid}/dynamic",
                headers={**_HEADERS, "Referer": "https://www.bilibili.com/"},
            )
        except Exception:
            logger.debug("动态接口 cookie 预热失败", exc_info=True)

        try:
            items = _fetch_feed_items(client, mid, since)
        except UpstreamUnavailable:
            logger.warning("动态 feed 接口不可用，退回旧搜索接口", exc_info=True)
            return _fetch_schedule_legacy(mid, cookies, since, context, ai_config, prompt)

        feed_headers = {**_HEADERS, "Referer": f"https://space.bilibili.com/{mid}/dynamic"}
        for item in items:
            pub = _item_pub_date(item)
            if pub is None or pub < since:
                continue
            dynamic_id = str(item.get("id_str") or "")
            if dynamic_id and dynamic_id in seen:
                continue
            texts, image_urls = _item_contents(item)
            if not texts and not image_urls:
                if dynamic_id:
                    newly_seen.append(dynamic_id)
                continue
            images = _load_images(client, image_urls, feed_headers) if image_urls else []
            if not texts and not images:
                logger.warning("动态 %s 的图片全部不可用，稍后重试", dynamic_id)
                continue
            parsed = _analyze_dynamic(
                dynamic_id, pub, texts, images, context, ai_config, prompt
            )
            if parsed is None:
                logger.warning("动态 %s 分析失败，稍后重试", dynamic_id)
                continue
            if dynamic_id:
                newly_seen.append(dynamic_id)
            sessions.extend(parsed)
            context.extend(_context_row(session) for session in parsed)
            context = context[-MAX_CONTEXT_SESSIONS:]

    _remember_seen(newly_seen)
    return [session for session in sessions if session["date"] >= since.isoformat()]

def fetch_replays(
    mid: str,
    series_id: str,
    cookies: dict[str, str],
    since: date,
) -> list[dict]:
    sessions: list[dict] = []
    with httpx.Client(headers=_HEADERS, cookies=cookies, timeout=settings.bilibili_timeout) as client:
        for page in range(1, MAX_REPLAY_PAGES + 1):
            response = client.get(
                SERIES_API,
                params={"mid": mid, "series_id": series_id, "pn": page, "ps": 30, "sort": "desc"},
            )
            body = response.json()
            if body.get("code") != 0:
                raise UpstreamUnavailable(
                    f"B 站回放接口报错：{body.get('message') or body.get('code')}"
                )
            archives = body.get("data", {}).get("archives") or []
            if not archives:
                break

            stop = False
            for archive in archives:
                try:
                    pub = datetime.fromtimestamp(int(archive.get("pubdate") or 0), tz=CN_TZ)
                except (TypeError, ValueError, OverflowError, OSError):
                    continue
                session_date, start_time = _replay_start(archive, pub)
                if pub.date() < since and session_date < since:
                    stop = True
                    continue
                raw_title = str(archive.get("title") or "")
                title = _REPLAY_PREFIX_RE.sub("", _REPLAY_SUFFIX_RE.sub("", raw_title)).strip()
                sessions.append({
                    "date": session_date.isoformat(),
                    "time": start_time,
                    "cat": None,
                    "special": False,
                    "tentative": False,
                    "bvid": archive.get("bvid"),
                    "title": title or None,
                    "source": "replay",
                })
            if stop:
                break
            time.sleep(1)
    return sessions

def _classify_replay_titles(
    rows: list[dict], ai_config: dict[str, str], prompt: str | None = None
) -> dict[int, tuple[str, bool]]:
    result: dict[int, tuple[str, bool]] = {}
    if not rows:
        return result
    prompt = replace_name(prompt or replay_prompt())
    for start in range(0, len(rows), _REPLAY_BATCH_SIZE):
        batch = rows[start : start + _REPLAY_BATCH_SIZE]
        user = "请分类以下回放标题：\n" + json.dumps(batch, ensure_ascii=False)
        answer = _ai_request(
            [
                {"role": "system", "content": prompt},
                {"role": "user", "content": user},
            ],
            ai_config,
        )
        if answer is None:
            logger.warning("AI 回放分类失败，本批跳过")
            continue
        payload = _extract_json(answer)
        if payload is None or not isinstance(payload.get("items"), list):
            logger.warning("AI 回放分类返回不合法")
            continue
        for item in payload["items"]:
            if not isinstance(item, dict):
                continue
            try:
                index = int(item.get("i"))
            except (TypeError, ValueError):
                continue
            cat = str(item.get("cat") or "").strip()
            if cat not in _CAT_VALUES:
                continue
            result[index] = (cat, bool(item.get("special")))
    return result

def _note(report: dict, action: str, item: dict, fields: list[str] | None = None) -> None:
    if len(report["items"]) >= 100:
        return
    detail = {
        "action": action,
        "date": item.get("date"),
        "time": item.get("time"),
        "cat": item.get("cat"),
        "special": bool(item.get("special")),
        "title": item.get("title"),
    }
    if fields:
        detail["fields"] = fields
    report["items"].append(detail)

def merge(
    existing: list[dict],
    fetched: list[dict],
    *,
    today: date | None = None,
) -> tuple[list[dict], dict]:
    report = {"added": 0, "corrected": 0, "skipped": 0, "removed": 0, "items": []}
    current_day = today or datetime.now(tz=CN_TZ).date()
    schedule_add_floor = (current_day - timedelta(days=SCHEDULE_ADD_LOOKBACK_DAYS)).isoformat()

    deduped: list[dict] = []
    used: set[tuple[str, str]] = set()
    ordered = sorted(
        fetched,
        key=lambda s: (
            str(s.get("date") or ""),
            str(s.get("time") or ""),
            0 if s.get("source") == "replay" else 1,
        ),
    )
    for item in ordered:
        key = (str(item.get("date") or ""), str(item.get("time") or ""))
        if key in used:
            continue
        used.add(key)
        deduped.append(item)

    result = [dict(session) for session in existing]
    for item in deduped:
        match = next(
            (
                session for session in result
                if session.get("date") == item.get("date")
                and session.get("time") == item.get("time")
            ),
            None,
        )
        if match is not None:
            if item.get("source") == "replay":
                changes: dict[str, Any] = {}
                for field in ("cat", "special", "bvid", "title"):
                    value = item.get(field)
                    if value not in (None, "") and value != match.get(field):
                        changes[field] = value
                if match.get("tentative"):
                    changes["tentative"] = False
                    match["tentative"] = False
                if changes:
                    match.update({key: value for key, value in changes.items() if key != "tentative"})
                    match["source"] = "replay"
                    report["corrected"] += 1
                    _note(report, "corrected", match, sorted(changes))
                else:
                    report["skipped"] += 1
                continue

            if match.get("bvid"):
                report["skipped"] += 1
                continue

            schedule_changes: dict[str, Any] = {}
            for field in ("cat", "special", "tentative"):
                value = item.get(field)
                if value is not None and value != match.get(field):
                    schedule_changes[field] = value
            if not match.get("title") and item.get("title"):
                schedule_changes["title"] = item["title"]
            if schedule_changes:
                match.update(schedule_changes)
                match["source"] = "schedule"
                report["corrected"] += 1
                _note(report, "corrected", match, sorted(schedule_changes))
            else:
                report["skipped"] += 1
            continue

        if item.get("source") != "replay" and str(item.get("date") or "") < schedule_add_floor:
            report["skipped"] += 1
            continue

        clean = {key: value for key, value in item.items() if key != "source"}
        clean["id"] = generate_calendar_id()
        clean["source"] = item.get("source") or "schedule"
        if clean["source"] == "replay":
            clean["tentative"] = False
        result.append(clean)
        report["added"] += 1
        _note(report, "added", clean)

    result.sort(key=lambda session: (
        session.get("date", ""), session.get("time", ""), session.get("id", "")
    ))
    return result, report

def expire_tentative(sessions: list[dict], today: date) -> tuple[list[dict], list[dict]]:
    kept: list[dict] = []
    removed: list[dict] = []
    for session in sessions:
        try:
            session_date = date.fromisoformat(str(session.get("date") or ""))
        except (TypeError, ValueError):
            kept.append(session)
            continue
        if session.get("tentative") and session.get("bvid"):
            session["tentative"] = False
        if session.get("tentative") and not session.get("bvid") and session_date < today:
            removed.append(session)
        else:
            kept.append(session)
    return kept, removed

def status(actor: User) -> dict:
    cfg = migrate_ai_config()
    cookies = str(cfg.get("cookies") or "")
    result = {
        "schedule_enabled": bool(cfg.get("schedule_enabled")),
        "replay_enabled": bool(cfg.get("replay_enabled")),
        "series_id": str(cfg.get("series_id") or ""),
        "cookies": cookies if actor.role == "system_admin" else "***",
        "mid": settings_service.get().profile.uid,
        "schedule": str(cfg.get("schedule") or "both"),
        "schedule_label": _SCHEDULE_LABELS.get(
            str(cfg.get("schedule") or "both"), _SCHEDULE_LABELS["both"]
        ),
        "schedule_last_run": cfg.get("schedule_last_run"),
        "replay_last_run": cfg.get("replay_last_run"),
    }
    for pipeline in ("schedule", "replay"):
        key = str(cfg.get(f"{pipeline}_ai_api_key") or "")
        result[f"{pipeline}_ai_base_url"] = str(cfg.get(f"{pipeline}_ai_base_url") or "")
        result[f"{pipeline}_ai_api_key"] = key if actor.role == "system_admin" else "***"
        result[f"{pipeline}_ai_model"] = str(cfg.get(f"{pipeline}_ai_model") or "")
        result[f"{pipeline}_prompt"] = str(cfg.get(f"{pipeline}_prompt") or "") or (
            schedule_prompt() if pipeline == "schedule" else replay_prompt()
        )
    return result

def configure(actor: User, payload: SyncConfigUpdate) -> dict:
    changes = payload.model_dump(exclude_unset=True)

    def mutate(doc: dict) -> None:
        doc.update(changes)

    calendar_sync_store.update(mutate)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="calendar.sync_config",
        detail={
            "fields": sorted(
                k for k in changes
                if k != "cookies" and not k.endswith("_ai_api_key")
            )
        },
    )
    return status(actor)

def logs() -> list[dict]:
    return list(reversed(calendar_sync_store.snapshot().get("logs", [])))

def _auto_slot(now: datetime, schedule: str = "both") -> str | None:
    slot = "00" if now.hour < 12 else "12"
    if schedule != "both" and schedule != f"{slot}:00":
        return None
    return f"{now.date().isoformat()}T{slot}"

def _record(entry: dict, pipeline: str) -> None:
    def mutate(doc: dict) -> None:
        doc["last_run"] = entry
        doc[f"{pipeline}_last_run"] = entry
        doc["logs"] = ([*doc.get("logs", []), entry])[-LOG_KEEP:]
        if entry.get("trigger") == "auto":
            doc[f"last_{pipeline}_auto_slot"] = _auto_slot(
                datetime.now(), str(doc.get("schedule") or "both")
            )

    calendar_sync_store.update(mutate)

def _migrate_pipeline() -> None:
    cfg = calendar_sync_store.snapshot()
    try:
        version = int(cfg.get("pipeline_version") or 0)
    except (TypeError, ValueError):
        version = 0
    if version >= PIPELINE_VERSION:
        return

    def mutate(doc: dict) -> None:
        doc["pipeline_version"] = PIPELINE_VERSION
        doc["seen_dynamics"] = []

    calendar_sync_store.update(mutate)
    logger.info("日历同步流水线升级到 v%s，已清空动态处理缓存", PIPELINE_VERSION)

def _prepare_replays(
    replays: list[dict], existing: list[dict], ai_config: dict[str, str], prompt: str | None = None
) -> list[dict]:
    existing_by_bvid = {
        str(session.get("bvid")): session
        for session in existing
        if session.get("bvid")
    }
    pending: list[dict] = []
    for replay in replays:
        known = existing_by_bvid.get(str(replay.get("bvid") or ""))
        if known and known.get("title") and known.get("cat"):
            continue
        pending.append(replay)
    if not pending:
        return []

    rows = [
        {"i": index, "title": str(replay.get("title") or "")}
        for index, replay in enumerate(pending)
    ]
    classified = _classify_replay_titles(rows, ai_config, prompt)
    prepared: list[dict] = []
    for index, replay in enumerate(pending):
        pair = classified.get(index)
        if pair is None:
            match = next(
                (
                    session for session in existing
                    if session.get("date") == replay.get("date")
                    and session.get("time") == replay.get("time")
                    and session.get("cat")
                ),
                None,
            )
            if match is None:
                logger.warning("回放分类失败，本次跳过：%s %s", replay.get("date"), replay.get("bvid"))
                continue
            pair = (str(match["cat"]), bool(match.get("special")))
        replay["cat"], replay["special"] = pair
        prepared.append(replay)
    return prepared

def _run_pipeline(actor: User | None, *, trigger: str, pipeline: str) -> dict:
    entry = {
        "at": now_iso(),
        "trigger": trigger,
        "pipeline": pipeline,
        "ok": False,
        "added": 0,
        "corrected": 0,
        "skipped": 0,
        "removed": 0,
        "error": None,
    }
    try:
        _migrate_pipeline()
        cfg = migrate_ai_config()
        profile = settings_service.get().profile
        mid = (profile.uid or "").strip()
        if not mid:
            raise Invalid("请先在站点设置里填写主播 UID")
        if pipeline == "replay":
            series_id = (cfg.get("series_id") or "").strip()
            if not series_id:
                raise Invalid("请先配置回放合集编号")
        ai_config = _ai_config_for(cfg, pipeline)
        cookies = parse_cookies(cfg.get("cookies") or "")

        doc = calendar_store.load()
        existing = [dict(session) for session in doc.get("sessions", [])]
        today = datetime.now(tz=CN_TZ).date()
        since = today - timedelta(days=SYNC_LOOKBACK_DAYS)
        context = _context_items(existing, today)

        if pipeline == "schedule":
            incoming = fetch_schedule(
                mid,
                cookies,
                since,
                context,
                ai_config,
                str(cfg.get("schedule_prompt") or "") or schedule_prompt(),
            )
        else:
            replays = fetch_replays(mid, series_id, cookies, since)
            incoming = _prepare_replays(
                replays,
                existing,
                ai_config,
                str(cfg.get("replay_prompt") or "") or replay_prompt(),
            )
        merged, report = merge(existing, incoming, today=today)
        removed = []
        if pipeline == "schedule":
            merged, removed = expire_tentative(merged, today)
            for session in removed:
                _note(report, "removed", session)
            report["removed"] = len(removed)

        if report["added"] or report["corrected"] or removed:
            def write(draft: dict) -> None:
                draft["sessions"] = merged
                draft["updated_at"] = now_iso()

            calendar_store.update(write)
        entry.update(ok=True, **report)
    except Exception as exc:
        logger.exception("日历自动更新失败")
        entry["error"] = str(exc)[:200]

    _record(entry, pipeline)
    if actor is not None:
        audit.record(
            actor_id=actor.id,
            actor_nickname=actor.nickname,
            action=f"calendar.{pipeline}_sync_run",
            detail={
                "ok": entry["ok"],
                "added": entry["added"],
                "corrected": entry["corrected"],
                "removed": entry["removed"],
            },
        )
    return entry

def run(actor: User | None, *, trigger: str, pipeline: str = "both") -> dict:
    if pipeline in {"schedule", "replay"}:
        return _run_pipeline(actor, trigger=trigger, pipeline=pipeline)
    if pipeline != "both":
        raise Invalid("同步类型无效")
    results = [
        _run_pipeline(actor, trigger=trigger, pipeline=name)
        for name in ("schedule", "replay")
    ]
    combined = {
        "at": now_iso(),
        "trigger": trigger,
        "pipeline": "both",
        "ok": all(item["ok"] for item in results),
        "added": sum(item["added"] for item in results),
        "corrected": sum(item["corrected"] for item in results),
        "skipped": sum(item["skipped"] for item in results),
        "removed": sum(item["removed"] for item in results),
        "error": next((item["error"] for item in results if item["error"]), None),
    }
    return combined

def _due_pipelines(config: dict[str, Any], slot: str | None) -> list[str]:
    if slot is None:
        return []
    return [
        pipeline
        for pipeline in ("schedule", "replay")
        if config.get(f"{pipeline}_enabled")
        and config.get(f"last_{pipeline}_auto_slot") != slot
    ]

def _scheduler_loop() -> None:
    while True:
        time.sleep(30)
        try:
            cfg = calendar_sync_store.snapshot()
            slot = _auto_slot(datetime.now(), str(cfg.get("schedule") or "both"))
            for pipeline in _due_pipelines(cfg, slot):
                logger.info("开始%s定时更新", "日历" if pipeline == "schedule" else "回放")
                run(None, trigger="auto", pipeline=pipeline)
        except Exception:
            logger.exception("日历定时更新调度异常")

def start_scheduler() -> None:
    global _scheduler_started
    if _scheduler_started:
        return
    _scheduler_started = True
    threading.Thread(target=_scheduler_loop, daemon=True, name="calendar-sync").start()
