"""Authentication service — login, token management, password changes."""

from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import UnauthorizedException
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)
from app.models.user import User
from app.repositories.base import BaseRepository


async def authenticate(
    db: AsyncSession,
    username: str,
    password: str,
) -> User:
    """Verify credentials and return the user.

    Raises ``UnauthorizedException`` when the username does not exist or
    the password does not match.
    """
    from sqlalchemy import or_
    from sqlalchemy.orm import selectinload
    # 支持「用户名」或「手机号」登录：微信端账号用户名为 wx_xxx，管理员给其设密码后
    # 可直接用手机号从管理后台登录，两边仍是同一条账号记录（不会产生重复账号）。
    login_id = (username or "").strip()
    result = await db.execute(
        select(User)
        .where(or_(User.username == login_id, User.phone == login_id))
        .options(selectinload(User.organization))
    )
    user = result.scalar_one_or_none()

    if user is None:
        raise UnauthorizedException("用户名或密码错误")
    if not verify_password(password, user.password_hash):
        raise UnauthorizedException("用户名或密码错误")

    # Update last login timestamp
    user.last_login_at = datetime.now(timezone.utc)
    await db.commit()
    # Only refresh the server-computed field, preserving eager-loaded relationships
    await db.refresh(user, attribute_names=["last_login_at"])

    return user


def create_tokens(user: User) -> dict:
    """Return a dict with ``access_token``, ``refresh_token``, and
    ``token_type`` keys suitable for a token response."""
    payload = {"sub": str(user.id), "role": user.role.value if hasattr(user.role, "value") else user.role}

    access_token = create_access_token(data=payload)
    refresh_token = create_refresh_token(data=payload)

    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "token_type": "bearer",
    }


async def get_current_user_from_token(
    db: AsyncSession,
    token: str,
) -> User:
    """Decode *token*, look up the user, and return the ORM instance.

    Raises ``UnauthorizedException`` on any failure so the caller always
    gets back a valid user.
    """
    from sqlalchemy.orm import selectinload

    try:
        payload = decode_token(token)
    except Exception:
        raise UnauthorizedException("认证令牌无效或已过期")

    user_id = payload.get("sub")
    if user_id is None:
        raise UnauthorizedException("认证令牌缺少用户标识")

    result = await db.execute(
        select(User)
        .options(selectinload(User.organization))
        .where(User.id == int(user_id))
    )
    user = result.scalar_one_or_none()
    if user is None or user.status.value == "inactive":
        raise UnauthorizedException("用户不存在或已被禁用")

    return user


async def change_password(
    db: AsyncSession,
    user_id: int,
    old_password: str,
    new_password: str,
) -> dict:
    """Verify *old_password*, hash *new_password*, persist, and return a
    success message.

    Raises ``UnauthorizedException`` when the old password is wrong.
    """
    user = await BaseRepository.get_by_id(db, User, user_id)
    if user is None:
        raise UnauthorizedException("用户不存在")

    if not verify_password(old_password, user.password_hash):
        raise UnauthorizedException("原密码错误")

    user.password_hash = hash_password(new_password)
    await db.commit()
    await db.refresh(user)

    return {"message": "密码修改成功"}
