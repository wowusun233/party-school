from datetime import datetime

from pydantic import BaseModel


class LoginRequest(BaseModel):
    username: str
    password: str


class TokenResponse(BaseModel):
    model_config = {"from_attributes": True}
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    user: "UserProfileResponse | None" = None


class RefreshRequest(BaseModel):
    refresh_token: str


class RegisterRequest(BaseModel):
    username: str
    password: str
    real_name: str | None = None
    phone: str | None = None
    email: str | None = None
    gender: str | None = None
    org_id: int | None = None


class WechatLoginRequest(BaseModel):
    login_code: str
    phone_code: str | None = None


class ZhelibanLoginRequest(BaseModel):
    """浙里办 H5 容器内由 ZWJSBridge.ssoTicket 拿到的一次性票据。"""

    ticket_id: str


class UserProfileResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    username: str
    real_name: str
    gender: str | None = None
    phone: str | None = None
    email: str | None = None
    avatar_url: str | None = None
    org_id: int | None = None
    org_name: str | None = None
    role: str
    status: str
    last_login_at: datetime | None = None
    created_at: datetime
    total_learning_minutes: float = 0.0
    completed_tests: int = 0
    passed_tests: int | None = None
    exam_scope: str | None = None
    avg_score: float | None = None
