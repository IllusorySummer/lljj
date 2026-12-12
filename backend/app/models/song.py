from __future__ import annotations

from typing import Literal
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field, field_validator

MAX_NAME = 120
MAX_SINGER = 200
MAX_LANGUAGE = 24
MAX_STYLE = 60
MAX_REMARK = 200
MAX_REMARK_ICON_URL = 500


def _clean(value: str | None, limit: int) -> str:
    return " ".join((value or "").split())[:limit]

class RemarkIcon(BaseModel):

    model_config = ConfigDict(extra="ignore")

    kind: Literal["bilibili"]
    url: str

    @field_validator("url")
    @classmethod
    def _valid_url(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if len(cleaned) > MAX_REMARK_ICON_URL:
            raise ValueError("备注图标链接不能超过 500 个字符")
        parsed = urlparse(cleaned)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or any(char.isspace() for char in cleaned)
        ):
            raise ValueError("备注图标链接必须是有效的 HTTP(S) URL")
        return cleaned

class Song(BaseModel):

    model_config = ConfigDict(extra="ignore")

    id: str
    seq: int

    name: str
    singer: str
    language: str = ""
    style: str = ""
    pay: float | None = None
    guard: int = 0
    remark: str | None = None
    remark_icon: RemarkIcon | None = None
    video: str | None = None
    first: str = ""

    visible: bool = True
    origin: Literal["upstream", "manual"] = "manual"
    upstream_id: int | None = None
    upstream_raw: dict | None = None

    pinned_at: str | None = None
    new_at: str | None = None

    rev: int = 1
    created_at: str
    added_at: str | None = None
    updated_at: str
    updated_by: str | None = None

class SongPublic(BaseModel):

    id: str
    seq: int
    name: str
    singer: str
    language: str
    style: str
    pay: float | None
    guard: int
    remark: str | None
    remark_icon: RemarkIcon | None
    first: str
    pinned: bool
    is_new: bool

    @classmethod
    def of(cls, song: Song, *, pinned: bool, is_new: bool) -> SongPublic:
        data = song.model_dump(include=set(cls.model_fields))
        data["pinned"] = pinned
        data["is_new"] = is_new
        return cls(**data)

class SongAdmin(SongPublic):

    visible: bool
    origin: Literal["upstream", "manual"]
    upstream_id: int | None
    pinned_at: str | None
    new_at: str | None
    rev: int
    created_at: str
    updated_at: str

    @classmethod
    def of(cls, song: Song, *, pinned: bool, is_new: bool) -> SongAdmin:
        data = song.model_dump(include=set(cls.model_fields))
        data["pinned"] = pinned
        data["is_new"] = is_new
        return cls(**data)

class SongCreate(BaseModel):
    name: str
    singer: str = ""
    language: str = ""
    style: str = ""
    pay: float | None = Field(default=None, ge=0)
    guard: int = Field(default=0, ge=0, le=3)
    remark: str | None = None
    remark_icon: RemarkIcon | None = None
    video: str | None = None
    first: str = ""
    visible: bool = True
    pinned: bool = False
    seq: int | None = None

    _n = field_validator("name")(lambda v: _clean(v, MAX_NAME))
    _s = field_validator("singer")(lambda v: _clean(v, MAX_SINGER))
    _l = field_validator("language")(lambda v: _clean(v, MAX_LANGUAGE))
    _st = field_validator("style")(lambda v: _clean(v, MAX_STYLE))

    @field_validator("name")
    @classmethod
    def _name_required(cls, value: str) -> str:
        if not value:
            raise ValueError("歌名不能为空")
        return value

class SongUpdate(BaseModel):

    name: str | None = None
    singer: str | None = None
    language: str | None = None
    style: str | None = None
    pay: float | None = Field(default=None, ge=0)
    guard: int | None = Field(default=None, ge=0, le=3)
    remark: str | None = None
    remark_icon: RemarkIcon | None = None
    video: str | None = None
    first: str | None = None
    visible: bool | None = None
    pinned: bool | None = None
    is_new: bool | None = None
    seq: int | None = None
    rev: int

class SongBulkUpdate(BaseModel):

    ids: list[str] = Field(min_length=1, max_length=2000)
    visible: bool | None = None
    language: str | None = None
    style: str | None = None

class SongBulkDelete(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=2000)


class SongAdminPage(BaseModel):
    total: int
    revision: int
    updated_at: str
    new_days: int
    songs: list[SongAdmin]
