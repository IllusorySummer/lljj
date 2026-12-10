from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.models.user import User, UserCreate
from app.permissions import (
    Action,
    Role,
    can,
    capabilities,
    manageable_roles,
    visible_users,
)

TS = "2026-01-01T00:00:00+00:00"


def make_user(
    user_id: str, role: Role, *, builtin: bool = False, created_by: str | None = None
) -> User:
    return User(
        id=user_id,
        nickname="若是夏风" if builtin else f"用户{user_id}",
        role=role,
        key=f"jz_{user_id}_key_value_padding_to_be_long_enough",
        is_builtin=builtin,
        created_at=TS,
        created_by=created_by,
    )

@pytest.fixture
def root() -> User:
    return make_user("u_root", Role.SYSTEM_ADMIN, builtin=True)

@pytest.fixture
def admin() -> User:
    return make_user("u_admin", Role.ADMIN)

@pytest.fixture
def manager() -> User:
    return make_user("u_manager", Role.MANAGER)

@pytest.mark.parametrize("fixture", ["root", "admin", "manager"])
@pytest.mark.parametrize(
    "action", [Action.SONG_READ, Action.SONG_WRITE, Action.SYNC_RUN, Action.SETTINGS_READ]
)
def test_everyone_manages_songs(request, fixture, action) -> None:
    assert can(request.getfixturevalue(fixture), action)

def test_settings_write_is_system_admin_only(root: User) -> None:
    assert can(root, Action.SETTINGS_WRITE)

@pytest.mark.parametrize("fixture", ["admin", "manager"])
def test_settings_write_denied_below_root(request, fixture) -> None:
    assert not can(request.getfixturevalue(fixture), Action.SETTINGS_WRITE)

@pytest.mark.parametrize("fixture", ["root", "admin"])
def test_profile_write_allows_admin_and_above(request, fixture) -> None:
    assert can(request.getfixturevalue(fixture), Action.PROFILE_WRITE)

def test_profile_write_denied_for_manager(manager: User) -> None:
    assert not can(manager, Action.PROFILE_WRITE)

@pytest.mark.parametrize("fixture", ["root", "admin", "manager"])
def test_calendar_operations_are_available_to_everyone(request, fixture) -> None:
    assert can(request.getfixturevalue(fixture), Action.CALENDAR_WRITE)

@pytest.mark.parametrize("fixture", ["root", "admin"])
def test_intro_write_allows_admin_and_above(request, fixture) -> None:
    assert can(request.getfixturevalue(fixture), Action.INTRO_WRITE)

def test_intro_write_denied_for_manager(manager: User) -> None:
    assert not can(manager, Action.INTRO_WRITE)

def test_manager_still_reads_settings_but_not_intro(manager: User) -> None:
    assert can(manager, Action.SETTINGS_READ)
    assert not can(manager, Action.INTRO_WRITE)
    assert "intro:write" not in capabilities(manager)["permissions"]

def test_root_manages_admin_and_manager(root: User) -> None:
    assert can(root, Action.USER_CREATE, Role.ADMIN)
    assert can(root, Action.USER_CREATE, Role.MANAGER)
    assert manageable_roles(root) == {Role.ADMIN, Role.MANAGER}

def test_admin_manages_manager_only(admin: User) -> None:
    assert can(admin, Action.USER_CREATE, Role.MANAGER)
    assert not can(admin, Action.USER_CREATE, Role.ADMIN)
    assert manageable_roles(admin) == {Role.MANAGER}

def test_manager_manages_nobody(manager: User) -> None:
    assert not can(manager, Action.USER_CREATE, Role.MANAGER)
    assert not can(manager, Action.USER_CREATE, Role.ADMIN)
    assert manageable_roles(manager) == frozenset()

def test_admin_cannot_manage_system_admin(admin: User, root: User) -> None:
    assert not can(admin, Action.USER_DELETE, root)
    assert not can(admin, Action.USER_KEY_VIEW, root)
    assert not can(admin, Action.USER_KEY_ROTATE, root)

def test_manager_cannot_touch_any_user(manager: User, admin: User) -> None:
    for action in (
        Action.USER_DELETE,
        Action.USER_KEY_VIEW,
        Action.USER_KEY_ROTATE,
        Action.USER_TOGGLE_ACTIVE,
    ):
        assert not can(manager, action, admin)

def test_target_scoped_actions_need_a_target(manager: User) -> None:
    assert not can(make_user("u_x", Role.SYSTEM_ADMIN, builtin=True), Action.USER_DELETE)

def test_nobody_can_delete_self(admin: User, manager: User) -> None:
    assert not can(admin, Action.USER_DELETE, admin)
    assert not can(manager, Action.USER_DELETE, manager)

def test_builtin_can_rename_self(root: User) -> None:
    assert can(root, Action.SELF_RENAME)

@pytest.mark.parametrize("fixture", ["admin", "manager"])
def test_others_can_rename_self(request, fixture) -> None:
    assert can(request.getfixturevalue(fixture), Action.SELF_RENAME)

@pytest.mark.parametrize("role", ["system_admin", "SYSTEM_ADMIN", "", "root"])
def test_creating_system_admin_is_unrepresentable(role: str) -> None:
    with pytest.raises(ValidationError):
        UserCreate(nickname="冒牌", role=role)

@pytest.mark.parametrize("role", ["admin", "manager"])
def test_creatable_roles_pass(role: str) -> None:
    assert UserCreate(nickname="小助手", role=role).role == role

def test_capabilities_for_builtin(root: User) -> None:
    caps = capabilities(root)
    assert caps["role_label"] == "System Admin"
    assert caps["is_builtin"] is True
    assert caps["can_rename_self"] is True
    assert set(caps["manageable_roles"]) == {"admin", "manager"}
    assert "settings:write" in caps["permissions"]
    assert "song:write" in caps["permissions"]

def test_capabilities_for_manager_hide_settings(manager: User) -> None:
    caps = capabilities(manager)
    assert caps["manageable_roles"] == []
    assert "settings:write" not in caps["permissions"]
    assert "song:write" in caps["permissions"]
    assert caps["can_rename_self"] is True

def _roster() -> list[User]:
    return [
        make_user("u_root", Role.SYSTEM_ADMIN, builtin=True),
        make_user("u_admin_a", Role.ADMIN, created_by="u_root"),
        make_user("u_admin_b", Role.ADMIN, created_by="u_root"),
        make_user("u_mgr_a", Role.MANAGER, created_by="u_admin_a"),
        make_user("u_mgr_b", Role.MANAGER, created_by="u_admin_b"),
    ]

def _ids(actor: User) -> set[str]:
    return {u.id for u in visible_users(actor, _roster())}

def test_root_sees_everyone() -> None:
    assert _ids(make_user("u_root", Role.SYSTEM_ADMIN, builtin=True)) == {
        "u_root",
        "u_admin_a",
        "u_admin_b",
        "u_mgr_a",
        "u_mgr_b",
    }

def test_admin_sees_everyone() -> None:
    assert _ids(make_user("u_admin_a", Role.ADMIN)) == {
        "u_root",
        "u_admin_a",
        "u_admin_b",
        "u_mgr_a",
        "u_mgr_b",
    }

def test_manager_sees_root_its_creator_and_itself_only() -> None:
    assert _ids(make_user("u_mgr_a", Role.MANAGER, created_by="u_admin_a")) == {
        "u_root",
        "u_admin_a",
        "u_mgr_a",
    }

def test_manager_without_creator_sees_root_and_itself_only() -> None:
    orphan = make_user("u_mgr_x", Role.MANAGER)
    roster = [
        make_user("u_root", Role.SYSTEM_ADMIN, builtin=True),
        make_user("u_admin_a", Role.ADMIN),
        orphan,
    ]
    assert {u.id for u in visible_users(orphan, roster)} == {"u_root", "u_mgr_x"}

def test_users_can_view_and_rotate_their_own_key() -> None:
    root = make_user("u_root", Role.SYSTEM_ADMIN, builtin=True)
    admin = make_user("u_admin", Role.ADMIN)
    manager = make_user("u_mgr", Role.MANAGER)
    for actor in (root, admin, manager):
        assert can(actor, Action.USER_KEY_VIEW, actor)
        assert can(actor, Action.USER_KEY_ROTATE, actor)

@pytest.mark.parametrize("fixture", ["root", "admin", "manager"])
def test_nobody_can_disable_or_delete_self(request, fixture) -> None:
    actor = request.getfixturevalue(fixture)
    assert not can(actor, Action.USER_DELETE, actor)
    assert not can(actor, Action.USER_TOGGLE_ACTIVE, actor)


def _admin_routes_without_auth() -> list[str]:
    from app.routers.admin import settings as settings_router
    from app.routers.admin import songs, sync, users

    open_routes: list[str] = []
    for module in (songs, users, sync, settings_router):
        for route in module.router.routes:
            if not route.dependant.dependencies:
                open_routes.append(f"{sorted(route.methods)} {route.path}")
    return open_routes


def test_every_admin_route_requires_authentication() -> None:
    assert _admin_routes_without_auth() == []
