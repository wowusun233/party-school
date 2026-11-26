"""建索引：把一篇正文切成块、算好向量、写进两张表。

两条入口共用：
· 全量脚本 `backend/scripts/build_rag_index.py`（演示前跑一次）
· 后台发布/修改内容时的增量钩子（`content_service` 调用）

铁律：**索引失败绝不能影响业务**。调用方（content_service）必须吞掉异常，
这里也只在真正的编码失败时记日志、继续写块 —— 块在、向量没有，检索会
自动降级，不会报错。
"""

from __future__ import annotations

import hashlib
import logging

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.learning_content import ContentStatusEnum, LearningContent
from app.services.knowledge import chunker, store

from ai_models import embedding

logger = logging.getLogger(__name__)


def content_hash(body: str | None) -> str:
    """正文的 md5。**纯函数**，用来判断某篇要不要重建。"""
    return hashlib.md5((body or "").encode("utf-8")).hexdigest()


async def reindex_content(
    db: AsyncSession, content_id: int, *, force: bool = False
) -> int:
    """重建一篇的索引。返回写入的块数（hash 未变被跳过时返回 0）。

    只索引 **published** 的内容 —— 草稿学员看不到，不该进检索。
    """
    result = await db.execute(select(LearningContent).where(LearningContent.id == content_id))
    content = result.scalar_one_or_none()
    if content is None:
        return 0

    if content.status != ContentStatusEnum.published:
        # 从「已发布」改回草稿/归档：清掉旧块，否则学员还能检索到
        await store.replace_chunks(db, content_id, [], content_hash="")
        return 0

    body = (content.body_text or content.summary or "").strip()
    new_hash = content_hash(body)

    if not force:
        old_hash = await store.get_hash(db, content_id)
        if old_hash == new_hash:
            return 0

    chunks = chunker.split_content(
        content.title or "",
        body,
        size=settings.RAG_CHUNK_SIZE,
        overlap=settings.RAG_CHUNK_OVERLAP,
    )
    if not chunks:
        await store.replace_chunks(db, content_id, [], content_hash=new_hash)
        return 0

    vectors = None
    model = ""
    dim = 0
    if embedding.embedding_available():
        try:
            vectors = embedding.encode_documents([c.text for c in chunks])
            model = embedding.EMBEDDING_MODEL
            # 返回的可能是 ndarray，也可能是 list（测试里的假编码器就是 list），
            # 所以按第一行的长度取维度，不依赖 .shape —— 否则被下面的 except 吞掉，
            # 向量静默丢失，只有等到检索降级时才会发现。
            dim = len(vectors[0]) if len(vectors) else 0
        except Exception as exc:  # noqa: BLE001 —— 编码失败不该让建索引整体失败
            logger.warning("[rag] 编码失败 content_id=%s: %s（只写块，不写向量）", content_id, exc)
            vectors = None

    count = await store.replace_chunks(
        db,
        content_id,
        chunks,
        content_hash=new_hash,
        vectors=vectors,
        model=model,
        dim=dim,
    )
    logger.info("[rag] 建索引 content_id=%s chunks=%s vectors=%s", content_id, count, vectors is not None)
    return count


async def rebuild_all(
    db: AsyncSession, *, force: bool = False, content_id: int | None = None
) -> dict:
    """全量（或指定一篇）重建。返回汇总，供脚本打印。"""
    stmt = select(LearningContent.id)
    if content_id is not None:
        stmt = stmt.where(LearningContent.id == content_id)
    ids = list((await db.execute(stmt)).scalars().all())

    total_chunks = 0
    skipped = 0
    for cid in ids:
        written = await reindex_content(db, cid, force=force)
        if written == 0:
            skipped += 1
        total_chunks += written

    return {"contents": len(ids), "chunks": total_chunks, "skipped": skipped}
