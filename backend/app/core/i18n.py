# Cấu hình đa ngôn ngữ (i18n) phía backend bằng fastapi-babel.

from pathlib import Path
from typing import Any

from fastapi_babel import Babel, BabelConfigs
from starlette.requests import Request

APP_DIR = Path(__file__).resolve().parent.parent
TRANSLATIONS_DIR = APP_DIR / "translations"
SUPPORTED_LOCALES = ("vi", "en")
DEFAULT_LOCALE = "vi"

# Đặt BABEL_DEFAULT_LOCALE="code" để fastapi-babel luôn nạp file .mo cho cả "vi" và "en"
# thay vì bỏ qua bản dịch khi locale trùng default_locale (do msgid là mã lỗi như AUTH_UNAUTHORIZED).
babel_configs = BabelConfigs(
    ROOT_DIR=APP_DIR / "main.py",
    BABEL_DEFAULT_LOCALE="code",
    BABEL_TRANSLATION_DIRECTORY=str(TRANSLATIONS_DIR),
    BABEL_DOMAIN="messages",
)

babel = Babel(configs=babel_configs)


def parse_accept_language(header_value: str | None) -> str:
    """Đọc header Accept-Language và chọn locale được hỗ trợ (vi hoặc en)."""
    if not header_value:
        return DEFAULT_LOCALE

    for part in header_value.split(","):
        lang = part.split(";")[0].strip().lower()
        if not lang:
            continue
        primary = lang.split("-")[0]
        if primary in SUPPORTED_LOCALES:
            return primary

    return DEFAULT_LOCALE


def select_locale(request: Request) -> str:
    return parse_accept_language(request.headers.get("accept-language"))


def translate_error(
    code: str | None,
    default_detail: str,
    *,
    params: dict[str, Any] | None = None,
    locale: str | None = None,
) -> str:
    """Dịch thông báo lỗi theo mã lỗi bằng fastapi-babel (hỗ trợ cả request thường và streaming)."""
    translator = babel
    if locale is not None:
        translator = Babel(configs=babel_configs)
        translator.locale = locale if locale in SUPPORTED_LOCALES else DEFAULT_LOCALE

    message = default_detail
    if code:
        try:
            translated = translator.gettext(code)
            if translated and translated != code:
                message = translated
        except Exception:
            message = default_detail

    if params:
        try:
            return message.format(**params)
        except (KeyError, ValueError):
            return message
    return message
