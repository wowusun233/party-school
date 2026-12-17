from datetime import datetime
from enum import Enum

from pydantic import BaseModel, Field, model_validator


class PaperStatus(str, Enum):
    draft = "draft"
    published = "published"
    archived = "archived"


class PaperQuestionType(str, Enum):
    """题型枚举(本地定义,避免 schemas 依赖 models)。"""

    single_choice = "single_choice"
    multi_choice = "multi_choice"
    true_false = "true_false"


class PaperQuestionItem(BaseModel):
    model_config = {"from_attributes": True}
    question_id: int
    score: float = 1.0


class PaperCreate(BaseModel):
    title: str
    description: str | None = None
    pass_score: float
    duration_minutes: int
    question_ids: list[PaperQuestionItem] = []
    # 乱序防作弊：挂在试卷上，考试继承之（见 result_service.start_attempt）
    shuffle_questions: bool = False
    shuffle_options: bool = False


class PaperUpdate(BaseModel):
    title: str | None = None
    description: str | None = None
    pass_score: float | None = None
    duration_minutes: int | None = None
    shuffle_questions: bool | None = None
    shuffle_options: bool | None = None


class PaperStatusUpdate(BaseModel):
    status: PaperStatus


class PaperQuestionAdd(BaseModel):
    question_id: int
    score: float = 1.0


class PaperQuestionDetail(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    question_id: int
    stem: str = ""
    question_type: str = ""
    difficulty: str = ""
    options: list[dict] = []
    score: float = 0.0
    sort_order: int = 0


class PaperResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    title: str
    description: str | None = None
    total_score: float
    pass_score: float
    duration_minutes: int
    status: PaperStatus
    created_by: int
    question_count: int
    paper_group_id: int | None = None
    set_index: int | None = None
    shuffle_questions: bool = False
    shuffle_options: bool = False
    created_at: datetime
    updated_at: datetime


class PaperDetailResponse(BaseModel):
    model_config = {"from_attributes": True, "populate_by_name": True}
    id: int
    title: str
    description: str | None = None
    total_score: float
    pass_score: float
    duration_minutes: int
    status: PaperStatus
    created_by: int
    question_count: int
    paper_group_id: int | None = None
    set_index: int | None = None
    shuffle_questions: bool = False
    shuffle_options: bool = False
    created_at: datetime
    updated_at: datetime
    questions: list[PaperQuestionDetail] = Field(default=[], validation_alias="paper_questions")


class AutoGenerateRequest(BaseModel):
    """旧契约:兼容 admin 前端的自动组卷请求,内部已改为真随机。"""

    title: str
    category_id: int | None = None
    difficulties: list[str] = []
    single_choice_count: int = 0
    multi_choice_count: int = 0
    true_false_count: int = 0
    # 各题型每题分值；不传则沿用题库里每道题自己的分值
    single_choice_score: float | None = None
    multi_choice_score: float | None = None
    true_false_score: float | None = None
    pass_score: float
    duration_minutes: int


# ── 超星式蓝图组卷(新契约)────────────────────────────────────────────────────


class GenerateDifficultyQuota(BaseModel):
    """题型内按难度带的抽题配额(易/中/难)。"""

    easy: int = Field(default=0, ge=0)
    medium: int = Field(default=0, ge=0)
    hard: int = Field(default=0, ge=0)


class GenerateSectionRequest(BaseModel):
    """超星式题型段落:题型 + 抽题数 + 题型总分 + 可选抽题来源约束。"""

    question_type: PaperQuestionType
    count: int = Field(ge=1)
    total_score: float = Field(gt=0)
    category_ids: list[int] = []
    difficulty: GenerateDifficultyQuota | None = None

    @model_validator(mode="after")
    def _check_section(self):
        if self.difficulty is not None:
            quota_sum = (
                self.difficulty.easy + self.difficulty.medium + self.difficulty.hard
            )
            if quota_sum != self.count:
                raise ValueError(
                    f"难度配额之和({quota_sum})必须等于抽题数量({self.count})"
                )
        cents = round(self.total_score, 2) * 100
        if cents % self.count != 0:
            raise ValueError(
                f"题型总分 {self.total_score} 无法被 {self.count} 道题整除为 0.01 的整数倍,请调整题数或总分"
            )
        return self


class PaperGroupGenerateRequest(BaseModel):
    """蓝图组卷请求:一次生成 1-20 套平行试卷(超星式)。"""

    title: str = Field(min_length=1, max_length=200)
    description: str | None = None
    total_score: float = Field(gt=0)
    pass_score: float = Field(gt=0)
    duration_minutes: int = Field(ge=1)
    set_count: int = Field(default=1, ge=1, le=20)
    sections: list[GenerateSectionRequest] = Field(min_length=1)
    # 乱序防作弊：写在组上，生成时下发到每一套卷
    shuffle_questions: bool = False
    shuffle_options: bool = False

    @model_validator(mode="after")
    def _check_blueprint(self):
        if self.pass_score > self.total_score:
            raise ValueError("及格分不能大于卷面总分")
        section_total = round(sum(s.total_score for s in self.sections), 2)
        if abs(section_total - self.total_score) > 1e-6:
            raise ValueError(
                f"各题型总分之和({section_total})必须等于卷面满分({self.total_score})"
            )
        return self


# ── 试卷组响应 ────────────────────────────────────────────────────────────────


class PaperGroupPaperItem(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    title: str
    total_score: float
    status: PaperStatus
    set_index: int | None = None
    question_count: int
    shuffle_questions: bool = False
    shuffle_options: bool = False
    created_at: datetime


class PaperGroupResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    title: str
    description: str | None = None
    set_count: int
    paper_count: int
    created_by: int | None = None
    created_at: datetime
    updated_at: datetime


class PaperGroupDetailResponse(PaperGroupResponse):
    blueprint: dict | None = None
    papers: list[PaperGroupPaperItem] = []
