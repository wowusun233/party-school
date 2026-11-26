"""建立 / 重建 RAG 知识索引（切块 + 向量）。

用法(在项目根目录执行):
    cd backend && ..\\.venv\\Scripts\\python.exe scripts\\build_rag_index.py
    cd backend && ..\\.venv\\Scripts\\python.exe scripts\\build_rag_index.py --content-id 7
    cd backend && ..\\.venv\\Scripts\\python.exe scripts\\build_rag_index.py --force
    cd backend && ..\\.venv\\Scripts\\python.exe scripts\\build_rag_index.py --probe "党员义务是什么"

说明
----
· 幂等：正文 md5 没变的篇会自动跳过（--force 可强制重算）。
· 没下模型也能跑：只建文本块、不建向量；检索会因无向量自动降级。
· `--probe` 用来**校准阈值**：打印某个问题的候选块分数，看 0.35 这刀切在哪。
· 只索引 published 的内容。
"""

import argparse
import asyncio
import sys
from pathlib import Path

# 允许 `python backend/scripts/xxx.py` 直接跑
PROJECT_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = Path(__file__).resolve().parents[1]
for _p in (str(PROJECT_ROOT), str(BACKEND_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

PROBE_QUESTIONS = [
    "党员的义务是什么",
    "入党需要什么条件",
    "党的最高理想和最终目标是什么",
    "宪法修改了几次",
    "党的全国代表大会多久开一次",
    "民主集中制的基本原则是什么",
]


async def _cmd_build(args) -> int:
    from app.database import AsyncSessionLocal, init_db
    from app.services.knowledge import indexer

    await init_db()
    async with AsyncSessionLocal() as db:
        result = await indexer.rebuild_all(db, force=args.force, content_id=args.content_id)
    print(
        f"完成：扫描 {result['contents']} 篇，写入 {result['chunks']} 块，"
        f"跳过 {result['skipped']} 篇（正文未变）"
    )
    return 0


async def _cmd_probe(args) -> int:
    """打印候选块的分数分布，用来人工校准 RAG_SCORE_THRESHOLD。"""
    from app.config import settings
    from app.database import AsyncSessionLocal
    from app.services.knowledge import store

    from ai_models import embedding

    if not embedding.embedding_available():
        print("模型不可用，无法 probe。先跑 download_embedding_model.py")
        return 1

    questions = args.probe or PROBE_QUESTIONS
    async with AsyncSessionLocal() as db:
        chunks, matrix = await store.load_all(db)
        if not chunks:
            print("索引为空，先跑一次不带参数的本脚本建索引")
            return 1
        print(f"当前共 {len(chunks)} 块，阈值设置 {settings.RAG_SCORE_THRESHOLD}\n")
        for question in questions:
            q = embedding.encode_query(question)
            scores = matrix @ q
            order = scores.argsort()[::-1][:5]
            print(f"问：{question}")
            for rank, idx in enumerate(order, 1):
                chunk = chunks[idx]
                mark = "✓" if scores[idx] >= settings.RAG_SCORE_THRESHOLD else "✗"
                print(f"  {mark} {rank}. {scores[idx]:.3f}  {chunk.heading_path}")
                print(f"        {chunk.text[:60].replace(chr(10), ' ')}…")
            print()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="建立 RAG 知识索引")
    parser.add_argument("--content-id", type=int, default=None, help="只重建某一篇")
    parser.add_argument("--force", action="store_true", help="正文没变也强制重算向量")
    parser.add_argument(
        "--probe",
        nargs="*",
        default=None,
        help="校准阈值：打印这些问题的候选块分数（不给问题则用内置 6 条）",
    )
    args = parser.parse_args()

    if args.probe is not None:
        return asyncio.run(_cmd_probe(args))
    return asyncio.run(_cmd_build(args))


if __name__ == "__main__":
    raise SystemExit(main())
