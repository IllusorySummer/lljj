from __future__ import annotations

import json
import logging

from pydantic import ValidationError

from app.config import settings
from app.errors import Invalid, StaleSnapshot
from app.models.song import Song, SongUpdate
from app.models.sync import (
    RESOLVE_UPSTREAM,
    ConflictedUpstream,
    FieldDiff,
    LinkHeal,
    MergeableUpstream,
    RemovedUpstream,
    SyncApplyRequest,
    SyncApplyResult,
    SyncPreview,
    UpstreamSongCandidate,
)
from app.models.user import User
from app.security import generate_song_id
from app.services import audit, backup, settings as settings_service
from app.services.songs import renumber
from app.storage import paths
from app.storage.jsonstore import atomic_write_json
from app.storage.seeds import songs_store
from app.upstream import client, diff
from app.upstream.diff import DRIFT_FIELDS
from app.upstream.schema import UpstreamSong
from app.util import now_iso, parse_iso

logger = logging.getLogger(__name__)

_SUSPICIOUS_REMOVAL_RATIO = 0.2

_RESOLVABLE = frozenset(DRIFT_FIELDS)
def _field_payload(fields: list[diff.FieldDiff]) -> list[FieldDiff]:
    return [
        FieldDiff(
            field=item.field,
            baseline=item.baseline,
            local=item.local,
            upstream=item.upstream,
            local_changed=item.local_changed,
            upstream_changed=item.upstream_changed,
        )
        for item in fields
    ]

def _upstream_config(config: UpstreamConfig | None = None):
    config = config or settings_service.upstream_config()
    if not config.host or not config.uid:
        raise Invalid("请先填写可解析 UID 的 StarBot 链接")
    return config

async def preview(actor: User, upstream: UpstreamConfig | None = None) -> SyncPreview:
    config = _upstream_config(upstream)
    fetch = await client.fetch_songlist(host=config.host, uid=config.uid)

    snapshot_id = client.snapshot_id(fetch.raw)
    _write_snapshot(snapshot_id, fetch)

    local = [Song.model_validate(s) for s in songs_store.snapshot()["songs"]]
    result, matched = diff.compute(fetch.songs, local)

    warnings = list(fetch.warnings)
    warnings.extend(_sanity_warnings(result, len(local)))
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="sync.preview",
        detail={
            "upstream": len(fetch.songs),
            "local": len(local),
            "new": len(result.new),
            "mergeable": len(result.mergeable),
            "conflict": len(result.conflict),
            "removed": len(result.removed),
            "snapshot": snapshot_id[:19],
        },
    )

    return SyncPreview(
        snapshot_id=snapshot_id,
        fetched_at=fetch.fetched_at,
        upstream_count=len(fetch.songs),
        local_count=len(local),
        new=[
            UpstreamSongCandidate(
                upstream_id=item.id,
                name=item.name,
                singer=item.singer,
                language=item.language,
                style=item.style,
                pay=item.pay,
                guard=item.guard,
                remark=item.remark,
                video=item.video,
                first=item.first,
                duplicate_in_batch=item.id in result.duplicate_ids,
            )
            for item in result.new
        ],
        link_heal=[
            LinkHeal(
                local_id=heal.local.id,
                name=heal.local.name,
                singer=heal.local.singer,
                old_upstream_id=heal.local.upstream_id,
                new_upstream_id=heal.upstream.id,
            )
            for heal in result.link_heal
        ],
        removed_upstream=[
            RemovedUpstream(
                local_id=song.id,
                name=song.name,
                singer=song.singer,
                upstream_id=song.upstream_id or 0,
            )
            for song in result.removed
        ],
        mergeable=[
            MergeableUpstream(
                local_id=item.local.id,
                upstream_id=item.upstream.id,
                name=item.local.name,
                singer=item.local.singer,
                fields=_field_payload(item.fields),
            )
            for item in result.mergeable
        ],
        conflict=[
            ConflictedUpstream(
                local_id=item.local.id,
                upstream_id=item.upstream.id,
                name=item.local.name,
                singer=item.local.singer,
                fields=_field_payload(item.fields),
            )
            for item in result.conflict
        ],
        warnings=warnings,
    )

def apply(actor: User, payload: SyncApplyRequest) -> SyncApplyResult:
    _upstream_config()
    snapshot = _load_snapshot(payload.snapshot_id)

    upstream_by_id: dict[int, UpstreamSong] = {}
    for raw in snapshot.get("songs", []):
        try:
            item = UpstreamSong.model_validate(raw)
        except Exception:
            continue
        upstream_by_id[item.id] = item

    local = [Song.model_validate(s) for s in songs_store.snapshot()["songs"]]
    result, _ = diff.compute(list(upstream_by_id.values()), local)

    merge_by_local = {item.local.id: item for item in result.mergeable}
    conflict_by_local = {item.local.id: item for item in result.conflict}
    removed_by_local = {song.id: song for song in result.removed}

    seen: set[str] = set()
    skipped = 0

    patches: dict[str, dict] = {}
    for local_id in payload.merge_local_ids:
        if local_id in seen or local_id not in merge_by_local:
            skipped += 1
            continue
        seen.add(local_id)
        patches[local_id] = {
            item.field: item.upstream
            for item in merge_by_local[local_id].fields
            if item.field in _RESOLVABLE
        }

    for local_id in conflict_by_local:
        if local_id in seen:
            continue
        if not any(
            key.startswith(f"{local_id}.") for key in payload.resolve
        ):
            continue
        patch = _resolve_patch(local_id, conflict_by_local[local_id].fields, payload.resolve)
        seen.add(local_id)
        patches[local_id] = patch

    delete_ids: set[str] = set()
    for local_id in payload.delete_local_ids:
        if local_id in seen or local_id not in removed_by_local:
            skipped += 1
            continue
        seen.add(local_id)
        delete_ids.add(local_id)

    wanted_new: list[UpstreamSong] = []
    for upstream_id in payload.new_upstream_ids:
        item = upstream_by_id.get(upstream_id)
        if item is None:
            skipped += 1
            continue
        wanted_new.append(item)

    selected_local_ids = set(patches)

    holder: dict = {}

    def mutate(doc: dict) -> None:
        songs = doc["songs"]

        heal_map = {h.local.id: h.upstream for h in result.link_heal}
        for song in songs:
            upstream = heal_map.get(song.get("id"))
            if upstream is None:
                continue
            song["upstream_id"] = upstream.id
            song["upstream_raw"] = upstream.model_dump()
            song["updated_at"] = now_iso()
            song["updated_by"] = actor.id

        stamp = now_iso()
        for song in songs:
            song_id = song.get("id")
            if song_id not in selected_local_ids:
                continue
            patch = patches.get(song_id) or {}
            song.update(patch)
            upstream = merge_by_local.get(song_id) or conflict_by_local.get(song_id)
            if upstream is not None:
                song["upstream_raw"] = upstream.upstream.model_dump()
            song["rev"] = song.get("rev", 1) + 1
            song["updated_at"] = stamp
            song["updated_by"] = actor.id

        removed = 0
        if delete_ids:
            before = len(songs)
            doc["songs"] = [s for s in songs if s.get("id") not in delete_ids]
            removed = before - len(doc["songs"])

        seq = max((s.get("seq", 0) for s in doc["songs"]), default=0)
        for item in wanted_new:
            seq += 1
            song = Song(
                id=generate_song_id(),
                seq=seq,
                name=item.name,
                singer=item.singer,
                language=item.language,
                style=item.style,
                pay=item.pay,
                guard=item.guard,
                remark=item.remark,
                video=item.video,
                first=item.first,
                visible=True,
                origin="upstream",
                upstream_id=item.id,
                upstream_raw=item.model_dump(),
                rev=1,
                created_at=stamp,
                added_at=stamp,
                new_at=stamp,
                updated_at=stamp,
                updated_by=actor.id,
            )
            doc["songs"].append(song.model_dump(mode="json"))

        renumber(doc["songs"])

        doc["revision"] = doc.get("revision", 0) + 1
        doc["updated_at"] = now_iso()
        doc["updated_by"] = actor.id

        holder["total"] = len(doc["songs"])
        holder["removed"] = removed

    backup.snapshot_songs(songs_store.snapshot())
    songs_store.update(mutate)

    added = len(wanted_new)
    linked = len(result.link_heal)
    merged = sum(1 for local_id in patches if local_id in merge_by_local)
    resolved = sum(1 for local_id in patches if local_id in conflict_by_local)
    deleted = holder.get("removed", 0)

    message = (
        f"新增 {added} 首，更新 {merged} 首，解冲突 {resolved} 首，"
        f"删除 {deleted} 首，自愈关联 {linked} 首"
    )
    if skipped:
        message += f"（跳过 {skipped} 条）"

    settings_service.record_sync(
        ok=True,
        upstream_count=len(upstream_by_id),
        local_count=holder["total"],
        added=added,
        merged=merged,
        resolved=resolved,
        deleted=deleted,
        linked=linked,
        message=message,
    )
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="sync.apply",
        detail={
            "added": added,
            "merged": merged,
            "resolved": resolved,
            "deleted": deleted,
            "deleted_ids": sorted(delete_ids),
            "skipped": skipped,
            "linked": linked,
            "snapshot": payload.snapshot_id[:19],
        },
    )

    return SyncApplyResult(
        added=added,
        merged=merged,
        resolved=resolved,
        deleted=deleted,
        linked=linked,
        skipped=skipped,
        total=holder["total"],
        revision=songs_store.snapshot().get("revision", 0),
        message=message,
    )

def _resolve_patch(
    local_id: str, fields: list[diff.FieldDiff], resolve: dict[str, str]
) -> dict:
    raw: dict = {}
    for item in fields:
        if item.field not in _RESOLVABLE:
            continue
        value = resolve.get(f"{local_id}.{item.field}")
        if value is None:
            continue
        raw[item.field] = item.upstream if value == RESOLVE_UPSTREAM else value
    if not raw:
        return {}

    try:
        validated = SongUpdate.model_validate({**raw, "rev": 1})
    except ValidationError:
        logger.warning("解冲突的值校验失败，已忽略：%s", sorted(raw))
        return {}

    return {name: getattr(validated, name) for name in validated.model_fields_set if name != "rev"}

def _write_snapshot(snapshot_id: str, fetch) -> None:
    atomic_write_json(
        paths.upstream_snapshot_file(),
        {
            "snapshot_id": snapshot_id,
            "fetched_at": fetch.fetched_at,
            "view": fetch.view.model_dump(),
            "warnings": fetch.warnings,
            "songs": [s.model_dump() for s in fetch.songs],
        },
    )

def _load_snapshot(snapshot_id: str) -> dict:
    path = paths.upstream_snapshot_file()
    if not path.is_file():
        raise StaleSnapshot("还没有抓取过，请先点「抓取预览」")

    with open(path, encoding="utf-8") as f:
        snapshot = json.load(f)

    if snapshot.get("snapshot_id") != snapshot_id:
        raise StaleSnapshot("上游数据已更新，请重新抓取预览")

    fetched_at = snapshot.get("fetched_at", "")
    try:
        age_minutes = (parse_iso(now_iso()) - parse_iso(fetched_at)).total_seconds() / 60
    except (ValueError, TypeError):
        raise StaleSnapshot("快照时间戳异常，请重新抓取预览") from None

    if age_minutes > settings.snapshot_ttl_minutes:
        raise StaleSnapshot(
            f"预览已超过 {settings.snapshot_ttl_minutes} 分钟，请重新抓取以免对着旧数据确认"
        )

    return snapshot

def _sanity_warnings(result: diff.DiffResult, local_count: int) -> list[str]:
    warnings: list[str] = []
    if local_count and len(result.removed) > max(5, local_count * _SUSPICIOUS_REMOVAL_RATIO):
        warnings.append(
            f"本次有 {len(result.removed)} 首（占本地 {len(result.removed) / local_count:.0%}）"
            "显示为「上游已删除」。这个比例异常偏高，**请先确认上游接口是否正常**，"
            "再决定要不要勾选删除。未勾选的不会被改动。"
        )
    return warnings
