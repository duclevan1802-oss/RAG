
from bson import ObjectId
from fastapi import APIRouter, Depends, Query
from pymongo.errors import PyMongoError

from app.api.dependencies import CurrentAdmin, require_roles
from app.core.errors import ApiError
from app.repositories.user import (
    get_system_stats,
    list_users,
    update_user_active,
    update_user_role,
)
from app.schemas.admin import (
    AdminStatsResponse,
    AdminUserListResponse,
    UpdateUserRoleRequest,
    UpdateUserStatusRequest,
)
from app.schemas.user import UserResponse

router = APIRouter(
    prefix="/api/admin",
    tags=["admin"],
    dependencies=[Depends(require_roles("admin"))],
)


@router.get("/stats", response_model=AdminStatsResponse)
def get_admin_stats() -> AdminStatsResponse:
    try:
        return AdminStatsResponse(**get_system_stats())
    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="DB_MONGODB_UNAVAILABLE",
            detail="Không thể tải thống kê hệ thống. Vui lòng thử lại.",
        )


@router.get("/users", response_model=AdminUserListResponse)
def get_admin_users(
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=20, ge=1, le=100),
    search: str | None = Query(default=None, max_length=100),
) -> AdminUserListResponse:
    try:
        records, total = list_users(skip=skip, limit=limit, search=search)
    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="DB_MONGODB_UNAVAILABLE",
            detail="Không thể tải danh sách người dùng. Vui lòng thử lại.",
        )

    users = [UserResponse(id=str(record["_id"]), **record) for record in records]
    return AdminUserListResponse(total=total, users=users)


@router.patch("/users/{user_id}/status", response_model=UserResponse)
def set_user_status(
    user_id: str,
    body: UpdateUserStatusRequest,
    admin: CurrentAdmin,
) -> UserResponse:
    if not ObjectId.is_valid(user_id):
        raise ApiError(400, "ADMIN_INVALID_USER_ID", "ID người dùng không hợp lệ.")

    if user_id == admin.id and not body.is_active:
        raise ApiError(
            400,
            "ADMIN_SELF_ACTION_FORBIDDEN",
            "Không thể tự khóa tài khoản quản trị của chính bạn.",
        )

    try:
        updated = update_user_active(user_id, body.is_active)
    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="DB_MONGODB_UNAVAILABLE",
            detail="Không thể cập nhật trạng thái tài khoản.",
        )

    if updated is None:
        raise ApiError(404, "ADMIN_USER_NOT_FOUND", "Không tìm thấy người dùng.")

    return UserResponse(id=str(updated["_id"]), **updated)


@router.patch("/users/{user_id}/role", response_model=UserResponse)
def set_user_role(
    user_id: str,
    body: UpdateUserRoleRequest,
    admin: CurrentAdmin,
) -> UserResponse:
    if not ObjectId.is_valid(user_id):
        raise ApiError(400, "ADMIN_INVALID_USER_ID", "ID người dùng không hợp lệ.")

    if user_id == admin.id and body.role != "admin":
        raise ApiError(
            400,
            "ADMIN_SELF_ACTION_FORBIDDEN",
            "Không thể tự hạ quyền tài khoản quản trị của chính bạn.",
        )

    try:
        updated = update_user_role(user_id, body.role)
    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="DB_MONGODB_UNAVAILABLE",
            detail="Không thể cập nhật vai trò tài khoản.",
        )

    if updated is None:
        raise ApiError(404, "ADMIN_USER_NOT_FOUND", "Không tìm thấy người dùng.")

    return UserResponse(id=str(updated["_id"]), **updated)
