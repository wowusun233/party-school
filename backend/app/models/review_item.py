"""复习项模型 —— 艾宾浩斯间隔复习的调度状态。

每个 (用户, 复习单元) 一条记录。复习单元有两类：
  content  —— 学完一篇学习内容，1/3/7 天后推「要点卡片」
  question —— 答错的题，1/3/7 天后推「微测验」

到期判断是惰性的：读接口时用 due_at <= now 过滤，不依赖后台定时任务。
"""

import enum
from datetime import datetime
from typing import Optional

from sqlalchemy import (
    DateTime,
    Enum as SAEnum,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class ReviewSourceTypeEnum(str, enum.Enum):
    content = "content"
    question = "question"


class ReviewOriginEnum(str, enum.Enum):
    first_study = "first_study"
    wrong_answer = "wrong_answer"


class ReviewStatusEnum(str, enum.Enum):
    pending = "pending"
    mastered = "mastered"


class ReviewItem(Base):
    __tablename__ = "review_items"
    __table_args__ = (
        UniqueConstraint(
            "user_id", "source_type", "source_id", name="uq_user_review_source"
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    source_type: Mapped[ReviewSourceTypeEnum] = mapped_column(
        SAEnum(ReviewSourceTypeEnum, values_callable=lambda obj: [e.value for e in obj]),
        nullable=False,
    )
    # content_id 或 question_id（多态，故意不加 FK：源文档删除不应连带删掉复习状态）
    source_id: Mapped[int] = mapped_column(Integer, nullable=False)
    origin: Mapped[ReviewOriginEnum] = mapped_column(
        SAEnum(ReviewOriginEnum, values_callable=lambda obj: [e.value for e in obj]),
        nullable=False,
    )
    # 已走完的复习步数：0=刚入列(1天后到期)，1=已复习一次(3天后)，2=已复习两次(7天后)
    step: Mapped[int] = mapped_column(Integer, default=0)
    first_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    last_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    due_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    # 微测验连续答对次数：答对推进间隔，答错归零
    correct_streak: Mapped[int] = mapped_column(Integer, default=0)
    # 累计答错次数（用于识别高频错题）
    wrong_count: Mapped[int] = mapped_column(Integer, default=0)
    # 只累计微测验错误，考试/练习错误由 test_answers 汇总。
    review_errors: Mapped[int] = mapped_column(Integer, default=0)
    reviewed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    last_question_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    last_answer: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    status: Mapped[ReviewStatusEnum] = mapped_column(
        SAEnum(ReviewStatusEnum, values_callable=lambda obj: [e.value for e in obj]),
        default=ReviewStatusEnum.pending,
    )
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now()
    )

    def __repr__(self) -> str:
        return (
            f"<ReviewItem(id={self.id}, user_id={self.user_id}, "
            f"{self.source_type}={self.source_id}, step={self.step}, due={self.due_at})>"
        )


class ReviewEvent(Base):
    """Immutable evidence. ReviewItem alone only retains the next due date."""
    __tablename__ = "review_events"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    item_id: Mapped[int] = mapped_column(Integer, index=True)
    source_id: Mapped[int] = mapped_column(Integer)
    question_id: Mapped[Optional[int]] = mapped_column(Integer)
    correct: Mapped[Optional[bool]]
    due_at: Mapped[datetime] = mapped_column(DateTime)
    reviewed_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    mastered: Mapped[bool]
