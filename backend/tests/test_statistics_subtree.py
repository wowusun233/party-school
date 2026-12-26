"""通过内存 SQLite 和 ASGI 验证同一授权范围在各统计页和导出的表现。"""
from datetime import datetime, timedelta, timezone
from io import BytesIO

import pytest
import pytest_asyncio
from openpyxl import load_workbook

from app import models as m
from app.services.learning_metrics import today
from test_student_statistics import panel

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture
async def branch(panel):
    db, actor, client = panel
    # 90 为上级，8 管辖 1、1 下的 4 及空组织 10。2 是同级旁支。
    # 根的编号比子组织大，父子关系不能用编号或排序判断。
    actor.role, actor.org_id = "branch_secretary", 8
    for oid, parent in ((90, None), (8, 90), (4, 1), (10, 8)):
        db.add(m.Organization(id=oid, name=f"支部{oid}", org_type="branch",
                              org_code=f"B{oid}", parent_id=parent))
    (await db.get(m.Organization, 1)).parent_id = 8
    (await db.get(m.Organization, 2)).parent_id = 90
    for uid, org in ((7, 8), (8, 4), (9, 90)):
        db.add(m.User(id=uid, org_id=org, real_name=f"学员{uid}", username=f"u{uid}",
                      role="branch_secretary" if uid == 7 else "member", password_hash="-"))
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    db.add(m.ExamPaper(id=1, title="共享卷", total_score=100, pass_score=60, duration_minutes=40))
    db.add(m.Test(id=1, test_type="formal_exam", title="共享考试", status="ended", paper_id=1))
    for uid, oid, score in ((7, 8, 80), (1, 1, 50), (8, 4, 95), (2, 2, 100), (9, 90, 100)):
        db.add_all([
            m.LearningContent(id=oid, title=f"资料{oid}", content_type="article",
                              status="published", is_public=False),
            m.LearningTask(id=oid, title=f"任务{oid}", org_id=oid, status="active", is_mandatory=True),
            m.TaskContentItem(task_id=oid, content_id=oid),
            m.LearningRecord(user_id=uid, task_id=oid, content_id=oid, duration_seconds=score,
                             started_at=now, updated_at=now, status="completed"),
            m.TestAssignment(test_id=1, assignee_type="org", assignee_id=oid),
            m.TestResult(test_id=1, user_id=uid, total_score=score, max_score=100,
                         submit_time=now, status="graded", is_passed=score >= 60),
            m.AiChatLog(user_id=uid, source="assistant", elapsed_ms=score),
            m.AiEvaluationLog(id=uid, user_id=uid, composite_score=score, evaluation_period_end=today(),
                              evaluation_period_start=today() - timedelta(days=30 if oid in (2, 90) else 6),
                              dimensions={"学习投入度": score},
                              evidence={"version": 2, "weights": {"engagement": 100},
                                        "details": [{"name": "学习投入度", "weight": 100, "score": score}]}),
        ])
    # 同一考试的个人和组织指派去重。最下级有两篇必修，第一篇已完成。
    db.add_all([
        m.TestAssignment(test_id=1, assignee_type="user", assignee_id=8),
        m.LearningContent(id=11, title="待学", content_type="article", status="published", is_public=False),
        m.TaskContentItem(task_id=4, content_id=11),
    ])
    await db.commit()

    async def fetch(path, org=None, status=200):
        response = await client.get("/statistics/" + path, params={} if org is None else {"org_id": org})
        assert response.status_code == status, (path, org, response.status_code)
        if path == "export" and status == 200:
            return load_workbook(BytesIO(response.content))
        return response.json()

    return actor, fetch


async def test_all_and_selected_organizations_have_consistent_totals(branch):
    _, fetch = branch
    for org, groups, users, exams, contents in (
        (None, {1, 4, 8}, 4, 3, 4), (8, {8}, 1, 1, 1), (1, {1}, 2, 1, 1),
        (4, {4}, 1, 1, 2), (10, set(), 0, 0, 0),
    ):
        overview = await fetch("overview", org)
        resources = await fetch("resources", org)
        assert resources["org_total"] == (4 if org is None else 1)
        assert resources["member_total"] == overview["total_users"] == users
        assert resources["content_total"] == overview["total_contents"] == contents
        assert resources["task_total"] == overview["total_exams"] == overview["active_users"] == exams
        assert resources["question_total"] is resources["paper_total"] is None
        learning = await fetch("learning", org)
        for key in ("duration_by_org", "completion_by_org"):
            assert {row["org_id"] for row in learning[key]} == groups
        assert {r["content_id"] for r in learning["top_contents"]} == groups
        rows = (await fetch("contents", org))["items"]
        assert {r["content_id"] for r in rows} == groups and all(r["is_required"] for r in rows)
        stats = await fetch("exams", org)
        assert {r["org_id"] for r in stats["pass_rate_by_org"]} == groups
        assert sum(r["count"] for r in stats["score_distribution"]) == exams
        assert sum(r["participants"] for r in stats["paper_stats"]) == exams
        assert sum(r["expected"] for r in stats["test_stats"]) == users
        assert sum(r["participants"] for r in stats["test_stats"]) == exams
        assert (await fetch("students", org))["total"] == users


async def test_students_and_reports_are_checked_against_selected_scope(branch):
    _, fetch = branch
    for org in (None, 4):
        detail = await fetch("students/8", org)
        assert (detail["student"]["required_count"], detail["student"]["completed_count"]) == (2, 1)
        assert {r["task_id"] for r in detail["learning"]} == {4}
        assert {r["content_id"] for r in detail["learning"]} == {4, 11}
        assert (await fetch("ranking/report/8", org))["user_id"] == 8
    assert (await fetch("students/1"))["student"]["required_count"] == 1
    for path in ("students/8", "ranking/report/8"):
        await fetch(path, 1, status=404)
    for path in ("students/2", "ranking/report/2"):
        await fetch(path, status=404)
    ai = await fetch("ai")
    assert (ai["total"], ai["ai_users"], ai["avg_elapsed_ms"]) == (6, 3, 75)
    assert (await fetch("ai", 1))["total"] == 2
    assert (await fetch("ai", 10))["total"] == 0
    ranked = await fetch("ranking")
    assert ranked["periods"] == [(today() - timedelta(days=6)).isoformat()]
    assert [(r["user_id"], r["rank"]) for r in ranked["items"]] == [(8, 1), (7, 2), (1, 3)]
    assert [r["user_id"] for r in (await fetch("ranking", 1))["items"]] == [1]
    assert (await fetch("ranking", 10))["items"] == []


async def test_every_statistics_route_rejects_invalid_scope(branch):
    actor, fetch = branch
    paths = ("overview", "learning", "exams", "resources", "students", "students/8",
             "contents", "ai", "ranking", "ranking/report/8", "export")
    for path in paths:
        for org in (2, 90):
            await fetch(path, org, status=403)
    actor.org_id = None
    for path in paths:
        await fetch(path, status=403)
        await fetch(path, 1, status=403)


async def test_export_scope_titles_totals_and_required_counts(branch):
    _, fetch = branch
    for org, title, users, assessed in (
        (None, "支部8（含下级，共 4 个组织）", {7, 1, 3, 8}, 3),
        (1, "支部1（仅本级）", {1, 3}, 1), (10, "支部10（仅本级）", set(), 0),
    ):
        book = await fetch("export", org)
        assert all(title in sheet["A1"].value for sheet in book)
        summary = {row[0]: row[1] for row in book["概览"].values}
        assert summary["学员总数"] == len(users)
        assert summary["正式考试计分人次"] == assessed
        rows = {r[0]: r for r in list(book["学员概况"].values)[2:]}
        assert set(rows) == users
        assert book["学员概况"].auto_filter.ref == f"A2:M{len(users) + 2}"
        if assessed:
            assert list(book["考试列表"].values)[2][4:6] == (len(users), assessed)
        if org is None:
            assert rows[8][5:8] == (2, 1, 0.5)
            assert rows[1][5:8] == (1, 1, 1)
            assert summary["正式考试平均分"] == 75


async def test_report_and_pdf_hide_old_organization_after_transfer(panel, monkeypatch):
    from app.api.v1.ai import evaluation_pdf
    from app.services import learning_export
    from app.services.statistics_service import get_evaluation_report

    db, actor, client = panel
    actor.role, actor.id = "branch_secretary", 3
    learner = await db.get(m.User, 1)
    personal = {"seconds": 360, "exam_count": 0, "grade": "良好", "scored_dimensions": 1,
                "details": [{"name": "学习投入度", "score": 80, "weight": 100,
                             "contribution": 80, "status": "可评估"}]}
    team = {"org_total": 12, "peer_count": 11, "peer_average": 81, "evaluation_rank": 4,
            "organization_note": "原组织人数", "sources": ["任务 原组织任务"]}
    for rid, origin in ((1, 2), (2, None), (3, 1)):
        evidence = {**personal, **team}
        if origin is not None:
            evidence["organization_id"] = origin
        db.add(m.AiEvaluationLog(id=rid, user_id=learner.id, evidence=evidence,
                                dimensions={"学习投入度": 80}, composite_score=80))
    await db.commit()

    # 验证实际交给 PDF 排版器的文字，避免对字体和 PDF 压缩格式产生依赖。
    monkeypatch.setattr(learning_export, "pdf", lambda title, lines: "\n".join(lines))
    for rid in (1, 2):
        for suffix in ("", "?org_id=1"):
            response = await client.get(f"/statistics/ranking/report/{rid}{suffix}")
            assert response.status_code == 200
            assert response.json()["evidence"] == personal
            assert "原组织" not in response.text
        for org in (None, 1):
            text = await evaluation_pdf(rid, db=db, user=actor, org_id=org)
            assert "原组织" not in text and "学习投入度" in text
        # 本人导出和全校管理员仍保留原始档案，组织视图不会改写历史记录。
        assert "原组织任务" in await evaluation_pdf(rid, db=db, user=learner)
        assert (await get_evaluation_report(db, rid))["evidence"]["peer_count"] == 11
    assert (await get_evaluation_report(db, 3, 1))["evidence"]["peer_average"] == 81
