"""Study log — 每次心跳落一条，用于时长统计与排行榜。

为什么单独建表：`learning_records.duration_seconds` 是累计值，
无法回答"这一周学了多久"。按心跳落流水，周榜/月榜才能算准。
"""

from datetime import datetime
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, Index, Integer, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class StudyLog(Base):
    __tablename__ = "study_logs"
    __table_args__ = (
        Index("ix_study_logs_user_time", "user_id", "created_at"),
        Index("ix_study_logs_content_time", "content_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id"), nullable=False)
    content_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("learning_contents.id"), nullable=False
    )
    task_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    # 本次心跳计入的有效秒数（服务端已截断，单次 ≤ 20s）
    seconds: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())

    def __repr__(self) -> str:
        return (
            f"<StudyLog(id={self.id}, user_id={self.user_id}, "
            f"content_id={self.content_id}, seconds={self.seconds})>"
        )
