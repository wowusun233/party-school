"""Reusable FastAPI dependency callables (auth, roles, permissions)."""

from typing import Any

from fastapi import Depends, Header, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ForbiddenException
from app.core.security import decode_token
from app.database import get_db


# ── Current user ──────────────────────────────────────────────────────────────


async def get_current_user(
    authorization: str = Header(..., description="Bearer <access_token>"),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Decode the JWT from the ``Authorization`` header and return the user
    ORM instance.

    Raises :class:`UnauthorizedException` when the token is missing, expired,
    or invalid, or when the user claimed by the token no longer exists.
    """
    if not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="认证格式错误，需为 Bearer <token>")

    token = authorization.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(status_code=401, detail="缺少认证令牌")

    # Decode (raises JWT errors which we translate).
    try:
        payload = decode_token(token)
    except Exception:
        raise HTTPException(status_code=401, detail="认证令牌无效或已过期")

    user_id = payload.get("sub")
    if user_id is None:
        raise HTTPException(status_code=401, detail="认证令牌缺少用户标识")

    # Import here to avoid circular imports at module level.
    from app.models.user import User  # noqa: E402  # adjust if model path differs
    from sqlalchemy.orm import selectinload

    result = await db.execute(
        select(User).where(User.id == int(user_id)).options(selectinload(User.organization))
    )
    user = result.scalar_one_or_none()

    if user is None or user.status != "active":
        raise HTTPException(status_code=401, detail="用户不存在或已被禁用")

    return user


# ── Role-based access control ─────────────────────────────────────────────────


def require_role(*roles: str):
    """Return a dependency that checks ``current_user.role`` is one of *roles*.

    Usage::

        @router.get("/admin-only")
        async def admin_endpoint(
            user = Depends(get_current_user),
            _ = Depends(require_role("super_admin", "admin")),
        ):
            ...
    """

    async def role_checker(
        current_user: Any = Depends(get_current_user),
    ) -> Any:
        if current_user.role not in roles:
            raise HTTPException(status_code=403, detail="当前角色无权执行此操作")
        return current_user

    return role_checker


# ── Common shortcuts ──────────────────────────────────────────────────────────


get_current_admin = require_role("super_admin", "admin", "branch_secretary")
"""Dependency that allows super-admins, admins, and branch secretaries.

注意：名称容易被误读为「仅管理员」，实际**包含支部书记**。
- 需要「管理后台任一角色」（含支部书记）的场景；或
- 与 get_admin_or_scope_org 配合、由服务层按组织收窄数据的场景（users/tasks/statistics）。
**仅管理员**的场景请用 get_panel_admin，否则支部书记可越权访问其界面上不存在的模块。
"""

get_panel_admin = require_role("super_admin", "admin")
"""仅超级管理员与管理员（**不含支部书记**）。

用于支部书记无权访问的模块：组织维护、内容维护、题库、试卷、考试等。
前端通过菜单/路由隐藏这些模块，后端必须独立强制，否则隐藏只是障眼法
（任何持有账号者可直接调用 API 绕过界面）。
"""

get_panel_user = require_role("super_admin", "admin", "branch_secretary")
"""管理后台任一角色（含支部书记），用于支部书记页面确实需要的只读接口，
如组织树/组织列表下拉、内容列表（学习任务选材）。"""


async def get_admin_or_scope_org(
    current_user: Any = Depends(get_current_admin),
) -> int | None:
    """For branch_secretary, returns their org_id to auto-scope data.
    For super_admin/admin, returns None (no scoping — see all orgs)."""
    from app.models.user import UserRoleEnum
    role = current_user.role.value if hasattr(current_user.role, 'value') else str(current_user.role)
    if role == UserRoleEnum.branch_secretary.value:
        if not current_user.org_id:
            from fastapi import HTTPException
            raise HTTPException(403, "未绑定组织")
        return current_user.org_id
    return None


async def require_super_admin_or_scope(
    current_user: Any = Depends(get_current_user),
) -> bool:
    """Returns True if user is super_admin/admin (full access), False otherwise."""
    from app.models.user import UserRoleEnum
    role = current_user.role.value if hasattr(current_user.role, 'value') else str(current_user.role)
    if role in (UserRoleEnum.super_admin.value, UserRoleEnum.admin.value):
        return True
    return False
