from __future__ import annotations

import json
import logging
import time
from pathlib import Path

from app.services import settings as settings_service
from app.storage import paths
from app.storage.jsonstore import atomic_write_json

logger = logging.getLogger(__name__)


def snapshot_songs(doc: dict) -> None:
    try:
        target_dir = paths.backups_dir()
        target_dir.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        target = target_dir / f"songs-{stamp}.json"
        if target.exists():
            target = target_dir / f"songs-{stamp}-{int(time.time() * 1000) % 1000:03d}.json"
        atomic_write_json(target, doc)
        _prune(target_dir)
    except OSError as exc:
        logger.error("歌单备份失败: %s", exc)

def _prune(target_dir: Path) -> None:
    files = sorted(target_dir.glob("songs-*.json"))
    excess = len(files) - settings_service.get().backend.keep_backups
    for path in files[: max(0, excess)]:
        try:
            path.unlink()
        except OSError:
            pass

def list_backups() -> list[dict]:
    target_dir = paths.backups_dir()
    if not target_dir.exists():
        return []
    out = []
    for path in sorted(target_dir.glob("songs-*.json"), reverse=True):
        stat = path.stat()
        out.append(
            {
                "filename": path.name,
                "size": stat.st_size,
                "created_at": time.strftime(
                    "%Y-%m-%dT%H:%M:%S", time.localtime(stat.st_mtime)
                ),
            }
        )
    return out

def restore_backup(filename: str) -> dict:
    from app.errors import NotFound

    safe = Path(filename).name
    path = paths.backups_dir() / safe
    if not path.is_file():
        raise NotFound("备份文件不存在")
    with open(path, encoding="utf-8") as f:
        return json.load(f)
