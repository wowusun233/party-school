"""知识检索服务（RAG）。

对外**只暴露 `retrieve` 与 `RetrievalResult`** —— 其余模块是内部实现。
调用方不要绕过这里直接碰 `store`，否则会跳过降级逻辑。
"""

from app.services.knowledge.retriever import (
    RetrievalResult,
    build_sources,
    dedupe_by_text,
    format_chunks_for_prompt,
    merge_adjacent,
    rank_hits,
    retrieve,
)

__all__ = [
    "RetrievalResult",
    "retrieve",
    "build_sources",
    "dedupe_by_text",
    "format_chunks_for_prompt",
    "merge_adjacent",
    "rank_hits",
]
