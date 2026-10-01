"""系统配置路由 —— 关怀模式所需的前端可读配置。"""

from fastapi import APIRouter

from app.config import settings

router = APIRouter(prefix="/system", tags=["系统配置"])


@router.get("/contact")
async def get_contact():
    """返回管理员联系电话(公开接口,供关怀模式"一键呼叫管理员"使用)。

    未配置时返回空字符串,前端据此提示"暂未配置联系电话"。
    """
    return {"phone": settings.CONTACT_PHONE or ""}
