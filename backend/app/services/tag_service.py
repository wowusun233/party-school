"""Tag service — CRUD for content tags."""

from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictException, NotFoundException
from app.models.learning_content import Tag
from app.repositories.base import BaseRepository
from app.schemas.content import TagCreate


class TagUpdate:  # noqa: D101
    name: Optional[str] = None


async def get_tags(db: AsyncSession) -> list[Tag]:
    """Return all tags ordered by name."""
    result = await db.execute(select(Tag).order_by(Tag.name))
    return list(result.scalars().all())


async def create_tag(db: AsyncSession, data: TagCreate) -> Tag:
    """Create a new tag, ensuring name uniqueness."""
    existing = await db.execute(
        select(Tag).where(Tag.name == data.name)
    )
    if existing.scalar_one_or_none() is not None:
        raise ConflictException(f"标签名称 '{data.name}' 已存在")

    tag = Tag(name=data.name)
    return await BaseRepository.create(db, tag)


async def update_tag(
    db: AsyncSession,
    tag_id: int,
    data: TagUpdate,
) -> Tag:
    """Update a tag's name."""
    tag = await BaseRepository.get_by_id(db, Tag, tag_id)
    if tag is None:
        raise NotFoundException("标签不存在")

    if data.name is not None and data.name != tag.name:
        existing = await db.execute(
            select(Tag).where(Tag.name == data.name)
        )
        if existing.scalar_one_or_none() is not None:
            raise ConflictException(f"标签名称 '{data.name}' 已存在")
        tag.name = data.name
        await db.commit()
        await db.refresh(tag)

    return tag


async def delete_tag(db: AsyncSession, tag_id: int) -> dict:
    """Delete a tag and any associated content-tag mappings."""
    tag = await BaseRepository.get_by_id(db, Tag, tag_id)
    if tag is None:
        raise NotFoundException("标签不存在")

    await BaseRepository.delete(db, tag)
    return {"message": "标签删除成功"}
