"""按请求投影题版、知识点、先修边与有权阅读的资料。图谱不会批准或改写题。"""
from collections import defaultdict
from dataclasses import dataclass, field
from unicodedata import normalize

from sqlalchemy import delete, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.exc import StaleDataError

from app.core.exceptions import BadRequestException, ConflictException, NotFoundException
from app.models import (ExamPaper, KnowledgePoint, LearningContent, LearningTask, PaperQuestion,
                        PointMaterial, PointPrerequisite, PointQuestion, PolicyRevision, Question,
                        QuestionCategory, QuestionRevision, QuestionTransition, TaskContentItem, Test)
from app.services.learning_metrics import today
from app.services.question_versions import held_question


def point_key(pid):
    return f"point:{pid}"


def canonical_stem(text):
    """周报选题和复查使用同一口径去掉标点、空格及全半角差异。"""
    return "".join(ch for ch in normalize("NFKC", text or "").casefold() if ch.isalnum())


def _check_dependencies(edges, start, requested):
    remaining = list(requested)
    seen = set()
    while remaining:
        index = remaining.pop()
        if index == start:
            raise BadRequestException("先修关系会形成循环，请重新选择")
        if index not in seen:
            remaining.extend(edges[index])
            seen.add(index)


async def save_point(db, body, key=None):
    # 以相同顺序锁定图，避免两个并发编辑分别通过先修环检查。
    if db.get_bind().dialect.name == "sqlite":
        # SQLite 忽略 FOR UPDATE。首条空更新先取得写事务，再检查跨节点依赖。
        await db.execute(update(KnowledgePoint).where(False).values(revision=KnowledgePoint.revision))
    points = {point_key(p.id): p for p in await db.scalars(
        select(KnowledgePoint).order_by(KnowledgePoint.id).with_for_update())}
    if key:
        if key not in points:
            raise NotFoundException("请选择已建立的人工知识点")
        point = points[key]
        if point.revision != body.revision:
            raise ConflictException("知识点已更新，请刷新后重新编辑")
    else:
        point = KnowledgePoint()
    if any(k not in points for k in body.prerequisites):
        raise BadRequestException("先修知识点不存在")
    if any(p != point and p.name.casefold() == body.name.casefold() for p in points.values()):
        raise ConflictException("知识点名称重复")
    edges = defaultdict(set)
    for parent, child in await db.execute(select(PointPrerequisite.point_id, PointPrerequisite.prerequisite_id)):
        edges[parent].add(child)
    deps = [points[k].id for k in body.prerequisites]
    _check_dependencies(edges, point.id, deps)
    questions = set(await db.scalars(select(Question.id).where(
        Question.id.in_(body.question_ids), Question.status == "active").with_for_update()))
    if questions != set(body.question_ids):
        raise ConflictException("题目已归档或不存在，请核对最新题版")
    materials = set(await db.scalars(select(LearningContent.id).where(
        LearningContent.id.in_(body.content_ids), LearningContent.status == "published")))
    if materials != set(body.content_ids):
        raise BadRequestException("只能关联已发布的资料")
    try:
        point.name = body.name
        if key:
            point.revision += 1
        else:
            db.add(point)
        await db.flush()
        for model, column, values in (
            (PointQuestion, "question_id", questions),
            (PointMaterial, "content_id", materials),
            (PointPrerequisite, "prerequisite_id", deps),
        ):
            if key:
                await db.execute(delete(model).where(model.point_id == point.id))
            db.add_all(model(point_id=point.id, **{column: v}) for v in values)
        await db.commit()
    except (StaleDataError, IntegrityError) as exc:
        await db.rollback()
        raise ConflictException("图谱已变化，请刷新后核对名称与绑定关系") from exc
    return point_key(point.id)


async def _materials(db, user):
    tasks = {}
    query = select(LearningContent.id, LearningContent.title).where(LearningContent.status == "published")
    if user is not None:
        if user.org_id:
            for cid, tid in await db.execute(select(TaskContentItem.content_id, LearningTask.id)
                .join(LearningTask, LearningTask.id == TaskContentItem.task_id)
                .where(LearningTask.org_id == user.org_id, LearningTask.status == "active",
                       or_(LearningTask.start_date.is_(None), LearningTask.start_date <= today()))
                .order_by(LearningTask.id)):
                tasks[cid] = tid
        query = query.where(or_(LearningContent.is_public.is_(True), LearningContent.id.in_(tasks.keys())))
    return {i: dict(id=i, title=title, task_id=tasks.get(i)) for i, title in await db.execute(query)}


async def reserved_ids(db):
    """保护尚未结束的正式卷，包含多卷、平行卷。"""
    ids, groups = set(), set()
    rows = await db.execute(select(Test.paper_id, Test.paper_ids, Test.paper_group_id)
                            .where(Test.test_type == "formal_exam", Test.status != "ended"))
    for single, parallel, group in rows:
        if single:
            ids.add(single)
        ids.update(parallel or [])
        if group:
            groups.add(group)
    if not ids and not groups:
        return set()
    return set(await db.scalars(select(PaperQuestion.question_id)
        .join(ExamPaper, ExamPaper.id == PaperQuestion.paper_id)
        .where(ExamPaper.status != "archived",
               or_(ExamPaper.id.in_(ids), ExamPaper.paper_group_id.in_(groups)))))


@dataclass
class Node:
    name: str
    kind: str
    revision: int = 0
    questions: list = field(default_factory=list)
    prerequisites: list = field(default_factory=list)
    materials: set = field(default_factory=set)
    rules: list = field(default_factory=list)


@dataclass
class Graph:
    nodes: dict
    questions: dict
    materials: dict
    held: set
    reserved: set
    # 每个历史题 ID 指向其当前题版。旧版仅用于历史学习证据。
    latest: dict
    revisions: dict
    topics: dict

    def for_question(self, qid):
        return self.topics.get(self.latest.get(qid, qid), ())


def _resolve(transitions):
    result = {}
    for start in transitions:
        path, node = set(), start
        while node in transitions and node not in result:
            if node in path:
                raise ConflictException("题版继承关系异常，请核对历史记录")
            path.add(node)
            node = transitions[node]
        for old in path:
            result[old] = result.get(node, node)
    return result


async def graph(db, user=None):
    """user=None 仅由管理端调用。人工关系优先，未标注的题按修订或分类归集。"""
    materials = await _materials(db, user)
    rows = await db.execute(select(Question, held_question()).where(Question.status == "active")
                            .order_by(Question.id))
    questions, held = {}, set()
    for q, pending in rows:
        questions[q.id] = q
        if pending:
            held.add(q.id)
    reserved = await reserved_ids(db) if user else set()
    transitions = dict((await db.execute(select(QuestionTransition.old_id, QuestionTransition.new_id))).all())
    revisions = {}
    restricted = set()
    # 一次条例可能影响成百道题。只读取一次变更列表，避免对每一道关联题重复解析整部条例。
    rows = (await db.execute(select(QuestionRevision.id, QuestionRevision.question_id,
        QuestionRevision.active_question_id, QuestionRevision.change_index, QuestionRevision.policy_id,
        QuestionRevision.approved_at).join(PolicyRevision, PolicyRevision.id == QuestionRevision.policy_id)
        .where(QuestionRevision.status == "active", QuestionRevision.active_question_id.is_not(None),
               PolicyRevision.confirmed_at.is_not(None), PolicyRevision.effective_date <= today())
        .order_by(PolicyRevision.effective_date, QuestionRevision.approved_at, QuestionRevision.id))).all()
    policies = {r.id: r for r in await db.execute(select(
        PolicyRevision.id, PolicyRevision.title, PolicyRevision.content_id,
        PolicyRevision.changes, PolicyRevision.effective_date
    ).where(PolicyRevision.id.in_({r.policy_id for r in rows})))}
    for rid, old, new, index, pid, approved in rows:
        policy = policies[pid]
        transitions[old] = new
        if user and policy.content_id and policy.content_id not in materials:
            restricted.add(new)
            continue
        change = policy.changes[index]
        revisions[new] = dict(review_id=rid, policy_id=pid, title=policy.title,
            old_label=change["old_label"], new_label=change["new_label"],
            question_id=old, active_question_id=new, effective_date=policy.effective_date,
            content_id=policy.content_id, approved_at=approved)
    latest = _resolve(transitions)
    # 私有条文的授权不能因后续普通改题、更换编号而失效。
    restricted.update(latest.get(q, q) for q in tuple(restricted))
    nodes = {point_key(p.id): Node(p.name, "manual", p.revision)
             for p in await db.scalars(select(KnowledgePoint).order_by(KnowledgePoint.id))}
    hidden_nodes = set()
    for pid, cid in await db.execute(select(PointMaterial.point_id, PointMaterial.content_id)):
        if cid in materials:
            nodes[point_key(pid)].materials.add(cid)
        elif user:
            hidden_nodes.add(point_key(pid))
    for key in hidden_nodes:
        if not nodes[key].materials:
            del nodes[key]
    for pid, other in await db.execute(select(PointPrerequisite.point_id, PointPrerequisite.prerequisite_id)
                                        .order_by(PointPrerequisite.prerequisite_id)):
        if point_key(pid) in nodes and point_key(other) in nodes:
            nodes[point_key(pid)].prerequisites.append(point_key(other))
    links = defaultdict(set)
    for pid, qid in await db.execute(select(PointQuestion.point_id, PointQuestion.question_id)):
        links[latest.get(qid, qid)].add(point_key(pid))
    categories = dict((await db.execute(select(QuestionCategory.id, QuestionCategory.name))).all())
    by_question = {}
    for qid, q in questions.items():
        if user and (qid in restricted or qid in held):
            continue
        rule = revisions.get(qid)
        if links[qid]:
            keys = sorted(links[qid].intersection(nodes))
        elif rule:
            key = f"rule:{rule['review_id']}"
            name = f"{rule['title']} · {rule['new_label'] or rule['old_label']}" if not user else "修订考点"
            nodes[key] = Node(name, "rule")
            keys = [key]
        else:
            key = f"category:{q.category_id or 0}"
            nodes.setdefault(key, Node(categories.get(q.category_id, "未分类"), "category"))
            keys = [key]
        if not keys:
            continue
        by_question[qid] = keys
        for key in keys:
            nodes[key].questions.append(qid)
            if rule:
                nodes[key].rules.append(rule)
    return Graph(nodes, questions, materials, held, reserved, latest, revisions, by_question)


async def suggestions(db, policy_id):
    """按已关联题及原文找到同一人工知识点的候选。只返回提示，绝不在此写入审核记录。"""
    policy = await db.get(PolicyRevision, policy_id)
    if not policy:
        raise NotFoundException("修订不存在")
    g = await graph(db)
    linked = set(await db.scalars(select(QuestionRevision.question_id)
                                 .where(QuestionRevision.policy_id == policy_id)))
    linked.update(g.latest[q] for q in list(linked) if q in g.latest)
    matched = defaultdict(set)
    for n in g.nodes.values():
        if n.kind == "manual" and (policy.content_id in n.materials or linked.intersection(n.questions)):
            for qid in n.questions:
                if qid not in linked:
                    matched[qid].add(n.name)
    return [dict(id=qid, stem=g.questions[qid].stem or "", topics=sorted(names))
            for qid, names in sorted(matched.items())]
