from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

Range = Literal["all", "today", "7d", "30d"]

TOP_LIMIT = 30

EVENT_VIEW = "view"
EVENT_COPY = "copy"

PAGE_SONGLIST = "songlist"
PAGE_INTRO = "intro"

COPY_MANUAL = "manual"
COPY_RANDOM = "random"


class EventIn(BaseModel):
    kind: Literal["view", "copy"]
    page: Literal["songlist", "intro"] = PAGE_SONGLIST
    source: Literal["manual", "random"] | None = None
    song_id: str | None = Field(default=None, max_length=40)
    song_name: str | None = Field(default=None, max_length=200)

class PageStats(BaseModel):
    page: str
    pv: int = 0
    uv: int = 0

class TopSong(BaseModel):
    song_id: str
    name: str
    singer: str = ""
    visible: bool = True
    manual: int = 0
    random: int = 0
    total: int = 0

class AnalyticsStats(BaseModel):
    range: Range
    since: str
    until: str
    pages: list[PageStats]
    top: list[TopSong]
    copy_total: int = 0
