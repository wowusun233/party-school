"""Learning record router — track user study progress."""

from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db
from app.schemas.common import PaginatedResponse, PaginationParams
from app.schemas.record import RecordCreate, RecordResponse
from app.schemas.task import TaskProgressResponse
from app.services import record_service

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
):
    """Get progress summary for a task — per-user completion stats. Admin role required."""
    result = await record_service.get_task_summary(db, task_id)
    return result
