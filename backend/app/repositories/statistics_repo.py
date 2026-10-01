"""Statistics repository — complex aggregation queries."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Optional

from sqlalchemy import case, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.learning_content import LearningContent
from app.models.learning_record import LearningRecord, RecordStatusEnum
from app.models.organization import Organization
from app.models.test_result import TestResult
from app.models.user import User, UserStatusEnum


class StatisticsRepository:
    """Async repository for dashboard / reporting statistics.

    All public methods return plain ``dict`` values.
    """

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------

    @staticmethod
    def _this_month_range() -> tuple[datetime, datetime]:
        """Return (start, end) of the current month."""
        now = datetime.utcnow()
        start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        # first day of next month
        if now.month == 12:
            end = now.replace(
                year=now.year + 1, month=1, day=1,
                hour=0, minute=0, second=0, microsecond=0,
            )
        else:
            end = now.replace(
                month=now.month + 1, day=1,
                hour=0, minute=0, second=0, microsecond=0,
            )
        return start, end

    def _user_org_filter(self, org_id: Optional[int] = None):
        """Return a WHERE clause fragment for filtering users by org."""
        if org_id is None:
            return True
        return User.org_id == org_id

    # ------------------------------------------------------------------
    # Overview
    # ------------------------------------------------------------------

    async def get_overview(
        self, org_id: Optional[int] = None
    ) -> dict[str, Any]:
        month_start, month_end = self._this_month_range()

        # total_members
        member_query = select(func.count(User.id)).where(
            User.status == UserStatusEnum.active
        )
        if org_id is not None:
            member_query = member_query.where(User.org_id == org_id)
        total_members_result = await self.db.execute(member_query)
        total_members = total_members_result.scalar() or 0

        # active_learners_this_month — distinct users who have records this month
        active_query = select(func.count(func.distinct(LearningRecord.user_id))).where(
            LearningRecord.created_at >= month_start,
            LearningRecord.created_at < month_end,
        )
        if org_id is not None:
            active_query = active_query.join(
                User, User.id == LearningRecord.user_id
            ).where(User.org_id == org_id)
        active_result = await self.db.execute(active_query)
        active_learners_this_month = active_result.scalar() or 0

        # avg_completion_rate — AVG progress_percent for completed records
        completion_query = select(
            func.avg(LearningRecord.progress_percent)
        ).where(LearningRecord.status == RecordStatusEnum.completed)
        if org_id is not None:
            completion_query = completion_query.join(
                User, User.id == LearningRecord.user_id
            ).where(User.org_id == org_id)
        completion_result = await self.db.execute(completion_query)
        raw_avg = completion_result.scalar()
        avg_completion_rate = round(float(raw_avg) if raw_avg is not None else 0.0, 2)

        # avg_test_score — AVG of total_score from test_results
        score_query = select(func.avg(TestResult.total_score))
        if org_id is not None:
            score_query = score_query.join(
                User, User.id == TestResult.user_id
            ).where(User.org_id == org_id)
        score_result = await self.db.execute(score_query)
        raw_score = score_result.scalar()
        avg_test_score = round(float(raw_score) if raw_score is not None else 0.0, 2)

        # pass_rate — COUNT(is_passed = 1) / COUNT(*) * 100
        pass_query = select(
            (
                func.sum(case((TestResult.is_passed.is_(True), 1), else_=0)).cast(float)
                / func.nullif(func.count(TestResult.id), 0)
                * 100
            )
        )
        if org_id is not None:
            pass_query = pass_query.join(
                User, User.id == TestResult.user_id
            ).where(User.org_id == org_id)
        pass_result = await self.db.execute(pass_query)
        raw_pass_rate = pass_result.scalar()
        pass_rate = round(float(raw_pass_rate) if raw_pass_rate is not None else 0.0, 2)

        return {
            "total_members": total_members,
            "active_learners_this_month": active_learners_this_month,
            "avg_completion_rate": avg_completion_rate,
            "avg_test_score": avg_test_score,
            "pass_rate": pass_rate,
        }

    # ------------------------------------------------------------------
    # Learning stats
    # ------------------------------------------------------------------

    async def get_learning_stats(
        self, org_id: Optional[int] = None
    ) -> dict[str, Any]:
        month_start, month_end = self._this_month_range()

        # daily_active — distinct users per day this month
        daily_active_query = (
            select(
                func.date(LearningRecord.created_at).label("day"),
                func.count(func.distinct(LearningRecord.user_id)).label("cnt"),
            )
            .where(
                LearningRecord.created_at >= month_start,
                LearningRecord.created_at < month_end,
            )
            .group_by(func.date(LearningRecord.created_at))
            .order_by(text("day"))
        )
        if org_id is not None:
            daily_active_query = daily_active_query.join(
                User, User.id == LearningRecord.user_id
            ).where(User.org_id == org_id)

        daily_result = await self.db.execute(daily_active_query)
        daily_active_rows = daily_result.mappings().all()
        daily_active = [
            {"day": str(row["day"]), "count": row["cnt"]}
            for row in daily_active_rows
        ]

        # completion_by_org — completion rate grouped by org
        completion_org_query = (
            select(
                Organization.id.label("org_id"),
                Organization.name.label("org_name"),
                func.avg(LearningRecord.progress_percent).label("avg_progress"),
            )
            .join(User, User.id == LearningRecord.user_id)
            .join(Organization, Organization.id == User.org_id)
            .where(LearningRecord.status == RecordStatusEnum.completed)
            .group_by(Organization.id, Organization.name)
        )
        if org_id is not None:
            completion_org_query = completion_org_query.where(
                Organization.id == org_id
            )
        comp_result = await self.db.execute(completion_org_query)
        completion_rows = comp_result.mappings().all()
        completion_by_org = [
            {
                "org_id": row["org_id"],
                "org_name": row["org_name"],
                "avg_progress": round(float(row["avg_progress"] or 0), 2),
            }
            for row in completion_rows
        ]

        # duration_by_org — SUM(duration_seconds) grouped by org
        duration_org_query = (
            select(
                Organization.id.label("org_id"),
                Organization.name.label("org_name"),
                func.sum(LearningRecord.duration_seconds).label("total_duration"),
            )
            .join(User, User.id == LearningRecord.user_id)
            .join(Organization, Organization.id == User.org_id)
            .group_by(Organization.id, Organization.name)
        )
        if org_id is not None:
            duration_org_query = duration_org_query.where(
                Organization.id == org_id
            )
        dur_result = await self.db.execute(duration_org_query)
        duration_rows = dur_result.mappings().all()
        duration_by_org = [
            {
                "org_id": row["org_id"],
                "org_name": row["org_name"],
                "total_duration": row["total_duration"] or 0,
            }
            for row in duration_rows
        ]

        # content_ranking — top 10 contents by view_count
        ranking_result = await self.db.execute(
            select(
                LearningContent.id,
                LearningContent.title,
                LearningContent.view_count,
            )
            .order_by(LearningContent.view_count.desc())
            .limit(10)
        )
        ranking_rows = ranking_result.mappings().all()
        content_ranking = [
            {
                "id": row["id"],
                "title": row["title"],
                "view_count": row["view_count"],
            }
            for row in ranking_rows
        ]

        return {
            "daily_active": daily_active,
            "completion_by_org": completion_by_org,
            "duration_by_org": duration_by_org,
            "content_ranking": content_ranking,
        }

    # ------------------------------------------------------------------
    # Exam stats
    # ------------------------------------------------------------------

    async def get_exam_stats(
        self, org_id: Optional[int] = None
    ) -> dict[str, Any]:

        # score_distribution — count in score buckets
        bucket_case = case(
            (TestResult.total_score < 60, "0-59"),
            (TestResult.total_score < 70, "60-69"),
            (TestResult.total_score < 80, "70-79"),
            (TestResult.total_score < 90, "80-89"),
            else_="90-100",
        ).label("bucket")

        dist_query = select(
            bucket_case,
            func.count(TestResult.id).label("count"),
        ).group_by(text("bucket")).order_by(text("bucket"))

        if org_id is not None:
            dist_query = dist_query.join(
                User, User.id == TestResult.user_id
            ).where(User.org_id == org_id)

        dist_result = await self.db.execute(dist_query)
        score_distribution = [
            {"bucket": row["bucket"], "count": row["count"]}
            for row in dist_result.mappings().all()
        ]

        # pass_rate_by_org
        pass_org_query = (
            select(
                Organization.id.label("org_id"),
                Organization.name.label("org_name"),
                (
                    func.sum(
                        case((TestResult.is_passed.is_(True), 1), else_=0)
                    ).cast(float)
                    / func.nullif(func.count(TestResult.id), 0)
                    * 100
                ).label("pass_rate"),
            )
            .join(User, User.id == TestResult.user_id)
            .join(Organization, Organization.id == User.org_id)
            .group_by(Organization.id, Organization.name)
        )
        if org_id is not None:
            pass_org_query = pass_org_query.where(Organization.id == org_id)
        pass_org_result = await self.db.execute(pass_org_query)
        pass_rows = pass_org_result.mappings().all()
        pass_rate_by_org = [
            {
                "org_id": row["org_id"],
                "org_name": row["org_name"],
                "pass_rate": round(float(row["pass_rate"] or 0), 2),
            }
            for row in pass_rows
        ]

        # score_trend — avg score per month for last 12 months
        score_trend_query = (
            select(
                func.date_format(
                    TestResult.created_at, "%Y-%m"
                ).label("month"),
                func.avg(TestResult.total_score).label("avg_score"),
            )
            .where(
                TestResult.created_at
                >= func.date_sub(func.now(), text("INTERVAL 12 MONTH"))
            )
            .group_by(text("month"))
            .order_by(text("month"))
        )
        if org_id is not None:
            score_trend_query = score_trend_query.join(
                User, User.id == TestResult.user_id
            ).where(User.org_id == org_id)

        trend_result = await self.db.execute(score_trend_query)
        trend_rows = trend_result.mappings().all()
        score_trend = [
            {
                "month": row["month"],
                "avg_score": round(float(row["avg_score"] or 0), 2),
            }
            for row in trend_rows
        ]

        return {
            "score_distribution": score_distribution,
            "pass_rate_by_org": pass_rate_by_org,
            "score_trend": score_trend,
        }
