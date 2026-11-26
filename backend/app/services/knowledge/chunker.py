"""知识库切块（**纯函数**，不碰 DB、不读配置、不调模型）。

为什么不按固定长度硬切
----------------------
这批语料的结构化程度极高（第X编/章/节/条、一、、（一）），一条一义。
硬切会把「宪法第十一条修改为：……」切成两条互不相干的片段 ——
**检索到半句比检不到更糟**，模型会拿半句当完整规定来答。

所以策略是：先按结构标记切成小节 → 太长的在句号处二次切 →
太短的相邻合并 → 相邻块之间留重叠，防止答案正卡在切口上被切断。
"""

from __future__ import annotations

import re
from dataclasses import dataclass

# 行首的结构标记。命中即视为「适合切分的位置」。
_STRUCTURE_RE = re.compile(
    r"^[ \t\u3000]*(?:"
    r"第[一二三四五六七八九十百零〇\d]+[编章节条款]"
    r"|[一二三四五六七八九十]+、"
    r"|[（(][一二三四五六七八九十]+[)）]"
    r"|【[^】]{1,20}】"
    r")",
    re.MULTILINE,
)

# 章 / 节 / 编标题：用来拼 heading_path（「某篇 / 第二章」）
_CHAPTER_RE = re.compile(
    r"^[ \t\u3000]*(第[一二三四五六七八九十百零〇\d]+[编章节])[ \t\u3000]*([^\n]{0,30})",
    re.MULTILINE,
)

_SENTENCE_END = "。！？；\n"


@dataclass
class Chunk:
    """一个知识块。char_start/char_end 用于后续跳原文精确定位。"""

    index: int
    text: str
    heading_path: str
    char_start: int
    char_end: int


def _chapter_spans(body: str) -> list[tuple[int, str]]:
    """返回 [(章起始偏移, '第二章 党员')]，按偏移升序。"""
    spans: list[tuple[int, str]] = []
    for m in _CHAPTER_RE.finditer(body):
        title = (m.group(1) + " " + m.group(2)).strip()
        spans.append((m.start(), title))
    return spans


def _heading_at(spans: list[tuple[int, str]], offset: int, title: str) -> str:
    """取 offset 之前最近的一章；没有章就是篇名本身。"""
    current = ""
    for start, name in spans:
        if start <= offset:
            current = name
        else:
            break
    return f"{title} / {current}" if current else title


def _split_points(body: str) -> list[int]:
    """所有可切分位置：结构标记的行首 + 段落空行。总含 0 与 len(body)。"""
    points = {0, len(body)}
    for m in _STRUCTURE_RE.finditer(body):
        points.add(m.start())
    for m in re.finditer(r"\n[ \t\u3000]*\n", body):  # 空行 = 段落边界
        points.add(m.end())
    return sorted(p for p in points if 0 <= p < len(body))


def _second_split(text: str, limit: int) -> list[str]:
    """单段超长时在句号/分号处二次切；仍超长才硬切。"""
    if len(text) <= limit:
        return [text]
    pieces: list[str] = []
    start = 0
    while len(text) - start > limit:
        window = text[start : start + limit]
        cut = max(window.rfind(ch) for ch in _SENTENCE_END)
        if cut <= 0:
            cut = limit  # 整段没有标点：只能硬切
        else:
            cut += 1  # 连标点一起留在本块
        pieces.append(text[start : start + cut])
        start += cut
    if start < len(text):
        pieces.append(text[start:])
    return [p for p in pieces if p.strip()]


def split_content(
    title: str,
    body: str | None,
    *,
    size: int = 450,
    max_size: int = 600,
    min_size: int = 200,
    overlap: int = 80,
) -> list[Chunk]:
    """把一篇正文切成知识块。

    size      目标长度
    max_size  单块硬上限（超了必然切）
    min_size  低于它的相邻小节会被合并，避免碎成一句一块
    overlap   相邻块之间保留的尾部字数（0 = 不留）
    """
    body = (body or "").strip()
    if not body:
        return []

    spans = _chapter_spans(body)
    points = _split_points(body)

    # 1) 先按结构切分点切成小节（去空）
    segments: list[tuple[int, int]] = []
    for i, start in enumerate(points):
        end = points[i + 1] if i + 1 < len(points) else len(body)
        if body[start:end].strip():
            segments.append((start, end))

    # 2) 超过目标长度的长小节在句号处二次切。
    # 切到 size 而不是 max_size：max_size 是**硬上限**，若按它切，每块都会顶到
    # 上限，再想加重叠就直接破限（要么不重叠，要么超长，两头都不对）。
    limit = max(1, min(size, max_size))
    refined: list[tuple[int, int]] = []
    for start, end in segments:
        raw = body[start:end]
        if len(raw) <= limit:
            refined.append((start, end))
            continue
        cursor = start
        for piece in _second_split(raw, limit):
            refined.append((cursor, cursor + len(piece)))
            cursor += len(piece)

    # 3) 相邻合并：攒到接近 size 就收一块；太短的往后并 —— 但合并也不得破 max_size
    groups: list[tuple[int, int]] = []
    g_start, g_end = refined[0]
    for start, end in refined[1:]:
        would_be = end - g_start
        too_small = (g_end - g_start) < min_size
        if would_be <= size or (too_small and would_be <= max_size):
            g_end = end
        else:
            groups.append((g_start, g_end))
            g_start, g_end = start, end
    groups.append((g_start, g_end))

    # 4) 生成块：加重叠、算 heading_path
    chunks: list[Chunk] = []
    for index, (start, end) in enumerate(groups):
        if index > 0 and overlap > 0:
            want = max(0, start - overlap)
            # 回退跨过了换行，就从换行之后起：块以半句话开头，
            # 比没有重叠更糟（模型会把半句当完整规定来答）。
            line_start = body.rfind("\n", want, start)
            if line_start != -1:
                want = line_start + 1
            # 硬上限优先：宁可重叠短一点，也不让块超过 max_size。
            start = max(want, end - max_size)
        start = max(0, min(start, len(body)))
        end = max(start + 1, min(end, len(body)))
        text = body[start:end].strip()
        if not text:
            continue
        chunks.append(
            Chunk(
                index=len(chunks),
                text=text,
                heading_path=_heading_at(spans, start, title),
                char_start=start,
                char_end=end,
            )
        )
    return chunks
