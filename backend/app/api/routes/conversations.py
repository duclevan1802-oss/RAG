# Các endpoint tạo hội thoại, lưu tin, tải lịch sử và xóa hội thoại.
from fastapi import APIRouter, Query
from pymongo.errors import PyMongoError

from app.api.routes.auth import CurrentOwnerId
from app.core.errors import ApiError
from app.repositories.conversations import (
    add_message,
    create_conversation,
    list_conversations,
    list_messages,
    list_message_page,
    delete_conversation,
)
from app.schemas.conversation import (
    ConversationCreate,
    ConversationStarted,
    ConversationResponse,
    MessageCreate,
    MessageResponse,
    MessagePage,
    ConversationDeleteResponse,
)


router = APIRouter(
    prefix="/api/conversations",
    tags=["conversations"],
)


def run_conversation_action(function, *args):
    try:
        return function(*args)

    except ValueError as error:
        raise ApiError(
            status_code=400,
            code="CONV_INVALID_REQUEST",
            detail=str(error),
        ) from error

    except LookupError as error:
        raise ApiError(
            status_code=404,
            code="CONV_NOT_FOUND",
            detail=str(error),
        ) from error

    except PyMongoError as error:
        raise ApiError(
            status_code=503,
            code="DB_MONGODB_UNAVAILABLE",
            detail="Không kết nối được MongoDB.",
        ) from error


@router.post(
    "",
    response_model=ConversationStarted,
    status_code=201,
)
def create(body: ConversationCreate, owner_id: CurrentOwnerId):
    return run_conversation_action(
        create_conversation,
        owner_id,
        body,
    )


@router.get(
    "",
    response_model=list[ConversationResponse],
)
def get_all(
    owner_id: CurrentOwnerId,
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=20, ge=1, le=100),
):
    return run_conversation_action(
        list_conversations,
        owner_id,
        skip,
        limit,
    )


@router.post(
    "/{conversation_id}/messages",
    response_model=MessageResponse,
    status_code=201,
)
def create_message(
    owner_id: CurrentOwnerId,
    conversation_id: str,
    body: MessageCreate,
):
    return run_conversation_action(
        add_message,
        owner_id,
        conversation_id,
        body,
    )


@router.get(
    "/{conversation_id}/messages",
    response_model=list[MessageResponse],
)
def get_messages(
    owner_id: CurrentOwnerId,
    conversation_id: str,
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=100, ge=1, le=200),
):
    return run_conversation_action(
        list_messages,
        owner_id,
        conversation_id,
        skip,
        limit,
    )


# Frontend lấy tin mới nhất lần đầu, sau đó dùng before_id để tải các trang cũ hơn.
@router.get("/{conversation_id}/messages/page", response_model=MessagePage)
def get_message_page(
    owner_id: CurrentOwnerId,
    conversation_id: str,
    before_id: str | None = Query(default=None, min_length=1, max_length=128),
    limit: int = Query(default=50, ge=1, le=100),
):
    return run_conversation_action(list_message_page, owner_id, conversation_id, before_id, limit)


@router.delete(
    "/{conversation_id}",
    response_model=ConversationDeleteResponse,
)
def delete(conversation_id: str, owner_id: CurrentOwnerId):
    return run_conversation_action(
        delete_conversation,
        owner_id,
        conversation_id,
    )
