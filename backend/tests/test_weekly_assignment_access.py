"""在隔离内存库中验证专项练习的发放范围、续答和交卷。"""
from datetime import datetime, timedelta

import pytest
from sqlalchemy import select

from app import models as m
from app.services.learning_metrics import BJ
from test_policy_workflow import api

pytestmark = pytest.mark.asyncio
START = "/tests/9/start"
ATTEMPTS = "/tests/9/attempts"
ANSWER = {"question_id": 1, "user_answer": "A"}


async def practice(api, *, track=None, target=("org", 1)):
    now = datetime.now(BJ).replace(tzinfo=None, microsecond=0)
    start, end = now - timedelta(minutes=1), now + timedelta(hours=1)
    async with api.sessions() as db:
        # 夹具中的学员 2 直属组织 1，学员 3 直属组织 2。
        for oid in (1, 2):
            db.add(m.Organization(id=oid, name=f"支部{oid}", org_code=str(oid), org_type="branch"))
        db.add(m.ExamPaper(id=1, title="练习卷", status="published", total_score=5,
                           duration_minutes=10, pass_score=3, created_by=1,
                           paper_questions=[m.PaperQuestion(question_id=1, score=5)]))
        db.add(m.KnowledgePoint(id=1, name="请假时限"))
        db.add(m.PointQuestion(point_id=1, question_id=1))
        db.add(m.Test(id=9, title="专项练习", paper_id=1, test_type="practice", status="draft",
                      start_time=start, end_time=end, created_by=1))
        if target:
            db.add(m.TestAssignment(test_id=9, assignee_type=target[0], assignee_id=target[1]))
        await db.commit()
    if track is not None:
        catalog = await api("/admin/teaching-week/options?org_id=1&topic_id=point:1")
        await api("/admin/teaching-followups/publish", dict(
            kind="exam", activity_id=9, org_id=1, topic_id="point:1", expected_members=1,
            confirmed=True, track=track, expected_audience=catalog["audience_key"],
            preview=dict(title="专项练习", ids=[1], paper_id=1, minutes=10,
                         start=str(start), end=str(end))))
    else:
        await api("/tests/9/status", {"status": "published"}, method="PUT")


@pytest.mark.parametrize("track", [False, True])
async def test_only_direct_org_can_start_assigned_practice(api, track):
    await practice(api, track=track)
    await api(START, method="POST", uid=3, status=403)
    started = await api(START, method="POST", uid=2)
    assert [q["id"] for q in started["questions"]] == [1]
    async with api.sessions() as db:
        assert list(await db.scalars(select(m.TestResult.user_id))) == [2]


@pytest.mark.parametrize("action", ["resume", "answers", "submit"])
async def test_transfer_out_blocks_pending_practice_without_changing_answers(api, action):
    await practice(api)
    aid = (await api(START, method="POST", uid=2))["attempt_id"]
    async with api.sessions() as db:
        (await db.get(m.User, 2)).org_id = 2
        await db.commit()
    if action == "resume":
        await api(ATTEMPTS, uid=2, status=403)
    else:
        await api(f"{ATTEMPTS}/{aid}/{action}", ANSWER if action == "answers" else {},
                  uid=2, status=403)
    async with api.sessions() as db:
        assert (await db.get(m.TestResult, aid)).status == "in_progress"
        assert (await db.scalar(select(m.TestAnswer))).user_answer is None


@pytest.mark.parametrize("target", [("user", 3), None])
async def test_personal_and_open_practice_can_be_completed(api, target):
    await practice(api, target=target)
    if target:
        await api(START, method="POST", uid=2, status=403)
    aid = (await api(START, method="POST", uid=3))["attempt_id"]
    await api(f"{ATTEMPTS}/{aid}/answers", ANSWER, uid=3)
    [pending] = await api(ATTEMPTS, uid=3)
    assert pending["questions"][0]["user_answer"] == "A"
    result = await api(f"{ATTEMPTS}/{aid}/submit", method="POST", uid=3)
    assert result["status"] == "submitted" and result["total_score"] == 5


async def test_cannot_turn_published_practice_into_open_session_by_removing_last_target(api):
    await practice(api)
    [assignment] = (await api("/tests/9"))["assignments"]
    path = f"/tests/9/assignments/{assignment['id']}"
    await api(path, method="DELETE", status=409)
    assert (await api("/tests/9"))["assignments"] == [assignment]
    await api("/tests/9/assignments", {"assignee_type": "user", "assignee_ids": [3]})
    await api(path, method="DELETE")
    await api(START, method="POST", uid=2, status=403)


async def test_assignment_count_distinguishes_open_and_targeted_practice(api):
    await practice(api, target=None)
    # 夹具中共 4 个在用账号。组织 1 仅学员 2，在用学员 3 单独分配，5 已停用。
    assert (await api("/tests/9"))["assignment_count"] == 4
    scoped = await api("/tests/9/assignments", {"assignee_type": "org", "assignee_ids": [1]})
    assert scoped["assignment_count"] == 1
    mixed = await api("/tests/9/assignments", {"assignee_type": "user", "assignee_ids": [2, 3, 5]})
    assert mixed["assignment_count"] == 2
    assert (await api("/tests/9", uid=4))["assignment_count"] == 1
    assert (await api("/tests/"))["items"][0]["assignment_count"] == 2


async def test_shared_practice_is_read_only_for_another_organizer(api):
    await practice(api, target=("org", 2))
    assert (await api("/tests/9", uid=4))["read_only"] is True
    assert (await api("/tests/", uid=4))["items"][0]["read_only"] is True
    await api("/tests/9/status", {"status": "ended"}, method="PUT", uid=4, status=403)
    await api("/tests/9", method="DELETE", uid=4, status=403)
    await api("/tests/9?draft_only=true", method="DELETE", status=409)
    assert (await api("/tests/9"))["status"] == "published"
    assert (await api("/tests/9/status", {"status": "ended"}, method="PUT"))["status"] == "ended"


async def test_invalid_target_does_not_leave_open_practice_draft(api):
    await practice(api)
    body = dict(title="核对安排", paper_id=1, test_type="practice", start_time="2026-10-10 10:00:00",
                end_time="2026-10-10 11:00:00", assignee_type="org", assignee_ids=[1, 999])
    await api("/tests/", body, status=400)
    assert (await api("/tests/"))["total"] == 1
    draft = await api("/tests/", dict(body, assignee_ids=[2]), uid=4)
    assert not draft["read_only"]
    await api(f"/tests/{draft['id']}?draft_only=true", method="DELETE", uid=4)
    assert (await api("/tests/"))["total"] == 1
