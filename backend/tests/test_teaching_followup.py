"""周报发布与复查走真实 HTTP 路由，数据库隔离在内存里。"""
from datetime import datetime, timedelta

import pytest
from sqlalchemy import func, select, update

from app import models as m
from app.services import teaching_followup as follow
from app.models.teaching_followup import TeachingFollowup
from test_policy_workflow import ANSWERS, PRACTICE, api

pytestmark = pytest.mark.asyncio
ROOT = "/admin/teaching-followups"
SUMMARY = ROOT + "/summary"
PUBLISH = ROOT + "/publish"
TASK = dict(kind="task", activity_id=12, org_id=1, topic_id="point:1", expected_members=7, confirmed=True,
            track=True, preview=dict(title="阅读", ids=[10], start="2026-10-10", end="2026-10-17",
                                    description="", mandatory=True))
NOW = datetime(2026, 10, 10, 4)  # UTC，对应北京中午
WEEK = timedelta(days=7)


async def setup_plan(api, monkeypatch):
    monkeypatch.setattr(follow, "utcnow", lambda: NOW)
    async with api.sessions() as db:
        for i in (1, 2):
            db.add(m.Organization(id=i, name=f"第{i}支部", org_code=str(i), org_type="branch"))
        for i in (6, 7, 8, 9, 10, 11):
            db.add(m.User(id=i, username=f"u{i}", real_name=f"学员{i}", password_hash="-", org_id=1))
        db.add(m.LearningTask(id=12, assigned_by=1, org_id=1, title="阅读", status="draft",
                              start_date=NOW.date(), end_date=(NOW + WEEK).date()))
        db.add(m.TaskContentItem(task_id=12, content_id=10))
        db.add(m.KnowledgePoint(id=1, name="请假时限"))
        db.add(m.PointMaterial(point_id=1, content_id=10))
        db.add(m.PointQuestion(point_id=1, question_id=1))
        for i in range(2, 5):
            db.add(m.Question(id=i, question_type="true_false", answer="正确",
                              difficulty="hard" if i == 3 else "medium", stem=f"新题{i}", options={}))
            db.add(m.PointQuestion(point_id=1, question_id=i))
        db.add(m.Test(id=1, title="自主练习", test_type="practice", status="published"))
        await db.commit()
    catalog = await api("/admin/teaching-week/options?org_id=1")
    monkeypatch.setitem(TASK, "expected_audience", catalog["audience_key"])
    assert catalog["audience_count"] == 7


async def test_same_title_assigned_practice_cannot_receive_self_study_answers(api, monkeypatch):
    await setup_plan(api, monkeypatch)
    async with api.sessions() as db:
        db.add(m.Test(id=5, title="自主练习", test_type="practice", status="published"))
        db.add(m.TestAssignment(test_id=5, assignee_type="org", assignee_id=2))
        await db.commit()
    await api(PRACTICE, ANSWERS, uid=2)
    async with api.sessions() as db:
        assert (await db.scalars(select(m.TestResult.test_id))).all() == [1]


async def answers(db, uid, when, attempt, *pairs, test=1):
    result = m.TestResult(user_id=uid, test_id=test, attempt_number=attempt,
                          submit_time=when, total_score=1, max_score=2, status="submitted")
    db.add(result)
    await db.flush()
    for qid, correct in pairs:
        db.add(m.TestAnswer(result_id=result.id, question_id=qid, user_answer="A", is_correct=correct))


async def test_secretary_can_read_shared_followup_but_only_manage_own_plan(api, monkeypatch):
    await setup_plan(api, monkeypatch)
    async with api.sessions() as db:
        db.add(m.User(id=12, username="local-secretary", real_name="书记", role="branch_secretary",
                      password_hash="-", org_id=1))
        await db.commit()
    for path in ("", "/detail", "/options", "/interpret"):
        await api("/admin/teaching-week" + path + "?org_id=2", uid=12,
                  method="POST" if path == "/interpret" else "GET", status=403)
    assert (await api("/admin/teaching-week/options", uid=12)) == [{"id": 1, "name": "第1支部"}]
    assert len((await api("/admin/teaching-week/detail"))["organizations"]) == 2
    assert len((await api("/admin/teaching-week/detail", uid=12))["organizations"]) == 1
    catalog = await api("/admin/teaching-week/options?org_id=1", uid=12)
    verified = dict(TASK, expected_audience=catalog["audience_key"])
    await api(PUBLISH, verified, uid=12, status=403)
    published = await api(PUBLISH, verified)
    [item] = (await api(ROOT, uid=12))["items"]
    assert item["id"] == published["id"] and not item["can_close"]
    await api(f"{ROOT}/{item['id']}/close", {"confirmed": True}, uid=12, status=403)
    assert (await api(SUMMARY, uid=12))["pending_count"] == 1
    assert (await api(SUMMARY, uid=4))["pending_count"] == 0


async def test_confirm_scope_dedup_and_close(api, monkeypatch):
    await setup_plan(api, monkeypatch)
    assert await api(SUMMARY) == dict(enabled=True, due_count=0, pending_count=0)
    await api(SUMMARY, uid=2, status=403)
    await api(SUMMARY + "?org_id=1", uid=4, status=403)
    await api(PUBLISH, TASK, uid=4, status=403)
    await api(PUBLISH, dict(TASK, confirmed=False), status=422)
    await api(PUBLISH, dict(TASK, expected_members=6), status=409)
    await api(PUBLISH, dict(TASK, org_id=2), status=409)
    async with api.sessions() as db:
        assert (await db.get(m.LearningTask, 12)).status == "draft"
        assert not await db.scalar(select(func.count()).select_from(TeachingFollowup))
    published = await api(PUBLISH, TASK)
    await api(PUBLISH, TASK, status=409)
    assert (await api(SUMMARY))["pending_count"] == 1
    assert (await api(SUMMARY, uid=4))["pending_count"] == 0
    assert not (await api(ROOT, uid=4))["items"]
    path = ROOT + "/" + str(published["id"]) + "/close"
    await api(path, {"confirmed": True}, uid=4, status=404)
    async with api.sessions() as db:
        assert (await db.get(m.LearningTask, 12)).status == "active"
        assert await db.scalar(select(func.count()).select_from(TeachingFollowup)) == 1
    monkeypatch.setattr(follow, "utcnow", lambda: NOW + WEEK)
    assert (await api(SUMMARY))["due_count"] == 1
    await api(path, {"confirmed": True})
    assert not (await api(ROOT))["items"]
    async with api.sessions() as db:
        assert (await db.get(m.LearningTask, 12)).status == "active"


async def test_fixed_cohort_first_answers_new_questions_and_window(api, monkeypatch):
    await setup_plan(api, monkeypatch)
    async with api.sessions() as db:
        for uid in (2, 6, 7, 8, 10, 11):
            await answers(db, uid, NOW - timedelta(hours=2), 1, (1, False))
            await answers(db, uid, NOW - timedelta(hours=1), 2, (1, True))
        # 第 4 题不是本次前测原题，但该学员更早已经作答，不能重做冒充新题。
        await answers(db, 8, NOW - 2 * WEEK, 10, (4, False))
        await db.commit()
    await api(PUBLISH, TASK)
    async with api.sessions() as db:
        for uid in (2, 6, 7, 10, 11):
            await answers(db, uid, NOW + timedelta(hours=1), 3, (1, True), (2, True), (3, False))
            await answers(db, uid, NOW + timedelta(hours=2), 4, (2, False))
        await answers(db, 8, NOW + timedelta(hours=1), 3, (1, True), (3, True), (4, True))
        await answers(db, 9, NOW + WEEK, 1, (2, True))
        db.add(m.LearningRecord(user_id=2, task_id=12, content_id=10, status="completed",
                                started_at=NOW, completed_at=NOW + timedelta(hours=2)))
        await db.commit()
    monkeypatch.setattr(follow, "utcnow", lambda: NOW + WEEK + timedelta(hours=2))
    entry = (await api(ROOT))["items"][0]
    assert entry["due"] and entry["members"] == 7 and entry["completed"] == 1
    assert entry["comparison"] == dict(
        matched=5, before_only=1, after_only=0, neither=1, pairs=5,
        before_correct=0, after_correct=5, delta=100.0,
    )
    async with api.sessions() as db:
        await db.execute(update(m.User).where(m.User.id == 7).values(org_id=2))
        await db.commit()
    entry = (await api(ROOT))["items"][0]
    assert entry["excluded"] == 1 and entry["comparison"]["delta"] is None
    assert entry["comparison"]["matched"] == 4
    assert entry["comparison"]["before_correct"] is None
    assert entry["comparison"]["after_correct"] is None


async def test_practice_scheduling_and_reserved_questions(api, monkeypatch):
    await setup_plan(api, monkeypatch)
    body = dict(TASK, kind="exam", activity_id=5, preview=dict(title="练习", ids=[2], paper_id=5,
                minutes=10, start="2026-10-11 09:00:00", end="2026-10-11 10:00:00"))
    async with api.sessions() as db:
        db.add(m.ExamPaper(id=5, title="练习卷", total_score=5, pass_score=3,
                           duration_minutes=10, status="published", created_by=1))
        db.add(m.PaperQuestion(paper_id=5, question_id=2, score=5))
        await answers(db, 2, NOW - timedelta(hours=1), 1, (1, False))
        for i in (5, 6):
            db.add(m.Test(id=i, title="练习", test_type="practice", created_by=1, paper_id=5,
                          start_time=datetime(2026, 10, 11, 9), end_time=datetime(2026, 10, 11, 10),
                          status="draft" if i == 5 else "published"))
            db.add(m.TestAssignment(test_id=i, assignee_type="org", assignee_id=1))
        await db.commit()
    await api(PUBLISH, body, status=409)
    async with api.sessions() as db:
        await db.execute(update(m.Test).where(m.Test.id == 6).values(test_type="formal_exam", status="draft"))
        await db.commit()
    await api(PUBLISH, body, status=409)
    async with api.sessions() as db:
        await db.execute(update(m.Test).where(m.Test.id == 6).values(status="ended"))
        await db.commit()
    for change in (dict(ids=[1]), dict(start="2026-10-11 08:00:00"), dict(minutes=60)):
        await api(PUBLISH, dict(body, track=False, preview={**body["preview"], **change}), status=409)
    await api(PUBLISH, body)
    item = (await api(ROOT))["items"][0]
    assert item["due_at"] == "2026-10-18T09:00:00+08:00"
    assert item["comparison"] is None and not item["due"]
    # 练习开始后已在其他场次做过同一道题，不得将本场重做认定为首次作答。
    async with api.sessions() as db:
        await answers(db, 2, datetime(2026, 10, 11, 1, 1), 2, (2, False))
        await answers(db, 2, datetime(2026, 10, 11, 1, 2), 1, (2, True), test=5)
        await db.commit()
    monkeypatch.setattr(follow, "utcnow", lambda: NOW + 2 * WEEK)
    reviewed = (await api(ROOT))["items"][0]
    assert reviewed["completed"] == 1 and reviewed["comparison"]["matched"] == 0


async def test_optional_storage_never_created_by_read_or_publish(api, monkeypatch):
    await setup_plan(api, monkeypatch)
    async with api.sessions() as db:
        await (await db.connection()).run_sync(TeachingFollowup.__table__.drop)
        await db.commit()
    assert not (await api(SUMMARY))["enabled"]
    await api(PUBLISH, TASK, status=409)
    assert await api(ROOT) == {"enabled": False, "items": [], "total": 0}
    async with api.sessions() as db:
        assert (await db.get(m.LearningTask, 12)).status == "draft"
        from scripts.migrate_teaching_followups import install
        for _ in range(2):
            await (await db.connection()).run_sync(install)
        await db.commit()
    assert (await api(SUMMARY))["enabled"]


async def test_migration_checks_existing_database_and_backs_up_before_install(tmp_path, monkeypatch):
    import sqlite3
    from contextlib import closing
    from sqlalchemy.ext.asyncio import create_async_engine
    from scripts import migrate_teaching_followups as migration

    source, backup = tmp_path / "existing.db", tmp_path / "backup.db"
    engine = create_async_engine(f"sqlite+aiosqlite:///{source.as_posix()}")
    monkeypatch.setattr(migration, "engine", engine)
    monkeypatch.setattr(migration.settings, "DEBUG", False)
    with pytest.raises(RuntimeError, match="SQLite"):
        await migration.migrate(backup)
    assert not source.exists() and not backup.exists()
    with closing(sqlite3.connect(source)) as db:
        db.executescript("CREATE TABLE learning_tasks(id INTEGER PRIMARY KEY);"
                         "CREATE TABLE tests(id INTEGER PRIMARY KEY);"
                         "CREATE TABLE organizations(id INTEGER PRIMARY KEY);"
                         "INSERT INTO organizations VALUES (7);")
        monkeypatch.setattr(migration.settings, "DEBUG", True)
        with pytest.raises(RuntimeError, match="DEBUG"):
            await migration.migrate(backup)
        assert not backup.exists()
        monkeypatch.setattr(migration.settings, "DEBUG", False)
        await migration.migrate(backup)
        assert db.execute("SELECT count(*) FROM teaching_followups").fetchone() == (0,)
        assert db.execute("SELECT id FROM organizations").fetchall() == [(7,)]
        with pytest.raises(FileExistsError):
            await migration.migrate(backup)
    with closing(sqlite3.connect(backup)) as snapshot:
        assert snapshot.execute("SELECT id FROM organizations").fetchall() == [(7,)]
        assert not snapshot.execute("PRAGMA table_info(teaching_followups)").fetchall()


async def test_snapshot_rolls_back_when_publish_rejected(api, monkeypatch):
    await setup_plan(api, monkeypatch)

    async def reject(*args):
        raise follow.ConflictException("内容已调整")

    monkeypatch.setattr(follow.task_service, "update_task_status", reject)
    await api(PUBLISH, TASK, status=409)
    async with api.sessions() as db:
        assert (await db.get(m.LearningTask, 12)).status == "draft"
        assert not await db.scalar(select(func.count()).select_from(TeachingFollowup))


async def test_withdrawn_material_and_scope_changes(api, monkeypatch):
    await setup_plan(api, monkeypatch)
    async with api.sessions() as db:
        # 当前组织只有通过 #11 任务访问非公开文章的权限。
        await db.execute(update(m.LearningTask).where(m.LearningTask.id == 11).values(status="closed"))
        await db.commit()
    await api(PUBLISH, TASK, status=409)
    async with api.sessions() as db:
        await db.execute(update(m.LearningContent).where(m.LearningContent.id == 10).values(is_public=True))
        await db.commit()
    await api(PUBLISH, TASK)
    async with api.sessions() as db:
        await db.execute(update(m.LearningTask).where(m.LearningTask.id == 12).values(org_id=2))
        await db.commit()
    assert not (await api(ROOT))["items"]
    assert not (await api(SUMMARY))["pending_count"]


async def test_no_tracking_still_checks_what_was_previewed(api, monkeypatch):
    await setup_plan(api, monkeypatch)
    draft = dict(TASK, track=False)
    async with api.sessions() as db:
        await (await db.connection()).run_sync(TeachingFollowup.__table__.drop)
        await db.commit()
    for change in (dict(ids=[11]), dict(mandatory=False), dict(title="另一项任务"),
                   dict(description="换了说明"), dict(end="2026-10-19")):
        await api(PUBLISH, dict(draft, preview={**draft["preview"], **change}), status=409)
    # 人数不变、名单换人也应拦截。
    async with api.sessions() as db:
        await db.execute(update(m.User).where(m.User.id == 6).values(org_id=2))
        await db.execute(update(m.User).where(m.User.id == 3).values(org_id=1))
        await db.commit()
    await api(PUBLISH, draft, status=409)
    catalog = await api("/admin/teaching-week/options?org_id=1")
    draft["expected_audience"] = catalog["audience_key"]
    assert await api(PUBLISH, draft) == {"id": None, "due_at": None}
    await api(PUBLISH, draft, status=409)
    assert not (await api(SUMMARY))["enabled"]
