"""多组织共用同一场考试时，按考生当前组织隔离成绩和分页总数。"""
from datetime import datetime
from io import BytesIO

import httpx
import pytest
import pytest_asyncio
from openpyxl import load_workbook

from app import models as m
from app.core.pagination import PaginationParams
from app.core.security import create_access_token
from app.main import app
from app.services import result_service
from test_policy_workflow import api

pytestmark = pytest.mark.asyncio
RESULTS = "/tests/1/results"


@pytest_asyncio.fixture
async def exams(api):
    # 内存夹具中 1 为管理员，2 在上级，3 和书记 4 同属组织 2。
    async with api.sessions() as db:
        for oid, parent in ((1, None), (2, 1), (3, 2), (4, 1)):
            db.add(m.Organization(id=oid, name=f"组织{oid}", org_code=f"B{oid}",
                                  org_type="branch", parent_id=parent))
        for uid, org, role in ((6, 3, "member"), (7, 4, "member"), (8, None, "member"),
                               (9, None, "branch_secretary"), (10, None, "super_admin")):
            db.add(m.User(id=uid, username=f"u{uid}", real_name=f"学员{uid}",
                          password_hash="-", role=role, org_id=org))
        for tid, creator in ((1, 1), (2, 1), (3, 4), (4, 9)):
            db.add(m.Test(id=tid, title=f"考试{tid}", test_type="formal_exam",
                          created_by=creator, status="ended"))
        for org in (1, 2, 3, 4):
            db.add(m.TestAssignment(test_id=1, assignee_type="org", assignee_id=org))
        # 6 已随组织分配，另有个人指派，人数只计一次。
        for uid in (6, 7, 8):
            db.add(m.TestAssignment(test_id=1, assignee_type="user", assignee_id=uid))
        # 上级、兄弟组织、未绑定组织的高分或夹在中间的成绩都不能影响书记翻页。
        for uid, score in ((2, 100), (7, 95), (6, 90), (8, 85), (3, 80)):
            db.add(m.TestResult(test_id=1, user_id=uid, total_score=score, status="graded"))
        for tid in (2, 3, 4):
            db.add(m.TestAssignment(test_id=tid, assignee_type="org", assignee_id=4))
            db.add(m.TestResult(test_id=tid, user_id=7, total_score=99, status="graded"))
        await db.commit()
    return api


async def test_secretary_scope_applies_before_count_and_pagination(exams):
    for page, uid in ((1, 6), (2, 3)):
        result = await exams(f"{RESULTS}?page={page}&page_size=1", uid=4)
        assert result["total"] == result["total_pages"] == 2
        assert [item["user_id"] for item in result["items"]] == [uid]


async def test_creator_cannot_bypass_organization_filter(exams):
    await exams("/tests/2/results", uid=4, status=403)
    own_exam = await exams("/tests/3/results", uid=4)
    assert own_exam["total"] == 0 and own_exam["items"] == []
    await exams("/tests/4/results", uid=9, status=403)
    async with exams.sessions() as db:
        empty = await result_service.get_test_results(db, 1, PaginationParams(), scope_org_ids=set())
        assert empty["total"] == 0 and empty["items"] == []


async def test_admin_is_global_and_member_only_sees_own_attempts(exams):
    for uid in (1, 10):
        result = await exams(RESULTS, uid=uid)
        assert result["total"] == 5
        assert [item["user_id"] for item in result["items"]] == [2, 7, 6, 8, 3]
    await exams(RESULTS, uid=3, status=403)
    own = await exams("/tests/results/my", uid=3)
    assert [item["user_id"] for item in own["items"]] == [3]


async def test_select_one_branch_for_list_detail_and_results(exams):
    listing = await exams("/tests/?page_size=1", uid=4)
    assert listing["total"] == 2 and listing["total_pages"] == 2
    assert listing["items"][0]["id"] == 3
    assert listing["items"][0]["assignments"] == [] and listing["items"][0]["assignment_count"] == 0
    for suffix, recipients, count, students in (
        ("", {("org", 2), ("org", 3), ("user", 6)}, 4, [6, 3]),
        ("?org_id=2", {("org", 2)}, 3, [3]),
        ("?org_id=3", {("org", 3), ("user", 6)}, 1, [6]),
    ):
        listing = await exams("/tests/" + suffix, uid=4)
        current = next(x for x in listing["items"] if x["id"] == 1)
        detail = await exams("/tests/1" + suffix, uid=4)
        assert current == detail
        assert detail["read_only"] is True
        assert {(a["assignee_type"], a["assignee_id"]) for a in detail["assignments"]} == recipients
        assert detail["assignment_count"] == count
        if suffix:
            assert listing["total"] == 1
        results = await exams(RESULTS + suffix, uid=4)
        assert [r["user_id"] for r in results["items"]] == students
    assert (await exams("/tests/", uid=1))["total"] == 4
    assert len((await exams("/tests/1", uid=1))["assignments"]) == 7
    assert (await exams("/tests/1?org_id=3", uid=1))["assignment_count"] == 1
    await exams("/tests/3?org_id=2", uid=4, status=403)
    for path in ("/tests/", "/tests/1", RESULTS, RESULTS + "/export"):
        await exams(path + "?org_id=4", uid=4, status=403)
        await exams(path, uid=9, status=403)
        await exams(path, uid=3, status=403)


async def test_shared_exam_and_external_attempts_cannot_be_changed(exams):
    original = await exams("/tests/1", uid=1)
    outside = next(a["id"] for a in original["assignments"] if a["assignee_id"] == 4)
    for method, suffix, body in (
        ("PUT", "", {"title": "越界改名"}),
        ("PUT", "/status", {"status": "published"}),
        ("DELETE", "", None),
        ("POST", "/assignments", {"assignee_type": "user", "assignee_ids": [3]}),
        ("DELETE", f"/assignments/{outside}", None),
    ):
        await exams("/tests/1" + suffix, body, method=method, uid=4, status=403)
    assert (await exams("/tests/1", uid=1)) == original
    # 即使由本人创建、且指派已撤销，仍须保护其他组织留下的成绩。
    async with exams.sessions() as db:
        db.add(m.Test(id=5, title="已撤销部分分配", test_type="formal_exam", created_by=4,
                      assignments=[m.TestAssignment(assignee_type="org", assignee_id=2)]))
        db.add(m.TestResult(test_id=5, user_id=7, total_score=89, status="graded"))
        await db.commit()
    assert (await exams("/tests/5", uid=4))["read_only"] is True
    await exams("/tests/5", method="DELETE", uid=4, status=403)
    assert (await exams("/tests/5/results", uid=1))["total"] == 1
    assert (await exams("/tests/1", {"title": "全校共考"}, method="PUT", uid=1))["title"] == "全校共考"


async def test_local_exam_edits_direct_assignments_and_empty_organization(exams):
    async with exams.sessions() as db:
        db.add(m.Organization(id=5, parent_id=3, name="空组织", org_code="B5", org_type="branch"))
        db.add(m.Test(id=5, title="下级考试", test_type="formal_exam", created_by=4,
                      assignments=[m.TestAssignment(assignee_type="user", assignee_id=6)]))
        await db.commit()
    assert (await exams("/tests/5?org_id=3", uid=4))["assignment_count"] == 1
    await exams("/tests/5?org_id=2", uid=4, status=403)
    for kind, forbidden in (("org", 4), ("user", 7)):
        await exams("/tests/5/assignments", {"assignee_type": kind, "assignee_ids": [forbidden]},
                    uid=4, status=403)
    added = await exams("/tests/5/assignments", {"assignee_type": "org", "assignee_ids": [5]}, uid=4)
    assert added["read_only"] is False
    assert (await exams("/tests/5?org_id=3", uid=4))["read_only"] is True
    assert len(added["assignments"]) == 2 and added["assignment_count"] == 1
    assert (await exams("/tests/5?org_id=5", uid=4))["assignment_count"] == 0
    assert (await exams("/tests/5/results?org_id=5", uid=4))["total"] == 0
    updated = await exams("/tests/5", {"title": "改名"}, uid=4, method="PUT")
    assert updated["title"] == "改名"
    await exams("/tests/5/status", {"status": "published"}, method="PUT", uid=4)
    assignment_id = next(a["id"] for a in added["assignments"] if a["assignee_type"] == "org")
    await exams(f"/tests/5/assignments/{assignment_id}", method="DELETE", uid=4)
    assert len((await exams("/tests/5", uid=4))["assignments"]) == 1


async def test_published_exam_keeps_last_assignment_until_replaced(exams):
    async with exams.sessions() as db:
        db.add(m.Test(id=5, title="直属组织考试", test_type="formal_exam", status="published",
                      created_by=4, assignments=[m.TestAssignment(assignee_type="org", assignee_id=3)]))
        await db.commit()
    old = (await exams("/tests/5", uid=4))["assignments"]
    path = f"/tests/5/assignments/{old[0]['id']}"
    for uid in (4, 1):
        await exams(path, method="DELETE", uid=uid, status=409)
        assert (await exams("/tests/5", uid=uid))["assignments"] == old
    await exams("/tests/5/start", method="POST", uid=3, status=403)

    await exams("/tests/5/assignments", {"assignee_type": "user", "assignee_ids": [3]}, uid=4)
    await exams(path, method="DELETE", uid=4)
    [last] = (await exams("/tests/5", uid=4))["assignments"]
    assert last["assignee_type"] == "user" and last["assignee_id"] == 3
    await exams(f"/tests/5/assignments/{last['id']}", method="DELETE", uid=4, status=409)
    await exams("/tests/5/start", method="POST", uid=6, status=403)


async def test_last_assignment_removable_in_drafts_finished_exams_and_practice(exams):
    async with exams.sessions() as db:
        for tid, kind, status in ((5, "formal_exam", "draft"), (6, "formal_exam", "ended"),
                                  (7, "practice", "published")):
            db.add(m.Test(id=tid, title=f"考试{tid}", test_type=kind, created_by=4, status=status,
                          assignments=[m.TestAssignment(assignee_type="org", assignee_id=3)]))
        await db.commit()
    for tid in (5, 6, 7):
        [assignment] = (await exams(f"/tests/{tid}", uid=4))["assignments"]
        await exams(f"/tests/1/assignments/{assignment['id']}", method="DELETE", uid=1, status=404)
        await exams(f"/tests/{tid}/assignments/{assignment['id']}", method="DELETE", uid=4)
        assert (await exams(f"/tests/{tid}", uid=4))["assignments"] == []


async def test_export_matches_all_pages_and_keeps_user_text_literal(exams):
    async with exams.sessions() as db:
        (await db.get(m.User, 6)).real_name = "=1+1"
        (await db.get(m.Organization, 3)).name = "=3+3"
        for attempt in range(2, 204):
            db.add(m.TestResult(test_id=1, user_id=6, attempt_number=attempt, total_score=75,
                                max_score=100, is_passed=True, status="graded",
                                submit_time=datetime(2026, 1, 1, 16)))
        await db.commit()

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test/api/v1") as client:
        async def export(uid, suffix=""):
            auth = {"Authorization": "Bearer " + create_access_token({"sub": str(uid)})}
            response = await client.get(RESULTS + "/export" + suffix, headers=auth)
            assert response.status_code == 200
            assert "spreadsheetml.sheet" in response.headers["Content-Type"]
            assert response.headers["Content-Disposition"].endswith(".xlsx")
            return load_workbook(BytesIO(response.content)).active

        sheet = await export(4)
        assert "组织2（含下级" in sheet["A1"].value
        assert all(c.data_type != "f" for row in sheet for c in row)
        rows = list(sheet.values)[2:]
        assert len(rows) == 204
        combined = []
        for page in (1, 2):
            data = await exams(f"{RESULTS}?page={page}&page_size=200", uid=4)
            combined.extend((r["user_id"], r["attempt_number"]) for r in data["items"])
        assert [(row[0], row[3]) for row in rows] == combined
        assert rows[-1][1:] == ("=1+1", "=3+3", 203, 75, 100, "通过", "已判分", datetime(2026, 1, 2))
        local = await export(4, "?org_id=2")
        assert "组织2（仅本级）" in local["A1"].value
        assert local.max_row == 3 and local["A3"].value == 3
        assert (await export(1)).max_row == 209


async def test_creation_and_practice_counts_respect_the_organization_tree(exams):
    async with exams.sessions() as db:
        db.add(m.ExamPaper(id=1, title="练习卷", total_score=100, pass_score=60, duration_minutes=40))
        await db.commit()
    body = dict(test_type="practice", paper_id=1, title="单元练习", assignee_type="org",
                assignee_ids=[2, 3], start_time="2026-03-01T08:00:00", end_time="2026-03-01T12:00:00")
    await exams("/tests/", body, uid=9, status=403)
    await exams("/tests/", {**body, "assignee_ids": [2, 4]}, uid=4, status=403)
    result = await exams("/tests/", body, uid=4)
    assert result["assignment_count"] == 4
    detail = await exams(f"/tests/{result['id']}?org_id=3", uid=4)
    assert detail["assignment_count"] == 1 and detail["created_by"] is None
    assert len(detail["assignments"]) == 1
    assert detail["assignments"][0]["assignee_id"] == 3


async def test_start_exam_or_practice_checks_actual_recipient_before_creating_an_attempt(exams):
    from sqlalchemy import select

    async with exams.sessions() as db:
        db.add(m.ExamPaper(id=1, title="试卷", total_score=1, pass_score=1, duration_minutes=15,
                           status="published", paper_questions=[m.PaperQuestion(question_id=1, score=1)]))
        for tid, kind in ((5, "formal_exam"), (6, "formal_exam"), (7, "practice"), (8, "practice")):
            db.add(m.Test(id=tid, title=f"考试{tid}", test_type=kind, paper_id=1, status="published"))
        db.add_all([
            m.TestAssignment(test_id=5, assignee_type="org", assignee_id=3),
            m.TestAssignment(test_id=5, assignee_type="user", assignee_id=7),
            m.TestAssignment(test_id=7, assignee_type="org", assignee_id=3),
        ])
        await db.commit()

    # 上级书记拥有管理范围不代表本人可以作答，下级直属成员和单独指派人员可以作答。
    for uid in (3, 4, 8):
        await exams("/tests/5/start", uid=uid, method="POST", status=403)
    for uid in (6, 7):
        assert (await exams("/tests/5/start", uid=uid, method="POST"))["attempt_id"]
    await exams("/tests/7/start", uid=3, method="POST", status=403)
    assert (await exams("/tests/7/start", uid=6, method="POST"))["attempt_id"]
    async with exams.sessions() as db:
        attempts = await db.scalars(select(m.TestResult.user_id).where(m.TestResult.test_id == 5))
        assert set(attempts) == {6, 7}
    # 无分配的历史正式考试与自主练习沿用原规则。
    for tid in (6, 8):
        assert (await exams(f"/tests/{tid}/start", uid=3, method="POST"))["attempt_id"]


async def test_resume_own_attempt_keeps_original_questions_order_and_hides_grades(exams):
    async with exams.sessions() as db:
        db.add(m.Question(id=2, question_type="single_choice", stem="原题", answer="C",
                          options=[{"key": k, "text": k + "选项", "is_correct": k == "C"}
                                   for k in "ABC"], analysis="旧题解析"))
        db.add(m.ExamPaper(id=1, title="试卷", total_score=2, pass_score=1, duration_minutes=15,
                           status="published", shuffle_questions=True, shuffle_options=True,
                           paper_questions=[m.PaperQuestion(question_id=i, score=1) for i in (1, 2)]))
        db.add(m.Test(id=5, title="考试", test_type="formal_exam", paper_id=1, status="published",
                      assignments=[m.TestAssignment(assignee_type="org", assignee_id=2)]))
        await db.commit()
    started = await exams("/tests/5/start", uid=3, method="POST")
    aid = started["attempt_id"]
    path = f"/tests/5/attempts/{aid}"
    saved = await exams(path + "/answers", {"question_id": 2, "user_answer": "C"}, uid=3)
    assert set(saved) == {"id", "question_id", "message"}
    assert await exams("/tests/5/attempts", uid=4) == []
    [other] = await exams("/tests/1/attempts", uid=3)
    assert other["test_id"] == 1 and other["id"] != aid and other["questions"] == []
    await exams(path + "/result", uid=4, status=404)
    await exams(f"/tests/1/attempts/{aid}/result", uid=3, status=404)
    async with exams.sessions() as db:
        (await db.get(m.Question, 2)).status = "inactive"
        db.add(m.Question(id=3, question_type="single_choice", stem="新版试题", answer="A",
                          options={"A": "甲", "B": "乙"}))
        await db.commit()

    [attempt] = await exams("/tests/5/attempts", uid=3)
    assert attempt["id"] == aid and attempt["status"] == "in_progress"
    assert attempt["duration_minutes"] == 15
    for key in ("start_time", "end_time_limit"):
        assert datetime.fromisoformat(attempt[key].replace("Z", "+00:00")) == datetime.fromisoformat(
            started[key].replace("Z", "+00:00")
        )
    assert {q["id"] for q in attempt["questions"]} == {1, 2}
    for q, original in zip(attempt["questions"], started["questions"], strict=True):
        assert q == {**original, "user_answer": "C" if q["id"] == 2 else None}
        assert set(q) == {"id", "sort_order", "question_type", "stem", "options", "user_answer"}
        assert all(set(o) == {"key", "text"} for o in q["options"])

    async def mine(uid):
        return next(t for t in (await exams("/tests/my/list", uid=uid))["items"] if t["id"] == 5)

    own = await mine(3)
    assert own["attempt_count"] == 1 and own["in_progress_attempt_id"] == aid
    assert (await mine(4))["in_progress_attempt_id"] is None
    for item in (await exams(path + "/result", uid=3),
                 next(r for r in (await exams("/tests/results/my", uid=3))["items"] if r["id"] == aid),
                 (await exams("/tests/5/results", uid=4))["items"][0]):
        assert item["answers"] == [] and item["total_score"] is None and item["is_passed"] is None
    submitted = await exams(path + "/submit", method="POST", uid=3)
    assert submitted["total_score"] == 1 and submitted["is_passed"]
    assert (await mine(3))["in_progress_attempt_id"] is None
    assert (await exams("/tests/5/attempts", uid=3))[0]["questions"] == []
    details = (await exams(path + "/result", uid=3))["answers"]
    old = next(a for a in details if a["question_id"] == 2)
    assert old["is_correct"] and old["correct_answer"] == "C" and old["analysis"] == "旧题解析"


async def test_legacy_null_question_and_score_keep_historical_results_readable(exams):
    async with exams.sessions() as db:
        result = m.TestResult(test_id=1, user_id=3, attempt_number=2, status="graded",
                              total_score=0, max_score=1, is_passed=False,
                              answers=[m.TestAnswer(question_id=None, user_answer="A", score_awarded=None)])
        db.add(result)
        await db.commit()
        aid = result.id
    for path, uid in (("/tests/results/my", 3), (RESULTS, 4), (RESULTS, 1)):
        rows = (await exams(path, uid=uid))["items"]
        item = next(r for r in rows if r["id"] == aid)
        assert item["total_score"] == 0 and item["is_passed"] is False
        assert item["answers"][0]["question_id"] is None
        assert item["answers"][0]["user_answer"] == "A"
    item = await exams(f"/tests/1/attempts/{aid}/result", uid=3)
    assert item["answers"][0]["question_id"] is None
