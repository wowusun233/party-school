"""Exam paper repository."""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.exam_paper import ExamPaper, PaperQuestion
from app.repositories.base import BaseRepository


class PaperRepository:
    """Async repository for ExamPaper entities."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get_by_id(self, paper_id: int) -> Optional[ExamPaper]:
        """Return paper with eager loaded questions."""
        result = await self.db.execute(
            select(ExamPaper)
            .options(
                selectinload(ExamPaper.paper_questions).selectinload(
                    PaperQuestion.question
                ),
                selectinload(ExamPaper.questions),
            )
            .where(ExamPaper.id == paper_id)
        )
        return result.scalar_one_or_none()

    async def get_all(
        self, skip: int = 0, limit: int = 100
    ) -> list[ExamPaper]:
        result = await self.db.execute(
            select(ExamPaper)
            .options(selectinload(ExamPaper.creator))
            .offset(skip)
            .limit(limit)
            .order_by(ExamPaper.created_at.desc())
        )
        return list(result.scalars().all())

    async def create(self, paper: ExamPaper) -> ExamPaper:
        return await BaseRepository.create(self.db, paper)

    async def update(
        self, paper: ExamPaper, values: dict[str, Any]
    ) -> ExamPaper:
        return await BaseRepository.update(self.db, paper, values)

    async def delete(self, paper: ExamPaper) -> None:
        await BaseRepository.delete(self.db, paper)

    async def add_question(
        self, paper_id: int, question_id: int, score: Optional[float] = None
    ) -> PaperQuestion:
        """Add a question to a paper with an optional score."""
        pq = PaperQuestion(
            paper_id=paper_id,
            question_id=question_id,
            score=score,
        )
        self.db.add(pq)
        await self.db.commit()
        await self.db.refresh(pq)
        return pq

    async def remove_question(self, paper_id: int, question_id: int) -> None:
        """Remove a question from a paper."""
        await self.db.execute(
            delete(PaperQuestion).where(
                PaperQuestion.paper_id == paper_id,
                PaperQuestion.question_id == question_id,
            )
        )
        await self.db.commit()

    async def update_total_score(self, paper_id: int) -> float:
        """Recalculate ``total_score`` from paper_questions and return it."""
        sum_result = await self.db.execute(
            select(func.coalesce(func.sum(PaperQuestion.score), 0)).where(
                PaperQuestion.paper_id == paper_id
            )
        )
        total = float(sum_result.scalar() or 0)

        await self.db.execute(
            update(ExamPaper)
            .where(ExamPaper.id == paper_id)
            .values(total_score=total)
        )
        await self.db.commit()
        return total
