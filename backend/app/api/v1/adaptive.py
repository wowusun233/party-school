"""图谱和智能组卷由管理员维护。学员只能读取本人学习路径与作答。"""
from fastapi import APIRouter, Depends, Query

from app.dependencies import get_db, get_panel_admin, require_role
from app.schemas.adaptive import EditPoint, PaperCommit, PaperPlan, PointInput, Practice, Submission
from app.services import adaptive_service as service
from app.services.adaptive_profile import profile
from app.services.knowledge_graph import save_point, suggestions

router = APIRouter(prefix="/adaptive", tags=["知识图谱与智能学习"])
learner = require_role("member", "branch_secretary")


@router.get("/overview")
async def overview(org_id: int | None = Query(None, gt=0, description="仅统计所选组织直属学员"),
                   db=Depends(get_db), _=Depends(get_panel_admin)):
    return (await profile(db, org_id=org_id)).overview()


@router.post("/topics")
async def add_topic(body: PointInput, db=Depends(get_db), _=Depends(get_panel_admin)):
    key = await save_point(db, body)
    return (await profile(db)).topics[key]


@router.put("/topics/{key}")
async def edit_topic(key: str, body: EditPoint, db=Depends(get_db), _=Depends(get_panel_admin)):
    await save_point(db, body, key)
    return (await profile(db)).topics[key]


@router.get("/suggestions/{policy_id}")
async def related(policy_id: int, db=Depends(get_db), _=Depends(get_panel_admin)):
    return await suggestions(db, policy_id)


@router.post("/papers/preview")
async def preview(body: PaperPlan, db=Depends(get_db), user=Depends(get_panel_admin)):
    return await service.preview(db, user, body)


@router.post("/papers/{rid}/confirm")
async def confirm(rid: int, body: PaperCommit, db=Depends(get_db), user=Depends(get_panel_admin)):
    return await service.confirm_paper(db, user, rid, body)


@router.get("/me")
async def me(db=Depends(get_db), user=Depends(learner)):
    return await service.me(db, user)


@router.post("/practice")
async def start(body: Practice, db=Depends(get_db), user=Depends(learner)):
    return await service.start(db, user, body)


@router.get("/practice/{rid}")
async def resume(rid: int, db=Depends(get_db), user=Depends(learner)):
    return await service.resume(db, user, rid)


@router.post("/practice/{rid}/submit")
async def submit(rid: int, body: Submission, db=Depends(get_db), user=Depends(learner)):
    return await service.submit(db, user, rid, body)
