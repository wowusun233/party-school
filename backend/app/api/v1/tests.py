"""Test/exam management router — schedule and manage tests."""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db
from app.schemas.common import MessageResponse, PaginatedResponse, PaginationParams
from app.schemas.test import (
    MyTestResponse,
    TestAssignRequest,
    TestCreate,
    TestResponse,
    TestStatus,
    TestStatusUpdate,
    TestUpdate,
)
from app.services import test_service
from app.services.org_scope import resolve_org_filter, scope_ids

router = APIRouter(prefix="/tests", tags=["考试管理"])


async def _validate_assignees(db: AsyncSession, scope: set[int], assignee_type: str, assignee_ids: list[int]) -> None:
    if assignee_type not in ("org", "user"):
        raise HTTPException(status_code=400, detail="发放类型只能是组织或人员")
    if not assignee_ids:
        raise HTTPException(status_code=400, detail="请选择发放范围")
    if assignee_type == "org":
        bad = [i for i in assignee_ids if i not in scope]
        if bad:
            raise HTTPException(status_code=403, detail="只能发给本组织及下级组织")
        return
    from app.models.user import User  # noqa: PLC0415

    allowed = await db.scalars(select(User.id).where(User.id.in_(assignee_ids), User.org_id.in_(scope)))
    if set(allowed) != set(assignee_ids):
        raise HTTPException(status_code=403, detail="只能发给本组织及下级组织的人员")


@router.get("/", response_model=PaginatedResponse[TestResponse])
async def list_tests(
    params: PaginationParams = Depends(),
    org_id: int | None = None,
    status: Optional[TestStatus] = Query(None, description="按考试状态筛选"),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """按接收组织筛选，默认视图也保留本人创建的考试。"""
    scope = scope_ids(await resolve_org_filter(db, current_user, org_id))
    return await test_service.get_tests(
        db, params, status=status, scope_org_ids=scope,
        creator_id=current_user.id if scope is not None and org_id is None else None,
        secretary_id=current_user.id if current_user.role == "branch_secretary" else None,
    )


@router.post("/", response_model=TestResponse)
async def create_test(
    body: TestCreate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Create a new test. 支部书记只能发给本组织及下级组织的组织/人员。"""
    scope = scope_ids(await resolve_org_filter(db, current_user))
    if scope is not None:
        await _validate_assignees(db, scope, body.assignee_type, body.assignee_ids)
    result = await test_service.create_test(db, body, current_user.id)
    return await test_service.exam_view(db, result, scope)


@router.get("/{test_id}", response_model=TestResponse)
async def get_test(
    test_id: int,
    org_id: int | None = None,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Get a single test by ID. Admin role required."""
    scope = scope_ids(await test_service.resolve_exam_scope(db, current_user, test_id, org_id))
    result = await test_service.get_test(db, test_id)
    secretary_id = current_user.id if current_user.role == "branch_secretary" else None
    return await test_service.exam_view(db, result, scope, secretary_id)


@router.put("/{test_id}", response_model=TestResponse)
async def update_test(
    test_id: int,
    body: TestUpdate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Update an existing test. Admin role required."""
    scope = await test_service.check_exam_write(db, current_user, test_id)
    result = await test_service.update_test(db, test_id, body)
    return await test_service.exam_view(db, result, scope)


@router.delete("/{test_id}", response_model=MessageResponse)
async def delete_test(
    test_id: int,
    draft_only: bool = False,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Delete a test. Admin role required."""
    await test_service.check_exam_write(db, current_user, test_id)
    await test_service.delete_test(db, test_id, draft_only=draft_only)
    return MessageResponse(message="考试删除成功")


@router.put("/{test_id}/status", response_model=TestResponse)
async def update_test_status(
    test_id: int,
    body: TestStatusUpdate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Update the status of a test (draft/published/ended). Admin role required."""
    scope = await test_service.check_exam_write(db, current_user, test_id, require_assigned=True)
    result = await test_service.update_status(db, test_id, body.status)
    return await test_service.exam_view(db, result, scope)


@router.post("/{test_id}/assignments", response_model=TestResponse)
async def add_test_assignments(
    test_id: int,
    body: TestAssignRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Assign users or organizations to a test. Admin role required."""
    scope = await test_service.check_exam_write(db, current_user, test_id)
    if scope is not None:
        await _validate_assignees(db, scope, body.assignee_type, body.assignee_ids)
    result = await test_service.assign(db, test_id, body)
    return await test_service.exam_view(db, result, scope)


@router.delete("/{test_id}/assignments/{assignment_id}", response_model=MessageResponse)
async def remove_test_assignment(
    test_id: int,
    assignment_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Remove a test assignment. Admin role required."""
    await test_service.check_exam_write(db, current_user, test_id)
    await test_service.remove_assignment(db, test_id, assignment_id)
    return MessageResponse(message="考试分配移除成功")


@router.get("/my/list", response_model=PaginatedResponse[MyTestResponse])
async def list_my_tests(
    params: PaginationParams = Depends(),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """List tests assigned to the current user. Any authenticated user."""
    result = await test_service.get_user_tests(db, current_user.id, current_user.org_id, params)
    return result
