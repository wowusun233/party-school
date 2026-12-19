"""Test/exam service — CRUD, assignments, user-facing test lists."""

from typing import Any, Optional

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import BadRequestException, NotFoundException
from app.core.pagination import PaginationParams, paginate
from app.core.sql_compat import sql_if
from app.models.exam_paper import ExamPaper, PaperGroup
from app.models.organization import Organization
from app.models.test import (
    AssigneeTypeEnum,
    Test,
    TestAssignment,
    TestStatusEnum,
    TestTypeEnum,
)
from app.models.test_result import TestResult
from app.models.user import User
from app.repositories.base import BaseRepository
from app.schemas.test import TestAssignRequest, TestCreate, TestUpdate


async def _attach_first_papers(db: AsyncSession, tests: list[Test]) -> None:
    """为「直接指定多张试卷」(paper_ids)的考试预加载一套卷。

    Test 的 duration_minutes / total_score / pass_score / question_count 属性需要
    一套卷来取值(平行卷同结构,数值一致);异步下不能懒加载,故在此批量预取,
    挂到 _first_paper 上供模型属性回退使用。
    """
    wanted = {pid for t in tests if t.paper_ids for pid in t.paper_ids}
    if not wanted:
        return
    # 必须一并预加载 paper_questions:ExamPaper.question_count = len(self.paper_questions),
    # 而该关系是默认懒加载。响应序列化发生在 greenlet 之外,漏加载会直接抛
    # MissingGreenlet(表现为 /tests/my/list 500)。
    result = await db.execute(
        select(ExamPaper)
        .options(selectinload(ExamPaper.paper_questions))
        .where(ExamPaper.id.in_(wanted))
    )
    by_id = {p.id: p for p in result.scalars().all()}
    for t in tests:
        if t.paper_ids:
            t._first_paper = next(
                (by_id[pid] for pid in t.paper_ids if pid in by_id), None
            )


async def get_tests(
    db: AsyncSession,
    params: PaginationParams,
    status: Optional[TestStatusEnum] = None,
    scope_org_ids: Optional[set[int]] = None,
    creator_id: Optional[int] = None,
) -> dict[str, Any]:
    """Return a paginated list of tests. scope_org_ids 限定支部书记可见范围。"""
    query = (
        select(Test)
        .options(
            selectinload(Test.paper),
            selectinload(Test.paper_group).selectinload(PaperGroup.papers),
            selectinload(Test.assignments),
        )
    )

    if status is not None:
        query = query.where(Test.status == status)

    if scope_org_ids is not None:
        org_ids = list(scope_org_ids) or [-1]
        in_scope_users = select(User.id).where(User.org_id.in_(org_ids))
        assigned_ids = select(TestAssignment.test_id).where(
            or_(
                and_(
                    TestAssignment.assignee_type == AssigneeTypeEnum.org,
                    TestAssignment.assignee_id.in_(org_ids),
                ),
                and_(
                    TestAssignment.assignee_type == AssigneeTypeEnum.user,
                    TestAssignment.assignee_id.in_(in_scope_users),
                ),
            )
        )
        conds = [Test.id.in_(assigned_ids)]
        if creator_id is not None:
            conds.append(Test.created_by == creator_id)
        query = query.where(or_(*conds))

    # Sort: practice test (自主练习) first, then by created_at desc
    query = query.order_by(
        sql_if(Test.test_type == TestTypeEnum.practice, 0, 1),
        Test.created_at.desc()
    )

    result = await paginate(db=db, query=query, page=params.page, page_size=params.page_size)

    # 预加载直接指定多张试卷的考试的"首套卷"(供时长/分值属性回退)
    await _attach_first_papers(db, result["items"])

    # Compute real assignment counts for each test
    test_ids = [t.id for t in result["items"]]
    if test_ids:
        from app.models.user import UserStatusEnum

        for item in result["items"]:
            if item.test_type == TestTypeEnum.practice:
                # Practice test: all active users
                user_count_result = await db.execute(
                    select(func.count(User.id)).where(User.status == UserStatusEnum.active)
                )
                item._assignment_count = user_count_result.scalar() or 0
                continue

            # Formal exams: count unique users via assignments
            if not item.assignments:
                item._assignment_count = 0
                continue

            org_ids = [a.assignee_id for a in item.assignments if a.assignee_type == AssigneeTypeEnum.org]
            user_ids = [a.assignee_id for a in item.assignments if a.assignee_type == AssigneeTypeEnum.user]

            # Count unique users: direct assignments + org members (deduped)
            all_user_ids = set(user_ids)
            if org_ids:
                org_users_result = await db.execute(
                    select(User.id).where(
                        User.org_id.in_(org_ids),
                        User.status == UserStatusEnum.active,
                    )
                )
                all_user_ids.update(row[0] for row in org_users_result)
            item._assignment_count = len(all_user_ids)

    return result


async def get_test(db: AsyncSession, test_id: int) -> Test:
    """Return a single test with assignments or raise ``NotFoundException``."""
    result = await db.execute(
        select(Test)
        .options(
            selectinload(Test.paper),
            selectinload(Test.paper_group).selectinload(PaperGroup.papers),
            selectinload(Test.assignments),
        )
        .where(Test.id == test_id)
    )
    test = result.scalar_one_or_none()
    if test is None:
        raise NotFoundException("考试不存在")
    return test


async def test_in_scope(
    db: AsyncSession,
    test_id: int,
    scope_org_ids: set[int],
    user_id: Optional[int] = None,
) -> bool:
    """支部书记能否管理该考试：自己创建，或发给了本组织/下级组织/其人员。"""
    try:
        test = await get_test(db, test_id)
    except NotFoundException:
        return False
    if user_id is not None and getattr(test, "created_by", None) == user_id:
        return True
    org_ids = set(scope_org_ids or set())
    for a in test.assignments or []:
        t = a.assignee_type.value if hasattr(a.assignee_type, "value") else str(a.assignee_type)
        if t == "org" and a.assignee_id in org_ids:
            return True
        if t == "user":
            u = await db.get(User, a.assignee_id)
            if u is not None and u.org_id in org_ids:
                return True
    return False


async def create_test(
    db: AsyncSession,
    data: TestCreate,
    user_id: int,
) -> Test:
    """Create a test with assignments to users or orgs.

    试卷来源二选一(schema 已校验):单卷 paper_id,或平行卷组 paper_group_id
    (开考时随机发放,见 result_service.start_attempt)。
    """
    # Validate paper source(三选一:单卷 / 试卷组 / 直接指定的多张平行卷)
    paper_id = data.paper_id
    paper_group_id = data.paper_group_id
    paper_ids: list[int] | None = list(dict.fromkeys(data.paper_ids)) if data.paper_ids else None

    if paper_group_id is not None:
        group = await BaseRepository.get_by_id(db, PaperGroup, paper_group_id)
        if group is None:
            raise BadRequestException("试卷组不存在")
        papers_result = await db.execute(
            select(func.count(ExamPaper.id)).where(
                ExamPaper.paper_group_id == paper_group_id
            )
        )
        if (papers_result.scalar() or 0) == 0:
            raise BadRequestException("试卷组内没有试卷，无法创建考试")
    elif paper_ids:
        found = await db.execute(
            select(ExamPaper.id).where(ExamPaper.id.in_(paper_ids))
        )
        found_ids = {row[0] for row in found}
        missing = [i for i in paper_ids if i not in found_ids]
        if missing:
            raise BadRequestException(
                f"试卷 ID {', '.join(map(str, missing))} 不存在"
            )
        # 只选了一张 —— 归一化为单卷考试
        if len(paper_ids) == 1:
            paper_id = paper_ids[0]
            paper_ids = None
    else:
        paper = await BaseRepository.get_by_id(db, ExamPaper, paper_id)
        if paper is None:
            raise BadRequestException("试卷不存在")

    # Validate times
    if data.end_time <= data.start_time:
        raise BadRequestException("结束时间必须大于开始时间")

    test = Test(
        title=data.title,
        paper_id=paper_id,
        paper_group_id=paper_group_id,
        paper_ids=paper_ids,
        test_type=data.test_type,
        start_time=data.start_time,
        end_time=data.end_time,
        max_attempts=data.max_attempts,
        shuffle_questions=data.shuffle_questions,
        shuffle_options=data.shuffle_options,
        status=TestStatusEnum.draft,
        created_by=user_id,
    )
    test = await BaseRepository.create(db, test)

    # Create assignments
    if data.assignee_ids:
        assignee_type = AssigneeTypeEnum(data.assignee_type)
        for assignee_id in data.assignee_ids:
            if assignee_type == AssigneeTypeEnum.user:
                u = await BaseRepository.get_by_id(db, User, assignee_id)
                if u is None:
                    raise BadRequestException(f"用户 ID {assignee_id} 不存在")
            else:
                org = await BaseRepository.get_by_id(db, Organization, assignee_id)
                if org is None:
                    raise BadRequestException(f"组织 ID {assignee_id} 不存在")

            assignment = TestAssignment(
                test_id=test.id,
                assignee_type=assignee_type,
                assignee_id=assignee_id,
            )
            db.add(assignment)

        await db.commit()

    # Reload with eager-loaded paper for Pydantic serialization
    result = await db.execute(
        select(Test)
        .options(
            selectinload(Test.paper),
            selectinload(Test.paper_group).selectinload(PaperGroup.papers),
            selectinload(Test.assignments),
        )
        .where(Test.id == test.id)
    )
    return result.scalar_one()


async def update_test(
    db: AsyncSession,
    test_id: int,
    data: TestUpdate,
) -> Test:
    """Update a test with only provided fields."""
    test = await BaseRepository.get_by_id(db, Test, test_id)
    if test is None:
        raise NotFoundException("考试不存在")

    values: dict[str, Any] = {}
    if data.title is not None:
        values["title"] = data.title
    if data.start_time is not None:
        values["start_time"] = data.start_time
    if data.end_time is not None:
        values["end_time"] = data.end_time
    if data.max_attempts is not None:
        values["max_attempts"] = data.max_attempts
    if data.shuffle_questions is not None:
        values["shuffle_questions"] = data.shuffle_questions
    if data.shuffle_options is not None:
        values["shuffle_options"] = data.shuffle_options

    if not values:
        return test

    # Re-validate time range if both set
    start = data.start_time or test.start_time
    end = data.end_time or test.end_time
    if start and end and end <= start:
        raise BadRequestException("结束时间必须大于开始时间")

    rel = await BaseRepository.update(db, test, values)
    result = await db.execute(
        select(Test)
        .options(
            selectinload(Test.paper),
            selectinload(Test.paper_group).selectinload(PaperGroup.papers),
            selectinload(Test.assignments),
        )
        .where(Test.id == rel.id)
    )
    return result.scalar_one()


async def delete_test(db: AsyncSession, test_id: int) -> dict:
    """Delete a test and all associated results, answers, and assignments."""
    from sqlalchemy import delete as sa_delete
    from app.models.test_result import TestResult, TestAnswer

    test = await BaseRepository.get_by_id(db, Test, test_id)
    if test is None:
        raise NotFoundException("考试不存在")

    # Delete test answers linked to results for this test
    results_subq = select(TestResult.id).where(TestResult.test_id == test_id)
    await db.execute(
        sa_delete(TestAnswer).where(TestAnswer.result_id.in_(results_subq))
    )
    # Delete test results
    await db.execute(
        sa_delete(TestResult).where(TestResult.test_id == test_id)
    )
    # Delete the test itself (assignments cascade via relationship)
    await BaseRepository.delete(db, test)
    return {"message": "考试删除成功"}


async def update_status(
    db: AsyncSession,
    test_id: int,
    status: TestStatusEnum,
) -> Test:
    """Update the status of a test."""
    test = await BaseRepository.get_by_id(db, Test, test_id)
    if test is None:
        raise NotFoundException("考试不存在")

    rel = await BaseRepository.update(db, test, {"status": status})
    result = await db.execute(
        select(Test)
        .options(
            selectinload(Test.paper),
            selectinload(Test.paper_group).selectinload(PaperGroup.papers),
            selectinload(Test.assignments),
        )
        .where(Test.id == rel.id)
    )
    return result.scalar_one()


async def assign(
    db: AsyncSession,
    test_id: int,
    data: TestAssignRequest,
) -> Test:
    """Add new assignments to an existing test."""
    test = await get_test(db, test_id)

    assignee_type = AssigneeTypeEnum(data.assignee_type)

    existing_keys = {(a.assignee_type, a.assignee_id) for a in test.assignments}

    for assignee_id in data.assignee_ids:
        if (assignee_type, assignee_id) in existing_keys:
            continue

        if assignee_type == AssigneeTypeEnum.user:
            u = await BaseRepository.get_by_id(db, User, assignee_id)
            if u is None:
                raise BadRequestException(f"用户 ID {assignee_id} 不存在")
        else:
            org = await BaseRepository.get_by_id(db, Organization, assignee_id)
            if org is None:
                raise BadRequestException(f"组织 ID {assignee_id} 不存在")

        assignment = TestAssignment(
            test_id=test_id,
            assignee_type=assignee_type,
            assignee_id=assignee_id,
        )
        db.add(assignment)
        existing_keys.add((assignee_type, assignee_id))

    await db.commit()
    # Reload with eager-loaded paper for Pydantic serialization
    result = await db.execute(
        select(Test)
        .options(
            selectinload(Test.paper),
            selectinload(Test.paper_group).selectinload(PaperGroup.papers),
            selectinload(Test.assignments),
        )
        .where(Test.id == test_id)
    )
    return result.scalar_one()


async def get_user_tests(
    db: AsyncSession,
    user_id: int,
    org_id: Optional[int],
    params: PaginationParams,
) -> dict[str, Any]:
    """Return tests assigned to a specific user (by user_id or org_id)."""
    from app.models.test_result import TestResult

    # Assignments are attached when the organizer saves a draft. Only show
    # published/ended exams, including in the pagination total.
    query = (
        select(Test)
        .options(
            selectinload(Test.paper).selectinload(ExamPaper.paper_questions),
            selectinload(Test.paper_group)
            .selectinload(PaperGroup.papers)
            .selectinload(ExamPaper.paper_questions),
            selectinload(Test.assignments),
        )
        .join(TestAssignment, Test.id == TestAssignment.test_id)
        .where(
            Test.status.in_((TestStatusEnum.published, TestStatusEnum.ended)),
            (
                (TestAssignment.assignee_type == AssigneeTypeEnum.user)
                & (TestAssignment.assignee_id == user_id)
            )
            | (
                (TestAssignment.assignee_type == AssigneeTypeEnum.org)
                & (TestAssignment.assignee_id == org_id)
                if org_id
                else False
            )
        )
        .order_by(Test.start_time.desc())
        .distinct()
    )

    result = await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )

    # 预加载直接指定多张试卷的考试的"首套卷"(供时长/分值属性回退)
    await _attach_first_papers(db, result["items"])

    # Add per-user attempt_count and best_score
    test_ids = [t.id for t in result["items"]]
    if test_ids:
        stats_result = await db.execute(
            select(
                TestResult.test_id,
                func.count(TestResult.id).label("attempt_count"),
                func.max(TestResult.total_score).label("best_score"),
            )
            .where(
                TestResult.test_id.in_(test_ids),
                TestResult.user_id == user_id,
            )
            .group_by(TestResult.test_id)
        )
        stats_map = {}
        for row in stats_result:
            stats_map[row.test_id] = {
                "attempt_count": row.attempt_count,
                "best_score": float(row.best_score) if row.best_score else None,
            }
        # Attach to each test response item
        for item in result["items"]:
            s = stats_map.get(item.id, {})
            item._attempt_count = s.get("attempt_count", 0)
            item._best_score = s.get("best_score")

    return result
