"""User model — Party school members, secretaries, and admins."""

import enum
from datetime import date, datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import (
    Date,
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
    from app.models.organization import Organization
    from app.models.learning_record import LearningRecord


class GenderEnum(str, enum.Enum):
    male = "male"
    female = "female"
    other = "other"


class UserRoleEnum(str, enum.Enum):
    super_admin = "super_admin"
    admin = "admin"
    branch_secretary = "branch_secretary"
    member = "member"


class UserStatusEnum(str, enum.Enum):
    active = "active"
    inactive = "inactive"


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(50), unique=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    real_name: Mapped[str] = mapped_column(String(50), nullable=False)
    gender: Mapped[GenderEnum] = mapped_column(
        SAEnum(GenderEnum, values_callable=lambda obj: [e.value for e in obj]),
        default=GenderEnum.other,
    )
    phone: Mapped[Optional[str]] = mapped_column(String(20), unique=True, nullable=True)
    email: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    avatar_url: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    org_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("organizations.id"), nullable=True
    )
    role: Mapped[UserRoleEnum] = mapped_column(
        SAEnum(UserRoleEnum, values_callable=lambda obj: [e.value for e in obj]),
        default=UserRoleEnum.member,
    )
    party_join_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    # 浙里办统一身份标识（SSO userId），用于跨端稳定绑定；普通账号为空
    zheliban_user_id: Mapped[Optional[str]] = mapped_column(
        String(64), nullable=True, index=True
    )
    status: Mapped[UserStatusEnum] = mapped_column(
        SAEnum(UserStatusEnum, values_callable=lambda obj: [e.value for e in obj]),
        default=UserStatusEnum.active,
    )
    remark: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    last_login_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now()
    )

    # ---- Relationships ----
    organization: Mapped[Optional["Organization"]] = relationship(
        "Organization", back_populates="users"
    )
    learning_records: Mapped[List["LearningRecord"]] = relationship(
        "LearningRecord", back_populates="user"
    )

    @property
    def org_name(self) -> str | None:
        return self.organization.name if self.organization else None

    def __repr__(self) -> str:
        return f"<User(id={self.id}, username='{self.username}', role={self.role})>"
