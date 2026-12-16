# -*- coding: utf-8 -*-
"""重建全部内容的知识索引（服务器上执行一次）。

用法：
    cd /opt/party-school/backend
    ../.venv/bin/python -m app.scripts.reindex_all
"""

import asyncio
import os
import sys

from sqlalchemy import select

from app.database import AsyncSessionLocal
from app.models.learning_content import LearningContent
from app.services.knowledge.indexer import reindex_content


async def main() -> None:
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(LearningContent))).scalars().all()
        print(f"内容总数: {len(rows)}")
        ok = fail = empty = 0
        for c in rows:
            try:
                n = await reindex_content(db, c.id)
                if n:
                    ok += 1
                    print(f"  [OK] id={c.id} 块数={n} {c.title[:26]}")
                else:
                    empty += 1
            except Exception as exc:  # noqa: BLE001
                fail += 1
                print(f"  [失败] id={c.id} {type(exc).__name__}: {exc}")
        print(f"完成：成功 {ok}，空内容 {empty}，失败 {fail}")


if __name__ == "__main__":
    asyncio.run(main())
