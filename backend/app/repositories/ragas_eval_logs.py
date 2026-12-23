# Lưu và truy vấn lịch sử đánh giá RAGAS Realtime trong MongoDB (collection ragas_eval_logs).

from __future__ import annotations

from contextlib import nullcontext
from datetime import datetime, timezone

from bson import ObjectId
from pymongo import ReturnDocument

from app.core.config import settings
from app.db.mongodb import get_mongo_client
from app.schemas.ragas_eval import (
    RagasEvalLogItem,
    RagasEvalStatus,
    RagasEvalSummary,
    RagasSourceSnapshot,
)

COLLECTION_NAME = "ragas_eval_logs"
ALERT_THRESHOLD = 0.6


def create_ragas_eval_indexes() -> None:
    with nullcontext(get_mongo_client()) as client:
        collection = client[settings.mongodb_database][COLLECTION_NAME]
        collection.create_index("message_id", unique=True)
        collection.create_index([("created_at", -1), ("_id", -1)])


def _ensure_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def _doc_to_item(doc: dict) -> RagasEvalLogItem:
    return RagasEvalLogItem(
        id=str(doc["_id"]),
        message_id=doc["message_id"],
        conversation_id=doc["conversation_id"],
        user_id=doc["user_id"],
        trace_id=doc.get("trace_id"),
        trace_url=doc.get("trace_url"),
        question=doc["question"],
        answer=doc["answer"],
        sources=[RagasSourceSnapshot.model_validate(s) for s in doc.get("sources") or []],
        citation_pass=bool(doc.get("citation_pass", True)),
        citation_comment=doc.get("citation_comment"),
        retrieval_avg_distance=doc.get("retrieval_avg_distance"),
        ragas_faithfulness=doc.get("ragas_faithfulness"),
        ragas_answer_relevancy=doc.get("ragas_answer_relevancy"),
        ragas_context_precision=doc.get("ragas_context_precision"),
        ragas_model=doc.get("ragas_model"),
        status=doc.get("status", "skipped"),
        error=doc.get("error"),
        created_at=_ensure_utc(doc["created_at"]),
        evaluated_at=_ensure_utc(doc.get("evaluated_at")),
    )


def create_ragas_eval_log(
    *,
    message_id: str,
    conversation_id: str,
    user_id: str,
    trace_id: str | None,
    trace_url: str | None,
    question: str,
    answer: str,
    sources: list[RagasSourceSnapshot],
    citation_pass: bool,
    citation_comment: str | None,
    retrieval_avg_distance: float | None,
    status: RagasEvalStatus,
    ragas_model: str | None = None,
) -> RagasEvalLogItem:
    now = datetime.now(timezone.utc)
    payload = {
        "message_id": message_id,
        "conversation_id": conversation_id,
        "user_id": user_id,
        "trace_id": trace_id,
        "trace_url": trace_url,
        "question": question,
        "answer": answer,
        "sources": [s.model_dump() for s in sources],
        "citation_pass": citation_pass,
        "citation_comment": citation_comment,
        "retrieval_avg_distance": retrieval_avg_distance,
        "ragas_faithfulness": None,
        "ragas_answer_relevancy": None,
        "ragas_context_precision": None,
        "ragas_model": ragas_model,
        "status": status,
        "error": None,
        "created_at": now,
        "evaluated_at": None,
    }
    with nullcontext(get_mongo_client()) as client:
        collection = client[settings.mongodb_database][COLLECTION_NAME]
        doc = collection.find_one_and_update(
            {"message_id": message_id},
            {"$setOnInsert": {"_id": ObjectId(), **payload}},
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
    return _doc_to_item(doc)


def update_ragas_eval_result(
    *,
    message_id: str,
    scores: dict[str, float] | None = None,
    ragas_model: str | None = None,
    status: RagasEvalStatus = "completed",
    error: str | None = None,
) -> RagasEvalLogItem | None:
    now = datetime.now(timezone.utc)
    updates: dict = {
        "status": status,
        "error": error,
        "evaluated_at": now,
    }
    if ragas_model:
        updates["ragas_model"] = ragas_model
    if scores:
        if "ragas_faithfulness" in scores:
            updates["ragas_faithfulness"] = scores["ragas_faithfulness"]
        if "ragas_answer_relevancy" in scores:
            updates["ragas_answer_relevancy"] = scores["ragas_answer_relevancy"]
        if "ragas_context_precision" in scores:
            updates["ragas_context_precision"] = scores["ragas_context_precision"]

    with nullcontext(get_mongo_client()) as client:
        collection = client[settings.mongodb_database][COLLECTION_NAME]
        doc = collection.find_one_and_update(
            {"message_id": message_id},
            {"$set": updates},
            return_document=ReturnDocument.AFTER,
        )
    return _doc_to_item(doc) if doc is not None else None


def list_ragas_eval_logs(limit: int = 30) -> list[RagasEvalLogItem]:
    with nullcontext(get_mongo_client()) as client:
        collection = client[settings.mongodb_database][COLLECTION_NAME]
        docs = (
            collection.find({})
            .sort([("created_at", -1), ("_id", -1)])
            .limit(limit)
        )
        return [_doc_to_item(doc) for doc in docs]


def compute_ragas_eval_summary(items: list[RagasEvalLogItem]) -> RagasEvalSummary:
    citations = [1.0 if item.citation_pass else 0.0 for item in items]
    distances = [item.retrieval_avg_distance for item in items if item.retrieval_avg_distance is not None]
    faiths = [item.ragas_faithfulness for item in items if item.ragas_faithfulness is not None]
    relevances = [item.ragas_answer_relevancy for item in items if item.ragas_answer_relevancy is not None]
    precisions = [item.ragas_context_precision for item in items if item.ragas_context_precision is not None]

    alert_count = 0
    for item in items:
        low_score = any(
            score is not None and score < ALERT_THRESHOLD
            for score in (
                item.ragas_faithfulness,
                item.ragas_answer_relevancy,
                item.ragas_context_precision,
            )
        )
        if not item.citation_pass or low_score or item.status == "failed":
            alert_count += 1

    return RagasEvalSummary(
        total_logs=len(items),
        completed_ragas=sum(1 for item in items if item.status == "completed"),
        pending_ragas=sum(1 for item in items if item.status == "pending"),
        citation_pass_rate=round(sum(citations) / len(citations), 4) if citations else None,
        avg_retrieval_distance=round(sum(distances) / len(distances), 4) if distances else None,
        avg_faithfulness=round(sum(faiths) / len(faiths), 4) if faiths else None,
        avg_answer_relevancy=round(sum(relevances) / len(relevances), 4) if relevances else None,
        avg_context_precision=round(sum(precisions) / len(precisions), 4) if precisions else None,
        alert_count=alert_count,
    )
