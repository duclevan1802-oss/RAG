# Tạo ứng dụng FastAPI, thiết lập CORS và đăng ký các nhóm endpoint.

from fastapi import FastAPI, HTTPException, Request
from pymongo.errors import PyMongoError
from app.db.mongodb import ping_mongodb
from app.api.routes.chat import router as chat_router
from app.api.routes.knowledge_bases import router as knowledge_bases_router
from app.api.routes.documents import router as documents_router
from app.schemas.system import DatabaseHealthResponse, HealthResponse
from fastapi.middleware.cors import CORSMiddleware
from app.core.config import settings
from app.api.routes.conversations import router as conversations_router
from contextlib import asynccontextmanager
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from beanie import init_beanie
from pymongo import AsyncMongoClient
from app.repositories.user import create_user_indexes
from fastapi.concurrency import run_in_threadpool
from app.schemas.knowledge_base import KnowledgeBaseRecord
from app.services.gridfs_file import GridFSFile
from app.core.i18n import setup_i18n
from app.api.routes.auth import router as auth_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    client = AsyncMongoClient(
        settings.mongodb_uri,
        serverSelectionTimeoutMS=10_000,
    )
    try:
        await init_beanie(
            database=client[settings.mongodb_database],
            document_models=[GridFSFile, KnowledgeBaseRecord],
            skip_indexes=True,
        )
        await run_in_threadpool(create_user_indexes)
        yield
    finally:
        await client.close()


app = FastAPI(
    title= "VIT AI",
    description= "Xin chào mừng đến với trợ lý sử dụng Retrival-Augmented Generation",
    version="1.0.0",
    lifespan=lifespan,
)
setup_i18n(app)
# Cho phép trình duyệt gọi API từ các địa chỉ giao diện khai báo trong CORS_ORIGINS.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=[
        "GET",
        "POST",
        "PUT",
        "PATCH",
        "DELETE",
        "OPTIONS",
    ],
    allow_headers=["*"],
)

app.include_router(chat_router)
app.include_router(knowledge_bases_router)
app.include_router(documents_router)
app.include_router(conversations_router)
app.include_router(auth_router)
# Endpoint nhẹ để xác nhận FastAPI phản hồi. Kết nối Atlas được kiểm tra ở /health/mongodb.
@app.get("/health", response_model=HealthResponse)
def health():
    return HealthResponse()


@app.get("/health/mongodb", response_model=DatabaseHealthResponse)
def mongodb_health():
    try:
        ping_mongodb()
        return DatabaseHealthResponse()
    except PyMongoError:
        raise HTTPException(
            status_code=503,
            detail="Chưa kết nối được với MôngDB. Kiểm tra URI và IP Access List"
        )

@app.exception_handler(RequestValidationError)
async def handle_validation_error(request: Request, exc: RequestValidationError):
    if request.url.path not in {"/api/register", "/api/login"}:
        return await request_validation_exception_handler(request, exc)

    errors = [
        {"loc": error["loc"], "msg": error["msg"], "type": error["type"]}
        for error in exc.errors()
    ]
    return JSONResponse(status_code=422, content={"detail": errors})