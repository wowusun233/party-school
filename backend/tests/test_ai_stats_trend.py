"""AI 统计的跨表口径测试。

背景（实测踩到的）：
    「各入口使用量」查了**四张**日志表（有数），
    但「AI 调用趋势」「使用过 AI 的党员」「平均响应」只查了 **ai_chat_logs 一张** ——
    而对话记录恰好是 0 条，于是：
        趋势图画不出来（用户看到的空白）
        使用过 AI 的党员 = 0 人（实际有 500+ 次调用）
        平均响应 = 0 ms
    同一个接口里两处口径不一致，是 bug。

这组测试锁住：趋势 / 去重人数 / 平均耗时**都必须跨表 UNION**。
 用源码契约测试（本项目 conftest 无 DB fixture）——
   只要有人把 UNION 改回单表查询，这里就红。
"""

import inspect
import re
from pathlib import Path

from app.services import statistics_service as ss

SRC = Path(ss.__file__).read_text(encoding="utf-8")


def _body(name):
    i = SRC.index(f"async def {name}(")
    rest = SRC[i + 10 :]
    m = re.search(r"\nasync def |\ndef ", rest)
    return SRC[i : i + 10 + (m.start() if m else len(rest))]


class TestAiStatsSpansAllTables:
    def test_signature(self):
        params = inspect.signature(ss.get_ai_stats).parameters
        assert "org_id" in params
        assert "days" in params

    def test_trend_uses_union(self):
        body = _body("get_ai_stats")
        assert "trend_union = union_all(" in body, (
            "趋势必须跨四张表 UNION —— 只查 ai_chat_logs 的话，"
            "对话为 0 时整张图画不出来"
        )

    def test_trend_union_covers_four_tables(self):
        body = _body("get_ai_stats")
        block = body[body.index("trend_union = union_all(") :]
        block = block[: block.index(").subquery()")]
        for model in [
            "AiChatLog",
            "AiNlQueryLog",
            "AiEvaluationLog",
            "AiRecommendationLog",
        ]:
            assert model in block, f"趋势 UNION 里少了 {model}"

    def test_ai_users_uses_union(self):
        body = _body("get_ai_stats")
        assert "user_union = union_all(" in body, (
            "去重人数必须跨表 —— 只算对话表会恒为 0"
        )
        block = body[body.index("user_union = union_all(") :]
        block = block[: block.index(").subquery()")]
        for model in [
            "AiChatLog",
            "AiNlQueryLog",
            "AiEvaluationLog",
            "AiRecommendationLog",
        ]:
            assert model in block, f"人数 UNION 里少了 {model}"

    def test_avg_ms_uses_union_of_two_tables(self):
        """只有对话与问数有 elapsed_ms —— 这两张都要算进去。"""
        body = _body("get_ai_stats")
        assert "ms_union = union_all(" in body
        block = body[body.index("ms_union = union_all(") :]
        block = block[: block.index(").subquery()")]
        assert "AiChatLog" in block and "AiNlQueryLog" in block

    def test_avg_ms_ignores_zero(self):
        """elapsed_ms=0 是"没记到"，不能拉低平均值。"""
        body = _body("get_ai_stats")
        assert "elapsed_ms > 0" in body


class TestNoSingleTableTrendRegression:
    def test_trend_does_not_query_chat_log_directly_for_group_by(self):
        """防止退回"直接 group_by(AiChatLog)"的老写法。"""
        body = _body("get_ai_stats")
        assert "group_by(text(\"day\"))" not in body, "趋势退回单表分组查询了"
