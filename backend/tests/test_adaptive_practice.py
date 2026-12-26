"""个人学习路径、智能练习与普通题库、正式考试、七日补学的边界。"""
from datetime import timedelta

import pytest
from sqlalchemy import func, select, update

from app import models as m
from app.models.policy import utcnow
from app.services.adaptive_models import bkt_update
from test_policy_workflow import api, begin, active, PRACTICE

pytestmark = pytest.mark.asyncio
ME = "/adaptive/me"
PLAY = "/adaptive/practice"
RUN = PLAY + "/1"
SUBMIT = RUN + "/submit"
MANUAL = "/adaptive/topics"
OVERVIEW = "/adaptive/overview"
PERSONAL = dict(mode="personal", count=10)
GRADED = dict(answers={"1": "A", "2": "B", "3": "C,A"}, ratings={"1": 4, "2": 2})


async def seed_bank(api):
    async with api.sessions() as db:
        db.add_all([
            m.Question(id=2, stem="单选练习", question_type="single_choice", difficulty="easy",
                       options={"A": "甲", "B": "乙"}, answer="B", analysis="单选题解析"),
            m.Question(id=3, stem="多选练习", question_type="multi_choice", difficulty="hard",
                       options={"A": "甲", "B": "乙", "C": "丙"}, answer="AC"),
        ])
        await db.commit()
    a = await api(MANUAL, dict(name="关联原文", question_ids=[1], content_ids=[10], prerequisites=[]))
    b = await api(MANUAL, dict(name="分辨条件", question_ids=[2, 3], content_ids=[], prerequisites=[a["id"]]))
    return a["id"], b["id"]


@pytest.mark.parametrize("answer,opened", [("A", True), ("A", False), ("B", False)])
async def test_due_original_is_reviewed_once_in_adaptive_practice(api, answer, opened):
    await seed_bank(api)
    await api(PRACTICE, dict(question_ids=[1], answers={"1": "B"}), uid=2)
    async with api.sessions() as db:
        await db.execute(update(m.TestResult).values(submit_time=utcnow() - timedelta(days=5)))
        await db.commit()
    if opened:
        assert (await api("/review/today", uid=2))["overdue"] == 1
    run = await api(PLAY, dict(mode="due", count=5), uid=2)
    assert [q["id"] for q in run["items"]] == [1]
    body = dict(answers={"1": answer})
    result = await api(SUBMIT, body, uid=2)
    assert await api(SUBMIT, body, uid=2) == result
    path = await api(ME, uid=2)
    assert path["topics"][0]["samples"] == 2 and path["due"] == 0
    after = await api("/review/today", uid=2)
    assert after["overdue"] == after["due_today"] == 0
    assert after["completed_today"] == after["upcoming"] == 1
    item, = after["items"]
    assert item["previous_answer"] == answer
    assert item["step"] == item["correct_streak"] == (1 if answer == "A" else 0)
    assert item["wrong_count"] == (1 if answer == "A" else 2)
    await api(f"/review/{item['id']}/quiz", dict(question_id=1, answer="A"), uid=2, status=409)
    async with api.sessions() as db:
        row = await db.scalar(select(m.ReviewItem))
        assert row.due_at - row.reviewed_at == timedelta(days=3 if answer == "A" else 1)
        assert await db.scalar(select(func.count(m.ReviewEvent.id))) == 0
        assert await db.scalar(select(func.count(m.TestResult.id))) == 1


async def test_review_first_updates_the_learning_path_without_a_second_submission(api):
    await seed_bank(api)
    await api(PRACTICE, dict(question_ids=[1], answers={"1": "B"}), uid=2)
    async with api.sessions() as db:
        await db.execute(update(m.TestResult).values(submit_time=utcnow() - timedelta(days=5)))
        await db.commit()
    assert (await api(ME, uid=2))["due"] == 1
    item, = (await api("/review/today", uid=2))["items"]
    await api(f"/review/{item['id']}/quiz", dict(question_id=1, answer="A"), uid=2)
    path = await api(ME, uid=2)
    assert path["due"] == 0 and path["topics"][0]["samples"] == 2
    await api(PLAY, dict(mode="due", count=5), uid=2, status=400)


async def test_adaptive_practice_keeps_future_mistakes_and_other_users_separate(api):
    a, _ = await seed_bank(api)
    wrong = dict(question_ids=[1, 2], answers={"1": "B", "2": "A"})
    await api(PRACTICE, wrong, uid=3)
    await api(PRACTICE, dict(question_ids=[2], answers={"2": "A"}), uid=2)
    async with api.sessions() as db:
        await db.execute(update(m.TestResult).values(submit_time=utcnow() - timedelta(days=5)))
        await db.commit()
    await api(PRACTICE, dict(question_ids=[1], answers={"1": "B"}), uid=2)
    before = [await api("/review/today", uid=u) for u in (2, 3)]
    await api(PLAY, dict(mode="topic", topic_id=a, count=5), uid=2)
    await api(SUBMIT, dict(answers={"1": "A"}), uid=2)
    for uid, original in zip((2, 3), before):
        assert await api("/review/today", uid=uid) == original


async def test_mobile_resume_grade_and_replay(api):
    a, b = await seed_bank(api)
    path = await api(ME, uid=2)
    assert path["available"] == 3 and path["ability"] is None and path["due"] == 0
    assert path["topics"][0]["articles"][0]["task_id"] == 11
    assert path["topics"][1]["prerequisites"] == [a]
    assert "关联原文" in path["topics"][1]["advice"]
    await api(PLAY, dict(mode="due", count=5), uid=2, status=400)
    await api(PLAY, dict(mode="topic", topic_id=a, count=5), uid=3, status=400)
    await api(PLAY, PERSONAL, uid=1, status=403)
    run = await api(PLAY, PERSONAL, uid=2)
    assert run["plan"]["coverage"] == 1 and run["plan"]["generations"] > 0
    assert len(run["items"]) == 3 and not run["completed"] and not run["updates"]
    assert run["user_id"] == 2 and not run["correct"]
    assert all(i["analysis"] is None and i["correct_answer"] is None and i["answer"] is None
               and all(not k.startswith("_") for k in i) for i in run["items"])
    assert run == await api(PLAY, PERSONAL, uid=2) == await api(RUN, uid=2)
    assert (await api(ME, uid=2))["active_session_id"] == run["id"]
    await api(RUN, uid=3, status=404)
    await api(SUBMIT, GRADED, uid=3, status=404)
    for bad in ({"1": "A"}, {**GRADED["answers"], "4": "B"},
                {**GRADED["answers"], "3": "B,B"}, {**GRADED["answers"], "2": "A,B"},
                {**GRADED["answers"], "3": "Z"}):
        await api(SUBMIT, dict(answers=bad), uid=2, status=400)
    await api(SUBMIT, dict(GRADED, ratings={"2": 5}), uid=2, status=422)
    await api(SUBMIT, dict(GRADED, ratings={"7": 3}), uid=2, status=400)
    result = await api(SUBMIT, GRADED, uid=2)
    assert result["correct"] == 3 and result["completed"]
    assert all(row["is_correct"] and row["correct_answer"] for row in result["items"])
    assert {t["id"] for t in result["updates"]} == {a, b}
    assert result == await api(SUBMIT, GRADED, uid=2) == await api(RUN, uid=2)
    await api(SUBMIT, dict(GRADED, ratings={"2": 4}), uid=2, status=409)
    after = await api(ME, uid=2)
    assert not after["active_session_id"] and after["ability_samples"] == 3 and after["ability"] is None
    first, second = after["topics"]
    assert first["mastery"] == pytest.approx(bkt_update(.25, True, .5))
    assert first["interval_days"] == 16
    # 一次练习内同一知识点按最困难等级算一次间隔，BKT 仍有两道题的证据。
    assert second["samples"] == 2 and second["interval_days"] == 1
    assert (await api(ME, uid=3))["ability_samples"] == 0
    async with api.sessions() as db:
        assert await db.scalar(select(func.count(m.AdaptiveRun.id))) == 1
        for table in (m.TestResult, m.ReviewEvent, m.RevisionStudy, m.ExamPaper):
            assert await db.scalar(select(func.count(table.id))) == 0


async def test_fsrs_due_selection_and_irt_first_answer(api):
    a, b = await seed_bank(api)
    run = await api(PLAY, dict(mode="topic", topic_id=b, count=20), uid=2)
    assert {q["id"] for q in run["items"]} == {2, 3}
    result = await api(SUBMIT, dict(answers={"2": "A", "3": "B"}, ratings={"2": 4, "3": 4}), uid=2)
    assert all(q["rating"] == 1 for q in result["items"])
    assert result["updates"][0]["interval_days"] == 1
    async with api.sessions() as db:
        await db.execute(update(m.AdaptiveRun).values(submitted_at=utcnow()-timedelta(days=2)))
        await db.commit()
    path = await api(ME, uid=2)
    assert path["due"] == 1 and path["topics"][1]["recall"] < .9
    due = await api(PLAY, dict(mode="due", count=5), uid=2)
    assert {r["id"] for r in due["items"]} == {2, 3}
    assert due["plan"]["repeated_count"] == 2
    await api(PLAY+"/2/submit", dict(answers={"2": "B", "3": "A,C"}), uid=2)
    info = await api(OVERVIEW)
    assert info["topics"][1]["samples"] == 4
    assert all(q["samples"] == 1 for q in info["items"] if q["id"] in (2, 3))


async def test_cancel_on_held_or_graph_change(api):
    topic = await api(MANUAL, dict(name="待更新", question_ids=[1], content_ids=[], prerequisites=[]))
    await api(PLAY, PERSONAL, uid=2)
    await api(MANUAL + "/" + topic["id"], dict(name="已更新", revision=topic["revision"],
              question_ids=[1], content_ids=[], prerequisites=[]), method="PUT")
    await api(SUBMIT, dict(answers={"1": "A"}), uid=2, status=409)
    await api(RUN, uid=2, status=409)
    next_run = await api(PLAY, PERSONAL, uid=2)
    assert next_run["id"] != 1
    await begin(api)
    assert (await api(ME, uid=2))["active_session_id"] is None
    await api(PLAY+"/2/submit", dict(answers={"1": "A"}), uid=2, status=409)
    await api(PLAY, PERSONAL, uid=2, status=400)


@pytest.mark.parametrize("source", [dict(paper_id=1), dict(paper_group_id=1), dict(paper_ids=[1, 2])])
async def test_exam_protection_even_after_adaptive_start(api, source):
    run = await api(PLAY, PERSONAL, uid=2)
    assert len(run["items"]) == 1
    async with api.sessions() as db:
        db.add(m.PaperGroup(id=1, title="平行卷", set_count=1))
        db.add(m.ExamPaper(id=1, title="预留题", status="published", total_score=1, pass_score=1,
                           paper_group_id=1, duration_minutes=15,
                           paper_questions=[m.PaperQuestion(question_id=1, score=1)]))
        db.add(m.Test(id=1, title="正式考试", test_type="formal_exam", status="published", **source))
        await db.commit()
    await api(SUBMIT, dict(answers={"1": "A"}), uid=2, status=409)
    assert not (await api(ME, uid=2))["available"]
    async with api.sessions() as db:
        await db.execute(update(m.Test).values(status="ended"))
        await db.commit()
    assert (await api(ME, uid=2))["available"] == 1


async def test_restricted_rule_follows_edits_and_permissions(api):
    r = await active(api, content_id=10)
    assert not (await api(ME, uid=3))["available"]
    qid = str(r["active_question_id"])
    saved = await api("/questions/"+qid, dict(stem="另行修正后的新题", before=r["proposal"],
                                               confirmed=True), method="PUT")
    assert not (await api(ME, uid=3))["available"]
    await api(PLAY, PERSONAL, uid=2)
    submitted = dict(answers={str(saved["id"]): "B"})
    assert (await api(SUBMIT, submitted, uid=2))["correct"] == 1
    async with api.sessions() as db:
        await db.execute(update(m.LearningTask).values(start_date=utcnow().date()+timedelta(days=3)))
        await db.commit()
    await api(RUN, uid=2, status=404)
    await api(SUBMIT, submitted, uid=2, status=404)


async def test_legacy_material_without_creator_is_selectable(api):
    res = await api("/contents/?status=published&content_type=article")
    assert res["items"][0]["id"] == 10 and res["items"][0]["created_by"] is None
