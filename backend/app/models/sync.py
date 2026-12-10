from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from app.models.settings import UpstreamConfig

RESOLVE_UPSTREAM = "upstream"


class UpstreamSongCandidate(BaseModel):

    upstream_id: int
    name: str
    singer: str
    language: str = ""
    style: str = ""
    pay: float | None = None
    guard: int = 0
    remark: str | None = None
    video: str | None = None
    first: str = ""
    duplicate_in_batch: bool = False

class LinkHeal(BaseModel):

    local_id: str
    name: str
    singer: str
    old_upstream_id: int | None
    new_upstream_id: int

class RemovedUpstream(BaseModel):

    local_id: str
    name: str
    singer: str
    upstream_id: int

class FieldDiff(BaseModel):

    field: str
    baseline: Any = None
    local: Any = None
    upstream: Any = None
    local_changed: bool = False
    upstream_changed: bool = False

class MergeableUpstream(BaseModel):

    local_id: str
    upstream_id: int
    name: str
    singer: str
    fields: list[FieldDiff] = Field(default_factory=list)

class ConflictedUpstream(BaseModel):

    local_id: str
    upstream_id: int
    name: str
    singer: str
    fields: list[FieldDiff] = Field(default_factory=list)

class SyncPreview(BaseModel):
    snapshot_id: str
    fetched_at: str
    upstream_count: int
    local_count: int
    new: list[UpstreamSongCandidate] = Field(default_factory=list)
    link_heal: list[LinkHeal] = Field(default_factory=list)
    removed_upstream: list[RemovedUpstream] = Field(default_factory=list)
    mergeable: list[MergeableUpstream] = Field(default_factory=list)
    conflict: list[ConflictedUpstream] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)

class SyncApplyRequest(BaseModel):

    snapshot_id: str
    new_upstream_ids: list[int] = Field(default_factory=list, max_length=5000)
    delete_local_ids: list[str] = Field(default_factory=list, max_length=5000)
    merge_local_ids: list[str] = Field(default_factory=list, max_length=5000)
    resolve: dict[str, str] = Field(default_factory=dict)

class SyncApplyResult(BaseModel):
    added: int = 0
    merged: int = 0
    resolved: int = 0
    deleted: int = 0
    linked: int = 0
    skipped: int = 0
    total: int
    revision: int
    message: str = ""


class UpstreamPreviewRequest(BaseModel):
    config: UpstreamConfig | None = None


class PreviewJob(BaseModel):
    job_id: str
    kind: Literal["starbot", "other"]
    status: Literal["running", "done", "error"]
    created_at: str
    updated_at: str
    finished_at: str | None = None
    result: SyncPreview | None = None
    error: str | None = None
