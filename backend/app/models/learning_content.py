"""Learning content models — Categories, tags, content items, and their associations."""

import enum
from datetime import datetime
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import (
    Boolean,
    DateTime,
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
    from app.models.user import User


# ---------------------------------------------------------------------------
# Enums
# ---------------------------------------------------------------------------


class ContentTypeEnum(str, enum.Enum):
    article = "article"
    video = "video"


class ContentStatusEnum(str, enum.Enum):
    draft = "draft"
    published = "published"
    archived = "archived"


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


class ContentCategory(Base):
    __tablename__ = "content_categories"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    parent_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("content_categories.id"), nullable=True
    )
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    # Self-referential
    parent: Mapped[Optional["ContentCategory"]] = relationship(
        "ContentCategory", remote_side=[id], back_populates="children"
    )
    children: Mapped[List["ContentCategory"]] = relationship(
        "ContentCategory", back_populates="parent"
    )

    # Related
    learning_contents: Mapped[List["LearningContent"]] = relationship(
        "LearningContent", back_populates="category"
    )

    def __repr__(self) -> str:
        return f"<ContentCategory(id={self.id}, name='{self.name}')>"


class Tag(Base):
    __tablename__ = "tags"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(50), unique=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    # Many-to-many with LearningContent
    content_mappings: Mapped[List["ContentTagMapping"]] = relationship(
        "ContentTagMapping", back_populates="tag"
    )

    def __repr__(self) -> str:
        return f"<Tag(id={self.id}, name='{self.name}')>"


class LearningContent(Base):
    __tablename__ = "learning_contents"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    content_type: Mapped[ContentTypeEnum] = mapped_column(
        SAEnum(ContentTypeEnum, values_callable=lambda obj: [e.value for e in obj]),
        nullable=False,
    )
    category_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("content_categories.id"), nullable=True
    )
    cover_image_url: Mapped[Optional[str]] = mapped_column(
        String(255), nullable=True
    )
    body_text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    video_url: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    video_duration: Mapped[int] = mapped_column(Integer, default=0)
    summary: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    source: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    view_count: Mapped[int] = mapped_column(Integer, default=0)
    is_public: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[ContentStatusEnum] = mapped_column(
        SAEnum(ContentStatusEnum, values_callable=lambda obj: [e.value for e in obj]),
        default=ContentStatusEnum.draft,
    )
    created_by: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True
    )
    published_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now()
    )

    # ---- Relationships ----
    category: Mapped[Optional["ContentCategory"]] = relationship(
        "ContentCategory", back_populates="learning_contents"
    )
    tag_mappings: Mapped[List["ContentTagMapping"]] = relationship(
        "ContentTagMapping",
        back_populates="content",
        cascade="all, delete-orphan",
    )
    # Direct access to tags via secondary (optional convenience)
    tags: Mapped[List["Tag"]] = relationship(
        "Tag",
        secondary="content_tag_mapping",
        primaryjoin="LearningContent.id == ContentTagMapping.content_id",
        secondaryjoin="ContentTagMapping.tag_id == Tag.id",
        viewonly=True,
    )
    creator: Mapped[Optional["User"]] = relationship("User", foreign_keys=[created_by])

    @property
    def category_name(self) -> str | None:
        return self.category.name if self.category else None

    @property
    def tag_ids(self) -> list[int]:
        return [t.id for t in self.tags] if self.tags else []

    def __repr__(self) -> str:
        return f"<LearningContent(id={self.id}, title='{self.title}', type={self.content_type})>"


class ContentTagMapping(Base):
    __tablename__ = "content_tag_mapping"
    __table_args__ = (
        UniqueConstraint("content_id", "tag_id", name="uq_content_tag"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    content_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("learning_contents.id", ondelete="CASCADE"),
        nullable=False,
    )
    tag_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("tags.id", ondelete="CASCADE"),
        nullable=False,
    )

    # ---- Relationships ----
    content: Mapped["LearningContent"] = relationship(
        "LearningContent", back_populates="tag_mappings"
    )
    tag: Mapped["Tag"] = relationship("Tag", back_populates="content_mappings")

    def __repr__(self) -> str:
        return f"<ContentTagMapping(content_id={self.content_id}, tag_id={self.tag_id})>"
