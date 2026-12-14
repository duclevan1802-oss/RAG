from datetime import datetime, timezone
import re
from typing import Literal

from bson import ObjectId
from pymongo import ReturnDocument

from app.core.config import settings
from app.core.constants import REFRESH_SESSION_LIFETIME
from app.core.security import create_refresh_token, hash_password, hash_refresh_token
from app.db.mongodb import create_mongo_client
from app.schemas.user import UserBase, UserInDB

client = create_mongo_client()


def get_user_collection():
    db = client[settings.mongodb_database]
    return db["users"]


def create_user_indexes():
    collection = get_user_collection()
    existing_indexes = collection.index_information()
    if "username_1" in existing_indexes:
        collection.drop_index("username_1")
    collection.create_index("email", unique=True)

    sessions = client[settings.mongodb_database]["refresh_sessions"]
    sessions.create_index("token_hash", unique=True)
    sessions.create_index("user_id")
    sessions.create_index("expires_at", expireAfterSeconds=0)


def find_user_by_email(email: str):
    collection = get_user_collection()
    return collection.find_one({"email": email.strip().lower()})


def create_user(data: UserBase) -> UserInDB:
    now = datetime.now(timezone.utc)
    user_data = {
        "full_name": data.full_name,
        "email": str(data.email).strip().lower(),
        "hashed_password": hash_password(data.password),
        "role": "user",
        "is_active": True,
        "is_verified": False,
        "created_at": now,
        "updated_at": now,
        "email_verified_at": None,
    }
    result = get_user_collection().insert_one(user_data)
    return UserInDB(
        id=str(result.inserted_id),
        **{key: value for key, value in user_data.items() if key != "_id"},
    )


def find_user_by_id(user_id: str):
    if not ObjectId.is_valid(user_id):
        return None

    return get_user_collection().find_one(
        {"_id": ObjectId(user_id)},
        {"hashed_password": 0},
    )


def create_refresh_session(user_id: ObjectId) -> str:
    collection = client[settings.mongodb_database]["refresh_sessions"]
    now = datetime.now(timezone.utc)
    token = create_refresh_token()

    collection.insert_one({
        "user_id": user_id,
        "token_hash": hash_refresh_token(token),
        "created_at": now,
        "expires_at": now + REFRESH_SESSION_LIFETIME,
    })
    return token


def rotate_refresh_session(raw_token: str) -> tuple[ObjectId, str, datetime] | None:
    sessions = client[settings.mongodb_database]["refresh_sessions"]
    old_hash = hash_refresh_token(raw_token)

    session = sessions.find_one({
        "token_hash": old_hash,
        "expires_at": {"$gt": datetime.now(timezone.utc)},
    })
    if session is None:
        return None

    user = get_user_collection().find_one(
        {"_id": session["user_id"], "is_active": True},
        {"_id": 1},
    )
    if user is None:
        return None

    new_token = create_refresh_token()
    result = sessions.update_one(
        {
            "_id": session["_id"],
            "token_hash": old_hash,
            "expires_at": {"$gt": datetime.now(timezone.utc)},
        },
        {"$set": {"token_hash": hash_refresh_token(new_token)}},
    )
    if result.modified_count != 1:
        return None

    expires_at = session["expires_at"]
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    return user["_id"], new_token, expires_at


def revoke_refresh_session(raw_token: str) -> None:
    sessions = client[settings.mongodb_database]["refresh_sessions"]
    sessions.delete_one({"token_hash": hash_refresh_token(raw_token)})


def revoke_all_user_sessions(user_id: ObjectId) -> int:
    sessions = client[settings.mongodb_database]["refresh_sessions"]
    result = sessions.delete_many({"user_id": user_id})
    return result.deleted_count


def list_users(
    skip: int = 0,
    limit: int = 20,
    search: str | None = None,
) -> tuple[list[dict], int]:
    collection = get_user_collection()
    query: dict = {}
    if search and search.strip():
        escaped = re.escape(search.strip())
        query = {
            "$or": [
                {"email": {"$regex": escaped, "$options": "i"}},
                {"full_name": {"$regex": escaped, "$options": "i"}},
            ]
        }

    total = collection.count_documents(query)
    items = list(
        collection.find(query, {"hashed_password": 0})
        .sort("created_at", -1)
        .skip(skip)
        .limit(limit)
    )
    return items, total


def update_user_active(user_id: str, is_active: bool) -> dict | None:
    if not ObjectId.is_valid(user_id):
        return None

    object_id = ObjectId(user_id)
    now = datetime.now(timezone.utc)
    updated = get_user_collection().find_one_and_update(
        {"_id": object_id},
        {"$set": {"is_active": is_active, "updated_at": now}},
        projection={"hashed_password": 0},
        return_document=ReturnDocument.AFTER,
    )
    if updated is not None and not is_active:
        revoke_all_user_sessions(object_id)
    return updated


def update_user_role(user_id: str, role: Literal["user", "admin"]) -> dict | None:
    if not ObjectId.is_valid(user_id):
        return None

    object_id = ObjectId(user_id)
    now = datetime.now(timezone.utc)
    return get_user_collection().find_one_and_update(
        {"_id": object_id},
        {"$set": {"role": role, "updated_at": now}},
        projection={"hashed_password": 0},
        return_document=ReturnDocument.AFTER,
    )


def get_system_stats() -> dict[str, int]:
    db = client[settings.mongodb_database]
    users = db["users"]
    return {
        "total_users": users.count_documents({}),
        "active_users": users.count_documents({"is_active": True}),
        "admin_users": users.count_documents({"role": "admin"}),
        "total_documents": db["fs.files"].count_documents({}),
        "total_conversations": db["conversations"].count_documents({}),
    }