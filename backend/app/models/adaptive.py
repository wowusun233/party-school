"""知识图谱的人工节点、边，题版继承关系，以及独立的组卷和练习记录。"""
from datetime import datetime

from sqlalchemy import ForeignKey, JSON, String
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.models.policy import utcnow


class KnowledgePoint(Base):
    __tablename__ = "knowledge_points"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(80), unique=True)
    revision: Mapped[int] = mapped_column(default=1)
    __mapper_args__ = {"version_id_col": revision}


class PointQuestion(Base):
    __tablename__ = "point_questions"

    point_id: Mapped[int] = mapped_column(ForeignKey("knowledge_points.id"), primary_key=True)
    question_id: Mapped[int] = mapped_column(ForeignKey("questions.id"), primary_key=True)


class PointMaterial(Base):
    __tablename__ = "point_materials"

    point_id: Mapped[int] = mapped_column(ForeignKey("knowledge_points.id"), primary_key=True)
    content_id: Mapped[int] = mapped_column(
        ForeignKey("learning_contents.id", ondelete="CASCADE"), primary_key=True
    )


class PointPrerequisite(Base):
    __tablename__ = "point_prerequisites"

    point_id: Mapped[int] = mapped_column(ForeignKey("knowledge_points.id"), primary_key=True)
    prerequisite_id: Mapped[int] = mapped_column(ForeignKey("knowledge_points.id"), primary_key=True)


class QuestionTransition(Base):
    """普通对照改题也保留继承关系。条例改题已有 QuestionRevision。"""
    __tablename__ = "question_transitions"

    old_id: Mapped[int] = mapped_column(ForeignKey("questions.id"), primary_key=True)
    new_id: Mapped[int] = mapped_column(ForeignKey("questions.id"), unique=True)
    changed_at: Mapped[datetime] = mapped_column(default=utcnow)


class AdaptiveRun(Base):
    __tablename__ = "adaptive_runs"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # 同一人最多一份未交智能练习。管理员组卷预览不占此名额。
    open_user: Mapped[int | None] = mapped_column(unique=True)
    mode: Mapped[str] = mapped_column(String(16))
    plan: Mapped[dict] = mapped_column(JSON)
    items: Mapped[list] = mapped_column(JSON)
    paper_id: Mapped[int | None] = mapped_column(ForeignKey("exam_papers.id", ondelete="SET NULL"))
    feedback: Mapped[list | None] = mapped_column(JSON)
    updates: Mapped[list | None] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    submitted_at: Mapped[datetime | None]
    version: Mapped[int] = mapped_column(default=1)
    __mapper_args__ = {"version_id_col": version}


ADAPTIVE_MODELS = (KnowledgePoint, PointQuestion, PointMaterial, PointPrerequisite,
                   QuestionTransition, AdaptiveRun)
