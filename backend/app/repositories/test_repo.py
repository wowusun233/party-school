"""Test repository."""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.test import (
    AssigneeTypeEnum,
    Test,
    TestAssignment,
    TestStatusEnum,
)
from app.repositories.base import BaseRepository


class TestRepository:
    """Async repository for Test entities."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_by_id(self, test_id: int) -> Optional[Test]:
        """Return test with eager loaded paper and assignments."""
        result = await self.db.execute(
            select(Test)
            .options(
                selectinload(Test.paper),
                selectinload(Test.assignments),
            )
            .where(Test.id == test_id)
        )
        return result.scalar_one_or_none()

    async def get_all(
        self,
        skip: int = 0,
        limit: int = 100,
        status: Optional[TestStatusEnum] = None,
    ) -> list[Test]:
        query = select(Test).options(
            selectinload(Test.paper),
            selectinload(Test.creator),
        )

        if status is not None:
            query = query.where(Test.status == status)

        query = query.offset(skip).limit(limit).order_by(Test.created_at.desc())
        result = await self.db.execute(query)
        return list(result.scalars().all())

    async def create(self, test: Test) -> Test:
        return await BaseRepository.create(self.db, test)

    async def update(self, test: Test, values: dict[str, Any]) -> Test:
        return await BaseRepository.update(self.db, test, values)

    async def delete(self, test: Test) -> None:
        await BaseRepository.delete(self.db, test)

    async def get_user_tests(
        self, user_id: int, org_id: int, skip: int = 0, limit: int = 100
    ) -> list[Test]:
        """Return tests assigned to the user (directly or via their org)."""
        # Subquery: test IDs that are assigned to this user or org
        assignment_subquery = (
            select(TestAssignment.test_id).where(
                or_(
                    (
                        TestAssignment.assignee_type == AssigneeTypeEnum.user
                    ) & (TestAssignment.assignee_id == user_id),
                    (
                        TestAssignment.assignee_type == AssigneeTypeEnum.org
                    ) & (TestAssignment.assignee_id == org_id),
                )
            )
        ).subquery()

        result = await self.db.execute(
            select(Test)
            .options(
                selectinload(Test.paper),
                selectinload(Test.creator),
            )
            .where(
                Test.id.in_(select(assignment_subquery.c.test_id)),
                Test.status == TestStatusEnum.published,
            )
            .offset(skip)
            .limit(limit)
            .order_by(Test.created_at.desc())
        )
        return list(result.scalars().all())

    async def add_assignments(
        self,
        test_id: int,
        assignee_type: AssigneeTypeEnum,
        assignee_ids: list[int],
    ) -> list[TestAssignment]:
        """Bulk-add assignments for a test."""
        assignments = [
            TestAssignment(
                test_id=test_id,
                assignee_type=assignee_type,
                assignee_id=aid,
            )
            for aid in assignee_ids
        ]
        self.db.add_all(assignments)
        await self.db.commit()
        for a in assignments:
            await self.db.refresh(a)
        return assignments
