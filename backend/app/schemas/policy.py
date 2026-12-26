"""严格分开保存、确认和发布请求，禁止在审批时夹带草稿。"""
from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, field_validator


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Preview(Request):
    title: str = Field(min_length=1, max_length=200)
    old_text: str = Field(min_length=1, max_length=100000)
    new_text: str = Field(min_length=1, max_length=100000)
    effective_date: date
    source: str = Field(default="", max_length=1024)
    content_id: int | None = Field(default=None, gt=0)


class Bind(Request):
    question_id: int = Field(gt=0)
    change_index: int = Field(ge=0)


class Option(Request):
    key: str
    text: str


class Draft(Request):
    stem: str
    options: list[Option]
    answer: str
    analysis: str = ""


class Quiz(Request):
    stem: str = Field(max_length=5000)
    answer: Literal["正确", "错误"]
    analysis: str = Field(max_length=10000)


class Edit(Request):
    revision: StrictInt
    proposal: Draft
    group: list[Quiz] = Field(max_length=3)
    delayed: Quiz | None


class Confirm(Request):
    confirmed: StrictBool

    @field_validator("confirmed")
    @classmethod
    def explicit(cls, value):
        if not value:
            raise ValueError("请先核对并明确确认")
        return value


class Decision(Confirm):
    revision: StrictInt
    action: Literal["approve", "pause", "reject", "resume", "dismiss"]
    note: str = Field(default="", max_length=2000)


class Publish(Confirm):
    revision: StrictInt
    audience: Literal["affected", "all"]


class Answer(Request):
    session_id: StrictInt
    index: int = Field(ge=0, le=2, strict=True)
    answer: Literal["正确", "错误"]
