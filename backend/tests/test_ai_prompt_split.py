"""回归护栏：AI 助教（材料型）的行为不能被改坏。

第二期给 `/ai/chat` 加了"没有 content_id 就走查询型助手"的分流。
分流最容易出的事故是**顺手把助教的 prompt 也改了** —— 那是已经验收的功能。
这里把助教模板的关键约束钉死：谁动了它，测试立刻红。
"""

from ai_models.service import ASSISTANT_SYSTEM_TEMPLATE, CHAT_SYSTEM_TEMPLATE


class TestTutorTemplateUnchanged:
    """助教必须继续"只读材料"。"""

    def test_still_scoped_to_the_material(self):
        assert "只依据上面这份材料回答" in CHAT_SYSTEM_TEMPLATE

    def test_still_refuses_outside_knowledge(self):
        assert "这份材料未提及" in CHAT_SYSTEM_TEMPLATE
        assert "以下为材料外补充" in CHAT_SYSTEM_TEMPLATE

    def test_still_uses_the_three_sections(self):
        for section in ("【要点】", "【依据】", "【延伸】"):
            assert section in CHAT_SYSTEM_TEMPLATE, section

    def test_still_has_title_and_body_slots(self):
        # .format(title=..., body=...) 依赖这两个占位符
        assert "{title}" in CHAT_SYSTEM_TEMPLATE
        assert "{body}" in CHAT_SYSTEM_TEMPLATE

    def test_still_caps_length(self):
        assert "300 字以内" in CHAT_SYSTEM_TEMPLATE


class TestAssistantTemplateIsDifferent:
    """助手必须是另一套 —— 不是助教模板换个变量。"""

    def test_is_not_the_tutor_template(self):
        assert ASSISTANT_SYSTEM_TEMPLATE != CHAT_SYSTEM_TEMPLATE

    def test_does_not_forbid_using_own_data(self):
        """助手恰恰要报学员自己的数据,不能出现"只依据材料"的约束。"""
        assert "只依据上面这份材料回答" not in ASSISTANT_SYSTEM_TEMPLATE
        assert "这份材料未提及" not in ASSISTANT_SYSTEM_TEMPLATE

    def test_tells_it_to_use_real_numbers(self):
        assert "真实数据" in ASSISTANT_SYSTEM_TEMPLATE

    def test_tells_it_not_to_invent(self):
        assert "不要编" in ASSISTANT_SYSTEM_TEMPLATE

    def test_forbids_program_markers_in_the_body(self):
        """跳转按钮由后端另做一次结构化调用产出,正文里不许出现标记。"""
        assert "只输出回答正文" in ASSISTANT_SYSTEM_TEMPLATE

    def test_has_snapshot_and_pages_slots(self):
        assert "{snapshot}" in ASSISTANT_SYSTEM_TEMPLATE
        assert "{pages}" in ASSISTANT_SYSTEM_TEMPLATE

    def test_can_be_formatted(self):
        text = ASSISTANT_SYSTEM_TEMPLATE.format(snapshot="{}", pages="- /pages/index/index")
        assert "{}" in text
        assert "/pages/index/index" in text
