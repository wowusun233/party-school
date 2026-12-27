"""考试创建与追加发放的接收人校验及数据库往返次数。"""
from datetime import datetime

import pytest
import pytest_asyncio
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import models as m
from app.core.exceptions import BadRequestException
from app.database import Base
from app.schemas.test import TestAssignRequest as Assignment, TestCreate as Exam
from app.services import test_service

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture
async def db():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, autoflush=False, expire_on_commit=False)() as session:
            session.add(m.ExamPaper(id=1, title="试卷", total_score=100, pass_score=60, duration_minutes=45))
            session.add_all(m.User(id=i, username=f"u{i}", real_name=f"学员{i}", password_hash="-")
                            for i in range(1, 102))
            session.add_all(m.Organization(id=i, name=f"支部{i}", org_code=f"O{i}", org_type="branch")
                            for i in range(1, 102))
            await session.commit()
            yield session
    finally:
        await engine.dispose()


def exam(kind, ids):
    return Exam(title="考试", paper_id=1, test_type="formal_exam", start_time=datetime(2026, 1, 1),
                end_time=datetime(2026, 1, 2), assignee_type=kind, assignee_ids=ids)


@pytest.mark.parametrize("kind", ["user", "org"])
@pytest.mark.parametrize("append", [False, True], ids=["create", "append"])
async def test_database_calls_do_not_grow_per_recipient(db, kind, append):
    # 追加时已有同 ID 的另一种发放对象，不能因此漏发。
    if append:
        existing = await test_service.create_test(db, exam("org" if kind == "user" else "user", [2]), 1)
    calls = []

    @event.listens_for(db.get_bind(), "before_cursor_execute")
    def count_calls(conn, cursor, statement, *args):
        calls.append(statement.split()[0])

    async def send(ids, expected):
        calls.clear()
        if append:
            data = Assignment(assignee_type=kind, assignee_ids=ids)
            result = await test_service.assign(db, existing.id, data)
        else:
            result = await test_service.create_test(db, exam(kind, ids), 1)
        assigned = [a.assignee_id for a in result.assignments if a.assignee_type == kind]
        assert sorted(assigned) == expected
        return calls.count("SELECT"), calls.count("INSERT")

    single = await send([1], [1])
    hundred = await send(list(range(2, 102)), list(range(1 if append else 2, 102)))
    assert hundred == single


@pytest.mark.parametrize("kind,label", [("user", "用户"), ("org", "组织")])
async def test_first_missing_recipient_aborts_the_whole_batch(db, kind, label):
    ids = [2, 900, 800]
    with pytest.raises(BadRequestException, match=f"{label} ID 900 不存在"):
        await test_service.create_test(db, exam(kind, ids), 1)
    await db.rollback()
    assert await db.scalar(select(m.Test.id)) is None

    created = await test_service.create_test(db, exam(kind, [1, 1]), 1)
    test_id = created.id
    with pytest.raises(BadRequestException, match=f"{label} ID 900 不存在"):
        await test_service.assign(db, test_id, Assignment(assignee_type=kind, assignee_ids=ids))
    await db.rollback()
    assert list(await db.scalars(select(m.TestAssignment.assignee_id))) == [1, 1]
    updated = await test_service.assign(db, test_id, Assignment(assignee_type=kind, assignee_ids=[1, 2, 2]))
    assert sorted(a.assignee_id for a in updated.assignments) == [1, 1, 2]


async def test_large_assignment_checks_all_batches_before_writing(db):
    db.add_all(m.User(id=i, username=f"u{i}", real_name=f"学员{i}", password_hash="-")
               for i in range(102, 1001))
    await db.commit()
    created = await test_service.create_test(db, exam("user", []), 1)
    ids = list(range(1, 1001))
    with pytest.raises(BadRequestException, match="用户 ID 1001 不存在"):
        await test_service.assign(db, created.id, Assignment(assignee_type="user", assignee_ids=ids + [1001]))
    assert await db.scalar(select(m.TestAssignment.id)) is None
    updated = await test_service.assign(db, created.id, Assignment(assignee_type="user", assignee_ids=ids))
    assert sorted(a.assignee_id for a in updated.assignments) == ids
