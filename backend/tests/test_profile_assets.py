from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.deps import current_user
from app.models.user import User
from app.routers.admin import settings as settings_router
from app.services import settings as settings_service
from app.util import now_iso


@pytest.fixture
def actor() -> User:
    return User(
        id="u_profile_assets",
        nickname="头像测试",
        role="system_admin",
        key="jz_profile_assets",
        created_at=now_iso(),
    )


@pytest.fixture
def client(actor: User, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(settings_service.paths, "assets_dir", lambda: tmp_path)
    app = FastAPI()
    app.include_router(settings_router.router)
    app.dependency_overrides[current_user] = lambda: actor
    return TestClient(app)


def test_uploads_main_and_hover_avatars(client: TestClient) -> None:
    for endpoint, prefix in (("avatar", "avatar-"), ("hover-avatar", "hover-avatar-")):
        response = client.post(
            f"/api/admin/settings/profile/{endpoint}",
            files={"file": ("portrait.png", b"avatar-image", "image/png")},
        )

        assert response.status_code == 200
        filename = response.json()["filename"]
        assert filename.startswith(prefix)
        assert (settings_service.paths.assets_dir() / filename).read_bytes() == b"avatar-image"


def test_hover_avatar_defaults_to_empty() -> None:
    assert settings_service.get().profile.hover_avatar == ""


def test_upload_intro_idcard(client: TestClient) -> None:
    response = client.post(
        "/api/admin/settings/intro/idcard",
        files={"file": ("idcard.webp", b"idcard-image", "image/webp")},
    )

    assert response.status_code == 200
    filename = response.json()["filename"]
    assert filename.startswith("idcard-")
    assert (settings_service.paths.assets_dir() / filename).read_bytes() == b"idcard-image"


def test_upload_background(client: TestClient) -> None:
    response = client.post(
        "/api/admin/settings/background",
        files={"file": ("background.webp", b"background-image", "image/webp")},
    )

    assert response.status_code == 200
    filename = response.json()["filename"]
    assert filename.startswith("background-")
    assert (settings_service.paths.assets_dir() / filename).read_bytes() == b"background-image"
