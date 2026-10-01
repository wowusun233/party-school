"""Organization model — Party branch / committee hierarchy."""

import enum
from datetime import datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import (
    Enum as SAEnum,
    ForeignKey,
    Integer,
    String,
    Text,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base

if TYPE_CHECKING:
    from app.models.user import User
    from app.models.learning_task import LearningTask


class OrgType(str, enum.Enum):
    party_committee = "party_committee"
    branch = "branch"


class Organization(Base):
    __tablename__ = "organizations"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    org_code: Mapped[str] = mapped_column(String(50), unique=True, nullable=False)
    org_type: Mapped[OrgType] = mapped_column(
        SAEnum(OrgType, values_callable=lambda obj: [e.value for e in obj]),
        nullable=False,
    )
    parent_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("organizations.id"), nullable=True
    )
    level: Mapped[int] = mapped_column(Integer, default=1)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now()
    )

    # ---- Self-referential relationships ----
    parent: Mapped[Optional["Organization"]] = relationship(
        "Organization", remote_side=[id], back_populates="children"
    )
    children: Mapped[List["Organization"]] = relationship(
        "Organization", back_populates="parent"
    )

    # ---- Related models ----
    users: Mapped[List["User"]] = relationship("User", back_populates="organization")
    learning_tasks: Mapped[List["LearningTask"]] = relationship(
        "LearningTask", back_populates="organization"
    )

    @property
    def parent_name(self) -> str | None:
        return self.parent.name if self.parent else None

    def __repr__(self) -> str:
        return f"<Organization(id={self.id}, name='{self.name}', org_type={self.org_type})>"
