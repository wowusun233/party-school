"""教学周报的只读事实。数据库时间为 UTC，周界和任务日期按北京时间。

任务没有历史分配名单或截止日快照。两期均按当前授权、直属名单和任务设置回算，
只纳入当时已创建账号且任务与该期相交的人次，无法还原历史转组。
"""
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import case, func, or_, select, union

from app.models import (
    AdaptiveRun, LearningContent as Content, LearningRecord as Record, LearningTask as Task,
    Organization, ReviewEvent, StudyLog, TaskContentItem as Item, Test, TestAnswer as Answer,
    TestResult as Result, User,
)
from app.schemas.question import _normalize_options
from app.services.knowledge_graph import graph, reserved_ids
from app.services.learning_metrics import BJ, local_day, scored_result
from app.services.org_scope import org_match, resolve_org_filter

WEEK = timedelta(days=7)
MIN_PARTICIPANTS = 5
MIN_COVERAGE_PERCENT = 30
MIN_EVIDENCE_COUNT = 3


def _iso(utc):
    return utc.replace(tzinfo=timezone.utc).astimezone(BJ).isoformat()


async def _scope(db, user, org_id):
    if getattr(user, "status", "active") != "active":
        raise HTTPException(403, "账号不可用")
    allowed = await resolve_org_filter(db, user)
    if org_id is not None and allowed is not None and org_id not in allowed:
        raise HTTPException(403, "只能查看本组织及下级组织的数据")
    names = dict((await db.execute(select(Organization.id, Organization.name)
                 .where(org_match(Organization.id, allowed))
                 .order_by(Organization.sort_order, Organization.id))).all())
    if org_id is not None:
        if org_id not in names:
            raise HTTPException(404, "组织不存在")
        return org_id, names, f"{names[org_id]}（直属）"
    label = "全校" if allowed is None else f"{names[user.org_id]}及下级组织"
    return allowed, names, label


def _task_members(task, people, start, end):
    """本期与上期用同一规则。已关闭任务最迟在其最后更新时间停止分配。"""
    last = min(task.updated_at, end) if task.status == "closed" else end
    last_day = min(local_day(last), task.end_date) if task.end_date else local_day(last)
    first_day = max(local_day(start), local_day(task.created_at), task.start_date or local_day(start))
    if first_day > last_day or task.created_at > last or last < start:
        return set()
    return {p.id for p in people if p.created_at <= last and local_day(p.created_at) <= last_day}


async def _tasks(db, scope, names, people, start, end):
    """按整项任务统计。学习记录必须同时匹配学员、任务和内容，不能用自学抵扣。"""
    by_org = defaultdict(list)
    for p in people:
        by_org[p.org_id].append(p)
    since = end - WEEK
    filters = (
        org_match(Task.org_id, scope), Task.org_id.is_not(None), Task.is_mandatory.is_(True), Task.status != "draft",
        Task.created_at <= end, or_(Task.start_date.is_(None), Task.start_date <= local_day(end)),
        or_(Task.end_date.is_(None), Task.end_date >= local_day(start - WEEK)),
        or_(Task.status == "active", Task.updated_at >= start - WEEK),
    )
    tasks, required = {}, defaultdict(dict)
    for task, cid, published in await db.execute(
        select(Task, Content.id, Content.published_at).outerjoin(Item, Item.task_id == Task.id)
        .outerjoin(Content, (Content.id == Item.content_id) & (Content.status == "published") &
                   or_(Content.published_at.is_(None), Content.published_at <= end))
        .where(*filters)
    ):
        tasks[task.id] = task
        if cid is not None:
            required[task.id][cid] = published

    finished = defaultdict(dict)
    if required:
        rows = await db.execute(select(Record.task_id, Record.user_id, Record.content_id, Record.completed_at)
            .join(Task, Task.id == Record.task_id).join(User, User.id == Record.user_id)
            .where(*filters, User.org_id == Task.org_id, User.status == "active", User.role == "member",
                   Record.status == "completed", Record.completed_at <= end))
        for tid, uid, cid, at in rows:
            finished[tid, uid][cid] = at

    done = total = previous_done = previous_total = 0
    changed = False
    items = []
    for tid, task in tasks.items():
        members = by_org[task.org_id]
        # 清空材料后两期都不能计人次。保留近期编辑提示，不推测原有的材料和完成情况。
        if not required[tid]:
            if since < task.updated_at <= end and _task_members(task, members, start - WEEK, since):
                changed = True
            continue
        current = _task_members(task, members, start, end)
        completed = {uid for uid in current if required[tid].keys() <= finished.get((tid, uid), {}).keys()}
        earlier = {cid for cid, ts in required[tid].items() if not ts or ts <= since}
        previous = _task_members(task, members, start - WEEK, since) if earlier else set()
        previous_total += len(previous)
        for uid in previous:
            times = finished.get((tid, uid), {})
            previous_done += all(cid in times and times[cid] <= since for cid in earlier)
        changed |= current != previous or bool(current and (
            since < task.updated_at <= end or earlier != required[tid].keys()))
        if current:
            done += len(completed)
            total += len(current)
            items.append(dict(id=tid, title=task.title, org_id=task.org_id,
                              org_name=names.get(task.org_id, "未分组"), done=len(completed),
                              total=len(current), due_date=task.end_date.isoformat() if task.end_date else None))

    items.sort(key=lambda i: (i["done"] - i["total"], i["due_date"] or "9999", i["id"]))
    return dict(done=done, total=total, previous_done=previous_done, previous_total=previous_total,
                changed=changed, items=items)


async def _learning(db, population, start, end):
    """按人分别汇总计时和完成，避免一篇材料的多次心跳和多项任务相互放大。"""
    # 近七天覆盖本周，保留上周末的活跃学员，但只把周一以来的数值计入本周。
    since = end - WEEK
    timed = StudyLog.created_at >= start
    durations = (select(StudyLog.user_id,
                        func.sum(case((timed, StudyLog.seconds), else_=0)),
                        func.sum(case((timed & StudyLog.task_id.is_(None), StudyLog.seconds), else_=0)))
                 .where(StudyLog.user_id.in_(population), StudyLog.seconds > 0,
                        StudyLog.created_at.between(since, end))
                 .group_by(StudyLog.user_id))
    finished = Record.completed_at >= start
    completions = (select(Record.user_id,
                          func.count(case((finished, Record.content_id)).distinct()),
                          func.count(case((finished & Record.task_id.is_(None), Record.content_id)).distinct()))
                   .where(Record.user_id.in_(population), Record.status == "completed",
                          Record.completed_at.between(since, end))
                   .group_by(Record.user_id))

    recent, participants, independent = set(), set(), set()
    totals = dict(duration_seconds=0, completed=0)
    self_study = totals.copy()
    for metric, query in (("duration_seconds", durations), ("completed", completions)):
        for uid, value, self_value in await db.execute(query):
            recent.add(uid)
            if value:
                participants.add(uid)
                totals[metric] += int(value)
            if self_value:
                independent.add(uid)
                self_study[metric] += int(self_value)
    return dict(**totals, participants=len(participants),
                self_study=dict(**self_study, participants=len(independent))), recent


async def _inactive(db, population, people, names, recent, since, end):
    """账号满七天即可观察，复习及有效作答也算活跃，单独登录不计入。"""
    members = population.cte("week_members")

    def activity(model, ts, *conditions):
        return select(model.user_id).where(model.user_id.in_(select(members.c.id)), ts >= since,
                                           ts <= end, *conditions)

    eligible = {p.id for p in people if p.created_at <= since}
    idle = eligible - recent
    if idle:
        idle.difference_update(await db.scalars(union(
            activity(ReviewEvent, ReviewEvent.reviewed_at),
            activity(Result, Result.submit_time, *scored_result()),
            activity(AdaptiveRun, AdaptiveRun.submitted_at, AdaptiveRun.mode != "paper"),
        )))
    items = [dict(id=p.id, name=p.real_name, org_id=p.org_id, org_name=names.get(p.org_id, "未分组"))
             for p in people if p.id in idle]
    return dict(since=_iso(since), eligible=len(eligible), count=len(items), items=items)


def coverage_limited(participants: int, members: int) -> bool:
    """周报与复查共用覆盖门槛，人数少或覆盖低时仅展示参与情况。"""
    return participants < MIN_PARTICIPANTS or participants * 100 < members * MIN_COVERAGE_PERCENT


def _wrong_choice(question, answers):
    # 只显示题库中真实存在的选项，不能把学员提交的任意文本当成选项。
    options = {str(o["key"]): str(o["text"]) for o in _normalize_options(question.options)
               if "key" in o and "text" in o}
    frequencies = Counter()
    for row in answers:
        if row.is_correct:
            continue
        value = row.user_answer.strip()
        if value in options:
            keys = [value]
        elif question.question_type == "multi_choice":
            keys = [s.strip() for s in value.replace("，", ",").split(",")]
            if len(keys) == 1:
                keys = list(value)
        elif question.question_type == "true_false" and value in ("正确", "错误"):
            frequencies[value] += 1
            continue
        else:
            continue
        if keys and all(k in options for k in keys):
            frequencies["、".join(f"{k} {options[k]}" for k in sorted(set(keys)))] += 1
    if frequencies:
        option, count = frequencies.most_common(1)[0]
        if count >= MIN_EVIDENCE_COUNT:
            return option, count
    return None, 0


async def _practice(db, user, population, members, start, end):
    # 同期每人每个原题版的首个非空、可判分答案，绝不以最高分或最后一次覆盖。
    ranked = (select(Result.user_id, Answer.question_id, Answer.is_correct, Answer.user_answer,
                     func.row_number().over(partition_by=(Result.user_id, Answer.question_id),
                        order_by=(Result.submit_time, Result.id, Answer.id)).label("position"))
              .select_from(Answer).join(Result, Answer.result_id == Result.id)
              .join(Test, Test.id == Result.test_id)
              .where(Test.test_type == "practice", *scored_result(), Result.user_id.in_(population),
                     Result.submit_time >= start, Result.submit_time <= end,
                     Answer.question_id.is_not(None), Answer.is_correct.is_not(None),
                     func.trim(Answer.user_answer) != "").subquery())
    by_question = defaultdict(list)
    for row in await db.execute(select(ranked).where(ranked.c.position == 1)
                                .order_by(ranked.c.question_id, ranked.c.user_id)):
        by_question[row.question_id].append(row)
    if not by_question:
        return dict(participants=0, attempts=0, correct=None, limited=True, topics=[])

    # 书记按学员侧图谱过滤未授权教材、教材绑定的知识点和待审题。
    secretary = user.role == "branch_secretary"
    g = await graph(db, user if secretary else None)
    reserved = g.reserved if secretary else await reserved_ids(db)
    participants, attempts, correct = set(), 0, 0
    by_topic, topic_users = defaultdict(list), defaultdict(set)
    for qid, rows in by_question.items():
        # 归档旧题不得通过 g.for_question() 追溯到新题后混入现行题版首答。
        if qid not in g.topics or qid in g.held or qid in reserved:
            continue
        q = g.questions[qid]
        choice, count = _wrong_choice(q, rows)
        hits = sum(r.is_correct for r in rows)
        evidence = dict(id=qid, stem=q.stem or "", version=str(qid),
                        difficulty=getattr(q.difficulty, "value", q.difficulty),
                        wrong_option=choice, wrong_count=count, attempts=len(rows),
                        correct=hits, analysis=q.analysis)
        uids = {r.user_id for r in rows}
        participants.update(uids)
        attempts += len(rows)
        correct += hits
        # 同题可以归属多个知识点，但在总体中始终只计一次。
        for key in g.topics[qid]:
            by_topic[key].append(evidence)
            topic_users[key].update(uids)

    topics = []
    for key, questions in by_topic.items():
        node = g.nodes[key]
        count = len(topic_users[key])
        limited = coverage_limited(count, members)
        material_ids = node.materials | {r["content_id"] for r in node.rules}
        materials = [dict(id=i, title=g.materials[i]["title"]) for i in sorted(material_ids & g.materials.keys())]
        # 覆盖不足时仅描述参与情况。即使整体覆盖足够，也不暴露个别人的原题和选择。
        visible = [] if limited else [q for q in questions if q["attempts"] >= MIN_EVIDENCE_COUNT]
        visible.sort(key=lambda q: (q["correct"] - q["attempts"], q["id"]))
        topics.append(dict(id=key, name=node.name, participants=count, limited=limited,
                           attempts=sum(q["attempts"] for q in questions),
                           correct=None if limited else sum(q["correct"] for q in questions),
                           questions=visible, materials=[] if limited else materials))
    topics.sort(key=lambda t: (t["limited"], -t["participants"] if t["limited"]
                               else t["correct"] - t["attempts"], t["id"]))
    limited = coverage_limited(len(participants), members)
    return dict(participants=len(participants), attempts=attempts, correct=None if limited else correct,
                limited=limited, topics=topics)


async def build_report(db, user, org_id=None, *, as_of=None) -> dict:
    """当前自然周到查询时刻，同上周相同时刻比较。无时区参数按 UTC 解释。"""
    scope, names, label = await _scope(db, user, org_id)
    end = as_of or datetime.now(timezone.utc)
    if end.tzinfo is not None:
        end = end.astimezone(timezone.utc).replace(tzinfo=None)
    day = local_day(end)
    monday = day - timedelta(days=day.weekday())
    start = datetime.combine(monday, datetime.min.time(), BJ).astimezone(timezone.utc).replace(tzinfo=None)

    # 与组织草稿发布页面的人数一致，只看在用普通学员。
    population = select(User.id).where(
        User.status == "active", User.role == "member", User.created_at <= end, org_match(User.org_id, scope))
    people = (await db.execute(population.add_columns(User.org_id, User.real_name, User.created_at)
                               .order_by(User.org_id, User.id))).all()
    tasks = await _tasks(db, scope, names, people, start, end)
    learning, recent = await _learning(db, population, start, end)
    inactivity = await _inactive(db, population, people, names, recent, end - WEEK, end)
    practice = await _practice(db, user, population, len(people), start, end)
    return dict(week_key=monday.isoformat(), start=_iso(start), end=_iso(end),
                previous_start=_iso(start - WEEK), previous_end=_iso(end - WEEK), as_of=_iso(end),
                org_id=org_id, scope_name=label, organizations=[dict(id=i, name=n) for i, n in names.items()],
                members=len(people), learning=learning, tasks=tasks, inactivity=inactivity, practice=practice)
