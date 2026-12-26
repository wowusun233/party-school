"""Exercise branch-scoped AI and ranking statistics against an isolated database."""

import asyncio
from datetime import timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import models as m
from app.api.v1 import statistics as api
from app.core.exceptions import NotFoundException
from app.database import Base
from app.dependencies import get_admin_or_scope_org, get_panel_admin
from app.services.learning_metrics import bounds, today
from app.services.statistics_service import get_ai_stats, get_evaluation_ranking, get_evaluation_report


def test_statistics_ranking_scope():
    asyncio.run(_check_scope())


async def _check_scope():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            db.add_all([
                m.Organization(id=1, name="一支部", org_code="B1", org_type="branch"),
                m.Organization(id=2, name="二支部", org_code="B2", org_type="branch"),
            ])
            users = [
                m.User(id=i, username=f"user{i}", real_name=f"学员{i}", password_hash="unused",
                       org_id=org, role=role, status=status)
                for i, org, role, status in (
                    (1, 1, "member", "active"), (2, 1, "branch_secretary", "active"),
                    (3, 2, "member", "active"), (4, 1, "admin", "active"),
                    (5, 1, "member", "inactive"), (6, 1, "member", "active"),
                )
            ]
            db.add_all(users)
            await db.flush()
            secretary, admin = users[1], users[3]
            scope = await get_admin_or_scope_org(secretary)
            assert scope == 1 and await get_admin_or_scope_org(admin) is None
            assert await get_panel_admin(admin) is admin
            with pytest.raises(HTTPException) as denied:
                await get_panel_admin(secretary)
            assert denied.value.status_code == 403
            first = today() - timedelta(days=6)
            since, until = bounds(first, today())
            db.add_all([
                m.AiChatLog(user_id=1, source="assistant", elapsed_ms=200, created_at=since),
                m.AiNlQueryLog(user_id=2, query_text="问数", elapsed_ms=400, is_success=False,
                               created_at=since + timedelta(days=3)),
                m.AiNlQueryLog(user_id=1, query_text="无耗时", elapsed_ms=0),
                m.AiRecommendationLog(user_id=2, trigger_type="homepage", recommendations=[]),
                m.AiChatLog(user_id=3, source="care", elapsed_ms=9000),
                m.AiNlQueryLog(user_id=3, query_text="其他支部", elapsed_ms=9000),
                m.AiChatLog(user_id=4, source="tutor", elapsed_ms=5000),
                m.AiChatLog(user_id=5, source="tutor", elapsed_ms=5000),
                m.AiChatLog(user_id=1, source="care", elapsed_ms=999, created_at=since - timedelta(seconds=1)),
                m.AiChatLog(user_id=2, source="care", elapsed_ms=999, created_at=until),
            ])
            await db.flush()
            with pytest.raises(HTTPException) as denied:
                await api.get_ai_stats(org_id=2, days=7, db=db, current_user=secretary)
            assert denied.value.status_code == 403
            stats = await api.get_ai_stats(days=7, db=db, current_user=secretary)
            assert (stats["total"], stats["ai_users"], stats["avg_elapsed_ms"]) == (4, 2, 300)
            assert (stats["conversation_count"], stats["success_rate"]) == (3, 66.7)
            assert {r["role"] for r in stats["by_role"]} == {"member", "branch_secretary"}
            assert stats["trend_days"][0] == first.isoformat()
            assert [r["count"] for r in stats["trend"]] == [1, 0, 0, 1, 0, 0, 2]
            assert set(stats["trend_by_source"]) == {"assistant", "nl_query", "recommendation"}
            school = await get_ai_stats(db, days=7)
            assert (school["total"], school["ai_users"]) == (8, 3)
            empty = await get_ai_stats(db, org_id=99, days=7)
            assert (empty["total"], empty["avg_elapsed_ms"], empty["trend"]) == (0, 0, [])

            # Same scoring period and evidence for all comparable students. Ties span pages.
            def report(rid, uid, score, start=first):
                return m.AiEvaluationLog(
                    id=rid, user_id=uid, composite_score=score, evaluation_period_start=start,
                    evaluation_period_end=today(), created_at=since + timedelta(hours=rid),
                    dimensions={"学习投入度": score},
                    evidence={"version": 2, "exam_count": 0, "weights": {"engagement": 100},
                              "details": [{"name": "学习投入度", "weight": 100, "score": score}]},
                )

            other_period = first - timedelta(days=30)
            db.add_all([report(1, 1, 80), report(2, 1, 100), report(3, 2, 90),
                        report(4, 3, 99), report(5, 4, 100, other_period),
                        report(6, 5, 100, other_period), report(7, 6, 50),
                        report(8, 3, 99, other_period), report(9, 2, None, other_period)])
            await db.commit()
            with pytest.raises(HTTPException) as denied:
                await api.get_evaluation_ranking(
                    org_id=2, page=1, size=2, db=db, current_user=secretary, period_start=None
                )
            assert denied.value.status_code == 403
            page = await api.get_evaluation_ranking(
                org_id=None, page=1, size=2, db=db, current_user=secretary, period_start=None
            )
            assert page["periods"] == [first.isoformat()]
            assert page["total"] == 3
            assert [(r["user_id"], r["rank"]) for r in page["items"]] == [(1, 1), (2, 1)]
            assert page["items"][0]["report_ids"] == [2, 1]
            second = await get_evaluation_ranking(db, 1, page=2, size=2)
            assert second["total"] == 3 and second["items"][0]["rank"] == 3
            latest = await get_evaluation_ranking(db, 1, latest=True)
            assert [r["rank"] for r in latest["items"]] == [1, 2, 3]
            assert latest["items"][0]["report_ids"] == [2]
            school = await get_evaluation_ranking(db, period_start=first.isoformat())
            assert school["total"] == 4 and school["items"][0]["user_id"] == 3
            assert (await get_evaluation_report(db, 4))["user_id"] == 3
            assert (await get_evaluation_report(db, 1, org_id=1))["user_id"] == 1
            for rid in (4, 5, 6, 999):
                with pytest.raises(NotFoundException):
                    await get_evaluation_report(db, rid, org_id=1)
    finally:
        await engine.dispose()
