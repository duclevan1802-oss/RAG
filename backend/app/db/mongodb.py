# Tạo MongoClient dùng chung (connection pool) cho repository và cung cấp thao tác ping.

from functools import lru_cache

from pymongo import MongoClient
from app.core.config import settings


def ping_mongodb():
    get_mongo_client().admin.command("ping")


def create_mongo_client():
    return MongoClient(
        settings.mongodb_uri,
        serverSelectionTimeoutMS=10000,
    )


@lru_cache(maxsize=1)
def get_mongo_client() -> MongoClient:
    return create_mongo_client()
