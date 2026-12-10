from __future__ import annotations

from fastapi import APIRouter

from app.deps import CurrentUser, SongWriter
from app.models.song import (
    SongAdmin,
    SongAdminPage,
    SongBulkDelete,
    SongBulkUpdate,
    SongCreate,
    SongUpdate,
)
from app.services import songs
from app.services import settings as settings_service
from app.storage.seeds import songs_store

router = APIRouter(prefix="/api/admin/songs", tags=["admin:songs"])


@router.get("", response_model=SongAdminPage)
def list_songs(actor: CurrentUser) -> SongAdminPage:
    doc = songs_store.snapshot()
    items = songs.list_admin()
    return SongAdminPage(
        total=len(items),
        revision=doc.get("revision", 0),
        updated_at=doc.get("updated_at", ""),
        new_days=settings_service.get().songlist.new_days,
        songs=items,
    )

@router.post("", response_model=SongAdmin, status_code=201)
def create_song(payload: SongCreate, actor: SongWriter) -> SongAdmin:
    return songs.locate(songs.create(actor, payload).id)

@router.patch("/{song_id}", response_model=SongAdmin)
def update_song(song_id: str, payload: SongUpdate, actor: SongWriter) -> SongAdmin:
    return songs.locate(songs.update(actor, song_id, payload).id)

@router.delete("/{song_id}")
def delete_song(song_id: str, actor: SongWriter) -> dict:
    songs.delete(actor, song_id)
    return {"ok": True}

@router.post("/bulk-update")
def bulk_update(payload: SongBulkUpdate, actor: SongWriter) -> dict:
    touched = songs.bulk_update(actor, payload)
    return {"ok": True, "updated": touched}

@router.post("/bulk-delete")
def bulk_delete(payload: SongBulkDelete, actor: SongWriter) -> dict:
    removed = songs.bulk_delete(actor, payload)
    return {"ok": True, "deleted": removed}

@router.get("/stats")
def stats(actor: CurrentUser) -> dict:
    return songs.stats()
