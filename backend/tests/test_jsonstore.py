from __future__ import annotations

import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from app.storage.jsonstore import _REPLACE_BUDGET_SECONDS, JsonStore, atomic_write_json

THREADS = 50
ROUNDS = 20


def _counter_store(tmp_path: Path) -> JsonStore[dict]:
    return JsonStore(
        tmp_path / "counter.json",
        default=lambda: {"value": 0, "revision": 0},
    )

def test_creates_file_with_default_when_missing(tmp_path: Path) -> None:
    store = _counter_store(tmp_path)
    assert store.snapshot() == {"value": 0, "revision": 0}
    assert json.loads(store.path.read_text(encoding="utf-8")) == {"value": 0, "revision": 0}

def test_update_persists_and_refreshes_cache(tmp_path: Path) -> None:
    store = _counter_store(tmp_path)
    store.update(lambda d: d.__setitem__("value", 7))

    assert store.snapshot()["value"] == 7
    on_disk = json.loads(store.path.read_text(encoding="utf-8"))
    assert on_disk["value"] == 7

def test_reload_picks_up_external_change(tmp_path: Path) -> None:
    store = _counter_store(tmp_path)
    store.update(lambda d: d.__setitem__("value", 1))

    atomic_write_json(store.path, {"value": 99, "revision": 0})
    assert store.snapshot()["value"] == 1, "快照不应该反映外部改动，缓存才是真理"

    store.load()
    assert store.snapshot()["value"] == 99

def test_concurrent_updates_lose_nothing(tmp_path: Path) -> None:
    store = _counter_store(tmp_path)
    barrier = threading.Barrier(THREADS)

    def worker() -> None:
        barrier.wait()
        for _ in range(ROUNDS):
            store.update(lambda d: d.__setitem__("value", d["value"] + 1))

    with ThreadPoolExecutor(max_workers=THREADS) as pool:
        list(pool.map(lambda _: worker(), range(THREADS)))

    assert store.snapshot()["value"] == THREADS * ROUNDS
    assert json.loads(store.path.read_text(encoding="utf-8"))["value"] == THREADS * ROUNDS

def test_no_partial_reads_from_disk(tmp_path: Path) -> None:
    store = _counter_store(tmp_path)
    store.update(lambda d: d.__setitem__("items", list(range(500))))

    stop = threading.Event()
    seen: list[int] = []
    errors: list[BaseException] = []

    def writer() -> None:
        for i in range(200):
            store.update(lambda d, i=i: d.__setitem__("value", i))
        stop.set()

    def reader() -> None:
        while not stop.is_set():
            time.sleep(0.001)
            try:
                raw = store.path.read_text(encoding="utf-8")
            except OSError:
                continue
            try:
                doc = json.loads(raw)
            except json.JSONDecodeError as exc:
                errors.append(exc)
                return
            if "items" in doc:
                seen.append(len(doc["items"]))

    readers = [threading.Thread(target=reader) for _ in range(4)]
    for t in readers:
        t.start()
    writer()
    for t in readers:
        t.join(timeout=10)

    assert not errors, f"读到了不完整的 JSON：{errors[:3]}"
    assert seen, "读线程一次都没读到中间态数据，测试没覆盖面"
    assert set(seen) == {500}, f"读到了不完整的数据：{sorted(set(seen))[:5]}"

def test_reader_holding_file_starves_writer(tmp_path: Path) -> None:
    if os.name != "nt":
        pytest.skip("FILE_SHARE_DELETE 语义是 Windows 特有的")

    store = _counter_store(tmp_path)
    store.update(lambda d: d.__setitem__("value", 1))

    with open(store.path, encoding="utf-8") as held:
        assert held.read()
        started = time.monotonic()
        with pytest.raises(PermissionError):
            store.update(lambda d: d.__setitem__("value", 2))
        elapsed = time.monotonic() - started

    assert elapsed >= _REPLACE_BUDGET_SECONDS * 0.8, "应该在预算内充分重试过"
    assert store.snapshot()["value"] == 1, "失败不能污染缓存"

    store.update(lambda d: d.__setitem__("value", 3))
    assert store.snapshot()["value"] == 3

def test_failed_update_does_not_poison_cache(tmp_path: Path) -> None:
    store = _counter_store(tmp_path)
    store.update(lambda d: d.__setitem__("value", 5))

    def boom(d: dict) -> None:
        d["value"] = 999
        raise RuntimeError("炸了")

    with pytest.raises(RuntimeError):
        store.update(boom)

    assert store.snapshot()["value"] == 5
    assert json.loads(store.path.read_text(encoding="utf-8"))["value"] == 5

def test_validator_rejection_does_not_write(tmp_path: Path) -> None:
    def validate(doc: dict) -> None:
        if doc["value"] > 10:
            raise ValueError("超限")

    store = JsonStore(
        tmp_path / "v.json",
        default=lambda: {"value": 0},
        validate=validate,
    )
    store.update(lambda d: d.__setitem__("value", 10))

    with pytest.raises(ValueError):
        store.update(lambda d: d.__setitem__("value", 11))

    assert store.snapshot()["value"] == 10
    assert json.loads(store.path.read_text(encoding="utf-8"))["value"] == 10

def test_recovers_from_corrupt_file(tmp_path: Path) -> None:
    store = _counter_store(tmp_path)
    store.path.write_text("{ 这不是 JSON", encoding="utf-8")

    fresh = _counter_store(tmp_path)
    assert fresh.snapshot() == {"value": 0, "revision": 0}

    corrupt = list(tmp_path.glob("counter.json.corrupt-*"))
    assert len(corrupt) == 1, "坏文件必须留下证据而不是被静默丢弃"
    assert "这不是 JSON" in corrupt[0].read_text(encoding="utf-8")

def test_writes_utf8_not_locale_encoding(tmp_path: Path) -> None:
    store = JsonStore(tmp_path / "cn.json", default=lambda: {"songs": []})
    store.update(lambda d: d.__setitem__("songs", [{"name": "示例主播", "singer": "周杰伦"}]))

    raw = store.path.read_bytes()
    assert "示例主播".encode() in raw

    reloaded = JsonStore(tmp_path / "cn.json", default=lambda: {"songs": []})
    assert reloaded.snapshot()["songs"][0]["name"] == "示例主播"

def test_no_temp_files_left_behind(tmp_path: Path) -> None:
    store = _counter_store(tmp_path)
    for i in range(10):
        store.update(lambda d, i=i: d.__setitem__("value", i))

    leftovers = [p.name for p in tmp_path.iterdir() if p.name.endswith(".tmp")]
    assert leftovers == []

def test_temp_file_cleaned_up_after_failed_replace(tmp_path: Path) -> None:
    if os.name != "nt":
        pytest.skip("FILE_SHARE_DELETE 语义是 Windows 特有的")

    store = _counter_store(tmp_path)
    store.snapshot()
    with open(store.path, encoding="utf-8"):
        with pytest.raises(PermissionError):
            store.update(lambda d: d.__setitem__("value", 1))

    leftovers = [p.name for p in tmp_path.iterdir() if p.name.endswith(".tmp")]
    assert leftovers == []
