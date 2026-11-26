"""降级路径测试 —— 这是整套改造的安全底线。

任何一环不可用，都必须 `degraded=True`，且不得抛异常。
"""

import asyncio

import numpy as np
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.config import settings
from app.database import Base
from app.services.knowledge import retriever
from ai_models import embedding


def _run(coro_fn):
    async def _main():
        # 刻意不开 PRAGMA foreign_keys：这里只测检索能不能安全降级，
        # 为造数据去补 learning_contents 行没有意义，SQLite 默认也不校验外键。
        engine = create_async_engine(
            "sqlite+aiosqlite:///:memory:", poolclass=StaticPool, connect_args={"check_same_thread": False}
        )
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        try:
            async with async_sessionmaker(bind=engine, expire_on_commit=False)() as db:
                return await coro_fn(db)
        finally:
            await engine.dispose()

    return asyncio.run(_main())


class TestDegrade:
    def test_disabled_returns_degraded(self, monkeypatch):
        monkeypatch.setattr(settings, "RAG_ENABLED", False)

        async def scene(db):
            return await retriever.retrieve(db, "问题")

        result = _run(scene)
        assert result.degraded is True
        assert result.chunks == []

    def test_model_unavailable_returns_degraded(self, monkeypatch):
        monkeypatch.setattr(settings, "RAG_ENABLED", True)
        monkeypatch.setattr(embedding, "embedding_available", lambda: False)

        async def scene(db):
            return await retriever.retrieve(db, "问题")

        result = _run(scene)
        assert result.degraded is True

    def test_empty_index_returns_degraded(self, monkeypatch):
        monkeypatch.setattr(settings, "RAG_ENABLED", True)
        monkeypatch.setattr(embedding, "embedding_available", lambda: True)

        async def scene(db):
            return await retriever.retrieve(db, "问题")

        result = _run(scene)
        assert result.degraded is True

    def test_encode_exception_returns_degraded(self, monkeypatch):
        monkeypatch.setattr(settings, "RAG_ENABLED", True)
        monkeypatch.setattr(embedding, "embedding_available", lambda: True)

        from app.services.knowledge import store
        from app.services.knowledge.chunker import Chunk

        def _boom(_text):
            raise RuntimeError("模型炸了")

        monkeypatch.setattr(embedding, "encode_query", _boom)

        async def scene(db):
            # 直接写块+向量（走 store 的公开接口，避免手搓 ORM 踩外键）
            await store.replace_chunks(
                db,
                1,
                [Chunk(index=0, text="甲", heading_path="h", char_start=0, char_end=1)],
                content_hash="x",
                vectors=[[1.0, 0.0]],
                model="m",
                dim=2,
            )
            return await retriever.retrieve(db, "问题")

        result = _run(scene)
        assert result.degraded is True

    def test_all_below_threshold_returns_degraded(self, monkeypatch):
        monkeypatch.setattr(settings, "RAG_ENABLED", True)
        monkeypatch.setattr(settings, "RAG_SCORE_THRESHOLD", 0.99)
        monkeypatch.setattr(embedding, "embedding_available", lambda: True)
        monkeypatch.setattr(
            embedding, "encode_query", lambda _t: np.asarray([1.0, 0.0], dtype=np.float32)
        )

        from app.services.knowledge import store
        from app.services.knowledge.chunker import Chunk

        async def scene(db):
            # 向量是 [0, 1]，查询是 [1, 0] → 余弦 0.0，必然低于 0.99
            await store.replace_chunks(
                db,
                1,
                [Chunk(index=0, text="甲", heading_path="h", char_start=0, char_end=1)],
                content_hash="x",
                vectors=[[0.0, 1.0]],
                model="m",
                dim=2,
            )
            return await retriever.retrieve(db, "问题")

        result = _run(scene)
        assert result.degraded is True
