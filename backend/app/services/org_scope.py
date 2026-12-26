"""组织数据读取范围。默认含全部下级，明确指定组织时只取其直属成员。"""
from fastapi import HTTPException
from sqlalchemy import true
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.org_service import get_subtree_org_ids

OrgFilter = int | frozenset[int] | None


def org_match(column, org_id: OrgFilter):
    """None 仅表示管理员全校视图，空集合始终匹配零行。"""
    if org_id is None:
        return true()
    return column.in_(org_id) if isinstance(org_id, frozenset) else column == org_id


def scope_ids(scope: OrgFilter) -> set[int] | None:
    if scope is None:
        return None
    return set(scope) if isinstance(scope, frozenset) else {scope}


async def resolve_org_filter(db: AsyncSession, user, org_id: int | None = None) -> OrgFilter:
    """在服务端按当前登录身份和组织树授权。前端只可选择单个组织。"""
    if user.role in ("super_admin", "admin"):
        return org_id
    if user.role != "branch_secretary":
        raise HTTPException(403, "当前角色无权查看组织数据")
    if not user.org_id:
        raise HTTPException(403, "请先绑定所属组织")
    allowed = await get_subtree_org_ids(db, user.org_id)
    if not allowed:
        raise HTTPException(403, "所属组织不存在，请联系管理员")
    if org_id is None:
        return frozenset(allowed)
    if org_id not in allowed:
        raise HTTPException(403, "只能查看本组织及下级组织的数据")
    return org_id
