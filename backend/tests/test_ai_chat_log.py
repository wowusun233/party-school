"""AI 对话日志（AiChatLog）测试。

覆盖三件必须成立的事：
1. 表结构与枚举取值正确（统计页要按 source 分组，取值错了图就画错）
2. **写日志失败绝不能让对话失败** —— 这是本功能最关键的性质
3. source 传了没约定的值时归到默认，而不是抛异常

 这里**不用数据库 fixture**（本项目 conftest 没有 DB fixture，见计划里的记录）。
   第 2、3 条用假 db 对象就能验，而且正是要验"db 坏了会怎样"。
"""

import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.models.ai_log import AiChatLog, ChatSourceEnum
from app.services.ai_service import AIService


def run(coro):
    return asyncio.get_event_loop().run_until_complete(coro)


@pytest.fixture()
def svc():
    return AIService()


@pytest.fixture()
def user():
    u = MagicMock()
    u.id = 42
    return u


MESSAGES = [
    {"role": "user", "content": "我的考试成绩怎么样？"},
    {"role": "assistant", "content": "您一共参加了 36 场考试…"},
]


class TestModel:
    def test_table_name(self):
        assert AiChatLog.__tablename__ == "ai_chat_logs"

    def test_source_values(self):
        """统计页按这三个值分组，改名字会让已有数据对不上。"""
        assert ChatSourceEnum.assistant.value == "assistant"
        assert ChatSourceEnum.care.value == "care"
        assert ChatSourceEnum.tutor.value == "tutor"

    def test_has_columns_needed_by_stats(self):
        cols = set(AiChatLog.__table__.columns.keys())
        for c in [
            "user_id",
            "source",
            "question",
            "answer_length",
            "content_id",
            "tokens_used",
            "elapsed_ms",
            "is_success",
            "error_message",
            "created_at",
        ]:
            assert c in cols, c


class TestLogChat:
    def test_writes_one_row_with_expected_fields(self, svc, user):
        db = MagicMock()
        db.commit = AsyncMock()
        run(svc._log_chat(db, user, "care", MESSAGES, "答案正文", 123, 456))
        assert db.add.call_count == 1
        row = db.add.call_args.args[0]
        assert isinstance(row, AiChatLog)
        assert row.user_id == 42
        assert row.source == ChatSourceEnum.care
        assert row.question == "我的考试成绩怎么样？"
        assert row.answer_length == 4
        assert row.tokens_used == 123
        assert row.elapsed_ms == 456
        assert row.is_success is True
        assert row.error_message is None
        db.commit.assert_awaited()

    def test_tutor_source_keeps_content_id(self, svc, user):
        db = MagicMock()
        db.commit = AsyncMock()
        run(svc._log_chat(db, user, "tutor", MESSAGES, "答", 1, 2, content_id=99))
        assert db.add.call_args.args[0].content_id == 99

    def test_error_marks_failure(self, svc, user):
        db = MagicMock()
        db.commit = AsyncMock()
        run(svc._log_chat(db, user, "assistant", MESSAGES, "", 0, 10, error="上游超时"))
        row = db.add.call_args.args[0]
        assert row.is_success is False
        assert row.error_message == "上游超时"

    def test_unknown_source_falls_back_not_raises(self, svc, user):
        """前端传了没约定的 source → 归到 assistant，不报错、不丢这条统计。"""
        db = MagicMock()
        db.commit = AsyncMock()
        run(svc._log_chat(db, user, "something-new", MESSAGES, "答", 1, 1))
        assert db.add.call_args.args[0].source == ChatSourceEnum.assistant

    def test_db_failure_does_not_raise(self, svc, user):
        """ 最关键的一条：写日志炸了，**绝不能把对话搞崩** ——
        用户此刻已经拿到答案了，少一条统计可以接受，请求失败不行。"""
        db = MagicMock()
        db.commit = AsyncMock(side_effect=RuntimeError("数据库连接断了"))
        run(svc._log_chat(db, user, "care", MESSAGES, "答", 1, 1))  # 不应抛出

    def test_add_failure_does_not_raise(self, svc, user):
        db = MagicMock()
        db.add = MagicMock(side_effect=RuntimeError("表不存在"))
        db.commit = AsyncMock()
        run(svc._log_chat(db, user, "care", MESSAGES, "答", 1, 1))

    def test_no_user_does_not_raise(self, svc):
        """未登录/匿名（理论上有鉴权挡着，但日志代码不该假设一定有 user）。"""
        db = MagicMock()
        db.commit = AsyncMock()
        run(svc._log_chat(db, None, "assistant", MESSAGES, "答", 1, 1))
        assert db.add.call_args.args[0].user_id is None

    def test_long_question_truncated(self, svc, user):
        db = MagicMock()
        db.commit = AsyncMock()
        long_q = [{"role": "user", "content": "问" * 900}]
        run(svc._log_chat(db, user, "care", long_q, "答", 1, 1))
        assert len(db.add.call_args.args[0].question) == 500

    def test_long_error_truncated(self, svc, user):
        db = MagicMock()
        db.commit = AsyncMock()
        run(svc._log_chat(db, user, "care", MESSAGES, "", 0, 1, error="错" * 900))
        assert len(db.add.call_args.args[0].error_message) == 500

    def test_no_user_message_logs_empty_question(self, svc, user):
        """只有 assistant 消息（异常调用）时不该崩，question 记空串。"""
        db = MagicMock()
        db.commit = AsyncMock()
        run(svc._log_chat(db, user, "care", [{"role": "assistant", "content": "x"}], "答", 1, 1))
        assert db.add.call_args.args[0].question == ""
