from __future__ import annotations

from datetime import datetime, timezone
from io import BytesIO
from types import SimpleNamespace

import boto3
import pytest
from botocore.config import Config as BotoConfig
from botocore.response import StreamingBody
from botocore.stub import Stubber

from app.services.object_storage import ObjectStorage, ObjectStorageNotConfigured


def config(**changes):
    values = {
        "s3_endpoint": "https://s3.example.test",
        "s3_region": "us-east-1",
        "s3_bucket": "test-bucket",
        "s3_force_path_style": True,
        "s3_access_key": "test-id",
        "s3_secret_key": "test-secret",
    }
    values.update(changes)
    return SimpleNamespace(**values)


def client():
    return boto3.client(
        "s3",
        endpoint_url="https://s3.example.test",
        region_name="us-east-1",
        aws_access_key_id="test-id",
        aws_secret_access_key="test-secret",
        config=BotoConfig(signature_version="s3v4", s3={"addressing_style": "path"}),
    )


def test_client_uses_endpoint_and_path_style() -> None:
    storage = ObjectStorage(config())
    client_instance = storage._get_client()
    assert client_instance.meta.endpoint_url == "https://s3.example.test"
    assert client_instance.meta.config.s3["addressing_style"] == "path"


def test_check_connection_does_not_expose_credentials() -> None:
    client_instance = client()
    storage = ObjectStorage(config(), client=client_instance)
    with Stubber(client_instance) as stub:
        stub.add_response("head_bucket", {}, {"Bucket": "test-bucket"})
        result = storage.check_connection()
    assert result == {
        "ok": True,
        "endpoint": "https://s3.example.test",
        "region": "us-east-1",
        "bucket": "test-bucket",
        "force_path_style": True,
    }
    assert "test-id" not in str(result)
    assert "test-secret" not in str(result)


def test_put_bytes() -> None:
    client_instance = client()
    storage = ObjectStorage(config(), client=client_instance)
    with Stubber(client_instance) as stub:
        stub.add_response(
            "put_object",
            {"ETag": '"etag-1"'},
            {
                "Bucket": "test-bucket",
                "Key": "images/a.webp",
                "Body": b"image-data",
                "ContentType": "image/webp",
                "CacheControl": "public, max-age=31536000, immutable",
            },
        )
        result = storage.put_bytes(
            "images/a.webp",
            b"image-data",
            content_type="image/webp",
            cache_control="public, max-age=31536000, immutable",
        )
    assert result == {"key": "images/a.webp", "size": 10, "etag": "etag-1"}


def test_get_bytes() -> None:
    client_instance = client()
    storage = ObjectStorage(config(), client=client_instance)
    body = StreamingBody(BytesIO(b"image-data"), 10)
    with Stubber(client_instance) as stub:
        stub.add_response(
            "get_object",
            {"Body": body},
            {"Bucket": "test-bucket", "Key": "images/a.webp"},
        )
        assert storage.get_bytes("images/a.webp") == b"image-data"


def test_head_and_delete() -> None:
    client_instance = client()
    storage = ObjectStorage(config(), client=client_instance)
    modified = datetime(2026, 12, 12, tzinfo=timezone.utc)
    with Stubber(client_instance) as stub:
        stub.add_response(
            "head_object",
            {"ContentLength": 10, "ContentType": "image/webp", "ETag": '"etag-1"', "LastModified": modified},
            {"Bucket": "test-bucket", "Key": "images/a.webp"},
        )
        stub.add_response(
            "delete_object",
            {},
            {"Bucket": "test-bucket", "Key": "images/a.webp"},
        )
        result = storage.head("images/a.webp")
        storage.delete("images/a.webp")
    assert result == {
        "key": "images/a.webp",
        "size": 10,
        "content_type": "image/webp",
        "etag": "etag-1",
        "last_modified": modified,
    }


def test_list_and_presigned_get() -> None:
    client_instance = client()
    storage = ObjectStorage(config(), client=client_instance)
    modified = datetime(2026, 12, 12, tzinfo=timezone.utc)
    with Stubber(client_instance) as stub:
        stub.add_response(
            "list_objects_v2",
            {"Contents": [{"Key": "images/a.webp", "Size": 10, "ETag": '"etag-1"', "LastModified": modified}]},
            {"Bucket": "test-bucket", "Prefix": "images/", "MaxKeys": 1},
        )
        items = storage.list(prefix="images/", limit=1)
    assert items == [{"key": "images/a.webp", "size": 10, "etag": "etag-1", "last_modified": modified}]
    url = storage.presigned_get("images/a.webp", expires_seconds=60)
    assert "test-bucket/images/a.webp" in url
    assert "X-Amz-Signature=" in url


def test_missing_configuration_is_rejected() -> None:
    storage = ObjectStorage(config(s3_bucket="", s3_access_key="", s3_secret_key=""))
    assert not storage.configured
    with pytest.raises(ObjectStorageNotConfigured):
        storage.check_connection()


@pytest.mark.parametrize("key", ["", "../secret", "a/../secret", "a//b", "a\\b"])
def test_invalid_keys_are_rejected(key: str) -> None:
    storage = ObjectStorage(config(), client=client())
    with pytest.raises(ValueError):
        storage.delete(key)


def test_invalid_prefix_and_expiry_are_rejected() -> None:
    storage = ObjectStorage(config(), client=client())
    with pytest.raises(ValueError):
        storage.list(prefix="../secret")
    with pytest.raises(ValueError):
        storage.presigned_get("images/a.webp", expires_seconds=0)
