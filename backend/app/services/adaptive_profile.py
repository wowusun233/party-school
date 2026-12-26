"""从已交试卷、复习事件、修订补学及智能练习重放证据。没有作答不等于答错。"""
import asyncio
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, time, timedelta
from statistics import mean

from sqlalchemy import func, select

from app.models import (AdaptiveRun, ReviewEvent, RevisionStudy, TestAnswer, TestResult, User)
from app.models.policy import utcnow
from app.schemas.question import _normalize_options
from app.services.adaptive_models import bkt_update, fit_irt, fsrs_update, retrievability
from app.services.knowledge_graph import Graph, graph
from app.services.learning_metrics import scored_result
from app.services.org_scope import OrgFilter, org_match
from app.services.participation import learners as eligible_member
from app.services.policy_service import iso
from app.services.revision_study import _assignments

_PRIOR = {"easy": -1., "medium": 0., "hard": 1.}


@dataclass
class Observation:
    at: datetime
    uid: int
    qid: int
    correct: bool
    rating: int
    source: str
    batch: int


def _learner_ids(org_id: OrgFilter = None):
    return select(User.id).where(eligible_member(), org_match(User.org_id, org_id))


async def _responses(db, user, org_id):
    # 先限定统计人群，再计算题目难度和掌握情况，避免其他组织的记录混入结果。
    learners = _learner_ids(org_id)
    responses = []
    rows = await db.execute(select(TestResult.submit_time, TestResult.user_id, TestAnswer.question_id,
        TestAnswer.is_correct, TestResult.id).select_from(TestAnswer)
        .join(TestResult, TestAnswer.result_id == TestResult.id)
        .where(*scored_result(), TestResult.user_id.in_(learners), TestAnswer.question_id.is_not(None),
               TestAnswer.is_correct.is_not(None), TestAnswer.user_answer.is_not(None),
               TestAnswer.user_answer != "").order_by(TestAnswer.id))
    for at, uid, qid, ok, batch in rows:
        responses.append(Observation(at, uid, qid, ok, 3 if ok else 1, "exam", batch))
    for at, uid, batch, feedback in await db.execute(select(
            AdaptiveRun.submitted_at, AdaptiveRun.user_id, AdaptiveRun.id, AdaptiveRun.feedback
    ).where(AdaptiveRun.user_id.in_(learners), AdaptiveRun.mode != "paper",
            AdaptiveRun.submitted_at.is_not(None)).order_by(AdaptiveRun.id)):
        for row in feedback:
            responses.append(Observation(at, uid, row["id"], row["is_correct"],
                                         row["rating"], "adaptive", batch))
    reviews = select(ReviewEvent).where(ReviewEvent.user_id.in_(learners), ReviewEvent.question_id.is_not(None),
                                        ReviewEvent.correct.is_not(None)).order_by(ReviewEvent.id)
    if user:
        reviews = reviews.where(ReviewEvent.user_id == user.id)
    for e in await db.scalars(reviews):
        responses.append(Observation(e.reviewed_at, e.user_id, e.question_id, e.correct,
                                     3 if e.correct else 1, "review", e.id))
    return responses


async def _study_evidence(db, g, user, observations, org_id):
    """同一题组三题高度相关，只把完成的一组作为一次观测。复测另计。"""
    data = {}
    index = {rule["review_id"]: qid for qid, rule in g.revisions.items()}
    if not index:
        return data
    if user:
        studies = await db.scalars(_assignments(user).with_only_columns(RevisionStudy))
    else:
        studies = await db.scalars(select(RevisionStudy).where(RevisionStudy.user_id.in_(_learner_ids(org_id))))
    for s in studies:
        qid = index.get(s.review_id)
        if not qid:
            continue
        row = data.setdefault(s.review_id, dict(assigned=0, completed=0, passed=0, retested=0, retained=0,
                                                study_id=None, study_status=None))
        row["assigned"] += 1
        if user:
            row["study_id"] = s.id
            row["study_status"] = ("completed" if s.retest_at else "pending" if not s.due_at else
                                   "due" if s.due_at <= utcnow() else "waiting")
        for at, session, total, hits, source in [
            (s.initial_at, s.session_data, "completed", "passed", "diagnostic"),
            (s.retest_at, s.retest_data, "retested", "retained", "retest"),
        ]:
            if at and session and session.get("result"):
                ok = session["result"]["passed"]
                row[total] += 1
                row[hits] += int(ok)
                observations.append(Observation(at, s.user_id, qid, ok, 3 if ok else 1, source, s.id))
    return data


def _guess(question, source):
    if source == "diagnostic":
        return .125
    if source == "retest" or question.question_type == "true_false":
        return .5
    n = min(10, max(2, len(_normalize_options(question.options))))
    if question.question_type == "multi_choice":
        return 1 / max(2, 2 ** n - n - 1)
    return 1 / n


def _version(node):
    # 施行日按北京零点，实际批准更晚时以批准时间为准。
    def start(rule):
        first = datetime.combine(rule["effective_date"], time.min) - timedelta(hours=8)
        return max(rule["approved_at"] or first, first)
    last = max(node.rules, key=lambda r: (start(r), r["review_id"]), default=None)
    return (last["review_id"], start(last)) if last else (0, datetime.min)


def _trajectory(g, events, since, now):
    current = old = None
    n = 0
    batches = {}
    for e in events:
        qid = g.latest.get(e.qid, e.qid)
        guess = _guess(g.questions[qid], e.source)
        if e.qid != qid or e.at < since:
            old = bkt_update(.25 if old is None else old, e.correct, guess=guess)
            continue
        current = bkt_update(.25 if current is None else current, e.correct, guess=guess)
        n += 1
        # 同一份试卷里一个知识点可能有多道题。取最困难一次反馈调度，避免连乘稳定性。
        key = (e.at, e.source, e.batch)
        batches[key] = min(batches.get(key, 4), e.rating)
    state, last = None, None
    for (at, _, _), rating in batches.items():
        state = fsrs_update(state, rating, max(0, (at - last).days) if last else 0)
        last = at
    interval = state["interval_days"] if state else None
    due_at = last + timedelta(days=interval) if last else None
    return dict(samples=n, mastery=current, previous_mastery=old, interval_days=interval,
                stability=round(state["stability"], 4) if state else None, due_at=iso(due_at),
                due=int(bool(due_at and due_at <= now)),
                recall=retrievability(state["stability"], max(0, (now-last).days)) if state else None)


def _mean(rows):
    values = [v for v in rows if v is not None]
    return round(mean(values), 4) if values else None


def _transfer(rule, study, personal):
    fields = ("review_id", "policy_id", "title", "old_label", "new_label", "effective_date")
    if not personal:
        fields += ("question_id", "active_question_id")
    return {**{k: rule[k] for k in fields}, **(study or dict(
        assigned=0, completed=0, passed=0, retested=0, retained=0, study_id=None, study_status=None))}


def _describe(topic, nodes):
    for state, advice in (("due", "先做已到期的七日复测。"), ("pending", "先对照新旧条款，再完成修订补学。")):
        if any(r["study_status"] == state for r in topic["rules"]):
            return advice
    if topic["due"]:
        return "已到个性化复习时间，先不看解析尝试回忆。"
    for dep in topic["prerequisites"]:
        prerequisite = nodes[dep]
        if (prerequisite["mastery"] or 0) < .6:
            return f"建议先巩固先修知识点「{prerequisite['name']}」。"
    if topic["mastery"] is None:
        return "新版需要重新验证掌握情况。" if topic["version"] else "暂无答题证据，可先学习资料或做一次练习。"
    if topic["mastery"] < .6:
        return "建议复看关联资料，重点检查限制条件和例外。"
    return "按下次复习时间巩固，试着在不同情境下应用。"


def _score(g, observations, studies, uid):
    """纯计算在线程池内执行。题目先验和参考参数都按题版 ID 隔离。"""
    now = utcnow()
    observations.sort(key=lambda e: (e.at, e.source, e.batch))
    recent, history = set(), defaultdict(lambda: defaultdict(list))
    first = []
    for e in observations:
        if e.qid in g.topics and e.source in ("exam", "adaptive"):
            first.append((e.uid, e.qid, e.correct))
        if uid is not None and uid != e.uid:
            continue
        if e.at >= now - timedelta(days=30):
            recent.add(e.qid)
        for key in g.for_question(e.qid):
            history[key][e.uid].append(e)
    priors = {qid: _PRIOR.get(g.questions[qid].difficulty, 0.) for qid in g.topics}
    items, persons = fit_irt(first, priors)
    result = {}
    observed = set()
    for key, node in g.nodes.items():
        version, since = _version(node)
        rules = [_transfer(rule, studies.get(rule["review_id"]), uid is not None)
                 for rule in node.rules if uid is None or rule["review_id"] in studies]
        ids = [q for q in node.questions if q not in g.held and q not in g.reserved]
        materials = sorted(node.materials)
        base = dict(id=key, name=node.name, kind=node.kind, version=version,
                    prerequisites=node.prerequisites, question_count=len(ids),
                    articles=[g.materials[i] for i in materials], rules=rules)
        if uid is not None:
            track = _trajectory(g, history[key][uid], since, now)
            if node.kind == "rule":
                base["name"] = (f"{rules[0]['title']} · {rules[0]['new_label'] or rules[0]['old_label']}"
                                if rules else f"修订考点 {version}")
            result[key] = dict(**base, **track, mean_difficulty=_mean(items[i]["difficulty"] for i in ids),
                               calibrated_items=sum(items[i]["calibrated"] for i in ids))
        else:
            tracks = {i: _trajectory(g, events, since, now) for i, events in history[key].items()}
            seen = {i for i, t in tracks.items() if t["samples"]}
            observed.update(seen)
            rows = tracks.values()
            result[key] = dict(**base, revision=node.revision, learners=len(seen),
                mastery=_mean(t["mastery"] for t in rows), previous_mastery=_mean(t["previous_mastery"] for t in rows),
                samples=sum(t["samples"] for t in rows), due=sum(t["due"] for t in rows),
                question_ids=node.questions, content_ids=materials,
                mean_interval=_mean(t["interval_days"] for t in rows),
                mean_recall=_mean(t["recall"] for t in rows),
                ability=_mean(persons[i]["ability"] for i in seen
                              if i in persons and persons[i]["calibrated"]))
    if uid is not None:
        for item in result.values():
            item["advice"] = _describe(item, result)
    return items, persons.get(uid, {}), result, recent, len(observed)


@dataclass
class Profile:
    graph: Graph
    topics: dict
    items: dict
    person: dict
    recent: set
    observed: int
    learners: int

    def overview(self):
        return dict(topics=list(self.topics.values()), items=list(self.items.values()),
                    learners=self.learners, observed=self.observed,
                    due=sum(t["due"] for t in self.topics.values()),
                    calibrated_items=sum(t["calibrated"] for t in self.items.values()))


async def profile(db, user=None, *, org_id: OrgFilter = None):
    g = await graph(db, user)
    learners = await db.scalar(select(func.count()).select_from(_learner_ids(org_id).subquery()))
    evidence = await _responses(db, user, org_id)
    studies = await _study_evidence(db, g, user, evidence, org_id)
    items, person, topics, recent, observed = await asyncio.to_thread(
        _score, g, evidence, studies, user.id if user else None)
    for qid, item in items.items():
        q = g.questions[qid]
        item.update(id=qid, stem=q.stem or "", question_type=q.question_type.value,
                    topic_ids=g.topics[qid], held=qid in g.held, revised=qid in g.revisions)
    return Profile(g, topics, items, person, recent, observed, learners)
