"""sources 事件的契约测试。

`sources` 一旦漂移，前端卡片会渲染不出来 —— 而且不会报错，
只会静默变差，所以用测试钉住字段与可序列化性。

（片段拼 prompt 的编号/顺序格式已由 `test_rag_retriever.py` 的
`TestFormatChunksForPrompt` 覆盖，这里不重复。）
"""

import json

from app.models.knowledge import ContentChunk
from app.services.knowledge import retriever


def _chunk(cid: int, idx: int, text: str, heading: str = "党章 / 第九条") -> ContentChunk:
    return ContentChunk(
        id=cid, content_id=7, chunk_index=idx, text=text, heading_path=heading,
        char_start=0, char_end=len(text), content_hash="h",
    )


class TestSourcesEventShape:
    def test_source_fields_match_frontend_contract(self):
        """前端 ai-float 读这 5 个字段，多一个少一个都不行。"""
        sources = retriever.build_sources([_chunk(1, 0, "党员必须为人民服务。")])
        assert set(sources[0].keys()) == {"content_id", "title", "heading", "text", "score"}

    def test_event_json_is_serializable(self):
        sources = retriever.build_sources([_chunk(1, 0, "内容")])
        line = json.dumps({"type": "sources", "items": sources}, ensure_ascii=False)
        payload = json.loads(line)
        assert payload["type"] == "sources"
        assert isinstance(payload["items"], list)

    def test_title_is_taken_from_heading_prefix(self):
        sources = retriever.build_sources([_chunk(1, 0, "内容", "中国共产党章程 / 第九条")])
        assert sources[0]["title"] == "中国共产党章程"
