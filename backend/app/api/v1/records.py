"""Learning record router — track user study progress."""

from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db
from app.schemas.common import PaginatedResponse, PaginationParams
from app.schemas.record import (
    HeartbeatRequest,
    LeaderboardResponse,
    OrgLeaderboardResponse,
    MyStudyStats,
    RecordCreate,
    RecordResponse,
)
from app.schemas.task import TaskProgressResponse
from app.services import record_service
from app.services.org_scope import resolve_org_filter, scope_ids

router = APIRouter(prefix="/records", tags=["学习记录"])


@router.post("", response_model=RecordResponse)
@router.post("/", response_model=RecordResponse)
async def create_record(
    body: RecordCreate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Create or update a learning record (e.g., start watching, update progress). Any authenticated user."""
    result = await record_service.start_or_update_record(db, current_user.id, body)
    return result


@router.post("/heartbeat", response_model=RecordResponse)
async def study_heartbeat(
    body: HeartbeatRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """学习心跳。服务端按"有效时长 + 阅读比例"重算进度与完成状态。

    客户端只上报事实（滚到哪、过了多久），进度与完成判定在服务端完成，
    因此"划到底"不再等于 100%。
    """
    return await record_service.heartbeat(
        db,
        current_user.id,
        body.content_id,
        body.task_id,
        body.elapsed_seconds,
        body.read_ratio,
    )


@router.get("/leaderboard", response_model=LeaderboardResponse)
async def get_leaderboard(
    period: str = Query(default="week", pattern="^(day|week|month|all)$"),
    scope: str = Query(default="all", pattern="^(all|org)$"),
    limit: int = Query(default=50, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """学习排行榜：经验值 = 完成篇数 × 10 + 有效学习分钟。"""
    return await record_service.get_leaderboard(
        db, current_user, period=period, scope=scope, limit=limit
    )


@router.get("/leaderboard/orgs", response_model=OrgLeaderboardResponse)
async def get_org_leaderboard(
    period: str = Query(default="week", pattern="^(day|week|month|all)$"),
    limit: int = Query(default=50, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """支部排行榜：按人均经验值排序，附总积分与人数。"""
    return await record_service.get_org_leaderboard(
        db, current_user, period=period, limit=limit
    )


@router.get("/stats/my", response_model=MyStudyStats)
async def get_my_stats(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """我的学习概览：今日/本周/累计时长、完成数、经验值。"""
    return await record_service.get_my_stats(db, current_user.id)


@router.get("/my", response_model=PaginatedResponse[RecordResponse])
async def list_my_records(
    task_id: Optional[int] = Query(default=None, description="只返回该任务下的学习记录"),
    params: PaginationParams = Depends(),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """List the current user's learning records (paginated). Any authenticated user.

    Pass ``task_id`` to narrow the result to a single task — the task-detail page
    needs every record of the task it is showing, not the tail of the whole history.
    """
    result = await record_service.get_user_records(
        db, current_user.id, params, task_id=task_id
    )
    return result


@router.get("/task/{task_id}/summary", response_model=list[TaskProgressResponse])
async def get_task_progress_summary(
    task_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    org_id: int | None = None,
):
    scope = await resolve_org_filter(db, _admin, org_id)
    return await record_service.get_task_summary(db, task_id, allowed_orgs=scope_ids(scope))
