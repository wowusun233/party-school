"""Organization service — CRUD, tree, and statistics."""

from typing import Any, Optional

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.participation import learners as eligible_member, exam_summary
from app.core.exceptions import BadRequestException, NotFoundException
from app.core.pagination import PaginationParams, paginate
from app.core.sql_compat import sql_if
from app.models.organization import Organization, OrgType
from app.models.user import User, UserRoleEnum, UserStatusEnum
from app.repositories.base import BaseRepository
from app.schemas.organization import OrgCreate, OrgUpdate


async def get_orgs(
    db: AsyncSession,
    params: PaginationParams,
    org_type: Optional[OrgType] = None,
) -> dict[str, Any]:
    """Return a paginated list of organizations, optionally filtered by type."""
    query = select(Organization)
    if org_type is not None:
        query = query.where(Organization.org_type == org_type)
    query = query.order_by(Organization.sort_order, Organization.id)

    return await paginate(
        db=db,
        query=query,
        page=params.page,
        page_size=params.page_size,
    )


def filter_tree_by_org(tree: list[dict], org_id: int) -> list[dict]:
    """只保留以 org_id 为根的子树（找不到返回空列表）。"""
    for node in tree or []:
        if node.get("id") == org_id:
            return [node]
        found = filter_tree_by_org(node.get("children") or [], org_id)
        if found:
            return found
    return []


async def get_subtree_org_ids(db: AsyncSession, root_org_id: Optional[int]) -> set[int]:
    """返回 root 自身及其所有下级组织的 id 集合。"""
    if root_org_id is None:
        return set()
    rows = (await db.execute(select(Organization.id, Organization.parent_id))).all()
    children: dict[int, list[int]] = {}
    for oid, pid in rows:
        if pid is not None:
            children.setdefault(pid, []).append(oid)
    ids: set[int] = {root_org_id}
    stack = [root_org_id]
    while stack:
        cur = stack.pop()
        for cid in children.get(cur, []):
            if cid not in ids:
                ids.add(cid)
                stack.append(cid)
    return ids


async def org_in_subtree(db: AsyncSession, root_org_id: Optional[int], target_org_id: Optional[int]) -> bool:
    """target 是否就是 root，或位于 root 的下级组织中。"""
    if root_org_id is None or target_org_id is None:
        return False
    cursor: Optional[int] = target_org_id
    seen: set[int] = set()
    while cursor is not None and cursor not in seen:
        if cursor == root_org_id:
            return True
        seen.add(cursor)
        cursor = (
            await db.execute(select(Organization.parent_id).where(Organization.id == cursor))
        ).scalar()
    return False


async def get_org_tree(db: AsyncSession, *, all_accounts: bool = False) -> list[dict]:
    """Return the full org tree (roots with nested children) as dicts."""
    # Fetch all orgs with member counts
    result = await db.execute(
        select(Organization).order_by(Organization.sort_order, Organization.id)
    )
    all_orgs = list(result.scalars().all())

    # 组织管理按直属账号计数，公开注册树仍沿用原统计范围。
    counts = select(User.org_id, func.count(User.id)).group_by(User.org_id)
    if not all_accounts:
        counts = counts.where(eligible_member())
    member_counts_result = await db.execute(counts)
    member_counts = dict(member_counts_result.all())

    # Build dicts
    def _org_to_dict(org: Organization) -> dict:
        return {
            "id": org.id,
            "name": org.name,
            "org_code": org.org_code,
            "org_type": org.org_type.value if hasattr(org.org_type, "value") else str(org.org_type),
            "parent_id": org.parent_id,
            "parent_name": org.parent.name if org.parent else None,
            "level": org.level,
            "sort_order": org.sort_order or 0,
            "description": org.description,
            "member_count": member_counts.get(org.id, 0),
            "children": [],
            "created_at": org.created_at.isoformat() if org.created_at else None,
            "updated_at": org.updated_at.isoformat() if org.updated_at else None,
        }

    org_map: dict[int, dict] = {}
    roots: list[dict] = []

    # First pass: create dict for each org
    for org in all_orgs:
        d = _org_to_dict(org)
        org_map[org.id] = d

    # Second pass: build tree
    for org in all_orgs:
        d = org_map[org.id]
        if org.parent_id is not None and org.parent_id in org_map:
            org_map[org.parent_id]["children"].append(d)
        else:
            roots.append(d)

    # Sort children
    def _sort_children(node: dict) -> None:
        node["children"].sort(key=lambda c: (c.get("sort_order", 0), c.get("id", 0)))
        for child in node["children"]:
            _sort_children(child)

    for root in roots:
        _sort_children(root)

    roots.sort(key=lambda r: (r.get("sort_order", 0), r.get("id", 0)))
    return roots


async def get_org(db: AsyncSession, org_id: int) -> Organization:
    """Return a single organization or raise ``NotFoundException``."""
    from sqlalchemy.orm import selectinload

    result = await db.execute(
        select(Organization)
        .options(selectinload(Organization.children))
        .where(Organization.id == org_id)
    )
    org = result.scalar_one_or_none()
    if org is None:
        raise NotFoundException("组织不存在")
    return org


async def create_org(db: AsyncSession, data: OrgCreate) -> Organization:
    """Create an organization, validating parent and name uniqueness."""
    # Validate parent exists when provided
    if data.parent_id is not None:
        parent = await BaseRepository.get_by_id(db, Organization, data.parent_id)
        if parent is None:
            raise BadRequestException("上级组织不存在")

    # Validate name uniqueness
    existing = await db.execute(
        select(Organization).where(Organization.name == data.name)
    )
    if existing.scalar_one_or_none() is not None:
        raise BadRequestException(f"组织名称 '{data.name}' 已存在")

    # Validate org_code uniqueness
    existing_code = await db.execute(
        select(Organization).where(Organization.org_code == data.org_code)
    )
    if existing_code.scalar_one_or_none() is not None:
        raise BadRequestException(f"组织编码 '{data.org_code}' 已存在")

    # Determine level
    level = 1
    if data.parent_id is not None:
        parent = await BaseRepository.get_by_id(db, Organization, data.parent_id)
        level = parent.level + 1

    org = Organization(
        name=data.name,
        org_code=data.org_code,
        org_type=data.org_type,
        parent_id=data.parent_id,
        level=level,
        sort_order=data.sort_order,
        description=data.description,
    )
    return await BaseRepository.create(db, org)


async def update_org(
    db: AsyncSession,
    org_id: int,
    data: OrgUpdate,
) -> Organization:
    """Update an organization, validating name uniqueness when changed."""
    org = await BaseRepository.get_by_id(db, Organization, org_id)
    if org is None:
        raise NotFoundException("组织不存在")

    values: dict[str, Any] = {}

    if data.name is not None and data.name != org.name:
        existing = await db.execute(
            select(Organization).where(Organization.name == data.name)
        )
        if existing.scalar_one_or_none() is not None:
            raise BadRequestException(f"组织名称 '{data.name}' 已存在")
        values["name"] = data.name

    if data.description is not None:
        values["description"] = data.description
    if data.sort_order is not None:
        values["sort_order"] = data.sort_order

    # If parent changes, recalc level（并防止把组织挂到自己的下级）
    parent_changed = False
    new_level = org.level
    if data.parent_id is not None and data.parent_id != org.parent_id:
        if data.parent_id != 0:  # 0 means set to None / root
            if data.parent_id == org.id:
                raise BadRequestException("不能把组织设为自己的上级")
            parent = await BaseRepository.get_by_id(db, Organization, data.parent_id)
            if parent is None:
                raise BadRequestException("上级组织不存在")
            # 防环：沿新上级向上找，遇到自己说明目标是自己的下级
            cursor = parent
            seen: set[int] = set()
            while cursor is not None and cursor.id not in seen:
                if cursor.id == org.id:
                    raise BadRequestException("不能把组织移到自己的下级组织下")
                seen.add(cursor.id)
                cursor = (
                    await BaseRepository.get_by_id(db, Organization, cursor.parent_id)
                    if cursor.parent_id is not None else None
                )
            values["parent_id"] = data.parent_id
            values["level"] = parent.level + 1
        else:
            values["parent_id"] = None
            values["level"] = 1
        parent_changed = True
        new_level = values["level"]

    if not values:
        return org

    updated = await BaseRepository.update(db, org, values)

    # 下级组织的 level 跟着变
    if parent_changed:
        queue: list[tuple[int, int]] = [(updated.id, new_level)]
        while queue:
            pid, level = queue.pop(0)
            children = (
                await db.execute(select(Organization).where(Organization.parent_id == pid))
            ).scalars().all()
            for child in children:
                child.level = level + 1
                queue.append((child.id, level + 1))
        await db.commit()

    return updated


async def delete_org(db: AsyncSession, org_id: int) -> dict:
    """Delete an organization if it has no children or users."""
    org = await BaseRepository.get_by_id(db, Organization, org_id)
    if org is None:
        raise NotFoundException("组织不存在")

    # Check for children
    children_count = await BaseRepository.count(
        db, Organization, Organization.parent_id == org_id
    )
    if children_count > 0:
        raise BadRequestException("该组织下存在子组织，无法删除")

    # Check for users
    user_count = await BaseRepository.count(
        db, User, User.org_id == org_id
    )
    if user_count > 0:
        raise BadRequestException("该组织下存在用户，无法删除")

    await BaseRepository.delete(db, org)
    return {"message": "组织删除成功"}


async def get_org_statistics(db: AsyncSession, org_id: int) -> dict[str, Any]:
    """Return aggregate statistics for an organization."""
    org = await BaseRepository.get_by_id(db, Organization, org_id)
    if org is None:
        raise NotFoundException("组织不存在")

    total_members_result = await db.execute(
        select(func.count(User.id)).where(
            User.org_id == org_id, eligible_member()
        )
    )
    total_members = total_members_result.scalar() or 0

    active_members_result = await db.execute(
        select(func.count(User.id)).where(
            User.org_id == org_id,
            eligible_member(),
            User.last_login_at.isnot(None),
        )
    )
    active_members = active_members_result.scalar() or 0

    # Learning completion rate
    from app.models.learning_record import LearningRecord, RecordStatusEnum

    comp_result = await db.execute(
        select(
            func.count(LearningRecord.id).label("total"),
            func.sum(
                sql_if(
                    LearningRecord.status == RecordStatusEnum.completed, 1, 0
                )
            ).label("completed"),
        ).where(
            LearningRecord.user_id.in_(
                select(User.id).where(User.org_id == org_id)
            )
        )
    )
    row = comp_result.one_or_none()
    total_records = int(row.total) if row and row.total else 0
    completed = int(row.completed) if row and row.completed else 0
    completion_rate = round((completed / total_records * 100), 2) if total_records > 0 else 0.0

    # Average test score
    from app.models.test_result import TestResult

    scores = await exam_summary(db, TestResult.user_id.in_(
        select(User.id).where(User.org_id == org_id, eligible_member())))
    avg_test_score, pass_rate = scores["avg_score"], scores["pass_rate"]

    return {
        "total_members": total_members,
        "active_members": active_members,
        "completion_rate": completion_rate,
        "avg_test_score": avg_test_score,
        "pass_rate": pass_rate,
    }


async def list_members(
    db: AsyncSession, org_id: int, keyword: str, params: PaginationParams, exclude_admin: bool = False
):
    # 排在最前：超级管理员 → 管理员 → 支部书记 → 普通党员
    role_order = case(
        (User.role == UserRoleEnum.super_admin, 0),
        (User.role == UserRoleEnum.admin, 1),
        (User.role == UserRoleEnum.branch_secretary, 2),
        else_=3,
    )
    query = select(User).where(User.org_id == org_id)
    if exclude_admin:
        query = query.where(User.role.notin_([UserRoleEnum.super_admin, UserRoleEnum.admin]))
    if keyword:
        query = query.where(User.real_name.contains(keyword, autoescape=True) |
                            User.username.contains(keyword, autoescape=True))
    query = query.order_by(role_order, User.id)
    return await paginate(db=db, query=query, page=params.page, page_size=params.page_size)


async def transfer_member(db: AsyncSession, org_id: int, user_id: int, target_org_id: int):
    """仅在成员归属仍与打开名单时一致的情况下转移。"""
    from sqlalchemy import update
    from app.core.exceptions import ConflictException

    if org_id == target_org_id:
        raise BadRequestException("请选择其他组织")
    if not await db.get(Organization, target_org_id):
        raise NotFoundException("目标组织不存在")
    changed = await db.execute(
        update(User).where(User.id == user_id, User.org_id == org_id)
        .values(org_id=target_org_id)
    )
    if changed.rowcount != 1:
        await db.rollback()
        raise ConflictException("成员归属已变化，请刷新名单后重试")
    await db.commit()
