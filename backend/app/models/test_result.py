"""Test result models — User submissions, answers, and grading."""

import enum
from datetime import datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import (
    Boolean,
    DateTime,
    Enum as SAEnum,
    ForeignKey,
    Integer,
    Numeric,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base

if TYPE_CHECKING:
    from app.models.test import Test
    from app.models.user import User
    from app.models.question import Question


class ResultStatusEnum(str, enum.Enum):
    in_progress = "in_progress"
    submitted = "submitted"
    graded = "graded"


class TestResult(Base):
    __tablename__ = "test_results"
    __table_args__ = (
        UniqueConstraint("user_id", "test_id", "attempt_number", name="uq_user_test_attempt"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    test_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("tests.id", ondelete="CASCADE"), nullable=True
    )
    # 开考时随机分配到的试卷快照(平行卷考试)。故意不加 FK:
    # 试卷删除不应连带删除历史成绩;旧数据该列为 NULL,判分回退 Test.paper_id。
    paper_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=False
    )
    attempt_number: Mapped[int] = mapped_column(Integer, default=1)
    start_time: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    submit_time: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    total_score: Mapped[Optional[float]] = mapped_column(Numeric(7, 2), nullable=True)
    max_score: Mapped[Optional[float]] = mapped_column(Numeric(7, 2), nullable=True)
    is_passed: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    status: Mapped[ResultStatusEnum] = mapped_column(
        SAEnum(ResultStatusEnum, values_callable=lambda obj: [e.value for e in obj]),
        default=ResultStatusEnum.in_progress,
    )
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    # ---- Relationships ----
    test: Mapped[Optional["Test"]] = relationship("Test", back_populates="results")
    user: Mapped["User"] = relationship("User")
    answers: Mapped[List["TestAnswer"]] = relationship(
        "TestAnswer", back_populates="result", cascade="all, delete-orphan"
    )

    @property
    def test_title(self) -> str | None:
        return self.test.title if self.test else None

    @property
    def user_name(self) -> str:
        if self.user:
            return self.user.real_name or self.user.username
        return ""

    @property
    def org_name(self) -> str:
        if self.user and self.user.organization:
            return self.user.organization.name
        return ""

    @property
    def score(self) -> float | None:
        return self.total_score

    @property
    def test_type(self):
        return self.test.test_type if self.test else None

    def __repr__(self) -> str:
        return (
            f"<TestResult(id={self.id}, user_id={self.user_id}, "
            f"test_id={self.test_id}, attempt={self.attempt_number}, "
            f"status={self.status})>"
        )


class TestAnswer(Base):
    __tablename__ = "test_answers"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    result_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("test_results.id", ondelete="CASCADE"),
        nullable=False,
    )
    question_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("questions.id"), nullable=True
    )
    user_answer: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    # 选项乱序后的键顺序(逗号分隔,如 "C,A,D,B");NULL 表示按题库原顺序展示
    option_order: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    is_correct: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    score_awarded: Mapped[Optional[float]] = mapped_column(
        Numeric(5, 2), nullable=True
    )
    sort_order: Mapped[int] = mapped_column(Integer, default=0)

    # ---- Relationships ----
    result: Mapped["TestResult"] = relationship(
        "TestResult", back_populates="answers"
    )
    question: Mapped[Optional["Question"]] = relationship("Question", lazy="selectin")

    @property
    def stem(self) -> str:
        return self.question.stem if self.question else ""

    @property
    def question_type(self) -> str:
        if self.question and self.question.question_type:
            return self.question.question_type.value if hasattr(self.question.question_type, 'value') else str(self.question.question_type)
        return ""

    @property
    def options(self) -> list:
        if not self.question or not self.question.options:
            return []
        raw = self.question.options
        if isinstance(raw, dict):
            result = [{"key": k, "text": v} for k, v in raw.items()]
        elif isinstance(raw, list):
            result = [{"key": o.get("key", o) if isinstance(o, dict) else o, "text": o.get("text", o) if isinstance(o, dict) else o} for o in raw]
        else:
            return []

        # 选项乱序:按本次答题记录的键顺序重排(键本身不变,故判分不受影响)
        if self.option_order:
            by_key = {o["key"]: o for o in result}
            ordered = [by_key[k] for k in self.option_order.split(",") if k in by_key]
            # 兜底:题库选项后来被改动时,补上遗漏的选项
            seen = {o["key"] for o in ordered}
            ordered.extend(o for o in result if o["key"] not in seen)
            return ordered
        return result

    @property
    def correct_answer(self) -> str | None:
        return self.question.answer if self.question else None

    @property
    def analysis(self) -> str | None:
        return self.question.analysis if self.question else None

    def __repr__(self) -> str:
        return (
            f"<TestAnswer(id={self.id}, result_id={self.result_id}, "
            f"question_id={self.question_id})>"
        )
