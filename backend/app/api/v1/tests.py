"""Test/exam management router — schedule and manage tests."""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db, get_panel_admin, get_panel_user
from app.models.test import TestAssignment
from app.repositories.base import BaseRepository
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

router = APIRouter(prefix="/tests", tags=["考试管理"])

def _role(user) -> str:
    r = getattr(user, "role", "")
    return r.value if hasattr(r, "value") else str(r)


async def _scope_ids(db: AsyncSession, current_user) -> set[int] | None:
    """支部书记返回本组织子树 id；管理员返回 None。"""
    if _role(current_user) != "branch_secretary":
        return None
    from app.services import org_service  # noqa: PLC0415

    return await org_service.get_subtree_org_ids(db, getattr(current_user, "org_id", None))


async def _ensure_test_scope(db: AsyncSession, current_user, test_id: int) -> None:
    scope_ids = await _scope_ids(db, current_user)
    if scope_ids is None:
        return
    ok = await test_service.test_in_scope(db, test_id, scope_ids, current_user.id)
    if not ok:
        raise HTTPException(status_code=403, detail="只能管理本组织及下级组织的考试")


async def _validate_assignees(db: AsyncSession, scope_ids: set[int], assignee_type: str, assignee_ids: list[int]) -> None:
    if assignee_type not in ("org", "user"):
        raise HTTPException(status_code=400, detail="发放类型只能是组织或人员")
    if not assignee_ids:
        raise HTTPException(status_code=400, detail="请选择发放范围")
    if assignee_type == "org":
        bad = [i for i in assignee_ids if i not in scope_ids]
        if bad:
            raise HTTPException(status_code=403, detail="只能发给本组织及下级组织")
        return
    from app.models.user import User  # noqa: PLC0415

    rows = (await db.execute(select(User.id, User.org_id).where(User.id.in_(assignee_ids)))).all()
    found = {r[0]: r[1] for r in rows}
    for uid in assignee_ids:
        if uid not in found:
            raise HTTPException(status_code=400, detail=f"用户 ID {uid} 不存在")
        if found[uid] not in scope_ids:
            raise HTTPException(status_code=403, detail="只能发给本组织及下级组织的人员")



@router.get("/", response_model=PaginatedResponse[TestResponse])
async def list_tests(
    params: PaginationParams = Depends(),
    status: Optional[TestStatus] = Query(None, description="按考试状态筛选"),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """List tests. branch_secretary 只能看到发给本组织/下级组织（或自己创建）的考试。"""
    scope_ids = await _scope_ids(db, current_user)
    if scope_ids is None:
        return await test_service.get_tests(db, params, status=status)
    return await test_service.get_tests(
        db, params, status=status, scope_org_ids=scope_ids, creator_id=current_user.id
    )


@router.post("/", response_model=TestResponse)
async def create_test(
    body: TestCreate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Create a new test. 支部书记只能发给本组织及下级组织的组织/人员。"""
    scope_ids = await _scope_ids(db, current_user)
    if scope_ids is not None:
        await _validate_assignees(db, scope_ids, body.assignee_type, body.assignee_ids)
    result = await test_service.create_test(db, body, current_user.id)
    return result


@router.get("/{test_id}", response_model=TestResponse)
async def get_test(
    test_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Get a single test by ID. Admin role required."""
    await _ensure_test_scope(db, current_user, test_id)
    result = await test_service.get_test(db, test_id)
    return result


@router.put("/{test_id}", response_model=TestResponse)
async def update_test(
    test_id: int,
    body: TestUpdate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Update an existing test. Admin role required."""
    await _ensure_test_scope(db, current_user, test_id)
    result = await test_service.update_test(db, test_id, body)
    return result


@router.delete("/{test_id}", response_model=MessageResponse)
async def delete_test(
    test_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Delete a test. Admin role required."""
    await _ensure_test_scope(db, current_user, test_id)
    await test_service.delete_test(db, test_id)
    return MessageResponse(message="考试删除成功")


@router.put("/{test_id}/status", response_model=TestResponse)
async def update_test_status(
    test_id: int,
    body: TestStatusUpdate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Update the status of a test (draft/published/ended). Admin role required."""
    scope = await _scope_ids(db, current_user)
    if scope is not None:
        # A single in-scope assignment is enough to see the exam, but a
        # status change affects everyone. Check all recipients in batches.
        exam = await test_service.get_test(db, test_id)
        if not exam.assignments:
            raise HTTPException(status_code=403, detail="请先确认考试范围")
        by_kind: dict[str, list[int]] = {}
        for assignment in exam.assignments:
            kind = getattr(assignment.assignee_type, "value", assignment.assignee_type)
            by_kind.setdefault(kind, []).append(assignment.assignee_id)
        for kind, recipients in by_kind.items():
            await _validate_assignees(db, scope, kind, recipients)
    result = await test_service.update_status(db, test_id, body.status)
    return result


@router.post("/{test_id}/assignments", response_model=TestResponse)
async def add_test_assignments(
    test_id: int,
    body: TestAssignRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Assign users or organizations to a test. Admin role required."""
    await _ensure_test_scope(db, current_user, test_id)
    scope_ids = await _scope_ids(db, current_user)
    if scope_ids is not None:
        await _validate_assignees(db, scope_ids, body.assignee_type, body.assignee_ids)
    result = await test_service.assign(db, test_id, body)
    return result


@router.delete("/{test_id}/assignments/{assignment_id}", response_model=MessageResponse)
async def remove_test_assignment(
    test_id: int,
    assignment_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Remove a test assignment. Admin role required."""
    await _ensure_test_scope(db, current_user, test_id)
    assignment = await BaseRepository.get_by_id(db, TestAssignment, assignment_id)
    if assignment is None or assignment.test_id != test_id:
        from app.core.exceptions import NotFoundException
        raise NotFoundException("考试分配不存在")
    await BaseRepository.delete(db, assignment)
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
