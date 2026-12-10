from dataclasses import field

from app.core.constants import _constants
from pydantic import BaseModel, EmailStr, Field, model_validator, field_validator, AfterValidator
from datetime import datetime, timezone
from typing import Literal, Annotated   

class UserBase(BaseModel):
    full_name: str = Field(..., min_length=_constants["min_length"], max_length=_constants["max_length"])
    username: str = Field(..., min_length=_constants["min_length"], max_length=_constants["max_length"])
    email: EmailStr 
    password: str = Field(..., min_length=_constants["password_min_length"], max_length=_constants["password_max_length"])
    confirm_password: str = Field(..., min_length=_constants["password_min_length"], max_length=_constants["password_max_length"])
    @field_validator("full_name", mode="before")
    @classmethod
    def normalize_full_name(cls, value: str) -> str:
        if isinstance(value, str): 
            return " ".join(value.strip().split())
        return value
    @field_validator("username", mode="before")
    @classmethod
    def validate_username(cls, value: object) -> object:
        if not isinstance(value, str):
            return value
        value = value.strip()
        if any(char.isspace() for char in value):
            raise ValueError(
                "Tên người dùng không được chứa khoảng trắng."
            )
        if "@" in value:
            raise ValueError("Tên người dùng không được chứa ký tự @.")
        return value
    @field_validator("email", mode="before")
    @classmethod
    def validate_gmail_domain(cls, value: object) -> object:
        if not isinstance(value, str):
            return value
        email = value.strip()
        if not email.endswith("@gmail.com"):
            raise ValueError("Email phải kết thúc bằng @gmail.com viết thường.")
        return email
    @model_validator(mode="after")
    def check_password(self):
        if self.password != self.confirm_password:
            raise ValueError("Mật khẩu và xác nhận mật khẩu không khớp.")
        return self

class UserResponse(BaseModel):
    id: str
    full_name: str
    username: str
    email: EmailStr
    role: Literal["user", "admin"]
    is_active: bool
    is_verified: bool
    created_at: datetime 
    updated_at: datetime 
    email_verified_at: datetime | None = None

class UserInDB(BaseModel):
    id: str
    full_name: str
    username: str
    email: str
    hashed_password: str
    role: Literal["user", "admin"]
    is_active: bool
    is_verified: bool
    created_at: datetime 
    updated_at: datetime 
    email_verified_at: datetime | None = None

class UserLogin(BaseModel):
    username_or_email: str = Field(..., min_length=_constants["min_length"], max_length=_constants["max_length"])
    password: str = Field(..., min_length=_constants["password_min_length"], max_length=_constants["password_max_length"])
    @field_validator("username_or_email", mode="before")
    @classmethod
    def validate_username_or_email(cls, value: object) -> object:
        if not isinstance(value, str):
            return value
        value = value.strip()
        if any(char.isspace() for char in value):
            raise ValueError(
                "Tên người dùng hoặc email không được chứa khoảng trắng."
            )
        return value

class TokenResponse(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"