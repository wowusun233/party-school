"""Organization management router."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_admin, get_current_user, get_db, get_panel_admin, get_panel_user, require_role
from app.schemas.common import MessageResponse, PaginatedResponse, PaginationParams
from app.schemas.organization import (
    OrgMember, MemberTransfer, OrgCreate, OrgResponse, OrgStatisticsResponse, OrgTreeResponse, OrgUpdate,
)
from app.core.exceptions import ForbiddenException
from app.services import org_service


def _role(user) -> str:
    r = getattr(user, "role", "")
    return r.value if hasattr(r, "value") else str(r)

router = APIRouter(prefix="/orgs", tags=["组织管理"])


@router.get("/", response_model=PaginatedResponse[OrgResponse])
async def list_organizations(
    params: PaginationParams = Depends(),
    org_type: str | None = None,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    result = await org_service.get_orgs(db, params, org_type=org_type)
    return result


@router.get("/public-list", response_model=list[OrgTreeResponse])
async def get_public_org_list(
    db: AsyncSession = Depends(get_db),
):
    """Return org tree for registration — public, no auth required."""
    return await org_service.get_org_tree(db)


@router.get("/tree", response_model=list[OrgTreeResponse])
async def get_org_tree(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_panel_user),
):
    """Return the org tree. branch_secretary 只返回本组织为根的子树。"""
    tree = await org_service.get_org_tree(
        db, all_accounts=_role(current_user) in ("super_admin", "admin")
    )
    if _role(current_user) == "branch_secretary":
        org_id = getattr(current_user, "org_id", None)
        if not org_id:
            return []
        return org_service.filter_tree_by_org(tree, org_id)
    return tree


@router.get("/{org_id}", response_model=OrgResponse)
async def get_organization(
    org_id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(get_panel_user),
):
    if _role(current_user) == "branch_secretary" and not await org_service.org_in_subtree(
        db, getattr(current_user, "org_id", None), org_id
    ):
        raise ForbiddenException("无权查看其他组织的资料")
    result = await org_service.get_org(db, org_id)
    return result


@router.post("/", response_model=OrgResponse)
async def create_organization(
    body: OrgCreate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    result = await org_service.create_org(db, body)
    return result


@router.put("/{org_id}", response_model=OrgResponse)
async def update_organization(
    org_id: int,
    body: OrgUpdate,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    result = await org_service.update_org(db, org_id, body)
    return result


@router.delete("/{org_id}", response_model=MessageResponse)
async def delete_organization(
    org_id: int,
    db: AsyncSession = Depends(get_db),
    _super=Depends(require_role("super_admin")),
):
    await org_service.delete_org(db, org_id)
    return MessageResponse(message="组织删除成功")


@router.get("/{org_id}/statistics", response_model=OrgStatisticsResponse)
async def get_org_statistics(
    org_id: int,
    db: AsyncSession = Depends(get_db),
    _admin=Depends(get_panel_admin),
):
    result = await org_service.get_org_statistics(db, org_id)
    return result


@router.get("/{org_id}/members", response_model=PaginatedResponse[OrgMember])
async def list_members(
    org_id: int, keyword: str = "", params: PaginationParams = Depends(),
    db: AsyncSession = Depends(get_db), current_user=Depends(get_panel_user),
):
    if _role(current_user) == "branch_secretary" and not await org_service.org_in_subtree(
        db, getattr(current_user, "org_id", None), org_id
    ):
        raise ForbiddenException("无权查看其他组织的成员")
    return await org_service.list_members(
        db, org_id, keyword.strip(), params,
        exclude_admin=_role(current_user) == "branch_secretary",
    )


@router.put("/{org_id}/members/{user_id}", response_model=MessageResponse)
async def transfer_member(
    org_id: int, user_id: int, body: MemberTransfer,
    db: AsyncSession = Depends(get_db), _admin=Depends(get_panel_admin),
):
    await org_service.transfer_member(db, org_id, user_id, body.target_org_id)
    return MessageResponse(message="已调整所属组织")
