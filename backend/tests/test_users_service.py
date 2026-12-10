from __future__ import annotations

from collections.abc import Iterator

import pytest

from app.errors import Forbidden, NotFound
from app.models.user import User
from app.permissions import Role
from app.services import users
from app.storage.seeds import users_store, validate_users
from app.util import now_iso

TS = "2026-01-01T00:00:00+00:00"


def make_user(user_id: str, role: Role, *, builtin: bool = False) -> dict:
    return {
        "id": user_id,
        "nickname": users.BUILTIN_NICKNAME if builtin else f"用户{user_id}",
        "role": role.value,
        "key": f"jz_{user_id}_padding_padding_padding",
        "is_builtin": builtin,
        "active": True,
        "note": "",
        "created_at": TS,
        "created_by": None,
    }

def seed(records: list[dict]) -> None:
    users_store.update(lambda doc: doc.update(users=records) or doc)

def actor(user_id: str, role: Role, *, builtin: bool = False) -> User:
    return User.model_validate(make_user(user_id, role, builtin=builtin))

def root() -> User:
    return actor("u_root", Role.SYSTEM_ADMIN, builtin=True)

def with_root_and_admin() -> None:
    seed(
        [
            make_user("u_root", Role.SYSTEM_ADMIN, builtin=True),
            make_user("u_admin", Role.ADMIN),
        ]
    )

@pytest.fixture(autouse=True)
def roster() -> Iterator[None]:
    seed([make_user("u_root", Role.SYSTEM_ADMIN, builtin=True)])
    yield

def test_create_user_refuses_to_mint_a_system_admin() -> None:
    with pytest.raises(Forbidden):
        users.create_user(root(), nickname="冒牌", role="system_admin")

    assert not [u for u in users.list_users() if u.nickname == "冒牌"]

def test_create_user_refuses_an_unknown_role() -> None:
    with pytest.raises(Forbidden):
        users.create_user(root(), nickname="野角色", role="owner")

def test_created_user_gets_a_key_and_is_not_builtin() -> None:
    created = users.create_user(root(), nickname="小助手", role="manager")

    assert created.key.startswith("jz_")
    assert created.is_builtin is False
    assert created.created_by == "u_root"
    assert users.find_by_key(created.key) is not None

def test_delete_refuses_the_builtin() -> None:
    with_root_and_admin()

    with pytest.raises(Forbidden):
        users.delete_user(root(), "u_root")

    assert users.find_by_id("u_root") is not None, "内置账号必须还在，否则系统会永久锁死"

def test_delete_refuses_an_admin_deleting_the_builtin() -> None:
    with_root_and_admin()

    with pytest.raises(Forbidden):
        users.delete_user(actor("u_admin", Role.ADMIN), "u_root")

    assert users.find_by_id("u_root") is not None

def test_delete_refuses_deleting_yourself() -> None:
    with_root_and_admin()

    with pytest.raises(Forbidden):
        users.delete_user(actor("u_admin", Role.ADMIN), "u_admin")

    assert users.find_by_id("u_admin") is not None

def test_delete_removes_a_normal_account() -> None:
    with_root_and_admin()

    users.delete_user(root(), "u_admin")

    assert users.find_by_id("u_admin") is None
    assert users.find_by_id("u_root") is not None

def test_delete_reports_a_missing_account() -> None:
    with pytest.raises(NotFound):
        users.delete_user(root(), "u_nobody")

def test_builtin_can_rename_own_nickname() -> None:
    updated = users.update_user(root(), "u_root", nickname="主账号新名称")

    assert updated.nickname == "主账号新名称"
    users.bootstrap_builtin()
    assert users.find_by_id("u_root").nickname == "主账号新名称"

def test_builtin_cannot_be_deactivated() -> None:
    with pytest.raises(Forbidden):
        users.update_user(root(), "u_root", active=False)

    assert users.find_by_id("u_root").active is True

def test_builtin_note_and_other_fields_still_work() -> None:
    users.update_user(root(), "u_root", note="主账号")

    assert users.find_by_id("u_root").note == "主账号"

def test_others_can_be_renamed_and_deactivated() -> None:
    with_root_and_admin()

    users.update_user(root(), "u_admin", nickname="改过的名字", active=False)

    updated = users.find_by_id("u_admin")
    assert updated.nickname == "改过的名字"
    assert updated.active is False

def test_rotate_key_invalidates_the_old_one() -> None:
    with_root_and_admin()
    before = users.find_by_id("u_admin").key

    rotated = users.rotate_key(root(), "u_admin")

    assert rotated.key != before
    assert users.find_by_key(before) is None, "旧密钥必须立刻失效"
    assert users.find_by_key(rotated.key) is not None

def test_bootstrap_leaves_a_healthy_account_alone() -> None:
    first, created_initial = users.bootstrap_builtin()
    assert created_initial is False

    second, created_again = users.bootstrap_builtin()

    assert created_again is False
    assert second.id == first.id
    assert second.key == first.key, "重启不该换密钥"
    assert len(users.list_users()) == 1

def test_bootstrap_preserves_a_custom_builtin_nickname() -> None:
    with_root_and_admin()
    records = users_store.snapshot()["users"]
    records[0]["nickname"] = "被手改过的名字"
    seed(records)

    repaired, created = users.bootstrap_builtin()

    assert created is False, "账号还在，只是被改坏了"
    assert repaired.nickname == "被手改过的名字"
    assert repaired.is_builtin is True

def test_bootstrap_reactivates_a_deactivated_builtin() -> None:
    with_root_and_admin()
    records = users_store.snapshot()["users"]
    records[0]["active"] = False
    seed(records)

    repaired, _ = users.bootstrap_builtin()

    assert repaired.active is True, "内置账号不能被停用，启动时要修回来"
    assert users.find_by_id("u_root").active is True

def test_bootstrap_keeps_the_builtin_key_when_repairing() -> None:
    with_root_and_admin()
    before = users.find_by_id("u_root").key
    records = users_store.snapshot()["users"]
    records[0]["nickname"] = "坏名字"
    seed(records)

    repaired, _ = users.bootstrap_builtin()

    assert repaired.key == before, "修复不该顺手换掉密钥"

def test_store_validator_rejects_a_second_builtin() -> None:
    with pytest.raises(ValueError):
        validate_users(
            {
                "users": [
                    make_user("u_a", Role.SYSTEM_ADMIN, builtin=True),
                    make_user("u_b", Role.SYSTEM_ADMIN, builtin=True),
                ]
            }
        )

def test_store_validator_rejects_a_builtin_that_is_not_system_admin() -> None:
    with pytest.raises(ValueError):
        validate_users({"users": [make_user("u_a", Role.ADMIN, builtin=True)]})

def test_store_validator_rejects_duplicate_keys() -> None:
    first = make_user("u_a", Role.SYSTEM_ADMIN, builtin=True)
    second = make_user("u_b", Role.ADMIN)
    second["key"] = first["key"]

    with pytest.raises(ValueError):
        validate_users({"users": [first, second]})
