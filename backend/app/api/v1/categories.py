"""Content category router — hierarchical categories for learning content."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db, get_panel_admin, get_panel_user
from app.schemas.common import MessageResponse
from app.schemas.content import (
    CategoryCreate,
    CategoryResponse,
    CategoryUpdate,
)
from app.services import category_service

router = APIRouter(prefix="/categories", tags=["内容分类"])


@router.get("/", response_model=list[CategoryResponse])
async def list_categories(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_panel_user),
):
    """List all content categories as a tree. Any authenticated user."""
    result = await category_service.get_categories(db)
    return result


@router.post("/", response_model=CategoryResponse)
async def create_category(
    body: CategoryCreate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Create a new content category. Admin role required."""
    result = await category_service.create_category(db, body)
    return result


@router.put("/{category_id}", response_model=CategoryResponse)
async def update_category(
    category_id: int,
    body: CategoryUpdate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Update an existing content category. Admin role required."""
    result = await category_service.update_category(db, category_id, body)
    return result


@router.delete("/{category_id}", response_model=MessageResponse)
async def delete_category(
    category_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Delete a content category. Admin role required."""
    await category_service.delete_category(db, category_id)
    return MessageResponse(message="分类删除成功")
