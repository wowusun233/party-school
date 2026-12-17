"""知识块与向量的读写（唯一碰这两张表的模块）。

调用方不要直接碰 ORM —— 全部走这里，保证「替换某篇的块」永远是幂等操作，
且不会留下孤立的向量行。
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.knowledge import ContentChunk, ContentEmbedding
from app.services.knowledge.chunker import Chunk

# 本项目 `ai_models/` 在**项目根**（不在 backend/ 下），而生产是以 backend/ 为 CWD
# 启动 uvicorn 的，sys.path 里只有 backend/ —— 直接 `import ai_models` 会 ModuleNotFoundError。
# `ai_service.py` 也是这么把项目根补进去的。
#
# ⚠️ 这段必须在 `from ai_models...` **之前**：knowledge 包可能先于 ai_service 被导入
#   （Task 7 的 content_service 就要 import indexer），那时若 sys.path 还没补好，
#   整条 import 链会炸、后端启动直接崩溃 —— 违背「RAG 不可用绝不影响启动」的承诺。
_project_root = Path(__file__).resolve().parents[4]
if str(_project_root) not in sys.path:
    sys.path.insert(0, str(_project_root))

from ai_models.embedding import pack_vector, unpack_vector  # noqa: E402


async def replace_chunks(
    db: AsyncSession,
    content_id: int,
    chunks: list[Chunk],
    *,
    content_hash: str,
    vectors=None,
    model: str = "",
    dim: int = 0,
) -> int:
    """把某篇的块整体替换掉（幂等）。返回写入的块数。

    vectors 为 None 或空 = 只写块、不写向量（比如模型还没下载）。
    """
    # 先删旧块（向量随 ON DELETE CASCADE 一起走），再插新块。
    # 不用 upsert：块边界一变，chunk_index 整体错位，逐条更新只会更乱。
    await db.execute(delete(ContentChunk).where(ContentChunk.content_id == content_id))
    await db.flush()

    rows: list[ContentChunk] = []
    for chunk in chunks:
        row = ContentChunk(
            content_id=content_id,
            chunk_index=chunk.index,
            text=chunk.text,
            heading_path=chunk.heading_path,
            char_start=chunk.char_start,
            char_end=chunk.char_end,
            content_hash=content_hash,
        )
        db.add(row)
        rows.append(row)
    await db.flush()

    if vectors is not None and len(vectors) == len(rows):
        for row, vec in zip(rows, vectors):
            db.add(
                ContentEmbedding(
                    chunk_id=row.id,
                    model=model,
                    dim=int(dim) or len(vec),
                    vector=pack_vector(vec),
                )
            )
    await db.commit()
    return len(rows)


async def load_all(
    db: AsyncSession, content_id: int | None = None, *, public_only: bool = False
) -> tuple[list[ContentChunk], np.ndarray]:
    """读出块与向量矩阵 (N, dim)。没有向量的块会被跳过。"""
    stmt = (
        select(ContentChunk, ContentEmbedding.vector)
        .join(ContentEmbedding, ContentEmbedding.chunk_id == ContentChunk.id)
        .order_by(ContentChunk.content_id, ContentChunk.chunk_index)
    )
    if content_id is not None:
        stmt = stmt.where(ContentChunk.content_id == content_id)

    if public_only:
        from app.models.learning_content import LearningContent
        stmt = stmt.join(LearningContent, LearningContent.id == ContentChunk.content_id).where(
            LearningContent.status == "published", LearningContent.is_public.is_(True))
    rows = (await db.execute(stmt)).all()
    if not rows:
        return [], np.zeros((0, 0), dtype=np.float32)

    chunks = [row[0] for row in rows]
    matrix = np.vstack([unpack_vector(row[1]) for row in rows]).astype(np.float32)
    return chunks, matrix


async def get_hash(db: AsyncSession, content_id: int) -> str | None:
    """取某篇当前索引对应的正文 md5；没建过块返回 None。"""
    result = await db.execute(
        select(ContentChunk.content_hash)
        .where(ContentChunk.content_id == content_id)
        .limit(1)
    )
    return result.scalar_one_or_none()


async def total_chunks(db: AsyncSession) -> int:
    result = await db.execute(select(func.count()).select_from(ContentChunk))
    return result.scalar() or 0


async def drop_embeddings(db: AsyncSession) -> int:
    """清空全部向量（换模型后重算用），文本块保留。"""
    result = await db.execute(delete(ContentEmbedding))
    await db.commit()
    return result.rowcount or 0
