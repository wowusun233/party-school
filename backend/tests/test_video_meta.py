"""视频发布信息生成(纯函数单测)。

不依赖 Whisper 模型、不联网、不碰数据库 —— 只验证提示词拼装、
JSON 解析、以及"没下模型时语音识别要老实报不可用"。
"""

import pytest

from app.services.video_asr import asr_available
from app.services.video_meta import (
    TRANSCRIPT_MAX_CHARS,
    _build_prompt,
    _clean_filename,
    _extract_json,
)

CATEGORIES = ["党章党规", "二十大精神", "党史学习"]


class TestCleanFilename:
    def test_strips_extension_and_separators(self):
        assert _clean_filename("二十大报告解读_final.mp4") == "二十大报告解读 final"

    def test_strips_camera_prefix(self):
        assert _clean_filename("VID_20260101-二十大精神宣讲.mp4") == "二十大精神宣讲"

    def test_empty_falls_back(self):
        assert _clean_filename("") == "(文件名无有效信息)"
        assert _clean_filename("VID_123.mp4") == "(文件名无有效信息)"


class TestBuildPrompt:
    def test_no_transcript_omits_section(self):
        prompt = _build_prompt("二十大解读.mp4", "高质量发展", CATEGORIES)
        assert "二十大解读" in prompt
        assert "高质量发展" in prompt
        assert "二十大精神" in prompt            # 分类清单要带上
        assert "视频语音转写片段" not in prompt    # 没转写就不该出现这一节

    def test_transcript_is_included(self):
        prompt = _build_prompt(
            "视频.mp4", "", CATEGORIES,
            "同志们,今天我们一起学习党的二十大报告中关于高质量发展的重要论述。",
        )
        assert "高质量发展的重要论述" in prompt
        assert "视频语音转写片段" in prompt

    def test_hint_missing_shows_placeholder(self):
        assert "(未填写)" in _build_prompt("a.mp4", "", CATEGORIES)

    def test_transcript_clipped(self):
        long_text = "学" * (TRANSCRIPT_MAX_CHARS + 500)
        prompt = _build_prompt("a.mp4", "", CATEGORIES, long_text)
        assert "学" * TRANSCRIPT_MAX_CHARS in prompt
        assert "学" * (TRANSCRIPT_MAX_CHARS + 1) not in prompt

    def test_blank_transcript_treated_as_absent(self):
        prompt = _build_prompt("a.mp4", "主题", CATEGORIES, "   \n  ")
        assert "视频语音转写片段" not in prompt

    def test_no_categories(self):
        assert "(暂无分类)" in _build_prompt("a.mp4", "", [])


class TestExtractJson:
    def test_plain_json(self):
        data = _extract_json('{"title": "标题", "tags": ["党建"]}')
        assert data["title"] == "标题"
        assert data["tags"] == ["党建"]

    def test_fenced_json(self):
        raw = '```json\n{"title": "标题", "summary": "摘要"}\n```'
        assert _extract_json(raw)["summary"] == "摘要"

    def test_surrounding_prose(self):
        raw = '好的,结果如下:\n{"title": "标题"}\n以上。'
        assert _extract_json(raw)["title"] == "标题"

    @pytest.mark.parametrize("raw", ["", "没有 JSON", "[1, 2, 3]", "{}"])
    def test_bad_input_returns_empty_dict(self, raw):
        assert _extract_json(raw) == {}


class TestAsrAvailable:
    def test_false_when_model_dir_missing(self, tmp_path, monkeypatch):
        """没下模型时必须老实报不可用 —— 接口据此退回文件名方案。"""
        from app import config

        monkeypatch.setattr(config.settings, "WHISPER_MODEL_DIR", str(tmp_path / "nope"))

        # asr_available 结果有进程内缓存,清掉才能重新判定
        import app.services.video_asr as video_asr

        monkeypatch.setattr(video_asr, "_available_cache", None)

        assert asr_available() is False

    def test_false_when_model_incomplete(self, tmp_path, monkeypatch):
        """只有空目录(没 model.bin)也不算可用。"""
        from app import config

        empty = tmp_path / "whisper_models"
        empty.mkdir()
        monkeypatch.setattr(config.settings, "WHISPER_MODEL_DIR", str(empty))

        import app.services.video_asr as video_asr

        monkeypatch.setattr(video_asr, "_available_cache", None)

        assert asr_available() is False
