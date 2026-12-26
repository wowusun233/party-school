"""共享遗传搜索，分开管理员草稿和学员练习的权限、快照、提交事务。"""
import asyncio
from random import SystemRandom

from sqlalchemy import select
from sqlalchemy.orm.exc import StaleDataError

from app.core.exceptions import BadRequestException, ConflictException, NotFoundException
from app.models import AdaptiveRun, ExamPaper, PaperQuestion, Question
from app.models.policy import utcnow
from app.schemas.question import _normalize_options
from app.services.adaptive_profile import profile
from app.services.genetic_paper import optimize
from app.services.knowledge_graph import graph
from app.services.policy_service import commit
from app.services.question_versions import available_question
from app.services.result_service import _compare_answer
from app.services.review_service import record_adaptive_reviews


def _options(q):
    opts = _normalize_options(q.options)
    if not opts and q.question_type == "true_false":
        return [dict(key=k, text=k) for k in ("正确", "错误")]
    return [dict(key=str(o["key"]), text=str(o["text"])) for o in opts]


def _usable(q):
    if not q.stem or not q.stem.strip() or not q.answer:
        return False
    opts = _options(q)
    keys = {o["key"] for o in opts}
    if len(keys) != len(opts) or len(keys) < 2 or any(
            not o["text"].strip() or not o["key"].strip() or "," in o["key"] for o in opts):
        return False
    if q.question_type == "multi_choice":
        letters = q.answer.replace("，", ",")
        answers = letters.split(",") if "," in letters else list(letters)
        return all(a.strip() in keys for a in answers)
    if q.question_type == "true_false":
        return any(_compare_answer(k, q.answer, q.question_type, q.options) for k in keys)
    return q.answer in keys


def _snapshot(g, item):
    q = g.questions[item["id"]]
    return {**item, "options": _options(q), "_answer": q.answer, "_analysis": q.analysis or "",
            "_topics": {key: g.nodes[key].revision for key in item["topic_ids"]}}


def _valid(g, row):
    qid = row["id"]
    if qid not in g.topics or qid in g.held or qid in g.reserved:
        return False
    q = g.questions[qid]
    return (row["stem"] == q.stem and row["question_type"] == q.question_type
            and row["_answer"] == q.answer and row["_analysis"] == (q.analysis or "")
            and row["options"] == _options(q)
            and row["_topics"] == {k: g.nodes[k].revision for k in g.topics[qid]})


def _expose(item, feedback=None):
    # 白名单，防止快照中的答案、解析随组卷预览或续答下发。
    keys = ("id", "stem", "question_type", "topic_ids", "difficulty", "discrimination",
            "samples", "calibrated", "revised", "held", "options")
    value = {k: item[k] for k in keys}
    value.update(answer=None, is_correct=None, rating=None, correct_answer=None, analysis=None)
    if feedback:
        value.update(feedback, correct_answer=item["_answer"], analysis=item["_analysis"])
    return value


def _session(run):
    done = run.submitted_at is not None
    return dict(id=run.id, user_id=run.user_id, mode=run.mode, plan=run.plan, completed=done,
                correct=sum(r["is_correct"] for r in run.feedback) if done else None,
                items=[_expose(q, run.feedback[i] if done else None) for i, q in enumerate(run.items)],
                updates=run.updates or [])


async def _choose(pool, **params):
    try:
        return await asyncio.to_thread(optimize, pool=pool, **params)
    except ValueError as exc:
        raise BadRequestException(str(exc)) from exc


async def preview(db, user, body):
    p = await profile(db)
    if not set(body.topic_ids).issubset(p.topics):
        raise ConflictException("所选知识点已变更，请刷新再组卷")
    used = set(await db.scalars(select(PaperQuestion.question_id)
        .join(ExamPaper, ExamPaper.id == PaperQuestion.paper_id).where(ExamPaper.status != "archived")))
    pool = [dict(item, repeated=qid in used, priority=0.) for qid, item in p.items.items()
            if not item["held"] and _usable(p.graph.questions[qid])]
    counts = body.counts.model_dump()
    ids, plan = await _choose(pool, count=sum(counts.values()), counts=counts,
        targets=body.topic_ids, target_difficulty=body.target_difficulty,
        min_revised=body.min_revised, seed=body.seed)
    run = AdaptiveRun(user_id=user.id, mode="paper", plan=plan,
                      items=[_snapshot(p.graph, p.items[qid]) for qid in ids])
    db.add(run)
    await commit(db)
    return dict(id=run.id, plan=plan, items=[_expose(r) for r in run.items])


async def _owned(db, uid, rid, *, admin=False):
    query = select(AdaptiveRun).where(AdaptiveRun.id == rid, AdaptiveRun.user_id == uid,
        AdaptiveRun.mode == "paper" if admin else AdaptiveRun.mode != "paper")
    run = await db.scalar(query.with_for_update())
    if not run:
        raise NotFoundException("记录不存在")
    return run


async def _check_current(db, run, g):
    ids = [item["id"] for item in run.items]
    live = set(await db.scalars(select(Question.id).where(
        Question.id.in_(ids), available_question()).order_by(Question.id).with_for_update()))
    if live != set(ids) or any(not _valid(g, row) for row in run.items):
        if run.open_user:
            run.open_user = None
            await commit(db)
        raise ConflictException("题目或知识点已更新，请重新生成")


async def confirm_paper(db, user, rid, body):
    run = await _owned(db, user.id, rid, admin=True)
    if run.submitted_at is not None:
        paper = await db.get(ExamPaper, run.paper_id) if run.paper_id is not None else None
        if not paper:
            raise ConflictException("草稿已被删除，请重新组卷")
        return dict(id=paper.id, title=paper.title)
    total = len(run.items) * body.score
    if not body.title.strip() or body.pass_score > total:
        raise BadRequestException("请填写卷名，及格分不得超过总分")
    await _check_current(db, run, await graph(db))
    # 草稿、题序与预览消费标记在一个事务中写入，不经会分两次提交的普通建卷函数。
    paper = ExamPaper(title=body.title.strip(), created_by=user.id, status="draft",
        description=f"遗传组卷预览 #{rid} · 修订题 {run.plan['revised_count']} 道",
        total_score=total, pass_score=body.pass_score, duration_minutes=body.duration_minutes)
    db.add(paper)
    await db.flush([paper])
    db.add_all(PaperQuestion(paper_id=paper.id, question_id=item["id"], score=body.score, sort_order=i)
               for i, item in enumerate(run.items))
    run.paper_id, run.submitted_at = paper.id, utcnow()
    await commit(db)
    return dict(id=paper.id, title=paper.title)


def _priority(topics):
    weights = {}
    for key, t in topics.items():
        mastery = t["mastery"] if t["mastery"] is not None else .25
        weights[key] = min(1., .5 * (1-mastery) + .35*t["due"] +
            .15 * (1 - (t["recall"] if t["recall"] is not None else .5)) +
            (.15 if t["version"] and not t["samples"] else 0.))
    # 薄弱考点的先修知识不足时，也纳入个人练习优先级。
    for key, topic in topics.items():
        for pid in topic["prerequisites"]:
            if (topics[pid]["mastery"] or 0) < .6:
                weights[pid] = min(1., weights[pid] + .25 * weights[key])
    return weights


def _pool(p):
    weights = _priority(p.topics)
    pool = []
    for qid, item in p.items.items():
        if qid in p.graph.reserved or item["held"] or not _usable(p.graph.questions[qid]):
            continue
        pool.append(dict(item, repeated=qid in p.recent,
                         priority=max(weights[k] for k in item["topic_ids"])))
    return pool


async def _open(db, user, g):
    run = await db.scalar(select(AdaptiveRun).where(AdaptiveRun.open_user == user.id))
    if run and any(not _valid(g, row) for row in run.items):
        run.open_user = None
        await commit(db)
        return None
    return run


async def me(db, user):
    p = await profile(db, user)
    run = await _open(db, user, p.graph)
    topics = list(p.topics.values())
    available = _pool(p)
    counts = {k: 0 for k in p.topics}
    for item in available:
        for key in item["topic_ids"]:
            counts[key] += 1
    for topic in topics:
        topic["question_count"] = counts[topic["id"]]
    calibrated = p.person.get("calibrated", False)
    return dict(topics=topics, ability=p.person.get("ability") if calibrated else None,
                ability_samples=p.person.get("samples", 0), calibrated=calibrated,
                due=sum(t["due"] for t in topics), active_session_id=run.id if run else None,
                available=len(available))


async def start(db, user, body):
    p = await profile(db, user)
    existing = await _open(db, user, p.graph)
    if existing:
        return _session(existing)
    targets = []
    if body.mode == "topic":
        if body.topic_id not in p.topics:
            raise BadRequestException("请选择有效的知识点")
        targets = [body.topic_id]
    elif body.mode == "due":
        targets = [k for k, t in p.topics.items() if t["due"]]
        if not targets:
            raise BadRequestException("暂无到期知识点")
    pool = [r for r in _pool(p) if not targets or set(r["topic_ids"]).intersection(targets)]
    if not pool:
        raise BadRequestException("暂无可练题目，已隔离待复核题和正式考试用题")
    theta = p.person.get("ability", 0.) if p.person.get("calibrated") else 0.
    ids, plan = await _choose(pool, count=min(body.count, len(pool)), counts=None,
        targets=targets, target_difficulty=max(-2., min(2., theta-.65)),
        min_revised=0, seed=SystemRandom().randrange(2**31), ability=theta)
    run = AdaptiveRun(user_id=user.id, open_user=user.id, mode=body.mode, plan=plan,
                      items=[_snapshot(p.graph, p.items[qid]) for qid in ids])
    db.add(run)
    await commit(db)
    return _session(run)


async def _check_history(db, user, run):
    # 已交卷按快照回看。关联资料撤权时，历史接口也不能绕过当前可见范围。
    g = await graph(db, user)
    for row in run.items:
        if not g.for_question(row["id"]) or any(
            key.startswith("point:") and key not in g.nodes for key in row["topic_ids"]
        ):
            raise NotFoundException("该练习当前不可查看")


async def resume(db, user, rid):
    run = await _owned(db, user.id, rid)
    if run.submitted_at is not None:
        await _check_history(db, user, run)
    else:
        if not run.open_user:
            raise ConflictException("练习已过期，请重新生成")
        await _check_current(db, run, await graph(db, user))
    return _session(run)


def _grade(items, body):
    if {str(row["id"]) for row in items} != set(body.answers) or not set(body.ratings) <= set(body.answers):
        raise BadRequestException("请完整提交本次练习，不可增减题目")
    feedback = []
    for row in items:
        key = str(row["id"])
        opts = {o["key"]: o["text"] for o in row["options"]}
        value = body.answers[key]
        choices = value.split(",")
        if (not value or len(set(choices)) != len(choices) or not set(choices) <= opts.keys()
                or (row["question_type"] != "multi_choice" and len(choices) != 1)):
            raise BadRequestException("请选择本题的有效选项")
        correct = _compare_answer(value, row["_answer"], row["question_type"], opts)
        feedback.append(dict(id=row["id"], answer=value, is_correct=correct,
                             rating=body.ratings.get(key, 3) if correct else 1))
    return feedback


async def submit(db, user, rid, body):
    run = await _owned(db, user.id, rid)
    if run.submitted_at is not None:
        await _check_history(db, user, run)
        if _grade(run.items, body) != run.feedback:
            raise ConflictException("已交卷，不能修改作答或评分")
        return _session(run)
    if not run.open_user:
        raise ConflictException("该练习已过期，请重新生成")
    await _check_current(db, run, await graph(db, user))
    run.feedback = _grade(run.items, body)
    run.submitted_at, run.open_user = utcnow(), None
    try:
        await db.flush()
    except StaleDataError as exc:
        await db.rollback()
        raise ConflictException("作答已更新，请刷新结果") from exc
    await record_adaptive_reviews(db, user.id, run.feedback, run.submitted_at)
    p = await profile(db, user)
    touched = {key for row in run.items for key in row["topic_ids"]}
    run.updates = [{k: t[k] for k in ("id", "name", "mastery", "interval_days", "due_at")}
                   for key, t in p.topics.items() if key in touched]
    await commit(db)
    return _session(run)
