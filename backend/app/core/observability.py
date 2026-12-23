# Quản lý kết nối Langfuse SDK v5 để ghi Realtime Trace và đẩy điểm đánh giá (RAGAS + Citation).

from __future__ import annotations

import logging
from contextlib import contextmanager
from functools import lru_cache
from typing import Any, Iterator, Literal

from langfuse import Langfuse, propagate_attributes
from langfuse.langchain import CallbackHandler

from app.core.config import settings

logger = logging.getLogger(__name__)


def is_langfuse_enabled() -> bool:
    secret = settings.langfuse_secret_key.get_secret_value().strip() if settings.langfuse_secret_key else ""
    public = (settings.langfuse_public_key or "").strip()
    return bool(public and secret)


@lru_cache(maxsize=1)
def get_langfuse_client() -> Langfuse | None:
    if not is_langfuse_enabled():
        return None
    try:
        return Langfuse(
            public_key=settings.langfuse_public_key.strip(),
            secret_key=settings.langfuse_secret_key.get_secret_value().strip(),
            base_url=settings.langfuse_base_url,
        )
    except Exception:
        logger.exception("Could not initialize Langfuse client.")
        return None


def create_trace_id() -> str | None:
    client = get_langfuse_client()
    if client is None:
        return None
    try:
        return client.create_trace_id()
    except Exception:
        logger.exception("Could not create Langfuse trace_id.")
        return None


def get_trace_url(trace_id: str | None) -> str | None:
    client = get_langfuse_client()
    if client is None or not trace_id:
        return None
    try:
        return client.get_trace_url(trace_id=trace_id)
    except Exception:
        return None


def build_langchain_callback(trace_id: str | None) -> CallbackHandler | None:
    if not trace_id or not is_langfuse_enabled():
        return None
    try:
        return CallbackHandler(
            public_key=settings.langfuse_public_key.strip(),
            trace_context={"trace_id": trace_id},
        )
    except Exception:
        logger.exception("Could not create Langfuse CallbackHandler.")
        return None


@contextmanager
def trace_rag_chat(
    *,
    trace_id: str | None,
    user_id: str,
    session_id: str,
    question: str,
) -> Iterator[Any]:
    """Mở root span Langfuse bao trọn một lượt chat RAG; tự động no-op nếu chưa bật Langfuse."""
    client = get_langfuse_client()
    if client is None or not trace_id:
        yield None
        return

    try:
        cm = client.start_as_current_observation(
            trace_context={"trace_id": trace_id},
            name="vit-ai-rag-chat",
            as_type="chain",
            input={"question": question},
        )
        span = cm.__enter__()
    except Exception:
        logger.exception("Failed to start Langfuse chat trace.")
        yield None
        return

    try:
        with propagate_attributes(
            user_id=user_id,
            session_id=session_id,
            tags=["vit-ai", "rag-chat"],
        ):
            yield span
    finally:
        try:
            cm.__exit__(None, None, None)
        except Exception:
            logger.exception("Failed to close Langfuse chat trace.")


def record_retrieval_span(
    *,
    trace_id: str | None,
    search_query: str,
    chunks: list[dict[str, Any]],
    skipped_casual: bool = False,
) -> None:
    """Ghi lại bước truy xuất vector (retriever span) gắn vào đúng trace chat."""
    client = get_langfuse_client()
    if client is None or not trace_id:
        return
    try:
        with client.start_as_current_observation(
            trace_context={"trace_id": trace_id},
            name="rag-retrieval",
            as_type="retriever",
            input={"search_query": search_query, "skipped_casual": skipped_casual},
            output={"count": len(chunks), "chunks": chunks},
        ):
            pass
    except Exception:
        logger.exception("Failed to record Langfuse retrieval span.")


def record_trace_score(
    *,
    trace_id: str | None,
    name: str,
    value: float,
    data_type: Literal["NUMERIC", "BOOLEAN"] = "NUMERIC",
    comment: str | None = None,
) -> None:
    """Gắn điểm đánh giá (RAGAS hoặc Citation) lên đúng trace_id trên Langfuse."""
    client = get_langfuse_client()
    if client is None or not trace_id:
        return
    try:
        client.create_score(
            trace_id=trace_id,
            name=name,
            value=value,
            data_type=data_type,
            comment=comment,
        )
    except Exception:
        logger.exception("Failed to push score '%s' to Langfuse.", name)


def flush_langfuse() -> None:
    client = get_langfuse_client()
    if client is None:
        return
    try:
        client.flush()
    except Exception:
        logger.exception("Failed to flush Langfuse client.")
