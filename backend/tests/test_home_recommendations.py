"""首页、助手与独立推荐共用的证据与隔离规则。"""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import models as m
from app.database import Base
from app.services.ai_service import ai_service
from app.services.learning_metrics import today
from app.services.recommendation_engine import score_pool


def test_available_weights():
    pool = [{"signals": dict(weak=w, unfinished=u, required=0, review=0, interest=0)}
            for w, u in [(0, 1), (1, 0)]]
    score_pool(pool)
    assert [r["score"] for r in pool] == [round(30/55, 6), round(25/55, 6)]


def test_recommendations():
    asyncio.run(check_evidence())


async def check_evidence():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with async_sessionmaker(engine, expire_on_commit=False)() as db:
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        user = m.User(id=1, org_id=1, username="member", real_name="学员", password_hash="unused")
        db.add_all([user, m.User(id=2, username="guest", real_name="新学员", password_hash="unused"),
                    m.Organization(id=1, name="支部", org_code="abc", org_type="branch"),
                    m.ContentCategory(id=1, name="理论"), m.ContentCategory(id=2, name="历史"),
                    m.LearningTask(id=4, title="第一课", org_id=1, status="active",
                                   end_date=today() + timedelta(days=2), is_mandatory=True),
                    m.TaskContentItem(task_id=4, content_id=1), m.TaskContentItem(task_id=4, content_id=2),
                    m.LearningRecord(user_id=1, task_id=4, content_id=2, started_at=now, completed_at=now,
                                     status="completed", progress_percent=100),
                    m.LearningRecord(user_id=1, content_id=3, started_at=now, duration_seconds=91, progress_percent=37),
                    m.AiEvaluationLog(user_id=1, dimensions={"考试表现力": 0, "任务完成度": 0, "学习投入度": None},
                                      evidence={"exam_count": 0})])
        for i in range(1, 10):
            db.add(m.LearningContent(id=i, title="基础导读" if i == 4 else f"课程{i}", body_text="文" * 800,
                                    content_type="video" if i == 3 else "article", video_duration=360 if i == 3 else 0,
                                    category_id=2 if i in (3, 5) else 1, status="published", is_public=i != 1))
        await db.commit()
        with patch("app.services.ai_service.get_recommendations_from_api", AsyncMock(side_effect=RuntimeError)):
            new = await ai_service.get_recommendations(db, 2)
            assert new[0]["content_id"] == 4 and all(r["content_id"] != 1 for r in new)
            assert len({r["category_name"] for r in new[:3]}) == 2
            rows = await ai_service.get_recommendations(db, 1, hidden=(9,))
            assert all(r["content_id"] not in (9, 2) for r in rows)
            assert not await ai_service.get_recommendations(db, 1, kind="weak")
            resume = next(r for r in rows if r["content_id"] == 3)
            assert "还需3分17秒" in resume["reason"] and resume["remaining_seconds"] == 197 and resume["remaining_minutes"] == 4
            task = next(r for r in rows if r["content_id"] == 1)
            assert task["task_id"] == 4 and "2天" in task["reason"] and "任务完成度" in str(task)
            assert "考试表现力" not in str(rows) and "学习投入度" not in str(rows)
        with patch.object(ai_service, "_retrieve_or_degrade", AsyncMock(return_value=("", [
                {"content_id": 3, "text": "可追溯原文"}, {"content_id": 9, "text": "无关材料"}]))):
            def ask(text):
                return [{"role": "user", "content": text}]
            q = ask("为什么推荐我学习《课程3》？")
            result = await ai_service.chat(db, None, q, user, recommendation_ids=(3,))
            assert "还需3分17秒" in result["reply"] and "可追溯原文" in result["reply"] and "无关材料" not in result["reply"]
            events = [json.loads(v) async for v in ai_service.chat_stream(db, None, q, user, recommendation_ids=(3,))]
            assert [e["type"] for e in events] == ["delta", "sources", "action", "done"]
            assert result["reply"] == events[0]["text"]
            plan = await ai_service.chat(db, None, ask("根据这组推荐，帮我安排今天的学习内容。"), user,
                                         hidden=(4,), recommendation_ids=(3, 4))
            assert "课程3" in plan["reply"] and "基础导读" not in plan["reply"]
            report = await ai_service.chat(db, None, ask("根据我的评估报告推荐学习资料。"), user)
            assert "考试表现力" not in report["reply"] and "任务完成度" in report["reply"]
            gaps = await ai_service.chat(db, None, ask("我最近哪些知识掌握得不好？"), user)
            assert "没有" in gaps["reply"]
        db.add(m.LearningRecord(user_id=2, content_id=5, started_at=now - timedelta(days=15),
                                completed_at=now - timedelta(days=14), status="completed", progress_percent=100))
        await db.commit()
        due = await ai_service.get_recommendations(db, 2, exclude=(1,))
        assert due[0]["content_id"] == 5 and "14天" in due[0]["reason"]
        db.add(m.ReviewItem(user_id=2, source_id=5, source_type="content", origin="first_study",
                            status="pending", last_at=now, first_at=now - timedelta(days=14),
                            due_at=now + timedelta(days=3)))
        await db.commit()
        assert all(r["content_id"] != 5 for r in await ai_service.get_recommendations(db, 2, exclude=(1,)))
    await engine.dispose()
