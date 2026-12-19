"""Statistics router — analytics dashboards for learning and exams."""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_panel_admin, get_current_admin, get_admin_or_scope_org, get_db
from app.schemas.statistics import (
    ExamStats,
    LearningStats,
    OverviewStats,
)
from app.services import statistics_service
from app.models.ai_eval_weight import DEFAULT_WEIGHTS


async def _require_active_account(user=Depends(get_current_admin)):
    if user.status != "active":
        raise HTTPException(403, "账号已停用，无法查看数据统计")


router = APIRouter(
    prefix="/statistics", tags=["数据统计"], dependencies=[Depends(_require_active_account)]
)


@router.get("/overview", response_model=OverviewStats)
async def get_overview_stats(
    org_id: Optional[int] = Query(None, description="按组织筛选"),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """Get high-level overview statistics. branch_secretary auto-scoped to own org."""
    effective_org = scope_org if scope_org is not None else org_id
    result = await statistics_service.get_overview(db, org_id=effective_org)
    return result


@router.get("/learning", response_model=LearningStats)
async def get_learning_stats(
    org_id: Optional[int] = Query(None, description="按组织筛选"),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """Get detailed learning statistics. branch_secretary auto-scoped to own org."""
    effective_org = scope_org if scope_org is not None else org_id
    result = await statistics_service.get_learning_stats(db, org_id=effective_org)
    return result


@router.get("/exams", response_model=ExamStats)
async def get_exam_stats(
    org_id: Optional[int] = Query(None, description="按组织筛选"),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """Get detailed exam statistics. branch_secretary auto-scoped to own org."""
    effective_org = scope_org if scope_org is not None else org_id
    result = await statistics_service.get_exam_stats(db, org_id=effective_org)
    return result


@router.get("/export")
async def export_statistics(
    org_id: Optional[int] = Query(None, description="按组织筛选"),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """Export all statistics as an Excel file. branch_secretary auto-scoped to own org."""
    effective_org = scope_org if scope_org is not None else org_id
    data = await statistics_service.export_report(db, org_id=effective_org)
    return Response(
        content=data,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=statistics_report.xlsx"},
    )


# ══════════════════════════════════════════════════════════════════════════════
#  新增五项（2026-09）
#
#   每个路由**必须**保留这两行，顺序不能反：
#        effective_org = scope_org if scope_org is not None else org_id
#      `scope_org` 来自 `get_admin_or_scope_org` —— 支部书记登录时它是**他自己的支部**。
#      把它放在 `org_id` 前面，意味着**支部书记就算手动改 URL 参数也拿不到别的支部**。
#      删掉或调换顺序 = 直接开一个越权口子（技术服务商明确回复过"不可以"）。
# ══════════════════════════════════════════════════════════════════════════════


@router.get("/resources")
async def get_resource_overview(
    org_id: Optional[int] = Query(None, description="按组织筛选"),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """资源与题库概览。branch_secretary auto-scoped to own org."""
    effective_org = scope_org if scope_org is not None else org_id
    return await statistics_service.get_resource_overview(db, org_id=effective_org)


@router.get("/students")
async def get_student_learning(
    org_id: Optional[int] = Query(None, description="按组织筛选"),
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=100),
    keyword: Optional[str] = Query(None, max_length=50, description="学员姓名或账号"),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """学员学习情况明细。完成率按所在组织正式下发的必修内容去重计算。

    branch_secretary auto-scoped to own org.
    """
    effective_org = scope_org if scope_org is not None else org_id
    return await statistics_service.get_student_learning(
        db, org_id=effective_org, page=page, size=size, keyword=keyword
    )


@router.get("/students/{user_id}")
async def get_student_detail(
    user_id: int,
    org_id: Optional[int] = Query(None, description="按组织筛选"),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """查看范围内学员的学习、正式考试及练习记录。"""
    from app.services.student_statistics import student_detail

    effective_org = scope_org if scope_org is not None else org_id
    return await student_detail(db, user_id, org_id=effective_org)


@router.get("/contents")
async def get_content_learning(
    org_id: Optional[int] = Query(None, description="按组织筛选"),
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """资源学习情况（**无"下载人数"** —— 我们没有下载动作）。

    branch_secretary auto-scoped to own org.
    """
    effective_org = scope_org if scope_org is not None else org_id
    return await statistics_service.get_content_learning(
        db, org_id=effective_org, page=page, size=size
    )


@router.get("/ai")
async def get_ai_stats(
    org_id: Optional[int] = Query(None, description="按组织筛选"),
    days: int = Query(30, ge=1, le=365),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """AI 使用统计（对话 / 问数 / 评估 / 推荐四张日志表）。

    branch_secretary auto-scoped to own org.
    """
    effective_org = scope_org if scope_org is not None else org_id
    return await statistics_service.get_ai_stats(db, org_id=effective_org, days=days)


@router.get("/ranking")
async def get_evaluation_ranking(
    org_id: Optional[int] = Query(None, description="按组织筛选"),
    latest: bool = False,
    period_start: Optional[str] = Query(None, description="评价周期，如 2026-01-01"),
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """党员综合评价排名（赛题【用户期望】管理端清单里的那一项）。

     支部书记只会拿到**本支部党员**的排名 —— 这是 `effective_org` 那一行的作用。
    """
    effective_org = scope_org if scope_org is not None else org_id
    return await statistics_service.get_evaluation_ranking(
        db, org_id=effective_org, period_start=period_start, latest=latest, page=page, size=size
    )


# ══════════════════════════════════════════════════════════════════════════════
#  评分权重（技术服务商要求「评分权重要做成动态可以调整的」）
#
#   它是**全站唯一一份配置**（不分组织），所以**只有管理员能读写** ——
#     支部书记不能改（否则每个支部一套标准，排名就没法横向比了）。
# ══════════════════════════════════════════════════════════════════════════════


class EvalWeightsBody(BaseModel):
    model_config = {"extra": "forbid", "strict": True}
    engagement: int
    knowledge: int
    completion: int
    exam_performance: int
    consistency: int
    overall_quality: int


@router.get("/eval-weights")
async def get_eval_weights_api(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_panel_admin),
):
    """读评分权重（管理后台的「评分权重」弹窗用）。

     小程序端**不调这个接口** —— 它只显示报告，不配置权重。
       但两边算综合分时读的是**同一份配置**（服务端），所以口径一致。
    """
    from app.services.ai_service import DIMENSION_NAME_MAP, get_eval_weights  # noqa: PLC0415

    weights = await get_eval_weights(db)
    return {
        "weights": weights,
        "defaults": DEFAULT_WEIGHTS,
        # 一并回传中文名，前端不用自己写死映射（换文案只改后端一处）
        "labels": DIMENSION_NAME_MAP,
    }


@router.put("/eval-weights")
async def save_eval_weights_api(
    body: EvalWeightsBody,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_panel_admin),
):
    """保存评分权重。

     校验在服务层做（不只是前端）：未知维度 / 非整数 / 越界 / **合计 ≠ 100** 都会 400。
     权重**只影响之后新生成的报告** —— 已有的 composite_score 不重算，
       否则用户会看到历史分数无缘无故变化。
    """
    from app.services.ai_service import get_eval_weights, save_eval_weights  # noqa: PLC0415

    saved = await save_eval_weights(
        db, body.model_dump(), updated_by=getattr(current_user, "id", None)
    )
    return {"weights": saved, "saved": True}


@router.get("/ranking/report/{log_id}")
async def get_evaluation_report(
    log_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """按报告 id 取某一份 AI 评价报告的完整内容（排名页「看报告 →」用）。

     为什么加在 statistics 而不是 ai 下：
        调用方是**管理后台的数据统计页**，和 ranking 是一对（ranking 给 id，这里按 id 取），
        放同一个 router 里权限写法也一致。

     **这里不能写 `scope_org if ... else org_id`** —— 本接口没有 org_id 参数，
        `scope_org` 就是唯一的归属依据。支部书记的 scope_org 是他自己的支部，
        service 里会校验"报告主人是否属于该支部"，不属于就当作**不存在**
        （而不是报"你没权限"，避免泄露"这份报告存在"这个信息）。
    """
    return await statistics_service.get_evaluation_report(db, log_id, org_id=scope_org)
