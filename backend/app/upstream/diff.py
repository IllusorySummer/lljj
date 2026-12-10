from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

from app.models.song import Song
from app.upstream.schema import UpstreamSong
from app.util import song_key

DRIFT_FIELDS = (
    "name",
    "singer",
    "language",
    "style",
    "pay",
    "guard",
    "remark",
    "video",
    "first",
)


@dataclass
class FieldDiff:
    field: str
    baseline: Any
    local: Any
    upstream: Any
    local_changed: bool
    upstream_changed: bool

    @property
    def diverged(self) -> bool:
        if self.baseline is None:
            return not _same(self.local, self.upstream)
        return self.local_changed or self.upstream_changed

@dataclass
class LinkHeal:
    local: Song
    upstream: UpstreamSong

@dataclass
class Mergeable:
    local: Song
    upstream: UpstreamSong
    fields: list[FieldDiff]

@dataclass
class Conflict:
    local: Song
    upstream: UpstreamSong
    fields: list[FieldDiff]

@dataclass
class DiffResult:
    new: list[UpstreamSong] = field(default_factory=list)
    duplicate_ids: set[int] = field(default_factory=set)
    link_heal: list[LinkHeal] = field(default_factory=list)
    removed: list[Song] = field(default_factory=list)
    mergeable: list[Mergeable] = field(default_factory=list)
    conflict: list[Conflict] = field(default_factory=list)
    matched: int = 0


def _canonical(value: Any) -> Any:
    if value is None:
        return ""
    if isinstance(value, str):
        return " ".join(value.split())
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value

def _same(left: Any, right: Any) -> bool:
    return _canonical(left) == _canonical(right)

def changes(local: Song, upstream: UpstreamSong) -> list[FieldDiff]:
    baseline = local.upstream_raw
    current = upstream.model_dump()

    out: list[FieldDiff] = []
    for name in DRIFT_FIELDS:
        if baseline is not None and name not in baseline:
            continue
        local_value = getattr(local, name, None)
        upstream_value = current.get(name)
        base_value = baseline.get(name) if baseline is not None else None

        if baseline is None:
            local_changed = False
            upstream_changed = False
        else:
            local_changed = not _same(local_value, base_value)
            upstream_changed = not _same(upstream_value, base_value)

        out.append(
            FieldDiff(
                field=name,
                baseline=base_value,
                local=local_value,
                upstream=upstream_value,
                local_changed=local_changed,
                upstream_changed=upstream_changed,
            )
        )
    return out

def has_conflict(diffs: list[FieldDiff]) -> bool:
    return any(
        item.local_changed and item.upstream_changed and not _same(item.local, item.upstream)
        for item in diffs
    )

def _classify(local: Song, upstream: UpstreamSong) -> Mergeable | Conflict | None:
    diffs = [item for item in changes(local, upstream) if item.diverged]
    if not diffs:
        return None

    if local.upstream_raw is None or has_conflict(diffs):
        return Conflict(local=local, upstream=upstream, fields=diffs)

    incoming = [
        item
        for item in diffs
        if item.upstream_changed and not _same(item.local, item.upstream)
    ]
    if not incoming:
        return None
    return Mergeable(local=local, upstream=upstream, fields=incoming)

def compute(
    upstream: list[UpstreamSong], local: list[Song]
) -> tuple[DiffResult, int]:
    result = DiffResult()

    local_by_uid: dict[int, Song] = {}
    for song in local:
        if song.upstream_id is not None:
            local_by_uid.setdefault(song.upstream_id, song)

    matched_local_ids: set[str] = set()
    matched_count = 0

    for item in upstream:
        song = local_by_uid.get(item.id)
        if song is None or song.id in matched_local_ids:
            continue
        matched_local_ids.add(song.id)
        matched_count += 1
        classified = _classify(song, item)
        if isinstance(classified, Conflict):
            result.conflict.append(classified)
        elif isinstance(classified, Mergeable):
            result.mergeable.append(classified)

    unmatched_upstream = [u for u in upstream if u.id not in local_by_uid]
    available_local = [s for s in local if s.id not in matched_local_ids]

    locals_by_key: dict[tuple[str, str], list[Song]] = defaultdict(list)
    for song in available_local:
        locals_by_key[song_key(song.name, song.singer)].append(song)

    upstream_by_key: dict[tuple[str, str], list[UpstreamSong]] = defaultdict(list)
    for item in unmatched_upstream:
        upstream_by_key[song_key(item.name, item.singer)].append(item)

    linked_upstream_ids: set[int] = set()
    linked_local_ids: set[str] = set()

    for key, items in upstream_by_key.items():
        candidates = locals_by_key.get(key, [])
        if len(items) != 1 or len(candidates) != 1:
            continue
        result.link_heal.append(LinkHeal(local=candidates[0], upstream=items[0]))
        linked_upstream_ids.add(items[0].id)
        linked_local_ids.add(candidates[0].id)

    result.new = [u for u in unmatched_upstream if u.id not in linked_upstream_ids]
    result.duplicate_ids = _duplicates_within(result.new)

    result.removed = [
        s
        for s in available_local
        if s.id not in linked_local_ids and s.upstream_id is not None
    ]

    result.matched = matched_count
    return result, matched_count

def _duplicates_within(songs: list[UpstreamSong]) -> set[int]:
    buckets: dict[tuple[str, str], list[int]] = defaultdict(list)
    for song in songs:
        buckets[song_key(song.name, song.singer)].append(song.id)
    return {sid for ids in buckets.values() if len(ids) > 1 for sid in ids}
