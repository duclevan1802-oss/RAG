# Schema cho bảng điều khiển RAGAS Realtime + Langfuse trên trang Admin.

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


RagasEvalStatus = Literal["pending", "completed", "skipped", "failed"]


class RagasSourceSnapshot(BaseModel):
    source_number: int
    filename: str
    distance: float
    page_number: int | None = None
    excerpt: str


class RagasEvalLogItem(BaseModel):
    id: str
    message_id: str
    conversation_id: str
    user_id: str
    trace_id: str | None = None
    trace_url: str | None = None
    question: str
    answer: str
    sources: list[RagasSourceSnapshot] = Field(default_factory=list)
    citation_pass: bool
    citation_comment: str | None = None
    retrieval_avg_distance: float | None = None
    ragas_faithfulness: float | None = None
    ragas_answer_relevancy: float | None = None
    ragas_context_precision: float | None = None
    ragas_model: str | None = None
    status: RagasEvalStatus
    error: str | None = None
    created_at: datetime
    evaluated_at: datetime | None = None


class RagasEvalSummary(BaseModel):
    total_logs: int
    completed_ragas: int
    pending_ragas: int
    citation_pass_rate: float | None = None
    avg_retrieval_distance: float | None = None
    avg_faithfulness: float | None = None
    avg_answer_relevancy: float | None = None
    avg_context_precision: float | None = None
    alert_count: int


class RagasEvalConfigInfo(BaseModel):
    langfuse_enabled: bool
    langfuse_base_url: str
    ragas_configured: bool
    ragas_model: str
    sample_rate: float


class RagasEvalDashboardResponse(BaseModel):
    config: RagasEvalConfigInfo
    summary: RagasEvalSummary
    items: list[RagasEvalLogItem]
