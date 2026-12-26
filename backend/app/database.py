"""Async SQLAlchemy engine, session factory, and dependency."""

from typing import AsyncGenerator

from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.config import settings

# ── Engine ────────────────────────────────────────────────────────────────────

_engine_kwargs = {"echo": False}
if "sqlite" in str(settings.DATABASE_URL):
    _engine_kwargs["connect_args"] = {"check_same_thread": False}
else:
    _engine_kwargs["pool_size"] = 20

engine = create_async_engine(str(settings.DATABASE_URL), **_engine_kwargs)


# Enable SQLite WAL mode for better concurrent read performance
async def _setup_sqlite_pragma():
    if "sqlite" in str(settings.DATABASE_URL):
        async with engine.connect() as conn:
            await conn.exec_driver_sql("PRAGMA journal_mode=WAL")
            await conn.exec_driver_sql("PRAGMA foreign_keys=ON")
            await conn.commit()

# ── Session factory ───────────────────────────────────────────────────────────

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    autocommit=False,
    autoflush=False,
    expire_on_commit=False,
)


# ── Declarative base ──────────────────────────────────────────────────────────

class Base(DeclarativeBase):
    """Base class for all ORM models."""


# ── Dependency ────────────────────────────────────────────────────────────────


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI dependency that yields an async database session.

    The session is automatically closed when the request finishes.
    """
    async with AsyncSessionLocal() as session:
        try:
            yield session
        finally:
            await session.close()


# ── Development helper ────────────────────────────────────────────────────────

# 旧库缺列补齐表(无 Alembic 的轻量迁移):表名 -> [(列名, 类型, 默认值)]
# 默认值为 None 时新增列可空(SQLite 的 ALTER TABLE ADD COLUMN 无需 DEFAULT)。
_ADD_COLUMNS = {
    "exam_papers": [
        ("paper_group_id", "INTEGER", None),
        ("set_index", "INTEGER", None),
        ("shuffle_questions", "BOOLEAN", "0"),
        ("shuffle_options", "BOOLEAN", "0"),
    ],
    "tests": [
        ("paper_group_id", "INTEGER", None),
        ("paper_ids", "JSON", None),
        ("shuffle_questions", "BOOLEAN", "0"),
        ("shuffle_options", "BOOLEAN", "0"),
    ],
    "learning_records": [
        ("read_ratio", "NUMERIC(5,4)", "0"),
        ("target_seconds", "INTEGER", "0"),
    ],
    "test_results": [("paper_id", "INTEGER", None)],
    "test_answers": [("option_order", "VARCHAR(100)", None)],
    "questions": [("ai_analysis", "TEXT", None)],
    "users": [("zheliban_user_id", "VARCHAR(64)", None)],
    # 六维能力：存 **AI 的原始打分**（源数据，加权计算的输入）。
    #  老行是 NULL —— 读取一律走 ai_service.resolve_dimensions()，
    #    它会退回推导，保证新旧数据在"小程序"和"管理后台"两端表现一致。
    "ai_evaluation_logs": [("dimensions", "JSON", None), ("evidence", "JSON", None)],
    "review_items": [
        ("review_errors", "INTEGER", "0"),
        ("reviewed_at", "DATETIME", None),
        ("last_question_id", "INTEGER", None),
        ("last_answer", "VARCHAR(100)", None),
    ],
}


async def _migrate_add_columns() -> None:
    """幂等补齐旧库缺失的新增列。

    ``create_all`` 不会修改已存在的表,此助手用 inspector 检查并 ALTER TABLE。
    已知限制:SQLite 旧库的 ALTER 无法附加 FK 约束,新增列无 DB 级外键,
    由服务层校验保证(与 test_assignments.assignee_id 的多态设计一致)。
    """
    async with engine.begin() as conn:
        def _sync(sync_conn):
            inspector = inspect(sync_conn)
            tables = set(inspector.get_table_names())
            for table, cols in _ADD_COLUMNS.items():
                if table not in tables:
                    continue
                existing = {c["name"] for c in inspector.get_columns(table)}
                for col_name, col_type, default in cols:
                    if col_name in existing:
                        continue
                    ddl = f"ALTER TABLE {table} ADD COLUMN {col_name} {col_type}"
                    if default is not None:
                        ddl += f" DEFAULT {default}"
                    elif sync_conn.dialect.name == "mysql":
                        ddl += " NULL"
                    sync_conn.exec_driver_sql(ddl)
                    print(f"   [OK]结构迁移: {table} 新增列 {col_name}")

        await conn.run_sync(_sync)


async def ensure_adaptive_tables(*, existing_only: bool = False) -> None:
    """补齐修订与智能学习的关联表，保留原题库和全部历史数据。"""
    from app.models import ADAPTIVE_MODELS, PolicyRevision, QuestionRevision, RevisionStudy

    models = (PolicyRevision, QuestionRevision, RevisionStudy, *ADAPTIVE_MODELS)
    async with engine.begin() as conn:
        if existing_only:
            names = await conn.run_sync(lambda sync: set(inspect(sync).get_table_names()))
            if not {"questions", "users", "learning_contents", "exam_papers"} <= names:
                return
        await conn.run_sync(Base.metadata.create_all, tables=[m.__table__ for m in models], checkfirst=True)


async def init_db() -> None:
    """Create all tables (for development / quick-start only).

    In production, manage schema changes with Alembic migrations.
    """
    await _setup_sqlite_pragma()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await _migrate_add_columns()
