"""Test result service — attempt start, answer submission, grading, and results."""

import random
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.core.pagination import PaginationParams, paginate
from app.models.exam_paper import ExamPaper, PaperQuestion, PaperStatusEnum
from app.models.question import Question
from app.models.test import Test, TestAssignment, TestStatusEnum
from app.models.test_result import (
    ResultStatusEnum,
    TestAnswer,
    TestResult,
)
from app.repositories.base import BaseRepository
from app.services.paper_service import check_paper_questions
from app.services.org_scope import OrgFilter, scope_ids


# ── Internal helpers ────────────────────────────────────────────────────────────

# 系统面向国内党校,考试时间按北京时间理解(与 review_service 的 LOCAL_TZ 同一约定)。
#
# ⚠️ tests 表里的 start_time/end_time 存的是**北京时间的墙钟值**:管理后台的
# rangePicker 用 format('YYYY-MM-DD HH:mm:ss') 提交本地时间(不带时区),小程序
# 也用 new Date("2026-10-01T14:00:00")(无时区串 = 按本地时间解析)来读。
# 这里若把裸时间当 UTC,北京 14:00 的考试会被算成 22:00,考生点「开始考试」就被
# 「考试尚未开始」拦住 —— 2026-10-01 修的就是这个。
#
# 注意:test_results 表的时间戳是后端用 datetime.now(timezone.utc) 写的(真 UTC),
# 两者约定不同,别互相套用。
LOCAL_TZ = timezone(timedelta(hours=8))


def exam_window_state(
    start_time: datetime | None,
    end_time: datetime | None,
    now: datetime | None = None,
) -> str:
    """判断考试时间窗口:返回 'not_started' / 'ended' / 'open'。

    start_time / end_time 是库里存的**裸北京时间**(见上面 LOCAL_TZ 说明);
    now 省略时取当前真实时间。抽成纯函数是为了能直接单测 —— 这里判错一次,
    考生就进不去考场(2026-10-01 的真实故障)。
    """
    now = now or datetime.now(timezone.utc)
    if start_time and now < start_time.replace(tzinfo=LOCAL_TZ):
        return "not_started"
    if end_time and now > end_time.replace(tzinfo=LOCAL_TZ):
        return "ended"
    return "open"


def _normalize_options(raw: Any) -> list[dict[str, str]]:
    """Normalize question options to [{key, text}] format regardless of DB storage."""
    if isinstance(raw, dict):
        return [{"key": str(k), "text": str(v.get("text", "") if isinstance(v, dict) else v)}
                for k, v in raw.items()]
    if isinstance(raw, list):
        result = []
        for o in raw:
            if isinstance(o, dict) and "key" in o:
                # 旧库选项可能还含标记和解析，只展示选项键和正文。
                result.append({"key": str(o["key"]), "text": str(o.get("text", ""))})
            elif isinstance(o, str):
                result.append({"key": o, "text": o})
        return result
    return []


def _attempt_options(raw: Any, option_order: str | None) -> list[dict[str, str]]:
    options = _normalize_options(raw)
    if not option_order:
        return options
    by_key = {o["key"]: o for o in options}
    return [by_key[k] for k in option_order.split(",") if k in by_key]


def _shuffled_option_keys(question: Any) -> str | None:
    """生成打乱后的选项键顺序(如 "C,A,D,B"),用于选项乱序。

    只重排展示顺序、不改变选项键本身,因此判分逻辑无需任何改动。
    判断题等仅两个选项的题保持原序(正确/错误语义上有序,打乱会让考生困惑)。
    """
    raw = question.options
    keys: list[str] = []
    if isinstance(raw, dict):
        keys = list(raw.keys())
    elif isinstance(raw, list):
        keys = [
            (o.get("key") if isinstance(o, dict) else o) for o in raw
        ]
        keys = [k for k in keys if k]
    if len(keys) <= 2:
        return None

    shuffled = keys[:]
    random.shuffle(shuffled)
    if shuffled == keys:
        # 极小概率与原顺序相同 —— 轮转一位,确保确实打乱
        shuffled = shuffled[1:] + shuffled[:1]
    return ",".join(shuffled)


def _compare_answer(user_answer: str, correct_answer: str, question_type: str, options: Any = None) -> bool:
    """Compare user answer with correct answer based on question type.

    For true-false questions with letter-keyed options (A/B → 正确/错误),
    the user submits the option key but the DB stores the Chinese text — we
    need to map through the options to compare correctly.
    """
    if question_type == "true_false":
        labels = {str(o["key"]): str(o["text"]).strip() for o in _normalize_options(options)}

        def meaning(value):
            key = str(value).strip().upper()
            label = labels.get(key, key)
            return {"A": "正确", "B": "错误", "对": "正确", "错": "错误"}.get(label, label)

        return bool(user_answer.strip()) and meaning(user_answer) == meaning(correct_answer)

    if question_type == "multi_choice":
        # Multi-choice: handle both comma-separated ("A,B,D") and concatenated ("ABD") formats
        def _parse_multi(ans: str) -> set[str]:
            ans = str(ans).strip()
            if "," in ans or "，" in ans:
                return set(a.strip() for a in ans.replace("，", ",").split(",") if a.strip())
            else:
                # No comma: treat each character as an option key
                return set(ch for ch in ans if ch.strip())
        user_set = _parse_multi(user_answer)
        correct_set = _parse_multi(correct_answer)
        return user_set == correct_set
    else:
        # Single choice: exact match (both use option keys like A/B/C/D)
        return user_answer.strip().lower() == correct_answer.strip().lower()


async def _check_recipient(db: AsyncSession, test_id: int | None, user_id: int) -> None:
    """定向练习和考试只认个人或直属组织分配。无分配的自主练习和历史场次仍开放。"""
    from app.models.user import User

    recipients = select(TestAssignment.id).where(TestAssignment.test_id == test_id)
    own_org = select(User.org_id).where(User.id == user_id, User.org_id.is_not(None))
    assigned = recipients.where(
        ((TestAssignment.assignee_type == "user") & (TestAssignment.assignee_id == user_id))
        | ((TestAssignment.assignee_type == "org") & TestAssignment.assignee_id.in_(own_org))
    )
    if not await db.scalar(select(~recipients.exists() | assigned.exists())):
        raise ForbiddenException("本场考试或练习未分配给您或您的直属组织")


# ── Public API ──────────────────────────────────────────────────────────────────


async def start_attempt(
    db: AsyncSession,
    test_id: int,
    user_id: int,
) -> dict[str, Any]:
    """Start a new test attempt.

    Validates the test is published and within its time window, checks
    max_attempts, creates a TestResult, and returns questions (without answers).
    """
    # Validate test
    test = await BaseRepository.get_by_id(db, Test, test_id)
    if test is None:
        raise NotFoundException("考试不存在")

    if test.status != TestStatusEnum.published:
        raise BadRequestException("考试未发布，无法开始答题")

    await _check_recipient(db, test_id, user_id)

    now = datetime.now(timezone.utc)
    window = exam_window_state(test.start_time, test.end_time, now)
    if window == "not_started":
        raise BadRequestException("考试尚未开始")
    if window == "ended":
        raise BadRequestException("考试已结束")

    # Check attempt limits
    attempt_count_result = await db.execute(
        select(func.count(TestResult.id)).where(
            TestResult.test_id == test_id,
            TestResult.user_id == user_id,
        )
    )
    attempt_count = attempt_count_result.scalar() or 0
    if attempt_count >= test.max_attempts:
        raise BadRequestException(f"已达到最大考试次数（{test.max_attempts}次）")

    # 载入本次可发放的试卷候选(超星式随机发放)
    paper_options = (
        selectinload(ExamPaper.paper_questions).selectinload(PaperQuestion.question)
    )
    if test.paper_group_id:
        # 平行卷组:取组内非归档卷
        papers_result = await db.execute(
            select(ExamPaper)
            .options(paper_options)
            .where(
                ExamPaper.paper_group_id == test.paper_group_id,
                ExamPaper.status != PaperStatusEnum.archived,
            )
            .order_by(ExamPaper.set_index)
        )
        candidates = list(papers_result.scalars().all())
        if not candidates:
            raise NotFoundException("试卷组内没有可用试卷")
    elif test.paper_ids:
        # 直接指定的多张平行卷
        papers_result = await db.execute(
            select(ExamPaper)
            .options(paper_options)
            .where(
                ExamPaper.id.in_(test.paper_ids),
                ExamPaper.status != PaperStatusEnum.archived,
            )
        )
        by_id = {p.id: p for p in papers_result.scalars().all()}
        candidates = [by_id[pid] for pid in test.paper_ids if pid in by_id]
        if not candidates:
            raise NotFoundException("考试指定的试卷均不可用")
    else:
        paper_result = await db.execute(
            select(ExamPaper).options(paper_options).where(ExamPaper.id == test.paper_id)
        )
        single = paper_result.scalar_one_or_none()
        if single is None or single.status == PaperStatusEnum.archived:
            raise NotFoundException("试卷不存在或已归档")
        candidates = [single]

    # 按整场正式考试冻结题版，不能只看当前学员或随机领到的这一套。
    started = test.test_type == "formal_exam" and await db.scalar(
        select(TestResult.id).where(
            TestResult.test_id == test_id, TestResult.start_time.is_not(None)
        ).limit(1)
    )
    if not started:
        await check_paper_questions(db, [p.id for p in candidates])

    # 优先发该生本次考试未领过的卷(重考换卷);超过套数时随机兜底(与超星一致)
    used_result = await db.execute(
        select(TestResult.paper_id).where(
            TestResult.test_id == test_id,
            TestResult.user_id == user_id,
            TestResult.paper_id.isnot(None),
        )
    )
    used_ids = {row[0] for row in used_result}
    unused = [p for p in candidates if p.id not in used_ids]
    paper = random.choice(unused) if unused else random.choice(candidates)

    # Create result(记录随机分配到的试卷快照,供判分与重考换卷使用)
    attempt_number = attempt_count + 1
    test_result = TestResult(
        test_id=test_id,
        user_id=user_id,
        paper_id=paper.id,
        attempt_number=attempt_number,
        start_time=now,
        max_score=float(paper.total_score),
        status=ResultStatusEnum.in_progress,
    )
    db.add(test_result)
    await db.flush()

    # Build questions response (no answers)
    # 乱序防作弊(超星式):题目顺序按考生打乱;选项顺序按考生打乱并记入答题记录。
    #
    # 乱序设置在【试卷】上而非考试上：平行卷每套独立随机抽题（题目不同），
    # 同一套内再按考生打乱顺序（顺序不同），两者叠加才是完整的一人一卷。
    # 考试继承所领试卷的设置，见 paper.shuffle_questions / shuffle_options。
    paper_questions = sorted(paper.paper_questions, key=lambda x: x.sort_order)
    if paper.shuffle_questions:
        random.shuffle(paper_questions)

    questions = []
    for idx, pq in enumerate(paper_questions):
        if pq.question:
            option_order = (
                _shuffled_option_keys(pq.question) if paper.shuffle_options else None
            )
            questions.append({
                "id": pq.question.id,
                "question_type": pq.question.question_type.value
                if hasattr(pq.question.question_type, "value")
                else pq.question.question_type,
                "stem": pq.question.stem or "",
                "options": _attempt_options(pq.question.options, option_order),
                "sort_order": idx,
            })

            # Prepare an answer placeholder(记录本次的顺序,供判分后回顾一致展示)
            answer = TestAnswer(
                result_id=test_result.id,
                question_id=pq.question.id,
                score_awarded=0,
                sort_order=idx,
                option_order=option_order,
            )
            db.add(answer)

    await db.commit()

    end_time_limit = now + timedelta(minutes=paper.duration_minutes) if paper.duration_minutes else None

    return {
        "attempt_id": test_result.id,
        "test_title": test.title,
        "duration_minutes": paper.duration_minutes,
        "start_time": now,
        "end_time_limit": end_time_limit,
        "paper_id": paper.id,
        "paper_title": paper.title,
        "questions": questions,
    }


async def list_attempts(db: AsyncSession, test_id: int, user_id: int) -> list[dict]:
    """仅恢复本人的原始领卷，绝不重新抽题、打乱选项或增加考试次数。"""
    query = (
        select(TestResult, Test.title, ExamPaper.duration_minutes, ExamPaper.title)
        .join(Test, Test.id == TestResult.test_id)
        .outerjoin(ExamPaper, ExamPaper.id == func.coalesce(TestResult.paper_id, Test.paper_id))
        .where(TestResult.test_id == test_id, TestResult.user_id == user_id)
        .order_by(TestResult.created_at.desc(), TestResult.id.desc())
    )
    items = []
    pending = {}
    for attempt, title, minutes, paper_title in await db.execute(query):
        started = attempt.start_time
        if started and started.tzinfo is None:
            started = started.replace(tzinfo=timezone.utc)
        submitted = attempt.status in (ResultStatusEnum.submitted, ResultStatusEnum.graded)
        item = dict(
            id=attempt.id, attempt_id=attempt.id, test_id=test_id, test_title=title, user_id=user_id,
            paper_id=attempt.paper_id, paper_title=paper_title, status=attempt.status,
            attempt_number=attempt.attempt_number, created_at=attempt.created_at,
            start_time=started, duration_minutes=minutes or 0,
            end_time_limit=started + timedelta(minutes=minutes) if started and minutes else None,
            submit_time=attempt.submit_time, total_score=attempt.total_score if submitted else None,
            max_score=attempt.max_score, is_passed=attempt.is_passed if submitted else None, questions=[],
        )
        items.append(item)
        if attempt.status == ResultStatusEnum.in_progress:
            pending[attempt.id] = item["questions"]
    if pending:
        # 领卷后可能转组或被撤销分配。历史成绩仍可查，续答前重新授权。
        await _check_recipient(db, test_id, user_id)
        # 答题占位行记录当时的题号、题序、选项顺序。修订后仍按原题号读取，查询不取标准答案。
        questions = (
            select(TestAnswer.result_id, TestAnswer.question_id, TestAnswer.sort_order,
                   TestAnswer.option_order, TestAnswer.user_answer, Question.question_type,
                   Question.stem, Question.options)
            .join(Question, Question.id == TestAnswer.question_id)
            .where(TestAnswer.result_id.in_(pending))
            .order_by(TestAnswer.result_id, TestAnswer.sort_order, TestAnswer.id)
        )
        for row in await db.execute(questions):
            pending[row.result_id].append(dict(
                id=row.question_id, sort_order=row.sort_order, question_type=row.question_type,
                stem=row.stem or "", options=_attempt_options(row.options, row.option_order),
                user_answer=row.user_answer,
            ))
    return items


async def submit_answer(
    db: AsyncSession,
    attempt_id: int,
    question_id: int,
    user_answer: str,
) -> dict[str, Any]:
    """Submit or update an answer for a single question within an attempt."""
    # start_attempt 已按本次领到的试卷建立占位记录。禁止补入新版题或重判历史作答。
    attempt = await BaseRepository.get_by_id(db, TestResult, attempt_id)
    if attempt is None:
        raise NotFoundException("答题记录不存在")
    if attempt.status != ResultStatusEnum.in_progress:
        raise BadRequestException("已提交的考试无法修改答案")
    await _check_recipient(db, attempt.test_id, attempt.user_id)
    result = await db.execute(
        select(TestAnswer).where(
            TestAnswer.result_id == attempt_id,
            TestAnswer.question_id == question_id,
        )
    )
    answer = result.scalar_one_or_none()

    if answer is None:
        raise BadRequestException("该试题不在本次领取的试卷中")
    answer.user_answer = user_answer

    await db.flush()

    # Auto-grade: get question to compare
    question = await BaseRepository.get_by_id(db, Question, question_id)
    if question:
        is_correct = _compare_answer(
            user_answer,
            question.answer,
            question.question_type.value
            if hasattr(question.question_type, "value")
            else question.question_type,
            options=question.options,
        )
        answer.is_correct = is_correct

        # Get score from paper_question: 优先结果行的试卷快照(平行卷),旧数据回退 Test.paper_id
        tr_result = await db.execute(
            select(TestResult.test_id, TestResult.paper_id, Test)
            .join(Test, Test.id == TestResult.test_id)
            .where(TestResult.id == attempt_id)
        )
        tr_row = tr_result.one_or_none()
        paper_id = None
        if tr_row:
            paper_id = tr_row[1] or (tr_row[2].paper_id if tr_row[2] else None)

        if paper_id:
            pq_result = await db.execute(
                select(PaperQuestion).where(
                    PaperQuestion.paper_id == paper_id,
                    PaperQuestion.question_id == question_id,
                )
            )
            pq = pq_result.scalar_one_or_none()
        else:
            pq = None

        answer.score_awarded = (pq.score if pq and pq.score else question.score) if is_correct else 0.0

    await db.commit()
    await db.refresh(answer)

    return {
        "id": answer.id,
        "question_id": question_id,
        "is_correct": answer.is_correct,
        "message": "答案已保存",
    }


async def submit_attempt(
    db: AsyncSession,
    attempt_id: int,
) -> TestResult:
    """Finalize a test attempt: calculate total score, determine pass/fail."""
    test_result = await BaseRepository.get_by_id(db, TestResult, attempt_id)
    if test_result is None:
        raise NotFoundException("答题记录不存在")

    if test_result.status != ResultStatusEnum.in_progress:
        raise BadRequestException("该试卷已提交，无法重复提交")
    await _check_recipient(db, test_result.test_id, test_result.user_id)

    # Calculate total score
    score_result = await db.execute(
        select(func.sum(TestAnswer.score_awarded)).where(
            TestAnswer.result_id == attempt_id
        )
    )
    total_score = float(score_result.scalar() or 0)

    # Get paper pass score: 优先结果行的试卷快照(平行卷),旧数据回退 Test.paper_id
    paper = None
    if test_result.paper_id:
        paper = await BaseRepository.get_by_id(db, ExamPaper, test_result.paper_id)
    elif test_result.test_id:
        test = await BaseRepository.get_by_id(db, Test, test_result.test_id)
        if test and test.paper_id:
            paper = await BaseRepository.get_by_id(db, ExamPaper, test.paper_id)

    pass_score = float(paper.pass_score) if paper else 0.0
    is_passed = total_score >= pass_score

    test_result.total_score = total_score
    test_result.is_passed = is_passed
    test_result.status = ResultStatusEnum.submitted
    test_result.submit_time = datetime.now(timezone.utc)

    await db.commit()
    # Reload with eager-loaded relationships for Pydantic serialization
    reload_result = await db.execute(
        select(TestResult)
        .options(
            selectinload(TestResult.test),
            selectinload(TestResult.answers).selectinload(TestAnswer.question),
        )
        .where(TestResult.id == attempt_id)
    )
    return reload_result.scalar_one()


async def get_attempt_result(
    db: AsyncSession,
    attempt_id: int,
    user_id: int,
) -> dict[str, Any]:
    """Return the full result for an attempt, including answer details.

    Only includes correct answers if the attempt is submitted.
    """
    test_result = await db.execute(
        select(TestResult)
        .options(
            selectinload(TestResult.test),
            selectinload(TestResult.answers).selectinload(TestAnswer.question),
        )
        .where(TestResult.id == attempt_id)
    )
    test_result = test_result.scalar_one_or_none()
    if test_result is None:
        raise NotFoundException("答题记录不存在")

    # Authorization
    if test_result.user_id != user_id:
        raise ForbiddenException("无权查看他人的答题记录")

    is_submitted = test_result.status in (
        ResultStatusEnum.submitted,
        ResultStatusEnum.graded,
    )

    answers = []
    for ans in sorted(test_result.answers, key=lambda x: x.sort_order):
        answer_data = {
            "id": ans.id,
            "question_id": ans.question_id,
            "user_answer": ans.user_answer,
            "is_correct": ans.is_correct if is_submitted else None,
            "score_awarded": float(ans.score_awarded) if is_submitted and ans.score_awarded else 0.0,
        }

        if is_submitted and ans.question:
            # Normalize correct_answer for true_false: if answer is Chinese text (正确/错误)
            # but options use letter keys (A/B), convert to key so frontend can match
            correct_ans = ans.question.answer
            if ans.question_type == "true_false" and ans.question.options:
                opts = ans.question.options
                if isinstance(opts, dict):
                    keys = list(opts.keys())
                    if keys and keys[0] in ('A', 'B', 'C', 'D'):
                        # Find which option text matches the answer
                        for k, v in opts.items():
                            if str(v).strip() == str(correct_ans).strip():
                                correct_ans = k
                                break
            answer_data["correct_answer"] = correct_ans
            answer_data["analysis"] = ans.question.analysis
            answer_data["stem"] = ans.stem
            answer_data["question_type"] = ans.question_type
            answer_data["options"] = ans.options
            # Normalize true-false display: if user answered via option key (A/B),
            # convert to Chinese text for readable review
            if ans.question.question_type.value == "true_false" if hasattr(ans.question.question_type, "value") else ans.question.question_type == "true_false":
                opts = ans.question.options if isinstance(ans.question.options, dict) else {}
                if opts:
                    keys = list(opts.keys())
                    if keys and keys[0] in ('A', 'B', 'C', 'D'):
                        # Map user answer key to Chinese text
                        answer_data["user_answer_display"] = opts.get(ans.user_answer, ans.user_answer)
                        answer_data["correct_answer_display"] = opts.get(ans.question.answer, ans.question.answer)

        answers.append(answer_data)

    return {
        "id": test_result.id,
        "test_id": test_result.test_id,
        "test_title": test_result.test.title if test_result.test else "",
        "attempt_number": test_result.attempt_number,
        "start_time": test_result.start_time,
        "submit_time": test_result.submit_time,
        "total_score": float(test_result.total_score) if test_result.total_score is not None else None,
        "score": test_result.total_score,
        "test_type": test_result.test_type,
        "max_score": float(test_result.max_score) if test_result.max_score else 0.0,
        "is_passed": test_result.is_passed,
        "status": test_result.status.value
        if hasattr(test_result.status, "value")
        else test_result.status,
        "answers": answers,
    }


async def get_my_results(
    db: AsyncSession,
    user_id: int,
    params: PaginationParams,
) -> dict[str, Any]:
    """Return a paginated list of a user's own test results."""
    from app.models.user import User
    query = (
        select(TestResult)
        .options(
            selectinload(TestResult.test),
            selectinload(TestResult.user).selectinload(User.organization),
            selectinload(TestResult.answers).selectinload(TestAnswer.question),
        )
        .where(TestResult.user_id == user_id)
        .order_by(TestResult.created_at.desc())
    )

    return await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )


def _exam_results_query(test_id: int, scope_org_ids: set[int] | None):
    """成绩列表和导出共用过滤与稳定排序，避免同分记录在翻页时重复。"""
    from app.models.user import User

    query = (select(TestResult).select_from(TestResult).outerjoin(User, User.id == TestResult.user_id)
             .where(TestResult.test_id == test_id)
             .order_by(TestResult.total_score.desc(), TestResult.id))
    if scope_org_ids is not None:
        query = query.where(User.org_id.in_(scope_org_ids))
    return query


async def get_test_results(
    db: AsyncSession,
    test_id: int,
    params: PaginationParams,
    *,
    scope_org_ids: set[int] | None,
) -> dict[str, Any]:
    """按考生当前组织收窄成绩范围。仅管理员传 None，空集合不返回任何成绩。"""
    from app.models.user import User

    query = _exam_results_query(test_id, scope_org_ids).options(
        selectinload(TestResult.test),
        selectinload(TestResult.user).selectinload(User.organization),
        selectinload(TestResult.answers).selectinload(TestAnswer.question),
    )
    return await paginate(db=db, query=query, page=params.page, page_size=params.page_size)


async def export_test_results(db: AsyncSession, test_id: int, selection: OrgFilter) -> bytes:
    """仅取表格所需列，涵盖所有分页，不载入题目及答案。"""
    from asyncio import to_thread

    from app.models.organization import Organization
    from app.models.user import User
    from app.services.statistics_service import _export_scope

    title = await db.scalar(select(Test.title).where(Test.id == test_id))
    if title is None:
        raise NotFoundException("考试不存在")
    scope = await _export_scope(db, selection)
    query = (_exam_results_query(test_id, scope_ids(selection))
             .outerjoin(Organization, Organization.id == User.org_id)
             .with_only_columns(
                 TestResult.user_id, User.real_name, User.username, Organization.name.label("org_name"),
                 TestResult.attempt_number, TestResult.total_score, TestResult.max_score,
                 TestResult.is_passed, TestResult.status, TestResult.submit_time,
             ))
    rows = (await db.execute(query)).all()
    return await to_thread(_result_workbook, title, scope, rows)


def _result_workbook(title: str, scope: str, rows) -> bytes:
    from io import BytesIO

    from openpyxl import Workbook

    # 沿用统计报表的文本单元格写法，保留以等号开头的姓名、组织名等原文。
    from app.services.statistics_export import _local_time, _row, _sheet

    book = Workbook()
    book.remove(book.active)
    sheet = _sheet(book, "考试成绩", f"{title}  ·  {scope}", [14, 20, 30, 12, 12, 12, 16, 15, 26])
    _row(sheet, ["学员编号", "学员姓名", "所属组织", "第几次答题", "得分", "满分",
                 "是否通过", "答题状态", "提交时间（北京时间）"], header=True)
    statuses = {"in_progress": "答题中", "submitted": "已提交", "graded": "已判分"}
    for r in rows:
        submitted = r.status in ("submitted", "graded")
        passed = None if not submitted or r.is_passed is None else ("通过" if r.is_passed else "未通过")
        _row(sheet, [r.user_id, r.real_name or r.username, r.org_name, r.attempt_number,
                     r.total_score if submitted else None, r.max_score, passed, statuses[r.status],
                     _local_time(r.submit_time.isoformat()) if r.submit_time else None])
    sheet.auto_filter.ref = f"A2:I{sheet.max_row}"
    stream = BytesIO()
    book.save(stream)
    return stream.getvalue()
