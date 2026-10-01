from pydantic import BaseModel, Field
from typing import TypeVar, Generic

T = TypeVar("T")


class PaginationParams(BaseModel):
    """分页参数（13 个路由在用）。

    必须带上限：没有 le 时 page_size=999999 就等于一次全表拉取。
    上限取 200 而不是 100 —— 小程序任务详情与后台部分列表按 200 取数，
    收紧到 100 会把它们打成 422。
    """

    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=20, ge=1, le=200)


class PaginatedResponse(BaseModel, Generic[T]):
    model_config = {"from_attributes": True}
    items: list[T]
    total: int
    page: int
    page_size: int
    total_pages: int


class MessageResponse(BaseModel):
    model_config = {"from_attributes": True}
    message: str


class ErrorResponse(BaseModel):
    model_config = {"from_attributes": True}
    detail: str
    code: str | None = None
