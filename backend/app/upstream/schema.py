from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

_STR_FIELDS = ("name", "singer", "language", "style", "first")
_INT_FIELDS = ("guard", "sequence")
_BOOL_FIELDS = ("status",)


def _none_to_empty(value: Any) -> Any:
    return "" if value is None else value

def _none_to_zero(value: Any) -> Any:
    return 0 if value is None else value

def _none_to_true(value: Any) -> Any:
    return True if value is None else value

class UpstreamSong(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: int
    name: str = ""
    singer: str = ""
    language: str = ""
    style: str = ""
    pay: float | None = None
    guard: int = 0
    gift: Any = None
    video: str | None = None
    remark: str | None = None
    status: bool = True
    sequence: int = 0
    first: str = ""

    _coerce_str = field_validator(*_STR_FIELDS, mode="before")(_none_to_empty)
    _coerce_int = field_validator(*_INT_FIELDS, mode="before")(_none_to_zero)
    _coerce_bool = field_validator(*_BOOL_FIELDS, mode="before")(_none_to_true)

class UpstreamView(BaseModel):

    model_config = ConfigDict(extra="ignore")

    uid: int | None = None
    roomId: int | None = None
    enabled: bool = True
    title: str = ""
    subTitle: str = ""
    caption: str = ""
    face: str = ""
    command: str = ""

    backColor: str = ""
    backImage: str = ""
    mobileBackImage: str = ""
    icon: str = ""
    cursor: str = ""
    forceCursor: bool = False
    titleColor: str = ""
    subTitleColor: str = ""
    sumColor: str = ""

    cols: str = ""

    pageSize: int = 20
    page: bool = False
    gifts: dict[str, Any] = Field(default_factory=dict)

    _coerce_str = field_validator(
        "title", "subTitle", "caption", "face", "command", "backColor",
        "backImage", "mobileBackImage", "icon", "cursor", "titleColor",
        "subTitleColor", "sumColor", "cols",
        mode="before",
    )(_none_to_empty)
    _coerce_page_size = field_validator("pageSize", mode="before")(_none_to_zero)
    _coerce_flags = field_validator("page", "enabled", mode="before")(_none_to_true)

class UpstreamFetch(BaseModel):

    view: UpstreamView
    songs: list[UpstreamSong]
    raw: dict[str, Any]
    fetched_at: str
    warnings: list[str] = Field(default_factory=list)
