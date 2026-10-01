"""Tag repository."""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.learning_content import Tag
from app.repositories.base import BaseRepository


class TagRepository:
    """Async repository for Tag entities."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_all(self) -> list[Tag]:
        result = await self.db.execute(
            select(Tag).order_by(Tag.id)
        )
        return list(result.scalars().all())

    async def get_by_id(self, tag_id: int) -> Optional[Tag]:
        result = await self.db.execute(select(Tag).where(Tag.id == tag_id))
        return result.scalar_one_or_none()

    async def create(self, tag: Tag) -> Tag:
        return await BaseRepository.create(self.db, tag)

    async def update(self, tag: Tag, values: dict[str, Any]) -> Tag:
        return await BaseRepository.update(self.db, tag, values)

    async def delete(self, tag: Tag) -> None:
        await BaseRepository.delete(self.db, tag)
