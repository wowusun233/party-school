"""Read-only suggestions. All changes go through the original management APIs."""
from collections import Counter
from datetime import timedelta

from sqlalchemy import select
from app.core.exceptions import ForbiddenException
from app.models.learning_content import LearningContent
from app.services.question_versions import available_question
from app.models.question import Question
from app.models.user import User
from app.models.test import Test, TestAssignment
from app.services.learning_metrics import collect, today
from app.services.learning_query import assistant_orgs, assistant_scope, learners


async def options(db, user, org_id, days):
    scope = await assistant_scope(db, user)
    orgs = await assistant_orgs(db, scope)
    if org_id is None:
        return [dict(id=i, name=name) for i, name in orgs.items()]
    if org_id not in orgs:
        raise ForbiddenException()
    member_ids = set(await db.scalars(select(User.id).where(
        User.org_id == org_id, User.role == "member", User.status == "active")))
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
    stmt = select(Question.id, Question.stem).where(
        available_question(), Question.stem.is_not(None))
    ids = [i for i, _ in errors.most_common(100)]
    rows = dict((await db.execute(stmt.where(Question.id.in_(ids)))).all())
    rows.update((await db.execute(stmt.order_by(Question.id.desc()).limit(100))).all())
    questions = [dict(id=i, name=rows[i], count=errors[i], attempts=attempts[i])
                 for i in sorted(rows, key=lambda i: (-errors[i], -i)) if rows[i]][:100]
    # Compare published sessions assigned directly to this authorized org.
    # Do not return other managers' titles, assignees or names.
    sessions = select(Test.start_time, Test.end_time).join(
        TestAssignment, TestAssignment.test_id == Test.id
    ).where(
        TestAssignment.assignee_type == "org", TestAssignment.assignee_id == org_id,
        Test.status == "published", Test.start_time.is_not(None),
        Test.end_time.is_not(None), Test.end_time >= end,
    ).order_by(Test.start_time)
    windows = [dict(start=a, end=b) for a, b in await db.execute(sessions)]
    return dict(start=start, end=end, members=len(people), windows=windows,
                active=sum(bool(m["active"]) for m in facts.values()),
                articles=catalog, questions=questions)
