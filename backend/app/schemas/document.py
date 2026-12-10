# Định nghĩa metadata file, văn bản đã trích xuất và các đoạn lưu để tra cứu.

from collections.abc import Mapping
from typing import Any, Self
from datetime import datetime
from pydantic import BaseModel, ConfigDict, Field


class DocumentRename(BaseModel):
    model_config = ConfigDict(
        str_strip_whitespace=True,
        extra="forbid",
    )

    filename: str = Field(
        min_length=1,
        max_length=255,
        pattern=r"^[^/\\\x00]+$",
    )


class DocumentResponse(BaseModel):
    id: str
    filename: str
    size: int
    status: str
    chunk_count: int = 0
    error: str | None = None
    # Thông tin nội bộ phục vụ truy xuất và phân quyền. API chỉ trả dữ liệu cần cho giao diện.
    owner_id: str | None = Field(default=None, exclude=True)
    active_index_version: str | None = Field(default=None, exclude=True)

    @classmethod
    def from_gridfs(
        cls,
        document: Mapping[str, Any],
    ) -> Self:
        """Chuyển bản ghi GridFS thành đối tượng phản hồi document."""
        metadata = document.get("metadata", {})
        owner_id = metadata.get("owner_id")
        return cls(
            id=str(document["_id"]),
            filename=document["filename"],
            size=document["length"],
            status=metadata.get("status", "uploaded"),
            chunk_count=metadata.get("chunk_count", 0),
            error=metadata.get("error"),
            owner_id=str(owner_id) if owner_id is not None else None,
            active_index_version=metadata.get("active_index_version"),
        )


class DocumentDeleteResponse(BaseModel):
    id: str
    filename: str | None = None
    message: str = "Đã hoàn tất xóa file và dữ liệu còn sót."

class DocumentPageText(BaseModel):
    page_number: int
    text: str
    has_text: bool


class DocumentTextResponse(BaseModel):
    id: str
    filename: str
    total_pages: int
    pages: list[DocumentPageText]

class DocumentTextBlock(BaseModel):
    block_number: int
    kind: str
    text: str
    has_text: bool

class DOCXTextResponse(BaseModel):
    id: str
    filename: str
    total_blocks: int
    blocks: list[DocumentTextBlock]

class DocumentChunk(BaseModel):
    chunk_number: int
    text: str
    page_number: int | None = None
    block_number: int | None = None

class DocumentChunksResponse(BaseModel):
    id: str
    filename: str
    chunk_size: int
    overlap: int
    total_chunks: int
    chunks: list[DocumentChunk]

# Dữ liệu đoạn đọc lại từ MongoDB, có thêm ID bản ghi và thời điểm tạo.
class StoredDocumentChunk(BaseModel):
    id: str
    document_id: str
    chunk_number: int
    text: str
    page_number: int | None = None
    block_number: int | None = None
    chunk_size: int
    overlap: int
    created_at: datetime

class StoredDocumentChunksResponse(
    BaseModel
):
    document_id: str
    total_chunks: int
    chunks: list[StoredDocumentChunk]
