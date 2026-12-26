"""新练习/新试卷只选可用题。历史作答继续通过外键读取原题。"""
from sqlalchemy import and_, select, update

from app.core.exceptions import BadRequestException, ConflictException
from app.models import PolicyRevision, Question, QuestionRevision
from app.schemas.question import _normalize_options
from app.services.learning_metrics import today


def unresolved():
    return select(QuestionRevision.question_id, QuestionRevision.policy_id).join(PolicyRevision).where(
        QuestionRevision.status.not_in(["dismissed", "active"]),
        PolicyRevision.confirmed_at.is_not(None),
        PolicyRevision.effective_date <= today(),
    )


def held_question():
    return unresolved().where(QuestionRevision.question_id == Question.id).correlate(Question).exists()


async def attach_holds(db, questions):
    ids = [q.id for q in questions if q.status == "active"]
    if not ids:
        return
    rows = await db.execute(unresolved().where(QuestionRevision.question_id.in_(ids))
                            .order_by(PolicyRevision.effective_date.desc(), PolicyRevision.id.desc()))
    by_question = dict(rows.all())
    for q in questions:
        q.held_policy_id = by_question.get(q.id)
        q.held = q.id in by_question


def available_question():
    return and_(Question.status == "active", ~held_question())


def snapshot(q):
    return dict(stem=q.stem or "", options=_normalize_options(q.options),
                answer=q.answer, analysis=q.analysis or "")


def validate_proposal(kind, draft):
    from app.services.question_service import _validate_answer_format

    opts = draft["options"]
    keys = [o["key"] for o in opts]
    answer = draft["answer"]
    if not draft["stem"].strip() or not answer.strip() or len(answer) > 50:
        raise BadRequestException("请填写题干和有效答案")
    if len(keys) != len(set(keys)) or any(
        not k.strip() or k != k.strip() or "," in k for k in keys
    ) or any(not o["text"].strip() for o in opts):
        raise BadRequestException("选项键不能重复，选项不能为空")
    if kind != "true_false" and len(keys) < 2:
        raise BadRequestException("选择题至少需要两个选项")
    if kind == "true_false":
        if answer not in ("正确", "错误") and answer not in keys:
            raise BadRequestException("请选择有效的判断题答案")
        if opts and len(keys) != 2:
            raise BadRequestException("判断题需要两个选项")
    _validate_answer_format(kind, answer, opts)
    if kind == "multi_choice":
        letters = [a.strip() for a in answer.split(",")] if "," in answer else list(answer)
        if "" in letters or len(set(letters)) < 2 or len(set(letters)) != len(letters):
            raise BadRequestException("多选题请选择至少两个不同的有效选项")


async def replace_question(db, old, draft, actor_id, **metadata):
    """旧题在同一事务内只可退役一次，避免并发审核分叉。"""
    kind = metadata.pop("question_type", old.question_type)
    validate_proposal(kind, draft)
    changed = await db.execute(update(Question).where(
        Question.id == old.id, Question.status == "active"
    ).values(status="inactive"))
    if changed.rowcount != 1:
        raise ConflictException("原题已变更，请刷新后重新比较")
    attrs = dict(category_id=old.category_id, difficulty=old.difficulty, score=old.score)
    attrs.update(metadata)
    question = Question(
        **attrs, created_by=actor_id, question_type=kind, stem=draft["stem"],
        options={o["key"]: o["text"] for o in draft["options"]},
        answer=draft["answer"], analysis=draft["analysis"],
    )
    db.add(question)
    await db.flush([question])
    return question
