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

from app.core.exceptions import BadRequestException, ConflictException, NotFoundException
from app.models.learning_content import LearningContent
from app.models.learning_record import LearningRecord, RecordStatusEnum
from app.models.question import Question, QuestionCategory, QuestionStatusEnum
from app.services.question_versions import available_question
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

    created["question"] = await _sync_questions(db, user_id, have)
    if created["content"] or created["question"] or db.dirty:
        await db.commit()
    return created


async def _sync_questions(db, user_id, have, question_ids=None) -> int:
    """按普通答题记录补齐错题。可限定本次练习题目，由调用方提交事务。"""
    query = (
        select(
            TestAnswer.question_id,
            func.min(TestResult.submit_time).label("first_at"),
            func.max(TestResult.submit_time).label("latest_at"),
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
    if question_ids is not None:
        query = query.where(TestAnswer.question_id.in_(question_ids))
    rows = (await db.execute(query)).all()
    created = 0
    for question_id, first_at, latest_at, wrong_count in rows:
        if first_at is None:
            continue
        key = (ReviewSourceTypeEnum.question, question_id)
        if key in have:
            item = have[key]
            total = int(wrong_count) + (item.review_errors or 0)
            if item.wrong_count != total:
                item.wrong_count = total
            if latest_at > (item.last_at or item.first_at):
                item.step = item.correct_streak = 0
                item.status = ReviewStatusEnum.pending
                item.last_at = latest_at
                item.due_at = latest_at + timedelta(days=INTERVALS[0])
                item.last_answer = item.last_question_id = None
            continue
        have[key] = ReviewItem(
            user_id=user_id,
            source_type=ReviewSourceTypeEnum.question,
            source_id=question_id,
            origin=ReviewOriginEnum.wrong_answer,
            step=0,
            status=ReviewStatusEnum.pending,
            correct_streak=0,
            first_at=first_at,
            last_at=latest_at,
            due_at=latest_at + timedelta(days=INTERVALS[0]),
            wrong_count=int(wrong_count),
        )
        db.add(have[key])
        created += 1
    return created


# ═══════════════════════════════════════════════════════════════════════════════
# 微测验取题
# ═══════════════════════════════════════════════════════════════════════════════


def _bigrams(text: str) -> set:
    """把题干切成 2 字词组，用于粗粒度词面相似度（中文无需分词器）。"""
    t = re.sub(r"[^\u4e00-\u9fa5A-Za-z0-9]", "", text or "")
    return {t[i : i + 2] for i in range(len(t) - 1)}


def _related(origin: Question, q: Question) -> bool:
    if (q.id == origin.id or q.status != QuestionStatusEnum.active
            or q.question_type != origin.question_type or q.category_id != origin.category_id):
        return False
    base = _bigrams(origin.stem or "")
    return (re.sub(r"\s+", "", q.stem or "") != re.sub(r"\s+", "", origin.stem or "")
            and len(base & _bigrams(q.stem or "")) >= max(4, int(len(base) * 0.3 + 0.999)))


def _question_data(q: Question, variant: bool = False) -> dict:
    return {
        "id": q.id, "question_type": _enum_value(q.question_type),
        "stem": q.stem or "", "options": _normalize_options(q.options),
        "difficulty": _enum_value(q.difficulty), "is_variant": variant,
    }


# ═══════════════════════════════════════════════════════════════════════════════
# 读：今天该复习什么
# ═══════════════════════════════════════════════════════════════════════════════


def _source_exists():
    # source_id 为多态键。删除原文或题目后，角标和清单都应忽略悬空记录。
    return (
        ((ReviewItem.source_type == ReviewSourceTypeEnum.content)
         & select(LearningContent.id).where(LearningContent.id == ReviewItem.source_id).exists())
        | ((ReviewItem.source_type == ReviewSourceTypeEnum.question)
           & select(Question.id).where(Question.id == ReviewItem.source_id, available_question()).exists())
    )


async def get_today(
    db: AsyncSession, user_id: int, horizon_days: int = 3
) -> dict[str, Any]:
    """返回 [已逾期, 今天到期, 未来 horizon 天] 的复习清单。"""
    await sync_from_records(db, user_id)

    now = _now()
    today_start = _today_start()
    horizon = today_start + timedelta(days=horizon_days + 1)
    tomorrow = today_start + timedelta(days=1)
    records = (await db.execute(
        select(ReviewItem).where(ReviewItem.user_id == user_id, _source_exists()).order_by(ReviewItem.due_at)
    )).scalars().all()
    due = [it for it in records if it.status == ReviewStatusEnum.mastered or it.due_at < horizon]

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

    categories = dict((await db.execute(select(QuestionCategory.id, QuestionCategory.name))).all())
    previous = {}
    candidates = []
    if questions:
        answers = (await db.execute(
            select(TestAnswer.question_id, TestAnswer.user_answer)
            .join(TestResult, TestResult.id == TestAnswer.result_id)
            .where(TestResult.user_id == user_id, TestAnswer.question_id.in_(question_ids),
                   TestResult.submit_time.is_not(None))
            .order_by(TestResult.submit_time.desc(), TestAnswer.id.desc())
        )).all()
        for qid, answer in answers:
            previous.setdefault(qid, answer)
        answered = select(TestAnswer.question_id).join(
            TestResult, TestResult.id == TestAnswer.result_id
        ).where(TestResult.user_id == user_id, TestAnswer.is_correct.is_(True),
                TestAnswer.question_id.is_not(None))
        if any(it.source_type == ReviewSourceTypeEnum.question and it.due_at <= now
               and it.status == ReviewStatusEnum.pending for it in due):
            candidates = (await db.execute(select(Question).where(
                available_question(), Question.id.not_in(answered),
                Question.category_id.in_({q.category_id for q in questions.values() if q.category_id})
            ))).scalars().all()

    items: list[dict[str, Any]] = []
    for it in due:
        if it.status == ReviewStatusEnum.mastered:
            group = "mastered"
        elif it.due_at < today_start:
            group = "overdue"
        elif it.due_at <= now:
            group = "today"
        else:
            group = "upcoming"

        overdue_days = max(0, (today_start - it.due_at).days + 1) if group == "overdue" else 0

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
            related = []
            if group in ("overdue", "today"):
                related = [q for q in candidates if _related(origin_q, q)]
            quiz_q = random.choice(related) if related else origin_q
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
                    "category": categories.get(origin_q.category_id, "未分类"),
                    "correct_streak": it.correct_streak,
                    "previous_answer": (it.last_answer if it.last_question_id == origin_q.id
                                        else previous.get(origin_q.id)),
                    "original": _question_data(origin_q) if related else None,
                    "quiz": _question_data(quiz_q, bool(related)) if group in ("overdue", "today") else None,
                }
            )

    return {
        "due_today": sum(i["group"] == "today" for i in items),
        "overdue": sum(i["group"] == "overdue" for i in items),
        "upcoming": sum(i["group"] == "upcoming" for i in items),
        "mastered_count": sum(i["group"] == "mastered" for i in items),
        "completed_today": sum(bool(i.reviewed_at and i.reviewed_at >= today_start) for i in records),
        "tomorrow": sum(i.status == ReviewStatusEnum.pending and tomorrow <= i.due_at < tomorrow + timedelta(days=1)
                        for i in records),
        "total_pending": sum(i.status == ReviewStatusEnum.pending for i in records),
        "items": items,
    }


async def get_summary(db: AsyncSession, user_id: int, *, sync: bool = True) -> dict[str, int]:
    """给 tab / 首页角标用的轻量统计。计划只读已经存在的复习队列。"""
    if sync:
        await sync_from_records(db, user_id)

    now = _now()
    today_start = _today_start()
    items = (await db.execute(select(ReviewItem.due_at, ReviewItem.status, ReviewItem.reviewed_at)
                .where(ReviewItem.user_id == user_id, _source_exists()))).all()
    rows = [i.due_at for i in items if i.status == ReviewStatusEnum.pending]
    return {
        "total_pending": len(rows),
        "upcoming": sum(d > now for d in rows),
        "completed_today": sum(bool(i.reviewed_at and today_start <= i.reviewed_at <= now) for i in items),
        "mastered_count": sum(i.status == ReviewStatusEnum.mastered for i in items),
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
                ReviewItem.id == item_id, ReviewItem.user_id == user_id, _source_exists()
            ).with_for_update()
        )
    ).scalar_one_or_none()
    if item is None:
        raise NotFoundException("复习项不存在")
    if item.status != ReviewStatusEnum.pending or item.due_at > _now():
        raise ConflictException("该项已复习或尚未到期，请刷新列表")
    return item


def _record_answer(item: ReviewItem, question_id: int, answer: str, correct: bool) -> None:
    # 变式答案不可覆盖原题的上一次作答。
    if question_id == item.source_id:
        item.last_question_id, item.last_answer = question_id, answer
    if correct:
        item.correct_streak += 1
    else:
        item.review_errors = (item.review_errors or 0) + 1
        item.wrong_count += 1


def _reschedule(item: ReviewItem, now: datetime, reset: bool) -> tuple[int, bool]:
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
    item.reviewed_at = item.last_at = now
    return interval, mastered


async def record_adaptive_reviews(db: AsyncSession, user_id: int, feedback: list[dict], now: datetime):
    """只同步本人已到期的原题。AdaptiveRun 已记录作答，不重复生成微测验或成绩。"""
    ids = {row["id"] for row in feedback}
    kind = ReviewSourceTypeEnum.question
    items = (await db.scalars(select(ReviewItem).where(
        ReviewItem.user_id == user_id, ReviewItem.source_type == kind, ReviewItem.source_id.in_(ids)
    ).with_for_update())).all()
    have = {(kind, item.source_id): item for item in items}
    # 用户可能从未打开过今日复习，或在上次打开后又答错了原题。
    await _sync_questions(db, user_id, have, ids)
    for row in feedback:
        item = have.get((kind, row["id"]))
        if item and item.status == ReviewStatusEnum.pending and item.due_at <= now:
            _record_answer(item, row["id"], row["answer"], row["is_correct"])
            _reschedule(item, now, reset=not row["is_correct"])


async def _advance(
    db: AsyncSession, item: ReviewItem, *, reset: bool = False, question_id: int | None = None
) -> dict[str, Any]:
    """推进或回退复习节奏。

    完成/答对 → step+1，按 INTERVALS[step] 顺延；走完序列即 mastered 出列。
    答错       → step 归零、间隔回到 1 天（这就是「变式错题」的入口）。
    """
    from app.models.review_item import ReviewEvent
    due = item.due_at
    now = _now()
    interval, mastered = _reschedule(item, now, reset)

    db.add(ReviewEvent(user_id=item.user_id, item_id=item.id, source_id=item.source_id,
                       question_id=question_id, due_at=due, reviewed_at=now,
                       correct=None if question_id is None else not reset, mastered=mastered))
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
    if item.source_type != ReviewSourceTypeEnum.content:
        raise BadRequestException("错题需要提交答案")
    return await _advance(db, item)


async def submit_quiz(
    db: AsyncSession, user_id: int, item_id: int, question_id: int, answer: str
) -> dict[str, Any]:
    """微测验判分。question_id 由客户端回传（因为展示的可能是变式题）。"""
    from app.services.result_service import _compare_answer  # 复用既有判分（含多选/选项乱序）

    item = await _get_item(db, user_id, item_id)
    question = (
        await db.execute(select(Question).where(Question.id == question_id, available_question()))
    ).scalar_one_or_none()
    if question is None:
        raise NotFoundException("题目不存在")

    if item.source_type != ReviewSourceTypeEnum.question or not answer.strip():
        raise BadRequestException("请选择有效的答案")
    if question.id != item.source_id:
        origin = await db.get(Question, item.source_id)
        if not origin or not origin.category_id or not _related(origin, question):
            raise BadRequestException("题目与复习项不匹配")
    is_correct = _compare_answer(
        answer, question.answer, _enum_value(question.question_type), question.options
    )
    _record_answer(item, question.id, answer, is_correct)
    result = await _advance(db, item, reset=not is_correct, question_id=question_id)

    result.update(
        {
            "is_correct": is_correct,
            "correct_answer": question.answer,
            "analysis": question.analysis,
            "wrong_count": item.wrong_count,
        }
    )
    return result
