"""存储层测试。

项目 tests/ 没有 DB 夹具、也没配 pytest-asyncio —— 所以这里用
`asyncio.run()` 在同步测试里跑异步代码，并用**内存 SQLite + StaticPool**
（同一个连接，否则每个连接看到的都是新的空库）。
"""

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401 —— 触发全部模型注册到 Base.metadata
from app.database import Base
from app.services.knowledge.chunker import Chunk
from app.services.knowledge import store


def _make_session_factory():
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    return engine, async_sessionmaker(bind=engine, expire_on_commit=False)


def _run(coro_fn):
    """建库 → 跑场景 → 收尾，全在一个 asyncio.run 里。"""

    async def _main():
        engine, factory = _make_session_factory()
        async with engine.begin() as conn:
            await conn.exec_driver_sql("PRAGMA foreign_keys=ON")
            await conn.run_sync(Base.metadata.create_all)
            # content_chunks.content_id 有外键指向 learning_contents。
            # 开了 FK 就必须先有对应内容行，否则插块直接违反外键。
            # 四个额外的列（video_duration / view_count / is_public / status）是
            # Python 侧 `default=`，裸 SQL 不走 ORM 默认值，而它们又是 NOT NULL ——
            # 不显式给值会 IntegrityError。created_at/updated_at 有 server_default，不用管。
            await conn.exec_driver_sql(
                "INSERT INTO learning_contents "
                "(id, title, content_type, video_duration, view_count, is_public, status) VALUES "
                "(1,'测试一','article',0,0,0,'draft'),"
                "(2,'测试二','article',0,0,0,'draft'),"
                "(3,'测试三','article',0,0,0,'draft')"
            )
        try:
            async with factory() as db:
                return await coro_fn(db)
        finally:
            await engine.dispose()

    return asyncio.run(_main())


def _chunks(n: int) -> list[Chunk]:
    return [
        Chunk(index=i, text=f"片段{i}", heading_path=f"标题 / 第{i}条", char_start=i * 10, char_end=i * 10 + 5)
        for i in range(n)
    ]


class TestReplace:
    def test_replace_inserts_chunks(self):
        async def scene(db):
            await store.replace_chunks(db, 1, _chunks(3), content_hash="abc")
            return await store.total_chunks(db)

        assert _run(scene) == 3

    def test_replace_is_idempotent(self):
        async def scene(db):
            await store.replace_chunks(db, 1, _chunks(3), content_hash="abc")
            await store.replace_chunks(db, 1, _chunks(2), content_hash="def")
            return await store.total_chunks(db)

        assert _run(scene) == 2

    def test_replace_clears_old_embeddings(self):
        async def scene(db):
            await store.replace_chunks(db, 1, _chunks(2), content_hash="abc", vectors=[[0.1] * 3, [0.2] * 3], model="m", dim=3)
            await store.replace_chunks(db, 1, _chunks(2), content_hash="def")
            chunks, matrix = await store.load_all(db, 1)
            return matrix.size

        assert _run(scene) == 0

    def test_other_contents_untouched(self):
        async def scene(db):
            await store.replace_chunks(db, 1, _chunks(2), content_hash="a")
            await store.replace_chunks(db, 2, _chunks(3), content_hash="b")
            await store.replace_chunks(db, 1, _chunks(1), content_hash="c")
            return await store.total_chunks(db)

        assert _run(scene) == 4


class TestLoad:
    def test_load_all_returns_chunks_and_matrix(self):
        async def scene(db):
            await store.replace_chunks(db, 1, _chunks(2), content_hash="a", vectors=[[0.1, 0.2], [0.3, 0.4]], model="m", dim=2)
            return await store.load_all(db)

        chunks, matrix = _run(scene)
        assert [c.chunk_index for c in chunks] == [0, 1]
        assert matrix.shape == (2, 2)

    def test_load_filters_by_content_id(self):
        async def scene(db):
            await store.replace_chunks(db, 1, _chunks(1), content_hash="a", vectors=[[1.0, 0.0]], model="m", dim=2)
            await store.replace_chunks(db, 2, _chunks(2), content_hash="b", vectors=[[0.0, 1.0], [0.5, 0.5]], model="m", dim=2)
            chunks, _ = await store.load_all(db, content_id=2)
            return len(chunks)

        assert _run(scene) == 2

    def test_load_empty_returns_empty_matrix(self):
        async def scene(db):
            return await store.load_all(db)

        chunks, matrix = _run(scene)
        assert chunks == []
        assert matrix.shape[0] == 0


class TestHash:
    def test_hash_roundtrip(self):
        async def scene(db):
            await store.replace_chunks(db, 1, _chunks(1), content_hash="hash-1")
            return await store.get_hash(db, 1)

        assert _run(scene) == "hash-1"

    def test_missing_hash_returns_none(self):
        async def scene(db):
            return await store.get_hash(db, 999)

        assert _run(scene) is None


class TestCascade:
    def test_cascade_deletes_by_foreign_key(self):
        """SQLite 只在开了 PRAGMA foreign_keys 时才有级联 —— 已开。"""

        async def scene(db):
            from sqlalchemy import text

            await store.replace_chunks(db, 1, _chunks(2), content_hash="a", vectors=[[0.1], [0.2]], model="m", dim=1)
            await db.execute(text("DELETE FROM content_chunks WHERE content_id = 1"))
            await db.commit()
            return await store.total_chunks(db)

        assert _run(scene) == 0


class TestDropEmbeddings:
    def test_drop_embeddings_keeps_chunks(self):
        async def scene(db):
            await store.replace_chunks(db, 1, _chunks(2), content_hash="a", vectors=[[0.1], [0.2]], model="m", dim=1)
            removed = await store.drop_embeddings(db)
            return removed, await store.total_chunks(db)

        removed, chunks = _run(scene)
        assert removed == 2
        assert chunks == 2
