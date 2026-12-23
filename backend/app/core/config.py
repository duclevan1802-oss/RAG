# Đọc cấu hình triển khai như URI MongoDB, model Groq và thư mục Chroma.

from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import SecretStr


# Tìm .env theo vị trí gói backend để lệnh chạy từ thư mục khác vẫn lấy đúng cấu hình.
BACKEND_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore"
    )

    mongodb_uri: str
    mongodb_database: str = "rag_local"
    groq_api_key: SecretStr | None = None
    groq_model: str = "openai/gpt-oss-20b"
    embedding_model: str = "AITeamVN/Vietnamese_Embedding"
    chroma_dir: Path = BACKEND_DIR.parent / "storage" / "chroma"
    chroma_collection: str = "vietnamese_documents_v1"
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173",]
    jwt_secret_key: SecretStr
    refresh_cookie_secure: bool = True

    # Cấu hình Langfuse Observability & RAGAS Realtime (dùng Gemini).
    langfuse_public_key: str | None = None
    langfuse_secret_key: SecretStr | None = None
    langfuse_base_url: str = "https://cloud.langfuse.com"
    gemini_api_key: SecretStr | None = None
    ragas_model: str = "gemini-3.8-flash"
    ragas_realtime_enabled: bool = True
    ragas_realtime_sample_rate: float = 1.0
    
settings = Settings()
