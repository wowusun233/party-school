"""Unit tests for the AI assistant's user-data snapshot.

`build_snapshot` 是**纯函数**（不碰 DB、不碰网络），所以能直接单测。
真正容易出错的是"格式化"这一步：None 要变 0、体积要小、长标题要截断 ——
这些都在这里锁死。取数那半（`collect_user_stats`）复用既有服务，口径不会漂。
"""

import json

from app.services.ai_service import build_snapshot, SNAPSHOT_KEYS


FULL = {
    "name": "zw",
    "org": "一支部",
    "minutes": 53.4,
    "tests": 36,
    "avg_score": 5.6,
    "pending_review": 50,
    "task_title": "test1",
    "task_percent": 8,
    "task_deadline": "2026-09-28",
    "eval_score": 86,
}


class TestShape:
    def test_has_exactly_the_declared_keys(self):
        assert set(build_snapshot(FULL)) == set(SNAPSHOT_KEYS)

    def test_passes_values_through(self):
        snap = build_snapshot(FULL)
        assert snap["name"] == "zw"
        assert snap["minutes"] == 53.4
        assert snap["tests"] == 36
        assert snap["avg_score"] == 5.6
        assert snap["pending_review"] == 50


class TestMissingData:
    def test_none_becomes_zero_not_null(self):
        """模型看到 null 容易胡说,数字项一律给 0。"""
        raw = dict(FULL)
        for k in ("minutes", "tests", "avg_score", "pending_review", "task_percent", "eval_score"):
            raw[k] = None
        snap = build_snapshot(raw)
        for k in ("minutes", "tests", "avg_score", "pending_review", "task_percent", "eval_score"):
            assert snap[k] == 0, k
            assert snap[k] is not None, k

    def test_strings_default_to_empty(self):
        raw = dict(FULL)
        for k in ("name", "org", "task_title", "task_deadline"):
            raw[k] = None
        snap = build_snapshot(raw)
        for k in ("name", "org", "task_title", "task_deadline"):
            assert snap[k] == "", k

    def test_empty_input_does_not_raise(self):
        snap = build_snapshot({})
        assert set(snap) == set(SNAPSHOT_KEYS)
        assert snap["minutes"] == 0

    def test_none_input_does_not_raise(self):
        snap = build_snapshot(None)
        assert snap["tests"] == 0

    def test_garbage_numbers_become_zero(self):
        raw = dict(FULL)
        raw["minutes"] = "不是数字"
        raw["tests"] = []
        snap = build_snapshot(raw)
        assert snap["minutes"] == 0
        assert snap["tests"] == 0


class TestCompactness:
    def test_full_snapshot_is_under_400_chars(self):
        """每轮对话都要把这份摘要发给模型,必须短。"""
        text = json.dumps(build_snapshot(FULL), ensure_ascii=False)
        assert len(text) < 400, len(text)

    def test_long_task_title_is_truncated(self):
        raw = dict(FULL)
        raw["task_title"] = "这是一个特别特别特别长的学习任务标题" * 3
        snap = build_snapshot(raw)
        assert len(snap["task_title"]) <= 30
        assert len(json.dumps(snap, ensure_ascii=False)) < 400

    def test_long_name_and_org_are_truncated(self):
        raw = dict(FULL)
        raw["name"] = "名" * 50
        raw["org"] = "织" * 50
        snap = build_snapshot(raw)
        assert len(snap["name"]) <= 20
        assert len(snap["org"]) <= 20


class TestNumberRounding:
    def test_minutes_and_avg_score_are_rounded_to_one_decimal(self):
        raw = dict(FULL)
        raw["minutes"] = 53.4449
        raw["avg_score"] = 5.66666
        snap = build_snapshot(raw)
        assert snap["minutes"] == 53.4
        assert snap["avg_score"] == 5.7

    def test_counts_are_integers(self):
        raw = dict(FULL)
        raw["tests"] = 36.0
        raw["pending_review"] = "50"
        snap = build_snapshot(raw)
        assert snap["tests"] == 36
        assert snap["pending_review"] == 50
        assert isinstance(snap["tests"], int)
        assert isinstance(snap["pending_review"], int)
