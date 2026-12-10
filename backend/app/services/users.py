from __future__ import annotations

import logging

from app.errors import Forbidden, NotFound
from app.models.user import User
from app.permissions import Role
from app.security import generate_key, generate_user_id, keys_equal
from app.services import audit
from app.storage.seeds import users_store
from app.util import now_iso

logger = logging.getLogger(__name__)

BUILTIN_NICKNAME = "若是夏风"


def list_users() -> list[User]:
    return [User.model_validate(u) for u in users_store.snapshot()["users"]]

def find_by_id(user_id: str) -> User | None:
    for raw in users_store.snapshot()["users"]:
        if raw.get("id") == user_id:
            return User.model_validate(raw)
    return None

def find_by_key(key: str) -> User | None:
    for raw in users_store.snapshot()["users"]:
        stored = raw.get("key") or ""
        if stored and keys_equal(stored, key):
            return User.model_validate(raw)
    return None

def find_builtin() -> User | None:
    for raw in users_store.snapshot()["users"]:
        if raw.get("is_builtin"):
            return User.model_validate(raw)
    return None

def count() -> int:
    return len(users_store.snapshot()["users"])

def create_user(actor: User, *, nickname: str, role: str, note: str = "") -> User:
    if role not in ("admin", "manager"):
        raise Forbidden("只能创建 admin 或 manager")

    user = User(
        id=generate_user_id(),
        nickname=nickname,
        role=Role(role),
        key=generate_key(),
        is_builtin=False,
        active=True,
        note=note,
        created_at=now_iso(),
        created_by=actor.id,
    )

    def mutate(doc: dict) -> None:
        doc["users"].append(user.model_dump(mode="json"))
        doc["revision"] = doc.get("revision", 0) + 1

    users_store.update(mutate)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="user.create",
        target=user.id,
        detail={"nickname": nickname, "role": role},
    )
    return user

def delete_user(actor: User, user_id: str) -> None:
    def mutate(doc: dict) -> None:
        target = _find_doc(doc, user_id)
        if target is None:
            raise NotFound("账号不存在")
        if target.get("is_builtin"):
            raise Forbidden("内置系统管理员不可删除")
        if target.get("id") == actor.id:
            raise Forbidden("不能删除自己")
        doc["users"] = [u for u in doc["users"] if u.get("id") != user_id]
        doc["revision"] = doc.get("revision", 0) + 1

    users_store.update(mutate)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="user.delete",
        target=user_id,
    )

def update_user(
    actor: User,
    user_id: str,
    *,
    nickname: str | None = None,
    active: bool | None = None,
    note: str | None = None,
) -> User:
    holder: dict = {}

    def mutate(doc: dict) -> None:
        target = _find_doc(doc, user_id)
        if target is None:
            raise NotFound("账号不存在")

        if nickname is not None and nickname != target["nickname"]:
            if target.get("is_builtin") and target.get("id") != actor.id:
                raise Forbidden("内置系统管理员只能自行修改昵称")
            target["nickname"] = nickname

        if active is not None:
            if target.get("is_builtin") and not active:
                raise Forbidden("内置系统管理员不可停用")
            target["active"] = active

        if note is not None:
            target["note"] = note

        doc["revision"] = doc.get("revision", 0) + 1
        holder.update(target)

    users_store.update(mutate)
    return User.model_validate(holder)

def rotate_key(actor: User, user_id: str) -> User:
    holder: dict = {}

    def mutate(doc: dict) -> None:
        target = _find_doc(doc, user_id)
        if target is None:
            raise NotFound("账号不存在")
        target["key"] = generate_key()
        doc["revision"] = doc.get("revision", 0) + 1
        holder.update(target)

    users_store.update(mutate)

    from app.services import sessions

    killed = sessions.revoke_for_user(user_id)
    audit.record(
        actor_id=actor.id,
        actor_nickname=actor.nickname,
        action="user.rotate_key",
        target=user_id,
        detail={"revoked_sessions": killed},
    )
    return User.model_validate(holder)

def bootstrap_builtin() -> tuple[User, bool]:
    doc = users_store.snapshot()
    existing = [u for u in doc["users"] if u.get("is_builtin")]

    if existing and not _needs_repair(doc):
        return User.model_validate(existing[0]), False

    created = False
    holder: dict = {}

    def mutate(state: dict) -> None:
        nonlocal created
        _repair(state)
        builtins = [u for u in state["users"] if u.get("is_builtin")]
        if builtins:
            holder["user"] = builtins[0]
            return

        user = User(
            id=generate_user_id(),
            nickname=BUILTIN_NICKNAME,
            role=Role.SYSTEM_ADMIN,
            key=generate_key(),
            is_builtin=True,
            active=True,
            created_at=now_iso(),
            created_by=None,
        )
        state["users"].insert(0, user.model_dump(mode="json"))
        state["revision"] = state.get("revision", 0) + 1
        holder["user"] = user.model_dump(mode="json")
        created = True

    users_store.update(mutate)
    return User.model_validate(holder["user"]), created

def _find_doc(doc: dict, user_id: str) -> dict | None:
    for raw in doc.get("users", []):
        if raw.get("id") == user_id:
            return raw
    return None

def _needs_repair(doc: dict) -> bool:
    builtins = [u for u in doc.get("users", []) if u.get("is_builtin")]
    if len(builtins) != 1:
        return True
    builtin = builtins[0]
    return (
        builtin.get("role") != Role.SYSTEM_ADMIN
        or not builtin.get("active", True)
    )

def _repair(doc: dict) -> None:
    users = doc.get("users", [])
    builtins = [u for u in users if u.get("is_builtin")]

    if not builtins:
        if users:
            logger.warning("users.json 里没有内置系统管理员，将重新创建。")
        return

    primary = builtins[0]
    problems: list[str] = []

    if primary.get("role") != Role.SYSTEM_ADMIN:
        problems.append(f"角色 {primary.get('role')!r} → system_admin")
        primary["role"] = Role.SYSTEM_ADMIN
    if not primary.get("active", True):
        problems.append("已停用 → 启用")
        primary["active"] = True

    for extra in builtins[1:]:
        problems.append(f"多余的 is_builtin 账号 {extra.get('nickname')!r} → 降级为 admin")
        extra["is_builtin"] = False
        if extra.get("role") == Role.SYSTEM_ADMIN:
            extra["role"] = Role.ADMIN

    if problems:
        logger.warning(
            "检测到 users.json 被手工改坏，已自动修复：%s。请停止服务后再编辑数据文件。",
            "；".join(problems),
        )
