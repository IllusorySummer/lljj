from __future__ import annotations

from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import FileResponse, RedirectResponse

from app.services import activity as activity_service
from app.services import settings as settings_service
from app.storage import paths

router = APIRouter(prefix="/static", tags=["media"])


@router.get("/{filename}")
def serve_asset(filename: str) -> Response:
    signed_url = activity_service.activity_asset_url(filename)
    if signed_url is not None:
        return RedirectResponse(
            signed_url,
            status_code=307,
            headers={"Cache-Control": "no-cache"},
        )

    directory = paths.assets_dir()
    if not directory.is_dir():
        raise HTTPException(status_code=404, detail="资源目录不存在")

    if not settings_service.is_allowed_asset(filename):
        raise HTTPException(status_code=404, detail="资源不存在")

    path = directory / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="资源不存在")

    return FileResponse(
        path,
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )
