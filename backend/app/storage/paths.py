from __future__ import annotations

import os
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[2]
REPO_ROOT = BACKEND_DIR.parent


def _resolve(env_name: str, default: Path) -> Path:
    raw = os.environ.get(env_name)
    if raw:
        return Path(raw).expanduser().resolve()
    return default.resolve()


def data_dir() -> Path:
    return _resolve("SONGLIST_DATA_DIR", REPO_ROOT / "data")


def assets_dir() -> Path:
    return _resolve("SONGLIST_ASSETS_DIR", REPO_ROOT / "assets" / "dist")


def frontend_out() -> Path:
    return _resolve("SONGLIST_FRONTEND_OUT", REPO_ROOT / "frontend" / "out")


def songs_file() -> Path:
    return data_dir() / "songs.json"


def users_file() -> Path:
    return data_dir() / "users.json"


def sessions_file() -> Path:
    return data_dir() / "sessions.json"


def settings_file() -> Path:
    return data_dir() / "settings.json"


def meta_file() -> Path:
    return data_dir() / "_meta.json"


def audit_file() -> Path:
    return data_dir() / "audit.jsonl"


def backups_dir() -> Path:
    return data_dir() / "backups"


def cache_dir() -> Path:
    return data_dir() / "cache"


def upstream_snapshot_file() -> Path:
    return cache_dir() / "upstream_snapshot.json"


def other_import_file() -> Path:
    return data_dir() / "other_import.json"


def other_import_snapshot_file() -> Path:
    return cache_dir() / "other_import_snapshot.json"


def preview_job_file() -> Path:
    return data_dir() / "preview_job.json"


def live_status_file() -> Path:
    return cache_dir() / "live_status.json"


def bilibili_cache_dir() -> Path:
    return cache_dir() / "bilibili"


def bilibili_cache_file(bvid: str) -> Path:
    return bilibili_cache_dir() / f"{bvid}.json"


def first_boot_key_file() -> Path:
    return data_dir() / "FIRST_BOOT_KEY.txt"


def analytics_dir() -> Path:
    return data_dir() / "analytics"


def calendar_file() -> Path:
    return data_dir() / "calendar.json"


def calendar_sync_file() -> Path:
    return data_dir() / "calendar_sync.json"
