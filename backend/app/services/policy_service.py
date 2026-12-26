"""法规快照、逐题审核与到期切换。确认法规本身不批准任何题。"""
import asyncio
from collections import Counter, defaultdict
from datetime import timezone

from fastapi import Depends
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import defer
from sqlalchemy.orm.exc import StaleDataError

from app.core.exceptions import BadRequestException, ConflictException, NotFoundException
from app.database import get_db
from app.models import ExamPaper, LearningContent, PaperQuestion, Question, Test, TestAnswer, TestResult
from app.models.policy import PolicyRevision, QuestionRevision, utcnow
from app.services import policy_analysis
from app.services.learning_metrics import today
from app.services.question_versions import replace_question, snapshot, validate_proposal


def iso(dt):
    return dt.replace(tzinfo=timezone.utc).isoformat() if dt else None


def log(review, action, actor, note=""):
    review.history = [*(review.history or []), dict(action=action, actor=actor,
                                                    at=iso(utcnow()), note=note)]


async def commit(db):
    try:
        await db.commit()
    except (StaleDataError, IntegrityError) as exc:
        await db.rollback()
        raise ConflictException("记录已变更或重复操作，请刷新后核对") from exc


async def get_policy(db, pid):
    policy = await db.get(PolicyRevision, pid)
    if not policy:
        raise NotFoundException("修订记录不存在")
    return policy


async def get_review(db, pid, rid, expected):
    review = await db.scalar(select(QuestionRevision).where(
        QuestionRevision.policy_id == pid, QuestionRevision.id == rid
    ).with_for_update())
    if not review:
        raise NotFoundException("审核记录不存在")
    if review.revision != expected:
        raise ConflictException("草案已被修改，请刷新并重新核对")
    return review


def summary(policy, total, pending):
    return dict(id=policy.id, title=policy.title, source=policy.source,
                effective_date=policy.effective_date, content_id=policy.content_id,
                confirmed=policy.confirmed_at is not None, created_at=iso(policy.created_at),
                change_count=len(policy.changes), review_count=total, pending_count=pending)


async def list_policies(db):
    counts = Counter()
    pending = Counter()
    for pid, state, count in await db.execute(select(
        QuestionRevision.policy_id, QuestionRevision.status, func.count()
    ).group_by(QuestionRevision.policy_id, QuestionRevision.status)):
        counts[pid] += count
        if state in ("pending", "conflict"):
            pending[pid] += count
    rows = await db.scalars(select(PolicyRevision).options(
        defer(PolicyRevision.old_text), defer(PolicyRevision.new_text)).order_by(PolicyRevision.id.desc()))
    return [summary(p, counts[p.id], pending[p.id]) for p in rows]


async def affected_papers(db, ids):
    """分两次查询处理单卷、试卷组和 JSON 指定的平行卷，不读取学员信息。"""
    result = defaultdict(list)
    groups = defaultdict(set)
    papers = {}
    rows = await db.execute(select(PaperQuestion.question_id, ExamPaper.id, ExamPaper.title,
        ExamPaper.status, ExamPaper.paper_group_id).join(ExamPaper, ExamPaper.id == PaperQuestion.paper_id)
        .where(PaperQuestion.question_id.in_(ids)).order_by(ExamPaper.id))
    for qid, pid, title, state, gid in rows:
        if gid is not None:
            groups[gid].add(pid)
        result[qid].append(papers.setdefault(pid, dict(id=pid, title=title, status=state, exams=[])))
    if not papers:
        return result
    started = select(TestResult.id).where(TestResult.test_id == Test.id,
                                           TestResult.start_time.is_not(None)).exists()
    tests = await db.execute(select(Test.id, Test.title, Test.status, Test.test_type,
        Test.paper_id, Test.paper_ids, Test.paper_group_id, started).where(or_(
            Test.paper_id.in_(papers.keys()), Test.paper_group_id.in_(groups.keys()),
            Test.paper_ids.is_not(None))).order_by(Test.id))
    for tid, title, state, kind, single, parallel, gid, taken in tests:
        matching = {single, *(parallel or []), *groups.get(gid, ())} & papers.keys()
        for pid in matching:
            papers[pid]["exams"].append(dict(id=tid, title=title, status=state,
                                             frozen=kind == "formal_exam" and taken))
    return result


async def detail(db, policy):
    from app.services.revision_study import statistics
    reviews = (await db.scalars(select(QuestionRevision).where(
        QuestionRevision.policy_id == policy.id).order_by(QuestionRevision.id))).all()
    ids = [r.question_id for r in reviews]
    papers = await affected_papers(db, ids)
    answers = dict((await db.execute(select(
        TestAnswer.question_id, func.count()
    ).where(TestAnswer.question_id.in_(ids), TestAnswer.user_answer.is_not(None),
            TestAnswer.user_answer != "").group_by(TestAnswer.question_id))).all())
    stats = await statistics(db, [r.id for r in reviews])
    data = summary(policy, len(reviews), sum(r.status in ("pending", "conflict") for r in reviews))
    data.update(old_text=policy.old_text, new_text=policy.new_text, changes=policy.changes,
                method=policy.method, confirmed_by=policy.confirmed_by, confirmed_at=iso(policy.confirmed_at),
                reviews=[dict(
                    id=r.id, question_id=r.question_id, change_index=r.change_index,
                    revision=r.revision, question_type=r.question_type, status=r.status,
                    before=r.before, proposal=r.proposal, reason=r.reason, note=r.note,
                    group=r.group, delayed=r.delayed, approved_by=r.approved_by,
                    approved_at=iso(r.approved_at), active_question_id=r.active_question_id,
                    published=bool(r.published_at), stats=stats[r.id], history=r.history,
                    papers=papers[r.question_id], paper_count=len(papers[r.question_id]),
                    answer_count=answers.get(r.question_id, 0)
                ) for r in reviews])
    return data


def question_input(q):
    return dict(id=q.id, question_type=q.question_type.value, **snapshot(q))


def add_review(db, policy, question, candidate, actor):
    review = QuestionRevision(policy_id=policy.id, question_type=question.question_type.value,
                              before=snapshot(question), **candidate)
    log(review, "建立待审草案", actor.real_name, review.reason)
    db.add(review)


async def original_matches(db, policy):
    if policy.content_id is None:
        return True
    source = await db.get(LearningContent, policy.content_id, populate_existing=True)
    return bool(source and source.status == "published" and source.body_text
                and source.body_text.strip() == policy.old_text.strip())


async def preview(db, body, actor):
    if not body.title.strip() or body.old_text.strip() == body.new_text.strip():
        raise BadRequestException("请填写标题及两份有差异的条文")
    policy = PolicyRevision(**body.model_dump(), created_by=actor.id)
    if not await original_matches(db, policy):
        raise ConflictException("关联原文未发布或已变化，请重新选择")
    questions = {q.id: q for q in await db.scalars(
        select(Question).where(Question.status == "active").order_by(Question.id))}
    try:
        result = await asyncio.to_thread(policy_analysis.analyze, body.old_text, body.new_text,
                                         [question_input(q) for q in questions.values()])
    except ValueError as exc:
        raise BadRequestException(str(exc)) from exc
    if not result["changes"]:
        raise BadRequestException("未检测到条文差异，请核对版本")
    policy.method, policy.changes = result["method"], result["changes"]
    db.add(policy)
    await db.flush()
    for candidate in result["candidates"]:
        add_review(db, policy, questions[candidate["question_id"]], candidate, actor)
    await commit(db)
    return await detail(db, policy)


async def confirm(db, policy, actor):
    if policy.confirmed_at is None:
        if not await original_matches(db, policy):
            raise ConflictException("关联原文已变化，请重新比对")
        policy.confirmed_at, policy.confirmed_by = utcnow(), actor.id
        await commit(db)
    return await detail(db, policy)


async def associate(db, policy, body, actor):
    if body.change_index >= len(policy.changes):
        raise BadRequestException("请选择本次修订的条文")
    q = await db.get(Question, body.question_id)
    if not q or q.status != "active":
        raise NotFoundException("题目不存在或已归档")
    candidate = policy_analysis.suggest(question_input(q), policy.changes[body.change_index])
    add_review(db, policy, q, dict(candidate, change_index=body.change_index), actor)
    await commit(db)
    return await detail(db, policy)


async def edit(db, policy, review, body, actor):
    if review.status not in ("pending", "approved", "active") or review.published_at:
        raise ConflictException("该状态不允许编辑，请刷新或恢复待审")
    proposal = body.proposal.model_dump()
    if review.status == "active":
        if proposal != review.proposal:
            raise ConflictException("已启用的题版不可覆盖，请另建修订")
    else:
        validate_proposal(review.question_type, proposal)
        review.proposal = proposal
        review.status = "pending"
        review.approved_at = review.approved_by = None
    review.group = [q.model_dump() for q in body.group]
    review.delayed = body.delayed.model_dump() if body.delayed else None
    log(review, "保存补学题组" if review.status == "active" else "保存草案，等待审核", actor.real_name)
    await commit(db)
    return await detail(db, policy)


async def check_origin(db, policy, review):
    if not await original_matches(db, policy):
        return None
    q = await db.scalar(select(Question).where(
        Question.id == review.question_id
    ).with_for_update().execution_options(populate_existing=True))
    if (q and q.status == "active" and q.question_type == review.question_type
            and snapshot(q) == review.before):
        return q
    return None


async def activate(db, policy, review, old):
    version = await replace_question(db, old, review.proposal, review.approved_by)
    review.status, review.active_question_id = "active", version.id
    log(review, "新版生效", "系统", f"原题 #{old.id} 已归档，启用 #{version.id}")


def mark_conflict(review):
    review.status = "conflict"
    review.note = "原题或关联原文发生变化，未启用。请重新比对。"
    log(review, "版本冲突", "系统", review.note)


_TRANSITIONS = {
    "pause": ({"pending", "approved"}, "paused", "暂缓"),
    "reject": ({"pending", "approved"}, "rejected", "驳回"),
    "resume": ({"paused", "rejected", "dismissed"}, "pending", "恢复待审"),
    "dismiss": ({"pending", "paused", "approved", "rejected", "conflict"}, "dismissed", "解除关联"),
}


async def decide(db, policy, review, body, actor):
    if body.action == "approve":
        if not policy.confirmed_at:
            raise BadRequestException("请先核准法规版本及施行日")
        if review.status != "pending":
            raise ConflictException("仅待审草案可以批准")
        if review.before == review.proposal:
            raise BadRequestException("草案尚无变更，请修改后审批或确认误报")
        validate_proposal(review.question_type, review.proposal)
        old = await check_origin(db, policy, review)
        if old is None:
            mark_conflict(review)
            await commit(db)
            raise ConflictException(review.note)
        scheduled = await db.scalar(select(QuestionRevision.id).where(
            QuestionRevision.question_id == old.id, QuestionRevision.status == "approved",
        ).limit(1))
        if scheduled:
            raise ConflictException("原题已有一份批准待生效的修订，请先核对或暂缓该修订")
        review.approved_by, review.approved_at = actor.id, utcnow()
        review.status = "approved"
        log(review, "批准题目", actor.real_name, body.note)
        if policy.effective_date <= today():
            await activate(db, policy, review, old)
    else:
        allowed, state, action = _TRANSITIONS[body.action]
        if review.status not in allowed:
            raise ConflictException("当前状态已变更，请重新核对")
        review.status = state
        review.approved_at = review.approved_by = None
        log(review, action, actor.real_name, body.note)
    review.note = body.note
    await commit(db)
    return await detail(db, policy)


async def activate_due(db=Depends(get_db)):
    """日期按北京时间。首次读/写题库前处理到期批准，版本号或旧题冲突时回滚。"""
    due_query = (select(PolicyRevision, QuestionRevision)
        .join(QuestionRevision, PolicyRevision.id == QuestionRevision.policy_id)
        .where(PolicyRevision.confirmed_at.is_not(None), PolicyRevision.effective_date <= today(),
               QuestionRevision.status == "approved", QuestionRevision.approved_by.is_not(None))
        .order_by(PolicyRevision.effective_date, QuestionRevision.id))
    if not await db.scalar(due_query.with_only_columns(QuestionRevision.id).limit(1)):
        return
    for policy, review in await db.execute(due_query.with_for_update()):
        old = await check_origin(db, policy, review)
        if old is None:
            mark_conflict(review)
        else:
            await activate(db, policy, review, old)
    await commit(db)
