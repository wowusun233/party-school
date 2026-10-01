"""Unit tests for the AI assistant's page whitelist.

这份清单同时被两处使用：拼给模型看的 prompt、以及校验模型输出的白名单。
所以测试要保证「清单本身没写坏」+「校验函数对垃圾输入是安全的」。
"""

from app.services import ai_pages


class TestRegistry:
    def test_every_page_declares_path_title_desc(self):
        for p in ai_pages.PAGES:
            assert p["path"].startswith("/"), p
            assert p["title"], p
            assert p["desc"], p
            assert isinstance(p.get("params", []), list), p

    def test_paths_are_unique(self):
        paths = [p["path"] for p in ai_pages.PAGES]
        assert len(paths) == len(set(paths))

    def test_contains_the_pages_the_assistant_will_actually_use(self):
        paths = ai_pages.allowed_paths()
        for expected in (
            "/pages/index/index",
            "/pages/learning/learning",
            "/pages/exams/exams",
            "/pages/profile/profile",
            "/subpkg-learning/review/index",
            "/subpkg-exam/results/index",
            "/subpkg-ai/evaluation/index",
        ):
            assert expected in paths, expected


class TestIsAllowed:
    def test_accepts_known_path(self):
        assert ai_pages.is_allowed("/pages/index/index") is True

    def test_rejects_invented_path(self):
        assert ai_pages.is_allowed("/pages/secret/index") is False

    def test_rejects_empty_and_none_and_non_string(self):
        assert ai_pages.is_allowed("") is False
        assert ai_pages.is_allowed(None) is False
        assert ai_pages.is_allowed(123) is False
        assert ai_pages.is_allowed(["/pages/index/index"]) is False

    def test_rejects_path_with_query_string(self):
        """模型可能把参数拼进 path —— 这种要算不合法,参数走 params 字段。"""
        assert ai_pages.is_allowed("/pages/index/index?id=1") is False

    def test_rejects_trailing_slash_variant(self):
        assert ai_pages.is_allowed("/pages/index/index/") is False


class TestPromptLines:
    def test_mentions_every_path(self):
        text = ai_pages.prompt_lines()
        for p in ai_pages.PAGES:
            assert p["path"] in text, p["path"]

    def test_lists_params_for_pages_that_need_them(self):
        """带参数的页面必须把参数名列在 prompt 里，否则模型不知道要填什么。

         这条断言校验的是**规则**，不是某个具体字符串。
        原先写的是 `assert "content_id" in text` —— 那是硬编码，
        一旦把唯一带参数的页面（文章详情）从清单里移除就假红。
        现在的写法：按 PAGES 的声明逐个校验，清单里没有带参数的页面时也要自洽。
        """
        text = ai_pages.prompt_lines()
        with_params = [p for p in ai_pages.PAGES if p.get("params")]
        if not with_params:
            # 当前清单里没有带参数的页面 —— 确认没有任何一条漏了参数说明即可
            assert "参数：" not in text
            return
        for p in with_params:
            for name in p["params"]:
                assert name in text, (p["path"], name)

    def test_is_compact(self):
        """每轮对话都要把这段发给模型,不能太长。"""
        assert len(ai_pages.prompt_lines()) < 900
