"""Exam paper router — CRUD for assembled test papers."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_db, get_panel_user
from app.core.exceptions import ForbiddenException
from app.schemas.common import MessageResponse, PaginatedResponse, PaginationParams
from app.schemas.paper import (
    AutoGenerateRequest,
    PaperCreate,
    PaperDetailResponse,
    PaperQuestionAdd,
    PaperResponse,
    PaperStatus,
    PaperStatusUpdate,
    PaperUpdate,
)
from app.services import paper_service

router = APIRouter(prefix="/papers", tags=["试卷管理"])


@router.get("/", response_model=PaginatedResponse[PaperResponse])
async def list_papers(
    params: PaginationParams = Depends(),
    status: PaperStatus | None = None,
    keyword: str | None = None,
    db: AsyncSession = Depends(get_db),
    _user=Depends(get_panel_user),
):
    """List all exam papers (paginated). Admin role required."""
    result = await paper_service.get_papers(db, params, status=status, keyword=keyword)
    return result


@router.post("/", response_model=PaperResponse)
async def create_paper(
    body: PaperCreate,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Create a new exam paper. Admin role required."""
    result = await paper_service.create_paper(db, body, current_user.id)
    return result


@router.get("/{paper_id}", response_model=PaperDetailResponse)
async def get_paper(
    paper_id: int,
    db: AsyncSession = Depends(get_db),
    _user=Depends(get_panel_user),
):
    """Get a single exam paper with its questions (detailed). Admin role required."""
    result = await paper_service.get_paper(db, paper_id)
    return result


async def paper_editor(paper_id: int, db: AsyncSession = Depends(get_db),
                       user=Depends(get_current_admin)):
    if user.role == "branch_secretary":
        paper = await paper_service.get_paper(db, paper_id)
        if paper.created_by != user.id:
            raise ForbiddenException()
    return user


@router.put("/{paper_id}", response_model=PaperResponse)
async def update_paper(
    paper_id: int,
    body: PaperUpdate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(paper_editor),
):
    """Update an existing exam paper. Admin role required."""
    result = await paper_service.update_paper(db, paper_id, body)
    return result


@router.delete("/{paper_id}", response_model=MessageResponse)
async def delete_paper(
    paper_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(paper_editor),
):
    """Delete an exam paper. Admin role required."""
    await paper_service.delete_paper(db, paper_id)
    return MessageResponse(message="试卷删除成功")


@router.post("/{paper_id}/questions", response_model=PaperDetailResponse)
async def add_paper_question(
    paper_id: int,
    body: PaperQuestionAdd,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(paper_editor),
):
    """Add a question to an exam paper. Admin role required."""
    result = await paper_service.add_question(db, paper_id, body)
    return result


@router.delete("/{paper_id}/questions/{question_id}", response_model=MessageResponse)
async def remove_paper_question(
    paper_id: int,
    question_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(paper_editor),
):
    """Remove a question from an exam paper. Admin role required."""
    await paper_service.remove_question(db, paper_id, question_id)
    return MessageResponse(message="试卷题目移除成功")


@router.put("/{paper_id}/status", response_model=PaperResponse)
async def update_paper_status(
    paper_id: int,
    body: PaperStatusUpdate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(paper_editor),
):
    """Update the status of an exam paper (draft/published/archived). Admin role required."""
    result = await paper_service.update_status(db, paper_id, body.status)
    return result


@router.post("/auto-generate", response_model=PaperDetailResponse)
async def auto_generate_paper(
    body: AutoGenerateRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_current_admin),
):
    """Auto-generate an exam paper based on specified criteria. Admin role required."""
    result = await paper_service.auto_generate(db, body, current_user.id)
    return result
