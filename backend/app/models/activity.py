from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _clean(value: str | None, limit: int) -> str:
    return (value or "").strip()[:limit]


def _button_text(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = _clean(value, 30)
    if not cleaned:
        raise ValueError("活动按钮文案不能为空")
    return cleaned


class ActivityImage(BaseModel):
    filename: str
    thumb_filename: str = ""
    width: int = Field(default=0, ge=0)
    height: int = Field(default=0, ge=0)

    _f = field_validator("filename", "thumb_filename")(lambda value: _clean(value, 160))


class ActivityContent(BaseModel):
    model_config = ConfigDict(extra="ignore")

    opus_id: str = ""
    title: str = ""
    body: str = ""
    images: list[ActivityImage] = Field(default_factory=list)
    fetched_at: str = ""

    _o = field_validator("opus_id")(lambda value: _clean(value, 40))
    _t = field_validator("title")(lambda value: _clean(value, 200))
    _b = field_validator("body")(lambda value: _clean(value, 30000))
    _f = field_validator("fetched_at")(lambda value: _clean(value, 40))


class ActivityConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")

    enabled: bool = False
    button_text: str = "查看活动"
    show_delay_seconds: int = Field(default=3, ge=0, le=3600)
    restore_filter_on_open: bool = True
    link: str = ""
    content: ActivityContent | None = None

    _t = field_validator("button_text")(_button_text)
    _l = field_validator("link")(lambda value: _clean(value, 500))


class ActivityUpdate(BaseModel):
    enabled: bool | None = None
    button_text: str | None = None
    show_delay_seconds: int | None = Field(default=None, ge=0, le=3600)
    restore_filter_on_open: bool | None = None
    link: str | None = None
    refresh: bool = False

    _t = field_validator("button_text")(_button_text)
    _l = field_validator("link")(lambda value: _clean(value, 500))
