"""Unit tests for suggestion parsing, normalization, and dedupe helpers."""

import pytest

from ai_models.service import filter_suggestions, normalize_question, parse_suggestions
from ai_models.service import template_suggestions


class TestParseSuggestions:
    def test_plain_json_array(self):
        content = '["三支部上月学习完成率", "各支部本月通过率", "今年内容浏览量前十"]'
        assert parse_suggestions(content) == [
            "三支部上月学习完成率", "各支部本月通过率", "今年内容浏览量前十",
        ]

    def test_json_array_inside_code_fence(self):
        content = '```json\n["问题A", "问题B"]\n```'
        assert parse_suggestions(content) == ["问题A", "问题B"]

    def test_json_embedded_in_prose(self):
        content = '好的，这是推荐：\n["问题A", "问题B"]\n希望对你有帮助。'
        assert parse_suggestions(content) == ["问题A", "问题B"]

    def test_numbered_lines_fallback(self):
        content = "1. 三支部上月学习完成率\n2. 各支部本月通过率"
        assert parse_suggestions(content) == ["三支部上月学习完成率", "各支部本月通过率"]

    def test_bullet_lines_fallback(self):
        content = "- 近 30 天活跃趋势\n* 各支部学习时长排名"
        assert parse_suggestions(content) == ["近 30 天活跃趋势", "各支部学习时长排名"]

    def test_raises_on_garbage(self):
        with pytest.raises(ValueError):
            parse_suggestions("抱歉，我无法生成相关内容。")

    def test_empty_items_are_dropped(self):
        content = '["", "有效问题", "  "]'
        assert parse_suggestions(content) == ["有效问题"]


class TestNormalizeQuestion:
    def test_trim_and_collapse_spaces(self):
        assert normalize_question("  三支部  学习  完成率  ") == "三支部 学习 完成率"

    def test_chinese_unchanged(self):
        assert normalize_question("三支部学习完成率") == "三支部学习完成率"


class TestFilterSuggestions:
    def test_removes_excluded_and_blanks(self):
        result = filter_suggestions(
            ["", " 三支部学习完成率 ", "近30天活跃趋势"],
            exclude=["三支部学习完成率"],
        )
        assert result == ["近30天活跃趋势"]

    def test_removes_inner_duplicates_keeps_order(self):
        result = filter_suggestions(["A问题", "A 问题", "B问题"], exclude=[])
        assert result == ["A问题", "B问题"]

    def test_default_limit_is_four(self):
        result = filter_suggestions(["q1", "q2", "q3", "q4", "q5"], exclude=[])
        assert result == ["q1", "q2", "q3", "q4"]

    def test_custom_limit(self):
        result = filter_suggestions(["q1", "q2", "q3"], exclude=[], limit=2)
        assert result == ["q1", "q2"]


class TestTemplateSuggestions:
    def test_empty_input_returns_empty(self):
        assert template_suggestions([], []) == []
        assert template_suggestions([], ["组织"]) == []

    def test_date_like_columns_produce_trend_questions(self):
        data = [{"日期": "2026-08-01", "数量": 5}]
        out = template_suggestions(data, ["日期", "数量"])
        assert isinstance(out, list) and len(out) >= 1
        assert any("趋势" in q or "变化" in q for q in out)

    def test_name_like_columns_produce_breakdown_questions(self):
        data = [{"组织名称": "三支部", "完成率": 85.0}]
        out = template_suggestions(data, ["组织名称", "完成率"])
        assert isinstance(out, list) and len(out) >= 1
        assert any("组织" in q or "支部" in q for q in out)

    def test_never_exceeds_limit(self):
        data = [{"日期": "2026-08-01", "组织名称": "一支部", "数值": 1}]
        out = template_suggestions(data, ["日期", "组织名称", "数值"])
        assert len(out) <= 4

    def test_fallback_never_empty_for_plain_numeric_data(self):
        data = [{"人数": 10}, {"人数": 20}]
        out = template_suggestions(data, ["人数"])
        assert isinstance(out, list) and len(out) >= 1
