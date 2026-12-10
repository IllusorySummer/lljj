from __future__ import annotations

from pathlib import Path

import pytest

from app.services import settings as settings_service


@pytest.fixture
def assets(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "dist"
    directory.mkdir()
    for name in (
        "scene-b-3200.webp",
        "scene-b-5120.webp",
        "avatar.deadbeef.jpg",
    ):
        (directory / name).write_bytes(b"x")
    (directory / "notes.txt").write_text("not an image", encoding="utf-8")
    (directory / "songs.json").write_text("{}", encoding="utf-8")

    monkeypatch.setattr(settings_service.paths, "assets_dir", lambda: directory)
    return directory

def test_serves_images(assets: Path) -> None:
    assert settings_service.is_allowed_asset("scene-b-3200.webp")
    assert settings_service.is_allowed_asset("scene-b-5120.webp")

def test_serves_avatar(assets: Path) -> None:
    assert settings_service.is_allowed_asset("avatar.deadbeef.jpg")

def test_rejects_non_images(assets: Path) -> None:
    assert not settings_service.is_allowed_asset("notes.txt")
    assert not settings_service.is_allowed_asset("songs.json")

def test_rejects_missing_files(assets: Path) -> None:
    assert not settings_service.is_allowed_asset("scene-b-9999.avif")

@pytest.mark.parametrize(
    "evil",
    [
        "../songs.json",
        "../../data/songs.json",
        "..\\..\\data\\users.json",
        "dist/scene-b-3200.webp",
        "/etc/passwd",
        "",
    ],
)
def test_rejects_path_traversal(assets: Path, evil: str) -> None:
    assert not settings_service.is_allowed_asset(evil)
