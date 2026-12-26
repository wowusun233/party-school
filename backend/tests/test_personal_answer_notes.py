"""学员问答的末尾说明。所有查询使用本地替身。"""
import asyncio
from datetime import date, datetime
from types import SimpleNamespace as Obj
from unittest.mock import AsyncMock, patch

from app.services import personal_learning as learning


def ask(question, db=None, *, retrieve=None, targets=()):
    return asyncio.run(learning.personal_answer(
        db, Obj(id=7, org_id=3), [{"role": "user", "content": question}],
        (), targets, None, None, retrieve,
    ))


def split_note(reply):
    body, note = reply.split("\n\n温馨提示\n")
    assert body.strip() and note.strip()
    return body, note


def test_exam_table_is_contiguous_and_zero_scores_are_visible():
    rows = [("考试", datetime(2026, 1, 3), 0, 50, False)] * 9
    db = Obj(execute=AsyncMock(return_value=Obj(all=lambda: rows)))
    summary = {"completed_tests": 1, "avg_score": 0, "pass_rate": 0}
    with patch.object(learning, "exam_summary", AsyncMock(return_value=summary)):
        reply, _, actions = ask("我的考试成绩", db)
    body, note = split_note(reply)
    assert "平均 0 分" in body and "通过率 0%" in body
    assert body.split("考试及日期｜得分/满分｜结果\n")[1].splitlines() == ["考试 2026-01-03｜0/50｜未通过"] * 8
    assert "最高有效成绩" not in body and "重考" not in body
    assert "最高有效成绩" in note and "重考" in note and "最近8次" in note
    assert actions[0]["label"] == "考试记录"


def test_report_keeps_evidence_and_advice_before_a_single_note():
    details = [
        dict(name=name, weight=weight, effective_weight=effective, status="样本不足",
             metrics=["记录 1 次"], advice="建议复习" + name)
        for name, weight, effective in [("学习投入度", 40, 50), ("任务完成度", 40, 50), ("考试表现力", 20, 0)]
    ]
    current = Obj(id=4, composite_score=20, evaluation_period_start=date(2026, 2, 1),
                  evaluation_period_end=date(2026, 2, 7), evidence=dict(details=details, denominator=80),
                  comments="样本不足。期间有效学习 10 分钟。本期暂无有效正式考试成绩。建议关注任务完成度。")
    previous = Obj(id=3, composite_score=16, evaluation_period_start=date(2026, 1, 1),
                   evaluation_period_end=date(2026, 1, 7))
    db = Obj(scalars=AsyncMock(return_value=Obj(all=lambda: [current, previous])))
    checked = {4: {"学习投入度": 40, "任务完成度": 0, "考试表现力": None}}
    with patch.object(learning, "report_dimensions", AsyncMock(return_value=(checked, {}))):
        reply, _, _ = ask("解读评估报告，列出两点", db)
        missing, _, _ = ask("评估报告的考试表现力", db)
    body, note = split_note(reply)
    assert "较上次 +4.0 分" in body and "任务完成度｜0｜50%" in body
    assert "期间有效学习 10 分钟" in body and "建议关注任务完成度" in body
    assert "建议复习学习投入度" in body and "建议复习任务完成度" in body
    assert all(s not in body for s in ("记录较少", "不计分", "样本不足", "暂无有效正式考试成绩", "请留意"))
    assert all(s in note for s in ("请留意", "不计分", "暂无有效正式考试成绩", "「任务完成度」", "「学习投入度」"))
    assert note.count("记录较少") == 1
    assert "考试表现力暂无有效数据" in split_note(missing)[0]


def test_tasks_show_zero_but_explain_missing_progress_last():
    tasks = [dict(id=i, title=f"阅读{i}", is_mandatory=True, end_date=None,
                  task_state=dict(code="active", label="进行中"), my_progress_percent=0 if i else None)
             for i in range(9)]
    with patch.object(learning, "task_list", AsyncMock(return_value=tasks)):
        reply, _, actions = ask("我的学习任务")
    body, note = split_note(reply)
    assert "《阅读0》" in body and "《阅读8》" not in body and body.count("完成0%") == 7
    assert "前8项" in note and "第1项" in note and actions[-1] == learning.LEARN


def test_recommendation_reasons_and_quotes_precede_notes():
    reason = "近90天「理论」练习中，4次作答有2次答错（不含已掌握题目）。"
    row = dict(title="资料", content_id=12, content_type="article", progress_percent=0, task_id=None,
               remaining_seconds=60, studied_seconds=0, read_ratio=0, is_completed=False,
               reason=reason, evidence=[reason], task_state=None)
    quote = {"content_id": 12, "text": "原文中的样本不足。"}
    with patch.object(learning, "recommend", AsyncMock(return_value=([row], [], {}))):
        reply, sources, _ = ask("为什么推荐这篇资料", targets=(12,), retrieve=AsyncMock(return_value=("原文", [quote])))
        fallback, _, _ = ask("根据评估报告推荐党史资料", retrieve=AsyncMock(return_value=(None, [])))
    body, note = split_note(reply)
    assert "2次答错" in body and body.endswith("原文摘录 [1]\n" + quote["text"]) and sources == [quote]
    assert "不含已掌握" not in body and "不含已掌握" in note
    body, note = split_note(fallback)
    assert body.startswith("1. 《资料》") and "暂无有效评估维度" in note and "知识库查询失败" in note


def test_ranking_and_explanations_keep_direct_answers_first():
    mine = dict(my_rank=3, total_users=14, my_completed=2, my_study_minutes=10, my_points=30)
    branch = dict(my_org_rank=1, my_org_points=90)
    with patch.object(learning.record_service, "get_leaderboard", AsyncMock(return_value=mine)), \
         patch.object(learning.record_service, "get_org_leaderboard", AsyncMock(return_value=branch)):
        reply, _, _ = ask("我本周积分排名多少")
    body, note = split_note(reply)
    assert "你排第3" in body and "支部按人均积分排第1" in body and "积分相同" in note
    reply, _, _ = ask("我本次考试排名多少")
    assert "不代表考试排名" in split_note(reply)[1]
    report = Obj(evaluation_period_start=date(2026, 1, 1), evaluation_period_end=date(2026, 1, 7), composite_score=0)
    stats = dict(evaluation_rank=None, org_total=14, evaluation_count=1)
    with patch.object(learning, "organization_stats", AsyncMock(return_value=stats)):
        reply, _, _ = ask("我的评估排名", Obj(scalar=AsyncMock(return_value=report)))
    body, note = split_note(reply)
    assert body.startswith("本期暂无评估排名") and "报告不足" in note
    assert ask("为什么推荐这篇资料")[0].startswith("请点推荐卡片")
