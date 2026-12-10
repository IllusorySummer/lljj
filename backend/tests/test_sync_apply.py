from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path

import pytest

from app.errors import Invalid
from app.models.song import Song
from app.models.sync import SyncApplyRequest
from app.models.user import User
from app.services import settings as settings_service, sync
from app.storage import paths
from app.storage.jsonstore import atomic_write_json
from app.storage.seeds import settings_store, songs_store
from app.upstream.schema import UpstreamSong
from app.util import now_iso

SNAPSHOT_ID = "snap-test-0001"
NO_BASELINE = object()


@pytest.fixture
def actor() -> User:
    return User(
        id="u_synctest",
        nickname="同步测试",
        role="system_admin",
        key="jz_synctest",
        created_at=now_iso(),
    )

@pytest.fixture(autouse=True)
def clean() -> Iterator[None]:
    songs_store.update(lambda doc: doc.update(songs=[]) or doc)
    settings_store.update(
        lambda doc: doc.update(
            upstream={"host": "example.com", "uid": "123", "enabled": True}
        )
        or doc
    )
    _snapshot_path().unlink(missing_ok=True)
    yield

def _snapshot_path() -> Path:
    return paths.upstream_snapshot_file()

def upstream_song(uid: int, **fields) -> UpstreamSong:
    body = {
        "id": uid,
        "name": "测试曲目",
        "singer": "测试歌手",
        "language": "国语",
        "style": "流行",
        "pay": None,
        "guard": 0,
        "remark": None,
        "video": None,
        "first": "C",
    }
    body.update(fields)
    return UpstreamSong.model_validate(body)

def local_song(song_id: str, item: UpstreamSong, *, baseline=NO_BASELINE, **fields) -> dict:
    if baseline is NO_BASELINE:
        baseline_value = item.model_dump()
    elif baseline is None:
        baseline_value = None
    else:
        baseline_value = {**item.model_dump(), **baseline}

    stamp = now_iso()
    record = {
        "id": song_id,
        "seq": int(song_id.split("_")[-1]) if song_id.split("_")[-1].isdigit() else 1,
        "name": item.name,
        "singer": item.singer,
        "language": item.language,
        "style": item.style,
        "pay": item.pay,
        "guard": item.guard,
        "remark": item.remark,
        "video": item.video,
        "first": item.first,
        "visible": True,
        "origin": "upstream",
        "upstream_id": item.id,
        "upstream_raw": baseline_value,
        "rev": 1,
        "created_at": stamp,
        "added_at": stamp,
        "updated_at": stamp,
        "updated_by": None,
    }
    record.update(fields)
    return record

def write_snapshot(items: list[UpstreamSong]) -> None:
    atomic_write_json(
        _snapshot_path(),
        {
            "snapshot_id": SNAPSHOT_ID,
            "fetched_at": now_iso(),
            "view": {},
            "warnings": [],
            "songs": [item.model_dump() for item in items],
        },
    )

def seed(records: list[dict]) -> None:
    songs_store.update(lambda doc: doc.update(songs=records) or doc)

def stored(song_id: str) -> dict | None:
    for song in songs_store.snapshot()["songs"]:
        if song.get("id") == song_id:
            return song
    return None

def run(actor: User, **kwargs) -> sync.SyncApplyResult:
    return sync.apply(actor, SyncApplyRequest(snapshot_id=SNAPSHOT_ID, **kwargs))

def test_deleting_removes_the_record(actor: User) -> None:
    item = upstream_song(1)
    seed([local_song("s_1", item)])
    write_snapshot([])

    result = run(actor, delete_local_ids=["s_1"])

    assert result.deleted == 1
    assert stored("s_1") is None
    assert result.total == 0

def test_deleting_writes_a_backup(actor: User) -> None:
    item = upstream_song(1)
    seed([local_song("s_1", item)])
    write_snapshot([])

    before = set(paths.backups_dir().glob("songs-*.json"))
    run(actor, delete_local_ids=["s_1"])
    after = set(paths.backups_dir().glob("songs-*.json"))

    added = after - before
    assert len(added) == 1
    saved = json.loads(added.pop().read_text(encoding="utf-8"))
    assert len(saved["songs"]) == 1, "备份必须是删除前的状态，能还原那一首"

def test_unselected_deletions_are_left_alone(actor: User) -> None:
    item = upstream_song(1)
    seed([local_song("s_1", item)])
    write_snapshot([])

    result = run(actor)

    assert result.deleted == 0
    assert stored("s_1") is not None, "没勾选的删除绝不生效"

def test_merge_only_touches_the_changed_fields(actor: User) -> None:
    item = upstream_song(1, style="流行")
    seed([local_song("s_1", item, baseline={"style": "流行", "remark": None}, remark="本地备注")])
    write_snapshot([upstream_song(1, style="摇滚", pay=30.0)])

    result = run(actor, merge_local_ids=["s_1"])

    assert result.merged == 1
    record = stored("s_1")
    assert record["style"] == "摇滚", "上游改过的字段被合并"
    assert record["pay"] == 30.0
    assert record["remark"] == "本地备注", "本地自己的修改不能被碰"

def test_merge_advances_the_baseline(actor: User) -> None:
    item = upstream_song(1, style="流行")
    seed([local_song("s_1", item, baseline={"style": "流行"})])
    updated = upstream_song(1, style="摇滚")
    write_snapshot([updated])

    run(actor, merge_local_ids=["s_1"])

    assert stored("s_1")["upstream_raw"]["style"] == "摇滚", "基点要前移到上游当前值"

def test_custom_resolution_value_is_applied(actor: User) -> None:
    item = upstream_song(1, style="流行")
    seed([local_song("s_1", item, baseline={"style": "流行"}, style="民谣")])
    write_snapshot([upstream_song(1, style="摇滚")])

    result = run(actor, resolve={"s_1.style": "流行/摇滚"})

    assert result.resolved == 1
    assert stored("s_1")["style"] == "流行/摇滚"

def test_resolution_can_accept_the_upstream_value(actor: User) -> None:
    item = upstream_song(1, style="流行")
    seed([local_song("s_1", item, baseline={"style": "流行"}, style="民谣")])
    write_snapshot([upstream_song(1, style="摇滚")])

    result = run(actor, resolve={"s_1.style": "upstream"})

    assert result.resolved == 1
    assert stored("s_1")["style"] == "摇滚"

def test_resolution_can_keep_the_local_value(actor: User) -> None:
    item = upstream_song(1, style="流行")
    seed([local_song("s_1", item, baseline={"style": "流行"}, style="民谣")])
    updated = upstream_song(1, style="摇滚")
    write_snapshot([updated])

    result = run(actor, resolve={"s_1.style": "民谣"})

    assert result.resolved == 1
    record = stored("s_1")
    assert record["style"] == "民谣"
    assert record["upstream_raw"]["style"] == "摇滚", "选了本地值也要推进基点，否则永远解不完"

def test_untouched_conflict_is_not_resolved(actor: User) -> None:
    item = upstream_song(1, style="流行")
    seed([local_song("s_1", item, baseline={"style": "流行"}, style="民谣")])
    write_snapshot([upstream_song(1, style="摇滚")])

    result = run(actor)

    assert result.resolved == 0
    assert stored("s_1")["style"] == "民谣", "没解冲突就什么都不动"

def test_field_outside_the_whitelist_is_ignored(actor: User) -> None:
    item = upstream_song(1, style="流行")
    seed([local_song("s_1", item, baseline={"style": "流行"}, style="民谣")])
    write_snapshot([upstream_song(1, style="摇滚")])

    run(actor, resolve={"s_1.style": "折中", "s_1.id": "s_hacked", "s_1.visible": "false"})

    record = stored("s_1")
    assert record["id"] == "s_1", "id 不在白名单里"
    assert record["visible"] is True, "visible 不在白名单里"

def test_unknown_local_id_counts_as_skipped(actor: User) -> None:
    item = upstream_song(1)
    seed([local_song("s_1", item)])
    write_snapshot([item])

    result = run(actor, delete_local_ids=["s_missing"], merge_local_ids=["s_missing"])

    assert result.skipped == 2
    assert result.deleted == 0
    assert result.merged == 0

def test_one_record_is_only_processed_once(actor: User) -> None:
    item = upstream_song(1)
    seed([local_song("s_1", item)])
    write_snapshot([])

    result = run(actor, delete_local_ids=["s_1", "s_1"])

    assert result.skipped == 1, "重复 id 第二次会被跳过"
    assert stored("s_1") is None

def test_new_songs_are_appended_and_marked_fresh(actor: User) -> None:
    seed([])
    write_snapshot([upstream_song(7, name="新曲")])

    result = run(actor, new_upstream_ids=[7])

    assert result.added == 1
    added = songs_store.snapshot()["songs"][0]
    assert added["name"] == "新曲"
    assert added["new_at"] is not None
    assert added["upstream_raw"]["id"] == 7

def test_apply_renumbers_and_bumps_revision(actor: User) -> None:
    seed([local_song("s_1", upstream_song(1)), local_song("s_2", upstream_song(2))])
    write_snapshot([upstream_song(2)])

    run(actor, delete_local_ids=["s_1"])

    doc = songs_store.snapshot()
    assert [song["seq"] for song in doc["songs"]] == [1]
    assert doc["revision"] >= 1

def test_last_sync_records_the_four_counts(actor: User) -> None:
    seed([local_song("s_1", upstream_song(1))])
    write_snapshot([upstream_song(1), upstream_song(9, name="全新")])

    run(actor, new_upstream_ids=[9])

    last = settings_service.get().last_sync
    assert last is not None
    assert last.added == 1
    assert last.deleted == 0
    assert "新增 1 首" in last.message


def test_missing_upstream_config_rejects_apply_without_touching_songs(actor: User) -> None:
    seed([local_song("s_1", upstream_song(1))])
    settings_store.update(
        lambda doc: doc.update(
            upstream={"host": "", "uid": ""}
        )
        or doc
    )

    with pytest.raises(Invalid):
        run(actor, delete_local_ids=["s_1"])
    assert stored("s_1") is not None


@pytest.mark.asyncio
async def test_missing_upstream_config_rejects_preview_before_network(actor: User) -> None:
    settings_store.update(
        lambda doc: doc.update(upstream={"host": "", "uid": ""})
        or doc
    )

    with pytest.raises(Invalid):
        await sync.preview(actor)
