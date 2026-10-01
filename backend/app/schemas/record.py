from datetime import date, datetime

from pydantic import BaseModel


class RecordCreate(BaseModel):
    content_id: int
    task_id: int | None = None
    duration_seconds: int = 0
    progress_percent: float = 0.0


class RecordResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    user_id: int
    content_id: int
    content_title: str
    content_type: str = ""
    task_id: int | None = None
    task_title: str = ""
    duration_seconds: int
    progress_percent: float
    status: str
    started_at: datetime
    completed_at: datetime | None = None
    created_at: datetime


class MyTaskResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    title: str
    description: str | None = None
    org_id: int
    org_name: str
    start_date: date
    end_date: date
    status: str
    is_mandatory: bool
    completed_count: int
    total_count: int
    progress_percent: float
