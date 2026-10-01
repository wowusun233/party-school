"""Learning content repository."""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.learning_content import (
    ContentStatusEnum,
    ContentTypeEnum,
    LearningContent,
)
from app.repositories.base import BaseRepository


class ContentRepository:
    """Async repository for LearningContent entities."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_by_id(self, content_id: int) -> Optional[LearningContent]:
        """Return content with eager loaded category and tags."""
        result = await self.db.execute(
            select(LearningContent)
            .options(
                selectinload(LearningContent.category),
                selectinload(LearningContent.tags),
            )
            .where(LearningContent.id == content_id)
        )
        return result.scalar_one_or_none()

    async def get_all(
        self,
        skip: int = 0,
        limit: int = 100,
        content_type: Optional[ContentTypeEnum] = None,
        category_id: Optional[int] = None,
        status: Optional[ContentStatusEnum] = None,
        keyword: Optional[str] = None,
        is_public: Optional[bool] = None,
    ) -> list[LearningContent]:
        """Return paginated content with optional filters.

        ``keyword`` searches the *title* column using LIKE.
        """
        query = select(LearningContent).options(
            selectinload(LearningContent.category),
            selectinload(LearningContent.tags),
        )

        if content_type is not None:
            query = query.where(LearningContent.content_type == content_type)
        if category_id is not None:
            query = query.where(LearningContent.category_id == category_id)
        if status is not None:
            query = query.where(LearningContent.status == status)
        if keyword:
            query = query.where(LearningContent.title.like(f"%{keyword}%"))
        if is_public is not None:
            query = query.where(LearningContent.is_public == is_public)

        query = query.offset(skip).limit(limit).order_by(LearningContent.created_at.desc())
        result = await self.db.execute(query)
        return list(result.scalars().all())

    async def create(self, content: LearningContent) -> LearningContent:
        return await BaseRepository.create(self.db, content)

    async def update(
        self, content: LearningContent, values: dict[str, Any]
    ) -> LearningContent:
        return await BaseRepository.update(self.db, content, values)

    async def delete(self, content: LearningContent) -> None:
        """Hard-delete the content."""
        await BaseRepository.delete(self.db, content)

    async def get_public_contents(
        self, skip: int = 0, limit: int = 100
    ) -> list[LearningContent]:
        """Return published, public content."""
        result = await self.db.execute(
            select(LearningContent)
            .options(
                selectinload(LearningContent.category),
                selectinload(LearningContent.tags),
            )
            .where(
                LearningContent.is_public.is_(True),
                LearningContent.status == ContentStatusEnum.published,
            )
            .offset(skip)
            .limit(limit)
            .order_by(LearningContent.published_at.desc())
        )
        return list(result.scalars().all())

    async def get_by_category(
        self, category_id: int, skip: int = 0, limit: int = 100
    ) -> list[LearningContent]:
        """Return content filtered by category."""
        result = await self.db.execute(
            select(LearningContent)
            .options(
                selectinload(LearningContent.category),
                selectinload(LearningContent.tags),
            )
            .where(LearningContent.category_id == category_id)
            .offset(skip)
            .limit(limit)
            .order_by(LearningContent.created_at.desc())
        )
        return list(result.scalars().all())

    async def increment_view_count(self, content_id: int) -> None:
        """Atomically increment ``view_count`` by 1."""
        await self.db.execute(
            update(LearningContent)
            .where(LearningContent.id == content_id)
            .values(view_count=LearningContent.view_count + 1)
        )
        await self.db.commit()
