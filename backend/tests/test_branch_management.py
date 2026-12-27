"""两端的组织选择、人员、任务、学习情况和角色边界使用同一棵树。"""
from datetime import date

import pytest
import pytest_asyncio
from sqlalchemy import event, insert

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


async def test_todo_counts_and_hints_match_each_role_and_selected_scope(branches):
    async with branches.sessions() as db:
        db.add(m.User(id=11, username="super", real_name="超级管理员",
                      password_hash="-", role="super_admin"))
        db.add(m.ExamPaper(id=1, title="空卷", status="published",
                           total_score=100, pass_score=60, duration_minutes=30))
        db.add(m.Test(id=1, title="待发布考试", test_type="formal_exam", status="draft", paper_id=1))
        await db.commit()

    async def check(uid, suffix, expected, scope_hint):
        todos = await branches("/admin/todos" + suffix, uid=uid)
        items = {item["type"]: item for item in todos["items"]}
        assert {key: item["count"] for key, item in items.items()} == expected
        assert todos["total"] == sum(expected.values())
        assert scope_hint in items["user_inactive"]["hint"]

    # 全校包含所有在用账号。书记汇总只计本级、下级的在用学员和书记。
    for uid in (1, 11):
        await check(uid, "", dict(user_inactive=10, task_due=4, draft_test=1, paper_empty=1), "全校")
    # 两份同名练习分别有卷和无卷，均不应改变正式考试待办的数量或未绑定提示。
    original = await branches("/admin/todos")
    async with branches.sessions() as db:
        for paper_id in (1, None):
            db.add(m.Test(title="待发布考试", test_type="practice", status="draft", paper_id=paper_id))
        await db.commit()
    assert await branches("/admin/todos") == original
    await check(4, "", dict(user_inactive=4, task_due=3), "本组织及下级")
    for uid in (1, 4):
        await check(uid, "?org_id=2", dict(user_inactive=2, task_due=1), "所选组织直属")
        await check(uid, "?org_id=3", dict(user_inactive=1, task_due=1), "所选组织直属")
    assert await branches("/admin/todos?org_id=6", uid=4) == {"total": 0, "items": []}


async def test_todos_never_expand_an_unauthorized_scope(branches):
    for uid in (3, 9, 10):  # 普通学员、未绑定组织和所属组织不存在的书记
        for suffix in ("", "?org_id=2"):
            await branches("/admin/todos" + suffix, uid=uid, status=403)
    for oid in (1, 5, 99):  # 上级、旁支、无效组织
        await branches(f"/admin/todos?org_id={oid}", uid=4, status=403)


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


async def test_invalid_task_status_cannot_commit_other_edits(branches):
    original = await branches("/tasks/13", uid=4)
    await branches("/tasks/13", {"status": "invalid", "title": "改名", "content_ids": []},
                   method="PUT", uid=4, status=422)
    assert await branches("/tasks/13", uid=4) == original


async def test_edit_keeps_repeated_existing_material_once(branches):
    edited = await branches("/tasks/13", {"title": "改名", "status": "closed", "content_ids": [10, 10]},
                            method="PUT", uid=4)
    assert (edited["title"], edited["status"]) == ("改名", "closed")
    assert [item["content_id"] for item in edited["content_items"]] == [10]


async def test_secretary_checks_all_recipient_batches_before_assigning(branches):
    ids = list(range(20, 1020))
    async with branches.sessions() as db:
        db.add(m.Test(id=1, title="下级考试", test_type="formal_exam", created_by=4))
        await db.execute(insert(m.User), [
            dict(id=i, username=f"u{i}", real_name=f"学员{i}", org_id=3, password_hash="-") for i in ids
        ])
        await db.commit()

        @event.listens_for(db.get_bind(), "before_cursor_execute")
        def limit_parameters(conn, cursor, statement, parameters, *args):
            if statement.startswith("SELECT"):
                assert len(parameters) <= 500

    # 末批只有一人越界，前面的人员也不能收到考试。
    path = "/tests/1/assignments"
    await branches(path, {"assignee_type": "user", "assignee_ids": ids + [8]}, uid=4, status=403)
    assert (await branches("/tests/1", uid=4))["assignments"] == []
    updated = await branches(path, {"assignee_type": "user", "assignee_ids": ids}, uid=4)
    assert sorted(item["assignee_id"] for item in updated["assignments"]) == ids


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
