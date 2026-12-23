
import asyncio
from collections.abc import AsyncIterator
import json

from bson import ObjectId
from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse
from pymongo.errors import PyMongoError
from starlette.concurrency import run_in_threadpool

from app.api.dependencies import CurrentAdmin, require_roles
from app.core.config import settings
from app.core.errors import ApiError
from app.core.observability import is_langfuse_enabled
from app.repositories.ragas_eval_logs import compute_ragas_eval_summary, list_ragas_eval_logs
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
from app.schemas.ragas_eval import (
    RagasEvalConfigInfo,
    RagasEvalDashboardResponse,
)
from app.schemas.user import UserResponse
from app.services.ragas_realtime import is_ragas_configured
from app.workers.ragas_eval import subscribe_ragas_events, unsubscribe_ragas_events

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


@router.get("/ragas-evals", response_model=RagasEvalDashboardResponse)
async def get_admin_ragas_evals(
    limit: int = Query(default=30, ge=1, le=100),
) -> RagasEvalDashboardResponse:
    try:
        items = await run_in_threadpool(list_ragas_eval_logs, limit)
    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="DB_MONGODB_UNAVAILABLE",
            detail="Không thể tải dữ liệu đánh giá RAGAS. Vui lòng thử lại.",
        )

    return RagasEvalDashboardResponse(
        config=RagasEvalConfigInfo(
            langfuse_enabled=is_langfuse_enabled(),
            langfuse_base_url=settings.langfuse_base_url,
            ragas_configured=is_ragas_configured(),
            ragas_model=settings.ragas_model,
            sample_rate=settings.ragas_realtime_sample_rate,
        ),
        summary=compute_ragas_eval_summary(items),
        items=items,
    )


@router.get("/ragas-evals/stream")
async def stream_admin_ragas_evals(request: Request) -> StreamingResponse:
    """SSE đẩy kết quả chấm RAGAS Realtime lên trang Admin ngay khi worker hoàn tất."""
    subscriber = subscribe_ragas_events()

    async def event_generator() -> AsyncIterator[str]:
        try:
            yield "event: connected\ndata: {}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    payload = await asyncio.wait_for(subscriber.get(), timeout=20.0)
                    if payload is None:
                        break
                    yield f"event: eval\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            unsubscribe_ragas_events(subscriber)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
