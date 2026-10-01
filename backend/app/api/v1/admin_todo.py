"""管理端待办路由 —— 顶栏铃铛的数据源。"""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_admin_or_scope_org, get_current_admin, get_db
from app.schemas.admin_todo import AdminTodoResponse
from app.services import admin_todo_service

router = APIRouter(prefix="/admin", tags=["管理端待办"])


@router.get("/todos", response_model=AdminTodoResponse)
async def get_admin_todos(
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_current_admin),
    scope_org: int | None = Depends(get_admin_or_scope_org),
):
    """汇总需要管理员处理的待办事项。

    按角色收窄（与 /statistics/* 同口径）：
    - 管理员/超管：全校范围，含考试与试卷类待办
    - 支部书记：仅本组织的党员与任务待办；**不含**考试/试卷类待办，
      因为他没有「考试管理」「试卷管理」权限，返回了也是点不通的死链
    """
    return await admin_todo_service.get_todos(db, org_id=scope_org)
