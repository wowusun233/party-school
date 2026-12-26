"""学员统计。先确定所属组织和学员范围，再按页批量汇总或读取单人记录。"""

from datetime import datetime, timezone

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundException
from app.models.exam_paper import ExamPaper
from app.models.learning_content import LearningContent as Content
from app.models.learning_record import LearningRecord as Record
from app.models.learning_task import LearningTask as Task, TaskContentItem as Item
from app.models.organization import Organization
from app.models.test import Test, TestAssignment as Assignment
from app.models.test_result import TestAnswer as Answer, TestResult as Result
from app.models.user import User
from app.services.learning_metrics import scored_result
from app.services.org_scope import OrgFilter, org_match
from app.services.participation import formal_best, learners
from app.services.result_service import LOCAL_TZ, exam_window_state


def _local(value: datetime | None, source=timezone.utc) -> str | None:
    """考试窗口是北京墙钟时间，学习、作答等事件按 UTC 存储。"""
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=source)
    return value.astimezone(LOCAL_TZ).isoformat()


def _scope(org_id: OrgFilter, keyword: str | None = None):
    conditions = [learners()]
    if org_id is not None:
        conditions.append(org_match(User.org_id, org_id))
    term = (keyword or "").strip()
    if term:
        conditions.append(or_(
            User.real_name.icontains(term, autoescape=True),
            User.username.icontains(term, autoescape=True),
        ))
    return conditions


def _students(*conditions):
    duration = func.coalesce(func.sum(Record.duration_seconds), 0)
    return (
        select(
            User.id.label("user_id"), User.username, User.real_name, User.org_id,
            Organization.name.label("org_name"), duration.label("seconds"),
            func.count(func.distinct(Record.content_id)).label("learned"),
            func.max(Record.updated_at).label("last_at"),
        )
        .select_from(User)
        .outerjoin(Organization, Organization.id == User.org_id)
        .outerjoin(Record, Record.user_id == User.id)
        .where(*conditions)
        .group_by(User.id, User.username, User.real_name, User.org_id, Organization.name)
        .order_by(duration.desc(), User.id)
    )


def _assigned_content():
    """累计统计保留已关闭任务，排除草稿、未发布内容及无归属任务。"""
    return (
        select(
            Task.org_id, Task.id.label("task_id"), Task.title.label("task_title"),
            Task.end_date, Task.is_mandatory, Content.id.label("content_id"),
            Content.title.label("content_title"), Content.content_type,
        )
        .select_from(Task)
        .join(Item, Item.task_id == Task.id)
        .join(Content, Content.id == Item.content_id)
        .where(Task.org_id.is_not(None), Task.status != "draft", Content.status == "published")
    )


async def _summaries(db: AsyncSession, rows) -> list[dict]:
    """只汇总当前页。学习记录、指派和考试分别聚合，避免多表联接放大时长或次数。"""
    ids = [row.user_id for row in rows]
    if not ids:
        return []
    # 同一内容在多个任务出现时仅计一篇，必须实际在对应任务下完成。
    assigned = _assigned_content().where(Task.is_mandatory.is_(True)).subquery()
    task_query = (
        select(
            User.id.label("uid"),
            func.count(func.distinct(assigned.c.content_id)).label("required"),
            func.count(func.distinct(Record.content_id)).label("completed"),
        )
        .select_from(User)
        .join(assigned, assigned.c.org_id == User.org_id)
        .outerjoin(Record, and_(
            Record.user_id == User.id, Record.task_id == assigned.c.task_id,
            Record.content_id == assigned.c.content_id, Record.status == "completed",
        ))
        .where(User.id.in_(ids))
        .group_by(User.id)
    )
    tasks = {t.uid: t for t in await db.execute(task_query)}
    best = formal_best(Result.user_id.in_(ids))
    exam_query = (
        select(
            best.c.user_id, func.count().label("exam_count"),
            func.sum(best.c.passed).label("passed_count"), func.avg(best.c.score).label("avg_score"),
        )
        .group_by(best.c.user_id)
    )
    exams = {e.user_id: e for e in await db.execute(exam_query)}
    practice_query = (
        select(Result.user_id, func.count())
        .join(Test, Test.id == Result.test_id)
        .where(Result.user_id.in_(ids), Test.test_type == "practice", *scored_result())
        .group_by(Result.user_id)
    )
    practice = dict((await db.execute(practice_query)).all())

    items = []
    for row in rows:
        task, exam = tasks.get(row.user_id), exams.get(row.user_id)
        required, completed = (task.required, task.completed) if task else (0, 0)
        items.append(dict(
            user_id=row.user_id, real_name=row.real_name, username=row.username,
            org_name=row.org_name or "", duration_seconds=int(row.seconds),
            duration_minutes=round(float(row.seconds) / 60, 1), learned_count=row.learned,
            required_count=required, completed_count=completed,
            rate=round(completed * 100 / required, 1) if required else 0.0,
            last_learned_at=_local(row.last_at),
            exam_count=exam.exam_count if exam else 0,
            passed_count=int(exam.passed_count) if exam and exam.passed_count is not None else None,
            avg_score=round(float(exam.avg_score), 1) if exam else None,
            practice_count=practice.get(row.user_id, 0),
        ))
    return items


async def student_list(
    db: AsyncSession, org_id: OrgFilter, page: int, size: int, keyword: str | None,
) -> dict:
    conditions = _scope(org_id, keyword)
    total = await db.scalar(select(func.count(User.id)).where(*conditions))
    rows = (await db.execute(_students(*conditions).offset((page - 1) * size).limit(size))).all()
    return dict(total=total, page=page, size=size, items=await _summaries(db, rows))


async def _learning(db: AsyncSession, user_id: int, org_id: int | None) -> list[dict]:
    # 按「任务 + 内容」匹配，保留自主学习及重复出现在不同任务中的每条记录。
    assigned = _assigned_content().where(Task.org_id == org_id).order_by(Task.id.desc(), Item.sort_order, Item.id)
    pending = {(r.task_id, r.content_id): r for r in await db.execute(assigned)}
    records = (
        select(
            Record.id, Record.content_id, Record.task_id, Record.status, Record.progress_percent,
            Record.duration_seconds, Record.started_at, Record.updated_at, Record.completed_at,
            Content.title.label("content_title"), Content.content_type,
        )
        .select_from(Record)
        .join(Content, Content.id == Record.content_id)
        .where(Record.user_id == user_id)
        .order_by(Record.updated_at.desc(), Record.id.desc())
    )
    items = []
    for row in await db.execute(records):
        assignment = pending.pop((row.task_id, row.content_id), None)
        items.append(dict(
            record_id=row.id, content_id=row.content_id, content_title=row.content_title,
            content_type=row.content_type, task_id=row.task_id,
            # 调入前或已撤销的任务保留学员自己的进度，不带出原组织任务信息。
            task_title=assignment.task_title if assignment else None,
            due_date=assignment.end_date if assignment else None,
            required=bool(assignment and assignment.is_mandatory), status=row.status,
            progress_percent=float(row.progress_percent), duration_seconds=row.duration_seconds,
            started_at=_local(row.started_at), updated_at=_local(row.updated_at),
            completed_at=_local(row.completed_at),
        ))
    for row in pending.values():
        items.append(dict(
            record_id=None, content_id=row.content_id, content_title=row.content_title,
            content_type=row.content_type, task_id=row.task_id, task_title=row.task_title,
            due_date=row.end_date, required=row.is_mandatory, status="not_started",
            progress_percent=0, duration_seconds=0, started_at=None, updated_at=None, completed_at=None,
        ))
    return items


def _attempt_status(row, now: datetime) -> str:
    if row.status in ("submitted", "graded"):
        return row.status
    window = exam_window_state(row.starts_at, row.ends_at, now)
    if row.test_status == "ended" or window == "ended":
        return "missed"
    if row.result_id is not None:
        return "in_progress"
    return "upcoming" if window == "not_started" else "not_started"


async def _exams(db: AsyncSession, user_id: int, org_id: int | None) -> list[dict]:
    # IN 同时覆盖个人和组织指派，重复指派不复制答卷；无指派但参加过的自主练习也保留。
    assigned = select(Assignment.test_id).where(or_(
        and_(Assignment.assignee_type == "user", Assignment.assignee_id == user_id),
        and_(Assignment.assignee_type == "org", Assignment.assignee_id == org_id),
    ))
    # 仅汇总本人已交卷的题数，不传题干、选项或作答内容。
    answered = func.length(func.trim(func.coalesce(Answer.user_answer, ""))) > 0
    counts = (
        select(
            Answer.result_id, func.count().label("questions"),
            func.count(case((answered & Answer.is_correct.is_(True), 1))).label("correct"),
            func.count(case((answered & Answer.is_correct.is_(False), 1))).label("wrong"),
            func.count(case((~answered, 1))).label("unanswered"),
        )
        .join(Result, Result.id == Answer.result_id)
        .where(Result.user_id == user_id, Result.status.in_(("submitted", "graded")))
        .group_by(Answer.result_id)
        .subquery()
    )
    query = (
        select(
            Test.id.label("test_id"), Test.title, Test.test_type, Test.status.label("test_status"),
            Test.start_time.label("starts_at"), Test.end_time.label("ends_at"),
            ExamPaper.title.label("paper_title"), Result.id.label("result_id"), Result.status,
            Result.attempt_number, Result.start_time, Result.submit_time, Result.total_score,
            Result.max_score, Result.is_passed, and_(*scored_result()).label("scored"),
            counts.c.questions, counts.c.correct, counts.c.wrong, counts.c.unanswered,
        )
        .select_from(Test)
        .outerjoin(Result, and_(Result.test_id == Test.id, Result.user_id == user_id))
        .outerjoin(counts, counts.c.result_id == Result.id)
        .outerjoin(ExamPaper, ExamPaper.id == func.coalesce(Result.paper_id, Test.paper_id))
        # 历史考试即使退回了草稿，也保留该人已交卷的有效成绩。
        .where(or_(
            and_(*scored_result()),
            and_(Test.status != "draft", or_(Result.id.is_not(None), Test.id.in_(assigned))),
        ))
        .order_by(Result.id.is_(None), func.coalesce(Result.submit_time, Result.start_time).desc(),
                  Test.start_time.desc(), Test.id.desc(), Result.attempt_number.desc())
    )
    now = datetime.now(timezone.utc)
    items = []
    for row in await db.execute(query):
        items.append(dict(
            test_id=row.test_id, title=row.title, test_type=row.test_type, paper_title=row.paper_title,
            result_id=row.result_id, attempt_number=row.attempt_number, status=_attempt_status(row, now),
            starts_at=_local(row.starts_at, LOCAL_TZ), ends_at=_local(row.ends_at, LOCAL_TZ),
            start_time=_local(row.start_time), submit_time=_local(row.submit_time),
            total_score=float(row.total_score) if row.scored else None,
            max_score=float(row.max_score) if row.max_score is not None else None,
            score_percent=round(float(row.total_score * 100 / row.max_score), 1) if row.scored else None,
            is_passed=row.is_passed if row.scored and row.test_type == "formal_exam" else None,
            answer_counts=dict(total=row.questions, correct=row.correct, wrong=row.wrong,
                               unanswered=row.unanswered) if row.questions else None,
        ))
    return items


async def student_detail(db: AsyncSession, user_id: int, org_id: OrgFilter = None) -> dict:
    """先按授权范围查人。任务与考试按此人直属组织匹配，不合并其他组织的指派。"""
    student = (await db.execute(_students(*_scope(org_id), User.id == user_id))).one_or_none()
    if student is None:
        raise NotFoundException("学员不存在")
    return dict(
        student=(await _summaries(db, [student]))[0],
        learning=await _learning(db, user_id, student.org_id),
        exams=await _exams(db, user_id, student.org_id),
    )
