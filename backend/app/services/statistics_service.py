"""Statistics service — dashboards, learning and exam analytics."""

from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import String, case, cast, func, literal, select, text, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.participation import learners as eligible_member, exam_summary
from app.core.sql_compat import sql_if
from app.models.learning_content import LearningContent
from app.models.learning_record import LearningRecord, RecordStatusEnum
from app.models.organization import Organization
from app.models.test_result import TestResult
from app.services.learning_metrics import scored_result
from app.models.test import Test
from app.services.participation import formal_best
from app.models.user import User, UserRoleEnum, UserStatusEnum


# ── Overview ────────────────────────────────────────────────────────────────────


async def get_overview(
    db: AsyncSession,
    org_id: Optional[int] = None,
) -> dict[str, Any]:
    """Return high-level overview statistics, optionally scoped to an org."""
    # Total members
    member_query = select(func.count(User.id)).where(
        eligible_member()
    )
    if org_id is not None:
        member_query = member_query.where(User.org_id == org_id)
    total_members = (await db.execute(member_query)).scalar() or 0

    members = select(User.id).where(eligible_member())
    if org_id is not None:
        members = members.where(User.org_id == org_id)
    # Active learners (with records in last 30 days)
    thirty_days_ago = datetime.now(timezone.utc) - timedelta(days=30)
    active_query = (
        select(func.count(func.distinct(LearningRecord.user_id)))
        .where(LearningRecord.updated_at >= thirty_days_ago, LearningRecord.user_id.in_(members), LearningRecord.duration_seconds > 0)
    )
    if org_id is not None:
        active_query = active_query.where(
            LearningRecord.user_id.in_(
                select(User.id).where(User.org_id == org_id)
            )
        )
    active_learners = (await db.execute(active_query)).scalar() or 0

    # Completion rate (completed / total records)
    comp_query = select(
        func.count(LearningRecord.id).label("total"),
        func.sum(
            sql_if(
                LearningRecord.status == RecordStatusEnum.completed, 1, 0
            )
        ).label("completed"),
    )
    comp_query = comp_query.where(LearningRecord.user_id.in_(members))
    if org_id is not None:
        comp_query = comp_query.where(
            LearningRecord.user_id.in_(
                select(User.id).where(User.org_id == org_id)
            )
        )
    row = (await db.execute(comp_query)).one_or_none()
    total_rec = int(row.total) if row and row.total else 0
    completed_rec = int(row.completed) if row and row.completed else 0
    completion_rate = round((completed_rec / total_rec * 100), 2) if total_rec > 0 else 0.0

    # Total contents
    content_query = select(func.count(LearningContent.id))
    total_contents = (await db.execute(content_query)).scalar() or 0

    # Average study hours per user
    avg_study_query = select(func.coalesce(func.sum(LearningRecord.duration_seconds), 0))
    avg_study_query = avg_study_query.where(LearningRecord.user_id.in_(members))
    if org_id is not None:
        avg_study_query = avg_study_query.where(
            LearningRecord.user_id.in_(
                select(User.id).where(User.org_id == org_id)
            )
        )
    total_study_seconds = (await db.execute(avg_study_query)).scalar() or 0
    avg_study_seconds = round(float(total_study_seconds) / total_members) if total_members else 0
    avg_study_hours = round(float(total_study_seconds) / total_members / 3600, 1) if total_members else 0.0

    scores = await exam_summary(db, TestResult.user_id.in_(members))
    total_exams, avg_test_score, pass_rate = scores["completed_tests"], scores["avg_score"], scores["pass_rate"]

    return {
        "total_users": total_members,
        "active_users": active_learners,
        "total_contents": total_contents,
        "completion_rate": completion_rate,
        "learning_record_count": total_rec,
        "avg_study_hours": avg_study_hours,
        "avg_study_seconds": avg_study_seconds,
        "total_exams": total_exams,
        "avg_score": avg_test_score,
        "pass_rate": pass_rate,
    }


# ── Learning Stats ──────────────────────────────────────────────────────────────


async def get_learning_stats(
    db: AsyncSession,
    org_id: Optional[int] = None,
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


async def _get_daily_active(db: AsyncSession, org_id: Optional[int]) -> list[dict]:
    """Return daily active learner counts for the last 30 days."""
    thirty_days_ago = datetime.now(timezone.utc) - timedelta(days=30)
    members = select(User.id).where(eligible_member())
    if org_id is not None:
        members = members.where(User.org_id == org_id)
    query = (
        select(
            func.date(LearningRecord.updated_at).label("day"),
            func.count(func.distinct(LearningRecord.user_id)).label("count"),
        )
        .where(LearningRecord.updated_at >= thirty_days_ago,
               LearningRecord.user_id.in_(members), LearningRecord.duration_seconds > 0)
        .group_by(text("day"))
        .order_by(text("day"))
    )

    result = await db.execute(query)
    return [{"date": str(row.day), "count": row.count} for row in result]


async def _get_completion_by_org(
    db: AsyncSession, org_id: Optional[int] = None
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
        query = query.where(User.org_id == org_id)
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
    db: AsyncSession, org_id: Optional[int] = None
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
        query = query.where(User.org_id == org_id)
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
    db: AsyncSession, org_id: Optional[int]
) -> list[dict]:
    """Use global views only at global scope; member counts are available by org."""
    if org_id is not None:
        learners = func.count(func.distinct(LearningRecord.user_id)).label("learner_count")
        scoped = (
            select(LearningContent.id.label("content_id"), LearningContent.title, learners)
            .join(LearningRecord, LearningRecord.content_id == LearningContent.id)
            .join(User, User.id == LearningRecord.user_id)
            .where(eligible_member(), User.org_id == org_id, LearningRecord.duration_seconds > 0)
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
        .where(LearningContent.view_count > 0)
        .order_by(LearningContent.view_count.desc())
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


async def _get_test_stats(
    db: AsyncSession, org_id: Optional[int]
) -> list[dict]:
    """按「考试」（Test）分组的统计 —— 这才是「考试统计」页该有的东西。

     为什么必须新增这个函数：
        原来这一页只有 `_get_paper_stats`（按 **ExamPaper 试卷** 分组）。
        **试卷 ≠ 考试**：试卷是题目的集合（"党章应知应会"），考试是一场具体的考试
        （"第五期培训班结业考试"），而且**同一份试卷会被多场考试复用** ——
        按试卷分组会把几场考试的成绩混在一起，用户看到的就不是"考试统计"。

    应考人数的口径（把 assignment 展开成"人"）：
        assignee_type=user → 就是那个人
        assignee_type=org  → 该组织下的**活跃党员**
    练习（test_type=practice）通常没有 assignment，应考为 None，前端显示「—」。

     org_id 限定：支部书记只看本支部党员的参考情况。
    """
    from app.models.exam_paper import ExamPaper  # noqa: PLC0415
    from app.models.test import (  # noqa: PLC0415
        AssigneeTypeEnum,
        Test,
        TestAssignment,
    )

    # 每个考试的「应考党员」集合
    #  支部书记视角（org_id 不为空）时，应考人数也必须限定在本支部 ——
    #    否则他会看到"别的支部有多少人应考"（实测 org=1 时显示的 8/5 就是全校的数）。
    exp_user_rows = (
        select(
            TestAssignment.test_id.label("tid"),
            TestAssignment.assignee_id.label("uid"),
        ).where(TestAssignment.assignee_type == AssigneeTypeEnum.user, TestAssignment.assignee_id.in_(select(User.id).where(eligible_member())))
    )
    exp_org_rows = (
        select(
            TestAssignment.test_id.label("tid"),
            User.id.label("uid"),
        )
        .join(User, User.org_id == TestAssignment.assignee_id)
        .where(
            TestAssignment.assignee_type == AssigneeTypeEnum.org,
            eligible_member(),
        )
    )
    if org_id is not None:
        exp_user_rows = exp_user_rows.where(
            TestAssignment.assignee_id.in_(select(User.id).where(User.org_id == org_id))
        )
        exp_org_rows = exp_org_rows.where(User.org_id == org_id)
    expected_users = union_all(exp_user_rows, exp_org_rows).subquery()
    expected_sub = (
        select(
            expected_users.c.tid,
            func.count(func.distinct(expected_users.c.uid)).label("expected"),
        )
        .group_by(expected_users.c.tid)
        .subquery()
    )

    # 每个考试的实际参考（去重人数 / 平均分 / 通过数）
    #  取每人最好一次，与 _get_pass_rate_by_org 口径一致（不然补考会被算成两个人次）
    best_per_user = (
        select(
            TestResult.test_id,
            TestResult.user_id,
            func.max(100.0 * TestResult.total_score / TestResult.max_score).label("best_score"),
            func.max(sql_if(TestResult.is_passed == True, 1, 0)).label("passed_flag"),  # noqa: E712
        )
        .where(*scored_result(), TestResult.user_id.in_(select(User.id).where(eligible_member())))
        .group_by(TestResult.test_id, TestResult.user_id)
    )
    if org_id is not None:
        best_per_user = best_per_user.where(
            TestResult.user_id.in_(select(User.id).where(User.org_id == org_id))
        )
    best_sub = best_per_user.subquery()
    actual_sub = (
        select(
            best_sub.c.test_id,
            func.count().label("participants"),
            func.avg(best_sub.c.best_score).label("avg_score"),
            func.sum(best_sub.c.passed_flag).label("passed"),
        )
        .group_by(best_sub.c.test_id)
        .subquery()
    )

    q = (
        select(
            Test.id.label("test_id"),
            Test.title.label("title"),
            Test.test_type.label("test_type"),
            Test.status.label("status"),
            Test.created_at.label("created_at"),
            ExamPaper.title.label("paper_title"),
            expected_sub.c.expected,
            actual_sub.c.participants,
            actual_sub.c.avg_score,
            actual_sub.c.passed,
        )
        .outerjoin(ExamPaper, ExamPaper.id == Test.paper_id)
        .outerjoin(expected_sub, expected_sub.c.tid == Test.id)
        .outerjoin(actual_sub, actual_sub.c.test_id == Test.id)
        .order_by(Test.created_at.desc())
    )

    rows = (await db.execute(q)).all()

    items = []
    for r in rows:
        participants = int(r.participants or 0)
        passed = int(r.passed or 0)
        ttype = r.test_type.value if hasattr(r.test_type, "value") else str(r.test_type)
        items.append(
            {
                "test_id": r.test_id,
                "title": r.title,
                # practice / exam —— 前端据此显示「自主练习 / 正式考试」
                "test_type": ttype,
                "status": r.status.value if hasattr(r.status, "value") else str(r.status),
                "paper_title": r.paper_title or "—",
                "created_at": r.created_at.isoformat() if r.created_at else None,
                # None = 没有 assignment（练习），前端显示「—」
                "expected": int(r.expected) if r.expected is not None else None,
                "participants": participants,
                "avg_score": round(float(r.avg_score), 1) if r.avg_score is not None else None,
                #  练习**不适用通过率** —— 它只记分数（is_passed 恒为 NULL）。
                #    这里返回 None，前端显示「不适用」，而不是骗人的 0% / 100%。
                "pass_rate": (
                    round(passed / participants * 100, 1)
                    if participants > 0 and ttype != "practice"
                    else None
                ),
            }
        )
    return items


async def get_exam_stats(
    db: AsyncSession,
    org_id: Optional[int] = None,
) -> dict[str, Any]:
    """Return detailed exam statistics."""
    return {
        "score_distribution": await _get_score_distribution(db, org_id),
        #  必须传 org_id —— 否则支部书记能读到全部支部的通过率（越权）。
        "pass_rate_by_org": await _get_pass_rate_by_org(db, org_id),
        "score_trend": await _get_score_trend(db, org_id),
        # ★ 主角：按**考试**（Test）分组 —— 页面叫「考试统计」，就该统计考试。
        "test_stats": await _get_test_stats(db, org_id),
        # 次级：按**试卷**（ExamPaper）分组 —— 一份试卷可能被多场考试复用。
        "paper_stats": await _get_paper_stats(db, org_id),
    }


async def _get_score_distribution(
    db: AsyncSession, org_id: Optional[int]
) -> list[dict]:
    """Return score distribution — one count per user (average of their test scores)."""
    members = select(User.id).where(eligible_member())
    if org_id is not None:
        members = members.where(User.org_id == org_id)
    best = formal_best(TestResult.user_id.in_(members))
    avg_per_user = select(best.c.user_id, func.avg(best.c.score).label("avg_score")).group_by(best.c.user_id)
    user_sub = avg_per_user.subquery()

    query = (
        select(
            func.count().label("count"),
            func.avg(user_sub.c.avg_score).label("avg_score"),
            case(
                (user_sub.c.avg_score < 60, "0-59"),
                (user_sub.c.avg_score < 70, "60-69"),
                (user_sub.c.avg_score < 80, "70-79"),
                (user_sub.c.avg_score < 90, "80-89"),
                else_="90-100",
            ).label("range"),
        )
        .group_by(text("`range`"))
    )

    result = await db.execute(query)
    return [
        {"range": row.range, "count": row.count, "avg_score": round(float(row.avg_score or 0), 2)}
        for row in result
    ]


async def _get_pass_rate_by_org(
    db: AsyncSession, org_id: Optional[int] = None
) -> list[dict]:
    """Return pass rate grouped by organization — best attempt per user per test.

     `org_id` 同 `_get_completion_by_org`：不传就会泄露其他支部的通过率。
    """
    # Subquery: best is_passed per user per test (True if any attempt passed)
    best_pass_sub = (
        select(
            TestResult.user_id,
            TestResult.test_id,
            func.max(sql_if(TestResult.is_passed == True, 1, 0)).label("passed_flag"),  # noqa: E712
        )
        .join(Test, Test.id == TestResult.test_id)
        .where(Test.test_type == "formal_exam", *scored_result(), TestResult.is_passed.isnot(None), TestResult.user_id.in_(select(User.id).where(eligible_member())))
        .group_by(TestResult.user_id, TestResult.test_id)
    ).subquery()

    query = (
        select(
            Organization.id.label("org_id"),
            Organization.name.label("org_name"),
            func.count().label("total"),
            func.sum(best_pass_sub.c.passed_flag).label("passed"),
        )
        .join(User, User.id == best_pass_sub.c.user_id)
        .join(Organization, Organization.id == User.org_id)
    )
    if org_id is not None:
        query = query.where(User.org_id == org_id)
    query = query.group_by(Organization.id, Organization.name).order_by(
        Organization.sort_order, Organization.id
    )

    result = await db.execute(query)
    return [
        {
            "org_id": row.org_id,
            "org_name": row.org_name,
            "total": int(row.total),
            "passed": int(row.passed or 0),
            "rate": round(
                (int(row.passed or 0) / int(row.total) * 100), 2
            )
            if int(row.total) > 0
            else 0.0,
        }
        for row in result
    ]


async def _get_score_trend(
    db: AsyncSession, org_id: Optional[int]
) -> list[dict]:
    """Return average score trend over time grouped by month."""
    query = (
        select(
            func.date(TestResult.submit_time).label("day"),
            func.avg(100.0 * TestResult.total_score / TestResult.max_score).label("avg_score"),
        )
        .join(Test, Test.id == TestResult.test_id)
        .where(
            Test.test_type == "formal_exam", *scored_result(), TestResult.user_id.in_(select(User.id).where(eligible_member())),
            TestResult.submit_time.isnot(None),
        )
    )
    if org_id is not None:
        query = query.where(
            TestResult.user_id.in_(
                select(User.id).where(User.org_id == org_id)
            )
        )
    query = query.group_by(text("day")).order_by(text("day"))

    result = await db.execute(query)
    # Group by month and average
    month_data: dict[str, list[float]] = {}
    for row in result:
        month = str(row.day)[:7]
        if month not in month_data:
            month_data[month] = []
        month_data[month].append(float(row.avg_score))

    return [
        {"month": m, "score": round(sum(scores) / len(scores), 1)}
        for m, scores in sorted(month_data.items())
    ]


async def _get_paper_stats(
    db: AsyncSession, org_id: Optional[int]
) -> list[dict]:
    """Return per-paper statistics — unique users, best score per user per test."""
    from app.models.exam_paper import ExamPaper
    from app.models.test import Test

    # Subquery: best score per user per test, joined with paper
    best_per_test = (
        select(
            Test.paper_id,
            TestResult.user_id,
            func.max(100.0 * TestResult.total_score / TestResult.max_score).label("best_score"),
            func.max(sql_if(TestResult.is_passed == True, 1, 0)).label("passed_flag"),  # noqa: E712
        )
        .join(Test, Test.id == TestResult.test_id)
        .where(Test.test_type == "formal_exam", *scored_result(), TestResult.user_id.in_(select(User.id).where(eligible_member())))
        .group_by(Test.paper_id, TestResult.user_id)
    )
    if org_id is not None:
        best_per_test = best_per_test.where(
            TestResult.user_id.in_(
                select(User.id).where(User.org_id == org_id)
            )
        )
    best_sub = best_per_test.subquery()

    query = (
        select(
            ExamPaper.id.label("paper_id"),
            ExamPaper.title.label("paper_title"),
            func.count().label("participant_count"),
            func.avg(best_sub.c.best_score).label("avg_score"),
            func.sum(best_sub.c.passed_flag).label("passed_count"),
        )
        .join(best_sub, best_sub.c.paper_id == ExamPaper.id)
        .group_by(ExamPaper.id, ExamPaper.title)
    )

    result = await db.execute(query)
    papers = []
    for row in result:
        total = int(row.participant_count)
        passed = int(row.passed_count or 0)
        papers.append({
            "name": row.paper_title,
            "avg_score": round(float(row.avg_score or 0), 1),
            "pass_rate": round((passed / total * 100), 1) if total > 0 else 0.0,
            "participants": total,
        })
    return papers


# ── Export ──────────────────────────────────────────────────────────────────────


async def export_report(
    db: AsyncSession,
    org_id: Optional[int] = None,
) -> bytes:
    """Generate an Excel report with all statistics."""
    import io as std_io

    import openpyxl
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

    overview = await get_overview(db, org_id)
    learning = await get_learning_stats(db, org_id)
    exams = await get_exam_stats(db, org_id)

    wb = openpyxl.Workbook()

    # ── Styles ──
    header_font = Font(name="微软雅黑", bold=True, size=12)
    header_fill = PatternFill(start_color="C41E2B", end_color="C41E2B", fill_type="solid")
    header_font_white = Font(name="微软雅黑", bold=True, size=12, color="FFFFFF")
    body_font = Font(name="微软雅黑", size=11)
    thin_border = Border(
        left=Side(style="thin"), right=Side(style="thin"),
        top=Side(style="thin"), bottom=Side(style="thin"),
    )
    center_align = Alignment(horizontal="center", vertical="center")

    def style_header(ws, row, cols):
        for c in range(1, cols + 1):
            cell = ws.cell(row=row, column=c)
            cell.font = header_font_white
            cell.fill = header_fill
            cell.alignment = center_align
            cell.border = thin_border

    def style_body(ws, row, cols):
        for c in range(1, cols + 1):
            cell = ws.cell(row=row, column=c)
            cell.font = body_font
            cell.alignment = center_align
            cell.border = thin_border

    # ── Sheet 1: Overview ──
    ws1 = wb.active
    ws1.title = "概览"
    ws1.merge_cells("A1:B1")
    title_cell = ws1.cell(row=1, column=1, value="综合数据概览")
    title_cell.font = Font(name="微软雅黑", bold=True, size=14)
    title_cell.alignment = center_align

    overview_rows = [
        ("学员总数", overview.get("total_users", 0)),
        ("活跃用户", overview.get("active_users", 0)),
        ("学习内容数", overview.get("total_contents", 0)),
        ("完成率", f'{overview["completion_rate"]}%' if overview["learning_record_count"] else "暂无学习记录"),
        ("平均学习时长", f'{overview["avg_study_seconds"]} 秒' if overview["learning_record_count"] else "暂无学习记录"),
        ("考试总次数", overview.get("total_exams", 0)),
        ("平均成绩", f'{overview["avg_score"]}分' if overview.get("avg_score") is not None else "暂无考试数据"),
        ("通过率", f'{overview["pass_rate"]}%' if overview.get("pass_rate") is not None else "暂无数据"),
    ]
    for i, (label, val) in enumerate(overview_rows, start=3):
        ws1.cell(row=i, column=1, value=label)
        ws1.cell(row=i, column=2, value=val)
        style_body(ws1, i, 2)
    ws1.column_dimensions["A"].width = 20
    ws1.column_dimensions["B"].width = 18

    # ── Sheet 2: Learning ──
    ws2 = wb.create_sheet("学习统计")
    # Completion by org
    ws2.cell(row=1, column=1, value="各组织完成率").font = header_font
    headers = ["组织", "完成数", "总数", "完成率"]
    for c, h in enumerate(headers, 1):
        ws2.cell(row=2, column=c, value=h)
    style_header(ws2, 2, len(headers))
    for i, item in enumerate(learning.get("completion_by_org", []), start=3):
        ws2.cell(row=i, column=1, value=item.get("org_name", ""))
        ws2.cell(row=i, column=2, value=item.get("completed", 0))
        ws2.cell(row=i, column=3, value=item.get("total", 0))
        ws2.cell(row=i, column=4, value=f'{item.get("rate", 0)}%')
        style_body(ws2, i, len(headers))

    # Content ranking
    start = 3 + len(learning.get("completion_by_org", [])) + 2
    ws2.cell(row=start, column=1, value="内容热度排名").font = header_font
    ch = ["排名", "内容标题", "学习人数" if org_id is not None else "浏览量"]
    start += 1
    for c, h in enumerate(ch, 1):
        ws2.cell(row=start, column=c, value=h)
    style_header(ws2, start, len(ch))
    for i, item in enumerate(learning.get("top_contents", []), start=start + 1):
        ws2.cell(row=i, column=1, value=i - start)
        ws2.cell(row=i, column=2, value=item.get("title", ""))
        ws2.cell(row=i, column=3, value=item.get("learner_count", 0) if org_id is not None else item.get("view_count", 0))
        style_body(ws2, i, len(ch))
    ws2.column_dimensions["A"].width = 18
    ws2.column_dimensions["B"].width = 50
    ws2.column_dimensions["C"].width = 15
    ws2.column_dimensions["D"].width = 15

    # ── Sheet 3: Exams ──
    ws3 = wb.create_sheet("考试统计")
    # Paper stats
    ws3.cell(row=1, column=1, value="试卷统计").font = header_font
    ph = ["试卷名称", "平均分", "通过率", "参与人数"]
    for c, h in enumerate(ph, 1):
        ws3.cell(row=2, column=c, value=h)
    style_header(ws3, 2, len(ph))
    for i, item in enumerate(exams.get("paper_stats", []), start=3):
        ws3.cell(row=i, column=1, value=item.get("name", ""))
        ws3.cell(row=i, column=2, value=item.get("avg_score", 0))
        ws3.cell(row=i, column=3, value=f'{item.get("pass_rate", 0)}%')
        ws3.cell(row=i, column=4, value=item.get("participants", 0))
        style_body(ws3, i, len(ph))

    # Score distribution
    start = 3 + len(exams.get("paper_stats", [])) + 2
    ws3.cell(row=start, column=1, value="成绩分布").font = header_font
    sh = ["分数段", "人数", "平均分"]
    start += 1
    for c, h in enumerate(sh, 1):
        ws3.cell(row=start, column=c, value=h)
    style_header(ws3, start, len(sh))
    for i, item in enumerate(exams.get("score_distribution", []), start=start + 1):
        ws3.cell(row=i, column=1, value=item.get("range", ""))
        ws3.cell(row=i, column=2, value=item.get("count", 0))
        ws3.cell(row=i, column=3, value=item.get("avg_score", 0))
        style_body(ws3, i, len(sh))
    ws3.column_dimensions["A"].width = 25
    ws3.column_dimensions["B"].width = 15
    ws3.column_dimensions["C"].width = 15
    ws3.column_dimensions["D"].width = 15

    output = std_io.BytesIO()
    wb.save(output)
    output.seek(0)
    return output.getvalue()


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


def _user_ids_scoped(org_id: Optional[int]):
    """给定 org_id 时返回"该组织下的用户 id"子查询；否则 None（= 不限定）。

    抽出来是为了让每个查询都用同一套限定方式，避免某处写漏。
    """
    if org_id is None:
        return None
    return select(User.id).where(User.org_id == org_id)


# ── ① 资源与题库概览 ────────────────────────────────────────────────────────────


async def get_resource_overview(
    db: AsyncSession,
    org_id: Optional[int] = None,
) -> dict[str, Any]:
    """建设概览：有多少内容、多少题、多少试卷/任务/组织/党员。

    全部是 count，没有口径争议。
     内容与题库是**全局资产**（不属于某个支部），所以这几项**不随 org_id 变**；
       但"党员数""学习任务数"是组织相关的，会随 org_id 变。
    """
    from app.models.exam_paper import ExamPaper  # noqa: PLC0415
    from app.models.learning_task import LearningTask  # noqa: PLC0415
    from app.models.question import Question  # noqa: PLC0415

    # 内容：按类型
    content_rows = (
        await db.execute(
            select(LearningContent.content_type, func.count(LearningContent.id)).group_by(
                LearningContent.content_type
            )
        )
    ).all()
    content_by_type = {str(r[0].value if hasattr(r[0], "value") else r[0]): int(r[1]) for r in content_rows}
    content_total = sum(content_by_type.values())

    public_count = (
        await db.execute(
            select(func.count(LearningContent.id)).where(LearningContent.is_public == True)  # noqa: E712
        )
    ).scalar() or 0

    # 题目：按题型
    question_rows = (
        await db.execute(
            select(Question.question_type, func.count(Question.id)).group_by(Question.question_type)
        )
    ).all()
    question_by_type = {str(r[0].value if hasattr(r[0], "value") else r[0]): int(r[1]) for r in question_rows}
    question_total = sum(question_by_type.values())

    paper_total = (await db.execute(select(func.count(ExamPaper.id)))).scalar() or 0

    # 任务：可选按组织限定（任务本身挂组织）
    task_q = select(func.count(LearningTask.id))
    if org_id is not None:
        task_q = task_q.where(LearningTask.org_id == org_id)
    task_total = (await db.execute(task_q)).scalar() or 0

    org_q = select(func.count(Organization.id))
    if org_id is not None:
        org_q = org_q.where(Organization.id == org_id)
    org_total = (await db.execute(org_q)).scalar() or 0

    member_q = select(func.count(User.id)).where(eligible_member())
    if org_id is not None:
        member_q = member_q.where(User.org_id == org_id)
    member_total = (await db.execute(member_q)).scalar() or 0

    # 内容分类 Top 5（按内容数）
    from app.models.learning_content import ContentCategory  # noqa: PLC0415

    cat_rows = (
        await db.execute(
            select(ContentCategory.name, func.count(LearningContent.id))
            .join(LearningContent, LearningContent.category_id == ContentCategory.id)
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
        "paper_total": int(paper_total),
        "task_total": int(task_total),
        "org_total": int(org_total),
        "member_total": int(member_total),
        "top_categories": [{"name": r[0], "count": int(r[1])} for r in cat_rows],
    }


# ── ② 学员学习情况 ──────────────────────────────────────────────────────────────


async def get_student_learning(
    db: AsyncSession,
    org_id: Optional[int] = None,
    page: int = 1,
    size: int = 20,
) -> dict[str, Any]:
    """每个党员一行：学习时长、已学/应交、完成率、最近学习时间、近七天走势。

    **完成率的分母 = 该党员所在支部的学习任务里的内容数**（用户确认过的口径）。
     分母口径必须在响应里回传（`required_count`），否则用户看不出 92% 是怎么来的。
    """
    from app.models.learning_task import LearningTask, TaskContentItem  # noqa: PLC0415

    # 每个组织的"应交内容数" = 该组织所有学习任务里去重后的内容数
    required_sub = (
        select(
            LearningTask.org_id.label("org_id"),
            func.count(func.distinct(TaskContentItem.content_id)).label("required"),
        )
        .join(TaskContentItem, TaskContentItem.task_id == LearningTask.id)
        .group_by(LearningTask.org_id)
    ).subquery()

    # 该用户所在组织的「应交内容 id」集合（相关子查询，跟着 User.org_id 走）
    required_ids_for_user_org = (
        select(TaskContentItem.content_id)
        .join(LearningTask, LearningTask.id == TaskContentItem.task_id)
        .where(LearningTask.org_id == User.org_id)
        .scalar_subquery()
    )

    agg = (
        select(
            User.id.label("user_id"),
            User.real_name.label("real_name"),
            Organization.name.label("org_name"),
            #  org_id 必须 select 出来 —— 下面拿 sub.c.org_id 去 join「应交内容数」。
            #    只在 group_by 里写 User.org_id 不够：那样 sub 里没有这一列，
            #    会报 AttributeError: org_id（踩过一次，表现为页面"暂无数据"）。
            User.org_id.label("org_id"),
            func.coalesce(func.sum(LearningRecord.duration_seconds), 0).label("duration"),
            func.count(func.distinct(LearningRecord.content_id)).label("learned"),
            #  分子与分母**必须是同一个口径**。
            #    原来分子算的是"全部已完成记录数"，分母是"任务内容数" ——
            #    用户学完任务外的公共内容时，分子会超过分母，
            #    实测出现过 rate=108.3%（完成率超过 100%，一眼就是错的）。
            #    所以分子只数**属于本组织学习任务**的已完成内容。
            func.count(
                func.distinct(
                    case(
                        (
                            (LearningRecord.status == RecordStatusEnum.completed)
                            & (LearningRecord.content_id.in_(required_ids_for_user_org)),
                            LearningRecord.content_id,
                        ),
                        else_=None,
                    )
                )
            ).label("completed"),
            func.max(LearningRecord.updated_at).label("last_at"),
        )
        .select_from(User)
        .outerjoin(Organization, Organization.id == User.org_id)
        .outerjoin(LearningRecord, LearningRecord.user_id == User.id)
        .where(eligible_member())
        .group_by(User.id, User.real_name, Organization.name, User.org_id)
    )
    if org_id is not None:
        agg = agg.where(User.org_id == org_id)

    sub = agg.subquery()
    rows = (
        await db.execute(
            select(sub, required_sub.c.required)
            .outerjoin(required_sub, required_sub.c.org_id == sub.c.org_id)
            .order_by(sub.c.duration.desc())
            .offset(max(0, (page - 1) * size))
            .limit(size)
        )
    ).all()

    total_q = select(func.count(User.id)).where(eligible_member())
    if org_id is not None:
        total_q = total_q.where(User.org_id == org_id)
    total = (await db.execute(total_q)).scalar() or 0

    items = []
    for r in rows:
        required = int(r.required or 0)
        completed = int(r.completed or 0)
        items.append(
            {
                "user_id": r.user_id,
                "real_name": r.real_name,
                "org_name": r.org_name or "",
                "duration_seconds": int(r.duration or 0),
                "duration_minutes": round(float(r.duration or 0) / 60, 1),
                "learned_count": int(r.learned or 0),
                # 分母口径回传，前端显示「已学 / 应交」
                "required_count": required,
                "completed_count": completed,
                "rate": round(completed / required * 100, 1) if required > 0 else 0.0,
                "last_learned_at": r.last_at.isoformat() if r.last_at else None,
            }
        )
    return {"total": int(total), "page": page, "size": size, "items": items}


# ── ③ 资源学习情况 ──────────────────────────────────────────────────────────────


async def get_content_learning(
    db: AsyncSession,
    org_id: Optional[int] = None,
    page: int = 1,
    size: int = 20,
) -> dict[str, Any]:
    """每份学习资源一行：学习人数、学习人次、完成率、发布时间、是否必学。

     **没有"下载人数"** —— 我们全站没有"下载"这个动作（内容是在线看的），
       不做假字段。用户已确认这一列去掉。
    """
    from app.models.learning_task import TaskContentItem  # noqa: PLC0415

    # 是否必学 = 该内容是否挂在**任意**学习任务里
    required_contents = select(func.distinct(TaskContentItem.content_id)).scalar_subquery()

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
    if org_id is not None:
        #  明细层同样要限定 —— 只统计本支部党员的学习行为
        agg = agg.where(LearningRecord.user_id.in_(_user_ids_scoped(org_id)))

    sub = agg.subquery()
    rows = (
        await db.execute(
            select(sub, LearningContent.id.in_(required_contents).label("is_required"))
            .select_from(sub)
            .join(LearningContent, LearningContent.id == sub.c.content_id)
            .order_by(sub.c.visits.desc())
            .offset(max(0, (page - 1) * size))
            .limit(size)
        )
    ).all()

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
    return {"page": page, "size": size, "items": items}


# ── ④ AI 使用统计 ──────────────────────────────────────────────────────────────


async def get_ai_stats(
    db: AsyncSession,
    org_id: Optional[int] = None,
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

    since = datetime.now(timezone.utc) - timedelta(days=days)
    scoped_users = _user_ids_scoped(org_id)

    def _scope(q, col):
        return q.where(col.in_(scoped_users)) if scoped_users is not None else q

    # 各入口用量
    chat_rows = (
        await db.execute(
            _scope(
                select(AiChatLog.source, func.count(AiChatLog.id))
                .where(AiChatLog.created_at >= since)
                .group_by(AiChatLog.source),
                AiChatLog.user_id,
            )
        )
    ).all()
    chat_by_source = {
        str(r[0].value if hasattr(r[0], "value") else r[0]): int(r[1]) for r in chat_rows
    }

    nl_total = (
        await db.execute(
            _scope(
                select(func.count(AiNlQueryLog.id)).where(AiNlQueryLog.created_at >= since),
                AiNlQueryLog.user_id,
            )
        )
    ).scalar() or 0
    eval_total = (
        await db.execute(
            _scope(
                select(func.count(AiEvaluationLog.id)).where(AiEvaluationLog.created_at >= since),
                AiEvaluationLog.user_id,
            )
        )
    ).scalar() or 0
    rec_total = (
        await db.execute(
            _scope(
                select(func.count(AiRecommendationLog.id)).where(
                    AiRecommendationLog.created_at >= since
                ),
                AiRecommendationLog.user_id,
            )
        )
    ).scalar() or 0

    by_source = [
        {"key": "assistant", "label": "标准版 AI 助手", "count": chat_by_source.get("assistant", 0)},
        {"key": "care", "label": "关怀版 AI 助手", "count": chat_by_source.get("care", 0)},
        {"key": "tutor", "label": "AI 助教答疑", "count": chat_by_source.get("tutor", 0)},
        {"key": "nl_query", "label": "AI 问数", "count": int(nl_total)},
        {"key": "evaluation", "label": "AI 综合评价报告", "count": int(eval_total)},
        {"key": "recommendation", "label": "AI 个性化推荐", "count": int(rec_total)},
    ]
    total = sum(x["count"] for x in by_source)

    # 成功率 / 平均耗时（只有对话与问数有这两个字段）
    ok_chat = (
        await db.execute(
            _scope(
                select(func.count(AiChatLog.id)).where(
                    AiChatLog.created_at >= since, AiChatLog.is_success == True  # noqa: E712
                ),
                AiChatLog.user_id,
            )
        )
    ).scalar() or 0
    ok_nl = (
        await db.execute(
            _scope(
                select(func.count(AiNlQueryLog.id)).where(
                    AiNlQueryLog.created_at >= since, AiNlQueryLog.is_success == True  # noqa: E712
                ),
                AiNlQueryLog.user_id,
            )
        )
    ).scalar() or 0
    total_chat = sum(chat_by_source.values())
    denom = total_chat + int(nl_total)
    success_rate = round((int(ok_chat) + int(ok_nl)) / denom * 100, 1) if denom > 0 else 0.0

    # 用过的党员（去重）——  必须跨**四张表**取，只算对话表会恒为 0
    # （实测：对话 0 次、推荐 495 次，只查对话表就显示"0 人用过 AI"）。
    user_union = union_all(
        select(AiChatLog.user_id).where(AiChatLog.created_at >= since),
        select(AiNlQueryLog.user_id).where(AiNlQueryLog.created_at >= since),
        select(AiEvaluationLog.user_id).where(AiEvaluationLog.created_at >= since),
        select(AiRecommendationLog.user_id).where(AiRecommendationLog.created_at >= since),
    ).subquery()
    users_q = select(func.count(func.distinct(user_union.c.user_id)))
    if scoped_users is not None:
        users_q = users_q.where(user_union.c.user_id.in_(scoped_users))
    #  **排除管理员**（用户定的）：「使用过 AI 的党员」是**覆盖率**指标，
    #    把管理员算进去会让"党员 AI 使用率"虚高（那 500 多次里很多是运维测试）。
    #    注意「调用总次数」(total) **不排除** —— 它回答的是"系统被用了多少次"，
    #    是**负载**指标，该是多少就是多少。两个指标口径不同，不能硬凑成一样。
    users_q = users_q.where(
        user_union.c.user_id.in_(
            select(User.id).where(
                User.role.in_([UserRoleEnum.member, UserRoleEnum.branch_secretary])
            )
        )
    )
    ai_users = (await db.execute(users_q)).scalar() or 0

    # 按角色分组（党员 / 支部书记 / 管理员单独一档，方便前端"管理员不混入"地展示）
    role_union = union_all(
        select(AiChatLog.user_id.label("uid")).where(AiChatLog.created_at >= since),
        select(AiNlQueryLog.user_id.label("uid")).where(AiNlQueryLog.created_at >= since),
        select(AiEvaluationLog.user_id.label("uid")).where(AiEvaluationLog.created_at >= since),
        select(AiRecommendationLog.user_id.label("uid")).where(
            AiRecommendationLog.created_at >= since
        ),
    ).subquery()
    role_q = (
        select(
            User.role.label("role"),
            func.count().label("calls"),
            func.count(func.distinct(role_union.c.uid)).label("users"),
        )
        .join(User, User.id == role_union.c.uid)
        .group_by(User.role)
    )
    if scoped_users is not None:
        role_q = role_q.where(role_union.c.uid.in_(scoped_users))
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

    # 平均响应：只有「对话」和「问数」两张表有 elapsed_ms，其余没有这个字段。
    #  原来只取对话表 —— 对话为 0 时就显示 0ms（实测就是这样）。
    ms_union = union_all(
        select(AiChatLog.elapsed_ms.label("ms")).where(
            AiChatLog.created_at >= since, AiChatLog.elapsed_ms > 0
        ),
        select(AiNlQueryLog.elapsed_ms.label("ms")).where(
            AiNlQueryLog.created_at >= since, AiNlQueryLog.elapsed_ms > 0
        ),
    ).subquery()
    avg_ms = (await db.execute(select(func.avg(ms_union.c.ms)))).scalar()

    # 趋势（按天）——  必须跨四张表 UNION。
    # 原来只查 ai_chat_logs，而对话记录为 0 时**整张图画不出来**（用户看到的空白）。
    # 「各入口使用量」查的是四张表、趋势图只查一张 —— 同一个接口两处口径不一致，是 bug。
    trend_union = union_all(
        select(func.date(AiChatLog.created_at).label("day"), AiChatLog.user_id.label("uid")).where(
            AiChatLog.created_at >= since
        ),
        select(func.date(AiNlQueryLog.created_at).label("day"), AiNlQueryLog.user_id.label("uid")).where(
            AiNlQueryLog.created_at >= since
        ),
        select(
            func.date(AiEvaluationLog.created_at).label("day"), AiEvaluationLog.user_id.label("uid")
        ).where(AiEvaluationLog.created_at >= since),
        select(
            func.date(AiRecommendationLog.created_at).label("day"),
            AiRecommendationLog.user_id.label("uid"),
        ).where(AiRecommendationLog.created_at >= since),
    ).subquery()

    trend_q = (
        select(trend_union.c.day, func.count().label("n"))
        .group_by(trend_union.c.day)
        .order_by(trend_union.c.day)
    )
    if scoped_users is not None:
        trend_q = trend_q.where(trend_union.c.uid.in_(scoped_users))
    trend_rows = (await db.execute(trend_q)).all()

    # 按「入口 × 天」的矩阵 —— 前端据此画多条不同颜色的线（用户要求）。
    #  六个入口来自四张表，这里给每张表打一个固定的 source key，
    #    前端按 key 固定配色，不能靠数组顺序（否则加减一个入口颜色就全串了）。
    src_union = union_all(
        select(
            func.date(AiChatLog.created_at).label("day"),
            AiChatLog.user_id.label("uid"),
            #  必须 cast 成字符串再和下面的字面量 UNION ——
            #    `AiChatLog.source` 是 SAEnum，直接放进来会让 UNION 的 src 列
            #    继承枚举类型，遇到 literal("nl_query") 就报 KeyError: 'nl_query'。
            cast(func.coalesce(AiChatLog.source, "assistant"), String).label("src"),
        ).where(AiChatLog.created_at >= since),
        select(
            func.date(AiNlQueryLog.created_at).label("day"),
            AiNlQueryLog.user_id.label("uid"),
            literal("nl_query").label("src"),
        ).where(AiNlQueryLog.created_at >= since),
        select(
            func.date(AiEvaluationLog.created_at).label("day"),
            AiEvaluationLog.user_id.label("uid"),
            literal("evaluation").label("src"),
        ).where(AiEvaluationLog.created_at >= since),
        select(
            func.date(AiRecommendationLog.created_at).label("day"),
            AiRecommendationLog.user_id.label("uid"),
            literal("recommendation").label("src"),
        ).where(AiRecommendationLog.created_at >= since),
    ).subquery()
    src_q = (
        select(
            src_union.c.day,
            src_union.c.src,
            func.count().label("n"),
        )
        .group_by(src_union.c.day, src_union.c.src)
        .order_by(src_union.c.day)
    )
    if scoped_users is not None:
        src_q = src_q.where(src_union.c.uid.in_(scoped_users))
    src_rows = (await db.execute(src_q)).all()

    # 整理成 {"days": [...], "by_source": {src: [逐日次数]}} —— 前端直接喂给 echarts
    all_days = sorted({str(r.day) for r in trend_rows})
    day_index = {d: i for i, d in enumerate(all_days)}
    series: dict[str, list[int]] = {}
    for r in src_rows:
        key = str(r.src.value if hasattr(r.src, "value") else r.src)
        if key not in series:
            series[key] = [0] * len(all_days)
        series[key][day_index[str(r.day)]] = int(r.n)

    return {
        "days": days,
        "total": total,
        "ai_users": int(ai_users),
        "success_rate": success_rate,
        "avg_elapsed_ms": int(avg_ms or 0),
        "by_source": by_source,
        # 按角色分（管理员单独一档、标 is_learner=False，前端置灰不混入使用率）
        "by_role": by_role,
        # 按「入口 × 天」的矩阵 —— 前端据此画多条不同颜色的线
        "trend_days": all_days,
        "trend_by_source": series,
        "trend": [{"date": str(r.day), "count": int(r.n)} for r in trend_rows],
    }


# ── ⑤ 党员综合评价排名 ─────────────────────────────────────────────────────────


async def get_evaluation_ranking(
    db: AsyncSession,
    org_id: Optional[int] = None,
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

     `org_id` 必须限定 —— 支部书记只能看本支部党员的排名。
    """
    from app.models.ai_log import AiEvaluationLog  # noqa: PLC0415

    # 只统计党员与支部书记（排除两种管理员）
    #  枚举值见 app/models/user.py：member / branch_secretary / admin / super_admin。
    #    是 `member` 不是 `party_member` —— 写错会一个都匹配不上、排名直接空掉。
    learner_roles = [UserRoleEnum.member, UserRoleEnum.branch_secretary]

    agg = (
        select(
            AiEvaluationLog.user_id.label("user_id"),
            User.real_name.label("real_name"),
            Organization.name.label("org_name"),
            func.avg(AiEvaluationLog.composite_score).label("avg_score"),
            func.count(AiEvaluationLog.id).label("report_count"),
            func.max(AiEvaluationLog.created_at).label("last_at"),
            func.max(AiEvaluationLog.comments).label("latest_comment"),
        )
        .join(User, User.id == AiEvaluationLog.user_id)
        .outerjoin(Organization, Organization.id == User.org_id)
        .where(
            AiEvaluationLog.composite_score.isnot(None),
            User.role.in_(learner_roles), User.status == "active",
        )
        .group_by(AiEvaluationLog.user_id, User.real_name, Organization.name)
        .order_by(func.avg(AiEvaluationLog.composite_score).desc())
    )
    if period_start:
        agg = agg.where(AiEvaluationLog.evaluation_period_start == period_start)
    if org_id is not None:
        agg = agg.where(User.org_id == org_id)

    if latest:
        ranked = select(AiEvaluationLog.id.label("id"), func.row_number().over(
            partition_by=AiEvaluationLog.user_id,
            order_by=(AiEvaluationLog.created_at.desc(), AiEvaluationLog.id.desc())).label("rn")
        ).where(AiEvaluationLog.composite_score.isnot(None))
        if period_start:
            ranked = ranked.where(AiEvaluationLog.evaluation_period_start == period_start)
        ranked = ranked.subquery()
        agg = agg.where(AiEvaluationLog.id.in_(select(ranked.c.id).where(ranked.c.rn == 1)))
    # 仅同起止日期、同权重及同有效维度的样本可互相排名。历史均值仍供查阅。
    from app.services.participation import scoring_basis
    candidates = select(AiEvaluationLog.user_id, AiEvaluationLog.evaluation_period_start,
                        AiEvaluationLog.evaluation_period_end, AiEvaluationLog.evidence,
                        AiEvaluationLog.composite_score).join(User, User.id == AiEvaluationLog.user_id).where(
                            eligible_member(), AiEvaluationLog.composite_score.isnot(None))
    if org_id is not None:
        candidates = candidates.where(User.org_id == org_id)
    if period_start:
        candidates = candidates.where(AiEvaluationLog.evaluation_period_start == period_start)
    groups, keys = {}, {}
    for uid, start, end, evidence, value in await db.execute(candidates.order_by(
            AiEvaluationLog.created_at.desc(), AiEvaluationLog.id.desc())):
        if latest and uid in keys:
            continue
        basis = scoring_basis(evidence or {})
        key = (start, end, basis)
        keys.setdefault(uid, set()).add(key)
        if start and end and basis[0] and basis[2]:
            groups.setdefault(key, {}).setdefault(uid, []).append(float(value))
    ranks = {}
    for group in groups.values():
        scores = {u: sum(v)/len(v) for u, v in group.items() if len(keys[u]) == 1}
        if len(scores) >= 2:
            for uid, value in scores.items():
                ranks[uid] = 1 + sum(v > value for v in scores.values())
    rows = (await db.execute(agg.offset(max(0, (page - 1) * size)).limit(size))).all()

    # 报告 id 列表单独查一次（SQL 里聚合 id 是方言相关的，不折腾）
    user_ids = [r.user_id for r in rows]
    ids_by_user: dict[int, list[int]] = {}
    if user_ids:
        id_q = (
            select(AiEvaluationLog.id, AiEvaluationLog.user_id)
            .where(
                AiEvaluationLog.user_id.in_(user_ids),
                AiEvaluationLog.composite_score.isnot(None),
            )
            .order_by(AiEvaluationLog.created_at.desc(), AiEvaluationLog.id.desc())
        )
        if period_start:
            id_q = id_q.where(AiEvaluationLog.evaluation_period_start == period_start)
        for rid, uid in (await db.execute(id_q)).all():
            ids_by_user.setdefault(uid, []).append(rid)

    items = []
    for i, r in enumerate(rows, start=(page - 1) * size + 1):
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
                "report_ids": ids_by_user.get(r.user_id, [])[:1 if latest else None],
                "last_evaluated_at": r.last_at.isoformat() if r.last_at else None,
                "comment": "查看报告了解评分依据",
            }
        )

    # 可选周期列表（前端下拉用）
    periods_q = select(func.distinct(AiEvaluationLog.evaluation_period_start)).where(
        AiEvaluationLog.evaluation_period_start.isnot(None)
    )
    if org_id is not None:
        periods_q = periods_q.where(
            AiEvaluationLog.user_id.in_(select(User.id).where(User.org_id == org_id))
        )
    period_rows = (await db.execute(periods_q)).scalars().all()

    def _as_str(p):
        """ SQLite 走裸 select 时 Date 列可能回成 str（不是 date 对象），
        直接 .isoformat() 会炸（踩过：'str' object has no attribute 'isoformat'）。"""
        if p is None:
            return None
        return p if isinstance(p, str) else p.isoformat()

    return {
        "page": page,
        "size": size,
        "items": items,
        "periods": sorted([s for s in (_as_str(p) for p in period_rows) if s], reverse=True),
    }


async def get_evaluation_report(
    db: AsyncSession,
    log_id: int,
    org_id: Optional[int] = None,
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
            Organization.name.label("org_name"),
            User.org_id.label("user_org_id"),
        )
        .join(User, User.id == AiEvaluationLog.user_id)
        .outerjoin(Organization, Organization.id == User.org_id)
        .where(AiEvaluationLog.id == log_id)
    )
    row = (await db.execute(q)).first()
    if row is None:
        raise NotFoundException("这份评价报告不存在或已被删除")

    #  归属校验：支部书记只能看本支部的人
    if org_id is not None and row.user_org_id != org_id:
        raise NotFoundException("这份评价报告不存在或已被删除")

    from app.services.learning_metrics import report_dimensions, report_narrative
    checked, counts = await report_dimensions(db, [row], lambda row: resolve_dimensions(row))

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
        "evidence": row.evidence,
        "dimensions": checked[row.id],
        "created_at": _d(row.created_at),
    }
