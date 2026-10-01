"""Generic base repository with common CRUD operations."""

from __future__ import annotations

from typing import Any, Optional, Type, TypeVar

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import DeclarativeBase

ModelType = TypeVar("ModelType", bound=DeclarativeBase)


class BaseRepository:
    """Stateless mixin providing generic async CRUD helpers.

    Concrete repositories instantiate with ``db: AsyncSession`` and delegate
    to these methods, passing ``self.db`` as the first argument.
    """

    @staticmethod
    async def get_by_id(
        db: AsyncSession, model: Type[ModelType], id: int
    ) -> Optional[ModelType]:
        result = await db.execute(select(model).where(model.id == id))
        return result.scalar_one_or_none()

    @staticmethod
    async def get_all(
        db: AsyncSession,
        model: Type[ModelType],
        skip: int = 0,
        limit: int = 100,
    ) -> list[ModelType]:
        result = await db.execute(
            select(model).offset(skip).limit(limit)
        )
        return list(result.scalars().all())

    @staticmethod
    async def create(
        db: AsyncSession, model_instance: ModelType
    ) -> ModelType:
        db.add(model_instance)
        await db.flush()
        await db.commit()
        # Refresh only server-generated columns that exist on this model
        # Use class-level check to avoid expired instance lazy-load in async context
        model_cls = type(model_instance)
        refresh_attrs = ["id"]
        if hasattr(model_cls, "created_at"):
            refresh_attrs.append("created_at")
        if hasattr(model_cls, "updated_at"):
            refresh_attrs.append("updated_at")
        await db.refresh(model_instance, attribute_names=refresh_attrs)
        return model_instance

    @staticmethod
    async def update(
        db: AsyncSession, model_instance: ModelType, values: dict[str, Any]
    ) -> ModelType:
        for key, value in values.items():
            setattr(model_instance, key, value)
        await db.flush()
        await db.commit()
        # Refresh only server-generated columns that exist on this model
        # Use class-level check to avoid expired instance lazy-load in async context
        model_cls = type(model_instance)
        refresh_attrs = []
        if hasattr(model_cls, "updated_at"):
            refresh_attrs.append("updated_at")
        if refresh_attrs:
            await db.refresh(model_instance, attribute_names=refresh_attrs)
        return model_instance

    @staticmethod
    async def delete(
        db: AsyncSession, model_instance: ModelType
    ) -> None:
        await db.delete(model_instance)
        await db.commit()

    @staticmethod
    async def count(
        db: AsyncSession, model: Type[ModelType], *filters
    ) -> int:
        query = select(func.count()).select_from(model)
        if filters:
            query = query.where(*filters)
        result = await db.execute(query)
        return result.scalar() or 0
