from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="SONGLIST_",
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    host: str = "127.0.0.1"
    dev_cors_origins: str = ""

    upstream_mode: Literal["live", "fixture"] = "live"
    upstream_endpoint: str = "https://api.starlwr.com/songlist/getView"
    upstream_host: str = ""
    upstream_uid: str = ""
    upstream_timeout: float = 15.0
    upstream_max_pages: int = 200

    enable_docs: bool = False

    login_max_attempts: int = 5
    login_window_minutes: int = 5

    snapshot_ttl_minutes: int = 15

    bilibili_timeout: float = 15.0
    bilibili_cache_ttl_minutes: int = 1440

    s3_endpoint: str = Field(default="", validation_alias="S3_ENDPOINT")
    s3_region: str = Field(default="us-east-1", validation_alias="S3_REGION")
    s3_bucket: str = Field(default="", validation_alias="S3_BUCKET")
    s3_force_path_style: bool = Field(default=True, validation_alias="S3_FORCE_PATH_STYLE")
    s3_access_key: str = Field(default="", validation_alias="S3_ACCESS_KEY")
    s3_secret_key: str = Field(default="", validation_alias="S3_SECRET_KEY")

    @field_validator("upstream_uid")
    @classmethod
    def _uid_must_be_digits(cls, value: str) -> str:
        cleaned = value.strip()
        if cleaned and not cleaned.isdigit():
            raise ValueError(
                "upstream_uid 必须为空或全是数字，并以字符串形式提供"
                "（传 JSON number 会让上游返回乱码错误）"
            )
        return cleaned

    @field_validator("upstream_host")
    @classmethod
    def _host_must_be_bare(cls, value: str) -> str:
        cleaned = value.strip().rstrip("/")
        if "//" in cleaned or "/" in cleaned:
            raise ValueError("upstream_host 必须是裸域名，不能带 scheme 或路径")
        return cleaned

    @property
    def cors_origins(self) -> list[str]:
        return [o.strip() for o in self.dev_cors_origins.split(",") if o.strip()]

    @property
    def upstream_uid_int(self) -> int:
        return int(self.upstream_uid)

@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()

settings = get_settings()
