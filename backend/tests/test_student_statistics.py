"""Integration tests for member statistics, scoped to an in-memory database."""

from datetime import datetime
from types import SimpleNamespace

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import models as m
from app.api.v1 import statistics
from app.core.exceptions import AppException
from app.database import Base
from app.dependencies import get_current_user, get_db

STUDENTS = "/statistics/students"
TIME = datetime(2025, 3, 1, 16, 5)


@pytest_asyncio.fixture
async def panel():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            for org in (1, 2):
                db.add(m.Organization(id=org, org_type="branch", org_code=f"B{org}", name=f"支部{org}"))
            for uid, role, org in ((1, "member", 1), (2, "member", 2), (3, "branch_secretary", 1),
                                   (4, "admin", 1), (5, "member", 1), (6, "member", None)):
                db.add(m.User(id=uid, username=f"Account{uid}", real_name=f"学员{uid}", password_hash="x",
                              org_id=org, role=role, status="inactive" if uid == 5 else "active"))
            await db.commit()
            app = FastAPI()
            app.include_router(statistics.router)
            actor = SimpleNamespace(role="admin", org_id=1, status="active")
            app.dependency_overrides[get_db] = lambda: db
            app.dependency_overrides[get_current_user] = lambda: actor

            @app.exception_handler(AppException)
            async def domain_error(request, exc):
                return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)

            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                yield db, actor, client
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_roster_search_and_scope(panel):
    _, actor, client = panel
    response = (await client.get(STUDENTS, params={"size": 1, "page": 2})).json()
    assert response["total"] == 4 and response["items"][0]["user_id"] == 2
    for term in (" 学员6 ", "account6"):
        result = (await client.get(STUDENTS, params={"size": 1, "keyword": term})).json()
        assert result["total"] == 1 and result["items"][0]["user_id"] == 6
    assert (await client.get(STUDENTS, params={"keyword": "%"})).json()["total"] == 0
    assert (await client.get(f"{STUDENTS}/2?org_id=1")).status_code == 404
    assert (await client.get(f"{STUDENTS}/2?org_id=2")).status_code == 200
    for uid in (4, 5, 99):
        assert (await client.get(f"{STUDENTS}/{uid}")).status_code == 404
    actor.role = "branch_secretary"
    assert (await client.get(f"{STUDENTS}?org_id=2")).status_code == 403
    local = (await client.get(STUDENTS)).json()
    assert [r["user_id"] for r in local["items"]] == [1, 3]
    assert (await client.get(f"{STUDENTS}?keyword=学员2")).json()["total"] == 0
    assert (await client.get(f"{STUDENTS}/2?org_id=2")).status_code == 403
    assert (await client.get(f"{STUDENTS}/2")).status_code == 404
    empty = (await client.get(f"{STUDENTS}/1")).json()
    assert empty["learning"] == empty["exams"] == []
    assert empty["student"]["passed_count"] is None and empty["student"]["avg_score"] is None
    assert (await client.get("/statistics/eval-weights")).status_code == 403
    actor.status = "inactive"
    assert (await client.get(f"{STUDENTS}/1")).status_code == 403
    actor.status = "active"
    actor.org_id = None
    assert (await client.get(f"{STUDENTS}/1")).status_code == 403
    actor.role = "member"
    assert (await client.get(STUDENTS)).status_code == (await client.get(f"{STUDENTS}/1")).status_code == 403


@pytest.mark.asyncio
async def test_all_learning_and_unstarted_content(panel):
    db, actor, client = panel
    actor.role = "branch_secretary"
    for cid in range(1, 7):
        db.add(m.LearningContent(id=cid, title=f"资料{cid}", content_type="article",
                                 status="draft" if cid == 5 else "published"))
    for tid, org, state, contents in ((1, 1, "active", [1, 2, 3, 5]), (2, 1, "closed", [1]),
                                      (3, 1, "draft", [4]), (4, 2, "active", [4]),
                                      (5, 1, "active", [4, 6])):
        db.add(m.LearningTask(id=tid, org_id=org, status=state, title=f"任务{tid}", is_mandatory=tid != 5))
        for cid in contents:
            db.add(m.TaskContentItem(task_id=tid, content_id=cid))
    for task, cid, seconds, done in ((1, 1, 10, True), (2, 1, 20, True), (None, 2, 30, True),
                                     (None, 4, 40, True), (1, 3, 50, False),
                                     (4, 4, 60, True), (5, 4, 70, True)):
        db.add(m.LearningRecord(user_id=1, content_id=cid, task_id=task, duration_seconds=seconds,
                                started_at=TIME, updated_at=TIME, completed_at=TIME if done else None,
                                progress_percent=100 if done else 50, status="completed" if done else "in_progress"))
    await db.commit()
    detail = (await client.get(f"{STUDENTS}/1")).json()
    student = detail["student"]
    assert student == (await client.get(STUDENTS)).json()["items"][0]
    assert (student["duration_seconds"], student["learned_count"]) == (280, 4)
    assert (student["completed_count"], student["required_count"], student["rate"]) == (1, 3, 33.3)
    assert student["last_learned_at"] == "2025-03-02T00:05:00+08:00"
    learning = {(r["task_id"], r["content_id"]): r for r in detail["learning"]}
    assert set(learning) == {(1, 1), (2, 1), (None, 2), (None, 4), (1, 3), (1, 2), (4, 4), (5, 4), (5, 6)}
    assert learning[1, 2]["record_id"] is None and learning[1, 2]["status"] == "not_started"
    assert learning[1, 3]["progress_percent"] == 50
    assert not learning[None, 2]["required"] and learning[1, 2]["required"]
    assert learning[4, 4]["task_title"] is None and not learning[4, 4]["required"]
    assert not learning[5, 4]["required"] and not learning[5, 6]["required"]
    assert learning[5, 6]["task_title"] == "任务5" and learning[5, 6]["status"] == "not_started"


@pytest.mark.asyncio
async def test_exam_assignments_and_attempts(panel):
    db, actor, client = panel
    actor.role = "branch_secretary"
    db.add(m.ExamPaper(id=1, title="平行卷 A", total_score=50, pass_score=30, duration_minutes=20))
    for tid in range(1, 11):
        db.add(m.Test(id=tid, title=f"考试{tid}", test_type="practice" if tid == 2 else "formal_exam",
                      status="draft" if tid in (7, 10) else "ended" if tid == 5 else "published",
                      start_time=datetime(2099, 1, 1, 14, 0) if tid == 3 else None,
                      end_time=TIME if tid == 9 else None))
    for tid, kind, assigned in ((1, "org", 1), (1, "user", 1), (3, "org", 1), (4, "user", 1),
                                (5, "org", 1), (6, "org", 2), (7, "user", 1), (8, "user", 1), (9, "org", 1)):
        db.add(m.TestAssignment(test_id=tid, assignee_type=kind, assignee_id=assigned))
    for tid, attempt, score, passed in ((1, 1, 0, False), (1, 2, 40, True), (2, 1, 50, True),
                                        (2, 2, 35, None), (10, 1, 20, None)):
        db.add(m.TestResult(test_id=tid, user_id=1, attempt_number=attempt, total_score=score,
                            max_score=50, is_passed=passed, submit_time=TIME, start_time=TIME,
                            status="graded" if attempt == 2 else "submitted", paper_id=1 if tid == 1 else None))
    for tid in (8, 9):
        db.add(m.TestResult(test_id=tid, user_id=1, start_time=TIME, status="in_progress"))
    db.add(m.TestResult(test_id=4, user_id=2, status="graded", submit_time=TIME, total_score=90, max_score=100))
    await db.flush()
    from sqlalchemy import select
    for test_id in (1, 8):
        rid = await db.scalar(select(m.TestResult.id).where(
            m.TestResult.test_id == test_id, m.TestResult.attempt_number == 1
        ))
        for answer, correct in (("A", True), ("B", False), ("", False), (None, None)):
            db.add(m.TestAnswer(result_id=rid, user_answer=answer, is_correct=correct))
    await db.commit()
    detail = (await client.get(f"{STUDENTS}/1")).json()
    student = detail["student"]
    assert student == (await client.get(STUDENTS)).json()["items"][0]
    assert (student["exam_count"], student["passed_count"], student["avg_score"]) == (2, 1, 60)
    assert student["practice_count"] == 2
    exams = detail["exams"]
    assert len(exams) == 10
    by_id = {(e["test_id"], e["attempt_number"]): e for e in exams}
    assert by_id[1, 1]["answer_counts"] == dict(total=4, correct=1, wrong=1, unanswered=2)
    assert by_id[8, 1]["answer_counts"] is None
    assert by_id[1, 1]["score_percent"] == 0 and by_id[1, 1]["is_passed"] is False
    assert by_id[1, 2]["score_percent"] == 80 and by_id[1, 2]["paper_title"] == "平行卷 A"
    assert by_id[1, 2]["submit_time"] == "2025-03-02T00:05:00+08:00"
    assert by_id[2, 1]["is_passed"] is None
    assert by_id[3, None]["status"] == "upcoming" and by_id[3, None]["starts_at"] == "2099-01-01T14:00:00+08:00"
    assert by_id[4, None]["status"] == "not_started" and by_id[4, None]["total_score"] is None
    assert by_id[5, None]["status"] == "missed"
    assert by_id[8, 1]["status"] == "in_progress"
    assert by_id[9, 1]["status"] == "missed"
    assert by_id[10, 1]["is_passed"] is None
