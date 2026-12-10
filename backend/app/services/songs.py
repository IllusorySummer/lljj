from __future__ import annotations

import threading
from collections import Counter
from datetime import datetime, timedelta
from typing import Any

from app.errors import Conflict, NotFound
from app.models.song import (
    Song,
    SongAdmin,
    SongBulkDelete,
    SongBulkUpdate,
    SongCreate,
    SongPublic,
    SongUpdate,
)
from app.models.user import User
from app.security import generate_song_id
from app.services import audit, backup
from app.services import settings as settings_service
from app.storage.seeds import songs_store
from app.util import now, now_iso, parse_iso

_SEQ_STEP = 10
RECENT_DAYS = 45
NEW_DAYS = 20

_public_cache: dict[str, Any] = {
    "revision": None,
    "new_days": None,
    "expires_at": None,
    "payload": None,
}
_cache_lock = threading.Lock()


def _all() -> list[dict]:
    return songs_store.snapshot()["songs"]

def sort_key(song: dict) -> tuple[int, str]:
    return (song.get("seq", 0), song.get("id", ""))

def _stamp(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        return parse_iso(raw)
    except (ValueError, TypeError):
        return None

def is_fresh(song: dict, moment: datetime, new_days: int = NEW_DAYS) -> bool:
    stamp = _stamp(song.get("new_at"))
    return stamp is not None and moment - stamp < timedelta(days=new_days)

def order_key(
    song: dict, moment: datetime, new_days: int = NEW_DAYS
) -> tuple[int, int, float, int, str]:
    hidden = 0 if song.get("visible", True) else 1

    fresh = _stamp(song.get("new_at"))
    if fresh is not None and moment - fresh < timedelta(days=new_days):
        return (hidden, 0, -fresh.timestamp(), 0, song.get("id", ""))

    pinned = _stamp(song.get("pinned_at"))
    if pinned is not None:
        return (hidden, 1, -pinned.timestamp(), 0, song.get("id", ""))

    return (hidden, 2, 0.0, song.get("seq", 0), song.get("id", ""))

def _ordered(moment: datetime, new_days: int = NEW_DAYS) -> list[dict]:
    return sorted(_all(), key=lambda song: order_key(song, moment, new_days))

def _public(song: dict, seq: int, moment: datetime, new_days: int) -> SongPublic:
    view = SongPublic.of(
        Song.model_validate(song),
        pinned=song.get("pinned_at") is not None,
        is_new=is_fresh(song, moment, new_days),
    )
    view.seq = seq
    return view

def _admin(song: dict, seq: int, moment: datetime, new_days: int) -> SongAdmin:
    view = SongAdmin.of(
        Song.model_validate(song),
        pinned=song.get("pinned_at") is not None,
        is_new=is_fresh(song, moment, new_days),
    )
    view.seq = seq
    return view

def list_admin() -> list[SongAdmin]:
    moment = now()
    new_days = settings_service.get().songlist.new_days
    return [
        _admin(song, index, moment, new_days)
        for index, song in enumerate(_ordered(moment, new_days), start=1)
    ]

def locate(song_id: str) -> SongAdmin:
    moment = now()
    new_days = settings_service.get().songlist.new_days
    for index, song in enumerate(_ordered(moment, new_days), start=1):
        if song.get("id") == song_id:
            return _admin(song, index, moment, new_days)
    raise NotFound("歌曲不存在")

def _next_new_expiry(
    ordered: list[dict], moment: datetime, new_days: int = NEW_DAYS
) -> datetime | None:
    upcoming = []
    for song in ordered:
        if not song.get("visible", True):
            continue
        fresh = _stamp(song.get("new_at"))
        if fresh is None:
            continue
        expiry = fresh + timedelta(days=new_days)
        if moment < expiry:
            upcoming.append(expiry)
    return min(upcoming, default=None)

def public_payload() -> tuple[dict, int]:
    doc = songs_store.snapshot()
    revision = doc.get("revision", 0)
    moment = now()
    new_days = settings_service.get().songlist.new_days

    with _cache_lock:
        expires_at = _public_cache["expires_at"]
        if (
            _public_cache["revision"] == revision
            and _public_cache["new_days"] == new_days
            and _public_cache["payload"] is not None
            and (expires_at is None or moment < expires_at)
        ):
            return _public_cache["payload"], revision

    ordered = _ordered(moment, new_days)
    expires_at = _next_new_expiry(ordered, moment, new_days)
    songs = [
        _public(song, index, moment, new_days).model_dump(mode="json")
        for index, song in enumerate(ordered, start=1)
        if song.get("visible", True)
    ]
    payload = {
        "total": len(songs),
        "revision": revision,
        "updated_at": doc.get("updated_at", ""),
        "songs": songs,
    }

    with _cache_lock:
        _public_cache["revision"] = revision
        _public_cache["new_days"] = new_days
        _public_cache["expires_at"] = expires_at
        _public_cache["payload"] = payload
    return payload, revision

def stats() -> dict[str, Any]:
    songs = _all()
    visible = [s for s in songs if s.get("visible", True)]
    return {
        "total": len(songs),
        "visible": len(visible),
        "hidden": len(songs) - len(visible),
        "recent_45d": _count_recent(songs, RECENT_DAYS),
        "paid": sum(1 for s in songs if s.get("pay")),
        "languages": _facets(visible, "language"),
        "styles": _facets(visible, "style"),
    }

def _count_recent(songs: list[dict], days: int) -> int:
    cutoff = now() - timedelta(days=days)
    total = 0
    for song in songs:
        raw = song.get("added_at")
        if not raw:
            continue
        try:
            if parse_iso(raw) >= cutoff:
                total += 1
        except ValueError:
            continue
    return total

def _split_multi(raw: str) -> list[str]:
    parts = [part.strip() for part in raw.split("/")]
    return [part for part in parts if part]

def _facets(songs: list[dict], field: str) -> list[dict[str, Any]]:
    counts: Counter[str] = Counter()
    for song in songs:
        raw = (song.get(field) or "").strip()
        for value in _split_multi(raw) or ["未分类"]:
            counts[value] += 1
    return [
        {"value": value, "count": count}
        for value, count in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    ]

def create(actor: User, payload: SongCreate) -> Song:
    fields = payload.model_dump()
    explicit_seq = fields.pop("seq", None)
    pinned = fields.pop("pinned", False)
    holder: dict = {}

    def mutate(doc: dict) -> None:
        songs = doc["songs"]
        seq = explicit_seq if explicit_seq is not None else _next_seq(songs)
        stamp = now_iso()
        song = Song(
            id=generate_song_id(),
            seq=seq,
            origin="manual",
            upstream_id=None,
            upstream_raw=None,
            rev=1,
            created_at=stamp,
            added_at=stamp,
            new_at=stamp,
            pinned_at=stamp if pinned else None,
            updated_at=stamp,
            updated_by=actor.id,
            **fields,
        )
        songs.append(song.model_dump(mode="json"))
        renumber(songs)
        doc["revision"] = doc.get("revision", 0) + 1
        doc["updated_at"] = now_iso()
        doc["updated_by"] = actor.id
        holder.update(_find_doc(doc, song.id) or {})

    backup.snapshot_songs(songs_store.snapshot())
    songs_store.update(mutate)

    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="song.create",
        target=holder.get("id", ""),
        detail={"name": fields["name"], "singer": fields["singer"]},
    )
    return Song.model_validate(holder)

def update(actor: User, song_id: str, payload: SongUpdate) -> Song:
    holder: dict = {}

    def mutate(doc: dict) -> None:
        target = _find_doc(doc, song_id)
        if target is None:
            raise NotFound("歌曲不存在")
        if payload.rev != target.get("rev", 1):
            raise Conflict("该歌曲已被他人修改，请刷新后重试")

        changes = payload.model_dump(exclude_unset=True, exclude={"rev"})
        changes.pop("seq", None)
        if "name" in changes and not (changes["name"] or "").strip():
            raise Conflict("歌名不能为空")

        stamp = now_iso()
        for flag, field in (("pinned", "pinned_at"), ("is_new", "new_at")):
            if flag not in changes:
                continue
            wanted = changes.pop(flag)
            if not wanted:
                target[field] = None
            elif target.get(field) is None:
                target[field] = stamp

        target.update(changes)
        target["rev"] = target.get("rev", 1) + 1
        target["updated_at"] = now_iso()
        target["updated_by"] = actor.id

        doc["revision"] = doc.get("revision", 0) + 1
        doc["updated_at"] = now_iso()
        doc["updated_by"] = actor.id
        holder.update(target)

    backup.snapshot_songs(songs_store.snapshot())
    songs_store.update(mutate)

    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="song.update",
        target=song_id,
        detail={"fields": sorted(payload.model_dump(exclude_unset=True, exclude={"rev"}))},
    )
    return Song.model_validate(holder)

def delete(actor: User, song_id: str) -> None:
    def mutate(doc: dict) -> None:
        target = _find_doc(doc, song_id)
        if target is None:
            raise NotFound("歌曲不存在")
        doc["songs"] = [s for s in doc["songs"] if s.get("id") != song_id]
        doc["revision"] = doc.get("revision", 0) + 1
        doc["updated_at"] = now_iso()
        doc["updated_by"] = actor.id

    backup.snapshot_songs(songs_store.snapshot())
    songs_store.update(mutate)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="song.delete",
        target=song_id,
    )

def bulk_update(actor: User, payload: SongBulkUpdate) -> int:
    changes = payload.model_dump(exclude_unset=True, exclude={"ids"})
    changes = {k: v for k, v in changes.items() if v is not None}
    if not changes:
        return 0

    wanted = set(payload.ids)
    touched = 0

    def mutate(doc: dict) -> None:
        nonlocal touched
        for song in doc["songs"]:
            if song.get("id") not in wanted:
                continue
            song.update(changes)
            song["rev"] = song.get("rev", 1) + 1
            song["updated_at"] = now_iso()
            song["updated_by"] = actor.id
            touched += 1
        doc["revision"] = doc.get("revision", 0) + 1
        doc["updated_at"] = now_iso()
        doc["updated_by"] = actor.id

    backup.snapshot_songs(songs_store.snapshot())
    songs_store.update(mutate)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="song.bulk_update",
        detail={"count": touched, "fields": sorted(changes)},
    )
    return touched

def bulk_delete(actor: User, payload: SongBulkDelete) -> int:
    wanted = set(payload.ids)
    removed = 0

    def mutate(doc: dict) -> None:
        nonlocal removed
        before = len(doc["songs"])
        doc["songs"] = [s for s in doc["songs"] if s.get("id") not in wanted]
        removed = before - len(doc["songs"])
        doc["revision"] = doc.get("revision", 0) + 1
        doc["updated_at"] = now_iso()
        doc["updated_by"] = actor.id

    backup.snapshot_songs(songs_store.snapshot())
    songs_store.update(mutate)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="song.bulk_delete",
        detail={"count": removed},
    )
    return removed

def replace_all(actor: User, incoming: list[dict], *, source: str) -> int:
    def mutate(doc: dict) -> None:
        doc["songs"] = incoming
        renumber(doc["songs"])
        doc["revision"] = doc.get("revision", 0) + 1
        doc["updated_at"] = now_iso()
        doc["updated_by"] = actor.id

    backup.snapshot_songs(songs_store.snapshot())
    songs_store.update(mutate)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action=f"song.replace_all.{source}",
        detail={"count": len(incoming)},
    )
    return len(incoming)

def _find_doc(doc: dict, song_id: str) -> dict | None:
    for song in doc.get("songs", []):
        if song.get("id") == song_id:
            return song
    return None

def _next_seq(songs: list[dict]) -> int:
    if not songs:
        return _SEQ_STEP
    return max(s.get("seq", 0) for s in songs) + _SEQ_STEP

def renumber(songs: list[dict]) -> None:
    songs.sort(key=sort_key)
    for index, song in enumerate(songs, start=1):
        song["seq"] = index
