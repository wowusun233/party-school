"""从 backend 目录执行 python -m scripts.migrate_adaptive，可从未安装修订模块的版本直接升级。"""
import asyncio

from app.database import engine, ensure_adaptive_tables


async def migrate():
    try:
        await ensure_adaptive_tables()
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(migrate())
