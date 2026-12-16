# -*- coding: utf-8 -*-
"""给没有封面的视频批量补首帧封面（在服务器上跑）。

用法（服务器）：
    cd /opt/party-school/backend
    ../.venv/bin/python -m app.scripts.fix_video_covers
"""

import asyncio
import os
import sys

from sqlalchemy import select

from app.database import AsyncSessionLocal
from app.models.learning_content import LearningContent
from app.services.video_cover import extract_cover


def _kind(c) -> str:
    ct = getattr(c, "content_type", "")
    return getattr(ct, "value", str(ct)) or ""


async def main() -> None:
    async with AsyncSessionLocal() as db:
        rows = (
            await db.execute(
                select(LearningContent).where(LearningContent.video_url.isnot(None))
            )
        ).scalars().all()

        todo = [c for c in rows if _kind(c) == "video" and not c.cover_image_url]
        print(f"视频总数 {len(rows)}，缺封面 {len(todo)}")
        ok = 0
        for c in todo:
            cover = extract_cover(c.video_url or "", c.id)
            if cover:
                c.cover_image_url = cover
                ok += 1
                print(f"  [OK] id={c.id} {c.title[:24]} -> {cover}")
            else:
                print(f"  [跳过] id={c.id} {c.title[:24]}（文件缺失或抽帧失败）")
        if ok:
            await db.commit()
        print(f"完成：{ok} 个视频已生成封面")


if __name__ == "__main__":
    asyncio.run(main())
