from datetime import datetime
from enum import Enum
from typing import Any

from pydantic import BaseModel, StrictBool, field_validator

from app.schemas.policy import Draft


class QuestionType(str, Enum):
    single_choice = "single_choice"
    multi_choice = "multi_choice"
    true_false = "true_false"


class Difficulty(str, Enum):
    easy = "easy"
    medium = "medium"
    hard = "hard"


class QuestionStatus(str, Enum):
    active = "active"
    inactive = "inactive"


class OptionItem(BaseModel):
    model_config = {"from_attributes": True}
    key: str
    text: str


def _normalize_options(v: Any) -> list[dict[str, str]]:
    """Accept options as list, dict, or mixed and normalize to [{key, text}]."""
    if isinstance(v, dict):
        return [{"key": k, "text": str(val)} for k, val in v.items()]
    if isinstance(v, list):
        result = []
        for o in v:
            if isinstance(o, dict):
                result.append(o)
            elif isinstance(o, str):
                result.append({"key": o, "text": o})
        return result
    return []


class BatchDeleteRequest(BaseModel):
    ids: list[int]


class QuestionCategoryCreate(BaseModel):
    name: str
    parent_id: int | None = None
    sort_order: int = 0


class QuestionCategoryResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    name: str
    parent_id: int | None = None
    sort_order: int
    children: list["QuestionCategoryResponse"] = []
    created_at: datetime


class QuestionCreate(BaseModel):
    category_id: int | None = None
    question_type: QuestionType
    difficulty: Difficulty = Difficulty.medium
    stem: str
    options: list[OptionItem]
    answer: str
    analysis: str | None = None
    score: float = 1.0


class QuestionUpdate(BaseModel):
    confirmed: StrictBool = False
    before: Draft | None = None
    category_id: int | None = None
    question_type: QuestionType | None = None
    difficulty: Difficulty | None = None
    stem: str | None = None
    options: list[OptionItem] | None = None
    answer: str | None = None
    analysis: str | None = None
    score: float | None = None
    status: QuestionStatus | None = None


class QuestionResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    category_id: int | None = None
    category_name: str | None = None
    question_type: QuestionType
    difficulty: Difficulty
    stem: str
    options: list[OptionItem]
    answer: str
    analysis: str | None = None
    score: float
    status: QuestionStatus
    held: bool = False
    held_policy_id: int | None = None
    created_by: int | None = None
    created_at: datetime
    updated_at: datetime

    @field_validator("options", mode="before")
    @classmethod
    def normalize_options(cls, v: Any) -> list[dict[str, str]]:
        return _normalize_options(v)
