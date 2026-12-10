from __future__ import annotations

import os
import tempfile
from pathlib import Path

_TESTS = Path(__file__).resolve().parent
_DATA_ENV = "SONGLIST_DATA_DIR"

os.environ.setdefault(_DATA_ENV, tempfile.mkdtemp(prefix="songlist-tests-"))
os.environ.setdefault("SONGLIST_ASSETS_DIR", str(_TESTS / "fixtures"))

import pytest

from app.storage import paths
from app.models.settings import SiteSettings
from app.storage.seeds import calendar_store, calendar_sync_store, sessions_store, settings_store, songs_store
from app.util import now_iso


def pytest_configure(config: pytest.Config) -> None:
    resolved = paths.data_dir()
    if resolved == paths.REPO_ROOT / "data":
        raise RuntimeError(
            f"{_DATA_ENV} 指向了仓库的 data/，测试会覆盖真实数据。"
            "请把环境变量留给测试自己设置，不要指向仓库目录。"
        )
    resolved.mkdir(parents=True, exist_ok=True)
    print(f"\n测试数据目录：{resolved}")

@pytest.fixture(autouse=True)
def isolated_data() -> None:
    def clear_songs(doc: dict) -> dict:
        doc["songs"] = []
        return doc

    def clear_sessions(doc: dict) -> dict:
        doc["sessions"] = []
        doc["updated_at"] = None
        return doc

    def clear_sync(doc: dict) -> dict:
        doc["schedule_enabled"] = False
        doc["replay_enabled"] = False
        doc["schedule"] = "both"
        doc["cookies"] = ""
        doc["series_id"] = ""
        for pipeline in ("schedule", "replay"):
            doc[f"{pipeline}_ai_base_url"] = "https://api.example.com/v1"
            doc[f"{pipeline}_ai_api_key"] = "sk-test"
            doc[f"{pipeline}_ai_model"] = "test-model"
            doc[f"{pipeline}_prompt"] = "test prompt"
        doc.pop("kimi_api_key", None)
        doc.pop("enabled", None)
        doc.pop("ai_base_url", None)
        doc.pop("ai_api_key", None)
        doc.pop("ai_model", None)
        doc["seen_dynamics"] = []
        doc["pipeline_version"] = 2
        doc["logs"] = []
        doc["last_run"] = None
        doc["last_auto_date"] = None
        doc["last_auto_slot"] = None
        doc["last_schedule_auto_slot"] = None
        doc["last_replay_auto_slot"] = None
        return doc

    songs_store.update(clear_songs)
    calendar_store.update(clear_sessions)
    calendar_sync_store.update(clear_sync)
    settings_store.update(
        lambda doc: SiteSettings(updated_at=now_iso()).model_dump(mode="json")
    )
    sessions_store.update(
        lambda doc: {"schema_version": 1, "revision": 0, "sessions": []}
    )
