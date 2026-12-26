"""跨服务验收，使用隔离的 SQLite 内存库。"""
import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.models as m
from app.api.v1.auth import _build_profile
from app.database import Base
from app.services.ai_service import ai_service, cited_sources
from app.services.learning_metrics import today, bounds
from app.services.participation import organization_stats
from app.services.record_service import progress_facts, remaining_text, get_leaderboard, heartbeat
from app.services.review_service import get_summary
from app.services.statistics_service import get_evaluation_ranking, get_evaluation_report
from app.services.task_state import task_state
from app.schemas.record import RecordResponse


def test_duration_edges():
    c = SimpleNamespace(content_type="article", body_text="<p>" + "文"*12000 + "</p>")
    r = SimpleNamespace(read_ratio=1, duration_seconds=7)
    assert progress_facts(c)["required_seconds"] == 240
    assert remaining_text(progress_facts(c)) == "约需4分钟"
    assert remaining_text(progress_facts(c, r)) == "还需3分53秒"
    r.duration_seconds = 195
    assert remaining_text(progress_facts(c, r)) == "还需45秒"
    r.duration_seconds, r.read_ratio = 240, .8999
    assert remaining_text(progress_facts(c, r)) == "请继续阅读正文"
    r.read_ratio = .9
    assert progress_facts(c, r)["is_completed"]
    c.body_text = "<style>abc</style><p>" + " 字&nbsp;\u200b"*330 + "</p>"
    assert progress_facts(c)["target_seconds"] == 11
    assert progress_facts(c)["required_seconds"] == 9
    c.body_text = ""
    assert progress_facts(c)["target_seconds"] == 10
    c.content_type, c.video_duration = "video", 301
    assert progress_facts(c, r)["remaining_seconds"] == 1


def test_state_and_sources():
    t = SimpleNamespace(status="active", start_date=None, end_date=today()-timedelta(days=17))
    assert task_state(t)["label"] == "已逾期17天，可补学"
    t.allow_makeup = False
    assert not task_state(t)["can_study"]
    t.start_date = today()+timedelta(days=2)
    assert task_state(t)["code"] == "upcoming"
    t.status = "closed"
    assert task_state(t)["code"] == "closed"
    assert task_state(t, True)["code"] == "completed"
    refs = [{"content_id":i} for i in (2,12,8)]
    assert cited_sources("内容编号2",refs) == []
    assert cited_sources("依据[3]",refs) == [{"content_id":8, "number":3}]


def test_personal_consistency():
    asyncio.run(scenario())


async def scenario():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with async_sessionmaker(engine, expire_on_commit=False)() as db:
        end = today()
        start = end - timedelta(days=89)
        lo, _ = bounds(end, end)
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        users = [m.User(id=i, username=f"member{i}", created_at=lo-timedelta(days=90), real_name=f"同学{i}", password_hash="unused",
                        org_id=1 if i < 6 else 2, status="inactive" if i==5 else "active",
                        role="admin" if i==4 else "branch_secretary" if i==3 else "member") for i in range(1,7)]
        db.add_all(users)
        db.add(m.Organization(id=1,name="智科251",org_type="branch",org_code="251"))
        for i in (1,2,3):
            db.add(m.LearningContent(id=i,title=f"学习资料{i}",body_text="字"*10000,content_type="article",
                                     is_public=True,status="published"))
            db.add(m.ReviewItem(user_id=1, source_type="content",source_id=i, origin="first_study",
                                first_at=lo-timedelta(days=1), due_at=lo+timedelta(days=i-1)))
        db.add_all([m.Test(id=1,title="考试",test_type="formal_exam"),
                    m.Test(id=2,title="练习",test_type="practice"),
                    m.TestResult(user_id=2,test_id=1,total_score=0,max_score=50,status="graded",submit_time=lo,is_passed=False),
                    m.TestResult(user_id=1,test_id=2,total_score=0,max_score=50,status="graded",submit_time=lo),
                    m.LearningTask(id=1, org_id=1, title="必修课", is_mandatory=True, start_date=start,
                                   end_date=end-timedelta(days=17),status="active"),
                    m.TaskContentItem(task_id=1,content_id=1)])
        await db.commit()
        me = await db.get(m.User, 1, populate_existing=True)
        other = await db.get(m.User, 2, populate_existing=True)
        assert (await _build_profile(me,db))["avg_score"] is None
        assert (await _build_profile(other,db))["avg_score"] == 0
        record = await heartbeat(db,1,1,1,7,1)
        assert RecordResponse.model_validate(record).remaining_seconds == 233
        summary = await get_summary(db,1)
        assert [summary[k] for k in ("due_today","overdue","upcoming","total_pending")] == [1,0,2,3]
        assert (await get_leaderboard(db,me,scope="org"))["total_users"] == 3
        with patch("app.services.ai_service.call_evaluation_api",AsyncMock(side_effect=TimeoutError)):
            report = await ai_service.generate_evaluation(db,1,start,end)
        assert report["dimensions"]["知识掌握度"] is None
        assert report["dimensions"]["任务完成度"] == 0
        ev = report["evidence"]
        assert (ev["org_total"],ev["evaluation_count"],ev["peer_count"],ev["evaluation_rank"]) == (3,1,0,None)
        from app.services.statistics_service import get_overview, get_exam_stats
        from app.services.learning_query import run
        from app.schemas.ai import NLQueryRequest
        result = await run(db, users[3], NLQueryRequest(query_text="智科251有多少人"))
        assert result["data"][0]["人数"] == 3
        assert (await get_overview(db, 1))["avg_score"] == 0
        assert (await get_overview(db, 2))["avg_score"] is None
        assert (await get_exam_stats(db, 1))["score_distribution"][0]["count"] == 1
        assert (await get_evaluation_ranking(db,1))["items"][0]["rank"] is None
        assert (await get_evaluation_report(db, report["id"]))["evidence"]["scored_dimensions"] == ev["scored_dimensions"]
        stats = await organization_stats(db,me,start,end)
        assert (stats["learning_count"],stats["practice_participants"],stats["exam_participants"]) == (1,1,1)

        async def ask(q, user=me, **kwargs):
            r = await ai_service.chat(db,None,[dict(role="user",content=q)],user,**kwargs)
            assert "查询失败" not in r["reply"]
            return r
        with patch.object(ai_service,"_retrieve_or_degrade",AsyncMock()) as rag:
            assert "平均分" in (await ask("我的考试成绩"))["reply"]
            exam = (await ask("我的考试成绩", other))["reply"]
            assert "平均 0 分" in exam and "考试及日期｜得分/满分｜结果" in exam
            assert "｜0/50｜未通过" in exam
            evaluation = (await ask("帮我看看评估报告"))["reply"]
            assert "评估维度｜得分｜实际权重" in evaluation and "任务完成度｜0｜" in evaluation
            assert "评估维度｜得分｜实际权重" in (await ask("我的任务完成度为什么低"))["reply"]
            assert "必修课" in (await ask("还没有完成的任务"))["reply"]
            assert "暂无" in (await ask("我的已完成的学习任务"))["reply"]
            assert "未找到" in (await ask("解读评估",other,report_id=report["id"]))["reply"]
            assert "关注" in (await ask("我还需要提升哪些方面"))["reply"]
            weak = await ask("我哪里学得不好")
            assert len(weak["actions"]) == 3
            body, note = weak["reply"].split("\n\n温馨提示\n")
            assert "重复作答" not in body and ("重复作答" in note or "答题记录不足" in note)
            assert "未来待复习2项" in (await ask("今天有哪些内容要复习"))["reply"]
            task_response = await ask("我的学习任务")
            assert "已逾期17天" in task_response["reply"] and "学习计划" not in task_response["reply"]
            assert all("计划" not in item["label"] for item in task_response["actions"])
            assert "已逾期17天" in (await ask("哪些任务未完成"))["reply"]
            assert "暂无" in (await ask("哪些必修任务快到期？"))["reply"]
            with patch("app.services.review_service.sync_from_records",
                       AsyncMock(side_effect=AssertionError("计划不应创建复习队列"))) as sync_review:
                plan = await ask("根据我的学习任务安排今天的计划")
                assert "今日学习安排" in plan["reply"]
                assert "已到期的1项" in plan["reply"]
                assert "平均 0" not in plan["reply"]
                body, note = plan["reply"].split("\n\n温馨提示\n")
                assert "只计算有效学习时间" not in body and "复习用时" not in body
                assert "只计算有效学习时间" in note and "复习用时" in note
                assert plan["actions"][0]["params"] == {"task_id":1,"content_id":1}
                sync_review.assert_not_awaited()
            for minutes in (5,10,15,30):
                plan = await ask(f"安排{minutes}分钟学习计划")
                assert f"{minutes}分钟学习计划" in plan["reply"]
                assert "3分53秒" in plan["reply"]
                assert plan["actions"][0]["params"] == {"task_id":1,"content_id":1}
            assert "学习资料1" not in (await ask("推荐两篇资料", hidden=(1,)))["reply"]
            rag.assert_not_awaited()
        legacy = m.AiEvaluationLog(user_id=1,evaluation_period_start=start,evaluation_period_end=end,
                    created_at=now,dimensions={"知识掌握度":0,"考试表现力":0},comments="组织内仅1人，自觉性不足。")
        db.add(legacy)
        await db.commit()
        body = await get_evaluation_report(db,legacy.id)
        assert body["dimensions"]["知识掌握度"] is None and "自觉性" not in body["comments"]
        assert legacy.dimensions["知识掌握度"] == 0
    await engine.dispose()


def test_failed_retrieval_is_distinct_from_no_results():
    import json
    from app.services.knowledge.retriever import RetrievalResult

    async def run():
        history = [{"role": "user", "content": "党章有哪些主要内容？"}]
        user = SimpleNamespace(id=1)
        action = {"label": "学习中心", "path": "/pages/learning/learning"}

        async def stream(**kwargs):
            assert not kwargs["chunks"]
            yield "回"
            yield "答"

        with patch.object(ai_service, "_log_chat", AsyncMock()) as log, \
             patch("app.services.knowledge.retrieve", AsyncMock(return_value=RetrievalResult(failed=True))), \
             patch("ai_models.chat_with_assistant", AsyncMock(return_value=("回答", 1))), \
             patch("ai_models.chat_with_assistant_stream", stream), \
             patch("ai_models.generate_actions", AsyncMock(return_value=[action])) as actions:
            response = await ai_service.chat(None, None, history, user=user)
            assert response["reply"].startswith("回答\n\n温馨提示\n知识库查询失败")
            assert not response["sources"]
            wire = ai_service.chat_stream(None, None, history, user=user)
            first = json.loads(await anext(wire))
            assert first == {"type": "delta", "text": "回"}
            actions.assert_not_awaited()
            events = [first] + [json.loads(line) async for line in wire]
            assert [e["type"] for e in events] == ["delta", "delta", "delta", "action", "done"]
            assert "".join(e["text"] for e in events[:-2]) == response["reply"]
            assert [c.args[4] for c in log.await_args_list] == [response["reply"]] * 2
        with patch("app.services.knowledge.retrieve", AsyncMock(return_value=RetrievalResult())):
            assert await ai_service._retrieve_or_degrade(None, "党章", None) == ("", [])

    asyncio.run(run())


def test_tutor_keeps_one_final_note_and_distinguishes_no_match():
    import json

    async def run():
        history = [{"role": "user", "content": "请概括本篇材料"}]
        answer = "原文要点。\n\n温馨提示\n请以教材原文为准。"

        async def stream(**kwargs):
            assert kwargs["body"] == "资料正文"
            yield answer[:9]
            yield answer[9:]

        with patch.object(ai_service, "_load_material", AsyncMock(return_value=("标题", "资料正文"))), \
             patch.object(ai_service, "_retrieve_or_degrade", AsyncMock()) as retrieve, \
             patch.object(ai_service, "_log_chat", AsyncMock()) as log, \
             patch("ai_models.chat_with_context", AsyncMock(return_value=(answer, 1))), \
             patch("ai_models.chat_with_context_stream", stream):
            for chunks in (None, ""):
                retrieve.return_value = (chunks, [])
                response = await ai_service.chat(None, 3, history)
                reply = response["reply"]
                assert reply.startswith(answer) and reply.count("温馨提示") == 1
                if chunks is None:
                    assert reply.endswith("知识库查询失败，本次改用当前资料正文。")
                else:
                    assert reply == answer
                events = [json.loads(line) async for line in ai_service.chat_stream(None, 3, history)]
                assert events[-1]["type"] == "done"
                assert "".join(e["text"] for e in events[:-1]) == reply
                assert [c.args[4] for c in log.await_args_list[-2:]] == [reply, reply]

    asyncio.run(run())


def test_tutor_interruption_does_not_emit_standalone_retrieval_note():
    import json

    async def run():
        async def interrupted(**kwargs):
            yield "开头"
            raise RuntimeError("中断")

        with patch.object(ai_service, "_load_material", AsyncMock(return_value=("标题", "正文"))), \
             patch.object(ai_service, "_retrieve_or_degrade", AsyncMock(return_value=(None, []))), \
             patch.object(ai_service, "_log_chat", AsyncMock()) as log, \
             patch("ai_models.chat_with_context_stream", interrupted):
            history = [{"role": "user", "content": "请概括本篇材料"}]
            events = [json.loads(line) async for line in ai_service.chat_stream(None, 3, history)]
            assert [e["type"] for e in events] == ["delta", "error"]
            assert events[0]["text"] == log.await_args.args[4] == "开头"

    asyncio.run(run())


def test_answer_notes_merge_duplicate_lines_and_preserve_answer():
    from app.services.answer_notes import with_notes

    answer = "结论 [1]。\n温馨提示\n本期记录有限。"
    assert with_notes(answer, ["", "本期记录有限。", " 请核对原文。", "请核对原文。"]) == (
        answer + "\n请核对原文。"
    )
    assert with_notes("", ["请核对原文。"]) == ""
    assert with_notes("本次暂时查不到。", []) == "本次暂时查不到。"
