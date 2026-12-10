from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.models.song import Song
from app.upstream import diff
from app.upstream.schema import UpstreamSong

FIXTURE = Path(__file__).parent / "fixtures" / "upstream_690.json"
TS = "2026-01-01T00:00:00+00:00"


@pytest.fixture(scope="module")
def upstream() -> list[UpstreamSong]:
    body = json.loads(FIXTURE.read_text(encoding="utf-8"))
    return [UpstreamSong.model_validate(s) for s in body["data"]["songs"]]

def make_local(
    item: UpstreamSong, index: int, *, baseline: dict | None = None, **overrides
) -> Song:
    fields = {
        "id": f"s_{index:012x}",
        "seq": index + 1,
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
        "upstream_raw": item.model_dump(),
        "rev": 1,
        "created_at": TS,
        "updated_at": TS,
    }
    fields.update(overrides)

    if fields.get("upstream_raw") is not None and baseline is not None:
        merged = dict(fields["upstream_raw"])
        merged.update(baseline)
        fields["upstream_raw"] = merged

    return Song(**fields)

def test_fixture_is_the_real_snapshot(upstream: list[UpstreamSong]) -> None:
    assert len(upstream) == 690
    assert len({s.id for s in upstream}) == 690

def test_empty_local_means_everything_is_new(upstream: list[UpstreamSong]) -> None:
    result, matched = diff.compute(upstream, [])
    assert len(result.new) == 690
    assert matched == 0
    assert result.link_heal == []
    assert result.removed == []

def test_fully_synced_local_produces_no_changes(upstream: list[UpstreamSong]) -> None:
    local = [make_local(u, i) for i, u in enumerate(upstream)]
    result, matched = diff.compute(upstream, local)

    assert matched == 690
    assert result.new == []
    assert result.link_heal == []
    assert result.removed == []
    assert result.mergeable == [], "刚同步完不该有任何漂移"
    assert result.conflict == []

def test_deleted_locally_reappears_as_new(upstream: list[UpstreamSong]) -> None:
    local = [make_local(u, i) for i, u in enumerate(upstream)]
    victims = [local[5], local[100], local[689]]
    victim_uids = {s.upstream_id for s in victims}
    remaining = [s for s in local if s.upstream_id not in victim_uids]

    result, _ = diff.compute(upstream, remaining)

    assert {u.id for u in result.new} == victim_uids
    assert len(result.new) == 3
    assert result.link_heal == []
    assert result.removed == []

def test_upstream_reimport_is_healed_not_duplicated(
    upstream: list[UpstreamSong],
) -> None:
    local = [make_local(u, i) for i, u in enumerate(upstream)]

    reimported = [u.model_copy(update={"id": u.id + 1_000_000}) for u in upstream]

    result, matched = diff.compute(reimported, local)

    assert matched == 0, "id 全变了，阶段 A 一首都不该匹配上"
    assert len(result.link_heal) == 690, "全部应该靠名字兜底认出来"
    assert result.new == [], "绝不能出现 690 首「新歌」"
    assert result.removed == [], "全部都被 link_heal 认领了，不算删除"

    for heal in result.link_heal:
        assert heal.upstream.id == heal.local.upstream_id + 1_000_000

def test_ambiguous_name_is_not_guessed(upstream: list[UpstreamSong]) -> None:
    item = upstream[0]
    dup_a = make_local(item, 1, id="s_dup_a", upstream_id=None, upstream_raw=None)
    dup_b = make_local(item, 2, id="s_dup_b", upstream_id=None, upstream_raw=None)

    fresh = item.model_copy(update={"id": 999_999})
    result, _ = diff.compute([fresh], [dup_a, dup_b])

    assert result.link_heal == [], "两个候选，不该自动关联"
    assert [u.id for u in result.new] == [999_999]

def test_unique_name_match_links_manual_song(upstream: list[UpstreamSong]) -> None:
    item = upstream[0]
    manual = make_local(item, 1, id="s_manual", upstream_id=None, upstream_raw=None)

    result, _ = diff.compute([item], [manual])

    assert len(result.link_heal) == 1
    assert result.link_heal[0].local.id == "s_manual"
    assert result.link_heal[0].local.upstream_id is None
    assert result.new == []

def test_removed_upstream_is_reported_but_local_kept(
    upstream: list[UpstreamSong],
) -> None:
    local = [make_local(u, i) for i, u in enumerate(upstream)]
    gone = local[7]
    upstream_without = [u for u in upstream if u.id != gone.upstream_id]

    result, _ = diff.compute(upstream_without, local)

    assert [s.id for s in result.removed] == [gone.id]
    assert result.new == []

def test_manual_songs_are_not_reported_as_removed(
    upstream: list[UpstreamSong],
) -> None:
    manual = Song(
        id="s_manual_only",
        seq=1,
        name="管理员自己加的歌",
        singer="某人",
        origin="manual",
        upstream_id=None,
        upstream_raw=None,
        created_at=TS,
        updated_at=TS,
    )
    result, _ = diff.compute([], [manual])

    assert result.removed == []

def test_upstream_only_change_is_mergeable(
    upstream: list[UpstreamSong],
) -> None:
    local = [make_local(u, i) for i, u in enumerate(upstream)]
    changed = upstream[2].model_copy(update={"style": "摇滚", "pay": 100.0})
    patched = [changed if u.id == changed.id else u for u in upstream]

    result, matched = diff.compute(patched, local)

    assert matched == 690
    assert len(result.mergeable) == 1
    assert result.conflict == []
    assert result.mergeable[0].local.id == local[2].id
    assert {item.field for item in result.mergeable[0].fields} == {"style", "pay"}
    assert result.new == [], "漂移绝不产生「新歌」"

def local_with(
    upstream: list[UpstreamSong], index: int, *, baseline: dict | None = None, **edits
) -> list[Song]:
    local = [make_local(item, i) for i, item in enumerate(upstream)]
    local[index] = make_local(upstream[index], index, baseline=baseline, **edits)
    return local

def upstream_with(upstream: list[UpstreamSong], index: int, **edits) -> list[UpstreamSong]:
    return [
        item.model_copy(update=edits) if i == index else item
        for i, item in enumerate(upstream)
    ]

def test_both_sides_editing_the_same_field_is_a_conflict(
    upstream: list[UpstreamSong],
) -> None:
    local = local_with(upstream, 2, baseline={"style": "流行"}, style="民谣")
    patched = upstream_with(upstream, 2, style="摇滚")

    result, _ = diff.compute(patched, local)

    assert len(result.conflict) == 1
    assert result.mergeable == []
    diffed = result.conflict[0].fields
    assert [item.field for item in diffed] == ["style"]
    assert diffed[0].baseline == "流行"
    assert diffed[0].local == "民谣"
    assert diffed[0].upstream == "摇滚"
    assert diffed[0].local_changed and diffed[0].upstream_changed

def test_editing_different_fields_is_not_a_conflict(
    upstream: list[UpstreamSong],
) -> None:
    local = local_with(upstream, 2, baseline={"remark": None}, remark="本地备注")
    patched = upstream_with(upstream, 2, style="摇滚")

    result, _ = diff.compute(patched, local)

    assert result.conflict == []
    assert len(result.mergeable) == 1
    assert {item.field for item in result.mergeable[0].fields} == {"style"}

def test_local_only_edit_produces_no_sync_item(
    upstream: list[UpstreamSong],
) -> None:
    local = local_with(upstream, 2, baseline={"remark": None}, remark="本地备注")

    result, _ = diff.compute(upstream, local)

    assert result.mergeable == [], "只有本地改过，上游没动，没有可同步的东西"
    assert result.conflict == []
    assert result.new == []

def test_same_value_reached_on_both_sides_is_not_a_conflict(
    upstream: list[UpstreamSong],
) -> None:
    local = local_with(upstream, 2, baseline={"style": "流行"}, style="摇滚")
    patched = upstream_with(upstream, 2, style="摇滚")

    result, _ = diff.compute(patched, local)

    assert result.conflict == [], "两边改成了同一个值，不算冲突"
    assert result.mergeable == [], "也没有需要同步的东西"

def test_upstream_change_from_missing_to_set_is_mergeable(
    upstream: list[UpstreamSong],
) -> None:
    local = local_with(upstream, 2, pay=None)
    patched = upstream_with(upstream, 2, pay=30.0)

    result, _ = diff.compute(patched, local)

    assert result.conflict == []
    assert len(result.mergeable) == 1
    assert {item.field for item in result.mergeable[0].fields} == {"pay"}
    assert result.mergeable[0].fields[0].upstream == 30.0

def test_whitespace_only_difference_is_not_a_change(
    upstream: list[UpstreamSong],
) -> None:
    local = local_with(upstream, 2, baseline={"remark": "旧备注"}, remark="  旧备注  ")
    patched = upstream_with(upstream, 2, remark="旧备注")

    result, _ = diff.compute(patched, local)

    assert result.mergeable == [], "比较前会压掉空白，只有空格差别不算改动"
    assert result.conflict == []

def test_missing_baseline_is_treated_as_a_conflict(
    upstream: list[UpstreamSong],
) -> None:
    item = upstream[0].model_copy(update={"style": "摇滚"})
    linked = make_local(upstream[0], 1, id="s_linked", upstream_raw=None)

    result, _ = diff.compute([item], [linked])

    assert result.mergeable == [], "没有基点就无法证明本地没改过，不能自动合并"
    assert len(result.conflict) == 1
    assert result.conflict[0].local.id == "s_linked"
    assert [f.field for f in result.conflict[0].fields] == ["style"]

def test_missing_baseline_with_identical_values_is_not_listed(
    upstream: list[UpstreamSong],
) -> None:
    linked = make_local(upstream[0], 1, id="s_linked", upstream_raw=None)

    result, _ = diff.compute([upstream[0]], [linked])

    assert result.conflict == [], "两边一模一样就没有需要人处理的东西"
    assert result.mergeable == []

def test_duplicate_within_batch_is_flagged(upstream: list[UpstreamSong]) -> None:
    item = upstream[0]
    twin = item.model_copy(update={"id": 888_888})

    result, _ = diff.compute([item, twin], [])

    assert len(result.new) == 2
    assert result.duplicate_ids == {item.id, 888_888}

def test_width_case_and_padding_differences_still_match(
    upstream: list[UpstreamSong],
) -> None:
    item = UpstreamSong(id=1, name="カタオモイ(单相思)", singer="Aimer")
    weird = UpstreamSong(id=2, name="  カタオモイ（单相思） ", singer="aimer")

    result, _ = diff.compute([weird], [make_local(item, 1)])

    assert len(result.link_heal) == 1, "归一化后应该认出来是同一首"

def test_matched_count_is_reported(upstream: list[UpstreamSong]) -> None:
    local = [make_local(u, i) for i, u in enumerate(upstream[:100])]
    _, matched = diff.compute(upstream, local)
    assert matched == 100
