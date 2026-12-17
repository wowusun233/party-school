"""浙里办统一单点登录（SSO）适配层。

移动端 H5 在浙里办容器内通过 ``ZWJSBridge.ssoTicket`` 获取一次性
ticketId；后端用 IRS 下发的 appId + AK/SK 调浙里办 SSO 接口换取用户信息，
再按手机号 / 浙里办 userId 绑定本地党员账号。

官方文档：
《“浙里办”统一单点登录接入指引（20230316）》
- access_token: /restapi/prod/IC33000020220329000007/uc/sso/access_token
- getUserInfo:  /restapi/prod/IC33000020220329000008/uc/sso/getUserInfo
- 请求头：X-BG-HMAC-SIGNATURE / -ALGORITHM / -ACCESS-KEY / -DATE-TIME
- 签名串：METHOD\\nURI\\nQUERY\\nAK\\nDATE\\n
- ⚠️ 文档正文写 HMAC-SHA256-HEX，但官方 Java 示例实际发送 Base64；
  这里默认按示例走 Base64，可用 ZHELIBAN_SIGNATURE_ENCODING=hex 切换。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
from datetime import datetime, timezone
from email.utils import formatdate
from urllib.parse import parse_qsl, quote_plus, urlsplit

import httpx
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.security import hash_password
from app.models.user import User, UserRoleEnum, UserStatusEnum

# 联调 / 生产地址（官方文档中的固定路径）
TEST_BASE = "https://ibcdsg.zj.gov.cn:8443/restapi/prod"
PROD_BASE = "https://bcdsg.zj.gov.cn:8443/restapi/prod"
ACCESS_TOKEN_PATH = "/IC33000020220329000007/uc/sso/access_token"
USERINFO_PATH = "/IC33000020220329000008/uc/sso/getUserInfo"


def _base_url() -> str:
    return PROD_BASE if settings.ZHELIBAN_ENV.lower() == "prod" else TEST_BASE


def access_token_url() -> str:
    return settings.ZHELIBAN_ACCESS_TOKEN_URL or (_base_url() + ACCESS_TOKEN_PATH)


def userinfo_url() -> str:
    return settings.ZHELIBAN_USERINFO_URL or (_base_url() + USERINFO_PATH)


def _java_urlencode(value: str) -> str:
    """近似 Java URLEncoder + 官方示例里的替换规则。

    只有带 query 的接口才需要；当前两个 SSO 接口都是 POST JSON，query 为空。
    """
    encoded = quote_plus(str(value), safe="")
    return (
        encoded.replace("%2B", "%20")
        .replace("+", "%20")
        .replace("%21", "!")
        .replace("%27", "'")
        .replace("%28", "(")
        .replace("%29", ")")
        .replace("%7E", "~")
        .replace("%25", "%")
    )


def canonical_query(query: str | None) -> str:
    """按官方示例规范化 query：先按 key=value 排序，再逐项编码。"""
    if not query:
        return ""
    pairs = parse_qsl(query, keep_blank_values=True)
    pairs.sort(key=lambda kv: f"{kv[0]}={kv[1]}")
    return "&".join(
        f"{quote_plus(str(k), safe='')}={_java_urlencode(v)}" for k, v in pairs
    )


def build_signing_string(method: str, url: str, access_key: str, date: str) -> str:
    """构造官方要求的 signing_string（路径必须以 / 开头）。"""
    path = urlsplit(url).path
    return f"{method.upper()}\n{path}\n{canonical_query(urlsplit(url).query)}\n{access_key}\n{date}\n"


def sign(
    method: str,
    url: str,
    access_key: str,
    secret_key: str,
    date: str | None = None,
) -> dict[str, str]:
    """生成浙里办要求的 4 个签名 Header。"""
    date = date or formatdate(usegmt=True)
    message = build_signing_string(method, url, access_key, date)
    digest = hmac.new(
        secret_key.encode("utf-8"), message.encode("utf-8"), hashlib.sha256
    ).digest()
    if settings.ZHELIBAN_SIGNATURE_ENCODING.lower() == "hex":
        signature = digest.hex()
    else:
        signature = base64.b64encode(digest).decode("ascii")
    return {
        "Content-Type": "application/json",
        "X-BG-HMAC-SIGNATURE": signature,
        "X-BG-HMAC-ALGORITHM": "hmac-sha256",
        "X-BG-HMAC-ACCESS-KEY": access_key,
        "X-BG-DATE-TIME": date,
    }


def status_info() -> dict:
    """给前端判断是否展示「模拟免登」/ 真实 SSO。"""
    return {
        "enabled": bool(
            settings.ZHELIBAN_APP_ID
            and settings.ZHELIBAN_ACCESS_KEY
            and settings.ZHELIBAN_SECRET_KEY
        ),
        "mock": bool(settings.ZHELIBAN_MOCK),
        "env": settings.ZHELIBAN_ENV,
        "signature_encoding": settings.ZHELIBAN_SIGNATURE_ENCODING,
    }


async def _post_signed(url: str, payload: dict) -> dict:
    """带签名 POST；失败统一转成可读的 HTTPException。"""
    if not (settings.ZHELIBAN_ACCESS_KEY and settings.ZHELIBAN_SECRET_KEY):
        raise HTTPException(
            status_code=503,
            detail="浙里办单点登录未配置（缺少 AK/SK）",
        )

    headers = sign(
        "POST", url, settings.ZHELIBAN_ACCESS_KEY, settings.ZHELIBAN_SECRET_KEY
    )
    try:
        async with httpx.AsyncClient(
            timeout=settings.ZHELIBAN_TIMEOUT,
            verify=settings.ZHELIBAN_VERIFY_TLS,
        ) as client:
            resp = await client.post(url, json=payload, headers=headers)
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"连接浙里办单点登录服务失败（{type(exc).__name__}）",
        ) from exc

    if resp.status_code != 200:
        raise HTTPException(
            status_code=502,
            detail=f"浙里办单点登录服务返回 HTTP {resp.status_code}",
        )

    try:
        data = resp.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=502, detail="浙里办单点登录服务返回格式异常"
        ) from exc

    if not isinstance(data, dict):
        raise HTTPException(status_code=502, detail="浙里办单点登录服务返回格式异常")

    success = data.get("success")
    if success is not True and str(success).lower() != "true":
        raise HTTPException(
            status_code=401,
            detail=data.get("errorMsg")
            or data.get("errorCode")
            or "浙里办登录失败",
        )
    return data


async def exchange_ticket(ticket_id: str) -> str:
    """用一次性 ticket 换 accessToken。"""
    if not ticket_id or not ticket_id.strip():
        raise HTTPException(status_code=400, detail="缺少浙里办登录票据")
    if not settings.ZHELIBAN_APP_ID:
        raise HTTPException(
            status_code=503, detail="浙里办单点登录未配置（缺少 appId）"
        )

    data = await _post_signed(
        access_token_url(),
        {"ticketId": ticket_id.strip(), "appId": settings.ZHELIBAN_APP_ID},
    )
    token = (data.get("data") or {}).get("accessToken")
    if not token:
        raise HTTPException(status_code=401, detail="浙里办未返回访问令牌")
    return token


async def get_user_info(access_token: str) -> dict:
    """用 accessToken 换取个人用户信息（personInfo）。"""
    data = await _post_signed(userinfo_url(), {"token": access_token})
    payload = data.get("data") or {}
    user_type = str(payload.get("userType") or "PERSON").upper()
    if user_type and user_type != "PERSON":
        raise HTTPException(
            status_code=403, detail="浙里办当前登录的是法人用户，请使用个人身份登录"
        )
    info = payload.get("personInfo") or payload
    if not isinstance(info, dict) or not info.get("userId"):
        raise HTTPException(status_code=401, detail="浙里办未返回个人用户信息")
    return info


async def _find_or_create_user(db: AsyncSession, info: dict) -> User:
    """按浙里办 userId 优先、手机号兜底绑定本地账号。"""
    zlb_id = str(info.get("userId") or "").strip() or None
    phone = str(info.get("phone") or "").strip() or None
    real_name = str(info.get("userName") or "浙里办用户").strip()[:50]

    user: User | None = None
    if zlb_id:
        result = await db.execute(
            select(User).where(User.zheliban_user_id == zlb_id)
        )
        user = result.scalar_one_or_none()

    if user is None and phone:
        result = await db.execute(select(User).where(User.phone == phone))
        user = result.scalar_one_or_none()

    if user is not None and user.status == UserStatusEnum.inactive:
        raise HTTPException(status_code=403, detail="该账号已被禁用，请联系管理员")

    if user is None:
        base_username = f"zlb_{zlb_id or phone or secrets.token_hex(4)}"[:40]
        username = base_username
        suffix = 1
        while True:
            exists = await db.execute(
                select(User.id).where(User.username == username)
            )
            if exists.scalar_one_or_none() is None:
                break
            username = f"{base_username}_{suffix}"[:50]
            suffix += 1

        user = User(
            username=username,
            # 浙里办用户没有本地密码；给一个随机 Argon2 值，禁止密码登录
            password_hash=hash_password(secrets.token_urlsafe(32)),
            real_name=real_name,
            phone=phone,
            role=UserRoleEnum.member,
            status=UserStatusEnum.active,
            zheliban_user_id=zlb_id,
        )
        db.add(user)
        await db.flush()
    else:
        if zlb_id and not user.zheliban_user_id:
            user.zheliban_user_id = zlb_id
        if real_name and (not user.real_name or user.real_name == "浙里办用户"):
            user.real_name = real_name
        if phone and not user.phone:
            user.phone = phone

    user.last_login_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(user)
    return user


async def _mock_user(db: AsyncSession, ticket_id: str) -> User:
    """演示模式：不调用浙里办，直接登录到本地党员账号。

    ticket_id 支持 ``mock:用户名`` 指定账号；否则用 ZHELIBAN_MOCK_USER，
    找不到就取第一个启用的党员账号。
    """
    wanted = ""
    if ticket_id.startswith("mock:"):
        wanted = ticket_id.split(":", 1)[1].strip()
    wanted = wanted or settings.ZHELIBAN_MOCK_USER

    user: User | None = None
    if wanted:
        result = await db.execute(select(User).where(User.username == wanted))
        user = result.scalar_one_or_none()

    if user is None:
        result = await db.execute(
            select(User)
            .where(
                User.role == UserRoleEnum.member,
                User.status == UserStatusEnum.active,
            )
            .order_by(User.id)
            .limit(1)
        )
        user = result.scalar_one_or_none()

    if user is None:
        user = User(
            username="zlb_demo",
            password_hash=hash_password(secrets.token_urlsafe(32)),
            real_name="浙里办演示党员",
            role=UserRoleEnum.member,
            status=UserStatusEnum.active,
        )
        db.add(user)
        await db.flush()

    if user.status == UserStatusEnum.inactive:
        raise HTTPException(status_code=403, detail="演示账号已被禁用")

    user.last_login_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(user)
    return user


async def login_with_ticket(db: AsyncSession, ticket_id: str) -> User:
    """H5 登录入口：mock 模式直接返回演示账号，否则走真实 SSO。"""
    if settings.ZHELIBAN_MOCK:
        return await _mock_user(db, ticket_id)
    token = await exchange_ticket(ticket_id)
    info = await get_user_info(token)
    return await _find_or_create_user(db, info)
