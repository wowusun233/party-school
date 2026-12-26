"""Learning content service — CRUD with tag syncing and status management."""

import logging
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import BadRequestException, ConflictException, NotFoundException
from app.models.policy import PolicyRevision
from app.core.pagination import PaginationParams, paginate
from app.models.learning_content import (
    ContentCategory,
    ContentStatusEnum,
    ContentTagMapping,
    ContentTypeEnum,
    LearningContent,
    Tag,
)
from app.repositories.base import BaseRepository
from app.schemas.content import ContentCreate, ContentUpdate
from app.services.knowledge.indexer import reindex_content
from app.services.video_cover import extract_cover


async def get_contents(
    db: AsyncSession,
    params: PaginationParams,
    content_type: Optional[ContentTypeEnum] = None,
    category_id: Optional[int] = None,
    status: Optional[ContentStatusEnum] = None,
    keyword: Optional[str] = None,
) -> dict[str, Any]:
    """Return a paginated list of learning contents with optional filters."""
    query = (
        select(LearningContent)
        .options(
            selectinload(LearningContent.category),
            selectinload(LearningContent.tags),
        )
    )

    if content_type is not None:
        query = query.where(LearningContent.content_type == content_type)
    if category_id is not None:
        query = query.where(LearningContent.category_id == category_id)
    if status is not None:
        query = query.where(LearningContent.status == status)
    if keyword:
        query = query.where(
            or_(
                LearningContent.title.like(f"%{keyword}%"),
                LearningContent.summary.like(f"%{keyword}%"),
            )
        )

    query = query.order_by(LearningContent.created_at.desc())

    return await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )


async def get_content(
    db: AsyncSession, content_id: int, increment_view: bool = True
) -> LearningContent:
    """Return a single content with its tags.

    When ``increment_view`` is True (default), the view count is atomically
    incremented.  Admin edit/update flows pass ``increment_view=False`` so
    that only actual learner views from the mini-program count.
    """
    result = await db.execute(
        select(LearningContent)
        .options(
            selectinload(LearningContent.category),
            selectinload(LearningContent.tags),
        )
        .where(LearningContent.id == content_id)
    )
    content = result.scalar_one_or_none()
    if content is None:
        raise NotFoundException("学习内容不存在")

    if increment_view:
        # Increment view count (update DB directly to avoid race conditions)
        from sqlalchemy import update as sa_update
        await db.execute(
            sa_update(LearningContent)
            .where(LearningContent.id == content_id)
            .values(view_count=LearningContent.view_count + 1)
        )
        await db.commit()

    # Reload content to get updated view_count with fresh session state
    result = await db.execute(
        select(LearningContent)
        .options(
            selectinload(LearningContent.category),
            selectinload(LearningContent.tags),
        )
        .where(LearningContent.id == content_id)
    )
    return result.scalar_one()


async def _sync_tags(
    db: AsyncSession,
    content: LearningContent,
    tag_ids: list[int],
) -> None:
    """Replace all tag mappings for *content* with the given *tag_ids*."""
    from sqlalchemy import delete as sa_delete

    # Remove existing mappings via SQL (avoids lazy-loading tag_mappings)
    await db.execute(
        sa_delete(ContentTagMapping).where(
            ContentTagMapping.content_id == content.id
        )
    )

    # Create new mappings
    for tag_id in tag_ids:
        tag = await BaseRepository.get_by_id(db, Tag, tag_id)
        if tag is None:
            raise BadRequestException(f"标签 ID {tag_id} 不存在")
        mapping = ContentTagMapping(content_id=content.id, tag_id=tag_id)
        db.add(mapping)


def _kind(content) -> str:
    """内容类型字符串（枚举或原生字符串都兼容）。"""
    ct = getattr(content, "content_type", "")
    return getattr(ct, "value", str(ct)) or ""


async def _reindex_quietly(db: AsyncSession, content_id: int) -> None:
    """重建该篇的知识索引。**失败只 warning，绝不影响内容保存。**

    这是 RAG 侧的兜底：索引坏了最坏是检索不到新内容，
    而如果让它把发布流程搞崩，就是事故。
    """
    try:
        await reindex_content(db, content_id)
    except Exception as exc:  # noqa: BLE001
        logging.getLogger(__name__).warning("[rag] 重建索引失败(不影响保存) content_id=%s: %s", content_id, exc)


async def create_content(
    db: AsyncSession,
    data: ContentCreate,
    user_id: int,
) -> LearningContent:
    """Create a new learning content with tag mappings."""
    if data.category_id:
        category = await BaseRepository.get_by_id(db, ContentCategory, data.category_id)
        if category is None:
            raise BadRequestException("内容分类不存在")

    content = LearningContent(
        title=data.title,
        content_type=data.content_type,
        category_id=data.category_id,
        cover_image_url=data.cover_image_url,
        body_text=data.body_text,
        video_url=data.video_url,
        video_duration=data.video_duration,
        summary=data.summary,
        source=data.source,
        is_public=data.is_public,
        status=ContentStatusEnum.draft,
        created_by=user_id,
    )
    content = await BaseRepository.create(db, content)

    # 视频没有封面时，抽首帧自动生成（失败不影响保存）
    if _kind(content) == "video" and not content.cover_image_url:
        cover = extract_cover(content.video_url or "", content.id)
        if cover:
            content.cover_image_url = cover
            await db.commit()
            await db.refresh(content)

    # Create tag mappings
    if data.tag_ids:
        for tag_id in data.tag_ids:
            tag = await BaseRepository.get_by_id(db, Tag, tag_id)
            if tag is None:
                raise BadRequestException(f"标签 ID {tag_id} 不存在")
            mapping = ContentTagMapping(content_id=content.id, tag_id=tag_id)
            db.add(mapping)
        await db.commit()

    # Reload with eager-loaded relationships for Pydantic serialization
    result = await db.execute(
        select(LearningContent)
        .options(
            selectinload(LearningContent.category),
            selectinload(LearningContent.tags),
        )
        .where(LearningContent.id == content.id)
    )
    await _reindex_quietly(db, content.id)
    return result.scalar_one()


async def update_content(
    db: AsyncSession,
    content_id: int,
    data: ContentUpdate,
) -> LearningContent:
    """Update a learning content and optionally sync tags."""
    content = await get_content(db, content_id, increment_view=False)

    values: dict[str, Any] = {}

    if data.title is not None:
        values["title"] = data.title
    if data.content_type is not None:
        values["content_type"] = data.content_type
    if data.category_id is not None:
        category = await BaseRepository.get_by_id(db, ContentCategory, data.category_id)
        if category is None:
            raise BadRequestException("内容分类不存在")
        values["category_id"] = data.category_id
    if data.cover_image_url is not None:
        values["cover_image_url"] = data.cover_image_url
    if data.body_text is not None:
        values["body_text"] = data.body_text
    if data.video_url is not None:
        values["video_url"] = data.video_url
    if data.video_duration is not None:
        values["video_duration"] = data.video_duration
    if data.summary is not None:
        values["summary"] = data.summary
    if data.source is not None:
        values["source"] = data.source
    if data.is_public is not None:
        values["is_public"] = data.is_public

    if values:
        content = await BaseRepository.update(db, content, values)

    # Sync tags if provided
    if data.tag_ids is not None:
        await _sync_tags(db, content, data.tag_ids)
        await db.commit()

    # Reload with eager-loaded relationships
    result = await db.execute(
        select(LearningContent)
        .options(
            selectinload(LearningContent.category),
            selectinload(LearningContent.tags),
        )
        .where(LearningContent.id == content.id)
    )
    await _reindex_quietly(db, content.id)
    return result.scalar_one()


async def delete_content(db: AsyncSession, content_id: int) -> dict:
    """Delete a learning content record."""
    content = await BaseRepository.get_by_id(db, LearningContent, content_id)
    if content is None:
        raise NotFoundException("学习内容不存在")

    if await db.scalar(select(PolicyRevision.id).where(PolicyRevision.content_id == content_id).limit(1)):
        raise ConflictException("该原文已关联修订记录，需保留访问范围。可将原文下架。")
    # SQLite 旧连接可能未启用外键级联，显式解绑，避免 ID 复用串联资料。
    from app.models.adaptive import PointMaterial
    from sqlalchemy import delete
    await db.execute(delete(PointMaterial).where(PointMaterial.content_id == content_id))
    await BaseRepository.delete(db, content)
    return {"message": "学习内容删除成功"}


async def update_content_status(
    db: AsyncSession,
    content_id: int,
    status: ContentStatusEnum,
) -> LearningContent:
    """Update the status of a content. Sets published_at when publishing."""
    content = await BaseRepository.get_by_id(db, LearningContent, content_id)
    if content is None:
        raise NotFoundException("学习内容不存在")

    values: dict[str, Any] = {"status": status}
    if status == ContentStatusEnum.published and content.published_at is None:
        values["published_at"] = datetime.now(timezone.utc)

    rel = await BaseRepository.update(db, content, values)
    # Reload with eager-loaded relationships
    result = await db.execute(
        select(LearningContent)
        .options(
            selectinload(LearningContent.category),
            selectinload(LearningContent.tags),
        )
        .where(LearningContent.id == rel.id)
    )
    await _reindex_quietly(db, rel.id)
    return result.scalar_one()


async def get_public_contents(
    db: AsyncSession,
    params: PaginationParams,
    keyword: Optional[str] = None,
) -> dict[str, Any]:
    """Return a paginated list of published public contents. Optionally filtered by keyword."""
    query = (
        select(LearningContent)
        .options(
            selectinload(LearningContent.category),
            selectinload(LearningContent.tags),
        )
        .where(
            LearningContent.status == ContentStatusEnum.published,
            LearningContent.is_public == True,  # noqa: E712
        )
    )

    if keyword and keyword.strip():
        query = query.where(LearningContent.title.like(f"%{keyword.strip()}%"))

    query = query.order_by(LearningContent.published_at.desc())

    return await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )


async def get_contents_for_me(
    db: AsyncSession,
    user_org_id: Optional[int],
    params: PaginationParams,
) -> dict[str, Any]:
    """Return a unified feed: public contents + task-assigned contents for the user's org.

    Deduplicates by content ID. Public contents take priority in ordering.
    """
    from app.models.learning_task import LearningTask, TaskContentItem, TaskStatusEnum

    # Collect content IDs from active tasks for the user's org
    task_content_ids: set[int] = set()
    if user_org_id is not None:
        task_result = await db.execute(
            select(TaskContentItem.content_id)
            .join(LearningTask, LearningTask.id == TaskContentItem.task_id)
            .where(
                LearningTask.org_id == user_org_id,
                LearningTask.status == TaskStatusEnum.active,
            )
        )
        task_content_ids = {row[0] for row in task_result}

    # Get public published contents
    public_query = (
        select(LearningContent)
        .options(
            selectinload(LearningContent.category),
            selectinload(LearningContent.tags),
        )
        .where(
            LearningContent.status == ContentStatusEnum.published,
            LearningContent.is_public == True,  # noqa: E712
        )
    )

    # Get task-assigned contents (that aren't already public)
    task_contents: list[LearningContent] = []
    if task_content_ids:
        task_query = (
            select(LearningContent)
            .options(
                selectinload(LearningContent.category),
                selectinload(LearningContent.tags),
            )
            .where(
                LearningContent.id.in_(task_content_ids),
                LearningContent.status == ContentStatusEnum.published,
            )
            .order_by(LearningContent.published_at.desc())
        )
        task_result = await db.execute(task_query)
        task_contents = list(task_result.scalars().all())

    # Combine: public first, then task-only (deduplicated)
    public_result = await db.execute(public_query.order_by(LearningContent.published_at.desc()))
    public_contents = list(public_result.scalars().all())
    public_ids = {c.id for c in public_contents}

    # Task contents not already in public
    extra_contents = [c for c in task_contents if c.id not in public_ids]
    combined = public_contents + extra_contents

    # Manual pagination
    total = len(combined)
    start = (params.page - 1) * params.page_size
    end = start + params.page_size
    items = combined[start:end]

    return {
        "items": items,
        "total": total,
        "page": params.page,
        "page_size": params.page_size,
        "total_pages": max((total + params.page_size - 1) // params.page_size, 1),
    }


async def with_progress(db, contents, uid, task_id=None):
    from app.models.learning_record import LearningRecord as Record
    from app.services.record_service import progress_facts
    rows = await db.scalars(select(Record).where(Record.user_id == uid, Record.task_id == task_id,
                           Record.content_id.in_([c.id for c in contents])).order_by(Record.id))
    by_content = {r.content_id:r for r in rows}
    for c in contents:
        c.study = progress_facts(c, by_content.get(c.id))
