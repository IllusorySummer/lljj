from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.permissions import Role

CreatableRole = Literal["admin", "manager"]

NICKNAME_MIN = 1
NICKNAME_MAX = 24


def _clean_nickname(value: str) -> str:
    cleaned = " ".join(value.split())
    if not (NICKNAME_MIN <= len(cleaned) <= NICKNAME_MAX):
        raise ValueError(f"昵称长度需在 {NICKNAME_MIN}–{NICKNAME_MAX} 之间")
    return cleaned

class User(BaseModel):

    model_config = ConfigDict(extra="ignore")

    id: str
    nickname: str
    role: Role
    key: str
    is_builtin: bool = False
    active: bool = True
    note: str = ""
    created_at: str
    created_by: str | None = None

class UserPublic(BaseModel):

    id: str
    nickname: str
    role: Role
    is_builtin: bool
    active: bool
    note: str
    created_at: str
    created_by: str | None

    @classmethod
    def of(cls, user: User) -> UserPublic:
        return cls(**user.model_dump(exclude={"key"}))

class UserWithKey(UserPublic):

    key: str

class UserCreate(BaseModel):
    nickname: str
    role: CreatableRole
    note: str = ""

    _norm = field_validator("nickname")(_clean_nickname)

class NicknameUpdate(BaseModel):
    nickname: str

    _norm = field_validator("nickname")(_clean_nickname)

class UserActiveUpdate(BaseModel):
    active: bool

class UserNoteUpdate(BaseModel):
    note: str = Field(default="", max_length=200)
