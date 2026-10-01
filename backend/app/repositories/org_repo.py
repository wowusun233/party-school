"""Organization repository."""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.organization import Organization, OrgType
from app.models.user import User, UserStatusEnum
from app.repositories.base import BaseRepository


class OrgRepository:
    """Async repository for Organization entities."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_by_id(self, org_id: int) -> Optional[Organization]:
        """Return a single organization with its direct children eager loaded."""
        result = await self.db.execute(
            select(Organization)
            .options(selectinload(Organization.children))
            .where(Organization.id == org_id)
        )
        return result.scalar_one_or_none()

    async def get_tree(self) -> list[Organization]:
        """Return root organizations (parent_id IS NULL) with children
        eager loaded recursively via selectinload.
        """
        result = await self.db.execute(
            select(Organization)
            .options(selectinload(Organization.children).selectinload(Organization.children))
            .where(Organization.parent_id.is_(None))
            .order_by(Organization.sort_order, Organization.id)
        )
        return list(result.scalars().all())

    async def get_all(
        self,
        skip: int = 0,
        limit: int = 100,
        org_type: Optional[OrgType] = None,
    ) -> list[Organization]:
        query = select(Organization)
        if org_type is not None:
            query = query.where(Organization.org_type == org_type)
        query = query.offset(skip).limit(limit).order_by(Organization.sort_order, Organization.id)
        result = await self.db.execute(query)
        return list(result.scalars().all())

    async def search(
        self, keyword: str, skip: int = 0, limit: int = 100
    ) -> list[Organization]:
        """Search organizations by name (LIKE)."""
        result = await self.db.execute(
            select(Organization)
            .where(Organization.name.like(f"%{keyword}%"))
            .offset(skip)
            .limit(limit)
            .order_by(Organization.sort_order, Organization.id)
        )
        return list(result.scalars().all())

    async def create(self, org: Organization) -> Organization:
        return await BaseRepository.create(self.db, org)

    async def update(self, org: Organization, values: dict[str, Any]) -> Organization:
        return await BaseRepository.update(self.db, org, values)

    async def delete(self, org: Organization) -> None:
        await BaseRepository.delete(self.db, org)

    async def get_statistics(self, org_id: int) -> dict[str, Any]:
        """Return statistics for a given organization."""
        total_members_result = await self.db.execute(
            select(func.count(User.id)).where(
                User.org_id == org_id, User.status == UserStatusEnum.active
            )
        )
        total_members = total_members_result.scalar() or 0

        active_members_result = await self.db.execute(
            select(func.count(User.id)).where(
                User.org_id == org_id,
                User.status == UserStatusEnum.active,
                User.last_login_at.isnot(None),
            )
        )
        active_members = active_members_result.scalar() or 0

        return {
            "total_members": total_members,
            "active_members": active_members,
            "org_id": org_id,
        }
