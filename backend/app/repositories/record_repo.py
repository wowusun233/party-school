"""Learning record repository."""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.learning_record import LearningRecord, RecordStatusEnum
from app.models.learning_task import LearningTask, TaskContentItem
from app.repositories.base import BaseRepository


class RecordRepository:
    """Async repository for LearningRecord entities."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_by_id(self, record_id: int) -> Optional[LearningRecord]:
        result = await self.db.execute(
            select(LearningRecord)
            .options(
                selectinload(LearningRecord.user),
                selectinload(LearningRecord.content),
                selectinload(LearningRecord.task),
            )
            .where(LearningRecord.id == record_id)
        )
        return result.scalar_one_or_none()

    async def get_user_content_record(
        self, user_id: int, content_id: int, task_id: Optional[int] = None
    ) -> Optional[LearningRecord]:
        """Return the existing record for a user+content+task combination, or None."""
        query = select(LearningRecord).where(
            LearningRecord.user_id == user_id,
            LearningRecord.content_id == content_id,
        )
        if task_id is not None:
            query = query.where(LearningRecord.task_id == task_id)
        result = await self.db.execute(query)
        return result.scalar_one_or_none()

    async def create(self, record: LearningRecord) -> LearningRecord:
        return await BaseRepository.create(self.db, record)

    async def update(
        self, record: LearningRecord, values: dict[str, Any]
    ) -> LearningRecord:
        return await BaseRepository.update(self.db, record, values)

    async def get_user_records(
        self, user_id: int, skip: int = 0, limit: int = 100
    ) -> list[LearningRecord]:
        """Return paginated records for a user."""
        result = await self.db.execute(
            select(LearningRecord)
            .options(
                selectinload(LearningRecord.content),
                selectinload(LearningRecord.task),
            )
            .where(LearningRecord.user_id == user_id)
            .offset(skip)
            .limit(limit)
            .order_by(LearningRecord.updated_at.desc())
        )
        return list(result.scalars().all())

    async def get_task_records(self, task_id: int) -> list[LearningRecord]:
        """Return all learning records for a given task."""
        result = await self.db.execute(
            select(LearningRecord)
            .options(
                selectinload(LearningRecord.user),
                selectinload(LearningRecord.content),
            )
            .where(LearningRecord.task_id == task_id)
            .order_by(LearningRecord.user_id)
        )
        return list(result.scalars().all())

    async def get_task_summary(self, task_id: int) -> list[dict[str, Any]]:
        """Return per-user summary for a task: real_name, completed_count,
        total_count, progress_percent.

        The query counts how many content items exist for the task (total)
        and how many records each user has completed.
        """
        # Total content items in the task
        total_result = await self.db.execute(
            select(func.count(TaskContentItem.id)).where(
                TaskContentItem.task_id == task_id
            )
        )
        total_count = total_result.scalar() or 0

        # Per-user completed records
        from app.models.user import User

        user_agg_result = await self.db.execute(
            select(
                User.id.label("user_id"),
                User.real_name.label("real_name"),
                func.count(LearningRecord.id).label("completed_count"),
            )
            .join(LearningRecord, LearningRecord.user_id == User.id)
            .where(
                LearningRecord.task_id == task_id,
                LearningRecord.status == RecordStatusEnum.completed,
            )
            .group_by(User.id, User.real_name)
        )

        rows = user_agg_result.mappings().all()
        summary: list[dict[str, Any]] = []
        for row in rows:
            completed = row["completed_count"] or 0
            progress = (completed / total_count * 100) if total_count > 0 else 0.0
            summary.append(
                {
                    "user_id": row["user_id"],
                    "real_name": row["real_name"],
                    "completed_count": completed,
                    "total_count": total_count,
                    "progress_percent": round(progress, 2),
                }
            )
        return summary
