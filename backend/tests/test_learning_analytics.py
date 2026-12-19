"""End-to-end learning analytics checks with isolated, disposable SQLite databases."""
import asyncio
from datetime import timedelta
from io import BytesIO
from unittest.mock import patch, AsyncMock

import httpx
import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from openpyxl import load_workbook
from sqlalchemy import text, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import database, models as m
from app.api.v1.ai import router
from app.api.v1.statistics import router as statistics_router
from app.core.exceptions import AppException, BadRequestException
from app.dependencies import get_db, get_current_user
from app.services.ai_service import ai_service, save_eval_weights, resolve_dimensions
from app.services.learning_metrics import bounds, today, local_day, NAMES
from app.services.learning_query import run, snapshot
from app.services.statistics_service import get_evaluation_report
from app.schemas.ai import NLQueryRequest


def test_migrate_twice():
    async def check():
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as conn:
            await conn.execute(text("CREATE TABLE ai_evaluation_logs(id INTEGER PRIMARY KEY, composite_score REAL)"))
            await conn.execute(text("INSERT INTO ai_evaluation_logs VALUES (1, 68.5)"))
            await conn.execute(text("CREATE TABLE review_items(id INTEGER PRIMARY KEY)"))
            await conn.execute(text("INSERT INTO review_items VALUES (1)"))
        with patch.object(database, "engine", engine):
            await database._migrate_add_columns()
            await database._migrate_add_columns()
        async with engine.begin() as conn:
            assert (await conn.execute(text("SELECT composite_score, dimensions, evidence FROM ai_evaluation_logs"))).one() == (68.5, None, None)
            assert await conn.scalar(text("SELECT review_errors FROM review_items")) == 0
        await engine.dispose()
    asyncio.run(check())


def test_legacy_missing_and_bj_boundary():
    old = m.AiEvaluationLog(dimensions=None, learning_score=0, composite_score=None)
    dims = resolve_dimensions(old)
    assert dims["学习投入度"] == 0
    assert dims["知识掌握度"] is None and dims["学习持续性"] is None
    lo, hi = bounds(today(), today())
    assert local_day(lo) == local_day(hi - timedelta(seconds=1)) == today()
    assert local_day(lo - timedelta(seconds=1)) == today() - timedelta(days=1)


def test_query_api_and_evaluation():
    asyncio.run(check_api())


async def check_api():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(database.Base.metadata.create_all)
    async with async_sessionmaker(engine, expire_on_commit=False)() as db:
        end = today()
        start = end - timedelta(days=6)
        lo, hi = bounds(start, end)
        admin, other, first, second, empty = [
            m.User(id=i, username=f"u{i}", created_at=lo, real_name=name, password_hash="unused",
                   org_id=org, role="admin" if i < 3 else "member")
            for i, (name, org) in enumerate([("管理甲", None), ("管理乙", None), ("张三", 1),
                                             ("李四", 2), ("张三", None)], 1)]
        db.add_all([admin, other, first, second, empty])
        for i in (1, 2):
            db.add(m.Organization(id=i, name=["第一党支部","第二党支部"][i-1], org_code=str(i), org_type="branch"))
            db.add(m.LearningTask(id=i, title="必修专题", org_id=i, status="active", start_date=start, end_date=end-timedelta(days=1)))
            db.add(m.TaskContentItem(task_id=i, content_id=1))
        db.add_all([
            m.LearningContent(id=1, title="专题", content_type="article", status="published"),
            m.LearningRecord(task_id=1, user_id=3, content_id=1, status="completed", started_at=lo, completed_at=lo),
            m.StudyLog(content_id=1, user_id=3, seconds=1000, created_at=lo),
            m.StudyLog(content_id=1, user_id=3, seconds=10, created_at=hi),
            m.Test(id=1, title="练习", test_type="practice"),
            m.Test(id=2, title="考试", test_type="formal_exam"),
            m.Question(id=1, question_type="single_choice", stem="=2+2", options={"A":"4"}, answer="A"),
        ])
        for i, paper in enumerate([1,1,2,2],1):
            db.add(m.TestResult(id=i, user_id=3, test_id=paper, attempt_number=i, status="graded",
                                submit_time=lo+timedelta(hours=i), total_score=0 if i%2 else 8, max_score=10, is_passed=i%2==0))
            db.add(m.TestAnswer(result_id=i, question_id=1, user_answer="A" if not i%2 else "B", is_correct=not i%2))
        await db.commit()
        app = FastAPI()
        app.include_router(router)
        app.include_router(statistics_router)
        from app.api.v1 import tasks, papers, tests, collect
        for module in (tasks, papers, tests, collect):
            app.include_router(module.router)
        app.dependency_overrides[get_db] = lambda: db
        app.dependency_overrides[get_current_user] = lambda: admin

        @app.exception_handler(AppException)
        async def domain_error(request, exc):
            return JSONResponse({"detail":exc.detail}, status_code=exc.status_code)

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            async def query(q, **kw):
                res = await client.post("/ai/nl-query",json=dict(query_text=q, **kw))
                assert res.status_code == 200, res.text
                return res.json()
            r = await query("近7天各支部学习完成率")
            assert [row["任务完成率%"] for row in r["data"]] == [100,0]
            trend = await query("近7天每天学习时长趋势")
            assert trend["chart_config"]["type"] == "line"
            assert [v["有效秒数"] for v in trend["data"]] == [20,0,0,0,0,0,0]
            assert (await query("换成面积图",parent_id=trend["id"]))["chart_config"]["type"] == "area"
            heat = await query("近7天学习时段热力图")
            assert heat["chart_config"]["type"] == "heatmap"
            assert len(heat["data"]) == 168 and sum(v["有效秒数"] for v in heat["data"]) == 20
            assert (await query("近7天学习任务完成率"))["chart_config"]["type"] == "gauge"
            assert (await query("近7天各支部任务完成状态分布"))["chart_config"]["type"] == "stacked"
            assert (await query("本月与上月各支部学习时长对比"))["chart_config"]["type"] == "grouped"
            assert (await query("用饼图展示各支部考试平均分"))["chart_config"]["type"] not in ("pie","ring")
            view_url = f"/ai/nl-query/history/{r['id']}/view"
            selected = await client.post(view_url+"?format=xlsx",json={"indices":[1]})
            sheet = load_workbook(BytesIO(selected.content)).active
            assert sheet.max_row == 2 and sheet["A2"].value == "第二党支部"
            for indices in [[-1],[2],[1,1]]:
                assert (await client.post(view_url+"?format=xlsx",json={"indices":indices})).status_code == 400
            from PIL import Image
            import base64
            buffer = BytesIO()
            Image.new("RGB",(100,60),"blue").save(buffer,format="PNG")
            img = "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()
            exported = await client.post(view_url+"?format=pdf",json={"indices":[0],"png":img})
            assert exported.content.startswith(b"%PDF")
            low = await query("哪个支部最低？",parent_id=r["id"])
            assert low["turn"] == 2 and low["parent_id"] == r["id"]
            assert low["data"] == [r["data"][1]] and "快照" in low["basis"]
            single = await query("哪个支部最高？",parent_id=r["id"],indices=[1])
            assert "无法比较" in single["answer_text"] and single["data"] == low["data"]
            assert "哪个支部最高？" not in single["suggested_questions"]
            assert (await query("按完成率从低到高排序",parent_id=r["id"]))["data"] == r["data"][::-1]
            assert (await query("完成率低于60%的组织",parent_id=r["id"]))["data"] == low["data"]
            scoped = await query("列出这些组织未完成的人",parent_id=r["id"],indices=[0])
            assert scoped["data"] == []
            for bad in ([-1],[2],[0,0]):
                assert (await client.post("/ai/nl-query",json=dict(query_text="哪个支部最高？",
                    parent_id=r["id"],indices=bad))).status_code == 400
            assert (await query("查看剩下的组织",parent_id=low["id"]))["data"] == r["data"][:1]
            assert len((await query("这些组织的考试通过率",parent_id=r["id"]))["data"]) == 2
            assert (await query("为什么这么低？",parent_id=low["id"]))["data"] == low["data"]
            missed = await query("列出这个支部未完成的人",parent_id=low["id"])
            assert [row["学员"] for row in missed["data"]] == ["李四"]
            assert (await query("这些人的学习时长",parent_id=missed["id"]))["data"][0]["学员"] == "李四"
            assert (await query("近7天一支部考试通过率"))["data"][0]["通过率%"] == 100
            assert (await query("近7天一支部练习正确率"))["data"][0]["正确率%"] == 0
            assert (await query("近7天一支部学习时长"))["data"][0]["有效秒数"] == 20
            assert len((await query("张三的六维画像"))["choices"]) == 2
            who = await query("张三的六维画像",user_id=3)
            assert who["data"][0]["学员"] == "张三"
            assert await db.scalar(select(m.AiEvalWeightConfig)) is None
            errors = await query("近7天错题错误率")
            url = f"/ai/nl-query/history/{errors['id']}"
            assert (await client.put(url+"/favorite")).status_code == 200
            assert (await client.get(url)).json()["data"] == errors["data"]
            assert (await client.get(url+"/export?format=pdf")).content.startswith(b"%PDF")
            xlsx = (await client.get(url+"/export?format=xlsx")).content
            cell = load_workbook(BytesIO(xlsx)).active["A2"]
            assert cell.value == "=2+2" and cell.data_type == "s"
            for q in ("查学员手机号", "2026-13-32的考试通过率", "SELECT 学习时长"):
                assert (await client.post("/ai/nl-query",json={"query_text":q})).status_code == 400
            app.dependency_overrides[get_current_user] = lambda: other
            assert (await client.post(view_url+"?format=xlsx",json={"indices":[0]})).status_code == 404
            assert (await client.get(url)).status_code == 404
            assert (await client.get(url+"/export?format=xlsx")).status_code == 404
            app.dependency_overrides[get_current_user] = lambda: first
            assert (await client.post("/ai/nl-query",json={"query_text":"学习时长"})).status_code == 403
            weights = dict.fromkeys(NAMES,0)
            with pytest.raises(BadRequestException):
                await save_eval_weights(db,weights)
            await save_eval_weights(db,dict(weights,exam_performance=100))
            with patch("app.services.ai_service.call_evaluation_api",AsyncMock(side_effect=TimeoutError)):
                res = await client.post("/ai/evaluation/me", json={"start_date":str(start),"end_date":str(end)})
                assert res.status_code == 200, res.text
                report = res.json()
                assert report["mode"] == "local" and report["composite_score"] == 87
                assert report["evidence"]["sufficiency"] == "样本不足"
                assert report["dimensions"]["知识掌握度"] == 0
                blank = await ai_service.generate_evaluation(db,empty.id,start,end)
                assert blank["composite_score"] is None and all(x is None for x in blank["dimensions"].values())
                assert (await client.get(f"/ai/evaluation/history/{blank['id']}/pdf")).status_code == 404
                assert (await client.get(f"/ai/evaluation/history/{report['id']}/pdf")).content.startswith(b"%PDF")
                live = await run(db,admin,NLQueryRequest(query_text="近7天一支部张三的六维画像"))
                assert live["data"][0]["综合分"] == report["composite_score"]
                await save_eval_weights(db,dict(weights,knowledge=100))
                new = await ai_service.generate_evaluation(db,first.id,start,end)
                assert new["composite_score"] == 0
                assert (await snapshot(db,admin,live["id"])).response_data["data"][0]["综合分"] == 87
                refreshed = await run(db,admin,NLQueryRequest(query_text="重新查询",replay_id=live["id"]))
                assert refreshed["data"][0]["综合分"] == 0
                saved = await get_evaluation_report(db,report["id"])
                history = (await client.get("/ai/evaluation/history")).json()["evaluations"]
                assert saved["dimensions"] == history[1]["dimensions"] == report["dimensions"]
                assert saved["evidence"]["weights"]["exam_performance"] == 100
                assert saved["composite_score"] == 87
                app.dependency_overrides[get_current_user] = lambda: admin
                latest = await query("一支部最新有效报告")
                average = await query("一支部历史平均分")
                for mode, answer, score in [(True, latest, 0), (False, average, 43.5)]:
                    rank = await client.get("/statistics/ranking",params={"latest":mode})
                    assert rank.status_code == 200, rank.text
                    assert rank.json()["items"][0]["composite_score"] == answer["data"][0]["综合分"] == score
                assert (await client.put("/statistics/eval-weights",json=dict(weights, knowledge=True))).status_code == 422
                assert (await client.put("/statistics/eval-weights",json=dict(weights, engagement=101))).status_code == 400
                assert (await client.put("/statistics/eval-weights",json=dict(weights, overall_quality=100))).status_code == 200
                chart = await query("近7天各支部学习时长环比")
                assert chart["data"][0]["变化"] == 20
                secretary = m.User(id=6, username="sec", real_name="支书", password_hash="unused",
                                   role="branch_secretary", status="active", org_id=2)
                app.dependency_overrides[get_current_user] = lambda: secretary
                assert (await client.get(f"/statistics/ranking/report/{report['id']}")).status_code == 404
                assert (await client.get(f"/ai/evaluation/history/{report['id']}/pdf")).status_code == 404
                assert (await client.get("/ai/nl-query/history")).json() == []
                assert (await client.get("/ai/assistant/options")).json() == [{"id":2,"name":"第二党支部"}]
                assert (await client.get("/ai/assistant/options?org_id=1")).status_code == 403
                options = await client.get("/ai/assistant/options?org_id=2")
                assert options.status_code == 200, options.text
                assert options.json()["members"] == 1
                own = await query("近7天学员学习时长")
                assert [row["学员"] for row in own["data"]] == ["李四"]
                assert (await client.post("/ai/nl-query", json={"query_text":"学习时长","org_id":1})).status_code == 403
                assert (await client.post("/ai/nl-query", json={"query_text":"学习时长","user_id":3})).status_code == 403
                assert (await client.get(f"/ai/nl-query/history/{own['id']}")).status_code == 200
                assert (await client.get("/collect/sources")).status_code == 403
                db.add_all([secretary,
                    m.LearningContent(id=2, title="零阅读", content_type="article", status="published"),
                    m.LearningContent(id=3, title="不公开草稿", content_type="article", status="draft"),
                    m.LearningRecord(user_id=4, content_id=1, status="completed", started_at=lo, completed_at=lo),
                    m.StudyLog(content_id=1, user_id=4, seconds=6, created_at=lo),
                    m.StudyLog(content_id=1, user_id=4, seconds=8, created_at=lo)])
                await db.commit()
                recommendations = (await client.get("/ai/assistant/options?org_id=2")).json()
                assert recommendations["members"] == 1
                assert [(r["id"],r["readers"]) for r in recommendations["articles"]] == [(2,0),(1,1)]
                async def lifecycle(path, fields, status):
                    res = await client.post(path+"/", json=fields)
                    assert res.status_code in (200,201), res.text
                    draft = res.json()
                    assert draft["status"] == "draft"
                    detail = await client.get(f"{path}/{draft['id']}")
                    assert detail.status_code == 200, detail.text
                    url = f"{path}/{draft['id']}/status"
                    result = await client.put(url,json={"status":status})
                    assert result.status_code == 200, result.text
                    assert result.json()["status"] == status
                    return draft["id"]
                await lifecycle("/tasks",dict(title="阅读任务", content_ids=[2],org_id=2,
                    start_date=str(end),end_date=str(end+timedelta(days=6))),"active")
                pid = await lifecycle("/papers",dict(title="专题试卷",duration_minutes=30,
                    pass_score=3,question_ids=[dict(question_id=1,score=5)]),"published")
                await lifecycle("/tests",dict(title="专题考试",test_type="formal_exam",paper_id=pid,
                    assignee_type="org",assignee_ids=[2],start_time=str(hi),end_time=str(hi+timedelta(hours=2))),"published")
                after = (await client.get("/ai/assistant/options?org_id=2")).json()
                assert any(w["start"] == hi.isoformat() and
                           w["end"] == (hi + timedelta(hours=2)).isoformat()
                           for w in after["windows"])
                assert all(set(w) == {"start", "end"} for w in after["windows"])
                secretary.org_id = 1
                assert (await client.get(f"/ai/nl-query/history/{own['id']}/export?format=xlsx")).status_code == 403
                assert (await client.get("/ai/nl-query/history")).json() == []
    await engine.dispose()

def test_formal_exam_visibility_and_snapshot():
    async def check():
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as conn:
            await conn.run_sync(database.Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            start = today() - timedelta(days=5)
            lo, _ = bounds(start, today())
            legacy = m.AiEvaluationLog(user_id=1, evaluation_period_start=start, evaluation_period_end=today(),
                                       created_at=lo+timedelta(days=2), dimensions={"考试表现力":0,"学习投入度":8})
            db.add_all([m.User(id=1, username="zero", created_at=lo, real_name="零分学员", password_hash="unused"),
                        m.Test(id=1,title="练习",test_type="practice"),
                        m.Test(id=2,title="正式",test_type="formal_exam"), legacy])
            for i, paper, day, status in [(1,1,1,"graded"), (2,2,1,"in_progress"),
                                          (3,2,-1,"graded"), (4,2,3,"graded")]:
                db.add(m.TestResult(id=i, user_id=1, test_id=paper, attempt_number=i,
                                    status=status, submit_time=lo+timedelta(days=day), total_score=0, max_score=100,
                                    is_passed=False))
            await db.commit()
            with patch("app.services.ai_service.call_evaluation_api", AsyncMock(side_effect=TimeoutError)):
                before = await ai_service.generate_evaluation(db,1,start,start+timedelta(days=2))
                after = await ai_service.generate_evaluation(db,1,start,today())
            assert before["evidence"]["exam_count"] == 0
            assert before["dimensions"]["考试表现力"] is None
            assert after["evidence"]["exam_count"] == 1 and after["dimensions"]["考试表现力"] == 0
            history = (await ai_service.get_evaluation_history(db,1))["evaluations"]
            by_id = {row["id"]: row for row in history}
            for rid in [legacy.id, before["id"], after["id"]]:
                admin = await get_evaluation_report(db,rid)
                assert admin["dimensions"] == by_id[rid]["dimensions"]
                assert ("考试表现力" in admin["dimensions"]) == (rid == after["id"])
            assert legacy.dimensions["考试表现力"] == 0
        await engine.dispose()
    asyncio.run(check())

def test_new_member_period_and_weight_normalization():
    from app.services.learning_metrics import evaluate, collect

    async def check():
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as conn:
            await conn.run_sync(database.Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            end = today()
            joined = bounds(end-timedelta(days=1),end)[0]
            user = m.User(id=1, username="new", real_name="新学员", password_hash="unused", created_at=joined)
            db.add(user)
            await db.commit()
            report = await ai_service.generate_evaluation(db,1)
            assert report["period_start"] == end-timedelta(days=6)
            assert report["evidence"]["eligible_days"] == 2
            assert report["dimensions"]["考试表现力"] is report["dimensions"]["知识掌握度"] is None
            assert report["composite_score"] is None
            again = await ai_service.generate_evaluation(db,1,reuse=True)
            assert again["id"] == report["id"]
            facts = (await collect(db,[user],end-timedelta(days=89),end))[1]
            assert facts["days"] == facts["gap"] == 2
            facts.update(active=1, exams=[92], exam_average=92, exam_count=1)
            _,_,ev = evaluate(facts,dict(zip(NAMES,[20,30,20,15,9,6])))
            exam = next(d for d in ev["details"] if d["name"]=="考试表现力")
            assert ev["denominator"] == 44 and exam["effective_weight"] == 34.09
            assert exam["score"] == 92 and exam["contribution"] == 31.36
        await engine.dispose()
    asyncio.run(check())


def test_snapshot_ties_and_null_values():
    from types import SimpleNamespace
    from app.services.query_followup import derive
    previous = SimpleNamespace(
        query_params={"context":dict(kind="完成", entity="org", group=True, row_ids=[1,2,3])},
        response_data={"data":[{"组织":name,"任务完成率%":value} for name,value in
                               [("甲",0),("乙",0),("丙",None)]], "chart_config":{"key":"任务完成率%"}})
    context, result = derive(previous,[0,1,2],"哪个支部最低？")
    assert context["row_ids"] == [1,2] and context["selected"] is None
    assert "并列" in result["answer_text"] and "哪个支部最高？" not in result["suggested_questions"]
    assert derive(previous,[0,1,2],"列出暂无数据的组织")[0]["row_ids"] == [3]
    assert derive(previous,[0,2],"换成表格")[1]["stats"] == {"有效记录":1}
