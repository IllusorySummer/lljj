from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Header

from app.errors import Forbidden, Unauthorized
from app.models.user import User
from app.permissions import Action, can

_BEARER = "bearer "


def _extract_token(authorization: str | None = Header(default=None)) -> str:
    if not authorization or not authorization.lower().startswith(_BEARER):
        raise Unauthorized()
    token = authorization[len(_BEARER) :].strip()
    if not token:
        raise Unauthorized()
    return token

def current_user(token: Annotated[str, Depends(_extract_token)]) -> User:
    from app.services import sessions

    user = sessions.resolve(token)
    if user is None:
        raise Unauthorized()
    return user

CurrentUser = Annotated[User, Depends(current_user)]


def require(action: Action):

    def dependency(user: CurrentUser) -> User:
        if not can(user, action):
            raise Forbidden()
        return user

    return dependency

SongWriter = Annotated[User, Depends(require(Action.SONG_WRITE))]
SyncRunner = Annotated[User, Depends(require(Action.SYNC_RUN))]
SettingsWriter = Annotated[User, Depends(require(Action.SETTINGS_WRITE))]
ProfileWriter = Annotated[User, Depends(require(Action.PROFILE_WRITE))]
IntroWriter = Annotated[User, Depends(require(Action.INTRO_WRITE))]
AnalyticsReader = Annotated[User, Depends(require(Action.ANALYTICS_READ))]
EggWriter = Annotated[User, Depends(require(Action.EGG_WRITE))]
CalendarWriter = Annotated[User, Depends(require(Action.CALENDAR_WRITE))]
CalendarSyncConfigurer = Annotated[User, Depends(require(Action.CALENDAR_SYNC_CONFIG))]


def require_can(action: Action, user: User, target: User | None = None) -> None:
    if not can(user, action, target):
        raise Forbidden()
