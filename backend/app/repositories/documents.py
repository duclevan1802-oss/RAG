"""Truy vấn thông tin và trạng thái tài liệu trong MongoDB."""

from bson import ObjectId
from gridfs.errors import NoFile

from app.core.config import settings
from app.core.document_operations import DocumentBusyError
from app.db.mongodb import create_mongo_client
from app.schemas.document import DocumentResponse
from app.schemas.knowledge_base import KnowledgeBaseRecord
from app.services.gridfs_file import GridFSFile

def find_file_record(database, file_id: ObjectId):
    """Đọc bản ghi GridFS trong kết nối do nơi gọi quản lý."""
    return database["fs.files"].find_one({"_id": file_id})


def find_knowledge_base_record(database, knowledge_base_id: ObjectId):
    return database["knowledge_bases"].find_one({"_id": knowledge_base_id})


def knowledge_base_file_filter(
    knowledge_base_id: str | ObjectId,
) -> dict:
    """Tạo bộ lọc file theo ObjectId của bộ tài liệu."""
    object_id = (
        knowledge_base_id
        if isinstance(knowledge_base_id, ObjectId)
        else ObjectId(knowledge_base_id)
    )

    return {
        "metadata.knowledge_base_id": object_id,
    }


def mark_file_deleting(database, file_id: ObjectId):
    database["fs.files"].update_one(
        {"_id": file_id},
        {"$set": {"metadata.status": "deleting"}},
    )

def get_atlas_file_info(file_id: str) -> DocumentResponse:
    with create_mongo_client() as client:
        database = client[settings.mongodb_database]
        document = find_file_record(database, ObjectId(file_id))
        if document is None:
            raise NoFile("Không tìm thấy file.")

        knowledge_base_id = document.get("metadata", {}).get("knowledge_base_id")
        knowledge_base = None
        if isinstance(knowledge_base_id, ObjectId):
            knowledge_base = find_knowledge_base_record(database, knowledge_base_id)
        name = knowledge_base["name"] if knowledge_base else None
        return DocumentResponse.from_gridfs(document, name)


# Chỉ cập nhật nếu trạng thái và phiên bản còn khớp bản đã đọc trước đó.
def document_index_state_filter(document: DocumentResponse) -> dict:
    status = document.status
    return {
        "_id": ObjectId(document.id),
        "metadata.status": {"$in": [status, None]} if status == "uploaded" else status,
        "metadata.active_index_version": document.active_index_version,
    }


def update_document_state(
    document: DocumentResponse,
    *,
    status: str,
    chunk_count: int = 0,
    error: str | None = None,
) -> DocumentResponse:
    with create_mongo_client() as client:
        database = client[settings.mongodb_database]
        result = database["fs.files"].update_one(
            document_index_state_filter(document),
            {"$set": {
                "metadata.status": status,
                "metadata.chunk_count": chunk_count,
                "metadata.error": error,
            }},
        )
        if result.matched_count == 0:
            raise DocumentBusyError("Trạng thái tài liệu đã thay đổi. Hãy thử lại.")

    return document.model_copy(update={"status": status, "chunk_count": chunk_count, "error": error})


def _to_document_response(
    file: GridFSFile,
    knowledge_base: KnowledgeBaseRecord | None = None,
) -> DocumentResponse:
    metadata = file.metadata
    return DocumentResponse(
        id=str(file.id),
        filename=file.filename,
        size=file.length,
        knowledge_base_id=str(metadata.knowledge_base_id or ""),
        knowledge_base_name=knowledge_base.name if knowledge_base is not None else None,
        status=metadata.status,
        chunk_count=metadata.chunk_count,
        error=metadata.error,
        active_index_version=metadata.active_index_version,
    )


async def list_atlas_files(knowledge_base_id: str) -> list[DocumentResponse]:
    base_id = ObjectId(knowledge_base_id)
    if await KnowledgeBaseRecord.get(base_id) is None:
        raise LookupError("Không tìm thấy bộ tài liệu.")

    files = await GridFSFile.find(
        GridFSFile.metadata.knowledge_base_id == base_id
    ).to_list()
    return [_to_document_response(file) for file in files]


async def get_atlas_file_info_with_beanie(file_id: str) -> DocumentResponse:
    file = await GridFSFile.get(ObjectId(file_id))
    if file is None:
        raise NoFile("Không tìm thấy file.")

    base_id = file.metadata.knowledge_base_id
    knowledge_base = (
        await KnowledgeBaseRecord.get(base_id) if base_id is not None else None
    )
    return _to_document_response(file, knowledge_base)
