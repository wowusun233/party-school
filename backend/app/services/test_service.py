"""Test/exam service — CRUD, assignments, user-facing test lists."""

from datetime import date, datetime, time
from typing import Any, Optional

from sqlalchemy import and_, delete, func, insert, or_, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import BadRequestException, ConflictException, ForbiddenException, NotFoundException
from app.core.pagination import PaginationParams, paginate
from app.core.sql_compat import id_batches, sql_if
from app.models.exam_paper import ExamPaper, PaperGroup, PaperStatusEnum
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
from app.schemas.test import TestAssignRequest, TestCreate, TestResponse, TestUpdate
from app.services.org_scope import OrgFilter, resolve_org_filter, scope_ids
from app.services.paper_service import check_paper_questions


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


def _assigned_to(scope: set[int]):
    users = select(User.id).where(User.org_id.in_(scope))
    return or_(
        and_(TestAssignment.assignee_type == "org", TestAssignment.assignee_id.in_(scope)),
        and_(TestAssignment.assignee_type == "user", TestAssignment.assignee_id.in_(users)),
    )


def _visible_exam(scope: set[int], creator_id: int | None):
    assigned = select(TestAssignment.test_id).where(_assigned_to(scope))
    visible = Test.id.in_(assigned)
    # 默认视图保留本人创建的考试。明确选定组织时只按接收人筛选。
    if scope and creator_id is not None:
        visible = or_(visible, Test.created_by == creator_id)
    return visible


async def resolve_exam_scope(db: AsyncSession, user: User, test_id: int, org_id: int | None) -> OrgFilter:
    """详情、成绩及其导出统一核对组织和考试的可见范围。"""
    selection = await resolve_org_filter(db, user, org_id)
    scope = scope_ids(selection)
    if scope is not None and not await test_in_scope(db, test_id, scope, user.id if org_id is None else None):
        raise ForbiddenException("只能查看所选组织范围内的考试")
    return selection


def _crosses_scope(scope: set[int]):
    """同时检查发放对象与历史答卷。部分可见的共考只能看成绩。"""
    others = select(TestAssignment.id).where(
        TestAssignment.test_id == Test.id, ~_assigned_to(scope),
    )
    attempts = select(TestResult.id).where(
        TestResult.test_id == Test.id,
        ~TestResult.user_id.in_(select(User.id).where(User.org_id.in_(scope))),
    )
    return or_(others.exists(), attempts.exists())


async def check_exam_write(db: AsyncSession, user: User, test_id: int, *, require_assigned=False) -> set[int] | None:
    """修改影响整场考试，不能仅依据当前页面可见的部分分配判断。"""
    scope = scope_ids(await resolve_org_filter(db, user))
    if scope is None:
        return None
    assignments = select(TestAssignment.id).where(TestAssignment.test_id == test_id)
    permitted = select(Test.id).where(
        Test.id == test_id, ~_crosses_scope(scope),
        or_(Test.test_type != TestTypeEnum.practice, Test.created_by == user.id),
        assignments.exists() if require_assigned else or_(assignments.exists(), Test.created_by == user.id),
    ).with_for_update()
    if await db.scalar(permitted) is None:
        raise ForbiddenException("请联系管理员处理非本人创建的练习、未分配或涉及其他组织的考试")
    return scope


async def _exam_views(db: AsyncSession, exams: list[Test], scope: set[int] | None,
                      secretary_id: int | None = None) -> list[TestResponse]:
    """名单和人数使用相同的组织边界，响应副本不会修改有级联删除的分配关系。"""
    if not exams:
        return []
    ids = [e.id for e in exams]
    # 以完整分配判断开放性，不能因当前组织看不到其他接收人而算作开放练习。
    practices = {e.id for e in exams if e.test_type == TestTypeEnum.practice}
    open_practices = {e.id for e in exams if e.id in practices and not e.assignments}
    direct = select(TestAssignment.test_id, TestAssignment.assignee_id.label("uid")).where(
        TestAssignment.test_id.in_(ids), TestAssignment.assignee_type == "user")
    if practices:
        direct = direct.where(or_(
            TestAssignment.test_id.not_in(practices),
            TestAssignment.assignee_id.in_(select(User.id).where(User.status == "active")),
        ))
    by_org = (select(TestAssignment.test_id, User.id.label("uid"))
              .join(User, User.org_id == TestAssignment.assignee_id)
              .where(TestAssignment.test_id.in_(ids), TestAssignment.assignee_type == "org", User.status == "active"))
    practice = select(func.count(User.id)).where(User.status == "active")
    if scope is not None:
        direct = direct.where(TestAssignment.assignee_id.in_(select(User.id).where(User.org_id.in_(scope))))
        by_org = by_org.where(User.org_id.in_(scope))
        practice = practice.where(User.org_id.in_(scope))
        read_only = set(await db.scalars(select(Test.id).where(Test.id.in_(ids), _crosses_scope(scope))))
        visible_ids = set(await db.scalars(select(TestAssignment.id).where(
            TestAssignment.test_id.in_(ids), _assigned_to(scope))))
        creators = set(await db.scalars(select(User.id).where(
            User.id.in_([e.created_by for e in exams]), User.org_id.in_(scope))))
    assigned = union_all(direct, by_org).subquery()
    counts = dict((await db.execute(select(assigned.c.test_id, func.count(func.distinct(assigned.c.uid)))
                                    .group_by(assigned.c.test_id))).all())
    practice_count = await db.scalar(practice) if open_practices else 0
    views = []
    for exam in exams:
        view = TestResponse.model_validate(exam)
        if scope is not None:
            view.read_only = exam.id in read_only
            view.assignments = [a for a in view.assignments if a.id in visible_ids]
            if view.created_by not in creators:
                view.created_by = None
        if secretary_id is not None and exam.id in practices and exam.created_by != secretary_id:
            view.read_only = True
        view.assignment_count = practice_count if exam.id in open_practices else counts.get(exam.id, 0)
        views.append(view)
    return views


async def exam_view(db: AsyncSession, exam: Test, scope: set[int] | None,
                    secretary_id: int | None = None) -> TestResponse:
    return (await _exam_views(db, [exam], scope, secretary_id))[0]


def _exam_title_matches(term: str, dialect: str):
    """用子查询匹配单卷、试卷组和直接指定的平行卷，避免多卷命中时重复计数。"""
    paper_title = ExamPaper.title.contains(term, autoescape=True)
    paper_ids = select(ExamPaper.id).where(paper_title)
    if dialect == "sqlite":
        entries = func.json_each(Test.paper_ids).table_valued("value")
        parallel = select(1).select_from(entries).where(entries.c.value.in_(paper_ids)).exists()
    else:  # MySQL
        parallel = and_(
            func.json_type(Test.paper_ids) == "ARRAY",
            paper_ids.where(func.json_contains(Test.paper_ids, func.json_array(ExamPaper.id))).exists(),
        )
    return or_(
        Test.title.contains(term, autoescape=True),
        Test.paper_id.in_(paper_ids),
        Test.paper_group_id.in_(select(PaperGroup.id).where(PaperGroup.title.contains(term, autoescape=True))),
        Test.paper_group_id.in_(select(ExamPaper.paper_group_id).where(paper_title)),
        parallel,
    )


async def get_tests(
    db: AsyncSession,
    params: PaginationParams,
    status: Optional[TestStatusEnum] = None,
    scope_org_ids: Optional[set[int]] = None,
    creator_id: Optional[int] = None,
    secretary_id: int | None = None,
    keyword: str | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
) -> dict[str, Any]:
    """分页和总数均只统计当前范围内的考试。"""
    query = select(Test).options(
        selectinload(Test.paper),
        selectinload(Test.paper_group).selectinload(PaperGroup.papers),
        selectinload(Test.assignments),
    ).execution_options(populate_existing=True)
    if status is not None:
        query = query.where(Test.status == status)
    if scope_org_ids is not None:
        query = query.where(_visible_exam(scope_org_ids, creator_id))
    if term := (keyword or "").strip():
        query = query.where(_exam_title_matches(term, db.get_bind().dialect.name))
    if start_date and end_date and start_date > end_date:
        raise BadRequestException("开始日期不能晚于结束日期")
    # 日程保存北京时间墙钟值。仅有一端时另一端不限，未排期的考试不匹配日期。
    if start_date or end_date:
        query = query.where(or_(Test.start_time.is_not(None), Test.end_time.is_not(None)))
    if start_date:
        query = query.where(or_(Test.end_time.is_(None), Test.end_time >= datetime.combine(start_date, time.min)))
    if end_date:
        query = query.where(or_(Test.start_time.is_(None), Test.start_time <= datetime.combine(end_date, time.max)))
    query = query.order_by(
        sql_if(Test.test_type == TestTypeEnum.practice, 0, 1),
        Test.created_at.desc(), Test.id.desc(),
    )
    result = await paginate(db=db, query=query, page=params.page, page_size=params.page_size)
    result["items"] = await _exam_views(db, result["items"], scope_org_ids, secretary_id)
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
        .execution_options(populate_existing=True)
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
    """判断是否可以查看考试，写操作还需要检查全部分配和既有答卷。"""
    return await db.scalar(select(Test.id).where(Test.id == test_id, _visible_exam(scope_org_ids, user_id))) is not None


async def _insert_assignments(
    db: AsyncSession, test_id: int, assignee_type: AssigneeTypeEnum, assignee_ids: list[int],
) -> None:
    """按请求顺序检查首个不存在的接收人，全数通过后批量写入。"""
    if not assignee_ids:
        return
    if assignee_type == AssigneeTypeEnum.user:
        column, label = User.id, "用户"
    else:
        column, label = Organization.id, "组织"

    # 仅校验时去重，分批限制 IN 参数数量；创建与追加沿用各自的重复项规则。
    for batch in id_batches(dict.fromkeys(assignee_ids)):
        found = set(await db.scalars(select(column).where(column.in_(batch))))
        for aid in batch:
            if aid not in found:
                raise BadRequestException(f"{label} ID {aid} 不存在")

    await db.execute(insert(TestAssignment), [
        {"test_id": test_id, "assignee_type": assignee_type, "assignee_id": aid}
        for aid in assignee_ids
    ])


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
    # 校验与写入所有分配后再提交，避免留下没有接收范围的开放练习。
    db.add(test)
    await db.flush()

    if data.assignee_ids:
        await _insert_assignments(db, test.id, AssigneeTypeEnum(data.assignee_type), data.assignee_ids)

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
        return await get_test(db, test_id)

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


async def delete_test(db: AsyncSession, test_id: int, *, draft_only: bool = False) -> dict:
    """Delete a test and all associated results, answers, and assignments."""
    from sqlalchemy import delete as sa_delete
    from app.models.test_result import TestResult, TestAnswer

    if draft_only and db.get_bind().dialect.name == "sqlite":
        from sqlalchemy import update
        await db.execute(update(Test).where(False).values(title=Test.title))
    test = await db.scalar(select(Test).where(Test.id == test_id).with_for_update())
    if test is None:
        raise NotFoundException("考试不存在")
    if draft_only and (test.status != TestStatusEnum.draft or await db.scalar(
        select(TestResult.id).where(TestResult.test_id == test_id).limit(1)
    )):
        raise ConflictException("练习已发布或已有答卷，请刷新列表")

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

    # 历史记录可能不绑定试卷，保留其原有的状态流转。实际领卷仍要求可用试卷。
    has_paper = test.paper_id is not None or test.paper_group_id is not None or bool(test.paper_ids)
    if status == TestStatusEnum.published and has_paper:
        # 调度时先核所有可能发放的卷。开考前题版仍可能到期，首人领卷时再核一次。
        query = select(ExamPaper.id).where(ExamPaper.status != PaperStatusEnum.archived)
        if test.paper_group_id:
            query = query.where(ExamPaper.paper_group_id == test.paper_group_id)
        else:
            query = query.where(ExamPaper.id.in_(test.paper_ids or [test.paper_id]))
        papers = list(await db.scalars(query))
        if not papers:
            raise BadRequestException("没有可用试卷，无法发布考试")
        await check_paper_questions(db, papers)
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

    existing = {a.assignee_id for a in test.assignments if a.assignee_type == assignee_type}
    new_ids = [aid for aid in dict.fromkeys(data.assignee_ids) if aid not in existing]
    await _insert_assignments(db, test_id, assignee_type, new_ids)

    await db.commit()
    return await get_test(db, test_id)


async def remove_assignment(db: AsyncSession, test_id: int, assignment_id: int) -> None:
    """已发布的正式考试和有卷练习不能因撤销最后一项分配而变成开放场次。"""
    exam = (await db.execute(
        select(Test.test_type, Test.status, Test.paper_id, Test.paper_group_id, Test.paper_ids)
        .where(Test.id == test_id).with_for_update()
    )).one_or_none()
    if exam is None:
        raise NotFoundException("考试不存在")
    removed = await db.execute(delete(TestAssignment).where(
        TestAssignment.test_id == test_id, TestAssignment.id == assignment_id,
    ))
    if not removed.rowcount:
        raise NotFoundException("考试分配不存在")
    has_paper = exam.paper_id is not None or exam.paper_group_id is not None or bool(exam.paper_ids)
    if exam.status == TestStatusEnum.published and (exam.test_type == TestTypeEnum.formal_exam or has_paper):
        # SQLite 不支持行锁，在同一写事务中检查，避免两次并发撤销各自以为还剩一项。
        remaining = await db.scalar(select(TestAssignment.id).where(
            TestAssignment.test_id == test_id,
        ).limit(1).with_for_update())
        if remaining is None:
            await db.rollback()
            raise ConflictException("已发布的考试或练习至少要保留一项分配，请先添加新的发放对象或结束场次")
    await db.commit()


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
                func.max(sql_if(TestResult.status.in_(("submitted", "graded")),
                                TestResult.total_score, None)).label("best_score"),
                func.max(sql_if(TestResult.status == "in_progress",
                                TestResult.id, None)).label("in_progress_attempt_id"),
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
                "best_score": float(row.best_score) if row.best_score is not None else None,
                "in_progress_attempt_id": row.in_progress_attempt_id,
            }
        # Attach to each test response item
        for item in result["items"]:
            s = stats_map.get(item.id, {})
            item._attempt_count = s.get("attempt_count", 0)
            item._best_score = s.get("best_score")
            item.in_progress_attempt_id = s.get("in_progress_attempt_id")

    return result
