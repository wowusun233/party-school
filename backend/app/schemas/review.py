"""复习相关 Schema。"""

from datetime import datetime
from typing import Optional

from pydantic import BaseModel, Field


class ReviewQuizQuestion(BaseModel):
    """微测验题目。"""

    id: int
    question_type: str
    stem: str
    options: list[dict[str, str]] = []
    difficulty: Optional[str] = None
    # True 表示这是同分类抽的「变式题」，不是当初答错的那道原题
    is_variant: bool = False


class ReviewItemResponse(BaseModel):
    id: int
    source_type: str
    source_id: int
    origin: str
    step: int
    title: str
    summary: Optional[str] = None
    cover_image_url: Optional[str] = None
    content_type: Optional[str] = None
    due_at: datetime
    overdue_days: int = 0
    # overdue / today / upcoming
    group: str = "today"
    # card（要点卡片） / quiz（微测验）
    action: str = "card"
    wrong_count: int = 0
    category: str = ""
    correct_streak: int = 0
    previous_answer: Optional[str] = None
    original: Optional[ReviewQuizQuestion] = None
    quiz: Optional[ReviewQuizQuestion] = None


class ReviewTodayResponse(BaseModel):
    due_today: int = 0
    overdue: int = 0
    upcoming: int = 0
    total_pending: int = 0
    completed_today: int = 0
    tomorrow: int = 0
    mastered_count: int = 0
    items: list[ReviewItemResponse] = []


class ReviewSummaryResponse(BaseModel):
    total_pending: int = 0
    upcoming: int = 0
    mastered_count: int = 0
    completed_today: int = 0
    due_today: int = 0
    overdue: int = 0


class ReviewQuizSubmit(BaseModel):
    # 客户端实际作答的题目（可能是变式题，所以由客户端回传）
    question_id: int
    answer: str = Field(min_length=1, max_length=100)


class ReviewAdvanceResponse(BaseModel):
    next_due_at: Optional[datetime] = None
    next_interval_days: int = 0
    status: str = "pending"
    mastered: bool = False


class ReviewQuizResult(ReviewAdvanceResponse):
    is_correct: bool
    correct_answer: str
    analysis: Optional[str] = None
    wrong_count: int = 0
