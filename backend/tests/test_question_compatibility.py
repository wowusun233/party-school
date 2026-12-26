"""回归原有 Excel 模板、题库批量导入和学员自主练习。"""
import httpx
import pytest
from sqlalchemy import func, select

from app import models as m
from app.core.security import create_access_token
from app.main import app
from test_policy_workflow import api

pytestmark = pytest.mark.asyncio


async def test_every_template_example_can_be_imported(api):
    auth = {"Authorization": "Bearer " + create_access_token({"sub": "1"})}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), headers=auth,
                                 base_url="http://test/api/v1") as client:
        template = await client.get("/questions/template")
        assert template.status_code == 200
        imported = await client.post("/questions/batch-import", files={"file": ("题库.xlsx", template.content)})
        assert imported.status_code == 200
        assert imported.json() == {"total": 4, "success": 4, "errors": []}
    assert (await api("/questions/"))["total"] == 5


async def test_empty_practice_never_creates_a_score_and_legacy_submission_still_works(api):
    for body in ({}, {"question_ids": [], "answers": {}}, {"question_ids": [1, 1]},
                 {"question_ids": ["invalid"]}, {"question_ids": [1], "answers": None}):
        await api("/questions/practice/submit", body, uid=2, status=400)
    async with api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(m.TestResult)) == 0
    legacy = await api("/questions/practice/submit", {"answers": {"1": "A"}}, uid=2)
    assert legacy["total"] == legacy["correct"] == 1
