"""Allowlisted NL analytics. The model can select a metric, never submit SQL."""
import asyncio
import calendar
import re
import time
from collections import defaultdict
from datetime import date, timedelta
from functools import lru_cache

from sqlalchemy import select, event
from sqlalchemy.orm import Session
from app.services.participation import learners as eligible_member
from app.core.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.models.ai_log import AiEvaluationLog, AiNlQueryLog
from app.models.organization import Organization
from app.models.user import User
from app.services.learning_metrics import NAMES, today, collect, evaluate, pct, avg
from app.services.leaderboard_query import BOARD, board_plan, board_result, wants_board

from app.services.chart_recommender import recommend, TYPES
from app.services.query_series import series
from app.services import query_followup as followup
from app.services.learning_metrics import duration

CACHE = {}
_revision = 0


@event.listens_for(Session, "after_commit")
def invalidate(session):
    global _revision
    if not session.info.pop("query_log_only", False):
        CACHE.clear()
        _revision += 1


def shift(d, months):
    y, m = divmod(d.year*12 + d.month-1 + months, 12)
    return date(y, m+1, min(d.day, calendar.monthrange(y, m+1)[1]))


def period(q, old):
    now = today()
    month = now.replace(day=1)
    dates = re.findall(r"\d{4}-\d{2}-\d{2}", q)
    if dates:
        return date.fromisoformat(dates[0]), date.fromisoformat(dates[-1])
    if "昨天" in q:
        return (now-timedelta(days=1),)*2
    if "今天" in q:
        return now, now
    if "上周" in q:
        monday = now - timedelta(days=now.weekday())
        return monday-timedelta(days=7), monday-timedelta(days=1)
    if "本周" in q or "这周" in q:
        return now-timedelta(days=now.weekday()), now
    if re.search("上个?月", q):
        return shift(month,-1), month-timedelta(days=1)
    if re.search("本月|这个?月", q):
        return month, now
    if "本学期" in q:
        return (date(now.year,9,1) if now.month >= 9 else date(now.year,2,1)
                if now.month >= 2 else date(now.year-1,9,1)), now
    if "今年" in q:
        return date(now.year,1,1), now
    if "近半年" in q or "近六个月" in q:
        return shift(month,-5), now
    if re.search("近[三3]个?月", q):
        return shift(now,-3)+timedelta(days=1), now
    m = re.search(r"近(\d{1,3}|七|三十|九十)[日天]", q)
    if m:
        n = {"七":7,"三十":30,"九十":90}.get(m[1]) or int(m[1])
        return now-timedelta(days=n-1), now
    if old.get("start"):
        return date.fromisoformat(old["start"]), date.fromisoformat(old["end"])
    return now-timedelta(days=29), now


RULES = {
    "人数": "学习人数|有多少人|成员数|组织人数|支部人数|学员人数|参与人数|多少名成员",
    "异常": "时长.*(成绩|考试)|异常", "内容": "文章|内容热度|阅读量", "成长": "进步|成长",
    "错题": "错误率|错题|易错", "复习": "复习", "任务": "逾期.*任务|任务.*逾期|未完成|没完成|未学完|没学完",
    "未学": "没有学习|未学习|没学习|没学过|没学|没看|不活跃|零学习|未学人员|长期未学",
    "总结": "总结|建议|汇报|改进|培训", "报告": "最新(?:有效)?(?:评估)?报告|历史平均|历史报告|评分依据|最新评估",
    "画像": "六维|画像|学习表现|学得|学习情况|评估|评分", "练习": "练习|正确率|刷题",
    "考试": "考试|通过率|及格率|成绩|均分", "时长": "热力图|学习时段|时长|活跃|学了多久|学了多长",
    "完成": "完成|任务|进度|学完|学习率"
}


@lru_cache(256)
def metric(q):
    return next((n for n in NAMES.values() if n in q),
                next((k for k, pattern in RULES.items() if re.search(pattern, q)), None))


def check_admin(user):
    if user.role not in ("admin","super_admin","branch_secretary") or user.status != "active":
        raise ForbiddenException()


async def assistant_scope(db, user):
    check_admin(user)
    if user.role != "branch_secretary":
        return None
    if not user.org_id:
        raise ForbiddenException("请先绑定组织，再使用 AI 助手")
    from app.services.org_service import get_subtree_org_ids
    return sorted(await get_subtree_org_ids(db, user.org_id))


async def assistant_orgs(db, scope):
    stmt = select(Organization.id, Organization.name).order_by(Organization.name, Organization.id)
    if scope is not None:
        stmt = stmt.where(Organization.id.in_(scope))
    return dict((await db.execute(stmt)).all())


async def snapshot(db, user, log_id):
    return await _snapshot(db, user, log_id, await assistant_scope(db, user))


async def _snapshot(db, user, log_id, scope):
    log = await db.scalar(select(AiNlQueryLog).where(AiNlQueryLog.id == log_id,
                                                    AiNlQueryLog.user_id == user.id))
    if not log or not (log.query_params or {}).get("verified"):
        raise NotFoundException("旧记录没有可验证的结果，请重新查询")
    if scope is not None and log.query_params.get("assistant_scope") != scope:
        raise ForbiddenException("组织范围已变更，请按当前权限重新查询")
    return log


def org_aliases(name):
    short = name.replace("党支部","支部").replace("第","")
    return {name, short, short.replace("支部",""), short.translate(str.maketrans("一二三四五六七八九","123456789"))}


async def plan(db, user, body, parent, scope):
    q = re.sub(r"\s+", "", body.query_text).replace("支步","支部").replace("完成律","完成率")
    old = {}
    if body.parent_id:
        old = parent.query_params["context"].copy()
        old.pop("row_ids", None)
        old.pop("entity", None)
        old.pop("source_indices", None)
        q = re.sub(r"他们|她们|这[两一二三四五六七八九十0-9]+个人|这几个人|这些学员", "这些人", q)
        q = q.replace("刚才那个支部", "这个支部").replace("这些组织", "所选组织")
    if not q:
        raise BadRequestException("请输入查询问题")
    if re.search(r"电话|手机|邮箱|密码|身份证|账号|联系方式|住址|证件|密钥|\d{11}|SQL|SELECT|DELETE|DROP|UPDATE|INSERT|ALTER|TRUNCATE",q,re.I):
        raise BadRequestException("仅支持授权学习统计，不能查询敏感信息或直接执行语句")
    if old and not body.user_id and not body.org_id and any(name in q for name in TYPES) and re.fullmatch(
            r"(?:请|帮我|用|改成|换成|切换到|换|看|查看|以|显示|展示|一下|[，。？！、]|" + "|".join(TYPES) + ")+",q) and "热力图" not in q:
        return old, [], body.query_text
    previous_board = old.get("kind") == BOARD
    if scope is not None and "全校" in q:
        raise ForbiddenException("仅可查询本组织及下级组织，请指定授权组织")
    # “本支部”指登录人的直属组织，“该支部”才继承上一轮选中的组织。
    if body.org_id is None and re.search("本党?支部|我们党?支部|本组织|我们组织", q):
        if not user.org_id:
            raise BadRequestException("当前账号未绑定组织，请指定组织名称")
        body = body.model_copy(update={"org_id": user.org_id})
    orgs = await assistant_orgs(db, scope)
    if wants_board(q, metric(q), previous_board):
        if body.indices is not None:
            raise BadRequestException("切换排行榜需选择全部结果")
        board_context = old if previous_board else {"org": old.get("selected") or old.get("org")}
        return board_plan(body, q, board_context, orgs, org_aliases)
    if previous_board:
        old = {k: old[k] for k in ("members", "org", "group", "selected") if old.get(k) is not None}
    compare = bool(re.search("同比|环比|(?:和|与)上个?月|对比上|上个?月.*比较|和上期|与上期",q))
    try:
        base = re.sub(r"(和|与|对比)上个?月", "", q) if compare else q
        start, end = period(base, old)
    except (ValueError, KeyError, OverflowError):
        raise BadRequestException("日期无效，请使用 YYYY-MM-DD") from None
    if start > end or end > today():
        raise BadRequestException("请检查统计日期，结束日期不能晚于今天")
    kind = metric(q) or old.get("kind")
    if kind == "报告" and compare:
        raise BadRequestException("历史报告仅展示已保存分数，请改用六维画像进行同期比较")
    if not kind:
        try:
            from ai_models.service import classify_learning_question
            # Send only analytics vocabulary to the external classifier.
            terms = re.findall(r"参与|频率|效率|达标|分数|测验|测评|阅读|停留|坚持|答题|表现|情况|优秀|薄弱|落后|进度|进展|学员|学习|培训|排行|签到|及格|考核|学时", q)
            kind = await asyncio.wait_for(classify_learning_question(" ".join(terms), list(RULES)), 8) if terms else None
        except Exception:
            kind = None
    if kind not in (*RULES, *NAMES.values()):
        raise BadRequestException("未识别统计指标，请补充对象、时间和指标，例如“本月各支部学习完成率”")
    c = dict(old, start=str(start), end=str(end), kind=kind, compare=("同比" if "同比" in q else "环比") if compare else "",
             low=bool(re.search("最低|最少|最差|倒数", q)), high=bool(re.search("最高|最多|最好", q)),
             must=bool("必修" in q or old.get("must") and "全部任务" not in q),
             overdue=bool("逾期" in q or old.get("overdue") and "全部任务" not in q),
             average=bool("历史" in q or old.get("average") and "最新" not in q))
    c.pop("members", None)
    if kind == "报告":
        c["report_range"] = bool(re.search(r"今天|昨天|本周|上周|近.+[天日月]|本月|上个?月|今年|本学期|\d{4}-", q))
        c["valid_only"] = "有效" in q or c["average"]
    if re.search("各支部|所有支部|各组织|各个支部|全校|哪个支部",q):
        for key in ["org","uid","cohort"]:
            c.pop(key,None)
    c["group"] = bool(kind == "人数" or re.search("各.*支部|各组织|哪个支部|支部.*排名|所有支部",q)
                      or old.get("group") and kind not in ("任务","未学","复习") and "学员" not in q)
    if "这些人" in q:
        c["group"] = False
        if not old.get("members"):
            raise BadRequestException("请先查询具体学员名单")
        c["cohort"] = old["members"]
    if old.get("derived") and old.get("members") and not re.search("全校|所有支部|各支部|各组织|全部学员", q):
        c["cohort"] = old["members"]
    if kind == "任务" and old.get("selected") and not re.search("各支部|所有支部|全校", q):
        c["org"] = old["selected"]
    if re.search("该支部|这个支部|该组织",q):
        c["org"] = old.get("selected") or old.get("org")
        if parent and body.indices and len(body.indices)==1 and parent.query_params["context"].get("entity")=="org":
            c["org"] = followup.scope(parent.query_params["context"],body.indices)[0]
        if not c["org"]:
            raise BadRequestException("请指定支部名称")
        c["group"] = False
    matches = [(len(alias), oid) for oid,name in orgs.items() for alias in org_aliases(name)
               if len(alias)>=2 and alias in q]
    if matches:
        ids = sorted({oid for n,oid in matches if n == max(matches)[0]})
        if len(ids)>1 and not body.org_id:
            return c, [dict(org_id=i,label=orgs[i]) for i in ids], body.query_text
        c["org"] = ids[0]
    elif re.search("支部",q) and not re.search("各|哪个|所有|该支部|这个支部|支部排名|支部对比",q) and not body.org_id:
        raise BadRequestException("未匹配到支部，请输入完整组织名称")
    if body.org_id:
        c["org"] = body.org_id
    if c.get("org") and c["org"] not in orgs:
        raise BadRequestException("组织不存在")
    if matches or body.org_id or "全校" in q:
        c["group"] = False
        c.pop("uid", None)
        c.pop("cohort", None)
    if parent:
        ctx = parent.query_params["context"]
        explicit = matches or body.org_id or re.search("全校|所有支部|全部组织|各支部|各组织", q)
        if explicit:
            c.pop("org_ids", None)
            if not matches and not body.org_id:
                c.pop("org", None)
        if "所选组织" in q and ctx.get("entity") != "org":
            raise BadRequestException("请先查询组织列表")
        if body.indices is not None or "所选组织" in q or (
                ctx.get("entity") == "org" and ctx.get("derived") and not explicit):
            if (explicit or body.user_id) and body.indices is not None:
                raise BadRequestException("请先切换到全部结果，再指定其他组织")
            ids = followup.scope(ctx, followup.selected_indices(parent, body.indices))
            if ctx["entity"] == "org":
                c.pop("org", None)
                c["org_ids"] = ids
                if len(ids) == 1:
                    c["org"] = ids[0]
                if kind == "任务":
                    c["group"] = False
            else:
                c["cohort"] = ids
                c["group"] = False
        c.pop("derived", None)
    if "所选组织" in q and kind != "任务":
        c["group"] = True
    if c["group"] and kind in ("报告", "成长", "异常", "内容", "错题") and "各支部" not in q:
        c["group"] = False
    if c["group"] and kind in ("报告", "成长", "异常", "内容", "错题"):
        raise BadRequestException("该指标请按学员或指定支部查询")
    if scope is not None:
        c["assistant_scope"] = scope
    people = await learners(db,c,unfiltered=True)
    if scope is not None and body.user_id and not any(p.id == body.user_id for p in people):
        raise ForbiddenException()
    hits = [p for p in people if p.real_name and p.real_name in q]
    fuzzy = re.search(r"(?:姓名|名字|叫|学员名为|学员叫|学员[:：])([\u4e00-\u9fff]{1,6}?)(?:的|最近|本月|近|$)",q)
    if not hits and fuzzy:
        hits = [p for p in people if fuzzy[1] in (p.real_name or "")]
        if not hits:
            raise BadRequestException("未匹配到学员，请调整姓名或组织")
    if len(hits)>1 and not body.user_id:
        return c, [dict(user_id=p.id,label=f"{p.real_name} · {p.org_name or '未分组'} · #{p.id}") for p in hits[:30]],body.query_text
    if body.user_id or hits:
        c["uid"] = body.user_id or hits[0].id
        if body.indices is not None and "cohort" in c and c["uid"] not in c["cohort"]:
            raise BadRequestException("指定学员不在筛选范围内")
        c["group"] = False
        c.pop("cohort",None)
    elif ("他" in q or "她" in q) and not c.get("uid"):
        raise BadRequestException("请先指定学员")
    elif kind=="画像" and not c.get("uid") and not c.get("org") and re.match(r"^[\u4e00-\u9fff]{2,4}(最近|近|的学习表现)",q) and not re.match("^(学员|查看|本月|全校|所有|最近)",q):
        raise BadRequestException("未匹配到学员，请使用“姓名张三的学习表现”")
    c["aggregate"] = kind == "考试" and "通过率" in q and not c["group"] and not c.get("uid") or (
        kind=="考试" and old.get("aggregate") and not c["group"] and not c.get("uid") and "学员" not in q)
    c["score_order"] = bool(re.search("均分|平均分|成绩",q) or
                            (old.get("score_order") and kind == "考试" and not re.search("通过率|及格率",q)))
    if kind in ("时长","考试","练习","完成") and re.search("各学员|学员排名|学员排行|每位学员",q):
        c["group"] = False
    if kind == "画像" and c.get("org") and not c.get("uid") and "学员" not in q:
        c["group"] = True
    if kind == "练习" and "正确率" in q and not re.search("排名|排行|学员|明细|最高|最低",q) and not c["group"] and not c.get("uid"):
        c["aggregate"] = True
    if kind == "完成" and not c["group"] and not c.get("uid") and not re.search("学员|排名|排行|明细|名单",q):
        c["aggregate"] = True
    bucket = ""
    if re.search("热力图|时段|每小时",q):
        bucket = "hour"
    elif re.search("每天|每日|逐日|按天|按日|趋势|走势|逐月|每月|按月|累计学习人数|学习时长变化",q) and not compare:
        bucket = "month" if re.search("每月|逐月|按月|近半年",q) else "day"
    if bucket and (kind not in ("时长","人数") or compare or c["group"] and re.search("各支部|各组织",q)
                   or bucket=="hour" and (kind=="人数" or "累计" in q)):
        raise BadRequestException("时间序列支持单一范围的学习时长或学习人数，热力图仅支持学习时长。")
    if bucket:
        c["group"] = False
    c["bucket"] = bucket
    c["cumulative"] = "累计" in q
    c["participants"] = kind == "人数" and "学习人数" in q
    c["heavy"] = 3 if "大量" in q else 1
    c["contrast"] = "高" in q and "低" in q
    c["selected"] = None
    return c, [], body.query_text


async def learners(db, c, unfiltered=False):
    stmt = select(User.id, User.real_name, User.org_id, User.created_at, Organization.name.label("org_name")).outerjoin(
        Organization, Organization.id == User.org_id).where(eligible_member()).order_by(User.id)
    if "assistant_scope" in c:
        stmt = stmt.where(User.org_id.in_(c["assistant_scope"]))
    if c.get("org"):
        stmt = stmt.where(User.org_id == c["org"])
    if "org_ids" in c:
        stmt = stmt.where(User.org_id.in_(c["org_ids"]))
    if not unfiltered:
        if c.get("uid"):
            stmt = stmt.where(User.id == c["uid"])
        if "cohort" in c:
            stmt = stmt.where(User.id.in_(c["cohort"]))
    return (await db.execute(stmt)).all()

NOTES = {
    "人数":"按组织直接归属的在用学员和支部书记去重。参与人数按所选周期统计，评估要求起止日期一致且有有效综合分。",
    "考试":"每人每场取最高百分制分，任一次通过计通过，未判定不进通过率分母",
    "完成":"完成率=已完成任务人次/分配任务人次，含未开始。按组织与周期相交的已发布任务统计",
    "任务":"分配但未完成的任务，按学员和任务逐项列出",
    "时长":"按已截断的有效学习心跳秒数统计",
    "练习":"自主练习按每人每题周期内首答计算",
    "未学":"有效学习、完成内容与间隔复习均无记录",
    "内容":"阅读人数按文章去重，高阅读低完成指阅读人数高于均值且完成率低于均值",
    "异常":"有效时长高于有考试成绩人群均值，考试均分低于该人群均值",
    "成长":"按周期内首末两场不同正式考试百分制分差排序，至少两场",
    "错题":"练习题按每人首答统计错误率",
    "复习":"截至期末已过到期日仍未完成的复习项，大量指至少3项",
    "报告":"使用已保存报告，不重新计算",
    "总结":"按在册学员统计有效学习与任务完成情况"
}


async def analyze(db, c, start, end):
    from app.services.ai_service import get_eval_weights, resolve_dimensions
    people = await learners(db,c)
    kind = c["kind"]
    rows, groups, items = [], defaultdict(list), defaultdict(list)
    by_id = {p.id:p for p in people}
    if kind == "报告":
        if not people:
            return [], "综合分", {}
        stmt = select(AiEvaluationLog).where(AiEvaluationLog.user_id.in_(by_id))
        if c.get("valid_only"):
            stmt = stmt.where(AiEvaluationLog.composite_score.isnot(None))
        if c.get("report_range"):
            stmt = stmt.where(AiEvaluationLog.evaluation_period_start >= start,
                              AiEvaluationLog.evaluation_period_start <= end)
        logs = (await db.scalars(stmt.order_by(
            AiEvaluationLog.created_at.desc(),AiEvaluationLog.id.desc()))).all()
        for log in logs:
            groups[log.user_id].append(log)
        from app.services.learning_metrics import report_dimensions
        checked, _ = await report_dimensions(db, [] if c["average"] else [items[0] for items in groups.values()], resolve_dimensions)
        for uid, logs in groups.items():
            p, log = by_id[uid], logs[0]
            scores = [float(entry.composite_score) for entry in logs if entry.composite_score is not None]
            latest = float(log.composite_score) if log.composite_score is not None else None
            row = dict(学员=p.real_name, 组织=p.org_name, 综合分=(round(sum(scores)/len(scores),1) if scores else None)
                       if c["average"] else latest, 报告数=len(logs))
            if not c["average"]:
                row.update(报告编号=log.id,周期=f"{log.evaluation_period_start} 至 {log.evaluation_period_end}",
                           **checked[log.id])
                row["评分依据"] = "；".join(d["name"]+" "+"、".join(d["metrics"])
                                      for d in (log.evidence or {}).get("details",[]))
            rows.append((uid,row))
        return rows,"综合分",by_id
    if c.get("bucket"):
        timed, metric_key = await series(db, people, start, end, c["bucket"], c["cumulative"], kind=="人数")
        return timed, metric_key, by_id
    if kind == "人数":
        from app.services.participation import organization_stats
        for p in people:
            if p.org_id:
                groups[p.org_id].append(p)
        for oid, group in groups.items():
            stats = await organization_stats(db, group[0], start, end)
            rows.append((oid, dict(组织=group[0].org_name, 人数=stats["org_total"], 参与学习=stats["learning_count"],
                                  参与考试=stats["exam_participants"], 参与练习=stats["practice_participants"],
                                  同期有效评估=stats["evaluation_count"])))
        c["group"] = True
        return rows, "参与学习" if c.get("participants") else "人数", by_id
    weights = await get_eval_weights(db, read_only=True) if kind in (*NAMES.values(),"画像") else None
    facts = {}
    for i in range(0,len(people),200):
        facts.update(await collect(db, people[i:i+200],start,end))
    key = {"画像":"综合分","成长":"进步分","未学":"活跃天数","任务":"逾期天数","复习":"逾期项",
           "错题":"错误率%","内容":"阅读人数","异常":"有效秒数","考试":"考试均分" if c.get("score_order") else "通过率%",
           "练习":"正确率%","时长":"有效秒数","总结":"任务完成率%","完成":"任务完成率%"}.get(kind,kind)
    for p in people:
        m = facts[p.id]
        if c["must"]:
            m["tasks"] = [t for t in m["tasks"] if t["must"]]
        if weights:
            m["score"], m["dims"], m["ev"] = evaluate(m,weights)
        if kind in ("内容","错题"):
            for item, (title,flag) in m["articles" if kind=="内容" else "questions"].items():
                items[item,title].append(flag)
        elif c["group"] and p.org_id:
            groups[p.org_id].append(m)
        elif not c["group"]:
            groups[0 if c["aggregate"] or kind=="总结" else p.id].append(m)
    if kind in ("内容","错题"):
        for (item,title), flags in items.items():
            row = (dict(文章=title, 阅读人数=len(flags), 完成率=pct(sum(flags),len(flags))) if kind=="内容"
                   else {"题目":title or f"题目 #{item}","错误率%":pct(len(flags)-sum(flags),len(flags)), "人数":len(flags)})
            rows.append((item,row))
        if rows and kind=="内容" and c["contrast"]:
            views,rate = [avg([r[k] for _,r in rows]) for k in ("阅读人数","完成率")]
            rows = [(i,r) for i,r in rows if r[key]>views and r["完成率"]<rate]
        return rows,key,by_id
    orgs = {p.org_id:p.org_name for p in people}
    for uid, ms in groups.items():
        m = ms[0]
        row = (dict(组织=orgs[uid]) if c["group"] else dict(范围="所选学员") if not uid
               else dict(学员=by_id[uid].real_name, 组织=by_id[uid].org_name))
        def total(field):
            return sum(x[field] for x in ms)
        tasks = [t for x in ms for t in x["tasks"]]
        done = sum(t["done"] for t in tasks)
        if kind in ("完成","总结"):
            row.update({"任务完成率%":pct(done,len(tasks)),"已完成":done,"已分配":len(tasks),
                        "活跃人数":sum(bool(x["active"]) for x in ms),"学员数":len(ms),"有效秒数":total("seconds")})
            overdue = sum(t["late"] and not t["done"] for t in tasks)
            row.update(待完成=len(tasks)-done-overdue, 已逾期=overdue)
        elif kind=="任务":
            for t in tasks:
                if not t["done"] and (not c["overdue"] or t["late"]):
                    rows.append((uid,dict(row, 任务=t["title"], 必修="是" if t["must"] else "否",
                        截止=t["due"], 逾期天数=(end-date.fromisoformat(t["due"])).days if t["late"] else 0)))
            continue
        elif kind=="练习":
            n = sum(len(x["questions"]) for x in ms)
            row.update({"正确率%":pct(total("correct"),n),"答题数":n,"正确数":total("correct")})
        elif kind=="考试":
            row.update({"通过率%":pct(total("passes"),total("graded")),"考试均分":avg([v for x in ms for v in x["exams"]]),
                        "通过":total("passes"),"已判定":total("graded")})
        elif kind=="复习":
            if total("overdue") < c["heavy"]:
                continue
            row.update(逾期项=total("overdue"))
        elif kind=="未学":
            if total("active"):
                continue
            row.update(活跃天数=0)
        elif kind=="时长":
            row.update(有效秒数=total("seconds"),活跃人天=total("active"))
        elif kind=="异常":
            if m["exam_average"] is None:
                continue
            row.update(有效秒数=m["seconds"],考试均分=m["exam_average"])
        elif kind=="成长":
            if len(m["exams"])<2:
                continue
            row.update(进步分=round(m["exams"][-1]-m["exams"][0],2),首次=m["exams"][0],末次=m["exams"][-1])
        else:
            row["综合分"] = avg([x["score"] for x in ms if x["score"] is not None])
            for name in NAMES.values():
                row[name] = avg([x["dims"][name] for x in ms if x["dims"][name] is not None])
            if not c["group"]:
                row.update(数据量=m["ev"]["sufficiency"],评分依据="；".join(d["name"]+" "+"、".join(d["metrics"])
                    for d in m["ev"]["details"]))
        if row.get(key) is not None or kind in ("画像","总结","完成","考试"):
            rows.append((uid,row))
    if rows and kind=="异常":
        secs,score = [avg([r[k] for _,r in rows]) for k in ("有效秒数","考试均分")]
        rows = [(i,r) for i,r in rows if r[key]>secs and r["考试均分"]<score]
    return rows,key,by_id


def ordered(rows,key,low):
    return sorted(rows,key=lambda pair:(pair[1][key] is None,(pair[1][key] or 0)*(1 if low else -1), pair[0]))


async def run(db,user,body):
    before = time.monotonic()
    # Keep one authorization scope for the entire turn, including the saved result.
    scope = await assistant_scope(db, user)
    if scope is not None and body.org_id is not None and body.org_id not in scope:
        raise ForbiddenException("仅可查询本组织及下级组织")
    parent = await _snapshot(db, user, body.parent_id, scope) if body.parent_id else None
    if body.replay_id and parent:
        raise BadRequestException("请分别进行追问或重查")
    if body.indices is not None and not parent:
        raise BadRequestException("筛选追问需要上一轮查询")
    if body.replay_id:
        previous = await _snapshot(db, user, body.replay_id, scope)
        if previous.query_params["context"].get("derived"):
            raise BadRequestException("快照分析请返回上一步，先重查原始数据")
    if parent:
        indices = followup.selected_indices(parent, body.indices)
        command = re.sub(r"\s+", "", body.query_text)
        source = parent
        if re.fullmatch(r"(?:查看|列出)?(?:剩下|其余)的?(?:人|组织|支部)(?:呢)?[？?]?", command):
            pid = parent.response_data.get("parent_id")
            if not pid or not parent.query_params["context"].get("derived") or body.indices is not None:
                raise BadRequestException("请先从同一份结果选出部分人员或组织")
            source = await _snapshot(db, user, pid, scope)
            excluded = set(followup.scope(parent.query_params["context"],indices))
            indices = [i for i in parent.query_params["context"].get("source_indices", [])
                       if source.query_params["context"]["row_ids"][i] not in excluded]
            command = "显示表格"
        derived = followup.derive(source, indices, command)
        if derived:
            c, result = derived
            c["derived"] = True
            c["source_indices"] = indices if source is parent else []
            return await save_result(db, user, before, body.query_text, c, result, parent,
                                     f"原结果快照 · {len(indices)} 条", scope)
    if body.replay_id:
        c, q = dict(previous.query_params["context"]), previous.query_text
    else:
        c, choices, q = await plan(db, user, body, parent, scope)
        if choices:
            return dict(answer_text="找到多个匹配项，请选择后继续", choices=choices, data=[])
    kind = c["kind"]
    if scope is not None:
        if c.get("org") is not None and c["org"] not in scope:
            raise ForbiddenException()
        if kind == BOARD:
            if c["group"]:
                raise BadRequestException("请改查本支部个人积分榜")
            c["org"] = c.get("org") or user.org_id
        c["assistant_scope"] = scope
    stamp = _revision
    cache_key = (id(db.get_bind()), user.id, str(c))
    saved = CACHE.get(cache_key) if scope is None else None
    if kind == BOARD:
        result = await board_result(db, user, c)
        c["entity"] = "org" if c["group"] else "user"
        c["row_ids"] = ([result["chart_config"]["org_by_rank"][str(r["名次"])] for r in result["data"]]
                        if c["group"] else c["members"])
    elif saved and before-saved[0]<30 and not body.replay_id:
        result = saved[1].copy()
        c = saved[2].copy()
    else:
        start,end = date.fromisoformat(c["start"]),date.fromisoformat(c["end"])
        rows,key,users = await analyze(db,c,start,end)
        if not c.get("bucket"):
            rows = ordered(rows,key,c["low"])
        if c["group"] and rows and (c["low"] or c["high"]) and rows[0][1][key] is not None:
            if sum(r[key] is not None for _,r in rows) >= 2:
                rows = [(i,r) for i,r in rows if r[key] == rows[0][1][key]]
                if len(rows)==1:
                    c["selected"] = rows[0][0]
        if kind=="成长":
            rows=rows[:10]
        if not c.get("bucket") and not c["group"] and kind not in ("内容","错题"):
            c["members"] = list(dict.fromkeys(i for i,_ in rows[:300] if i))
        label = ("历史平均" if c["average"] else "最新报告") if kind=="报告" else f"{start} 至 {end} 北京时间"
        if kind == "报告":
            if c.get("valid_only") and not c["average"]:
                label = "最新有效报告"
            if c.get("report_range"):
                label += f" · 评估开始日 {start} 至 {end}"
        if c["compare"] and kind!="报告":
            months = -12 if c["compare"]=="同比" else -1
            a,b = shift(start,months),shift(end,months)
            if (end+timedelta(days=1)).day==1:
                b=shift(end+timedelta(days=1),months)-timedelta(days=1)
            if c["compare"] == "环比" and "上月" not in q and "上个月" not in q and start.day != 1:
                a,b = start - (end-start) - timedelta(days=1), start - timedelta(days=1)
            prev,_,_ = await analyze(db,c,a,b)
            lookup = {(i,r.get("任务")):r[key] for i,r in prev}
            for i,r in rows:
                v=lookup.get((i,r.get("任务")))
                r["对照期"]=v
                r["变化"]=round(r[key]-v,2) if v is not None and r[key] is not None else None
            label+=f" · {c['compare']} {a} 至 {b}"
        data = [r for _,r in rows[:300]]
        if data and not c.get("bucket") and (c["group"] or "学员" in data[0]):
            c["entity"] = "org" if c["group"] else "user"
            c["row_ids"] = [i for i,_ in rows[:300]]
            if c["group"] and len(rows)==1:
                c["selected"] = rows[0][0]
        values = [r[key] for _,r in rows if r[key] is not None]
        filters = [label, {"完成":"任务完成率","任务":"未完成任务","时长":"学习时长"}.get(kind,kind)]
        if c.get("org"):
            filters.append(await db.scalar(select(Organization.name).where(Organization.id==c["org"])))
        if c.get("uid") in users:
            filters.append(users[c["uid"]].real_name)
        if c.get("org_ids") and not c.get("org"):
            filters.append(f"已选 {len(c['org_ids'])} 个组织")
        if "cohort" in c:
            filters.append(f"继承{len(c['cohort'])}人")
        if c["must"]:
            filters.append("必修")
        if c["overdue"]:
            filters.append("逾期")
        answer = f"共 {len(rows)} 条记录" + ("，展示前300条" if len(rows)>300 else "")
        if values and data[0].get(key) is not None:
            answer+=f"。{next(iter(data[0].values()))}的{key}为 {data[0][key]}。"
        elif not data:
            answer = "当前范围没有匹配记录，请扩大日期、调整组织或取消筛选。"
        elif not values:
            answer += f"，{key}暂无数据。"
        advice = {"人数":"参与人数按项目独立去重，同一人可能参加多项活动。","练习":"从正确率较低的学员开始安排错题复习。","复习":"优先提醒积压最多的学员分批复习。",
                  "考试":"结合未通过的考试安排专项辅导。","内容":"检查阅读量与完成率的差异，拆分过长的内容。",
                  "任务":"逐项核对截止日期，优先提醒逾期必修任务。"}.get(kind,"结合未完成任务和薄弱分类安排分组辅导。")
        if data and kind in ("画像","报告",*NAMES.values()):
            weakest = [n for n in NAMES.values() if data[0].get(n) is not None]
            if weakest:
                advice=f"首行最低维度为{min(weakest,key=data[0].get)}，建议先查看评分依据并安排对应训练。"
        analysis = f"{key}有 {len(values)} 条有效记录。"
        if values:
            analysis+=f"均值 {avg(values)}，最高 {max(values)}，最低 {min(values)}。"
        if key.endswith("有效秒数") and values:
            answer = answer.split("。")[0] + f"。最高学习时长为{duration(max(values))}。"
            analysis = f"平均学习时长{duration(round(avg(values)))}，最高{duration(max(values))}，最低{duration(min(values))}。"
            if not c.get("bucket") and kind=="时长":
                analysis += f"其中 {values.count(0)} 条记录的有效学习时长为零。"
                if len(values)>1 and sum(values):
                    analysis += f"最高一项占总时长的 {pct(max(values),sum(values))}%。"
                if values.count(0):
                    advice = "请核对零时长人员的学习任务与有效学习记录。"
            if c.get("bucket")=="hour":
                top = max(data,key=lambda r:r[key])
                analysis += f"累计时长最高的时段为{top['日期']} {top['时段']}起的一小时。"
        if c.get("bucket"):
            advice = ""
            if c["bucket"] != "hour" and len(values)>1:
                fmt = duration if key.endswith("有效秒数") else lambda v: f"{v}人"
                analysis = f"{data[0]['日期']}为{fmt(values[0])}，{data[-1]['日期']}为{fmt(values[-1])}。"
        if not values:
            advice = ""
        if kind=="未学" and data:
            days = (end-start).days+1
            analysis = f"所选 {days} 天内，{len(rows)} 名学员没有有效学习、内容完成或复习记录。"
            advice = "建议先核对入学日期与任务安排，再按需提醒。"
        if kind=="总结" and data:
            r=data[0]
            analysis+=f"所选范围共{r['学员数']}人，活跃{r['活跃人数']}人，分配任务{r['已分配']}人次，完成{r['已完成']}人次。"
        if c["compare"] and kind != "报告" and rows:
            changes = [r["变化"] for _,r in rows if r["变化"] is not None]
            analysis += (f"可比较 {len(changes)} 项，上升 {sum(v>0 for v in changes)} 项，下降 {sum(v<0 for v in changes)} 项。"
                         if changes else "没有可比较的同期数据。")
        if kind == "报告":
            suggestions = ["查看历史平均分", "最新有效报告", "近30天六维画像"]
        elif c["group"]:
            suggestions = (["列出这个支部未完成的人", "这个支部的考试通过率"]
                           if c.get("selected") else ["哪个支部最低？", "哪个支部最高？"])
        else:
            suggestions = ["和上个月比较一下", "本月必修任务逾期未完成", "自主练习正确率最低的学员"]
        if kind == "时长" and not c.get("bucket"):
            suggestions = ["近30天每天的学习时长趋势", "学习时段热力图", "各支部学习时长占比"]
        if kind == "未学":
            suggestions = ["这些人的学习任务完成率","这些人的考试通过率"]
        result=dict(answer_text=answer,data=data,filters=filters,analysis=analysis,advice=advice if data else "",
                    source="按北京时间统计有效学习心跳，每次最多20秒，人数按周期去重。" if c.get("bucket") else NOTES.get(kind,"按评估服务当前规则与数据库权重计算，组织按有效学员等权平均"),
                    chart_config=dict(key=key),
                    stats={"有效记录":len(values),"均值":avg(values),"最高":max(values),"最低":min(values)} if values else {},
                    suggested_questions=suggestions)
        result["suggested_questions"] = followup.suggestions(c,data,key,suggestions)
        if c["group"] and len(values)<2:
            result["analysis"] = f"共 {len(rows)} 个组织，{len(values)} 个有有效数据，无法比较高低。"
            result["stats"] = {"有效记录":len(values)}
        if scope is None and stamp==_revision:
            if len(CACHE)>=64:
                CACHE.pop(next(iter(CACHE)))
            CACHE[cache_key]=(before,result,c)
    basis = "按当前条件统计" if not parent else "继承条件查询明细" if c["kind"]=="任务" else "沿用范围重新统计"
    return await save_result(db,user,before,q,c,result,parent,basis,scope)


async def save_result(db,user,before,q,c,result,parent,basis,scope):
    previous = parent.response_data if parent else {}
    if scope is not None:
        if c.get("org") is not None:
            basis += " · 指定组织"
        elif c.get("org_ids"):
            basis += " · 所选组织"
        else:
            basis += " · 本组织及下级组织" if len(scope) > 1 else " · 本组织"
    result = dict(result, basis=basis, turn=previous.get("turn",0 if not parent else 1)+1,
                  parent_id=parent.id if parent else None, parent_question=parent.query_text if parent else "",
                  root_id=(previous.get("root_id") or parent.id) if parent else None)
    kind = c["kind"]
    result = dict(result, chart_config=recommend(q, result["data"], result["chart_config"], kind, NAMES.values()))
    log=AiNlQueryLog(user_id=user.id,query_text=q,query_params=dict(verified=True,context=c,assistant_scope=scope),
                     response_data=result,elapsed_ms=int(1000*(time.monotonic()-before)),is_success=True)
    db.add(log)
    db.info["query_log_only"]=True
    await db.flush()
    rid=log.id
    await db.commit()
    return dict(result,id=rid)
