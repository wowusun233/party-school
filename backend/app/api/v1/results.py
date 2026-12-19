"""Test/exam results router — manage test-taking attempts, answers, and results."""

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db
from fastapi import HTTPException
from app.models.test_result import TestResult
from app.schemas.common import PaginatedResponse, PaginationParams
from app.schemas.result import (
    AttemptStartResponse,
    SubmitAnswerRequest,
    TestResultResponse,
)
from app.services import result_service

router = APIRouter(prefix="/tests", tags=["考试与结果"])


# ── Test-taking endpoints (any authenticated user) ──────────────────────────


@router.post("/{test_id}/start", response_model=AttemptStartResponse)
async def start_test(
    test_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Start a new test attempt. Any authenticated user."""
    result = await result_service.start_attempt(db, test_id, current_user.id)
    return result


@router.get("/{test_id}/attempts", response_model=list[dict])
async def list_attempts(
    test_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """List the current user's attempts for a given test. Any authenticated user."""
    query = (
        select(TestResult)
        .where(
            TestResult.test_id == test_id,
            TestResult.user_id == current_user.id,
        )
        .order_by(TestResult.created_at.desc())
    )
    result = await db.execute(query)
    attempts = result.scalars().all()
    return attempts


@router.post("/{test_id}/attempts/{attempt_id}/answers", response_model=dict)
async def submit_answer(
    test_id: int,
    attempt_id: int,
    body: SubmitAnswerRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Submit an answer for a single question during a test attempt. Any authenticated user."""
    result = await result_service.submit_answer(db, attempt_id, body.question_id, body.user_answer)
    return result


@router.post("/{test_id}/attempts/{attempt_id}/submit", response_model=TestResultResponse)
async def submit_test(
    test_id: int,
    attempt_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Finalize and submit the entire test attempt. Any authenticated user."""
    result = await result_service.submit_attempt(db, attempt_id)
    return result


@router.get("/{test_id}/attempts/{attempt_id}/result", response_model=TestResultResponse)
async def get_attempt_result(
    test_id: int,
    attempt_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Get the result of a specific test attempt. Any authenticated user."""
    result = await result_service.get_attempt_result(db, attempt_id, current_user.id)
    return result


# ── Admin result endpoints ──────────────────────────────────────────────────


@router.get("/{test_id}/results", response_model=PaginatedResponse[TestResultResponse])
async def get_test_results(
    test_id: int,
    params: PaginationParams = Depends(),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """List results for a test. 支部书记只能看本组织及下级组织相关考试。"""
    role = current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role)
    if role == "branch_secretary":
        from app.services import org_service, test_service  # noqa: PLC0415

        scope = await org_service.get_subtree_org_ids(db, current_user.org_id)
        if not await test_service.test_in_scope(db, test_id, scope, current_user.id):
            raise HTTPException(status_code=403, detail="只能查看本组织及下级组织的考试结果")
    result = await result_service.get_test_results(db, test_id, params)
    return result


# ── User's own results ──────────────────────────────────────────────────────


@router.get("/results/my", response_model=PaginatedResponse[TestResultResponse])
async def list_my_results(
    params: PaginationParams = Depends(),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """List the current user's own test results (paginated). Any authenticated user."""
    result = await result_service.get_my_results(db, current_user.id, params)
    return result
