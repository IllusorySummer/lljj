from __future__ import annotations

import copy
import json
import logging
import os
import secrets
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

_REPLACE_BUDGET_SECONDS = 3.0

_locks: dict[str, threading.RLock] = {}
_locks_guard = threading.Lock()


def _lock_for(path: Path) -> threading.RLock:
    key = str(path)
    with _locks_guard:
        lock = _locks.get(key)
        if lock is None:
            lock = _locks[key] = threading.RLock()
        return lock

def atomic_write_json(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    payload = json.dumps(obj, ensure_ascii=False, indent=2) + "\n"

    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            f.write(payload)
            f.flush()
            os.fsync(f.fileno())

        deadline = time.monotonic() + _REPLACE_BUDGET_SECONDS
        delay = 0.02
        while True:
            try:
                os.replace(tmp, path)
                return
            except PermissionError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(delay)
                delay = min(delay * 1.5, 0.25)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass

class JsonStore[T]:

    def __init__(
        self,
        path: Path,
        default: Callable[[], T],
        validate: Callable[[T], None] | None = None,
    ) -> None:
        self._path = path
        self._default = default
        self._validate = validate
        self._cache: T | None = None
        self._lock = _lock_for(path)

    @property
    def path(self) -> Path:
        return self._path

    @property
    def loaded(self) -> bool:
        return self._cache is not None

    def load(self) -> T:
        with self._lock:
            self._cache = self._read_or_recover()
            return self._cache

    def snapshot(self) -> T:
        if self._cache is None:
            return self.load()
        return self._cache

    def update(self, fn: Callable[[T], T | None]) -> T:
        with self._lock:
            draft = copy.deepcopy(self.snapshot())
            result = fn(draft)
            if result is not None:
                draft = result
            if self._validate is not None:
                self._validate(draft)
            atomic_write_json(self._path, draft)
            self._cache = draft
            return draft

    def _read_or_recover(self) -> T:
        if not self._path.exists():
            data = self._default()
            atomic_write_json(self._path, data)
            return data

        try:
            with open(self._path, encoding="utf-8") as f:
                return json.load(f)
        except (json.JSONDecodeError, UnicodeDecodeError, OSError) as exc:
            stamp = time.strftime("%Y%m%d-%H%M%S")
            backup = self._path.with_name(f"{self._path.name}.corrupt-{stamp}")
            try:
                os.replace(self._path, backup)
            except OSError:
                pass
            logger.error(
                "%s 无法解析（%s），已备份到 %s 并重新初始化为空。",
                self._path.name,
                exc,
                backup.name,
            )
            data = self._default()
            atomic_write_json(self._path, data)
            return data

def append_jsonl(path: Path, record: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    line = json.dumps(record, ensure_ascii=False) + "\n"
    with _lock_for(path):
        with open(path, "a", encoding="utf-8", newline="\n") as f:
            f.write(line)
