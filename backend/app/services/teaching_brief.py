"""Select a weekly teaching priority. Only the statistics service supplies facts."""
import asyncio
import json
import logging

logger = logging.getLogger(__name__)

# Both automatic and model-assisted recommendations are grounded in these checks.
_CHECKS = {
    "tasks": {
        "schedule": "先核对影响人数最多的任务，查看是否刚下发、延期，或更换了学习材料。",
        "roster": "先核对两期任务和应学名单的变化，再判断是否需要提醒。",
    },
    "inactivity": {
        "sync": "先核对学习记录是否同步，再确认学员能否看到任务。",
        "access": "抽查任务的可见范围和截止时间，确认学员可以打开材料后再考虑提醒。",
    },
    "practice": {
        "option": "对照高频误选项、解析和关联教材，核实是否需要补充讲解。",
        "question": "核对题目版本与解析，排除题意不清的情况，再用同知识点的新题巩固。",
    },
    "coverage": {
        "participation": "先了解练习是否已开放、学员是否有时间参与。现有记录仅反映参与情况。",
    },
    "empty": {"wait": "普通练习按每人每题本周的首次有效作答统计，正式考试另计。"},
}


def _percent(n: int, d: int) -> str:
    return f"{100 * n / d:.1f}".removesuffix(".0") + "%"


def _candidates(data: dict) -> dict:
    tasks, idle, practice = data["tasks"], data["inactivity"], data["practice"]
    result = {}
    total, done = tasks["total"], tasks["done"]
    prev = tasks["previous_total"]
    delta = round(100 * (done / total - tasks["previous_done"] / prev), 1) if total and prev else None
    if total:
        if delta is None:
            text = f"本周必修任务已完成 {done}/{total} 人次，上周同期没有可比较的任务。"
        elif delta == 0:
            text = f"必修任务完成率为 {_percent(done, total)}，与上周同期持平。"
        else:
            text = f"必修任务完成率较上周同期{'下降' if delta < 0 else '提高'} {abs(delta):g} 个百分点。"
        result["tasks"] = (text, None, "roster" if tasks["changed"] else "schedule")
    if idle["count"]:
        result["inactivity"] = (f"有 {idle['count']} 名学员仍有在学任务，近 7 天没有有效学习记录。", None, "sync")
    topics = [t for t in practice["topics"] if t["attempts"] and not t["limited"]
              and not practice["limited"] and t["id"] != "category:0"]
    if topics:
        topic = min(topics, key=lambda t: (t["correct"] / t["attempts"], -t["attempts"]))
        result["practice"] = (f"「{topic['name']}」首答正确率为 {_percent(topic['correct'], topic['attempts'])}，"
                              f"共 {topic['participants']} 人作答。", topic["id"], "option")
    elif practice["participants"]:
        result["coverage"] = (f"本周 {data['members']} 人中有 {practice['participants']} 人参加了普通练习。",
                              None, "participation")
    if not result:
        headline = "本周没有必修任务，普通练习暂无有效作答。" if data["members"] else "当前范围内暂无学员。"
        result["empty"] = (headline, None, "wait")
    # A decline takes precedence. Do not let a stable completion rate hide an actionable issue.
    if "tasks" in result and (delta is None or delta >= 0):
        result["tasks"] = result.pop("tasks")
    return result


def _render(candidates, focus, check, source):
    text, topic_id, _ = candidates[focus]
    return dict(focus=focus, topic_id=topic_id, headline=text,
                advice=_CHECKS[focus][check], source=source)


def brief(data: dict) -> dict:
    candidates = _candidates(data)
    focus = next(iter(candidates))
    return _render(candidates, focus, candidates[focus][2], "local")


async def _select(payload: dict) -> dict | None:
    from ai_models.service import _get_client, get_model, settings
    if not settings.DEEPSEEK_API_KEY:
        return None
    response = await _get_client().chat.completions.create(
        model=get_model(), temperature=0, max_tokens=120,
        messages=[
            {"role": "system", "content": (
                "你协助管理员安排教学核查。综合比较必修完成率、未学习人数和练习覆盖，"
                "优先核查能够解释多处变化的问题。名单或任务有变时先核对口径。"
                "只输出JSON对象，focus选择checks中的一项，check选择其下的一个键。"
                "不要推断个人情况，不得归因。")},
            {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
        ],
    )
    return json.loads(response.choices[0].message.content or "{}")


async def interpret(data: dict) -> dict:
    """Explicit opt-in. Never transmit names, user text, questions, identifiers or raw events."""
    candidates = _candidates(data)
    if set(candidates) <= {"empty", "coverage"}:
        return brief(data)
    tasks, idle, practice = data["tasks"], data["inactivity"], data["practice"]
    payload = {
        "checks": {k: _CHECKS[k] for k in candidates},
        "completion": {k: tasks[k] for k in ("done", "total", "previous_done", "previous_total", "changed")},
        "inactivity": {k: idle[k] for k in ("count", "eligible")},
        "participation": [practice["participants"], data["members"]],
    }
    if "practice" in candidates:
        topic = next(t for t in practice["topics"] if t["id"] == candidates["practice"][1])
        payload["practice"] = {k: topic[k] for k in ("attempts", "correct", "participants")}
    try:
        choice = await asyncio.wait_for(_select(payload), timeout=8)
        if isinstance(choice, dict):
            focus, check = choice.get("focus"), choice.get("check")
            if isinstance(focus, str) and focus in candidates and isinstance(check, str) and check in _CHECKS[focus]:
                return _render(candidates, focus, check, "ai")
    except Exception as exc:
        logger.info("Weekly recommendation unavailable (%s)", type(exc).__name__)
    return brief(data)
