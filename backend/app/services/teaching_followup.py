"""教学安排的快照和复查。发布时绑定活动，不在查看时创建、补齐或修改基线。"""
import hashlib
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from sqlalchemy import and_, func, inspect, or_, select, update
from sqlalchemy.exc import IntegrityError

from app.core.exceptions import ConflictException, ForbiddenException, NotFoundException
from app.models import (
    ExamPaper, LearningContent, LearningRecord, LearningTask, Organization, PaperQuestion,
    TaskContentItem, TaskStatusEnum, Test, TestAnswer, TestAssignment, TestResult,
    TestStatusEnum, User,
)
from app.models.policy import utcnow
from app.models.teaching_followup import TeachingFollowup as Followup
from app.services import task_service, test_service
from app.services.assistant_options import recipients, weekly_audience
from app.services.knowledge_graph import canonical_stem, graph
from app.services.learning_metrics import BJ, local_day, scored_result
from app.services.org_scope import org_match, resolve_org_filter
from app.services.policy_service import activate_due
from app.services.teaching_week import coverage_limited

WEEK = timedelta(days=7)
PAGE_SIZE = 5


def _local(dt):
    return dt.replace(tzinfo=timezone.utc).astimezone(BJ)


def _utc(dt):
    # 任务和考试日程使用北京时间，交卷和跟踪时间使用 UTC。
    return dt.replace(tzinfo=BJ).astimezone(timezone.utc).replace(tzinfo=None)


async def _enabled(db):
    conn = await db.connection()
    return await conn.run_sync(lambda c: inspect(c).has_table(Followup.__tablename__))


def _members(org_id):
    return select(User.id).where(User.org_id == org_id, User.status == "active", User.role == "member")


def _open(scope):
    """读取时重新授权。活动转移组织、增发给其他范围或删除后不展示旧数据。"""
    a = TestAssignment
    assigned = and_(a.assignee_type == "org", a.assignee_id == Followup.org_id)
    assignments = select(a.id).where(a.test_id == Followup.test_id)
    task = select(LearningTask.id).where(
        LearningTask.id == Followup.task_id, LearningTask.org_id == Followup.org_id)
    practice = select(Test.id).where(Test.id == Followup.test_id, Test.test_type == "practice")
    return and_(org_match(Followup.org_id, scope), Followup.closed_at.is_(None), or_(
        task.exists(), and_(practice.exists(), assignments.where(assigned).exists(),
                            ~assignments.where(~assigned).exists())))


async def summary(db, user, org_id=None):
    scope = await resolve_org_filter(db, user, org_id)
    if not await _enabled(db):
        return dict(enabled=False, due_count=0, pending_count=0)
    due = Followup.due_at <= utcnow()
    counts = dict((await db.execute(
        select(due, func.count()).where(_open(scope)).group_by(due))).all())
    return dict(enabled=True, due_count=counts.get(True, 0), pending_count=counts.get(False, 0))


async def _task(db, user, body, g, now):
    task = await db.scalar(select(LearningTask).where(LearningTask.id == body.activity_id).with_for_update())
    if not task or task.org_id != body.org_id or task.status != "draft":
        raise ConflictException("任务范围或状态已变化，请重新核对草稿")
    if user.role == "branch_secretary" and task.assigned_by != user.id:
        raise ForbiddenException("只能发布本人创建的任务")
    if (not task.start_date or not task.end_date or
            task.end_date < max(task.start_date, local_day(now))):
        raise ConflictException("请核对任务起止日期")
    ids = list(await db.scalars(select(TaskContentItem.content_id)
                                .where(TaskContentItem.task_id == task.id).with_for_update()))
    allowed = set(await db.scalars(select(LearningContent.id).where(
        LearningContent.id.in_(ids), LearningContent.status == "published",
        LearningContent.content_type == "article").with_for_update()))
    if not ids or set(ids) - allowed or set(ids) - g.materials.keys():
        raise ConflictException("请重新选择目标组织可阅读的已发布文章")
    preview = body.preview
    if (task.title != preview.title or (task.description or "") != preview.description
            or task.is_mandatory != preview.mandatory or sorted(ids) != sorted(preview.ids)
            or task.start_date.isoformat() != preview.start or task.end_date.isoformat() != preview.end):
        raise ConflictException("任务内容、日期或必修设置已变化，请重新核对")
    return task.title, _utc(datetime.combine(task.start_date, datetime.min.time())), ids


async def _practice(db, user, body, g, now):
    await test_service.check_exam_write(db, user, body.activity_id, require_assigned=True)
    test = await db.scalar(select(Test).where(Test.id == body.activity_id).with_for_update())
    if (not test or test.test_type != "practice" or test.status != "draft" or
            not test.paper_id or test.paper_group_id or test.paper_ids):
        raise ConflictException("仅支持已绑定单份试卷的普通练习草稿")
    if user.role == "branch_secretary" and test.created_by != user.id:
        raise ForbiddenException("只能发布本人创建的练习")
    a = TestAssignment
    targets = (await db.execute(select(a.assignee_type, a.assignee_id)
                               .where(a.test_id == test.id).with_for_update())).all()
    if targets != [("org", body.org_id)]:
        raise ConflictException("请确认只分配至所选的一个组织")
    paper = await db.scalar(select(ExamPaper).where(
        ExamPaper.id == test.paper_id, ExamPaper.status == "published").with_for_update())
    if not paper:
        raise ConflictException("请先发布试卷")
    if (not test.start_time or not test.end_time or
            _utc(test.end_time) - max(_utc(test.start_time), now) < timedelta(minutes=paper.duration_minutes)):
        raise ConflictException("练习可用时间不足，请调整起止时间")
    conflict = await db.scalar(select(Test.id).join(a, a.test_id == Test.id).where(
        Test.status == "published", Test.start_time < test.end_time, Test.end_time > test.start_time,
        or_(and_(a.assignee_type == "org", a.assignee_id == body.org_id),
            and_(a.assignee_type == "user", a.assignee_id.in_(recipients(body.org_id))))
    ).limit(1).with_for_update())
    if conflict:
        raise ConflictException("该组织有其他已发布的考试或练习与此时段冲突")
    questions = (await db.execute(select(PaperQuestion.question_id, PaperQuestion.score)
                                 .where(PaperQuestion.paper_id == test.paper_id).with_for_update())).all()
    ids = [qid for qid, _ in questions]
    preview = body.preview
    if (test.title != preview.title or test.paper_id != preview.paper_id or test.max_attempts != 1
            or test.start_time.isoformat(" ") != preview.start or test.end_time.isoformat(" ") != preview.end
            or paper.duration_minutes != preview.minutes or sorted(ids) != sorted(preview.ids)
            or paper.pass_score != len(ids) * 3 or paper.total_score != len(ids) * 5
            or any(score != 5 for _, score in questions)):
        raise ConflictException("练习内容、分值或日程已变化，请重新核对")
    if not ids or any(q not in g.topics or q in g.reserved or q in g.held for q in ids):
        raise ConflictException("试题已变更、不可用或为正式考试预留，请重新选题")
    return test.title, _utc(test.start_time), ids


def _stem_key(stem):
    return hashlib.sha256(canonical_stem(stem).encode()).hexdigest()


async def _answers(db, members, start, end, g, topic, *, exam=None, originals=(), stems=()):
    """按个人、题版取观察窗口内首次有效提交。后测同时排除原题、继承题版及相同题干。"""
    excluded = {g.latest.get(qid, qid) for qid in originals}
    old_stems = {canonical_stem(g.questions[q].stem) for q in excluded if q in g.questions}
    candidates = {q for q in topic.questions if q not in g.held and q not in g.reserved
                  and q not in excluded and canonical_stem(g.questions[q].stem) not in old_stems
                  and _stem_key(g.questions[q].stem) not in stems}
    if exam:
        candidates.intersection_update(exam.baseline["items"])
    if not candidates or not members:
        return []
    r, a = TestResult, TestAnswer
    seen, answers = set(), []
    if originals:
        # 基线之外（含发布至开考间隔）答过的旧题，也不能以复做代替新题。
        versions = candidates | {old for old, new in g.latest.items() if new in candidates}
        prior = (select(r.user_id, a.question_id).distinct().join_from(r, a, a.result_id == r.id)
                 .where(*scored_result(), r.user_id.in_(members), r.submit_time < start,
                        a.question_id.in_(versions), func.trim(a.user_answer) != ""))
        for uid, qid in await db.execute(prior):
            seen.add((uid, canonical_stem(g.questions[g.latest.get(qid, qid)].stem)))
    query = (select(r.user_id, a.question_id, a.is_correct, r.test_id)
             .join_from(r, a, a.result_id == r.id).join(Test, Test.id == r.test_id)
             .where(Test.test_type == "practice", *scored_result(), r.user_id.in_(members),
                    r.submit_time >= start, r.submit_time < end, a.question_id.in_(candidates),
                    a.is_correct.is_not(None), func.trim(a.user_answer) != "")
             .order_by(r.submit_time, r.id, a.id))
    for uid, qid, correct, test_id in await db.execute(query):
        q = g.questions[qid]
        key = (uid, canonical_stem(q.stem))
        if key[1] and key not in seen:
            # 先判定全窗口首答，再看首答是否发生在本次专项练习。
            seen.add(key)
            if not exam or test_id == exam.test_id:
                answers.append((uid, qid, q.difficulty.value, correct))
    return answers


async def publish(db, user, body):
    """单次提交活动状态及复查快照。任何复查预检失败都不会走普通发布路径。"""
    await resolve_org_filter(db, user, body.org_id)
    if body.track and not await _enabled(db):
        raise ConflictException("七天复查尚未启用，草稿未发布")
    is_task = body.kind == "task"
    if not is_task:
        await activate_due(db)
    if db.get_bind().dialect.name == "sqlite":
        # SQLite 忽略 FOR UPDATE，先用空更新串行化并发确认。
        await db.execute(update(Organization).where(False).values(name=Organization.name))
    org = await db.scalar(select(Organization.id).where(Organization.id == body.org_id).with_for_update())
    members, _, audience_key = await weekly_audience(db, org, lock=True)
    if not org or not members:
        raise ConflictException("目标组织没有可接收安排的在学成员")
    if len(members) != body.expected_members or audience_key != body.expected_audience:
        raise ConflictException("接收名单或人员身份已变化，请重新核对组织及人数")
    now = utcnow()
    g = await graph(db, SimpleNamespace(org_id=org))
    validate = _task if is_task else _practice
    title, scheduled, item_ids = await validate(db, user, body, g, now)
    topic_id = body.topic_id if body.topic_id != "category:0" else None
    topic = g.nodes.get(topic_id)
    if topic_id and not topic:
        raise ConflictException("当前知识点已变化，请重新核对")
    if topic:
        linked = (topic.materials | {rule["content_id"] for rule in topic.rules}
                  if is_task else set(topic.questions))
        if not linked.intersection(item_ids) or (not is_task and set(item_ids) - linked):
            raise ConflictException("活动与所选知识点的关联已变化，请重新核对")
    snapshot = None
    try:
        if body.track:
            before = await _answers(db, members, now - WEEK, now, g, topic) if topic else []
            start = max(now, scheduled)
            snapshot = Followup(
                task_id=body.activity_id if is_task else None, test_id=None if is_task else body.activity_id,
                org_id=org, created_by=user.id, title=title, published_at=now, starts_at=start, due_at=start + WEEK,
                baseline=dict(members=members, answers=before, items=item_ids, topic_id=topic_id,
                              stems=sorted({_stem_key(g.questions[q].stem) for _, q, _, _ in before}),
                              topic_name=topic.name if topic else None, revision=topic.revision if topic else None),
            )
            db.add(snapshot)
            await db.flush()
        # 复用原方法的末次提交，考试仍会再做原有的全部题版检查。
        if is_task:
            await task_service.update_task_status(db, body.activity_id, TaskStatusEnum.active)
        else:
            await test_service.update_status(db, body.activity_id, TestStatusEnum.published)
    except IntegrityError as exc:
        await db.rollback()
        raise ConflictException("活动已跟踪或数据发生变化，请刷新核对") from exc
    return dict(id=snapshot.id, due_at=_local(snapshot.due_at)) if snapshot else dict(id=None, due_at=None)


def _compare(members, before, after):
    """同人同难度各取最早的相等题量。不同难度的后测不能充当前测的对照。"""
    pre = defaultdict(list)
    post = defaultdict(list)
    for uid, _, level, correct in before:
        if uid in members:
            pre[uid, level].append(correct)
    for uid, _, level, correct in after:
        post[uid, level].append(correct)
    matched = set()
    total = left = right = 0
    for key in pre.keys() & post.keys():
        matched.add(key[0])
        n = min(len(pre[key]), len(post[key]))
        total += n
        left += sum(pre[key][:n])
        right += sum(post[key][:n])
    pre_users = {uid for uid, _ in pre}
    post_users = {uid for uid, _ in post}
    limited = coverage_limited(len(matched), len(members))
    return dict(matched=len(matched), pairs=total,
                before_correct=None if limited else left, after_correct=None if limited else right,
                before_only=len(pre_users - matched), after_only=len(post_users - pre_users),
                neither=len(members - pre_users - post_users),
                delta=None if limited else round((right - left) * 100 / total, 1))


async def _completed(db, item, members):
    if not members:
        return 0
    if item.task_id:
        r = LearningRecord
        contents = item.baseline["items"]
        done = (select(r.user_id).where(
            r.user_id.in_(members), r.content_id.in_(contents), r.task_id == item.task_id,
            r.status == "completed", r.completed_at >= item.starts_at, r.completed_at < item.due_at)
            .group_by(r.user_id).having(func.count(func.distinct(r.content_id)) == len(contents)))
    else:
        r = TestResult
        done = select(r.user_id).distinct().where(
            r.user_id.in_(members), r.test_id == item.test_id, *scored_result(),
            r.submit_time >= item.starts_at, r.submit_time < item.due_at)
    return await db.scalar(select(func.count()).select_from(done.subquery()))


async def list_open(db, user, org_id=None, page=1):
    scope = await resolve_org_filter(db, user, org_id)
    if not await _enabled(db):
        return dict(enabled=False, items=[], total=0)
    visible = _open(scope)
    total = await db.scalar(select(func.count()).select_from(Followup).where(visible))
    entries = await db.execute(select(Followup, Organization.name)
                               .join(Organization, Organization.id == Followup.org_id)
                               .where(visible).order_by(Followup.due_at, Followup.id)
                               .offset((page - 1) * PAGE_SIZE).limit(PAGE_SIZE))
    now = utcnow()
    graphs, active, results = {}, {}, []
    for item, org_name in entries:
        base, org = item.baseline, item.org_id
        if org not in active:
            active[org] = set(await db.scalars(_members(org)))
        members = active[org].intersection(base["members"])
        due = now >= item.due_at
        comparison = completed = None
        if due:
            completed = await _completed(db, item, members)
            if base["topic_id"] and base["answers"]:
                if org not in graphs:
                    graphs[org] = await graph(db, SimpleNamespace(org_id=org))
                g = graphs[org]
                topic = g.nodes.get(base["topic_id"])
                if topic and topic.name == base["topic_name"] and topic.revision == base["revision"]:
                    after = await _answers(db, members, item.starts_at, item.due_at, g, topic,
                                           exam=item if item.test_id else None,
                                           originals={q for _, q, _, _ in base["answers"]},
                                           stems=set(base.get("stems", [])))
                    comparison = _compare(members, base["answers"], after)
        results.append(dict(
            id=item.id, title=item.title, org_name=org_name, topic_name=base["topic_name"],
            kind="task" if item.task_id else "exam", activity_id=item.task_id or item.test_id,
            published_at=_local(item.published_at), starts_at=_local(item.starts_at), due_at=_local(item.due_at),
            due=due, members=len(base["members"]), excluded=len(base["members"]) - len(members),
            completed=completed, comparison=comparison,
            can_close=user.role != "branch_secretary" or item.created_by == user.id,
        ))
    return dict(enabled=True, items=results, total=total)


async def close(db, user, followup_id):
    scope = await resolve_org_filter(db, user)
    if not await _enabled(db):
        raise NotFoundException("复查记录不存在")
    row = await db.scalar(select(Followup).where(
        _open(scope), Followup.id == followup_id).with_for_update())
    if not row:
        raise NotFoundException("复查记录不存在")
    if user.role == "branch_secretary" and row.created_by != user.id:
        raise ForbiddenException("只能结束本人发起的跟进")
    row.closed_at, row.closed_by = utcnow(), user.id
    await db.commit()
    return dict(id=followup_id, closed=True)
