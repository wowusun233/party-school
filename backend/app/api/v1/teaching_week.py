"""Teaching week. No publication, initialization or read receipts on the server."""
from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_db
from app.services import teaching_brief, teaching_week


async def _report(response: Response, org_id: int | None = Query(None, gt=0),
                  db: AsyncSession = Depends(get_db), user=Depends(get_current_admin)):
    response.headers["Cache-Control"] = "private, no-store"
    return await teaching_week.build_report(db, user, org_id)


router = APIRouter(prefix="/admin/teaching-week", tags=["教学管理周报"])


@router.get("")
async def summary(data=Depends(_report)):
    """铃铛仅接收单条摘要，不携带名单或题目详情。"""
    return {k: data[k] for k in ("week_key", "org_id", "scope_name", "as_of")} | teaching_brief.brief(data)


@router.get("/detail")
async def detail(data=Depends(_report)):
    return {**data, "priority": teaching_brief.brief(data)}


@router.get("/options")
async def weekly_options(
    response: Response, org_id: int | None = Query(None, gt=0),
    topic_id: str | None = Query(None, max_length=40, pattern=r"^(point|rule|category):[0-9]+$"),
    db: AsyncSession = Depends(get_db), user=Depends(get_current_admin),
):
    """查看建议不触发题库版本切换，真正保存和发布时仍执行原有版本校验。"""
    from app.services.assistant_options import options
    response.headers["Cache-Control"] = "private, no-store"
    return await options(db, user, org_id, 7, weekly=True, topic_id=topic_id)


@router.post("/interpret")
async def interpret(data=Depends(_report)):
    """显式请求时根据当前授权范围重算，禁止客户端提交统计数字或模型提示词。"""
    return {**data, "priority": await teaching_brief.interpret(data)}
