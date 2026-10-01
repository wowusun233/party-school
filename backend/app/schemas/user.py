from datetime import date, datetime
from enum import Enum

from pydantic import BaseModel


class UserRole(str, Enum):
    super_admin = "super_admin"
    admin = "admin"
    branch_secretary = "branch_secretary"
    member = "member"


class UserStatus(str, Enum):
    active = "active"
    inactive = "inactive"


class Gender(str, Enum):
    male = "male"
    female = "female"
    other = "other"


class UserCreate(BaseModel):
    username: str
    password: str
    real_name: str
    org_id: int
    role: UserRole = UserRole.member
    phone: str | None = None
    email: str | None = None
    gender: Gender = Gender.other
    party_join_date: date | None = None
    remark: str | None = None


class UserUpdate(BaseModel):
    real_name: str | None = None
    password: str | None = None
    org_id: int | None = None
    phone: str | None = None
    email: str | None = None
    gender: str | None = None
    party_join_date: date | None = None
    remark: str | None = None
    status: UserStatus | None = None
    role: UserRole | None = None


class UserResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    username: str
    real_name: str
    gender: Gender
    phone: str | None = None
    email: str | None = None
    avatar_url: str | None = None
    org_id: int | None = None
    org_name: str | None = None
    role: UserRole
    status: UserStatus
    party_join_date: date | None = None
    remark: str | None = None
    last_login_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class UserBatchImportResponse(BaseModel):
    model_config = {"from_attributes": True}
    total: int
    success: int
    errors: list[dict]
