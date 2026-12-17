"""AI log models — NL query, evaluation, and recommendation logs."""

import enum
from datetime import date, datetime
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from sqlalchemy import (
    Boolean,
    Date,
    Enum as SAEnum,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    func,
)
from sqlalchemy.dialects.mysql import JSON
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base

if TYPE_CHECKING:
    from app.models.user import User


# ---------------------------------------------------------------------------
# Enums
# ---------------------------------------------------------------------------


class TriggerTypeEnum(str, enum.Enum):
    homepage = "homepage"
    post_learning = "post_learning"
    post_test = "post_test"
    scheduled = "scheduled"


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


class AiNlQueryLog(Base):
    __tablename__ = "ai_nl_query_logs"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True
    )
    query_text: Mapped[str] = mapped_column(Text, nullable=False)
    generated_sql: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    query_params: Mapped[Optional[Dict[str, Any]]] = mapped_column(
        JSON, nullable=True
    )
    response_data: Mapped[Optional[Dict[str, Any]]] = mapped_column(
        JSON, nullable=True
    )
    tokens_used: Mapped[int] = mapped_column(Integer, default=0)
    elapsed_ms: Mapped[int] = mapped_column(Integer, default=0)
    is_success: Mapped[bool] = mapped_column(Boolean, default=True)
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    # ---- Relationships ----
    user: Mapped[Optional["User"]] = relationship("User")

    def __repr__(self) -> str:
        return (
            f"<AiNlQueryLog(id={self.id}, user_id={self.user_id}, "
            f"is_success={self.is_success})>"
        )


class AiEvaluationLog(Base):
    __tablename__ = "ai_evaluation_logs"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True
    )
    evaluation_period_start: Mapped[Optional[date]] = mapped_column(
        Date, nullable=True
    )
    evaluation_period_end: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    learning_score: Mapped[Optional[float]] = mapped_column(
        Numeric(5, 2), nullable=True
    )
    test_score: Mapped[Optional[float]] = mapped_column(Numeric(5, 2), nullable=True)
    exam_score: Mapped[Optional[float]] = mapped_column(Numeric(5, 2), nullable=True)
    composite_score: Mapped[Optional[float]] = mapped_column(
        Numeric(5, 2), nullable=True
    )
    comments: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    suggestions: Mapped[Optional[List[Any]]] = mapped_column(JSON, nullable=True)
    evidence: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    weak_areas: Mapped[Optional[List[Any]]] = mapped_column(JSON, nullable=True)
    # ── 六维能力：**存 AI 的原始打分** ────────────────────────────────────────
    #  这一列存的是**源数据**（AI 在生成报告时按六个维度打的分），不是推导结果。
    #    为什么要存：
    #      · 「评分权重可调」这个需求要求 **综合分 = Σ(六维 × 权重)**，
    #        而加权必须有**独立的原始维度分**做输入；
    #      · 原来是"综合分由 AI 看着给 + 六维从综合分反推"——
    #        循环依赖，权重根本无处可加（调了也不生效）。
    #      · 存下来之后，**小程序报告页和管理后台读的是同一个值**。
    #
    #  与曾经加过又撤掉的那一列**不是一回事**：
    #      撤掉的那次：往这里存"推导出来的六维"→ 派生数据，存了会变死数据、与分数脱钩；
    #      这一次    ：存"AI 的原始打分"→ 源数据，是加权计算的输入，必须存。
    #
    #  老记录这一列是 NULL —— 读取一律走 `ai_service.resolve_dimensions()`，
    #    它会退回推导，**保证新旧数据在两端表现一致**。
    dimensions: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    tokens_used: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    # ---- Relationships ----
    user: Mapped[Optional["User"]] = relationship("User")

    def __repr__(self) -> str:
        return f"<AiEvaluationLog(id={self.id}, user_id={self.user_id})>"


class AiRecommendationLog(Base):
    __tablename__ = "ai_recommendation_logs"
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True
    )
    trigger_type: Mapped[TriggerTypeEnum] = mapped_column(
        SAEnum(TriggerTypeEnum, values_callable=lambda obj: [e.value for e in obj]),
        nullable=False,
    )
    recommendations: Mapped[List[Any]] = mapped_column(JSON, nullable=False)
    tokens_used: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    # ---- Relationships ----
    user: Mapped[Optional["User"]] = relationship("User")

    def __repr__(self) -> str:
        return (
            f"<AiRecommendationLog(id={self.id}, user_id={self.user_id}, "
            f"trigger_type={self.trigger_type})>"
        )


class ChatSourceEnum(str, enum.Enum):
    """AI 对话的来源渠道 —— 统计页按来源分开看。

     前端**必传** source，不要靠猜。关怀版和标准版是两套 UI、两拨用户，
       混在一起统计就分不出"老人用得多还是年轻人用得多"。
    """

    assistant = "assistant"  # 标准版 AI 助手（悬浮球 / 底栏入口）
    care = "care"  # 关怀版 AI 助手（大字面板）
    tutor = "tutor"  # 文章页 AI 助教（带 content_id，只读那一篇）


class AiChatLog(Base):
    """AI 对话日志（助手 / 关怀版 / 助教）。

     为什么**单独一张表**、不并进 AiNlQueryLog：
       `AiNlQueryLog` 是「自然语言问数」的日志，字段是 query_text / generated_sql /
       response_data —— 那是**查询链路**（后台管理员问数，产出 SQL 和图表）。
       AI 对话是**另一条链路**（移动端党员问助手/助教，产出自然语言答案）。
       两者统计口径完全不同（一个看 SQL 成功率，一个看入口用量和问答长度），
       混一张表会让两边的统计都变糊。

     写日志**绝不能影响对话本身** —— 见 ai_service._log_chat 的注释。
    """

    __tablename__ = "ai_chat_logs"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True
    )
    source: Mapped[ChatSourceEnum] = mapped_column(
        SAEnum(ChatSourceEnum, values_callable=lambda obj: [e.value for e in obj]),
        nullable=False,
    )
    # 用户这一轮问的原文（截断到 500 字，只用于统计和抽样看，不做内容分析）
    question: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # 只存**答案长度**，不存答案正文 —— 答案可能很长，而且统计上只需要"答了多少字"
    answer_length: Mapped[int] = mapped_column(Integer, default=0)
    # 助教那条路才有（关联到具体文章）；助手/关怀版为 NULL
    content_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("learning_contents.id"), nullable=True
    )
    tokens_used: Mapped[int] = mapped_column(Integer, default=0)
    elapsed_ms: Mapped[int] = mapped_column(Integer, default=0)
    is_success: Mapped[bool] = mapped_column(Boolean, default=True)
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    # ---- Relationships ----
    user: Mapped[Optional["User"]] = relationship("User")

    def __repr__(self) -> str:
        return (
            f"<AiChatLog(id={self.id}, user_id={self.user_id}, "
            f"source={self.source}, is_success={self.is_success})>"
        )
