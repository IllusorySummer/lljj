from __future__ import annotations

from pydantic import BaseModel, Field

from app.models.user import UserPublic


class LoginRequest(BaseModel):

    key: str = Field(min_length=8, max_length=128)
    remember: bool = False

class Session(BaseModel):

    token_hash: str
    user_id: str
    created_at: str
    last_seen_at: str
    expires_at: str
    remember: bool = False

class LoginResponse(BaseModel):
    token: str
    expires_at: str
    remember_ttl_days: int
    user: UserPublic
    capabilities: dict[str, object]

class MeResponse(BaseModel):
    user: UserPublic
    capabilities: dict[str, object]

class SetupStatus(BaseModel):

    bootstrapped: bool
    site_title: str
    streamer_name: str
