# Các endpoint hỏi Groq trực tiếp, tra cứu RAG và trả lời RAG theo từng sự kiện.
import logging
from collections.abc import AsyncIterator
from contextlib import aclosing

from bson import ObjectId
from chromadb.errors import ChromaError
from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from groq import APIError, APITimeoutError, RateLimitError
from pymongo.errors import PyMongoError
from starlette.concurrency import run_in_threadpool

from app.api.dependencies import CurrentOwnerId
from app.core.errors import ApiError
from app.core.i18n import select_locale, translate_error
from app.repositories.conversations import add_message, create_conversation, list_recent_messages_for_llm
from app.schemas.chat import (
    RagStreamEvent,
    RagStreamRequest,
)
from app.schemas.conversation import ConversationCreate, MessageCreate, MessageResponse
from app.schemas.retrieval import RetrievedChunk
from app.services.groq_chat import GroqResponseError, stream_groq
from app.services.rag import (
    build_general_prompt,
    build_rag_prompt,
    build_retrieval_query,
    is_casual_message,
)
from app.services.retrieval import search_document_chunks

router = APIRouter(prefix="/api", tags=["chat"])
logger = logging.getLogger(__name__)

@router.post("/chat/rag/stream")
async def chat_with_documents_stream(
    body: RagStreamRequest, request: Request, owner_id: CurrentOwnerId,
) -> StreamingResponse:
    title = None

    try:
        # Nếu không có conversation_id, tạo một conversation mới để lưu câu hỏi.
        if body.conversation_id is None:
            started = await run_in_threadpool(
                create_conversation, owner_id, ConversationCreate(content=body.question)
            )
            question = started.message
            title = started.conversation.title
        else:
            question = await run_in_threadpool(
                add_message,
                owner_id,
                body.conversation_id,
                MessageCreate(role="user", content=body.question),
            )
    except ValueError as error:
        raise ApiError(400, "CONV_INVALID_REQUEST", str(error)) from error
    except LookupError as error:
        raise ApiError(404, "CONV_NOT_FOUND", str(error)) from error
    except PyMongoError as error:
        raise ApiError(503, "DB_MONGODB_UNAVAILABLE", "Không kết nối được MongoDB.") from error
    
    async def generate() -> AsyncIterator[str]:
        # Trả ID ngay sau khi lưu để giao diện nhận được cả khi RAG hoặc Groq gặp lỗi.
        yield RagStreamEvent(
            type="started",
            conversation_id=question.conversation_id,
            user_message_id=question.id,
            title=title,
        ).model_dump_json(exclude_none=True) + "\n"
        async with aclosing(stream_chat_answer(owner_id, question, request)) as events:
            async for event in events:
                yield event.model_dump_json(exclude_none=True) + "\n"

    return StreamingResponse(
        generate(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def stream_chat_answer(
    owner_id: ObjectId, question: MessageResponse, request: Request,
) -> AsyncIterator[RagStreamEvent]:
    locale = select_locale(request)
    conversation_id = question.conversation_id
    chunks: list[RetrievedChunk] = []
    try:
        history = await run_in_threadpool(
            list_recent_messages_for_llm, owner_id, conversation_id, question.id,
        )
        if not is_casual_message(question.content):
            search_query = build_retrieval_query(question.content, history)
            chunks = await run_in_threadpool(
                search_document_chunks, search_query, owner_id, 3,
            )
    except (ChromaError, LookupError, PyMongoError, ValueError):
        logger.exception("Could not prepare RAG context for %s", conversation_id)
        yield RagStreamEvent(
            type="error",
            error_code="CHAT_CONTEXT_FAILED",
            content=translate_error(
                "CHAT_CONTEXT_FAILED",
                "Không chuẩn bị được ngữ cảnh trả lời.",
                locale=locale,
            ),
        )
        return

    yield RagStreamEvent(type="sources", sources=chunks)
    prompt = (
        build_rag_prompt(question=question.content, chunks=chunks)
        if chunks else build_general_prompt(question.content)
    )
    answer_parts: list[str] = []
    thinking_parts: list[str] = []
    done_reason = None
    error_detail = None
    error_code = None

    try:
        async with aclosing(stream_groq(prompt, history)) as events:
            async for event in events:
                if event.type == "done":
                    done_reason = event.done_reason
                    break
                if event.type == "token":
                    answer_parts.append(event.content or "")
                elif event.type == "thinking":
                    thinking_parts.append(event.content or "")
                yield event
        if done_reason is None:
            raise GroqResponseError("Luồng trả lời bị ngắt trước khi hoàn tất.")
    except RateLimitError:
        error_code = "CHAT_RATE_LIMITED"
        error_detail = translate_error(
            error_code, "Groq đã chạm hạn mức. Hãy thử lại sau.", locale=locale
        )
    except APITimeoutError:
        error_code = "CHAT_TIMEOUT"
        error_detail = translate_error(
            error_code, "Groq phản hồi quá thời gian chờ.", locale=locale
        )
    except GroqResponseError as error:
        error_code = "CHAT_RESPONSE_ERROR"
        error_detail = translate_error(error_code, str(error), locale=locale)
    except APIError:
        logger.exception("Groq request failed for %s", conversation_id)
        error_code = "CHAT_PROVIDER_ERROR"
        error_detail = translate_error(
            error_code, "Không lấy được câu trả lời từ Groq.", locale=locale
        )

    if done_reason == "length":
        note = "\n\n[Câu trả lời đã đạt giới hạn độ dài.]"
        answer_parts.append(note)
        yield RagStreamEvent(type="token", content=note)

    answer = "".join(answer_parts)
    if error_detail is not None:
        separator = "\n\n" if answer else ""
        answer = f"{answer}{separator}Có lỗi: {error_detail}"

    if await request.is_disconnected():
        return

    try:
        saved = await run_in_threadpool(
            add_message,
            owner_id,
            conversation_id,
            MessageCreate(
                role="assistant",
                content=answer,
                thinking="".join(thinking_parts) or None,
                sources=chunks,
                status="failed" if error_detail is not None else "completed",
            ),
        )
    except (LookupError, PyMongoError, ValueError):
        logger.exception("Could not save the answer for %s", conversation_id)
        yield RagStreamEvent(
            type="error",
            error_code="CHAT_SAVE_FAILED",
            content=translate_error(
                "CHAT_SAVE_FAILED",
                "Không lưu được câu trả lời vào lịch sử.",
                locale=locale,
            ),
        )
        return

    if error_detail is not None:
        yield RagStreamEvent(
            type="error",
            error_code=error_code,
            content=error_detail,
            assistant_message_id=saved.id,
        )
    else:
        yield RagStreamEvent(
            type="done", done_reason=done_reason, assistant_message_id=saved.id,
        )
