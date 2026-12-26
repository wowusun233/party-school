"""修订候选和练习草案。默认禁用模型，单独验证本地向量路径和降级。"""
import json

import numpy as np
import pytest

from ai_models import embedding
from app.services import policy_analysis as pa


OLD = "第一条 普通请假应至少提前3天提交。经批准免除时限的除外。"
NEW = "第二条 普通请假应至少提前5天提交。经批准免除时限的除外。"
BASE = "未获豁免时，普通请假提前3天提交符合时限要求。"
SOCIAL = "第一百三十七条 违背社会公序良俗，在公共场所有不当行为，造成不良影响的，给予警告或者严重警告处分。"
REVISED = "第一百五十三条 违背社会公序良俗，在公共场所、网络空间有不当言行，造成不良影响的，给予警告或者严重警告处分。"


def question(stem, answer="正确", id=1):
    return dict(id=id, question_type="true_false", stem=stem, answer=answer, options=[], analysis="原解析")


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    monkeypatch.setattr(embedding, "embedding_available", lambda: False)


def test_html_markdown_articles_subparagraphs_and_structural_headings():
    md = "---\nfoo: bar\n---\n# 试行办法\n## 第一章 总则\n- **第一条** 甲。\n- （一）下文。\n第二条 乙。"
    html = "<style>不可见</style><p><b>第一条</b>甲。<br>（一）下文。</p><p>第二条&nbsp;乙。</p>"
    assert pa._parse(md) == pa._parse(html) == [("第一条", "甲。\n（一）下文。"), ("第二条", "乙。")]
    assert pa.analyze(md, html, [])["changes"] == []
    assert pa._parse("第一章 总则\n无条号的材料。\n继续说明。")[0] == ("第一章第1段", "无条号的材料。")
    assert len(pa._parse("第一条 甲。第二条 乙。")) == 2


def test_bge_and_failure_fallback(monkeypatch):
    monkeypatch.setattr(embedding, "embedding_available", lambda: True)
    monkeypatch.setattr(embedding, "encode_documents", lambda docs: np.ones((len(docs), 1)))
    report = pa.analyze(OLD, NEW, [])
    assert "BGE" in report["method"] and report["changes"][0]["score"] > .9

    def broken(docs):
        raise RuntimeError("模型损坏")

    monkeypatch.setattr(embedding, "encode_documents", broken)
    assert "BGE" not in pa.analyze(OLD, NEW, [])["method"]


def test_alignment_skips_gaps_does_not_match_by_number():
    original = "第一条 对培训教师进行资格审查。\n第二条 学员每月提交心得。\n第三条 校车按时出发。"
    revised = "第一条 图书馆开馆时间。\n第二条 对培训教师进行资格审查。\n第三条 学员每月提交心得。"
    changes = pa.analyze(original, revised, [])["changes"]
    assert [(c["old_label"], c["new_label"]) for c in changes] == [
        ("", "第一条"), ("第一条", "第二条"), ("第二条", "第三条"), ("第三条", "")]
    assert changes[1]["kind"] == "条号调整"
    for change in (changes[0], changes[-1]):
        candidate = pa.suggest(question(BASE), change)
        assert not candidate["group"] and candidate["proposal"]["answer"] == "正确"
        assert "缺少" in candidate["reason"]


def test_numeric_waiver_and_minimal_pairs():
    q = question(BASE)
    report = pa.analyze(OLD, NEW, [q, question("地球围绕太阳公转。", id=2)])
    json.dumps(report)
    [change] = report["changes"]
    assert change["diff"] == [{"old": "3", "new": "5"}]
    [c] = report["candidates"]
    assert c["proposal"]["answer"] == "错误"
    assert q["answer"] == "正确" and c["proposal"]["stem"] == q["stem"]
    a, b, contrast = c["group"]
    assert a["answer"] == b["answer"] == "错误" and contrast["answer"] == "正确"
    assert a["stem"].replace("未获", "已获") == contrast["stem"]
    assert all(x["analysis"] and "3天" in x["stem"] for x in c["group"])
    assert "4天" in c["delayed"]["stem"] and c["delayed"]["answer"] == "错误"
    assert "答案不变" in pa.suggest(question(BASE.replace("未获", "已获")), change)["reason"]


def test_chinese_numeric_upper_bound_inclusive():
    old, new = "培训活动每期人数不得超过五十人。", "培训活动每期人数不得超过四十人。"
    change = pa.analyze(old, new, [])["changes"][0]
    assert pa.suggest(question("培训活动每期50人符合人数要求。"), change)["proposal"]["answer"] == "错误"
    assert "答案不变" in pa.suggest(question("培训活动每期40人符合人数要求。"), change)["reason"]


@pytest.mark.parametrize("stem", [BASE.replace("未获豁免时，", ""), BASE.replace("3天", "3小时"),
                                  BASE.replace("3天", "3天或4天"), BASE.replace("符合", "不符合"),
                                  BASE.replace("3天", "3.5天"), BASE.replace("3天", "-3天")])
def test_ambiguous_facts_do_not_rewrite(stem):
    change = pa.analyze(OLD, NEW, [])["changes"][0]
    c = pa.suggest(question(stem), change)
    assert c["proposal"]["answer"] == "正确" and c["proposal"]["analysis"] == "原解析"
    assert "人工" in c["reason"]


def test_only_changed_literal_reverses_answer_and_historical_questions_stay():
    q = "关于违背社会公序良俗的条款明确列举了“网络空间”。"
    report = pa.analyze(SOCIAL, REVISED, [
        question(q, "错误"), question(q.replace("网络空间", "公共场所"), id=2),
        question("2018年版" + q, "错误", id=3), question(q, "正确", id=4),
        question(q.replace("明确列举了", "未明确列举"), id=5)])
    changed, same, dated, mismatch, negative = report["candidates"]
    assert changed["proposal"]["answer"] == "正确" and "逐字" in changed["reason"]
    assert [item["answer"] for item in changed["group"]] == ["正确", "正确", "错误"]
    assert "答案不变" in same["reason"] and not same["group"]
    assert dated["proposal"]["answer"] == "错误" and not dated["group"]
    assert "不一致" in mismatch["reason"] and not mismatch["group"]
    assert negative["proposal"]["answer"] == "错误"


def test_multichoice_and_manual_link_never_silently_change_key():
    q = dict(question("社会公序良俗条款的适用范围是什么？", "A,B"),
             question_type="multi_choice", options=[{"key": "A", "text": "公共场所"},
                                                    {"key": "B", "text": "网络空间"}])
    change = pa.analyze(SOCIAL, REVISED, [])["changes"][0]
    draft = pa.suggest(q, change)
    assert draft["proposal"]["options"] == q["options"] and draft["proposal"]["answer"] == "A,B"
    assert "人工" in draft["reason"] and len(draft["group"]) == 3
    assert not pa.suggest(q, dict(change, score=.1))["group"]


def test_invalid_or_excessive_input():
    for text in ("<script>正文</script>", "甲\n" * 501):
        with pytest.raises(ValueError):
            pa.analyze(text, NEW, [])
