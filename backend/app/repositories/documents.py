"""Truy vấn thông tin và trạng thái tài liệu trong MongoDB."""

from bson import ObjectId
from gridfs.errors import NoFile

from app.core.config import settings
from app.core.document_operations import DocumentBusyError
from app.db.mongodb import create_mongo_client
from app.schemas.document import DocumentResponse
from app.services.gridfs_file import GridFSFile


def find_file_record(database, file_id: ObjectId, owner_id: ObjectId):
    """Đọc bản ghi GridFS thuộc chủ sở hữu trong kết nối do nơi gọi quản lý."""
    return database["fs.files"].find_one(
        {"_id": file_id, "metadata.owner_id": owner_id}
    )


def mark_file_deleting(database, file_id: ObjectId, owner_id: ObjectId):
    database["fs.files"].update_one(
        {"_id": file_id, "metadata.owner_id": owner_id},
        {"$set": {"metadata.status": "deleting"}},
    )


def get_atlas_file_info(file_id: str, owner_id: ObjectId) -> DocumentResponse:
    with create_mongo_client() as client:
        database = client[settings.mongodb_database]
        document = find_file_record(database, ObjectId(file_id), owner_id)
        if document is None:
            raise NoFile("Không tìm thấy file.")

        return DocumentResponse.from_gridfs(document)


# Chỉ cập nhật nếu trạng thái, phiên bản và chủ sở hữu còn khớp bản đã đọc trước đó.
def document_index_state_filter(document: DocumentResponse) -> dict:
    status = document.status
    query: dict = {
        "_id": ObjectId(document.id),
        "metadata.status": {"$in": [status, None]} if status == "uploaded" else status,
        "metadata.active_index_version": document.active_index_version,
    }
    if document.owner_id is not None:
        query["metadata.owner_id"] = ObjectId(document.owner_id)
    return query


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


def _to_document_response(file: GridFSFile) -> DocumentResponse:
    metadata = file.metadata
    return DocumentResponse(
        id=str(file.id),
        filename=file.filename,
        size=file.length,
        status=metadata.status,
        chunk_count=metadata.chunk_count,
        error=metadata.error,
        owner_id=str(metadata.owner_id) if metadata.owner_id is not None else None,
        active_index_version=metadata.active_index_version,
    )


async def list_atlas_files(owner_id: ObjectId) -> list[DocumentResponse]:
    files = await (
        GridFSFile.find(GridFSFile.metadata.owner_id == owner_id)
        .sort("-_id")
        .to_list()
    )
    return [_to_document_response(file) for file in files]


async def get_atlas_file_info_with_beanie(
    file_id: str,
    owner_id: ObjectId,
) -> DocumentResponse:
    file = await GridFSFile.find_one(
        GridFSFile.id == ObjectId(file_id),
        GridFSFile.metadata.owner_id == owner_id,
    )
    if file is None:
        raise NoFile("Không tìm thấy file.")

    return _to_document_response(file)
