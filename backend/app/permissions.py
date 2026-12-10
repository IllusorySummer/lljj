from __future__ import annotations

from enum import StrEnum
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.models.user import User

class Role(StrEnum):
    SYSTEM_ADMIN = "system_admin"
    ADMIN = "admin"
    MANAGER = "manager"

ROLE_LABELS: dict[Role, str] = {
    Role.SYSTEM_ADMIN: "System Admin",
    Role.ADMIN: "Admin",
    Role.MANAGER: "Manager",
}


class Action(StrEnum):
    SONG_READ = "song:read"
    SONG_WRITE = "song:write"
    SYNC_RUN = "sync:run"
    SETTINGS_READ = "settings:read"
    SETTINGS_WRITE = "settings:write"
    PROFILE_WRITE = "profile:write"
    ANALYTICS_READ = "analytics:read"
    EGG_WRITE = "egg:write"
    INTRO_WRITE = "intro:write"
    CALENDAR_WRITE = "calendar:write"
    CALENDAR_SYNC_CONFIG = "calendar:sync:config"
    USER_CREATE = "user:create"
    USER_DELETE = "user:delete"
    USER_KEY_VIEW = "user:key:view"
    USER_KEY_ROTATE = "user:key:rotate"
    USER_TOGGLE_ACTIVE = "user:toggle-active"
    SELF_RENAME = "self:rename"

_MANAGED_ROLES: dict[Role, frozenset[Role]] = {
    Role.SYSTEM_ADMIN: frozenset({Role.ADMIN, Role.MANAGER}),
    Role.ADMIN: frozenset({Role.MANAGER}),
    Role.MANAGER: frozenset(),
}

_EVERYONE: frozenset[Action] = frozenset(
    {
        Action.SONG_READ,
        Action.SONG_WRITE,
        Action.SYNC_RUN,
        Action.SETTINGS_READ,
        Action.CALENDAR_WRITE,
    }
)

_SYSTEM_ADMIN_ONLY: frozenset[Action] = frozenset(
    {Action.SETTINGS_WRITE, Action.ANALYTICS_READ, Action.EGG_WRITE, Action.CALENDAR_SYNC_CONFIG}
)

_ADMIN_PLUS: frozenset[Action] = frozenset({Action.INTRO_WRITE, Action.PROFILE_WRITE})

_TARGET_SCOPED: frozenset[Action] = frozenset(
    {
        Action.USER_CREATE,
        Action.USER_DELETE,
        Action.USER_KEY_VIEW,
        Action.USER_KEY_ROTATE,
        Action.USER_TOGGLE_ACTIVE,
    }
)

_SELF_ALLOWED: frozenset[Action] = frozenset(
    {Action.USER_KEY_VIEW, Action.USER_KEY_ROTATE}
)


def manageable_roles(actor: User) -> frozenset[Role]:
    return _MANAGED_ROLES[Role(actor.role)]

def visible_users(actor: User, everyone: list[User]) -> list[User]:
    if Role(actor.role) is not Role.MANAGER:
        return list(everyone)

    return [
        user
        for user in everyone
        if Role(user.role) is Role.SYSTEM_ADMIN
        or user.id == actor.id
        or (Role(user.role) is Role.ADMIN and user.id == actor.created_by)
    ]

def can(actor: User, action: Action, target: User | Role | None = None) -> bool:
    role = Role(actor.role)

    if action in _EVERYONE:
        return True

    if action in _SYSTEM_ADMIN_ONLY:
        return role is Role.SYSTEM_ADMIN

    if action in _ADMIN_PLUS:
        return role is not Role.MANAGER

    if action is Action.SELF_RENAME:
        return True

    if action in _TARGET_SCOPED:
        if target is None:
            return False
        if isinstance(target, Role):
            return target in _MANAGED_ROLES[role]
        if target.id == actor.id:
            return action in _SELF_ALLOWED
        return Role(target.role) in _MANAGED_ROLES[role]

    return False

def capabilities(actor: User) -> dict[str, object]:
    unconditional = sorted(
        a.value for a in Action if a not in _TARGET_SCOPED and can(actor, a)
    )
    return {
        "role": actor.role,
        "role_label": ROLE_LABELS[Role(actor.role)],
        "is_builtin": actor.is_builtin,
        "permissions": unconditional,
        "manageable_roles": sorted(r.value for r in manageable_roles(actor)),
        "can_rename_self": can(actor, Action.SELF_RENAME),
    }
