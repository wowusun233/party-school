"""Question models — Categories and question bank for exams and practice."""

import enum
from datetime import datetime
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from sqlalchemy import (
    Enum as SAEnum,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    func,
)
from sqlalchemy.dialects.mysql import JSON
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base

if TYPE_CHECKING:
    from app.models.user import User


# ---------------------------------------------------------------------------
# Enums
# ---------------------------------------------------------------------------


class QuestionTypeEnum(str, enum.Enum):
    single_choice = "single_choice"
    multi_choice = "multi_choice"
    true_false = "true_false"


class DifficultyEnum(str, enum.Enum):
    easy = "easy"
    medium = "medium"
    hard = "hard"


class QuestionStatusEnum(str, enum.Enum):
    active = "active"
    inactive = "inactive"


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


class QuestionCategory(Base):
    __tablename__ = "question_categories"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    parent_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("question_categories.id"), nullable=True
    )
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    # Self-referential
    parent: Mapped[Optional["QuestionCategory"]] = relationship(
        "QuestionCategory", remote_side=[id], back_populates="children"
    )
    children: Mapped[List["QuestionCategory"]] = relationship(
        "QuestionCategory", back_populates="parent"
    )

    # Related questions
    questions: Mapped[List["Question"]] = relationship(
        "Question", back_populates="category"
    )

    def __repr__(self) -> str:
        return f"<QuestionCategory(id={self.id}, name='{self.name}')>"


class Question(Base):
    __tablename__ = "questions"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    category_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("question_categories.id"), nullable=True
    )
    question_type: Mapped[QuestionTypeEnum] = mapped_column(
        SAEnum(QuestionTypeEnum, values_callable=lambda obj: [e.value for e in obj]),
        nullable=False,
    )
    difficulty: Mapped[DifficultyEnum] = mapped_column(
        SAEnum(DifficultyEnum, values_callable=lambda obj: [e.value for e in obj]),
        default=DifficultyEnum.medium,
    )
    stem: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    options: Mapped[Dict[str, Any]] = mapped_column(JSON, nullable=False)
    answer: Mapped[str] = mapped_column(String(50), nullable=False)
    analysis: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    # AI 生成的解析：题库解析为空时从零讲，有解析时在其基础上深化。
    # 与题库解析（analysis）分开存，谁生成的一目了然，也不会污染题库内容。
    ai_analysis: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    score: Mapped[float] = mapped_column(Numeric(5, 2), default=1.0)
    status: Mapped[QuestionStatusEnum] = mapped_column(
        SAEnum(QuestionStatusEnum, values_callable=lambda obj: [e.value for e in obj]),
        default=QuestionStatusEnum.active,
    )
    created_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now()
    )

    # ---- Relationships ----
    category: Mapped[Optional["QuestionCategory"]] = relationship(
        "QuestionCategory", back_populates="questions"
    )
    creator: Mapped[Optional["User"]] = relationship("User", foreign_keys=[created_by])

    @property
    def category_name(self) -> str | None:
        return self.category.name if self.category else None

    def __repr__(self) -> str:
        return (
            f"<Question(id={self.id}, type={self.question_type}, "
            f"difficulty={self.difficulty})>"
        )
