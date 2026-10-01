"""Unit tests for the AI assistant's action-button sanitizer.

`sanitize_actions` 是**纯函数**：把"模型返回的东西"变成"敢发给手机的东西"。
它是这一期最该被测试覆盖的一段 —— 因为它守着两条底线：

1. **安全**：模型可能编一个不存在的路径，点了进空白页。白名单是硬要求。
2. **排版**：按钮文字太长会折行、数量太多会挤成一团（见设计稿 prototype-ai-actions）。
"""

from app.services.ai_service import sanitize_actions, MAX_ACTIONS, MAX_LABEL_LEN


GOOD = {"label": "查看我的成绩", "path": "/subpkg-exam/results/index"}


class TestWhitelist:
    def test_keeps_allowed_path(self):
        out = sanitize_actions([GOOD])
        assert len(out) == 1
        assert out[0]["path"] == GOOD["path"]

    def test_drops_invented_path(self):
        """模型编的路径必须整条丢掉 —— 不能让用户点到空白页。"""
        assert sanitize_actions([{"label": "去秘密页", "path": "/pages/secret/index"}]) == []

    def test_drops_path_with_query_string(self):
        """参数要走 params 字段,不能拼在 path 里。"""
        assert sanitize_actions([{"label": "看成绩", "path": "/subpkg-exam/results/index?id=1"}]) == []

    def test_drops_tab_page_with_wrong_case(self):
        assert sanitize_actions([{"label": "首页", "path": "/Pages/Index/Index"}]) == []


class TestMalformedInput:
    def test_empty_and_none(self):
        assert sanitize_actions([]) == []
        assert sanitize_actions(None) == []

    def test_drops_non_dict_items(self):
        assert sanitize_actions(["字符串", 123, None, ["a"]]) == []

    def test_drops_item_missing_label(self):
        assert sanitize_actions([{"path": "/pages/index/index"}]) == []

    def test_drops_item_missing_path(self):
        assert sanitize_actions([{"label": "没有路径"}]) == []

    def test_drops_blank_label(self):
        assert sanitize_actions([{"label": "   ", "path": "/pages/index/index"}]) == []

    def test_drops_non_string_label(self):
        assert sanitize_actions([{"label": 123, "path": "/pages/index/index"}]) == []

    def test_does_not_mutate_input(self):
        raw = [dict(GOOD)]
        snapshot = [dict(raw[0])]
        sanitize_actions(raw)
        assert raw == snapshot


class TestLayoutRules:
    def test_caps_at_max_actions(self):
        """按钮给多了挤成一团,老人不知道点哪个 —— 只留前两个。"""
        raw = [
            {"label": "首页", "path": "/pages/index/index"},
            {"label": "考试", "path": "/pages/exams/exams"},
            {"label": "我的", "path": "/pages/profile/profile"},
        ]
        out = sanitize_actions(raw)
        assert len(out) == MAX_ACTIONS == 2
        assert [a["path"] for a in out] == ["/pages/index/index", "/pages/exams/exams"]

    def test_truncates_long_label(self):
        """超长文字会折行 —— 截断,不是丢弃(按钮还留着)。"""
        raw = [{"label": "查看我的考试成绩详情页面", "path": "/subpkg-exam/results/index"}]
        out = sanitize_actions(raw)
        assert len(out) == 1
        assert len(out[0]["label"]) == MAX_LABEL_LEN == 8
        assert out[0]["label"] == "查看我的考试成绩"

    def test_strips_whitespace_in_label(self):
        out = sanitize_actions([{"label": "  查看我的成绩  ", "path": GOOD["path"]}])
        assert out[0]["label"] == "查看我的成绩"

    def test_whitelist_runs_before_truncation(self):
        """顺序:先删不合法的,再截剩下的。反过来会白做工。"""
        raw = [
            {"label": "很长很长的一个非法按钮", "path": "/pages/secret/index"},
            {"label": "合法", "path": "/pages/index/index"},
        ]
        out = sanitize_actions(raw)
        assert len(out) == 1
        assert out[0]["path"] == "/pages/index/index"

    def test_only_keeps_label_path_params(self):
        """不把模型给的其它字段透传给前端。"""
        out = sanitize_actions([{**GOOD, "reason": "因为", "html": "<b>", "onclick": "x()"}])
        assert set(out[0]) <= {"label", "path", "params"}
        assert "reason" not in out[0]
        assert "html" not in out[0]


class TestParamsPassThrough:
    """参数透传 —— 安全关键：只能放行页面声明过的参数名。"""

    ARTICLE = "/subpkg-learning/content-detail/index"

    def test_keeps_declared_param(self):
        raw = [{"label": "打开文章", "path": self.ARTICLE, "params": {"content_id": 123}}]
        out = sanitize_actions(raw)
        assert len(out) == 1
        assert out[0]["params"] == {"content_id": 123}

    def test_drops_undeclared_param(self):
        """没声明过的键一律丢掉 —— 否则等于开放任意 query 注入。"""
        raw = [{"label": "打开文章", "path": self.ARTICLE,
                "params": {"content_id": 1, "redirect": "https://evil", "admin": 1}}]
        out = sanitize_actions(raw)
        assert out[0]["params"] == {"content_id": 1}

    def test_drops_params_on_page_that_declares_none(self):
        """/pages/index/index 没声明任何参数 —— 给什么都不放行。"""
        raw = [{"label": "首页", "path": "/pages/index/index", "params": {"x": 1}}]
        out = sanitize_actions(raw)
        assert "params" not in out[0]

    def test_drops_non_scalar_values(self):
        raw = [{"label": "打开文章", "path": self.ARTICLE,
                "params": {"content_id": {"a": 1}}}]
        out = sanitize_actions(raw)
        assert "params" not in out[0]

    def test_drops_list_values(self):
        raw = [{"label": "打开文章", "path": self.ARTICLE, "params": {"content_id": [1, 2]}}]
        out = sanitize_actions(raw)
        assert "params" not in out[0]

    def test_drops_bool_values(self):
        """bool 是 int 的子类，但拼进 URL 没意义，挡掉。"""
        raw = [{"label": "打开文章", "path": self.ARTICLE, "params": {"content_id": True}}]
        out = sanitize_actions(raw)
        assert "params" not in out[0]

    def test_truncates_long_string_value(self):
        raw = [{"label": "打开文章", "path": self.ARTICLE, "params": {"content_id": "x" * 200}}]
        out = sanitize_actions(raw)
        assert len(out[0]["params"]["content_id"]) == 64

    def test_drops_blank_string_value(self):
        raw = [{"label": "打开文章", "path": self.ARTICLE, "params": {"content_id": "   "}}]
        out = sanitize_actions(raw)
        assert "params" not in out[0]

    def test_accepts_string_number(self):
        raw = [{"label": "打开文章", "path": self.ARTICLE, "params": {"content_id": "123"}}]
        out = sanitize_actions(raw)
        assert out[0]["params"] == {"content_id": "123"}

    def test_params_must_be_dict(self):
        raw = [{"label": "打开文章", "path": self.ARTICLE, "params": "content_id=1"}]
        out = sanitize_actions(raw)
        assert "params" not in out[0]

    def test_empty_params_key_omitted(self):
        """没有有效参数时不要留一个空 dict —— 前端据此判断要不要拼 query。"""
        raw = [{"label": "打开文章", "path": self.ARTICLE, "params": {}}]
        out = sanitize_actions(raw)
        assert "params" not in out[0]


class TestDedupe:
    def test_same_path_kept_once(self):
        raw = [dict(GOOD), {**GOOD, "label": "再看一次成绩"}]
        out = sanitize_actions(raw)
        assert len(out) == 1
