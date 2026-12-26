"""AI service — DeepSeek-powered NL query, recommendations, and evaluations.

Thin wrapper around ai-models package.  ORM-specific data aggregation and
logging stays here; AI logic and prompts live in ai-models/.
"""

import asyncio
from decimal import Decimal
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

# Add project root to path so ai-models can be imported
_project_root = Path(__file__).resolve().parent.parent.parent.parent
if str(_project_root) not in sys.path:
    sys.path.insert(0, str(_project_root))

from ai_models import (  # noqa: E402
    get_recommendations_from_api,
    call_evaluation_api,
)

from app.core.exceptions import NotFoundException
from app.models.ai_log import (
    AiEvaluationLog,
    AiNlQueryLog,
    AiRecommendationLog,
    TriggerTypeEnum,
)
from app.models.learning_content import LearningContent
from app.services.answer_notes import notes_suffix, with_notes
from app.services.recommendation_engine import recommend
from app.models.organization import Organization
from app.models.question import Question
from app.models.user import User
from app.repositories.base import BaseRepository


_TUTOR_RETRIEVAL_NOTE = "知识库查询失败，本次改用当前资料正文。"
_ASSISTANT_RETRIEVAL_NOTE = "知识库查询失败，本次回答未引用知识库。"


# 题库与学习资源使用独立分类树，不能直接按分类 ID 连接。
_TOPIC_TERMS = {
    "二十大精神": ("党的二十大", "二十大报告", "第二十次全国代表大会"),
    "党建基础": ("党建", "党的建设", "党的组织制度", "入党"),
    "党章党规": ("党章", "中国共产党章程", "党内法规", "纪律处分条例"),
    "党史知识": ("党史", "中国共产党历史", "建党百年", "党的百年"),
    "时政热点": ("时政", "形势政策", "时事政策"),
}


def _match_topic(topic: str, category: str, title: str, summary: str) -> str:
    for word in (topic, *_TOPIC_TERMS.get(topic, ())):
        if word and (word in category or word in title or word in summary):
            return word
    return ""


# ═══════════════════════════════════════════════════════════════════════════════
# 历史记录没有快照时只展示可直接对应的原始分数。
def derive_dimensions(log: Any) -> dict[str, int | None]:
    dims = dict.fromkeys(DIMENSION_NAME_MAP.values())
    for label, key in (("学习投入度", "learning_score"), ("考试表现力", "exam_score")):
        value = getattr(log, key, None)
        if value is not None and isinstance(value, (int, float, Decimal)):
            dims[label] = round(float(value))
    return dims


def resolve_dimensions(log: Any) -> dict[str, int | None]:
    """小程序、管理端与查询共用已保存的六维快照，旧数据不补造分数。"""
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
from app.services.learning_metrics import NAMES as DIMENSION_NAME_MAP


async def get_eval_weights(db: Any, *, read_only: bool = False) -> dict[str, int]:
    """读评分权重。没有配置行时返回默认值**并补建那一行**（幂等）。

     两端（小程序与管理后台）都不该自己写死权重 —— 一律经这里读。
    """
    from app.models.ai_eval_weight import DEFAULT_WEIGHTS, AiEvalWeightConfig  # noqa: PLC0415

    row = (await db.execute(select(AiEvalWeightConfig).execution_options(populate_existing=True).order_by(AiEvalWeightConfig.id).limit(1))).scalars().first()
    if row is None:
        if read_only:
            return DEFAULT_WEIGHTS.copy()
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
        if type(v) is not int:
            raise BadRequestException("权重必须是整数")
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

    row = (await db.execute(select(AiEvalWeightConfig).execution_options(populate_existing=True).order_by(AiEvalWeightConfig.id).limit(1))).scalars().first()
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


async def ensure_material_access(db, user, content):
    if content.status != "published":
        raise NotFoundException("该资料当前不可用")
    if content.is_public:
        return
    from app.models.learning_task import LearningTask as Task, TaskContentItem as Item
    from app.services.learning_metrics import today
    from sqlalchemy import or_
    allowed = user.org_id and await db.scalar(select(Task.id).join(Item, Task.id == Item.task_id)
        .where(Task.org_id == user.org_id, Item.content_id == content.id, Task.status == "active",
               or_(Task.start_date.is_(None), Task.start_date <= today())).limit(1))
    if not allowed:
        raise NotFoundException("该资料当前不可用")


def cited_sources(reply, sources):
    import re
    refs = {int(n) for group in re.findall(r"\[\s*\d+(?:\s*[,，、]\s*\d+)*\s*\]", reply)
            for n in re.findall(r"\d+", group)}
    return [dict(src, number=i) for i, src in enumerate(sources, 1) if i in refs]


class AIService:
    """AI service — delegates to ai-models for LLM calls, keeps ORM logic here."""

    # ═══════════════════════════════════════════════════════════════════════════
    async def nl_query(self, db, admin, body):
        from app.services.learning_query import run
        from app.core.exceptions import AppException, BadRequestException
        try:
            return await run(db, admin, body)
        except AppException:
            raise
        except Exception:
            await db.rollback()
            import logging
            logging.getLogger(__name__).exception("学习查询失败")
            raise BadRequestException("暂时无法完成统计，请检查日期或缩小查询范围后重试") from None

    async def get_recommendations(
        self, db: AsyncSession, user_id: int, *, kind: str = "all",
        topic: str = "", exclude: tuple[int, ...] = (),
        hidden: tuple[int, ...] = (),
    ) -> list[dict[str, Any]]:
        user = await db.get(User, user_id)
        if not user:
            raise NotFoundException("用户不存在")
        result, _, _ = await recommend(db, user, kind, topic, exclude, hidden, _match_topic,
                                       resolve_dimensions, None if exclude else get_recommendations_from_api)
        if result and kind == "all":
            db.add(AiRecommendationLog(user_id=user_id, trigger_type=TriggerTypeEnum.homepage,
                                       recommendations=result, tokens_used=0))
            await db.commit()
        return result

    # ═══════════════════════════════════════════════════════════════════════════
    # Evaluation
    # ═══════════════════════════════════════════════════════════════════════════

    async def generate_evaluation(
        self,
        db: AsyncSession,
        user_id: int,
        start_date: Optional[date] = None,
        end_date: Optional[date] = None,
        reuse: bool = False,
    ) -> dict[str, Any]:
        """Generate a comprehensive learning evaluation for a user.

        Default evaluation period: last 7 days.
        """
        user = await BaseRepository.get_by_id(db, User, user_id)
        if user is None:
            raise NotFoundException("用户不存在")

        # Default period
        if end_date is None:
            end_date = datetime.now(timezone(timedelta(hours=8))).date()
        if start_date is None:
            start_date = end_date - timedelta(days=6)

        from app.services.learning_metrics import collect, evaluate, avg, duration
        metrics = (await collect(db, [user], start_date, end_date))[user_id]
        weights = await get_eval_weights(db)
        score, dims, ev = evaluate(metrics, weights)
        from app.services.learning_metrics import report_dimensions
        from app.services.participation import organization_stats
        previous = (await db.scalars(select(AiEvaluationLog).where(AiEvaluationLog.user_id == user_id)
                    .order_by(AiEvaluationLog.created_at.desc(), AiEvaluationLog.id.desc()))).all()
        comparable = next((r for r in previous if r.evaluation_period_start and r.evaluation_period_end
                           and r.evaluation_period_end - r.evaluation_period_start == end_date - start_date), None)
        checked, _ = await report_dimensions(db, [comparable] if comparable else [], resolve_dimensions)
        last = checked[comparable.id] if comparable else {}
        scores = [float(r.composite_score) for r in previous if r.composite_score is not None]
        if score is not None:
            scores.append(score)
        ev.update(best=max(scores, default=None), average=avg(scores), mode="local", organization_id=user.org_id,
                  **await organization_stats(db, user, start_date, end_date, (score, ev)))
        from app.services.revision_study import period_statistics
        diagnostic = await period_statistics(db, user_id, start_date, end_date)
        if diagnostic:
            ev["transfer_diagnostic"] = diagnostic
        # Automatic period switches may reuse an identical snapshot, never a different date range.
        if reuse:
            prior = next((r for r in previous if r.evaluation_period_start == start_date
                          and r.evaluation_period_end == end_date), None)
            if prior and prior.evidence and all(prior.evidence.get(k) == v for k, v in ev.items()
                    if k not in {"best", "average", "mode", "details"}) and [
                        {k:v for k,v in d.items() if k != "delta"} for d in prior.evidence.get("details", [])
                    ] == ev["details"]:
                return dict(id=prior.id, composite_score=score, dimensions=dims, comments=prior.comments,
                            suggestions=prior.suggestions, weak_areas=prior.weak_areas, evidence=prior.evidence,
                            mode=prior.evidence["mode"], evaluation_date=prior.created_at,
                            period_start=start_date, period_end=end_date)
        for item in ev["details"]:
            v = last.get(item["name"]) if isinstance(last, dict) else None
            item["delta"] = item["score"]-v if isinstance(v, (int, float)) and item["score"] is not None else None
        weak = [w["category"] for w in ev["weak"]]
        priorities = sorted((d for d in ev["details"] if d["weight"] and d["score"] is not None), key=lambda d:d["score"])
        comments = f'{ev["sufficiency"]}。期间有效学习 {duration(ev["seconds"])}，完成 {ev["completed"]} 项内容。'
        if dims["知识掌握度"] is None:
            comments += "本期暂无有效练习答题或原题微测记录，暂不判断知识掌握情况。"
        if not metrics["exam_count"]:
            comments += "本期暂无有效正式考试成绩。"
        suggestions = [d["advice"] for d in priorities[:2]]
        if ev["sufficiency"] != "数据充分":
            suggestions.append("继续积累学习和答题记录，再观察变化。")
        if weak:
            suggestions.insert(0, f"结合错题复习「{weak[0]}」。")
        tokens = 0
        if priorities and (ev["active"] or ev["practice_count"] or ev["exam_count"]):
            try:
                result = await asyncio.wait_for(call_evaluation_api(dict(
                    评估周期=f"{start_date} 至 {end_date}", 有效天数=ev["eligible_days"], 六维=dims, 薄弱分类=weak, 数据充分度=ev["sufficiency"], 依据=[d["metrics"] for d in priorities]
                )), timeout=15)
                model = result["evaluation"]
                # Model selects and orders evidence-backed actions, never supplies numbers.
                chosen = [d for name in model.get("priorities", []) for d in priorities if name == d["name"]]
                if chosen:
                    comments += "建议关注" + "、".join(d["name"] for d in chosen[:2]) + "。"
                    suggestions = list(dict.fromkeys([d["advice"] for d in chosen[:2]] + suggestions))
                    ev["mode"] = "ai"
                    tokens = int(result.get("tokens") or 0)
            except Exception:
                pass
        log = AiEvaluationLog(user_id=user_id, evaluation_period_start=start_date, evaluation_period_end=end_date,
            learning_score=dims["学习投入度"], test_score=dims["知识掌握度"], exam_score=metrics["exam_average"],
            composite_score=score, comments=comments, suggestions=suggestions, weak_areas=weak,
            dimensions=dims, evidence=ev, tokens_used=tokens)
        db.add(log)
        await db.commit()
        await db.refresh(log)
        return dict(id=log.id, composite_score=score, dimensions=dims, comments=comments,
                    suggestions=suggestions, weak_areas=weak, evidence=ev, mode=ev["mode"],
                    evaluation_date=log.created_at, period_start=start_date, period_end=end_date)

    async def get_evaluation_history(
        self,
        db: AsyncSession,
        user_id: int,
    ) -> dict[str, Any]:
        """Return all past evaluations for a user."""
        result = await db.execute(
            select(AiEvaluationLog)
            .where(AiEvaluationLog.user_id == user_id)
            .order_by(AiEvaluationLog.created_at.desc(), AiEvaluationLog.id.desc())
        )
        logs = result.scalars().all()

        from app.services.learning_metrics import report_dimensions, report_narrative
        checked, counts = await report_dimensions(db, logs, lambda log: resolve_dimensions(log))
        evaluations = []
        for log in logs:
            comp_score = float(log.composite_score) if log.composite_score is not None else None
            evaluations.append({
                "id": log.id,
                "composite_score": comp_score,
                "dimensions": checked[log.id],
                "exam_count": counts.get(log.id),
                **report_narrative(log),
                "evidence": log.evidence,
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
        self, db: AsyncSession, content_id: Optional[int], user=None
    ) -> tuple[str, str]:
        """取材料的标题与正文（超长按前后各半截断）。"""
        if content_id is None:
            return "", ""
        content = await BaseRepository.get_by_id(db, LearningContent, content_id)
        if content is None:
            raise NotFoundException("内容不存在")
        if user is not None and user.role not in ("admin", "super_admin"):
            await ensure_material_access(db, user, content)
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
    ) -> tuple[str | None, list[dict]]:
        """空字符串表示未启用或无匹配，None 表示查询失败，在回答末尾说明。"""
        import logging  # noqa: PLC0415 —— 与文件里其他方法一致，函数内 import

        from app.services.knowledge import format_chunks_for_prompt, retrieve  # noqa: PLC0415

        if not (question or "").strip():
            # 没有问句就没什么可检索的（正常流程里 _trim_history 已拦掉，这里只是兜底）
            return "", []

        try:
            result = await retrieve(db, question, content_id)
        except Exception as exc:  # noqa: BLE001 —— 双保险：retrieve 内部已兜底
            logging.getLogger(__name__).warning("[rag] 检索异常，降级: %s", exc)
            return None, []

        if getattr(result, "failed", False):
            return None, []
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

    async def _assistant_context(self, db, user, history):
        import json
        import re
        question = history[-1]["content"]
        # 新话题只向知识库发送问题。个人查询不把资料当作学员记录。
        personal = re.search("我的|我有|我最近|帮我查|我上次|本人|个人数据", question)
        if personal and not re.search("党章|党规|党史|党建|党纪", question):
            return json.dumps(build_snapshot(await collect_user_stats(db, user)), ensure_ascii=False), "", []
        chunks, sources = await self._retrieve_or_degrade(db, question, None)
        return "{}", chunks, sources

    async def _recommendation_answer(self, db, user, history, hidden, recommendation_ids, report_id=None):
        from app.services.personal_learning import personal_answer
        try:
            return await personal_answer(db, user, history, hidden, recommendation_ids, _match_topic,
                                         resolve_dimensions, self._retrieve_or_degrade, report_id)
        except Exception:
            import logging
            logging.getLogger(__name__).exception("个人学习查询失败")
            await db.rollback()
            await db.refresh(user)
            return "本次学习数据查询失败，请稍后重试。", [], []

    async def chat(
        self,
        db: AsyncSession,
        content_id: Optional[int],
        messages: list[dict[str, Any]],
        user: Any = None,
        source: str = "assistant",
        hidden: tuple[int, ...] = (),
        recommendation_ids: tuple[int, ...] = (),
        report_id: int | None = None,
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

            title, body = await self._load_material(db, content_id, user)
            question = next(
                (m["content"] for m in reversed(history) if m.get("role") == "user"), ""
            )
            # 检索不到就往 chunks 传空串 → ai_models 自动走原模板 + 上面的截断正文
            chunks_block, _sources = await self._retrieve_or_degrade(db, question, content_id)
            reply, tokens = await chat_with_context(
                title=title, body=body, messages=history, chunks=chunks_block or ""
            )
            if not reply:
                raise BadRequestException("AI 暂时没有回应，请稍后再试")
            if chunks_block is None:
                reply = with_notes(reply, [_TUTOR_RETRIEVAL_NOTE])
            log.info("[ai_chat] content_id=%s turns=%s tokens=%s", content_id, len(history), tokens)
            await self._log_chat(
                db, user, "tutor", history, reply, tokens,
                int((time.time() - start_time) * 1000), content_id=content_id,
            )
            return {"reply": reply, "tokens": tokens, "scope": title, "sources": cited_sources(reply, _sources)}

        from ai_models import chat_with_assistant  # noqa: PLC0415

        from app.services import ai_pages  # noqa: PLC0415

        if user is None:
            raise BadRequestException("登录状态异常，请重新进入")
        answer = await self._recommendation_answer(db, user, history, hidden, recommendation_ids, report_id)
        if answer:
            reply, sources, actions = answer
            await self._log_chat(db, user, source, history, reply, 0, int((time.time() - start_time) * 1000))
            return {"reply": reply, "tokens": 0, "scope": "AI 助手", "actions": actions, "sources": sources}
        snapshot, chunks_block, _sources = await self._assistant_context(db, user, history)
        reply, tokens = await chat_with_assistant(
            snapshot=snapshot, pages=ai_pages.prompt_lines(), messages=history,
            chunks=chunks_block or "",
        )
        if not reply:
            raise BadRequestException("AI 暂时没有回应，请稍后再试")
        if chunks_block is None:
            reply = with_notes(reply, [_ASSISTANT_RETRIEVAL_NOTE])
        log.info("[ai_chat] assistant user_id=%s tokens=%s", user.id, tokens)
        await self._log_chat(
            db, user, source, history, reply, tokens,
            int((time.time() - start_time) * 1000),
        )
        return {"reply": reply, "tokens": tokens, "scope": "AI 助手", "sources": cited_sources(reply, _sources)}

    async def chat_stream(
        self,
        db: AsyncSession,
        content_id: Optional[int],
        messages: list[dict[str, Any]],
        user: Any = None,
        source: str = "assistant",
        hidden: tuple[int, ...] = (),
        recommendation_ids: tuple[int, ...] = (),
        report_id: int | None = None,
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

            title, body = await self._load_material(db, content_id, user)
            question = next(
                (m["content"] for m in reversed(history) if m.get("role") == "user"), ""
            )
            chunks_block, sources = await self._retrieve_or_degrade(db, question, content_id)
            tutor_parts: list[str] = []
            try:
                async for delta in chat_with_context_stream(
                    title=title, body=body, messages=history, usage=usage, chunks=chunks_block or ""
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

            reply = "".join(tutor_parts)
            if chunks_block is None:
                notice = notes_suffix(reply, [_TUTOR_RETRIEVAL_NOTE])
                if notice:
                    reply += notice
                    yield json.dumps({"type": "delta", "text": notice}, ensure_ascii=False) + "\n"
            log.info(
                "[ai_chat_stream] content_id=%s turns=%s tokens=%s",
                content_id, len(history), usage["tokens"],
            )
            await self._log_chat(
                db, user, "tutor", history, reply, usage["tokens"],
                int((time.time() - start_time) * 1000), content_id=content_id,
            )
            # 引用行必须发在 done **之前**：前端把 done 当"本轮结束"的信号，
            # 之后再发的行会被丢掉。没有引用就干脆不发，不要推一个空数组。
            sources = cited_sources(reply, sources)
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

        answer = await self._recommendation_answer(db, user, history, hidden, recommendation_ids, report_id)
        if answer:
            reply, sources, actions = answer
            await self._log_chat(db, user, source, history, reply, 0, int((time.time() - start_time) * 1000))
            yield json.dumps({"type": "delta", "text": reply}, ensure_ascii=False) + "\n"
            if sources:
                yield json.dumps({"type": "sources", "items": sources}, ensure_ascii=False) + "\n"
            for action in actions:
                yield json.dumps({"type": "action", **action}, ensure_ascii=False) + "\n"
            yield json.dumps({"type": "done", "tokens": 0, "scope": "AI 助手"}, ensure_ascii=False) + "\n"
            return
        scope = "AI 助手"
        question = history[-1]["content"]
        snapshot, chunks_block, sources = await self._assistant_context(db, user, history)
        answer_parts: list[str] = []
        try:
            async for delta in chat_with_assistant_stream(
                snapshot=snapshot,
                pages=ai_pages.prompt_lines(),
                messages=history,
                usage=usage,
                chunks=chunks_block or "",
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

        reply = "".join(answer_parts)
        if chunks_block is None:
            notice = notes_suffix(reply, [_ASSISTANT_RETRIEVAL_NOTE])
            if notice:
                reply += notice
                yield json.dumps({"type": "delta", "text": notice}, ensure_ascii=False) + "\n"

        # 引用行发在正文之后、动作与 done 之前：前端把 done 当"本轮结束"，
        # 晚了会被丢。没有引用就不发，不要推空数组。
        sources = cited_sources(reply, sources)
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
                answer=reply,
                pages=ai_pages.prompt_lines(),
            )
            for action in sanitize_actions(raw_actions):
                yield json.dumps({"type": "action", **action}, ensure_ascii=False) + "\n"
        except Exception as exc:  # noqa: BLE001
            log.warning("[ai_chat_stream] actions failed: %s", exc)

        log.info("[ai_chat_stream] assistant user_id=%s tokens=%s", user.id, usage["tokens"])
        await self._log_chat(
            db, user, source, history, reply, usage["tokens"],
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
        user=None,
    ) -> list[str]:
        """基于材料与刚才的问答生成 3 条推荐追问（用户点开「更多问题」才调用）。"""
        import logging  # noqa: PLC0415
        from ai_models import generate_followups  # noqa: PLC0415

        title, body = await self._load_material(db, content_id, user)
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

    - 分数缺失保留 null，零分仅用于真实得分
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
        "avg_score": round(_as_number(raw["avg_score"]), 1) if raw.get("avg_score") is not None and _as_int(raw.get("tests")) else None,
        "pending_review": _as_int(raw.get("pending_review")),
        "task_title": _as_text(raw.get("task_title"), _TEXT_LIMITS["task_title"]),
        "task_percent": _as_int(raw.get("task_percent")),
        "task_deadline": _as_text(raw.get("task_deadline"), _TEXT_LIMITS["task_deadline"]),
        "eval_score": round(_as_number(raw["eval_score"]), 1) if raw.get("eval_score") is not None else None,
    }


async def collect_user_stats(db: AsyncSession, user) -> dict:
    """取这位学员的原始统计。

     **复用既有服务，不另写查询** —— 否则 AI 报的数字会和页面上显示的对不上：
    - 学习时长 / 完成考试 / 平均分 → 直接调 `api.v1.auth._build_profile`（"我的"页面的唯一出处）
    - 待复习数 → `review_service.get_summary`
    - 任务进度 → 该学员最近一个未完成的学习任务
    - 评估分 → 最近一次 AI 评估的 composite_score

    成绩缺失时保留空值。
    """
    import logging

    from app.api.v1.auth import _build_profile

    log = logging.getLogger(__name__)
    stats: dict[str, Any] = {
        "name": "", "org": "", "minutes": 0, "tests": 0, "avg_score": None,
        "pending_review": 0, "task_title": "", "task_percent": 0,
        "task_deadline": "", "eval_score": None,
    }

    # ① 身份 + 学习时长 + 考试次数 + 平均分（与"我的"页面同源，不可能漂）
    try:
        profile = await _build_profile(user, db)
        stats["name"] = profile.get("real_name") or profile.get("username") or ""
        stats["org"] = profile.get("org_name") or ""
        stats["minutes"] = profile.get("total_learning_minutes") or 0
        stats["tests"] = profile.get("completed_tests") or 0
        stats["avg_score"] = profile.get("avg_score")
    except Exception as exc:  # noqa: BLE001
        log.warning("[ai_snapshot] profile failed: %s", exc)

    # ② 待复习数
    try:
        from app.services import review_service

        summary = await review_service.get_summary(db, user.id)
        stats["pending_review"] = summary["due_today"] + summary["overdue"]
    except Exception as exc:  # noqa: BLE001
        log.warning("[ai_snapshot] review failed: %s", exc)

    # ③ 最近一个未完成的学习任务
    try:
        from app.services.personal_learning import task_list
        pending = [t for t in await task_list(db, user) if t["task_state"]["can_study"]]
        if pending:
            task = pending[0]
            stats.update(task_title=task["title"], task_deadline=str(task["end_date"] or ""), task_percent=task["my_progress_percent"])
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
        stats["eval_score"] = score
    except Exception as exc:  # noqa: BLE001
        log.warning("[ai_snapshot] evaluation failed: %s", exc)

    return stats
