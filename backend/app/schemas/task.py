from datetime import date, datetime
from enum import Enum

from pydantic import BaseModel


class TaskStatus(str, Enum):
    draft = "draft"
    active = "active"
    closed = "closed"


class TaskCreate(BaseModel):
    title: str
    description: str | None = None
    org_id: int | None = None  # branch_secretary auto-sets this from their org
    start_date: date
    end_date: date
    is_mandatory: bool = True
    content_ids: list[int] = []


class TaskUpdate(BaseModel):
    title: str | None = None
    description: str | None = None
    org_id: int | None = None
    start_date: date | None = None
    end_date: date | None = None
    is_mandatory: bool | None = None
    status: TaskStatus | None = None
    content_ids: list[int] | None = None


class TaskStatusUpdate(BaseModel):
    status: TaskStatus


class TaskContentAdd(BaseModel):
    content_ids: list[int]


class TaskContentOrderItem(BaseModel):
    model_config = {"from_attributes": True}
    content_id: int
    sort_order: int


class TaskContentOrder(BaseModel):
    items: list[TaskContentOrderItem]


class TaskContentItemResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    content_id: int
    title: str
    content_type: str
    sort_order: int
    study: dict | None = None


class TaskResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    title: str
    description: str | None = None
    org_id: int | None = None
    org_name: str | None = None
    assigned_by: int | None = None
    start_date: date | None = None
    end_date: date | None = None
    status: TaskStatus
    task_state: dict | None = None
    remaining_seconds: int | None = None
    is_mandatory: bool
    content_count: int = 0
    created_at: datetime
    updated_at: datetime
    content_items: list[TaskContentItemResponse] = []
    my_completed_count: int = 0
    my_progress_percent: int = 0


class TaskProgressResponse(BaseModel):
    model_config = {"from_attributes": True}
    user_id: int
    real_name: str
    org_name: str
    completed_count: int
    total_count: int
    progress_percent: float
