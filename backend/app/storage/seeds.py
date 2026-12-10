from __future__ import annotations

from typing import Any

from app import preset
from app.models.settings import SiteSettings
from app.storage import paths
from app.storage.jsonstore import JsonStore
from app.util import now_iso


def _seed_songs() -> dict[str, Any]:
    return preset.songs_document()


def _seed_users() -> dict[str, Any]:
    return {"schema_version": 1, "revision": 0, "users": []}


def _seed_sessions() -> dict[str, Any]:
    return {"schema_version": 1, "revision": 0, "sessions": []}


def _seed_settings() -> dict[str, Any]:
    return {
        **SiteSettings(updated_at=now_iso()).model_dump(mode="json"),
        **preset.settings_document(),
    }


def _seed_calendar() -> dict[str, Any]:
    return {"schema_version": 1, "updated_at": None, "sessions": []}


def _seed_calendar_sync() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "schedule_enabled": False,
        "replay_enabled": False,
        "schedule": "both",
        "cookies": "",
        "series_id": "",
        "schedule_ai_base_url": "https://api.kimi.com/coding/v1",
        "schedule_ai_api_key": "",
        "schedule_ai_model": "k3",
        "replay_ai_base_url": "https://api.kimi.com/coding/v1",
        "replay_ai_api_key": "",
        "replay_ai_model": "k3",
        "schedule_prompt": "",
        "replay_prompt": "",
        "last_run": None,
        "last_auto_date": None,
        "logs": [],
    }


def _seed_other_import() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "url": "",
        "ai_base_url": "https://api.kimi.com/coding/v1",
        "ai_api_key": "",
        "ai_model": "k3",
        "prompt": "",
    }


def _seed_preview_job() -> dict[str, Any]:
    return {"schema_version": 1, "job": None}


def _seed_meta() -> dict[str, Any]:
    import secrets

    return {
        "schema_version": 1,
        "install_id": secrets.token_hex(8),
        "bootstrapped_at": now_iso(),
    }


def validate_users(doc: dict[str, Any]) -> None:
    users = doc.get("users", [])
    builtins = [u for u in users if u.get("is_builtin")]
    if len(builtins) != 1:
        raise ValueError(f"内置账号必须恰好有 1 个，实际有 {len(builtins)} 个")
    builtin = builtins[0]
    if builtin.get("role") != "system_admin":
        raise ValueError("内置账号的角色必须是 system_admin")

    ids = [u.get("id") for u in users]
    if len(set(ids)) != len(ids):
        raise ValueError("存在重复的用户 id")

    keys = [u.get("key") for u in users]
    if len(set(keys)) != len(keys):
        raise ValueError("存在重复的密钥")


def validate_songs(doc: dict[str, Any]) -> None:
    songs = doc.get("songs", [])
    ids = [s.get("id") for s in songs]
    if len(set(ids)) != len(ids):
        raise ValueError("存在重复的歌曲 id")


songs_store: JsonStore[dict[str, Any]] = JsonStore(
    paths.songs_file(), _seed_songs, validate_songs
)
users_store: JsonStore[dict[str, Any]] = JsonStore(
    paths.users_file(), _seed_users, validate_users
)
sessions_store: JsonStore[dict[str, Any]] = JsonStore(paths.sessions_file(), _seed_sessions)
settings_store: JsonStore[dict[str, Any]] = JsonStore(paths.settings_file(), _seed_settings)
calendar_store: JsonStore[dict[str, Any]] = JsonStore(paths.calendar_file(), _seed_calendar)
calendar_sync_store: JsonStore[dict[str, Any]] = JsonStore(
    paths.calendar_sync_file(), _seed_calendar_sync
)
other_import_store: JsonStore[dict[str, Any]] = JsonStore(
    paths.other_import_file(), _seed_other_import
)
preview_job_store: JsonStore[dict[str, Any]] = JsonStore(
    paths.preview_job_file(), _seed_preview_job
)
meta_store: JsonStore[dict[str, Any]] = JsonStore(paths.meta_file(), _seed_meta)


ALL_STORES: tuple[JsonStore[Any], ...] = (
    meta_store,
    users_store,
    sessions_store,
    songs_store,
    settings_store,
    calendar_store,
    calendar_sync_store,
    other_import_store,
    preview_job_store,
)


def load_all() -> None:
    for store in ALL_STORES:
        store.load()
