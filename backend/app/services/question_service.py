"""Question service — CRUD, validation, batch import for question bank."""

import csv
import io
from typing import Any, Optional

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import BadRequestException, NotFoundException
from app.core.pagination import PaginationParams, paginate
from app.models.question import (
    DifficultyEnum,
    Question,
    QuestionCategory,
    QuestionStatusEnum,
    QuestionTypeEnum,
)
from app.repositories.base import BaseRepository
from app.schemas.question import QuestionCreate, QuestionUpdate


# ── Valid answer format per question type ───────────────────────────────────────


def _validate_answer_format(question_type: QuestionTypeEnum, answer: str, options: list) -> None:
    """Validate that the answer matches the expected format based on question type."""
    option_keys = {opt.key if hasattr(opt, "key") else opt["key"] for opt in options}

    if question_type == QuestionTypeEnum.single_choice:
        if answer not in option_keys:
            raise BadRequestException(f"单选题答案必须在选项键值 {option_keys} 中，当前为 '{answer}'")

    elif question_type == QuestionTypeEnum.multi_choice:
        # Multi-choice: supports both comma-separated ("A,B,D") and concatenated ("ABD") formats
        if "," in answer:
            answers = [a.strip() for a in answer.split(",") if a.strip()]
        else:
            # Treat each character as an option key (e.g. "ABD" → ["A", "B", "D"])
            answers = [ch for ch in answer if ch.strip()]
        if not answers:
            raise BadRequestException("多选题答案不能为空")
        for a in answers:
            if a not in option_keys:
                raise BadRequestException(f"多选题答案 '{a}' 不在选项键值 {option_keys} 中")

    elif question_type == QuestionTypeEnum.true_false:
        valid = {"A", "B", "正确", "错误"}
        if answer not in valid:
            raise BadRequestException(f"判断题答案必须为 {valid} 之一，当前为 '{answer}'")


def _options_to_json(options: list) -> dict:
    """Convert options list (dict or OptionItem) to a JSON-serializable dict."""
    result = {}
    for opt in options:
        if hasattr(opt, "key"):
            result[opt.key] = opt.text
        elif isinstance(opt, dict):
            result[opt["key"]] = opt["text"]
        else:
            result[str(opt)] = str(opt)
    return result


# ── Public API ──────────────────────────────────────────────────────────────────


async def get_questions(
    db: AsyncSession,
    params: PaginationParams,
    question_type: Optional[QuestionTypeEnum] = None,
    category_id: Optional[int] = None,
    difficulty: Optional[DifficultyEnum] = None,
    keyword: Optional[str] = None,
) -> dict[str, Any]:
    """Return a paginated list of questions with optional filters."""
    query = (
        select(Question)
        .options(selectinload(Question.category))
    )

    if question_type is not None:
        query = query.where(Question.question_type == question_type)
    if category_id is not None:
        query = query.where(Question.category_id == category_id)
    if difficulty is not None:
        query = query.where(Question.difficulty == difficulty)
    if keyword:
        query = query.where(
            or_(
                Question.stem.like(f"%{keyword}%"),
                Question.answer.like(f"%{keyword}%"),
            )
        )

    query = query.where(Question.status == QuestionStatusEnum.active)
    query = query.order_by(Question.created_at.desc())

    return await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )


async def get_question(db: AsyncSession, question_id: int) -> Question:
    """Return a single question with its category or raise ``NotFoundException``."""
    result = await db.execute(
        select(Question)
        .options(selectinload(Question.category))
        .where(Question.id == question_id)
    )
    question = result.scalar_one_or_none()
    if question is None:
        raise NotFoundException("试题不存在")
    return question


async def create_question(
    db: AsyncSession,
    data: QuestionCreate,
    user_id: int,
) -> Question:
    """Create a new question, validating answer format and category."""
    # Validate category
    if data.category_id:
        category = await BaseRepository.get_by_id(db, QuestionCategory, data.category_id)
        if category is None:
            raise BadRequestException("试题分类不存在")

    # Validate answer format
    options_json = _options_to_json(data.options)
    _validate_answer_format(data.question_type, data.answer, data.options)

    question = Question(
        category_id=data.category_id,
        question_type=data.question_type,
        difficulty=data.difficulty,
        stem=data.stem,
        options=options_json,
        answer=data.answer,
        analysis=data.analysis,
        score=data.score,
        status=QuestionStatusEnum.active,
        created_by=user_id,
    )
    question = await BaseRepository.create(db, question)
    # Reload with eager-loaded category for Pydantic serialization
    result = await db.execute(
        select(Question)
        .options(selectinload(Question.category))
        .where(Question.id == question.id)
    )
    return result.scalar_one()


async def update_question(
    db: AsyncSession,
    question_id: int,
    data: QuestionUpdate,
) -> Question:
    """Update a question, re-validating answer format when type/options/answer changes."""
    question = await BaseRepository.get_by_id(db, Question, question_id)
    if question is None:
        raise NotFoundException("试题不存在")

    values: dict[str, Any] = {}

    if data.category_id is not None:
        category = await BaseRepository.get_by_id(db, QuestionCategory, data.category_id)
        if category is None:
            raise BadRequestException("试题分类不存在")
        values["category_id"] = data.category_id

    if data.question_type is not None:
        values["question_type"] = data.question_type
    if data.difficulty is not None:
        values["difficulty"] = data.difficulty
    if data.stem is not None:
        values["stem"] = data.stem
    if data.options is not None:
        values["options"] = _options_to_json(data.options)
    if data.answer is not None:
        values["answer"] = data.answer
    if data.analysis is not None:
        values["analysis"] = data.analysis
    if data.score is not None:
        values["score"] = data.score
    if data.status is not None:
        values["status"] = data.status

    if not values:
        return question

    question = await BaseRepository.update(db, question, values)

    # Re-validate after update
    final_type = data.question_type or question.question_type
    final_answer = data.answer or question.answer
    # Normalize options: data.options is list[OptionItem], question.options is dict
    if data.options is not None:
        raw_opts = _options_to_json(data.options)
    else:
        raw_opts = question.options or {}
    option_list = [{"key": k, "text": v} for k, v in raw_opts.items()]
    _validate_answer_format(final_type, final_answer, option_list)

    # Reload with eager-loaded category for Pydantic serialization
    result = await db.execute(
        select(Question)
        .options(selectinload(Question.category))
        .where(Question.id == question.id)
    )
    return result.scalar_one()


async def delete_question(db: AsyncSession, question_id: int) -> dict:
    """Delete a question from the question bank."""
    question = await BaseRepository.get_by_id(db, Question, question_id)
    if question is None:
        raise NotFoundException("试题不存在")

    await BaseRepository.delete(db, question)
    return {"message": "试题删除成功"}


async def batch_delete(db: AsyncSession, ids: list[int]) -> int:
    """Batch-delete questions by ID list. Returns count deleted."""
    if not ids:
        return 0
    result = await db.execute(
        select(Question).where(Question.id.in_(ids))
    )
    questions = result.scalars().all()
    for q in questions:
        await db.delete(q)
    await db.commit()
    return len(questions)


async def batch_import(
    db: AsyncSession,
    file: io.BytesIO,
    user_id: int,
) -> dict[str, Any]:
    """Parse an Excel file and bulk-create questions.

    Expected columns:
        type, category, difficulty, stem, optionA, optionB, optionC, optionD,
        answer, analysis, score

    Returns ``{total, success, errors}``.
    """
    # Read file bytes (FastAPI UploadFile has async methods)
    file_bytes = await file.read()
    file_obj = io.BytesIO(file_bytes)

    try:
        import openpyxl

        wb = openpyxl.load_workbook(file_obj, read_only=True)
        ws = wb.active
        rows = list(ws.iter_rows(min_row=2, values_only=True))
    except Exception:
        file_obj.seek(0)
        text = io.TextIOWrapper(io.BytesIO(file_obj.read()), encoding="utf-8-sig")
        reader = csv.DictReader(text)
        rows = []
        for r in reader:
            rows.append([
                r.get("type", ""),
                r.get("category", ""),
                r.get("difficulty", "medium"),
                r.get("stem", ""),
                r.get("optionA", ""),
                r.get("optionB", ""),
                r.get("optionC", ""),
                r.get("optionD", ""),
                r.get("answer", ""),
                r.get("analysis", ""),
                r.get("score", "1"),
            ])

    total = len(rows)
    success_count = 0
    errors: list[dict] = []

    type_map = {
        "单选题": "single_choice",
        "single_choice": "single_choice",
        "多选题": "multi_choice",
        "multi_choice": "multi_choice",
        "判断题": "true_false",
        "true_false": "true_false",
    }

    diff_map = {
        "简单": "easy",
        "easy": "easy",
        "中等": "medium",
        "medium": "medium",
        "困难": "hard",
        "hard": "hard",
    }

    for idx, row in enumerate(rows):
        row_num = idx + 2
        try:
            q_type_raw = str(row[0]).strip() if row[0] else ""
            category_name = str(row[1]).strip() if row[1] else ""
            difficulty_raw = str(row[2]).strip() if row[2] else "medium"
            stem = str(row[3]).strip() if row[3] else ""
            opt_a = str(row[4]).strip() if row[4] else ""
            opt_b = str(row[5]).strip() if row[5] else ""
            opt_c = str(row[6]).strip() if row[6] else ""
            opt_d = str(row[7]).strip() if row[7] else ""
            answer = str(row[8]).strip() if row[8] else ""
            analysis = str(row[9]).strip() if row[9] else ""
            score_str = str(row[10]).strip() if len(row) > 10 and row[10] else "1"

            # Map types
            question_type = type_map.get(q_type_raw, q_type_raw)
            difficulty = diff_map.get(difficulty_raw, "medium")

            if not stem or not answer:
                errors.append({"row": row_num, "error": "题干和答案不能为空"})
                continue

            # Build options
            options = {}
            if opt_a:
                options["A"] = opt_a
            if opt_b:
                options["B"] = opt_b
            if opt_c:
                options["C"] = opt_c
            if opt_d:
                options["D"] = opt_d

            # Find or skip category
            category_id = None
            if category_name:
                cat_result = await db.execute(
                    select(QuestionCategory).where(
                        QuestionCategory.name == category_name
                    )
                )
                cat = cat_result.scalar_one_or_none()
                if cat:
                    category_id = cat.id

            try:
                score = float(score_str)
            except ValueError:
                score = 1.0

            # Validate
            option_list = [{"key": k, "text": v} for k, v in options.items()]
            _validate_answer_format(QuestionTypeEnum(question_type), answer, option_list)

            question = Question(
                category_id=category_id,
                question_type=QuestionTypeEnum(question_type),
                difficulty=DifficultyEnum(difficulty),
                stem=stem,
                options=options,
                answer=answer,
                analysis=analysis or None,
                score=score,
                status=QuestionStatusEnum.active,
                created_by=user_id,
            )
            db.add(question)
            success_count += 1

        except Exception as e:
            errors.append({"row": row_num, "error": str(e)})

    if success_count > 0:
        await db.commit()

    return {
        "total": total,
        "success": success_count,
        "errors": errors,
    }
