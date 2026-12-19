"""Exercise the secretary's assistant through FastAPI with an in-memory organization tree."""
import asyncio
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import database, models as m
from app.api.v1.ai import router
from app.api.v1.papers import router as papers_router
from app.api.v1.tests import router as exams_router
from app.core.exceptions import AppException
from app.dependencies import get_current_user, get_db


@asynccontextmanager
async def assistant():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(database.Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            for i, name in enumerate(("第一党支部", "第二党支部", "第三党支部"), 1):
                db.add(m.Organization(id=i, name=name, org_code=str(i), org_type="branch",
                                      parent_id=1 if i == 2 else None))
            users = [
                m.User(id=i, username=f"u{i}", real_name=name, org_id=org_id,
                       password_hash="unused", role=role, status="active")
                for i, (name, org_id, role) in enumerate([
                    ("支书", 1, "branch_secretary"), ("甲同学", 1, "member"),
                    ("乙同学", 2, "member"), ("丙同学", 3, "member"),
                ], 1)
            ]
            db.add_all(users)
            await db.commit()
            app = FastAPI()
            app.include_router(router)
            app.include_router(papers_router)
            app.include_router(exams_router)
            app.dependency_overrides[get_db] = lambda: db
            app.dependency_overrides[get_current_user] = lambda: users[0]

            @app.exception_handler(AppException)
            async def handle_error(request, exc):
                return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)

            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                         base_url="http://test") as client:
                yield client, db, users[0]
    finally:
        await engine.dispose()


async def ask(client, question, **options):
    response = await client.post("/ai/nl-query", json=dict(query_text=question, **options))
    assert response.status_code == 200, response.text
    return response.json()


def test_paper_status_is_filtered_before_pagination():
    async def check():
        async with assistant() as (client, db, _):
            for i, status in enumerate(("published", "draft", "archived", "draft"), 1):
                db.add(m.ExamPaper(id=i, title=f"卷{i}", status=status, total_score=10,
                                   pass_score=6, duration_minutes=30, created_by=1))
            await db.commit()
            page = (await client.get("/papers/?status=published&page_size=1")).json()
            assert page["total"] == 1
            assert [paper["id"] for paper in page["items"]] == [1]
            assert (await client.get("/papers/?status=draft")).json()["total"] == 2
            assert (await client.get("/papers/")).json()["total"] == 4

    asyncio.run(check())


def test_exam_draft_is_private_until_published_and_kept_in_history_after_ending():
    async def check():
        async with assistant() as (client, db, secretary):
            db.add(m.Test(id=1, title="本支部考试", created_by=secretary.id,
                          test_type="formal_exam", status="draft", assignments=[
                              m.TestAssignment(assignee_type="org", assignee_id=1),
                              m.TestAssignment(assignee_type="user", assignee_id=2),
                          ]))
            await db.commit()
            member = await db.get(m.User, 2)
            from app.core.pagination import PaginationParams
            from app.services.test_service import get_user_tests

            async def student_list():
                return await get_user_tests(db, member.id, member.org_id, PaginationParams(page=1, page_size=10))

            assert (await student_list())["total"] == 0
            for status in ("published", "ended"):
                saved = await client.put("/tests/1/status", json={"status": status})
                assert saved.status_code == 200, saved.text
                page = await student_list()
                assert page["total"] == 1
                assert [(exam.id, exam.status) for exam in page["items"]] == [(1, status)]

    asyncio.run(check())


def test_exam_publishing_rechecks_all_assigned_organizations_and_people():
    async def check():
        async with assistant() as (client, db, secretary):
            for i, recipients in enumerate(([], [("org", 1), ("org", 3)],
                                            [("user", 2), ("user", 3), ("user", 4)]), 1):
                db.add(m.Test(id=i, title=f"草稿{i}", created_by=secretary.id,
                              test_type="formal_exam", status="draft", assignments=[
                                  m.TestAssignment(assignee_type=kind, assignee_id=uid)
                                  for kind, uid in recipients
                              ]))
            await db.commit()
            for i in range(1, 4):
                result = await client.put(f"/tests/{i}/status", json={"status": "published"})
                assert result.status_code == 403
                assert (await db.get(m.Test, i)).status == "draft"

    asyncio.run(check())


def test_own_branch_and_followup():
    async def check():
        async with assistant() as (client, _, _):
            orgs = (await client.get("/ai/assistant/options")).json()
            assert {org["id"] for org in orgs} == {1, 2}
            records = await ask(client, "近7天学习时长")
            assert {row["学员"] for row in records["data"]} == {"支书", "甲同学", "乙同学"}
            child = await ask(client, "第二党支部学习时长")
            assert [row["学员"] for row in child["data"]] == ["乙同学"]
            board = await ask(client, "看看本周个人积分榜", parent_id=child["id"])
            assert [row["学员"] for row in board["data"]] == ["乙同学"]
            own = await ask(client, "本支部积分榜", parent_id=board["id"])
            assert {row["学员"] for row in own["data"]} == {"支书", "甲同学"}
            assert "查看支部榜" not in own["suggested_questions"]
            for suggestion in own["suggested_questions"]:
                followup = await ask(client, suggestion, parent_id=own["id"])
                assert {r["组织"] for r in followup["data"]} == {"第一党支部"}
            direct = await ask(client, "本组织学员学习时长", parent_id=child["id"])
            assert {row["学员"] for row in direct["data"]} == {"支书", "甲同学"}
            assert (await client.post("/ai/nl-query", json={"query_text": "全校积分榜"})).status_code == 403
            assert (await client.post("/ai/nl-query", json={"query_text": "查看支部榜"})).status_code == 400
    asyncio.run(check())


def test_history_tracks_current_scope_before_limiting_results():
    async def check():
        async with assistant() as (client, db, secretary):
            result = await ask(client, "本支部学员学习时长")
            rid = result["id"]
            url = f"/ai/nl-query/history/{rid}"
            assert (await client.put(url + "/favorite")).status_code == 200
            db.add_all([m.AiNlQueryLog(
                user_id=secretary.id, query_text="其他任期", response_data={},
                query_params={"assistant_scope": [3], "verified": True},
            ) for _ in range(51)])
            await db.commit()
            history = (await client.get("/ai/nl-query/history")).json()
            assert [entry["id"] for entry in history] == [rid]
            assert history[0]["favorite"] and history[0]["available"]
            secretary.org_id = 3
            await db.commit()
            assert len((await client.get("/ai/nl-query/history")).json()) == 50
            assert (await client.put(url + "/favorite")).status_code == 403
            assert (await client.delete(f"/ai/nl-query/{rid}")).status_code == 403
            for key in ("replay_id", "parent_id"):
                request = {"query_text": "今天学习时长", key: rid}
                assert (await client.post("/ai/nl-query", json=request)).status_code == 403
            secretary.org_id = 1
            await db.commit()
            assert (await client.get(url)).status_code == 200
            assert (await client.delete(f"/ai/nl-query/{rid}")).status_code == 200
            assert (await client.get("/ai/nl-query/history")).json() == []
    asyncio.run(check())
