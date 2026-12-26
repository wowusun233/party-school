"""修订审核仅限管理员，补学任务仅本人可读写。"""
from fastapi import APIRouter, Depends

from app.database import get_db
from app.dependencies import get_current_user, get_panel_admin
from app.models import User
from app.schemas.policy import Answer, Bind, Confirm, Decision, Edit, Preview, Publish
from app.services import policy_service as policies, revision_study as study

admin_router = APIRouter(prefix="/policy-revisions", tags=["修订审核"])
study_router = APIRouter(prefix="/revision-study", tags=["修订补学"])


@admin_router.get("/")
async def list_revisions(db=Depends(get_db), _=Depends(get_panel_admin)):
    return await policies.list_policies(db)


@admin_router.post("/")
async def preview(body: Preview, db=Depends(get_db), actor: User = Depends(get_panel_admin)):
    return await policies.preview(db, body, actor)


@admin_router.get("/{pid}")
async def detail(pid: int, db=Depends(get_db), _=Depends(get_panel_admin)):
    return await policies.detail(db, await policies.get_policy(db, pid))


@admin_router.post("/{pid}/confirm")
async def confirm(pid: int, body: Confirm, db=Depends(get_db), actor: User = Depends(get_panel_admin)):
    return await policies.confirm(db, await policies.get_policy(db, pid), actor)


@admin_router.post("/{pid}/reviews")
async def associate(pid: int, body: Bind, db=Depends(get_db), actor: User = Depends(get_panel_admin)):
    return await policies.associate(db, await policies.get_policy(db, pid), body, actor)


@admin_router.put("/{pid}/reviews/{rid}")
async def edit(pid: int, rid: int, body: Edit, db=Depends(get_db), actor: User = Depends(get_panel_admin)):
    policy = await policies.get_policy(db, pid)
    review = await policies.get_review(db, pid, rid, body.revision)
    return await policies.edit(db, policy, review, body, actor)


@admin_router.post("/{pid}/reviews/{rid}/decision")
async def decide(pid: int, rid: int, body: Decision, db=Depends(get_db), actor: User = Depends(get_panel_admin)):
    policy = await policies.get_policy(db, pid)
    review = await policies.get_review(db, pid, rid, body.revision)
    return await policies.decide(db, policy, review, body, actor)


@admin_router.post("/{pid}/reviews/{rid}/publish")
async def publish(pid: int, rid: int, body: Publish, db=Depends(get_db), actor: User = Depends(get_panel_admin)):
    policy = await policies.get_policy(db, pid)
    review = await policies.get_review(db, pid, rid, body.revision)
    await study.publish(db, policy, review, body, actor)
    return await policies.detail(db, policy)


@study_router.get("/me")
async def assignments(db=Depends(get_db), user: User = Depends(get_current_user)):
    return await study.cards(db, user)


@study_router.post("/{sid}/start")
async def start(sid: int, db=Depends(get_db), user: User = Depends(get_current_user)):
    return await study.start(db, user, sid)


@study_router.post("/{sid}/answers")
async def answer(sid: int, body: Answer, db=Depends(get_db), user: User = Depends(get_current_user)):
    return await study.answer(db, user, sid, body)
