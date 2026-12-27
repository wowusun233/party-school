"""Exam paper service — CRUD, question management, auto-generation, paper groups."""

from typing import Any, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import BadRequestException, ConflictException, NotFoundException
from app.core.pagination import PaginationParams, paginate
from app.models.exam_paper import (
    ExamPaper,
    PaperGroup,
    PaperQuestion,
    PaperStatusEnum,
)
from app.models.question import (
    DifficultyEnum,
    Question,
    QuestionCategory,
    QuestionTypeEnum,
)
from app.models.test import Test
from app.models.test_result import TestResult
from app.repositories.base import BaseRepository
from app.services.question_versions import available_question
from app.schemas.paper import (
    AutoGenerateRequest,
    PaperCreate,
    PaperGroupGenerateRequest,
    PaperQuestionAdd,
    PaperUpdate,
)

# 题型中文名与排序权重(超星式按题型分段:单选 < 多选 < 判断)
_TYPE_WEIGHT = {
    "single_choice": 0,
    "multi_choice": 1,
    "true_false": 2,
}
_TYPE_CN = {
    "single_choice": "单选题",
    "multi_choice": "多选题",
    "true_false": "判断题",
}
_DIFFICULTY_CN = {"easy": "容易", "medium": "中等", "hard": "困难"}


async def check_paper_questions(db: AsyncSession, paper_ids: list[int]) -> None:
    """整场预检所有可发的卷，不通过时不静默换卷或删题。"""
    available = select(Question.id).where(available_question())
    invalid = await db.scalar(
        select(PaperQuestion.question_id)
        .where(PaperQuestion.paper_id.in_(paper_ids), PaperQuestion.question_id.not_in(available))
        .limit(1)
    )
    if invalid is not None:
        raise BadRequestException(f"试题 ID {invalid} 已停用或待修订核对，请联系管理员重新组卷")


async def _check_editable(db: AsyncSession, papers: list[ExamPaper]) -> None:
    """首人领卷后，整场考试共用相同题版。包括试卷组和直接指定的平行卷。"""
    held = select(TestResult.id).where(TestResult.test_id == Test.id, TestResult.start_time.is_not(None)).exists()
    ids = {p.id for p in papers}
    groups = {p.paper_group_id for p in papers if p.paper_group_id is not None}
    rows = await db.execute(
        select(Test.paper_id, Test.paper_group_id, Test.paper_ids).where(
            held, (Test.paper_id.in_(ids) | Test.paper_group_id.in_(groups) | Test.paper_ids.is_not(None))
        )
    )
    if any(pid in ids or gid in groups or ids.intersection(parallel or []) for pid, gid, parallel in rows):
        raise ConflictException("已有学员领取本场试卷，请保留原卷，另建试卷使用修订题目")


async def get_papers(
    db: AsyncSession,
    params: PaginationParams,
    status: PaperStatusEnum | None = None,
    keyword: str | None = None,
) -> dict[str, Any]:
    """Return a paginated list of exam papers."""
    query = (
        select(ExamPaper)
        .options(
            selectinload(ExamPaper.paper_questions),
        )
        .order_by(ExamPaper.created_at.desc(), ExamPaper.id.desc())
    )
    if status is not None:
        query = query.where(ExamPaper.status == status)
    if term := (keyword or "").strip():
        query = query.where(ExamPaper.title.contains(term, autoescape=True))

    return await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )


async def get_paper(db: AsyncSession, paper_id: int) -> ExamPaper:
    """Return a single paper with its questions or raise ``NotFoundException``."""
    result = await db.execute(
        select(ExamPaper)
        .options(
            selectinload(ExamPaper.paper_questions)
            .selectinload(PaperQuestion.question)
            .selectinload(Question.category),
        )
        .where(ExamPaper.id == paper_id)
    )
    paper = result.scalar_one_or_none()
    if paper is None:
        raise NotFoundException("试卷不存在")
    return paper


async def create_paper(
    db: AsyncSession,
    data: PaperCreate,
    user_id: int,
) -> ExamPaper:
    """Create a paper with associated questions and compute total score.

    注意:不校验"及格分 ≤ 卷面总分"。前端每题默认 1 分,用户常按 100 分制填及格分,
    严格校验会导致创建失败(前端只显示 "Request failed with status code 400",用户
    无法得知原因)。校验放在新蓝图组卷接口中(那是有明确配置界面的新契约)。
    """
    # Validate questions exist and capture their types for section grouping
    ids = {item.question_id for item in data.question_ids}
    question_types = dict((await db.execute(
        select(Question.id, Question.question_type).where(Question.id.in_(ids), available_question())
    )).all())
    missing = ids.difference(question_types)
    if missing:
        raise BadRequestException(f"试题 ID {min(missing)} 不存在、已停用或待修订核对")

    total_score = sum(item.score for item in data.question_ids)

    paper = ExamPaper(
        title=data.title,
        description=data.description,
        total_score=total_score,
        pass_score=data.pass_score,
        duration_minutes=data.duration_minutes,
        status=PaperStatusEnum.draft,
        created_by=user_id,
        shuffle_questions=data.shuffle_questions,
        shuffle_options=data.shuffle_options,
    )
    paper = await BaseRepository.create(db, paper)

    # Add paper questions — 超星式按题型分段排序
    ordered = sorted(
        enumerate(data.question_ids),
        key=lambda t: (_TYPE_WEIGHT.get(question_types[t[1].question_id], 9), t[0]),
    )
    for sort_order, (_, item) in enumerate(ordered):
        pq = PaperQuestion(
            paper_id=paper.id,
            question_id=item.question_id,
            score=item.score,
            sort_order=sort_order,
        )
        db.add(pq)

    await db.commit()
    # Reload with eager-loaded relationships so Pydantic can serialize
    result = await db.execute(
        select(ExamPaper)
        .options(selectinload(ExamPaper.paper_questions).selectinload(PaperQuestion.question))
        .where(ExamPaper.id == paper.id)
    )
    return result.scalar_one()


async def update_paper(
    db: AsyncSession,
    paper_id: int,
    data: PaperUpdate,
) -> ExamPaper:
    """Update paper metadata."""
    paper = await BaseRepository.get_by_id(db, ExamPaper, paper_id)
    if paper is None:
        raise NotFoundException("试卷不存在")

    values: dict[str, Any] = {}
    if data.title is not None:
        values["title"] = data.title
    if data.description is not None:
        values["description"] = data.description
    if data.pass_score is not None:
        values["pass_score"] = data.pass_score
    if data.duration_minutes is not None:
        values["duration_minutes"] = data.duration_minutes
    if data.shuffle_questions is not None:
        values["shuffle_questions"] = data.shuffle_questions
    if data.shuffle_options is not None:
        values["shuffle_options"] = data.shuffle_options

    if not values:
        return paper

    result = await BaseRepository.update(db, paper, values)
    # Reload with eager-loaded relationships
    reloaded = await db.execute(
        select(ExamPaper)
        .options(selectinload(ExamPaper.paper_questions).selectinload(PaperQuestion.question))
        .where(ExamPaper.id == result.id)
    )
    return reloaded.scalar_one()


async def delete_paper(db: AsyncSession, paper_id: int) -> dict:
    """Delete a paper (cascade deletes paper_questions)."""
    paper = await BaseRepository.get_by_id(db, ExamPaper, paper_id)
    if paper is None:
        raise NotFoundException("试卷不存在")

    # 被考试引用的试卷不可删除(否则考生端会 500)
    bound = await db.execute(
        select(Test.id).where(Test.paper_id == paper_id).limit(1)
    )
    if bound.scalar_one_or_none() is not None:
        raise ConflictException("试卷已被考试使用，无法删除")

    # 属于"已被考试绑定的试卷组"的试卷同样不可删除(会破坏平行卷组完整性)
    if paper.paper_group_id is not None:
        group_bound = await db.execute(
            select(Test.id).where(Test.paper_group_id == paper.paper_group_id).limit(1)
        )
        if group_bound.scalar_one_or_none() is not None:
            raise ConflictException("试卷所属的试卷组已被考试使用，无法删除")

    await _check_editable(db, [paper])
    from sqlalchemy import update
    from app.models.adaptive import AdaptiveRun
    await db.execute(update(AdaptiveRun).where(AdaptiveRun.paper_id == paper_id).values(paper_id=None))
    await BaseRepository.delete(db, paper)
    return {"message": "试卷删除成功"}


async def add_question(
    db: AsyncSession,
    paper_id: int,
    data: PaperQuestionAdd,
) -> ExamPaper:
    """Add a question with a score to an existing paper, recalculating total."""
    paper = await get_paper(db, paper_id)
    await _check_editable(db, [paper])

    available = await db.scalar(select(Question.id).where(
        Question.id == data.question_id, available_question()
    ))
    if available is None:
        raise BadRequestException(f"试题 ID {data.question_id} 不存在、已停用或待修订核对")

    # Check for duplicate
    existing = await db.execute(
        select(PaperQuestion).where(
            PaperQuestion.paper_id == paper_id,
            PaperQuestion.question_id == data.question_id,
        )
    )
    if existing.scalar_one_or_none() is not None:
        raise BadRequestException("该试题已存在于试卷中")

    max_sort = max(
        (pq.sort_order for pq in paper.paper_questions), default=-1
    )

    pq = PaperQuestion(
        paper_id=paper_id,
        question_id=data.question_id,
        score=data.score,
        sort_order=max_sort + 1,
    )
    db.add(pq)

    # Update total score
    new_total = float(paper.total_score) + float(data.score)
    paper.total_score = new_total

    await db.commit()
    result = await db.execute(
        select(ExamPaper)
        .options(selectinload(ExamPaper.paper_questions).selectinload(PaperQuestion.question))
        .where(ExamPaper.id == paper.id)
    )
    return result.scalar_one()


async def remove_question(
    db: AsyncSession,
    paper_id: int,
    question_id: int,
) -> ExamPaper:
    """Remove a question from a paper, recalculating total score."""
    paper = await get_paper(db, paper_id)
    await _check_editable(db, [paper])

    result = await db.execute(
        select(PaperQuestion).where(
            PaperQuestion.paper_id == paper_id,
            PaperQuestion.question_id == question_id,
        )
    )
    pq = result.scalar_one_or_none()
    if pq is None:
        raise NotFoundException("该试题未在试卷中")

    removed_score = float(pq.score or 0)
    await db.delete(pq)

    paper.total_score = float(paper.total_score) - removed_score

    await db.commit()
    result = await db.execute(
        select(ExamPaper)
        .options(selectinload(ExamPaper.paper_questions).selectinload(PaperQuestion.question))
        .where(ExamPaper.id == paper.id)
    )
    return result.scalar_one()


async def update_status(
    db: AsyncSession,
    paper_id: int,
    status: PaperStatusEnum,
) -> ExamPaper:
    """Update the status of a paper."""
    paper = await BaseRepository.get_by_id(db, ExamPaper, paper_id)
    if paper is None:
        raise NotFoundException("试卷不存在")

    if status == PaperStatusEnum.published:
        await check_paper_questions(db, [paper_id])
    if (paper.status == PaperStatusEnum.archived) != (status == PaperStatusEnum.archived):
        await _check_editable(db, [paper])
    rel = await BaseRepository.update(db, paper, {"status": status})
    result = await db.execute(
        select(ExamPaper)
        .options(selectinload(ExamPaper.paper_questions).selectinload(PaperQuestion.question))
        .where(ExamPaper.id == rel.id)
    )
    return result.scalar_one()


async def auto_generate(
    db: AsyncSession,
    data: AutoGenerateRequest,
    user_id: int,
) -> ExamPaper:
    """Auto-generate a paper by randomly selecting questions per type.

    旧契约(兼容 admin 前端):按题型数量随机抽题,分数取题目自身分值。
    """
    # Helper: randomly fetch questions
    async def _pick_random(q_type: str, count: int, score: float | None = None) -> list[dict]:
        if count <= 0:
            return []

        query = select(Question).where(
            Question.question_type == QuestionTypeEnum(q_type),
            available_question(),
        )

        if data.category_id:
            query = query.where(Question.category_id == data.category_id)

        if data.difficulties:
            query = query.where(
                Question.difficulty.in_([DifficultyEnum(d) for d in data.difficulties])
            )

        query = query.order_by(func.random()).limit(count)

        result = await db.execute(query)
        questions = list(result.scalars().all())
        if len(questions) < count:
            raise BadRequestException(
                f"题库不足：题型「{_TYPE_CN[q_type]}」需要 {count} 道，"
                f"当前符合条件的仅有 {len(questions)} 道，请减少题数或扩充题库"
            )

        items = []
        for q in questions:
            if score is not None and float(score) > 0:
                item_score = float(score)
            else:
                item_score = float(q.score) if q.score else 1.0
            items.append({
                "question_id": q.id,
                "score": item_score,
            })
        return items

    # 逐题型随机抽题(先预检后取题,缺题即报错,不产生脏数据)
    paper_question_items: list[dict] = []
    paper_question_items.extend(
        await _pick_random("single_choice", data.single_choice_count, data.single_choice_score)
    )
    paper_question_items.extend(
        await _pick_random("multi_choice", data.multi_choice_count, data.multi_choice_score)
    )
    paper_question_items.extend(
        await _pick_random("true_false", data.true_false_count, data.true_false_score)
    )

    if not paper_question_items:
        raise BadRequestException("未能从题库中匹配到符合条件的试题")

    total_score = sum(item["score"] for item in paper_question_items)

    # Create paper
    paper = ExamPaper(
        title=data.title,
        description=f"自动生成试卷 - 单选题{data.single_choice_count}道, 多选题{data.multi_choice_count}道, 判断题{data.true_false_count}道",
        total_score=total_score,
        pass_score=data.pass_score,
        duration_minutes=data.duration_minutes,
        status=PaperStatusEnum.draft,
        created_by=user_id,
    )
    paper = await BaseRepository.create(db, paper)

    # Create paper_questions
    for idx, item in enumerate(paper_question_items):
        pq = PaperQuestion(
            paper_id=paper.id,
            question_id=item["question_id"],
            score=item["score"],
            sort_order=idx,
        )
        db.add(pq)

    await db.commit()
    result = await db.execute(
        select(ExamPaper)
        .options(selectinload(ExamPaper.paper_questions).selectinload(PaperQuestion.question))
        .where(ExamPaper.id == paper.id)
    )
    return result.scalar_one()


async def get_paper_groups(
    db: AsyncSession,
    params: PaginationParams,
) -> dict[str, Any]:
    """Return a paginated list of paper groups."""
    query = (
        select(PaperGroup)
        .options(selectinload(PaperGroup.papers))
        .order_by(PaperGroup.created_at.desc())
    )
    return await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )


async def get_paper_group(db: AsyncSession, group_id: int) -> PaperGroup:
    """Return a single paper group with its papers or raise ``NotFoundException``."""
    result = await db.execute(
        select(PaperGroup)
        .options(
            selectinload(PaperGroup.papers)
            .selectinload(ExamPaper.paper_questions)
            .selectinload(PaperQuestion.question),
        )
        .where(PaperGroup.id == group_id)
    )
    group = result.scalar_one_or_none()
    if group is None:
        raise NotFoundException("试卷组不存在")
    return group


async def delete_paper_group(db: AsyncSession, group_id: int) -> dict:
    """Delete a paper group and all its papers (cascade)."""
    group = await BaseRepository.get_by_id(db, PaperGroup, group_id)
    if group is None:
        raise NotFoundException("试卷组不存在")

    # 被考试绑定的组不可删除,否则在考/已考考试引用失效
    bound = await db.execute(
        select(Test.id).where(Test.paper_group_id == group_id).limit(1)
    )
    if bound.scalar_one_or_none() is not None:
        raise ConflictException("该试卷组已被考试使用，无法删除")

    papers = await db.scalars(select(ExamPaper).where(ExamPaper.paper_group_id == group_id))
    await _check_editable(db, list(papers))
    await BaseRepository.delete(db, group)
    return {"message": "试卷组删除成功"}


async def generate_paper_group(
    db: AsyncSession,
    data: PaperGroupGenerateRequest,
    user_id: int,
) -> PaperGroup:
    """蓝图组卷:一次生成 set_count 套平行试卷(超星式自动随机组卷)。

    算法:
    1. 全量预检——对每个题型段落的每个难度带建池(active 题目按 func.random()
       打乱),池大小不足(套数 × 每套配额)即报明细错误,此时未创建任何行;
    2. 创建试卷组并逐套生成,从各池顺序消费(池已乱序 = 无放回抽样,
       跨套天然不重叠),全局 used 集合兜底不同段落分类重叠的情况;
    3. 每题分 = 题型总分 / 题数(schema 已保证整除),sort_order 按题型分段。
    """
    # 1. 校验引用的分类存在
    all_category_ids = {
        cid for sec in data.sections for cid in sec.category_ids
    }
    for cid in sorted(all_category_ids):
        category = await BaseRepository.get_by_id(db, QuestionCategory, cid)
        if category is None:
            raise BadRequestException(f"试题分类 ID {cid} 不存在")

    # 2. 建池 + 全量预检(此时尚未创建任何行,缺题零脏数据)
    # pools: {(section_idx, difficulty|None): [question_id, ...](已随机打乱)}
    pools: dict[tuple[int, str | None], list[int]] = {}
    for si, sec in enumerate(data.sections):
        if sec.difficulty is not None:
            bands = [
                (band, getattr(sec.difficulty, band))
                for band in ("easy", "medium", "hard")
                if getattr(sec.difficulty, band) > 0
            ]
        else:
            bands = [(None, sec.count)]

        for band, per_set_need in bands:
            need_total = data.set_count * per_set_need
            query = select(Question.id).where(
                Question.question_type == QuestionTypeEnum(sec.question_type.value),
                available_question(),
            )
            if sec.category_ids:
                query = query.where(Question.category_id.in_(sec.category_ids))
            if band is not None:
                query = query.where(Question.difficulty == DifficultyEnum(band))

            result = await db.execute(query.order_by(func.random()))
            ids = list(result.scalars().all())
            if len(ids) < need_total:
                band_desc = (
                    f"难度「{_DIFFICULTY_CN[band]}」" if band else ""
                )
                raise BadRequestException(
                    f"题库不足：题型「{_TYPE_CN[sec.question_type.value]}」{band_desc}需要 "
                    f"{need_total} 道（{data.set_count} 套 × 每套 {per_set_need}），"
                    f"当前题库仅有 {len(ids)} 道，请减少套数/题数或扩充题库"
                )
            pools[(si, band)] = ids

    # 3. 创建试卷组
    group = PaperGroup(
        title=data.title,
        description=data.description,
        blueprint=data.model_dump(mode="json"),
        set_count=data.set_count,
        created_by=user_id,
    )
    group = await BaseRepository.create(db, group)

    # 4. 逐套生成
    used: set[int] = set()  # 跨套全局去重(兜底段落间分类重叠)
    for set_index in range(1, data.set_count + 1):
        paper = ExamPaper(
            title=f"{data.title} - 第{set_index}套",
            description=data.description,
            total_score=data.total_score,
            pass_score=data.pass_score,
            duration_minutes=data.duration_minutes,
            status=PaperStatusEnum.draft,
            created_by=user_id,
            paper_group_id=group.id,
            set_index=set_index,
            # 乱序设置写在组上，逐套下发（考试开考时按所领试卷读取）
            shuffle_questions=data.shuffle_questions,
            shuffle_options=data.shuffle_options,
        )
        db.add(paper)
        await db.flush()

        for si, sec in enumerate(data.sections):
            per_q_score = round(sec.total_score / sec.count, 2)
            chosen: list[int] = []
            if sec.difficulty is not None:
                for band in ("easy", "medium", "hard"):
                    per_set_need = getattr(sec.difficulty, band)
                    if per_set_need <= 0:
                        continue
                    pool = pools[(si, band)]
                    taken = [qid for qid in pool if qid not in used][:per_set_need]
                    chosen.extend(taken)
                    used.update(taken)
            else:
                pool = pools[(si, None)]
                taken = [qid for qid in pool if qid not in used][:sec.count]
                chosen.extend(taken)
                used.update(taken)

            for local_idx, qid in enumerate(chosen):
                pq = PaperQuestion(
                    paper_id=paper.id,
                    question_id=qid,
                    score=per_q_score,
                    sort_order=si * 100 + local_idx,
                )
                db.add(pq)

    await db.commit()

    # 5. 重载并返回
    result = await db.execute(
        select(PaperGroup)
        .options(
            selectinload(PaperGroup.papers)
            .selectinload(ExamPaper.paper_questions)
            .selectinload(PaperQuestion.question),
        )
        .where(PaperGroup.id == group.id)
    )
    return result.scalar_one()
