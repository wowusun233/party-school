"""切块纯函数单测（不碰 DB）。

切块是整个 RAG 里最需要盯住的一环：切错了，检索再准也白搭。
重点锁四件事：结构边界、长度上下限、重叠、空正文。
"""

from app.services.knowledge.chunker import Chunk, split_content

# 一段仿真党章文本：两条 + 一个中文序号
DANGZHANG = """中国共产党章程

第一章 党员

第一条 年满十八岁的中国工人、农民、军人、知识分子和其他社会阶层的先进分子，
承认党的纲领和章程，愿意参加党的一个组织并在其中积极工作、执行党的决议和按期交纳党费的，
可以申请加入中国共产党。

第二条 中国共产党党员是中国工人阶级的有共产主义觉悟的先锋战士。
中国共产党党员必须全心全意为人民服务，不惜牺牲个人的一切，为实现共产主义奋斗终身。

一、认真学习马克思列宁主义、毛泽东思想、邓小平理论。
二、贯彻执行党的基本路线和各项方针、政策。
"""


def _distinct_text(n: int) -> str:
    """造一段「不重复」的正文：互不相同的汉字，没有重复片段。

    不能用「甲」重复填充 —— 那样任意 20 字尾巴都必然出现在下一块里，
    「有没有重叠」这件事根本区分不出来（正反两条断言都会恒真）。
    """
    return "".join(chr(0x4E00 + i) for i in range(n))


class TestEmpty:
    def test_empty_body_yields_no_chunk(self):
        assert split_content("标题", "") == []

    def test_whitespace_only_body_yields_no_chunk(self):
        assert split_content("标题", "   \n\n  ") == []

    def test_none_body_yields_no_chunk(self):
        assert split_content("标题", None) == []


class TestStructureBoundary:
    def test_splits_at_article_marker(self):
        chunks = split_content("党章", DANGZHANG, size=80, max_size=120)
        assert len(chunks) >= 2
        # 每条「第X条」应当出现在某个块的开头（而不是被切在中间）
        starts = [c.text.lstrip().startswith("第") for c in chunks]
        assert any(starts)

    def test_heading_path_contains_title(self):
        chunks = split_content("中国共产党章程", DANGZHANG)
        assert all(c.heading_path.startswith("中国共产党章程") for c in chunks)

    def test_heading_path_tracks_chapter(self):
        chunks = split_content("中国共产党章程", DANGZHANG, size=80, max_size=120)
        assert any("第一章" in c.heading_path for c in chunks)


class TestLengthBounds:
    def test_no_chunk_exceeds_max_size(self):
        long_body = "甲" * 5000
        chunks = split_content("标题", long_body, size=450, max_size=600)
        assert all(len(c.text) <= 600 for c in chunks)

    def test_short_segments_are_merged(self):
        # 三个各 60 字、无结构标记的短段 —— 应该被合并，不产生 3 个碎片
        body = "\n\n".join(["甲" * 60, "乙" * 60, "丙" * 60])
        chunks = split_content("标题", body, size=450, max_size=600, min_size=200)
        assert len(chunks) == 1

    def test_long_body_produces_multiple_chunks(self):
        chunks = split_content("标题", "甲" * 2000, size=450, max_size=600)
        assert len(chunks) >= 3


class TestOffsets:
    def test_offsets_are_within_body(self):
        chunks = split_content("标题", DANGZHANG)
        for c in chunks:
            assert 0 <= c.char_start < c.char_end <= len(DANGZHANG)

    def test_offsets_are_ascending(self):
        chunks = split_content("标题", DANGZHANG, size=80, max_size=120)
        starts = [c.char_start for c in chunks]
        assert starts == sorted(starts)

    def test_index_is_sequential(self):
        chunks = split_content("标题", DANGZHANG, size=80, max_size=120)
        assert [c.index for c in chunks] == list(range(len(chunks)))


class TestOverlap:
    def test_consecutive_chunks_share_tail_text(self):
        chunks = split_content("标题", _distinct_text(1500), size=450, max_size=600, overlap=80)
        assert len(chunks) >= 2
        # 重叠区间应当真实存在：上一块的尾巴出现在下一块里
        first_tail = chunks[0].text[-20:]
        assert first_tail in chunks[1].text

    def test_no_overlap_when_configured_zero(self):
        chunks = split_content("标题", _distinct_text(1500), size=450, max_size=600, overlap=0)
        assert len(chunks) >= 2
        assert chunks[0].text[-20:] not in chunks[1].text
