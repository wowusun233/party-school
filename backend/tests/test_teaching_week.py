"""周报使用真实 ORM 表和内存库，无需启动服务或加载示例数据。"""
from datetime import date, datetime, timedelta, timezone

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import event, func, insert, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import models as m
from app.core.exceptions import BadRequestException
from app.database import Base
from app.schemas.task import TaskCreate, TaskUpdate
from app.services import task_service
from app.services.teaching_week import build_report, coverage_limited

pytestmark = pytest.mark.asyncio
NOW = datetime(2025, 1, 8, 5)  # 北京周三 13:00
START = datetime(2025, 1, 5, 16)
WEEK = timedelta(days=7)
EARLY = NOW - 4 * WEEK


def person(uid, org=1, role="member", status="active", created=EARLY):
    return m.User(id=uid, org_id=org, role=role, status=status, created_at=created,
                  username=f"test{uid}", real_name=f"学员{uid}", password_hash="-")


def task(tid, org=1, created=EARLY, status="active", mandatory=True, contents=(1,), **dates):
    return m.LearningTask(id=tid, title=f"任务{tid}", org_id=org, status=status,
                          created_at=created, updated_at=created, is_mandatory=mandatory,
                          content_items=[m.TaskContentItem(content_id=i) for i in contents], **dates)


def complete(uid, tid, at, cid=1):
    return m.LearningRecord(user_id=uid, task_id=tid, content_id=cid, started_at=at,
                            status="completed", completed_at=at)


def submit(uid, attempt, at, answer="A", *, tid=1, qid=1):
    row = m.TestResult(user_id=uid, test_id=tid, attempt_number=attempt, submit_time=at,
                       total_score=float(answer == "A"), max_score=1, status="graded")
    row.answers = [m.TestAnswer(question_id=qid, user_answer=answer, is_correct=answer == "A")]
    return row


@pytest_asyncio.fixture
async def db():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as session:
            session.add_all(m.Organization(id=i, org_code=f"O{i}", name=f"支部{i}", org_type="branch",
                                          parent_id=1 if i == 2 else None) for i in (1, 2, 3))
            session.add_all([person(1, role="admin"), person(2, role="branch_secretary"),
                             person(3), person(4, 2), person(5, 3), person(6, status="inactive")])
            for i in (1, 2, 3):
                session.add(m.LearningContent(id=i, title=f"教材{i}", content_type="article",
                            is_public=i == 1, status="draft" if i == 3 else "published"))
            session.add(m.Test(id=1, title="普通练习", test_type="practice"))
            session.add(m.Test(id=2, title="正式考试", test_type="formal_exam"))
            await session.commit()
            yield session
    finally:
        await engine.dispose()


async def report(db, uid=1, org_id=None, at=NOW):
    return await build_report(db, await db.get(m.User, uid), org_id, as_of=at)


async def test_scope_subtree_selection_roles_and_beijing_periods(db):
    db.add_all([task(1), task(2, 2), task(3, 3)])
    await db.commit()
    writes = []

    @event.listens_for(db.get_bind(), "before_cursor_execute")
    def remember_writes(conn, cursor, statement, *args):
        if not statement.lstrip().upper().startswith(("SELECT", "WITH")):
            writes.append(statement)

    all_orgs = await report(db)
    assert all_orgs["members"] == 3
    assert all_orgs["week_key"] == "2025-01-06"
    assert all_orgs["start"] == "2025-01-06T00:00:00+08:00"
    assert all_orgs["end"] == all_orgs["as_of"] == "2025-01-08T13:00:00+08:00"
    assert all_orgs["previous_start"] == "2024-12-30T00:00:00+08:00"
    assert all_orgs["previous_end"] == "2025-01-01T13:00:00+08:00"
    assert await report(db, at=NOW.replace(tzinfo=timezone.utc)) == all_orgs
    scope = await report(db, 2)
    assert scope["members"] == 2
    assert {i["id"] for i in scope["inactivity"]["items"]} == {3, 4}
    assert {i["id"] for i in scope["tasks"]["items"]} == {1, 2}
    assert {i["id"] for i in scope["organizations"]} == {1, 2}
    direct = await report(db, 2, 1)
    assert direct["members"] == 1 and direct["org_id"] == 1
    assert direct["organizations"] == scope["organizations"]
    assert (await report(db, 2, 2))["members"] == 1
    for uid, org, code in ((2, 3, 403), (3, 1, 403), (1, 999, 404)):
        with pytest.raises(HTTPException) as error:
            await report(db, uid, org)
        assert error.value.status_code == code
    assert not writes


async def test_mandatory_person_task_pairs_and_same_weekday_cutoff(db):
    db.add_all([
        person(7), person(8, created=START),
        task(1, contents=(1, 2, 3)), task(2, created=START),
        task(3, status="draft"), task(4, mandatory=False), task(5, contents=(3,)),
        task(6, start_date=date(2025, 1, 9)), task(7, end_date=date(2025, 1, 3)),
        complete(3, 1, NOW - WEEK), complete(3, 1, NOW - WEEK + timedelta(seconds=1), 2),
        complete(7, 1, NOW), complete(7, None, NOW, 2),  # 自学同篇不算完成任务
        complete(8, 2, NOW + timedelta(seconds=1)),
        complete(3, 7, NOW - WEEK),
    ])
    await db.commit()
    facts = (await report(db, org_id=1))["tasks"]
    assert (facts["done"], facts["total"]) == (1, 6)
    assert (facts["previous_done"], facts["previous_total"]) == (1, 4)
    assert facts["changed"]
    assert {i["id"]: i["done"] for i in facts["items"]} == {1: 1, 2: 0}


async def test_self_study_without_tasks_uses_beijing_week_not_accumulated_record_time(db):
    before = START - timedelta(seconds=1)
    after = NOW + timedelta(seconds=1)
    article = complete(3, None, NOW)
    article.started_at = EARLY
    article.duration_seconds = 5000  # 跨周累计时长不能归到完成当周。
    (await db.get(m.LearningContent, 2)).content_type = "video"
    db.add_all([
        article, complete(4, None, START, 2), complete(5, None, before), complete(5, None, after, 2),
        m.StudyLog(user_id=3, content_id=1, seconds=14, created_at=before),
        m.StudyLog(user_id=3, content_id=1, seconds=8, created_at=START),
        m.StudyLog(user_id=3, content_id=1, seconds=4, created_at=NOW),
        m.StudyLog(user_id=5, content_id=1, seconds=8, created_at=after),
        m.StudyLog(user_id=5, content_id=2, seconds=0, created_at=NOW),
        person(7, created=START),
        m.StudyLog(user_id=7, content_id=2, seconds=6, created_at=NOW),
    ])
    await db.commit()
    data = await report(db)
    assert data["tasks"]["total"] == 0 and data["members"] == 4
    expected = dict(participants=3, duration_seconds=18, completed=2)
    assert data["learning"] == {**expected, "self_study": expected}
    # 上周末学过的学员仍在近 7 天活跃范围内，新学员只计本周参与。
    assert data["inactivity"]["eligible"] == 3 and not data["inactivity"]["items"]


async def test_task_and_self_study_deduplicate_per_member_content_without_cross_credit(db):
    db.add_all([
        person(7), person(8), task(1), task(2),
        complete(3, 1, NOW), complete(3, 2, NOW), complete(3, None, NOW),
        complete(7, None, NOW), complete(7, None, NOW, 2), complete(8, 1, NOW),
        m.StudyLog(user_id=3, content_id=1, task_id=1, seconds=11, created_at=NOW),
        m.StudyLog(user_id=3, content_id=1, seconds=4, created_at=NOW),
        m.StudyLog(user_id=8, content_id=1, task_id=1, seconds=7, created_at=NOW),
    ])
    await db.commit()
    data = await report(db, org_id=1)
    assert data["learning"] == dict(participants=3, duration_seconds=22, completed=4,
                                    self_study=dict(participants=2, duration_seconds=4, completed=3))
    assert (data["tasks"]["done"], data["tasks"]["total"]) == (3, 6)


async def test_learning_and_inactivity_respect_admin_and_secretary_scopes_without_tasks(db):
    db.add_all([person(7, None), person(8, 3), person(9, 2), person(10, None), person(11, role="super_admin")])
    for uid in (1, 2, 3, 4, 5, 6, 7, 11):
        db.add_all([complete(uid, None, NOW),
                    m.StudyLog(user_id=uid, content_id=1, seconds=uid, created_at=NOW)])
    await db.commit()
    for uid, org, learners, idle in (
        (1, None, {3, 4, 5, 7}, {8, 9, 10}),
        (11, None, {3, 4, 5, 7}, {8, 9, 10}),
        (1, 3, {5}, {8}),
        (2, None, {3, 4}, {9}),
        (2, 1, {3}, set()),
        (2, 2, {4}, {9}),
    ):
        data = await report(db, uid, org)
        expected = dict(participants=len(learners), duration_seconds=sum(learners), completed=len(learners))
        assert data["learning"] == {**expected, "self_study": expected}
        assert {i["id"] for i in data["inactivity"]["items"]} == idle
        assert data["inactivity"]["eligible"] == data["members"] == len(learners | idle)
    with pytest.raises(HTTPException) as error:
        await report(db, 2, 3)
    assert error.value.status_code == 403


@pytest.mark.parametrize("content_ids", [[1, 999], [1, 1]], ids=["deleted", "duplicate"])
async def test_invalid_materials_leave_no_draft_or_links(db, content_ids):
    draft = TaskCreate(title="阅读任务", org_id=1, content_ids=content_ids,
                       start_date=NOW.date(), end_date=(NOW + WEEK).date())
    with pytest.raises(BadRequestException) as error:
        await task_service.create_task(db, draft, user_id=1)
    assert error.value.status_code == 400
    await db.rollback()  # 模拟失败请求结束，再检查是否提前提交了草稿。
    assert await db.scalar(select(func.count()).select_from(m.LearningTask)) == 0
    assert await db.scalar(select(func.count()).select_from(m.TaskContentItem)) == 0


@pytest.mark.parametrize("content_ids", [[], [2, 1]])
async def test_create_task_commits_draft_with_requested_materials(db, content_ids):
    draft = TaskCreate(title="阅读任务", org_id=1, content_ids=content_ids,
                       start_date=NOW.date(), end_date=(NOW + WEEK).date())
    result = await task_service.create_task(db, draft, user_id=1)
    task_id = result.id
    assert result.status == "draft"
    assert result.content_count == len(content_ids)
    await db.rollback()
    assert await db.scalar(select(m.LearningTask.id)) == task_id
    item = m.TaskContentItem
    assert list(await db.scalars(select(item.content_id).where(item.task_id == task_id)
                                 .order_by(item.sort_order))) == content_ids


async def test_failed_link_insert_rolls_back_the_entire_draft(db):
    # 即使全部材料都通过校验，实际写入第二条关联失败也不能留下父任务。
    await db.execute(text("""
        CREATE TRIGGER reject_second_item BEFORE INSERT ON task_content_items
        WHEN NEW.sort_order = 1 BEGIN SELECT RAISE(ABORT, 'link failure'); END
    """))
    draft = TaskCreate(title="阅读任务", org_id=1, content_ids=[1, 2],
                       start_date=NOW.date(), end_date=(NOW + WEEK).date())
    with pytest.raises(IntegrityError, match="link failure"):
        await task_service.create_task(db, draft, user_id=1)
    await db.rollback()
    assert await db.scalar(select(func.count()).select_from(m.LearningTask)) == 0
    assert await db.scalar(select(func.count()).select_from(m.TaskContentItem)) == 0


@pytest.mark.parametrize("ids,error,message", [
    ([2, 999, 888], BadRequestException, "学习内容 ID 999 不存在"),
    ([1, 2, 2], BadRequestException, "学习内容不能重复"),
    ([2], IntegrityError, "link failure"),
])
async def test_failed_material_edit_keeps_original_task_and_links(db, ids, error, message):
    db.add(task(1))
    await db.commit()
    if error is IntegrityError:
        await db.execute(text("""
            CREATE TRIGGER reject_edit BEFORE INSERT ON task_content_items
            BEGIN SELECT RAISE(ABORT, 'link failure'); END
        """))
    edit = TaskUpdate(title="改名", org_id=2, status="closed", content_ids=ids)
    with pytest.raises(error, match=message):
        await task_service.update_task(db, 1, edit)
    await db.rollback()
    original = await task_service.get_task(db, 1)
    assert (original.title, original.org_id, original.status, original.updated_at) == ("任务1", 1, "active", EARLY)
    assert [item.content_id for item in original.content_items] == [1]


async def test_edit_commits_task_and_materials_together_in_existing_order(db):
    db.add(task(1))
    await db.commit()
    # 路由在权限检查时已经加载了组织和旧材料。
    original = await task_service.get_task(db, 1)
    assert original.org_name == "支部1"
    commits = []

    @event.listens_for(db.sync_session, "after_commit")
    def count_commit(session):
        commits.append(True)

    result = await task_service.update_task(db, 1, TaskUpdate(title="改名", org_id=2, content_ids=[3, 1, 2]))
    assert len(commits) == 1
    assert (result.title, result.org_id, result.org_name) == ("改名", 2, "支部2")
    assert sorted((item.sort_order, item.content_id) for item in result.content_items) == [(0, 1), (1, 3), (2, 2)]


async def test_material_edit_batches_validation_and_inserts(db):
    db.add_all([task(1), task(2)])
    db.add_all(m.LearningContent(id=i, title=f"教材{i}", content_type="article", status="published")
               for i in range(4, 102))
    await db.commit()
    calls = []

    @event.listens_for(db.get_bind(), "before_cursor_execute")
    def count_calls(conn, cursor, statement, *args):
        calls.append(statement.split()[0])

    async def edit(task_id, ids):
        calls.clear()
        result = await task_service.update_task(db, task_id, TaskUpdate(title="改名", content_ids=ids))
        assert sorted(item.content_id for item in result.content_items) == ids
        return calls.count("SELECT"), calls.count("INSERT")

    single = await edit(1, [1, 2])
    hundred = await edit(2, list(range(1, 102)))
    assert hundred == single


async def test_material_edit_batches_removals_and_keeps_selected_link(db):
    db.add(task(1))
    await db.flush()
    ids = range(4, 1005)
    await db.execute(insert(m.LearningContent), [
        dict(id=i, title=f"教材{i}", content_type="article", status="published") for i in ids
    ])
    await db.execute(insert(m.TaskContentItem), [dict(task_id=1, content_id=i) for i in ids])
    await db.commit()

    @event.listens_for(db.get_bind(), "before_cursor_execute")
    def limit_parameters(conn, cursor, statement, parameters, *args):
        if statement.startswith("DELETE"):
            assert len(parameters) <= 501  # 任务 ID 和最多 500 个材料 ID

    edited = await task_service.update_task(db, 1, TaskUpdate(content_ids=[1]))
    assert [item.content_id for item in edited.content_items] == [1]


@pytest.mark.parametrize("operation", ["append", "replace", "remove", "clear"])
async def test_changing_material_assignments_does_not_interrupt_learning_observation(db, operation):
    # 文章本身早已发布，今天才挂到任务上。首篇上期已完成。
    for cid in (1, 2):
        (await db.get(m.LearningContent, cid)).published_at = EARLY
    db.add_all([task(1, contents=(1, 2) if operation == "remove" else (1,)),
                complete(3, 1, EARLY)])
    await db.commit()
    if operation == "append":
        result = await task_service.add_contents(db, 1, [2])
    elif operation == "replace":
        result = await task_service.update_task(db, 1, TaskUpdate(content_ids=[2]))
    else:
        result = await task_service.remove_content(db, 1, 1)
    expected = {"append": {1, 2}, "replace": {2}, "remove": {2}, "clear": set()}
    assert {item.content_id for item in result.content_items} == expected[operation]

    # 与数据库 onupdate 使用同一时钟，回算时不捏造旧的材料清单。
    now = await db.scalar(select(func.now()))
    data = await report(db, org_id=1, at=now)
    assert data["inactivity"]["eligible"] == data["inactivity"]["count"] == 1
    assert data["tasks"]["changed"]
    assert data["tasks"]["total"] == data["tasks"]["previous_total"] == (0 if operation == "clear" else 1)
    assert data["tasks"]["done"] == data["tasks"]["previous_done"] == 0
    if operation != "clear":
        later = await report(db, org_id=1, at=now + WEEK)
        assert later["inactivity"]["eligible"] == 1
        assert not later["tasks"]["changed"]


async def test_unchanged_materials_do_not_reset_the_observation_window(db):
    db.add(task(1))
    await db.commit()
    await task_service.add_contents(db, 1, [1])
    await task_service.update_task(db, 1, TaskUpdate(content_ids=[1]))
    data = await report(db, org_id=1, at=await db.scalar(select(func.now())))
    assert data["inactivity"]["eligible"] == 1
    assert not data["tasks"]["changed"]


async def test_editing_closed_task_materials_does_not_reopen_its_assignment_period(db):
    db.add(task(1, status="closed"))
    await db.commit()
    await task_service.add_contents(db, 1, [2])
    data = await report(db, org_id=1, at=await db.scalar(select(func.now())))
    assert data["tasks"]["total"] == data["tasks"]["previous_total"] == 0
    assert not data["tasks"]["changed"]


async def test_inactivity_requires_seven_days_since_registration_regardless_of_task(db):
    db.add_all([person(i) for i in range(7, 14)])
    db.add_all([
        person(14, created=NOW - WEEK + timedelta(seconds=1)),
        person(15, created=NOW - WEEK),
        task(1), task(2, 2, created=NOW - WEEK + timedelta(seconds=1)),
        task(3, 3, end_date=date(2025, 1, 7)),
        m.StudyLog(user_id=3, content_id=1, seconds=0, created_at=NOW),
        m.StudyLog(user_id=7, content_id=1, seconds=8, created_at=NOW - WEEK),
        complete(8, None, NOW), complete(9, 1, EARLY),
        m.ReviewEvent(user_id=10, item_id=1, source_id=1, due_at=EARLY,
                      reviewed_at=NOW, mastered=False),
        submit(11, 1, NOW, tid=2),
        m.AdaptiveRun(user_id=12, mode="practice", plan={}, items=[], submitted_at=NOW),
        m.StudyLog(user_id=13, content_id=1, seconds=8, created_at=NOW - WEEK - timedelta(seconds=1)),
    ])
    (await db.get(m.User, 3)).last_login_at = NOW  # 登录本身不算学习
    await db.commit()
    data = await report(db)
    idle = data["inactivity"]
    assert idle["since"] == "2025-01-01T13:00:00+08:00"
    assert (idle["eligible"], idle["count"]) == (11, 6)
    assert {i["id"] for i in idle["items"]} == {3, 4, 5, 9, 13, 15}
    assert data["learning"]["participants"] == 1  # 单独作答或复习不算阅读、观看。


async def test_practice_first_valid_answers_topic_evidence_and_coverage(db):
    db.add_all([person(i) for i in range(7, 11)])
    db.add_all([
        m.Question(id=1, question_type="single_choice", answer="A", stem="原题", analysis="依据",
                   options={"A": "甲", "B": "乙"}),
        m.KnowledgePoint(id=1, name="概念区分"), m.PointQuestion(point_id=1, question_id=1),
        m.PointMaterial(point_id=1, content_id=1), m.PointMaterial(point_id=1, content_id=2),
        submit(3, 1, START - timedelta(seconds=1)), submit(3, 2, START, " "),
        submit(3, 3, START, "B"), submit(3, 4, NOW), submit(3, 1, START, tid=2),
        submit(7, 1, NOW, "B"), submit(8, 1, NOW, "B"), submit(9, 1, NOW, "A"),
        submit(10, 1, NOW, "A"), submit(4, 1, NOW + timedelta(seconds=1)), submit(5, 1, NOW),
        submit(6, 1, NOW),
    ])
    await db.commit()
    data = (await report(db, 2))["practice"]
    assert (data["participants"], data["attempts"], data["correct"]) == (5, 5, 2)
    assert not data["limited"]
    topic, = data["topics"]
    assert topic["id"] == "point:1" and topic["name"] == "概念区分"
    assert not topic["limited"]
    q, = topic["questions"]
    assert q["stem"] == "原题" and q["version"] == "1" and q["analysis"] == "依据"
    assert q["wrong_count"] == 3 and "乙" in q["wrong_option"]
    assert [i["id"] for i in topic["materials"]] == [1]
    assert len((await report(db, 1, 1))["practice"]["topics"][0]["materials"]) == 2
    single = (await report(db, 1, 3))["practice"]
    assert single["limited"] and single["correct"] is None
    assert single["topics"][0]["correct"] is None
    assert not single["topics"][0]["materials"] and not single["topics"][0]["questions"]
    db.add_all(person(i) for i in range(20, 34))
    await db.commit()
    large = (await report(db, 1, 1))["practice"]
    assert large["limited"] and large["topics"][0]["limited"]
    assert large["correct"] is None and not large["topics"][0]["questions"]


async def test_practice_excludes_archived_and_reserved_questions_and_counts_shared_once(db):
    for i in (1, 2, 3):
        db.add(m.Question(id=i, question_type="true_false", stem=f"题{i}",
                          answer="A", options={"A": "正确", "B": "错误"},
                          status="inactive" if i == 2 else "active"))
        db.add(submit(3, i, NOW, "B", qid=i))
    db.add_all([
        m.KnowledgePoint(id=1, name="知识点一"), m.KnowledgePoint(id=2, name="知识点二"),
        m.PointQuestion(point_id=1, question_id=1), m.PointQuestion(point_id=2, question_id=1),
        m.ExamPaper(id=1, title="正式卷", total_score=10, pass_score=6, duration_minutes=1),
        m.PaperQuestion(paper_id=1, question_id=3),
    ])
    (await db.get(m.Test, 2)).paper_id = 1
    await db.commit()
    data = (await report(db))["practice"]
    assert data["attempts"] == 1
    assert {t["id"] for t in data["topics"]} == {"point:1", "point:2"}
    assert all(t["attempts"] == 1 and t["limited"] for t in data["topics"])


async def test_deleted_content_no_org_and_empty_authorized_branch(db):
    db.add(m.Organization(id=9, org_code="O9", name="空支部", org_type="branch"))
    db.add_all([task(1, None), task(2, contents=(999,)), task(3, 9),
                task(4, start_date=date(2025, 1, 7)), task(5, mandatory=False),
                person(7, None), person(8, None, "branch_secretary"), person(9, 99, "branch_secretary"),
                person(10, 1, "admin", "inactive"), submit(3, 1, NOW, qid=None)])
    await db.commit()
    data = await report(db)
    assert data["tasks"]["total"] == 1 and data["tasks"]["items"][0]["id"] == 4
    assert data["inactivity"]["eligible"] == 4  # 全校含未分组普通学员。
    assert not data["practice"]["topics"]
    empty = await report(db, 1, 9)
    assert empty["members"] == 0 and empty["tasks"]["total"] == 0
    zero = dict(participants=0, duration_seconds=0, completed=0)
    assert empty["learning"] == {**zero, "self_study": zero}
    assert not empty["inactivity"]["items"] and not empty["practice"]["participants"]
    for uid in (8, 9, 10):
        with pytest.raises(HTTPException) as error:
            await report(db, uid)
        assert error.value.status_code == 403


async def test_hidden_material_low_frequency_and_retired_question_version(db):
    db.add_all([person(i) for i in range(7, 11)])
    db.add_all([
        m.KnowledgePoint(id=1, name="受限知识点"), m.PointQuestion(point_id=1, question_id=1),
        m.PointMaterial(point_id=1, content_id=2),
        m.Question(id=1, question_type="single_choice", answer="A", options={"A": "甲", "B": "乙"},
                   stem="旧版", status="inactive"),
        m.QuestionTransition(old_id=1, new_id=2, changed_at=NOW),
        m.Question(id=2, question_type="single_choice", answer="A", options={"A": "甲", "B": "乙"},
                   stem="新版", difficulty="hard"),
    ])
    for uid in (3, 7, 8, 9, 10):
        db.add(submit(uid, 1, START, "B", qid=1))
        db.add(submit(uid, 2, NOW, "B" if uid in (3, 7) else "A", qid=2))
    await db.commit()
    restricted = await report(db, 2)
    assert not restricted["practice"]["topics"]
    admin = await report(db, 1, 1)
    topic, = admin["practice"]["topics"]
    assert topic["attempts"] == 5 and topic["correct"] == 3
    q, = topic["questions"]
    assert q["version"] == "2" and q["difficulty"] == "hard" and q["stem"] == "新版"
    assert q["wrong_count"] == 0 and q["wrong_option"] is None


async def test_coverage_threshold_rare_questions_and_invalid_submitted_values(db):
    assert coverage_limited(4, 4) and coverage_limited(5, 17)
    assert not coverage_limited(5, 5) and not coverage_limited(6, 20)
    db.add_all([person(i) for i in range(7, 11)])
    db.add(m.QuestionCategory(id=1, name="分类一"))
    for i in (1, 2):
        db.add(m.Question(id=i, question_type="multi_choice", answer="A,B", category_id=1,
                          options={"A": "甲", "B": "乙", "C": "丙"}, stem=f"题目{i}"))
    for uid in (3, 7, 8, 9, 10):
        db.add(submit(uid, 1, NOW, "不应显示的输入"))
    db.add(submit(3, 2, NOW, "AC", qid=2))
    await db.commit()
    practice = (await report(db, 1, 1))["practice"]
    topic, = practice["topics"]
    assert topic["id"] == "category:1" and topic["attempts"] == 6 and topic["participants"] == 5
    q, = topic["questions"]
    assert q["id"] == 1 and q["wrong_option"] is None and "不应显示的输入" not in str(practice)


async def test_weekly_summary_detail_and_interpret_share_role_scope(db, monkeypatch):
    import httpx
    from fastapi import FastAPI
    from unittest.mock import AsyncMock
    from app.api.v1 import teaching_week
    from app.dependencies import get_current_user, get_db
    from app.services import teaching_brief

    db.add_all([complete(4, None, NOW), complete(5, None, NOW), person(9, None, role="branch_secretary")])
    await db.commit()
    app = FastAPI()
    app.include_router(teaching_week.router)
    app.dependency_overrides[get_db] = lambda: db
    user = await db.get(m.User, 2)
    app.dependency_overrides[get_current_user] = lambda: user

    async def at_fixed_time(session, viewer, org_id):
        return await build_report(session, viewer, org_id, as_of=NOW)

    select_issue = AsyncMock(return_value={"focus": "learning", "check": "review"})
    monkeypatch.setattr(teaching_week.teaching_week, "build_report", at_fixed_time)
    monkeypatch.setattr(teaching_brief, "_select", select_issue)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        url = "/admin/teaching-week"
        routes = (("GET", ""), ("GET", "/detail"), ("POST", "/interpret"))
        for method, path in routes:
            denied = await client.request(method, url + path, params={"org_id": 3})
            assert denied.status_code == 403
        select_issue.assert_not_awaited()
        for method, path in routes:
            res = await client.request(method, url + path)
            assert res.status_code == 200 and "支部3" not in res.text and "学员5" not in res.text
            data = res.json()
            if path:
                assert data["members"] == 2
                assert data["learning"]["self_study"]["participants"] == 1
                assert {o["id"] for o in data["organizations"]} == {1, 2}
            else:
                assert "1 名学员自主学习" in data["headline"] and "organizations" not in data
        select_issue.assert_awaited_once()
        assert select_issue.await_args.args[0]["learning"]["participants"] == 1
        user = await db.get(m.User, 9)
        for method, path in routes:
            assert (await client.request(method, url + path)).status_code == 403
        user = await db.get(m.User, 1)
        school = (await client.get(url + "/detail")).json()
        assert school["members"] == 3 and school["learning"]["participants"] == 2
        other = (await client.get(url + "/detail", params={"org_id": 3})).json()
        assert other["members"] == other["learning"]["participants"] == 1
