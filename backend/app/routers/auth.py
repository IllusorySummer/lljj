from __future__ import annotations

import logging
import threading
import time
from collections import defaultdict, deque

from fastapi import APIRouter, Request

from app.config import settings
from app.deps import CurrentUser, _extract_token
from app.errors import RateLimited, Unauthorized
from app.models.auth import LoginRequest, LoginResponse, MeResponse
from app.models.user import NicknameUpdate, UserPublic
from app.permissions import Action, capabilities, can
from app.services import audit, sessions, users
from app.services import settings as settings_service
from typing import Annotated
from fastapi import Depends

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["auth"])

_attempts: dict[str, deque[float]] = defaultdict(deque)
_attempts_lock = threading.Lock()


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"

def _check_rate_limit(ip: str) -> None:
    window = settings.login_window_minutes * 60
    cutoff = time.monotonic() - window
    with _attempts_lock:
        bucket = _attempts[ip]
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= settings.login_max_attempts:
            raise RateLimited(
                f"尝试过于频繁，请 {settings.login_window_minutes} 分钟后再试"
            )

def _record_attempt(ip: str) -> None:
    with _attempts_lock:
        _attempts[ip].append(time.monotonic())

def _clear_attempts(ip: str) -> None:
    with _attempts_lock:
        _attempts.pop(ip, None)

@router.post("/login", response_model=LoginResponse)
def login(payload: LoginRequest, request: Request) -> LoginResponse:
    ip = _client_ip(request)
    _check_rate_limit(ip)

    user = users.find_by_key(payload.key.strip())

    if user is None or not user.active:
        _record_attempt(ip)
        audit.record(
            actor_id=None,
            actor_nickname=None,
            action="auth.login.failed",
            target=ip,
        )
        raise Unauthorized()

    _clear_attempts(ip)
    token, expires_at = sessions.create(user.id, remember=payload.remember)

    audit.record(
        actor_id=user.id,
        actor_nickname=user.nickname,
        action="auth.login",
        target=ip,
    )

    return LoginResponse(
        token=token,
        expires_at=expires_at,
        remember_ttl_days=settings_service.get().backend.remember_ttl_days,
        user=UserPublic.of(user),
        capabilities=capabilities(user),
    )

@router.post("/logout")
def logout(token: Annotated[str, Depends(_extract_token)], user: CurrentUser) -> dict:
    sessions.revoke(token)
    audit.record(
        actor_id=user.id, actor_nickname=user.nickname, action="auth.logout"
    )
    return {"ok": True}

@router.get("/me", response_model=MeResponse)
def me(user: CurrentUser) -> MeResponse:
    return MeResponse(user=UserPublic.of(user), capabilities=capabilities(user))

@router.patch("/me", response_model=MeResponse)
def rename_self(payload: NicknameUpdate, user: CurrentUser) -> MeResponse:
    from app.deps import require_can

    require_can(Action.SELF_RENAME, user)
    updated = users.update_user(user, user.id, nickname=payload.nickname)
    return MeResponse(user=UserPublic.of(updated), capabilities=capabilities(updated))
