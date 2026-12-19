"""Paper group router — 超星式蓝图组卷与平行试卷组管理."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_db, get_panel_admin, get_panel_user
from app.schemas.common import MessageResponse, PaginatedResponse, PaginationParams
from app.schemas.paper import (
    PaperGroupDetailResponse,
    PaperGroupGenerateRequest,
    PaperGroupResponse,
)
from app.services import paper_service

router = APIRouter(prefix="/papers/groups", tags=["试卷组管理"])


@router.post("/generate", response_model=PaperGroupDetailResponse)
async def generate_paper_group(
    body: PaperGroupGenerateRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """蓝图组卷:一次生成 1-20 套平行试卷(超星式自动随机组卷)。"""
    result = await paper_service.generate_paper_group(db, body, current_user.id)
    return result


@router.get("", response_model=PaginatedResponse[PaperGroupResponse])
@router.get("/", response_model=PaginatedResponse[PaperGroupResponse])
async def list_paper_groups(
    params: PaginationParams = Depends(),
    db: AsyncSession = Depends(get_db),
    _user=Depends(get_panel_user),
):
    """List all paper groups (paginated). Admin role required."""
    result = await paper_service.get_paper_groups(db, params)
    return result


@router.get("/{group_id}", response_model=PaperGroupDetailResponse)
async def get_paper_group(
    group_id: int,
    db: AsyncSession = Depends(get_db),
    _user=Depends(get_panel_user),
):
    """Get a single paper group with its blueprint and papers. Admin role required."""
    result = await paper_service.get_paper_group(db, group_id)
    return result


@router.delete("/{group_id}", response_model=MessageResponse)
async def delete_paper_group(
    group_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Delete a paper group and all its papers. 书记只能删自己创建的试卷组。"""
    role = current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role)
    if role == "branch_secretary":
        from fastapi import HTTPException  # noqa: PLC0415
        from app.models.exam_paper import PaperGroup  # noqa: PLC0415
        from app.repositories.base import BaseRepository  # noqa: PLC0415

        group = await BaseRepository.get_by_id(db, PaperGroup, group_id)
        if group is None:
            raise HTTPException(status_code=404, detail="试卷组不存在")
        if getattr(group, "created_by", None) != current_user.id:
            raise HTTPException(status_code=403, detail="只能删除自己创建的试卷组")
    await paper_service.delete_paper_group(db, group_id)
    return MessageResponse(message="试卷组删除成功")
