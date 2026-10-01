"""Content category repository."""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.learning_content import ContentCategory
from app.repositories.base import BaseRepository


class CategoryRepository:
    """Async repository for ContentCategory entities."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_all(self) -> list[ContentCategory]:
        result = await self.db.execute(
            select(ContentCategory).order_by(
                ContentCategory.sort_order, ContentCategory.id
            )
        )
        return list(result.scalars().all())

    async def get_tree(self) -> list[ContentCategory]:
        """Return root categories with children eager loaded recursively."""
        result = await self.db.execute(
            select(ContentCategory)
            .options(
                selectinload(ContentCategory.children).selectinload(
                    ContentCategory.children
                )
            )
            .where(ContentCategory.parent_id.is_(None))
            .order_by(ContentCategory.sort_order, ContentCategory.id)
        )
        return list(result.scalars().all())

    async def get_by_id(self, category_id: int) -> Optional[ContentCategory]:
        result = await self.db.execute(
            select(ContentCategory)
            .options(selectinload(ContentCategory.children))
            .where(ContentCategory.id == category_id)
        )
        return result.scalar_one_or_none()

    async def create(self, category: ContentCategory) -> ContentCategory:
        return await BaseRepository.create(self.db, category)

    async def update(
        self, category: ContentCategory, values: dict[str, Any]
    ) -> ContentCategory:
        return await BaseRepository.update(self.db, category, values)

    async def delete(self, category: ContentCategory) -> None:
        await BaseRepository.delete(self.db, category)
