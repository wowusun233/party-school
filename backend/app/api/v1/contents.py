"""Learning content router — CRUD for articles, videos, and other study materials."""

from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db, get_panel_admin, get_panel_user
from app.schemas.common import MessageResponse, PaginatedResponse, PaginationParams
from app.schemas.content import (
    ContentCreate,
    ContentResponse,
    ContentStatus,
    ContentStatusUpdate,
    ContentType,
    ContentUpdate,
)
from app.services import content_service

router = APIRouter(prefix="/contents", tags=["学习内容"])


@router.get("/", response_model=PaginatedResponse[ContentResponse])
async def list_contents(
    params: PaginationParams = Depends(),
    content_type: Optional[ContentType] = Query(None, description="内容类型: article/video"),
    category_id: Optional[int] = Query(None, description="按分类筛选"),
    status: Optional[ContentStatus] = Query(None, description="按状态筛选"),
    keyword: Optional[str] = Query(None, description="搜索关键词"),
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_user),
):
    """List learning contents with filters (paginated). Admin role required."""
    result = await content_service.get_contents(
        db, params,
        content_type=content_type,
        category_id=category_id,
        status=status,
        keyword=keyword,
    )
    return result


@router.post("/", response_model=ContentResponse)
async def create_content(
    body: ContentCreate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_panel_admin),
):
    """Create a new learning content. Admin role required."""
    result = await content_service.create_content(db, body, current_user.id)
    return result


@router.get("/for-me", response_model=PaginatedResponse[ContentResponse])
async def list_contents_for_me(
    public_only: bool = False,
    params: PaginationParams = Depends(),
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Unified feed: public contents + task-assigned contents for the user's org. Any authenticated user."""
    if public_only:
        result = await content_service.get_public_contents(db, params)
        await content_service.with_progress(db, result["items"], current_user.id)
        return result
    result = await content_service.get_contents_for_me(
        db,
        user_org_id=current_user.org_id,
        params=params,
    )
    return result


@router.get("/{content_id}", response_model=ContentResponse)
async def get_content(
    content_id: int,
    task_id: int | None = None,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_user),
):
    """Get a single learning content by ID. Any authenticated user."""
    result = await content_service.get_content(db, content_id)
    if current_user.role not in ("admin", "super_admin"):
        from app.services.ai_service import ensure_material_access
        await ensure_material_access(db, current_user, result)
    await content_service.with_progress(db, [result], current_user.id, task_id)
    return result


@router.put("/{content_id}", response_model=ContentResponse)
async def update_content(
    content_id: int,
    body: ContentUpdate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Update an existing learning content. Admin role required."""
    result = await content_service.update_content(db, content_id, body)
    return result


@router.delete("/{content_id}", response_model=MessageResponse)
async def delete_content(
    content_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Delete a learning content. Admin role required."""
    await content_service.delete_content(db, content_id)
    return MessageResponse(message="学习内容删除成功")


@router.put("/{content_id}/status", response_model=ContentResponse)
async def update_content_status(
    content_id: int,
    body: ContentStatusUpdate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Update the status of a learning content (draft/published/archived). Admin role required."""
    result = await content_service.update_content_status(db, content_id, body.status)
    return result


@router.get("/public/list", response_model=PaginatedResponse[ContentResponse])
async def list_public_contents(
    params: PaginationParams = Depends(),
    keyword: Optional[str] = Query(None, description="搜索关键词"),
    db: AsyncSession = Depends(get_db),
):
    """List published learning contents for mini-program. Public — no auth required."""
    result = await content_service.get_public_contents(db, params, keyword=keyword)
    return result
