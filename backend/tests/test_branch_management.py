"""两端的组织选择、人员、任务、学习情况和角色边界使用同一棵树。"""
from datetime import date

import pytest
import pytest_asyncio

from app import models as m
from app.models.policy import utcnow
from test_policy_workflow import api

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture
async def branches(api):
    # 书记 4 的管理范围以 2 为根。1 是上级，5 是旁支，6 是没有学员的下级。
    async with api.sessions() as db:
        for oid, parent in ((1, None), (2, 1), (3, 2), (4, 3), (5, 1), (6, 2)):
            db.add(m.Organization(id=oid, name=f"组织{oid}", org_type="branch",
                                  org_code=f"B{oid}", parent_id=parent))
        for uid, org, role in ((6, 3, "member"), (7, 4, "member"), (8, 5, "member"),
                               (9, None, "branch_secretary"), (10, 99, "branch_secretary")):
            db.add(m.User(id=uid, username=f"u{uid}", real_name=f"学员{uid}", org_id=org,
                          role=role, password_hash="-", status="active"))
        for oid in (2, 3, 4, 5):
            db.add(m.LearningTask(id=10+oid, title=f"学习{oid}", org_id=oid,
                                  status="active", end_date=date.today()))
        await db.flush()
        db.add(m.TaskContentItem(task_id=13, content_id=10))
        # 学员 8 曾学习本支部任务，现已调到旁支。
        for uid in (6, 8):
            db.add(m.LearningRecord(user_id=uid, task_id=13, content_id=10,
                                    started_at=utcnow(), progress_percent=50))
        for uid in (2, 3, 6, 7, 8):
            db.add(m.AdaptiveRun(user_id=uid, mode="practice", items=[], plan={},
                                 feedback=[dict(id=1, is_correct=True, rating=3)], submitted_at=utcnow()))
        await db.commit()
    return api


async def test_scope_tree_and_selected_members(branches):
    result = await branches("/statistics/scope", uid=4)
    assert result["root_id"] == 2
    assert {org["id"]: org["parent_id"] for org in result["orgs"]} == {2: None, 3: 2, 4: 3, 6: 2}
    assert (await branches("/statistics/scope"))["root_id"] is None
    for suffix, users, tasks in [
        ("", {3, 4, 6, 7}, {12, 13, 14}), ("?org_id=2", {3, 4}, {12}),
        ("?org_id=3", {6}, {13}), ("?org_id=4", {7}, {14}), ("?org_id=6", set(), set()),
    ]:
        roster = await branches("/users/" + suffix, uid=4)
        assert {row["id"] for row in roster["items"]} == users
        assigned = await branches("/tasks/" + suffix, uid=4)
        assert {row["id"] for row in assigned["items"]} == tasks
        todos = await branches("/admin/todos" + suffix, uid=4)
        counts = {t["type"]: t["count"] for t in todos["items"]}
        assert counts.get("task_due", 0) == len(tasks)
        assert set(counts) <= {"task_due", "user_inactive"}


async def test_knowledge_only_shows_aggregate_in_authorized_scope(branches):
    for suffix, learners, observed in [
        ("", 4, 3), ("?org_id=2", 2, 1), ("?org_id=3", 1, 1), ("?org_id=4", 1, 1), ("?org_id=6", 0, 0),
    ]:
        data = await branches("/statistics/knowledge" + suffix, uid=4)
        assert (data["learners"], data["observed"]) == (learners, observed)
        assert bool(data["topics"]) == bool(observed)
        for topic in data["topics"]:
            assert set(topic) == {"id", "name", "learners", "mastery", "due", "samples", "mean_recall"}
            assert topic["learners"] == observed
    await branches("/adaptive/overview", uid=4, status=403)
    await branches("/statistics/knowledge", uid=3, status=403)


async def test_no_fallback_to_school_or_broader_scope(branches):
    for uid in (3, 9, 10):
        await branches("/statistics/scope", uid=uid, status=403)
    for path in ("/users/", "/tasks/", "/admin/todos", "/statistics/knowledge", "/records/task/13/summary"):
        for oid in (1, 5, 99):
            await branches(f"{path}?org_id={oid}", uid=4, status=403)
        await branches(path, uid=9, status=403)
        await branches(path, uid=10, status=403)


async def test_task_summary_filters_owner_and_transferred_learners(branches):
    path = "/records/task/13/summary"
    assert {r["user_id"] for r in await branches(path)} == {6, 8}
    for suffix in ("", "?org_id=3"):
        assert [r["user_id"] for r in await branches(path + suffix, uid=4)] == [6]
    await branches(path + "?org_id=2", uid=4, status=404)
    await branches("/records/task/11/summary", uid=4, status=404)
    await branches("/tasks/11/contents", {"content_ids": [10]}, uid=4, status=403)
    await branches("/tasks/11/contents/order", {"items": []}, method="PUT", uid=4, status=403)
    await branches("/tasks/11/contents/10", method="DELETE", uid=4, status=403)


async def test_read_access_cannot_change_administrative_scope_or_account_status(branches):
    for uid in (4, 9, 10):
        await branches("/auth/join-org", {"code": "B5"}, uid=uid, status=403)
    assert (await branches("/statistics/scope", uid=4))["root_id"] == 2
    await branches("/users/7", {"role": "member", "status": "inactive"}, uid=4, method="PUT", status=403)
    await branches("/users/7", {"org_id": 2}, uid=4, method="PUT", status=403)
    assert (await branches("/users/7", uid=4))["status"] == "active"
    await branches("/users/8", uid=4, status=403)
    await branches("/auth/join-org", {"code": "B5"}, uid=7)
    await branches("/users/7", uid=4, status=403)


async def test_generate_report_for_active_learner_in_subtree_only(branches):
    for uid in (1, 2, 5, 8):
        await branches(f"/ai/evaluation/{uid}", {}, uid=4, status=404)
    report = await branches("/ai/evaluation/7", {}, uid=4)
    assert report["evidence"]["organization_id"] == 4
