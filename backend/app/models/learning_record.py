"""Learning record model — Tracks a user's progress on specific content and tasks."""

import enum
from datetime import datetime
from typing import TYPE_CHECKING, Optional

from sqlalchemy import (
    DateTime,
    Enum as SAEnum,
    ForeignKey,
    Integer,
    Numeric,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base

if TYPE_CHECKING:
    from app.models.user import User
    from app.models.learning_content import LearningContent
    from app.models.learning_task import LearningTask


class RecordStatusEnum(str, enum.Enum):
    in_progress = "in_progress"
    completed = "completed"


class LearningRecord(Base):
    __tablename__ = "learning_records"
    __table_args__ = (
        UniqueConstraint("user_id", "content_id", "task_id", name="uq_user_content_task"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=False
    )
    content_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("learning_contents.id"), nullable=False
    )
    task_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("learning_tasks.id"), nullable=True
    )
    duration_seconds: Mapped[int] = mapped_column(Integer, default=0)
    progress_percent: Mapped[float] = mapped_column(
        Numeric(5, 2), default=0.0
    )
    # 真实阅读比例 0~1（由客户端上报"已滚到底"的比例，服务端 clamp）
    read_ratio: Mapped[float] = mapped_column(Numeric(5, 4), default=0.0)
    # 该内容的目标学习时长（秒），由正文字数/视频时长在服务端计算
    target_seconds: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[RecordStatusEnum] = mapped_column(
        SAEnum(RecordStatusEnum, values_callable=lambda obj: [e.value for e in obj]),
        default=RecordStatusEnum.in_progress,
    )
    started_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    completed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now()
    )

    # ---- Relationships ----
    user: Mapped["User"] = relationship("User", back_populates="learning_records")
    content: Mapped["LearningContent"] = relationship("LearningContent", lazy="selectin")
    task: Mapped[Optional["LearningTask"]] = relationship("LearningTask")

    @property
    def content_title(self) -> str:
        return self.content.title if self.content else ""

    @property
    def content_type(self) -> str:
        if self.content and hasattr(self.content, 'content_type'):
            ct = self.content.content_type
            return ct.value if hasattr(ct, 'value') else str(ct)
        return ""

    @property
    def task_title(self) -> str:
        return self.task.title if self.task else ""

    def __repr__(self) -> str:
        return (
            f"<LearningRecord(id={self.id}, user_id={self.user_id}, "
            f"content_id={self.content_id}, status={self.status})>"
        )
