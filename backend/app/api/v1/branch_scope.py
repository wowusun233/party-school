"""两端共用的组织选择器与知识点学习摘要。"""
from fastapi import APIRouter, Depends
from sqlalchemy import select

from app.dependencies import get_current_admin, get_db
from app.models import Organization
from app.services.adaptive_profile import profile
from app.services.org_scope import org_match, resolve_org_filter
from app.services.policy_service import activate_due

router = APIRouter(prefix="/statistics", tags=["数据统计"])


@router.get("/scope")
async def scope_options(db=Depends(get_db), user=Depends(get_current_admin)):
    scope = await resolve_org_filter(db, user)
    rows = await db.execute(
        select(Organization.id, Organization.name, Organization.parent_id)
        .where(org_match(Organization.id, scope))
        .order_by(Organization.sort_order, Organization.id)
    )
    root = user.org_id if scope is not None else None
    return {"root_id": root, "orgs": [
        {"id": oid, "name": name, "parent_id": None if oid == root else parent}
        for oid, name, parent in rows
    ]}


@router.get("/knowledge")
async def knowledge_summary(org_id: int | None = None, db=Depends(get_db), user=Depends(get_current_admin),
                            _=Depends(activate_due)):
    scope = await resolve_org_filter(db, user, org_id)
    data = await profile(db, org_id=scope)
    # 只展示有作用域内答题记录的知识点。题干、题号、资料、审核记录不进入此响应。
    fields = ("id", "name", "learners", "mastery", "due", "samples", "mean_recall")
    topics = [{k: t[k] for k in fields} for t in data.topics.values() if t["learners"]]
    topics.sort(key=lambda t: (t["mastery"], t["name"]))
    return {"learners": data.learners, "observed": data.observed,
            "due": sum(t["due"] for t in topics), "topics": topics}
