"""Question bank router — CRUD for test/exam questions."""

from io import BytesIO
from typing import Optional

from fastapi import APIRouter, Depends, File, Query, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db, get_panel_admin, get_panel_user
from app.models.question import QuestionCategory
from app.schemas.common import MessageResponse, PaginatedResponse, PaginationParams
from app.schemas.question import (
    BatchDeleteRequest,
    Difficulty, QuestionCategoryResponse, QuestionCreate,
    QuestionResponse, QuestionType, QuestionUpdate,
)
from app.services import question_service
from app.services.question_versions import available_question
from app.core.exceptions import BadRequestException, ConflictException

router = APIRouter(prefix="/questions", tags=["题库管理"])


# ═══ Static routes MUST come before dynamic {question_id} routes ═══

@router.get("/", response_model=PaginatedResponse[QuestionResponse])
async def list_questions(
    params: PaginationParams = Depends(),
    category_id: Optional[int] = Query(None, description="按分类筛选"),
    question_type: Optional[QuestionType] = Query(None, description="按题型筛选"),
    difficulty: Optional[Difficulty] = Query(None, description="按难度筛选"),
    keyword: Optional[str] = Query(None, description="搜索题干关键词"),
    db: AsyncSession = Depends(get_db),
    _user=Depends(get_panel_user),
):
    result = await question_service.get_questions(
        db, params,
        category_id=category_id,
        question_type=question_type,
        difficulty=difficulty,
        keyword=keyword,
    )
    return result


@router.post("/", response_model=QuestionResponse)
async def create_question(
    body: QuestionCreate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_panel_admin),
):
    result = await question_service.create_question(db, body, current_user.id)
    return result


@router.get("/categories", response_model=list[QuestionCategoryResponse])
async def list_question_categories(
    db: AsyncSession = Depends(get_db),
    _user=Depends(get_panel_user),
):
    """List all question categories. Must be BEFORE /{question_id} route."""
    from sqlalchemy.orm import selectinload
    result = await db.execute(
        select(QuestionCategory)
        .options(selectinload(QuestionCategory.children))
        .order_by(QuestionCategory.sort_order, QuestionCategory.id)
    )
    return list(result.scalars().all())


@router.post("/batch-import", response_model=dict)
async def batch_import_questions(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_panel_admin),
):
    """Batch-import questions from an Excel file. Must be BEFORE /{question_id}."""
    result = await question_service.batch_import(db, file, current_user.id)
    return result


@router.post("/ai-parse", response_model=dict)
async def ai_parse_questions(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """AI 智能识别 Word/文本题库：只解析不落库，返回逐题列表供管理员确认。"""
    from app.services import question_ai_import  # noqa: PLC0415

    return await question_ai_import.parse_upload(file, db)


@router.post("/ai-import", response_model=dict)
async def ai_import_questions(
    payload: dict,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_panel_admin),
):
    """导入经管理员确认的 AI 识别题目。"""
    from app.services import question_ai_import  # noqa: PLC0415

    items = payload.get("questions") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        return {"total": 0, "success": 0, "errors": [{"row": 0, "error": "缺少 questions 列表"}]}
    return await question_ai_import.import_questions(db, items, current_user.id)


@router.get("/template")
async def download_import_template(
    _admin=Depends(get_panel_admin),
):
    """Download an Excel template for batch question import."""
    import openpyxl

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "题库导入模板"

    # Header row
    headers = [
        "题型", "分类", "难度", "题干",
        "选项A", "选项B", "选项C", "选项D",
        "答案", "解析", "分值",
    ]
    ws.append(headers)

    # Style header
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
    header_font = Font(bold=True, size=11)
    header_fill = PatternFill(start_color="C41E2B", end_color="C41E2B", fill_type="solid")
    header_font_white = Font(bold=True, size=11, color="FFFFFF")
    thin_border = Border(
        left=Side(style="thin"),
        right=Side(style="thin"),
        top=Side(style="thin"),
        bottom=Side(style="thin"),
    )

    for col_idx in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.font = header_font_white
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border = thin_border

    # Sample data rows
    sample_rows = [
        ["单选题", "党章党规", "简单", "中国共产党的根本宗旨是什么？",
         "全心全意为人民服务", "为人民服务", "以人为本", "实事求是", "A", "党的根本宗旨是全心全意为人民服务", "1"],
        ["多选题", "二十大精神", "中等", "党的二十大报告指出，中国式现代化的本质要求包括哪些？",
         "坚持中国共产党领导", "坚持中国特色社会主义", "实现高质量发展", "发展全过程人民民主", "A,B,C,D", "", "2"],
        ["多选题", "党史知识", "中等", "遵义会议的历史意义包括？",
         "确立了毛泽东的领导地位", "挽救了党和红军", "开启了国共合作", "是中国革命转危为安的转折点",
         "A,B,D", "遵义会议是1935年1月召开的", "2"],
        ["判断题", "时政热点", "简单", "中国式现代化是人口规模巨大的现代化。",
         "正确", "错误", "", "", "正确", "这是党的二十大报告中阐述的中国式现代化五大特征之一", "1"],
    ]

    for row_data in sample_rows:
        row_num = ws.max_row + 1
        for col_idx, value in enumerate(row_data, 1):
            cell = ws.cell(row=row_num, column=col_idx, value=value)
            cell.border = thin_border
            cell.alignment = Alignment(vertical="center", wrap_text=True)

    # Column widths
    col_widths = [10, 12, 8, 45, 25, 25, 25, 25, 18, 35, 6]
    for i, width in enumerate(col_widths, 1):
        ws.column_dimensions[openpyxl.utils.get_column_letter(i)].width = width

    # Add instruction sheet
    ws2 = wb.create_sheet("填写说明")
    instructions = [
        ["字段", "说明", "示例"],
        ["题型", "必填。可选：单选题 / 多选题 / 判断题", "单选题"],
        ["分类", "选填。需与系统中已有的题库分类名称一致", "党章党规"],
        ["难度", "选填。可选：简单 / 中等 / 困难，默认中等", "简单"],
        ["题干", "必填。题目的完整内容", "中国共产党的宗旨是什么？"],
        ["选项A", "单选题/多选题必填。选项A的内容", "全心全意为人民服务"],
        ["选项B", "单选题/多选题必填。选项B的内容", "改革开放"],
        ["选项C", "选填。选项C的内容", ""],
        ["选项D", "选填。选项D的内容", ""],
        ["答案", "必填。单选题填选项字母(如A)；多选题填逗号分隔(如A,C)；判断题填\"正确\"或\"错误\"", "A 或 A,C 或 正确"],
        ["解析", "选填。答案解析说明", ""],
        ["分值", "选填。默认1分", "2"],
    ]
    for row_data in instructions:
        ws2.append(row_data)

    # Style instruction sheet
    for col_idx in range(1, 4):
        cell = ws2.cell(row=1, column=col_idx)
        cell.font = header_font_white
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border = thin_border
    ws2.column_dimensions["A"].width = 10
    ws2.column_dimensions["B"].width = 45
    ws2.column_dimensions["C"].width = 30

    # Write to BytesIO
    output = BytesIO()
    wb.save(output)
    output.seek(0)

    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": "attachment; filename=question_import_template.xlsx"
        },
    )


@router.post("/batch-delete", response_model=MessageResponse)
async def batch_delete_questions(
    body: BatchDeleteRequest,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Delete multiple questions by ID. Must be BEFORE /{question_id}."""
    count = await question_service.batch_delete(db, body.ids)
    return MessageResponse(message=f"成功删除 {count} 道题目")


# ═══ Dynamic ID routes ═══

@router.get("/{question_id}", response_model=QuestionResponse)
async def get_question(
    question_id: int,
    db: AsyncSession = Depends(get_db),
    _user=Depends(get_panel_user),
):
    result = await question_service.get_question(db, question_id)
    return result


@router.put("/{question_id}", response_model=QuestionResponse)
async def update_question(
    question_id: int,
    body: QuestionUpdate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    result = await question_service.update_question(db, question_id, body, _admin.id)
    return result


@router.delete("/{question_id}", response_model=MessageResponse)
async def delete_question(
    question_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    await question_service.delete_question(db, question_id)
    return MessageResponse(message="题目删除成功")


@router.get("/random/list")
async def get_random_questions(
    count: int = Query(100, ge=1, le=200, description="随机题目数量"),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Get random questions for self-practice. Any authenticated user."""
    from sqlalchemy import func
    from app.models.question import Question

    result = await db.execute(
        select(Question)
        .where(available_question())
        .order_by(func.random())
        .limit(count)
    )
    questions = result.scalars().all()

    payload = []
    for q in questions:
        q_type = q.question_type.value if hasattr(q.question_type, "value") else str(q.question_type)
        # 判断题：题库里正确答案可能存成「对/错」文本，而选项键是 A/B，统一成选项键
        correct_ans = str(q.answer)
        if q_type == "true_false" and isinstance(q.options, dict):
            for k, v in q.options.items():
                if str(v).strip() == str(q.answer).strip():
                    correct_ans = str(k)
                    break
        payload.append(
            {
                "id": q.id,
                "question_type": q_type,
                "stem": q.stem,
                "options": q.options if isinstance(q.options, dict) else {},
                "difficulty": q.difficulty.value if hasattr(q.difficulty, "value") else str(q.difficulty),
                # 自主练习要在答题过程中就能「查看对错」，所以这个练习专用接口返回答案与解析。
                # 正式考试的题目走 /tests/{id}/start，不经过这里，不会泄露答案。
                "correct_answer": correct_ans,
                "analysis": q.analysis,
            }
        )
    return payload


@router.post("/practice/submit")
async def submit_practice(
    body: dict,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Submit self-practice answers, return full result with question details."""
    from app.models.question import Question
    from app.models.test import Test, TestStatusEnum, TestTypeEnum
    from app.models.test_result import TestResult, ResultStatusEnum
    from app.services.result_service import _compare_answer
    from datetime import datetime, timezone
    from sqlalchemy import func

    answers_dict = body.get("answers", {})
    question_ids = body.get("question_ids", [])  # all question IDs assigned
    if not isinstance(answers_dict, dict) or not isinstance(question_ids, list):
        raise BadRequestException("练习题目或答案格式不正确")
    # 兼容只传 answers 的旧客户端。没有题目时不能创建零分成绩。
    try:
        ids = [int(q) for q in (question_ids or answers_dict)]
    except (ValueError, TypeError, OverflowError):
        raise BadRequestException("练习题目编号不正确")
    if not ids:
        raise BadRequestException("没有可提交的练习题，请刷新后重试")
    if len(set(ids)) != len(ids):
        raise BadRequestException("练习题目编号重复，请重新开始练习")
    total_questions = len(ids)
    correct_count = 0
    wrong_count = 0
    answer_details = []

    all_questions = {q.id: q for q in await db.scalars(
        select(Question).where(Question.id.in_(ids), available_question())
    )}
    if len(all_questions) != total_questions:
        raise ConflictException("部分练习题已修订或暂停，请刷新后重新练习")

    for qid in ids:
        question = all_questions[qid]
        q_type = question.question_type.value if hasattr(question.question_type, "value") else str(question.question_type)
        user_answer = str(answers_dict.get(str(qid), ""))
        is_correct = None  # None = unanswered
        if user_answer:
            is_correct = _compare_answer(user_answer, question.answer, q_type, options=question.options)
        if is_correct is True:
            correct_count += 1
        elif is_correct is False:
            wrong_count += 1

        opts = question.options
        if isinstance(opts, dict):
            opts_list = [{"key": str(k), "text": str(v)} for k, v in opts.items()]
        else:
            opts_list = []

        # Normalize correct_answer for 判断题: map Chinese text to option key
        correct_ans = str(question.answer)
        if q_type == "true_false" and isinstance(question.options, dict):
            keys = list(question.options.keys())
            if keys and keys[0] in ('A', 'B', 'C', 'D'):
                for k, v in question.options.items():
                    if str(v).strip() == str(question.answer).strip():
                        correct_ans = k
                        break

        answer_details.append({
            "question_id": question.id,
            "stem": question.stem,
            "question_type": q_type,
            "options": opts_list,
            "user_answer": user_answer,
            "correct_answer": correct_ans,
            "is_correct": is_correct,
            "score_awarded": 1.0 if is_correct is True else 0.0,
            # 与正式考试的成绩接口保持一致：带上题库解析，成绩页才能显示
            "analysis": question.analysis,
        })

    unanswered_count = total_questions - correct_count - wrong_count

    score = round((correct_count / total_questions) * 100, 1) if total_questions > 0 else 0

    # 同名的定向练习、试卷或草稿不能接收自主练习的成绩。
    candidates = await db.scalars(
        select(Test).where(
            Test.title == "自主练习", Test.test_type == TestTypeEnum.practice,
            Test.status == TestStatusEnum.published, Test.paper_id.is_(None),
            Test.paper_group_id.is_(None), ~Test.assignments.any(),
        ).order_by(Test.id)
    )
    practice_test = next((t for t in candidates if not t.paper_ids), None)
    if practice_test is None:
        practice_test = Test(
            title="自主练习",
            paper_id=None,
            test_type=TestTypeEnum.practice,
            max_attempts=999,
            status=TestStatusEnum.published,
        )
        db.add(practice_test)
        await db.flush()

    # Count attempts for this user on practice test
    attempt_count_result = await db.execute(
        select(func.count(TestResult.id)).where(
            TestResult.test_id == practice_test.id,
            TestResult.user_id == current_user.id,
        )
    )
    attempt_num = (attempt_count_result.scalar() or 0) + 1

    # Save to DB linked to practice test
    #
    #  **必须写百分制，不能写答对题数。**
    #     原来这里写的是 `total_score=float(correct_count)`、`max_score=float(total_questions)`
    #     而 `is_passed` 用的是百分制的 score —— **同一个记录里两个量纲**。
    #     后果（实测）：
    #       · 成绩分布写的是 `total_score < 60 → "0-59"`，而题数永远 < 60 → **所有练习全挤在最低档**，
    #         整张图只剩一根柱子；
    #       · 「平均 2.7 分却 100% 通过」—— 均分算题数、通过率算百分制，两个数互相矛盾；
    #       · 试卷统计里练习卷和正式卷的平均分混在一起没法比。
    #     统一成百分制之后，这三处一起恢复。
    #
    #  `is_passed=None` 是**故意的**：自主练习"只记分数、不记通过"。
    #     统计层的通过率查询本来就带 `.where(TestResult.is_passed.isnot(None))`，
    #     所以 None 会让练习**自动不参与通过率**，正是我们要的。
    practice_result = TestResult(
        test_id=practice_test.id,
        user_id=current_user.id,
        attempt_number=attempt_num,
        start_time=datetime.now(timezone.utc),
        submit_time=datetime.now(timezone.utc),
        total_score=score,
        max_score=100.0,
        is_passed=None,
        status=ResultStatusEnum.submitted,
    )
    db.add(practice_result)
    await db.flush()

    # Save individual answers so test-result API can load them
    from app.models.test_result import TestAnswer
    for idx, ad in enumerate(answer_details):
        ta = TestAnswer(
            result_id=practice_result.id,
            question_id=ad["question_id"],
            user_answer=ad["user_answer"],
            is_correct=ad["is_correct"],
            score_awarded=ad["score_awarded"],
            sort_order=idx,
        )
        db.add(ta)
    await db.commit()

    return {
        "id": practice_result.id,
        "total_score": correct_count,
        "max_score": total_questions,
        "is_passed": score >= 60,
        "status": "submitted",
        "start_time": practice_result.start_time.isoformat(),
        "submit_time": practice_result.submit_time.isoformat(),
        "answers": answer_details,
        "total": total_questions,
        "correct": correct_count,
        "wrong": wrong_count,
        "unanswered": unanswered_count,
        "score": score,
        "message": f"练习完成：{correct_count}/{total_questions}，得分 {score}%",
    }
