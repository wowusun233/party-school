"""Statistics service — dashboards, learning and exam analytics."""

from datetime import timedelta
from typing import Any, Optional

from sqlalchemy import String, case, cast, func, literal, select, text, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.participation import learners as eligible_member, exam_summary, formal_best
from app.core.sql_compat import sql_if
from app.models.learning_content import LearningContent
from app.models.learning_record import LearningRecord, RecordStatusEnum
from app.models.organization import Organization
from app.models.test_result import TestResult
from app.services.learning_metrics import bounds, scored_result, today
from app.services.org_scope import OrgFilter, org_match
from app.models.study_log import StudyLog
from app.models.learning_task import LearningTask, TaskContentItem
from app.models.test import Test
from app.models.user import User


# ── Overview ────────────────────────────────────────────────────────────────────


def _learner_ids(org_id: OrgFilter):
    query = select(User.id).where(eligible_member())
    if org_id is not None:
        query = query.where(org_match(User.org_id, org_id))
    return query


def _published_contents(org_id: OrgFilter):
    """全校统计已发布资源，组织内只统计公共资源和已分配资源。"""
    query = select(LearningContent.id).where(LearningContent.status == "published")
    if org_id is not None:
        assigned = (select(TaskContentItem.content_id)
                    .join(LearningTask, LearningTask.id == TaskContentItem.task_id)
                    .where(org_match(LearningTask.org_id, org_id), LearningTask.status != "draft"))
        query = query.where(LearningContent.is_public.is_(True) | LearningContent.id.in_(assigned))
    return query


def _recent_activity(org_id: OrgFilter):
    """近 30 个北京时间自然日的有效学习流水，历史无流水记录用最后学习时间补足。"""
    end = today()
    lo, hi = bounds(end - timedelta(days=29), end)
    members = _learner_ids(org_id)
    logs = select(StudyLog.user_id, StudyLog.created_at.label("ts")).where(
        StudyLog.user_id.in_(members), StudyLog.seconds > 0,
        StudyLog.created_at >= lo, StudyLog.created_at < hi,
    )
    has_logs = select(StudyLog.id).where(
        StudyLog.user_id == LearningRecord.user_id,
        StudyLog.content_id == LearningRecord.content_id,
        StudyLog.task_id.is_not_distinct_from(LearningRecord.task_id),
        StudyLog.seconds > 0,
    ).exists()
    legacy = select(LearningRecord.user_id, LearningRecord.updated_at.label("ts")).where(
        LearningRecord.user_id.in_(members), LearningRecord.duration_seconds > 0,
        LearningRecord.updated_at >= lo, LearningRecord.updated_at < hi, ~has_logs,
    )
    return union_all(logs, legacy).subquery()


async def get_overview(
    db: AsyncSession,
    org_id: OrgFilter = None,
) -> dict[str, Any]:
    """概览、学习图表和导出使用同一学员范围。"""
    members = _learner_ids(org_id)
    total_members = await db.scalar(select(func.count()).select_from(members.subquery()))
    activity = _recent_activity(org_id)
    active_learners = await db.scalar(select(func.count(func.distinct(activity.c.user_id))))
    total_contents = await db.scalar(select(func.count()).select_from(_published_contents(org_id).subquery()))
    total_rec, completed_rec, seconds = (await db.execute(select(
        func.count(LearningRecord.id),
        func.count(case((LearningRecord.status == RecordStatusEnum.completed, 1))),
        func.coalesce(func.sum(LearningRecord.duration_seconds), 0),
    ).where(LearningRecord.user_id.in_(members)))).one()
    average = float(seconds) / total_members if total_members else 0
    scores = await exam_summary(db, TestResult.user_id.in_(members))
    return {
        "total_users": total_members,
        "active_users": active_learners,
        "total_contents": total_contents,
        "completion_rate": round(completed_rec * 100 / total_rec, 2) if total_rec else 0.0,
        "learning_record_count": total_rec,
        "completed_record_count": completed_rec,
        "avg_study_hours": round(average / 3600, 1),
        "avg_study_seconds": round(average),
        "total_exams": scores["completed_tests"],
        "avg_score": scores["avg_score"],
        "pass_rate": scores["pass_rate"],
    }


# ── Learning Stats ──────────────────────────────────────────────────────────────


async def get_learning_stats(
    db: AsyncSession,
    org_id: OrgFilter = None,
) -> dict[str, Any]:
    """Return detailed learning statistics."""
    # Daily active users (last 30 days)
    daily_active = await _get_daily_active(db, org_id)

    # Completion rate by org ——  必须把 org_id 传下去，
    # 否则支部书记能从这个字段里读到全部支部的完成率（越权）。
    completion_by_org = await _get_completion_by_org(db, org_id)

    # Duration by org —— 同上
    duration_by_org = await _get_duration_by_org(db, org_id)

    # Content ranking (most viewed/learned)
    content_ranking = await _get_content_ranking(db, org_id)

    return {
        "daily_active": daily_active,
        "completion_by_org": completion_by_org,
        "duration_by_org": duration_by_org,
        "top_contents": content_ranking,
    }


async def _get_daily_active(db: AsyncSession, org_id: OrgFilter) -> list[dict]:
    activity = _recent_activity(org_id)
    day = (func.date(activity.c.ts, "+8 hours") if db.get_bind().dialect.name == "sqlite"
           else func.date(func.timestampadd(text("HOUR"), 8, activity.c.ts)))
    query = (select(day, func.count(func.distinct(activity.c.user_id)))
             .group_by(day).order_by(day))
    return [{"date": str(d), "count": count} for d, count in await db.execute(query)]


async def _get_completion_by_org(
    db: AsyncSession, org_id: OrgFilter = None
) -> list[dict]:
    """Return completion rates grouped by organization.

     **`org_id` 必须由调用方传进来。**
    本函数原先不收 `org_id`，于是支部书记调 `/statistics/learning` 时，
    响应体里的 `completion_by_org` **带着全部支部的完成率** ——
    前端画不画都挡不住，数据已经在响应里了（技术服务商明确回复过"不可以"）。
    """
    query = (
        select(
            Organization.id.label("org_id"),
            Organization.name.label("org_name"),
            func.count(LearningRecord.id).label("total"),
            func.sum(
                sql_if(
                    LearningRecord.status == RecordStatusEnum.completed, 1, 0
                )
            ).label("completed"),
        )
        .join(User, User.id == LearningRecord.user_id)
        .join(Organization, Organization.id == User.org_id)
        .where(eligible_member())
    )
    if org_id is not None:
        query = query.where(org_match(User.org_id, org_id))
    query = query.group_by(Organization.id, Organization.name).order_by(
        Organization.sort_order, Organization.id
    )

    result = await db.execute(query)
    return [
        {
            "org_id": row.org_id,
            "org_name": row.org_name,
            "total": int(row.total),
            "completed": int(row.completed),
            "rate": round(
                (int(row.completed) / int(row.total) * 100), 2
            )
            if int(row.total) > 0
            else 0.0,
        }
        for row in result
    ]


async def _get_duration_by_org(
    db: AsyncSession, org_id: OrgFilter = None
) -> list[dict]:
    """Return total learning duration grouped by organization.

     `org_id` 同 `_get_completion_by_org`：不传就会泄露其他支部的数据。
    """
    query = (
        select(
            Organization.id.label("org_id"),
            Organization.name.label("org_name"),
            func.sum(LearningRecord.duration_seconds).label("total_duration"),
        )
        .join(User, User.id == LearningRecord.user_id)
        .join(Organization, Organization.id == User.org_id)
        .where(eligible_member())
    )
    if org_id is not None:
        query = query.where(org_match(User.org_id, org_id))
    query = query.group_by(Organization.id, Organization.name).order_by(
        Organization.sort_order, Organization.id
    )

    result = await db.execute(query)
    return [
        {
            "org_id": row.org_id,
            "org_name": row.org_name,
            "hours": round(float(row.total_duration or 0) / 3600, 1),
            "seconds": int(row.total_duration or 0),
        }
        for row in result
    ]


async def _get_content_ranking(
    db: AsyncSession, org_id: OrgFilter
) -> list[dict]:
    """Use global views only at global scope; member counts are available by org."""
    if org_id is not None:
        learners = func.count(func.distinct(LearningRecord.user_id)).label("learner_count")
        scoped = (
            select(LearningContent.id.label("content_id"), LearningContent.title, learners)
            .join(LearningRecord, LearningRecord.content_id == LearningContent.id)
            .join(User, User.id == LearningRecord.user_id)
            .where(eligible_member(), org_match(User.org_id, org_id), LearningRecord.duration_seconds > 0)
            .group_by(LearningContent.id, LearningContent.title)
            .order_by(learners.desc(), LearningContent.id)
            .limit(10)
        )
        return [dict(row._mapping) for row in await db.execute(scoped)]
    query = (
        select(
            LearningContent.id.label("content_id"),
            LearningContent.title.label("title"),
            LearningContent.view_count,
        )
        .where(LearningContent.view_count > 0, LearningContent.status == "published")
        .order_by(LearningContent.view_count.desc(), LearningContent.id)
        .limit(10)
    )

    result = await db.execute(query)
    return [
        {
            "content_id": row.content_id,
            "title": row.title,
            "view_count": row.view_count,
        }
        for row in result
    ]


# ── Exam Stats ──────────────────────────────────────────────────────────────────


def _exam_aggregates(org_id: OrgFilter, *, by_paper: bool):
    """按考试或实际领取的试卷分组，同一学员仅以最高百分制成绩参与一次。"""
    from sqlalchemy import Integer

    group_id = func.coalesce(TestResult.paper_id, Test.paper_id) if by_paper else TestResult.test_id
    best = (
        select(
            group_id.label("group_id"),
            TestResult.user_id,
            func.max(100.0 * TestResult.total_score / TestResult.max_score).label("score"),
            # 只要一次通过即算通过；未判定的成绩可算均分，但不进入通过率分母。
            func.max(cast(TestResult.is_passed, Integer)).label("passed"),
        )
        .join(Test, Test.id == TestResult.test_id)
        .where(*scored_result(), TestResult.user_id.in_(_learner_ids(org_id)))
        .group_by(group_id, TestResult.user_id)
    )
    if by_paper:
        best = best.where(Test.test_type == "formal_exam", group_id.isnot(None))
    per_user = best.subquery()
    return (
        select(
            per_user.c.group_id,
            func.count().label("participants"),
            func.avg(per_user.c.score).label("avg_score"),
            func.count(per_user.c.passed).label("graded"),
            func.sum(per_user.c.passed).label("passed"),
        )
        .group_by(per_user.c.group_id)
        .subquery()
    )


async def _get_test_stats(
    db: AsyncSession, org_id: OrgFilter
) -> list[dict]:
    """按场次统计；指定组织时只展示该组织的应考或有效交卷场次。"""
    from app.models.exam_paper import ExamPaper
    from app.models.test import AssigneeTypeEnum, TestAssignment

    # 同一学员既可被个人指派，又可随支部指派，合并后再按人去重。
    direct = select(
        TestAssignment.test_id, TestAssignment.assignee_id.label("uid")
    ).where(
        TestAssignment.assignee_type == AssigneeTypeEnum.user,
        TestAssignment.assignee_id.in_(_learner_ids(org_id)),
    )
    by_org = (
        select(TestAssignment.test_id, User.id.label("uid"))
        .join(User, User.org_id == TestAssignment.assignee_id)
        .where(TestAssignment.assignee_type == AssigneeTypeEnum.org, eligible_member())
    )
    if org_id is not None:
        by_org = by_org.where(org_match(User.org_id, org_id))
    assigned = union_all(direct, by_org).subquery()
    expected = (
        select(assigned.c.test_id, func.count(func.distinct(assigned.c.uid)).label("expected"))
        .group_by(assigned.c.test_id)
        .subquery()
    )
    actual = _exam_aggregates(org_id, by_paper=False)
    query = (
        select(
            Test.id.label("test_id"), Test.title, Test.test_type, Test.status, Test.created_at,
            ExamPaper.title.label("paper_title"), expected.c.expected,
            actual.c.participants, actual.c.avg_score, actual.c.graded, actual.c.passed,
        )
        .select_from(Test)
        .outerjoin(ExamPaper, ExamPaper.id == Test.paper_id)
        .outerjoin(expected, expected.c.test_id == Test.id)
        .outerjoin(actual, actual.c.group_id == Test.id)
        # 草稿指派不属于应考。保留在该范围内已有有效成绩的历史场次。
        .where((Test.status != "draft") | actual.c.participants.isnot(None))
        .order_by(Test.created_at.desc(), Test.id.desc())
    )
    if org_id is not None:
        query = query.where(expected.c.expected.isnot(None) | actual.c.participants.isnot(None))

    items = []
    for r in await db.execute(query):
        graded = int(r.graded or 0) if r.test_type == "formal_exam" else 0
        items.append({
            "test_id": r.test_id,
            "title": r.title,
            "test_type": r.test_type.value,
            "status": r.status.value,
            "paper_title": r.paper_title or "—",
            "created_at": r.created_at.isoformat() if r.created_at else None,
            "expected": r.expected if r.status != "draft" else None,
            "participants": int(r.participants or 0),
            "avg_score": round(float(r.avg_score), 1) if r.avg_score is not None else None,
            "graded": graded,
            "pass_rate": round(int(r.passed) / graded * 100, 1) if graded else None,
        })
    return items


async def get_exam_stats(
    db: AsyncSession,
    org_id: OrgFilter = None,
) -> dict[str, Any]:
    """Return detailed exam statistics."""
    return {
        "score_distribution": await _get_score_distribution(db, org_id),
        "pass_rate_by_org": await _get_pass_rate_by_org(db, org_id),
        "score_trend": await _get_score_trend(db, org_id),
        "test_stats": await _get_test_stats(db, org_id),
        "paper_stats": await _get_paper_stats(db, org_id),
    }


async def _get_score_distribution(
    db: AsyncSession, org_id: OrgFilter
) -> list[dict]:
    """先取每人每场正式考试最高百分制成绩，再按个人均分划段。"""
    best = formal_best(TestResult.user_id.in_(_learner_ids(org_id)))
    scores = (
        select(best.c.user_id, func.avg(best.c.score).label("avg_score"))
        .group_by(best.c.user_id)
        .subquery()
    )
    bucket = case(
        (scores.c.avg_score < 60, "0-59"),
        (scores.c.avg_score < 70, "60-69"),
        (scores.c.avg_score < 80, "70-79"),
        (scores.c.avg_score < 90, "80-89"),
        else_="90-100",
    ).label("range")
    query = (
        select(bucket, func.count().label("count"), func.avg(scores.c.avg_score).label("avg_score"))
        .group_by(bucket)
        .order_by(bucket)
    )
    return [
        {"range": row.range, "count": row.count, "avg_score": round(float(row.avg_score), 2)}
        for row in await db.execute(query)
    ]


async def _get_pass_rate_by_org(
    db: AsyncSession, org_id: OrgFilter = None
) -> list[dict]:
    """正式考试按人按场去重，未判定通过状态的不进入分母。"""
    best = formal_best(TestResult.user_id.in_(_learner_ids(org_id)))
    query = (
        select(
            Organization.id.label("org_id"),
            Organization.name.label("org_name"),
            func.count().label("total"),
            func.sum(best.c.passed).label("passed"),
        )
        .select_from(best)
        .join(User, User.id == best.c.user_id)
        .join(Organization, Organization.id == User.org_id)
        .where(best.c.passed.isnot(None))
    )
    if org_id is not None:
        query = query.where(org_match(User.org_id, org_id))
    query = query.group_by(Organization.id, Organization.name).order_by(
        Organization.sort_order, Organization.id
    )
    return [
        {
            "org_id": row.org_id,
            "org_name": row.org_name,
            "total": int(row.total),
            "passed": int(row.passed),
            "rate": round(int(row.passed) / row.total * 100, 2),
        }
        for row in await db.execute(query)
    ]


async def _get_score_trend(
    db: AsyncSession, org_id: OrgFilter
) -> list[dict]:
    """以首次取得最高分的交卷月份（北京时间）归属成绩，按人场次加权。"""
    from collections import Counter
    from app.services.learning_metrics import local_day

    score = 100.0 * TestResult.total_score / TestResult.max_score
    ranked = (
        select(
            TestResult.submit_time, score.label("score"),
            func.row_number().over(
                partition_by=(TestResult.user_id, TestResult.test_id),
                order_by=(score.desc(), TestResult.submit_time, TestResult.id),
            ).label("position"),
        )
        .join(Test, Test.id == TestResult.test_id)
        .where(Test.test_type == "formal_exam", *scored_result(),
               TestResult.user_id.in_(_learner_ids(org_id)))
        .subquery()
    )
    query = select(ranked.c.submit_time, ranked.c.score).where(ranked.c.position == 1)
    totals, counts = Counter(), Counter()
    async for submitted_at, value in await db.stream(query):
        month = local_day(submitted_at).strftime("%Y-%m")
        totals[month] += value
        counts[month] += 1
    return [
        {"month": month, "score": round(float(totals[month] / counts[month]), 1), "count": counts[month]}
        for month in sorted(counts)
    ]


async def _get_paper_stats(
    db: AsyncSession, org_id: OrgFilter
) -> list[dict]:
    """正式考试按试卷统计。平行卷使用交卷快照，旧记录回退到考试指定的试卷。"""
    from app.models.exam_paper import ExamPaper

    results = _exam_aggregates(org_id, by_paper=True)
    query = (
        select(ExamPaper.id, ExamPaper.title, results.c.participants,
               results.c.avg_score, results.c.graded, results.c.passed)
        .join(results, results.c.group_id == ExamPaper.id)
        .order_by(results.c.participants.desc(), ExamPaper.id)
    )
    return [
        {
            "paper_id": row.id,
            "name": row.title,
            "avg_score": round(float(row.avg_score), 1),
            "pass_rate": round(int(row.passed) / row.graded * 100, 1) if row.graded else None,
            "graded": row.graded,
            "participants": row.participants,
        }
        for row in await db.execute(query)
    ]


# ── Export ──────────────────────────────────────────────────────────────────────


async def _export_scope(db: AsyncSession, org_id: OrgFilter) -> str:
    if org_id is None:
        return "全校"
    if isinstance(org_id, int):
        name = await db.scalar(select(Organization.name).where(Organization.id == org_id))
        return f"{name or f'组织 {org_id}'}（仅本级）"

    # 子树根是唯一父组织不在范围中的组织，不能按编号或排序猜测。
    rows = (await db.execute(select(Organization.parent_id, Organization.name)
                             .where(org_match(Organization.id, org_id)))).all()
    roots = [r.name for r in rows if r.parent_id not in org_id]
    if len(roots) == 1:
        return f"{roots[0]}（含下级，共 {len(rows)} 个组织）"
    return f"所选组织（共 {len(rows)} 个组织）"


async def export_report(
    db: AsyncSession,
    org_id: OrgFilter = None,
) -> bytes:
    """Export the same organization and learner population as the statistics page."""
    from asyncio import to_thread

    from app.services.statistics_export import build_workbook

    scope = await _export_scope(db, org_id)
    overview = await get_overview(db, org_id)
    learning = await get_learning_stats(db, org_id)
    exams = await get_exam_stats(db, org_id)
    students = []
    page = 1
    while True:
        batch = await get_student_learning(db, org_id=org_id, page=page, size=100)
        students.extend(batch["items"])
        if len(students) >= batch["total"] or not batch["items"]:
            break
        page += 1

    # Render only plain data off the event loop. The async session stays on this thread.
    return await to_thread(build_workbook, scope, org_id is not None, overview, learning, exams, students)


# ══════════════════════════════════════════════════════════════════════════════
#  新增五项统计（2026-09 加）
#
#   **每一个函数都必须接受并真正使用 org_id。**
#     这一组的五个函数全部沿用与本文件既有函数同样的约定：
#       `if org_id is not None: query = query.where(...)`
#     这不是"可选优化"，是权限边界 —— 技术服务商明确回复过
#     「支部书记不可以查看其他支部的统计数据」。
#     `tests/test_statistics_scope.py` 会检查签名与过滤，漏一个就红。
#
#   与既有函数一样，明细层（按人/按内容/按日志分组）**最容易被漏**：
#     汇总数字做了过滤、明细却把全量返回 —— 这正是上一次漏洞的形态。
# ══════════════════════════════════════════════════════════════════════════════


# ── ① 资源与题库概览 ────────────────────────────────────────────────────────────


async def get_resource_overview(
    db: AsyncSession,
    org_id: OrgFilter = None,
) -> dict[str, Any]:
    """组织范围仅统计可用资源和范围内的任务，全校题库与试卷仅出现在全校视图。"""
    from app.models.exam_paper import ExamPaper
    from app.models.question import Question

    visible = LearningContent.id.in_(_published_contents(org_id))
    # 内容：按类型
    content_rows = (
        await db.execute(
            select(LearningContent.content_type, func.count(LearningContent.id)).where(visible).group_by(
                LearningContent.content_type
            )
        )
    ).all()
    content_by_type = {str(r[0].value if hasattr(r[0], "value") else r[0]): int(r[1]) for r in content_rows}
    content_total = sum(content_by_type.values())

    public_count = (
        await db.execute(
            select(func.count(LearningContent.id)).where(visible, LearningContent.is_public.is_(True))
        )
    ).scalar() or 0

    question_by_type = {}
    question_total = paper_total = None
    if org_id is None:
        question_rows = await db.execute(
            select(Question.question_type, func.count(Question.id)).group_by(Question.question_type)
        )
        question_by_type = {kind.value: count for kind, count in question_rows}
        question_total = sum(question_by_type.values())
        paper_total = await db.scalar(select(func.count(ExamPaper.id)))

    # 任务：可选按组织限定（任务本身挂组织）
    task_q = select(func.count(LearningTask.id)).where(LearningTask.status != "draft")
    if org_id is not None:
        task_q = task_q.where(org_match(LearningTask.org_id, org_id))
    task_total = (await db.execute(task_q)).scalar() or 0

    org_q = select(func.count(Organization.id))
    if org_id is not None:
        org_q = org_q.where(org_match(Organization.id, org_id))
    org_total = (await db.execute(org_q)).scalar() or 0

    member_q = select(func.count(User.id)).where(eligible_member())
    if org_id is not None:
        member_q = member_q.where(org_match(User.org_id, org_id))
    member_total = (await db.execute(member_q)).scalar() or 0

    # 内容分类 Top 5（按内容数）
    from app.models.learning_content import ContentCategory  # noqa: PLC0415

    cat_rows = (
        await db.execute(
            select(ContentCategory.name, func.count(LearningContent.id))
            .join(LearningContent, LearningContent.category_id == ContentCategory.id)
            .where(visible)
            .group_by(ContentCategory.name)
            .order_by(func.count(LearningContent.id).desc())
            .limit(5)
        )
    ).all()

    return {
        "content_total": content_total,
        "content_by_type": content_by_type,
        "content_public": int(public_count),
        "question_total": question_total,
        "question_by_type": question_by_type,
        "paper_total": paper_total,
        "task_total": int(task_total),
        "org_total": int(org_total),
        "member_total": int(member_total),
        "top_categories": [{"name": r[0], "count": int(r[1])} for r in cat_rows],
    }


# ── ② 学员学习情况 ──────────────────────────────────────────────────────────────


async def get_student_learning(
    db: AsyncSession,
    org_id: OrgFilter = None,
    page: int = 1,
    size: int = 20,
    keyword: str | None = None,
) -> dict[str, Any]:
    """按学员分页，学习与考试统计和个人详情使用同一口径。"""
    from app.services.student_statistics import student_list

    return await student_list(db, org_id, page, size, keyword)


# ── ③ 资源学习情况 ──────────────────────────────────────────────────────────────


async def get_content_learning(
    db: AsyncSession,
    org_id: OrgFilter = None,
    page: int = 1,
    size: int = 20,
) -> dict[str, Any]:
    """每份学习资源一行：学习人数、学习人次、完成率、发布时间、是否必学。

     **没有"下载人数"** —— 我们全站没有"下载"这个动作（内容是在线看的），
       不做假字段。用户已确认这一列去掉。
    """
    required_contents = (select(TaskContentItem.content_id)
                         .join(LearningTask, LearningTask.id == TaskContentItem.task_id)
                         .where(LearningTask.is_mandatory.is_(True), LearningTask.status != "draft"))
    if org_id is not None:
        required_contents = required_contents.where(org_match(LearningTask.org_id, org_id))

    agg = (
        select(
            LearningContent.id.label("content_id"),
            LearningContent.title.label("title"),
            LearningContent.content_type.label("content_type"),
            LearningContent.published_at.label("published_at"),
            LearningContent.is_public.label("is_public"),
            func.count(func.distinct(LearningRecord.user_id)).label("learners"),
            func.count(LearningRecord.id).label("visits"),
            func.sum(
                sql_if(LearningRecord.status == RecordStatusEnum.completed, 1, 0)
            ).label("completed"),
        )
        .join(LearningRecord, LearningRecord.content_id == LearningContent.id)
        .group_by(
            LearningContent.id,
            LearningContent.title,
            LearningContent.content_type,
            LearningContent.published_at,
            LearningContent.is_public,
        )
    )
    sub = agg.where(LearningRecord.user_id.in_(_learner_ids(org_id))).subquery()
    total = await db.scalar(select(func.count()).select_from(sub))
    rows = (await db.execute(
        select(sub, sub.c.content_id.in_(required_contents).label("is_required"))
        .order_by(sub.c.visits.desc(), sub.c.content_id)
        .offset(max(0, (page - 1) * size)).limit(size)
    )).all()

    items = []
    for r in rows:
        visits = int(r.visits or 0)
        completed = int(r.completed or 0)
        items.append(
            {
                "content_id": r.content_id,
                "title": r.title,
                "content_type": str(
                    r.content_type.value if hasattr(r.content_type, "value") else r.content_type
                ),
                "published_at": r.published_at.isoformat() if r.published_at else None,
                "is_required": bool(r.is_required),
                "learners": int(r.learners or 0),
                "visits": visits,
                "rate": round(completed / visits * 100, 1) if visits > 0 else 0.0,
            }
        )
    return {"total": total, "page": page, "size": size, "items": items}


# ── ④ AI 使用统计 ──────────────────────────────────────────────────────────────


async def get_ai_stats(
    db: AsyncSession,
    org_id: OrgFilter = None,
    days: int = 30,
) -> dict[str, Any]:
    """AI 使用统计：各入口用量、趋势、成功率、耗时。

    四张日志表：
      - ai_chat_logs          → AI 对话（助手 / 关怀版 / 助教），按 source 分档
      - ai_nl_query_logs      → AI 问数（管理后台）
      - ai_evaluation_logs    → AI 综合评价报告
      - ai_recommendation_logs→ AI 个性化推荐
    """
    from app.models.ai_log import (  # noqa: PLC0415
        AiChatLog,
        AiEvaluationLog,
        AiNlQueryLog,
        AiRecommendationLog,
    )

    end = today()
    start = end - timedelta(days=days - 1)
    since, until = bounds(start, end)
    # 全校调用量保留运维流量，组织视图仅展示当前组织在用学员的用量。
    scoped_users = _learner_ids(org_id) if org_id is not None else None

    def _in_period(model):
        return (model.created_at >= since) & (model.created_at < until)

    def _day(timestamp):
        # 数据库存 UTC，和评价报告使用相同的北京时间自然日。
        if db.get_bind().dialect.name == "sqlite":
            return func.date(timestamp, "+8 hours")
        return func.date(func.timestampadd(text("HOUR"), 8, timestamp))

    def _scope(q, col):
        return q.where(col.in_(scoped_users)) if scoped_users is not None else q

    # 用过的党员（去重）——  必须跨**四张表**取，只算对话表会恒为 0
    # （实测：对话 0 次、推荐 495 次，只查对话表就显示"0 人用过 AI"）。
    user_union = union_all(
        select(AiChatLog.user_id).where(_in_period(AiChatLog)),
        select(AiNlQueryLog.user_id).where(_in_period(AiNlQueryLog)),
        select(AiEvaluationLog.user_id).where(_in_period(AiEvaluationLog)),
        select(AiRecommendationLog.user_id).where(_in_period(AiRecommendationLog)),
    ).subquery()
    # 每个用户只属于一个角色，按角色去重后求和即可得到学员覆盖人数。
    role_q = (
        select(
            User.role.label("role"),
            func.count().label("calls"),
            func.count(func.distinct(user_union.c.user_id)).label("users"),
        )
        .join(User, User.id == user_union.c.user_id)
        .where(User.status == "active")
        .group_by(User.role)
    )
    if scoped_users is not None:
        role_q = role_q.where(user_union.c.user_id.in_(scoped_users))
    role_rows = (await db.execute(role_q)).all()
    ROLE_LABEL = {
        "member": "党员",
        "branch_secretary": "支部书记",
        "admin": "管理员",
        "super_admin": "系统管理员",
    }
    by_role = []
    for r in role_rows:
        key = str(r.role.value if hasattr(r.role, "value") else r.role)
        by_role.append(
            {
                "role": key,
                "label": ROLE_LABEL.get(key, key),
                "calls": int(r.calls),
                "users": int(r.users),
                # 学习者是党员 + 支部书记；管理员单独置灰展示，不混进"使用率"
                "is_learner": key in ("member", "branch_secretary"),
            }
        )
    by_role.sort(key=lambda x: (not x["is_learner"], -x["calls"]))
    ai_users = sum(row["users"] for row in by_role if row["is_learner"])

    # 平均响应：只有「对话」和「问数」两张表有 elapsed_ms，其余没有这个字段。
    #  原来只取对话表 —— 对话为 0 时就显示 0ms（实测就是这样）。
    ms_union = union_all(
        _scope(select(AiChatLog.elapsed_ms.label("ms")).where(
            _in_period(AiChatLog), AiChatLog.elapsed_ms > 0
        ), AiChatLog.user_id),
        _scope(select(AiNlQueryLog.elapsed_ms.label("ms")).where(
            _in_period(AiNlQueryLog), AiNlQueryLog.elapsed_ms > 0
        ), AiNlQueryLog.user_id),
    ).subquery()
    avg_ms = (await db.execute(select(func.avg(ms_union.c.ms)))).scalar()

    # 对话和问数才有成功标识，其余入口用 NULL，不参与成功率的分子和分母。
    trend_union = union_all(
        select(
            _day(AiChatLog.created_at).label("day"),
            AiChatLog.user_id.label("uid"),
            #  必须 cast 成字符串再和下面的字面量 UNION ——
            #    `AiChatLog.source` 是 SAEnum，直接放进来会让 UNION 的 src 列
            #    继承枚举类型，遇到 literal("nl_query") 就报 KeyError: 'nl_query'。
            cast(func.coalesce(AiChatLog.source, "assistant"), String).label("src"),
            case((AiChatLog.is_success.is_(True), 1), else_=0).label("ok"),
        ).where(_in_period(AiChatLog)),
        select(
            _day(AiNlQueryLog.created_at).label("day"),
            AiNlQueryLog.user_id.label("uid"),
            literal("nl_query").label("src"),
            case((AiNlQueryLog.is_success.is_(True), 1), else_=0).label("ok"),
        ).where(_in_period(AiNlQueryLog)),
        select(
            _day(AiEvaluationLog.created_at).label("day"),
            AiEvaluationLog.user_id.label("uid"),
            literal("evaluation").label("src"),
            literal(None).label("ok"),
        ).where(_in_period(AiEvaluationLog)),
        select(
            _day(AiRecommendationLog.created_at).label("day"),
            AiRecommendationLog.user_id.label("uid"),
            literal("recommendation").label("src"),
            literal(None).label("ok"),
        ).where(_in_period(AiRecommendationLog)),
    ).subquery()
    trend_q = (
        select(trend_union.c.day, trend_union.c.src, func.count().label("n"),
               func.sum(trend_union.c.ok).label("successful"))
        .group_by(trend_union.c.day, trend_union.c.src)
    )
    src_rows = (await db.execute(_scope(trend_q, trend_union.c.uid))).all()
    denom = sum(r.n for r in src_rows if r.successful is not None)
    successful = sum(int(r.successful or 0) for r in src_rows)

    # 没有调用时保留空状态。其余日期补齐零值，避免折线跨过无调用的日期。
    all_days = [(start + timedelta(days=i)).isoformat() for i in range(days)] if src_rows else []
    day_index = {d: i for i, d in enumerate(all_days)}
    daily_totals = [0] * len(all_days)
    series: dict[str, list[int]] = {}
    for r in src_rows:
        key = str(r.src.value if hasattr(r.src, "value") else r.src)
        if key not in series:
            series[key] = [0] * len(all_days)
        index = day_index[str(r.day)]
        series[key][index] = int(r.n)
        daily_totals[index] += int(r.n)

    labels = {
        "assistant": "标准版 AI 助手", "care": "关怀版 AI 助手", "tutor": "AI 助教答疑",
        "nl_query": "AI 问数", "evaluation": "AI 综合评价报告", "recommendation": "AI 个性化推荐",
    }
    by_source = [
        {"key": key, "label": label, "count": sum(series.get(key, []))}
        for key, label in labels.items()
    ]
    return {
        "days": days,
        "total": sum(daily_totals),
        "ai_users": int(ai_users),
        "success_rate": round(100 * successful / denom, 1) if denom else 0.0,
        "conversation_count": denom,
        "avg_elapsed_ms": int(avg_ms or 0),
        "by_source": by_source,
        # 按角色分（管理员单独一档、标 is_learner=False，前端置灰不混入使用率）
        "by_role": by_role,
        # 按「入口 × 天」的矩阵 —— 前端据此画多条不同颜色的线
        "trend_days": all_days,
        "trend_by_source": series,
        "trend": [{"date": day, "count": count} for day, count in zip(all_days, daily_totals)],
    }


# ── ⑤ 党员综合评价排名 ─────────────────────────────────────────────────────────


async def get_evaluation_ranking(
    db: AsyncSession,
    org_id: OrgFilter = None,
    period_start: Optional[str] = None,
    latest: bool = False,
    page: int = 1,
    size: int = 20,
) -> dict[str, Any]:
    """党员综合评价排名（按报告综合分的**平均**）。

     **为什么是平均、不是"最新一条"**（用户定的）：
        一个人的综合评价分**只在 AI 评估报告里有一处定义**。
        排名若另算一套（比如取客观完成率），就会出现"小程序报告显示 90、后台排名显示 100"——
        两个数都"对"，但用户只会觉得系统有问题。
        所以排名**直接聚合报告的分**：一处生成、两处显示，永远一致。

    取平均而不是最新一条，是因为最新只反映最近一个周期（刚考砸就掉榜尾），
    平均能反映长期表现，也更符合"综合评价"的意思。
    `report_count` 一起返回 —— 免得"只有 1 份报告的人"和"有 5 份的人"看起来一样可信。

     **排除管理员**：`super_admin` / `admin` 是运维者不是学习者，
        把他们排进"党员综合评价排名"既不合理，也会让党员看到自己的名次被压低。

     `org_id` 必须限定 —— 支部书记只能看授权组织内的学员排名。
    """
    from app.models.ai_log import AiEvaluationLog  # noqa: PLC0415

    # 名单、分组排名和可选周期都只使用同一范围的有效报告。
    eligible = (
        AiEvaluationLog.user_id.in_(_learner_ids(org_id)),
        AiEvaluationLog.composite_score.isnot(None),
    )
    selected = list(eligible)
    if period_start:
        selected.append(AiEvaluationLog.evaluation_period_start == period_start)
    if latest:
        ranked = select(AiEvaluationLog.id.label("id"), func.row_number().over(
            partition_by=AiEvaluationLog.user_id,
            order_by=(AiEvaluationLog.created_at.desc(), AiEvaluationLog.id.desc())).label("rn")
        ).where(*selected).subquery()
        selected.append(AiEvaluationLog.id.in_(select(ranked.c.id).where(ranked.c.rn == 1)))

    agg = (
        select(
            AiEvaluationLog.user_id.label("user_id"),
            User.real_name.label("real_name"),
            Organization.name.label("org_name"),
            func.avg(AiEvaluationLog.composite_score).label("avg_score"),
            func.count(AiEvaluationLog.id).label("report_count"),
            func.max(AiEvaluationLog.created_at).label("last_at"),
        )
        .join(User, User.id == AiEvaluationLog.user_id)
        .outerjoin(Organization, Organization.id == User.org_id)
        .where(*selected)
        .group_by(AiEvaluationLog.user_id, User.real_name, Organization.name)
        .order_by(func.avg(AiEvaluationLog.composite_score).desc(), AiEvaluationLog.user_id)
    )
    # 仅同起止日期、同权重及同有效维度的样本可互相排名。历史均值仍供查阅。
    from app.services.participation import scoring_basis
    candidates = select(AiEvaluationLog.user_id, AiEvaluationLog.evaluation_period_start,
                        AiEvaluationLog.evaluation_period_end, AiEvaluationLog.evidence,
                        AiEvaluationLog.composite_score).where(*selected)
    groups, keys = {}, {}
    for uid, start, end, evidence, value in await db.execute(candidates):
        basis = scoring_basis(evidence or {})
        key = (start, end, basis)
        keys.setdefault(uid, set()).add(key)
        if start and end and basis[0] and basis[2]:
            groups.setdefault(key, {}).setdefault(uid, []).append(value)
    ranks = {}
    for group in groups.values():
        scores = {u: sum(v)/len(v) for u, v in group.items() if len(keys[u]) == 1}
        if len(scores) < 2:
            continue
        # 排完整个同口径组后再分页。同分并列，下一名跳过并列人数。
        previous = None
        for position, uid in enumerate(sorted(scores, key=scores.get, reverse=True), 1):
            if scores[uid] != previous:
                rank, previous = position, scores[uid]
            ranks[uid] = rank
    rows = (await db.execute(agg.offset(max(0, (page - 1) * size)).limit(size))).all()

    # 报告 id 列表单独查一次（SQL 里聚合 id 是方言相关的，不折腾）
    user_ids = [r.user_id for r in rows]
    ids_by_user: dict[int, list[int]] = {}
    if user_ids:
        id_q = (
            select(AiEvaluationLog.id, AiEvaluationLog.user_id)
            .where(AiEvaluationLog.user_id.in_(user_ids), *selected)
            .order_by(AiEvaluationLog.created_at.desc(), AiEvaluationLog.id.desc())
        )
        for rid, uid in (await db.execute(id_q)).all():
            ids_by_user.setdefault(uid, []).append(rid)

    items = []
    for r in rows:
        items.append(
            {
                "rank": ranks.get(r.user_id),
                "user_id": r.user_id,
                "real_name": r.real_name or "",
                "org_name": r.org_name or "",
                # 综合得分 = 该党员所有报告综合分的平均（与报告页同一份数据）
                "composite_score": round(float(r.avg_score), 1),
                "report_count": int(r.report_count or 0),
                # 前端据此渲染「看报告 →」：1 份直接打开，多份先列出来
                "report_ids": ids_by_user.get(r.user_id, []),
                "last_evaluated_at": r.last_at.isoformat() if r.last_at else None,
                "comment": "查看报告了解评分依据",
            }
        )

    # 可选周期列表（前端下拉用）
    periods_q = select(func.distinct(AiEvaluationLog.evaluation_period_start)).where(
        *eligible, AiEvaluationLog.evaluation_period_start.isnot(None)
    )
    period_rows = (await db.execute(periods_q)).scalars().all()

    def _as_str(p):
        """ SQLite 走裸 select 时 Date 列可能回成 str（不是 date 对象），
        直接 .isoformat() 会炸（踩过：'str' object has no attribute 'isoformat'）。"""
        if p is None:
            return None
        return p if isinstance(p, str) else p.isoformat()

    return {
        "total": len(keys),
        "page": page,
        "size": size,
        "items": items,
        "periods": sorted([s for s in (_as_str(p) for p in period_rows) if s], reverse=True),
    }


# 未记录生成组织或学员已调动时，只保留个人评分依据。原始来源文本可能含原组织任务名。
_PERSONAL_EVIDENCE = {
    "seconds", "completed", "records", "completion_rate", "practice_count", "practice_average",
    "exam_count", "exam_average", "weak", "mastered_count", "active", "overdue", "version",
    "eligible_days", "weights", "details", "denominator", "grade", "scored_dimensions",
    "sufficiency", "rule", "best", "average", "mode", "transfer_diagnostic",
}


async def get_evaluation_report(
    db: AsyncSession,
    log_id: int,
    org_id: OrgFilter = None,
) -> dict[str, Any]:
    """按报告 id 取**某一份** AI 评价报告的完整内容。

     为什么需要这个函数（原来没有）：
        既有的 `GET /ai/evaluation/my-report` 把用户写死成"当前登录的人"
        （内部调 `get_evaluation_history(db, current_user.id)`），而且只返回 `[0]` 最新一条。
        于是**管理员在排名里点「看报告」拿不到别人的报告、也拿不到指定的那一份**。
        这个方法让管理端能按 id 打开任意一份（受 org_id 限定）。

     `org_id` 不为空时做归属校验：报告的主人必须在 `org_id` 里，
        否则支部书记就能顺着 id 翻别的支部的报告（越权）。
    """
    from app.core.exceptions import NotFoundException  # noqa: PLC0415
    from app.models.ai_log import AiEvaluationLog  # noqa: PLC0415
    #  六维用**共用的推导函数** —— 与小程序报告页同一处定义，两边必然一致。
    from app.services.ai_service import resolve_dimensions  # noqa: PLC0415

    q = (
        select(
            AiEvaluationLog.id,
            AiEvaluationLog.user_id,
            AiEvaluationLog.evaluation_period_start,
            AiEvaluationLog.evaluation_period_end,
            AiEvaluationLog.learning_score,
            AiEvaluationLog.test_score,
            AiEvaluationLog.exam_score,
            AiEvaluationLog.composite_score,
            AiEvaluationLog.comments,
            AiEvaluationLog.suggestions,
            AiEvaluationLog.weak_areas,
            #  查这一列，但**不直接用** —— 交给 resolve_dimensions 统一处理
            #    （新记录用存的值，老记录退回推导，与小程序同源）。
            AiEvaluationLog.evidence, AiEvaluationLog.dimensions,
            AiEvaluationLog.created_at,
            User.real_name.label("real_name"),
            User.org_id,
            Organization.name.label("org_name"),
        )
        .join(User, User.id == AiEvaluationLog.user_id)
        .outerjoin(Organization, Organization.id == User.org_id)
        .where(AiEvaluationLog.id == log_id, AiEvaluationLog.user_id.in_(_learner_ids(org_id)))
    )
    row = (await db.execute(q)).first()
    if row is None:
        raise NotFoundException("这份评价报告不存在或已被删除")

    from app.services.learning_metrics import report_dimensions, report_narrative
    checked, counts = await report_dimensions(db, [row], lambda row: resolve_dimensions(row))
    evidence = row.evidence
    if org_id is not None and evidence and evidence.get("organization_id") != row.org_id:
        evidence = {k: v for k, v in evidence.items() if k in _PERSONAL_EVIDENCE}

    def _d(v):
        if v is None:
            return None
        return v if isinstance(v, str) else v.isoformat()

    return {
        "id": row.id,
        "user_id": row.user_id,
        "real_name": row.real_name or "",
        "org_name": row.org_name or "",
        "period_start": _d(row.evaluation_period_start),
        "period_end": _d(row.evaluation_period_end),
        "composite_score": float(row.composite_score) if row.composite_score is not None else None,
        # AI 写的三个维度分（注意：这是 AI 的主观分，不是客观完成率/平均分；
        # 报告页的雷达图用它们，排名页不用）
        "learning_score": float(row.learning_score) if row.learning_score is not None else None,
        "test_score": checked[row.id].get("知识掌握度"),
        "exam_score": float(row.exam_score) if counts.get(row.id) and row.exam_score is not None else None,
        **report_narrative(row),
        "evidence": evidence,
        "dimensions": checked[row.id],
        "created_at": _d(row.created_at),
    }
