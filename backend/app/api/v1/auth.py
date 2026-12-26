"""Authentication router — login, refresh, logout, profile."""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import decode_token, create_access_token, create_refresh_token
from app.dependencies import get_current_user, get_db
from app.models.user import User
from app.schemas.auth import (
    LoginRequest,
    RefreshRequest,
    RegisterRequest,
    TokenResponse,
    UserProfileResponse,
    WechatLoginRequest,
    ZhelibanLoginRequest,
)
from app.schemas.common import MessageResponse
from app.services import auth_service

try:
    import app.services.zheliban_service as zheliban_service
except ModuleNotFoundError as exc:
    if exc.name != "app.services.zheliban_service":
        raise
    zheliban_service = None

router = APIRouter(prefix="/auth", tags=["认证"])


async def _build_profile(user: User, db: AsyncSession) -> dict:
    """Build a user profile dict from ORM model, including computed stats."""
    from sqlalchemy import func, select

    from app.models.learning_record import LearningRecord
    from app.models.test_result import TestResult, ResultStatusEnum

    # Total learning duration in hours
    duration_result = await db.execute(
        select(func.coalesce(func.sum(LearningRecord.duration_seconds), 0)).where(
            LearningRecord.user_id == user.id
        )
    )
    total_seconds = duration_result.scalar() or 0
    total_learning_minutes = round(total_seconds / 60, 1)

    from app.services.participation import exam_summary
    scores = await exam_summary(db, TestResult.user_id == user.id)
    completed_tests, avg_score = scores["completed_tests"], scores["avg_score"]

    # Resolve org_name via explicit query (avoids lazy-load in async context)
    org_name = ""
    if user.org_id:
        from app.models.organization import Organization
        org_result = await db.execute(
            select(Organization.name).where(Organization.id == user.org_id)
        )
        org_name = org_result.scalar() or ""

    return {
        "id": user.id,
        "username": user.username,
        "real_name": user.real_name,
        "gender": user.gender,
        "phone": user.phone,
        "email": user.email,
        "avatar_url": user.avatar_url,
        "org_id": user.org_id,
        "org_name": org_name,
        "role": user.role.value if hasattr(user.role, "value") else str(user.role),
        "status": user.status.value if hasattr(user.status, "value") else str(user.status),
        "last_login_at": user.last_login_at,
        "created_at": user.created_at,
        "total_learning_minutes": total_learning_minutes,
        "completed_tests": completed_tests,
        "passed_tests": scores["passed_tests"],
        "exam_scope": "formal_best",
        "avg_score": avg_score,
    }


@router.post("/login", response_model=TokenResponse)
async def login(
    body: LoginRequest,
    db: AsyncSession = Depends(get_db),
):
    """Authenticate with username and password. Returns JWT tokens."""
    user = await auth_service.authenticate(db, body.username, body.password)
    tokens = auth_service.create_tokens(user)
    tokens["user"] = await _build_profile(user, db)
    return tokens


@router.post("/zheliban/login", response_model=TokenResponse)
async def zheliban_login(
    body: ZhelibanLoginRequest,
    db: AsyncSession = Depends(get_db),
):
    """浙里办 H5 免登：前端用 ZWJSBridge.ssoTicket 拿 ticketId，后端换用户。

    没有真实资质时设置 ``ZHELIBAN_MOCK=true``，可用 ``mock`` 或
    ``mock:用户名`` 作为 ticket_id 做完整演示。
    """
    if zheliban_service is None:
        raise HTTPException(status_code=503, detail="浙里办登录服务未安装")
    user = await zheliban_service.login_with_ticket(db, body.ticket_id)
    tokens = auth_service.create_tokens(user)
    tokens["user"] = await _build_profile(user, db)
    return tokens


@router.get("/zheliban/status")
async def zheliban_status():
    """前端据此决定是否展示「模拟浙里办免登」入口。"""
    if zheliban_service is None:
        return {"enabled": False, "configured": False, "mock": False}
    return zheliban_service.status_info()


@router.post("/register", response_model=TokenResponse)
async def register(
    body: RegisterRequest,
    db: AsyncSession = Depends(get_db),
):
    """Self-register a new member account. Auto-logs in after registration."""
    from app.models.user import User, UserRoleEnum, UserStatusEnum
    from app.core.exceptions import BadRequestException
    from sqlalchemy import select

    # Check if username already exists
    existing = await db.execute(select(User).where(User.username == body.username))
    if existing.scalar_one_or_none():
        raise BadRequestException("用户名已被占用")

    import argon2
    ph = argon2.PasswordHasher()
    hashed = ph.hash(body.password)

    # Map Chinese gender values to enum
    gender_map = {"男": "male", "女": "female", "male": "male", "female": "female"}
    gender_value = gender_map.get(body.gender, None) if body.gender else None

    user = User(
        username=body.username,
        password_hash=hashed,
        real_name=body.real_name or body.username,
        phone=body.phone,
        email=body.email,
        gender=gender_value,
        org_id=body.org_id,
        role=UserRoleEnum.member,
        status=UserStatusEnum.active,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)

    # Auto-login
    tokens = auth_service.create_tokens(user)
    tokens["user"] = await _build_profile(user, db)
    return tokens


@router.post("/refresh", response_model=TokenResponse)
async def refresh_token(
    body: RefreshRequest,
    db: AsyncSession = Depends(get_db),
):
    """Refresh an expired access token using a valid refresh token."""
    user = await auth_service.get_current_user_from_token(db, body.refresh_token)
    tokens = auth_service.create_tokens(user)
    tokens["user"] = await _build_profile(user, db)
    return tokens


@router.post("/logout", response_model=MessageResponse)
async def logout(
    current_user=Depends(get_current_user),
):
    """Log out the current user (client-side token removal)."""
    return MessageResponse(message="退出登录成功")


@router.get("/me", response_model=UserProfileResponse)
async def get_my_profile(
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Return the profile of the currently authenticated user."""
    return await _build_profile(current_user, db)


@router.put("/me/password", response_model=MessageResponse)
async def change_password(
    body: dict,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Change the current user's password. Expects {old_password, new_password}."""
    await auth_service.change_password(
        db, current_user.id, body["old_password"], body["new_password"]
    )
    return MessageResponse(message="密码修改成功")


@router.put("/me", response_model=MessageResponse)
async def update_my_profile(
    body: dict,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Update own profile (real_name, phone, email, gender)."""
    from app.repositories.base import BaseRepository
    values = {}
    if body.get("real_name"): values["real_name"] = body["real_name"]
    if "phone" in body: values["phone"] = body["phone"] or None
    if "email" in body: values["email"] = body["email"] or None
    if body.get("gender"):
        gm = {"男": "male", "女": "female", "male": "male", "female": "female"}
        values["gender"] = gm.get(body["gender"], body["gender"])
    if values:
        await BaseRepository.update(db, current_user, values)
    return MessageResponse(message="个人信息已更新")


@router.post("/join-org", response_model=MessageResponse)
async def join_organization(
    body: dict,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Join an organization by org code."""
    from app.models.organization import Organization
    from app.repositories.base import BaseRepository
    # 书记的所属组织决定两端的管理范围，不能通过自助加入来变更授权。
    if current_user.role == "branch_secretary":
        raise HTTPException(403, "请联系管理员调整支部书记的所属组织")
    code = body.get("code", "").strip()
    if not code:
        raise HTTPException(400, "请输入组织编码")
    result = await db.execute(
        select(Organization).where(Organization.org_code == code)
    )
    org = result.scalar_one_or_none()
    if not org:
        raise HTTPException(404, "组织编码不存在")
    await BaseRepository.update(db, current_user, {"org_id": org.id})
    return MessageResponse(message=f"已加入{org.name}")


@router.post("/wechat/login", response_model=TokenResponse)
async def wechat_login(
    body: WechatLoginRequest,
    db: AsyncSession = Depends(get_db),
):
    """WeChat mini-program login with code2session.

    Flow: getPhoneNumber(code) → phone_code, wx.login() → login_code
    Backend: code2session(login_code) → openid + session_key
             decryptPhone(phone_code, session_key) → phone number
             Find or create user by openid.
    """
    from app.models.user import UserRoleEnum, UserStatusEnum
    from app.config import settings
    from sqlalchemy import select
    import httpx

    # Step 1: code2session — exchange login_code for openid and session_key
    # openid 是账号唯一标识，绝不能用 login_code 之类的临时值兜底：
    # login_code 每次登录都不同，兜底会导致每次登录都新建一个账号。
    openid = None
    session_key = None
    phone_number = None

    if not (settings.WECHAT_APP_ID and settings.WECHAT_APP_SECRET):
        raise HTTPException(
            status_code=500,
            detail="服务端未配置微信 AppID/Secret，请使用账号密码登录",
        )

    try:
        async with httpx.AsyncClient(timeout=8) as client:
            resp = await client.get(
                "https://api.weixin.qq.com/sns/jscode2session",
                params={
                    "appid": settings.WECHAT_APP_ID,
                    "secret": settings.WECHAT_APP_SECRET,
                    "js_code": body.login_code,
                    "grant_type": "authorization_code",
                },
            )
            data = resp.json()
    except Exception as exc:
        raise HTTPException(status_code=502, detail="连接微信服务器失败，请稍后重试") from exc

    openid = data.get("openid")
    session_key = data.get("session_key")
    if not openid:
        errcode = data.get("errcode")
        errmsg = data.get("errmsg") or "未知错误"
        # 40029 code 无效 / 40163 code 已被使用 / 45011 频率限制 / -1 系统繁忙
        raise HTTPException(
            status_code=401,
            detail=f"微信登录失败（{errcode}: {errmsg}），请重试或使用账号密码登录",
        )

    # Step 2: Decrypt phone number if phone_code provided
    if body.phone_code and session_key and settings.WECHAT_APP_ID:
        try:
            # Get access_token first
            async with httpx.AsyncClient() as client:
                token_resp = await client.get(
                    "https://api.weixin.qq.com/cgi-bin/token",
                    params={
                        "grant_type": "client_credential",
                        "appid": settings.WECHAT_APP_ID,
                        "secret": settings.WECHAT_APP_SECRET,
                    },
                )
                access_token = token_resp.json().get("access_token")

                if access_token:
                    phone_resp = await client.post(
                        "https://api.weixin.qq.com/wxa/business/getuserphonenumber",
                        params={"access_token": access_token},
                        json={"code": body.phone_code},
                    )
                    phone_data = phone_resp.json()
                    if phone_data.get("errcode") == 0:
                        phone_number = phone_data["phone_info"]["phoneNumber"]
        except Exception:
            pass

    # Step 3: Find or create user — phone number is the primary identifier
    if phone_number:
        # Find existing user by phone number
        result = await db.execute(
            select(User).where(User.phone == phone_number)
        )
        user = result.scalar_one_or_none()
    else:
        user = None

    if user is None and openid:
        # Fallback: find by openid
        username = f"wx_{openid}"
        result = await db.execute(
            select(User).where(User.username == username)
        )
        user = result.scalar_one_or_none()

    if user is None:
        # Create new user
        username = f"wx_{openid}" if openid else f"wx_phone_{phone_number}"
        user = User(
            username=username,
            password_hash="",
            real_name="微信用户",
            phone=phone_number,
            role=UserRoleEnum.member,
            status=UserStatusEnum.active,
        )
        db.add(user)
        await db.commit()
        await db.refresh(user)
    elif phone_number:
        # Update phone number from WeChat (always use the latest)
        from app.repositories.base import BaseRepository
        await BaseRepository.update(db, user, {"phone": phone_number})

    tokens = auth_service.create_tokens(user)
    tokens["user"] = await _build_profile(user, db)
    return tokens


@router.get("/wechat/status")
async def wechat_status():
    """微信登录是否可用（公开接口，不需要 token）。

    小程序端据此决定要不要显示「微信一键登录」按钮：配置没就绪就隐藏，
    避免用户点了只看到 40013 报错。判定故意严格——AppID 必须是 wx 开头的真实值，
    AppSecret 不能还是 .env.example 里的占位符（your-wechat-app-secret）。
    """
    from app.config import settings

    appid = (settings.WECHAT_APP_ID or "").strip()
    secret = (settings.WECHAT_APP_SECRET or "").strip()
    available = bool(
        appid.startswith("wx")
        and len(appid) >= 16
        and len(secret) >= 16
        and not secret.lower().startswith("your")
    )
    return {"available": available}