"""Choose a view from the verified metric, then validate explicit chart requests."""
import re

TYPES = {"分组柱状图":"grouped", "堆叠柱状图":"stacked", "环形图":"ring", "圆环图":"ring",
         "饼图":"pie", "玫瑰图":"rose", "棒棒糖图":"dot", "条形图":"horizontal", "柱状图":"bar",
         "雷达图":"radar", "热力图":"heatmap", "折线图":"line", "面积图":"area", "仪表盘":"gauge", "表格":"table"}
ADDITIVE = {"积分","总积分","学习分钟","完成篇数","人数","有效秒数","逾期项","参与学习"}


def recommend(q, rows, config, kind, dimensions):
    key = config["key"]
    requested = next((v for k,v in TYPES.items() if k in q), None)
    n = len(rows)
    valid = [r[key] for r in rows if isinstance(r.get(key), (int, float))]
    profile = kind == "画像" and n == 1
    dims = sum(rows[0].get(k) is not None for k in dimensions) if profile else 0
    compare = any(r.get("对照期") is not None for r in rows)
    time = bool(n and "日期" in rows[0])
    heat = time and "时段" in rows[0]
    stack = bool(n and "待完成" in rows[0] and not compare)
    share = (key in ADDITIVE and not compare and not time and len(valid) == n and n <= 8
             and all(v >= 0 for v in valid) and sum(v > 0 for v in valid) >= 2)
    allowed = {"table"}
    if valid or compare or dims:
        allowed.update(("horizontal","bar"))
        if not compare and not time:
            allowed.add("dot")
        if time and n > 32:
            allowed.discard("horizontal")
        if compare:
            allowed.add("grouped")
        if stack:
            allowed.add("stacked")
        if share:
            allowed.update(("pie","rose","ring"))
        if time and n > 1 and not heat:
            allowed.update(("line","area"))
        if heat:
            allowed = {"table","heatmap"}
        if dims >= 3 and not compare:
            allowed.add("radar")
        if n == 1 and key.endswith("%") and not compare:
            allowed.add("gauge")
    ranking = config.get("board") or re.search("排名|排行|前十|前[0-9]+名|最高|最低",q)
    if allowed == {"table"}:
        mode, reason = "table", "没有可绘制的有效数值，保留原始记录。"
    elif kind in ("任务","未学") or re.search("名单|明细|列出|哪些人",q):
        mode, reason = "table", "逐条核对人员或任务时，表格保留完整字段。"
    elif heat:
        mode, reason = "heatmap", "按北京时间比较一周内各时段的学习时长。"
    elif time and n > 1:
        mode, reason = ("area" if "累计" in key else "line"), "按时间顺序展示整个查询周期的变化。"
    elif compare:
        mode, reason = "grouped", "同一对象的本期和对照期数据并列显示。"
    elif profile:
        mode, reason = ("radar" if dims >= 3 else "horizontal"), f"仅展示有数据的 {dims} 个维度，至少三维可绘制雷达图。"
    elif "gauge" in allowed:
        mode, reason = "gauge", "单项百分比适合显示在 0 到 100 的刻度上。"
    elif stack and re.search("构成|分布|状态|堆叠", q):
        mode, reason = "stacked", "已完成、待完成和逾期任务人次互不重复。"
    elif n == 1 and not ranking:
        mode, reason = "card", "单条结果直接展示指标值。"
    elif share and re.search("占比|份额|构成|比例", q):
        mode, reason = "pie", "各项数值可相加，扇区表示各项占总量的比例。"
    elif ranking or n > 6 or any(len(str(next(iter(r.values())))) > 8 for r in rows):
        mode = "dot" if key == "考试均分" and ranking else "horizontal"
        reason = "横向排列便于对照名称和数值。"
    else:
        mode, reason = "bar", "用柱高比较不同对象的同一指标。"
    if not valid and not compare and not dims:
        return dict(config, type="table", reason=reason, allowed=["table"])
    if requested in allowed:
        mode, reason = requested, "按提问中指定的展示方式显示。"
    elif requested or (re.search("占比|份额",q) and not share):
        reason = ("占比图需要 2 至 8 个完整、非负、可相加的类别，至少两项为正。" if
                  requested in ("pie","ring","rose") or not requested else "指定图形与当前数据不匹配。") + reason
    return dict(config, type=mode, reason=reason, profile=profile and not compare,
                temporal=time, allowed=sorted(allowed))
