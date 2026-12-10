from typing import Annotated

from bson import ObjectId
from fastapi import APIRouter, Cookie, Depends, Response
from pymongo.errors import PyMongoError, DuplicateKeyError
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt.exceptions import InvalidTokenError
from datetime import datetime, timezone

from app.core.errors import ApiError
from app.core.security import create_access_token, hash_password, verify_password, read_access_token
from app.repositories.user import create_user, find_user_by_email, find_user_by_username,revoke_refresh_session, find_user_by_id, create_refresh_session, rotate_refresh_session
from app.schemas.user import TokenResponse, UserBase, UserLogin, UserResponse
from app.core.constants import REFRESH_SESSION_LIFETIME
from app.core.config import settings

router = APIRouter(prefix="/api", tags=["auth"])
DUMMY_PASSWORD_HASH = hash_password("vit-ai-login-placeholder")
bearer_scheme = HTTPBearer(auto_error=False)
def set_refresh_cookie(response: Response, token: str, max_age: int)-> None:
    response.set_cookie(
        key = "refresh_token",
        value = token,
        httponly = True,
        secure = settings.refresh_cookie_secure,
        samesite = "lax",
        path = "/api",
        max_age = max_age
    )

@router.post("/register", response_model=UserResponse, status_code=201)
def register_user(body: UserBase) -> UserResponse:
    try:
        user = create_user(body)
    except DuplicateKeyError as e:
        key_pattern = (e.details or {}).get("keyPattern", {})
        if "username" in key_pattern:
            raise ApiError(
                status_code=409,
                code="AUTH_USERNAME_EXISTS",
                detail="Tên người dùng đã tồn tại.",
            )
        elif "email" in key_pattern:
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

@router.post("/login", response_model=TokenResponse)
def login_user(body: UserLogin, response: Response) -> TokenResponse:
    identifier = body.username_or_email

    try:
        if "@" in identifier:
            user = find_user_by_email(identifier)
        else:
            user = find_user_by_username(identifier)
    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="DB_MONGODB_UNAVAILABLE",
            detail="Không thể kết nối đến cơ sở dữ liệu, vui lòng thử lại sau.",
        )

    stored_hashed = user.get("hashed_password") if user else DUMMY_PASSWORD_HASH
    password_ok = verify_password(body.password, stored_hashed)

    if user is None or not password_ok or not user["is_active"]:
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

    set_refresh_cookie(
        response,
        refresh_token,
        int(REFRESH_SESSION_LIFETIME.total_seconds())
    )
    return TokenResponse(access_token=access_token)

def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> UserResponse:
    unauthorized = ApiError(
        status_code=401,
        code="AUTH_UNAUTHORIZED",
        detail="Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.",
        headers={"WWW-Authenticate": "Bearer"},
    )

    if credentials is None:
        raise unauthorized

    try:
        user_id = read_access_token(credentials.credentials)
    except InvalidTokenError:
        raise unauthorized

    try:
        user = find_user_by_id(user_id)
    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="DB_MONGODB_UNAVAILABLE",
            detail="Không thể kết nối cơ sở dữ liệu. Vui lòng thử lại.",
        )

    if user is None or not user["is_active"]:
        raise unauthorized

    return UserResponse(id=str(user["_id"]), **user)


def get_current_owner_id(user: UserResponse = Depends(get_current_user)) -> ObjectId:
    return ObjectId(user.id)


CurrentOwnerId = Annotated[ObjectId, Depends(get_current_owner_id)]


@router.get("/me", response_model=UserResponse)
def get_me(user: UserResponse = Depends(get_current_user)) -> UserResponse:
    return user

@router.post("/refresh", response_model=TokenResponse)
def refresh_access_token(
    response: Response,
    refresh_token: str | None = Cookie(default=None),
) -> TokenResponse:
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
    set_refresh_cookie(
        response, 
        new_refresh_token, 
        max(0, int(remaining.total_seconds())))

    return TokenResponse(access_token=create_access_token(str(user_id)))

@router.post("/logout", status_code=204)
def logout_user(refresh_token: str | None = Cookie(default=None)) -> Response:
    if refresh_token:
        try:
            revoke_refresh_session(refresh_token)
        except PyMongoError:
            raise ApiError(
                status_code=503,
                code="AUTH_LOGOUT_FAILED",
                detail="Không thể đăng xuất lúc này. Vui lòng thử lại.",
            )

    response = Response(status_code=204)
    response.delete_cookie(
        key="refresh_token",
        path="/api",
        httponly=True,
        secure=settings.refresh_cookie_secure,
        samesite="lax",
    )
    return response

