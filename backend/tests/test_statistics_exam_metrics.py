"""考试统计的组织范围、补考、平行卷、月趋势和空值，使用隔离的内存数据库。"""

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import models as m
from app.database import Base
from app.services.statistics_service import get_exam_stats, get_overview


@asynccontextmanager
async def _session():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine)() as db:
            for org in (1, 2, 3):
                db.add(m.Organization(id=org, name=f"支部{org}", org_type="branch", org_code=f"B{org}"))
            for uid, org, role in ((1, 1, "member"), (2, 1, "member"), (3, 1, "branch_secretary"),
                                   (4, 1, "admin"), (5, 1, "member"), (6, 2, "member")):
                db.add(m.User(id=uid, real_name=f"学员{uid}", username=f"user{uid}", org_id=org,
                              password_hash="unused", role=role, status="inactive" if uid == 5 else "active"))
            for pid in (1, 2):
                db.add(m.ExamPaper(id=pid, title=f"试卷{pid}", status="published", total_score=10,
                                   pass_score=6, duration_minutes=60))
            await db.flush()
            yield db
    finally:
        await engine.dispose()


def _result(uid, tid, points, passed, *, attempt=1, stamp="2026-02-01T09:00", **extra):
    return m.TestResult(user_id=uid, test_id=tid, total_score=points, max_score=10,
                        status="graded", is_passed=passed, attempt_number=attempt,
                        submit_time=datetime.fromisoformat(stamp), **extra)


def test_exam_and_paper_names_respect_assignment_and_result_scope():
    asyncio.run(_check_scope())


async def _check_scope():
    async with _session() as db:
        for tid, status in ((1, "published"), (2, "ended"), (3, "draft"), (4, "draft"), (5, "published")):
            db.add(m.Test(id=tid, title=f"场次{tid}", paper_id=2 if tid == 2 else 1,
                          test_type="formal_exam", status=status))
        for tid, kind, who in ((1, "org", 1), (1, "user", 1), (1, "user", 6), (2, "org", 2),
                               (3, "org", 1), (4, "org", 2), (5, "user", 2)):
            db.add(m.TestAssignment(test_id=tid, assignee_type=kind, assignee_id=who))
        db.add_all([
            _result(6, 2, 10, True), _result(4, 2, 10, True), _result(5, 2, 10, True),
            # 默认状态为草稿的旧数据：保留本支部有效历史成绩，不展示未发布的指派。
            _result(1, 4, 0, False),
        ])
        await db.flush()
        branch = await get_exam_stats(db, 1)
        tests = {t["test_id"]: t for t in branch["test_stats"]}
        assert set(tests) == {1, 4, 5}
        assert tests[1]["expected"] == 3 and tests[1]["participants"] == 0
        assert tests[5]["expected"] == 1 and tests[5]["pass_rate"] is None
        assert tests[4]["expected"] is None and tests[4]["avg_score"] == tests[4]["pass_rate"] == 0
        assert [p["paper_id"] for p in branch["paper_stats"]] == [1]
        assert {t["test_id"] for t in (await get_exam_stats(db, 2))["test_stats"]} == {1, 2}
        assert all(not rows for rows in (await get_exam_stats(db, 3)).values())
        all_tests = {t["test_id"]: t for t in (await get_exam_stats(db))["test_stats"]}
        assert set(all_tests) == {1, 2, 4, 5}
        assert all_tests[1]["expected"] == 4 and all_tests[2]["participants"] == 1


def test_best_attempts_months_and_grading_denominators():
    asyncio.run(_check_scores())


async def _check_scores():
    async with _session() as db:
        db.add_all([
            m.Test(id=1, title="平行卷", paper_ids=[1, 2], test_type="formal_exam", status="ended"),
            m.Test(id=2, title="练习", test_type="practice", status="published"),
            m.Test(id=3, title="复用卷", paper_id=1, test_type="formal_exam", status="published"),
            _result(1, 1, 5, False, stamp="2026-01-01T09:00", paper_id=1),
            _result(1, 1, 8, True, attempt=2, stamp="2026-01-31T16:00", paper_id=1),
            _result(1, 1, 8, True, attempt=3, stamp="2026-03-05T09:00", paper_id=1),
            _result(2, 1, 10, None, paper_id=2),
            _result(3, 1, 0, False, stamp="2026-02-02T09:00", paper_id=1),
            _result(6, 1, 10, True, paper_id=2),
            _result(1, 2, 9, None), _result(1, 2, 7, None, attempt=2),
            _result(1, 3, 6, True, stamp="2026-03-02T09:00"),
            m.TestResult(user_id=2, test_id=3, total_score=5, max_score=0, status="graded",
                         submit_time=datetime(2026, 2, 2)),
            m.TestResult(user_id=3, test_id=3, total_score=10, max_score=10, status="in_progress"),
        ])
        await db.flush()
        stats = await get_exam_stats(db, 1)
        overview = await get_overview(db, 1)
        assert (overview["total_exams"], overview["avg_score"], overview["pass_rate"]) == (4, 60, 66.7)
        tests = {t["test_id"]: t for t in stats["test_stats"]}
        formal = tests[1]
        assert (formal["participants"], formal["avg_score"]) == (3, 60)
        assert (formal["graded"], formal["pass_rate"]) == (2, 50)
        assert tests[2]["avg_score"] == 90 and tests[2]["pass_rate"] is None
        assert tests[3]["participants"] == 1
        assert stats["score_trend"] == [
            {"month": "2026-02", "score": 60, "count": 3},
            {"month": "2026-03", "score": 60, "count": 1},
        ]
        assert [(r["range"], r["count"]) for r in stats["score_distribution"]] == [
            ("0-59", 1), ("70-79", 1), ("90-100", 1),
        ]
        assert stats["pass_rate_by_org"] == [
            {"org_id": 1, "org_name": "支部1", "total": 3, "passed": 2, "rate": 66.67},
        ]
        papers = {p["paper_id"]: p for p in stats["paper_stats"]}
        assert (papers[1]["participants"], papers[1]["avg_score"], papers[1]["pass_rate"]) == (2, 40, 50)
        assert papers[2]["pass_rate"] is None and papers[2]["avg_score"] == 100
