"""Learning record service — progress tracking, start/update, summaries."""

from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import BadRequestException, NotFoundException
from app.core.pagination import PaginationParams, paginate
from app.models.learning_content import LearningContent
from app.models.learning_record import (
    LearningRecord,
    RecordStatusEnum,
)
from app.models.learning_task import LearningTask
from app.models.organization import Organization
from app.models.user import User
from app.repositories.base import BaseRepository
from app.schemas.record import RecordCreate


async def start_or_update_record(
    db: AsyncSession,
    user_id: int,
    data: RecordCreate,
) -> LearningRecord:
    """Start a new learning record or update an existing one.

    If a record with the same user_id, content_id, and task_id already
    exists, update its duration and progress. Otherwise create a new one.
    """
    # Find existing record
    result = await db.execute(
        select(LearningRecord).where(
            LearningRecord.user_id == user_id,
            LearningRecord.content_id == data.content_id,
            LearningRecord.task_id == data.task_id,
        )
    )
    record = result.scalar_one_or_none()

    if record is not None:
        # Update existing
        record.duration_seconds += data.duration_seconds
        record.progress_percent = max(
            float(record.progress_percent), float(data.progress_percent)
        )

        if record.progress_percent >= 100.0:
            record.status = RecordStatusEnum.completed
            if record.completed_at is None:
                record.completed_at = datetime.now(timezone.utc)

        await db.commit()
        # Reload with eager-loaded content + task
        result = await db.execute(
            select(LearningRecord)
            .options(selectinload(LearningRecord.content), selectinload(LearningRecord.task))
            .where(LearningRecord.id == record.id)
        )
        return result.scalar_one()

    # Create new
    progress = float(data.progress_percent)
    status = RecordStatusEnum.completed if progress >= 100.0 else RecordStatusEnum.in_progress

    record = LearningRecord(
        user_id=user_id,
        content_id=data.content_id,
        task_id=data.task_id,
        duration_seconds=data.duration_seconds,
        progress_percent=progress,
        status=status,
        started_at=datetime.now(timezone.utc),
        completed_at=datetime.now(timezone.utc) if progress >= 100.0 else None,
    )
    record = await BaseRepository.create(db, record)
    # Reload with eager-loaded content + task for Pydantic serialization
    result = await db.execute(
        select(LearningRecord)
        .options(selectinload(LearningRecord.content), selectinload(LearningRecord.task))
        .where(LearningRecord.id == record.id)
    )
    return result.scalar_one()


async def get_user_records(
    db: AsyncSession,
    user_id: int,
    params: PaginationParams,
    task_id: Optional[int] = None,
) -> dict[str, Any]:
    """Return a paginated list of a user's learning records.

    When ``task_id`` is given, only that task's records are returned. Callers that
    need one task's progress (e.g. the task-detail page) then no longer depend on
    those records happening to fall inside a page of the user's whole history.
    """
    query = (
        select(LearningRecord)
        .options(
            selectinload(LearningRecord.content),
            selectinload(LearningRecord.task),
        )
        .where(LearningRecord.user_id == user_id)
        .order_by(LearningRecord.updated_at.desc())
    )

    if task_id is not None:
        query = query.where(LearningRecord.task_id == task_id)

    return await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )


async def get_task_summary(
    db: AsyncSession,
    task_id: int,
) -> list[dict[str, Any]]:
    """Return learning progress summary per user for a given task."""
    task = await BaseRepository.get_by_id(db, LearningTask, task_id)
    if task is None:
        raise NotFoundException("学习任务不存在")

    # Total content items in this task — query directly to avoid async lazy-load
    from app.models.learning_task import TaskContentItem
    count_result = await db.execute(
        select(func.count(TaskContentItem.id)).where(TaskContentItem.task_id == task_id)
    )
    total_items = count_result.scalar() or 0

    # Get all records for this task, grouped by user
    result = await db.execute(
        select(
            LearningRecord.user_id,
            User.real_name,
            Organization.name,
            func.sum(
                func.if_(
                    LearningRecord.status == RecordStatusEnum.completed, 1, 0
                )
            ).label("completed"),
            func.max(LearningRecord.progress_percent).label("max_progress"),
        )
        .join(User, User.id == LearningRecord.user_id)
        .outerjoin(Organization, Organization.id == User.org_id)
        .where(LearningRecord.task_id == task_id)
        .group_by(LearningRecord.user_id, User.real_name, Organization.name)
    )

    summaries = []
    for row in result:
        completed = int(row.completed) if row.completed else 0
        summaries.append({
            "user_id": row.user_id,
            "real_name": row.real_name,
            "org_name": row.name or "",
            "completed_count": completed,
            "total_count": total_items,
            "progress_percent": float(row.max_progress) if row.max_progress else 0.0,
        })

    return summaries
