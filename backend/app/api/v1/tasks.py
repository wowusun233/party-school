"""Learning task router — assign study plans to organizations."""

from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_admin_or_scope_org, get_db, require_role
from app.schemas.common import MessageResponse, PaginatedResponse, PaginationParams
from app.schemas.task import (
    TaskContentAdd,
    TaskContentOrder,
    TaskCreate,
    TaskResponse,
    TaskStatus,
    TaskStatusUpdate,
    TaskUpdate,
)
from app.services import task_service

router = APIRouter(prefix="/tasks", tags=["学习任务"])


@router.get("/", response_model=PaginatedResponse[TaskResponse])
async def list_tasks(
    params: PaginationParams = Depends(),
    org_id: Optional[int] = Query(None, description="按组织筛选"),
    keyword: Optional[str] = Query(None, description="搜索关键词"),
    status: Optional[TaskStatus] = Query(None, description="按任务状态筛选"),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """List learning tasks with filters (paginated). branch_secretary only sees own org."""
    # branch_secretary is ALWAYS scoped to their own org (ignore any org_id filter)
    effective_org = scope_org if scope_org is not None else org_id
    result = await task_service.get_tasks(db, params, org_id=effective_org, keyword=keyword, status=status)
    return result


@router.post("/", response_model=TaskResponse)
async def create_task(
    body: TaskCreate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """Create a new learning task. branch_secretary auto-assigns to own org."""
    if scope_org is not None:
        # branch_secretary: force to own org
        body.org_id = scope_org
    elif body.org_id is None:
        # super_admin/admin must select an org
        raise HTTPException(status_code=422, detail="请选择所属组织")
    result = await task_service.create_task(db, body, current_user.id)
    return result


@router.get("/{task_id}", response_model=TaskResponse)
async def get_task(
    task_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Get a single learning task by ID. Any authenticated user. Non-admin users only see published content."""
    from app.models.learning_content import ContentStatusEnum as ContentPubStatus
    from app.models.user import UserRoleEnum

    result = await task_service.get_task(db, task_id)

    # Filter archived/draft content for non-admin users (miniprogram)
    user_role = current_user.role.value if hasattr(current_user.role, 'value') else str(current_user.role)
    if user_role not in (UserRoleEnum.super_admin.value, UserRoleEnum.admin.value):
        from app.core.exceptions import NotFoundException
        if not current_user.org_id or current_user.org_id != result.org_id or result.status == "draft":
            raise NotFoundException("学习任务不存在")
        return (await task_service.personal_tasks(db, [result], current_user.id))[0]

    return result


@router.put("/{task_id}", response_model=TaskResponse)
async def update_task(
    task_id: int,
    body: TaskUpdate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """Update a learning task. branch_secretary can only update own org's tasks."""
    task = await task_service.get_task(db, task_id)
    if scope_org is not None and task.org_id != scope_org:
        raise HTTPException(status_code=403, detail="只能操作本支部的学习任务")
    result = await task_service.update_task(db, task_id, body)
    return result


@router.delete("/{task_id}", response_model=MessageResponse)
async def delete_task(
    task_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """Delete a learning task. branch_secretary can only delete own org's tasks."""
    task = await task_service.get_task(db, task_id)
    if scope_org is not None and task.org_id != scope_org:
        raise HTTPException(status_code=403, detail="只能操作本支部的学习任务")
    await task_service.delete_task(db, task_id)
    return MessageResponse(message="学习任务删除成功")


@router.put("/{task_id}/status", response_model=TaskResponse)
async def update_task_status(
    task_id: int,
    body: TaskStatusUpdate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """Update task status. branch_secretary can only modify own org's tasks."""
    task = await task_service.get_task(db, task_id)
    if scope_org is not None and task.org_id != scope_org:
        raise HTTPException(status_code=403, detail="只能操作本支部的学习任务")
    result = await task_service.update_task_status(db, task_id, body.status)
    return result


@router.post("/{task_id}/contents", response_model=TaskResponse)
async def add_task_contents(
    task_id: int,
    body: TaskContentAdd,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
):
    """Add content items to a learning task. Admin role required."""
    result = await task_service.add_contents(db, task_id, body.content_ids)
    return result


@router.delete("/{task_id}/contents/{content_id}", response_model=MessageResponse)
async def remove_task_content(
    task_id: int,
    content_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
):
    """Remove a content item from a learning task. Admin role required."""
    await task_service.remove_content(db, task_id, content_id)
    return MessageResponse(message="任务内容移除成功")


@router.put("/{task_id}/contents/order", response_model=MessageResponse)
async def reorder_task_contents(
    task_id: int,
    body: TaskContentOrder,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
):
    """Reorder content items within a learning task. Admin role required."""
    await task_service.reorder_contents(db, task_id, body)
    return MessageResponse(message="排序更新成功")


@router.get("/my/list", response_model=PaginatedResponse[TaskResponse])
async def list_my_tasks(
    params: PaginationParams = Depends(),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """List active learning tasks for the current user's branch, with personal progress."""
    result = await task_service.get_user_tasks(db, current_user.org_id, current_user.id, params)
    return result
