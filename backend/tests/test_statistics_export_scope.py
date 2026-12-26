"""Exercise the statistics export route and read the produced workbook entirely in memory."""

from datetime import datetime
from io import BytesIO
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import models as m
from app.api.v1 import statistics
from app.database import Base
from app.dependencies import get_current_user, get_db


@pytest.mark.asyncio
async def test_export_scope_and_metrics():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            await _seed(db)
            app = FastAPI()
            app.include_router(statistics.router)
            actor = SimpleNamespace(role="branch_secretary", org_id=1, status="active")
            app.dependency_overrides[get_current_user] = lambda: actor
            app.dependency_overrides[get_db] = lambda: db

            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                async def export(org_id=None):
                    params = {} if org_id is None else {"org_id": org_id}
                    response = await client.get("/statistics/export", params=params)
                    assert response.status_code == 200
                    return load_workbook(BytesIO(response.content))

                assert (await client.get("/statistics/export?org_id=2")).status_code == 403
                branch = await export()
                assert branch.sheetnames == ["概览", "学习统计", "考试统计", "考试列表", "学员概况"]
                assert all("一支部" in sheet["A1"].value for sheet in branch)
                for sheet in branch:
                    for row in sheet.iter_rows():
                        for cell in row:
                            assert cell.data_type != "f"
                            assert all(text not in str(cell.value) for text in
                                       ["二支部", "外部", "停用用户", "管理员", "private-account"])
                metrics = {row[0]: row[1] for row in branch["概览"].values}
                assert metrics["学员总数"] == 101
                assert metrics["正式考试计分人次"] == 1
                assert metrics["正式考试平均分"] == metrics["正式考试通过率"] == 0
                assert metrics["学习记录完成率"] == 1

                tests = branch["考试列表"]
                exams = {row[0]: row for row in list(tests.values)[2:]}
                assert set(exams) == {"=1+1", "学习练习", "未交卷"}
                assert exams["=1+1"][3] == datetime(2026, 2, 2, 0, 0)
                assert exams["=1+1"][-3:] == (0, 1, 0)
                assert exams["学习练习"][-1] == "不适用"
                assert exams["未交卷"][-3:] == ("—", 0, "—")
                students = branch["学员概况"]
                assert students.auto_filter.ref == "A2:M103"
                rows = {row[0]: row for row in list(students.values)[2:]}
                assert set(rows) == set(range(1, 102))
                assert rows[1][1] == "=2+2"
                assert rows[1][7] == "—"
                assert rows[1][8] == datetime(2026, 2, 2, 0, 0)
                assert rows[1][-4:] == (1, 0, 0, 1)
                assert rows[2][-4:] == (0, "—", "—", 0)

                actor.role = "admin"
                school = await export()
                assert "全校" in school["概览"]["A1"].value
                assert school["学员概况"].max_row == 104
                assert "外部考试" in [r[0] for r in school["考试列表"].values]
                selected = await export(2)
                assert selected["学员概况"].max_row == 3
                assert selected["学员概况"]["B3"].value == "外部学员"
                assert selected["概览"]["B6"].value == "—"
                actor.role = "member"
                assert (await client.get("/statistics/export")).status_code == 403
    finally:
        await engine.dispose()


async def _seed(db):
    # More than one page of learners, including duplicate durations and a branch secretary.
    for uid in range(1, 105):
        name = {1: "=2+2", 102: "外部学员", 103: "管理员", 104: "停用用户"}.get(uid, f"学员{uid}")
        db.add(m.User(id=uid, username=f"private-account{uid}", password_hash="unused", real_name=name,
                      role={101: "branch_secretary", 103: "admin"}.get(uid, "member"),
                      status="inactive" if uid == 104 else "active", org_id=2 if uid == 102 else 1))
    created = datetime(2026, 2, 1, 16, 0)
    db.add_all([
        m.Organization(id=1, name="一支部", org_code="B1", org_type="branch"),
        m.Organization(id=2, name="二支部", org_code="B2", org_type="branch"),
        m.LearningContent(id=1, title="=3+3", status="published", content_type="article", is_public=True),
        m.LearningRecord(user_id=1, content_id=1, status="completed", duration_seconds=123,
                         started_at=created, updated_at=created),
        m.ExamPaper(id=1, title="=4+4", total_score=50, pass_score=30, duration_minutes=10),
        m.ExamPaper(id=2, title="外部试卷", total_score=50, pass_score=30, duration_minutes=10),
    ])
    for tid, title in enumerate(["=1+1", "学习练习", "未交卷", "外部考试"], 1):
        db.add(m.Test(id=tid, title=title, test_type="practice" if tid == 2 else "formal_exam",
                      paper_id=2 if tid == 4 else 1, created_at=created, status="published"))
        db.add(m.TestAssignment(test_id=tid, assignee_type="org", assignee_id=2 if tid == 4 else 1))
    for tid, uid, score, passed in [(1, 1, 0, False), (2, 1, 40, None), (4, 102, 50, True)]:
        db.add(m.TestResult(test_id=tid, user_id=uid, total_score=score, max_score=50,
                            submit_time=created, status="graded", is_passed=passed))
    await db.commit()
