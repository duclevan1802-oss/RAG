# Background worker chạy RAGAS Realtime (dùng gemini-3.8-flash), đẩy điểm lên Langfuse,
# lưu kết quả vào MongoDB (ragas_eval_logs) và phát sự kiện SSE realtime cho trang Admin.

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import logging
import random

from starlette.concurrency import run_in_threadpool

from app.core.config import settings
from app.core.observability import record_trace_score
from app.repositories.ragas_eval_logs import update_ragas_eval_result
from app.schemas.ragas_eval import RagasEvalLogItem
from app.services.ragas_realtime import is_ragas_configured, score_rag_turn_with_ragas

logger = logging.getLogger(__name__)

MAX_QUEUE_SIZE = 50


@dataclass(slots=True)
class RagasEvalJob:
    message_id: str
    trace_id: str | None
    question: str
    contexts: list[str]
    answer: str


_queue: asyncio.Queue[RagasEvalJob] | None = None
_worker_task: asyncio.Task[None] | None = None
_subscribers: set[asyncio.Queue[dict | None]] = set()


def subscribe_ragas_events() -> asyncio.Queue[dict | None]:
    sub: asyncio.Queue[dict | None] = asyncio.Queue(maxsize=50)
    _subscribers.add(sub)
    return sub


def unsubscribe_ragas_events(sub: asyncio.Queue[dict | None]) -> None:
    _subscribers.discard(sub)


def broadcast_ragas_event(item: RagasEvalLogItem) -> None:
    if not _subscribers:
        return
    payload = item.model_dump(mode="json")
    for sub in list(_subscribers):
        try:
            sub.put_nowait(payload)
        except asyncio.QueueFull:
            continue


async def _worker_loop(queue: asyncio.Queue[RagasEvalJob]) -> None:
    logger.info("RAGAS realtime worker started (model=%s).", settings.ragas_model)
    try:
        while True:
            job = await queue.get()
            try:
                scores, used_model = await score_rag_turn_with_ragas(
                    question=job.question,
                    contexts=job.contexts,
                    answer=job.answer,
                )
                for metric_name, value in scores.items():
                    record_trace_score(
                        trace_id=job.trace_id,
                        name=metric_name,
                        value=value,
                        data_type="NUMERIC",
                        comment=f"RAGAS ({used_model})",
                    )

                updated = await run_in_threadpool(
                    update_ragas_eval_result,
                    message_id=job.message_id,
                    scores=scores,
                    ragas_model=used_model,
                    status="completed" if scores else "failed",
                    error=None if scores else "RAGAS không tính được điểm cho lượt này.",
                )
                if updated is not None:
                    broadcast_ragas_event(updated)
            except Exception as exc:
                logger.exception("RAGAS realtime job failed for message %s.", job.message_id)
                updated = await run_in_threadpool(
                    update_ragas_eval_result,
                    message_id=job.message_id,
                    status="failed",
                    error=str(exc)[:300],
                )
                if updated is not None:
                    broadcast_ragas_event(updated)
            finally:
                queue.task_done()
    except asyncio.CancelledError:
        logger.info("RAGAS realtime worker stopped.")
        raise


def start_ragas_worker() -> None:
    global _queue, _worker_task
    if _worker_task is not None and not _worker_task.done():
        return
    _queue = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)
    _worker_task = asyncio.create_task(_worker_loop(_queue), name="ragas-realtime-worker")


async def stop_ragas_worker() -> None:
    global _queue, _worker_task
    # Báo hiệu đóng cho tất cả kết nối SSE đang mở để Uvicorn không bị treo khi reload/shutdown.
    for sub in list(_subscribers):
        try:
            sub.put_nowait(None)
        except asyncio.QueueFull:
            try:
                sub.get_nowait()
                sub.put_nowait(None)
            except asyncio.QueueEmpty:
                pass
    _subscribers.clear()

    if _worker_task is None:
        return
    _worker_task.cancel()
    try:
        await _worker_task
    except asyncio.CancelledError:
        pass
    _worker_task = None
    _queue = None


def enqueue_ragas_eval(
    *,
    message_id: str,
    trace_id: str | None,
    question: str,
    contexts: list[str],
    answer: str,
) -> bool:
    """Đẩy 1 lượt chat có nguồn RAG vào hàng đợi chấm nền (non-blocking, không làm chậm user)."""
    if not message_id or not contexts or not answer.strip():
        return False
    if not is_ragas_configured():
        return False

    sample_rate = max(0.0, min(1.0, settings.ragas_realtime_sample_rate))
    if sample_rate <= 0.0 or (sample_rate < 1.0 and random.random() > sample_rate):
        return False

    if _queue is None:
        return False

    try:
        _queue.put_nowait(
            RagasEvalJob(
                message_id=message_id,
                trace_id=trace_id,
                question=question,
                contexts=contexts,
                answer=answer,
            )
        )
        return True
    except asyncio.QueueFull:
        logger.warning("RAGAS realtime queue is full (%d); skipping message %s.", MAX_QUEUE_SIZE, message_id)
        return False
