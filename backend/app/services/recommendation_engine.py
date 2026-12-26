"""可复算的推荐分数与证据。所有时间戳按 UTC 存储，截止日按北京时间。"""
import asyncio
import logging
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from math import ceil

from sqlalchemy import func, or_, select

from app.models.ai_log import AiEvaluationLog
from app.models.learning_content import ContentCategory, LearningContent as Content
from app.models.learning_record import LearningRecord as Record
from app.models.learning_task import LearningTask as Task, TaskContentItem as Item
from app.services.question_versions import available_question
from app.models.question import Question, QuestionCategory
from app.models.review_item import ReviewItem as Review
from app.models.test import Test
from app.models.test_result import TestAnswer as Answer, TestResult as Result
from app.services.learning_metrics import NAMES, local_day, report_exam_counts, scored_result, today
from app.services.review_service import INTERVALS
from app.services.record_service import progress_facts, remaining_text
from app.services.task_state import task_state

WEIGHTS = dict(weak=30, unfinished=25, required=20, review=15, interest=10)


def score_pool(pool):
    # 同一批候选共用分母。不能对每条单独重算，否则单一命中的内容都会得满分。
    active = {k: w for k, w in WEIGHTS.items() if any(r["signals"][k] for r in pool)}
    total = sum(active.values()) or 1
    for row in pool:
        signals = row.pop("signals")
        row["score"] = round(sum(w * signals[k] for k, w in active.items()) / total, 6)
    pool.sort(key=lambda r: -r["score"])


async def answer_stats(db, uid, since, reviews):
    rows = await db.execute(
        select(QuestionCategory.name, Answer.question_id, Answer.is_correct, Result.submit_time,
               Test.test_type, Result.total_score, Result.max_score)
        .select_from(Answer).join(Result, Result.id == Answer.result_id)
        .join(Test, Test.id == Result.test_id).join(Question, Question.id == Answer.question_id)
        .join(QuestionCategory, QuestionCategory.id == Question.category_id)
        .where(available_question(), Result.user_id == uid, Result.submit_time >= since, *scored_result(),
               Answer.is_correct.is_not(None), QuestionCategory.name != "未分类")
        .order_by(Result.submit_time.desc(), Answer.id.desc()))
    stats = defaultdict(Counter)
    for row in rows:
        review = reviews.get(("question", row.question_id))
        if review and review.status == "mastered" and review.last_at and review.last_at >= row.submit_time:
            continue
        key = (row.name, row.test_type == "formal_exam")
        group = stats[key]
        group["total"] += 1
        if not row.is_correct:
            group["wrong"] += 1
            group["loss"] = max(group["loss"], 1 - float(row.total_score / row.max_score))
    return stats


def weaknesses(stats, low):
    hits = []
    for (name, exam), g in stats.items():
        if not g["wrong"]:
            continue
        rate = g["wrong"] / g["total"]
        strength = .55 + .35 * rate + .1 * (g["loss"] if exam else rate)
        dim = "考试表现力" if exam else "知识掌握度"
        if dim in low:
            strength += .1
        source = "正式考试" if exam else "练习"
        reason = f"近90天「{name}」{source}中，{g['total']}次作答有{g['wrong']}次答错（不含已掌握题目）。"
        hits.append((name, min(1, strength), reason, dim))
    return sorted(hits, key=lambda hit: -hit[1])


async def assignments(db, org_id, day, done):
    tasks = {}
    if org_id is None:
        return tasks
    rows = await db.execute(
        select(Item.content_id, Task.id, Task.title, Task.end_date, Task.start_date, Task.status)
        .join(Task, Task.id == Item.task_id)
        .where(Task.org_id == org_id, Task.status == "active", Task.is_mandatory.is_(True),
               or_(Task.start_date.is_(None), Task.start_date <= day))
        .order_by(Task.end_date.is_(None), Task.end_date, Task.id))
    for row in rows:
        current = tasks.get(row.content_id)
        if (row.content_id, row.id) in done:
            continue
        if not current or (task_state(row, day=day)["code"] in ("today","soon")
                           and task_state(current, day=day)["code"] == "overdue"):
            tasks[row.content_id] = row
    return tasks


async def latest_scores(db, uid, resolve, report_id=None):
    query = select(AiEvaluationLog).where(AiEvaluationLog.user_id == uid)
    if report_id:
        query = query.where(AiEvaluationLog.id == report_id)
    report = await db.scalar(query
                             .order_by(AiEvaluationLog.created_at.desc(), AiEvaluationLog.id.desc()).limit(1))
    if not report:
        return {}
    from app.services.learning_metrics import report_dimensions
    checked, _ = await report_dimensions(db, [report], resolve)
    return {k: v for k, v in checked[report.id].items()
            if k in NAMES.values() and type(v) in (int, float) and 0 <= v <= 100}


def task_signal(task, day):
    if not task.end_date:
        return .55, f"必修任务《{task.title}》中还有这项内容待完成。"
    days = (task.end_date - day).days
    when = f"已逾期{-days}天，可补学" if days < 0 else "今天截止" if not days else f"还有{days}天截止"
    return max(.55, 1 - .04 * max(days, 0)), f"必修任务《{task.title}》{when}，请优先完成这项内容。"


async def recommend(db, user, kind, topic, exclude, hidden, match, resolve, model=None, limit=5, targets=(), by_report=False, report_id=None):
    day, now = today(), datetime.now(timezone.utc).replace(tzinfo=None)
    uid = user.id
    reviews = {(r.source_type, r.source_id): r for r in await db.scalars(
        select(Review).where(Review.user_id == uid))}
    scores = await latest_scores(db, uid, resolve, report_id)
    low = {k for k, v in scores.items() if v < 60}
    stats = await answer_stats(db, uid, now - timedelta(days=90), reviews)
    weak = weaknesses(stats, low)
    due_questions = Counter(await db.scalars(
        select(QuestionCategory.name).select_from(Review)
        .join(Question, Question.id == Review.source_id)
        .join(QuestionCategory, QuestionCategory.id == Question.category_id)
        .where(available_question(), Review.user_id == uid, Review.source_type == "question", Review.status == "pending",
               Review.due_at <= now, QuestionCategory.name != "未分类")))
    for name, count in due_questions.items():
        if not any(hit[0] == name for hit in weak):
            weak.append((name, .55, f"「{name}」有{count}道错题已到复习时间。", "知识掌握度"))
    records = (await db.execute(
        select(Record.content_id, Record.task_id, Record.status, Record.progress_percent,
               Record.duration_seconds, Record.read_ratio, Record.completed_at, Record.updated_at, Content.category_id, Content.title)
        .join(Content, Content.id == Record.content_id).where(Record.user_id == uid)
        .order_by(Record.updated_at.desc(), Record.id.desc()))).all()
    open_tasks = set(await db.scalars(select(Task.id).where(Task.org_id == user.org_id,
        Task.status == "active", or_(Task.start_date.is_(None), Task.start_date <= day)))) if user.org_id else set()
    done = {(r.content_id, r.task_id) for r in records if r.status == "completed"}
    tasks = await assignments(db, user.org_id, day, done)
    history, by_task, seconds, first_completion = {}, {}, Counter(), {}
    for r in records:
        if r.status == "completed" and r.completed_at:
            first_completion[r.content_id] = min(r.completed_at, first_completion.get(r.content_id, r.completed_at))
        if r.task_id is None or r.task_id in open_tasks:
            if r.content_id not in history or (r.status == "completed" and history[r.content_id].status != "completed"):
                history[r.content_id] = r
        by_task.setdefault((r.content_id, r.task_id), r)
        if r.category_id:
            seconds[r.category_id] += r.duration_seconds or 0
    disliked = Counter(await db.scalars(select(Content.category_id).where(Content.id.in_(hidden)))) if hidden else {}
    catalog = await db.execute(
        select(Content.id, Content.title, Content.content_type, Content.category_id, Content.summary,
               Content.cover_image_url, Content.video_duration, ContentCategory.name.label("category"),
               Content.body_text)
        .outerjoin(ContentCategory, ContentCategory.id == Content.category_id)
        .where(Content.status == "published", or_(Content.is_public.is_(True), Content.id.in_(list(tasks))),
               Content.id.not_in(set(exclude) | set(hidden)))
        .order_by(Content.published_at.desc(), Content.id.desc()))
    total_seconds = sum(seconds.values())
    pool = []
    completed = {cid for cid, _ in done}
    for c in catalog:
        if targets and c.id not in targets:
            continue
        category = c.category or ""
        def matches(name):
            return match(name, category, c.title, c.summary or "")

        if topic and not matches(topic) and topic not in (c.body_text or ""):
            continue
        task = tasks.get(c.id)
        entry = by_task.get((c.id, task.id)) if task else history.get(c.id)
        finished = c.id in completed and not task
        if finished and (not entry or entry.status != "completed"):
            continue
        review = reviews.get(("content", c.id))
        # 复习页首次打开才建队列，未建队列时按相同的首轮间隔判断，读取推荐不写复习表。
        first = first_completion.get(c.id)
        due = finished and (review.status == "pending" and review.due_at <= now if review else
                            bool(first and first + timedelta(days=INTERVALS[0]) <= now))
        if finished and kind != "consolidate" and not due and not targets:
            continue
        started = bool(entry and not finished and (entry.progress_percent or entry.duration_seconds))
        group = "consolidate" if finished else "continue" if started else "explore"
        hit = next((h for h in weak if (not topic or h[0] == topic) and matches(h[0])), None)
        if kind == "weak" and not (hit or topic):
            continue
        if kind not in ("all", "weak", group):
            continue
        info = progress_facts(c, entry)
        if finished:
            info.update(is_completed=True, progress_percent=100, remaining_seconds=0)
        progress = info["progress_percent"]
        video = c.content_type == "video"
        minutes = ceil(info["required_seconds"] / 60)
        remaining = ceil(info["remaining_seconds"] / 60)
        facts, linked = [], []
        signals = dict.fromkeys(WEIGHTS, 0)
        if task:
            urgency, reason = task_signal(task, day)
            signals["required"] = urgency
            facts.append(reason)
            linked.append("任务完成度")
        if hit:
            signals["weak"] = hit[1]
            facts.append(hit[2] + f"可对照「{matches(hit[0])}」复习。")
            linked.append(hit[3])
            if due_questions[hit[0]]:
                signals["review"] = 1
                linked.append("学习持续性")
                if "已到复习时间" not in hit[2]:
                    facts.append(f"「{hit[0]}」有{due_questions[hit[0]]}道错题已到复习时间。")
            if "知识掌握度" in low and hit[3] != "知识掌握度":
                linked.append("知识掌握度")
        if started:
            signals["unfinished"] = .65 + .35 * progress/100
            read = info["read_ratio"]
            status = (f"已观看{info['studied_seconds']}秒" if video else
                      "正文已读完" if read >= 1 else f"上次读到正文的{int(read*100)}%")
            facts.append(status + "，" + remaining_text(info) + "。")
        if due:
            signals["review"] = 1
            days = (day - local_day((review.last_at or review.first_at) if review else first)).days
            facts.append(f"间隔复习已到期，距上次学习或复习已有{days}天。" if days > 0 else "间隔复习已到期，今天可以回顾要点。")
            linked.append("学习持续性")
        elif finished:
            facts.append("你已完成这项内容，可以回顾其中的要点。")
        interest = seconds[c.category_id]
        basic = any(w in category + c.title for w in ("基础", "入门", "概论", "导读", "第一课"))
        short = 0 < minutes <= 5
        novelty = bool(c.category_id and not interest and total_seconds)
        signals["interest"] = (.2 + .3 * short + .5 * (min(1, interest / 600) if history else basic))
        if short:
            linked.extend(["学习投入度", "学习持续性"])
        if novelty:
            linked.append("综合素养")
        links = [name for name in linked if name in low]
        if links:
            dim = links[0]
            direction = {"学习投入度": "先用几分钟学完这一节", "知识掌握度": "学完后再做同类题",
                         "学习持续性": "把这一项列入今天的学习计划", "综合素养": "试试不同领域的内容",
                         "考试表现力": "回看正式考试中的失分点", "任务完成度": "优先补齐必修内容"}
            prefix = "所选报告" if report_id else "最近报告"
            facts.append(f"{prefix}中{dim}为{scores[dim]}分，建议{direction[dim]}。")
            signals["interest"] = 1
        if not facts:
            if topic:
                facts.append(f"你选择了「{topic}」专题，材料涉及「{matches(topic) or topic}」。")
            elif interest and category:
                facts.append(f"你在「{category}」已累计学习{interest//60}分钟，可以接着了解《{c.title}》。" if interest >= 60
                             else f"你学过「{category}」的内容，可继续了解这个主题。")
            elif basic:
                facts.append(f"从《{c.title}》入手，先熟悉{category or '本专题'}的基础知识。")
            elif novelty:
                facts.append(f"试试「{category}」，这个分类还没有你的有效学习时长记录。")
            elif short:
                facts.append(f"《{c.title}》{remaining_text(info)}，适合短时学习。")
            else:
                facts.append(f"尚未学过《{c.title}》，可以从这里了解{category or '本专题'}。")
        if c.category_id:
            signals["interest"] /= 1 + disliked.get(c.category_id, 0)
        label = "weak" if kind == "weak" or (kind == "all" and hit and not finished) else group
        if task and label == "explore" and kind == "all":
            label = "all"
        pool.append(dict(content_id=c.id, title=c.title, category_name=category, content_type=c.content_type.value,
                         cover_image_url=c.cover_image_url, kind=label, reason=facts[0], evidence=facts,
                         duration_seconds=c.video_duration or 0, reading_minutes=0 if video else minutes,
                         **info, task_state=task_state(task, day=day) if task else None, remaining_minutes=remaining, task_id=task.id if task else
                         entry.task_id if entry else None, signals=signals, summary=(c.summary or "")[:120]))
    score_pool(pool)
    if by_report:
        pool.sort(key=lambda r: not any(v.startswith(("最近报告","所选报告")) for v in r["evidence"]))
    if model and kind == "all" and not topic and any(
            a["score"] == b["score"] for a, b in zip(pool[:5], pool[1:6])):
        candidates = [dict(id=r["content_id"], title=r["title"], category_name=r["category_name"],
                           summary=r["summary"], content_type=r["content_type"]) for r in pool[:40]]
        try:
            ranked = await asyncio.wait_for(model(
                {"role": user.role.value},
                [dict(title=r.title, progress=int(r.progress_percent or 0)) for r in records[:30]],
                [dict(category=h[0], detail=h[2]) for h in weak[:20]],
                [dict(task_id=t.id, title=t.title) for t in list(tasks.values())[:10]], candidates), 3)
            order = {r["content_id"]: i for i, r in enumerate(ranked)}
            pool.sort(key=lambda r: (-r["score"], order.get(r["content_id"], len(order))))
        except Exception:
            logging.getLogger(__name__).warning("推荐模型不可用，沿用本地排序")
    # 连续两条同类时优先插入不同分类，紧急必修保留原有顺序。
    selected = []
    while pool and len(selected) < limit:
        index = 0
        if len(selected) >= 2 and not pool[0]["task_id"]:
            category = selected[-1]["category_name"]
            if category and category == selected[-2]["category_name"]:
                index = next((i for i, r in enumerate(pool) if r["category_name"] != category), 0)
        if not index and selected and not pool[0]["task_id"] and not by_report:
            last = selected[-1]
            if last["content_type"] == pool[0]["content_type"] and last["category_name"] == pool[0]["category_name"]:
                index = next((i for i, r in enumerate(pool) if r["score"] == pool[0]["score"]
                              and r["content_type"] != last["content_type"]), 0)
        row = pool.pop(index)
        row.pop("score")
        row.pop("summary")
        selected.append(row)
    return selected, weak, scores
