from fastapi import FastAPI, Request, Response
from fastapi.exception_handlers import http_exception_handler
from fastapi_babel import BabelConfigs, BabelMiddleware, _
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.config import BACKEND_DIR


def setup_i18n(app: FastAPI) -> None:
    app.add_middleware(
        BabelMiddleware,
        babel_configs=BabelConfigs(
            ROOT_DIR=__file__,
            BABEL_DEFAULT_LOCALE="vi",
            BABEL_TRANSLATION_DIRECTORY=str(BACKEND_DIR / "locales"),
        ),
    )

    @app.exception_handler(StarletteHTTPException)
    async def translate_http_error(
        request: Request,
        error: StarletteHTTPException,
    ) -> Response:
        if isinstance(error.detail, str):
            error = StarletteHTTPException(
                status_code=error.status_code,
                detail=_(error.detail),
                headers=error.headers,
            )

        response = await http_exception_handler(request, error)
        response.headers.add_vary_header("Accept-Language")
        return response