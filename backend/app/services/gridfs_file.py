from beanie import Document, PydanticObjectId
from pydantic import BaseModel, Field


class GridFSFileMetadata(BaseModel):
    knowledge_base_id: PydanticObjectId | None = None
    status: str = "uploaded"
    chunk_count: int = 0
    error: str | None = None
    active_index_version: str | None = None


class GridFSFile(Document):
    filename: str
    length: int
    metadata: GridFSFileMetadata = Field(default_factory=GridFSFileMetadata)

    class Settings:
        name = "fs.files"