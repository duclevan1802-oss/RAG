# Lưu nội dung văn bản đã chia đoạn và kích hoạt chỉ mục mới trong MongoDB.

from datetime import datetime, timezone

from bson import ObjectId
from pymongo.client_session import ClientSession

from app.core.config import settings
from app.core.document_operations import DocumentBusyError
from app.db.mongodb import create_mongo_client
from app.repositories.documents import document_index_state_filter
from app.schemas.document import (
    DocumentChunksResponse,
    DocumentResponse,
    StoredDocumentChunk,
)


# Đây là các đoạn văn bản RAG. Các khối dữ liệu nhị phân của GridFS nằm trong fs.chunks.
COLLECTION_NAME = "document_chunks"


def chunk_from_mongo(
    document: dict,
) -> StoredDocumentChunk:
    created_at = document["created_at"]

    if created_at.tzinfo is None:
        created_at = created_at.replace(
            tzinfo=timezone.utc,
        )

    return StoredDocumentChunk(
        id=str(document["_id"]),
        document_id=str(
            document["document_id"]
        ),
        chunk_number=document[
            "chunk_number"
        ],
        text=document["text"],
        page_number=document.get(
            "page_number"
        ),
        block_number=document.get(
            "block_number"
        ),
        chunk_size=document["chunk_size"],
        overlap=document["overlap"],
        created_at=created_at,
    )

# Sau khi Chroma ghi đủ vector, chuyển phiên bản đang hoạt động cùng với nội dung các đoạn.
def publish_document_index(
    document: DocumentResponse,
    chunked: DocumentChunksResponse,
    index_version: str,
) -> DocumentResponse:
    if not document.owner_id or not ObjectId.is_valid(document.owner_id):
        raise ValueError("Thiếu thông tin chủ sở hữu tài liệu.")

    document_id = ObjectId(document.id)
    owner_object_id = ObjectId(document.owner_id)

    now = datetime.now(timezone.utc)

    records = []

    for chunk in chunked.chunks:
        records.append({
            "_id": ObjectId(),
            "document_id": document_id,
            "owner_id": owner_object_id,
            "chunk_number":
                chunk.chunk_number,
            "text": chunk.text,
            "page_number":
                chunk.page_number,
            "block_number":
                chunk.block_number,
            "chunk_size": chunked.chunk_size,
            "overlap": chunked.overlap,
            "created_at": now,
        })

    with create_mongo_client() as client:
        database = client[
            settings.mongodb_database
        ]

        collection = database[
            COLLECTION_NAME
        ]

        with client.start_session() as session:

            def publish(current_session: ClientSession) -> None:
                updated = database["fs.files"].update_one(
                    document_index_state_filter(document),
                    {"$set": {
                        "metadata.status": "ready",
                        "metadata.active_index_version": index_version,
                        "metadata.chunk_count": len(records),
                        "metadata.error": None,
                    }},
                    session=current_session,
                )
                if updated.matched_count == 0:
                    raise DocumentBusyError("Trạng thái tài liệu đã thay đổi. Hãy thử lại.")

                collection.delete_many(
                    {"document_id": document_id, "owner_id": owner_object_id},
                    session=current_session,
                )
                collection.insert_many(records, session=current_session)

            # Giao dịch giữ metadata của file và nội dung các đoạn ở cùng một phiên bản.
            session.with_transaction(publish)

    return document.model_copy(update={
        "status": "ready",
        "active_index_version": index_version,
        "chunk_count": len(records),
        "error": None,
    })

def find_document_chunk(
    file_id: str,
    owner_id: ObjectId,
    chunk_number: int,
) -> StoredDocumentChunk | None:
    document_id = ObjectId(file_id)

    with create_mongo_client() as client:
        database = client[settings.mongodb_database]
        document = database[COLLECTION_NAME].find_one({
            "document_id": document_id,
            "owner_id": owner_id,
            "chunk_number": chunk_number,
        })

    if document is None:
        return None
    return chunk_from_mongo(document)


def list_document_chunks(
    file_id: str,
    owner_id: ObjectId,
) -> list[StoredDocumentChunk]:
    document_id = ObjectId(file_id)

    with create_mongo_client() as client:
        database = client[
            settings.mongodb_database
        ]

        documents = (
            database[COLLECTION_NAME]
            .find({
                "document_id": document_id,
                "owner_id": owner_id,
            })
            .sort("chunk_number", 1)
        )

        return [
            chunk_from_mongo(document)
            for document in documents
        ]

def delete_mongo_document_chunks(
    file_id: str,
    owner_id: ObjectId,
) -> int:
    document_id = ObjectId(file_id)

    with create_mongo_client() as client:
        database = client[
            settings.mongodb_database
        ]

        result = database[
            COLLECTION_NAME
        ].delete_many({
            "document_id": document_id,
            "owner_id": owner_id,
        })

    return result.deleted_count
