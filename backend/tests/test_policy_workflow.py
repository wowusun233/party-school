"""从原题、条例审核到七日复测的真实路由集成。每个请求使用不同的数据库会话。"""
from datetime import timedelta

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ai_models import embedding
from app import database, models as m
from app.core.security import create_access_token
from app.main import app
from app.models.policy import utcnow
from app.services import policy_service, question_versions, revision_study
from app.services.learning_metrics import today

pytestmark = pytest.mark.asyncio
OLD = "第一条 普通请假应至少提前3天提交。经批准免除时限的除外。"
NEW = "第二条 普通请假应至少提前5天提交。经批准免除时限的除外。"
STEM = "未获豁免时，普通请假提前3天提交符合时限要求。"
PREVIEW = dict(title="校规", source="演示材料", old_text=OLD, new_text=NEW, effective_date="2024-01-01")
BASE = "/policy-revisions/"
DETAIL = BASE + "1"
REVIEW = DETAIL + "/reviews/1"
DECIDE = REVIEW + "/decision"
PUBLISH = REVIEW + "/publish"
ME = "/revision-study/me"
START = "/revision-study/1/start"
SUBMIT = "/revision-study/1/answers"
PRACTICE = "/questions/practice/submit"
ANSWERS = dict(question_ids=[1], answers={"1": "A"})


@pytest_asyncio.fixture
async def api(monkeypatch):
    monkeypatch.setattr(embedding, "embedding_available", lambda: False)
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    sessions = async_sessionmaker(engine, autoflush=False, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(database.Base.metadata.create_all)
    async with sessions() as db:
        for i, role in enumerate(["admin", "member", "member", "branch_secretary", "admin"], 1):
            db.add(m.User(id=i, username=f"test{i}", real_name=f"用户{i}", password_hash="-",
                          role=role, status="inactive" if i == 5 else "active", org_id=1 if i==2 else 2))
        db.add(m.Question(id=1, question_type="true_false", answer="正确", analysis="旧解析",
                          stem=STEM, options={"A": "正确", "B": "错误"}))
        db.add(m.LearningContent(id=10, title="校规", body_text=OLD, content_type="article",
                                 is_public=False, status="published"))
        db.add(m.LearningTask(id=11, org_id=1, title="本支部学习", status="active"))
        db.add(m.TaskContentItem(task_id=11, content_id=10))
        await db.commit()

    async def connection():
        async with sessions() as db:
            yield db

    app.dependency_overrides[database.get_db] = connection
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                     base_url="http://test/api/v1") as client:
            async def call(path, body=None, *, uid=1, status=200, method=None):
                auth = "Bearer " + create_access_token({"sub": str(uid)})
                response = await client.request(method or ("GET" if body is None else "POST"), path,
                                                json=body, headers={"Authorization": auth})
                assert response.status_code == status, (path, response.text[:600])
                return response.json()
            call.sessions = sessions
            yield call
    finally:
        del app.dependency_overrides[database.get_db]
        await engine.dispose()


def decision(r, action="approve"):
    return dict(action=action, confirmed=True, revision=r["revision"], note="核对原文")


def draft(r):
    return {k: r[k] for k in ["proposal", "revision", "group", "delayed"]}


async def begin(api, **fields):
    data = await api(BASE, {**PREVIEW, **fields})
    assert not data["confirmed"] and data["review_count"] == 1
    return (await api(DETAIL + "/confirm", dict(confirmed=True)))["reviews"][0]


async def active(api, **fields):
    return (await api(DECIDE, decision(await begin(api, **fields))))["reviews"][0]


async def test_approval_gates_and_history(api):
    await api(BASE, PREVIEW, uid=4, status=403)
    await api(BASE, PREVIEW, uid=5, status=401)
    await api(PRACTICE, ANSWERS, uid=2)
    r = (await api(BASE, PREVIEW))["reviews"][0]
    assert r["before"]["answer"] == "正确" and r["proposal"]["answer"] == "错误"
    assert r["answer_count"] == 1 and r["status"] == "pending"
    assert (await api("/questions/random/list", uid=2))[0]["correct_answer"] == "A"
    await api(DECIDE, decision(r), status=400)
    await api(DETAIL + "/confirm", {"confirmed": "true"}, status=422)
    await api(DETAIL + "/confirm", {"confirmed": True})
    assert (await api("/questions/1"))["answer"] == "正确"
    assert not await api("/questions/random/list", uid=2)
    await api(PRACTICE, ANSWERS, uid=2, status=409)
    await api(PUBLISH, dict(confirmed=True, revision=r["revision"], audience="all"), status=409)
    await api(DECIDE, decision(r), uid=2, status=403)
    await api(DECIDE, {**decision(r), "confirmed": False}, status=422)
    await api(DECIDE, {**decision(r), "proposal": r["proposal"]}, status=422)
    await api("/questions/1", dict(answer="错误", confirmed=True, before=r["before"]),
              method="PUT", status=409)
    approved = (await api(DECIDE, decision(r)))["reviews"][0]
    assert approved["status"] == "active" and approved["approved_by"] == 1
    assert approved["active_question_id"] != 1 and not approved["published"]
    await api(DECIDE, decision(r), status=409)
    assert not await api(ME, uid=2)
    [new] = await api("/questions/random/list", uid=2)
    assert new["correct_answer"] == "B" and new["id"] == approved["active_question_id"]
    async with api.sessions() as db:
        old = await db.scalar(select(m.TestAnswer))
        assert old.is_correct and old.question.answer == "正确" and old.question.status == "inactive"
        assert await db.scalar(select(func.count(m.Question.id))) == 2


async def test_future_revision_reapproval_and_automatic_activation(api, monkeypatch):
    tomorrow = today() + timedelta(days=1)
    r = await begin(api, effective_date=tomorrow.isoformat())
    scheduled = (await api(DECIDE, decision(r)))["reviews"][0]
    assert scheduled["status"] == "approved" and not scheduled["active_question_id"]
    payload = draft(scheduled)
    payload["proposal"]["stem"] = "新版规定下，" + STEM
    new = (await api(REVIEW, payload, method="PUT"))["reviews"][0]
    assert new["status"] == "pending" and not new["approved_by"] and new["revision"] > scheduled["revision"]
    await api(DECIDE, decision(scheduled), status=409)
    assert (await api("/questions/random/list", uid=2))[0]["id"] == 1
    await api(DECIDE, decision(new))
    monkeypatch.setattr(policy_service, "today", lambda: tomorrow)
    monkeypatch.setattr(question_versions, "today", lambda: tomorrow)
    [row] = await api("/questions/random/list", uid=2)
    assert row["id"] != 1 and row["stem"] == "新版规定下，" + STEM
    assert (await api(DETAIL))["reviews"][0]["status"] == "active"
    assert (await api("/questions/1"))["stem"] == STEM


async def test_pause_reject_and_false_positive(api):
    r = await begin(api)
    for action in ["pause", "resume", "reject", "resume", "dismiss"]:
        r = (await api(DECIDE, decision(r, action)))["reviews"][0]
        assert not r["active_question_id"]
        assert bool(await api("/questions/random/list", uid=2)) == (action == "dismiss")
    assert (await api("/questions/1"))["answer"] == "正确"
    assert len(r["history"]) == 6


@pytest.mark.parametrize("changed", ["article", "question"])
async def test_conflicts_never_overwrite(api, changed):
    r = await begin(api, content_id=10)
    async with api.sessions() as db:
        if changed == "article":
            await db.execute(update(m.LearningContent).values(body_text="原文已改"))
        else:
            await db.execute(update(m.Question).values(stem="另一个管理员已改题"))
        await db.commit()
    await api(DECIDE, decision(r), status=409)
    assert (await api(DETAIL))["reviews"][0]["status"] == "conflict"
    assert (await api("/questions/1"))["answer"] == "正确"
    assert not await api(ME, uid=2)


async def test_direct_edit_also_requires_snapshot_and_confirmation(api):
    q = await api("/questions/1")
    before = {k: q[k] for k in ("stem", "options", "analysis", "answer")}
    payload = dict(stem="新题", answer="错误", before=before)
    await api("/questions/1", payload, method="PUT", status=400)
    payload["confirmed"] = True
    await api("/questions/1", {**payload, "before": {**before, "answer": "错误"}}, method="PUT", status=409)
    await api("/questions/1", {**payload, "answer": "C"}, method="PUT", status=400)
    assert (await api("/questions/1"))["stem"] == STEM
    q2 = await api("/questions/1", payload, method="PUT")
    assert q2["id"] != 1 and q2["stem"] == "新题" and q2["answer"] == "错误"
    await api("/questions/1", {"status": "active"}, method="PUT", status=409)


async def test_access_scope_revoked_and_assignment_ownership(api):
    await api(BASE, {**PREVIEW, "content_id": 10, "old_text": "错文"}, status=409)
    r = await active(api, content_id=10)
    await api(PUBLISH, dict(confirmed=True, revision=r["revision"], audience="affected"), status=400)
    data = await api(PUBLISH, dict(confirmed=True, revision=r["revision"], audience="all"))
    assert data["reviews"][0]["stats"]["assigned"] == 1
    assert not await api(ME, uid=3)
    await api(START, {}, uid=3, status=404)
    assert len(await api(ME, uid=2)) == 1
    async with api.sessions() as db:
        await db.execute(update(m.LearningTask).values(start_date=today() + timedelta(days=1)))
        await db.commit()
    await api(START, {}, uid=2, status=404)
    assert not await api(ME, uid=2)


async def test_diagnostics_first_answers_retest_and_metrics(api, monkeypatch):
    await api(PRACTICE, ANSWERS, uid=2)
    review = await active(api)
    options = dict(confirmed=True, revision=review["revision"], audience="affected")
    info = await api(PUBLISH, options)
    await api(PUBLISH, options, status=409)
    assert info["reviews"][0]["stats"]["assigned"] == 1
    assert not await api(ME, uid=3)
    [initial] = await api(ME, uid=2)
    assert initial["status"] == "pending" and initial["session"] is None
    await api(SUBMIT, dict(session_id=2, index=0, answer="正确"), uid=2, status=409)
    session = (await api(START, {}, uid=2))["session"]
    assert session == (await api(START, {}, uid=2))["session"]
    assert not session["result"] and session["total"] == 3
    by_stem = {q["stem"]: q["answer"] for q in review["group"]}
    for item in session["items"]:
        assert all(item[key] is None for key in ("correct_answer", "analysis", "role", "is_correct"))
        payload = dict(session_id=session["id"], index=item["index"], answer=by_stem[item["stem"]])
        await api(SUBMIT, payload, uid=3, status=404)
        card = await api(SUBMIT, payload, uid=2)
        assert card == await api(SUBMIT, payload, uid=2)
        other = "正确" if payload["answer"] == "错误" else "错误"
        await api(SUBMIT, {**payload, "answer": other}, uid=2, status=409)
        if item["index"] < 2:
            assert not card["session"]["result"]
            assert all(not q["correct_answer"] and q["is_correct"] is None for q in card["session"]["items"])
    assert card["status"] == "waiting" and not card["retest"] and card["session"]["result"]["passed"]
    assert {q["role"] for q in card["session"]["items"]} == {"base", "paraphrase", "condition"}
    await api(START, {}, uid=2, status=409)
    await api(SUBMIT, dict(session_id=3, index=0, answer="正确"), uid=2, status=409)
    now = utcnow()
    monkeypatch.setattr(revision_study, "utcnow", lambda: now + timedelta(days=7))
    [due] = await api(ME, uid=2)
    assert due["status"] == "due" and not due["session"] and not due["new_text"]
    retest = (await api(START, {}, uid=2))["retest"]
    assert retest["total"] == 1 and retest["items"][0]["stem"] not in by_stem
    assert retest["items"][0]["correct_answer"] is None
    card = await api(SUBMIT, dict(session_id=retest["id"], index=0,
                                  answer=review["delayed"]["answer"]), uid=2)
    assert card["status"] == "completed" and card["retest"]["result"]["passed"]
    stats = (await api(DETAIL))["reviews"][0]["stats"]
    assert stats == dict(assigned=1, completed=1, passed=1, condition=1, paraphrase=1, retested=1, retained=1)
    async with api.sessions() as db:
        report = await revision_study.period_statistics(db, 2, today(), today())
        assert report["completed"] == 1 and report["retested"] == 0  # 当天仅初测
        assert await db.scalar(select(func.count(m.TestResult.id))) == 1
        assert await db.scalar(select(func.count(m.ReviewEvent.id))) == 0


async def test_incomplete_diagnostic_and_answer_controls(api):
    review = await active(api)
    payload = draft(review)
    payload["delayed"] = payload["group"][1]
    r = (await api(REVIEW, payload, method="PUT"))["reviews"][0]
    await api(PUBLISH, dict(confirmed=True, revision=r["revision"], audience="all"), status=400)
    assert not await api(ME, uid=2)
    payload = draft(r)
    payload["proposal"]["answer"] = "正确"
    await api(REVIEW, payload, method="PUT", status=409)


async def test_diagnostic_discriminates_condition_and_paraphrase():
    group = [dict(answer=a) for a in ("正确", "正确", "错误")]
    for answers, expected in [(("错误", "正确", "错误"), (False, False)),
                              (("正确", "正确", "正确"), (True, False)),
                              (("错误", "错误", "正确"), (False, True))]:
        result = revision_study.diagnose(group, dict(order=[1, 2, 0], answers=answers))
        assert not result["passed"] and (result["paraphrase"], result["condition"]) == expected


async def test_paper_impact_and_held_question_links(api):
    async with api.sessions() as db:
        db.add(m.PaperGroup(id=1, title="平行卷", set_count=2))
        db.add(m.ExamPaper(id=1, title="党课试卷", status="published", total_score=1, pass_score=1,
                           paper_group_id=1, duration_minutes=15,
                           paper_questions=[m.PaperQuestion(question_id=1, score=1)]))
        db.add_all([
            m.Test(id=1, title="单卷", test_type="formal_exam", paper_id=1),
            m.Test(id=2, title="平行卷", test_type="formal_exam", paper_ids=[1, 2], status="published"),
            m.Test(id=3, title="整组", test_type="formal_exam", paper_group_id=1, status="published"),
            m.Test(id=4, title="无关联", test_type="formal_exam", paper_ids=[2]),
            m.TestResult(test_id=3, user_id=2, start_time=utcnow(), attempt_number=1),
        ])
        await db.commit()
    r = await begin(api)
    assert r["paper_count"] == 1 and r["papers"][0]["title"] == "党课试卷"
    assert [(t["id"], t["frozen"]) for t in r["papers"][0]["exams"]] == [(1, False), (2, False), (3, True)]
    [row] = (await api("/questions/"))["items"]
    assert row["held"] and row["held_policy_id"] == 1
    await api(DECIDE, decision(r, "dismiss"))
    assert not (await api("/questions/1"))["held"]


async def test_manual_binding_and_independent_report_snapshot(api):
    async with api.sessions() as db:
        db.add(m.Question(id=2, question_type="single_choice", stem="该选哪一项？",
                          options={"A": "甲", "B": "乙"}, answer="A"))
        await db.commit()
    await api(BASE, PREVIEW)
    path = DETAIL + "/reviews"
    data = await api(path, dict(question_id=2, change_index=0))
    await api(path, dict(question_id=2, change_index=0), status=409)
    await api(path, dict(question_id=2, change_index=3), status=400)
    r = data["reviews"][1]
    assert r["proposal"]["answer"] == "A"
    link = path + "/" + str(r["id"])
    payload = draft(r)
    payload["proposal"]["answer"] = "Z"
    await api(link, payload, method="PUT", status=400)
    payload["proposal"]["answer"] = "B"
    data = await api(link, payload, method="PUT")
    await api(DETAIL + "/confirm", {"confirmed": True})
    await api(link + "/decision", decision(data["reviews"][1]))
    q = (await api(DETAIL))["reviews"][1]
    assert (await api("/questions/" + str(q["active_question_id"])))["answer"] == "B"
    before = await api("/ai/evaluation/me?reuse=true", {}, uid=2)
    assert "transfer_diagnostic" not in before["evidence"]
    r = (await api(DECIDE, decision(data["reviews"][0])))["reviews"][0]
    await api(PUBLISH, dict(confirmed=True, audience="all", revision=r["revision"]))
    session = (await api(START, {}, uid=2))["session"]
    for i in range(3):
        await api(SUBMIT, dict(session_id=session["id"], index=i, answer="正确"), uid=2)
    after = await api("/ai/evaluation/me?reuse=true", {}, uid=2)
    assert after["id"] != before["id"]
    assert after["evidence"]["transfer_diagnostic"]["completed"] == 1
    assert after["dimensions"] == before["dimensions"] and after["composite_score"] == before["composite_score"]


async def test_preview_is_read_only_and_stale_source_blocks_approval(api):
    r = (await api(BASE, PREVIEW))["reviews"][0]
    q = await api("/questions/1", dict(before=r["before"], stem="管理员独立修正题干",
                                       confirmed=True), method="PUT")
    assert q["id"] != 1
    await api(DETAIL + "/confirm", dict(confirmed=True))
    await api(DECIDE, decision(r), status=409)
    assert (await api("/questions/random/list", uid=2))[0]["stem"] == "管理员独立修正题干"


async def test_overlapping_future_approvals_and_stale_activation(api, monkeypatch):
    future = today() + timedelta(days=2)
    fields = dict(effective_date=future.isoformat())
    r = await begin(api, **fields)
    await api(DECIDE, decision(r))
    r2 = (await api(BASE, {**PREVIEW, **fields}))["reviews"][0]
    await api(BASE + "2/confirm", dict(confirmed=True))
    await api(BASE + "2/reviews/2/decision", decision(r2), status=409)
    async with api.sessions() as db:
        await db.execute(update(m.Question).values(analysis="新证据"))
        await db.commit()
    monkeypatch.setattr(policy_service, "today", lambda: future)
    assert (await api(DETAIL))["reviews"][0]["status"] == "conflict"
    assert (await api("/questions/1"))["analysis"] == "新证据"
    assert len((await api("/questions/"))["items"]) == 1
