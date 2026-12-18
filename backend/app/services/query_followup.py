"""Derived operations on authorized query snapshots. Row identities stay on the server."""
import re

from app.core.exceptions import BadRequestException
from app.services.chart_recommender import TYPES
from app.services.learning_metrics import avg, duration


def selected_indices(parent, requested):
    size = len(parent.response_data["data"])
    if requested is None:
        return list(range(size))
    if not requested or len(set(requested)) != len(requested) or any(i < 0 or i >= size for i in requested):
        raise BadRequestException("筛选范围已失效，请重新选择")
    return requested


def scope(context, indices):
    ids = context.get("row_ids", [])
    if not indices or not context.get("entity") or max(indices) >= len(ids):
        raise BadRequestException("当前结果无法定位人员或组织，请重新查询明细")
    return list(dict.fromkeys(ids[i] for i in indices))


def suggestions(c, rows, key, fallback):
    valid = [r[key] for r in rows if r.get(key) is not None]
    if c.get("bucket"):
        return fallback
    if not rows and c["kind"] in ("完成","任务","时长","考试","练习"):
        return ["近30天各支部学习完成率", "本月各支部学习时长"]
    if c.get("group"):
        items = []
        if len(set(valid)) > 1:
            items += ["哪个支部最低？", "哪个支部最高？"]
        if 0 < len(valid) < len(rows):
            items.append("列出暂无数据的组织")
        if c["kind"] == "完成" and any(r.get("已分配", 0) > r.get("已完成", 0) for r in rows):
            items.append("列出这个支部未完成的人" if len(rows) == 1 else "列出这些组织未完成的人")
            if any(v < 60 for v in valid) and len(valid) > 1:
                items.append("完成率低于60%的组织")
        if rows and c["kind"] != "考试":
            items.append("这个支部的考试通过率" if len(rows) == 1 else "这些组织的考试通过率")
        return items + ["和上个月比较一下"]
    if c.get("members") and c["kind"] in ("任务", "未学", "考试", "时长", "练习", "完成"):
        return [s for k,s in (("时长","这些人的学习时长"),("考试","这些人的考试成绩"),
                               ("完成","这些人的学习任务完成率")) if k != c["kind"]] + fallback[:2]
    return fallback


def derive(parent, indices, q):
    src = parent.response_data
    c = parent.query_params["context"].copy()
    config = src.get("chart_config") or {}
    key = config.get("key")
    if not key:
        return None
    chart = re.fullmatch(r"(?:请|帮我|用|改成|换成|切换到|换|看|查看|以|显示|展示|一下|[，。？！、]|" +
                         "|".join(TYPES) + ")+", q) and any(t in q for t in TYPES) and "热力图" not in q
    command = re.sub(r"[？?。！]$", "", q)
    prefix = r"(?:请|帮我|查看|列出|显示|只看|这几个|这些|按|当前|的|结果|中|哪个|哪些|支部|组织|学员|谁|数据|排名|排在|人|一下|有|是|那|呢)*"
    field = {"任务完成率%":"(?:任务|学习)?完成率", "通过率%":"(?:考试)?通过率",
             "有效秒数":"学习时长|时长", "正确率%":"(?:练习)?正确率"}.get(key, re.escape(key))
    op = re.fullmatch(prefix + "(?:" + field + ")?" + prefix +
                      r"(最低|最高|最多|最少|从低到高|从高到低|升序|降序|平均值?|均值|前[一二三四五六七八九十\d]+|去掉没有数据|仅看有效数据|暂无数据|低于\d+%|为什么这么低|为什么这么高|为什么这么差)" +
                      r"(?:的|名|个|人|支部|组织|学员|有|哪些|是多少|排序|呢|吗|了|是|多少)*", command)
    if not chart and not op:
        return None
    action = "切换图表" if chart else op[1]
    if config.get("board") and action.startswith("前") and len(indices)==len(src["data"]):
        return None
    if "支部" in command and c.get("entity") != "org":
        return None
    data = src["data"]
    valid = [i for i in indices if data[i].get(key) is not None]
    chosen = indices
    note = ""
    if action in ("最低","最高","最多","最少"):
        if len(valid) < 2:
            note = f"仅有 {len(valid)} 条有效记录，无法比较高低。"
        else:
            value = (min if action in ("最低","最少") else max)(data[i][key] for i in valid)
            chosen = [i for i in valid if data[i][key] == value]
            note = f"{len(chosen)} 项并列{action}。" if len(chosen)>1 else f"{action}项为{next(iter(data[chosen[0]].values()))}。"
    elif action.startswith("前") or action in ("从低到高","从高到低","升序","降序"):
        chosen = sorted(valid, key=lambda i:data[i][key], reverse=action not in ("从低到高","升序"))
        if action.startswith("前"):
            n = action[1:]
            count = int(n) if n.isdigit() else "一二三四五六七八九十".find(n)+1
            if count < 1:
                raise BadRequestException("请指定有效的排名数量")
            if len(chosen)>count:
                chosen = [i for i in chosen if data[i][key]>=data[chosen[count-1]][key]]
        else:
            chosen += [i for i in indices if i not in valid]
    elif action.startswith("低于"):
        if not key.endswith("%"):
            raise BadRequestException("当前指标不是百分比")
        chosen = [i for i in valid if data[i][key] < int(action[2:-1])]
    elif action == "暂无数据":
        chosen = [i for i in indices if i not in valid]
    elif action in ("去掉没有数据","仅看有效数据"):
        chosen = valid
    elif action.startswith("为什么"):
        if key != "任务完成率%":
            raise BadRequestException("当前结果没有原因明细，请先查询任务完成率")
        total = sum(data[i]["已分配"] for i in indices)
        done = sum(data[i]["已完成"] for i in indices)
        note = f"已分配 {total} 人次，完成 {done} 人次，未完成 {total-done} 人次。具体原因需核实任务明细。"
    rows = [data[i] for i in chosen]
    nums = [r[key] for r in rows if r.get(key) is not None]
    if c.get("entity"):
        c["row_ids"] = [c["row_ids"][i] for i in chosen]
        unique = list(dict.fromkeys(c["row_ids"]))
        if c["entity"] == "org":
            c["selected"] = unique[0] if len(unique)==1 else None
        else:
            c["members"] = unique
    stats = {"有效记录":len(nums)}
    if nums:
        if len(nums)>1 or not c.get("group"):
            stats.update(均值=avg(nums),最高=max(nums),最低=min(nums))
        value = avg(nums) if len(nums)>1 else nums[0]
        display = duration(round(value)) if key.endswith("有效秒数") else str(value)+("%" if key.endswith("%") else "")
        note += f"{key.replace('有效秒数','学习时长').rstrip('%')}{'的行均值' if len(nums)>1 else ''}为 {display}。"
    else:
        note += "当前范围暂无有效数据。"
    labels = list(src.get("filters", []))
    if c.get("entity") == "org" and len(rows)==1 and rows[0]["组织"] not in labels:
        labels.append(rows[0]["组织"])
    if c.get("entity")=="user" and rows:
        labels.append(f"所选 {len(c['members'])} 人")
    result = dict(data=rows, answer_text=note, analysis=f"基于 {len(indices)} 条快照记录，保留 {len(rows)} 条，空值不参与计算。",
                  source=src.get("source",""), filters=labels, stats=stats,
                  chart_config=dict(config), suggested_questions=suggestions(c,rows,key,[]))
    if c.get("entity") and 0 < len(chosen) < len(indices):
        result["suggested_questions"].append("查看剩下的组织" if c["entity"]=="org" else "查看剩下的人")
    return c, result
