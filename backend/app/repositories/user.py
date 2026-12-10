from app.db.mongodb import create_mongo_client
from app.core.config import settings
from datetime import datetime, timezone, timedelta
from bson import ObjectId
from app.core.constants import REFRESH_SESSION_LIFETIME

from app.core.security import hash_password, create_refresh_token, hash_refresh_token
from app.schemas.user import UserBase, UserInDB


client = create_mongo_client()


def get_user_collection():
    db = client[settings.mongodb_database]
    collection = db["users"]
    return collection

def create_user_indexes():
    collection = get_user_collection()
    collection.create_index("username", unique=True)
    collection.create_index("email", unique=True)
    sessions = client[settings.mongodb_database]["refresh_sessions"]
    sessions.create_index("token_hash", unique=True)
    sessions.create_index("expires_at", expireAfterSeconds=0)

def find_user_by_email(email: str):
    collection = get_user_collection()
    user = collection.find_one({"email": email})
    return user

def find_user_by_username(username: str):
    collection = get_user_collection()
    user = collection.find_one({"username": username})
    return user

def create_user(data: UserBase) -> UserInDB:
    now = datetime.now(timezone.utc)
    user_data = {
        "full_name": data.full_name,
        "username": data.username,
        "email": str(data.email).strip(),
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
    collection= client[settings.mongodb_database]["refresh_sessions"]
    now = datetime.now(timezone.utc)
    token = create_refresh_token()

    collection.insert_one({
        "user_id": user_id,
        "token_hash": hash_refresh_token(token),
        "created_at": now,
        "expires_at": now + REFRESH_SESSION_LIFETIME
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

    expires_at = session["expires_at"].replace(tzinfo=timezone.utc)
    return user["_id"], new_token, expires_at

def revoke_refresh_session(raw_token: str) -> None:
    sessions = client[settings.mongodb_database]["refresh_sessions"]
    sessions.delete_one({"token_hash": hash_refresh_token(raw_token)})