from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles

from app.branding import replace_name
from app.bootstrap import bootstrap
from app.config import settings
from app.errors import register_error_handlers
from app.services.object_storage import object_storage
from app.routers import analytics, auth, media, public
from app.routers.admin import calendar as admin_calendar
from app.routers.admin import settings as admin_settings
from app.routers.admin import songs as admin_songs
from app.routers.admin import sync as admin_sync
from app.routers.admin import users as admin_users
from app.storage import paths

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
        datefmt="%H:%M:%S",
    )
    app.state.builtin = bootstrap()

    from app.services import calendar_sync, preview_job

    preview_job.recover()
    calendar_sync.migrate_ai_config()
    calendar_sync.start_scheduler()
    yield

_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Permissions-Policy": "geolocation=(), microphone=(), camera=(), payment=()",
    "Content-Security-Policy": (
        "default-src 'self'; "
        "script-src 'self' 'unsafe-inline'; "
        "style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data: blob:; "
        "font-src 'self' data:; "
        "connect-src 'self'; "
        "object-src 'none'; "
        "base-uri 'self'; "
        "form-action 'self'; "
        "frame-ancestors 'none'"
    ),
}


def _security_headers() -> dict[str, str]:
    headers = dict(_SECURITY_HEADERS)
    if object_storage.configured:
        parts = urlsplit(object_storage.config.s3_endpoint)
        if parts.scheme in {"http", "https"} and parts.netloc:
            origin = f"{parts.scheme}://{parts.netloc}"
            headers["Content-Security-Policy"] = headers["Content-Security-Policy"].replace(
                "img-src 'self' data: blob:;",
                f"img-src 'self' data: blob: {origin};",
            )
    return headers


def create_app() -> FastAPI:
    app = FastAPI(
        title=replace_name("$name的歌单 API"),
        version="0.1.0",
        lifespan=lifespan,
        docs_url="/api/docs" if settings.enable_docs else None,
        openapi_url="/api/openapi.json" if settings.enable_docs else None,
        redoc_url=None,
    )

    register_error_handlers(app)

    app.add_middleware(GZipMiddleware, minimum_size=500, compresslevel=6)

    security_headers = _security_headers()

    @app.middleware("http")
    async def _add_security_headers(request: Request, call_next):
        response = await call_next(request)
        for header, value in security_headers.items():
            response.headers.setdefault(header, value)
        return response

    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.cors_origins,
            allow_credentials=False,
            allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
            allow_headers=["Authorization", "Content-Type"],
        )
        logger.warning(
            "开发模式 CORS 已开启（%s）——仅供 npm run dev 使用，"
            "正式运行请清空 SONGLIST_DEV_CORS_ORIGINS。",
            ", ".join(settings.cors_origins),
        )

    if not settings.enable_docs:
        logger.info("接口文档已关闭（需要时设 SONGLIST_ENABLE_DOCS=1）")

    app.include_router(public.router)
    app.include_router(auth.router)
    app.include_router(media.router)
    app.include_router(analytics.router)
    app.include_router(admin_songs.router)
    app.include_router(admin_users.router)
    app.include_router(admin_sync.router)
    app.include_router(admin_settings.router)
    app.include_router(admin_calendar.router)

    _mount_frontend(app)
    return app

class _FrontendStaticFiles(StaticFiles):
    def file_response(self, full_path, stat_result, scope, status_code=200):
        response = super().file_response(full_path, stat_result, scope, status_code)
        path = scope.get("path", "")
        if "/_next/static/" in path:
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        elif path.endswith(".html") or "." not in path.rsplit("/", 1)[-1]:
            response.headers["Cache-Control"] = "no-cache"
        return response


def _mount_frontend(app: FastAPI) -> None:
    out = paths.frontend_out()
    if not out.is_dir():
        logger.warning(
            "前端产物目录不存在（%s），只提供 API。"
            "开发时请另开 `npm run dev`；生产请先执行 `npm run build`。",
            out,
        )
        return

    app.mount("/", _FrontendStaticFiles(directory=out, html=True), name="frontend")
    logger.info("已挂载前端：%s", out)

app = create_app()
