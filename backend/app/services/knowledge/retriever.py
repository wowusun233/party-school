"""检索：问题 → 相关的知识块 → prompt 片段 + 前端引用列表。

**降级是这个模块的核心职责**。任何一环不可用（模型没下、索引没建、
向量为空、异常），都返回 `degraded=True`，让调用方原样走回旧的截断路径。
绝不允许出现「上了 RAG，反而连原来能答的也答不上来」。
"""

from __future__ import annotations

import logging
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
    """把同一篇里 chunk_index 连续的块拼成一整块（避免重叠内容送两遍）。

    返回的是**新建的轻量对象**（复用 ContentChunk 类但未入库），
    这样调用方拿到的 text 已经是拼好的。
    """
    if not chunks:
        return []

    ordered = sorted(chunks, key=lambda c: (c.content_id, c.chunk_index))
    merged: list[ContentChunk] = []
    for chunk in ordered:
        last = merged[-1] if merged else None
        if (
            last is not None
            and last.content_id == chunk.content_id
            and chunk.chunk_index == last.chunk_index + 1
        ):
            merged[-1] = ContentChunk(
                id=last.id,
                content_id=last.content_id,
                chunk_index=last.chunk_index,
                text=last.text + chunk.text,
                heading_path=last.heading_path,
                char_start=last.char_start,
                char_end=chunk.char_end,
                content_hash=last.content_hash,
            )
        else:
            merged.append(
                ContentChunk(
                    id=chunk.id,
                    content_id=chunk.content_id,
                    chunk_index=chunk.chunk_index,
                    text=chunk.text,
                    heading_path=chunk.heading_path,
                    char_start=chunk.char_start,
                    char_end=chunk.char_end,
                    content_hash=chunk.content_hash,
                )
            )
    return merged


def build_sources(chunks: list[ContentChunk]) -> list[dict]:
    """组装给前端的引用列表。同篇同章节只留一条（否则卡片会重复）。"""
    seen: set[tuple[int, str]] = set()
    sources: list[dict] = []
    for chunk in chunks:
        key = (chunk.content_id, chunk.heading_path)
        if key in seen:
            continue
        seen.add(key)
        sources.append(
            {
                "content_id": chunk.content_id,
                "title": (chunk.heading_path.split(" / ")[0] if chunk.heading_path else ""),
                "heading": chunk.heading_path,
                "text": chunk.text[:SOURCE_TEXT_LIMIT],
                "score": 0.0,  # 由 retrieve() 回填
            }
        )
    return sources


def format_chunks_for_prompt(chunks: list[ContentChunk]) -> str:
    """拼成 prompt 里的【相关原文片段】。**纯函数**。"""
    if not chunks:
        return ""
    lines: list[str] = []
    for i, chunk in enumerate(chunks, 1):
        heading = f"（{chunk.heading_path}）" if chunk.heading_path else ""
        lines.append(f"[{i}]{heading}{chunk.text}")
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
        chunks, matrix = await store.load_all(db, content_id)
    except Exception as exc:  # noqa: BLE001 —— 检索失败绝不能影响对话
        logger.warning("[rag] 读索引失败: %s", exc)
        return RetrievalResult()

    if not chunks or matrix.size == 0:
        return RetrievalResult()

    try:
        query = embedding.encode_query(question)
        scores = matrix @ query  # 已 L2 归一化 → 内积即余弦
    except Exception as exc:  # noqa: BLE001
        logger.warning("[rag] 编码查询失败: %s", exc)
        return RetrievalResult()

    hit_indexes = rank_hits(scores, settings.RAG_SCORE_THRESHOLD, settings.RAG_TOP_K)
    if not hit_indexes:
        # 检索正常但一条都不够相关 → 同样降级回截断路径
        return RetrievalResult()

    # 按块文本去重：不同篇正文可能完全相同（本项目里宪法有两篇一字不差）。
    # hit_indexes 已按分数降序，所以先出现的分数更高，保留它即可。
    selected = dedupe_by_text([chunks[i] for i in hit_indexes])
    selected = merge_adjacent(selected)
    selected = _cap_total_chars(selected, settings.RAG_MAX_CONTEXT_CHARS)

    sources = build_sources(selected)
    # 回填分数：按 content_id + heading 找到对应块的最高分
    score_by_key: dict[tuple[int, str], float] = {}
    for idx in hit_indexes:
        chunk = chunks[idx]
        key = (chunk.content_id, chunk.heading_path)
        score_by_key[key] = max(score_by_key.get(key, 0.0), float(scores[idx]))
    for item in sources:
        item["score"] = round(score_by_key.get((item["content_id"], item["heading"]), 0.0), 3)

    return RetrievalResult(chunks=selected, sources=sources, degraded=False)
