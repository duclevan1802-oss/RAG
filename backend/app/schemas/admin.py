# Schema request/response cho các endpoint quản trị (Admin RBAC).

from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.schemas.user import UserResponse


class AdminUserListResponse(BaseModel):
    total: int
    users: list[UserResponse]


class UpdateUserStatusRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    is_active: bool


class UpdateUserRoleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "admin"]


class AdminStatsResponse(BaseModel):
    total_users: int
    active_users: int
    admin_users: int
    total_documents: int
    total_conversations: int
