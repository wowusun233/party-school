"""User repository."""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.user import User, UserRoleEnum, UserStatusEnum
from app.repositories.base import BaseRepository


class UserRepository:
    """Async repository for User entities."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_by_id(self, user_id: int) -> Optional[User]:
        """Return user with eager loaded organization."""
        result = await self.db.execute(
            select(User)
            .options(selectinload(User.organization))
            .where(User.id == user_id)
        )
        return result.scalar_one_or_none()

    async def get_by_username(self, username: str) -> Optional[User]:
        """Return a user by username, or None."""
        result = await self.db.execute(
            select(User).where(User.username == username)
        )
        return result.scalar_one_or_none()

    async def get_all(
        self,
        skip: int = 0,
        limit: int = 100,
        keyword: Optional[str] = None,
        org_id: Optional[int] = None,
        role: Optional[UserRoleEnum] = None,
        status: Optional[UserStatusEnum] = None,
    ) -> list[User]:
        """Return paginated users with optional filters."""
        query = select(User).options(selectinload(User.organization))

        if keyword:
            query = query.where(
                or_(
                    User.username.like(f"%{keyword}%"),
                    User.real_name.like(f"%{keyword}%"),
                    User.phone.like(f"%{keyword}%"),
                )
            )
        if org_id is not None:
            query = query.where(User.org_id == org_id)
        if role is not None:
            query = query.where(User.role == role)
        if status is not None:
            query = query.where(User.status == status)

        query = query.offset(skip).limit(limit).order_by(User.id)
        result = await self.db.execute(query)
        return list(result.scalars().all())

    async def create(self, user: User) -> User:
        return await BaseRepository.create(self.db, user)

    async def update(self, user: User, values: dict[str, Any]) -> User:
        return await BaseRepository.update(self.db, user, values)

    async def delete(self, user: User) -> None:
        """Soft-delete: set status to inactive."""
        user.status = UserStatusEnum.inactive
        await self.db.commit()
        await self.db.refresh(user)

    async def count(self, **filters: Any) -> int:
        """Count users matching the given keyword filters."""
        query = select(func.count()).select_from(User)

        conditions = []
        if filters.get("keyword"):
            kw = filters["keyword"]
            conditions.append(
                or_(
                    User.username.like(f"%{kw}%"),
                    User.real_name.like(f"%{kw}%"),
                    User.phone.like(f"%{kw}%"),
                )
            )
        if "org_id" in filters and filters["org_id"] is not None:
            conditions.append(User.org_id == filters["org_id"])
        if "role" in filters and filters["role"] is not None:
            conditions.append(User.role == filters["role"])
        if "status" in filters and filters["status"] is not None:
            conditions.append(User.status == filters["status"])

        if conditions:
            query = query.where(*conditions)

        result = await self.db.execute(query)
        return result.scalar() or 0

    async def get_by_org(self, org_id: int) -> list[User]:
        """Return all users belonging to an organization."""
        result = await self.db.execute(
            select(User)
            .options(selectinload(User.organization))
            .where(User.org_id == org_id)
            .order_by(User.id)
        )
        return list(result.scalars().all())

    async def batch_create(self, users: list[User]) -> list[User]:
        """Create multiple users in a single transaction."""
        self.db.add_all(users)
        await self.db.commit()
        for u in users:
            await self.db.refresh(u)
        return users
