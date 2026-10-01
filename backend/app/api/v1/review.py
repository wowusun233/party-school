"""复习路由 —— 艾宾浩斯间隔复习（要点卡片 + 微测验）。"""

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_user, get_db
from app.schemas.review import (
    ReviewAdvanceResponse,
    ReviewQuizResult,
    ReviewQuizSubmit,
    ReviewSummaryResponse,
    ReviewTodayResponse,
)
from app.services import review_service

router = APIRouter(prefix="/review", tags=["间隔复习"])


@router.get("/today", response_model=ReviewTodayResponse)
async def get_today(
    horizon_days: int = Query(3, ge=0, le=30, description="未来多少天内到期的也一并返回"),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """今天该复习什么（含已逾期与未来 N 天）。"""
    return await review_service.get_today(db, current_user.id, horizon_days)


@router.get("/summary", response_model=ReviewSummaryResponse)
async def get_summary(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """待复习数量（给 tab / 入口卡片做角标）。"""
    return await review_service.get_summary(db, current_user.id)


@router.post("/{item_id}/done", response_model=ReviewAdvanceResponse)
async def mark_done(
    item_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """要点卡片看完 → 顺延到下一个间隔。"""
    return await review_service.mark_done(db, current_user.id, item_id)


@router.post("/{item_id}/quiz", response_model=ReviewQuizResult)
async def submit_quiz(
    item_id: int,
    payload: ReviewQuizSubmit,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """提交微测验答案 → 判分 → 顺延或回退（答错回到 1 天）。"""
    return await review_service.submit_quiz(
        db, current_user.id, item_id, payload.question_id, payload.answer
    )
