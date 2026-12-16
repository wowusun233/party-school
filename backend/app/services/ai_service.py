"""AI service — DeepSeek-powered NL query, recommendations, and evaluations.

Thin wrapper around ai-models package.  ORM-specific data aggregation and
logging stays here; AI logic and prompts live in ai-models/.
"""

import asyncio
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional
from sqlalchemy import func, select, text as sa_text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

# Add project root to path so ai-models can be imported
_project_root = Path(__file__).resolve().parent.parent.parent.parent
if str(_project_root) not in sys.path:
    sys.path.insert(0, str(_project_root))

from ai_models import (  # noqa: E402
    generate_sql,
    validate_sql,
    generate_answer,
    generate_suggestions,
    template_suggestions,
    filter_suggestions,
    get_recommendations_from_api,
    call_evaluation_api,
    compute_local_evaluation,
)

from app.core.exceptions import NotFoundException
from app.core.sql_compat import sql_if
from app.models.ai_log import (
    AiEvaluationLog,
    AiNlQueryLog,
    AiRecommendationLog,
    TriggerTypeEnum,
)
from app.models.learning_content import (
    ContentCategory,
    ContentStatusEnum,
    LearningContent,
)
from app.models.learning_record import LearningRecord, RecordStatusEnum
from app.models.learning_task import LearningTask, TaskStatusEnum
from app.models.organization import Organization
from app.models.question import Question, QuestionCategory
from app.models.test_result import TestAnswer, TestResult
from app.models.user import User
from app.repositories.base import BaseRepository


# ═══════════════════════════════════════════════════════════════════════════════
# 六维能力：**推导**，不是存储
# ═══════════════════════════════════════════════════════════════════════════════


def derive_dimensions(log: Any) -> dict[str, int]:
    """从一条评价日志的三个分数推导出「六维能力」。

     这个函数存在的唯一理由：**同一份数据只能有一处定义**。
        小程序的报告雷达图、管理后台按 id 打开的报告，**必须调同一个函数** ——
        各写一份推导就会出现"两边算出来不一样"，那正是用户最反感的问题。

     但这六维**并不是真正的六个维度**，是把三个分数乘系数凑出来的：
        学习投入度 = learning_score
        知识掌握度 = test_score   × 0.8     ← 与「考试表现力」同源
        任务完成度 = composite    × 0.9
        考试表现力 = test_score                ← 与「知识掌握度」同源
        学习持续性 = learning_score × 0.85   ← 与「学习投入度」同源
        综合素养   = composite    × 0.8     ← 与「任务完成度」同源
        **六个轴只有三个独立信息**，雷达图的形状是被系数造出来的。
        这是既有实现，本次不擅自改（改动会影响小程序显示）；
        若要如实呈现，应改为真正独立的维度或直接显示三维。
    """
    eng = float(log.learning_score or 0)
    exam = float(log.test_score or 0)
    comp_score = float(log.composite_score or 0)
    return {
        "学习投入度": round(eng),
        "知识掌握度": round(exam * 0.8) if exam > 0 else 30,
        "任务完成度": round(comp_score * 0.9) if comp_score > 0 else round(eng * 0.7),
        "考试表现力": round(exam),
        "学习持续性": round(eng * 0.85) if eng > 0 else 25,
        "综合素养": round(comp_score * 0.8) if comp_score > 0 else round((eng + exam) / 2),
    }


def resolve_dimensions(log: Any) -> dict[str, int]:
    """**两端唯一的六维入口** —— 小程序报告页和管理后台都必须调它。

    取值顺序：
      1. `log.dimensions` —— **AI 的原始打分**（2026-09 起新生成的报告都有）
      2. 退回 `derive_dimensions(log)` —— 老记录没有那一列，用同一套推导兜底

     为什么必须共用一个入口：
        用户明确要求「AI 评估报告改动后，管理后台和微信小程序两端一致」。
        如果小程序读推导、后台读新列，**同一条报告在两端就会显示不同的雷达图** ——
        这正是之前踩过的坑（各写一份推导）。
        所以：**新数据读列、老数据推导，但两条路都在这一个函数里**，
        任何一端想拿六维，只能走这里。
    """
    stored = getattr(log, "dimensions", None)

    # 字符串判断必须在 dict 判断之前:JSON 列在不同方言下可能回成字符串。
    #    第一版把这段写在 `isinstance(stored, dict)` 之后，导致它**永远进不去**，
    #    字符串会被当成"没有存值"直接退回推导（测试抓到了）。
    if isinstance(stored, str):
        import json  # noqa: PLC0415

        try:
            stored = json.loads(stored)
        except (ValueError, TypeError):
            stored = None

    if isinstance(stored, dict) and stored:
        return {
            str(k): int(v) if isinstance(v, (int, float)) else v
            for k, v in stored.items()
        }
    return derive_dimensions(log)


# ═══════════════════════════════════════════════════════════════════════════════
# AI 评价权重（**全站唯一一份配置**，单行表）
# ═══════════════════════════════════════════════════════════════════════════════

# 六维的中文名 —— 配置表用英文规范名做键，换文案不会动到配置数据。
DIMENSION_NAME_MAP: dict[str, str] = {
    "engagement": "学习投入度",
    "knowledge": "知识掌握度",
    "completion": "任务完成度",
    "exam_performance": "考试表现力",
    "consistency": "学习持续性",
    "overall_quality": "综合素养",
}


async def get_eval_weights(db: Any) -> dict[str, int]:
    """读评分权重。没有配置行时返回默认值**并补建那一行**（幂等）。

     两端（小程序与管理后台）都不该自己写死权重 —— 一律经这里读。
    """
    from app.models.ai_eval_weight import DEFAULT_WEIGHTS, AiEvalWeightConfig  # noqa: PLC0415

    row = (await db.execute(select(AiEvalWeightConfig).limit(1))).scalars().first()
    if row is None:
        row = AiEvalWeightConfig(**DEFAULT_WEIGHTS)
        db.add(row)
        await db.commit()
        await db.refresh(row)
    return row.as_dict()


async def save_eval_weights(
    db: Any, weights: dict[str, int], updated_by: Optional[int] = None
) -> dict[str, int]:
    """保存评分权重。

     校验在**这里**做（不只靠前端）：
        · 键必须是六个规范名之一；
        · 值必须是 0~100 的整数；
        · **合计必须 = 100** —— 不配平的权重会让综合分失去可比性。
    """
    from app.core.exceptions import BadRequestException  # noqa: PLC0415
    from app.models.ai_eval_weight import DEFAULT_WEIGHTS, AiEvalWeightConfig  # noqa: PLC0415

    unknown = [k for k in weights if k not in DEFAULT_WEIGHTS]
    if unknown:
        raise BadRequestException(f"未知的评分维度：{'、'.join(unknown)}")

    cleaned: dict[str, int] = {}
    for k, v in weights.items():
        try:
            iv = int(v)
        except (TypeError, ValueError):
            raise BadRequestException(f"{k} 的权重必须是整数") from None
        if not (0 <= iv <= 100):
            raise BadRequestException(f"{k} 的权重必须在 0~100 之间")
        cleaned[k] = iv

    # 没传的维度按 0 处理（前端总是传全六个，这里只是兜底）
    for k in DEFAULT_WEIGHTS:
        cleaned.setdefault(k, 0)

    if sum(cleaned.values()) != 100:
        raise BadRequestException(f"权重合计必须是 100，当前是 {sum(cleaned.values())}")

    row = (await db.execute(select(AiEvalWeightConfig).limit(1))).scalars().first()
    if row is None:
        row = AiEvalWeightConfig(**cleaned)
        db.add(row)
    else:
        for k, v in cleaned.items():
            setattr(row, k, v)
    row.updated_by = updated_by
    await db.commit()
    await db.refresh(row)
    return row.as_dict()


# ═══════════════════════════════════════════════════════════════════════════════
# AIService class
# ═══════════════════════════════════════════════════════════════════════════════


class AIService:
    """AI service — delegates to ai-models for LLM calls, keeps ORM logic here."""

    # ═══════════════════════════════════════════════════════════════════════════
    # NL Query (Text → SQL → Answer)
    # ═══════════════════════════════════════════════════════════════════════════

    async def nl_query(
        self,
        db: AsyncSession,
        user_id: int,
        query_text: str,
    ) -> dict[str, Any]:
        """Convert NL query to SQL, execute, return answer + chart + related suggestions."""
        start_time = time.time()
        generated_sql = ""
        error_message = None
        is_success = True
        suggested_questions: list[str] = []

        try:
            sql = await generate_sql(query_text)
            generated_sql = sql
            validate_sql(sql)
            data, columns = await self._execute_sql(db, sql)

            # Fire answer generation and (best-effort) suggestion generation
            # concurrently so total latency is ~max(both), not their sum.
            results = await asyncio.gather(
                generate_answer(query_text, sql, data, columns),
                self._suggest_related_questions(db, query_text, sql, columns, data, user_id),
                return_exceptions=True,
            )

            if isinstance(results[0], BaseException):
                raise results[0]  # keep the historical failure behaviour
            answer_text, chart_config = results[0]
            if isinstance(results[1], list):
                suggested_questions = results[1]
        except Exception as exc:
            is_success = False
            error_message = str(exc)
            data = []
            chart_config = None
            answer_text = f"查询失败: {error_message}"

        elapsed_ms = int((time.time() - start_time) * 1000)

        log = AiNlQueryLog(
            user_id=user_id, query_text=query_text, generated_sql=generated_sql,
            response_data={"data": data, "chart_config": chart_config},
            tokens_used=0, elapsed_ms=elapsed_ms,
            is_success=is_success, error_message=error_message,
        )
        db.add(log)
        await db.commit()
        return {
            "answer_text": answer_text, "data": data, "chart_config": chart_config,
            "generated_sql": generated_sql, "suggested_questions": suggested_questions,
        }

    async def _suggest_related_questions(
        self,
        db: AsyncSession,
        query_text: str,
        sql: str,
        columns: list[str],
        data: list[dict],
        user_id: int,
    ) -> list[str]:
        """Best-effort related suggestions: LLM → template fallback → [].

        Never raises: any failure inside yields an empty list so the main
        query result is unaffected.
        """
        try:
            if not data:
                return []
            previous_texts = await self._load_recent_query_texts(db, user_id)
            try:
                raw = await generate_suggestions(query_text, sql, columns, data, previous_texts)
            except Exception:
                try:
                    raw = template_suggestions(data, columns)
                except Exception:
                    return []
            return filter_suggestions(raw, previous_texts + [query_text], limit=4)
        except Exception:
            return []

    async def _load_recent_query_texts(self, db: AsyncSession, user_id: int) -> list[str]:
        """Recent query texts for a user (newest first) — suggestion dedupe input."""
        result = await db.execute(
            select(AiNlQueryLog.query_text)
            .where(AiNlQueryLog.user_id == user_id)
            .order_by(AiNlQueryLog.created_at.desc())
            .limit(200)
        )
        return [row[0] for row in result.all() if row[0]]

    async def _execute_sql(self, db: AsyncSession, sql: str) -> tuple[list[dict], list[str]]:
        """Execute validated SQL, return rows + column names."""
        result = await db.execute(sa_text(sql))
        rows = result.fetchall()
        if not rows:
            return [], []
        columns = list(result.keys())
        data = [{col: (str(val) if isinstance(val, (datetime, date)) else val) for col, val in zip(columns, row)} for row in rows]
        return data, columns

    # ═══════════════════════════════════════════════════════════════════════════
    # Recommendations
    # ═══════════════════════════════════════════════════════════════════════════

    async def get_recommendations(self, db: AsyncSession, user_id: int) -> list[dict[str, Any]]:
        """Return personalised content recommendations via ai-models."""
        try:
            result = await db.execute(
                select(User).options(selectinload(User.organization)).where(User.id == user_id)
            )
            user = result.scalar_one_or_none()
            if user is None:
                raise NotFoundException("用户不存在")

            thirty_days_ago = datetime.now(timezone.utc) - timedelta(days=30)

            # Recent learning
            recent_records_result = await db.execute(
                select(LearningRecord.content_id, LearningContent.title, LearningContent.content_type,
                       LearningRecord.progress_percent, LearningRecord.status)
                .join(LearningContent, LearningContent.id == LearningRecord.content_id)
                .where(LearningRecord.user_id == user_id, LearningRecord.updated_at >= thirty_days_ago)
                .order_by(LearningRecord.updated_at.desc()).limit(30)
            )
            recent_records = [{
                "content_id": r.content_id, "title": r.title, "content_type": r.content_type,
                "progress": float(r.progress_percent or 0),
                "status": r.status.value if hasattr(r.status, "value") else str(r.status),
            } for r in recent_records_result]

            # Wrong answers
            wrong_result = await db.execute(
                select(Question.category_id, Question.question_type, Question.difficulty)
                .join(TestAnswer, TestAnswer.question_id == Question.id)
                .join(TestResult, TestResult.id == TestAnswer.result_id)
                .where(TestResult.user_id == user_id, TestAnswer.is_correct == False)  # noqa: E712
                .limit(20)
            )
            wrong_questions = [{
                "category_id": w.category_id,
                "question_type": w.question_type.value if hasattr(w.question_type, "value") else str(w.question_type),
                "difficulty": w.difficulty.value if hasattr(w.difficulty, "value") else str(w.difficulty),
            } for w in wrong_result]

            # Incomplete tasks
            incomplete_tasks_result = await db.execute(
                select(LearningTask.id, LearningTask.title).where(
                    LearningTask.org_id == user.org_id, LearningTask.status == TaskStatusEnum.active,
                    ~LearningTask.id.in_(select(LearningRecord.task_id).where(
                        LearningRecord.user_id == user_id, LearningRecord.status == RecordStatusEnum.completed))
                ).limit(10)
            )
            incomplete_tasks = [{"task_id": t.id, "title": t.title} for t in incomplete_tasks_result]

            # Available content
            available_result = await db.execute(
                select(LearningContent.id, LearningContent.title, LearningContent.content_type,
                       LearningContent.summary, LearningContent.cover_image_url, ContentCategory.name.label("category_name"))
                .outerjoin(ContentCategory, ContentCategory.id == LearningContent.category_id)
                .where(LearningContent.status == ContentStatusEnum.published, LearningContent.is_public == True)  # noqa: E712
                .limit(50)
            )
            available_contents = [{
                "id": c.id, "title": c.title,
                "content_type": c.content_type.value if hasattr(c.content_type, "value") else str(c.content_type),
                "summary": c.summary or "", "category_name": c.category_name or "", "cover_image_url": c.cover_image_url or "",
            } for c in available_result]

            profile = {
                "user_name": user.real_name,
                "org_name": user.organization.name if user.organization else "",
                "role": user.role.value if hasattr(user.role, "value") else str(user.role),
            }

            recommendations = await get_recommendations_from_api(
                profile, recent_records, wrong_questions, incomplete_tasks, available_contents
            )

            log = AiRecommendationLog(user_id=user_id, trigger_type=TriggerTypeEnum.homepage,
                                      recommendations=recommendations, tokens_used=0)
            db.add(log)
            await db.commit()

            content_map = {c["id"]: c for c in available_contents}
            enriched = []
            for rec in recommendations[:5]:
                c = content_map.get(rec.get("content_id"))
                enriched.append({
                    "content_id": rec.get("content_id"), "title": rec.get("title", ""),
                    "content_type": c["content_type"] if c else "", "category_name": c["category_name"] if c else "",
                    "reason": rec.get("reason", ""), "cover_image_url": c.get("cover_image_url") if c else None,
                })
            return enriched
        except Exception as e:
            import logging
            logging.getLogger(__name__).warning(f"Recommendations failed: {e}")
            # 降级兜底:DeepSeek 不可用(密钥失效/断网)时改用规则推荐,保证移动端推荐区不空白
            return self._fallback_recommendations(
                available_contents, recent_records, wrong_questions, incomplete_tasks
            )

    def _fallback_recommendations(
        self,
        available_contents: list[dict],
        recent_records: list[dict],
        wrong_questions: list[dict],
        incomplete_tasks: list[dict],
    ) -> list[dict]:
        """规则兜底推荐:优先「近期未学过」的内容;错题/未完成任务存在时附相应理由。
        返回结构与 AI 版一致:{content_id, title, reason}"""
        if not available_contents:
            return []
        recent_ids = {r.get("content_id") for r in recent_records if r.get("content_id")}
        ordered = [c for c in available_contents if c["id"] not in recent_ids]
        ordered += [c for c in available_contents if c["id"] in recent_ids]

        has_wrong = bool(wrong_questions)
        has_tasks = bool(incomplete_tasks)
        reasons = []
        if has_wrong:
            reasons.append("针对你的薄弱知识点优先推荐")
        if has_tasks:
            reasons.append("与你未完成的学习任务相关")
        reasons.append("拓展学习,丰富党建知识面")
        reasons.append("温故知新,巩固已有学习")

        content_map = {c["id"]: c for c in available_contents}
        recs = []
        for i, c in enumerate(ordered[:5]):
            src = content_map.get(c["id"], {})
            recs.append({
                "content_id": c["id"],
                "title": c["title"],
                "reason": reasons[min(i, len(reasons) - 1)],
                "content_type": src.get("content_type", ""),
                "category_name": src.get("category_name", ""),
                "cover_image_url": src.get("cover_image_url") or None,
            })
        return recs

    # ═══════════════════════════════════════════════════════════════════════════
    # Evaluation
    # ═══════════════════════════════════════════════════════════════════════════

    async def generate_evaluation(
        self,
        db: AsyncSession,
        user_id: int,
        start_date: Optional[date] = None,
        end_date: Optional[date] = None,
    ) -> dict[str, Any]:
        """Generate a comprehensive learning evaluation for a user.

        Default evaluation period: last 3 months.
        """
        user = await BaseRepository.get_by_id(db, User, user_id)
        if user is None:
            raise NotFoundException("用户不存在")

        # Default period
        if end_date is None:
            end_date = date.today()
        if start_date is None:
            start_date = end_date - timedelta(days=90)

        start_dt = datetime.combine(start_date, datetime.min.time()).replace(tzinfo=timezone.utc)
        end_dt = datetime.combine(end_date, datetime.max.time()).replace(tzinfo=timezone.utc)

        # ── Aggregate data ────────────────────────────────────────────

        # Learning frequency
        freq_result = await db.execute(
            select(func.count(LearningRecord.id)).where(
                LearningRecord.user_id == user_id,
                LearningRecord.updated_at >= start_dt,
                LearningRecord.updated_at <= end_dt,
            )
        )
        total_records = freq_result.scalar() or 0
        days_in_period = max((end_date - start_date).days, 1)
        daily_freq = round(total_records / days_in_period, 2)

        # Completion rate
        comp_result = await db.execute(
            select(
                func.count(LearningRecord.id).label("total"),
                func.sum(
                    sql_if(
                        LearningRecord.status == RecordStatusEnum.completed, 1, 0
                    )
                ).label("completed"),
            ).where(
                LearningRecord.user_id == user_id,
                LearningRecord.updated_at >= start_dt,
                LearningRecord.updated_at <= end_dt,
            )
        )
        row = comp_result.one_or_none()
        total_rec = int(row.total) if row and row.total else 0
        completed_rec = int(row.completed) if row and row.completed else 0
        completion_rate = round((completed_rec / total_rec * 100), 2) if total_rec > 0 else 0.0

        # Test avg score
        test_result = await db.execute(
            select(
                func.avg(TestResult.total_score),
                func.count(TestResult.id),
            ).where(
                TestResult.user_id == user_id,
                TestResult.total_score.isnot(None),
                TestResult.created_at >= start_dt,
                TestResult.created_at <= end_dt,
            )
        )
        test_row = test_result.one_or_none()
        avg_test_score = round(float(test_row[0] or 0), 2)
        test_count = int(test_row[1] or 0)

        # Exam scores (formal exams)
        from app.models.test import Test, TestTypeEnum

        exam_result = await db.execute(
            select(
                func.avg(TestResult.total_score),
                func.count(TestResult.id),
                func.sum(
                    sql_if(TestResult.is_passed == True, 1, 0)  # noqa: E712
                ),
            )
            .join(Test, Test.id == TestResult.test_id)
            .where(
                TestResult.user_id == user_id,
                Test.test_type == TestTypeEnum.formal_exam,
                TestResult.total_score.isnot(None),
                TestResult.created_at >= start_dt,
                TestResult.created_at <= end_dt,
            )
        )
        exam_row = exam_result.one_or_none()
        avg_exam_score = round(float(exam_row[0] or 0), 2)
        exam_count = int(exam_row[1] or 0)
        exam_passed = int(exam_row[2] or 0)

        # Weak areas: questions the user got wrong
        qcat_name = func.coalesce(QuestionCategory.name, "未分类")
        weak_result = await db.execute(
            select(
                qcat_name.label("name"),
                func.count(TestAnswer.id).label("wrong_count"),
            )
            .select_from(Question)
            .outerjoin(QuestionCategory, QuestionCategory.id == Question.category_id)
            .join(TestAnswer, TestAnswer.question_id == Question.id)
            .join(TestResult, TestResult.id == TestAnswer.result_id)
            .where(
                TestResult.user_id == user_id,
                TestAnswer.is_correct == False,  # noqa: E712
            )
            .group_by(QuestionCategory.name)
            .order_by(func.count(TestAnswer.id).desc())
            .limit(5)
        )
        weak_areas = [
            {"category": row.name or "未分类", "wrong_count": row.wrong_count}
            for row in weak_result
        ]

        # Peer ranking within org
        peer_rank = None
        peer_total = 0
        if user.org_id:
            rank_result = await db.execute(
                select(func.count()).select_from(
                    select(
                        TestResult.user_id,
                        func.avg(TestResult.total_score).label("avg"),
                    )
                    .where(
                        TestResult.user_id.in_(
                            select(User.id).where(User.org_id == user.org_id)
                        ),
                        TestResult.total_score.isnot(None),
                    )
                    .group_by(TestResult.user_id)
                    .having(
                        func.avg(TestResult.total_score)
                        > avg_test_score
                    )
                    .subquery()
                )
            )
            better_than = rank_result.scalar() or 0

            total_result = await db.execute(
                select(func.count(func.distinct(TestResult.user_id)))
                .where(
                    TestResult.user_id.in_(
                        select(User.id).where(User.org_id == user.org_id)
                    ),
                    TestResult.total_score.isnot(None),
                )
            )
            peer_total = total_result.scalar() or 1
            peer_rank = int(better_than)

        # ── Call AI evaluation or use local fallback ──────────────────
        org_name = "未分配"
        if user.org_id:
            org_result = await db.execute(select(Organization.name).where(Organization.id == user.org_id))
            org_name = org_result.scalar() or "未分配"

        # Rank as a percentile (peer_rank = how many peers scored higher)
        if peer_rank is not None:
            top_pct = round((peer_rank + 1) / max(peer_total, 1) * 100)
            rank_text = f"位于前 {top_pct}%（共 {peer_total} 人）"
        else:
            rank_text = "暂无排名数据"

        stats = {
            "用户姓名": user.real_name, "所在组织": org_name,
            "评估期间": f"{start_date} 至 {end_date}",
            "学习活跃度": f"平均每天 {daily_freq} 次学习活动",
            "学习完成率": f"{completion_rate}%",
            "练习次数": test_count, "练习平均分": avg_test_score,
            "正式考试次数": exam_count, "正式考试平均分": avg_exam_score,
            "考试通过次数": exam_passed,
            "薄弱环节": [w["category"] for w in weak_areas] if weak_areas else [],
            "组织内排名": rank_text,
        }

        try:
            result = await call_evaluation_api(stats)
            evaluation = result["evaluation"]
            tokens = result["tokens"]
            mode = "ai"
        except Exception as exc:
            import logging
            logging.getLogger(__name__).warning(f"AI evaluation failed ({exc}), using local fallback")
            weak_list = [w["category"] for w in weak_areas] if weak_areas else []
            evaluation = compute_local_evaluation(
                user_name=user.real_name, start_date=start_date, end_date=end_date,
                daily_freq=daily_freq, completion_rate=completion_rate,
                total_completed=completed_rec, test_count=test_count,
                avg_test_score=avg_test_score, exam_count=exam_count,
                avg_exam_score=avg_exam_score, weak_areas_list=weak_list,
            )
            tokens = 0
            mode = "local"

        # ── 维度名归一化 ────────────────────────────────────────────────
        #  必须在**写日志之前**做 —— 因为要把归一化后的六维一起存进 dimensions 列。
        #    原来这段在 db.commit() 之后，导致 dimensions 根本没落库，
        #    后果是：小程序报告页有六维雷达图，而管理后台按报告 id 打开时**画不出来**
        #    （用户反馈"看报告后的 AI 评估报告和小程序的不一样"）。
        dims = evaluation.get("dimensions", {})
        name_map = {
            "engagement": "学习投入度", "knowledge": "知识掌握度",
            "completion": "任务完成度", "exam_performance": "考试表现力",
            "consistency": "学习持续性", "overall_quality": "综合素养",
        }
        normalized = {}
        for k, v in dims.items():
            cn = name_map.get(k, k)
            normalized[cn] = round(float(v)) if isinstance(v, (int, float)) else v
        # Fill missing dimensions from computed stats
        if "学习持续性" not in normalized:
            normalized["学习持续性"] = min(max(round(daily_freq * 30), 15), 100) if daily_freq > 0 else 25
        if "综合素养" not in normalized:
            vals = [v for v in normalized.values() if isinstance(v, (int, float))]
            normalized["综合素养"] = round(sum(vals) / len(vals)) if vals else 30
        evaluation["dimensions"] = normalized

        # ── 综合分：**按可配置的权重算**（不再用 AI 自己给的那个数）────────────
        #  为什么要改：
        #    原来 composite_score 直接取 AI 返回的 `evaluation["composite_score"]` ——
        #    那是模型"看着给"的一个数，**没有任何公式**，
        #    于是"评分权重可调"这个需求根本无处落地（调了也不生效）。
        #    现在：综合分 = Σ(六维得分 × 权重) / 100，权重来自可配置的单行表。
        weights = await get_eval_weights(db)
        # 中文维度名 → 英文规范名（配置表用英文键，换文案不会动到配置数据）
        cn_to_key = {v: k for k, v in name_map.items()}
        weighted = 0.0
        total_w = 0
        for cn_name, w in weights.items():
            key_cn = name_map.get(cn_name, cn_name)
            v = normalized.get(key_cn)
            if isinstance(v, (int, float)):
                weighted += float(v) * float(w)
                total_w += int(w)
        composite = round(weighted / total_w, 1) if total_w > 0 else 0.0
        evaluation["composite_score"] = composite

        # ── Log ───────────────────────────────────────────────────────
        log = AiEvaluationLog(
            user_id=user_id, evaluation_period_start=start_date, evaluation_period_end=end_date,
            #  这三个分项必须用**中文键**取 ——
            #    上面 L569 已经把 `evaluation["dimensions"]` 换成了 normalized（中文键），
            #    这里原来还在用英文键（"engagement" / "exam_performance"），
            #    **永远取到 0**（实测 learning_score 恒为 0.0，就是这么来的）。
            learning_score=float(normalized.get("学习投入度", 0) or 0),
            test_score=float(normalized.get("考试表现力", 0) or 0),
            exam_score=float(avg_exam_score),
            #  用上面按权重算出来的值，不再用 AI 给的
            composite_score=composite,
            comments=evaluation.get("comments", ""),
            suggestions=evaluation.get("suggestions", []),
            weak_areas=evaluation.get("weak_areas", []),
            #  存 **AI 的原始六维打分**（源数据）——
            #    它是「综合分 = Σ(六维 × 权重)」的输入，也是小程序与后台共读的那一份。
            #    注意：这跟"存推导结果"完全不同，推导结果不该存（会变死数据）。
            dimensions=normalized,
            tokens_used=tokens,
        )
        db.add(log)
        await db.commit()

        evaluation["mode"] = mode
        evaluation["evaluation_date"] = datetime.now(timezone.utc)
        evaluation["period_start"] = start_date
        evaluation["period_end"] = end_date
        return evaluation

    # ═══════════════════════════════════════════════════════════════════════════
    # Evaluation History
    # ═══════════════════════════════════════════════════════════════════════════

    async def get_evaluation_history(
        self,
        db: AsyncSession,
        user_id: int,
    ) -> dict[str, Any]:
        """Return all past evaluations for a user."""
        result = await db.execute(
            select(AiEvaluationLog)
            .where(AiEvaluationLog.user_id == user_id)
            .order_by(AiEvaluationLog.created_at.desc())
        )
        logs = result.scalars().all()

        evaluations = []
        for log in logs:
            comp_score = float(log.composite_score or 0)
            evaluations.append({
                "id": log.id,
                "composite_score": comp_score,
                #  用共用的推导函数 —— 管理后台按 id 打开报告时调的是同一个，
                #    这样两边显示的雷达图必然一致。
                #  走**两端唯一的入口** resolve_dimensions：
                #    新记录读 AI 的原始打分，老记录退回推导 —— 保证小程序与后台一致。
                "dimensions": resolve_dimensions(log),
                "comments": log.comments or "",
                "suggestions": log.suggestions or [],
                "weak_areas": log.weak_areas or [],
                "evaluation_date": log.created_at,
                "period_start": log.evaluation_period_start,
                "period_end": log.evaluation_period_end,
            })

        return {
            "user_id": user_id,
            "evaluations": evaluations,
        }

    # ═══════════════════════════════════════════════════════════════════════════
    # Question Analysis（AI 解析）
    # ═══════════════════════════════════════════════════════════════════════════

    async def generate_question_analysis(
        self,
        db: AsyncSession,
        question_id: int,
    ) -> dict[str, Any]:
        """一道题的 AI 解析：题库有解析则在其基础上深化，没有则从零讲。

        结果按题缓存在 questions.ai_analysis —— 同一道题全站只生成一次，
        之后所有用户都是秒回。不覆盖题库原有的 analysis。
        """
        question = await BaseRepository.get_by_id(db, Question, question_id)
        if question is None:
            raise NotFoundException("题目不存在")

        has_bank = bool(question.analysis and question.analysis.strip())
        if question.ai_analysis:
            return {
                "question_id": question.id,
                "analysis": question.ai_analysis,
                "cached": True,
                "has_bank_analysis": has_bank,
            }

        # 与本文件其它方法一致：AI 相关导入按需进行
        from ai_models import generate_question_analysis  # noqa: PLC0415
        from app.core.exceptions import BadRequestException  # noqa: PLC0415

        q_type = (
            question.question_type.value
            if hasattr(question.question_type, "value")
            else str(question.question_type)
        )

        text, _tokens = await generate_question_analysis(
            stem=question.stem or "",
            question_type=q_type,
            options=question.options,
            correct_answer=str(question.answer),
            existing_analysis=question.analysis,
        )
        if not text:
            raise BadRequestException("AI 未能生成解析，请稍后再试")

        question.ai_analysis = text
        await db.commit()
        return {
            "question_id": question.id,
            "analysis": text,
            "cached": False,
            "has_bank_analysis": has_bank,
        }

    async def question_analysis_stream(
        self,
        db: AsyncSession,
        question_id: int,
    ):
        """流式 AI 解析：逐行 yield NDJSON。

        - 命中缓存：一次性推完（解析按题缓存，全站只生成一次）
        - 未命中：边生成边推，**只有正常结束才写缓存** ——
          用户中途关闭时生成器被关闭，循环后的写库不会执行，不会留下半截解析。
        """
        import json  # noqa: PLC0415
        import logging  # noqa: PLC0415
        from ai_models import generate_question_analysis_stream  # noqa: PLC0415

        question = await BaseRepository.get_by_id(db, Question, question_id)
        if question is None:
            raise NotFoundException("题目不存在")

        has_bank = bool(question.analysis and question.analysis.strip())
        if question.ai_analysis:
            yield json.dumps(
                {"type": "delta", "text": question.ai_analysis}, ensure_ascii=False
            ) + "\n"
            yield json.dumps(
                {"type": "done", "cached": True, "has_bank_analysis": has_bank},
                ensure_ascii=False,
            ) + "\n"
            return

        q_type = (
            question.question_type.value
            if hasattr(question.question_type, "value")
            else str(question.question_type)
        )

        usage = {"tokens": 0}
        chunks: list[str] = []
        try:
            async for delta in generate_question_analysis_stream(
                stem=question.stem or "",
                question_type=q_type,
                options=question.options,
                correct_answer=str(question.answer),
                existing_analysis=question.analysis,
                usage=usage,
            ):
                chunks.append(delta)
                yield json.dumps({"type": "delta", "text": delta}, ensure_ascii=False) + "\n"
        except Exception as exc:  # noqa: BLE001 — 流中途出错也要让前端能收尾
            logging.getLogger(__name__).warning("[ai_analysis_stream] failed: %s", exc)
            yield json.dumps(
                {"type": "error", "message": "AI 生成中断，请重试"}, ensure_ascii=False
            ) + "\n"
            return

        text = "".join(chunks).strip()
        if not text:
            yield json.dumps(
                {"type": "error", "message": "AI 没有返回解析，请重试"}, ensure_ascii=False
            ) + "\n"
            return

        question.ai_analysis = text
        await db.commit()
        logging.getLogger(__name__).info(
            "[ai_analysis_stream] question_id=%s tokens=%s", question_id, usage["tokens"]
        )
        yield json.dumps(
            {"type": "done", "cached": False, "has_bank_analysis": has_bank},
            ensure_ascii=False,
        ) + "\n"

    # ═══════════════════════════════════════════════════════════════════════════
    # AI 助教对话（带单份材料上下文的多轮问答）
    # ═══════════════════════════════════════════════════════════════════════════

    MAX_MATERIAL_CHARS = 3000  # 正文截断：前 1500 + 后 1500
    MAX_HISTORY_TURNS = 8      # 只带最近 8 轮，控制 token 线性增长
    MAX_MESSAGE_CHARS = 1000   # 单条消息上限

    async def _load_material(
        self, db: AsyncSession, content_id: Optional[int]
    ) -> tuple[str, str]:
        """取材料的标题与正文（超长按前后各半截断）。"""
        if content_id is None:
            return "", ""
        content = await BaseRepository.get_by_id(db, LearningContent, content_id)
        if content is None:
            raise NotFoundException("内容不存在")
        title = content.title or ""
        body = (content.body_text or content.summary or "").strip()
        half = self.MAX_MATERIAL_CHARS // 2
        if len(body) > self.MAX_MATERIAL_CHARS:
            body = f"{body[:half]}\n……（中间内容已省略）……\n{body[-half:]}"
        if not body:
            body = "（这份材料没有正文，只有标题）"
        return title, body

    async def _retrieve_or_degrade(
        self, db: AsyncSession, question: str, content_id: Optional[int]
    ) -> tuple[str, list[dict]]:
        """检索片段。返回 (拼好的 prompt 块, sources)。

        **degraded 或空结果时返回 ("", [])** —— 调用方据此原样走回
        `_load_material` 的截断路径。这里绝不抛异常。

        为什么要吞掉异常而不是往上抛：检索只是「让回答更准」的增强，
        它挂了不能让对话挂。所以任何失败都降级成空块，退回改造前的行为。
        """
        import logging  # noqa: PLC0415 —— 与文件里其他方法一致，函数内 import

        from app.services.knowledge import format_chunks_for_prompt, retrieve  # noqa: PLC0415

        if not (question or "").strip():
            # 没有问句就没什么可检索的（正常流程里 _trim_history 已拦掉，这里只是兜底）
            return "", []

        try:
            result = await retrieve(db, question, content_id)
        except Exception as exc:  # noqa: BLE001 —— 双保险：retrieve 内部已兜底
            logging.getLogger(__name__).warning("[rag] 检索异常，降级: %s", exc)
            return "", []

        if result.degraded or not result.chunks:
            return "", []
        return format_chunks_for_prompt(result.chunks), result.sources

    def _trim_history(self, messages: list[dict[str, Any]]) -> list[dict[str, str]]:
        """裁剪历史：只保留最近若干轮、合法角色，并单条限长。"""
        from app.core.exceptions import BadRequestException  # noqa: PLC0415

        history: list[dict[str, str]] = []
        for msg in (messages or [])[-self.MAX_HISTORY_TURNS:]:
            role = str(msg.get("role") or "")
            text = str(msg.get("content") or "").strip()[: self.MAX_MESSAGE_CHARS]
            if role in ("user", "assistant") and text:
                history.append({"role": role, "content": text})
        if not history or history[-1]["role"] != "user":
            raise BadRequestException("请先输入问题")
        return history

    async def _log_chat(
        self,
        db: AsyncSession,
        user: Any,
        source: str,
        messages: list[dict[str, Any]],
        answer: str,
        tokens: int,
        elapsed_ms: int,
        content_id: Optional[int] = None,
        error: Optional[str] = None,
    ) -> None:
        """写一条 AI 对话日志（助手 / 关怀版 / 助教）。

         **日志失败绝不能让对话失败。**
           用户此刻已经拿到答案了（或已经拿到错误提示了）——
           统计少一条无所谓，因为写日志把整个请求搞崩才是事故。
           所以这里吞掉所有异常，只 warning。
        """
        import logging  # noqa: PLC0415

        try:
            from app.models.ai_log import AiChatLog, ChatSourceEnum  # noqa: PLC0415

            try:
                src = ChatSourceEnum(source)
            except ValueError:
                src = ChatSourceEnum.assistant  # 前端传了没约定的值 → 归到默认，不报错

            question = next(
                (m.get("content", "") for m in reversed(messages) if m.get("role") == "user"),
                "",
            )
            db.add(
                AiChatLog(
                    user_id=getattr(user, "id", None),
                    source=src,
                    question=str(question)[:500],
                    answer_length=len(answer or ""),
                    content_id=content_id,
                    tokens_used=int(tokens or 0),
                    elapsed_ms=int(elapsed_ms or 0),
                    is_success=not error,
                    error_message=(str(error)[:500] if error else None),
                )
            )
            await db.commit()
        except Exception as exc:  # noqa: BLE001
            logging.getLogger(__name__).warning(
                "[ai_chat_log] 写日志失败(不影响对话): %s", exc
            )

    async def chat(
        self,
        db: AsyncSession,
        content_id: Optional[int],
        messages: list[dict[str, Any]],
        user: Any = None,
        source: str = "assistant",
    ) -> dict[str, Any]:
        """AI 对话（非流式，流式不可用时的兜底）。

         **必须与 chat_stream 同样的分流**：带 content_id 走材料助教，不带走查询型助手。
        不分流的话，前端的兜底请求会拿"空材料"去问助教，答非所问。
        正文由服务端自己取（客户端不传正文，避免被当成免费 LLM 代理）。
        """
        import json  # noqa: PLC0415
        import logging  # noqa: PLC0415
        import time  # noqa: PLC0415

        from app.core.exceptions import BadRequestException  # noqa: PLC0415

        start_time = time.time()
        history = self._trim_history(messages)
        log = logging.getLogger(__name__)

        if content_id:
            from ai_models import chat_with_context  # noqa: PLC0415

            title, body = await self._load_material(db, content_id)
            question = next(
                (m["content"] for m in reversed(history) if m.get("role") == "user"), ""
            )
            # 检索不到就往 chunks 传空串 → ai_models 自动走原模板 + 上面的截断正文
            chunks_block, _sources = await self._retrieve_or_degrade(db, question, content_id)
            reply, tokens = await chat_with_context(
                title=title, body=body, messages=history, chunks=chunks_block
            )
            if not reply:
                raise BadRequestException("AI 暂时没有回应，请稍后再试")
            log.info("[ai_chat] content_id=%s turns=%s tokens=%s", content_id, len(history), tokens)
            await self._log_chat(
                db, user, "tutor", history, reply, tokens,
                int((time.time() - start_time) * 1000), content_id=content_id,
            )
            return {"reply": reply, "tokens": tokens, "scope": title}

        from ai_models import chat_with_assistant  # noqa: PLC0415

        from app.services import ai_pages  # noqa: PLC0415

        if user is None:
            raise BadRequestException("登录状态异常，请重新进入")
        snapshot = json.dumps(
            build_snapshot(await collect_user_stats(db, user)), ensure_ascii=False
        )
        question = next(
            (m["content"] for m in reversed(history) if m.get("role") == "user"), ""
        )
        chunks_block, _sources = await self._retrieve_or_degrade(db, question, None)
        reply, tokens = await chat_with_assistant(
            snapshot=snapshot, pages=ai_pages.prompt_lines(), messages=history,
            chunks=chunks_block,
        )
        if not reply:
            raise BadRequestException("AI 暂时没有回应，请稍后再试")
        log.info("[ai_chat] assistant user_id=%s tokens=%s", user.id, tokens)
        await self._log_chat(
            db, user, source, history, reply, tokens,
            int((time.time() - start_time) * 1000),
        )
        return {"reply": reply, "tokens": tokens, "scope": "AI 助手"}

    async def chat_stream(
        self,
        db: AsyncSession,
        content_id: Optional[int],
        messages: list[dict[str, Any]],
        user: Any = None,
        source: str = "assistant",
    ):
        """流式对话：逐行 yield NDJSON（delta… → done / error）。

        路由层在客户端断开时停止消费本生成器；生成器退出时会关闭上游流，
        所以用户点「停止生成」之后不会继续烧 token。

        **两条路，按 content_id 分流**（用户确认过的判据）：
        - 带 content_id → 文章里的「材料助教」，只读那篇文章（行为与改版前逐字一致）
        - 不带 content_id → 底部圆钮的「查询型助手」，读学员数据 + 页面清单
        这样分的好处：前端一行不用改（助教本来就在传 content_id、助手本来就没传），
        而且助教那条路**不可能被误伤** —— 带了 content_id 就一定走老路。
        """
        import json  # noqa: PLC0415
        import logging  # noqa: PLC0415
        import time  # noqa: PLC0415

        start_time = time.time()
        history = self._trim_history(messages)
        usage = {"tokens": 0}
        log = logging.getLogger(__name__)

        if content_id:
            # ── 材料助教：检索不可用/无命中时，行为与改版前逐字一致 ──────────
            from ai_models import chat_with_context_stream  # noqa: PLC0415

            title, body = await self._load_material(db, content_id)
            question = next(
                (m["content"] for m in reversed(history) if m.get("role") == "user"), ""
            )
            chunks_block, sources = await self._retrieve_or_degrade(db, question, content_id)
            tutor_parts: list[str] = []
            try:
                async for delta in chat_with_context_stream(
                    title=title, body=body, messages=history, usage=usage, chunks=chunks_block
                ):
                    tutor_parts.append(delta)
                    yield json.dumps({"type": "delta", "text": delta}, ensure_ascii=False) + "\n"
            except Exception as exc:  # noqa: BLE001 — 流中途出错也要让前端能收尾
                log.warning("[ai_chat_stream] failed: %s", exc)
                # 失败也要记一条（is_success=False）—— 统计"AI 有多少次没答上来"就靠它
                await self._log_chat(
                    db, user, "tutor", history, "".join(tutor_parts), usage["tokens"],
                    int((time.time() - start_time) * 1000), content_id=content_id, error=str(exc),
                )
                yield json.dumps(
                    {"type": "error", "message": "AI 生成中断，请重试"}, ensure_ascii=False
                ) + "\n"
                return

            log.info(
                "[ai_chat_stream] content_id=%s turns=%s tokens=%s",
                content_id, len(history), usage["tokens"],
            )
            await self._log_chat(
                db, user, "tutor", history, "".join(tutor_parts), usage["tokens"],
                int((time.time() - start_time) * 1000), content_id=content_id,
            )
            # 引用行必须发在 done **之前**：前端把 done 当"本轮结束"的信号，
            # 之后再发的行会被丢掉。没有引用就干脆不发，不要推一个空数组。
            if sources:
                yield json.dumps(
                    {"type": "sources", "items": sources}, ensure_ascii=False
                ) + "\n"
            yield json.dumps(
                {"type": "done", "tokens": usage["tokens"], "scope": title}, ensure_ascii=False
            ) + "\n"
            return

        # ── 查询型助手：读学员数据 + 页面清单 ────────────────────────────────
        from ai_models import chat_with_assistant_stream  # noqa: PLC0415

        from app.services import ai_pages  # noqa: PLC0415

        if user is None:
            # 路由层应该透传 current_user；没有就明确报错,不要静默降级成"没有数据"
            yield json.dumps(
                {"type": "error", "message": "登录状态异常，请重新进入"}, ensure_ascii=False
            ) + "\n"
            return

        snapshot = json.dumps(
            build_snapshot(await collect_user_stats(db, user)), ensure_ascii=False
        )
        scope = "AI 助手"
        question = next(
            (m["content"] for m in reversed(history) if m.get("role") == "user"), ""
        )
        chunks_block, sources = await self._retrieve_or_degrade(db, question, None)
        answer_parts: list[str] = []
        try:
            async for delta in chat_with_assistant_stream(
                snapshot=snapshot,
                pages=ai_pages.prompt_lines(),
                messages=history,
                usage=usage,
                chunks=chunks_block,
            ):
                answer_parts.append(delta)
                yield json.dumps({"type": "delta", "text": delta}, ensure_ascii=False) + "\n"
        except Exception as exc:  # noqa: BLE001
            log.warning("[ai_chat_stream] assistant failed: %s", exc)
            await self._log_chat(
                db, user, source, history, "".join(answer_parts), usage["tokens"],
                int((time.time() - start_time) * 1000), error=str(exc),
            )
            yield json.dumps(
                {"type": "error", "message": "AI 生成中断，请重试"}, ensure_ascii=False
            ) + "\n"
            return

        # 引用行发在正文之后、动作与 done 之前：前端把 done 当"本轮结束"，
        # 晚了会被丢。没有引用就不发，不要推空数组。
        if sources:
            yield json.dumps(
                {"type": "sources", "items": sources}, ensure_ascii=False
            ) + "\n"

        # ── 正文发完之后，再算"该给他哪个跳转按钮" ──────────────────────────
        # 独立调用：失败/超时只是"这次没有按钮"，绝不影响已经发出去的正文。
        #  动作行必须发在 done **之前** —— 前端把 done 当"本轮结束"的信号。
        try:
            from ai_models import generate_actions  # noqa: PLC0415

            raw_actions = await generate_actions(
                question=question,
                answer="".join(answer_parts),
                pages=ai_pages.prompt_lines(),
            )
            for action in sanitize_actions(raw_actions):
                yield json.dumps({"type": "action", **action}, ensure_ascii=False) + "\n"
        except Exception as exc:  # noqa: BLE001
            log.warning("[ai_chat_stream] actions failed: %s", exc)

        log.info("[ai_chat_stream] assistant user_id=%s tokens=%s", user.id, usage["tokens"])
        await self._log_chat(
            db, user, source, history, "".join(answer_parts), usage["tokens"],
            int((time.time() - start_time) * 1000),
        )
        yield json.dumps(
            {"type": "done", "tokens": usage["tokens"], "scope": scope}, ensure_ascii=False
        ) + "\n"

    async def followups(
        self,
        db: AsyncSession,
        content_id: Optional[int],
        question: str,
        answer: str,
    ) -> list[str]:
        """基于材料与刚才的问答生成 3 条推荐追问（用户点开「更多问题」才调用）。"""
        import logging  # noqa: PLC0415
        from ai_models import generate_followups  # noqa: PLC0415

        title, body = await self._load_material(db, content_id)
        try:
            items = await generate_followups(
                title=title, body=body, question=question or "", answer=answer or ""
            )
        except Exception as exc:  # noqa: BLE001 — 追问失败不该影响主流程
            logging.getLogger(__name__).warning("[ai_followups] failed: %s", exc)
            return []
        return [item for item in items if item][:3]


# ── Module-level singleton ─────────────────────────────────────────────────────

ai_service = AIService()


# ═══════════════════════════════════════════════════════════════════════════════
# AI 助手（查询型）的用户数据摘要
#
# 拆成两半是有意的：
#   collect_user_stats  —— 碰 DB，取原始数字（**复用既有服务，口径不漂**）
#   build_snapshot      —— **纯函数**，把数字格式化成长度可控的摘要
# 真正容易出错的是"格式化"那半（None 变 0、控体积、长文本截断），它是纯的，
# 所以能直接单测，不需要造 DB 夹具（本项目 tests/ 里没有 DB fixture）。
# ═══════════════════════════════════════════════════════════════════════════════

SNAPSHOT_KEYS: tuple[str, ...] = (
    "name", "org", "minutes", "tests", "avg_score",
    "pending_review", "task_title", "task_percent", "task_deadline", "eval_score",
)

# ── 动作按钮的两条排版上限（见设计稿 prototype-ai-actions）──────────────
# 气泡可用宽度约 280px，宋体 14px 下一行放得下 8 个汉字左右 —— 8 字 = 正好一行。
# 两个 = 一排放得下。超过就会折行 / 挤成一团。
MAX_ACTIONS = 2
MAX_LABEL_LEN = 8


def sanitize_actions(raw: Any) -> list[dict]:
    """把"模型返回的东西"变成"敢发给手机的东西"（**纯函数**）。

    规则（顺序不能反）：
    1. **先白名单** —— 路径必须在 ai_pages 里，编造的一律**整条丢掉**。
       这是安全底线：模型编个不存在的路径，用户点了就是空白页。
    2. **后截断** —— 文字超长就**截短**（不是丢弃，按钮还留着）。
    3. **最多 MAX_ACTIONS 个**，同路径去重。
    4. 只保留 label / path / params 三个字段，模型给的其它字段一律不透传。

    **params 的放行规则**（安全关键）：
    - 只保留该页面**声明过**的参数名（`ai_pages.allowed_params`）——
      否则模型能往 URL 里塞任意 query，等于注入。
    - 只收标量（str / int / float）；dict / list / None 一律丢掉。
    - 字符串长度截到 64，避免塞进超长值。

    非 dict / 缺字段 / 类型不对 → 丢弃，不抛异常（模型输出一律按不可信处理）。
    """
    from app.services import ai_pages  # noqa: PLC0415

    if not isinstance(raw, list):
        return []

    def clean_params(path: str, value: Any) -> dict:
        ok = ai_pages.allowed_params(path)
        if not ok or not isinstance(value, dict):
            return {}
        out: dict = {}
        for k, v in value.items():
            if k not in ok:
                continue
            if isinstance(v, bool):       # bool 是 int 的子类,但要挡掉(URL 里没意义)
                continue
            if isinstance(v, (int, float)):
                out[k] = v
            elif isinstance(v, str) and v.strip():
                out[k] = v.strip()[:64]
        return out

    out: list[dict] = []
    seen: set[str] = set()
    for item in raw:
        if len(out) >= MAX_ACTIONS:
            break
        if not isinstance(item, dict):
            continue
        label = item.get("label")
        path = item.get("path")
        if not isinstance(label, str) or not isinstance(path, str):
            continue
        label = label.strip()
        if not label:
            continue
        # ① 先白名单
        if not ai_pages.is_allowed(path):
            continue
        # ③ 去重（同一路径只留第一次出现的）
        if path in seen:
            continue
        seen.add(path)
        # ② 后截断
        action = {"label": label[:MAX_LABEL_LEN], "path": path}
        params = clean_params(path, item.get("params"))
        if params:
            action["params"] = params
        out.append(action)
    return out


# 文本字段上限。任务标题可能很长（"关于开展……的通知"），不截断会把摘要撑爆。
_TEXT_LIMITS = {"name": 20, "org": 20, "task_title": 30, "task_deadline": 10}


def _as_number(value: Any) -> float:
    """把任意输入变成数字。非数字（None / 字符串 / 列表）一律给 0。

     不能给 None —— 模型看到 null 容易胡说"这项查不到"。
    """
    if isinstance(value, bool):  # bool 是 int 的子类,要挡掉
        return 0.0
    if isinstance(value, (int, float)):
        return float(value)
    try:
        return float(str(value).strip())
    except (TypeError, ValueError):
        return 0.0


def _as_int(value: Any) -> int:
    return int(round(_as_number(value)))


def _as_text(value: Any, limit: int) -> str:
    if value is None:
        return ""
    return str(value).strip()[:limit]


def build_snapshot(stats: Optional[dict]) -> dict:
    """把原始统计格式化成给模型看的短摘要（**纯函数**）。

    - 数字项一律给数字，缺数据给 0（不给 None）
    - 文本项截断，保证总体积可控（完整摘要 < 400 字）
    - 键固定为 SNAPSHOT_KEYS，方便 prompt 模板直接引用
    """
    raw = stats or {}
    return {
        "name": _as_text(raw.get("name"), _TEXT_LIMITS["name"]),
        "org": _as_text(raw.get("org"), _TEXT_LIMITS["org"]),
        # 学习时长保留一位小数：53.4 比 53 信息量大，又不像 53.4449 那样占字数
        "minutes": round(_as_number(raw.get("minutes")), 1),
        "tests": _as_int(raw.get("tests")),
        "avg_score": round(_as_number(raw.get("avg_score")), 1),
        "pending_review": _as_int(raw.get("pending_review")),
        "task_title": _as_text(raw.get("task_title"), _TEXT_LIMITS["task_title"]),
        "task_percent": _as_int(raw.get("task_percent")),
        "task_deadline": _as_text(raw.get("task_deadline"), _TEXT_LIMITS["task_deadline"]),
        "eval_score": _as_int(raw.get("eval_score")),
    }


async def collect_user_stats(db: AsyncSession, user) -> dict:
    """取这位学员的原始统计。

     **复用既有服务，不另写查询** —— 否则 AI 报的数字会和页面上显示的对不上：
    - 学习时长 / 完成考试 / 平均分 → 直接调 `api.v1.auth._build_profile`（"我的"页面的唯一出处）
    - 待复习数 → `review_service.get_summary`
    - 任务进度 → 该学员最近一个未完成的学习任务
    - 评估分 → 最近一次 AI 评估的 composite_score

    任何一项取不到都只填 0/空串，**绝不抛异常** —— AI 少一个数字，好过整轮问答失败。
    """
    import logging

    from app.api.v1.auth import _build_profile

    log = logging.getLogger(__name__)
    stats: dict[str, Any] = {
        "name": "", "org": "", "minutes": 0, "tests": 0, "avg_score": 0,
        "pending_review": 0, "task_title": "", "task_percent": 0,
        "task_deadline": "", "eval_score": 0,
    }

    # ① 身份 + 学习时长 + 考试次数 + 平均分（与"我的"页面同源，不可能漂）
    try:
        profile = await _build_profile(user, db)
        stats["name"] = profile.get("real_name") or profile.get("username") or ""
        stats["org"] = profile.get("org_name") or ""
        stats["minutes"] = profile.get("total_learning_minutes") or 0
        stats["tests"] = profile.get("completed_tests") or 0
        stats["avg_score"] = profile.get("avg_score") or 0
    except Exception as exc:  # noqa: BLE001
        log.warning("[ai_snapshot] profile failed: %s", exc)

    # ② 待复习数
    try:
        from app.services import review_service

        summary = await review_service.get_summary(db, user.id)
        stats["pending_review"] = (summary or {}).get("total_pending") or 0
    except Exception as exc:  # noqa: BLE001
        log.warning("[ai_snapshot] review failed: %s", exc)

    # ③ 最近一个未完成的学习任务
    try:
        from app.models.task import Task
        from app.models.task_record import TaskRecord

        row = (
            await db.execute(
                select(Task.title, Task.end_date, TaskRecord.progress_percent)
                .join(TaskRecord, TaskRecord.task_id == Task.id)
                .where(TaskRecord.user_id == user.id, TaskRecord.is_completed.is_(False))
                .order_by(Task.end_date.is_(None), Task.end_date)
                .limit(1)
            )
        ).first()
        if row:
            stats["task_title"] = row[0] or ""
            stats["task_deadline"] = row[1].strftime("%Y-%m-%d") if row[1] else ""
            stats["task_percent"] = row[2] or 0
    except Exception as exc:  # noqa: BLE001
        log.warning("[ai_snapshot] task failed: %s", exc)

    # ④ 最近一次 AI 评估的综合分
    try:
        from app.models.ai_log import AiEvaluationLog

        score = (
            await db.execute(
                select(AiEvaluationLog.composite_score)
                .where(AiEvaluationLog.user_id == user.id)
                .order_by(AiEvaluationLog.created_at.desc())
                .limit(1)
            )
        ).scalar()
        stats["eval_score"] = score or 0
    except Exception as exc:  # noqa: BLE001
        log.warning("[ai_snapshot] evaluation failed: %s", exc)

    return stats
