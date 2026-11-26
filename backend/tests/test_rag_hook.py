"""增量钩子测试。

核心断言：**建索引失败不能让保存内容失败**。这条如果破了，
以后 embedding 模型坏一次，后台就发不出文章了。
"""

import asyncio

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.database import Base
from app.schemas.content import ContentCreate
from app.services import content_service


def _run(coro_fn):
    async def _main():
        engine = create_async_engine(
            "sqlite+aiosqlite:///:memory:", poolclass=StaticPool, connect_args={"check_same_thread": False}
        )
        # **故意不开 PRAGMA foreign_keys**：这里要测的是「索引钩子失败不影响保存」，
        #   create_content 的 created_by=1 在空 users 表下会违反外键，
        #   开了 PRAGMA 就测不到我们想测的那件事。
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        try:
            async with async_sessionmaker(bind=engine, expire_on_commit=False)() as db:
                return await coro_fn(db)
        finally:
            await engine.dispose()

    return asyncio.run(_main())


def _payload(title="测试文章") -> ContentCreate:
    return ContentCreate(
        title=title,
        content_type="article",
        body_text="第一条 内容甲。\n\n第二条 内容乙。",
        is_public=True,
    )


class TestHook:
    def test_reindex_is_called_on_create(self, monkeypatch):
        calls: list[int] = []

        async def _fake(db, content_id, **_kw):
            calls.append(content_id)
            return 1

        monkeypatch.setattr(content_service, "reindex_content", _fake, raising=False)

        async def scene(db):
            return await content_service.create_content(db, _payload(), user_id=1)

        created = _run(scene)
        assert calls == [created.id]

    def test_index_failure_does_not_break_create(self, monkeypatch):
        async def _boom(db, content_id, **_kw):
            raise RuntimeError("模型炸了")

        monkeypatch.setattr(content_service, "reindex_content", _boom, raising=False)

        async def scene(db):
            return await content_service.create_content(db, _payload(), user_id=1)

        created = _run(scene)  # 不抛异常就是通过
        assert created.id is not None
