"""Runtime regression for dashboard/learning statistics against an isolated database."""

import asyncio
from datetime import datetime, timedelta, timezone
from io import BytesIO

from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import models as m
from app.database import Base
from app.services.statistics_service import export_report, get_learning_stats, get_overview


def test_dashboard_learning_and_export():
    asyncio.run(_dashboard_learning_and_export())


async def _dashboard_learning_and_export():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            now = datetime.now(timezone.utc).replace(tzinfo=None)
            db.add_all([
                m.Organization(id=1, name="一支部", org_type="branch", org_code="B1"),
                m.Organization(id=2, name="二支部", org_type="branch", org_code="B2"),
                m.Organization(id=3, name="空支部", org_type="branch", org_code="B3"),
                m.LearningContent(id=1, title="甲", status="published", content_type="article", view_count=9),
                m.LearningContent(id=2, title="乙", status="published", content_type="article", view_count=27),
            ])
            for index, role, status, org in (
                (1, "member", "active", 1), (2, "branch_secretary", "active", 2),
                (3, "admin", "active", 1), (4, "member", "inactive", 1), (5, "member", "active", 1),
            ):
                db.add(m.User(id=index, username=f"u{index}", real_name=f"U{index}",
                              password_hash="unused", role=role, status=status, org_id=org))
            await db.flush()
            for uid, cid, seconds, day in ((1, 1, 20, 0), (2, 2, 30, 0), (3, 2, 9000, 0),
                                            (4, 2, 8000, 0), (5, 1, 0, 0), (1, 2, 40, 32)):
                t = now - timedelta(days=day)
                db.add(m.LearningRecord(user_id=uid, content_id=cid, duration_seconds=seconds,
                                        started_at=t, updated_at=t, status="completed" if seconds else "in_progress"))
            await db.commit()

            overview, stats = await get_overview(db), await get_learning_stats(db)
            assert (overview["total_users"], overview["active_users"], overview["total_contents"]) == (3, 2, 2)
            assert (overview["learning_record_count"], overview["avg_study_seconds"]) == (4, 30)
            assert overview["pass_rate"] is None
            assert stats["daily_active"] == [{"date": now.date().isoformat(), "count": 2}]
            assert stats["top_contents"][0]["view_count"] == 27

            scoped = await get_learning_stats(db, 1)
            assert scoped["daily_active"] == [{"date": now.date().isoformat(), "count": 1}]
            assert scoped["completion_by_org"][0]["total"] == 3
            assert scoped["duration_by_org"][0]["seconds"] == 60
            assert {row["learner_count"] for row in scoped["top_contents"]} == {1}
            assert all("view_count" not in row for row in scoped["top_contents"])

            empty = await get_learning_stats(db, 3)
            assert all(not data for data in empty.values())
            assert (await get_overview(db, 3))["learning_record_count"] == 0
            workbook = load_workbook(BytesIO(await export_report(db, 1)))
            assert workbook.sheetnames[:3] == ["概览", "学习统计", "考试统计"]
            assert any(cell.value == "学习人数" for row in workbook["学习统计"].iter_rows() for cell in row)
    finally:
        await engine.dispose()
