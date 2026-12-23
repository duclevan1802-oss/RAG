# Thực hiện trích xuất, chia đoạn, tạo embedding và cập nhật chỉ mục của tài liệu.

import logging
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

from bson import ObjectId
from gridfs.errors import NoFile
from pymongo.errors import PyMongoError

from app.schemas.document import (
    DOCXTextResponse,
    DocumentChunksResponse,
    DocumentResponse,
    DocumentTextResponse,
)
from app.services.chunking import create_document_chunks
from app.services.embeddings import create_embeddings
from app.services.parsers.docx import DOCXParsingError, extract_docx_text
from app.services.parsers.pdf import PDFParsingError, extract_pdf_text
from app.repositories.documents import get_atlas_file_info, update_document_state
from app.services.vector_store import (
    delete_document_index,
    save_document_chunks,
)
from app.core.document_operations import (
    DocumentBusyError,
    document_operation,
)
from app.services.storage import read_from_atlas
from app.repositories.document_chunks import publish_document_index

logger = logging.getLogger(__name__)


class IngestionError(Exception):
    pass


class UploadCancelledError(Exception):
    pass


def _chunk_uploaded_document(
    document: DocumentResponse,
    content: bytes,
) -> DocumentChunksResponse:
    extension = Path(document.filename).suffix.lower()
    if extension == ".pdf":
        pages = extract_pdf_text(content)
        text_document = DocumentTextResponse(
            id=document.id,
            filename=document.filename,
            total_pages=len(pages),
            pages=pages,
        )
    elif extension == ".docx":
        blocks = extract_docx_text(content)
        text_document = DOCXTextResponse(
            id=document.id,
            filename=document.filename,
            total_blocks=len(blocks),
            blocks=blocks,
        )
    else:
        raise IngestionError("Chưa hỗ trợ tự động xử lý loại file này. Ảnh cần OCR.")

    chunked = create_document_chunks(text_document)
    if not chunked.chunks:
        raise IngestionError("Không trích xuất được chữ. Tài liệu scan có thể cần OCR.")
    return chunked


def _discard_index(
    file_id: str,
    index_version: str | None,
    owner_id: str | None = None,
) -> None:
    try:
        delete_document_index(file_id, index_version, owner_id)
    except Exception:
        logger.exception("Không dọn được chỉ mục %s của file %s", index_version, file_id)


def _process_uploaded_document(
    document: DocumentResponse,
    content: bytes,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> DocumentResponse:
    def report(payload: dict[str, Any]) -> None:
        if on_progress is not None:
            on_progress(payload)

    def check_cancelled() -> None:
        if cancel_event is not None and cancel_event.is_set():
            raise UploadCancelledError("Người dùng đã hủy tải tài liệu.")

    if not document.owner_id or not ObjectId.is_valid(document.owner_id):
        raise IngestionError("Thiếu thông tin chủ sở hữu tài liệu.")

    check_cancelled()
    # File đã sẵn sàng giữ trạng thái ready để RAG tiếp tục lấy nguồn cũ trong lúc xây bản mới.
    if document.status != "ready":
        document = update_document_state(document, status="processing")

    # Mỗi lần xử lý dùng một mã riêng để vector mới nằm cạnh vector cũ trong giai đoạn chuẩn bị.
    index_version = str(ObjectId())
    storing_vectors = False
    publishing = False

    try:
        check_cancelled()
        report({"stage": "chunking", "percent": 15})
        chunked = _chunk_uploaded_document(document, content)
        check_cancelled()
        total_chunks = len(chunked.chunks)
        report({"stage": "chunking", "percent": 25, "total": total_chunks})

        def handle_embedding_progress(completed: int, total: int) -> None:
            percent = 25 + int(60 * completed / max(total, 1))
            report({
                "stage": "embedding",
                "percent": min(percent, 85),
                "completed": completed,
                "total": total,
            })

        try:
            embeddings = create_embeddings(
                [chunk.text for chunk in chunked.chunks],
                on_progress=handle_embedding_progress if on_progress is not None else None,
                is_cancelled=cancel_event.is_set if cancel_event is not None else None,
            )
        except InterruptedError as exc:
            raise UploadCancelledError("Người dùng đã hủy tải tài liệu.") from exc

        check_cancelled()
        storing_vectors = True
        report({"stage": "indexing", "percent": 90, "total": total_chunks})
        count = save_document_chunks(
            document=chunked,
            embeddings=embeddings,
            owner_id=document.owner_id,
            index_version=index_version,
        )
        # Chỉ được chuyển sang chỉ mục mới sau khi số vector khớp số đoạn văn bản.
        if count != total_chunks:
            raise IngestionError("ChromaDB chưa lưu đủ các đoạn của chỉ mục mới.")
        check_cancelled()
        publishing = True
        ready = publish_document_index(document, chunked, index_version)
        report({"stage": "ready", "percent": 100, "total": total_chunks})
    except UploadCancelledError:
        logger.info("Document processing cancelled by user: %s", document.id)
        if storing_vectors:
            _discard_index(document.id, index_version, document.owner_id)
        raise
    except Exception as error:
        logger.exception("Document processing failed: %s", document.id)
        if publishing and not isinstance(error, DocumentBusyError):
            # A failed commit acknowledgement may mean the index is already active.
            try:
                current = get_atlas_file_info(document.id, ObjectId(document.owner_id))
            except NoFile:
                _discard_index(document.id, index_version, document.owner_id)
                raise
            if current.active_index_version == index_version:
                _discard_index(document.id, document.active_index_version, document.owner_id)
                return current
            if isinstance(error, PyMongoError) and error.has_error_label("UnknownTransactionCommitResult"):
                raise

        # Nếu phiên bản mới thất bại, chỉ dọn vector tạo trong lần xử lý này.
        if storing_vectors:
            _discard_index(document.id, index_version, document.owner_id)
        if isinstance(error, DocumentBusyError):
            raise

        message = (
            str(error) if isinstance(error, (IngestionError, PDFParsingError, DOCXParsingError))
            else "Xử lý tài liệu thất bại. Kiểm tra log backend."
        )
        if document.status == "ready":
            return update_document_state(
                document,
                status="ready",
                chunk_count=document.chunk_count,
                error=f"Lập chỉ mục lại thất bại. Vẫn dùng chỉ mục cũ. {message}",
            )
        return update_document_state(document, status="failed", error=message)

    _discard_index(document.id, document.active_index_version, document.owner_id)
    return ready


def process_uploaded_document(
    document: DocumentResponse,
    content: bytes,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> DocumentResponse:
    if not document.owner_id or not ObjectId.is_valid(document.owner_id):
        raise IngestionError("Thiếu thông tin chủ sở hữu tài liệu.")

    owner_id = ObjectId(document.owner_id)
    with document_operation(document.id):
        current = get_atlas_file_info(document.id, owner_id)

        if current.status == "deleting":
            raise DocumentBusyError(
                "File đang ở trạng thái xóa. Hãy hoàn tất xóa trước."
            )

        return _process_uploaded_document(
            document=current,
            content=content,
            on_progress=on_progress,
            cancel_event=cancel_event,
        )


def reindex_document(file_id: str, owner_id: ObjectId) -> DocumentResponse:
    with document_operation(file_id):
        document = get_atlas_file_info(file_id, owner_id)

        if document.status == "deleting":
            raise DocumentBusyError(
                "File đang ở trạng thái xóa. Hãy hoàn tất xóa trước."
            )

        _, content = read_from_atlas(document.id, owner_id)

        return _process_uploaded_document(
            document=document,
            content=content,
        )
