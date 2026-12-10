from __future__ import annotations

import re
from datetime import date as date_type
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, field_validator

CalendarCat = Literal["sing", "chat", "game", "other"]

MAX_TITLE = 200

_TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
_BV_RE = re.compile(r"BV[0-9A-Za-z]{10}")


def _valid_date(value: str) -> str:
    try:
        date_type.fromisoformat(value)
    except ValueError:
        raise ValueError("日期格式应为 YYYY-MM-DD") from None
    return value

def _valid_time(value: str) -> str:
    if not _TIME_RE.match(value):
        raise ValueError("时间格式应为 HH:MM")
    return value

def _clean_title(value: str | None) -> str | None:
    if value is None:
        return None
    text = " ".join(value.split())[:MAX_TITLE]
    return text or None

def _clean_bvid(value: str | None) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    match = _BV_RE.search(text)
    if match is None:
        raise ValueError("回放需填写 BV 号或 bilibili 视频链接")
    return match.group(0)

class CalendarSession(BaseModel):

    model_config = ConfigDict(extra="ignore")

    id: str
    date: str
    time: str
    cat: CalendarCat
    special: bool = False
    bvid: str | None = None
    title: str | None = None

class SessionCreate(BaseModel):

    date: str
    time: str
    cat: CalendarCat
    special: bool = False
    bvid: str | None = None
    title: str | None = None

    @field_validator("date")
    @classmethod
    def _check_date(cls, value: str) -> str:
        return _valid_date(value)

    @field_validator("time")
    @classmethod
    def _check_time(cls, value: str) -> str:
        return _valid_time(value)

    @field_validator("bvid")
    @classmethod
    def _check_bvid(cls, value: str | None) -> str | None:
        return _clean_bvid(value)

    @field_validator("title")
    @classmethod
    def _check_title(cls, value: str | None) -> str | None:
        return _clean_title(value)

class SessionUpdate(BaseModel):

    date: str | None = None
    time: str | None = None
    cat: CalendarCat | None = None
    special: bool | None = None
    bvid: str | None = None
    title: str | None = None

    @field_validator("date")
    @classmethod
    def _check_date(cls, value: str | None) -> str | None:
        return None if value is None else _valid_date(value)

    @field_validator("time")
    @classmethod
    def _check_time(cls, value: str | None) -> str | None:
        return None if value is None else _valid_time(value)

    @field_validator("bvid")
    @classmethod
    def _check_bvid(cls, value: str | None) -> str | None:
        return _clean_bvid(value)

    @field_validator("title")
    @classmethod
    def _check_title(cls, value: str | None) -> str | None:
        return _clean_title(value)

class SessionAdminPage(BaseModel):

    total: int
    updated_at: str | None
    sessions: list[CalendarSession]

class SyncConfigUpdate(BaseModel):

    schedule_enabled: bool | None = None
    replay_enabled: bool | None = None
    schedule: Literal["00:00", "12:00", "both"] | None = None
    cookies: str | None = None
    series_id: str | None = None
    schedule_ai_base_url: str | None = None
    schedule_ai_api_key: str | None = None
    schedule_ai_model: str | None = None
    replay_ai_base_url: str | None = None
    replay_ai_api_key: str | None = None
    replay_ai_model: str | None = None
    schedule_prompt: str | None = None
    replay_prompt: str | None = None

    @field_validator("schedule_ai_base_url", "replay_ai_base_url")
    @classmethod
    def _check_ai_base_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip().rstrip("/")
        if cleaned:
            parsed = urlsplit(cleaned)
            if parsed.scheme not in {"http", "https"} or not parsed.netloc:
                raise ValueError("AI Base URL 必须是 http 或 https 地址")
        return cleaned

    @field_validator("schedule_ai_api_key", "replay_ai_api_key")
    @classmethod
    def _clean_ai_api_key(cls, value: str | None) -> str | None:
        return None if value is None else value.strip()

    @field_validator("schedule_ai_model", "replay_ai_model")
    @classmethod
    def _clean_ai_model(cls, value: str | None) -> str | None:
        return None if value is None else value.strip()

    @field_validator("schedule_prompt", "replay_prompt")
    @classmethod
    def _check_prompt(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if len(value) > 30000:
            raise ValueError("提示词不能超过 30000 个字符")
        if not value.strip():
            raise ValueError("提示词不能为空")
        return value

    @field_validator("series_id")
    @classmethod
    def _check_series_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        text = value.strip()
        if text and not text.isdigit():
            raise ValueError("回放合集编号应为纯数字")
        return text
