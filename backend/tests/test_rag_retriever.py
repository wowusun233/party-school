"""检索的纯逻辑单测（排序 / 合并 / 拼 prompt / sources）。

不加载模型、不建库 —— 全部用假向量和手工构造的块对象。
降级路径另有 test_rag_degrade.py。
"""

from app.models.knowledge import ContentChunk
from app.services.knowledge import retriever


def _chunk(cid: int, idx: int, text: str, heading: str = "标题 / 第X条") -> ContentChunk:
    return ContentChunk(
        id=cid, content_id=1, chunk_index=idx, text=text, heading_path=heading,
        char_start=0, char_end=len(text), content_hash="h",
    )


class TestRankHits:
    def test_sorts_descending(self):
        assert retriever.rank_hits([0.1, 0.9, 0.5], threshold=0.0, top_k=3) == [1, 2, 0]

    def test_drops_below_threshold(self):
        assert retriever.rank_hits([0.1, 0.9, 0.5], threshold=0.35, top_k=3) == [1, 2]

    def test_respects_top_k(self):
        assert retriever.rank_hits([0.9, 0.8, 0.7, 0.6], threshold=0.0, top_k=2) == [0, 1]

    def test_all_below_threshold_returns_empty(self):
        assert retriever.rank_hits([0.1, 0.2], threshold=0.35, top_k=6) == []

    def test_empty_scores(self):
        assert retriever.rank_hits([], threshold=0.35, top_k=6) == []


class TestDedupeByText:
    """宪法在本项目里有两篇正文完全相同 —— 检索时不能重复占名额。"""

    def test_removes_duplicate_text(self):
        a = _chunk(1, 0, "完全一样的内容")
        b = _chunk(2, 0, "完全一样的内容")
        assert len(retriever.dedupe_by_text([a, b])) == 1

    def test_keeps_first_occurrence(self):
        a = _chunk(1, 0, "完全一样的内容")
        b = _chunk(2, 0, "完全一样的内容")
        assert retriever.dedupe_by_text([a, b])[0].content_id == 1

    def test_keeps_different_text(self):
        assert len(retriever.dedupe_by_text([_chunk(1, 0, "甲"), _chunk(2, 0, "乙")])) == 2

    def test_empty(self):
        assert retriever.dedupe_by_text([]) == []


class TestMergeAdjacent:
    def test_merges_consecutive_same_content(self):
        a = _chunk(1, 0, "甲")
        b = _chunk(2, 1, "乙")
        merged = retriever.merge_adjacent([a, b])
        assert len(merged) == 1
        assert merged[0].text == "甲乙"

    def test_keeps_gap(self):
        a = _chunk(1, 0, "甲")
        c = _chunk(2, 2, "丙")  # chunk_index 缺 1 → 不连续
        assert len(retriever.merge_adjacent([a, c])) == 2

    def test_does_not_merge_across_contents(self):
        a = _chunk(1, 0, "甲")
        b = _chunk(2, 1, "乙")
        b.content_id = 2
        assert len(retriever.merge_adjacent([a, b])) == 2

    def test_sorts_by_content_then_index(self):
        b = _chunk(2, 1, "乙")
        a = _chunk(1, 0, "甲")
        merged = retriever.merge_adjacent([b, a])
        assert merged[0].text == "甲乙"

    def test_empty(self):
        assert retriever.merge_adjacent([]) == []


class TestBuildSources:
    def test_minimal_shape(self):
        sources = retriever.build_sources([_chunk(1, 0, "党员必须全心全意为人民服务。")])
        assert len(sources) == 1
        item = sources[0]
        assert set(item) == {"content_id", "title", "heading", "text", "score"}

    def test_text_is_truncated_to_80(self):
        sources = retriever.build_sources([_chunk(1, 0, "甲" * 300)])
        assert len(sources[0]["text"]) == 80

    def test_heading_falls_back_to_title(self):
        sources = retriever.build_sources([_chunk(1, 0, "x", heading="")])
        assert sources[0]["heading"] == ""

    def test_deduplicates_same_content_and_heading(self):
        a = _chunk(1, 0, "甲", heading="第二章")
        b = _chunk(2, 1, "乙", heading="第二章")
        assert len(retriever.build_sources([a, b])) == 1


class TestFormatChunksForPrompt:
    def test_numbers_each_chunk(self):
        text = retriever.format_chunks_for_prompt([_chunk(1, 0, "内容甲", "党章 / 第九条")])
        assert text.startswith("[1]")

    def test_includes_heading(self):
        text = retriever.format_chunks_for_prompt([_chunk(1, 0, "内容甲", "党章 / 第九条")])
        assert "党章 / 第九条" in text

    def test_multiple_chunks_are_numbered_sequentially(self):
        text = retriever.format_chunks_for_prompt(
            [_chunk(1, 0, "甲", "A"), _chunk(2, 1, "乙", "B")]
        )
        assert "[1]" in text and "[2]" in text

    def test_empty_returns_empty_string(self):
        assert retriever.format_chunks_for_prompt([]) == ""


def test_merge_preserves_rank_and_removes_overlap_across_three_chunks():
    a = _chunk(1, 0, "甲乙")
    b = _chunk(2, 1, "乙丙")
    c = _chunk(3, 2, "丙丁")
    b.char_start, b.char_end = 1, 3
    c.char_start, c.char_end = 2, 4
    other = _chunk(4, 0, "最高分")
    other.content_id = 9
    result = retriever.merge_adjacent([other, b, a, c])
    assert [chunk.text for chunk in result] == ["最高分", "甲乙丙丁"]
    assert a.text == "甲乙"


def test_prompt_and_cards_share_numbers_even_when_sections_repeat():
    chunks = [_chunk(1, 0, "甲", "总纲"), _chunk(2, 1, "乙", "党员"),
              _chunk(3, 3, "以此作为行动指南。", "总纲")]
    merged = retriever.merge_adjacent(chunks)
    prompt = retriever.format_chunks_for_prompt(merged)
    cards = retriever.build_sources(merged, "行动指南是什么？")
    assert "[1]（总纲）甲" in prompt and "[2]（党员）乙" in prompt and "[3]" not in prompt
    assert [card["heading"] for card in cards] == ["总纲", "党员"]
    assert "行动指南" in cards[0]["text"]


def test_rerank_and_preview_use_question_without_bypassing_threshold(monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock

    import numpy as np

    chunks = [
        _chunk(1, 0, "中国共产党党员的义务。", "第一章"),
        _chunk(2, 2, "背景。" * 40 + "中国共产党以此作为行动指南。", "总纲"),
        _chunk(3, 5, "中国共产党的行动指南是什么", "低分"),
    ]
    matrix = np.array([[0.81], [0.80], [0.47]])
    monkeypatch.setattr(retriever.settings, "RAG_ENABLED", True)
    monkeypatch.setattr(retriever.settings, "RAG_TOP_K", 1)
    monkeypatch.setattr(retriever.settings, "RAG_SCORE_THRESHOLD", 0.48)
    monkeypatch.setattr(retriever.embedding, "embedding_available", lambda: True)
    monkeypatch.setattr(retriever.embedding, "encode_query", lambda _: np.array([1.0]))
    monkeypatch.setattr(retriever.store, "load_all", AsyncMock(return_value=(chunks, matrix)))
    result = asyncio.run(retriever.retrieve(None, "中国共产党的行动指南是什么？"))
    assert len(result.sources) == 1
    assert result.sources[0]["heading"] == "总纲"
    assert "行动指南" in result.sources[0]["text"]
    assert len(result.sources[0]["text"]) <= 80
