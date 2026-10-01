"""User management router — CRUD and batch operations for party-school members."""

from typing import Optional

from fastapi import APIRouter, Body, Depends, File, Query, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_admin_or_scope_org, get_db, require_role
from app.schemas.common import MessageResponse, PaginatedResponse, PaginationParams
from app.schemas.user import (
    UserBatchImportResponse,
    UserCreate,
    UserResponse,
    UserRole,
    UserStatus,
    UserUpdate,
)
from app.services import user_service

router = APIRouter(prefix="/users", tags=["人员管理"])


@router.get("/", response_model=PaginatedResponse[UserResponse])
async def list_users(
    params: PaginationParams = Depends(),
    keyword: Optional[str] = Query(None, description="搜索关键词"),
    org_id: Optional[int] = Query(None, description="按组织筛选"),
    role: Optional[UserRole] = Query(None, description="按角色筛选"),
    status: Optional[UserStatus] = Query(None, description="按状态筛选"),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """List users with optional filters (paginated). branch_secretary only sees their own org."""
    # branch_secretary is ALWAYS scoped to their own org (ignore any org_id filter)
    effective_org = scope_org if scope_org is not None else org_id
    result = await user_service.get_users(db, params, keyword=keyword, org_id=effective_org, role=role, status=status)
    return result


@router.post("/", response_model=UserResponse)
async def create_user(
    body: UserCreate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(require_role("super_admin", "admin")),
):
    """Create a new user. super_admin / admin only."""
    result = await user_service.create_user(db, body)
    return result


@router.get("/{user_id}", response_model=UserResponse)
async def get_user(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Get a single user by ID. 本人或管理员可读；其他情况返回 403。"""
    # 返回体里有手机号/邮箱/角色/组织，不能让任意登录用户遍历 id 拿到别人的资料
    from app.core.exceptions import ForbiddenException  # noqa: PLC0415

    if user_id != current_user.id and current_user.role not in (
        UserRole.super_admin,
        UserRole.admin,
    ):
        raise ForbiddenException("无权查看其他党员的信息")
    result = await user_service.get_user(db, user_id)
    return result


@router.put("/{user_id}", response_model=UserResponse)
async def update_user(
    user_id: int,
    body: UserUpdate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(require_role("super_admin", "admin")),
):
    """Update an existing user. super_admin / admin only."""
    result = await user_service.update_user(db, user_id, body)
    return result


@router.delete("/{user_id}", response_model=MessageResponse)
async def delete_user(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    _super=Depends(require_role("super_admin")),
):
    """Delete a user. Super-admin only."""
    await user_service.delete_user(db, user_id)
    return MessageResponse(message="用户删除成功")


@router.post("/batch-import", response_model=UserBatchImportResponse)
async def batch_import_users(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(require_role("super_admin", "admin")),
):
    """Batch-import users from an Excel or CSV file. super_admin / admin only."""
    import io
    file_bytes = await file.read()
    result = await user_service.batch_import(db, io.BytesIO(file_bytes))
    return result


@router.put("/{user_id}/role", response_model=UserResponse)
async def update_user_role(
    user_id: int,
    role: UserRole = Body(..., embed=True),
    db: AsyncSession = Depends(get_db),
    _super=Depends(require_role("super_admin")),
):
    """Update a user's role. Super-admin only."""
    result = await user_service.change_role(db, user_id, role)
    return result


@router.post("/{user_id}/reset-password", response_model=MessageResponse)
async def reset_user_password(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(require_role("super_admin", "admin")),
):
    """Reset a user's password. super_admin / admin only."""
    new_password = await user_service.reset_password(db, user_id)
    return MessageResponse(message=f"密码已重置，新密码为: {new_password}")
