"""知识点维护、遗传组卷预览与独立练习的输入边界。"""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator, model_validator

from app.schemas.policy import Confirm

PointKey = Annotated[str, Field(pattern=r"^point:[1-9][0-9]{0,9}$")]
PositiveId = Annotated[StrictInt, Field(gt=0, le=2147483647)]


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class PointInput(Request):
    name: str = Field(min_length=1, max_length=80)
    question_ids: list[PositiveId] = Field(max_length=500)
    content_ids: list[PositiveId] = Field(max_length=100)
    prerequisites: list[PointKey] = Field(max_length=100)

    @field_validator("name")
    @classmethod
    def non_blank(cls, value):
        if not value.strip():
            raise ValueError("请输入知识点名称")
        return value.strip()

    @field_validator("question_ids", "content_ids", "prerequisites")
    @classmethod
    def unique(cls, value):
        if len(set(value)) != len(value):
            raise ValueError("请勿重复关联")
        return value


class EditPoint(PointInput):
    revision: PositiveId


class Counts(Request):
    single_choice: StrictInt = Field(ge=0, le=100)
    multi_choice: StrictInt = Field(ge=0, le=100)
    true_false: StrictInt = Field(ge=0, le=100)


class PaperPlan(Request):
    counts: Counts
    topic_ids: list[str] = Field(default_factory=list, max_length=500)
    target_difficulty: float = Field(default=0., ge=-2., le=2.)
    min_revised: StrictInt = Field(default=0, ge=0, le=100)
    seed: StrictInt = Field(default=42, ge=0, le=2147483647)

    @model_validator(mode="after")
    def check_counts(self):
        n = sum(self.counts.model_dump().values())
        if not 1 <= n <= 100 or self.min_revised > n:
            raise ValueError("总题数应为 1 至 100，且不能少于修订题数量")
        return self


class PaperCommit(Confirm):
    title: str = Field(min_length=1, max_length=200)
    duration_minutes: StrictInt = Field(ge=1, le=600)
    score: StrictInt = Field(ge=1, le=100)
    pass_score: float = Field(ge=0, le=10000)


class Practice(Request):
    mode: Literal["personal", "due", "topic"]
    topic_id: str | None = None
    count: StrictInt = Field(ge=1, le=20)


class Submission(Request):
    answers: dict[str, str] = Field(min_length=1, max_length=20)
    ratings: dict[str, Annotated[StrictInt, Field(ge=1, le=4)]] = Field(default_factory=dict, max_length=20)
