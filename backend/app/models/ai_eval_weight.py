"""AI 综合评价报告的**评分权重**配置。

 为什么单独一张表、而不是塞进别的地方：
    评分权重支持动态调整。
    它是**全站唯一的一份配置**（不是每个组织一套、也不是每个用户一套），
    所以用**单行表**：永远只有 id=1 那一行，没有就按默认值建。

 键名用**英文规范名**（与 AI 返回的 `dimensions` 原始 key 一致），
    中文名（学习投入度…）只在计算和展示时映射 —— 见 ai_service.DIMENSION_NAME_MAP。
    

 权重**只影响之后新生成的报告**：
    综合分是在生成报告时按当时权重要算出来写进 log 的，
    不会回头重算历史记录（重算会让用户看到的分数无缘无故变化）。
"""

from datetime import datetime
from typing import Optional

from sqlalchemy import Integer, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


# 六个维度的默认权重（合计 100）
DEFAULT_WEIGHTS: dict[str, int] = {
    "engagement": 30,        # 学习投入度
    "knowledge": 25,         # 知识掌握度
    "completion": 25,        # 任务完成度
    "exam_performance": 15,  # 考试表现力
    "consistency": 5,        # 学习持续性
    "overall_quality": 0,    # 综合素养
}


class AiEvalWeightConfig(Base):
    """评分权重（**单行**，id 恒为 1）。"""

    __tablename__ = "ai_eval_weight_config"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)

    # 六个维度的权重（整数百分比）。合计必须 = 100 —— 由接口层校验。
    engagement: Mapped[int] = mapped_column(Integer, nullable=False, default=30)
    knowledge: Mapped[int] = mapped_column(Integer, nullable=False, default=25)
    completion: Mapped[int] = mapped_column(Integer, nullable=False, default=25)
    exam_performance: Mapped[int] = mapped_column(Integer, nullable=False, default=15)
    consistency: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    overall_quality: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    updated_at: Mapped[Optional[datetime]] = mapped_column(
        nullable=True, onupdate=func.now()
    )
    updated_by: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)

    def as_dict(self) -> dict[str, int]:
        return {
            "engagement": int(self.engagement),
            "knowledge": int(self.knowledge),
            "completion": int(self.completion),
            "exam_performance": int(self.exam_performance),
            "consistency": int(self.consistency),
            "overall_quality": int(self.overall_quality),
        }

    def __repr__(self) -> str:
        return f"<AiEvalWeightConfig {self.as_dict()}>"
