"""Test/Exam models — Tests link exam papers to users or organizations."""

import enum
from datetime import datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Enum as SAEnum,
    ForeignKey,
    Integer,
    String,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base

if TYPE_CHECKING:
    from app.models.user import User
    from app.models.exam_paper import ExamPaper, PaperGroup


# ---------------------------------------------------------------------------
# Enums
# ---------------------------------------------------------------------------


class TestTypeEnum(str, enum.Enum):
    practice = "practice"
    formal_exam = "formal_exam"


class TestStatusEnum(str, enum.Enum):
    draft = "draft"
    published = "published"
    ended = "ended"


class AssigneeTypeEnum(str, enum.Enum):
    user = "user"
    org = "org"


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


class Test(Base):
    __tablename__ = "tests"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    paper_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("exam_papers.id"), nullable=True
    )
    paper_group_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("paper_groups.id"), nullable=True
    )
    # 直接指定的多张试题卷(平行卷):开考时随机领取其中一张。
    # 与 paper_id / paper_group_id 三选一,便于不依赖"试卷组"直接用平行卷建考试。
    paper_ids: Mapped[Optional[list]] = mapped_column(JSON, nullable=True)
    test_type: Mapped[TestTypeEnum] = mapped_column(
        SAEnum(TestTypeEnum, values_callable=lambda obj: [e.value for e in obj]),
        nullable=False,
    )
    start_time: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    end_time: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    max_attempts: Mapped[int] = mapped_column(Integer, default=1)
    # 乱序防作弊(超星式高级设置):开考时按考生打乱题目/选项顺序
    shuffle_questions: Mapped[bool] = mapped_column(Boolean, default=False)
    shuffle_options: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[TestStatusEnum] = mapped_column(
        SAEnum(TestStatusEnum, values_callable=lambda obj: [e.value for e in obj]),
        default=TestStatusEnum.draft,
    )
    created_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now()
    )

    # ---- Relationships ----
    paper: Mapped[Optional["ExamPaper"]] = relationship("ExamPaper", lazy="selectin")
    paper_group: Mapped[Optional["PaperGroup"]] = relationship("PaperGroup", lazy="selectin")
    creator: Mapped[Optional["User"]] = relationship("User", foreign_keys=[created_by], lazy="selectin")
    assignments: Mapped[List["TestAssignment"]] = relationship(
        "TestAssignment", back_populates="test", cascade="all, delete-orphan"
    )
    results: Mapped[List["TestResult"]] = relationship(
        "TestResult", back_populates="test", cascade="all, delete-orphan"
    )

    @property
    def assignment_count(self) -> int:
        if hasattr(self, '_assignment_count') and self._assignment_count:
            return self._assignment_count
        return len(self.assignments) if self.assignments else 0

    @property
    def paper_title(self) -> str | None:
        return self.paper.title if self.paper else None

    @property
    def paper_group_title(self) -> str | None:
        return self.paper_group.title if self.paper_group else None

    @property
    def paper_group_count(self) -> int:
        if self.paper_group and self.paper_group.papers:
            return len(self.paper_group.papers)
        return 0

    @property
    def parallel_count(self) -> int:
        """平行卷套数:试卷组或直接指定的多张试卷。"""
        if self.paper_ids:
            return len(self.paper_ids)
        return self.paper_group_count

    def _fallback_paper(self):
        """单卷考试取 paper;平行卷考试回退到某一套卷(同结构数值一致)。

        多张试卷(paper_ids)场景下,由服务层预加载后挂到 _first_paper 上。
        """
        if self.paper:
            return self.paper
        first = getattr(self, "_first_paper", None)
        if first is not None:
            return first
        if self.paper_group and self.paper_group.papers:
            return self.paper_group.papers[0]
        return None

    @property
    def duration_minutes(self) -> int:
        paper = self._fallback_paper()
        return paper.duration_minutes if paper else 0

    @property
    def total_score(self) -> float:
        paper = self._fallback_paper()
        return float(paper.total_score) if paper else 0.0

    @property
    def pass_score(self) -> float:
        paper = self._fallback_paper()
        return float(paper.pass_score) if paper else 0.0

    @property
    def question_count(self) -> int:
        paper = self._fallback_paper()
        return paper.question_count if paper else 0

    # These are set by get_user_tests service after query (not persisted)
    @property
    def attempt_count(self) -> int:
        return getattr(self, '_attempt_count', 0)

    @property
    def best_score(self) -> float | None:
        return getattr(self, '_best_score', None)

    def __repr__(self) -> str:
        return (
            f"<Test(id={self.id}, title='{self.title}', "
            f"type={self.test_type}, status={self.status})>"
        )


class TestAssignment(Base):
    __tablename__ = "test_assignments"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    test_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("tests.id", ondelete="CASCADE"),
        nullable=False,
    )
    assignee_type: Mapped[AssigneeTypeEnum] = mapped_column(
        SAEnum(AssigneeTypeEnum, values_callable=lambda obj: [e.value for e in obj]),
        nullable=False,
    )
    assignee_id: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    # ---- Relationships ----
    test: Mapped["Test"] = relationship("Test", back_populates="assignments")

    def __repr__(self) -> str:
        return (
            f"<TestAssignment(test_id={self.test_id}, "
            f"assignee_type={self.assignee_type}, assignee_id={self.assignee_id})>"
        )
