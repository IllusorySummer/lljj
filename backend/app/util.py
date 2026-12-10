from __future__ import annotations

import unicodedata
from datetime import UTC, datetime


def now() -> datetime:
    return datetime.now(UTC)

def now_iso() -> str:
    return now().replace(microsecond=0).isoformat()

def parse_iso(value: str) -> datetime:
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt

def is_past(value: str) -> bool:
    try:
        return parse_iso(value) <= now()
    except (ValueError, TypeError):
        return True

def normalize(value: str | None) -> str:
    if not value:
        return ""
    folded = unicodedata.normalize("NFKC", value)
    folded = " ".join(folded.split())
    return folded.strip().casefold()

def song_key(name: str | None, singer: str | None) -> tuple[str, str]:
    return (normalize(name), normalize(singer))
