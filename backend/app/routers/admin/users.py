from __future__ import annotations

from fastapi import APIRouter

from app.deps import CurrentUser, require_can
from app.models.user import (
    NicknameUpdate,
    UserActiveUpdate,
    UserCreate,
    UserNoteUpdate,
    UserPublic,
    UserWithKey,
)
from app.permissions import Action, Role, manageable_roles, visible_users
from app.services import audit, users

router = APIRouter(prefix="/api/admin/users", tags=["admin:users"])


@router.get("")
def list_users(actor: CurrentUser) -> dict:
    allowed = manageable_roles(actor)
    visible = [UserPublic.of(u) for u in visible_users(actor, users.list_users())]
    return {
        "users": visible,
        "manageable_roles": sorted(r.value for r in allowed),
    }

@router.post("", response_model=UserWithKey, status_code=201)
def create_user(payload: UserCreate, actor: CurrentUser) -> UserWithKey:
    require_can(Action.USER_CREATE, actor, Role(payload.role))
    created = users.create_user(
        actor, nickname=payload.nickname, role=payload.role, note=payload.note
    )
    return UserWithKey(**created.model_dump())

@router.get("/{user_id}/key", response_model=UserWithKey)
def reveal_key(user_id: str, actor: CurrentUser) -> UserWithKey:
    target = users.find_by_id(user_id)
    if target is None:
        from app.errors import NotFound

        raise NotFound("账号不存在")
    require_can(Action.USER_KEY_VIEW, actor, target)

    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="user.key.view",
        target=user_id,
        detail={"nickname": target.nickname, "role": target.role},
    )
    return UserWithKey(**target.model_dump())

@router.post("/{user_id}/rotate-key", response_model=UserWithKey)
def rotate_key(user_id: str, actor: CurrentUser) -> UserWithKey:
    target = users.find_by_id(user_id)
    if target is None:
        from app.errors import NotFound

        raise NotFound("账号不存在")
    require_can(Action.USER_KEY_ROTATE, actor, target)
    return UserWithKey(**users.rotate_key(actor, user_id).model_dump())

@router.patch("/{user_id}/nickname", response_model=UserPublic)
def rename(user_id: str, payload: NicknameUpdate, actor: CurrentUser) -> UserPublic:
    target = users.find_by_id(user_id)
    if target is None:
        from app.errors import NotFound

        raise NotFound("账号不存在")

    if target.id == actor.id:
        require_can(Action.SELF_RENAME, actor)
    else:
        require_can(Action.USER_KEY_VIEW, actor, target)

    return UserPublic.of(users.update_user(actor, user_id, nickname=payload.nickname))

@router.patch("/{user_id}/active", response_model=UserPublic)
def set_active(
    user_id: str, payload: UserActiveUpdate, actor: CurrentUser
) -> UserPublic:
    target = users.find_by_id(user_id)
    if target is None:
        from app.errors import NotFound

        raise NotFound("账号不存在")
    require_can(Action.USER_TOGGLE_ACTIVE, actor, target)
    return UserPublic.of(users.update_user(actor, user_id, active=payload.active))

@router.patch("/{user_id}/note", response_model=UserPublic)
def set_note(user_id: str, payload: UserNoteUpdate, actor: CurrentUser) -> UserPublic:
    target = users.find_by_id(user_id)
    if target is None:
        from app.errors import NotFound

        raise NotFound("账号不存在")
    require_can(Action.USER_KEY_VIEW, actor, target)
    return UserPublic.of(users.update_user(actor, user_id, note=payload.note))

@router.delete("/{user_id}")
def delete_user(user_id: str, actor: CurrentUser) -> dict:
    target = users.find_by_id(user_id)
    if target is None:
        from app.errors import NotFound

        raise NotFound("账号不存在")
    require_can(Action.USER_DELETE, actor, target)
    users.delete_user(actor, user_id)
    return {"ok": True}
