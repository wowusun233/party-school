from datetime import date, datetime

from pydantic import model_validator, BaseModel


class RecordCreate(BaseModel):
    content_id: int
    task_id: int | None = None
    duration_seconds: int = 0
    progress_percent: float = 0.0


class HeartbeatRequest(BaseModel):
    """学习心跳：客户端每 15 秒上报一次真实阅读情况。"""
    content_id: int
    task_id: int | None = None
    elapsed_seconds: int = 0     # 距上次心跳的真实秒数
    read_ratio: float = 0.0      # 已滚动比例 0~1


class RecordResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    user_id: int
    content_id: int
    content_title: str
    content_type: str = ""
    task_id: int | None = None
    task_title: str = ""
    duration_seconds: int
    progress_percent: float
    read_ratio: float = 0.0
    target_seconds: int = 0
    studied_seconds: int | None = None
    required_seconds: int | None = None
    remaining_seconds: int | None = None
    is_completed: bool = False

    @model_validator(mode="before")
    @classmethod
    def from_record(cls, value):
        if isinstance(value, dict) or not getattr(value, "content", None):
            return value
        from app.services.record_service import progress_facts
        return {**{k: getattr(value, k) for k in cls.model_fields if hasattr(value, k)},
                **progress_facts(value.content, value)}

    status: str
    started_at: datetime
    completed_at: datetime | None = None
    created_at: datetime


class MyTaskResponse(BaseModel):
    model_config = {"from_attributes": True}
    id: int
    title: str
    description: str | None = None
    org_id: int
    org_name: str
    start_date: date
    end_date: date
    status: str
    is_mandatory: bool
    completed_count: int
    total_count: int
    progress_percent: float


class LeaderboardEntry(BaseModel):
    user_id: int
    real_name: str
    avatar_url: str = ""
    gender: str = ""
    org_name: str = ""
    study_minutes: int = 0
    completed_count: int = 0
    points: int = 0
    rank: int = 0


class LeaderboardResponse(BaseModel):
    period: str
    scope: str
    entries: list[LeaderboardEntry] = []
    my_rank: int = 0
    my_points: int = 0
    my_study_minutes: int = 0
    my_completed: int = 0
    total_users: int = 0


class MyStudyStats(BaseModel):
    today_minutes: int = 0
    week_minutes: int = 0
    total_minutes: int = 0
    completed_count: int = 0
    points: int = 0


class OrgLeaderboardEntry(BaseModel):
    org_id: int
    org_name: str
    member_count: int = 0
    total_points: int = 0
    avg_points: float = 0.0
    total_minutes: int = 0
    completed_count: int = 0
    rank: int = 0


class OrgLeaderboardResponse(BaseModel):
    period: str
    entries: list[OrgLeaderboardEntry] = []
    my_org_rank: int = 0
    my_org_name: str = ""
    my_org_points: int = 0
    total_orgs: int = 0
