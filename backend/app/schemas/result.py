from datetime import datetime

from pydantic import BaseModel, field_validator, model_validator


class SubmitAnswerRequest(BaseModel):
    question_id: int
    user_answer: str


class SubmitTestRequest(BaseModel):
    """Finalize / submit the entire test attempt. No extra fields needed."""
    pass


class QuestionForAttempt(BaseModel):
    id: int
    question_type: str
    stem: str
    options: list[dict]
    sort_order: int


class AttemptStartResponse(BaseModel):
    model_config = {"from_attributes": True}
    attempt_id: int
    test_title: str
    duration_minutes: int
    start_time: datetime
    end_time_limit: datetime | None
    paper_id: int | None = None
    paper_title: str | None = None
    questions: list[QuestionForAttempt]


class AnswerResultResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    question_id: int | None
    user_answer: str | None = None
    is_correct: bool | None = None
    correct_answer: str | None = None
    analysis: str | None = None
    score_awarded: float | None = 0.0
    stem: str = ""
    question_type: str = ""
    options: list[dict] = []

    @field_validator("stem", mode="before")
    @classmethod
    def _legacy_stem(cls, value):
        return value or ""


class TestResultResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    test_id: int | None = None
    test_title: str | None = None
    paper_id: int | None = None
    user_id: int = 0
    user_name: str = ""
    org_name: str = ""
    attempt_number: int
    start_time: datetime | None = None
    submit_time: datetime | None = None
    total_score: float | None = None
    score: float | None = None
    max_score: float | None = None
    test_type: str | None = None
    is_passed: bool | None = None
    status: str
    answers: list[AnswerResultResponse] = []

    @model_validator(mode="after")
    def _hide_pending_grades(self):
        # 本人成绩、管理端成绩和答卷详情均经此响应模型。续答题目由本人专属接口返回。
        if self.status not in ("submitted", "graded"):
            self.answers = []
            self.total_score = self.score = self.is_passed = None
        return self
