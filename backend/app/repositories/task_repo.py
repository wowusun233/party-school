"""Learning task repository."""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.learning_task import (
    LearningTask,
    TaskContentItem,
    TaskStatusEnum,
)
from app.repositories.base import BaseRepository


class TaskRepository:
    """Async repository for LearningTask entities."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_by_id(self, task_id: int) -> Optional[LearningTask]:
        """Return task with eager loaded org, content_items, and assigner."""
        result = await self.db.execute(
            select(LearningTask)
            .options(
                selectinload(LearningTask.organization),
                selectinload(LearningTask.content_items).selectinload(
                    TaskContentItem.content
                ),
                selectinload(LearningTask.assigner),
            )
            .where(LearningTask.id == task_id)
        )
        return result.scalar_one_or_none()

    async def get_all(
        self,
        skip: int = 0,
        limit: int = 100,
        org_id: Optional[int] = None,
        status: Optional[TaskStatusEnum] = None,
    ) -> list[LearningTask]:
        query = select(LearningTask).options(
            selectinload(LearningTask.organization),
            selectinload(LearningTask.assigner),
        )

        if org_id is not None:
            query = query.where(LearningTask.org_id == org_id)
        if status is not None:
            query = query.where(LearningTask.status == status)

        query = query.offset(skip).limit(limit).order_by(LearningTask.created_at.desc())
        result = await self.db.execute(query)
        return list(result.scalars().all())

    async def create(self, task: LearningTask) -> LearningTask:
        return await BaseRepository.create(self.db, task)

    async def update(
        self, task: LearningTask, values: dict[str, Any]
    ) -> LearningTask:
        return await BaseRepository.update(self.db, task, values)

    async def delete(self, task: LearningTask) -> None:
        await BaseRepository.delete(self.db, task)

    async def add_contents(
        self, task_id: int, content_ids: list[int]
    ) -> list[TaskContentItem]:
        """Bulk-add content items to a task."""
        items = [
            TaskContentItem(task_id=task_id, content_id=cid)
            for cid in content_ids
        ]
        self.db.add_all(items)
        await self.db.commit()
        for item in items:
            await self.db.refresh(item)
        return items

    async def remove_content(self, task_id: int, content_id: int) -> None:
        """Remove a single content item from a task."""
        await self.db.execute(
            delete(TaskContentItem).where(
                TaskContentItem.task_id == task_id,
                TaskContentItem.content_id == content_id,
            )
        )
        await self.db.commit()

    async def reorder_contents(
        self, task_id: int, items: list[dict[str, Any]]
    ) -> None:
        """Update ``sort_order`` for each item in the list.

        Each dict in *items* is expected to contain ``content_id`` and
        ``sort_order`` keys.
        """
        for item in items:
            await self.db.execute(
                update(TaskContentItem)
                .where(
                    TaskContentItem.task_id == task_id,
                    TaskContentItem.content_id == item["content_id"],
                )
                .values(sort_order=item["sort_order"])
            )
        await self.db.commit()

    async def get_user_tasks(
        self, org_id: int, skip: int = 0, limit: int = 100
    ) -> list[LearningTask]:
        """Return active tasks for a given organization (user's branch)."""
        result = await self.db.execute(
            select(LearningTask)
            .options(
                selectinload(LearningTask.organization),
                selectinload(LearningTask.assigner),
            )
            .where(
                LearningTask.org_id == org_id,
                LearningTask.status == TaskStatusEnum.active,
            )
            .offset(skip)
            .limit(limit)
            .order_by(LearningTask.created_at.desc())
        )
        return list(result.scalars().all())
