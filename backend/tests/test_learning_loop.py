"""学习、评估、推荐和复习的跨模块回归。仅使用内存 SQLite。"""
import asyncio
from datetime import timedelta
from unittest.mock import AsyncMock, patch

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
import pytest

from app import models as m
from app.database import Base
from app.core.exceptions import ConflictException, BadRequestException
from app.services import review_service as review
from app.services.ai_service import ai_service
from app.schemas.review import ReviewTodayResponse


def test_learning_loop():
    asyncio.run(_check_loop())


async def _check_loop():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with async_sessionmaker(engine, expire_on_commit=False, autoflush=False)() as db:
        now = review._now()
        old = now - timedelta(days=4)
        db.add_all([
            m.User(id=1, username="tester", created_at=now-timedelta(days=90), password_hash="unused", real_name="测试"),
            m.QuestionCategory(id=1, name="纪律"),
            m.QuestionCategory(id=2, name="历史"),
            m.Test(id=1, title="练习", test_type="practice"),
            m.Test(id=2, title="考试", test_type="formal_exam"),
            m.LearningContent(id=1, title="纪律学习", content_type="article", status="published", is_public=True),
            m.LearningContent(id=2, title="专题二", content_type="article", status="published", is_public=True),
            m.LearningContent(id=3, title="专题三", content_type="video", status="published", is_public=True),
            m.LearningRecord(started_at=old, user_id=1, content_id=2, status="completed", completed_at=old, progress_percent=100),
            m.LearningRecord(started_at=old, user_id=1, content_id=3, status="in_progress", progress_percent=40),
        ])
        for n in (1, 2, 3):
            db.add(m.Question(id=n, category_id=2 if n == 3 else 1,
                              question_type="single_choice", stem=f"纪律建设基本原则是什么{n}",
                              options={"A": "甲", "B": "乙"}, answer="A"))
        for n, (paper, when, score) in enumerate(((1, old, 8), (2, old, 16), (1, old - timedelta(days=120), 0)), 1):
            db.add(m.TestResult(id=n, user_id=1, test_id=paper, attempt_number=n,
                                status="graded", submit_time=when, total_score=score, max_score=20))
        db.add_all([m.TestAnswer(result_id=n, question_id=n, user_answer="B", is_correct=False)
                    for n in (1, 3)])
        await db.commit()
        db.expunge_all()
        data = ReviewTodayResponse(**await review.get_today(db, 1))
        card = next(i for i in data.items if i.action == "card")
        quiz = next(i for i in data.items if i.action == "quiz" and i.source_id == 1)
        assert quiz.original.id == 1 and quiz.quiz.id == 2 and quiz.previous_answer == "B"
        with pytest.raises(BadRequestException):
            await review.mark_done(db, 1, quiz.id)
        with pytest.raises(BadRequestException):
            await review.submit_quiz(db, 1, quiz.id, 3, "A")
        await review.mark_done(db, 1, card.id)
        with pytest.raises(ConflictException):
            await review.mark_done(db, 1, card.id)
        result = await review.submit_quiz(db, 1, quiz.id, 1, "B")
        assert result["wrong_count"] == 2
        data = ReviewTodayResponse(**await review.get_today(db, 1))
        assert data.completed_today == 2 and data.tomorrow == 1
        assert (await review.get_summary(db, 1))["overdue"] == data.overdue
        q = next(i for i in data.items if i.id == quiz.id)
        assert q.group == "upcoming" and q.wrong_count == 2 and q.quiz is None
        with patch("app.services.ai_service.get_recommendations_from_api", AsyncMock(side_effect=RuntimeError)):
            recs = await ai_service.get_recommendations(db, 1)
            assert recs[0]["content_id"] == 1 and "纪律" in recs[0]["reason"]
            assert "纪律" not in recs[1]["reason"]
            for kind, ids in [("continue", [3]), ("weak", [1]), ("explore", [1]), ("consolidate", [2])]:
                assert [r["content_id"] for r in await ai_service.get_recommendations(db, 1, kind=kind)] == ids
            assert not await ai_service.get_recommendations(db, 1, kind="weak", exclude=(1,))
        for _ in range(3):
            item = await db.get(m.ReviewItem, quiz.id)
            item.due_at = old
            await db.commit()
            result = await review.submit_quiz(db, 1, quiz.id, 1, "A")
        assert result["mastered"]
        assert (await review.get_today(db, 1))["mastered_count"] == 1

        assert not await ai_service.get_recommendations(db, 1, kind="weak")
        with patch("app.services.ai_service.call_evaluation_api", AsyncMock(side_effect=RuntimeError)):
            await ai_service.generate_evaluation(db, 1)
        evidence = (await ai_service.get_evaluation_history(db, 1))["evaluations"][0]["evidence"]
        assert evidence["mastered_count"] == 1
        assert evidence["practice_count"] == evidence["exam_count"] == 1
        assert evidence["practice_average"] == 40 and evidence["exam_average"] == 80
        assert evidence["weak"] == [{"category": "纪律", "wrong_count": 1}]

        db.add(m.TestResult(id=4, user_id=1, test_id=1, attempt_number=4, submit_time=review._now()))
        db.add(m.TestAnswer(result_id=4, question_id=1, user_answer="B", is_correct=False))
        await db.commit()
        data = await review.get_today(db, 1)
        assert data["mastered_count"] == 0
        assert next(i for i in data["items"] if i["id"] == quiz.id)["wrong_count"] == 3
    await engine.dispose()


def test_knowledge_topic_links():
    from app.services.ai_service import _match_topic
    assert _match_topic("党章党规", "理论学习", "中国共产党章程（2022年修改）", "")
    assert _match_topic("党建基础", "理论学习", "新时代党的建设", "")
    assert not _match_topic("党史知识", "宪法法规", "中华人民共和国宪法", "")
