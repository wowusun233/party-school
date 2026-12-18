"""Translate admin questions into the same leaderboard calls as the mini program."""
import re

from sqlalchemy import select

from app.core.exceptions import BadRequestException
from app.models.organization import Organization
from app.services import record_service

PERIODS = {"day": "今日", "week": "本周", "month": "本月", "all": "总榜"}
BOARD = "小程序积分榜"


TOP = re.compile(r"(?:前|top)(\d+|[零一二两三四五六七八九十百]+)", re.I)
PERIOD_PATTERNS = {
    "all": r"总榜|累计|历史|总排行|总排名",
    "month": r"本月|这个?月|月榜",
    "week": r"本周|这周|这个星期|周榜",
    "day": r"今日|今天|日榜",
}


def top_limit(token: str) -> int:
    digits = {v: i for i, v in enumerate("零一二三四五六七八九")}
    token = token.replace("两", "二")
    if token.isdecimal():
        value = int(token)
    elif token in ("一百", "百"):
        value = 100
    elif token in digits:
        value = digits[token]
    elif re.fullmatch("[一二三四五六七八九]?十[一二三四五六七八九]?", token):
        tens, ones = token.split("十")
        value = digits.get(tens, 1) * 10 + digits.get(ones, 0)
    else:
        value = 0
    if not 1 <= value <= 100:
        raise BadRequestException("请指定前 1 至 100 名")
    return value


def wants_board(q, other_metric, previous):
    if re.search(r"积分|经验值|个人榜|支部榜|组织榜", q):
        return True
    if other_metric:
        return False
    return bool(re.search(r"排行榜|排名榜|排行|排名|周榜|月榜|日榜|总榜", q) or
                previous and (TOP.search(q) or re.search(
                    r"今天|今日|本周|这周|这个星期|本月|这个?月|全部|全校|组织|支部|个人|学员|累计|上周|昨天|上个?月", q)))


async def board_plan(db, user, body, q, old, aliases):
    periods = [k for k, pattern in PERIOD_PATTERNS.items() if re.search(pattern, q)]
    if len(periods) > 1 or re.search(
        r"同比|环比|对比|比较|昨天|昨日|上周|上个?月|近.+[天日月周]|今年|学期|\d{4}[-年]|\d+月|倒数|最低", q
    ):
        raise BadRequestException("小程序积分榜支持今日、本周、本月、总榜，请选择一个周期查看正序名次")
    period = periods[0] if periods else ("all" if "总积分榜" in q else old.get("period", "week"))
    top = TOP.search(q)
    limit = top_limit(top[1]) if top else old.get("limit", 50)
    orgs = dict((await db.execute(select(Organization.id, Organization.name))).all())
    matches = [(len(a), oid) for oid, name in orgs.items() for a in aliases(name)
               if len(a) >= 2 and a in q]
    oid = old.get("org")
    group = old.get("group", False)
    if re.search("全校|全部|所有|各支部|各组织", q):
        oid = None
    if re.search("个人|学员|成员", q):
        group = False
    if matches or body.org_id is not None:
        ids = sorted({i for length, i in matches if length == max(matches)[0]})
        if len(ids) > 1 and not body.org_id:
            return {}, [dict(org_id=i, label=orgs[i]) for i in ids], body.query_text
        oid, group = body.org_id if body.org_id is not None else ids[0], False
    elif re.search("本组织|本支部|我们支部", q):
        oid, group = user.org_id, False
        if not oid:
            raise BadRequestException("当前管理员未绑定组织，请指定组织名称或查询全部个人榜")
    elif re.search(r"第?[一二三四五六七八九十\d]+党?支部", q):
        raise BadRequestException("未匹配到支部，请输入完整组织名称")
    elif re.search("支部|组织|人均", q) and not re.search("个人|学员|成员", q):
        oid, group = None, True
    if oid is not None and oid not in orgs:
        raise BadRequestException("组织不存在")
    return dict(kind=BOARD, period=period, group=group, org=oid, limit=limit), [], body.query_text


async def board_result(db, user, c):
    period, limit = c["period"], c["limit"]
    filters = ["微信小程序", PERIODS[period]]
    if c["group"]:
        board = await record_service.get_org_leaderboard(db, user, period, limit)
        data = [dict(名次=r["rank"], 组织=r["org_name"], 人均积分=r["avg_points"],
                     总积分=r["total_points"], 人数=r["member_count"],
                     学习分钟=r["total_minutes"], 完成篇数=r["completed_count"]) for r in board["entries"]]
        name, key, count, unit = "组织", "人均积分", board["total_orgs"], "个支部"
        filters.append("支部榜")
        rule = "按人均积分排名，包含零分成员。同分时依次按总积分降序、组织编号升序排列。"
        switch = "查看个人榜"
    else:
        oid = c.get("org")
        board = await record_service.get_leaderboard(db, user, period, "org" if oid else "all", limit, org_id=oid)
        data = [dict(名次=r["rank"], 学员=r["real_name"], 组织=r["org_name"] or "未分组",
                     积分=r["points"], 学习分钟=r["study_minutes"], 完成篇数=r["completed_count"])
                for r in board["entries"]]
        name, key, count, unit = "学员", "积分", board["total_users"], "人"
        filters.extend(["个人榜", (await db.scalar(select(Organization.name).where(Organization.id == oid)))
                        or "指定组织" if oid else "全部"])
        rule = "按个人积分排名。同分时依次按有效学习秒数降序、用户编号升序排列。"
        switch = "查看支部榜"
        c["members"] = [r["user_id"] for r in board["entries"]]
    answer = f"共 {count} {unit}上榜，显示前 {len(data)} 名。" if data else "当前范围没有上榜记录。"
    stats = {"上榜支部" if c["group"] else "上榜人数": count}
    if data:
        if data[0][key] > 0:
            answer += f"第一名是 **{data[0][name]}**，{key}为 **{data[0][key]}**。"
        else:
            answer += "当前榜单积分均为 0。"
        stats["最高" + key] = data[0][key]
    chart = dict(type="horizontal", x_field=name, key=key, title=" · ".join(filters),
                 period=period, limit=limit, board="org" if c["group"] else "personal")
    if c.get("org") is not None:
        chart["scoped"] = True
    if c["group"]:
        chart["org_by_rank"] = {str(r["rank"]): r["org_id"] for r in board["entries"]}
    return dict(answer_text=answer, data=data, filters=filters, stats=stats,
                chart_config=chart,
                analysis=rule, advice="", source=f"在用学员及支部书记参与。个人积分 = 完成篇数 × {record_service.POINTS_PER_COMPLETION} + 有效学习整分钟数。按北京时间统计。",
                suggested_questions=[switch, "看本月前10名" if period != "month" else "看本周前10名", "查看总榜"])
