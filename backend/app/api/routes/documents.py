# Đầu vào HTTP cho việc tải file, đọc nội dung, lập chỉ mục lại và xóa file.

import asyncio
import json
import logging
import threading
from collections.abc import AsyncIterator
from mimetypes import guess_type
from pathlib import Path
from typing import Any
from urllib.parse import quote

from bson import ObjectId
from fastapi import APIRouter, File, Query, Request, UploadFile
from fastapi.responses import HTMLResponse, Response, StreamingResponse
from gridfs.errors import NoFile
from pymongo.errors import PyMongoError
from app.api.dependencies import CurrentOwnerId
from app.core.config import settings
from app.core.constants import ALLOWED_EXTENSIONS, MAX_FILE_SIZE
from app.core.errors import ApiError
from app.core.i18n import select_locale, translate_error
from app.schemas.document import DocumentDeleteResponse, DocumentRename, DocumentResponse

from app.services.storage import (
    read_from_atlas,
    upload_to_atlas,
    delete_atlas_file,
    rename_atlas_file,
)
from app.repositories.documents import (
    get_atlas_file_info,
    get_atlas_file_info_with_beanie,
    list_atlas_files,
)
from app.schemas.document import DocumentTextResponse
from app.services.parsers.pdf import PDFParsingError, extract_pdf_text, highlight_pdf_chunk
from app.schemas.document import (DOCXTextResponse,  StoredDocumentChunksResponse,) 

from app.services.parsers.docx import (
    DOCXParsingError,
    extract_docx_text,
    render_docx_highlighted_html,
)
from app.workers.ingestion import (
    UploadCancelledError,
    process_uploaded_document,
    reindex_document,
)
from chromadb.errors import ChromaError
from app.core.document_operations import DocumentBusyError
from app.repositories.document_chunks import find_document_chunk, list_document_chunks

router = APIRouter(prefix="/api/documents", tags=["documents"])
logger = logging.getLogger(__name__)

@router.post("", response_model=DocumentResponse, status_code=201)
def upload_document(
    owner_id: CurrentOwnerId,
    file: UploadFile = File(...),
):
    try:
        filename = Path(file.filename or "").name
        extension = Path(filename).suffix.lower()

        if extension not in ALLOWED_EXTENSIONS:
            raise ApiError(
                415,
                "DOC_UNSUPPORTED_TYPE",
                "Chỉ nhận PDF, DOCX, PNG và JPG.",
            )

        # Đọc nhiều hơn giới hạn đúng một byte để phát hiện file quá lớn mà không nạp toàn bộ file.
        content = file.file.read(MAX_FILE_SIZE + 1)

        if not content:
            raise ApiError(400, "DOC_EMPTY_FILE", "File đang trống.")

        if len(content) > MAX_FILE_SIZE:
            max_mb = MAX_FILE_SIZE // (1024 * 1024)
            raise ApiError(
                413,
                "DOC_FILE_TOO_LARGE",
                f"File vượt quá {max_mb} MB.",
                params={"max_mb": max_mb},
            )

        # Lưu file gốc trước để có thể tải lại hoặc lập chỉ mục lại nếu xử lý nội dung gặp lỗi.
        document = upload_to_atlas(
            filename,
            content,
            owner_id,
        )

        return process_uploaded_document(
            document=document,
            content=content,
        )

    except DocumentBusyError as error:
        raise ApiError(409, "DOC_BUSY", str(error)) from error

    except NoFile:
        raise ApiError(
            404,
            "DOC_NOT_FOUND",
            "File không còn tồn tại.",
        )

    except PyMongoError:
        raise ApiError(503, "DOC_UPLOAD_FAILED", "Không lưu được dữ liệu lên Atlas.")

    finally:
        file.file.close()


@router.post("/stream")
async def upload_document_stream(
    request: Request,
    owner_id: CurrentOwnerId,
    file: UploadFile = File(...),
) -> StreamingResponse:
    locale = select_locale(request)
    try:
        filename = Path(file.filename or "").name
        extension = Path(filename).suffix.lower()

        if extension not in ALLOWED_EXTENSIONS:
            raise ApiError(
                415,
                "DOC_UNSUPPORTED_TYPE",
                "Chỉ nhận PDF, DOCX, PNG và JPG.",
            )

        content = file.file.read(MAX_FILE_SIZE + 1)

        if not content:
            raise ApiError(400, "DOC_EMPTY_FILE", "File đang trống.")

        if len(content) > MAX_FILE_SIZE:
            max_mb = MAX_FILE_SIZE // (1024 * 1024)
            raise ApiError(
                413,
                "DOC_FILE_TOO_LARGE",
                f"File vượt quá {max_mb} MB.",
                params={"max_mb": max_mb},
            )
    finally:
        file.file.close()

    async def generate() -> AsyncIterator[str]:
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        cancel_event = threading.Event()

        def push(event: dict[str, Any] | None) -> None:
            loop.call_soon_threadsafe(queue.put_nowait, event)

        def run_pipeline() -> None:
            uploaded_doc_id: str | None = None
            try:
                if cancel_event.is_set():
                    raise UploadCancelledError()
                push({"type": "progress", "stage": "uploading", "percent": 10})
                document = upload_to_atlas(filename, content, owner_id)
                uploaded_doc_id = document.id
                if cancel_event.is_set():
                    raise UploadCancelledError()
                processed = process_uploaded_document(
                    document=document,
                    content=content,
                    on_progress=lambda payload: push({"type": "progress", **payload}),
                    cancel_event=cancel_event,
                )
                push({"type": "done", "document": processed.model_dump(mode="json")})
            except UploadCancelledError:
                logger.info("Upload cancelled by client for '%s'; cleaning up.", filename)
                if uploaded_doc_id:
                    try:
                        delete_atlas_file(uploaded_doc_id, owner_id)
                    except Exception:
                        logger.exception("Failed to clean up cancelled upload %s", uploaded_doc_id)
            except DocumentBusyError as error:
                push({
                    "type": "error",
                    "code": "DOC_BUSY",
                    "detail": translate_error("DOC_BUSY", str(error), locale=locale),
                })
            except NoFile:
                push({
                    "type": "error",
                    "code": "DOC_NOT_FOUND",
                    "detail": translate_error("DOC_NOT_FOUND", "File không còn tồn tại.", locale=locale),
                })
            except PyMongoError:
                push({
                    "type": "error",
                    "code": "DOC_UPLOAD_FAILED",
                    "detail": translate_error("DOC_UPLOAD_FAILED", "Không lưu được dữ liệu lên Atlas.", locale=locale),
                })
            except Exception:
                push({
                    "type": "error",
                    "code": "DOC_OPERATION_FAILED",
                    "detail": translate_error("DOC_OPERATION_FAILED", "Không xử lý được tài liệu.", locale=locale),
                })
            finally:
                push(None)

        worker = asyncio.create_task(asyncio.to_thread(run_pipeline))
        try:
            while True:
                if await request.is_disconnected():
                    cancel_event.set()
                    break
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=0.5)
                except asyncio.TimeoutError:
                    continue
                if event is None:
                    break
                yield json.dumps(event, ensure_ascii=False) + "\n"
        finally:
            cancel_event.set()
            if not worker.done() and not await request.is_disconnected():
                await worker

    return StreamingResponse(
        generate(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("", response_model=list[DocumentResponse])
async def list_documents(owner_id: CurrentOwnerId) -> list[DocumentResponse]:
    try:
        return await list_atlas_files(owner_id)
    except PyMongoError as error:
        raise ApiError(503, "DOC_LIST_FAILED", "Không lấy được danh sách file.") from error


@router.get("/{file_id}/file")
def get_document_file(
    file_id: str,
    owner_id: CurrentOwnerId,
    download: bool = False,
    chunk_number: int | None = Query(default=None, ge=1),
    embed: bool = False,
):
    if not ObjectId.is_valid(file_id):
        raise ApiError(400, "DOC_INVALID_ID", "ID file không hợp lệ.")

    try:
        filename, content = read_from_atlas(file_id, owner_id)
        extension = Path(filename).suffix.lower()
        if chunk_number is not None and not download:
            chunk = find_document_chunk(file_id, owner_id, chunk_number)
            if extension == ".pdf" and chunk is not None:
                content = highlight_pdf_chunk(content, chunk.text, chunk.page_number)
            elif extension == ".docx":
                html_doc = render_docx_highlighted_html(
                    content=content,
                    filename=filename,
                    download_url=f"/api/documents/{file_id}/file?download=true",
                    chunk_text=chunk.text if chunk is not None else "",
                    block_number=chunk.block_number if chunk is not None else None,
                    embed=embed,
                )
                frame_ancestors = " ".join(["'self'", *settings.cors_origins])
                return HTMLResponse(
                    content=html_doc,
                    headers={
                        "Content-Security-Policy": (
                            f"default-src 'none'; style-src 'unsafe-inline'; "
                            f"script-src 'unsafe-inline'; frame-ancestors {frame_ancestors}"
                        )
                    },
                )
    except NoFile:
        raise ApiError(404, "DOC_NOT_FOUND", "Không tìm thấy file.")
    except DOCXParsingError as error:
        raise ApiError(422, "DOC_PARSE_FAILED", str(error)) from error
    except PyMongoError:
        raise ApiError(503, "DOC_READ_FAILED", "Không đọc được file từ Atlas.")

    media_type = guess_type(filename)[0] or "application/octet-stream"
    # Tham số download quyết định trình duyệt tải file xuống hay mở trực tiếp.
    disposition = "attachment" if download else "inline"

    return Response(
        content=content,
        media_type=media_type,
        headers={
            "Content-Disposition": (
                f"{disposition}; filename*=UTF-8''{quote(filename, safe='')}"
            )
        },
    )

def validate_file_id(file_id: str):
    if not ObjectId.is_valid(file_id):
        raise ApiError(400, "DOC_INVALID_ID", "ID file không hợp lệ.")


def run_document_action(function, *args):
    try:
        return function(*args)

    except NoFile:
        raise ApiError(404, "DOC_NOT_FOUND", "Không tìm thấy file.")

    except ValueError as error:
        raise ApiError(409, "DOC_INVALID_OPERATION", str(error))

    except PyMongoError:
        raise ApiError(
            503,
            "DOC_OPERATION_FAILED",
            "Không thực hiện được thao tác với file trên Atlas.",
        )
    except ChromaError:
        raise ApiError(
            503,
            "DOC_VECTOR_STORE_ERROR",
            "Không thực hiện được thao tác ChromaDB. Hãy thử lại.",
        )
    except DocumentBusyError as error:
        raise ApiError(409, "DOC_BUSY", str(error)) from error
    
@router.get("/{file_id}", response_model=DocumentResponse)
async def get_document(file_id: str, owner_id: CurrentOwnerId) -> DocumentResponse:
    validate_file_id(file_id)

    try:
        return await get_atlas_file_info_with_beanie(file_id, owner_id)
    except NoFile as error:
        raise ApiError(404, "DOC_NOT_FOUND", "Không tìm thấy file.") from error
    except PyMongoError as error:
        raise ApiError(
            503,
            "DOC_OPERATION_FAILED",
            "Không thực hiện được thao tác với file trên Atlas.",
        ) from error


@router.patch("/{file_id}", response_model=DocumentResponse)
def rename_document(
    file_id: str,
    body: DocumentRename,
    owner_id: CurrentOwnerId,
):
    validate_file_id(file_id)

    return run_document_action(
        rename_atlas_file,
        file_id,
        body.filename,
        owner_id,
    )


@router.delete("/{file_id}", response_model=DocumentDeleteResponse)
def delete_document(file_id: str, owner_id: CurrentOwnerId):
    validate_file_id(file_id)

    return run_document_action(
        delete_atlas_file,
        file_id,
        owner_id,
    )


@router.get(
    "/{file_id}/text",
    response_model=DocumentTextResponse | DOCXTextResponse,
)
def get_document_text(file_id: str, owner_id: CurrentOwnerId):
    validate_file_id(file_id)

    try:
        filename, content = read_from_atlas(file_id, owner_id)
        extension = Path(filename).suffix.lower()

        if extension == ".pdf":
            pages = extract_pdf_text(content)

            return DocumentTextResponse(
                id=file_id,
                filename=filename,
                total_pages=len(pages),
                pages=pages,
            )

        if extension == ".docx":
            blocks = extract_docx_text(content)

            return DOCXTextResponse(
                id=file_id,
                filename=filename,
                total_blocks=len(blocks),
                blocks=blocks,
            )

        raise ApiError(
            status_code=415,
            code="DOC_EXTRACT_UNSUPPORTED",
            detail="Hiện hỗ trợ trích xuất nội dung PDF và DOCX.",
        )

    except NoFile:
        raise ApiError(404, "DOC_NOT_FOUND", "Không tìm thấy file.")

    except (PDFParsingError, DOCXParsingError) as error:
        raise ApiError(422, "DOC_PARSE_FAILED", str(error)) from error

    except PyMongoError:
        raise ApiError(503, "DOC_READ_FAILED", "Không đọc được file từ Atlas.")

@router.post(
    "/{file_id}/reindex",
    response_model=DocumentResponse,
)
def reindex_document_api(file_id: str, owner_id: CurrentOwnerId):
    validate_file_id(file_id)

    return run_document_action(
        reindex_document,
        file_id,
        owner_id,
    )


@router.get(
    "/{file_id}/chunks",
    response_model=(
        StoredDocumentChunksResponse
    ),
)
def get_document_chunks_api(
    file_id: str,
    owner_id: CurrentOwnerId,
):
    validate_file_id(file_id)

    try:
        get_atlas_file_info(file_id, owner_id)

        # Endpoint này đọc nội dung đoạn văn bản trong document_chunks. Chroma phục vụ tìm theo vector.
        chunks = list_document_chunks(
            file_id,
            owner_id,
        )

        return StoredDocumentChunksResponse(
            document_id=file_id,
            total_chunks=len(chunks),
            chunks=chunks,
        )

    except NoFile:
        raise ApiError(
            status_code=404,
            code="DOC_NOT_FOUND",
            detail="Không tìm thấy file.",
        )

    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="DOC_CHUNKS_READ_FAILED",
            detail=(
                "Không đọc được chunk "
                "từ MongoDB."
            ),
        )