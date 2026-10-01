"""Content category service — CRUD and tree structure."""

from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import BadRequestException, ConflictException, NotFoundException
from app.models.learning_content import ContentCategory, LearningContent
from app.repositories.base import BaseRepository
from app.schemas.content import CategoryCreate, CategoryUpdate


async def get_categories(db: AsyncSession) -> list[ContentCategory]:
    """Return all categories (flat list)."""
    result = await db.execute(
        select(ContentCategory)
        .options(selectinload(ContentCategory.children))
        .order_by(ContentCategory.sort_order, ContentCategory.id)
    )
    return list(result.scalars().all())


async def get_category_tree(db: AsyncSession) -> list[ContentCategory]:
    """Return categories in tree form (roots with nested children)."""
    result = await db.execute(
        select(ContentCategory)
        .options(
            selectinload(ContentCategory.children).selectinload(ContentCategory.children)
        )
        .where(ContentCategory.parent_id.is_(None))
        .order_by(ContentCategory.sort_order, ContentCategory.id)
    )
    return list(result.scalars().all())


async def create_category(
    db: AsyncSession,
    data: CategoryCreate,
) -> ContentCategory:
    """Create a new category. Validates parent existence."""
    if data.parent_id:
        parent = await BaseRepository.get_by_id(db, ContentCategory, data.parent_id)
        if parent is None:
            raise BadRequestException("上级分类不存在")

    category = ContentCategory(
        name=data.name,
        parent_id=data.parent_id,
        sort_order=data.sort_order,
    )
    category = await BaseRepository.create(db, category)
    # Reload with eager-loaded children for Pydantic serialization
    result = await db.execute(
        select(ContentCategory)
        .options(selectinload(ContentCategory.children))
        .where(ContentCategory.id == category.id)
    )
    return result.scalar_one()


async def update_category(
    db: AsyncSession,
    category_id: int,
    data: CategoryUpdate,
) -> ContentCategory:
    """Update an existing category."""
    category = await BaseRepository.get_by_id(db, ContentCategory, category_id)
    if category is None:
        raise NotFoundException("分类不存在")

    values: dict[str, Any] = {}
    if data.name is not None:
        values["name"] = data.name
    if data.sort_order is not None:
        values["sort_order"] = data.sort_order

    if not values:
        return category

    category = await BaseRepository.update(db, category, values)
    # Reload with eager-loaded children for Pydantic serialization
    result = await db.execute(
        select(ContentCategory)
        .options(selectinload(ContentCategory.children))
        .where(ContentCategory.id == category.id)
    )
    return result.scalar_one()


async def delete_category(db: AsyncSession, category_id: int) -> dict:
    """Delete a category if no learning contents reference it."""
    category = await BaseRepository.get_by_id(db, ContentCategory, category_id)
    if category is None:
        raise NotFoundException("分类不存在")

    # Check children
    children_count = await BaseRepository.count(
        db, ContentCategory, ContentCategory.parent_id == category_id
    )
    if children_count > 0:
        raise BadRequestException("该分类下存在子分类，无法删除")

    # Check contents
    content_count = await BaseRepository.count(
        db, LearningContent, LearningContent.category_id == category_id
    )
    if content_count > 0:
        raise BadRequestException("该分类下存在学习内容，无法删除")

    await BaseRepository.delete(db, category)
    return {"message": "分类删除成功"}
