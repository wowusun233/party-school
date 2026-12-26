"""旧 SQLite 项目即使关闭开发播种，题库管理也应能读取全部原题。"""
import pytest
from sqlalchemy import inspect, select
from sqlalchemy.ext.asyncio import create_async_engine

from app import database, models
from app.config import settings
from app.main import app
from test_policy_workflow import STEM, api


@pytest.mark.asyncio
async def test_existing_bank_upgrades_without_seeding_or_changing_questions(api, monkeypatch):
    engine = api.sessions.kw["bind"]
    monkeypatch.setattr(database, "engine", engine)
    monkeypatch.setattr(settings, "DEBUG", False)
    monkeypatch.setattr(settings, "DATABASE_URL", str(engine.url))
    added = (models.PolicyRevision, models.QuestionRevision, models.RevisionStudy, *models.ADAPTIVE_MODELS)
    questions = select(models.Question.__table__)
    async with engine.begin() as conn:
        before = (await conn.execute(questions)).all()
        await conn.run_sync(database.Base.metadata.drop_all, tables=[model.__table__ for model in added])
    for _ in range(2):
        async with app.router.lifespan_context(app):
            response = await api("/questions/?page=1&page_size=10")
            assert response["total"] == 1
            assert response["items"][0]["stem"] == STEM
            assert not response["items"][0]["held"]
            await api("/adaptive/overview")
            assert await api("/policy-revisions/") == []
    async with engine.connect() as conn:
        assert (await conn.execute(questions)).all() == before
        names = await conn.run_sync(lambda sync: inspect(sync).get_table_names())
        assert all(model.__tablename__ in names for model in added)


@pytest.mark.asyncio
async def test_automatic_upgrade_skips_unrelated_database(monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    monkeypatch.setattr(database, "engine", engine)
    try:
        await database.ensure_adaptive_tables(existing_only=True)
        async with engine.connect() as conn:
            assert not await conn.run_sync(lambda sync: inspect(sync).get_table_names())
    finally:
        await engine.dispose()
