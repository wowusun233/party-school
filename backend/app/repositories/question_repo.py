"""Question repository."""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.question import (
    DifficultyEnum,
    Question,
    QuestionStatusEnum,
    QuestionTypeEnum,
)
from app.repositories.base import BaseRepository


class QuestionRepository:
    """Async repository for Question entities."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_by_id(self, question_id: int) -> Optional[Question]:
        """Return question with eager loaded category."""
        result = await self.db.execute(
            select(Question)
            .options(selectinload(Question.category))
            .where(Question.id == question_id)
        )
        return result.scalar_one_or_none()

    async def get_all(
        self,
        skip: int = 0,
        limit: int = 100,
        question_type: Optional[QuestionTypeEnum] = None,
        category_id: Optional[int] = None,
        difficulty: Optional[DifficultyEnum] = None,
        keyword: Optional[str] = None,
    ) -> list[Question]:
        """Return paginated questions with optional filters."""
        query = select(Question).options(selectinload(Question.category))

        if question_type is not None:
            query = query.where(Question.question_type == question_type)
        if category_id is not None:
            query = query.where(Question.category_id == category_id)
        if difficulty is not None:
            query = query.where(Question.difficulty == difficulty)
        if keyword:
            query = query.where(Question.stem.like(f"%{keyword}%"))

        query = (
            query.where(Question.status == QuestionStatusEnum.active)
            .offset(skip)
            .limit(limit)
            .order_by(Question.id)
        )
        result = await self.db.execute(query)
        return list(result.scalars().all())

    async def create(self, question: Question) -> Question:
        return await BaseRepository.create(self.db, question)

    async def update(
        self, question: Question, values: dict[str, Any]
    ) -> Question:
        return await BaseRepository.update(self.db, question, values)

    async def delete(self, question: Question) -> None:
        await BaseRepository.delete(self.db, question)

    async def batch_create(self, questions: list[Question]) -> list[Question]:
        """Create multiple questions in a single transaction."""
        self.db.add_all(questions)
        await self.db.commit()
        for q in questions:
            await self.db.refresh(q)
        return questions

    async def get_by_category(
        self, category_id: int, skip: int = 0, limit: int = 100
    ) -> list[Question]:
        """Return questions filtered by category."""
        result = await self.db.execute(
            select(Question)
            .options(selectinload(Question.category))
            .where(
                Question.category_id == category_id,
                Question.status == QuestionStatusEnum.active,
            )
            .offset(skip)
            .limit(limit)
            .order_by(Question.id)
        )
        return list(result.scalars().all())

    async def random_select(
        self,
        question_type: Optional[QuestionTypeEnum] = None,
        difficulty: Optional[DifficultyEnum] = None,
        count: int = 10,
        category_id: Optional[int] = None,
    ) -> list[Question]:
        """Return *count* random questions matching the given criteria.

        Uses ``ORDER BY RAND()`` (MySQL-compatible). For PostgreSQL, replace
        with ``func.random()``.
        """
        query = select(Question).where(
            Question.status == QuestionStatusEnum.active
        )

        if question_type is not None:
            query = query.where(Question.question_type == question_type)
        if difficulty is not None:
            query = query.where(Question.difficulty == difficulty)
        if category_id is not None:
            query = query.where(Question.category_id == category_id)

        query = query.order_by(func.rand()).limit(count)
        result = await self.db.execute(query)
        return list(result.scalars().all())
