"""Period facts shared by reports, statistics and NL analytics. Stored timestamps are UTC."""
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from math import ceil
from statistics import mean, pstdev

from sqlalchemy import select, or_
from app.models.learning_content import LearningContent as Content
from app.models.learning_record import LearningRecord as Record
from app.models.learning_task import LearningTask as Task, TaskContentItem as Item
from app.models.study_log import StudyLog
from app.models.question import Question, QuestionCategory
from app.models.test import Test
from app.models.test_result import TestAnswer as Answer, TestResult as Result
from app.models.review_item import ReviewEvent, ReviewItem
from app.core.exceptions import BadRequestException

BJ = timezone(timedelta(hours=8))
NAMES = dict(engagement="学习投入度", knowledge="知识掌握度", completion="任务完成度",
             exam_performance="考试表现力", consistency="学习持续性", overall_quality="综合素养")


def today():
    return datetime.now(BJ).date()


def local_day(dt):
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).astimezone(BJ).date()


def bounds(start, end):
    if start > end or end > today():
        raise BadRequestException("请选择截至今天的有效日期范围")
    return tuple(datetime.combine(d, datetime.min.time()) - timedelta(hours=8)
                 for d in (start, end + timedelta(days=1)))


def pct(a, b):
    return round(min(100, max(0, a * 100 / b)), 2) if b else None


def avg(seq):
    return round(mean(seq), 2) if seq else None


def scored_result():
    return (Result.status.in_(("submitted", "graded")), Result.submit_time.isnot(None),
            Result.total_score.isnot(None), Result.max_score > 0)


async def report_exam_counts(db, reports):
    """优先读取报告快照。旧报告只核对生成时已交卷且在该评估周期内的正式考试。"""
    counts = {}
    legacy = []
    for report in reports:
        evidence = report.evidence or {}
        if evidence.get("exam_count") is not None:
            counts[report.id] = evidence["exam_count"]
        elif report.user_id and report.evaluation_period_start and report.evaluation_period_end and report.created_at:
            legacy.append(report)
    if not legacy:
        return counts
    attempts = defaultdict(list)
    query = (select(Result.user_id, Result.test_id, Result.submit_time)
             .join(Test, Result.test_id == Test.id)
             .where(Test.test_type == "formal_exam", *scored_result(),
                    Result.user_id.in_({r.user_id for r in legacy}),
                    Result.submit_time <= max(r.created_at for r in legacy) + timedelta(seconds=1)))
    for uid, tid, submitted in await db.execute(query):
        attempts[uid].append((tid, submitted, local_day(submitted)))
    for report in legacy:
        # SQLite 的创建时间通常只精确到秒。
        cutoff = report.created_at
        if not cutoff.microsecond:
            cutoff = cutoff.replace(microsecond=999999)
        counts[report.id] = len({tid for tid, submitted, day in attempts[report.user_id]
                                 if submitted <= cutoff and report.evaluation_period_start <= day <= report.evaluation_period_end})
    return counts


def visible_dimensions(dims, count):
    if count == 0:
        return {name: score for name, score in dims.items() if name != NAMES["exam_performance"]}
    return dims


async def collect(db, people, start, end):
    """One batch of users. No joins between multiple one-to-many event tables."""
    if not people:
        return {}
    lo, hi = bounds(start, end)
    users = [p.id for p in people]
    buckets = defaultdict(lambda: defaultdict(list))

    async def gather(key, query, uid, dt=None):
        query = query.where(uid.in_(users))
        if dt is not None:
            query = query.where(dt >= lo, dt < hi)
        for row in await db.execute(query):
            buckets[row.user_id][key].append(row)

    await gather("heart", select(StudyLog.user_id, StudyLog.content_id, StudyLog.created_at,
                                 StudyLog.seconds, StudyLog.task_id).where(StudyLog.seconds > 0),
                 StudyLog.user_id, StudyLog.created_at)
    await gather("records", select(Record.user_id, Record.id, Record.content_id, Record.task_id,
                 Record.completed_at, Content.category_id, Content.title, Content.content_type)
                 .join(Content, Record.content_id == Content.id)
                 .where(or_(Record.completed_at < hi, Record.started_at < hi))
                 .order_by(Record.id), Record.user_id)
    await gather("results", select(Result.user_id, Result.id, Result.test_id, Test.test_type,
                 Test.title, Result.submit_time, Result.total_score, Result.max_score, Result.is_passed)
                 .join(Test, Result.test_id == Test.id).where(*scored_result())
                 .order_by(Result.submit_time, Result.id),
                 Result.user_id, Result.submit_time)
    await gather("answers", select(Result.user_id, Result.submit_time, Answer.question_id, Answer.result_id,
                 Answer.is_correct, QuestionCategory.name, Question.difficulty, Question.stem)
                 .select_from(Answer).join(Result, Result.id == Answer.result_id)
                 .join(Question, Answer.question_id == Question.id)
                 .outerjoin(QuestionCategory, Question.category_id == QuestionCategory.id)
                 .where(Answer.is_correct.isnot(None)).order_by(Result.submit_time, Answer.id),
                 Result.user_id, Result.submit_time)
    await gather("reviews", select(ReviewEvent).order_by(ReviewEvent.reviewed_at, ReviewEvent.id)
                 .with_only_columns(*ReviewEvent.__table__.c), ReviewEvent.user_id, ReviewEvent.reviewed_at)
    await gather("pending", select(ReviewItem.user_id, ReviewItem.id, ReviewItem.due_at)
                 .where(ReviewItem.status == "pending", ReviewItem.due_at < hi), ReviewItem.user_id)
    # For historical periods, recover due dates that were acted on after the cutoff.
    await gather("late", select(ReviewEvent.user_id, ReviewEvent.item_id, ReviewEvent.due_at)
                 .where(ReviewEvent.reviewed_at >= hi, ReviewEvent.due_at < hi), ReviewEvent.user_id)
    tasks = defaultdict(dict)
    for t in await db.execute(select(Task.org_id, Task.id, Task.title, Task.is_mandatory,
            Task.end_date, Task.start_date, Task.created_at, Item.content_id).select_from(Task)
            .join(Item, Task.id == Item.task_id).join(Content, Content.id == Item.content_id)
            .where(Task.org_id.in_({p.org_id for p in people if p.org_id}),
                   Task.status != "draft", Content.status == "published",
                   or_(Task.start_date <= end, Task.start_date.is_(None)),
                   or_(Task.end_date >= start, Task.end_date.is_(None))).order_by(Task.id)):
        if t.start_date or local_day(t.created_at) <= end:
            tasks[t.org_id].setdefault(t.id, (t, set()))[1].add(t.content_id)
    results = {}
    for p in people:
        created = getattr(p, "created_at", None)
        first = max(start, local_day(created)) if created else start
        bucket = buckets[p.id]
        if first > end:
            results[p.id] = summarize(defaultdict(list), {}, end, end)
            results[p.id]["days"] = 0
            continue
        if first > start:
            for key, field in (("heart", "created_at"), ("results", "submit_time"),
                               ("answers", "submit_time"), ("reviews", "reviewed_at")):
                bucket[key] = [row for row in bucket[key] if local_day(getattr(row, field)) >= first]
        assigned = {tid: pair for tid, pair in tasks[p.org_id].items()
                    if not pair[0].end_date or pair[0].end_date >= first}
        results[p.id] = summarize(bucket, assigned, first, end)
    return results


def duration(seconds):
    hours, rest = divmod(int(seconds), 3600)
    minutes, secs = divmod(rest, 60)
    return " ".join(f"{n} {unit}" for n, unit in ((hours, "小时"), (minutes, "分"), (secs, "秒")) if n) or "0 秒"


def summarize(b, tasks, start, end):
    days = (end - start).days + 1
    active, autonomous, done, fields = set(), set(), set(), set()
    seconds, task_dates, titles, articles = Counter(), defaultdict(dict), {}, {}
    records = []
    for h in b["heart"]:
        d = local_day(h.created_at)
        seconds[d, h.content_id] += min(20, h.seconds)
        if not h.task_id:
            autonomous.add((d, h.content_id))
        active.add(d)
    for r in b["records"]:
        titles[r.content_id] = r
        if r.completed_at and local_day(r.completed_at) <= end:
            d = local_day(r.completed_at)
            task_dates[r.task_id][r.content_id] = min(d, task_dates[r.task_id].get(r.content_id, d))
            if d >= start:
                active.add(d)
                done.add(r.content_id)
                if r.category_id:
                    fields.add(r.category_id)
                records.append(f"{d} 完成《{r.title}》")
    for (d, cid), n in sorted(seconds.items()):
        label = titles[cid].title if cid in titles else "学习内容"
        records.append(f"{d} 学习《{label}》 {duration(n)}")
    viewed = done | {cid for _, cid in seconds}
    for cid in sorted(viewed):
        if cid in titles and titles[cid].content_type == "article":
            articles[cid] = (titles[cid].title, cid in done)
    task_rows = []
    for tid, (t, required) in tasks.items():
        dates = task_dates[tid]
        finish = max(dates[c] for c in required) if required <= dates.keys() else None
        late = bool(t.end_date and (finish or end) > t.end_date)
        task_rows.append(dict(id=tid, title=t.title, must=t.is_mandatory, done=bool(finish),
                              percent=round(100*len(required & dates.keys())/len(required)), late=late, due=str(t.end_date or ""), timed=bool(t.end_date and (finish or end > t.end_date))))
        records.append(f"任务 {t.title} · {finish or '未完成'}{'（逾期）' if late else ''}")
    practice, exams, passed, result_types = [], [], [], {}
    best = {}
    flags = defaultdict(list)
    for r in b["results"]:
        if r.test_type == "formal_exam":
            if r.is_passed is not None:
                flags[r.test_id].append(r.is_passed)
            if r.test_id not in best or r.total_score/r.max_score > best[r.test_id].total_score/best[r.test_id].max_score:
                best[r.test_id] = r
    for r in b["results"]:
        formal = r.test_type == "formal_exam"
        if formal and best[r.test_id].id != r.id:
            continue
        if formal and flags[r.test_id]:
            passed.append(any(flags[r.test_id]))
        score = pct(float(r.total_score), float(r.max_score))
        (exams if formal else practice).append(score)
        result_types[r.id] = formal
        records.append(f"{local_day(r.submit_time)} {'考试' if formal else '练习'} {r.title} · {score} 分")
    application = []
    wrong, groups, questions, seen = Counter(), defaultdict(list), {}, set()
    for a in b["answers"]:
        if a.result_id not in result_types:
            continue
        formal = result_types[a.result_id]
        if (formal, a.question_id) in seen:
            continue
        seen.add((formal, a.question_id))
        if not a.is_correct:
            wrong[a.name or "未分类"] += 1
        if not formal:
            questions[a.question_id] = (a.stem, a.is_correct)
            if a.difficulty == 'hard':
                application.append(a.is_correct)
            if a.name:
                groups[a.name].append(a.is_correct)
    quiz, variants, fixes, mastered, punctual = {}, {}, {}, set(), []
    for r in b["reviews"]:
        d = local_day(r.reviewed_at)
        active.add(d)
        punctual.append(d <= local_day(r.due_at))
        if r.mastered:
            mastered.add(r.item_id)
        label = "复习卡"
        if r.question_id is not None and r.correct is not None:
            variant = r.question_id != r.source_id
            (variants if variant else quiz).setdefault(r.question_id, r.correct)
            if not variant:
                fixes[r.source_id] = r.correct
            label = ("变式题" if variant else "原题微测") + " " + ("正确" if r.correct else "错误")
        records.append(f"{d} {label} · 应复习 {local_day(r.due_at)}")
    pending = {r.id: local_day(r.due_at) for r in b["pending"]}
    pending.update({r.item_id: local_day(r.due_at) for r in b["late"]})
    overdue = [d for d in pending.values() if d < end]
    punctual.extend(False for d in overdue if d >= start)
    for rid, d in sorted(pending.items()):
        if d < end:
            records.append(f"复习项 · {d} 到期未完成")
    ordered = sorted((d - start).days for d in active)
    gaps = [right - left - 1 for left, right in zip([-1] + ordered, ordered + [days])]
    streak = run = 0
    for i, d in enumerate(ordered):
        run = run + 1 if i and d == ordered[i-1] + 1 else 1
        streak = max(streak, run)
    weeks = len({d // 7 for d in ordered})
    achieved = sum(len(v) >= 3 and mean(v) >= .8 for v in groups.values())
    attempted = sum(len(v) >= 3 for v in groups.values())
    return dict(days=days, seconds=sum(seconds.values()), active=len(active), sessions=len(autonomous),
                completed=len(done), records=len(viewed), completion_rate=pct(len(done), len(viewed)),
                fields=len(fields), streak=streak, weeks=weeks, gap=max(gaps), tasks=task_rows,
                practice_count=len(practice), practice_average=avg(practice), exam_count=len(exams),
                exam_average=avg(exams), exams=exams, passes=sum(passed), graded=len(passed),
                questions=questions, application=application, correct=sum(ok for _, ok in questions.values()),
                mastered_count=len(mastered), achieved=achieved, attempted=attempted,
                topics=len(groups), overdue=len(overdue), articles=articles,
                quiz=list(quiz.values()), variants=list(variants.values()), fixes=list(fixes.values()),
                punctual=punctual, sources=sorted(records),
                weak=[dict(category=k, wrong_count=v) for k, v in wrong.most_common(5)])

def evaluate(m, weights):
    if set(weights) != set(NAMES) or sum(weights.values()) != 100 or any(
            type(v) is not int or not 0 <= v <= 100 for v in weights.values()):
        raise BadRequestException("请检查六维评分权重，合计须为100%")
    details, dims = [], {}
    days = m["days"]
    weeks = ceil(days / 7)
    tasks = m["tasks"]
    exams = m["exams"]

    def ratio(label, k, a, b):
        return label, k, pct(a, b), f"{a}/{b}" if b else "暂无数据"

    def rate(label, k, values):
        return ratio(label, k, sum(values), len(values))

    def dimension(key, n, minimum, tip, *metrics):
        name = NAMES[key]
        valid = [(w, v) for _, w, v, _ in metrics if v is not None]
        if not n and key in ("engagement", "consistency") and not (key == "consistency" and m["punctual"]):
            metrics = [(label, w, None, "暂无数据") for label, w, _, _ in metrics]
            valid = []
        divisor = sum(w for w, _ in valid)
        value = round(sum(w*v for w, v in valid) / divisor) if divisor else None
        dims[name] = value
        details.append(dict(name=name, score=value, weight=weights[key], count=n,
            status="暂无数据" if value is None else "样本不足" if n < minimum else "可评估",
            formula=" + ".join(f"{label}×{w}" for label, w, _, _ in metrics) + f"（有效系数和 {divisor}）",
            metrics=[f"{label}：{actual}" + (f" → {round(v, 2)}分" if v is not None else "")
                     for label, _, v, actual in metrics], advice=tip))

    dimension("engagement", m["active"], 3, "安排固定学习时间，完成阅读或视频后再切换内容。",
              ratio("有效秒数", 40, m["seconds"], 600*days),
              ratio("完成内容", 25, m["completed"], days),
              ratio("主动学习（按日及内容去重）", 15, m["sessions"], days),
              ratio("活跃天数", 20, m["active"], days))
    dimension("knowledge", len(m["questions"])+len(m["quiz"]), 5, "先独立答题，再复习错题并完成原题微测。",
              ratio("练习首答正确", 40, m["correct"], len(m["questions"])),
              rate("错题末次纠正", 25, m["fixes"]), rate("原题微测首答", 20, m["quiz"]),
              ratio("掌握分类（至少3题且正确率≥80%）", 15, m["achieved"], m["attempted"]))
    dimension("completion", len(tasks), 3, "先完成即将截止的必修任务，再补交逾期任务。",
              rate("全部完成", 40, [t["done"] for t in tasks]),
              rate("必修完成", 30, [t["done"] for t in tasks if t["must"]]),
              rate("按时完成", 20, [t["done"] and not t["late"] for t in tasks if t["timed"]]),
              rate("到期未逾期", 10, [not t["late"] for t in tasks if t["timed"]]))
    diff = exams[-1]-exams[0] if len(exams)>1 else None
    sd = pstdev(exams) if len(exams)>1 else None
    dimension("exam_performance", len(exams), 3, "复盘正式考试失分点，进行限时训练。",
              ("百分制均分", 50, m["exam_average"], str(m["exam_average"]) if exams else "暂无数据"),
              ratio("通过", 25, m["passes"], m["graded"]),
              ("进步（50+末次−首次）", 15, pct(50+diff, 100) if diff is not None else None,
               f"{diff:+.2f}" if diff is not None else "暂无数据"),
              ("稳定（100−2σ）", 10, pct(100-2*sd, 100) if sd is not None else None,
               f"σ={sd:.2f}" if sd is not None else "暂无数据"))
    dimension("consistency", m["active"], 3, "分散到每周多天学习，按到期日完成间隔复习。",
              ratio("最长连续天数", 30, m["streak"], min(days, 7)),
              ratio("活跃周（每7天）", 25, m["weeks"], weeks),
              ratio("周期减最长空档", 25, days-m["gap"], days),
              rate("复习按时", 20, m["punctual"]))
    dimension("overall_quality", m["fields"]+m["topics"]+len(m["variants"])+len(m["application"]), 3,
              "拓展新领域，用变式和高难度题检验迁移能力。",
              ratio("练习领域", 25, m["topics"], 5 if m["topics"] else 0),
              ratio("已完成内容分类", 25, m["fields"], 5 if m["fields"] else 0),
              rate("变式首答", 25, m["variants"]), rate("应用（高难练习首答）", 25, m["application"]))
    denominator = sum(d["weight"] for d in details if d["score"] is not None)
    for d in details:
        d["effective_weight"] = round(100*d["weight"]/denominator, 2) if denominator and d["score"] is not None else 0
        d["contribution"] = round(d["score"]*d["weight"]/denominator, 2) if denominator and d["score"] is not None else None
    score = round(sum(d["score"]*d["weight"] for d in details if d["score"] is not None)/denominator, 1) if denominator else None
    grade = ("暂无数据" if score is None else "优秀" if score >= 90 else "良好" if score >= 80
             else "合格" if score >= 60 else "待提升")
    evidence = {k: m[k] for k in ("seconds", "completed", "records", "completion_rate", "practice_count",
        "practice_average", "exam_count", "exam_average", "weak", "mastered_count", "sources", "active", "overdue")}
    evidence.update(version=2, eligible_days=days, weights=weights, details=details, denominator=denominator, grade=grade,
                    scored_dimensions=sum(d["score"] is not None and d["weight"] > 0 for d in details),
                    sufficiency="暂无有效数据" if not denominator else "样本不足" if any(
                        d["weight"] and d["status"] == "样本不足" for d in details)
                        else "数据较少" if denominator < 100 else "数据充分",
                    rule="各指标限0–100分，系数加权后除以有效系数和。缺项不计，综合分按有效权重折算。")
    return score, dims, evidence


async def report_dimensions(db, reports, resolve):
    """旧存档按生成时点、北京时间周期核验答题依据，绝不覆写原报告。"""
    counts = await report_exam_counts(db, reports)
    legacy = [r for r in reports if not (r.evidence or {}).get("details")]
    answers = defaultdict(list)
    if legacy:
        ids = {r.user_id for r in legacy}
        for uid, submitted in await db.execute(select(Result.user_id, Result.submit_time)
                .join(Test, Test.id == Result.test_id).join(Answer, Answer.result_id == Result.id)
                .where(Result.user_id.in_(ids), Test.test_type == "practice", *scored_result(),
                       Answer.is_correct.isnot(None)).distinct()):
            answers[uid].append(submitted)
        for uid, submitted in await db.execute(select(ReviewEvent.user_id, ReviewEvent.reviewed_at)
                .where(ReviewEvent.user_id.in_(ids), ReviewEvent.question_id == ReviewEvent.source_id,
                       ReviewEvent.correct.isnot(None))):
            answers[uid].append(submitted)
    by_id = {}
    for r in reports:
        dims = visible_dimensions(resolve(r), counts.get(r.id, 0))
        details = (r.evidence or {}).get("details")
        if details:
            for d in details:
                if d.get("score") is None and d["name"] in dims:
                    dims[d["name"]] = None
        else:
            cutoff = r.created_at
            if cutoff and not cutoff.microsecond:
                cutoff = cutoff.replace(microsecond=999999)
            if not (cutoff and r.evaluation_period_start and r.evaluation_period_end and any(
                    t <= cutoff and r.evaluation_period_start <= local_day(t) <= r.evaluation_period_end
                    for t in answers[r.user_id])):
                dims["知识掌握度"] = None
            # 旧版无法还原当时任务分配、学习天数与领域覆盖，不用占位零分推断能力。
            for name in ("任务完成度", "综合素养", "学习持续性", "学习投入度"):
                if dims.get(name) == 0 and not r.evidence:
                    dims[name] = None
        by_id[r.id] = dims
    return by_id, counts


def report_narrative(row):
    if not (row.evidence or {}).get("details"):
        return dict(comments="历史报告未保存完整评分依据。综合分为当时存档，缺少依据的维度不作评价。",
                    suggestions=["可生成新报告，查看本期评分依据。"], weak_areas=[])
    return dict(comments=row.comments or "", suggestions=row.suggestions or [], weak_areas=row.weak_areas or [])
