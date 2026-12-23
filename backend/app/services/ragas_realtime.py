# Đánh giá RAG thời gian thực bằng RAGAS 0.4 + Gemini (gemini-3.8-flash) và Vietnamese_Embedding.

from __future__ import annotations

import asyncio
import logging
import math
import re
from functools import lru_cache
from typing import Any

from google import genai
from ragas.embeddings import BaseRagasEmbedding
from ragas.llms import llm_factory
from ragas.metrics.collections import (
    AnswerRelevancy,
    ContextPrecisionWithoutReference,
    Faithfulness,
)
from starlette.concurrency import run_in_threadpool

from app.core.config import settings
from app.services.embeddings import create_embeddings

logger = logging.getLogger(__name__)

CITATION_PATTERN = re.compile(r"\[\s*(?:ngu[ồo]n|source)\s+(\d+)\b[^\[\]\r\n]*\]", re.IGNORECASE)
MERGED_CITATION_PATTERN = re.compile(
    r"\[\s*(?:ngu[ồo]n|source)\s+\d+\s*[,;&/-]\s*(?:(?:ngu[ồo]n|source)\s*)?\d+\s*\]",
    re.IGNORECASE,
)


def is_ragas_configured() -> bool:
    key = settings.gemini_api_key.get_secret_value().strip() if settings.gemini_api_key else ""
    return bool(settings.ragas_realtime_enabled and key)


def check_realtime_citations(answer: str, max_source_num: int) -> tuple[bool, str | None]:
    """Kiểm tra nhanh 0-token quy tắc trích dẫn [Nguồn N] trên câu trả lời thực tế."""
    issues: list[str] = []
    if MERGED_CITATION_PATTERN.search(answer):
        issues.append("Gộp nhiều nguồn trong cùng một thẻ ngoặc (ví dụ [Nguồn 1, 2]).")

    numbers = sorted({int(m.group(1)) for m in CITATION_PATTERN.finditer(answer)})
    out_of_range = [n for n in numbers if n < 1 or n > max_source_num]
    if out_of_range:
        issues.append(f"Số nguồn vượt phạm vi ({out_of_range}, tối đa {max_source_num}).")

    if issues:
        return False, " ".join(issues)
    return True, None


class VietnameseRagasEmbeddings(BaseRagasEmbedding):
    """Adapter bọc AITeamVN/Vietnamese_Embedding của dự án cho RAGAS (không cần OpenAI Key)."""

    def embed_text(self, text: str, **kwargs: Any) -> list[float]:
        return create_embeddings([text])[0]

    async def aembed_text(self, text: str, **kwargs: Any) -> list[float]:
        vectors = await run_in_threadpool(create_embeddings, [text])
        return vectors[0]

    def embed_texts(self, texts: list[str], **kwargs: Any) -> list[list[float]]:
        return create_embeddings(texts)

    async def aembed_texts(self, texts: list[str], **kwargs: Any) -> list[list[float]]:
        return await run_in_threadpool(create_embeddings, texts)


FALLBACK_RAGAS_MODELS = (
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
)


def _get_model_chain() -> list[str]:
    primary = (settings.ragas_model or "gemini-3.8-flash").strip()
    chain = [primary]
    for model in FALLBACK_RAGAS_MODELS:
        if model not in chain:
            chain.append(model)
    return chain


@lru_cache(maxsize=6)
def _get_ragas_metrics(
    model_name: str,
) -> tuple[Faithfulness, AnswerRelevancy, ContextPrecisionWithoutReference]:
    if not settings.gemini_api_key or not settings.gemini_api_key.get_secret_value().strip():
        raise ValueError("Chưa cấu hình GEMINI_API_KEY cho RAGAS.")

    client = genai.Client(api_key=settings.gemini_api_key.get_secret_value().strip())
    evaluator_llm = llm_factory(
        model=model_name,
        provider="google",
        client=client,
        temperature=0.0,
    )
    embeddings = VietnameseRagasEmbeddings()

    return (
        Faithfulness(llm=evaluator_llm),
        AnswerRelevancy(llm=evaluator_llm, embeddings=embeddings),
        ContextPrecisionWithoutReference(llm=evaluator_llm),
    )


def _is_retryable_model_error(msg: str) -> bool:
    lower = msg.lower()
    return any(
        token in lower
        for token in (
            "429",
            "503",
            "unavailable",
            "resource_exhausted",
            "high demand",
            "rate",
            "404",
            "not_found",
        )
    )


async def _run_metric_with_fallback(
    metric_name: str,
    model_chain: list[str],
    start_index: int,
    coro_builder,
) -> tuple[float | None, int, str | None]:
    """Chạy 1 metric RAGAS và tự động fallback sang model kế tiếp nếu gặp 503/429/404."""
    last_error: str | None = None
    for idx in range(start_index, len(model_chain)):
        model_name = model_chain[idx]
        try:
            result = await coro_builder(model_name)
            value = getattr(result, "value", result)
            if isinstance(value, (int, float)) and not math.isnan(float(value)):
                return round(max(0.0, min(1.0, float(value))), 4), idx, None
            last_error = f"{metric_name} ({model_name}): kết quả không phải số hợp lệ."
        except Exception as exc:
            msg = str(exc)
            last_error = f"{metric_name} ({model_name}): {type(exc).__name__}: {msg}"
            if _is_retryable_model_error(msg) and idx + 1 < len(model_chain):
                logger.warning(
                    "RAGAS metric '%s' gặp lỗi tạm thời trên %s (%s); chuyển sang %s.",
                    metric_name,
                    model_name,
                    type(exc).__name__,
                    model_chain[idx + 1],
                )
                continue
            logger.warning("RAGAS metric '%s' failed on %s: %s", metric_name, model_name, exc)
            return None, idx, last_error
    return None, start_index, last_error


async def score_rag_turn_with_ragas(
    *,
    question: str,
    contexts: list[str],
    answer: str,
) -> tuple[dict[str, float], str]:
    """Chấm 3 metric Reference-Free của RAGAS kèm auto-fallback model khi gặp 503/429."""
    model_chain = _get_model_chain()
    if not contexts or not question.strip() or not answer.strip():
        return {}, model_chain[0]

    scores: dict[str, float] = {}
    errors: list[str] = []
    active_idx = 0

    f_val, active_idx, f_err = await _run_metric_with_fallback(
        "ragas_faithfulness",
        model_chain,
        active_idx,
        lambda m: _get_ragas_metrics(m)[0].ascore(
            user_input=question,
            response=answer,
            retrieved_contexts=contexts,
        ),
    )
    if f_val is not None:
        scores["ragas_faithfulness"] = f_val
    elif f_err:
        errors.append(f_err)

    r_val, active_idx, r_err = await _run_metric_with_fallback(
        "ragas_answer_relevancy",
        model_chain,
        active_idx,
        lambda m: _get_ragas_metrics(m)[1].ascore(
            user_input=question,
            response=answer,
        ),
    )
    if r_val is not None:
        scores["ragas_answer_relevancy"] = r_val
    elif r_err:
        errors.append(r_err)

    c_val, active_idx, c_err = await _run_metric_with_fallback(
        "ragas_context_precision",
        model_chain,
        active_idx,
        lambda m: _get_ragas_metrics(m)[2].ascore(
            user_input=question,
            response=answer,
            retrieved_contexts=contexts,
        ),
    )
    if c_val is not None:
        scores["ragas_context_precision"] = c_val
    elif c_err:
        errors.append(c_err)

    if not scores and errors:
        raise RuntimeError(errors[0][:300])

    return scores, model_chain[active_idx]
