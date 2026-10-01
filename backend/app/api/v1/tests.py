"""Test/exam management router — schedule and manage tests."""

from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db, get_panel_admin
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


@router.get("/", response_model=PaginatedResponse[TestResponse])
async def list_tests(
    params: PaginationParams = Depends(),
    status: Optional[TestStatus] = Query(None, description="按考试状态筛选"),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """List all tests with optional status filter (paginated). Admin role required."""
    result = await test_service.get_tests(db, params, status=status)
    return result


@router.post("/", response_model=TestResponse)
async def create_test(
    body: TestCreate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_panel_admin),
):
    """Create a new test. Admin role required."""
    result = await test_service.create_test(db, body, current_user.id)
    return result


@router.get("/{test_id}", response_model=TestResponse)
async def get_test(
    test_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Get a single test by ID. Admin role required."""
    result = await test_service.get_test(db, test_id)
    return result


@router.put("/{test_id}", response_model=TestResponse)
async def update_test(
    test_id: int,
    body: TestUpdate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Update an existing test. Admin role required."""
    result = await test_service.update_test(db, test_id, body)
    return result


@router.delete("/{test_id}", response_model=MessageResponse)
async def delete_test(
    test_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Delete a test. Admin role required."""
    await test_service.delete_test(db, test_id)
    return MessageResponse(message="考试删除成功")


@router.put("/{test_id}/status", response_model=TestResponse)
async def update_test_status(
    test_id: int,
    body: TestStatusUpdate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Update the status of a test (draft/published/ended). Admin role required."""
    result = await test_service.update_status(db, test_id, body.status)
    return result


@router.post("/{test_id}/assignments", response_model=TestResponse)
async def add_test_assignments(
    test_id: int,
    body: TestAssignRequest,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Assign users or organizations to a test. Admin role required."""
    result = await test_service.assign(db, test_id, body)
    return result


@router.delete("/{test_id}/assignments/{assignment_id}", response_model=MessageResponse)
async def remove_test_assignment(
    test_id: int,
    assignment_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Remove a test assignment. Admin role required."""
    assignment = await BaseRepository.get_by_id(db, TestAssignment, assignment_id)
    if assignment is None:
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
