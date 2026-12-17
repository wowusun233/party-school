"""检索：问题 → 相关的知识块 → prompt 片段 + 前端引用列表。

**降级是这个模块的核心职责**。任何一环不可用（模型没下、索引没建、
向量为空、异常），都返回 `degraded=True`，让调用方原样走回旧的截断路径。
绝不允许出现「上了 RAG，反而连原来能答的也答不上来」。
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field

import numpy as np
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.knowledge import ContentChunk
from app.services.knowledge import store

from ai_models import embedding

logger = logging.getLogger(__name__)

SOURCE_TEXT_LIMIT = 80  # 引用卡片预览的字数上限


@dataclass
class RetrievalResult:
    chunks: list[ContentChunk] = field(default_factory=list)
    sources: list[dict] = field(default_factory=list)
    degraded: bool = True  # 默认 True：调用方必须显式处理降级
    failed: bool = False


def rank_hits(scores, threshold: float, top_k: int) -> list[int]:
    """按分数降序返回下标，丢掉低于阈值的。**纯函数**。"""
    if len(scores) == 0:
        return []
    array = np.asarray(scores, dtype=np.float32)
    order = np.argsort(array)[::-1]
    hits: list[int] = []
    for idx in order:
        if float(array[idx]) < threshold:
            break
        hits.append(int(idx))
        if len(hits) >= top_k:
            break
    return hits


def dedupe_by_text(chunks: list[ContentChunk]) -> list[ContentChunk]:
    """按块文本去重，保留**先出现的**（调用方传入时已按分数降序）。**纯函数**。

    为什么需要：本项目演示库里宪法有两篇正文**一字不差**
    （id=10 与 id=15，都是 19088 字 → 46 块，已实测）。
    不去重时 top-k 会被重复内容占掉名额，有效信息减半、引用卡片也重复。
    同正文 + 同切块逻辑 ⇒ 块文本完全相同，所以精确比对就够。
    """
    seen: set[str] = set()
    kept: list[ContentChunk] = []
    for chunk in chunks:
        if chunk.text in seen:
            continue
        seen.add(chunk.text)
        kept.append(chunk)
    return kept


def merge_adjacent(chunks: list[ContentChunk]) -> list[ContentChunk]:
    """同章节内按原文顺序拼接，组间保留最佳命中的相关性顺序。"""
    ordered = sorted(enumerate(chunks), key=lambda pair: (pair[1].content_id, pair[1].chunk_index))
    merged: list[tuple[int, ContentChunk]] = []
    previous = None
    for rank, chunk in ordered:
        if (previous is not None and previous.content_id == chunk.content_id
                and previous.heading_path == chunk.heading_path
                and previous.chunk_index + 1 == chunk.chunk_index):
            best_rank, last = merged[-1]
            # 切块时会保留上一块末尾。仅在位置和文本都一致时去掉重叠。
            overlap = previous.char_end - chunk.char_start
            if 0 < overlap <= len(chunk.text) and last.text.endswith(chunk.text[:overlap]):
                last.text += chunk.text[overlap:]
            else:
                last.text += chunk.text
            last.char_end = chunk.char_end
            merged[-1] = (min(rank, best_rank), last)
        else:
            merged.append((rank, ContentChunk(
                id=chunk.id, content_id=chunk.content_id, chunk_index=chunk.chunk_index,
                text=chunk.text, heading_path=chunk.heading_path, char_start=chunk.char_start,
                char_end=chunk.char_end, content_hash=chunk.content_hash,
            )))
        previous = chunk
    return [chunk for _, chunk in sorted(merged, key=lambda pair: pair[0])]


def _sections(chunks: list[ContentChunk]) -> list[list[ContentChunk]]:
    """两端共用同一编号规则，同一章节的非连续命中共享一张卡片。"""
    groups: dict[tuple[int, str], list[ContentChunk]] = {}
    for chunk in chunks:
        groups.setdefault((chunk.content_id, chunk.heading_path), []).append(chunk)
    return list(groups.values())


def _query_terms(question: str) -> set[str]:
    """提取短语用于轻量重排，避免通用问法影响排序。"""
    words = re.findall(r"[\w]+", question[:256].lower())
    return {
        word[i:i + size]
        for word in words for size in (2, 3, 4) for i in range(len(word) - size + 1)
        if word[i:i + size] not in {"什么", "是什么", "是什", "怎么", "如何", "哪些", "为什么"}
    }


def _matches(text: str, terms: set[str]) -> int:
    text = text.lower()
    return sum(len(term) - 1 for term in terms if term in text)


def _preview(group: list[ContentChunk], terms: set[str]) -> str:
    """从命中原文中截取贴近提问的连续文字，不拼接不相邻的句子。"""
    if not terms:
        return group[0].text[:SOURCE_TEXT_LIMIT]
    best, best_score = group[0].text[:SOURCE_TEXT_LIMIT], 0
    for chunk in group:
        text = chunk.text
        starts = {0, max(0, len(text) - SOURCE_TEXT_LIMIT)}
        starts.update(m.end() for m in re.finditer(r"[。！？；\n]", text))
        starts.update(range(0, len(text), SOURCE_TEXT_LIMIT // 2))
        for start in sorted(starts):
            fragment = text[start:start + SOURCE_TEXT_LIMIT].strip()
            score = _matches(fragment, terms)
            if score > best_score:
                best, best_score = fragment, score
    return best


def build_sources(chunks: list[ContentChunk], question: str = "") -> list[dict]:
    """组装给前端的引用列表。"""
    terms = _query_terms(question)
    sources: list[dict] = []
    for group in _sections(chunks):
        chunk = group[0]
        sources.append(
            {
                "content_id": chunk.content_id,
                "title": (chunk.heading_path.split(" / ")[0] if chunk.heading_path else ""),
                "heading": chunk.heading_path,
                "text": _preview(group, terms),
                "score": 0.0,  # 由 retrieve() 回填
            }
        )
    return sources


def format_chunks_for_prompt(chunks: list[ContentChunk]) -> str:
    """同章节内不相邻的片段分行列出，共用一个出处编号。"""
    lines: list[str] = []
    for i, group in enumerate(_sections(chunks), 1):
        heading = f"（{group[0].heading_path}）" if group[0].heading_path else ""
        body = "\n[…]\n".join(chunk.text for chunk in group)
        lines.append(f"[{i}]{heading}{body}")
    return "\n".join(lines)


def _cap_total_chars(chunks: list[ContentChunk], limit: int) -> list[ContentChunk]:
    """按顺序累加，超过总长上限就截断（宁可少给一块，不要撑爆 prompt）。"""
    kept: list[ContentChunk] = []
    used = 0
    for chunk in chunks:
        if kept and used + len(chunk.text) > limit:
            break
        kept.append(chunk)
        used += len(chunk.text)
    return kept


async def retrieve(
    db: AsyncSession, question: str, content_id: int | None = None
) -> RetrievalResult:
    """检索。

    content_id 不为空 = 只在该篇内检索（文章助教的语义）；
    为空 = 全库检索（底部助手 / 关怀版）。
    """
    if not settings.RAG_ENABLED:
        return RetrievalResult()

    if not embedding.embedding_available():
        return RetrievalResult()

    try:
        chunks, matrix = await store.load_all(db, content_id, public_only=content_id is None)
    except Exception as exc:  # noqa: BLE001 —— 检索失败绝不能影响对话
        logger.warning("[rag] 读索引失败: %s", exc)
        return RetrievalResult(failed=True)

    if not chunks or matrix.size == 0:
        return RetrievalResult()

    try:
        query = embedding.encode_query(question)
        scores = matrix @ query  # 已 L2 归一化 → 内积即余弦
    except Exception as exc:  # noqa: BLE001
        logger.warning("[rag] 编码查询失败: %s", exc)
        return RetrievalResult(failed=True)

    # 只在向量分数达标的候选中重排，给重复资料留出补位空间。
    top_k = settings.RAG_TOP_K
    hit_indexes = rank_hits(scores, settings.RAG_SCORE_THRESHOLD, top_k * 3)
    if not hit_indexes:
        # 检索正常但一条都不够相关 → 同样降级回截断路径
        return RetrievalResult()

    terms = _query_terms(question)
    if terms:
        weight = sum(len(term) - 1 for term in terms)
        # 问题短语只用于微调相近的候选，向量相似度仍是主排序依据。
        hit_indexes.sort(
            key=lambda i: float(scores[i]) + 0.08 * _matches(chunks[i].text, terms) / weight,
            reverse=True,
        )
    selected = dedupe_by_text([chunks[i] for i in hit_indexes])[:top_k]
    selected = _cap_total_chars(selected, settings.RAG_MAX_CONTEXT_CHARS)
    selected = merge_adjacent(selected)

    sources = build_sources(selected, question)
    # 回填分数：按 content_id + heading 找到对应块的最高分
    score_by_key: dict[tuple[int, str], float] = {}
    for idx in hit_indexes:
        chunk = chunks[idx]
        key = (chunk.content_id, chunk.heading_path)
        score_by_key[key] = max(score_by_key.get(key, 0.0), float(scores[idx]))
    for item in sources:
        item["score"] = round(score_by_key.get((item["content_id"], item["heading"]), 0.0), 3)

    return RetrievalResult(chunks=selected, sources=sources, degraded=False)
