from __future__ import annotations

import threading
from typing import Any

import boto3
from botocore.config import Config as BotoConfig

from app.config import Settings, settings


class ObjectStorageNotConfigured(RuntimeError):
    pass


class ObjectStorage:
    def __init__(self, config: Settings | None = None, client: Any | None = None) -> None:
        self.config = config or settings
        self._client = client
        self._lock = threading.Lock()

    @property
    def configured(self) -> bool:
        return all(
            (
                self.config.s3_endpoint.strip(),
                self.config.s3_region.strip(),
                self.config.s3_bucket.strip(),
                self.config.s3_access_key.strip(),
                self.config.s3_secret_key.strip(),
            )
        )

    def _get_client(self):
        if not self.configured:
            raise ObjectStorageNotConfigured(
                "对象存储未配置，请设置 S3_ENDPOINT、S3_REGION、S3_BUCKET、S3_ACCESS_KEY、S3_SECRET_KEY"
            )
        if self._client is None:
            with self._lock:
                if self._client is None:
                    self._client = boto3.client(
                        "s3",
                        endpoint_url=self.config.s3_endpoint.rstrip("/"),
                        region_name=self.config.s3_region,
                        aws_access_key_id=self.config.s3_access_key,
                        aws_secret_access_key=self.config.s3_secret_key,
                        config=BotoConfig(
                            signature_version="s3v4",
                            s3={
                                "addressing_style": "path"
                                if self.config.s3_force_path_style
                                else "auto"
                            },
                        ),
                    )
        return self._client

    @staticmethod
    def _key(key: str) -> str:
        cleaned = key.strip().lstrip("/")
        if (
            not cleaned
            or "\\" in cleaned
            or any(part in {"", ".", ".."} for part in cleaned.split("/"))
        ):
            raise ValueError("对象键必须是非空相对路径，且不能包含空段、点段或反斜杠")
        return cleaned

    @staticmethod
    def _prefix(prefix: str) -> str:
        cleaned = prefix.strip().lstrip("/")
        if "\\" in cleaned or any(part in {".", ".."} for part in cleaned.split("/")):
            raise ValueError("对象前缀不能包含点段或反斜杠")
        return cleaned

    def check_connection(self) -> dict[str, Any]:
        self._get_client().head_bucket(Bucket=self.config.s3_bucket)
        return {
            "ok": True,
            "endpoint": self.config.s3_endpoint,
            "region": self.config.s3_region,
            "bucket": self.config.s3_bucket,
            "force_path_style": self.config.s3_force_path_style,
        }

    def put_bytes(
        self,
        key: str,
        data: bytes,
        *,
        content_type: str | None = None,
        cache_control: str | None = None,
    ) -> dict[str, Any]:
        key = self._key(key)
        params: dict[str, Any] = {
            "Bucket": self.config.s3_bucket,
            "Key": key,
            "Body": data,
        }
        if content_type:
            params["ContentType"] = content_type
        if cache_control:
            params["CacheControl"] = cache_control
        response = self._get_client().put_object(**params)
        return {
            "key": key,
            "size": len(data),
            "etag": str(response.get("ETag") or "").strip('"'),
        }

    def get_bytes(self, key: str) -> bytes:
        response = self._get_client().get_object(
            Bucket=self.config.s3_bucket, Key=self._key(key)
        )
        body = response["Body"]
        try:
            return body.read()
        finally:
            body.close()

    def head(self, key: str) -> dict[str, Any]:
        key = self._key(key)
        response = self._get_client().head_object(
            Bucket=self.config.s3_bucket, Key=key
        )
        return {
            "key": key,
            "size": response.get("ContentLength", 0),
            "content_type": response.get("ContentType", ""),
            "etag": str(response.get("ETag") or "").strip('"'),
            "last_modified": response.get("LastModified"),
        }

    def delete(self, key: str) -> None:
        self._get_client().delete_object(
            Bucket=self.config.s3_bucket, Key=self._key(key)
        )

    def list(self, *, prefix: str = "", limit: int = 1000) -> list[dict[str, Any]]:
        prefix = self._prefix(prefix)
        limit = min(max(int(limit), 1), 1000)
        response = self._get_client().list_objects_v2(
            Bucket=self.config.s3_bucket, Prefix=prefix, MaxKeys=limit
        )
        return [
            {
                "key": item["Key"],
                "size": item.get("Size", 0),
                "etag": str(item.get("ETag") or "").strip('"'),
                "last_modified": item.get("LastModified"),
            }
            for item in response.get("Contents", [])
        ]

    def presigned_get(self, key: str, *, expires_seconds: int = 3600) -> str:
        key = self._key(key)
        if not 1 <= expires_seconds <= 604800:
            raise ValueError("预签名链接有效期必须在 1 到 604800 秒之间")
        return self._get_client().generate_presigned_url(
            "get_object",
            Params={"Bucket": self.config.s3_bucket, "Key": key},
            ExpiresIn=expires_seconds,
        )


object_storage = ObjectStorage()
