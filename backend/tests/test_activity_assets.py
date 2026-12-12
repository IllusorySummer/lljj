from __future__ import annotations

import hashlib
from pathlib import Path
from types import SimpleNamespace

import pytest
from botocore.exceptions import ClientError
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import main as main_module
from app.routers import media
from app.services import activity as activity_service
from app.services import settings as settings_service
from app.services.object_storage import ObjectStorageNotConfigured


def configured(monkeypatch: pytest.MonkeyPatch, value: bool) -> None:
    monkeypatch.setattr(type(activity_service.object_storage), "configured", property(lambda _: value))


def test_store_activity_image_uses_local_when_unconfigured(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    configured(monkeypatch, False)
    monkeypatch.setattr(settings_service.paths, "assets_dir", lambda: tmp_path)

    filename = activity_service.store_activity_image(b"local-image", ".png")

    assert filename.startswith("activity-")
    assert (tmp_path / filename).read_bytes() == b"local-image"


def test_store_activity_image_uses_s3_when_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    configured(monkeypatch, True)
    uploaded = {}
    monkeypatch.setattr(
        activity_service.object_storage,
        "put_bytes",
        lambda key, data, **kwargs: uploaded.update({"key": key, "data": data, **kwargs}),
    )
    monkeypatch.setattr(
        settings_service,
        "store_image",
        lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("不应写入本地")),
    )

    filename = activity_service.store_activity_image(b"remote-image", ".webp")

    assert filename == f"activity-{hashlib.sha256(b'remote-image').hexdigest()[:12]}.webp"
    assert uploaded == {
        "key": filename,
        "data": b"remote-image",
        "content_type": "image/webp",
        "cache_control": "public, max-age=31536000, immutable",
    }


def test_drop_activity_assets_uses_local_when_unconfigured(monkeypatch: pytest.MonkeyPatch) -> None:
    configured(monkeypatch, False)
    dropped = []
    monkeypatch.setattr(settings_service, "drop_assets", lambda names: dropped.extend(sorted(names)))

    activity_service.drop_activity_assets({"activity-0123456789ab.png"})

    assert dropped == ["activity-0123456789ab.png"]


def test_drop_activity_assets_uses_s3_when_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    configured(monkeypatch, True)
    dropped = []
    monkeypatch.setattr(activity_service.object_storage, "delete", dropped.append)

    activity_service.drop_activity_assets({"activity-0123456789ab.png", "../other.png"})

    assert dropped == ["activity-0123456789ab.png"]


def test_activity_asset_url_only_uses_s3_for_valid_activity_names(monkeypatch: pytest.MonkeyPatch) -> None:
    configured(monkeypatch, True)
    monkeypatch.setattr(
        activity_service.object_storage,
        "presigned_get",
        lambda key, expires_seconds: f"https://s3.example.test/{key}?expires={expires_seconds}",
    )

    assert activity_service.activity_asset_url("activity-0123456789ab.png") == (
        "https://s3.example.test/activity-0123456789ab.png?expires=300"
    )
    assert activity_service.activity_asset_url("avatar.webp") is None
    configured(monkeypatch, False)
    assert activity_service.activity_asset_url("activity-0123456789ab.png") is None


def test_media_redirects_activity_images_and_keeps_local_fallback(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings_service.paths, "assets_dir", lambda: tmp_path)
    app = FastAPI()
    app.include_router(media.router)
    client = TestClient(app)
    configured(monkeypatch, True)
    monkeypatch.setattr(
        activity_service.object_storage,
        "presigned_get",
        lambda key, expires_seconds: f"https://s3.example.test/{key}?expires={expires_seconds}",
    )

    redirected = client.get("/static/activity-0123456789ab.png", follow_redirects=False)
    assert redirected.status_code == 307
    assert redirected.headers["location"] == "https://s3.example.test/activity-0123456789ab.png?expires=300"
    assert redirected.headers["cache-control"] == "no-cache"

    configured(monkeypatch, False)
    (tmp_path / "activity-0123456789ab.png").write_bytes(b"local-activity")
    local = client.get("/static/activity-0123456789ab.png")
    assert local.status_code == 200
    assert local.content == b"local-activity"

    configured(monkeypatch, True)
    (tmp_path / "avatar.webp").write_bytes(b"local-avatar")
    other = client.get("/static/avatar.webp")
    assert other.status_code == 200
    assert other.content == b"local-avatar"


def test_security_headers_include_s3_origin_only_when_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    configured(monkeypatch, True)
    monkeypatch.setattr(activity_service.object_storage, "config", SimpleNamespace(s3_endpoint="https://s3.example.test"))

    headers = main_module._security_headers()

    assert "img-src 'self' data: blob: https://s3.example.test;" in headers["Content-Security-Policy"]
    configured(monkeypatch, False)
    assert "https://s3.example.test" not in main_module._security_headers()["Content-Security-Policy"]


def test_migrate_activity_assets_uploads_missing_and_skips_current(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    configured(monkeypatch, True)
    monkeypatch.setattr(activity_service.paths, "assets_dir", lambda: tmp_path)
    (tmp_path / "activity-aaaaaaaaaaaa.png").write_bytes(b"new")
    (tmp_path / "activity-bbbbbbbbbbbb.png").write_bytes(b"same")
    (tmp_path / "activity-invalid.txt").write_text("ignore", encoding="utf-8")
    objects = {"activity-bbbbbbbbbbbb.png": 4}
    uploads = []

    def head(key):
        if key not in objects:
            raise ClientError(
                {"Error": {"Code": "NoSuchKey"}, "ResponseMetadata": {"HTTPStatusCode": 404}},
                "HeadObject",
            )
        return {"size": objects[key]}

    def put(key, data, **kwargs):
        uploads.append({"key": key, "data": data, **kwargs})
        objects[key] = len(data)

    monkeypatch.setattr(activity_service.object_storage, "head", head)
    monkeypatch.setattr(activity_service.object_storage, "put_bytes", put)

    result = activity_service.migrate_activity_assets()

    assert result == {"uploaded": 1, "already_current": 1}
    assert uploads[0]["key"] == "activity-aaaaaaaaaaaa.png"
    assert uploads[0]["data"] == b"new"
    assert (tmp_path / "activity-aaaaaaaaaaaa.png").read_bytes() == b"new"
    assert (tmp_path / "activity-bbbbbbbbbbbb.png").read_bytes() == b"same"


def test_migrate_activity_assets_requires_s3(monkeypatch: pytest.MonkeyPatch) -> None:
    configured(monkeypatch, False)
    with pytest.raises(ObjectStorageNotConfigured):
        activity_service.migrate_activity_assets()
