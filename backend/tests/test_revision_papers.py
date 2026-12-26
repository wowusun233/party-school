"""修订生效时的新卷隔离与整场考试历史题版。"""
from datetime import timedelta
from types import SimpleNamespace

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import database, models as m
from app.api.v1 import results
from app.core.exceptions import BadRequestException, ConflictException
from app.models.policy import utcnow
from app.schemas import paper
from app.schemas.result import SubmitAnswerRequest
from app.services import paper_service as papers, result_service as attempts, test_service as exams
from app.services.learning_metrics import today


@pytest_asyncio.fixture
async def db():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(database.Base.metadata.create_all)
    async with async_sessionmaker(engine, expire_on_commit=False)() as session:
        session.add_all([
            m.Question(id=i, question_type="true_false", stem=f"原题{i}", options={},
                       answer="正确", status="inactive" if i == 3 else "active")
            for i in (1, 2, 3)
        ])
        session.add(m.PolicyRevision(id=1, title="修订", old_text="旧", new_text="新",
                                     effective_date=today(), method="Dice", changes=[],
                                     created_by=1, confirmed_at=utcnow()))
        session.add(m.QuestionRevision(id=1, policy_id=1, question_id=1, question_type="true_false",
                                       change_index=0, before={}, proposal={}, status="pending"))
        session.add(m.PaperGroup(id=1, title="平行卷组", set_count=2))
        for i in (1, 2):
            session.add(m.ExamPaper(id=i, title=f"卷{i}", total_score=1, pass_score=1,
                                    duration_minutes=15, paper_group_id=1, set_index=i,
                                    paper_questions=[m.PaperQuestion(question_id=i, score=1)]))
        await session.commit()
        yield session
    await engine.dispose()


@pytest.mark.asyncio
async def test_new_papers_exclude_held_and_retired_questions(db):
    params = dict(title="测试", duration_minutes=30, pass_score=1)
    for qid in [1, 3]:
        with pytest.raises(BadRequestException):
            await papers.create_paper(db, paper.PaperCreate(
                **params, question_ids=[{"question_id": qid}]), 1)
        with pytest.raises(BadRequestException):
            await papers.add_question(db, 2, paper.PaperQuestionAdd(question_id=qid))
    manual = await papers.create_paper(db, paper.PaperCreate(
        **params, question_ids=[{"question_id": 2}]), 1)
    auto = await papers.auto_generate(db, paper.AutoGenerateRequest(**params, true_false_count=1), 1)
    for p in (manual, auto):
        assert [row.question_id for row in p.paper_questions] == [2]
    with pytest.raises(BadRequestException, match="题库不足"):
        await papers.generate_paper_group(db, paper.PaperGroupGenerateRequest(
            **params, set_count=2, total_score=1,
            sections=[dict(question_type="true_false", count=1, total_score=1)]), 1)
    with pytest.raises(BadRequestException):
        await papers.update_status(db, 1, m.PaperStatusEnum.published)
    assert (await papers.update_status(db, 2, m.PaperStatusEnum.published)).status == "published"


@pytest.mark.asyncio
@pytest.mark.parametrize("source", [{"paper_id": 1}, {"paper_ids": [1, 2]}, {"paper_group_id": 1}])
async def test_preflight_and_whole_exam_version(db, source, monkeypatch):
    test = m.Test(id=1, title="学期考试", test_type="formal_exam", **source)
    db.add(test)
    await db.commit()
    with pytest.raises(BadRequestException, match="修订"):
        await exams.update_status(db, 1, m.TestStatusEnum.published)
    policy = await db.get(m.PolicyRevision, 1)
    policy.effective_date = today() + timedelta(days=1)
    await db.commit()
    await exams.update_status(db, 1, m.TestStatusEnum.published)
    policy.effective_date = today()
    await db.commit()
    # 发布后、首人开考前修订生效，不得抽签碰运气。
    with pytest.raises(BadRequestException, match="修订"):
        await attempts.start_attempt(db, 1, 10)
    assert await db.scalar(select(m.TestResult.id)) is None

    review = await db.get(m.QuestionRevision, 1)
    review.status = "dismissed"
    await db.commit()
    monkeypatch.setattr(attempts.random, "choice", lambda pool: max(pool, key=lambda p: p.id))
    first = await attempts.start_attempt(db, 1, 10)
    assert first["paper_id"] == (1 if "paper_id" in source else 2)
    # 用新题替换题库原题后，同一场考试的其他学员仍可领取同一批里的旧卷。
    (await db.get(m.Question, 1)).status = "inactive"
    await db.commit()
    monkeypatch.setattr(attempts.random, "choice", lambda pool: min(pool, key=lambda p: p.id))
    second = await attempts.start_attempt(db, 1, 11)
    assert second["questions"][0]["id"] == 1
    with pytest.raises(ConflictException):
        await papers.remove_question(db, 1, 1)
    with pytest.raises(ConflictException):
        await papers.add_question(db, 1, paper.PaperQuestionAdd(question_id=2))

    aid = second["attempt_id"]
    user = SimpleNamespace(id=11)
    with pytest.raises(BadRequestException):
        await attempts.submit_answer(db, aid, 2, "A")
    with pytest.raises(HTTPException):
        await results.submit_answer(1, aid, SubmitAnswerRequest(question_id=1, user_answer="B"),
                                    db, SimpleNamespace(id=10))
    with pytest.raises(HTTPException):
        await results.submit_test(99, aid, db, user)
    assert (await attempts.submit_answer(db, aid, 1, "A"))["is_correct"]
    submitted = await results.submit_test(1, aid, db, user)
    assert submitted.total_score == 1 and submitted.is_passed
    with pytest.raises(BadRequestException):
        await attempts.submit_answer(db, aid, 1, "B")
    assert (await attempts.get_attempt_result(db, aid, 11))["answers"][0]["is_correct"]


@pytest.mark.parametrize("user,correct,opts,expected", [
    ("正确", "A", {}, True),
    ("B", "错误", {}, True),
    ("A", "A", {"A": "正确", "B": "错误"}, True),
    ("A", "错误", [{"key": "A", "text": "错误"}, {"key": "B", "text": "正确"}], True),
    ("正确", "A", {"A": "错误", "B": "正确"}, False),
    ("B", "A", {}, False),
])
def test_judge_by_semantic_option(user, correct, opts, expected):
    assert attempts._compare_answer(user, correct, "true_false", opts) is expected
