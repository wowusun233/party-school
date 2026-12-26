from datetime import datetime
from enum import Enum

from pydantic import BaseModel


class ContentType(str, Enum):
    article = "article"
    video = "video"


class ContentStatus(str, Enum):
    draft = "draft"
    published = "published"
    archived = "archived"


class CategoryCreate(BaseModel):
    name: str
    parent_id: int | None = None
    sort_order: int = 0


class CategoryUpdate(BaseModel):
    name: str | None = None
    sort_order: int | None = None


class CategoryResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    name: str
    parent_id: int | None = None
    sort_order: int
    children: list["CategoryResponse"] = []
    created_at: datetime


class TagCreate(BaseModel):
    name: str


class TagResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    name: str
    created_at: datetime


class ContentCreate(BaseModel):
    title: str
    content_type: ContentType
    category_id: int | None = None
    cover_image_url: str | None = None
    body_text: str | None = None
    video_url: str | None = None
    video_duration: int = 0
    summary: str | None = None
    source: str | None = None
    is_public: bool = False
    tag_ids: list[int] = []


class ContentUpdate(BaseModel):
    title: str | None = None
    content_type: ContentType | None = None
    category_id: int | None = None
    cover_image_url: str | None = None
    body_text: str | None = None
    video_url: str | None = None
    video_duration: int | None = None
    summary: str | None = None
    source: str | None = None
    is_public: bool | None = None
    tag_ids: list[int] | None = None


class ContentStatusUpdate(BaseModel):
    status: ContentStatus


class ContentResponse(BaseModel):
    study: dict | None = None
    model_config = {"from_attributes": True}
    id: int
    title: str
    content_type: ContentType
    category_id: int | None = None
    category_name: str | None = None
    cover_image_url: str | None = None
    body_text: str | None = None
    video_url: str | None = None
    video_duration: int
    summary: str | None = None
    source: str | None = None
    view_count: int
    is_public: bool
    status: ContentStatus
    tag_ids: list[int] = []
    created_by: int | None = None
    published_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    tags: list[TagResponse] = []
