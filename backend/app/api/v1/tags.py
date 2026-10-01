"""Tag router — labels for learning content."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db, get_panel_admin, get_panel_user
from app.schemas.common import MessageResponse
from app.schemas.content import (
    TagCreate,
    TagResponse,
)
from app.services import tag_service

router = APIRouter(prefix="/tags", tags=["标签"])


@router.get("/", response_model=list[TagResponse])
async def list_tags(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_panel_user),
):
    """List all tags. Any authenticated user."""
    result = await tag_service.get_tags(db)
    return result


@router.post("/", response_model=TagResponse)
async def create_tag(
    body: TagCreate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Create a new tag. Admin role required."""
    result = await tag_service.create_tag(db, body)
    return result


@router.put("/{tag_id}", response_model=TagResponse)
async def update_tag(
    tag_id: int,
    body: TagCreate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Update an existing tag. Admin role required."""
    result = await tag_service.update_tag(db, tag_id, body)
    return result


@router.delete("/{tag_id}", response_model=MessageResponse)
async def delete_tag(
    tag_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    """Delete a tag. Admin role required."""
    await tag_service.delete_tag(db, tag_id)
    return MessageResponse(message="标签删除成功")
