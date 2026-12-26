"""从 backend 目录运行 python -m scripts.migrate_policy_revisions。仅创建缺失的三张表。"""
import asyncio

from app.database import Base, engine
from app.models.policy import PolicyRevision, QuestionRevision, RevisionStudy


async def migrate():
    tables = [model.__table__ for model in (PolicyRevision, QuestionRevision, RevisionStudy)]
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all, tables=tables, checkfirst=True)
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(migrate())
