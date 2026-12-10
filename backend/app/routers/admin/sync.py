from __future__ import annotations

from fastapi import APIRouter

from app.deps import SyncRunner
from app.models.sync import SyncApplyRequest, SyncApplyResult, UpstreamPreviewRequest
from app.models.other_import import OtherImportConfig, OtherImportPreviewRequest
from app.models.settings import UpstreamConfig
from app.services import other_import, preview_job
from app.services import sync as sync_service
from app.services import settings as settings_service

router = APIRouter(prefix="/api/admin/sync", tags=["admin:sync"])


@router.get("/config", response_model=UpstreamConfig)
def get_config(_: SyncRunner) -> UpstreamConfig:
    return settings_service.upstream_config()

@router.put("/config", response_model=UpstreamConfig)
def update_config(payload: UpstreamConfig, actor: SyncRunner) -> UpstreamConfig:
    return settings_service.update_upstream(actor, payload)


@router.post("/preview")
async def preview(payload: UpstreamPreviewRequest, *, actor: SyncRunner) -> dict:
    return {"job": await preview_job.start_job("starbot", actor, payload.config)}


@router.get("/preview/job")
def preview_status(kind: str, _: SyncRunner) -> dict:
    return {"job": preview_job.get_job(kind)}


@router.post("/preview/job/clear")
def preview_clear(kind: str, _: SyncRunner) -> dict:
    preview_job.clear_job(kind)
    return {"ok": True}


@router.get("/other/config")
def get_other_config(actor: SyncRunner) -> dict:
    return other_import.config(actor)


@router.put("/other/config")
def update_other_config(payload: OtherImportConfig, actor: SyncRunner) -> dict:
    return other_import.save_config(actor, payload)


@router.post("/other/test-ai")
async def other_test_ai(payload: OtherImportConfig, actor: SyncRunner) -> dict:
    return await other_import.test_ai_config(payload)


@router.post("/other/preview")
async def other_preview(payload: OtherImportPreviewRequest, actor: SyncRunner) -> dict:
    return {"job": await preview_job.start_job("other", actor, payload.config)}


@router.post("/other/apply", response_model=SyncApplyResult)
def other_apply(payload: SyncApplyRequest, actor: SyncRunner) -> SyncApplyResult:
    return other_import.apply(actor, payload)

@router.post("/apply", response_model=SyncApplyResult)
def apply(payload: SyncApplyRequest, actor: SyncRunner) -> SyncApplyResult:
    return sync_service.apply(actor, payload)
