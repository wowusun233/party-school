"""Exam paper models — Papers composed of questions with scoring."""

import enum
from datetime import datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import (
    JSON,
    Boolean,
    Enum as SAEnum,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base

if TYPE_CHECKING:
    from app.models.user import User
    from app.models.question import Question


class PaperStatusEnum(str, enum.Enum):
    draft = "draft"
    published = "published"
    archived = "archived"


class PaperGroup(Base):
    """试卷组 — 一次自动组卷生成的多套平行试卷(超星式)。"""

    __tablename__ = "paper_groups"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    blueprint: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    set_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now()
    )

    # ---- Relationships ----
    papers: Mapped[List["ExamPaper"]] = relationship(
        "ExamPaper",
        back_populates="paper_group",
        cascade="all, delete-orphan",
        order_by="ExamPaper.set_index",
    )
    creator: Mapped[Optional["User"]] = relationship("User", foreign_keys=[created_by])

    @property
    def paper_count(self) -> int:
        return len(self.papers) if self.papers else 0

    def __repr__(self) -> str:
        return f"<PaperGroup(id={self.id}, title='{self.title}', set_count={self.set_count})>"


class ExamPaper(Base):
    __tablename__ = "exam_papers"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    total_score: Mapped[float] = mapped_column(Numeric(7, 2), nullable=False)
    pass_score: Mapped[float] = mapped_column(Numeric(7, 2), nullable=False)
    duration_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[PaperStatusEnum] = mapped_column(
        SAEnum(PaperStatusEnum, values_callable=lambda obj: [e.value for e in obj]),
        default=PaperStatusEnum.draft,
    )
    created_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True
    )
    paper_group_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("paper_groups.id", ondelete="CASCADE"), nullable=True
    )
    set_index: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    # 乱序防作弊：挂在试卷上（而非考试上）。
    # 平行卷每套独立随机抽题，同一套内再按考生打乱题目/选项顺序，两者叠加。
    shuffle_questions: Mapped[bool] = mapped_column(Boolean, default=False)
    shuffle_options: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now()
    )

    # ---- Relationships ----
    paper_questions: Mapped[List["PaperQuestion"]] = relationship(
        "PaperQuestion", back_populates="paper", cascade="all, delete-orphan",
        order_by=lambda: (PaperQuestion.sort_order, PaperQuestion.id),
    )
    paper_group: Mapped[Optional["PaperGroup"]] = relationship(
        "PaperGroup", back_populates="papers"
    )
    questions: Mapped[List["Question"]] = relationship(
        "Question",
        secondary="paper_questions",
        primaryjoin="ExamPaper.id == PaperQuestion.paper_id",
        secondaryjoin="PaperQuestion.question_id == Question.id",
        viewonly=True,
    )
    creator: Mapped[Optional["User"]] = relationship("User", foreign_keys=[created_by])

    @property
    def question_count(self) -> int:
        return len(self.paper_questions) if self.paper_questions else 0

    def __repr__(self) -> str:
        return f"<ExamPaper(id={self.id}, title='{self.title}', status={self.status})>"


class PaperQuestion(Base):
    __tablename__ = "paper_questions"
    __table_args__ = (
        UniqueConstraint("paper_id", "question_id", name="uq_paper_question"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    paper_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("exam_papers.id", ondelete="CASCADE"),
        nullable=False,
    )
    question_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("questions.id"),
        nullable=False,
    )
    score: Mapped[Optional[float]] = mapped_column(Numeric(5, 2), nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)

    # ---- Relationships ----
    paper: Mapped["ExamPaper"] = relationship(
        "ExamPaper", back_populates="paper_questions"
    )
    question: Mapped["Question"] = relationship("Question", lazy="selectin")

    # Delegate to Question for serialization
    @property
    def stem(self) -> str:
        return self.question.stem if self.question else ""

    @property
    def question_type(self) -> str:
        if self.question and self.question.question_type:
            return self.question.question_type.value if hasattr(self.question.question_type, 'value') else str(self.question.question_type)
        return ""

    @property
    def difficulty(self) -> str:
        if self.question and self.question.difficulty:
            return self.question.difficulty.value if hasattr(self.question.difficulty, 'value') else str(self.question.difficulty)
        return ""

    @property
    def options(self) -> list:
        if not self.question or not self.question.options:
            return []
        raw = self.question.options
        if isinstance(raw, dict):
            return [{"key": k, "text": v} for k, v in raw.items()]
        if isinstance(raw, list):
            return raw
        return []

    def __repr__(self) -> str:
        return f"<PaperQuestion(paper_id={self.paper_id}, question_id={self.question_id})>"
