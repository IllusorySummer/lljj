from __future__ import annotations

import asyncio
from collections.abc import Iterator

import pytest

from app.errors import Conflict
from app.models.sync import SyncPreview
from app.models.user import User
from app.services import preview_job
from app.storage.seeds import preview_job_store
from app.util import now_iso


@pytest.fixture
def actor() -> User:
    return User(
        id="u_preview_job",
        nickname="抓取任务测试",
        role="system_admin",
        key="jz_preview_job",
        created_at=now_iso(),
    )


@pytest.fixture(autouse=True)
def clean() -> Iterator[None]:
    preview_job_store.update(lambda doc: doc.update(job=None, jobs={}) or doc)
    yield
    preview_job_store.update(lambda doc: doc.update(job=None, jobs={}) or doc)


def result() -> SyncPreview:
    return SyncPreview(
        snapshot_id="sha256:test",
        fetched_at=now_iso(),
        upstream_count=1,
        local_count=0,
    )


async def wait_status(kind: str, status: str, attempts: int = 100):
    for _ in range(attempts):
        current = preview_job.get_job(kind)
        if current and current.status == status:
            return current
        await asyncio.sleep(0.01)
    return preview_job.get_job(kind)


@pytest.mark.asyncio
async def test_completed_job_is_persisted(actor: User, monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_execute(kind, actor, payload):
        return result()

    monkeypatch.setattr(preview_job, "_execute", fake_execute)
    started = await preview_job.start_job("other", actor, None)
    assert started.status == "running"

    completed = await wait_status("other", "done")

    assert completed is not None
    assert completed.job_id == started.job_id
    assert completed.result is not None
    assert completed.result.snapshot_id == "sha256:test"
    assert preview_job_store.snapshot()["jobs"]["other"]["status"] == "done"


@pytest.mark.asyncio
async def test_concurrent_start_is_rejected_and_results_stay_independent(
    actor: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fake_execute(kind, actor, payload):
        await asyncio.sleep(0.05)
        return result()

    monkeypatch.setattr(preview_job, "_execute", fake_execute)
    first = await preview_job.start_job("starbot", actor, None)

    with pytest.raises(Conflict):
        await preview_job.start_job("other", actor, None)

    assert len(preview_job._tasks) == 1
    await wait_status("starbot", "done")
    second = await preview_job.start_job("other", actor, None)

    assert second.job_id != first.job_id
    await wait_status("other", "done")
    assert preview_job.get_job("starbot").status == "done"
    assert preview_job.get_job("other").status == "done"

    preview_job.clear_job("starbot")

    assert preview_job.get_job("starbot") is None
    assert preview_job.get_job("other").status == "done"


@pytest.mark.asyncio
async def test_timeout_is_persisted(actor: User, monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_execute(kind, actor, payload):
        await asyncio.sleep(1)

    monkeypatch.setattr(preview_job, "_execute", fake_execute)
    monkeypatch.setattr(preview_job, "TIMEOUT_SECONDS", 0.01)
    await preview_job.start_job("other", actor, None)
    completed = await wait_status("other", "error")

    assert completed is not None
    assert completed.status == "error"
    assert "超过" in (completed.error or "")
    assert completed.finished_at is not None


def test_recover_marks_running_job_as_interrupted() -> None:
    stamp = now_iso()
    preview_job_store.update(
        lambda doc: doc.update(
            job={
                "job_id": "interrupted",
                "kind": "other",
                "status": "running",
                "created_at": stamp,
                "updated_at": stamp,
                "finished_at": None,
                "result": None,
                "error": None,
            }
        )
        or doc
    )

    preview_job.recover()
    current = preview_job.get_job("other")

    assert current is not None
    assert current.status == "error"
    assert current.error == "服务重启，抓取已中断"


@pytest.mark.asyncio
async def test_clear_removes_completed_job(actor: User, monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_execute(kind, actor, payload):
        return result()

    monkeypatch.setattr(preview_job, "_execute", fake_execute)
    await preview_job.start_job("other", actor, None)
    await wait_status("other", "done")

    preview_job.clear_job("other")

    assert preview_job.get_job("other") is None


def test_clear_rejects_running_job() -> None:
    stamp = now_iso()
    preview_job_store.update(
        lambda doc: doc.update(
            job={
                "job_id": "running",
                "kind": "other",
                "status": "running",
                "created_at": stamp,
                "updated_at": stamp,
                "finished_at": None,
                "result": None,
                "error": None,
            }
        )
        or doc
    )

    with pytest.raises(Conflict):
        preview_job.clear_job("other")
