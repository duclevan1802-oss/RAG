# Định nghĩa lỗi API chuẩn hóa kèm mã lỗi ổn định để frontend đa ngôn ngữ hóa.

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.core.i18n import select_locale, translate_error

logger = logging.getLogger(__name__)


class ApiError(Exception):
    def __init__(
        self,
        status_code: int,
        code: str,
        detail: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.code = code
        self.detail = detail
        self.params = params
        self.headers = headers


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
        locale = select_locale(request)
        detail = translate_error(
            exc.code,
            exc.detail,
            params=exc.params,
            locale=locale,
        )
        content: dict[str, Any] = {
            "code": exc.code,
            "detail": detail,
        }
        if exc.params:
            content["params"] = exc.params
        return JSONResponse(
            status_code=exc.status_code,
            content=content,
            headers=exc.headers,
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        request: Request,
        exc: RequestValidationError,
    ):
        if request.url.path not in {"/api/register", "/api/login"}:
            return await request_validation_exception_handler(request, exc)

        errors = [
            {"loc": error["loc"], "msg": error["msg"], "type": error["type"]}
            for error in exc.errors()
        ]
        return JSONResponse(
            status_code=422,
            content={"code": "VALIDATION_ERROR", "detail": errors},
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(
        request: Request,
        exc: Exception,
    ) -> JSONResponse:
        # Bắt lỗi không lường trước bên trong middleware stack để giữ header CORS và không lộ stack trace ra client.
        logger.exception("Unhandled error on %s %s", request.method, request.url.path, exc_info=exc)
        locale = select_locale(request)
        return JSONResponse(
            status_code=500,
            content={
                "code": "INTERNAL_SERVER_ERROR",
                "detail": translate_error(
                    "INTERNAL_SERVER_ERROR",
                    "Hệ thống gặp lỗi nội bộ. Vui lòng thử lại sau.",
                    locale=locale,
                ),
            },
        )
