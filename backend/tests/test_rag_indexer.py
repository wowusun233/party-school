"""建索引测试。

embedding 用**假实现**替换（不加载真实模型），这样能测「有没有调编码」
和「hash 没变就不重算」，而不依赖机器上有没有模型文件。
"""

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.database import Base
from app.models.learning_content import ContentStatusEnum, ContentTypeEnum, LearningContent
from app.services.knowledge import indexer, store
from ai_models import embedding


def _factory():
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:", poolclass=StaticPool, connect_args={"check_same_thread": False}
    )
    return engine, async_sessionmaker(bind=engine, expire_on_commit=False)


def _run(coro_fn):
    async def _main():
        engine, factory = _factory()
        async with engine.begin() as conn:
            await conn.exec_driver_sql("PRAGMA foreign_keys=ON")
            await conn.run_sync(Base.metadata.create_all)
        try:
            async with factory() as db:
                return await coro_fn(db)
        finally:
            await engine.dispose()

    return asyncio.run(_main())


def _fake_encoder(monkeypatch, calls: list[int]):
    """把模型替换成「永远可用、返回固定 2 维向量」，并记录被调用次数。"""

    def _encode(texts):
        calls.append(len(texts))
        return [[0.6, 0.8] for _ in texts]

    monkeypatch.setattr(indexer.embedding, "embedding_available", lambda: True)
    monkeypatch.setattr(indexer.embedding, "encode_documents", _encode)
    monkeypatch.setattr(indexer.embedding, "EMBEDDING_DIM", 2)


async def _add_content(db, *, title="党章", body="第一条 内容甲。\n\n第二条 内容乙。"):
    content = LearningContent(
        title=title,
        content_type=ContentTypeEnum.article,
        body_text=body,
        status=ContentStatusEnum.published,
    )
    db.add(content)
    await db.commit()
    await db.refresh(content)
    return content


class TestHash:
    def test_same_body_same_hash(self):
        assert indexer.content_hash("abc") == indexer.content_hash("abc")

    def test_different_body_different_hash(self):
        assert indexer.content_hash("abc") != indexer.content_hash("abd")

    def test_none_body_is_stable(self):
        assert indexer.content_hash(None) == indexer.content_hash("")


class TestReindex:
    def test_creates_chunks_and_vectors(self, monkeypatch):
        calls: list[int] = []
        _fake_encoder(monkeypatch, calls)

        async def scene(db):
            content = await _add_content(db)
            n = await indexer.reindex_content(db, content.id)
            chunks, matrix = await store.load_all(db)
            return n, len(chunks), matrix.shape

        n, chunk_count, shape = _run(scene)
        assert n == chunk_count > 0
        assert shape == (chunk_count, 2)
        assert calls  # 确实调过编码

    def test_skips_when_hash_unchanged(self, monkeypatch):
        calls: list[int] = []
        _fake_encoder(monkeypatch, calls)

        async def scene(db):
            content = await _add_content(db)
            await indexer.reindex_content(db, content.id)
            calls.clear()
            n = await indexer.reindex_content(db, content.id)  # 第二次：内容没变
            return n, len(calls)

        n, encode_calls = _run(scene)
        assert n == 0
        assert encode_calls == 0

    def test_force_rebuilds_even_when_unchanged(self, monkeypatch):
        calls: list[int] = []
        _fake_encoder(monkeypatch, calls)

        async def scene(db):
            content = await _add_content(db)
            await indexer.reindex_content(db, content.id)
            calls.clear()
            n = await indexer.reindex_content(db, content.id, force=True)
            return n, len(calls)

        n, encode_calls = _run(scene)
        assert n > 0
        assert encode_calls == 1

    def test_rebuild_after_body_change(self, monkeypatch):
        calls: list[int] = []
        _fake_encoder(monkeypatch, calls)

        async def scene(db):
            content = await _add_content(db)
            await indexer.reindex_content(db, content.id)
            content.body_text = "完全不同的正文" * 200
            await db.commit()
            n = await indexer.reindex_content(db, content.id)
            return n

        assert _run(scene) > 0

    def test_draft_content_is_skipped(self, monkeypatch):
        calls: list[int] = []
        _fake_encoder(monkeypatch, calls)

        async def scene(db):
            content = await _add_content(db)
            content.status = ContentStatusEnum.draft
            await db.commit()
            n = await indexer.reindex_content(db, content.id)
            return n, await store.total_chunks(db)

        n, total = _run(scene)
        assert n == 0
        assert total == 0

    def test_without_model_still_writes_chunks(self, monkeypatch):
        """模型没下好时，块照样写（只是没有向量），检索会因无向量而降级。"""
        monkeypatch.setattr(indexer.embedding, "embedding_available", lambda: False)

        async def scene(db):
            content = await _add_content(db)
            n = await indexer.reindex_content(db, content.id)
            # 块数用 total_chunks 数，不用 load_all：load_all 与向量表是 inner join，
            # 只会返回「有向量」的块，用它数块会把这里的 0 误读成「块没写」。
            chunks, matrix = await store.load_all(db)
            return n, await store.total_chunks(db), len(chunks), matrix.shape[0]

        n, total, loaded, with_vec = _run(scene)
        assert n == total > 0
        assert loaded == 0 and with_vec == 0
