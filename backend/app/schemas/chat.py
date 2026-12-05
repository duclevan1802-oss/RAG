# Định nghĩa nội dung câu hỏi, câu trả lời RAG và từng sự kiện trong luồng streaming.

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.core.constants import QUESTION_MAX_LENGTH
from app.schemas.retrieval import RetrievedChunk

# Các endpoint chat và lưu câu hỏi dùng cùng kiểu này để kiểm tra chiều dài sau khi bỏ khoảng trắng.
QuestionText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=QUESTION_MAX_LENGTH),
]


class ChatRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    question: QuestionText


class RagStreamRequest(ChatRequest):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    knowledge_base_id: str | None = Field(default=None, min_length=1, max_length=100)
    conversation_id: str | None = Field(default=None, min_length=24, max_length=24)


# Một dòng phản hồi có thể mang nguồn, trạng thái, phần suy nghĩ, token, lỗi hoặc tín hiệu kết thúc.
class RagStreamEvent(BaseModel):
    type: Literal["started", "sources", "progress", "thinking", "token", "done", "error"]
    content: str | None = None
    sources: list[RetrievedChunk] | None = None
    done_reason: str | None = None
    conversation_id: str | None = None
    user_message_id: str | None = None
    assistant_message_id: str | None = None
    title: str | None = None
