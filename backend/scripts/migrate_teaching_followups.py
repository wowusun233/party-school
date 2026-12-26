"""从 backend 运行 python -m scripts.migrate_teaching_followups，SQLite 可加 --backup 新文件路径。"""
import argparse
import asyncio
from contextlib import closing
from pathlib import Path
import sqlite3

from sqlalchemy import inspect

from app.config import settings
from app.database import engine
from app.models.teaching_followup import TeachingFollowup


def install(conn):
    inspector = inspect(conn)
    if not all(inspector.has_table(name) for name in ("learning_tasks", "tests", "organizations")):
        raise RuntimeError("未找到已有业务表，请先核对连接的数据库。")
    table = TeachingFollowup.__table__
    if inspector.has_table(table.name):
        if set(table.columns.keys()) - {c["name"] for c in inspector.get_columns(table.name)}:
            raise RuntimeError("已有复查表缺少必要字段，请先核对数据库版本。")
        return
    table.create(conn)


def _check_and_backup(backup: Path | None):
    if settings.DEBUG:
        raise RuntimeError("请先关闭 DEBUG，再执行复查表迁移。")
    if engine.dialect.name != "sqlite":
        if backup is not None:
            raise RuntimeError("--backup 仅用于 SQLite，其他数据库请单独备份。")
        return
    source = Path(engine.url.database or "").resolve()
    if not source.is_file() or not source.stat().st_size:
        raise RuntimeError("找不到已有 SQLite 业务库，已停止迁移。")
    if backup is None:
        return
    # 使用 SQLite 在线备份 API，包含已提交但仍在 WAL 中的记录。拒绝覆盖任何旧备份。
    backup.touch(mode=0o600, exist_ok=False)
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as db, \
            closing(sqlite3.connect(backup)) as copy:
        db.backup(copy)
        if copy.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
            raise RuntimeError("SQLite 备份校验失败，已停止迁移。")


async def migrate(backup: Path | None = None):
    try:
        _check_and_backup(backup)
        async with engine.begin() as conn:
            await conn.run_sync(install)
    finally:
        await engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backup", type=Path, help="迁移前的 SQLite 快照，必须为新文件")
    asyncio.run(migrate(parser.parse_args().backup))
    print("教学复查表已就绪")
