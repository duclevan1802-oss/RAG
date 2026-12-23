# Tạo ứng dụng FastAPI, thiết lập CORS và đăng ký các nhóm endpoint.

from contextlib import asynccontextmanager

from beanie import init_beanie
from fastapi import FastAPI
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi_babel import BabelMiddleware
from pymongo import AsyncMongoClient
from pymongo.errors import PyMongoError

from app.api.routes.admin import router as admin_router
from app.api.routes.auth import router as auth_router
from app.api.routes.chat import router as chat_router
from app.api.routes.conversations import router as conversations_router
from app.api.routes.documents import router as documents_router
from app.core.config import settings
from app.core.errors import ApiError, register_error_handlers
from app.core.i18n import babel_configs, select_locale
from app.core.observability import flush_langfuse
from app.db.mongodb import ping_mongodb
from app.repositories.ragas_eval_logs import create_ragas_eval_indexes
from app.repositories.user import create_user_indexes
from app.schemas.system import DatabaseHealthResponse, HealthResponse
from app.services.gridfs_file import GridFSFile
from app.workers.ragas_eval import start_ragas_worker, stop_ragas_worker


@asynccontextmanager
async def lifespan(app: FastAPI):
    client = AsyncMongoClient(
        settings.mongodb_uri,
        serverSelectionTimeoutMS=10_000,
    )
    try:
        await init_beanie(
            database=client[settings.mongodb_database],
            document_models=[GridFSFile],
            skip_indexes=True,
        )
        await run_in_threadpool(create_user_indexes)
        await run_in_threadpool(create_ragas_eval_indexes)
        start_ragas_worker()
        yield
    finally:
        await stop_ragas_worker()
        flush_langfuse()
        await client.close()


app = FastAPI(
    title="VIT AI",
    description="Xin chào mừng đến với trợ lý sử dụng Retrieval-Augmented Generation",
    version="1.0.0",
    lifespan=lifespan,
)
register_error_handlers(app)
# Xác định ngôn ngữ cho từng request từ header Accept-Language bằng fastapi-babel.
app.add_middleware(
    BabelMiddleware,
    babel_configs=babel_configs,
    locale_selector=select_locale,
)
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
app.include_router(documents_router)
app.include_router(conversations_router)
app.include_router(auth_router)
app.include_router(admin_router)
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
        raise ApiError(
            status_code=503,
            code="DB_MONGODB_UNAVAILABLE",
            detail="Chưa kết nối được với MongoDB. Kiểm tra URI và IP Access List.",
        )