from __future__ import annotations

import logging

from app.storage import paths
from app.storage.jsonstore import append_jsonl
from app.util import now_iso

logger = logging.getLogger(__name__)


def record(
    *,
    actor_id: str | None,
    actor_nickname: str | None,
    action: str,
    target: str = "",
    detail: dict | None = None,
) -> None:
    entry = {
        "at": now_iso(),
        "actor_id": actor_id,
        "actor": actor_nickname,
        "action": action,
        "target": target,
        "detail": detail or {},
    }
    try:
        append_jsonl(paths.audit_file(), entry)
    except OSError as exc:
        logger.error("审计日志写入失败: %s", exc)

def tail(limit: int = 100) -> list[dict]:
    path = paths.audit_file()
    if not path.exists():
        return []
    try:
        with open(path, encoding="utf-8") as f:
            lines = f.readlines()
    except OSError:
        return []

    import json

    out: list[dict] = []
    for line in reversed(lines):
        line = line.strip()
        if not line:
            continue
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            continue
        if len(out) >= limit:
            break
    return out
