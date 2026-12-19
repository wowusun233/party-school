from datetime import datetime

from pydantic import BaseModel


class OverviewStats(BaseModel):
    total_users: int = 0
    active_users: int = 0
    total_contents: int = 0
    completion_rate: float = 0.0
    learning_record_count: int | None = None
    completed_record_count: int | None = None
    avg_study_hours: float = 0.0
    avg_study_seconds: int | None = None
    total_exams: int = 0
    avg_score: float | None = None
    pass_rate: float | None = None


class LearningStats(BaseModel):
    daily_active: list[dict] = []
    completion_by_org: list[dict] = []
    duration_by_org: list[dict] = []
    top_contents: list[dict] = []


class ExamStats(BaseModel):
    score_distribution: list[dict] = []
    pass_rate_by_org: list[dict] = []
    score_trend: list[dict] = []
    # ★ 按「考试」（Test）分组 —— 页面叫「考试统计」，主角就是它。
    #  **这个字段必须在这里声明**：本路由带了 `response_model=ExamStats`，
    #      FastAPI 会**按 schema 过滤返回值** —— service 里返回了 test_stats，
    #      但 schema 没声明，就会被**静默丢掉**（现象：接口返回里根本没这个字段，
    #      而源码里明明写了）。踩过一次，查了半天才想到是 schema 而不是陈旧进程。
    test_stats: list[dict] = []
    # 按「试卷」（ExamPaper）分组 —— 次级视角，一份试卷可能被多场考试复用。
    paper_stats: list[dict] = []
