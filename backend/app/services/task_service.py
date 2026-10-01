"""Learning task service — CRUD, content associations, and user task views."""

from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import BadRequestException, NotFoundException
from app.core.pagination import PaginationParams, paginate
from app.models.learning_content import LearningContent
from app.models.learning_record import (
    LearningRecord,
    RecordStatusEnum,
)
from app.models.learning_task import (
    LearningTask,
    TaskContentItem,
    TaskStatusEnum,
)
from app.models.organization import Organization
from app.repositories.base import BaseRepository
from app.schemas.task import (
    TaskContentAdd,
    TaskContentOrder,
    TaskCreate,
    TaskUpdate,
)


async def get_tasks(
    db: AsyncSession,
    params: PaginationParams,
    org_id: Optional[int] = None,
    status: Optional[TaskStatusEnum] = None,
    keyword: Optional[str] = None,
) -> dict[str, Any]:
    """Return a paginated list of learning tasks with optional keyword search."""
    query = (
        select(LearningTask)
        .options(
            selectinload(LearningTask.organization),
            selectinload(LearningTask.content_items).selectinload(
                TaskContentItem.content
            ),
        )
    )

    if keyword:
        query = query.where(LearningTask.title.ilike(f"%{keyword}%"))
    if org_id is not None:
        query = query.where(LearningTask.org_id == org_id)
    if status is not None:
        query = query.where(LearningTask.status == status)

    query = query.order_by(LearningTask.created_at.desc())

    return await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )


async def get_task(db: AsyncSession, task_id: int) -> LearningTask:
    """Return a single task with its content items or raise ``NotFoundException``."""
    result = await db.execute(
        select(LearningTask)
        .options(
            selectinload(LearningTask.organization),
            selectinload(LearningTask.content_items)
            .selectinload(TaskContentItem.content),
        )
        .where(LearningTask.id == task_id)
    )
    task = result.scalar_one_or_none()
    if task is None:
        raise NotFoundException("学习任务不存在")
    return task


async def create_task(
    db: AsyncSession,
    data: TaskCreate,
    user_id: int,
) -> LearningTask:
    """Create a new learning task with content items."""
    # Validate org
    org = await BaseRepository.get_by_id(db, Organization, data.org_id)
    if org is None:
        raise BadRequestException("所属组织不存在")

    task = LearningTask(
        title=data.title,
        description=data.description,
        org_id=data.org_id,
        assigned_by=user_id,
        start_date=data.start_date,
        end_date=data.end_date,
        is_mandatory=data.is_mandatory,
        status=TaskStatusEnum.draft,
    )
    task = await BaseRepository.create(db, task)

    # Add content items
    if data.content_ids:
        for idx, content_id in enumerate(data.content_ids):
            content = await BaseRepository.get_by_id(db, LearningContent, content_id)
            if content is None:
                raise BadRequestException(f"学习内容 ID {content_id} 不存在")
            item = TaskContentItem(
                task_id=task.id,
                content_id=content_id,
                sort_order=idx,
            )
            db.add(item)
        await db.commit()

    # Reload with eager-loaded relationships for Pydantic serialization
    result = await db.execute(
        select(LearningTask)
        .options(
            selectinload(LearningTask.organization),
            selectinload(LearningTask.content_items).selectinload(
                TaskContentItem.content
            ),
        )
        .where(LearningTask.id == task.id)
    )
    return result.scalar_one()


async def update_task(
    db: AsyncSession,
    task_id: int,
    data: TaskUpdate,
) -> LearningTask:
    """Update a learning task with only provided fields, including content sync."""
    from sqlalchemy import delete as sa_delete

    task = await BaseRepository.get_by_id(db, LearningTask, task_id)
    if task is None:
        raise NotFoundException("学习任务不存在")

    values: dict[str, Any] = {}

    if data.title is not None:
        values["title"] = data.title
    if data.description is not None:
        values["description"] = data.description
    if data.org_id is not None:
        org = await BaseRepository.get_by_id(db, Organization, data.org_id)
        if org is None:
            raise BadRequestException("所属组织不存在")
        values["org_id"] = data.org_id
    if data.start_date is not None:
        values["start_date"] = data.start_date
    if data.end_date is not None:
        values["end_date"] = data.end_date
    if data.is_mandatory is not None:
        values["is_mandatory"] = data.is_mandatory
    if data.status is not None:
        from app.models.learning_task import TaskStatusEnum
        values["status"] = data.status

    if values:
        task = await BaseRepository.update(db, task, values)

    # Sync content items when content_ids is explicitly provided
    if data.content_ids is not None:
        # Query existing content items directly (avoid async lazy-load issues)
        existing_result = await db.execute(
            select(TaskContentItem).where(TaskContentItem.task_id == task_id)
        )
        existing_items = existing_result.scalars().all()
        existing_ids = {item.content_id for item in existing_items}
        new_ids = set(data.content_ids)

        # Delete removed items
        removed_ids = existing_ids - new_ids
        if removed_ids:
            await db.execute(
                sa_delete(TaskContentItem).where(
                    TaskContentItem.task_id == task_id,
                    TaskContentItem.content_id.in_(removed_ids),
                )
            )

        # Add new items (with sort_order continuing from max existing)
        added_ids = new_ids - existing_ids
        if added_ids:
            max_sort = max(
                (item.sort_order for item in existing_items), default=-1
            )
            for content_id in data.content_ids:
                if content_id in added_ids:
                    content = await BaseRepository.get_by_id(
                        db, LearningContent, content_id
                    )
                    if content is None:
                        raise BadRequestException(
                            f"学习内容 ID {content_id} 不存在"
                        )
                    max_sort += 1
                    db.add(
                        TaskContentItem(
                            task_id=task_id,
                            content_id=content_id,
                            sort_order=max_sort,
                        )
                    )

        await db.commit()

    # Reload with eager-loaded relationships
    result = await db.execute(
        select(LearningTask)
        .options(
            selectinload(LearningTask.organization),
            selectinload(LearningTask.content_items).selectinload(
                TaskContentItem.content
            ),
        )
        .where(LearningTask.id == task_id)
    )
    return result.scalar_one()


async def delete_task(db: AsyncSession, task_id: int) -> dict:
    """Delete a learning task and its content items (cascade handles items)."""
    task = await BaseRepository.get_by_id(db, LearningTask, task_id)
    if task is None:
        raise NotFoundException("学习任务不存在")

    await BaseRepository.delete(db, task)
    return {"message": "学习任务删除成功"}


async def update_task_status(
    db: AsyncSession,
    task_id: int,
    status: TaskStatusEnum,
) -> LearningTask:
    """Update only the status of a learning task."""
    task = await BaseRepository.get_by_id(db, LearningTask, task_id)
    if task is None:
        raise NotFoundException("学习任务不存在")

    result = await BaseRepository.update(db, task, {"status": status})
    # Reload with eager-loaded relationships for Pydantic serialization
    reloaded = await db.execute(
        select(LearningTask)
        .options(
            selectinload(LearningTask.organization),
            selectinload(LearningTask.content_items).selectinload(
                TaskContentItem.content
            ),
        )
        .where(LearningTask.id == result.id)
    )
    return reloaded.scalar_one()


async def add_contents(
    db: AsyncSession,
    task_id: int,
    content_ids: list[int],
) -> LearningTask:
    """Add content items to an existing task."""
    task = await get_task(db, task_id)

    existing_content_ids = {item.content_id for item in task.content_items}
    max_sort = max(
        (item.sort_order for item in task.content_items), default=-1
    )

    for content_id in content_ids:
        if content_id in existing_content_ids:
            continue
        content = await BaseRepository.get_by_id(db, LearningContent, content_id)
        if content is None:
            raise BadRequestException(f"学习内容 ID {content_id} 不存在")
        max_sort += 1
        item = TaskContentItem(
            task_id=task_id,
            content_id=content_id,
            sort_order=max_sort,
        )
        db.add(item)

    await db.commit()
    result = await db.execute(
        select(LearningTask)
        .options(
            selectinload(LearningTask.organization),
            selectinload(LearningTask.content_items).selectinload(
                TaskContentItem.content
            ),
        )
        .where(LearningTask.id == task_id)
    )
    return result.scalar_one()


async def remove_content(
    db: AsyncSession,
    task_id: int,
    content_id: int,
) -> LearningTask:
    """Remove a single content item from a task."""
    task = await get_task(db, task_id)

    result = await db.execute(
        select(TaskContentItem).where(
            TaskContentItem.task_id == task_id,
            TaskContentItem.content_id == content_id,
        )
    )
    item = result.scalar_one_or_none()
    if item is None:
        raise NotFoundException("该任务中未找到此学习内容")

    await db.delete(item)
    await db.commit()
    result = await db.execute(
        select(LearningTask)
        .options(
            selectinload(LearningTask.organization),
            selectinload(LearningTask.content_items).selectinload(
                TaskContentItem.content
            ),
        )
        .where(LearningTask.id == task_id)
    )
    return result.scalar_one()


async def reorder_contents(
    db: AsyncSession,
    task_id: int,
    items: TaskContentOrder,
) -> LearningTask:
    """Reorder content items within a task."""
    task = await get_task(db, task_id)

    item_map = {item.content_id: item for item in task.content_items}

    for order_item in items.items:
        if order_item.content_id in item_map:
            item_map[order_item.content_id].sort_order = order_item.sort_order

    await db.commit()
    result = await db.execute(
        select(LearningTask)
        .options(
            selectinload(LearningTask.organization),
            selectinload(LearningTask.content_items).selectinload(
                TaskContentItem.content
            ),
        )
        .where(LearningTask.id == task_id)
    )
    return result.scalar_one()


async def get_user_tasks(
    db: AsyncSession,
    org_id: int,
    user_id: int,
    params: PaginationParams,
) -> dict[str, Any]:
    """Return active tasks assigned to a user's branch (org) with per-user progress. Only active tasks are visible to users."""
    from sqlalchemy import func as sa_func

    query = (
        select(LearningTask)
        .options(
            selectinload(LearningTask.organization),
            selectinload(LearningTask.content_items).selectinload(
                TaskContentItem.content
            ),
        )
        .where(LearningTask.org_id == org_id)
        .where(LearningTask.status == TaskStatusEnum.active)
        .order_by(LearningTask.created_at.desc())
    )

    result = await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )

    # Filter out archived/draft content — miniprogram users should only see published items
    from app.models.learning_content import ContentStatusEnum as ContentPubStatus
    for task in result["items"]:
        task.content_items = [
            ci for ci in task.content_items
            if ci.content and ci.content.status == ContentPubStatus.published
        ]

    # Compute per-task progress for the current user
    task_ids = [t.id for t in result["items"]]
    if task_ids:
        progress_query = (
            select(
                LearningRecord.task_id,
                sa_func.count(LearningRecord.id).label("completed"),
            )
            .where(
                LearningRecord.user_id == user_id,
                LearningRecord.task_id.in_(task_ids),
                LearningRecord.status == RecordStatusEnum.completed,
            )
            .group_by(LearningRecord.task_id)
        )
        progress_rows = (await db.execute(progress_query)).all()
        progress_map = {row.task_id: row.completed for row in progress_rows}

        # Convert ORM objects to dicts via Pydantic so we can inject progress fields
        from app.schemas.task import TaskResponse as TaskResponseSchema

        enriched: list[dict[str, Any]] = []
        for task in result["items"]:
            task_dict = TaskResponseSchema.model_validate(task, from_attributes=True).model_dump()
            completed = progress_map.get(task.id, 0)
            total = task.content_count
            task_dict["my_completed_count"] = completed
            task_dict["my_progress_percent"] = round((completed / total) * 100) if total > 0 else 0
            enriched.append(task_dict)
        result["items"] = enriched

    return result
