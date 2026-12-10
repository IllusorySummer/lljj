from __future__ import annotations

from pydantic import BaseModel, ConfigDict


class LiveStatus(BaseModel):
    model_config = ConfigDict(extra="ignore")

    live: bool = False
    room_id: str = ""
    title: str = ""
    checked_at: str = ""
    ok: bool = False
