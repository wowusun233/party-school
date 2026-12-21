"""当前登录学员的结构化查询。仅把检索到的证据用于相应问题。"""
import re
from collections import Counter, defaultdict
from datetime import timedelta
from sqlalchemy import select

from app.models.ai_log import AiEvaluationLog as Log
from app.models.question import Question, QuestionCategory
from app.models.review_item import ReviewItem
from app.models.study_log import StudyLog
from app.models.test import Test
from app.models.test_result import TestResult as Result, TestAnswer as Answer
from app.services import record_service, review_service, task_service
from app.services.learning_metrics import NAMES, bounds, local_day, today, scored_result, report_dimensions
from app.services.participation import organization_stats, exam_summary
from app.services.record_service import duration_text, remaining_text
from app.services.recommendation_engine import recommend
from app.schemas.common import PaginationParams


def button(label, path, **params):
    return dict(label=label, path="/" + path + "/index", params=params)


PRACTICE = button("开始自主练习", "subpkg-exam/test-taking", mode="practice")
WRONG = button("查看错题本", "subpkg-learning/review", tab="quiz")
RECORDS = button("查看学习记录", "subpkg-learning/records")
REPORT = button("查看评估报告", "subpkg-ai/evaluation")
REVIEW = button("开始今日复习", "subpkg-learning/review")
LEARN = dict(label="查看学习任务", path="/pages/learning/learning")


def intent(q, context):
    def has(pattern):
        return re.search(pattern, q)
    if has("党章|党规|党史|党纪|党组织") and not has("我|学了|薄弱|推荐|资料|记录|成绩|评估|任务进度"):
        return None
    if has("我是谁|我的名字|我的姓名|我属于|我在哪个|我的组织|个人信息") and not has("多少|人数|排名"):
        return "profile"
    if has("为什么.*推荐|为何.*推荐|推荐.*(理由|原因)"):
        return "why"
    if not has("学习计划(怎么写|模板|范文)|学习任务(怎么发布|如何布置)") and has(
        "今天.*(怎么学|学什么|学点|任务安排|学.*安排|该干什么)|先学什么|安排.*学|学习计划|学习规划|学习安排|"
        "规划.*学|分钟.*(计划|学习)|半小时.*学|(?:根据|结合).*(?:任务|进度|记录).*(?:计划|安排)|安排.*计划|(?:七天|7天|一周).{0,4}计划"
    ):
        return "plan"
    if has("推荐|找.*资料|来.*篇") and has("文章|篇|视频|学习|资料|课程|内容|薄弱|评估"):
        return "materials"
    if has("任务完成度|评估报告"):
        return "report"
    if has("学习任务|必修任务|选修任务|待完成任务|我的.*任务|任务.*(截止|逾期|进度|补学|完成)|逾期.*补学"):
        return "tasks"
    if has("组织|支部|班级") and has("几人|人数|多少人|多少名|成员数|多少位"):
        return "organization"
    if has("排名|排行榜|排第|第[一二三四五六七八九十0-9]+名|积分"):
        return "rank"
    if has("评估|综合分|提升哪些|哪些.*提升|需要提升|改进方向|需要改进|维度|评分依据|得分变化") or any(k in q for k in NAMES.values()):
        return "report"
    if has("哪里.*(不|差)|薄弱|弱项|短板|掌握.*(不|差)|错题|错得多|常错|哪些知识.*不好|失分"):
        return "weak"
    if has("复习|到期") and not has("如何复习党|复习.*知识点"):
        return "review"
    if has("任务|必修|选修|补学|哪些.*没.*完成"):
        return "tasks"
    if has("练习|刷题|正确率|做过.*题"):
        return "practice"
    if has("考试|考了|成绩|平均分|通过率|考过"):
        return "exam"
    if has("学习时长|学了|学习记录|学习进度|读到|学多久|学多长"):
        return "study"
    if has("为什么|怎么提高|怎么办|这么低|怎么提升") and re.search("评估|维度|综合分", context):
        return "report"
    return None


async def task_list(db, user, *, include_completed=False):
    if not user.org_id:
        return []
    tasks = []
    page = 1
    while True:
        batch = await task_service.get_user_tasks(db, user.org_id, user.id, PaginationParams(page=page, page_size=100))
        tasks.extend(batch["items"])
        if not batch["items"] or page >= batch["total_pages"]:
            break
        page += 1
    return sorted((t for t in tasks if include_completed or t["task_state"]["code"] != "completed"),
                  key=lambda t: (not t["task_state"]["can_study"], not t["is_mandatory"],
                                 priority(t["task_state"]), t["end_date"] or today()+timedelta(days=99999)))


def priority(state):
    return {"today": 0, "soon": 0, "overdue": 1, "active": 3}.get((state or {}).get("code"), 5)


async def explain(db, user, q, context, resolve, report_id=None):
    query = select(Log).where(Log.user_id == user.id)
    if report_id:
        target = await db.scalar(query.where(Log.id == report_id))
        if not target:
            return "未找到这份评估报告。", [REPORT]
        query = query.where((Log.created_at < target.created_at) |
                            ((Log.created_at == target.created_at) & (Log.id <= target.id)))
    logs = (await db.scalars(query.order_by(Log.created_at.desc(), Log.id.desc()).limit(2))).all()
    if not logs:
        return "暂未生成报告。生成后可以查看评分依据和改进建议。", [REPORT]
    log = logs[0]
    ev = log.evidence or {}
    checked, _ = await report_dimensions(db, logs, resolve)
    dims = {k:v for k,v in checked[log.id].items() if k in NAMES.values() and type(v) in (int,float)}
    score = log.composite_score
    lines = [f"评估周期 {log.evaluation_period_start} 至 {log.evaluation_period_end}" if log.evaluation_period_start else "最近一次评估"]
    if score is None:
        lines.append("暂无综合分。")
    else:
        lines.append(f"综合分 {float(score):g} 分。")
        if (len(logs)>1 and logs[1].composite_score is not None
                and all(r.evaluation_period_start and r.evaluation_period_end for r in logs)
                and log.evaluation_period_end - log.evaluation_period_start ==
                    logs[1].evaluation_period_end - logs[1].evaluation_period_start):
            lines.append(f"较上次 {float(score)-float(logs[1].composite_score):+.1f} 分，比较时请留意统计周期和权重。")
    details = {d["name"]:d for d in ev.get("details", [])}
    if details:
        weighted = [d for d in details.values() if d["name"] in dims and d["weight"]]
        lines.append(f"共 {len(weighted)} 个维度计分，有效权重合计 {ev['denominator']}%。缺项不计分。")
        if weighted and re.search("为什么|综合分|评分|怎么算|依据|权重|贡献", q):
            lines.append("各项折算贡献（分）：" + "、".join(f"{d['name']} {d['contribution']}（配置 {d['weight']}%，实际 {100*d['weight']/ev['denominator']:.2f}%）" for d in weighted))
    else:
        lines.append("历史报告未保存完整权重和指标，无法还原当时的计算过程。")
    # Keep the table readable in plain-text history, clipboard and older clients.
    rows = ["评估维度｜得分｜实际权重"]
    for name in NAMES.values():
        if name not in details and name not in checked[log.id]:
            continue
        value = f"{dims[name]:g}" if name in dims else "暂无"
        weight = details.get(name, {}).get("effective_weight")
        share = f"{weight:g}%" if name in dims and weight is not None else "—"
        rows.append(f"{name}｜{value}｜{share}")
    if len(rows) > 1:
        lines.append("\n".join(rows))
    named = next((name for name in NAMES.values() if name in q), None)
    if not named and "这个维度" in q:
        mentions = re.findall("关注「([^」]+)」", context)
        named = mentions[-1] if mentions else None
    if named and named not in dims:
        return "\n".join(lines+[f"{named}暂缺有效数据，不作高低判断。"]), [REPORT]
    eligible = [k for k in dims if not details or details.get(k, {}).get("weight")]
    if not named and not eligible:
        return "\n".join(lines+["当前没有可用于分析的计分维度。"]), [REPORT, RECORDS]
    key = named or min(eligible, key=dims.get)
    focus = [key]
    if not named and re.search("两点|两项|两个|2点|2项|2个", q):
        focus = sorted(eligible, key=dims.get)[:2]
    for i, item in enumerate(focus):
        detail = details.get(item)
        label = "其次是" if i else "可以先关注"
        lines.append(f"{label}「{item}」，本期 {dims[item]} 分。")
        if detail:
            if detail["status"] == "样本不足":
                lines.append("本项样本不足，暂不判断长期表现。")
            lines.extend(v for v in detail["metrics"] if "暂无数据" not in v)
            lines.append(detail["advice"])
    if re.search("报告|评语|解读", q) and details:
        lines.append(log.comments or "")
    return "\n".join(lines), [PRACTICE if key in ("知识掌握度","考试表现力") else LEARN, REPORT]


async def answers(db, uid, practice=False):
    start, hi = bounds(today()-timedelta(days=179), today())
    mid = start + timedelta(days=90)
    query = (select(Answer.question_id, Answer.is_correct, QuestionCategory.name, Result.submit_time, Test.test_type)
             .select_from(Answer).join(Result, Answer.result_id == Result.id).join(Test, Test.id == Result.test_id)
             .join(Question, Question.id == Answer.question_id)
             .outerjoin(QuestionCategory, QuestionCategory.id == Question.category_id)
             .where(Result.user_id == uid, *scored_result(), Result.submit_time >= start, Result.submit_time < hi,
                    Answer.is_correct.isnot(None)))
    if practice:
        query = query.where(Test.test_type == "practice")
    mastered = dict((await db.execute(select(ReviewItem.source_id, ReviewItem.last_at).where(
        ReviewItem.user_id == uid, ReviewItem.status == "mastered", ReviewItem.source_type == "question"))).all())
    groups, wrong, fixed = defaultdict(list), Counter(), set()
    recent, prior = [], []
    for qid, ok, category, submitted, kind in await db.execute(query):
        if kind == "practice":
            (recent if submitted >= mid else prior).append(ok)
        if submitted < mid:
            continue
        groups[(category or "未分类", "正式考试" if kind=="formal_exam" else "练习")].append(ok)
        if not ok:
            if mastered.get(qid) and mastered[qid] >= submitted:
                fixed.add(qid)
            else:
                wrong[qid] += 1
    lines = []
    if practice:
        from sqlalchemy import func
        count = await db.scalar(select(func.count(Result.id)).join(Test, Result.test_id == Test.id).where(
            Result.user_id == uid, Test.test_type == "practice", *scored_result(), Result.submit_time >= mid, Result.submit_time < hi))
        lines.append(f"近90天自主练习 {count} 次。")
    if not groups:
        lines.append("近90天没有足够的已判分答题记录，暂时无法判断具体薄弱知识点。可以先做一组自主练习。")
    else:
        lines.append("近90天答题情况（含重复作答）")
        for (name, source), values in sorted(groups.items(), key=lambda pair: sum(pair[1])/len(pair[1]))[:5]:
            lines.append(f"「{name}」{source}作答 {len(values)} 次，答错 {values.count(False)} 次，正确率 {100*sum(values)/len(values):.1f}%。")
        lines.append(f"重复答错且未掌握 {sum(n>1 for n in wrong.values())} 题，答错后已掌握 {len(fixed)} 题。")
        if not wrong:
            lines.append("目前没有未掌握的错题证据。")
        if recent:
            lines.append(f"练习共答 {len(recent)} 题次，正确率 {100*sum(recent)/len(recent):.1f}%。")
            if prior:
                lines.append(f"与此前90天相比变化 {100*(sum(recent)/len(recent)-sum(prior)/len(prior)):+.1f} 个百分点。")
    return "\n".join(lines), [PRACTICE, WRONG, RECORDS]


async def personal_answer(db, user, history, hidden, targets, match, resolve, retrieve, report_id=None):
    q = history[-1]["content"]
    context = "\n".join(m["content"] for m in history[:-1][-6:])
    kind = intent(q, context)
    if not kind:
        return None
    lines, actions, sources = [], [], []
    day = today()
    if kind == "profile":
        from app.models.organization import Organization
        org = await db.scalar(select(Organization.name).where(Organization.id == user.org_id)) if user.org_id else None
        return f"姓名：{user.real_name or user.username}。所在组织：{org or '尚未绑定'}。", [], []
    if kind == "report":
        reply, actions = await explain(db, user, q, context, resolve, report_id)
        return reply, [], actions
    if kind in ("weak","practice"):
        reply, actions = await answers(db, user.id, kind=="practice")
        return reply, [], actions
    if kind == "exam":
        stats = await exam_summary(db, Result.user_id == user.id)
        if not stats["completed_tests"]:
            submitted = await db.scalar(select(Result.id).join(Test, Test.id == Result.test_id).where(
                Result.user_id == user.id, Test.test_type=="formal_exam", Result.submit_time.isnot(None)).limit(1))
            msg = "正式考试尚无有效成绩，暂时没有平均分。" if submitted else "你目前还没有提交过正式考试，暂时没有考试成绩和平均分。"
            return msg, [], [button("考试记录","subpkg-exam/results")]
        lines.append(f"正式考试 {stats['completed_tests']} 场，每场取最高有效成绩，百分制平均 {stats['avg_score']:g} 分。")
        if stats["pass_rate"] is not None:
            lines.append(f"通过率 {stats['pass_rate']:g}%。")
        recent = (await db.execute(
            select(Test.title, Result.submit_time, Result.total_score, Result.max_score, Result.is_passed)
            .join(Result, Result.test_id == Test.id)
            .where(Result.user_id == user.id, Test.test_type == "formal_exam", *scored_result())
            .order_by(Result.submit_time.desc(), Result.id.desc()).limit(9)
        )).all()
        lines.append("最近 8 次有效交卷，更多请查看考试记录。" if len(recent) > 8 else "有效交卷明细（含重考）。")
        rows = ["考试及日期｜得分/满分｜结果"]
        for name, submitted, score, maximum, passed in recent[:8]:
            title = " ".join(name.split()).replace("｜", "|")
            status = "暂无" if passed is None else "通过" if passed else "未通过"
            rows.append(f"{title} {local_day(submitted)}｜{float(score):g}/{float(maximum):g}｜{status}")
        lines.append("\n".join(rows))
        actions.append(button("考试记录","subpkg-exam/results"))
    elif kind == "organization":
        stats = await organization_stats(db,user,day-timedelta(days=89),day)
        if not stats:
            return "当前账号尚未绑定组织。", [], []
        lines.append(f"所在组织共有{stats['org_total']}名有效成员。近90天有{stats['learning_count']}人学习、{stats['exam_participants']}人参加正式考试、{stats['practice_participants']}人练习。")
        lines.append(f"同一90天周期内有{stats['evaluation_count']}人生成有效评估。")
    elif kind == "rank":
        if "评估" in q:
            report = await db.scalar(select(Log).where(Log.user_id == user.id).order_by(Log.created_at.desc(), Log.id.desc()).limit(1))
            if not report or not report.evaluation_period_start or not report.evaluation_period_end or report.composite_score is None:
                return "暂无可比较的有效评估报告。", [], [REPORT]
            stats = await organization_stats(db, user, report.evaluation_period_start, report.evaluation_period_end)
            return stats.get("organization_note","当前账号尚未绑定组织。"), [], [REPORT]
        if "考试" in q:
            return "学习积分榜不代表考试排名。可在考试记录中核对同一场考试的有效成绩。", [], [button("考试记录","subpkg-exam/results")]
        scope = "org" if user.org_id and "全校" not in q else "all"
        mine = await record_service.get_leaderboard(db,user,period="week",scope=scope,limit=100)
        branch = await record_service.get_org_leaderboard(db,user,period="week",limit=100)
        if mine["my_rank"]:
            lines.append(f"本周{'组织内' if scope=='org' else '全校'}学习榜共{mine['total_users']}人，你排第{mine['my_rank']}。完成{mine['my_completed']}项，每项10分，有效学习{mine['my_study_minutes']}整分钟，共{mine['my_points']}分。同分时先比较有效秒数。")
        else:
            lines.append("当前账号未进入学习榜。")
        if branch["my_org_rank"]:
            lines.append(f"支部按人均积分排第{branch['my_org_rank']}，总积分{branch['my_org_points']}。")
        actions.append(button("查看排行榜","subpkg-learning/leaderboard"))
    elif kind == "study":
        from sqlalchemy import func
        offset = 0 if "今天" in q else day.day-1 if "本月" in q or "这个月" in q else day.weekday()
        lo, hi = bounds(day-timedelta(days=offset), day)
        seconds = await db.scalar(select(func.sum(StudyLog.seconds)).where(StudyLog.user_id == user.id,
                    StudyLog.created_at >= lo, StudyLog.created_at < hi, StudyLog.seconds > 0))
        lines.append(f"{day-timedelta(days=offset)} 至 {day} 已记录有效学习{duration_text(seconds or 0)}。")
        if re.search("记录|进度|读到|什么|哪些", q):
            from app.models.learning_record import LearningRecord
            from app.models.learning_content import LearningContent
            rows = await db.execute(select(LearningRecord, LearningContent)
                .join(LearningContent, LearningContent.id == LearningRecord.content_id)
                .where(LearningRecord.user_id == user.id, LearningContent.status == "published")
                .order_by(LearningRecord.updated_at.desc()).limit(5))
            for record, content in rows:
                facts = record_service.progress_facts(content, record)
                read = f"正文{facts['read_ratio']:.0%}，" if content.content_type == "article" else ""
                lines.append(f"累计《{content.title}》{read}已学{duration_text(facts['studied_seconds'])}，{remaining_text(facts)}。")
        actions.append(RECORDS)
    elif kind == "tasks":
        unfinished = re.search("未完成|没有?完成|还有哪些.*没|待完成|没有?做完", q)
        tasks = await task_list(db, user, include_completed=not unfinished)
        if not unfinished and re.search("已经?完成|完成了|已做完|做完了", q):
            tasks = [t for t in tasks if t["task_state"]["code"] == "completed"]
        if "必修" in q and "选修" not in q:
            tasks = [t for t in tasks if t["is_mandatory"]]
        if "选修" in q and "必修" not in q:
            tasks = [t for t in tasks if not t["is_mandatory"]]
        if re.search("快(到期|截止)|临期|即将(到期|截止)|今天(到期|截止)|今日(到期|截止)", q):
            codes = {"today"} if ("今天" in q or "今日" in q) else {"today", "soon"}
            tasks = [t for t in tasks if t["task_state"]["code"] in codes]
        if re.search("逾期|补学", q):
            codes = {"overdue"} if "补学" in q else {"overdue", "expired"}
            tasks = [t for t in tasks if t["task_state"]["code"] in codes]
        lines.append(f"共有{len(tasks)}项符合条件的已分配学习任务。" if tasks else "暂无符合条件的已分配学习任务。")
        for t in tasks[:8]:
            progress = t.get("my_progress_percent")
            completion = f"完成{progress}%" if progress is not None else "进度待核实"
            lines.append(f"《{t['title']}》{'必修' if t['is_mandatory'] else '选修'}，{t['task_state']['label']}，截止 {t['end_date'] or '不限'}，{completion}。")
            if len(actions) < 3:
                label = "去补学" if t["task_state"]["code"] == "overdue" else "查看任务"
                actions.append(button(label + str(len(actions)+1), "subpkg-learning/task-detail", task_id=t["id"]))
        if len(tasks) > 8:
            lines.append("以上先列8项，其余可在学习中心的任务列表查看。")
        actions.append(LEARN)
    elif kind == "review":
        summary = await review_service.get_today(db, user.id)
        due = summary["overdue"] + summary["due_today"]
        lines.append(f"共有{summary['total_pending']}项待复习，其中今天已到期{summary['due_today']}项，逾期{summary['overdue']}项，未来待复习{summary['total_pending']-due}项。今天已完成{summary['completed_today']}项，已掌握{summary['mastered_count']}项。")
        if due:
            lines.extend([i["title"] for i in summary["items"] if i["group"] in ("overdue", "today")][:5])
            actions.append(REVIEW)
    else:
        if kind=="why" and not targets:
            return "请点推荐卡片的「查看原因」，我就能核对这项资料的学习记录。", [], []
        report = kind=="materials" and bool(re.search("报告|评估|维度|综合分", q+context))
        subject = q if not re.search("相关|同类|接着|这种",q) else q + context
        topic = "" if targets else next((k for k in ("党章","党史","二十大","党建","时政") if k in subject), "")
        week = kind=="plan" and bool(re.search("七天|7天|一周",q))
        rows, weak, scores = await recommend(db,user,"all",topic,(),hidden,match,resolve,limit=100 if kind=="plan" else 5,
                                              targets=targets,by_report=report,report_id=report_id)
        if report and not scores:
            lines.append("暂无有效评估维度，以下仅按当前学习记录筛选。")
        if kind=="plan":
            rows = [r for r in rows if not r["is_completed"]]
            rows.sort(key=lambda r: priority(r["task_state"]) if r["task_state"] else 3 if r["studied_seconds"] else 4 if r["kind"]=="weak" else 5)
        budget = re.search(r"(\d{1,3})\s*分钟", q)
        cap = int(budget[1])*60 if budget and kind=="plan" else None
        limit = 1 if kind=="why" else 2 if re.search("两篇|二篇|2篇",q) else 3
        if week:
            limit = 7
        elif cap:
            limit = 10
        total = 0
        selected = []
        for r in rows:
            if len(selected) >= limit or (cap is not None and total >= cap):
                break
            selected.append(r)
            total += r["remaining_seconds"]
        # Planning reads recorded due dates. Only the existing review UI syncs missing queue items.
        summary = await review_service.get_summary(db, user.id, sync=False) if kind == "plan" and not targets else {}
        due = summary.get("overdue",0) + summary.get("due_today",0)
        if kind=="plan":
            lines.append(("七天学习计划" if week else f"{cap//60}分钟学习计划" if cap else "今日学习安排")+"（仅计算有效学习时间，阅读进度需另达标）")
        for i,r in enumerate(selected,1):
            if due and priority(r["task_state"])>1:
                lines.append(f"先复习已到期的{due}项。复习用时未计入。")
                actions.append(REVIEW)
                due = 0
            reason = " ".join(r["evidence"]) if kind=="why" else next((v for v in r["evidence"] if report and v.startswith(("最近报告","所选报告"))), r["reason"])
            index = f"第{i}天" if week else str(i)
            lines.append(f"{index}. 《{r['title']}》 · {'视频' if r['content_type']=='video' else '文章'} · {r['progress_percent']:g}% · {remaining_text(r)}\n{reason}")
            params = dict(content_id=r["content_id"])
            if r["task_id"]:
                params["task_id"] = r["task_id"]
            actions.append(button(f"学习第{i}项","subpkg-learning/content-detail",**params))
        if due:
            lines.append(f"复习已到期的{due}项。复习用时未计入。")
            actions.append(REVIEW)
        if kind=="plan":
            if week:
                for n in range(len(selected)+1, 8):
                    lines.append(f"第{n}天：先查看当天实际到期项，再按需进行自主练习。")
            if selected:
                lines.append((f"所选内容合计还需{duration_text(total)}。" if total else "时长已满足，请继续阅读正文。") + (f"本次先学{duration_text(cap)}，余下下次继续。" if cap is not None and total>cap else ""))
            if weak:
                lines.append(weak[0][2]+"可做一次针对性练习。")
                actions.append(PRACTICE)
        if not selected and not actions:
            lines.append("当前没有匹配的可学资料。")
        if selected and (topic or kind=="why"):
            first = selected[0]
            block, found = await retrieve(db,topic or first["title"],first["content_id"])
            if block is None:
                lines.append("知识库查询失败，推荐仅依据学习记录和可访问的资料。")
            sources = [s for s in found if s.get("content_id")==first["content_id"] and s.get("text") and (not topic or topic in s["text"])][:1]
            if sources:
                lines.append("原文摘录 [1]\n"+sources[0]["text"])
    return "\n\n".join(lines), sources, actions
