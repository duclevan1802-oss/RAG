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
from app.core.observability import (
    build_langchain_callback,
    create_trace_id,
    get_trace_url,
    record_retrieval_span,
    record_trace_score,
    trace_rag_chat,
)
from app.repositories.conversations import add_message, create_conversation, list_recent_messages_for_llm
from app.repositories.ragas_eval_logs import create_ragas_eval_log
from app.schemas.chat import (
    RagStreamEvent,
    RagStreamRequest,
)
from app.schemas.conversation import ConversationCreate, MessageCreate, MessageResponse
from app.schemas.ragas_eval import RagasSourceSnapshot
from app.schemas.retrieval import RetrievedChunk
from app.services.groq_chat import GroqResponseError, stream_groq
from app.services.rag import (
    build_general_prompt,
    build_rag_prompt,
    build_retrieval_query,
    is_casual_message,
)
from app.services.ragas_realtime import check_realtime_citations
from app.services.retrieval import search_document_chunks
from app.workers.ragas_eval import broadcast_ragas_event, enqueue_ragas_eval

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
    owner_id_str = str(owner_id)
    trace_id = create_trace_id()
    chunks: list[RetrievedChunk] = []

    with trace_rag_chat(
        trace_id=trace_id,
        user_id=owner_id_str,
        session_id=conversation_id,
        question=question.content,
    ) as root_span:
        search_query = question.content
        skipped_casual = False
        try:
            history = await run_in_threadpool(
                list_recent_messages_for_llm, owner_id, conversation_id, question.id,
            )
            if is_casual_message(question.content):
                skipped_casual = True
            else:
                search_query = build_retrieval_query(question.content, history)
                chunks = await run_in_threadpool(
                    search_document_chunks, search_query, owner_id, 3,
                )
                # Nếu câu hỏi nối tiếp ngắn không khớp từ khóa mẫu và chưa tìm thấy nguồn,
                # thử ghép lại với câu hỏi chủ đề gần nhất trong hội thoại.
                if not chunks and history and search_query == question.content.strip():
                    contextual_query = build_retrieval_query(
                        question.content, history, force_context=True,
                    )
                    if contextual_query != search_query:
                        search_query = contextual_query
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

        record_retrieval_span(
            trace_id=trace_id,
            search_query=search_query,
            skipped_casual=skipped_casual,
            chunks=[
                {
                    "source_number": c.source_number,
                    "filename": c.filename,
                    "distance": round(c.distance, 4),
                    "page_number": c.page_number,
                    "excerpt": c.text[:220],
                }
                for c in chunks
            ],
        )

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

        callback = build_langchain_callback(trace_id)
        callbacks = [callback] if callback is not None else None
        trace_metadata = {
            "langfuse_user_id": owner_id_str,
            "langfuse_session_id": conversation_id,
            "langfuse_tags": ["vit-ai", "rag-chat" if chunks else "general-chat"],
        }

        try:
            async with aclosing(
                stream_groq(prompt, history, callbacks=callbacks, metadata=trace_metadata)
            ) as events:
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

        if root_span is not None:
            try:
                root_span.update(
                    output={"answer": answer, "error_code": error_code},
                )
            except Exception:
                logger.exception("Could not update Langfuse root span output.")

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

            # Gắn nhanh các điểm 0-token, lưu log Admin và đẩy job chấm RAGAS (gemini-3.8-flash) chạy nền.
            cite_ok, cite_comment = check_realtime_citations(answer, len(chunks))
            record_trace_score(
                trace_id=trace_id,
                name="citation_pass",
                value=1.0 if cite_ok else 0.0,
                data_type="BOOLEAN",
                comment=cite_comment,
            )
            avg_dist: float | None = None
            if chunks:
                avg_dist = round(sum(c.distance for c in chunks) / len(chunks), 4)
                record_trace_score(
                    trace_id=trace_id,
                    name="retrieval_avg_distance",
                    value=avg_dist,
                    data_type="NUMERIC",
                )

            queued = enqueue_ragas_eval(
                message_id=saved.id,
                trace_id=trace_id,
                question=question.content,
                contexts=[c.text for c in chunks],
                answer=answer,
            )

            try:
                log_item = await run_in_threadpool(
                    create_ragas_eval_log,
                    message_id=saved.id,
                    conversation_id=conversation_id,
                    user_id=owner_id_str,
                    trace_id=trace_id,
                    trace_url=get_trace_url(trace_id),
                    question=question.content,
                    answer=answer,
                    sources=[
                        RagasSourceSnapshot(
                            source_number=c.source_number or idx,
                            filename=c.filename,
                            distance=round(c.distance, 4),
                            page_number=c.page_number,
                            excerpt=c.text[:220].strip(),
                        )
                        for idx, c in enumerate(chunks, start=1)
                    ],
                    citation_pass=cite_ok,
                    citation_comment=cite_comment,
                    retrieval_avg_distance=avg_dist,
                    status="pending" if queued else "skipped",
                )
                broadcast_ragas_event(log_item)
            except Exception:
                logger.exception("Could not save RAGAS realtime log for message %s.", saved.id)
