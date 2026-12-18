"""Check the NLP endpoint against the actual mini program endpoints."""
import asyncio
from datetime import datetime, timedelta, timezone

import httpx
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import database, models as m
from app.api.v1.ai import router
from app.api.v1.records import router as records
from app.core.exceptions import AppException
from app.dependencies import get_db, get_current_user


def test_leaderboard_queries():
    asyncio.run(check_boards())


async def check_boards():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(database.Base.metadata.create_all)
    async with async_sessionmaker(engine, expire_on_commit=False)() as db:
        users = [m.User(id=i, username=f"u{i}", real_name=f"测试{i}", password_hash="unused",
                        org_id=1 if i < 5 else 2, role=role, status="inactive" if i == 6 else "active")
                 for i, role in enumerate(["admin","member","branch_secretary","member","member","member"], 1)]
        db.add_all(users)
        for i, name in enumerate(["第一党支部","第二党支部"], 1):
            db.add(m.Organization(id=i, name=name, org_code=str(i), org_type="branch"))
        now = datetime.now(timezone.utc)
        for uid, secs in [(2,60), (3,99), (5,120), (6,600)]:
            db.add(m.StudyLog(user_id=uid, content_id=1, seconds=secs, created_at=now))
        db.add(m.LearningRecord(user_id=2, content_id=1, status="completed", started_at=now-timedelta(days=51), completed_at=now-timedelta(days=50)))
        await db.commit()
        app = FastAPI()
        app.include_router(router)
        app.include_router(records)
        app.dependency_overrides[get_db] = lambda: db
        app.dependency_overrides[get_current_user] = lambda: users[0]

        @app.exception_handler(AppException)
        async def domain_error(request, exc):
            return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            async def ask(q, **kwargs):
                response = await client.post("/ai/nl-query", json=dict(query_text=q, **kwargs))
                assert response.status_code == 200, response.text
                return response.json()

            for phrase, period in [("微信小程序那个排行榜","week"), ("本月学习积分排名","month"),
                                   ("小程序个人总榜","all"), ("今日经验值排行","day")]:
                result = await ask(phrase)
                entries = (await client.get(f"/records/leaderboard?period={period}")).json()["entries"]
                assert result["data"] == [
                    dict(名次=e["rank"], 学员=e["real_name"], 组织=e["org_name"], 积分=e["points"],
                         学习分钟=e["study_minutes"], 完成篇数=e["completed_count"]) for e in entries]
                assert result["chart_config"]["x_field"] == "学员"
                if period == "week":
                    assert [e["user_id"] for e in entries] == [5, 3, 2, 4]
                org = await ask("查看支部榜", parent_id=result["id"])
                groups = (await client.get(f"/records/leaderboard/orgs?period={period}")).json()["entries"]
                assert org["data"] == [
                    dict(名次=e["rank"], 组织=e["org_name"], 人均积分=e["avg_points"], 总积分=e["total_points"],
                         人数=e["member_count"], 学习分钟=e["total_minutes"], 完成篇数=e["completed_count"]) for e in groups]
                assert org["chart_config"]["key"] == "人均积分"
                assert (await ask("重查", replay_id=org["id"]))["data"] == org["data"]
                assert (await ask("查看个人榜前1名", parent_id=org["id"]))["data"] == result["data"][:1]
            grouped = await ask("本月支部排行榜前二十名")
            config = grouped["chart_config"]
            assert (config["board"], config["limit"], config["period"]) == ("org", 20, "month")
            branch = config["org_by_rank"]["1"]
            members = await ask("查看个人榜", parent_id=grouped["id"], org_id=branch)
            assert {r["组织"] for r in members["data"]} == {grouped["data"][0]["组织"]}
            assert members["chart_config"]["period"] == "month"
            assert members["chart_config"]["scoped"]
            everyone = await ask("查看全部个人榜", parent_id=members["id"])
            assert len(everyone["data"]) == 4
            assert not everyone["chart_config"].get("scoped")
            shorter = await ask("前两名", parent_id=members["id"])
            assert shorter["data"] == members["data"][:2]
            assert shorter["chart_config"]["limit"] == 2
            changed = await ask("今天 TOP 1", parent_id=grouped["id"])
            assert changed["filters"] == ["微信小程序", "今日", "支部榜"]
            assert len(changed["data"]) == 1
            assert (await ask("个人榜前一百名"))["chart_config"]["limit"] == 100
            own = await ask("本组织个人榜")
            assert len(own["data"]) == 3
            assert (await ask("第二党支部的积分榜"))["data"][0]["学员"] == "测试5"
            assert (await ask("本月活跃学员排名", parent_id=own["id"]))["chart_config"]["key"] == "有效秒数"
            for q in ["上月积分榜", "本月本周积分榜", "积分榜前一百零一名", "排行榜前101名", "查询排行榜手机号"]:
                assert (await client.post("/ai/nl-query", json=dict(query_text=q))).status_code == 400
            app.dependency_overrides[get_current_user] = lambda: users[1]
            assert (await client.post("/ai/nl-query", json=dict(query_text="排行榜"))).status_code == 403
    await engine.dispose()
