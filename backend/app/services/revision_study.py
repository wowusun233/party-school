"""审核后独立下发三题诊断和七日保留题。只计首次答案，不写正式成绩和普通复习事件。"""
import random
import re
import unicodedata
from datetime import timedelta

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import defer

from app.core.exceptions import BadRequestException, ConflictException, NotFoundException
from app.models import (LearningContent, LearningRecord, LearningTask, Question, TaskContentItem,
                        TestAnswer, TestResult, User)
from app.models.policy import PolicyRevision, QuestionRevision, RevisionStudy, utcnow
from app.services.learning_metrics import bounds, today
from app.services.policy_service import commit, iso, log
from app.services.question_versions import available_question


def _can_read(content_id, org_id):
    """与学习资料一致，在发布以及每次访问时重新校验组织与任务。"""
    authorized = select(LearningTask.id).join(
        TaskContentItem, LearningTask.id == TaskContentItem.task_id
    ).where(TaskContentItem.content_id == content_id, LearningTask.org_id == org_id,
            LearningTask.org_id.is_not(None), LearningTask.status == "active",
            or_(LearningTask.start_date.is_(None), LearningTask.start_date <= today())
            ).correlate(User, PolicyRevision).exists()
    return select(LearningContent.id).where(
        LearningContent.id == content_id, LearningContent.status == "published",
        or_(LearningContent.is_public.is_(True), authorized)
    ).correlate(User, PolicyRevision).exists()


def _key(stem):
    return re.sub(r"[\W_]", "", unicodedata.normalize("NFKC", stem).casefold())


async def validate_group(db, review):
    if len(review.group) != 3 or not review.delayed:
        raise BadRequestException("需先审定三道诊断题和一道独立的七日复测题")
    items = [*review.group, review.delayed]
    stems = {_key(q["stem"]) for q in items}
    if len(stems) != 4 or "" in stems or any(not q["analysis"].strip() for q in items):
        raise BadRequestException("四题题干需彼此不同，且均须填写解析")
    a, b, c = (q["answer"] for q in review.group)
    if not (a == b != c):
        raise BadRequestException("基题和改写题答案应相同，改变关键条件后结论应相反")
    reserved = _key(review.delayed["stem"])
    if any(_key(t) == reserved for t in await db.scalars(
            select(Question.stem).where(Question.stem.is_not(None)))):
        raise BadRequestException("复测题已存在于题库，请另拟未曝光情境")
    # 同一保留题也不得出现在另一已发布题组中。
    for group, delayed in await db.execute(select(
        QuestionRevision.group, QuestionRevision.delayed
    ).where(QuestionRevision.published_at.is_not(None))):
        if _key(delayed["stem"]) in stems or any(_key(q["stem"]) == reserved for q in group):
            raise BadRequestException("与已发布题组的保留题冲突，请更换题干")


async def publish(db, policy, review, body, actor):
    if review.status != "active" or review.published_at:
        raise ConflictException("只允许已生效的修订发布一次补学")
    if not await db.scalar(select(Question.id).where(
            Question.id == review.active_question_id, available_question())):
        raise ConflictException("该题版已停用或有新的修订，请核对后再发布")
    await validate_group(db, review)
    users = select(User.id).where(User.status == "active",
                                  User.role.in_(["member", "branch_secretary"]))
    if policy.content_id is not None:
        users = users.where(_can_read(policy.content_id, User.org_id))
    if body.audience == "affected":
        previous = select(TestResult.user_id).join(TestAnswer, TestAnswer.result_id == TestResult.id
            ).where(TestAnswer.question_id == review.question_id, TestAnswer.user_answer.is_not(None),
                    TestAnswer.user_answer != "")
        matched = User.id.in_(previous)
        if policy.content_id is not None:
            matched = or_(matched, User.id.in_(select(LearningRecord.user_id).where(
                LearningRecord.content_id == policy.content_id)))
        users = users.where(matched)
    ids = (await db.scalars(users)).all()
    if not ids:
        raise BadRequestException("所选范围内没有符合条件且有权限的学员，尚未发布")
    db.add_all(RevisionStudy(review_id=review.id, user_id=uid) for uid in ids)
    review.published_at, review.audience = utcnow(), body.audience
    scope = "已答旧题或学习过原文" if body.audience == "affected" else "全部授权学员"
    log(review, "发布补学", actor.real_name, f"{scope}，共 {len(ids)} 人")
    await commit(db)


def _assignments(user):
    return select(RevisionStudy, QuestionRevision, PolicyRevision).select_from(RevisionStudy).join(
        QuestionRevision, RevisionStudy.review_id == QuestionRevision.id).join(
        PolicyRevision, QuestionRevision.policy_id == PolicyRevision.id).join(
        Question, Question.id == QuestionRevision.active_question_id
    ).options(defer(PolicyRevision.old_text), defer(PolicyRevision.new_text),
              defer(QuestionRevision.history), defer(QuestionRevision.before),
              defer(QuestionRevision.proposal)).where(
            RevisionStudy.user_id == user.id, QuestionRevision.published_at.is_not(None),
            or_(RevisionStudy.retest_at.is_not(None), available_question()),
            or_(PolicyRevision.content_id.is_(None), _can_read(PolicyRevision.content_id, user.org_id)))


async def cards(db, user):
    rows = await db.execute(_assignments(user).order_by(RevisionStudy.id.desc()))
    return [_card(*row) for row in rows]


async def _load(db, user, sid):
    row = (await db.execute(_assignments(user).where(RevisionStudy.id == sid)
                           .with_for_update())).one_or_none()
    if not row:
        raise NotFoundException("补学任务不存在或已不可用")
    return row


def _session(study, review, delayed):
    data = study.retest_data if delayed else study.session_data
    if not data:
        return None
    questions = [review.delayed] if delayed else review.group
    done = data["result"] is not None
    items = []
    for i, role in enumerate(data["order"]):
        q = questions[role]
        answer = data["answers"][i]
        items.append(dict(index=i, stem=q["stem"], answer=answer,
                          role=("retest" if delayed else ("base", "paraphrase", "condition")[role]) if done else None,
                          is_correct=(answer == q["answer"]) if done else None,
                          correct_answer=q["answer"] if done else None,
                          analysis=q["analysis"] if done else None))
    return dict(id=study.id * 2 + int(delayed), items=items, total=len(items),
                completed=done, result=data["result"])


def _card(study, review, policy):
    change = policy.changes[review.change_index]
    state = "pending"
    if study.retest_at:
        state = "completed"
    elif study.due_at:
        state = "due" if utcnow() >= study.due_at else "waiting"
    # 到期起直到复测提交前，收起原文与初测反馈。
    show = state != "due"
    return dict(id=study.id, title=policy.title, source=policy.source, effective_date=policy.effective_date,
                old_label=change["old_label"], new_label=change["new_label"],
                old_text=change["old_text"] if show else "", new_text=change["new_text"] if show else "",
                status=state, due_at=iso(study.due_at), session=_session(study, review, False) if show else None,
                retest=_session(study, review, True))


async def start(db, user, sid):
    study, review, policy = await _load(db, user, sid)
    if not study.session_data:
        order = [0, 1, 2]
        random.SystemRandom().shuffle(order)
        study.session_data = dict(order=order, answers=[None] * 3, result=None)
    elif study.due_at and not study.retest_data:
        if utcnow() < study.due_at:
            raise ConflictException("七日复测尚未到期")
        study.retest_data = dict(order=[0], answers=[None], result=None)
    await commit(db)
    return _card(study, review, policy)


def diagnose(questions, data):
    correct = [False] * len(questions)
    for role, answer in zip(data["order"], data["answers"]):
        correct[role] = answer == questions[role]["answer"]
    if len(correct) == 1:
        return dict(passed=correct[0], paraphrase=None, condition=None,
                    advice="新情境判断正确。" if correct[0] else "再对照新版条款，核实适用条件。")
    a, b, c = correct
    if not a:
        advice = "先对照修订前后的结论，再找出适用新版的条件。"
    elif not b:
        advice = "换种表述后结论仍应一致。对照两题中的事实与用词。"
    elif not c:
        advice = "重点检查关键条件、适用范围或例外发生变化的地方。"
    else:
        advice = "本组均答对。七天后用新情境检验能否记住并应用。"
    return dict(passed=all(correct), paraphrase=a and b, condition=a and c, advice=advice)


async def answer(db, user, sid, body):
    study, review, policy = await _load(db, user, sid)
    delayed = body.session_id == sid * 2 + 1
    if not delayed and body.session_id != sid * 2:
        raise ConflictException("会话不匹配，请重新进入补学")
    data = study.retest_data if delayed else study.session_data
    if not data or body.index >= len(data["order"]):
        raise ConflictException("答题尚未开始或题序无效")
    answers = data["answers"].copy()
    if answers[body.index] is not None:
        if answers[body.index] != body.answer:
            raise ConflictException("已确认的答案不能修改")
        return _card(study, review, policy)
    answers[body.index] = body.answer
    updated = {**data, "answers": answers}
    if None not in answers:
        updated["result"] = diagnose([review.delayed] if delayed else review.group, updated)
        if delayed:
            study.retest_at = utcnow()
        else:
            study.initial_at = utcnow()
            study.due_at = study.initial_at + timedelta(days=7)
    if delayed:
        study.retest_data = updated
    else:
        study.session_data = updated
    await commit(db)
    return _card(study, review, policy)


def _empty():
    return dict(assigned=0, completed=0, passed=0, paraphrase=0, condition=0, retested=0, retained=0)


def _count(counts, study, in_period):
    if in_period(study.initial_at):
        counts["completed"] += 1
        for name in ("passed", "paraphrase", "condition"):
            counts[name] += int(study.session_data["result"][name])
    if in_period(study.retest_at):
        counts["retested"] += 1
        counts["retained"] += int(study.retest_data["result"]["passed"])


async def statistics(db, review_ids):
    counts = {rid: _empty() for rid in review_ids}
    for study in await db.scalars(select(RevisionStudy).where(RevisionStudy.review_id.in_(review_ids))):
        row = counts[study.review_id]
        row["assigned"] += 1
        _count(row, study, bool)
    return counts


async def period_statistics(db, uid, start_date, end_date):
    start_at, end_at = bounds(start_date, end_date)
    rows = await db.scalars(select(RevisionStudy).where(RevisionStudy.user_id == uid,
        or_(*(and_(dt >= start_at, dt < end_at)
              for dt in (RevisionStudy.initial_at, RevisionStudy.retest_at)))))
    counts = _empty()
    counts.pop("assigned")
    for row in rows:
        _count(counts, row, lambda t: t and start_at <= t < end_at)
    return counts if counts["completed"] or counts["retested"] else None
