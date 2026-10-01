"""复习服务 —— 艾宾浩斯间隔复习（P0）。

数据全部取自现有表，不新增埋点：
  内容类：learning_records(status=completed)          → 首次完成时间入列
  错题类：test_answers(is_correct=False) 连 test_results → 首次答错时间入列

间隔序列固定 1 → 3 → 7 天（P1 再引入按正确率/停留时长调整的熟练度因子）。
到期判断是惰性的：每次读接口先 sync 一次，再按 due_at <= now(+horizon) 取，
因此不需要后台定时任务。

时间基准：项目里统一写 datetime.now(timezone.utc)，但 SQLite 会丢掉时区偏移，
读回来是 naive UTC。本模块所有时间运算都在「naive UTC」这一基准上，
只有切天（今天/逾期）用北京时间，否则国内用户会看到 8 小时的偏差。
"""

import random
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundException
from app.models.learning_content import LearningContent
from app.models.learning_record import LearningRecord, RecordStatusEnum
from app.models.question import Question, QuestionStatusEnum
from app.models.review_item import (
    ReviewItem,
    ReviewOriginEnum,
    ReviewSourceTypeEnum,
    ReviewStatusEnum,
)
from app.models.test_result import TestAnswer, TestResult

# 间隔序列（天）：入列后 1 天 → 第 1 次复习后 3 天 → 第 2 次后 7 天 → 再通过即出列
INTERVALS = [1, 3, 7]

# 系统面向国内党校，切天按北京时间
LOCAL_TZ = timezone(timedelta(hours=8))


def _now() -> datetime:
    """当前的 naive UTC 时间（与库里存的值同一基准）。"""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _today_start() -> datetime:
    """北京时间今天 00:00，换算成 naive UTC（用于区分「今天到期」和「已逾期」）。"""
    local = datetime.now(LOCAL_TZ).replace(hour=0, minute=0, second=0, microsecond=0)
    return local.astimezone(timezone.utc).replace(tzinfo=None)


def _enum_value(v: Any) -> str:
    return v.value if hasattr(v, "value") else str(v)


def _normalize_options(raw: Any) -> list[dict[str, str]]:
    """把题目 options（dict 或 list）统一成 [{key, text}]，与 TestAnswer.options 口径一致。"""
    if isinstance(raw, dict):
        out = []
        for k, v in raw.items():
            text = v.get("text") if isinstance(v, dict) else v
            out.append({"key": str(k), "text": str(text)})
        return out
    if isinstance(raw, list):
        out = []
        for o in raw:
            if isinstance(o, dict):
                out.append(
                    {"key": str(o.get("key", "")), "text": str(o.get("text", ""))}
                )
            else:
                out.append({"key": str(o), "text": str(o)})
        return out
    return []


def _short(text: Optional[str], limit: int = 42) -> str:
    text = (text or "").strip().replace("\n", " ")
    return text if len(text) <= limit else text[:limit] + "…"


# ═══════════════════════════════════════════════════════════════════════════════
# 入列：从现有行为数据补齐复习项
# ═══════════════════════════════════════════════════════════════════════════════


async def sync_from_records(db: AsyncSession, user_id: int) -> dict[str, int]:
    """把「学完的内容」和「答错的题」补进复习队列。幂等，可反复调用。"""
    created = {"content": 0, "question": 0}

    items = (
        (await db.execute(select(ReviewItem).where(ReviewItem.user_id == user_id)))
        .scalars()
        .all()
    )
    have = {(i.source_type, i.source_id): i for i in items}

    # ① 内容类：已完成的学习记录（同一内容取最早完成时间）
    rows = (
        await db.execute(
            select(
                LearningRecord.content_id,
                func.min(LearningRecord.completed_at).label("first_at"),
            )
            .where(
                LearningRecord.user_id == user_id,
                LearningRecord.status == RecordStatusEnum.completed,
                LearningRecord.completed_at.is_not(None),
            )
            .group_by(LearningRecord.content_id)
        )
    ).all()
    for content_id, first_at in rows:
        if first_at is None:
            continue
        if (ReviewSourceTypeEnum.content, content_id) in have:
            continue
        db.add(
            ReviewItem(
                user_id=user_id,
                source_type=ReviewSourceTypeEnum.content,
                source_id=content_id,
                origin=ReviewOriginEnum.first_study,
                step=0,
                first_at=first_at,
                last_at=first_at,
                due_at=first_at + timedelta(days=INTERVALS[0]),
            )
        )
        created["content"] += 1

    # ② 错题类：答错的题（首次答错时间 + 累计答错次数）
    rows = (
        await db.execute(
            select(
                TestAnswer.question_id,
                func.min(TestResult.submit_time).label("first_at"),
                func.count().label("wrong_count"),
            )
            .join(TestResult, TestResult.id == TestAnswer.result_id)
            .where(
                TestResult.user_id == user_id,
                TestAnswer.is_correct.is_(False),
                TestAnswer.question_id.is_not(None),
                TestResult.submit_time.is_not(None),
            )
            .group_by(TestAnswer.question_id)
        )
    ).all()
    for question_id, first_at, wrong_count in rows:
        if first_at is None:
            continue
        key = (ReviewSourceTypeEnum.question, question_id)
        if key in have:
            # 已入列的只刷新高频错题计数，不动调度状态
            item = have[key]
            if item.wrong_count != int(wrong_count):
                item.wrong_count = int(wrong_count)
            continue
        db.add(
            ReviewItem(
                user_id=user_id,
                source_type=ReviewSourceTypeEnum.question,
                source_id=question_id,
                origin=ReviewOriginEnum.wrong_answer,
                step=0,
                first_at=first_at,
                last_at=first_at,
                due_at=first_at + timedelta(days=INTERVALS[0]),
                wrong_count=int(wrong_count),
            )
        )
        created["question"] += 1

    if created["content"] or created["question"]:
        await db.commit()
    return created


# ═══════════════════════════════════════════════════════════════════════════════
# 微测验取题
# ═══════════════════════════════════════════════════════════════════════════════


def _bigrams(text: str) -> set:
    """把题干切成 2 字词组，用于粗粒度词面相似度（中文无需分词器）。"""
    t = re.sub(r"[^\u4e00-\u9fa5A-Za-z0-9]", "", text or "")
    return {t[i : i + 2] for i in range(len(t) - 1)}


async def _pick_quiz_question(
    db: AsyncSession, user_id: int, item: ReviewItem
) -> tuple[Optional[Question], bool]:
    """挑微测验题目：同题型 + 同分类 + 词面相似度达标的另一道题。

    为什么不能只用分类：本题库的分类树只有 5 个节点（"党建基础"一个就 126 题），
    仅按 category_id 抽等于随机抽，会出现「判断题抽出多选题、内容毫不相关」。
    所以这里做了三道约束：
      ① 题型必须一致（判断题只配判断题）
      ② 排除题干完全相同的重复题（题库里确实存在）
      ③ 与题干共享的 2 字词组数 >= max(4, 题干词组数 * 30%)，达标者里随机取一道
    都不满足时返回原题（is_variant=False），前端会显示「原题重做」而不是「同源变式题」。
    真正的知识点级同源要等统一知识点体系（P2）。
    """
    origin = (
        await db.execute(select(Question).where(Question.id == item.source_id))
    ).scalar_one_or_none()
    if origin is None:
        return None, False

    answered_correctly = (
        select(TestAnswer.question_id)
        .join(TestResult, TestResult.id == TestAnswer.result_id)
        .where(
            TestResult.user_id == user_id,
            TestAnswer.is_correct.is_(True),
            TestAnswer.question_id.is_not(None),
        )
    )
    stmt = select(Question).where(
        Question.id != origin.id,
        Question.status == QuestionStatusEnum.active,
        Question.question_type == origin.question_type,  # ① 同题型
        Question.id.not_in(answered_correctly),
    )
    if origin.category_id:
        stmt = stmt.where(Question.category_id == origin.category_id)

    candidates = (await db.execute(stmt)).scalars().all()

    base = _bigrams(origin.stem or "")
    if not base:
        return origin, False
    origin_norm = re.sub(r"\s+", "", origin.stem or "")
    need = max(4, int(len(base) * 0.3 + 0.999))

    related = []
    for q in candidates:
        if re.sub(r"\s+", "", q.stem or "") == origin_norm:
            continue  # ② 重复题
        if len(base & _bigrams(q.stem or "")) >= need:  # ③ 词面达标
            related.append(q)

    if related:
        return random.choice(related), True
    return origin, False


# ═══════════════════════════════════════════════════════════════════════════════
# 读：今天该复习什么
# ═══════════════════════════════════════════════════════════════════════════════


async def get_today(
    db: AsyncSession, user_id: int, horizon_days: int = 3
) -> dict[str, Any]:
    """返回 [已逾期, 今天到期, 未来 horizon 天] 的复习清单。"""
    await sync_from_records(db, user_id)

    now = _now()
    today_start = _today_start()
    horizon = now + timedelta(days=horizon_days)

    total_pending = (
        await db.execute(
            select(func.count())
            .select_from(ReviewItem)
            .where(
                ReviewItem.user_id == user_id,
                ReviewItem.status == ReviewStatusEnum.pending,
            )
        )
    ).scalar_one()

    due = (
        (
            await db.execute(
                select(ReviewItem)
                .where(
                    ReviewItem.user_id == user_id,
                    ReviewItem.status == ReviewStatusEnum.pending,
                    ReviewItem.due_at <= horizon,
                )
                .order_by(ReviewItem.due_at)
            )
        )
        .scalars()
        .all()
    )

    # 批量取内容/题目：异步下不能靠关系懒加载（会抛 MissingGreenlet）
    content_ids = [
        i.source_id for i in due if i.source_type == ReviewSourceTypeEnum.content
    ]
    question_ids = [
        i.source_id for i in due if i.source_type == ReviewSourceTypeEnum.question
    ]
    contents: dict[int, LearningContent] = {}
    if content_ids:
        rows = (
            (
                await db.execute(
                    select(LearningContent).where(LearningContent.id.in_(content_ids))
                )
            )
            .scalars()
            .all()
        )
        contents = {c.id: c for c in rows}
    questions: dict[int, Question] = {}
    if question_ids:
        rows = (
            (
                await db.execute(
                    select(Question).where(Question.id.in_(question_ids))
                )
            )
            .scalars()
            .all()
        )
        questions = {q.id: q for q in rows}

    items: list[dict[str, Any]] = []
    due_today = overdue = upcoming = 0

    for it in due:
        if it.due_at < today_start:
            group = "overdue"
            overdue += 1
        elif it.due_at <= now:
            group = "today"
            due_today += 1
        else:
            group = "upcoming"
            upcoming += 1

        overdue_days = max(0, (today_start - it.due_at).days)

        if it.source_type == ReviewSourceTypeEnum.content:
            c = contents.get(it.source_id)
            if c is None:
                continue
            items.append(
                {
                    "id": it.id,
                    "source_type": "content",
                    "source_id": it.source_id,
                    "origin": _enum_value(it.origin),
                    "step": it.step,
                    "title": c.title,
                    "summary": c.summary,
                    "cover_image_url": c.cover_image_url,
                    "content_type": _enum_value(c.content_type),
                    "due_at": it.due_at,
                    "overdue_days": overdue_days,
                    "group": group,
                    "action": "card",
                    "wrong_count": it.wrong_count,
                }
            )
        else:
            origin_q = questions.get(it.source_id)
            if origin_q is None:
                continue
            quiz_q, is_variant = await _pick_quiz_question(db, user_id, it)
            if quiz_q is None:
                continue
            items.append(
                {
                    "id": it.id,
                    "source_type": "question",
                    "source_id": it.source_id,
                    "origin": _enum_value(it.origin),
                    "step": it.step,
                    "title": _short(origin_q.stem) or "错题复习",
                    "summary": None,
                    "cover_image_url": None,
                    "content_type": None,
                    "due_at": it.due_at,
                    "overdue_days": overdue_days,
                    "group": group,
                    "action": "quiz",
                    "wrong_count": it.wrong_count,
                    "quiz": {
                        "id": quiz_q.id,
                        "question_type": _enum_value(quiz_q.question_type),
                        "stem": quiz_q.stem or "",
                        "options": _normalize_options(quiz_q.options),
                        "difficulty": _enum_value(quiz_q.difficulty),
                        "is_variant": is_variant,
                    },
                }
            )

    return {
        "due_today": due_today,
        "overdue": overdue,
        "upcoming": upcoming,
        "total_pending": int(total_pending),
        "items": items,
    }


async def get_summary(db: AsyncSession, user_id: int) -> dict[str, int]:
    """给 tab / 首页角标用的轻量统计。"""
    await sync_from_records(db, user_id)

    now = _now()
    today_start = _today_start()
    rows = (
        (
            await db.execute(
                select(ReviewItem.due_at).where(
                    ReviewItem.user_id == user_id,
                    ReviewItem.status == ReviewStatusEnum.pending,
                )
            )
        )
        .scalars()
        .all()
    )
    return {
        "total_pending": len(rows),
        "due_today": sum(1 for d in rows if today_start <= d <= now),
        "overdue": sum(1 for d in rows if d < today_start),
    }


# ═══════════════════════════════════════════════════════════════════════════════
# 写：复习完 / 微测验判分
# ═══════════════════════════════════════════════════════════════════════════════


async def _get_item(db: AsyncSession, user_id: int, item_id: int) -> ReviewItem:
    item = (
        await db.execute(
            select(ReviewItem).where(
                ReviewItem.id == item_id, ReviewItem.user_id == user_id
            )
        )
    ).scalar_one_or_none()
    if item is None:
        raise NotFoundException("复习项不存在")
    return item


async def _advance(
    db: AsyncSession, item: ReviewItem, *, reset: bool = False
) -> dict[str, Any]:
    """推进或回退复习节奏。

    完成/答对 → step+1，按 INTERVALS[step] 顺延；走完序列即 mastered 出列。
    答错       → step 归零、间隔回到 1 天（这就是「变式错题」的入口）。
    """
    now = _now()
    if reset:
        item.step = 0
        item.correct_streak = 0
        item.due_at = now + timedelta(days=INTERVALS[0])
        interval = INTERVALS[0]
        mastered = False
    else:
        item.step += 1
        if item.step >= len(INTERVALS):
            item.status = ReviewStatusEnum.mastered
            item.due_at = now
            interval = 0
            mastered = True
        else:
            interval = INTERVALS[item.step]
            item.due_at = now + timedelta(days=interval)
            mastered = False

    item.last_at = now
    await db.commit()

    return {
        "next_due_at": None if mastered else item.due_at,
        "next_interval_days": interval,
        "status": _enum_value(item.status),
        "mastered": mastered,
    }


async def mark_done(db: AsyncSession, user_id: int, item_id: int) -> dict[str, Any]:
    """要点卡片看完了 → 顺延。"""
    item = await _get_item(db, user_id, item_id)
    return await _advance(db, item)


async def submit_quiz(
    db: AsyncSession, user_id: int, item_id: int, question_id: int, answer: str
) -> dict[str, Any]:
    """微测验判分。question_id 由客户端回传（因为展示的可能是变式题）。"""
    from app.services.result_service import _compare_answer  # 复用既有判分（含多选/选项乱序）

    item = await _get_item(db, user_id, item_id)
    question = (
        await db.execute(select(Question).where(Question.id == question_id))
    ).scalar_one_or_none()
    if question is None:
        raise NotFoundException("题目不存在")

    is_correct = _compare_answer(
        answer, question.answer, _enum_value(question.question_type), question.options
    )

    if is_correct:
        item.correct_streak += 1
        result = await _advance(db, item)
    else:
        item.wrong_count += 1
        result = await _advance(db, item, reset=True)

    result.update(
        {
            "is_correct": is_correct,
            "correct_answer": question.answer,
            "analysis": question.analysis,
            "wrong_count": item.wrong_count,
        }
    )
    return result
