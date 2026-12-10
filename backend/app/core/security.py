from pwdlib import PasswordHash
from datetime import datetime, timezone, timedelta
import jwt
from app.core.config import settings
import hashlib
import secrets
from app.core.constants import ACCESS_SESSION_LIFETIME

password_hasher = PasswordHash.recommended()

def hash_password(password: str) -> str:
    hashed_password = password_hasher.hash(password)
    return hashed_password

def verify_password(password: str, hashed_password: str) -> bool:
    return password_hasher.verify(password, hashed_password)

def create_access_token(user_id: str) -> str:
    now = datetime.now(timezone.utc)

    payload = {
        "sub": user_id,
        "iat": now,
        "exp": now + ACCESS_SESSION_LIFETIME,
    }
    return jwt.encode(
        payload, 
        settings.jwt_secret_key.get_secret_value(), 
        algorithm="HS256"
    )

def read_access_token(token: str) -> str:
        payload = jwt.decode(
            token,
            settings.jwt_secret_key.get_secret_value(),
            algorithms=["HS256"],
            options={"require": ["exp", "iat", "sub"]},
        )
        return payload.get("sub")

def create_refresh_token() -> str:
    return secrets.token_urlsafe(32)

def hash_refresh_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()