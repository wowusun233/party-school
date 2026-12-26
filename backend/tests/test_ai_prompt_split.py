"""助教按问题组织回答，仍须遵守材料范围和出处要求。"""

from ai_models.service import (
    ASSISTANT_SYSTEM_TEMPLATE,
    ASSISTANT_SYSTEM_WITH_CHUNKS_TEMPLATE,
    CHAT_SYSTEM_TEMPLATE,
    CHAT_SYSTEM_WITH_CHUNKS_TEMPLATE,
)


def test_notes_follow_the_answer_in_every_chat_prompt():
    for template in (CHAT_SYSTEM_TEMPLATE, CHAT_SYSTEM_WITH_CHUNKS_TEMPLATE,
                     ASSISTANT_SYSTEM_TEMPLATE, ASSISTANT_SYSTEM_WITH_CHUNKS_TEMPLATE):
        assert "先回答问题" in template
        assert "末尾" in template and "温馨提示" in template
        assert "无法回答" in template


class TestTutorTemplate:
    """助教必须继续"只读材料"。"""

    def test_still_scoped_to_the_material(self):
        assert "只依据上面这份材料回答" in CHAT_SYSTEM_TEMPLATE

    def test_still_refuses_outside_knowledge(self):
        assert "这份材料未提及" in CHAT_SYSTEM_TEMPLATE
        assert "以下为材料外补充" in CHAT_SYSTEM_TEMPLATE

    def test_adapts_to_question(self):
        for template in (CHAT_SYSTEM_TEMPLATE, CHAT_SYSTEM_WITH_CHUNKS_TEMPLATE):
            assert "指定的格式和句数" in template
            assert "简单追问用一两句话" in template
            for section in ("【要点】", "【依据】", "【延伸】"):
                assert section not in template

    def test_chunk_answers_keep_citations(self):
        prompt = CHAT_SYSTEM_WITH_CHUNKS_TEMPLATE.format(title="标题", chunks="[1] 原文")
        assert "只依据上面这些片段回答" in prompt
        assert "每一条结论后面标出处编号" in prompt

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
