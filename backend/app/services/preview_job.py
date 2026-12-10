from __future__ import annotations

import asyncio
import secrets

from app.errors import Conflict, Invalid
from app.models.other_import import OtherImportConfig
from app.models.settings import UpstreamConfig
from app.models.sync import PreviewJob, SyncPreview
from app.models.user import User
from app.services import other_import as other_import_service
from app.services import sync as sync_service
from app.storage.seeds import preview_job_store
from app.util import now_iso, parse_iso

TIMEOUT_SECONDS = 1200
HEARTBEAT_SECONDS = 15

_state_lock = asyncio.Lock()
_tasks: dict[str, asyncio.Task] = {}


def _jobs(doc: dict) -> dict:
    jobs = doc.get("jobs")
    if isinstance(jobs, dict) and jobs:
        return jobs
    legacy = doc.get("job")
    if isinstance(legacy, dict) and legacy.get("kind") in {"starbot", "other"}:
        return {legacy["kind"]: legacy}
    return {}


def _elapsed_seconds(job: dict) -> float:
    try:
        return (parse_iso(now_iso()) - parse_iso(job["updated_at"])).total_seconds()
    except (KeyError, ValueError, TypeError):
        return TIMEOUT_SECONDS + 1


def _finish_error(job_id: str, message: str) -> None:
    def mutate(doc: dict) -> None:
        jobs = _jobs(doc)
        for current in jobs.values():
            if current.get("job_id") != job_id or current.get("status") != "running":
                continue
            current["status"] = "error"
            current["error"] = message
            current["finished_at"] = now_iso()
            current["updated_at"] = current["finished_at"]
        doc["jobs"] = jobs
        doc.pop("job", None)

    preview_job_store.update(mutate)


def _finish_done(job_id: str, result: SyncPreview) -> None:
    def mutate(doc: dict) -> None:
        jobs = _jobs(doc)
        for current in jobs.values():
            if current.get("job_id") != job_id or current.get("status") != "running":
                continue
            current["status"] = "done"
            current["result"] = result.model_dump(mode="json")
            current["error"] = None
            current["finished_at"] = now_iso()
            current["updated_at"] = current["finished_at"]
        doc["jobs"] = jobs
        doc.pop("job", None)

    preview_job_store.update(mutate)


def get_job(kind: str) -> PreviewJob | None:
    if kind not in {"starbot", "other"}:
        raise Invalid("抓取类型无效")
    current = _jobs(preview_job_store.snapshot()).get(kind)
    if not current:
        return None
    if current.get("status") == "running" and _elapsed_seconds(current) > TIMEOUT_SECONDS:
        _finish_error(
            current["job_id"],
            f"抓取超过 {TIMEOUT_SECONDS // 60} 分钟，已终止",
        )
        current = _jobs(preview_job_store.snapshot()).get(kind)
    return PreviewJob.model_validate(current)


def _running_job() -> dict | None:
    for current in _jobs(preview_job_store.snapshot()).values():
        if current.get("status") != "running":
            continue
        if _elapsed_seconds(current) <= TIMEOUT_SECONDS:
            return current
        _finish_error(
            current["job_id"],
            f"抓取超过 {TIMEOUT_SECONDS // 60} 分钟，已终止",
        )
    return None


async def start_job(
    kind: str,
    actor: User,
    payload: UpstreamConfig | OtherImportConfig | None,
) -> PreviewJob:
    if kind not in {"starbot", "other"}:
        raise Invalid("抓取类型无效")

    async with _state_lock:
        if _running_job() is not None:
            raise Conflict("当前有正在进行的抓取，请等待完成后再试")

        stamp = now_iso()
        job = {
            "job_id": secrets.token_hex(8),
            "kind": kind,
            "status": "running",
            "created_at": stamp,
            "updated_at": stamp,
            "finished_at": None,
            "result": None,
            "error": None,
            "actor_id": actor.id,
            "actor_nickname": actor.nickname,
        }

        def mutate(doc: dict) -> None:
            jobs = _jobs(doc)
            jobs[kind] = job
            doc["jobs"] = jobs
            doc.pop("job", None)

        preview_job_store.update(mutate)
        _tasks[job["job_id"]] = asyncio.create_task(
            _run_job(job["job_id"], kind, actor, payload)
        )
        return PreviewJob.model_validate(job)


def clear_job(kind: str) -> None:
    current = get_job(kind)
    if current and current.status == "running":
        raise Conflict("抓取进行中，不能清除任务")

    def mutate(doc: dict) -> None:
        jobs = _jobs(doc)
        jobs.pop(kind, None)
        doc["jobs"] = jobs
        doc.pop("job", None)

    preview_job_store.update(mutate)


def recover() -> None:
    for current in _jobs(preview_job_store.snapshot()).values():
        if current.get("status") == "running":
            _finish_error(current["job_id"], "服务重启，抓取已中断")


async def _heartbeat(job_id: str) -> None:
    while True:
        await asyncio.sleep(HEARTBEAT_SECONDS)

        def mutate(doc: dict) -> None:
            jobs = _jobs(doc)
            for current in jobs.values():
                if current.get("job_id") == job_id and current.get("status") == "running":
                    current["updated_at"] = now_iso()
            doc["jobs"] = jobs
            doc.pop("job", None)

        preview_job_store.update(mutate)


async def _execute(
    kind: str,
    actor: User,
    payload: UpstreamConfig | OtherImportConfig | None,
) -> SyncPreview:
    if kind == "starbot":
        return await sync_service.preview(actor, payload)
    return await other_import_service.preview(actor, payload)


async def _run_job(
    job_id: str,
    kind: str,
    actor: User,
    payload: UpstreamConfig | OtherImportConfig | None,
) -> None:
    heartbeat = asyncio.create_task(_heartbeat(job_id))
    try:
        result = await asyncio.wait_for(
            _execute(kind, actor, payload), TIMEOUT_SECONDS
        )
        _finish_done(job_id, result)
    except asyncio.TimeoutError:
        _finish_error(job_id, f"抓取超过 {TIMEOUT_SECONDS // 60} 分钟，已终止")
    except Exception as exc:
        secret = getattr(payload, "ai_api_key", "")
        message = str(exc).replace(secret, "***")[:500] if secret else str(exc)[:500]
        _finish_error(job_id, message or "抓取失败")
    finally:
        heartbeat.cancel()
        _tasks.pop(job_id, None)
