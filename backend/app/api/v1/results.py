"""Test/exam results router — manage test-taking attempts, answers, and results."""

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db
from app.models.test_result import TestResult
from app.schemas.common import PaginatedResponse, PaginationParams
from app.schemas.result import (
    AttemptStartResponse,
    SubmitAnswerRequest,
    TestResultResponse,
)
from app.services import result_service, test_service
from app.services.org_scope import scope_ids

router = APIRouter(prefix="/tests", tags=["考试与结果"])


async def _check_attempt(db: AsyncSession, test_id: int, attempt_id: int, user_id: int) -> None:
    owned = await db.scalar(select(TestResult.id).where(
        TestResult.id == attempt_id, TestResult.test_id == test_id, TestResult.user_id == user_id
    ))
    if owned is None:
        raise HTTPException(status_code=404, detail="未找到本人的本场答题记录")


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
    return await result_service.list_attempts(db, test_id, current_user.id)


@router.post("/{test_id}/attempts/{attempt_id}/answers", response_model=dict)
async def submit_answer(
    test_id: int,
    attempt_id: int,
    body: SubmitAnswerRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Submit an answer for a single question during a test attempt. Any authenticated user."""
    await _check_attempt(db, test_id, attempt_id, current_user.id)
    result = await result_service.submit_answer(db, attempt_id, body.question_id, body.user_answer)
    # 写入判分结果供交卷统计，答题期间只告知保存状态。
    return {k: result[k] for k in ("id", "question_id", "message")}


@router.post("/{test_id}/attempts/{attempt_id}/submit", response_model=TestResultResponse)
async def submit_test(
    test_id: int,
    attempt_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Finalize and submit the entire test attempt. Any authenticated user."""
    await _check_attempt(db, test_id, attempt_id, current_user.id)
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
    await _check_attempt(db, test_id, attempt_id, current_user.id)
    result = await result_service.get_attempt_result(db, attempt_id, current_user.id)
    return result


# ── Admin result endpoints ──────────────────────────────────────────────────


@router.get("/{test_id}/results", response_model=PaginatedResponse[TestResultResponse])
async def get_test_results(
    test_id: int,
    org_id: int | None = None,
    params: PaginationParams = Depends(),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """按授权组织和可选的直属组织筛选考生，再分页。"""
    selection = await test_service.resolve_exam_scope(db, current_user, test_id, org_id)
    return await result_service.get_test_results(db, test_id, params, scope_org_ids=scope_ids(selection))


@router.get("/{test_id}/results/export")
async def export_test_results(
    test_id: int,
    org_id: int | None = None,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """导出与成绩列表同一范围的所有考试记录。"""
    selection = await test_service.resolve_exam_scope(db, current_user, test_id, org_id)
    data = await result_service.export_test_results(db, test_id, selection)
    return Response(
        content=data,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename=exam-{test_id}-results.xlsx"},
    )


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
