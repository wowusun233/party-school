# -*- coding: utf-8 -*-
"""把没有分类的题目用 AI 归类到现有分类（跑在服务器上）。

用法：
    cd /opt/party-school/backend
    ../.venv/bin/python -m app.scripts.categorize_questions
"""

import asyncio

from sqlalchemy import select

from app.database import AsyncSessionLocal
from app.models.question import Question, QuestionCategory
from app.services import question_ai_import as qai

BATCH_SIZE = 25


def _build_prompt(categories: list[str], count: int) -> str:
    return (
        "你是党员教育题库的分类助手。请为下面每一道题，从下列现有分类中选择最贴切的一个：\n"
        + "、".join(categories)
        + "\n\n只输出一个 JSON 对象，不要解释：\n"
        + '{"results":[{"index":0,"category":"分类名"}]}\n'
        + f"规则：\n1. 必须给出全部 {count} 道题的归类，index 从 0 开始逐题对应；\n"
        + "2. category 必须是上面列出的分类名之一，不能新造；\n"
        + "3. 实在无法判断时，选内容上最接近的一个。"
    )


async def classify_batch(questions, categories: list[str]) -> dict[int, str]:
    lines = []
    for i, q in enumerate(questions):
        stem = (q.stem or "").replace("\n", " ").strip()[:150]
        opts = ""
        if isinstance(q.options, dict) and q.options:
            opts = " " + " ".join(f"{k}.{str(v)[:40]}" for k, v in list(q.options.items())[:4])
        lines.append(f"[{i}] {stem}{opts}")

    data = await qai.ask_json(_build_prompt(categories, len(questions)), "\n".join(lines), max_tokens=2000)
    results = data.get("results") if isinstance(data, dict) else None
    out: dict[int, str] = {}
    if isinstance(results, list):
        for r in results:
            if not isinstance(r, dict):
                continue
            try:
                idx = int(r.get("index"))
            except (TypeError, ValueError):
                continue
            cat = str(r.get("category") or "").strip()
            if cat:
                out[idx] = cat
    return out


async def main() -> None:
    async with AsyncSessionLocal() as db:
        cats = list((await db.execute(select(QuestionCategory))).scalars().all())
        name_to_id = {c.name: c.id for c in cats}
        names = list(name_to_id.keys())

        pending = list(
            (await db.execute(select(Question).where(Question.category_id.is_(None)))).scalars().all()
        )
        print(f"现有分类：{'、'.join(names) or '（无）'}")
        print(f"未分类题目：{len(pending)} 道")
        if not pending or not names:
            return

        updated = 0
        for start in range(0, len(pending), BATCH_SIZE):
            batch = pending[start : start + BATCH_SIZE]
            try:
                mapping = await classify_batch(batch, names)
            except Exception as exc:  # noqa: BLE001
                print(f"  批次 {start // BATCH_SIZE + 1} 失败：{exc}")
                continue
            for idx, q in enumerate(batch):
                cat = qai.match_category(mapping.get(idx, ""), names)
                if cat in name_to_id:
                    q.category_id = name_to_id[cat]
                    updated += 1
            await db.commit()
            print(f"  已处理 {min(start + BATCH_SIZE, len(pending))}/{len(pending)}")

        remaining = len(pending) - updated
        print(f"完成：已归类 {updated} 道，仍未分类 {remaining} 道")


if __name__ == "__main__":
    asyncio.run(main())
