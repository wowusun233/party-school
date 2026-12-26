from datetime import datetime
from enum import Enum

from pydantic import BaseModel, field_validator, model_validator


class TestType(str, Enum):
    practice = "practice"
    formal_exam = "formal_exam"


class TestStatus(str, Enum):
    draft = "draft"
    published = "published"
    ended = "ended"


class TestCreate(BaseModel):
    title: str
    paper_id: int | None = None
    paper_group_id: int | None = None
    paper_ids: list[int] | None = None
    test_type: TestType
    start_time: datetime
    end_time: datetime
    max_attempts: int = 1
    shuffle_questions: bool = False
    shuffle_options: bool = False
    assignee_type: str = "org"
    assignee_ids: list[int] = []

    @model_validator(mode="after")
    def _check_paper_source(self):
        sources = [
            self.paper_id is not None,
            self.paper_group_id is not None,
            bool(self.paper_ids),
        ]
        if sum(sources) != 1:
            raise ValueError(
                "必须且只能指定 paper_id、paper_group_id、paper_ids 其中之一"
            )
        return self


class TestUpdate(BaseModel):
    title: str | None = None
    start_time: datetime | None = None
    end_time: datetime | None = None
    max_attempts: int | None = None
    shuffle_questions: bool | None = None
    shuffle_options: bool | None = None


class TestStatusUpdate(BaseModel):
    status: TestStatus


class TestAssignRequest(BaseModel):
    assignee_type: str
    assignee_ids: list[int]


class TestAssignmentResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    assignee_type: str
    assignee_id: int


class TestResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    title: str
    paper_id: int | None = None
    paper_title: str | None = None
    paper_group_id: int | None = None
    paper_group_title: str | None = None
    paper_group_count: int = 0
    paper_ids: list[int] = []
    parallel_count: int = 0

    # 模型里 paper_ids 可能为 NULL(单卷/组卷考试),统一转成空列表
    @field_validator("paper_ids", mode="before")
    @classmethod
    def _none_to_empty(cls, v):
        return v if v else []

    test_type: TestType
    start_time: datetime | None = None
    end_time: datetime | None = None
    max_attempts: int
    shuffle_questions: bool = False
    shuffle_options: bool = False
    status: TestStatus
    assignment_count: int = 0
    read_only: bool = False
    assignments: list[TestAssignmentResponse] = []
    created_by: int | None = None
    created_at: datetime


class MyTestResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    title: str
    paper_id: int | None = None
    paper_title: str | None = None
    paper_group_id: int | None = None
    paper_group_title: str | None = None
    paper_ids: list[int] = []
    parallel_count: int = 0

    # 模型里 paper_ids 可能为 NULL(单卷/组卷考试),统一转成空列表
    @field_validator("paper_ids", mode="before")
    @classmethod
    def _none_to_empty(cls, v):
        return v if v else []

    test_type: TestType
    start_time: datetime | None = None
    end_time: datetime | None = None
    max_attempts: int
    shuffle_questions: bool = False
    shuffle_options: bool = False
    duration_minutes: int = 0
    total_score: float = 0.0
    pass_score: float = 0.0
    question_count: int = 0
    status: TestStatus
    created_by: int | None = None
    created_at: datetime
    attempt_count: int = 0
    best_score: float | None = None
    in_progress_attempt_id: int | None = None
