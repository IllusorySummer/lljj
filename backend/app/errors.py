from __future__ import annotations

import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

logger = logging.getLogger(__name__)


class AppError(Exception):
    status_code = 400
    code = "bad_request"
    default_message = "请求有误"

    def __init__(self, message: str | None = None, *, detail: object = None) -> None:
        super().__init__(message or self.default_message)
        self.message = message or self.default_message
        self.detail = detail

class Unauthorized(AppError):
    status_code = 401
    code = "unauthorized"
    default_message = "密钥无效或已过期"

class Forbidden(AppError):
    status_code = 403
    code = "forbidden"
    default_message = "没有权限执行此操作"

class Invalid(AppError):
    status_code = 400
    code = "invalid"
    default_message = "请求内容不合法"

class NotFound(AppError):
    status_code = 404
    code = "not_found"
    default_message = "资源不存在"

class Conflict(AppError):
    status_code = 409
    code = "conflict"
    default_message = "数据已被他人修改，请刷新后重试"

class StaleSnapshot(AppError):
    status_code = 409
    code = "snapshot_stale"
    default_message = "上游数据已变化，请重新抓取预览"

class RateLimited(AppError):
    status_code = 429
    code = "rate_limited"
    default_message = "尝试过于频繁，请稍后再试"

class UpstreamUnavailable(AppError):
    status_code = 502
    code = "upstream_unavailable"
    default_message = "上游接口不可用，本地歌单不受影响"

def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError) -> JSONResponse:
        if exc.status_code >= 500:
            logger.error("%s: %s (%s)", exc.code, exc.message, exc.detail)
        return JSONResponse(
            status_code=exc.status_code,
            content={"code": exc.code, "message": exc.message},
        )

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        first = exc.errors()[0] if exc.errors() else {}
        field = ".".join(str(p) for p in first.get("loc", ())[1:]) or "请求体"
        return JSONResponse(
            status_code=422,
            content={"code": "invalid_request", "message": f"{field} 不合法"},
        )

    @app.exception_handler(Exception)
    async def _unhandled(_: Request, exc: Exception) -> JSONResponse:
        logger.exception("未处理的异常: %s", exc)
        return JSONResponse(
            status_code=500,
            content={"code": "internal_error", "message": "服务器内部错误"},
        )
