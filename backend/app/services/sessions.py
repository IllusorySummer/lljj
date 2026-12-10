from __future__ import annotations

import logging

from app.models.auth import Session
from app.models.user import User
from app.security import generate_session_token, hash_token, keys_equal
from app.services import settings as settings_service
from app.storage.seeds import sessions_store
from app.util import is_past, now, now_iso, parse_iso

logger = logging.getLogger(__name__)

_TOUCH_INTERVAL_MINUTES = 60


def _ttl_days(remember: bool) -> int:
    config = settings_service.get().backend
    return config.remember_ttl_days if remember else config.session_ttl_days

def _cap_per_user(sessions: list[dict], user_id: str) -> None:
    mine = [s for s in sessions if s.get("user_id") == user_id]
    excess = len(mine) - settings_service.get().backend.max_sessions_per_user
    if excess <= 0:
        return
    doomed = {id(s) for s in sorted(mine, key=lambda s: s.get("created_at", ""))[:excess]}
    sessions[:] = [s for s in sessions if id(s) not in doomed]

def create(user_id: str, remember: bool = False) -> tuple[str, str]:
    from datetime import timedelta

    token = generate_session_token()
    expires_at = (
        now() + timedelta(days=_ttl_days(remember))
    ).replace(microsecond=0).isoformat()

    record = Session(
        token_hash=hash_token(token),
        user_id=user_id,
        created_at=now_iso(),
        last_seen_at=now_iso(),
        expires_at=expires_at,
        remember=remember,
    )

    def mutate(doc: dict) -> None:
        sessions = doc["sessions"]
        sessions[:] = [s for s in sessions if not is_past(s.get("expires_at", ""))]
        sessions.append(record.model_dump(mode="json"))
        _cap_per_user(sessions, user_id)
        doc["revision"] = doc.get("revision", 0) + 1

    sessions_store.update(mutate)
    return token, expires_at

def resolve(token: str) -> User | None:
    if not token:
        return None

    digest = hash_token(token)
    doc = sessions_store.snapshot()

    found: dict | None = None
    for raw in doc["sessions"]:
        if keys_equal(raw.get("token_hash", ""), digest):
            found = raw
            break

    if found is None:
        return None

    if is_past(found.get("expires_at", "")):
        revoke_hash(digest)
        return None

    from app.services import users

    user = users.find_by_id(found.get("user_id", ""))
    if user is None or not user.active:
        revoke_hash(digest)
        return None

    _maybe_touch(digest)
    return user

def revoke(token: str) -> None:
    revoke_hash(hash_token(token))

def revoke_hash(digest: str) -> None:
    def mutate(doc: dict) -> None:
        before = len(doc["sessions"])
        doc["sessions"] = [
            s for s in doc["sessions"] if s.get("token_hash") != digest
        ]
        if len(doc["sessions"]) != before:
            doc["revision"] = doc.get("revision", 0) + 1

    sessions_store.update(mutate)

def revoke_for_user(user_id: str) -> int:
    removed = 0

    def mutate(doc: dict) -> None:
        nonlocal removed
        before = len(doc["sessions"])
        doc["sessions"] = [s for s in doc["sessions"] if s.get("user_id") != user_id]
        removed = before - len(doc["sessions"])
        if removed:
            doc["revision"] = doc.get("revision", 0) + 1

    sessions_store.update(mutate)
    return removed

def _maybe_touch(digest: str) -> None:
    from datetime import timedelta

    doc = sessions_store.snapshot()
    for raw in doc["sessions"]:
        if not keys_equal(raw.get("token_hash", ""), digest):
            continue
        try:
            last_seen = parse_iso(raw["last_seen_at"])
        except (KeyError, ValueError):
            break
        if (now() - last_seen).total_seconds() < _TOUCH_INTERVAL_MINUTES * 60:
            return
        break
    else:
        return

    def mutate(state: dict) -> None:
        for raw in state["sessions"]:
            if not keys_equal(raw.get("token_hash", ""), digest):
                continue
            raw["last_seen_at"] = now_iso()
            raw["expires_at"] = (
                now() + timedelta(days=_ttl_days(bool(raw.get("remember"))))
            ).replace(microsecond=0).isoformat()
            state["revision"] = state.get("revision", 0) + 1
            return

    sessions_store.update(mutate)
