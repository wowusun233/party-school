"""Weekly management report boundaries: authorization, redaction, inference and fallback."""
import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import FastAPI
from app.api.v1 import router
from app.dependencies import get_current_user, get_db


def report():
    return dict(
        week_key="2026-12-21", org_id=None, scope_name="测试校", members=11,
        as_of="2026-12-25T13:15:00+08:00", organizations=[dict(id=2, name="组织原名")],
        learning=dict(participants=0, duration_seconds=0, completed=0,
                      self_study=dict(participants=0, duration_seconds=0, completed=0)),
        tasks=dict(done=31, total=50, previous_done=40, previous_total=50, changed=True,
                   items=[dict(title="内部材料")]),
        inactivity=dict(eligible=8, count=2, items=[dict(id=3, name="人员原名")]),
        practice=dict(participants=2, correct=1, attempts=6, limited=True, topics=[
            dict(id="point:9", name="未公开话题", correct=1, participants=2, attempts=6,
                 limited=True, questions=[dict(stem="原题")])]),
    )


def test_unknown_role_cannot_read_or_interpret():
    async def check():
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role="member", id=1)
        app.dependency_overrides[get_db] = lambda: None
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            for path in ("", "/detail", "/interpret", "/options"):
                res = await client.request("POST" if path == "/interpret" else "GET",
                                           "/api/v1/admin/teaching-week" + path)
                assert res.status_code == 403
    asyncio.run(check())


def test_bell_only_returns_the_key_change_and_never_calls_a_model():
    async def check():
        app = FastAPI()
        app.include_router(router)
        user = SimpleNamespace(role="admin", id=1)
        app.dependency_overrides[get_current_user] = lambda: user
        app.dependency_overrides[get_db] = lambda: None
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            with patch("app.services.teaching_week.build_report", new=AsyncMock(return_value=report())) as load, \
                    patch("app.services.teaching_brief._select", new=AsyncMock(side_effect=AssertionError)) as llm:
                res = await client.get("/api/v1/admin/teaching-week")
                assert res.status_code == 200
                assert "no-store" in res.headers["cache-control"]
                summary = res.json()
                assert "下降 18 个百分点" in summary["headline"]
                assert not {"tasks", "learning", "inactivity", "practice", "organizations"}.intersection(summary)
                assert "人员原名" not in res.text
                res = await client.get("/api/v1/admin/teaching-week/detail?org_id=2")
                assert res.json()["tasks"]["done"] == 31
                load.assert_awaited_with(None, user, 2)
                llm.assert_not_called()
    asyncio.run(check())


def test_small_group_only_shows_participation_and_empty_week_no_false_decline():
    from app.services.teaching_brief import brief
    data = report()
    data["tasks"].update(total=0, done=0)
    data["inactivity"].update(count=0)
    overview = brief(data)
    assert "11 人中有 2 人" in overview["headline"]
    assert "未公开话题" not in str(overview)
    assert "%" not in overview["headline"]
    data["practice"].update(participants=0, topics=[], attempts=0)
    empty = brief(data)
    assert empty["focus"] == "empty"
    assert empty["headline"] == "本周暂无资料学习或普通练习记录。"
    assert brief({**data, "members": 0})["headline"] == "当前范围内暂无学员。"


def test_study_without_assignments_leads_even_with_inactive_members():
    from app.services.teaching_brief import brief, interpret
    data = report()
    data["tasks"].update(total=0, done=0)
    data["practice"].update(participants=0, topics=[], attempts=0)
    assert "近 7 天有 2 名学员没有学习记录" in brief(data)["headline"]
    data["learning"]["self_study"].update(participants=3, completed=2, duration_seconds=121)
    data["learning"].update(data["learning"]["self_study"])
    assert brief(data)["focus"] == "learning"
    assert "3 名学员自主学习" in brief(data)["headline"]
    data["learning"].update(participants=4, duration_seconds=150)
    assert "4 名学员参与学习，其中 3 人自主学习" in brief(data)["headline"]
    data["inactivity"]["count"] = 0
    with patch("app.services.teaching_brief._select", new=AsyncMock()) as select:
        assert asyncio.run(interpret(data)) == brief(data)
        select.assert_not_called()


def test_supported_topic_is_traceable():
    from app.services.teaching_brief import brief
    data = report()
    data["tasks"].update(previous_done=30)
    data["inactivity"].update(count=0)
    data["practice"].update(limited=False, participants=8, attempts=12, correct=6)
    data["practice"]["topics"][0].update(limited=False, participants=8, attempts=12, correct=6)
    summary = brief(data)
    assert "50%" in summary["headline"]
    assert summary["topic_id"] == "point:9"


def test_model_receives_only_aggregate_signals_and_cannot_add_unsupported_claims():
    from app.services.teaching_brief import interpret
    data = report()
    with patch("app.services.teaching_brief._select", new=AsyncMock(return_value={
        "focus": "inactivity", "check": "sync"
    })) as select:
        result = asyncio.run(interpret(data))
        assert result["source"] == "ai"
        assert result["focus"] == "inactivity" and "同步" in result["advice"]
        payload = json.dumps(select.call_args.args, ensure_ascii=False)
        for forbidden in ("测试校", "原名", "内部材料", "未公开话题", "point:9", "原题"):
            assert forbidden not in payload
    for bad in (AsyncMock(side_effect=TimeoutError), AsyncMock(return_value={"focus": "practice", "check": "punish"}),
                AsyncMock(return_value=None), AsyncMock(return_value={"focus": [], "check": []})):
        with patch("app.services.teaching_brief._select", new=bad):
            result = asyncio.run(interpret(data))
            assert result["source"] == "local"
            assert result["focus"] == "tasks"
            assert "punish" not in str(result)
