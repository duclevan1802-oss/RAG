from datetime import datetime, timezone

from fastapi import APIRouter, Cookie, Response
from pymongo.errors import DuplicateKeyError, PyMongoError

from app.api.dependencies import CurrentUser
from app.core.config import settings
from app.core.constants import ACCESS_SESSION_LIFETIME, REFRESH_SESSION_LIFETIME
from app.core.errors import ApiError
from app.core.security import create_access_token, hash_password, verify_password
from app.repositories.user import (
    create_refresh_session,
    create_user,
    find_user_by_email,
    revoke_refresh_session,
    rotate_refresh_session,
)
from app.schemas.user import UserBase, UserLogin, UserResponse

router = APIRouter(prefix="/api", tags=["auth"])

def _auth_cookie_options() -> dict:
    return {
        "httponly": True,
        "secure": settings.refresh_cookie_secure,
        "samesite": "lax",
        "path": "/api",
    }


def set_auth_cookies(
    response: Response,
    access_token: str,
    refresh_token: str,
    refresh_max_age: int,
) -> None:
    options = _auth_cookie_options()
    cookies = (
        ("access_token", access_token, int(ACCESS_SESSION_LIFETIME.total_seconds())),
        ("refresh_token", refresh_token, refresh_max_age),
    )
    for key, value, max_age in cookies:
        response.set_cookie(key=key, value=value, max_age=max_age, **options)


def clear_auth_cookies(response: Response) -> None:
    options = _auth_cookie_options()
    for key in ("access_token", "refresh_token"):
        response.delete_cookie(key=key, **options)
        

@router.post("/register", response_model=UserResponse, status_code=201)
def register_user(body: UserBase) -> UserResponse:
    try:
        user = create_user(body)
    except DuplicateKeyError as e:
        key_pattern = (e.details or {}).get("keyPattern", {})
        if "email" in key_pattern:
            raise ApiError(
                status_code=409,
                code="AUTH_EMAIL_EXISTS",
                detail="Email đã tồn tại.",
            )
        raise ApiError(
            status_code=409,
            code="AUTH_ACCOUNT_EXISTS",
            detail="Thông tin tài khoản đã tồn tại.",
        )
    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="AUTH_REGISTER_FAILED",
            detail="Không lưu tài khoản được, vui lòng thử lại sau.",
        )
    return UserResponse.model_validate(user.model_dump(exclude={"hashed_password"}))

@router.post("/login", response_model=UserResponse)
def login_user(body: UserLogin, response: Response) -> UserResponse:
    try:
        user = find_user_by_email(str(body.email))
    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="DB_MONGODB_UNAVAILABLE",
            detail="Không thể kết nối đến cơ sở dữ liệu, vui lòng thử lại sau.",
        )

    if (
        user is None
        or not verify_password(body.password, user["hashed_password"])
        or not user.get("is_active", False)
    ):
        raise ApiError(
            status_code=401,
            code="AUTH_INVALID_CREDENTIALS",
            detail="Thông tin đăng nhập không hợp lệ.",
        )

    access_token = create_access_token(str(user["_id"]))

    try:
        refresh_token = create_refresh_session(user["_id"])
    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="AUTH_SESSION_SAVE_FAILED",
            detail="Không thể lưu phiên đăng nhập. Vui lòng thử lại.",
        )

    set_auth_cookies(
        response,
        access_token=access_token,
        refresh_token=refresh_token,
        refresh_max_age=int(REFRESH_SESSION_LIFETIME.total_seconds()),
    )
    return UserResponse(id=str(user["_id"]), **user)


@router.get("/me", response_model=UserResponse)
def get_me(user: CurrentUser) -> UserResponse:
    return user


@router.post("/refresh", status_code=204)
def refresh_access_token(
    response: Response,
    refresh_token: str | None = Cookie(default=None),
) -> None:
    if not refresh_token:
        raise ApiError(
            status_code=401,
            code="AUTH_REFRESH_REQUIRED",
            detail="Vui lòng đăng nhập lại.",
        )

    try:
        session = rotate_refresh_session(refresh_token)
    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="AUTH_SESSION_CHECK_FAILED",
            detail="Không thể kiểm tra phiên đăng nhập. Vui lòng thử lại.",
        )

    if session is None:
        raise ApiError(
            status_code=401,
            code="AUTH_SESSION_EXPIRED",
            detail="Phiên đăng nhập đã hết hiệu lực.",
        )

    user_id, new_refresh_token, expires_at = session
    remaining = expires_at - datetime.now(timezone.utc)
    set_auth_cookies(
        response,
        access_token=create_access_token(str(user_id)),
        refresh_token=new_refresh_token,
        refresh_max_age=max(0, int(remaining.total_seconds())),
    )


@router.post("/logout", status_code=204)
def logout_user(
    response: Response,
    refresh_token: str | None = Cookie(default=None),
) -> None:
    if refresh_token:
        try:
            revoke_refresh_session(refresh_token)
        except PyMongoError:
            raise ApiError(
                status_code=503,
                code="AUTH_LOGOUT_FAILED",
                detail="Không thể đăng xuất lúc này. Vui lòng thử lại.",
            )

    clear_auth_cookies(response)

