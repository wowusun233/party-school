"""已确认发布的一次教学安排及其复查基线。"""

from datetime import datetime

from sqlalchemy import JSON, CheckConstraint, ForeignKey, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class TeachingFollowup(Base):
    __tablename__ = "teaching_followups"
    __table_args__ = (
        CheckConstraint("(task_id IS NULL) <> (test_id IS NULL)", name="ck_followup_one_activity"),
        Index("ix_followup_due", "org_id", "closed_at", "due_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # 即使重复点击、请求重放，或把同一活动重置成草稿，也不能覆盖原基线。
    task_id: Mapped[int | None] = mapped_column(
        ForeignKey("learning_tasks.id", ondelete="CASCADE"), unique=True
    )
    test_id: Mapped[int | None] = mapped_column(
        ForeignKey("tests.id", ondelete="CASCADE"), unique=True
    )
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"))
    created_by: Mapped[int] = mapped_column()
    title: Mapped[str] = mapped_column(String(200))
    published_at: Mapped[datetime] = mapped_column()
    starts_at: Mapped[datetime] = mapped_column()
    due_at: Mapped[datetime] = mapped_column()
    # 只存内部编号、题版、难度和判分，不存姓名、题目内容和个人答案。不对外序列化。
    baseline: Mapped[dict] = mapped_column(JSON)
    closed_at: Mapped[datetime | None] = mapped_column()
    closed_by: Mapped[int | None] = mapped_column()
