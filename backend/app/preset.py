from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from app.util import now_iso

_PRESET_FILE = Path(__file__).resolve().parent / "presets" / "default.json"


@lru_cache(maxsize=1)
def _data() -> dict:
    with open(_PRESET_FILE, encoding="utf-8") as handle:
        return json.load(handle)


def settings_document() -> dict:
    return _data().get("settings", {})


def songs_document() -> dict:
    stamp = now_iso()
    fields = (
        "id",
        "seq",
        "name",
        "singer",
        "language",
        "style",
        "pay",
        "guard",
        "remark",
        "first",
    )
    songs = []
    for raw in _data()["songs"]:
        song = {key: raw.get(key) for key in fields}
        song.update(
            video=None,
            visible=True,
            origin="manual",
            upstream_id=None,
            upstream_raw=None,
            pinned_at=None,
            new_at=None,
            rev=1,
            created_at=stamp,
            added_at=stamp,
            updated_at=stamp,
            updated_by=None,
        )
        songs.append(song)
    return {
        "schema_version": 1,
        "revision": 1,
        "updated_at": stamp,
        "updated_by": None,
        "songs": songs,
    }
