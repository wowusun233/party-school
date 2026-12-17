# -*- coding: utf-8 -*-
"""清空 questions.ai_analysis 缓存。

AI 解析提示词已从「按字母讲解」改成「按选项内容讲解」，
旧缓存里写的是原始选项字母（A/B/C/D），在打乱选项的考试界面里会错位。
清空后，用户下次查看解析会自动按新规则重新生成。

用法：
    cd /opt/party-school/backend
    ../.venv/bin/python -m app.scripts.clear_ai_analysis
"""

import asyncio
import os
import sys

_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
for _p in (_ROOT, os.path.join(_ROOT, "backend")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from sqlalchemy import update  # noqa: E402

from app.database import AsyncSessionLocal  # noqa: E402
from app.models.question import Question  # noqa: E402


async def main() -> None:
    async with AsyncSessionLocal() as db:
        result = await db.execute(
            update(Question)
            .where(Question.ai_analysis.is_not(None))
            .values(ai_analysis=None)
        )
        await db.commit()
        print(f"已清除 AI 解析缓存：{result.rowcount} 道题")


if __name__ == "__main__":
    asyncio.run(main())
