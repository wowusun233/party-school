"""真实 HTTP 路由贯通图谱、条例审题、补学、记忆跟踪和遗传组卷。"""
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import func, select, update

from app import models as m
from app.services import adaptive_profile, revision_study
from app.services.adaptive_models import bkt_update, fsrs_update
from app.services.learning_metrics import today
from test_policy_workflow import (
    ANSWERS, BASE, DECIDE, DETAIL, ME, PRACTICE, PREVIEW, PUBLISH, START, SUBMIT,
    active, api, begin, decision,
)

pytestmark = pytest.mark.asyncio

TOPICS = "/adaptive/topics"
OVERVIEW = "/adaptive/overview"
PROFILE = "/adaptive/me"
SUGGESTIONS = "/adaptive/suggestions/1"
PLAN = "/adaptive/papers/preview"
BLUEPRINT = dict(counts=dict(single_choice=1, multi_choice=1, true_false=1),
                 target_difficulty=0., min_revised=0, seed=21)
PAPER = dict(confirmed=True, title="新规练习", duration_minutes=20, score=5, pass_score=10)


def confirm_path(preview):
    return f"/adaptive/papers/{preview['id']}/confirm"


def point(name, questions, materials=(), prerequisites=()):
    return dict(name=name, question_ids=questions, content_ids=list(materials),
                prerequisites=list(prerequisites))


def node(data, key):
    return next(t for t in data["topics"] if t["id"] == key)


async def add_items(api):
    async with api.sessions() as db:
        db.add_all([
            m.Question(id=2, question_type="single_choice", stem="自拟单选题", difficulty="hard",
                       options={"A": "甲", "B": "乙", "C": "丙"}, answer="B"),
            m.Question(id=3, question_type="multi_choice", stem="自拟多选题", difficulty="easy",
                       options={"A": "甲", "B": "乙", "C": "丙"}, answer="A,C"),
        ])
        await db.commit()


async def test_manual_graph_cycle_optimistic_version_and_access(api):
    await add_items(api)
    first = point("材料阅读", [1], [10])
    for uid in (2, 4):
        await api(OVERVIEW, uid=uid, status=403)
        await api(TOPICS, first, uid=uid, status=403)
        await api(PLAN, BLUEPRINT, uid=uid, status=403)
    await api(OVERVIEW, uid=5, status=401)
    await api(TOPICS, point("无效材料", [1], [999]), status=400)
    await api(TOPICS, point("无效题目", [999]), status=409)
    await api(TOPICS, point("重复题目", [1, 1]), status=422)
    a = await api(TOPICS, first)
    await api(TOPICS, first, status=409)
    b = await api(TOPICS, point("概念", [2], prerequisites=[a["id"]]))
    c = await api(TOPICS, point("应用", [2, 3], prerequisites=[b["id"]]))
    path = TOPICS + "/" + a["id"]
    edit = dict(first, name="阅读新版", revision=a["revision"])
    await api(path, dict(edit, prerequisites=[c["id"]]), method="PUT", status=400)
    await api(path, dict(edit, prerequisites=[a["id"]]), method="PUT", status=400)
    await api(path, edit, method="PUT", uid=4, status=403)
    current = await api(path, edit, method="PUT")
    assert current["name"] == "阅读新版" and current["revision"] > a["revision"]
    await api(path, edit, method="PUT", status=409)
    result = await api(OVERVIEW)
    assert not node(result, a["id"])["prerequisites"]
    assert node(result, b["id"])["prerequisites"] == [a["id"]]
    q2 = next(row for row in result["items"] if row["id"] == 2)
    assert set(q2["topic_ids"]) == {b["id"], c["id"]}
    assert not q2["calibrated"] and q2["samples"] == 0 and q2["difficulty"] == 1
    member = await api(PROFILE, uid=2)
    assert [r["id"] for r in node(member, a["id"])["articles"]] == [10]
    other = await api(PROFILE, uid=3)
    assert a["id"] not in {t["id"] for t in other["topics"]}
    assert not node(other, b["id"])["prerequisites"]
    assert "阅读新版" not in node(other, b["id"])["advice"]


async def test_graph_supplements_policy_candidates_without_approving(api):
    await add_items(api)
    await api(TOPICS, point("原题共同考点", [1, 2]))
    await api(TOPICS, point("同一学习原文", [3], [10]))
    data = await api(BASE, dict(PREVIEW, content_id=10))
    assert [r["question_id"] for r in data["reviews"]] == [1]
    await api(SUGGESTIONS, uid=4, status=403)
    found = await api(SUGGESTIONS)
    assert {s["id"]: s["topics"] for s in found} == {2: ["原题共同考点"], 3: ["同一学习原文"]}
    assert (await api(DETAIL))["review_count"] == 1
    linked = await api(DETAIL + "/reviews", dict(question_id=2, change_index=0))
    assert not linked["confirmed"] and linked["reviews"][1]["status"] == "pending"
    assert [s["id"] for s in await api(SUGGESTIONS)] == [3]
    assert (await api("/questions/2"))["answer"] == "B"


async def test_version_bound_bkt_and_fsrs_use_whole_group_and_delayed_evidence(api, monkeypatch):
    key = (await api(TOPICS, point("请假时限", [1], [10])))["id"]
    await api(PRACTICE, ANSWERS, uid=2)
    original = node(await api(PROFILE, uid=2), key)
    assert original["samples"] == 1 and original["version"] == 0
    assert original["mastery"] == pytest.approx(bkt_update(.25, True, guess=.5))
    pending = await begin(api, content_id=10)
    admin = await api(OVERVIEW)
    assert admin["items"][0]["held"] and not node(admin, key)["question_count"]
    assert (await api(PROFILE, uid=2))["available"] == 0
    review = (await api(DECIDE, decision(pending)))["reviews"][0]
    changed = node(await api(PROFILE, uid=2), key)
    assert not changed["rules"] and changed["version"] == review["id"]
    assert changed["previous_mastery"] == pytest.approx(original["mastery"])
    assert changed["mastery"] is None and changed["due_at"] is None
    assert node(await api(OVERVIEW), key)["question_ids"] == [review["active_question_id"]]
    await api(PUBLISH, dict(confirmed=True, audience="affected", revision=review["revision"]))
    assigned = node(await api(PROFILE, uid=2), key)
    assert assigned["rules"][0]["study_status"] == "pending"
    assert assigned["rules"][0]["study_id"] == 1
    other = await api(PROFILE, uid=3)
    assert other["available"] == 0 and not other["topics"]

    questions = {q["stem"]: q["answer"] for q in review["group"]}
    session = (await api(START, {}, uid=2))["session"]
    for i, q in enumerate(session["items"]):
        await api(SUBMIT, dict(session_id=session["id"], index=i, answer=questions[q["stem"]]), uid=2)
        if i < 2:
            partial = node(await api(PROFILE, uid=2), key)
            assert partial["samples"] == 0 and partial["mastery"] is None
    initial = node(await api(PROFILE, uid=2), key)
    assert initial["samples"] == 1 and initial["rules"][0]["study_status"] == "waiting"
    assert initial["mastery"] == pytest.approx(bkt_update(.25, True, guess=.125))
    assert initial["interval_days"] == fsrs_update(None, 3, 0)["interval_days"] == 3
    [card] = await api(ME, uid=2)
    due = datetime.fromisoformat(card["due_at"]).astimezone(timezone.utc).replace(tzinfo=None)
    # FSRS 第三天已到；测试保留题仍须等普通初测七天后才开放。
    now = due - timedelta(days=3)
    monkeypatch.setattr(revision_study, "utcnow", lambda: now)
    monkeypatch.setattr(adaptive_profile, "utcnow", lambda: now)
    early = node(await api(PROFILE, uid=2), key)
    assert early["due"] == 1 and early["rules"][0]["study_status"] == "waiting"
    await api(START, {}, uid=2, status=409)
    now = due + timedelta(seconds=1)
    assert node(await api(PROFILE, uid=2), key)["rules"][0]["study_status"] == "due"
    delayed = (await api(START, {}, uid=2))["retest"]
    wrong = "错误" if review["delayed"]["answer"] == "正确" else "正确"
    await api(SUBMIT, dict(session_id=delayed["id"], index=0, answer=wrong), uid=2)
    current = node(await api(PROFILE, uid=2), key)
    assert current["samples"] == 2 and current["rules"][0]["study_status"] == "completed"
    assert current["mastery"] == pytest.approx(bkt_update(initial["mastery"], False, guess=.5))
    memory = fsrs_update(fsrs_update(None, 3, 0), 1, 7)
    assert current["stability"] == pytest.approx(memory["stability"], abs=.0001)
    assert current["interval_days"] == memory["interval_days"] and current["due"] == 0
    summary = await api(OVERVIEW)
    admin_topic = node(summary, key)
    assert admin_topic["learners"] == 1 and admin_topic["samples"] == 2
    assert admin_topic["rules"][0]["retested"] == 1 and admin_topic["rules"][0]["retained"] == 0
    other_org = node(await api(OVERVIEW + "?org_id=2"), key)
    assert other_org["rules"][0]["assigned"] == 0 and other_org["samples"] == 0
    assert other_org["previous_mastery"] is None and other_org["mastery"] is None
    assert node(await api(OVERVIEW + "?org_id=1"), key)["rules"][0]["retested"] == 1
    # 旧版作答与补学、复测均不能冒充对新题本身的独立 IRT 样本。
    assert summary["items"][0]["samples"] == 0
    async with api.sessions() as db:
        assert await db.scalar(select(func.count(m.TestResult.id))) == 1
        await db.execute(update(m.LearningTask).values(start_date=today() + timedelta(days=1)))
        await db.commit()
    assert not (await api(PROFILE, uid=2))["topics"]


async def test_genetic_preview_draft_confirmation_and_replay(api):
    await add_items(api)
    first = await api(TOPICS, point("条例与判断", [1, 2]))
    second = await api(TOPICS, point("多选应用", [3]))
    request = dict(BLUEPRINT, topic_ids=[first["id"], second["id"]], min_revised=1)
    await api(PLAN, request, status=400)
    review = await active(api)
    preview = await api(PLAN, request)
    ids = [row["id"] for row in preview["items"]]
    assert set(ids) == {2, 3, review["active_question_id"]}
    assert preview["plan"]["coverage"] == 1 and preview["plan"]["revised_count"] == 1
    assert [row["id"] for row in (await api(PLAN, request))["items"]] == ids
    path = confirm_path(preview)
    await api(path, PAPER, uid=4, status=403)
    await api(path, dict(PAPER, confirmed=False), status=422)
    await api(path, dict(PAPER, pass_score=16), status=400)
    async with api.sessions() as db:
        assert not await db.scalar(select(m.ExamPaper.id))
    saved = await api(path, PAPER)
    assert await api(path, PAPER) == saved
    async with api.sessions() as db:
        paper = (await db.scalars(select(m.ExamPaper))).one()
        assert paper.id == saved["id"] and paper.status == "draft"
        assert paper.total_score == 15 and paper.pass_score == 10 and paper.duration_minutes == 20
        assert set(await db.scalars(select(m.PaperQuestion.question_id))) == set(ids)
        assert not await db.scalar(select(m.Test.id))


async def test_held_or_retired_question_cancels_existing_preview(api):
    await add_items(api)
    preview = await api(PLAN, BLUEPRINT)
    held = await begin(api)
    await api(PLAN, BLUEPRINT, status=400)
    await api(confirm_path(preview), PAPER, status=409)
    await api(DECIDE, decision(held))
    await api(confirm_path(preview), PAPER, status=409)
    async with api.sessions() as db:
        assert not await db.scalar(select(m.ExamPaper.id))


async def test_only_owner_can_confirm_and_graph_edit_invalidates_preview(api):
    await add_items(api)
    async with api.sessions() as db:
        db.add(m.User(id=6, username="reviewer", role="super_admin", status="active",
                      password_hash="-", real_name="另一管理员"))
        await db.commit()
    payload = point("遗传组卷范围", [1, 2, 3])
    topic = await api(TOPICS, payload)
    preview = await api(PLAN, dict(BLUEPRINT, topic_ids=[topic["id"]]))
    path = confirm_path(preview)
    assert all(row["correct_answer"] is None and row["analysis"] is None
               and "_answer" not in row and "_analysis" not in row for row in preview["items"])
    await api(path, PAPER, uid=6, status=404)
    await api(path, dict(PAPER, question_ids=[1]), status=422)
    await api(TOPICS + "/" + topic["id"], dict(payload, revision=topic["revision"],
                                               question_ids=[1, 2]), method="PUT")
    await api(path, PAPER, status=409)
    await api(PLAN, dict(BLUEPRINT, topic_ids=[topic["id"]]), status=400)
    async with api.sessions() as db:
        assert not await db.scalar(select(m.ExamPaper.id))


async def test_graph_follows_manual_question_replacements(api):
    point_id = (await api(TOPICS, point("理解与应用", [1])))["id"]
    await api(PRACTICE, ANSWERS, uid=2)
    q = await api("/questions/1")
    for suffix in ["（再核对）", "（更新）"]:
        before = {k: q[k] for k in ("stem", "answer", "options", "analysis")}
        q = await api("/questions/" + str(q["id"]),
                      dict(stem=q["stem"] + suffix, confirmed=True, before=before), method="PUT")
    info = await api(OVERVIEW)
    assert node(info, point_id)["question_ids"] == [q["id"]]
    assert info["items"][0]["samples"] == 0
    item = node(await api(PROFILE, uid=2), point_id)
    assert item["previous_mastery"] is not None and item["mastery"] is None


async def test_overview_org_scope_applies_to_all_evidence_and_question_samples(api):
    key = (await api(TOPICS, point("范围测试", [1])))["id"]
    await api(PRACTICE, ANSWERS, uid=2)
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    async with api.sessions() as db:
        db.add(m.ReviewEvent(user_id=3, item_id=1, source_id=1, question_id=1, correct=False,
                             reviewed_at=now, due_at=now, mastered=False))
        db.add(m.AdaptiveRun(user_id=3, mode="practice", plan={}, items=[], submitted_at=now,
                             feedback=[dict(id=1, is_correct=False, rating=1)]))
        await db.commit()
    combined = await api(OVERVIEW)
    one = await api(OVERVIEW + "?org_id=1")
    two = await api(OVERVIEW + "?org_id=2")
    empty = await api(OVERVIEW + "?org_id=999")
    assert [r["learners"] for r in [combined, one, two, empty]] == [3, 1, 2, 0]
    assert [r["observed"] for r in [combined, one, two, empty]] == [2, 1, 1, 0]
    assert [r["items"][0]["samples"] for r in [combined, one, two, empty]] == [2, 1, 1, 0]
    assert [node(r, key)["samples"] for r in [combined, one, two, empty]] == [3, 1, 2, 0]
    assert node(one, key)["mastery"] > node(two, key)["mastery"]
    assert node(empty, key)["mastery"] is None
    await api(OVERVIEW + "?org_id=2", uid=4, status=403)
    await api(OVERVIEW + "?org_id=0", status=422)
