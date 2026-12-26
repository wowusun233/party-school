"""管理端待办路由 —— 顶栏铃铛的数据源。"""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_db
from app.services.org_scope import resolve_org_filter
from app.schemas.admin_todo import AdminTodoResponse
from app.services import admin_todo_service

router = APIRouter(prefix="/admin", tags=["管理端待办"])


@router.get("/todos", response_model=AdminTodoResponse)
async def get_admin_todos(
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    org_id: int | None = None,
):
    """书记默认汇总本级与下级的人员和任务待办。"""
    scope = await resolve_org_filter(db, _admin, org_id)
    return await admin_todo_service.get_todos(db, org_id=scope)
