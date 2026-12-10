from __future__ import annotations

from collections.abc import Iterator

import pytest
from pydantic import ValidationError

from app.models.settings import EggPoint, EggsUpdate, SiteSettings
from app.models.user import User
from app.permissions import Action, Role, can
from app.services import settings as settings_service
from app.storage import paths
from app.storage.seeds import settings_store
from app.util import now_iso


@pytest.fixture
def actor() -> User:
    return User(
        id="u_eggtest",
        nickname="彩蛋测试",
        role=Role.SYSTEM_ADMIN,
        key="jz_eggtest",
        created_at=now_iso(),
    )

@pytest.fixture(autouse=True)
def clean() -> Iterator[None]:
    settings_store.update(lambda doc: doc.update(eggs=[]) or doc)
    yield
    for path in paths.assets_dir().glob("egg-*"):
        path.unlink(missing_ok=True)


def egg(egg_id: str = "e1", **fields) -> EggPoint:
    body = {"id": egg_id, "x": 0.25, "y": 0.6, "kind": "note", "text": "找到我了"}
    body.update(fields)
    return EggPoint.model_validate(body)

def test_only_system_admin_can_write_eggs() -> None:
    root = User(id="u_root", nickname="x", role=Role.SYSTEM_ADMIN, key="k" * 30,
                is_builtin=True, created_at=now_iso())
    admin = User(id="u_admin", nickname="y", role=Role.ADMIN, key="k" * 31,
                 is_builtin=False, created_at=now_iso())
    manager = User(id="u_mgr", nickname="z", role=Role.MANAGER, key="k" * 32,
                   is_builtin=False, created_at=now_iso())

    assert can(root, Action.EGG_WRITE)
    assert not can(admin, Action.EGG_WRITE)
    assert not can(manager, Action.EGG_WRITE)

def test_coordinates_must_stay_normalised() -> None:
    with pytest.raises(ValidationError):
        egg(x=1.5)
    with pytest.raises(ValidationError):
        egg(y=-0.01)

    assert egg(x=0, y=1).x == 0

def test_note_text_is_normalised() -> None:
    point = egg(text="  第一行  \n\n   第二行  ")

    assert point.text == "第一行\n第二行"

def test_unknown_kind_is_rejected() -> None:
    with pytest.raises(ValidationError):
        egg(kind="video")

def test_update_replaces_the_whole_list(actor: User) -> None:
    settings_service.update_eggs(actor, EggsUpdate(eggs=[egg("e1")]))

    result = settings_service.update_eggs(
        actor, EggsUpdate(eggs=[egg("e2"), egg("e3")])
    )

    assert [point.id for point in result] == ["e2", "e3"]
    assert [point.id for point in settings_service.get().eggs] == ["e2", "e3"]

def test_update_persists_to_the_store(actor: User) -> None:
    settings_service.update_eggs(actor, EggsUpdate(eggs=[egg("e9", text="存下来")]))

    stored = settings_store.snapshot()["eggs"]
    assert len(stored) == 1
    assert stored[0]["id"] == "e9"
    assert stored[0]["text"] == "存下来"

def test_empty_list_clears_everything(actor: User) -> None:
    settings_service.update_eggs(actor, EggsUpdate(eggs=[egg("e1")]))

    settings_service.update_eggs(actor, EggsUpdate(eggs=[]))

    assert settings_service.get().eggs == []

def test_too_many_eggs_are_rejected() -> None:
    with pytest.raises(ValidationError):
        EggsUpdate(eggs=[egg(f"e{i}") for i in range(41)])

def test_bilibili_fields_round_trip(actor: User) -> None:
    point = egg(
        "v1",
        kind="bilibili",
        url="https://www.bilibili.com/video/BV1xx411c7mD",
        cover="egg-abc.png",
        title="【翻唱】某首歌",
        date="2026-10-01",
        text="",
    )
    settings_service.update_eggs(actor, EggsUpdate(eggs=[point]))

    saved = settings_service.get().eggs[0]
    assert saved.kind == "bilibili"
    assert saved.url.endswith("BV1xx411c7mD")
    assert saved.cover == "egg-abc.png"
    assert saved.title == "【翻唱】某首歌"
    assert saved.date == "2026-10-01"

def test_video_metadata_round_trips(actor: User) -> None:
    point = egg(
        "v2",
        kind="bilibili",
        url="https://www.bilibili.com/video/BV1irbN6DEYs",
        cover="egg-cover.jpg",
        avatar="egg-face.jpg",
        title="【翻唱】某首歌",
        date="2026-09-07",
        duration=213,
    )
    settings_service.update_eggs(actor, EggsUpdate(eggs=[point]))

    saved = settings_service.get().eggs[0]
    assert saved.duration == 213
    assert saved.avatar == "egg-face.jpg"

def test_duration_must_stay_within_a_day() -> None:
    with pytest.raises(ValidationError):
        egg(duration=-1)
    with pytest.raises(ValidationError):
        egg(duration=86401)

    assert egg(duration=0).duration == 0

def test_avatar_is_truncated_to_the_shared_limit() -> None:
    assert len(egg(avatar="x" * 200).avatar) == 120

def test_ring_size_round_trips(actor: User) -> None:
    settings_service.update_eggs(actor, EggsUpdate(eggs=[egg("e1", size=64)]))

    assert settings_service.get().eggs[0].size == 64

def test_ring_size_defaults_and_stays_in_range() -> None:
    assert egg().size == 23

    with pytest.raises(ValidationError):
        egg(size=7)
    with pytest.raises(ValidationError):
        egg(size=161)

def test_legacy_eggs_without_video_metadata_still_load() -> None:
    raw = {"id": "e1", "x": 0.5, "y": 0.5, "kind": "bilibili", "title": "老彩蛋"}

    point = EggPoint.model_validate(raw)

    assert point.duration == 0
    assert point.avatar == ""
    assert point.size == 23

def test_legacy_settings_without_eggs_still_load() -> None:
    raw = SiteSettings(title="旧配置", updated_at=now_iso()).model_dump(mode="json")
    raw.pop("eggs")

    restored = SiteSettings.model_validate(raw)

    assert restored.eggs == [], "旧文件里没有 eggs 字段也要能读"

def test_store_image_is_content_addressed() -> None:
    first = settings_service.store_image(b"\x89PNG-first", ".png")
    second = settings_service.store_image(b"\x89PNG-second", ".png")

    assert first.startswith("egg-") and first.endswith(".png")
    assert first != second, "内容不同就是不同文件"
    assert (paths.assets_dir() / first).read_bytes() == b"\x89PNG-first"

def test_store_image_is_idempotent_for_the_same_bytes() -> None:
    first = settings_service.store_image(b"same-bytes", ".png")
    second = settings_service.store_image(b"same-bytes", ".png")

    assert first == second, "同样内容不该产生第二个文件"
    assert (paths.assets_dir() / first).read_bytes() == b"same-bytes"

def test_uploaded_image_passes_the_media_whitelist() -> None:
    filename = settings_service.store_image(b"\x89PNG-body", ".png")

    assert settings_service.is_allowed_asset(filename), "上传后要能通过 /static/ 的白名单"

def test_uploaded_but_unknown_file_is_not_served() -> None:
    assert not settings_service.is_allowed_asset("egg-does-not-exist.png")
    assert not settings_service.is_allowed_asset("../songs.json")

def test_removing_an_egg_deletes_its_images(actor: User) -> None:
    keep = settings_service.store_image(b"\x89PNG-keep", ".png")
    drop = settings_service.store_image(b"\x89PNG-drop", ".webp")
    settings_service.update_eggs(
        actor,
        EggsUpdate(eggs=[egg("e1", image=keep), egg("e2", image=drop)]),
    )

    settings_service.update_eggs(actor, EggsUpdate(eggs=[egg("e1", image=keep)]))

    directory = paths.assets_dir()
    assert (directory / keep).is_file(), "还在用的图片不能删"
    assert not (directory / drop).exists(), "没人引用的图片要删掉"

def test_removing_an_egg_deletes_its_avatar(actor: User) -> None:
    cover = settings_service.store_image(b"\x89PNG-cover", ".jpg")
    avatar = settings_service.store_image(b"\x89PNG-face", ".jpg")
    settings_service.update_eggs(
        actor,
        EggsUpdate(
            eggs=[
                egg(
                    "v1",
                    kind="bilibili",
                    url="https://www.bilibili.com/video/BV1irbN6DEYs",
                    cover=cover,
                    avatar=avatar,
                )
            ]
        ),
    )

    settings_service.update_eggs(actor, EggsUpdate(eggs=[]))

    directory = paths.assets_dir()
    assert not (directory / cover).exists()
    assert not (directory / avatar).exists(), "头像没人引用了也要删掉"

def test_shared_image_survives_while_still_referenced(actor: User) -> None:
    shared = settings_service.store_image(b"\x89PNG-shared", ".png")
    settings_service.update_eggs(
        actor,
        EggsUpdate(
            eggs=[
                egg("e1", kind="note", image=shared),
                egg("e2", kind="bilibili", cover=shared, url="https://b23.tv/x"),
            ]
        ),
    )

    settings_service.update_eggs(
        actor,
        EggsUpdate(eggs=[egg("e1", kind="note", image=shared)]),
    )

    assert (paths.assets_dir() / shared).is_file(), "另一个彩蛋还在引用，不能删"

def test_deleting_every_egg_clears_its_images(actor: User) -> None:
    name = settings_service.store_image(b"\x89PNG-last", ".jpg")
    settings_service.update_eggs(actor, EggsUpdate(eggs=[egg("e1", image=name)]))

    settings_service.update_eggs(actor, EggsUpdate(eggs=[]))

    assert not (paths.assets_dir() / name).exists()

def test_other_assets_are_never_deleted(actor: User) -> None:
    stray = paths.assets_dir() / "avatar.webp"
    stray.write_bytes(b"not-an-upload")
    try:
        settings_service.update_eggs(
            actor, EggsUpdate(eggs=[egg("e1", image="avatar.webp")])
        )

        settings_service.update_eggs(actor, EggsUpdate(eggs=[]))

        assert stray.is_file(), "只删本地上传的 egg-* 文件"
    finally:
        stray.unlink(missing_ok=True)
