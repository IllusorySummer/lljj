from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.activity import ActivityConfig

MAX_TEXT = 60
MAX_INTRO_BODY = 800
MAX_EGG_TEXT = 300
MAX_EGG_URL = 400
MAX_EGGS = 40
DEFAULT_EGG_SIZE = 23
MIN_EGG_SIZE = 8
MAX_EGG_SIZE = 160
DEFAULT_DEBUT_DATE = ""

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _clean(value: str | None, limit: int) -> str:
    return " ".join((value or "").split())[:limit]

def _clean_date(value: str | None) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        return DEFAULT_DEBUT_DATE
    if not _DATE_RE.match(text):
        raise ValueError("日期格式应为 YYYY-MM-DD")
    return text

def _lenient_date(value: str | None) -> str:
    try:
        return _clean_date(value) or DEFAULT_DEBUT_DATE
    except ValueError:
        return DEFAULT_DEBUT_DATE

def _clean_multiline(value: str | None, limit: int) -> str:
    lines = [" ".join(line.split()) for line in (value or "").splitlines()]
    return "\n".join(line for line in lines if line)[:limit]

class StreamerProfile(BaseModel):
    name: str = "主播"
    avatar: str = ""
    hover_avatar: str = ""
    room_id: str = ""
    uid: str = ""

    _n = field_validator("name")(lambda v: _clean(v, MAX_TEXT))
    _a = field_validator("avatar", "hover_avatar")(lambda v: _clean(v, 120))
    _r = field_validator("room_id")(lambda v: _clean(v, 32))
    _u = field_validator("uid")(lambda v: _clean(v, 32))

class IntroContent(BaseModel):
    title: str = "主播介绍"
    body: str = "欢迎来到我的点歌歌单。"
    idcard_image: str = ""

    _t = field_validator("title")(lambda v: _clean(v, MAX_TEXT))
    _b = field_validator("body")(lambda v: _clean_multiline(v, MAX_INTRO_BODY))
    _i = field_validator("idcard_image")(lambda v: _clean(v, 120))

class EggPoint(BaseModel):

    model_config = ConfigDict(extra="ignore")

    id: str
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    kind: Literal["note", "bilibili"] = "note"
    text: str = ""
    image: str = ""
    url: str = ""
    cover: str = ""
    avatar: str = ""
    title: str = ""
    date: str = ""
    duration: int = Field(default=0, ge=0, le=86400)
    size: int = Field(default=DEFAULT_EGG_SIZE, ge=MIN_EGG_SIZE, le=MAX_EGG_SIZE)

    _t = field_validator("text")(lambda v: _clean_multiline(v, MAX_EGG_TEXT))
    _i = field_validator("image", "cover", "avatar")(lambda v: _clean(v, 120))
    _u = field_validator("url")(lambda v: _clean(v, MAX_EGG_URL))
    _ti = field_validator("title")(lambda v: _clean(v, 200))
    _d = field_validator("date")(lambda v: _clean(v, 32))

class SonglistConfig(BaseModel):
    command: str = "点歌 $"
    new_days: int = Field(default=20, ge=1, le=365)

    @field_validator("command")
    @classmethod
    def _command_required(cls, value: str) -> str:
        cleaned = _clean(value, 20)
        if not cleaned:
            raise ValueError("点歌指令前缀不能为空")
        return cleaned if "$" in cleaned else f"{cleaned} $"

class CalendarConfig(BaseModel):
    public_enabled: bool = False
    name: str = "直播日历"
    duration_minutes: int = Field(default=180, ge=15, le=1440)

    @field_validator("name")
    @classmethod
    def _name_required(cls, value: str) -> str:
        cleaned = _clean(value, MAX_TEXT)
        if not cleaned:
            raise ValueError("日历名称不能为空")
        return cleaned

class BackendConfig(BaseModel):
    session_ttl_days: int = Field(default=7, ge=1, le=365)
    remember_ttl_days: int = Field(default=30, ge=1, le=3650)
    max_sessions_per_user: int = Field(default=20, ge=1, le=100)
    keep_backups: int = Field(default=20, ge=1, le=200)

class UpstreamConfig(BaseModel):

    host: str = ""
    uid: str = ""
    link: str = ""

    @field_validator("uid")
    @classmethod
    def _digits(cls, value: str) -> str:
        cleaned = value.strip()
        if cleaned and not cleaned.isdigit():
            raise ValueError("uid 必须是纯数字字符串")
        return cleaned

    _l = field_validator("link")(lambda v: _clean(v, 400))

    @field_validator("host")
    @classmethod
    def _bare_host(cls, value: str) -> str:
        cleaned = value.strip().rstrip("/")
        if cleaned and ("/" in cleaned or ":" in cleaned):
            raise ValueError("必须是裸域名，例如 bot.starlwr.com")
        return cleaned

class LastSync(BaseModel):
    at: str
    ok: bool
    upstream_count: int = 0
    local_count: int = 0
    added: int = 0
    merged: int = 0
    resolved: int = 0
    deleted: int = 0
    linked: int = 0
    message: str = ""

class SiteSettings(BaseModel):
    model_config = ConfigDict(extra="ignore")

    title: str = "主播的歌单"
    profile: StreamerProfile = Field(default_factory=StreamerProfile)
    favicon_image: str = ""
    background_image: str = ""
    songlist: SonglistConfig = Field(default_factory=SonglistConfig)
    calendar: CalendarConfig = Field(default_factory=CalendarConfig)
    intro: IntroContent = Field(default_factory=IntroContent)
    intro_enabled: bool = True
    github_enabled: bool = True
    activity: ActivityConfig = Field(default_factory=ActivityConfig)
    eggs: list[EggPoint] = Field(default_factory=list)
    debut_date: str = DEFAULT_DEBUT_DATE
    backend: BackendConfig = Field(default_factory=BackendConfig)
    upstream: UpstreamConfig = Field(default_factory=UpstreamConfig)
    last_sync: LastSync | None = None
    updated_at: str = ""
    updated_by: str | None = None

    _t = field_validator("title")(lambda v: _clean(v, MAX_TEXT))
    _bg = field_validator("background_image")(lambda v: _clean(v, 120))
    _d = field_validator("debut_date")(_lenient_date)

class SiteSettingsUpdate(BaseModel):
    title: str | None = None
    profile: StreamerProfile | None = None
    favicon_image: str | None = None
    background_image: str | None = None
    songlist: SonglistConfig | None = None
    calendar: CalendarConfig | None = None
    backend: BackendConfig | None = None
    upstream: UpstreamConfig | None = None
    debut_date: str | None = None
    github_enabled: bool | None = None

    _bg = field_validator("background_image")(lambda v: _clean(v, 120))
    _favicon = field_validator("favicon_image")(lambda v: _clean(v, 120))
    _d = field_validator("debut_date")(_clean_date)

class IntroUpdate(BaseModel):
    title: str | None = None
    body: str | None = None
    idcard_image: str | None = None
    enabled: bool | None = None
    debut_date: str | None = None

    _i = field_validator("idcard_image")(lambda v: _clean(v, 120))
    _d = field_validator("debut_date")(_clean_date)

class EggsUpdate(BaseModel):
    eggs: list[EggPoint] = Field(default_factory=list, max_length=MAX_EGGS)

class EggResolveRequest(BaseModel):

    model_config = ConfigDict(extra="ignore")

    url: str = ""

    _u = field_validator("url")(lambda v: _clean(v, MAX_EGG_URL))

class BilibiliProfileImportRequest(BaseModel):
    link: str = Field(min_length=1, max_length=500)
