from datetime import date, datetime

from pydantic import BaseModel, Field


class NLQueryRequest(BaseModel):
    query_text: str = Field(min_length=1, max_length=500)
    indices: list[int] | None = Field(default=None, min_length=1, max_length=300)
    parent_id: int | None = None
    replay_id: int | None = None
    user_id: int | None = None
    org_id: int | None = None


class QueryViewExport(BaseModel):
    indices: list[int] = Field(min_length=1, max_length=300)
    png: str | None = Field(default=None, max_length=4000000)


class NLQueryResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int | None = None
    parent_id: int | None = None
    parent_question: str = ""
    root_id: int | None = None
    turn: int = 1
    basis: str = ""
    choices: list[dict] = []
    filters: list[str] = []
    analysis: str = ""
    advice: str = ""
    stats: dict = {}
    source: str = ""
    answer_text: str
    data: list[dict] = []
    chart_config: dict | None = None
    generated_sql: str = ""
    suggested_questions: list[str] = []


class RecommendationResponse(BaseModel):
    model_config = {"from_attributes": True}
    content_id: int
    title: str
    content_type: str
    category_name: str | None = None
    reason: str
    kind: str = "all"
    duration_seconds: int = 0
    reading_minutes: int = 0
    progress_percent: float | None = None
    target_seconds: int | None = None
    studied_seconds: int | None = None
    required_seconds: int | None = None
    remaining_seconds: int | None = None
    read_ratio: float | None = None
    is_completed: bool = False
    task_state: dict | None = None
    remaining_minutes: int = 0
    evidence: list[str] = Field(default_factory=list)
    task_id: int | None = None
    cover_image_url: str | None = None


class EvaluationRequest(BaseModel):
    user_id: int | None = None
    start_date: date | None = None
    end_date: date | None = None


class EvaluationResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int | None = None
    evidence: dict | None = None
    mode: str = "local"
    composite_score: float | None
    dimensions: dict
    comments: str
    suggestions: list[str]
    weak_areas: list[str]
    evaluation_date: datetime
    exam_count: int | None = None
    period_start: date | None = None
    period_end: date | None = None


class EvaluationHistoryResponse(BaseModel):
    model_config = {"from_attributes": True}
    user_id: int
    evaluations: list[EvaluationResponse]


class QuestionAnalysisRequest(BaseModel):
    question_id: int


class QuestionAnalysisResponse(BaseModel):
    model_config = {"from_attributes": True}
    question_id: int
    analysis: str
    cached: bool = False
    has_bank_analysis: bool = False


class ChatMessage(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    report_id: int | None = Field(default=None, gt=0)
    recommendation_ids: list[int] = Field(default_factory=list, max_length=3)
    hidden_recommendations: list[int] = Field(default_factory=list, max_length=120)
    content_id: int | None = None
    messages: list[ChatMessage] = []

    # 对话来源渠道 —— 统计页按来源分开看（标准版助手 / 关怀版 / 文章页助教）。
    #  前端要传，别让后端猜：关怀版和标准版是两套 UI、两拨用户，
    #    混在一起就分不出"老人用得多还是年轻人用得多"。
    # 取值见 app.models.ai_log.ChatSourceEnum；传了没约定的值会被归到 assistant（不报错）。
    source: str = "assistant"


class ChatResponse(BaseModel):
    reply: str
    tokens: int = 0
    scope: str = ""
    actions: list[dict] = []
    sources: list[dict] = []


class FollowupRequest(BaseModel):
    content_id: int | None = None
    question: str = ""
    answer: str = ""


class FollowupResponse(BaseModel):
    items: list[str] = []
