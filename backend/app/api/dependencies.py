# Các FastAPI dependency dùng chung cho xác thực (Authentication) và phân quyền (RBAC).

from typing import Annotated

from bson import ObjectId
from fastapi import Cookie, Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt.exceptions import InvalidTokenError
from pymongo.errors import PyMongoError

from app.core.errors import ApiError
from app.core.security import read_access_token
from app.repositories.user import find_user_by_id
from app.schemas.user import UserResponse

bearer_scheme = HTTPBearer(auto_error=False)


def get_current_user(
    access_token: str | None = Cookie(default=None),
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> UserResponse:
    """Xác thực người dùng từ HttpOnly cookie access_token (hoặc Bearer header) và đối chiếu DB."""
    unauthorized = ApiError(
        status_code=401,
        code="AUTH_UNAUTHORIZED",
        detail="Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.",
        headers={"WWW-Authenticate": "Bearer"},
    )

    token = access_token or (credentials.credentials if credentials else None)
    if not token:
        raise unauthorized

    try:
        user_id = read_access_token(token)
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

    if user is None or not user.get("is_active", False):
        raise unauthorized

    return UserResponse(id=str(user["_id"]), **user)


def get_current_owner_id(user: UserResponse = Depends(get_current_user)) -> ObjectId:
    return ObjectId(user.id)


def require_roles(*allowed_roles: str):
    allowed = frozenset(allowed_roles)

    def verify_role(user: UserResponse = Depends(get_current_user)) -> UserResponse:
        if user.role not in allowed:
            raise ApiError(
                status_code=403,
                code="AUTH_FORBIDDEN",
                detail="Bạn không có quyền thực hiện thao tác này.",
            )
        return user

    return verify_role


CurrentUser = Annotated[UserResponse, Depends(get_current_user)]
CurrentOwnerId = Annotated[ObjectId, Depends(get_current_owner_id)]
CurrentAdmin = Annotated[UserResponse, Depends(require_roles("admin"))]
