"""Only an authorized organization’s visible material and unused versions can enter weekly plans."""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
import httpx
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import database, models as m
from app.api.v1 import teaching_week, tasks, papers, tests, teaching_followup
from app.core.exceptions import AppException, ForbiddenException
from app.dependencies import get_db, get_current_user
from app.services.assistant_options import options
from app.services.learning_metrics import today


def test_weekly_options():
    asyncio.run(_check())


async def _check():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(database.Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            now = datetime.now(timezone.utc).replace(tzinfo=None)
            secretary = m.User(id=1, username="a", password_hash="unused", real_name="书记",
                               org_id=1, role="branch_secretary")
            db.add_all([secretary, m.User(id=2, username="b", password_hash="unused", real_name="学员",
                                          org_id=1, role="member", created_at=now-timedelta(days=30))])
            for i in (1, 2):
                db.add(m.Organization(id=i, name=f"支部{i}", org_code=str(i), org_type="branch"))
            db.add(m.KnowledgePoint(id=1, name="考点"))
            for i, name in enumerate(("题 目A", "题 目A！", "新题", "正式卷保留题", "无关题", "另一题"), 1):
                db.add(m.Question(id=i, question_type="single_choice", stem=name, options={"A":"一","B":"二"},
                                  answer="A", difficulty="hard" if i == 6 else "easy"))
                if i != 5:
                    db.add(m.PointQuestion(point_id=1, question_id=i))
            for i in (1, 2, 3, 4):
                db.add(m.LearningContent(id=i, title=str(i), content_type="article", is_public=i != 2,
                                         status="draft" if i == 3 else "published"))
                if i != 4:
                    db.add(m.PointMaterial(point_id=1, content_id=i))
            db.add_all([
                m.Test(id=1, test_type="practice", title="练习"),
                m.TestResult(id=1, user_id=2, test_id=1, attempt_number=1, submit_time=now,
                             status="graded", total_score=0, max_score=5, is_passed=False),
                m.TestAnswer(result_id=1, question_id=1, user_answer="B", is_correct=False),
                m.ExamPaper(id=1, title="保密", status="published", created_by=1,
                            duration_minutes=10, pass_score=3, total_score=5),
                m.PaperQuestion(paper_id=1, question_id=4, sort_order=1, score=5),
                m.Test(id=2, title="正式", test_type="formal_exam", paper_id=1, status="published"),
            ])
            await db.commit()
            with pytest.raises(ForbiddenException):
                await options(db, secretary, 2, 7, weekly=True, topic_id="point:1")
            data = await options(db, secretary, 1, 7, weekly=True, topic_id="point:1")
            assert data["members"] == 1
            assert [item["id"] for item in data["questions"]] == [3, 6]
            assert [item["difficulty"] for item in data["questions"]] == ["easy", "hard"]
            assert [(item["id"], item["linked"]) for item in data["articles"]] == [(1, True), (4, False)]
            missing = await options(db, secretary, 1, 7, weekly=True, topic_id="point:99")
            assert not missing["questions"] and not any(item["linked"] for item in missing["articles"])
            assert not (await options(db, secretary, 1, 7, weekly=True))["questions"]
            session = await db.get(m.Test, 2)
            session.start_time, session.end_time = now + timedelta(days=4), now + timedelta(days=5)
            db.add(m.TestAssignment(test_id=2, assignee_type="user", assignee_id=2))
            await db.commit()
            windows = (await options(db, secretary, 1, 7, weekly=True))["windows"]
            assert windows == [dict(start=session.start_time, end=session.end_time)]
            regular = await options(db, secretary, 1, 7)
            assert not regular["windows"]
            assert regular["questions"][0]["id"] == 1 and "linked" not in regular["articles"][0]
            await _check_drafts(db, secretary)
    finally:
        await engine.dispose()


async def _check_drafts(db, secretary):
    app = FastAPI()
    for module in (teaching_week, tasks, papers, tests, teaching_followup):
        app.include_router(module.router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: secretary

    @app.exception_handler(AppException)
    async def domain_error(request, exc):
        return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        route = "/admin/teaching-week/options?topic_id=point:1&org_id="
        assert (await client.get(route + "2")).status_code == 403
        catalog = (await client.get(route + "1")).json()
        assert catalog["weekly_scope"] == {"org_id": 1, "topic_id": "point:1"}
        assert catalog["members"] == 1 and catalog["audience_count"] == 2
        article = catalog["articles"][0]["id"]
        question = catalog["questions"][0]["id"]

        async def save(path, **fields):
            result = await client.post(f"/{path}/", json=fields)
            assert result.status_code in (200, 201), result.text
            row = result.json()
            assert row["status"] == "draft"
            detail = (await client.get(f"/{path}/{row['id']}")).json()
            assert detail["status"] == "draft"
            return detail

        day = today() + timedelta(days=1)
        task = await save("tasks", title="阅读巩固任务", description="专题", content_ids=[article],
                          org_id=1, is_mandatory=False, start_date=str(day), end_date=str(day+timedelta(days=6)))
        assert task["assigned_by"] == secretary.id and task["org_id"] == 1
        assert [c["content_id"] for c in task["content_items"]] == [article]
        paper = await save("papers", title="专项练习卷", duration_minutes=30, pass_score=3,
                           question_ids=[dict(question_id=question, score=5)])
        assert paper["created_by"] == secretary.id
        assert [q["question_id"] for q in paper["questions"]] == [question]
        assert (await client.put(f"/papers/{paper['id']}/status", json={"status": "published"})).status_code == 200
        # A published paper has no learners until a separate practice is scheduled and confirmed.
        summary = "/admin/teaching-followups/summary"
        assert (await client.get(summary)).json()["pending_count"] == 0
        practice = await save("tests", title="专项练习", paper_id=paper["id"], test_type="practice",
                              max_attempts=1, assignee_type="org", assignee_ids=[1],
                              start_time=f"{day}T09:00:00", end_time=f"{day}T11:00:00")
        assert practice["test_type"] == "practice" and practice["created_by"] == secretary.id
        assert [(a["assignee_type"], a["assignee_id"]) for a in practice["assignments"]] == [("org", 1)]
        assert (await client.get(summary)).json()["pending_count"] == 0
        route = "/admin/teaching-followups/publish"
        payload = dict(activity_id=practice["id"], org_id=1, topic_id="point:1", kind="exam", expected_members=1,
                       track=True, expected_audience=catalog["audience_key"], preview=dict(title="专项练习",
                       ids=[question], paper_id=paper["id"], minutes=30,
                       start=f"{day} 09:00:00", end=f"{day} 11:00:00"))
        assert (await client.post(route, json=payload)).status_code == 422
        published = await client.post(route, json=dict(payload, confirmed=True))
        assert published.status_code == 200, published.text
        assert (await client.get(summary)).json()["pending_count"] == 1
        assert (await client.post(route, json=dict(payload, confirmed=True))).status_code == 409
        assert (await client.get(f"/tasks/{task['id']}")).json()["status"] == "draft"
