"""Read-only suggestions. All changes go through the original management APIs."""
import hmac
import json
from collections import Counter
from datetime import timedelta
from types import SimpleNamespace

from sqlalchemy import and_, or_, select
from app.config import settings
from app.core.exceptions import ForbiddenException
from app.models.learning_content import LearningContent
from app.services.question_versions import available_question
from app.models.question import Question
from app.models.user import User
from app.models.test import Test, TestAssignment
from app.services.knowledge_graph import canonical_stem, graph
from app.services.learning_metrics import collect, today
from app.services.learning_query import assistant_orgs, assistant_scope, learners


def recipients(org_id):
    """展示与任务、考试入口一致的直属在用账号，包括同时有管理角色的账号。"""
    return select(User.id).where(User.org_id == org_id, User.status == "active")


async def weekly_audience(db, org_id, *, lock=False):
    query = recipients(org_id).add_columns(User.role).order_by(User.id)
    rows = (await db.execute(query.with_for_update() if lock else query)).all()
    members = [uid for uid, role in rows if role == "member"]
    # 只返回名单校验值，成员调动或身份变化时要求管理员重新确认。
    snapshot = json.dumps(["weekly-audience-v1", org_id, [(uid, role) for uid, role in rows]])
    key = hmac.digest(settings.JWT_SECRET_KEY.encode(), snapshot.encode(), "sha256").hex()
    return members, len(rows), key


async def _weekly_choices(db, org_id, topic_id, catalog, facts):
    # 投影所选组织可读的资料，不能借管理员所在组织查看其他组织的非公开资料。
    g = await graph(db, SimpleNamespace(org_id=org_id))
    topic = g.nodes.get(topic_id) if topic_id != "category:0" else None
    linked = (topic.materials | {r["content_id"] for r in topic.rules}) if topic else set()
    articles = [dict(entry, linked=entry["id"] in linked) for entry in catalog if entry["id"] in g.materials]
    articles.sort(key=lambda a: not a["linked"])
    if not topic:
        return articles, []

    # 只补充同考点新题。先排除本组织近期首答过的题版、后继版本及重复题干。
    answered, seen, levels = set(), set(), set()
    for record in facts.values():
        for old, (text, _) in record["questions"].items():
            qid = g.latest.get(old, old)
            answered.update((old, qid))
            seen.add(canonical_stem(text))
            if qid in g.questions and topic_id in g.for_question(qid):
                levels.add(g.questions[qid].difficulty)
                seen.add(canonical_stem(g.questions[qid].stem))
    questions = []
    for qid in topic.questions:
        q = g.questions[qid]
        key = canonical_stem(q.stem)
        if not key or key in seen or qid in answered or qid in g.held or qid in g.reserved:
            continue
        seen.add(key)
        questions.append(dict(id=qid, name=q.stem, difficulty=q.difficulty, count=0, attempts=0))
    questions.sort(key=lambda q: (q["difficulty"] not in levels, q["id"]))
    return articles, questions


async def options(db, user, org_id, days, *, weekly=False, topic_id=None):
    scope = await assistant_scope(db, user)
    orgs = await assistant_orgs(db, scope)
    if org_id is None:
        return [dict(id=i, name=name) for i, name in orgs.items()]
    if org_id not in orgs:
        raise ForbiddenException()
    if weekly:
        ids, audience_count, audience_key = await weekly_audience(db, org_id)
        member_ids = set(ids)
    else:
        member_ids = set(await db.scalars(recipients(org_id).where(User.role == "member")))
    people = [p for p in await learners(db, {"org": org_id}) if p.id in member_ids]
    end = today()
    start = end - timedelta(days=days - 1)
    facts = {}
    for i in range(0, len(people), 200):
        facts.update(await collect(db, people[i:i + 200], start, end))
    incomplete, errors, attempts, readers = Counter(), Counter(), Counter(), Counter()
    for record in facts.values():
        for cid, (_, done) in record["articles"].items():
            readers[cid] += 1
            if not done:
                incomplete[cid] += 1
        for qid, (_, correct) in record["questions"].items():
            attempts[qid] += 1
            if not correct:
                errors[qid] += 1
    articles = select(LearningContent.id, LearningContent.title).where(
        LearningContent.status == "published", LearningContent.content_type == "article")
    catalog = [dict(id=i, name=title, count=incomplete[i], readers=readers[i],
                    unread=len(people)-readers[i]) for i, title in await db.execute(articles)]
    catalog.sort(key=lambda a: (a["readers"], -a["count"], a["id"]))
    if weekly:
        catalog, questions = await _weekly_choices(db, org_id, topic_id, catalog, facts)
    else:
        stmt = select(Question.id, Question.stem).where(
            available_question(), Question.stem.is_not(None))
        ids = [i for i, _ in errors.most_common(100)]
        rows = dict((await db.execute(stmt.where(Question.id.in_(ids)))).all())
        rows.update((await db.execute(stmt.order_by(Question.id.desc()).limit(100))).all())
        questions = [dict(id=i, name=rows[i], count=errors[i], attempts=attempts[i])
                     for i in sorted(rows, key=lambda i: (-errors[i], -i)) if rows[i]][:100]
    # 周报同时核对组织内的个人安排，只传时间，不返回成员名称及其他管理员的活动标题。
    target = and_(TestAssignment.assignee_type == "org", TestAssignment.assignee_id == org_id)
    if weekly:
        target = or_(target, and_(TestAssignment.assignee_type == "user", TestAssignment.assignee_id.in_(recipients(org_id))))
    sessions = select(Test.start_time, Test.end_time).join(
        TestAssignment, TestAssignment.test_id == Test.id
    ).where(
        target,
        Test.status == "published", Test.start_time.is_not(None),
        Test.end_time.is_not(None), Test.end_time >= end,
    ).order_by(Test.start_time)
    if weekly:
        sessions = sessions.distinct()
    windows = [dict(start=a, end=b) for a, b in await db.execute(sessions)]
    result = dict(start=start, end=end, members=len(people), windows=windows,
                  active=sum(bool(m["active"]) for m in facts.values()),
                  articles=catalog, questions=questions)
    if weekly:
        result["weekly_scope"] = dict(org_id=org_id, topic_id=topic_id)
        result.update(audience_count=audience_count, audience_key=audience_key)
    return result
