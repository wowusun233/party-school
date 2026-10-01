"""Learning task models — Tasks assigned to organizations with content items."""

import enum
from datetime import date, datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import (
    Boolean,
    Date,
    Enum as SAEnum,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base

if TYPE_CHECKING:
    from app.models.organization import Organization
    from app.models.user import User
    from app.models.learning_content import LearningContent


class TaskStatusEnum(str, enum.Enum):
    draft = "draft"
    active = "active"
    closed = "closed"


class LearningTask(Base):
    __tablename__ = "learning_tasks"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    org_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("organizations.id"), nullable=True
    )
    assigned_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True
    )
    start_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    end_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    status: Mapped[TaskStatusEnum] = mapped_column(
        SAEnum(TaskStatusEnum, values_callable=lambda obj: [e.value for e in obj]),
        default=TaskStatusEnum.draft,
    )
    is_mandatory: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now()
    )

    # ---- Relationships ----
    organization: Mapped[Optional["Organization"]] = relationship(
        "Organization", back_populates="learning_tasks"
    )
    assigner: Mapped[Optional["User"]] = relationship(
        "User", foreign_keys=[assigned_by]
    )
    content_items: Mapped[List["TaskContentItem"]] = relationship(
        "TaskContentItem", back_populates="task", cascade="all, delete-orphan"
    )
    # Direct access to content through task_content_items
    contents: Mapped[List["LearningContent"]] = relationship(
        "LearningContent",
        secondary="task_content_items",
        primaryjoin="LearningTask.id == TaskContentItem.task_id",
        secondaryjoin="TaskContentItem.content_id == LearningContent.id",
        viewonly=True,
    )

    @property
    def org_name(self) -> str | None:
        return self.organization.name if self.organization else None

    @property
    def content_count(self) -> int:
        return len(self.content_items) if self.content_items else 0

    def __repr__(self) -> str:
        return f"<LearningTask(id={self.id}, title='{self.title}', status={self.status})>"


class TaskContentItem(Base):
    __tablename__ = "task_content_items"
    __table_args__ = (
        UniqueConstraint("task_id", "content_id", name="uq_task_content"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    task_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("learning_tasks.id", ondelete="CASCADE"),
        nullable=False,
    )
    content_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("learning_contents.id"),
        nullable=False,
    )
    sort_order: Mapped[int] = mapped_column(Integer, default=0)

    # ---- Relationships ----
    task: Mapped["LearningTask"] = relationship(
        "LearningTask", back_populates="content_items"
    )
    content: Mapped["LearningContent"] = relationship("LearningContent", lazy="selectin")

    @property
    def title(self) -> str:
        return self.content.title if self.content else ""

    @property
    def content_type(self) -> str:
        return self.content.content_type.value if self.content and hasattr(self.content.content_type, "value") else str(self.content.content_type) if self.content else ""

    def __repr__(self) -> str:
        return f"<TaskContentItem(task_id={self.task_id}, content_id={self.content_id})>"
