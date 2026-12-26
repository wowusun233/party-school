"""条例、逐题审核和学员补学相互独立。审阅后不回写历史题目或答卷。"""
from datetime import date, datetime, timezone

from sqlalchemy import ForeignKey, JSON, String, Text, UniqueConstraint, Index
from sqlalchemy.dialects.mysql import MEDIUMTEXT
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


class PolicyRevision(Base):
    __tablename__ = "policy_revisions"

    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(200))
    source: Mapped[str] = mapped_column(String(1024), default="")
    content_id: Mapped[int | None] = mapped_column(ForeignKey("learning_contents.id"))
    old_text: Mapped[str] = mapped_column(Text().with_variant(MEDIUMTEXT(), "mysql"))
    new_text: Mapped[str] = mapped_column(Text().with_variant(MEDIUMTEXT(), "mysql"))
    effective_date: Mapped[date]
    method: Mapped[str] = mapped_column(String(255))
    changes: Mapped[list] = mapped_column(JSON)
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    confirmed_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    confirmed_at: Mapped[datetime | None]
    version: Mapped[int] = mapped_column(default=1)
    __mapper_args__ = {"version_id_col": version}


class QuestionRevision(Base):
    __tablename__ = "question_revisions"
    __table_args__ = (
        UniqueConstraint("policy_id", "question_id", name="uq_policy_question"),
        Index("ix_revision_question_status", "question_id", "status"),
        Index("ix_revision_due", "status", "policy_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    policy_id: Mapped[int] = mapped_column(ForeignKey("policy_revisions.id"))
    question_id: Mapped[int] = mapped_column(ForeignKey("questions.id"))
    active_question_id: Mapped[int | None] = mapped_column(ForeignKey("questions.id"))
    question_type: Mapped[str] = mapped_column(String(32))
    change_index: Mapped[int]
    before: Mapped[dict] = mapped_column(JSON)
    proposal: Mapped[dict] = mapped_column(JSON)
    reason: Mapped[str] = mapped_column(Text, default="")
    note: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(16), default="pending")
    approved_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    approved_at: Mapped[datetime | None]
    group: Mapped[list] = mapped_column(JSON, default=list)
    delayed: Mapped[dict | None] = mapped_column(JSON)
    published_at: Mapped[datetime | None]
    audience: Mapped[str | None] = mapped_column(String(16))
    history: Mapped[list] = mapped_column(JSON, default=list)
    revision: Mapped[int] = mapped_column(default=1)
    __mapper_args__ = {"version_id_col": revision}


class RevisionStudy(Base):
    __tablename__ = "revision_studies"
    __table_args__ = (UniqueConstraint("review_id", "user_id", name="uq_revision_learner"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    review_id: Mapped[int] = mapped_column(ForeignKey("question_revisions.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    # 题组在发布后不可修改。仅保存打乱后的题序、本人作答及结果。
    session_data: Mapped[dict | None] = mapped_column(JSON)
    retest_data: Mapped[dict | None] = mapped_column(JSON)
    initial_at: Mapped[datetime | None]
    due_at: Mapped[datetime | None]
    retest_at: Mapped[datetime | None]
    version: Mapped[int] = mapped_column(default=1)
    __mapper_args__ = {"version_id_col": version}
