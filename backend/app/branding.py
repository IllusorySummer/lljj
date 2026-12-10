from __future__ import annotations

from app.services import settings as settings_service

NAME_PLACEHOLDER = "$name"
DEFAULT_STREAMER_NAME = "主播"


def streamer_name() -> str:
    name = settings_service.get().profile.name.strip()
    return name or DEFAULT_STREAMER_NAME


def replace_name(value: str) -> str:
    return value.replace(NAME_PLACEHOLDER, streamer_name())
